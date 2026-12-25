"use strict";

/**
 * 需求对象（requirement，第 344 轮）—— goal 之上的「要交付什么」。
 *
 * goal 回答「这个 Bot 这周要达成什么」；requirement 回答「这一件东西从提出到交付，
 * 走了哪条 LOOP、跑了几条 run、产出了什么、花了多少步」。LoopForge 里 requirement
 * 贯穿 chat 与 LOOP，并计入交付 / 成本报表；这里先落最小的那一层：
 *   - 一份 data/loops/requirements.json（写入先写临时文件再 rename）；
 *   - attachRun 把一条 run 的结果（状态 / 产物 / 步数 / 审批轮次）汇总回需求；
 *   - 状态的唯一事实来源是 run：run 停在 gate → 需求是 waiting；run 失败 → failed。
 *
 * 不读 data 之外的目录，不发网络请求。
 */

const fs = require("fs");
const path = require("path");

const VERSION = 1;
const STATES = new Set(["open", "running", "waiting", "done", "failed"]);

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

function requirementsPath(dataRoot) {
  return path.join(String(dataRoot || ""), "loops", "requirements.json");
}

function readAll(dataRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(requirementsPath(dataRoot), "utf8"));
    return Array.isArray(raw && raw.requirements) ? raw.requirements : [];
  } catch (_) {
    return [];
  }
}

function writeAll(dataRoot, requirements) {
  const file = requirementsPath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now().toString(36);
  fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, requirements }, null, 2));
  fs.renameSync(tmp, file);
}

/** run 状态 → 需求状态；只认 runner 的四种 status。 */
function stateFromRun(status) {
  const s = String(status || "");
  if (s === "running") return "running";
  if (s === "waiting") return "waiting";
  if (s === "done") return "done";
  if (s === "failed") return "failed";
  return "open";
}

function summarizeRun(run) {
  const nodes = (run && run.nodes) || {};
  const waitingNode = Object.keys(nodes).find((k) => nodes[k] && nodes[k].status === "waiting");
  const failedNode = Object.keys(nodes).find((k) => nodes[k] && nodes[k].status === "failed");
  return {
    runId: String(run.id || ""),
    status: String(run.status || "unknown"),
    loopId: String(run.loopId || ""),
    cursor: run.cursor || null,
    waitingNode: waitingNode || null,
    failedNode: failedNode || null,
    error: clip(run.error, 200),
    steps: Math.max(0, Number(run.steps) || 0),
    startedAt: run.startedAt || "",
    updatedAt: run.updatedAt || "",
  };
}

function gateRoundsOf(run) {
  const h = Array.isArray(run && run.history) ? run.history : [];
  let n = 0;
  for (const e of h) if (e && (e.event === "approve" || e.event === "send_back")) n += 1;
  return n;
}

function collectArtifacts(run) {
  const arts = Array.isArray(run && run.artifacts) ? run.artifacts : [];
  return arts.map((a) => ({
    runId: String(run.id || ""),
    node: String((a && a.node) || ""),
    name: String((a && a.name) || "产物"),
    path: String((a && a.path) || ""),
    kind: String((a && a.kind) || "file"),
  }));
}

function costOf(runs, artifacts) {
  let steps = 0;
  let gateRounds = 0;
  for (const r of runs) {
    steps += Math.max(0, Number(r.steps) || 0);
    gateRounds += Math.max(0, Number(r.gateRounds) || 0);
  }
  return { runs: runs.length, steps, gateRounds, artifacts: artifacts.length };
}

function normalizeRequirement(raw, now) {
  const o = raw || {};
  const at = nowIso(now);
  const runs = Array.isArray(o.runs) ? o.runs : [];
  const artifacts = Array.isArray(o.artifacts) ? o.artifacts : [];
  return {
    id: safeId(o.id),
    title: clip(o.title, 160),
    source: clip(o.source, 40) || "chat",
    loopId: clip(o.loopId, 80),
    loopVersion: Math.max(0, Number(o.loopVersion) || 0),
    state: STATES.has(String(o.state || "")) ? String(o.state) : "open",
    input: o.input && typeof o.input === "object" ? o.input : {},
    currentRunId: clip(o.currentRunId, 120),
    runs,
    artifacts,
    cost: costOf(runs, artifacts),
    createdAt: clip(o.createdAt, 40) || at,
    updatedAt: clip(o.updatedAt, 40) || at,
  };
}

/**
 * 新建一条需求。
 * @returns {{ok:boolean, requirement?:object, error?:string}}
 */
function createRequirement(opts) {
  const o = opts || {};
  const dataRoot = o.dataRoot;
  const title = clip(o.title, 160);
  if (title.length < 2) return { ok: false, error: "title_required" };
  const loopId = clip(o.loopId, 80);
  if (!loopId) return { ok: false, error: "loopId_required" };
  const rows = readAll(dataRoot);
  const at = nowIso(o.now);
  const req = normalizeRequirement(
    {
      id: "rq-" + Date.parse(at).toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      title,
      source: o.source || "chat",
      loopId,
      loopVersion: o.loopVersion || 0,
      input: o.input || {},
      createdAt: at,
      updatedAt: at,
    },
    o.now,
  );
  rows.push(req);
  writeAll(dataRoot, rows);
  return { ok: true, requirement: req };
}

function listRequirements(dataRoot, filter) {
  const f = filter || {};
  const rows = readAll(dataRoot).map((r) => normalizeRequirement(r));
  const out = f.state ? rows.filter((r) => r.state === f.state) : rows;
  out.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  return out;
}

function getRequirement(dataRoot, id) {
  return listRequirements(dataRoot).find((r) => r.id === String(id || "")) || null;
}

/**
 * 把一条 run 的最新状态挂回需求：状态、结果摘要、产物、成本一起更新。
 * 同一 runId 重复 attach 是幂等的（覆盖那一条摘要，产物按 runId+node+path 去重）。
 * @returns {{ok:boolean, requirement?:object, error?:string}}
 */
function attachRun(opts) {
  const o = opts || {};
  const dataRoot = o.dataRoot;
  const run = o.run;
  if (!run || !run.id) return { ok: false, error: "run_required" };
  const rows = readAll(dataRoot).map((r) => normalizeRequirement(r));
  const i = rows.findIndex((r) => r.id === String(o.requirementId || ""));
  if (i < 0) return { ok: false, error: "requirement_not_found" };
  const cur = rows[i];
  const summary = Object.assign(summarizeRun(run), { gateRounds: gateRoundsOf(run) });

  const runs = cur.runs.filter((r) => r.runId !== summary.runId).concat([summary]);
  const seen = new Set();
  const artifacts = [];
  for (const a of cur.artifacts) {
    const key = a.runId + "|" + a.node + "|" + a.path;
    if (seen.has(key)) continue;
    seen.add(key);
    artifacts.push(a);
  }
  for (const a of collectArtifacts(run)) {
    const key = a.runId + "|" + a.node + "|" + a.path;
    if (seen.has(key)) continue;
    seen.add(key);
    artifacts.push(a);
  }

  const next = normalizeRequirement(
    {
      ...cur,
      state: stateFromRun(run.status),
      currentRunId: summary.runId,
      runs,
      artifacts,
      updatedAt: nowIso(o.now),
    },
    o.now,
  );
  rows[i] = next;
  writeAll(dataRoot, rows);
  return { ok: true, requirement: next };
}

module.exports = {
  createRequirement,
  getRequirement,
  listRequirements,
  attachRun,
  requirementsPath,
  stateFromRun,
  summarizeRun,
  VERSION,
};