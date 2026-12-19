"use strict";

/**
 * ipc/media.js — 运行时配置 / 麦克风权限 / 系统设置跳转 IPC 域。
 *
 * 第 157 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 *
 * 窗口权限策略 installPermissionPolicy() 必须在第一个窗口加载页面之前装好
 * （main.js whenReady 里调用），所以除了 register 之外还导出一个显式安装口。
 */

const { session, shell, systemPreferences } = require("electron");

/* ---------------- 麦克风 / 媒体权限（NotAllowedError 的三层成因） ----------
 * 症状：点麦克风立刻收到 NotAllowedError，渲染端只能打出「麦克风被拒绝」。
 * 这不是渲染端的问题，缺任何一层都还是拒：
 *   1. 会话层 —— Electron 默认不替页面回答 media 权限请求，必须装
 *      setPermissionRequestHandler + setPermissionCheckHandler，否则
 *      getUserMedia 直接失败；
 *   2. 系统层 —— macOS 的 TCC 只有 askForMediaAccess('microphone') 才会真正
 *      弹授权框。用户以前点过「不允许」时状态就是 'denied'，代码再问也不会
 *      再弹，只能引导去系统设置改；
 *   3. 打包层 —— 壳的 Info.plist 必须有 NSMicrophoneUsageDescription（见
 *      package.json build.mac.extendInfo），否则系统静默拒绝。
 * 这里只放行白名单里的权限，其余一律拒：不把 handler 写成恒 true。 */
const ALLOWED_PERMISSIONS = new Set([
  "media",                    // getUserMedia({audio:true})
  "display-capture",          // 电脑操作面板的屏幕共享
  "notifications",
  "clipboard-sanitized-write",
  "fullscreen",
  "pointerLock",
]);

function logPerm(line) {
  try { process.stdout.write("[perm] " + line + "\n"); } catch (_) { /* no-op */ }
}

function installMediaPermissionPolicy() {
  try {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const mediaTypes = (details && details.mediaTypes) || [];
      const known = ALLOWED_PERMISSIONS.has(permission);
      const ok = known && (permission !== "media" || mediaTypes.length === 0 ||
        mediaTypes.includes("audio"));
      logPerm("request " + permission + " media=" + JSON.stringify(mediaTypes) +
        " -> " + (ok ? "allow" : "deny"));
      callback(ok);
    });
    ses.setPermissionCheckHandler((_wc, permission, _origin, details) => {
      if (!ALLOWED_PERMISSIONS.has(permission)) return false;
      if (permission !== "media") return true;
      const t = String((details && details.mediaType) || "");
      return t === "" || t === "audio" || t === "unknown";
    });
    logPerm("policy installed（白名单 " + ALLOWED_PERMISSIONS.size + " 项）");
  } catch (e) {
    logPerm("policy install failed: " + (e && e.message));
  }
}

function installPermissionPolicy() {
  installMediaPermissionPolicy();
}

/* 返回 TCC 的真实状态；只有 not-determined 时才弹系统授权框。
 * 'denied' 不再追问 —— 追问不会弹，只会让用户以为按钮坏了。 */
async function ensureMicrophoneAccess() {
  const platform = process.platform;
  if (platform !== "darwin") return { status: "not-required", platform, canPrompt: false };
  let status = "unknown";
  try {
    status = systemPreferences.getMediaAccessStatus("microphone");
    if (status === "not-determined") {
      const granted = await systemPreferences.askForMediaAccess("microphone");
      status = granted ? "granted" : "denied";
      logPerm("askForMediaAccess -> " + status);
    } else {
      logPerm("microphone status=" + status);
    }
  } catch (e) {
    logPerm("getMediaAccessStatus failed: " + (e && e.message));
    return { status: "unknown", platform, canPrompt: false, error: String(e && e.message) };
  }
  /* canPrompt 的语义要窄：只有 not-determined 才可能弹出系统授权框。
     denied / restricted 再问也不会弹，渲染端的指引必须是「去系统设置」。 */
  return {
    status,
    platform,
    canPrompt: status === "not-determined",
    needsSettings: status === "denied" || status === "restricted",
  };
}

function openMicSettingsPane() {
  try {
    shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e && e.message) };
  }
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;

  ipcMain.handle("bitbot:runtime:config", async () => ({
    url: String(process.env.BITBOT_RUNTIME_URL || ""),
    token: String(process.env.BITBOT_RUNTIME_TOKEN || ""),
  }));

  ipcMain.handle("bitbot:media:mic", async () => {
    const r = await ensureMicrophoneAccess();
    return { ok: r.status === "granted" || r.status === "not-required", ...r };
  });
  ipcMain.handle("bitbot:media:micSettings", async () => openMicSettingsPane());
}

module.exports = { register, installPermissionPolicy };
