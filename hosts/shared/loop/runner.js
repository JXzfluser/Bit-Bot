"use strict";

/**
 * LOOP 运行器（第 342 轮）—— 纯编排：按定义的顺序跑 Agent / Script 节点，在 Human gate 停下等人。
 *
 * 三条硬规则（对齐 LoopForge 的 human-on-the-loop，也是 BitBot 的诚实底线）：
 *   1. 没有审批通道（gate）时，human gate **真的会停**（status="waiting"，cursor 停在该节点），
 *      不自动放行、也不假装通过；之后用 resumeRun 再续。
 *   2. 节点失败按 on_fail.goto 回到指定步骤（有 max_attempts 上限）；人工打回按
 *      node.send_back 回指定步骤（有 max_rounds 上限）。都不认识就老实 failed。
 *   3. 每次状态变化都交给注入的 store.save；没 store 也能跑（状态在返回值里）。
 *
 * 边界：不 spawn、不联网、不读文件；真正的执行者由调用方通过 executors 注入。
 */

const definitionModule = require("./definition");

const DEFAULT_MAX_STEPS = 60;

function nowIso() { return new Date().toISOString(); }

function makeRunId() {
  return "lp-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
}

function cloneState(state) { return JSON.parse(JSON.stringify(state)); }

function record(state, node, event, detail) {
  state.history.push({ at: nowIso(), node: String(node || ""), event: String(event || ""), detail: detail ? String(detail).slice(0, 400) : "" });
  if (state.history.length > 200) state.history = state.history.slice(-200);
  state.updatedAt = nowIso();
}

async function persist(store, state) {
  if (store && typeof store.save === "function") {
    try { await store.save(cloneState(state)); } catch (_) { /* 落盘失败不影响编排结果，状态仍在返回值里 */ }
  }
  return state;
}

function initState(def, input, runId) {
  const nodes = {};
  for (const n of def.nodes) {
    nodes[n.id] = { id: n.id, type: n.type, title: n.title || n.id, status: "pending", attempts: 0 };
  }
  return {
    id: String(runId || makeRunId()),
    loopId: def.id,
    version: def.version || 1,
    status: "running",
    input: input && typeof input === "object" ? input : {},
    cursor: def.nodes.length ? def.nodes[0].id : null,
    nodes,
    artifacts: [],
    history: [],
    steps: 0,
    startedAt: nowIso(),
    updatedAt: nowIso(),
  };
}

function indexOfNode(nodes, id) {
  for (let i = 0; i < nodes.length; i++) if (nodes[i].id === id) return i;
  return -1;
}

function nextOf(nodes, id) {
  const i = indexOfNode(nodes, id);
  if (i < 0 || i + 1 >= nodes.length) return null;
  return nodes[i + 1].id;
}

function prevOf(nodes, id) {
  const i = indexOfNode(nodes, id);
  return i > 0 ? nodes[i - 1].id : "";
}

async function execNode(node, state, executors) {
  const ex = executors || {};
  if (node.type === "agent") {
    /* 第 347 轮（角色 = 外援 Bot）：节点声明了 engine 就交给外援执行者 ex.localAgent，
       不再按 role 找内置执行者；没声明 engine 的老流程照旧按 role。 */
    if (node.engine) {
      if (typeof ex.localAgent !== "function") {
        return { ok: false, error: "没有接外援执行者（localAgent），跑不了 engine=" + node.engine + " 的节点：" + node.id };
      }
      try {
        return await ex.localAgent({ node, role: node.role, prompt: node.prompt || "", input: state.input, state: cloneState(state), workdir: String(ex.workdir || "") });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err || "外援执行失败") };
      }
    }
    const fn = ex.agents && ex.agents[node.role];
    if (typeof fn !== "function") return { ok: false, error: "没有注册角色执行者：" + node.role };
    try {
      return await fn({ node, role: node.role, prompt: node.prompt || "", input: state.input, state: cloneState(state) });
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err || "角色执行失败") };
    }
  }
  const fn = ex.scripts && ex.scripts[node.run];
  if (typeof fn !== "function") return { ok: false, error: "没有注册脚本：" + node.run };
  try {
    return await fn({ node, input: state.input, state: cloneState(state), workdir: String(ex.workdir || "") });
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || "脚本执行失败") };
  }
}

/**
 * 从 state.cursor 开始往前跑，直到结束 / 失败 / 停在 human gate。
 */
async function runFrom({ def, state, executors, gate, store, maxSteps }) {
  const nodes = def.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const limit = Number(maxSteps) > 0 ? Number(maxSteps) : DEFAULT_MAX_STEPS;
  state.status = "running";
  state.error = "";
  await persist(store, state);

  while (state.cursor) {
    if (state.steps >= limit) {
      state.status = "failed"; state.error = "step_budget_exceeded";
      record(state, state.cursor, "fail", "超过本轮步数上限 " + limit);
      return persist(store, state);
    }
    const node = byId.get(state.cursor);
    if (!node) { state.status = "failed"; state.error = "unknown_node:" + state.cursor; return persist(store, state); }
    state.steps += 1;
    const st = state.nodes[node.id] || (state.nodes[node.id] = { id: node.id, type: node.type, title: node.title || node.id, status: "pending", attempts: 0 });
    st.attempts = (st.attempts || 0) + 1;
    st.status = "running"; st.startedAt = nowIso(); st.endedAt = "";
    record(state, node.id, "start", "第 " + st.attempts + " 次");

    if (node.type === "human_gate") {
      if (typeof gate !== "function") {
        /* 没人审批就真的停在这里。 */
        st.status = "waiting"; state.status = "waiting"; state.cursor = node.id;
        record(state, node.id, "waiting", "等人工审批");
        return persist(store, state);
      }
      let decision;
      try { decision = await gate(node, cloneState(state), state.artifacts.slice()); }
      catch (err) { decision = { decision: "send_back", message: String((err && err.message) || err || "审批通道出错") }; }
      /* 第 345 轮：审批通道可以回 {decision:"wait"} —— 表示「刚才那一下（比如打回 / 从某步重跑）
         已经做了，重新跑到门口时继续停着等人看」，不自动放行也不当成打回。 */
      if (decision && decision.decision === "wait") {
        st.status = "waiting"; st.endedAt = ""; state.status = "waiting"; state.cursor = node.id;
        record(state, node.id, "waiting", "等人工审批");
        return persist(store, state);
      }
      const approve = Boolean(decision && (decision.decision === "approve" || decision.approve === true));
      st.endedAt = nowIso();
      if (approve) {
        st.status = "done"; st.note = String((decision && decision.note) || "").slice(0, 400);
        record(state, node.id, "approve", st.note);
        state.cursor = nextOf(nodes, node.id);
        await persist(store, state);
        continue;
      }
      const rounds = Number.isInteger(node.max_rounds) && node.max_rounds > 0 ? node.max_rounds : 3;
      const backTo = String((decision && decision.goto) || node.send_back || prevOf(nodes, node.id) || "");
      /* 第 345 轮：rounds 按「人做了几个决定」算（approve / send_back），不按「走到门口几次」算 ——
         打回后重新跑到门口停住（wait）不算新一轮，否则 max_rounds 会被悄悄折半。 */
      st.decisions = (Number(st.decisions) || 0) + 1;
      if (st.decisions > rounds) {
        st.status = "failed"; state.status = "failed"; state.error = "gate_rounds_exceeded";
        record(state, node.id, "fail", "打回超过 " + rounds + " 次，停下等人");
        return persist(store, state);
      }
      if (!backTo || !byId.has(backTo) || backTo === node.id) {
        st.status = "failed"; state.status = "failed"; state.error = "gate_send_back_invalid";
        record(state, node.id, "fail", "打回目标无效：" + String(backTo || "空"));
        return persist(store, state);
      }
      st.status = "sent_back"; st.note = String((decision && decision.note) || (decision && decision.message) || "").slice(0, 400);
      record(state, node.id, "send_back", "回到 " + backTo);
      state.cursor = backTo;
      await persist(store, state);
      continue;
    }

    const res = await execNode(node, state, executors);
    st.endedAt = nowIso();
    if (res && res.ok) {
      st.status = "done";
      st.text = String(res.text || "").slice(0, 4000);
      const arts = Array.isArray(res.artifacts) ? res.artifacts : [];
      st.artifacts = arts.map((a) => ({ name: String((a && a.name) || "产物"), path: String((a && a.path) || ""), kind: String((a && a.kind) || "file") }));
      for (const a of st.artifacts) state.artifacts.push(Object.assign({ node: node.id }, a));
      delete st.error;
      record(state, node.id, "done", st.text.slice(0, 160));
      state.cursor = nextOf(nodes, node.id);
      await persist(store, state);
      continue;
    }
    st.status = "failed";
    st.error = String((res && res.error) || "执行失败").slice(0, 400);
    record(state, node.id, "fail", st.error);
    const fail = node.on_fail;
    const maxAttempts = Number.isInteger(node.max_attempts) && node.max_attempts > 0 ? node.max_attempts : 3;
    if (fail && fail.goto && byId.has(fail.goto) && fail.goto !== node.id && st.attempts < maxAttempts) {
      record(state, node.id, "send_back", "失败回到 " + fail.goto);
      state.cursor = fail.goto;
      await persist(store, state);
      continue;
    }
    state.status = "failed"; state.error = st.error;
    return persist(store, state);
  }
  state.status = "done"; state.endedAt = nowIso();
  record(state, "", "done", "");
  return persist(store, state);
}

function badState(def, msg) {
  return {
    id: makeRunId(), loopId: String((def && def.id) || ""), version: Number((def && def.version) || 0) || 0,
    status: "failed", error: msg, cursor: null, nodes: {}, artifacts: [], history: [{ at: nowIso(), node: "", event: "fail", detail: msg }],
    steps: 0, startedAt: nowIso(), updatedAt: nowIso(),
  };
}

/**
 * 起一条新 run。
 * @param {object} opts
 * @param {object} opts.definition  LOOP 定义（会被校验）
 * @param {object} [opts.input]     本次输入（如需求 id / 选题 id）
 * @param {object} [opts.executors] { agents:{role:fn}, scripts:{name:fn}, workdir }
 * @param {Function} [opts.gate]    async (node, state, artifacts) => {decision:"approve"|"send_back", goto?}
 * @param {object} [opts.store]     { save(state) }
 */
async function startRun(opts) {
  const o = opts || {};
  const checked = definitionModule.validateDefinition(o.definition);
  if (!checked.ok) return badState(o.definition, "invalid_definition: " + checked.errors.join("; "));
  const def = definitionModule.normalizeDefinition(o.definition);
  const state = initState(def, o.input, o.runId);
  return runFrom({ def, state, executors: o.executors, gate: o.gate, store: o.store, maxSteps: o.maxSteps });
}

/**
 * 接着一条已有的 run 继续跑（停着的 human gate 续批，或从任意节点重跑）。
 *   fromNode 指定时：该节点重置为 pending 并从它开始（之前做过的节点保留在状态里）。
 */
async function resumeRun(opts) {
  const o = opts || {};
  const checked = definitionModule.validateDefinition(o.definition);
  if (!checked.ok) return badState(o.definition, "invalid_definition: " + checked.errors.join("; "));
  const def = definitionModule.normalizeDefinition(o.definition);
  const state = o.state && typeof o.state === "object" ? cloneState(o.state) : null;
  if (!state) return badState(def, "missing_state");
  if (state.loopId && state.loopId !== def.id) return badState(def, "loop_mismatch:" + state.loopId);
  for (const n of def.nodes) {
    if (!state.nodes[n.id]) state.nodes[n.id] = { id: n.id, type: n.type, title: n.title || n.id, status: "pending", attempts: 0 };
  }
  if (typeof o.fromNode === "string" && o.fromNode) {
    if (!def.nodes.some((n) => n.id === o.fromNode)) return badState(def, "unknown_node:" + o.fromNode);
    const st = state.nodes[o.fromNode];
    st.status = "pending"; st.error = ""; st.endedAt = "";
    state.cursor = o.fromNode;
    record(state, o.fromNode, "rerun_from", "从这里重跑");
  }
  if (!state.cursor) {
    const waitingNode = def.nodes.find((n) => state.nodes[n.id] && state.nodes[n.id].status === "waiting");
    state.cursor = waitingNode ? waitingNode.id : state.cursor;
  }
  if (!state.cursor) { state.status = "done"; return persist(o.store, state); }
  return runFrom({ def, state, executors: o.executors, gate: o.gate, store: o.store, maxSteps: o.maxSteps });
}

module.exports = { startRun, resumeRun, initState, DEFAULT_MAX_STEPS };