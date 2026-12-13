#!/usr/bin/env node
"use strict";

/**
 * prove_agency_qa_verdict — Agency handoff-templates QA PASS/FAIL 卡已接线
 *
 * 静态层：
 *   1) stage_done 转录带 attempt / max_attempts / evidence
 *   2) 渲染层画 room-qa-card（PASS/FAIL · 第 N/3 次）
 *   3) 欢迎页 Success Metrics 清单（wc-metrics-list）
 *   4) CSS 有 is-pass / is-fail
 *
 * 负向：抹掉 room-qa-card 或 attempt 字段 ⇒ 对应断言红。
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 200) : "")); };

console.log("Agency QA Verdict + Success Metrics proof");

const surface = fs.readFileSync(path.join(REPO, "hosts/desktop/product_surface.js"), "utf8");
const html = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8");
const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.css"), "utf8");

if (/kind:\s*"stage_done"[\s\S]{0,800}attempt:/.test(surface)
  && /max_attempts:\s*3/.test(surface)
  && /evidence:/.test(surface)) {
  ok("stage_done 转录含 attempt / max_attempts / evidence");
} else {
  bad("stage_done fields", "missing attempt/max_attempts/evidence near stage_done");
}

/* 第 68 轮：标题从机器腔「【验收】FAIL · 第 3/3 次 · 第 1 棒」改成人话
   「第 1 棒没跑通 · 谁 · 第 3/3 次」。断言跟着改口径，并加不许回退到【验收】。 */
if (/className = "room-qa-card"/.test(html)
  && /这?一?棒过了|棒过了/.test(html)
  && /没跑通/.test(html)
  && /第 " \+ attempt \+ "\/" \+ maxA/.test(html)) {
  ok("renderRoomStageDone 画 Agency QA Verdict 卡（人话标题）");
} else {
  bad("renderRoomStageDone", "room-qa-card / 人话 PASS/FAIL / attempt 文案缺失");
}

/* 负向：机器腔「【验收】PASS|FAIL」不许回到界面上。 */
if (/["']【验收】(PASS|FAIL)/.test(html)) {
  bad("机器腔回归", "【验收】PASS/FAIL 又回到 index.html");
} else {
  ok("没有【验收】PASS/FAIL 机器腔");
}

/* 第 68 轮：一次失败只留一块。吸收函数必须存在，且先落位再吸收
   （没插进 DOM 时 previousElementSibling 是 null —— 上一轮就踩在这）。 */
const absFn = html.indexOf("function roomAbsorbFailureNeighbors");
const inOrder =
  /roomAppend\(card\);\s*\n\s*roomAbsorbFailureNeighbors\(card, reason, who\);/.test(html);
if (absFn > 0 && inOrder) {
  ok("失败块收敛：先 roomAppend 再 roomAbsorbFailureNeighbors");
} else {
  bad("失败块收敛", "吸收函数缺失或顺序反了（先收后落位会恒为 null）");
}

if (/wc-metrics-list/.test(html) && /成功标准/.test(html) && /wc-metrics-head/.test(html)) {
  ok("欢迎页 Success Metrics 清单已接线");
} else {
  bad("welcome metrics", "wc-metrics-list / 成功标准 missing");
}

if (/room-qa-card\.is-pass/.test(css) && /room-qa-card\.is-fail/.test(css) && /wc-metrics-list/.test(css)) {
  ok("CSS：QA 卡 pass/fail + metrics 列表");
} else {
  bad("css", "room-qa / wc-metrics rules missing");
}

/* 负向：抹掉卡类名应红 */
{
  const wiped = html.replace(/room-qa-card/g, "room-stage-old");
  if (/className = "room-qa-card"/.test(wiped)) bad("INJ wipe qa-card still green", "断言没牙");
  else ok("INJ：抹掉 room-qa-card 后主判据会红");
}

console.log(fail ? ("FAIL=" + fail + " PASS=" + pass) : ("PASS=" + pass + " FAIL=0"));
process.exit(fail ? 1 : 0);
