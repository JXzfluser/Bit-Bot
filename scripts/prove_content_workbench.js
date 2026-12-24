#!/usr/bin/env node
"use strict";

/**
 * prove_content_workbench — 内容工作台选房 + strip 文案（不进内核）
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const vm = require("vm");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const { readUiSource } = require("./lib_ui_source");
const { readMainSource } = require("./lib_main_source"); /* 第 155 轮：IPC 域拆到 ipc/*.js 后合并读（本地 helper 收敛到公共库） */
const {
  pickLiveContentRoom,
  pickWorkbenchArticle,
  workbenchStripCopy,
  publishHandoffTitle,
  feltLoopView,
  humanBoardView,
} = require(path.join(REPO, "hosts/desktop/content_workbench.js"));

let pass = 0;
let fail = 0;
const ok = (m) => {
  pass++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  fail++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 220) : ""));
};

console.log("Content workbench proof");

{
  const hit = pickLiveContentRoom([
    { id: "a1", title: "归档·旧内容组", members: [1, 2, 3, 4] },
    { id: "r1", title: "自媒体内容团队", members: [1, 2, 3, 4, 5] },
  ]);
  if (hit && hit.roomId === "r1" && /preferred/.test(hit.reason)) ok("U1 优先自媒体内容团队，跳过归档");
  else bad("U1", JSON.stringify(hit));
}

{
  const hit = pickLiveContentRoom([
    { id: "x", title: "归档工厂", members: [1, 2, 3] },
    { id: "y", title: "公众号内容工厂", members: [1, 2] },
  ]);
  if (hit && hit.roomId === "y") ok("U2 次选公众号内容工厂");
  else bad("U2", JSON.stringify(hit));
}

{
  const hit = pickLiveContentRoom([
    { id: "z", title: "内容协作室", members: ["a", "b", "c"] },
    { id: "w", title: "闲聊", members: ["a", "b", "c", "d"] },
  ]);
  if (hit && hit.roomId === "z" && hit.reason === "content_title_ge3_members") {
    ok("U3 标题含「内容」且 ≥3 成员");
  } else bad("U3", JSON.stringify(hit));
}

{
  const hit = pickLiveContentRoom([
    { id: "a", title: "归档·内容", members: [1, 2, 3, 4] },
    { id: "b", title: "闲聊", members: [1] },
  ]);
  if (hit === null) ok("U4 无可选内容房 → null");
  else bad("U4", JSON.stringify(hit));
}

{
  const art = pickWorkbenchArticle({
    need_you: [{ id: "art-1", title: "待发甲" }],
    bot_doing: [{ id: "art-2", title: "推进乙" }],
  });
  if (art && art.id === "art-1") ok("U5 打开成稿优先 need_you[0]");
  else bad("U5", JSON.stringify(art));
}

{
  const copy = workbenchStripCopy({
    ok: true,
    headline: "有 2 篇已经进了微信草稿箱。",
    you_do: "打开微信公众号后台 → 草稿箱",
    need_you: [{ id: "a", title: "稿甲" }, { id: "b", title: "稿乙" }],
  });
  if (
    copy.level === 2 &&
    /人发|这一篇/.test(copy.headline) &&
    /稿甲/.test(copy.detail) &&
    /先别动/.test(copy.detail + copy.youDo + (copy.noiseLine || "")) &&
    copy.copyTitle === "稿甲" &&
    /发这一篇/.test(copy.welcomeCta || "") &&
    !/media_id/i.test(copy.headline + copy.detail + copy.youDo)
  ) {
    ok("U6 strip L2 单篇主 CTA + 噪声线且无 media_id");
  } else bad("U6", JSON.stringify(copy));
}

{
  if (typeof feltLoopView !== "function") bad("U6b", "feltLoopView missing");
  else {
    const f = feltLoopView({
      ok: true,
      need_you: [{ id: "a", title: "一张图看懂我们的 Agent 怎么跑完一件事" }],
    });
    if (f.level === 2 && f.copy_title && /发这一篇/.test(f.welcome_cta)) ok("U6b feltLoopView L2");
    else bad("U6b", JSON.stringify(f));
  }
}

{
  /* U6c：L2 卡片上的「另有 N 篇在箱」只能出现一次。
     事故：you_do 拼了 noise_line，卡片又单独渲染 noise_line ⇒ 同一句两遍。 */
  const f = feltLoopView({
    ok: true,
    need_you: [
      { id: "a", title: "一张图看懂我们的 Agent 怎么跑完一件事" },
      { id: "b", title: "第二篇" },
      { id: "c", title: "第三篇" },
    ],
  });
  const occurrences = f.noise_line ? String(f.you_do || "").split(f.noise_line).length - 1 : 0;
  if (occurrences === 0) ok("U6c you_do 不再复述 noise_line");
  else bad("U6c", JSON.stringify({ you_do: f.you_do, noise_line: f.noise_line }));
}

{
  const title = publishHandoffTitle({
    need_you: [{ id: "a", title: "一张图看懂我们的 Agent" }],
    bot_doing: [{ id: "b", title: "推进中" }],
  });
  const empty = publishHandoffTitle({
    need_you: [],
    bot_doing: [{ id: "b", title: "推进中" }],
  });
  if (title === "一张图看懂我们的 Agent" && empty === "") ok("U7 人发交接标题只在 need_you 时给出");
  else bad("U7", JSON.stringify({ title, empty }));
}

{
  const view = humanBoardView({
    ok: true,
    headline: "有 1 篇已经进了微信草稿箱。",
    you_do: "打开微信公众号后台",
    text: "有 1 篇\nmedia_id=SHOULD_NOT_LEAK",
    need_you: [{ id: "a", title: "稿甲", media_id: "SECRET_MID", who: "you" }],
    bot_doing: [],
  });
  const blob = JSON.stringify(view);
  if (
    view.ok &&
    view.copy_title === "稿甲" &&
    view.need_you[0] &&
    view.need_you[0].title === "稿甲" &&
    !/SECRET_MID/.test(blob) &&
    !/"media_id"/.test(blob)
  ) {
    ok("U8 humanBoardView 剥 media_id");
  } else bad("U8", blob.slice(0, 280));
}

{
  const html = readUiSource(REPO);
  const hasScript = /content_workbench\.js/.test(html);
  const hasCta = /welcome-workbench-cta|进入内容工作台/.test(html);
  const hasStrip = /content-workbench-strip|workbench-strip/.test(html);
  const hasCopy = /wb-copy-title|复制标题/.test(html);
  if (hasScript && hasCta && hasStrip && hasCopy) ok("S1 index.html 挂 script + 主 CTA + strip + 复制标题");
  else bad("S1", JSON.stringify({ hasScript, hasCta, hasStrip, hasCopy }));
}

{
  /* 第 66 轮：输入卡里那条「先发这一篇」原来 143px 高、按钮横排且把标题拼进
     按钮文字（「打开成稿 · 一篇稿只让我做 2 次判断…」），687px 里挤成三行。
     钉住三条：① 按钮只写动作、标题进 title；② 旁注并进结论的 title、不占行；
     ③ 两个动作竖排在右侧窄列（横排会把左列结论挤断行）。 */
  const desk = readUiSource(REPO);
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
  const stripCss = css.slice(css.indexOf("#content-workbench-strip.workbench-strip"));
  ok("S3 输入卡工作条只留两行：按钮不拼长标题、旁注进 title、动作竖排",
    !/"打开成稿 · " \+ art\.title\.slice/.test(desk) &&
    /headlineEl\.title = String\(copy\.headline \|\| ""\) \+ " · " \+ note/.test(desk) &&
    /flex-direction: column/.test(stripCss) &&
    /\.wb-headline \{[\s\S]{0,220}white-space: nowrap/.test(stripCss));
}

{
  /* 第 67 轮：人发一篇要带走的是正文。真机踩到两层坑：
     ① runtime 的 wechat.pipeline.get 只回「preview + sha1」（不回整篇正文是它的边界），
        界面拿它拼正文只会得到 [object Object]；
     ② 渲染端 navigator.clipboard.write 在非用户手势下被拒（Write permission denied）。
     所以正文必须由主进程读文件、主进程写剪贴板，双格式（html 保样式 / text 兜纯文本），
     正文不回渲染端。 */
  const mainSrc = readMainSource(REPO);
  const preSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const deskSrc = readUiSource(REPO);
  const rtSrc = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
  ok("S4 复制正文走主进程：读 article.html + draft.md，双格式写剪贴板",
    /ipcMain\.handle\("bitbot:copy-article-body"/.test(mainSrc) &&
    /readOr\("article\.html"\)/.test(mainSrc) &&
    /readOr\("draft\.md"\)/.test(mainSrc) &&
    /clipboard\.write\(text \? \{ text, html \}/.test(mainSrc) &&
    /copyArticleBody: \(articleId\) => invoke\("bitbot:copy-article-body", articleId\)/.test(preSrc) &&
    /window\.bitbot\.copyArticleBody/.test(deskSrc) &&
    !/\{ ok: true, id: art\.id[^}]*html: html\.slice/.test(mainSrc));
  /* IPC 侧 preload 会把 id 当裸参数传进 runtime；不归一就永远 article_id_required。 */
  ok("S5 runtime 的 pipeline.get/advance/override 兼容裸 id 入参",
    (rtSrc.match(/const p0 = \(payload && typeof payload === "object"\) \? payload : \{ id: payload \};/g) || []).length === 3);
}

{
  const wxSrc = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
  if (/cmd === "board"/.test(wxSrc) && /humanBoardView/.test(wxSrc)) ok("S2 wx.js 有 board 子命令");
  else bad("S2", "missing board");
}

function cdpUp() {
  return new Promise((resolve) => {
    const req = http.get("http://127.0.0.1:9333/json/list", { timeout: 800 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

/* ── A· 人发完点一下：attest 的落盘契约 ───────────────────────────
   未认证号 freepublish 恒 48001，群发只能人点；这一步的凭据就是人点的那一下。
   门禁锁三件事：只认待发、二次点击幂等、别的阶段一个字节都不动。 */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-attest-"));
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => Date.parse("2026-12-14T10:00:00Z") });
  const dir = pipe.paths.articlesDir;
  const mk = (id, stage, pub) => {
    const d = path.join(dir, id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({ id, title: id, stage, history: [], created_at: "2026-12-13" }));
    fs.writeFileSync(path.join(d, "draft.md"), "# hi");
    if (pub) fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify(pub));
  };
  mk("ready", "publish", { mode: "draft", media_id: "M1", at: "2026-12-13T00:00:00Z" });
  mk("early", "design", null);
  mk("gone", "publish", { mode: "draft", media_id: "M2", deleted_from_draft_box: true });

  const r1 = pipe.attestPublished("ready", { by: "owner" });
  const pub = JSON.parse(fs.readFileSync(path.join(dir, "ready/publish.json"), "utf8"));
  const st = JSON.parse(fs.readFileSync(path.join(dir, "ready/state.json"), "utf8"));
  if (r1.ok && r1.already === false && st.stage === "track" && pub.publish_id === "manual-20261214"
      && pub.attested && pub.attested.by === "owner" && pub.live_at) {
    ok("A1 人确认已发：publish_id=manual-* + attested + stage→track");
  } else bad("A1", JSON.stringify({ r1, st: st.stage, pub }));

  const r2 = pipe.attestPublished("ready", { by: "owner" });
  if (r2.ok && r2.already === true && r2.publish_id === "manual-20261214") ok("A2 二次点击幂等（already，不重写）");
  else bad("A2", JSON.stringify(r2));

  if (pipe.attestPublished("early").code === "not_ready" && !fs.existsSync(path.join(dir, "early/publish.json"))) {
    ok("A3 没进待发的稿点不动，也不写 publish.json");
  } else bad("A3", "not_ready 未生效或写了文件");

  if (pipe.attestPublished("gone").code === "removed") ok("A4 已从草稿箱移除的稿不能记成已发");
  else bad("A4", "removed 未生效");

  const desc = pipe.describeArticle(JSON.parse(fs.readFileSync(path.join(dir, "ready/state.json"), "utf8")));
  if (desc.who === "done" && /人确认/.test(String(desc.detail || ""))) ok("A5 attest 的账不冒充微信回执（详情写「人确认」）");
  else bad("A5", JSON.stringify(desc));

  const board = pipe.statusBoard();
  if (Array.isArray(board.done) && board.done.some((x) => x.id === "ready")
      && !board.need_you.some((x) => x.id === "ready")) ok("A6 记完之后：这片进 done，不再催人发");
  else bad("A6", JSON.stringify({ done: (board.done || []).map((x) => x.id), need: (board.need_you || []).map((x) => x.id) }));
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ── A· 界面与壳的三处接线（静态） ─────────────────────────────── */
{
  const html = readUiSource(REPO);
  const pre = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const main = readMainSource(REPO);
  if (/id="wb-attest"/.test(html) && /wbAttestBtn/.test(html)) ok("A7 工作条有一个「我已在后台发表」键");
  else bad("A7", "缺 #wb-attest 或文案键");
  if (/attBtn\.hidden = !\(art && art\.id && copy\.canAttest\)/.test(html)) ok("A8 只在有稿等人点发表时出现（第二次发表也有入口）");
  else bad("A8", "可见条件不在 L2");
  if (/attestWorkbenchPublished/.test(html) && /closest\("#wb-attest"\)/.test(html)) ok("A9 点击走 attestWorkbenchPublished（不另开页面）");
  else bad("A9", "点击未接线");
  if (/attest:\s*\(id, opt\) => invoke\("bitbot:wx:attest"/.test(pre) && /"bitbot:wx:attest": "wechat\.pipeline\.attest"/.test(pre)) ok("A10 preload 给 wx.attest，且走岔路口到运行时");
  else bad("A10", "preload 缺 wx.attest 或没走岔路口");
  if (/action === "attest"/.test(main) && /attestPublished/.test(main)) ok("A11 主进程 action=attest → pipeline.attestPublished");
  else bad("A11", "主进程未接 attest");
  const langs = ["我已在后台发表", "我已在後台發表", "I published it"];
  if (langs.every((t) => html.includes(t))) ok("A12 三语文案齐");
  else bad("A12", "缺语言：" + langs.filter((t) => !html.includes(t)).join(","));
}

/* ── B· 发完之后那一段：板自己带北极星数，条子才翻得到 L3 ──────────
   76 轮之前 feltLoopView 只拿 board 调、没有 north，level 永远停在 L1/L2：
   人点完「我已在后台发表」，条子还喊「去发表」。这里锁住两件事：
   ① board.north 的两个数与 north_star 同口径；② 已发但没阅读样本时，
   条子说的是「还差一次阅读回填」，不是「本周已有回填」。 */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-north-"));
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => Date.parse("2026-12-14T02:00:00Z") });
  const dir = pipe.paths.articlesDir;
  const mk = (id, stage, pub) => {
    const d = path.join(dir, id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({ id, title: id, stage, history: [], created_at: "2026-12-13T00:00:00Z" }));
    fs.writeFileSync(path.join(d, "draft.md"), "# hi");
    if (pub) {
      /* 进箱的那份必须是一份真能发的门面：正文有图、摘要成句、封面在。
         第 82 轮起「在箱」还要过门面闸，光有 media_id 不够了。 */
      fs.writeFileSync(
        path.join(d, "article.html"),
        '<p><img data-local="cards/arch-01.png" alt="图" src="file:///x.png">'
          + "把结论摆在最前面：读者第一眼看到的是图、封面、摘要，不是正文字数。".repeat(4)
          + "</p>\n"
      );
      fs.writeFileSync(
        path.join(d, "meta.json"),
        JSON.stringify({ title: id, digest: "先发这一篇，发完回来回填阅读数。", thumb_media_id: "thumb-" + id })
      );
      fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify(pub));
      /* mtime 早于推箱：本机这份就是推上去的那份。 */
      const at = Date.parse(pub.at || "") || 0;
      if (at) fs.utimesSync(path.join(d, "article.html"), new Date(at - 2000), new Date(at - 2000));
    }
  };
  mk("pub1", "publish", { mode: "draft", media_id: "M1", at: "2026-12-13T00:00:00Z" });

  const b0 = pipe.statusBoard();
  const n0 = b0.north || {};
  const wk = new Date(n0.week_from || 0);
  if (n0.published_this_week === 0 && n0.reads_n === 0 && wk.getDay() === 1 && wk.getHours() === 0) {
    ok("B1 板自带 north：本周已发 0 / 阅读样本 0，周起点是本地周一 00:00");
  } else bad("B1", JSON.stringify(n0));

  const f0 = feltLoopView(b0);
  if (f0.level === 2 && !f0.needs_reads) ok("B2 有稿在箱、本周还没发 → L2（不误报已发）");
  else bad("B2", JSON.stringify({ level: f0.level, needs: f0.needs_reads }));

  pipe.attestPublished("pub1", { by: "owner" });
  const b1 = pipe.statusBoard();
  const n1 = b1.north || {};
  if (n1.published_this_week === 1 && n1.latest_published && n1.latest_published.id === "pub1") {
    ok("B3 人记完账：本周已发 +1，且带出「刚发的是哪篇」");
  } else bad("B3", JSON.stringify(n1));

  const f1 = feltLoopView(b1);
  /* 第 92 轮起这一格的口气随数据窗口变：刚发出去时说「数据还在长」，
     窗口过了才说「还差一次阅读回填」。两种都不许冒充「已有阅读回填」。 */
  if (f1.level === 3 && f1.needs_reads && /待回填/.test(f1.level_label)
      && !/已有阅读回填/.test(f1.strip_headline)
      && /(数据还在长|还差一次阅读回填)/.test(f1.strip_headline)
      && /填/.test(f1.you_do)) {
    ok("B4 已发未回填：L3 说「还差一次回填」，数据窗口未到时说清还要等（不说「已有回填」）");
  } else bad("B4", JSON.stringify({ level: f1.level, label: f1.level_label, head: f1.strip_headline, you: f1.you_do }));

  const copy1 = workbenchStripCopy(b1);
  if (copy1.level === 3 && copy1.needsReads && copy1.article && copy1.article.id === "pub1") {
    ok("B5 条子指着刚发出去的那篇（不是等人发的那篇）");
  } else bad("B5", JSON.stringify({ level: copy1.level, needs: copy1.needsReads, art: copy1.article }));

  /* 没有样本时不许挂 0：条子上写「阅读 0」会被读成「这篇没人看」。 */
  if (n1.reads_n === 0 && n1.reads_value === null) ok("B17 没有阅读样本时不给数字（0 不冒充「没人看」）");
  else bad("B17", JSON.stringify({ n: n1.reads_n, v: n1.reads_value }));

  pipe.recordMetrics("pub1", { read: 320, share: 3 });
  const b2 = pipe.statusBoard();
  const f2 = feltLoopView(b2);
  /* 「有回填」不是信息，「读了多少」才是：条子要把 320 说出来。 */
  if ((b2.north || {}).reads_value === 320 && f2.reads_value === 320 && /阅读 320/.test(f2.strip_headline)) {
    ok("B18 回填后条子带实际阅读数（「阅读 320」），不只会说「有回填」");
  } else bad("B18", JSON.stringify({ north: b2.north, v: f2.reads_value, head: f2.strip_headline }));
  if ((b2.north || {}).reads_n === 1 && f2.level === 3 && !f2.needs_reads && /已回填阅读/.test(f2.level_label)) {
    ok("B6 填进阅读数：north 读到样本，条子翻到「已回填阅读」且不再要数字");
  } else bad("B6", JSON.stringify({ north: b2.north, level: f2.level, needs: f2.needs_reads, label: f2.level_label }));

  const b3 = Object.assign({}, b2, { north: Object.assign({}, b2.north, { latest_published: { id: "pub1", title: "pub1" } }) });
  const nextNeed = [{ id: "pub2", title: "下一篇", in_draft_box: true, who: "you" }];
  const b4 = Object.assign({}, b3, { need_you: nextNeed });
  const c4 = workbenchStripCopy(b4);
  if (c4.level === 3 && c4.canAttest && c4.article && c4.article.id === "pub2" && !c4.needsReads) {
    ok("B15 本周已闭环、箱里还有稿：条子指向下一篇，且还能记账");
  } else bad("B15", JSON.stringify({ level: c4.level, can: c4.canAttest, art: c4.article, needs: c4.needsReads }));

  /* 等回填这一刻：箱里明明还有稿，但这一步要人做的是填数字，
     不能再摆一颗「我已在后台发表」把注意力拉走。 */
  const c5 = workbenchStripCopy({
    ok: true,
    need_you: [{ id: "pub2", title: "下一篇", in_draft_box: true, who: "you" }],
    bot_doing: [],
    done: [],
    north: { published_this_week: 1, reads_n: 0, latest_published: { id: "pub1", title: "pub1" } },
  });
  if (c5.level === 3 && !c5.canAttest && c5.article && c5.article.id === "pub1") {
    ok("B16 等回填时不摆「我已在后台发表」（这一步已经做完了）");
  } else bad("B16", JSON.stringify({ level: c5.level, can: c5.canAttest, art: c5.article }));

  const l2 = feltLoopView({ ok: true, need_you: [{ id: "x", title: "待发稿" }], bot_doing: [], north: { published_this_week: 0, reads_n: 0 } });
  if (l2.level === 2) ok("B7 板上 north 为 0 时不越级（L2 仍是 L2）");
  else bad("B7", String(l2.level));

  /* 北极星数的是「这一周推了几篇到待发」。箱里压着十几篇时，人要审的应该是
     这一周刚交的那一篇 —— 旧稿退回噪声，否则本周的产出永远排在最后。 */
  const mkFresh = (id, at) => {
    const d = path.join(dir, id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({
      id, title: id, stage: "design", history: [{ at, stage: "design", note: "排版完成" }], created_at: at,
    }));
    fs.writeFileSync(path.join(d, "draft.md"), "# hi");
    fs.writeFileSync(path.join(d, "review.json"), JSON.stringify({ ok: true, blockers: [] }));
  };
  mkFresh("fresh1", "2026-12-14T01:00:00Z");
  const b5 = pipe.statusBoard();
  const fr = (b5.north || {}).new_ready_this_week;
  if (fr && fr.id === "fresh1") ok("B19 本周推到待发的那一篇在 north 里点得到名");
  else bad("B19", JSON.stringify(b5.north));

  const b6 = Object.assign({}, b5, {
    need_you: [
      { id: "old1", title: "两周前就躺在箱里的旧稿", who: "you", in_draft_box: true },
      { id: "fresh1", title: "这周刚推到待发的稿", who: "you", in_draft_box: true },
    ],
  });
  const t6 = publishHandoffTitle(b6);
  if (/这周刚推到待发/.test(t6)) ok("B20 交接先推本周新稿，旧稿排在噪声里");
  else bad("B20", t6);
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ── B· 箱外那篇怎么交接：不许让人去搜一个搜不到的标题 ────────────── */
{
  const { buildPackage } = require(path.join(REPO, "hosts/shared/wechat_handoff.js"));
  const crypto = require("crypto");
  const sha1 = (t) => crypto.createHash("sha1").update(String(t || "")).digest("hex");

  const bBox = {
    ok: true,
    need_you: [
      { id: "box1", title: "箱里那篇", who: "you" },
      { id: "box2", title: "箱里第二篇", who: "you" },
    ],
    bot_doing: [{ id: "fresh9", title: "本周新稿", who: "bot", status: "本机已排版" }],
    north: { published_this_week: 0, reads_n: 0, new_ready_this_week: { id: "fresh9", title: "本周新稿" } },
  };
  const fBox = feltLoopView(bBox);
  if (fBox.handoff_mode === "box" && fBox.copy_title === "箱里那篇" && fBox.others_waiting === 1) {
    ok("B21 箱里有稿时先点箱里那篇（一键就能闭环），本周新稿不抢这次审批");
  } else bad("B21", JSON.stringify({ mode: fBox.handoff_mode, copy: fBox.copy_title, others: fBox.others_waiting }));
  if (/1 篇本机待发/.test(fBox.manual_line) && /wx\.js handoff/.test(fBox.manual_line)) {
    ok("B22 「箱里 1 篇 + 本机还压着 1 篇」说成两件事，且给出手动接力的命令");
  } else bad("B22", fBox.manual_line);

  const bLocal = {
    ok: true,
    need_you: [],
    bot_doing: [{ id: "fresh9", title: "本周新稿", who: "bot", status: "本机已排版" }],
    north: { published_this_week: 0, reads_n: 0 },
  };
  const fLocal = feltLoopView(bLocal);
  const copyLocal = workbenchStripCopy(bLocal);
  if (fLocal.handoff_mode === "local" && fLocal.copy_title === "本周新稿" && /paste\.html/.test(fLocal.you_do) && /全选复制/.test(fLocal.you_do)) {
    ok("B23 箱里空了只剩本机待发：交接改走手动接力，不再喊「去草稿箱搜标题」");
  } else bad("B23", JSON.stringify({ mode: fLocal.handoff_mode, copy: fLocal.copy_title, you: fLocal.you_do }));
  if (!copyLocal.canAttest) ok("B24 没进箱的稿不许点「我已在后台发表」（那是记账，不是发表）");
  else bad("B24", JSON.stringify({ can: copyLocal.canAttest }));

  const tmp2 = fs.mkdtempSync(path.join(require("os").tmpdir(), "wbh-"));
  const art = path.join(tmp2, "wechat-mp", "articles", "a1");
  fs.mkdirSync(path.join(art, "cards"), { recursive: true });
  const png = path.join(art, "cards", "cover-01.png");
  fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const draft = "# t\n\n摘要：这一行只为摘要框准备。\n\n正文里 \`node scripts/x.js\` 是个命令。\n";
  fs.writeFileSync(path.join(art, "draft.md"), draft);
  fs.writeFileSync(path.join(art, "article.html"),
    '<h1>甲稿</h1>\n<p><img data-local="' + png + '" /></p>\n<p>摘要：这一行只为摘要框准备。</p>\n<p>正文里 \`node scripts/x.js\` 是个命令。</p>');
  fs.writeFileSync(path.join(art, "review.json"), JSON.stringify({ ok: true, draft_sha1: sha1(draft) }));
  fs.writeFileSync(path.join(art, "meta.json"), JSON.stringify({ digest: "一句摘要。" }));
  fs.writeFileSync(path.join(art, "state.json"), JSON.stringify({ id: "a1", title: "甲稿", stage: "design" }));

  const pack = buildPackage({ dir: art, id: "a1" });
  const paste = pack.ok ? fs.readFileSync(pack.files.paste_html, "utf8") : "";
  if (pack.ok && pack.checks.review_fresh && pack.checks.title_len_ok) {
    ok("B25 handoff 出包：审稿对得上当前正文才给包（对不上就先让人重审）");
  } else bad("B25", JSON.stringify(pack));
  if (/data:image\/png;base64,/.test(paste) && !/data-local=/.test(paste)) {
    ok("B26 粘贴页把本地图内联成 data URI（双击打开就看得见图）");
  } else bad("B26", paste.slice(0, 200));
  if (!/摘要：这一行/.test(paste) && /font-family:Menlo/.test(paste)) {
    ok("B27 摘要行不重复进正文、反引号换成等宽块（粘进后台不露 Markdown 记号）");
  } else bad("B27", paste.slice(0, 400));
  const pgPart = paste.slice(paste.indexOf('<div id="pg">'));
  if ((paste.match(/<h1[\s>]/gi) || []).length === 1 && !/<h1[\s>]/i.test(pgPart)) {
    ok("B27b 排版稿正文开头的 h1 被剥掉，粘贴页只剩不可选的标题块");
  } else bad("B27b", (pgPart.match(/<h1[\s>][\s\S]*?<\/h1>/gi) || []).join(" | "));

  fs.writeFileSync(path.join(art, "review.json"), JSON.stringify({ ok: true, draft_sha1: "stale" }));
  const stale = buildPackage({ dir: art, id: "a1" });
  if (!stale.ok && stale.code === "review_stale") ok("B28 稿子改过没重审：出包被拦（不拿旧结论换新正文）");
  else bad("B28", JSON.stringify(stale));

  /* ── B51~B56 · 粘贴页自检：这东西是给人 ⌘A 全选复制走的 ────────── */
  const { verifyPaste } = require(path.join(REPO, "hosts/shared/wechat_handoff.js"));
  fs.writeFileSync(path.join(art, "review.json"), JSON.stringify({ ok: true, draft_sha1: sha1(draft) }));
  const good = buildPackage({ dir: art, id: "a1" });
  const goodPaste = good.files ? fs.readFileSync(good.files.paste_html, "utf8") : "";
  if (/user-select:\s*none/.test((goodPaste.match(/#hint\{[^}]*\}/) || [""])[0])
    && /user-select:\s*none/.test((goodPaste.match(/#head\{[^}]*\}/) || [""])[0])) {
    ok("B51 粘贴页的提示条和标题块都不随 ⌘A 复制（只有 user-select:none 挡得住 fixed 层）");
  } else bad("B51", (goodPaste.match(/#hint\{[^}]*\}|#head\{[^}]*\}/) || [""])[0]);
  if (good.ok && good.checks.paste_ok === true) ok("B52 好包自检通过，且照常出包");
  else bad("B52", JSON.stringify({ ok: good.ok, checks: good.checks }));

  /* 把某条规则的 user-select 抹掉，模拟「忘了锁」的坏包 */
  const stripLock = (html, id) =>
    html.replace(new RegExp("#" + id + "\\{[^}]*\\}"), (rule) =>
      rule.replace(/-webkit-user-select:\s*none;?/g, "").replace(/user-select:\s*none;?/g, ""));
  const loose = stripLock(goodPaste, "hint");
  const v1 = verifyPaste(loose, { tables: 1 });
  if (!v1.ok && v1.issues.some((x) => x.code === "hint_copyable")) ok("B53 提示条可复制 → 自检拦下（不让人粘完才发现）");
  else bad("B53", JSON.stringify(v1.issues));

  const headLoose = verifyPaste(stripLock(goodPaste, "head"), { tables: 1 });
  if (!headLoose.ok && headLoose.issues.some((x) => x.code === "head_copyable")) {
    ok("B53b 标题块可复制 → 自检拦下（粘到正文会重复一遍标题）");
  } else bad("B53b", JSON.stringify(headLoose.issues));

  const mdPaste = goodPaste.replace("</div>", "<p>**这一句是粗体没换</p><p>|---|</p></div>");
  const v2 = verifyPaste(mdPaste, { tables: 1 });
  if (!v2.ok && v2.issues.some((x) => x.code === "md_residue")) ok("B54 正文还露 Markdown 记号（** / 表格线）→ 自检拦下");
  else bad("B54", JSON.stringify(v2.issues));

  const drifted = verifyPaste(goodPaste, { tables: 3 });
  const absLeft = verifyPaste(goodPaste.replace(/data:image\/png;base64,[^"]*/, "/Users/zfl/a.png"), { tables: 1 });
  if (!drifted.ok && drifted.issues.some((x) => x.code === "table_drift")
    && !absLeft.ok && absLeft.issues.some((x) => x.code === "local_img_left")) {
    ok("B55 表格少了一张 / 图没内联 → 自检能指名道姓说哪一项坏了");
  } else bad("B55", JSON.stringify({ drifted: drifted.issues, absLeft: absLeft.issues }));

  const badH1 = verifyPaste(goodPaste.replace("<body>", "<body><h1>第二个标题</h1>"), { tables: 1 });
  if (!badH1.ok && badH1.issues.some((x) => x.code === "h1_count")) ok("B56 粘贴页多出第二个标题 → 自检拦下");
  else bad("B56", JSON.stringify(badH1.issues));

  /* 已经在公众号 CDN 上的外链图：出包，但记一条 warn 让人核一眼，不假装它一定还在 */
  const remoteImg = verifyPaste(goodPaste.replace(/src="data:image\/png;base64,[^"]*"/, 'src="http://mmbiz.qpic.cn/a.png"'), { tables: 0 });
  if (remoteImg.ok && remoteImg.warns.some((x) => x.code === "remote_img")) {
    ok("B59 外链图（mmbiz）只 warn 不拦：包照出，但写明「粘贴时看一眼还在不在」");
  } else bad("B59", JSON.stringify({ ok: remoteImg.ok, warns: remoteImg.warns, issues: remoteImg.issues }));

  fs.rmSync(tmp2, { recursive: true, force: true });
}

/* ── B57~B58 · 白名单这一格：把「你去查 IP」变成「加这一条」 ───────── */
{
  const acc = require(path.join(REPO, "hosts/shared/wechat_account.js"));
  const line = acc.doctorLine({ errcode: 40164, ip: "112.97.84.95" });
  const noIp = acc.doctorLine({ errcode: 40164, ip: "" });
  if (/112\.97\.84\.95/.test(line) && /IP 白名单/.test(line) && /doctor/.test(line)) {
    ok("B57 40164 时直接给出口 IP + 后台菜单路径 + 复验命令");
  } else bad("B57", line);
  if (/没查到/.test(noIp) && !/\d+\.\d+\.\d+\.\d+/.test(noIp)) ok("B57b 查不到 IP 就说查不到，不编一个出来");
  else bad("B57b", noIp);
  if (acc.doctorLine({ errcode: 0, ip: "1.2.3.4" }) === "" && acc.pickIpv4("当前 IP：112.97.84.95 来自于：中国 广东 深圳") === "112.97.84.95") {
    ok("B58 只在 40164 时开口；能从 ipip 那行字里抽出 IPv4");
  } else bad("B58", JSON.stringify({ none: acc.doctorLine({ errcode: 0 }), pick: acc.pickIpv4("当前 IP：112.97.84.95 来自于：中国 广东 深圳") }));
}

/* ── B29~B34 · 首图（本机离线出图） ─────────────────────────── */
{
  const cover = require(path.join(REPO, "hosts/shared/wechat_cover.js"));

  const long = cover.layoutTitle("草稿箱堆了 9 篇，5 篇是裸稿");
  const longOk = long.lines.length <= 2 && long.lines.length * long.fontSize * 1.2 <= 511 - 166 - 92;
  if (longOk) ok("B29 长标题两行内收口（" + long.fontSize + "px： " + long.lines.join(" / ") + "）");
  else bad("B29", JSON.stringify(long));
  if (long.lines.every((l) => !/^篇/.test(l))) ok("B29b 断行落在标点后，不把「9 篇」劈开");
  else bad("B29b", JSON.stringify(long.lines));

  const html = cover.buildCoverHtml({ title: "北极星还是 0", kind: "判断复盘", date: "2026-12-14" });
  if (/北极星还是 0/.test(html) && /判断复盘 · 2026-12-14/.test(html)) ok("B30 封面写标题 + 体裁 + 日期");
  else bad("B30", "缺标题或页眉");
  if (!/<img|src=|url\(|@import/.test(html)) ok("B30b 封面不引外部资源（headless 截图不用等网络）");
  else bad("B30b", "封面里有外链");

  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "bb-cover-"));
  fs.writeFileSync(path.join(tmp, "meta.json"), JSON.stringify({ title: "改了 78 轮界面，北极星还是 0" }));
  const chrome = cover.findChrome();
  if (!chrome) {
    ok("B31 本机没 Chrome：跳过出图（代码里给 no_chrome 提示，不静默失败）");
  } else {
    const r = cover.renderCover({ dir: tmp, date: "2026-12-14" });
    if (r.ok && r.w === 2400 && r.h === 1022) ok("B31 真出图 2400×1022（1200×511 @2x）");
    else bad("B31", JSON.stringify(r));
    const again = cover.renderCover({ dir: tmp, date: "2026-12-14" });
    if (!again.ok && again.code === "cover_exists") ok("B32 已有首图不覆盖（要重出得 --force）");
    else bad("B32", JSON.stringify(again));
    const forced = cover.renderCover({ dir: tmp, date: "2026-12-14", force: true });
    if (forced.ok) ok("B32b --force 才重出");
    else bad("B32b", JSON.stringify(forced));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

{
  /* 首图版式要按体裁分开：草稿箱缩略图里一排一模一样的深色块，等于没有封面。
     `deriveMark` 从第 79 轮就在算一个巨大数字，可 buildCoverHtml 从来没渲染过它——
     那张「巨大 0」是人手做的图。这里把这条断头路焊上。 */
  const cover = require(path.join(REPO, "hosts/shared/wechat_cover.js"));
  const T = "改了 78 轮界面，北极星还是 0";
  const hReview = cover.buildCoverHtml({ title: T, kind: "判断复盘", date: "2026-12-15" });
  const hTest = cover.buildCoverHtml({ title: T, kind: "实测", date: "2026-12-15" });
  const hBreak = cover.buildCoverHtml({ title: T, kind: "结果拆解", date: "2026-12-15" });

  if (cover.coverTheme("判断复盘").key === "review" && cover.coverTheme("实测").key === "test" && cover.coverTheme("结果拆解").key === "breakdown") {
    ok("B60 三种真体裁各归一版（判断复盘 / 实测 / 结果拆解）");
  } else bad("B60", JSON.stringify(["判断复盘", "实测", "结果拆解", ""].map((k) => cover.coverTheme(k).key)));

  const accents = new Set([hReview, hTest, hBreak].map((h) => (h.match(/#(?:f2f2f2|e8b04b|7fb2a8)/) || [""])[0]));
  if (accents.size === 3 && hReview !== hTest && hTest !== hBreak && hReview !== hBreak) {
    ok("B61 三版颜色、重心都不同（不是换一行页眉就算分体裁）");
  } else bad("B61", JSON.stringify([...accents]));

  if (/class="mk"[^>]*>78</.test(hReview) && /bottom:-168px/.test(hReview)) ok("B62 巨大数字真的渲出来了（压右下、被裁），不再是死参数");
  else bad("B62", (hReview.match(/class="mk"[^>]*>[^<]*/) || ["缺 mk"])[0]);

  const noDigit = cover.buildCoverHtml({ title: "Agent 接手周报后，我每周省下时间", kind: "实测" });
  if (!/class="mk"/.test(noDigit) && /class="tt"/.test(noDigit) && /top:166px/.test(noDigit)) {
    ok("B62b 标题没数字：不出空数字框，实测版退回常规纵向节奏");
  } else bad("B62b", (noDigit.match(/top:\d+px/g) || []).slice(0, 2).join(","));

  const emptyKind = cover.buildCoverHtml({ title: T, kind: "", date: "2026-12-15" });
  if (cover.coverTheme("").key === "review" && /class="tt"/.test(emptyKind) && /2026-12-15/.test(emptyKind)) {
    ok("B63 没体裁（14 篇里真有 1 篇）不空版面，落到复盘版，日期照留");
  } else bad("B63", emptyKind.slice(0, 120));

  const fit = ["判断复盘", "实测", "结果拆解"].every((k) => {
    const p = cover.coverLayout({ title: T, kind: k });
    return p.lay.lines.length <= 2 && p.lay.lines.length * p.lay.fontSize * 1.2 <= 511 - p.top - 26;
  });
  if (fit) ok("B64 三版标题都在两行内收口，不压页脚（511 − 起排 − 页脚）");
  else bad("B64", JSON.stringify(["判断复盘", "实测", "结果拆解"].map((k) => { const p = cover.coverLayout({ title: T, kind: k }); return [p.theme.key, p.top, p.lay.fontSize, p.lay.lines.length]; })));

  /* 第 323 轮真稿：排版器说第二行放得下，实际字符宽度超过行宽，浏览器折成三行，
     最后一个「坑」压住页脚。每一行都必须在行宽内，不能只看行数。 */
  const T2 = "给本地 Agent 接插件工具，我踩了 3 个坑";
  const badFit = ["", "实测"].filter((k) => {
    const p = cover.coverLayout({ title: T2, kind: k });
    const cap = Math.floor((1200 - 88 * 2) / p.lay.fontSize);
    return p.lay.lines.length > 2 || p.lay.lines.some((l) => cover.widthOf(l) > cap);
  });
  if (!badFit.length) ok("B64b 真稿标题（含英文/数字）每一行都不超行宽，浏览器不会再折出第三行");
  else bad("B64b", JSON.stringify(badFit.map((k) => cover.coverLayout({ title: T2, kind: k }).lay)));
}

{
  /* 首图是包的一部分：cards/cover-01.png 在 → article.html 顶上要带它；
     正文已经引用过就不重复。 */
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "bb-coverp-"));
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => Date.parse("2026-12-14T10:00:00Z") });
  const a = pipe.newArticle({ title: "封面进不进正文", kind: "实测" });
  const art = path.join(pipe.paths.articlesDir, a.id);
  fs.mkdirSync(path.join(art, "cards"), { recursive: true });
  fs.writeFileSync(path.join(art, "cards", "cover-01.png"), Buffer.alloc(64));
  fs.writeFileSync(path.join(art, "draft.md"), "第一段正文。\n");
  const r1 = pipe.renderHtml(a.id);
  if (r1.cover_added && /<img[^>]+data-local="[^"]*cover-01\.png"/.test(r1.html)) ok("B33 有首图就自动进 article.html 最前面");
  else bad("B33", JSON.stringify({ added: r1.cover_added, head: r1.html.slice(0, 160) }));
  fs.writeFileSync(path.join(art, "draft.md"), "![封面](cards/cover-01.png)\n\n第一段正文。\n");
  const r2 = pipe.renderHtml(a.id);
  if (!r2.cover_added && (r2.html.match(/cover-01\.png/g) || []).length === 1) ok("B34 正文已经引用了首图就不重复插");
  else bad("B34", JSON.stringify({ added: r2.cover_added, n: (r2.html.match(/cover-01\.png/g) || []).length }));
  fs.rmSync(tmp, { recursive: true, force: true });
}

{
  /* design 必带首图：没图的稿自己出一张，有图的不动。 */
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const cover = require(path.join(REPO, "hosts/shared/wechat_cover.js"));
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "bb-lead-"));
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => Date.parse("2026-12-14T10:00:00Z") });
  const a = pipe.newArticle({ title: "草稿箱堆了 9 篇，5 篇是裸稿", kind: "结果拆解" });
  pipe.saveDraft(a.id, "第一段正文，没有图。\n");
  if (!cover.findChrome()) {
    const r0 = pipe.ensureLeadImage(a.id);
    if (!r0.cover_generated && r0.cover_error === "no_chrome") ok("B35 没 Chrome 时如实报 no_chrome，不假装出了图");
    else bad("B35", JSON.stringify({ gen: r0.cover_generated, err: r0.cover_error }));
  } else {
    const r0 = pipe.ensureLeadImage(a.id);
    if (r0.cover_generated && /<img\b/.test(r0.html) && r0.cover_size === "2400×1022") {
      ok("B35 纯文字稿 design 时自己出一张首图（2400×1022）并进正文");
    } else bad("B35", JSON.stringify({ gen: r0.cover_generated, size: r0.cover_size }));
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  const tmp2 = fs.mkdtempSync(path.join(require("os").tmpdir(), "bb-lead2-"));
  const pipe2 = createWechatPipeline({ dataRoot: tmp2, mp: null, now: () => Date.parse("2026-12-14T10:00:00Z") });
  const b = pipe2.newArticle({ title: "已经有图的稿", kind: "实测" });
  const artB = path.join(pipe2.paths.articlesDir, b.id);
  fs.mkdirSync(path.join(artB, "cards"), { recursive: true });
  fs.writeFileSync(path.join(artB, "cards", "arch-01.png"), Buffer.alloc(64));
  pipe2.saveDraft(b.id, "![结构图](cards/arch-01.png)\n\n正文。\n");
  const r1 = pipe2.ensureLeadImage(b.id);
  if (!r1.cover_generated && !fs.existsSync(path.join(artB, "cards", "cover-01.png"))) {
    ok("B36 正文已经有图：不自作主张再添一张封面");
  } else bad("B36", JSON.stringify({ gen: r1.cover_generated }));
  fs.rmSync(tmp2, { recursive: true, force: true });
}

{
  /* 三条 design 入口（CLI / 主进程 / 运行时）走同一条「必带首图」的路。 */
  const mainSrc = readMainSource(REPO);
  const hfSrc = fs.readFileSync(path.join(REPO, "hosts/shared/host_ffi.js"), "utf8");
  const cliSrc = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
  const uses = (src) => /ensureLeadImage\(/.test(src);
  if (uses(cliSrc) && uses(mainSrc) && uses(hfSrc)) ok("B37 CLI / 主进程 / 运行时三条 design 入口都走 ensureLeadImage");
  else bad("B37", JSON.stringify({ cli: uses(cliSrc), main: uses(mainSrc), runtime: uses(hfSrc) }));
}

{
  /* 「箱里有稿」不等于「人点开能发」。第 82 轮在真数据上手核了箱里那 10 篇：
     1 篇正文 0 张图（纯文字长文），看板却把它算进「9 篇等你发」。
     人点开只会看到一屏字，然后回问「你说能发，图呢」。 */
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const { publishHandoff } = require(path.join(REPO, "hosts/shared/wechat_human_board.js"));
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "bb-face-"));
  const NOW = Date.parse("2026-12-14T10:00:00Z");
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => NOW });
  const LONG = "这一段先把结论说在前面：读者第一眼看到的是图、封面和摘要这几样东西，不是正文字数。".repeat(4);
  const put = (id, o) => {
    const dir = path.join(pipe.paths.articlesDir, id);
    fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "article.html"),
      "<p>" + (o.img ? '<img data-local="cards/arch-01.png" alt="图" src="file:///x.png">' : "") + LONG + "</p>\n"
    );
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ title: o.title, digest: o.digest, thumb_media_id: o.thumb }));
    fs.writeFileSync(path.join(dir, "publish.json"), JSON.stringify({ mode: "draft", media_id: "mid-" + id, at: o.at }));
    /* 推箱时刻由文件 mtime 判：改在推箱之前 = 本机就是推上去的那份。 */
    fs.utimesSync(path.join(dir, "article.html"), new Date(o.htmlAt), new Date(o.htmlAt));
  };
  const PUSHED = "2026-12-13T08:00:00Z";
  const pushedMs = Date.parse(PUSHED);

  const g = pipe.newArticle({ title: "这篇真能发", kind: "实测" });
  put(g.id, {
    img: true, digest: "六步里，人只在两个地方出现：选题过不过、这篇发不发。", thumb: "thumb-g",
    title: "这篇真能发", at: PUSHED, htmlAt: pushedMs - 2000,
  });
  const bare = pipe.newArticle({ title: "这篇是纯文字", kind: "结果拆解" });
  put(bare.id, {
    img: false, digest: "一篇没有图的稿，点开就是满屏的字。", thumb: "thumb-n",
    title: "这篇是纯文字", at: PUSHED, htmlAt: pushedMs - 2000,
  });
  const drift = pipe.newArticle({ title: "推箱后又改过", kind: "实测" });
  put(drift.id, {
    img: true, digest: "推箱之后又动过一次排版。", thumb: "thumb-d",
    title: "推箱后又改过", at: PUSHED, htmlAt: pushedMs + 60000,
  });

  const board = pipe.statusBoard();
  const needIds = (board.need_you || []).map((r) => String(r.id));
  if (needIds.length === 1 && needIds[0] === g.id) ok("B38 箱里那篇纯文字稿不再占「等你发」的名额");
  else bad("B38", JSON.stringify(needIds));

  const broken = (board.bot_doing || []).filter((r) => /箱里那版缺件/.test(String(r.status || "")));
  const bareRow = broken.find((r) => String(r.id) === bare.id);
  if (broken.length === 2 && bareRow && /一张图都没有/.test(String(bareRow.detail || ""))) {
    ok("B39 缺图的 / 推箱后又改过的都单列「箱里那版缺件」，并说清缺什么");
  } else bad("B39", JSON.stringify(broken.map((r) => [r.id, r.status, r.detail])));

  const felt = feltLoopView(board);
  const text = humanBoardView(board).text;
  if (/2 篇缺件/.test(felt.broken_line) && /别点它发表/.test(felt.broken_line)) {
    ok("B40 条子另起一句说「箱里另有 N 篇缺件」，不混进「已就绪」");
  } else bad("B40", JSON.stringify({ line: felt.broken_line }));
  if (/箱里另有 2 篇缺件/.test(text) && !/3 篇已就绪/.test(text)) {
    ok("B40b 文本板：缺件的点名，噪声只数真能发的");
  } else bad("B40b", String(text).slice(0, 400));

  const handoff = publishHandoff(board);
  if (handoff && handoff.mode === "box" && String(handoff.id) === g.id) ok("B41 交接只指向能发的那篇，不指缺件");
  else bad("B41", JSON.stringify(handoff));

  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ── B42~B48 · 「先发这一篇」凭什么：按值得发排，不按最新排 ──────────
   第 83 轮真跑 `wx board`：box 里 8 篇，主推的是 204 字、0 张表、
   人味 69 那篇，只因它是本周新稿；同一故事在箱里另有 1012 字版，
   箱里还压着 1381 字 / 人味 92 的。规则改成：厚度档 → 本周新稿 → 人味 → 图表。 */
{
  const pick = require(path.join(REPO, "hosts/shared/wechat_pick.js"));

  const row = (id, chars, tone, extra) => Object.assign({
    id, title: id, who: "you", status: "已在微信草稿箱",
    value: { chars, imgs: 1, tables: 1, humanness: tone },
  }, extra || {});

  /* 短稿不抢主推：哪怕它是本周新稿、哪怕它人味更高 */
  const thinVsThick = [
    row("短稿", 204, 69),
    row("长稿", 1381, 92),
    row("中稿", 900, 100),
  ];
  const p1 = pick.pickRow(thinVsThick, { freshId: "短稿" });
  if (p1 && p1.row.id === "长稿") ok("B42 短稿（204 字）不抢主推，本周新稿也只在本档内加分");
  else bad("B42", p1 && p1.row.id);
  const thinEntry = pick.rankRows(thinVsThick, {}).find((e) => e.row.id === "短稿");
  if (thinEntry && thinEntry.thin && /短稿/.test(pick.whyText(thinEntry))) {
    ok("B43 短稿被标出来（why 里写明「短稿，箱里只剩它才发」），不是悄悄沉底");
  } else bad("B43", pick.whyText(thinEntry));

  /* 同档内不再比字数：1507 vs 1495 差 12 个字不该决定谁先发 */
  const sameTier = [row("甲", 1507, 87), row("乙", 1495, 92)];
  const p2 = pick.pickRow(sameTier, {});
  if (p2 && p2.row.id === "乙") ok("B44 同档只认人味：1507 字人味 87 不压过 1495 字人味 92");
  else bad("B44", p2 && p2.row.id);

  /* 档与档之间才分先后：新稿短一档就不抢 */
  const freshLower = [row("本周新稿", 400, 95), row("旧稿", 1200, 80)];
  if (pick.pickRow(freshLower, { freshId: "本周新稿" }).row.id === "旧稿") {
    ok("B45 本周新稿短一档时不抢主推（新不是唯一理由）");
  } else bad("B45", "取了新稿");
  const freshSame = [row("本周新稿", 1250, 90), row("旧稿", 1250, 90)];
  if (pick.pickRow(freshSame, { freshId: "本周新稿" }).row.id === "本周新稿") {
    ok("B46 同档同人味时，本周新稿先审（第 79 轮那条理由还在，只是降为加分）");
  } else bad("B46", "取了旧稿");

  /* 没有 value 的老数据：顺序原样，别让读不到的字段打乱板 */
  const noValue = [{ id: "老1", title: "老1" }, { id: "老2", title: "老2" }];
  const r3 = pick.rankRows(noValue, { freshId: "老2" });
  if (r3.map((e) => e.row.id).join(",") === "老1,老2") ok("B47 没有厚度数据时保持原顺序（老数据不因新规则乱跳）");
  else bad("B47", r3.map((e) => e.row.id).join(","));

  /* 板文案：主推要能说出理由；噪声列表不许再把主推自己列一遍 */
  const bWhy = {
    ok: true,
    need_you: [
      { id: "旧A", title: "旧稿 A 标题", who: "you", status: "已在微信草稿箱", value: { chars: 1381, imgs: 1, tables: 1, humanness: 92 } },
      { id: "旧B", title: "旧稿 B 标题", who: "you", status: "已在微信草稿箱", value: { chars: 900, imgs: 1, tables: 0, humanness: 90 } },
      { id: "新C", title: "本周新稿标题", who: "you", status: "已在微信草稿箱", value: { chars: 204, imgs: 1, tables: 0, humanness: 69 } },
    ],
    bot_doing: [],
    north: { published_this_week: 0, reads_n: 0, new_ready_this_week: { id: "新C", title: "本周新稿标题" } },
  };
  const feltWhy = feltLoopView(bWhy);
  if (/为什么是这篇：1381 字/.test(humanBoardView(bWhy).text) && feltWhy.copy_title === "旧稿 A 标题") {
    ok("B48 主推换了篇，板上写明「为什么是这篇」（字数/表/图/人味）");
  } else bad("B48", JSON.stringify({ t: feltWhy.copy_title, text: humanBoardView(bWhy).text.slice(0, 200) }));
  const whyText = humanBoardView(bWhy).text;
  if (whyText.split("旧稿 A 标题").length - 1 === 1) {
    ok("B49 主推那篇不在「先别动」里重复出现（按 id 扣，不按「跳第一条」扣）");
  } else bad("B49", whyText);
  const onlyThin = { ok: true, need_you: [row("孤稿", 120, 60)], bot_doing: [], north: { published_this_week: 0, reads_n: 0 } };
  const pOnly = require(path.join(REPO, "hosts/shared/wechat_human_board.js")).publishHandoff(onlyThin);
  if (pOnly && pOnly.id === "孤稿") ok("B50 箱里只剩短稿时仍给一篇（不让人空手而归）");
  else bad("B50", JSON.stringify(pOnly));
}

/* ── B65~B68 · 通道这一格：发表这一步不用 API ─────────────────────
   第 84 轮把出口 IP 现查出来之后，「加白名单」被读成了发表的前置条件。
   可 12-14 是 112.97.84.95、12-15 就是 112.97.80.78 —— 24 小时内自己失效过一次。
   板要先把「这一篇从哪条路进公众号」说出来，且不许把 API 说成门槛。 */
{
  const quiet = (title) => ({ id: title, title, who: "you", status: "已在微信草稿箱" });
  const boxBoard = { ok: true, need_you: [quiet("箱里那篇")], bot_doing: [], north: { published_this_week: 0, reads_n: 0 } };
  const fBox = feltLoopView(boxBoard);
  if (fBox.channel === "box" && /不用 API/.test(fBox.channel_line) && /后台点发表/.test(fBox.channel_line)) {
    ok("B65 箱里那篇：通道写 box，并直说「发表这一步不用 API」");
  } else bad("B65", JSON.stringify({ c: fBox.channel, l: fBox.channel_line }));

  const localBoard = {
    ok: true,
    need_you: [],
    bot_doing: [{ id: "本机稿", title: "本机排好版那篇", who: "bot", status: "本机已排版，未进箱" }],
    north: { published_this_week: 0, reads_n: 0 },
  };
  const fLocal = feltLoopView(localBoard);
  if (fLocal.channel === "paste" && /不用 API/.test(fLocal.channel_line) && /handoff/.test(fLocal.channel_line)) {
    ok("B66 本机那篇：通道写 paste，给的是 handoff 出包，不是「去后台搜」");
  } else bad("B66", JSON.stringify({ c: fLocal.channel, l: fLocal.channel_line }));

  const fDead = feltLoopView({ ok: false });
  if (fDead.channel === "" && fDead.channel_line === "") ok("B67 读不到板时不说通道（宁缺，不猜一条路给人走）");
  else bad("B67", JSON.stringify({ c: fDead.channel, l: fDead.channel_line }));

  /* 板文本里这句要挨着「为什么是这篇」出现，人才会一起读到 */
  const txt = humanBoardView(boxBoard).text;
  if (/为什么是这篇|优先标题/.test(txt) && /不用 API/.test(txt) && txt.indexOf("不用 API") < txt.indexOf("下一解锁")) {
    ok("B68 CLI 板把「不用 API」写在交接之后、解锁提示之前");
  } else bad("B68", txt.slice(0, 400));
}

/* ── B69~B70 · 40164 不许把「可选加速」讲成门槛 ─────────────────── */
{
  const acc = require(path.join(REPO, "hosts/shared/wechat_account.js"));
  const line = acc.doctorLine({ errcode: 40164, ip: "112.97.80.78" });
  /* 顺序也算验收：先说不必，再说可选 */
  if (line.indexOf("发表不需要它") >= 0 && line.indexOf("发表不需要它") < line.indexOf("IP 白名单")) {
    ok("B69 40164 先说「发表不需要它」，再说加白名单（可选）");
  } else bad("B69", line);

  const blocked = acc.capsLine({ can_draft: false, errcode: 40164 });
  const noCred = acc.capsLine({ can_draft: false, errcode: 0 });
  const fine = acc.capsLine({ can_draft: true, errcode: 0 });
  if (/凭据是通的/.test(blocked) && !/没有可用凭据/.test(blocked)
    && /没有可用凭据/.test(noCred) && /publish/.test(fine)) {
    ok("B70 「凭据没配」与「凭据好、IP 被挡」分开说，不再让人去翻 AppID/Secret");
  } else bad("B70", JSON.stringify({ blocked, noCred, fine }));
}

/* ── B71~B75 · 在制品上限：积压时不产新稿 ───────────────────────────
   第 79→86 轮：待发 1 → 8，发表一直是 0。七轮都在加「让人愿意点发表」的东西，
   队列只涨不消。继续产新稿是把「要挑的名单」变长，不是把环闭上。
   规则只要两个数（箱里几篇、本周发几篇），且必须能解冻、必须能强开。 */
{
  const wip = require(path.join(REPO, "hosts/shared/wechat_wip.js"));
  const g = (n, p) => wip.gateOf({ needYou: n, publishedThisWeek: p });
  const matrix = [
    [8, 0, true], [5, 0, true], [4, 0, false], [0, 0, false], [8, 1, false], [5, 2, false],
  ];
  const wrong = matrix.filter(([n, p, want]) => g(n, p).frozen !== want);
  if (wrong.length === 0) ok("B71 冻结只看两个数：箱里 ≥5 且本周 0 篇；发过一篇立刻解冻");
  else bad("B71", JSON.stringify(wrong.map(([n, p, w]) => [n, p, g(n, p).frozen, w])));

  const line = wip.lineOf(g(8, 0), { title: "一张图看懂我们的 Agent 怎么跑完一件事" });
  if (/冻结/.test(line) && /8 篇/.test(line) && /一张图看懂/.test(line) && /--force/.test(line)) {
    ok("B72 冻结那句话点到具体那一篇，并给出 --force 这条明确出路");
  } else bad("B72", line);

  /* 没有主推标题时不许瞎点名（点错名字，人去后台搜不到） */
  const noName = wip.lineOf(g(8, 0), {});
  if (/冻结/.test(noName) && !/《/.test(noName)) ok("B72b 没有主推就不点名（宁缺，不点错）");
  else bad("B72b", noName);

  /* 板上的数只有一个来源：gateFromBoard 从 statusBoard 的形状里数，不许调用方自己数 */
  const fake = { ok: true, need_you: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }], north: { published_this_week: 0 } };
  const fromBoard = wip.gateFromBoard(fake);
  if (fromBoard.frozen === true && fromBoard.need_you === 5) ok("B73 gateFromBoard 直接吃 statusBoard 形状，不另算一遍");
  else bad("B73", JSON.stringify(fromBoard));

  /* 板文本里这句要落在「下一解锁」之前，人才不会读完解锁提示就走 */
  const five = ["a", "b", "c", "d", "e"].map((k) => ({ id: k, title: "箱里第 " + k + " 篇", who: "you", status: "已在微信草稿箱" }));
  const txt = humanBoardView({ ok: true, need_you: five, bot_doing: [], north: { published_this_week: 0, reads_n: 0 } }).text;
  const idxWip = txt.indexOf("冻结");
  if (idxWip > 0 && idxWip < txt.indexOf("下一解锁")) ok("B74 箱里够 5 篇且本周 0 篇时，CLI 板自己报产线冻结");
  else bad("B74", txt.slice(0, 300));

  /* 接线：两条建稿入口都要过闸，且都要留 --force / force 这条路 */
  const wxSrc = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
  const rtSrc = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
  const newBlock = (wxSrc.split('cmd === "new"')[1] || "").slice(0, 1400);
  if (/wipGate\(\)/.test(newBlock) && /wip_frozen/.test(newBlock) && /a\.force !== true/.test(newBlock)) {
    ok("B75a wx.js new 过闸，--force 可强开");
  } else bad("B75a", newBlock.slice(0, 200));
  if (/wechat\.topics\.promote[\s\S]{0,900}wipGate\(\)/.test(rtSrc) && /p0\.force !== true/.test(rtSrc)) {
    ok("B75b 运行时 promote（桌面点选题立稿）走同一道闸");
  } else bad("B75b", "runtime promote 没接闸");

  /* 渲染层不 require：模块得在 index.html 里先于 human_board 加载，
     否则 feltLoopView 拿不到口径、`wip_frozen` 会是一个假的 false（实际冻结、界面报没冻结）。 */
  const idx = readUiSource(REPO);
  const iWip = idx.indexOf("shared/wechat_wip.js");
  const iBoard = idx.indexOf("shared/wechat_human_board.js");
  if (iWip > 0 && iBoard > 0 && iWip < iBoard) {
    ok("B76 界面先加载 wechat_wip.js 再加载 human_board（否则 wip_frozen 说假话）");
  } else bad("B76", JSON.stringify({ wip: iWip, board: iBoard }));
  /* UMD 双出口：CJS 与 window 各一个挂点名 */
  const wipSrc = fs.readFileSync(path.join(REPO, "hosts/shared/wechat_wip.js"), "utf8");
  if (/__bitbotWechatWip\s*=\s*factory\(\)/.test(wipSrc) && /module\.exports\s*=\s*factory\(\)/.test(wipSrc)) {
    ok("B76b wechat_wip.js 是 UMD（Node 走 module.exports，界面走 __bitbotWechatWip）");
  } else bad("B76b", "缺 UMD 包装");
}

/* ── B77~B80 · 条子认得出「哪一篇」：作品卡 + 主键随通道 ─────────────
   第 88 轮真机（1440×851）看群聊：条子上写着「先发这一篇」，屏幕上却没有
   那篇的名字 —— 人得先点「复制标题」粘到别处，才知道自己在审批什么；
   主键又永远是「复制正文」，可这一篇就在草稿箱里，正文早在后台，复制没去处。
   审批的第一步是认得出对象，第二步才是做那件唯一该做的事。 */
{
  const thick = (t) => ({ id: t, title: t, who: "you", value: { chars: 1381, tables: 1, imgs: 1, humanness: 92 } });

  const cBox = workbenchStripCopy({
    ok: true,
    need_you: [thick("一张图看懂我们的 Agent 怎么跑完一件事")],
    bot_doing: [],
    north: { published_this_week: 0, reads_n: 0 },
  });
  if (
    cBox.title === "一张图看懂我们的 Agent 怎么跑完一件事"
    && /1381 字/.test(cBox.why)
    && cBox.primary === "title"
  ) {
    ok("B77 箱里那篇：条子当场给出标题 + 为什么是这篇，主键是「复制标题」");
  } else bad("B77", JSON.stringify({ t: cBox.title, why: cBox.why, p: cBox.primary }));

  const cLocal = workbenchStripCopy({
    ok: true,
    need_you: [],
    bot_doing: [{ id: "x1", title: "本周新稿", who: "bot", status: "本机已排版" }],
    north: { published_this_week: 0, reads_n: 0 },
  });
  if (cLocal.primary === "body" && cLocal.title === "本周新稿") {
    ok("B78 本机待发那篇：主键回到「复制正文」（人要靠它把正文粘进编辑器）");
  } else bad("B78", JSON.stringify({ p: cLocal.primary, t: cLocal.title }));

  const cPending = workbenchStripCopy({
    ok: true,
    need_you: [thick("下一篇")],
    bot_doing: [],
    north: { published_this_week: 1, reads_n: 0, latest_published: { id: "pub1", title: "已发那篇" } },
  });
  if (cPending.needsReads && cPending.primary === "none") {
    ok("B79 等回填这一刻不摆发表主键（这一步没有「复制」可做，只留回填栏）");
  } else bad("B79", JSON.stringify({ needs: cPending.needsReads, p: cPending.primary }));

  const cDead = workbenchStripCopy({ ok: false });
  if (cDead.primary === "none" && cDead.title === "" && cDead.why === "") {
    ok("B80 读不到板时不留半张作品卡（标题 / 理由 / 主键都给空）");
  } else bad("B80", JSON.stringify({ t: cDead.title, why: cDead.why, p: cDead.primary }));

  /* 条子只能有一个「这一篇」。真机（第 88 轮）：屏幕上写《一张图看懂…》（厚度第一），
     「打开成稿 / 复制正文 / 缩略图」却指向 need_you[0] 那篇 182 字六步稿 ——
     两把选稿器各挑各的，人点下去才发现拿错稿。 */
  const twoRow = workbenchStripCopy({
    ok: true,
    need_you: [
      { id: "six-step", title: "一篇稿只让我做 2 次判断：六步走到待发", who: "you", value: { chars: 182, imgs: 1, humanness: 69 } },
      { id: "one-pic", title: "一张图看懂我们的 Agent 怎么跑完一件事", who: "you", value: { chars: 1381, tables: 1, imgs: 1, humanness: 92 } },
    ],
    bot_doing: [],
    north: { published_this_week: 0, reads_n: 0 },
  });
  if (
    twoRow.article && twoRow.article.id === "one-pic"
    && twoRow.title === "一张图看懂我们的 Agent 怎么跑完一件事"
    && twoRow.copyTitle === twoRow.title
  ) {
    ok("B87 条子的标题 / 缩略图 / 复制正文 / 打开成稿打的是同一篇（厚度第一那篇，不是 need_you[0]）");
  } else bad("B87", JSON.stringify({ art: twoRow.article, t: twoRow.title, c: twoRow.copyTitle }));
}

/* ── B88~B92 · 回填那一步，卡片说的必须是「你抄的那篇」 ─────────────
   第 89 轮真机（1440×851，人刚点「我已在后台发表」）：条子标题写「本周已发
   1 篇，还差一次阅读回填」，卡片却是《我的 Bot 卡在 0 条选题…》+「1507 字 ·
   1 张表」，封面是《一张图看懂…》—— 人不知道该抄哪篇的数。D-063 说一个界面
   只能有一个「这一篇」，这条把「已发那篇」也算进去。 */
{
  const pub = (extra) => Object.assign({
    ok: true,
    need_you: [
      { id: "next-1", title: "我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型", who: "you", value: { chars: 1507, tables: 1, imgs: 1, humanness: 87 } },
    ],
    bot_doing: [],
    north: {
      published_this_week: 1, reads_n: 0,
      latest_published: { id: "went-out", title: "一张图看懂我们的 Agent 怎么跑完一件事" },
    },
  }, extra || {});

  const cBack = workbenchStripCopy(pub());
  if (
    cBack.needsReads
    && cBack.title === "一张图看懂我们的 Agent 怎么跑完一件事"
    && cBack.why === "已发出 · 阅读数待回填"
    && cBack.article && cBack.article.id === "went-out"
    && cBack.pieceDone === true
    && cBack.copyTitle === ""
  ) {
    ok("B88 等回填时卡片说的是已发那篇（标题 / 理由 / 打开成稿同一篇，不再借下一篇的厚度）");
  } else bad("B88", JSON.stringify({ t: cBack.title, why: cBack.why, art: cBack.article, d: cBack.pieceDone }));

  /* 板里没给 latest_published（老数据根 / 换账本口径）时不许编一篇：
     退回交接那篇的挑稿口径，宁可显示厚度也不显示「已发出 · 待回填」这种假话。 */
  const cBackNoLatest = workbenchStripCopy(pub({ north: { published_this_week: 1, reads_n: 0 } }));
  if (
    cBackNoLatest.needsReads
    && cBackNoLatest.pieceDone === false
    && cBackNoLatest.title === "我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型"
    && /1507 字/.test(cBackNoLatest.why)
  ) {
    ok("B88b 拿不到「已发那篇」时退回挑稿口径（不冒充已发出）");
  } else bad("B88b", JSON.stringify({ t: cBackNoLatest.title, why: cBackNoLatest.why, d: cBackNoLatest.pieceDone }));

  /* 阅读数填完 → 环闭上 → 卡片必须换成下一篇，且主键回到「复制标题」。 */
  const cClosed = workbenchStripCopy(pub({ north: { published_this_week: 1, reads_n: 1, reads_value: 320, latest_published: { id: "went-out", title: "一张图看懂我们的 Agent 怎么跑完一件事" } } }));
  if (
    !cClosed.needsReads
    && cClosed.article && cClosed.article.id === "next-1"
    && cClosed.title === "我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型"
    && cClosed.primary === "title"
    && cClosed.pieceDone === false
    && /阅读 320/.test(cClosed.headline)
    && !/先别动/.test(cClosed.detail)
  ) {
    ok("B89 回填之后条子翻到下一篇、主键回到「复制标题」，且不再说「先别动」");
  } else bad("B89", JSON.stringify({ t: cClosed.title, art: cClosed.article, p: cClosed.primary, d: cClosed.detail, h: cClosed.headline }));

  /* 不变式：只要卡片上有对象，标题就必须是那个对象的标题。
     这一条不针对某个状态，专抓「两把选稿器各挑各的」这一类复发。 */
  const states = [
    ["箱里待发", { ok: true, need_you: [{ id: "a1", title: "甲稿", who: "you", value: { chars: 900, humanness: 80 } }], bot_doing: [], north: { published_this_week: 0, reads_n: 0 } }],
    ["本机待发", { ok: true, need_you: [], bot_doing: [{ id: "b1", title: "乙稿", who: "bot", status: "本机已排版" }], north: { published_this_week: 0, reads_n: 0 } }],
    ["等回填", pub()],
    ["闭环完成", pub({ north: { published_this_week: 1, reads_n: 1, reads_value: 12, latest_published: { id: "went-out", title: "一张图看懂我们的 Agent 怎么跑完一件事" } } })],
  ];
  const clash = states.filter(([, b]) => {
    const s = workbenchStripCopy(b);
    return s.article && s.article.id && s.title && s.title !== String(s.article.title || "").trim();
  });
  if (!clash.length) {
    ok("B90 四个状态都不出现「标题说 A、卡片是 B」（标题与 article 同源的不变式）");
  } else bad("B90", JSON.stringify(clash.map(([n]) => n)));
}

/* ── B91 · 已发那篇的卡片在界面上换个说法（静态接线） ─────────── */
{
  const html = readUiSource(REPO);
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
  const toggles = /classList\.toggle\("wb-piece-done",\s*Boolean\(copy\.pieceDone\)\)/.test(html);
  const cleans = /classList\.remove\("wb-piece-done"\)/.test(html);
  const styled = /\.wb-piece-done \.wb-piece-why\s*\{[^}]*color:\s*var\(--ok,\s*#[0-9a-f]{6}\)/.test(css);
  if (toggles && cleans && styled) {
    ok("B91 已发那篇的理由行换色（绿字=已发出，收起时清干净）");
  } else bad("B91", JSON.stringify({ toggles, cleans, styled }));
}

/* ── B92 · 整页脚本必须能解析 ────────────────────────────────────
   第 89 轮现场：在 `hideWorkbenchStrip` 里补清理时多声明了一个 `pieceEl`
   （同一作用域里已有一个），整段内联脚本直接 SyntaxError —— 界面上去连
   群列表都不出来了，而所有静态接线门禁照样全绿（它们只查字符串在不在）。
   「能解析」是比「有没有那句话」更前置的一件事，必须自己有一条闸。 */
{
  const html = readUiSource(REPO);
  const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const tmp = path.join(require("os").tmpdir(), "bb-inline-check");
  fs.mkdirSync(tmp, { recursive: true });
  const broken = [];
  blocks.forEach((code, i) => {
    if (!code.trim()) return;
    const f = path.join(tmp, "blk" + i + ".js");
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
    if (r.status !== 0) broken.push({ i, err: String(r.stderr || "").split("\n").slice(0, 2).join(" ") });
  });
  if (blocks.length && !broken.length) {
    ok("B92 index.html 的内联脚本能解析（" + blocks.length + " 段，解析失败会让整页停摆）");
  } else bad("B92", JSON.stringify(broken.slice(0, 2)));
}

/* ── B93~B95 · 粘得过去才算待发 ──────────────────────────────────
   第 90 轮现场：本机稿正文里的图是 `<img data-local="/abs/x.png">`，没有 src。
   条子上主键就是「复制正文」，人复制 → 粘进公众号编辑器 → 图位是空白，
   而且当场看不出来（编辑器不会报错）。「待发」这个数如果掺进这种稿，
   人第一次照做就会怀疑整条链路。 */
{
  const handoff = require(path.join(REPO, "hosts/shared/wechat_handoff.js"));
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "bb-img-"));
  const png = path.join(tmp, "cover-01.png");
  // 1x1 透明 PNG
  fs.writeFileSync(
    png,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const html = '<p><img data-local="' + png + '" alt="" /></p><p>正文</p>';
  const a = handoff.inlineLocalImages(html);
  const b = handoff.inlineLocalImages('<p><img data-local="' + path.join(tmp, "gone.png") + '"></p>');
  const inlined = /src="data:image\/png;base64,[A-Za-z0-9+/=]+"/.test(a.html) && !/data-local=/.test(a.html);
  const missOk = b.count === 0 && b.missing.length === 1 && /gone\.png$/.test(b.missing[0]);
  if (a.count === 1 && inlined && a.missing.length === 0 && missOk) {
    ok("B93 本地图内联成 data URI（缺的那张记进 missing，不静默吞）");
  } else bad("B93", JSON.stringify({ count: a.count, inlined, missOk, missing: b.missing }));
}
{
  const face = require(path.join(REPO, "hosts/shared/wechat_face.js"));
  const body = "<p>" + "字".repeat(200) + "</p>";
  const base = { title: "一张图看懂这件事怎么跑完", digest: "Bot 自己跑完一条线，人只点发表。", thumb_media_id: "t1" };
  const dl = face.judgeNewsItem(Object.assign({}, base, { content: '<p><img data-local="/tmp/x/c.png"></p>' + body }));
  const mm = face.judgeNewsItem(Object.assign({}, base, { content: '<p><img src="http://mmbiz.qpic.cn/a.png"></p>' + body }));
  const au = face.imgAudit('<img src="a"><img data-local="b"><img>');
  const dlRed = dl.verdict === "needs_fix" && /空图/.test(dl.issues.join("|")) && dl.img_nosrc === 1;
  const mmGreen = mm.verdict === "ready" && mm.img_ok === 1;
  const auOk = au.total === 3 && au.ok === 1 && au.nosrc === 2;
  if (dlRed && mmGreen && auOk) {
    ok("B94 数「粘得过去」的图，不数标签（data-local 判缺件，mmbiz 仍绿）");
  } else bad("B94", JSON.stringify({ dl: dl.issues, mm: mm.issues, au }));
}
{
  const main = readMainSource(REPO);
  const html = readUiSource(REPO);
  const wires =
    /wechat_handoff"\)\.inlineLocalImages/.test(main) &&
    /images_missing/.test(main) &&
    /images_missing/.test(html) &&
    /张图找不到/.test(html) &&
    /带 " \+ imgN \+ " 张图/.test(html);
  if (wires) ok("B95 复制链路把图数和缺图带出来（主进程内联 → 条子 toast 说实话）");
  else bad("B95", JSON.stringify({ main: /inlineLocalImages/.test(main), html: /images_missing/.test(html) }));
}

/* ── B96 · 回执不能压在刚点的那个东西上 ────────────────────────────
   第 90 轮真机量到：条子占 667–797，toast 固定 bottom:92px 落在 731–765，
   正好压在条子中间那两行字上。回执的意义是「看见结果」，压住刚点的地方
   等于没看见。修法：条子在时按它的上沿抬 toast，收起时清掉行内位置。 */
{
  const html = readUiSource(REPO);
  const seg = (html.match(/function cmdToast[\s\S]{0,1400}/) || [""])[0];
  const okLift =
    /content-workbench-strip/.test(seg) &&
    /innerHeight - r\.top \+ 8/.test(seg) &&
    /el\.style\.bottom = ""/.test(seg);
  if (okLift) ok("B96 toast 抬到条子上沿之外（收起时清掉行内位置）");
  else bad("B96", JSON.stringify({ hasStrip: /content-workbench-strip/.test(seg), len: seg.length }));
}

/* ── B81~B86 · 作品卡的三处接线（静态） ────────────────────────── */
{
  const html = readUiSource(REPO);
  const pre = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const main = readMainSource(REPO);
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");

  if (['id="wb-piece"', 'id="wb-thumb"', 'id="wb-piece-title"', 'id="wb-piece-why"'].every((x) => html.includes(x))) {
    ok("B81 条子上有作品卡（缩略图 + 标题 + 为什么是这篇）");
  } else bad("B81", "缺 wb-piece 一组节点");

  if (
    /class="wb-actions-main"/.test(html)
    && /id="wb-copy-title" class="bb-btn bb-btn-primary"/.test(html)
    && /id="wb-copy-body" class="bb-btn bb-btn-primary"/.test(html)
  ) {
    ok("B82 两颗候选键同处主键位、同为主色（换通道只换显示哪颗，黑键不挪窝）");
  } else bad("B82", "主键位不是 wb-actions-main 或两颗键不是同一视觉等级");

  if (/copy\.primary/.test(html) && !/copyBtn\.classList\.remove\("bb-btn-primary"\)/.test(html)) {
    ok("B83 显示哪颗键由 copy.primary 决定（旧版把「复制标题」强制降级的那行已删）");
  } else bad("B83", "主键仍写死，或旧降级代码还在");

  if (
    /cover:\s*\(id\) => invoke\("bitbot:wx:cover"/.test(pre)
    && /ipcMain\.handle\("bitbot:wx:cover"/.test(main)
    && /"cards", "cover-01\.png"/.test(main)
  ) {
    ok("B84 缩略图走主进程、只认 cover-01.png（不开放任意路径读图）");
  } else bad("B84", "缺 wx.cover 接线，或读图路径不唯一");

  if (/\.wb-thumb\s*\{[^}]*width:\s*96px[^}]*height:\s*41px/.test(css) && /object-fit:\s*cover/.test(css)) {
    ok("B85 缩略图 96×41 等比裁切（首图 1200×511 的缩法，不拉变形）");
  } else bad("B85", "缺 .wb-thumb 尺寸或 object-fit");

  if (/pieceEl\.hidden = true/.test(html) && /wbThumbCache\.id = ""/.test(html) && /strip\.dataset\.articleId !== id/.test(html)) {
    ok("B86 收起时清干净、换稿时不贴错脸（异步回来的图只认当前那一篇）");
  } else bad("B86", "缺清理或竞态保护");
}

/* ── B· 回填栏的三处接线（静态） ───────────────────────────────── */{
  const html = readUiSource(REPO);
  const pre = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const main = readMainSource(REPO);
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
  if (/id="wb-metrics"/.test(html) && /id="wb-read"/.test(html) && /id="wb-read-save"/.test(html)) {
    ok("B8 条子上有「阅读数 + 记下」一栏（不开弹框、不跳页）");
  } else bad("B8", "缺 #wb-metrics / #wb-read / #wb-read-save");
  if (/copy\.needsReads && art && art\.id/.test(html) && /saveWorkbenchReads/.test(html) && /closest\("#wb-read-save"\)/.test(html)) {
    ok("B9 只在「已发未回填」出现，点击走 saveWorkbenchReads");
  } else bad("B9", "可见条件或点击未接线");
  if (/wx\.metrics\(/.test(html) && /ev\.target\.id !== "wb-read"/.test(html)) ok("B10 填完回车即记下");
  else bad("B10", "回车未接线");
  if (/metrics:\s*\(id, opt\) => invoke\("bitbot:wx:metrics"/.test(pre) && /"bitbot:wx:metrics": "wechat\.pipeline\.metrics"/.test(pre)) {
    ok("B11 preload 给 wx.metrics，且走岔路口到运行时");
  } else bad("B11", "preload 缺 wx.metrics 或没走岔路口");
  if (/ipcMain\.handle\("bitbot:wx:metrics"/.test(main) && /runtime_unavailable/.test(main)) {
    ok("B12 运行时没起时如实回 unavailable（不另写一份盘）");
  } else bad("B12", "主进程缺落回口");
  if (/\.wb-metrics\b/.test(css) && /\.wb-read\b/.test(css)) ok("B13 回填栏有样式（同起点、同 26 高）");
  else bad("B13", "缺 .wb-metrics / .wb-read 样式");
  const langs = ["记下", "記下", "Record"];
  if (langs.every((t) => html.includes('wbReadSave: "' + t + '"'))) ok("B14 三语文案齐");
  else bad("B14", "缺语言：" + langs.filter((t) => !html.includes('wbReadSave: "' + t + '"')).join(","));
}

(async () => {
  if (!(await cdpUp())) {
    console.log("  · L1 skipped (no CDP 9333)");
  } else {
    const r = spawnSync(
      process.execPath,
      [
        path.join(REPO, "scripts/sim_user.mjs"),
        "eval",
        `(function(){
          const api=window.__bitbotWorkbench;
          const cta=document.getElementById('welcome-workbench-cta');
          const strip=document.getElementById('content-workbench-strip');
          return {
            api:!!(api&&api.pickLiveContentRoom),
            ctaText: cta ? (cta.textContent||'').trim() : '',
            stripExists: !!strip,
          };
        })()`,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    let val = null;
    try {
      val = JSON.parse(String(r.stdout || "").trim()).value;
    } catch (_) {
      val = null;
    }
    if (val && val.api) ok("L1 真窗口 __bitbotWorkbench 已挂载");
    else if (val && val.api === false) {
      console.log("  · L1 soft: 窗口未热加载 content_workbench.js（需 reload）");
    } else bad("L1", JSON.stringify(val || { out: r.stdout }));
    if (val && (val.ctaText || val.stripExists)) {
      ok("L1b CTA 或 strip 在 DOM 中可见迹象");
    } else {
      console.log("  · L1b soft: 欢迎卡可能未展开 " + JSON.stringify(val));
    }
  }

  /* ── B97 · 回填框要认人眼看到的那一行 ───────────────────────────
   第 91/92 轮现场：这里是 `<input type="number">` + `/^\d+$/`。人从后台抄过来的是
   「阅读 1.2万 · 在看 23」，type=number 会把这类文本直接吞成空值（粘下去看起来
   什么都没发生），硬填也被「先填一个不小于 0 的整数」打回。闭环最后一步的门，
   认不出人手里的东西就等于焊死。 */
{
  const reads = require(path.join(REPO, "hosts/shared/wechat_reads.js"));
  const a = reads.parse("阅读 1.2万 · 在看 23");
  const b = reads.parse("37");
  const c = reads.parse("1,234");
  const d = reads.parse("1万+");
  const e = reads.parse("关注 7 · 阅读 900");
  const f = reads.parse("别的东西");
  const good =
    a.ok && a.read === 12000 && a.share === 23 && a.approx === true &&
    b.ok && b.read === 37 && b.approx === false &&
    c.ok && c.read === 1234 &&
    d.ok && d.read === 10000 && d.at_least === true &&
    e.ok && e.read === 900 && e.new_followers === 7 &&
    f.ok === false;
  if (good) ok("B97 认「阅读 1.2万 · 在看 23」/ 千分位 / 万+ / 带标签（约数与下限如实标）");
  else bad("B97", JSON.stringify({ a, b, c, d, e, f }));
}

/* ── B98 · 链接怎么从一段分享文案里抠出来 ─────────────────────── */
{
  const link = require(path.join(REPO, "hosts/shared/wechat_link.js"));
  const u1 = link.pickUrl("看看这篇 https://mp.weixin.qq.com/s/yyCkwH3sO359BZ4K_s5MJg?scene=21#rd 挺有意思");
  const u2 = link.pickUrl("https://example.com/s/abc");
  const u3 = link.isArticleUrl("https://mp.weixin.qq.com/s/yyCkwH3sO359BZ4K_s5MJg");
  const t1 = link.sameTitle("一张图看懂我们的 Agent 怎么跑完一件事", "一张图看懂我们的Agent怎么跑完一件事！");
  const t2 = link.sameTitle("一张图看懂我们的 Agent 怎么跑完一件事", "完全不相干的标题");
  const src = "前" + "这是一段正文用来取样本窗口".repeat(3) + "后";
  const s = link.sampleOf(src);
  const good =
    u1 === "https://mp.weixin.qq.com/s/yyCkwH3sO359BZ4K_s5MJg" &&
    u2 === "" && u3 === true && t1 === true && t2 === false &&
    s.length === 24 && link.squash(src).indexOf(s) >= 0;
  if (good) ok("B98 从分享文案里抠出文章地址（去 scene/#rd，非公众号域名一律不认）");
  else bad("B98", JSON.stringify({ u1, u2, u3, t1, t2, s }));
}

/* ── B99 · 链接核实通过才记账，没验成不记已发 ───────────────────
   账本里「已发」原来是人的一句话（attested.by = "human"），没有地址可查。
   现在粘一条链接：标题对得上 + 正文样本在页面里 ⇒ 记已发并落 url；
   只有标题对得上 ⇒ 只落 url 当证据，仍等人点确认。绝不替人断言发了。 */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bb-link-"));
  const mk = (id, title, draft) => {
    const dir = path.join(root, "wechat-mp", "articles", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ id, title, stage: "publish", history: [] }));
    fs.writeFileSync(path.join(dir, "publish.json"), JSON.stringify({ mode: "box", media_id: "m-" + id }));
    fs.writeFileSync(path.join(dir, "draft.md"), draft || "正文样本");
    return dir;
  };
  const good = mk("a-good", "一张图看懂这件事怎么跑完", "这是一段够长的正文，用来取中段二十四字做样本窗口，确保能对上页面。");
  const hair = mk("a-hair", "只对上标题的那篇", "同样有一段正文，但这次样本不会在页面里出现，所以只该落 url。");
  const pipe = createWechatPipeline({ dataRoot: root, mp: null });
  const exp = pipe.linkExpect("a-good");
  const url = "https://mp.weixin.qq.com/s/yyCkwH3sO359BZ4K_s5MJg";
  const r1 = pipe.recordLink("a-good", { url, url_title: "一张图看懂这件事怎么跑完", sample_found: true });
  const r2 = pipe.recordLink("a-hair", { url, url_title: "只对上标题的那篇", sample_found: false });
  const bad1 = pipe.recordLink("a-good", { url: "https://example.com/x", url_title: "x", sample_found: true });
  const bad2 = pipe.recordLink("a-hair", { url, url_title: "完全不是这篇的标题", sample_found: true });
  const pub2After = JSON.parse(fs.readFileSync(path.join(hair, "publish.json"), "utf8"));
  const pub1 = JSON.parse(fs.readFileSync(path.join(good, "publish.json"), "utf8"));
  const pub2 = JSON.parse(fs.readFileSync(path.join(hair, "publish.json"), "utf8"));
  const st1 = JSON.parse(fs.readFileSync(path.join(good, "state.json"), "utf8"));
  const goodCase =
    exp.sample.length >= 12 &&
    r1.ok && r1.attested === true && r1.verified === true &&
    pub1.mode === "live" && pub1.url === url && pub1.attested.by === "human+link" &&
    pub1.url_sample_found === true && st1.stage === "track";
  const hairCase = r2.ok && r2.attested === false && r2.verified === false && pub2.url === url && !pub2.publish_id && /没敢|没记成已发|确认/.test(r2.hint);
  const badCase = bad1.ok === false && bad1.code === "not_article";
  /* 标题对不上时一个字都不许写盘：粘错一条别把别人的地址钉进这篇的账本。 */
  const mismatchCase = bad2.ok === false && bad2.code === "title_mismatch" && !pub2After.url_mismatch_guard && pub2After.url === url;
  if (goodCase && hairCase && badCase && mismatchCase) {
    ok("B99 链接核实通过才记已发并落 url；只对上标题只留档；地址或标题不对一律不写盘");
  } else bad("B99", JSON.stringify({ exp: exp.sample, r1, r2, bad1, bad2, pub1, pub2, pub2After }));
}

/* ── B100 · 界面这一栏的接线（静态） ─────────────────────────── */
{
  const html = readUiSource(REPO);
  const main = readMainSource(REPO);
  const pre = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
  const noNumberInput = !/id="wb-read"[^>]*type="number"/.test(html);
  const loaded = /shared\/wechat_reads\.js/.test(html) && /shared\/wechat_link\.js/.test(html);
  const wired =
    /ipcMain\.handle\("bitbot:wx:link"/.test(main) &&
    /link\.pickUrl/.test(main) &&
    /pipe\.recordLink/.test(main) &&
    /link: \(id, text\) => invoke\("bitbot:wx:link"/.test(pre) &&
    /id="wb-read-hint"/.test(html) &&
    /\.wb-read-hint/.test(css) &&
    (function () {
      /* 样式改了就换版本号，否则读缓存会「改好了没生效」（第 89 轮踩过）。
         不写死某一版：比 91 轮那版新即可。 */
      const m = /ui_components\.css\?v=(\d{8}[a-z])/.exec(html);
      return Boolean(m && m[1] >= "20261215b");
    })();
  const copy3 =
    (html.match(/wbReadPh:/g) || []).length === 3 &&
    (html.match(/wbLinkPh:/g) || []).length === 3 &&
    (html.match(/wbLinkSave:/g) || []).length === 3;
  if (noNumberInput && loaded && wired && copy3) {
    ok("B100 回填框不再是 number 输入；两种模块都加载；IPC/preload/提示/三语词条齐");
  } else bad("B100", JSON.stringify({ noNumberInput, loaded, wired, copy3 }));
}

/* ── B101 · 边粘边认：别等人按下去才说不对 ───────────────────── */
{
  const html = readUiSource(REPO);
  const hasPreview = /function previewWorkbenchReadInput/.test(html) && /ev\.target\.id !== "wb-read"\) return;\s*\n\s*previewWorkbenchReadInput\(\)/.test(html);
  const hasLinkBranch = /linkMod\.pickUrl\(raw\)/.test(html) && /submitWorkbenchLink/.test(html);
  const labelSwitches = /wbLinkLabel/.test(html) && /wbMetricsLabel|wb-metrics-label/.test(html) && /copy\.canAttest/.test(html);
  if (hasPreview && hasLinkBranch && labelSwitches) {
    ok("B101 粘进来就显示「认成了什么」；待发表时这一栏换说法（发表回执 → 粘链接核实）");
  } else bad("B101", JSON.stringify({ hasPreview, hasLinkBranch, labelSwitches }));
}

/* ── B102 · 数据窗口：48 小时是这个系统的时钟 ─────────────────── */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-window-"));
  const NOW = Date.parse("2026-12-15T10:00:00Z");
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => NOW });
  const mk = (id, pub) => {
    const d = path.join(pipe.paths.articlesDir, id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({ id, title: id, stage: "track", history: [], created_at: "2026-12-15" }));
    fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify(pub));
  };
  /* 刚发 7 小时 / 过了 2 小时到点 / 8 小时前已到点 / 没发出去 */
  mk("fresh", { mode: "live", live_at: "2026-12-15T03:00:00.000Z" });
  mk("almost", { mode: "live", live_at: "2026-12-13T12:00:00.000Z" });
  mk("passed", { mode: "live", live_at: "2026-12-13T02:00:00.000Z" });
  mk("draftonly", { mode: "draft", media_id: "M1", at: "2026-12-13T00:00:00.000Z" });

  const wFresh = pipe.dataWindow("fresh");
  const wAlmost = pipe.dataWindow("almost");
  const wPassed = pipe.dataWindow("passed");
  const wDraft = pipe.dataWindow("draftonly");
  const okAll = wFresh.state === "waiting" && wFresh.remain_h === 41
    && wAlmost.state === "waiting" && wAlmost.remain_h === 2
    && wPassed.state === "due" && wPassed.over_h === 8
    && wDraft.state === "due"
    && wFresh.window_h === 48 && /2026-12-17T03:00:00/.test(String(wFresh.due_at));
  if (okAll) ok("B102 窗口按「真发出去的时刻」算：还剩 41h / 2h、过点 8h；没 live_at 退到推箱时间");
  else bad("B102", JSON.stringify({ fresh: wFresh, almost: wAlmost, passed: wPassed, draft: wDraft }));
}

/* ── B103 · 没填 ≠ 0：账本只认人真给的项 ─────────────────────── */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-unknown-"));
  const NOW = Date.parse("2026-12-18T10:00:00Z"); /* 窗口早过了，只看数据 */
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => NOW });
  const d = path.join(pipe.paths.articlesDir, "onlyread");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({ id: "onlyread", title: "只填了阅读", stage: "track", history: [], created_at: "2026-12-15" }));
  fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify({ mode: "live", live_at: "2026-12-15T00:00:00.000Z" }));

  const r1 = pipe.recordMetrics("onlyread", { read: 1 });
  const e1 = pipe.evaluate("onlyread");
  const onlyRead = e1.unknown.length === 3 && e1.unknown.includes("share_rate")
    && e1.unknown.includes("comments") && e1.unknown.includes("new_followers")
    && e1.known_total === 1 && e1.checks[0].got === 1 && e1.checks[0].state === "known";

  /* 人真填了 0（见过「分享 0」）要算观测：不能和「没填」混成一个数。 */
  const r2 = pipe.recordMetrics("onlyread", { read: 12, share: 0, comment: 0, new_followers: 0 });
  const e2 = pipe.evaluate("onlyread");
  const zeroIsReal = e2.unknown.length === 0 && e2.known_total === 4 && e2.checks[3].got === 0 && e2.checks[3].state === "known";

  /* 旧样本（第 92 轮之前写的，没有 fields）里被补出来的 0 不能当观测；
     但非 0 的数是人填的，仍算已知。 */
  fs.writeFileSync(path.join(d, "metrics.json"), JSON.stringify({ samples: [{ at: "2026-12-15T01:00:00.000Z", read: 1, share: 0, comment: 0, new_followers: 0, source: "manual" }] }));
  const e3 = pipe.evaluate("onlyread");
  const legacy = e3.unknown.length === 3 && e3.checks[0].got === 1;
  fs.writeFileSync(path.join(d, "metrics.json"), JSON.stringify({ samples: [{ at: "2026-12-15T01:00:00.000Z", read: 40, share: 6, comment: 2, new_followers: 0 }] }));
  const e4 = pipe.evaluate("onlyread");
  const legacyNonZero = e4.unknown.length === 1 && e4.unknown[0] === "new_followers" && e4.checks[1].got === 0.15;

  if (r1.fields.join(",") === "read" && onlyRead && r2.fields.length === 4 && zeroIsReal && legacy && legacyNonZero) {
    ok("B103 只填阅读 → 其余三项 unknown；真填 0 算观测；旧样本补出来的 0 不当事实");
  } else bad("B103", JSON.stringify({ f1: r1.fields, e1: e1.checks, f2: r2.fields, e2: e2.checks, e3: e3.unknown, e4: e4.unknown }));
}

/* ── B104 · 窗口没到不判死：pending 先于 0/4 ──────────────────── */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-pending-"));
  const NOW = Date.parse("2026-12-15T10:00:00Z");
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => NOW });
  const d = path.join(pipe.paths.articlesDir, "young");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({ id: "young", title: "刚发", stage: "track", history: [], created_at: "2026-12-15" }));
  fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify({ mode: "live", live_at: "2026-12-15T03:00:00.000Z" }));
  pipe.recordMetrics("young", { read: 1, share: 0, comment: 0, new_followers: 0 });
  const early = pipe.evaluate("young");
  /* 同一条数据、48 小时之后再看：pending 应该消失，结论才成立。 */
  const later = pipe.evaluate("young", null, { nowMs: NOW + 48 * 3600000 });
  if (early.pending === true && early.window.state === "waiting" && early.passed === 0
      && later.pending === false && later.window.state === "due" && later.window.over_h === 7) {
    ok("B104 发出 7 小时：pending（0/4 不是「没做到」）；过 48 小时才落到结论");
  } else bad("B104", JSON.stringify({ early: { p: early.pending, w: early.window }, later: { p: later.pending, w: later.window } }));
}

/* ── B105 · 周复盘不许凭空写约束 ─────────────────────────────── */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-report-"));
  const NOW = Date.parse("2026-12-15T10:00:00Z");
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => NOW });
  const mk = (id, live_at) => {
    const d = path.join(pipe.paths.articlesDir, id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({ id, title: id, stage: "track", history: [], created_at: "2026-12-15" }));
    fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify({ mode: "live", live_at }));
  };
  mk("a", "2026-12-15T03:00:00.000Z");
  pipe.recordMetrics("a", { read: 1 });
  const r1 = pipe.weeklyReport({ from: "2026-12-15", to: "2026-12-15" });
  const noFake = !r1.constraints.some((c) => /留言全为 0/.test(c))
    && r1.unfilled.length === 3
    && r1.pending.length === 1 && r1.pending[0].remain_h === 41
    && /（未填的不当 0）/.test(r1.markdown) && /读数还在涨：1 篇不参与判断/.test(r1.markdown)
    && /刚发出不足 48 小时/.test(r1.markdown)
    && /\| a \| - \| 1 \| 未填 \| 未填 \| 未填 \|/.test(r1.markdown);
  /* 人真填了「留言 0」才该出那条约束。 */
  pipe.recordMetrics("a", { read: 30, share: 2, comment: 0, new_followers: 1 });
  const r2 = pipe.weeklyReport({ from: "2026-12-15", to: "2026-12-15" });
  const realZero = r2.constraints.some((c) => /留言全为 0/.test(c)) && r2.unfilled.length === 0;
  if (noFake && realZero) ok("B105 没填留言就不写「留言全为 0」；真填 0 才写；markdown 把未填写成「未填」");
  else bad("B105", JSON.stringify({ c1: r1.constraints, u1: r1.unfilled, p1: r1.pending, md: r1.markdown.slice(0, 260), c2: r2.constraints }));
}

/* ── B106 · 条子把「数据窗口」说出来（界面 + 数据源） ─────────── */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-chip-"));
  const NOW = Date.parse("2026-12-15T10:00:00Z");
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => NOW });
  const d = path.join(pipe.paths.articlesDir, "young");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({
    id: "young", title: "刚发那篇", stage: "track", created_at: "2026-12-15",
    history: [{ stage: "track", at: "2026-12-15T09:00:00.000Z", note: "人确认已发" }],
  }));
  fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify({ mode: "live", live_at: "2026-12-15T03:00:00.000Z", publish_id: "manual-20261215" }));
  pipe.recordMetrics("young", { read: 1 });
  const board = pipe.statusBoard();
  const felt = feltLoopView(board);
  const copy = workbenchStripCopy(board);
  const dataOk = felt.window_state === "waiting" && felt.window_chip === "还在涨 · 41h"
    && /发出约 41 小时/.test(felt.window_line) && /还会长/.test(felt.window_line)
    && /刚发还在涨/.test(felt.strip_headline)
    && copy.windowChip === "还在涨 · 41h" && Boolean(copy.windowLine);

  const html = readUiSource(REPO);
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
  const wired = /id="wb-window"/.test(html)
    && /getElementById\("wb-window"\)/.test(html)
    && /copy\.windowChip/.test(html) && /copy\.windowLine/.test(html)
    && /\.wb-window/.test(css) && /data-state="due"/.test(css)
    && (html.match(/wbWindowSoon:/g) || []).length === 3
    && /wbWindowNote/.test(html);
  if (dataOk && wired) ok("B106 条子靠右一颗「还在涨 · 41h」真文本胶囊（不只在 hover），三语齐");
  else bad("B106", JSON.stringify({ felt: { s: felt.window_state, chip: felt.window_chip, line: felt.window_line, head: felt.strip_headline }, copy: { chip: copy.windowChip, line: copy.windowLine }, wired }));
}

/* ── B107 · 一个账本不许两个读数 ─────────────────────────────── */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-onenumber-"));
  const NOW = Date.parse("2026-12-15T10:00:00Z");
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => NOW });
  const d = path.join(pipe.paths.articlesDir, "p1");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({
    id: "p1", title: "一篇", stage: "track", created_at: "2026-12-15",
    history: [{ stage: "track", at: "2026-12-15T08:00:00.000Z" }],
  }));
  fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify({ mode: "live", live_at: "2026-12-15T04:00:00.000Z" }));
  pipe.recordMetrics("p1", { read: 88 });
  const board = pipe.statusBoard();
  /* CLI 那条路（north_star.js）只喂两个数；板里还有 reads_value。
     合并前：条子说不出「阅读 88」，同一个账本两个读数。 */
  const cli = feltLoopView(board, { published_this_week: 1, reads_n: 1 });
  const gui = feltLoopView(board);
  const same = cli.reads_value === 88 && gui.reads_value === 88
    && /阅读 88/.test(cli.strip_headline) && /阅读 88/.test(gui.strip_headline)
    && cli.window_chip === gui.window_chip;
  if (same) ok("B107 north 入参只带两个数时不再覆盖板里的 reads_value/窗口：CLI 与 GUI 读同一个数");
  else bad("B107", JSON.stringify({ cli: cli.strip_headline, gui: gui.strip_headline, v1: cli.reads_value, v2: gui.reads_value }));
}

/* ── B108 · 审批要的是「这篇讲什么」，不是「多重」 ─────────────── */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-brief-"));
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => Date.parse("2026-12-15T02:00:00Z") });
  const mk = (id, digest, draft) => {
    const d = path.join(pipe.paths.articlesDir, id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({ id, title: "稿 " + id, stage: "publish", history: [], created_at: "2026-12-14T00:00:00Z" }));
    fs.writeFileSync(path.join(d, "draft.md"), draft);
    fs.writeFileSync(
      path.join(d, "article.html"),
      '<p><img data-local="cards/arch-01.png" alt="图" src="file:///x.png">'
        + "读者第一眼看到的是图、封面、摘要，不是正文字数。".repeat(8)
        + "</p>\n"
    );
    const meta = { title: "稿 " + id, thumb_media_id: "thumb-" + id };
    if (digest) meta.digest = digest;
    fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify(meta));
    fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify({ mode: "draft", media_id: "M-" + id, at: "2026-12-14T00:00:00Z" }));
    if (id === "a") fs.utimesSync(path.join(d, "article.html"), new Date("2026-12-13T23:00:00Z"), new Date("2026-12-13T23:00:00Z"));
  };
  mk("a", "卡住我的不是模型能力，是选题这一步没有证据。", "# 标题\n\n正文第一句在这里，但摘要已经填了，不该用它。\n");
  const board = pipe.statusBoard();
  const rowA = (board.need_you || []).find((r) => r.id === "a") || {};
  const felt = feltLoopView(board);
  const copy = workbenchStripCopy(board);
  const fromDigest = rowA.brief_src === "digest"
    && /选题这一步没有证据/.test(rowA.brief || "")
    && /选题这一步没有证据/.test(felt.handoff_brief || "")
    && /选题这一步没有证据/.test(copy.brief || "");

  /* 没填摘要：退回正文第一句，并**标出来**是退回的，不冒充摘要。 */
  const pipe2 = createWechatPipeline({ dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "bb-brief2-")), mp: null, now: () => Date.parse("2026-12-15T02:00:00Z") });
  const d2 = path.join(pipe2.paths.articlesDir, "b");
  fs.mkdirSync(d2, { recursive: true });
  fs.writeFileSync(path.join(d2, "state.json"), JSON.stringify({ id: "b", title: "稿 b", stage: "publish", history: [], created_at: "2026-12-14T00:00:00Z" }));
  fs.writeFileSync(path.join(d2, "draft.md"), "# 标题\n\n上周四晚上，我毙了两篇已经排好版的公众号稿。后面还有正文。\n");
  fs.writeFileSync(path.join(d2, "meta.json"), JSON.stringify({ title: "稿 b" }));
  const b2 = pipe2.statusBoard();
  const rows2 = (b2.need_you || []).concat(b2.bot_doing || []).find((r) => r.id === "b") || {};
  const draftFallback = rows2.brief_src === "draft" && /我毙了两篇/.test(rows2.brief || "");
  if (fromDigest && draftFallback) ok("B108 一句话取自 meta.digest（22–46 字）；没填摘要退回正文第一句并标成「正文首句」");
  else bad("B108", JSON.stringify({ digest: { src: rowA.brief_src, brief: rowA.brief }, felt: felt.handoff_brief, copy: copy.brief, draft: { src: rows2.brief_src, brief: rows2.brief } }));
}

/* ── B109 · 这一格只在「待审批」出现：抄数的时候不摆摘要 ──────── */
{
  const os = require("os");
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-brief3-"));
  const pipe = createWechatPipeline({ dataRoot: tmp, mp: null, now: () => Date.parse("2026-12-15T02:00:00Z") });
  const d = path.join(pipe.paths.articlesDir, "c");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "state.json"), JSON.stringify({
    id: "c", title: "已发那篇", stage: "track", history: [{ stage: "track", at: "2026-12-15T00:00:00.000Z" }], created_at: "2026-12-14T00:00:00Z",
  }));
  fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ title: "已发那篇", digest: "这篇已经发出去了，等阅读数。" }));
  fs.writeFileSync(path.join(d, "publish.json"), JSON.stringify({ mode: "live", live_at: "2026-12-15T00:00:00.000Z", publish_id: "manual-x" }));
  const copy = workbenchStripCopy(pipe.statusBoard());
  /* 这一步要人做的是「抄后台的阅读数」，卡片主角是成绩；摘要此时出现只是挤占。 */
  if (copy.needsReads && copy.pieceDone && copy.brief === "" && copy.briefSrc === "") {
    ok("B109 回填那一步卡片不摆摘要（那时要人抄数）；待审批时才给一句话");
  } else bad("B109", JSON.stringify({ needsReads: copy.needsReads, done: copy.pieceDone, brief: copy.brief, src: copy.briefSrc }));
}

/* ── B110 · 一句话这一格的接线（静态） ─────────────────────────── */
{
  const html = readUiSource(REPO);
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
  const dom = /id="wb-piece-brief"/.test(html)
    && /id="wb-piece-brief-row"/.test(html)
    && /id="wb-piece-brief-tag"/.test(html)
    && /getElementById\("wb-piece-brief"\)/.test(html)
    && /copy\.brief/.test(html) && /copy\.briefSrc/.test(html)
    && /copy\.pieceDone/.test(html);
  const style = /#content-workbench-strip \.wb-brief-row/.test(css)
    && /#content-workbench-strip \.wb-piece-brief/.test(css)
    && /-webkit-line-clamp:\s*2/.test(css)
    /* 已发那篇的卡上这一格必须能藏掉（真机验过 flex → none → flex）。 */
    && /\.wb-piece-done \.wb-brief-row/.test(css);
  const i18n = (html.match(/wbBriefTag:/g) || []).length === 3
    && (html.match(/wbBriefTagDraft:/g) || []).length === 3;
  /* 改样式必须换版本号：第 89 轮踩过「CSS 改了、浏览器读缓存，看起来没生效」。
     不写死日期，只要求不早于本轮。 */
  const ver = (html.match(/ui_components\.css\?v=(\d{8}[a-z])/) || [])[1] || "";
  const fresh = /^\d{8}[a-z]$/.test(ver) && ver >= "20261216a";
  if (dom && style && i18n && fresh) ok("B110 条子上「一句话」这一格接线齐：标签 + 两行截断 + 已发时隐藏 + 三语 + CSS 版本换新");
  else bad("B110", JSON.stringify({ dom, style, i18n, ver, fresh }));
}

/* ── B111 · refresh 里不许在 `const T =` 之前用 T()（TDZ） ──────── */
{
  /* 第 93 轮真机踩到：把「一句话」的标签写成 T("wbBriefTag")，而这个函数里
     `const T = (k, d) => …` 在**后面**才声明 —— 整条 refresh 抛 ReferenceError，
     条子停在上一次的样子（新加的一格永远不出现），B92 的语法检查也照样绿：
     语法没错，错在暂时性死区。所以这里按函数体顺序查一遍。 */
  const html = readUiSource(REPO);
  const start = html.indexOf("async function refreshWorkbenchStrip()");
  const end = html.indexOf("async function copyWorkbenchPublishTitle", start);
  const body = start >= 0 && end > start ? html.slice(start, end) : "";
  const decl = body.indexOf("const T = ");
  const beforeDecl = decl >= 0 ? body.slice(0, decl) : body;
  const offenders = beforeDecl.match(/(?<![A-Za-z0-9_$.])T\(/g) || [];
  const usesWaveg = /wavegT\("wbBriefTag"\)/.test(body) || /wavegT\(key\)/.test(body);
  if (body && decl >= 0 && offenders.length === 0 && usesWaveg) {
    ok("B111 refresh 里没有在 `const T` 之前调 T()（TDZ）；「一句话」标签走 wavegT 兜底");
  } else bad("B111", JSON.stringify({ found: Boolean(body), decl, offenders: offenders.length, usesWaveg }));
}

/* ── B112 · 内容工作台三屏（第 173 轮）────────────────────────── */
{
  /* 产品一页纸要的是三屏：今天 / 稿子 / 草稿箱。
     这里钉住：模块挂进 features/index.js、样式被 index 引入、左轨有工具入口、
     三屏标签和真实接口都在、欢迎 CTA 被捕获接管（不再让旧 pending-sheet 叠上来）。 */
  const html = readUiSource(REPO);
  const studioPath = path.join(REPO, "hosts/desktop/features/content_studio.js");
  const cssPath = path.join(REPO, "hosts/desktop/features/content_studio.css");
  const studio = fs.existsSync(studioPath) ? fs.readFileSync(studioPath, "utf8") : "";
  const css = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, "utf8") : "";
  const feIndex = fs.existsSync(path.join(REPO, "hosts/desktop/features/index.js"))
    ? fs.readFileSync(path.join(REPO, "hosts/desktop/features/index.js"), "utf8") : "";
  const wired = /content_studio\.css/.test(html) && /id="app-rail-studio"/.test(html)
    && /content_studio\.js/.test(feIndex);
  const tabs = /\[\["today", "今天"\], \["articles", "稿子"\], \["drafts", "草稿箱"\]\]/.test(studio);
  const apis = /window\.bitbot\.wx\.board/.test(studio) && /window\.bitbot\.wx\.article/.test(studio)
    && /window\.bitbot\.copyArticleBody/.test(studio) && /wx\.metrics/.test(studio)
    && /__bbOpenWxArticlePreview/.test(studio);
  const capture = /closest\("#welcome-workbench-cta"\)/.test(studio) && /, true\);/.test(studio);
  const style = /\.cs-panel\b/.test(css) && /#studio-modal|\.cs-modal\b/.test(css);
  if (wired && tabs && apis && capture && style) {
    ok("B112 内容工作台三屏（今天/稿子/草稿箱）接线齐：左轨入口 + 欢迎 CTA 捕获接管 + 真实接口 + 样式");
  } else {
    bad("B112", JSON.stringify({ wired, tabs, apis, capture, style }));
  }
}

/* ── B113 · 首启配置空态（第 176 轮）────────────────────────── */
{
  /* 规格见 docs/product/first-run-setup-spec.md：模型 → 公众号 → 无稿件三态。
     这里钉住：工作台会只读拉 llmStatus / wx.status，按真实状态渲染配置卡；
     卡片不回显密钥，动作只复用既有模型入口 / 连接应用入口 / 写下一篇。 */
  const html = readUiSource(REPO);
  const studio = fs.readFileSync(path.join(REPO, "hosts/desktop/features/content_studio.js"), "utf8");
  const setupCss = fs.readFileSync(path.join(REPO, "hosts/desktop/features/content_studio.css"), "utf8");
  const dict = fs.readFileSync(path.join(REPO, "hosts/desktop/i18n_dict.js"), "utf8");
  const wired = /llmStatus\(\)/.test(studio) && /window\.bitbot\.wx\.status/.test(studio)
    && /classifyReadiness\(llm, wx, [^,]+, \{ boardAvailable \}\)/.test(studio) && /renderSetup\(body\)/.test(studio)
    && /setupPrimaryAction\(\)/.test(studio);
  const actions = /#model-entry/.test(studio) && /#app-rail-apps|#connect-apps-btn/.test(studio)
    && /startWriting\(\)/.test(studio);
  const style = /\.cs-setup-card\b/.test(setupCss) && /\.cs-setup-title\b/.test(setupCss)
    && /\.cs-setup-gap\b/.test(setupCss);
  const keys = [
    "csSetupEyebrow", "csSetupModelTitle", "csSetupModelAction", "csSetupChannelTitle",
    "csSetupChannelAction", "csSetupEmptyTitle", "csSetupUnavailableTitle", "csSetupNote",
    "csSetupGapLlmKey", "csSetupGapWxAppid", "csSetupGapWxSecret", "csSetupGapContentEmpty",
    "csSetupDryTitle", "csSetupDryDesc", "csSetupIpTitle", "csSetupIpDesc", "csSetupIpGap",
    "csSetupCheckConnection", "csSetupRestrictedTitle", "csSetupRestrictedDesc", "csSetupRestrictedGap",
  ];
  const dictReady = keys.every((k) => (dict.match(new RegExp(k + ":", "g")) || []).length === 3);
  const noSecret = !/api[_-]?secret|appsecret|token=/.test(studio.toLowerCase());
  if (wired && actions && style && dictReady && noSecret) {
    ok("B113 首启配置空态接线齐：只读模型/公众号状态，模型/公众号/无稿件三态卡片，入口复用既有按钮，三语键齐全");
  } else {
    bad("B113", JSON.stringify({ wired, actions, style, dictReady, noSecret, missingKeys: keys.filter((k) => !(dict.match(new RegExp(k + ":", "g")) || []).length === 3) }));
  }
}

/* ── B114 · 首启 readiness 夹具三态（第 177 轮）────────────────────────── */
{
  /* 用最小 DOM 假件把工作台模块装进 VM：不依赖浏览器，也不改真实配置。
     夹具钉住规格里的优先级：模型 → 公众号 → 无稿件；运行时/看板读不到时
     不能误判成“没有稿件”，必须落到 unavailable 诚实态。 */
  const studioPath = path.join(REPO, "hosts/desktop/features/content_studio.js");
  const studioSrc = fs.readFileSync(studioPath, "utf8");
  const fakeEl = (tag) => ({
    tagName: String(tag || "div").toUpperCase(),
    className: "",
    textContent: "",
    title: "",
    hidden: false,
    dataset: {},
    attrs: {},
    children: [],
    classList: { toggle() {}, add() {}, remove() {} },
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains() { return false; },
    scrollIntoView() {},
  });
  const sandbox = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    Date,
    Event: function Event() {},
    document: {
      readyState: "complete",
      addEventListener() {},
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement: fakeEl,
      body: { contains() { return false; }, appendChild() {} },
    },
  };
  sandbox.window = {
    __bitbotHumanBoard: {},
    bitbot: null,
    t: (key) => key,
    addEventListener() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(studioSrc, sandbox, { filename: "content_studio.js" });
  const studio = sandbox.window.__bitbotContentStudio;

  if (!studio || !studio.debug || typeof studio.debug.classifyReadiness !== "function") {
    bad("B114", "content studio debug classifier missing");
  } else {
    const llmReady = { ok: true, key_configured: true, provider_id: "deepseek", model: "deepseek-chat" };
    const wxReady = { ok: true, config: { appid_set: true, secret_set: true, dry_run: false } };
    const invReady = { items: [{ id: "a", state: "draft_box" }] };
    const missingLlm = { ok: true, key_configured: false, provider_id: "", model: "" };
    const missingWx = { ok: true, config: { appid_set: false, secret_set: false, dry_run: false } };

    const modelFirst = studio.debug.classifyReadiness(missingLlm, missingWx, { items: [] }, { boardAvailable: true });
    const channel = studio.debug.classifyReadiness(llmReady, missingWx, { items: [] }, { boardAvailable: true });
    const empty = studio.debug.classifyReadiness(llmReady, wxReady, { items: [] }, { boardAvailable: true });
    const ready = studio.debug.classifyReadiness(llmReady, wxReady, invReady, { boardAvailable: true });
    const unavailable = studio.debug.classifyReadiness(llmReady, wxReady, null, { boardAvailable: false });
    const wxDry = { ok: true, config: { appid_set: true, secret_set: true, dry_run: true }, capabilities: { can_draft: false } };
    const wxIp = { ok: true, config: { appid_set: true, secret_set: true, dry_run: false }, capabilities: { can_draft: false, errcode: 40164 } };
    const wxBlocked = { ok: true, config: { appid_set: true, secret_set: true, dry_run: false }, capabilities: { can_draft: false, errcode: 0 } };
    const dry = studio.debug.classifyReadiness(llmReady, wxDry, { items: [] }, { boardAvailable: true });
    const ip = studio.debug.classifyReadiness(llmReady, wxIp, { items: [] }, { boardAvailable: true });
    const blocked = studio.debug.classifyReadiness(llmReady, wxBlocked, { items: [] }, { boardAvailable: true });
    const dryReady = studio.debug.classifyReadiness(llmReady, wxDry, invReady, { boardAvailable: true });
    const ipReady = studio.debug.classifyReadiness(llmReady, wxIp, invReady, { boardAvailable: true });
    const blockedReady = studio.debug.classifyReadiness(llmReady, wxBlocked, invReady, { boardAvailable: true });

    const modelOk = modelFirst.state === "setup-model"
      && modelFirst.gaps.includes("llm_key") && modelFirst.gaps.includes("llm_provider") && modelFirst.gaps.includes("llm_model")
      && !modelFirst.gaps.includes("wx_appid");
    const channelOk = channel.state === "setup-channel" && channel.gaps.includes("wx_appid") && channel.gaps.includes("wx_secret");
    const emptyOk = empty.state === "empty-content" && empty.gaps.includes("content_empty");
    const readyOk = ready.state === "ready" && ready.gaps.length === 0 && ready.ready === true;
    const unavailableOk = unavailable.state === "unavailable" && unavailable.gaps.includes("setup_status") && unavailable.ready === false;
    const dryOk = dry.state === "channel-dry" && dry.restricted === true && dry.condition === "dry_run"
      && dry.gaps.includes("dry_run") && dry.ready === false;
    const ipOk = ip.state === "channel-ip" && ip.restricted === true && ip.condition === "ip_whitelist"
      && ip.gaps.includes("ip_whitelist") && ip.ready === false;
    const blockedOk = blocked.state === "channel-blocked" && blocked.restricted === true && blocked.condition === "blocked"
      && blocked.gaps.includes("blocked") && blocked.ready === false;
    const restrictedReadyOk = [dryReady, ipReady, blockedReady].every((r) => r.state === "ready" && r.restricted === true && r.ready === true);
    const noticeFor = (r, condition, textKey) => {
      const notice = studio.debug.restrictedNotice ? studio.debug.restrictedNotice(r) : null;
      return Boolean(notice && notice.dataset.condition === condition
        && /cs-restricted-note/.test(notice.className)
        && notice.children[1].children[1].textContent === textKey
        && notice.children[2].textContent === "csSetupCheckConnection");
    };
    const dryNoticeOk = noticeFor(dryReady, "dry_run", "csTodayRestrictedDry");
    const ipNoticeOk = noticeFor(ipReady, "ip_whitelist", "csTodayRestrictedIp");
    const blockedNoticeOk = noticeFor(blockedReady, "blocked", "csTodayRestrictedBlocked");
    const readyNotice = studio.debug.restrictedNotice ? studio.debug.restrictedNotice(ready) : "missing";
    const noticeOk = dryNoticeOk && ipNoticeOk && blockedNoticeOk && readyNotice === null;
    const serialized = JSON.stringify({ modelFirst, channel, empty, ready, unavailable, dry, ip, blocked, dryReady, ipReady, blockedReady, readyNotice });
    const noSecret = !/appsecret|token=|"secret"\s*:|"secretValue"\s*:/i.test(serialized);

    if (modelOk && channelOk && emptyOk && readyOk && unavailableOk && dryOk && ipOk && blockedOk && restrictedReadyOk && noticeOk && noSecret) {
      ok("B114 首启 readiness 夹具覆盖模型/公众号/无稿件/ready/看板不可用/dry-run/40164/blocked；已有稿件三类受限提示被消费，模型优先于公众号，受限状态不回显密钥");
    } else {
      bad("B114", JSON.stringify({ modelFirst, channel, empty, ready, unavailable, dry, ip, blocked, dryReady, ipReady, blockedReady, dryNoticeOk, ipNoticeOk, blockedNoticeOk, noticeOk, noSecret }));
    }
  }
}

/* ── B115 · 首启空数据根 CLI 夹具（第 178 轮）────────────────────────── */
{
  const fixtureAudit = (scenario) => {
    const r = spawnSync(process.execPath, [
      "scripts/first_run_setup_audit.js",
      "--fixture",
      scenario,
      "--json",
    ], { cwd: REPO, encoding: "utf8", timeout: 120000 });
    if (r.status !== 0) return { error: (r.stderr || r.stdout || "").trim() };
    try { return JSON.parse(r.stdout); } catch (err) { return { error: String(err) }; }
  };

  const model = fixtureAudit("model");
  const channel = fixtureAudit("channel");
  const empty = fixtureAudit("empty");

  const modelOk = model.state === "setup-model"
    && model.llm && model.llm.configured === false
    && model.llm.missing.includes("provider") && model.llm.missing.includes("base_url")
    && model.llm.missing.includes("model") && model.llm.missing.includes("api_key")
    && model.content && model.content.total === 0;
  const channelOk = channel.state === "setup-channel"
    && channel.llm && channel.llm.configured === true
    && channel.wechat && channel.wechat.configured === false
    && channel.wechat.missing.includes("appid") && channel.wechat.missing.includes("secret")
    && channel.content && channel.content.total === 0;
  const emptyOk = empty.state === "empty-content"
    && empty.llm && empty.llm.configured === true
    && empty.wechat && empty.wechat.configured === true
    && empty.content && empty.content.total === 0;
  const serialized = JSON.stringify({ model, channel, empty });
  const noRealSecret = !/appsecret|token=|wx[0-9a-f]{16,}/i.test(serialized);

  if (modelOk && channelOk && emptyOk && noRealSecret) {
    ok("B115 首启空数据根夹具覆盖缺模型/缺公众号/无稿件；CLI 分类与规格优先级一致，不回显真实凭证");
  } else {
    bad("B115", JSON.stringify({ modelOk, channelOk, emptyOk, noRealSecret, model, channel, empty }));
  }
}

/* ── B116 · 公众号受限分支夹具：dry-run / 40164（第 179 轮）────────────────── */
{
  const fixtureAudit = (scenario) => {
    const r = spawnSync(process.execPath, [
      "scripts/first_run_setup_audit.js",
      "--fixture",
      scenario,
      "--json",
    ], { cwd: REPO, encoding: "utf8", timeout: 120000 });
    if (r.status !== 0) return { error: (r.stderr || r.stdout || "").trim() };
    try { return JSON.parse(r.stdout); } catch (err) { return { error: String(err) }; }
  };

  const dry = fixtureAudit("channel-dry");
  const ip = fixtureAudit("channel-ip");
  const blocked = fixtureAudit("channel-blocked");

  const dryOk = dry.state === "empty-content"
    && dry.llm && dry.llm.configured === true
    && dry.wechat && dry.wechat.configured === true
    && dry.wechat.condition === "dry_run"
    && dry.wechat.restricted === true
    && dry.wechat.dry_run === true
    && dry.wechat.missing.length === 0
    && dry.wechat.capability && dry.wechat.capability.can_draft === false;
  const ipOk = ip.state === "empty-content"
    && ip.llm && ip.llm.configured === true
    && ip.wechat && ip.wechat.configured === true
    && ip.wechat.condition === "ip_whitelist"
    && ip.wechat.restricted === true
    && ip.wechat.dry_run === false
    && ip.wechat.missing.length === 0
    && ip.wechat.capability && Number(ip.wechat.capability.errcode) === 40164
    && ip.wechat.capability.can_draft === false;
  const blockedOk = blocked.state === "empty-content"
    && blocked.llm && blocked.llm.configured === true
    && blocked.wechat && blocked.wechat.configured === true
    && blocked.wechat.condition === "blocked"
    && blocked.wechat.restricted === true
    && blocked.wechat.dry_run === false
    && blocked.wechat.missing.length === 0
    && blocked.wechat.capability && blocked.wechat.capability.can_draft === false;
  const serialized = JSON.stringify({ dry, ip, blocked });
  const noRealSecret = !/appsecret|token=|wx[0-9a-f]{16,}/i.test(serialized);

  if (dryOk && ipOk && blockedOk && noRealSecret) {
    ok("B116 公众号受限分支夹具覆盖 dry-run、40164 与 blocked；凭据已配不回显缺失，Restricted 说明不冒充已连接");
  } else {
    bad("B116", JSON.stringify({ dryOk, ipOk, blockedOk, noRealSecret, dry, ip, blocked }));
  }
}

/* ── B117 · 首启 UI 合同差账（第 180 轮）────────────────────────── */
{
  const reportPath = path.join(REPO, "harness/reports/2026-12-19-first-run-ui-contract.json");
  const r = spawnSync(process.execPath, [
    "scripts/first_run_setup_audit.js",
    "--ui-contract",
    "--json",
    "--report",
    reportPath,
  ], { cwd: REPO, encoding: "utf8", timeout: 120000 });
  let contract = null;
  try { contract = JSON.parse(r.stdout); } catch (err) { contract = { error: String(err), stderr: r.stderr }; }

  const byId = Object.fromEntries((contract.rows || []).map((row) => [row.id, row]));
  const wiredRows = ["setup-model", "setup-channel", "empty-content", "unavailable", "channel-dry", "channel-ip", "channel-blocked", "today-restricted"]
    .map((id) => byId[id])
    .every((row) => row && row.source_status === "wired" && row.reachability === "needs-cdp");
  const dryRow = byId["channel-dry"];
  const ipRow = byId["channel-ip"];
  const blockedRow = byId["channel-blocked"];
  const todayRow = byId["today-restricted"];
  const restrictedConsumed = contract.desktop_wiring
    && contract.desktop_wiring.condition_consumed === true
    && contract.desktop_wiring.restricted_consumed === true
    && contract.desktop_wiring.ip_whitelist_consumed === true
    && contract.desktop_wiring.today_restricted_notice === true;
  const restrictedContractOk = dryRow && dryRow.evidence && dryRow.evidence.copy_keys && dryRow.evidence.style === true
    && ipRow && ipRow.evidence && ipRow.evidence.copy_keys && ipRow.evidence.style === true
    && blockedRow && blockedRow.evidence && blockedRow.evidence.copy_keys && blockedRow.evidence.style === true
    && todayRow && todayRow.evidence && todayRow.evidence.notice === "cs-restricted-note"
    && todayRow.evidence.copy_keys && todayRow.evidence.style === true
    && restrictedConsumed;
  const noSecret = !/appsecret|token=|"secret"\s*:|"secretValue"\s*:|wx[0-9a-f]{16,}/i.test(JSON.stringify(contract));

  if (wiredRows && restrictedContractOk && contract.dict_ready === true && noSecret) {
    ok("B117 首启 UI 合同：模型/公众号/无稿件/不可用/dry-run/40164/blocked/已有稿件受限提示静态接线齐；CDP 干净启动可达性仍待复验");
  } else {
    bad("B117", JSON.stringify({ wiredRows, restrictedContractOk, dictReady: contract.dict_ready, noSecret, contract }));
  }
}

/* ── B118 · 第 229 轮：凭据已配的受限态回「今天」页 + 需求台侧栏不重复 Bot 条 ─────────
   新用户走查：模型和公众号凭据都配好、只是出口 IP 不在白名单（或 dry-run / 还没稿件）时，
   内容工作台整页被「首启配置」卡顶掉，用户说这页不该有。现在这三种状态回正常「今天」页，
   受限态用顶部非打断提示条；账号健康也不能在受限时写「可进草稿箱」。
   需求台左栏曾把作废的 #bot-strip 强制显示，Bot 区多出一颗无文字 ✦ 头像。 */
{
  const studio = fs.readFileSync(path.join(REPO, "hosts/desktop/features/content_studio.js"), "utf8");
  const issueCss = fs.readFileSync(path.join(REPO, "hosts/desktop/features/botark_issue_desk.css"), "utf8");
  const html = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8");
  const softStates = /SOFT_READINESS_STATES\s*=\s*\{[^}]*"channel-ip":\s*true[^}]*"channel-dry":\s*true[^}]*"empty-content":\s*true/.test(studio);
  const renderSoft = /const soft = Boolean\(r && SOFT_READINESS_STATES\[r\.state\]\)/.test(studio)
    && /!r\.ready && !soft/.test(studio);
  const noticeSoft = /r\.state === "channel-ip" \|\| r\.state === "channel-dry"/.test(studio);
  const healthHonest = /wxRestricted/.test(studio) && /出口 IP 不在白名单，暂不能直接推箱/.test(studio);
  const issueBlock = (/v16-issues-view #agents #bot-list,[\s\S]{0,260}?display: block !important;/.exec(issueCss) || [""])[0];
  const noStripInIssues = Boolean(issueBlock) && !/#bot-strip/.test(issueBlock) && !/#room-list/.test(issueBlock);
  const ctaPill = /#welcome-workbench-cta \{[^}]*height: 36px !important;[^}]*background: var\(--accent\) !important;/.test(html);
  if (softStates && renderSoft && noticeSoft && healthHonest && noStripInIssues && ctaPill) {
    ok("B118 第 229 轮：channel-ip/channel-dry/empty-content 回「今天」页 + 非打断受限提示条（不再整页首启配置卡）；账号健康不冒充可推箱；需求台侧栏不强制显示 #bot-strip/#room-list；欢迎主 CTA 为 accent 胶囊");
  } else {
    bad("B118", JSON.stringify({ softStates, renderSoft, noticeSoft, healthHonest, noStripInIssues, ctaPill }));
  }
}

console.log(`prove_content_workbench pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("prove_content_workbench ERROR " + ((e && e.stack) || e));
  process.exit(1);
});
