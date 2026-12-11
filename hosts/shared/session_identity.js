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
 * 这一回合该用哪个 Bot。
 *
 * - DM 会话：以标题为准（修复“切了会话没切 Bot”）；
 * - 其他会话：尊重调用方给的 requestedBotId；
 * - 都没有：交给内核默认值（空串）。
 */
function resolveTurnBotId({ sessionTitle, requestedBotId, bots, defaultBotId } = {}) {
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
  try {
    const got = typeof getSession === "function" ? getSession(sessionId) : null;
    const session = got && got.session ? got.session : got;
    if (session && String(session.id || sessionId) === String(sessionId)) {
      sessionTitle = String(session.title || "");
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
    requestedBotId,
    bots,
    defaultBotId,
  });
}

function nextActiveSessionId(current, sessionIds, fallbackActiveId) {  const cur = String(current || "");
  const ids = Array.isArray(sessionIds) ? sessionIds.map((x) => String(x || "")) : [];
  if (cur && (ids.length === 0 || ids.includes(cur))) return cur;
  const fallback = String(fallbackActiveId || "");
  if (fallback && (ids.length === 0 || ids.includes(fallback))) return fallback;
  return cur;
}

module.exports = {
  dmTitleBotName,
  botIdForSessionTitle,
  resolveTurnBotId,
  resolveSessionTurnBotId,
  nextActiveSessionId,
};
