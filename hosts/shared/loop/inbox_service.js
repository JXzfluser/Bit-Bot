"use strict";

/**
 * LOOP 收件箱服务（第 345 轮）—— 桌面 IPC / 运行时方法共用的那一个入口。
 *
 * 做三件事，都只读 / 写 <dataRoot>/loops 与 <dataRoot>/wechat-mp，不联网、不 spawn：
 *   listInbox({dataRoot})        → 「今天需要你决定什么」读模型（decisions.decideToday）
 *   startLoopRun({...})          → 起一条 run（建需求 → 用 run_store 跑 → attachRun 回需求）
 *   answerGate({...})            → 人对 human gate 的一个决定：
 *        approve    批准，流程继续往前走（再到别的 gate 会继续停）
 *        send_back  打回（默认回该节点的 send_back 或上一步），重跑完**停回门口**等人再看
 *        rerun_from 从指定步骤重跑（不传就是上一步），同样跑到门口停住
 *
 * 为什么 send_back / rerun_from 需要 runner 的 {decision:"wait"}：一次打回之后流程会重新
 * 跑到 human gate —— 那时不能再自动批准或再打回，只能停着（waiting），等人看新结果。
 *
 * 执行者从哪来：
 *   - platform-check：确定性脚本（templates.platformScripts），不需要模型；
 *   - wechat-content：wechat_executors，需要调用方注入 modelTurn(prompt)（桌面端的模型回合还没接上时
 *     如实回 model_turn_unavailable，不假装写成）；
 *   - 声明了 engine 的 agent 节点（如内置 ext-bot-handoff：Claude 出方案 → 人看 → Codex 动手）：外援 Bot 执行者
 *     local_agent_executors（走 direct_run.executeLocalAgent；门禁/测试可用 runLocalAgent 注入替身，不联网）；
 *   - 调用方也可以直接传 executors 覆盖。
 */

const path = require("path");

const runner = require("./runner");
const templates = require("./templates");
const library = require("./library");
const routing = require("./routing");
const localAgentExecutors = require("./local_agent_executors");
const { createRunStore } = require("./run_store");
const requirements = require("./requirements");
const { decideToday } = require("./decisions");

function nowIso(now) {
  return new Date(typeof now === "function" ? now() : Date.now()).toISOString();
}

function errResult(error, extra) {
  return Object.assign({ ok: false, error }, extra || {});
}

function workdirOf(dataRoot, run, opts) {
  const w = (run && run.input && run.input.workdir) || (opts && opts.workdir) || "";
  return String(w || path.join(String(dataRoot || ""), "loops", "work", String((run && run.id) || "run")));
}

/**
 * 按 LOOP 定义解析执行者。
 * @returns {{ok:true, executors:object} | {ok:false, error:string, hint?:string}}
 */
function resolveExecutors(opts) {
  const o = opts || {};
  if (o.executors) return { ok: true, executors: o.executors };
  const def = o.definition || {};
  const run = o.run || { input: {} };
  const dataRoot = o.dataRoot;
  /* 第 346 轮：执行者按「家族」认（def.base），库里固化出来的 LOOP 可以换 id / 标题，但还用原来那套执行者 */
  const family = String(def.base || def.id || "");
  const wd = workdirOf(dataRoot, run, o);
  let base = null;
  if (family === "platform-check") {
    base = { scripts: templates.platformScripts(wd), agents: {}, workdir: wd };
  } else if (family === "draft-route" || family === "quiet-check" || family === "stacked-check") {
    /* 第 348 轮：条件路由 / 子流程三条模板共用的确定性脚本 */
    base = { scripts: templates.branchScripts(wd), agents: {}, workdir: wd };
  } else if (family === "wechat-content") {
    if (typeof o.modelTurn !== "function") {
      return { ok: false, error: "model_turn_unavailable", hint: "这条流程要模型写稿，当前入口还没接上模型回合" };
    }
    try {
      const { wechatContentExecutors } = require("./wechat_executors");
      base = wechatContentExecutors({ dataRoot, modelTurn: o.modelTurn, now: o.now });
    } catch (err) {
      return { ok: false, error: "executors_unavailable", hint: String((err && err.message) || err) };
    }
  }
  /* 第 347 轮：定义里有声明 engine 的 agent 节点就挂外援执行者（与家族无关，任何流程都能夹外援节点） */
  const ext = localAgentExecutors.definitionHasExternalBot(def);
  const sub = routing.definitionHasSubLoop(def);
  let out = null;
  if (base) out = ext ? withLocalAgent(base, o, wd) : base;
  else if (ext || sub) out = ext ? withLocalAgent({ agents: {}, scripts: {}, workdir: wd }, o, wd) : { agents: {}, scripts: {}, workdir: wd };
  if (!out) return { ok: false, error: "loop_not_runnable", hint: "这条流程还没有可用的执行者：" + String(def.id || "") };
  /* 第 348 轮：有 sub_loop 节点就挂子流程执行者（同一 dataRoot、同一套执行者规则，深度与循环在 makeSubLoop 里挡） */
  if (sub) out.subLoop = makeSubLoop(o, wd);
  return { ok: true, executors: out };
}

/** 子流程最多套几层（防止 A 套 B 套 A 这种无限递归；正常的「主流程 → 一条子流程」远到不了这个数）。 */
const MAX_SUB_DEPTH = 4;

/** 子流程的「跑完了」回执（子 run 的步数 / 产物回带成这一步的结果）。 */
function childDoneResult(childDef, child) {
  return {
    ok: true,
    text: "子流程「" + String(childDef.title || childDef.id) + "」跑完（" + child.steps + " 步，子 run " + child.id + "）",
    artifacts: child.artifacts || [],
    output: { subRunId: child.id, subLoop: childDef.id, steps: child.steps, artifacts: (child.artifacts || []).length },
  };
}

/** 子流程停在人工审批时的回执（第 350 轮）：不是失败，是「这一步在等子 run 的人批」。 */
function childWaitResult(childDef, child) {
  const nodes = (child && child.nodes) || {};
  const waitId = Object.keys(nodes).find((k) => nodes[k] && nodes[k].status === "waiting") || "";
  const gateTitle = (nodes[waitId] && nodes[waitId].title) || waitId || "人工审批";
  return {
    wait: true,
    waitFor: {
      kind: "sub_loop",
      runId: String(child.id || ""),
      loopId: String(childDef.id || ""),
      title: String(childDef.title || childDef.id || ""),
      gate: String(waitId || ""),
      gateTitle: String(gateTitle || ""),
    },
    text: "子流程「" + String(childDef.title || childDef.id) + "」停在「" + gateTitle + "」等人批（子 run " + child.id + "）",
  };
}

/**
 * 造一个子流程执行者（第 348 轮；第 350 轮接上嵌套审批）：把 sub_loop 节点指向的 LOOP 当成一条新 run 真跑一遍。
 * 四条硬规则：
 *   1. 子流程用**同一套执行者规则**（同一 dataRoot / 同一 workdir 家族 / 同样能夹外援节点），不另开一套；
 *   2. 子流程停在人工审批时**不再假装跑完** —— 上层回 {wait:true, waitFor:{kind:"sub_loop", runId}} 停在这步（waiting），
 *      审批冒泡到收件箱（子 run 自己是一张审批卡）；子 run 批完（done）后由 answerGate 的续批把上层从这步接回来。
 *      回来时按节点上记的 waitFor 找回**同一条**子 run（done → 回带结果；还停着 → 继续等；失败 → 如实失败）。
 *   3. 嵌套层数与自引用当场挡掉（`sub_loop_too_deep` / `sub_loop_cycle`），不靠步数上限兜底。
 */
function makeSubLoop(opts, wd) {
  const o = opts || {};
  const chain = Array.isArray(o.chain) ? o.chain.slice() : [];
  return async function subLoopExec(req) {
    const r = req || {};
    const loopId = String(r.loop || "").trim();
    if (!loopId) return { ok: false, error: "sub_loop_missing_loop: 节点没写 loop" };
    if (chain.includes(loopId)) return { ok: false, error: "sub_loop_cycle: 子流程自己套自己（" + chain.concat(loopId).join(" → ") + "）" };
    if (chain.length >= MAX_SUB_DEPTH) return { ok: false, error: "sub_loop_too_deep: 最多套 " + MAX_SUB_DEPTH + " 层（已 " + chain.length + " 层）" };
    const childDef = library.resolveDefinition(o.dataRoot, loopId);
    if (!childDef) return { ok: false, error: "sub_loop_not_found: 没有这条流程：" + loopId };
    const store = createRunStore(o.dataRoot);

    /* 第 350 轮：上层曾在这步等过一条子 run（waitFor）→ 接着用它，不另起一条重复跑 */
    const nodeId = String((r.node && r.node.id) || "");
    const priorState = r.state || {};
    const priorNode = nodeId && priorState.nodes && priorState.nodes[nodeId];
    const prior = priorNode && priorNode.waitFor;
    if (prior && prior.kind === "sub_loop" && prior.runId) {
      const child = store.load(String(prior.runId));
      if (child && child.loopId === childDef.id) {
        if (child.status === "waiting") return childWaitResult(childDef, child);
        if (child.status === "done") return childDoneResult(childDef, child);
        return {
          ok: false,
          error: "sub_loop_failed: 子流程「" + String(childDef.title || childDef.id) + "」没跑完（" + String(child.error || child.status) + "）",
          artifacts: child.artifacts || [],
        };
      }
    }

    const parentInput = r.runInput && typeof r.runInput === "object" ? r.runInput : {};
    const childInput = Object.assign({}, parentInput, r.input || {}, {
      parentRunId: String((r.state && r.state.id) || ""),
      parentNode: String((r.node && r.node.id) || ""),
    });
    const ex = resolveExecutors(Object.assign({}, o, { definition: childDef, run: { input: childInput }, workdir: childDef && childDef.base === "wechat-content" ? o.workdir : wd, chain: chain.concat(loopId) }));
    if (!ex.ok) return { ok: false, error: "sub_loop_executors_unavailable: " + ex.error + (ex.hint ? "（" + ex.hint + "）" : "") };
    const childRun = await runner.startRun({ definition: childDef, input: childInput, executors: ex.executors, store });
    if (childRun.status === "waiting") return childWaitResult(childDef, childRun);
    if (childRun.status !== "done") {
      return { ok: false, error: "sub_loop_failed: 子流程「" + String(childDef.title || childDef.id) + "」没跑完（" + String(childRun.error || childRun.status) + "）", artifacts: childRun.artifacts || [] };
    }
    return childDoneResult(childDef, childRun);
  };
}

/** 给已有执行者补上外援执行器（localAgent）：默认走真 executeLocalAgent，可传 runLocalAgent 替身。 */
function withLocalAgent(base, o, wd) {
  return Object.assign({ agents: {}, scripts: {}, workdir: wd }, base, {
    workdir: (base && base.workdir) || wd,
    localAgent: localAgentExecutors.localAgentExecutor({
      runLocalAgent: o.runLocalAgent,
      dataRoot: o.dataRoot,
      cwd: (base && base.workdir) || wd,
      timeoutMs: o.timeoutMs,
      askPermission: o.askPermission,
      cancelPromise: o.cancelPromise,
      env: o.env,
    }),
  });
}

/** 只批一次：第一次到 gate 用给定决定，后面再到 gate 就停住等人（wait）。 */
function onceGate(decision) {
  let used = false;
  return async () => {
    if (used) return { decision: "wait" };
    used = true;
    return decision;
  };
}

function requirementForRun(dataRoot, run) {
  const runId = String((run && run.id) || "");
  const fromInput = run && run.input && run.input.requirementId ? String(run.input.requirementId) : "";
  if (fromInput) {
    const hit = requirements.getRequirement(dataRoot, fromInput);
    if (hit) return hit;
  }
  const all = requirements.listRequirements(dataRoot);
  return all.find((r) => r.currentRunId === runId || (r.runs || []).some((x) => x.runId === runId)) || null;
}

function attachIfLinked(dataRoot, run, now) {
  const req = requirementForRun(dataRoot, run);
  if (!req) return null;
  const att = requirements.attachRun({ dataRoot, requirementId: req.id, run, now });
  return att.ok ? att.requirement : null;
}

/** 这条流程跑起来还缺什么：""（能直接跑）/ "model"（要模型回合，如 wechat-content）/ "local_agent"（要本机 CLI Agent）。 */
function needsOf(def, dataRoot, depth) {
  const d = def || {};
  const family = String(d.base || d.id || "");
  if (family === "wechat-content") return "model";
  const nodes = Array.isArray(d.nodes) ? d.nodes : [];
  if (nodes.some((n) => n && n.type === "agent" && n.engine)) return "local_agent";
  /* 第 350 轮：嵌套子流程也要看子流程缺什么（子流程要模型 → 这条上层流程也算要模型） */
  if (dataRoot && (Number(depth) || 0) <= MAX_SUB_DEPTH) {
    for (const n of nodes) {
      if (!n || n.type !== "sub_loop" || !n.loop) continue;
      const child = library.resolveDefinition(dataRoot, String(n.loop));
      if (!child) continue;
      const need = needsOf(child, dataRoot, (Number(depth) || 0) + 1);
      if (need) return need;
    }
  }
  return "";
}

/**
 * 第 349 轮：可起的流程清单（内置模板在前、库里固化的接在后面；同 id 时库版本盖过内置 ——
 * 与 resolveDefinition 的「先库后内置」一致）。给界面「起一条流程」用。
 */
function loopChoices(dataRoot) {
  const byId = new Map();
  for (const id of templates.listTemplates()) {
    const d = templates.getTemplate(id);
    if (!d) continue;
    byId.set(id, { id, title: String(d.title || id), source: "builtin", version: Number(d.version) || 1, nodes: (d.nodes || []).length, needs: needsOf(d, dataRoot), inputs: inputSpecOf(d, dataRoot) });
  }
  for (const row of library.listLoopDefs(dataRoot)) {
    const d = library.getLoopDef(dataRoot, row.id);
    byId.set(row.id, {
      id: row.id,
      title: String(row.title || row.id),
      source: "library",
      version: Number(row.version) || 1,
      nodes: Number(row.nodeCount) || ((d && d.nodes && d.nodes.length) || 0),
      needs: needsOf(d || { base: row.base }, dataRoot),
      inputs: inputSpecOf(d || { base: row.base }, dataRoot),
    });
  }
  return Array.from(byId.values());
}

/**
 * 第 353 轮：这条流程起跑时能从界面带什么输入（只列「界面上选得到」的键，值校验在 startLoopRun 里做）。
 * 现在只有 wechat-content 家族要一条选题（topicId，可不传：执行者自己取池里分最高的未立稿选题）。
 */
function inputSpecOf(def, dataRoot, depth) {
  const d = def || {};
  const family = String(d.base || d.id || "");
  if (family === "wechat-content") return [{ key: "topicId", kind: "topic", required: false }];
  const nodes = Array.isArray(d.nodes) ? d.nodes : [];
  if (dataRoot && (Number(depth) || 0) < MAX_SUB_DEPTH) {
    for (const n of nodes) {
      if (!n || n.type !== "sub_loop" || !n.loop) continue;
      const child = library.resolveDefinition(dataRoot, String(n.loop));
      if (!child) continue;
      const spec = inputSpecOf(child, dataRoot, (Number(depth) || 0) + 1);
      if (spec.length) return spec;
    }
  }
  return [];
}

/**
 * 第 353 轮：选题池里还能立的选题（按分排，给界面「选选题」用）。读不到就如实回空数组，不抛。
 * 已经立过稿（带 article_id）的不列 —— 那些在稿件里，不该再拿来起一条新稿。
 */
function topicChoices(dataRoot) {
  try {
    const { createWechatPipeline } = require("../wechat_pipeline");
    const p = createWechatPipeline({ dataRoot });
    const rows = p.rankTopics().filter((t) => t && t.id && !t.article_id);
    return rows.slice(0, 30).map((t) => ({
      id: String(t.id),
      title: String(t.title || t.id),
      score: Number(t.ranked && t.ranked.score !== undefined ? t.ranked.score : t.score) || 0,
    }));
  } catch (_) {
    return [];
  }
}

/** 第 349 轮：跑成功、还没固化过的 run（最近的在前，最多 limit 条）。界面「固化为流程」用。 */
function promotableRuns(dataRoot, limit) {
  let done = new Set();
  try { done = library.promotedRunIds(dataRoot); } catch (_) { done = new Set(); }
  const max = Number(limit) > 0 ? Number(limit) : 5;
  const out = [];
  for (const r of createRunStore(dataRoot).list({ status: "done" })) {
    if (!r || !r.id || done.has(r.id)) continue;
    const req = requirementForRun(dataRoot, r);
    out.push({
      runId: r.id,
      loopId: String(r.loopId || ""),
      title: req ? String(req.title || "") : String(r.loopId || ""),
      steps: Number(r.steps) || 0,
      artifacts: Array.isArray(r.artifacts) ? r.artifacts.length : 0,
      finishedAt: String(r.endedAt || r.updatedAt || ""),
    });
    if (out.length >= max) break;
  }
  return out;
}

function listInbox(opts) {
  const o = opts || {};
  const report = decideToday({ dataRoot: o.dataRoot, now: o.now, limit: o.limit });
  const loops = loopChoices(o.dataRoot);
  const wantsTopic = loops.some((l) => (l.inputs || []).some((x) => x && x.kind === "topic"));
  return Object.assign({ ok: true }, report, {
    loops,
    promotable: promotableRuns(o.dataRoot),
    /* 第 353 轮：有流程要选题才回选题池（没要的就不必读盘） */
    topics: wantsTopic ? topicChoices(o.dataRoot) : [],
  });
}

/**
 * 起一条 run：建需求 → startRun（落 run_store）→ attachRun。
 * @param {object} opts { dataRoot, loopId, title, input, executors, gate, now, source, workdir, modelTurn }
 */
async function startLoopRun(opts) {
  const o = opts || {};
  const dataRoot = o.dataRoot;
  const loopId = String(o.loopId || "platform-check");
  const def = library.resolveDefinition(dataRoot, loopId);
  if (!def) return errResult("unknown_loop", { hint: "没有这个流程（库里和内置列表里都没找到）：" + loopId });
  /* 第 353 轮：起跑前把界面带来的输入先核一遍（别等 run 落盘失败了才说选题不对）。
     要模型又没接模型回合的入口（远程 / 没注入 modelTurn）先让执行者装配如实报 model_turn_unavailable —— 缺什么先说什么，别拿「选题池空」挡在前面。 */
  const inputIn = o.input && typeof o.input === "object" ? o.input : {};
  const missingModel = needsOf(def, dataRoot) === "model" && typeof o.modelTurn !== "function";
  if (!missingModel && inputSpecOf(def, dataRoot).some((x) => x && x.kind === "topic")) {
    const want = String(inputIn.topicId || "").trim();
    if (want) {
      if (!topicChoices(dataRoot).some((t) => t.id === want)) {
        return errResult("topic_not_found", { hint: "选题池里没有这条还能立的选题：" + want + "（可能已经立过稿了，刷新后再选一条）" });
      }
    } else if (!topicChoices(dataRoot).length) {
      return errResult("topic_pool_empty", { hint: "这条流程要从选题池里选一条题才能起：先去内容工作台入一条选题" });
    }
  }
  const reqRes = requirements.createRequirement({
    dataRoot,
    title: String(o.title || def.title || loopId).slice(0, 160),
    source: String(o.source || "desktop"),
    loopId: def.id,
    loopVersion: def.version || 1,
    input: o.input || {},
    now: o.now,
  });
  if (!reqRes.ok) return errResult(reqRes.error);
  const req = reqRes.requirement;
  const wd = String(o.workdir || "").trim() || path.join(String(dataRoot || ""), "loops", "work", req.id);
  const input = Object.assign({}, o.input || {}, { requirementId: req.id, workdir: wd });
  const ex = resolveExecutors({ dataRoot, definition: def, run: { input }, executors: o.executors, workdir: wd, modelTurn: o.modelTurn, now: o.now, runLocalAgent: o.runLocalAgent, timeoutMs: o.timeoutMs, askPermission: o.askPermission });
  if (!ex.ok) return errResult(ex.error, { hint: ex.hint, requirement: req });
  const store = createRunStore(dataRoot);
  const run = await runner.startRun({ definition: def, input, executors: ex.executors, gate: o.gate, store });
  const requirement = attachIfLinked(dataRoot, run, o.now) || req;
  if (run.status === "failed") return { ok: false, error: String(run.error || "run_failed"), run, requirement };
  return { ok: true, run, requirement };
}

/**
 * 人对一个停在 gate 的 run 做决定：批准 / 打回 / 从某步重跑。
 * @param {object} opts { dataRoot, runId, action:"approve"|"send_back"|"rerun_from", goto?, node?, note?, executors?, modelTurn?, now }
 */
async function answerGate(opts) {
  const o = opts || {};
  const dataRoot = o.dataRoot;
  const runId = String(o.runId || "");
  const action = String(o.action || "");
  if (!["approve", "send_back", "rerun_from"].includes(action)) return errResult("bad_action", { hint: "只支持 approve / send_back / rerun_from" });
  if (!runId) return errResult("runId_required");
  const store = createRunStore(dataRoot);
  const run = store.load(runId);
  if (!run) return errResult("run_not_found");
  const def = library.resolveDefinition(dataRoot, run.loopId);
  if (!def) return errResult("loop_not_found", { hint: "这个 run 的流程不在库里也不在内置列表里：" + String(run.loopId || "") });

  const gateNodeId = run.cursor || Object.keys(run.nodes || {}).find((k) => run.nodes[k] && run.nodes[k].status === "waiting") || "";
  const nodeIds = def.nodes.map((n) => n.id);
  /* 第 350 轮：这条 run 自己正在等子流程的人批 —— 决定要对子流程那张卡做，不在这里假装批准 */
  const waitNode = run.nodes && run.nodes[gateNodeId];
  if (run.status === "waiting" && waitNode && waitNode.waitFor && waitNode.waitFor.kind === "sub_loop" && waitNode.waitFor.runId) {
    return errResult("waiting_on_sub_loop", {
      hint: "这条流程在等子流程「" + String(waitNode.waitFor.title || waitNode.waitFor.loopId || "") + "」的人批，请对子流程那张审批卡做决定（子 run " + String(waitNode.waitFor.runId) + "）",
      childRunId: String(waitNode.waitFor.runId),
    });
  }
  let fromNode;
  let gate;

  if (action === "approve") {
    if (run.status !== "waiting") return errResult("run_not_waiting", { status: run.status });
    gate = onceGate({ decision: "approve", note: String(o.note || "").slice(0, 200) || "人看过，批准" });
  } else if (action === "send_back") {
    if (run.status !== "waiting") return errResult("run_not_waiting", { status: run.status });
    const node = def.nodes.find((n) => n.id === gateNodeId) || {};
    const goto = String(o.goto || node.send_back || "").trim() || undefined;
    if (goto && !nodeIds.includes(goto)) return errResult("bad_goto", { hint: "打回目标不是这条流程里的步骤：" + goto });
    gate = onceGate({ decision: "send_back", goto, message: String(o.note || "").slice(0, 200) || "人打回，重做这一步" });
  } else {
    /* rerun_from：不传 node 就从上一步重跑；流程跑到 human gate 会停住等下一次决定 */
    const gateIdx = nodeIds.indexOf(gateNodeId);
    fromNode = String(o.node || o.goto || (gateIdx > 0 ? nodeIds[gateIdx - 1] : nodeIds[0] || "")).trim();
    if (!fromNode || !nodeIds.includes(fromNode)) return errResult("bad_node", { hint: "要重跑的步骤不存在：" + String(fromNode || "空") });
    gate = async () => ({ decision: "wait" });
  }

  const ex = resolveExecutors({ dataRoot, definition: def, run, executors: o.executors, modelTurn: o.modelTurn, now: o.now, runLocalAgent: o.runLocalAgent, timeoutMs: o.timeoutMs, askPermission: o.askPermission });
  if (!ex.ok) return errResult(ex.error, { hint: ex.hint });

  const next = await runner.resumeRun({ state: run, definition: def, executors: ex.executors, gate, store, fromNode });
  const requirement = attachIfLinked(dataRoot, next, o.now);
  /* 第 350 轮（嵌套审批）：这条 run 是某条上层流程的子流程 —— 它跑完（done）就把在等它的上层接回来 */
  const resumed = await resumeAncestors(o, next, store);
  const report = decideToday({ dataRoot, now: o.now, limit: 20 });
  return {
    ok: true,
    action,
    run: next,
    requirement,
    status: next.status,
    resumed,
    decisions: report,
  };
}

/**
 * 第 350 轮（嵌套审批）：子 run 跑完后把在等它的上层 run 接回来（一层层往上，最多 MAX_SUB_DEPTH+1 层）。
 * 规则：只接「子 run 已经 done，且上层确实停在那一步等这条子 run」的；上层自己跑到别的人审 / 又等一条子流程时
 * 停住，交给收件箱的下一次决定。上层执行者装配不出来时不假装继续，如实记进返回数组。
 */
async function resumeAncestors(o, child, store) {
  const out = [];
  let cur = child;
  for (let depth = 0; depth <= MAX_SUB_DEPTH; depth++) {
    const parentRunId = String((cur && cur.input && cur.input.parentRunId) || "");
    if (!cur || cur.status !== "done" || !parentRunId) break;
    const parentRun = store.load(parentRunId);
    if (!parentRun || parentRun.status !== "waiting") break;
    const pnode = String((cur.input && cur.input.parentNode) || parentRun.cursor || "");
    const pst = parentRun.nodes && parentRun.nodes[pnode];
    if (!pst || !pst.waitFor || pst.waitFor.kind !== "sub_loop" || String(pst.waitFor.runId || "") !== String(cur.id || "")) break;
    const pdef = library.resolveDefinition(o.dataRoot, parentRun.loopId);
    if (!pdef) { out.push({ runId: parentRunId, loopId: String(parentRun.loopId || ""), status: "blocked", error: "loop_not_found" }); break; }
    const pex = resolveExecutors({ dataRoot: o.dataRoot, definition: pdef, run: parentRun, modelTurn: o.modelTurn, now: o.now, runLocalAgent: o.runLocalAgent, timeoutMs: o.timeoutMs, askPermission: o.askPermission });
    if (!pex.ok) { out.push({ runId: parentRunId, loopId: String(pdef.id || ""), status: "blocked", error: pex.error, hint: String(pex.hint || "") }); break; }
    const pnext = await runner.resumeRun({ state: parentRun, definition: pdef, executors: pex.executors, gate: async () => ({ decision: "wait" }), store });
    attachIfLinked(o.dataRoot, pnext, o.now);
    out.push({ runId: String(pnext.id || ""), loopId: String(pnext.loopId || ""), status: String(pnext.status || ""), error: String(pnext.error || "") });
    cur = pnext;
  }
  return out;
}

/**
 * 把一条跑成功的 run 固化成一个版本化 LOOP（第 346 轮）。只认 run.status==="done"。
 */
function promoteRun(opts) {
  const o = opts || {};
  const res = library.promoteRunToLoop({ dataRoot: o.dataRoot, runId: o.runId, id: o.id, title: o.title, now: o.now });
  if (!res.ok) return res;
  return { ok: true, definition: res.definition, loops: library.listLoopDefs(o.dataRoot) };
}

function listLoops(opts) {
  return { ok: true, loops: library.listLoopDefs((opts || {}).dataRoot), templates: templates.listTemplates() };
}

module.exports = { listInbox, startLoopRun, answerGate, resolveExecutors, promoteRun, listLoops, loopChoices, promotableRuns, needsOf, inputSpecOf, topicChoices };