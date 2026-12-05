#!/usr/bin/env node
"use strict";

/**
 * bind_room_feeds —— 给群绑信源（RSS / Atom / JSON feed）
 *
 * 用法：
 *   node scripts/bind_room_feeds.js --list
 *   node scripts/bind_room_feeds.js --room <room_id> --add <url> [--name 名字] [--tier official|media|personal] [--apply]
 *   node scripts/bind_room_feeds.js --room <room_id> --feishu <文档链接|token> [--name 名字] [--apply]
 *   node scripts/bind_room_feeds.js --room <room_id> --feishu <表格链接> [--range A1:F100] [--filter 状态=待写] [--apply]
 *   node scripts/bind_room_feeds.js --room <room_id> --remove <url> [--apply]
 *   node scripts/bind_room_feeds.js --room <room_id> --clear [--apply]
 *
 * 默认干跑，`--apply` 才写盘；写前把 rooms.json 备份到 data/desktop/backups/。
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const ROOMS = path.join(ROOT, "data/desktop/rooms.json");
const BACKUP_DIR = path.join(ROOT, "data/desktop/backups");

function parseArgs(argv) {
  const out = { apply: false, list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") out.apply = true;
    else if (a === "--list") out.list = true;
    else if (a === "--room") out.room = argv[++i];
    else if (a === "--add") out.add = argv[++i];
    else if (a === "--remove") out.remove = argv[++i];
    else if (a === "--clear") out.clear = true;
    else if (a === "--name") out.name = argv[++i];
    else if (a === "--tier") out.tier = argv[++i];
    else if (a === "--feishu") out.feishu = argv[++i];
    else if (a === "--wechat") out.wechat = true;
    else if (a === "--wx-local") out.wxLocal = true;
    else if (a === "--wx-days") out.wxDays = argv[++i];
    else if (a === "--range") out.range = argv[++i];
    else if (a === "--filter") out.filter = argv[++i];
  }
  return out;
}

function loadRooms() {
  const raw = JSON.parse(fs.readFileSync(ROOMS, "utf8"));
  return { raw, rooms: raw.rooms || [] };
}

function backup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const at = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(BACKUP_DIR, "rooms.json.pre-feeds-" + at);
  fs.copyFileSync(ROOMS, dest);
  return dest;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { raw, rooms } = loadRooms();

  if (args.list || (!args.room && !args.add && !args.remove && !args.clear)) {
    for (const r of rooms) {
      const feeds = Array.isArray(r.feeds) ? r.feeds : [];
      console.log((feeds.length ? "● " : "○ ") + r.id + "  " + (r.title || "") + "  feeds=" + feeds.length);
      for (const f of feeds) console.log("    - " + (f.name || "") + "  " + f.url + "  [" + (f.tier || "media") + (f.kind === "feishu_doc" ? " · 飞书文档" : f.kind === "feishu_sheet" ? " · 飞书表格" : f.kind === "feishu_bitable" ? " · 飞书多维表格" : "") + (f.range ? " · range=" + f.range : "") + (f.filter ? " · 只取 " + f.filter : "") + "]");
    }
    console.log("\n共 " + rooms.length + " 个群；有信源的 " + rooms.filter((r) => (r.feeds || []).length).length + " 个。");
    return;
  }

  const room = rooms.find((r) => r.id === args.room);
  if (!room) {
    console.error("room not found: " + args.room);
    process.exit(2);
  }
  const before = JSON.stringify(room.feeds || []);
  if (args.clear) {
    room.feeds = [];
  } else if (args.remove) {
    room.feeds = (room.feeds || []).filter((f) => f.url !== args.remove);
  } else if (args.add || args.feishu || args.wechat || args.wxLocal) {
    const feeds = Array.isArray(room.feeds) ? room.feeds.slice() : [];
    const target = args.wxLocal ? "wechat_local" : args.wechat ? "wechat_mp" : String(args.feishu || args.add);
    /* 飞书三种链接自动判别：/docx/ 文档、/sheets/ 表格、/base/ 多维表格。 */
    const kind = args.wxLocal
      ? "wechat_local"
      : args.wechat
      ? "wechat_mp"
      : !args.feishu
      ? "rss"
      : /\/sheets\//.test(target)
        ? "feishu_sheet"
        : /\/base\//.test(target)
          ? "feishu_bitable"
          : "feishu_doc";
    if (!feeds.some((f) => f.url === target)) {
      feeds.push({
        url: target,
        name: String(args.name || (args.wxLocal ? "公众号本机存档" : args.wechat ? "公众号（历史+阅读数据）" : args.feishu ? "飞书文档" : target)),
        tier: String(args.tier || "media"),
        kind,
        ...(args.wxDays ? { days: Number(args.wxDays) || 7 } : {}),
        ...(args.range ? { range: String(args.range) } : {}),
        ...(args.filter ? { filter: String(args.filter) } : {}),
        ...(args.wxDays ? { days: Number(args.wxDays) || 7 } : {}),
        added_at: new Date().toISOString(),
      });
    }
    room.feeds = feeds;
  } else {
    console.error("nothing to do: pass --add/--remove/--clear (or --list)");
    process.exit(2);
  }
  const after = JSON.stringify(room.feeds || []);
  console.log((before === after ? "（无变化）" : "将写入：") + room.id + "  feeds=" + (room.feeds || []).length);
  if (!args.apply) {
    console.log("干跑：加 --apply 才写盘。");
    return;
  }
  if (before === after) return;
  const bak = backup();
  fs.writeFileSync(ROOMS, JSON.stringify(raw, null, 2), "utf8");
  console.log("已写入；备份 " + bak);
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
