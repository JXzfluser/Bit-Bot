"use strict";

/**
 * Code tools v0 — Bot 的“手”接在 AgentWorkspace 上。
 *
 * 设计约束：
 *   - 所有路径都先过 AgentWorkspace 的作用域；`../` / 绝对路径 / symlink 出不去。
 *   - 写文件先写同目录临时文件再 rename，不留半截内容。
 *   - patch 是内存里逐 hunk 应用、全部成功才落盘；坏上下文不改一个字节。
 *   - git 只操作工位自己的仓库，不做 commit/push。
 *   - run_test 只接受测试命令白名单，不接受管道/重定向/命令串联。
 *
 * 这不是 sandbox。真正的进程/网络隔离仍由 Host 的 box/shell 负责。
 */

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const workspace = require("./agent_workspace");

const execFileAsync = promisify(execFile);
const OUTPUT_MAX = 20000;
const FILE_MAX = 512 * 1024;
const PATCH_MAX = 1024 * 1024;

function nowIso() { return new Date().toISOString(); }

function safeId(value, fallback) {
  const id = String(value || "").trim().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return id || fallback;
}

function dataRootOf(ffi, state) {
  return String(
    (state && (state.dataRoot || state.DATA_ROOT)) ||
    (ffi && (ffi.DATA_ROOT || ffi.dataRoot)) ||
    process.env.BITBOT_DATA_ROOT ||
    ".",
  );
}

function resolveWorkspace(ffi, state, opts) {
  const s = state || {};
  const o = opts || {};
  const dataRoot = dataRootOf(ffi, s);
  const botId = safeId(s.botId || (ffi && ffi.BOT_ID) || "local", "local");
  const wsId = safeId(s.workspaceId || s.taskSig || "default", "default");
  const existing = workspace.readMeta(dataRoot, botId, wsId);
  if (o.create === false && !existing) {
    return { ok: false, error: "workspace_not_found", botId, workspaceId: wsId };
  }
  /* 工位自己的 mode 是硬约束：评审工位建好是 ro，模型第一次 fs_write
     也不能把它悄悄改回 rw。调用方要切回 rw 必须显式传 o.mode。 */
  /* 群的仓库绑定（2026-12-05）：把工位根绑到这一棒的 git worktree。
     只认绝对路径且真实存在的目录（见 agent_workspace.bindRootOf），
     给错了就退回私有工位 —— 不会静默写到别处。 */
  const repoWorktree = String(s.repoWorktree || s.repo_worktree || "");
  const ensured = workspace.ensureWorkspace(dataRoot, botId, {
    workspace_id: wsId,
    mode: o.mode || (existing && existing.mode) || "rw",
    bind_root: repoWorktree || undefined,
    bind_state: false,
  });
  if (!ensured.ok) return ensured;
  return { ok: true, dataRoot, botId, workspaceId: wsId, root: ensured.root, meta: ensured.meta };
}

function trimOutput(text) {
  const s = String(text == null ? "" : text);
  return s.length > OUTPUT_MAX ? s.slice(0, OUTPUT_MAX) + "\n…(truncated)" : s;
}

function ensureRepo(ctx) {
  const gitDir = path.join(ctx.root, ".git");
  if (!fs.existsSync(gitDir)) {
    return { ok: false, error: "not_a_git_repo" };
  }
  return { ok: true };
}

async function git(ctx, args) {
  const repo = ensureRepo(ctx);
  if (!repo.ok) return repo;
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd: ctx.root,
      timeout: 15000,
      maxBuffer: OUTPUT_MAX * 4,
    });
    return { ok: true, stdout: trimOutput(stdout), stderr: trimOutput(stderr), code: 0 };
  } catch (err) {
    const stdout = String((err && err.stdout) || "");
    const stderr = String((err && err.stderr) || (err && err.message) || "");
    return {
      ok: false,
      error: "git_failed",
      code: Number((err && err.code) || 1),
      stdout: trimOutput(stdout),
      stderr: trimOutput(stderr),
    };
  }
}

async function gitInit(ctx) {
  if (fs.existsSync(path.join(ctx.root, ".git"))) return { ok: true, existing: true };
  try {
    // meta.json is workspace bookkeeping, not source. Ignore it so a diff
    // review shows the task's changes, not our own updated_at churn.
    if (!fs.existsSync(path.join(ctx.root, ".gitignore"))) {
      fs.writeFileSync(path.join(ctx.root, ".gitignore"), "meta.json\n", "utf8");
    }
    await execFileAsync("git", ["init", "-q"], { cwd: ctx.root, timeout: 15000 });
    // Identity only inside this repo; do not touch the user's global config.
    await execFileAsync("git", ["config", "user.email", "bot@bitbot.local"], { cwd: ctx.root, timeout: 10000 });
    await execFileAsync("git", ["config", "user.name", "BitBot"], { cwd: ctx.root, timeout: 10000 });
    // Baseline snapshot: diff review needs a zero point. Local only; no push.
    await execFileAsync("git", ["add", "-A"], { cwd: ctx.root, timeout: 15000 });
    await execFileAsync("git", ["commit", "-q", "--allow-empty", "-m", "baseline"], { cwd: ctx.root, timeout: 15000 });
    return { ok: true, existing: false };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function listFiles(ctx, opts) {
  const listed = workspace.listFiles(ctx.dataRoot, ctx.botId, ctx.workspaceId, opts || {});
  if (!listed.ok) return listed;
  return {
    ok: true,
    workspace_id: ctx.workspaceId,
    root: ctx.root,
    files: listed.files.filter((f) => !f.rel.startsWith(".git/")),
  };
}

function readFile(ctx, rel) {
  const res = workspace.readFile(ctx.dataRoot, ctx.botId, ctx.workspaceId, rel);
  if (!res.ok) return res;
  /* 窗口读的元信息（from/to/total_lines）要往上传：模型靠它往后翻页。 */
  const out = { ok: true, rel: res.rel, text: res.text, bytes: Buffer.byteLength(res.text, "utf8") };
  if (res.windowed) {
    out.windowed = true;
    out.from = res.from;
    out.to = res.to;
    out.total_lines = res.total_lines;
  }
  return out;
}

function writeFile(ctx, rel, text) {
  const res = workspace.writeFile(ctx.dataRoot, ctx.botId, ctx.workspaceId, rel, text, { force: false });
  if (!res.ok) return res;
  return { ok: true, rel: res.rel, bytes: res.bytes };
}

function normalizePatchPath(raw) {
  let s = String(raw || "").trim();
  if (s.startsWith("a/") || s.startsWith("b/")) s = s.slice(2);
  if (s === "/dev/null") return "";
  return s;
}

/**
 * 解析 unified diff。只接受普通 hunk；文件头必须是 `--- a/x` / `+++ b/x`。
 * 返回 [{rel, hunks:[{oldStart, oldLines, newStart, newLines, lines}]}]
 */
function parseUnifiedPatch(patchText) {
  const lines = String(patchText || "").replace(/\r\n/g, "\n").split("\n");
  const files = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("--- ") && i + 1 < lines.length && lines[i + 1].startsWith("+++ ")) {
      const oldRel = normalizePatchPath(line.slice(4).split("\t")[0]);
      const newRel = normalizePatchPath(lines[i + 1].slice(4).split("\t")[0]);
      const rel = newRel || oldRel;
      if (!rel) throw new Error("patch_missing_path");
      cur = { rel, hunks: [] };
      files.push(cur);
      i++;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) throw new Error("patch_bad_hunk_header");
      cur.hunks.push({
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        oldSeen: 0,
        newSeen: 0,
        lines: [],
      });
      continue;
    }
    if (!cur.hunks.length) continue;
    const h = cur.hunks[cur.hunks.length - 1];
    if (h.oldSeen >= h.oldLines && h.newSeen >= h.newLines) continue;
    if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ") || line === "") {
      const body = line === "" ? " " : line;
      h.lines.push(body);
      if (body[0] === " ") { h.oldSeen++; h.newSeen++; }
      else if (body[0] === "-") h.oldSeen++;
      else if (body[0] === "+") h.newSeen++;
    } else if (line.startsWith("\\ No newline")) {
      /* marker */
    } else {
      throw new Error("patch_bad_line");
    }
  }
  if (!files.length) throw new Error("patch_empty");
  for (const f of files) {
    if (!f.hunks.length) throw new Error("patch_no_hunks");
  }
  return files;
}

function applyHunksToText(text, hunks, rel) {
  const lines = String(text == null ? "" : text).replace(/\r\n/g, "\n").split("\n");
  // A file ending with newline yields a trailing empty element; keep it so
  // line-number math matches `diff -u`.
  let out = [];
  let cursor = 0;
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const start = Math.max(0, h.oldStart - 1);
    if (start < cursor) throw new Error("patch_hunk_order");
    while (cursor < start && cursor < lines.length) out.push(lines[cursor++]);
    let oldCount = 0;
    let newCount = 0;
    for (const l of h.lines) {
      const tag = l[0];
      const body = l.slice(1);
      if (tag === " ") {
        if (lines[cursor] !== body) throw new Error("patch_context_mismatch:" + rel + ":" + (hi + 1));
        out.push(lines[cursor++]);
        oldCount++; newCount++;
      } else if (tag === "-") {
        if (lines[cursor] !== body) throw new Error("patch_context_mismatch:" + rel + ":" + (hi + 1));
        cursor++; oldCount++;
      } else if (tag === "+") {
        out.push(body); newCount++;
      }
    }
    if (h.oldLines !== undefined && oldCount !== h.oldLines && h.oldLines > 0) {
      throw new Error("patch_old_count_mismatch:" + rel + ":" + (hi + 1));
    }
    if (h.newLines !== undefined && newCount !== h.newLines && h.newLines > 0) {
      throw new Error("patch_new_count_mismatch:" + rel + ":" + (hi + 1));
    }
  }
  while (cursor < lines.length) out.push(lines[cursor++]);
  return out.join("\n");
}

async function applyPatch(ctx, patchText, opts) {
  const o = opts || {};
  if (String(patchText || "").length > PATCH_MAX) return { ok: false, error: "patch_too_large" };
  let files;
  try {
    files = parseUnifiedPatch(patchText);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
  const changes = [];
  // Phase 1: compute every result in memory; nothing is written yet.
  for (const f of files) {
    const rel = workspace.normalizeRel(f.rel);
    if (!rel) return { ok: false, error: "patch_path_outside_workspace", path: f.rel };
    const current = workspace.readFile(ctx.dataRoot, ctx.botId, ctx.workspaceId, rel);
    const before = current.ok ? current.text : "";
    let after;
    try {
      after = applyHunksToText(before, f.hunks, rel);
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
    if (after.length > FILE_MAX) return { ok: false, error: "file_too_large", path: rel };
    changes.push({ rel, before, after });
  }
  // Phase 2: write each file via the workspace's atomic writer. If one fails,
  // report it; already-written files stay (we do not pretend a transaction).
  const written = [];
  for (const c of changes) {
    const res = writeFile(ctx, c.rel, c.after);
    if (!res.ok) return Object.assign({ ok: false, error: "write_failed", written }, res);
    written.push({ rel: c.rel, bytes: res.bytes, changed: c.before !== c.after });
  }
  return { ok: true, files: written, applied: written.filter((w) => w.changed).length };
}

function parseTestCommand(command) {
  const cmd = String(command || "").trim();
  if (!cmd) return { ok: false, error: "run_test needs a command" };
  if (/[\n\r;|&`$<>]/.test(cmd)) return { ok: false, error: "run_test_refuses_shell_operators" };
  const allowed = [
    /^moon test\b/,
    /^moon check\b/,
    /^npm test\b/,
    /^npm run test\b/,
    /^pnpm test\b/,
    /^pnpm run test\b/,
    /^yarn test\b/,
    /^pytest\b/,
    /^python(?:3)? -m pytest\b/,
    /^go test\b/,
    /^cargo test\b/,
    /^node --test\b/,
    /^bash scripts\/test\b/,
    /* 门禁的**唯一**入口（2026-12-05）：只认 scripts/gate.js + 表里的名字。
       不放开 `node scripts/*.js` —— 那等于给模型「先写脚本再执行」的路。 */
    /^node scripts\/gate\.js(?: --list)?$/,
    /^node scripts\/gate\.js [a-z0-9_]+$/,
    /^make test\b/,
  ];
  if (!allowed.some((re) => re.test(cmd))) {
    return { ok: false, error: "run_test_only: " + cmd.slice(0, 120) };
  }
  return { ok: true, command: cmd };
}

async function runTest(ctx, command, opts) {
  const o = opts || {};
  const parsed = parseTestCommand(command);
  if (!parsed.ok) return parsed;
  const timeout = Math.min(180000, Math.max(1000, Number(o.timeout_ms || o.timeoutMs) || 120000));
  const started = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync("bash", ["-lc", parsed.command], {
      cwd: ctx.root,
      timeout,
      maxBuffer: OUTPUT_MAX * 8,
      env: Object.assign({}, process.env, { CI: "1", BITBOT_TEST_WORKSPACE: ctx.workspaceId }),
    });
    return {
      ok: true,
      command: parsed.command,
      exit_code: 0,
      duration_ms: Date.now() - started,
      stdout: trimOutput(stdout),
      stderr: trimOutput(stderr),
    };
  } catch (err) {
    const timedOut = Boolean(err && err.killed);
    return {
      ok: false,
      command: parsed.command,
      exit_code: Number((err && err.code) || 1),
      duration_ms: Date.now() - started,
      timed_out: timedOut,
      stdout: trimOutput(String((err && err.stdout) || "")),
      stderr: trimOutput(String((err && err.stderr) || (err && err.message) || "")),
      error: timedOut ? "test_timeout" : "test_failed",
    };
  }
}

module.exports = {
  resolveWorkspace,
  listFiles,
  readFile,
  writeFile,
  applyPatch,
  parseUnifiedPatch,
  parseTestCommand,
  runTest,
  gitInit,
  gitStatus: async (ctx) => git(ctx, ["status", "--short", "--branch"]),
  gitDiff: async (ctx, opts) => git(ctx, (opts && opts.staged) ? ["diff", "--cached"] : ["diff"]),
  searchFiles,
};

/**
 * Search —— 在工位里按正则找内容（2026-12-05）。
 *
 * 为什么有它：代码任务没有 grep，模型只能一屏屏窗口读，一单撞出
 * 「600 秒内 30 次模型调用」的上限（真跑实测）。搜索是**只读**动作，
 * 比放开 Shell 安全得多 —— 作用域仍由工位根约束，只读，不改任何字节。
 *
 * 边界：跳过 .git / node_modules / data / build / dist；跳过二进制
 * （前 4KB 含 \0）；单文件上限 2MB；最多扫 4000 个文件；命中上限默认 30、
 * 硬顶 100；每条命中带行号与一行上下文；超时 3 秒就停下并如实说 truncated。
 */
const SEARCH_LIMITS = {
  max_results: 100,
  max_files: 4000,
  max_file_bytes: 2 * 1024 * 1024,
  time_budget_ms: 3000,
};
const SEARCH_SKIP_DIRS = new Set([".git", "node_modules", "data", "build", "dist", ".moon", "_build", ".next", "coverage"]);

function isProbablyBinary(buf) {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function searchFiles(ctx, opts) {
  let o = opts || {};
  const pattern = String(o.pattern || o.query || "");
  if (!pattern) return { ok: false, error: "search_needs_pattern" };
  const maxResults = Math.max(1, Math.min(SEARCH_LIMITS.max_results, Number(o.max_results || 30) || 30));
  const relBase = String(o.path || ".").trim() || ".";
  /* 作用域：先过工位根，再确认是目录或文件。`.` = 工位根本身。 */
  const base = (relBase === "." || relBase === "./")
    ? { ok: true, root: ctx.root, rel: ".", path: ctx.root }
    : workspace.resolveInside(ctx.dataRoot, ctx.botId, ctx.workspaceId, relBase);
  if (!base.ok) return base;
  if (!fs.existsSync(base.path)) return { ok: false, error: "search_path_not_found", path: relBase };

  let re;
  try {
    re = new RegExp(pattern, o.case_sensitive === true ? "" : "i");
  } catch (_) {
    /* 非法正则（模型常把 `(` 写漏）⇒ 按字面量搜，并如实标记。 */
    const lit = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try {
      re = new RegExp(lit, o.case_sensitive === true ? "" : "i");
    } catch (err) {
      return { ok: false, error: "search_bad_pattern", detail: String(err && err.message || err) };
    }
    o = Object.assign({}, o, { literal_fallback: true });
  }

  const hits = [];
  let filesScanned = 0;
  let truncated = false;
  let skippedBinary = 0;
  const started = Date.now();

  const walk = (absDir) => {
    if (truncated) return;
    let entries = [];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      if (truncated) return;
      if (Date.now() - started > SEARCH_LIMITS.time_budget_ms) {
        truncated = true;
        return;
      }
      if (ent.name.startsWith(".") && ent.name !== ".") continue;
      const abs = path.join(absDir, ent.name);
      if (ent.isDirectory()) {
        if (SEARCH_SKIP_DIRS.has(ent.name)) continue;
        walk(abs);
        continue;
      }
      if (!ent.isFile()) continue;
      if (filesScanned >= SEARCH_LIMITS.max_files) {
        truncated = true;
        return;
      }
      let st;
      try {
        st = fs.statSync(abs);
      } catch (_) {
        continue;
      }
      if (st.size > SEARCH_LIMITS.max_file_bytes) continue;
      filesScanned += 1;
      let buf;
      try {
        buf = fs.readFileSync(abs);
      } catch (_) {
        continue;
      }
      if (isProbablyBinary(buf)) {
        skippedBinary += 1;
        continue;
      }
      const lines = buf.toString("utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue;
        hits.push({
          path: path.relative(ctx.root, abs).split(path.sep).join("/"),
          line: i + 1,
          text: lines[i].length > 240 ? lines[i].slice(0, 240) + "…" : lines[i],
        });
        if (hits.length >= maxResults) {
          truncated = true;
          return;
        }
      }
    }
  };

  let stat;
  try {
    stat = fs.statSync(base.path);
  } catch (err) {
    return { ok: false, error: "search_path_not_found", path: relBase };
  }
  if (stat.isDirectory()) walk(base.path);
  else filesScanned = 1, readSingle();

  function readSingle() {
    try {
      const buf = fs.readFileSync(base.path);
      if (!isProbablyBinary(buf)) {
        const lines = buf.toString("utf8").split("\n");
        for (let i = 0; i < lines.length && hits.length < maxResults; i++) {
          if (!re.test(lines[i])) continue;
          hits.push({
            path: path.relative(ctx.root, base.path).split(path.sep).join("/"),
            line: i + 1,
            text: lines[i].length > 240 ? lines[i].slice(0, 240) + "…" : lines[i],
          });
        }
        if (hits.length >= maxResults) truncated = true;
      } else {
        return { ok: false, error: "search_binary_file", path: relBase };
      }
    } catch (_) {
      return { ok: false, error: "search_read_failed", path: relBase };
    }
    return null;
  }

  return {
    ok: true,
    pattern,
    literal_fallback: o.literal_fallback === true,
    root: ctx.root,
    files_scanned: filesScanned,
    skipped_binary: skippedBinary,
    truncated,
    count: hits.length,
    hint: hits.length
      ? "命中行带 path 与 line，读上下文用 Read 的 `路径#L起-止`。"
      : "没有命中：换个更短的词，或先 fs_list 看目录结构；不要重复搜同一个 pattern。",
    hits,
  };
}
