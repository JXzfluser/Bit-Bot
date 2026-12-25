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

/**
 * 把 data-local 换成本地图片的 data URI：双击打开的 HTML 里图要看得见。
 * 换不动的（路径没了、后缀不认识）不静默吞掉 —— 记进 missing，让调用方
 * 能告诉人「这张图粘过去是空的」，而不是让人事后在编辑器里发现空白。
 */
function inlineLocalImages(html) {
  let count = 0;
  const missing = [];
  const out = String(html || "").replace(/data-local="([^"]+)"/g, (whole, file) => {
    const mime = mimeOf(file);
    if (!mime) {
      if (!missing.includes(file)) missing.push(file);
      return whole;
    }
    let buf = null;
    try {
      buf = fs.readFileSync(file);
    } catch (_) {
      if (!missing.includes(file)) missing.push(file);
      return whole;
    }
    count += 1;
    return 'src="data:' + mime + ";base64," + buf.toString("base64") + '"';
  });
  return { html: out, count, missing };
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
    /* 标题块不算正文：后台标题是单独一个框，正文里再顶一个 h1 等于重复一遍。
       设成不可选，⌘A 就只带走正文。 */
    '  #head{max-width:640px;margin:0 auto;padding:28px 20px 6px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif;user-select:none;-webkit-user-select:none;}',
    "  #head .k{font-size:12px;letter-spacing:.08em;color:#9a9a9a;}",
    "  #head .k i{font-style:normal;color:#c9c9c9;}",
    "  #hint{background:#111;color:#fff;font-size:13px;line-height:1.5;padding:12px 20px;user-select:none;-webkit-user-select:none;}",
    "  #hint .w{max-width:640px;margin:0 auto;}",
    "</style></head><body>",
    '<div id="hint"><div class="w">⌘A 全选 → ⌘C 复制 → 粘到正文区（下面的标题、这一条提示，都不会跟着复制）</div></div>',
    '<div id="head">',
    '<div class="k">标题 <i>· 填到标题框，不进正文</i></div>',
    "<h1>" + escapeHtml(title) + "</h1>",
    "</div>",
    '<div id="pg">',
    bodyHtml,
    "</div>",
    "</body></html>",
  ].join("\n");
}

/* 排版稿的 article.html 会把 Markdown 的 `# 标题` 渲成正文里的 <h1>（封面图
   之后、摘要之后都可能出现）。粘贴页自己已经有一个不可选的标题块；正文里
   再留一个 h1，⌘A 就会把标题复制进正文区，自检也会报“h1 应当正好 1 个”。
   这里剥掉正文里的第一个 h1（Markdown 的一级标题就是文章标题）。 */
function stripTitleH1(html) {
  return String(html || "").replace(/<h1[^>]*>[\s\S]*?<\/h1>\s*/i, "");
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

function countOf(html, tag) {
  const m = String(html || "").match(new RegExp("<" + tag + "[\\s>]", "gi"));
  return m ? m.length : 0;
}

function textOf(html) {
  return String(html || "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/**
 * 出包自检：这东西是给人双击打开、⌘A 全选、⌘C 粘进后台的。四件事必须为真，
 * 否则人粘完才发现，代价是稿子发出去带一句「⌘A 全选」（80 轮就在页面上写了
 * 「这一段不会跟着复制」，其实会——`position:fixed` 不挡选区，只有
 * `user-select:none` 挡）。
 *
 * 1. 提示条/标题块不被复制走 2. 只剩一个标题 3. 没有本地路径、本地图漏网
 * 4. 正文不露 Markdown 记号，表格一张不少
 *
 * 外链图（http/https，比如已经在公众号 CDN 上的 mmbiz 图）不算坏：页面上看得见，
 * 粘进后台大概率还在，只是没人能离线证明。所以出包，但把它记成一条 warn 让人核一眼。
 *
 * @returns {{ ok: boolean, issues: Array<{ code: string, detail: string }>, warns: Array<{ code: string, detail: string }> }}
 */
function verifyPaste(pasteHtml, opts) {
  const html = String(pasteHtml || "");
  const expectTables = Number((opts && opts.tables) || 0);
  const issues = [];
  const warns = [];
  const add = (code, detail) => issues.push({ code, detail });
  const warn = (code, detail) => warns.push({ code, detail });

  const hintRule = (html.match(/#hint\{[^}]*\}/) || [""])[0];
  if (!/user-select:\s*none/.test(hintRule)) add("hint_copyable", "提示条没设 user-select:none，⌘A 会把它一起复制走");

  const headRule = (html.match(/#head\{[^}]*\}/) || [""])[0];
  if (!/user-select:\s*none/.test(headRule)) add("head_copyable", "标题块没设 user-select:none，粘到正文里会多顶一遍标题");

  const h1 = countOf(html, "h1");
  if (h1 !== 1) add("h1_count", "标题（h1）应当正好 1 个，实际 " + h1 + " 个");

  const imgSrc = [...html.matchAll(/<img[^>]*\bsrc="([^"]*)"/gi)].map((m) => m[1]);
  const local = imgSrc.filter((s) => !/^data:/.test(s) && !/^https?:\/\//i.test(s));
  const remote = imgSrc.filter((s) => /^https?:\/\//i.test(s));
  if (local.length) add("local_img_left", local.length + " 张图不是内联的 data URI：" + local[0].slice(0, 60));
  if (remote.length) warn("remote_img", remote.length + " 张图是外链（" + (remote[0].match(/^https?:\/\/([^/]+)/) || [])[1] + "），粘贴时看一眼还在不在");

  if (/file:\/\//.test(html) || /\/Users\//.test(html)) add("abs_path_left", "粘贴页里还留着本机绝对路径");

  const txt = textOf(html);
  const bold = (txt.match(/\*\*[^\s*]/g) || []).length;
  const fence = (txt.match(/```/g) || []).length;
  const pipe = (txt.match(/^\s*\|\s*-{3,}/gm) || []).length;
  const heading = (txt.match(/^\s*#{2,6}\s/gm) || []).length;
  if (bold || fence || pipe || heading) {
    add("md_residue", "正文还露 Markdown 记号（** " + bold + " / ``` " + fence + " / 表格线 " + pipe + " / 小标题 " + heading + "）");
  }

  const tables = countOf(html, "table");
  if (expectTables && tables !== expectTables) add("table_drift", "表格 " + expectTables + " → " + tables + " 张，粘过去会缺");

  return { ok: issues.length === 0, issues, warns };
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
  const bodyHtml = tidyInlineCode(dropDigestParagraph(stripTitleH1(inlined.html)));
  const outDir = path.join(dir, "handoff");
  fs.mkdirSync(outDir, { recursive: true });

  const pastePath = path.join(outDir, "paste.html");
  const pasteHtml = pageHtml({ title, bodyHtml });
  fs.writeFileSync(pastePath, pasteHtml, "utf8");
  const paste = verifyPaste(pasteHtml, { tables: countOf(html, "table") });

  const coverBytes = cover && fs.existsSync(cover) ? fs.statSync(cover).size : 0;
  const checks = {
    review_fresh: fresh,
    paste_ok: paste.ok,
    paste_issues: paste.issues,
    paste_warns: paste.warns,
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
    "页面里 ⌘A 全选 → ⌘C 复制。选中的只有正文：上面那块标题（它要单独填进标题框，别让它进正文）、",
    "底部黑条提示，都已经设成不可选，不会跟着复制。",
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
    "| 粘贴页自检 | " + (checks.paste_ok ? "过（提示条和标题不随复制、图已内联、无 Markdown 残留）" : "没过：" + checks.paste_issues.map((x) => x.code).join(" / "))
      + (checks.paste_warns && checks.paste_warns.length ? "；要核一眼：" + checks.paste_warns.map((x) => x.detail).join("；") : "") + " |",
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
    ok: paste.ok,
    code: paste.ok ? undefined : "paste_verify_failed",
    hint: paste.ok ? undefined : "粘贴页自检没过，别让人照着粘：" + paste.issues.map((x) => x.detail).join("；"),
    id,
    dir: outDir,
    files: { paste_html: pastePath, readme: readmePath, meta: metaPath },
    checks,
    issues: paste.issues,
    warns: paste.warns,
  };
}

module.exports = {
  buildPackage,
  verifyPaste,
  inlineLocalImages,
  dropDigestParagraph,
  tidyInlineCode,
  TITLE_MAX,
  DIGEST_MAX,
};
