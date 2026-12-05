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
const crypto = require("crypto");
const state = require("./agent_state");

const VERSION = 1;
const FILE_MAX = 512 * 1024;
/* 大文件的窗口行数：一次 200 行，够看一段上下文，也不会把上下文塞爆。 */
const WINDOW_LINES = 200;
const LIST_MAX = 200;
const SNAPSHOT_MAX_FILES = 200;
const SNAPSHOT_MAX_BYTES = 20 * 1024 * 1024;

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

/**
 * 【绑根】工位物理目录可以**指向别处**（2026-12-05）。
 *
 * 为什么要有：群要做「代码交付」，写文件的落点必须是**仓库的工作副本**，
 * 不是 `data/workspaces/<bot>/<ws>/` 那个空壳。绑根让工位的作用域规则
 * （`../` 出不去、绝对路径不收）原样生效，只把「根在哪」换成仓库工作树。
 *
 * 三条硬约束：
 *   · 只有**绝对路径**且**真实存在的目录**才认（相对路径 = 配置错误，不猜）；
 *   · 绑根存在 meta 里，评审快照这类只读工位不会顺手把根改掉；
 *   · 拿不到绑根就退回原来的私有工位，行为与以前完全一致。
 */
function bindRootOf(meta) {
  const raw = String((meta && (meta.bind_root || meta.bindRoot)) || "").trim();
  if (!raw || !path.isAbsolute(raw)) return "";
  try {
    return fs.statSync(raw).isDirectory() ? path.resolve(raw) : "";
  } catch (_) {
    return "";
  }
}

/** 工位**实际**的根：绑根优先，否则私有目录。 */
function effectiveRoot(dataRoot, botId, workspaceId) {
  const meta = readMeta(dataRoot, botId, workspaceId);
  return bindRootOf(meta) || workspaceRoot(dataRoot, botId, workspaceId);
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
  const root = effectiveRoot(dataRoot, botId, workspaceId);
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
  const source = o.source && typeof o.source === "object"
    ? {
        bot_id: safeId(o.source.bot_id || o.source.botId, ""),
        workspace_id: safeId(o.source.workspace_id || o.source.workspaceId, ""),
        manifest_hash: String(o.source.manifest_hash || o.source.manifestHash || "").slice(0, 80),
        at: String(o.source.at || "").slice(0, 80),
      }
    : (existing && existing.source) || null;
  /* 绑根只由调用方显式给（工位自己不会凭空改根）；已有绑根在重建时保留。 */
  const bindRoot = String(o.bind_root || o.bindRoot || (existing && existing.bind_root) || "").trim();
  const mount = bindRootOf({ bind_root: bindRoot }) || "";
  const meta = {
    version: VERSION,
    bot_id: String(botId || ""),
    workspace_id: wsId,
    root: mount || root,
    ...(mount ? { bind_root: mount } : {}),
    mode,
    task_sig: String(o.task_sig || o.taskSig || (existing && existing.task_sig) || ""),
    source,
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
    return { ok: true, workspace_id: wsId, root: meta.root, mode, meta };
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

/**
 * 读文件。**大文件按窗口读**（2026-12-05）。
 *
 * 缘起：群绑了仓库之后，成员真的去读 `hosts/desktop/index.html`（1.5MB），
 * 工具只回一句「文件过大」⇒ 它既定位不到要改的那一行，也给不出补丁，
 * 整单卡死。仓库里本来就有这种单文件巨物（UI 壳），这不是模型的错。
 *
 * 窗口写法：`Read("hosts/desktop/index.html#L1200-1240")`。
 * 返回里带 from/to/total_lines，模型据此往后翻 —— 不新开工具、不改内核 schema。
 */
function parseWindow(rel) {
  const raw = String(rel == null ? "" : rel);
  const m = /^(.*?)#L(\d+)(?:-(\d+))?$/.exec(raw);
  if (!m) return { rel: raw, from: 0, to: 0 };
  const from = Math.max(1, Number(m[2]) || 1);
  const to = Math.max(from, Number(m[3]) || (from + WINDOW_LINES - 1));
  return { rel: m[1], from, to };
}

function readFile(dataRoot, botId, workspaceId, rel) {
  const win = parseWindow(rel);
  const resolved = resolveInside(dataRoot, botId, workspaceId, win.rel);
  if (!resolved.ok) return resolved;
  try {
    const stat = fs.statSync(resolved.path);
    if (!stat.isFile()) return { ok: false, error: "not_a_file" };
    const windowed = win.from > 0;
    if (stat.size > FILE_MAX && !windowed) {
      return {
        ok: false,
        error: "file_too_large",
        size: stat.size,
        hint: "改成按行读：" + win.rel + "#L1-" + WINDOW_LINES + "（每次最多 " + WINDOW_LINES + " 行，返回里带 total_lines）",
      };
    }
    const body = fs.readFileSync(resolved.path, "utf8");
    if (!windowed) return { ok: true, rel: resolved.rel, text: body };
    const lines = body.split("\n");
    const from = Math.min(win.from, Math.max(1, lines.length));
    const to = Math.min(win.to, Math.max(from, lines.length));
    const slice = lines.slice(from - 1, to).map((line, i) => String(from + i).padStart(5, " ") + "\t" + line);
    return {
      ok: true,
      rel: resolved.rel,
      text: slice.join("\n"),
      from,
      to,
      total_lines: lines.length,
      windowed: true,
    };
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
  const root = effectiveRoot(dataRoot, botId, workspaceId);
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

function sha256File(file) {
  const buf = fs.readFileSync(file);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * 工位指纹：只认普通文件，跳过 meta.json / .git / symlink。
 * 评审快照靠它证明“复制过来的是同一份内容”，不靠文件名。
 */
function manifestWorkspace(dataRoot, botId, workspaceId, opts) {
  const o = opts || {};
  const root = effectiveRoot(dataRoot, botId, workspaceId);
  if (!fs.existsSync(root)) return { ok: false, error: "workspace_not_found" };
  const maxFiles = Math.max(1, Number(o.max_files || SNAPSHOT_MAX_FILES));
  const maxBytes = Math.max(1, Number(o.max_bytes || SNAPSHOT_MAX_BYTES));
  const files = [];
  let totalBytes = 0;
  let error = "";
  function walk(dir, prefix) {
    if (error) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (error) return;
      const name = entry.name;
      if (!prefix && (name === "meta.json" || name === "review-bundle.json")) continue;
      if (name === ".git") continue;
      const rel = prefix ? prefix + "/" + name : name;
      const abs = path.join(dir, name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const st = fs.statSync(abs);
        if (files.length >= maxFiles) { error = "snapshot_too_many_files"; return; }
        if (totalBytes + st.size > maxBytes) { error = "snapshot_too_large"; return; }
        totalBytes += st.size;
        files.push({
          rel,
          bytes: st.size,
          sha256: sha256File(abs),
        });
      } catch (err) {
        error = String((err && err.message) || err);
        return;
      }
    }
  }
  walk(root, "");
  if (error) return { ok: false, error, root };
  const canonical = files.map((f) => f.rel + "\0" + f.sha256 + "\0" + f.bytes).join("\n");
  return {
    ok: true,
    root,
    files,
    total_bytes: totalBytes,
    manifest_hash: crypto.createHash("sha256").update(canonical, "utf8").digest("hex"),
  };
}

function clearWorkspaceContents(root) {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return; }
  for (const entry of entries) {
    if (entry.name === "meta.json") continue;
    const abs = path.join(root, entry.name);
    try { fs.rmSync(abs, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * 给评审者做一份只读快照：源工位是作者的，评审工位是另一个物理目录。
 * 不共享目录、不共享 meta、不共享 git；评审者只能读复制出来的文件。
 */
function snapshotWorkspace(dataRoot, sourceBotId, sourceWorkspaceId, reviewerBotId, reviewWorkspaceId, opts) {
  if (!dataRoot) return { ok: false, error: "data_root_required" };
  const sourceBot = safeId(sourceBotId, "");
  const sourceWs = safeId(sourceWorkspaceId, "");
  const reviewerBot = safeId(reviewerBotId, "");
  const reviewWs = safeId(reviewWorkspaceId, "review");
  if (!sourceBot || !sourceWs || !reviewerBot) return { ok: false, error: "snapshot_ids_required" };
  if (sourceBot === reviewerBot && sourceWs === reviewWs) {
    return { ok: false, error: "review_workspace_not_isolated" };
  }
  const manifest = manifestWorkspace(dataRoot, sourceBot, sourceWs, opts || {});
  if (!manifest.ok) return manifest;
  const at = nowIso();
  const ensured = ensureWorkspace(dataRoot, reviewerBot, {
    workspace_id: reviewWs,
    mode: "ro",
    bind_state: false,
    source: {
      bot_id: sourceBot,
      workspace_id: sourceWs,
      manifest_hash: manifest.manifest_hash,
      at,
    },
  });
  if (!ensured.ok) return ensured;
  clearWorkspaceContents(ensured.root);
  const copied = [];
  try {
    for (const f of manifest.files) {
      const src = resolveInside(dataRoot, sourceBot, sourceWs, f.rel);
      if (!src.ok) return { ok: false, error: "source_" + src.error, rel: f.rel };
      const dst = resolveInside(dataRoot, reviewerBot, reviewWs, f.rel);
      if (!dst.ok) return { ok: false, error: "review_" + dst.error, rel: f.rel };
      fs.mkdirSync(path.dirname(dst.path), { recursive: true });
      const tmp = dst.path + ".snapshot-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
      fs.copyFileSync(src.path, tmp);
      const got = sha256File(tmp);
      if (got !== f.sha256) {
        try { fs.unlinkSync(tmp); } catch (_) {}
        return { ok: false, error: "snapshot_hash_mismatch", rel: f.rel };
      }
      fs.renameSync(tmp, dst.path);
      copied.push({ rel: f.rel, bytes: f.bytes, sha256: f.sha256 });
    }
    const bundle = {
      version: 1,
      mode: "ro",
      source: { bot_id: sourceBot, workspace_id: sourceWs, manifest_hash: manifest.manifest_hash },
      review: { bot_id: reviewerBot, workspace_id: reviewWs },
      total_bytes: manifest.total_bytes,
      files: copied,
      created_at: at,
    };
    const bundlePath = path.join(ensured.root, "review-bundle.json");
    const tmpBundle = bundlePath + ".tmp-" + process.pid;
    fs.writeFileSync(tmpBundle, JSON.stringify(bundle, null, 2), "utf8");
    fs.renameSync(tmpBundle, bundlePath);
    const meta = readMeta(dataRoot, reviewerBot, reviewWs);
    if (meta) {
      meta.mode = "ro";
      meta.source = { bot_id: sourceBot, workspace_id: sourceWs, manifest_hash: manifest.manifest_hash, at };
      meta.updated_at = nowIso();
      writeMeta(dataRoot, reviewerBot, reviewWs, meta);
    }
    return {
      ok: true,
      source: { bot_id: sourceBot, workspace_id: sourceWs },
      review: { bot_id: reviewerBot, workspace_id: reviewWs, root: ensured.root },
      manifest_hash: manifest.manifest_hash,
      files: copied,
      total_bytes: manifest.total_bytes,
      mode: "workspace_snapshot_v0",
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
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
  manifestWorkspace,
  snapshotWorkspace,
};
