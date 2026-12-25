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
 * CC-14 bind-repo：未登录 401 / 普通成员设备 403 owner_only / 格式错 400 bad_repo / 仓库不存在 404 /
 *       GitHub 不可达 502 / owner 设备（首签 + 后再登录的）成功改绑并落盘 / 幂等 changed:false / 非法方法 405
 * CC-15 invite + redeem：非 owner 403；owner 发 8 位一次性码（只落 sha256、TTL 10min）；错码 401；
 *       弱口令/重名不消费邀请；正确兑换签发 bbd_、role=member、邀请即焚；同码再用 401；过期 401
 * CC-16 POST /v1/config：成员设备 403 owner_only；秘密键名 400 secret_key_not_allowed；
 *       非白名单 400 field_not_writable；owner 白名单字段合并落盘；GET 仍脱敏且不丢原有秘密
 * CC-17 静态：路由与文档锚点在位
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
  check(reqs.every((x) => x.startsWith(".") || ["http", "https", "fs", "path", "crypto"].includes(x)), "CC-13 零第三方依赖（仅内置 + 本地模块）", reqs);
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

  /* CC-14 / CC-15 / CC-16：新路由（独立实例 + 可注入仓库校验 + 可推进时钟） */
  let fakeNow = "2026-12-20T05:00:00.000Z";
  let repoCheck = async (owner, name) => (owner === "JXzfluser" && name === "bitbot-space" ? { ok: true } : { ok: false, error: "repo_not_found" });
  const dir5 = mkTmp();
  const app5 = mod.createControlServer({
    dataDir: dir5,
    controlToken: ADMIN,
    port: 0,
    repo: REPO,
    spaceName: NAME,
    now: () => fakeNow,
    githubRepoCheck: (owner, name) => repoCheck(owner, name),
  });
  const code5 = app5.ensureBootstrap();
  const P5 = (await app5.listen()).port;
  const boot5 = await req(P5, "POST", "/v1/space/bootstrap", { body: { code: code5, name: OWNER, password: PW, device_name: "桌面 A" } });
  const ownerTokA = boot5.json && boot5.json.token;
  const loginOwner5 = await req(P5, "POST", "/v1/space/login", { body: { name: OWNER, password: PW, device_name: "桌面 B" } });
  const ownerTokB = loginOwner5.json && loginOwner5.json.token;
  check(Boolean(ownerTokA) && Boolean(ownerTokB), "CC-14 前置：owner 首签设备与再登录设备都拿到令牌");
  const memRow = JSON.parse(fs.readFileSync(app5.files.members, "utf8")).members.find((m) => m.role === "owner");
  check(Array.isArray(memRow.device_ids) && memRow.device_ids.length === 2, "CC-14 owner 成员记录了 2 台 owner 设备 id", memRow.device_ids);

  r = await req(P5, "POST", "/v1/space/bind-repo", { body: { repo: "JXzfluser/bitbot-space" } });
  check(r.status === 401 && r.json.error === "unauthorized", "CC-14 bind-repo 未登录 401");
  r = await req(P5, "GET", "/v1/space/bind-repo", { token: ownerTokA });
  check(r.status === 405 && r.json.error === "method_not_allowed", "CC-14 bind-repo 错方法 405");
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: "not-a-repo" } });
  check(r.status === 400 && r.json.error === "bad_repo", "CC-14 bind-repo 格式错 400 bad_repo", r.text);
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: "a/b/c" } });
  check(r.status === 400 && r.json.error === "bad_repo", "CC-14 bind-repo 多段路径 400");
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: "alice/nope" } });
  check(r.status === 404 && r.json.error === "repo_not_found" && /allow_private/.test(r.json.hint || ""), "CC-14 仓库不存在/私有 404 repo_not_found + allow_private 提示", r.text);
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: "alice/nope" } });
  check(!/alice\/nope/.test(fs.readFileSync(app5.files.space, "utf8")), "CC-14 被拒的商业绑定不落盘");
  repoCheck = async () => { throw new Error("network down"); };
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: "alice/bitbot-space" } });
  check(r.status === 502 && r.json.error === "github_unreachable", "CC-14 GitHub 校验异常 → 502 github_unreachable", r.text);
  repoCheck = async (owner, name) => (owner === "JXzfluser" && name === "bitbot-space" ? { ok: true } : { ok: false, error: "repo_not_found" });
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: REPO } });
  check(r.status === 200 && r.json.ok === true && r.json.repo === REPO && r.json.changed === false && layout.validateSpaceManifest(r.json.space).ok, "CC-14 owner 设备同仓幂等 200 changed:false", r.text);
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokB, body: { repo: "JXzfluser/bitbot-space" } });
  check(r.status === 200 && r.json.verified === true, "CC-14 owner 后登录设备也是 owner 设备（verified:true）");
  /* 私有仓场景：匿名 GitHub 看到 404，owner 带 allow_private:true 才放行并标 verified:false */
  repoCheck = async () => ({ ok: false, error: "repo_not_found" });
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: "JXzfluser/private-space", allow_private: true } });
  check(r.status === 200 && r.json.verified === false && r.json.changed === true && r.json.space.repo === "JXzfluser/private-space", "CC-14 私有仓 allow_private:true → 200 verified:false 改绑", r.text);
  check(JSON.parse(fs.readFileSync(app5.files.space, "utf8")).repo === "JXzfluser/private-space", "CC-14 改绑后 space.json 落盘新仓库");
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: "JXzfluser/private-space", allow_private: "yes" } });
  check(r.status === 404, "CC-14 allow_private 只认布尔 true", r.text);
  repoCheck = async (owner, name) => (owner === "JXzfluser" && name === "bitbot-space" ? { ok: true } : { ok: false, error: "repo_not_found" });
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: ownerTokA, body: { repo: REPO } });
  check(r.status === 200 && r.json.verified === true && r.json.space.repo === REPO, "CC-14 改回 JXzfluser/bitbot-space");
  const space5 = JSON.parse(fs.readFileSync(app5.files.space, "utf8"));
  check(space5.repo === REPO && layout.validateSpaceManifest(space5).ok, "CC-14 space.json 落盘且清单合法");
  r = await req(P5, "POST", "/v1/space/bind-repo", { rawBody: "{bad" , token: ownerTokA });
  check(r.status === 400 && r.json.error === "bad_json", "CC-14 bind-repo 坏 JSON 400");

  /* CC-15 invite / redeem */
  r = await req(P5, "POST", "/v1/space/invite", { body: {} });
  check(r.status === 401, "CC-15 invite 未登录 401");
  r = await req(P5, "POST", "/v1/space/invite", { token: ownerTokA, body: { ttl_sec: 7 } });
  const invRes = r.json || {};
  check(r.status === 200 && r.json.ok === true && typeof invRes.code === "string" && new RegExp("^[" + mod.BOOTSTRAP_ALPHABET + "]{8}$").test(invRes.code) && invRes.ttl_sec === 60, "CC-15 owner 发邀请码（8 位、TTL 下限 60s）", r.text);
  const invCode = invRes.code;
  check(r.json && r.json.expires_at === new Date(Date.parse("2026-12-20T05:00:00.000Z") + 60000).toISOString(), "CC-15 expires_at 按注入时钟计算", r.json && r.json.expires_at);
  const invRaw = fs.readFileSync(app5.files.invites, "utf8");
  check(!invRaw.includes(invCode) && invRaw.includes(crypto.createHash("sha256").update(invCode, "utf8").digest("hex")), "CC-15 invites.json 只存 sha256、不存明文邀请码");
  check((fs.statSync(app5.files.invites).mode & 0o777) === 0o600, "CC-15 invites.json 0600");
  r = await req(P5, "POST", "/v1/space/invite", { token: ownerTokA, rawBody: "{oops" });
  check(r.status === 400 && r.json.error === "bad_json", "CC-15 invite 坏 JSON 400");

  r = await req(P5, "POST", "/v1/space/redeem", { body: { code: "WRONGINV", name: "李四", password: PW } });
  check(r.status === 401 && r.json.error === "invalid_invite", "CC-15 错邀请码 401 invalid_invite", r.text);
  r = await req(P5, "POST", "/v1/space/redeem", { body: { code: invCode, name: "李四", password: "short" } });
  check(r.status === 400 && r.json.error === "weak_password", "CC-15 弱口令 400（不消费邀请）", r.text);
  r = await req(P5, "POST", "/v1/space/redeem", { body: { code: invCode, name: OWNER, password: PW } });
  check(r.status === 409 && r.json.error === "name_taken", "CC-15 重名 409（不消费邀请）", r.text);
  r = await req(P5, "POST", "/v1/space/redeem", { body: { code: invCode, name: "李四", password: PW, device_name: "手机 · 李四" } });
  const memberTok = r.json && r.json.token;
  check(r.status === 200 && r.json.ok === true && typeof memberTok === "string" && memberTok.startsWith("bbd_") && r.json.member.role === "member", "CC-15 正确兑换 → 200 签发 member 设备令牌", r.text && r.text.slice(0, 160));
  check(r.json && r.json.space && r.json.space.space_id === space5.space_id, "CC-15 兑换返回同一空间清单");
  check(!/pw_hash|pw_salt/.test(r.text), "CC-15 兑换响应不含口令字段");
  r = await req(P5, "POST", "/v1/space/redeem", { body: { code: invCode, name: "王五", password: PW } });
  check(r.status === 401 && r.json.error === "invalid_invite", "CC-15 同一邀请码二次使用 401（一次性）", r.text);

  /* member 设备不能当 owner 用 */
  r = await req(P5, "POST", "/v1/space/invite", { token: memberTok, body: {} });
  check(r.status === 403 && r.json.error === "owner_only", "CC-15 普通成员设备发邀请 403 owner_only", r.text);
  r = await req(P5, "POST", "/v1/space/bind-repo", { token: memberTok, body: { repo: REPO } });
  check(r.status === 403 && r.json.error === "owner_only", "CC-14 普通成员设备 bind-repo 403 owner_only", r.text);
  r = await req(P5, "POST", "/v1/space/redeem", { rawBody: "{oops" });
  check(r.status === 400 && r.json.error === "bad_json", "CC-15 redeem 坏 JSON 400");

  /* 过期邀请码 */
  r = await req(P5, "POST", "/v1/space/invite", { token: ownerTokA, body: {} });
  const expCode = r.json && r.json.code;
  fakeNow = "2026-12-20T05:20:00.000Z";
  r = await req(P5, "POST", "/v1/space/redeem", { body: { code: expCode, name: "赵六", password: PW } });
  check(r.status === 401 && r.json.error === "invalid_invite", "CC-15 过期邀请码 401 invalid_invite", r.text);
  fakeNow = "2026-12-20T05:25:00.000Z";

  /* CC-16 POST /v1/config 白名单 */
  fs.writeFileSync(app5.files.config, JSON.stringify({ llm: { api_key: "sk-keep-me", model: "old-model" }, wechat: { app_secret: "wx-secret", appid: "wx1", dry_run: true }, approve: { send: "allow" } }, null, 2));
  r = await req(P5, "POST", "/v1/config", { token: memberTok, body: { llm: { model: "x" } } });
  check(r.status === 403 && r.json.error === "owner_only", "CC-16 成员设备写配置 403 owner_only", r.text);
  r = await req(P5, "POST", "/v1/config", { token: ownerTokA, body: { llm: { api_key: "sk-injected" } } });
  check(r.status === 400 && r.json.error === "secret_key_not_allowed", "CC-16 秘密键名 400 secret_key_not_allowed", r.text);
  r = await req(P5, "POST", "/v1/config", { token: ownerTokA, body: { evil: { key: 1 } } });
  check(r.status === 400 && r.json.error === "field_not_writable" && Array.isArray(r.json.fields) && r.json.fields.includes("evil.key"), "CC-16 非白名单字段 400 field_not_writable", r.text);
  r = await req(P5, "POST", "/v1/config", { token: ownerTokA, body: {} });
  check(r.status === 400 && r.json.error === "patch_required", "CC-16 空 patch 400");
  const cfgBefore = fs.readFileSync(app5.files.config, "utf8");
  check(cfgBefore.includes("old-model") && !cfgBefore.includes("sk-injected"), "CC-16 被拒写入不落盘");
  r = await req(P5, "POST", "/v1/config", { token: ownerTokA, body: { llm: { model: "deepseek-v3", routing: { default: "deepseek-v3" } }, wechat: { dry_run: false }, approve: { send: "ask" } } });
  check(r.status === 200 && r.json.ok === true && r.json.config.llm.model === "deepseek-v3" && r.json.config.wechat.dry_run === false && r.json.config.approve.send === "ask", "CC-16 owner 写白名单字段 200 并合并", r.text);
  check(r.json && r.json.config.llm.api_key && r.json.config.llm.api_key.configured === true && !r.text.includes("sk-keep-me") && !r.text.includes("wx-secret"), "CC-16 写回响应仍脱敏、原有秘密未丢");
  const cfgDisk = JSON.parse(fs.readFileSync(app5.files.config, "utf8"));
  check(cfgDisk.llm.model === "deepseek-v3" && cfgDisk.llm.api_key === "sk-keep-me" && cfgDisk.llm.routing.default === "deepseek-v3" && cfgDisk.wechat.appid === "wx1" && cfgDisk.wechat.dry_run === false, "CC-16 合并落盘正确、非 patch 字段保留", cfgDisk);
  check((fs.statSync(app5.files.config).mode & 0o777) === 0o600, "CC-16 config.json 0600");
  r = await req(P5, "GET", "/v1/config", { token: memberTok });
  check(r.status === 200 && r.json.config.llm.model === "deepseek-v3" && r.json.config.llm.api_key.configured === true, "CC-16 成员 GET 配置仍脱敏且看到新值");
  r = await req(P5, "PUT", "/v1/config", { token: ownerTokA, body: { llm: { model: "x" } } });
  check(r.status === 405, "CC-16 PUT /v1/config 405");

  /* CC-18 owner 侧设备吊销（第 252 轮）：非当前设备、不吊销最后一名 owner、写审计字段、幂等 */
  r = await req(P5, "GET", "/v1/space/status", { token: ownerTokA });
  const devs5 = (r.json && r.json.devices) || [];
  const devOf = (name) => devs5.find((d) => d && d.name === name) || {};
  const ownerADev = devOf("桌面 A");
  const ownerBDev = devOf("桌面 B");
  const memberDev = devOf("手机 · 李四");
  check(Boolean(ownerADev.id) && Boolean(ownerBDev.id) && Boolean(memberDev.id), "CC-18 前置：能按名称找到 owner A / owner B / 成员设备", devs5.map((d) => d.id + ":" + d.name));
  r = await req(P5, "POST", "/v1/space/devices/revoke", { body: { id: ownerBDev.id } });
  check(r.status === 401 && r.json.error === "unauthorized", "CC-18 未登录吊销 401", r.text);
  r = await req(P5, "GET", "/v1/space/devices/revoke", { token: ownerTokA });
  check(r.status === 405 && r.json.error === "method_not_allowed", "CC-18 错方法 405", r.text);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: ownerTokA, rawBody: "{oops" });
  check(r.status === 400 && r.json.error === "bad_json", "CC-18 坏 JSON 400", r.text);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: ownerTokA, body: {} });
  check(r.status === 400 && r.json.error === "device_id_required", "CC-18 缺设备 id 400 device_id_required", r.text);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: ownerTokA, body: { id: "dev-nope" } });
  check(r.status === 404 && r.json.error === "device_not_found", "CC-18 未知设备 404 device_not_found", r.text);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: ownerTokA, body: { id: ownerADev.id } });
  check(r.status === 400 && r.json.error === "cannot_revoke_current_device", "CC-18 不能吊销当前设备 400", r.text);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: memberTok, body: { id: ownerBDev.id } });
  check(r.status === 403 && r.json.error === "owner_only", "CC-18 成员设备吊销 403 owner_only", r.text);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: ownerTokA, body: { id: ownerBDev.id } });
  const revokedAtB = r.json && r.json.revoked_at;
  check(r.status === 200 && r.json.ok === true && r.json.already_revoked === false && Boolean(revokedAtB), "CC-18 owner A 吊销 owner B 设备 200", r.text);
  r = await req(P5, "GET", "/v1/space/status", { token: ownerTokB });
  check(r.status === 401 && r.json.error === "unauthorized", "CC-18 被吊销的 owner B 令牌立刻 401", r.text);
  const diskDevices = JSON.parse(fs.readFileSync(app5.files.devices, "utf8")).devices;
  const diskB = diskDevices.find((d) => d.id === ownerBDev.id) || {};
  check(diskB.revoked_at === revokedAtB && diskB.revoked_by === ownerADev.id && diskB.revoked_by_role === "device", "CC-18 落盘记录 revoked_at / revoked_by / revoked_by_role", diskB);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: ownerTokA, body: { id: ownerBDev.id } });
  check(r.status === 200 && r.json.ok === true && r.json.already_revoked === true && r.json.revoked_at === revokedAtB, "CC-18 重复吊销幂等 200 already_revoked:true 且时间不变", r.text);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: ownerTokA, body: { id: memberDev.id } });
  check(r.status === 200 && r.json.ok === true, "CC-18 owner 吊销成员设备 200", r.text);
  r = await req(P5, "GET", "/v1/space/status", { token: memberTok });
  check(r.status === 401 && r.json.error === "unauthorized", "CC-18 被吊销的成员令牌立刻 401", r.text);
  r = await req(P5, "POST", "/v1/space/devices/revoke", { token: ADMIN, body: { id: ownerADev.id } });
  check(r.status === 400 && r.json.error === "last_owner_device", "CC-18 新路由拒绝吊销最后一名 owner 的可用设备 400 last_owner_device", r.text);
  r = await req(P5, "GET", "/v1/space/status", { token: ownerTokA });
  const finalDevs = (r.json && r.json.devices) || [];
  const finalA = finalDevs.find((d) => d.id === ownerADev.id) || {};
  const finalB = finalDevs.find((d) => d.id === ownerBDev.id) || {};
  check(finalA.revoked === false && finalB.revoked === true && finalB.revoked_by === ownerADev.id, "CC-18 状态接口反映吊销结果且带 revoked_by", { a: finalA.revoked, b: finalB.revoked, by: finalB.revoked_by });
  const uiSrc252 = read("hosts/desktop/features/space_sync.js");
  check(uiSrc252.includes("space-devices-list") && uiSrc252.includes("spaceSyncDeviceRevokeConfirm") && uiSrc252.includes("revokeDevice"), "CC-18 桌面「账号与同步」已接入设备列表与二次确认移除");
  const preloadSrc252 = read("hosts/desktop/preload.js");
  check(preloadSrc252.includes("bitbot:space:control:revokeDevice") && read("hosts/desktop/ipc/space_sync.js").includes("bitbot:space:control:revokeDevice"), "CC-18 preload 与 IPC 已暴露 revokeDevice");
  await app5.close();

  /* CC-17 静态锚点 */
  const ctrlSrc = read("hosts/shared/cloud_control_server.js");
  check(ctrlSrc.includes("/v1/space/bind-repo") && ctrlSrc.includes("/v1/space/invite") && ctrlSrc.includes("/v1/space/redeem") && ctrlSrc.includes("CONFIG_WRITE_WHITELIST"), "CC-17 新路由与配置白名单在源码中");
  check(typeof mod.flattenLeafPaths === "function" && typeof mod.deepMerge === "function" && mod.REPO_RE.test("a/b") && !mod.REPO_RE.test("a/b/c"), "CC-17 导出辅助函数与 REPO_RE 行为正确");
  const designSrc = read("docs/design/cloudflare-github-multidevice-plan.md");
  check(designSrc.includes("bind-repo") && designSrc.includes("invite"), "CC-17 设计文档记录了路由");

  console.log(`\nprove_cloud_control: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error("prove_cloud_control crashed:", err);
  process.exit(1);
});