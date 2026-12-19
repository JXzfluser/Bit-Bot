"use strict";

/**
 * ipc/cn.js — 国内渠道（钉钉/飞书/企微）状态 IPC 域。
 *
 * 第 158 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 * 依赖 ctx：ipcMain、getCnInbound()（入站服务实例由 main.js 的 ensureCnInbound 持有，可空）。
 */

const { buildCnChannels } = require("../../shared/cn_channels");

function register(ctx) {
  const ipcMain = ctx.ipcMain;

  /** Honest CN channel live-gate status (钉钉/飞书/企微). Never pretends live. */
  ipcMain.handle("bitbot:cn:status", async () => {
    const channels = buildCnChannels(process.env);
    const anyLive = channels.some((c) => c.live_ready);
    const cnInbound = ctx.getCnInbound();
    return {
      ok: true,
      desktop_first: true,
      // 安卓版已经存在（hosts/android/BitBotHost），「移动暂缓」不再是事实。
      mobile_deferred: false,
      mobile_ready: true,
      channels,
      any_live_ready: anyLive,
      inbound: cnInbound ? cnInbound.status() : { listening: false, residual: "not_started" },
      pretend_live: false,
      hint: anyLive
        ? "至少一条国内渠道 live 门控已开"
        : "国内渠道均为 draft — Settings→凭证 勾选 POST=1 并填写 webhook/token（开放配置，不写死）",
    };
  });

  ipcMain.handle("bitbot:cn:inbound:status", async () => {
    const cnInbound = ctx.getCnInbound();
    return cnInbound
      ? cnInbound.status()
      : { ok: false, listening: false, residual: "not_started" };
  });
}

module.exports = { register };
