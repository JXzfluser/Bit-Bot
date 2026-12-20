"use strict";

/**
 * llm_responses_bridge.js — 第 253 轮：OpenAI Responses API ⇄ Chat Completions 协议转译。
 *
 * 为什么有它：本机 Codex CLI 当前版本只接受 `wire_api = "responses"`，请求
 * `POST /v1/responses`。要让 Codex 也能共享 BitBot 的账号池与路由别名，网关需要把
 * Responses 请求（instructions / input items / tools）转成 Chat Completions 请求，
 * 再把上游回包/流式 chunk 转回 Codex 能解析的 response / SSE 事件。
 *
 * 纯函数 + 纯状态机：不联网、不读配置、不依赖 Electron。只翻译文本消息、function 工具、
 * tool_calls；reasoning / namespace 工具等未识别项安静跳过，不编造内容。
 */

function bad(code, message) {
  return { ok: false, error_code: code, error_message: message };
}

function textParts(content) {
  if (typeof content === "string") return { text: content, hasImage: false, parts: null };
  if (!Array.isArray(content)) return { text: "", hasImage: false, parts: null };
  const parts = [];
  let text = "";
  for (const p of content) {
    if (typeof p === "string") { parts.push({ type: "text", text: p }); text += p; continue; }
    if (!p || typeof p !== "object") continue;
    if (p.type === "input_text" || p.type === "output_text" || p.type === "text") {
      const s = String(p.text || "");
      parts.push({ type: "text", text: s });
      text += s;
    } else if (p.type === "input_image" && p.image_url) {
      parts.push({ type: "image_url", image_url: { url: String(p.image_url) } });
    }
  }
  const hasImage = parts.some((p) => p.type === "image_url");
  return { text, hasImage, parts: hasImage ? parts : null };
}

/**
 * Responses API 请求 → Chat Completions 请求体。
 */
function toChatRequest(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) return bad("invalid_request", "request body must be a JSON object");
  const model = String(b.model || "").trim();
  if (!model) return bad("model_required", "model is required");

  const messages = [];
  if (typeof b.instructions === "string" && b.instructions.trim()) {
    messages.push({ role: "system", content: b.instructions });
  }

  const input = b.input;
  if (typeof input === "string") {
    messages.push({ role: "user", content: input });
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== "object") continue;
      const type = String(item.type || "");
      if (type === "function_call") {
        const call = {
          id: String(item.call_id || item.id || "call_" + messages.length),
          type: "function",
          function: { name: String(item.name || ""), arguments: String(item.arguments || "{}") },
        };
        const last = messages.length ? messages[messages.length - 1] : null;
        if (last && last.role === "assistant" && last.content === null && Array.isArray(last.tool_calls)) {
          last.tool_calls.push(call);
        } else {
          messages.push({ role: "assistant", content: null, tool_calls: [call] });
        }
        continue;
      }
      if (type === "function_call_output") {
        const out = typeof item.output === "string" ? item.output : JSON.stringify(item.output === undefined ? "" : item.output);
        messages.push({ role: "tool", tool_call_id: String(item.call_id || ""), content: out });
        continue;
      }
      if (type === "reasoning" || type === "item_reference") continue;
      if (type === "message" || (!type && item.role)) {
        const role0 = String(item.role || "user");
        const role = role0 === "developer" ? "system" : role0 === "system" ? "system" : role0 === "assistant" ? "assistant" : "user";
        const tp = textParts(item.content);
        if (role === "assistant") {
          messages.push({ role: "assistant", content: tp.text || "" });
        } else {
          messages.push({ role, content: tp.hasImage ? tp.parts : tp.text });
        }
      }
    }
  }
  if (!messages.some((m) => m.role === "user") && !messages.some((m) => m.role === "tool")) {
    return bad("input_required", "input must contain at least one user or tool message");
  }

  const out = { model, messages, stream: b.stream === true };
  const maxTokens = Number(b.max_output_tokens);
  if (Number.isFinite(maxTokens) && maxTokens > 0) out.max_tokens = Math.max(1, Math.floor(maxTokens));
  if (typeof b.temperature === "number") out.temperature = b.temperature;
  if (typeof b.top_p === "number") out.top_p = b.top_p;

  if (Array.isArray(b.tools) && b.tools.length) {
    const tools = [];
    for (const t of b.tools) {
      if (!t || typeof t !== "object") continue;
      if (t.type === "function" && t.name) {
        tools.push({
          type: "function",
          function: {
            name: String(t.name),
            description: String(t.description || ""),
            parameters: t.parameters && typeof t.parameters === "object" ? t.parameters : { type: "object", properties: {} },
          },
        });
      } else if (t.type === "function" && t.function && t.function.name) {
        tools.push({ type: "function", function: { name: String(t.function.name), description: String(t.function.description || ""), parameters: t.function.parameters || { type: "object", properties: {} } } });
      }
    }
    if (tools.length) {
      out.tools = tools;
      const tc = b.tool_choice;
      if (typeof tc === "string" && ["auto", "none", "required"].includes(tc)) out.tool_choice = tc;
      else if (tc && typeof tc === "object" && tc.type === "function" && tc.name) out.tool_choice = { type: "function", function: { name: String(tc.name) } };
    }
  }
  return { ok: true, model, body: out };
}

function respId(s) {
  const id = String(s || "").replace(/[^A-Za-z0-9_]/g, "");
  return "resp_" + (id ? id.slice(0, 36) : "bitbot");
}

function usageOf(u) {
  const o = u && typeof u === "object" ? u : {};
  const input = Math.max(0, Math.floor(Number(o.prompt_tokens ?? o.input_tokens) || 0));
  const output = Math.max(0, Math.floor(Number(o.completion_tokens ?? o.output_tokens) || 0));
  return { input_tokens: input, output_tokens: output, total_tokens: input + output };
}

function baseResponse(id, model, status, output, usage) {
  return {
    id,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status,
    error: null,
    incomplete_details: null,
    instructions: null,
    model: String(model || ""),
    output: output || [],
    parallel_tool_calls: true,
    previous_response_id: null,
    reasoning: { effort: null, summary: null },
    store: false,
    temperature: null,
    text: { format: { type: "text" } },
    tool_choice: "auto",
    tools: [],
    top_p: null,
    truncation: "disabled",
    usage: usage || null,
  };
}

/**
 * Chat Completions 非流式回包 → Responses API response 对象。
 */
function toResponse(openaiJson, requestedModel) {
  const j = openaiJson && typeof openaiJson === "object" ? openaiJson : {};
  const choice = Array.isArray(j.choices) && j.choices[0] ? j.choices[0] : {};
  const msg = choice.message && typeof choice.message === "object" ? choice.message : {};
  const output = [];
  const text = typeof msg.content === "string" ? msg.content : "";
  const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  if (text || !calls.length) {
    output.push({
      id: "msg_" + (String(j.id || "bitbot").replace(/[^A-Za-z0-9_]/g, "").slice(0, 32)),
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    });
  }
  for (let i = 0; i < calls.length; i++) {
    const c = calls[i] || {};
    const fn = c.function || {};
    output.push({
      id: "fc_" + String(i) + "_" + String(c.id || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 24),
      type: "function_call",
      status: "completed",
      call_id: String(c.id || "call_" + i),
      name: String(fn.name || ""),
      arguments: String(fn.arguments || "{}"),
    });
  }
  return baseResponse(respId(j.id), requestedModel || j.model || "", "completed", output, usageOf(j.usage));
}

function sse(event, data) {
  return "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n";
}

/**
 * 状态机：OpenAI Chat Completions SSE chunk → Responses API SSE 事件。
 */
function createStreamEncoder(requestedModel) {
  const rid = "resp_bitbot";
  let seq = 0;
  let started = false;
  let finished = false;
  let outputIndex = 0;
  let textItem = null;
  let finishReason = "";
  let usage = null;
  const toolItems = new Map();

  const ev = (name, payload) => sse(name, Object.assign({ type: name, sequence_number: seq++ }, payload));

  const start = () => {
    if (started) return "";
    started = true;
    return ev("response.created", { response: baseResponse(rid, requestedModel, "in_progress", [], null) });
  };

  const ensureText = () => {
    if (textItem) return "";
    const idx = outputIndex++;
    textItem = { id: "msg_bitbot", output_index: idx, text: "", closed: false };
    let out = ev("response.output_item.added", { output_index: idx, item: { id: textItem.id, type: "message", status: "in_progress", role: "assistant", content: [] } });
    out += ev("response.content_part.added", { item_id: textItem.id, output_index: idx, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
    return out;
  };

  const onChunk = (j) => {
    if (finished || !j || typeof j !== "object") return "";
    let out = "";
    if (j.error) {
      out += start();
      finished = true;
      out += ev("response.failed", { response: Object.assign(baseResponse(rid, requestedModel, "failed", [], null), { error: { code: String(j.error.code || "server_error"), message: String(j.error.message || "upstream stream error") } }) });
      return out;
    }
    if (j.usage && typeof j.usage === "object") usage = j.usage;
    const choice = Array.isArray(j.choices) && j.choices[0] ? j.choices[0] : null;
    if (!choice) return "";
    if (choice.finish_reason) finishReason = String(choice.finish_reason);
    const delta = choice.delta && typeof choice.delta === "object" ? choice.delta : null;
    if (!delta) return "";
    if (typeof delta.content === "string" && delta.content.length) {
      out += start();
      out += ensureText();
      textItem.text += delta.content;
      out += ev("response.output_text.delta", { item_id: textItem.id, output_index: textItem.output_index, content_index: 0, delta: delta.content });
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        if (!tc || typeof tc !== "object") continue;
        const ti = Number.isFinite(Number(tc.index)) ? Number(tc.index) : 0;
        const fn = tc.function && typeof tc.function === "object" ? tc.function : {};
        let blk = toolItems.get(ti);
        if (!blk) {
          out += start();
          const idx = outputIndex++;
          blk = { id: "fc_" + idx + "_" + String(tc.id || ("call_" + idx)), output_index: idx, call_id: String(tc.id || ("call_" + idx)), name: String(fn.name || ""), args: "" };
          toolItems.set(ti, blk);
          out += ev("response.output_item.added", { output_index: idx, item: { id: blk.id, type: "function_call", status: "in_progress", call_id: blk.call_id, name: blk.name, arguments: "" } });
        }
        if (typeof fn.arguments === "string" && fn.arguments.length) {
          blk.args += fn.arguments;
          out += ev("response.function_call_arguments.delta", { item_id: blk.id, output_index: blk.output_index, delta: fn.arguments });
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
    const fr = finishReason || String(reason || "");
    const output = [];
    if (textItem) {
      out += ev("response.output_text.done", { item_id: textItem.id, output_index: textItem.output_index, content_index: 0, text: textItem.text });
      const part = { type: "output_text", text: textItem.text, annotations: [] };
      out += ev("response.content_part.done", { item_id: textItem.id, output_index: textItem.output_index, content_index: 0, part });
      const item = { id: textItem.id, type: "message", status: "completed", role: "assistant", content: [part] };
      out += ev("response.output_item.done", { output_index: textItem.output_index, item });
      output.push(Object.assign({ output_index: textItem.output_index }, item));
    }
    for (const blk of toolItems.values()) {
      out += ev("response.function_call_arguments.done", { item_id: blk.id, output_index: blk.output_index, arguments: blk.args });
      const item = { id: blk.id, type: "function_call", status: "completed", call_id: blk.call_id, name: blk.name, arguments: blk.args };
      out += ev("response.output_item.done", { output_index: blk.output_index, item });
      output.push(Object.assign({ output_index: blk.output_index }, item));
    }
    output.sort((a, b) => a.output_index - b.output_index);
    const finalOutput = output.map((x) => { const y = Object.assign({}, x); delete y.output_index; return y; });
    const final = baseResponse(rid, requestedModel, "completed", finalOutput, usageOf(usage));
    final.incomplete_details = fr === "length" ? { reason: "max_output_tokens" } : null;
    out += ev("response.completed", { response: final });
    return out;
  };

  const error = (code, message) => {
    if (finished) return "";
    finished = true;
    return start() + ev("response.failed", { response: Object.assign(baseResponse(rid, requestedModel, "failed", [], null), { error: { code: String(code || "server_error"), message: String(message || "stream error") } }) });
  };

  return { start, onChunk, finish, error };
}

module.exports = {
  toChatRequest,
  toResponse,
  baseResponse,
  createStreamEncoder,
};