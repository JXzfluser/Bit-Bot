#!/usr/bin/env node
"use strict";

/**
 * 门禁的唯一入口（给 Bot 用的那一扇窄门）。
 *
 * 为什么不让 `run_test` 直接跑 `node scripts/xxx.js`：那等于给模型一个
 * 「先写脚本、再执行」的通道，白名单就形同虚设。这里改成**只有这张表里
 * 的检查能被点名**：名字对不上就直接拒绝，脚本路径也由表决定，模型碰不到。
 *
 *   node scripts/gate.js --list
 *   node scripts/gate.js prove_copy_contract
 */

const path = require("path");
const { spawnSync } = require("child_process");

const GATES = {
  prove_copy_contract: "prove_copy_contract.js",
  prove_room_relay: "prove_room_relay.js",
  prove_decision_loop: "prove_decision_loop.js",
  prove_artifact_final_report: "prove_artifact_final_report.js",
  prove_stage_artifact_contract: "prove_stage_artifact_contract.js",
  prove_room_delivery: "prove_room_delivery.js",
  prove_room_worktree: "prove_room_worktree.js",
  prove_code_tools: "prove_code_tools.js",
  prove_provider_hints: "prove_provider_hints.js",
  prove_feed_ingest: "prove_feed_ingest.js",
  prove_prompt_materials: "prove_prompt_materials.js",
  prove_acceptance_truth: "prove_acceptance_truth.js",
  prove_feishu_feed: "prove_feishu_feed.js",
  prove_feishu_sheet: "prove_feishu_sheet.js",
  prove_wechat_feed: "prove_wechat_feed.js",
  prove_mobile_console: "prove_mobile_console.js",
  prove_mobile_console_pairing: "prove_mobile_console_pairing.js",
  prove_message_view: "prove_message_view.js",
  prove_app_distribution: "prove_app_distribution.js",
  prove_device_keys: "prove_device_keys.js",
  prove_cn_device_roster: "prove_cn_device_roster.js",
  prove_contract_layer: "prove_contract_layer.mjs",
  prove_readiness_ledger: "prove_readiness_ledger.mjs",
  prove_gate_ratchet: "prove_gate_ratchet.js",
};

function main() {
  const name = String(process.argv[2] || "").trim();
  if (!name || name === "--list") {
    console.log("可用门禁：\n  " + Object.keys(GATES).join("\n  "));
    return 0;
  }
  const file = GATES[name];
  if (!file) {
    console.error("没有这个门禁：" + name + "（用 --list 看可选）");
    return 2;
  }
  const script = path.join(__dirname, file);
  const r = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 300000 });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  return Number(r.status || 0);
}

process.exit(main());
