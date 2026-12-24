"use strict";

/**
 * llm_gateway.js — 第 227 轮：本机标准协议出口（127.0.0.1 回环 OpenAI 兼容网关）。
 *
 * 为什么有它（用户原话）：
 *   「账号权益接入 + 标准协议出口 + 多账号会话保持 这个部分功能集成好」
 *
 * 它做的事情（Magpie 式的「模型总管」出口，但守住边界）：
 *   - 默认**关闭**，只绑 127.0.0.1 回环，绝不监听 0.0.0.0；显式 start 才起；
 *   - 出口是标准 OpenAI 协议：GET /v1/models、POST /v1/chat/completions
 *     （流式 SSE 与非流式都支持，模型别名 <provider>/<model> 或裸模型名）；
 *   - 进出都要 Bearer key（或 x-api-key）；配置里只存 SHA-256 哈希与尾 4 位，
 *     明文只在创建那一刻返回一次；每把 key 独立限流；
 *   - 调用走账号池：优先请求的 provider/model，失败/冷却时按 routing.json 的
 *     优先规则链自动换下一个可用账号（多账号会话保持）；上游 401/403 标待
 *     重新登录，429/5xx/余额不足进冷却，下一次自动跳过；
 *   - 审计 JSONL 只记元数据（key_id / 模型 / 状态 / 耗时 / 错误码），不记 prompt、
 *     不记 Authorization、不记明文 key；
 *   - 账号型模型（WorkBuddy）没拿到官方授权前不冒充可用：不会出现在 /v1/models，
 *     直接请求会诚实回 503 provider_requires_official_login。
 *
 * 数据文件：
 *   <DATA_ROOT>/llm/gateway.json            配置（enabled / port / keys[hash,tail]）
 *   <DATA_ROOT>/llm/gateway/audit.jsonl     审计（脱敏元数据）
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const http = require("http");
const https = require("https");
const llmAccounts = require("./llm_accounts");
const llmRouter = require("./llm_router");
const llmAnthropicBridge = require("./llm_anthropic_bridge");
const llmResponsesBridge = require("./llm_responses_bridge");

const LOOPBACK_HOST = "127.0.0.1";
/* 进程内共享网关实例：桌面主进程的 ipc/llm_gateway 建好后登记，外援 Bot 的
   模型桥复用同一个回环服务，不再另起端口；服务端没有该实例时如实报不可用。 */
let sharedGateway = null;
const ephemeralKeys = new Map();
const GATEWAY_VERSION = 1;
const DEFAULT_RATE_LIMIT = 60;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UPSTREAM_BYTES = 4 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 120000;
const RATE_WINDOW_MS = 60 * 1000;

const PAYLOAD_KEYS = Object.freeze([
  "temperature", "top_p", "max_tokens", "max_completion_tokens",
  "presence_penalty", "frequency_penalty", "stop", "tools", "tool_choice",
  "response_format", "seed", "user", "n", "logprobs", "top_logprobs",
]);

/* ── 配置 / 密钥（落盘只存哈希） ─────────────────────────────────────── */

function gatewayPath(dataRoot) {
  const root = String(dataRoot || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  return path.join(root, "llm", "gateway.json");
}

function auditPath(dataRoot) {
  const root = String(dataRoot || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  return path.join(root, "llm", "gateway", "audit.jsonl");
}

function emptyConfig() {
  return { version: GATEWAY_VERSION, enabled: false, port: 0, keys: [], updated_at: 0 };
}

function clampPort(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const i = Math.floor(n);
  return i >= 0 && i <= 65535 ? i : 0;
}

function clampRate(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_RATE_LIMIT;
  return Math.min(600, Math.max(1, Math.floor(n)));
}

function hashKey(key) {
  return crypto.createHash("sha256").update(String(key || ""), "utf8").digest("hex");
}

function normalizeConfig(raw) {
  const out = emptyConfig();
  if (!raw || typeof raw !== "object") return out;
  out.enabled = Boolean(raw.enabled);
  out.port = clampPort(raw.port);
  out.updated_at = Number(raw.updated_at) || 0;
  const keys = Array.isArray(raw.keys) ? raw.keys : [];
  for (const k of keys) {
    if (!k || typeof k !== "object") continue;
    const id = String(k.id || "").trim().slice(0, 64);
    const hash = String(k.hash || "").trim().toLowerCase();
    if (!id || !/^[0-9a-f]{64}$/.test(hash)) continue;
    out.keys.push({
      id,
      label: String(k.label || id).slice(0, 60),
      hash,
      tail: String(k.tail || "").slice(-4),
      created_at: Number(k.created_at) || 0,
      revoked_at: Number(k.revoked_at) || 0,
      rate_limit_per_min: clampRate(k.rate_limit_per_min),
      last_used_at: Number(k.last_used_at) || 0,
      requests: Math.max(0, Math.floor(Number(k.requests) || 0)),
    });
  }
  return out;
}

function loadConfig(dataRoot) {
  try {
    return normalizeConfig(JSON.parse(fs.readFileSync(gatewayPath(dataRoot), "utf8")));
  } catch (_) {
    return emptyConfig();
  }
}

function saveConfig(dataRoot, cfg) {
  const next = normalizeConfig(cfg);
  next.updated_at = Date.now();
  const file = gatewayPath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  return next;
}

/** 生成一把出口密钥：明文只在这一次返回，磁盘只留 SHA-256 哈希与尾 4 位。 */
function createKey(dataRoot, opts) {
  const o = opts || {};
  const cfg = loadConfig(dataRoot);
  const key = "bbgw_" + crypto.randomBytes(24).toString("hex");
  const record = {
    id: "gw_" + crypto.randomBytes(5).toString("hex"),
    label: String(o.label || "").trim().slice(0, 60) || ("key-" + (cfg.keys.length + 1)),
    hash: hashKey(key),
    tail: key.slice(-4),
    created_at: Date.now(),
    revoked_at: 0,
    rate_limit_per_min: clampRate(o.rate_limit_per_min),
    last_used_at: 0,
    requests: 0,
  };
  cfg.keys.push(record);
  saveConfig(dataRoot, cfg);
  return {
    ok: true,
    id: record.id,
    key,
    key_tail: "****" + record.tail,
    label: record.label,
    rate_limit_per_min: record.rate_limit_per_min,
  };
}

function revokeKey(dataRoot, id) {
  const cfg = loadConfig(dataRoot);
  const want = String(id || "").trim();
  const rec = cfg.keys.find((k) => k.id === want);
  if (!rec) return { ok: false, error: "key_not_found", error_code: "key_not_found" };
  if (!rec.revoked_at) {
    rec.revoked_at = Date.now();
    saveConfig(dataRoot, cfg);
  }
  return { ok: true, id: rec.id };
}

function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a || ""), "hex");
  const bb = Buffer.from(String(b || ""), "hex");
  if (!ba.length || ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch (_) {
    return false;
  }
}

/** 校验 Bearer / x-api-key：比的是哈希，常量时间比较；吊销/未知一律 null。 */
function verifyKey(cfg, presented) {
  const token = String(presented || "").trim();
  if (!token) return null;
  const h = hashKey(token);
  if (cfg && Array.isArray(cfg.keys)) {
    for (const k of cfg.keys) {
      if (!k || k.revoked_at) continue;
      if (safeEqualHex(h, k.hash)) return k;
    }
  }
  const eph = ephemeralKeys.get(h);
  if (eph && !eph.revoked_at) return eph;
  return null;
}

/** 进程内临时密钥：只给本机外援 Bot 的一次执行用，不落盘、不对外显示，结束即吊销。 */
function issueEphemeralKey(opts) {
  const o = opts || {};
  const key = "bbgw_" + crypto.randomBytes(24).toString("hex");
  const record = {
    id: "gwe_" + crypto.randomBytes(5).toString("hex"),
    label: String(o.label || "local-agent").slice(0, 60),
    hash: hashKey(key),
    tail: key.slice(-4),
    ephemeral: true,
    revoked_at: 0,
    rate_limit_per_min: clampRate(o.rate_limit_per_min || 600),
  };
  ephemeralKeys.set(record.hash, record);
  return { ok: true, id: record.id, key, tail: record.tail };
}

function revokeEphemeralKey(id) {
  const want = String(id || "").trim();
  for (const [h, rec] of ephemeralKeys) {
    if (rec && rec.id === want) {
      rec.revoked_at = Date.now();
      ephemeralKeys.delete(h);
      return { ok: true, id: want };
    }
  }
  return { ok: false, error: "key_not_found" };
}

function setSharedGateway(gw) { sharedGateway = gw || null; }
function getSharedGateway() { return sharedGateway; }

function publicKeys(cfg, usage) {
  const u = usage || new Map();
  return (cfg && Array.isArray(cfg.keys) ? cfg.keys : []).map((k) => {
    const used = u.get(k.id) || { requests: 0, last_used_at: 0 };
    return {
      id: k.id,
      label: k.label,
      tail: k.tail,
      masked: "****" + k.tail,
      created_at: k.created_at,
      revoked_at: k.revoked_at,
      rate_limit_per_min: k.rate_limit_per_min,
      requests: (Number(k.requests) || 0) + used.requests,
      last_used_at: used.last_used_at || k.last_used_at,
    };
  });
}

/* ── 小工具 ─────────────────────────────────────────────────────────── */

function isLoopbackAddress(addr) {
  const a = String(addr || "").trim().toLowerCase();
  if (!a) return false;
  if (a === "::1" || a === "::ffff:127.0.0.1") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}

function sanitizeText(s) {
  return String(s == null ? "" : s)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ****")
    .replace(/\b(sk|ak|key|token|secret)[-_A-Za-z0-9]{8,}/gi, "****")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 160);
}

function providerModels(p) {
  const list = Array.isArray(p && p.models) && p.models.length
    ? p.models.map((x) => String(x || "").trim()).filter(Boolean)
    : [];
  if (list.length) return list;
  const one = String((p && p.model) || "").trim();
  return one ? [one] : [];
}

function findProvider(providers, name) {
  const raw = String(name || "").trim().toLowerCase();
  if (!raw) return null;
  return (
    providers.find((p) => String(p.id || "").toLowerCase() === raw) ||
    providers.find((p) => String(p.id || "").toLowerCase() === raw + "-local") ||
    providers.find((p) => String(p.label || "").trim().toLowerCase() === raw) ||
    null
  );
}

function splitAlias(model) {
  const raw = String(model || "").trim();
  const i = raw.indexOf("/");
  if (i <= 0 || i === raw.length - 1) return { prefix: "", model: raw };
  return { prefix: raw.slice(0, i), model: raw.slice(i + 1) };
}

function buildPayload(body, model, stream) {
  const out = { model, messages: body.messages, stream: Boolean(stream) };
  for (const k of PAYLOAD_KEYS) {
    if (body[k] !== undefined) out[k] = body[k];
  }
  if (stream) out.stream_options = { include_usage: true };
  return out;
}

function isRetryableStatus(status) {
  const s = Number(status) || 0;
  return s === 401 || s === 402 || s === 403 || s === 408 || s === 429 || s >= 500;
}

function upstreamErrorCode(text, status) {
  try {
    const j = JSON.parse(String(text || ""));
    const e = j && j.error;
    if (e) {
      if (typeof e === "string") return e;
      return String(e.code || e.type || e.message || "");
    }
  } catch (_) { /* ignore */ }
  return status ? "http_" + status : "upstream_error";
}

function upstreamErrorMessage(text) {
  try {
    const j = JSON.parse(String(text || ""));
    const e = j && j.error;
    if (e) return sanitizeText(typeof e === "string" ? e : (e.message || e.code || e.type || ""));
  } catch (_) { /* ignore */ }
  return sanitizeText(String(text || "").slice(0, 160)) || "upstream error";
}

function retryAfterMs(headers) {
  const ra = headers && headers["retry-after"];
  if (!ra) return 0;
  const n = Number(ra);
  if (Number.isFinite(n) && n > 0) return n * 1000;
  const d = Date.parse(String(ra));
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : 0;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error("body_too_large"), { code: "body_too_large" }));
        try { req.destroy(); } catch (_) { /* ignore */ }
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function readLimited(stream, limit) {
  return new Promise((resolve) => {
    let buf = "";
    let size = 0;
    stream.setEncoding("utf8");
    stream.on("data", (c) => {
      if (size < limit) {
        buf += c;
        size += c.length;
      }
    });
    stream.on("end", () => resolve(buf));
    stream.on("error", () => resolve(buf));
    stream.on("aborted", () => resolve(buf));
  });
}

function openUpstream(candidate, payload, opts) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(String(candidate.base_url || "").replace(/\/+$/, "") + "/chat/completions");
    } catch (_) {
      reject(Object.assign(new Error("bad_upstream_url"), { code: "bad_upstream_url" }));
      return;
    }
    const lib = target.protocol === "https:" ? https : http;
    const text = JSON.stringify(payload);
    const headers = {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(text),
      Authorization: "Bearer " + candidate.api_key,
      Accept: opts && opts.stream ? "text/event-stream" : "application/json",
    };
    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: target.pathname + target.search,
        method: "POST",
        headers,
      },
      (res) => resolve({ res, status: Number(res.statusCode) || 0, headers: res.headers || {} })
    );
    req.setTimeout((opts && opts.timeoutMs) || UPSTREAM_TIMEOUT_MS, () => {
      try { req.destroy(Object.assign(new Error("upstream_timeout"), { code: "upstream_timeout" })); } catch (_) { /* ignore */ }
    });
    req.on("error", (e) => reject(e));
    req.end(text);
  });
}

/* ── 网关实例 ───────────────────────────────────────────────────────── */

function createGateway(opts) {
  const o = opts || {};
  const dataRoot = String(o.dataRoot || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  const now = typeof o.now === "function" ? o.now : () => Date.now();
  const getCatalog = typeof o.catalog === "function"
    ? o.catalog
    : () => ({ ok: true, active: {}, providers: [] });
  const authFor = typeof o.authFor === "function"
    ? o.authFor
    : (p) => ({ api_key: typeof o.keyFor === "function" ? o.keyFor(p) : "", base_url: p && p.base_url });
  const sourceOf = typeof o.sourceOf === "function" ? o.sourceOf : () => "catalog";
  const auditHook = typeof o.audit === "function" ? o.audit : null;

  let server = null;
  let boundPort = 0;
  const stats = { requests: 0, ok: 0, failed: 0, started_at: 0 };
  const rate = new Map();
  const usage = new Map();

  function catalogSafe() {
    try {
      const c = getCatalog();
      if (!c || typeof c !== "object") return { ok: false, providers: [], active: {} };
      const providers = (Array.isArray(c.providers) ? c.providers : [])
        .filter((p) => Boolean(p))
        .map((p) => {
          if (!p || !Object.prototype.hasOwnProperty.call(p, "api_key")) return p;
          const copy = Object.assign({}, p);
          delete copy.api_key;
          return copy;
        });
      return Object.assign({}, c, { providers });
    } catch (_) {
      return { ok: false, providers: [], active: {} };
    }
  }

  function authForProvider(p) {
    let a = {};
    try {
      a = authFor(p) || {};
    } catch (_) {
      a = {};
    }
    return {
      api_key: String(a.api_key || "").trim(),
      base_url: String(a.base_url || (p && p.base_url) || "").trim().replace(/\/+$/, ""),
    };
  }

  function providerUsable(p) {
    if (!p || !p.id) return null;
    if (p.adapter_status && String(p.adapter_status) !== "ready") return null;
    if (p.gateway && !providerModels(p).length) return null;
    const auth = authForProvider(p);
    if (!auth.api_key || !auth.base_url) return null;
    return auth;
  }

  function needsOfficialLogin(p) {
    return (
      String((p && p.adapter_status) || "") === "requires_activation" ||
      String((p && p.auth_mode) || "").toLowerCase() === "workbuddy_account" ||
      String((p && p.adapter_kind) || "").toLowerCase() === "workbuddy_cloud" ||
      Boolean(p && p.requires_public_config)
    );
  }

  function accountDocOf(catalog, persist) {
    return llmAccounts.syncCatalog(dataRoot, catalog, {
      keyOf: (p) => authForProvider(p).api_key,
      sourceOf,
      now: now(),
      persist: Boolean(persist),
    });
  }

  /** 请求的 model → 有序候选链：显式别名 → 声明该模型的可用 provider → routing 规则链兜底。 */
  function planCandidates(catalog, requestedModel, accountsDoc, t) {
    const providers = Array.isArray(catalog.providers) ? catalog.providers : [];
    const activeId = String((catalog.active && catalog.active.provider_id) || "").toLowerCase();
    const raw = String(requestedModel || "").trim();
    const alias = splitAlias(raw);
    const skipped = [];
    const rawCandidates = [];
    const seen = new Set();

    const collect = (p, model) => {
      if (!p || !model) return false;
      const key = String(p.id).toLowerCase() + "::" + model;
      if (seen.has(key)) return false;
      seen.add(key);
      const auth = providerUsable(p);
      if (!auth) {
        skipped.push({
          provider_id: String(p.id),
          model,
          reason: needsOfficialLogin(p) ? "requires_official_login" : "not_configured",
        });
        return false;
      }
      rawCandidates.push({
        provider_id: String(p.id),
        provider_key: String(p.id).toLowerCase(),
        label: p.label || p.id,
        model,
        base_url: auth.base_url,
        api_key: auth.api_key,
      });
      return true;
    };

    const addBare = (model) => {
      /* 只认 provider 目录里声明过的模型：出口是白名单，不让外部拿任意模型名
         去猜供应商能收什么，也避免未声明模型被误判成 200。 */
      for (const p of providers) {
        if (providerModels(p).includes(model)) collect(p, model);
      }
    };

    const profile = llmRouter.PROFILE_IDS.includes(raw) ? raw : "default";
    const routing = llmRouter.loadRouting(dataRoot);
    const pool = llmRouter.poolFromCatalog(catalog);
    const chain = llmRouter.planChain(routing, pool, { profile });
    const appendChain = () => {
      for (const e of chain) {
        const p = providers.find((x) => String(x.id).toLowerCase() === String(e.provider_id).toLowerCase());
        if (p) collect(p, String(e.model || ""));
      }
    };

    if (llmRouter.PROFILE_IDS.includes(raw) || raw === "auto") {
      appendChain();
    } else {
      let explicit = null;
      if (alias.prefix) {
        explicit = findProvider(providers, alias.prefix);
        if (explicit) collect(explicit, alias.model);
      }
      if (!explicit) {
        addBare(alias.prefix ? raw : alias.model);
        if (alias.prefix && !rawCandidates.length) addBare(alias.model);
      }
      /* 只有主选真的可派发时才接上「优先规则」兜底链；显式别名指向未配置/待授权
         的 provider 时如实报错，不静默换成别家模型。 */
      if (rawCandidates.length > 0) appendChain();
    }

    const candidates = [];
    for (const c of rawCandidates) {
      const acct = accountsDoc.accounts[c.provider_key];
      if (acct) {
        const state = llmAccounts.effectiveState(acct, t);
        if (state !== llmAccounts.ACCOUNT_STATES.READY) {
          skipped.push({
            provider_id: c.provider_id,
            model: c.model,
            account_id: acct.id,
            reason: state,
            retry_at: state === llmAccounts.ACCOUNT_STATES.COOLDOWN ? acct.cooldown_until : 0,
          });
          continue;
        }
        candidates.push(Object.assign({}, c, { account_id: acct.id }));
      } else {
        candidates.push(Object.assign({}, c, { account_id: c.provider_key }));
      }
    }
    return { requested: raw, candidates, skipped };
  }

  function writeAudit(entry) {
    const line = Object.assign({ at: new Date(now()).toISOString() }, entry);
    try {
      const p = auditPath(dataRoot);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.appendFileSync(p, JSON.stringify(line) + "\n");
    } catch (_) { /* 审计写失败不影响响应 */ }
    if (auditHook) {
      try { auditHook(line); } catch (_) { /* ignore */ }
    }
  }

  function sendJson(res, status, body, extraHeaders) {
    const text = JSON.stringify(body);
    res.writeHead(status, Object.assign({
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(text),
      "Cache-Control": "no-store",
    }, extraHeaders || {}));
    res.end(text);
  }

  function sendErr(res, status, code, message, type, extraHeaders) {
    sendJson(res, status, {
      error: { message: sanitizeText(message || code), type: type || "invalid_request_error", code: String(code || "error") },
    }, extraHeaders);
  }

  function bearerOf(req) {
    const h = String((req.headers && req.headers["authorization"]) || "").trim();
    const m = /^Bearer\s+(.+)$/i.exec(h);
    if (m) return m[1].trim();
    return String((req.headers && req.headers["x-api-key"]) || "").trim();
  }

  function rateAllow(keyRecord, t) {
    const limit = Math.max(1, Number(keyRecord.rate_limit_per_min) || DEFAULT_RATE_LIMIT);
    const st = rate.get(keyRecord.id) || { windowStart: t, count: 0 };
    if (t - st.windowStart >= RATE_WINDOW_MS) {
      st.windowStart = t;
      st.count = 0;
    }
    if (st.count >= limit) {
      rate.set(keyRecord.id, st);
      return { ok: false, retry_after_s: Math.max(1, Math.ceil((st.windowStart + RATE_WINDOW_MS - t) / 1000)) };
    }
    st.count += 1;
    rate.set(keyRecord.id, st);
    return { ok: true };
  }

  function touchKey(id, t) {
    const u = usage.get(id) || { requests: 0, last_used_at: 0 };
    u.requests += 1;
    u.last_used_at = t;
    usage.set(id, u);
  }

  function auditBase(keyRecord, requested, stream) {
    return {
      key_id: keyRecord ? keyRecord.id : "",
      key_tail: keyRecord ? keyRecord.tail : "",
      model: sanitizeText(requested || "").slice(0, 120),
      stream: Boolean(stream),
    };
  }

  function handleModels(res, keyRecord, t0) {
    const catalog = catalogSafe();
    const accountsDoc = accountDocOf(catalog, false);
    const providers = Array.isArray(catalog.providers) ? catalog.providers : [];
    const data = [];
    const seen = new Set();
    const createdAt = Math.floor((stats.started_at || now()) / 1000);
    for (const p of providers) {
      if (!providerUsable(p)) continue;
      const acct = accountsDoc.accounts[String(p.id).toLowerCase()];
      if (acct && llmAccounts.effectiveState(acct, now()) !== llmAccounts.ACCOUNT_STATES.READY) continue;
      for (const m of providerModels(p)) {
        const id = String(p.id) + "/" + m;
        if (seen.has(id)) continue;
        seen.add(id);
        data.push({
          id,
          object: "model",
          created: createdAt,
          owned_by: String(p.id),
          provider_id: String(p.id),
          model: m,
        });
      }
    }
    /* 路由别名：把账号池的优先规则链也作为可选项暴露给本地 Agent；
       只有真能派发出候选时才出现，不展示空链。 */
    for (const profile of llmRouter.PROFILE_IDS) {
      if (seen.has(profile)) continue;
      const plan = planCandidates(catalog, profile, accountsDoc, now());
      if (!plan.candidates.length) continue;
      seen.add(profile);
      data.push({
        id: profile,
        object: "model",
        created: createdAt,
        owned_by: "bitbot",
        routing_profile: profile,
      });
    }
    touchKey(keyRecord.id, now());
    writeAudit(Object.assign(auditBase(keyRecord, "*", false), {
      provider_id: "*", upstream_model: "", account_id: "", ok: true, status: 200,
      ms: now() - t0, error_code: "",
    }));
    sendJson(res, 200, { object: "list", data });
  }

  function sendFormatErr(res, format, status, code, message, type, extraHeaders) {
    if (format === "anthropic") {
      return sendJson(res, status, llmAnthropicBridge.errorBody(llmAnthropicBridge.anthropicErrorType(status), sanitizeText(message || code)), extraHeaders);
    }
    return sendErr(res, status, code, message, type, extraHeaders);
  }

  async function handleChat(req, res, keyRecord, t0) {
    const t = now();
    stats.requests += 1;
    touchKey(keyRecord.id, t);
    let body = null;
    try {
      const raw = await readBody(req, MAX_BODY_BYTES);
      body = JSON.parse(raw);
    } catch (e) {
      stats.failed += 1;
      const tooBig = e && e.code === "body_too_large";
      const code = tooBig ? "body_too_large" : "invalid_json";
      const msg = tooBig ? "request body too large" : "request body must be valid JSON";
      writeAudit(Object.assign(auditBase(keyRecord, "", false), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: tooBig ? 413 : 400, ms: now() - t0, error_code: code }));
      sendErr(res, tooBig ? 413 : 400, code, msg);
      return;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      stats.failed += 1;
      writeAudit(Object.assign(auditBase(keyRecord, "", false), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: 400, ms: now() - t0, error_code: "invalid_request" }));
      sendErr(res, 400, "invalid_request", "request body must be a JSON object");
      return;
    }
    const requested = String(body.model || "").trim();
    const stream = body.stream === true;
    if (!requested) {
      stats.failed += 1;
      writeAudit(Object.assign(auditBase(keyRecord, "", stream), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: 400, ms: now() - t0, error_code: "model_required" }));
      sendErr(res, 400, "model_required", "model is required");
      return;
    }
    if (!Array.isArray(body.messages) || !body.messages.length) {
      stats.failed += 1;
      writeAudit(Object.assign(auditBase(keyRecord, requested, stream), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: 400, ms: now() - t0, error_code: "messages_required" }));
      sendErr(res, 400, "messages_required", "messages must be a non-empty array");
      return;
    }
    for (const m of body.messages) {
      if (!m || typeof m !== "object" || typeof m.role !== "string" || !m.role) {
        stats.failed += 1;
        writeAudit(Object.assign(auditBase(keyRecord, requested, stream), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: 400, ms: now() - t0, error_code: "invalid_message" }));
        sendErr(res, 400, "invalid_message", "each message needs a string role");
        return;
      }
    }
    await completeChat(body, keyRecord, t0, res, { format: "openai", requested, t });
  }

  async function handleAnthropicMessages(req, res, keyRecord, t0) {
    const t = now();
    stats.requests += 1;
    touchKey(keyRecord.id, t);
    let body = null;
    try {
      const raw = await readBody(req, MAX_BODY_BYTES);
      body = JSON.parse(raw);
    } catch (e) {
      stats.failed += 1;
      const tooBig = e && e.code === "body_too_large";
      const code = tooBig ? "body_too_large" : "invalid_json";
      const msg = tooBig ? "request body too large" : "request body must be valid JSON";
      writeAudit(Object.assign(auditBase(keyRecord, "", false), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: tooBig ? 413 : 400, ms: now() - t0, error_code: code }));
      sendFormatErr(res, "anthropic", tooBig ? 413 : 400, code, msg);
      return;
    }
    const conv = llmAnthropicBridge.toOpenAIRequest(body);
    if (!conv.ok) {
      stats.failed += 1;
      const stream = Boolean(body && body.stream === true);
      writeAudit(Object.assign(auditBase(keyRecord, body && body.model, stream), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: 400, ms: now() - t0, error_code: conv.error_code }));
      sendFormatErr(res, "anthropic", 400, conv.error_code, conv.error_message);
      return;
    }
    await completeChat(conv.body, keyRecord, t0, res, { format: "anthropic", requested: conv.model, originalBody: body, t });
  }

  async function handleResponses(req, res, keyRecord, t0) {
    const t = now();
    stats.requests += 1;
    touchKey(keyRecord.id, t);
    let body = null;
    try {
      body = JSON.parse(await readBody(req, MAX_BODY_BYTES));
    } catch (e) {
      stats.failed += 1;
      const tooBig = e && e.code === "body_too_large";
      const code = tooBig ? "body_too_large" : "invalid_json";
      const msg = tooBig ? "request body too large" : "request body must be valid JSON";
      writeAudit(Object.assign(auditBase(keyRecord, "", false), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: tooBig ? 413 : 400, ms: now() - t0, error_code: code }));
      sendErr(res, tooBig ? 413 : 400, code, msg);
      return;
    }
    const conv = llmResponsesBridge.toChatRequest(body);
    if (!conv.ok) {
      stats.failed += 1;
      const stream = Boolean(body && body.stream === true);
      writeAudit(Object.assign(auditBase(keyRecord, body && body.model, stream), { provider_id: "", upstream_model: "", account_id: "", ok: false, status: 400, ms: now() - t0, error_code: conv.error_code }));
      sendErr(res, 400, conv.error_code, conv.error_message, "invalid_request_error");
      return;
    }
    await completeChat(conv.body, keyRecord, t0, res, { format: "responses", requested: conv.model, originalBody: body, t });
  }

  async function handleAnthropicCountTokens(req, res, keyRecord, t0) {
    let body = null;
    try {
      body = JSON.parse(await readBody(req, MAX_BODY_BYTES));
    } catch (_) {
      return sendFormatErr(res, "anthropic", 400, "invalid_json", "request body must be valid JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return sendFormatErr(res, "anthropic", 400, "invalid_request", "request body must be a JSON object");
    }
    if (!Array.isArray(body.messages) || !body.messages.length) {
      return sendFormatErr(res, "anthropic", 400, "messages_required", "messages must be a non-empty array");
    }
    touchKey(keyRecord.id, now());
    const model = String(body.model || "").trim();
    writeAudit(Object.assign(auditBase(keyRecord, model || "*", false), { provider_id: "*", upstream_model: "", account_id: "", ok: true, status: 200, ms: now() - t0, error_code: "" }));
    sendJson(res, 200, { input_tokens: llmAnthropicBridge.approxInputTokens(body) });
  }

  async function completeChat(body, keyRecord, t0, res, opts) {
    const o = opts || {};
    const format = o.format === "anthropic" ? "anthropic" : o.format === "responses" ? "responses" : "openai";
    const requested = String(o.requested || body.model || "").trim();
    const stream = body.stream === true;
    const t = o.t !== undefined ? Number(o.t) : now();
    const catalog = catalogSafe();
    const accountsDoc = accountDocOf(catalog, true);
    const plan = planCandidates(catalog, requested, accountsDoc, t);
    if (!plan.candidates.length) {
      stats.failed += 1;
      const sk = plan.skipped;
      let status = 404;
      let code = "model_not_found";
      let message = "model " + requested + " is not available on any configured account";
      let extra = {};
      if (sk.some((s) => s.reason === "cooldown") && sk.every((s) => s.reason === "cooldown")) {
        status = 503;
        code = "all_accounts_cooldown";
        const nextAt = Math.min.apply(null, sk.map((s) => Number(s.retry_at) || (t + 1000)));
        const waitS = Math.max(1, Math.ceil((nextAt - t) / 1000));
        extra = { "Retry-After": String(waitS) };
        message = "all accounts for " + requested + " are cooling down; retry in " + waitS + "s";
      } else if (sk.some((s) => s.reason === "requires_official_login")) {
        status = 503;
        code = "provider_requires_official_login";
        message = "this provider requires official account login before the gateway can route it";
      } else if (sk.some((s) => s.reason === "requires_login" || s.reason === "not_configured")) {
        status = 503;
        code = "provider_not_configured";
        message = "no configured key/account can serve " + requested;
      }
      writeAudit(Object.assign(auditBase(keyRecord, requested, stream), { provider_id: "", upstream_model: "", account_id: "", ok: false, status, ms: now() - t0, error_code: code }));
      sendFormatErr(res, format, status, code, message, status >= 500 ? "service_unavailable" : "invalid_request_error", extra);
      return;
    }

    let lastErr = null;
    for (const cand of plan.candidates) {
      const payload = buildPayload(body, cand.model, stream);
      if (stream) {
        let up;
        try {
          up = await openUpstream(cand, payload, { stream: true, timeoutMs: UPSTREAM_TIMEOUT_MS });
        } catch (e) {
          llmAccounts.recordFailure(dataRoot, cand.account_id, { error_code: (e && e.code) || "network_error", now: now() });
          lastErr = { status: 502, code: "upstream_unreachable", message: "upstream request failed" };
          continue;
        }
        if (up.status >= 400) {
          const text = await readLimited(up.res, 16384);
          const code = upstreamErrorCode(text, up.status);
          const ra = retryAfterMs(up.headers);
          llmAccounts.recordFailure(dataRoot, cand.account_id, { http_status: up.status, error_code: code, retry_after_ms: ra, now: now() });
          const outStatus = up.status === 401 || up.status === 403 ? 502 : up.status;
          lastErr = { status: outStatus, code: "upstream_" + sanitizeText(code || up.status).replace(/\s+/g, "_").slice(0, 48), message: upstreamErrorMessage(text) };
          if (isRetryableStatus(up.status)) continue;
          break;
        }
        await pipeStream(res, up, cand, requested, keyRecord, t0, { format, body });
        return;
      }

      let up;
      try {
        up = await openUpstream(cand, payload, { stream: false, timeoutMs: UPSTREAM_TIMEOUT_MS });
      } catch (e) {
        llmAccounts.recordFailure(dataRoot, cand.account_id, { error_code: (e && e.code) || "network_error", now: now() });
        lastErr = { status: 502, code: "upstream_unreachable", message: "upstream request failed" };
        continue;
      }
      const text = await readLimited(up.res, MAX_UPSTREAM_BYTES);
      if (up.status >= 400) {
        const code = upstreamErrorCode(text, up.status);
        const ra = retryAfterMs(up.headers);
        llmAccounts.recordFailure(dataRoot, cand.account_id, { http_status: up.status, error_code: code, retry_after_ms: ra, now: now() });
        const outStatus = up.status === 401 || up.status === 403 ? 502 : up.status;
        lastErr = { status: outStatus, code: "upstream_" + sanitizeText(code || up.status).replace(/\s+/g, "_").slice(0, 48), message: upstreamErrorMessage(text) };
        if (isRetryableStatus(up.status)) continue;
        break;
      }
      let json = null;
      try {
        json = JSON.parse(text);
      } catch (_) {
        json = null;
      }
      if (!json || !Array.isArray(json.choices) || !json.choices.length) {
        llmAccounts.recordFailure(dataRoot, cand.account_id, { error_code: "empty_response", now: now() });
        lastErr = { status: 502, code: "upstream_empty_response", message: "upstream returned no choices" };
        continue;
      }
      llmAccounts.recordSuccess(dataRoot, cand.account_id, { now: now() });
      stats.ok += 1;
      writeAudit(Object.assign(auditBase(keyRecord, requested, false), {
        provider_id: cand.provider_id, upstream_model: cand.model, account_id: cand.account_id,
        ok: true, status: 200, ms: now() - t0, error_code: "",
      }));
      const headers = { "X-BitBot-Provider": cand.provider_id, "X-BitBot-Model": cand.model };
      if (format === "anthropic") {
        sendJson(res, 200, llmAnthropicBridge.toAnthropicResponse(json, requested), headers);
      } else if (format === "responses") {
        sendJson(res, 200, llmResponsesBridge.toResponse(json, requested), headers);
      } else {
        json.model = requested;
        sendJson(res, 200, json, headers);
      }
      return;
    }

    stats.failed += 1;
    const status = lastErr && lastErr.status ? lastErr.status : 503;
    const code = lastErr ? lastErr.code : "no_available_account";
    const message = lastErr ? lastErr.message : "no available account";
    writeAudit(Object.assign(auditBase(keyRecord, requested, stream), {
      provider_id: "", upstream_model: "", account_id: "", ok: false, status, ms: now() - t0, error_code: code,
    }));
    sendFormatErr(res, format, status, code, message, status >= 500 ? "upstream_error" : "invalid_request_error");
  }

  function pipeStream(res, up, cand, requested, keyRecord, t0, opts) {
    return new Promise((resolve) => {
      const format = opts && opts.format === "anthropic" ? "anthropic" : opts && opts.format === "responses" ? "responses" : "openai";
      const encoder = format === "anthropic" ? llmAnthropicBridge.createStreamEncoder(requested) : format === "responses" ? llmResponsesBridge.createStreamEncoder(requested) : null;
      let streamUsage = {};
      let headersSent = false;
      let buffer = "";
      let done = false;
      let sawDone = false;
      let finishReason = "";
      let contentChars = 0;
      let failedCode = "";
      let clientClosed = false;

      const start = () => {
        if (headersSent) return;
        headersSent = true;
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-BitBot-Provider": cand.provider_id,
          "X-BitBot-Model": cand.model,
        });
        if (encoder) {
          const hello = encoder.start();
          if (hello && !res.writableEnded) res.write(hello);
        }
      };
      const writeLine = (line) => {
        if (!res.writableEnded) res.write(line + "\n");
      };
      const emitData = (payload) => {
        const p = String(payload || "").trim();
        if (!p) return;
        if (p === "[DONE]") {
          if (!headersSent) start();
          if (!encoder) {
            writeLine("data: [DONE]");
            writeLine("");
          }
          sawDone = true;
          return;
        }
        let j;
        try {
          j = JSON.parse(p);
        } catch (_) {
          return;
        }
        if (!headersSent) start();
        if (j && j.error) {
          failedCode = String(j.error.code || j.error.type || "upstream_stream_error");
          if (encoder) {
            const badText = encoder.error(format === "anthropic" ? "api_error" : "server_error", sanitizeText(j.error.message || "upstream stream error"));
            if (badText && !res.writableEnded) res.write(badText);
            return;
          }
          writeLine("data: " + JSON.stringify({
            error: { message: sanitizeText(j.error.message || "upstream stream error"), type: "upstream_error", code: failedCode },
          }));
          writeLine("");
          return;
        }
        if (j && typeof j === "object") {
          if (encoder && j.usage && typeof j.usage === "object") streamUsage = j.usage;
          const ch = Array.isArray(j.choices) ? j.choices[0] : null;
          if (ch) {
            if (ch.finish_reason) finishReason = String(ch.finish_reason);
            const d = ch.delta;
            if (d && typeof d.content === "string") contentChars += d.content.length;
          }
          if (encoder) {
            const outText = encoder.onChunk(j);
            if (outText && !res.writableEnded) res.write(outText);
            return;
          }
          j.model = requested;
        }
        writeLine("data: " + JSON.stringify(j));
        writeLine("");
      };
      const processBuffer = (final) => {
        let idx;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          let line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (line.startsWith("data:")) emitData(line.slice(5));
        }
        if (final && buffer.trim()) {
          let line = buffer.trim();
          buffer = "";
          if (line.startsWith("data:")) emitData(line.slice(5));
        }
      };
      const finish = () => {
        if (done) return;
        done = true;
        if (!headersSent) start();
        if (encoder && !res.writableEnded) {
          const tail = failedCode && contentChars === 0
            ? encoder.error(format === "anthropic" ? "api_error" : "server_error", sanitizeText(failedCode))
            : encoder.finish(finishReason, streamUsage);
          if (tail) res.write(tail);
        }
        if (!res.writableEnded) res.end();
        const ms = now() - t0;
        if (clientClosed) {
          writeAudit(Object.assign(auditBase(keyRecord, requested, true), {
            provider_id: cand.provider_id, upstream_model: cand.model, account_id: cand.account_id,
            ok: false, status: 499, ms, error_code: "client_closed",
          }));
          resolve();
          return;
        }
        const ok = !failedCode && (sawDone || Boolean(finishReason) || contentChars > 0);
        if (ok) {
          llmAccounts.recordSuccess(dataRoot, cand.account_id, { now: now() });
          stats.ok += 1;
          writeAudit(Object.assign(auditBase(keyRecord, requested, true), {
            provider_id: cand.provider_id, upstream_model: cand.model, account_id: cand.account_id,
            ok: true, status: 200, ms, error_code: "",
          }));
        } else {
          llmAccounts.recordFailure(dataRoot, cand.account_id, { error_code: failedCode || "stream_empty", now: now() });
          stats.failed += 1;
          writeAudit(Object.assign(auditBase(keyRecord, requested, true), {
            provider_id: cand.provider_id, upstream_model: cand.model, account_id: cand.account_id,
            ok: false, status: 200, ms, error_code: failedCode || "stream_empty",
          }));
        }
        resolve();
      };

      res.on("close", () => {
        if (!res.writableEnded) {
          clientClosed = true;
          try { up.res.destroy(); } catch (_) { /* ignore */ }
          if (!done) {
            done = true;
            resolve();
          }
        }
      });
      up.res.setEncoding("utf8");
      up.res.on("data", (chunk) => {
        if (done || clientClosed) return;
        buffer += chunk;
        processBuffer(false);
      });
      up.res.on("end", () => {
        if (done) return;
        processBuffer(true);
        finish();
      });
      up.res.on("error", () => {
        if (done) return;
        failedCode = failedCode || "stream_error";
        finish();
      });
      up.res.on("aborted", () => {
        if (done) return;
        failedCode = failedCode || "stream_aborted";
        finish();
      });
    });
  }

  async function handleRequest(req, res) {
    const t0 = now();
    try {
      if (!isLoopbackAddress(req.socket && req.socket.remoteAddress)) {
        return sendErr(res, 403, "loopback_only", "gateway only accepts loopback clients");
      }
      const url = new URL(req.url || "/", "http://" + LOOPBACK_HOST);
      if (req.method === "GET" && url.pathname === "/healthz") {
        return sendJson(res, 200, { ok: true, service: "bitbot-llm-gateway" });
      }
      if (!url.pathname.startsWith("/v1/")) {
        return sendErr(res, 404, "not_found", "route not found");
      }
      const anthropicPath = url.pathname === "/v1/messages" || url.pathname === "/v1/messages/count_tokens";
      const fail = (status, code, message, type, extra) => sendFormatErr(res, anthropicPath ? "anthropic" : "openai", status, code, message, type, extra);
      const cfg = loadConfig(dataRoot);
      const keyRecord = verifyKey(cfg, bearerOf(req));
      if (!keyRecord) {
        return fail(401, "invalid_api_key", "missing or invalid gateway key", "authentication_error");
      }
      const rl = rateAllow(keyRecord, now());
      if (!rl.ok) {
        return fail(429, "rate_limit_exceeded", "too many requests for this gateway key", "rate_limit_error", { "Retry-After": String(rl.retry_after_s) });
      }
      if (req.method === "GET" && url.pathname === "/v1/models") {
        return handleModels(res, keyRecord, t0);
      }
      if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        return await handleChat(req, res, keyRecord, t0);
      }
      if (req.method === "POST" && url.pathname === "/v1/messages") {
        return await handleAnthropicMessages(req, res, keyRecord, t0);
      }
      if (req.method === "POST" && url.pathname === "/v1/messages/count_tokens") {
        return await handleAnthropicCountTokens(req, res, keyRecord, t0);
      }
      if (req.method === "POST" && url.pathname === "/v1/responses") {
        return await handleResponses(req, res, keyRecord, t0);
      }
      return fail(404, "not_found", "route not found", "invalid_request_error");
    } catch (err) {
      if (!res.headersSent) {
        sendErr(res, 500, "gateway_error", sanitizeText((err && err.message) || err), "server_error");
      } else {
        try { res.end(); } catch (_) { /* ignore */ }
      }
    }
  }

  function status() {
    const cfg = loadConfig(dataRoot);
    const running = Boolean(server && server.listening);
    return {
      ok: true,
      enabled: Boolean(cfg.enabled),
      running,
      bind: LOOPBACK_HOST,
      port: running ? boundPort : 0,
      url: running ? "http://" + LOOPBACK_HOST + ":" + boundPort + "/v1" : "",
      keys: publicKeys(cfg, usage),
      stats: { requests: stats.requests, ok: stats.ok, failed: stats.failed },
      pretend_ready: false,
    };
  }

  async function start(startOpts) {
    const cfg = loadConfig(dataRoot);
    if (server && server.listening) {
      if (!cfg.enabled) {
        cfg.enabled = true;
        saveConfig(dataRoot, cfg);
      }
      return status();
    }
    const so = startOpts || {};
    const port = clampPort(so.port !== undefined ? so.port : cfg.port);
    const srv = http.createServer((req, res) => {
      Promise.resolve(handleRequest(req, res)).catch(() => {
        try { res.destroy(); } catch (_) { /* ignore */ }
      });
    });
    await new Promise((resolve, reject) => {
      const onErr = (e) => {
        srv.removeListener("listening", onOk);
        const code = e && e.code === "EADDRINUSE" ? "port_in_use" : "listen_failed";
        reject(Object.assign(new Error(code), { code }));
      };
      const onOk = () => {
        srv.removeListener("error", onErr);
        resolve();
      };
      srv.once("error", onErr);
      srv.once("listening", onOk);
      srv.listen(port, LOOPBACK_HOST);
    });
    server = srv;
    boundPort = srv.address().port;
    stats.started_at = now();
    cfg.enabled = true;
    /* 第 267 轮：端口为 0（临时端口）时把**实际绑定端口**写回配置，下次启动仍用它 ——
       否则写进本机 Agent（如 WorkBuddy models.json）的网关地址每次重启都失效。 */
    cfg.port = boundPort;
    cfg.updated_at = now();
    saveConfig(dataRoot, cfg);
    return status();
  }

  async function stop() {
    const cfg = loadConfig(dataRoot);
    cfg.enabled = false;
    cfg.updated_at = now();
    saveConfig(dataRoot, cfg);
    if (!server) return status();
    const srv = server;
    server = null;
    boundPort = 0;
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        srv.close(done);
      } catch (_) {
        done();
      }
      const timer = setTimeout(done, 500);
      if (timer && typeof timer.unref === "function") timer.unref();
    });
    return status();
  }

  function accountsView() {
    const doc = accountDocOf(catalogSafe(), true);
    const t = now();
    const view = llmAccounts.publicView(doc, { now: t });
    return {
      ok: true,
      accounts: view.accounts,
      counts: view.counts,
      plan: llmAccounts.keepalivePlan(doc, { now: t }),
      pretend_ready: false,
    };
  }

  function refreshAccounts() {
    llmAccounts.clearExpiredCooldowns(dataRoot, now());
    return accountsView();
  }

  return {
    dataRoot,
    start,
    stop,
    status,
    accountsView,
    refreshAccounts,
    planCandidates: (model) => {
      const catalog = catalogSafe();
      return planCandidates(catalog, model, accountDocOf(catalog, false), now());
    },
  };
}

module.exports = {
  LOOPBACK_HOST,
  GATEWAY_VERSION,
  DEFAULT_RATE_LIMIT,
  gatewayPath,
  auditPath,
  emptyConfig,
  normalizeConfig,
  loadConfig,
  saveConfig,
  hashKey,
  createKey,
  revokeKey,
  issueEphemeralKey,
  revokeEphemeralKey,
  setSharedGateway,
  getSharedGateway,
  verifyKey,
  publicKeys,
  isLoopbackAddress,
  sanitizeText,
  buildPayload,
  createGateway,
};
