"use strict";

/**
 * prove_workbuddy_oauth.js — 第 299 轮：WorkBuddy 官方账号授权（浏览器 OAuth）
 * 合同：走 /v2/plugin/auth/* + /v3/config + /v2/chat/completions；
 * 凭证只落 BitBot 自己的 data/llm/workbuddy-auth.json（0600），不出 IPC；
 * 未授权时目录里 WorkBuddy 行 requires_login 且不进模型池；授权后模型进池、可切。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
const ok = (id, msg) => { pass++; console.log(`  ✓ ${id} ${msg}`); };
const bad = (id, msg) => { fail++; console.log(`  ✗ ${id} ${msg}`); };
const check = (cond, id, msg) => (cond ? ok(id, msg) : bad(id, msg));

(async () => {
  const modPath = path.join(REPO, "hosts/shared/llm_workbuddy_cloud.js");
  const modSrc = fs.readFileSync(modPath, "utf8");
  const ipcSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/ipc/llm_gateway.js"), "utf8");
  const mcSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/features/model_center.js"), "utf8");
  const i18nSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/i18n_dict.js"), "utf8");
  const packSrc = fs.readFileSync(path.join(REPO, "scripts/pack-box.sh"), "utf8");

  check(modSrc.includes("/v2/plugin/auth/state") && modSrc.includes("/v2/plugin/auth/token") &&
    modSrc.includes("/v2/plugin/login/account") && modSrc.includes("/v3/config") &&
    modSrc.includes("/v2/chat/completions"), "WO-01 官方 OAuth / 模型配置 / 聊天端点齐全");
  check(!/workbuddy-desktop\.info|\$wbEncrypted/.test(modSrc) && !/\.workbuddy[\\/]models\.json/.test(modSrc),
    "WO-02 不读客户端加密登录文件，也不写客户端 models.json");
  check(/mode:\s*0o600/.test(modSrc) && !/console\.log\([^)]*(access|refresh)/i.test(modSrc),
    "WO-03 OAuth 凭证只落 0600 私有文件，不打日志");
  check(modSrc.includes("module.exports") && packSrc.includes("llm_workbuddy_cloud.js"),
    "WO-04 新模块进入打包清单");

  const wb = require(modPath);
  const fixture = {
    models: [
      { id: "fast-model", name: "快速", maxInputTokens: 128000, maxOutputTokens: 8192, credits: "x0.15", reasoning: { efforts: ["low", "high"], defaultEffort: "low" } },
      { id: "deep-model", name: "深度", maxInputTokens: 200000, credits: 1, reasoning: { onlyReasoning: true, efforts: ["high"], defaultEffort: "high" } },
      { id: "not-listed", name: "不该出现", maxInputTokens: 1000 },
    ],
    agents: [{ name: "cli", models: ["fast-model", "deep-model"] }],
  };
  const parsed = wb.modelIdsOfConfig(fixture);
  check(parsed.length === 2 && parsed[0].id === "fast-model" && parsed[0].effort === "low" && parsed[0].credits === 0.15,
    "WO-05 /v3/config 只取 cli agent 模型并解析默认思考档位与积分倍率");

  const { createHostFfi } = require(path.join(REPO, "hosts/shared/host_ffi.js"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-wb299-"));

  const ffi0 = createHostFfi(REPO, { dataRoot: dir });
  let cat = ffi0.listLlmCatalog();
  let p = cat.providers.find((x) => x.id === "workbuddy-cloud");
  check(Boolean(p) && p.auth_mode === "workbuddy_account" && p.key_configured === false && p.models.length === 0 &&
    p.adapter_status === "requires_activation" && p.requires_public_config === true,
    "WO-06 未授权：WorkBuddy 供应商在场但 requires_login，不编造模型");
  fs.mkdirSync(path.join(dir, "llm"), { recursive: true });
  fs.writeFileSync(path.join(dir, "llm", "active.json"), JSON.stringify({ provider_id: "workbuddy-cloud", model: "fast-model", base_url: "https://copilot.tencent.com/v2" }));
  const unsignedChat = await createHostFfi(REPO, { dataRoot: dir }).executeLlmChat("hello", { botId: "wb299-unsigned", turnId: "wb299-u1" });
  check(unsignedChat.ok === false && unsignedChat.pretend_completion === false && /workbuddy|未配置|账号/i.test(String(unsignedChat.error || "")),
    "WO-07 未授权调用明确失败，不假装完成");

  fs.mkdirSync(path.join(dir, "llm"), { recursive: true });
  fs.writeFileSync(path.join(dir, "llm", "workbuddy-auth.json"), JSON.stringify({
    access: "ACCESS_SECRET_299", refresh: "REFRESH_SECRET_299", expires: Date.now() + 3600 * 1000,
    uid: "user-299", domain: "copilot.tencent.com", account: "测试账号",
    models: [{ id: "fast-model", name: "快速", effort: "low" }, { id: "deep-model", name: "深度", effort: "high" }],
    models_at: Date.now(),
  }), { mode: 0o600 });

  const ffi1 = createHostFfi(REPO, { dataRoot: dir });
  cat = ffi1.listLlmCatalog();
  p = cat.providers.find((x) => x.id === "workbuddy-cloud");
  const rawCat = JSON.stringify(cat);
  check(p && p.key_configured === true && p.adapter_status === "ready" && p.requires_public_config === true &&
    p.models.join(",") === "fast-model,deep-model" && cat.routes.routes.some((r) => r.provider === "workbuddy-cloud" && r.model === "fast-model"),
    "WO-08 已授权：模型进入目录与路由池，可被更换模型选择器读到");
  check(!rawCat.includes("ACCESS_SECRET_299") && !rawCat.includes("REFRESH_SECRET_299"),
    "WO-09 目录回显不泄露 access/refresh token");

  fs.writeFileSync(path.join(dir, "llm", "active.json"), JSON.stringify({ provider_id: "workbuddy-cloud", model: "fast-model", base_url: "https://copilot.tencent.com/v2" }));
  const cfg = ffi1.resolveLlmConfig();
  check(cfg.provider_id === "workbuddy-cloud" && cfg.adapter_kind === "workbuddy_cloud" && cfg.workbuddy_signed_in === true &&
    cfg.key_configured === true && cfg.key_source === "workbuddy_account" && cfg.model === "fast-model",
    "WO-10 授权型 provider 走账号凭证，不误报缺 API key");

  const modelsRes = await ffi1.llmProviderModels("workbuddy-cloud", {});
  check(modelsRes.ok === true && modelsRes.models.length === 2 && modelsRes.source === "cache",
    "WO-11 供应商模型清单可展开（缓存命中，离线不空）");
  const status = wb.status(dir);
  check(status.ok && status.signed_in && status.account === "测试账号" && status.models_count === 2 &&
    !JSON.stringify(status).includes("SECRET"), "WO-12 状态接口只报账号摘要，不含 token");

  check(ipcSrc.includes("workbuddyAuthStart") && ipcSrc.includes("workbuddyAuthPoll") &&
    ipcSrc.includes("workbuddySignOut") && !/workbuddyAuthPoll[\s\S]{0,300}accessToken/.test(ipcSrc),
    "WO-13 IPC 暴露 OAuth 启动/轮询/退出，不回传 token");
  check(mcSrc.includes("mc-wb-login") && mcSrc.includes("mc-wb-logout") &&
    mcSrc.includes("startWorkbuddyLogin") && mcSrc.includes("workbuddyAuthPoll"),
    "WO-14 模型中心供应商页有登录/轮询/退出入口");
  check(mcSrc.includes("window.bitbot.links.open({ url: r.auth_url") && mcSrc.includes("mcWbOpenAuthFail"),
    "WO-17 登录入口通过 preload links.open 打开系统浏览器，失败时退出等待态");
  const zh = (i18nSrc.match(/mcWbLogin:/g) || []).length;
  check(zh === 3 && i18nSrc.includes("mcWbLoginHint") && i18nSrc.includes("mcWbLoginOk") && i18nSrc.includes("mcWbLogout"),
    "WO-15 登录相关文案三语齐全");

  const mode = fs.statSync(path.join(dir, "llm", "workbuddy-auth.json")).mode & 0o777;
  check((mode & 0o077) === 0, "WO-16 凭证文件权限不对同组/其他用户开放（0600）");

  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  console.log(`\nprove_workbuddy_oauth: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
