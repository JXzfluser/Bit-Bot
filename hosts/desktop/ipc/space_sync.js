"use strict";

/**
 * ipc/space_sync.js — 多端数据仓库（GitHub 私有仓）连接面：状态 / 连接 / 立即同步 / 断开。
 *
 * 第 234 轮（ADR 0018 P2）。由 ipc/index.js 自动装配；只依赖 ctx.ipcMain / ctx.dataRoot / ctx.path。
 *
 * 纪律：
 *   - token 不进 data/、不进渲染层、不进日志、不进 git remote URL；
 *     存 <userData>/space-sync/token.enc（safeStorage 加密，0600）；系统不支持加密时退到
 *     token.plain（0600）并在 state.json 标 encrypted:false，不假装加密。
 *   - 未连接时如实返回 connected:false（仅本机模式），不假装同步。
 *   - 本地仓在 <userData>/space-repo，与 data/ 分开；仓库里只放 space_sync_layout 契约内的文件。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const clientLib = require("../../shared/space_sync_client");
const controlClientLib = require("../../shared/space_control_client");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const DATA_ROOT = ctx.dataRoot;
  const P = ctx.path || path;
  const root = P.join(P.dirname(DATA_ROOT), "space-sync");
  const repoDir = P.join(P.dirname(DATA_ROOT), "space-repo");
  const statePath = P.join(root, "state.json");
  const tokenEncPath = P.join(root, "token.enc");
  const tokenPlainPath = P.join(root, "token.plain");
  const controlTokenEncPath = P.join(root, "control-token.enc");
  const controlTokenPlainPath = P.join(root, "control-token.plain");
  /* 控制面客户端可在测试里注入；默认指向公网控制面（可用 BITBOT_CONTROL_URL 覆盖）。 */
  const ctrl = ctx.controlClient || controlClientLib.createSpaceControlClient({
    base: process.env.BITBOT_CONTROL_URL || undefined,
  });

  function safeStorageOrNull() {
    try {
      const el = require("electron");
      if (el && el.safeStorage && typeof el.safeStorage.encryptString === "function") return el.safeStorage;
    } catch (_) { /* 非 Electron / 单测环境 */ }
    return null;
  }

  function writePrivate(p, data) {
    fs.mkdirSync(P.dirname(p), { recursive: true });
    fs.writeFileSync(p, data, { mode: 0o600 });
    try { fs.chmodSync(p, 0o600); } catch (_) {}
  }

  function readState() {
    try {
      return JSON.parse(fs.readFileSync(statePath, "utf8"));
    } catch (_) {
      return null;
    }
  }

  function saveToken(token) {
    const ss = safeStorageOrNull();
    if (ss && ss.isEncryptionAvailable && ss.isEncryptionAvailable()) {
      writePrivate(tokenEncPath, ss.encryptString(String(token)).toString("base64"));
      try { fs.rmSync(tokenPlainPath, { force: true }); } catch (_) {}
      return { encrypted: true };
    }
    writePrivate(tokenPlainPath, String(token));
    try { fs.rmSync(tokenEncPath, { force: true }); } catch (_) {}
    return { encrypted: false };
  }

  function loadToken() {
    try {
      if (fs.existsSync(tokenEncPath)) {
        const ss = safeStorageOrNull();
        if (!ss) return "";
        return ss.decryptString(Buffer.from(fs.readFileSync(tokenEncPath, "utf8").trim(), "base64"));
      }
    } catch (_) { return ""; }
    try {
      if (fs.existsSync(tokenPlainPath)) return fs.readFileSync(tokenPlainPath, "utf8");
    } catch (_) {}
    return "";
  }

  function clearToken() {
    for (const p of [tokenEncPath, tokenPlainPath]) {
      try { fs.rmSync(p, { force: true }); } catch (_) {}
    }
  }

  function saveControlToken(token) {
    const ss = safeStorageOrNull();
    if (ss && ss.isEncryptionAvailable && ss.isEncryptionAvailable()) {
      writePrivate(controlTokenEncPath, ss.encryptString(String(token)).toString("base64"));
      try { fs.rmSync(controlTokenPlainPath, { force: true }); } catch (_) {}
      return { encrypted: true };
    }
    writePrivate(controlTokenPlainPath, String(token));
    try { fs.rmSync(controlTokenEncPath, { force: true }); } catch (_) {}
    return { encrypted: false };
  }

  function loadControlToken() {
    try {
      if (fs.existsSync(controlTokenEncPath)) {
        const ss = safeStorageOrNull();
        if (!ss) return "";
        return ss.decryptString(Buffer.from(fs.readFileSync(controlTokenEncPath, "utf8").trim(), "base64"));
      }
    } catch (_) { return ""; }
    try {
      if (fs.existsSync(controlTokenPlainPath)) return fs.readFileSync(controlTokenPlainPath, "utf8");
    } catch (_) {}
    return "";
  }

  function clearControlToken() {
    for (const p of [controlTokenEncPath, controlTokenPlainPath]) {
      try { fs.rmSync(p, { force: true }); } catch (_) {}
    }
  }

  function controlStatusPayload(state) {
    const hasToken = Boolean(loadControlToken());
    const c = (state && state.control) || {};
    return {
      ok: true,
      connected: hasToken,
      role: c.role || (hasToken ? "member" : null),
      deviceId: c.deviceId || null,
      memberId: c.memberId || null,
      spaceId: c.spaceId || null,
      name: c.name || null,
      encrypted: c.encrypted !== false,
    };
  }

  function ensureDeviceId(state) {
    if (state && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(state.deviceId || ""))) return state.deviceId;
    return "dev-" + crypto.randomBytes(4).toString("hex");
  }

  function buildClient(state) {
    return clientLib.createSyncClient({
      dir: repoDir,
      deviceId: ensureDeviceId(state),
      role: state.role === "owner" ? "owner" : "member",
      remoteUrl: "https://github.com/" + state.owner + "/" + state.repo + ".git",
      token: loadToken(),
      branch: state.branch || "main",
    });
  }

  function statusPayload(state) {
    if (!state || !state.owner || !state.repo) {
      return { ok: true, connected: false, mode: "local-only", dir: repoDir, message: "仅本机模式：还没连接数据仓库，对话数据只在这台设备上" };
    }
    const c = buildClient(state);
    const st = c.status();
    return {
      ok: true,
      connected: Boolean(st.connected),
      configured: true,
      mode: st.connected ? "synced" : "local-only",
      owner: state.owner,
      repo: state.repo,
      fullName: state.owner + "/" + state.repo,
      branch: state.branch || "main",
      deviceId: state.deviceId,
      role: state.role || "member",
      encrypted: state.encrypted !== false,
      lastSyncAt: st.lastSyncAt || state.lastSyncAt || null,
      lastError: st.lastError || null,
      conflict: Boolean(st.conflict),
      dir: repoDir,
    };
  }

  ipcMain.handle("bitbot:space:sync:status", async () => {
    try {
      return statusPayload(readState());
    } catch (e) {
      return { ok: false, code: "status_failed", message: "读取同步状态失败：" + String((e && e.message) || e) };
    }
  });

  ipcMain.handle("bitbot:space:sync:connect", async (_e, payload) => {
    const p = payload || {};
    const token = String(p.token || "").trim();
    const conn = await clientLib.connectGithub({
      token,
      owner: p.owner ? String(p.owner) : undefined,
      repo: p.repo ? String(p.repo) : undefined,
      spaceName: p.spaceName ? String(p.spaceName) : undefined,
      create: true,
    });
    if (!conn.ok) return conn;
    const prev = readState() || {};
    const enc = saveToken(token);
    const state = {
      version: 1,
      owner: conn.owner,
      repo: conn.repo,
      branch: conn.defaultBranch || "main",
      deviceId: ensureDeviceId(prev),
      role: p.role === "member" ? "member" : (prev.role === "member" && prev.owner === conn.owner && prev.repo === conn.repo ? "member" : "owner"),
      encrypted: enc.encrypted,
      connectedAt: new Date().toISOString(),
      lastSyncAt: null,
    };
    writePrivate(statePath, JSON.stringify(state, null, 2) + "\n");
    const client = buildClient(state);
    const pull = await client.pull();
    state.lastSyncAt = client.status().lastSyncAt || null;
    state.lastError = client.status().lastError || null;
    writePrivate(statePath, JSON.stringify(state, null, 2) + "\n");
    let connectResult = null;
    if (typeof ctx.broadcast === "function") {
      try { connectResult = ctx.broadcast({ type: "space:sync:changed", connected: true }); } catch (_) {}
    }
    return {
      ok: true,
      code: "connected",
      owner: conn.owner,
      repo: conn.repo,
      fullName: conn.fullName,
      initialized: conn.initialized,
      manifest: conn.manifest,
      pull,
      status: statusPayload(state),
      broadcast: connectResult,
    };
  });

  ipcMain.handle("bitbot:space:sync:now", async () => {
    const state = readState();
    if (!state || !state.owner || !state.repo) {
      return { ok: false, code: "not_connected", message: "还没连接数据仓库（当前仅本机模式）" };
    }
    const client = buildClient(state);
    const pull = await client.pull();
    const st = client.status();
    state.lastSyncAt = st.lastSyncAt || state.lastSyncAt || null;
    state.lastError = st.lastError || null;
    writePrivate(statePath, JSON.stringify(state, null, 2) + "\n");
    return Object.assign({}, pull, { status: statusPayload(state) });
  });

  ipcMain.handle("bitbot:space:sync:disconnect", async () => {
    clearToken();
    clearControlToken();
    try { fs.rmSync(statePath, { force: true }); } catch (_) {}
    return { ok: true, connected: false, mode: "local-only", dir: repoDir };
  });

  /* ---- 控制面：加入空间 / 邀请成员 / 绑定仓库（第 237 轮） ---- */

  ipcMain.handle("bitbot:space:control:status", async () => {
    try {
      return controlStatusPayload(readState());
    } catch (e) {
      return { ok: false, code: "status_failed", message: "读取控制面状态失败：" + String((e && e.message) || e) };
    }
  });

  ipcMain.handle("bitbot:space:control:invite", async (_e, payload) => {
    const p = payload || {};
    const token = loadControlToken();
    if (!token) return { ok: false, code: "not_connected", message: "还没在控制面登录（当前仅本机模式）" };
    const res = await ctrl.invite({ token, ttlSec: p.ttlSec });
    return res;
  });

  /** 控制面登录/兑换成功后：保存设备令牌并把控制面身份写进 state.control。 */
  function acceptControlToken(res) {
    const token = String(res.token || "");
    if (!token) return { ok: false, code: "no_token", message: "控制面未返回设备令牌" };
    const enc = saveControlToken(token);
    const prev = readState() || {};
    const space = res.space || {};
    const member = res.member || {};
    prev.control = {
      role: member.role || "member",
      memberId: member.id || null,
      deviceId: res.device && res.device.id ? res.device.id : null,
      spaceId: space.space_id || null,
      name: member.name || null,
      connectedAt: new Date().toISOString(),
      encrypted: enc.encrypted,
    };
    writePrivate(statePath, JSON.stringify(prev, null, 2) + "\n");
    return {
      ok: true,
      member,
      device: res.device || null,
      space,
      status: controlStatusPayload(prev),
    };
  }

  ipcMain.handle("bitbot:space:control:join", async (_e, payload) => {
    const p = payload || {};
    const res = await ctrl.redeem({
      code: p.code,
      name: p.name,
      password: p.password,
      deviceName: p.deviceName,
    });
    if (!res.ok) return res;
    return acceptControlToken(res);
  });

  ipcMain.handle("bitbot:space:control:login", async (_e, payload) => {
    const p = payload || {};
    if (typeof ctrl.login !== "function") return { ok: false, code: "unsupported", message: "当前控制面客户端不支持登录" };
    const res = await ctrl.login({
      name: p.name,
      password: p.password,
      deviceName: p.deviceName,
    });
    if (!res.ok) return res;
    return acceptControlToken(res);
  });

  ipcMain.handle("bitbot:space:control:bindRepo", async (_e, payload) => {
    const p = payload || {};
    const token = loadControlToken();
    if (!token) return { ok: false, code: "not_connected", message: "还没在控制面登录（当前仅本机模式）" };
    const res = await ctrl.bindRepo({ token, repo: p.repo, allowPrivate: Boolean(p.allowPrivate) });
    return res;
  });

  /* ---- 控制面：成员列表 / 退出账号（第 239 轮） ----
   * 成员列表复用只读路由 GET /v1/space/status（服务端已脱敏：成员无口令哈希、设备无令牌哈希），
   * 这里再白名单挑字段，只把昵称/角色/设备名交给渲染层。 */

  ipcMain.handle("bitbot:space:control:members", async () => {
    const token = loadControlToken();
    if (!token) return { ok: false, code: "not_connected", message: "还没在控制面登录（当前仅本机模式）" };
    if (typeof ctrl.getStatus !== "function") return { ok: false, code: "unsupported", message: "当前控制面客户端不支持读取成员" };
    let res = null;
    try { res = await ctrl.getStatus(token); } catch (_) { res = { ok: false, code: "network" }; }
    if (!res || !res.ok) return res && typeof res === "object" ? res : { ok: false, code: "unknown" };
    const members = (Array.isArray(res.members) ? res.members : []).map((m) => ({
      id: String((m && m.id) || ""),
      name: String((m && m.name) || ""),
      role: m && m.role === "owner" ? "owner" : "member",
      createdAt: String((m && m.created_at) || ""),
    }));
    const devices = (Array.isArray(res.devices) ? res.devices : []).map((d) => ({
      id: String((d && d.id) || ""),
      name: String((d && d.name) || ""),
      revoked: Boolean(d && (d.revoked || d.revoked_at)),
      lastSeenAt: String((d && d.last_seen_at) || ""),
    }));
    return { ok: true, role: res.role || "", members, devices };
  });

  /* 退出账号：只清控制令牌与 state.control，不碰 GitHub 令牌 / 仓库 / 分支（数据仓库连接保持）。 */
  ipcMain.handle("bitbot:space:control:logout", async () => {
    clearControlToken();
    const prev = readState();
    if (prev && prev.control) {
      delete prev.control;
      writePrivate(statePath, JSON.stringify(prev, null, 2) + "\n");
    }
    const after = readState();
    return {
      ok: true,
      connected: false,
      repoStillConnected: Boolean(after && after.owner && after.repo),
      status: controlStatusPayload(after),
    };
  });
}

module.exports = { register };