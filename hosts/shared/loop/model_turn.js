"use strict";

/**
 * loop/model_turn.js — LOOP 的模型回合（第 352 轮）。
 *
 * 干什么：给 `inbox_service` 里要模型的流程（wechat-content：写稿那一步）注入 `modelTurn(prompt, info)`。
 * 走的路和「外援 Bot 跟随项目模型」是同一条：**本机模型网关**（llm_gateway，127.0.0.1，OpenAI 协议
 * `POST /v1/chat/completions`，非流式），进程内临时 key（用完立即吊销，不落盘、不出 IPC），
 * 模型默认 `"default"`（模型中心的路由默认档，和「模型中心 / 路由」里配的优先链一致），也可以传
 * `model: "provider::model"`（池 key 形状，归一成网关别名 `provider/model`）。
 *
 * 不假装：
 *   - 网关没登记 / 起不来 → preflight 回 `{ok:false, error:"model_gateway_unavailable", message}`；
 *   - 网关回 4xx/5xx 或空内容 / 超时 → `{ok:false, error:"<人话>"}`（wechat_executors 会把 error 当这一步的失败原因）；
 *   - 不缓存、不重试（重试由 LOOP 的 on_fail 决定，别在这里偷偷重发一次把 token 花两份）。
 *
 * 边界：不读用户 Agent 的本机登录态，只走 BitBot 自己配的网关；不在门禁里连真上游（门禁用假上游 + 真网关）。
 */

const llmGateway = require("../llm_gateway");
const modelBridge = require("../local_agent/model_bridge");

const DEFAULT_TIMEOUT_MS = 120000;

function gatewayModelSpec(model) {
  return modelBridge.gatewayModelSpec(model);
}

function errorTextOf(res, raw) {
  try {
    const j = JSON.parse(raw);
    const e = j && j.error;
    if (e && typeof e === "object") return String(e.message || e.code || e.type || "");
    if (typeof e === "string") return e;
  } catch (_) { /* 不是 JSON 就按文本截一段 */ }
  return String(raw || "").replace(/\s+/g, " ").slice(0, 200);
}

function contentOf(json) {
  const c = json && Array.isArray(json.choices) && json.choices[0] && json.choices[0].message
    ? json.choices[0].message.content
    : "";
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c.map((part) => (typeof part === "string" ? part : (part && (part.text || part.content)) || "")).join("");
  }
  return "";
}

/**
 * 造一个 modelTurn(prompt, info)，并挂上 `preflight()`（起流程前问一句「网关能不能用」）。
 *
 * @param {object} opts
 * @param {string} opts.dataRoot            数据根（网关配置在 <dataRoot>/llm/gateway.json）
 * @param {object|Function} [opts.gateway]  网关实例（或返回它的函数）；缺省用 llmGateway.getSharedGateway()
 * @param {string} [opts.model]             模型：缺省 "default"（路由默认档）；也可 "provider::model"
 * @param {number} [opts.timeoutMs]         单次回合超时（默认 120s）
 * @param {Function} [opts.fetchImpl]       注入 fetch（门禁用）；缺省 globalThis.fetch
 * @returns {Function} modelTurn，带 modelTurn.preflight()
 */
function createModelTurn(opts) {
  const o = opts || {};
  const dataRoot = String(o.dataRoot || process.env.BITBOT_DATA_ROOT || "");
  const model = gatewayModelSpec(o.model || "default");
  const timeoutMs = Math.max(1, Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const fetchImpl = typeof o.fetchImpl === "function" ? o.fetchImpl : (typeof fetch === "function" ? fetch : null);

  function gatewayRef() {
    if (typeof o.gateway === "function") {
      try { return o.gateway(); } catch (_) { return null; }
    }
    if (o.gateway) return o.gateway;
    try { return llmGateway.getSharedGateway(); } catch (_) { return null; }
  }

  /** 起流程前问一句：网关登记了吗？没起就起一下（与 model_bridge 同一做法）。 */
  async function preflight() {
    const gw = gatewayRef();
    if (!gw || typeof gw.status !== "function") {
      return { ok: false, error: "model_gateway_unavailable", message: "本机模型网关没就绪：先去「模型中心」配好模型再起这条" };
    }
    let st = null;
    try { st = gw.status(); } catch (_) { st = null; }
    if (!st || !st.running) {
      if (typeof gw.start !== "function") {
        return { ok: false, error: "model_gateway_unavailable", message: "本机模型网关起不来：当前实例没有 start()" };
      }
      try {
        st = await gw.start({ port: (st && st.port) || 0 });
      } catch (err) {
        return { ok: false, error: "model_gateway_unavailable", message: "本机模型网关起不来：" + String((err && err.message) || err) };
      }
    }
    const url = String((st && st.url) || "").replace(/\/+$/, "");
    if (!st || !st.running || !url) {
      return { ok: false, error: "model_gateway_unavailable", message: "本机模型网关没有返回可用地址" };
    }
    return { ok: true, url, model };
  }

  async function modelTurn(prompt, info) {
    const pre = await preflight();
    if (!pre.ok) return { ok: false, error: pre.message || pre.error };
    if (!fetchImpl) return { ok: false, error: "当前运行时没有 fetch，调不了模型" };
    const keyObj = llmGateway.issueEphemeralKey({ label: "loop-model-turn", rate_limit_per_min: 120 });
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs) : null;
    try {
      const body = {
        model: pre.model,
        messages: [{ role: "user", content: String(prompt || "") }],
        stream: false,
      };
      if (info && typeof info === "object" && info.temperature !== undefined) body.temperature = info.temperature;
      const res = await fetchImpl(pre.url + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + keyObj.key },
        body: JSON.stringify(body),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      const raw = await res.text();
      if (!res.ok) {
        const msg = errorTextOf(res, raw) || ("HTTP " + res.status);
        return { ok: false, error: "模型网关回 " + res.status + "：" + msg };
      }
      let json = null;
      try { json = JSON.parse(raw); } catch (_) { json = null; }
      const text = contentOf(json).trim();
      if (!text) return { ok: false, error: "模型没有给出内容（空回）" };
      const headers = res.headers && typeof res.headers.get === "function" ? res.headers : null;
      return {
        ok: true,
        text,
        model: pre.model,
        provider_id: headers ? String(headers.get("x-bitbot-provider") || "") : "",
        upstream_model: headers ? String(headers.get("x-bitbot-model") || "") : "",
      };
    } catch (err) {
      if (err && (err.name === "AbortError" || err.code === "ABORT_ERR")) {
        return { ok: false, error: "模型回合超时（" + Math.round(timeoutMs / 1000) + " 秒没回）" };
      }
      return { ok: false, error: "模型回合出错：" + String((err && err.message) || err || "未知错误") };
    } finally {
      if (timer) clearTimeout(timer);
      try { llmGateway.revokeEphemeralKey(keyObj.id); } catch (_) { /* 吊销失败不该盖掉这一次的结果 */ }
    }
  }

  modelTurn.preflight = preflight;
  modelTurn.model = model;
  modelTurn.dataRoot = dataRoot;
  return modelTurn;
}

module.exports = { createModelTurn, gatewayModelSpec, DEFAULT_TIMEOUT_MS };