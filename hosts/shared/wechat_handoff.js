"use strict";

/**
 * 手动接力包：稿子到「本机待发」但进不了公众号草稿箱时（典型是出口 IP 不在
 * 后台白名单，errcode 40164），把最后一段路做成一个人能直接走完的包。
 *
 * 为什么需要它：`design` 只证明本机排好版，不等于后台看得见。此时看板若还喊
 * 「去草稿箱搜标题」，人打开后台会搜不到任何东西 —— 交接在对人撒谎，最后一格
 * 永远过不去。这个包把「复制 → 粘贴 → 传封面 → 发表」变成一份能双击打开的产物，
 * 并把校验读数一起印出来，让人不必回问 Bot 一句。
 *
 * 不承诺的事：这不是审批，是生产劳动。北极星说的是「人只审批」，手动接力是
 * 账号被卡住时的降级出口，不该混进 ready 口径里当作已完成。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const TITLE_MAX = 64;
const DIGEST_MAX = 120;

function sha1Text(text) {
  return crypto.createHash("sha1").update(String(text || "")).digest("hex");
}

function readText(file, fallback) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (_) {
    return fallback;
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return null;
  }
}

function mimeOf(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  return "";
}

/** 把 data-local 换成本地图片的 data URI：双击打开的 HTML 里图要看得见。 */
function inlineLocalImages(html) {
  let count = 0;
  const out = String(html || "").replace(/data-local="([^"]+)"/g, (whole, file) => {
    const mime = mimeOf(file);
    if (!mime) return whole;
    let buf = null;
    try {
      buf = fs.readFileSync(file);
    } catch (_) {
      return whole;
    }
    count += 1;
    return 'src="data:' + mime + ";base64," + buf.toString("base64") + '"';
  });
  return { html: out, count };
}

/** 摘要那一行是给公号摘要框用的，正文里再出现一次就是重复。 */
function dropDigestParagraph(html) {
  return String(html || "").replace(
    /<p[^>]*>\s*摘要：[\s\S]*?<\/p>\s*/,
    ""
  );
}

/** 正文里的 `xxx` 是 Markdown 记号：粘进后台会原样露出反引号，换成人看的等宽块。 */
function tidyInlineCode(html) {
  return String(html || "").replace(
    /`([^`<>\n]{1,80})`/g,
    '<span style="font-family:Menlo,Consolas,monospace;font-size:14px;background:#f2f2f2;padding:1px 4px;border-radius:3px">$1</span>'
  );
}

function pickCover(dir) {
  const cards = path.join(dir, "cards");
  let names = [];
  try {
    names = fs.readdirSync(cards).sort();
  } catch (_) {
    return "";
  }
  const hit = names.find((n) => /\.(png|jpe?g)$/i.test(n) && /cover/i.test(n)) || names.find((n) => /\.(png|jpe?g)$/i.test(n));
  return hit ? path.join(cards, hit) : "";
}

function pageHtml({ title, bodyHtml }) {
  return [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8" />',
    "<title>" + escapeHtml(title) + "</title>",
    "<style>",
    "  body{margin:0;background:#fff;color:#222;}",
    '  #pg{max-width:640px;margin:0 auto;padding:28px 20px 60px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif;font-size:16px;line-height:1.85;}',
    "  #pg h1{font-size:24px;line-height:1.45;margin:0 0 20px;font-weight:700;}",
    "  #hint{position:fixed;left:0;right:0;bottom:0;padding:10px 16px;background:#111;color:#fff;font-size:13px;line-height:1.5;}",
    "</style></head><body>",
    '<div id="pg">',
    "<h1>" + escapeHtml(title) + "</h1>",
    bodyHtml,
    "</div>",
    '<div id="hint">⌘A 全选 → ⌘C 复制 → 粘到公众号后台正文区（这一段不会跟着复制）</div>',
    "</body></html>",
  ].join("\n");
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function kb(bytes) {
  return (Math.round((Number(bytes) || 0) / 1024)) + " KB";
}

/**
 * @param {{ dataRoot: string, id: string, nowMs?: number }} opts
 * @returns {{ ok: boolean, code?: string, hint?: string, dir?: string, files?: object, checks?: object }}
 */
function buildPackage(opts) {
  const dataRoot = String((opts && opts.dataRoot) || "");
  const id = String((opts && opts.id) || "");
  const explicitDir = String((opts && opts.dir) || "");
  if (!dataRoot && !explicitDir) return { ok: false, code: "data_root", hint: "dataRoot 必填" };
  if (!id) return { ok: false, code: "id_missing", hint: "--id 必填" };
  const dir = explicitDir || path.join(dataRoot, "wechat-mp", "articles", id);
  if (!fs.existsSync(dir)) return { ok: false, code: "not_found", hint: "找不到这篇稿：" + id };

  const state = readJson(path.join(dir, "state.json")) || {};
  const meta = readJson(path.join(dir, "meta.json")) || {};
  const review = readJson(path.join(dir, "review.json")) || null;
  const draft = readText(path.join(dir, "draft.md"), "");
  const html = readText(path.join(dir, "article.html"), "");
  const title = String(state.title || meta.title || id).trim();

  if (!String(html || "").trim()) {
    return { ok: false, code: "html_missing", hint: "还没排版：先跑 wx.js design --id " + id };
  }
  const fresh = Boolean(review && review.ok === true && review.draft_sha1 === sha1Text(draft));
  if (!fresh) {
    return {
      ok: false,
      code: "review_stale",
      hint: "审稿结论和当前 draft 不一致（或没通过）：重跑 wx.js review / design 再出包",
    };
  }

  const digest = String(meta.digest || "").trim();
  const cover = pickCover(dir);
  const inlined = inlineLocalImages(html);
  const bodyHtml = tidyInlineCode(dropDigestParagraph(inlined.html));
  const outDir = path.join(dir, "handoff");
  fs.mkdirSync(outDir, { recursive: true });

  const pastePath = path.join(outDir, "paste.html");
  fs.writeFileSync(pastePath, pageHtml({ title, bodyHtml }), "utf8");

  const coverBytes = cover && fs.existsSync(cover) ? fs.statSync(cover).size : 0;
  const checks = {
    review_fresh: fresh,
    images_inlined: inlined.count,
    title_len: title.length,
    title_len_ok: title.length > 0 && title.length <= TITLE_MAX,
    digest: digest,
    digest_ok: digest.length > 0 && digest.length <= DIGEST_MAX,
    cover,
    cover_ok: Boolean(cover),
    cover_kb: cover ? kb(coverBytes) : "",
    chars: String(draft || "").trim().length,
  };

  const steps = [
    "# 手动接力：" + title,
    "",
    "这篇停在本机待发（审稿过了、有首图、html 排好），但**没进公众号草稿箱**——",
    "账号出口 IP 不在后台白名单里（`errcode 40164`）。所以最后一段路由你手动走，约 3 分钟。",
    "",
    "## 1 复制正文",
    "",
    "双击打开：" + pastePath,
    "",
    "页面里 ⌘A 全选 → ⌘C 复制。底部黑条是提示，不会跟着复制。",
    "",
    "## 2 后台新建图文，粘三块",
    "",
    "1. 标题（" + checks.title_len + " 字）：",
    "",
    "   " + title,
    "",
    "2. 摘要（" + digest.length + " 字）：",
    "",
    "   " + (digest || "（缺摘要，先补一段再发）"),
    "",
    "3. 正文：粘到正文区。表格和加粗会保留；如果正文首图没跟着粘上来，用下面这张手动插。",
    "",
    "## 3 封面 + 发表",
    "",
    "封面图：" + (cover || "（没有封面，先补一张）") + (cover ? "（" + checks.cover_kb + "）" : ""),
    "",
    "保存为草稿 → 预览一遍（尤其看表格有没有散）→ 发表。",
    "",
    "## 出包时的读数",
    "",
    "| 项 | 值 |",
    "|---|---|",
    "| 审稿与当前正文一致 | " + (checks.review_fresh ? "是" : "否") + " |",
    "| 正文内联图 | " + checks.images_inlined + " 张 |",
    "| 标题字数 | " + checks.title_len + "（上限 " + TITLE_MAX + "） |",
    "| 摘要字数 | " + digest.length + "（上限 " + DIGEST_MAX + "） |",
    "| 正文长度 | " + checks.chars + " 字 |",
    "",
    "发完回填一次阅读数：`node scripts/wx.js track --id " + id + " --read <n>`。",
    "",
  ].join("\n");
  const readmePath = path.join(outDir, "README.md");
  fs.writeFileSync(readmePath, steps, "utf8");

  const metaOut = {
    id,
    title,
    mode: "manual_handoff",
    stage: String(state.stage || ""),
    paste: pastePath,
    readme: readmePath,
    cover,
    checks,
    generated_at: new Date(Number((opts && opts.nowMs) || Date.now())).toISOString(),
  };
  const metaPath = path.join(outDir, "meta.json");
  fs.writeFileSync(metaPath, JSON.stringify(metaOut, null, 2), "utf8");

  return {
    ok: true,
    id,
    dir: outDir,
    files: { paste_html: pastePath, readme: readmePath, meta: metaPath },
    checks,
  };
}

module.exports = { buildPackage, inlineLocalImages, dropDigestParagraph, tidyInlineCode, TITLE_MAX, DIGEST_MAX };
