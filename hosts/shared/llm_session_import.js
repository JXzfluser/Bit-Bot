"use strict";

/**
 * llm_session_import.js — 第 228 轮：个人实验模式 · 会话凭据导入（Magpie 式，风险自担）。
 *
 * 为什么有它（用户原话）：
 *   「对啊，我也可以按这个方式来实现啊」
 *
 * 做法与红线：
 *   - 默认**关闭**；用户必须显式确认风险（enable 时带 accept_risk:true）才能用；
 *   - 只接受用户自己提供的 OpenAI 兼容端点 + 会话凭据（token），由用户自行从
 *     自己已登录的客户端/自建反代里取出；本模块**不内置任何平台私有接口**、
 *     **不破解加密信封**（WorkBuddy $wbEncrypted）、**不读应用沙箱 Cookie**；
 *   - 凭据不入 data/ JSON：token 写到 .env.local 的独立 env_key（由 IPC 负责），
 *     data/llm/session_imports.json 只留 provider_id / 掩码尾 4 位 / 元数据；
 *   - 导入后就是一条普通 provider：模型池、优先规则、多账号会话、标准协议出口
 *     （/v1）全部复用既有链路，不另起第二套路由。
 *
 * 数据文件：
 *   <DATA_ROOT>/llm/experimental.json     { version, enabled, risk_accepted_at, updated_at }
 *   <DATA_ROOT>/llm/session_imports.json  { version, imports: { "<import_id>": {...} } }
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const EXPERIMENTAL_VERSION = 1;
const IMPORTS_VERSION = 1;

function llmDir(dataRoot) {
  const root = String(dataRoot || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  return path.join(root, "llm");
}

function experimentalPath(dataRoot) {
  return path.join(llmDir(dataRoot), "experimental.json");
}

function importsPath(dataRoot) {
  return path.join(llmDir(dataRoot), "session_imports.json");
}

function nowMs(now) {
  const n = Number(now);
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

/* ── 风险闸门（默认关闭） ───────────────────────────────────────────── */

function emptyExperimental() {
  return { version: EXPERIMENTAL_VERSION, enabled: false, risk_accepted_at: 0, updated_at: 0 };
}

function normalizeExperimental(raw) {
  const out = emptyExperimental();
  if (!raw || typeof raw !== "object") return out;
  out.enabled = Boolean(raw.enabled);
  out.risk_accepted_at = Number(raw.risk_accepted_at) || 0;
  out.updated_at = Number(raw.updated_at) || 0;
  return out;
}

function loadExperimental(dataRoot) {
  try {
    return normalizeExperimental(JSON.parse(fs.readFileSync(experimentalPath(dataRoot), "utf8")));
  } catch (_) {
    return emptyExperimental();
  }
}

function saveExperimental(dataRoot, state) {
  const next = normalizeExperimental(state);
  writeJsonAtomic(experimentalPath(dataRoot), next);
  return next;
}

/** 必须 acceptRisk === true 才打开；未确认风险一律拒绝，不默认帮用户开。 */
function enableExperimental(dataRoot, opts) {
  const o = opts || {};
  if (o.acceptRisk !== true) {
    return { ok: false, error_code: "risk_not_accepted", error: "risk acknowledgement required" };
  }
  const t = nowMs(o.now);
  const prev = loadExperimental(dataRoot);
  const next = saveExperimental(dataRoot, {
    version: EXPERIMENTAL_VERSION,
    enabled: true,
    risk_accepted_at: prev.risk_accepted_at || t,
    updated_at: t,
  });
  return { ok: true, state: next };
}

function disableExperimental(dataRoot, opts) {
  const t = nowMs(opts && opts.now);
  const prev = loadExperimental(dataRoot);
  const next = saveExperimental(dataRoot, {
    version: EXPERIMENTAL_VERSION,
    enabled: false,
    risk_accepted_at: prev.risk_accepted_at || 0,
    updated_at: t,
  });
  return { ok: true, state: next };
}

/* ── 导入记录（不存 token） ─────────────────────────────────────────── */

function emptyImports() {
  return { version: IMPORTS_VERSION, imports: {} };
}

function normalizeImportRecord(raw, fallbackId) {
  const r = raw && typeof raw === "object" ? raw : {};
  const id = String(r.id || fallbackId || "").trim().toLowerCase();
  if (!id) return null;
  const models = Array.isArray(r.models) ? r.models.map((x) => String(x || "").trim()).filter(Boolean) : [];
  return {
    id,
    provider_id: String(r.provider_id || "").trim().toLowerCase(),
    label: String(r.label || "session").slice(0, 60),
    base_url: String(r.base_url || "").slice(0, 512),
    model: String(r.model || "").slice(0, 120),
    models,
    env_key: String(r.env_key || "").slice(0, 100),
    key_tail: String(r.key_tail || "").slice(-4),
    auth_style: "bearer",
    created_at: Number(r.created_at) || 0,
  };
}

function normalizeImports(raw) {
  const out = emptyImports();
  const src = raw && typeof raw === "object" && raw.imports && typeof raw.imports === "object" ? raw.imports : {};
  for (const [k, v] of Object.entries(src)) {
    const rec = normalizeImportRecord(v, k);
    if (rec && rec.provider_id) out.imports[rec.id] = rec;
  }
  return out;
}

function loadImports(dataRoot) {
  try {
    return normalizeImports(JSON.parse(fs.readFileSync(importsPath(dataRoot), "utf8")));
  } catch (_) {
    return emptyImports();
  }
}

function saveImports(dataRoot, doc) {
  const next = normalizeImports(doc);
  writeJsonAtomic(importsPath(dataRoot), next);
  return next;
}

function listImports(dataRoot) {
  const doc = loadImports(dataRoot);
  return Object.values(doc.imports)
    .map((r) => ({
      id: r.id,
      provider_id: r.provider_id,
      label: r.label,
      base_url: r.base_url,
      model: r.model,
      models: r.models.slice(),
      env_key: r.env_key,
      key_tail: r.key_tail,
      masked_key: r.key_tail ? "****" + r.key_tail : "",
      auth_style: r.auth_style,
      created_at: r.created_at,
    }))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id));
}

/* ── 输入校验 / provider 组装 ───────────────────────────────────────── */

function last4(v) {
  const s = String(v || "").trim();
  return s.length <= 4 ? "" : s.slice(-4);
}

function slugify(label) {
  const s = String(label || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (s || "session").slice(0, 14).replace(/-+$/g, "") || "session";
}

/**
 * 校验用户自填的会话导入：
 *   - base_url 必须是 http(s) URL，不带内嵌账号密码；不接受 file/data 等协议；
 *   - token 非空、无换行/控制字符（防 header 注入）、长度 ≥ 6；
 *   - auth_style 只支持 bearer（Cookie 型会话不在本功能内，避免假装能直连）；
 *   - model 必填；models 可多填，自动去重并把 model 放第一位。
 */
function validateImportInput(payload) {
  const p = payload && typeof payload === "object" ? payload : {};
  const label = String(p.label || "").trim().slice(0, 60) || "session";
  const rawUrl = String(p.base_url || "").trim();
  if (!rawUrl) return { ok: false, error_code: "base_url_required", error: "base_url is required" };
  let u;
  try {
    u = new URL(rawUrl);
  } catch (_) {
    return { ok: false, error_code: "invalid_base_url", error: "base_url must be a valid URL" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, error_code: "invalid_base_url_protocol", error: "base_url must use http/https" };
  }
  if (!u.hostname) return { ok: false, error_code: "invalid_base_url", error: "base_url needs a host" };
  if (u.username || u.password) {
    return { ok: false, error_code: "base_url_has_credentials", error: "put the token in the token field, not in the URL" };
  }
  const base_url = rawUrl.replace(/\/+$/, "");

  const model = String(p.model || "").trim().slice(0, 120);
  if (!model) return { ok: false, error_code: "model_required", error: "model is required" };
  const rawModels = Array.isArray(p.models) ? p.models : String(p.models || "").split(/[,\n]/);
  const models = [];
  const seen = new Set();
  for (const m of [model].concat(rawModels.map((x) => String(x || "").trim()).filter(Boolean))) {
    if (!m || seen.has(m)) continue;
    seen.add(m);
    models.push(m.slice(0, 120));
  }

  const token = String(p.token || "").trim();
  if (!token) return { ok: false, error_code: "token_required", error: "token is required" };
  if (token.length < 6) return { ok: false, error_code: "token_too_short", error: "token is too short" };
  if (token.length > 4096) return { ok: false, error_code: "token_too_long", error: "token is too long" };
  if (/[\r\n]/.test(token)) return { ok: false, error_code: "token_invalid", error: "token must be a single line" };

  const authStyle = String(p.auth_style || "bearer").trim().toLowerCase();
  if (authStyle !== "bearer") {
    return { ok: false, error_code: "unsupported_auth_style", error: "only bearer token import is supported" };
  }

  return {
    ok: true,
    value: { label, base_url, model, models, token, auth_style: "bearer" },
  };
}

/** 组装要写入 providers.json 的 provider 行 + 导入记录（不落 token）。 */
function prepareImport(dataRoot, payload, opts) {
  const o = opts || {};
  const t = nowMs(o.now);
  if (!loadExperimental(dataRoot).enabled) {
    return { ok: false, error_code: "experimental_disabled", error: "experimental mode is off" };
  }
  const v = validateImportInput(payload);
  if (!v.ok) return v;
  const exist = new Set((Array.isArray(o.existingProviderIds) ? o.existingProviderIds : []).map((x) => String(x || "").trim().toLowerCase()));
  const suffix = crypto.randomBytes(3).toString("hex");
  const slug = slugify(v.value.label);
  const provider_id = "session-" + slug + "-" + suffix;
  const env_key = "BITBOT_LLM_SESSION_" + slug.replace(/-/g, "_").toUpperCase() + "_" + suffix.toUpperCase() + "_API_KEY";
  if (exist.has(provider_id)) {
    return { ok: false, error_code: "duplicate_id", error: "duplicate provider id" };
  }
  const importId = "imp_" + suffix;
  const provider = {
    id: provider_id,
    label: v.value.label,
    base_url: v.value.base_url,
    model: v.value.model,
    models: v.value.models,
    env_key,
    api_key: v.value.token,
  };
  const record = {
    id: importId,
    provider_id,
    label: v.value.label,
    base_url: v.value.base_url,
    model: v.value.model,
    models: v.value.models,
    env_key,
    key_tail: last4(v.value.token),
    auth_style: "bearer",
    created_at: t,
  };
  return { ok: true, provider, record };
}

function recordImport(dataRoot, record) {
  const rec = normalizeImportRecord(record);
  if (!rec || !rec.provider_id) return { ok: false, error_code: "invalid_record" };
  const doc = loadImports(dataRoot);
  doc.imports[rec.id] = rec;
  saveImports(dataRoot, doc);
  return { ok: true, record: rec };
}

function removeImport(dataRoot, id) {
  const want = String(id || "").trim().toLowerCase();
  const doc = loadImports(dataRoot);
  const rec = doc.imports[want];
  if (!rec) return { ok: false, error_code: "import_not_found", error: "import not found" };
  delete doc.imports[want];
  saveImports(dataRoot, doc);
  return { ok: true, record: rec };
}

module.exports = {
  EXPERIMENTAL_VERSION,
  IMPORTS_VERSION,
  experimentalPath,
  importsPath,
  emptyExperimental,
  normalizeExperimental,
  loadExperimental,
  saveExperimental,
  enableExperimental,
  disableExperimental,
  emptyImports,
  normalizeImports,
  loadImports,
  saveImports,
  listImports,
  validateImportInput,
  prepareImport,
  recordImport,
  removeImport,
  last4,
  slugify,
};
