"use strict";

/* 图账本自查：一篇文章「有几张图」不能靠 meta 里写了几个字符串。
 *
 * 起因（第 47 轮实测）：`meta.cards` 里记 3 条，`cards/` 里只有 2 个文件——
 * 第 42 轮删掉那张塌成蓝块的坏图时只删了文件，没删记录；体检照样算「有图」。
 * 更早那批图是拿 `/tmp/*.json` 现编 spec 渲的，**spec 从没落盘**：
 * 图在，但你没法回答「这张图是按什么画的」「它和正文对得上吗」。
 *
 * 所以这里只回答四个问题，一个都不编：
 *   1) 记录指向的文件还在吗（悬挂）；
 *   2) 这张图有没有可复核的 spec（遗留 = 没有）；
 *   3) spec 过不过闸（空壳/缺字段/超长）；
 *   4) 图上的词在不在正文里（只核名词位）。
 *
 * 默认只读：不改 meta、不动图。悬挂记录要不要清，是人的决定。
 */

const fs = require("fs");
const path = require("path");
const { validateCard, coverage } = require("./wx_card_spec.js");

const SIDECAR_SUFFIX = ".spec.json";

function sidecarPath(pngPath) {
  return pngPath.replace(/\.png$/i, "") + SIDECAR_SUFFIX;
}

/** 读一张图的 spec 侧车；返回 {card, source, at} 或 null。 */
function readSidecar(pngPath) {
  const f = sidecarPath(pngPath);
  if (!fs.existsSync(f)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(f, "utf8"));
    if (raw && raw.card && typeof raw.card === "object") {
      return { card: raw.card, source: String(raw.source || "render"), at: String(raw.at || ""), file: f };
    }
    /* 兼容「直接存一张卡」的写法：整份就当 card。 */
    if (raw && raw.kind) return { card: raw, source: "render", at: "", file: f };
    return { card: null, source: "bad", at: "", file: f };
  } catch (_) {
    return { card: null, source: "bad", at: "", file: f };
  }
}

function writeSidecar(pngPath, card, meta) {
  const body = Object.assign({ at: new Date().toISOString(), source: "render" }, meta || {}, { card });
  fs.writeFileSync(sidecarPath(pngPath), JSON.stringify(body, null, 2) + "\n", "utf8");
  return sidecarPath(pngPath);
}

/** 审一篇文章的图账本。dir = data/wechat-mp/articles/<id> */
function auditArticle(dir) {
  const id = path.basename(dir);
  const metaFile = path.join(dir, "meta.json");
  let meta = {};
  if (fs.existsSync(metaFile)) {
    try {
      meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    } catch (_) {
      meta = {};
    }
  }
  const draftFile = path.join(dir, "draft.md");
  const draft = fs.existsSync(draftFile) ? fs.readFileSync(draftFile, "utf8") : "";
  const records = Array.isArray(meta.cards) ? meta.cards : [];

  const seen = new Set();
  const entries = records.map((rec) => {
    const abs = path.isAbsolute(rec) ? rec : path.join(dir, rec);
    const file = path.basename(abs);
    const exists = fs.existsSync(abs);
    const dup = seen.has(abs);
    seen.add(abs);
    const e = { record: rec, file, exists, dup, status: "", leg: null, errors: [], coverage: null };
    if (!exists) {
      e.status = "dangling";
      return e;
    }
    const leg = readSidecar(abs);
    e.leg = leg;
    if (!leg) {
      e.status = "legacy";
      return e;
    }
    if (!leg.card) {
      e.status = "bad_spec";
      e.errors = [{ field: "(sidecar)", code: "unreadable", message: "spec 侧车读不出来：" + leg.file }];
      return e;
    }
    const v = validateCard(leg.card);
    e.errors = v.errors || [];
    e.coverage = draft ? coverage(leg.card, draft) : null;
    if (!v.ok) e.status = "invalid_spec";
    else if (e.coverage && e.coverage.ok === false) e.status = "words_not_in_draft";
    else if (e.coverage && (e.coverage.near || []).length) e.status = "wording_diff";
    else e.status = "auditable";
    return e;
  });

  const counts = {
    records: entries.length,
    files: entries.filter((e) => e.exists).length,
    dangling: entries.filter((e) => e.status === "dangling").length,
    dup: entries.filter((e) => e.dup).length,
    legacy: entries.filter((e) => e.status === "legacy").length,
    bad_spec: entries.filter((e) => e.status === "bad_spec").length,
    invalid_spec: entries.filter((e) => e.status === "invalid_spec").length,
    words_not_in_draft: entries.filter((e) => e.status === "words_not_in_draft").length,
    wording_diff: entries.filter((e) => e.coverage && (e.coverage.near || []).length).length,
    auditable: entries.filter((e) => e.status === "auditable").length,
    /* 「有 spec 且过闸」和「图字也相符」是两件事：前者回答「这张图按什么画的、还画得出来吗」，
     * 后者回答「它讲的是不是正文讲的事」。合成一个数会让人以为工具没生效。 */
    spec_ok: entries.filter((e) => e.status === "auditable" || e.status === "words_not_in_draft" || e.status === "wording_diff").length,
    /* 词级计数：一张卡里可能同时有「改写」和「正文根本没有」的词，
     * 卡级状态只能取严重的那一档，所以词也单独数一遍。 */
    near_words: entries.reduce((n, e) => n + ((e.coverage && e.coverage.near) ? e.coverage.near.length : 0), 0),
    miss_words: entries.reduce((n, e) => n + ((e.coverage && e.coverage.misses) ? e.coverage.misses.length : 0), 0),
  };
  counts.problems = counts.dangling + counts.dup + counts.invalid_spec + counts.words_not_in_draft + counts.bad_spec;
  return { id, dir, draft_present: Boolean(draft), entries, counts };
}

/** 审整个箱子。只读。 */
function auditBox(opts = {}) {
  const dataRoot = opts.dataRoot || path.join(path.resolve(__dirname, ".."), "data");
  const root = path.join(dataRoot, "wechat-mp", "articles");
  const arts = [];
  if (fs.existsSync(root)) {
    for (const name of fs.readdirSync(root)) {
      if (name.startsWith(".")) continue;
      const dir = path.join(root, name);
      if (!fs.statSync(dir).isDirectory()) continue;
      if (!fs.existsSync(path.join(dir, "meta.json"))) continue;
      arts.push(auditArticle(dir));
    }
  }
  const totals = {
    articles: arts.length,
    articles_with_cards: arts.filter((a) => a.counts.records > 0).length,
    records: 0, files: 0, dangling: 0, dup: 0, legacy: 0,
    bad_spec: 0, invalid_spec: 0, words_not_in_draft: 0, wording_diff: 0, auditable: 0, spec_ok: 0, problems: 0, near_words: 0, miss_words: 0,
  };
  for (const a of arts) for (const k of Object.keys(totals)) if (k in a.counts) totals[k] += a.counts[k];
  return { at: new Date().toISOString(), data_root: root, totals, articles: arts };
}

const LABEL = {
  auditable: "可复核",
  legacy: "遗留（无 spec）",
  dangling: "悬挂（文件已不在）",
  dup: "重复记录",
  invalid_spec: "spec 不过闸",
  bad_spec: "spec 读不出",
  words_not_in_draft: "图字不符",
  wording_diff: "措辞不同（能对上开头）",
};

function formatReport(r) {
  const L = [];
  L.push("# 图账本：" + r.totals.articles_with_cards + " 篇文章有图记录");
  L.push("");
  L.push("> 生成于 " + r.at + "；只读 data/，不改 meta、不动图。");
  L.push("");
  L.push("| 指标 | 数 |");
  L.push("| --- | ---: |");
  L.push("| 有图记录的文章 | " + r.totals.articles_with_cards + " / " + r.totals.articles + " |");
  L.push("| meta 记录条数 | " + r.totals.records + " |");
  L.push("| 文件真实存在 | " + r.totals.files + " |");
  L.push("| 有 spec 且过闸（画得出来、能复核） | " + r.totals.spec_ok + " |");
  L.push("| 其中图字也相符（图上每个词正文里都有） | " + r.totals.auditable + " |");
  L.push("| 遗留（图在，spec 没了） | " + r.totals.legacy + " |");
  L.push("| 悬挂（记录指向不存在的文件） | " + r.totals.dangling + " |");
  L.push("| 措辞不同（是正文的改写，能对上开头） | " + r.totals.near_words + " 个词 / " + r.totals.wording_diff + " 张卡 |");
  L.push("| 图字不符（正文里连一半都对不上） | " + r.totals.miss_words + " 个词 / " + r.totals.words_not_in_draft + " 张卡 |");
  L.push("| spec 不过闸 | " + r.totals.invalid_spec + " |");
  L.push("");
  const bad = r.articles.filter((a) => a.counts.records && (a.counts.problems || a.counts.wording_diff));
  if (bad.length) {
    L.push("## 有问题的文章");
    L.push("");
    for (const a of bad) {
      L.push("### " + a.id);
      L.push("");
      L.push("记录 " + a.counts.records + " · 文件 " + a.counts.files + " · 有 spec " + a.counts.spec_ok
        + "（字相符 " + a.counts.auditable + "） · 措辞不同 " + a.counts.wording_diff
        + " · 遗留 " + a.counts.legacy + " · 悬挂 " + a.counts.dangling + " · 图字不符 " + a.counts.words_not_in_draft);
      L.push("");
      for (const e of a.entries) {
        if (!e.status || e.status === "auditable") continue;
        L.push("- `" + e.file + "` — **" + (LABEL[e.status] || e.status) + "**");
        if ((e.status === "words_not_in_draft" || e.status === "wording_diff") && e.coverage) L.push("  - " + e.coverage.message);
        for (const err of (e.errors || []).slice(0, 3)) L.push("  - " + err.field + "：" + err.message);
      }
      L.push("");
    }
  } else {
    L.push("所有图记录都没有问题。");
    L.push("");
  }
  const legacy = r.articles.filter((a) => a.counts.legacy);
  if (legacy.length) {
    L.push("## 遗留图（能看不能用机器复核）");
    L.push("");
    L.push("这些图的 spec 从没落盘（第 47 轮之前出图只走 `/tmp/*.json`）。要复核，只有两条路：");
    L.push("找到当时的 spec 补成侧车；或者按正文重画一张——重画会出新文件，旧图仍在。");
    L.push("");
    for (const a of legacy) L.push("- " + a.id + "：" + a.counts.legacy + " 张");
    L.push("");
  }
  return L.join("\n");
}

module.exports = { auditArticle, auditBox, formatReport, sidecarPath, readSidecar, writeSidecar, LABEL, SIDECAR_SUFFIX };

if (require.main === module) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const out = args.indexOf("--write");
  const r = auditBox();
  if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  else process.stdout.write(formatReport(r) + "\n");
  if (out >= 0) {
    const file = args[out + 1];
    if (!file) {
      process.stderr.write("--write 需要文件路径\n");
      process.exit(2);
    }
    fs.writeFileSync(file, json ? JSON.stringify(r, null, 2) + "\n" : formatReport(r) + "\n", "utf8");
  }
  process.exit(r.totals.problems ? 1 : 0);
}
