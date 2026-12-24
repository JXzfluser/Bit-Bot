"use strict";

/**
 * 外援 Bot 的直接执行核心：给一个 local_agent 记录 + 任务正文，跑一次本机 CLI Agent，
 * 返回统一结果。房间应答（room_runtime）与单聊（chat.js）共用这一份——
 * 否则两条入口会各自准备临时配置、各自清理网关 key，慢慢出现「群里能跑、私聊不能」。
 */

const path = require("path");
const localAgentBot = require("../local_agent_bot");
const localAgentRunner = require("./runner");
const localAgentAdapters = require("./adapters");
const localAgentModelBridge = require("./model_bridge");

function unsupportedHint(engine) {
  return `当前还不会驱动 ${engine || "这个引擎"}，先用 Claude Code、Codex、Pi 或 OpenCode 外援。`;
}

/**
 * @param {object} input
 * @param {object} input.record         bots.json 里的 local_agent 记录
 * @param {object} [input.spec]         botSpec(record)；不传会现算
 * @param {string} input.prompt         已拼好的完整任务正文
 * @param {string} [input.cwd]          工作目录（缺省用 spec.cwd / BITBOT_PROJECT_ROOT）
 * @param {number} [input.timeoutMs]
 * @param {string} [input.dataRoot]
 * @param {object} [input.env]
 * @param {Promise} [input.cancelPromise]
 * @param {object} [input.extraCtx]     追加给 adapter ctx 的字段（roomId/sessionId 等）
 * @returns {Promise<object>} {ok,text,artifacts,error,error_hint,...}
 */
async function executeLocalAgent(input) {
  const i = input || {};
  const bot = i.record;
  const spec = i.spec || localAgentBot.botSpec(bot);
  const adapter = localAgentAdapters.adapterFor(spec.engine);
  if (!adapter) {
    return {
      ok: false,
      error: "local_agent_engine_unsupported",
      error_hint: unsupportedHint(spec.engine),
      text: "",
      artifacts: [],
    };
  }
  const cwd = String(
    i.cwd || spec.cwd || process.env.BITBOT_PROJECT_ROOT || process.cwd(),
  ).trim();
  const timeoutMs = Number(
    i.timeoutMs || process.env.BITBOT_LOCAL_AGENT_TIMEOUT_MS || 300000,
  );
  const env = i.env || process.env;
  let bridge = null;
  try {
    bridge = await localAgentModelBridge.prepare({
      engine: spec.engine,
      spec,
      dataRoot: i.dataRoot || process.env.BITBOT_DATA_ROOT,
      env,
    });
  } catch (err) {
    bridge = {
      ok: false,
      error: "model_bridge_failed",
      message: String((err && err.message) || err || "准备项目模型环境失败"),
    };
  }
  if (!bridge || bridge.ok !== true) {
    return {
      ok: false,
      error: String((bridge && bridge.error) || "model_bridge_failed"),
      error_hint: String((bridge && bridge.message) || "准备项目模型环境失败"),
      text: "",
      artifacts: [],
    };
  }
  let out;
  try {
    out = await localAgentRunner.runLocalAgent({
      record: bot,
      spec,
      prompt: i.prompt,
      adapter,
      timeoutMs,
      ctx: Object.assign(
        {
          cwd,
          repoRoot: cwd,
          home: process.env.HOME,
          env: bridge.active ? bridge.env : env,
          modelBridge: bridge,
          cancelPromise: i.cancelPromise,
        },
        i.extraCtx || {},
      ),
    });
  } catch (err) {
    out = {
      ok: false,
      finalText: "",
      changedFiles: [],
      error: {
        code: "local_agent_failed",
        message: String((err && err.message) || err || "未知错误"),
      },
    };
  } finally {
    try {
      if (bridge && typeof bridge.cleanup === "function") bridge.cleanup();
    } catch (_) { /* 清理失败不影响本轮结果 */ }
  }
  if (!out || !out.ok) {
    /* 失败 / 被停止时也把这轮已经做过的事带回去（第 337 轮）。
       以前这里只回一个错误码，用户按下停止之后连「它刚改了哪个文件」都看不到，
       等于把证据一起丢了。cwd 也带上：面板要靠它算路径与撤销。 */
    return {
      ok: false,
      error: String((out && out.error && out.error.code) || "local_agent_failed"),
      error_hint: String((out && out.error && out.error.message) || ""),
      text: String((out && out.finalText) || ""),
      artifacts: [],
      cwd,
      cancelled: Boolean(out && out.error && out.error.code === "cancelled"),
      worklog: Array.isArray(out && out.worklog) ? out.worklog : [],
      changedFiles: Array.isArray(out && out.changedFiles) ? out.changedFiles : [],
      permissionRequests: Array.isArray(out && out.permissionRequests) ? out.permissionRequests : [],
    };
  }
  const artifacts = (out.changedFiles || []).map((f) => {
    const p = path.isAbsolute(f.path) ? f.path : path.resolve(cwd, f.path);
    return {
      name: path.basename(p),
      path: p,
      kind: "file_change",
      change: String((f && f.kind) || "edit"),
    };
  });
  const text =
    String(out.finalText || "") ||
    (artifacts.length
      ? `已完成，改动了 ${artifacts.length} 个文件。`
      : "已完成，但没有返回正文。");
  return {
    ok: true,
    text,
    artifacts,
    cwd,
    usage: out.usage || {},
    engineSessionId: String(out.engineSessionId || ""),
    worklog: Array.isArray(out.worklog) ? out.worklog : [],
    changedFiles: Array.isArray(out.changedFiles) ? out.changedFiles : [],
    exitCode: out.exitCode,
    permissionRequests: Array.isArray(out.permissionRequests) ? out.permissionRequests : [],
  };
}

module.exports = { executeLocalAgent, unsupportedHint };