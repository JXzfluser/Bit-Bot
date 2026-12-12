"use strict";

/**
 * Artifact Graph v0 — 交付物的一等公民。
 *
 * 群聊里的 final_report 只是「这一轮最后说了什么」；Artifact 是「团队到底交付了什么」。
 * 它必须有：id、类型、owner、版本、来源、内容 hash、评审状态、权限、成本。
 *
 * 设计约束：
 *   - 版本不可变：每次 addVersion 都追加，不覆盖旧内容；回滚也是追加。
 *   - 评审是门，不是标签：有 blocking 时不能 approved。
 *   - 内容只是 artifact 的一部分；文件路径/URL 走 source_refs，不把大文件塞进索引。
 *   - 存储按 room 分目录，A/B 的产物不会串。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { scrubDeep } = require("./p0_security");

const VERSION = 1;
const TEXT_MAX = 200000;
const LIST_MAX = 500;
const REVIEW_STATES = new Set(["none", "pending", "approved", "blocked"]);

function nowIso() { return new Date().toISOString(); }

function safeId(value, fallback) {
  const id = String(value || "").trim().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100);
  return id || fallback;
}

function safeText(value, max) {
  if (value == null) return "";
  const text = String(value);
  const clipped = text.length > max ? text.slice(0, max) + "…" : text;
  try { return scrubDeep(clipped); } catch (_) { return clipped; }
}

function hashContent(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function roomDir(dataRoot, roomId) {
  return path.join(String(dataRoot || ""), "artifacts", safeId(roomId, "dm"));
}

function artifactPath(dataRoot, roomId, artifactId) {
  return path.join(roomDir(dataRoot, roomId), safeId(artifactId, "artifact") + ".json");
}

function normalizeSourceRef(ref) {
  const o = ref || {};
  return {
    kind: safeText(o.kind || o.type || "unknown", 40),
    id: safeText(o.id || "", 160),
    url: safeText(o.url || "", 500),
    path: safeText(o.path || "", 500),
  };
}

function normalizeVersion(v, index) {
  const o = v || {};
  const text = safeText(o.text || o.content || "", TEXT_MAX);
  const explicitHash = safeText(o.content_hash || "", 80);
  return {
    version: Number(o.version || index + 1) || index + 1,
    at: safeText(o.at || "", 80) || nowIso(),
    by: safeText(o.by || o.owner_bot || "", 120),
    content_hash: explicitHash || hashContent(text),
    text,
    path: safeText(o.path || "", 500),
    source_refs: Array.isArray(o.source_refs) ? o.source_refs.map(normalizeSourceRef).slice(0, 32) : [],
    note: safeText(o.note || "", 400),
  };
}

function normalizeReview(review) {
  const o = review || {};
  return {
    state: REVIEW_STATES.has(String(o.state || "")) ? String(o.state) : "none",
    reviewer: safeText(o.reviewer || "", 120),
    at: safeText(o.at || "", 80),
    blocking: Array.isArray(o.blocking) ? o.blocking.map((x) => safeText(x, 400)).filter(Boolean).slice(0, 32) : [],
    suggestions: Array.isArray(o.suggestions) ? o.suggestions.map((x) => safeText(x, 400)).filter(Boolean).slice(0, 32) : [],
  };
}

function normalizeArtifact(raw) {
  const o = raw || {};
  const versions = Array.isArray(o.versions) ? o.versions.map(normalizeVersion) : [];
  return {
    version: VERSION,
    artifact_id: safeText(o.artifact_id || o.id || "", 120),
    type: safeText(o.type || "text/markdown", 80),
    title: safeText(o.title || "", 240),
    room_id: safeText(o.room_id || "", 120),
    task_sig: safeText(o.task_sig || "", 160),
    owner_bot: safeText(o.owner_bot || o.owner || "", 120),
    versions,
    current_version: versions.length ? versions[versions.length - 1].version : 0,
    review: normalizeReview(o.review),
    permissions: {
      read: Array.isArray(o.permissions && o.permissions.read) ? o.permissions.read.map((x) => safeText(x, 120)).slice(0, 32) : [],
      write: Array.isArray(o.permissions && o.permissions.write) ? o.permissions.write.map((x) => safeText(x, 120)).slice(0, 32) : [],
    },
    cost: {
      tokens_in: Number((o.cost && o.cost.tokens_in) || 0) || 0,
      tokens_out: Number((o.cost && o.cost.tokens_out) || 0) || 0,
      usd: Number((o.cost && o.cost.usd) || 0) || 0,
    },
    created_at: safeText(o.created_at || "", 80) || nowIso(),
    updated_at: safeText(o.updated_at || "", 80) || nowIso(),
  };
}

function readArtifact(dataRoot, roomId, artifactId) {
  try {
    const file = artifactPath(dataRoot, roomId, artifactId);
    if (!fs.existsSync(file)) return null;
    return normalizeArtifact(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (_) {
    return null;
  }
}

function writeArtifact(dataRoot, roomId, artifact) {
  const normalized = normalizeArtifact(artifact);
  normalized.updated_at = nowIso();
  const file = artifactPath(dataRoot, roomId, normalized.artifact_id);
  const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return { ok: true, artifact: normalized, path: file };
}

function createArtifact(dataRoot, roomId, opts) {
  const o = opts || {};
  const artifactId = safeId(o.artifact_id || o.artifactId || o.id, "artifact-" + Date.now().toString(36));
  if (!String(o.title || "").trim()) return { ok: false, error: "title_required" };
  if (readArtifact(dataRoot, roomId, artifactId)) return { ok: false, error: "artifact_exists" };
  const artifact = normalizeArtifact({
    artifact_id: artifactId,
    type: o.type,
    title: o.title,
    room_id: roomId,
    task_sig: o.task_sig,
    owner_bot: o.owner_bot,
    versions: [{
      version: 1,
      at: nowIso(),
      by: o.owner_bot,
      text: o.text || "",
      path: o.path || "",
      source_refs: o.source_refs || [],
      note: o.note || "created",
    }],
    review: o.review,
    permissions: o.permissions,
    cost: o.cost,
  });
  const saved = writeArtifact(dataRoot, roomId, artifact);
  return saved.ok ? { ...saved, mode: "artifact_graph_v0" } : saved;
}

function addVersion(dataRoot, roomId, artifactId, opts) {
  const o = opts || {};
  const current = readArtifact(dataRoot, roomId, artifactId);
  if (!current) return { ok: false, error: "artifact_not_found" };
  const next = normalizeVersion({
    version: current.current_version + 1,
    at: nowIso(),
    by: o.by || o.owner_bot,
    text: o.text || "",
    path: o.path || "",
    source_refs: o.source_refs || [],
    note: o.note || "",
  }, current.versions.length);
  current.versions.push(next);
  current.current_version = next.version;
  current.review = normalizeReview({ state: "pending", reviewer: "", at: nowIso(), blocking: [], suggestions: [] });
  const saved = writeArtifact(dataRoot, roomId, current);
  return saved.ok ? { ...saved, version: next, mode: "artifact_graph_v0" } : saved;
}

function reviewArtifact(dataRoot, roomId, artifactId, review) {
  const current = readArtifact(dataRoot, roomId, artifactId);
  if (!current) return { ok: false, error: "artifact_not_found" };
  const next = normalizeReview(review);
  if (next.state === "approved" && next.blocking.length) {
    return { ok: false, error: "blocking_review_cannot_approve", blocking: next.blocking };
  }
  current.review = next;
  const saved = writeArtifact(dataRoot, roomId, current);
  return saved.ok ? { ...saved, mode: "artifact_graph_v0" } : saved;
}

function rollbackArtifact(dataRoot, roomId, artifactId, targetVersion, opts) {
  const o = opts || {};
  const current = readArtifact(dataRoot, roomId, artifactId);
  if (!current) return { ok: false, error: "artifact_not_found" };
  const target = current.versions.find((v) => Number(v.version) === Number(targetVersion));
  if (!target) return { ok: false, error: "version_not_found" };
  const next = normalizeVersion({
    version: current.current_version + 1,
    at: nowIso(),
    by: o.by || "system",
    text: target.text,
    path: target.path,
    source_refs: target.source_refs,
    note: "rollback to v" + target.version,
  }, current.versions.length);
  current.versions.push(next);
  current.current_version = next.version;
  current.review = normalizeReview({ state: "pending", at: nowIso() });
  const saved = writeArtifact(dataRoot, roomId, current);
  return saved.ok ? { ...saved, version: next, mode: "artifact_graph_v0" } : saved;
}

function listArtifacts(dataRoot, roomId) {
  const dir = roomDir(dataRoot, roomId);
  let names;
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d && d.isFile() && d.name.endsWith(".json"))
      .map((d) => d.name)
      .slice(0, LIST_MAX);
  } catch (_) {
    return [];
  }
  return names
    .map((name) => {
      try { return normalizeArtifact(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"))); } catch (_) { return null; }
    })
    .filter(Boolean);
}

function summarizeArtifacts(list) {
  const rows = Array.isArray(list) ? list : [];
  const byReview = {};
  let totalCost = 0;
  for (const a of rows) {
    const st = (a && a.review && a.review.state) || "none";
    byReview[st] = (byReview[st] || 0) + 1;
    totalCost += Number((a && a.cost && a.cost.usd) || 0);
  }
  return { total: rows.length, by_review: byReview, usd: Number(totalCost.toFixed(6)) };
}

/* 汇报卡只拿生成审计所需的字段：版本、评审状态、来源工位。
   来源工位只认当前版本里的 `workspace` ref（`bot_id/workspace_id`），
   不从正文猜路径，也不把 dataRoot 带到渲染层。 */
function reportView(raw) {
  const a = normalizeArtifact(raw);
  const current = (Array.isArray(a.versions) ? a.versions : []).find(
    (v) => Number(v.version) === Number(a.current_version),
  ) || (Array.isArray(a.versions) ? a.versions[a.versions.length - 1] : null) || {};
  const refs = Array.isArray(current.source_refs) ? current.source_refs : [];
  const workspace = refs.find((ref) => ref && String(ref.kind || "") === "workspace" && String(ref.id || "").includes("/"));
  return {
    id: a.artifact_id,
    version: a.current_version,
    review: a.review.state,
    owner_bot: a.owner_bot || "",
    source_workspace: workspace ? String(workspace.id) : "",
  };
}

module.exports = {
  VERSION,
  hashContent,
  artifactPath,
  createArtifact,
  addVersion,
  getArtifact: readArtifact,
  reviewArtifact,
  rollbackArtifact,
  listArtifacts,
  summarizeArtifacts,
  reportView,
};
