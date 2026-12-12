#!/usr/bin/env node
"use strict";

/**
 * 一次性收口：把 routines 里的重名任务合成一行，旧日志按月归档。
 *
 * 只做两件事，都可回滚：
 *   1. host-routines.json 先去重，原件备份到 archive/host-routines-<ts>.json；
 *   2. fire-*.json / daemon-sweep-*.json 只留最近 N 个，其余按月份并进
 *      archive/*.jsonl.gz 后再删原文件。
 *
 * 用法：
 *   node scripts/compact_routine_logs.js --dry-run
 *   node scripts/compact_routine_logs.js
 *   node scripts/compact_routine_logs.js --keep-fire 500 --keep-sweep 200
 */
const fs = require("fs");
const path = require("path");
const { rotateRoutineLogs } = require(path.join(__dirname, "..", "hosts/shared/routine_log_rotation.js"));

const REPO = path.join(__dirname, "..");
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  if (i < 0) return dflt;
  const v = Number(args[i + 1]);
  return Number.isFinite(v) ? v : dflt;
};
const dry = args.includes("--dry-run");
const dir = path.resolve(process.env.BITBOT_DATA_ROOT || path.join(REPO, "data"), "routines");
const routinesPath = path.join(dir, "host-routines.json");
const keepFire = flag("--keep-fire", 500);
const keepSweep = flag("--keep-sweep", 200);
const keepDraft = flag("--keep-draft", 500);

function bytes(n) {
  if (n > 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + "M";
  if (n > 1024) return (n / 1024).toFixed(1) + "K";
  return n + "B";
}
function dirSize(d) {
  let total = 0;
  for (const name of fs.readdirSync(d)) {
    const st = fs.statSync(path.join(d, name));
    if (st.isFile()) total += st.size;
  }
  return total;
}

function main() {
  if (!fs.existsSync(dir)) {
    console.log("没有 " + dir + "，无事可做");
    return;
  }
  const before = { files: fs.readdirSync(dir).length, size: dirSize(dir) };

  /* 1. 任务去重（只处理文件里已有的重复 id） */
  let rows = [];
  try {
    rows = JSON.parse(fs.readFileSync(routinesPath, "utf8"));
  } catch (_) {
    rows = [];
  }
  const seen = new Set();
  const kept = [];
  const dropped = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !r.id) { kept.push(r); continue; }
    if (seen.has(r.id)) { dropped.push(r); continue; }
    seen.add(r.id);
    kept.push(r);
  }
  console.log("tasks: " + rows.length + " → " + kept.length + "（重复 " + dropped.length + "）");
  if (!dry && dropped.length) {
    const archive = path.join(dir, "archive");
    fs.mkdirSync(archive, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.writeFileSync(path.join(archive, "host-routines-" + stamp + ".json"), JSON.stringify(rows, null, 2));
    fs.writeFileSync(routinesPath, JSON.stringify(kept, null, 2));
    console.log("原件已备份: archive/host-routines-" + stamp + ".json");
  }

  /* 2. 日志轮转 */
  if (dry) {
    const count = (re) => fs.readdirSync(dir).filter((n) => re.test(n)).length;
    console.log("logs: fire=" + count(/^fire-.*\.json$/) + " sweep=" + count(/^daemon-sweep-.*\.json$/) + "（dry-run 不归档）");
    const draftsDir = path.join(dir, "drafts");
    console.log("drafts: " + (fs.existsSync(draftsDir) ? fs.readdirSync(draftsDir).length : 0) + "（dry-run 不归档）");
  } else {
    const r = rotateRoutineLogs({ dir, keepFire, keepSweep, keepDraft });
    console.log("logs: 归档 " + r.archived + " 个，保留 " + r.kept + " 个" + (r.errors.length ? "，错误 " + r.errors.length : ""));
    for (const e of r.errors.slice(0, 5)) console.log("  ! " + e);
  }

  const after = { files: fs.readdirSync(dir).length, size: dirSize(dir) };
  console.log("files: " + before.files + " → " + after.files + "；活跃目录 " + bytes(before.size) + " → " + bytes(after.size));
}

main();
