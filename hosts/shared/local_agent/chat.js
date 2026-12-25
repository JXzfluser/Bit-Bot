"use strict";

/**
 * 外援 Bot 单聊回合：把 DM 会话里的用户话交给本机 CLI Agent，返回桌面 turn 契约。
 *
 * 背景：外援 Bot 最初只会接群里的 responder 回合；用户新建外援 Bot 后自动打开的
 * 是它的私聊会话，直接发消息仍会走内置 BitBot 内核（模型、工具、身份全不对）。
 * 这里把私聊入口接到与群共享的 executeLocalAgent 上：同一份引擎适配、模型桥、
 * 权限映射与清理，只差 prompt 是「个人身份 + 最近对话 + 当前任务」。
 */

const localAgentBot = require("../local_agent_bot");
const { turnEvidenceFromResult } = require("../turn_evidence");
const { executeLocalAgent } = require("./direct_run");
const { buildRunView } = require("./run_view");
const { fillDiffs } = require("./diff");

const MAX_HISTORY = 8;
const MAX_HISTORY_CHARS = 2000;

function findLocalBot(surface, botId) {
  const id = String(botId || "").trim();
  if (!id || !surface || typeof surface.loadBots !== "function") return null;
  let rows = [];
  try {
    rows = (surface.loadBots().bots) || [];
  } catch (_) {
    rows = [];
  }
  const bot = rows.find((b) => b && String(b.id || "") === id) || null;
  return bot && localAgentBot.isLocalAgentBot(bot) ? bot : null;
}

function isLocalAgent(surface, botId) {
  return Boolean(findLocalBot(surface, botId));
}

function buildDmPrompt(bot, history, text) {
  const parts = [];
  const profile = [];
  if (bot && bot.name) profile.push("名字：" + String(bot.name));
  if (bot && bot.job) profile.push("职责：" + String(bot.job));
  if (bot && bot.description) profile.push("简介：" + String(bot.description));
  if (bot && bot.prompt) profile.push("补充指令：" + String(bot.prompt));
  if (profile.length) parts.push("【你的身份】\n" + profile.join("\n"));
  const recent = (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && String(m.text || "").trim())
    .slice(-MAX_HISTORY)
    .map((m) => (m.role === "assistant" ? "[你] " : "[用户] ") + String(m.text).trim().slice(0, MAX_HISTORY_CHARS));
  if (recent.length) parts.push("【最近对话】\n" + recent.join("\n"));
  parts.push("【当前任务】\n" + String(text || ""));
  parts.push("【回复要求】\n直接完成任务，不要反问确认；用简洁中文说明结果、改动了哪些文件，以及还需要用户确认的事项。");
  return parts.join("\n\n");
}

function failure(input) {
  const raw = String((input && input.error) || "local_agent_failed");
  const hint = String((input && input.error_hint) || "");
  const classified = String((input && input.error_code) || "");
  const code = classified || (/cancel/i.test(raw) ? "cancelled" : "llm_chat_failed");
  const cancelled = code === "cancelled";
  const text = cancelled
    ? "这一轮已取消。"
    : (hint || "外援这一轮没跑完，你的话我留着；点下面「重试」可以再跑一次。");
  const message = {
    role: "assistant",
    text,
    error_code: code,
    technical_detail: "local_agent: " + raw + (hint && hint !== text ? "\n" + hint : ""),
    retryable: !cancelled,
  };
  if (!cancelled) message.host_notice = true;
  return {
    ok: false,
    error: raw,
    error_code: code,
    cancelled,
    messages: [message],
    host_results: [],
    progress: [],
  };
}

/**
 * @param {object} input
 * @param {object} input.surface
 * @param {string} input.botId
 * @param {string} input.sessionId
 * @param {string} input.text
 * @param {Array}  [input.history]
 * @param {string} [input.dataRoot]
 * @param {number} [input.timeoutMs]
 * @param {Promise} [input.cancelPromise]
 * @param {Function} [input.onStart]
 * @returns {Promise<object>} turn result matching `bitbot:turn` contract
 */
async function runDmTurn(input) {
  const i = input || {};
  const bot = findLocalBot(i.surface, i.botId);
  if (!bot) return failure({ error: "bot_not_found", error_hint: "没有找到这个外援 Bot。" });
  const spec = localAgentBot.botSpec(bot);
  /* 临时提权（第 332 轮）：用户点了「允许并重试」时，这一轮用更高一档权限跑，
     不改 Bot 自己的配置 —— 一次授权只对这一次生效，刷新/下一轮仍是原档。 */
  const override = String(i.permissionOverride || "").trim();
  if (override && ["plan", "workspace", "ask"].includes(override)) spec.permission = override;
  if (typeof i.onStart === "function") {
    try { i.onStart({ engine: spec.engine, bot_id: bot.id }); } catch (_) { /* 展示失败不拦回合 */ }
  }
  let execution;
  try {
    execution = await executeLocalAgent({
      record: bot,
      spec,
      prompt: buildDmPrompt(bot, i.history, i.text),
      cwd: spec.cwd,
      timeoutMs: i.timeoutMs,
      dataRoot: i.dataRoot,
      env: process.env,
      cancelPromise: i.cancelPromise,
      extraCtx: {
        botId: bot.id,
        sessionId: String(i.sessionId || ""),
        /* 第 339 轮：调用方传入的实时步骤接收器（main.js 用 stepSink 接到广播）。 */
        ...(typeof i.onEvent === "function" ? { onEvent: i.onEvent } : {}),
        /* 第 341 轮：「每步都问」档把每个要授权的工具调用交给宿主的审批通道。 */
        ...(typeof i.askPermission === "function" ? { askPermission: i.askPermission } : {}),
      },
    });
  } catch (err) {
    execution = {
      ok: false,
      error: "local_agent_failed",
      error_hint: String((err && err.message) || err || "外援执行失败"),
      text: "",
      artifacts: [],
    };
  }
  if (!execution || !execution.ok) {
    const raw = String((execution && execution.error) || "local_agent_failed");
    const errorCode = /timeout/i.test(raw)
      ? "room_turn_timeout"
      : /cancel/i.test(raw)
        ? "cancelled"
        : "llm_chat_failed";
    /* 被停止 / 失败的这一轮也要把它做过的事显示出来（第 337 轮）：
       部分工作过程 + 已经改过的文件，都按正常那轮的同一套归一，体积一样封顶。 */
    let partialRun = null;
    try {
      const partialCwd = String((execution && execution.cwd) || spec.cwd || "");
      const partialFiles = Array.isArray(execution && execution.changedFiles) ? execution.changedFiles : [];
      partialRun = buildRunView({
        engine: spec.engine,
        cwd: partialCwd,
        worklog: (execution && execution.worklog) || [],
        changedFiles: partialCwd ? await fillDiffs(partialCwd, partialFiles) : partialFiles,
      });
    } catch (_) {
      partialRun = null;
    }
    const failed = failure({
      error: raw,
      error_hint: execution && execution.error_hint,
      error_code: errorCode,
    });
    if (partialRun && failed.messages && failed.messages[0]) failed.messages[0].local_agent_run = partialRun;
    return failed;
  }
  const hostResults = (execution.artifacts || []).map((a) => ({
    kind: "local_agent_file_change",
    ok: true,
    stdout: JSON.stringify({ path: a.path, change: a.change || "edit" }),
  }));
  const evidence = turnEvidenceFromResult({ host_results: hostResults });
  const runView = buildRunView({
    engine: spec.engine,
    cwd: execution.cwd || spec.cwd || "",
    worklog: execution.worklog || [],
    changedFiles: await fillDiffs(execution.cwd || spec.cwd, execution.changedFiles || []),
  });
  const message = { role: "assistant", text: execution.text };
  if (evidence && evidence.items && evidence.items.length) message.evidence = evidence;
  if (runView) message.local_agent_run = runView;
  /* 被权限挡住的那些操作（第 332 轮）：引擎不会停下来问，只在结果里报回来。
     这里如实带给对话行，由 UI 决定要不要一键提权重试 —— 不伪造「已批准」。 */
  const denials = Array.isArray(execution.permissionRequests) ? execution.permissionRequests : [];
  if (denials.length) {
    message.local_agent_permission = {
      engine: spec.engine,
      scope: String(spec.permission || ""),
      items: denials.slice(0, 6).map((r) => ({
        tool: String((r && r.tool) || "tool").slice(0, 40),
        command: String((r && r.command) || "").slice(0, 240),
      })),
    };
  }
  return {
    ok: true,
    error: "",
    messages: [message],
    host_results: hostResults,
    progress: [],
    local_agent: {
      engine: spec.engine,
      engine_session_id: execution.engineSessionId || "",
      changed_files: (execution.changedFiles || []).map((f) => ({
        path: String((f && f.path) || ""),
        kind: String((f && f.kind) || "edit"),
      })),
      usage: execution.usage || {},
      worklog: Array.isArray(execution.worklog) ? execution.worklog.slice(0, 24) : [],
      worklog_count: Array.isArray(execution.worklog) ? execution.worklog.length : 0,
    },
  };
}

module.exports = {
  MAX_HISTORY,
  MAX_HISTORY_CHARS,
  findLocalBot,
  isLocalAgent,
  buildDmPrompt,
  runDmTurn,
  /* 第 339 轮：Host 只在这里取一次「步骤 → 广播」的接收器，
     main.js 不必为此新增一行 require（AH-05 基线）。 */
  stepSink: require("./live_step").sink,
};