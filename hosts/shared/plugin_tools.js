"use strict";

/**
 * plugin_tools.js — DeepSeek / OpenAI 兼容的函数工具声明归一化。
 *
 * 只做“插件清单里的 tools[] 怎么收、怎么验、怎么转”：
 *   - 接受 Chat Completions 嵌套格式 { type:"function", function:{ name, description, parameters, strict? } }
 *   - 接受 Responses API 扁平格式 { type:"function", name, description, parameters, strict? }
 *   - 统一输出嵌套格式（DeepSeek Chat Completions 与 OpenAI 都认）
 *   - 另给 toResponsesTools() 转回 DeepSeek Responses API 需要的扁平格式
 *
 * 限制对齐 DeepSeek 工具调用文档：最多 128 个 function；
 * name 仅允许字母/数字/下划线/连字符，长度 1–64；description 最多 1024；
 * parameters 必须是 JSON Schema 对象（缺省为 { type:"object", properties:{} }）。
 *
 * 本模块不执行任何工具；执行仍由 mcpServers / hooks 等显式能力承接并受权限约束。
 */

const MAX_TOOLS = 128;
const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DESCRIPTION = 1024;
const MAX_PARAMETERS_BYTES = 64 * 1024;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalizeTool(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: "bad_tool" };
  const type = raw.type == null ? "function" : String(raw.type).trim();
  if (type !== "function") return { ok: false, error: "unsupported_tool_type", type };
  const fn = isPlainObject(raw.function) ? raw.function : raw;
  if (!isPlainObject(fn)) return { ok: false, error: "bad_tool_function" };

  const name = String(fn.name || "").trim();
  if (!NAME_RE.test(name)) return { ok: false, error: "bad_tool_name", name };

  const description = String(fn.description == null ? "" : fn.description).trim();
  if (description.length > MAX_DESCRIPTION) {
    return { ok: false, error: "tool_description_too_long", name, length: description.length };
  }

  let parameters = fn.parameters;
  if (parameters == null) parameters = { type: "object", properties: {} };
  if (!isPlainObject(parameters)) return { ok: false, error: "bad_tool_parameters", name };
  let parametersBytes = 0;
  try {
    parametersBytes = Buffer.byteLength(JSON.stringify(parameters), "utf8");
  } catch (_) {
    return { ok: false, error: "bad_tool_parameters", name };
  }
  if (parametersBytes > MAX_PARAMETERS_BYTES) {
    return { ok: false, error: "tool_parameters_too_large", name, bytes: parametersBytes };
  }

  const out = { type: "function", function: { name, description, parameters } };
  if (fn.strict != null) {
    if (typeof fn.strict !== "boolean") return { ok: false, error: "bad_tool_strict", name };
    out.function.strict = fn.strict;
  }
  return { ok: true, tool: out };
}

/**
 * @param {Array} raw
 * @returns {{ok:true, tools:Array}|{ok:false, error:string, ...}}
 */
function parseTools(raw) {
  if (!Array.isArray(raw)) return { ok: false, error: "bad_tools" };
  if (raw.length > MAX_TOOLS) return { ok: false, error: "too_many_tools", count: raw.length, max: MAX_TOOLS };
  const tools = [];
  const seen = new Set();
  for (const item of raw) {
    const r = normalizeTool(item);
    if (!r.ok) return r;
    const name = r.tool.function.name;
    if (seen.has(name)) return { ok: false, error: "duplicate_tool", name };
    seen.add(name);
    tools.push(r.tool);
  }
  return { ok: true, tools };
}

/** 嵌套格式 → DeepSeek Responses API 的扁平 function 工具。 */
function toResponsesTools(tools) {
  return (Array.isArray(tools) ? tools : []).filter((t) => t && t.type === "function" && isPlainObject(t.function)).map((t) => {
    const f = t.function;
    const out = {
      type: "function",
      name: f.name,
      description: f.description || "",
      parameters: isPlainObject(f.parameters) ? f.parameters : { type: "object", properties: {} },
    };
    if (typeof f.strict === "boolean") out.strict = f.strict;
    return out;
  });
}

/** 给插件目录/API 的轻量摘要：只暴露名字与描述，不把大 schema 塞进列表。 */
function summarizeTools(tools) {
  return (Array.isArray(tools) ? tools : []).filter((t) => t && t.type === "function" && isPlainObject(t.function)).map((t) => ({
    name: t.function.name,
    description: t.function.description || "",
    strict: t.function.strict === true,
  }));
}

module.exports = {
  MAX_TOOLS,
  NAME_RE,
  MAX_DESCRIPTION,
  MAX_PARAMETERS_BYTES,
  normalizeTool,
  parseTools,
  toResponsesTools,
  summarizeTools,
};
