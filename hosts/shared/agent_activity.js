"use strict";

/**
 * Agent Activity Ledger v0 — Action Graph 的最小落地。
 *
 * 为什么需要它：
 *   聊天记录回答“说了什么”，账本回答“谁、在哪个房间、对什么范围、做了什么事、
 *   有没有审批、花了多久/多少钱、结果如何”。未来级的 Bot 产品必须能审计，
 *   否则“它说做完了”只是文本，不是事实。
 *
 * 设计约束：
 *   - append-only JSONL，按 dataRoot 落地；不引入数据库。
 *   - 所有 detail 先过 p0_security.scrubDeep，再截断；账本也是 artifact，
 *     密钥/令牌不许原样进来。
 *   - 只做记录与读取，不在这里做审批决策；审批仍是 Host 的唯一裁决者。
 */

const fs = require("fs");
const path = require("path");
const { scrubDeep } = require("./p0_security");

const VERSION = 1;
const DETAIL_MAX_CHARS = 4000;
const STRING_MAX_CHARS = 500;
const READ_MAX = 5000;

function nowIso() {
  return new Date().toISOString();
}

function actionDir(dataRoot) {
  return path.join(String(dataRoot || ""), "agents", "activity");
}

function activityPath(dataRoot) {
  return path.join(actionDir(dataRoot), "actions.jsonl");
}

function makeId() {
  return (
    "act-" +
    Date.now().toString(36) +
    "-" +
    Math.random().toString(36).slice(2, 8)
  );
}

/** 账本里的字符串一律先脱敏再截断；detail 整体再限长。 */
function safeDetail(detail) {
  if (detail == null) return null;
  let scrubbed;
  try {
    scrubbed = scrubDeep(detail);
  } catch (_) {
    scrubbed = { unavailable: true };
  }
  let text;
  try {
    text = JSON.stringify(scrubbed);
  } catch (_) {
    text = JSON.stringify({ unavailable: true });
  }
  if (text.length > DETAIL_MAX_CHARS) {
    text = text.slice(0, DETAIL_MAX_CHARS) + "…";
  }
  return text;
}

function safeText(value) {
  if (value == null) return "";
  const text = String(value);
  const clipped = text.length > STRING_MAX_CHARS
    ? text.slice(0, STRING_MAX_CHARS) + "…"
    : text;
  try {
    return scrubDeep(clipped);
  } catch (_) {
    return clipped;
  }
}

/* 只允许可枚举的小字段；不把调用方对象整个 spread 进来，避免绕过脱敏。 */
function normalizeAction(input) {
  const o = input || {};
  return {
    version: VERSION,
    id: String(o.id || "").trim() || makeId(),
    at: String(o.at || "").trim() || nowIso(),
    kind: safeText(o.kind || "unknown"),
    principal: {
      type: safeText((o.principal && o.principal.type) || o.principal_type || "unknown"),
      id: safeText((o.principal && o.principal.id) || o.principal_id || ""),
      name: safeText((o.principal && o.principal.name) || o.principal_name || ""),
    },
    room_id: safeText(o.room_id || o.roomId || ""),
    task_sig: safeText(o.task_sig || o.taskSig || ""),
    bot_id: safeText(o.bot_id || o.botId || ""),
    tool: safeText(o.tool || ""),
    scope: safeText(o.scope || ""),
    approval: safeText(o.approval || "none"),
    ok: typeof o.ok === "boolean" ? o.ok : undefined,
    duration_ms: Number.isFinite(Number(o.duration_ms)) ? Math.max(0, Number(o.duration_ms)) : undefined,
    cost: o.cost && typeof o.cost === "object" ? {
      tokens_in: Number.isFinite(Number(o.cost.tokens_in)) ? Number(o.cost.tokens_in) : undefined,
      tokens_out: Number.isFinite(Number(o.cost.tokens_out)) ? Number(o.cost.tokens_out) : undefined,
      usd: Number.isFinite(Number(o.cost.usd)) ? Number(o.cost.usd) : undefined,
    } : undefined,
    trace_id: safeText(o.trace_id || o.traceId || ""),
    error: safeText(o.error || ""),
    detail: safeDetail(o.detail),
  };
}

/**
 * 追加一条动作记录。返回记录本身；写盘失败返回 {ok:false,error}。
 * 调用方应当把失败当诊断降级，不让它改变业务结果。
 */
function appendAction(dataRoot, input) {
  if (!dataRoot) return { ok: false, error: "data_root_required" };
  const record = normalizeAction(input);
  try {
    const dir = actionDir(dataRoot);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(activityPath(dataRoot), JSON.stringify(record) + "\n", "utf8");
    return record;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function parseLines(raw) {
  const rows = [];
  for (const line of String(raw || "").split("\n")) {
    const text = line.trim();
    if (!text) continue;
    try {
      const row = JSON.parse(text);
      if (row && typeof row === "object" && row.id && row.kind) rows.push(row);
    } catch (_) {
      /* 坏行跳过：账本不能因为一行损坏就读不动。 */
    }
  }
  return rows;
}

/**
 * 读取动作记录。默认返回最近 limit 条（时间正序）；过滤条件在读取侧做，
 * 便于同一个 append-only 文件服务多个视图。
 */
function readActions(dataRoot, opts) {
  const o = opts || {};
  if (!dataRoot) return [];
  let rows;
  try {
    if (!fs.existsSync(activityPath(dataRoot))) return [];
    rows = parseLines(fs.readFileSync(activityPath(dataRoot), "utf8"));
  } catch (_) {
    return [];
  }
  const roomId = String(o.room_id || o.roomId || "");
  const taskSig = String(o.task_sig || o.taskSig || "");
  const botId = String(o.bot_id || o.botId || "");
  const kind = String(o.kind || "");
  const since = String(o.since || "");
  if (roomId) rows = rows.filter((r) => r.room_id === roomId);
  if (taskSig) rows = rows.filter((r) => r.task_sig === taskSig);
  if (botId) rows = rows.filter((r) => r.bot_id === botId);
  if (kind) rows = rows.filter((r) => r.kind === kind);
  if (since) rows = rows.filter((r) => String(r.at || "") >= since);
  const limit = Math.max(1, Math.min(READ_MAX, Number(o.limit) || 200));
  return rows.slice(-limit);
}

/** 给产品视图用的摘要：数量、成败、耗时、token/费用。 */
function summarizeActions(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byKind = {};
  let ok = 0;
  let failed = 0;
  let durationMs = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let usd = 0;
  for (const row of list) {
    const kind = String((row && row.kind) || "unknown");
    byKind[kind] = (byKind[kind] || 0) + 1;
    if (row && row.ok === true) ok += 1;
    if (row && row.ok === false) failed += 1;
    durationMs += Number((row && row.duration_ms) || 0);
    const cost = (row && row.cost) || {};
    tokensIn += Number(cost.tokens_in || 0);
    tokensOut += Number(cost.tokens_out || 0);
    usd += Number(cost.usd || 0);
  }
  return {
    total: list.length,
    ok,
    failed,
    duration_ms: durationMs,
    by_kind: byKind,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
    usd,
  };
}

module.exports = {
  VERSION,
  activityPath,
  appendAction,
  readActions,
  summarizeActions,
  // 测试/排障用：真正的内部函数，不鼓励产品路径直接调用。
  _normalizeAction: normalizeAction,
};
