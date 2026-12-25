#!/usr/bin/env node
"use strict";

/**
 * prove_chat_type_surface — 对话阅读列单一真相源
 * 1) --chat-size / --chat-leading / --font-chat 存在
 * 2) 末尾阅读列块含 v2 注释与 !important 字号
 * 3) 不再对 #log 做 mask 裁切正文
 * 4) 用户气泡用 surface mix 而不是写死黑底
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.css"), "utf8");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 180) : "")); };

console.log("Chat type surface proof");

if (/Chat reading surface v2/.test(css)
  && /--chat-size:\s*15px/.test(css)
  && /--chat-leading:\s*(?:1\.72|1\.6)/.test(css)
  && /--chat-measure:\s*720px/.test(css)
  && /--font-chat:/.test(css)) {
  ok("阅读列 token：15 / 1.72 / 720 / font-chat");
} else {
  bad("tokens", "missing v2 chat tokens");
}

if (/font-size: var\(--chat-size\) !important/.test(css)
  && /line-height: var\(--chat-leading\) !important/.test(css)) {
  ok("正文强制吃 --chat-size / --chat-leading");
} else {
  bad("force size", "missing !important size/leading");
}

if (/不再用 mask 淡出裁切正文/.test(css)
  && !/-webkit-mask-image: linear-gradient\(to bottom/.test(css)) {
  ok("已去掉 #log mask 裁切");
} else {
  bad("mask", "mask gradient still present or comment missing");
}

if (/background: color-mix\(in srgb, var\(--ink\) 6%, var\(--surface\)\) !important/.test(css)) {
  ok("用户气泡浅底（token，非黑底白字）");
} else {
  bad("user bubble", "expected ink/surface mix background");
}

if (/room-qa-card[\s\S]{0,120}room-handoff-card[\s\S]{0,120}room-phase-gate-card/.test(css)
  && /font-family: var\(--font-chat\)/.test(css)) {
  ok("产品卡与欢迎区跟 --font-chat");
} else {
  bad("cards font", "qa/handoff/phase not tied to font-chat");
}

const ref = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_ref_shell.css"), "utf8");
const chat = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_chat.css"), "utf8");
if (!/font-size: 14\.5px !important/.test(ref) && /var\(--chat-size/.test(ref)) {
  ok("ref_shell 正文改吃 --chat-size");
} else {
  bad("ref_shell", "still hardcodes 14.5px !important");
}
if (/--ref-user-bubble: #f1f2f4/.test(ref)) {
  ok("浅色默认用户气泡");
} else {
  bad("user bubble default", "expected #f1f2f4");
}
if (/阅读列收口/.test(chat) && /ref-surface:not\(#ref-scope-x\)/.test(chat)) {
  ok("ui_chat 高特异收口在最后一张表");
} else {
  bad("ui_chat close", "missing final override block");
}

console.log(fail ? ("FAIL=" + fail + " PASS=" + pass) : ("PASS=" + pass + " FAIL=0"));
process.exit(fail ? 1 : 0);
