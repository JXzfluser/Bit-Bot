"use strict";

/**
 * llm_agent_presets.js — 第 253 轮：把 BitBot 的账号池 / 路由出口共享给本机主流 Coding Agent。
 *
 * 本机已装的 Claude Code / Codex CLI / Pi / OpenCode 各有一套模型配置入口；
 * 这里只做「把出口地址、密钥变量、路由别名拼成各引擎可直接照抄的接入片段」这一件事：
 *   - Claude Code：Anthropic 协议，走网关新增的 POST /v1/messages（origin 作为 base）；
 *   - Codex CLI：OpenAI 协议，用 -c model_providers.bitbot.* 临时覆盖，不写用户全局配置；
 *   - Pi：OpenAI 协议，给 ~/.pi/agent/models.json 的 providers.bitbot 片段（合并，不覆盖别家）；
 *   - OpenCode：OpenAI 协议，给 opencode.json 的 provider.bitbot 片段（合并）。
 *
 * 边界：纯函数、不写盘、不读用户配置 / 凭据；key 未传入时只放占位符 <GATEWAY_KEY>，
 * 不假装已有密钥；不把密钥写进 URL 或日志。
 */

const PRESET_ENGINES = Object.freeze(["claude", "codex", "pi", "opencode"]);
const KEY_PLACEHOLDER = "<GATEWAY_KEY>";

function normalizeBaseUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) return "";
  return s.replace(/\/+$/, "");
}

function shellDoubleQuote(s) {
  return '"' + String(s || "").replace(/(["\\$`])/g, "\\$1") + '"';
}

/**
 * @param {Object} opts { baseUrl:"http://127.0.0.1:PORT/v1", model:"default", key?:string }
 */
function buildPresets(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const baseUrl = normalizeBaseUrl(o.baseUrl);
  if (!baseUrl) return { ok: false, error_code: "invalid_base_url", error_message: "baseUrl must start with http:// or https://" };
  const origin = baseUrl.replace(/\/v1$/i, "");
  const model = String(o.model || "default").trim() || "default";
  const key = typeof o.key === "string" ? o.key.trim() : "";
  const keyText = key || KEY_PLACEHOLDER;
  const setup = "export BITBOT_GATEWAY_KEY=" + shellDoubleQuote(keyText);
  /* 第 258 轮：每个 Agent 可以各选各的模型（路由档位 default/cheap/quality 或池 key）。
     没给 models 时全部回落成 model，老调用方行为不变。 */
  const modelsIn = o.models && typeof o.models === "object" ? o.models : {};
  const pick = (id) => {
    const m = String(modelsIn[id] == null ? "" : modelsIn[id]).trim();
    return m || model;
  };
  const modelOf = { claude: pick("claude"), codex: pick("codex"), pi: pick("pi"), opencode: pick("opencode") };

  const claude = {
    id: "claude",
    protocol: "anthropic",
    endpoint: origin + "/v1/messages",
    setup: [
      "export ANTHROPIC_BASE_URL=" + shellDoubleQuote(origin),
      "export ANTHROPIC_AUTH_TOKEN=" + shellDoubleQuote(keyText),
      "export ANTHROPIC_MODEL=" + shellDoubleQuote(modelOf.claude),
      "export ANTHROPIC_SMALL_FAST_MODEL=" + shellDoubleQuote(modelOf.claude),
      "export CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1",
    ].join("\n"),
    command: "claude",
  };
  claude.snippet = claude.setup + "\n" + claude.command;

  const codex = {
    id: "codex",
    protocol: "openai",
    endpoint: baseUrl + "/responses",
    setup: setup,
    command: [
      "codex exec",
      "--skip-git-repo-check",
      "-m " + modelOf.codex,
      "-c model_provider=bitbot",
      "-c 'model_providers.bitbot.name=\"BitBot\"'",
      "-c 'model_providers.bitbot.base_url=\"" + baseUrl + "\"'",
      "-c model_providers.bitbot.env_key=BITBOT_GATEWAY_KEY",
      "-c 'model_providers.bitbot.wire_api=\"responses\"'",
      '"你的任务"',
    ].join(" "),
  };
  codex.snippet = codex.setup + "\n" + codex.command;

  const piConfig = {
    $schema: "https://pi.dev/schemas/models.json",
    providers: {
      bitbot: {
        name: "BitBot",
        baseUrl: baseUrl,
        api: "openai-completions",
        apiKey: "$BITBOT_GATEWAY_KEY",
        models: [{ id: modelOf.pi, name: "BitBot routed model" }],
      },
    },
  };
  const pi = {
    id: "pi",
    protocol: "openai",
    endpoint: baseUrl + "/chat/completions",
    setup: setup,
    configPath: "~/.pi/agent/models.json",
    config: JSON.stringify(piConfig, null, 2),
    command: "pi --provider bitbot --model " + modelOf.pi + ' -p "你好"',
  };
  pi.snippet = pi.setup + "\n\n# 合并到 " + pi.configPath + " 的 providers.bitbot\n" + pi.config + "\n\n" + pi.command;

  const opencodeConfig = {
    $schema: "https://opencode.ai/config.json",
    provider: {
      bitbot: {
        npm: "@ai-sdk/openai-compatible",
        name: "BitBot",
        options: {
          baseURL: baseUrl,
          apiKey: "{env:BITBOT_GATEWAY_KEY}",
        },
        models: {
          [modelOf.opencode]: { name: "BitBot routed model" },
        },
      },
    },
  };
  const opencode = {
    id: "opencode",
    protocol: "openai",
    endpoint: baseUrl + "/chat/completions",
    setup: setup,
    configPath: "opencode.json",
    config: JSON.stringify(opencodeConfig, null, 2),
    command: 'opencode run -m bitbot/' + modelOf.opencode + ' "你好"',
  };
  opencode.snippet = opencode.setup + "\n\n# 合并到项目 opencode.json 的 provider.bitbot\n" + opencode.config + "\n\n" + opencode.command;

  return {
    ok: true,
    model,
    models: modelOf,
    baseUrl,
    key_included: Boolean(key),
    key_placeholder: KEY_PLACEHOLDER,
    presets: [claude, codex, pi, opencode],
  };
}

module.exports = {
  PRESET_ENGINES,
  KEY_PLACEHOLDER,
  normalizeBaseUrl,
  buildPresets,
};