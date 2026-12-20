#!/usr/bin/env node
"use strict";

/**
 * reset_new_user — 把数据根重置成「新用户首次打开」的状态：只留配置，内容全清。
 *
 *   node scripts/reset_new_user.js            # 干跑（默认）：列出会删什么 / 留什么，不动盘
 *   node scripts/reset_new_user.js --yes      # 真删
 *   BITBOT_DATA_ROOT=/tmp/x node scripts/reset_new_user.js --yes
 *
 * 为什么要有这个脚本：
 *   1) 「新用户走查」每轮都要从干净状态起跑，手动删容易把模型/渠道配置一起删掉（再配很烦），
 *      也容易漏删某个运行态文件（run_state / bridge / unread 计数）让走查看到旧数据；
 *   2) 删除边界写死在代码里，评审时能直接看清单，不用凭记忆。
 *
 * 保留（配置 / 凭证 / 安装态 / 产品种子）：
 *   llm/{providers,active,local_links}.json、llm/models-cache/
 *   desktop/{connections,connection-secrets,settings,approval-rules,bot-secrets,bot-templates,
 *            relay,relay-secret,pairing,app-install,mobile-remote}.json|html、desktop/runbooks(.json|/)、desktop/tools/
 *   settings/{local-execution,notify}.json
 *   secrets/、credentials/vault.json、host/、runtime/devices.json、compliance/
 *   git 跟踪的种子文件（*.gitkeep、data/box/ 下的截图、data/workspace/ 下各团队 00-profile 的人设 md）保持 HEAD 内容，
 *   这样仓库不会因为「重置」多出一堆 unstaged 删除。
 *
 * 清掉（用户内容 / 运行态）：
 *   bots/rooms/sessions/tasks/cockpit/computer/bot-abilities、llm/chats.jsonl+turns/、
 *   wechat-mp/、workspace/（除种子）、workspaces/、agents/、agent-context/、approvals/、artifacts/、
 *   memory/、routines/（除 .gitkeep）、settings/panel.json+opens.jsonl+ops/+update-status-*、
 *   credentials/list-*.json、desktop 下的 run_state/bridge/patrol/frames/cu-locks/voice/wechat-mp/
 *   room-deliverables/、以及其余日志 / 缓存 / 导出目录。
 *
 * 附带：desktop/settings.json 的 unread 计数归零（它指向已删会话）。
 *        Electron 的 localStorage（bitbot.lastRoom / lastSessionByBot 等）不在数据根内，
 *        需要「整机像新用户」时另外删掉 userData 下的 Local Storage / Session Storage（先备份）。
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const DATA_ROOT = path.resolve(process.env.BITBOT_DATA_ROOT || path.join(REPO, "data"));
const argv = process.argv.slice(2);
const has = (f) => argv.indexOf(f) >= 0;
const dryRun = !has("--yes");

/* ---------------- 保留清单 ---------------- */

const KEEP_FILES = [
  /* 模型配置 */
  "llm/providers.json",
  "llm/active.json",
  "llm/local_links.json",
  /* 渠道连接 / 本机安装态 / 安全设置 */
  "desktop/connections.json",
  "desktop/connection-secrets.json",
  "desktop/settings.json",
  "desktop/approval-rules.json",
  "desktop/bot-secrets.json",
  "desktop/bot-templates.json",
  "desktop/relay.json",
  "desktop/relay-secret",
  "desktop/pairing.json",
  "desktop/app-install.json",
  "desktop/mobile-remote.html",
  "desktop/runbooks.json",
  /* 设置 */
  "settings/local-execution.json",
  "settings/notify.json",
  /* 凭证 / 设备 / 合规 */
  "credentials/vault.json",
  "host/devices.json",
  "host/turn-token",
  "runtime/devices.json",
  "compliance/content-blocklist.txt",
];

const KEEP_DIRS = [
  "llm/models-cache",
  "desktop/tools",
  "desktop/runbooks",
  "secrets",
];

function isKept(rel) {
  const norm = rel.split(path.sep).join("/");
  if (KEEP_FILES.includes(norm)) return true;
  for (const d of KEEP_DIRS) {
    if (norm === d || norm.startsWith(d + "/")) return true;
  }
  if (path.basename(norm) === ".gitkeep") return true;
  return false;
}

function gitTrackedData() {
  try {
    const out = execFileSync("git", ["-C", REPO, "ls-files", "-z", "--", "data"], { encoding: "utf8" });
    return new Set(out.split("\0").filter(Boolean).map((p) => path.resolve(REPO, p)));
  } catch (_) {
    return new Set();
  }
}

/* ---------------- 扫描 ---------------- */

if (!fs.existsSync(DATA_ROOT)) {
  console.error("数据根不存在：" + DATA_ROOT);
  process.exit(1);
}

const tracked = DATA_ROOT === path.join(REPO, "data") ? gitTrackedData() : new Set();
const keepList = [];
const delList = [];
const keptTracked = [];

function walk(dir) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const ent of ents) {
    const abs = path.join(dir, ent.name);
    const rel = path.relative(DATA_ROOT, abs);
    if (ent.isDirectory()) {
      if (isKept(rel)) {
        keepList.push(rel + "/");
      } else {
        walk(abs);
      }
    } else {
      if (isKept(rel)) keepList.push(rel);
      else if (tracked.has(abs)) keptTracked.push(rel);
      else delList.push(rel);
    }
  }
}
walk(DATA_ROOT);

console.log("数据根：" + DATA_ROOT);
console.log("保留（配置）  " + keepList.length + " 项");
console.log("保留（git跟踪种子） " + keptTracked.length + " 项");
console.log("待删除（内容/运行态） " + delList.length + " 项");
const byTop = {};
for (const r of delList) {
  const top = r.split(path.sep)[0];
  byTop[top] = (byTop[top] || 0) + 1;
}
const tops = Object.keys(byTop).sort();
for (const t of tops) console.log("  - " + t + "/  (" + byTop[t] + ")");

if (dryRun) {
  console.log("\n干跑：未删除任何文件。加 --yes 执行。");
  process.exit(0);
}

/* ---------------- 删除 ---------------- */

let removedRows = 0;
let removedFiles = 0;
for (const rel of delList) {
  const abs = path.join(DATA_ROOT, rel);
  try {
    const st = fs.statSync(abs);
    fs.unlinkSync(abs);
    removedRows++;
    if (st.isFile()) removedFiles++;
  } catch (e) {
    console.error("删除失败 " + rel + " — " + e.message);
    process.exitCode = 1;
  }
}

/* 清空目录：从深到浅删掉空目录（保留配置目录和还装着种子的目录） */
function pruneEmpty(dir) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const ent of ents) {
    if (!ent.isDirectory()) continue;
    const abs = path.join(dir, ent.name);
    pruneEmpty(abs);
    try {
      if (fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
    } catch (_) { /* 非空或已被删 */ }
  }
}
pruneEmpty(DATA_ROOT);

/* 清 unread 计数（指向已删会话的未读红点） */
const settingsPath = path.join(DATA_ROOT, "desktop", "settings.json");
try {
  const s = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  if (s && s.unread && Object.keys(s.unread).length) {
    s.unread = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s, null, 2) + "\n");
    console.log("已清空 settings.json 的 unread 计数");
  }
} catch (_) { /* 没有 settings.json 就算了 */ }

console.log("\n已删除 " + removedRows + " 个文件。");
console.log("保留配置 " + keepList.length + " 项，种子 " + keptTracked.length + " 项仍在。");