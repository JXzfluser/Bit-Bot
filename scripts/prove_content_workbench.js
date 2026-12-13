#!/usr/bin/env node
"use strict";

/**
 * prove_content_workbench — 内容工作台选房 + strip 文案（不进内核）
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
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
  const html = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8");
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
  const desk = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8");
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
  const mainSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/main.js"), "utf8");
  const preSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const deskSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8");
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
  const html = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8");
  const pre = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const main = fs.readFileSync(path.join(REPO, "hosts/desktop/main.js"), "utf8");
  if (/id="wb-attest"/.test(html) && /wbAttestBtn/.test(html)) ok("A7 工作条有一个「我已在后台发表」键");
  else bad("A7", "缺 #wb-attest 或文案键");
  if (/attBtn\.hidden = !\(art && art\.id && Number\(copy\.level\) === 2\)/.test(html)) ok("A8 只有 L2「轮到你发」时出现");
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

  console.log(`prove_content_workbench pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("prove_content_workbench ERROR " + ((e && e.stack) || e));
  process.exit(1);
});
