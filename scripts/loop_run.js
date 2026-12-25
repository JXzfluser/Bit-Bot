#!/usr/bin/env node
"use strict";

/**
 * loop_run.js — LOOP 命令行（第 342 轮）。
 *
 * 用法：
 *   node scripts/loop_run.js --list
 *   node scripts/loop_run.js --template platform-check --workdir /tmp/x --gate approve
 *   node scripts/loop_run.js --template platform-check --workdir /tmp/x             # 停在人工审批
 *   node scripts/loop_run.js --resume /tmp/x/.loop-runs/lp-xxxx.json --gate approve  # 续批
 *   node scripts/loop_run.js --resume <run.json> --from deliver --gate approve       # 从某节点重跑
 *
 * 只跑内置平台自检模板（wechat-content 的真实执行者下一轮挂上）。失败返回非 0。
 */

const fs = require("fs");
const path = require("path");

const loopRunner = require("../hosts/shared/loop/runner");
const templates = require("../hosts/shared/loop/templates");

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

function fileStore(dir) {
  const root = path.join(dir, ".loop-runs");
  fs.mkdirSync(root, { recursive: true });
  return {
    root,
    async save(state) { fs.writeFileSync(path.join(root, state.id + ".json"), JSON.stringify(state, null, 2), "utf8"); },
    async load(id) { return JSON.parse(fs.readFileSync(path.join(root, id + ".json"), "utf8")); },
    fileOf(id) { return path.join(root, id + ".json"); },
  };
}

function gateFrom(flag) {
  if (flag === "approve") return async () => ({ decision: "approve", note: "命令行批准" });
  if (flag === "send-back") return async (node) => ({ decision: "send_back", goto: node.send_back || undefined, message: "命令行打回" });
  return undefined;
}

function printState(state, store) {
  const nodes = Object.keys(state.nodes || {}).map((id) => state.nodes[id]);
  const icon = { done: "✓", failed: "✗", waiting: "⏸", sent_back: "↩", running: "…", pending: "·" };
  console.log("LOOP " + state.loopId + " · run " + state.id + " · 状态 " + state.status + (state.error ? "（" + state.error + "）" : ""));
  for (const n of nodes) {
    console.log("  " + (icon[n.status] || "·") + " [" + n.type + "] " + (n.title || n.id) + (n.attempts > 1 ? " ×" + n.attempts : "") + (n.error ? " — " + n.error : ""));
  }
  if (state.artifacts.length) {
    console.log("产物：");
    for (const a of state.artifacts) console.log("  - " + a.name + "：" + a.path);
  }
  if (state.status === "waiting") {
    const f = store ? store.fileOf(state.id) : "";
    console.log("停在人工审批：" + state.cursor + (f ? "\n续批：node scripts/loop_run.js --resume " + f + " --gate approve" : ""));
  }
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.list) {
    console.log(templates.listTemplates().join("\n"));
    return 0;
  }
  const gate = gateFrom(args.gate);
  if (args.resume) {
    const file = path.resolve(String(args.resume));
    if (!fs.existsSync(file)) { console.error("找不到 run 文件：" + file); return 2; }
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    const tpl = templates.getTemplate(state.loopId);
    if (!tpl) { console.error("这个 run 的 LOOP 模板不在内置列表里：" + state.loopId); return 2; }
    const store = fileStore(path.dirname(path.dirname(file)));
    store.save = async (s) => fs.writeFileSync(file, JSON.stringify(s, null, 2), "utf8");
    const next = await loopRunner.resumeRun({ state, definition: tpl, executors: { scripts: templates.platformScripts(String(args.workdir || path.dirname(path.dirname(file)))), agents: {} }, gate, store, fromNode: typeof args.from === "string" ? args.from : undefined });
    printState(next, store);
    return next.status === "failed" ? 1 : 0;
  }
  const tpl = templates.getTemplate(args.template || "platform-check");
  if (!tpl) { console.error("没有这个内置模板：" + String(args.template)); return 2; }
  if (tpl.id !== "platform-check") {
    console.error("wechat-content 的真实执行者在 hosts/shared/loop/wechat_executors.js（需要传 modelTurn）；命令行暂不接模型，先用 platform-check 演示。");
    return 2;
  }
  const workdir = path.resolve(String(args.workdir || path.join(process.cwd(), "loop-demo")));
  const store = fileStore(workdir);
  const state = await loopRunner.startRun({
    definition: tpl,
    input: { workdir },
    executors: { scripts: templates.platformScripts(workdir), agents: {} },
    gate,
    store,
  });
  printState(state, store);
  return state.status === "failed" ? 1 : 0;
}

main().then((code) => process.exit(code || 0), (err) => { console.error(err && err.stack || err); process.exit(1); });