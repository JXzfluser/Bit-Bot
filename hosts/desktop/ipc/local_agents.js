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

const path = require("path");

const localAgentsProbe = require("../../shared/local_agents_probe");
const localAgentRevert = require("../../shared/local_agent/revert");
const localAgentBotStore = require("../../shared/local_agent/bot_store");
const os = require("os");

function register(ctx) {
  const ipcMain = ctx.ipcMain;

  /* 第 333 轮：撤销外援某一轮改动里的一个文件（看完能退）。
     只管单文件回退到 git HEAD：先备份当前内容，只能动该轮工作目录里的文件。
     备份落在 data 根下 agent-reverts/<时间戳>/，撤错了还能拿回那一版。 */
  ipcMain.handle("bitbot:localAgents:revertFile", async (_e, payload) => {
    const p = payload && typeof payload === "object" ? payload : {};
    try {
      return localAgentRevert.revertFile({
        cwd: p.cwd,
        path: p.path,
        kind: p.kind,
        backupRoot: path.join(String(ctx.dataRoot || ""), "agent-reverts"),
      });
    } catch (err) {
      return { ok: false, error: "revert_failed", message: String((err && err.message) || err) };
    }
  });

  /* 第 335 轮：群里被挡住之后就地提档。只改这一个成员的 permission，
     别的规格一个都不碰；档位是否合法、Bot 存不存在都由 bot_store 验。 */
  ipcMain.handle("bitbot:localAgents:setPermission", async (_e, payload) => {
    const p = payload && typeof payload === "object" ? payload : {};
    try {
      const res = localAgentBotStore.updateLocalAgentPermission({
        dataRoot: ctx.dataRoot,
        botId: p.botId,
        permission: p.permission,
      });
      if (res.ok && ctx.surface && typeof ctx.broadcastSurface === "function") {
        try { ctx.broadcastSurface("bots", ctx.surface.listViews()); } catch (_) { /* 广播失败不改结论 */ }
      }
      return res;
    } catch (err) {
      return { ok: false, error: "set_permission_failed", message: "修改档位失败" };
    }
  });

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

  // Phase 1 切片 C：创建外援 Bot（kind=local_agent），写入 bots.json 后广播 bots 表面。
  // 只保存规格，不在这里执行任务；真正的回合由房间运行时在群消息触发时跑。
  ipcMain.handle("bitbot:localAgents:createBot", async (_e, payload) => {
    try {
      const p = payload && typeof payload === "object" ? payload : {};
      const res = localAgentBotStore.createLocalAgentBot({
        dataRoot: ctx.dataRoot,
        name: p.name,
        job: p.job,
        description: p.description,
        prompt: p.prompt,
        engine: p.engine,
        cwd: p.cwd,
        permission: p.permission,
        modelSource: p.modelSource,
        model: p.model,
      });
      if (res.ok && ctx.surface && typeof ctx.broadcastSurface === "function") {
        try { ctx.broadcastSurface("bots", ctx.surface.listViews()); } catch (_) {}
      }
      return res;
    } catch (err) {
      return { ok: false, error: "create_failed", message: "创建外援 Bot 失败" };
    }
  });
}

module.exports = { register };
