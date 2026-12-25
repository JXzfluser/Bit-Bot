"use strict";

/**
 * wechat_ops.js — 公众号运营数据快照（第 301 轮）。
 *
 * 为什么单独一层：
 *   - 工作台要显示「运营数据」（已发布 / 阅读合计 / 中位数 / 最高最低 / 带图对比 / 节奏），
 *     写稿时也要把同一份数据注入公众号 Bot 的上下文，两边口径必须一致；
 *   - 数据来自 wechat_insight.computeInsight（history.json 后台导出表 + 本机文章结构），
 *     这里只做有界摘要，不改盘、不联网、不伪造数字。
 */

const { createWechatInsight } = require("./wechat_insight");

function numOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmt(n) {
  const v = numOrNull(n);
  return v == null ? "—" : String(Math.round(v));
}

function pickBestWorst(ins) {
  const reads = (ins && ins.reads) || {};
  const best = Array.isArray(reads.best) && reads.best.length ? reads.best[0] : null;
  const worst = Array.isArray(reads.worst) && reads.worst.length ? reads.worst[0] : null;
  return {
    best: best ? { title: String(best.title || ""), read: numOrNull(best.read), cards: numOrNull(best.cards) } : null,
    worst: worst ? { title: String(worst.title || ""), read: numOrNull(worst.read), cards: numOrNull(worst.cards) } : null,
  };
}

function buildAdvice(ins, status) {
  const out = [];
  if (status === "empty") return out;
  if (status === "no_reads") {
    out.push("已导入 " + ins.history.published + " 篇发布记录，但还没有阅读样本；重新导出时勾选「阅读次数」这一列。");
    return out;
  }
  const f = ins.formats || {};
  const wc = f.with_cards || {};
  const nc = f.no_cards || {};
  if (Number(wc.n) > 0 && Number(nc.n) > 0 && wc.avg_read != null && nc.avg_read != null) {
    out.push(
      "带图 " + wc.n + " 篇均值 " + wc.avg_read + "，不带图 " + nc.n + " 篇均值 " + nc.avg_read +
        "；样本还小，先按「每篇至少一张结构图」执行。",
    );
  }
  const gap = numOrNull(ins.cadence && ins.cadence.median_gap_days);
  if (gap != null && gap > 7) out.push("发布间隔中位数 " + gap + " 天：下一篇先保持 7 天内更新。");
  for (const note of Array.isArray(ins.notes) ? ins.notes : []) {
    const s = String(note || "").trim();
    if (s && !/后台一篇已发布都没有/.test(s)) out.push(s);
    if (out.length >= 3) break;
  }
  return out.slice(0, 3);
}

function snapshot(dataRoot) {
  try {
    const insight = createWechatInsight({ dataRoot, mp: null });
    const ins = insight.computeInsight();
    const h = ins.history || {};
    const published = Number(h.published) || 0;
    const withRead = Number(h.with_read) || 0;
    const status = withRead > 0 ? "ready" : published > 0 ? "no_reads" : "empty";
    const bw = pickBestWorst(ins);
    return {
      ok: true,
      status,
      source: String(h.source || ""),
      synced_at: String(h.synced_at || ""),
      stats_ok: Boolean(h.stats_ok),
      stats_reason: String(h.stats_reason || ""),
      api_code: h.api_code == null ? null : h.api_code,
      api_hint: String(h.api_hint || ""),
      published,
      with_read: withRead,
      reads_sum: numOrNull(ins.reads && ins.reads.sum),
      reads_median: numOrNull(ins.reads && ins.reads.median),
      best: bw.best,
      worst: bw.worst,
      formats: {
        with_cards: {
          n: Number((ins.formats && ins.formats.with_cards && ins.formats.with_cards.n) || 0),
          avg_read: numOrNull(ins.formats && ins.formats.with_cards && ins.formats.with_cards.avg_read),
        },
        no_cards: {
          n: Number((ins.formats && ins.formats.no_cards && ins.formats.no_cards.n) || 0),
          avg_read: numOrNull(ins.formats && ins.formats.no_cards && ins.formats.no_cards.avg_read),
        },
      },
      cadence: {
        median_gap_days: numOrNull(ins.cadence && ins.cadence.median_gap_days),
        span_days: numOrNull(ins.cadence && ins.cadence.span_days),
      },
      notes: Array.isArray(ins.notes) ? ins.notes.slice(0, 4).map(String) : [],
      advice: buildAdvice(ins, status),
    };
  } catch (err) {
    return { ok: false, status: "error", error: String((err && err.message) || err) };
  }
}

/** 给公众号 Bot 的回合上下文（有界、只事实；写稿/选题必须结合）。 */
function promptBlock(dataRoot) {
  const s = snapshot(dataRoot);
  if (!s.ok) return "";
  const lines = ["【公众号运营数据（每次选题/写稿前先读；不得编造数据）】"];
  if (s.status === "empty") {
    lines.push("状态：还没有运营数据（后台发布/阅读接口未开放，导出表也未导入）。");
    lines.push("本轮要求：不得编造阅读量、分享数或涨粉；需要数据时先提醒用户在工作台点「导入后台导出表」，再继续写。");
    return lines.join("\n");
  }
  if (s.status === "no_reads") {
    lines.push("状态：已导入 " + s.published + " 篇发布记录，但表里没有阅读列（0 条阅读样本）。");
    lines.push("本轮要求：不得编造阅读表现；先提醒用户重新导出并勾选「阅读次数」，或只基于本机结构证据写稿。");
    return lines.join("\n");
  }
  lines.push(
    "样本：已发布 " + s.published + " 篇，其中有阅读 " + s.with_read + " 篇；阅读合计 " + fmt(s.reads_sum) +
      "，中位数 " + fmt(s.reads_median) + "（来源：" + (s.source || "未记") + "）。",
  );
  if (s.best) lines.push("最高：" + fmt(s.best.read) + " 阅读《" + s.best.title.slice(0, 40) + "》");
  if (s.worst) lines.push("最低：" + fmt(s.worst.read) + " 阅读《" + s.worst.title.slice(0, 40) + "》");
  const wc = s.formats.with_cards;
  const nc = s.formats.no_cards;
  if (wc.n > 0 && nc.n > 0) {
    lines.push("结构对比：带图 " + wc.n + " 篇均值 " + fmt(wc.avg_read) + "；不带图 " + nc.n + " 篇均值 " + fmt(nc.avg_read) + "（样本小，只作参考，别写成因果）。");
  }
  if (s.cadence.median_gap_days != null) lines.push("发布间隔中位数：" + s.cadence.median_gap_days + " 天。");
  for (const a of (s.advice || []).slice(0, 2)) lines.push("诊断：" + String(a).slice(0, 180));
  lines.push(
    "本轮要求：选题/提纲/正文必须明确用上这份数据里的至少一条（最高/最低/带图对比/节奏），并写出下一篇要改的 1 件事；数据只引用这份快照，没测就写没测。",
  );
  return lines.join("\n");
}

module.exports = { snapshot, promptBlock, buildAdvice };