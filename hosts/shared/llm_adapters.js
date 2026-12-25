"use strict";

/**
 * llm_adapters.js — provider 接入方式的薄注册层。
 *
 * 背景：现有 catalog 已经能描述 DeepSeek / Qwen / Kimi / MiniMax / Agnes /
 * 各类 OpenAI 兼容聚合端点，但「接入方式」本身没有类型：所有 provider
 * 都被当成 Bearer key + /chat/completions。再接 WorkBuddy 账号模型、豆包方舟、
 * 企业网关时，差异会散落在 resolve / models / test / chat / error 五处。
 *
 * 这里只做**稳定的共同合同**，不替代 SDK：
 *   - adapter_kind：provider 行声明自己是哪一类接入方式；
 *   - auth_mode：凭证从哪里来（API key / 账号授权）；
 *   - requiresPublicConfig：是否需要先拿到 WorkBuddy 的 publicConfig；
 *   - normalizeError：把该接入方式的语义错误码翻成用户能懂的提示；
 *   - adapterStatus：在没授权时如实说不可用，不静默回退、不假装成功。
 *
 * 重要边界：WorkBuddy 账号模型需要 WorkBuddy 云服务先启用并取得 publicConfig。
 * 当前会话没有启用，所以这里只注册适配器形态，绝不内置 endpoint / key，也不
 * 声称账号模型已经接通。
 */

const OPENAI_COMPATIBLE = Object.freeze({
  id: "openai_compatible",
  label: "OpenAI 兼容端点",
  auth_mode: "api_key",
  requiresApiKey: true,
  requiresPublicConfig: false,
  availability: "ready",
  normalizeError() {
    return null; // 走既有 HTTP 状态映射，不在这里重复一遍
  },
});

const WORKBUDDY_CLOUD = Object.freeze({
  id: "workbuddy_cloud",
  label: "WorkBuddy 账号模型",
  auth_mode: "workbuddy_account",
  requiresApiKey: false,
  requiresPublicConfig: true,
  availability: "requires_activation",
  normalizeError(input) {
    const text = String(input == null ? "" : input).toLowerCase();
    const code = text.match(/\b(capability_disabled|login_required|model_not_granted|quota_rate_limited|gateway_upstream_error|model_not_available|request_invalid_parameter|request_stream_required|gateway_stream_interrupted)\b/);
    if (!code) return null;
    switch (code[1]) {
      case "capability_disabled":
        return {
          code: "workbuddy_llm_disabled",
          message: "WorkBuddy 这个应用的模型能力还没启用 —— 在 WorkBuddy 云服务里启用模型后再试（本轮没有用本地兜底假装回答）",
        };
      case "login_required":
        return {
          code: "workbuddy_login_required",
          message: "WorkBuddy 账号模型需要先登录 WorkBuddy 账号 —— 登录后重试，这是正常的访问要求，不是配置坏了",
        };
      case "model_not_granted":
        return {
          code: "workbuddy_model_not_granted",
          message: "这个模型没有对当前 WorkBuddy 应用开放 —— 换一个可用模型，或在 WorkBuddy 控制台开放它",
        };
      case "quota_rate_limited":
        return {
          code: "workbuddy_rate_limited",
          message: "WorkBuddy 模型调用太频繁了 —— 稍等一会儿再试",
        };
      case "gateway_upstream_error":
      case "model_not_available":
      case "gateway_stream_interrupted":
        return {
          code: "workbuddy_upstream_unavailable",
          message: "WorkBuddy 模型服务暂时不可用 —— 稍后重试；已输出的文字会保留，可重新生成",
        };
      case "request_invalid_parameter":
      case "request_stream_required":
        return {
          code: "workbuddy_request_invalid",
          message: "请求参数不符合 WorkBuddy 模型接口规范 —— 检查请求体后重试，不要靠换模型猜原因",
        };
      default:
        return null;
    }
  },
});

const ADAPTERS = Object.freeze({
  [OPENAI_COMPATIBLE.id]: OPENAI_COMPATIBLE,
  [WORKBUDDY_CLOUD.id]: WORKBUDDY_CLOUD,
});

function normalizeAdapterKind(value) {
  const raw = String(value == null ? "" : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-");
  return ADAPTERS[raw] ? raw : OPENAI_COMPATIBLE.id;
}

function resolveAdapter(value) {
  const kind = normalizeAdapterKind(value);
  return ADAPTERS[kind];
}

/** 没有 publicConfig 时，WorkBuddy 适配器只能显示「待授权」，不能进入聊天链路。 */
function adapterStatus(value, ctx) {
  const adapter = resolveAdapter(value);
  if (adapter.requiresPublicConfig) {
    return ctx && (ctx.workbuddyCloudPublicConfig || ctx.workbuddyCloudSignedIn) ? "ready" : "requires_activation";
  }
  return adapter.availability;
}

function unconfiguredMessage(value) {
  const adapter = resolveAdapter(value);
  if (!adapter.requiresPublicConfig) return "";
  return "WorkBuddy 账号模型还没接入：需要先启用 WorkBuddy 云服务并完成账号授权，拿到应用配置后才能调用（本轮没有用本地兜底假装回答）";
}

/** resolveLlmConfig / listLlmCatalog 共用的三个字段，避免多处手写漂移。 */
function configFields(value, ctx) {
  const adapter = resolveAdapter(value);
  return { adapter_kind: adapter.id, adapter_status: adapterStatus(adapter.id, ctx), auth_mode: adapter.auth_mode };
}

/** key_source 的单一判据：账号型 provider 不把「缺 API key」误报成配置错误。 */
function keySource(value, opts) {
  const o = opts || {};
  if (o.mobileHost) return "mobile_host_does_not_hold_llm_key";
  if (resolveAdapter(value).requiresPublicConfig) return "workbuddy_account_not_configured";
  if (o.envKey) return "env";
  if (o.activeKey) return "active.json";
  return "missing";
}

function testResult(value) {
  return { ok: false, error: unconfiguredMessage(value) || "requires_activation", adapter_kind: resolveAdapter(value).id };
}

function modelsResult(value, providerId) {
  return { ok: false, provider_id: providerId, models: [], source: "adapter", residual: unconfiguredMessage(value) || "requires_activation" };
}

function chatResult(value, cfg, userText, replyToId) {
  const msg = unconfiguredMessage(value) || "requires_activation";
  return {
    kind: "llm_chat", ok: false, command: userText, stdout: "", stderr: msg,
    reply_to: replyToId || "", error: msg, error_code: "workbuddy_cloud_not_configured",
    error_hint: { code: "workbuddy_cloud_not_configured", message: msg },
    provider_id: cfg.provider_id, model: cfg.model, pretend_completion: false, localbrain: false,
  };
}

module.exports = {
  ADAPTER_KINDS: Object.freeze({ openai_compatible: OPENAI_COMPATIBLE.id, workbuddy_cloud: WORKBUDDY_CLOUD.id }),
  OPENAI_COMPATIBLE,
  WORKBUDDY_CLOUD,
  normalizeAdapterKind,
  resolveAdapter,
  adapterStatus,
  unconfiguredMessage,
  configFields,
  keySource,
  testResult,
  modelsResult,
  chatResult,
};
