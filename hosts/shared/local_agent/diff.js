"use strict";

/**
 * diff.js — 第 330 轮：外援改动文件的真实 diff。
 *
 * 背景：Claude Code / Pi / OpenCode 的 headless 输出只告诉我们「哪个文件被改了」，
 * 不附带改动内容；Codex 有时带 patch。用户看到「file_change · a.js」却打不开看改了什么，
 * 只能自己去仓库里 git diff。
 *
 * 口径：只读、只对本次真的被引擎改过的文件跑 `git diff`；不在仓库里 / 没装 git /
 * 超时 / 二进制一律安静跳过，不回退去读整份文件假装是 diff（没有先前版本就不存在 diff）。
 * 输出体积封顶，落库和上屏都只放这段截断后的文本。
 */

const { execFile } = require("child_process");
const path = require("path");

const MAX_DIFF_CHARS = 4000;
const GIT_TIMEOUT_MS = 4000;
const MAX_FILES = 8;

function runGit(cwd, args) {
  return new Promise((resolve) => {
    try {
      execFile(
        "git",
        ["-C", cwd, ...args],
        { timeout: GIT_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
        (err, stdout) => resolve({ ok: !err, out: String(stdout || "") }),
      );
    } catch (_) {
      resolve({ ok: false, out: "" });
    }
  });
}

function clip(text) {
  const s = String(text || "").trim();
  if (!s) return "";
  return s.length > MAX_DIFF_CHARS ? s.slice(0, MAX_DIFF_CHARS - 1) + "…" : s;
}

function relIn(cwd, filePath) {
  const p = String(filePath || "").trim();
  if (!p) return "";
  const abs = path.isAbsolute(p) ? p : path.resolve(cwd, p);
  const rel = path.relative(cwd, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "";
  return rel.split(path.sep).join("/");
}

/** 某一个文件在工作目录里的 diff；拿不到返回空串。 */
async function diffOf(cwd, filePath) {
  const rel = relIn(cwd, filePath);
  if (!rel) return "";
  const tracked = await runGit(cwd, ["diff", "--no-color", "--unified=3", "--", rel]);
  if (tracked.ok && clip(tracked.out)) return clip(tracked.out);
  // 新文件还没进索引时 `git diff -- <path>` 是空的，用无索引对比拿真实内容。
  const fresh = await runGit(cwd, ["diff", "--no-color", "--unified=3", "--no-index", "--", "/dev/null", rel]);
  return clip(fresh.out);
}

/**
 * 给一批改动文件补 diff（已有 diff 的保持原样，不覆盖 Codex 自己给的 patch）。
 * @returns {Promise<Array<{path:string,kind:string,diff:string}>>}
 */
async function fillDiffs(cwd, files) {
  const dir = String(cwd || "").trim();
  const list = Array.isArray(files) ? files.slice(0, MAX_FILES) : [];
  if (!dir || !list.length) {
    return list.map((f) => ({ path: String((f && f.path) || ""), kind: String((f && f.kind) || "edit"), diff: clip(f && f.diff) }));
  }
  const out = [];
  for (const f of list) {
    const row = {
      path: String((f && f.path) || ""),
      kind: String((f && f.kind) || "edit"),
      diff: clip(f && f.diff),
    };
    if (!row.diff && row.path) {
      try {
        row.diff = await diffOf(dir, row.path);
      } catch (_) {
        row.diff = "";
      }
    }
    out.push(row);
  }
  return out;
}

module.exports = { fillDiffs, diffOf, MAX_DIFF_CHARS, MAX_FILES };
