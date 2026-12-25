"use strict";

/**
 * ipc/device_roster.js — 本地设备名册清理 IPC 域（第 248 轮）。
 * 由 ipc/index.js 的 registerAll(ctx) 自动装配；只注册「移除已吊销设备记录」。
 * 与 main.js 的 bitbot:devices:list / revoke 共用 DATA_ROOT/host/devices.json。
 */

const roster = require("../../shared/device_roster");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path || require("path");
  const devicesPath = path.join(ctx.dataRoot, "host", "devices.json");

  ipcMain.handle("bitbot:devices:remove", async (_e, deviceId) => {
    try {
      const r = roster.removeFromRoster(devicesPath, deviceId);
      if (r && r.ok) {
        const cnInbound = typeof ctx.getCnInbound === "function" ? ctx.getCnInbound() : null;
        if (cnInbound && typeof cnInbound.refreshDeviceStore === "function") {
          try { cnInbound.refreshDeviceStore(); } catch (_) { /* TTL 兜底 */ }
        }
      }
      return r;
    } catch (e) {
      return { ok: false, error: "devices_remove_failed", detail: String((e && e.message) || e) };
    }
  });
}

module.exports = { register };
