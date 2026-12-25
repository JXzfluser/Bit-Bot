#!/usr/bin/env node
"use strict";

/**
 * prove_agency_activation — Agency activation prompts + Phase Gate 人闸
 *
 * 1) buildRelayPrompt 含【激活】帧（证据/职责边界/≤3 重交）
 * 2) 流水线收口写 phase_gate / 【阶段闸】
 * 3) 渲染 room-phase-gate-card
 */

const fs = require("fs");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");

const REPO = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 200) : "")); };

console.log("Agency activation + phase gate proof");

const orch = require(path.join(REPO, "hosts/desktop/room_orchestrator.js"));
const surface = fs.readFileSync(path.join(REPO, "hosts/desktop/product_surface.js"), "utf8");
const html = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(REPO);
const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.css"), "utf8");

const prompt = orch.buildRelayPrompt({
  task: "本周选题到待发",
  hop: 1,
  maxHops: 5,
  roster: [
    { name: "情报侦察员" },
    { name: "选题策划师" },
    { name: "内容主笔" },
  ],
});
if (/【激活】/.test(prompt)
  && /证据优于自述/.test(prompt)
  && /最多重交 3 次/.test(prompt)
  && /下一棒：内容主笔/.test(prompt)
  && /第 2\/5 棒/.test(prompt)) {
  ok("buildRelayPrompt 含 Agency【激活】帧与下一棒");
} else {
  bad("activation frame", prompt.slice(0, 280));
}

/* 负向：抹掉激活关键字应红 */
{
  const wiped = String(prompt).replace(/【激活】/g, "【开干】");
  if (/【激活】/.test(wiped)) bad("INJ activation still green", "没牙");
  else ok("INJ：抹掉【激活】后主判据会红");
}

if (/phase_gate:\s*true/.test(surface) && /【阶段闸】/.test(surface) && /PENDING_HUMAN/.test(surface)) {
  ok("收口转录写入 phase_gate / PENDING_HUMAN");
} else {
  bad("phase_gate write", "product_surface missing phase_gate append");
}

if (/room-phase-gate-card/.test(html) && /PENDING · 等人发表/.test(html)) {
  ok("渲染层画阶段闸卡");
} else {
  bad("phase gate render", "index.html missing card");
}

if (/room-phase-gate-card/.test(css) && /room-phase-gate-head/.test(css)) {
  ok("CSS：阶段闸卡样式");
} else {
  bad("css", "phase-gate rules missing");
}

console.log(fail ? ("FAIL=" + fail + " PASS=" + pass) : ("PASS=" + pass + " FAIL=0"));
process.exit(fail ? 1 : 0);
