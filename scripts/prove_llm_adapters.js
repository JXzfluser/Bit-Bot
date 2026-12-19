#!/usr/bin/env node
"use strict";

/**
 * prove_llm_adapters.js — provider 接入方式薄注册层（LA-01..LA-12）。
 *
 * 钉住两件事：
 *   1. 新 provider 靠目录/适配器扩展，不再把「接入方式」散落在 resolve/models/test/chat/error；
 *   2. WorkBuddy 账号模型没有 publicConfig 时只能是 requires_activation，绝不硬编码端点、
 *      不伪造 key、不静默本地兜底。用户没启用云服务时，这条门保证代码不假装接通。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const REPO = path.resolve(__dirname, "..");
const adapters = require(path.join(REPO, "hosts/shared/llm_adapters.js"));
const { DEFAULT_LLM_PROVIDERS } = require(path.join(REPO, "hosts/shared/llm_providers.js"));
const { createHostFfi } = require(path.join(REPO, "hosts/shared/host_ffi.js"));

let pass = 0;
let fail = 0;
const ok = (n) => { pass += 1; console.log("ok", n); };
const bad = (n, d) => { fail += 1; console.error("FAIL", n, d || ""); };
const check = (c, n, d) => (c ? ok(n) : bad(n, d));

async function main() {
  const wb = adapters.WORKBUDDY_CLOUD;
  check(adapters.ADAPTER_KINDS.openai_compatible === "openai_compatible" && adapters.ADAPTER_KINDS.workbuddy_cloud === "workbuddy_cloud", "LA-01 两种 adapter_kind 已登记");
  check(wb.requiresPublicConfig === true && wb.requiresApiKey === false && wb.availability === "requires_activation", "LA-02 WorkBuddy 适配器要求 publicConfig，并且默认未激活");
  check(/启用 WorkBuddy 云服务/.test(adapters.unconfiguredMessage("workbuddy_cloud")) && adapters.configFields("workbuddy_cloud").adapter_status === "requires_activation", "LA-03 未授权时如实说 requires_activation，不假装可聊");

  const adaptersSrc = fs.readFileSync(path.join(REPO, "hosts/shared/llm_adapters.js"), "utf8");
  const providersSrc = fs.readFileSync(path.join(REPO, "hosts/shared/llm_providers.js"), "utf8");
  check(!/https?:\/\//.test(adaptersSrc), "LA-04 适配器层不硬编码任何端点（WorkBuddy endpoint 只能来自 publicConfig）");
  check(!/api_key\s*:/.test(providersSrc) && /env_key:/.test(providersSrc), "LA-05 provider 目录只存环境变量名，不落密钥");

  const doubao = DEFAULT_LLM_PROVIDERS.find((p) => p.id === "doubao");
  check(Boolean(doubao) && doubao.base_url === "https://ark.cn-beijing.volces.com/api/v3" && doubao.env_key === "BITBOT_LLM_DOUBAO_API_KEY", "LA-06 豆包走火山方舟 OpenAI 兼容端点，密钥走专用变量");
  check(DEFAULT_LLM_PROVIDERS.every((p) => adapters.normalizeAdapterKind(p.adapter_kind) === "openai_compatible"), "LA-07 现有目录 provider 全部声明 openai_compatible，老行为不变");

  const hint = adapters.resolveAdapter("workbuddy_cloud").normalizeError("login_required");
  check(hint && hint.code === "workbuddy_login_required", "LA-08 WorkBuddy 语义错误码独立分流，不套 HTTP 状态猜原因");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-adapters-"));
  const saved = process.env.BITBOT_LLM_PROVIDER;
  try {
    const ffi = createHostFfi(REPO, { dataRoot: tmp });
    const cfg = ffi.resolveLlmConfig();
    check(cfg.adapter_kind === "openai_compatible" && cfg.adapter_status === "ready", "LA-09 resolveLlmConfig 回显 adapter_kind/adapter_status");
    const cat = ffi.listLlmCatalog();
    check(cat.providers.every((p) => p.adapter_kind === "openai_compatible") && cat.active.adapter_kind === "openai_compatible", "LA-10 catalog 回显 adapter_kind（桌面模型选择器可读）");

    ffi.upsertLlmProvider({ id: "workbuddy", label: "WorkBuddy", base_url: "https://example.invalid", model: "not-used", adapter_kind: "workbuddy_cloud", activate: true });
    process.env.BITBOT_LLM_PROVIDER = "workbuddy";
    const wbCfg = createHostFfi(REPO, { dataRoot: tmp }).resolveLlmConfig();
    check(wbCfg.adapter_kind === "workbuddy_cloud" && wbCfg.key_source === "workbuddy_account_not_configured", "LA-11 账号型 provider 不把缺 key 误报成配置错误");
    const chat = await ffi.executeLlmChat("hello", { botId: "la-wb", turnId: "la-wb-1" });
    check(chat.ok === false && chat.error_code === "workbuddy_cloud_not_configured" && chat.pretend_completion === false, "LA-12 未授权调用明确失败，不返回假装 completion");
  } finally {
    if (saved === undefined) delete process.env.BITBOT_LLM_PROVIDER;
    else process.env.BITBOT_LLM_PROVIDER = saved;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  }
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); })
  .then(() => {
    console.log("prove_llm_adapters pass=" + pass + " fail=" + fail);
    process.exit(fail ? 1 : 0);
  });
