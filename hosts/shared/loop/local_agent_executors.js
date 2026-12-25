"use strict";

/**
 * 外援 Bot 执行者（第 347 轮）—— 让 LOOP 的 agent 节点直接指定「用哪个本机外援跑」（claude / codex / pi / opencode）。
 *
 * 以前 role 只能对应群里的一位成员或内置角色；这里把本机 CLI Agent 当**执行器**挂进 LOOP：
 * 节点声明 engine / permission / modelSource / model / cwd（与 bots.json 的外援 Bot 同一套白名单规格，
 * 由 local_agent_bot 归一与校验），执行仍走 direct_run.executeLocalAgent（与群聊 / 单聊同一条链路：
 * 模型桥接、权限档、工作过程、diff、撤销都不另起一套）。
 *
 * 边界：
 *   - 本模块不 spawn 自己：真正跑 CLI 的是 executeLocalAgent；门禁里用注入的 runLocalAgent 替身（不联网、不花钱）；
 *   - 没装引擎 / 没配模型时，executeLocalAgent 会如实回错误码，这里原样带上去（含人话 hint），不假装成功；
 *   - 默认权限档沿用 local_agent_bot 的 workspace（可改本仓）；要只读就显式写 permission:"plan"。
 */

const localAgentBot = require("../local_agent_bot");
const { executeLocalAgent } = require("../local_agent/direct_run");

/** 节点 → 外援 Bot 规格（落进 local_agent_bot 白名单；缺省值同 bots.json 外援 Bot）。 */
function specFromNode(node) {
  const n = node || {};
  return localAgentBot.normalizeSpec({
    kind: localAgentBot.KIND_LOCAL_AGENT,
    engine: n.engine,
    permission: n.permission,
    modelSource: n.modelSource,
    model: n.model,
    cwd: n.cwd,
  });
}

/** 这个节点是不是「外援 Bot 执行」的 agent 节点。 */
function isExternalBotNode(node) {
  return Boolean(node && node.type === "agent" && typeof node.engine === "string" && node.engine.trim());
}

/** 定义里有没有外援节点（决定要不要给这次 run 挂 localAgent 执行者）。 */
function definitionHasExternalBot(def) {
  return Boolean(def && Array.isArray(def.nodes) && def.nodes.some(isExternalBotNode));
}

/**
 * 拼给外援的任务正文：节点自己的 prompt（没有就用标题）+ 这次 run 的任务（input.prompt）+ 背景（input.context）。
 * 输出里带上上一步做过什么（已完成节点的文字摘要），外援不必从头猜。
 */
function buildPrompt(node, input, state) {
  const parts = [];
  const own = typeof node.prompt === "string" ? node.prompt.trim() : "";
  parts.push(own || ("请完成这一步：" + String(node.title || node.id || "")));
  const inp = input && typeof input === "object" ? input : {};
  if (typeof inp.prompt === "string" && inp.prompt.trim()) parts.push("【任务】\n" + inp.prompt.trim());
  if (typeof inp.context === "string" && inp.context.trim()) parts.push("【背景】\n" + inp.context.trim());
  const steps = state && state.nodes && typeof state.nodes === "object" ? state.nodes : {};
  const done = Object.keys(steps)
    .filter((id) => id !== node.id && steps[id] && steps[id].status === "done" && steps[id].text)
    .map((id) => "[" + (steps[id].title || id) + "]\n" + String(steps[id].text).slice(0, 1200));
  if (done.length) parts.push("【前面步骤的结果】\n" + done.join("\n\n"));
  return parts.join("\n\n");
}

/**
 * 造一个外援执行者（签名与 runner 的 ex.localAgent 对齐）。
 * @param {object} [opts]
 * @param {Function} [opts.runLocalAgent]  注入替身（同步/异步皆可，入参同 executeLocalAgent）；缺省用真 executeLocalAgent
 * @param {string} [opts.dataRoot]         项目数据根（模型桥接要用）
 * @param {string} [opts.cwd]              缺省工作目录（节点没写 cwd 时用）
 * @param {number} [opts.timeoutMs]
 * @param {object} [opts.env]
 * @param {Promise} [opts.cancelPromise]
 * @param {Function} [opts.askPermission]  事前审批通道（ask 档 / 危险动作，与群聊同一协议）
 */
function localAgentExecutor(opts) {
  const o = opts || {};
  const run = typeof o.runLocalAgent === "function" ? o.runLocalAgent : executeLocalAgent;

  return async function execLocalAgentNode(req) {
    const r = req || {};
    const node = r.node || {};
    const spec = specFromNode(node);
    const checked = localAgentBot.validateLocalAgentBot(spec);
    if (!checked.ok) return { ok: false, error: "invalid_bot_spec: " + checked.errors.join("; ") };
    const prompt = buildPrompt(node, r.input, r.state);
    const cwd = String(spec.cwd || r.workdir || o.cwd || "").trim();
    let out;
    try {
      out = await run({
        record: Object.assign(
          { id: "loop-node:" + String((r.state && r.state.id) || "") + ":" + String(node.id || "") },
          { kind: localAgentBot.KIND_LOCAL_AGENT },
          spec,
        ),
        spec,
        prompt,
        cwd: cwd || undefined,
        timeoutMs: o.timeoutMs || Number(process.env.BITBOT_LOCAL_AGENT_TIMEOUT_MS || 0) || 300000,
        dataRoot: o.dataRoot || process.env.BITBOT_DATA_ROOT,
        env: o.env || process.env,
        cancelPromise: o.cancelPromise,
        extraCtx: typeof o.askPermission === "function" ? { askPermission: o.askPermission } : {},
      });
    } catch (err) {
      return { ok: false, error: "local_agent_threw: " + String((err && err.message) || err || "外援执行出错") };
    }
    if (!out || out.ok !== true) {
      const code = String((out && out.error) || "local_agent_failed");
      const hint = String((out && out.error_hint) || "");
      const text = String((out && out.text) || "");
      /* 错误码 + 人话原因 + 成败都带回（失败时做过的事也算证据，不丢） */
      const detail = [code, out && out.cancelled ? "已停止" : "", hint, text ? "它说：" + text.slice(0, 300) : ""].filter(Boolean).join(" · ");
      return {
        ok: false,
        error: detail.slice(0, 400),
        error_code: code,
        error_hint: hint,
        cancelled: Boolean(out && out.cancelled),
        text,
        cwd: String((out && out.cwd) || cwd || ""),
        worklog: Array.isArray(out && out.worklog) ? out.worklog : [],
        changedFiles: Array.isArray(out && out.changedFiles) ? out.changedFiles : [],
        permissionRequests: Array.isArray(out && out.permissionRequests) ? out.permissionRequests : [],
      };
    }
    return {
      ok: true,
      text: String(out.text || ""),
      artifacts: Array.isArray(out.artifacts) ? out.artifacts : [],
      engine: spec.engine,
      engineSessionId: String(out.engineSessionId || ""),
      cwd: String(out.cwd || cwd || ""),
      changedFiles: Array.isArray(out.changedFiles) ? out.changedFiles : [],
      worklog: Array.isArray(out.worklog) ? out.worklog : [],
      usage: out.usage || {},
    };
  };
}

module.exports = { specFromNode, isExternalBotNode, definitionHasExternalBot, buildPrompt, localAgentExecutor };