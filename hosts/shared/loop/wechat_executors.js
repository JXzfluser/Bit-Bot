"use strict";

/**
 * wechat-content LOOP 的真实执行者（第 343 轮）。
 *
 * 把仓库里已有的公众号流水线（`wechat_pipeline.js`：选题池 → 立稿 → 落稿 → 审稿 → 排版）
 * 接到 LOOP 的 5 个节点上 —— 只做「这一步」，顺序 / 失败回退 / 人工审批都交给 loop/runner：
 *
 *   选题(agent)        pipeline.promoteTopic(选题池分最高 / input.topicId) → 立稿，articleId 记进 input
 *   写稿(agent)        modelTurn(prompt) 写正文 → pipeline.saveDraft（没接模型就如实失败，不假装写成）
 *   格式校验(script)   确定性检查：字数 / 小标题数 / 标题诱导词（不花模型 token）
 *   审稿(agent)        pipeline.reviewArticle（现有审稿规则）；没过就 fail → runner 按 on_fail 回到写稿
 *   交付(script)       pipeline.renderHtml → article.html（stampStage design）
 *
 * 人工审批（human gate）不在这里 —— 由调用方传 gate。
 */

const path = require("path");
const { createWechatPipeline, BANNED_TITLE_WORDS } = require("../wechat_pipeline");

const MIN_CHARS = 300;
const MIN_HEADINGS = 2;

function buildDraftPrompt(article) {
  const a = article || {};
  return [
    "你在给公众号写一篇稿，标题：《" + String(a.title || "") + "》。",
    a.hook ? "切入：" + String(a.hook) : "",
    "",
    "要求：",
    "- 开头先给结论；正文用 3 个「## 」小标题，每个小标题下 2–3 段；",
    "- 至少一处清单或对照表；",
    "- 大白话、短句，不用「首先 / 其次 / 综上所述」这类模板腔；",
    "- 只输出 markdown 正文本身，不要解释你写了什么。",
  ].filter(Boolean).join("\n");
}

function textOfModelOut(out) {
  if (typeof out === "string") return out;
  if (out && typeof out === "object") return String(out.text || out.content || out.markdown || "");
  return "";
}

/**
 * @param {object} opts
 * @param {string} opts.dataRoot        data 根目录（必填）
 * @param {object} [opts.mp]            公众号 API 客户端（本轮交付只排版，不发草稿箱）
 * @param {Function} [opts.modelTurn]   async (prompt, info) => string | {ok,text}
 * @param {Function} [opts.now]         时钟注入（测试用）
 */
function wechatContentExecutors(opts) {
  const o = opts || {};
  const pipeline = createWechatPipeline({ dataRoot: o.dataRoot, mp: o.mp, now: o.now });
  const modelTurn = typeof o.modelTurn === "function" ? o.modelTurn : null;

  function articleIdOf(input) {
    return String((input && input.articleId) || "").trim();
  }

  return {
    agents: {
      选题: async ({ input }) => {
        const want = String((input && input.topicId) || "").trim();
        const ranked = pipeline.rankTopics();
        let topic = null;
        if (want) {
          topic = ranked.find((t) => t.id === want) || null;
          if (!topic) return { ok: false, error: "选题池里没有这个选题：" + want };
        } else {
          const open = ranked.filter((t) => !t.article_id);
          if (!open.length) return { ok: false, error: "选题池里没有可立的选题（先入池，或传 input.topicId）" };
          topic = open[0];
        }
        const r = pipeline.promoteTopic(topic.id, {});
        const id = String(r.article_id || "");
        if (!id) return { ok: false, error: "立稿没给出稿件 id" };
        input.articleId = id;
        const art = pipeline.loadArticle(id);
        return {
          ok: true,
          text: "选题《" + art.title + "》（" + topic.id + "，分数 " + (topic.ranked ? topic.ranked.score : topic.score) + "）",
          artifacts: [{ name: "选题", path: topic.id, kind: "topic" }],
        };
      },

      写稿: async ({ input }) => {
        const id = articleIdOf(input);
        if (!id) return { ok: false, error: "还没有立稿（选题这一步没成）" };
        if (!modelTurn) return { ok: false, error: "没接模型回合：wechatContentExecutors 需要传 modelTurn(prompt)" };
        const art = pipeline.loadArticle(id);
        const prompt = buildDraftPrompt(art);
        let out;
        try {
          out = await modelTurn(prompt, { purpose: "wechat_draft", articleId: id, title: art.title });
        } catch (err) {
          return { ok: false, error: "模型回合出错：" + String((err && err.message) || err || "未知错误") };
        }
        if (out && typeof out === "object" && out.ok === false) {
          return { ok: false, error: String(out.error || out.hint || "模型回合失败") };
        }
        const text = textOfModelOut(out).trim();
        if (!text) return { ok: false, error: "模型没有给出正文（空稿）" };
        pipeline.saveDraft(id, text);
        return {
          ok: true,
          text: "已落稿 " + text.length + " 字",
          artifacts: [{ name: "草稿", path: path.join(pipeline.paths.articlesDir, id, "draft.md"), kind: "file" }],
        };
      },

      审稿: async ({ input }) => {
        const id = articleIdOf(input);
        if (!id) return { ok: false, error: "还没有稿件" };
        let r;
        try { r = pipeline.reviewArticle(id); } catch (err) { return { ok: false, error: String((err && err.message) || err || "审稿出错") }; }
        if (!r || !r.ok) {
          const bits = ((r && r.blockers) || []).map((b) => String((b && (b.msg || b.code)) || b)).slice(0, 3);
          return { ok: false, error: "审稿没过：" + (bits.join("；") || "审稿规则未通过") };
        }
        const score = r.humanness && r.humanness.score !== undefined ? r.humanness.score : "-";
        return { ok: true, text: "审稿通过（人味分 " + score + "，字数 " + ((r.stats && r.stats.chars) || "-") + "）" };
      },
    },

    scripts: {
      wechat_format_check: async ({ input }) => {
        const id = articleIdOf(input);
        if (!id) return { ok: false, error: "还没有稿件" };
        const body = pipeline.readFileOr(id, "draft.md", "");
        const art = pipeline.loadArticle(id);
        const plain = body.replace(/\s+/g, "").length;
        const heads = (body.match(/^##\s+\S.*$/gm) || []).length;
        const problems = [];
        if (plain < MIN_CHARS) problems.push("正文 " + plain + " 字（至少 " + MIN_CHARS + " 字）");
        if (heads < MIN_HEADINGS) problems.push("小标题 " + heads + " 个（至少 " + MIN_HEADINGS + " 个）");
        const banned = BANNED_TITLE_WORDS.find((w) => String(art.title || "").includes(w));
        if (banned) problems.push("标题含诱导词「" + banned + "」");
        if (problems.length) return { ok: false, error: problems.join("；") };
        return { ok: true, text: "格式合格（" + plain + " 字 · " + heads + " 个小标题）" };
      },

      wechat_deliver: async ({ input }) => {
        const id = articleIdOf(input);
        if (!id) return { ok: false, error: "还没有稿件" };
        let r;
        try { r = pipeline.renderHtml(id); } catch (err) { return { ok: false, error: String((err && err.message) || err || "排版失败") }; }
        if (!r || !r.ok) return { ok: false, error: String((r && (r.hint || r.code)) || "排版失败") };
        const htmlPath = path.join(pipeline.paths.articlesDir, id, "article.html");
        return {
          ok: true,
          text: "已排版 " + r.bytes + " 字节" + (r.cover_added ? "（含首图）" : ""),
          artifacts: [{ name: "排版稿", path: htmlPath, kind: "file" }],
        };
      },
    },
  };
}

module.exports = { wechatContentExecutors, buildDraftPrompt, MIN_CHARS, MIN_HEADINGS };