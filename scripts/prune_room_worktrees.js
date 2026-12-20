#!/usr/bin/env node
"use strict";

/**
 * 砍掉房间任务留下的嵌套仓库克隆（data/workspace/<room>/work/<id>）。
 * 默认只列清单；加 --apply 才删除。
 *
 *   node scripts/prune_room_worktrees.js
 *   node scripts/prune_room_worktrees.js --apply
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DATA = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(ROOT, "data");
const APPLY = process.argv.includes("--apply");

function rmRecursive(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function main() {
  const base = path.join(DATA, "workspace");
  if (!fs.existsSync(base)) {
    console.log("no workspace dir");
    return;
  }
  const hits = [];
  for (const room of fs.readdirSync(base)) {
    const work = path.join(base, room, "work");
    if (!fs.existsSync(work)) continue;
    for (const id of fs.readdirSync(work)) {
      const p = path.join(work, id);
      try {
        if (!fs.statSync(p).isDirectory()) continue;
      } catch (_) {
        continue;
      }
      const looksLikeRepo =
        fs.existsSync(path.join(p, ".git")) ||
        fs.existsSync(path.join(p, "moon.mod")) ||
        fs.existsSync(path.join(p, "hosts"));
      hits.push({ path: p, room, id, looksLikeRepo });
    }
  }

  console.log("found", hits.length, "work dirs; apply=", APPLY);
  for (const h of hits) {
    console.log((h.looksLikeRepo ? "REPO" : "dir "), path.relative(ROOT, h.path));
    if (APPLY) {
      rmRecursive(h.path);
      console.log("  removed");
    }
  }
  if (!APPLY && hits.length) {
    console.log("re-run with --apply to delete");
  }
}

main();
