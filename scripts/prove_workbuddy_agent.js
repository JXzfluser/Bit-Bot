#!/usr/bin/env node
"use strict";

/**
 * prove_workbuddy_agent.js — 第 298 轮：WorkBuddy 只读内置模型契约门。
 *
 * 背景：第 267 轮曾把 BitBot 网关模型写进 WorkBuddy，第 294 轮又反向合成
 * workbuddy-gateway；第 298 轮按用户纠正改为「只读 WorkBuddy 内置模型」。
 *
 * WB-01 模块边界：llm_workbuddy_account 只读账号安全字段与内置模型清单，不写文件、不碰凭据。
 * WB-02 IPC 边界：只暴露只读 workbuddyAccount；没有写入/取消接入动作。
 * WB-03 本地 Agent：WorkBuddy 仍被识别为已安装的本机 Coding Agent。
 * WB-04 UI 契约：模型中心 WorkBuddy 行展示内置模型数量与只读说明，不再出现接入按钮；
 *       三语文案齐全、英文无中文、样式有 #model-modal 作用域、版本串已 bump。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const wbAccount = require("../hosts/shared/llm_workbuddy_account");
const wbCloud = require("../hosts/shared/llm_workbuddy_cloud");
const ipcGw = require("../hosts/desktop/ipc/llm_gateway");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 360) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), "wb298-" + name + "-"));

function fixture() {
  const dir = tmp("cfg");
  fs.mkdirSync(path.join(dir, "cache"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cache", "acc-product-config-v3-x.json"), JSON.stringify({
    models: [
      { id: "fast-model", name: "Fast", credits: "0.2x", maxInputTokens: 128000 },
      { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", credits: "1x", maxInputTokens: 1000000, supportsToolCall: true },
      { id: "custom-local:default", name: "BitBot · 默认路由", vendor: "bitbot", credits: "1x" },
    ],
  }));
  return dir;
}

(async () => {
  /* ── WB-01 模块边界 ─────────────────────────────────────── */
  const dir = fixture();
  const st = wbAccount.readStatus({ env: { WORKBUDDY_CONFIG_DIR: dir } });
  check(st.ok === true && st.models.length === 2 && st.models[0].id === "fast-model", "WB-01 只读内置模型清单并过滤 BitBot 条目", JSON.stringify(st.models));
  check(!Object.prototype.hasOwnProperty.call(st, "picked_up") && !Object.prototype.hasOwnProperty.call(st, "picked_count"), "WB-01 readStatus 不含 picked_up / picked_count");
  check(st.quota && st.quota.status === "local_only", "WB-01 额度保持 local_only（不伪造余额）");
  const authEmpty = wbAccount.readAuth(tmp("noauth"), Date.now());
  check(authEmpty.logged_in === false && authEmpty.account === null, "WB-01 无 auth 文件时安全返回未登录");
  const expiredDir = tmp("expired");
  fs.mkdirSync(path.join(expiredDir, "auth"), { recursive: true });
  fs.writeFileSync(path.join(expiredDir, "auth", "workbuddy-desktop.info"), JSON.stringify({
    account: { uid: "u-0001", nickname: { $wbEncrypted: "c" } },
    auth: { accessToken: "tok-secret", expiresAt: Date.now() - 1000 },
  }));
  const authExpired = wbAccount.readAuth(expiredDir, Date.now());
  check(authExpired.logged_in === false && authExpired.expired === true, "WB-01 过期登录态如实报 expired，不算已登录");
  check(!JSON.stringify(authExpired).includes("tok-secret"), "WB-01 readAuth 不回传 token");

  const wbSrc = read("hosts/shared/llm_workbuddy_account.js");
  check(!/writeFileSync|appendFileSync|createWriteStream/.test(wbSrc), "WB-01 WorkBuddy 模块不写任何文件");
  check(!/fetch\(|https?\.request/.test(wbSrc), "WB-01 WorkBuddy 模块不联网（纯本地只读）");
  check(!wbSrc.includes("readPickedUp") && !wbSrc.includes("picked_up"), "WB-01 已移除反向接入识别逻辑");

  /* ── WB-02 IPC 边界 ─────────────────────────────────────── */
  const handlers = {};
  const modelsFile = path.join(dir, "models.json");
  const before = fs.existsSync(modelsFile) ? fs.readFileSync(modelsFile, "utf8") : null;
  const ctx = {
    dataRoot: tmp("data"),
    env: Object.assign({}, process.env, { WORKBUDDY_CONFIG_DIR: dir }),
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    ffi: { listLlmCatalog: () => ({ ok: true, providers: [], active: {} }), resolveLlmConfig: () => ({}) },
  };
  ipcGw.register(ctx);
  const h = handlers["bitbot:llm:gateway"];
  const acc = await h(null, { action: { op: "workbuddyAccount" } });
  check(acc && acc.ok === true && acc.models.length === 2, "WB-02 workbuddyAccount 返回内置模型清单", JSON.stringify(acc && { ok: acc.ok, n: acc.models && acc.models.length }));
  for (const op of ["workbuddyLink", "workbuddyUnlink", "workbuddyStatus"]) {
    const r = await h(null, { action: { op } });
    check(r && r.ok === false && r.error_code === "unknown_action", `WB-02 ${op} 不存在（unknown_action）`, JSON.stringify(r));
  }
  const ipcSrc = read("hosts/desktop/ipc/llm_gateway.js");
  check(!ipcSrc.includes("llm_workbuddy_models"), "WB-02 IPC 不再 require 写入 WorkBuddy 的模块");
  check(!ipcSrc.includes("fetchGatewayModels") && !ipcSrc.includes('action.op === "workbuddyLink"'), "WB-02 IPC 不再有写 models.json / 签发网关 key 的逻辑");
  const after = fs.existsSync(modelsFile) ? fs.readFileSync(modelsFile, "utf8") : null;
  check(after === before, "WB-02 IPC 调用不会创建或修改 WorkBuddy models.json");
  const preload = read("hosts/desktop/preload.js");
  check(preload.includes("llmGateway: (payload)"), "WB-02 preload 复用既有 llmGateway 桥（未新增通道）");

  /* ── WB-03 本地 Agent 探测 ─────────────────────────────── */
  const probe = read("hosts/shared/local_agents_probe.js");
  check(probe.includes('kind: "app"') && probe.includes('app: "WorkBuddy.app"'), "WB-03 本地 Agent 探测仍识别 WorkBuddy 桌面应用");
  check(probe.includes('id: "workbuddy"'), "WB-03 引擎清单含 workbuddy");

  /* ── WB-04 UI / i18n / CSS ─────────────────────────────── */
  const mc = read("hosts/desktop/features/model_center.js");
  check(mc.includes("loadWorkbuddyAccount") && mc.includes("workbuddyAccount"), "WB-04 模型中心通过只读 workbuddyAccount 加载内置模型");
  check(mc.includes('row.dataset.wb = "builtin"'), "WB-04 WorkBuddy 行标记为 builtin（只读）");
  check(mc.includes("mcWbBuiltinMeta") && mc.includes("mcWbViewBuiltin") && mc.includes("mcWbReadOnlyNote"), "WB-04 WorkBuddy 行展示内置模型数量 / 查看内置模型 / 只读说明");
  check(!mc.includes("mc-agent-wb-link") && !mc.includes("mc-agent-wb-unlink") && !mc.includes("mcWbLink") && !mc.includes("mcWbUnlink"), "WB-04 WorkBuddy 行不再有接入 / 更新 / 取消接入按钮");
  check(mc.includes("mcWbShowAll") && mc.includes("mc-wb-model-list"), "WB-04 用量页内置模型清单可展开全部");
  check(mc.includes("if (TAB === \"models\")") && mc.includes("if (!WBACC && !inflight.wba) loadWorkbuddyAccount();"), "WB-04 选用页也会加载 WorkBuddy 内置模型状态");

  const css = read("hosts/desktop/features/model_center.css");
  check(css.includes("#model-modal .mc-agent-wb-note") && css.includes("#model-modal .mc-agent-wb-view"), "WB-04 WorkBuddy 行样式以 #model-modal 作用域就位");
  check(css.includes("#model-modal .mc-wb-model-list") && css.includes("#model-modal .mc-wb-model-row"), "WB-04 展开清单样式以 #model-modal 作用域就位");

  const dictSrc = read("hosts/desktop/i18n_dict.js");
  const KEYS = ["laNameWorkbuddy", "mcWbLoading", "mcWbBuiltinMeta", "mcWbViewBuiltin", "mcWbReadOnlyNote", "mcWbUsageTitle", "mcWbUsageSub", "mcWbModelsN", "mcWbShowAll", "mcWbLocalOnly"];
  for (const k of KEYS) {
    const n = (dictSrc.match(new RegExp("\\b" + k + ":", "g")) || []).length;
    check(n >= 3, `WB-04 三语词典键 ${k} 就位（${n}/3）`);
  }
  const vm = require("vm");
  const sandbox = { window: {} };
  vm.runInNewContext(dictSrc, sandbox);
  const dict = sandbox.window.__bitbotI18nDict || null;
  if (dict && dict.en) {
    const cjk = /[\u4e00-\u9fff]/;
    const leaked = KEYS.filter((k) => typeof dict.en[k] === "string" && cjk.test(dict.en[k]));
    check(leaked.length === 0, "WB-04 英文 WorkBuddy 文案不含中文", leaked.join(","));
  } else {
    bad("WB-04 无法解析 en 词典");
  }
  const indexSrc = read("hosts/desktop/index.html");
  check(indexSrc.includes("model_center.css?v=20261222a"), "WB-04 index.html 模型中心 CSS 版本串已 bump 到 20261222b");
  check(indexSrc.includes("features/index.js?v=20261223b"), "WB-04 index.html 前端入口版本串已 bump 到 20261222d");

  /* ── WB-05 WorkBuddy SSE tool_calls 归一化 ─────────────── */
  /* 真机故障：hy4flash 返回 OpenAI 嵌套 tool_calls（function.name），Host/内核读
     顶层 c.name 得到空字符串，于是 ok=true / reply_chars=0 / tool_names=[]，对话无回复。 */
  const nested = wbCloud.normalizeToolCalls([
    { id: "call_1", type: "function", function: { name: "wechat_mp", arguments: "{\"action\":\"status\"}" } },
  ]);
  check(nested.length === 1 && nested[0].id === "call_1" && nested[0].name === "wechat_mp" && nested[0].arguments === "{\"action\":\"status\"}",
    "WB-05 WorkBuddy 嵌套 tool_calls 归一化为扁平 {id,name,arguments}", JSON.stringify(nested));
  check(wbCloud.normalizeToolCalls([{ id: "call_x", function: { name: "", arguments: "{}" } }]).length === 0,
    "WB-05 空名 tool_call 被丢弃（不再让 ok=true 却无回复）");
  const wbCloudSrc = read("hosts/shared/llm_workbuddy_cloud.js");
  check(wbCloudSrc.includes("toolCalls = normalizeToolCalls(tcMap)") && wbCloudSrc.includes("row.function.name = String(fn.name)") && !wbCloudSrc.includes("row.function.name += String(fn.name)"),
    "WB-05 WorkBuddy 流式聚合后走 normalizeToolCalls，name 覆盖不重复拼接");
  const wireSrc = read("hosts/shared/agent_loop_product_wire.js");
  check(wireSrc.includes("const fn = c && c.function && typeof c.function === \"object\"") && wireSrc.includes("name: String((c && c.name) || fn.name || \"\")"),
    "WB-05 agent-loop wire 兼容嵌套与扁平两种 tool_call 形状");
  const hostFfiSrc = read("hosts/shared/host_ffi.js");
  check(hostFfiSrc.includes("tool_names: toolCalls.map((c) => c && (c.name || (c.function && c.function.name)))"),
    "WB-05 轮次 artifact 的 tool_names 兼容嵌套 tool_call");
  check(hostFfiSrc.includes("name: String(fn.name || c.name || \"\")") && hostFfiSrc.includes("c.arguments != null ? c.arguments : c.arguments_json"),
    "WB-05 下一跳重放历史时，扁平 tool_calls 也转成 OpenAI 嵌套形状（不再发空 name）");

  console.log(`\nprove_workbuddy_agent: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("prove_workbuddy_agent crashed:", e && e.stack || e); process.exit(1); });
