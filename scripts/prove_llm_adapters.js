#!/usr/bin/env node
"use strict";

/**
 * prove_llm_adapters.js — provider 接入方式薄注册层（LA-01..LA-12）+ 账号与额度（LA-13..LA-25）。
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
    check(cat.providers.every((p) => p.adapter_kind === "openai_compatible" || p.adapter_kind === "workbuddy_cloud") && cat.active.adapter_kind === "openai_compatible", "LA-10 catalog 回显 adapter_kind（桌面模型选择器可读；WorkBuddy 账号授权供应商单独声明）");

    ffi.upsertLlmProvider({ id: "workbuddy", label: "WorkBuddy", base_url: "https://example.invalid", model: "not-used", adapter_kind: "workbuddy_cloud", activate: true });
    process.env.BITBOT_LLM_PROVIDER = "workbuddy";
    const wbCfg = createHostFfi(REPO, { dataRoot: tmp }).resolveLlmConfig();
    check(wbCfg.adapter_kind === "workbuddy_cloud" && wbCfg.key_source === "workbuddy_account_not_configured", "LA-11 账号型 provider 不把缺 key 误报成配置错误");
    const chat = await ffi.executeLlmChat("hello", { botId: "la-wb", turnId: "la-wb-1" });
    check(chat.ok === false && chat.error_code === "workbuddy_cloud_not_configured" && chat.pretend_completion === false, "LA-12 未授权调用明确失败，不返回假装 completion");

    /* ---- 账号与额度（第 211 轮）：登录态 + 真实余额查询 ------------------ */
    const llmQuota = require(path.join(REPO, "hosts/shared/llm_quota.js"));
    const dsSpec = llmQuota.specFor("deepseek");
    const msSpec = llmQuota.specFor("moonshot");
    check(Boolean(dsSpec && msSpec) && llmQuota.specFor("qwen") === null && llmQuota.specFor("doubao") === null &&
      llmQuota.specFor("openrouter") === null,
      "LA-13 只有真有余额接口的 DeepSeek / Moonshot 进规格表；其余如实 unsupported，不编额度");

    check(llmQuota.quotaUrl({ id: "deepseek", base_url: "https://api.deepseek.com/v1" }, dsSpec) === "https://api.deepseek.com/user/balance" &&
      llmQuota.quotaUrl({ id: "moonshot", base_url: "https://api.moonshot.cn/v1" }, msSpec) === "https://api.moonshot.cn/v1/users/me/balance",
      "LA-14 余额地址由 provider 自己的 base_url 推出来（尊重用户改过的端点）");

    const dsParsed = dsSpec.parse({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "12.34", granted_balance: "0.00", topped_up_balance: "12.34" }] });
    check(dsParsed && dsParsed.currency === "CNY" && dsParsed.total === 12.34 && dsParsed.topped_up === 12.34 && dsParsed.available === true,
      "LA-15 DeepSeek 余额按 balance_infos 解析（总额/充值/赠金/是否可用）");
    const msParsed = msSpec.parse({ data: { available_balance: 3.5, voucher_balance: 1.5, cash_balance: 2 } });
    check(msParsed && msParsed.total === 3.5 && msParsed.voucher === 1.5 && msParsed.cash === 2,
      "LA-16 Moonshot 余额按 available/voucher/cash 解析");

    const dsProvider = { id: "deepseek", label: "DeepSeek", base_url: "https://api.deepseek.com/v1", env_key: "BITBOT_TEST_QUOTA_DS" };
    let httpCalls = 0;
    const noNet = async () => { httpCalls += 1; return { ok: false, status: 0, error: "should_not_call" }; };
    const signedOut = await llmQuota.queryQuota(dsProvider, "", { http: noNet });
    check(signedOut.signed_in === false && signedOut.quota.status === "signed_out" && httpCalls === 0,
      "LA-17 没密钥（未登录）就不发余额请求，状态如实 signed_out");

    const secretKey = "sk-test-1234567890abcdef";
    let seenHeaders = null;
    const okHttp = async (url, headers) => {
      seenHeaders = headers;
      return { ok: true, status: 200, json: { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "8.00", granted_balance: "0", topped_up_balance: "8.00" }] } };
    };
    const signedIn = await llmQuota.queryQuota(dsProvider, secretKey, { http: okHttp });
    const dumped = JSON.stringify(signedIn);
    check(signedIn.signed_in === true && signedIn.quota.status === "ok" && signedIn.quota.total === 8 &&
      seenHeaders && seenHeaders.Authorization === "Bearer " + secretKey,
      "LA-18 有密钥才查余额，Bearer 只进请求头");
    check(signedIn.account_hint === "…cdef" && !dumped.includes(secretKey), "LA-19 返回里只有密钥尾 4 位，完整密钥不外泄");

    const denied = await llmQuota.queryQuota(dsProvider, secretKey, { http: async () => ({ ok: false, status: 401 }) });
    const garbage = await llmQuota.queryQuota(dsProvider, secretKey, { http: async () => ({ ok: true, status: 200, json: { nope: true } }) });
    check(denied.quota.status === "error" && denied.quota.error === "http_401" && garbage.quota.status === "error" && garbage.quota.error === "unexpected_payload",
      "LA-20 401 / 返回形状不认识 ⇒ 如实报 error，不当成 0 余额");

    const wbProvider = { id: "workbuddy", label: "WorkBuddy", base_url: "https://example.invalid", adapter_kind: "workbuddy_cloud", env_key: "BITBOT_TEST_QUOTA_WB" };
    process.env.BITBOT_TEST_QUOTA_WB = "whatever";
    const wbQuota = await llmQuota.queryQuota(wbProvider, "whatever", { http: noNet });
    delete process.env.BITBOT_TEST_QUOTA_WB;
    check(wbQuota.signed_in === false && wbQuota.quota.status === "requires_login" && httpCalls === 0,
      "LA-21 账号登录型供应商没有授权就是 requires_login，不拿任意字符串冒充登录");

    const qwenProvider = { id: "qwen", label: "通义千问", base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1", env_key: "BITBOT_TEST_QUOTA_QWEN" };
    const qwenQuota = await llmQuota.queryQuota(qwenProvider, "sk-qwen-demo", { http: noNet });
    check(qwenQuota.signed_in === true && qwenQuota.quota.status === "unsupported" && httpCalls === 0,
      "LA-22 没有余额接口的供应商：显示已登录但不查、不给数字");

    process.env.BITBOT_TEST_QUOTA_DS = secretKey;
    try {
      const listed = await llmQuota.listQuota(
        [dsProvider, { id: "magpie", label: "Magpie", gateway: true }],
        {},
        { http: okHttp },
      );
      check(listed.items.length === 1 && listed.items[0].provider_id === "deepseek" && listed.items[0].quota.status === "ok",
        "LA-23 listQuota 按供应商目录出账号条目，本机网关不算供应商账号");
    } finally {
      delete process.env.BITBOT_TEST_QUOTA_DS;
    }

    /* 目录列表回显的字段名是 key_env（不是 env_key）：认不出就会拿全局
       BITBOT_LLM_API_KEY 假装登录了所有家。 */
    process.env.BITBOT_LLM_API_KEY = "sk-global-must-not-leak";
    const catalogShaped = { id: "doubao", label: "豆包", key_env: "BITBOT_TEST_QUOTA_NOPE", adapter_kind: "openai_compatible" };
    const shapedKey = llmQuota.keyForProvider(catalogShaped, { provider_id: "deepseek", api_key: "sk-other" });
    delete process.env.BITBOT_LLM_API_KEY;
    check(shapedKey === "", "LA-24 目录形状（key_env）按各自变量解析，没配就是未登录，不借全局 key");

    /* 第 293 轮：OpenRouter 彻底移出模型中心（目录 / 额度规格都不再出现）。 */
    const providersSrc293 = fs.readFileSync(path.join(REPO, "hosts/shared/llm_providers.js"), "utf8");
    const quotaSrc293 = fs.readFileSync(path.join(REPO, "hosts/shared/llm_quota.js"), "utf8");
    check(!DEFAULT_LLM_PROVIDERS.some((p) => p.id === "openrouter") && /RETIRED_LLM_PROVIDER_IDS/.test(providersSrc293) && !/\bopenrouter\s*:/.test(quotaSrc293),
      "LA-25 OpenRouter 已从供应商目录与额度规格移除");

    /* 老用户 providers.json / accounts.json 里残留的 OpenRouter 在读取时过滤，不迁移用户文件。 */
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-retired-"));
    fs.mkdirSync(path.join(legacyDir, "llm"), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, "llm", "providers.json"), JSON.stringify({
      version: 1,
      default_provider: "deepseek",
      providers: [
        { id: "deepseek", label: "DeepSeek", base_url: "https://api.deepseek.com/v1", model: "deepseek-chat", env_key: "BITBOT_TEST_LEGACY_DS" },
        { id: "openrouter", label: "OpenRouter", base_url: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", env_key: "BITBOT_TEST_LEGACY_OR" },
      ],
    }));
    const legacyFfi = createHostFfi(REPO, { dataRoot: legacyDir });
    const legacyCat = legacyFfi.listLlmCatalog();
    const llmAccounts = require(path.join(REPO, "hosts/shared/llm_accounts.js"));
    fs.writeFileSync(path.join(legacyDir, "llm", "accounts.json"), JSON.stringify({
      version: 1,
      accounts: {
        deepseek: { id: "deepseek", provider_id: "deepseek", label: "DeepSeek" },
        openrouter: { id: "openrouter", provider_id: "openrouter", label: "OpenRouter" },
      },
    }));
    const legacyAccts = llmAccounts.loadAccounts(legacyDir);
    check(!legacyCat.providers.some((p) => p.id === "openrouter") && legacyCat.providers.some((p) => p.id === "deepseek") &&
      !Object.prototype.hasOwnProperty.call(legacyAccts.accounts, "openrouter") && Boolean(legacyAccts.accounts.deepseek),
      "LA-26 老用户 providers.json / accounts.json 残留 OpenRouter 读取时被过滤（文件不删除）");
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
