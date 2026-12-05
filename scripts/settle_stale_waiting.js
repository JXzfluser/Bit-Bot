#!/usr/bin/env node
"use strict";

/**
 * settle_stale_waiting — 把历史遗留的 waiting 结案（默认只打印，--apply 才写）
 *
 * 背景：Task 实体过去从不写 running（task_view.js 记的 R-12），于是
 * 「你答过了」这件事只体现在转录里，tasks.json 一直说「还有人等你拍板」。
 * 界面靠启发式把这类藏起来 ⇒ 数据和界面各说一套。
 *
 * 这个脚本用**同一份判据**（hosts/desktop/task_settle.js）把它写进数据：
 *   waiting + 问题之后有用户发言 ⇒ answered（答复原文留档，标「已答未出产物」）
 *   waiting + 没有用户发言 ⇒ 保持 waiting（**真的**还得你答）
 *   群已删 / 没时间戳 ⇒ 不动，只报数
 *
 * 用法：
 *   node scripts/settle_stale_waiting.js            # 干跑，只打印
 *   node scripts/settle_stale_waiting.js --apply    # 落盘（先备份到 data/desktop/backups/）
 */

const fs = require("fs");
const path = require("path");
const { settleAnsweredWaits } = require("../hosts/desktop/task_settle");

const ROOT = path.join(__dirname, "..");
const DATA = process.env.BITBOT_DATA_DIR || path.join(ROOT, "data", "desktop");
const ROOMS = path.join(DATA, "rooms.json");
const TASKS = path.join(DATA, "tasks.json");

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function backup(p) {
  const dir = path.join(DATA, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, `${path.basename(p)}.pre-settle-${stamp()}`);
  fs.copyFileSync(p, dst);
  return dst;
}

const apply = process.argv.includes("--apply");
const roomsDoc = readJson(ROOMS, { rooms: [] });
const tasksDoc = readJson(TASKS, { tasks: [] });
const rooms = Array.isArray(roomsDoc.rooms) ? roomsDoc.rooms : [];
const tasks = Array.isArray(tasksDoc.tasks) ? tasksDoc.tasks : [];

const res = settleAnsweredWaits(rooms, tasks);
const roomTitle = new Map(rooms.map((r) => [String(r.id), String(r.title || r.id)]));

console.log(`settle_stale_waiting — ${tasks.length} 个任务，waiting ${tasks.filter((t) => t.state === "waiting").length} 个`);
console.log(`  可结案（答过了）: ${res.settled.length}`);
for (const s of res.settled) console.log(`    · ${roomTitle.get(String(s.room_id)) || s.room_id} → 答复「${s.answer}」`);
console.log(`  仍要你答: ${res.kept.length}`);
for (const k of res.kept) console.log(`    · ${roomTitle.get(String(k.room_id)) || k.room_id} · ${String(k.question || k.task || "").slice(0, 40)}`);
if (res.skipped.length) console.log(`  跳过（群已删/无时间戳）: ${res.skipped.length}`);

if (!apply) {
  console.log("\n干跑结束。加 --apply 才落盘（会先备份）。");
  process.exit(0);
}
if (!res.settled.length) {
  console.log("\n没有要结案的，未写文件。");
  process.exit(0);
}

const b1 = backup(ROOMS);
const b2 = backup(TASKS);
fs.writeFileSync(TASKS, JSON.stringify({ version: tasksDoc.version || 1, tasks: res.tasks }, null, 2));
console.log(`\n已写入 ${TASKS}`);
console.log(`备份：${path.basename(b1)} / ${path.basename(b2)}`);
