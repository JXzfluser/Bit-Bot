#!/usr/bin/env node
"use strict";

/**
 * prove_publish_handoff_ops — 人发后回填摩擦 + 北极星交接度量
 *
 * 第 161 轮（门禁减脂）：以前 F1/F2/N1/T1 直接读**用户真数据** data/wechat-mp/topics.json 与
 * data/wechat-mp/articles/ —— 用户新加两条还没立稿的选题，门就红（2026-12-19 实测：8 条里
 * 2 条未挂 article_id ⇒ T1 红、N1 的 topics_orphan===0 红）。那不是产品坏了，是尺读的是
 * 会变的用户数据。现在改成**隔离 fixture**（临时 dataRoot + BITBOT_DATA_ROOT）：
 *   1. 真建一篇走到「等你在后台发表」的稿（有封面/摘要/首图 + media_id）；
 *   2. 选题池 fixture：1 条 promoteTopic 挂上 article_id、1 条不立稿（孤儿位置有人）；
 *   3. 再用 wx.js find / north_star --json 在同一隔离根上验：
 *      F1/F2 标题→id 解析（精确 / 找不到退 2）；
 *      N1 publish_handoff 给出 need_you/copy_title/track_hint，且选题计数如实（1 链接 / 1 孤儿，
 *         孤儿写进 gaps —— 不把孤儿数报成 0）；
 *      T1 选题池里挂上的 article_id 真的指向存在的稿。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));

let pass = 0;
let fail = 0;
const ok = (m) => {
  pass++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  fail++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 240) : ""));
};

console.log("Publish handoff ops proof");

/* 能过机器审稿的正文（同 prove_wechat_pipeline 的 GOOD_BODY 形状：来源/表格/A-B 选择/边界）。 */
const GOOD_BODY = [
  "数据来源：公众号后台「内容分析」2026-10-30 至 2026-11-29 快照。",
  "",
  "结论先说：30 天 4,609 阅读里 95.8% 来自推荐，账号还没建立稳定分发。[src:后台快照]",
  "",
  "### 一、流量结构",
  "",
  "| 来源 | 占比 |",
  "| --- | ---: |",
  "| 推荐 | 95.8% |",
  "| 搜一搜 | 1.8% |",
  "| 公众号消息 | 0.9% |",
  "",
  "### 二、下一步怎么做",
  "",
  "- 标题先写结果，不写动作。",
  "- 每篇留一个可截图转发的表。",
  "- 文末用 A/B 选择决定下一篇。",
  "- 发布节奏改成每周三篇。",
  "",
  ("这一段的目的是把字数补到合理区间，同时保持每段都短。" +
    "公众号的读者是滑过来的，一段超过五六行就会划走，所以这里刻意把长句拆开。" +
    "如果你也在做小号，先看自己的流量来源结构，再决定要不要日更；" +
    "靠推荐的账号，日更只会把有限的推荐额度摊薄。").repeat(3),
  "",
  "### 三、这轮要看什么",
  "",
  "下面这篇写「哪种稿值得写第二篇」，还是写「30 天数据怎么读」？",
  "",
  "选 A 还是 B，回一个字就行。",
  "",
  "### 四、边界",
  "",
  "这份快照只覆盖 30 天，样本是 18 篇，不足以证明「推荐机制偏好什么」。" +
    "它能证明的只有一件事：这个号目前没有稳定的读者入口，阅读量由单篇是否被推荐决定。" +
    "所以下一批不追热点，先把三篇「有结果、可截图、文末带选择」的稿子跑完，再看推荐有没有接住。",
  "",
  "### 五、下一篇怎么写",
  "",
  "把「哪类稿值得写第二篇」拆成三个可验证的问题：标题有没有给结果、开头三段有没有给数字、" +
    "文末有没有让人做一个二选一的决定。三个问题答不上来，这篇就不发，先回炉。",
].join("\n");

/* ---------- 隔离根 + fixture ------------------------------------------------ */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pub-handoff-"));
const pipe = createWechatPipeline({ dataRoot: TMP, mp: null });
const TITLE = "一张图看懂我们的 Agent 怎么跑完一件事";
const art = pipe.newArticle({ title: TITLE, kind: "结果拆解" });
pipe.saveDraft(art.id, GOOD_BODY);
pipe.reviewArticle(art.id);
pipe.renderHtml(art.id);
{
  /* 让这篇过「箱里那版能发」的面部闸：正文有图 + 封面 thumb + 摘要 + publish.json media_id
     （同 prove_wechat_pipeline W-77/78 fixture；不是伪造接口回执，只模拟人已推进箱）。 */
  const dir = path.join(TMP, "wechat-mp", "articles", art.id);
  const htmlPath = path.join(dir, "article.html");
  fs.writeFileSync(htmlPath, '<p><img src="cards/cover-01.png" alt="首图"></p>' + fs.readFileSync(htmlPath, "utf8"));
  const metaPath = path.join(dir, "meta.json");
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  meta.thumb_media_id = "THUMB_FIXTURE_PUB_HANDOFF";
  meta.digest = "这篇讲一条链路怎么把稿子推到待发，人只做两次判断";
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  fs.writeFileSync(
    path.join(dir, "publish.json"),
    JSON.stringify({ mode: "draft", media_id: "MEDIA_FIXTURE_PUB_HANDOFF", at: new Date().toISOString() }),
  );
  pipe.stampStage(art.id, "publish", "fixture 进草稿箱");
}
/* 选题池 fixture：一条立稿（linked）、一条只入池（orphan）。 */
const tLinked = pipe.addTopic({ title: "接手周报两周，我每周省下 90 分钟", kind: "实测", evidence: true });
const tOrphan = pipe.addTopic({ title: "为什么我不再追热点", kind: "判断复盘", evidence: true });
const promoted = pipe.promoteTopic(tLinked.id);

function runScript(args) {
  const r = spawnSync(process.execPath, args, {
    encoding: "utf8",
    cwd: REPO,
    env: Object.assign({}, process.env, { BITBOT_DATA_ROOT: TMP }),
  });
  let j = null;
  try {
    j = JSON.parse(String(r.stdout || "").trim());
  } catch (_) {
    j = null;
  }
  return { r, j };
}

/* ---------- F1/F2：wx.js find --title（隔离根） ---------------------------- */
{
  const { j } = runScript([path.join(REPO, "scripts/wx.js"), "find", "--title", TITLE]);
  if (j && j.ok && j.id === art.id && j.match === "exact") ok("F1 wx find --title 解析到 fixture 稿（精确命中 article id）");
  else bad("F1", JSON.stringify(j));
}

{
  const { r, j } = runScript([path.join(REPO, "scripts/wx.js"), "find", "--title", "不存在的稿件标题XYZ"]);
  if (j && j.ok === false && j.error === "title_not_found" && r.status === 2) ok("F2 找不到标题退出 2");
  else bad("F2", JSON.stringify({ status: r.status, j }));
}

/* ---------- S1：wx.js 断电保护（静态锚点） ---------------------------------- */
{
  const src = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
  if (/resolveArticleId/.test(src) && /track --title/.test(src) && /cmd === "find"/.test(src)) {
    ok("S1 wx.js 有 find + resolveArticleId + track --title 文档");
  } else bad("S1", "missing helpers");
}

/* ---------- N1：north_star 交接度量（隔离根） ------------------------------ */
let ns = null;
{
  const { j } = runScript([path.join(REPO, "scripts/north_star.js"), "--json"]);
  ns = j;
  const h = j && j.publish_handoff;
  if (
    j &&
    j.ok &&
    h &&
    typeof h.need_you === "number" &&
    h.need_you >= 1 &&
    h.copy_title === TITLE &&
    /track --title/.test(h.track_hint || "") &&
    j.content &&
    j.content.topics_linked === 1 &&
    j.content.topics_orphan === 1 &&
    Array.isArray(j.gaps) &&
    j.gaps.some((g) => /选题池 1 条尚未挂 article_id/.test(String(g)))
  ) {
    ok("N1 north_star 含 publish_handoff（need_you/copy_title/track_hint），选题计数如实：1 链接 / 1 孤儿且孤儿写进 gaps");
  } else bad("N1", JSON.stringify({ handoff: h, content: j && j.content, gaps: j && j.gaps }));
}

/* ---------- T1：选题池 fixture 里挂上的 article_id 真的指向存在的稿 ---------- */
{
  const topics = JSON.parse(fs.readFileSync(path.join(TMP, "wechat-mp", "topics.json"), "utf8"));
  const linked = topics.filter((t) => Boolean(t.article_id));
  const orphan = topics.filter((t) => !t.article_id);
  const linkedExists = linked.length === 1 && linked[0].id === tLinked.id
    && promoted.ok && linked[0].article_id === promoted.article_id
    && fs.existsSync(path.join(TMP, "wechat-mp", "articles", linked[0].article_id, "state.json"));
  const orphanOk = orphan.length === 1 && orphan[0].id === tOrphan.id
    && ns && ns.content && ns.content.topics_orphan === 1;
  if (linkedExists && orphanOk) ok("T1 选题池 fixture：立稿那条挂的 article_id 指向真存在的稿，未立稿那条如实留在孤儿位");
  else bad("T1", JSON.stringify({ n: topics.length, linked: linked.map((t) => [t.id, t.article_id]), orphan: orphan.map((t) => t.id), promoted }));
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
console.log(`prove_publish_handoff_ops pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
