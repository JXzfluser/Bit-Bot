"use strict";

/**
 * model_bridge.js — 外援 Bot 的「跟随项目模型」桥（Phase 1 切片 D）。
 *
 * 用途：模型来源为 project（或 model）时，让本机 Claude Code / Codex / Pi / OpenCode
 * 走 BitBot 已配置好的 127.0.0.1 标准协议网关，而不是各自的本机登录态：
 *   - Claude Code：Anthropic 协议 /v1/messages，临时 settings + 隔离配置目录；
 *   - Codex：OpenAI Responses 协议 /v1/responses，用 -c 临时覆盖 provider；
 *   - Pi：OpenAI Chat 协议 /v1/chat/completions，隔离 PI_CODING_AGENT_DIR + models.json；
 *   - OpenCode：OpenAI Chat 协议，隔离 OPENCODE_CONFIG + XDG 目录 + provider.bitbot 配置。
 * 密钥是进程内临时 key（不落盘、不出 IPC），run 结束立即吊销；不读用户 token。
 *
 * 真正起 HTTP 服务与上游调用仍由 llm_gateway 负责：桌面主进程在
 * ipc/llm_gateway.register 里登记共享实例，本模块只负责组装每次执行的环境。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const llmGateway = require("../llm_gateway");
const llmAgentRoutes = require("../llm_agent_routes");

const CLAUDE_ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT",
];
const ISOLATED_CONFIG_ENGINES = new Set(["claude", "pi", "opencode"]);

function gatewayModelSpec(model) {
  const raw = String(model || "").trim() || "default";
  const i = raw.indexOf("::");
  if (i > 0 && i < raw.length - 2) return raw.slice(0, i) + "/" + raw.slice(i + 2);
  return raw;
}

function buildPiModelsJson(model) {
  return {
    providers: {
      bitbot: {
        name: "BitBot",
        baseUrl: "",
        api: "openai-completions",
        apiKey: "$BITBOT_GATEWAY_KEY",
        models: [{ id: model, name: model, input: ["text"], contextWindow: 128000, maxTokens: 8192 }],
      },
    },
  };
}

function buildOpencodeConfig(baseUrl, model) {
  return {
    $schema: "https://opencode.ai/config.json",
    provider: {
      bitbot: {
        npm: "@ai-sdk/openai-compatible",
        name: "BitBot",
        options: { baseURL: baseUrl, apiKey: "{env:BITBOT_GATEWAY_KEY}" },
        models: { [model]: { name: "BitBot routed model" } },
      },
    },
  };
}

function buildEnvConfig({ engine, origin, baseUrl, key, model, settingsFile, configDir, configFile }) {
  const env = {};
  const extraArgs = [];
  if (engine === "claude") {
    env.ANTHROPIC_BASE_URL = origin;
    env.ANTHROPIC_AUTH_TOKEN = key;
    env.ANTHROPIC_MODEL = model;
    env.ANTHROPIC_SMALL_FAST_MODEL = model;
    env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT = "1";
    if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
    if (settingsFile) extraArgs.push("--settings", settingsFile);
  } else if (engine === "codex") {
    env.BITBOT_GATEWAY_KEY = key;
    extraArgs.push(
      "-m", model,
      "-c", "model_provider=bitbot",
      "-c", 'model_providers.bitbot.name="BitBot"',
      "-c", 'model_providers.bitbot.base_url="' + baseUrl + '"',
      "-c", "model_providers.bitbot.env_key=BITBOT_GATEWAY_KEY",
      "-c", 'model_providers.bitbot.wire_api="responses"',
    );
  } else if (engine === "pi") {
    env.BITBOT_GATEWAY_KEY = key;
    if (configDir) env.PI_CODING_AGENT_DIR = configDir;
    env.PI_OFFLINE = "1";
    env.PI_TELEMETRY = "0";
    env.PI_SKIP_VERSION_CHECK = "1";
    extraArgs.push("--provider", "bitbot", "--model", model);
  } else if (engine === "opencode") {
    env.BITBOT_GATEWAY_KEY = key;
    const cfgFile = configFile || (configDir ? path.join(configDir, "opencode.json") : "");
    if (cfgFile) env.OPENCODE_CONFIG = cfgFile;
    if (configDir) {
      env.XDG_CONFIG_HOME = path.join(configDir, "config");
      env.XDG_DATA_HOME = path.join(configDir, "data");
      env.XDG_CACHE_HOME = path.join(configDir, "cache");
      env.XDG_STATE_HOME = path.join(configDir, "state");
    }
    env.OPENCODE_DISABLE_AUTOUPDATE = "1";
    env.OPENCODE_DISABLE_MODELS_FETCH = "1";
    extraArgs.push("-m", "bitbot/" + model);
  } else {
    return { ok: false, error: "engine_unsupported", message: "该引擎暂不支持跟随项目模型" };
  }
  return { ok: true, env, extraArgs };
}

function makeBaseEnv(current) {
  const env = Object.assign({}, current || process.env);
  // 项目模型模式不应被用户自己的 Anthropic 凭据抢走优先级。
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_DEFAULT_HAIKU_MODEL;
  delete env.ANTHROPIC_DEFAULT_SONNET_MODEL;
  delete env.ANTHROPIC_DEFAULT_OPUS_MODEL;
  return env;
}

async function prepare(input) {
  const i = input || {};
  const spec = i.spec || {};
  const engine = String(spec.engine || i.engine || "").trim().toLowerCase();
  const source = String(spec.modelSource || i.modelSource || "project").trim();
  if (source !== "project" && source !== "model") {
    return { ok: true, active: false, engine, extraArgs: [], cleanup() {} };
  }
  const gw = i.gateway || llmGateway.getSharedGateway();
  if (!gw || typeof gw.start !== "function") {
    return {
      ok: false,
      error: "gateway_unavailable",
      message: "跟随项目模型需要本机模型网关；请先在模型中心启动网关，或把模型来源改为「Agent 本机配置」。",
    };
  }
  let st = gw.status();
  if (!st || !st.running) {
    try {
      st = await gw.start({ port: (st && st.port) || 0 });
    } catch (err) {
      return { ok: false, error: "gateway_start_failed", message: "本机模型网关启动失败：" + String((err && err.message) || err) };
    }
  }
  const baseUrl = String((st && st.url) || "").replace(/\/+$/, "");
  if (!baseUrl) return { ok: false, error: "gateway_unavailable", message: "本机模型网关没有返回可用地址" };
  const origin = baseUrl.replace(/\/v1$/i, "");
  const dataRoot = String(i.dataRoot || (gw && gw.dataRoot) || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  const routeModel = source === "model" && String(spec.model || "").trim()
    ? String(spec.model).trim()
    : llmAgentRoutes.modelFor(llmAgentRoutes.loadRoutes(dataRoot), engine);
  const model = gatewayModelSpec(routeModel);
  const keyObj = llmGateway.issueEphemeralKey({ label: "local-agent-" + engine, rate_limit_per_min: 600 });
  let tmpDir = "";
  let settingsFile = "";
  let opencodeConfigFile = "";
  try {
    if (ISOLATED_CONFIG_ENGINES.has(engine)) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-agent-"));
      try { fs.chmodSync(tmpDir, 0o700); } catch (_) {}
    }
    if (engine === "claude") {
      settingsFile = path.join(tmpDir, "settings.json");
      const cfgEnv = {};
      for (const k of CLAUDE_ENV_KEYS) cfgEnv[k] = k === "ANTHROPIC_BASE_URL" ? origin : k === "ANTHROPIC_AUTH_TOKEN" ? keyObj.key : k === "ANTHROPIC_MODEL" || k === "ANTHROPIC_SMALL_FAST_MODEL" ? model : "1";
      fs.writeFileSync(settingsFile, JSON.stringify({ env: cfgEnv }, null, 2), { mode: 0o600 });
    } else if (engine === "pi") {
      const models = buildPiModelsJson(model);
      models.providers.bitbot.baseUrl = baseUrl;
      fs.writeFileSync(path.join(tmpDir, "models.json"), JSON.stringify(models, null, 2), { mode: 0o600 });
      fs.writeFileSync(path.join(tmpDir, "settings.json"), JSON.stringify({ quietStartup: true, defaultProjectTrust: "never" }, null, 2), { mode: 0o600 });
    } else if (engine === "opencode") {
      opencodeConfigFile = path.join(tmpDir, "opencode.json");
      fs.writeFileSync(opencodeConfigFile, JSON.stringify(buildOpencodeConfig(baseUrl, model), null, 2), { mode: 0o600 });
    }
    const built = buildEnvConfig({ engine, origin, baseUrl, key: keyObj.key, model, settingsFile, configDir: tmpDir, configFile: opencodeConfigFile });
    if (!built.ok) {
      llmGateway.revokeEphemeralKey(keyObj.id);
      if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {} }
      return built;
    }
    const env = Object.assign(makeBaseEnv(i.env), built.env);
    let cleaned = false;
    return {
      ok: true,
      active: true,
      engine,
      source,
      model,
      baseUrl,
      key_id: keyObj.id,
      key_tail: keyObj.tail,
      env,
      extraArgs: built.extraArgs,
      cleanup() {
        if (cleaned) return;
        cleaned = true;
        try { llmGateway.revokeEphemeralKey(keyObj.id); } catch (_) {}
        if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {} }
      },
    };
  } catch (err) {
    try { llmGateway.revokeEphemeralKey(keyObj.id); } catch (_) {}
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {} }
    return { ok: false, error: "model_bridge_failed", message: "准备项目模型环境失败：" + String((err && err.message) || err) };
  }
}

module.exports = { prepare, buildEnvConfig, gatewayModelSpec, buildPiModelsJson, buildOpencodeConfig };
