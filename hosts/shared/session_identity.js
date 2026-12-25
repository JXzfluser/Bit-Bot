"use strict";

/**
 * 会话与 Bot 的身份对齐（纯函数，无 IO）。
 *
 * 为什么要有这一层：AgentContext 的槽位是 `<bot>__<session>`。
 * 只要同一个 session 在不同回合里被算成不同 bot，上一轮的事实就落在另一个
 * 文件里 —— 界面里历史还在，模型却像失忆。真实 UI 里至少有三条路会让这件事
 * 发生：
 *   1. 侧栏点开另一个 Bot 的 DM 会话，只切了 session、没切 activeBotId；
 *   2. 重启后只恢复了 active session，activeBotId 退回默认值；
 *   3. 迟到的 sessions 列表把 activeSessionId 弹回 store 里的旧 active_id。
 *
 * 所以身份以**会话自己**为准：会话标题是 `<Bot 名> · DM` 时，Bot 由标题决定，
 * 不信任渲染层那份可能过期的 activeBotId。Host 在回合入口再算一次，作为
 * 最后一道防线。
 */

/** 从 `<Bot 名> · DM` / `<Bot 名> · 对话` 里取出 Bot 名；不是 DM 标题返回 ""。 */
function dmTitleBotName(title) {
  const text = String(title || "").trim();
  const hit = text.match(/^(.*?)\s*·\s*(?:DM|对话)\s*$/i);
  return hit ? String(hit[1] || "").trim() : "";
}

/** 在 bots 列表里按名字（或 id）找回 Bot id；找不到返回 ""。 */
function botIdForSessionTitle(title, bots) {
  const name = dmTitleBotName(title);
  if (!name) return "";
  const list = Array.isArray(bots) ? bots : [];
  const hit = list.find(
    (b) => b && (String(b.name || "") === name || String(b.id || "") === name),
  );
  return hit && hit.id ? String(hit.id) : "";
}

/**
 * 第 271 轮：会话归哪个 Bot —— **唯一口径**。
 *
 * 以前「归属」散在 8 处：渲染层按 `title === "<Bot> · DM"` 猜、Host 按标题正则猜，
 * 而场景包建的会话只写了 `assistant: { id: bot.id, name, job }`（标题是「今晚一篇…」），
 * 于是它既不算公号主理人的对话、点 Bot 也进不去 —— 用户看到的是「点了公号主理人
 * 进的是另一条 DM，真聊的那条只能去最近对话里找」。
 *
 * 现在的顺序：会话自己带的 `bot_id` 命中某个 Bot 就以它为准（第 300 轮：
 * 普通会话第一回合落库的权威身份）；其次 `assistant.id` 命中某个 Bot（场景包 /
 * 点 Bot 新建的会话）；最后没有身份字段的旧会话才退回 `· DM / · 对话` 标题兜底。
 * 有 assistant 但不是 Bot（助理包）→ 不属于任何 Bot，不猜。
 */
function sessionOwnerBotId(session, bots) {
  if (!session || typeof session !== "object") return "";
  const list = Array.isArray(bots) ? bots : [];
  const stored = String(session.bot_id || "").trim();
  if (stored) {
    const hit = list.find((b) => b && String(b.id || "") === stored);
    if (hit && hit.id) return String(hit.id);
  }
  const a = session.assistant && typeof session.assistant === "object" ? session.assistant : null;
  if (a && a.id) {
    const hit = list.find((b) => b && String(b.id || "") === String(a.id));
    return hit && hit.id ? String(hit.id) : "";
  }
  return botIdForSessionTitle(session.title, list);
}

/** 某 Bot 名下的会话（新 → 旧）。 */
function sessionsForBot(sessions, botId, bots) {
  const id = String(botId || "");
  if (!id) return [];
  return (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && s.id && sessionOwnerBotId(s, bots) === id)
    .slice()
    .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
}

/** 点 Bot 打开哪条会话：正在看的属于它就留在原地，否则取它最近更新的一条；没有返回 null。 */
function pickBotSession(sessions, botId, bots, activeSessionId) {
  const owned = sessionsForBot(sessions, botId, bots);
  if (!owned.length) return null;
  const cur = String(activeSessionId || "");
  if (cur) {
    const hit = owned.find((s) => String(s.id) === cur);
    if (hit) return hit;
  }
  return owned[0];
}

/**
 * 这一回合该用哪个 Bot。
 *
 * - 会话落库了 bot_id 且命中某个 Bot：以 bot_id 为准（普通会话第一回合绑定）；
 * - 带 assistant.id 且命中某个 Bot 的会话：以 assistant 为准（权威字段）；
 * - DM 会话：以标题为准（修复“切了会话没切 Bot”）；
 * - 其他会话：尊重调用方给的 requestedBotId；
 * - 都没有：交给内核默认值（空串）。
 */
function resolveTurnBotId({ sessionTitle, sessionAssistant, sessionBotId, requestedBotId, bots, defaultBotId } = {}) {
  const list = Array.isArray(bots) ? bots : [];
  const stored = String(sessionBotId || "").trim();
  if (stored) {
    const hit = list.find((b) => b && String(b.id || "") === stored);
    if (hit && hit.id) return String(hit.id);
  }
  const a = sessionAssistant && typeof sessionAssistant === "object" ? sessionAssistant : null;
  if (a && a.id) {
    const list = Array.isArray(bots) ? bots : [];
    const hit = list.find((b) => b && String(b.id || "") === String(a.id));
    if (hit && hit.id) return String(hit.id);
  }
  const fromTitle = botIdForSessionTitle(sessionTitle, bots);
  if (fromTitle) return fromTitle;
  const requested = String(requestedBotId || "").trim();
  if (requested) return requested;
  return String(defaultBotId || "").trim();
}

/**
 * 列表刷新时该保留哪个会话为“当前”。
 *
 * 用户正在看的会话，不能因为一份**迟到的**列表（它的 active_id 还是旧的）
 * 被弹走。只有当前会话不存在了（被删）或还没有当前会话时，才接受列表给的
 * active_id。
 */
/**
 * Host 回合入口用的整合版：从会话存储读标题、从产品面读 Bot 列表，
 * 再交给 `resolveTurnBotId` 判定。依赖以函数注入，便于门禁用假数据验证，
 * 不把 Electron / 真实磁盘拖进门禁。
 */
function resolveSessionTurnBotId({
  sessionId,
  requestedBotId,
  getSession,
  listBots,
  defaultBotId,
} = {}) {
  let sessionTitle = "";
  let sessionAssistant = null;
  let sessionBotId = "";
  try {
    const got = typeof getSession === "function" ? getSession(sessionId) : null;
    const session = got && got.session ? got.session : got;
    if (session && String(session.id || sessionId) === String(sessionId)) {
      sessionTitle = String(session.title || "");
      sessionAssistant = session.assistant || null;
      sessionBotId = String(session.bot_id || "");
    }
  } catch (_) {
    /* 读不到会话就退回调用方给的 botId */
  }
  let bots = [];
  try {
    const view = typeof listBots === "function" ? listBots() : null;
    bots = (view && Array.isArray(view.bots) && view.bots) || [];
  } catch (_) {
    /* 同上 */
  }
  return resolveTurnBotId({
    sessionTitle,
    sessionAssistant,
    sessionBotId,
    requestedBotId,
    bots,
    defaultBotId,
  });
}

/**
 * 第 300 轮：Host 回合入口的「解析 + 首回合绑定」。普通会话第一回合把解析出的
 * Bot 身份落库（只填空），之后 UI 的 activeBotId / 重启默认值再漂，上下文槽位也
 * 不会跟着换文件。绑定失败不挡回合。依赖以对象注入，便于门禁验证。
 */
function resolveAndBindSessionTurnBotId({ sessionId, requestedBotId, sessions, listBots, defaultBotId } = {}) {
  const getSession = (id) => (sessions && typeof sessions.get === "function" ? sessions.get(id) : null);
  const botId = resolveSessionTurnBotId({ sessionId, requestedBotId, getSession, listBots, defaultBotId });
  try {
    if (botId && sessions && typeof sessions.bindBot === "function") sessions.bindBot(sessionId, botId);
  } catch (_) { /* 绑定失败不能挡住回合 */ }
  return botId;
}

function nextActiveSessionId(current, sessionIds, fallbackActiveId) {
  const cur = String(current || "");
  const ids = Array.isArray(sessionIds) ? sessionIds.map((x) => String(x || "")) : [];
  if (cur && (ids.length === 0 || ids.includes(cur))) return cur;
  const fallback = String(fallbackActiveId || "");
  if (fallback && (ids.length === 0 || ids.includes(fallback))) return fallback;
  return cur;
}

const BB_SESSION_IDENTITY_API = {
  dmTitleBotName,
  botIdForSessionTitle,
  sessionOwnerBotId,
  sessionsForBot,
  pickBotSession,
  resolveTurnBotId,
  resolveSessionTurnBotId,
  resolveAndBindSessionTurnBotId,
  nextActiveSessionId,
};

/* 渲染层（index.html 经典脚本）与 Host（Node require）共用同一份纯函数：
   归属判定只能有一份实现，免得两边又各猜各的。 */
if (typeof window !== "undefined") window.__bbSessionIdentity = BB_SESSION_IDENTITY_API;
if (typeof module !== "undefined" && module.exports) module.exports = BB_SESSION_IDENTITY_API;
