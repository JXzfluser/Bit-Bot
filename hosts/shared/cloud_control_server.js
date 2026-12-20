#!/usr/bin/env node
"use strict";

/**
 * cloud_control_server.js — BitBot 控制面（ADR 0018 D2）。
 *
 * 控什么：账号（成员 + scrypt 口令哈希）、设备令牌（复用 runtime_devices 的 `bbd_` 体系、只存 sha256）、
 * 空间清单（space.json，与 GitHub 数据仓里的清单同形）、脱敏后的配置（凭据只回 configured 布尔）。
 * 不控什么：对话正文、事件流、产物、记忆——那些只走用户的 GitHub 私有仓（hosts/shared/space_sync_layout.js）。
 *
 * 形态：Node 内置模块（http / fs / path / crypto），零第三方依赖；默认只绑 127.0.0.1:18770，
 * 公网入口是 Cloudflare Tunnel（api.ai-bot.cc），不对公网开端口。
 *
 * 鉴权：`Authorization: Bearer <CONTROL_TOKEN>` → admin；`Bearer bbd_…` → device。
 * 与 runtime_server 同口径：同来源 60s 内认证失败 20 次锁 60s 回 429；带对令牌的请求不受影响。
 * 登录口令有 body 里的凭据，所以先验口令，验过直接 200；验不过才受锁限制。
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const { createDeviceStore } = require("./runtime_devices");
const layout = require("./space_sync_layout");
const githubRead = require("./space_github_read");
const mobilePage = require("./space_mobile_page");

const VERSION = 1;
const SERVICE = "bitbot-control";
const MAX_BODY_BYTES = 64 * 1024;
/* 第 271 轮：公众号 API 固定出口中转 —— 桌面端本机出口 IP 会变（12-11 113.80.x / 12-15 112.97.x），
   公众号后台的 IP 白名单永远追不上；改由这台阿里云主机（固定出口）代为调用 /cgi-bin/*，
   白名单只配一次。只放行 /cgi-bin/ 下字母数字下划线路径，别的接口一律不进。 */
const WX_API_BASE_DEFAULT = "https://api.weixin.qq.com";
const WX_PROXY_MAX_BYTES = 12 * 1024 * 1024; /* 素材 / 图文图片上传（multipart）上限 */
const WX_PROXY_PATH_RE = /^\/cgi-bin\/[A-Za-z0-9_\/]+$/;
const WX_PROXY_QUERY_KEY_RE = /^[A-Za-z0-9_]+$/;
const WX_PROXY_QUERY_MAX_KEYS = 30;
const WX_PROXY_QUERY_VALUE_MAX = 512;
const WX_PROXY_TIMEOUT_MS = 20000;
const MIN_PASSWORD_LEN = 10;
const MAX_NAME_LEN = 40;
const BOOTSTRAP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 去掉 0/O/1/I
const BOOTSTRAP_CODE_LEN = 8;
const INVITE_TTL_SEC_DEFAULT = 600; // 10 分钟，一次性
const INVITE_TTL_SEC_MAX = 3600;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
/* POST /v1/config 的白名单：只允许这些非秘密字段（前缀匹配，点在路径分段上）；秘密键名一律拒。 */
const CONFIG_WRITE_WHITELIST = [
  "llm.model",
  "llm.routing",
  "llm.temperature",
  "wechat.appid",
  "wechat.dry_run",
  "approve",
  "channels",
  "routines",
];

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;

function nowIso(fixed) {
  return fixed || new Date().toISOString();
}

function timingSafeEq(a, b) {
  const A = Buffer.from(String(a || ""), "utf8");
  const B = Buffer.from(String(b || ""), "utf8");
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

function hashPassword(password, saltHex, opts) {
  const o = opts || {};
  const salt = saltHex || crypto.randomBytes(16).toString("hex");
  const hash = crypto
    .scryptSync(String(password || ""), Buffer.from(salt, "hex"), SCRYPT_KEYLEN, {
      N: o.N || SCRYPT_N,
      r: o.r || SCRYPT_R,
      p: o.p || SCRYPT_P,
    })
    .toString("hex");
  return { salt, hash };
}

function verifyPassword(password, saltHex, hashHex) {
  try {
    const h = hashPassword(password, saltHex).hash;
    return timingSafeEq(h, hashHex);
  } catch (_) {
    return false;
  }
}

function generateBootstrapCode(len) {
  const n = Number(len) > 0 ? Number(len) : BOOTSTRAP_CODE_LEN;
  const out = [];
  const buf = crypto.randomBytes(n * 2);
  for (let i = 0; i < n; i++) out.push(BOOTSTRAP_ALPHABET[buf[i] % BOOTSTRAP_ALPHABET.length]);
  return out.join("");
}

function normalizeBootstrapCode(raw) {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** 默认的仓库存在性校验：GET https://api.github.com/repos/<o>/<r>（5s 超时）。可被 opts.githubRepoCheck 替换（测试用）。 */
function defaultGithubRepoCheck(owner, repo) {
  return new Promise((resolve) => {
    const req = https.request(
      {
        method: "GET",
        host: "api.github.com",
        path: "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo),
        headers: { "user-agent": "bitbot-control", accept: "application/vnd.github+json" },
        timeout: 5000,
      },
      (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve({ ok: true });
        if (res.statusCode === 404) return resolve({ ok: false, error: "repo_not_found" });
        return resolve({ ok: false, error: "github_unreachable" });
      },
    );
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, error: "github_unreachable" }); });
    req.on("error", () => resolve({ ok: false, error: "github_unreachable" }));
    req.end();
  });
}

/** 把对象拍平成 ["llm.model", ...] 叶子路径（数组视作叶子）。 */
function flattenLeafPaths(v, prefix, out) {
  const acc = out || [];
  if (isPlainObject(v)) {
    for (const k of Object.keys(v)) flattenLeafPaths(v[k], prefix ? prefix + "." + k : k, acc);
  } else if (prefix) {
    acc.push(prefix);
  }
  return acc;
}

function deepMerge(base, patch) {
  const out = isPlainObject(base) ? { ...base } : {};
  for (const k of Object.keys(patch || {})) {
    if (isPlainObject(patch[k])) out[k] = deepMerge(out[k], patch[k]);
    else out[k] = patch[k];
  }
  return out;
}

/** 配置脱敏：键名命中秘密规则的值一律换成 { configured: Boolean(value) }，不返回明文。 */
function redactConfig(value) {
  const walk = (v, depth) => {
    if (v === null || typeof v !== "object") return v;
    if (depth > 12) return "[truncated]";
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const out = {};
    for (const k of Object.keys(v)) {
      if (layout.SECRET_KEY_RE.test(k)) out[k] = { configured: Boolean(v[k]) };
      else out[k] = walk(v[k], depth + 1);
    }
    return out;
  };
  return walk(value, 0);
}

function createControlServer(opts) {
  const o = opts || {};
  const dataDir = String(o.dataDir || "");
  if (!dataDir) throw new Error("control_data_dir_required");
  const controlToken = String(o.controlToken || "");
  const allowNoAdmin = Boolean(o.allowNoAdmin);
  if (!allowNoAdmin && controlToken.length < 16) throw new Error("control_token_too_short");

  const HOST = String(o.host || "127.0.0.1");
  const PORT = Number.isInteger(o.port) ? o.port : 18770;
  const spaceNameDefault = String(o.spaceName || "BitBot 空间").slice(0, 60);
  const repoDefault = String(o.repo || "");
  const spaceIdFixed = String(o.spaceId || "");
  const corsOrigins = Array.isArray(o.corsOrigins) ? o.corsOrigins.map(String).filter(Boolean) : [];
  const AUTH_FAIL_WINDOW_MS = Number(o.authFailWindowMs || 60000);
  const AUTH_FAIL_MAX = Number(o.authFailMax || 20);
  const AUTH_LOCK_MS = Number(o.authLockMs || 60000);
  const log = typeof o.log === "function" ? o.log : () => {};
  const nowFn = typeof o.now === "function" ? o.now : () => new Date().toISOString();
  const githubRepoCheck = typeof o.githubRepoCheck === "function" ? o.githubRepoCheck : defaultGithubRepoCheck;
  /* 第 242 轮：手机只读代理读取 GitHub 私有仓（REST 只读）。门禁可注入本地桩：githubApiBase + fetchImpl。 */
  const githubApiBase = String(o.githubApiBase || githubRead.DEFAULT_API_BASE);
  const githubFetch = typeof o.fetchImpl === "function" ? o.fetchImpl : undefined;
  /* 第 271 轮：公众号 API 固定出口中转。门禁注入 wxApiBase + wxFetchImpl（本地桩），生产用真 https://api.weixin.qq.com。 */
  const wxApiBase = String(o.wxApiBase || WX_API_BASE_DEFAULT).replace(/\/+$/, "");
  const wxEgressIp = String(o.wxEgressIp || "");
  const wxFetch = typeof o.wxFetchImpl === "function"
    ? o.wxFetchImpl
    : (typeof fetch === "function" ? fetch.bind(globalThis) : undefined);

  const files = {
    space: path.join(dataDir, "space.json"),
    members: path.join(dataDir, "members.json"),
    devices: path.join(dataDir, "devices.json"),
    config: path.join(dataDir, "config.json"),
    invites: path.join(dataDir, "invites.json"),
    bootstrap: path.join(dataDir, "bootstrap.txt"),
    /* 空间主人授权的 GitHub 只读令牌（0600；只读代理用；不回显、不写日志）。 */
    github: path.join(dataDir, "github.json"),
  };
  const deviceStore = createDeviceStore({ file: files.devices });

  /* ---- 落盘（原子写） ---------------------------------------------------- */

  function readJson(file, fallback) {
    try {
      if (!fs.existsSync(file)) return fallback;
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (_) {
      throw new Error("state_unreadable:" + path.basename(file));
    }
  }

  function writeJson(file, obj, mode) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", mode ? { encoding: "utf8", mode } : "utf8");
    fs.renameSync(tmp, file);
    if (mode) {
      try { fs.chmodSync(file, mode); } catch (_) { /* best effort */ }
    }
  }

  const readMembers = () => {
    const raw = readJson(files.members, { version: VERSION, members: [] });
    return { version: VERSION, members: Array.isArray(raw.members) ? raw.members.filter((m) => m && typeof m === "object") : [] };
  };
  const readSpace = () => {
    const raw = readJson(files.space, null);
    if (!raw) return null;
    const v = layout.validateSpaceManifest(raw);
    return v.ok ? v.manifest : raw;
  };

  const readInvites = () => {
    const raw = readJson(files.invites, { version: VERSION, invites: [] });
    return { version: VERSION, invites: Array.isArray(raw.invites) ? raw.invites.filter((m) => m && typeof m === "object") : [] };
  };

  /** 谁是 owner 设备：admin 令牌，或属于 owner 成员的设备（bootstrap 签发的 + owner 成员后来登录签发的）。 */
  const isOwnerDevice = (who) => {
    if (!who || !who.ok) return false;
    if (who.role === "admin") return true;
    if (who.role !== "device" || !who.device) return false;
    const owner = readMembers().members.find((m) => m.role === "owner");
    return Boolean(owner && Array.isArray(owner.device_ids) && owner.device_ids.includes(who.device.id));
  };

  const hasOwner = () => readMembers().members.some((m) => m.role === "owner");
  const isBootstrapped = () => hasOwner() && Boolean(readSpace());

  /**
   * 第 242 轮修复（线上 P0）：第 233 轮初版 bootstrap 只签发了首台设备、没写 owner.device_ids，
   * 第 236 轮起 isOwnerDevice 认 device_ids → 真实 owner 设备调 owner_only 接口全 403。
   * 这里在启动时幂等回填：owner 缺 device_ids 时，取「创建时间不晚于 owner（+2s）」的在用设备
   * （即当初 bootstrap 那台）；若全空间只有 owner 一个成员且只有一台在用设备，也直接认它。
   * 不改任何别的数据；已回填过的不会重复动。
   */
  function migrateOwnerDeviceIds() {
    const ms = readMembers();
    const owner = ms.members.find((m) => m && m.role === "owner");
    if (!owner) return { ok: true, migrated: false, reason: "no_owner" };
    if (Array.isArray(owner.device_ids) && owner.device_ids.length > 0) return { ok: true, migrated: false };
    let list;
    try { list = deviceStore.list(); } catch (_) { return { ok: false, migrated: false, error: "device_store_unreadable" }; }
    const usable = ((list && list.devices) || []).filter((d) => d && !d.revoked);
    const ownerAt = Date.parse(owner.created_at || "") || 0;
    let pick = usable.filter((d) => {
      const t = Date.parse(d.created_at || "") || 0;
      return t > 0 && ownerAt > 0 && t <= ownerAt + 2000;
    });
    if (!pick.length && ms.members.length === 1 && usable.length === 1) pick = usable;
    if (!pick.length) return { ok: true, migrated: false, reason: "no_candidate" };
    pick.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
    owner.device_ids = pick.map((d) => d.id);
    writeJson(files.members, ms, 0o600);
    log("[control] migrated owner.device_ids; count=" + owner.device_ids.length);
    return { ok: true, migrated: true, count: owner.device_ids.length };
  }

  /** 首次启动（没有 owner）时生成一次性绑定码；已有 owner 时清掉残留的 bootstrap.txt。 */
  function ensureBootstrap() {
    fs.mkdirSync(dataDir, { recursive: true });
    if (hasOwner()) {
      try { migrateOwnerDeviceIds(); } catch (_) { /* 启动不因迁移失败而挂 */ }
      if (fs.existsSync(files.bootstrap)) {
        try { fs.unlinkSync(files.bootstrap); } catch (_) { /* ignore */ }
      }
      return null;
    }
    if (fs.existsSync(files.bootstrap)) {
      const existing = normalizeBootstrapCode(fs.readFileSync(files.bootstrap, "utf8"));
      if (existing.length === BOOTSTRAP_CODE_LEN) return existing;
    }
    const code = generateBootstrapCode();
    fs.writeFileSync(files.bootstrap, code + "\n", { encoding: "utf8", mode: 0o600 });
    try { fs.chmodSync(files.bootstrap, 0o600); } catch (_) { /* best effort */ }
    return code;
  }

  /* ---- 限速（与 runtime_server 同口径） ----------------------------------- */

  const authFails = new Map();
  function clientIp(req) {
    const raw = String((req.socket && req.socket.remoteAddress) || "");
    return raw.replace(/^::ffff:/, "") || "unknown";
  }
  function authLockRemaining(ip) {
    const rec = authFails.get(ip);
    if (!rec) return 0;
    const now = Date.now();
    if (rec.lockedUntil > now) return rec.lockedUntil - now;
    if (rec.lockedUntil || now - rec.firstAt > AUTH_FAIL_WINDOW_MS) {
      authFails.delete(ip);
      return 0;
    }
    return 0;
  }
  function noteAuthFail(ip) {
    const now = Date.now();
    let rec = authFails.get(ip);
    if (!rec || now - rec.firstAt > AUTH_FAIL_WINDOW_MS) {
      rec = { firstAt: now, count: 0, lockedUntil: 0 };
      authFails.set(ip, rec);
    }
    rec.count += 1;
    if (rec.count >= AUTH_FAIL_MAX) rec.lockedUntil = now + AUTH_LOCK_MS;
  }
  function clearAuthFail(ip) {
    authFails.delete(ip);
  }

  /* ---- 鉴权 ---------------------------------------------------------------- */

  function authOf(req) {
    const header = String((req.headers && req.headers.authorization) || "");
    const m = /^Bearer\s+(.+)$/i.exec(header);
    if (!m) return { ok: false, role: "", device: null };
    const raw = m[1].trim();
    if (controlToken && timingSafeEq(raw, controlToken)) return { ok: true, role: "admin", device: null };
    let dev = null;
    try { dev = deviceStore.findByToken(raw); } catch (_) { dev = null; }
    if (dev) return { ok: true, role: "device", device: dev };
    return { ok: false, role: "", device: null };
  }

  /* ---- HTTP 工具 ----------------------------------------------------------- */

  function applyCors(req, res) {
    const origin = String((req.headers && req.headers.origin) || "");
    if (origin && corsOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Max-Age", "600");
    }
  }

  function send(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-length": Buffer.byteLength(body),
    });
    res.end(body);
  }

  function readBody(req, limit) {
    const cap = Number.isFinite(limit) && limit > 0 ? limit : MAX_BODY_BYTES;
    return new Promise((resolve, reject) => {
      let size = 0;
      let failed = false;
      const chunks = [];
      req.on("data", (c) => {
        if (failed) return; /* 超限后继续把剩余字节读掉，不 destroy，否则客户端看到的是 socket hang up 而不是 413 */
        size += c.length;
        if (size > cap) {
          failed = true;
          chunks.length = 0;
          reject(new Error("body_too_large"));
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => { if (!failed) resolve(Buffer.concat(chunks).toString("utf8")); });
      req.on("error", () => { if (!failed) { failed = true; reject(new Error("body_read_failed")); } });
    });
  }

  /* ---- 领域逻辑 ------------------------------------------------------------- */

  function makeSpaceManifest(name) {
    return {
      schema: layout.SPACE_SCHEMA,
      name,
      space_id: spaceIdFixed || "space-" + crypto.randomBytes(3).toString("hex"),
      repo: repoDefault,
      created_at: nowIso(),
    };
  }

  function publicMember(m) {
    return { id: m.id, name: m.name, role: m.role, created_at: m.created_at || "" };
  }

  /* 第 242 轮：手机只读代理 —— 用空间主人存在 github.json 的只读令牌，现场从 GitHub 私有仓合成会话。
     服务端不落任何对话内容。 */
  function readerForSpace(space, rec) {
    const parts = String((space && space.repo) || "").split("/");
    return githubRead.createGithubReader({
      owner: parts[0] || "",
      repo: parts[1] || "",
      token: String((rec && rec.token) || ""),
      branch: String((rec && rec.branch) || ""),
      apiBase: githubApiBase,
      fetchImpl: githubFetch,
    });
  }
  function githubReadStatusCode(code) {
    if (code === "github_rate_limited" || code === "github_unreachable") return 502;
    if (code === "session_not_found") return 404;
    if (code === "bad_session_id") return 400;
    return 409; /* github_not_configured / github_token_invalid / github_forbidden / repo_not_found */
  }
  function readGithubRec(space) {
    let rec = null;
    try { rec = readJson(files.github, null); } catch (_) { rec = null; }
    if (!rec || !rec.token) return null;
    /* 空间改绑了别的仓库 → 旧授权不算数，要空间主人重新授权 */
    if (rec.repo && space && space.repo && rec.repo !== space.repo) return null;
    return rec;
  }

  /* 第 271 轮：把桌面端发来的「要调哪个公众号接口」翻译成固定出口上的真实请求。
     只认 POST + {path, method, query, body | raw_base64, content_type}；返回 {ok, error} 或 {ok:true, url, method, headers, payload, path}。 */
  function wxProxyTarget(body) {
    if (!isPlainObject(body)) return { ok: false, error: "bad_request" };
    const pathname = String(body.path || "").trim();
    if (!pathname || pathname.length > 160) return { ok: false, error: "bad_path" };
    if (pathname.indexOf("//") >= 0 || pathname.indexOf("..") >= 0 || !WX_PROXY_PATH_RE.test(pathname)) {
      return { ok: false, error: "bad_path" };
    }
    const m = String(body.method || "GET").toUpperCase() === "POST" ? "POST" : "GET";
    if (body.method && String(body.method).toUpperCase() !== m) return { ok: false, error: "bad_method" };
    const q = new URLSearchParams();
    const rawQ = body.query && typeof body.query === "object" && !Array.isArray(body.query) ? body.query : {};
    const keys = Object.keys(rawQ);
    if (keys.length > WX_PROXY_QUERY_MAX_KEYS) return { ok: false, error: "bad_query" };
    for (const k of keys) {
      if (!WX_PROXY_QUERY_KEY_RE.test(k)) return { ok: false, error: "bad_query" };
      const v = rawQ[k];
      const arr = Array.isArray(v) ? v : [v];
      for (const item of arr) {
        const sv = String(item == null ? "" : item);
        if (sv.length > WX_PROXY_QUERY_VALUE_MAX) return { ok: false, error: "bad_query" };
        q.append(k, sv);
      }
    }
    const qs = q.toString();
    const url = wxApiBase + pathname + (qs ? "?" + qs : "");
    const headers = {};
    let payload;
    if (m === "POST") {
      if (typeof body.raw_base64 === "string" && body.raw_base64.length) {
        const ct = String(body.content_type || body.contentType || "").trim();
        if (!ct) return { ok: false, error: "content_type_required" };
        try { payload = Buffer.from(body.raw_base64, "base64"); } catch (_) { return { ok: false, error: "bad_raw_base64" }; }
        if (payload.length > WX_PROXY_MAX_BYTES) return { ok: false, error: "body_too_large" };
        headers["content-type"] = ct;
      } else if (body.body !== undefined) {
        payload = Buffer.from(JSON.stringify(body.body), "utf8");
        headers["content-type"] = "application/json";
      } else {
        payload = Buffer.alloc(0);
      }
    }
    return { ok: true, path: pathname, url, method: m, headers, payload };
  }

  /* ---- 路由 ----------------------------------------------------------------- */

  async function handle(req, res) {
    const url = new URL(String(req.url || "/"), "http://control.local");
    const p = url.pathname;
    const method = String(req.method || "GET").toUpperCase();
    applyCors(req, res);

    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (p === "/healthz") {
      if (method !== "GET") return send(res, 405, { ok: false, error: "method_not_allowed" });
      return send(res, 200, { ok: true, service: SERVICE, version: VERSION, time: nowIso(), bootstrapped: isBootstrapped() });
    }

    /* 手机只读会话页（自包含 HTML；数据仍走下面需要登录的 JSON 接口）。 */
    if (p === "/m" || p === "/m/") {
      if (method !== "GET") return send(res, 405, { ok: false, error: "method_not_allowed" });
      const html = mobilePage.renderMobilePage();
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'",
        "content-length": Buffer.byteLength(html),
      });
      res.end(html);
      return;
    }

    if (p === "/v1/public-info") {
      if (method !== "GET") return send(res, 405, { ok: false, error: "method_not_allowed" });
      const space = readSpace();
      const bootstrapped = isBootstrapped();
      return send(res, 200, {
        ok: true,
        name: bootstrapped && space ? space.name : spaceNameDefault,
        bootstrapped,
      });
    }

    if (p === "/v1/space/bootstrap") {
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (isBootstrapped()) return send(res, 409, { ok: false, error: "already_bootstrapped" });
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (err) {
        return send(res, err && err.message === "body_too_large" ? 413 : 400, { ok: false, error: err && err.message === "body_too_large" ? "body_too_large" : "bad_json" });
      }
      const ip = clientIp(req);
      const code = normalizeBootstrapCode(body && body.code);
      const name = String((body && body.name) || "").trim().slice(0, MAX_NAME_LEN);
      const password = String((body && body.password) || "");
      if (!fs.existsSync(files.bootstrap)) return send(res, 409, { ok: false, error: "bootstrap_closed" });
      const want = normalizeBootstrapCode(fs.readFileSync(files.bootstrap, "utf8"));
      if (!want || !code || !timingSafeEq(code, want)) {
        noteAuthFail(ip);
        return send(res, 401, { ok: false, error: "invalid_bootstrap_code" });
      }
      if (name.length < 1) return send(res, 400, { ok: false, error: "name_required" });
      if (password.length < MIN_PASSWORD_LEN) return send(res, 400, { ok: false, error: "weak_password", min_length: MIN_PASSWORD_LEN });
      const pw = hashPassword(password);
      const member = { id: "mem-" + crypto.randomBytes(4).toString("hex"), name, role: "owner", pw_kdf: "scrypt", pw_salt: pw.salt, pw_hash: pw.hash, created_at: nowIso() };
      const members = readMembers();
      if (members.members.some((m) => m.name === name)) return send(res, 409, { ok: false, error: "name_taken" });
      members.members.push(member);
      const manifest = makeSpaceManifest(name + " 的空间");
      if (!layout.validateSpaceManifest(manifest).ok) return send(res, 500, { ok: false, error: "space_manifest_invalid" });
      const dev = deviceStore.issue({ name: String((body && body.device_name) || "Owner device").trim().slice(0, 60), scopes: ["read", "write"] });
      if (!dev.ok) return send(res, 500, { ok: false, error: "device_issue_failed" });
      member.device_ids = [dev.id];
      writeJson(files.members, members);
      writeJson(files.space, manifest);
      try { fs.unlinkSync(files.bootstrap); } catch (_) { /* already gone */ }
      clearAuthFail(ip);
      log("[control] bootstrap complete; owner=" + name);
      return send(res, 200, {
        ok: true,
        space: manifest,
        member: publicMember(member),
        device: { id: dev.id, name: dev.name, scopes: dev.scopes },
        token: dev.token,
        note: dev.note,
      });
    }

    if (p === "/v1/space/login") {
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (err) {
        return send(res, err && err.message === "body_too_large" ? 413 : 400, { ok: false, error: err && err.message === "body_too_large" ? "body_too_large" : "bad_json" });
      }
      const ip = clientIp(req);
      const name = String((body && body.name) || "").trim();
      const password = String((body && body.password) || "");
      const members = readMembers().members;
      const hit = members.find((m) => m.name === name);
      /* 不论成员存不存在都做一次 scrypt，避免用时间差枚举成员名。 */
      const okPw = hit ? verifyPassword(password, hit.pw_salt, hit.pw_hash) : (hashPassword(password, "00".repeat(16)).hash && false);
      if (!hit || !okPw) {
        noteAuthFail(ip);
        const wait = authLockRemaining(ip);
        if (wait) return send(res, 429, { ok: false, error: "too_many_auth_failures", retry_after_ms: wait });
        return send(res, 401, { ok: false, error: "invalid_credentials" });
      }
      clearAuthFail(ip);
      const dev = deviceStore.issue({ name: String((body && body.device_name) || "未命名设备").trim().slice(0, 60), scopes: ["read", "write"] });
      if (!dev.ok) return send(res, 500, { ok: false, error: "device_issue_failed" });
      if (hit.role === "owner") {
        const ms = readMembers();
        const row = ms.members.find((m) => m.id === hit.id);
        if (row) {
          const ids = Array.isArray(row.device_ids) ? row.device_ids : [];
          if (!ids.includes(dev.id)) {
            row.device_ids = ids.concat(dev.id);
            writeJson(files.members, ms);
          }
        }
      }
      return send(res, 200, {
        ok: true,
        space: readSpace(),
        member: publicMember(hit),
        device: { id: dev.id, name: dev.name, scopes: dev.scopes },
        token: dev.token,
        note: dev.note,
      });
    }

    if (p === "/v1/space/redeem") {
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (err) {
        return send(res, err && err.message === "body_too_large" ? 413 : 400, { ok: false, error: err && err.message === "body_too_large" ? "body_too_large" : "bad_json" });
      }
      const ip = clientIp(req);
      const lockedNow = authLockRemaining(ip);
      if (lockedNow) return send(res, 429, { ok: false, error: "too_many_auth_failures", retry_after_ms: lockedNow });
      const code = normalizeBootstrapCode(body && body.code);
      const codeHash = crypto.createHash("sha256").update(code, "utf8").digest("hex");
      const nowMs = Date.parse(nowFn());
      const inv = readInvites();
      const hit = code ? inv.invites.find((x) => x.code_sha256 === codeHash && !x.used_at && Date.parse(x.expires_at) > nowMs) : null;
      if (!hit) {
        noteAuthFail(ip);
        return send(res, 401, { ok: false, error: "invalid_invite" });
      }
      const name = String((body && body.name) || "").trim().slice(0, MAX_NAME_LEN);
      const password = String((body && body.password) || "");
      if (name.length < 1) return send(res, 400, { ok: false, error: "name_required" });
      if (password.length < MIN_PASSWORD_LEN) return send(res, 400, { ok: false, error: "weak_password", min_length: MIN_PASSWORD_LEN });
      const members = readMembers();
      if (members.members.some((m) => m.name === name)) return send(res, 409, { ok: false, error: "name_taken" });
      const pw = hashPassword(password);
      const member = { id: "mem-" + crypto.randomBytes(4).toString("hex"), name, role: "member", pw_kdf: "scrypt", pw_salt: pw.salt, pw_hash: pw.hash, created_at: nowIso() };
      const dev = deviceStore.issue({ name: String((body && body.device_name) || "未命名设备").trim().slice(0, 60), scopes: ["read", "write"] });
      if (!dev.ok) return send(res, 500, { ok: false, error: "device_issue_failed" });
      member.device_ids = [dev.id];
      members.members.push(member);
      writeJson(files.members, members);
      hit.used_at = nowFn();
      hit.used_by = member.id;
      writeJson(files.invites, inv, 0o600);
      clearAuthFail(ip);
      log("[control] member joined; name=" + name);
      return send(res, 200, {
        ok: true,
        space: readSpace(),
        member: publicMember(member),
        device: { id: dev.id, name: dev.name, scopes: dev.scopes },
        token: dev.token,
        note: dev.note,
      });
    }

    /* 会话详情路径 /v1/space/conversations/<id>（id 只允许 layout.isSafeId，先解一层百分号编码）。 */
    let convId = "";
    if (p.indexOf("/v1/space/conversations/") === 0) {
      try { convId = decodeURIComponent(p.slice("/v1/space/conversations/".length)); } catch (_) { convId = "\u0000bad"; }
    }
    /* 已知的受保护路由；未知路径直接 404，不先要鉴权（免得把「路不存在」说成 401）。 */
    const PROTECTED = ["/v1/config", "/v1/space/status", "/v1/space/revoke", "/v1/space/devices/revoke", "/v1/space/bind-repo", "/v1/space/invite", "/v1/space/github-token", "/v1/space/conversations", "/v1/wx/proxy", "/v1/wx/egress"];
    if (!PROTECTED.includes(p) && !convId) return send(res, 404, { ok: false, error: "not_found" });

    /* 以下都要登录（admin 或 device 均可，除非另注 admin_only）。 */
    const who = authOf(req);
    if (!who.ok) {
      const ip = clientIp(req);
      noteAuthFail(ip);
      const wait = authLockRemaining(ip);
      if (wait) return send(res, 429, { ok: false, error: "too_many_auth_failures", retry_after_ms: wait });
      return send(res, 401, { ok: false, error: "unauthorized" });
    }

    /* 第 271 轮：公众号 API 固定出口（阿里云主机出口 IP 固定，公众号后台白名单只配一次）。 */
    if (p === "/v1/wx/egress") {
      if (method !== "GET") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("read"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "read" });
      }
      return send(res, 200, { ok: true, egress_ip: wxEgressIp });
    }
    if (p === "/v1/wx/proxy") {
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      /* 只给空间主人的设备：这条中继会用公众号凭据（appsecret 在请求体里），成员设备不放行。 */
      if (!isOwnerDevice(who)) return send(res, 403, { ok: false, error: "owner_only" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("write"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "write" });
      }
      let body;
      try { body = JSON.parse((await readBody(req, WX_PROXY_MAX_BYTES)) || "{}"); } catch (err) {
        const too = err && err.message === "body_too_large";
        return send(res, too ? 413 : 400, { ok: false, error: too ? "body_too_large" : "bad_json" });
      }
      const tgt = wxProxyTarget(body);
      if (!tgt.ok) return send(res, 400, { ok: false, error: tgt.error });
      if (typeof wxFetch !== "function") return send(res, 502, { ok: false, error: "wx_unreachable" });
      const ctl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (_) {} }, WX_PROXY_TIMEOUT_MS) : null;
      let upstream = null;
      try {
        const init = { method: tgt.method, headers: tgt.headers };
        if (ctl) init.signal = ctl.signal;
        if (tgt.method === "POST") init.body = tgt.payload;
        upstream = await wxFetch(tgt.url, init);
      } catch (err) {
        if (timer) clearTimeout(timer);
        log("[control] wx proxy failed; path=" + tgt.path + " err=" + String((err && err.name) || err));
        return send(res, 502, { ok: false, error: "wx_unreachable" });
      }
      if (timer) clearTimeout(timer);
      let text = "";
      try { text = await upstream.text(); } catch (_) { text = ""; }
      log("[control] wx proxy; path=" + tgt.path + " status=" + upstream.status);
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (_) { parsed = null; }
      if (!parsed || typeof parsed !== "object") {
        return send(res, 502, { ok: false, error: "wx_bad_response", upstream_status: upstream.status });
      }
      return send(res, 200, { ok: true, data: parsed });
    }

    if (p === "/v1/config") {
      if (method === "GET") {
        if (who.role === "device" && !(who.device && who.device.scopes.includes("read"))) {
          return send(res, 403, { ok: false, error: "scope_required", scope: "read" });
        }
        let raw = {};
        try { raw = readJson(files.config, {}); } catch (_) { return send(res, 500, { ok: false, error: "config_unreadable" }); }
        return send(res, 200, { ok: true, config: redactConfig(raw || {}) });
      }
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (!isOwnerDevice(who)) return send(res, 403, { ok: false, error: "owner_only" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("write"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "write" });
      }
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (err) {
        return send(res, err && err.message === "body_too_large" ? 413 : 400, { ok: false, error: err && err.message === "body_too_large" ? "body_too_large" : "bad_json" });
      }
      const patch = body && body.patch !== undefined ? body.patch : body;
      if (!isPlainObject(patch) || !Object.keys(patch).length) return send(res, 400, { ok: false, error: "patch_required" });
      const leaves = flattenLeafPaths(patch, "", []);
      const secretHits = layout.scanForSecrets(patch);
      if (secretHits.length) return send(res, 400, { ok: false, error: "secret_key_not_allowed", fields: secretHits });
      const allowed = (pathStr) => CONFIG_WRITE_WHITELIST.some((w) => pathStr === w || pathStr.startsWith(w + "."));
      const denied = leaves.filter((f) => !allowed(f));
      if (denied.length) return send(res, 400, { ok: false, error: "field_not_writable", fields: denied });
      let current = {};
      try { current = readJson(files.config, {}); } catch (_) { return send(res, 500, { ok: false, error: "config_unreadable" }); }
      const merged = deepMerge(current, patch);
      const check = redactConfig(merged);
      if (!isPlainObject(check)) return send(res, 400, { ok: false, error: "patch_required" });
      writeJson(files.config, merged, 0o600);
      log("[control] config updated; fields=" + leaves.join(","));
      return send(res, 200, { ok: true, updated: leaves, config: redactConfig(merged) });
    }

    /* 第 252 轮：owner 设备吊销（旧的 /v1/space/revoke 仍只给 admin 令牌做恢复）。
       约束：仅 owner 设备/管理员；不能吊销当前设备；不能吊销最后一名 owner 的可用设备。 */
    if (p === "/v1/space/devices/revoke") {
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (!isOwnerDevice(who)) return send(res, 403, { ok: false, error: "owner_only" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("write"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "write" });
      }
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (err) {
        return send(res, err && err.message === "body_too_large" ? 413 : 400, { ok: false, error: err && err.message === "body_too_large" ? "body_too_large" : "bad_json" });
      }
      const id = String((body && body.id) || "").trim();
      if (!id) return send(res, 400, { ok: false, error: "device_id_required" });
      if (who.role === "device" && who.device && who.device.id === id) {
        return send(res, 400, { ok: false, error: "cannot_revoke_current_device" });
      }
      let listed;
      try { listed = deviceStore.list().devices; } catch (_) { return send(res, 500, { ok: false, error: "devices_unreadable" }); }
      const target = listed.find((d) => d.id === id);
      if (!target) return send(res, 404, { ok: false, error: "device_not_found" });
      if (target.revoked) return send(res, 200, { ok: true, id: target.id, revoked_at: target.revoked_at, already_revoked: true });
      const owner = readMembers().members.find((m) => m && m.role === "owner");
      const ownerIds = owner && Array.isArray(owner.device_ids) ? owner.device_ids : [];
      if (ownerIds.includes(id)) {
        const activeOwnerDevices = listed.filter((d) => !d.revoked && ownerIds.includes(d.id));
        if (activeOwnerDevices.length <= 1) return send(res, 400, { ok: false, error: "last_owner_device" });
      }
      let out;
      try {
        out = deviceStore.revoke(id, { by: who.role === "admin" ? "admin" : (who.device && who.device.id) || "", byRole: who.role });
      } catch (_) { return send(res, 500, { ok: false, error: "devices_unwritable" }); }
      if (!out || !out.ok) return send(res, 404, { ok: false, error: (out && out.error) || "device_not_found" });
      log("[control] device revoked by owner; id=" + id + "; by=" + (who.role === "admin" ? "admin" : "owner-device"));
      return send(res, 200, { ok: true, id: out.id, revoked_at: out.revoked_at, already_revoked: false });
    }

    if (p === "/v1/space/status") {
      if (method !== "GET") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("read"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "read" });
      }
      let devices = [];
      try { devices = deviceStore.list().devices; } catch (_) { return send(res, 500, { ok: false, error: "devices_unreadable" }); }
      const members = readMembers().members.map(publicMember);
      return send(res, 200, {
        ok: true,
        space: readSpace(),
        members,
        devices,
        role: who.role,
      });
    }

    if (p === "/v1/space/bind-repo") {
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (!isOwnerDevice(who)) return send(res, 403, { ok: false, error: "owner_only" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("write"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "write" });
      }
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (err) {
        return send(res, err && err.message === "body_too_large" ? 413 : 400, { ok: false, error: err && err.message === "body_too_large" ? "body_too_large" : "bad_json" });
      }
      const repo = String((body && body.repo) || "").trim();
      if (!REPO_RE.test(repo)) return send(res, 400, { ok: false, error: "bad_repo", hint: "owner/name" });
      const [owner, name] = repo.split("/");
      const allowPrivate = Boolean(body && body.allow_private === true);
      let chk;
      try { chk = await githubRepoCheck(owner, name); } catch (_) { chk = { ok: false, error: "github_unreachable" }; }
      let verified = true;
      if (!chk || !chk.ok) {
        const err = (chk && chk.error) || "github_unreachable";
        /* 控制面不持有 GitHub 凭据：匿名 GET /repos 对私有仓同样返回 404。owner 显式 allow_private 才放行并标 verified:false。 */
        if (err === "repo_not_found" && allowPrivate) verified = false;
        else if (err === "repo_not_found") {
          return send(res, 404, { ok: false, error: "repo_not_found", hint: "仓库不存在，或为私有仓（控制面无 GitHub 凭据，匿名 API 看不到私有仓）；确认是你的私有仓时带 allow_private:true 重试" });
        } else return send(res, 502, { ok: false, error: "github_unreachable" });
      }
      const cur = readSpace();
      if (!cur) return send(res, 500, { ok: false, error: "space_missing" });
      const changed = cur.repo !== repo;
      const next = Object.assign({}, cur, { repo });
      if (!layout.validateSpaceManifest(next).ok) return send(res, 500, { ok: false, error: "space_manifest_invalid" });
      writeJson(files.space, next);
      log("[control] repo bound; repo=" + repo + "; verified=" + verified);
      return send(res, 200, { ok: true, repo, changed, verified, space: next });
    }

    if (p === "/v1/space/invite") {
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (!isOwnerDevice(who)) return send(res, 403, { ok: false, error: "owner_only" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("write"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "write" });
      }
      let rawBody = "";
      try { rawBody = await readBody(req); } catch (err) {
        if (err && err.message === "body_too_large") return send(res, 413, { ok: false, error: "body_too_large" });
        return send(res, 400, { ok: false, error: "bad_json" });
      }
      let body = {};
      if (rawBody && rawBody.trim()) {
        try { body = JSON.parse(rawBody); } catch (_) { return send(res, 400, { ok: false, error: "bad_json" }); }
      }
      const ttlWanted = Number(body && body.ttl_sec);
      const ttl = Number.isFinite(ttlWanted) && ttlWanted > 0 ? Math.min(Math.max(Math.floor(ttlWanted), 60), INVITE_TTL_SEC_MAX) : INVITE_TTL_SEC_DEFAULT;
      const code = generateBootstrapCode(BOOTSTRAP_CODE_LEN);
      const nowMs = Date.parse(nowFn());
      const inv = readInvites();
      /* 顺手清掉过期超过 1 小时的旧邀请，文件不无限长 */
      inv.invites = inv.invites.filter((x) => Date.parse(x.expires_at) + 3600 * 1000 > nowMs).slice(-50);
      const expiresAt = new Date(nowMs + ttl * 1000).toISOString();
      inv.invites.push({
        code_sha256: crypto.createHash("sha256").update(code, "utf8").digest("hex"),
        created_by: (who.device && who.device.id) || "admin",
        created_at: nowFn(),
        expires_at: expiresAt,
        used_at: "",
        used_by: "",
      });
      writeJson(files.invites, inv, 0o600);
      log("[control] invite issued; ttl=" + ttl);
      return send(res, 200, { ok: true, code, expires_at: expiresAt, ttl_sec: ttl, note: "一次性邀请码只显示这一次" });
    }

    /* ---- 第 242 轮：手机只读代理（空间主人授权的 GitHub 只读令牌 + 现场合成会话） ---- */

    if (p === "/v1/space/github-token") {
      if (!isOwnerDevice(who)) return send(res, 403, { ok: false, error: "owner_only" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("write"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "write" });
      }
      if (method === "GET") {
        let rec = null;
        try { rec = readJson(files.github, null); } catch (_) { rec = null; }
        const space = readSpace();
        const sameRepo = Boolean(rec && rec.repo && space && space.repo === rec.repo);
        return send(res, 200, {
          ok: true,
          configured: Boolean(rec && rec.token && sameRepo),
          repo: (rec && rec.repo) || null,
          configured_at: (rec && rec.configured_at) || null,
        });
      }
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (err) {
        return send(res, err && err.message === "body_too_large" ? 413 : 400, { ok: false, error: err && err.message === "body_too_large" ? "body_too_large" : "bad_json" });
      }
      const token = String((body && body.token) || "").trim();
      if (!token) return send(res, 400, { ok: false, error: "token_required" });
      const space = readSpace();
      if (!space || !space.repo) return send(res, 409, { ok: false, error: "repo_not_bound" });
      let v;
      try { v = await readerForSpace(space, { token }).verify(); } catch (_) { v = { ok: false, error: "github_unreachable" }; }
      if (!v || !v.ok) {
        const code = (v && v.error) || "github_unreachable";
        return send(res, code === "github_unreachable" || code === "github_rate_limited" ? 502 : 400, { ok: false, error: code });
      }
      const rec = {
        token,
        repo: space.repo,
        branch: v.default_branch || "",
        configured_at: nowIso(),
        configured_by: (who.device && who.device.id) || "admin",
      };
      writeJson(files.github, rec, 0o600);
      log("[control] github reader configured; repo=" + space.repo);
      /* 永不回显 token */
      return send(res, 200, { ok: true, configured: true, repo: space.repo, private: v.private, configured_at: rec.configured_at });
    }

    if (p === "/v1/space/conversations" || convId) {
      if (method !== "GET") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (who.role === "device" && !(who.device && who.device.scopes.includes("read"))) {
        return send(res, 403, { ok: false, error: "scope_required", scope: "read" });
      }
      const space = readSpace();
      if (!space || !space.repo) return send(res, 409, { ok: false, error: "repo_not_bound" });
      const rec = readGithubRec(space);
      if (!rec) return send(res, 409, { ok: false, error: "github_not_configured" });
      const reader = readerForSpace(space, rec);
      if (convId) {
        if (!layout.isSafeId(convId)) return send(res, 400, { ok: false, error: "bad_session_id" });
        let out;
        try { out = await reader.getConversation(convId); } catch (_) { out = { ok: false, error: "github_unreachable" }; }
        if (!out || !out.ok) {
          const code = (out && out.error) || "github_unreachable";
          return send(res, githubReadStatusCode(code), { ok: false, error: code });
        }
        return send(res, 200, { ok: true, repo: space.repo, conversation: out.conversation });
      }
      let out;
      try { out = await reader.listConversations(); } catch (_) { out = { ok: false, error: "github_unreachable" }; }
      if (!out || !out.ok) {
        const code = (out && out.error) || "github_unreachable";
        return send(res, githubReadStatusCode(code), { ok: false, error: code });
      }
      return send(res, 200, { ok: true, repo: space.repo, conversations: out.conversations, read_at: nowIso() });
    }

    if (p === "/v1/space/revoke") {
      if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (who.role !== "admin") return send(res, 403, { ok: false, error: "admin_only" });
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "bad_json" }); }
      const r = deviceStore.revoke(body && body.id);
      if (!r.ok) return send(res, r.error === "device_not_found" ? 404 : 400, { ok: false, error: r.error });
      return send(res, 200, { ok: true, id: r.id, revoked_at: r.revoked_at });
    }

    return send(res, 404, { ok: false, error: "not_found" });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      try {
        if (!res.headersSent) send(res, 500, { ok: false, error: "internal_error" });
        else res.end();
      } catch (_) { /* ignore */ }
      log("[control] handler error: " + String((err && err.message) || err));
    });
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 20000;

  return {
    server,
    dataDir,
    files,
    deviceStore,
    ensureBootstrap,
    migrateOwnerDeviceIds,
    isBootstrapped,
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(PORT, HOST, () => {
          const addr = server.address();
          resolve({ host: HOST, port: addr && typeof addr === "object" ? addr.port : PORT });
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/* ---- CLI ------------------------------------------------------------------ */

function runCli() {
  const env = process.env;
  const controlToken = String(env.CONTROL_TOKEN || "").trim();
  if (controlToken.length < 16) {
    console.error("CONTROL_TOKEN 必填（≥16 字符），放 /etc/bitbot/control.env");
    process.exit(2);
  }
  const dataDir = String(env.CONTROL_DATA_DIR || path.join(process.cwd(), "control"));
  const port = Number(env.CONTROL_PORT || 18770);
  const host = String(env.CONTROL_HOST || "127.0.0.1");
  const corsOrigins = String(env.CONTROL_CORS_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const app = createControlServer({
    dataDir,
    controlToken,
    port,
    host,
    spaceName: env.CONTROL_SPACE_NAME || "BitBot 空间",
    repo: env.CONTROL_GITHUB_REPO || "",
    spaceId: env.CONTROL_SPACE_ID || "",
    corsOrigins,
    wxApiBase: env.WX_API_BASE || undefined,
    wxEgressIp: env.WX_EGRESS_IP || "",
    log: (line) => console.log(line),
  });
  const code = app.ensureBootstrap();
  app.listen().then((addr) => {
    console.log(`[control] listening http://${addr.host}:${addr.port}  data=${dataDir}`);
    if (code) {
      console.log(`[control] 首次初始化绑定码: ${code}（同时写在 ${app.files.bootstrap}，0600，用后即焚）`);
      console.log("[control] 打开 https://api.ai-bot.cc 对应的初始化入口或 POST /v1/space/bootstrap 完成主人绑定");
    } else {
      console.log("[control] 已初始化：用成员名 + 口令在 POST /v1/space/login 换取设备令牌");
    }
  }).catch((err) => {
    console.error("[control] listen failed: " + String((err && err.message) || err));
    process.exit(1);
  });
  const stop = () => { app.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (require.main === module) runCli();

module.exports = {
  VERSION,
  SERVICE,
  WX_API_BASE_DEFAULT,
  WX_PROXY_MAX_BYTES,
  CONFIG_WRITE_WHITELIST,
  REPO_RE,
  defaultGithubRepoCheck,
  flattenLeafPaths,
  deepMerge,
  MIN_PASSWORD_LEN,
  BOOTSTRAP_ALPHABET,
  BOOTSTRAP_CODE_LEN,
  createControlServer,
  hashPassword,
  verifyPassword,
  generateBootstrapCode,
  normalizeBootstrapCode,
  redactConfig,
};