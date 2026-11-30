"use strict";

/**
 * AgentWorkspace v0 — Bot Station 的物理层。
 *
 * 每个 Bot 的每个工位是一个真实目录：`data/workspaces/<bot_id>/<workspace_id>`。
 * 它解决的不是“再存一份聊天记录”，而是：
 *   - A/B 的产物不互相覆盖；
 *   - 一个任务可以有独立工位，评审者可以只读同一份产物；
 *   - 路径作用域是硬边界，`../` 和绝对路径都出不去。
 *
 * 这不是 sandbox。真正的 sandbox（进程、网络、资源）仍由 Host 的 shell/box 负责；
 * 这里只做文件工位的命名、隔离、原子写与元数据。
 */

const fs = require("fs");
const path = require("path");
const state = require("./agent_state");

const VERSION = 1;
const FILE_MAX = 512 * 1024;
const LIST_MAX = 200;

function nowIso() { return new Date().toISOString(); }

function safeId(value, fallback) {
  const id = String(value || "").trim().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return id || fallback;
}

function botRoot(dataRoot, botId) {
  return path.join(String(dataRoot || ""), "workspaces", safeId(botId, "bot"));
}

function workspaceRoot(dataRoot, botId, workspaceId) {
  return path.join(botRoot(dataRoot, botId), safeId(workspaceId, "default"));
}

function metaPath(dataRoot, botId, workspaceId) {
  return path.join(workspaceRoot(dataRoot, botId, workspaceId), "meta.json");
}

function normalizeMode(value) {
  return String(value || "").toLowerCase() === "ro" ? "ro" : "rw";
}

function normalizeRel(rel) {
  const raw = String(rel == null ? "" : rel).replace(/\\/g, "/").trim();
  if (!raw || raw === "." || raw.startsWith("/")) return "";
  const clean = path.posix.normalize(raw);
  if (clean === "." || clean.startsWith("../") || clean.includes("/../") || clean === "..") return "";
  return clean;
}

function within(root, target) {
  const base = path.resolve(root);
  const abs = path.resolve(target);
  return abs === base || abs.startsWith(base + path.sep);
  }

function resolveInside(dataRoot, botId, workspaceId, rel) {
  const root = workspaceRoot(dataRoot, botId, workspaceId);
  const clean = normalizeRel(rel);
  if (!clean) return { ok: false, error: "path_outside_workspace" };
  const target = path.resolve(root, clean);
  if (!within(root, target)) return { ok: false, error: "path_outside_workspace" };
  return { ok: true, root, rel: clean, path: target };
}

function readMeta(dataRoot, botId, workspaceId) {
  try {
    const file = metaPath(dataRoot, botId, workspaceId);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return null;
  }
}

function writeMeta(dataRoot, botId, workspaceId, meta) {
  const file = metaPath(dataRoot, botId, workspaceId);
  const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

/**
 * 建工位。workspaceId 缺省用 taskSig 的稳定片段，保证“同一任务同一工位”。
 */
function ensureWorkspace(dataRoot, botId, opts) {
  if (!dataRoot) return { ok: false, error: "data_root_required" };
  const o = opts || {};
  const wsId = safeId(o.workspace_id || o.workspaceId || o.task_sig || o.taskSig, "default");
  const root = workspaceRoot(dataRoot, botId, wsId);
  const existing = readMeta(dataRoot, botId, wsId);
  const mode = normalizeMode(o.mode || (existing && existing.mode) || "rw");
  const meta = {
    version: VERSION,
    bot_id: String(botId || ""),
    workspace_id: wsId,
    root,
    mode,
    task_sig: String(o.task_sig || o.taskSig || (existing && existing.task_sig) || ""),
    created_at: (existing && existing.created_at) || nowIso(),
    updated_at: nowIso(),
  };
  try {
    fs.mkdirSync(root, { recursive: true });
    writeMeta(dataRoot, botId, wsId, meta);
    if (o.bind_state !== false) {
      state.setStatus(dataRoot, botId, {
        workspace_id: wsId,
        station: { workspace_id: wsId, root, mode },
      });
    }
    return { ok: true, workspace_id: wsId, root, mode, meta };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function listWorkspaces(dataRoot, botId) {
  const dir = botRoot(dataRoot, botId);
  let names;
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d && d.isDirectory())
      .map((d) => d.name)
      .slice(0, LIST_MAX);
  } catch (_) {
    return [];
  }
  return names
    .map((name) => readMeta(dataRoot, botId, name))
    .filter(Boolean);
}

function readFile(dataRoot, botId, workspaceId, rel) {
  const resolved = resolveInside(dataRoot, botId, workspaceId, rel);
  if (!resolved.ok) return resolved;
  try {
    const stat = fs.statSync(resolved.path);
    if (!stat.isFile()) return { ok: false, error: "not_a_file" };
    if (stat.size > FILE_MAX) return { ok: false, error: "file_too_large", size: stat.size };
    return { ok: true, rel: resolved.rel, text: fs.readFileSync(resolved.path, "utf8") };
  } catch (err) {
    return { ok: false, error: String((err && err.code) || (err && err.message) || err) };
  }
}

function writeFile(dataRoot, botId, workspaceId, rel, text, opts) {
  const o = opts || {};
  const resolved = resolveInside(dataRoot, botId, workspaceId, rel);
  if (!resolved.ok) return resolved;
  const meta = readMeta(dataRoot, botId, workspaceId);
  if (!meta) return { ok: false, error: "workspace_not_found" };
  if (meta.mode === "ro" && o.force !== true) return { ok: false, error: "workspace_read_only" };
  const body = String(text == null ? "" : text);
  if (body.length > FILE_MAX) return { ok: false, error: "file_too_large", size: body.length };
  try {
    fs.mkdirSync(path.dirname(resolved.path), { recursive: true });
    const tmp = resolved.path + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
    fs.writeFileSync(tmp, body, "utf8");
    fs.renameSync(tmp, resolved.path);
    return { ok: true, rel: resolved.rel, path: resolved.path, bytes: Buffer.byteLength(body, "utf8") };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function listFiles(dataRoot, botId, workspaceId, opts) {
  const o = opts || {};
  const max = Math.max(1, Number(o.max || LIST_MAX));
  const root = workspaceRoot(dataRoot, botId, workspaceId);
  const rows = [];
  function walk(dir, prefix) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      if (rows.length >= max) return;
      if (entry.name === "meta.json" && !prefix) continue;
      const rel = prefix ? prefix + "/" + entry.name : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile()) {
        try {
          const st = fs.statSync(abs);
          rows.push({ rel, bytes: st.size, modified_at: st.mtime.toISOString() });
        } catch (_) {}
      }
    }
  }
  walk(root, "");
  return { ok: true, workspace_id: safeId(workspaceId, "default"), root, files: rows };
}

module.exports = {
  VERSION,
  workspaceRoot,
  metaPath,
  normalizeRel,
  resolveInside,
  ensureWorkspace,
  listWorkspaces,
  readMeta,
  readFile,
  writeFile,
  listFiles,
};
