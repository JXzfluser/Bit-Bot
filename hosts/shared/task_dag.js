"use strict";

/**
 * Task DAG v0 — 群任务不是“一轮汇总”，是一张有依赖、有 owner、有状态的图。
 *
 * 约束：
 *   - 节点依赖必须在图里存在，且不能成环；
 *   - 依赖没 done，下游不能 start，更不能 done；
 *   - 交付物评审 blocked 的节点只能是 blocked，不能算 done；
 *   - 同一 task_sig 重跑复用原 DAG，不把已完成节点重置成 pending；
 *   - 每次状态变化追加一条 room event，事件总线不覆盖历史。
 *
 * 存储：
 *   data/dags/<room_id>/<dag_id>.json
 *   data/rooms/<room_id>/events.jsonl
 */

const fs = require("fs");
const path = require("path");
const p0 = require("./p0_security");

const VERSION = 1;
const MAX_NODES = 50;
const MAX_HISTORY = 200;
const STATUSES = ["pending", "running", "done", "failed", "blocked"];

function nowIso() { return new Date().toISOString(); }

function safeId(value, fallback) {
  const id = String(value || "").trim().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return id || fallback;
}

function dagDir(dataRoot, roomId) {
  return path.join(String(dataRoot || "."), "dags", safeId(roomId, "room"));
}
function dagFile(dataRoot, roomId, dagId) {
  return path.join(dagDir(dataRoot, roomId), safeId(dagId, "dag") + ".json");
}
function eventFile(dataRoot, roomId) {
  return path.join(String(dataRoot || "."), "rooms", safeId(roomId, "room"), "events.jsonl");
}

function scrub(value) {
  try {
    // 事件里既有字段也有自由文本；先 JSON 序列化走 scrubSecrets，
    // 再把已知 key 的深扫补上，避免自由文本里的 key 漏网。
    const text = p0.scrubSecrets(JSON.stringify(value));
    return p0.scrubDeep(JSON.parse(text));
  } catch (_) { return value; }
}

function appendEvent(dataRoot, roomId, event) {
  const row = scrub(Object.assign({
    version: VERSION,
    at: nowIso(),
    room_id: String(roomId || ""),
  }, event || {}));
  const file = eventFile(dataRoot, roomId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(row) + "\n", "utf8");
  return row;
}

function readEvents(dataRoot, roomId, opts) {
  const o = opts || {};
  const file = eventFile(dataRoot, roomId);
  if (!fs.existsSync(file)) return { ok: true, events: [] };
  const limit = Math.max(0, Number(o.limit || 0));
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const out = [];
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    try {
      const row = JSON.parse(s);
      if (o.kind && row.kind !== o.kind) continue;
      if (o.dag_id && row.dag_id !== o.dag_id) continue;
      out.push(row);
    } catch (_) { /* skip bad line */ }
  }
  return { ok: true, events: limit > 0 ? out.slice(-limit) : out };
}

function readDag(dataRoot, roomId, dagId) {
  try {
    const raw = fs.readFileSync(dagFile(dataRoot, roomId, dagId), "utf8");
    const dag = JSON.parse(raw);
    if (!dag || dag.version !== VERSION) return null;
    return dag;
  } catch (_) { return null; }
}

function writeDag(dataRoot, dag) {
  const file = dagFile(dataRoot, dag.room_id, dag.dag_id);
  const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(dag, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return file;
}

function validateGraph(nodes) {
  if (!Array.isArray(nodes) || !nodes.length) return { ok: false, error: "nodes_required" };
  if (nodes.length > MAX_NODES) return { ok: false, error: "too_many_nodes" };
  const ids = [];
  const map = {};
  for (const n of nodes) {
    if (!n || typeof n !== "object") return { ok: false, error: "bad_node" };
    const id = safeId(n.id, "");
    if (!id) return { ok: false, error: "node_id_required" };
    if (map[id]) return { ok: false, error: "duplicate_node", id };
    map[id] = { id, title: String(n.title || id).slice(0, 200), owner_bot: String(n.owner_bot || ""), depends_on: Array.isArray(n.depends_on) ? n.depends_on.map((d) => safeId(d, "")).filter(Boolean) : [] };
    ids.push(id);
  }
  for (const id of ids) {
    for (const dep of map[id].depends_on) {
      if (!map[dep]) return { ok: false, error: "missing_dependency", id, dependency: dep };
      if (dep === id) return { ok: false, error: "self_dependency", id };
    }
  }
  // Cycle detection: DFS colors.
  const colors = {};
  const visit = (id) => {
    if (colors[id] === 1) return false;
    if (colors[id] === 2) return true;
    colors[id] = 1;
    for (const dep of map[id].depends_on) if (!visit(dep)) return false;
    colors[id] = 2;
    return true;
  };
  for (const id of ids) if (!visit(id)) return { ok: false, error: "cycle_detected", id };
  return { ok: true, nodes: ids.map((id) => map[id]) };
}

function createDag(dataRoot, roomId, opts) {
  if (!dataRoot) return { ok: false, error: "data_root_required" };
  const o = opts || {};
  const dagId = safeId(o.dag_id || o.dagId || "dag-" + Date.now().toString(36), "dag");
  const existing = readDag(dataRoot, roomId, dagId);
  if (existing && !o.force) {
    if (o.task_sig && existing.task_sig && String(existing.task_sig) !== String(o.task_sig)) {
      return { ok: false, error: "dag_task_sig_conflict", existing_task_sig: existing.task_sig };
    }
    return { ok: true, dag: existing, existing: true };
  }
  const graph = validateGraph(o.nodes);
  if (!graph.ok) return graph;
  const at = nowIso();
  const nodes = graph.nodes.map((n) => ({
    id: n.id,
    title: n.title,
    owner_bot: n.owner_bot,
    depends_on: n.depends_on,
    status: "pending",
    artifact_id: "",
    artifact_review: "none",
    note: "",
    attempts: 0,
    started_at: "",
    ended_at: "",
    updated_at: at,
  }));
  const dag = {
    version: VERSION,
    dag_id: dagId,
    room_id: String(roomId || ""),
    task_sig: String(o.task_sig || ""),
    title: String(o.title || "").slice(0, 300),
    created_at: at,
    updated_at: at,
    nodes,
  };
  try {
    writeDag(dataRoot, dag);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
  appendEvent(dataRoot, roomId, { kind: "dag.created", dag_id: dagId, task_sig: dag.task_sig, node_count: nodes.length });
  return { ok: true, dag, existing: false };
}

function nodesById(dag) {
  const m = {};
  for (const n of dag.nodes) m[n.id] = n;
  return m;
}

function dependenciesDone(dag, node) {
  const m = nodesById(dag);
  for (const dep of node.depends_on) {
    const d = m[dep];
    if (!d || d.status !== "done") return { ok: false, dependency: dep, status: d ? d.status : "missing" };
  }
  return { ok: true };
}

function startNode(dataRoot, roomId, dagId, nodeId) {
  const dag = readDag(dataRoot, roomId, dagId);
  if (!dag) return { ok: false, error: "dag_not_found" };
  const node = nodesById(dag)[nodeId];
  if (!node) return { ok: false, error: "node_not_found" };
  if (node.status !== "pending" && node.status !== "failed" && node.status !== "blocked") {
    return { ok: false, error: "node_not_startable", status: node.status };
  }
  const deps = dependenciesDone(dag, node);
  if (!deps.ok) return { ok: false, error: "dependency_not_done", dependency: deps.dependency, status: deps.status };
  node.status = "running";
  node.attempts += 1;
  node.started_at = nowIso();
  node.ended_at = "";
  node.updated_at = node.started_at;
  dag.updated_at = node.updated_at;
  writeDag(dataRoot, dag);
  appendEvent(dataRoot, roomId, { kind: "node.started", dag_id: dagId, node_id: node.id, owner_bot: node.owner_bot, attempts: node.attempts });
  return { ok: true, dag, node };
}

function completeNode(dataRoot, roomId, dagId, nodeId, opts) {
  const o = opts || {};
  const dag = readDag(dataRoot, roomId, dagId);
  if (!dag) return { ok: false, error: "dag_not_found" };
  const node = nodesById(dag)[nodeId];
  if (!node) return { ok: false, error: "node_not_found" };
  if (node.status !== "running") return { ok: false, error: "node_not_running", status: node.status };
  const deps = dependenciesDone(dag, node);
  if (!deps.ok) return { ok: false, error: "dependency_not_done", dependency: deps.dependency, status: deps.status };
  const at = nowIso();
  node.artifact_id = String(o.artifact_id || node.artifact_id || "");
  node.artifact_review = String(o.artifact_review || node.artifact_review || "none");
  node.note = String(o.note || "").slice(0, 500);
  node.ended_at = at;
  node.updated_at = at;
  if (o.ok === false) node.status = "failed";
  else if (node.artifact_review === "blocked") node.status = "blocked";
  else node.status = "done";
  dag.updated_at = at;
  writeDag(dataRoot, dag);
  appendEvent(dataRoot, roomId, {
    kind: "node." + node.status,
    dag_id: dagId,
    node_id: node.id,
    owner_bot: node.owner_bot,
    artifact_id: node.artifact_id,
    artifact_review: node.artifact_review,
  });
  return { ok: true, dag, node };
}

function retryNode(dataRoot, roomId, dagId, nodeId) {
  const dag = readDag(dataRoot, roomId, dagId);
  if (!dag) return { ok: false, error: "dag_not_found" };
  const node = nodesById(dag)[nodeId];
  if (!node) return { ok: false, error: "node_not_found" };
  if (node.status !== "failed" && node.status !== "blocked") {
    return { ok: false, error: "node_not_retryable", status: node.status };
  }
  node.status = "pending";
  node.artifact_id = "";
  node.artifact_review = "none";
  node.note = "";
  node.updated_at = nowIso();
  dag.updated_at = node.updated_at;
  writeDag(dataRoot, dag);
  appendEvent(dataRoot, roomId, { kind: "node.retry", dag_id: dagId, node_id: node.id, attempts: node.attempts });
  return { ok: true, dag, node };
}

/**
 * 把一轮群 relay 落成 DAG：每个 hop 一个节点，前一个完成才让后一个开始。
 * 同一 task_sig 复用原 DAG；重跑不会把已完成的节点重置。
 */
function recordRelayDag(dataRoot, roomId, opts) {
  const o = opts || {};
  const relay = Array.isArray(o.relay) ? o.relay.filter((h) => h && (h.name || h.bot_id)) : [];
  const taskSig = String(o.task_sig || "").trim();
  if (!taskSig || !relay.length) return { ok: false, error: "relay_or_task_sig_required" };
  const nodes = relay.map((h, i) => ({
    id: "hop-" + (i + 1) + "-" + safeId(h.bot_id || h.name, "bot"),
    title: String(h.name || h.bot_id || ("hop " + (i + 1))),
    owner_bot: String(h.bot_id || ""),
    depends_on: i === 0 ? [] : ["hop-" + i + "-" + safeId(relay[i - 1].bot_id || relay[i - 1].name, "bot")],
  }));
  const dagId = "dag-" + safeId(taskSig, "task");
  const created = createDag(dataRoot, roomId, { dag_id: dagId, task_sig: taskSig, title: taskSig, nodes });
  if (!created.ok) return created;
  if (created.existing) return Object.assign({ ok: true, existing: true }, getDag(dataRoot, roomId, dagId));
  for (let i = 0; i < created.dag.nodes.length; i++) {
    const node = created.dag.nodes[i];
    const hop = relay[i];
    const started = startNode(dataRoot, roomId, dagId, node.id);
    if (!started.ok) return started;
    const review = (i === relay.length - 1 && o.artifact_review) ? String(o.artifact_review) : "none";
    const done = completeNode(dataRoot, roomId, dagId, node.id, {
      ok: hop.ok !== false,
      artifact_id: i === relay.length - 1 ? String(o.artifact_id || "") : "",
      artifact_review: review,
      note: String(hop.summary || "").slice(0, 200),
    });
    if (!done.ok) return done;
  }
  return Object.assign({ ok: true, existing: false }, getDag(dataRoot, roomId, dagId));
}

/**
 * 评审结果回写 DAG：final_report 落图时最后一步可能是 blocked；
 * 之后 reviewer 通过，这一步必须变 done，下游才可能继续。否则界面
 * 会同时显示“artifact 已通过 / 任务图仍阻塞”，那就是两个真相。
 */
function syncArtifactReview(dataRoot, roomId, artifactId, reviewState) {
  const artifact = String(artifactId || "").trim();
  const state = String(reviewState || "").trim();
  if (!artifact) return { ok: false, error: "artifact_id_required" };
  if (!["approved", "blocked", "pending", "none"].includes(state)) {
    return { ok: false, error: "unknown_review_state", state };
  }
  const dir = dagDir(dataRoot, roomId);
  if (!fs.existsSync(dir)) return { ok: true, updated: 0 };
  let updated = 0;
  const changed = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
    const dag = readDag(dataRoot, roomId, ent.name.slice(0, -5));
    if (!dag) continue;
    let dirty = false;
    for (const node of dag.nodes || []) {
      if (!node || String(node.artifact_id || "") !== artifact) continue;
      const beforeStatus = node.status;
      const beforeReview = String(node.artifact_review || "none");
      let statusChanged = false;
      node.artifact_review = state;
      /* 评审状态变了就必须落盘 —— 以前 only 在 blocked→done 时写，
         done 节点从 pending→approved 会永远停在 pending。 */
      if (state === "approved") {
        if (beforeStatus !== "done") {
          node.status = "done";
          node.ended_at = nowIso();
          statusChanged = true;
        }
      } else if (state === "blocked") {
        if (beforeStatus !== "failed" && beforeStatus !== "blocked") {
          node.status = "blocked";
          node.ended_at = nowIso();
          statusChanged = true;
        }
      }
      node.updated_at = nowIso();
      if (beforeReview !== state || statusChanged) {
        dirty = true;
        updated += 1;
        changed.push(dag.dag_id + ":" + node.id);
        appendEvent(dataRoot, roomId, {
          kind: "node.artifact_review", dag_id: dag.dag_id, node_id: node.id,
          artifact_id: artifact, review: state, from_status: beforeStatus, to_status: node.status,
        });
      }
    }
    if (dirty) writeDag(dataRoot, dag);
  }
  return { ok: true, updated, changed };
}

function readyNodes(dag) {
  const pending = [];
  const blockedByDeps = [];
  for (const n of dag.nodes) {
    if (n.status !== "pending") continue;
    const deps = dependenciesDone(dag, n);
    if (deps.ok) pending.push(n.id);
    else blockedByDeps.push({ id: n.id, dependency: deps.dependency, status: deps.status });
  }
  return { ready: pending, blocked_by_dependencies: blockedByDeps };
}

function getDag(dataRoot, roomId, dagId) {
  const dag = readDag(dataRoot, roomId, dagId);
  if (!dag) return { ok: false, error: "dag_not_found" };
  const ready = readyNodes(dag);
  return { ok: true, dag, ready: ready.ready, blocked_by_dependencies: ready.blocked_by_dependencies };
}

function listDags(dataRoot, roomId) {
  const dir = dagDir(dataRoot, roomId);
  if (!fs.existsSync(dir)) return { ok: true, dags: [] };
  const dags = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
    const dag = readDag(dataRoot, roomId, ent.name.slice(0, -5));
    if (!dag) continue;
    dags.push({
      dag_id: dag.dag_id,
      task_sig: dag.task_sig,
      title: dag.title,
      nodes: dag.nodes.length,
      done: dag.nodes.filter((n) => n.status === "done").length,
      failed: dag.nodes.filter((n) => n.status === "failed").length,
      blocked: dag.nodes.filter((n) => n.status === "blocked").length,
      updated_at: dag.updated_at,
    });
  }
  return { ok: true, dags: dags.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))) };
}

module.exports = {
  VERSION,
  STATUSES,
  createDag,
  startNode,
  completeNode,
  retryNode,
  getDag,
  listDags,
  readEvents,
  appendEvent,
  recordRelayDag,
  syncArtifactReview,
  validateGraph,
};
