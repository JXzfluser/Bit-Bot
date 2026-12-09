"use strict";

/**
 * routines 目录的日志轮转。
 *
 * 病根不是「日志多」，是没人收：一次 smoke 留下的 4 条重名 `r--daily`
 * 让每轮 sweep 都判定「到期」，一天能写上千个 fire-*.json；跑久了
 * 3 万个文件、228M，备份和目录遍历都被拖慢。
 *
 * 这里的策略是**归档而不是删**：超过保留数的文件按月份并进
 * `archive/fires-YYYY-MM.jsonl`，原文一行不丢，然后才 unlink 原文件。
 * 只保留最近 N 个，是为了让「刚发生的」仍然一眼可见。
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const KEEP_FIRE = 500;
const KEEP_SWEEP = 200;
/* draft 也是「一次 fire 的产物」，同一场事故留下 2.2 万个。保留最近 500 份
   已足够看清最近在提什么；更早的进归档，需要时还能解出来查。 */
const KEEP_DRAFT = 500;
/* 目录里超过这个数才值得扫一遍排序；平时写入不付这份成本。 */
const TRIGGER = 800;

function monthOf(ms) {
  return new Date(ms).toISOString().slice(0, 7);
}

function pickGroup(name) {
  if (/^fire-.*\.json$/.test(name)) return "fires";
  if (/^daemon-sweep-.*\.json$/.test(name)) return "sweeps";
  if (/^routine-.*\.json$/.test(name)) return "drafts";
  return "";
}

/**
 * @param {object} o
 * @param {string} o.dir            data/routines
 * @param {number} [o.keepFire]
 * @param {number} [o.keepSweep]
 * @returns {{ok:boolean, archived:number, kept:number, errors:string[], skipped?:boolean}}
 */
function rotateRoutineLogs(o) {
  const dir = o && o.dir;
  if (!dir) return { ok: false, archived: 0, kept: 0, errors: ["dir_required"] };
  const keep = {
    fires: Math.max(0, Number(o.keepFire != null ? o.keepFire : KEEP_FIRE)),
    sweeps: Math.max(0, Number(o.keepSweep != null ? o.keepSweep : KEEP_SWEEP)),
    drafts: Math.max(0, Number(o.keepDraft != null ? o.keepDraft : KEEP_DRAFT)),
  };
  const archiveDir = path.join(dir, "archive");
  const errors = [];
  let archived = 0;
  let kept = 0;

  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    return { ok: false, archived: 0, kept: 0, errors: [String(err.message || err)] };
  }

  const groups = { fires: [], sweeps: [], drafts: [] };
  for (const name of names) {
    const g = pickGroup(name);
    if (!g) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      groups[g].push({ name, full, mtime: st.mtimeMs, size: st.size });
    } catch (_) {
      /* 刚被别的进程收走，跳过 */
    }
  }
  /* draft 在 <dir>/drafts 子目录里，不能只扫顶层。 */
  const draftsDir = path.join(dir, "drafts");
  try {
    for (const name of fs.readdirSync(draftsDir)) {
      if (!/^routine-.*\.json$/.test(name)) continue;
      const full = path.join(draftsDir, name);
      try {
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        groups.drafts.push({ name, full, mtime: st.mtimeMs, size: st.size });
      } catch (_) { /* 刚被收走 */ }
    }
  } catch (_) { /* 没有 drafts 目录 */ }

  for (const g of ["fires", "sweeps", "drafts"]) {
    const rows = groups[g].sort((a, b) => b.mtime - a.mtime);
    kept += Math.min(rows.length, keep[g]);
    const excess = rows.slice(keep[g]);
    if (!excess.length) continue;
    try {
      fs.mkdirSync(archiveDir, { recursive: true });
    } catch (err) {
      errors.push("mkdir: " + String(err.message || err));
      continue;
    }
    /* 按月份攒批：同一个月的记录只 append 一次，避免 2 万次小写入。 */
    const buckets = new Map();
    for (const row of excess) {
      const m = monthOf(row.mtime);
      if (!buckets.has(m)) buckets.set(m, []);
      let body = null;
      try {
        body = JSON.parse(fs.readFileSync(row.full, "utf8"));
      } catch (_) {
        body = null;
      }
      buckets.get(m).push(JSON.stringify({ archived_from: row.name, mtime: row.mtime, body }));
    }
    for (const [m, lines] of buckets) {
      /* gzip 允许拼接多个 member：每月一个 .jsonl.gz，边归档边 append，
         `zcat` / `gunzip` 都能正常读，体积约为原文的 1/5。 */
      const out = path.join(archiveDir, g + "-" + m + ".jsonl.gz");
      try {
        fs.appendFileSync(out, zlib.gzipSync(lines.join("\n") + "\n"));
      } catch (err) {
        errors.push("archive " + m + ": " + String(err.message || err));
        continue;
      }
      /* 归档成功才删原文件；失败就留着，宁可多也不丢。 */
      for (const row of excess) {
        if (monthOf(row.mtime) !== m) continue;
        try {
          fs.unlinkSync(row.full);
          archived += 1;
        } catch (err) {
          errors.push("unlink " + row.name + ": " + String(err.message || err));
        }
      }
    }
  }

  return { ok: errors.length === 0, archived, kept, errors };
}

/** 写入路径上的轻量检查：目录不大就直接返回，不排序、不读文件。 */
function maybeRotateRoutineLogs(o) {
  const dir = o && o.dir;
  if (!dir) return { ok: false, skipped: true, reason: "dir_required" };
  let n = 0;
  try {
    n = fs.readdirSync(dir).length;
  } catch (_) {
    return { ok: false, skipped: true, reason: "unreadable" };
  }
  if (n <= TRIGGER) return { ok: true, skipped: true, count: n };
  return rotateRoutineLogs(o);
}

module.exports = { rotateRoutineLogs, maybeRotateRoutineLogs, KEEP_FIRE, KEEP_SWEEP, KEEP_DRAFT, TRIGGER };
