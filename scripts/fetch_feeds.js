#!/usr/bin/env node
"use strict";

/**
 * fetch_feeds —— 把所有绑了信源的群拉一遍（给定时任务/手动跑）
 *
 *   node scripts/fetch_feeds.js            # 今天
 *   node scripts/fetch_feeds.js --day 2026-12-05
 *   node scripts/fetch_feeds.js --room room-xxx
 *
 * 退出码：只要有群成功就是 0；全部失败是 1（定时任务据此判断）。
 */
const fs = require("fs");
const path = require("path");
const feed = require("../hosts/shared/feed_ingest");

const ROOT = path.resolve(__dirname, "..");
const ROOMS = path.join(ROOT, "data/desktop/rooms.json");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  const day = arg("day", "");
  const only = arg("room", "");
  const rooms = JSON.parse(fs.readFileSync(ROOMS, "utf8")).rooms || [];
  const targets = rooms.filter((r) => (r.feeds || []).length && (!only || r.id === only));
  if (!targets.length) {
    console.log("没有绑信源的群（先跑 node scripts/bind_room_feeds.js --room <id> --add <url> --apply）");
    return 0;
  }
  let anyOk = false;
  for (const room of targets) {
    const r = await feed.ingestRoomFeeds({
      dataRoot: path.join(ROOT, "data"),
      room,
      feeds: room.feeds,
      day: day || undefined,
    });
    if (r.ok) anyOk = true;
    console.log(
      (r.ok ? "● " : "○ ") + room.id + " " + (room.title || "") +
      "  新增 " + (r.added || 0) + " / 抓到 " + (r.fetched || 0) + " / 重复 " + (r.duplicates || 0) +
      (r.file ? "  → " + r.file : ""),
    );
    for (const s of r.sources || []) {
      if (!s.ok) console.log("    ! " + s.name + "  " + s.error);
    }
  }
  return anyOk ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
