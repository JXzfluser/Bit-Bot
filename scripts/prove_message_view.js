"use strict";

/**
 * prove_message_view.js — 一份 Markdown 渲染，两个工作面共用。
 *
 * 这里不测「好看」，测三条会真出事的东西：
 *   ① 模型输出里的 HTML 只能是**文本**（没有 innerHTML、没有真 <img>/<script> 节点）；
 *   ② 结构对：标题档位、代码块、表格、嵌套列表、引用、分隔线；
 *   ③ 链接只认 http(s)，javascript:/data: 退化成文字且不可点。
 *
 * 用最小 DOM 假件跑，不需要 jsdom / 浏览器：渲染器的 doc 是注入的。
 */

const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const mv = require(path.join(ROOT, "hosts/shared/message_view.js"));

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
      return { text: String(text == null ? "" : text), nodeType: 3 };
    },
  };
}
function render(text) {
  const doc = makeDoc();
  const root = doc.createElement("div");
  mv.renderInto(root, text, doc);
  return root;
}
function walk(node, out) {
  out = out || [];
  out.push(node);
  (node.children || []).forEach((c) => walk(c, out));
  return out;
}
function texts(node) {
  return walk(node)
    .filter((n) => n.nodeType === 3)
    .map((n) => n.text)
    .join("");
}
function classes(node) {
  return walk(node).map((n) => n.className || "").filter(Boolean);
}
function tags(node) {
  return walk(node).map((n) => n.tagName).filter(Boolean);
}

/* M1 模型输出里的 HTML 只能是文本 */
{
  const evil = '<img src=x onerror="alert(1)">\n\n<script>alert(2)</script>';
  const root = render(evil);
  check(
    "M1 原始 HTML 只是文本，不生成 img/script 节点",
    tags(root).every((t) => t !== "IMG" && t !== "SCRIPT") &&
      texts(root).includes("<img src=x") &&
      texts(root).includes("<script>"),
    JSON.stringify({ tags: tags(root), text: texts(root).slice(0, 80) }),
  );
}

/* 说明：渲染器内部不许出现 innerHTML —— 这是「不拼 HTML 字符串」的硬约束 */
{
  const fs = require("fs");
  const src = fs.readFileSync(path.join(ROOT, "hosts/shared/message_view.js"), "utf8");
  check("M2 渲染器不碰 innerHTML / outerHTML", !/innerHTML|outerHTML/.test(src));
  check("M3 渲染器不注入 document.write / eval", !/document\.write|\beval\(/.test(src));
}

/* M4 标题档位 */
{
  const root = render("# 一级\n## 二级\n### 三级\n#### 四级");
  const cls = classes(root);
  check(
    "M4 标题档位映射到 md-h1..h4",
    ["md-h md-h1", "md-h md-h2", "md-h md-h3", "md-h md-h4"].every((c) => cls.includes(c)),
    JSON.stringify(cls),
  );
}

/* M5 代码块：内容原样、语言留下、块里的 - / # 不当列表和标题 */
{
  const root = render("```bash\n# 注释\n- 不是列表\n**不是粗体**\n```");
  const pre = walk(root).find((n) => n.tagName === "PRE");
  check(
    "M5 代码块原样保留（语言 + 文本）",
    pre && pre.attrs["data-lang"] === "bash" && texts(pre).includes("# 注释") &&
      texts(pre).includes("- 不是列表") && texts(pre).includes("**不是粗体**") &&
      !walk(root).some((n) => n.tagName === "LI" || n.className === "md-h md-h1"),
    pre ? JSON.stringify({ lang: pre.attrs, text: texts(pre) }) : "no pre",
  );
}

/* M6 表格：表头 + 数据行 */
{
  const root = render("| 名称 | 值 |\n|---|---|\n| a | 1 |\n| b | 2 |");
  const table = walk(root).find((n) => n.tagName === "TABLE");
  const rows = table ? walk(table).filter((n) => n.tagName === "TR") : [];
  const ths = table ? walk(table).filter((n) => n.tagName === "TH") : [];
  check(
    "M6 表格收成 thead + 数据行",
    table && table.className === "md-table" && rows.length === 3 && ths.length === 2,
    JSON.stringify({ rows: rows.length, ths: ths.length }),
  );
}

/* M7 嵌套列表：子列表挂在父 <li> 里，不塌成同一层 */
{
  const root = render("- 父\n  - 子\n- 父二");
  const ul = walk(root).find((n) => n.tagName === "UL");
  const li = ul ? ul.children.find((n) => n.tagName === "LI") : null;
  const childUl = li ? li.children.find((n) => n.tagName === "UL") : null;
  check(
    "M7 嵌套列表挂在父 li 里",
    Boolean(ul && li && childUl && texts(childUl).includes("子")),
    JSON.stringify({ ul: Boolean(ul), childUl: Boolean(childUl) }),
  );
}

/* M8 同一层从无序切有序：另起列表，不混 */
{
  const root = render("- a\n1. b");
  check(
    "M8 无序切有序另起列表",
    walk(root).some((n) => n.tagName === "OL") && walk(root).some((n) => n.tagName === "UL"),
  );
}

/* M9 引用 / 分隔线 */
{
  const root = render("> 一句引用\n\n---");
  check(
    "M9 引用与分隔线",
    classes(root).includes("md-q") && classes(root).includes("md-hr"),
    JSON.stringify(classes(root)),
  );
}

/* M10 行内粗体 / 代码 */
{
  const root = render("这是 **粗** 和 `code`");
  check(
    "M10 粗体与行内代码",
    tags(root).includes("STRONG") && tags(root).includes("CODE"),
    JSON.stringify(tags(root)),
  );
}

/* M11 http(s) 链接可点且带 noopener */
{
  const root = render("看 [这里](https://example.com/a?b=1)");
  const a = walk(root).find((n) => n.tagName === "A");
  check(
    "M11 https 链接带 noopener noreferrer",
    a && a.attrs.href === "https://example.com/a?b=1" && a.attrs.rel === "noopener noreferrer" &&
      a.attrs.target === "_blank",
    a ? JSON.stringify(a.attrs) : "no a",
  );
}

/* M12 javascript: / data: / 相对路径不成链接 */
{
  const root = render("[坏](javascript:alert(1)) [坏2](data:text/html,x) [相对](./a.md)");
  const links = walk(root).filter((n) => n.tagName === "A");
  check(
    "M12 非 http(s) 链接退化成文字",
    links.length === 0 && texts(root).includes("javascript:alert(1)"),
    JSON.stringify(links.map((n) => n.attrs)),
  );
}

/* M13 图片语法不生成 <img>（会触发远端拉取） */
{
  const root = render("![图](https://example.com/a.png)");
  check("M13 图片降级成文字，不发 <img>", !tags(root).includes("IMG") && texts(root).includes("https://example.com/a.png"));
}

/* M14 未闭合代码块也要收尾，别把后面的正文吞掉 */
{
  const root = render("```js\nconst a = 1;");
  const pre = walk(root).find((n) => n.tagName === "PRE");
  check("M14 未闭合代码块也收尾", pre && texts(pre).includes("const a = 1;"));
}

/* M15 手机模板与桌面共用同一份文件（不是各存一份） */
{
  const fs = require("fs");
  const mobile = fs.readFileSync(path.join(ROOT, "hosts/shared/mobile_console.js"), "utf8");
  const client = fs.readFileSync(path.join(ROOT, "hosts/shared/mobile_console_client.js"), "utf8");
  check(
    "M15 手机页内联共享渲染器且客户端不再自带解析",
    /message_view\.js/.test(mobile) && /MESSAGE_VIEW_JS/.test(mobile) &&
      /BitBotMessageView/.test(client) && !/function inlineFmt/.test(client),
    JSON.stringify({
      mobileReads: /message_view\.js/.test(mobile),
      clientDelegates: /BitBotMessageView/.test(client),
      clientOwnParser: /function inlineFmt/.test(client),
    }),
  );
}

console.log("prove_message_view: PASS=" + pass + " FAIL=" + fail);
process.exit(fail ? 1 : 0);
