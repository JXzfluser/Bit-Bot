"use strict";

/**
 * llm_local_tools.js — 本地模型「工具调用能力」降级缓存（第 264 轮）。
 *
 * 为什么有它（一手证据，2026-12-20 本机实测）：
 *   本机 Ollama 0.20.6 只有一个模型 gemma2:2b，/api/show 的 capabilities 只有
 *   ["completion"]（没有 tools）；带 tools 的 /v1/chat/completions 回 HTTP 400：
 *     {"error":{"message":"registry.ollama.ai/library/gemma2:2b does not support tools", ...}}
 *   而不带 tools 的同一条请求 3 秒内正常回话。
 *   内核 AgentLoop 每一跳都带工具清单（agentLoopTools: true）⇒ 本地小模型在对话里
 *   必 400、且 400 不在 llmShouldFailover 的名单里 ⇒ 用户看到的就是「模型不行」。
 *
 * 这里不谎报「它支持工具」：只做三件事 ——
 *   1. isToolUnsupportedError(text)：认出供应商「不支持工具」的原文（Ollama / 兼容网关的几种说法）；
 *   2. 记住某 provider::model 不支持工具（<dataRoot>/llm/model_caps.json，原子写、不含密钥）；
 *   3. 给 wire 一个查询口：已知不支持 ⇒ 下一跳直接不带 tools（纯对话）。
 *
 * 纯函数 + 一个 JSON 缓存文件；不联网、不进对话、不读凭据。
 */

const fs = require("fs");
const path = require("path");

const CAPS_FILE = "model_caps.json";

/** 「不支持工具调用」的供应商原文。只认语义，不认某一家固定句子。 */
const TOOL_UNSUPPORTED_RE = new RegExp(
  [
    "does\\s+not\\s+support\\s+tools?",
    "tools?\\s+(?:is|are)\\s+not\\s+supported",
    "does\\s+not\\s+support\\s+(?:function|tool)\\s+calling",
    "function\\s+calling\\s+is\\s+not\\s+supported",
    "tool\\s*(?:use|calls?)\\s+(?:is|are)\\s+not\\s+supported",
    "不支持(?:工具|函数)调用",
  ].join("|"),
  "i",
);

/** 错误文本里是否在说「这个模型不支持 tools」。空/非字符串 → false（不猜）。 */
function isToolUnsupportedError(text) {
  const s = String(text == null ? "" : text);
  if (!s) return false;
  return TOOL_UNSUPPORTED_RE.test(s);
}

/** 缓存键：provider::model（两侧都 trim，空任一 → ""）。 */
function modelKey(providerId, model) {
  const p = String(providerId || "").trim().toLowerCase();
  const m = String(model || "").trim();
  if (!p || !m) return "";
  return p + "::" + m;
}

function capsPath(dataRoot) {
  return path.join(String(dataRoot || ""), "llm", CAPS_FILE);
}

function emptyCaps() {
  return { version: 1, models: {} };
}

function normalizeCaps(raw) {
  const out = emptyCaps();
  const src = raw && typeof raw === "object" && raw.models && typeof raw.models === "object" ? raw.models : {};
  for (const k of Object.keys(src)) {
    const hit = src[k];
    if (!hit || typeof hit !== "object") continue;
    if (typeof hit.tools !== "boolean") continue;
    const key = String(k || "").trim().toLowerCase();
    if (!key || !key.includes("::")) continue;
    out.models[key] = {
      tools: hit.tools,
      at: Number(hit.at) || 0,
      note: String(hit.note || "").slice(0, 160),
    };
  }
  return out;
}

/** 读缓存：没文件 / 坏 JSON / 没 dataRoot → 空表（不抛）。 */
function loadCaps(dataRoot) {
  if (!dataRoot) return emptyCaps();
  const p = capsPath(dataRoot);
  try {
    if (!fs.existsSync(p)) return emptyCaps();
    return normalizeCaps(JSON.parse(fs.readFileSync(p, "utf8")));
  } catch (_) {
    return emptyCaps();
  }
}

/** 原子写（tmp + rename）；失败返回 ""，不抛。 */
function saveCaps(dataRoot, caps) {
  if (!dataRoot) return "";
  const p = capsPath(dataRoot);
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const body = JSON.stringify(normalizeCaps(caps), null, 2);
    const tmp = p + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, p);
    return p;
  } catch (_) {
    return "";
  }
}

/** 纯函数：在已加载的 caps 里，这个 provider::model 是否已知「不支持工具」。 */
function isToolsDisabled(caps, providerId, model) {
  const key = modelKey(providerId, model);
  if (!key) return false;
  const hit = caps && caps.models ? caps.models[key] : null;
  return Boolean(hit && hit.tools === false);
}

/** 便捷口：现读缓存再判断；空参数 / 没记录 → true（保持原有「带工具」行为，不误伤）。 */
function toolsAllowedFor(dataRoot, providerId, model) {
  const key = modelKey(providerId, model);
  if (!key || !dataRoot) return true;
  return !isToolsDisabled(loadCaps(dataRoot), providerId, model);
}

/**
 * 记住「这个 provider::model 不支持工具调用」。
 * 返回写入的条目（{key, tools:false, at, note}）；参数不全或写失败 → null。
 */
function rememberNoTools(dataRoot, providerId, model, note) {
  const key = modelKey(providerId, model);
  if (!dataRoot || !key) return null;
  const caps = loadCaps(dataRoot);
  caps.models[key] = {
    tools: false,
    at: Date.now(),
    note: String(note || "").replace(/\s+/g, " ").trim().slice(0, 120),
  };
  const saved = saveCaps(dataRoot, caps);
  return saved ? { key, tools: false, at: caps.models[key].at, note: caps.models[key].note } : null;
}

module.exports = {
  CAPS_FILE,
  isToolUnsupportedError,
  modelKey,
  capsPath,
  emptyCaps,
  normalizeCaps,
  loadCaps,
  saveCaps,
  isToolsDisabled,
  toolsAllowedFor,
  rememberNoTools,
};