"use strict";

/* 草稿箱体检：账号里那 9 篇，哪几篇现在就能发，哪几篇先修。
 *
 * 为什么要有这一步：后台只告诉你「草稿箱里有 9 篇」，不告诉你「其中 5 篇一张图
 * 都没有、2 篇标题看不出结果、几篇摘要是半句」。人打开后台只能一篇篇点进去看，
 * 于是「待发」变成一件要花半小时的事，而不是点一下的事。
 *
 * 口径（纯函数，不碰网络，输入来自 draftList + 本机稿件扫描）：
 *   - ready     : 有图、摘要成句、标题没有「看不出结果」的告警 → 可以发
 *   - needs_fix : 缺图 / 摘要坏 / 标题告警，至少一项 → 先修再发，并列出修什么
 *   - unknown   : 账号里有、本机找不到对应稿（比如在后台手写的）→ 只报事实，不猜
 *
 * 三条硬规矩：
 * 1) 只读：这个模块绝不调用 draft/update、绝不改用户账号里的东西；
 * 2) 不猜：本机没有的稿就说 unknown，不拿「看起来差不多」的标题硬配；
 * 3) 说清为什么：「摘要半句」「没有图」这种判断必须能被人复核。
 */

const path = require("path");
const { titleKey, findPairs } = require("./topic_dedup");

/* 标题归一走 topic_dedup.titleKey：它会把「6 步 / 六步」折成同一个写法。
   账号里的标题是本机稿标题的另一版写法时，也要能配上，否则会被误判成「无对照」。 */
function normalizeTitle(t) {
  return titleKey(t);
}

/* 摘要坏句的四种典型形态（都是这套流水线真实产出过的）：
   - 前导空格（模板拼接留下的）
   - 拿小标题开头（「先说结论 草稿箱里…」）
   - 半句切断（没有句末标点，且长度顶到截断位）
   - 太短（<12 字，读者看不出这篇讲什么） */
/* 「数据来源：…」也属于小标题：它是脚注，不是这篇在讲什么。 */
const HEADING_WORDS = /^(先说结论|结论|背景|问题|原因|怎么解|一句话|摘要|导语|数据来源|数据口径|来源|口径|说明|注|备注)[\s:：]/;

function digestIssue(digest) {
  const s = String(digest == null ? "" : digest);
  const t = s.trim();
  if (!t) return "没有摘要";
  if (s !== t && /^\s/.test(s)) return "摘要开头有空格";
  if (HEADING_WORDS.test(t)) return "摘要拿小标题当正文";
  if (t.length < 12) return "摘要太短（不到 12 字）";
  /* 截断位：列表页摘要一般 40–60 字，顶到这个长度还没句末标点就是被切了。 */
  if (t.length >= 40 && !/[。！？；…]$/.test(t)) return "摘要被截断在半句";
  return "";
}

function auditDrafts(items, articles) {
  const list = Array.isArray(items) ? items : [];
  const arts = Array.isArray(articles) ? articles : [];
  const byTitle = new Map();
  for (const a of arts) byTitle.set(normalizeTitle(a.title), a);

  const rows = list.map((it) => {
    const title = String((it && it.title) || "").trim();
    const digest = String((it && it.digest) || "");
    const a = byTitle.get(normalizeTitle(title)) || null;
    const issues = [];
    let verdict = "unknown";
    if (a) {
      const cards = Number(a.cards) || 0;
      if (cards <= 0) issues.push("一张图都没有");
      const di = digestIssue(digest || a.digest || "");
      /* 账号里的摘要才是读者真看到的，所以优先看它；账号里没有才看本机的。 */
      if (di) issues.push(di);
      const warns = Array.isArray(a.warns) ? a.warns : [];
      if (warns.indexOf("title_not_result") >= 0) issues.push("标题看不出结果");
      verdict = issues.length ? "needs_fix" : "ready";
    } else {
      const di = digestIssue(digest);
      if (di) issues.push(di);
      verdict = "unknown";
    }
    return {
      title,
      media_id: String((it && it.media_id) || ""),
      local_id: a ? a.id : "",
      cards: a ? Number(a.cards) || 0 : null,
      digest,
      issues,
      verdict,
    };
  });

  /* 同题两版：同一件事躺在草稿箱里两遍，人点开看到的是「这个号在自说自话」。
     只报事实、不改判定——能不能发还是看图和摘要。 */
  const duplicates = findPairs(
    rows.map((r) => ({ id: r.media_id || r.local_id || r.title, title: r.title })),
    { minLevel: "dup" },
  );
  for (const p of duplicates) {
    for (const row of rows) {
      if (row.title !== p.a.title && row.title !== p.b.title) continue;
      const other = row.title === p.a.title ? p.b.title : p.a.title;
      row.dup_with = (row.dup_with || []).concat([other]);
    }
  }

  const count = (v) => rows.filter((r) => r.verdict === v).length;
  const ready = count("ready");
  const needsFix = count("needs_fix");
  const unknown = count("unknown");

  /* 只把「人现在要做的动作」写进 summary，不重复行级细节。 */
  const summary = [];
  if (!rows.length) summary.push("账号草稿箱是空的：先让 Bot 产一篇再进箱。");
  else {
    summary.push("草稿箱 " + rows.length + " 篇：现在就能发 " + ready + " 篇，先修 " + needsFix + " 篇"
      + (unknown ? "，" + unknown + " 篇本机没有对照稿（只在后台存在）" : "") + "。");
    const noCards = rows.filter((r) => r.issues.indexOf("一张图都没有") >= 0).length;
    if (noCards) summary.push(noCards + " 篇缺图：图卡体才是这个号的样子，补图比改字更值。");
    const badDigest = rows.filter((r) => r.issues.some((i) => i.indexOf("摘要") === 0)).length;
    if (badDigest) summary.push(badDigest + " 篇摘要不成句：列表页读起来是半句话，读者不会点。");
    const weakTitle = rows.filter((r) => r.issues.indexOf("标题看不出结果") >= 0).length;
    if (weakTitle) summary.push(weakTitle + " 篇标题看不出结果：改成「谁 + 变成了什么」再发。");
    if (duplicates.length) {
      /* 说清哪几篇撞了，别让人自己回去翻列表。 */
      const seen = [];
      const names = [];
      for (const p of duplicates) for (const t of [p.a.title, p.b.title]) {
        if (seen.indexOf(t) < 0) { seen.push(t); names.push("《" + t + "》"); }
      }
      summary.push("另有 " + duplicates.length + " 组同题两版（" + names.join(" / ") + "）：读者点开看到同一件事，"
        + "留一篇发、另一篇并进它或删掉，别两篇都发。");
    }
  }

  return { ok: true, total: rows.length, ready, needs_fix: needsFix, unknown, duplicates, rows, summary };
}


/**
 * 给「先修」那几篇出**具体改法**（只算，不写账号）。
 *
 * 三条硬规矩：
 *  1. 本机没有对照稿（后台手写）的，一律不动——那不是机器产出的稿子。
 *  2. 摘要只用 autoDigest 从**本文正文**重算，不从标题/小标题拼；
 *     重算结果自己再过一遍 digestIssue，过不了就标 manual，不硬写。
 *  3. 缺图单独标 need_card：图要按正文结构画，没法自动补，必须走 design 那一棒。
 *
 * @param rows     auditDrafts(rows) 的输出 rows
 * @param articles [{id, title, body, cards, digest, warns}]
 * @param opts     {autoDigest}
 */
function proposeFixes(rows, articles, opts) {
  const list = Array.isArray(rows) ? rows : [];
  const arts = Array.isArray(articles) ? articles : [];
  const byId = new Map();
  for (const a of arts) if (a && a.id) byId.set(a.id, a);
  const autoDigest = (opts && typeof opts.autoDigest === "function") ? opts.autoDigest : null;

  const proposals = [];
  for (const row of list) {
    const issues = Array.isArray(row.issues) ? row.issues : [];
    if (!issues.length) { proposals.push({ ...row, action: "none", why: "已经能发" }); continue; }
    if (!row.local_id) {
      proposals.push({ ...row, action: "skip", why: "本机没有对照稿（后台手写），不动" });
      continue;
    }
    const a = byId.get(row.local_id) || {};
    const digestBad = issues.some((i) => String(i).indexOf("摘要") === 0);
    const needCard = issues.indexOf("一张图都没有") >= 0;
    let to = "";
    let why = "";
    let action = "";
    if (digestBad) {
      if (!autoDigest) { action = "manual"; why = "没有 autoDigest，不猜摘要"; }
      else {
        const body = String(a.body || "");
        const cand = body ? String(autoDigest(body) || "").trim() : "";
        const bad = cand ? digestIssue(cand) : "正文为空";
        if (cand && !bad) {
          to = cand;
          action = needCard ? "digest+card" : "digest";
          why = "摘要按本文正文重算，重算后能过摘要闸";
        } else {
          action = needCard ? "card+manual" : "manual";
          why = "重算后仍不过：" + bad + "（要人看一眼正文）";
        }
      }
    } else {
      action = needCard ? "card" : "manual";
      why = needCard ? "只缺图：按正文结构出一张结构图" : "问题不在摘要也不在图，要人看";
    }
    proposals.push({ ...row, action, from: row.digest || "", to, why });
  }

  const count = (a) => proposals.filter((p) => p.action === a).length;
  const fixable = proposals.filter((p) => p.action.indexOf("digest") >= 0 && p.to).length;
  return {
    ok: true,
    total: proposals.length,
    fixable_digest: fixable,
    need_card: proposals.filter((p) => p.action.indexOf("card") >= 0).length,
    manual: count("manual") + count("card+manual"),
    skipped: count("skip"),
    proposals,
  };
}

module.exports = { auditDrafts, proposeFixes, digestIssue, normalizeTitle, findPairs, __paths: { path } };
