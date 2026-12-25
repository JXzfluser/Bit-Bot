#!/usr/bin/env node
"use strict";

/**
 * loop_library.js — LOOP 库命令行（第 346 轮）。
 *
 * 用法：
 *   node scripts/loop_library.js --list                              # 库里有哪些 LOOP（含版本）
 *   node scripts/loop_library.js --show <id> [--version N]           # 看一条（默认最新版）
 *   node scripts/loop_library.js --promote <runId> [--id x] [--title "..."]   # 把跑成功的 run 固化成 LOOP
 *   node scripts/loop_library.js --run <id> [--gate approve] [--title "..."]  # 用库里这条起一条新 run
 *   都可加 --data-root <dir>（默认 <repo>/data）
 *
 * 只认 status="done" 的 run：停在审批、失败的 run 一律拒（不把没跑完的当成功）。
 */

const path = require("path");
const inbox = require("../hosts/shared/loop/inbox_service");
const library = require("../hosts/shared/loop/library");

const REPO = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = { _: [] };
  const list = argv.slice(2);
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = list[i + 1];
      if (next === undefined || next.startsWith("--")) out[key] = true;
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

function printDef(def) {
  console.log("LOOP " + def.id + " · " + def.title + " · v" + def.version + (def.base ? " · 执行者家族 " + def.base : ""));
  if (def.source && def.source.fromRunId) console.log("  固化自 run：" + def.source.fromRunId + (def.source.savedAt ? "（" + def.source.savedAt + "）" : ""));
  for (const n of def.nodes || []) {
    let extra = "";
    if (n.type === "agent") extra = " role=" + n.role;
    if (n.type === "script") extra = " run=" + n.run;
    if (n.type === "human_gate") extra = " send_back=" + (n.send_back || "上一步") + " max_rounds=" + (n.max_rounds || 3);
    if (n.on_fail && n.on_fail.goto) extra += " on_fail→" + n.on_fail.goto;
    console.log("  - [" + n.type + "] " + n.id + "「" + (n.title || n.id) + "」" + extra);
  }
}

function printRun(run) {
  const icon = { done: "✓", failed: "✗", waiting: "⏸", pending: "·", running: "…", sent_back: "↩" };
  console.log("run " + run.id + " · " + run.loopId + " · 状态 " + run.status + (run.error ? "（" + run.error + "）" : ""));
  for (const id of Object.keys(run.nodes || {})) {
    const n = run.nodes[id];
    console.log("  " + (icon[n.status] || "·") + " " + id + (n.attempts > 1 ? " ×" + n.attempts : ""));
  }
  for (const a of run.artifacts || []) console.log("  产物：" + a.name + " → " + a.path);
}

async function main() {
  const args = parseArgs(process.argv);
  const dataRoot = path.resolve(String(args["data-root"] || path.join(REPO, "data")));

  if (args.list) {
    const res = inbox.listLoops({ dataRoot });
    const loops = res.loops || [];
    console.log("LOOP 库（" + loops.length + " 条，内置模板 " + (res.templates || []).join(" / ") + "）");
    for (const l of loops) console.log("  · " + l.id + " v" + l.version + "「" + l.title + "」· " + l.nodeCount + " 个节点" + (l.sourceRunId ? " · 来自 run " + l.sourceRunId : ""));
    return 0;
  }

  if (args.show) {
    const id = String(args.show);
    const def = args.version ? library.getLoopDefVersion(dataRoot, id, args.version) : library.getLoopDef(dataRoot, id);
    if (!def) { console.error("库里没有这条 LOOP：" + id + (args.version ? " v" + args.version : "")); return 2; }
    printDef(def);
    return 0;
  }

  if (args.promote) {
    const res = inbox.promoteRun({ dataRoot, runId: String(args.promote), id: typeof args.id === "string" ? args.id : undefined, title: typeof args.title === "string" ? args.title : undefined });
    if (!res.ok) { console.error("固化失败：" + res.error + (res.hint ? "（" + res.hint + "）" : "") + (res.status ? "，run 当前状态 " + res.status : "")); return 1; }
    console.log("已固化：");
    printDef(res.definition);
    return 0;
  }

  if (args.run) {
    const loopId = String(args.run);
    const started = await inbox.startLoopRun({ dataRoot, loopId, title: typeof args.title === "string" ? args.title : undefined, source: "cli" });
    if (!started.ok) { console.error("起 run 失败：" + started.error + (started.hint ? "（" + started.hint + "）" : "")); return 1; }
    let run = started.run;
    if (args.gate === "approve" && run.status === "waiting") {
      const ans = await inbox.answerGate({ dataRoot, runId: run.id, action: "approve" });
      if (!ans.ok) { console.error("批准失败：" + ans.error); return 1; }
      run = ans.run;
    }
    printRun(run);
    return run.status === "failed" ? 1 : 0;
  }

  console.error("用法：--list | --show <id> | --promote <runId> [--id] [--title] | --run <id> [--gate approve] [--data-root]");
  return 2;
}

main().then((c) => process.exit(c || 0), (e) => { console.error((e && e.stack) || e); process.exit(1); });