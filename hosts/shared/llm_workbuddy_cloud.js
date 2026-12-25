"use strict";

/**
 * llm_workbuddy_cloud.js — WorkBuddy 官方账号授权与模型调用（第 299 轮）。
 *
 * 为什么新增：第 298 轮把「BitBot 模型写进 WorkBuddy」反向接入拆掉后，模型中心
 * 只能只读展示客户端内置模型；用户指出 Magpie 能通过 WorkBuddy 官方插件授权把
 * 订阅模型代理给其他 Agent。这里按同一官方路径实现：
 *   1) 浏览器 OAuth：/v2/plugin/auth/state → 浏览器登录 → /v2/plugin/auth/token
 *      → /v2/plugin/login/account，拿到账号自己的 access/refresh token；
 *   2) 模型清单：GET /v3/config（cli agent 的模型列表）；
 *   3) 对话：POST /v2/chat/completions（OpenAI 兼容流式）。
 * 不读取 ~/.workbuddy 下的加密登录文件，不向 WorkBuddy 写入任何模型。
 * token 只落 BitBot 自己的 data/llm/workbuddy-auth.json（0600），不出 IPC。
 */

const fs = require("fs");
const path = require("path");
const https = require("https");
const crypto = require("crypto");

const ENDPOINT = "https://copilot.tencent.com";
const APP_VERSION = "5.13.2";
const CLI_VERSION = "2.181.0";
const PLATFORM = "workbuddy";
const EARLY_MS = 60 * 1000;
const PENDING = new Map();
const CLOUD_HOSTED = [/^[a-z0-9-]+\.sso\.copilot\.tencent\.com$/, /^[a-z0-9-]+\.copilot\.qq\.com$/, /^[a-z0-9-]+\.sso\.codebuddy\.cn$/];
const IOA = new Set(["tencent.sso.copilot.tencent.com", "tencent.sso.codebuddy.cn"]);

function authPath(dataRoot) {
  return path.join(String(dataRoot || ""), "llm", "workbuddy-auth.json");
}

function modelsCachePath(dataRoot) {
  return path.join(String(dataRoot || ""), "llm", "models-cache", "workbuddy-cloud.json");
}

function loadAuth(dataRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(authPath(dataRoot), "utf8"));
    if (!raw || !raw.access) return null;
    return raw;
  } catch (_) {
    return null;
  }
}

function saveAuth(dataRoot, auth) {
  const p = authPath(dataRoot);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(auth, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, p);
  try { fs.chmodSync(p, 0o600); } catch (_) { /* ignore */ }
}

function clearAuth(dataRoot) {
  for (const p of [authPath(dataRoot), modelsCachePath(dataRoot)]) {
    try { fs.unlinkSync(p); } catch (_) { /* ignore */ }
  }
}

function safeAccount(text) {
  return String(text || "").trim().slice(0, 80);
}

function status(dataRoot) {
  const a = loadAuth(dataRoot);
  if (!a) return { ok: true, signed_in: false, account: "", models_count: 0, expires_at: 0 };
  const models = Array.isArray(a.models) ? a.models : [];
  return {
    ok: true,
    signed_in: true,
    account: safeAccount(a.account || a.nickname || ""),
    uid_tail: String(a.uid || "").slice(-4),
    expires_at: Number(a.expires || 0),
    models_count: models.length,
    models_at: Number(a.models_at || 0),
  };
}

function hex() {
  return crypto.randomBytes(16).toString("hex");
}

function requestRaw(urlStr, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const u = new URL(urlStr);
      const body = o.body == null ? null : (typeof o.body === "string" ? o.body : JSON.stringify(o.body));
      const headers = Object.assign({}, o.headers || {});
      if (body != null && !headers["Content-Length"]) headers["Content-Length"] = Buffer.byteLength(body);
      const req = https.request({
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method: o.method || "GET",
        headers,
        timeout: Math.max(1000, Number(o.timeoutMs) || 30000),
      }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => finish({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", (err) => finish({ status: 0, headers: {}, body: Buffer.alloc(0), error: err.message }));
      });
      req.on("timeout", () => { req.destroy(); finish({ status: 0, headers: {}, body: Buffer.alloc(0), error: "timeout" }); });
      req.on("error", (err) => finish({ status: 0, headers: {}, body: Buffer.alloc(0), error: err.message }));
      if (body != null) req.write(body);
      req.end();
    } catch (err) {
      finish({ status: 0, headers: {}, body: Buffer.alloc(0), error: String((err && err.message) || err) });
    }
  });
}

function parseEnv(res) {
  let env = {};
  try { env = JSON.parse(res.body.toString("utf8")); } catch (_) { env = {}; }
  const code = Number.parseInt(env.code, 10) || 0;
  const ok = res.status >= 200 && res.status < 300 && !code;
  const msg = env.msg || env.message || (env.error && env.error.message) || (ok ? "" : res.error || "http_" + res.status);
  return { ok, status: res.status, env, code, msg, data: env.data };
}

async function callApi(method, urlStr, headers, body, timeoutMs) {
  const h = Object.assign({ "Content-Type": "application/json", Accept: "application/json", "User-Agent": "WorkBuddy/" + APP_VERSION }, headers || {});
  const res = await requestRaw(urlStr, { method, headers: h, body, timeoutMs: timeoutMs || 30000 });
  const p = parseEnv(res);
  if (!p.ok) {
    const err = new Error(p.msg || ("http_" + p.status));
    err.status = p.status;
    err.code = p.code;
    throw err;
  }
  return p;
}

function domainOf(a) {
  return (a && a.domain) || new URL(ENDPOINT).host;
}

function endpointOf(a) {
  const d = String((a && a.domain) || "").trim().toLowerCase();
  if (!d || IOA.has(d)) return ENDPOINT;
  return CLOUD_HOSTED.some((r) => r.test(d)) ? "https://" + d : ENDPOINT;
}

function mergeToken(a, got) {
  const now = Date.now();
  const out = Object.assign({}, a || {});
  if (got.accessToken) out.access = got.accessToken;
  if (got.refreshToken) out.refresh = got.refreshToken;
  if (got.domain) out.domain = got.domain;
  if (got.tokenType) out.tokenType = got.tokenType;
  if (Number(got.expiresAt) > 0) out.expires = Number(got.expiresAt);
  else if (Number(got.expiresIn) > 0) out.expires = now + Number(got.expiresIn) * 1000;
  if (Number(got.refreshExpiresAt) > 0) out.refreshExpiresAt = Number(got.refreshExpiresAt);
  else if (Number(got.refreshExpiresIn) > 0) out.refreshExpiresAt = now + Number(got.refreshExpiresIn) * 1000;
  return out;
}

function stale(a) {
  return !!(a && a.expires && Date.now() >= Number(a.expires) - EARLY_MS);
}

function signHeaders(a, withChat) {
  const h = {
    Authorization: "Bearer " + a.access,
    "X-User-Id": String(a.uid || ""),
    "X-Domain": domainOf(a),
    "X-Product": "SaaS",
    "X-IDE-Type": "WorkBuddy",
    "X-IDE-Name": "WorkBuddy",
    "X-IDE-Version": APP_VERSION,
    "User-Agent": "WorkBuddy/" + APP_VERSION + " WorkBuddy/" + APP_VERSION + " CLI/" + CLI_VERSION,
    "X-Requested-With": "XMLHttpRequest",
  };
  if (a.enterpriseId) h["X-Enterprise-Id"] = String(a.enterpriseId);
  if (withChat) {
    Object.assign(h, {
      Accept: "text/event-stream",
      "X-Agent-Intent": "craft",
      "X-Agent-Purpose": "conversation",
      "X-Agent-Type": "main",
      "X-Private-Data": "true",
      "X-Stainless-Retry-Count": "0",
      "X-Stainless-Timeout": "1200",
      "X-Stainless-Lang": "js",
      "X-Stainless-Package-Version": "7.39.0",
      "X-Stainless-Runtime": "node",
    });
  }
  return h;
}

async function refreshAuth(dataRoot, a) {
  if (!a || !a.refresh) throw new Error("workbuddy_refresh_missing");
  const h = {
    "X-Refresh-Token": a.refresh,
    "X-Auth-Refresh-Source": "plugin",
    "X-Domain": domainOf(a),
    "User-Agent": "WorkBuddy/" + APP_VERSION,
  };
  if (a.enterpriseId) h["X-Enterprise-Id"] = String(a.enterpriseId);
  const p = await callApi("POST", endpointOf(a) + "/v2/plugin/auth/token/refresh", h, {}, 30000);
  const next = mergeToken(a, p.data || {});
  saveAuth(dataRoot, next);
  return next;
}

async function ensureFresh(dataRoot) {
  const a = loadAuth(dataRoot);
  if (!a) throw new Error("workbuddy_not_signed_in");
  if (stale(a)) {
    try { return await refreshAuth(dataRoot, a); } catch (err) {
      /* access token 还没彻底过期时先用旧的；真过期了交给调用方报登录失效 */
      if (a.expires && Date.now() < Number(a.expires)) return a;
      throw err;
    }
  }
  return a;
}

function modelIdsOfConfig(data) {
  const cfg = data || {};
  const list = Array.isArray(cfg.models) ? cfg.models : [];
  const byId = new Map(list.filter((m) => m && m.id).map((m) => [String(m.id), m]));
  const out = [];
  const seen = new Set();
  const add = (id, d) => {
    id = String(id || "").trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const efforts = [];
    if (d && d.reasoning) {
      for (const e of ["none", "low", "medium", "high"]) {
        if (e === "none") {
          const canOff = d.reasoning.canDisableThinking;
          if (!d.onlyReasoning && (canOff == null || canOff)) efforts.push(e);
        } else if (Array.isArray(d.reasoning.efforts) ? d.reasoning.efforts.includes(e) : true) {
          if (!Array.isArray(d.reasoning.efforts) || d.reasoning.efforts.includes(e)) efforts.push(e);
        }
      }
    }
    const creditsRaw = d && (d.credits != null ? d.credits : d.credit);
    const credits = creditsRaw == null || creditsRaw === "" ? null : (Number(String(creditsRaw).replace(/^x/i, "")) || 0);
    out.push({
      id,
      name: (d && d.name) || id,
      credits,
      context: d && Number(d.maxInputTokens) ? Number(d.maxInputTokens) : 0,
      output: d && Number(d.maxOutputTokens) ? Number(d.maxOutputTokens) : 0,
      efforts,
      effort: (d && d.reasoning && (d.reasoning.defaultEffort || d.reasoning.effort)) || "",
    });
  };
  let cli = false;
  for (const agent of (Array.isArray(cfg.agents) ? cfg.agents : [])) {
    if (agent && agent.name === "cli") {
      cli = true;
      for (const id of (agent.models || [])) add(id, byId.get(String(id)));
    }
  }
  if (cli) {
    for (const d of list) {
      if (d && typeof d.id === "string" && d.id.startsWith("custom:")) add(d.id, d);
    }
  }
  if (!out.length) {
    for (const d of list) if (d && d.id) add(d.id, d);
  }
  return out;
}

async function listModels(dataRoot, opts) {
  const force = Boolean(opts && opts.force);
  let a;
  try { a = await ensureFresh(dataRoot); } catch (err) {
    return { ok: false, signed_in: false, models: [], error: String((err && err.message) || err) };
  }
  if (!force && Array.isArray(a.models) && a.models.length) {
    return { ok: true, signed_in: true, models: a.models, source: "cache", fetched_at: Number(a.models_at || 0) };
  }
  try {
    const res = await requestRaw(endpointOf(a) + "/v3/config", { headers: Object.assign({ Accept: "application/json" }, signHeaders(a, false)), timeoutMs: 15000 });
    const parsed = parseEnv(res);
    if (!parsed.ok) throw new Error(parsed.msg || ("http_" + parsed.status));
    const models = modelIdsOfConfig(parsed.data || {});
    if (!models.length) throw new Error("workbuddy_no_models");
    a.models = models;
    a.models_at = Date.now();
    saveAuth(dataRoot, a);
    try {
      const p = modelsCachePath(dataRoot);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify({ provider_id: "workbuddy-cloud", fetched_at: Date.now(), models: models.map((m) => m.id) }, null, 2));
    } catch (_) { /* ignore */ }
    return { ok: true, signed_in: true, models, source: "live", fetched_at: a.models_at };
  } catch (err) {
    if (Array.isArray(a.models) && a.models.length) {
      return { ok: true, signed_in: true, models: a.models, source: "cache_stale", fetched_at: Number(a.models_at || 0), residual: String((err && err.message) || err) };
    }
    return { ok: false, signed_in: true, models: [], error: String((err && err.message) || err) };
  }
}

async function startAuth() {
  const h = {
    "X-No-Authorization": "true",
    "X-No-User-Id": "true",
    "X-No-Enterprise-Id": "true",
    "X-No-Department-Info": "true",
    "User-Agent": "WorkBuddy/" + APP_VERSION,
  };
  const p = await callApi("POST", ENDPOINT + "/v2/plugin/auth/state?platform=" + encodeURIComponent(PLATFORM), h, {}, 20000);
  const state = p.data && p.data.state;
  const authUrl = p.data && (p.data.authUrl || p.data.auth_url);
  if (!state || !authUrl) throw new Error("workbuddy_auth_state_missing");
  const u = new URL(authUrl);
  if (u.protocol !== "https:") throw new Error("workbuddy_auth_url_insecure");
  u.searchParams.set("version", APP_VERSION);
  u.searchParams.set("loginSessionId", hex());
  PENDING.set(state, { at: Date.now(), url: u.toString() });
  return { ok: true, state, auth_url: u.toString() };
}

async function pollAuth(dataRoot, state) {
  const key = String(state || "");
  const pending = PENDING.get(key);
  if (!key || !pending) return { ok: false, error: "workbuddy_auth_state_unknown" };
  if (Date.now() - pending.at > 10 * 60 * 1000) { PENDING.delete(key); return { ok: false, error: "workbuddy_auth_expired" }; }
  const q = encodeURIComponent(key);
  let tok;
  try {
    tok = await callApi("GET", ENDPOINT + "/v2/plugin/auth/token?state=" + q, {}, null, 15000);
  } catch (err) {
    if (Number(err.code) === 11217) return { ok: true, pending: true };
    return { ok: false, error: String(err.message || err), code: err.code || 0 };
  }
  const data = tok.data || {};
  if (!data.accessToken) return { ok: true, pending: true };
  let a = mergeToken({}, data);
  try {
    const h = {
      Authorization: "Bearer " + a.access,
      "X-Domain": domainOf(a),
      "X-No-User-Id": "true",
      "X-No-Enterprise-Id": "true",
      "User-Agent": "WorkBuddy/" + APP_VERSION,
    };
    const whoRes = await callApi("GET", ENDPOINT + "/v2/plugin/login/account?state=" + q, h, null, 15000);
    const who = whoRes.data || {};
    a.uid = who.uid || "";
    a.enterpriseId = who.enterpriseId || "";
    a.nickname = who.nickname || who.phoneNumber || "";
    a.account = safeAccount(who.nickname || who.phoneNumber || who.uid || "WorkBuddy");
  } catch (err) {
    if (Number(err.code) === 12151) return { ok: true, pending: true };
    return { ok: false, error: String(err.message || err), code: err.code || 0 };
  }
  saveAuth(dataRoot, a);
  const models = await listModels(dataRoot, { force: true });
  PENDING.delete(key);
  return {
    ok: true,
    pending: false,
    account: safeAccount(a.account || ""),
    uid_tail: String(a.uid || "").slice(-4),
    models_count: models.ok ? models.models.length : 0,
    models_error: models.ok ? "" : (models.error || models.residual || ""),
  };
}

function extractContent(c) {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((x) => typeof x === "string" ? x : (x && (x.text || x.content)) || "").join("");
  if (c && typeof c === "object") return String(c.text || c.content || "");
  return "";
}

/* WorkBuddy's SSE deltas use OpenAI's nested tool_call shape
   ({id, type:"function", function:{name, arguments}}). The agent loop wire
   consumes the flat shape {id, name, arguments} (same as the OpenAI-compatible
   accumulator). Returning nested objects made every WorkBuddy tool call arrive
   with an empty name, so the turn ended with no reply. Normalize at the edge. */
function normalizeToolCalls(raw) {
  const list = raw && typeof raw.values === "function" ? Array.from(raw.values()) : (Array.isArray(raw) ? raw : []);
  const out = [];
  for (const c of list) {
    if (!c || typeof c !== "object") continue;
    const fn = c.function && typeof c.function === "object" ? c.function : {};
    const id = String(c.id || "");
    const name = String(c.name || fn.name || "");
    const argsRaw = c.arguments != null ? c.arguments : (c.arguments_json != null ? c.arguments_json : fn.arguments);
    const args = argsRaw == null ? "" : (typeof argsRaw === "string" ? argsRaw : JSON.stringify(argsRaw));
    if (!id && !name && !args) continue;
    if (!name) continue;
    out.push({ id, name, arguments: args });
  }
  return out;
}

function chat(dataRoot, payload, opts) {
  const o = opts || {};
  return new Promise(async (resolve) => {
    let a;
    try { a = await ensureFresh(dataRoot); } catch (err) {
      resolve({ ok: false, status: 401, text: "", tool_calls: [], usage: null, error: "workbuddy_login_required: " + String((err && err.message) || err) });
      return;
    }
    const models = Array.isArray(a.models) ? a.models : [];
    const mm = models.find((m) => m && m.id === payload.model);
    const bodyObj = Object.assign({}, payload, { stream: true });
    delete bodyObj.stream_options;
    if (!bodyObj.reasoning_effort && mm && mm.effort) bodyObj.reasoning_effort = mm.effort;
    const body = JSON.stringify(bodyObj);
    let attempts = 0;
    const run = () => {
      attempts++;
      const ids = { msg: hex(), conv: hex(), turn: hex() };
      const h = Object.assign({
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      }, signHeaders(a, true), {
        "X-Conversation-Message-ID": ids.msg,
        "X-Request-ID": ids.msg,
        "X-Conversation-Request-ID": ids.turn,
        "X-Conversation-ID": ids.conv,
      });
      const u = new URL(endpointOf(a) + "/v2/chat/completions");
      let text = "";
      let toolCalls = [];
      const tcMap = new Map();
      let usage = null;
      let status = 0;
      let error = null;
      let finished = false;
      const finish = (v) => { if (!finished) { finished = true; resolve(v); } };
      const req = https.request({
        protocol: u.protocol, hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search,
        method: "POST", headers: h, timeout: Math.max(1000, Number(o.timeoutMs) || 120000),
      }, (res) => {
        status = res.statusCode || 0;
        let buf = "";
        res.setEncoding("utf8");
        const consume = (data) => {
          if (!data || data === "[DONE]") return;
          let j;
          try { j = JSON.parse(data); } catch (_) { return; }
          if (j && j.error) { error = (j.error && (j.error.message || j.error.code)) || JSON.stringify(j.error); return; }
          if (j && j.code && !j.choices && !j.data) { error = "workbuddy_" + j.code + ": " + (j.msg || j.message || "error"); return; }
          if (j && j.usage) {
            usage = { prompt_tokens: Number(j.usage.prompt_tokens) || 0, completion_tokens: Number(j.usage.completion_tokens) || 0 };
          }
          const ch = j && Array.isArray(j.choices) ? j.choices[0] : null;
          if (!ch) return;
          const d = ch.delta || ch.message || {};
          const piece = extractContent(d.content);
          if (piece) {
            text += piece;
            if (typeof o.onDelta === "function") { try { o.onDelta(piece, text); } catch (_) { /* ignore */ } }
          }
          if (Array.isArray(d.tool_calls)) {
            for (const tc of d.tool_calls) {
              const idx = Number(tc.index != null ? tc.index : tcMap.size);
              let row = tcMap.get(idx);
              if (!row) { row = { id: "", type: "function", function: { name: "", arguments: "" } }; tcMap.set(idx, row); }
              if (tc.id) row.id = String(tc.id);
              const fn = tc.function || {};
              if (fn.name) row.function.name = String(fn.name);
              else if (tc.name) row.function.name = String(tc.name);
              const argsDelta = fn.arguments != null ? fn.arguments : tc.arguments;
              if (argsDelta != null && argsDelta !== "") {
                row.function.arguments += typeof argsDelta === "string" ? argsDelta : JSON.stringify(argsDelta);
              }
            }
          }
        };
        res.on("data", (chunk) => {
          buf += chunk;
          const parts = buf.split("\n");
          buf = parts.pop() || "";
          for (const line of parts) {
            const t = line.trim();
            if (!t.startsWith("data:")) continue;
            consume(t.slice(5).trim());
          }
        });
        res.on("end", () => {
          const t = buf.trim();
          if (t.startsWith("data:")) consume(t.slice(5).trim());
          toolCalls = normalizeToolCalls(tcMap);
          if (status === 401 && attempts < 2 && a.refresh) {
            refreshAuth(dataRoot, a).then((next) => { a = next; run(); }).catch((e) => finish({ ok: false, status, text, tool_calls: [], usage, error: String((e && e.message) || e) }));
            return;
          }
          if (!(status >= 200 && status < 300) && !error) {
            const raw = res._raw || "";
            error = "workbuddy_http_" + status + (raw ? ": " + raw.slice(0, 160) : "");
          }
          finish({ ok: status >= 200 && status < 300 && (Boolean(text) || toolCalls.length > 0), status, text, tool_calls: toolCalls, usage, error });
        });
      });
      req.on("timeout", () => { req.destroy(); finish({ ok: false, status: 0, text: "", tool_calls: [], usage: null, error: "timeout" }); });
      req.on("error", (err) => finish({ ok: false, status: 0, text: "", tool_calls: [], usage: null, error: String((err && err.message) || err) }));
      req.write(body);
      req.end();
    };
    run();
  });
}


function authState(dataRoot) {
  const auth = loadAuth(dataRoot);
  const signed = Boolean(auth && auth.access && !(auth.expires && Date.now() >= Number(auth.expires)));
  const models = signed && auth && Array.isArray(auth.models) ? auth.models.map((m) => String((m && m.id) || "")).filter(Boolean) : [];
  return { auth, signed, models };
}

function providerRow(dataRoot) {
  const st = authState(dataRoot);
  return {
    id: "workbuddy-cloud", label: "WorkBuddy", base_url: "https://copilot.tencent.com/v2",
    model: st.signed ? (st.models[0] || "") : "", models: st.signed ? st.models : [],
    env_key: "BITBOT_LLM_WORKBUDDY_CLOUD", env_base: "", env_model: "",
    adapter_kind: "workbuddy_cloud", auth_mode: "workbuddy_account",
    thinking: { enabled: false, mode: "thinking" },
  };
}

function withProvider(cat, dataRoot) {
  const providers = Array.isArray(cat && cat.providers) ? cat.providers.slice() : [];
  if (!providers.some((p) => p && p.id === "workbuddy-cloud")) providers.push(providerRow(dataRoot));
  return Object.assign({}, cat, { providers });
}

function catalogOverride(dataRoot, p, llmAdapters, llmCatalogModels) {
  const isWb = llmAdapters.normalizeAdapterKind(p && p.adapter_kind) === llmAdapters.ADAPTER_KINDS.workbuddy_cloud;
  if (!isWb) return { isWb: false, signed: false, models: llmCatalogModels(p) };
  const st = authState(dataRoot);
  const mobile = String(process.env.BITBOT_MOBILE_HOST || "") === "1";
  const keyed = !mobile && st.signed;
  return { isWb: true, signed: st.signed, keyed, models: st.models, model: st.signed ? (String(p.model || "") || st.models[0] || "") : "" };
}

async function testConnection(dataRoot, cfg, pendingResult) {
  if (!cfg.workbuddy_signed_in) return Object.assign(pendingResult, { error: "请先登录 WorkBuddy 账号" });
  const r = await listModels(dataRoot, { force: true });
  return r.ok
    ? { ok: true, provider_id: cfg.provider_id, models: r.models.map((m) => m.id), source: r.source || "live" }
    : { ok: false, error: r.error || r.residual || "workbuddy_models_unavailable" };
}

async function providerModels(dataRoot, o) {
  const wr = await listModels(dataRoot, { force: Boolean(o.force) });
  if (!wr.ok) return { ok: false, provider_id: o.id, models: [], source: "workbuddy_account", residual: wr.error || "workbuddy_not_signed_in", hint: "请先登录 WorkBuddy 账号" };
  const ids = wr.models.map((m) => String((m && m.id) || "")).filter(Boolean);
  if (wr.source === "live" && typeof o.writeCache === "function") o.writeCache(ids);
  const cur = String(o.current || "");
  return {
    ok: ids.length > 0, provider_id: o.id,
    models: ids.map((m) => ({ id: m, current: m === cur, declared: o.declared.includes(m) })),
    source: wr.source || "live", fetched_at: wr.fetched_at || null, residual: wr.residual || null,
  };
}

async function runTurn(dataRoot, o) {
  const cfg = o.cfg, wantStream = Boolean(o.wantStream);
  const payload = Object.assign({ model: cfg.model, messages: o.messages }, o.sampling || {});
  if (o.useTools) payload.tools = o.tools && o.tools.length ? o.tools : o.toolSchema();
  if (o.noteHttp) o.noteHttp(payload);
  if (wantStream) o.emit({ phase: "provider", provider_id: cfg.provider_id, model: cfg.model });
  const wr = await chat(dataRoot, payload, {
    timeoutMs: o.timeoutMs,
    onDelta: wantStream ? (delta, partial) => o.emit({ phase: "delta", text: delta, partial }) : null,
  });
  const out = { text: String(wr.text || ""), toolCalls: Array.isArray(wr.tool_calls) ? wr.tool_calls : [], httpStatus: wr.status || 0, error: wr.error || null, streamUsage: wr.usage || null };
  if (wantStream) o.emit({ phase: "end", partial: out.text, ok: Boolean(wr.ok), status: out.httpStatus });
  return out;
}

function signOut(dataRoot) {
  clearAuth(dataRoot);
  return { ok: true };
}

module.exports = {
  ENDPOINT,
  APP_VERSION,
  authPath,
  loadAuth,
  status,
  startAuth,
  pollAuth,
  refreshAuth,
  ensureFresh,
  listModels,
  chat,
  signOut,
  modelIdsOfConfig,
  authState, providerRow, withProvider, catalogOverride, testConnection, providerModels, runTurn,
  normalizeToolCalls,
  __pending: PENDING,
};
