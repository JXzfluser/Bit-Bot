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

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const DATA_ROOT = ctx.dataRoot;
  const P = ctx.path || path;
  const root = P.join(P.dirname(DATA_ROOT), "space-sync");
  const repoDir = P.join(P.dirname(DATA_ROOT), "space-repo");
  const statePath = P.join(root, "state.json");
  const tokenEncPath = P.join(root, "token.enc");
  const tokenPlainPath = P.join(root, "token.plain");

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
    try { fs.rmSync(statePath, { force: true }); } catch (_) {}
    return { ok: true, connected: false, mode: "local-only", dir: repoDir };
  });
}

module.exports = { register };