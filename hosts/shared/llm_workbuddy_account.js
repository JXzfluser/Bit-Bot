"use strict";

/**
 * llm_workbuddy_account.js — 第 292 轮：本机 WorkBuddy 账号状态与可用模型清单（只读）。
 *
 * 为什么只读这些：
 *   - WorkBuddy 的 accessToken / refreshToken / 昵称 / 手机号在
 *     ~/.workbuddy/auth/workbuddy-desktop.info 里都是 {$wbEncrypted, envelope} 加密信封，
 *     本模块不读密文、不解密、不请求任何 WorkBuddy 私有接口；
 *   - 账号登录态只取明文安全字段（uid / uin 的尾号、登录有效期）；
 *   - 可用模型清单取 ~/.workbuddy/cache/acc-product-config-v3-*.json 里的 models 数组
 *     （WorkBuddy 自己缓存的模型表：id / name / credits / 上下文长度 / 能力位），
 *     这正是「WorkBuddy 的额度」在模型侧的可见部分——每个模型消耗多少积分倍率；
 *   - 剩余积分余额不落本机缓存，也不伪造：quota.status 固定 local_only，由 UI 引导去
 *     WorkBuddy 客户端查看。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

function workbuddyHome(env, opts) {
  const e = env || process.env;
  const override = String((opts && opts.home) || e.WORKBUDDY_CONFIG_DIR || "").trim();
  return override || path.join(os.homedir(), ".workbuddy");
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return null;
  }
}

function tailOf(v, n) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return "";
  const keep = Math.max(2, Number(n) || 4);
  return s.length <= keep ? s : s.slice(-keep);
}

function isInstalled(home) {
  try {
    if (fs.existsSync(home)) return true;
  } catch (_) { /* ignore */ }
  const roots = ["/Applications/WorkBuddy.app", path.join(os.homedir(), "Applications/WorkBuddy.app")];
  return roots.some((p) => { try { return fs.existsSync(p); } catch (_) { return false; } });
}

function isEncryptedField(v) {
  return Boolean(v && typeof v === "object" && (v.$wbEncrypted || v.envelope));
}

/** 读 auth/workbuddy-desktop.info 的明文字段；永远不回传 token / 密文 / 明文昵称。 */
function readAuth(home, now) {
  const info = readJson(path.join(home, "auth", "workbuddy-desktop.info"));
  if (!info || typeof info !== "object") {
    return { logged_in: false, expired: false, account: null };
  }
  const acct = info.account && typeof info.account === "object" ? info.account : {};
  const auth = info.auth && typeof info.auth === "object" ? info.auth : {};
  const expiresAt = Number(auth.expiresAt) || 0;
  const expired = expiresAt > 0 && expiresAt < Number(now || Date.now());
  const hasCredential = Boolean(auth.accessToken || auth.sessionState);
  const uid = String(acct.uid || "").trim();
  const loggedIn = Boolean(uid && hasCredential && !expired);
  let nicknameUsable = false;
  try {
    /* 只有明文昵称才回显（兼容老版本 / 测试夹具）；加密信封一律忽略。 */
    nicknameUsable = typeof acct.nickname === "string" && acct.nickname.trim().length > 0;
  } catch (_) { nicknameUsable = false; }
  return {
    logged_in: loggedIn,
    expired,
    account: uid || hasCredential || expiresAt
      ? {
          uid_tail: tailOf(uid, 4),
          uin_tail: tailOf(acct.uin, 4),
          nickname: nicknameUsable ? String(acct.nickname).trim().slice(0, 24) : "",
          nickname_encrypted: isEncryptedField(acct.nickname),
          expires_at: expiresAt || null,
        }
      : null,
  };
}

/** WorkBuddy 缓存的模型表：新的 acc-product-config-v3-*.json 优先。 */
function readModels(home) {
  const dir = path.join(home, "cache");
  let files = [];
  try {
    files = fs.readdirSync(dir)
      .filter((n) => /^acc-product-config-v3-.*\.json$/i.test(n))
      .map((n) => {
        const p = path.join(dir, n);
        let mtime = 0;
        try { mtime = fs.statSync(p).mtimeMs; } catch (_) { /* ignore */ }
        return { p, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch (_) { files = []; }
  for (const f of files) {
    const doc = readJson(f.p);
    const arr = doc && Array.isArray(doc.models) ? doc.models : null;
    if (!arr || !arr.length) continue;
    const models = arr
      .filter((m) => m && typeof m === "object" && (m.id || m.name))
      /* 第 293 轮：WorkBuddy 合并后的缓存可能已含 BitBot 写入的自定义模型，额度卡只统计它自家的模型。 */
      .filter((m) => String(m.vendor || "").toLowerCase() !== "bitbot" && !(typeof m.name === "string" && m.name.startsWith("BitBot · ")))
      .map((m) => ({
        id: String(m.id || m.name || "").trim(),
        name: String(m.name || m.id || "").trim(),
        credits: String(m.credits || "").trim(),
        context_tokens: Number(m.maxInputTokens) || 0,
        supports_images: Boolean(m.supportsImages),
        supports_reasoning: Boolean(m.supportsReasoning),
        supports_tools: Boolean(m.supportsToolCall),
      }))
      .filter((m) => m.id);
    return { models, at: Math.round(f.mtime || Date.now()) };
  }
  return { models: [], at: null };
}

/**
 * WorkBuddy 是否已经把 BitBot 写入的 models.json 条目吃进产品配置（只读）。
 * WorkBuddy 启动/监听 models.json 后会把合并结果写到 product-snapshots/（缓存目录同形状），
 * 条目会被加上 tags:["custom"] 并改写成 custom-local:<id>；这里按 vendor/name 认 BitBot 条目。
 */
function readPickedUp(home) {
  const dirs = [path.join(home, "product-snapshots"), path.join(home, "cache")];
  let files = [];
  for (const dir of dirs) {
    try {
      for (const n of fs.readdirSync(dir)) {
        if (!/^acc-product-config-v3-.*\.json$/i.test(n)) continue;
        const p = path.join(dir, n);
        let mtime = 0;
        try { mtime = fs.statSync(p).mtimeMs; } catch (_) { /* ignore */ }
        files.push({ p, mtime });
      }
    } catch (_) { /* ignore */ }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  for (const f of files) {
    const doc = readJson(f.p);
    const arr = doc && Array.isArray(doc.models) ? doc.models : null;
    if (!arr || !arr.length) continue;
    const mine = arr.filter((m) => m && typeof m === "object" &&
      (String(m.vendor || "").toLowerCase() === "bitbot" ||
       (typeof m.name === "string" && m.name.startsWith("BitBot · ")))); 
    if (mine.length) {
      return {
        picked_up: true,
        picked_count: mine.length,
        picked_at: Math.round(f.mtime || Date.now()),
        picked_custom: mine.every((m) => Array.isArray(m.tags) && m.tags.includes("custom")),
      };
    }
    return { picked_up: false, picked_count: 0, picked_at: Math.round(f.mtime || Date.now()), picked_custom: false };
  }
  return { picked_up: false, picked_count: 0, picked_at: null, picked_custom: false };
}

/**
 * 读本机 WorkBuddy 状态。永不抛错；缺文件时给出明确空态字段。
 * @param {{home?: string, env?: object, now?: number}} opts
 */
function readStatus(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  try {
    const home = workbuddyHome(o.env, o);
    const installed = isInstalled(home);
    const auth = readAuth(home, o.now);
    const list = readModels(home);
    const picked = readPickedUp(home);
    return {
      ok: true,
      installed,
      home: home.replace(os.homedir(), "~"),
      logged_in: Boolean(auth.logged_in),
      expired: Boolean(auth.expired),
      account: auth.account,
      models: list.models,
      models_at: list.at,
      picked_up: Boolean(picked.picked_up),
      picked_count: picked.picked_count,
      picked_at: picked.picked_at,
      picked_custom: Boolean(picked.picked_custom),
      quota: { status: "local_only", balance: null },
    };
  } catch (_) {
    return {
      ok: true,
      installed: false,
      home: "",
      logged_in: false,
      expired: false,
      account: null,
      models: [],
      models_at: null,
      picked_up: false,
      picked_count: 0,
      picked_at: null,
      picked_custom: false,
      quota: { status: "local_only", balance: null },
    };
  }
}

module.exports = {
  readStatus,
  readPickedUp,
  workbuddyHome,
  readAuth,
  readModels,
};