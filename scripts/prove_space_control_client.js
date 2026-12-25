#!/usr/bin/env node
"use strict";

/**
 * prove_space_control_client.js — 第 237 轮：控制面客户端 + 桌面 IPC 通道（ADR 0018 D2）。
 *
 * CSC-01 publicInfo：200 回传空间信息；网络失败归一 network。
 * CSC-02 invite：缺令牌 not_connected；401/403 错误码透传；200 回传加入码/过期时间/TTL；network；ttl_sec 透传。
 * CSC-03 redeem：401 invalid_invite；400 weak_password；409 name_taken；200 回传令牌/成员/设备/空间；body 用 device_name；network。
 * CSC-03b login：401 invalid_credentials / 429 too_many_auth_failures / 200 回传令牌+成员；body 用 device_name；缺字段原样提交。
 * CSC-04 bindRepo：400 bad_repo；404 repo_not_found + hint；502 github_unreachable；200 verified/changed/space；
 *        allow_private → allow_private:true；缺令牌 not_connected；network。
 * CSC-05 静态与 IPC：零第三方依赖；令牌只进 Authorization 头；preload 暴露控制面通道；
 *        IPC 注册冒烟（注入假控制客户端：join 落控制面状态、invite/bindRepo 透传、disconnect 清令牌）。
 * CSC-06 成员列表与退出账号（第 239 轮）：members 走 GET /v1/space/status 并白名单挑字段（不带口令哈希/令牌哈希）；
 *        未登录 not_connected；失败码透传；logout 只清控制令牌与 state.control、保留数据仓库字段（owner/repo/branch）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const mod = require("../hosts/shared/space_control_client");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const SRC = read("hosts/shared/space_control_client.js");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

/** 假 fetch：按队列返回 { status, json }；记录请求以核对令牌只进头、不进 URL/body。 */
function fakeFetch(queue) {
  const calls = [];
  const impl = async (url, init) => {
    const next = calls.length < queue.length ? queue[calls.length] : queue[queue.length - 1];
    calls.push({ url, init });
    return { status: next.status, json: async () => next.json };
  };
  return { impl, calls };
}

async function main() {
  /* CSC-01 publicInfo */
  {
    const f = fakeFetch([{ status: 200, json: { ok: true, name: "zfl 的空间", bootstrapped: true } }]);
    const c = mod.createSpaceControlClient({ fetchImpl: f.impl });
    const r = await c.publicInfo();
    check(r.ok === true && r.bootstrapped === true && r.name === "zfl 的空间", "CSC-01 publicInfo 200 回传空间信息", r);
    check(!/Bearer/.test(f.calls[0].url), "CSC-01 publicInfo 匿名调用 URL 不带令牌");
    const net = mod.createSpaceControlClient({ fetchImpl: async () => { throw new Error("down"); } });
    const rn = await net.publicInfo();
    check(rn.ok === false && rn.code === "network", "CSC-01 网络失败归一 network", rn);
  }

  /* CSC-02 invite */
  {
    const c = mod.createSpaceControlClient({ fetchImpl: async () => ({ status: 200, json: { ok: true, code: "ABCDEFGH", expires_at: "2026-12-20T05:10:00.000Z", ttl_sec: 600 } }) });
    const r = await c.invite({ token: "bbd_test" });
    check(r.ok === true && r.code === "ABCDEFGH" && r.ttl_sec === 600 && r.expires_at === "2026-12-20T05:10:00.000Z", "CSC-02 invite 200 回传加入码/过期/TTL", r);
    const miss = await c.invite({ token: "" });
    check(miss.ok === false && miss.code === "not_connected", "CSC-02 缺令牌 → not_connected", miss);
    const f401 = fakeFetch([{ status: 401, json: { ok: false, error: "unauthorized" } }]);
    const c401 = mod.createSpaceControlClient({ fetchImpl: f401.impl });
    const r401 = await c401.invite({ token: "bbd_test" });
    check(r401.ok === false && r401.status === 401 && r401.code === "unauthorized", "CSC-02 401 错误码透传", r401);
    const f403 = fakeFetch([{ status: 403, json: { ok: false, error: "owner_only" } }]);
    const c403 = mod.createSpaceControlClient({ fetchImpl: f403.impl });
    const r403 = await c403.invite({ token: "bbd_member" });
    check(r403.ok === false && r403.code === "owner_only", "CSC-02 403 owner_only 透传", r403);
    const net = mod.createSpaceControlClient({ fetchImpl: async () => { throw new Error("down"); } });
    const rn = await net.invite({ token: "bbd_test" });
    check(rn.ok === false && rn.code === "network", "CSC-02 invite 网络失败 network", rn);
    const fTtl = fakeFetch([{ status: 200, json: { ok: true, code: "ABCDEFGH", ttl_sec: 60 } }]);
    const cTtl = mod.createSpaceControlClient({ fetchImpl: fTtl.impl });
    await cTtl.invite({ token: "bbd_test", ttlSec: 90 });
    const body = JSON.parse(fTtl.calls[0].init.body);
    check(body.ttl_sec === 90, "CSC-02 ttl_sec 透传到请求体", body);
  }

  /* CSC-03 redeem */
  {
    const f401 = fakeFetch([{ status: 401, json: { ok: false, error: "invalid_invite" } }]);
    const c401 = mod.createSpaceControlClient({ fetchImpl: f401.impl });
    const r401 = await c401.redeem({ code: "WRONG", name: "李四", password: "correct-horse-battery-1" });
    check(r401.ok === false && r401.code === "invalid_invite", "CSC-03 错码/过期 → invalid_invite", r401);
    const f400 = fakeFetch([{ status: 400, json: { ok: false, error: "weak_password" } }]);
    const c400 = mod.createSpaceControlClient({ fetchImpl: f400.impl });
    const r400 = await c400.redeem({ code: "ABCDEFGH", name: "李四", password: "short" });
    check(r400.ok === false && r400.code === "weak_password", "CSC-03 弱口令 → weak_password", r400);
    const f409 = fakeFetch([{ status: 409, json: { ok: false, error: "name_taken" } }]);
    const c409 = mod.createSpaceControlClient({ fetchImpl: f409.impl });
    const r409 = await c409.redeem({ code: "ABCDEFGH", name: "张三", password: "correct-horse-battery-1" });
    check(r409.ok === false && r409.code === "name_taken", "CSC-03 重名 → name_taken", r409);
    const fOk = fakeFetch([{ status: 200, json: { ok: true, token: "bbd_new", member: { id: "mem-1", name: "李四", role: "member" }, device: { id: "dev-x", name: "手机 · 李四" }, space: { space_id: "space-1", repo: "JXzfluser/bitbot-space" } } }]);
    const cOk = mod.createSpaceControlClient({ fetchImpl: fOk.impl });
    const rOk = await cOk.redeem({ code: "ABCDEFGH", name: "李四", password: "correct-horse-battery-1", deviceName: "手机 · 李四" });
    check(rOk.ok === true && rOk.token === "bbd_new" && rOk.member.role === "member" && rOk.device.id === "dev-x" && rOk.space.space_id === "space-1", "CSC-03 兑换 200 回传令牌/成员/设备/空间", rOk);
    const bOk = JSON.parse(fOk.calls[0].init.body);
    check(bOk.code === "ABCDEFGH" && bOk.name === "李四" && bOk.device_name === "手机 · 李四" && bOk.password === "correct-horse-battery-1", "CSC-03 请求体字段名 device_name / code / name / password", bOk);
    const net = mod.createSpaceControlClient({ fetchImpl: async () => { throw new Error("down"); } });
    const rn = await net.redeem({ code: "ABCDEFGH", name: "李四", password: "correct-horse-battery-1" });
    check(rn.ok === false && rn.code === "network", "CSC-03 redeem 网络失败 network", rn);
  }

  /* CSC-03b login */
  {
    const f401 = fakeFetch([{ status: 401, json: { ok: false, error: "invalid_credentials" } }]);
    const c401 = mod.createSpaceControlClient({ fetchImpl: f401.impl });
    const r401 = await c401.login({ name: "张三", password: "wrong-password-123" });
    check(r401.ok === false && r401.code === "invalid_credentials" && r401.status === 401, "CSC-03b 登录失败 → invalid_credentials", r401);
    const f429 = fakeFetch([{ status: 429, json: { ok: false, error: "too_many_auth_failures", retry_after_ms: 30000 } }]);
    const c429 = mod.createSpaceControlClient({ fetchImpl: f429.impl });
    const r429 = await c429.login({ name: "张三", password: "x" });
    check(r429.ok === false && r429.code === "too_many_auth_failures", "CSC-03b 限速 429 → too_many_auth_failures", r429);
    const fOk = fakeFetch([{ status: 200, json: { ok: true, token: "bbd_owner", member: { id: "mem-0", name: "张三", role: "owner" }, device: { id: "dev-own", name: "桌面 · 测试" }, space: { space_id: "space-1" } } }]);
    const cOk = mod.createSpaceControlClient({ fetchImpl: fOk.impl });
    const rOk = await cOk.login({ name: "张三", password: "correct-horse-battery-1", deviceName: "桌面 · 测试" });
    check(rOk.ok === true && rOk.token === "bbd_owner" && rOk.member.role === "owner" && rOk.device.id === "dev-own", "CSC-03b 登录 200 回传令牌/成员/设备", rOk);
    const b = JSON.parse(fOk.calls[0].init.body);
    check(b.name === "张三" && b.password === "correct-horse-battery-1" && b.device_name === "桌面 · 测试" && !/token/i.test(fOk.calls[0].url), "CSC-03b 登录请求体 device_name、URL 不带令牌", b);
    check(!("authorization" in fOk.calls[0].init.headers), "CSC-03b 登录是匿名请求（不带 Authorization）", fOk.calls[0].init.headers);
    const net = mod.createSpaceControlClient({ fetchImpl: async () => { throw new Error("down"); } });
    const rn = await net.login({ name: "张三", password: "x" });
    check(rn.ok === false && rn.code === "network", "CSC-03b 登录网络失败 network", rn);
  }

  /* CSC-04 bindRepo */
  {
    const c = mod.createSpaceControlClient({ fetchImpl: async () => ({ status: 200, json: { ok: true, repo: "JXzfluser/bitbot-space", changed: false, verified: false, space: { space_id: "space-1" } } }) });
    const r = await c.bindRepo({ token: "bbd_test", repo: "JXzfluser/bitbot-space", allowPrivate: true });
    check(r.ok === true && r.repo === "JXzfluser/bitbot-space" && r.verified === false && r.space.space_id === "space-1", "CSC-04 绑定 200 回传 verified/space", r);
    const fBad = fakeFetch([{ status: 400, json: { ok: false, error: "bad_repo", hint: "owner/name" } }]);
    const cBad = mod.createSpaceControlClient({ fetchImpl: fBad.impl });
    const rBad = await cBad.bindRepo({ token: "bbd_test", repo: "not-a-repo" });
    check(rBad.ok === false && rBad.code === "bad_repo" && /owner\/name/.test(rBad.message || ""), "CSC-04 格式错 → bad_repo + hint", rBad);
    const f404 = fakeFetch([{ status: 404, json: { ok: false, error: "repo_not_found", hint: "私有仓提示" } }]);
    const c404 = mod.createSpaceControlClient({ fetchImpl: f404.impl });
    const r404 = await c404.bindRepo({ token: "bbd_test", repo: "alice/nope" });
    check(r404.ok === false && r404.code === "repo_not_found" && r404.message === "私有仓提示", "CSC-04 404 repo_not_found + hint 透传", r404);
    const f502 = fakeFetch([{ status: 502, json: { ok: false, error: "github_unreachable" } }]);
    const c502 = mod.createSpaceControlClient({ fetchImpl: f502.impl });
    const r502 = await c502.bindRepo({ token: "bbd_test", repo: "alice/x" });
    check(r502.ok === false && r502.code === "github_unreachable", "CSC-04 502 github_unreachable 透传", r502);
    const miss = await c.bindRepo({ token: "", repo: "alice/x" });
    check(miss.ok === false && miss.code === "not_connected", "CSC-04 缺令牌 → not_connected", miss);
    const fPriv = fakeFetch([{ status: 200, json: { ok: true, repo: "JXzfluser/bitbot-space" } }]);
    const cPriv = mod.createSpaceControlClient({ fetchImpl: fPriv.impl });
    await cPriv.bindRepo({ token: "bbd_test", repo: "JXzfluser/bitbot-space", allowPrivate: true });
    const bPriv = JSON.parse(fPriv.calls[0].init.body);
    check(bPriv.allow_private === true, "CSC-04 allowPrivate:true → body allow_private:true", bPriv);
    await cPriv.bindRepo({ token: "bbd_test", repo: "JXzfluser/bitbot-space" });
    const bPub = JSON.parse(fPriv.calls[1].init.body);
    check(!("allow_private" in bPub), "CSC-04 非私有仓不带 allow_private 字段", bPub);
    const net = mod.createSpaceControlClient({ fetchImpl: async () => { throw new Error("down"); } });
    const rn = await net.bindRepo({ token: "bbd_test", repo: "alice/x" });
    check(rn.ok === false && rn.code === "network", "CSC-04 bindRepo 网络失败 network", rn);
    /* 第 252 轮：owner 移除设备（POST /v1/space/devices/revoke） */
    const rvCalls = [];
    const cRv = mod.createSpaceControlClient({ base: "https://api.example", fetchImpl: async (url, init) => { rvCalls.push({ url, init }); return { status: 200, json: async () => ({ ok: true, id: "dev-old", revoked_at: "2026-12-20T06:00:00.000Z", already_revoked: false }) }; } });
    const rv = await cRv.revokeDevice({ token: "bbd_test", id: " dev-old " });
    const rvBody = JSON.parse(rvCalls[0].init.body);
    check(rv.ok === true && rv.status === 200 && /\/v1\/space\/devices\/revoke$/.test(rvCalls[0].url) && rvCalls[0].init.method === "POST" && rvBody.id === "dev-old", "CSC-04 revokeDevice POST /v1/space/devices/revoke 且 id 去空白", rv);
    check(rvCalls[0].init.headers.authorization === "Bearer bbd_test" && !JSON.stringify(rvCalls[0].url).includes("bbd_test"), "CSC-04 revokeDevice 令牌只进 Bearer 头、不进 URL");
    const rvNoTok = await cRv.revokeDevice({ id: "dev-old" });
    check(rvNoTok.ok === false && rvNoTok.code === "not_connected" && rvCalls.length === 1, "CSC-04 revokeDevice 未登录本地拒绝 not_connected", rvNoTok);
    const rvDeny = mod.createSpaceControlClient({ fetchImpl: async () => ({ status: 400, json: async () => ({ ok: false, error: "last_owner_device" }) }) });
    const rvDenyRes = await rvDeny.revokeDevice({ token: "bbd_test", id: "dev-own" });
    check(rvDenyRes.ok === false && rvDenyRes.code === "last_owner_device" && rvDenyRes.status === 400, "CSC-04 revokeDevice 透传服务端 last_owner_device 错误码", rvDenyRes);
  }

  /* CSC-05 静态与 IPC 冒烟 */
  const requires = [...SRC.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
  check(requires.every((x) => x.startsWith(".") || ["fs", "path", "crypto"].includes(x)), "CSC-05 客户端零第三方依赖（仅内置 + 本地）", requires);
  check(/headers\.authorization = "Bearer " \+ token/.test(SRC), "CSC-05 令牌只进 Authorization Bearer 头", "");
  check(!SRC.includes("token=") && !/url.*token/.test(SRC), "CSC-05 令牌不进 URL 查询串", "");

  const preload = read("hosts/desktop/preload.js");
  check(["bitbot:space:control:status", "bitbot:space:control:invite", "bitbot:space:control:join", "bitbot:space:control:bindRepo", "bitbot:space:control:login", "bitbot:space:control:members", "bitbot:space:control:logout", "bitbot:space:control:revokeDevice"].every((c) => preload.includes(c)), "CSC-05 preload 暴露控制面通道（含 login/members/logout/revokeDevice）");

  const gateSrc = read("scripts/gate.js");
  check(gateSrc.includes("prove_space_control_client"), "CSC-05 gate.js 登记 prove_space_control_client");

  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-csc-"));
  const handlers = new Map();
  const fakeIpc = { handle(ch, fn) { handlers.set(ch, fn); } };
  const ipcMod = require(path.join(ROOT, "hosts/desktop/ipc/space_sync.js"));
  check(typeof ipcMod.register === "function", "CSC-05 ipc/space_sync.js 导出 register(ctx)");
  const calls = { invite: [], bindRepo: [], login: [], getStatus: [], revokeDevice: [] };
  let getStatusRes = null;
  const STATUS_OK = {
    ok: true,
    role: "device",
    members: [
      { id: "mem-0", name: "张三", role: "owner", created_at: "2026-12-20T01:00:00.000Z", pw_hash: "SECRET_HASH", pw_salt: "SECRET_SALT" },
      { id: "mem-1", name: "李四", role: "member", created_at: "2026-12-20T02:00:00.000Z", pw_hash: "SECRET_HASH2", pw_salt: "SECRET_SALT2" },
    ],
    devices: [
      { id: "dev-own", name: "桌面 · 测试", scopes: ["read", "write"], token_hash: "SECRET_TOKEN_HASH", revoked: false, last_seen_at: "2026-12-20T03:00:00.000Z" },
      { id: "dev-old", name: "旧手机", scopes: ["read"], revoked: true, revoked_at: "2026-12-19T00:00:00.000Z" },
    ],
  };
  const fakeCtrl = {
    async getStatus(token) { calls.getStatus.push(token); return getStatusRes || STATUS_OK; },
    async invite(a) { calls.invite.push(a); return { ok: true, code: "ABCDEFGH", expires_at: "2026-12-20T05:10:00.000Z", ttl_sec: 600 }; },
    async login(a) { calls.login.push(a); if (a.password !== "correct-horse-battery-1") return { ok: false, code: "invalid_credentials" }; return { ok: true, token: "bbd_owner", member: { id: "mem-0", name: "张三", role: "owner" }, device: { id: "dev-own", name: "桌面 · 测试" }, space: { space_id: "space-1" } }; },
    async redeem(a) { return { ok: true, token: "bbd_new", member: { id: "mem-1", name: "李四", role: "member" }, device: { id: "dev-x", name: "手机 · 李四" }, space: { space_id: "space-1" } }; },
    async bindRepo(a) { calls.bindRepo.push(a); return { ok: true, repo: a.repo, changed: true, verified: false }; },
    async revokeDevice(a) { calls.revokeDevice.push(a); return { ok: true, id: a.id, revoked_at: "2026-12-20T06:00:00.000Z", already_revoked: false }; },
  };
  ipcMod.register({ ipcMain: fakeIpc, dataRoot: path.join(TMP, "data"), path, controlClient: fakeCtrl });
  const chan = ["bitbot:space:control:status", "bitbot:space:control:invite", "bitbot:space:control:join", "bitbot:space:control:login", "bitbot:space:control:bindRepo", "bitbot:space:control:members", "bitbot:space:control:logout"];
  check(chan.every((c) => handlers.has(c)), "CSC-05 七个控制面通道全部注册", [...handlers.keys()]);

  const st0 = await handlers.get("bitbot:space:control:status")();
  check(st0.ok === true && st0.connected === false, "CSC-05 未连接控制面如实 connected:false", st0);
  const inv0 = await handlers.get("bitbot:space:control:invite")();
  check(inv0.ok === false && inv0.code === "not_connected", "CSC-05 未登录时 invite 拒绝 not_connected", inv0);
  const join = await handlers.get("bitbot:space:control:join")(null, { code: "ABCDEFGH", name: "李四", password: "correct-horse-battery-1", deviceName: "手机 · 李四" });
  check(join.ok === true && join.status.connected === true && join.status.role === "member" && join.status.name === "李四" && join.status.deviceId === "dev-x" && join.status.spaceId === "space-1", "CSC-05 join 成功落控制面状态（角色/昵称/设备/空间）", join.status);
  const st1 = await handlers.get("bitbot:space:control:status")();
  check(st1.connected === true && st1.name === "李四", "CSC-05 重读状态：控制面已连接", st1);
  const inv1 = await handlers.get("bitbot:space:control:invite")();
  check(inv1.ok === true && inv1.code === "ABCDEFGH", "CSC-05 join 后 invite 透传到控制面", inv1);
  check(calls.invite[0] && calls.invite[0].token === "bbd_new", "CSC-05 invite 用已存控制令牌调用", calls.invite[0]);
  const bind = await handlers.get("bitbot:space:control:bindRepo")(null, { repo: "JXzfluser/bitbot-space", allowPrivate: true });
  check(bind.ok === true && bind.repo === "JXzfluser/bitbot-space" && bind.verified === false, "CSC-05 bindRepo 透传仓库与私有仓声明", bind);
  check(calls.bindRepo[0] && calls.bindRepo[0].token === "bbd_new" && calls.bindRepo[0].allowPrivate === true, "CSC-05 bindRepo 令牌 + allowPrivate 入参", calls.bindRepo[0]);
  const disc = await handlers.get("bitbot:space:sync:disconnect")();
  check(disc.ok === true && disc.connected === false, "CSC-05 disconnect 返回仅本机模式", disc);
  const st2 = await handlers.get("bitbot:space:control:status")();
  check(st2.connected === false, "CSC-05 disconnect 后控制面令牌已清空", st2);

  const badLogin = await handlers.get("bitbot:space:control:login")(null, { name: "张三", password: "wrong-password-123" });
  check(badLogin.ok === false && badLogin.code === "invalid_credentials" && (await handlers.get("bitbot:space:control:status")()).connected === false, "CSC-05 登录失败不落令牌、状态仍未连接", badLogin);
  const goodLogin = await handlers.get("bitbot:space:control:login")(null, { name: "张三", password: "correct-horse-battery-1", deviceName: "桌面 · 测试" });
  check(goodLogin.ok === true && goodLogin.status.connected === true && goodLogin.status.role === "owner" && goodLogin.status.name === "张三" && goodLogin.status.deviceId === "dev-own", "CSC-05 login 成功落 owner 控制面状态", goodLogin.status);
  check(calls.login.length === 2 && calls.login[1].deviceName === "桌面 · 测试", "CSC-05 login 透传昵称/口令/设备名", calls.login[1]);
  const invAgain = await handlers.get("bitbot:space:control:invite")();
  check(invAgain.ok === true && calls.invite[calls.invite.length - 1].token === "bbd_owner", "CSC-05 owner 登录后 invite 用新令牌", calls.invite[calls.invite.length - 1]);
  const revIpc = await handlers.get("bitbot:space:control:revokeDevice")(null, { id: "dev-old" });
  check(revIpc.ok === true && revIpc.id === "dev-old" && calls.revokeDevice[0] && calls.revokeDevice[0].token === "bbd_owner" && calls.revokeDevice[0].id === "dev-old", "CSC-05 revokeDevice IPC 用已存控制令牌调用控制面", calls.revokeDevice[0]);

  /* CSC-06 成员列表与退出账号 */
  const mem = await handlers.get("bitbot:space:control:members")();
  check(mem.ok === true && mem.role === "device" && mem.members.length === 2 && mem.members[0].name === "张三" && mem.members[0].role === "owner" && mem.members[1].role === "member", "CSC-06 members 返回会员列表与角色", mem);
  check(calls.getStatus[calls.getStatus.length - 1] === "bbd_owner", "CSC-06 members 用已存控制令牌调 getStatus");
  check(Object.keys(mem.members[0]).sort().join(",") === "createdAt,id,name,role", "CSC-06 成员字段白名单（无口令哈希）", Object.keys(mem.members[0]));
  check(!/SECRET/.test(JSON.stringify(mem)), "CSC-06 响应不含口令哈希/令牌哈希", JSON.stringify(mem).slice(0, 120));
  check(mem.devices.length === 2 && mem.devices[0].revoked === false && mem.devices[1].revoked === true && Object.keys(mem.devices[0]).sort().join(",") === "id,lastSeenAt,name,revoked", "CSC-06 设备字段白名单（含吊销态）", mem.devices);
  getStatusRes = { ok: false, code: "network" };
  const memNet = await handlers.get("bitbot:space:control:members")();
  check(memNet.ok === false && memNet.code === "network", "CSC-06 控制面网络失败原样透传", memNet);
  getStatusRes = null;
  const stPath = path.join(TMP, "space-sync", "state.json");
  const withRepo = JSON.parse(fs.readFileSync(stPath, "utf8"));
  withRepo.owner = "JXzfluser"; withRepo.repo = "bitbot-space"; withRepo.branch = "main"; withRepo.deviceId = "dev-abcd1234"; withRepo.role = "owner";
  fs.writeFileSync(stPath, JSON.stringify(withRepo, null, 2));
  const out = await handlers.get("bitbot:space:control:logout")();
  check(out.ok === true && out.connected === false && out.repoStillConnected === true && out.status.connected === false, "CSC-06 logout 只清控制面登录、标记数据仓库仍连接", out);
  const afterState = JSON.parse(fs.readFileSync(stPath, "utf8"));
  check(!afterState.control && afterState.owner === "JXzfluser" && afterState.repo === "bitbot-space" && afterState.deviceId === "dev-abcd1234", "CSC-06 logout 后 state 保留 owner/repo/branch/deviceId，仅删 control", afterState);
  const memAfter = await handlers.get("bitbot:space:control:members")();
  check(memAfter.ok === false && memAfter.code === "not_connected", "CSC-06 退出后 members 拒绝 not_connected", memAfter);
  const revAfter = await handlers.get("bitbot:space:control:revokeDevice")(null, { id: "dev-old" });
  check(revAfter.ok === false && revAfter.code === "not_connected", "CSC-06 退出后 revokeDevice 拒绝 not_connected", revAfter);
  const stAfter = await handlers.get("bitbot:space:control:status")();
  check(stAfter.connected === false && stAfter.memberId === null, "CSC-06 退出后状态未连接、memberId 清空", stAfter);

  /* CSC-07 第 244 轮真机暴露：先登录账号再连接数据仓库，connect 重建 state 不得把 state.control 抹掉。 */
  {
    const TMP2 = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-csc2-"));
    const handlers2 = new Map();
    const fakeIpc2 = { handle(ch, fn) { handlers2.set(ch, fn); } };
    const fakeSyncClient = {
      pull: async () => ({ ok: true, pulled: 0 }),
      status: () => ({ connected: true, cloned: true, lastSyncAt: null, lastError: null }),
      appendEvents: async () => ({ ok: true, events: 0 }),
      readSession: () => ({ ok: true, events: [] }),
    };
    const fakeClientLib = {
      async connectGithub() { return { ok: true, owner: "JXzfluser", repo: "bitbot-space", fullName: "JXzfluser/bitbot-space", defaultBranch: "main", initialized: false, manifest: {} }; },
      createSyncClient() { return fakeSyncClient; },
    };
    ipcMod.register({ ipcMain: fakeIpc2, dataRoot: path.join(TMP2, "data"), path, controlClient: fakeCtrl, clientLib: fakeClientLib });
    const login2 = await handlers2.get("bitbot:space:control:login")(null, { name: "张三", password: "correct-horse-battery-1", deviceName: "桌面 · 测试" });
    check(login2.ok === true && login2.status.role === "owner", "CSC-07 登录 owner 成功", login2.status);
    const conn2 = await handlers2.get("bitbot:space:sync:connect")(null, { token: "ghp_fake", owner: "JXzfluser", repo: "bitbot-space" });
    check(conn2.ok === true && conn2.code === "connected" && conn2.status.connected === true, "CSC-07 连接数据仓库成功", { ok: conn2.ok, code: conn2.code });
    const ctl2 = await handlers2.get("bitbot:space:control:status")();
    check(ctl2.connected === true && ctl2.role === "owner" && ctl2.name === "张三" && ctl2.memberId === "mem-0" && ctl2.deviceId === "dev-own" && ctl2.spaceId === "space-1", "CSC-07 连接仓库后账号身份不被抹成匿名 member（control 状态原样保留）", ctl2);
    const stFile2 = JSON.parse(fs.readFileSync(path.join(TMP2, "space-sync", "state.json"), "utf8"));
    check(stFile2.control && stFile2.control.role === "owner" && stFile2.control.name === "张三" && stFile2.owner === "JXzfluser" && stFile2.repo === "bitbot-space", "CSC-07 state.json 同时留着 control 与 owner/repo", { control: stFile2.control, owner: stFile2.owner, repo: stFile2.repo });
    await handlers2.get("bitbot:space:sync:disconnect")();
    fs.rmSync(TMP2, { recursive: true, force: true });
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\nprove_space_control_client: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
