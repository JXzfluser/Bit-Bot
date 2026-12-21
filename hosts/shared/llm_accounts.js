"use strict";

/**
 * llm_accounts.js — 第 227 轮：多账号会话保持 + 账号权益状态层。
 *
 * 为什么有它（用户原话）：
 *   「账号权益接入 + 标准协议出口 + 多账号会话保持 这个部分功能集成好」
 *
 * 边界（沿用第 220 轮本机授权的诚实红线）：
 *   - accounts.json 只存「会话状态」：账号标识（provider id）、env_key 名、
 *     密钥尾 4 位掩码、冷却截止时间、失败计数、最近成功/使用时间；
 *     **绝不存明文密钥**，明文只在 .env.local / 内存里。
 *   - 账号型模型（WorkBuddy 账号）在拿到官方授权前只能是 requires_official_login，
 *     不假装已登录；没绑定密钥就是 requires_login。
 *   - 失败分诊后进入冷却 / 待重新登录；下一次请求自动跳过不可用账号，
 *     由网关按优先规则换下一个账号 —— 这就是「多账号会话保持」的交换面。
 *
 * 数据文件：<DATA_ROOT>/llm/accounts.json
 *   { version: 1, updated_at, accounts: { "<provider_id>": {...} } }
 */

const fs = require("fs");
const path = require("path");
const { RETIRED_LLM_PROVIDER_IDS } = require("./llm_providers");

const ACCOUNTS_VERSION = 1;
const RATE_COOLDOWN_MS = 60 * 1000;
const SERVER_COOLDOWN_MS = 20 * 1000;
const BILLING_COOLDOWN_MS = 5 * 60 * 1000;
const DEFAULT_PROBE_AFTER_MS = 6 * 60 * 60 * 1000;
const MAX_COOLDOWN_MS = 10 * 60 * 1000;

const ACCOUNT_STATES = Object.freeze({
  READY: "ready",
  COOLDOWN: "cooldown",
  REQUIRES_LOGIN: "requires_login",
  REQUIRES_OFFICIAL_LOGIN: "requires_official_login",
  DISABLED: "disabled",
});

function accountsPath(dataRoot) {
  const root = String(dataRoot || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  return path.join(root, "llm", "accounts.json");
}

function nowMs(now) {
  const n = Number(now);
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

function last4(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  return s.length <= 4 ? "" : s.slice(-4);
}

function emptyAccounts() {
  return { version: ACCOUNTS_VERSION, updated_at: 0, accounts: {} };
}

function normalizeAccount(raw, fallbackId, now) {
  const r = raw && typeof raw === "object" ? raw : {};
  const id = String(r.id || fallbackId || "").trim().toLowerCase();
  if (!id) return null;
  const models = Array.isArray(r.models) ? r.models.map((x) => String(x || "").trim()).filter(Boolean) : [];
  return {
    id,
    provider_id: String(r.provider_id || id).trim().toLowerCase(),
    label: String(r.label || r.provider_id || id).slice(0, 80),
    source: String(r.source || "catalog").slice(0, 40),
    key_env: String(r.key_env || "").slice(0, 80),
    key_tail: String(r.key_tail || "").slice(-4),
    has_key: Boolean(r.has_key),
    requires_official_login: Boolean(r.requires_official_login),
    models,
    cooldown_until: Number(r.cooldown_until) || 0,
    failures: Math.max(0, Math.floor(Number(r.failures) || 0)),
    reauth_required: Boolean(r.reauth_required),
    last_error_code: String(r.last_error_code || "").slice(0, 80),
    last_fail_at: Number(r.last_fail_at) || 0,
    last_ok_at: Number(r.last_ok_at) || 0,
    last_used_at: Number(r.last_used_at) || 0,
    added_at: Number(r.added_at) || now,
    updated_at: Number(r.updated_at) || now,
    disabled: Boolean(r.disabled),
  };
}

function normalizeAccounts(raw) {
  const out = emptyAccounts();
  const src = raw && typeof raw === "object" && raw.accounts && typeof raw.accounts === "object" ? raw.accounts : {};
  const retired = new Set(RETIRED_LLM_PROVIDER_IDS.map((x) => String(x || "").toLowerCase()));
  for (const [k, v] of Object.entries(src)) {
    const a = normalizeAccount(v, k, 0);
    if (a && !retired.has(a.id)) out.accounts[a.id] = a;
  }
  out.updated_at = Number(raw && raw.updated_at) || 0;
  return out;
}

function loadAccounts(dataRoot) {
  try {
    return normalizeAccounts(JSON.parse(fs.readFileSync(accountsPath(dataRoot), "utf8")));
  } catch (_) {
    return emptyAccounts();
  }
}

function saveAccounts(dataRoot, doc) {
  const next = normalizeAccounts(doc);
  next.updated_at = Date.now();
  const file = accountsPath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  return next;
}

/** 目录 → 账号行：保留旧会话字段（冷却/失败/最近成功），密钥只留尾 4 位。 */
function syncCatalog(dataRoot, catalog, opts) {
  const o = opts || {};
  const now = nowMs(o.now);
  const prev = loadAccounts(dataRoot);
  const providers = Array.isArray(catalog)
    ? catalog
    : (catalog && Array.isArray(catalog.providers) ? catalog.providers : []);
  const next = emptyAccounts();

  for (const p of providers) {
    if (!p || !p.id) continue;
    const id = String(p.id).trim().toLowerCase();
    if (p.gateway && !(Array.isArray(p.models) && p.models.length) && !p.model) continue;
    const old = prev.accounts[id] || null;
    let key = "";
    if (typeof o.keyOf === "function") {
      try {
        key = String(o.keyOf(p) || "").trim();
      } catch (_) {
        key = "";
      }
    }
    const hasKey = Boolean(key) || Boolean(p.key_configured);
    const tail = key ? last4(key) : (old ? old.key_tail : "");
    const keyChanged = Boolean(
      old && ((old.has_key !== hasKey) || (tail && old.key_tail && tail !== old.key_tail))
    );
    const models = Array.isArray(p.models) && p.models.length
      ? p.models.map((x) => String(x || "").trim()).filter(Boolean)
      : (p.model ? [String(p.model)] : []);
    const authMode = String(p.auth_mode || "").toLowerCase();
    const adapterKind = String(p.adapter_kind || "").toLowerCase();
    const acct = normalizeAccount({
      id,
      provider_id: id,
      label: p.label || id,
      source: typeof o.sourceOf === "function" ? o.sourceOf(p) : (old ? old.source : "catalog"),
      key_env: p.key_env || p.env_key || (old ? old.key_env : ""),
      key_tail: hasKey ? tail : "",
      has_key: hasKey,
      requires_official_login:
        authMode === "workbuddy_account" ||
        adapterKind === "workbuddy_cloud" ||
        Boolean(p.requires_public_config),
      models,
      cooldown_until: keyChanged ? 0 : (old ? old.cooldown_until : 0),
      failures: keyChanged ? 0 : (old ? old.failures : 0),
      reauth_required: hasKey ? (keyChanged ? false : Boolean(old && old.reauth_required)) : false,
      last_error_code: keyChanged ? "" : (old ? old.last_error_code : ""),
      last_fail_at: old ? old.last_fail_at : 0,
      last_ok_at: old ? old.last_ok_at : 0,
      last_used_at: old ? old.last_used_at : 0,
      added_at: old ? old.added_at : now,
      updated_at: now,
      disabled: old ? old.disabled : false,
    }, id, now);
    if (acct) next.accounts[id] = acct;
  }

  if (o.persist === false) return next;
  return saveAccounts(dataRoot, next);
}

/** 账号此刻能不能接活：只有 ready 才可派发，其余如实说出原因。 */
function effectiveState(acct, now) {
  if (!acct) return ACCOUNT_STATES.DISABLED;
  if (acct.disabled) return ACCOUNT_STATES.DISABLED;
  if (acct.requires_official_login) return ACCOUNT_STATES.REQUIRES_OFFICIAL_LOGIN;
  if (!acct.has_key || acct.reauth_required) return ACCOUNT_STATES.REQUIRES_LOGIN;
  if (Number(acct.cooldown_until) > nowMs(now)) return ACCOUNT_STATES.COOLDOWN;
  return ACCOUNT_STATES.READY;
}

/** 失败分诊：限流 / 余额 / 上游故障 / 鉴权各自对应不同冷却与会话动作。 */
function classifyFailure(info) {
  const i = info || {};
  const status = Number(i.http_status) || 0;
  const code = String(i.error_code || "").toLowerCase();
  if (
    status === 401 || status === 403 ||
    /unauthori[sz]ed|invalid[_-]?api[_-]?key|auth|login_required|token_expired|reauth/.test(code)
  ) {
    return { kind: "auth", cooldown_ms: 0 };
  }
  if (status === 429 || /rate[_-]?limit|too_many|quota|throttl/.test(code)) {
    return { kind: "rate_limit", cooldown_ms: RATE_COOLDOWN_MS };
  }
  if (status === 402 || /insufficient|balance|payment|billing|credit/.test(code)) {
    return { kind: "billing", cooldown_ms: BILLING_COOLDOWN_MS };
  }
  if (status >= 500 || status === 408 || /timeout|network|econn|upstream|unavailable|interrupt|empty_response/.test(code)) {
    return { kind: "upstream", cooldown_ms: SERVER_COOLDOWN_MS };
  }
  return { kind: "client", cooldown_ms: 0 };
}

function _withState(acct, now) {
  return Object.assign({}, acct, { state: effectiveState(acct, now) });
}

/** 失败记账：401/403 标待重新登录；429/5xx/余额进冷却；纯 400 参数错误不冷却。 */
function recordFailure(dataRoot, id, info) {
  const doc = loadAccounts(dataRoot);
  const aid = String(id || "").trim().toLowerCase();
  const acct = doc.accounts[aid];
  if (!acct) return null;
  const i = info || {};
  const now = nowMs(i.now);
  const cls = classifyFailure(i);
  acct.failures += 1;
  acct.last_fail_at = now;
  acct.last_error_code = String(
    i.error_code || (i.http_status ? "http_" + i.http_status : cls.kind)
  ).slice(0, 80);
  if (cls.kind === "auth") {
    acct.reauth_required = true;
    acct.cooldown_until = 0;
  } else if (cls.cooldown_ms > 0) {
    const ra = Number(i.retry_after_ms);
    const ms = Number.isFinite(ra) && ra > 0 ? Math.min(ra, MAX_COOLDOWN_MS) : cls.cooldown_ms;
    acct.cooldown_until = Math.max(Number(acct.cooldown_until) || 0, now + ms);
  }
  acct.updated_at = now;
  saveAccounts(dataRoot, doc);
  return _withState(acct, now);
}

function recordSuccess(dataRoot, id, info) {
  const doc = loadAccounts(dataRoot);
  const aid = String(id || "").trim().toLowerCase();
  const acct = doc.accounts[aid];
  if (!acct) return null;
  const now = nowMs(info && info.now);
  acct.failures = 0;
  acct.cooldown_until = 0;
  acct.reauth_required = false;
  acct.last_error_code = "";
  acct.last_ok_at = now;
  acct.last_used_at = now;
  acct.updated_at = now;
  saveAccounts(dataRoot, doc);
  return _withState(acct, now);
}

/** 只清已到期的冷却（会话刷新时顺手做）；未到期/鉴权失败不碰。 */
function clearExpiredCooldowns(dataRoot, now) {
  const doc = loadAccounts(dataRoot);
  const t = nowMs(now);
  let n = 0;
  for (const acct of Object.values(doc.accounts)) {
    if (Number(acct.cooldown_until) > 0 && Number(acct.cooldown_until) <= t) {
      acct.cooldown_until = 0;
      acct.updated_at = t;
      n += 1;
    }
  }
  if (n) saveAccounts(dataRoot, doc);
  return n;
}

/** 用户点「重试」：清冷却/失败计数/待重登标记；没密钥的仍是 requires_login。 */
function resetAccount(dataRoot, id, now) {
  const doc = loadAccounts(dataRoot);
  const aid = String(id || "").trim().toLowerCase();
  const acct = doc.accounts[aid];
  if (!acct) return null;
  const t = nowMs(now);
  acct.cooldown_until = 0;
  acct.failures = 0;
  acct.reauth_required = false;
  acct.last_error_code = "";
  acct.updated_at = t;
  saveAccounts(dataRoot, doc);
  return _withState(acct, t);
}

/** 多账号轮转：在 ready 账号里挑最久没用过的（同 provider 多账号时天然负载均衡）。 */
function pickReady(doc, opts) {
  const o = opts || {};
  const now = nowMs(o.now);
  const exclude = new Set((o.exclude || []).map((x) => String(x || "").trim().toLowerCase()));
  const wantProvider = o.provider_id ? String(o.provider_id).trim().toLowerCase() : "";
  const list = Object.values((doc && doc.accounts) || {}).filter((a) => {
    if (!a) return false;
    if (wantProvider && a.provider_id !== wantProvider) return false;
    if (exclude.has(a.id)) return false;
    return effectiveState(a, now) === ACCOUNT_STATES.READY;
  });
  list.sort((a, b) => {
    const d = (Number(a.last_used_at) || 0) - (Number(b.last_used_at) || 0);
    return d !== 0 ? d : String(a.id).localeCompare(String(b.id));
  });
  return list[0] || null;
}

/** 会话保持计划：只给真实可做的动作，不发明「自动刷新 token」这种没有的能力。 */
function keepalivePlan(doc, opts) {
  const o = opts || {};
  const now = nowMs(o.now);
  const probeAfter = o.probeAfterMs === undefined ? DEFAULT_PROBE_AFTER_MS : Number(o.probeAfterMs);
  const actions = [];
  let ready = 0;
  let blocked = 0;
  const list = Object.values((doc && doc.accounts) || {}).sort((a, b) => a.id.localeCompare(b.id));
  for (const a of list) {
    const state = effectiveState(a, now);
    if (state === ACCOUNT_STATES.READY) {
      ready += 1;
      if (Number.isFinite(probeAfter) && probeAfter > 0 && (!a.last_ok_at || now - a.last_ok_at > probeAfter)) {
        actions.push({ account_id: a.id, op: "probe", reason: "stale_session" });
      }
      continue;
    }
    blocked += 1;
    if (state === ACCOUNT_STATES.COOLDOWN) {
      actions.push({ account_id: a.id, op: "wait_cooldown", retry_at: a.cooldown_until });
    } else if (state === ACCOUNT_STATES.REQUIRES_LOGIN) {
      actions.push({ account_id: a.id, op: "needs_key", reason: a.reauth_required ? "auth_failed" : "missing_key" });
    } else if (state === ACCOUNT_STATES.REQUIRES_OFFICIAL_LOGIN) {
      actions.push({ account_id: a.id, op: "official_login_required" });
    } else {
      actions.push({ account_id: a.id, op: "disabled" });
    }
  }
  return { checked_at: now, ready_count: ready, blocked_count: blocked, actions };
}

/** 对外回显：只给掩码与状态，任何字段都不是明文密钥。 */
function publicView(doc, opts) {
  const now = nowMs(opts && opts.now);
  const accounts = Object.values((doc && doc.accounts) || {}).map((a) => {
    const state = effectiveState(a, now);
    return {
      id: a.id,
      provider_id: a.provider_id,
      label: a.label,
      source: a.source,
      state,
      has_key: a.has_key,
      key_env: a.key_env,
      masked_key: a.key_tail ? "****" + a.key_tail : "",
      models: a.models.slice(),
      requires_official_login: a.requires_official_login,
      cooldown_until: Number(a.cooldown_until) > now ? a.cooldown_until : 0,
      failures: a.failures,
      last_error_code: a.last_error_code,
      last_ok_at: a.last_ok_at,
      last_used_at: a.last_used_at,
      disabled: a.disabled,
    };
  }).sort((x, y) => String(x.label).localeCompare(String(y.label)) || x.id.localeCompare(y.id));
  const counts = {};
  for (const a of accounts) counts[a.state] = (counts[a.state] || 0) + 1;
  return { accounts, counts };
}

module.exports = {
  ACCOUNTS_VERSION,
  ACCOUNT_STATES,
  RATE_COOLDOWN_MS,
  SERVER_COOLDOWN_MS,
  BILLING_COOLDOWN_MS,
  accountsPath,
  emptyAccounts,
  normalizeAccounts,
  normalizeAccount,
  loadAccounts,
  saveAccounts,
  syncCatalog,
  effectiveState,
  classifyFailure,
  recordFailure,
  recordSuccess,
  clearExpiredCooldowns,
  resetAccount,
  pickReady,
  keepalivePlan,
  publicView,
};
