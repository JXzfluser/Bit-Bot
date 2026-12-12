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

/* spec:
 * { kind: "cover"|"point"|"end", theme: "paper"|"ink",
 *   title/lead/bullets/kicker/date/account/page/total, 或 point 的 head/body,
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
