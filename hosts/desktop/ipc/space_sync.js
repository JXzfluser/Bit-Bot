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
const defaultClientLib = require("../../shared/space_sync_client");
const controlClientLib = require("../../shared/space_control_client");
const bridge = require("../../shared/space_conversation_bridge");
const pushApiLib = require("../../shared/space_github_api_push");

function register(ctx) {
  const clientLib = ctx.clientLib || defaultClientLib;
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

  /* 第 243 轮：git 通道连不上时的 REST 直推兜底。门禁可经 ctx.apiPusherFactory 注入桩；
     生产按 state + 已存 GitHub 令牌构造；缺令牌/缺仓库配置时返回 null（不假装兜底）。 */
  function buildApiPusher(state) {
    if (typeof ctx.apiPusherFactory === "function") return ctx.apiPusherFactory(state);
    if (!state || !state.owner || !state.repo) return null;
    const token = loadToken();
    if (!token) return null;
    try {
      return pushApiLib.createApiPusher({
        owner: state.owner,
        repo: state.repo,
        branch: state.branch || "main",
        token,
        deviceId: ensureDeviceId(state),
      });
    } catch (_) {
      return null;
    }
  }

  function fallbackMessage(error) {
    switch (error) {
      case "network": return "连不上 GitHub，REST 兜底也失败：网络不可达";
      case "auth": return "令牌无效或缺少仓库写入权限，请重新连接";
      case "not_found": return "仓库或会话不存在";
      case "rate_limited": return "GitHub 访问限流，请稍后重试";
      case "secret_blocked": return "内容里像是包含密钥或令牌，已拦截，没有写入仓库";
      case "no_token": return "还没有 GitHub 令牌，无法 REST 兜底推送";
      default: return "REST 兜底推送失败，请稍后重试";
    }
  }

  function statusPayload(state) {
    if (!state || !state.owner || !state.repo) {
      return { ok: true, connected: false, mode: "local-only", dir: repoDir, message: "仅本机模式：还没连接数据仓库，对话数据只在这台设备上" };
    }
    const c = buildClient(state);
    const st = c.status();
    /* 第 241 轮修：新建的 client 每次 connected 都是 false（只有跑过 ensureRepo 的实例才置 true），
       所以已配置仓库时必须看 cloned —— 否则刚连上/重启后状态永远谎报「仅本机模式」。 */
    const connected = Boolean(st.connected || st.cloned);
    return {
      ok: true,
      connected,
      configured: true,
      mode: connected ? "synced" : "local-only",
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
    /* 第 244 轮真机暴露：connect 重建 state 时丢掉 prev.control → 先登录账号再连数据仓库，
       账号身份（zfl / owner / deviceId）会被抹成「已登录但匿名 member」，设置页显示不出空间主人。
       连接仓库不得改写账号态，原样保留。 */
    if (prev.control && typeof prev.control === "object") state.control = prev.control;
    writePrivate(statePath, JSON.stringify(state, null, 2) + "\n");
    const client = buildClient(state);
    const pull = await client.pull();
    state.lastSyncAt = client.status().lastSyncAt || null;
    state.lastError = client.status().lastError || null;
    writePrivate(statePath, JSON.stringify(state, null, 2) + "\n");
    let connectResult = null;
    if (typeof ctx.broadcast === "function") {
      try { connectResult = ctx.broadcast("bitbot:space:sync-changed", { connected: true }); } catch (_) {}
    }
    /* 第 241 轮：刚连上就把本机已有的对话推上去（不等用户点「立即同步」）。 */
    try { scheduleAutoSync(50); } catch (_) {}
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

  /* ---- 第 241 轮：对话数据 ⇄ GitHub 共享空间（两个方向都做） --------------------
     push：本机 sessions（data/desktop/sessions.json）里仓库还没有的消息 → appendEvents 追加进
           sessions/<id>/events/<deviceId>.ndjson（按消息 id 去重、只追加）。
     pull：仓库里所有会话 → mergeEvents → mergeIntoLocal → sessions.mergeRemote 并回本机，
           通过 bitbot:sessions-changed 通知界面刷新侧栏。
     自动：会话每次落盘后 4 秒去抖推一次；每 60 秒兜底拉一次（其它设备的新消息）。
           busy 期间再次触发直接跳过；未连接就什么都不做（不假装同步）。 */
  let storeRef = null;
  function sessionStore() {
    if (storeRef) return storeRef;
    try {
      const { getSessionStore } = require("../sessions");
      const repoRoot = ctx.repoRoot || path.resolve(__dirname, "..", "..", "..");
      storeRef = getSessionStore(repoRoot, { dataRoot: DATA_ROOT });
    } catch (_) {
      storeRef = null;
    }
    return storeRef;
  }

  function readLocalSessions() {
    const store = sessionStore();
    if (!store) return [];
    const out = [];
    try {
      const listed = store.list();
      for (const row of (listed && listed.sessions) || []) {
        const g = store.get(row.id);
        if (g && g.ok && g.session) out.push(g.session);
      }
    } catch (_) { /* 读不到就按没有处理，下面如实报 0 */ }
    return out;
  }

  let syncing = false;
  async function syncConversations(reason) {
    const state = readState();
    if (!state || !state.owner || !state.repo) {
      return { ok: false, code: "not_connected", error: "not_connected", message: "还没连接数据仓库（当前仅本机模式）" };
    }
    if (syncing) return { ok: false, code: "busy", error: "busy", message: "正在同步中，请稍候" };
    syncing = true;
    const summary = {
      ok: false,
      reason: String(reason || "manual"),
      pulled: false,
      pushedSessions: 0,
      pushedMessages: 0,
      mergedSessions: 0,
      mergedMessages: 0,
      localSessions: 0,
      remoteSessions: 0,
      degraded: false,
      fallbackEvents: 0,
      mirrorReset: false,
      failed: [],
      at: new Date().toISOString(),
    };
    try {
      /* ctx.syncClientFactory 仅供门禁注入（本地裸仓两台“设备”走真实 IPC 处理器）；生产走 buildClient。 */
      const client = typeof ctx.syncClientFactory === "function" ? ctx.syncClientFactory(state) : buildClient(state);
      const pull = await client.pull();
      if (!pull.ok) {
        const pullErr = clientLib.classifyGitError(pull.detail || pull.message || "");
        /* 网络失败（git 通道整体不可达）：不提前返回，继续走 REST 兜底推送；远端合并本轮跳过。
           认证 / 冲突 / 普通 git 失败仍如实提前返回，不假装同步。 */
        if (pullErr.code !== "network" && pull.error !== "network") {
          state.lastError = pull.error || "pull_failed";
          writePrivate(statePath, JSON.stringify(state, null, 2) + "\n");
          return Object.assign(summary, { code: pull.error || "pull_failed", error: pull.error || "pull_failed", message: pull.message });
        }
        summary.pullNetwork = true;
      } else {
        summary.pulled = true;
      }
      const SAFE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
      const local = readLocalSessions();
      summary.localSessions = local.length;
      /* ① 推送：本机会话 → 仓库（只追加仓库里还没有的）。
         第 243 轮：git 推送被归为「网络不可达」时，自动改走 REST 直推兜底；
         认证失败 / 冲突 / 普通 git 失败不降级，如实记 failed。 */
      const pusher = buildApiPusher(state);
      let usedFallback = false;
      for (const sess of local) {
        const sid = String((sess && sess.id) || "");
        if (!SAFE.test(sid)) continue;
        const remote = client.readSession(sid);
        const plan = bridge.planPush(sess, remote && remote.ok ? remote : { events: [] });
        if (!plan.ok || !plan.drafts.length) continue;
        const msgCount = plan.drafts.filter((d) => d.type === "message.added").length;
        const res = await client.appendEvents(sid, plan.drafts, { message: "events: " + sid + " +" + plan.drafts.length });
        if (res.ok) {
          summary.pushedSessions++;
          summary.pushedMessages += msgCount;
          continue;
        }
        const gitErr = clientLib.classifyGitError(res.detail || res.message || "");
        const isNetwork = gitErr.code === "network" || res.error === "network";
        if (isNetwork && pusher) {
          usedFallback = true;
          const fr = await pusher.pushSession(sess);
          /* 第 244 轮修：本地裸仓可能因 git 网络失败而落后（或还没克隆），拿本地事件算出的草稿
             在远端可能早就存在——REST 兜底按远端实际事件去重后可能 0 新增（up-to-date）。
             这种不算「推送成功」也不标降级，避免界面虚报上传条数。 */
          if (fr.ok && fr.events > 0) {
            summary.pushedSessions++;
            summary.pushedMessages += msgCount;
            summary.degraded = true;
            summary.fallbackEvents = (summary.fallbackEvents || 0) + fr.events;
            continue;
          }
          if (fr.ok) continue;
          summary.failed.push({ sessionId: sid, error: fr.error || "push_failed", message: fallbackMessage(fr.error), fallback: "api" });
          continue;
        }
        summary.failed.push({ sessionId: sid, error: res.error || "push_failed", message: res.message || "", pending: Boolean(res.pending) });
      }
      /* 上一次写进工作区但没推成的（pending），这次顺手再提交一次，不留半截 */
      if (summary.failed.some((f) => f.pending)) {
        const flush = await client.commitPush("bitbot: flush pending events");
        if (flush.ok) summary.failed = summary.failed.filter((f) => !f.pending);
      }
      /* 第 244 轮：本轮走过 REST 兜底（成功或 up-to-date）时，本地镜像仓里 appendEvents 留下的
         未推成提交已被远端同一路径的新内容覆盖——回退镜像到 origin/<branch>，否则 git 恢复后
         pull --rebase 会因同文件冲突卡住。只动 space-repo 镜像，不碰用户 data/。 */
      if (usedFallback && typeof client.resetLocalToOrigin === "function") {
        const rs = await client.resetLocalToOrigin();
        summary.mirrorReset = Boolean(rs && rs.ok);
      }
      /* ② 拉取并合并：仓库所有会话 → 本机会话存储。pull 网络失败时本地裸仓拿不到新鲜远端数据，
         本轮跳过合并（避免把陈旧本地目录当成远端状态）；下次 git 通道恢复后自动补齐。 */
      const incoming = [];
      const nowIso = new Date().toISOString();
      const remoteIds = client.listSessions().filter((sid) => SAFE.test(sid));
      if (!summary.pullNetwork) summary.remoteSessions = remoteIds.length;
      if (!summary.pullNetwork) for (const sid of remoteIds) {
        const remote = client.readSession(sid);
        if (!remote || !remote.ok) continue;
        const view = bridge.fromEvents(sid, remote.events);
        const localHit = local.find((x) => x && x.id === sid) || null;
        const m = bridge.mergeIntoLocal(localHit, view, nowIso);
        if (m && m.changed && m.session) incoming.push(m.session);
      }
      if (incoming.length) {
        const store = sessionStore();
        if (store && typeof store.mergeRemote === "function") {
          const mr = store.mergeRemote(incoming);
          if (mr && mr.ok) {
            summary.mergedSessions = mr.addedSessions || 0;
            summary.mergedMessages = mr.addedMessages || 0;
            if (mr.changed) {
              try {
                if (typeof ctx.broadcast === "function") ctx.broadcast("bitbot:sessions-changed", store.list());
              } catch (_) { /* 界面通知失败不影响落盘结果 */ }
            }
          }
        }
      }
      const st = client.status();
      state.lastSyncAt = st.lastSyncAt || state.lastSyncAt || summary.at;
      /* 降级兜底成功且没有遗留失败时，清掉 git 通道留下的陈旧 lastError（否则界面会一直报同步失败）。 */
      state.lastError = summary.degraded && summary.failed.length === 0 ? null : (st.lastError || null);
      writePrivate(statePath, JSON.stringify(state, null, 2) + "\n");
      summary.lastSyncAt = state.lastSyncAt;
      summary.ok = summary.failed.length === 0;
      if (!summary.ok) {
        const f = summary.failed[0];
        summary.code = f.error;
        summary.error = f.error;
        summary.message = f.message || "";
      }
      return Object.assign(summary, { status: statusPayload(state) });
    } catch (e) {
      return Object.assign(summary, { code: "sync_failed", error: "sync_failed", message: "同步失败：" + String((e && e.message) || e) });
    } finally {
      syncing = false;
    }
  }

  ipcMain.handle("bitbot:space:sync:now", async () => syncConversations("manual"));

  /* 自动同步：会话落盘去抖 4 秒 + 每 60 秒兜底。定时器 unref，不拖住进程退出/单测。 */
  let autoTimer = null;
  function scheduleAutoSync(delayMs) {
    const state = readState();
    if (!state || !state.owner || !state.repo) return;
    if (autoTimer) return;
    autoTimer = setTimeout(() => {
      autoTimer = null;
      syncConversations("auto").catch(() => { /* 结果落在 state.json 与下次界面刷新 */ });
    }, Math.max(0, Number(delayMs) || 0));
    if (autoTimer && typeof autoTimer.unref === "function") autoTimer.unref();
  }
  try {
    const store = sessionStore();
    if (store && typeof store.subscribe === "function") {
      store.subscribe(() => {
        if (syncing) return;
        scheduleAutoSync(4000);
      });
    }
  } catch (_) { /* 订阅不上只是少了自动推，手动「立即同步」仍可用 */ }
  try {
    const timer = setInterval(() => {
      if (syncing) return;
      const state = readState();
      if (state && state.owner && state.repo) scheduleAutoSync(0);
    }, 60000);
    if (timer && typeof timer.unref === "function") timer.unref();
  } catch (_) {}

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

  /* 第 252 轮：owner 设备移除（吊销），令牌仍只留主进程。 */
  ipcMain.handle("bitbot:space:control:revokeDevice", async (_e, payload) => {
    const p = payload || {};
    const token = loadControlToken();
    if (!token) return { ok: false, code: "not_connected", message: "还没在控制面登录（当前仅本机模式）" };
    return ctrl.revokeDevice({ token, id: p.id });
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