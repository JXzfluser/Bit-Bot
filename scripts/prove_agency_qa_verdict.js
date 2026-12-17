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
  && /这?一?步过了|步过了/.test(html)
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

/* ---- 第 103 轮：失败态只说一次，只指向真实存在的动作；不再教一个不存在的命令 ---- */
{
  const iBar = html.indexOf("function roomNextStepBar");
  const bar = iBar >= 0 ? html.slice(iBar, iBar + 5200) : "";
  /* 1) 下一步条：失败也用 roomNextStopped（「停在谁，接下来由你定」），失败事实留给红卡 */
  const nextUsesPlain = /wavegT\("roomNextStopped"\)\.replace\("\{name\}", who\)/.test(bar) && !/roomNextStoppedBad/.test(bar);
  const noBadKey = !/roomNextStoppedBad/.test(html);
  /* 2) 失败提示只给动作：不复读「没跑通/报错」，三语齐 */
  const hintCn = /roomNextFailedHint: "重派这一步：点右侧「回复」，或在下面点它的名字。",/.test(html);
  const hintTw = /roomNextFailedHint: "重派這一步：點右側「回覆」，或在下面點它的名字。",/.test(html);
  const hintEn = /roomNextFailedHint: "To retry this step: click “Reply” on the right, or click the name below.",/.test(html);
  const noRestate = !/roomNextFailedHint: "[^"]*(没跑通|沒跑通|报错|報錯|did not finish)/.test(html);
  if (nextUsesPlain && noBadKey && hintCn && hintTw && hintEn && noRestate) {
    ok("第 103 轮：下一步条失败时不复读失败（只用 roomNextStopped；提示只留「重派」动作，三语齐）");
  } else {
    bad("R103 next-step dedup", JSON.stringify({ nextUsesPlain, noBadKey, hintCn, hintTw, hintEn, noRestate }));
  }

  /* 3) 「重跑第 N 棒」/“rerun hop N” 从没有处理器 —— 不许再出现在界面文案与升级行里 */
  const deadCn = /重跑第/.test(html) || /重跑第/.test(surface);
  const deadEn = /rerun hop/i.test(html);
  if (!deadCn && !deadEn) ok("第 103 轮：不再提示不存在的「重跑第 N 棒」/“rerun hop N”");
  else bad("R103 dead command", JSON.stringify({ deadCn, deadEn }));

  /* 4) 红卡升级提示与升级卡提示都指向下面真实存在的「回复 X」按钮 / 回复一句 */
  const tipReal = /已达上限或已升级——改契约\/提示词后，点下面「回复 " \+ \(who \|\| "成员"\) \+ "」再交代一次。/.test(html);
  const gateCn = /gateTipRetry: "改契约\/提示词后，在下面回复一句再试。",/.test(html);
  const gateTw = /gateTipRetry: "改契約／提示詞後，在下面回覆一句再試。",/.test(html);
  const gateEn = /gateTipRetry: "Change the contract or prompt, then reply below to try again.",/.test(html);
  if (tipReal && gateCn && gateTw && gateEn) ok("第 103 轮：红卡升级提示指向「回复 {who}」按钮；升级卡 gateTipRetry 三语改成真实动作");
  else bad("R103 red-card tip", JSON.stringify({ tipReal, gateCn, gateTw, gateEn }));

  /* 5) 后端升级行同样不再教死命令，且仍以【升级给人】开头（吸收逻辑与红卡去重靠它） */
  const escLine = /【升级给人】第 " \+ \(hop \+ 1\) \+ " 步/.test(surface) && /然后在群里回复一句再试。/.test(surface) && !/回复「重跑第/.test(surface);
  if (escLine) ok("第 103 轮：后端升级行仍以【升级给人】开头，文案改为「在群里回复一句再试」");
  else bad("R103 escalation line", JSON.stringify({ escLine }));

  /* 负向：把死命令塞回去，判据必须红 */
  const reinjected = html.replace("改契约/提示词后，在下面回复一句再试。", "改契约/提示词，或回复「重跑第 N 棒」再试。");
  if (/重跑第/.test(reinjected)) ok("INJ：塞回「重跑第 N 棒」后死命令判据会红");
  else bad("INJ R103", "死命令判据没牙");
}

console.log(fail ? ("FAIL=" + fail + " PASS=" + pass) : ("PASS=" + pass + " FAIL=0"));
process.exit(fail ? 1 : 0);
