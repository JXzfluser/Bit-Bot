"use strict";

/**
 * ipc/agents.js — Agent 数据视图 IPC 域：任务 / 活动账本 / AgentState / 工位 / 交付物图 / 提示词版本 / 预算 / 记忆 / DAG / 助理包。
 *
 * 第 156 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */

const agentActivity = require("../../shared/agent_activity");
const agentState = require("../../shared/agent_state");
const agentWorkspace = require("../../shared/agent_workspace");
const artifactGraph = require("../../shared/artifact_graph");
const promptRegistry = require("../../shared/prompt_registry");
const llmBudget = require("../../shared/llm_budget");
const agentMemory = require("../../shared/agent_memory");
const taskDag = require("../../shared/task_dag");
const assistantPack = require("../../shared/assistant_pack");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const surface = ctx.surface;
  const DATA_ROOT = ctx.dataRoot;
  const runRoomResponderTurn = ctx.runRoomResponderTurn;

/* B-8 批 3:刹停一个正在跑的任务。
   语义要点:
     · **精准命中一个任务**(task_sig),不是把机器上的群回合全停;
     · 没有在跑的 ⇒ 如实回 "no_running_task",不假装停掉了什么;
     · 停掉了 ⇒ 落一行 task_state 转录(可审计:谁在什么时候被谁停了)。 */
/* B-8 批 3 续:插话(steer)—— 落共享板,**下一棒**看得见。
   诚实:正在跑的那一轮已经拿到 prompt,看不见这句插话。 */
/* B-8 批 3 续二:换人(reassign)—— 把某个成员换成另一个 bot,**下一棒**生效。 */
/* B-8 批 4:Task 实体 —— 跨会话记住「哪些任务还在、暂停了没」。
   与转录分开存:转录只留最后 200 条,长任务会被滚出视野。 */
ipcMain.handle("bitbot:tasks:list", async () => {
  try {
    return { ok: true, tasks: surface.listTasks() };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), tasks: [] };
  }
});

ipcMain.handle("bitbot:rooms:task:reassign", async (_e, payload) => {
  const p = payload || {};
  return surface.reassignRoomTask(p.task_sig, p.room_id, p.from_bot, p.to_bot);
});

ipcMain.handle("bitbot:rooms:task:steer", async (_e, payload) => {
  const p = payload || {};
  const out = surface.steerRoomTask(p.task_sig, p.room_id, p.text);
  return out;
});

/* Action Graph v0：只读账本。UI/排障/后续成本视图都从这里取，不各自再扫文件。 */
ipcMain.handle("bitbot:activity:list", async (_e, payload) => {
  const p = payload || {};
  try {
    const actions = agentActivity.readActions(DATA_ROOT, {
      room_id: p.room_id || p.roomId || "",
      task_sig: p.task_sig || p.taskSig || "",
      bot_id: p.bot_id || p.botId || "",
      kind: p.kind || "",
      since: p.since || "",
      limit: p.limit || 200,
    });
    return { ok: true, mode: "agent_activity_v0", actions, summary: agentActivity.summarizeActions(actions) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* AgentState v0：Bot 当前态（身份快照/状态/收件箱/工位绑定）。只读视图。 */
ipcMain.handle("bitbot:agents:state", async (_e, payload) => {
  const p = payload || {};
  try {
    if (p.bot_id || p.botId) {
      return { ok: true, mode: "agent_state_v1", state: agentState.loadState(DATA_ROOT, p.bot_id || p.botId) };
    }
    const states = agentState.listStates(DATA_ROOT);
    return { ok: true, mode: "agent_state_v1", states, summary: agentState.summarizeStates(states) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* AgentWorkspace v0：Bot 工位。只读列表/读文件；建工位是显式写操作。 */
ipcMain.handle("bitbot:agents:workspace", async (_e, payload) => {
  const p = payload || {};
  const botId = String(p.bot_id || p.botId || "").trim();
  if (!botId) return { ok: false, error: "bot_id_required" };
  try {
    if (p.rel || p.path) {
      return { ok: true, mode: "agent_workspace_v0", result: agentWorkspace.readFile(DATA_ROOT, botId, p.workspace_id || p.workspaceId, p.rel || p.path) };
    }
    if (p.files === true) {
      return { ok: true, mode: "agent_workspace_v0", result: agentWorkspace.listFiles(DATA_ROOT, botId, p.workspace_id || p.workspaceId) };
    }
    return { ok: true, mode: "agent_workspace_v0", workspaces: agentWorkspace.listWorkspaces(DATA_ROOT, botId) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:agents:workspace:ensure", async (_e, payload) => {
  const p = payload || {};
  const botId = String(p.bot_id || p.botId || "").trim();
  if (!botId) return { ok: false, error: "bot_id_required" };
  try {
    const out = agentWorkspace.ensureWorkspace(DATA_ROOT, botId, p);
    return Object.assign({ mode: "agent_workspace_v0" }, out);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Artifact Graph v0：交付物、版本、评审门。列表/详情只读；写操作显式 op。 */
ipcMain.handle("bitbot:artifacts", async (_e, payload) => {
  const p = payload || {};
  const roomId = String(p.room_id || p.roomId || "").trim();
  if (!roomId) return { ok: false, error: "room_id_required" };
  try {
    const op = String(p.op || "list");
    if (op === "get") {
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!artifactId) return { ok: false, error: "artifact_id_required" };
      const artifact = artifactGraph.getArtifact(DATA_ROOT, roomId, artifactId);
      return artifact ? { ok: true, mode: "artifact_graph_v0", artifact } : { ok: false, error: "artifact_not_found" };
    }
    if (op === "create") return Object.assign({ mode: "artifact_graph_v0" }, artifactGraph.createArtifact(DATA_ROOT, roomId, p));
    if (op === "version") {
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!artifactId) return { ok: false, error: "artifact_id_required" };
      return Object.assign({ mode: "artifact_graph_v0" }, artifactGraph.addVersion(DATA_ROOT, roomId, artifactId, p));
    }
    if (op === "review") {
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!artifactId) return { ok: false, error: "artifact_id_required" };
      return Object.assign({ mode: "artifact_graph_v0" }, artifactGraph.reviewArtifact(DATA_ROOT, roomId, artifactId, p.review || p));
    }
    if (op === "rollback") {
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!artifactId) return { ok: false, error: "artifact_id_required" };
      return Object.assign({ mode: "artifact_graph_v0" }, artifactGraph.rollbackArtifact(DATA_ROOT, roomId, artifactId, p.version || p.target_version, p));
    }
    const artifacts = artifactGraph.listArtifacts(DATA_ROOT, roomId);
    return { ok: true, mode: "artifact_graph_v0", artifacts, summary: artifactGraph.summarizeArtifacts(artifacts) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Review Gate v0：reviewer Bot 真读 artifact 当前版本，产出结构化评审。 */
ipcMain.handle("bitbot:artifacts:reviewByBot", async (_e, payload) => {
  try {
    return await surface.reviewArtifactByBot(payload || {}, { runResponderTurn: runRoomResponderTurn });
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Prompt Registry v0：版本 / 评估 / 晋升 / 回滚。 */
ipcMain.handle("bitbot:prompts", async (_e, payload) => {
  try {
    const p = payload || {};
    const op = String(p.op || "list");
    if (op === "list") return promptRegistry.listVersions(DATA_ROOT, p.name);
    if (op === "active") return promptRegistry.getActive(DATA_ROOT, p.name);
    if (op === "put") return promptRegistry.putVersion(DATA_ROOT, p.name, p);
    if (op === "eval") return promptRegistry.recordEval(DATA_ROOT, p.name, p.version_id, p.result || p);
    if (op === "promote") return promptRegistry.promote(DATA_ROOT, p.name, p.version_id, { rollback: p.rollback === true });
    if (op === "rollback") return promptRegistry.promote(DATA_ROOT, p.name, p.version_id, { rollback: true });
    return { ok: false, error: "unknown_prompt_op", op };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* LLM 预算快照：账本只读，未知价格不编 USD。 */
ipcMain.handle("bitbot:llm:budget", async () => {
  try {
    return llmBudget.snapshot(DATA_ROOT);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Agent Memory v0：分层记忆 + 来源/置信度 + 遗忘审计。 */
ipcMain.handle("bitbot:agents:memory", async (_e, payload) => {
  try {
    const p = payload || {};
    const op = String(p.op || "list");
    const botId = String(p.bot_id || p.botId || "");
    if (op === "list") return agentMemory.listMemory(DATA_ROOT, botId, p);
    if (op === "summary") return agentMemory.summarizeMemory(DATA_ROOT, botId);
    if (op === "add") return agentMemory.addMemory(DATA_ROOT, botId, p);
    if (op === "forget") return agentMemory.forgetMemory(DATA_ROOT, botId, p.memory_id || p.id);
    if (op === "clear") return agentMemory.clearLayer(DATA_ROOT, botId, p.layer);
    return { ok: false, error: "unknown_memory_op", op };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Task DAG v0：群任务的依赖图与房间事件总线。 */
ipcMain.handle("bitbot:dags", async (_e, payload) => {
  try {
    const p = payload || {};
    const op = String(p.op || "list");
    const roomId = String(p.room_id || p.roomId || "");
    if (op === "list") return taskDag.listDags(DATA_ROOT, roomId);
    if (op === "get") return taskDag.getDag(DATA_ROOT, roomId, p.dag_id);
    if (op === "create") return taskDag.createDag(DATA_ROOT, roomId, p);
    if (op === "start") return taskDag.startNode(DATA_ROOT, roomId, p.dag_id, p.node_id);
    if (op === "complete") return taskDag.completeNode(DATA_ROOT, roomId, p.dag_id, p.node_id, p);
    if (op === "retry") return taskDag.retryNode(DATA_ROOT, roomId, p.dag_id, p.node_id);
    if (op === "events") return taskDag.readEvents(DATA_ROOT, roomId, p);
    return { ok: false, error: "unknown_dag_op", op };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* 助理包 v1（第 126 轮）：内置 + 已装包的合并视图，权限带白话标签。 */
ipcMain.handle("bitbot:assistant:packs", async () => {
  try {
    return assistantPack.listPacks(DATA_ROOT);
  } catch (err) {
    return { ok: false, packs: [], error: String((err && err.message) || err) };
  }
});
}

module.exports = { register };
