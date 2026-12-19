"use strict";

/**
 * ipc/local_agents.js — 本地 Coding Agent 只读探测 IPC 域（第 224 轮，Phase 0）。
 *
 * 由 ipc/index.js 的 registerAll(ctx) 自动装配；只依赖 ctx 传进来的东西，
 * 不 require main.js，也不碰 main.js 的局部状态。
 *
 * 边界（设计文档 §10）：本域只有只读探测通道 `bitbot:localAgents:probe`；
 * 不执行任务、不读凭据、不联网。执行 / 审批 / 模型注入留到 Phase 1。
 */

const localAgentsProbe = require("../../shared/local_agents_probe");
const os = require("os");

function register(ctx) {
  const ipcMain = ctx.ipcMain;

  ipcMain.handle("bitbot:localAgents:probe", async () => {
    try {
      const agents = localAgentsProbe.probeAll({
        home: os.homedir(),
        env: process.env,
        platform: process.platform,
      });
      return { ok: true, agents };
    } catch (err) {
      return {
        ok: false,
        error: String(err && err.message ? err.message : err),
        agents: [],
      };
    }
  });
}

module.exports = { register };
