#!/usr/bin/env node
/* prove_design_contract.mjs — DESIGN.md 是唯一数值源，且实现真的照它长（DC-01..DC-08）
 *
 * 缘起（2026-12-02 裁决）：桌面端基准从「对标 Grok 真源」改成「OpenMaus 现行落地」。
 * 换基准最怕的不是改错，而是**同一批数值散在四个地方各写一份**：
 *   DESIGN.md（契约）、design.qa.yaml（插件锚点）、docs/ux/*.md（叙述）、ui_v16.css（实现）。
 * 历史上 e2e 门就因为手抄常量绿了 21/21 却证明不了像谁（§8.179 同形）。这把尺子只干一件事：
 * 让「契约 / 锚点 / 真机读数 / 实现」四者必须同源，谁偷偷改一份就当场红。
 *
 * 判据分层：
 *   结构层（DC-01/02）—— 契约能解析、{token} 引用闭环、骨架值真的走 CSS token 而不是散落字面量；
 *   同源层（DC-04/05/07）—— 插件锚点、债务台账、冷启动真机读数三处都必须等于契约，不许第二套常量；
 *   债务层（DC-03）—— 字面色 / 半档字号 / !important / 无兜底悬空 var / 同名 token 多写者，只降不升；
 *   自证层（DC-06/08）—— 本脚本源码里不许出现契约 px 字面量；七类突变必须各打断一条对应判据。
 *
 * 写法约束（沿用 §8.181 的坑）：编号必须出现在 ok("...") 的**双引号字面量**里，
 * 孤门尺 AC-02 从源码字面量提取编号，反引号模板它读不到。数值一律 + 拼接。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const REPO = path.resolve(import.meta.dirname, "..");
const DESIGN = path.join(REPO, "DESIGN.md");
const QA = path.join(REPO, "design.qa.yaml");
const V16 = path.join(REPO, "hosts/desktop/ui_v16.css");
const CHROME = path.join(REPO, "hosts/desktop/ui_chrome.css");
const COMPONENTS = path.join(REPO, "hosts/desktop/ui_components.css");
const INDEX = path.join(REPO, "hosts/desktop/index.html");
const EVIDENCE = path.join(REPO, "docs/design/desktop-target/reference/v16-live-geometry.json");
const SELF = new URL(import.meta.url).pathname;

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 260) : "")); };

const read = (p) => fs.readFileSync(p, "utf8");
const require = createRequire(path.join(REPO, "hosts/desktop/package.json"));
let yaml;
try {
  yaml = require("js-yaml");
} catch (e) {
  bad("[DC-01] 解析器不可用（hosts/desktop/node_modules/js-yaml 缺失）", e && e.message);
  console.log("PASS=" + pass + " FAIL=" + fail + " SKIP=0");
  process.exit(1);
}

/* ---------- 契约读取（DESIGN.md frontmatter 是唯一数值源） ---------- */
function frontmatter(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---/);
  return m ? m[1] : "";
}
const T = yaml.load(frontmatter(read(DESIGN))) || {};
const Q = yaml.load(read(QA)) || {};
const get = (obj, dotted) => dotted.split(".").reduce((n, k) => (n == null ? n : n[k]), obj);
const pxNum = (v) => (typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : NaN);

// 契约里的所有 px 数值（含组件/刻度/字阶），供锚点比对与字面量自检使用
function contractNumbers(node, bag = new Set()) {
  if (node == null) return bag;
  if (typeof node === "object") { for (const v of Object.values(node)) contractNumbers(v, bag); return bag; }
  const n = pxNum(node);
  if (Number.isFinite(n)) bag.add(Math.round(n * 100) / 100);
  return bag;
}
function contractStrings(node, bag = new Set()) {
  if (node == null) return bag;
  if (typeof node === "object") { for (const v of Object.values(node)) contractStrings(v, bag); return bag; }
  if (typeof node === "string") bag.add(node.trim().toLowerCase());
  return bag;
}
const CN = contractNumbers(T);
const COLOR_SET = new Set(Object.values(T.colors || {}).map((c) => String(c).toLowerCase()));
// hex 与 rgb() 是同一个颜色的两种写法：锚点写 rgb()、契约写 #rrggbb 时必须能对上
const normColor = (s) => {
  const v = String(s).toLowerCase().replace(/\s+/g, "");
  const m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (m) {
    const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
    return "rgb(" + [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(",") + ")";
  }
  const fn = v.match(/^rgba?\(([^)]+)\)$/);
  if (!fn) return v;
  const p = fn[1].split(/[,/]/).map((x) => x.trim()).filter(Boolean);
  const nums = p.slice(0, 3).map((x) => Math.round(parseFloat(x) * 100) / 100);
  const a = p.length > 3 ? Math.round(parseFloat(p[3]) * 1000) / 1000 : 1;
  return (a < 1 ? "rgba(" : "rgb(") + nums.join(",") + (a < 1 ? "," + a : "") + ")";
};
const NO_FILL = "rgba(0,0,0,0)";

/* ---------- 各判据实现（纯函数，返回问题数组，供 DC-08 突变复用） ---------- */
function checkStructure(designText) {
  const probs = [];
  const groups = ["colors", "typography", "rounded", "spacing", "components"];
  const doc = designText || read(DESIGN);
  const t = yaml.load(frontmatter(doc)) || {};
  for (const g of groups) {
    if (!t[g] || typeof t[g] !== "object" || !Object.keys(t[g]).length) probs.push("缺少分组 " + g);
  }
  const refs = [...doc.matchAll(/\{(colors|typography|rounded|spacing|components)\.[a-zA-Z0-9-]+\}/g)].map((m) => m[0]);
  const dead = [...new Set(refs)].filter((r) => !Number.isFinite(pxNum(get(t, r.slice(1, -1)))) && get(t, r.slice(1, -1)) === undefined);
  if (dead.length) probs.push("引用了解析不到的 token: " + dead.slice(0, 6).join(" "));
  const compRefs = [...Object.values(t.components || {}).flatMap((c) => Object.values(c || {})).filter((v) => typeof v === "string")]
    .flatMap((v) => [...String(v).matchAll(/\{([a-zA-Z0-9_.-]+)\}/g)].map((m) => m[1]))
    .filter((p) => !p.startsWith("components."));
  const compDead = [...new Set(compRefs)].filter((p) => get(t, p) === undefined);
  if (compDead.length) probs.push("组件里悬空引用: " + compDead.join(" "));
  if (!probs.length) probs.counts = { groups: groups.length, colors: Object.keys(t.colors || {}).length, type: Object.keys(t.typography || {}).length, rounded: Object.keys(t.rounded || {}).length, spacing: Object.keys(t.spacing || {}).length, comps: Object.keys(t.components || {}).length, refs: refs.length };
  return probs;
}

function checkSkeletonTokenSource(t) {
  const css = read(V16);
  const probs = [];
  const pairs = [
    ["--surface-frame", t.components["chat-frame"].width],
    ["--surface-col", t.components["chat-column"].width],
    ["--surface-inset", t.spacing.inset],
    ["--surface-tail", t.spacing.tail],
  ];
  for (const [name, want] of pairs) {
    const re = new RegExp(name + ":\\s*" + pxNum(want) + "px");
    if (!re.test(css)) probs.push(name + " 没有按契约定义成 " + want);
  }
  // 骨架落点必须走 var()，不许把 960 抄进规则里
  const blocks = [...css.matchAll(/body\.grok-ui (?:#log|#composer(?:\.[a-z-]+)?)[^{]*\{([^}]*)\}/g)].map((m) => m[1]);
  const frameTok = String(t.components["chat-frame"].width);
  const literalFrame = blocks.filter((b) => new RegExp("max-width:\\s*" + frameTok + "\\b").test(b) && !/var\(--surface-frame\)/.test(b));
  if (literalFrame.length) probs.push("有 " + literalFrame.length + " 处把 frame 宽写成字面量而没走 var(--surface-frame)");
  const viaVar = blocks.filter((b) => /max-width:\s*var\(--surface-frame\)/.test(b)).length;
  if (!viaVar) probs.push("#log / #composer 都没用 var(--surface-frame)");
  if (!probs.length) probs.counts = { blocks: blocks.length, viaVar };
  return probs;
}

function cssCascadeFiles() {
  // href 可能带缓存位（ui_v16.css?v=20261201y），必须去掉 query 再解析，
  // 否则级联少一层：本轮第一次跑就被这条正则坑掉，把 v16 的 56 处悬空 var 读成 5 处。
  const list = [...read(INDEX).matchAll(/<link[^>]+href="\.\/([^"?#]+(?:\?[^"]*)?)"/g)]
    .map((m) => m[1].split("?")[0])
    .filter((f) => f.endsWith(".css"));
  return { list, css: list.map((f) => { try { return read(path.join(REPO, "hosts/desktop", f)); } catch { return ""; } }).join("\n") };
}

function checkDebt(t, limits) {
  const css = read(V16);
  const ladder = new Set(Object.values(t.typography || {}).map((v) => pxNum(v && v.fontSize)).filter(Number.isFinite));
  const offLadder = [...css.matchAll(/font-size:\s*([0-9.]+)px/g)].map((m) => parseFloat(m[1])).filter((n) => !ladder.has(n));
  const colors = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)].map((m) => m[0].toLowerCase());
  const important = (css.match(/!important/g) || []).length;
  // 同名 token 多写者：同一个 --x 在 CSS 里被定义 ≥2 次
  const defCount = {};
  for (const m of css.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defCount[m[1]] = (defCount[m[1]] || 0) + 1;
  const multi = Object.entries(defCount).filter(([, c]) => c > 1);
  // 无定义且无兜底的 var()（= 静默失效），按 index.html 的真实级联 + JS 运行时注入判定
  const { list, css: allCss } = cssCascadeFiles();
  const defined = new Set([...allCss.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  for (const m of read(INDEX).matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defined.add(m[1]);
  const injected = new Set();
  for (const f of ["index.html", "ui_v16.js", "ui_chrome.js", "command_center.js", "product_surface.js"]) {
    let s = "";
    try { s = read(path.join(REPO, "hosts/desktop", f)); } catch { continue; }
    for (const m of s.matchAll(/setProperty\(\s*["']?(--[a-zA-Z0-9-]+)/g)) injected.add(m[1]);
  }
  const dangling = {};
  for (const m of allCss.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)(\s*,)?/g)) {
    if (!defined.has(m[1]) && !injected.has(m[1]) && !m[2]) dangling[m[1]] = (dangling[m[1]] || 0) + 1;
  }
  const danglingTotal = Object.values(dangling).reduce((a, b) => a + b, 0);
  const measured = {
    colorsDistinct: new Set(colors).size,
    colorsTotal: colors.length,
    offLadderType: offLadder.length,
    important,
    tokenMultiWriter: multi.length,
    danglingNoFallback: danglingTotal,
    inlineStyles: (read(INDEX).match(/\sstyle="/g) || []).length,
  };
  const over = Object.entries(measured).filter(([k]) => limits[k] != null && measured[k] > limits[k]);
  return { measured, limits, over, multi, dangling, cascade: list.join(" + ") };
}

function checkQaAnchors(t, q) {
  const allowed = {
    topbar: ["components.topbar.height"],
    sidebar: ["components.sidebar.width"],
    "chat frame": ["components.chat-frame.width", "spacing.inset", "spacing.tail"],
    "dm content column": ["components.chat-column.width"],
    "composer card": ["components.composer-card.height", "components.composer-card.width", "rounded.composer", "spacing.hairline"],
    "chat identity": ["components.chat-identity.height", "rounded.none"],
    "identity avatar": ["components.chat-identity-avatar.size"],
    "send button": ["components.btn-send.size", "rounded.full"],
    "user bubble": ["rounded.bubble", "components.bubble-user.maxWidth"],
    "assistant bubble": ["rounded.bubble", "components.bubble-assistant.maxWidth"],
    "search pill": ["components.search-pill.height"],
    "contact row": ["components.contact-row.height", "rounded.xl"],
    "contact avatar": ["components.contact-avatar.size"],
  };
  const probs = [];
  const anchors = ((q.uiAlignment || {}).anchors) || [];
  if (!anchors.length) return ["design.qa.yaml 没有 anchors"];
  for (const a of anchors) {
    const paths = allowed[a.name];
    if (!paths) { probs.push("锚点 " + a.name + " 没声明契约路径"); continue; }
    const allow = new Set(paths.map((p) => Math.round(pxNum(get(t, p)) * 100) / 100));
    const e = a.expected || {};
    const seen = [];
    for (const key of ["width", "height", "minHeight"]) if (e[key] != null) seen.push(pxNum(typeof e[key] === "object" ? e[key].value : e[key]));
    for (const [k, v] of Object.entries(e.css || {})) {
      const n = pxNum(v);
      if (Number.isFinite(n) && !/rgb|transparent/i.test(String(v))) seen.push(n);
      if (/rgb|transparent/i.test(String(v))) {
        const got = normColor(String(v));
        if (got !== NO_FILL && ![...COLOR_SET].some((c) => normColor(c) === got)) probs.push(a.name + " 的颜色 " + v + " 不在契约色板里");
      }
    }
    for (const n of seen) if (!allow.has(Math.round(n * 100) / 100)) probs.push(a.name + " 钉了 " + n + "，契约是 " + [...allow].join("/"));
  }
  if (!probs.length) probs.counts = { anchors: anchors.length };
  return probs;
}

function checkLedgerMatchesYaml(t, q) {
  const limits = (q.debt || {});
  const need = ["maxHardCodedColors", "maxInlineStyles", "maxOffLadderType", "maxImportant", "maxTokenMultiWriter", "maxDanglingNoFallback"];
  const probs = need.filter((k) => limits[k] == null).map((k) => "design.qa.yaml debt 缺 " + k);
  const body = read(DESIGN);
  // 必须锚到 bullet 行首：正文里「…列在下面的债务台账里。」也含这个词，抓到它就等于没抓数字
  const para = (body.match(/\n-\s*债务台账[\s\S]*?(?=\n- |\n\n|$)/) || [""])[0];
  const line = para.replace(/\n\s*/g, " ");
  for (const k of need) {
    if (limits[k] == null) continue;
    if (!line.includes(" " + limits[k] + "、") && !line.includes(" " + limits[k] + "。") && !line.includes(" " + limits[k] + ",") && !line.includes(" " + limits[k] + " ")) {
      probs.push("DESIGN.md 台账文字与 yaml 的 " + k + "=" + limits[k] + " 不同源（改一份必须改两份）");
    }
  }
  if (!probs.length) probs.counts = { keys: need.length };
  return probs;
}

function checkNoSelfLiterals(t) {
  const src = read(SELF);
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, "``");
  const banned = [...CN].filter((n) => /px/.test(JSON.stringify(t)) && String(n).length >= 2 && Math.abs(n) >= 20 && Math.abs(n) !== 100);
  const hits = [];
  for (const n of new Set(banned)) {
    if (new RegExp("(^|[^0-9.])" + String(n).replace(".", "\\.") + "([^0-9.]|$)").test(code)) hits.push(n);
  }
  return hits;
}

function loadEvidence(p) {
  try {
    return JSON.parse(read(p));
  } catch {
    return null;
  }
}
function checkLiveEvidence(t, j, name) {
  if (!j) return ["读不到真机证据 " + (name || "v16-live-geometry.json") + "（先跑 node scripts/v16_live_geometry_capture.mjs）"];
  const probs = [];
  let checks = 0;
  // 契约里组件子 token 写成 "{rounded.none}" 这种引用，比对前先解析回数值
  const ref = (v) => (typeof v === "string" && /^\{[\w.-]+\}$/.test(v.trim()) ? pxNum(get(t, v.trim().slice(1, -1))) : pxNum(v));
  const eq = (label, got, want, tol) => {
    checks++;
    const w = ref(want);
    if (got == null || !Number.isFinite(got)) probs.push(label + " 没量到");
    else if (!Number.isFinite(w)) probs.push(label + " 契约路径解析不到数值");
    else if (Math.abs(got - w) > (tol == null ? 0 : tol)) probs.push(label + " 真机 " + got + " ≠ 契约 " + w);
  };
  /* 取证口径本身也是契约（§8.187）：第一版契约附着在用户现役窗口，量到的是「指挥台没退干净 +
     输入框带草稿」的脏屏，于是 DC-07 越绿越自信地错。这里把「必须冷启动新进程、必须落在真 DM」
     钉成判据 —— 拿附着窗口的读数、或者欢迎态的读数当证据，一律红。 */
  if (!j.meta || j.meta.stateRestored !== true) probs.push("探针没有复原 body.className，证据不可信");
  if (!/cold-start/.test(String((j.meta || {}).via || ""))) probs.push("证据不是冷启动新进程量的（via=" + String((j.meta || {}).via || "无") + "）");
  if (!((j.meta || {}).msgCount >= 2)) probs.push("证据面里没有真对话行，量到的不是对话面");
  eq("顶栏高", j.topbarH, t.components.topbar.height);
  eq("侧栏宽", j.sidebarW, t.components.sidebar.width);
  eq("正文 frame", j.frameW, t.components["chat-frame"].width, 2);
  eq("内容列", j.contentColMaxW, t.components["chat-column"].width, 2);
  eq("frame 左内缩", j.frameInsetLeft, t.spacing.inset);
  eq("frame 右内缩", j.frameInsetRight, t.spacing.tail);
  eq("输入卡宽", j.composerCard && j.composerCard.w, t.components["composer-card"].width, 2);
  eq("输入卡高", j.composerCard && j.composerCard.h, t.components["composer-card"].height, 3);
  eq("输入卡圆角", j.composerRadius, t.rounded.composer);
  eq("输入卡描边宽", j.composerBorderW, t.spacing.hairline, 0.1);
  eq("聊天头身份高", j.pillH, t.components["chat-identity"].height);
  eq("聊天头不是 pill", j.pillRadius, t.components["chat-identity"].rounded);
  eq("身份头像", j.identityAvatar && j.identityAvatar.w, t.components["chat-identity-avatar"].size, 1);
  eq("发送键", j.sendSize && j.sendSize.w, t.components["btn-send"].size, 1);
  eq("用户泡圆角", j.userBubble && j.userBubble.radius, t.rounded.bubble);
  eq("用户泡上限", j.userBubble && j.userBubble.maxW, t.components["bubble-user"].maxWidth, 2);
  eq("助手泡圆角", j.assistantBody && j.assistantBody.radius, t.rounded.bubble);
  eq("联系人行高", j.sessRowH, t.components["contact-row"].height, 1);
  eq("联系人头像", j.sessAvatarSize, t.components["contact-avatar"].size, 1);
  eq("搜索条高", j.searchRowH, t.components["search-pill"].height, 1);
  const rgb = (s) => String(s || "").toLowerCase().replace(/\s+/g, "");
  const toRgb = (hex) => {
    const h = hex.replace("#", "");
    const v = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
    return "rgb(" + [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)).join(",") + ")";
  };
  const color = (label, got, want) => {
    checks++;
    const g = rgb(got);
    const w = rgb(want);
    if (!g) probs.push(label + " 没读到底色");
    else if (g !== w && g !== toRgb(w)) probs.push(label + " 真机 " + g + " ≠ 契约 " + w);
  };
  color("用户泡底色", (j.userBubble || {}).bg, t.colors["bubble-user"]);
  color("助手泡底色", (j.assistantBody || {}).bg, t.colors["bubble-assistant"]);
  color("页面底色", j.bodyBg, t.colors.canvas);
  color("输入卡底色", j.composerBg, t.colors.raised);
  if (!probs.length) probs.counts = { at: j.meta.capturedAt.slice(0, 10), viewport: j.meta.viewport.w + "x" + j.meta.viewport.h, msgCount: j.meta.msgCount, checks };
  return probs;
}

/* ---------- 主流程 ---------- */
const P = {};
P["DC-01"] = checkStructure();
P["DC-02"] = checkSkeletonTokenSource(T);
P["DC-03"] = (() => {
  const limits = (Q.debt) || {};
  const r = checkDebt(T, limits);
  P._debt = r;
  return r.over.map(([k]) => k + " 实测 " + r.measured[k] + " > 阈值 " + r.limits[k]);
})();
P["DC-04"] = checkQaAnchors(T, Q);
P["DC-05"] = checkLedgerMatchesYaml(T, Q);
P["DC-06"] = checkNoSelfLiterals(T);
P["DC-07"] = checkLiveEvidence(T, loadEvidence(EVIDENCE), path.basename(EVIDENCE));

const verdicts = {
  "DC-01": "DESIGN.md 分组齐全 + {token} 引用闭环",
  "DC-02": "骨架几何走 var(--surface-*) 单一源，不散抄字面量",
  "DC-03": "债务六项按 design.qa.yaml 阈值棘轮（只降不升）",
  "DC-04": "design.qa.yaml 锚点数值 ⊆ DESIGN.md（禁止第二套常量）",
  "DC-05": "DESIGN.md 台账文字 == design.qa.yaml debt 阈值",
  "DC-06": "本尺子源码里零契约 px 字面量（自证只读契约）",
  "DC-07": "真机冷启动读数 == 契约（证据在盘上、状态已复原、进程是新起的）",
};
// 编号必须写成 ok("[DC-01] …") 的双引号字面量：孤门尺 AC-02 从源码字面量提取门自报的编号，
// 拼接出来的 "[DC-" + id 它读不到 → 矩阵锚了点上门里「没有」的号，当场红（§8.181 同一个坑）。
let probs = P["DC-01"];
if (!probs.length) ok("[DC-01] " + verdicts["DC-01"] + " " + JSON.stringify(probs.counts || {})); else bad("[DC-01] " + verdicts["DC-01"], probs.join("；"));
probs = P["DC-02"];
if (!probs.length) ok("[DC-02] " + verdicts["DC-02"] + " " + JSON.stringify(probs.counts || {})); else bad("[DC-02] " + verdicts["DC-02"], probs.join("；"));
probs = P["DC-03"];
if (!probs.length) ok("[DC-03] " + verdicts["DC-03"] + " " + JSON.stringify(P._debt.measured)); else bad("[DC-03] " + verdicts["DC-03"], probs.join("；"));
probs = P["DC-04"];
if (!probs.length) ok("[DC-04] " + verdicts["DC-04"] + " " + JSON.stringify(probs.counts || {})); else bad("[DC-04] " + verdicts["DC-04"], probs.join("；"));
probs = P["DC-05"];
if (!probs.length) ok("[DC-05] " + verdicts["DC-05"] + " " + JSON.stringify(probs.counts || {})); else bad("[DC-05] " + verdicts["DC-05"], probs.join("；"));
probs = P["DC-06"];
if (!probs.length) ok("[DC-06] " + verdicts["DC-06"] + "（扫到契约数值 " + CN.size + " 个，代码段命中 0）"); else bad("[DC-06] " + verdicts["DC-06"], "源码里出现了契约字面量 " + probs.join(" "));
probs = P["DC-07"];
if (!probs.length) ok("[DC-07] " + verdicts["DC-07"] + " " + JSON.stringify(probs.counts || {})); else bad("[DC-07] " + verdicts["DC-07"], probs.join("；"));
const d = P._debt || {};
console.log("  · 级联 = " + (d.cascade || "?") + "；债务实测 = " + JSON.stringify(d.measured || {}));
if (d.multi && d.multi.length) console.log("  · 同名 token 多写者：" + d.multi.map(([k, c]) => k + "×" + c).slice(0, 8).join(" "));
if (d.dangling && Object.keys(d.dangling).length) console.log("  · 无兜底悬空 var：" + Object.entries(d.dangling).map(([k, c]) => k + "×" + c).sort((a, b) => b[1] - a[1]).slice(0, 8).join(" "));

/* ---------- DC-08 反向对照：每一臂必须自己报到「抓到了什么」 ---------- */
/* 只报「七臂全绿」等于让读者信一句汇总。这里把每臂抓到的**第一条问题原文**留下，
   传 --show-mutants 就逐臂打印，绿与红都能对上号（§8.185 的自证口径）。 */
const SHOW_MUT = process.argv.includes("--show-mutants");
const mut = [];
const arms = [];
const arm = (label, problems, why) => {
  const caught = problems.length > 0;
  arms.push({ label, caught, first: caught ? String(problems[0]).slice(0, 120) : "无（判据没反应）" });
  if (!caught) mut.push(why);
};
try {
  // 1) 契约自己改口径（frame 宽 +39），DC-07 必须红
  const forged = frontmatter(read(DESIGN)).replace(
    new RegExp("(chat-frame:\\n\\s+width: )" + pxNum(T.components["chat-frame"].width) + "px"),
    "$1" + (pxNum(T.components["chat-frame"].width) + 39) + "px"
  );
  const mf = yaml.load(forged);
  arm("契约 frame 宽 +" + 39 + " → DC-07", checkLiveEvidence(mf, loadEvidence(EVIDENCE), path.basename(EVIDENCE)), "改契约 frame 宽，DC-07 仍绿");
  // 2) 删掉一个被组件引用的 token，DC-01 必须红
  const noTok = read(DESIGN).replace(/^  hairline:.*$/m, "");
  arm("删 colors.hairline → DC-01", checkStructure(noTok), "删掉 colors.hairline，DC-01 仍绿");
  // 3) 阈值偷偷收紧一档，DC-03 必须红
  const stricter = { ...(Q.debt || {}) };
  for (const k of Object.keys(P._debt.measured)) stricter[k] = Math.max(0, P._debt.measured[k] - 1);
  const stricterRes = checkDebt(T, stricter);
  arm("阈值压到实测以下 → DC-03", stricterRes.over.map(([k]) => k + " 实测 " + stricterRes.measured[k] + " > 阈值 " + stricterRes.limits[k]), "把阈值压到实测以下，DC-03 仍绿");
  // 4) 锚点偷偷写第二个数，DC-04 必须红
  const q2 = JSON.parse(JSON.stringify(Q));
  q2.uiAlignment.anchors[0].expected.height.value = pxNum(T.components.topbar.height) + 7;
  arm("topbar 锚点 +" + 7 + " → DC-04", checkQaAnchors(T, q2), "把 topbar 锚点改成 " + (pxNum(T.components.topbar.height) + 7) + "，DC-04 仍绿");
  // 5) 证据文件不存在 → DC-07 必须红（尺子不能因为缺证据就放行）
  arm("证据文件缺失 → DC-07", checkLiveEvidence(T, null, "does-not-exist.json"), "证据文件缺失，DC-07 仍绿");
  // 6) 偷偷只改 yaml 阈值（不动 DESIGN.md 台账）→ DC-05 必须红。
  //    这一臂是本轮踩过的坑补上的：DC-05 一开始把正文里「…列在下面的债务台账里。」当成台账，
  //    段落抽错却仍然「解析到了空串」，六个数字全不匹配才暴露 —— 但那时它红的原因不是判据灵敏，
  //    而是抽取坏了。这一臂保证「两份数字被拆开改」这件事本身一定抓得住。
  const q3 = JSON.parse(JSON.stringify(Q));
  q3.debt.maxImportant = (q3.debt.maxImportant || 0) + 41;
  arm("只抬 yaml 的 maxImportant → DC-05", checkLedgerMatchesYaml(T, q3), "只把 yaml 的 maxImportant 抬一档，DC-05 仍绿");
  // 7) 证据换成「附着在用户现役窗口量的」（本轮真实踩过的污染）→ DC-07 必须红。
  //    这一臂守的不是数值，是**取证口径**：脏屏读数一旦被允许进契约，越绿越自信地错。
  const dirty = JSON.parse(read(EVIDENCE));
  dirty.meta.via = "CDP attach 到现役窗口（污染取证）";
  arm("证据口径改成附着现役窗口 → DC-07", checkLiveEvidence(T, dirty, "dc07-dirty.json"), "把证据口径改成附着现役窗口，DC-07 仍绿");
} catch (e) {
  mut.push("突变体本身抛错：" + e.message);
}
if (SHOW_MUT) {
  for (const a of arms) console.log("  · 突变 [" + (a.caught ? "抓到" : "漏抓") + "] " + a.label + " → " + a.first);
}
if (!mut.length) ok("[DC-08] 反向对照：契约改值 / 删 token / 收阈值 / 锚点造假 / 证据缺失 / 台账拆开改 / 取证口径造假 七种破坏各打断对应判据");
else bad("[DC-08] 反向对照红", mut.join("；"));

console.log("PASS=" + pass + " FAIL=" + fail + " SKIP=0");
process.exit(fail ? 1 : 0);
