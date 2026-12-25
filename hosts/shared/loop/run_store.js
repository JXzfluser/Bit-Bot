"use strict";

/**
 * LOOP run 的落盘存储（第 344 轮）。
 *
 * 一条 run = `data/loops/runs/<runId>.json`；写入先写临时文件再 rename，
 * 半截 JSON 不算状态（与 goal_store 同一套纪律）。runner 只认 `{ save(state) }`，
 * 这里多给 load / list / remove，给「今天需要你决定什么」读模型和桌面端用。
 */

const fs = require("fs");
const path = require("path");

const VERSION = 1;

function safeId(v) {
  return String(v || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
}

function runsDir(dataRoot) {
  return path.join(String(dataRoot || ""), "loops", "runs");
}

function runFile(dataRoot, runId) {
  return path.join(runsDir(dataRoot), safeId(runId) + ".json");
}

function writeAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now().toString(36);
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

function readOne(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || !raw.id) return null;
    return raw;
  } catch (_) {
    return null; /* 坏文件当不存在，不让一条脏数据把整张列表带崩 */
  }
}

function createRunStore(dataRoot) {
  const dir = runsDir(dataRoot);

  /** runner 的 store 契约：save(state)。返回保存后的 state。 */
  async function save(state) {
    if (!state || !state.id) return state;
    const id = safeId(state.id);
    const copy = JSON.parse(JSON.stringify(state));
    copy.id = id;
    copy.version = VERSION;
    copy.savedAt = new Date().toISOString();
    writeAtomic(path.join(dir, id + ".json"), copy);
    return copy;
  }

  function load(runId) {
    if (!runId) return null;
    return readOne(runFile(dataRoot, runId));
  }

  function list(filter) {
    const f = filter || {};
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch (_) { names = []; }
    const rows = [];
    for (const n of names) {
      const run = readOne(path.join(dir, n));
      if (!run) continue;
      if (f.status && run.status !== f.status) continue;
      if (f.loopId && run.loopId !== f.loopId) continue;
      rows.push(run);
    }
    rows.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    return rows;
  }

  function remove(runId) {
    try { fs.unlinkSync(runFile(dataRoot, runId)); return true; } catch (_) { return false; }
  }

  return { save, load, list, remove, dir };
}

module.exports = { createRunStore, runsDir, runFile, VERSION };