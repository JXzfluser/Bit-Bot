"use strict";

/**
 * llm_anthropic_bridge.js — 第 253 轮：Anthropic Messages ⇄ OpenAI Chat Completions 协议转译。
 *
 * 为什么有它（用户原话）：
 *   「继续完善模型的账号路由能力。按目标要求可以实现本地已经相关主流agent的账号模型共享能力。」
 *
 * 本机四个主流 Coding Agent 里，Pi / Codex / OpenCode 都能直接说 OpenAI 协议，只有
 * Claude Code 只说 Anthropic Messages（`POST /v1/messages`）。要让它们共用 BitBot 的
 * 账号池与优先规则链，出口网关需要一层纯翻译：
 *   - toOpenAIRequest：Anthropic 请求 → OpenAI Chat Completions 请求（含 system、
 *     tools、tool_use / tool_result、图片块、stop_sequences、tool_choice）；
 *   - toAnthropicResponse：OpenAI 非流式回包 → Anthropic message（text / tool_use、
 *     stop_reason、usage）；
 *   - createStreamEncoder：OpenAI SSE chunk → Anthropic SSE 事件序列
 *     （message_start / content_block_* / message_delta / message_stop）。
 *
 * 纯数据纯函数：不联网、不读配置、不依赖 Electron；入口是 gateway（llm_gateway.js）。
 * 不做的事：不实现 Anthropic 专有 thinking 透传、不做 prompt 缓存与 batch；未识别的块
 * 安静跳过而不是编造内容。
 */

const ANTHROPIC_VERSION = "2023-06-01";

function nonEmptyString(v) {
  return typeof v === "string" && v.trim() ? v : "";
}

function blockText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => {
      if (typeof b === "string") return b;
      if (b && typeof b === "object" && b.type === "text") return String(b.text || "");
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function imageUrlOf(block) {
  if (!block || block.type !== "image" || !block.source || typeof block.source !== "object") return "";
  const s = block.source;
  if (s.type === "base64" && s.data) {
    const mt = nonEmptyString(s.media_type) || "image/png";
    return "data:" + mt + ";base64," + String(s.data);
  }
  if (s.type === "url" && s.url) return String(s.url);
  return "";
}

function extractSystem(system) {
  if (typeof system === "string") return system.trim() ? system : "";
  if (Array.isArray(system)) return blockText(system).trim() ? blockText(system) : "";
  return "";
}

function bad(code, message) {
  return { ok: false, error_code: code, error_message: message };
}

/**
 * Anthropic Messages 请求 → OpenAI Chat Completions 请求体。
 * @param {Object} body Anthropic /v1/messages 请求体
 * @returns {{ok:true, model:string, body:Object}|{ok:false, error_code:string, error_message:string}}
 */
function toOpenAIRequest(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) return bad("invalid_request", "request body must be a JSON object");
  const model = String(b.model || "").trim();
  if (!model) return bad("model_required", "model is required");
  if (!Array.isArray(b.messages) || !b.messages.length) return bad("messages_required", "messages must be a non-empty array");

  const messages = [];
  const sys = extractSystem(b.system);
  if (sys) messages.push({ role: "system", content: sys });

  for (const m of b.messages) {
    if (!m || typeof m !== "object" || typeof m.role !== "string" || !m.role) {
      return bad("invalid_message", "each message needs a string role");
    }
    const role = m.role;
    if (role === "assistant") {
      const blocks = Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content || "") }];
      const texts = [];
      const toolCalls = [];
      for (const bl of blocks) {
        if (!bl || typeof bl !== "object") continue;
        if (bl.type === "text") texts.push(String(bl.text || ""));
        else if (bl.type === "tool_use") {
          let input = {};
          if (bl.input && typeof bl.input === "object") input = bl.input;
          toolCalls.push({
            id: String(bl.id || "call_" + toolCalls.length),
            type: "function",
            function: { name: String(bl.name || ""), arguments: JSON.stringify(input) },
          });
        }
      }
      const msg = { role: "assistant", content: texts.length ? texts.join("") : (toolCalls.length ? null : "") };
      if (toolCalls.length) msg.tool_calls = toolCalls;
      messages.push(msg);
    } else if (role === "user" || role === "system") {
      const blocks = Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content || "") }];
      const toolMsgs = [];
      const parts = [];
      for (const bl of blocks) {
        if (!bl || typeof bl !== "object") continue;
        if (bl.type === "text") {
          parts.push({ type: "text", text: String(bl.text || "") });
        } else if (bl.type === "image") {
          const url = imageUrlOf(bl);
          if (url) parts.push({ type: "image_url", image_url: { url } });
        } else if (bl.type === "tool_result") {
          const txt = blockText(bl.content);
          toolMsgs.push({ role: "tool", tool_call_id: String(bl.tool_use_id || ""), content: txt });
        }
      }
      for (const tm of toolMsgs) messages.push(tm);
      if (role === "system") {
        if (parts.length) messages.push({ role: "system", content: parts.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean).join("\n") });
      } else if (parts.length) {
        const textOnly = parts.every((p) => p.type === "text");
        messages.push({ role: "user", content: textOnly ? parts.map((p) => p.text).join("") : parts });
      } else if (!toolMsgs.length) {
        messages.push({ role: "user", content: "" });
      }
    } else {
      return bad("invalid_message", "unsupported message role: " + String(role).slice(0, 24));
    }
  }

  const out = { model, messages, stream: b.stream === true };
  const maxTokens = Number(b.max_tokens);
  if (Number.isFinite(maxTokens) && maxTokens > 0) out.max_tokens = Math.max(1, Math.floor(maxTokens));
  if (typeof b.temperature === "number") out.temperature = b.temperature;
  if (typeof b.top_p === "number") out.top_p = b.top_p;
  if (Array.isArray(b.stop_sequences) && b.stop_sequences.length) out.stop = b.stop_sequences.map(String);

  if (Array.isArray(b.tools) && b.tools.length) {
    const tools = [];
    for (const t of b.tools) {
      if (!t || !t.name) continue;
      tools.push({
        type: "function",
        function: {
          name: String(t.name),
          description: String(t.description || ""),
          parameters: t.input_schema && typeof t.input_schema === "object"
            ? t.input_schema
            : { type: "object", properties: {} },
        },
      });
    }
    if (tools.length) {
      out.tools = tools;
      const tc = b.tool_choice && typeof b.tool_choice === "object" ? b.tool_choice : null;
      if (tc) {
        if (tc.type === "any") out.tool_choice = "required";
        else if (tc.type === "auto") out.tool_choice = "auto";
        else if (tc.type === "none") out.tool_choice = "none";
        else if (tc.type === "tool" && tc.name) out.tool_choice = { type: "function", function: { name: String(tc.name) } };
      }
    }
  }
  return { ok: true, model, body: out };
}

function mapStopReason(openaiReason, hasToolCalls) {
  if (hasToolCalls) return "tool_use";
  const r = String(openaiReason || "");
  if (r === "tool_calls" || r === "function_call") return "tool_use";
  if (r === "length") return "max_tokens";
  if (r === "stop" || r === "content_filter" || !r) return "end_turn";
  return "end_turn";
}

function messageId(openaiId) {
  const s = String(openaiId || "").replace(/^chatcmpl[-_]?/, "").replace(/[^A-Za-z0-9_]/g, "");
  return "msg_" + (s ? s.slice(0, 40) : "bitbot");
}

/**
 * OpenAI 非流式回包 → Anthropic message。
 * @param {Object} json OpenAI chat.completion
 * @param {string} requestedModel 客户端请求的模型别名（回显给客户端）
 */
function toAnthropicResponse(json, requestedModel) {
  const j = json && typeof json === "object" ? json : {};
  const choice = Array.isArray(j.choices) && j.choices[0] ? j.choices[0] : {};
  const msg = choice.message && typeof choice.message === "object" ? choice.message : {};
  const content = [];
  const text = typeof msg.content === "string" ? msg.content : blockText(msg.content);
  if (text) content.push({ type: "text", text });
  const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  for (const call of calls) {
    const fn = (call && call.function) || {};
    let input = {};
    try {
      const parsed = JSON.parse(String(fn.arguments || "{}"));
      if (parsed && typeof parsed === "object") input = parsed;
    } catch (_) {
      input = {};
    }
    content.push({
      type: "tool_use",
      id: String((call && call.id) || "toolu_" + content.length),
      name: String(fn.name || ""),
      input,
    });
  }
  if (!content.length) content.push({ type: "text", text: "" });
  const usage = j.usage && typeof j.usage === "object" ? j.usage : {};
  return {
    id: messageId(j.id),
    type: "message",
    role: "assistant",
    model: String(requestedModel || j.model || ""),
    content,
    stop_reason: mapStopReason(choice.finish_reason, calls.length > 0),
    stop_sequence: null,
    usage: {
      input_tokens: Math.max(0, Math.floor(Number(usage.prompt_tokens) || 0)),
      output_tokens: Math.max(0, Math.floor(Number(usage.completion_tokens) || 0)),
    },
  };
}

/** 粗估输入 token 数（/v1/messages/count_tokens 用；不编造精确值，只回估算口径）。 */
function approxInputTokens(body) {
  try {
    const text = JSON.stringify({
      system: body && body.system,
      messages: body && body.messages,
      tools: body && body.tools,
    });
    return Math.max(1, Math.ceil(String(text || "").length / 4));
  } catch (_) {
    return 1;
  }
}

/* ── SSE 流式转译 ───────────────────────────────────────────────────── */

function sse(event, data) {
  return "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n";
}

/**
 * 有状态流式编码器：把 OpenAI SSE chunk 的 data JSON 转成 Anthropic SSE 事件文本。
 * 接口：start() / onChunk(json) / finish(finishReason, usage) / error(type, message) → string。
 */
function createStreamEncoder(requestedModel) {
  const model = String(requestedModel || "");
  let started = false;
  let finished = false;
  let nextIndex = 0;
  let textIndex = -1;
  let finishReason = "";
  let usage = {};
  const toolBlocks = new Map();

  const start = () => {
    if (started) return "";
    started = true;
    return sse("message_start", {
      type: "message_start",
      message: {
        id: "msg_bitbot",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  };

  const onChunk = (j) => {
    if (finished || !j || typeof j !== "object") return "";
    let out = "";
    if (j.error) {
      out += start();
      out += sse("error", {
        type: "error",
        error: {
          type: "api_error",
          message: String(j.error.message || "upstream stream error"),
        },
      });
      return out;
    }
    if (j.usage && typeof j.usage === "object") usage = j.usage;
    const choice = Array.isArray(j.choices) && j.choices[0] ? j.choices[0] : null;
    if (!choice) return "";
    if (choice.finish_reason) finishReason = String(choice.finish_reason);
    const delta = choice.delta && typeof choice.delta === "object" ? choice.delta : null;
    if (!delta) return out;
    if (typeof delta.content === "string" && delta.content.length) {
      out += start();
      if (textIndex < 0) {
        textIndex = nextIndex++;
        out += sse("content_block_start", {
          type: "content_block_start",
          index: textIndex,
          content_block: { type: "text", text: "" },
        });
      }
      out += sse("content_block_delta", {
        type: "content_block_delta",
        index: textIndex,
        delta: { type: "text_delta", text: delta.content },
      });
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        if (!tc || typeof tc !== "object") continue;
        const ti = Number.isFinite(Number(tc.index)) ? Number(tc.index) : 0;
        const fn = tc.function && typeof tc.function === "object" ? tc.function : {};
        let blk = toolBlocks.get(ti);
        if (!blk) {
          out += start();
          const idx = nextIndex++;
          blk = { index: idx, id: String(tc.id || ("toolu_" + idx)), name: String(fn.name || "") };
          toolBlocks.set(ti, blk);
          out += sse("content_block_start", {
            type: "content_block_start",
            index: idx,
            content_block: { type: "tool_use", id: blk.id, name: blk.name, input: {} },
          });
        }
        if (typeof fn.arguments === "string" && fn.arguments.length) {
          out += sse("content_block_delta", {
            type: "content_block_delta",
            index: blk.index,
            delta: { type: "input_json_delta", partial_json: fn.arguments },
          });
        }
      }
    }
    return out;
  };

  const finish = (reason, finalUsage) => {
    if (finished) return "";
    finished = true;
    let out = start();
    if (finalUsage && typeof finalUsage === "object") usage = finalUsage;
    else if (reason && !usage) usage = {};
    const fr = finishReason || String(reason || "");
    const hasTools = toolBlocks.size > 0;
    if (textIndex >= 0) out += sse("content_block_stop", { type: "content_block_stop", index: textIndex });
    for (const blk of toolBlocks.values()) {
      out += sse("content_block_stop", { type: "content_block_stop", index: blk.index });
    }
    out += sse("message_delta", {
      type: "message_delta",
      delta: { stop_reason: mapStopReason(fr, hasTools), stop_sequence: null },
      usage: { output_tokens: Math.max(0, Math.floor(Number(usage.completion_tokens) || 0)) },
    });
    out += sse("message_stop", { type: "message_stop" });
    return out;
  };

  const error = (type, message) => {
    if (finished) return "";
    finished = true;
    return start() + sse("error", {
      type: "error",
      error: { type: String(type || "api_error"), message: String(message || "stream error") },
    });
  };

  return { start, onChunk, finish, error };
}

/** Anthropic 错误体（网关统一错误出口用）。 */
function errorBody(type, message) {
  return {
    type: "error",
    error: { type: String(type || "invalid_request_error"), message: String(message || "request failed") },
  };
}

function anthropicErrorType(status) {
  const s = Number(status) || 500;
  if (s === 400 || s === 404 || s === 413 || s === 422) return "invalid_request_error";
  if (s === 401 || s === 403) return "authentication_error";
  if (s === 429) return "rate_limit_error";
  if (s === 529 || s === 503) return "overloaded_error";
  return "api_error";
}

module.exports = {
  ANTHROPIC_VERSION,
  toOpenAIRequest,
  toAnthropicResponse,
  approxInputTokens,
  createStreamEncoder,
  errorBody,
  anthropicErrorType,
  mapStopReason,
};