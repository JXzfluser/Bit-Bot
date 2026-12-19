"use strict";

/**
 * 公众号审稿 / 人味 / 选题打分：纯函数模块。
 * pipeline 编排层 require 并 re-export，保持旧 import 路径可用。
 */

const crypto = require("crypto");

/** 标题/正文里的硬红线。命中即 blocker：这些不是文风问题，是会被限流或违反广告法。 */
const BANNED_TITLE_WORDS = ["震惊", "速看", "必看", "惊呆", "紧急通知", "删前速看", "史上最", "全网最"];
const BANNED_ABSOLUTE = ["100%", "百分之百", "最便宜", "最好用", "第一名", "唯一", "绝对", "永久免费", "包治", "万能"];
const CTA_PATTERNS = [
  /选\s*A\s*\/\s*B/i,
  /A\s*还是\s*B/,
  /回复\s*A/,
  /回\s*A\s*或\s*B/,
  /扣\s*1/,
  /选\s*[ABC]\b/,
  /^\s*\*{0,2}A\*{0,2}[.．、:：)）]\s*(?:先|再|把|给|用|写|跑|改|查|补|砍|发|回|选|做|看|试|停|加|删|换|列|标|挂|关|挪|重跑|挑|拆|合|移|调|存|留|统计|整理)[^\n]{8,}[\s\S]{0,240}?^\s*\*{0,2}B\*{0,2}[.．、:：)）]\s*(?:先|再|把|给|用|写|跑|改|查|补|砍|发|回|选|做|看|试|停|加|删|换|列|标|挂|关|挪|重跑|挑|拆|合|移|调|存|留|统计|整理)[^\n]{8,}/m,
  /* 「**A：** 今晚就动手… / **B：** 先不动…」是读者能看懂的选择题。
     以前只认选项开头那个动词，正常句子会被判成没有 A/B。 */
  /\*{0,2}A\*{0,2}\s*[.．、:：)）][^\n]{6,}[\s\S]{0,500}?\*{0,2}B\*{0,2}\s*[.．、:：)）][^\n]{6,}/,
];

function findBannedAbsolute(body) {
  /* 「绝对化用语」是在讨论这条规则，不是在做广告承诺。 */
  const masked = String(body || "").replace(/绝对化/g, "");
  return BANNED_ABSOLUTE.find((w) => masked.includes(w)) || "";
}

function sha1(text) {
  return crypto.createHash("sha1").update(String(text || ""), "utf8").digest("hex");
}

function stripMd(md) {
  return String(md || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|-]/g, " ")
    .replace(/\s+/g, " ");
}

function paragraphs(md) {
  return String(md || "")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !/^#{1,6}\s/.test(p) && !/^\|/.test(p));
}

function countTables(md) {
  const m = String(md || "").match(/^\s*\|[^\n]*\|\s*$/gm) || [];
  /* 表头 + 分隔行 + n 行：按 ≥3 行连续成表算一张。 */
  let tables = 0;
  let run = 0;
  for (const line of String(md || "").split(/\r?\n/)) {
    if (/^\s*\|.*\|\s*$/.test(line)) run += 1;
    else {
      if (run >= 3) tables += 1;
      run = 0;
    }
  }
  if (run >= 3) tables += 1;
  return tables + (m.length && !tables ? 1 : 0);
}

function countLists(md) {
  return (String(md || "").match(/^\s*(?:[-*+]|\d+\.)\s+\S/gm) || []).length;
}

/**
 * 审稿规则：纯函数，输入标题 + 正文 + meta，输出 blocker / warn。
 * 规则要能解释（code + 人话），否则作者只会觉得「机器在找茬」。
 */
/**
 * 人味分（0–100）：不是"像不像人写的"，而是"读者会不会觉得这是模板"。
 *
 * 刻意做成可解释的启发式，而不是再调一次模型：
 *   · 扣分项是模板腔（首先/其次/综上/赋能/闭环）、句长过于均匀、满篇长句；
 *   · 加分项是具体（数字、时间、地点）、第一人称、短句、口语、提问。
 * 分数只用来当发布前的硬闸门（<70 打回），不替代人判断。
 */
const AI_PHRASES = [
  /综上所述/g, /总而言之/g, /总的来说/g, /值得注意的是/g, /不难发现/g,
  /在当今/g, /随着[^。！？]{0,15}(发展|进步|普及)/g, /赋能/g, /抓手/g, /闭环/g,
  /维度/g, /层面/g, /助力/g, /打造/g, /深度融合/g, /持续发力/g,
  /首先[^。！？]{0,30}其次/g, /第一[，、][^。！？]{0,30}第二/g,
];

function humannessScore({ title, body }) {
  /* 这里不能复用 stripMd：它会把换行一起压成空格，整篇变成几个 50 字的长句，
     人味分于是误伤所有用短段写作的稿子。只去标记，保留段落边界。 */
  const text = String(body || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|]/g, " ");
  const parts = String(text || "")
    .split(/[。！？!?；;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
  const lens = parts.map((s) => s.length);
  const n = lens.length || 1;
  const avg = lens.reduce((a, b) => a + b, 0) / n;
  const variance = lens.reduce((a, b) => a + (b - avg) * (b - avg), 0) / n;
  const sd = Math.sqrt(variance);
  const shortRatio = lens.filter((l) => l <= 18).length / n;

  let score = 52;
  const reasons = [];
  const positives = [];

  const digits = (String(text).match(/\d/g) || []).length;
  if (digits >= 8) { score += 10; positives.push("有具体数字"); }
  else if (digits >= 3) { score += 5; positives.push("有少量数字"); }
  else reasons.push("几乎没有数字");

  const firstPerson = (String(text).match(/我|我们/g) || []).length;
  if (firstPerson >= 4) { score += 8; positives.push("第一人称"); }

  if (shortRatio >= 0.3) { score += 10; positives.push("短句多"); }
  else if (shortRatio <= 0.1) { score -= 8; reasons.push("没有短句"); }

  if ((String(text).match(/[“”「」『』]/g) || []).length >= 2) { score += 4; positives.push("有引语"); }
  if (/其实|说白了|老实说|我试过|踩过|直说|不瞒你|讲真|踩坑/.test(text)) { score += 8; positives.push("口语"); }
  if ((String(text).match(/[？?]/g) || []).length >= 1) { score += 3; positives.push("有提问"); }
  if (/(\d{4}年|\d+\s*(分钟|小时|天|个月)|上周|昨天|今天|上个月|本周)/.test(text)) { score += 5; positives.push("有具体时间"); }

  let aiHits = 0;
  for (const re of AI_PHRASES) {
    const m = String(text).match(re);
    if (m) aiHits += m.length;
  }
  if (aiHits) {
    score -= Math.min(aiHits * 5, 30);
    reasons.push(`${aiHits} 处模板腔`);
  }
  if (avg > 40) { score -= 10; reasons.push(`句子平均 ${Math.round(avg)} 字`); }
  if (sd < 6 && lens.length >= 10) { score -= 6; reasons.push("句长几乎一样"); }

  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score,
    ok: score >= 70,
    reasons,
    positives,
    stats: { sentences: lens.length, avg_len: Math.round(avg), sd: Math.round(sd), short_ratio: Number(shortRatio.toFixed(2)), ai_hits: aiHits },
  };
}

/**
 * 从正文里捞「摘要：…」行写入 meta.digest 的候选。
 * 微信列表页用 digest；只写在正文末尾不进 meta 时，审稿会假报 digest_missing。
 */
function extractDigestFromDraft(body) {
  const text = String(body || "");
  const patterns = [
    /^\s*\*{0,2}摘要\*{0,2}\s*[:：]\s*(.+)$/m,
    /^\s*digest\s*[:：]\s*(.+)$/im,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m || !m[1]) continue;
    const dig = String(m[1]).replace(/\s+/g, " ").trim();
    if (dig.length >= 8) return dig.slice(0, 120);
  }
  return "";
}

/** meta.digest 已有则不动；否则从正文摘要行回填。 */
function ensureDigest(meta, body) {
  const next = Object.assign({}, meta && typeof meta === "object" ? meta : {});
  if (String(next.digest || "").trim()) return { meta: next, filled: false, digest: String(next.digest).trim() };
  const dig = extractDigestFromDraft(body);
  if (!dig) return { meta: next, filled: false, digest: "" };
  next.digest = dig;
  return { meta: next, filled: true, digest: dig };
}

function reviewContent({ title, body, meta }) {
  const blockers = [];
  const warns = [];
  /* 体裁（form）决定规则，不是所有稿子都该是一篇 1000 字长文。
     card = 图卡体：读者看的是那张结构图，正文只是图前两三句引导（参考形态：
     一张彩色结构信息图 + 极短引导文）。把长文的硬指标套到它身上，只会逼出
     「图和文章各说一遍」的东西——那正是「内容不对」的根。 */
  const form = String((meta && meta.form) || "essay") === "card" ? "card" : "essay";
  const t = String(title || "").trim();
  const b = String(body || "");
  const chars = stripMd(b).replace(/\s/g, "").length;
  const paras = paragraphs(b);
  const cards = Array.isArray(meta && meta.cards) ? meta.cards.filter(Boolean) : [];
  const tables = countTables(b);
  const lists = countLists(b);

  if (!t) blockers.push({ code: "title_missing", msg: "没有标题" });
  else {
    if (t.length > 32) blockers.push({ code: "title_too_long", msg: `标题 ${t.length} 字，超过 32 字` });
    else if (t.length > 24) warns.push({ code: "title_truncate", msg: `标题 ${t.length} 字，列表页约 24 字就截断` });
    const bad = BANNED_TITLE_WORDS.find((w) => t.includes(w));
    if (bad) blockers.push({ code: "title_clickbait", msg: `标题含诱导词「${bad}」` });
    const hasResultCue = /\d/.test(t) || /结果|结论|清单|对照|几步|个坑|判断|值不值|怎么/.test(t);
    if (!hasResultCue) {
      /* 列表页会砍到 ~24 字：又长又看不出收益 ⇒ 直接拦，别等进草稿箱再黄灯。 */
      if (t.length > 24) {
        blockers.push({
          code: "title_list_weak",
          msg: `标题 ${t.length} 字且无数字/结果词：列表页会截断，读者一眼看不出能得到什么`,
        });
      } else {
        warns.push({ code: "title_not_result", msg: "标题看不出读者能得到什么（没有数字/结果词）" });
      }
    }
  }

  if (form === "card") {
    /* 图卡体：正文是图前的那几口气，不是文章本身。 */
    if (chars < 80) blockers.push({ code: "body_too_short", msg: `正文 ${chars} 字，图卡体也要至少 80 字把话说完` });
    if (chars > 420) warns.push({ code: "card_body_overweight", msg: `正文 ${chars} 字：图卡体的正文超过 420 字就在抢图的活，把拆解挪进图里` });
    /* 审稿常发生在出图之前：这里只提醒，真正的硬闸在 publish（没图不许进草稿箱）。 */
    if (!cards.length) warns.push({ code: "no_cards_yet", msg: "图卡体还没有图：进草稿箱前必须出一张，图就是正文" });
    if (!/[？?]\s*$/.test(b.trim())) warns.push({ code: "no_question_close", msg: "结尾没有一句问读者的话：图卡体的互动靠这一句" });
  } else {
  if (chars < 600) blockers.push({ code: "body_too_short", msg: `正文 ${chars} 字，低于 600 字撑不住一篇` });
  if (chars > 4000) warns.push({ code: "body_too_long", msg: `正文 ${chars} 字，公众号长文完读率会掉` });

  const head = paras.slice(0, 3);
  if (head.length && head.every((p) => stripMd(p).length > 120)) {
    blockers.push({ code: "lead_buried", msg: "前 3 段每段都超过 120 字，开头没给结论" });
  }

  if (!tables && lists < 4) {
    blockers.push({ code: "no_shareable", msg: "没有表格，清单也不足 4 条：缺少可截图转发的东西" });
  }

  const tail = b.slice(-320);
  if (!CTA_PATTERNS.some((re) => re.test(tail))) {
    blockers.push({ code: "no_ab_cta", msg: "文末没有 A/B 选择题（只有「你怎么看」不算）" });
  }
  }

  const abs = findBannedAbsolute(b);
  if (abs) blockers.push({ code: "absolute_claim", msg: `正文含绝对化用语「${abs}」，广告法风险` });

  /*
   * 数字要有出处。两种合规写法，二选一：
   *   a) 文首写「数据来源：…」——整篇的取数口径声明一次；
   *   b) 逐个数字后面跟 [src:…]（60 字内）。
   * 只写「后台」两个字不算：那是口号，不是可回链的证据。
   */
  const declaredSource = /数据来源\s*[:：]/.test(b);
  if (!declaredSource) {
    const hits = [];
    const re = /\d[\d,.]{2,}%?/g;
    let m;
    while ((m = re.exec(b)) && hits.length < 4) {
      const near = b.slice(Math.max(0, m.index - 60), m.index + 60);
      if (!/\[src:[^\]]+\]/.test(near)) hits.push(m[0]);
    }
    if (hits.length >= 2) {
      warns.push({
        code: "numbers_unsourced",
        msg: `${hits.length} 处三位以上数字既没有文首「数据来源」，也没有就近 [src:…]（如 ${hits.slice(0, 3).join("、")}）`,
      });
    }
  }
  if (b.includes("未实测") && !/不适合|边界|没验证|仅限/.test(b)) {
    warns.push({ code: "untested_without_boundary", msg: "写了「未实测」，但没交代边界或不适用谁" });
  }

  if (!meta || !String(meta.digest || "").trim()) {
    warns.push({ code: "digest_missing", msg: "没有摘要（digest），列表页会用正文前几行" });
  }

  /* 人味分是硬闸门：读者划走往往不是因为观点错，而是因为一眼看出是模板。
     低于 70 直接 blocker，理由要能指到具体扣分项，不能只说"不够自然"。 */
  const humanness = humannessScore({ title: t, body: b });
  /* 图卡体正文天生短，长文的 70 分门槛对它不成立（句长方差、数字密度都偏低）。
     但仍要一条底线：低于 55 说明是模板话，不是不会写；这条照旧拦。 */
  const humFloor = form === "card" ? 55 : 70;
  if (humanness.score < humFloor) {
    blockers.push({
      code: "humanness_low",
      msg: `读者感评分 ${humanness.score}/100（低于 ${humFloor}）${humanness.reasons.length ? "：" + humanness.reasons.slice(0, 3).join("、") : ""}`,
    });
  }

  return {
    ok: blockers.length === 0,
    blockers,
    warns,
    humanness,
    stats: { chars, paragraphs: paras.length, tables, lists, cards: cards.length, form },
  };
}

/**
 * 选题打分：不是「热不热」，而是「我能不能写出一手证据」。
 * 分数只用来排序，不用来做决定 —— 决定永远由人拍板。
 */
function scoreTopic(topic) {
  const t = topic || {};
  let score = 0;
  const why = [];
  const kind = String(t.kind || "");
  if (kind === "实测") { score += 3; why.push("一手实测，最难被抄"); }
  else if (kind === "结果拆解") { score += 2; why.push("结果拆解，可给模板"); }
  else if (kind === "判断复盘") { score += 2; why.push("判断复盘，能沉淀口径"); }
  else why.push("类型未定，先归到三类稿之一");
  if (t.evidence) { score += 2; why.push("有可回链证据"); }
  else why.push("证据待补，不能进 Brief");
  if (Number(t.heat) > 0) { score += 1; why.push(`外部热度 ${t.heat}`); }
  if (t.untested) { score -= 2; why.push("标了未实测：只能写边界，不能写结论"); }
  return { score, why, ready: Boolean(t.evidence) && Boolean(kind) };
}

module.exports = {
  BANNED_TITLE_WORDS,
  BANNED_ABSOLUTE,
  CTA_PATTERNS,
  findBannedAbsolute,
  sha1,
  stripMd,
  paragraphs,
  countTables,
  countLists,
  humannessScore,
  extractDigestFromDraft,
  ensureDigest,
  reviewContent,
  scoreTopic,
  AI_PHRASES,
};
