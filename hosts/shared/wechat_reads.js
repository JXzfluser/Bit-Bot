"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.__bitbotWechatReads = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
/**
 * 回填框要认人眼看到的那一行，不认「我们想要的格式」。
 *
 * 为什么要这条（第 92 轮，接 91 轮）：
 *   以前这个框是 `<input type="number">` + `/^\d+$/`，人从公众号后台抄过来的是
 *   「阅读 1.2万 · 在看 23」——`type=number` 会把这类文本直接吞成空值（粘贴下去
 *   看起来什么都没发生），就算硬填也会被「先填一个不小于 0 的整数」打回。
 *   最后一步是闭环唯一的门，让它认不出人手里的东西，等于把门焊死。
 *
 * 判据（只解析，不猜）：
 *   · 一个数 + 单位（万/亿/k/千/w）→ 换算成整数；
 *   · 数字前的标签决定它是什么数（阅读 / 在看 / 评论 / 关注 / 点赞）；
 *   · 没有任何标签的单个数字 → 当成阅读数（只有一个数的时候，它只能是阅读）；
 *   · 「1.2万」「1万+」这种看不出精确值的，标 approx / at_least —— 账本要知道这是约数；
 *   · 多个无标签数字 → 只认第一个当阅读，其余进 unknown，界面照实说「没认出哪个是哪个」。
 */

const LABELS = [
  { field: "read", keys: ["阅读数", "阅读量", "阅读", "已读", "浏览量", "reads", "read"] },
  { field: "share", keys: ["在看数", "在看", "分享", "转发", "shares", "share"] },
  { field: "comment", keys: ["评论数", "评论", "留言", "comments", "comment"] },
  { field: "new_followers", keys: ["新增关注", "新增粉丝", "关注", "涨粉", "followers", "follower"] },
  { field: "like", keys: ["点赞数", "点赞", "赞", "likes", "like"] },
];

const UNITS = { 万: 1e4, 萬: 1e4, w: 1e4, 亿: 1e8, 億: 1e8, k: 1e3, 千: 1e3, 百: 1e2 };

function norm(s) {
  let t = String(s == null ? "" : s);
  try {
    t = t.normalize("NFKC");
  } catch (_) {}
  t = t.replace(/[\u00a0\u3000]/g, " ").replace(/[，、；;]/g, "·");
  /* 千分位：1,234 是一个数，不是两个数（只吃「逗号夹在两个数字之间」）。 */
  return t.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
}

function fieldOf(seg) {
  const low = String(seg || "").toLowerCase();
  for (const row of LABELS) {
    for (const k of row.keys) {
      if (low.indexOf(k.toLowerCase()) >= 0) return row.field;
    }
  }
  return "";
}

/**
 * @param {string|number} text
 * @returns {{ok:boolean, read:number|null, share:number|null, comment:number|null,
 *            new_followers:number|null, like:number|null, approx:boolean, at_least:boolean,
 *            unknown:number[], raw:string}}
 */
function parse(text) {
  if (typeof text === "number" && Number.isFinite(text)) {
    return hit(Number(text), { raw: String(text) });
  }
  const raw = norm(text);
  const out = {
    ok: false,
    read: null,
    share: null,
    comment: null,
    new_followers: null,
    like: null,
    approx: false,
    at_least: false,
    unknown: [],
    raw: raw,
  };
  /* 扫所有「数字 + 可选单位 + 可选 +」；标签取它前面那一段（上一个数字之后），
     没有就看它后面那段（下一个数字之前）——「阅读 1.2万」「1.2万 阅读」都认。 */
  const re = /(\d+(?:\.\d+)?)\s*(万|萬|亿|億|千|百|k|w)?\s*(\+)?/gi;
  const hits = [];
  let m;
  while ((m = re.exec(raw)) !== null) {
    const num = Number(m[1]);
    if (!Number.isFinite(num)) continue;
    const unit = m[2] ? String(m[2]).toLowerCase() : "";
    const mul = unit ? UNITS[unit] || UNITS[m[2]] || 1 : 1;
    hits.push({ start: m.index, end: m.index + m[0].length, value: Math.round(num * mul), unit: !!unit, plus: !!m[3] });
  }
  if (!hits.length) return out;
  let cursor = 0;
  const assigned = [];
  const loose = [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const before = raw.slice(cursor, h.start);
    const afterEnd = i + 1 < hits.length ? hits[i + 1].start : raw.length;
    const after = raw.slice(h.end, afterEnd);
    let field = fieldOf(before);
    if (!field) field = fieldOf(after);
    cursor = h.end;
    if (field && out[field] === null) {
      out[field] = h.value;
      assigned.push(h);
    } else {
      loose.push(h);
    }
  }
  if (out.read === null && loose.length) {
    /* 没标签的多个数：第一个当阅读，其余留在 unknown 里，不硬塞给别人。 */
    const first = loose.shift();
    out.read = first.value;
    assigned.push(first);
  }
  out.unknown = loose.map((h) => h.value);
  /* 「1.2万」「1万+」这类看不出精确值的：账本要知道这是约数 / 下限。 */
  out.at_least = assigned.some((h) => h && h.plus);
  out.approx = assigned.some((h) => h && h.unit);
  out.ok = typeof out.read === "number" && out.read >= 0;
  return out;
}

function hit(n, extra) {
  return Object.assign(
    { ok: true, read: n, share: null, comment: null, new_followers: null, like: null, approx: false, at_least: false, unknown: [], raw: String(n) },
    extra || {}
  );
}

/** 给界面用的一句话：「阅读 12000 · 在看 23」。 */
function describe(p, words) {
  const w = Object.assign({ read: "阅读", share: "在看", comment: "评论", new_followers: "关注", like: "点赞" }, words || {});
  const parts = [];
  const add = (k, v) => {
    if (typeof v === "number") parts.push(w[k] + " " + v);
  };
  add("read", p && p.read);
  add("share", p && p.share);
  add("comment", p && p.comment);
  add("new_followers", p && p.new_followers);
  add("like", p && p.like);
  let s = parts.join(" · ");
  if (p && p.at_least) s += "（页面显示「+」，是下限）";
  if (p && p.approx && !p.at_least) s += "（页面显示的是约数）";
  if (p && p.unknown && p.unknown.length) s += " · 另有 " + p.unknown.length + " 个数没认出属于哪一项";
  return s;
}

return { LABELS, UNITS, parse, describe, fieldOf };
});