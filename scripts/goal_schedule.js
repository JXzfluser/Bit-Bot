#!/usr/bin/env node
"use strict";

/**
 * goal_schedule — 给 Goal v1 装一个每天固定时刻的唤醒源。
 *
 * 用法：
 *   node scripts/goal_schedule.js --print          # macOS 打印 launchd plist；其他平台打印 cron 行
 *   node scripts/goal_schedule.js --print --format cron
 *   node scripts/goal_schedule.js --install        # macOS 写入 ~/Library/LaunchAgents（不主动 load）
 *   node scripts/goal_schedule.js --install --load # 写入后 bootstrap 到当前用户 launchd
 *   node scripts/goal_schedule.js --uninstall
 *
 * 约定：
 *   - 计划任务只调用 `goal_tick.js --local`：不依赖 runtime server / token；
 *   - 需要本机有内核（开发 checkout 的 moon 或 BITBOT_KERNEL_BIN）；
 *   - 只生成/安装计划文件，不替人执行；`--load` 才真的交给 launchd。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const LABEL = "com.bitbot.goal-tick";
const DATA_ROOT = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(REPO, "data");
const HOUR = Math.max(0, Math.min(23, Number(process.env.BITBOT_GOAL_HOUR || 9) || 9));
const MINUTE = Math.max(0, Math.min(59, Number(process.env.BITBOT_GOAL_MINUTE || 0) || 0));
const LOG_DIR = path.join(DATA_ROOT, "goals");
const LOG_FILE = path.join(LOG_DIR, "goal-tick.log");
const AGENT_DIR = process.env.BITBOT_GOAL_AGENT_DIR
  ? path.resolve(process.env.BITBOT_GOAL_AGENT_DIR)
  : path.join(os.homedir(), "Library", "LaunchAgents");
const PLIST = path.join(AGENT_DIR, LABEL + ".plist");
const IS_MAC = process.platform === "darwin";

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

function xml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function envPairs() {
  const env = { BITBOT_DATA_ROOT: DATA_ROOT };
  if (process.env.BITBOT_KERNEL_BIN) env.BITBOT_KERNEL_BIN = process.env.BITBOT_KERNEL_BIN;
  if (process.env.MOON_BIN) env.MOON_BIN = process.env.MOON_BIN;
  if (process.env.BITBOT_MOON_TARGET) env.BITBOT_MOON_TARGET = process.env.BITBOT_MOON_TARGET;
  if (process.env.PATH) env.PATH = process.env.PATH;
  return env;
}

function plistText() {
  const env = envPairs();
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key><string>" + xml(LABEL) + "</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    "    <string>" + xml(process.execPath) + "</string>",
    "    <string>" + xml(path.join(REPO, "scripts", "goal_tick.js")) + "</string>",
    "    <string>--local</string>",
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...Object.keys(env)
      .sort()
      .map((k) => "    <key>" + xml(k) + "</key><string>" + xml(env[k]) + "</string>"),
    "  </dict>",
    "  <key>StartCalendarInterval</key>",
    "  <dict>",
    "    <key>Hour</key><integer>" + HOUR + "</integer>",
    "    <key>Minute</key><integer>" + MINUTE + "</integer>",
    "  </dict>",
    "  <key>RunAtLoad</key><false/>",
    "  <key>StandardOutPath</key><string>" + xml(LOG_FILE) + "</string>",
    "  <key>StandardErrorPath</key><string>" + xml(LOG_FILE) + "</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function cronLine() {
  const env = envPairs();
  const envPrefix = Object.keys(env)
    .filter((k) => k !== "PATH")
    .map((k) => k + "=" + JSON.stringify(env[k]))
    .join(" ");
  return (
    MINUTE + " " + HOUR + " * * * cd " + JSON.stringify(REPO) + " && " +
    envPrefix + " " + JSON.stringify(process.execPath) + " " +
    JSON.stringify(path.join(REPO, "scripts", "goal_tick.js")) + " --local >> " +
    JSON.stringify(LOG_FILE) + " 2>&1"
  );
}

function install(opts = {}) {
  if (!IS_MAC) {
    console.log("当前平台不是 macOS，无法写入 launchd；把下面一行加到 crontab -e：\n" + cronLine());
    return 0;
  }
  fs.mkdirSync(AGENT_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.writeFileSync(PLIST, plistText(), "utf8");
  console.log("已写入 launchd： " + PLIST);
  console.log("调度：每天 " + String(HOUR).padStart(2, "0") + ":" + String(MINUTE).padStart(2, "0") + " → goal_tick.js --local");
  if (opts.load) {
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const bootstrap = spawnSync("launchctl", ["bootstrap", "gui/" + uid, PLIST], { encoding: "utf8" });
    if (bootstrap.status !== 0) {
      console.error("launchctl bootstrap 失败：" + (bootstrap.stderr || bootstrap.stdout || "unknown"));
      return 1;
    }
    console.log("已加载到 launchd（gui/" + uid + "）");
  } else {
    console.log("尚未加载；启用：launchctl bootstrap gui/$(id -u) " + JSON.stringify(PLIST));
  }
  return 0;
}

function uninstall() {
  if (!IS_MAC) {
    console.log("当前平台不是 macOS，请自行从 crontab 删除 goal_tick 行。");
    return 0;
  }
  if (!fs.existsSync(PLIST)) {
    console.log("没有找到计划文件：" + PLIST);
    return 0;
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  spawnSync("launchctl", ["bootout", "gui/" + uid + "/" + LABEL], { encoding: "utf8" });
  fs.unlinkSync(PLIST);
  console.log("已移除：" + PLIST);
  return 0;
}

function main() {
  if (process.argv.includes("--uninstall")) return uninstall();
  if (process.argv.includes("--install")) return install({ load: process.argv.includes("--load") });
  const fmt = String(arg("format", "") || "");
  if (IS_MAC && fmt !== "cron") console.log(plistText());
  else console.log(cronLine());
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

module.exports = { plistText, cronLine, PLIST };
