#!/usr/bin/env node
"use strict";

/**
 * prove_space_conversation_sync.js — 第 241 轮：对话数据 ⇄ GitHub 私有仓共享空间（ADR 0018 P2）。
 *
 * SCS-01 纯映射 fromEvents：解析 session.created / session.title / message.added；未知事件与坏消息忽略；按 id 去重；按时间排序。
 * SCS-02 planPush：空仓库 → session.created(+bot_id/created_at) + 每条消息 message.added；默认标题不写。
 * SCS-03 幂等：把草稿事件写回远端后 planPush 返回空草稿（重复同步不写重）。
 * SCS-04 改名：本地非默认标题与仓库不同 → 只产出 session.title。
 * SCS-05 mergeIntoLocal：本地没有 → 新建并沿用仓库会话 id；本地已有 → 只补缺消息、保留本地非默认标题、默认标题采用仓库标题。
 * SCS-06 护栏：非法会话 id 拒绝；缺 id/role 的消息跳过并计数。
 * SCS-07 会话存储 mergeRemote + subscribe：只增不改、按 id 去重、非法 id 忽略、落盘通知订阅者。
 * SCS-08 真 IPC 双设备回环：A(owner) 对话 → sync:now → 裸仓出现事件文件与提交 → B(member) sync:now → B 本地出现同一会话同消息
 *        → B 回复 → sync:now → A sync:now → A 看到回复；重复同步幂等不产生新提交；未配置仓库时 status 如实 local-only。
 * SCS-09 状态修复：已克隆仓库（已配置）时 status 必须报 connected:true / synced，不再谎报仅本机模式。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const bridge = require("../hosts/shared/space_conversation_bridge");
const clientLib = require("../hosts/shared/space_sync_client");
const { createSessionStore } = require("../hosts/desktop/sessions");

const ROOT = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function g(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
const cloneJson = (v) => JSON.parse(JSON.stringify(v));

async function main() {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-scs-"));

  /* ---------- SCS-01 纯映射 fromEvents ---------- */
  const evs = [
    { event_id: "e1", device_id: "dev-a", lamport: 1, seq: 1, type: "session.created", payload: { title: "周报讨论", created_at: "2026-12-20T01:00:00.000Z", bot_id: "agent-bit" } },
    { event_id: "e2", device_id: "dev-a", lamport: 2, seq: 2, type: "message.added", payload: { id: "msg-2", role: "user", text: "第二条", at: "2026-12-20T01:00:02.000Z" } },
    { event_id: "e3", device_id: "dev-a", lamport: 3, seq: 3, type: "message.added", payload: { id: "msg-1", role: "assistant", text: "第一条", at: "2026-12-20T01:00:01.000Z" } },
    { event_id: "e4", device_id: "dev-b", lamport: 4, seq: 1, type: "message.added", payload: { id: "msg-1", role: "assistant", text: "重复的 id 不应覆盖", at: "2026-12-20T01:00:01.000Z" } },
    { event_id: "e5", device_id: "dev-b", lamport: 5, seq: 2, type: "message.added", payload: { role: "user", text: "没有 id" } },
    { event_id: "e6", device_id: "dev-b", lamport: 6, seq: 3, type: "something.else", payload: { x: 1 } },
    { event_id: "e7", device_id: "dev-b", lamport: 7, seq: 4, type: "session.title", payload: { title: "  周报讨论（改）  " } },
  ];
  const v1 = bridge.fromEvents("sess-test", evs);
  check(v1.created === true && v1.bot_id === "agent-bit" && v1.created_at === "2026-12-20T01:00:00.000Z", "SCS-01 解析 session.created（标题/创建时间/bot）", v1);
  check(v1.title === "周报讨论（改）", "SCS-01 后到的 session.title 覆盖标题并去空白", v1.title);
  check(v1.messages.length === 2 && v1.messages[0].id === "msg-1" && v1.messages[1].id === "msg-2", "SCS-01 消息按时间排序、同 id 去重（先到者保留）", v1.messages);
  check(v1.messages[0].text === "第一条", "SCS-01 重复 id 不覆盖已有正文", v1.messages[0]);
  check(v1.ignored === 2, "SCS-01 坏消息 + 未知事件计入 ignored", v1.ignored);
  check(v1.updated_at === "2026-12-20T01:00:02.000Z", "SCS-01 updated_at = 最晚消息时间", v1.updated_at);

  /* ---------- SCS-02 planPush ---------- */
  const local1 = {
    id: "sess-aaaa1111",
    title: "新对话",
    created_at: "2026-12-20T02:00:00.000Z",
    updated_at: "2026-12-20T02:00:05.000Z",
    assistant: { id: "agent-bit", name: "Bit Bot" },
    messages: [
      { id: "m-1", role: "user", text: "帮我总结今天", at: "2026-12-20T02:00:01.000Z" },
      { id: "m-2", role: "assistant", text: "好的，共三点…", at: "2026-12-20T02:00:05.000Z" },
    ],
  };
  const p1 = bridge.planPush(local1, { events: [] });
  check(p1.ok && p1.drafts.length === 3, "SCS-02 空仓库 → 1 条 session.created + 2 条 message.added", p1.drafts);
  check(p1.drafts[0].type === "session.created" && p1.drafts[0].payload.created_at === "2026-12-20T02:00:00.000Z" && p1.drafts[0].payload.bot_id === "agent-bit", "SCS-02 session.created 带 created_at 与 bot_id（每个 bot 的对话有归属）", p1.drafts[0]);
  check(p1.drafts[0].payload.title === "对话", "SCS-02 本地还是默认标题时不把「新对话」写死在仓库标题里", p1.drafts[0].payload);
  check(p1.drafts[1].type === "message.added" && p1.drafts[1].payload.id === "m-1" && p1.drafts[2].payload.id === "m-2", "SCS-02 每条消息一条 message.added，带本地消息 id 作跨端去重键", p1.drafts.slice(1));

  /* ---------- SCS-03 幂等 ---------- */
  const remoteEvents = p1.drafts.map((d, i) => ({ event_id: "x" + i, device_id: "dev-a", lamport: i + 1, seq: i + 1, type: d.type, payload: d.payload }));
  const p2 = bridge.planPush(local1, { events: remoteEvents });
  check(p2.ok && p2.drafts.length === 0 && p2.alreadyMessages === 2, "SCS-03 仓库已含这些消息 → 再推为空草稿（幂等）", p2);

  /* ---------- SCS-04 改名 ---------- */
  const local2 = Object.assign(cloneJson(local1), { title: "今日总结三件事" });
  const p3 = bridge.planPush(local2, { events: remoteEvents });
  check(p3.ok && p3.drafts.length === 1 && p3.drafts[0].type === "session.title" && p3.drafts[0].payload.title === "今日总结三件事", "SCS-04 非默认标题与仓库不同 → 只产出 session.title", p3.drafts);

  /* ---------- SCS-05 mergeIntoLocal ---------- */
  const view = bridge.fromEvents("sess-aaaa1111", remoteEvents.concat([{ type: "session.title", payload: { title: "今日总结三件事" } }]));
  const fresh = bridge.mergeIntoLocal(null, view, "2026-12-20T03:00:00.000Z");
  check(fresh && fresh.changed && fresh.session.id === "sess-aaaa1111" && fresh.session.messages.length === 2, "SCS-05 本地没有 → 新建会话并沿用仓库会话 id（下次推送不重复建）", fresh);
  check(fresh.session.title === "今日总结三件事" && fresh.session.bot_id === "agent-bit", "SCS-05 新会话采用仓库标题与 bot", fresh.session);
  const localExisting = { id: "sess-aaaa1111", title: "我的本地标题", created_at: "2026-12-20T02:00:00.000Z", updated_at: "2026-12-20T02:00:01.000Z", messages: [{ id: "m-1", role: "user", text: "帮我总结今天", at: "2026-12-20T02:00:01.000Z" }] };
  const m1 = bridge.mergeIntoLocal(cloneJson(localExisting), view, "2026-12-20T03:00:00.000Z");
  check(m1.changed && m1.added === 1 && m1.session.messages.length === 2 && m1.session.messages[1].id === "m-2", "SCS-05 本地已有 → 只补缺的消息", m1);
  check(m1.session.title === "我的本地标题", "SCS-05 本地非默认标题优先，不被仓库标题覆盖", m1.session.title);
  const m2 = bridge.mergeIntoLocal(cloneJson(localExisting), view, "2026-12-20T03:00:00.000Z");
  check(m2.changed && m2.session.title === "我的本地标题", "SCS-05 再次合并同标题仍保持本地");
  const localDefault = Object.assign(cloneJson(localExisting), { title: "新对话" });
  const m3 = bridge.mergeIntoLocal(localDefault, view, "2026-12-20T03:00:00.000Z");
  check(m3.session.title === "今日总结三件事", "SCS-05 本地是默认标题时采用仓库标题", m3.session.title);
  const same = bridge.mergeIntoLocal(fresh.session, view, "2026-12-20T03:00:00.000Z");
  check(same.changed === false && same.added === 0, "SCS-05 已一致 → changed:false（不触发无谓写盘）", same);

  /* ---------- SCS-06 护栏 ---------- */
  check(bridge.planPush({ id: "../evil", messages: [] }, { events: [] }).ok === false, "SCS-06 非法会话 id 拒绝（unsafe_session_id）");
  const dirty = bridge.planPush({ id: "sess-ok1", title: "对话", messages: [{ role: "user", text: "没有 id" }, { id: "m".repeat(200), role: "user", text: "id 太长" }, { id: "m-ok", text: "没有 role" }, { id: "m-ok2", role: "user", text: "正常" }] }, { events: [] });
  check(dirty.ok && dirty.skipped === 3 && dirty.drafts.filter((d) => d.type === "message.added").length === 1, "SCS-06 缺 id / id 过长 / 缺 role 的消息被跳过并计数", dirty);
  check(bridge.mergeIntoLocal(null, bridge.fromEvents("sess-x", []), "2026-12-20T00:00:00.000Z") === null, "SCS-06 仓库里既无会话也无消息 → 不造空会话");

  /* ---------- SCS-07 会话存储 mergeRemote + subscribe ---------- */
  const dataStore = path.join(TMP, "store-dev", "data");
  const store = createSessionStore(ROOT, { dataRoot: dataStore });
  const made = store.create("我的本机对话");
  const sidLocal = made.session.id;
  store.appendMessages(sidLocal, [{ id: "l-1", role: "user", text: "本机问题" }, { id: "l-2", role: "assistant", text: "本机回答" }]);
  let fired = 0;
  const unsub = store.subscribe(() => { fired++; });
  const mr = store.mergeRemote([
    { id: "sess-remote01", title: "手机上的对话", created_at: "2026-12-20T04:00:00.000Z", updated_at: "2026-12-20T04:00:02.000Z", bot_id: "agent-bit", messages: [{ id: "r-1", role: "user", text: "手机问的", at: "2026-12-20T04:00:01.000Z" }, { id: "r-2", role: "assistant", text: "电脑上答的", at: "2026-12-20T04:00:02.000Z" }] },
    { id: "sess-remote01", title: "重复投递", created_at: "2026-12-20T04:00:00.000Z", messages: [{ id: "r-1", role: "user", text: "手机问的（重复）", at: "2026-12-20T04:00:01.000Z" }] },
    { id: "../bad", title: "x", messages: [{ id: "bad-1", role: "user", text: "x", at: "2026-12-20T04:00:00.000Z" }] },
  ]);
  check(mr.ok && mr.addedSessions === 1 && mr.addedMessages === 2 && mr.changed, "SCS-07 mergeRemote 新增 1 个远端会话 + 2 条消息，非法 id 忽略", mr);
  check(fired === 1, "SCS-07 合并落盘后通知订阅者 1 次", fired);
  const gotRemote = store.get("sess-remote01");
  check(gotRemote.ok && gotRemote.session.title === "手机上的对话" && gotRemote.session.bot_id === "agent-bit" && gotRemote.session.messages.map((m) => m.id).join(",") === "r-1,r-2", "SCS-07 本地按仓库会话 id 落库，标题/消息正确", gotRemote.session);
  const mr2 = store.mergeRemote([{ id: "sess-remote01", title: "手机上的对话", messages: [{ id: "r-1", role: "user", text: "手机问的", at: "2026-12-20T04:00:01.000Z" }] }]);
  check(mr2.ok && mr2.addedMessages === 0 && mr2.addedSessions === 0 && mr2.changed === false, "SCS-07 重复合并幂等（不写盘、不通知）", mr2);
  check(fired === 1, "SCS-07 幂等合并没有多通知");
  const listAll = store.list().sessions.map((s) => s.id);
  check(listAll.includes(sidLocal) && listAll.includes("sess-remote01"), "SCS-07 本地原有会话不丢", listAll);
  unsub();

  /* ---------- SCS-08 真 IPC 双设备回环（本地裸仓两台“设备”） ---------- */
  const remote = path.join(TMP, "remote.git");
  g(TMP, ["init", "--bare", remote]);
  const seed = path.join(TMP, "seed");
  g(TMP, ["clone", remote, seed]);
  fs.writeFileSync(path.join(seed, "space.json"), JSON.stringify({ schema: 1, name: "共享测试空间", space_id: "space-test", repo: "alice/bitbot-space", created_at: "2026-12-20T00:00:00.000Z" }, null, 2) + "\n", "utf8");
  g(seed, ["add", "-A"]);
  g(seed, ["-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "-m", "init"]);
  g(seed, ["push", "origin", "HEAD:main"]);
  g(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);

  const ipcMod = require(path.join(ROOT, "hosts/desktop/ipc/space_sync.js"));
  function makeDevice(tag, deviceId, role) {
    const base = path.join(TMP, tag);
    const dataRoot = path.join(base, "userData", "data");
    fs.mkdirSync(dataRoot, { recursive: true });
    const syncDir = path.join(base, "userData", "space-sync");
    fs.mkdirSync(syncDir, { recursive: true });
    const repoDir = path.join(base, "userData", "space-repo");
    fs.writeFileSync(path.join(syncDir, "state.json"), JSON.stringify({ version: 1, owner: "alice", repo: "bitbot-space", branch: "main", deviceId, role, encrypted: false, lastSyncAt: null }, null, 2) + "\n", { mode: 0o600 });
    const handlers = new Map();
    const broadcasts = [];
    const fakeIpc = { handle(ch, fn) { handlers.set(ch, fn); } };
    ipcMod.register({
      ipcMain: fakeIpc,
      dataRoot: dataRoot,
      repoRoot: ROOT,
      path,
      broadcast: (ch, payload) => { broadcasts.push({ ch, payload }); },
      syncClientFactory: (state) => clientLib.createSyncClient({ dir: repoDir, deviceId: state.deviceId, role: state.role, remoteUrl: remote, branch: "main" }),
    });
    const deviceStore = require(path.join(ROOT, "hosts/desktop/sessions.js")).getSessionStore(ROOT, { dataRoot });
    return { tag, deviceId, dataRoot, repoDir, handlers, broadcasts, store: deviceStore };
  }
  const A = makeDevice("devA", "dev-a", "owner");
  const B = makeDevice("devB", "dev-b", "member");
  const syncNow = (dev) => dev.handlers.get("bitbot:space:sync:now")();

  /* A 有一条真实对话（用户 + 助理两条消息） */
  const madeA = A.store.create("新对话");
  const sid = madeA.session.id;
  A.store.appendMessages(sid, [
    { id: "a-u1", role: "user", text: "帮我把周报草稿过一遍" },
    { id: "a-a1", role: "assistant", text: "好的：第一段太长，建议拆成三行。" },
  ]);
  /* 对话标题按首条用户消息自动生成 */
  const rA1 = await syncNow(A);
  check(rA1.ok === true && rA1.pushedSessions === 1 && rA1.pushedMessages === 2, "SCS-08 A 首次同步：上传 1 个会话 2 条消息", rA1);
  const segA = path.join(A.repoDir, "sessions", sid, "events", "dev-a.ndjson");
  check(fs.existsSync(segA), "SCS-08 仓库工作区出现 sessions/<id>/events/dev-a.ndjson");
  const linesA = fs.readFileSync(segA, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  check(linesA.length === 3 && linesA[0].type === "session.created" && linesA[1].type === "message.added" && linesA[2].payload.id === "a-a1", "SCS-08 事件片段：session.created + 两条 message.added", linesA.map((e) => e.type));
  const logRemote = g(remote, ["log", "--oneline", "main"]);
  check(/events: sess-/.test(logRemote), "SCS-08 远端裸仓收到提交 events: sess-…", logRemote);

  /* B 首次同步：拉到 A 的会话 */
  const rB1 = await syncNow(B);
  check(rB1.ok === true && rB1.mergedSessions === 1 && rB1.mergedMessages === 2, "SCS-08 B 同步：收到 1 个会话 2 条消息", rB1);
  const bSession = B.store.get(sid);
  check(bSession.ok && bSession.session && bSession.session.messages.length === 2, "SCS-08 B 本地出现同一个会话（同 id、两条消息）", bSession.session);
  check(bSession.session.title === "帮我把周报草稿过一遍", "SCS-08 B 看到的标题与 A 一致（首条用户消息）", bSession.session && bSession.session.title);
  check(bSession.session.messages[0].text === "帮我把周报草稿过一遍" && bSession.session.messages[1].role === "assistant", "SCS-08 B 看到完整问答正文与角色", bSession.session.messages);
  check(B.broadcasts.some((b) => b.ch === "bitbot:sessions-changed" && b.payload && b.payload.sessions && b.payload.sessions.some((s) => s.id === sid)), "SCS-08 B 合并后广播 bitbot:sessions-changed 让界面刷新", B.broadcasts.map((b) => b.ch));

  /* B 回复一条 → A 同步收到 */
  B.store.appendMessages(sid, [{ id: "b-u2", role: "user", text: "手机上补一句：第三段加个数字" }]);
  const rB2 = await syncNow(B);
  check(rB2.ok === true && rB2.pushedMessages === 1 && rB2.pushedSessions === 1, "SCS-08 B 回复后同步：只上传新增的 1 条", rB2);
  const rA2 = await syncNow(A);
  check(rA2.ok === true && rA2.mergedMessages === 1 && rA2.mergedSessions === 0, "SCS-08 A 同步：收到 B 的 1 条回复", rA2);
  const aSession = A.store.get(sid);
  check(aSession.session.messages.length === 3 && aSession.session.messages[2].id === "b-u2" && aSession.session.messages[2].text.includes("手机上补一句"), "SCS-08 A 本地会话变成 3 条，最后一条来自 B", aSession.session.messages.map((m) => m.id));
  check(A.broadcasts.some((b) => b.ch === "bitbot:sessions-changed"), "SCS-08 A 收到回复后也广播 sessions-changed");

  /* 重复同步幂等：不新增提交、不上传、不合并 */
  const headBefore = g(remote, ["rev-parse", "main"]).trim();
  const rA3 = await syncNow(A);
  check(rA3.ok === true && rA3.pushedSessions === 0 && rA3.pushedMessages === 0 && rA3.mergedMessages === 0 && rA3.mergedSessions === 0, "SCS-08 再同步一次：什么都不推不并（幂等）", rA3);
  check(g(remote, ["rev-parse", "main"]).trim() === headBefore, "SCS-08 幂等同步没有产生新提交");

  /* 未配置仓库的设备：如实 local-only */
  const C = makeDevice("devC", "dev-c", "member");
  fs.rmSync(path.join(TMP, "devC", "userData", "space-sync", "state.json"), { force: true });
  const cStatus = await C.handlers.get("bitbot:space:sync:status")();
  const cNow = await syncNow(C);
  check(cStatus.ok && cStatus.connected === false && cStatus.mode === "local-only", "SCS-08 未连接设备 status 如实 local-only", cStatus);
  check(cNow.ok === false && cNow.code === "not_connected", "SCS-08 未连接设备 sync:now 如实拒绝", cNow);

  /* ---------- SCS-09 已配置仓库的状态不再谎报仅本机 ---------- */
  const aStatus = await A.handlers.get("bitbot:space:sync:status")();
  check(aStatus.ok && aStatus.connected === true && aStatus.mode === "synced" && aStatus.fullName === "alice/bitbot-space" && aStatus.deviceId === "dev-a", "SCS-09 已克隆仓库的 A status = connected/synced", aStatus);
  check(Boolean(aStatus.lastSyncAt), "SCS-09 同步后 status 带 lastSyncAt", aStatus.lastSyncAt);
  const aState = JSON.parse(fs.readFileSync(path.join(TMP, "devA", "userData", "space-sync", "state.json"), "utf8"));
  check(typeof aState.lastSyncAt === "string" && !aState.lastError, "SCS-09 state.json 记下 lastSyncAt、无 lastError");

  /* 静态契约：IPC 自动同步接线与门禁登记 */
  const ipcSrc = fs.readFileSync(path.join(ROOT, "hosts/desktop/ipc/space_sync.js"), "utf8");
  const gateSrc = fs.readFileSync(path.join(ROOT, "scripts/gate.js"), "utf8");
  check(/space_conversation_bridge/.test(ipcSrc) && /scheduleAutoSync/.test(ipcSrc) && /bitbot:sessions-changed/.test(ipcSrc), "SCS-09 IPC 已接映射模块 + 会话落盘自动同步 + 广播刷新");
  check(/prove_space_conversation_sync/.test(gateSrc), "SCS-09 gate.js 已登记 prove_space_conversation_sync");

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\nprove_space_conversation_sync: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("prove_space_conversation_sync crashed:", e); process.exit(2); });