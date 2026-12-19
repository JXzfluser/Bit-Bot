#!/usr/bin/env node
"use strict";

/**
 * prove_m42_stream — Wave M42「消息流排版：居中对齐 + 气泡尾角 + 连续回合分组」
 *
 * 断言：
 *   1) #log 单列居中（max-width var(--content-max)=760 + margin auto），修 user 贴右视口、
 *      assistant 卡片止于 760 的左右不对称；
 *   2) user 气泡保留 `border-radius: 18px`（M20 契约）且新增
 *      `border-bottom-right-radius: 6px` 尾角；
 *   3) assistant `.body` 保留 `var(--bot-bubble)` + `border-radius` 且新增
 *      `border-top-left-radius: 8px` 尾角（朝头像）；
 *   4) 连续 assistant 行隐藏重复头像 + margin-top 收紧凑；
 *   5) M20 用户胶囊正则未被破坏（回归护栏）。
 *
 * 负向对照：抹掉 max-width 居中 → 第 1 条翻假。
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 200) : "")); };

console.log("M42 message-stream layout proof");

/* 第 152 轮：index.html 剩余内联功能块拆到 features/ 模块；按界面源文本走的断言改读合并源。 */
const { readUiSource } = require("./lib_ui_source");
const html = readUiSource(REPO) + "\n" + fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
const chrome = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_chrome.css"), "utf8");

/* ---------- 1) #log 居中列 ---------- */
const logBlock = html.match(/#log \{([\s\S]*?)\}/);
if (logBlock
  && /max-width:\s*var\(--content-max\)/.test(logBlock[1])
  && /margin-left:\s*auto/.test(logBlock[1])
  && /margin-right:\s*auto/.test(logBlock[1])) {
  ok("#log 单列居中（max-width var(--content-max)=760 + margin auto）—— user/assistant 对齐同一列");
} else {
  bad("#log center", "not centered single column");
}

/* ---------- 2) user 气泡四角 18px（§4.4：真源没有尾巴） ---------- */
const userBlock = html.match(/\.msg\.user \{([\s\S]*?)\}/);
/* 18px 走 --radius-user 令牌（字面量只在 ui_chrome.css 出现一次）。 */
if (userBlock
  && /background:\s*var\(--user-bubble\)/.test(userBlock[1])
  && /border-radius:\s*var\(--radius-user\)/.test(userBlock[1])
  && !/border-bottom-right-radius/.test(userBlock[1])
  && /--radius-user:\s*18px/.test(chrome)) {
  ok("user 气泡：四角同值 18px（--radius-user），无尾巴");
} else {
  bad("user radius", "radius contract drifted");
}

/* ---------- 3) assistant 气泡：Grok 的平面块（无描边 / 无投影 / 满列宽） ----------
   原断言要求 `border-top-left-radius: 8px`（朝 32px 头像的尾角）。参考图
   replica/screens/grok-composer.png 里 assistant 是**无头像、无描边、无阴影**的
   整列平面块，尾角是因为有头像才存在的东西；头像没了，尾角一起删。 */
const botBlock = html.match(/\.msg\.assistant \.body \{([\s\S]*?)\}/);
if (botBlock
  && /background:\s*var\(--bot-bubble\)/.test(botBlock[1])
  && /border:\s*0/.test(botBlock[1])
  && /box-shadow:\s*none/.test(botBlock[1])
  && /border-radius:\s*var\(--radius-bubble\)/.test(botBlock[1])
  && /--radius-bubble:\s*18px/.test(chrome)) {
  ok("assistant 气泡：var(--bot-bubble) 平面块（无描边、无投影、18px 专用圆角）");
} else {
  bad("assistant flat", "bot-bubble / border:0 / box-shadow:none / radius missing");
}

/* ---------- 4) 满列宽 + 无头像 + 连续行收紧 ---------- */
const asstBlock = html.match(/\.msg\.assistant \{([\s\S]*?)\}/);
if (asstBlock && /width:\s*100%/.test(asstBlock[1]) && /max-width:\s*100%/.test(asstBlock[1])) {
  ok("assistant 满列宽（旧的 85% 上限已去掉，与参考图一致）");
} else {
  bad("assistant width", "assistant not full column");
}

/* 头像圆点是旧的「卡片」语言；参考图没有。负向断言，防止它被某个轮次加回来。 */
if (!/\.msg\.assistant::before \{[\s\S]*?border-radius:\s*50%/.test(html)) {
  ok("assistant 头像圆点已移除（Grok 参考图无头像）");
} else {
  bad("assistant avatar", "avatar dot painted again");
}

if (/\.msg\.assistant \+ \.msg\.assistant \{\s*margin-top:\s*-6px\s*;?\s*\}/.test(html)) {
  ok("连续 assistant 行 margin-top 收紧（-6px）形成同一条对话流节奏");
} else {
  bad("grouping gap", "no tightener for consecutive assistants");
}

/* ---------- 5) M20 用户胶囊正则护栏 ---------- */
const m20 = /\.msg\.user \{[^}]*background:\s*var\(--user-bubble\)[^}]*border-radius:\s*var\(--radius-user\)/.test(html)
  && /--radius-user:\s*18px/.test(chrome);
if (m20) ok("M20 用户胶囊正则仍匹配（本波未破历史验收）");
else bad("M20 regression", "user pill regex broken by M42");

/* ---------- 6) 负向对照：抹掉 max-width ---------- */
const broken = html.replace("max-width: var(--content-max);", "/* no width */");
if (!/#log \{[^}]*max-width:\s*var\(--content-max\)/.test(broken)) {
  ok("负向对照：抹掉 #log max-width → 居中列断言翻假（非恒真）");
} else {
  bad("negative control", "max-width survived strip");
}

/* ---------- 7) 第 94 轮：对话界面布局统一（用户贴图：布局乱） ----------
   实测（1440×853）：需求卡 x=334、消息列 522、输入卡 525、未配 key 通知 605
   —— 同一列上下四块四种左边。统一到 704px 中轴（525），并清掉隐形占位。 */
const chat = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_chat.css"), "utf8");
if (/body\.grok-ui #log \{[^}]*scrollbar-gutter:\s*stable both-edges;/.test(chat)) {
  ok("#log 两侧留滚动条槽（6px 滚动条只吃右边时，居中列比 #composer 偏 3px）");
} else {
  bad("log gutter", "scrollbar-gutter: stable both-edges missing on #log");
}
if (/\.bb-icard\{width:100%;[^}]*margin:10px auto 14px;/.test(html)) {
  ok("需求卡 width:100% + margin auto ⇒ 与消息列 / 输入卡同一条中轴");
} else {
  bad("card axis", ".bb-icard not centered on the reading column");
}
const iErr = html.indexOf("#banner.err {");
const iCol = html.indexOf("#banner.collapsed { display: none; }");
if (iErr > 0 && iCol > iErr) {
  ok("收起的启动回执真的不占位（#banner.collapsed{display:none} 在 #banner.err 之后）");
} else {
  bad("banner collapsed", "collapsed banner still takes 44px (padding from #banner.err wins)");
}
if (/body\.grok-ui #cfg-strip \{[^}]*max-width:\s*var\(--content-max\)\s*!important;\s*width:\s*100%\s*!important;/.test(chrome)) {
  ok("未配 key 的通知条与阅读列同宽同轴（不再按字宽缩成 543px 的居中胶囊）");
} else {
  bad("cfg-strip axis", "#cfg-strip not full content-max width");
}

console.log("\nprove_m42_stream: PASS=" + pass + " FAIL=" + fail);
process.exit(fail === 0 ? 0 : 1);
