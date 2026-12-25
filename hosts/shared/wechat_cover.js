"use strict";

/**
 * wechat_cover — 本机离线出首图（1200×511 @2x）。
 *
 * 为什么要有它：到第 79 轮为止，两篇真稿的首图都是「临时想一张图、手塞进 cards/」。
 * 这是生产链上最后一处还靠人现场创作的地方，也是 publish_readiness 的前置
 * （正文至少一张图、封面必须在）——只要它靠人，Bot 就没法独立把一篇稿推到「可发」。
 *
 * 约束：
 * - 不联网、不调模型：标题 + 体裁 + 日期 → 一张深色底的大字图，确定性可复现。
 * - 不碰 draft.md：首图是稿子包的一部分，不是正文的一部分（改了正文就作废审稿结论）。
 * - 已有 cards/cover-01.png 不覆盖，除非 force。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const COVER_W = 1200;
const COVER_H = 511;
const SCALE = 2;

const CHROME_CANDIDATES = [
  process.env.BITBOT_CHROME || "",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (p && fs.existsSync(p)) return p;
  }
  return "";
}

/** 一个字符占多少「字宽」：中文/全角算 1，英文数字按比例。 */
function charWidth(ch) {
  const c = ch.codePointAt(0);
  if (c > 0x2e80) return 1;
  if (ch === " ") return 0.32;
  if (/[A-Z0-9]/.test(ch)) return 0.62;
  if (/[a-z]/.test(ch)) return 0.54;
  if (/[，。、；：！？（）《》「」，,]/.test(ch)) return 1;
  return 0.5;
}

function widthOf(s) {
  let w = 0;
  for (const ch of String(s)) w += charWidth(ch);
  return w;
}

/** 断行只在标点/空格后：否则「草稿箱堆了 9 篇，5 / 篇是裸稿」会把数字和量词劈开。 */
function tokenize(text) {
  const out = [];
  let cur = "";
  for (const ch of String(text)) {
    cur += ch;
    if (ch === " " || /[，。、；：！？）」》…—]/.test(ch)) {
      out.push(cur);
      cur = "";
    }
  }
  if (cur) out.push(cur);
  return out;
}

function greedyWrap(text, cap) {
  const lines = [];
  let line = "";
  const push = (s) => {
    const t = s.trim();
    if (t) lines.push(t);
  };
  for (const tok of tokenize(text)) {
    if (widthOf(tok) > cap) {
      push(line);
      line = "";
      let buf = "";
      for (const ch of tok) {
        if (widthOf(buf + ch) > cap && buf) {
          push(buf);
          buf = "";
        }
        buf += ch;
      }
      line = buf;
      continue;
    }
    if (line && widthOf(line + tok) > cap) {
      push(line);
      line = tok;
    } else {
      line += tok;
    }
  }
  push(line);
  return lines.length ? lines : [""];
}

/** 两行版：只在标点/空格后断，且挑最平衡的那一刀。
 *  按宽度硬切会把「9 篇」劈成「9 / 篇是裸稿」——数字和它修饰的东西不能分家。 */
function wrapByWidth(text, cap) {
  const chars = Array.from(String(text));
  const t = String(text).trim();
  if (widthOf(t) <= cap) return t ? [t] : [""];
  /* 断点分强弱：逗号句号这类「句子自己会停」的地方最优先，空格最不优先
     —— 空格在中文里常常正好卡在「9 | 篇」这种数量词中间。 */
  const cuts = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const rank = /[，。；：！？…—]/.test(ch) ? 0 : /[、）」》]/.test(ch) ? 1 : ch === " " ? 2 : -1;
    if (rank >= 0) cuts.push({ cut: i + 1, rank });
  }
  let best = null;
  for (const { cut, rank } of cuts) {
    const l1 = chars.slice(0, cut).join("").trim();
    const l2 = chars.slice(cut).join("").trim();
    if (!l1 || !l2) continue;
    const w1 = widthOf(l1);
    const w2 = widthOf(l2);
    /* 两截都必须收得进一行；以前只查第一截，第二截溢出的方案也入选，
       浏览器实际一折就变成三行，把页脚压住。 */
    if (w1 > cap || w2 > cap) continue;
    const score = rank * 100 + Math.abs(w1 - w2);
    if (!best || score < best.score) best = { score, lines: [l1, l2] };
  }
  if (best) return best.lines;
  return greedyWrap(t, cap);
}

/** 标题里第一个数字当巨大底纹（「9 篇」「78 轮」「还是 0」），没有就不放。 */
function deriveMark(title) {
  const m = String(title || "").match(/\d+/);
  return m ? m[0] : "";
}

/**
 * 标题排版：按字宽逐步降字号，直到能在两行内放下。
 * 不信任任何「标题多长都能一行」的假设——17 字的真标题在 104px 下要占三行。
 */
function layoutTitle(title, opt) {
  const width = (opt && opt.width) || COVER_W;
  const pad = (opt && opt.padding) || 88;
  const inner = width - pad * 2;
  /* 版式不同、标题起排位置不同：数字压在顶上时，标题得从 236 才起排。 */
  const top = (opt && opt.top) || 166;
  const avail = (opt && opt.avail) || COVER_H - top - 110;
  const sizes = (opt && opt.sizes) || [92, 84, 76, 64, 56, 48, 42];
  const text = String(title || "").replace(/\s+/g, " ").trim();
  if (!text) return { fontSize: 64, lines: [""] };
  for (const fs of sizes) {
    const cap = Math.max(1, Math.floor(inner / fs));
    const lines = wrapByWidth(text, cap);
    /* 两行也要塞得进版面：页脚上沿在 511-64-26 */
    if (lines.length <= 2 && lines.length * fs * 1.2 <= avail) return { fontSize: fs, lines };
  }
  const fs = 40;
  const cap = Math.max(1, Math.floor(inner / fs));
  return { fontSize: fs, lines: wrapByWidth(text, cap).slice(0, 3) };
}

/** 三种体裁三种版面：公众号草稿箱的缩略图很小，一排一模一样的深色块等于没有封面。
 *  真数据里 `state.kind` 本来就有「判断复盘 / 实测 / 结果拆解」，到第 84 轮却只改页眉文字，
 *  版面一个像素没动——所以这里按体裁换重心、换颜色。 */
const THEMES = {
  review: { key: "review", accent: "#f2f2f2", top: 166, kkTop: 106, sizes: [92, 84, 76, 64, 56, 48, 42] },
  test: { key: "test", accent: "#e8b04b", top: 236, kkTop: 196, sizes: [68, 60, 52, 44], bar: false },
  breakdown: { key: "breakdown", accent: "#7fb2a8", top: 190, kkTop: 106, sizes: [76, 68, 60, 52, 46], center: true, rules: true },
};

function coverTheme(kind) {
  const k = String(kind || "");
  if (/实测|测试/.test(k)) return THEMES.test;
  if (/拆解|结构|清单/.test(k)) return THEMES.breakdown;
  /* 复盘 / 判断 / 空：都落到同一版，宁可一样，也不要空版面 */
  return THEMES.review;
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 封面 HTML：只依赖系统字体，不引外部资源（headless 截图时才不会等网络）。
 *  版面用绝对定位而不是 flex：flex 在标题超长时会把页脚顶进正文，
 *  目测过一版「北极星还是 0」的页脚压在标题下沿上。 */
/** 版面方案：buildCoverHtml 与 renderCover 的读数都从这里来，避免「渲的是 A、报的是 B」。 */
function coverLayout(opt) {
  const o = opt || {};
  const theme = coverTheme(o.kind);
  const mark = o.mark !== undefined ? String(o.mark == null ? "" : o.mark) : deriveMark(o.title);
  const hasMark = !!mark;
  /* 实测版把数字压在顶上，没数字时不能留个洞：退回常规纵向节奏 */
  const top = theme.key === "test" && !hasMark ? THEMES.review.top : theme.top;
  const kkTop = theme.key === "test" && !hasMark ? THEMES.review.kkTop : theme.kkTop;
  const lay = layoutTitle(o.title, {
    width: o.width || COVER_W,
    padding: o.padding || 88,
    top,
    sizes: theme.sizes,
  });
  return { theme, mark, hasMark, top, kkTop, lay };
}

function buildCoverHtml(opt) {
  const o = opt || {};
  const { theme, mark, hasMark, top, kkTop, lay } = coverLayout(o);
  const kicker = [o.kind, o.date].filter(Boolean).join(" · ");
  const footer = o.footer || "一个人的内容团队 OS";
  const right = o.right || "";

  const mkCss = {
    review: "position:absolute;right:-46px;bottom:-168px;font-size:460px;line-height:.78;font-weight:800;letter-spacing:-.05em;color:rgba(255,255,255,.12)",
    test: "position:absolute;left:88px;top:52px;font-size:128px;line-height:1;font-weight:800;letter-spacing:-.02em;color:" + theme.accent,
    breakdown: "position:absolute;right:88px;top:100px;font-size:30px;line-height:1;font-weight:700;letter-spacing:.04em;color:" + theme.accent,
  }[theme.key];

  return [
    "<!doctype html><html><head><meta charset=\"utf-8\">",
    "<style>",
    "*{box-sizing:border-box}",
    "html,body{margin:0;padding:0;width:" + COVER_W + "px;height:" + COVER_H + "px;overflow:hidden;background:#0f0f0f}",
    "body{font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif}",
    ".frame{position:absolute;left:28px;top:28px;right:28px;bottom:28px;border:1px solid #262626}",
    ".bar{position:absolute;left:88px;top:86px;width:44px;height:4px;background:" + theme.accent + "}",
    ".kk{position:absolute;left:88px;top:" + kkTop + "px;right:88px;font-size:22px;line-height:1.3;letter-spacing:.06em;color:#8d8d8d;font-weight:600}",
    ".tt{position:absolute;left:88px;top:" + top + "px;right:88px;font-size:" + lay.fontSize + "px;line-height:1.2;letter-spacing:-.02em;color:#f7f7f7;font-weight:800" + (theme.center ? ";text-align:center" : "") + "}",
    theme.rules ? ".r1{position:absolute;left:88px;right:88px;top:154px;height:1px;background:#2e2e2e}.r2{position:absolute;left:88px;right:88px;top:412px;height:1px;background:#2e2e2e}" : "",
    ".ft{position:absolute;left:88px;right:88px;bottom:64px;display:flex;justify-content:space-between;align-items:flex-end;font-size:20px;line-height:1.3;color:#6f6f6f;font-weight:500}",
    "</style></head><body><div class=\"frame\"></div>",
    theme.bar === false ? "" : "<div class=\"bar\"></div>",
    hasMark ? "<div class=\"mk\" style=\"" + mkCss + "\">" + esc(mark) + "</div>" : "",
    theme.rules ? "<div class=\"r1\"></div>" : "",
    "<div class=\"kk\">" + esc(kicker) + "</div>",
    "<div class=\"tt\">" + lay.lines.map(esc).join("<br>") + "</div>",
    theme.rules ? "<div class=\"r2\"></div>" : "",
    "<div class=\"ft\"><span>" + esc(footer) + "</span><span>" + esc(right) + "</span></div>",
    "</body></html>",
  ].join("");
}

function readPngSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf.slice(1, 4).toString("latin1") !== "PNG") return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function readJsonSafe(p, dflt) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return dflt;
  }
}

/**
 * 出封面。dir = 稿子目录。返回结构化结果，失败给 code + hint（不抛）。
 */
function renderCover(opt) {
  const o = opt || {};
  const dir = o.dir;
  if (!dir || !fs.existsSync(dir)) return { ok: false, code: "no_article_dir", hint: "稿子目录不存在" };
  const cardsDir = path.join(dir, "cards");
  const outPath = path.join(cardsDir, "cover-01.png");
  if (fs.existsSync(outPath) && !o.force) {
    return { ok: false, code: "cover_exists", hint: "已有 cards/cover-01.png；要重出加 --force", path: outPath };
  }
  const meta = readJsonSafe(path.join(dir, "meta.json"), {});
  const state = readJsonSafe(path.join(dir, "state.json"), {});
  const title = o.title || meta.title || state.title || "";
  if (!String(title).trim()) return { ok: false, code: "no_title", hint: "这篇还没有标题，先落稿" };
  const chrome = o.chromePath || findChrome();
  if (!chrome) return { ok: false, code: "no_chrome", hint: "本机没有 Chrome/Chromium，出不了图；可用 wx.js cover --file 传现成的" };

  const coverOpt = {
    title,
    kind: o.kind || state.kind || meta.kind || "",
    date: o.date || (meta.updated_at ? String(meta.updated_at).slice(0, 10) : ""),
    right: o.right || "",
    mark: o.mark !== undefined ? o.mark : deriveMark(title),
    footer: o.footer,
  };
  const html = buildCoverHtml(coverOpt);
  const plan = coverLayout(coverOpt);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-cover-"));
  const tmpHtml = path.join(tmpDir, "cover.html");
  const tmpPng = path.join(tmpDir, "cover.png");
  try {
    fs.writeFileSync(tmpHtml, html, "utf8");
    const r = spawnSync(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        /* 受限环境（容器 / CI / 本机沙箱）里不带它 Chrome 直接起不来：
           sandbox initialization failed: Operation not permitted ⇒ 出图恒失败。
           与 scripts/wx_cards.js 的 headless 截图参数保持一致（本页只渲本地生成的 HTML）。 */
        "--no-sandbox",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        "--force-device-scale-factor=" + SCALE,
        "--window-size=" + COVER_W + "," + COVER_H,
        "--screenshot=" + tmpPng,
        "file://" + tmpHtml,
      ],
      { timeout: 20000, encoding: "utf8" },
    );
    if (!fs.existsSync(tmpPng)) {
      return { ok: false, code: "render_failed", hint: "截图没出来：" + String((r && r.stderr) || "").slice(0, 200) };
    }
    const buf = fs.readFileSync(tmpPng);
    const size = readPngSize(buf);
    if (!size) return { ok: false, code: "not_png", hint: "截出来的不是 PNG" };
    if (size.w !== COVER_W * SCALE || size.h !== COVER_H * SCALE) {
      return { ok: false, code: "bad_size", hint: "尺寸不对：" + size.w + "×" + size.h + "（应为 2400×1022）" };
    }
    fs.mkdirSync(cardsDir, { recursive: true });
    fs.copyFileSync(tmpPng, outPath);
    return {
      ok: true,
      path: outPath,
      w: size.w,
      h: size.h,
      bytes: buf.length,
      theme: plan.theme.key,
      mark: plan.mark,
      font_size: plan.lay.fontSize,
      lines: plan.lay.lines,
      title: String(title),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = {
  COVER_W,
  COVER_H,
  SCALE,
  findChrome,
  layoutTitle,
  wrapByWidth,
  widthOf,
  deriveMark,
  coverTheme,
  coverLayout,
  buildCoverHtml,
  readPngSize,
  renderCover,
};
