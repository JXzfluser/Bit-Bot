"use strict";

/**
 * lib_main_source.js — 主进程「源文本」合并读取（第 155 轮）。
 *
 * 为什么需要：主进程的 IPC handler 按域拆到了 hosts/desktop/ipc/*.js（第 154/155 轮起），
 * 断言「main.js 里有没有某个通道 / 某段接线」的门禁如果只读 main.js 会开始假红/假绿。
 * 统一读 main.js + ipc/ 下所有域文件（按名排序，确定性）。
 *
 * 与 scripts/lib_ui_source.js 同一套思路（渲染层源 ← index.html + i18n_dict + app_main + features/*）。
 * 注意：只给「按源文本断言接线」的门禁使用；量行数/体积预算的门禁仍读 main.js 本体。
 */

const fs = require("fs");
const path = require("path");

function mainSourceFiles(repo) {
  const root = path.resolve(repo);
  const files = [path.join(root, "hosts/desktop/main.js")];
  const ipcDir = path.join(root, "hosts/desktop/ipc");
  if (fs.existsSync(ipcDir)) {
    for (const name of fs.readdirSync(ipcDir).filter((f) => f.endsWith(".js")).sort()) {
      files.push(path.join(ipcDir, name));
    }
  }
  return files.filter((p) => fs.existsSync(p));
}

function readMainSource(repo) {
  return mainSourceFiles(repo).map((p) => fs.readFileSync(p, "utf8")).join("\n");
}

module.exports = { mainSourceFiles, readMainSource };
