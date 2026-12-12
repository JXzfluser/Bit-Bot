"use strict";

/**
 * LLM 预算 v0 — 把“成本可见”变成“到点真的停”。
 *
 * 口径：
 *   - 账本是已有的 data/llm/chats.jsonl（provider 回报 usage 的调用才计 token）；
 *   - 价格表可选 data/llm/prices.json；没有价格就只按 token 截停，不编 USD；
 *   - 每调一次模型前检查：本轮 turn / 今天 day 的 token 或 USD 是否已经超；
 *   - 已超就返回 budget_exceeded，不再发起网络请求。
 *
 * 诚实边界：
 *   - 单次调用内部无法预知输出长度，所以硬停发生在“下一次模型调用”前；
 *     已经发生的一笔一定记账，不会倒回去假装没花。
 *   - provider 不回报 usage 时 token 记 0；预算无法据此判断，不冒充精确。
 */

const fs = require("fs");
const path = require("path");

function nowIso() { return new Date().toISOString(); }
function todayKey(d) {
  const x = d || new Date();
  return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0");
}
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/* 账本里的 at 是 **UTC ISO**（new Date().toISOString()），而 todayKey() 给的是
   **本地日期**。拿本地日期去 startsWith 一个 UTC 串，在 UTC+8 的每天
   00:00–08:00 之间必然对不上 —— 那 8 小时里当天的账一笔都读不到，
   预算快照显示 0，硬停等于没设。
   所以日期一律按「把时间戳解成当地时间再取年月日」算，两边用同一把尺子。 */
function dayKeyOf(at) {
  const s = String(at || "");
  if (!s) return "";
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return todayKey(d);
  return s.slice(0, 10); /* 解不动的时间戳退回字面前缀，至少不把整行吞掉 */
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return fallback; }
}

function config(dataRoot) {
  const root = String(dataRoot || ".");
  const file = path.join(root, "llm", "budget.json");
  const saved = readJson(file, {});
  const env = process.env;
  return {
    turn_usd: num(saved.turn_usd || env.BITBOT_LLM_BUDGET_TURN_USD || 0),
    day_usd: num(saved.day_usd || env.BITBOT_LLM_BUDGET_USD || 0),
    turn_tokens: num(saved.turn_tokens || env.BITBOT_LLM_BUDGET_TURN_TOKENS || 0),
    day_tokens: num(saved.day_tokens || env.BITBOT_LLM_BUDGET_TOKENS || 0),
  };
}

function prices(dataRoot) {
  const root = String(dataRoot || ".");
  const table = readJson(path.join(root, "llm", "prices.json"), {});
  return table && typeof table === "object" ? table : {};
}

function priceFor(dataRoot, provider, model) {
  const p = prices(dataRoot);
  const key = String(provider || "") + ":" + String(model || "");
  const exact = p[key];
  if (exact && typeof exact === "object") {
    return { input_per_1m: num(exact.input_per_1m), output_per_1m: num(exact.output_per_1m) };
  }
  const byProvider = p[String(provider || "")];
  if (byProvider && typeof byProvider === "object") {
    return { input_per_1m: num(byProvider.input_per_1m), output_per_1m: num(byProvider.output_per_1m) };
  }
  return null;
}

function costOf(row, dataRoot) {
  const usage = (row && row.usage) || {};
  const prompt = num(usage.prompt_tokens);
  const completion = num(usage.completion_tokens);
  const price = priceFor(dataRoot, row && row.provider_id, row && row.model);
  if (!price) return { tokens: prompt + completion, usd: null, priced: false };
  return {
    tokens: prompt + completion,
    usd: (prompt / 1e6) * price.input_per_1m + (completion / 1e6) * price.output_per_1m,
    priced: true,
  };
}

function readRows(dataRoot) {
  const file = path.join(String(dataRoot || "."), "llm", "chats.jsonl");
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const rows = [];
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    try {
      const row = JSON.parse(s);
      if (row && row.kind === "llm_chat") rows.push(row);
    } catch (_) { /* skip bad line */ }
  }
  return rows;
}

function snapshot(dataRoot, opts) {
  const root = String(dataRoot || ".");
  const o = opts || {};
  const rows = readRows(root);
  const today = todayKey();
  const turnId = String(o.turnId || "");
  let day = { calls: 0, tokens: 0, usd: 0, priced_calls: 0, unpriced_calls: 0 };
  let turn = { calls: 0, tokens: 0, usd: 0, priced_calls: 0, unpriced_calls: 0 };
  for (const row of rows) {
    if (dayKeyOf(row.at) !== today) continue;
    const c = costOf(row, root);
    day.calls += 1;
    day.tokens += c.tokens;
    if (c.priced) { day.usd += c.usd; day.priced_calls += 1; } else { day.unpriced_calls += 1; }
    if (turnId && String(row.turn_id || "") === turnId) {
      turn.calls += 1;
      turn.tokens += c.tokens;
      if (c.priced) { turn.usd += c.usd; turn.priced_calls += 1; } else { turn.unpriced_calls += 1; }
    }
  }
  return {
    ok: true,
    at: nowIso(),
    turn_id: turnId || null,
    day: Object.assign(day, { usd: Number(day.usd.toFixed(6)) }),
    turn: Object.assign(turn, { usd: Number(turn.usd.toFixed(6)) }),
    config: config(root),
  };
}

function checkBudget(dataRoot, opts) {
  const o = opts || {};
  const snap = snapshot(dataRoot, { turnId: o.turnId });
  const cfg = snap.config;
  const checks = [];
  if (cfg.turn_tokens > 0) checks.push({ scope: "turn", kind: "tokens", used: snap.turn.tokens, limit: cfg.turn_tokens });
  if (cfg.turn_usd > 0) checks.push({ scope: "turn", kind: "usd", used: snap.turn.usd, limit: cfg.turn_usd });
  if (cfg.day_tokens > 0) checks.push({ scope: "day", kind: "tokens", used: snap.day.tokens, limit: cfg.day_tokens });
  if (cfg.day_usd > 0) checks.push({ scope: "day", kind: "usd", used: snap.day.usd, limit: cfg.day_usd });
  for (const c of checks) {
    if (c.used > c.limit) {
      return {
        ok: false,
        error: "llm_budget_exceeded",
        scope: c.scope,
        kind: c.kind,
        used: c.used,
        limit: c.limit,
        snapshot: snap,
        message: (c.scope === "turn" ? "这一轮" : "今天") + "的模型" +
          (c.kind === "tokens" ? " token" : "费用") + "已到上限（" + c.used + " / " + c.limit + "），已停下，不再发起模型调用",
      };
    }
  }
  return { ok: true, snapshot: snap };
}

module.exports = { snapshot, checkBudget, config, prices, costOf, todayKey };
