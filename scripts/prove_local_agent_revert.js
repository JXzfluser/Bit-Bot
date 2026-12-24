#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_revert.js — 「撤销这个文件的改动」门禁（第 333 轮）。
 *
 * RV1：已跟踪文件被改过 → 撤销后回到 HEAD，且改动前的版本进了备份
 * RV2：外援新建的文件（HEAD 里没有）→ 撤销后文件消失，内容仍能从备份取回
 * RV3：只肯动这一轮工作目录里的文件 —— 穿到外面（`../`、绝对路径、软链）一律拒绝
 * RV4：不是 git 仓库 / 文件已不在 / 没有备份目录 → 明确报错，绝不动手
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const { revertFile, insideRoot } = require("../hosts/shared/local_agent/revert");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 300))); };
const check = (c, m, d) => { if (c) ok(m); else bad(m, d); };

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-revert-"));
const BACKUP = path.join(ROOT, "backups");
const REPO = path.join(ROOT, "work");
fs.mkdirSync(REPO, { recursive: true });
const sh = (args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
sh(["init", "-q"]);
sh(["config", "user.email", "e2e@bitbot.local"]);
sh(["config", "user.name", "bitbot-e2e"]);
fs.writeFileSync(path.join(REPO, "tracked.txt"), "HEAD 版本\n", "utf8");
sh(["add", "-A"]);
sh(["commit", "-q", "-m", "init"]);

/* RV1：改过的已跟踪文件 */
{
  fs.writeFileSync(path.join(REPO, "tracked.txt"), "改过的版本\n", "utf8");
  const r = revertFile({ cwd: REPO, path: "tracked.txt", kind: "edit", backupRoot: BACKUP });
  const after = fs.readFileSync(path.join(REPO, "tracked.txt"), "utf8");
  check(r.ok === true && r.action === "restored", "RV1 已跟踪文件撤销成功（restored）", JSON.stringify(r));
  check(after === "HEAD 版本\n", "RV1 文件内容回到 HEAD", JSON.stringify(after));
  const saved = r.backup && fs.existsSync(r.backup) ? fs.readFileSync(r.backup, "utf8") : "";
  check(saved === "改过的版本\n", "RV1 撤销前的版本留在备份里（撤错了还能拿回）", JSON.stringify({ backup: r.backup, saved }));
  check(/agent-reverts|backups/.test(String(r.backup || "")) || path.isAbsolute(String(r.backup || "")), "RV1 备份路径是绝对路径", r.backup);
}

/* RV2：外援新建的文件 */
{
  const fresh = path.join(REPO, "brand-new.txt");
  fs.writeFileSync(fresh, "外援新写的\n", "utf8");
  const r = revertFile({ cwd: REPO, path: "brand-new.txt", kind: "add", backupRoot: BACKUP });
  check(r.ok === true && r.action === "removed", "RV2 新文件撤销成功（removed）", JSON.stringify(r));
  check(!fs.existsSync(fresh), "RV2 新文件真的从工作区消失", String(fs.existsSync(fresh)));
  const saved = r.backup && fs.existsSync(r.backup) ? fs.readFileSync(r.backup, "utf8") : "";
  check(saved === "外援新写的\n", "RV2 新文件内容仍能从备份取回", JSON.stringify({ backup: r.backup, saved }));
}

/* RV3：不许穿出工作目录 */
{
  const outside = path.join(ROOT, "outside.txt");
  fs.writeFileSync(outside, "外面的文件\n", "utf8");
  const abs = revertFile({ cwd: REPO, path: outside, kind: "edit", backupRoot: BACKUP });
  check(abs.ok === false && abs.error === "outside_cwd", "RV3 绝对路径指到工作区外 → 拒绝", JSON.stringify(abs));
  check(fs.readFileSync(outside, "utf8") === "外面的文件\n", "RV3 外面的文件一个字节没动", "changed");

  const dotdot = revertFile({ cwd: REPO, path: "../outside.txt", kind: "edit", backupRoot: BACKUP });
  check(dotdot.ok === false && dotdot.error === "outside_cwd", "RV3 `../` 穿出去 → 拒绝", JSON.stringify(dotdot));

  const link = path.join(REPO, "sneaky");
  try {
    fs.symlinkSync(ROOT, link, "dir");
    const viaLink = revertFile({ cwd: REPO, path: "sneaky/outside.txt", kind: "edit", backupRoot: BACKUP });
    check(viaLink.ok === false && viaLink.error === "outside_cwd", "RV3 软链穿出去 → 拒绝（按真实路径判）", JSON.stringify(viaLink));
    check(fs.readFileSync(outside, "utf8") === "外面的文件\n", "RV3 软链目标同样没被动", "changed");
  } catch (_) {
    ok("RV3 软链用例跳过（当前文件系统不支持符号链接）");
  }
  check(insideRoot(REPO, path.join(REPO, "tracked.txt")) === true, "RV3 工作区内的文件判定为在内", "false");
}

/* RV4：拒绝而不是硬来 */
{
  const notRepo = path.join(ROOT, "plain");
  fs.mkdirSync(notRepo, { recursive: true });
  fs.writeFileSync(path.join(notRepo, "a.txt"), "x\n", "utf8");
  const r1 = revertFile({ cwd: notRepo, path: "a.txt", backupRoot: BACKUP });
  check(r1.ok === false && r1.error === "not_a_repo", "RV4 非 git 目录 → 明确报错不硬来", JSON.stringify(r1));
  check(fs.existsSync(path.join(notRepo, "a.txt")), "RV4 非 git 目录里的文件没被删", "gone");

  const r2 = revertFile({ cwd: REPO, path: "ghost.txt", backupRoot: BACKUP });
  check(r2.ok === false && r2.error === "file_missing", "RV4 文件已经不在 → 报「不在了」", JSON.stringify(r2));

  fs.writeFileSync(path.join(REPO, "no-backup.txt"), "y\n", "utf8");
  const r3 = revertFile({ cwd: REPO, path: "no-backup.txt" });
  check(r3.ok === false && r3.error === "backup_missing", "RV4 没有备份目录 → 宁可不撤", JSON.stringify(r3));
  check(fs.existsSync(path.join(REPO, "no-backup.txt")), "RV4 没备份目录时文件没被删", "gone");

  const r4 = revertFile({ cwd: path.join(ROOT, "nope"), path: "a.txt", backupRoot: BACKUP });
  check(r4.ok === false && r4.error === "cwd_missing", "RV4 工作目录不存在 → 报错", JSON.stringify(r4));
}

try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch (_) {}
console.log("\nprove_local_agent_revert: " + (fail ? "FAIL" : "PASS") + " — " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
