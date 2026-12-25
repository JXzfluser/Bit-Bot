"use strict";

/**
 * Gate: remember 工具真正接进产品工具面，而不是只有模块和 IPC。
 */

const fs = require("fs");
const { readUiSource } = require("./lib_ui_source"); /* 第 151 轮：主脚本外移到 app_main.js 后，按界面源文本断言统一读合并源 */
const os = require("os");
const path = require("path");
const { execProductTool } = require(path.resolve(__dirname, "../hosts/shared/agent_loop_product_wire"));
const mem = require(path.resolve(__dirname, "../hosts/shared/agent_memory"));

let pass = 0;
let fail = 0;
const ok = (n) => { pass += 1; console.log("ok", n); };
const bad = (n, d) => { fail += 1; console.error("FAIL", n, d || ""); };
const check = (c, n, d) => (c ? ok(n) : bad(n, d));

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-memtool-"));
  const state = { dataRoot: root, botId: "bot-tool", roomId: "r1", taskSig: "r1|m1" };

  const raw = await execProductTool({ name: "remember", arguments: JSON.stringify({ layer: "semantic", text: "用户要求交付默认中文", confidence: 0.9 }) }, state);
  const parsed = JSON.parse(raw.output);
  check(parsed.ok && parsed.memory.layer === "semantic", "MT1 remember writes semantic memory", raw.output);

  const listed = mem.listMemory(root, "bot-tool");
  check(listed.layers.semantic.length === 1 && listed.layers.semantic[0].room_id === "r1", "MT2 memory keeps room provenance", JSON.stringify(listed.layers.semantic[0]));

  const alias = await execProductTool({ name: "remember_fact", arguments: JSON.stringify({ layer: "procedural", text: "评审前先跑 gate" }) }, state);
  const aliasParsed = JSON.parse(alias.output);
  check(aliasParsed.ok && aliasParsed.memory.layer === "procedural", "MT3 alias remember_fact works", alias.output);

  const missing = await execProductTool({ name: "remember", arguments: JSON.stringify({ layer: "semantic", text: "x" }) }, { dataRoot: root });
  check(JSON.parse(missing.output).error === "memory_context_missing", "MT4 missing bot is rejected", missing.output);

  process.env.BITBOT_MEMTOOL_SECRET = "sk-tool-live-secret";
  const secret = await execProductTool({ name: "remember", arguments: JSON.stringify({ layer: "episodic", text: "token=sk-tool-live-secret" }) }, state);
  delete process.env.BITBOT_MEMTOOL_SECRET;
  check(!secret.output.includes("sk-tool-live-secret"), "MT5 tool output scrubbed", secret.output);

  const badLayer = await execProductTool({ name: "remember", arguments: JSON.stringify({ layer: "nope", text: "x" }) }, state);
  check(JSON.parse(badLayer.output).error === "unknown_layer", "MT6 invalid layer rejected", badLayer.output);

  const idx = readUiSource(process.cwd());
  check(idx.includes('id="br-mem-save"') && idx.includes('window.bitbot.memory.forget({'), "MT7 Bot rail can add and forget memory");

  console.log("prove_memory_tool pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
