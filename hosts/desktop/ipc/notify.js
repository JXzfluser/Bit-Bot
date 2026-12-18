"use strict";

/**
 * ipc/notify.js — 回合系统通知（notify:turn）+ 桌面角标（badge:set）IPC 域。
 *
 * 第 155 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */
const fs = require("fs");
const path = require("path");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const app = ctx.app;
  const surface = ctx.surface;
  const broadcast = ctx.broadcast;
  const Notification = ctx.Notification;

ipcMain.handle("bitbot:notify:turn", async (_e, payload) => {
  try {
    const p = payload || {};
    const botId = String(p.bot_id || "agent-bit");
    const wrap = surface.getSettings();
    const st = (wrap && wrap.settings) || wrap || {};
    const notifyOn = !st.notify ? true : st.notify[botId] !== false;
    const win = ctx.getMainWindow();
    const focused = Boolean(win && !win.isDestroyed() && win.isFocused() && win.isVisible());
    // GP-80: focus-suppression + per-bot toggle (never notify when window is frontmost).
    if (!notifyOn || focused || !Notification.isSupported()) {
      return { ok: true, shown: false, reason: !notifyOn ? "bot_notify_off" : focused ? "window_focused" : "unsupported" };
    }
    const n = new Notification({ title: String(p.title || "Bit Bot"), body: String(p.body || "").slice(0, 200) });
    n.on("click", () => {
      if (win && !win.isDestroyed()) {
        win.show();
        win.focus();
      }
      broadcast("bitbot:focus-session", { session_id: p.session_id || null, bot_id: botId });
    });
    n.show();
    return { ok: true, shown: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), shown: false };
  }
});

ipcMain.handle("bitbot:badge:set", async (_e, n) => {
  try {
    const count = Number(n) || 0;
    const supported = app.setBadgeCount ? app.setBadgeCount(count) : false;
    return { ok: true, count, set: Boolean(supported), platform: process.platform };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});
}

module.exports = { register };
