"use strict";

/**
 * 公众号内容流水线（选题 → Brief → 稿 → 审稿 → 排版 → 发布 → 跟踪 → 复盘）。
 *
 * 这一段的价值不在「能调接口」，而在**顺序不可跳过**：
 *   · 没有可回链证据的题，进不了 Brief；
 *   · 稿子改过一个字，上一次审稿就作废（按内容 hash 绑定）；
 *   · 审稿 blocker 没清零，发布接口根本拿不到 payload；
 *   · 发布成不成功只认微信返回的 media_id / publish_id，不认本地「我觉得发了」。
 *
 * 数据全落 <dataRoot>/wechat-mp/，人读的镜像由 `export` 写进
 * docs/wechat-content/。状态与运维口径只有一份，避免两边各说各话。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const STAGES = ["topic", "brief", "draft", "review", "design", "publish", "track", "retro"];

/** 标题/正文里的硬红线。命中即 blocker：这些不是文风问题，是会被限流或违反广告法。 */
const BANNED_TITLE_WORDS = ["震惊", "速看", "必看", "惊呆", "紧急通知", "删前速看", "史上最", "全网最"];
const BANNED_ABSOLUTE = ["100%", "百分之百", "最便宜", "最好用", "第一名", "唯一", "绝对", "永久免费", "包治", "万能"];
const CTA_PATTERNS = [/选\s*A\s*\/\s*B/i, /A\s*还是\s*B/, /回复\s*A/, /扣\s*1/, /选\s*[ABC]\b/, /^\s*\*{0,2}A\*{0,2}[.．、:：)）]\s*(?:先|再|把|给|用|写|跑|改|查|补|砍|发|回|选|做|看|试|停|加|删|换|列|标|挂|关|挪|重跑|挑|拆|合|移|调|存|留|统计|整理)[^\n]{8,}[\s\S]{0,240}?^\s*\*{0,2}B\*{0,2}[.．、:：)）]\s*(?:先|再|把|给|用|写|跑|改|查|补|砍|发|回|选|做|看|试|停|加|删|换|列|标|挂|关|挪|重跑|挑|拆|合|移|调|存|留|统计|整理)[^\n]{8,}/m];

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

function reviewContent({ title, body, meta }) {
  const blockers = [];
  const warns = [];
  const t = String(title || "").trim();
  const b = String(body || "");
  const chars = stripMd(b).replace(/\s/g, "").length;
  const paras = paragraphs(b);

  if (!t) blockers.push({ code: "title_missing", msg: "没有标题" });
  else {
    if (t.length > 32) blockers.push({ code: "title_too_long", msg: `标题 ${t.length} 字，超过 32 字` });
    else if (t.length > 24) warns.push({ code: "title_truncated", msg: `标题 ${t.length} 字，列表页约 24 字就截断` });
    const bad = BANNED_TITLE_WORDS.find((w) => t.includes(w));
    if (bad) blockers.push({ code: "title_clickbait", msg: `标题含诱导词「${bad}」` });
    if (!/\d/.test(t) && !/结果|结论|清单|对照|几步|个坑|判断|值不值|怎么/.test(t)) {
      warns.push({ code: "title_not_result", msg: "标题看不出读者能得到什么（没有数字/结果词）" });
    }
  }

  if (chars < 600) blockers.push({ code: "body_too_short", msg: `正文 ${chars} 字，低于 600 字撑不住一篇` });
  if (chars > 4000) warns.push({ code: "body_too_long", msg: `正文 ${chars} 字，公众号长文完读率会掉` });

  const head = paras.slice(0, 3);
  if (head.length && head.every((p) => stripMd(p).length > 120)) {
    blockers.push({ code: "lead_buried", msg: "前 3 段每段都超过 120 字，开头没给结论" });
  }

  const tables = countTables(b);
  const lists = countLists(b);
  if (!tables && lists < 4) {
    blockers.push({ code: "no_shareable", msg: "没有表格，清单也不足 4 条：缺少可截图转发的东西" });
  }

  const tail = b.slice(-320);
  if (!CTA_PATTERNS.some((re) => re.test(tail))) {
    blockers.push({ code: "no_ab_cta", msg: "文末没有 A/B 选择题（只有「你怎么看」不算）" });
  }

  const abs = BANNED_ABSOLUTE.find((w) => b.includes(w));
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
  if (!humanness.ok) {
    blockers.push({
      code: "humanness_low",
      msg: `人味分 ${humanness.score}/100（低于 70）${humanness.reasons.length ? "：" + humanness.reasons.slice(0, 3).join("、") : ""}`,
    });
  }

  return {
    ok: blockers.length === 0,
    blockers,
    warns,
    humanness,
    stats: { chars, paragraphs: paras.length, tables, lists },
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

function createWechatPipeline(opts = {}) {
  const dataRoot = opts.dataRoot;
  if (!dataRoot) throw new Error("wechat_pipeline: dataRoot 必填");
  const mp = opts.mp || null;
  const now = opts.now || (() => Date.now());
  const root = path.join(dataRoot, "wechat-mp");
  const articlesDir = path.join(root, "articles");
  const topicsFile = path.join(root, "topics.json");

  const readJson = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return fallback; }
  };
  const writeJson = (file, obj) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  };

  /* 目录名要能进 git、也能在 Finder 里看：全角标点、冒号、斜杠全部折成 - */
  const slug = (s) =>
    String(s || "")
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/[：，、；！？（）【】「」《》·…—～]+/g, "-")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "untitled";

  function articleDir(id) {
    return path.join(articlesDir, id);
  }
  function loadArticle(id) {
    const state = readJson(path.join(articleDir(id), "state.json"), null);
    if (!state) throw new Error("没有这篇：" + id);
    return state;
  }
  function saveArticle(state) {
    writeJson(path.join(articleDir(state.id), "state.json"), state);
    return state;
  }
  function readFileOr(id, name, fallback = "") {
    try { return fs.readFileSync(path.join(articleDir(id), name), "utf8"); } catch (_) { return fallback; }
  }
  function writeFile(id, name, content) {
    const dir = articleDir(id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }

  /* ---- 选题池 -------------------------------------------------------- */

  function addTopic(topic) {
    const list = readJson(topicsFile, []);
    const item = Object.assign(
      { id: "t" + now().toString(36), at: new Date(now()).toISOString() },
      topic,
    );
    item.score = scoreTopic(item).score;
    list.push(item);
    writeJson(topicsFile, list);
    return item;
  }
  function rankTopics() {
    const list = readJson(topicsFile, []).slice();
    return list
      .map((t) => Object.assign({}, t, { ranked: scoreTopic(t) }))
      .sort((a, b) => b.ranked.score - a.ranked.score);
  }

  /**
   * 选题立稿：选题池只负责「值不值得写」，立稿才建目录。
   * 同一条选题只立一次稿 —— 重复点不该在一天里长出两篇同名稿。
   */
  function promoteTopic(id, { title } = {}) {
    const list = readJson(topicsFile, []);
    const t = list.find((x) => x && x.id === id);
    if (!t) throw new Error("没有这个选题：" + id);
    if (t.article_id) return { ok: true, duplicate: true, article_id: t.article_id, topic: t };
    const art = newArticle({
      title: String(title || t.title || "").trim(),
      kind: t.kind || "",
      topicId: t.id,
      hook: t.hook || "",
    });
    t.article_id = art.id;
    t.promoted_at = new Date(now()).toISOString();
    writeJson(topicsFile, list);
    return { ok: true, article_id: art.id, topic: t };
  }

  /* ---- 建稿 / 阶段推进 ----------------------------------------------- */

  function newArticle({ title, kind, topicId, hook }) {
    const day = new Date(now()).toISOString().slice(0, 10).replace(/-/g, "");
    const id = day + "-" + slug(title);
    const dir = articleDir(id);
    if (fs.existsSync(path.join(dir, "state.json"))) throw new Error("今天已经有同标题的稿：" + id);
    const state = {
      id,
      title: String(title || "").trim(),
      kind: kind || "",
      topic_id: topicId || "",
      hook: hook || "",
      stage: "topic",
      created_at: new Date(now()).toISOString(),
      updated_at: new Date(now()).toISOString(),
      history: [{ at: new Date(now()).toISOString(), stage: "topic", note: "建立" }],
      evidence_policy: "每个数字要么带 [src:…]，要么标明来自后台/实测；否则写「未实测」",
    };
    fs.mkdirSync(dir, { recursive: true });
    saveArticle(state);
    return state;
  }

  /**
   * 内部推进：只允许往前，且一次可以跨阶段（落稿同时意味着 topic/brief 已过）。
   * 显式 `advance`（CLI 用）仍然严格 +1 —— 那条规则是给「人按流程走」用的。
   */
  function stampStage(id, stage, note) {
    const state = loadArticle(id);
    const fromIdx = STAGES.indexOf(state.stage);
    const toIdx = STAGES.indexOf(stage);
    if (toIdx <= fromIdx) return state;
    state.stage = stage;
    state.updated_at = new Date(now()).toISOString();
    state.history.push({ at: state.updated_at, stage, note: note || "自动推进" });
    return saveArticle(state);
  }

  function advance(id, stage, note) {
    if (!STAGES.includes(stage)) throw new Error("未知阶段：" + stage);
    const state = loadArticle(id);
    const fromIdx = STAGES.indexOf(state.stage);
    const toIdx = STAGES.indexOf(stage);
    if (toIdx > fromIdx + 1) {
      throw new Error(`不能跳过阶段：${state.stage} → ${stage}`);
    }
    /* 关键闸口：发布前必须有一份与当前稿子 hash 对得上的通过审稿。 */
    if (stage === "publish") {
      const review = readJson(path.join(articleDir(id), "review.json"), null);
      const draft = readFileOr(id, "draft.md", "");
      if (!review || !review.ok) throw new Error("审稿没通过，不能进发布阶段");
      if (review.draft_sha1 !== sha1(draft)) throw new Error("稿子在审稿后又改过，需要重新审");
    }
    state.stage = stage;
    state.updated_at = new Date(now()).toISOString();
    state.history.push({ at: state.updated_at, stage, note: note || "" });
    return saveArticle(state);
  }

  function saveDraft(id, markdown) {
    const state = loadArticle(id);
    writeFile(id, "draft.md", String(markdown || ""));
    /* 改稿即作废上一次审稿结论，避免拿旧 OK 去发新稿。
       但"作废"不等于"抹掉"：结论挪进 review-history/，出了问题还查得到，
       页面上也能说清"上一份审稿被哪次改稿作废了"，而不是凭空消失。 */
    const reviewFile = path.join(articleDir(id), "review.json");
    if (fs.existsSync(reviewFile)) {
      try {
        const histDir = path.join(articleDir(id), "review-history");
        fs.mkdirSync(histDir, { recursive: true });
        const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
        fs.renameSync(reviewFile, path.join(histDir, stamp + ".json"));
      } catch (_) {
        try { fs.unlinkSync(reviewFile); } catch (_e) { /* 已经不在 */ }
      }
    }
    state.updated_at = new Date(now()).toISOString();
    saveArticle(state);
    stampStage(id, "draft", "落稿");
    return { ok: true, sha1: sha1(markdown) };
  }

  /* ---- 审稿 ---------------------------------------------------------- */

  function reviewArticle(id) {
    const state = loadArticle(id);
    const body = readFileOr(id, "draft.md", "");
    const meta = readJson(path.join(articleDir(id), "meta.json"), {});
    const result = reviewContent({ title: state.title, body, meta });
    const record = Object.assign({}, result, {
      article_id: id,
      draft_sha1: sha1(body),
      at: new Date(now()).toISOString(),
    });
    writeJson(path.join(articleDir(id), "review.json"), record);
    stampStage(id, "review", result.ok ? "审稿通过" : "审稿有问题");
    return record;
  }

  /* ---- 排版 ---------------------------------------------------------- */

  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  /** 极简 markdown → 公众号可粘贴 HTML（内联样式，不用 class，微信会剥）。 */
  function renderHtml(id) {
    const body = readFileOr(id, "draft.md", "");
    const meta = readJson(path.join(articleDir(id), "meta.json"), {});
    const out = [];
    const lines = body.split(/\r?\n/);
    let i = 0;
    let inList = false;
    const flushList = () => { if (inList) { out.push("</ul>"); inList = false; } };
    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || "")) {
        flushList();
        const head = line.split("|").slice(1, -1).map((c) => c.trim());
        const rows = [];
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
          rows.push(lines[i].split("|").slice(1, -1).map((c) => c.trim()));
          i += 1;
        }
        out.push(
          '<section style="overflow-x:auto;margin:18px 0"><table style="border-collapse:collapse;width:100%;font-size:14px">',
          "<thead><tr>",
          head.map((h) => `<th style="border:1px solid #e6e6e6;padding:8px;background:#fafafa;text-align:left">${escapeHtml(h)}</th>`).join(""),
          "</tr></thead><tbody>",
          rows.map((r) => "<tr>" + r.map((c) => `<td style="border:1px solid #e6e6e6;padding:8px;vertical-align:top">${escapeHtml(c)}</td>`).join("") + "</tr>").join(""),
          "</tbody></table></section>",
        );
        continue;
      }
      const h = line.match(/^(#{1,3})\s+(.*)$/);
      if (h) {
        flushList();
        const size = h[1].length === 1 ? 20 : h[1].length === 2 ? 18 : 16;
        out.push(`<h${h[1].length} style="font-size:${size}px;line-height:1.5;margin:26px 0 12px;font-weight:700">${escapeHtml(h[2])}</h${h[1].length}>`);
        i += 1;
        continue;
      }
      const li = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.*)$/);
      if (li) {
        if (!inList) { out.push('<ul style="padding-left:20px;margin:12px 0">'); inList = true; }
        out.push(`<li style="margin:6px 0;line-height:1.75">${escapeHtml(li[1])}</li>`);
        i += 1;
        continue;
      }
      if (!line.trim()) { flushList(); i += 1; continue; }
      flushList();
      out.push(`<p style="margin:14px 0;line-height:1.85;font-size:16px;color:#2b2b2b">${escapeHtml(line)}</p>`);
      i += 1;
    }
    flushList();
    const html = out.join("\n");
    writeFile(id, "article.html", html);
    writeJson(path.join(articleDir(id), "meta.json"), Object.assign({}, meta, {
      title: loadArticle(id).title,
      digest: meta.digest || stripMd(body).slice(0, 60),
      updated_at: new Date(now()).toISOString(),
    }));
    stampStage(id, "design", "排版完成");
    return { ok: true, html, bytes: Buffer.byteLength(html) };
  }

  /**
   * 人工放行：机器审稿有 blocker 时，人可以把结论翻成「通过」，但必须带
   * 一条写清楚「为什么可以发」的理由，并且绑定**当前这份草稿**的 sha1。
   *
   * 为什么不让前端直接把 review.json 改掉：那样「谁放的、凭什么放的」永远
   * 查不到；改稿以后也没人保证旧结论失效。这里写的记录和机器审稿同构，
   * 额外带 `overridden / by / reason / auto_ok / blockers`，页面与周复盘都
   * 能看出这篇是「人拍的板」，而不是机器判过。
   */
  function overrideReview(id, { reason, draft_sha1, by } = {}) {
    const state = loadArticle(id);
    const body = readFileOr(id, "draft.md", "");
    const text = String(reason || "").trim();
    if (!body.trim()) return { ok: false, code: "no_draft", hint: "还没有草稿，没什么可放行的" };
    if (text.length < 10) {
      return { ok: false, code: "reason_required", hint: "请写清为什么可以发（至少 10 个字），这条会进审稿记录" };
    }
    const sha = sha1(body);
    if (draft_sha1 && String(draft_sha1) !== sha) {
      return { ok: false, code: "stale_draft", hint: "稿子刚改过：先刷新详情，再对当前版本放行" };
    }
    const meta = readJson(path.join(articleDir(id), "meta.json"), {});
    const auto = reviewContent({ title: state.title, body, meta });
    const record = Object.assign({}, auto, {
      ok: true,
      overridden: true,
      by: String(by || "human"),
      reason: text,
      auto_ok: auto.ok,
      article_id: id,
      draft_sha1: sha,
      at: new Date(now()).toISOString(),
    });
    /* 旧的机器结论不丢：挪进 review-history，和「改稿作废」同一条路径。 */
    const reviewFile = path.join(articleDir(id), "review.json");
    if (fs.existsSync(reviewFile)) {
      try {
        const histDir = path.join(articleDir(id), "review-history");
        fs.mkdirSync(histDir, { recursive: true });
        const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
        fs.renameSync(reviewFile, path.join(histDir, stamp + ".json"));
      } catch (_) {
        try { fs.unlinkSync(reviewFile); } catch (_e) { /* 已经不在 */ }
      }
    }
    writeJson(reviewFile, record);
    /* stampStage 同阶段是 no-op，但「谁放了行」必须进阶段历史：
       否则详情页的时间线看起来像什么都没发生。 */
    const note = "人工放行：" + text.slice(0, 40);
    if (STAGES.indexOf(state.stage) >= STAGES.indexOf("review")) {
      state.updated_at = new Date(now()).toISOString();
      state.history.push({ at: state.updated_at, stage: "review", note });
      saveArticle(state);
    } else {
      stampStage(id, "review", note);
    }
    return {
      ok: true,
      review: record,
      blocked_by: auto.ok ? [] : auto.blockers.map((b) => b.code),
      hint: auto.ok ? "机器审稿本来就过；这条记录保留人工确认" : "已放行，但 blocker 仍记在案",
    };
  }

  /* ---- 发布 ---------------------------------------------------------- */

  function draftPayload(id) {
    const state = loadArticle(id);
    const html = readFileOr(id, "article.html", "");
    if (!html) throw new Error("还没排版：先跑 design");
    const meta = readJson(path.join(articleDir(id), "meta.json"), {});
    return {
      title: state.title,
      author: meta.author || "",
      digest: meta.digest || stripMd(readFileOr(id, "draft.md", "")).slice(0, 60),
      content: html,
      content_source_url: meta.source_url || "",
      thumb_media_id: meta.thumb_media_id || "",
      need_open_comment: 1,
      only_fans_can_comment: 0,
    };
  }

  /**
   * 只发草稿。真正群发（freepublish）必须另调 goLive，且要 confirm 显式确认 ——
   * 公众号发出去不能撤回，这一刀必须由人落。
   */
  async function publishDraft(id) {
    const review = readJson(path.join(articleDir(id), "review.json"), null);
    const draft = readFileOr(id, "draft.md", "");
    if (!review || !review.ok) return { ok: false, code: "review_blocked", hint: "审稿没通过" };
    if (review.draft_sha1 !== sha1(draft)) return { ok: false, code: "stale_review", hint: "稿子改过，重新审一次" };
    if (!mp) return { ok: false, code: "no_client", hint: "没挂公众号客户端" };
    const payload = draftPayload(id);
    if (!payload.thumb_media_id) {
      /* 干跑模式没有素材库，也就永远拿不到真 media_id。这时允许一个显式
         标注的占位值，让「推进 → 草稿箱」这条本地链路能走完；请求本身不会
         发出，返回值仍然 dry_run:true / media_id:""，不冒充已上传。 */
      let caps = null;
      try { caps = await mp.capabilities(); } catch (_) { caps = null; }
      if (caps && caps.dry_run) payload.thumb_media_id = "DRY_RUN_COVER";
      else return { ok: false, code: "no_thumb", hint: "草稿必须带封面素材：先上传封面，把 thumb_media_id 写进 meta.json" };
    }
    const r = await mp.draftAdd([payload]);
    if (r.ok && !r.dry_run) {
      writeJson(path.join(articleDir(id), "publish.json"), {
        mode: "draft",
        media_id: r.media_id,
        at: new Date(now()).toISOString(),
      });
      stampStage(id, "publish", "草稿已进公众号草稿箱");
    }
    return r;
  }

  async function goLive(id, { confirm } = {}) {
    if (confirm !== true) {
      return { ok: false, code: "need_confirm", hint: "群发不可撤回：确认后才调 freepublish/submit" };
    }
    const pub = readJson(path.join(articleDir(id), "publish.json"), {});
    if (!pub.media_id) return { ok: false, code: "no_draft", hint: "先 publishDraft 拿到 media_id" };
    if (!mp) return { ok: false, code: "no_client", hint: "没挂公众号客户端" };
    const r = await mp.freepublishSubmit(pub.media_id);
    if (r.ok && !r.dry_run) {
      writeJson(path.join(articleDir(id), "publish.json"), Object.assign({}, pub, {
        publish_id: r.publish_id,
        live_at: new Date(now()).toISOString(),
      }));
    }
    return r;
  }

  /* ---- 跟踪 / 复盘 --------------------------------------------------- */

  const DEFAULT_TARGETS = { read48: 300, share_rate: 0.02, new_followers: 2, comments: 3 };

  function recordMetrics(id, metrics) {
    const prev = readJson(path.join(articleDir(id), "metrics.json"), { samples: [] });
    const sample = Object.assign({ at: new Date(now()).toISOString() }, metrics);
    prev.samples.push(sample);
    writeJson(path.join(articleDir(id), "metrics.json"), prev);
    stampStage(id, "track", "开始记录数据");
    return { ok: true, samples: prev.samples.length };
  }

  function evaluate(id, targets) {
    const goal = Object.assign({}, DEFAULT_TARGETS, targets || {});
    const m = readJson(path.join(articleDir(id), "metrics.json"), { samples: [] });
    const last = m.samples[m.samples.length - 1];
    if (!last) return { ok: false, code: "no_metrics", hint: "还没数据" };
    const read = Number(last.read) || 0;
    const share = Number(last.share) || 0;
    const rate = read > 0 ? share / read : 0;
    const checks = [
      { key: "read48", got: read, want: goal.read48, pass: read >= goal.read48 },
      { key: "share_rate", got: Number(rate.toFixed(4)), want: goal.share_rate, pass: rate >= goal.share_rate },
      { key: "new_followers", got: Number(last.new_followers) || 0, want: goal.new_followers, pass: (Number(last.new_followers) || 0) >= goal.new_followers },
      { key: "comments", got: Number(last.comment) || 0, want: goal.comments, pass: (Number(last.comment) || 0) >= goal.comments },
    ];
    return { ok: true, passed: checks.filter((c) => c.pass).length, total: checks.length, checks, targets: goal };
  }

  function listArticles() {
    let dirs = [];
    try { dirs = fs.readdirSync(articlesDir); } catch (_) { return []; }
    return dirs
      .map((d) => readJson(path.join(articlesDir, d, "state.json"), null))
      .filter(Boolean)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  /**
   * 本周漏斗：选题 → 成稿 → 审稿通过 → 发布，再加一条阅读中位数。
   *
   * 为什么按**文章**算而不是按阶段名算：阶段是当前状态，稿子发出去以后
   * 会停在 track/retro，拿阶段名做分子会把「发过的」从「成稿」里漏掉。
   * 所以四个数都是对同一批「本周新建的稿」逐篇判定，只增不减 —— 这样
   * 任何一步的转化率才有意义。
   */
  function funnel({ days = 7 } = {}) {
    /* 0 是合法输入（夹到 1 天），不能用 `|| 7` 把 0 当没传。 */
    const raw = days === undefined || days === null || days === "" ? 7 : Number(days);
    const span = Number.isFinite(raw) ? Math.max(1, Math.min(90, Math.round(raw))) : 7;
    const end = now();
    const start = end - span * 86400000;
    const iso = (ms) => new Date(ms).toISOString();
    const arts = listArticles().filter((a) => {
      const t = Date.parse(a.created_at || "");
      return Number.isFinite(t) && t >= start && t <= end;
    });
    const topics = readJson(topicsFile, []).filter((t) => {
      const at = Date.parse(t.at || t.created_at || "");
      return Number.isFinite(at) && at >= start && at <= end;
    });
    let drafts = 0;
    let reviews = 0;
    let stale = 0;
    let publishes = 0;
    const reads = [];
    for (const a of arts) {
      const dir = articleDir(a.id);
      let body = "";
      try {
        body = fs.readFileSync(path.join(dir, "draft.md"), "utf8");
      } catch (_) {
        body = "";
      }
      const hasDraft = body.trim().length >= 200;
      if (hasDraft) drafts += 1;
      const review = readJson(path.join(dir, "review.json"), null);
      const fresh = Boolean(review && review.ok === true && hasDraft && review.draft_sha1 === sha1(body));
      if (fresh) reviews += 1;
      else if (review && review.ok === true) stale += 1;
      const m = readJson(path.join(dir, "metrics.json"), { samples: [] });
      const last = (m.samples || [])[m.samples && m.samples.length - 1] || {};
      const read = Number(last.read) || 0;
      if (read > 0) reads.push(read);
      if (read > 0 || a.stage === "track" || a.stage === "retro") publishes += 1;
    }
    const sorted = reads.slice().sort((a, b) => a - b);
    const median = sorted.length
      ? sorted.length % 2
        ? sorted[(sorted.length - 1) / 2]
        : Math.round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2)
      : 0;
    const steps = [
      { key: "topic", label: "选题", n: arts.length },
      { key: "draft", label: "成稿", n: drafts },
      { key: "review", label: "审稿过", n: reviews },
      { key: "publish", label: "已发布", n: publishes },
    ].map((row, i, all) => ({
      ...row,
      /* 相对上一段的转化率；第一段是基准，不回 100% 这种假数。 */
      rate: i === 0 ? null : all[i - 1].n ? Number(((row.n / all[i - 1].n) * 100).toFixed(0)) : null,
    }));
    return {
      ok: true,
      window: { from: iso(start), to: iso(end), days: span },
      steps,
      articles: arts.length,
      topics_pool: topics.length,
      stale_reviews: stale,
      reads: { n: reads.length, median, max: sorted.length ? sorted[sorted.length - 1] : 0 },
      summary: arts.length
        ? `${span} 天 ${arts.length} 篇：成稿 ${drafts}、审稿过 ${reviews}、发布 ${publishes}` +
          (reads.length ? `，阅读中位数 ${median}` : "，还没有阅读数据")
        : `${span} 天还没有新稿`,
    };
  }

  /** 周复盘：把「哪类稿有效」落成下一批的约束，而不是一堆感慨。 */
  function weeklyReport({ from, to, extra_constraints } = {}) {
    const all = listArticles().filter((a) => {
      const day = String(a.created_at || "").slice(0, 10);
      return (!from || day >= from) && (!to || day <= to);
    });
    const rows = all.map((a) => {
      const m = readJson(path.join(articleDir(a.id), "metrics.json"), { samples: [] });
      const last = m.samples[m.samples.length - 1] || {};
      return {
        id: a.id, title: a.title, kind: a.kind, stage: a.stage,
        read: Number(last.read) || 0,
        share: Number(last.share) || 0,
        comment: Number(last.comment) || 0,
        followers: Number(last.new_followers) || 0,
      };
    });
    /* 「已发布」以有没有数据样本为准：阶段可能还停在 publish（数据没回），
       也可能停在 track。用阶段名判断会把「发了但没回传」算成没发。 */
    const published = rows.filter((r) => r.read > 0 || r.stage === "track" || r.stage === "retro");
    const sorted = published.slice().sort((a, b) => b.read - a.read);
    const byKind = {};
    for (const r of published) {
      const k = r.kind || "未分类";
      byKind[k] = byKind[k] || { n: 0, read: 0 };
      byKind[k].n += 1;
      byKind[k].read += r.read;
    }
    const constraints = [];
    const top = sorted[0];
    const bottom = sorted[sorted.length - 1];
    if (top && bottom && top.read > 0 && bottom.read * 3 < top.read) {
      constraints.push(`同批次最高 ${top.read} 与最低 ${bottom.read} 差 3 倍以上：下一批先看「${top.title}」的钩子与截图，不复制题材。`);
    }
    for (const [k, v] of Object.entries(byKind)) {
      const avg = v.n ? Math.round(v.read / v.n) : 0;
      if (avg < 100 && v.n >= 2) constraints.push(`「${k}」类平均 ${avg} 阅读：下一批同类不超过 1 篇。`);
    }
    if (published.every((r) => r.comment === 0)) constraints.push("留言全为 0：每篇文末必须留 A/B 选择题，并在下一篇回应上一轮投票。");
    /* 外部约束（例如对标信号）由调用方给：pipeline 不认识信号库，
       但报告必须把这条也印进 markdown，不能只活在返回值里。 */
    for (const c of Array.isArray(extra_constraints) ? extra_constraints : []) {
      const line = String(c || "").trim();
      if (line && !constraints.includes(line)) constraints.push(line);
    }
    return {
      window: { from: from || null, to: to || null },
      articles: rows.length, published: published.length,
      top: top || null, bottom: bottom || null,
      by_kind: byKind, constraints,
      markdown: renderReportMarkdown({ rows, sorted, byKind, constraints, from, to }),
    };
  }

  function renderReportMarkdown({ rows, sorted, byKind, constraints, from, to }) {
    const lines = [];
    lines.push(`# 周复盘 ${from || ""}${to ? " ~ " + to : ""}`.trim());
    lines.push("");
    lines.push(`共 ${rows.length} 篇，其中已拿到数据 ${rows.filter((r) => r.read > 0).length} 篇。`);
    lines.push("");
    if (sorted.length) {
      lines.push("| 文章 | 类型 | 阅读 | 分享 | 留言 | 新增关注 |");
      lines.push("|---|---|---:|---:|---:|---:|");
      for (const r of sorted) {
        lines.push(`| ${r.title} | ${r.kind || "-"} | ${r.read} | ${r.share} | ${r.comment} | ${r.followers} |`);
      }
      lines.push("");
    }
    lines.push("## 下一批约束");
    lines.push("");
    if (!constraints.length) lines.push("- 数据不足，不硬下结论；先补两篇进入跟踪再复盘。");
    for (const c of constraints) lines.push("- " + c);
    lines.push("");
    return lines.join("\n");
  }

  return {
    STAGES,
    paths: { root, articlesDir, topicsFile },
    addTopic,
    rankTopics,
    promoteTopic,
    newArticle,
    advance,
    stampStage,
    saveDraft,
    reviewArticle,
    overrideReview,
    renderHtml,
    draftPayload,
    publishDraft,
    goLive,
    recordMetrics,
    evaluate,
    listArticles,
    funnel,
    loadArticle,
    readFileOr,
    writeFile,
    weeklyReport,
    DEFAULT_TARGETS,
  };
}

module.exports = {
  createWechatPipeline,
  reviewContent,
  humannessScore,
  scoreTopic,
  STAGES,
  BANNED_TITLE_WORDS,
  BANNED_ABSOLUTE,
};
