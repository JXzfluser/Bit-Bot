#!/usr/bin/env node
"use strict";

/**
 * 把「首图」接进正文。
 *
 * 第 49 轮核后台真字段发现：草稿箱 10 篇的正文 `<img>` 全是 0——图只存进了
 * `meta.cards`，从来没写进 `draft.md`。排版只认 `draft.md` 里的 `![alt](path)` 行，
 * 所以 `article.html` 没图，后台也就没图。人在后台点开看到的还是纯文字长文。
 *
 * 这个脚本只做一件事：把 `meta.cards` 里第一张还在的图，作为一行
 * `![](cards/<file>)` 插到正文最前面（幂等，已有图就不动）。它不改一个字正文。
 *   - 默认干跑，只打印要插哪一行
 *   - `--apply` 才写文件；写前留 `draft.md.bak`
 *   - 之后要自己跑：`wx.js review` → `wx.js design` → `wx.js publish`
 *     （review 的 draft_sha1 会变，这是正常的）
 *
 *   node scripts/fit_first_card.js --id 20261212-一张图看懂…            # 干跑
 *   node scripts/fit_first_card.js --id 20261212-一张图看懂… --apply
 *   node scripts/fit_first_card.js --all [--apply]
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");

function dataRoot() {
  return process.env.BITBOT_DATA_ROOT || path.join(REPO, "data");
}

function articlesDir() {
  return path.join(dataRoot(), "wechat-mp", "articles");
}

function readJson(p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (_) { return dflt; }
}

/** meta.cards 里既可能是绝对路径字符串，也可能是 {file|path|png}。统一取成一条路径。 */
function cardPath(c) {
  if (typeof c === "string") return c.trim();
  if (c && typeof c === "object") return String(c.file || c.path || c.png || "").trim();
  return "";
}

/** 在 meta.cards 里挑第一张文件还在的图；返回相对文章目录的路径（给 markdown 用）。 */
function pickCard(meta, dir) {
  const cards = Array.isArray(meta && meta.cards) ? meta.cards : [];
  const found = [];
  for (const c of cards) {
    const raw = cardPath(c);
    if (!raw) continue;
    const abs = path.isAbsolute(raw) ? raw : path.join(dir, raw);
    if (!fs.existsSync(abs)) continue;
    /* 有 spec 侧车的优先：那张图的字能对回正文（第 48 轮的图账本口径）。 */
    const withSpec = fs.existsSync(abs.replace(/\.png$/i, ".spec.json"));
    found.push({ abs, withSpec });
  }
  if (!found.length) return "";
  found.sort((a, b) => Number(b.withSpec) - Number(a.withSpec));
  const abs = found[0].abs;
  const rel = path.relative(dir, abs);
  /* 文章目录里的图写成相对路径，排版时 resolveLocalImage 才解得开。 */
  if (rel && !rel.startsWith("..")) return rel;
  return abs;
}

function hasInlineImage(md) {
  return /!\[[^\]]*\]\([^)]+\)/.test(String(md || ""));
}

/**
 * 算出「该插什么、插在哪」，不写文件。纯函数，门禁用 fixture 打。
 * @returns {{action:"insert"|"skip", line?:string, reason:string}}
 */
function planFit({ draft, meta, dir }) {
  const md = String(draft || "");
  if (hasInlineImage(md)) return { action: "skip", reason: "正文里已经有图了" };
  const cards = Array.isArray(meta && meta.cards) ? meta.cards : [];
  const rel = pickCard(meta, dir);
  if (!rel) {
    return {
      action: "skip",
      reason: cards.length ? "meta.cards 里的图文件都不在了（悬挂记录）" : "这篇没有 meta.cards，先出图",
    };
  }
  return { action: "insert", line: "![](" + rel + ")", reason: "把首图放到正文最前面" };
}

function fitOne(id, opts) {
  const o = opts || {};
  const dir = path.join(articlesDir(), id);
  const draftFile = path.join(dir, "draft.md");
  if (!fs.existsSync(draftFile)) return { ok: false, id, code: "no_draft", hint: "没有 draft.md" };
  const draft = fs.readFileSync(draftFile, "utf8");
  const meta = readJson(path.join(dir, "meta.json"), {});
  const plan = planFit({ draft, meta, dir });
  const out = { ok: true, id, action: plan.action, reason: plan.reason, line: plan.line || "", applied: false };
  if (plan.action !== "insert" || !o.apply) return out;
  fs.writeFileSync(draftFile + ".bak", draft, "utf8");
  const next = plan.line + "\n\n" + draft.replace(/^\s+/, "");
  fs.writeFileSync(draftFile, next, "utf8");
  out.applied = true;
  out.next = ["wx.js review --id " + id, "wx.js design --id " + id, "wx.js publish --id " + id];
  return out;
}

function main() {
  const argv = process.argv.slice(2);
  const a = { all: false, apply: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const s = argv[i];
    if (s === "--all") a.all = true;
    else if (s === "--apply") a.apply = true;
    else if (s === "--json") a.json = true;
    else if (s === "--id") { a.id = argv[i + 1]; i += 1; }
  }
  let ids = [];
  if (a.all) {
    ids = fs.readdirSync(articlesDir()).filter((n) => fs.existsSync(path.join(articlesDir(), n, "draft.md")));
  } else if (a.id) {
    ids = [a.id];
  } else {
    process.stderr.write("用法：node scripts/fit_first_card.js (--id <id> | --all) [--apply]\n");
    process.exitCode = 2;
    return;
  }
  const rows = ids.map((id) => fitOne(id, { apply: a.apply }));
  if (a.json) {
    process.stdout.write(JSON.stringify({ ok: true, applied: a.apply, rows }, null, 2) + "\n");
    return;
  }
  const L = [];
  for (const r of rows) {
    const mark = !r.ok ? "✗" : r.action === "insert" ? (r.applied ? "＋" : "·") : "=";
    L.push(mark + " " + r.id + " — " + (r.reason || r.hint || ""));
    if (r.action === "insert" && r.line) L.push("      " + r.line);
  }
  L.push("");
  const need = rows.filter((r) => r.action === "insert").length;
  L.push((a.apply ? "已写 " : "待插 ") + need + " 篇" + (a.apply ? "" : "（加 --apply 才写）"));
  if (a.apply && need) L.push("接着每篇跑：wx.js review → design → publish（review 的 draft_sha1 会变）");
  process.stdout.write(L.join("\n") + "\n");
}

if (require.main === module) main();

module.exports = { planFit, fitOne, pickCard, hasInlineImage };
