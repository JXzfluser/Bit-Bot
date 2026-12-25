"use strict";

/**
 * Goal v1 — 「Bot 驱动的目标」不是一句 prompt，而是一个可查询对象。
 *
 * 为什么单独有这个 store：会话记录回答「说过什么」，任务板回答「这一步谁做」，
 * 但都回答不了「这个 Bot 这周到底要交付什么、凭什么算完成、卡在哪、下一步是什么」。
 * 没有这个对象，所谓自动化就退化成「每天把同一句 prompt 重放一遍」——
 * 看起来在跑，实际没有推进，也没有证据。
 *
 * 设计约束：
 *   - 一个 dataRoot 一份 goals.json；写入先写临时文件再 rename，半截 JSON 不算状态。
 *   - 「完成」必须有证据；没有证据只能 blocked/open，不能自己宣布 done。
 *   - 状态机只有 open / blocked / done 三态；done 之后不再接受 step。
 *   - 预算按「轮次 + 分钟」记，并且是硬闸：
 *       · 轮次：每次 step/block（含 Bot 用 goal 工具推进一步）记 1 轮；
 *       · 分钟：调度器派发这一轮时，用实际墙钟耗时记入 minutes_used；
 *       · 任一预算用尽后，goal_tick 不再派发，goal 工具只能把目标收成 done；
 *     预算状态随 list / north_star 一起返回，让人看得见也接得住。
 */

const fs = require("fs");
const path = require("path");

const VERSION = 1;
const TEXT_MAX = 500;
const EVIDENCE_MAX = 200;
const EVIDENCE_KEEP = 50;
const STATES = new Set(["open", "blocked", "done"]);

function nowIso(now) {
  return new Date(typeof now === "function" ? now() : Date.now()).toISOString();
}

function clip(v, max) {
  const s = String(v == null ? "" : v).trim();
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function safeId(v) {
  return String(v || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
}

function goalsPath(dataRoot) {
  return path.join(String(dataRoot || ""), "goals", "goals.json");
}

function readAll(dataRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(goalsPath(dataRoot), "utf8"));
    return Array.isArray(raw && raw.goals) ? raw.goals : [];
  } catch (_) {
    return [];
  }
}

function writeAll(dataRoot, goals) {
  const file = goalsPath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now().toString(36);
  fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, goals }, null, 2));
  fs.renameSync(tmp, file);
}

function normalizeEvidence(item) {
  const o = item || {};
  return {
    at: clip(o.at, 40) || nowIso(),
    text: clip(o.text || o.evidence, EVIDENCE_MAX),
    by: clip(o.by, 80),
  };
}

function round4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

function budgetStatus(goal) {
  const b = (goal && goal.budget) || {};
  const turnsLimit = Math.max(0, Number(b.turns) || 0);
  const turnsUsed = Math.max(0, Number(b.turns_used) || 0);
  const minutesLimit = Math.max(0, Number(b.minutes) || 0);
  const minutesUsed = round4(Math.max(0, Number(b.minutes_used) || 0));
  const turnsExhausted = turnsLimit > 0 && turnsUsed >= turnsLimit;
  const minutesExhausted = minutesLimit > 0 && minutesUsed >= minutesLimit;
  const reasons = [];
  if (turnsExhausted) reasons.push("turns");
  if (minutesExhausted) reasons.push("minutes");
  return {
    turns: { used: turnsUsed, limit: turnsLimit, exhausted: turnsExhausted },
    minutes: { used: minutesUsed, limit: minutesLimit, exhausted: minutesExhausted },
    exhausted: turnsExhausted || minutesExhausted,
    reason: reasons.join("+"),
  };
}

function normalizeGoal(raw, index, now) {
  const o = raw || {};
  const created = clip(o.created_at, 40) || nowIso(now);
  const state = STATES.has(String(o.state || "")) ? String(o.state) : "open";
  const budget = o.budget && typeof o.budget === "object" ? o.budget : {};
  return {
    id: safeId(o.id) || "g-" + (index + 1) + "-" + Date.now().toString(36),
    title: clip(o.title || o.text, 120),
    success: clip(o.success || o.done_when, TEXT_MAX),
    metric: clip(o.metric, 40),
    target: Math.max(0, Number(o.target) || 0),
    current: Math.max(0, Number(o.current) || 0),
    due: clip(o.due, 40),
    budget: {
      turns: Math.max(0, Number(budget.turns) || 0),
      minutes: Math.max(0, Number(budget.minutes) || 0),
      turns_used: Math.max(0, Number(budget.turns_used) || 0),
      minutes_used: round4(Math.max(0, Number(budget.minutes_used) || 0)),
    },
    owner_bot: clip(o.owner_bot || o.bot_id, 80),
    next_action: clip(o.next_action, TEXT_MAX),
    blocker: clip(o.blocker, TEXT_MAX),
    state,
    evidence: Array.isArray(o.evidence)
      ? o.evidence.map(normalizeEvidence).filter((e) => e.text).slice(-EVIDENCE_KEEP)
      : [],
    created_at: created,
    updated_at: clip(o.updated_at, 40) || created,
    last_tick_at: clip(o.last_tick_at, 40),
  };
}

function normalizeAll(rawList, now) {
  return (Array.isArray(rawList) ? rawList : [])
    .map((g, i) => normalizeGoal(g, i, now))
    .filter((g) => g.title);
}

function createStore(opts = {}) {
  const dataRoot = opts.dataRoot;
  if (!dataRoot) throw new Error("goal_store: dataRoot 必填");
  const now = opts.now || (() => Date.now());

  function list(filter = {}) {
    const rows = normalizeAll(readAll(dataRoot), now).filter((g) => {
      if (filter.state && g.state !== filter.state) return false;
      if (filter.owner_bot && g.owner_bot !== filter.owner_bot) return false;
      if (filter.include_done === false && g.state === "done") return false;
      return true;
    });
    /* 排序只看「离交付还有多远」：blocked 先浮上来，其次 due 近的，最后新创建的。 */
    const rank = (g) => (g.state === "blocked" ? 0 : g.state === "open" ? 1 : 2);
    rows.sort((a, b) => {
      const s = rank(a) - rank(b);
      if (s !== 0) return s;
      const da = a.due || "9999-12-31";
      const db = b.due || "9999-12-31";
      if (da !== db) return da.localeCompare(db);
      return String(b.created_at).localeCompare(String(a.created_at));
    });
    return { ok: true, goals: rows, count: rows.length };
  }

  function get(id) {
    const hit = normalizeAll(readAll(dataRoot), now).find((g) => g.id === String(id || ""));
    return hit || null;
  }

  function add(input = {}) {
    const title = clip(input.title, 120);
    if (title.length < 2) return { ok: false, error: "title_required" };
    const rows = normalizeAll(readAll(dataRoot), now);
    const dup = rows.find((g) => g.title === title && g.state !== "done");
    if (dup) return { ok: true, duplicate: true, goal: dup };
    const goal = normalizeGoal(
      {
        ...input,
        id: "g-" + now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
        state: "open",
        created_at: nowIso(now),
        updated_at: nowIso(now),
      },
      rows.length,
      now,
    );
    rows.push(goal);
    writeAll(dataRoot, rows);
    return { ok: true, goal };
  }

  function update(id, patch = {}) {
    const rows = normalizeAll(readAll(dataRoot), now);
    const i = rows.findIndex((g) => g.id === String(id || ""));
    if (i < 0) return { ok: false, error: "goal_not_found" };
    const cur = rows[i];
    if (cur.state === "done") return { ok: false, error: "goal_done" };
    /* 只合并显式传了的字段：RPC 会把一堆 undefined 一起传进来，
       直接 spread 会把原有的 success/due 抹成空。 */
    const clean = {};
    for (const k of Object.keys(patch || {})) {
      if (patch[k] !== undefined) clean[k] = patch[k];
    }
    const nextState = String(clean.state || cur.state);
    if (!STATES.has(nextState)) return { ok: false, error: "state_invalid" };
    if (nextState === "done") return { ok: false, error: "use_step_to_finish", hint: "完成要走 step，带上证据" };
    const next = normalizeGoal(
      {
        ...cur,
        ...clean,
        state: nextState,
        id: cur.id,
        created_at: cur.created_at,
        updated_at: nowIso(now),
      },
      i,
      now,
    );
    if (next.title.length < 2) return { ok: false, error: "title_required" };
    rows[i] = next;
    writeAll(dataRoot, rows);
    return { ok: true, goal: next };
  }

  /**
   * 推进一步：证据是必填项。
   * 没有证据的「我做了」不算推进 —— 这正是目标驱动和 prompt 重放的分水岭。
   */
  function step(id, input = {}) {
    const rows = normalizeAll(readAll(dataRoot), now);
    const i = rows.findIndex((g) => g.id === String(id || ""));
    if (i < 0) return { ok: false, error: "goal_not_found" };
    const cur = rows[i];
    if (cur.state === "done") return { ok: false, error: "goal_done" };
    const evidence = clip(input.evidence || input.text, EVIDENCE_MAX);
    if (evidence.length < 5) return { ok: false, error: "evidence_required", hint: "写清这一步产出了什么（≥5 字）" };
    const nextState = String(input.state || "open");
    if (!STATES.has(nextState)) return { ok: false, error: "state_invalid" };
    if (nextState === "done" && !cur.success) {
      return { ok: false, error: "success_criteria_required", hint: "目标没写「怎么算完成」，不能宣布完成" };
    }
    const budgetNow = budgetStatus(cur);
    if (budgetNow.exhausted && nextState !== "done") {
      return {
        ok: false,
        error: "budget_exhausted",
        budget: budgetNow,
        hint: "预算已用完：不能再推进一步，只能由人加预算或带证据收成 done",
      };
    }
    const at = nowIso(now);
    const next = normalizeGoal(
      {
        ...cur,
        next_action: input.next_action != null ? input.next_action : cur.next_action,
        blocker: nextState === "blocked" ? (input.blocker || cur.blocker || evidence) : "",
        state: nextState,
        current: Math.max(0, Number(input.current) || cur.current),
        budget: { ...cur.budget, turns_used: (Number(cur.budget.turns_used) || 0) + 1 },
        evidence: cur.evidence.concat([{ at, text: evidence, by: input.by || "" }]),
        last_tick_at: at,
        updated_at: at,
      },
      i,
      now,
    );
    rows[i] = next;
    writeAll(dataRoot, rows);
    return { ok: true, goal: next };
  }

  function block(id, input = {}) {
    return step(id, {
      evidence: clip(input.reason || input.evidence, EVIDENCE_MAX),
      blocker: clip(input.need || input.reason, TEXT_MAX),
      state: "blocked",
      next_action: input.next_action || "",
      by: input.by || "",
    });
  }

  /** 派发前落 last_tick_at：即使这一轮失败/超时，今天也不会被重复派发。 */
  function markTick(id, at) {
    const rows = normalizeAll(readAll(dataRoot), now);
    const i = rows.findIndex((g) => g.id === String(id || ""));
    if (i < 0) return { ok: false, error: "goal_not_found" };
    const cur = rows[i];
    if (cur.state === "done") return { ok: false, error: "goal_done" };
    const atIso = at ? clip(at, 40) : nowIso(now);
    const next = { ...cur, last_tick_at: atIso, updated_at: atIso };
    rows[i] = next;
    writeAll(dataRoot, rows);
    return { ok: true, goal: next };
  }

  /** 派发结束后记这一轮的墙钟耗时（分钟）；不替代 step 的轮次记账。 */
  function recordElapsed(id, elapsedMs) {
    const ms = Math.max(0, Number(elapsedMs) || 0);
    const rows = normalizeAll(readAll(dataRoot), now);
    const i = rows.findIndex((g) => g.id === String(id || ""));
    if (i < 0) return { ok: false, error: "goal_not_found" };
    const cur = rows[i];
    const next = normalizeGoal(
      {
        ...cur,
        budget: {
          ...cur.budget,
          minutes_used: round4((Number(cur.budget.minutes_used) || 0) + ms / 60000),
        },
        updated_at: nowIso(now),
      },
      i,
      now,
    );
    rows[i] = next;
    writeAll(dataRoot, rows);
    return { ok: true, goal: next };
  }

  return {
    list,
    get,
    add,
    update,
    step,
    block,
    markTick,
    recordElapsed,
    budgetStatus,
    paths: { file: goalsPath(dataRoot) },
  };
}

module.exports = { createGoalStore: createStore, goalBudgetStatus: budgetStatus, VERSION };
