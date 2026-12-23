#!/usr/bin/env node
"use strict";
/**
 * prove_chat_content.js — 第 307 轮：对话内容阅读面 2.0 契约。
 *
 * 锁住「主流 Agent 阅读体验」的关键视觉口径：
 *   - 助手消息不再套灰气泡，直接铺在白面；820 列 / 32 头像 / 760 正文 / 15px·1.72 墨字；
 *   - 用户消息为轻中性 5.5% 墨底气泡 + 墨字 + hairline（不再整块深色）；
 *   - 标题/整行加粗/列表/引用/链接/行内码/代码块/表格/依据/分日线都有明确层级与 token；
 *   - 只在单聊 #log 生效，不碰群聊 / 其它界面。
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}

const html = read("hosts/desktop/index.html");
const contentCss = read("hosts/desktop/features/botark_chat_content.css");
const rowCss = read("hosts/desktop/features/botark_chat_row.css");
const css = contentCss + "\n" + rowCss;
const flat = css.replace(/\s+/g, " ");
const SCOPE = "body\\.grok-ui\\.ref-surface:not\\(#ref-scope-x\\):not\\(#ref-scope-y\\) #main:not\\(\\.v16-rooms-scope\\) #log";

ok("CH-01 index.html 在 chat_rows 之后加载 chat_content，并在媒体/灯箱之后加载 chat_row 行 owner", (() => {
  const a = html.indexOf("botark_chat_rows.css?v=20261222a");
  const b = html.indexOf("botark_chat_content.css?v=20261223a");
  const c = html.indexOf("botark_chat_row.css?v=20261223a");
  return a > 0 && b > a && c > b && c > html.indexOf("botark_image_lightbox.css");
})());
ok("CH-02 样式只作用单聊 #log（排除群聊 .v16-rooms-scope）", new RegExp(SCOPE).test(css) && !/#room|\.room-/.test(css));
ok("CH-03 消息列唯一宽度源：头像 32 + gap 14 + 正文 760 = 806", /--ark-chat-av: 32px;/.test(flat) && /--ark-chat-gap: 14px;/.test(flat) && /--ark-chat-body: 760px;/.test(flat) && /--ark-chat-indent: calc\(var\(--ark-chat-av\) \+ var\(--ark-chat-gap\)\);/.test(flat) && /--ark-chat-col: calc\(var\(--ark-chat-indent\) \+ var\(--ark-chat-body\)\);/.test(flat));
ok("CH-03b 助手行/用户行/分日线/步骤条都套 --ark-chat-col，正文/依据套 --ark-chat-body", /max-width: var\(--ark-chat-col\) !important/.test(flat) && /max-width: var\(--ark-chat-body\) !important/.test(flat) && /grid-template-columns: var\(--ark-chat-av\) minmax\(0, 1fr\) !important/.test(flat) && /column-gap: var\(--ark-chat-gap\) !important/.test(flat));
ok("CH-04 头像 32px 圆（跟随 --ark-chat-av）", /\.msg-grok-avatar \{ width: var\(--ark-chat-av\) !important; height: var\(--ark-chat-av\) !important; flex: 0 0 var\(--ark-chat-av\) !important;/.test(flat));
ok("CH-05 助手正文无气泡：透明底、无边框、无阴影、padding 0", /msg\.assistant[^{}]*\.body[^{}]*\{[^}]*padding: 0 !important[^}]*border: 0 !important[^}]*background: transparent !important[^}]*box-shadow: none !important/.test(flat));
ok("CH-06 助手正文阅读规格：max-width var(--ark-chat-body)（760）/ 15px / 1.72 / --ark-ink / --font-ui", /max-width: var\(--ark-chat-body\) !important/.test(flat) && /font-size: 15px !important/.test(flat) && /line-height: 1\.72 !important/.test(flat) && /color: var\(--ark-ink\) !important/.test(flat) && /font-family: var\(--font-ui\) !important/.test(flat));
ok("CH-07 用户消息为轻中性 5.5% 墨底 + 墨字 + hairline 18px 气泡", /\.msg\.user > \.body[^{}]*\{[^}]*max-width: min\(78%, 600px\) ![^}]*padding: 10px 15px !important[^}]*border: 0\.5px solid var\(--ark-hairline\) !important[^}]*border-radius: 18px !important[^}]*background: color-mix\(in srgb, var\(--ark-ink\) 5\.5%, var\(--ark-main\)\) !important[^}]*color: var\(--ark-ink\) !important/.test(flat));
ok("CH-08 正文字重：strong 600 墨色", /\.bb-md strong \{ font-weight: 600 !important; color: var\(--ark-ink\) !important; \}/.test(flat));
ok("CH-09 整行加粗作为引导小标题（段前 18px / 15.5px）", /p:has\(> strong:only-child\) \{ margin-top: 18px !important; margin-bottom: 4px !important; font-size: 15\.5px !important/.test(flat));
ok("CH-10 标题层级 h1 20/28 · h2 17/26 · h3 15.5/24 · h4 15/23，600", /\.bb-md h1 \{ margin: 22px 0 10px !important; font-size: 20px !important; line-height: 28px !important; \}/.test(flat) && /\.bb-md h2 \{ margin: 20px 0 8px !important; font-size: 17px !important; line-height: 26px !important; \}/.test(flat) && /\.bb-md h3 \{ margin: 16px 0 6px !important; font-size: 15\.5px !important; line-height: 24px !important; \}/.test(flat) && /\.bb-md h4 \{ margin: 14px 0 4px !important; font-size: 15px !important; line-height: 23px !important; \}/.test(flat));
ok("CH-11 段落 10px 段距、保留换行", /\.bb-md p \{ margin: 10px 0 !important; line-height: inherit !important; white-space: pre-wrap !important;/.test(flat));
ok("CH-12 列表 22 缩进 / 6 行距 / 弱化 marker（li 无额外左 padding）", /\.bb-md ul, .*?\.bb-md ol \{ margin: 10px 0 !important; padding-left: 22px !important; \}/.test(flat) && /\.bb-md li \{ margin: 6px 0 !important; padding-left: 0; line-height: 1\.65 !important; \}/.test(flat) && /\.bb-md li::marker \{ color: var\(--ark-ink-3\);/.test(flat));
ok("CH-13 链接 accent + 细下划线", /\.bb-md a \{ color: var\(--ark-accent\) !important; text-decoration: underline !important; text-decoration-color: color-mix\(in srgb, var\(--ark-accent\) 38%, transparent\) !important;/.test(flat));
ok("CH-14 引用中文不斜体 + 细 accent 左边线 + 次墨文字", /\.bb-md blockquote \{[^}]*border-left: 2px solid color-mix\(in srgb, var\(--ark-accent\) 45%, transparent\) !important[^}]*color: var\(--ark-ink-2\) !important[^}]*font-style: normal !important/.test(flat));
ok("CH-15 行内 code 为 hairline 芯片（6 圆角 / 0.87em / --font-mono）", /:not\(pre\) > code \{ padding: 1\.5px 5px !important; border: 1px solid var\(--ark-hairline\) !important; border-radius: 6px !important;[^}]*font-family: var\(--font-mono\) !important; font-size: 0\.87em !important;/.test(flat));
ok("CH-16 代码块 12 圆角 / 30 顶条 / 12.5px 等宽", /pre\.bb-codeblock \{ margin: 14px 0 !important; padding: 40px 14px 12px !important;[^}]*border-radius: 12px !important;[^}]*font-size: 12\.5px !important; line-height: 1\.65 !important;/.test(flat) && /pre\.bb-codeblock::before \{ height: 30px;/.test(flat));
ok("CH-17 表格卡 12 圆角 + 13px 正文 / 12.5px 600 表头", /\.md-tablewrap \{ margin: 14px 0 !important; border: 1px solid var\(--ark-hairline\) !important; border-radius: 12px !important; background: var\(--ark-surface\) !important; \}/.test(flat) && /table\.md-table \{ font-size: 13px !important; line-height: 21px !important; \}/.test(flat) && /table\.md-table th \{ font-size: 12\.5px !important; font-weight: 600 !important; \}/.test(flat));
ok("CH-18 依据注脚独立轻行：summary 前小圆点 + 展开 surface 卡", /\.msg-evidence summary \{ display: inline-flex; align-items: center; gap: 6px;/.test(flat) && /\.msg-evidence summary::before \{ content: ""; width: 5px; height: 5px;/.test(flat) && /\.msg-evidence \.msg-evidence-list \{[^}]*border: 1px solid var\(--ark-hairline\);[^}]*border-radius: 10px;/.test(flat));
ok("CH-19 分日线为两条 hairline 夹住日期", /\.msg-day-sep::before, .*?\.msg-day-sep::after \{ content: ""; flex: 1 1 auto; height: 1px; background: var\(--ark-hairline\); \}/.test(flat));
ok("CH-20 样式无裸色值 / 含 reduced-motion 与窄窗兜底", !/#[0-9a-fA-F]{3,8}\b/.test(css) && !/rgba?\(/.test(css) && /prefers-reduced-motion: reduce/.test(css) && /@media \(max-width: 760px\)/.test(css));
ok("CH-21 媒体/附件卡与正文列左边缘对齐：缩进 --ark-chat-indent + 卡片 fit-content + 紧跟助手行收紧 -10px", /#log > \.msg\.media\.ark-media \{[^}]*max-width: var\(--ark-chat-col\) !important/.test(flat) && /#log > \.msg\.assistant\.ark-row \+ \.msg\.media\.ark-media \{ margin-top: -10px !important; \}/.test(flat) && /#log > \.msg\.media\.ark-media > \.body \{[^}]*width: fit-content;[^}]*max-width: min\(calc\(100% - var\(--ark-chat-indent\)\), var\(--ark-chat-body\), 520px\) !important;[^}]*margin: 0 0 0 var\(--ark-chat-indent\) !important;/.test(flat));
ok("CH-22 行内代码换行不撑破列：box-decoration-break clone + 正常断行", /-webkit-box-decoration-break: clone;[^}]*box-decoration-break: clone;/.test(flat) && /#log \.bb-md :not\(pre\) > code \{[^}]*white-space: normal !important;/.test(flat));

ok("CH-23 非 ark-row 助手（失败/通知）也走正文列：含 .body.bb-md 透明正文 + 行宽 --ark-chat-col", /#log > \.msg\.assistant > \.body\.bb-md/.test(flat) && /#log > \.msg\.assistant\.turn-failed \{[^}]*max-width: var\(--ark-chat-col\) !important/.test(flat));
ok("CH-24 失败卡与失败收尾对齐：卡片缩进 --ark-chat-indent / 760 宽 + 技术详情与重试行同列、标题与按钮轻量", /#log > \.msg\.assistant\.turn-failed > \.body,[^{}]*\{[^}]*width: calc\(100% - var\(--ark-chat-indent\)\) !important;[^}]*max-width: var\(--ark-chat-body\) !important;[^}]*margin: 0 0 0 var\(--ark-chat-indent\) !important;[^}]*border-left: 3px solid color-mix\(in srgb, var\(--ark-warn\) 62%, transparent\) !important/.test(flat) && /turn-failed > \.msg-tech-note,[^{}]*\{[^}]*margin: 8px 0 0 var\(--ark-chat-indent\) !important;/.test(flat) && /#log > \.turn-recovery \{[^}]*max-width: var\(--ark-chat-col\) !important;[^}]*padding: 0 0 0 var\(--ark-chat-indent\) !important;/.test(flat));

console.log(`\nprove_chat_content: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);
