"use strict";

/**
 * space_conversation_bridge.js — 第 241 轮（ADR 0018 P2）：本机对话 ⇄ GitHub 私有仓共享空间的纯映射。
 *
 * 本机会话真源：data/desktop/sessions.json（sessions.js 单写者）
 *   会话 { id, title, created_at, updated_at, messages: [{ id, role, text, at }] }
 * 仓库共享空间（space_sync_layout.js 契约）：
 *   sessions/<sessionId>/events/<deviceId>.ndjson —— 每设备只追加自己的事件片段
 *     { type: "session.created", payload: { title, created_at, bot_id } }
 *     { type: "session.title",   payload: { title } }
 *     { type: "message.added",   payload: { id, role, text, at } }
 *
 * 为什么事件里带消息的本地 id：它是随机生成的唯一值，两端按同一个 id 去重——
 * 重复同步（多端各拉一次、重试）不会写重、也不会把同一条消息再推一遍。
 * meta.json 的写者是 owner 设备（layout.writerOf），成员设备写不了；所以本模块
 * 不依赖 meta，只从事件里重建会话（标题/创建时间/所属 bot/消息）。
 *
 * 纯函数：不读盘、不联网、不依赖 Electron。
 */

const layout = require("./space_sync_layout");

const DEFAULT_TITLES = ["新对话", "对话", "New chat", "新對話", "工作"];

function isDefaultTitle(t) {
  const s = String(t || "").trim();
  return !s || DEFAULT_TITLES.indexOf(s) >= 0;
}

function cleanTitle(t) {
  if (typeof t !== "string") return "";
  return t.replace(/\s+/g, " ").trim().slice(0, 80);
}

function isoOrNull(v) {
  if (typeof v !== "string" || !v) return null;
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

/** 只收会话消息的四个字段（id/role/text/at）；id 是跨端去重键，必须有且不能超长。 */
function cleanMessage(m) {
  if (!m || typeof m !== "object") return null;
  const id = typeof m.id === "string" ? m.id.trim() : "";
  const role = typeof m.role === "string" ? m.role.trim().slice(0, 32) : "";
  if (!id || id.length > 128 || !role) return null;
  const out = { id, role, text: typeof m.text === "string" ? m.text : "" };
  const at = isoOrNull(m.at);
  if (at) out.at = at;
  /* ord = 这条消息在会话里的顺序（从 0 起）。同一毫秒落库的「问 + 答」单靠时间戳分不出先后，
     按 ord 排才不会在另一台设备上把回答排到提问前面。 */
  if (typeof m.ord === "number" && Number.isInteger(m.ord) && m.ord >= 0) out.ord = m.ord;
  return out;
}

function byAtThenOrder(a, b) {
  const ta = (a && a.at) || "";
  const tb = (b && b.at) || "";
  if (ta < tb) return -1;
  if (ta > tb) return 1;
  const oa = a && Number.isInteger(a.ord) ? a.ord : null;
  const ob = b && Number.isInteger(b.ord) ? b.ord : null;
  if (oa !== null && ob !== null && oa !== ob) return oa - ob;
  const ia = (a && a.id) || "";
  const ib = (b && b.id) || "";
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

/**
 * fromEvents(sessionId, events) —— 把某会话合并后的事件（client.readSession().events）还原成会话视图。
 * 返回 { id, created, created_at, bot_id, title, messages, byId, updated_at, ignored }。
 * 未知事件类型、坏消息一律忽略并计入 ignored，不抛错。
 */
function fromEvents(sessionId, rawEvents) {
  const sid = String(sessionId || "");
  const list = Array.isArray(rawEvents) ? rawEvents : [];
  const view = {
    id: sid,
    created: false,
    created_at: null,
    bot_id: null,
    title: "",
    messages: [],
    byId: new Map(),
    updated_at: null,
    ignored: 0,
  };
  for (const ev of list) {
    if (!ev || typeof ev !== "object") { view.ignored++; continue; }
    const p = ev.payload && typeof ev.payload === "object" ? ev.payload : {};
    if (ev.type === "session.created") {
      view.created = true;
      if (!view.created_at) view.created_at = isoOrNull(p.created_at);
      if (!view.bot_id && typeof p.bot_id === "string" && p.bot_id) view.bot_id = p.bot_id.slice(0, 64);
      const t = cleanTitle(p.title);
      if (t) view.title = t;
    } else if (ev.type === "session.title") {
      const t = cleanTitle(p.title);
      if (t) view.title = t;
    } else if (ev.type === "message.added") {
      const msg = cleanMessage(p);
      if (!msg) { view.ignored++; continue; }
      if (!view.byId.has(msg.id)) {
        view.byId.set(msg.id, msg);
        view.messages.push(msg);
      }
    } else {
      view.ignored++;
    }
  }
  view.messages.sort(byAtThenOrder);
  if (!view.updated_at) {
    view.updated_at = view.created_at;
    for (const m of view.messages) {
      if (m.at && (!view.updated_at || m.at > view.updated_at)) view.updated_at = m.at;
    }
  }
  return view;
}

function botIdOf(session) {
  const s = session || {};
  if (typeof s.bot_id === "string" && s.bot_id) return s.bot_id.slice(0, 64);
  if (s.assistant && typeof s.assistant.id === "string" && s.assistant.id) return s.assistant.id.slice(0, 64);
  return null;
}

/**
 * planPush(localSession, remote) —— 本地会话 → 待追加的事件草稿。
 * remote 传 client.readSession(sessionId) 的返回值（或至少 { events: [...] }）。
 * 只产出仓库里还没有的：会话没建过 → session.created；本地标题是非默认且与仓库不同 → session.title；
 * 消息 id 不在仓库事件里 → message.added。重复调用（仓库已是最新）返回空草稿。
 * 返回 { ok, drafts, skipped, alreadyMessages }；会话 id 不合法时 ok:false。
 */
function planPush(localSession, remote) {
  const s = localSession || {};
  const sid = String(s.id || "");
  if (!layout.isSafeId(sid)) return { ok: false, error: "unsafe_session_id", drafts: [], skipped: 0, alreadyMessages: 0 };
  const events = remote && Array.isArray(remote.events) ? remote.events : [];
  const view = fromEvents(sid, events);
  const drafts = [];
  const title = cleanTitle(s.title);
  const createdMsgs = Array.isArray(s.messages) ? s.messages : [];
  let skipped = 0;
  const cleaned = [];
  for (const m of createdMsgs) {
    const c = cleanMessage(m);
    if (!c) {
      if (m && (m.id || m.role || m.text)) skipped++;
      continue;
    }
    c.ord = cleaned.length;
    cleaned.push(c);
  }
  /* 一条消息都没有的本地占位会话（新建还没聊）不进共享仓：不给别的设备造空会话。 */
  if (!view.created && cleaned.length === 0) return { ok: true, drafts: [], skipped, alreadyMessages: 0 };
  let firstAt = null;
  for (const c of cleaned) {
    if (c.at && (!firstAt || c.at < firstAt)) firstAt = c.at;
  }
  if (!view.created) {
    const payload = { title: isDefaultTitle(title) ? "对话" : title };
    const created_at = isoOrNull(s.created_at) || firstAt;
    if (created_at) payload.created_at = created_at;
    const bot_id = botIdOf(s);
    if (bot_id) payload.bot_id = bot_id;
    drafts.push({ type: "session.created", payload });
  } else if (!isDefaultTitle(title) && title !== view.title) {
    drafts.push({ type: "session.title", payload: { title } });
  }
  let already = 0;
  for (const c of cleaned) {
    if (view.byId.has(c.id)) { already++; continue; }
    drafts.push({ type: "message.added", payload: c });
  }
  return { ok: true, drafts, skipped, alreadyMessages: already };
}

/**
 * mergeIntoLocal(localSession, view, nowIso) —— 仓库视图 → 合并后的本地会话。
 * localSession 为 null 表示本地还没有这个会话（新建，id 沿用仓库的会话 id，保证下次推送不重复建）。
 * 已有会话只补缺的消息（按 id），已有消息内容不动；本地非默认标题优先，本地是默认标题时采用仓库标题。
 * 返回 { session, added, changed }；仓库里既没建会话也没消息时返回 null。
 */
function mergeIntoLocal(localSession, view, nowIso) {
  if (!view || !layout.isSafeId(view.id)) return null;
  const remoteMsgs = Array.isArray(view.messages) ? view.messages.map(cleanMessage).filter(Boolean) : [];
  if (!localSession) {
    if (!view.created && !remoteMsgs.length) return null;
    const at = nowIso || new Date().toISOString();
    const created_at = isoOrNull(view.created_at) || (remoteMsgs[0] && remoteMsgs[0].at) || at;
    let updated_at = created_at;
    for (const m of remoteMsgs) if (m.at && m.at > updated_at) updated_at = m.at;
    const session = {
      id: view.id,
      title: cleanTitle(view.title) || "对话",
      created_at,
      updated_at,
      messages: remoteMsgs,
    };
    if (view.bot_id) session.bot_id = view.bot_id;
    return { session, added: remoteMsgs.length, changed: true };
  }
  if (!layout.isSafeId(localSession.id)) return null;
  const localMsgs = Array.isArray(localSession.messages) ? localSession.messages.filter((m) => m && m.id) : [];
  const known = new Set(localMsgs.map((m) => String(m.id)));
  const adds = remoteMsgs.filter((m) => !known.has(m.id));
  if (!adds.length) return { session: localSession, added: 0, changed: false };
  /* 先按 at(+ord) 排好新来的，再与本地消息稳定归并：同一时刻的本地旧消息保持在前，不被打乱。 */
  const addsSorted = adds.slice().sort(byAtThenOrder);
  const messages = localMsgs.concat(addsSorted).sort((a, b) => {
    const ta = (a && a.at) || "";
    const tb = (b && b.at) || "";
    if (ta < tb) return -1;
    if (ta > tb) return 1;
    const oa = a && Number.isInteger(a.ord) ? a.ord : null;
    const ob = b && Number.isInteger(b.ord) ? b.ord : null;
    if (oa !== null && ob !== null && oa !== ob) return oa - ob;
    return 0;
  });
  let updated_at = isoOrNull(localSession.updated_at) || isoOrNull(view.updated_at) || nowIso || new Date().toISOString();
  for (const m of adds) if (m.at && m.at > updated_at) updated_at = m.at;
  const session = Object.assign({}, localSession, {
    messages,
    updated_at,
  });
  if (isDefaultTitle(localSession.title) && !isDefaultTitle(view.title)) session.title = cleanTitle(view.title);
  if (!session.bot_id && view.bot_id) session.bot_id = view.bot_id;
  return { session, added: adds.length, changed: true };
}

module.exports = {
  DEFAULT_TITLES,
  isDefaultTitle,
  cleanTitle,
  cleanMessage,
  fromEvents,
  planPush,
  mergeIntoLocal,
};