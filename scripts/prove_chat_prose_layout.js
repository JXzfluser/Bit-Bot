#!/usr/bin/env node
"use strict";

/**
 * prove_chat_prose_layout.js — 单聊对话「输入原样 / 输出排版」契约（第 272 轮）。
 *
 * 真机走查（隔离开发实例 + 合成富文本会话）发现三类排版问题：
 *   1. 用户输入走 Markdown 解析：`1. 2. 3.` 被排成有序列表、多行被拆成带段距的 <p>；
 *      BotArk MessageBubble 的 mine 分支是纯文本 + whitespace-pre-wrap / break-words。
 *   2. 长回复文章卡外面还套着第 203 轮的 6% 灰气泡（特异度更高），双层容器把正文挤到 460px。
 *   3. 短报告（361–720 字）也被 .ark-ac:not(.is-expanded) 限高 340px 截断，却没有展开钮。
 *
 * 这道门锁住：
 *   CP-01 chat_user_text 模块：原样写入 textContent、CRLF 归一、挂 bb-user-text；
 *   CP-02 app_main 接线：role === "user" 走 __bbRenderUserText，不走 renderMarkdownBody；
 *   CP-03 index.html / features/index.js 接入与版本串；
 *   CP-04 CSS：用户气泡 pre-wrap；文章卡外层去气泡且 82%/720 宽；
 *   CP-05 CSS：正文块级排版对齐 BotArk MarkdownText（段落/标题/表格/代码块/整行加粗）；
 *   CP-06 文章卡：打 ark-row--article、仅 >720 字加 is-collapsible、CSS 只对可折叠卡限高；
 *   CP-07 改动 CSS 无裸色 / transition:all。
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
let PASS = 0;
let FAIL = 0;
const ok = (id, msg) => { PASS += 1; console.log("  ✓ " + id + " " + msg); };
const bad = (id, msg) => { FAIL += 1; console.log("  ✗ " + id + " " + msg); };
const check = (id, cond, msg) => (cond ? ok(id, msg) : bad(id, msg));

/* ── CP-01 原样文本模块 ───────────────────────────────────────────── */
const modPath = path.join(REPO, "hosts/desktop/features/chat_user_text.js");
const mod = require(modPath);
const RAW = "# 标题\n1. 检查草稿\n2. 改标题\n- 列表项\n**粗体** 与 `code`\n| a | b |\n---\n> 引用";
const el = { textContent: "", classes: [], classList: { add(...cs) { for (const c of cs) this._o.classes.push(c); } }, _o: null };
el.classList._o = el;
const out = mod.renderUserText(el, RAW.replace(/\n/g, "\r\n"));
check("CP-01", mod.normalize("a\r\nb\rc") === "a\nb\nc", "normalize：CRLF / CR 统一成 LF");
check("CP-02", out === el && el.textContent === RAW, "renderUserText：原文逐字写入 textContent（Markdown 符号不被改写）");
check("CP-03", el.classes.join(",") === "bb-md,bb-user-text", "renderUserText：只挂 bb-md + bb-user-text 两个类");
check("CP-04", mod.renderUserText(null, "x") === null && el.textContent === RAW, "空节点安全返回，不改动已有内容");

/* ── CP-02 app_main 接线 ───────────────────────────────────────────── */
const appMain = read("hosts/desktop/app_main.js");
const addMsgIdx = appMain.indexOf("function addMsg(role, text, opts)");
const addMsgBlock = addMsgIdx >= 0 ? appMain.slice(addMsgIdx, addMsgIdx + 3200) : "";
check("CP-05",
  /else if \(role === "user"\)[\s\S]{0,220}__bbRenderUserText[\s\S]{0,160}else \{[\s\S]{0,160}renderMarkdownBody\(bodyEl, fenceText\)/.test(addMsgBlock),
  "addMsg：user 分支走 __bbRenderUserText，assistant / 其它仍走 renderMarkdownBody");
check("CP-06",
  !/if \(role === "assistant"\) decorateArtifactCard/.test(addMsgBlock.slice(0, addMsgBlock.indexOf("renderUntrustedBody"))) ||
  addMsgBlock.indexOf("__bbRenderUserText") < addMsgBlock.indexOf("decorateArtifactCard(el, bodyEl, fenceText)"),
  "用户分支在 decorateArtifactCard 之前分流（用户消息不会被包文章卡）");
check("CP-07",
  /if \(el\.classList\.contains\("has-untrusted"\)\) \{[\s\S]{0,120}renderUntrustedBody\(bodyEl, fenceText\);[\s\S]{0,40}else if \(role === "user"\)/.test(addMsgBlock),
  "外部围栏内容（has-untrusted）仍优先走 renderUntrustedBody，不被用户分支抢走");
check("CP-08", appMain.split("\n").length <= 25700, "app_main.js 行数不破 25700 基线（实测 " + appMain.split("\n").length + "）");

/* ── CP-03 接入与版本串 ────────────────────────────────────────────── */
const html = read("hosts/desktop/index.html");
const feIndex = read("hosts/desktop/features/index.js");
check("CP-09", /import "\.\/chat_user_text\.js";/.test(feIndex), "features/index.js 导入 chat_user_text.js");
check("CP-10",
  /features\/botark_chat_rows\.css\?v=20261223b/.test(html) &&
  /features\/botark_chat_content\.css\?v=20261223b/.test(html) &&
  /features\/botark_chat_row\.css\?v=20261223b/.test(html) &&
  /features\/botark_article_card\.css\?v=20261220a/.test(html) &&
  /features\/index\.js\?v=20261223b/.test(html),
  "index.html 版本串已 bump（botark_chat_rows.css / botark_article_card.css / features/index.js）");
check("CP-11", /features\/botark_article_card\.css[^>]*>\s*[\s\S]{0,200}features\/botark_chat_rows\.css/.test(html),
  "载入顺序：botark_article_card.css 在 botark_chat_rows.css 之前（第 272 轮覆盖写在 rows）");

/* ── CP-04 / CP-05 CSS 契约 ────────────────────────────────────────── */
const rowsCss = read("hosts/desktop/features/botark_chat_rows.css");
const rowCss = read("hosts/desktop/features/botark_chat_row.css");
const stripCss = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const rowCode = stripCss(rowCss);
const contentCode = stripCss(read("hosts/desktop/features/botark_chat_content.css"));
const rowRule = (sel) => {
  const i = rowCode.indexOf(sel);
  if (i < 0) return "";
  const j = rowCode.indexOf("}", i);
  return rowCode.slice(i, j < 0 ? undefined : j);
};
const c01 = /#log > \.msg\.user > \.body\.bb-user-text \{[^}]*white-space:\s*pre-wrap !important/.test(rowCode);
check("CP-12", c01, "用户气泡 .bb-user-text：white-space: pre-wrap（换行原样保留，归 chat_row.css）");
const articleHost = rowRule(".ark-row--article > .body.ark-ac-host.bb-md {");
const c02 = /width:\s*100% !important/.test(articleHost) &&
  /max-width:\s*var\(--ark-chat-body\) !important/.test(articleHost) &&
  /padding:\s*0 !important/.test(articleHost) &&
  /background:\s*transparent !important/.test(articleHost);
check("CP-13", c02, "文章卡外层 .body：去气泡底 + 宽度 100%/--ark-chat-body 对齐正文列（不再 82%/720）");
check("CP-14",
  /#log \.bb-md p \{[^}]*margin:\s*10px 0 !important[^}]*line-height:\s*inherit !important[^}]*white-space:\s*pre-wrap !important/.test(contentCode),
  "段落：10px 段距 + 继承行高 + pre-wrap（content.css 独占）");
check("CP-15",
  /#log \.bb-md h1 \{ margin: 22px 0 10px !important; font-size: 20px !important; line-height: 28px !important; \}/.test(contentCode) &&
  /#log \.bb-md h2 \{ margin: 20px 0 8px !important; font-size: 17px !important; line-height: 26px !important; \}/.test(contentCode) &&
  /#log \.bb-md h3 \{ margin: 16px 0 6px !important; font-size: 15\.5px !important; line-height: 24px !important; \}/.test(contentCode) &&
  /#log \.bb-md h4 \{ margin: 14px 0 4px !important; font-size: 15px !important; line-height: 23px !important; \}/.test(contentCode),
  "标题阶梯（content.css）：h1 20/28、h2 17/26、h3 15.5/24、h4 15/23");
check("CP-16", /#log \.bb-md p:has\(> strong:only-child\) \{[^}]*margin-top:\s*18px !important/.test(contentCode),
  "整行加粗（**卡在哪**）按小标题留白");
check("CP-17",
  /\.md-tablewrap \{[^}]*margin:\s*14px 0 !important[^}]*border-radius:\s*12px !important[^}]*background:\s*var\(--ark-surface\) !important/.test(contentCode) &&
  /table\.md-table \{[^}]*font-variant-numeric:\s*tabular-nums/.test(contentCode) &&
  /table\.md-table \{[^}]*font-size:\s*13px !important/.test(contentCode) &&
  /table\.md-table td \{[^}]*padding:\s*8px 12px !important/.test(contentCode) &&
  /table\.md-table th,\nbody[^{]*table\.md-table td \{[^}]*border:\s*0 !important/.test(contentCode) &&
  /table\.md-table th \{[^}]*border-bottom:\s*1px solid var\(--ark-hairline\) !important/.test(contentCode) &&
  /table\.md-table th \{[^}]*font-size:\s*12\.5px !important/.test(contentCode),
  "表格：圆角 12 卡片 + 只留横线（无全格线）+ 13px 正文 / 12.5px 表头 tabular-nums");
check("CP-18",
  /pre\.bb-codeblock \{[^}]*margin:\s*14px 0 !important[^}]*padding:\s*40px 14px 12px !important[^}]*border-radius:\s*12px !important/.test(contentCode) &&
  /pre\.bb-codeblock \{[^}]*font-size:\s*12\.5px !important[^}]*line-height:\s*1\.65 !important/.test(contentCode) &&
  /pre\.bb-codeblock::before \{[^}]*height:\s*30px/.test(contentCode) &&
  /pre\.bb-codeblock::before \{[^}]*position:\s*absolute/.test(contentCode) &&
  /bb-codeblock-lang \{[^}]*left:\s*14px[^}]*height:\s*30px[^}]*line-height:\s*30px[^}]*font-size:\s*11px[^}]*letter-spacing:\s*0\.02em/.test(contentCode) &&
  /bb-codeblock-lang \{[^}]*text-transform:\s*lowercase/.test(contentCode) &&
  /bb-codeblock-copy \{[^}]*top:\s*4px[^}]*right:\s*8px[^}]*height:\s*22px[^}]*padding:\s*0 8px[^}]*border-radius:\s*6px/.test(contentCode) &&
  /bb-codeblock-copy \{[^}]*position:\s*absolute/.test(contentCode),
  "代码块：12px 卡 + 顶部 30px 工具条（11px 语言名 / 复制 ghost 钮），结构位随排版同归 content.css");

/* ── CP-06 文章卡 ──────────────────────────────────────────────────── */
const acJs = read("hosts/desktop/features/botark_article_card.js");
const acCss = stripCss(read("hosts/desktop/features/botark_article_card.css"));
check("CP-19",
  /if \(msg && msg\.classList\) msg\.classList\.add\("ark-row--article"\)/.test(acJs),
  "buildCard：消息行打 ark-row--article（供外层去气泡的选择器命中）");
check("CP-20",
  /if \(collapsible\) card\.classList\.add\("is-collapsible"\)/.test(acJs),
  "buildCard：只有 >720 字（collapsible）才打 is-collapsible");
check("CP-21",
  /\.ark-ac\.is-collapsible:not\(\.is-expanded\) \.ark-ac-body \{[^}]*max-height:\s*340px/.test(acCss) &&
  !/\.ark-ac:not\(\.is-expanded\) \.ark-ac-body \{/.test(acCss),
  "文章卡 CSS：限高只作用于可折叠卡（短报告不再被截断且无展开钮）");
check("CP-22", /\.ark-ac \{[\s\S]{0,180}max-width:\s*100%/.test(acCss), "文章卡自身 max-width:100%（宽度交给外层 host 的 --ark-chat-body 列）");

/* ── CP-07 样式合规（只扫本轮动过的两个 CSS；规则同 audit_style.js） ── */
function rawColorViolations(src) {
  const lines = stripCss(src).split(/\r?\n/);
  const bads = [];
  lines.forEach((l, i) => {
    const t = l.trim();
    if (!t || /^--[a-z0-9-]+\s*:/i.test(t)) return;
    if (/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/.test(t) || /transition(?:-property)?\s*:\s*all\b/.test(t)) bads.push(i + 1);
  });
  return bads;
}
const badRows = rawColorViolations(rowsCss);
const badAc = rawColorViolations(read("hosts/desktop/features/botark_article_card.css"));
check("CP-23", badRows.length === 0 && badAc.length === 0,
  "botark_chat_rows.css / botark_article_card.css 无裸色值、无 transition:all（违规行：" + JSON.stringify([badRows, badAc]) + "）");

/* ── CP-08 第 296 轮：依据注脚独立行 + Markdown 图片外链卡片 ── */
const chatMedia = read("hosts/desktop/features/botark_chat_media.js");
const rowJs311 = read("hosts/desktop/features/botark_chat_row.js");
check("CP-24",
  /function moveEvidence\(el\)/.test(rowJs311) &&
  /querySelector\(":scope > \.body > \.msg-evidence"\)/.test(rowJs311) &&
  /el\.insertBefore\(ev, body\.nextSibling\)/.test(rowJs311) &&
  !/decorateEvidence|msg-evidence/.test(chatMedia) && !/setInterval/.test(chatMedia) &&
  /> \.msg\.assistant\.ark-row > \.msg-evidence \{[^}]*grid-row:\s*2/.test(rowCss) &&
  /:has\(> \.msg-evidence\) > \.msg-actions\.ark-row-meta \{ grid-row: 3; \}/.test(rowCss),
  "依据注脚由 chat_row presenter 搬到 .msg 独立行（grid-row 2），meta 顺延到第 3 行；media 装饰器不再重复管/不再轮询");
check("CP-25",
  /\.md-extimg \{[^}]*border:\s*1px solid var\(--ark-hairline\)/.test(rowsCss) &&
  /\.md-extimg-alt \{[^}]*text-overflow:\s*ellipsis/.test(rowsCss) &&
  /\.md-extimg-host \{/.test(rowsCss) &&
  /function decorateExtimg\(sc\)/.test(chatMedia) &&
  /querySelectorAll\("a\.md-extimg"\)/.test(chatMedia) &&
  /\.md-extimg-ic/.test(chatMedia) && /icon\("image", 14\)/.test(chatMedia),
  "Markdown 图片降级为 Sand 外链卡片（alt 截断 + host 提示 + registry 图标）");

console.log(`prove_chat_prose_layout: PASS=${PASS} FAIL=${FAIL}`);
process.exit(FAIL === 0 ? 0 : 1);
