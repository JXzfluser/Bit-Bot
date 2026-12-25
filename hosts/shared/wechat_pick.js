"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.__bitbotWechatPick = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
/**
 * 「先发这一篇」到底发哪一篇。
 *
 * 第 79 轮加的规则是「本周新稿优先」——修的是「箱里 11 篇时主推永远是旧稿」。
 * 但它把「新」当成了唯一理由：第 83 轮真跑 `wx board`，它推的是
 * 《一篇稿只让我做 2 次判断：六步走到待发》——204 字、0 张表、人味 69；
 * 同一个故事在箱里另有一篇 1012 字的，箱里还压着 1500 字级、人味 87–100 的几篇。
 * 「新」是理由之一，不该压过「这篇够不够读」。
 *
 * 口径（按优先级比较，不做加权求和）：
 *   1. 厚度档：字数分 5 档（<300 / 300 / 600 / 900 / 1200+）。档与档之间才分先后，
 *      同档内不再比字数——1507 与 1495 谁在前没有意义，让 12 个字决定排序就是摇骰子。
 *   2. 本周新稿：只在本档内加分（本周交的那篇，同档时先审它）。
 *   3. 人味分：同档同新时，更有人味的那篇先发。
 *   4. 图 / 表数量：都没差别时按版式丰富度。
 * 不做语义查重：第 83 轮量过 14 篇两两相似度，同义稿与不同稿没有清晰断层
 * （0.39 / 0.24 / 0.21 三档咬在一起），靠字面向量判「同一件事」会误伤真稿。
 */

const MIN_THICK = 300;
const TIERS = [1200, 900, 600, 300];

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 把一行板数据里的「值多少」取出来（describeArticle 写进 value，老行没有就全 0）。 */
function valueOf(row) {
  const r = row && typeof row === "object" ? row : {};
  const v = (r.value && typeof r.value === "object" ? r.value : null)
    || (r.evidence && typeof r.evidence === "object" ? r.evidence : null)
    || {};
  return {
    chars: num(v.chars),
    imgs: num(v.imgs != null ? v.imgs : v.body_imgs),
    tables: num(v.tables),
    humanness: num(v.humanness),
  };
}

/** 厚度档：0（短稿）/ 1..4。 */
function tierOf(chars) {
  const n = num(chars);
  let t = 0;
  for (let i = 0; i < TIERS.length; i += 1) {
    if (n >= TIERS[i]) { t = TIERS.length - i; break; }
  }
  return t;
}

/** 「1507 字 · 1 张表 · 1 张图 · 读者感 87」——只写真有数的项。 */
function whyText(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const v = e.value || {};
  const bits = [];
  if (num(v.chars)) bits.push(num(v.chars) + " 字");
  if (num(v.tables)) bits.push(num(v.tables) + " 张表");
  if (num(v.imgs)) bits.push(num(v.imgs) + " 张图");
  if (num(v.humanness)) bits.push("读者感 " + num(v.humanness));
  if (e.thin) bits.push("短稿，箱里只剩它才发");
  return bits.join(" · ");
}

/**
 * 按「值得发」排序。行自带 value 才有意义；一条 value 都没有时保持原顺序
 * （别让一个读不到的字段把所有稿的先后打乱）。
 */
function rankRows(rows, opts) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.id);
  const o = opts || {};
  const freshId = String(o.freshId || "");
  const scored = list.map((row, idx) => {
    const value = valueOf(row);
    const fresh = Boolean(freshId) && String(row.id) === freshId;
    const thin = value.chars > 0 && value.chars < MIN_THICK;
    const tier = tierOf(value.chars);
    return { row, idx, value, fresh, thin, tier };
  });
  const anyValue = scored.some((e) => e.value.chars > 0);
  if (!anyValue) return scored;
  const rank = (e) => e.tier * 10000
    + (e.fresh ? 1000 : 0)
    + e.value.humanness * 10
    + Math.min(9, e.value.imgs) + Math.min(9, e.value.tables);
  scored.sort((a, b) => (rank(b) - rank(a)) || (a.idx - b.idx));
  return scored;
}

/** 主推：排第一且不是短稿；全是短稿时退回第一（总得给人一件能发的事）。 */
function pickRow(rows, opts) {
  const ranked = rankRows(rows, opts);
  if (!ranked.length) return null;
  return ranked.find((e) => !e.thin) || ranked[0];
}

return {
  MIN_THICK,
  TIERS,
  valueOf,
  tierOf,
  whyText,
  rankRows,
  pickRow,
};
});
