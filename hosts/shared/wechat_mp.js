"use strict";

/**
 * 公众号开放接口（**唯一一份**）。
 *
 * 为什么单独成文件：自动化的后两段（发布 / 取数）只能走官方接口，而这套接口的
 * 坑不像 HTTP：token 两小时过期、40001 要静默重取一次、40164 是出口 IP 没进
 * 白名单、48001 是「你这个号根本没用这个接口的权限」。这些错误每一步都必须
 * **如实**告诉调用方，不能退化成「发布成功」——发公众号不可回滚。
 *
 * 三条硬规矩：
 *   1. 没配 AppID/Secret ⇒ capabilities 返回 none，写操作返回 dry_run，
 *      绝不伪造 media_id / publish_id。
 *   2. token 走 stable_token 并落盘缓存；40001/40014/42001 只重试一次。
 *   3. 任何写接口失败都保留微信原始 errcode/errmsg，外加一句人话 hint。
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_BASE = "https://api.weixin.qq.com";

/** 微信错误码 → 人话。没收录的码原样透出 errmsg，不猜。 */
const ERR_HINTS = {
  40001: "access_token 无效或已过期（会自动重取一次）",
  40014: "access_token 不合法（会自动重取一次）",
  42001: "access_token 过期（会自动重取一次）",
  40164: "当前出口 IP 不在公众号后台的 IP 白名单里：设置与开发 → 基本配置 → IP 白名单（走阿里云固定出口时加一次即可长期有效）",
  48001: "这个接口没有授权给当前账号：未认证订阅号不支持草稿/发布接口",
  45009: "接口调用超过当日上限，明天再试或降低频率",
  44002: "提交的内容为空",
  40007: "media_id 不存在或已失效（草稿可能已被删除）",
  40003: "openid 不合法",
  45003: "标题超出长度限制",
  45004: "摘要超出长度限制",
  45005: "内容超出长度限制",
  45110: "作者名超出长度限制",
  53503: "该草稿尚未通过审核或已被下线",
};

const TOKEN_ERRCODES = new Set([40001, 40014, 42001]);

function emptyDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {
    /* 目录已存在或权限不足：后续写入会暴露真实原因，这里不吞错 */
  }
}

/**
 * @param {object} opts
 * @param {string} opts.dataRoot 缓存目录的父目录（<dataRoot>/wechat-mp/）
 * @param {object} [opts.env]
 * @param {Function} [opts.fetchImpl] 测试注入
 * @param {Function} [opts.now] 返回毫秒时间戳，测试注入
 */
/**
 * 凭证从哪来：先环境变量，再「连接应用」的落盘配置。
 *
 * 缘起（2026-12-05 真机）：用户在「设置 → 连接应用 → 微信公众号」里填了
 * AppID/AppSecret，界面显示已连接；但 AppID 落在 data/desktop/connections.json、
 * Secret 落在 data/desktop/connection-secrets.json，而运行期只读 process.env ⇒
 * 状态一直报「未配置」、拉历史文章返回 wechat_no_credentials。
 * 这里把两条来源收成一份：env 优先（CI/脚本仍可用），没 env 就读连接表。
 */
function resolveCredentials(env, dataRoot) {
  const e = env || {};
  const appidEnv = String(e.BITBOT_WX_MP_APPID || "").trim();
  const secretEnv = String(e.BITBOT_WX_MP_SECRET || "").trim();
  if (appidEnv && secretEnv) return { appid: appidEnv, secret: secretEnv, source: "env" };
  let appid = "";
  let secret = "";
  try {
    const conn = JSON.parse(fs.readFileSync(path.join(dataRoot, "desktop", "connections.json"), "utf8"));
    const cfg = (((conn && conn.items) || {}).wechat_mp || {}).config || {};
    appid = String(cfg.appid || "").trim();
  } catch (_) { /* 没有连接表：当作没配 */ }
  try {
    const sec = JSON.parse(fs.readFileSync(path.join(dataRoot, "desktop", "connection-secrets.json"), "utf8"));
    secret = String((((sec || {}).wechat_mp) || {}).secret || "").trim();
  } catch (_) { /* 同上 */ }
  const source = appid && secret ? "store" : "none";
  return { appid: appidEnv || appid, secret: secretEnv || secret, source };
}

const DEFAULT_CONTROL_URL = "https://api.ai-bot.cc";

function defaultDecryptToken(enc) {
  try {
    const el = require("electron");
    if (el && el.safeStorage && typeof el.safeStorage.decryptString === "function") {
      return el.safeStorage.decryptString(Buffer.from(String(enc).trim(), "base64"));
    }
  } catch (_) { /* 非 Electron 进程（脚本 / 单测）：解不了就算没有 */ }
  return "";
}

/**
 * 第 271 轮：控制面设备令牌（空间同步登录后落在 <userData>/space-sync/control-token.*）。
 * 有它就能走阿里云主机的固定出口中转公众号 API；没有就照旧本机直连。
 */
function resolveControlToken(env, dataRoot, opts) {
  const e = env || {};
  const fromEnv = String(e.BITBOT_CONTROL_TOKEN || "").trim();
  if (fromEnv) return fromEnv;
  if (opts && String(opts.controlToken || "").trim()) return String(opts.controlToken).trim();
  const dir = (opts && opts.controlTokenDir) || path.join(path.dirname(path.resolve(dataRoot || ".")), "space-sync");
  try {
    const plain = fs.readFileSync(path.join(dir, "control-token.plain"), "utf8").trim();
    if (plain) return plain;
  } catch (_) { /* 没有明文令牌文件 */ }
  try {
    const enc = fs.readFileSync(path.join(dir, "control-token.enc"), "utf8").trim();
    if (enc) {
      const dec = opts && typeof opts.decryptToken === "function" ? opts.decryptToken : defaultDecryptToken;
      const tok = String(dec(enc) || "").trim();
      if (tok) return tok;
    }
  } catch (_) { /* 没有密文令牌文件 / 解不开 */ }
  return "";
}

function createWechatMp(opts = {}) {
  const dataRoot = opts.dataRoot;
  if (!dataRoot) throw new Error("wechat_mp: dataRoot 必填");
  const env = opts.env || process.env;
  const doFetch = opts.fetchImpl || globalThis.fetch;
  const now = opts.now || (() => Date.now());

  const base = String(env.BITBOT_WX_MP_API_BASE || DEFAULT_BASE).replace(/\/+$/, "");
  /* 第 271 轮：固定出口。桌面端本机出口 IP 会变（12-11 113.80.x / 12-15 112.97.x），公众号后台的
     IP 白名单永远追不上；有控制面设备令牌时自动走阿里云主机中转（POST <control>/v1/wx/proxy），
     本机直连保留作回退。显式 BITBOT_WX_MP_API_BASE（本地桩）或 BITBOT_WX_MP_EGRESS=direct 时一律直连。 */
  const egressPref = String((opts && opts.egress) || env.BITBOT_WX_MP_EGRESS || "").trim().toLowerCase();
  const customBase = Boolean(env.BITBOT_WX_MP_API_BASE);
  const controlUrl = String((opts && opts.controlUrl) || env.BITBOT_CONTROL_URL || DEFAULT_CONTROL_URL).replace(/\/+$/, "");
  const controlToken = resolveControlToken(env, dataRoot, opts);
  const relayOn = egressPref === "direct" || customBase ? false : Boolean(controlToken);
  const egressMode = relayOn ? "relay" : "direct";
  const resolved = resolveCredentials(env, dataRoot);
  const appid = resolved.appid;
  const secret = resolved.secret;
  const dryRunEnv = String(env.BITBOT_WX_MP_DRY_RUN || "").toLowerCase();
  const explicitlyDry = ["1", "true", "yes", "on"].includes(dryRunEnv);

  const cacheDir = path.join(dataRoot, "wechat-mp");
  const tokenFile = path.join(cacheDir, "token.json");

  /* token 在内存里也留一份：一次进程里连着发三篇，不该读三次盘。 */
  let tokenCache = null;

  function readTokenFile() {
    try {
      const raw = JSON.parse(fs.readFileSync(tokenFile, "utf8"));
      if (raw && raw.access_token && raw.expires_at) return raw;
    } catch (_) {
      /* 没有缓存或损坏：当作没有 */
    }
    return null;
  }

  function writeTokenFile(tok) {
    emptyDir(cacheDir);
    try {
      fs.writeFileSync(tokenFile, JSON.stringify(tok, null, 2), { mode: 0o600 });
    } catch (_) {
      /* 缓存写不进去不影响本次调用，下次重新取 token 即可 */
    }
  }

  function hasCredentials() {
    return Boolean(appid && secret);
  }

  function hintFor(errcode) {
    const h = ERR_HINTS[errcode];
    return h || "";
  }

  /* 第 143 轮（I-03）：请求微信接口必须带超时。以前没有超时，网络一卡住，
     整轮就停在那里直到内核 3 分钟超时；现在 20 秒没回就返回一条真实失败。 */
  const REQUEST_TIMEOUT_MS = Math.max(1000, Number((opts && opts.requestTimeoutMs) || 20000) || 20000);
  async function httpJson(url, init) {
    let res;
    try {
      const reqInit = Object.assign({}, init || {});
      if (!reqInit.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
        reqInit.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      }
      res = await doFetch(url, reqInit);
    } catch (err) {
      const timedOut = Boolean(err && (err.name === "TimeoutError" || /aborted|timeout/i.test(String(err.message || ""))));
      return {
        ok: false,
        errcode: -2,
        errmsg: timedOut
          ? "请求微信接口超过 " + Math.round(REQUEST_TIMEOUT_MS / 1000) + " 秒没返回"
          : "请求微信接口失败：" + String((err && err.message) || err).slice(0, 160),
        timeout: timedOut,
      };
    }
    let text = "";
    try {
      text = await res.text();
    } catch (_) {
      return { ok: false, errcode: -2, errmsg: "读取微信接口响应失败", timeout: true };
    }
    let body = null;
    try {
      body = JSON.parse(text);
    } catch (_) {
      return { ok: false, errcode: -1, errmsg: "非 JSON 响应：" + text.slice(0, 200) };
    }
    return body;
  }

  /* 固定出口中转：把「调哪个公众号接口」交给阿里云主机去调，微信看到的出口 IP 就是主机的固定 IP。
     返回微信原始 JSON（与直连同形）；中转层自身出错映射成 errcode -2，和「请求微信失败」同一类。 */
  async function relayFetch(pathname, a = {}) {
    const json = {
      path: pathname,
      method: a.method || (a.body !== undefined || a.form ? "POST" : "GET"),
    };
    if (a.query && typeof a.query === "object" && Object.keys(a.query).length) json.query = a.query;
    if (a.form) {
      try {
        /* multipart 交给 Request 编码（boundary 与文件名都由它处理），把字节原样带上主机 */
        const req = new Request("http://relay.local/", { method: "POST", body: a.form });
        const ct = req.headers.get("content-type") || "";
        const ab = await req.arrayBuffer();
        json.raw_base64 = Buffer.from(ab).toString("base64");
        json.content_type = ct;
      } catch (err) {
        return { errcode: -2, errmsg: "固定出口中转：整理上传内容失败：" + String((err && err.message) || err).slice(0, 120) };
      }
    } else if (a.body !== undefined) {
      json.body = a.body;
    }
    let res;
    try {
      const init = {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + controlToken },
        body: JSON.stringify(json),
      };
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
        init.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      }
      res = await doFetch(controlUrl + "/v1/wx/proxy", init);
    } catch (err) {
      const timedOut = Boolean(err && (err.name === "TimeoutError" || /aborted|timeout/i.test(String(err.message || ""))));
      return {
        errcode: -2,
        timeout: timedOut,
        errmsg: timedOut
          ? "固定出口中转（阿里云）超过 " + Math.round(REQUEST_TIMEOUT_MS / 1000) + " 秒没返回"
          : "固定出口中转（阿里云）连不上：" + String((err && err.message) || err).slice(0, 120),
      };
    }
    let text = "";
    try { text = await res.text(); } catch (_) { return { errcode: -2, errmsg: "读取固定出口中转响应失败" }; }
    let wrap = null;
    try { wrap = JSON.parse(text); } catch (_) { wrap = null; }
    if (!wrap || typeof wrap !== "object") {
      return { errcode: -2, errmsg: "固定出口中转返回非 JSON（HTTP " + res.status + "）" };
    }
    if (!wrap.ok) {
      const code = String(wrap.error || "relay_error");
      const authFail = res.status === 401 || code === "unauthorized";
      return {
        errcode: -2,
        relay_error: code,
        errmsg: authFail
          ? "固定出口中转拒绝了设备令牌（请到设置 → 空间同步重新登录后再试）"
          : "固定出口中转失败：" + code,
      };
    }
    return wrap.data && typeof wrap.data === "object" ? wrap.data : { errcode: -1, errmsg: "固定出口中转返回空数据" };
  }

  /** 调公众号接口的唯一出口：固定出口中转 or 本机直连。 */
  async function sendWx(pathname, a = {}) {
    if (relayOn) return relayFetch(pathname, a);
    const qs = new URLSearchParams(a.query || {}).toString();
    const url = base + pathname + (qs ? "?" + qs : "");
    const init = { method: a.method || (a.body !== undefined || a.form ? "POST" : "GET") };
    if (a.form) {
      init.body = a.form;
    } else if (a.body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(a.body);
    }
    return httpJson(url, init);
  }

  /** 取 token：优先缓存，过期前 5 分钟强制换新。force=true 直接走 force_refresh。 */
  async function token(opts2 = {}) {
    if (!hasCredentials()) {
      return { ok: false, code: "no_credentials", hint: "没配 AppID/Secret，只能干跑" };
    }
    const force = Boolean(opts2.force);
    if (!force) {
      const mem = tokenCache || readTokenFile();
      if (mem && mem.expires_at - 5 * 60 * 1000 > now()) {
        tokenCache = mem;
        return { ok: true, access_token: mem.access_token, cached: true };
      }
    }
    const body = await sendWx("/cgi-bin/stable_token", {
      method: "POST",
      body: {
        grant_type: "client_credential",
        appid,
        secret,
        force_refresh: force,
      },
    });
    if (body && body.access_token) {
      const tok = {
        access_token: body.access_token,
        expires_at: now() + Math.max(60, Number(body.expires_in) || 7200) * 1000,
        at: new Date(now()).toISOString(),
      };
      tokenCache = tok;
      writeTokenFile(tok);
      return { ok: true, access_token: tok.access_token, cached: false };
    }
    const code = Number((body && body.errcode) || -1);
    return {
      ok: false,
      code: code || "token_failed",
      errcode: code,
      errmsg: (body && body.errmsg) || "",
      hint: hintFor(code) || (body && (body.timeout || body.relay_error) ? String(body.errmsg || "请求微信接口超时，稍后再试") : "取 access_token 失败"),
    };
  }

  function invalidateToken() {
    tokenCache = null;
    try {
      fs.unlinkSync(tokenFile);
    } catch (_) {
      /* 已经没了 */
    }
  }

  /**
   * 调一个带 access_token 的接口。
   * @param {string} pathname 例如 /cgi-bin/draft/add
   * @param {{method?:string, body?:object, query?:object}} a
   */
  async function call(pathname, a = {}) {
    if (!hasCredentials()) {
      return {
        ok: false,
        code: "no_credentials",
        hint: "没配 AppID/Secret：这次只能干跑，不会真的调微信",
        dry_run: true,
        would: { path: pathname, method: a.method || "GET", body: a.body || null },
      };
    }
    const first = await token({});
    if (!first.ok) return first;

    const run = async (accessToken) => {
      const body = await sendWx(pathname, {
        method: a.method || (a.body ? "POST" : "GET"),
        query: Object.assign({ access_token: accessToken }, a.query || {}),
        body: a.body,
      });
      return body || { errcode: -1, errmsg: "空响应" };
    };

    let body = await run(first.access_token);
    if (TOKEN_ERRCODES.has(Number(body.errcode))) {
      /* 只重试一次：真过期就换新 token；换完还错说明是别的问题，别循环。 */
      invalidateToken();
      const second = await token({ force: true });
      if (!second.ok) return second;
      body = await run(second.access_token);
    }
    const code = Number(body.errcode || 0);
    if (code === 0) {
      return { ok: true, data: body, errcode: 0, errmsg: body.errmsg || "ok" };
    }
    return {
      ok: false,
      errcode: code,
      errmsg: body.errmsg || "",
      code,
      hint: hintFor(code) || (body.relay_error ? String(body.errmsg || "") : "") || "接口返回错误，原始 errmsg 见 errmsg",
    };
  }

  /** 这个账号现在到底能干什么。只做只读探测，不产生任何写副作用。
   *  默认只看 token（快、兼容旧调用方）；传 { probe: true } 时并发探一次草稿箱 / 发布历史 / 阅读统计，
   *  按真实接口回包报 can_draft / can_publish / can_read_stats（未认证订阅号常见：草稿箱可用，后两项 48001）。 */
  async function capabilities(opts2) {
    if (opts2 && opts2.probe === true) return probeCapabilities();
    if (!hasCredentials()) {
      return {
        level: "none",
        can_draft: false,
        can_publish: false,
        can_read_stats: false,
        dry_run: true,
        hint: "没配 BITBOT_WX_MP_APPID / BITBOT_WX_MP_SECRET",
      };
    }
    /* 干跑就是「一个字节都不发」：连 token 都不取。
       取 token 会打网络，还会把「凭证错」和「干跑」两件事混成一条 40013。 */
    if (explicitlyDry) {
      return {
        level: "configured",
        can_draft: false,
        can_publish: false,
        can_read_stats: false,
        dry_run: true,
        hint: "干跑中：AppID/AppSecret 已填但未验证；关掉干跑后点「测试连接」才会真的取 token",
      };
    }
    const t = await token({});
    if (!t.ok) {
      return {
        level: "none",
        can_draft: false,
        can_publish: false,
        can_read_stats: false,
        dry_run: explicitlyDry,
        errcode: t.errcode,
        hint: t.hint,
      };
    }
    return {
      level: "token",
      can_draft: !explicitlyDry,
      can_publish: !explicitlyDry,
      can_read_stats: !explicitlyDry,
      dry_run: explicitlyDry,
      hint: explicitlyDry
        ? "BITBOT_WX_MP_DRY_RUN 已打开：能取 token，但写操作一律干跑"
        : "草稿/发布/统计是否真的可用取决于账号认证状态与 IP 白名单；第一次先只发草稿",
    };
  }

  async function probeCapabilities() {
    if (!hasCredentials()) {
      return {
        level: "none",
        can_draft: false,
        can_publish: false,
        can_read_stats: false,
        dry_run: true,
        hint: "没配 BITBOT_WX_MP_APPID / BITBOT_WX_MP_SECRET",
      };
    }
    if (explicitlyDry) {
      return {
        level: "configured",
        can_draft: false,
        can_publish: false,
        can_read_stats: false,
        dry_run: true,
        hint: "干跑中：AppID/AppSecret 已填但未验证；关掉干跑后点「测试连接」才会真的取 token",
      };
    }
    const t = await token({});
    if (!t.ok) {
      return {
        level: "none",
        can_draft: false,
        can_publish: false,
        can_read_stats: false,
        dry_run: false,
        errcode: t.errcode,
        hint: t.hint,
      };
    }
    const safe = (fn) => Promise.resolve()
      .then(fn)
      .catch((err) => ({ ok: false, errcode: 0, errmsg: String((err && err.message) || err) }));
    const d = new Date();
    const p2 = (n) => (n < 10 ? "0" + n : String(n));
    const day = d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
    const [draft, pub, stats] = await Promise.all([
      safe(() => draftList(0, 1, 1)),
      safe(() => freepublishList(0, 1, 1)),
      safe(() => articleTotal(day, day)),
    ]);
    const canDraft = Boolean(draft && draft.ok);
    const canPublish = Boolean(pub && pub.ok);
    const canRead = Boolean(stats && stats.ok);
    const firstFail = [draft, pub, stats].find((x) => !x || !x.ok) || null;
    const errcode = firstFail ? Number(firstFail.errcode || 0) : 0;
    let hint = "";
    if (canDraft && !canPublish && !canRead) {
      hint = "草稿箱可用；发布历史与阅读数据接口未开放（未认证订阅号常见）";
    } else if (canDraft && !canRead) {
      hint = "草稿箱可用；阅读数据接口未开放";
    } else if (canDraft && !canPublish) {
      hint = "草稿箱可用；发布历史接口未开放";
    } else if (canDraft && canPublish && canRead) {
      hint = "草稿箱、发布历史与阅读数据接口都可用";
    } else {
      hint = (firstFail && hintFor(Number(firstFail.errcode || 0))) || "公众号接口暂时不可用";
    }
    return {
      level: canDraft && canPublish && canRead ? "full" : (canDraft ? "draft" : "token"),
      can_draft: canDraft,
      can_publish: canPublish,
      can_read_stats: canRead,
      dry_run: false,
      probed: true,
      probed_at: new Date(now()).toISOString(),
      errcode,
      hint,
      probe: {
        draft: draft && draft.ok ? "ok" : "fail",
        publish: pub && pub.ok ? "ok" : "fail",
        stats: stats && stats.ok ? "ok" : "fail",
      },
    };
  }

  /* ---- 写接口 ---------------------------------------------------------- */

  async function draftUpdate(mediaId, article) {
    const one = Object.assign({ need_open_comment: 1, only_fans_can_comment: 0 }, article || {});
    const payload = { media_id: mediaId, index: 0, articles: one };
    if (explicitlyDry) {
      return { ok: true, dry_run: true, would: { path: "/cgi-bin/draft/update", body: payload } };
    }
    const r = await call("/cgi-bin/draft/update", { method: "POST", body: payload });
    if (!r.ok) return r;
    return { ok: true, media_id: mediaId, updated: true, raw: r.data };
  }

  async function draftAdd(articles) {
    const list = (Array.isArray(articles) ? articles : [articles]).map((a) =>
      Object.assign({ need_open_comment: 1, only_fans_can_comment: 0 }, a),
    );
    const payload = { articles: list };
    if (explicitlyDry) {
      return { ok: true, dry_run: true, would: { path: "/cgi-bin/draft/add", body: payload } };
    }
    const r = await call("/cgi-bin/draft/add", { method: "POST", body: payload });
    if (!r.ok) return r;
    return { ok: true, media_id: (r.data && r.data.media_id) || "", raw: r.data };
  }

  async function draftList(offset = 0, count = 20, noContent = 1) {
    const r = await call("/cgi-bin/draft/batchget", {
      method: "POST",
      body: { offset, count, no_content: noContent },
    });
    if (!r.ok) return r;
    return {
      ok: true,
      total: Number((r.data && r.data.total_count) || 0),
      items: (r.data && r.data.item) || [],
    };
  }

  async function draftGet(mediaId) {
    const r = await call("/cgi-bin/draft/get", { method: "POST", body: { media_id: mediaId } });
    if (!r.ok) return r;
    return { ok: true, item: (r.data && r.data.news_item) || [], raw: r.data };
  }

  /** 从公众号草稿箱删掉一篇（不可恢复；本地 article 目录不动）。 */
  async function draftDelete(mediaId) {
    const mid = String(mediaId || "").trim();
    if (!mid) return { ok: false, code: "no_media_id", error: "缺 media_id" };
    const payload = { media_id: mid };
    if (explicitlyDry) {
      return { ok: true, dry_run: true, would: { path: "/cgi-bin/draft/delete", body: payload } };
    }
    const r = await call("/cgi-bin/draft/delete", { method: "POST", body: payload });
    if (!r.ok) return r;
    return { ok: true, media_id: mid, deleted: true, raw: r.data };
  }

  async function freepublishSubmit(mediaId) {
    if (explicitlyDry) {
      return {
        ok: true,
        dry_run: true,
        would: { path: "/cgi-bin/freepublish/submit", body: { media_id: mediaId } },
      };
    }
    const r = await call("/cgi-bin/freepublish/submit", { method: "POST", body: { media_id: mediaId } });
    if (!r.ok) return r;
    return {
      ok: true,
      publish_id: (r.data && r.data.publish_id) || "",
      msg_data_id: (r.data && r.data.msg_data_id) || "",
      raw: r.data,
    };
  }

  async function freepublishGet(publishId) {
    const r = await call("/cgi-bin/freepublish/get", {
      method: "POST",
      body: { publish_id: publishId },
    });
    if (!r.ok) return r;
    const d = r.data || {};
    /* publish_status: 0 成功 1 发布中 2 原创失败 3 常规失败 4 平台审核不通过 5 成功后用户删除 6 成功后系统封禁 */
    return {
      ok: true,
      status: Number(d.publish_status),
      article_id: d.article_id || "",
      fail_idx: d.fail_idx || [],
      raw: d,
    };
  }

  /**
   * 永久图片素材（草稿封面要用 thumb_media_id，来源只能是素材库）。
   * 走 multipart，不手动拼 boundary —— 那是最容易把中文文件名写坏的一步。
   */
  async function addMaterialImage(filePath, filename) {
    if (!hasCredentials()) {
      return { ok: false, code: "no_credentials", dry_run: true, hint: "没配 AppID/Secret" };
    }
    if (!fs.existsSync(filePath)) return { ok: false, code: "no_file", hint: "文件不存在：" + filePath };
    if (explicitlyDry) {
      return { ok: true, dry_run: true, would: { path: "/cgi-bin/material/add_material?type=image", file: filePath } };
    }
    const t = await token({});
    if (!t.ok) return t;
    const name = filename || path.basename(filePath);
    const buf = fs.readFileSync(filePath);
    const form = new FormData();
    form.append("media", new Blob([buf]), name);
    const body = await sendWx("/cgi-bin/material/add_material", {
      method: "POST",
      query: { type: "image", access_token: t.access_token },
      form,
    });
    const code = Number((body && body.errcode) || 0);
    if (code !== 0) {
      return { ok: false, errcode: code, errmsg: (body && body.errmsg) || "", hint: hintFor(code) };
    }
    return { ok: true, media_id: body.media_id, url: body.url || "", raw: body };
  }

  /* 正文插图要用图文 URL，不能用封面的 thumb_media_id。 */
  async function uploadContentImage(filePath, filename) {
    if (!hasCredentials()) {
      return { ok: false, code: "no_credentials", dry_run: true, hint: "没配 AppID/Secret" };
    }
    if (!fs.existsSync(filePath)) return { ok: false, code: "no_file", hint: "文件不存在：" + filePath };
    if (explicitlyDry) {
      return { ok: true, dry_run: true, would: { path: "/cgi-bin/media/uploadimg", file: filePath }, url: "" };
    }
    const t = await token({});
    if (!t.ok) return t;
    const name = filename || path.basename(filePath);
    const buf = fs.readFileSync(filePath);
    const form = new FormData();
    form.append("media", new Blob([buf]), name);
    const body = await sendWx("/cgi-bin/media/uploadimg", {
      method: "POST",
      query: { access_token: t.access_token },
      form,
    });
    const code = Number((body && body.errcode) || 0);
    if (code !== 0 || !body.url) {
      return { ok: false, errcode: code, errmsg: (body && body.errmsg) || "", hint: hintFor(code) || "正文图没拿到 URL" };
    }
    return { ok: true, url: body.url, raw: body };
  }

  /** 已发布文章列表（群发记录）。只读，用来做「历史内容」。 */
  async function freepublishList(offset = 0, count = 20, noContent = 1) {
    const r = await call("/cgi-bin/freepublish/batchget", {
      method: "POST",
      body: { offset: offset, count: count, no_content: noContent },
    });
    if (!r.ok) return r;
    return {
      ok: true,
      total: Number((r.data && r.data.total_count) || 0),
      items: (r.data && r.data.item) || [],
      raw: r.data,
    };
  }

  /** 图文数据（需要认证账号）。日期窗口最长 30 天。 */
  async function articleSummary(beginDate, endDate) {
    const r = await call("/datacube/getarticlesummary", {
      method: "POST",
      body: { begin_date: beginDate, end_date: endDate },
    });
    if (!r.ok) return r;
    return { ok: true, list: (r.data && r.data.list) || [], raw: r.data };
  }

  /** 文章详细数据（阅读/分享/收藏），按文章聚合。窗口最长 30 天。 */
  async function articleTotal(beginDate, endDate) {
    const r = await call("/datacube/getarticletotal", {
      method: "POST",
      body: { begin_date: beginDate, end_date: endDate },
    });
    if (!r.ok) return r;
    return { ok: true, list: (r.data && r.data.list) || [], raw: r.data };
  }

  return {
    hasCredentials,
    token,
    invalidateToken,
    call,
    capabilities,
    draftAdd,
    draftUpdate,
    uploadContentImage,
    draftList,
    draftDelete,
    addMaterialImage,
    draftGet,
    freepublishSubmit,
    freepublishGet,
    articleSummary,
    articleTotal,
    freepublishList,
    paths: { cacheDir, tokenFile },
    base,
    /* 第 271 轮：给 doctor / 设置页看「现在走哪条出口」：{ mode: "relay"|"direct", control_url, egress_ip } */
    egress() {
      return { mode: egressMode, control_url: controlUrl, has_token: Boolean(controlToken) };
    },
  };
}

module.exports = { createWechatMp, resolveCredentials, resolveControlToken, ERR_HINTS, TOKEN_ERRCODES, DEFAULT_CONTROL_URL };
