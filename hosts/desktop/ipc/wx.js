"use strict";

/**
 * ipc/wx.js — 微信公众号（G-32）IPC 域（第 154 轮从 main.js 抽出）。
 *
 * 约定（所有 ipc/<domain>.js 同一套）：
 *   - 导出 register(ctx)：ctx = { ipcMain, dataRoot, repoRoot, upsertEnvLocal, fs, path }
 *   - 只在这里注册本域的 ipcMain.handle("bitbot:wx:*")，不引用 main.js 的其它局部变量
 *   - 由 ipc/index.js 按目录自动装配：新增一个域 = 在这个目录放一个文件；
 *     删除文件 = 整个域下线（热插拔，不用改 main.js 的加载清单）
 *   - 共享模块相对路径：开发态 hosts/desktop/ipc → ../../shared；打包后 desktop/ipc → ../../shared，
 *     两种布局深度一致（与 main.js 的 ../shared 对应）
 */

const fs = require("fs");
const path = require("path");

function register(ctx) {
  const ipcMain = ctx && ctx.ipcMain;
  const DATA_ROOT = ctx && ctx.dataRoot;
  const REPO_ROOT = ctx && ctx.repoRoot;
  const upsertDesktopEnvLocal = ctx && ctx.upsertEnvLocal;
  if (!ipcMain) throw new Error("ipc/wx.js: register(ctx) 缺 ipcMain");

/* ===========================================================================
 * 微信公众号（G-32）：把「选题 → 稿 → 审 → 排版 → 发布 → 跟踪 → 复盘」
 * 做成产品里的一个真功能。渲染层只调用这里的动作，绝不自己拼请求、自己判成功：
 * 发布成不成功只认微信返回的 media_id / publish_id。
 * ======================================================================== */
const wxMpMod = require("../../shared/wechat_mp");
const wxPipelineMod = require("../../shared/wechat_pipeline");

function wxMpClient() {
  return wxMpMod.createWechatMp({ dataRoot: DATA_ROOT, env: process.env });
}
function wxPipeline() {
  return wxPipelineMod.createWechatPipeline({ dataRoot: DATA_ROOT, mp: wxMpClient() });
}
/** 密钥只回显后 4 位：界面上要能确认「填对了」，但不能把密钥送回渲染层。 */
function wxMask(v) {
  const s = String(v || "");
  if (!s) return "";
  return s.length <= 4 ? "••••" : "••••" + s.slice(-4);
}
function wxConfigView() {
  /* 凭证两条来源：环境变量 + 「连接应用」落盘（connections.json / connection-secrets.json）。
     只看 env 会让界面填过的号一直显示「未配置」——2026-12-05 真机就是这么卡住的。 */
  const r = wxMpMod.resolveCredentials(process.env, DATA_ROOT);
  return {
    appid: wxMask(r.appid),
    appid_set: Boolean(r.appid),
    secret_set: Boolean(r.secret),
    dry_run: /^(1|true|yes|on)$/i.test(String(process.env.BITBOT_WX_MP_DRY_RUN || "")),
    source: r.source,
  };
}

ipcMain.handle("bitbot:wx:status", async () => {
  const mp = wxMpClient();
  let caps = null;
  try {
    caps = await mp.capabilities();
  } catch (err) {
    caps = { level: "none", can_draft: false, can_publish: false, can_read_stats: false, hint: String(err && err.message ? err.message : err) };
  }
  return { ok: true, config: wxConfigView(), capabilities: caps, data_root: DATA_ROOT };
});

ipcMain.handle("bitbot:wx:save", async (_e, patch) => {
  const p = patch && typeof patch === "object" ? patch : {};
  const write = {};
  if (typeof p.appid === "string") write.BITBOT_WX_MP_APPID = p.appid.trim();
  if (typeof p.secret === "string" && p.secret.trim()) write.BITBOT_WX_MP_SECRET = p.secret.trim();
  if (typeof p.dry_run === "boolean") write.BITBOT_WX_MP_DRY_RUN = p.dry_run ? "1" : "0";
  if (!Object.keys(write).length) return { ok: true, saved: [], config: wxConfigView() };
  try {
    const saved = upsertDesktopEnvLocal(write);
    /* 不再整份重载 .env.local 覆盖 process.env（见 bitbot:secrets:set 的说明）：
       upsertDesktopEnvLocal 已经把这一批键精确写进 process.env 了。 */
    return { ok: Boolean(saved && saved.ok), saved: Object.keys(write), config: wxConfigView(), path: saved && saved.path };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), config: wxConfigView() };
  }
});

ipcMain.handle("bitbot:wx:list", async () => {
  try {
    const pipe = wxPipeline();
    const { rendererSafeListRow } = require("../../shared/wechat_human_board");
    const { isInDraftBoxForHuman } = require("../../shared/wechat_draft_box");
    const board = typeof pipe.statusBoard === "function" ? pipe.statusBoard() : null;
    const byId = new Map((board && board.articles ? board.articles : []).map((r) => [r.id, r]));
    const articles = pipe.listArticles().map((a) => {
      let review = null;
      try {
        review = JSON.parse(fs.readFileSync(path.join(pipe.paths.articlesDir, a.id, "review.json"), "utf8"));
      } catch (_) { /* 没审过 */ }
      let pub = {};
      try {
        pub = JSON.parse(fs.readFileSync(path.join(pipe.paths.articlesDir, a.id, "publish.json"), "utf8"));
      } catch (_) { /* 没发过 */ }
      const human = byId.get(a.id) || (typeof pipe.describeArticle === "function" ? pipe.describeArticle(a) : null);
      return rendererSafeListRow({
        id: a.id,
        title: a.title,
        stage: a.stage,
        kind: a.kind,
        created_at: a.created_at,
        review_ok: review ? Boolean(review.ok) : null,
        blockers: review ? (review.blockers || []).length : 0,
        warns: review ? (review.warns || []).length : 0,
        has_html: fs.existsSync(path.join(pipe.paths.articlesDir, a.id, "article.html")),
        status: human ? human.status : "",
        detail: human ? human.detail : "",
        who: human ? human.who : "",
        you_do: human ? human.you_do : "",
        tone: human ? human.tone : "",
        in_draft_box: isInDraftBoxForHuman(pub),
        machine_ready: false,
      });
    });
    return {
      ok: true,
      articles,
      topics: pipe.rankTopics(),
      config: wxConfigView(),
      board: board
        ? {
            headline: board.headline,
            you_do: board.you_do,
            need_you: board.need_you,
            text: board.text,
            human_draft_box_count: board.human_draft_box_count,
            machine_ready_count: board.machine_ready_count,
            lanes: board.lanes,
          }
        : null,
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:board", async () => {
  try {
    const pipe = wxPipeline();
    if (typeof pipe.statusBoard !== "function") {
      return { ok: false, error: "status_board_unavailable" };
    }
    return pipe.statusBoard();
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:metrics", async (_e, payload) => {
  /* 阅读回填只在运行时里有一份实现（recordMetrics + 写 metrics.json）；
     运行时没起时如实回 unavailable，不在这里再写一遍盘 —— 两份实现必然分叉。 */
  return { ok: false, error: "runtime_unavailable", hint: "运行时没起，先在应用里重启运行时" };
});

ipcMain.handle("bitbot:wx:link", async (_e, payload) => {
  /* 人把「发出去的那条链接」粘过来：主进程去打开看一眼（渲染层没网），
     标题 + 正文样本两处都对得上，才把这篇记成已发并落 url。
     没验成一律如实回，不在这里替人断言「发了」。 */
  const p = payload && typeof payload === "object" ? payload : {};
  const id = String(p.id || "").trim();
  const text = String(p.text || "").trim();
  if (!id) return { ok: false, code: "no_article", hint: "缺稿件 id" };
  if (!text) return { ok: false, code: "no_url", hint: "先粘一条文章链接" };
  try {
    const link = require("../../shared/wechat_link");
    const pipe = wxPipeline();
    const url = link.pickUrl(text);
    if (!url) return { ok: false, code: "no_url", hint: "没从这段话里看出链接（只认 mp.weixin.qq.com/s/…）" };
    const expect = pipe.linkExpect(id);
    const v = await link.verify(url, { expectSample: expect.sample });
    if (!v.ok) return Object.assign({ ok: false, id }, v);
    const titleSame = link.sameTitle(expect.title, v.title);
    const r = pipe.recordLink(id, {
      url: v.url,
      url_title: v.title,
      url_biz: v.biz,
      url_mid: v.mid,
      url_idx: v.idx,
      sample_found: v.sample_found,
      title_same: titleSame,
      at: v.at,
    });
    return Object.assign({}, r, {
      ok: Boolean(r && r.ok),
      local_title: expect.title,
      url_title: v.title,
      bytes: v.bytes,
      board: r && r.ok ? pipe.statusBoard() : null,
    });
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:attest", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const id = String(p.id || "").trim();
  if (!id) return { ok: false, code: "no_article", hint: "缺稿件 id" };
  try {
    const pipe = wxPipeline();
    const r = pipe.attestPublished(id, { by: String(p.by || "human"), note: String(p.note || "") });
    return Object.assign({}, r, { board: r && r.ok ? pipe.statusBoard() : null });
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:article", async (_e, id) => {
  try {
    const pipe = wxPipeline();
    const art = pipe.loadArticle(String(id || ""));
    const dir = path.join(pipe.paths.articlesDir, art.id);
    const readOr = (name) => {
      try { return fs.readFileSync(path.join(dir, name), "utf8"); } catch (_) { return ""; }
    };
    const readJsonOr = (name) => {
      try { return JSON.parse(readOr(name)); } catch (_) { return null; }
    };
    return {
      ok: true,
      article: art,
      draft: readOr("draft.md"),
      html: readOr("article.html"),
      path_html: path.join(dir, "article.html"),
      path_draft: path.join(dir, "draft.md"),
      review: readJsonOr("review.json"),
      meta: readJsonOr("meta.json") || {},
      metrics: readJsonOr("metrics.json") || { samples: [] },
      published: readJsonOr("publish.json") || {},
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:run", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const action = String(p.action || "");
  const id = String(p.id || "");
  try {
    const pipe = wxPipeline();
    if (action === "topicAdd") {
      if (!String(p.title || "").trim()) return { ok: false, error: "标题不能为空" };
      return { ok: true, topic: pipe.addTopic({ title: String(p.title).trim(), kind: p.kind || "", evidence: p.evidence || "", heat: Number(p.heat) || 0 }) };
    }
    if (action === "importPlan") {
      const planFile = p.plan || path.join(REPO_ROOT || "", "docs/wechat-content/2026-12-content-plan.md");
      if (!fs.existsSync(planFile)) return { ok: false, error: "找不到排期文件：" + planFile };
      const md = fs.readFileSync(planFile, "utf8");
      const rows = String(md).split(/\r?\n/).filter((l) => /^\|\s*W\d/.test(l)).map((line) => {
        const cells = line.split("|").slice(1, -1).map((c) => c.trim());
        return { week: cells[0], date: cells[1], title: cells[2], kind: cells[3], evidence: cells[cells.length - 1] };
      }).filter((r) => r.title);
      const existing = new Set(pipe.rankTopics().map((t) => t.title));
      let added = 0;
      for (const r of rows) {
        if (existing.has(r.title)) continue;
        const evidence = /^https?:\/\/|^docs\/|^data\//.test(r.evidence || "") ? r.evidence : "";
        pipe.addTopic({ title: r.title, kind: r.kind || "", evidence, heat: 0, note: `${r.week} ${r.date}｜证据要求：${r.evidence}` });
        added += 1;
      }
      return { ok: true, rows: rows.length, added };
    }
    if (action === "new") {
      const art = pipe.newArticle({ title: p.title, kind: p.kind || "", topicId: p.topic_id || "" });
      return { ok: true, id: art.id };
    }
    if (!id) return { ok: false, error: "缺 id" };
    if (action === "draft") {
      pipe.saveDraft(id, String(p.markdown || ""));
      return { ok: true };
    }
    if (action === "review") {
      return { ok: true, review: pipe.reviewArticle(id) };
    }
    if (action === "design") {
      /* 与 CLI 同一条路：没图的稿自己出一张首图（publish_readiness 第一条就是「正文一张图都没有」）。
         有图则一张不动。 */
      const r = pipe.ensureLeadImage(id);
      return { ok: true, bytes: r.bytes, cover_generated: r.cover_generated === true, cover_error: r.cover_error || "" };
    }
    if (action === "publish") {
      return await pipe.publishDraft(id);
    }
    if (action === "live") {
      return await pipe.goLive(id, { confirm: p.confirm === true });
    }
    /* 人发完点一下的那条路：不调微信接口，只把「人确认已发」记进 publish.json 并进 track。
       未认证号 freepublish 恒 48001，群发只能人点；这一步代替「回终端跑 track」。 */
    if (action === "attest") {
      const r = pipe.attestPublished(id, { by: String(p.by || "human"), note: String(p.note || "") });
      return Object.assign({}, r, { board: r && r.ok ? pipe.statusBoard() : null });
    }
    if (action === "track") {
      /* 只写人真给的项：没给的不补 0（第 92 轮，D-067）。 */
      const metrics = { source: "manual" };
      for (const [key, raw] of [["read", p.read], ["share", p.share], ["comment", p.comment], ["new_followers", p.followers]]) {
        const n = Number(raw);
        if (raw !== undefined && raw !== null && raw !== "" && Number.isFinite(n) && n >= 0) metrics[key] = Math.round(n);
      }
      pipe.recordMetrics(id, metrics);
      return { ok: true, evaluate: pipe.evaluate(id) };
    }
    if (action === "report") {
      const r = pipe.weeklyReport({ from: p.from, to: p.to });
      const outDir = path.join(REPO_ROOT || "", "docs/wechat-content/06-analysis");
      try {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, `week-${String(p.from || "latest").replace(/-/g, "")}.md`), r.markdown);
      } catch (_) { /* 报告写不进 docs 也要把内容回给界面 */ }
      return { ok: true, report: r };
    }
    return { ok: false, error: "未知动作：" + action };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});
}

module.exports = { register };
