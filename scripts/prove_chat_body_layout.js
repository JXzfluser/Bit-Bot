"use strict";

/**
 * prove_chat_body_layout.js — 对话区正文怎么排。
 *
 * 用户的原话：「对话款的内容布局太拉了」。现场是一条团队交付消息里带了
 * `## 标题`、`**粗体**`、表格竖线、`---`，界面上原样糊成一整块纯文本墙。
 * 根因不是 CSS，是**渲染路径选错了**：一条消息里只要出现一处外部内容围栏，
 * 整条就被降级成纯文本（链接都不解析）。于是「正文结构完整 + 中间引用了一
 * 句外部原话」的正常交付，看起来像一段未渲染的源码。
 *
 * 这里锁三件事：
 *   ① 围栏那一段仍是纯文本、带来源标签，且围栏里的 <script>/** 不会被当成
 *      标记渲染（安全边界画在段上，不画在整条消息上）；
 *   ② 围栏外的文字照常按 markdown 排（h2 / p / 表格 / 列表）；
 *   ③ 接线与样式没有退回旧写法（index.html 用 renderMixedInto，CSS 给了
 *      可读行宽与块级节奏）。
 *
 * 渲染器用最小 DOM 假件跑，不需要 jsdom / 浏览器（与 prove_message_view 同一手法）。
 */

const fs = require("fs");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");
const ROOT = path.resolve(__dirname, "..");
const mv = require(path.join(ROOT, "hosts/shared/message_view.js"));
const fence = require(path.join(ROOT, "hosts/shared/untrusted_fence.js"));

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log("ok", name);
  } else {
    fail += 1;
    console.error("FAIL", name, detail == null ? "" : detail);
  }
};

function makeDoc() {
  return {
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        className: "",
        textContent: "",
        children: [],
        attrs: {},
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        setAttribute(k, v) {
          this.attrs[k] = String(v);
        },
      };
    },
    createTextNode(text) {
      return { tagName: "#text", text: String(text == null ? "" : text), nodeType: 3 };
    },
  };
}

function renderMixed(text, opts) {
  const doc = makeDoc();
  const root = doc.createElement("div");
  const res = mv.renderMixedInto(root, text, doc, {
    untrusted: fence,
    quoteLabel: opts && opts.quoteLabel ? opts.quoteLabel : "外部原文",
  });
  return { root, res, doc };
}

function walk(node, out) {
  out = out || [];
  out.push(node);
  (node.children || []).forEach((c) => walk(c, out));
  return out;
}
function tags(root) {
  return walk(root).map((n) => n.tagName).filter(Boolean);
}
function find(root, pred) {
  return walk(root).filter(pred);
}
const textOf = (n) => (n.children || []).map(textOf).join("") + (n.textContent || "") + (n.text || "");

/* ── ① 围栏段：纯文本 + 来源标签，且不可注入 ────────────────────────── */

const sourceWord = "对方的原文里写着：**这不是加粗** 和 <script>alert(1)</script>";
const body = [
  "## 情报侦察 · 第 1 棒交付",
  "",
  "先说结论：**这条通道是通的**，问题在排版。",
  "",
  fence.wrap("webfetch", sourceWord),
  "",
  "下一步我去补图。",
].join("\n");

{
  const { root, res } = renderMixed(body);
  check("W-60 围栏被切成独立块（quoted=1）", res.quoted === 1, JSON.stringify(res));

  const quotes = find(root, (n) => n.className === "ub-quote");
  check("W-61 只有一个 quote 块", quotes.length === 1, String(quotes.length));

  const qbodies = find(root, (n) => n.className === "ub-quote-body");
  check("W-62 quote 正文保住原文", qbodies.length === 1 && textOf(qbodies[0]).indexOf("这不是加粗") >= 0);
  check("W-63 quote 里不生成 script 节点", tags(root).indexOf("SCRIPT") < 0);
  check(
    "W-64 quote 里的 ** 原样保留（不进 markdown）",
    textOf(qbodies[0]).indexOf("**这不是加粗**") >= 0,
    textOf(qbodies[0])
  );

  const srcs = find(root, (n) => n.className === "ub-quote-src");
  check("W-65 quote 标了来源", srcs.length === 1 && textOf(srcs[0]).indexOf("webfetch") >= 0, srcs.length ? textOf(srcs[0]) : "");

  /* ── ② 围栏外：照常 markdown ─────────────────────────────────────── */
  const all = tags(root);
  check("W-66 围栏外的小标题渲染成 h2", all.indexOf("H2") >= 0, all.join(","));
  check("W-67 围栏外的正文渲染成 p", all.filter((t) => t === "P").length >= 2, all.join(","));
  check("W-68 渲染结果里没有裸 ** 残留", textOf(root).indexOf("**这条通道是通的**") < 0, textOf(root).slice(0, 120));

  const quoteAt = root.children.findIndex((n) => n.className === "ub-quote");
  const afterQuote = root.children.slice(quoteAt + 1);
  check(
    "W-69 围栏之后的文字排在 quote 之后（顺序不丢）",
    quoteAt >= 0 && afterQuote.length > 0 && textOf({ children: afterQuote }).indexOf("补图") >= 0
  );
}

/* ── ③ 无围栏：一条普通消息不该被 quote 化 ────────────────────────── */
{
  const { root, res } = renderMixed("## 标题\n\n普通一段。");
  check("W-70 没有围栏时 quoted=0", res.quoted === 0);
  check("W-71 没有围栏时不出 quote 块", find(root, (n) => n.className === "ub-quote").length === 0);
  check("W-72 没有围栏时标题仍是 h2", tags(root).indexOf("H2") >= 0);
}

/* ── ④ 只有围栏：不留空壳 ─────────────────────────────────────────── */
{
  const { root, res } = renderMixed(fence.wrap("web_search", "只有外部原文，没有别的话。"));
  check("W-73 纯围栏消息 quoted=1", res.quoted === 1);
  const empties = find(root, (n) => n.tagName === "P" && !textOf(n).trim());
  check("W-74 纯围栏消息不产生空段落", empties.length === 0, String(empties.length));
}

/* ── ⑤ 表格仍然是表格（长交付里最常见的那块） ──────────────────────── */
{
  const table = ["| 项 | 值 |", "| --- | --- |", "| 待发 | 9 |", "| 没配图 | 5 |"].join("\n");
  const { root } = renderMixed("## 读数\n\n" + table);
  check("W-75 表格渲染成 table", tags(root).indexOf("TABLE") >= 0, tags(root).join(","));
  check("W-76 表格外面包了可横向滚动的壳", find(root, (n) => n.className === "md-tablewrap").length === 1);
}

/* ── ⑥ 接线：不许退回「整条降级」的旧写法 ─────────────────────────── */
{
  const html = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(ROOT);
  check("W-77 addMsg 走混合渲染", /has-untrusted[\s\S]{0,120}renderUntrustedBody\(bodyEl, fenceText\)/.test(html));
  check("W-78 旧写法已删除", html.indexOf("applyLinkBodyTo(bodyEl, fenceText)") < 0);
  check("W-79 围栏消息也标 bb-md（拿得到排版）", /has-untrusted[\s\S]{0,120}bodyEl\.classList\.add\("bb-md"\)/.test(html));
  check("W-80 混合渲染调用共享模块", html.indexOf("renderMixedInto(container, raw, document") >= 0);
  check("W-81 三语都有 quote 标签", (html.match(/untrustedQuoteLabel:/g) || []).length === 3);
}

/* ── ⑦ 样式：可读行宽 + 块级节奏 + quote 的形状 ───────────────────── */
{
  const css = fs.readFileSync(path.join(ROOT, "hosts/desktop/ui_chat.css"), "utf8");
  check("W-82 正文有行宽上限", /\.msg \.body\.bb-md\s*\{[^}]*max-width:\s*\d+ch/.test(css));
  check("W-83 正文不再 pre-wrap（否则段落间距翻倍）", /\.msg \.body\.bb-md\s*\{[^}]*white-space:\s*normal/.test(css));
  check("W-84 段落有下边距", /\.msg \.body\.bb-md p\s*\{[^}]*margin:\s*0 0 \d+px/.test(css));
  check("W-85 标题有上下留白", /\.msg \.body\.bb-md h2\s*\{[^}]*font-size/.test(css));
  check("W-86 列表有缩进", /\.msg \.body\.bb-md ul,[\s\S]{0,160}padding-left/.test(css));
  check("W-87 表格有边框与内距", /\.msg \.body\.bb-md table\.md-table th,[\s\S]{0,200}padding:/.test(css));
  check("W-88 quote 块有底色与边框", /\.ub-quote\s*\{[^}]*border:\s*1px solid var\(--line\)/.test(css));
  check("W-89 quote 正文可滚动，长原文不撑破窗口", /\.ub-quote-body\s*\{[^}]*overflow-y:\s*auto/.test(css));
}

console.log(`\nprove_chat_body_layout: ${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
