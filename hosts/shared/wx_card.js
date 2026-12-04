"use strict";

/* 公众号贴图渲染器（模板 + 文本 → 位图）。
 *
 * 为什么需要它：贴图不是「文生图」。模型写文案很在行，但一张 1080×1440 的
 * 卡片上，标题几号字、留白多少、序号放在哪 —— 这些是排版，不是生成。让模型
 * 每次现编一套版式，出来的一定一天一个样；而公众号每天发的东西必须是同一个
 * 视觉体系。所以这里做确定性渲染：同一份 spec 永远出同一张图，模型只负责填字。
 *
 * 输出是**完整 HTML 字符串**，由 Electron 主进程离屏渲染成 PNG
 * （见 hosts/desktop/main.js 的 bitbot:card:render）。不在 Node 里画 canvas，
 * 是为了让中文字体、换行、字距都走浏览器排版，和界面上看到的完全一致。
 */

const THEMES = {
  paper: {
    bg: "#f7f6f3", ink: "#1c1c1c", sub: "rgba(28,28,28,.62)",
    rule: "rgba(28,28,28,.12)", accent: "#1c1c1c",
  },
  ink: {
    bg: "#1c1c1c", ink: "#faf9f6", sub: "rgba(250,249,246,.66)",
    rule: "rgba(250,249,246,.18)", accent: "#faf9f6",
  },
};

const SIZES = {
  cover: { w: 1080, h: 1440 },
  point: { w: 1080, h: 1440 },
  end: { w: 1080, h: 1080 },
};

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* 中文按字断行不难看，但长英文/数字会撑破卡片：这里只在过长时降字号。 */
function fitSize(text, base, min, perChar) {
  const n = [...String(text || "")].length;
  if (!n) return base;
  return Math.max(min, Math.min(base, Math.floor(base * perChar / n)));
}

function baseCss(theme, w, h) {
  const t = THEMES[theme] || THEMES.paper;
  return `
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{width:${w}px;height:${h}px;overflow:hidden}
  body{
    background:${t.bg};color:${t.ink};
    font-family:"PingFang SC","Hiragino Sans GB","Source Han Sans SC","Noto Sans CJK SC",sans-serif;
    -webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;
    display:flex;flex-direction:column;
  }
  .pad{padding:96px 88px}
  .mid{flex:1;display:flex;flex-direction:column;justify-content:center;min-height:0}
  .rule{height:1px;background:${t.rule}}
  .sub{color:${t.sub}}
  code{font-family:"SF Mono",Menlo,monospace}
  `;
}

function coverHtml(spec, theme) {
  const { w, h } = SIZES.cover;
  const title = esc(spec.title);
  const tSize = fitSize(spec.title, 108, 64, 14);
  const bullets = (spec.bullets || []).slice(0, 3).map((b) =>
    `<li><span class="dot"></span><span>${esc(b)}</span></li>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss(theme, w, h)}
  .top{display:flex;align-items:center;gap:14px;font-size:26px;letter-spacing:.04em}
  .tag{border:1px solid ${(THEMES[theme] || THEMES.paper).rule};border-radius:999px;padding:8px 18px;font-size:24px}
  h1{margin-top:56px;font-size:${tSize}px;line-height:1.16;letter-spacing:-.01em;font-weight:700;max-width:15em}
  .lead{margin-top:36px;font-size:34px;line-height:1.62;max-width:24em}
  .points{margin-top:52px;padding-top:34px;border-top:1px solid ${(THEMES[theme] || THEMES.paper).rule}}
  ul{display:flex;flex-direction:column;gap:24px;list-style:none}
  li{display:flex;gap:18px;align-items:flex-start;font-size:31px;line-height:1.5}
  .dot{flex:0 0 auto;width:10px;height:10px;border-radius:50%;background:${(THEMES[theme] || THEMES.paper).accent};margin-top:16px}
  .foot{display:flex;justify-content:space-between;align-items:flex-end;margin-top:44px;font-size:24px}
  </style></head><body>
  <div class="pad" style="flex:1;display:flex;flex-direction:column">
    <div class="top"><span class="tag">${esc(spec.kicker || "公众号")}</span><span class="sub">${esc(spec.date || "")}</span></div>
    <div class="mid">
      <h1>${title}</h1>
      ${spec.lead ? `<div class="lead sub">${esc(spec.lead)}</div>` : ""}
      ${bullets ? `<div class="points"><ul>${bullets}</ul></div>` : ""}
    </div>
    <div class="foot"><span class="sub">${esc(spec.account || "")}</span><span class="sub">${esc(spec.page || "01")}</span></div>
  </div>
  </body></html>`;
}

function pointHtml(spec, theme, index, total) {
  const { w, h } = SIZES.point;
  const t = THEMES[theme] || THEMES.paper;
  const head = esc(spec.head || "");
  const hSize = fitSize(spec.head, 66, 44, 12);
  const body = esc(spec.body || "");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss(theme, w, h)}
  .no{font-size:150px;line-height:.9;font-weight:700;letter-spacing:-.04em;opacity:.10}
  h2{margin-top:8px;font-size:${hSize}px;line-height:1.28;font-weight:700;max-width:16em}
  .body{margin-top:40px;font-size:34px;line-height:1.78;max-width:24em;white-space:pre-wrap}
  .bar{margin-top:56px;display:flex;gap:10px}
  .bar i{display:block;width:44px;height:4px;border-radius:2px;background:${t.rule}}
  .bar i.on{background:${t.accent}}
  .foot{margin-top:auto;padding-top:40px;display:flex;justify-content:space-between;font-size:24px;border-top:1px solid ${t.rule}}
  </style></head><body>
  <div class="pad" style="flex:1;display:flex;flex-direction:column">
    <div class="mid">
      <div class="no">${String(index).padStart(2, "0")}</div>
      <h2>${head}</h2>
      ${body ? `<div class="body">${body}</div>` : ""}
      <div class="bar">${Array.from({ length: Math.min(total, 6) }, (_, i) =>
        `<i class="${i === index - 1 ? "on" : ""}"></i>`).join("")}</div>
    </div>
    <div class="foot"><span class="sub">${esc(spec.account || "")}</span><span class="sub">${esc(spec.page || "")}</span></div>
  </div>
  </body></html>`;
}

function endHtml(spec, theme) {
  const { w, h } = SIZES.end;
  const t = THEMES[theme] || THEMES.paper;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss(theme, w, h)}
  .kicker{font-size:26px;letter-spacing:.12em;text-transform:uppercase}
  h2{margin-top:28px;font-size:72px;line-height:1.24;font-weight:700;max-width:13em}
  .body{margin-top:34px;font-size:32px;line-height:1.7;max-width:22em}
  .rule2{height:1px;background:${t.rule};margin:44px 0}
  .meta{display:flex;flex-direction:column;gap:10px;font-size:26px}
  </style></head><body>
  <div class="pad" style="flex:1;display:flex;flex-direction:column;justify-content:center">
    <div class="kicker sub">${esc(spec.kicker || "END")}</div>
    <h2>${esc(spec.title || "今天就到这里")}</h2>
    ${spec.body ? `<div class="body sub">${esc(spec.body)}</div>` : ""}
    <div class="rule2"></div>
    <div class="meta sub">
      <span>${esc(spec.account || "")}</span>
      <span>${esc(spec.date || "")}</span>
    </div>
  </div>
  </body></html>`;
}

/* spec:
 * { kind: "cover"|"point"|"end", theme: "paper"|"ink",
 *   title/lead/bullets/kicker/date/account/page, 或 point 的 head/body,
 *   index, total }
 * 返回 { html, width, height } */
function renderCard(spec) {
  const s = spec && typeof spec === "object" ? spec : {};
  const kind = s.kind === "point" ? "point" : s.kind === "end" ? "end" : "cover";
  const theme = s.theme === "ink" ? "ink" : "paper";
  const size = SIZES[kind];
  const html = kind === "point"
    ? pointHtml(s, theme, Number(s.index) || 1, Number(s.total) || 1)
    : kind === "end" ? endHtml(s, theme) : coverHtml(s, theme);
  return { html, width: size.w, height: size.h, kind, theme };
}

module.exports = { renderCard, SIZES, THEMES };
