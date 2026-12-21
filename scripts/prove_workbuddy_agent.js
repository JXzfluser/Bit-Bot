#!/usr/bin/env node
"use strict";

/**
 * prove_workbuddy_agent.js — 第 267 轮：WorkBuddy 接入（Magpie 同款）契约门。
 *
 * 用户原话：「为什么没有把 workbuddy 的模型接入呢」。
 * 方向：把本机 BitBot 网关的模型写进 WorkBuddy 自己的 ~/.workbuddy/models.json
 * （设置了 WORKBUDDY_CONFIG_DIR 时写该目录），让 WorkBuddy 的模型选择器列出 BitBot 路由；
 * 只增删 BitBot 条目，不读也不解密 WorkBuddy 登录凭据（$wbEncrypted 信封）。
 *
 * WB-01 纯函数：origin/chatUrl/parseDoc/isBitbotEntry/buildEntries（别名优先、去重、上限）。
 * WB-02 合并与写盘：保留其它条目与字段、只移除 BitBot 条目、备份、坏 JSON 不覆盖、状态只读。
 * WB-03 配置目录：WORKBUDDY_CONFIG_DIR 覆盖 / 默认 ~/.workbuddy；链接记录存取清。
 * WB-04 IPC 端到端：真起本机网关（临时 dataRoot）→ 未启动时 link 拒 → start → link 写盘并签发
 *       专用 key → status 已接入 → 再次 link 吊销旧 key → unlink 只移除 BitBot 条目并吊销 key。
 * WB-05 接线：IPC 三个 action、preload 桥、模型中心 WorkBuddy 行、样式、三语键齐（en 无中文）、
 *        index.html 版本串；共享模块不碰凭据/登录态。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const mod = require("../hosts/shared/llm_workbuddy_models");
const llmGateway = require("../hosts/shared/llm_gateway");
const ipcGw = require("../hosts/desktop/ipc/llm_gateway");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 360) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), "wb267-" + name + "-"));

/* ── WB-01 纯函数 ─────────────────────────────────────────── */
check(mod.normalizeOrigin("http://127.0.0.1:3425/v1/") === "http://127.0.0.1:3425", "WB-01 normalizeOrigin 去 /v1 与尾斜杠", mod.normalizeOrigin("http://127.0.0.1:3425/v1/"));
check(mod.chatUrl("http://127.0.0.1:3425/v1") === "http://127.0.0.1:3425/v1/chat/completions", "WB-01 chatUrl 拼 OpenAI chat completions");
check(mod.chatUrl("") === "", "WB-01 空 origin → 空 url");

const pEmpty = mod.parseDoc("");
check(pEmpty.ok && pEmpty.form === "object" && pEmpty.models.length === 0, "WB-01 空文件 → 空对象");
check(!mod.parseDoc("{bad").ok && mod.parseDoc("{bad").error_code === "invalid_json", "WB-01 坏 JSON → invalid_json");
const pArr = mod.parseDoc(JSON.stringify([{ id: "x", vendor: "other" }]));
check(pArr.ok && pArr.form === "array" && pArr.models.length === 1, "WB-01 数组形态");
const pObj = mod.parseDoc(JSON.stringify({ models: [{ id: "m" }], availableModels: [], theme: "dark" }));
check(pObj.ok && pObj.form === "object" && pObj.models.length === 1, "WB-01 对象形态取 models[]");

const O = "http://127.0.0.1:3425/v1";
check(mod.isBitbotEntry({ vendor: "bitbot" }, O), "WB-01 vendor=bitbot 识别");
check(mod.isBitbotEntry({ url: "http://127.0.0.1:3425/v1/chat/completions" }, O), "WB-01 url 指向网关识别");
check(mod.isBitbotEntry({ name: "BitBot · 默认路由" }, O), "WB-01 BitBot · 前缀识别");
check(!mod.isBitbotEntry({ id: "local-1", name: "本地模型", url: "http://127.0.0.1:9999/v1/chat/completions" }, O), "WB-01 其它条目不是 BitBot");
check(!mod.isBitbotEntry(null, O) && !mod.isBitbotEntry("x", O), "WB-01 非对象安全");

const gwModels = [
  { id: "deepseek/deepseek-chat", owned_by: "deepseek", provider_id: "deepseek", model: "deepseek-chat" },
  { id: "default", owned_by: "bitbot", routing_profile: "default" },
  { id: "cheap", owned_by: "bitbot", routing_profile: "cheap" },
  { id: "quality", owned_by: "bitbot", routing_profile: "quality" },
  { id: "deepseek/deepseek-chat", owned_by: "deepseek", model: "deepseek-chat" },
  { id: "x/y::z", owned_by: "x", model: "z" },
];
const entries = mod.buildEntries(gwModels, { origin: O, apiKey: "bbgw_testkey" });
check(entries.length === 4, "WB-01 buildEntries 别名 3 个 + 池模型 1 个（去重 / 跳过 ::）", entries.map((e) => e.id).join(","));
check(JSON.stringify(entries.slice(0, 3).map((e) => e.id)) === JSON.stringify(["default", "cheap", "quality"]), "WB-01 路由档位排在最前");
check(entries[0].name === mod.ALIAS_NAMES.default && entries[0].vendor === "bitbot", "WB-01 别名条目名称与 vendor");
check(entries[0].url === "http://127.0.0.1:3425/v1/chat/completions" && entries[0].apiKey === "bbgw_testkey", "WB-01 条目指向网关并带 key");
check(entries.some((e) => e.id === "deepseek/deepseek-chat" && e.name === "BitBot · deepseek · deepseek-chat"), "WB-01 池模型名称带 provider · model");
check(entries.every((e) => e.supportsToolCall === true && e.maxOutputTokens > 0), "WB-01 默认能力字段");
const many = Array.from({ length: 80 }, (_, i) => ({ id: "p/m" + i, owned_by: "p", model: "m" + i }));
check(mod.buildEntries(many, { origin: O, apiKey: "k" }).length === mod.MAX_MODELS, "WB-01 条目数上限 MAX_MODELS");

/* ── WB-02 合并 / 写盘 / 状态 ─────────────────────────────── */
const custom = { id: "mine", name: "我的自定义模型", vendor: "custom", url: "https://example.invalid/v1/chat/completions", apiKey: "sk-user", supportsToolCall: true };
const docObj = { version: 2, models: [custom, { id: "old", vendor: "bitbot", url: O + "/chat/completions" }], availableModels: [{ vendor: "bitbot", id: "default" }], ui: { replyLimit: 4096 } };
const merged = mod.mergeDoc(mod.parseDoc(JSON.stringify(docObj)), entries, O);
check(merged.version === 2 && merged.ui && merged.ui.replyLimit === 4096, "WB-02 对象其它字段原样保留");
check(merged.models.some((m) => m.id === "mine" && m.apiKey === "sk-user"), "WB-02 用户自定义模型原样保留");
check(merged.models.filter((m) => m.vendor === "bitbot").length === 4, "WB-02 旧 BitBot 条目被替换为新条目");
check(!merged.models.some((m) => m.id === "old"), "WB-02 旧 BitBot 条目被清掉（含 url 命中）");
check(merged.availableModels.length === 0, "WB-02 availableModels 里的 BitBot 条目被清掉");
const arrMerged = mod.mergeDoc(mod.parseDoc(JSON.stringify([custom, { id: "default", vendor: "bitbot" }])), entries, O);
check(Array.isArray(arrMerged) && arrMerged.length === 5 && arrMerged[0].id === "mine", "WB-02 数组形态保持数组并保留他人条目");
const removedObj = mod.removeFromDoc(mod.parseDoc(JSON.stringify(merged)), O);
check(removedObj.models.length === 1 && removedObj.models[0].id === "mine", "WB-02 removeFromDoc 只移除 BitBot 条目");

const cfgA = tmp("cfg");
const ctxA = { env: { WORKBUDDY_CONFIG_DIR: cfgA } };
check(mod.modelsPath(ctxA) === path.join(cfgA, "models.json"), "WB-03 WORKBUDDY_CONFIG_DIR 覆盖配置目录");
check(mod.modelsPath({ home: "/Users/demo", env: {} }) === path.join("/Users/demo", ".workbuddy", "models.json"), "WB-03 默认 ~/.workbuddy/models.json");

const wA = mod.apply(ctxA, entries, { origin: "http://127.0.0.1:3425/v1" });
check(wA.ok && wA.count === 4 && wA.preserved === 0 && fs.existsSync(mod.modelsPath(ctxA)), "WB-02 apply 新建文件并写入 4 条");
const stA = mod.status(ctxA, { origin: "http://127.0.0.1:3425/v1" });
check(stA.ok && stA.exists && stA.valid && stA.linked && stA.count === 4 && stA.total === 4, "WB-02 status 报告已接入 4 条", JSON.stringify(stA));
fs.writeFileSync(mod.modelsPath(ctxA), JSON.stringify({ models: [custom] }));
const stOnlyCustom = mod.status(ctxA, { origin: "http://127.0.0.1:3425/v1" });
check(stOnlyCustom.linked === false && stOnlyCustom.count === 0 && stOnlyCustom.total === 1, "WB-02 只有用户模型时不算已接入");

fs.writeFileSync(mod.modelsPath(ctxA), JSON.stringify(docObj));
const wB = mod.apply(ctxA, entries, { origin: "http://127.0.0.1:3425/v1" });
check(wB.ok && wB.preserved === 1 && wB.backed_up === true, "WB-02 已有文件：先备份再写，保留 1 条用户模型", JSON.stringify(wB));
check(fs.existsSync(mod.modelsPath(ctxA) + mod.BACKUP_SUFFIX), "WB-02 生成 models.json.bitbot.bak 备份");
const afterB = JSON.parse(fs.readFileSync(mod.modelsPath(ctxA), "utf8"));
check(afterB.models.some((m) => m.id === "mine") && afterB.ui.replyLimit === 4096, "WB-02 写盘结果保留用户模型与其它字段");

fs.writeFileSync(mod.modelsPath(ctxA), "{broken");
const stBad = mod.status(ctxA, { origin: O });
check(stBad.ok && stBad.valid === false && stBad.linked === false, "WB-02 坏 JSON：status 如实报 valid:false 不崩");
const wBad = mod.apply(ctxA, entries, { origin: O });
check(!wBad.ok && wBad.error_code === "invalid_json" && fs.readFileSync(mod.modelsPath(ctxA), "utf8") === "{broken", "WB-02 坏 JSON：不覆盖原文件");

fs.writeFileSync(mod.modelsPath(ctxA), JSON.stringify(docObj));
const rA = mod.remove(ctxA, { origin: "http://127.0.0.1:3425/v1" });
check(rA.ok && rA.removed === 1, "WB-02 remove 只移除 1 条旧 BitBot 条目", JSON.stringify(rA));
const afterRemove = JSON.parse(fs.readFileSync(mod.modelsPath(ctxA), "utf8"));
check(afterRemove.models.length === 1 && afterRemove.models[0].id === "mine" && afterRemove.ui.replyLimit === 4096, "WB-02 remove 后用户模型与字段保持原样");

/* WB-03 链接记录 */
const dA = tmp("data");
const rec = mod.saveLink(dA, { key_id: "gw_abc", key_tail: "****1234", origin: "http://127.0.0.1:3425/v1/", at: 123, count: 4 });
const loaded = mod.loadLink(dA);
check(loaded && loaded.key_id === "gw_abc" && loaded.origin === "http://127.0.0.1:3425" && loaded.count === 4, "WB-03 saveLink/loadLink 落盘并归一化 origin", JSON.stringify(loaded));
check(mod.clearLink(dA) === true && mod.loadLink(dA) === null, "WB-03 clearLink 删除记录");

/* ── WB-04 IPC 端到端（真起本机网关，临时 dataRoot）───────── */
(async () => {
  const dataRoot = tmp("ipcdata");
  const wbDir = tmp("ipcwb");
  fs.writeFileSync(path.join(wbDir, "models.json"), JSON.stringify({ models: [custom], ui: { keep: true } }));
  const handlers = {};
  const ctx = {
    dataRoot,
    home: path.dirname(wbDir),
    env: Object.assign({}, process.env, { WORKBUDDY_CONFIG_DIR: wbDir }),
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    ffi: {
      listLlmCatalog: () => ({
        ok: true,
        active: { provider_id: "stub" },
        providers: [
          { id: "stub", label: "Stub", models: ["stub-chat"], base_url: "http://127.0.0.1:9/v1", key_env: "BITBOT_WB267_TEST_KEY" },
        ],
      }),
      resolveLlmConfig: () => ({ provider_id: "stub", api_key: "sk-stub" }),
    },
  };
  process.env.BITBOT_WB267_TEST_KEY = "sk-stub";
  ipcGw.register(ctx);
  const h = handlers["bitbot:llm:gateway"];
  check(typeof h === "function", "WB-04 register 挂上 bitbot:llm:gateway");

  const st0 = await h(null, { action: { op: "workbuddyStatus" } });
  check(st0.ok && st0.running === false && st0.linked === false && st0.count === 0, "WB-04 未链接时 status 正常", JSON.stringify(st0));

  const linkNoGw = await h(null, { action: { op: "workbuddyLink" } });
  check(linkNoGw.ok === false && linkNoGw.error_code === "gateway_not_running", "WB-04 网关未启动时 link 拒绝 gateway_not_running");

  const started = await h(null, { action: { op: "start", port: 0 } });
  const gwUrl = started && (started.url || (started.status && started.status.url));
  check(Boolean(gwUrl) && Boolean(started.port), "WB-04 网关启动成功并回实际端口（port 0 也持久化）", JSON.stringify(started));

  const linked = await h(null, { action: { op: "workbuddyLink" } });
  check(linked.ok === true && Boolean(linked.link && linked.link.key_tail), "WB-04 workbuddyLink 成功", JSON.stringify(linked));
  const wbFile = path.join(wbDir, "models.json");
  const wbDoc = JSON.parse(fs.readFileSync(wbFile, "utf8"));
  const mine = wbDoc.models.filter((m) => m.vendor === "bitbot");
  check(mine.length >= 1 && mine.every((m) => m.url === gwUrl + "/chat/completions" && /^bbgw_/.test(m.apiKey || "")), "WB-04 models.json 写入网关模型（指向实际端口 + 网关 key）", JSON.stringify(mine.slice(0, 2)));
  check(wbDoc.models.some((m) => m.id === "mine") && wbDoc.ui && wbDoc.ui.keep === true, "WB-04 用户自定义模型与其它字段保留");
  check(!("key" in linked) && !/bbgw_[0-9a-f]{20,}/.test(JSON.stringify(linked)), "WB-04 回包不回传明文 key");
  const rec1 = mod.loadLink(dataRoot);
  check(rec1 && rec1.origin === mod.normalizeOrigin(gwUrl) && rec1.count === mine.length, "WB-04 链接记录落盘（key 尾号 / origin / 条数）");
  const keysCfg1 = llmGateway.loadConfig(dataRoot);
  const key1 = keysCfg1.keys.find((k) => k.id === rec1.key_id);
  check(Boolean(key1) && !key1.revoked_at, "WB-04 链接签发的 key 处于活跃状态");

  /* 第 293 轮：WorkBuddy 已识别的产品配置快照（WorkBuddy 会把 BitBot 条目加上 custom-local: 前缀 + tags:["custom"]）。 */
  fs.mkdirSync(path.join(wbDir, "product-snapshots"), { recursive: true });
  fs.writeFileSync(path.join(wbDir, "product-snapshots", "acc-product-config-v3-test.json"), JSON.stringify({
    models: [
      { id: "custom-local:default", name: "BitBot · 默认路由", vendor: "bitbot", tags: ["custom"] },
      { id: "custom-local:mine", name: "我的自定义模型", vendor: "custom" },
    ],
  }));
  const st1 = await h(null, { action: { op: "workbuddyStatus" } });
  check(st1.ok && st1.running === true && st1.linked === true && st1.count === mine.length && st1.link && st1.link.key_tail, "WB-04 workbuddyStatus 报告已接入", JSON.stringify(st1));
  check(st1.picked_up === true && st1.picked_count === 1 && st1.picked_custom === true, "WB-04 workbuddyStatus 报告 WorkBuddy 已识别 1 个 BitBot 模型（custom-local + custom 标签）", JSON.stringify(st1));
  const wbAcc = require("../hosts/shared/llm_workbuddy_account");
  const pickedPure = wbAcc.readPickedUp(wbDir);
  check(pickedPure.picked_up === true && pickedPure.picked_count === 1 && pickedPure.picked_custom === true, "WB-04 readPickedUp 纯函数从产品快照认 BitBot 条目");
  const pickedEmpty = wbAcc.readPickedUp(tmp("emptywb"));
  check(pickedEmpty.picked_up === false && pickedEmpty.picked_count === 0, "WB-04 readPickedUp 无快照时如实 false");

  const relinked = await h(null, { action: { op: "workbuddyLink" } });
  check(relinked.ok === true, "WB-04 再次 link（更新模型）成功");
  const rec2 = mod.loadLink(dataRoot);
  const keysCfg2 = llmGateway.loadConfig(dataRoot);
  const oldKey = keysCfg2.keys.find((k) => k.id === rec1.key_id);
  const newKey = keysCfg2.keys.find((k) => k.id === rec2.key_id);
  check(rec2.key_id !== rec1.key_id && Boolean(oldKey && oldKey.revoked_at) && Boolean(newKey && !newKey.revoked_at), "WB-04 更新模型时吊销旧 key、新 key 生效");

  const unlinked = await h(null, { action: { op: "workbuddyUnlink" } });
  check(unlinked.ok === true && unlinked.removed === mine.length && unlinked.linked === false, "WB-04 workbuddyUnlink 移除 BitBot 条目", JSON.stringify(unlinked));
  const wbAfter = JSON.parse(fs.readFileSync(wbFile, "utf8"));
  check(wbAfter.models.length === 1 && wbAfter.models[0].id === "mine" && wbAfter.ui.keep === true, "WB-04 取消接入后用户模型与字段仍在");
  const keysCfg3 = llmGateway.loadConfig(dataRoot);
  check(Boolean(keysCfg3.keys.find((k) => k.id === rec2.key_id).revoked_at), "WB-04 取消接入吊销链接 key");
  check(mod.loadLink(dataRoot) === null, "WB-04 取消接入清空链接记录");

  await h(null, { action: { op: "stop" } });

  /* ── WB-05 接线 ─────────────────────────────────────────── */
  const ipcSrc = read("hosts/desktop/ipc/llm_gateway.js");
  for (const op of ["workbuddyStatus", "workbuddyLink", "workbuddyUnlink"]) {
    check(ipcSrc.includes(`action.op === "${op}"`), `WB-05 IPC 处理 ${op}`);
  }
  check(ipcSrc.includes("fetchGatewayModels(st.url") && ipcSrc.includes("/models"), "WB-05 link 用新 key 拉本机 /v1/models");
  check(ipcSrc.includes("revokeKey") && ipcSrc.includes("llmWorkbuddyModels.remove"), "WB-05 失败 / 更新 / 取消接入都清理 key");

  const preloadSrc = read("hosts/desktop/preload.js");
  check(preloadSrc.includes("llmGateway: (payload)"), "WB-05 preload 已有 llmGateway 桥（未新增通道）");

  const mcSrc = read("hosts/desktop/features/model_center.js");
  check(mcSrc.includes("loadWorkbuddy") && mcSrc.includes("wbCall") && mcSrc.includes('id === "workbuddy"'), "WB-05 模型中心有 WorkBuddy 加载与行渲染");
  check(mcSrc.includes('wbCall("workbuddyLink")') && mcSrc.includes('wbCall("workbuddyUnlink")'), "WB-05 模型中心接入 / 取消接入按钮接线");
  check(mcSrc.includes("mc-agent-wb-link") && mcSrc.includes("mc-agent-wb-unlink") && mcSrc.includes("mc-agent-wb-note"), "WB-05 模型中心 WorkBuddy 行类名就位");
  check(mcSrc.includes("mcWbPickedMeta") && mcSrc.includes("picked_up"), "WB-05 模型中心区分「已识别」与「待重启」状态");
  check(mcSrc.includes('laName: "laNameWorkbuddy"') || mcSrc.includes("workbuddy: \"laNameWorkbuddy\""), "WB-05 LA_NAME 含 workbuddy");

  const cssSrc = read("hosts/desktop/features/model_center.css");
  check(cssSrc.includes("#model-modal .mc-agent-wb-note") && cssSrc.includes("#model-modal .mc-agent-wb-meta"), "WB-05 样式规则（#model-modal 作用域）就位");

  const dictSrc = read("hosts/desktop/i18n_dict.js");
  const WB_KEYS = ["laNameWorkbuddy", "mcWbLoading", "mcWbLinkedMeta", "mcWbPickedMeta", "mcWbNotLinkedMeta", "mcWbLink", "mcWbUpdate", "mcWbUnlink", "mcWbLinkedOk", "mcWbUnlinkOk", "mcWbFail", "mcWbNoModels", "mcWbBadJson", "mcWbNeedsGateway", "mcWbNote"];
  for (const k of WB_KEYS) {
    const n = (dictSrc.match(new RegExp("\\b" + k + ":", "g")) || []).length;
    check(n >= 3, `WB-05 三语词典键 ${k} 就位（${n}/3）`);
  }
  /* en 段落里的 WorkBuddy 键不能含中文 */
  const vm = require("vm");
  const sandbox = { window: {} };
  vm.runInNewContext(dictSrc, sandbox);
  const dict = sandbox.window.__bitbotI18nDict || null;
  if (dict && dict.en) {
    const cjk = /[\u4e00-\u9fff]/;
    const leaked = WB_KEYS.filter((k) => typeof dict.en[k] === "string" && cjk.test(dict.en[k]));
    check(leaked.length === 0, "WB-05 英文 WorkBuddy 文案不含中文", leaked.join(","));
  } else {
    bad("WB-05 无法解析 i18n 词典（en）");
  }

  const indexSrc = read("hosts/desktop/index.html");
  check(indexSrc.includes("model_center.css?v=20261221a"), "WB-05 index.html 模型中心 CSS 版本串已 bump");
  check(indexSrc.includes("features/index.js?v=20261221h"), "WB-05 index.html 前端入口版本串已 bump");

  /* 诚实边界：不读 WorkBuddy 凭据 / 不解密信封 */
  const stripComments = (t) => String(t).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const wbSrc = read("hosts/shared/llm_workbuddy_models.js");
  const ipcNoWb = ipcSrc;
  const credRe = /\$wbEncrypted|workbuddy-desktop\.info|refreshToken|accessToken|\.workbuddy\/auth/;
  check(!credRe.test(stripComments(wbSrc)), "WB-05 WorkBuddy 模块不触碰登录凭据 / 加密信封");
  check(!credRe.test(stripComments(ipcNoWb)), "WB-05 IPC 不触碰 WorkBuddy 登录凭据");
  check(!/https?\.request|fetch\(/.test(wbSrc), "WB-05 WorkBuddy 模块不联网（纯本地文件）");

  const localProbe = read("hosts/shared/local_agents_probe.js");
  check(localProbe.includes('kind: "app"') && localProbe.includes('app: "WorkBuddy.app"'), "WB-05 本地 Agent 探测含 WorkBuddy 桌面应用引擎");
  const gwSrc = read("hosts/shared/llm_gateway.js");
  check(gwSrc.includes("cfg.port = boundPort"), "WB-05 网关启动后持久化实际端口（避免写入 WorkBuddy 的地址重启失效）");

  console.log(`\nprove_workbuddy_agent: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("prove_workbuddy_agent crashed:", e && e.stack || e);
  process.exit(1);
});