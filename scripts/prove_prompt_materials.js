#!/usr/bin/env node
"use strict";

/**
 * prove_prompt_materials —— 料到底有没有进 prompt（2026-12-05 真跑踩到的坑）
 *
 * 事故：product_surface 传 `materials: String(text)`，room_orchestrator 读
 * `opts.materials.text` ⇒ 永远空 ⇒ 群明明绑了信源、Host 也抓了料，成员却一条
 * 没看见，照样自己去搜。单测只测了「有料/没料」的分支，没测「传进去的形状」。
 *
 * 判据：
 *   M1 传 {text} ⇒ prompt 里有料、有「不用你再上网找」、有禁令
 *   M2 传裸字符串 ⇒ 一样进 prompt（两种形状都认）
 *   M3 不传 / 传空 ⇒ 一个字都不出现（没绑信源的群不受影响）
 *   M4 并行扇出那条 prompt 同样认 {text} 与裸字符串
 */
const path = require("path");
const orch = require(path.join(__dirname, "..", "hosts/desktop/room_orchestrator"));

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log("ok", name); }
  else { fail += 1; console.error("FAIL", name, detail || ""); }
};

const SS = "【少数派】为了不让阅读输给短视频，我做了只读 100 字的阅读器 https://sspai.com/post/119956";
const base = {
  userText: "写一条短文",
  role: "member",
  hop: 0,
  subtask: null,
  subtasks: [],
  mentioned_names: [],
  relay: true,
  work: null,
};

const build = (extra) => {
  const fn = orch.buildResponderPrompt || orch.__buildResponderPrompt;
  return String(fn(Object.assign({}, base, extra)) || "");
};

const asObject = build({ materials: { text: SS } });
check("M1 传 {text} ⇒ 料进 prompt", asObject.includes("sspai.com/post/119956"), asObject.slice(0, 200));
check("M1b 带「不用你再上网找」与禁令", asObject.includes("不用你再上网找") && asObject.includes("不要自己去 web_search"), "");

const asString = build({ materials: SS });
check("M2 传裸字符串也认", asString.includes("sspai.com/post/119956"), asString.slice(0, 200));

const empty = build({ materials: null });
check("M3 不传 ⇒ 不出现材料段", !empty.includes("不用你再上网找"), "");

/* 接力棒那条 prompt 是另一个 builder，同样的形状问题也得管。 */
const relayPrompt = String(orch.buildRelayPrompt(Object.assign({}, base, {
  materials: { text: SS }, hop: 1, speakerName: "写作", nextName: "编辑",
})) || "");
check("M4 接力棒 prompt 也认 {text}", relayPrompt.includes("sspai.com/post/119956"), relayPrompt.slice(0, 160));

/* 料从哪来：orchestrate 的 room 副本没有 feeds，必须回读 rooms.json。 */
const fs = require("fs");
const src = fs.readFileSync(path.join(__dirname, "..", "hosts/desktop/product_surface.js"), "utf8");
check("M5 群的 feeds 按 room_id 回读 rooms.json", /function roomFeeds\(room\)/.test(src) && /desktop\/rooms\.json/.test(src), "");
/* M7（2026-12-05 真跑）：接力第一棒漏料 —— 条件写成 `isPipeline && hop === 0`
   ⇒ 并行/接力这条路 materials_chars 永远是 0 ⇒ 成员拿不到群信源的料，跑题。 */
const surfaceSrc = require("fs").readFileSync(path.join(__dirname, "..", "hosts/desktop/product_surface.js"), "utf8");
check("M7 接力第一棒也走群信源找料（不再漏料）",
  !/isPipeline && hop === 0/.test(surfaceSrc) && /if \(hop === 0 && \(isPipeline \|\| feedAtHop0\)\) \{[\s\S]{0,400}const feedM = feedAtHop0/.test(surfaceSrc), "");

check("M6 两处注入给 ctx 传裸字符串（system 通道只认字符串）", /materials: hop === 0 && stageMaterials \? String\(/.test(src) && /materials: fanoutMaterials \? String\(/.test(src), "");

console.log("prove_prompt_materials: PASS=" + pass + " FAIL=" + fail);
process.exit(fail ? 1 : 0);
