#!/usr/bin/env node
"use strict";

/**
 * 把「群」绑到一个仓库（代码交付的落点）。干跑优先，`--apply` 才写。
 *
 *   node scripts/bind_room_repo.js --list
 *   node scripts/bind_room_repo.js --room room-xxxx --repo /abs/path/to/repo          # 干跑，只检查
 *   node scripts/bind_room_repo.js --room room-xxxx --repo /abs/path/to/repo --apply  # 写入 rooms.json
 *   node scripts/bind_room_repo.js --room room-xxxx --unbind --apply                  # 解绑，回到私有工位
 *
 * 绑上之后：这个群的每个任务起一棵 git worktree（`data/workspace/<群名>/work/<短号>`），
 * 成员的读写/打补丁/跑测试都在那棵树里；收口时 commit + 导出补丁到群目录。
 * 用户自己的工作区不动 —— 合不合由人决定。
 */

const fs = require("fs");
const path = require("path");
const worktree = require("../hosts/shared/room_worktree");

const DATA_ROOT = path.resolve(__dirname, "..", "data");
const ROOMS = path.join(DATA_ROOT, "desktop", "rooms.json");

function readRooms() {
  const raw = JSON.parse(fs.readFileSync(ROOMS, "utf8"));
  const list = Array.isArray(raw) ? raw : raw.rooms || [];
  return { raw, list };
}

function writeRooms(raw, list) {
  const out = Array.isArray(raw) ? list : Object.assign({}, raw, { rooms: list });
  const tmp = ROOMS + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
  fs.renameSync(tmp, ROOMS);
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? String(argv[i + 1] || "") : "";
  };
  const apply = argv.includes("--apply");
  const { raw, list } = readRooms();

  if (argv.includes("--list") || (!arg("--room") && !argv.includes("--unbind"))) {
    console.log("群 → 仓库绑定现状：");
    for (const r of list) {
      const b = worktree.bindingOf(r);
      console.log("  " + String(r.id) + "  " + String(r.title) + "  →  " + (b ? b.repo : "（私有工位）"));
    }
    return 0;
  }

  const roomId = arg("--room");
  const room = list.find((r) => r && String(r.id) === roomId);
  if (!room) {
    console.error("找不到群：" + roomId);
    return 2;
  }

  if (argv.includes("--unbind")) {
    if (!room.work) {
      console.log("这个群本来就没绑仓库，不用解绑。");
      return 0;
    }
    console.log("解绑：" + room.title + "（原来的 " + String((room.work && room.work.repo) || "") + "）");
    if (!apply) {
      console.log("干跑结束。加 --apply 才写。");
      return 0;
    }
    delete room.work;
    writeRooms(raw, list);
    console.log("已解绑。后续任务回到私有工位。");
    return 0;
  }

  const repo = path.resolve(arg("--repo") || "");
  if (!arg("--repo")) {
    console.error("缺 --repo <路径>");
    return 2;
  }
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) {
    console.error("仓库路径不存在或不是目录：" + repo);
    return 2;
  }
  if (!worktree.isGitRepo(repo)) {
    console.error("不是 git 仓库（没有 .git 或不在工作树里）：" + repo);
    return 2;
  }

  console.log("目标群：" + room.title + "（" + room.id + "）");
  console.log("绑到仓库：" + repo);
  console.log("落点：data/workspace/" + room.title + "/work/<任务短号>（git worktree，分支 bitbot/<群短号>/<任务短号>）");
  console.log("约束：成员只在这棵工作树里改；收口 commit + 导出补丁；用户 checkout 不动。");
  if (!apply) {
    console.log("干跑结束。加 --apply 才写。");
    return 0;
  }
  room.work = { kind: "repo", repo, mode: "rw", bound_at: new Date().toISOString() };
  writeRooms(raw, list);
  console.log("已绑定。");
  return 0;
}

process.exit(main());
