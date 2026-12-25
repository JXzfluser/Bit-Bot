#!/usr/bin/env node
"use strict";

/**
 * loop_decisions.js — 「今天需要你决定什么」（第 344 轮）。
 *
 * 用法：
 *   node scripts/loop_decisions.js                       # 读 <repo>/data
 *   node scripts/loop_decisions.js --data-root /tmp/d
 *   node scripts/loop_decisions.js --json                # 给桌面端 / 手机 / 脚本用
 *
 * 只读：停在 human gate 的 run、失败的 run、被挡或预算用尽的目标。没有就直说没有。
 */

const path = require("path");
const { decideToday, describeDecision } = require("../hosts/shared/loop/decisions");

const REPO = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = {};
  const list = argv.slice(2);
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = list[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv);
  const dataRoot = path.resolve(String(args["data-root"] || path.join(REPO, "data")));
  const report = decideToday({ dataRoot, limit: Number(args.limit) || 20 });
  if (args.json) {
    console.log(JSON.stringify({ dataRoot, ...report }, null, 2));
    return 0;
  }
  console.log("今天需要你决定什么（" + report.counts.total + " 条：审批 " + report.counts.gate + " · 失败 " + report.counts.run_failed + " · 目标 " + report.counts.goal_blocked + "）");
  if (!report.items.length) { console.log("没有要你决定的事。"); return 0; }
  for (const it of report.items) console.log(describeDecision(it) + "\n");
  return 0;
}

try { process.exit(main() || 0); } catch (err) { console.error((err && err.stack) || err); process.exit(1); }