#!/usr/bin/env node
"use strict";

/**
 * prove_cloud_control.js — 第 232 轮：控制面最小闭环（ADR 0018 D2）。
 *
 * CC-01 /healthz 与首次启动绑定码（8 位、0600、落 bootstrap.txt）
 * CC-02 /v1/public-info 不泄露仓库名与任何令牌
 * CC-03 绑定：错码 401、弱口令 400、缺名 400、成功签发 bbd_、绑定码用后即焚、二次绑定 409
 * CC-04 落盘：space.json 合法清单；members 无明文口令；devices 无明文令牌（只存 sha256）
 * CC-05 登录：未知成员/错口令同文案 401；正确口令签发新设备令牌；响应不含口令字段
 * CC-06 /v1/config：无令牌 401；设备/管理令牌 200；配置里的密钥值一律脱敏为 {configured}
 * CC-07 /v1/space/status：设备列表不含 token_sha256 / 明文；成员列表不含口令字段
 * CC-08 吊销：设备令牌调 revoke 403 admin_only；admin 吊销后该令牌 401
 * CC-09 限速：同 IP 连续失败达阈值后 429；正确口令不受锁影响
 * CC-10 持久化：重启后仍 bootstrapped，原口令可登录
 * CC-11 协议：未知路由 404、坏 JSON 400、错方法 405、超大 body 413
 * CC-12 CORS：仅白名单 Origin 回 ACAO；OPTIONS 204
 * CC-13 边界与模板：零第三方依赖；systemd/cloudflared/env 模板与部署文档存在
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const mod = require("../hosts/shared/cloud_control_server");
const layout = require("../hosts/shared/space_sync_layout");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const ADMIN = "T".repeat(32);
const REPO = "JXzfluser/bitbot-space";
const NAME = "测试空间";
const OWNER = "张三";
const PW = "correct-horse-battery-1";

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bb-control-"));
}

function req(port, method, p, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const body = o.rawBody !== undefined ? Buffer.from(o.rawBody) : o.body !== undefined ? Buffer.from(JSON.stringify(o.body)) : null;
    const headers = Object.assign({}, o.headers || {});
    if (o.token) headers.authorization = "Bearer " + o.token;
    if (body) { headers["content-type"] = "application/json"; headers["content-length"] = body.length; }
    const r = http.request({ host: "127.0.0.1", port, path: p, method, headers, timeout: 8000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    r.on("error", reject);
    r.on("timeout", () => { r.destroy(new Error("timeout")); });
    if (body) r.write(body);
    r.end();
  });
}

(async () => {
  const dir = mkTmp();
  const app = mod.createControlServer({ dataDir: dir, controlToken: ADMIN, port: 0, repo: REPO, spaceName: NAME });
  const code = app.ensureBootstrap();
  const addr = await app.listen();
  const P = addr.port;

  /* CC-01 */
  check(typeof code === "string" && code.length === 8, "CC-01 ensureBootstrap 生成 8 位绑定码", code);
  check(new RegExp("^[" + mod.BOOTSTRAP_ALPHABET + "]{8}$").test(code), "CC-01 绑定码字符集无 0/O/1/I 歧义");
  check(fs.existsSync(app.files.bootstrap) && fs.readFileSync(app.files.bootstrap, "utf8").trim() === code, "CC-01 绑定码落 bootstrap.txt");
  check((fs.statSync(app.files.bootstrap).mode & 0o777) === 0o600, "CC-01 bootstrap.txt 0600");
  const h = await req(P, "GET", "/healthz");
  check(h.status === 200 && h.json.ok === true && h.json.service === "bitbot-control" && h.json.bootstrapped === false, "CC-01 /healthz 200 且 bootstrapped=false", h.text);

  /* CC-02 */
  const pi = await req(P, "GET", "/v1/public-info");
  check(pi.status === 200 && pi.json.name === NAME && pi.json.bootstrapped === false, "CC-02 public-info 名字与未初始化态", pi.text);
  check(!/JXzfluser|bitbot-space|bbd_/.test(pi.text), "CC-02 public-info 不泄露仓库名/令牌");

  /* CC-03 */
  let r = await req(P, "POST", "/v1/space/bootstrap", { body: { code: "WRONGCODE", name: OWNER, password: PW } });
  check(r.status === 401 && r.json.error === "invalid_bootstrap_code", "CC-03 错绑定码 401", r.text);
  r = await req(P, "POST", "/v1/space/bootstrap", { body: { code, name: OWNER, password: "short" } });
  check(r.status === 400 && r.json.error === "weak_password", "CC-03 弱口令 400", r.text);
  r = await req(P, "POST", "/v1/space/bootstrap", { body: { code, name: "  ", password: PW } });
  check(r.status === 400 && r.json.error === "name_required", "CC-03 缺成员名 400", r.text);
  r = await req(P, "POST", "/v1/space/bootstrap", { body: { code, name: OWNER, password: PW, device_name: "桌面 · MacBook" } });
  const token1 = r.json && r.json.token;
  check(r.status === 200 && r.json.ok === true && typeof token1 === "string" && token1.startsWith("bbd_"), "CC-03 正确绑定码 → 200 签发 bbd_ 令牌", r.text && r.text.slice(0, 200));
  check(r.json && r.json.member && r.json.member.role === "owner" && r.json.member.name === OWNER, "CC-03 成员 role=owner", r.json && r.json.member);
  check(r.json && r.json.space && r.json.space.repo === REPO && layout.validateSpaceManifest(r.json.space).ok, "CC-03 空间清单与 GitHub 仓库绑定且通过 validateSpaceManifest");
  check(!fs.existsSync(app.files.bootstrap), "CC-03 绑定码用后即焚（bootstrap.txt 已删）");
  r = await req(P, "POST", "/v1/space/bootstrap", { body: { code, name: "别人", password: PW } });
  check(r.status === 409 && r.json.error === "already_bootstrapped", "CC-03 二次绑定 409", r.text);

  /* CC-04 */
  const spaceFile = JSON.parse(fs.readFileSync(app.files.space, "utf8"));
  check(layout.validateSpaceManifest(spaceFile).ok === true, "CC-04 space.json 通过清单校验");
  const membersRaw = fs.readFileSync(app.files.members, "utf8");
  check(!membersRaw.includes(PW), "CC-04 members.json 不含明文口令");
  const memberRow = JSON.parse(membersRaw).members[0];
  check(memberRow.pw_kdf === "scrypt" && /^[0-9a-f]{32}$/.test(memberRow.pw_salt) && /^[0-9a-f]{64}$/.test(memberRow.pw_hash), "CC-04 口令为 scrypt(salt32+hash64)");
  const devicesRaw = fs.readFileSync(app.files.devices, "utf8");
  check(!devicesRaw.includes(token1), "CC-04 devices.json 不含明文令牌");
  check(devicesRaw.includes(crypto.createHash("sha256").update(token1).digest("hex")), "CC-04 devices.json 只存令牌 sha256");

  /* CC-05 */
  r = await req(P, "POST", "/v1/space/login", { body: { name: "不存在的人", password: PW } });
  check(r.status === 401 && r.json.error === "invalid_credentials", "CC-05 未知成员 401 invalid_credentials", r.text);
  r = await req(P, "POST", "/v1/space/login", { body: { name: OWNER, password: "wrong-password-xx" } });
  check(r.status === 401 && r.json.error === "invalid_credentials", "CC-05 错口令同文案 401（不泄露成员是否存在）", r.text);
  r = await req(P, "POST", "/v1/space/login", { body: { name: OWNER, password: PW, device_name: "手机 · PWA" } });
  const token2 = r.json && r.json.token;
  check(r.status === 200 && typeof token2 === "string" && token2.startsWith("bbd_") && token2 !== token1, "CC-05 正确口令签发新设备令牌");
  check(!/pw_hash|pw_salt|pw_kdf/.test(r.text), "CC-05 登录响应不含口令字段");
  const devId2 = r.json && r.json.device && r.json.device.id;

  /* CC-06 */
  fs.writeFileSync(app.files.config, JSON.stringify({
    llm: { api_key: "sk-secret-xyz", model: "deepseek-chat", routing: { default: "deepseek-chat" } },
    wechat: { app_secret: "wx-secret-abc", appid: "wx123", dry_run: true },
    approve: { send: "allow" },
  }, null, 2));
  r = await req(P, "GET", "/v1/config");
  check(r.status === 401 && r.json.error === "unauthorized", "CC-06 无令牌 /v1/config 401", r.text);
  const cfgDev = await req(P, "GET", "/v1/config", { token: token1 });
  check(cfgDev.status === 200 && cfgDev.json.ok === true, "CC-06 设备令牌读配置 200", cfgDev.text);
  check(!cfgDev.text.includes("sk-secret-xyz") && !cfgDev.text.includes("wx-secret-abc"), "CC-06 配置密钥值不外泄");
  check(cfgDev.json.config.llm.api_key && cfgDev.json.config.llm.api_key.configured === true, "CC-06 秘密键脱敏为 {configured:true}");
  check(cfgDev.json.config.llm.model === "deepseek-chat" && cfgDev.json.config.wechat.appid === "wx123", "CC-06 非秘密字段原样保留");
  const cfgAdmin = await req(P, "GET", "/v1/config", { token: ADMIN });
  check(cfgAdmin.status === 200 && !cfgAdmin.text.includes("sk-secret-xyz"), "CC-06 admin 同样拿到脱敏配置");

  /* CC-07 */
  r = await req(P, "GET", "/v1/space/status", { token: token1 });
  check(r.status === 200 && r.json.ok === true && r.json.role === "device", "CC-07 设备令牌读空间状态 200");
  const devs = (r.json && r.json.devices) || [];
  check(devs.length === 2 && devs.every((d) => !("token_sha256" in d) && !("token" in d)), "CC-07 设备列表 2 条且不含 token/token_sha256", devs);
  const mems = (r.json && r.json.members) || [];
  check(mems.length === 1 && mems.every((m) => !("pw_hash" in m) && !("pw_salt" in m)), "CC-07 成员列表不含口令字段");
  check(!/bbd_/.test(r.text), "CC-07 状态响应不含任何明文令牌");

  /* CC-08 */
  r = await req(P, "POST", "/v1/space/revoke", { token: token1, body: { id: devId2 } });
  check(r.status === 403 && r.json.error === "admin_only", "CC-08 设备令牌调 revoke 403 admin_only", r.text);
  r = await req(P, "POST", "/v1/space/revoke", { token: ADMIN, body: { id: devId2 } });
  check(r.status === 200 && r.json.ok === true, "CC-08 admin 吊销设备 200", r.text);
  r = await req(P, "GET", "/v1/config", { token: token2 });
  check(r.status === 401 && r.json.error === "unauthorized", "CC-08 被吊销设备令牌立刻 401", r.text);
  r = await req(P, "POST", "/v1/space/revoke", { token: ADMIN, body: { id: "dev-nope" } });
  check(r.status === 404 && r.json.error === "device_not_found", "CC-08 吊销不存在的设备 404", r.text);

  /* CC-09 限速（独立实例，阈值 3） */
  const dir2 = mkTmp();
  const app2 = mod.createControlServer({ dataDir: dir2, controlToken: ADMIN, port: 0, repo: REPO, authFailMax: 3, authLockMs: 60000, authFailWindowMs: 60000 });
  const code2 = app2.ensureBootstrap();
  const P2 = (await app2.listen()).port;
  await req(P2, "POST", "/v1/space/bootstrap", { body: { code: code2, name: OWNER, password: PW } });
  const good2 = await req(P2, "POST", "/v1/space/login", { body: { name: OWNER, password: PW } });
  const tokenGood = good2.json && good2.json.token;
  check(good2.status === 200 && tokenGood, "CC-09 前置：正常登录拿到令牌");
  for (let i = 0; i < 3; i++) await req(P2, "POST", "/v1/space/login", { body: { name: OWNER, password: "bad-password-" + i } });
  const locked = await req(P2, "POST", "/v1/space/login", { body: { name: OWNER, password: "bad-password-x" } });
  check(locked.status === 429 && locked.json.error === "too_many_auth_failures", "CC-09 连续失败达阈值 → 429 too_many_auth_failures", locked.text);
  const goodDuringLock = await req(P2, "POST", "/v1/space/login", { body: { name: OWNER, password: PW } });
  check(goodDuringLock.status === 200 && goodDuringLock.json.token, "CC-09 正确口令不受爆破锁影响（200）", goodDuringLock.text.slice(0, 120));
  const cfgDuringLock = await req(P2, "GET", "/v1/config", { token: tokenGood });
  check(cfgDuringLock.status === 200, "CC-09 带对令牌的请求不受锁影响");
  await app2.close();

  /* CC-10 持久化 */
  await app.close();
  const app3 = mod.createControlServer({ dataDir: dir, controlToken: ADMIN, port: 0, repo: REPO });
  check(app3.ensureBootstrap() === null, "CC-10 重启后 ensureBootstrap 返回 null（不再生成绑定码）");
  check(!fs.existsSync(app3.files.bootstrap), "CC-10 重启后无残留 bootstrap.txt");
  const P3 = (await app3.listen()).port;
  const h3 = await req(P3, "GET", "/healthz");
  check(h3.json.bootstrapped === true, "CC-10 重启后 bootstrapped=true");
  const login3 = await req(P3, "POST", "/v1/space/login", { body: { name: OWNER, password: PW } });
  check(login3.status === 200 && login3.json.token.startsWith("bbd_"), "CC-10 重启后原口令仍可登录");
  const token3 = login3.json.token;

  /* CC-11 协议 */
  const nf = await req(P3, "GET", "/nope");
  check(nf.status === 404 && nf.json.error === "not_found", "CC-11 未知路由 404");
  const bj = await req(P3, "POST", "/v1/space/login", { rawBody: "{not json" });
  check(bj.status === 400 && bj.json.error === "bad_json", "CC-11 坏 JSON 400");
  const mm = await req(P3, "GET", "/v1/space/login");
  check(mm.status === 405 && mm.json.error === "method_not_allowed", "CC-11 错方法 405");
  const big = await req(P3, "POST", "/v1/space/login", { rawBody: JSON.stringify({ name: "x", password: "y".repeat(70000) }) });
  check(big.status === 413 && big.json.error === "body_too_large", "CC-11 超大 body 413", big.text);
  const badTok = await req(P3, "GET", "/v1/config", { token: "bbd_" + "0".repeat(48) });
  check(badTok.status === 401 && badTok.json.error === "unauthorized", "CC-11 伪造令牌 401");
  const noCred = await req(P3, "POST", "/v1/space/revoke", { token: token3, body: {} });
  check(noCred.status === 403, "CC-11 设备令牌 revoke 仍 403");
  await app3.close();

  /* CC-12 CORS */
  const app4 = mod.createControlServer({ dataDir: mkTmp(), controlToken: ADMIN, port: 0, corsOrigins: ["https://app.ai-bot.cc"] });
  app4.ensureBootstrap();
  const P4 = (await app4.listen()).port;
  const pre = await req(P4, "OPTIONS", "/v1/space/login", { headers: { origin: "https://app.ai-bot.cc" } });
  check(pre.status === 204 && pre.headers["access-control-allow-origin"] === "https://app.ai-bot.cc", "CC-12 白名单 Origin OPTIONS 204 + ACAO", pre.headers);
  const evil = await req(P4, "GET", "/healthz", { headers: { origin: "https://evil.example" } });
  check(!evil.headers["access-control-allow-origin"], "CC-12 非白名单 Origin 不回 ACAO");
  await app4.close();

  /* CC-13 边界与模板 */
  const src = read("hosts/shared/cloud_control_server.js");
  const reqs = [...src.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
  check(reqs.every((x) => x.startsWith(".") || ["http", "fs", "path", "crypto"].includes(x)), "CC-13 零第三方依赖（仅内置 + 本地模块）", reqs);
  check(!/require\(["']electron/.test(src), "CC-13 不依赖 Electron");
  check(src.includes('if (require.main === module) runCli();') || src.includes("if (require.main === module) runCli();"), "CC-13 有 CLI 入口");
  check(fs.existsSync(path.join(ROOT, "scripts/bitbot-control.service.example")), "CC-13 systemd 模板存在");
  check(fs.existsSync(path.join(ROOT, "deploy/control.env.example")), "CC-13 control.env 样例存在");
  check(fs.existsSync(path.join(ROOT, "deploy/control/cloudflared-config.yml.example")), "CC-13 cloudflared 配置样例存在");
  check(fs.existsSync(path.join(ROOT, "deploy/control/README.md")), "CC-13 控制面部署文档存在");
  const svc = fs.existsSync(path.join(ROOT, "scripts/bitbot-control.service.example")) ? read("scripts/bitbot-control.service.example") : "";
  check(svc.includes("CONTROL_PORT=18770") && svc.includes("127.0.0.1") && svc.includes("/etc/bitbot/control.env"), "CC-13 systemd：127.0.0.1:18770 + control.env");
  const gate = read("scripts/gate.js");
  check(gate.includes("prove_cloud_control"), "CC-13 gate.js 已登记 prove_cloud_control");

  console.log(`\nprove_cloud_control: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error("prove_cloud_control crashed:", err);
  process.exit(1);
});