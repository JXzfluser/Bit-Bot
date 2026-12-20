#!/usr/bin/env node
"use strict";

/**
 * prove_space_api_push.js — 第 243 轮（ADR 0018 P2）：git 通道网络失败时的 GitHub REST 直推兜底。
 *
 * AP-01 构造校验：仓库全名 / 设备 id 不合法直接抛错；缺令牌如实 no_token。
 * AP-02 新会话直推：REST 桩收到本设备片段 PUT；信封字段齐全（event_id/device_id/lamport/seq/type/at/payload）。
 * AP-03 幂等：再次推送无新增事件、不产生新 PUT。
 * AP-04 跨设备去重：远端已有 dev-b 的消息，本机只补自己的新消息。
 * AP-05 护栏：普通草稿不命中密钥键名；命中护栏的草稿结构能被 scanForSecrets 识别（拒写路径）。
 * AP-06 错误映射：401/403 → auth；404 → not_found；500 → api_failed；fetch 抛错 → network。
 * AP-07 IPC 降级：git 通道整体网络失败（pull/push 均超时）时，sync:now 自动走 REST 兜底推送成功，
 *        summary.degraded=true、计入推送数、failed 为空；桩收到 PUT；pullNetwork 跳过远端合并。
 * AP-08 不扩大降级：git 认证失败不调 REST 兜底，桩零 PUT。
 * AP-09 兜底也失败：REST 桩返回 500 → failed 记 fallback:"api"、error api_failed。
 * AP-10 兜底 up-to-date 不虚报：git 网络失败、本地裸仓无远端事件 → REST 按远端去重后 0 新增，
 *        summary 不计入 pushedSessions/pushedMessages、不标 degraded、failed 为空（第 244 轮修）。
 * AP-11 镜像回退不卡后续 git：push 超时（clone/fetch/pull 正常）→ REST 兜底成功 → 本地镜像
 *        resetLocalToOrigin 回退到 origin/main（工作区干净）→ git 恢复后再同步走正常 git 推送成功、不冲突（第 244 轮）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync, execFile } = require("child_process");
const layout = require("../hosts/shared/space_sync_layout");
const pushApiLib = require("../hosts/shared/space_github_api_push");
const clientLib = require("../hosts/shared/space_sync_client");
const { createSessionStore } = require("../hosts/desktop/sessions");

const ROOT = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

/* ---- GitHub REST 桩（fetchImpl 注入；不联网） ------------------------------ */
function makeStub(behavior) {
  const state = { files: {}, puts: [] };
  function resp(status, obj) {
    return { status, json: async () => obj, text: async () => JSON.stringify(obj || {}) };
  }
  async function fetchImpl(url, opts) {
    const u = new URL(url);
    const pathname = decodeURIComponent(u.pathname);
    const method = (opts && opts.method) || "GET";
    if (typeof behavior === "function") behavior(method, pathname, state);
    const status = state._status || 200;
    const dirM = pathname.match(/\/contents\/sessions\/([a-z0-9_-]+)\/events$/);
    const blobM = pathname.match(/\/git\/blobs\/([a-z0-9]+)$/);
    const putM = pathname.match(/\/contents\/(.+)$/);
    if (status !== 200 && status !== 201) return resp(status, {});
    if (method === "GET" && dirM) {
      const sid = dirM[1];
      const files = Object.keys(state.files).filter((rel) => rel.indexOf("sessions/" + sid + "/events/") === 0);
      return resp(200, files.map((rel) => ({ type: "file", name: path.basename(rel), sha: state.files[rel].sha })));
    }
    if (method === "GET" && blobM) {
      const rel = Object.keys(state.files).find((r) => state.files[r].sha === blobM[1]);
      const text = rel ? state.files[rel].text : "";
      return resp(200, { encoding: "base64", content: Buffer.from(text, "utf8").toString("base64") });
    }
    if (method === "PUT" && putM) {
      const rel = decodeURIComponent(putM[1]);
      const body = JSON.parse(opts.body || "{}");
      const text = Buffer.from(body.content || "", "base64").toString("utf8");
      const prev = state.files[rel];
      const sha = prev ? prev.sha : crypto.randomBytes(16).toString("hex");
      state.files[rel] = { sha, text };
      state.puts.push({ rel, branch: body.branch, sha: body.sha || null, events: text.trim().split("\n").filter(Boolean).length });
      return resp(201, { sha });
    }
    return resp(404, {});
  }
  return { state, fetchImpl };
}

function makePusher(stub, deviceId) {
  return pushApiLib.createApiPusher({
    owner: "alice",
    repo: "bitbot-space",
    branch: "main",
    token: "ghp-test",
    deviceId: deviceId || "dev-a",
    fetchImpl: stub.fetchImpl,
  });
}

function localSession(over) {
  return Object.assign({
    id: "sess-aaaa1111",
    title: "今日总结",
    created_at: "2026-12-20T02:00:00.000Z",
    updated_at: "2026-12-20T02:00:05.000Z",
    assistant: { id: "agent-bit", name: "Bit Bot" },
    messages: [
      { id: "m-u1", role: "user", text: "帮我总结今天", at: "2026-12-20T02:00:01.000Z" },
      { id: "m-a1", role: "assistant", text: "好的，共三点…", at: "2026-12-20T02:00:05.000Z" },
    ],
  }, over || {});
}

async function main() {
  /* ---------- AP-01 构造校验 ---------- */
  let threw = false;
  try { pushApiLib.createApiPusher({ owner: "alice", repo: "bitbot-space", deviceId: "dev-a", token: "x", fetchImpl: makeStub().fetchImpl }); } catch (_) { threw = true; }
  check(!threw, "AP-01 合法参数可构造 pusher");
  threw = false;
  try { pushApiLib.createApiPusher({ owner: "bad repo", repo: "x", deviceId: "dev-a", token: "x", fetchImpl: makeStub().fetchImpl }); } catch (_) { threw = true; }
  check(threw, "AP-01 仓库全名不合法 → 构造抛错（bad_repo）");
  threw = false;
  try { pushApiLib.createApiPusher({ owner: "alice", repo: "bitbot-space", deviceId: "../evil", token: "x", fetchImpl: makeStub().fetchImpl }); } catch (_) { threw = true; }
  check(threw, "AP-01 设备 id 不合法 → 构造抛错（unsafe_device_id）");

  /* ---------- AP-02 新会话直推 ---------- */
  const stub2 = makeStub();
  const pusher = makePusher(stub2);
  const r1 = await pusher.pushSession(localSession());
  check(r1.ok && r1.mode === "api" && r1.events === 3, "AP-02 新会话直推：1 条 session.created + 2 条 message.added", r1);
  check(stub2.state.puts.length === 1 && /sessions\/sess-aaaa1111\/events\/dev-a\.ndjson$/.test(stub2.state.puts[0].rel), "AP-02 PUT 落到本设备事件片段路径", stub2.state.puts[0] && stub2.state.puts[0].rel);
  check(stub2.state.puts[0].branch === "main" && stub2.state.puts[0].sha === null, "AP-02 新片段不带 sha、指定分支 main", stub2.state.puts[0]);
  const rel = stub2.state.puts[0].rel;
  const lines = stub2.state.files[rel].text.trim().split("\n").map((l) => JSON.parse(l));
  check(lines.length === 3, "AP-02 片段写入 3 条事件");
  check(lines.every((e) => e.event_id && /^ev-/.test(e.event_id) && e.device_id === "dev-a" && e.type && e.at && e.payload && typeof e.payload === "object"), "AP-02 信封字段齐全（event_id/device_id/type/at/payload）", lines[0]);
  check(lines.map((e) => e.lamport).join(",") === "1,2,3" && lines.map((e) => e.seq).join(",") === "1,2,3", "AP-02 lamport/seq 在本设备片段上自增", lines.map((e) => [e.lamport, e.seq]));
  check(lines[1].payload.id === "m-u1" && lines[2].payload.id === "m-a1", "AP-02 消息事件带本地消息 id（跨端去重键）", lines.slice(1));

  /* ---------- AP-03 幂等 ---------- */
  const before = stub2.state.puts.length;
  const r2 = await pusher.pushSession(localSession());
  check(r2.ok && r2.mode === "up-to-date" && r2.events === 0, "AP-03 再次推送：无新增事件（幂等）", r2);
  check(stub2.state.puts.length === before, "AP-03 幂等不产生新 PUT");

  /* ---------- AP-04 跨设备去重 ---------- */
  const stub4 = makeStub();
  const devBCreated = JSON.stringify({ event_id: "e-b0", device_id: "dev-b", lamport: 1, seq: 1, type: "session.created", at: "2026-12-20T01:00:00.000Z", payload: { title: "手机上的对话", created_at: "2026-12-20T01:00:00.000Z", bot_id: "agent-bit" } });
  const devBEvent = JSON.stringify({ event_id: "e-b1", device_id: "dev-b", lamport: 2, seq: 1, type: "message.added", at: "2026-12-20T01:00:01.000Z", payload: { id: "b-1", role: "user", text: "手机上问的", at: "2026-12-20T01:00:01.000Z" } });
  stub4.state.files["sessions/sess-bbbb2222/events/dev-b.ndjson"] = { sha: "b1".padEnd(40, "a"), text: devBCreated + "\n" + devBEvent + "\n" };
  const pusher4 = makePusher(stub4, "dev-a");
  const r4 = await pusher4.pushSession(localSession({
    id: "sess-bbbb2222",
    title: "手机上的对话",
    messages: [
      { id: "b-1", role: "user", text: "手机上问的", at: "2026-12-20T01:00:01.000Z" },
      { id: "b-2", role: "assistant", text: "电脑上补答", at: "2026-12-20T01:00:05.000Z" },
    ],
  }));
  check(r4.ok && r4.events === 1, "AP-04 远端已有 dev-b 消息，本机只补 1 条新消息", r4);
  const line4 = stub4.state.files["sessions/sess-bbbb2222/events/dev-a.ndjson"].text.trim();
  check(line4.includes("b-2") && !line4.includes("b-1"), "AP-04 片段只含本机新消息 b-2，不含已有 b-1", line4);

  /* ---------- AP-05 护栏 ---------- */
  const cleanDrafts = [{ type: "message.added", payload: { id: "m-x", role: "user", text: "正常", at: "2026-12-20T02:00:00.000Z" } }];
  check(layout.scanForSecrets(cleanDrafts).length === 0, "AP-05 普通草稿不命中密钥键名护栏");
  const dirtyDrafts = [{ type: "message.added", payload: { id: "m-x", role: "user", text: "x", token: "ghp_zzz" } }];
  check(layout.scanForSecrets(dirtyDrafts).length >= 1, "AP-05 命中 token 键名的草稿可被护栏识别（pushSession 同一份 scanForSecrets 拒写）", layout.scanForSecrets(dirtyDrafts));

  /* ---------- AP-06 错误映射 ---------- */
  async function errPush(statusMap) {
    const stub = makeStub(statusMap);
    const p = makePusher(stub);
    return p.pushSession(localSession());
  }
  const r401 = await errPush((m, p, s) => { s._status = 401; });
  check(r401.ok === false && r401.error === "auth", "AP-06 401/403 → auth", r401);
  const stub404 = makeStub((m, p, s) => { s._status = 404; });
  const p404 = makePusher(stub404);
  const r404 = await p404.pushSession(localSession());
  check(r404.ok === false && r404.error === "not_found", "AP-06 404 → not_found", r404);
  const stub500 = makeStub((m, p, s) => { s._status = 500; });
  const p500 = makePusher(stub500);
  const r500 = await p500.pushSession(localSession());
  check(r500.ok === false && r500.error === "api_failed", "AP-06 500 → api_failed", r500);
  const stubNet = makeStub();
  stubNet.fetchImpl = async () => { throw new Error("network down"); };
  const pNet = makePusher(stubNet);
  const rNet = await pNet.pushSession(localSession());
  check(rNet.ok === false && rNet.error === "network", "AP-06 fetch 抛错 → network", rNet);

  /* ---------- AP-07/08/09 真 IPC 降级集成 ---------- */
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-api-push-"));
  const ipcMod = require(path.join(ROOT, "hosts/desktop/ipc/space_sync.js"));

  function makeDevice(tag, deviceId, opts) {
    const base = path.join(TMP, tag);
    const dataRoot = path.join(base, "userData", "data");
    fs.mkdirSync(dataRoot, { recursive: true });
    const syncDir = path.join(base, "userData", "space-sync");
    fs.mkdirSync(syncDir, { recursive: true });
    const repoDir = path.join(base, "userData", "space-repo");
    fs.writeFileSync(path.join(syncDir, "state.json"), JSON.stringify({ version: 1, owner: "alice", repo: "bitbot-space", branch: "main", deviceId, role: "owner", encrypted: false, lastSyncAt: null }, null, 2) + "\n", { mode: 0o600 });
    const handlers = new Map();
    const broadcasts = [];
    const fakeIpc = { handle(ch, fn) { handlers.set(ch, fn); } };
    const gitRunner = opts.gitRunner;
    const apiStub = opts.apiStub;
    ipcMod.register({
      ipcMain: fakeIpc,
      dataRoot,
      repoRoot: ROOT,
      path,
      broadcast: (ch, payload) => broadcasts.push({ ch, payload }),
      syncClientFactory: (state) => clientLib.createSyncClient({
        dir: repoDir, deviceId: state.deviceId, role: state.role, remoteUrl: opts.remoteDir || path.join(TMP, "remote.git"), branch: "main", runner: gitRunner,
      }),
      apiPusherFactory: () => pushApiLib.createApiPusher({
        owner: "alice", repo: "bitbot-space", branch: "main", token: "ghp-test", deviceId, fetchImpl: apiStub.fetchImpl,
      }),
    });
    const store = createSessionStore(ROOT, { dataRoot });
    return { tag, deviceId, dataRoot, handlers, broadcasts, store, apiStub };
  }

  /* AP-07：git 通道整体网络失败 → REST 兜底成功 */
  const netStub = makeStub();
  const D7 = makeDevice("devD7", "dev-d7", {
    apiStub: netStub,
    gitRunner: async (args) => ({ code: 1, stdout: "", stderr: "fatal: unable to access: Connection timed out" }),
  });
  const made7 = D7.store.create("新对话");
  D7.store.appendMessages(made7.session.id, [
    { id: "d7-u1", role: "user", text: "帮我把周报草稿过一遍" },
    { id: "d7-a1", role: "assistant", text: "好的：第一段太长，建议拆成三行。" },
  ]);
  const r7 = await D7.handlers.get("bitbot:space:sync:now")("auto");
  check(r7.ok === true && r7.degraded === true && r7.pushedSessions === 1 && r7.pushedMessages === 2 && r7.failed.length === 0, "AP-07 git 网络失败 → REST 兜底推送成功：degraded/计数/无失败", r7);
  check(r7.pullNetwork === true, "AP-07 pull 网络失败：标记 pullNetwork 跳过远端合并", r7);
  check(netStub.state.puts.length === 1 && netStub.state.puts[0].events === 3, "AP-07 REST 桩收到 1 个片段 PUT（3 条事件）", netStub.state.puts[0]);

  /* AP-08：git 认证失败 → 不降级，REST 桩零 PUT */
  const authStub = makeStub();
  const D8 = makeDevice("devD8", "dev-d8", {
    apiStub: authStub,
    gitRunner: async (args) => ({ code: 1, stdout: "", stderr: "authentication failed: 403" }),
  });
  const made8 = D8.store.create("新对话");
  D8.store.appendMessages(made8.session.id, [{ id: "d8-u1", role: "user", text: "认证失败场景" }]);
  const r8 = await D8.handlers.get("bitbot:space:sync:now")("auto");
  check(r8.ok === false && authStub.state.puts.length === 0, "AP-08 git 认证失败不调 REST 兜底，桩零 PUT", { r8, puts: authStub.state.puts.length });
  check(r8.failed.length === 0 && r8.code !== "network", "AP-08 认证失败在 pull 阶段如实提前返回，未走 api 兜底", r8);

  /* AP-09：REST 兜底也失败（500）→ failed 记 fallback api */
  const failStub = makeStub((m, p, s) => { s._status = 500; });
  const D9 = makeDevice("devD9", "dev-d9", {
    apiStub: failStub,
    gitRunner: async (args) => ({ code: 1, stdout: "", stderr: "Connection timed out" }),
  });
  const made9 = D9.store.create("新对话");
  D9.store.appendMessages(made9.session.id, [{ id: "d9-u1", role: "user", text: "兜底失败场景" }]);
  const r9 = await D9.handlers.get("bitbot:space:sync:now")("auto");
  check(r9.ok === false && r9.failed.length === 1 && r9.failed[0].fallback === "api" && r9.failed[0].error === "api_failed", "AP-09 REST 兜底失败 → failed 记 fallback:api / api_failed", r9.failed);

  /* AP-10：兜底 up-to-date 不虚报（第 244 轮修） */
  const upStub = makeStub();
  const D10 = makeDevice("devD10", "dev-d10", {
    apiStub: upStub,
    gitRunner: async () => ({ code: 1, stdout: "", stderr: "fatal: unable to access: Connection timed out" }),
  });
  const made10 = D10.store.create("新对话");
  D10.store.appendMessages(made10.session.id, [
    { id: "d10-u1", role: "user", text: "已经推过的消息" },
    { id: "d10-a1", role: "assistant", text: "回过的消息" },
  ]);
  const sess10 = D10.store.get(made10.session.id).session;
  const seedPusher = pushApiLib.createApiPusher({ owner: "alice", repo: "bitbot-space", branch: "main", token: "ghp-test", deviceId: "dev-d10", fetchImpl: upStub.fetchImpl });
  const seeded = await seedPusher.pushSession(sess10);
  const putsAfterSeed = upStub.state.puts.length;
  check(seeded.ok && seeded.events === 3, "AP-10 预置：先把该会话推入 REST 桩（模拟远端已有）", seeded);
  const r10 = await D10.handlers.get("bitbot:space:sync:now")("auto");
  check(r10.ok === true && r10.pushedSessions === 0 && r10.pushedMessages === 0 && r10.degraded === false && r10.failed.length === 0, "AP-10 兜底 up-to-date：不虚报推送条数、不标 degraded、无失败", r10);
  check(upStub.state.puts.length === putsAfterSeed, "AP-10 up-to-date 不产生新 PUT（幂等）");
  check(r10.pullNetwork === true && r10.mirrorReset === false, "AP-10 本地无镜像仓时 mirrorReset 如实 false（不假装回退）", r10);

  /* AP-11：push 超时 → REST 兜底成功 → 本地镜像回退 → git 恢复后再同步走 git 成功不冲突（第 244 轮） */
  const g22 = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const remote11 = path.join(TMP, "remote11.git");
  execFileSync("git", ["init", "--bare", remote11], { stdio: "ignore" });
  const seed11 = path.join(TMP, "seed11");
  g22(TMP, ["clone", remote11, seed11]);
  fs.writeFileSync(path.join(seed11, "space.json"), JSON.stringify({ schema: 1, name: "共享测试空间", space_id: "space-test", repo: "alice/bitbot-space", created_at: "2026-12-20T00:00:00.000Z" }, null, 2) + "\n", "utf8");
  g22(seed11, ["add", "-A"]);
  g22(seed11, ["-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "-m", "init"]);
  g22(seed11, ["push", "origin", "HEAD:main"]);
  g22(remote11, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  const realGit = (args, opts) => new Promise((resolve) => {
    execFile(opts.gitBin || "git", args, {
      cwd: opts.cwd, timeout: 20000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...(opts.env || {}) },
    }, (err, so, se) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: String(so || ""), stderr: String(se || "") }));
  });
  let failPush11 = true;
  const runner11 = async (args, opts) => {
    if (args[0] === "push" && failPush11) return { code: 1, stdout: "", stderr: "fatal: unable to access 'https://github.com/alice/bitbot-space.git/': Connection timed out" };
    return realGit(args, opts);
  };
  const stub11 = makeStub();
  const D11 = makeDevice("devD11", "dev-d11", { apiStub: stub11, gitRunner: runner11, remoteDir: remote11 });
  const made11 = D11.store.create("新对话");
  D11.store.appendMessages(made11.session.id, [
    { id: "d11-u1", role: "user", text: "git push 超时但 clone/fetch 正常的场景" },
    { id: "d11-a1", role: "assistant", text: "兜底先送进远端" },
  ]);
  const r11 = await D11.handlers.get("bitbot:space:sync:now")("auto");
  check(r11.ok === true && r11.degraded === true && r11.pushedSessions === 1 && r11.pushedMessages === 2 && r11.failed.length === 0, "AP-11 push 网络超时 → REST 兜底推送成功（degraded）", r11);
  check(r11.mirrorReset === true, "AP-11 兜底成功后本地镜像回退到 origin/main（mirrorReset:true）", r11);
  const repoDir11 = path.join(TMP, "devD11", "userData", "space-repo");
  const head11 = g22(repoDir11, ["rev-parse", "HEAD"]).trim();
  const origin11 = g22(repoDir11, ["rev-parse", "origin/main"]).trim();
  const dirty11 = g22(repoDir11, ["status", "--porcelain"]).trim();
  check(head11 === origin11 && dirty11 === "", "AP-11 镜像工作区干净、HEAD=origin/main（未推成的本地提交已丢弃）", { head11, origin11, dirty11 });
  check(stub11.state.puts.length === 1, "AP-11 REST 桩收到 1 个片段 PUT");
  /* git 通道恢复：再同步一次应走正常 git 推送，不冲突 */
  failPush11 = false;
  D11.store.appendMessages(made11.session.id, [{ id: "d11-u2", role: "user", text: "git 恢复后补一条" }]);
  const r11b = await D11.handlers.get("bitbot:space:sync:now")("auto");
  check(r11b.ok === true && r11b.degraded === false && r11b.pushedMessages === 3 && r11b.failed.length === 0, "AP-11 git 恢复后同步走正常 git 推送成功（3 条消息），无冲突", r11b);
  const log11 = g22(remote11, ["log", "--oneline", "main"]);
  check(/events: sess-/.test(log11), "AP-11 远端裸仓收到 events 提交（合并到 main）", log11);
  const seg11 = g22(remote11, ["show", "main:sessions/" + made11.session.id + "/events/dev-d11.ndjson"]).trim().split("\n").map((l) => JSON.parse(l));
  check(seg11.length === 4 && seg11.filter((e) => e.type === "message.added").length === 3, "AP-11 远端事件片段：session.created + 3 条 message.added（无重复事件）", seg11.map((e) => e.type));
  const r11c = await D11.handlers.get("bitbot:space:sync:now")("auto");
  check(r11c.ok === true && r11c.pushedSessions === 0 && r11c.pushedMessages === 0 && r11c.mergedMessages === 0, "AP-11 再同步幂等：无新推送无新合并", r11c);

  /* 静态契约：IPC 已接兜底模块与降级标记 */
  const ipcSrc = fs.readFileSync(path.join(ROOT, "hosts/desktop/ipc/space_sync.js"), "utf8");
  const gateSrc = fs.readFileSync(path.join(ROOT, "scripts/gate.js"), "utf8");
  check(/space_github_api_push/.test(ipcSrc) && /buildApiPusher/.test(ipcSrc) && /degraded/.test(ipcSrc), "AP-09 IPC 已接 REST 兜底模块 + 降级标记");
  check(/prove_space_api_push/.test(gateSrc), "AP-09 gate.js 已登记 prove_space_api_push");

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\nprove_space_api_push: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("prove_space_api_push crashed:", e); process.exit(2); });
