"use strict";

/**
 * 「今天需要你决定什么」读模型（第 344 轮）。
 *
 * 只读三类事实，不猜：
 *   1. 停在 human gate 的 run（status="waiting"）—— 要你批准 / 打回 / 从某步重跑；
 *   2. 失败的 run（status="failed"）—— 要你看一眼再决定是否从某步重跑；
 *   3. 被挡住或预算用尽的目标（goal_store）—— 要你改目标、加预算或收掉。
 *
 * 输出是纯数据（桌面端 / 手机 / CLI 共用），每条都带可执行动作，不把「没有通道」伪装成已放行。
 */

const { createRunStore } = require("./run_store");
const { listRequirements } = require("./requirements");

function nowIso(now) {
  return new Date(typeof now === "function" ? now() : Date.now()).toISOString();
}

function clip(v, max) {
  const s = String(v == null ? "" : v).trim();
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function requirementForRun(requirements, run) {
  const runId = String(run && run.id || "");
  for (const r of requirements) {
    if (r.currentRunId === runId) return r;
    if ((r.runs || []).some((x) => x.runId === runId)) return r;
  }
  const fromInput = run && run.input && run.input.requirementId ? String(run.input.requirementId) : "";
  if (fromInput) return requirements.find((r) => r.id === fromInput) || null;
  return null;
}

/**
 * 第 350 轮（嵌套审批）：这条 run 停在一步「等子流程的人批」上 —— 它不是给人的审批卡（子 run 自己那张才是），
 * 所以不进 gate 列表；等它接回子 run 的结果后再跑到下一个真审批时，会照常出现在收件箱里。
 */
function waitingOnChild(run) {
  const nodes = (run && run.nodes) || {};
  const id = (run && run.cursor) || Object.keys(nodes).find((k) => nodes[k] && nodes[k].status === "waiting") || "";
  const n = nodes[id];
  return Boolean(n && n.status === "waiting" && n.waitFor && n.waitFor.kind === "sub_loop" && n.waitFor.runId);
}

function gateItems(run, req) {
  const nodes = run.nodes || {};
  const waitingId = Object.keys(nodes).find((k) => nodes[k] && nodes[k].status === "waiting") || run.cursor || "";
  const node = nodes[waitingId] || {};
  const loopLabel = req ? req.title : (run.loopId || "一条流程");
  const parentRunId = String((run.input && run.input.parentRunId) || "");
  return {
    kind: "gate",
    id: "gate:" + run.id + ":" + waitingId,
    title: (req ? req.title : loopLabel) + " · 等你决定「" + (node.title || waitingId || "审批") + "」",
    detail: "流程 " + String(run.loopId || "") + " 停在第 " + (Object.keys(nodes).indexOf(waitingId) + 1) + " 步「" + (node.title || waitingId) + "」，还没放行。" + (parentRunId ? "（这是上层流程的一步子流程，批完会自动接着往上跑）" : ""),
    runId: run.id,
    loopId: String(run.loopId || ""),
    parentRunId,
    node: waitingId,
    nodeTitle: String(node.title || waitingId || ""),
    requirementId: req ? req.id : "",
    since: String(node.startedAt || run.updatedAt || ""),
    /* 第 345 轮：给「从某步重跑」用 —— 整条流程的步骤与状态，UI 让用户选从哪步重跑 */
    steps: Object.keys(nodes).map((id) => ({ id, title: String((nodes[id] && nodes[id].title) || id), status: String((nodes[id] && nodes[id].status) || "pending") })),
    /* gate 节点自己没产物，带上前序步骤累出来的产物，让人不用再翻 run 文件 */
    artifacts: Array.isArray(node.artifacts) && node.artifacts.length ? node.artifacts : (Array.isArray(run.artifacts) ? run.artifacts : []),
    actions: ["approve", "send_back", "rerun_from"],
  };
}

function failedItems(run, req) {
  const nodes = run.nodes || {};
  const failedId = Object.keys(nodes).find((k) => nodes[k] && nodes[k].status === "failed") || run.cursor || "";
  const node = nodes[failedId] || {};
  return {
    kind: "run_failed",
    id: "failed:" + run.id,
    title: (req ? req.title : (run.loopId || "一条流程")) + " · 跑失败了",
    detail: clip(run.error || node.error || "执行失败", 200),
    runId: run.id,
    loopId: String(run.loopId || ""),
    node: failedId,
    nodeTitle: String(node.title || failedId || ""),
    requirementId: req ? req.id : "",
    since: String(run.updatedAt || ""),
    actions: ["rerun_from"],
  };
}

function goalItems(dataRoot, now) {
  let store;
  try { store = require("../goal_store").createGoalStore({ dataRoot, now }); } catch (_) { return []; }
  let list;
  try { list = store.list(); } catch (_) { return []; }
  const goals = Array.isArray(list && list.goals) ? list.goals : [];
  const out = [];
  for (const g of goals) {
    if (!g || g.state === "done") continue;
    const budget = (store.budgetStatus && store.budgetStatus(g)) || { exhausted: false };
    if (g.state !== "blocked" && !budget.exhausted) continue;
    const why = budget.exhausted ? "budget_exhausted" : "blocked";
    out.push({
      kind: "goal_blocked",
      id: "goal:" + g.id,
      title: "目标被挡住：" + (g.title || g.id),
      detail: why === "budget_exhausted"
        ? "预算用尽（" + String(budget.reason || "") + "），再派也不会动。"
        : clip(g.blocker || "标成了 blocked", 200),
      goalId: g.id,
      why,
      since: String(g.updated_at || g.last_tick_at || ""),
      actions: ["update_goal", "add_budget", "close_goal"],
    });
  }
  return out;
}

function describeDecision(item) {
  const it = item || {};
  const head = (it.kind === "gate" ? "[要你审批] " : it.kind === "run_failed" ? "[要你看一眼] " : "[目标被挡] ") + (it.title || it.id || "");
  return head + "\n    " + (it.detail || "") + (it.runId ? "\n    run=" + it.runId : "") + (it.actions ? "\n    可做：" + it.actions.join(" / ") : "");
}

/**
 * @param {object} opts
 * @param {string} opts.dataRoot
 * @param {Function} [opts.now]
 * @param {number} [opts.limit]  默认 20
 * @returns {{at:string, items:object[], counts:{gate:number, run_failed:number, goal_blocked:number, total:number}}}
 */
function decideToday(opts) {
  const o = opts || {};
  const dataRoot = o.dataRoot;
  const runs = createRunStore(dataRoot).list();
  const requirements = listRequirements(dataRoot);
  const gates = [];
  const failed = [];
  for (const run of runs) {
    const req = requirementForRun(requirements, run);
    if (run.status === "waiting") { if (!waitingOnChild(run)) gates.push(gateItems(run, req)); }
    else if (run.status === "failed") failed.push(failedItems(run, req));
  }
  gates.sort((a, b) => String(a.since || "").localeCompare(String(b.since || ""))); /* 等最久的排最前 */
  const goals = goalItems(dataRoot, o.now);
  goals.sort((a, b) => String(a.since || "").localeCompare(String(b.since || "")));
  const limit = Number(o.limit) > 0 ? Number(o.limit) : 20;
  const items = gates.concat(failed, goals).slice(0, limit);
  return {
    at: nowIso(o.now),
    items,
    counts: { gate: gates.length, run_failed: failed.length, goal_blocked: goals.length, total: gates.length + failed.length + goals.length },
  };
}

module.exports = { decideToday, describeDecision, waitingOnChild };