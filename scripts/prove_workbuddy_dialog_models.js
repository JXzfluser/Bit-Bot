#!/usr/bin/env node
"use strict";

/**
 * prove_workbuddy_dialog_models.js — 第 298 轮：纠正 WorkBuddy 方向。
 *
 * 用户原话：「模型中心 我是要用 workbuddy 内置的模型，而不是我这边的模型加到 workbuddy 去哦。」
 *
 * 合同：
 *   WG-01 只读 WorkBuddy 内置模型：从本机 WorkBuddy 缓存读取自带模型表，过滤 BitBot 自定义条目，
 *         不返回 picked_up / token / 密文；缺文件 / 坏文件安全降级。
 *   WG-02 目录隔离：listLlmCatalog 不再合成 workbuddy-gateway 虚拟 provider；BitBot 不把模型
 *         写进 WorkBuddy；providers.json 不落虚拟行 / 明文网关 key。
 *   WG-03 IPC 边界：只保留只读 workbuddyAccount；workbuddyStatus / Link / Unlink 已删除；
 *         调用删除的动作不会改动 models.json。
 *   WG-04 反向下线：llm_workbuddy_models.js / llm_workbuddy_gateway.js 不再存在；模型中心
 *         无接入 / 取消接入 / 虚拟 provider 代码；三语只读文案与版本串就位。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { createHostFfi } = require(path.resolve(__dirname, "../hosts/shared/host_ffi"));
const wbAccount = require(path.resolve(__dirname, "../hosts/shared/llm_workbuddy_account"));
const ipcGw = require(path.resolve(__dirname, "../hosts/desktop/ipc/llm_gateway"));

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 360) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };
const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

function makeWbDir(models) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wb298-"));
  fs.mkdirSync(path.join(dir, "cache"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cache", "acc-product-config-v3-fixture.json"), JSON.stringify({
    models: Array.isArray(models) ? models : [
      { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", credits: "1x", maxInputTokens: 1000000, supportsToolCall: true },
      { id: "glm-5.4", name: "GLM-5.4", credits: "0.5x", maxInputTokens: 200000, supportsReasoning: true },
      { id: "custom-local:default", name: "BitBot · 默认路由", vendor: "bitbot", credits: "1x" },
    ],
  }));
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify([
    { id: "default", name: "BitBot · 默认路由", vendor: "bitbot", apiKey: "bbgw_should_not_leak", url: "http://127.0.0.1:60770/v1/chat/completions" },
  ]));
  return dir;
}

async function main() {
  /* ── WG-01 只读内置模型 ─────────────────────────────────── */
  const wbDir = makeWbDir();
  const models = wbAccount.readModels(wbDir).models;
  check(models.length === 2, "WG-01 只读取 WorkBuddy 内置模型（过滤 BitBot 自定义条目）", JSON.stringify(models));
  check(models[0].id === "deepseek-v4-pro" && models[0].name === "DeepSeek-V4-Pro" && models[0].credits === "1x", "WG-01 保留内置模型名称与积分倍率", JSON.stringify(models[0]));
  check(models[1].id === "glm-5.4" && models[1].supports_reasoning === true && models[1].context_tokens === 200000, "WG-01 保留上下文与能力位", JSON.stringify(models[1]));
  check(!models.some((m) => /bitbot/i.test(String(m.id || m.name || ""))), "WG-01 内置模型清单不含 BitBot 写入的条目");

  fs.mkdirSync(path.join(wbDir, "auth"), { recursive: true });
  fs.writeFileSync(path.join(wbDir, "auth", "workbuddy-desktop.info"), JSON.stringify({
    account: { uid: "user-1234", nickname: { $wbEncrypted: "cipher" } },
    auth: { accessToken: "super-secret-token", expiresAt: Date.now() + 3600000 },
  }));
  const status = wbAccount.readStatus({ env: { WORKBUDDY_CONFIG_DIR: wbDir } });
  check(status.ok === true && status.logged_in === true && status.models.length === 2, "WG-01 readStatus 返回登录态与内置模型清单", JSON.stringify({ ok: status.ok, login: status.logged_in, n: status.models.length }));
  check(!Object.prototype.hasOwnProperty.call(status, "picked_up") && !Object.prototype.hasOwnProperty.call(status, "picked_count"), "WG-01 不再返回 picked_up / picked_count（无反向接入语义）");
  check(!JSON.stringify(status).includes("super-secret-token") && !JSON.stringify(status).includes("cipher"), "WG-01 回包不泄露 token / 密文");
  check(status.quota && status.quota.status === "local_only" && status.quota.balance === null, "WG-01 余额诚实保持 local_only，不伪造");
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb298-empty-"));
  check(wbAccount.readModels(emptyDir).models.length === 0, "WG-01 无缓存时返回空清单（不抛错）");

  /* ── WG-02 目录隔离：不出现 workbuddy-gateway ──────────── */
  const wbDir2 = makeWbDir();
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb298-data-"));
  const prevEnv = process.env.WORKBUDDY_CONFIG_DIR;
  const prevProvider = process.env.BITBOT_LLM_PROVIDER;
  process.env.WORKBUDDY_CONFIG_DIR = wbDir2;
  delete process.env.BITBOT_LLM_PROVIDER;
  try {
    const ffi = createHostFfi(ROOT, { dataRoot });
    const cat = ffi.listLlmCatalog();
    check(cat && cat.ok === true && Array.isArray(cat.providers), "WG-02 listLlmCatalog 正常返回");
    check(!cat.providers.some((p) => String(p.id || "").toLowerCase() === "workbuddy-gateway"), "WG-02 目录不再合成 workbuddy-gateway 虚拟 provider");
    check(!cat.providers.some((p) => p && p.workbuddy_gateway), "WG-02 目录行没有 workbuddy_gateway 标记");
    check(!JSON.stringify(cat).includes("bbgw_should_not_leak"), "WG-02 目录不泄露 WorkBuddy models.json 里的网关 key");
    const flat = cat.providers.flatMap((p) => Array.isArray(p.models) ? p.models : []).map(String);
    check(!flat.some((m) => m === "default" || m === "cheap" || m === "quality" || /bitbot/i.test(m)), "WG-02 目录不把 BitBot 模型改名为「WorkBuddy 可用模型」", JSON.stringify(flat));
    const cfg = ffi.resolveLlmConfig();
    check(String((cfg && cfg.provider_id) || "").toLowerCase() !== "workbuddy-gateway", "WG-02 resolveLlmConfig 不会解析到虚拟 WorkBuddy provider");
    ffi.upsertLlmProvider({ id: "custom-298", label: "Custom 298", base_url: "http://127.0.0.1:9/v1", model: "m" });
    const stored = JSON.parse(fs.readFileSync(path.join(dataRoot, "llm", "providers.json"), "utf8"));
    check(!stored.providers.some((p) => String(p.id || "").toLowerCase() === "workbuddy-gateway" || p.workbuddy_gateway), "WG-02 providers.json 不落 workbuddy-gateway");
    check(!JSON.stringify(stored).includes("bbgw_should_not_leak"), "WG-02 providers.json 不含 models.json 的网关 key");
  } finally {
    if (prevEnv === undefined) delete process.env.WORKBUDDY_CONFIG_DIR; else process.env.WORKBUDDY_CONFIG_DIR = prevEnv;
    if (prevProvider === undefined) delete process.env.BITBOT_LLM_PROVIDER; else process.env.BITBOT_LLM_PROVIDER = prevProvider;
  }

  /* ── WG-03 IPC 边界：只读，删除写入动作 ───────────────── */
  const wbDir3 = makeWbDir();
  const beforeModels = fs.readFileSync(path.join(wbDir3, "models.json"), "utf8");
  const handlers = {};
  const ctx = {
    dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "wb298-ipc-")),
    env: Object.assign({}, process.env, { WORKBUDDY_CONFIG_DIR: wbDir3 }),
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    ffi: { listLlmCatalog: () => ({ ok: true, providers: [], active: {} }), resolveLlmConfig: () => ({}) },
  };
  ipcGw.register(ctx);
  const h = handlers["bitbot:llm:gateway"];
  check(typeof h === "function", "WG-03 register 挂上 bitbot:llm:gateway");
  const acc = await h(null, { action: { op: "workbuddyAccount" } });
  check(acc && acc.ok === true && acc.models.length === 2 && acc.models[0].id === "deepseek-v4-pro", "WG-03 workbuddyAccount 返回 WorkBuddy 内置模型", JSON.stringify(acc && { ok: acc.ok, n: acc.models && acc.models.length }));
  check(acc && !Object.prototype.hasOwnProperty.call(acc, "picked_up"), "WG-03 workbuddyAccount 不带 picked_up 字段");
  for (const op of ["workbuddyStatus", "workbuddyLink", "workbuddyUnlink"]) {
    const r = await h(null, { action: { op } });
    check(r && r.ok === false && (r.error_code === "unknown_action" || r.error === "unknown_action"), `WG-03 ${op} 已删除（unknown_action）`, JSON.stringify(r));
  }
  check(fs.readFileSync(path.join(wbDir3, "models.json"), "utf8") === beforeModels, "WG-03 调用删除动作后 WorkBuddy models.json 一字节未改");

  /* ── WG-04 反向下线与 UI 契约 ──────────────────────────── */
  check(!exists("hosts/shared/llm_workbuddy_models.js"), "WG-04 llm_workbuddy_models.js（写 WorkBuddy）已删除");
  check(!exists("hosts/shared/llm_workbuddy_gateway.js"), "WG-04 llm_workbuddy_gateway.js（反向虚拟 provider）已删除");
  const pack = read("scripts/pack-box.sh");
  check(!pack.includes("llm_workbuddy_models.js") && !pack.includes("llm_workbuddy_gateway.js"), "WG-04 打包清单不再包含已删除模块");
  const catalogSrc = read("hosts/shared/llm_catalog_store.js");
  check(!catalogSrc.includes("llm_workbuddy_gateway") && !catalogSrc.includes("mergeIntoCatalog"), "WG-04 目录存储不再合并虚拟 WorkBuddy provider");
  const hostSrc = read("hosts/shared/host_ffi.js");
  check(!hostSrc.includes("llmWorkbuddyGateway") && !hostSrc.includes("workbuddy_gateway"), "WG-04 host_ffi 清除 WorkBuddy 虚拟层残留");
  const gwSrc = read("hosts/shared/llm_gateway.js");
  check(!gwSrc.includes("workbuddy_gateway") && !gwSrc.includes("workbuddy-gateway"), "WG-04 llm_gateway 清除 workbuddy-gateway 过滤残留");
  const quotaSrc = read("hosts/shared/llm_quota.js");
  check(!quotaSrc.includes("workbuddy_gateway"), "WG-04 llm_quota 清除 workbuddy_gateway 残留");

  const mc = read("hosts/desktop/features/model_center.js");
  check(!mc.includes("WB_GATEWAY_ID") && !mc.includes("workbuddy-gateway") && !mc.includes("mcWbGatewayLabel"), "WG-04 模型中心删除 WorkBuddy 虚拟 provider / 顶部分组逻辑");
  check(!mc.includes("workbuddyLink") && !mc.includes("workbuddyUnlink") && !mc.includes("workbuddyStatus") && !mc.includes("wbCall"), "WG-04 模型中心删除接入 / 取消接入 / picked 状态代码");
  check(mc.includes("workbuddyAccount") && mc.includes("mcWbBuiltinMeta") && mc.includes("mcWbViewBuiltin") && mc.includes("mc-wb-model-list"), "WG-04 模型中心改为只读展示内置模型（数量 + 展开全部）");
  check(mc.includes("switchTab(\"usage\")"), "WG-04 WorkBuddy 行可跳到用量页查看内置模型清单");

  const css = read("hosts/desktop/features/model_center.css");
  for (const sel of [".mc-agent-wb-note", ".mc-agent-wb-meta", ".mc-wb-model-list", ".mc-wb-model-row", ".mc-wb-models-head"]) {
    check(css.includes("#model-modal " + sel), `WG-04 样式 ${sel} 以 #model-modal 作用域就位`);
  }

  const dictSrc = read("hosts/desktop/i18n_dict.js");
  const KEYS = ["mcWbBuiltinMeta", "mcWbViewBuiltin", "mcWbReadOnlyNote", "mcWbUsageTitle", "mcWbUsageSub", "mcWbModelsN", "mcWbShowAll", "mcWbLocalOnly"];
  for (const k of KEYS) {
    const n = (dictSrc.match(new RegExp("\\b" + k + ":", "g")) || []).length;
    check(n >= 3, `WG-04 三语词典键 ${k} 就位（${n}/3）`);
  }
  const vm = require("vm");
  const sandbox = { window: {} };
  vm.runInNewContext(dictSrc, sandbox);
  const dict = sandbox.window.__bitbotI18nDict || null;
  if (dict && dict.en) {
    const leaked = KEYS.filter((k) => typeof dict.en[k] === "string" && /[\u4e00-\u9fff]/.test(dict.en[k]));
    check(leaked.length === 0, "WG-04 英文 WorkBuddy 内置模型文案不含中文", leaked.join(","));
  } else {
    bad("WG-04 无法解析 i18n 词典（en）");
  }
  const index = read("hosts/desktop/index.html");
  check(index.includes("features/index.js?v=20261222a"), "WG-04 index.html 入口版本串已 bump 到 20261222a");
  check(index.includes("model_center.css?v=20261222a"), "WG-04 index.html 模型中心样式版本串已 bump 到 20261222a");

  console.log(`\nprove_workbuddy_dialog_models: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("prove_workbuddy_dialog_models crashed:", e && e.stack || e); process.exit(1); });
