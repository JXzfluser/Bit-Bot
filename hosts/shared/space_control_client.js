"use strict";

/**
 * space_control_client.js — 控制面（ADR 0018 D2）账号/成员/仓库绑定客户端。
 *
 * 第 237 轮。控制面只存账号、设备、成员、配置；会话/快照/事件在 GitHub 数据面。
 * 本模块零第三方依赖，供桌面主进程 IPC 层调用；fetch 可注入（测试用）。
 *
 * 纪律：
 *   - 控制令牌（`bbd_`）只进 `Authorization: Bearer` 头，不进 URL、不进 body、不进日志；
 *   - 网络失败归一为 `code:"network"`，不回显底层错误；
 *   - 服务端错误码原样透传（owner_only / invalid_invite / field_not_writable …），
 *     渲染层再翻人话。
 */

const CONTROL_BASE = "https://api.ai-bot.cc";
const FETCH_TIMEOUT_MS = 15000;

/** 归一化服务端失败结果：保留错误码 / hint / 原始状态，不丢上下文。 */
function fail(code, status, json, extra) {
  const j = json && typeof json === "object" ? json : {};
  return Object.assign(
    {
      ok: false,
      code: code || j.error || "unknown",
      status: status || 0,
      message: j.hint || j.message || null,
    },
    extra || {},
  );
}

/**
 * createSpaceControlClient({ base, fetchImpl, now, timeoutMs })
 * 返回 { publicInfo, getStatus, invite, login, redeem, bindRepo, revokeDevice }。
 */
function createSpaceControlClient(opts) {
  const o = opts || {};
  const base = String(o.base || CONTROL_BASE).replace(/\/+$/, "");
  const fetchImpl = o.fetchImpl || (typeof fetch === "function" ? fetch : null);
  const now = typeof o.now === "function" ? o.now : () => new Date().toISOString();
  const timeoutMs = o.timeoutMs || FETCH_TIMEOUT_MS;

  async function req(method, apiPath, payload) {
    const body = payload || {};
    const token = String(body.token || "").trim();
    const headers = { "content-type": "application/json", accept: "application/json" };
    if (token) headers.authorization = "Bearer " + token;
    const fetchBody = body.body === undefined ? undefined : JSON.stringify(body.body);
    let res;
    try {
      const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
      res = await fetchImpl(base + apiPath, { method, headers, body: fetchBody, signal });
    } catch (_) {
      return { network: true };
    }
    let json = null;
    try {
      json = typeof res.json === "function" ? await res.json() : res.json;
    } catch (_) {
      json = null;
    }
    return { status: res.status, json };
  }

  function normalize(method, apiPath, payload) {
    return async () => {
      if (!fetchImpl) return fail("no_fetch", 0, null, { message: "当前环境不支持联网校验" });
      const r = await req(method, apiPath, payload);
      if (r.network) return fail("network", 0, null, { message: "连不上控制面，请检查网络或代理" });
      if (r.status >= 200 && r.status < 300) {
        return Object.assign({ ok: true, status: r.status }, r.json || {});
      }
      const j = r.json && typeof r.json === "object" ? r.json : {};
      return fail(j.error || "unknown", r.status, r.json);
    };
  }

  return {
    /** GET /v1/public-info（匿名，只读：是否已初始化、空间名）。 */
    publicInfo: () => normalize("GET", "/v1/public-info", {})(),

    /** GET /v1/space/status（Bearer；成员/设备/角色）。 */
    getStatus: (token) => normalize("GET", "/v1/space/status", { token })(),

    /** POST /v1/space/invite（owner 设备；返回一次性加入码与过期时间）。 */
    invite: async (args) => {
      const a = args || {};
      const token = String(a.token || "").trim();
      if (!token) return fail("not_connected", 0, null, { message: "还没在控制面登录（当前仅本机模式）" });
      const body = {};
      if (Number.isFinite(Number(a.ttlSec)) && Number(a.ttlSec) > 0) body.ttl_sec = Math.floor(Number(a.ttlSec));
      return normalize("POST", "/v1/space/invite", { token, body })();
    },

    /** POST /v1/space/redeem（匿名；凭加入码建 member 并签发设备令牌）。 */
    redeem: async (args) => {
      const a = args || {};
      const body = {
        code: String(a.code || "").trim(),
        name: String(a.name || "").trim(),
        password: String(a.password || ""),
      };
      if (a.deviceName) body.device_name = String(a.deviceName).slice(0, 60);
      return normalize("POST", "/v1/space/redeem", { body })();
    },

    /** POST /v1/space/login（匿名；已注册成员用昵称 + 口令换设备令牌；错误码 invalid_credentials / too_many_auth_failures）。 */
    login: async (args) => {
      const a = args || {};
      const body = {
        name: String(a.name || "").trim(),
        password: String(a.password || ""),
      };
      if (a.deviceName) body.device_name = String(a.deviceName).slice(0, 60);
      return normalize("POST", "/v1/space/login", { body })();
    },

    /** POST /v1/space/bind-repo（owner 设备；绑定 GitHub owner/repo，私有仓须 allowPrivate）。 */
    bindRepo: async (args) => {
      const a = args || {};
      const token = String(a.token || "").trim();
      if (!token) return fail("not_connected", 0, null, { message: "还没在控制面登录（当前仅本机模式）" });
      const body = { repo: String(a.repo || "").trim() };
      if (a.allowPrivate === true) body.allow_private = true;
      return normalize("POST", "/v1/space/bind-repo", { token, body })();
    },

    /** POST /v1/space/devices/revoke（owner 设备；吊销非当前设备，不能吊销最后一名 owner 的设备）。 */
    revokeDevice: async (args) => {
      const a = args || {};
      const token = String(a.token || "").trim();
      if (!token) return fail("not_connected", 0, null, { message: "还没在控制面登录（当前仅本机模式）" });
      const body = { id: String(a.id || "").trim() };
      return normalize("POST", "/v1/space/devices/revoke", { token, body })();
    },

    now,
  };
}

module.exports = {
  CONTROL_BASE,
  FETCH_TIMEOUT_MS,
  createSpaceControlClient,
};
