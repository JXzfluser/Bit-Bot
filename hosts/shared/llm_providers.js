"use strict";

/**
 * llm_providers.js — 内置大模型 provider 目录（第 160 轮从 host_ffi.js 外移）。
 *
 * 为什么外移：`host_ffi.js` 是 2.9 万行的巨型文件，AH-05 只许下降；
 * 内置目录是纯数据，独立成模块后新增 provider / 思考参数不再顶高基线。
 *
 * 每行字段：
 *   id / label / base_url / model / models / env_key / env_base / env_model
 *   adapter_kind            —— 接入方式（见 llm_adapters.js）；缺省 openai_compatible
 *   temperature? / max_tokens?  —— 可选采样默认值（见 resolveLlmConfig）
 *   thinking?                   —— 可选「思考/推理」声明（见 llm_thinking.js）：
 *     { enabled: false, mode: "enable_thinking" | "reasoning_effort" | "reasoning" | "thinking" }
 *     默认 enabled:false ⇒ 老用户 payload 一个字节不变；打开后按 mode 追加对应请求字段。
 *
 * 不在这里放任何 API key。WorkBuddy 账号模型也不在这一行目录里：它需要
 * 云服务启用后的 publicConfig，没授权前把它列成可选 provider 就是假接通。
 */

/** Default CN product brain: DeepSeek OpenAI-compatible API (env-key). */
const DEFAULT_LLM_PROVIDERS = [
  {
    id: "deepseek",
    label: "DeepSeek",
    base_url: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    env_key: "BITBOT_LLM_API_KEY",
    env_base: "BITBOT_LLM_BASE_URL",
    env_model: "BITBOT_LLM_MODEL",
    adapter_kind: "openai_compatible",
    thinking: { enabled: false, mode: "thinking" },
  },
  {
    id: "qwen",
    label: "通义千问",
    base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    models: ["qwen-plus", "qwen-max", "qwen-turbo"],
    env_key: "BITBOT_LLM_QWEN_API_KEY",
    env_base: "BITBOT_LLM_QWEN_BASE_URL",
    env_model: "BITBOT_LLM_QWEN_MODEL",
    adapter_kind: "openai_compatible",
    thinking: { enabled: false, mode: "enable_thinking" },
  },
  {
    id: "doubao",
    label: "豆包 / 火山方舟",
    /* 火山方舟 OpenAI 兼容端点；Model ID 以控制台实际开通的为准。 */
    base_url: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-seed-2-2-turbo-261215",
    models: ["doubao-seed-2-2-turbo-261215"],
    env_key: "BITBOT_LLM_DOUBAO_API_KEY",
    env_base: "BITBOT_LLM_DOUBAO_BASE_URL",
    env_model: "BITBOT_LLM_DOUBAO_MODEL",
    adapter_kind: "openai_compatible",
    thinking: { enabled: false, mode: "thinking" },
  },
  {
    id: "moonshot",
    label: "Kimi / Moonshot",
    base_url: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
    models: ["moonshot-v1-8k", "moonshot-v1-32k", "moonshot-v1-128k"],
    env_key: "BITBOT_LLM_MOONSHOT_API_KEY",
    env_base: "BITBOT_LLM_MOONSHOT_BASE_URL",
    env_model: "BITBOT_LLM_MOONSHOT_MODEL",
    adapter_kind: "openai_compatible",
    thinking: { enabled: false, mode: "enable_thinking" },
  },
  {
    id: "minimax",
    label: "MiniMax",
    /* 国内端（api.minimaxi.chat 是国际端，密钥不通用）。 */
    base_url: "https://api.minimax.chat/v1",
    model: "MiniMax-M3.1-Flash",
    models: ["MiniMax-M3.1-Flash"],
    env_key: "BITBOT_LLM_MINIMAX_API_KEY",
    env_base: "BITBOT_LLM_MINIMAX_BASE_URL",
    env_model: "BITBOT_LLM_MINIMAX_MODEL",
    adapter_kind: "openai_compatible",
    thinking: { enabled: false, mode: "enable_thinking" },
  },
  {
    /* Agnes AI：OpenAI 兼容端点（/v1/chat/completions），文本模型
       agnes-3.0-flash（512K 上下文，便宜，面向 agent 工具调用）与
       agnes-3.0-pro（1M 上下文）。agnes-2.5-flash 已于 2026-11-30 下线，
       别拿它当默认。 */
    id: "agnes",
    label: "Agnes AI",
    base_url: "https://apihub.agnes-ai.com/v1",
    model: "agnes-3.0-flash",
    models: ["agnes-3.0-flash", "agnes-3.0-pro"],
    env_key: "BITBOT_LLM_AGNES_API_KEY",
    env_base: "BITBOT_LLM_AGNES_BASE_URL",
    env_model: "BITBOT_LLM_AGNES_MODEL",
    adapter_kind: "openai_compatible",
    thinking: { enabled: false, mode: "enable_thinking" },
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    base_url: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o-mini",
    models: ["openai/gpt-4o-mini", "anthropic/claude-3.5-sonnet", "google/gemini-2.0-flash-001"],
    env_key: "BITBOT_LLM_OPENROUTER_API_KEY",
    env_base: "BITBOT_LLM_OPENROUTER_BASE_URL",
    env_model: "BITBOT_LLM_OPENROUTER_MODEL",
    adapter_kind: "openai_compatible",
    thinking: { enabled: false, mode: "reasoning" },
  },
  {
    /* Magpie 本机网关：Bit Bot 只做 OpenAI 兼容客户端。供应商登录、密钥、
       协议转换和模型路由都在 Magpie 侧；这里不放任何厂商密钥，也不假装
       WorkBuddy 已经接通。模型清单以 /v1/models 实时返回为准。 */
    id: "magpie",
    label: "Magpie 网关",
    base_url: "http://127.0.0.1:3425/v1",
    model: "",
    models: [],
    env_key: "BITBOT_LLM_MAGPIE_API_KEY",
    env_base: "BITBOT_LLM_MAGPIE_BASE_URL",
    env_model: "BITBOT_LLM_MAGPIE_MODEL",
    adapter_kind: "openai_compatible",
    gateway: true,
    thinking: { enabled: false, mode: "thinking" },
  },
];

module.exports = { DEFAULT_LLM_PROVIDERS };
