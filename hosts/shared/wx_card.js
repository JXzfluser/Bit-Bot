"use strict";

/* 公众号贴图渲染器（模板 + 文本 → 位图）。
 *
 * 为什么需要它：贴图不是「文生图」。模型写文案很在行，但一张 1080×1440 的
 * 卡片上，标题几号字、留白多少、序号放在哪 —— 这些是排版，不是生成。让模型
 * 每次现编一套版式，出来的一定一天一个样；而公众号每天发的东西必须是同一个
 * 视觉体系。所以这里做确定性渲染：同一份 spec 永远出同一张图，模型只负责填字。
 *
 * 版式只有一条规矩：**内容靠边、留白有形**。上一版把内容块垂直居中，标题短一点
 * 就变成「上下各空五百像素、中间一小坨」，看着像模板没加载完。现在每一版都把
 * 信息压在一条基线上（底部或顶部），空出来的地方用一个巨大的浅色序号撑住构图。
 *
 * 输出是**完整 HTML 字符串**，由 Electron 主进程离屏渲染成 PNG
 * （见 hosts/desktop/main.js 的 bitbot:card:render）。不在 Node 里画 canvas，
 * 是为了让中文字体、换行、字距都走浏览器排版，和界面上看到的完全一致。
 */

const THEMES = {
  paper: {
    bg: "#f6f5f1", ink: "#1b1b1b", sub: "rgba(27,27,27,.60)",
    rule: "rgba(27,27,27,.14)", accent: "#1b1b1b",
  },
  ink: {
    bg: "#181818", ink: "#f7f6f2", sub: "rgba(247,246,242,.64)",
    rule: "rgba(247,246,242,.18)", accent: "#f7f6f2",
  },
};

const SIZES = {
  cover: { w: 1080, h: 1440 },
  point: { w: 1080, h: 1440 },
  end: { w: 1080, h: 1080 },
  map: { w: 1080, h: 1760 },
  arch: { w: 1080, h: 1760 },
};

/* 结构图用一套固定色，不让模型选色。同一类模块永远同一种颜色，
 * 读者第二次看到还认得：目标是绿，流程按蓝/黄/橙往下走，记忆是紫，工具是暖杏。 */
const ARCH = {
  bg: "#f6f4ef",
  ink: "#1c1c1c",
  sub: "#5e5a54",
  line: "#d9d3c8",
  accent: "#d4654a",
  goal: { bg: "#e7f4df", border: "#b7d7a4", ink: "#246332" },
  tones: [
    { bg: "#d9ecfb", border: "#8ec0ea", ink: "#1a4f86" },
    { bg: "#fff3cc", border: "#e4c56a", ink: "#7a5a00" },
    { bg: "#ffe6cf", border: "#efb27a", ink: "#8a4b12" },
    { bg: "#f8dce6", border: "#e7a3b8", ink: "#8a3050" },
    { bg: "#d9f0e4", border: "#8dccaa", ink: "#1d6b3c" },
    { bg: "#e7e0f6", border: "#b7a6e0", ink: "#4c3d82" },
  ],
  memory: { bg: "#f4effb", border: "#cbb8ea", ink: "#5b4584" },
  tool: { bg: "#fff4e6", border: "#f0c48a", ink: "#8a5416" },
  paper: "#fffcf8",
  sum: { bg: "#fff6dc", border: "#f0e0a8", ink: "#6a5420" },
};

const PAD = 88;
const CONTENT = 1080 - PAD * 2;

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* 标题字号按「一行能放几个字」算，不按字符总数除。
 * 12 字以内一行、26 字以内两行、再多三行；每行铺满内容宽度。 */
function titleSize(text, maxLines) {
  const n = [...String(text || "")].length;
  if (!n) return 96;
  const lines = Math.max(1, Math.min(maxLines || 2, Math.ceil(n / 12)));
  const perLine = Math.ceil(n / lines);
  return Math.max(58, Math.min(116, Math.floor(CONTENT / perLine)));
}

function baseCss(theme, w, h) {
  const t = THEMES[theme] || THEMES.paper;
  return `
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{width:${w}px;height:${h}px;overflow:hidden}
  body{
    position:relative;
    background:${t.bg};color:${t.ink};
    font-family:"PingFang SC","Hiragino Sans GB","Source Han Sans SC","Noto Sans CJK SC",sans-serif;
    -webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;
  }
  .pad{position:absolute;inset:0;padding:${PAD}px;display:flex;flex-direction:column}
  .sub{color:${t.sub}}
  .rule{height:1px;background:${t.rule}}
  .ghost{
    position:absolute;font-weight:800;line-height:.78;letter-spacing:-.05em;
    opacity:.06;pointer-events:none;user-select:none;
  }
  `;
}

function coverHtml(spec, theme) {
  const { w, h } = SIZES.cover;
  const t = THEMES[theme] || THEMES.paper;
  const size = titleSize(spec.title, 3);
  const bullets = (spec.bullets || []).slice(0, 3).map((b) =>
    `<li><span class="dot"></span><span>${esc(b)}</span></li>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss(theme, w, h)}
  .ghost{top:${PAD + 300}px;right:${PAD + 10}px;font-size:440px;line-height:.74;color:${t.ink};opacity:.06}
  .top{display:flex;justify-content:space-between;align-items:center;font-size:25px;letter-spacing:.06em}
  .tag{border:1px solid ${t.rule};border-radius:999px;padding:9px 20px;font-size:23px;letter-spacing:.1em}
  .lead{margin-top:36px;font-size:30px;line-height:1.7;max-width:20em}
  .spacer{flex:1}
  h1{font-size:${size}px;line-height:1.12;letter-spacing:-.018em;font-weight:800}
  .points{margin-top:40px}
  ul{display:flex;flex-direction:column;gap:18px;list-style:none}
  li{display:flex;gap:16px;align-items:flex-start;font-size:30px;line-height:1.5}
  .dot{flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:${t.accent};margin-top:14px}
  .foot{margin-top:40px;padding-top:28px;border-top:1px solid ${t.rule};display:flex;justify-content:space-between;align-items:baseline;font-size:24px;letter-spacing:.04em}
  </style></head><body>
  <div class="ghost">${esc(spec.page || "01")}</div>
  <div class="pad">
    <div class="top"><span class="tag">${esc(spec.kicker || "公众号")}</span><span class="sub">${esc(spec.page ? spec.page + " / " + (spec.total || "04") : "01 / 04")}</span></div>
    ${spec.lead ? `<div class="lead sub">${esc(spec.lead)}</div>` : ""}
    <div class="spacer"></div>
    <h1>${esc(spec.title)}</h1>
    ${bullets ? `<div class="points"><ul>${bullets}</ul></div>` : ""}
    <div class="foot"><span class="sub">${esc(spec.account || "")}</span><span class="sub">${esc(spec.date || "")}</span></div>
  </div>
  </body></html>`;
}

function pointHtml(spec, theme, index, total) {
  const { w, h } = SIZES.point;
  const t = THEMES[theme] || THEMES.paper;
  const head = String(spec.head || "");
  const size = titleSize(head, 3);
  const body = String(spec.body || "");
  const bodySize = body.length > 120 ? 36 : body.length > 60 ? 40 : 44;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss(theme, w, h)}
  .ghost{top:${PAD - 40}px;left:${PAD - 24}px;font-size:250px;color:${t.ink};opacity:.07}
  .top{display:flex;justify-content:flex-end;font-size:24px;letter-spacing:.12em}
  .head-wrap{flex:1;display:flex;flex-direction:column;justify-content:center;padding-bottom:20px}
  h2{font-size:${size}px;line-height:1.24;font-weight:800;letter-spacing:-.01em}
  .body{margin-top:44px;font-size:${bodySize}px;line-height:1.72;white-space:pre-wrap;max-width:22em}
  .bar{display:flex;gap:10px;margin-bottom:34px}
  .bar i{display:block;width:46px;height:4px;border-radius:2px;background:${t.rule}}
  .bar i.on{background:${t.accent}}
  .foot{padding-top:26px;border-top:1px solid ${t.rule};display:flex;justify-content:space-between;align-items:baseline;font-size:24px;letter-spacing:.04em}
  </style></head><body>
  <div class="ghost">${String(index).padStart(2, "0")}</div>
  <div class="pad">
    <div class="top sub">${String(index).padStart(2, "0")} / ${String(total).padStart(2, "0")}</div>
    <div class="head-wrap">
      <h2>${esc(head)}</h2>
      ${body ? `<div class="body sub">${esc(body)}</div>` : ""}
    </div>
    <div class="bar">${Array.from({ length: Math.min(Math.max(total, 1), 6) }, (_, i) =>
      `<i class="${i === index - 1 ? "on" : ""}"></i>`).join("")}</div>
    <div class="foot"><span class="sub">${esc(spec.account || "")}</span><span class="sub">${esc(spec.kicker || "公众号")}</span></div>
  </div>
  </body></html>`;
}

function endHtml(spec, theme) {
  const { w, h } = SIZES.end;
  const t = THEMES[theme] || THEMES.paper;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss(theme, w, h)}
  .pad{justify-content:center}
  .kicker{font-size:23px;letter-spacing:.22em}
  h2{margin-top:32px;font-size:${titleSize(spec.title || "今天就到这里", 2)}px;line-height:1.2;font-weight:800;letter-spacing:-.015em}
  .body{margin-top:34px;font-size:32px;line-height:1.7;max-width:20em}
  .rule{margin:56px 0 30px}
  .meta{display:flex;justify-content:space-between;align-items:baseline;font-size:24px;letter-spacing:.05em}
  </style></head><body>
  <div class="pad">
    <div class="kicker sub">${esc(spec.kicker || "END")}</div>
    <h2>${esc(spec.title || "今天就到这里")}</h2>
    ${spec.body ? `<div class="body sub">${esc(spec.body)}</div>` : ""}
    <div class="rule"></div>
    <div class="meta sub"><span>${esc(spec.account || "")}</span><span>${esc(spec.date || "")}</span></div>
  </div>
  </body></html>`;
}

function splitRows(text, max) {
  return String(text || "").split(/\r?\n+/).map((x) => x.trim()).filter(Boolean).slice(0, max);
}

/* spec 是 JSON，人自然会写成数组：`"lines": ["找题|…","定题|…"]`。
   以前只认换行分隔的字符串，数组会被 String() 成 `a,b,c` → 六步塌成**一个**节点、
   一个巨大的色块（第 42 轮真机截图就是这个）。作者不该为库的实现细节改自己的写法。 */
function asLines(v) {
  if (Array.isArray(v)) return v.map((x) => String(x == null ? "" : x).trim()).filter(Boolean).join("\n");
  return String(v == null ? "" : v);
}

function parsePairs(text, max) {
  return splitRows(text, max).map((line) => {
    const i = line.indexOf("|");
    if (i < 0) return { name: line, desc: "" };
    return { name: line.slice(0, i).trim(), desc: line.slice(i + 1).trim() };
  }).filter((n) => n.name);
}

function titleWithAccent(title, accent) {
  const t = String(title || "");
  const a = String(accent || "").trim();
  if (!a || !t.includes(a)) return esc(t);
  const i = t.indexOf(a);
  return esc(t.slice(0, i)) + `<span class="accent">${esc(a)}</span>` + esc(t.slice(i + a.length));
}

/* 结构图：一张图讲清一个系统。
 *
 * 封面/要点/收尾是文字卡，留白大，讲不清谁先谁后、谁托着谁。
 * 读者要的是参考图那种密度：目标在上，主流程编号往下走，
 * 左侧记忆、右侧工具挂在旁边，中间可以有一个循环，底下两种出口，
 * 最后一句总结。模型只填字，颜色和箭头固定。
 *
 * lines  主流程，每行「名称|一句话」，最多 6 行
 * loop   核心循环，每行「名称|一句话」，最多 3 行；空则不画
 * head   左支撑，第一行是名字，其余是条目
 * body   右支撑，同样格式
 * goal   「名字|一句话」
 * example 目标下面的具体例子
 * outputs 两种出口，两行「名称|一句话」
 * summary 底部一句
 * accent  标题里要染成强调色的那几个字 */
function archHtml(spec) {
  const { w, h } = SIZES.arch;
  const A = ARCH;
  const nodes = parsePairs(asLines(spec.lines), 6);
  if (!nodes.length) nodes.push({ name: "起点", desc: "" });
  const loop = parsePairs(asLines(spec.loop), 3);
  const goal = parsePairs(asLines(spec.goal), 1)[0] || { name: "用户目标", desc: "" };
  const outs = parsePairs(asLines(spec.outputs), 2);
  const lead = String(spec.lead || "").trim();
  const example = String(spec.example || "").trim();
  const summary = String(spec.summary || "").trim();

  const rail = (text, tone) => {
    const rows = splitRows(text, 5);
    if (!rows.length) return "";
    const title = rows[0].split("|")[0].trim();
    const items = rows.slice(1).map((row) => {
      const i = row.indexOf("|");
      const name = i < 0 ? row : row.slice(0, i).trim();
      const desc = i < 0 ? "" : row.slice(i + 1).trim();
      const size = [...name].length > 8 ? 16 : 18;
      return `<div class="ritem"><b style="font-size:${size}px">${esc(name)}</b>${desc ? `<span>${esc(desc)}</span>` : ""}</div>`;
    }).join("");
    return `<aside class="rail" style="background:${tone.bg};border-color:${tone.border};color:${tone.ink}">
      <div class="rname">${esc(title)}</div>${items}</aside>`;
  };

  const arrow = `<div class="arw"><i></i></div>`;
  const nodeBox = (node, i) => {
    const tone = A.tones[i % A.tones.length];
    return `<div class="node" style="background:${tone.bg};border-color:${tone.border};color:${tone.ink}">
      <div class="num">${i + 1}</div>
      <div class="nt"><div class="nn">${esc(node.name)}</div>${node.desc ? `<div class="nd">${esc(node.desc)}</div>` : ""}</div>
    </div>`;
  };
  /* 循环插在主流程中间，不挂在最后一步下面。
     loop_at 是「插在第几步之后」；不填时，最后两步留在循环下面，
     这样收尾（排版、复盘）不会跑到审校前面。 */
  const at = Number(spec.loop_at);
  const cut = loop.length
    ? (Number.isFinite(at) && at >= 1 ? Math.min(nodes.length, Math.floor(at)) : Math.max(1, nodes.length - 2))
    : nodes.length;
  const before = nodes.slice(0, cut);
  const after = nodes.slice(cut);
  const joinNodes = (list, startIndex) => list.map((node, i) => {
    const box = nodeBox(node, startIndex + i);
    const more = i < list.length - 1 || (startIndex + i + 1 < nodes.length && (loop.length || after.length));
    return box + (more && !(startIndex + i === cut - 1 && loop.length) ? arrow : "");
  }).join("");
  let flow = joinNodes(before, 0);
  if (loop.length) {
    const chips = loop.map((s) => {
      const desc = String(s.desc || "");
      const comma = desc.indexOf("，");
      const descHtml = comma > 0 && comma < desc.length - 1
        ? esc(desc.slice(0, comma + 1)) + "<br>" + esc(desc.slice(comma + 1))
        : esc(desc);
      return `<div class="chip"><b>${esc(s.name)}</b>${desc ? `<span>${descHtml}</span>` : ""}</div>`;
    }).join("");
    flow += arrow + `<div class="loop"><div class="loop-tag">核心循环 · 不过就回到上一步</div><div class="loop-steps">${chips}</div></div>`;
    if (after.length) flow += arrow + joinNodes(after, cut);
  }

  /* 「或」只适合二选一的出口。两个同时成立的东西（缓存只留展示态 + 写路径不走缓存）
     中间写「或」就是在图里说错话——出口的连接词由 spec 决定，默认仍是「或」。 */
  const outJoin = esc(String(spec.out_join || "或").trim() || "或");
  const outHtml = outs.length
    ? `<div class="outs">${outs.map((o) =>
        `<div class="out"><b>${esc(o.name)}</b>${o.desc ? `<span>${esc(o.desc)}</span>` : ""}</div>`).join(`<div class="or">${outJoin}</div>`)}</div>`
    : "";

  return `<!doctype html><html><head><meta charset="utf-8"><style>
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{width:${w}px;height:${h}px;overflow:hidden}
  body{
    background:${A.bg};color:${A.ink};
    font-family:"PingFang SC","Hiragino Sans GB","Source Han Sans SC","Noto Sans CJK SC",sans-serif;
    -webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;
  }
  .sheet{height:100%;padding:48px 44px 36px;display:flex;flex-direction:column}
  .top{display:flex;justify-content:space-between;align-items:center;font-size:20px;letter-spacing:.08em;color:${A.sub}}
  .tag{border:1px solid ${A.line};border-radius:999px;padding:6px 16px;color:${A.ink}}
  h1{margin-top:22px;font-size:64px;line-height:1.12;font-weight:800;letter-spacing:-.02em}
  .accent{color:${A.accent}}
  .rule{margin-top:16px;width:72px;height:4px;border-radius:2px;background:${A.accent}}
  .lead{margin-top:14px;font-size:28px;line-height:1.45;color:${A.sub}}
  .goal{margin-top:26px;background:${A.goal.bg};border:1.5px solid ${A.goal.border};color:${A.goal.ink};border-radius:18px;padding:18px 26px}
  .goal b{display:block;font-size:26px;font-weight:800}
  .goal .gd{margin-top:4px;font-size:22px;line-height:1.4}
  .goal .ex{margin-top:8px;font-size:20px;line-height:1.45;opacity:.85}
  .board{flex:1;display:flex;gap:16px;margin-top:22px;min-height:0}
  .rail{flex:0 0 220px;border:1.5px solid;border-radius:18px;padding:16px 12px;display:flex;flex-direction:column;justify-content:space-between;min-height:0}
  .rname{font-size:22px;font-weight:800;flex:0 0 auto}
  .ritem{flex:0 0 auto;background:rgba(255,255,255,.82);border-radius:12px;padding:12px 12px}
  .ritem b{display:block;font-size:18px;font-weight:700;line-height:1.35}
  .ritem span{display:block;margin-top:2px;font-size:16px;line-height:1.35;opacity:.8}
  .spine{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
  .node{flex:1;border:1.5px solid;border-radius:16px;padding:10px 16px;display:flex;gap:14px;align-items:center;min-height:0}
  .num{flex:0 0 36px;height:36px;border-radius:50%;background:rgba(255,255,255,.85);display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:800}
  .nn{font-size:26px;font-weight:800;line-height:1.2}
  .nd{margin-top:2px;font-size:18px;line-height:1.35;opacity:.82}
  .arw{height:22px;display:flex;justify-content:center;flex:0 0 22px}
  .arw i{width:2px;height:100%;background:#8d877c;position:relative}
  .arw i:after{content:"";position:absolute;left:50%;bottom:-1px;transform:translateX(-50%);border:7px solid transparent;border-top:9px solid #6f6a62;border-bottom:0}
  .node{overflow:hidden}
  .loop{flex:1.05;border:1.5px dashed #b7b1a6;border-radius:18px;padding:12px 14px 14px;background:rgba(255,255,255,.7);display:flex;flex-direction:column;gap:8px;min-height:0;overflow:hidden}
  .loop-tag{font-size:14px;letter-spacing:.12em;color:${A.sub};flex:0 0 auto}
  .loop-steps{flex:1;display:flex;flex-direction:row;gap:8px;min-height:0}
  .chip{flex:1;background:${A.paper};border:1px solid ${A.line};border-radius:12px;padding:8px 10px;display:flex;flex-direction:column;justify-content:center;overflow:hidden}
  .chip b{display:block;font-size:20px;font-weight:800;line-height:1.25}
  .chip span{display:block;margin-top:4px;font-size:15px;line-height:1.35;opacity:.8}
  .outs{margin-top:18px;display:flex;align-items:stretch;gap:12px}
  .out{flex:1;background:${A.paper};border:1.5px solid ${A.line};border-radius:16px;padding:14px 16px}
  .out b{display:block;font-size:22px;font-weight:800}
  .out span{display:block;margin-top:4px;font-size:17px;line-height:1.4;color:${A.sub}}
  .or{flex:0 0 auto;align-self:center;font-size:18px;color:${A.sub}}
  .sum{margin-top:16px;background:${A.sum.bg};border:1.5px solid ${A.sum.border};color:${A.sum.ink};border-radius:16px;padding:14px 18px;font-size:20px;line-height:1.45}
  .sum b{font-weight:800;margin-right:8px}
  .foot{margin-top:14px;display:flex;justify-content:space-between;font-size:18px;color:${A.sub};letter-spacing:.04em}
  </style></head><body>
  <div class="sheet">
    <div class="top"><span class="tag">${esc(spec.kicker || "结构图")}</span><span>${esc(spec.page || "")}</span></div>
    <h1>${titleWithAccent(spec.title || "系统结构", spec.accent)}</h1>
    <div class="rule"></div>
    ${lead ? `<div class="lead">${esc(lead)}</div>` : ""}
    <div class="goal"><b>${esc(goal.name)}</b>${goal.desc ? `<div class="gd">${esc(goal.desc)}</div>` : ""}${example ? `<div class="ex">${esc(example)}</div>` : ""}</div>
    <div class="board">${rail(spec.head, A.memory)}<div class="spine">${flow}</div>${rail(spec.body, A.tool)}</div>
    ${outHtml}
    ${summary ? `<div class="sum"><b>总结</b>${esc(summary)}</div>` : ""}
    <div class="foot"><span>${esc(spec.account || "")}</span><span>${esc(spec.date || "")}</span></div>
  </div>
  </body></html>`;
}

/* spec:
 * { kind: "cover"|"point"|"end"|"arch"|"map", theme: "paper"|"ink",
 *   title/lead/bullets/kicker/date/account/page/total, 或 point 的 head/body,
 *   或 arch 的 lines/loop/head/body/goal/example/outputs/summary/accent, index, total }
 * map 与 arch 是同一张结构图。返回 { html, width, height } */
function renderCard(spec) {
  const s = spec && typeof spec === "object" ? spec : {};
  const kind = s.kind === "point" ? "point"
    : s.kind === "end" ? "end"
    : (s.kind === "map" || s.kind === "arch") ? "arch"
    : "cover";
  const theme = s.theme === "ink" ? "ink" : "paper";
  const size = SIZES[kind];
  const html = kind === "point"
    ? pointHtml(s, theme, Number(s.index) || 1, Number(s.total) || 1)
    : kind === "end" ? endHtml(s, theme)
    : kind === "arch" ? archHtml(s)
    : coverHtml(s, theme);
  return { html, width: size.w, height: size.h, kind, theme };
}

module.exports = { renderCard, SIZES, THEMES };
