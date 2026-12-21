"use strict";

/**
 * llm_thinking.js — provider「思考 / 推理」热插拔字段（第 160 轮）。
 *
 * 为什么单开模块：思考参数的差异全在厂商的 OpenAI 兼容扩展字段上
 * （通义/Kimi 用 `enable_thinking`，OpenAI/部分网关用 `reasoning_effort`，
 * OpenAI 兼容聚合端点用 `reasoning.effort`，DeepSeek/Anthropic 风格用 `thinking.type`）。
 * 与其在请求体里硬编码某一家，不如让 provider 行自己声明 `thinking`：
 *
 *   provider / active.json / env `BITBOT_LLM_THINKING` 都接受同一形状：
 *     boolean     true=打开（按默认 mode），false=关闭
 *     number      >0 打开并作为 budget_tokens；0=关闭
 *     string      "on"/"off"/"true"/"false"/"1"/"0" 或 "low"|"medium"|"high"（effort）
 *     object      { enabled?, mode?, param?, effort?, budget_tokens?, payload?, always? }
 *
 *   mode（默认 "enable_thinking"）：
 *     "enable_thinking"   → { [param||"enable_thinking"]: true|false }
 *     "reasoning_effort"  → { [param||"reasoning_effort"]: effort|"none" }
 *     "reasoning"         → { [param||"reasoning"]: { effort } | { enabled:false } }
 *     "thinking"          → { [param||"thinking"]: { type:"enabled", budget_tokens? } | { type:"disabled" } }
 *     "payload"           → 直接合并 payload 对象（任意厂商字段，零代码适配）
 *
 *   关闭语义：默认 enabled:false 时**不往请求体塞任何字段**（老用户 payload
 *   一个字节不变）；只有 always:true 时才在关闭态显式发送 off 字段
 *   （例如 qwen3 某些模型默认思考开着，需要显式 enable_thinking:false）。
 *
 * 优先级（低 → 高）：provider.thinking → active.thinking → env BITBOT_LLM_THINKING。
 * 后三者只在「对得上当前 provider」时叠加上去（activeMatches 由调用方判断）。
 */

const DEFAULTS = Object.freeze({
  enabled: false,
  mode: "enable_thinking",
  param: "",
  effort: "",
  budget_tokens: 0,
  payload: null,
  always: false,
});

const MODE_DEFAULT_PARAM = Object.freeze({
  enable_thinking: "enable_thinking",
  reasoning_effort: "reasoning_effort",
  reasoning: "reasoning",
  thinking: "thinking",
});

const VALID_MODES = Object.keys(MODE_DEFAULT_PARAM).concat(["payload"]);
const OFF_WORDS = { off: 1, false: 1, "0": 1, no: 1, disabled: 1, none: 1 };
const ON_WORDS = { on: 1, true: 1, "1": 1, yes: 1, enabled: 1 };

function boolOf(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (OFF_WORDS[s]) return false;
    if (ON_WORDS[s]) return true;
    return Boolean(s);
  }
  return Boolean(v);
}

function cleanParam(v) {
  const s = String(v == null ? "" : v).trim();
  return /^[A-Za-z0-9_.-]{1,64}$/.test(s) ? s : "";
}

function cleanEffort(v) {
  const s = String(v == null ? "" : v).trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return s.slice(0, 24);
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * 把任意输入归一成固定形状；base 是低优先级声明（用于 active/env 覆盖）。
 * 返回对象始终带全部字段（便于 IPC / 门禁断言），不会返回 null。
 */
function normalizeLlmThinking(input, base) {
  const out = Object.assign({}, DEFAULTS, isPlainObject(base) ? base : {});
  if (isPlainObject(out.payload)) out.payload = Object.assign({}, out.payload);
  else out.payload = null;
  if (input == null || input === "") return out;

  let o = input;
  if (typeof o === "boolean") o = { enabled: o };
  else if (typeof o === "number") {
    o = Number.isFinite(o) && o > 0
      ? { enabled: true, budget_tokens: Math.floor(o) }
      : { enabled: false };
  } else if (typeof o === "string") {
    const v = o.trim().toLowerCase();
    if (!v) return out;
    if (OFF_WORDS[v]) o = { enabled: false };
    else if (ON_WORDS[v]) o = { enabled: true };
    else o = { enabled: true, effort: v };
  } else if (!isPlainObject(o)) {
    return out;
  }

  if (Object.prototype.hasOwnProperty.call(o, "enabled") || Object.prototype.hasOwnProperty.call(o, "on")) {
    out.enabled = boolOf(Object.prototype.hasOwnProperty.call(o, "enabled") ? o.enabled : o.on, out.enabled);
  } else if (input && typeof input === "object" && (o.mode || o.style || o.effort || o.param || o.payload || o.body || o.fields || o.budget_tokens)) {
    // 只给 mode/effort/payload 的对象视为「打开」的声明（provider 行里常见）。
    out.enabled = true;
  }

  const modeRaw = String(o.mode || o.style || "").trim().toLowerCase();
  if (modeRaw && VALID_MODES.includes(modeRaw)) {
    if (modeRaw !== out.mode) out.param = ""; // 换 mode 时旧 param 失效，回到该 mode 默认字段名
    out.mode = modeRaw;
  }

  if (o.param != null) {
    const p = cleanParam(o.param);
    if (p) out.param = p;
  }
  if (o.effort != null) {
    const e = cleanEffort(o.effort);
    if (e) out.effort = e;
  }
  if (o.budget_tokens != null) {
    const b = Number(o.budget_tokens);
    if (Number.isFinite(b) && b > 0) out.budget_tokens = Math.floor(b);
    else if (b === 0) out.budget_tokens = 0;
  }
  const rawPayload = isPlainObject(o.payload) ? o.payload : isPlainObject(o.body) ? o.body : isPlainObject(o.fields) ? o.fields : null;
  if (rawPayload) {
    out.payload = Object.assign({}, rawPayload);
    if (!modeRaw) out.mode = "payload";
  }
  if (Object.prototype.hasOwnProperty.call(o, "always")) out.always = Boolean(o.always);
  return out;
}

/**
 * 由归一后的 thinking 生成请求体附加字段；关闭且未 always 时返回 {}。
 * 不修改入参，返回全新对象（可直接 Object.assign 到 chat payload）。
 */
function llmThinkingPayload(thinking) {
  const o = normalizeLlmThinking(thinking);
  const out = {};
  if (!o.enabled && !o.always) return out;
  if (o.mode === "payload") {
    if (o.enabled && isPlainObject(o.payload)) Object.assign(out, o.payload);
    return out;
  }
  const param = o.param || MODE_DEFAULT_PARAM[o.mode] || "enable_thinking";
  if (o.mode === "enable_thinking") {
    out[param] = Boolean(o.enabled);
  } else if (o.mode === "reasoning_effort") {
    out[param] = o.enabled ? (o.effort || "medium") : "none";
  } else if (o.mode === "reasoning") {
    if (o.enabled) {
      const r = { effort: o.effort || "medium" };
      out[param] = r;
    } else {
      out[param] = { enabled: false };
    }
  } else if (o.mode === "thinking") {
    if (o.enabled) {
      const t = { type: "enabled" };
      if (o.budget_tokens > 0) t.budget_tokens = o.budget_tokens;
      out[param] = t;
    } else {
      out[param] = { type: "disabled" };
    }
  }
  return out;
}

/**
 * 合并三层来源：provider 目录声明 → active.json → env BITBOT_LLM_THINKING。
 * activeThinking 仅由调用方在「active 属于当前 provider」时传入。
 */
function resolveLlmThinking(provider, activeThinking, envValue) {
  let t = normalizeLlmThinking(provider && provider.thinking);
  if (activeThinking !== undefined && activeThinking !== null) {
    t = normalizeLlmThinking(activeThinking, t);
  }
  if (envValue !== undefined && envValue !== null && String(envValue).trim() !== "") {
    t = normalizeLlmThinking(envValue, t);
  }
  return t;
}

module.exports = {
  THINKING_DEFAULTS: DEFAULTS,
  THINKING_MODES: VALID_MODES,
  normalizeLlmThinking,
  llmThinkingPayload,
  resolveLlmThinking,
};
