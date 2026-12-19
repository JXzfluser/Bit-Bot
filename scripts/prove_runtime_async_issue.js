#!/usr/bin/env node
/* prove_runtime_async_issue —— 建单慢的根因不能是「服务端被卡住」。
 *
 * 背景（第 64 轮）：界面点「建单」卡半分钟。两个真因：
 *  1) `scripts/issue_loop.js` 的 `ensureLabels()` 给 11 个标签各跑一次
 *     `gh label create --force`，串行网络往返（实测 11s+），
 *     而它只在建单前调用 —— 于是建单总时长被这段同步拖住；
 *  2) `hosts/shared/runtime_server.js` 里 `runIssueCli` 用的是 `spawnSync`，
 *     子进程跑多久，整台运行时（healthz / 别的卡轮询 / SSE）就停多久。
 *
 * 这里钉两件事：
 *  A. 源码口径：issue.* 走 async spawn；`ensureLabels` 先 list 一次、只补缺的；
 *  B. 行为口径：用一个「故意睡 2s」的假 CLI，进程内同时发 issue.list 与 healthz，
 *     healthz 必须在 300ms 内回来（改造前会被卡满 2s）。
 *
 * 用法：node scripts/prove_runtime_async_issue.js
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const RUNTIME = path.join(REPO, "hosts", "shared", "runtime_server.js");
const LOOP = path.join(REPO, "scripts", "issue_loop.js");

let pass = 0;
let fail = 0;
const ok = (name, cond) => {
  if (cond) {
    pass += 1;
    console.log("  ✓ " + name);
  } else {
    fail += 1;
    console.log("  ✗ " + name);
  }
};

const src = fs.readFileSync(RUNTIME, "utf8");
const loopSrc = fs.readFileSync(LOOP, "utf8");

/* ---------- A. 源码口径 ---------- */
ok("A1 runtime 引入 async spawn（不是只有 spawnSync）", /const \{ spawn, spawnSync \} = require\("child_process"\)/.test(src));
ok(
  "A2 runIssueCli 用 spawn + Promise，并带超时 kill",
  /const runIssueCli = \(argv, ms\) => \{\s*return new Promise/.test(src) &&
    /child\.kill\("SIGKILL"\)/.test(src) &&
    /clearTimeout\(timer\)/.test(src),
);
ok("A3 runIssueCli 不再 spawnSync", !/const runIssueCli = \(argv\) => \{\s*const r = spawnSync/.test(src));
ok("A4 long 版本复用同一实现（没有第二份 spawnSync）", /const runIssueCliLong = \(argv, ms\) => runIssueCli\(argv, ms/.test(src));
const awaits = (src.match(/await runIssueCli(Long)?\(/g) || []).length;
ok("A5 issue.* 六个调用点都 await（list/view/open/claim/close/patrol）", awaits >= 6);
ok("A6 子进程环境剥 BITBOT_（不自带端口/数据根去污染子进程）", /env: cleanEnv\(\)/.test(src));
ok("A7 有测试缝 BITBOT_ISSUE_LOOP，真路径仍是仓库里的 issue_loop.js", /process\.env\.BITBOT_ISSUE_LOOP \|\| path\.join\(REPO_ROOT, "scripts", "issue_loop\.js"\)/.test(src));

ok("B1 ensureLabels 先 `gh label list` 一次，只补缺的（不再 11 次 force）",
  /gh\(\["label", "list", "--limit"/.test(loopSrc) &&
    /if \(cur !== undefined && cur === String\(l\.color\)\.toLowerCase\(\)\) continue;/.test(loopSrc));
ok("B2 建单只发一次 create；标签缺失才补标签再重试", 
  /let r = create\(\);/.test(loopSrc) &&
  /if \(r\.code !== 0 && \/label\/i\.test/.test(loopSrc) &&
  !/  ensureLabels\(\);\n  const r = gh\(\["issue", "create"/.test(loopSrc));
ok("B3 有 `labels` 子命令可计量（就绪 N 个，新建 M 个）", /case "labels": \{/.test(loopSrc) && /标签就绪：/.test(loopSrc));

/* ---------- B. 行为口径：慢 CLI 不许卡住别的请求 ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-async-"));
const slowCli = path.join(tmp, "slow_issue_cli.js");
fs.writeFileSync(
  slowCli,
  [
    'const ms = Number(process.env.SLOW_MS || 2000);',
    'setTimeout(() => { process.stdout.write(JSON.stringify({ issues: [] })); }, ms);',
  ].join("\n"),
  "utf8",
);

const port = 7411 + Math.floor(Math.random() * 60);
const getJson = async (p) => {
  const r = await fetch("http://127.0.0.1:" + port + p, {
    headers: { Authorization: "Bearer devtoken" },
  });
  return { status: r.status, body: await r.json() };
};

const run = async () => {
  const child = spawn(process.execPath, [RUNTIME], {
    cwd: REPO,
    env: Object.assign({}, process.env, {
      BITBOT_RUNTIME_PORT: String(port),
      BITBOT_RUNTIME_TOKEN: "devtoken",
      BITBOT_ISSUE_PATROL: "0",
      BITBOT_ISSUE_LOOP: slowCli,
      SLOW_MS: "2000",
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });

  const waitUp = async () => {
    for (let i = 0; i < 60; i += 1) {
      try {
        const r = await fetch("http://127.0.0.1:" + port + "/healthz");
        if (r.ok) return true;
      } catch (e) { /* 还没起来 */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };

  try {
    const up = await waitUp();
    ok("C1 运行时用假 CLI 起得来", up);
    if (!up) return;

    // 先发一个「慢」的 issue.list，不等它；接着连发 healthz，量最慢的一次。
    const slow = fetch("http://127.0.0.1:" + port + "/rpc", {
      method: "POST",
      headers: { Authorization: "Bearer devtoken", "Content-Type": "application/json" },
      body: JSON.stringify({ method: "issue.list" }),
    });

    await new Promise((r) => setTimeout(r, 120));
    let worst = 0;
    for (let i = 0; i < 6; i += 1) {
      const t0 = Date.now();
      const h = await fetch("http://127.0.0.1:" + port + "/healthz");
      await h.text();
      worst = Math.max(worst, Date.now() - t0);
      await new Promise((r) => setTimeout(r, 60));
    }
    ok("C2 慢动作在跑时 healthz 不被卡（最慢 " + worst + "ms < 300ms）", worst < 300);

    const t1 = Date.now();
    const slowRes = await slow;
    const slowBody = await slowRes.json();
    const took = Date.now() - t1;
    ok("C3 慢动作最终仍拿到结果（issue.list ok，且确实慢过 1.5s）", slowBody && slowBody.ok === true && took > 1400);

    // 并发两单：第二个慢请求不能被第一个完全串死（服务端应能同时挂多个子进程）
    const t2 = Date.now();
    const a = fetch("http://127.0.0.1:" + port + "/rpc", {
      method: "POST",
      headers: { Authorization: "Bearer devtoken", "Content-Type": "application/json" },
      body: JSON.stringify({ method: "issue.list" }),
    });
    const b = fetch("http://127.0.0.1:" + port + "/rpc", {
      method: "POST",
      headers: { Authorization: "Bearer devtoken", "Content-Type": "application/json" },
      body: JSON.stringify({ method: "issue.list" }),
    });
    await Promise.all([a, b]);
    const both = Date.now() - t2;
    ok("C4 两个 2s 请求并发完成用不到 4s（" + both + "ms < 3200ms）", both < 3200);
  } finally {
    child.kill("SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};

run()
  .catch((err) => {
    fail += 1;
    console.log("  ✗ 脚本异常：" + String((err && err.message) || err));
  })
  .finally(() => {
    console.log("\nprove_runtime_async_issue: PASS=" + pass + " FAIL=" + fail);
    process.exit(fail ? 1 : 0);
  });
