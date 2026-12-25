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
const {
  isInDraftBoxForHuman,
  isRemovedFromDraftBox,
} = require("./wechat_draft_box");
/* 「这篇在后台长什么样」的判据：与 `scripts/publish_readiness.js` 同一份。 */
const { judgeNewsItem, plainText: facePlainText } = require("./wechat_face");
/* 「发出去的那条链接」是不是这一篇：标题 + 正文样本两处对得上才算。 */
const wechatLink = require("./wechat_link");
const { firstHit: dedupHit } = require("./topic_dedup");

const STAGES = ["topic", "brief", "draft", "review", "design", "publish", "track", "retro"];

const {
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
} = require("./wechat_review");
const { boardSafeRow } = require("./wechat_human_board");
const wip = require("./wechat_wip");
const { isReadyRecord, inspectArticle: inspectReadiness } = require("./wechat_readiness");

/* 摘要从正文重算：只跳标题/图/表格/列表/引用，取第一段人话的第一句。
   放在模块作用域：CLI 的 drafts --fix 也要用同一份规则，不能有两套。 */
const DIGEST_SKIP = /^(#{1,6}\s|!\[|\||>|([-*+]|\d+\.)\s)/;
/* 「数据来源：…」「口径：…」是脚注，不是导语。
   以前的规则只跳过标题/图/表格，于是列表页摘要变成
   「数据来源：本机 data/goals/goals.json、harness/reports…」——读者不会点这个。
   摘要必须是**这篇文章在讲什么**，不是它引用了什么。 */
const DIGEST_META_PREFIX = /^(数据来源|数据口径|来源|口径|说明|注|备注|引用|参考)[:：]/;
/* 「先说结论：…」这层壳要剥掉、但后面的正文要留——它不是脚注，是导语。
   剥标签和丢整行是两件事，别混成一个正则。 */
const DIGEST_LEADIN = /^(先说结论|结论先说|结论|一句话|摘要|导语)[:：\s]+/;

function autoDigest(body) {
  const raw = String(body || "");
  let picked = "";
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || DIGEST_SKIP.test(t) || DIGEST_META_PREFIX.test(t)) continue;
    /* 顺序：剥「先说结论：」这层壳 → 压空白 → 去掉中文标点前的空格
       （`**选题**` 这类强调被 stripMd 去掉后会留下「是 选题 。」这种洞）。 */
    const clean = stripMd(t)
      .replace(DIGEST_LEADIN, "")
      .replace(/\s+/g, " ")
      .replace(/\s+([，。！？；：、」』）])/g, "$1")
      .replace(/([「『（])\s+/g, "$1")
      /* `**选题**` 被去掉标记后会在汉字之间留一个空格：中文里汉字之间不该有空格。 */
      .replace(/([\u4e00-\u9fa5])\s+([\u4e00-\u9fa5])/g, "$1$2")
      .trim();
    if (clean.length >= 16) {
      picked = clean;
      break;
    }
  }
  if (!picked) picked = stripMd(raw).replace(/\s+/g, " ").trim();
  if (!picked) return "";
  /* 按句末收口：60 字内能断句就断句，否则硬切并标省略号。 */
  const limit = 60;
  if (picked.length <= limit) return picked;
  const head = picked.slice(0, limit);
  const lastStop = Math.max(
    head.lastIndexOf("。"),
    head.lastIndexOf("！"),
    head.lastIndexOf("？"),
    head.lastIndexOf("；"),
  );
  if (lastStop >= 24) return head.slice(0, lastStop + 1);
  return head.slice(0, limit - 1).replace(/[，、,;；:：\s]+$/, "") + "…";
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

  /**
   * 入池：一条选题进来先跟「池里的题 + 已经立过的稿」比一遍。
   * 撞上了照样入池（也许人就是要换个角度），但**必须带上证据说明撞了谁**，
   * 下游立稿时才有东西可拦，而不是等人翻开草稿箱才发现同一件事写了两遍。
   */
  function addTopic(topic) {
    const list = readJson(topicsFile, []);
    const item = Object.assign(
      { id: "t" + now().toString(36), at: new Date(now()).toISOString() },
      topic,
    );
    const pool = list.map((t) => ({ id: t.id, title: t.title, evidence: t.evidence }));
    for (const a of listArticles()) pool.push({ id: a.id, title: a.title });
    const hit = dedupHit(item, pool);
    if (hit) {
      item.dup_of = hit.hit.id;
      item.dup_of_title = hit.hit.title;
      item.dup_reason = hit.why;
    }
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

  function newArticle({ title, kind, topicId, hook, form, allow_dup }) {
    const day = new Date(now()).toISOString().slice(0, 10).replace(/-/g, "");
    const id = day + "-" + slug(title);
    const dir = articleDir(id);
    if (fs.existsSync(path.join(dir, "state.json"))) throw new Error("今天已经有同标题的稿：" + id);
    /* 立稿前跟已有稿比一遍：同一天两篇同名会撞目录，跨天的同一选题没人拦。
       真要写第二版（比如换个角度重写），传 allow_dup:true —— 让「我知道它撞了」是显式动作。 */
    if (!allow_dup) {
      const hit = dedupHit({ title }, listArticles());
      if (hit) {
        throw new Error("这篇跟已有稿《" + hit.hit.title + "》是同一个选题（" + hit.why
          + "）；换个角度重写请传 allow_dup:true");
      }
    }
    /* Bot 建稿时常常只传标题 + topic_id，忘了带 kind；体裁落在选题上，
       这里从选题兜底继承，别让封面和内容视图把「实测」稿当成无体裁。 */
    let effKind = String(kind || "").trim();
    let topicHit = null;
    if (topicId) {
      const topics = readJson(topicsFile, []);
      topicHit = topics.find((x) => x && x.id === topicId) || null;
      if (!effKind && topicHit) effKind = String(topicHit.kind || "").trim();
    }
    const state = {
      id,
      title: String(title || "").trim(),
      kind: effKind,
      /* form = essay（长文，默认）| card（图卡体：一张结构图 + 极短引导） */
      form: String(form || "essay") === "card" ? "card" : "essay",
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
    if (topicHit) {
      const topics = readJson(topicsFile, []);
      const hit = topics.find((x) => x && x.id === topicId);
      if (hit) {
        hit.article_id = id;
        hit.promoted_at = new Date(now()).toISOString();
        writeJson(topicsFile, topics);
      }
    }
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

  /* 改标题：目录 id 不动，只改 state/meta；旧审稿作废（标题进审稿闸口）。 */
  function setTitle(id, title) {
    const next = String(title || "").trim();
    if (!next) return { ok: false, code: "title_missing", hint: "标题不能空" };
    if ([...next].length > 32) return { ok: false, code: "title_too_long", hint: "标题超过 32 字" };
    const state = loadArticle(id);
    const prev = String(state.title || "");
    state.title = next;
    state.updated_at = new Date(now()).toISOString();
    saveArticle(state);
    const metaPath = path.join(articleDir(id), "meta.json");
    const meta = readJson(metaPath, {});
    meta.title = next;
    writeJson(metaPath, meta);
    const reviewFile = path.join(articleDir(id), "review.json");
    if (fs.existsSync(reviewFile)) {
      try {
        const histDir = path.join(articleDir(id), "review-history");
        fs.mkdirSync(histDir, { recursive: true });
        const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
        fs.renameSync(reviewFile, path.join(histDir, stamp + ".json"));
      } catch (_) {
        try { fs.unlinkSync(reviewFile); } catch (_e) { /* ignore */ }
      }
    }
    return { ok: true, id, title: next, previous: prev };
  }

  /* ---- 审稿 ---------------------------------------------------------- */

  function reviewArticle(id) {
    const state = loadArticle(id);
    const body = readFileOr(id, "draft.md", "");
    const metaPath = path.join(articleDir(id), "meta.json");
    const ensured = ensureDigest(readJson(metaPath, {}), body);
    if (ensured.filled) writeJson(metaPath, ensured.meta);
    const result = reviewContent({
      title: state.title,
      body,
      meta: Object.assign({}, ensured.meta, { form: state.form || ensured.meta.form || "essay" }),
    });
    const record = Object.assign({}, result, {
      article_id: id,
      draft_sha1: sha1(body),
      at: new Date(now()).toISOString(),
      digest_filled: ensured.filled || undefined,
    });
    writeJson(path.join(articleDir(id), "review.json"), record);
    stampStage(id, "review", result.ok ? "审稿通过" : "审稿有问题");
    return record;
  }

  /* ---- 排版 ---------------------------------------------------------- */

  /* 摘要（列表页那两行字）以前是 `stripMd(body).slice(0, 60)`：
     正文第一行是「## 先说结论」，剥掉井号后摘要就变成
     「 先说结论 草稿箱里堆着 9 篇…」—— 前面带空格、拿小标题当正文、
     还在句子中间被切一刀。这不是排版细节，是读者在列表页看到的第一句话。
     规则：跳过标题/图/表格/列表/引用行，取第一段人话的第一句，
     按句末标点收口，超长才省略。 */


  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function inlineHtml(s) {
    return escapeHtml(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }

  function resolveLocalImage(id, src) {
    const raw = String(src || "").trim();
    if (!raw || /^https?:\/\//.test(raw)) return "";
    const candidates = [];
    if (path.isAbsolute(raw)) candidates.push(raw);
    candidates.push(path.resolve(articleDir(id), raw));
    candidates.push(path.join(articleDir(id), "cards", path.basename(raw)));
    candidates.push(path.join(root, "cards", path.basename(raw)));
    return candidates.find((p) => fs.existsSync(p)) || "";
  }

  /** 极简 markdown → 公众号可粘贴 HTML（内联样式，不用 class，微信会剥）。 */
  function renderHtml(id) {
    const body = readFileOr(id, "draft.md", "");
    const meta = readJson(path.join(articleDir(id), "meta.json"), {});
    const out = [];
    /* 首图是稿子包的一部分，不是正文的一部分：cards/cover-01.png 在、而正文没引用它时，
       排到最前面。否则读者点开是一屏纯文字，`publish_readiness` 也判「正文一张图都没有」——
       那条判据查的是 article.html 里的 <img>，不是 cards/ 目录里有几个文件。
       只动 article.html、不碰 draft.md：改正文会作废审稿结论（review.draft_sha1）。 */
    const coverFile = path.join(articleDir(id), "cards", "cover-01.png");
    const coverInBody = /cover-01\.png/.test(body);
    if (!coverInBody && fs.existsSync(coverFile)) {
      out.push(
        `<p style="margin:0 0 20px"><img data-local="${escapeHtml(coverFile)}" alt="封面" style="width:100%;height:auto;display:block" /></p>`,
      );
    }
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
          head.map((h) => `<th style="border:1px solid #e6e6e6;padding:8px;background:#fafafa;text-align:left">${inlineHtml(h)}</th>`).join(""),
          "</tr></thead><tbody>",
          rows.map((r) => "<tr>" + r.map((c) => `<td style="border:1px solid #e6e6e6;padding:8px;vertical-align:top">${inlineHtml(c)}</td>`).join("") + "</tr>").join(""),
          "</tbody></table></section>",
        );
        continue;
      }
      const h = line.match(/^(#{1,3})\s+(.*)$/);
      if (h) {
        flushList();
        const size = h[1].length === 1 ? 20 : h[1].length === 2 ? 18 : 16;
        out.push(`<h${h[1].length} style="font-size:${size}px;line-height:1.5;margin:26px 0 12px;font-weight:700">${inlineHtml(h[2])}</h${h[1].length}>`);
        i += 1;
        continue;
      }
      const li = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.*)$/);
      if (li) {
        if (!inList) { out.push('<ul style="padding-left:20px;margin:12px 0">'); inList = true; }
        out.push(`<li style="margin:6px 0;line-height:1.75">${inlineHtml(li[1])}</li>`);
        i += 1;
        continue;
      }
      if (!line.trim() || /^\s*-{3,}\s*$/.test(line)) { flushList(); i += 1; continue; }
      const img = line.match(/^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/);
      if (img) {
        flushList();
        const local = resolveLocalImage(id, img[2]);
        const alt = inlineHtml(img[1]);
        if (local) {
          out.push(`<p style="margin:18px 0"><img data-local="${escapeHtml(local)}" alt="${alt}" style="width:100%;height:auto;display:block" /></p>`);
        } else if (/^https?:\/\//.test(img[2].trim())) {
          out.push(`<p style="margin:18px 0"><img src="${escapeHtml(img[2].trim())}" alt="${alt}" style="width:100%;height:auto;display:block" /></p>`);
        } else {
          out.push(`<p style="margin:14px 0;line-height:1.85;font-size:16px;color:#2b2b2b">${inlineHtml(line)}</p>`);
        }
        i += 1;
        continue;
      }
      flushList();
      out.push(`<p style="margin:14px 0;line-height:1.85;font-size:16px;color:#2b2b2b">${inlineHtml(line)}</p>`);
      i += 1;
    }
    flushList();
    const html = out.join("\n");
    writeFile(id, "article.html", html);
    writeJson(path.join(articleDir(id), "meta.json"), Object.assign({}, meta, {
      title: loadArticle(id).title,
      digest: meta.digest || autoDigest(body),
      updated_at: new Date(now()).toISOString(),
    }));
    stampStage(id, "design", "排版完成");
    return { ok: true, html, bytes: Buffer.byteLength(html), cover_added: !coverInBody && fs.existsSync(coverFile) };
  }

  /**
   * 排版 + 保证有首图。
   *
   * 为什么不让「design」只出一份纯文字 html：`publish_readiness` 的第一条就是
   * 「正文一张图都没有」，而 long 体稿天生没有图——于是每篇都得有人临时做一张图，
   * 这一步卡住就等于 Bot 推不到「可发」。这里把「没有图就自己出一张」收进设计阶段：
   * 有图不动、没图才渲封面（离线 headless，不联网）。
   */
  function ensureLeadImage(id) {
    const first = renderHtml(id);
    if (/<img\b/.test(first.html)) return Object.assign({}, first, { cover_generated: false });
    let cover = require("./wechat_cover");
    const made = cover.renderCover({ dir: articleDir(id) });
    if (!made.ok && made.code !== "cover_exists") {
      return Object.assign({}, first, { cover_generated: false, cover_error: made.code, cover_hint: made.hint });
    }
    const second = renderHtml(id);
    return Object.assign({}, second, {
      cover_generated: made.ok === true,
      cover_path: made.path || "",
      cover_size: made.ok ? made.w + "×" + made.h : "",
    });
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
      digest: meta.digest || autoDigest(readFileOr(id, "draft.md", "")),
      content: html,
      content_source_url: meta.source_url || "",
      thumb_media_id: meta.thumb_media_id || "",
      need_open_comment: 1,
      only_fans_can_comment: 0,
    };
  }

  /* 排版时本地图先记 data-local。进草稿箱前换成微信图文 URL，否则正文里看不到图。 */
  async function inlineContentImages(html) {
    const re = /data-local="([^"]+)"/g;
    const files = [];
    let m;
    while ((m = re.exec(html))) {
      if (!files.includes(m[1])) files.push(m[1]);
    }
    if (!files.length) return { ok: true, html };
    let dry = false;
    try {
      const caps = mp && (await mp.capabilities());
      dry = Boolean(caps && caps.dry_run);
    } catch (_) {
      dry = false;
    }
    if (dry || !mp || typeof mp.uploadContentImage !== "function") return { ok: true, html };
    let out = html;
    for (const file of files) {
      const up = await mp.uploadContentImage(file);
      if (!up || !up.ok || !up.url) {
        return {
          ok: false,
          code: "image_upload",
          hint: (up && (up.hint || up.errmsg)) || "正文图上传失败：" + path.basename(file),
        };
      }
      out = out.split(`data-local="${file}"`).join(`src="${up.url}"`);
    }
    return { ok: true, html: out };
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
    const inlined = await inlineContentImages(payload.content);
    if (!inlined.ok) return inlined;
    payload.content = inlined.html;
    writeFile(id, "article.html", inlined.html);
    if (!payload.thumb_media_id) {
      /* 干跑模式没有素材库，也就永远拿不到真 media_id。这时允许一个显式
         标注的占位值，让「推进 → 草稿箱」这条本地链路能走完；请求本身不会
         发出，返回值仍然 dry_run:true / media_id:""，不冒充已上传。 */
      let caps = null;
      try { caps = await mp.capabilities(); } catch (_) { caps = null; }
      if (caps && caps.dry_run) payload.thumb_media_id = "DRY_RUN_COVER";
      else return { ok: false, code: "no_thumb", hint: "草稿必须带封面素材：先上传封面，把 thumb_media_id 写进 meta.json" };
    }
    const existing = readJson(path.join(articleDir(id), "publish.json"), null);
    const existingId = existing && existing.media_id && existing.mode !== "live" ? existing.media_id : "";
    const r = existingId && typeof mp.draftUpdate === "function"
      ? await mp.draftUpdate(existingId, payload)
      : await mp.draftAdd([payload]);
    if (r.ok && !r.dry_run) {
      writeJson(path.join(articleDir(id), "publish.json"), {
        mode: "draft",
        media_id: r.media_id,
        at: new Date(now()).toISOString(),
      });
      stampStage(id, "publish", "草稿已进公众号草稿箱");
    }
    /* 给人看的回执：状态用人话，凭证给 media_id，方便对话里对账与样片落盘。 */
    if (r && r.ok) {
      const mid = String(r.media_id || "").trim();
      r.human = {
        status: r.dry_run ? "干跑：本机记了草稿推进，未上传微信" : "已在微信草稿箱",
        you_do: r.dry_run
          ? "配好 AppID/AppSecret 后再 publish 一次"
          : "打开微信公众号后台 → 草稿箱 → 找到这篇 → 点发表/群发（未确认前不要群发）",
        media_id: mid,
        line: mid
          ? (r.dry_run ? "干跑凭证：" : "凭证：") + mid
          : "凭证未返回（检查 dry_run / 微信错误）",
      };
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

  /**
   * 人在公众号后台点完发表之后的那一下。
   *
   * 未认证号 freepublish 恒 48001，群发只能人在后台点；这一步的凭据就是人点的这一下，
   * 所以不调微信接口，只把「人确认已发」落进 publish.json 并进 track —— 否则北极星的
   * 「已发」永远要靠人回终端跑 track，闭环就断在最后一步。
   * 只认 publish 阶段（或已有 media_id 的待发稿）；别的阶段调用不动任何文件。
   */
  function attestPublished(id, opt) {
    const o = opt && typeof opt === "object" ? opt : {};
    const state = readJson(path.join(articleDir(id), "state.json"), null);
    if (!state) return { ok: false, code: "no_article", hint: "没有这篇：" + id };
    const pub = readJson(path.join(articleDir(id), "publish.json"), {});
    const stage = String(state.stage || "");
    if (String(pub.publish_id || "").trim() || stage === "track" || stage === "retro") {
      return { ok: true, already: true, id, stage, publish_id: String(pub.publish_id || "") };
    }
    if (isRemovedFromDraftBox(pub)) {
      return { ok: false, code: "removed", hint: "这篇已从微信草稿箱移除，不能记成已发" };
    }
    if (stage !== "publish" && !String(pub.media_id || "").trim()) {
      return { ok: false, code: "not_ready", hint: "还没进待发：草稿箱里有这篇之后再点「我已在后台发表」" };
    }
    const at = String(o.at || new Date(now()).toISOString());
    const by = String(o.by || "human").slice(0, 40) || "human";
    const next = Object.assign({}, pub, {
      mode: "live",
      publish_id: "manual-" + at.slice(0, 10).replace(/-/g, ""),
      live_at: at,
      attested: { by: by, at: at, note: String(o.note || "").slice(0, 200) },
    });
    writeJson(path.join(articleDir(id), "publish.json"), next);
    stampStage(id, "track", "人确认已发（" + by + "），开始记账");
    return { ok: true, already: false, id, stage: "track", publish_id: next.publish_id, live_at: at };
  }

  /**
   * 核实一条链接时需要的本地事实：标题 + 一段够唯一的正文样本。
   * 样本从 draft.md 取（推箱改的是 article.html 的排版，字还是这些字），
   * 取中段 24 字——微信正文会把段落拆开、插图隔断，整段比必然失配。
   */
  function linkExpect(id) {
    const state = readJson(path.join(articleDir(id), "state.json"), null);
    const title = String((state && state.title) || "").trim();
    const draft = readFileOr(id, "draft.md", "");
    return { id, title, sample: wechatLink.sampleOf(facePlainText(draft)) };
  }

  /**
   * 人把「发出去的那条链接」粘过来，核实通过才记账。
   *
   * 为什么要有这一条（第 91 轮）：`attestPublished` 记的是人说的话（attested.by = "human"），
   * 账本里没有一个能回头查的地址。人发完本来就会「复制链接」，那就让这一步带证据：
   *   · 标题对得上 + 正文样本在页面里  ⇒ 这篇确实发出去了，落 url 并记成已发；
   *   · 标题对得上、样本没命中      ⇒ 只落 url 当证据，不记已发（仍走 attest，人が确认）。
   * 任何「没验成」都不许记成已发 —— 与 D-063/D-065 同一条：账本不许写自己不知道的事。
   *
   * @param {string} id
   * @param {{url:string, url_title?:string, url_biz?:string, url_mid?:string, url_idx?:string,
   *          sample_found?:boolean, title_same?:boolean, at?:string}} ev
   */
  function recordLink(id, ev) {
    const o = ev && typeof ev === "object" ? ev : {};
    const state = readJson(path.join(articleDir(id), "state.json"), null);
    if (!state) return { ok: false, code: "no_article", hint: "没有这篇：" + id };
    const url = String(o.url || "").trim();
    if (!wechatLink.isArticleUrl(url)) {
      return { ok: false, code: "not_article", hint: "这不是公众号文章地址（只认 mp.weixin.qq.com/s/…）" };
    }
    const pub = readJson(path.join(articleDir(id), "publish.json"), {});
    const at = String(o.at || new Date(now()).toISOString());
    const titleSame = o.title_same === undefined ? wechatLink.sameTitle(state.title, o.url_title) : !!o.title_same;
    const sampleFound = !!o.sample_found;
    /* 标题都对不上就先别写盘：粘错一条别把别人的地址钉进这篇的账本。
       只把「我看到的标题」回给界面，让人自己发现粘错了。 */
    if (!titleSame) {
      return {
        ok: false,
        code: "title_mismatch",
        id,
        url: url,
        url_title: String(o.url_title || ""),
        local_title: String(state.title || ""),
        hint: "这条链接是《" + String(o.url_title || "（没读到标题）") + "》，不是这篇 —— 没记",
      };
    }
    const verified = titleSame && sampleFound;
    const next = Object.assign({}, pub, {
      url: url,
      url_title: String(o.url_title || "").slice(0, 200),
      url_biz: String(o.url_biz || "").slice(0, 80),
      url_mid: String(o.url_mid || "").slice(0, 40),
      url_idx: String(o.url_idx || "").slice(0, 8),
      url_checked_at: at,
      url_title_same: titleSame,
      url_sample_found: sampleFound,
    });
    const already = !!String(pub.publish_id || "").trim();
    if (!already && verified) {
      next.mode = "live";
      next.publish_id = "manual-" + at.slice(0, 10).replace(/-/g, "");
      next.live_at = at;
      next.attested = { by: "human+link", at: at, note: "链接核实：" + url };
    }
    writeJson(path.join(articleDir(id), "publish.json"), next);
    if (!already && verified) {
      stampStage(id, "track", "人给了链接、标题与正文都对上了：开始记账");
    } else if (!already) {
      stampStage(id, String(state.stage || "publish"), "人给了链接，但正文没对上：只留档，不记已发");
    }
    return {
      ok: true,
      id,
      url: url,
      verified: verified,
      attested: !already && verified,
      already: already,
      title_same: titleSame,
      sample_found: sampleFound,
      url_title: String(o.url_title || ""),
      publish_id: String(next.publish_id || ""),
      hint: verified
        ? ""
        : titleSame
          ? "链接记下了，但正文里找不到这篇的字：还没敢记成已发，确认后在下面点「我已在后台发表」"
          : "这条链接的标题和这篇对不上，没记",
    };
  }

  /* ---- 跟踪 / 复盘 --------------------------------------------------- */

  const DEFAULT_TARGETS = { read48: 300, share_rate: 0.02, new_followers: 2, comments: 3 };

  /* 「48 小时」是这个系统的时钟：阅读、在看、留言都要时间长大。
     发出 7 小时就下结论，等于拿噪声当事实 —— 而人第一次真回填时
     （2026-12-15 23:29，发出 7 小时后）账本里只有「阅读 1」，
     拿它去对 48 小时的 300 阅读目标，结论必然是「全不达标」。
     窗口只在这里算一份，别处不许各自再算。 */
  const DATA_WINDOW_H = 48;

  /* 这篇是哪一刻真出去的：人给的链接核实成功会写 live_at；
     只有「人点了已发」时看 attested.at；再退一步是推箱时间 at（那只是进箱）。 */
  function publishTimeOf(id) {
    const pub = readJson(path.join(articleDir(id), "publish.json"), {}) || {};
    const raw = String(pub.live_at || (pub.attested && pub.attested.at) || pub.at || "").trim();
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return null;
    return { ms, at: new Date(ms).toISOString(), by: String((pub.attested && pub.attested.by) || "") };
  }

  /**
   * 数据窗口：发出后 48 小时内「还太早」，到点才叫「该回填了」。
   * 返回 state = waiting | due | no_publish。
   */
  function dataWindow(id, opts) {
    const t = publishTimeOf(id);
    const nowMs = Number.isFinite(opts && opts.nowMs) ? opts.nowMs : now();
    if (!t) {
      return {
        state: "no_publish", window_h: DATA_WINDOW_H,
        published_at: null, due_at: null, remain_h: null, over_h: null,
      };
    }
    const dueMs = t.ms + DATA_WINDOW_H * 3600000;
    const remainMs = dueMs - nowMs;
    return {
      state: remainMs > 0 ? "waiting" : "due",
      window_h: DATA_WINDOW_H,
      published_at: t.at,
      due_at: new Date(dueMs).toISOString(),
      /* 向上取整：还剩 46.2 小时要说「还有 47 小时」，不能说「还有 46」让人以为能提前看。 */
      remain_h: remainMs > 0 ? Math.max(1, Math.floor(remainMs / 3600000)) : null,
      over_h: remainMs <= 0 ? Math.max(0, Math.floor(-remainMs / 3600000)) : null,
    };
  }

  function recordMetrics(id, metrics) {
    const prev = readJson(path.join(articleDir(id), "metrics.json"), { samples: [] });
    /* 记下「这一条里哪几项是人真给的」：以后谁也分不清「填了 0」和「没填」，
       除非写的时候留痕。缺的项一律不写键，别补 0。 */
    const src = metrics && typeof metrics === "object" ? metrics : {};
    const fields = ["read", "share", "comment", "new_followers"].filter(
      (k) => src[k] !== undefined && src[k] !== null && src[k] !== "" && Number.isFinite(Number(src[k])),
    );
    const sample = Object.assign({ at: new Date(now()).toISOString() }, src, { fields });
    prev.samples.push(sample);
    writeJson(path.join(articleDir(id), "metrics.json"), prev);
    stampStage(id, "track", "开始记录数据");
    return { ok: true, samples: prev.samples.length, fields };
  }

  const METRIC_KEYS = ["read", "share", "comment", "new_followers"];

  /**
   * 一条样本里哪几项算「观测值」。
   * 92 轮起 `recordMetrics` 会写 `fields`（人真给了哪些键），照它认最准。
   * 更早的样本没有这个标记，而那时候缺的项会被补成 0（运行时强制补），
   * 所以旧样本里 share/comment/new_followers 的 **0 不能当观测**；
   * 非 0 的数倒只可能是人填的（旧代码不会替人编非零）。
   * read 例外：它一直是必填项。
   */
  function knownFieldsOf(sample) {
    const s = sample && typeof sample === "object" ? sample : {};
    if (Array.isArray(s.fields)) return new Set(s.fields.map(String));
    const out = new Set();
    if (s.read !== undefined && s.read !== null && s.read !== "" && Number.isFinite(Number(s.read))) out.add("read");
    for (const k of ["share", "comment", "new_followers"]) {
      const n = Number(s[k]);
      if (Number.isFinite(n) && n > 0) out.add(k);
    }
    return out;
  }

  /**
   * 「这周这篇做到了吗」要回答三件事，而不是一个 0/4：
   * ① 有没有数据（没填 ≠ 填了 0）——没填的那一项是 unknown，不参与判死；
   * ② 现在能不能判——发出不到 48 小时，任何结论都是噪声（pending）；
   * ③ 已知的那几项各自过没过。
   * 旧版把 `Number(last.share) || 0` 当事实：人只填了阅读，账本立刻长出
   * 三个没人观察过的 0，周复盘据此写出「留言全为 0」的约束去管下一批稿。
   */
  function evaluate(id, targets, opts) {
    const goal = Object.assign({}, DEFAULT_TARGETS, targets || {});
    const m = readJson(path.join(articleDir(id), "metrics.json"), { samples: [] });
    const last = m.samples[m.samples.length - 1];
    if (!last) return { ok: false, code: "no_metrics", hint: "还没数据" };
    const win = dataWindow(id, opts);
    /* 只认「真的有人填过」的数：空串 / null / undefined / 非数字都不是 0。 */
    const num = (v) => {
      if (v === undefined || v === null || v === "") return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const known = knownFieldsOf(last);
    const read = known.has("read") ? num(last.read) : null;
    const share = known.has("share") ? num(last.share) : null;
    const followers = known.has("new_followers") ? num(last.new_followers) : null;
    const comment = known.has("comment") ? num(last.comment) : null;
    const rate = read !== null && read > 0 && share !== null ? share / read : null;
    const check = (key, got, want, pass) => ({
      key, got, want,
      state: got === null ? "unknown" : "known",
      pass: pass === true,
    });
    const checks = [
      check("read48", read, goal.read48, read !== null && read >= goal.read48),
      check("share_rate", rate === null ? null : Number(rate.toFixed(4)), goal.share_rate, rate !== null && rate >= goal.share_rate),
      check("new_followers", followers, goal.new_followers, followers !== null && followers >= goal.new_followers),
      check("comments", comment, goal.comments, comment !== null && comment >= goal.comments),
    ];
    const unknown = checks.filter((c) => c.state === "unknown").map((c) => c.key);
    return {
      ok: true,
      passed: checks.filter((c) => c.pass === true).length,
      total: checks.length,
      known_total: checks.length - unknown.length,
      unknown,
      /* 窗口没到：0/4 不是「没做到」，是「还看不到」。调用方先看 pending 再说话。 */
      pending: win.state === "waiting",
      window: win,
      sample_at: String(last.at || ""),
      checks,
      targets: goal,
    };
  }

  /* ---- 复盘结论（第 259 轮）：回填阅读后，把这篇「做到了吗、下一篇怎么改」落成 retro.json ---- */

  const RETRO_CHECK_LABEL = {
    read48: "48 小时阅读",
    share_rate: "分享率",
    new_followers: "新增关注",
    comments: "留言",
  };

  /**
   * 复盘结论：只认「人真填过」的观测值，窗口未到给 pending 不死判；
   * 产物 retro.json = 一句人话结论 + 形态标签 + 保留项 + 下一篇要改的项，
   * 供 planNext 回流成下一篇候选（不自动建稿、不写用户 Agent 配置）。
   */
  function retroArticle(id, opts) {
    const state = loadArticle(id);
    const metrics = readJson(path.join(articleDir(id), "metrics.json"), { samples: [] });
    const samples = Array.isArray(metrics.samples) ? metrics.samples : [];
    const last = samples[samples.length - 1];
    if (!last) return { ok: false, code: "no_metrics", hint: "还没数据：先回填阅读，再出复盘结论" };

    const review = readJson(path.join(articleDir(id), "review.json"), null);
    const meta = readJson(path.join(articleDir(id), "meta.json"), {});
    const ev = evaluate(id, opts && opts.targets, opts);

    const verdict = ev.pending
      ? "pending"
      : ev.known_total === 0
        ? "no_data"
        : ev.passed === ev.total ? "pass" : ev.passed > 0 ? "partial" : "fail";

    const known = knownFieldsOf(last);
    const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null; };
    const m = (k) => known.has(k) ? num(last[k]) : null;
    const metricsView = {
      read: m("read"), share: m("share"), comment: m("comment"), followers: m("new_followers"),
    };

    const blockers = Array.isArray(review && review.blockers) ? review.blockers : [];
    const warns = Array.isArray(review && review.warns) ? review.warns : [];
    const humanness = review && review.humanness ? review.humanness.score : null;

    const failing = ev.checks.filter((c) => c.state === "known" && !c.pass).map((c) => RETRO_CHECK_LABEL[c.key] || c.key);

    const keep = [];
    if (review && review.ok) keep.push("审稿通过" + (humanness != null ? "，读者感 " + humanness + "/100" : ""));
    const cards = Array.isArray(meta.cards) ? meta.cards.length : 0;
    if (cards > 0) keep.push("有 " + cards + " 张结构图");

    const change = failing.slice();
    for (const b of blockers) if (b && b.msg) change.push("审稿硬伤：" + b.msg);
    for (const w of warns) if (w && w.code === "no_cards_yet") change.push("补一张结构图");

    const conclusion = verdict === "pending"
      ? "发出还不到 48 小时：读数仍在涨，先不下死结论，到窗口再复盘。"
      : verdict === "no_data"
        ? "回填的项里没有可判断的观测值：先补阅读；其它项缺的不当 0。"
        : verdict === "pass"
          ? "已知指标全部过线：这个标题与形态可以保留，下一篇按同结构跑。"
          : verdict === "partial"
            ? "部分指标过线：没过的项对照下一篇改，过线的做法保留。"
            : "已知指标都没过线：下一篇先回到选题与开头，别沿用同一套结构。";

    const tags = [];
    if (meta.kind) tags.push(meta.kind);
    if (cards > 0) tags.push("带图");
    if (humanness != null) tags.push(humanness >= 70 ? "读者感好" : humanness >= 50 ? "读者感一般" : "读者感弱");

    const record = {
      article_id: id,
      at: new Date(now()).toISOString(),
      sample_at: String(last.at || ""),
      verdict,
      window: ev.window,
      metrics: metricsView,
      review: {
        ok: review ? Boolean(review.ok) : null,
        blockers: blockers.map((b) => b && b.code),
        warns: warns.map((w) => w && w.code),
        humanness,
      },
      meta: { title: state.title, digest: meta.digest || "", kind: meta.kind || "", cards },
      conclusion,
      tags,
      keep,
      change,
      evidence: ["metrics.json", "review.json", "meta.json"],
    };
    writeJson(path.join(articleDir(id), "retro.json"), record);
    stampStage(id, "retro", "复盘结论已出");
    return { ok: true, retro: record };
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
   * 给人看的进度，不甩 media_id / stage 英文码。
   * who: "you" = 现在轮到人；"bot" = 机器继续干；"done" = 这条已闭环。
   */
  /**
   * 「这篇讲什么」——一句话，给审批用。
   *
   * 条子上原来只有字数 / 表 / 图 / 人味：全是**关于稿子的元数据**，一句「这篇讲什么」
   * 都没有。人要在 7 篇里挑一篇发，看到的是「1507 字 · 1 张表 · 1 张图 · 人味 87」——
   * 这不是能审批的东西，是体检报告。而摘要（`meta.digest`）本来就在盘上：
   * 那是发表时填进公众号小卡片的那一句，22–46 字，5 秒能读完。
   *
   * 没有摘要时不编：退回正文第一句，并标 `src="draft"`，界面据此说实话。
   */
  function briefOf(dir, draft) {
    const meta = dir ? readJson(path.join(dir, "meta.json"), {}) || {} : {};
    const digest = String(meta.digest || "").replace(/\s+/g, " ").trim();
    if (digest) return { text: digest, src: "digest" };
    const plain = String(draft || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/^#{1,6}\s*/gm, "")
      .replace(/[*_`>|~-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!plain) return { text: "", src: "none" };
    const hit = plain.match(/^[^。！？!?]{8,60}[。！？!?]?/);
    const first = String((hit ? hit[0] : plain.slice(0, 60)) || "").trim();
    return { text: first, src: first ? "draft" : "none" };
  }

  function describeArticle(a) {
    const id = a && a.id ? String(a.id) : "";
    const title = String((a && a.title) || id || "未命名").trim();
    const dir = id ? articleDir(id) : "";
    const draft = id ? readFileOr(id, "draft.md", "") : "";
    const hasHtml = id ? fs.existsSync(path.join(dir, "article.html")) : false;
    const review = id ? readJson(path.join(dir, "review.json"), null) : null;
    const pub = id ? readJson(path.join(dir, "publish.json"), {}) : {};
    const stage = String((a && a.stage) || "");
    /* 一句话摘要随行带出去：条子要能说「这篇讲什么」，不是只能说「多重」。 */
    const brief = id ? briefOf(dir, draft) : { text: "", src: "none" };

    if (pub.publish_id || stage === "track" || stage === "retro") {
      /* 人点了「我已在后台发表」记的账不冒充接口回执：没拿到 publish_id 的那种
         一律写「人确认」，免得第二天回头把 attest 当成微信回执。 */
      const attested = pub.attested && pub.attested.by ? String(pub.attested.by) : "";
      return {
        id,
        title,
        status: "已发布",
        detail: attested ? "人确认已在后台发出，等阅读数据回填" : "微信侧已发出，等阅读数据回填",
        brief: brief.text,
        brief_src: brief.src,
        who: "done",
        you_do: "",
        tone: "done",
      };
    }
    /* 去重/撤箱后本地仍留 media_id 历史；不能再报「已在草稿箱、等你发表」。 */
    if (isRemovedFromDraftBox(pub)) {
      return {
        id,
        title,
        status: "已从草稿箱移除",
        detail: "微信草稿箱已删除，本地留档；不再等人发表",
        who: "done",
        you_do: "",
        tone: "done",
        evidence: {
          media_id: String(pub.media_id || ""),
          deleted_from_draft_box: true,
          at: pub.deleted_at || pub.at || "",
        },
      };
    }
    if (isInDraftBoxForHuman(pub)) {
      /* Agency Reality Checker：默认 NEEDS WORK，有 media_id 只算机器侧过线。
         —— 但「有 media_id」只证明推进去了，不证明人点开能看到东西。第 82 轮拿
         本机房里的 10 篇逐篇核：1 篇正文 0 张图（纯文字长文），看板却把它算进
         「9 篇等你发」。人点开它只会看到一屏字，然后回问「你说能发，图呢」——
         「待发」这个数一旦掺进发不了的稿，人就不会再信它。 */
      const mid = String(pub.media_id);
      const meta = readJson(path.join(dir, "meta.json"), {}) || {};
      const face = judgeNewsItem({
        title,
        content: hasHtml ? readFileOr(id, "article.html", "") : "",
        digest: meta.digest,
        thumb_media_id: meta.thumb_media_id || pub.thumb_media_id,
      });
      /* 推箱之后本机又改过 → 后台那版是本机的旧样子，这套判据不替它背书。
         只认「改在推箱之前」的那一份：那时本机就是推上去的那份。 */
      const pushedAt = Date.parse(pub.at || "") || 0;
      let htmlAt = 0;
      try { htmlAt = fs.statSync(path.join(dir, "article.html")).mtimeMs; } catch (_) { htmlAt = 0; }
      const drifted = Boolean(pushedAt && htmlAt && htmlAt > pushedAt + 2000);
      if (face.verdict !== "ready" || drifted) {
        const why = face.issues.length
          ? face.issues.join("；")
          : "本机在推箱后又改过，后台那版是旧的";
        return {
          id,
          title,
          status: "箱里那版缺件",
          detail: why + "。先别占「等你发」的名额——账号通了补图重推一版。",
          who: "bot",
          you_do: "",
          tone: "bot",
          evidence: {
            media_id: mid,
            at: pub.at || "",
            face_issues: face.issues,
            face_drift: drifted,
          },
        };
      }
      /* 「能发」只是及格线，「值得先发」要另算：第 83 轮 `wx board` 把 204 字、
         0 张表的那篇推成「先发这一篇」，同一故事在箱里还有 1012 字版。
         把厚度随行带出去，排序（wechat_pick）才有依据。 */
      const tone = review && review.humanness && Number(review.humanness.score) > 0
        ? Number(review.humanness.score) : 0;
      return {
        id,
        title,
        status: "已在微信草稿箱",
        detail: "Bot 写完、审过、排好版，并推进到公众号草稿箱了",
        brief: brief.text,
        brief_src: brief.src,
        who: "you",
        you_do: "打开微信公众号后台 → 草稿箱 → 找到这篇 → 点发表/群发",
        tone: "need_you",
        value: {
          chars: Number(face.chars) || 0,
          imgs: Number(face.body_imgs) || 0,
          tables: countTables(draft),
          humanness: tone,
        },
        evidence: { media_id: mid, at: pub.at || "" },
        receipt: "凭证：" + mid,
        reality_check: {
          verdict: "NEEDS WORK",
          reason: "机器链路完成；人尚未在公众号后台点发表",
          checks: [
            { ok: true, label: "草稿箱有 media_id" },
            { ok: !!String(title || "").trim(), label: "标题可见" },
            { ok: true, label: "未自动群发" },
            { ok: false, label: "人已点发表" },
          ],
        },
      };
    }
    if (stage === "publish") {
      return {
        id,
        title,
        status: "本机待发",
        detail: "排版过了，但还没推进到微信草稿箱",
        brief: brief.text,
        brief_src: brief.src,
        who: "bot",
        you_do: "",
        tone: "bot",
      };
    }
    if (review && review.ok === false) {
      const first = (review.blockers || [])[0];
      return {
        id,
        title,
        status: "审稿没过",
        detail: first && first.msg ? String(first.msg) : "还有硬门槛没过",
        who: "bot",
        you_do: "",
        tone: "bot",
      };
    }
    if (hasHtml && review && review.ok) {
      return {
        id,
        title,
        status: "本机已排版",
        detail: "还没推进到微信草稿箱",
        brief: brief.text,
        brief_src: brief.src,
        who: "bot",
        you_do: "",
        tone: "bot",
      };
    }
    if (String(draft || "").trim().length >= 200) {
      return {
        id,
        title,
        status: "初稿写好了",
        detail: "下一步是审稿 / 排版",
        who: "bot",
        you_do: "",
        tone: "bot",
      };
    }
    return {
      id,
      title,
      status: "刚立题",
      detail: "还没有可用正文",
      who: "bot",
      you_do: "",
      tone: "bot",
    };
  }

  /**
   * 微信草稿箱删除成功后：本地 publish.json 打 deleted_from_draft_box，
   * 与 statusBoard / north_star 同口径（幂等）。
   */
  function markDeletedFromDraftBox(mediaId, { at } = {}) {
    const mid = String(mediaId || "").trim();
    if (!mid) return { ok: false, error: "no_media_id" };
    const arts = listArticles();
    const hits = [];
    for (const a of arts) {
      const pub = readJson(path.join(articleDir(a.id), "publish.json"), {});
      if (String(pub.media_id || "").trim() !== mid) continue;
      if (pub.deleted_from_draft_box === true) {
        hits.push({ id: a.id, already: true });
        continue;
      }
      const next = Object.assign({}, pub, {
        deleted_from_draft_box: true,
        deleted_at: at || new Date(now()).toISOString(),
      });
      writeJson(path.join(articleDir(a.id), "publish.json"), next);
      hits.push({ id: a.id, already: false });
    }
    return { ok: true, media_id: mid, articles: hits };
  }

  /**
   * 北极星的两个数：本周进入 track/retro 的篇数、有阅读样本的篇数。
   *
   * 口径与 scripts/north_star.js 同一套（本地时区周一 00:00；按 history 里的阶段跃迁
   * 数篇，一篇只算一次；阅读样本沿用 funnel 的 7 天窗口）。放在板里一起带出去，
   * 界面就不必各自再算一遍 —— 两处各算一次，早晚会出现两个数并排打脸。
   */
  function weekStartMs(ms) {
    const d = new Date(Number.isFinite(ms) ? ms : now());
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }

  function northCounts({ nowMs } = {}) {
    const end = Number.isFinite(nowMs) ? nowMs : now();
    const start = weekStartMs(end);
    const inWeek = (v) => {
      const t = Date.parse(v || "");
      return Number.isFinite(t) && t >= start && t <= end;
    };
    let published = 0;
    let latest = null;
    /* 本周新推进到「待发」的那一篇：人打开板时该先看到它，而不是箱底压了两周的旧稿。
       Bot 这一周到底交了什么，就看这一个 id。 */
    let newReady = null;
    /* 「有几篇有样本」和「这篇读了多少」是两个数：条子只说前者，人看到的还是
       「有阅读回填」这种没有信息量的句子。这里顺手把最新一条样本的原值带出来。 */
    let readLatest = null;
    for (const a of listArticles()) {
      const hit = (a.history || []).find((h) => h && ["track", "retro"].includes(h.stage) && inWeek(h.at));
      if (hit) {
        published += 1;
        const at = Date.parse(hit.at);
        if (!latest || at > latest.at) latest = { at, id: a.id, title: a.title };
      }
      const readyHit = (a.history || []).find((h) => h && ["design", "publish"].includes(h.stage) && inWeek(h.at));
      if (readyHit && ["design", "publish"].includes(String(a.stage || ""))) {
        const at = Date.parse(readyHit.at);
        if (!newReady || at > newReady.at) newReady = { at, id: a.id, title: a.title };
      }
      const samples = (readJson(path.join(articleDir(a.id), "metrics.json"), { samples: [] }) || {}).samples || [];
      for (const s of samples) {
        const read = Number(s && s.read) || 0;
        if (!(read > 0) || !inWeek(s && s.at)) continue;
        const at = Date.parse(s.at);
        if (!readLatest || at >= readLatest.at) readLatest = { at, read, id: a.id, title: a.title };
      }
    }
    const readsN = Number((funnel({ days: 7 }).reads || {}).n) || 0;
    /* 最新那篇的时间事实一起带出去：条子要能说「数据窗口还有 47 小时」，
       而不是把「发出 7 小时的阅读 1」当成这篇的成绩。 */
    const latestWin = latest ? dataWindow(latest.id, { nowMs: end }) : null;
    return {
      published_this_week: published,
      reads_n: readsN,
      /* 只有「有样本」时才给数：没有样本还挂个 0，会被读成「这篇没人看」。 */
      reads_value: readsN > 0 && readLatest ? readLatest.read : null,
      reads_latest: readLatest ? { id: readLatest.id, title: readLatest.title, read: readLatest.read } : null,
      week_from: new Date(start).toISOString(),
      latest_published: latest
        ? Object.assign({ id: latest.id, title: latest.title }, {
          published_at: latestWin.published_at,
          due_at: latestWin.due_at,
          window_state: latestWin.state,
          remain_h: latestWin.remain_h,
          over_h: latestWin.over_h,
          window_h: latestWin.window_h,
        })
        : null,
      /* 本周推到待发的那一篇（仍停在 design/publish 才算；已发出的自然不在这里） */
      new_ready_this_week: newReady ? { id: newReady.id, title: newReady.title } : null,
    };
  }

  /**
   * 一张人话状态板：一眼知道「你要不要动手、动哪一步」。
   * 双车道：human_draft_box（need_you）≠ machine_ready（本机可推箱）。
   */
  function statusBoard() {
    const rawList = listArticles();
    const articles = rawList.map(describeArticle).map(boardSafeRow);
    const needYou = articles.filter((r) => r.who === "you");
    const botDoing = articles.filter((r) => r.who === "bot");
    const done = articles.filter((r) => r.who === "done");
    let machineReadyCount = 0;
    for (const a of rawList) {
      const check = inspectReadiness({ readFileOr }, a);
      if (check.machine_ready) machineReadyCount += 1;
    }
    let headline = "现在没有稿件。";
    let you_do = "";
    if (needYou.length) {
      headline =
        "有 " +
        needYou.length +
        " 篇已经进了微信草稿箱。机器这边做完了，只差你在公众号后台点一下发表。";
      you_do =
        "打开微信公众号后台 → 草稿箱 → 任选一篇核对后点「发表」。发完回来跟我说标题即可，我会回填阅读。";
    } else if (botDoing.length) {
      headline = "有 " + botDoing.length + " 篇机器还在推进，你现在不用动手。";
    } else if (done.length) {
      headline = "近期稿件都已发布，等阅读数据。";
    }
    const lines = [];
    lines.push(headline);
    if (you_do) {
      lines.push("");
      lines.push("你要做的：");
      lines.push(you_do);
    }
    if (needYou.length) {
      lines.push("");
      lines.push("等你发表的稿：");
      for (const r of needYou) lines.push("- 「" + r.title + "」");
    }
    if (botDoing.length) {
      lines.push("");
      lines.push("机器还在做的：");
      for (const r of botDoing.slice(0, 5)) {
        lines.push("- 「" + r.title + "」· " + r.status + (r.detail ? "（" + r.detail + "）" : ""));
      }
    }
    /* 板级现实核对：有待发表稿 ⇒ 默认 NEEDS WORK（对齐 Agency Reality Checker）。 */
    let reality_check = null;
    if (needYou.length) {
      const sample = needYou[0].reality_check || null;
      reality_check = sample || {
        verdict: "NEEDS WORK",
        reason: "有稿在草稿箱，等人发表",
        checks: [
          { ok: true, label: "草稿箱有待发稿 ×" + needYou.length },
          { ok: false, label: "人已点发表" },
        ],
      };
    } else if (done.length && !botDoing.length) {
      reality_check = {
        verdict: "READY",
        reason: "近期稿件已发布",
        checks: [{ ok: true, label: "已发布 ×" + done.length }],
      };
    }

    return {
      ok: true,
      headline,
      you_do,
      need_you: needYou,
      bot_doing: botDoing,
      done,
      articles,
      reality_check,
      /* 北极星的两个数挂在板上：界面读 level 时不用再单独问一次「本周发了几篇」，
         也就不会出现「条子说 L2，账本说已发 1 篇」这种两套数。 */
      north: northCounts(),
      text: lines.join("\n"),
      /* 双车道显式字段：勿把两者都口语成「待发」而不加前缀 */
      human_draft_box_count: needYou.length,
      machine_ready_count: machineReadyCount,
      lanes: {
        human_draft_box: needYou.map((r) => ({ id: r.id, title: r.title })),
        machine_ready_count: machineReadyCount,
      },
    };
  }

  /**
   * 产线闸：积压到上限、本周一篇没发时，不该再建新稿（第 87 轮）。
   *
   * 判据放 `wechat_wip.js`，这里只负责把板上的两个数喂进去 —— 调用方
   * （`wx.js new`、运行时 `wechat.topics.promote`）不该自己再数一遍，
   * 否则「板说 8 篇、闸说 7 篇」这种两套数迟早会出来。
   */
  function wipGate() {
    return wip.gateFromBoard(statusBoard());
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
      /* 没填的项留 null：复盘是「下一批怎么改」的依据，凭空补 0
         会让报告写出「留言全为 0，每篇文末必须留 A/B 选择」这种没人观察过的结论。 */
      const num = (v) => {
        if (v === undefined || v === null || v === "") return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : null;
      };
      const kf = knownFieldsOf(last);
      return {
        id: a.id, title: a.title, kind: a.kind, stage: a.stage,
        read: kf.has("read") ? num(last.read) : null,
        share: kf.has("share") ? num(last.share) : null,
        comment: kf.has("comment") ? num(last.comment) : null,
        followers: kf.has("new_followers") ? num(last.new_followers) : null,
        window: dataWindow(a.id),
      };
    });
    /* 「已发布」以有没有数据样本为准：阶段可能还停在 publish（数据没回），
       也可能停在 track。用阶段名判断会把「发了但没回传」算成没发。 */
    const published = rows.filter((r) => r.read > 0 || r.stage === "track" || r.stage === "retro");
    const sorted = published.slice().sort((a, b) => (Number(b.read) || 0) - (Number(a.read) || 0));
    const byKind = {};
    for (const r of published) {
      const k = r.kind || "未分类";
      byKind[k] = byKind[k] || { n: 0, read: 0 };
      byKind[k].n += 1;
      byKind[k].read += Number(r.read) || 0;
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
    /* 「留言全为 0」是个只能由**观测**支撑的结论：null（没人填）不参与。
       旧版把没填的留言补成 0，本周唯一一篇就被判成「留言全为 0」，
       于是下一批被要求「每篇文末留 A/B 选择题」—— 依据是一片空白。 */
    if (published.length && published.every((r) => r.comment === 0)) {
      constraints.push("留言全为 0：每篇文末必须留 A/B 选择题，并在下一篇回应上一轮投票。");
    }
    /* 没填的项要说出来，免得「没有约束」被读成「各项都好」。 */
    const unfilled = [];
    for (const [key, label] of [["share", "分享"], ["comment", "留言"], ["followers", "新增关注"]]) {
      const n = published.filter((r) => r[key] === null).length;
      if (n > 0) unfilled.push(`${label} ${n} 篇未填`);
    }
    /* 数据窗口没到的那几篇：读数只代表「刚发出去几小时」，不参与判断。 */
    const pending = rows.filter((r) => r.window && r.window.state === "waiting");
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
      unfilled: unfilled,
      pending: pending.map((r) => ({ id: r.id, remain_h: r.window.remain_h })),
      markdown: renderReportMarkdown({ rows, sorted, byKind, constraints, from, to, unfilled, pending }),
    };
  }

  function renderReportMarkdown({ rows, sorted, byKind, constraints, from, to, unfilled, pending }) {
    const lines = [];
    lines.push(`# 周复盘 ${from || ""}${to ? " ~ " + to : ""}`.trim());
    lines.push("");
    lines.push(`共 ${rows.length} 篇，其中已拿到数据 ${rows.filter((r) => r.read > 0).length} 篇。`);
    const blocked = Array.isArray(pending) ? pending : [];
    const blank = Array.isArray(unfilled) ? unfilled : [];
    if (blocked.length || blank.length) {
      /* 「没数据」和「数据不好」必须分开写，否则下一批会照着一张空表改稿。 */
      const bits = [];
      if (blocked.length) bits.push(`刚发出不足 48 小时，读数还在涨：${blocked.length} 篇不参与判断`);
      if (blank.length) bits.push(blank.join("、") + "（未填的不当 0）");
      lines.push("");
      lines.push("> " + bits.join("；") + "。");
    }
    lines.push("");
    if (sorted.length) {
      lines.push("| 文章 | 类型 | 阅读 | 分享 | 留言 | 新增关注 |");
      lines.push("|---|---|---:|---:|---:|---:|");
      const cell = (v) => (v === null || v === undefined ? "未填" : v);
      for (const r of sorted) {
        lines.push(`| ${r.title} | ${r.kind || "-"} | ${cell(r.read)} | ${cell(r.share)} | ${cell(r.comment)} | ${cell(r.followers)} |`);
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
    setTitle,
    reviewArticle,
    overrideReview,
    renderHtml,
    ensureLeadImage,
    draftPayload,
    publishDraft,
    goLive,
    attestPublished,
    linkExpect,
    recordLink,
    recordMetrics,
    evaluate,
    retroArticle,
    dataWindow,
    publishTimeOf,
    DATA_WINDOW_H,
    listArticles,
    describeArticle,
    statusBoard,
    wipGate,
    northCounts,
    weekStartMs,
    markDeletedFromDraftBox,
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
  autoDigest,
  reviewContent,
  extractDigestFromDraft,
  ensureDigest,
  humannessScore,
  scoreTopic,
  STAGES,
  BANNED_TITLE_WORDS,
  BANNED_ABSOLUTE,
  isInDraftBoxForHuman,
  isRemovedFromDraftBox,
};
