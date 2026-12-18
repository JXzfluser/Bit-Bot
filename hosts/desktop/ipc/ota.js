"use strict";

/**
 * ipc/ota.js — 产品状态 / 自动更新（OTA）/ 安装态 IPC 域。
 *
 * 第 157 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 * 依赖 ctx：ipcMain、app、ffi、dataRoot、resourcesPath、isDevBuild。
 *
 * 自动更新器（electron-updater）的加载、下载完成监听与状态落盘都收在本文件；
 * main.js 只需在启动时调 persistAppInstallState()、菜单里调 checkForUpdates()。
 */

const fs = require("fs");
const path = require("path");

let autoUpdater = null;
try {
  autoUpdater = require("electron-updater").autoUpdater;
} catch (_e) {
  autoUpdater = null;
}

let dataRoot = null;
let appRef = null;
let resourcesPath = null;
let IS_DEV_BUILD = true; // ctx.isDevBuild 的快照，见 register()

/**
 * GP-77: persist install + OTA state so the shared Host (`update_status` kind)
 * reads the real values even from the CLI process. Read-only for the Computer
 * stores — app updates never touch data/desktop/computer.json or data/box.
 */
function persistAppInstallState() {
  try {
    const dir = path.join(dataRoot, "desktop");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "app-install.json"),
      JSON.stringify(
        {
          version: appRef && appRef.getVersion ? appRef.getVersion() : null,
          packaged: Boolean(appRef && appRef.isPackaged),
          updater_loaded: Boolean(autoUpdater),
          at: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
  } catch (_) { /* dev-run without write perms: update_status reports null */ }
}

/** Last OTA check result — honest residual until feed + packaged app. */
const otaState = {
  last_check: null,
  last_result: null,
  update_available: false,
  update_downloaded: false,
  error: null,
};

function persistOtaState() {
  try {
    const dir = path.join(dataRoot, "desktop");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "ota-state.json"),
      JSON.stringify(
        {
          last_check: otaState.last_check,
          last_result: otaState.last_result,
          update_available: otaState.update_available,
          update_downloaded: otaState.update_downloaded,
          error: otaState.error,
        },
        null,
        2,
      ),
    );
  } catch (_) { /* same */ }
}
if (autoUpdater) {
  autoUpdater.on("update-downloaded", (info) => {
    otaState.update_downloaded = true;
    otaState.last_result = { version: (info && info.version) || null };
    persistOtaState();
  });
}

/** 菜单「检查更新」用。 */
function checkForUpdates() {
  try { autoUpdater.checkForUpdates(); }
  catch (err) {
    process.stderr.write(`[desktop] ota check failed: ${err && err.message ? err.message : err}\n`);
  }
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const app = ctx.app;
  const ffi = ctx.ffi;
  dataRoot = ctx.dataRoot;
  appRef = app;
  resourcesPath = ctx.resourcesPath;
  IS_DEV_BUILD = Boolean(ctx.isDevBuild); // 三处行为分支都走 IS_DEV_BUILD，不裸用 app.isPackaged（prove_app_identity ID-17）

  /**
   * Whether this packaged app carries a baked github publish config (resources/
   * app-update.yml). If so, electron-updater already knows its feed (GitHub
   * Releases) with no env override. This lets us report OTA "feed_configured"
   * honestly instead of conflating it with the optional BITBOT_UPDATE_FEED_URL
   * self-host override.
   */
  function hasBakedGithubFeed() {
    try {
      if (!resourcesPath) return false;
      const p = path.join(resourcesPath, "app-update.yml");
      if (!fs.existsSync(p)) return false;
      return /provider:\s*['"]?github/i.test(fs.readFileSync(p, "utf8"));
    } catch (_) {
      return false;
    }
  }

  ipcMain.handle("bitbot:product:status", async () => {
    let llm = null;
    try {
      llm =
        typeof ffi.listLlmCatalog === "function"
          ? ffi.listLlmCatalog()
          : { active: ffi.resolveLlmConfig() };
    } catch (_) {
      llm = null;
    }
    const filingIcp = Boolean(String(process.env.BITBOT_ICP_FILING || "").trim());
    const filingAlgo = Boolean(
      String(process.env.BITBOT_ALGORITHM_FILING || "").trim(),
    );
    const moderation = process.env.BITBOT_CONTENT_MODERATION === "1";
    const otaFeed =
      Boolean(String(process.env.BITBOT_UPDATE_FEED_URL || "").trim()) ||
      (app.isPackaged && !IS_DEV_BUILD && hasBakedGithubFeed());
    return {
      ok: true,
      desktop_first: true,
      mobile_deferred: false,
      mobile_ready: true,
      llm: llm && llm.active ? llm.active : llm,
      filing: {
        icp: filingIcp,
        algorithm: filingAlgo,
        residual: !(filingIcp || filingAlgo),
      },
      content_moderation: { armed: moderation, residual: !moderation },
      ota: {
        feed_configured: otaFeed,
        updater_loaded: Boolean(autoUpdater),
        packaged: app.isPackaged,
        last_check: otaState.last_check,
        last_result: otaState.last_result,
        update_available: otaState.update_available,
        update_downloaded: otaState.update_downloaded,
        error: otaState.error,
        residual: !(otaFeed && autoUpdater && app.isPackaged),
      },
      pretend_complete: false,
    };
  });

  /** P4 auto-update — real electron-updater against BITBOT_UPDATE_FEED_URL; no pretend. */
  ipcMain.handle("bitbot:ota:check", async () => {
    const feed = String(process.env.BITBOT_UPDATE_FEED_URL || "").trim();
    if (!autoUpdater) {
      otaState.error = "electron-updater not installed";
      persistOtaState();
      return {
        ok: false,
        residual: true,
        error: otaState.error,
        pretend_update: false,
      };
    }
    if (!app.isPackaged) {
      otaState.error = "OTA check only in packaged app (npm run dist)";
      persistOtaState();
      return {
        ok: false,
        residual: true,
        error: otaState.error,
        pretend_update: false,
        packaged: false,
      };
    }
    try {
      // Self-hosted override: explicit generic feed. Otherwise rely on the baked
      // github provider (GitHub Releases) — no env needed.
      if (feed) autoUpdater.setFeedURL({ provider: "generic", url: feed });
      autoUpdater.autoDownload = false;
      otaState.update_downloaded = false;
      otaState.last_check = new Date().toISOString();
      const result = await autoUpdater.checkForUpdates();
      const info = result && result.updateInfo ? result.updateInfo : null;
      otaState.last_result = info
        ? { version: info.version, path: info.path || null }
        : null;
      otaState.update_available = Boolean(info);
      otaState.error = null;
      persistOtaState();
      return {
        ok: true,
        residual: false,
        update_available: otaState.update_available,
        info: otaState.last_result,
        pretend_update: false,
      };
    } catch (err) {
      otaState.error = String(err && err.message ? err.message : err);
      persistOtaState();
      return {
        ok: false,
        residual: true,
        error: otaState.error,
        pretend_update: false,
      };
    }
  });

  /** GP-73: download + restart-to-update — only ever real (electron-updater). */
  ipcMain.handle("bitbot:ota:download", async () => {
    if (!autoUpdater || !app.isPackaged || !otaState.update_available) {
      return { ok: false, residual: true, error: "no update to download", pretend_update: false };
    }
    try {
      await autoUpdater.downloadUpdate();
      return { ok: true, residual: false, downloading: true };
    } catch (err) {
      return { ok: false, residual: true, error: String(err && err.message ? err.message : err) };
    }
  });
  ipcMain.handle("bitbot:ota:restart", async () => {
    if (!autoUpdater || !otaState.update_downloaded) {
      return { ok: false, residual: true, error: "update not downloaded", pretend_update: false };
    }
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
    return { ok: true, residual: false, restarting: true };
  });

  /** GP-77: install/update state for the Updates tab (read-only shared-Host kind). */
  ipcMain.handle("bitbot:app:updateStatus", async () => {
    try {
      const results = await ffi.executeHostEffects(
        [{ kind: "update_status", command: "install" }],
        { sessionId: "updates-tab" },
      );
      const hit = (results || []).find((r) => r && r.kind === "update_status");
      let payload = {};
      try {
        payload = JSON.parse((hit && hit.stdout) || "{}");
      } catch {
        payload = {};
      }
      return { ok: Boolean(hit && hit.ok), payload, pretend_state: false };
    } catch (err) {
      return {
        ok: false,
        payload: {},
        error: String(err && err.message ? err.message : err),
        pretend_state: false,
      };
    }
  });
}

module.exports = { register, persistAppInstallState, checkForUpdates };
