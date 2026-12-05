"use strict";

/**
 * 群 → 仓库绑定（2026-12-05）：给「代码交付」一个真落点。
 *
 * 为什么要有（架构层面的判断）：
 *   上一版成员写文件落在自己的私有工位 `data/workspaces/<bot>/task-<sig>/`，
 *   那是**聊天的产物**；代码是要进仓库的。中间缺一层：群没有「工作副本」。
 *   于是「代码交付组」永远只能交文档，交不了补丁。
 *
 * 这里的决定（也是本项目的既有口径：产物是证据，不是自述）：
 *   1. **一个群绑一个仓库**（`room.work = {kind:"repo", repo:"/abs/path"}`）。
 *   2. **一次任务一个 git worktree**，起在 `data/workspace/<群名>/work/<任务短号>`，
 *      分支 `bitbot/<群短号>/<任务短号>`。成员的 fs_* / apply_patch / git / run_test
 *      全部作用在这棵树里（靠 AgentWorkspace 的 bind_root）。
 *   3. **用户的工作区一个字节都不动**：不 checkout、不 merge、不 stash。
 *      这一棒结束时在 worktree 里 commit，导出 `patches/<任务短号>.patch`
 *      落到群目录 —— 合不合、怎么合，是人来决定的动作。
 *
 * 为什么不是「直接写用户的工作区就有 git 历史」：那等于让模型改正在编辑的文件，
 * 一次跑偏就是用户未提交的改动被覆盖。worktree 共享对象库、成本几乎为零，
 * 却把「实验」和「你的工作」隔开 —— 这是这笔买卖里唯一划得来的边界。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const GIT_ENV = Object.assign({}, process.env, {
  GIT_AUTHOR_NAME: "Bit Bot",
  GIT_AUTHOR_EMAIL: "bot@bitbot.local",
  GIT_COMMITTER_NAME: "Bit Bot",
  GIT_COMMITTER_EMAIL: "bot@bitbot.local",
  GIT_TERMINAL_PROMPT: "0",
});

function safeSeg(s) {
  return String(s || "").replace(/[\\/:*?"<>|]/g, "-").replace(/^\.+$/, "").trim() || "room";
}

function shortId(value) {
  return crypto.createHash("sha1").update(String(value || "")).digest("hex").slice(0, 8);
}

/** 群记录里的绑定（唯一词表：`work.repo`）。 */
function bindingOf(room) {
  const w = (room && (room.work || room.workspace)) || null;
  if (!w || String(w.kind || "repo") !== "repo") return null;
  const repo = String(w.repo || w.path || "").trim();
  if (!repo || !path.isAbsolute(repo)) return null;
  return { kind: "repo", repo: path.resolve(repo), mode: String(w.mode || "rw") };
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    env: GIT_ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60000,
  });
}

function isGitRepo(dir) {
  try {
    return String(git(dir, ["rev-parse", "--is-inside-work-tree"])).trim() === "true";
  } catch (_) {
    return false;
  }
}

/**
 * 给这一棒准备（或复用）工作树。
 * 返回 { ok, repo, worktree, branch, roomDir, reused } —— 失败只报，不抛。
 */
function ensure(opts) {
  const o = opts || {};
  const dataRoot = String(o.dataRoot || "").trim();
  const binding = o.binding || bindingOf(o.room);
  if (!dataRoot || !binding) return { ok: false, error: "binding_required" };
  if (!isGitRepo(binding.repo)) return { ok: false, error: "repo_not_git", repo: binding.repo };
  const taskSig = String(o.taskSig || "").trim();
  if (!taskSig) return { ok: false, error: "task_sig_required" };
  const roomTitle = safeSeg(o.roomTitle || (o.room && o.room.title) || "room");
  const roomDir = path.join(dataRoot, "workspace", roomTitle);
  const slug = shortId(taskSig);
  const worktree = path.join(roomDir, "work", slug);
  const roomShort = shortId(String((o.room && o.room.id) || roomTitle)).slice(0, 6);
  const branch = "bitbot/" + roomShort + "/" + slug;
  if (fs.existsSync(path.join(worktree, ".git"))) {
    let head = "";
    try {
      head = String(git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    } catch (_) {
      head = branch;
    }
    return { ok: true, repo: binding.repo, worktree, branch: head || branch, roomDir, reused: true };
  }
  try {
    fs.mkdirSync(path.dirname(worktree), { recursive: true });
  } catch (_) { /* 目录已在就算了 */ }
  try {
    /* 从当前 HEAD 起一根新分支：成员看到的是仓库现在的样子，不是某个旧的 tag。 */
    git(binding.repo, ["worktree", "add", "-b", branch, worktree, "HEAD"]);
    return { ok: true, repo: binding.repo, worktree, branch, roomDir, reused: false };
  } catch (err) {
    /* 分支已存在（重跑同一任务）⇒ 挂到已有分支上。 */
    try {
      git(binding.repo, ["worktree", "add", worktree, branch]);
      return { ok: true, repo: binding.repo, worktree, branch, roomDir, reused: true };
    } catch (err2) {
      return {
        ok: false,
        error: "worktree_add_failed",
        detail: String((err2 && err2.message) || (err && err.message) || "").slice(0, 400),
      };
    }
  }
}

/**
 * 收这一棒的改动：worktree 里 commit，导出补丁到群目录。
 * 没有改动 ⇒ 如实说 0，不造空提交。
 */
function collect(opts) {
  const o = opts || {};
  const worktree = String(o.worktree || "");
  const roomDir = String(o.roomDir || "");
  if (!worktree || !fs.existsSync(worktree)) return { ok: false, error: "worktree_missing" };
  let changed = [];
  try {
    changed = String(git(worktree, ["status", "--porcelain"]))
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  } catch (err) {
    return { ok: false, error: "status_failed", detail: String((err && err.message) || "").slice(0, 300) };
  }
  if (!changed.length) return { ok: true, changed: 0, files: [], stat: "", patch: null };
  const title = String(o.title || o.taskSig || "bot change").replace(/\s+/g, " ").slice(0, 120);
  let commit = "";
  try {
    git(worktree, ["add", "-A"]);
    git(worktree, ["commit", "-m", "bot: " + title, "--no-verify"]);
    commit = String(git(worktree, ["rev-parse", "--short", "HEAD"])).trim();
  } catch (err) {
    return { ok: false, error: "commit_failed", detail: String((err && err.message) || "").slice(0, 300) };
  }
  let stat = "";
  let patchText = "";
  try {
    stat = String(git(worktree, ["show", "--stat", "--oneline", "--no-color", "HEAD"])).trim();
    patchText = String(git(worktree, ["format-patch", "-1", "--stdout", "HEAD"]));
  } catch (_) {
    stat = String(git(worktree, ["diff", "--stat", "HEAD~1", "HEAD"])).trim();
  }
  let patch = null;
  if (patchText) {
    try {
      const dir = path.join(roomDir || path.dirname(worktree), "patches");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, shortId(o.taskSig || commit) + ".patch");
      fs.writeFileSync(file, patchText, "utf8");
      patch = { name: path.basename(file), path: file, bytes: Buffer.byteLength(patchText, "utf8") };
    } catch (_) { /* 补丁写不下去，commit 仍在 worktree 里可查 */ }
  }
  const files = changed.map((line) => {
    const status = line.slice(0, 2).trim() || "M";
    const rel = line.slice(3).trim();
    return { path: rel, status };
  });
  return { ok: true, changed: files.length, files, stat, commit, patch, branch: o.branch || "" };
}

module.exports = { bindingOf, ensure, collect, isGitRepo, shortId, safeSeg };
