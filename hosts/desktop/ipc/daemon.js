"use strict";

/**
 * ipc/daemon.js — 定时任务守护进程状态 / 手动拉起 IPC 域。
 *
 * 第 155 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */
const fs = require("fs");
const path = require("path");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const readDaemonStatus = ctx.readDaemonStatus;
  const routineDaemonAlive = ctx.routineDaemonAlive;
  const ensureRoutineDaemon = ctx.ensureRoutineDaemon;
  const syncWakeSource = ctx.syncWakeSource;

ipcMain.handle("bitbot:daemon:status", async () => {
  const st = readDaemonStatus();
  const child = ctx.getDaemonChild();
  return {
    ...st,
    child_pid: child && !child.killed ? child.pid : null,
    /* 第 137 轮（G-07）：界面黄条只认这两个实时值，不拿 daemon-status.json 里
       可能过期的 daemon:true 唬人；GP-170 桌面兜底扫描也开着时任务照样按时跑，
       黄条只在「守护没起 + 桌面兜底也停了」才报。 */
    alive: routineDaemonAlive(),
    desktop_sweep: Boolean(ctx.hasDesktopSweep()),
  };
});

ipcMain.handle("bitbot:daemon:ensure", async () => {
  const res = ensureRoutineDaemon({ manual: true });
  // 手动拉起 daemon 之后重新分工：daemon 在跑就不再让主进程定时器抢。
  syncWakeSource();
  return res;
});
}

module.exports = { register };
