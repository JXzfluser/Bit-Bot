"use strict";

/**
 * 排程任务文件的读 / 写。
 *
 * 为什么单独一层：`host-routines.json` 是**行**语义（tick 逐行判到期），
 * 而 id 才是任务的身份。历史上同一条 smoke 被写了 4 行同名 `r--daily`，
 * 其中 3 行没有 `next_due`，于是每分钟都“到期”，一天写上千个 fire 文件。
 * 去重不能只在写入端做一次 —— 老文件已经在磁盘上，读取端也得合。
 *
 * 合并规则：同 id 取信息最全的一行（有 `last_fired_at` 优先，其次有
 * `next_due`），并把两边字段补齐；不丢 prompt 之类只出现在某一行的字段。
 */

const fs = require("fs");
const path = require("path");

function dedupeRoutines(rows) {
  const byId = new Map();
  const score = (r) => (r && r.last_fired_at ? 2 : 0) + (r && r.next_due ? 1 : 0);
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !r.id) continue;
    const prev = byId.get(r.id);
    if (!prev) {
      byId.set(r.id, r);
      continue;
    }
    const winner = score(r) > score(prev) ? r : prev;
    const loser = winner === r ? prev : r;
    byId.set(r.id, {
      ...loser,
      ...winner,
      last_fired_at: winner.last_fired_at || loser.last_fired_at,
      next_due: winner.next_due || loser.next_due,
    });
  }
  return [...byId.values()];
}

function readRoutines(file) {
  try {
    if (!fs.existsSync(file)) return [];
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return dedupeRoutines(Array.isArray(raw) ? raw : []);
  } catch (_) {
    return [];
  }
}

function writeRoutines(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(dedupeRoutines(rows), null, 2));
}

module.exports = { dedupeRoutines, readRoutines, writeRoutines };
