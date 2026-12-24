"use strict";

/**
 * revert.js — 第 333 轮：撤销外援某一次改动里的**一个文件**。
 *
 * 为什么要有它：工作过程面板已经能看到改了哪个文件、改了哪几行（第 330 轮），
 * 但看完只能自己去终端 `git checkout`。主流 Agent 是「看完能退」：
 * 在改动旁边直接撤掉，回到改动前的样子。
 *
 * 三条硬约束（写死在这里，不交给调用方决定）：
 *  1. 只能撤当前工作区里的文件：目标必须落在 workdir 之内（按真实路径比，防 `..` 与软链穿出去）。
 *  2. 撤之前先备份：当前内容原样拷到 backupRoot/<时间戳>/<相对路径>，撤错了还能拿回来。
 *  3. 只回退到 git HEAD：已跟踪的文件用 `git checkout HEAD --`，HEAD 里没有的就是新文件，直接移走。
 *     不碰别的文件、不 reset、不 clean，也不碰工作区之外的任何东西。
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

function realOrSelf(p) {
  try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); }
}

/** 目标文件是否真的在工作区里（不奖励「字符串前缀看着像」）。 */
function insideRoot(root, absTarget) {
  const r = realOrSelf(root);
  const parent = realOrSelf(path.dirname(absTarget));
  const t = path.join(parent, path.basename(absTarget));
  const rel = path.relative(r, t);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function git(cwd, args) {
  try {
    const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20000 });
    return { ok: true, out: String(out || "") };
  } catch (err) {
    return {
      ok: false,
      out: String((err && err.stdout) || ""),
      error: String((err && err.stderr) || (err && err.message) || err || "").trim(),
    };
  }
}

function trackedAtHead(cwd, rel) {
  const r = git(cwd, ["ls-tree", "-r", "--name-only", "HEAD", "--", rel]);
  if (!r.ok) return { ok: false, tracked: false, error: r.error };
  return { ok: true, tracked: r.out.split(/\r?\n/).some((l) => l.trim() === rel) };
}

/**
 * @param {object} input
 * @param {string} input.cwd        外援这一轮的工作目录（run view 里的 cwd）
 * @param {string} input.path       改动文件（绝对或相对 cwd）
 * @param {string} [input.kind]     add / edit / delete（仅用于措辞，不决定动作）
 * @param {string} input.backupRoot 备份根目录
 * @returns {{ok:boolean, action?:string, path?:string, backup?:string, error?:string, message?:string}}
 */
function revertFile(input) {
  const i = input || {};
  const cwd = String(i.cwd || "").trim();
  const target = String(i.path || "").trim();
  const backupRoot = String(i.backupRoot || "").trim();
  if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return { ok: false, error: "cwd_missing", message: "找不到这一轮的工作目录，撤销不了。" };
  }
  if (!target) return { ok: false, error: "path_missing", message: "没给要撤销的文件。" };
  if (!backupRoot) return { ok: false, error: "backup_missing", message: "缺少备份目录，为安全起见不撤销。" };

  const abs = path.isAbsolute(target) ? target : path.resolve(cwd, target);
  if (!insideRoot(cwd, abs)) {
    return { ok: false, error: "outside_cwd", message: "这个文件不在这一轮的工作目录里，为安全起见不撤销。" };
  }
  const rel = path.relative(realOrSelf(cwd), path.join(realOrSelf(path.dirname(abs)), path.basename(abs)));
  const exists = fs.existsSync(abs);

  const head = trackedAtHead(cwd, rel);
  if (!head.ok) {
    return { ok: false, error: "not_a_repo", message: "这个工作目录不是 git 仓库，撤销只能靠人工。" };
  }

  /* 1) 先备份当前内容（新文件也一样：撤了也还能拿回这份）。 */
  let backup = "";
  if (exists) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dest = path.join(backupRoot, stamp, rel);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(abs, dest);
      backup = dest;
    } catch (err) {
      return { ok: false, error: "backup_failed", message: "备份失败，为安全起见没有撤销：" + String((err && err.message) || err) };
    }
  }

  /* 2) 已跟踪 → 回退到 HEAD；HEAD 里没有 → 这是新文件，移走（备份里已有）。 */
  if (head.tracked) {
    const r = git(cwd, ["checkout", "HEAD", "--", rel]);
    if (!r.ok) {
      return { ok: false, error: "checkout_failed", message: "回退失败：" + (r.error || "git checkout 出错"), backup };
    }
    return { ok: true, action: "restored", path: rel, backup };
  }

  if (!exists) return { ok: false, error: "file_missing", message: "这个文件已经不在了，可能之前撤过。" };
  try {
    fs.rmSync(abs, { force: true });
  } catch (err) {
    return { ok: false, error: "remove_failed", message: "移走新文件失败：" + String((err && err.message) || err), backup };
  }
  return { ok: true, action: "removed", path: rel, backup };
}

module.exports = { revertFile, insideRoot };
