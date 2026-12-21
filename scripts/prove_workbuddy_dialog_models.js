#!/usr/bin/env node
"use strict";

/**
 * prove_workbuddy_dialog_models.js — 第 294 轮：WorkBuddy 可用模型直接出现在 BitBot 对话模型选择器。
 *
 * 用户原话：「WorkBuddy 显示接入了，为什么对话框没有出现相关的模型呢」。
 *
 * WG-01 纯函数：只接受回环地址 + BitBot 条目；base_url 去 /chat/completions；别名排前、去重。
 * WG-02 读取：models.json 缺失/坏 JSON/空/无 key/移动宿主 → null；用户自定义条目与远端地址忽略；
 *       读取器不把 key 写进 catalog IPC、不写回 providers.json。
 * WG-03 Host 端到端：临时 dataRoot + WORKBUDDY_CONFIG_DIR → listLlmCatalog 出现 workbuddy-gateway
 *       （key_configured=true、9→3 模型、pool signed_in=true）→ 内核 llm_set_model 切到它 →
 *       resolveLlmConfig 用 models.json 里的回环 base_url + 网关 key → executeLlmChat 真打 HTTP 桩
 *       （校验 Authorization 与 model 是路由别名）→ 写 providers.json 不落虚拟行。
 * WG-04 网关不自循环：本机网关目录过滤 workbuddy-gateway，/v1/models 不列它；派发 alias 不选它。
 * WG-05 UI 契约：模型选择器分组用 provLabel 三语（mcWbGatewayLabel）；供应商页/用量列表排除
 *       虚拟 provider；index.html 版本串已 bump；三语键齐全。
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createHostFfi } = require(path.resolve(__dirname, "../hosts/shared/host_ffi"));
const wbGw = require(path.resolve(__dirname, "../hosts/shared/llm_workbuddy_gateway"));
const llmRouter = require(path.resolve(__dirname, "../hosts/shared/llm_router"));
const gateway = require(path.resolve(__dirname, "../hosts/shared/llm_gateway"));

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 360) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };
const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function wbFixture(over) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wb294-"));
  const rows = Array.isArray(over) ? over : [
    { id: "deepseek/deepseek-chat", name: "BitBot · deepseek · deepseek-chat", vendor: "bitbot", apiKey: "bbgw_test_key", url: "http://127.0.0.1:60770/v1/chat/completions" },
    { id: "default", name: "BitBot · 默认路由", vendor: "bitbot", apiKey: "bbgw_test_key", url: "http://127.0.0.1:60770/v1/chat/completions" },
    { id: "cheap", name: "BitBot · 省钱路由", vendor: "bitbot", apiKey: "bbgw_test_key", url: "http://127.0.0.1:60770/v1/chat/completions" },
  ];
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify(rows));
  return dir;
}

function stubLlm() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body || "{}"); } catch (_) { parsed = {}; }
      seen.push({ url: req.url, auth: String(req.headers.authorization || ""), model: parsed.model || "" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ message: { content: "workbuddy gateway ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 4 },
      }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    server, seen: () => seen.slice(), port: server.address().port,
  })));
}

function request(port, opts) {
  return new Promise((resolve, reject) => {
    const req = http.request(Object.assign({ host: "127.0.0.1", port, method: "GET" }, opts), (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = null; }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on("error", reject);
    if (opts && opts.body) req.write(opts.body);
    req.end();
  });
}

async function main() {
  /* ── WG-01 纯函数 ───────────────────────────────────────── */
  check(wbGw.isLoopbackChatUrl("http://127.0.0.1:60770/v1/chat/completions"), "WG-01 回环 127.0.0.1 接受");
  check(wbGw.isLoopbackChatUrl("http://localhost:60770/v1/chat/completions"), "WG-01 localhost 接受");
  check(!wbGw.isLoopbackChatUrl("http://10.0.0.8:60770/v1/chat/completions"), "WG-01 非回环地址拒绝");
  check(!wbGw.isLoopbackChatUrl("https://api.example.com/v1/chat/completions"), "WG-01 公网地址拒绝");
  check(!wbGw.isLoopbackChatUrl("file:///tmp/x") && !wbGw.isLoopbackChatUrl(""), "WG-01 非 http/空值拒绝");
  check(wbGw.baseUrlOfChatUrl("http://127.0.0.1:60770/v1/chat/completions") === "http://127.0.0.1:60770/v1", "WG-01 base_url 去掉 /chat/completions");
  check(JSON.stringify(wbGw.orderModels(["x/y", "quality", "default", "x/y", "a::b", "cheap"])) === JSON.stringify(["default", "cheap", "quality", "x/y"]),
    "WG-01 orderModels 别名在前 + 去重 + 跳 ::", JSON.stringify(wbGw.orderModels(["x/y", "quality", "default", "x/y", "a::b", "cheap"])));
  check(wbGw.isBitbotCustomEntry({ vendor: "bitbot" }) && wbGw.isBitbotCustomEntry({ name: "BitBot · X" }) && !wbGw.isBitbotCustomEntry({ vendor: "other", name: "自定义" }),
    "WG-01 只认 BitBot 写入的条目");

  /* ── WG-02 读取边界 ─────────────────────────────────────── */
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "wb294-empty-"));
  check(wbGw.readProvider({ env: { WORKBUDDY_CONFIG_DIR: empty } }) === null, "WG-02 没有 models.json → null");
  fs.writeFileSync(path.join(empty, "models.json"), "{bad");
  check(wbGw.readProvider({ env: { WORKBUDDY_CONFIG_DIR: empty } }) === null, "WG-02 坏 JSON → null（不抛错）");
  fs.writeFileSync(path.join(empty, "models.json"), "[]");
  check(wbGw.readProvider({ env: { WORKBUDDY_CONFIG_DIR: empty } }) === null, "WG-02 空数组（已取消接入）→ null");
  const mixed = wbFixture([
    { id: "mine", name: "我的自定义", vendor: "custom", apiKey: "sk-user", url: "https://example.com/v1/chat/completions" },
    { id: "remote", name: "BitBot · 远端", vendor: "bitbot", apiKey: "bbgw_bad", url: "https://evil.example.com/v1/chat/completions" },
    { id: "nokey", name: "BitBot · 无钥", vendor: "bitbot", url: "http://127.0.0.1:60770/v1/chat/completions" },
    { id: "default", name: "BitBot · 默认路由", vendor: "bitbot", apiKey: "bbgw_mixed", url: "http://127.0.0.1:60770/v1/chat/completions" },
  ]);
  const mixedP = wbGw.readProvider({ env: { WORKBUDDY_CONFIG_DIR: mixed } });
  check(mixedP && mixedP.id === "workbuddy-gateway" && mixedP.base_url === "http://127.0.0.1:60770/v1" && mixedP.api_key === "bbgw_mixed",
    "WG-02 只取 BitBot + 回环条目，用户自定义/远端地址忽略", mixedP && JSON.stringify({ b: mixedP.base_url, m: mixedP.models }));
  check(mixedP && JSON.stringify(mixedP.models) === JSON.stringify(["default", "nokey"]), "WG-02 模型只含回环 BitBot 条目（key 取其中一条即可）", mixedP && JSON.stringify(mixedP.models));
  check(wbGw.readProvider({ env: { WORKBUDDY_CONFIG_DIR: mixed, BITBOT_MOBILE_HOST: "1" } }) === null, "WG-02 移动宿主不暴露本机网关 key");
  const wbObj = fs.mkdtempSync(path.join(os.tmpdir(), "wb294-obj-"));
  fs.writeFileSync(path.join(wbObj, "models.json"), JSON.stringify({ version: 2, models: [
    { id: "quality", name: "BitBot · 高质量路由", vendor: "bitbot", apiKey: "bbgw_obj", url: "http://127.0.0.1:60770/v1/chat/completions" },
  ] }));
  const objP = wbGw.readProvider({ env: { WORKBUDDY_CONFIG_DIR: wbObj } });
  check(objP && objP.model === "quality" && objP.models.length === 1, "WG-02 兼容对象形态 models.json");

  /* ── WG-03 Host 端到端 ─────────────────────────────────── */
  const stub = await stubLlm();
  const wbDir = wbFixture([
    { id: "default", name: "BitBot · 默认路由", vendor: "bitbot", apiKey: "bbgw_e2e_key", url: "http://127.0.0.1:" + stub.port + "/v1/chat/completions" },
    { id: "cheap", name: "BitBot · 省钱路由", vendor: "bitbot", apiKey: "bbgw_e2e_key", url: "http://127.0.0.1:" + stub.port + "/v1/chat/completions" },
    { id: "deepseek/deepseek-chat", name: "BitBot · deepseek · deepseek-chat", vendor: "bitbot", apiKey: "bbgw_e2e_key", url: "http://127.0.0.1:" + stub.port + "/v1/chat/completions" },
  ]);
  const dataRoot = path.join(wbDir, "data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const saved = { WB: process.env.WORKBUDDY_CONFIG_DIR, P: process.env.BITBOT_LLM_PROVIDER, S: process.env.BITBOT_LLM_STREAM, K: process.env.BITBOT_LLM_API_KEY, B: process.env.BITBOT_LLM_BASE_URL, M: process.env.BITBOT_LLM_MODEL };
  process.env.WORKBUDDY_CONFIG_DIR = wbDir;
  delete process.env.BITBOT_LLM_PROVIDER;
  delete process.env.BITBOT_LLM_API_KEY;
  delete process.env.BITBOT_LLM_BASE_URL;
  delete process.env.BITBOT_LLM_MODEL;
  process.env.BITBOT_LLM_STREAM = "0";
  try {
    const ffi = createHostFfi(process.cwd(), { dataRoot });
    const cat = ffi.listLlmCatalog();
    const hit = cat.providers.find((p) => p.id === "workbuddy-gateway");
    check(Boolean(hit), "WG-03 catalog 出现 workbuddy-gateway");
    check(hit && hit.label === "WorkBuddy 可用模型" && hit.key_configured === true && hit.workbuddy_gateway === true && hit.adapter_kind === "openai_compatible",
      "WG-03 虚拟 provider 字段正确", hit && JSON.stringify({ l: hit.label, k: hit.key_configured, w: hit.workbuddy_gateway, a: hit.adapter_kind }));
    check(hit && JSON.stringify(hit.models) === JSON.stringify(["default", "cheap", "deepseek/deepseek-chat"]), "WG-03 模型顺序别名在前", hit && JSON.stringify(hit.models));
    check(!JSON.stringify(cat).includes("bbgw_e2e_key"), "WG-03 listLlmCatalog 不泄露网关 key");
    const catNoSecret = cat.providers.find((p) => p.id === "workbuddy-gateway");
    check(catNoSecret && !Object.prototype.hasOwnProperty.call(catNoSecret, "api_key"), "WG-03 目录行不带 api_key 字段");
    const pool = llmRouter.poolFromCatalog(cat);
    const poolHit = pool.filter((e) => e.provider_id === "workbuddy-gateway");
    check(poolHit.length === 3 && poolHit.every((e) => e.signed_in === true), "WG-03 模型池包含 3 个 WorkBuddy 行且 signed_in", JSON.stringify(poolHit.map((e) => e.key)));
    const setRes = await ffi.executeHostEffects([{ kind: "llm_set_model", command: "workbuddy-gateway|model=default" }]);
    check(Array.isArray(setRes) && setRes[0] && setRes[0].ok === true && setRes[0].provider_id === "workbuddy-gateway",
      "WG-03 内核切模型命令成功", JSON.stringify(setRes).slice(0, 260));
    const cfg = ffi.resolveLlmConfig();
    check(cfg.provider_id === "workbuddy-gateway" && cfg.model === "default" && cfg.base_url === "http://127.0.0.1:" + stub.port + "/v1" && cfg.api_key === "bbgw_e2e_key" && cfg.key_source === "workbuddy_gateway",
      "WG-03 resolveLlmConfig 取回环 base_url 与网关 key", JSON.stringify({ p: cfg.provider_id, m: cfg.model, b: cfg.base_url, ks: cfg.key_source, ko: cfg.key_configured }));
    const cat2 = ffi.listLlmCatalog();
    check(cat2.active.provider_id === "workbuddy-gateway" && cat2.active.model === "default" && cat2.active.key_configured === true,
      "WG-03 active 显示虚拟 provider 已连接", JSON.stringify({ p: cat2.active.provider_id, m: cat2.active.model, k: cat2.active.key_configured }));
    const chat = await ffi.executeLlmChat("只回复OK", { botId: "wb294", turnId: "wb294-t1" });
    check(chat && chat.ok === true && String(chat.stdout || "").includes("workbuddy gateway ok"),
      "WG-03 对话请求经虚拟 provider 打到桩成功", JSON.stringify(chat).slice(0, 300));
    const reqs = stub.seen();
    check(reqs.length >= 1 && reqs[reqs.length - 1].auth === "Bearer bbgw_e2e_key" && reqs[reqs.length - 1].model === "default" && /\/v1\/chat\/completions$/.test(reqs[reqs.length - 1].url),
      "WG-03 发往桩的请求带网关 key + 路由别名 + /v1/chat/completions", JSON.stringify(reqs));
    /* 写盘保险：保存另一家供应商后 providers.json 不得出现虚拟行/明文 key。 */
    ffi.upsertLlmProvider({ id: "custom-x", label: "Custom X", base_url: "http://127.0.0.1:9/v1", model: "m" });
    const stored = JSON.parse(fs.readFileSync(path.join(dataRoot, "llm", "providers.json"), "utf8"));
    check(!stored.providers.some((p) => p.id === "workbuddy-gateway" || p.workbuddy_gateway), "WG-03 providers.json 不落虚拟 provider");
    check(!JSON.stringify(stored).includes("bbgw_e2e_key"), "WG-03 providers.json 不含明文网关 key");
  } finally {
    if (saved.WB === undefined) delete process.env.WORKBUDDY_CONFIG_DIR; else process.env.WORKBUDDY_CONFIG_DIR = saved.WB;
    if (saved.P === undefined) delete process.env.BITBOT_LLM_PROVIDER; else process.env.BITBOT_LLM_PROVIDER = saved.P;
    if (saved.S === undefined) delete process.env.BITBOT_LLM_STREAM; else process.env.BITBOT_LLM_STREAM = saved.S;
    if (saved.K === undefined) delete process.env.BITBOT_LLM_API_KEY; else process.env.BITBOT_LLM_API_KEY = saved.K;
    if (saved.B === undefined) delete process.env.BITBOT_LLM_BASE_URL; else process.env.BITBOT_LLM_BASE_URL = saved.B;
    if (saved.M === undefined) delete process.env.BITBOT_LLM_MODEL; else process.env.BITBOT_LLM_MODEL = saved.M;
  }

  /* ── WG-04 本机网关不自循环 ─────────────────────────────── */
  {
    const up = await stubLlm();
    const dr = fs.mkdtempSync(path.join(os.tmpdir(), "wb294-gw-"));
    const catalog = {
      ok: true,
      active: { provider_id: "deepseek", model: "deepseek-chat", base_url: "http://127.0.0.1:" + up.port + "/v1", key_configured: true },
      providers: [
        { id: "deepseek", label: "DeepSeek", base_url: "http://127.0.0.1:" + up.port + "/v1", model: "deepseek-chat", models: ["deepseek-chat"], key_configured: true, adapter_kind: "openai_compatible" },
        { id: "workbuddy-gateway", label: "WorkBuddy 可用模型", base_url: "http://127.0.0.1:9/v1", model: "default", models: ["default", "cheap"], key_configured: true, adapter_kind: "openai_compatible", workbuddy_gateway: true },
      ],
    };
    const gw = gateway.createGateway({
      dataRoot: dr,
      catalog: () => catalog,
      authFor: (p) => p.id === "workbuddy-gateway"
        ? { api_key: "bbgw_self", base_url: p.base_url }
        : { api_key: "sk-deepseek", base_url: p.base_url },
      sourceOf: () => "catalog",
    });
    const k = gateway.createKey(dr, { label: "wg", rate_limit_per_min: 100 });
    const st = await gw.start({});
    try {
      const models = await request(st.port, { path: "/v1/models", headers: { Authorization: "Bearer " + k.key } });
      const ids = ((models.json && models.json.data) || []).map((m) => m.id);
      check(models.status === 200 && ids.some((id) => id.includes("deepseek-chat")) && !ids.some((id) => id.includes("workbuddy-gateway")),
        "WG-04 /v1/models 不暴露 workbuddy-gateway", JSON.stringify(ids));
      const chat = await request(st.port, {
        method: "POST",
        path: "/v1/chat/completions",
        headers: { Authorization: "Bearer " + k.key, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "default", stream: false, messages: [{ role: "user", content: "hi" }] }),
      });
      const audit = fs.existsSync(gateway.auditPath(dr)) ? fs.readFileSync(gateway.auditPath(dr), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
      const last = audit[audit.length - 1] || {};
      check(chat.status === 200 && up.seen().length >= 1 && last.provider_id !== "workbuddy-gateway",
        "WG-04 路由别名 default 只派给真供应商，不递归回虚拟 provider", JSON.stringify({ st: chat.status, last, up: up.seen().length }));
    } finally {
      await gw.stop();
    }
  }

  /* ── WG-05 UI 契约 ─────────────────────────────────────── */
  const mc = read("hosts/desktop/features/model_center.js");
  check(mc.includes("WB_GATEWAY_ID") && /provLabel\(e\.provider_id/.test(mc), "WG-05 选择器分组使用三语 provLabel");
  check(/const ordered = rows\.slice\(\)\.sort[\s\S]{0,240}WB_GATEWAY_ID/.test(mc) && /for \(const e of ordered\)/.test(mc), "WG-05 选择器把 WorkBuddy 可用模型排在最上面");
  check(/buildProvidersCard\(\) \{\s*const providers = catalogProviders\(\)\.filter/.test(mc), "WG-05 供应商页排除虚拟 provider");
  check(/usable = poolEntries\(\)\.filter\(\(e\) => e\.signed_in && !e\.gateway && String\(e\.provider_id \|\| ""\) !== WB_GATEWAY_ID\)/.test(mc), "WG-05 实时清单刷新跳过虚拟 provider");
  const i18n = read("hosts/desktop/i18n_dict.js");
  check((i18n.match(/mcWbGatewayLabel:/g) || []).length === 3 && /mcWbGatewayLabel: "WorkBuddy available models"/.test(i18n), "WG-05 三语键 mcWbGatewayLabel 齐全");
  const html = read("hosts/desktop/index.html");
  check(/features\/index\.js\?v=20261221i/.test(html), "WG-05 index.html 版本串已 bump 到 20261221h");
  const quota = read("hosts/shared/llm_quota.js");
  check(quota.includes("!p.workbuddy_gateway"), "WG-05 额度列表不列虚拟 provider");
  const gwSrc = read("hosts/shared/llm_gateway.js");
  check(/catalogSafe[\s\S]{0,900}!p\.workbuddy_gateway/.test(gwSrc), "WG-05 网关目录过滤虚拟 provider");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });