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

function normalizeTitle(t) {
  return String(t || "")
    .replace(/\s+/g, "")
    .replace(/[「」“”"'’]/g, "")
    .toLowerCase();
}

/* 摘要坏句的四种典型形态（都是这套流水线真实产出过的）：
   - 前导空格（模板拼接留下的）
   - 拿小标题开头（「先说结论 草稿箱里…」）
   - 半句切断（没有句末标点，且长度顶到截断位）
   - 太短（<12 字，读者看不出这篇讲什么） */
const HEADING_WORDS = /^(先说结论|结论|背景|问题|原因|怎么解|一句话|摘要|导语)[\s:：]/;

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
  }

  return { ok: true, total: rows.length, ready, needs_fix: needsFix, unknown, rows, summary };
}

module.exports = { auditDrafts, digestIssue, normalizeTitle, __paths: { path } };
