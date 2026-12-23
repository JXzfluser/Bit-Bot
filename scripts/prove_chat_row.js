#!/usr/bin/env node
"use strict";
/**
 * prove_chat_row.js — 第 310 轮：单聊消息行 chat_row module 契约。
 *
 * 锁住「一个 presenter + 一个行级样式 owner」：
 *   - features/botark_chat_row.js 是唯一行 presenter（present(el, message, ctx)），
 *     输出 data-row-kind，并负责头像/meta/技术详情/依据/失败重试；
 *   - app_main 只调 presentChatRow，不再自己拼 appendMsgTech / renderTurnRecovery；
 *   - botark_chat_row.css 是行级形状唯一 owner（content.css 只留正文排版）；
 *   - 旧的 800ms 行装饰器与旧灰气泡/深色用户胶囊已退场。
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name); }
}

const rowJs = read("hosts/desktop/features/botark_chat_row.js");
const appMain = read("hosts/desktop/app_main.js");
const indexJs = read("hosts/desktop/features/index.js");
const html = read("hosts/desktop/index.html");
const rowCss = read("hosts/desktop/features/botark_chat_row.css");
const contentCss = read("hosts/desktop/features/botark_chat_content.css");
const layoutCss = read("hosts/desktop/features/botark_chat_layout.css");
const rowsCss = read("hosts/desktop/features/botark_chat_rows.css");

ok("CR-01 presenter 挂载 window.__bitbotChatRow.present(el, m, ctx)", /window\.__bitbotChatRow\s*=\s*\{[\s\S]*?present:\s*present/.test(rowJs));
ok("CR-02 行 kind 契约：data-chat-row=1 + data-row-kind(user/prose/article/media/failure/notice/debug)", /dataset\.chatRow\s*=\s*"1"/.test(rowJs) && /dataset\.rowKind\s*=\s*kind/.test(rowJs) && /ARTICLE:\s*"article"/.test(rowJs) && /FAILURE:\s*"failure"/.test(rowJs) && /MEDIA:\s*"media"/.test(rowJs));
ok("CR-03 presenter 搬头像/meta（.ark-row-av + .ark-row-meta-lead）", /className\s*=\s*"ark-row-av"/.test(rowJs) && /ark-row-meta-lead/.test(rowJs) && /classList\.add\("ark-row"\)/.test(rowJs));
ok("CR-04 presenter 负责技术详情/依据归位/失败重试", /function appendTech/.test(rowJs) && /moveEvidence/.test(rowJs) && /function attachRecovery/.test(rowJs) && /turnRetryTitle/.test(rowJs) && /turnRetryAction/.test(rowJs));
ok("CR-05 退掉 800ms 轮询：presenter 用 MutationObserver + 首屏 scan", !/setInterval/.test(rowJs) && /new MutationObserver/.test(rowJs) && /function scan/.test(rowJs));
ok("CR-06 app_main 只保留 presentChatRow 桥（未就绪入队，模块 boot 后 drain）", /function presentChatRow\(el, m, ctx\)/.test(appMain) && /__bitbotChatRowQueue/.test(appMain) && /if \(api\) return api\.present\(el, m, ctx \|\| null\)/.test(appMain));
ok("CR-07 app_main 不再自己拼 appendMsgTech / turnStepPlain / 手建 .turn-recovery", !/function appendMsgTech/.test(appMain) && !/function turnStepPlain/.test(appMain) && !/className = "turn-recovery"/.test(appMain) && !/rr\.className = "turn-recovery"/.test(appMain));
ok("CR-08 app_main 三处接入 presenter：restore / realtime / IPC catch", (appMain.match(/presentChatRow\(/g) || []).length >= 4 && /retryEligible/.test(appMain) && /m && m\.evidence\) renderMsgEvidence\(el, m\.evidence\)/.test(appMain));
ok("CR-09 app_main 行数守住 AH-05 基线 25,700", appMain.split("\n").length <= 25700);
ok("CR-10 features/index.js 改为 import botark_chat_row.js，旧 rows.js 已退场", /import "\.\/botark_chat_row\.js";/.test(indexJs) && !/import "\.\/botark_chat_rows\.js";/.test(indexJs) && !fs.existsSync(path.join(ROOT, "hosts/desktop/features/botark_chat_rows.js")));
ok("CR-11 index.html 最后加载 botark_chat_row.css，content/features 版本串已 bump", (() => {
  const row = html.indexOf("botark_chat_row.css?v=20261223b");
  return row > html.indexOf("botark_image_lightbox.css") && html.indexOf("botark_chat_content.css?v=20261223b") > 0 && html.includes("features/index.js?v=20261223b");
})());
ok("CR-12 botark_chat_row.css 是行级形状 owner（含列宽/失败卡/依据/meta 行号）", /--ark-chat-col: calc\(var\(--ark-chat-indent\) \+ var\(--ark-chat-body\)\)/.test(rowCss) && /\.msg\.assistant\.turn-failed > \.body/.test(rowCss) && /\.msg\.assistant\.ark-row > \.msg-evidence/.test(rowCss) && /:has\(> \.msg-evidence\) > \.msg-actions\.ark-row-meta \{ grid-row: 3; \}/.test(rowCss));
ok("CR-13 content.css 只留正文排版，不再持有列宽/气泡/失败卡", !/--ark-chat-av:/.test(contentCss) && !/--ark-chat-col:/.test(contentCss) && !/\.msg\.assistant\.turn-failed/.test(contentCss) && /\.bb-md h1 \{/.test(contentCss));
ok("CR-14 旧灰气泡/深色用户胶囊已从 layout.css / rows.css 删除", !/background: var\(--ark-obsidian\)/.test(layoutCss) && !/\.msg\.assistant\.ark-row > \.body[^{}]*\{[^}]*background: color-mix\(in srgb, var\(--ark-ink\) 6%, transparent\)/.test(rowsCss) && !/\.msg\.user > \.body[^{}]*\{[^}]*background: var\(--ark-obsidian\)/.test(layoutCss));
ok("CR-15 行级形态只用 --ark-* token / color-mix（无裸色值）", !/#[0-9a-fA-F]{3,8}\b/.test(rowCss) && !/rgba?\(/.test(rowCss));
const mediaJs = read("hosts/desktop/features/botark_chat_media.js");
ok("CR-16 media 装饰器退役 evidence 搬迁与 800ms 轮询（单聊行零 setInterval）", !/decorateEvidence|msg-evidence/.test(mediaJs) && !/setInterval/.test(mediaJs) && /function decorateExtimg/.test(mediaJs));

console.log(`\nprove_chat_row: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);