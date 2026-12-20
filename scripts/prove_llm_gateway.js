#!/usr/bin/env node
"use strict";

/**
 * prove_llm_gateway.js — 第 227 轮：标准协议出口 + 多账号会话保持。
 *
 * 契约：
 *   G-01 账号同步：目录 → accounts.json 只存掩码尾 4 位（无明文 key）；ready /
 *        requires_login / requires_official_login 状态如实；坏文件回空。
 *   G-02 会话分诊：429 冷却、401 待重绑、402 余额冷却、5xx 短冷却、400 不冷却；
 *        成功清零；reset 清冷却；过期冷却可清；LRU 轮转；keepalive 计划只给真动作。
 *   G-03 网关配置默认关闭；出口 key 明文只在创建时返回一次，落盘只存 SHA-256 哈希与尾 4 位；
 *        校验/吊销；只绑 127.0.0.1；非回环地址一律拒。
 *   G-04 真回环端到端：/healthz、未授权 401、坏/吊销 key 401、/v1/models 只列可用账号的
 *        已声明模型（待授权/未配置不出现）。
 *   G-05 非流式 /v1/chat/completions：上游收到该 provider 自己的 key 与裸模型名；
 *        回包模型名改回客户端请求的别名；审计不落明文 key / 网关 key / prompt。
 *   G-06 流式（SSE）：逐块转发、模型名改写、[DONE] 收尾、审计 stream:true。
 *   G-07 多账号切换：主账号 429 → 自动按优先规则换下一个账号；主账号进冷却且
 *        下一请求直接跳过；全部冷却 → 503 all_accounts_cooldown + Retry-After。
 *   G-08 错误契约：未知模型 404 model_not_found；待官方授权 503
 *        provider_requires_official_login；缺 messages 400；坏 JSON 400。
 *   G-09 独立限流：每把 key 独立 rate_limit_per_min，超限 429 + Retry-After。
 *   G-10 接线：IPC 域 / preload API / parity 归壳 / 模型中心三段 UI + 三语 i18n +
 *        CSS 仅 token（无裸 hex、无 !important、无 transition: all）/ gate 登记。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const accounts = require("../hosts/shared/llm_accounts");
const gateway = require("../hosts/shared/llm_gateway");
const llmRouter = require("../hosts/shared/llm_router");
const llmSessionImport = require("../hosts/shared/llm_session_import");
const llmAnthropicBridge = require("../hosts/shared/llm_anthropic_bridge");
const llmAgentPresets = require("../hosts/shared/llm_agent_presets");
const llmResponsesBridge = require("../hosts/shared/llm_responses_bridge");
const envLocal = require("../hosts/shared/env_local");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0;
let fail = 0;
const ok = (m) => { pass += 1; console.log("  ✓ " + m); };
const bad = (m, d) => { fail += 1; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 360) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "llm-gateway-"));
const root = (name) => {
  const r = path.join(tmp, name);
  fs.mkdirSync(r, { recursive: true });
  return r;
};

/* ── 本机 stub 上游（只绑 127.0.0.1） ───────────────────────────────── */

function startStub(initialMode) {
  const state = { mode: initialMode || "ok", log: [] };
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = null;
      try { body = JSON.parse(raw); } catch (_) { body = null; }
      state.log.push({ url: req.url, method: req.method, auth: String(req.headers["authorization"] || ""), body });
      const mode = typeof state.mode === "function" ? state.mode(body) : state.mode;
      if (mode === "429") {
        res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "2" });
        res.end(JSON.stringify({ error: { message: "rate limited upstream", type: "rate_limit_error", code: "rate_limit_exceeded" } }));
        return;
      }
      if (mode === "500") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "upstream boom", type: "server_error", code: "upstream_down" } }));
        return;
      }
      if (mode === "empty") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "chatcmpl-empty", object: "chat.completion", model: body && body.model, choices: [] }));
        return;
      }
      if (mode === "tool") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          id: "chatcmpl-tool", object: "chat.completion", created: 1, model: body && body.model,
          choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"深圳\"}" } }] }, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        }));
        return;
      }
      if (body && body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write("data: " + JSON.stringify({ id: "chatcmpl-stream", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "流" }, finish_reason: null }] }) + "\n\n");
        res.write("data: " + JSON.stringify({ id: "chatcmpl-stream", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { content: "式" }, finish_reason: null }] }) + "\n\n");
        res.write("data: " + JSON.stringify({ id: "chatcmpl-stream", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }) + "\n\n");
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        id: "chatcmpl-" + String((body && body.model) || ""),
        object: "chat.completion",
        created: 1,
        model: body && body.model,
        choices: [{ index: 0, message: { role: "assistant", content: "ok-from-" + String((body && body.model) || "") }, finish_reason: "stop" }],
        usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
      }));
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      state.port = srv.address().port;
      state.url = "http://127.0.0.1:" + state.port + "/v1";
      state.close = () => new Promise((r) => { try { srv.close(() => r()); } catch (_) { r(); } });
      resolve(state);
    });
  });
}

function request(port, opts) {
  const o = opts || {};
  const body = o.body !== undefined
    ? (typeof o.body === "string" ? o.body : JSON.stringify(o.body))
    : "";
  return new Promise((resolve, reject) => {
    const headers = Object.assign({}, body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}, o.headers || {});
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: o.path || "/v1/models",
      method: o.method || "GET",
      headers,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { text += c; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function main() {
  /* ================= A. 账号会话层 ================================== */
  {
    const dr = root("accounts");
    const catalog = {
      active: { provider_id: "deepseek", model: "deepseek-chat" },
      providers: [
        { id: "deepseek", label: "DeepSeek", models: ["deepseek-chat"], model: "deepseek-chat", key_env: "BITBOT_LLM_API_KEY", key_configured: true, adapter_kind: "openai_compatible", adapter_status: "ready", auth_mode: "api_key" },
        { id: "qwen", label: "通义千问", models: ["qwen-plus"], model: "qwen-plus", key_env: "BITBOT_LLM_QWEN_API_KEY", key_configured: false, adapter_kind: "openai_compatible", adapter_status: "ready", auth_mode: "api_key" },
        { id: "workbuddy", label: "WorkBuddy", models: ["wb-1"], key_env: "BITBOT_LLM_API_KEY", key_configured: false, adapter_kind: "workbuddy_cloud", adapter_status: "requires_activation", auth_mode: "workbuddy_account" },
        { id: "iflow-local", label: "iFlow", models: ["glm-4.7"], key_env: "BITBOT_LLM_IFLOW_LOCAL_API_KEY", key_configured: true, adapter_kind: "openai_compatible", adapter_status: "ready", auth_mode: "api_key" },
      ],
    };
    const keyOf = (p) => p.id === "deepseek" ? "sk-ds-secret-9876" : p.id === "iflow-local" ? "sk-if-secret-1234" : "";
    const doc = accounts.syncCatalog(dr, catalog, { keyOf, sourceOf: (p) => p.id === "iflow-local" ? "iflow" : "catalog", now: 1000 });
    const disk = fs.readFileSync(accounts.accountsPath(dr), "utf8");
    check(Object.keys(doc.accounts).length === 4, "G-01 目录同步出 4 个账号", Object.keys(doc.accounts));
    check(!disk.includes("sk-ds-secret-9876") && !disk.includes("sk-if-secret-1234"), "G-01 accounts.json 不含明文密钥");
    check(doc.accounts.deepseek.key_tail === "9876" && doc.accounts.deepseek.has_key, "G-01 只留密钥尾 4 位");
    check(accounts.effectiveState(doc.accounts.deepseek, 1000) === "ready", "G-01 有密钥 → ready");
    check(accounts.effectiveState(doc.accounts.qwen, 1000) === "requires_login", "G-01 无密钥 → requires_login");
    check(accounts.effectiveState(doc.accounts.workbuddy, 1000) === "requires_official_login", "G-01 账号型未授权 → requires_official_login（不冒充可用）");
    check(doc.accounts["iflow-local"].source === "iflow", "G-01 本机来源标记保留");

    const view = accounts.publicView(doc, { now: 1000 });
    check(view.accounts.every((a) => !("api_key" in a) && !("key" in a)), "G-01 对外回显无密钥字段");
    check(view.accounts.find((a) => a.id === "deepseek").masked_key === "****9876", "G-01 对外只回掩码");
    check(view.counts.ready === 2 && view.counts.requires_official_login === 1, "G-01 状态计数正确", JSON.stringify(view.counts));

    const up = accounts.recordFailure(dr, "deepseek", { http_status: 429, now: 1000 });
    check(up.state === "cooldown" && up.cooldown_until === 1000 + accounts.RATE_COOLDOWN_MS, "G-02 429 → 冷却 60s", JSON.stringify(up));
    check(accounts.pickReady(accounts.loadAccounts(dr), { provider_id: "deepseek", now: 1500 }) === null, "G-02 冷却期内不被选中");
    check(accounts.pickReady(accounts.loadAccounts(dr), { provider_id: "deepseek", now: 1000 + accounts.RATE_COOLDOWN_MS + 1 }) !== null, "G-02 冷却过期后恢复可选");

    const authFail = accounts.recordFailure(dr, "iflow-local", { http_status: 401, error_code: "invalid_api_key", now: 2000 });
    check(authFail.state === "requires_login" && authFail.reauth_required && authFail.cooldown_until === 0, "G-02 401 → 待重新绑定（无定时冷却）", JSON.stringify(authFail));
    check(accounts.publicView(accounts.loadAccounts(dr), { now: 2000 }).accounts.find((a) => a.id === "iflow-local").state === "requires_login", "G-02 鉴权失败对外如实报 requires_login");
    const reset = accounts.resetAccount(dr, "iflow-local", 2100);
    check(reset && reset.state === "ready", "G-02 用户重试 → 清空 reauth/冷却回到 ready");

    check(accounts.classifyFailure({ http_status: 402 }).kind === "billing", "G-02 402 → 余额冷却分类");
    check(accounts.classifyFailure({ http_status: 503 }).kind === "upstream", "G-02 503 → 上游故障分类");
    check(accounts.classifyFailure({ http_status: 400, error_code: "bad_param" }).kind === "client", "G-02 400 参数错误不冷却账号");
    accounts.recordFailure(dr, "deepseek", { http_status: 400, error_code: "bad_param", now: 70000 });
    check(accounts.effectiveState(accounts.loadAccounts(dr).accounts.deepseek, 70000) === "ready", "G-02 客户端参数错误不让账号失活");

    const succ = accounts.recordSuccess(dr, "deepseek", { now: 80000 });
    check(succ.state === "ready" && succ.failures === 0 && succ.last_ok_at === 80000, "G-02 成功调用清零失败与冷却");

    /* LRU 轮转：同 provider 两个账号 */
    const lruRoot = root("lru");
    accounts.saveAccounts(lruRoot, {
      accounts: {
        "p:a": { id: "p:a", provider_id: "p", label: "A", has_key: true, key_tail: "1111", last_used_at: 100 },
        "p:b": { id: "p:b", provider_id: "p", label: "B", has_key: true, key_tail: "2222", last_used_at: 200 },
      },
    });
    const docLru = accounts.loadAccounts(lruRoot);
    check(accounts.pickReady(docLru, { provider_id: "p", now: 300 }).id === "p:a", "G-02 多账号按最久未用轮转");
    check(accounts.pickReady(docLru, { provider_id: "p", exclude: ["p:a"], now: 300 }).id === "p:b", "G-02 exclude 后轮到下一个账号");

    /* keepalive 计划与过期冷却清理 */
    accounts.recordFailure(dr, "deepseek", { http_status: 429, now: 1000 });
    accounts.recordFailure(dr, "qwen", { http_status: 500, now: 1000 });
    const plan = accounts.keepalivePlan(accounts.loadAccounts(dr), { now: 1000 });
    check(plan.actions.some((a) => a.account_id === "deepseek" && a.op === "wait_cooldown"), "G-02 keepalive 计划含等待冷却");
    check(plan.actions.some((a) => a.account_id === "workbuddy" && a.op === "official_login_required"), "G-02 keepalive 对账号型模型只给「需官方授权」");
    check(plan.actions.some((a) => a.account_id === "qwen" && a.op === "needs_key"), "G-02 没密钥账号给 needs_key 动作");
    accounts.recordFailure(dr, "qwen", { http_status: 503, now: 90000 });
    const cleared = accounts.clearExpiredCooldowns(dr, 90000);
    check(cleared >= 1, "G-02 到期冷却可清理", cleared);

    const badRoot = root("bad");
    fs.mkdirSync(path.dirname(accounts.accountsPath(badRoot)), { recursive: true });
    fs.writeFileSync(accounts.accountsPath(badRoot), "{broken");
    check(Object.keys(accounts.loadAccounts(root("bad")).accounts).length === 0, "G-01 坏 accounts.json 回空不抛");
  }

  /* ================= B. 网关配置 / 密钥 / 回环守卫 =================== */
  let stubA = await startStub("ok");
  let stubB = await startStub("ok");
  try {
    {
      const dr = root("gw-config");
      const cfg0 = gateway.loadConfig(dr);
      check(cfg0.enabled === false && cfg0.keys.length === 0, "G-03 网关默认关闭且无 key");
      const k = gateway.createKey(dr, { label: "工具 A", rate_limit_per_min: 60 });
      check(k.ok && /^bbgw_[0-9a-f]{48}$/.test(k.key) && k.key_tail === "****" + k.key.slice(-4), "G-03 新建 key 回明文一次并带掩码", JSON.stringify({ ok: k.ok, tail: k.key_tail }));
      const rawFile = fs.readFileSync(gateway.gatewayPath(dr), "utf8");
      check(!rawFile.includes(k.key), "G-03 gateway.json 不落明文 key");
      const cfg = gateway.loadConfig(dr);
      check(cfg.keys.length === 1 && cfg.keys[0].hash === gateway.hashKey(k.key) && /^[0-9a-f]{64}$/.test(cfg.keys[0].hash), "G-03 落盘只存 SHA-256 哈希");
      check(gateway.verifyKey(cfg, k.key) && gateway.verifyKey(cfg, k.key).id === k.id, "G-03 正确 key 校验通过");
      check(gateway.verifyKey(cfg, k.key + "x") === null && gateway.verifyKey(cfg, "") === null, "G-03 错误/空 key 校验拒绝");
      const pub = gateway.publicKeys(cfg).map((x) => JSON.stringify(x)).join(" ");
      check(!pub.includes(k.key), "G-03 公开 key 列表不含明文");
      check(gateway.revokeKey(dr, k.id).ok && gateway.verifyKey(gateway.loadConfig(dr), k.key) === null, "G-03 吊销后 key 立即失效");
      check(gateway.revokeKey(dr, "nope").ok === false, "G-03 吊销未知 key 回 ok:false");

      check(gateway.isLoopbackAddress("127.0.0.1") && gateway.isLoopbackAddress("::1") && gateway.isLoopbackAddress("::ffff:127.0.0.1"), "G-03 识别回环地址");
      check(!gateway.isLoopbackAddress("0.0.0.0") && !gateway.isLoopbackAddress("10.0.0.5") && !gateway.isLoopbackAddress("192.168.1.2") && !gateway.isLoopbackAddress(""), "G-03 拒绝非回环地址");

      check(gateway.sanitizeText("Bearer abcdef1234567890 sk-secretkey1234567890") === "Bearer **** ****", "G-03 错误文案脱敏 Bearer / sk-");
      const payload = gateway.buildPayload({ model: "x", messages: [{ role: "user", content: "hi" }], temperature: 0.2, evil: 1, stream: true }, "deepseek-chat", true);
      check(payload.evil === undefined && payload.model === "deepseek-chat" && payload.stream === true && payload.stream_options && payload.stream_options.include_usage === true, "G-03 上游 payload 白名单字段", JSON.stringify(payload));
    }

    const catalogWithStubs = () => ({
      ok: true,
      active: { provider_id: "deepseek", model: "deepseek-chat", label: "DeepSeek" },
      providers: [
        { id: "deepseek", label: "DeepSeek", base_url: stubA.url, model: "deepseek-chat", models: ["deepseek-chat", "deepseek-reasoner"], key_env: "BITBOT_LLM_API_KEY", key_configured: true, adapter_kind: "openai_compatible", adapter_status: "ready", auth_mode: "api_key" },
        { id: "qwen", label: "通义千问", base_url: stubB.url, model: "qwen-plus", models: ["qwen-plus"], key_env: "BITBOT_LLM_QWEN_API_KEY", key_configured: true, adapter_kind: "openai_compatible", adapter_status: "ready", auth_mode: "api_key" },
        { id: "workbuddy", label: "WorkBuddy", base_url: "", model: "wb-1", models: ["wb-1"], key_env: "BITBOT_LLM_API_KEY", key_configured: false, adapter_kind: "workbuddy_cloud", adapter_status: "requires_activation", auth_mode: "workbuddy_account" },
        { id: "minimax", label: "MiniMax", base_url: stubB.url, model: "MiniMax-M3.1-Flash", models: ["MiniMax-M3.1-Flash"], key_env: "BITBOT_LLM_MINIMAX_API_KEY", key_configured: false, adapter_kind: "openai_compatible", adapter_status: "ready", auth_mode: "api_key" },
      ],
    });
    const authFor = (p) => {
      if (p.id === "deepseek") return { api_key: "sk-ds-test-1111", base_url: stubA.url };
      if (p.id === "qwen") return { api_key: "sk-qw-test-2222", base_url: stubB.url };
      return { api_key: "", base_url: p.base_url || "" };
    };
    const makeGw = (dr) => gateway.createGateway({
      dataRoot: dr,
      catalog: catalogWithStubs,
      authFor,
      sourceOf: (p) => p.id === "deepseek" ? "catalog" : "catalog",
    });

    /* ---- B1 端到端：模型列表 / 非流式 / 流式 / 审计 ---- */
    {
      const dr = root("gw-e2e");
      const gw = makeGw(dr);
      const k = gateway.createKey(dr, { label: "e2e", rate_limit_per_min: 100 });
      const st0 = gw.status();
      check(st0.ok && st0.running === false && st0.bind === "127.0.0.1", "G-03 未启动时 status.running=false，绑定声明 127.0.0.1");

      const st = await gw.start({});
      check(st.running === true && st.port > 0 && st.url === "http://127.0.0.1:" + st.port + "/v1" && st.bind === "127.0.0.1", "G-04 显式 start 后绑定回环临时端口", JSON.stringify({ port: st.port, url: st.url }));
      const port = st.port;
      const auth = { Authorization: "Bearer " + k.key };

      const health = await request(port, { path: "/healthz" });
      check(health.status === 200 && health.json && health.json.ok && health.json.service === "bitbot-llm-gateway", "G-04 /healthz 可用且不泄露数据");

      const noAuth = await request(port, { path: "/v1/models" });
      check(noAuth.status === 401 && noAuth.json && noAuth.json.error.code === "invalid_api_key", "G-04 未带 key → 401 invalid_api_key", JSON.stringify(noAuth.json));
      const badKey = await request(port, { path: "/v1/models", headers: { Authorization: "Bearer bbgw_wrong" } });
      check(badKey.status === 401, "G-04 错误 key → 401");

      const models = await request(port, { path: "/v1/models", headers: auth });
      check(models.status === 200 && models.json && models.json.object === "list" && Array.isArray(models.json.data), "G-04 /v1/models 返回 OpenAI list 形状");
      const ids = (models.json.data || []).map((m) => m.id);
      check(ids.includes("deepseek/deepseek-chat") && ids.includes("deepseek/deepseek-reasoner") && ids.includes("qwen/qwen-plus"), "G-04 只列可用账号的已声明模型", ids.join(","));
      check(!ids.some((id) => id.startsWith("workbuddy/")) && !ids.some((id) => id.startsWith("minimax/")), "G-04 待授权/未配置 provider 不出现在出口清单", ids.join(","));

      const xkey = await request(port, { path: "/v1/models", headers: { "x-api-key": k.key } });
      check(xkey.status === 200, "G-04 支持 x-api-key 认证 header");

      const before = stubA.log.length;
      const chat = await request(port, {
        method: "POST",
        path: "/v1/chat/completions",
        headers: auth,
        body: { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "private prompt phrase" }], temperature: 0.1 },
      });
      check(chat.status === 200 && chat.json && chat.json.model === "deepseek/deepseek-chat", "G-05 非流式回包模型名改回请求别名", JSON.stringify(chat.json && chat.json.error));
      check(chat.json.choices && chat.json.choices[0].message.content === "ok-from-deepseek-chat", "G-05 非流式回包内容来自上游");
      check(String(chat.headers["x-bitbot-provider"] || "") === "deepseek" && String(chat.headers["x-bitbot-model"] || "") === "deepseek-chat", "G-05 响应头标明实际 provider / 上游模型名");
      const upReq = stubA.log[before];
      check(upReq && upReq.auth === "Bearer sk-ds-test-1111" && upReq.body.model === "deepseek-chat" && upReq.url === "/v1/chat/completions", "G-05 上游收到该 provider 自己的 key 与裸模型名", JSON.stringify(upReq && { auth: upReq.auth, model: upReq.body && upReq.body.model }));
      check(upReq && upReq.body.messages && upReq.body.messages[0].content === "private prompt phrase", "G-05 消息原样转发给上游");

      const stream = await request(port, {
        method: "POST",
        path: "/v1/chat/completions",
        headers: auth,
        body: { model: "qwen/qwen-plus", messages: [{ role: "user", content: "hi" }], stream: true },
      });
      check(stream.status === 200 && /text\/event-stream/.test(String(stream.headers["content-type"] || "")), "G-06 流式响应是 SSE");
      check(stream.text.includes("data: [DONE]"), "G-06 SSE 以 [DONE] 收尾");
      check(stream.text.includes('"model":"qwen/qwen-plus"'), "G-06 SSE 每块模型名改回请求别名", stream.text.slice(0, 240));
      check(stream.text.includes("流") && stream.text.includes("式"), "G-06 流式内容块逐块转发");

      const auditFile = gateway.auditPath(dr);
      const auditText = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, "utf8") : "";
      const lines = auditText.trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
      check(lines.some((l) => l.ok === true && l.model === "deepseek/deepseek-chat" && l.key_id === k.id), "G-05 审计记录了元数据");
      check(lines.some((l) => l.stream === true && l.ok === true && l.model === "qwen/qwen-plus"), "G-06 流式审计 stream:true ok:true");
      check(!auditText.includes(k.key) && !auditText.includes("sk-ds-test-1111") && !auditText.includes("private prompt phrase"), "G-05 审计不含明文 key / 网关 key / prompt");

      const stRun = gw.status();
      check(stRun.running && stRun.keys.every((x) => !("key" in x) && !("hash" in x)) && stRun.stats.ok >= 2, "G-04 status 不暴露 key/hash 且计数成功调用");

      const stopped = await gw.stop();
      check(stopped.running === false && gateway.loadConfig(dr).enabled === false, "G-03 stop 后关闭并落盘 enabled:false");
    }

    /* ---- B2 多账号切换 / 冷却 / 全冷却 ---- */
    {
      const dr = root("gw-failover");
      llmRouter.saveRouting(dr, { version: 1, profiles: { default: ["qwen::qwen-plus"], cheap: [], quality: [] } });
      stubA.mode = "429";
      stubB.mode = "ok";
      const gw = makeGw(dr);
      const k = gateway.createKey(dr, { label: "failover", rate_limit_per_min: 100 });
      const st = await gw.start({});
      const port = st.port;
      const auth = { Authorization: "Bearer " + k.key };

      const beforeA = stubA.log.length;
      const beforeB = stubB.log.length;
      const r1 = await request(port, {
        method: "POST",
        path: "/v1/chat/completions",
        headers: auth,
        body: { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] },
      });
      check(r1.status === 200 && r1.json && r1.json.choices[0].message.content === "ok-from-qwen-plus", "G-07 主账号 429 时按优先规则换下一个账号成功", JSON.stringify(r1.json && r1.json.error));
      check(String(r1.headers["x-bitbot-provider"] || "") === "qwen", "G-07 切换后响应头如实标出实际 provider");
      check(stubA.log.length === beforeA + 1 && stubB.log.length === beforeB + 1, "G-07 两个账号各被尝试一次");
      const acctDoc = accounts.loadAccounts(dr);
      check(acctDoc.accounts.deepseek.cooldown_until > Date.now(), "G-07 429 主账号记入冷却");
      check(acctDoc.accounts.qwen.last_ok_at > 0 && acctDoc.accounts.qwen.failures === 0, "G-07 成功的账号记录 last_ok_at");

      const beforeA2 = stubA.log.length;
      const r2 = await request(port, {
        method: "POST",
        path: "/v1/chat/completions",
        headers: auth,
        body: { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi again" }] },
      });
      check(r2.status === 200 && stubA.log.length === beforeA2, "G-07 冷却中的账号下一请求直接跳过（不再打上游）", { status: r2.status, calls: stubA.log.length - beforeA2 });

      accounts.recordFailure(dr, "qwen", { http_status: 429, now: Date.now() });
      const r3 = await request(port, {
        method: "POST",
        path: "/v1/chat/completions",
        headers: auth,
        body: { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] },
      });
      check(r3.status === 503 && r3.json && r3.json.error.code === "all_accounts_cooldown" && r3.headers["retry-after"], "G-07 全部冷却 → 503 all_accounts_cooldown + Retry-After", JSON.stringify(r3.json));
      await gw.stop();
      stubA.mode = "ok";
    }

    /* ---- B3 错误契约 / 限流 ---- */
    {
      const dr = root("gw-errors");
      const gw = makeGw(dr);
      const k = gateway.createKey(dr, { label: "err", rate_limit_per_min: 100 });
      const st = await gw.start({});
      const port = st.port;
      const auth = { Authorization: "Bearer " + k.key };

      const unknown = await request(port, {
        method: "POST", path: "/v1/chat/completions", headers: auth,
        body: { model: "ghost/nope-1", messages: [{ role: "user", content: "hi" }] },
      });
      check(unknown.status === 404 && unknown.json && unknown.json.error.code === "model_not_found", "G-08 未知模型 → 404 model_not_found", JSON.stringify(unknown.json));

      const wb = await request(port, {
        method: "POST", path: "/v1/chat/completions", headers: auth,
        body: { model: "workbuddy/wb-1", messages: [{ role: "user", content: "hi" }] },
      });
      check(wb.status === 503 && wb.json && wb.json.error.code === "provider_requires_official_login", "G-08 账号型模型未授权 → 503 provider_requires_official_login", JSON.stringify(wb.json));

      const nomodel = await request(port, {
        method: "POST", path: "/v1/chat/completions", headers: auth,
        body: { messages: [{ role: "user", content: "hi" }] },
      });
      check(nomodel.status === 400 && nomodel.json && nomodel.json.error.code === "model_required", "G-08 缺 model → 400 model_required");

      const nomsg = await request(port, {
        method: "POST", path: "/v1/chat/completions", headers: auth,
        body: { model: "deepseek/deepseek-chat", messages: [] },
      });
      check(nomsg.status === 400 && nomsg.json && nomsg.json.error.code === "messages_required", "G-08 空 messages → 400 messages_required");

      const badjson = await request(port, {
        method: "POST", path: "/v1/chat/completions", headers: auth, body: "{not json",
      });
      check(badjson.status === 400 && badjson.json && badjson.json.error.code === "invalid_json", "G-08 坏 JSON → 400 invalid_json");

      const rlKey = gateway.createKey(dr, { label: "rl", rate_limit_per_min: 1 });
      const rlAuth = { Authorization: "Bearer " + rlKey.key };
      const first = await request(port, { path: "/v1/models", headers: rlAuth });
      const second = await request(port, { path: "/v1/models", headers: rlAuth });
      check(first.status === 200 && second.status === 429 && second.json.error.code === "rate_limit_exceeded" && Number(second.headers["retry-after"]) >= 1, "G-09 每 key 独立限流：第 2 次 429 + Retry-After", { first: first.status, second: second.status, ra: second.headers["retry-after"] });
      const otherKey = await request(port, { path: "/v1/models", headers: auth });
      check(otherKey.status === 200, "G-09 限流互不串 key");

      const acct = await request(port, {
        method: "POST", path: "/v1/chat/completions", headers: auth,
        body: { model: "qwen/qwen-plus", messages: [{ role: "user", content: "hi" }] },
      });
      check(acct.status === 200, "G-09 限流后其它 key 仍可正常调用");
      await gw.stop();
    }

    /* ---- B4 第 253 轮：Anthropic /v1/messages + 路由别名 + 账号路由降级 ---- */
    {
      const dr = root("gw-anthropic");
      const gw = makeGw(dr);
      const k = gateway.createKey(dr, { label: "agent-share", rate_limit_per_min: 100 });
      const st = await gw.start({});
      const port = st.port;
      const aauth = { "x-api-key": k.key, "anthropic-version": "2023-06-01" };

      const models = await request(port, { path: "/v1/models", headers: aauth });
      const ids = ((models.json && models.json.data) || []).map((m) => m.id);
      check(ids.includes("default") && ids.includes("cheap") && ids.includes("quality"), "G-13 /v1/models 暴露账号路由别名 default/cheap/quality", ids.join(","));
      const alias = ((models.json && models.json.data) || []).find((m) => m.id === "default");
      check(alias && alias.owned_by === "bitbot" && alias.routing_profile === "default", "G-13 别名标明 owned_by=bitbot 与 routing_profile");

      const un = await request(port, { method: "POST", path: "/v1/messages", body: { model: "default", messages: [{ role: "user", content: "hi" }] } });
      check(un.status === 401 && un.json && un.json.type === "error" && un.json.error.type === "authentication_error", "G-13 /v1/messages 未带 key → Anthropic 错误体 401", JSON.stringify(un.json));
      const bad = await request(port, { method: "POST", path: "/v1/messages", headers: aauth, body: { model: "default", messages: [] } });
      check(bad.status === 400 && bad.json && bad.json.type === "error" && bad.json.error.type === "invalid_request_error", "G-13 空 messages → Anthropic 400 invalid_request_error", JSON.stringify(bad.json));

      const before = stubA.log.length;
      const msg = await request(port, {
        method: "POST", path: "/v1/messages", headers: aauth,
        body: {
          model: "default", max_tokens: 64, system: [{ type: "text", text: "be brief" }],
          messages: [{ role: "user", content: [{ type: "text", text: "你好" }] }],
        },
      });
      check(msg.status === 200 && msg.json && msg.json.type === "message" && msg.json.role === "assistant", "G-13 /v1/messages 非流式返回 Anthropic message", JSON.stringify(msg.json && msg.json.error));
      check(msg.json.model === "default" && msg.json.content[0].type === "text" && msg.json.content[0].text === "ok-from-deepseek-chat" && msg.json.stop_reason === "end_turn", "G-13 Anthropic 回包模型回显别名/文本/end_turn", JSON.stringify(msg.json));
      check(msg.json.usage && msg.json.usage.input_tokens === 2 && msg.json.usage.output_tokens === 2, "G-13 usage 映射 input_tokens/output_tokens");
      check(String(msg.headers["x-bitbot-provider"] || "") === "deepseek" && String(msg.headers["x-bitbot-model"] || "") === "deepseek-chat", "G-13 路由别名 default 走账号池当前账号并标响应头");
      const up = stubA.log[before];
      check(up && up.body.messages[0].role === "system" && up.body.messages[0].content === "be brief" && up.body.messages[1].content === "你好" && up.body.max_tokens === 64, "G-13 上游收到转译后的 system/user/max_tokens", JSON.stringify(up && up.body));

      const streamR = await request(port, {
        method: "POST", path: "/v1/messages", headers: aauth,
        body: { model: "default", max_tokens: 32, stream: true, messages: [{ role: "user", content: "hi stream" }] },
      });
      check(streamR.status === 200 && /text\/event-stream/.test(String(streamR.headers["content-type"] || "")), "G-13 /v1/messages stream 返回 SSE");
      check(streamR.text.includes("event: message_start") && streamR.text.includes("event: content_block_delta") && streamR.text.includes('"type":"text_delta","text":"流"') && streamR.text.includes("event: message_stop"), "G-13 Anthropic SSE 事件链完整（message_start → text_delta → message_stop）", streamR.text.slice(0, 260));
      check(streamR.text.includes('"stop_reason":"end_turn"') && !streamR.text.includes("[DONE]"), "G-13 Anthropic 流以 message_delta end_turn 收尾、不混入 OpenAI [DONE]");

      stubA.mode = "tool";
      const toolR = await request(port, {
        method: "POST", path: "/v1/messages", headers: aauth,
        body: {
          model: "deepseek/deepseek-chat", max_tokens: 64,
          tools: [{ name: "get_weather", description: "查询天气", input_schema: { type: "object", properties: { city: { type: "string" } } } }],
          tool_choice: { type: "auto" },
          messages: [{ role: "user", content: "深圳天气？" }],
        },
      });
      stubA.mode = "ok";
      const tu = toolR.json && Array.isArray(toolR.json.content) ? toolR.json.content.find((b) => b.type === "tool_use") : null;
      check(toolR.status === 200 && toolR.json.stop_reason === "tool_use" && tu && tu.name === "get_weather" && tu.input.city === "深圳", "G-13 OpenAI tool_calls 转回 Anthropic tool_use（含 input）", JSON.stringify(toolR.json));
      const upTool = stubA.log[stubA.log.length - 1];
      check(upTool && Array.isArray(upTool.body.tools) && upTool.body.tools[0].function.name === "get_weather" && upTool.body.tool_choice === "auto", "G-13 Anthropic tools/tool_choice 转成 OpenAI function 工具");

      const cnt = await request(port, { method: "POST", path: "/v1/messages/count_tokens", headers: aauth, body: { model: "default", messages: [{ role: "user", content: "你好" }] } });
      check(cnt.status === 200 && cnt.json && cnt.json.input_tokens > 0, "G-13 /v1/messages/count_tokens 回估算 input_tokens");
      const cntBad = await request(port, { method: "POST", path: "/v1/messages/count_tokens", headers: aauth, body: { model: "default", messages: [] } });
      check(cntBad.status === 400 && cntBad.json && cntBad.json.type === "error", "G-13 count_tokens 空 messages → Anthropic 400");

      const auditText = fs.existsSync(gateway.auditPath(dr)) ? fs.readFileSync(gateway.auditPath(dr), "utf8") : "";
      check(auditText.includes('"model":"default"') && !auditText.includes(k.key) && !auditText.includes("深圳天气"), "G-13 /v1/messages 走同一审计且不含明文 key/prompt");

      /* Codex CLI 需要的 Responses API：非流式 / 流式 / 工具调用 */
      const oauth = { Authorization: "Bearer " + k.key };
      const beforeR = stubA.log.length;
      const rresp = await request(port, {
        method: "POST", path: "/v1/responses", headers: oauth,
        body: {
          model: "default", instructions: "be brief",
          input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello codex" }] }],
          tools: [{ type: "function", name: "exec_command", description: "run", parameters: { type: "object", properties: { cmd: { type: "string" } } } }],
          tool_choice: "auto", max_output_tokens: 77, stream: false,
        },
      });
      check(rresp.status === 200 && rresp.json && rresp.json.object === "response" && rresp.json.status === "completed", "G-16 /v1/responses 非流式返回 Responses 对象", JSON.stringify(rresp.json && rresp.json.error));
      const rmsg = rresp.json && Array.isArray(rresp.json.output) ? rresp.json.output.find((o) => o.type === "message") : null;
      check(rmsg && rmsg.content[0].type === "output_text" && rmsg.content[0].text === "ok-from-deepseek-chat" && rresp.json.usage.input_tokens === 2, "G-16 Responses output_text 与 usage 映射", JSON.stringify(rresp.json));
      const upR = stubA.log[beforeR];
      check(upR && upR.body.messages[0].role === "system" && upR.body.messages[0].content === "be brief" && upR.body.messages[1].content === "hello codex" && upR.body.tools[0].function.name === "exec_command" && upR.body.max_tokens === 77, "G-16 Responses instructions/input/tools/max_output_tokens 转成 Chat 请求", JSON.stringify(upR && upR.body));

      const rstream = await request(port, {
        method: "POST", path: "/v1/responses", headers: oauth,
        body: { model: "default", input: "hi stream", stream: true },
      });
      check(rstream.status === 200 && rstream.text.includes("event: response.created") && rstream.text.includes("event: response.output_text.delta") && rstream.text.includes('"delta":"流"') && rstream.text.includes("event: response.completed"), "G-16 Responses SSE 事件链完整（created → output_text.delta → completed）", rstream.text.slice(0, 260));

      stubA.mode = "tool";
      const rtool = await request(port, {
        method: "POST", path: "/v1/responses", headers: oauth,
        body: { model: "deepseek/deepseek-chat", input: "run ls", tools: [{ type: "function", name: "exec_command", parameters: { type: "object", properties: {} } }] },
      });
      stubA.mode = "ok";
      const fcall = rtool.json && Array.isArray(rtool.json.output) ? rtool.json.output.find((o) => o.type === "function_call") : null;
      check(rtool.status === 200 && fcall && fcall.call_id === "call_1" && fcall.name === "get_weather" && JSON.parse(fcall.arguments).city === "深圳", "G-16 Chat tool_calls 转回 Responses function_call", JSON.stringify(rtool.json));
      check((await request(port, { method: "POST", path: "/v1/responses", headers: oauth, body: { input: "hi" } })).status === 400, "G-16 Responses 缺 model 拒绝");
      await gw.stop();
    }
  } finally {
    await stubA.close();
    await stubB.close();
  }

  /* ================= C. 接线契约（静态） ============================= */
  {
    const ipc = read("hosts/desktop/ipc/llm_gateway.js");
    check(ipc.includes('ipcMain.handle("bitbot:llm:gateway"') && ipc.includes('ipcMain.handle("bitbot:llm:accounts"'), "G-10 IPC 域注册两个通道");
    check(/op === "start"/.test(ipc) && /op === "stop"/.test(ipc) && /op === "createKey"/.test(ipc) && /op === "revokeKey"/.test(ipc), "G-10 网关动作齐全");
    check(ipc.includes("llmAccounts.resetAccount") && ipc.includes("gw.refreshAccounts"), "G-10 账号动作（刷新/重试）接线");
    check(/register\s*\(\s*ctx\s*\)\s*\{/.test(ipc) && ipc.includes("module.exports = { register }"), "G-10 域文件导出 register(ctx)（可被自动装配）");

    const preload = read("hosts/desktop/preload.js");
    check(preload.includes('llmGateway: (payload) => invoke("bitbot:llm:gateway"') && preload.includes('llmAccounts: (payload) => invoke("bitbot:llm:accounts"'), "G-10 preload API 接线");
    const parity = read("scripts/prove_runtime_parity.js");
    check(/SHELL_ONLY[\s\S]*llmGateway:/.test(parity) && /SHELL_ONLY[\s\S]*llmAccounts:/.test(parity), "G-10 parity 归壳清单登记（桌面本机网关/会话）");

    const mc = read("hosts/desktop/features/model_center.js");
    ["buildGateway", "loadGateway", "loadAccounts", "gwCall", "resetAccount", "paintGateway", "mcGwTitle", "llmGateway", "llmAccounts", "mcGwKeyOnce", "mcGwAcctTitle"].forEach((n) => {
      check(mc.includes(n), "G-10 模型中心包含 " + n);
    });
    const css = read("hosts/desktop/features/model_center.css");
    check(css.includes(".mc-gw-key") && css.includes(".mc-gw-acct") && css.includes(".mc-gw-newkey"), "G-10 模型中心 CSS 有出口/会话段");
    const cssNoC = css.replace(/\/\*[\s\S]*?\*\//g, "");
    check((cssNoC.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length === 0, "G-10 model_center.css 无裸 hex");
    check(!/!important/.test(cssNoC), "G-10 model_center.css 无 !important");
    check(!/transition\s*:\s*all/.test(cssNoC), "G-10 model_center.css 无 transition: all");

    const dict = read("hosts/desktop/i18n_dict.js");
    ["mcGwTitle", "mcGwSub", "mcGwStart", "mcGwStop", "mcGwRunning", "mcGwStopped", "mcGwKeyOnce", "mcGwKeyCreated", "mcGwAcctTitle", "mcGwAcctSub", "mcGwStateReady", "mcGwStateCooldown", "mcGwStateRequiresLogin", "mcGwStateOfficial", "mcGwReset", "mcGwOpFail"].forEach((key) => {
      const n = (dict.match(new RegExp("\\b" + key + ":", "g")) || []).length;
      check(n === 3, "G-10 三语键 " + key + "（3 处）", n);
    });
    check(/model_center\.css\?v=20261229d/.test(read("hosts/desktop/index.html")), "G-10 index.html 已 bump model_center.css 版本");

    check(/prove_llm_gateway:\s*"prove_llm_gateway\.js"/.test(read("scripts/gate.js")), "G-10 gate.js 已登记 prove_llm_gateway");
    let tiers = null;
    try { tiers = JSON.parse(read("scripts/gate_tiers.json")); } catch (_) { tiers = null; }
    check(Boolean(tiers && Array.isArray(tiers.gates) && tiers.gates.some((g) => g && g.file === "prove_llm_gateway.js")), "G-10 gate_tiers.json 已登记本门");
  }

  /* ================= D. 个人实验模式 · 会话凭据导入 =================== */
  {
    const dr = root("exp");
    check(llmSessionImport.loadExperimental(dr).enabled === false, "G-11 实验模式默认关闭");
    const noRisk = llmSessionImport.enableExperimental(dr, {});
    check(noRisk.ok === false && noRisk.error_code === "risk_not_accepted" && llmSessionImport.loadExperimental(dr).enabled === false, "G-11 未确认风险不能启用");
    const en = llmSessionImport.enableExperimental(dr, { acceptRisk: true, now: 1000 });
    check(en.ok && llmSessionImport.loadExperimental(dr).enabled === true && llmSessionImport.loadExperimental(dr).risk_accepted_at === 1000, "G-11 显式确认后启用并记风险确认时间");

    const bads = [
      [{ base_url: "", model: "m", token: "tok-12345" }, "base_url_required"],
      [{ base_url: "ftp://x/v1", model: "m", token: "tok-12345" }, "invalid_base_url_protocol"],
      [{ base_url: "https://u:p@x/v1", model: "m", token: "tok-12345" }, "base_url_has_credentials"],
      [{ base_url: "https://x/v1", model: "", token: "tok-12345" }, "model_required"],
      [{ base_url: "https://x/v1", model: "m", token: "" }, "token_required"],
      [{ base_url: "https://x/v1", model: "m", token: "abc" }, "token_too_short"],
      [{ base_url: "https://x/v1", model: "m", token: "tok-12345\r\nX: y" }, "token_invalid"],
      [{ base_url: "https://x/v1", model: "m", token: "tok-12345", auth_style: "cookie" }, "unsupported_auth_style"],
    ];
    for (const [inp, code] of bads) {
      const r = llmSessionImport.validateImportInput(inp);
      check(!r.ok && r.error_code === code, "G-11 拒绝非法输入 " + code, JSON.stringify(r));
    }
    const v = llmSessionImport.validateImportInput({ label: "我的 WorkBuddy", base_url: "https://example.test/v1/", model: "m1", models: "m2,m1", token: "tok-abcdef-1234" });
    check(v.ok && v.value.base_url === "https://example.test/v1" && v.value.models.join(",") === "m1,m2", "G-11 合法输入归一 base_url 与模型去重", JSON.stringify(v));

    const prepared = llmSessionImport.prepareImport(dr, { label: "我的 WorkBuddy", base_url: "https://example.test/v1/", model: "m1", token: "tok-abcdef-1234" }, { existingProviderIds: [], now: 2000 });
    check(prepared.ok && /^session-/.test(prepared.provider.id), "G-11 导入生成普通 provider id", prepared.provider && prepared.provider.id);
    check(prepared.provider.env_key === prepared.record.env_key && envLocal.isAllowedSecretKey(prepared.provider.env_key), "G-11 生成 env_key 在白名单命名空间内", prepared.provider.env_key);
    check(prepared.provider.api_key === "tok-abcdef-1234" && prepared.record.key_tail === "1234" && !("api_key" in prepared.record), "G-11 provider 带 token 但记录只留尾 4 位");
    check(prepared.record.models.join(",") === "m1" && prepared.provider.base_url === "https://example.test/v1", "G-11 provider 端点/模型就绪");

    llmSessionImport.recordImport(dr, prepared.record);
    const raw = fs.readFileSync(llmSessionImport.importsPath(dr), "utf8");
    check(!raw.includes("tok-abcdef-1234") && raw.includes("1234"), "G-11 session_imports.json 不含 token 明文");
    const list = llmSessionImport.listImports(dr);
    check(list.length === 1 && list[0].masked_key === "****1234" && !("api_key" in list[0]) && !("token" in list[0]), "G-11 列表只回掩码");

    llmSessionImport.disableExperimental(dr);
    const blocked = llmSessionImport.prepareImport(dr, { base_url: "https://example.test/v1", model: "m1", token: "tok-abcdef-1234" });
    check(!blocked.ok && blocked.error_code === "experimental_disabled", "G-11 关闭后不能新增导入");

    const removed = llmSessionImport.removeImport(dr, prepared.record.id);
    check(removed.ok && llmSessionImport.listImports(dr).length === 0, "G-11 移除导入记录");
    check(llmSessionImport.removeImport(dr, "nope").ok === false, "G-11 移除不存在记录回 ok:false");

    const ipc = read("hosts/desktop/ipc/llm_session.js");
    check(ipc.includes('ipcMain.handle("bitbot:llm:experimental"') && ipc.includes("module.exports = { register }"), "G-11 IPC 域注册实验模式通道并可装配");
    check(ipc.includes("accept_risk === true") && ipc.includes("removeProviderRow") && ipc.includes("upsertEnvLocal"), "G-11 IPC 强制风险确认、移除时清 provider/.env.local");
    const preload = read("hosts/desktop/preload.js");
    check(preload.includes('llmExperimental: (payload) => invoke("bitbot:llm:experimental"'), "G-11 preload API 接线");
    const parity = read("scripts/prove_runtime_parity.js");
    check(/SHELL_ONLY[\s\S]*llmExperimental:/.test(parity), "G-11 parity 归壳登记");
    const mc = read("hosts/desktop/features/model_center.js");
    ["buildExperimental", "loadExperimental", "paintExperimental", "expCall", "mcExpRisk", "llmExperimental", "mcExpImport"].forEach((n) => {
      check(mc.includes(n), "G-11 模型中心包含 " + n);
    });
    const css = read("hosts/desktop/features/model_center.css");
    check(css.includes(".mc-exp-warn") && css.includes(".mc-exp-form") && css.includes(".mc-exp-import"), "G-11 CSS 含实验模式段");
    const cssNoC = css.replace(/\/\*[\s\S]*?\*\//g, "");
    check((cssNoC.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length === 0 && !/!important/.test(cssNoC), "G-11 CSS 仅 token、无 !important");
    const dict = read("hosts/desktop/i18n_dict.js");
    ["mcExpTitle", "mcExpRisk", "mcExpEnable", "mcExpImport", "mcExpImportOk", "mcExpImportFail", "mcExpRemove", "mcExpNote"].forEach((k) => {
      const n = (dict.match(new RegExp("\\b" + k + ":", "g")) || []).length;
      check(n === 3, "G-11 三语键 " + k + "（3 处）", n);
    });
  }

  /* ================= E. 切到自定义/导入 provider 不被全局 env 拽走 ======== */
  {
    const hostFfi = require("../hosts/shared/host_ffi");
    const dr = root("resolve");
    fs.mkdirSync(path.join(dr, "llm"), { recursive: true });
    fs.writeFileSync(path.join(dr, "llm", "providers.json"), JSON.stringify({
      version: 1,
      default_provider: "deepseek",
      providers: [
        { id: "deepseek", label: "DeepSeek", base_url: "https://api.deepseek.com/v1", model: "deepseek-chat", models: ["deepseek-chat"], env_key: "BITBOT_LLM_API_KEY", env_base: "BITBOT_LLM_BASE_URL", env_model: "BITBOT_LLM_MODEL" },
        { id: "session-demo-abc123", label: "demo", base_url: "http://127.0.0.1:9/v1", model: "m-local", models: ["m-local"], env_key: "BITBOT_LLM_SESSION_DEMO_ABC123_API_KEY", env_base: "", env_model: "", adapter_kind: "openai_compatible", custom: true },
      ],
    }, null, 2));
    fs.writeFileSync(path.join(dr, "llm", "active.json"), JSON.stringify({ provider_id: "session-demo-abc123", model: "m-local", base_url: "http://127.0.0.1:9/v1" }));
    const keys = ["BITBOT_LLM_PROVIDER", "BITBOT_LLM_BASE_URL", "BITBOT_LLM_MODEL", "BITBOT_LLM_API_KEY", "BITBOT_LLM_SESSION_DEMO_ABC123_API_KEY"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      process.env.BITBOT_LLM_PROVIDER = "session-demo-abc123";
      process.env.BITBOT_LLM_BASE_URL = "https://api.deepseek.com/v1";
      process.env.BITBOT_LLM_MODEL = "deepseek-chat";
      process.env.BITBOT_LLM_API_KEY = "sk-global-deepseek";
      process.env.BITBOT_LLM_SESSION_DEMO_ABC123_API_KEY = "sk-session-token";
      const ffi = hostFfi.createHostFfi(ROOT, { dataRoot: dr });
      const cfg = ffi.resolveLlmConfig();
      check(cfg.provider_id === "session-demo-abc123" && cfg.base_url === "http://127.0.0.1:9/v1" && cfg.model === "m-local", "G-12 导入/自定义 provider 不被全局 BITBOT_LLM_BASE_URL/MODEL 拽回 deepseek", JSON.stringify({ p: cfg.provider_id, b: cfg.base_url, m: cfg.model }));
      check(cfg.api_key === "sk-session-token" && cfg.key_source === "env", "G-12 用 provider 自己的 env_key，不借用全局 key", cfg.key_source + "/" + cfg.api_key);
      process.env.BITBOT_LLM_PROVIDER = "deepseek";
      const cfg2 = ffi.resolveLlmConfig();
      check(cfg2.provider_id === "deepseek" && cfg2.base_url === "https://api.deepseek.com/v1" && cfg2.model === "deepseek-chat" && cfg2.api_key === "sk-global-deepseek", "G-12 全局 BITBOT_LLM_* 仍只服务 default provider（deepseek 行为不变）", JSON.stringify({ p: cfg2.provider_id, b: cfg2.base_url, m: cfg2.model }));
    } finally {
      for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
  }

  /* ================= F. 第 253 轮：协议转译单元 + 本地 Agent 接入预设 ======== */
  {
    const conv = llmAnthropicBridge.toOpenAIRequest({
      model: "default", max_tokens: 64, system: [{ type: "text", text: "be brief" }],
      stop_sequences: ["END"], temperature: 0.2,
      tools: [{ name: "get_weather", description: "w", input_schema: { type: "object", properties: { city: { type: "string" } } } }],
      tool_choice: { type: "tool", name: "get_weather" },
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "text", text: "checking" }, { type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "深圳" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "sunny" }] }, { type: "text", text: "thanks" }] },
      ],
    });
    check(conv.ok && conv.model === "default", "G-14 toOpenAIRequest 合法请求通过并回显模型");
    const ms = conv.body && conv.body.messages;
    check(conv.body.max_tokens === 64 && conv.body.stop[0] === "END" && conv.body.temperature === 0.2, "G-14 max_tokens/stop_sequences/temperature 透传");
    check(ms && ms[0].role === "system" && ms[0].content === "be brief" && ms[1].role === "user" && ms[1].content === "hi", "G-14 system 块与首条 user 映射");
    check(ms && ms[2].role === "assistant" && ms[2].tool_calls[0].id === "toolu_1" && ms[2].tool_calls[0].function.name === "get_weather" && JSON.parse(ms[2].tool_calls[0].function.arguments).city === "深圳", "G-14 assistant tool_use → OpenAI tool_calls");
    check(ms && ms[3].role === "tool" && ms[3].tool_call_id === "toolu_1" && ms[3].content === "sunny" && ms[4].role === "user" && ms[4].content === "thanks", "G-14 user tool_result → role:tool，后随文本仍为 user");
    check(conv.body.tools[0].type === "function" && conv.body.tools[0].function.parameters.properties.city.type === "string" && conv.body.tool_choice.function.name === "get_weather", "G-14 tools/input_schema/tool_choice 映射");
    check(!llmAnthropicBridge.toOpenAIRequest({ model: "", messages: [{ role: "user", content: "x" }] }).ok && !llmAnthropicBridge.toOpenAIRequest({ model: "default", messages: [] }).ok, "G-14 缺 model / 空 messages 拒绝");

    const msg = llmAnthropicBridge.toAnthropicResponse({ id: "chatcmpl-abc", choices: [{ message: { role: "assistant", content: "你好" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } }, "default");
    check(msg.type === "message" && msg.role === "assistant" && msg.model === "default" && msg.id === "msg_abc" && msg.content[0].text === "你好" && msg.stop_reason === "end_turn" && msg.usage.input_tokens === 5 && msg.usage.output_tokens === 3, "G-14 toAnthropicResponse 文本/usage/stop_reason 映射", JSON.stringify(msg));
    const toolMsg = llmAnthropicBridge.toAnthropicResponse({ id: "x", choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"深圳\"}" } }] }, finish_reason: "tool_calls" }] }, "default");
    check(toolMsg.stop_reason === "tool_use" && toolMsg.content[0].type === "tool_use" && toolMsg.content[0].id === "call_1" && toolMsg.content[0].input.city === "深圳", "G-14 toAnthropicResponse tool_calls → tool_use 块");

    const enc = llmAnthropicBridge.createStreamEncoder("default");
    let ev = enc.start();
    ev += enc.onChunk({ choices: [{ delta: { content: "你" } }] });
    ev += enc.onChunk({ choices: [{ delta: { content: "好" } }] });
    ev += enc.onChunk({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { completion_tokens: 2 } });
    ev += enc.finish("stop", { completion_tokens: 2 });
    check(ev.includes("event: message_start") && ev.includes('"type":"text_delta","text":"你"') && ev.includes('"type":"text_delta","text":"好"') && ev.includes("event: content_block_stop") && ev.includes('"stop_reason":"end_turn"') && ev.includes("event: message_stop"), "G-14 流式编码器输出完整 Anthropic 事件链");
    const tenc = llmAnthropicBridge.createStreamEncoder("default");
    let tev = tenc.start();
    tev += tenc.onChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "get_weather", arguments: "{\"city\"" } }] } }] });
    tev += tenc.onChunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":\"深圳\"}" } }] } }] });
    tev += tenc.finish("tool_calls", { completion_tokens: 4 });
    check(tev.includes('"type":"tool_use"') && tev.includes('"type":"input_json_delta"') && tev.includes('city') && tev.includes('深圳') && tev.includes('"stop_reason":"tool_use"'), "G-14 流式编码器支持 tool_calls → input_json_delta");

    const rc = llmResponsesBridge.toChatRequest({
      model: "default", instructions: "sys", stream: true, max_output_tokens: 99, tool_choice: "auto",
      tools: [{ type: "function", name: "exec_command", description: "run", parameters: { type: "object", properties: { cmd: { type: "string" } } } }],
      input: [
        { type: "message", role: "developer", content: [{ type: "input_text", text: "dev" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "function_call", call_id: "c1", name: "exec_command", arguments: "{\"cmd\":\"ls\"}" },
        { type: "function_call_output", call_id: "c1", output: "out" },
      ],
    });
    check(rc.ok && rc.body.stream === true && rc.body.max_tokens === 99 && rc.body.tools[0].function.name === "exec_command" && rc.body.tool_choice === "auto", "G-16 toChatRequest 解析 Responses 基础字段与工具");
    check(rc.body.messages[0].role === "system" && rc.body.messages[0].content === "sys" && rc.body.messages[1].role === "system" && rc.body.messages[2].content === "hi", "G-16 instructions 与 developer 消息映射 system/user");
    check(rc.body.messages[3].role === "assistant" && rc.body.messages[3].tool_calls[0].id === "c1" && rc.body.messages[4].role === "tool" && rc.body.messages[4].content === "out", "G-16 function_call / function_call_output 映射 tool_calls / role:tool");
    check(!llmResponsesBridge.toChatRequest({ model: "", input: "x" }).ok && !llmResponsesBridge.toChatRequest({ model: "default", input: [] }).ok, "G-16 缺 model / 空 input 拒绝");
    const rres = llmResponsesBridge.toResponse({ id: "chatcmpl-zz", choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2 } }, "default");
    check(rres.object === "response" && rres.status === "completed" && rres.model === "default" && rres.output[0].type === "message" && rres.output[0].content[0].text === "OK" && rres.usage.input_tokens === 4, "G-16 toResponse 文本与 usage 映射");
    const re = llmResponsesBridge.createStreamEncoder("default");
    let rev = re.start();
    rev += re.onChunk({ choices: [{ delta: { content: "O" } }] });
    rev += re.onChunk({ choices: [{ delta: { content: "K" }, finish_reason: "stop" }], usage: { completion_tokens: 2 } });
    rev += re.finish("stop", { completion_tokens: 2 });
    check(rev.includes("event: response.created") && rev.includes('"delta":"O"') && rev.includes("event: response.output_item.done") && rev.includes("event: response.completed") && rev.includes('"text":"OK"'), "G-16 Responses 流式编码器事件链完整");

    const pv = llmAgentPresets.buildPresets({ baseUrl: "http://127.0.0.1:1234/v1", model: "default" });
    check(pv.ok && pv.presets.length === 4 && pv.presets.map((x) => x.id).join(",") === "claude,codex,pi,opencode", "G-15 buildPresets 生成四个主流 Agent 接入片段");
    check(pv.key_included === false && !pv.presets.some((x) => /bbgw_[0-9a-f]{48}/.test(x.snippet)) && pv.presets.every((x) => x.snippet.includes("<GATEWAY_KEY>")), "G-15 未传 key 时只放占位符，不伪造密钥");
    const c = pv.presets.find((x) => x.id === "claude"), cx = pv.presets.find((x) => x.id === "codex"), pi = pv.presets.find((x) => x.id === "pi"), oc = pv.presets.find((x) => x.id === "opencode");
    check(c.protocol === "anthropic" && c.setup.includes('ANTHROPIC_BASE_URL="http://127.0.0.1:1234"') && c.setup.includes('ANTHROPIC_MODEL="default"') && c.setup.includes("CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1"), "G-15 Claude Code 片段走 Anthropic origin + default 别名并关闭未知模型窗口拦截");
    check(cx.endpoint === "http://127.0.0.1:1234/v1/responses" && cx.setup.includes("BITBOT_GATEWAY_KEY") && cx.command.includes("--skip-git-repo-check") && cx.command.includes('base_url="http://127.0.0.1:1234/v1"') && cx.command.includes('wire_api="responses"') && !cx.command.includes("bbgw_"), "G-15 Codex 片段用 responses 协议与临时 -c 覆盖 provider，不改全局配置");
    const piCfg = JSON.parse(pi.config), ocCfg = JSON.parse(oc.config);
    check(piCfg.providers.bitbot.baseUrl === "http://127.0.0.1:1234/v1" && piCfg.providers.bitbot.api === "openai-completions" && piCfg.providers.bitbot.apiKey === "$BITBOT_GATEWAY_KEY" && pi.command.includes("--provider bitbot --model default"), "G-15 Pi 片段给 providers.bitbot 且从环境读 key");
    check(ocCfg.provider.bitbot.options.baseURL === "http://127.0.0.1:1234/v1" && ocCfg.provider.bitbot.options.apiKey === "{env:BITBOT_GATEWAY_KEY}" && ocCfg.provider.bitbot.models.default && oc.command.includes("-m bitbot/default"), "G-15 OpenCode 片段用 openai-compatible provider + 别名模型");
    const pvk = llmAgentPresets.buildPresets({ baseUrl: "http://127.0.0.1:1234/v1", model: "default", key: "bbgw_testkey123" });
    check(pvk.key_included === true && pvk.presets[0].setup.includes("bbgw_testkey123") && pvk.presets.every((x) => !x.config || !x.config.includes("bbgw_testkey123")), "G-15 传入新 key 只进 shell 环境变量，不进配置文件 JSON");
    check(llmAgentPresets.buildPresets({ baseUrl: "not-a-url" }).ok === false, "G-15 非 http(s) baseUrl 拒绝");

    const ipc = read("hosts/desktop/ipc/llm_gateway.js");
    check(ipc.includes('action.op === "agentPresets"') && ipc.includes("llmAgentPresets.buildPresets") && ipc.includes("gateway_not_running"), "G-15 IPC 新增 agentPresets 动作（未运行如实拒绝）");
    const mc = read("hosts/desktop/features/model_center.js");
    ["loadAgentPresets", "paintAgentShare", "copyAgentSnippet", "agentPresets", "mcAgentShareTitle", "mcGwAgentCopy"].forEach((n) => {
      check(mc.includes(n), "G-15 模型中心包含 " + n);
    });
    const css = read("hosts/desktop/features/model_center.css");
    check(mc.includes("clipboardWriteRich") && mc.includes("execCommand") && mc.includes("copyAgentSnippet"), "G-15 复制片段优先走主进程剪贴板桥并有降级反馈");
    check(css.includes(".mc-gw-agent") && css.includes(".mc-gw-agent-snippet"), "G-15 CSS 含本地 Agent 接入段");
    const cssNoC = css.replace(/\/\*[\s\S]*?\*\//g, "");
    check((cssNoC.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length === 0 && !/!important/.test(cssNoC), "G-15 CSS 仅 token、无 !important");
    check(/features\/index\.js\?v=20261230g/.test(read("hosts/desktop/index.html")) && /model_center\.css\?v=20261229d/.test(read("hosts/desktop/index.html")), "G-15 index.html 版本已 bump（model_center.css / features/index.js）");
    const dict = read("hosts/desktop/i18n_dict.js");
    ["mcAgentShareTitle", "mcAgentShareSub", "mcAgentShareNotRunning", "mcAgentShareNoKey", "mcAgentShareAlias", "mcAgentProtoAnthropic", "mcAgentProtoOpenAI", "mcGwAgentCopy", "mcGwAgentCopied", "mcGwAgentCopiedShort", "mcGwAgentCopyFail", "mcAgentShareNote"].forEach((k) => {
      const n = (dict.match(new RegExp("\\b" + k + ":", "g")) || []).length;
      check(n === 3, "G-15 三语键 " + k + "（3 处）", n);
    });
  }

  console.log("\nprove_llm_gateway: " + pass + " pass, " + fail + " fail");
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error("prove_llm_gateway 异常：" + String((e && e.stack) || e));
  process.exit(1);
});
