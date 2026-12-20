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
    check(/model_center\.css\?v=20261220[b-z]/.test(read("hosts/desktop/index.html")), "G-10 index.html 已 bump model_center.css 版本");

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

  console.log("\nprove_llm_gateway: " + pass + " pass, " + fail + " fail");
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error("prove_llm_gateway 异常：" + String((e && e.stack) || e));
  process.exit(1);
});
