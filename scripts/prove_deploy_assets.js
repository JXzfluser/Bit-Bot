#!/usr/bin/env node
"use strict";

/**
 * 部署件的门禁（静态）：这些东西一旦被人「顺手简化」掉，代价是上线当天才发现。
 *
 * 钉的都是一次真实事故/一次真实排错会踩到的点：
 *   DA-01 systemd 模板：Restart / EnvironmentFile / TimeoutStopSec / ExecStart 齐全，
 *         且不能把 token 写进 unit（token 只在 0600 的 EnvironmentFile 里）；
 *   DA-02 Caddy 模板：SSE 关缓冲、上游只连回环、访问日志不落盘（?token= 在 query 里）；
 *   DA-03 runtime.env 样例：四个必需键在，且**没有真密钥**（不能把样例写成真配置）；
 *   DA-04 deploy_remote.sh：默认 dry-run（不加 --run 不执行），且不做破坏性操作
 *         （--delete / reset --hard / rm -rf）；
 *   DA-05 deploy_check：语法通过，且保留「公网 http 直接阻塞」与 SSE 那条判据。
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
let pass = 0;
let fail = 0;
const ok = (m) => { pass += 1; console.log("  ✓ " + m); };
const bad = (m, why) => { fail += 1; console.log("  ✗ " + m + (why ? " — " + why : "")); };
const read = (rel) => {
  try { return fs.readFileSync(path.join(ROOT, rel), "utf8"); } catch (_) { return ""; }
};

/* ---- DA-01 systemd ---- */
const unit = read("scripts/bitbot-runtime.service.example");
if (!unit) bad("DA-01 systemd 模板存在", "scripts/bitbot-runtime.service.example 读不到");
else {
  const need = ["ExecStart=", "WorkingDirectory=", "EnvironmentFile=", "Restart=", "TimeoutStopSec="];
  const missing = need.filter((k) => !unit.includes(k));
  missing.length ? bad("DA-01 systemd 模板关键项齐全", "缺 " + missing.join(" ")) : ok("DA-01 systemd 模板关键项齐全");
  /BITBOT_RUNTIME_TOKEN\s*=\s*[0-9a-f]{16,}/i.test(unit)
    ? bad("DA-01 token 不写进 unit（走 EnvironmentFile）", "unit 里出现了明文 token")
    : ok("DA-01 token 不写进 unit（走 EnvironmentFile）");
}

/* ---- DA-02 Caddy ---- */
const caddy = read("deploy/Caddyfile.example");
if (!caddy) bad("DA-02 Caddy 模板存在", "deploy/Caddyfile.example 读不到");
else {
  caddy.includes("flush_interval -1") ? ok("DA-02 SSE 关缓冲（flush_interval -1）") : bad("DA-02 SSE 关缓冲（flush_interval -1）", "没有这行，手机上会「在线但不动」");
  /reverse_proxy\s+127\.0\.0\.1:18768/.test(caddy) ? ok("DA-02 上游只连回环") : bad("DA-02 上游只连回环", "没把 127.0.0.1:18768 当上游");
  /output\s+discard/.test(caddy) ? ok("DA-02 访问日志不落盘（?token= 在 query 里）") : bad("DA-02 访问日志不落盘", "没有 output discard");
  /0\.0\.0\.0:18768|^\s*:18768\s*\{/m.test(caddy) ? bad("DA-02 不把 18768 直接对外", "模板里出现了对外暴露端口") : ok("DA-02 不把 18768 直接对外");
}

/* ---- DA-03 env 样例 ---- */
const env = read("deploy/runtime.env.example");
if (!env) bad("DA-03 env 样例存在", "deploy/runtime.env.example 读不到");
else {
  const need = ["BITBOT_RUNTIME_TOKEN=", "BITBOT_RUNTIME_PORT=", "BITBOT_DATA_ROOT=", "BITBOT_LLM_PROVIDER="];
  const missing = need.filter((k) => !env.includes(k));
  missing.length ? bad("DA-03 env 样例必需键齐全", "缺 " + missing.join(" ")) : ok("DA-03 env 样例必需键齐全");
  const leaked = [/sk-[A-Za-z0-9]{8,}/, /bbd_[0-9a-f]{16,}/, /BITBOT_RUNTIME_TOKEN=[0-9a-f]{16,}/].some((re) => re.test(env));
  leaked ? bad("DA-03 样例里没有真密钥", "样例被写成了真配置") : ok("DA-03 样例里没有真密钥");
}

/* ---- DA-04 部署脚本 ---- */
const remote = read("scripts/deploy_remote.sh");
if (!remote) bad("DA-04 deploy_remote.sh 存在", "读不到");
else {
  const syn = spawnSync("/bin/bash", ["-n", path.join(ROOT, "scripts/deploy_remote.sh")], { encoding: "utf8" });
  syn.status === 0 ? ok("DA-04 bash -n 通过") : bad("DA-04 bash -n 通过", syn.stderr.trim().split("\n")[0]);
  /RUN=0/.test(remote) && /--run/.test(remote) ? ok("DA-04 默认 dry-run（加 --run 才执行）") : bad("DA-04 默认 dry-run", "没有 RUN 开关");
  const danger = ["--delete", "reset --hard", "rm -rf", "push --force"].filter((d) => remote.includes(d) && !remote.includes("# " + d));
  danger.length ? bad("DA-04 不做破坏性操作", "出现了 " + danger.join(" / ")) : ok("DA-04 不做破坏性操作（--delete / reset --hard / rm -rf）");
}

/* ---- DA-05 远程体检 ---- */
const check = read("scripts/deploy_check.js");
if (!check) bad("DA-05 deploy_check.js 存在", "读不到");
else {
  const syn = spawnSync(process.execPath, ["--check", path.join(ROOT, "scripts/deploy_check.js")], { encoding: "utf8" });
  syn.status === 0 ? ok("DA-05 deploy_check.js 语法通过") : bad("DA-05 deploy_check.js 语法通过", (syn.stderr || "").trim().split("\n")[0]);
  /必须上 HTTPS 反代/.test(check) ? ok("DA-05 公网走 http 会被判阻塞") : bad("DA-05 公网走 http 会被判阻塞", "少了这条判断");
  /flush_interval -1/.test(check) ? ok("DA-05 SSE 判据指向反代缓冲") : bad("DA-05 SSE 判据指向反代缓冲", "没给排错指向");
}

/* ---- DA-06 运行手册 ---- */
const readme = read("deploy/README.md");
if (!readme) bad("DA-06 部署手册存在", "deploy/README.md 读不到");
else {
  const need = ["systemd", "Caddy", "deploy_check", "回滚", "备份"];
  const missing = need.filter((k) => !readme.includes(k));
  missing.length ? bad("DA-06 手册覆盖安装/对外/验收/回滚", "缺 " + missing.join(" / ")) : ok("DA-06 手册覆盖安装/对外/验收/回滚");
}

console.log("\nPASS=" + pass + " FAIL=" + fail);
process.exit(fail ? 1 : 0);
