"use strict";

/**
 * 选题去重：同一个选题的两版稿，不该同时躺在草稿箱里。
 *
 * 为什么要有这一步：草稿箱里真出现过同一件事的三版——
 *   《一个人的内容团队：6 步从找题走到待发》
 *   《一篇稿只让我做 2 次判断：六步走到待发》
 *   《6 步：稿子从找题走到待发》
 * 它们字面差别很大，逐字相似度只有 0.2，纯字符串匹配抓不住；但人一眼就知道是同一篇。
 * 读者看到三遍，不会觉得「产出很多」，只会觉得「这个号在自说自话」。
 *
 * 判断分两档，宁可少判也不误杀：
 *   dup      —— 强证据：标题归一后相同 / 挂同一条证据 / 用词高度重合 /
 *               同为「N 步」结构且落到同一个结果词（6 步走到待发 vs 六步走到待发）
 *   suspect  —— 弱证据：两个以上「数字+量词」签名都对得上，可能换个说法讲同一件事
 *               只提示人看一眼，不参与「能不能发」的判定。
 *
 * 三条硬规矩：
 * 1) 纯函数：不读文件、不联网、不改账号，输入标题/证据，输出判断；
 * 2) 有解释：每一条都要能说清「为什么判它重」，接口不丢 why；
 * 3) 不自动删：合并/删除是人的决定，这里只负责把重复摆出来。
 */

/* 中文数字只在紧跟量词时折算：六步 → 6步，但「一起」「统一」不动。 */
const CN_DIGIT = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const UNIT = "步条招篇个点类版期次轮层张";

/* 结果词：一篇稿最终把人送到哪儿。同一个结构 + 同一个结果，基本就是同一篇。 */
const OUTCOMES = ["待发", "可以发", "能发", "进草稿箱", "进箱", "群发", "发表", "上线", "省下", "跑通"];

const PUNCT = /[「」“”‘’"'`·—…\-_:：，,。.、；;！!？?（）()【】\[\]《》<>\/\\|~＋+]/g;

function toDigits(s) {
  return String(s || "").replace(
    new RegExp("([一二两三四五六七八九十])(?=[" + UNIT + "])", "g"),
    (m) => String(CN_DIGIT[m]),
  );
}

/** 标题归一：折数字写法、去标点空白、统一小写。人看不出差别的，机器也不该看出差别。 */
function titleKey(title) {
  return toDigits(title).replace(PUNCT, "").replace(/\s+/g, "").toLowerCase();
}

function stepsOf(key) {
  const m = String(key || "").match(/(\d{1,2})([步条招])/);
  return m ? { n: Number(m[1]), unit: m[2] } : null;
}

function outcomesOf(key) {
  const k = String(key || "");
  return OUTCOMES.filter((w) => k.indexOf(w) >= 0);
}

function numbersOf(key) {
  const out = [];
  const re = /(\d{1,3})(步|条|招|篇|张|个|次|天|周|月|年|分钟|小时|分|%)/g;
  let m;
  while ((m = re.exec(String(key || "")))) {
    const tok = m[1] + m[2];
    if (out.indexOf(tok) < 0) out.push(tok);
  }
  return out;
}

function bigrams(key) {
  const s = String(key || "");
  const out = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

/** Dice 系数：字符二元组重合度。对「同一句话换个语序」比全串相等宽容。 */
function dice(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.length || !B.length) return 0;
  const cnt = new Map();
  for (const x of A) cnt.set(x, (cnt.get(x) || 0) + 1);
  let hit = 0;
  for (const x of B) {
    const n = cnt.get(x) || 0;
    if (n > 0) { hit++; cnt.set(x, n - 1); }
  }
  return (2 * hit) / (A.length + B.length);
}

const pct = (x) => Math.round(x * 100) + "%";
const normEv = (e) => String(e || "").replace(/^\.\//, "").trim().toLowerCase();

/**
 * 比两条：a / b 形如 { id?, title, evidence? }。
 * @returns {{level:"dup"|"suspect"|"none", score:number, why:string}}
 */
function compare(a, b) {
  const ka = titleKey(a && a.title);
  const kb = titleKey(b && b.title);
  if (!ka || !kb) return { level: "none", score: 0, why: "" };
  if (ka === kb) return { level: "dup", score: 1, why: "标题去掉标点、统一数字写法后完全一样" };

  const ea = normEv(a && a.evidence);
  const eb = normEv(b && b.evidence);
  if (ea && ea === eb) return { level: "dup", score: 0.95, why: "挂的是同一条证据：" + ea };

  const d = dice(ka, kb);
  if (d >= 0.62) return { level: "dup", score: d, why: "标题用词重合 " + pct(d) };

  const sa = stepsOf(ka);
  const sb = stepsOf(kb);
  if (sa && sb && sa.n === sb.n && sa.unit === sb.unit) {
    const oa = outcomesOf(ka);
    const ob = outcomesOf(kb);
    const shared = oa.filter((x) => ob.indexOf(x) >= 0);
    if (shared.length) {
      return {
        level: "dup",
        score: 0.8,
        why: "都是「" + sa.n + sa.unit + "」结构，并且落到同一结果「" + shared[0] + "」",
      };
    }
    if (d >= 0.3) {
      return { level: "dup", score: 0.75, why: "都是「" + sa.n + sa.unit + "」结构，标题重合 " + pct(d) };
    }
  }

  const na = numbersOf(ka);
  const nb = numbersOf(kb);
  const common = na.filter((x) => nb.indexOf(x) >= 0);
  if (common.length >= 2) {
    return {
      level: "suspect",
      score: 0.5,
      why: "数字签名对得上（" + common.join(" / ") + "），可能同一件事换个说法",
    };
  }
  if (d >= 0.42) return { level: "suspect", score: d, why: "标题用词有重合 " + pct(d) };
  return { level: "none", score: d, why: "" };
}

/**
 * 一堆条目两两比，只返回判为 dup / suspect 的对。
 * @param items [{id,title,evidence?}]
 * @param opts  {minLevel:"dup"|"suspect"} 默认 dup
 */
function findPairs(items, opts = {}) {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && String(x.title || "").trim());
  const minLevel = opts.minLevel === "suspect" ? "suspect" : "dup";
  const pairs = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const r = compare(list[i], list[j]);
      if (r.level === "none") continue;
      if (minLevel === "dup" && r.level !== "dup") continue;
      pairs.push({
        level: r.level,
        score: Math.round(r.score * 100) / 100,
        why: r.why,
        a: { id: String(list[i].id || ""), title: String(list[i].title) },
        b: { id: String(list[j].id || ""), title: String(list[j].title) },
      });
    }
  }
  return pairs.sort((x, y) => y.score - x.score);
}

/** 把两两结果并成组，方便说「这 3 篇是一件事」。 */
function groups(items, opts = {}) {
  const pairs = findPairs(items, opts);
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) x = parent.get(x);
    return x;
  };
  const add = (x) => { if (!parent.has(x)) parent.set(x, x); };
  for (const p of pairs) { add(p.a.id); add(p.b.id); parent.set(find(p.a.id), find(p.b.id)); }
  const byRoot = new Map();
  for (const p of pairs) {
    const root = find(p.a.id);
    if (!byRoot.has(root)) byRoot.set(root, { members: [], pairs: [] });
    const g = byRoot.get(root);
    g.pairs.push(p);
    for (const s of [p.a, p.b]) {
      if (!g.members.some((m) => m.id === s.id)) g.members.push(s);
    }
  }
  return Array.from(byRoot.values())
    .map((g) => ({
      level: g.pairs.some((p) => p.level === "dup") ? "dup" : "suspect",
      members: g.members,
      pairs: g.pairs,
      why: g.pairs.map((p) => p.why).filter((v, i, arr) => arr.indexOf(v) === i).slice(0, 3),
    }))
    .sort((x, y) => y.members.length - x.members.length);
}

/** 新增一条前先问：是不是已经有同一件事了？返回第一条命中的对手。 */
function firstHit(item, items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  for (const o of list) {
    if (!o || o === item) continue;
    const r = compare(item, o);
    if (r.level === "dup") return { hit: o, level: r.level, why: r.why, score: Math.round(r.score * 100) / 100 };
  }
  return null;
}

module.exports = { titleKey, stepsOf, outcomesOf, numbersOf, dice, compare, findPairs, groups, firstHit, OUTCOMES };
