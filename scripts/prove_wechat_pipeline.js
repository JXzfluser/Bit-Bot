"use strict";

/**
 * Gate: 公众号全链路（G-32）—— 选题 → 稿 → 审 → 排版 → 发布 → 跟踪 → 复盘。
 *
 * 这条门禁要证明的不是「代码能跑」，而是**每一步都不可被跳过、错误都如实**：
 *   1. 没凭证时全链路可以干跑，但绝不伪造 media_id / publish_id；
 *   2. token 落盘复用，40001 只重取一次；40164 要说是 IP 白名单的问题；
 *   3. 草稿请求体符合微信要求（封面 thumb_media_id、content、评论开关）；
 *   4. 审稿 blocker 是硬闸：诱导词/绝对化/缺 A/B/开头闷 都要拦住；
 *   5. 稿子改一个字，上一次审稿作废；阶段不能跳。
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { createWechatMp } = require(path.join(REPO, "hosts/shared/wechat_mp"));
const { createWechatPipeline, reviewContent, humannessScore, scoreTopic } = require(path.join(REPO, "hosts/shared/wechat_pipeline"));
const { createSignalStore, titleFeatures, briefMarkdown } = require(path.join(REPO, "hosts/shared/wechat_signals"));

let pass = 0;
let fail = 0;
const ok = (n) => { pass += 1; console.log("ok", n); };
const bad = (n, d) => { fail += 1; console.error("FAIL", n, d === undefined ? "" : d); };
const check = (c, n, d) => (c ? ok(n) : bad(n, d));

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-wx-" + tag + "-"));
}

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
  "这一段的目的是把字数补到合理区间，同时保持每段都短。" +
    "公众号的读者是滑过来的，一段超过五六行就会划走，所以这里刻意把长句拆开。" +
    "如果你也在做小号，先看自己的流量来源结构，再决定要不要日更；" +
    "靠推荐的账号，日更只会把有限的推荐额度摊薄。".repeat(3),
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
    "所以下一批不追热点，先把三篇「有结果、可截图、文末带选择」的稿子跑完，再看推荐有没有接住。" +
    "如果三篇之后仍然是同样的分布，那问题不在选题，而在账号本身还没被推荐系统认定为某个垂类。",
  "",
  "### 五、下一篇怎么写",
  "",
  "把「哪类稿值得写第二篇」拆成三个可验证的问题：标题有没有给结果、开头三段有没有给数字、" +
    "文末有没有让人做一个二选一的决定。三个问题答不上来，这篇就不发，先回炉。" +
    "这条标准先用在下一批三篇上，跑完再改。",
].join("\n");

/** 一个够用的微信 API 桩：token / 草稿 / 发布 / 素材 / 数据。 */
function wxStub(opts = {}) {
  const seen = [];
  let tokenSeq = 0;
  let draftCalls = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const url = new URL(req.url, "http://127.0.0.1");
      const send = (obj) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = raw; }
      seen.push({ path: url.pathname, token: url.searchParams.get("access_token"), body });

      if (url.pathname === "/cgi-bin/stable_token") {
        tokenSeq += 1;
        if (opts.tokenFail) return send(opts.tokenFail);
        return send({ access_token: "tk" + tokenSeq, expires_in: 7200 });
      }
      if (url.pathname === "/cgi-bin/material/add_material") {
        return send({ media_id: "COVER1", url: "http://img.example/c.jpg" });
      }
      if (url.pathname === "/cgi-bin/draft/add") {
        draftCalls += 1;
        if (opts.draftErrcode && draftCalls === 1) {
          return send({ errcode: opts.draftErrcode, errmsg: "stub error" });
        }
        return send({ media_id: "MID1" });
      }
      if (url.pathname === "/cgi-bin/draft/delete") {
        return send({ errcode: 0, errmsg: "ok" });
      }
      if (url.pathname === "/cgi-bin/freepublish/submit") return send({ publish_id: "P1", msg_data_id: "M1" });
      if (url.pathname === "/cgi-bin/freepublish/get") return send({ publish_status: 0, article_id: "A1" });
      if (url.pathname === "/datacube/getarticlesummary") {
        return send({ list: [{ msgid: "1", title: "x", int_page_read_count: 312 }] });
      }
      return send({ errcode: 404, errmsg: "stub: unknown path " + url.pathname });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({
        server,
        seen: () => seen.slice(),
        port: server.address().port,
        close: () => new Promise((r) => server.close(r)),
      }),
    );
  });
}

async function main() {
  /* ---- 1. 没凭证：能干跑，但不能假装发出去 ---------------------------- */
  const dirNone = tmpRoot("none");
  const mpNone = createWechatMp({ dataRoot: dirNone, env: {} });
  const capsNone = await mpNone.capabilities();
  check(capsNone.level === "none" && capsNone.dry_run === true, "W-01 没凭证时能力如实报 none/dry_run", capsNone);

  const dryDraft = await mpNone.draftAdd([{ title: "t", content: "<p>x</p>", thumb_media_id: "c" }]);
  check(
    dryDraft.ok === false && dryDraft.dry_run === true && dryDraft.code === "no_credentials" && !dryDraft.media_id,
    "W-02 没凭证时草稿只给干跑预览，明确报 no_credentials，不返回 media_id",
    dryDraft,
  );
  check(
    !fs.existsSync(mpNone.paths.tokenFile),
    "W-03 没凭证时不会写出 token 缓存",
  );

  /* ---- 2. 有凭证：token 落盘复用 ------------------------------------- */
  const stub = await wxStub({ draftErrcode: 40001 });
  const dirOk = tmpRoot("ok");
  const envOk = {
    BITBOT_WX_MP_APPID: "appid-test",
    BITBOT_WX_MP_SECRET: "secret-test",
    BITBOT_WX_MP_API_BASE: "http://127.0.0.1:" + stub.port,
  };
  const mp = createWechatMp({ dataRoot: dirOk, env: envOk });
  const t1 = await mp.token({});
  check(t1.ok && String(t1.access_token).startsWith("tk"), "W-04 能取到 access_token");
  check(fs.existsSync(mp.paths.tokenFile), "W-05 token 缓存落盘");
  const tokenCalls1 = stub.seen().filter((s) => s.path === "/cgi-bin/stable_token").length;
  const mp2 = createWechatMp({ dataRoot: dirOk, env: envOk });
  await mp2.token({});
  const tokenCalls2 = stub.seen().filter((s) => s.path === "/cgi-bin/stable_token").length;
  check(tokenCalls2 === tokenCalls1, "W-06 第二次取 token 走缓存，不再打 stable_token", { tokenCalls1, tokenCalls2 });

  /* ---- 3. 40001 自动重取一次 ----------------------------------------- */
  const draftRes = await mp.draftAdd([{ title: "标题", content: "<p>正文</p>", thumb_media_id: "COVER1" }]);
  const draftPaths = stub.seen().filter((s) => s.path === "/cgi-bin/draft/add");
  check(
    draftRes.ok && draftRes.media_id === "MID1" && draftPaths.length === 2,
    "W-07 草稿遇 40001 换 token 后重试成功（且只重试一次）",
    { res: draftRes, calls: draftPaths.length },
  );
  const payload = draftPaths[draftPaths.length - 1].body.articles[0];
  check(
    payload.title === "标题" && payload.content.includes("正文") && payload.thumb_media_id === "COVER1" &&
      payload.need_open_comment === 1,
    "W-08 草稿请求体带 title/content/thumb_media_id/评论开关",
    payload,
  );

  const delRes = await mp.draftDelete("MID_OLD");
  const delPaths = stub.seen().filter((s) => s.path === "/cgi-bin/draft/delete");
  check(
    delRes.ok && delRes.deleted === true && delRes.media_id === "MID_OLD" &&
      delPaths.length === 1 && delPaths[0].body && delPaths[0].body.media_id === "MID_OLD",
    "W-08b draftDelete 打 /cgi-bin/draft/delete 且回 deleted",
    { res: delRes, calls: delPaths },
  );
  const delEmpty = await mp.draftDelete("");
  check(
    delEmpty.ok === false && delEmpty.code === "no_media_id",
    "W-08c draftDelete 缺 media_id 直接拒",
    delEmpty,
  );

  /* ---- 4. 40164 要说是 IP 白名单 -------------------------------------- */
  const stubIp = await wxStub({ draftErrcode: 40164 });
  const mpIp = createWechatMp({
    dataRoot: tmpRoot("ip"),
    env: Object.assign({}, envOk, { BITBOT_WX_MP_API_BASE: "http://127.0.0.1:" + stubIp.port }),
  });
  const ipRes = await mpIp.draftAdd([{ title: "t", content: "c", thumb_media_id: "x" }]);
  check(
    ipRes.ok === false && ipRes.errcode === 40164 && /IP 白名单/.test(ipRes.hint || ""),
    "W-09 40164 如实报「IP 白名单」，不重试也不吞错",
    ipRes,
  );

  /* ---- 5. 发布 / 素材 / 数据 ----------------------------------------- */
  const live = await mp.freepublishSubmit("MID1");
  check(live.ok && live.publish_id === "P1", "W-10 群发提交拿到 publish_id");
  const stat = await mp.freepublishGet("P1");
  check(stat.ok && stat.status === 0, "W-11 发布状态可回读（0=成功）");
  const cover = await mp.addMaterialImage(path.join(dirOk, "nope.png"));
  check(cover.ok === false && cover.code === "no_file", "W-12 封面文件不存在时直接说没文件，不发请求");

  const stats = await mp.articleSummary("2026-11-01", "2026-11-30");
  check(stats.ok && stats.list.length === 1, "W-13 图文数据接口可用（认证号）");

  /* ---- 6. 审稿规则 ---------------------------------------------------- */
  const good = reviewContent({
    title: "30 天后台数据：95.8% 阅读来自推荐",
    body: GOOD_BODY,
    meta: { digest: "一句话摘要" },
  });
  check(good.ok === true && good.blockers.length === 0, "W-14 合格稿零 blocker", good.blockers);
  check(good.stats.tables >= 1 && good.stats.lists >= 4, "W-15 统计能认出表格与清单", good.stats);

  const clickbait = reviewContent({ title: "震惊！这个方法必看", body: GOOD_BODY, meta: { digest: "d" } });
  check(
    clickbait.blockers.some((x) => x.code === "title_clickbait"),
    "W-16 标题诱导词是 blocker",
    clickbait.blockers,
  );

  const noCta = reviewContent({
    title: "一篇没有文末选择题的稿子",
    body: GOOD_BODY.replace(/选 A 还是 B，回一个字就行。/, "你怎么看？"),
    meta: { digest: "d" },
  });
  check(noCta.blockers.some((x) => x.code === "no_ab_cta"), "W-17 文末没有 A/B 是 blocker", noCta.blockers);

  const pairedAb = reviewContent({
    title: "一篇用 A./B. 成对选项收尾的稿子",
    body:
      GOOD_BODY +
      "\n\n## 文末\n\nA. 先把周报接过来，跑两周再决定要不要长期做。\nB. 先别接，继续手工写，等有整块时间再试。",
    meta: { digest: "d" },
  });
  check(
    !pairedAb.blockers.some((x) => x.code === "no_ab_cta"),
    "W-17b A./B. 成对出现的真实文末能过 CTA 闸",
    pairedAb.blockers,
  );

  const absolute = reviewContent({
    title: "一篇带绝对化用语的稿子",
    body: GOOD_BODY + "\n\n这是唯一绝对正确的做法。",
    meta: { digest: "d" },
  });
  check(absolute.blockers.some((x) => x.code === "absolute_claim"), "W-18 绝对化用语是 blocker");

  const unsourced = reviewContent({
    title: "一篇数字没有出处的稿子",
    body: GOOD_BODY.replace(/\[src:[^\]]+\]/g, "").replace(/^数据来源.*$/m, ""),
    meta: { digest: "d" },
  });
  check(
    unsourced.warns.some((x) => x.code === "numbers_unsourced"),
    "W-19 数字没有出处是 warn（不直接用 blocker 拦人）",
    unsourced.warns,
  );

  {
    const {
      extractDigestFromDraft,
      ensureDigest,
    } = require("../hosts/shared/wechat_pipeline");
    const bodyWith =
      GOOD_BODY + "\n\n**摘要**：本机链路六步每步有返回，人只在审稿和群发点头。\n";
    const dug = extractDigestFromDraft(bodyWith);
    check(/六步/.test(dug) && dug.length >= 8, "W-19b 正文「摘要：」行能抽出 digest", dug);
    const filled = ensureDigest({}, bodyWith);
    check(filled.filled === true && filled.digest === dug, "W-19c ensureDigest 回填 meta", filled);
    const kept = ensureDigest({ digest: "已有摘要保留不动" }, bodyWith);
    check(kept.filled === false && kept.digest === "已有摘要保留不动", "W-19d 已有 meta.digest 不覆盖", kept);
    const noDig = reviewContent({ title: "缺摘要的稿", body: GOOD_BODY, meta: {} });
    check(noDig.warns.some((x) => x.code === "digest_missing"), "W-19e 无 digest 仍 warn", noDig.warns);
    const withDig = reviewContent({
      title: "有摘要的稿",
      body: bodyWith,
      meta: ensureDigest({}, bodyWith).meta,
    });
    check(
      !withDig.warns.some((x) => x.code === "digest_missing"),
      "W-19f 回填后 review 无 digest_missing",
      withDig.warns,
    );

    const dRoot = tmpRoot("digest-sync");
    const pipeD = createWechatPipeline({ dataRoot: dRoot, mp: mpNone });
    const artD = pipeD.newArticle({ title: "摘要回填样本", kind: "实测" });
    pipeD.saveDraft(artD.id, bodyWith);
    const revD = pipeD.reviewArticle(artD.id);
    const metaD = JSON.parse(
      fs.readFileSync(path.join(dRoot, "wechat-mp", "articles", artD.id, "meta.json"), "utf8"),
    );
    check(
      revD.digest_filled === true &&
        String(metaD.digest || "").includes("六步") &&
        !(revD.warns || []).some((x) => x.code === "digest_missing"),
      "W-19g reviewArticle 自动写 meta.digest 且无 digest_missing",
      { digest: metaD.digest, warns: revD.warns, filled: revD.digest_filled },
    );
  }

  const buried = reviewContent({
    title: "开头全是长段的稿子",
    body: "长".repeat(200) + "\n\n" + "长".repeat(200) + "\n\n" + "长".repeat(200) + "\n\n" + GOOD_BODY,
    meta: { digest: "d" },
  });
  check(buried.blockers.some((x) => x.code === "lead_buried"), "W-20 前三段都过长算「开头没给结论」");

  /* 人味分：模板腔必须被挡住，且理由指得到具体项；正常稿子不能被误伤。 */
  {
    const AI_TEXT = "在当今数字化时代，内容创作者面临着前所未有的机遇与挑战。首先，我们需要明确目标受众；其次，要持续输出高质量内容；最后，通过数据反馈不断优化。综上所述，只有打造完整闭环，才能在竞争中持续发力。随着人工智能技术的发展，内容生产效率得到了显著提升。值得注意的是，优质内容仍然是核心竞争力。总而言之，创作者应当从多个维度持续改进，从而实现长期稳定的增长。";
    const humGood = humannessScore({ title: "x", body: GOOD_BODY });
    const humAi = humannessScore({ title: "x", body: AI_TEXT });
    check(humGood.score >= 70 && humGood.stats.ai_hits === 0, "W-20b 正常稿人味分 ≥70", humGood);
    check(humAi.score < 70 && humAi.reasons.some((r) => /模板腔/.test(r)), "W-20c 模板腔稿人味分 <70 且理由具体", humAi);
    const aiReview = reviewContent({ title: "一篇很模板的稿子", body: AI_TEXT + "\n\n你怎么看？", meta: { digest: "d" } });
    check(aiReview.blockers.some((x) => x.code === "humanness_low"), "W-20d 人味分低是 blocker（不是提示）", aiReview.blockers.map((b) => b.code));
  }

  /* ---- 7. 选题打分：没有证据就进不了 Brief ---------------------------- */
  const tReady = scoreTopic({ kind: "实测", evidence: "https://example.com/a", heat: 80 });
  const tNoEvidence = scoreTopic({ kind: "实测", heat: 99 });
  check(tReady.ready === true && tReady.score > tNoEvidence.score, "W-21 有证据的题排在没证据的前面", { tReady, tNoEvidence });
  check(tNoEvidence.ready === false, "W-22 没证据的题不允许进 Brief");

  /* ---- 8. 流水线闸口 -------------------------------------------------- */
  const dirPipe = tmpRoot("pipe");
  const stub2 = await wxStub({});
  const mpP = createWechatMp({
    dataRoot: dirPipe,
    env: Object.assign({}, envOk, { BITBOT_WX_MP_API_BASE: "http://127.0.0.1:" + stub2.port }),
  });
  const pipe = createWechatPipeline({ dataRoot: dirPipe, mp: mpP });
  const art = pipe.newArticle({ title: "30 天后台数据：95.8% 阅读来自推荐", kind: "判断复盘" });
  pipe.saveDraft(art.id, GOOD_BODY);
  const rev = pipe.reviewArticle(art.id);
  check(rev.ok === true, "W-23 合格稿审稿通过并落 review.json", rev.blockers);

  let skipErr = null;
  try { pipe.advance(art.id, "publish", ""); } catch (e) { skipErr = String(e.message); }
  check(Boolean(skipErr), "W-24 阶段不能跳（draft → publish 直接拒）", skipErr);

  /* 改了稿，旧审稿必须作废 */
  pipe.saveDraft(art.id, GOOD_BODY + "\n\n补一句。");
  check(
    !fs.existsSync(path.join(pipe.paths.articlesDir, art.id, "review.json")),
    "W-25 稿子改过，旧审稿记录立刻作废",
  );
  {
    /* 作废不等于删除：结论要进 review-history，否则"审稿通过过没有"永远查不清。 */
    const histDir = path.join(pipe.paths.articlesDir, art.id, "review-history");
    const kept = fs.existsSync(histDir) ? fs.readdirSync(histDir).filter((n) => n.endsWith(".json")) : [];
    const one = kept.length ? JSON.parse(fs.readFileSync(path.join(histDir, kept[0]), "utf8")) : null;
    check(kept.length === 1 && one && one.ok === true && Boolean(one.draft_sha1), "W-25b 作废的审稿挪进 review-history，没被抹掉", { kept });
  }
  const blocked = await pipe.publishDraft(art.id);
  check(blocked.ok === false && blocked.code === "review_blocked", "W-26 没有有效审稿时发布被拒", blocked);

  /* 重审 + 排版 + 缺封面 → 仍然拒 */
  pipe.reviewArticle(art.id);
  pipe.renderHtml(art.id);
  const noThumb = await pipe.publishDraft(art.id);
  check(noThumb.ok === false && noThumb.code === "no_thumb", "W-27 没有封面 thumb_media_id 时不发草稿", noThumb);

  /* 补封面 → 真发草稿 */
  const coverDir = tmpRoot("cover");
  const coverPath = path.join(coverDir, "cover.png");
  fs.writeFileSync(coverPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const coverRes = await mpP.addMaterialImage(coverPath);
  check(coverRes.ok && coverRes.media_id === "COVER1", "W-28 封面上传拿到 media_id");
  const metaFile = path.join(pipe.paths.articlesDir, art.id, "meta.json");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  meta.thumb_media_id = coverRes.media_id;
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  const pub = await pipe.publishDraft(art.id);
  check(pub.ok && pub.media_id === "MID1", "W-29 审稿通过 + 有封面 → 草稿进箱并拿到 media_id", pub);

  const liveNoConfirm = await pipe.goLive(art.id, { confirm: false });
  check(liveNoConfirm.code === "need_confirm", "W-30 群发没有显式确认就拒", liveNoConfirm);

  /* ---- 9. 跟踪 / 复盘 ------------------------------------------------- */
  pipe.recordMetrics(art.id, { read: 120, share: 1, comment: 0, new_followers: 0, source: "manual" });
  const ev = pipe.evaluate(art.id);
  check(ev.ok && ev.passed === 0, "W-31 未达标时如实报 0/4，不美化", ev);
  pipe.recordMetrics(art.id, { read: 360, share: 9, comment: 3, new_followers: 2 });
  const ev2 = pipe.evaluate(art.id);
  check(ev2.ok && ev2.passed === 4, "W-32 达标时 4/4", ev2);

  /* ---- 9b. 复盘结论（第 259 轮） ---- */
  {
    const futureMs = Date.now() + 49 * 3600 * 1000;
    const r = pipe.retroArticle(art.id, { nowMs: futureMs });
    check(r.ok === true && r.retro.verdict === "pass", "W-34 达标稿出复盘结论 verdict=pass", r.retro && r.retro.verdict);
    const retroFile = path.join(pipe.paths.articlesDir, art.id, "retro.json");
    check(fs.existsSync(retroFile), "W-34b retro.json 落盘");
    const rr = JSON.parse(fs.readFileSync(retroFile, "utf8"));
    check(rr.metrics.read === 360 && rr.metrics.share === 9 && rr.metrics.comment === 3 && rr.metrics.followers === 2, "W-34c 只回填已知观测值，缺项不补 0", JSON.stringify(rr.metrics));
    check(Array.isArray(rr.keep) && rr.keep.some((k) => k.includes("审稿通过")), "W-34d 保留项记审稿通过", rr.keep);
    check(Boolean(rr.conclusion) && Array.isArray(rr.evidence) && rr.evidence.includes("metrics.json"), "W-34e 结论与人话证据齐全");
    const st = pipe.loadArticle(art.id);
    check(st.stage === "retro" && st.history.some((h) => h.stage === "retro"), "W-34f 阶段推进到 retro 并留痕");

    const art2 = pipe.newArticle({ title: "还没回填的稿" });
    const r2 = pipe.retroArticle(art2.id);
    check(r2.ok === false && r2.code === "no_metrics", "W-35 无样本不出结论（no_metrics）", r2);
    check(!fs.existsSync(path.join(pipe.paths.articlesDir, art2.id, "retro.json")), "W-35b 无样本不写 retro.json");
    /* 清掉这篇空稿：不污染后面漏斗按篇计数（W-55）。 */
    fs.rmSync(path.join(pipe.paths.articlesDir, art2.id), { recursive: true, force: true });
  }

  const report = pipe.weeklyReport({ from: "2000-01-01", to: "2099-12-31" });
  check(
    report.markdown.includes("下一批约束") && report.published === 1,
    "W-33 周复盘产出 markdown 与约束段",
    report.published,
  );

  /* 外部约束（对标信号）必须同时进数组和 markdown，不能只活在返回值里。 */
  const sigLine = "对标 ×9.9「样本标题」：先拆它的标题钩子，不复用题材。";
  const withSig = pipe.weeklyReport({ from: "2000-01-01", to: "2099-12-31", extra_constraints: [sigLine] });
  check(withSig.constraints.includes(sigLine), "W-33b 外部约束进 constraints", withSig.constraints);
  check(withSig.markdown.includes(sigLine), "W-33c 外部约束也印进 markdown", withSig.markdown.slice(-160));

  /* ---- 9b. 对标信号库：宁缺毋滥 -------------------------------------- */
  const signals = createSignalStore({ dataRoot: dirPipe, now: () => Date.parse("2026-12-09T10:00:00Z") });
  check(signals.file.endsWith(path.join("wechat-mp", "signals.json")), "W-35 信号落在 <dataRoot>/wechat-mp/signals.json", signals.file);

  const s1 = signals.add({ account: "小号A", followers: 1000, read: 32000, likes: 210, url: "https://mp.weixin.qq.com/s/a", title: "低粉爆款" });
  check(s1.ok && s1.signal.ratio === 32, "W-36 倍率 = 阅读/粉丝，32 倍照存", s1.signal && s1.signal.ratio);

  const s2 = signals.add({ account: "大号B", followers: 50000, read: 30000 });
  check(!s2.ok && s2.error === "not_a_hit", "W-37 阅读低于粉丝不收（不是内容被推，是体量）", s2.error);

  const s3 = signals.add({ account: "小号A", followers: 0, read: 999 });
  check(!s3.ok && s3.error === "followers_invalid", "W-38 粉丝为 0 拒收，倍率没有意义", s3.error);

  const s4 = signals.add({ account: "重复", followers: 100, read: 900, url: "https://mp.weixin.qq.com/s/a" });
  check(!s4.ok && s4.error === "duplicate_signal", "W-39 同一链接不重复记", s4.error);

  signals.add({ account: "小号C", followers: 2000, read: 6000, url: "https://mp.weixin.qq.com/s/c" });
  const listed = signals.list({ limit: 10 });
  check(listed.total === 2 && listed.signals[0].ratio === 32, "W-40 列表按倍率降序", listed.signals.map((x) => x.ratio));

  const again = createSignalStore({ dataRoot: dirPipe });
  check(again.list().total === 2, "W-41 重开进程仍读得到（落盘不是内存）", again.list().total);

  /* 选题参考：只拆标题里看得见的结构，明写「不复用题材」。 */
  check(titleFeatures("被裁第 37 天，我把赔偿金算明白了").join(",") === "带具体数字,第一人称,具体金额或时长",
    "W-44 标题特征只认可见结构", titleFeatures("被裁第 37 天，我把赔偿金算明白了"));
  const brief = signals.brief({ limit: 3 });
  check(brief.markdown.includes("×32") && brief.markdown.includes("低粉爆款"),
    "W-45 参考里有倍率与标题", brief.markdown.split("\n").slice(0, 8).join(" / "));
  check(/不可学/.test(brief.markdown) && /不复用题材/.test(brief.markdown),
    "W-46 参考明确划出不可学项");
  const emptyBrief = briefMarkdown([]);
  check(/还没有对标信号/.test(emptyBrief), "W-47 没信号时如实说没有", emptyBrief.slice(0, 30));

  const rm = signals.remove(s1.signal.id);
  check(rm.ok && rm.total === 1, "W-42 记错了能删", rm.total);
  const rm2 = signals.remove("sig-nope");
  check(!rm2.ok && rm2.error === "signal_not_found", "W-43 删不存在的如实报错", rm2.error);

  /* ---- 9b. 本周漏斗：四个数对同一批稿逐篇判定 ------------------------- */
  {
    const t = pipe.addTopic({ title: "漏斗样本", kind: "实测", evidence: "https://example.com/f", heat: 70 });
    check(Boolean(t && t.id), "W-48 选题池能落一条（漏斗第一段的池子）", t);
    const art2 = pipe.newArticle({ title: "漏斗样本：一篇走到发布的稿", kind: "实测" });
    pipe.saveDraft(art2.id, GOOD_BODY);
    const rev2 = pipe.reviewArticle(art2.id);
    check(rev2.ok === true, "W-49 漏斗样本审稿通过", rev2.blockers);
    pipe.recordMetrics(art2.id, { read: 300, share: 12, comment: 3, new_followers: 2 });
    const fn = pipe.funnel({ days: 7 });
    const step = (k) => (fn.steps || []).find((x) => x.key === k) || {};
    check(fn.ok === true && fn.articles >= 2, "W-50 漏斗覆盖本周新建的稿", fn);
    check(step("draft").n >= 2, "W-51 成稿数是「有草稿」而不是「当前阶段= draft」", step("draft"));
    check(step("review").n >= 1, "W-52 审稿过要绑定当前草稿 sha1", step("review"));
    check(step("publish").n >= 1, "W-53 有阅读数据就算发布（阶段停在 track 也不漏）", step("publish"));
    const readsAll = fn.reads.n >= 1 && fn.reads.median > 0 && fn.reads.max >= fn.reads.median;
    check(readsAll, "W-54 阅读中位数只算有数据的稿", fn.reads);
    check(step("draft").rate === 100 || step("draft").rate === null, "W-55 转化率相对上一段算", fn.steps);
    check(fn.topics_pool >= 1, "W-56 选题池单独报数（没进稿的题不混进漏斗）", fn.topics_pool);
    const empty = pipe.funnel({ days: 0 });
    check(empty.window.days === 1, "W-57 days 会被夹到 1..90，不返回空窗口", empty.window);
  }

  /* ---- 9c. 人工放行：理由必填、绑定当前草稿、blocker 留痕 -------------- */
  {
    const badArt = pipe.newArticle({ title: "一篇故意不过审的稿", kind: "实测" });
    pipe.saveDraft(badArt.id, "太短了，没有表格，也没有 A/B。");
    const auto = pipe.reviewArticle(badArt.id);
    check(auto.ok === false && auto.blockers.length > 0, "W-58 这份稿机器审稿不过（前置条件成立）", auto.blockers);

    let jump = null;
    try { pipe.advance(badArt.id, "publish", ""); } catch (e) { jump = String(e.message); }
    check(/不能跳过阶段/.test(String(jump)), "W-59 阶段不能跳（review 不能直接到 publish）", jump);
    pipe.advance(badArt.id, "design", "排版");
    let blockedLive = null;
    try { pipe.advance(badArt.id, "publish", ""); } catch (e) { blockedLive = String(e.message); }
    check(/审稿没通过/.test(String(blockedLive)), "W-59b 没过审不能进发布阶段", blockedLive);

    const shortReason = pipe.overrideReview(badArt.id, { reason: "可以" });
    check(shortReason.ok === false && shortReason.code === "reason_required", "W-60 放行必须写清理由（<10 字拒）", shortReason);

    const stale = pipe.overrideReview(badArt.id, { reason: "这条理由足够长，说清了为什么可以发。", draft_sha1: "deadbeef" });
    check(stale.ok === false && stale.code === "stale_draft", "W-61 放行绑定当前草稿 sha1（旧版本拒）", stale);

    const ov = pipe.overrideReview(badArt.id, {
      reason: "这版是内部测试稿，读者是我们自己人，允许不满足对外发布门槛。",
      by: "gate",
    });
    check(ov.ok === true && ov.review.overridden === true && ov.review.auto_ok === false, "W-62 人工放行成功且标明 auto_ok=false", ov.review);
    check(ov.review.blockers.length > 0 && ov.review.reason.length >= 10, "W-63 放行后 blocker 与理由都留在记录里", ov.review);
    check(ov.review.draft_sha1 === require("crypto").createHash("sha1").update("太短了，没有表格，也没有 A/B。").digest("hex"), "W-64 记录的 sha1 就是当前草稿", ov.review.draft_sha1);
    const histNow = (pipe.loadArticle(badArt.id).history || []);
    check(histNow.some((h) => /人工放行/.test(h.note || "")), "W-64b 放行写进阶段历史（同阶段也要留痕）", histNow.slice(-2));

    const pub = pipe.advance(badArt.id, "publish", "人工放行后进发布");
    check(pub.stage === "publish", "W-65 放行后能进发布阶段", pub.stage);

    /* 再改一个字，放行结论必须和机器审稿一样失效。 */
    pipe.saveDraft(badArt.id, "太短了，没有表格，也没有 A/B。改。");
    let again = null;
    try { pipe.advance(badArt.id, "publish", ""); } catch (e) { again = String(e.message); }
    check(/审稿没通过/.test(String(again)), "W-66 放行后再改稿，旧结论同样作废", again);
    const hist = fs.existsSync(path.join(pipe.paths.articlesDir, badArt.id, "review-history"))
      ? fs.readdirSync(path.join(pipe.paths.articlesDir, badArt.id, "review-history")) : [];
    check(hist.length >= 1, "W-67 被作废的放行记录进了 review-history（不是被删掉）", hist.length);
  }

  /* ---- 9d. 干跑封面：本地链路能走完，但不伪造 media_id ---------------- */
  {
    const dryRoot = tmpRoot("dryrun");
    const pipeDry = createWechatPipeline({ dataRoot: dryRoot, mp: mpNone });
    const da = pipeDry.newArticle({ title: "干跑封面样本", kind: "实测" });
    pipeDry.saveDraft(da.id, GOOD_BODY);
    pipeDry.reviewArticle(da.id);
    pipeDry.renderHtml(da.id);
    const pub = await pipeDry.publishDraft(da.id);
    check(pub.ok === false && pub.code === "no_credentials" && pub.dry_run === true, "W-68 干跑没封面也走到「没凭证」，而不是卡 no_thumb", pub);
    check(!pub.media_id, "W-69 干跑不返回假 media_id", pub.media_id);
  }

  /* ---- 9e. 选题池：能排序、能立稿、同一条不立两次 ---------------------- */
  {
    const tRoot = tmpRoot("topics");
    const pipeT = createWechatPipeline({ dataRoot: tRoot, mp: mpNone });
    const t1 = pipeT.addTopic({ title: "接手周报两周，我每周省下 90 分钟", kind: "实测", evidence: true });
    const t2 = pipeT.addTopic({ title: "为什么我不再追热点", kind: "判断复盘", evidence: false });
    check(t1.score >= 5 && t2.score < t1.score, "W-70 有证据的实测排在没证据的复盘前面", [t1.score, t2.score]);
    const ranked = pipeT.rankTopics();
    check(ranked[0].id === t1.id && ranked[0].ranked.ready === true, "W-71 排序按分数，ready 看证据+类型", ranked[0].ranked);

    const art = pipeT.promoteTopic(t1.id);
    check(art.ok === true && art.article_id, "W-72 选题能立成一篇稿", art);
    const state = pipeT.loadArticle(art.article_id);
    check(state.stage === "topic" && state.topic_id === t1.id, "W-73 立稿保留 topic_id，阶段从选题开始", state);
    const again = pipeT.promoteTopic(t1.id);
    check(again.ok === true && again.duplicate === true && again.article_id === art.article_id, "W-74 同一条选题只立一次稿", again);

    let missing = null;
    try { pipeT.promoteTopic("t-nope"); } catch (e) { missing = String(e.message); }
    check(/没有这个选题/.test(String(missing)), "W-75 立不存在的选题明确报错", missing);

    const t3 = pipeT.addTopic({ title: "给本地 Agent 接工具的门禁复盘", kind: "实测", evidence: "git:test" });
    const a3 = pipeT.newArticle({ title: t3.title, kind: t3.kind, topicId: t3.id, form: "essay" });
    const t3r = pipeT.rankTopics().find((x) => x.id === t3.id);
    check(a3.topic_id === t3.id && t3r && t3r.article_id === a3.id, "W-76 newArticle 带 topicId 时回写选题 article_id（避免 orphan）", { topic: t3r && t3r.article_id, art: a3.topic_id });
  }

  /* ---- 9f. 人话状态板：有 media_id 才算「等你发表」 -------------------- */
  {
    const bRoot = tmpRoot("board");
    const pipeB = createWechatPipeline({ dataRoot: bRoot, mp: mpNone });
    const a1 = pipeB.newArticle({ title: "人话板样本甲", kind: "实测" });
    pipeB.saveDraft(a1.id, GOOD_BODY);
    pipeB.reviewArticle(a1.id);
    pipeB.renderHtml(a1.id);
    const before = pipeB.statusBoard();
    check(before.ok === true && /机器还在推进|没有稿件|本机/.test(before.headline + before.text), "W-76 没进草稿箱时不催人发表", before.headline);
    check((before.need_you || []).length === 0, "W-77 无 media_id 时 need_you 为空", before.need_you);
    const dir = path.join(bRoot, "wechat-mp", "articles", a1.id);
    /* 第 82 轮把门面闸接进 statusBoard 之后，这份 fixture 就再也过不了闸：
       正文 0 张图、meta 里没有封面 → 判「箱里那版缺件」→ need_you 空。
       闸是对的（人点开确实是纯文字），错的是 fixture：补一张正文图和一个封面。 */
    const htmlPath = path.join(dir, "article.html");
    fs.writeFileSync(htmlPath, '<p><img src="cards/cover-01.png" alt="首图"></p>' + fs.readFileSync(htmlPath, "utf8"));
    const metaPath = path.join(dir, "meta.json");
    const meta0 = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    meta0.thumb_media_id = "THUMB_FAKE_FOR_BOARD";
    meta0.digest = "这篇讲一条链路怎么把稿子推到待发，人只做两次判断";
    fs.writeFileSync(metaPath, JSON.stringify(meta0, null, 2));
    fs.writeFileSync(path.join(dir, "publish.json"), JSON.stringify({ mode: "draft", media_id: "MEDIA_FAKE_FOR_BOARD", at: new Date().toISOString() }));
    pipeB.stampStage(a1.id, "publish", "测试进草稿箱");
    const after = pipeB.statusBoard();
    check((after.need_you || []).length === 1 && after.need_you[0].title.includes("人话板样本甲"), "W-78 有 media_id 后进入 need_you", after.need_you);
    check(/草稿箱/.test(after.you_do || "") && !/media_id/i.test(after.text || ""), "W-79 人话步骤指向草稿箱且不甩 media_id", after.you_do);
    const afterBlob = JSON.stringify({ need_you: after.need_you, reality_check: after.reality_check });
    check(
      !/"media_id"\s*:/.test(afterBlob) && !/MEDIA_FAKE_FOR_BOARD/.test(afterBlob),
      "W-79f statusBoard 条目不携带 raw media_id 字段",
      after.need_you && after.need_you[0],
    );

    /* 待发口径诚实：本地标 deleted_from_draft_box 后不再催人发表。 */
    fs.writeFileSync(
      path.join(dir, "publish.json"),
      JSON.stringify({
        mode: "draft",
        media_id: "MEDIA_FAKE_FOR_BOARD",
        at: new Date().toISOString(),
        deleted_from_draft_box: true,
        deleted_at: new Date().toISOString(),
      }),
    );
    const gone = pipeB.statusBoard();
    check(
      (gone.need_you || []).length === 0,
      "W-79b 标 deleted_from_draft_box 后不进 need_you",
      gone.need_you,
    );
    const goneRow = (gone.articles || []).find((r) => r && r.id === a1.id);
    check(
      goneRow && goneRow.who === "done" && /移除|删除/.test(String(goneRow.status || "")),
      "W-79c 撤箱稿 who=done，文案标明已移除",
      goneRow,
    );
  }

  /* ---- 9g. 纯函数：草稿箱谓词与 board 同口径 ---- */
  {
    const { isInDraftBoxForHuman, isRemovedFromDraftBox } = require("../hosts/shared/wechat_draft_box");
    check(
      isInDraftBoxForHuman({ media_id: "M1" }) === true &&
        isInDraftBoxForHuman({ media_id: "M1", deleted_from_draft_box: true }) === false &&
        isInDraftBoxForHuman({}) === false,
      "W-79d isInDraftBoxForHuman 认 media_id 且排除 deleted",
    );
    check(
      isRemovedFromDraftBox({ deleted_from_draft_box: true }) === true &&
        isRemovedFromDraftBox({ media_id: "M1" }) === false,
      "W-79e isRemovedFromDraftBox",
    );
  }

  /* ---- 9b. 体裁：图卡体（card）不该被长文的硬指标拦下 ---------------- */
  {
    const cardBody = [
      "草稿箱里躺着 9 篇等发表的稿子，5 篇一张图都没有。",
      "",
      "不是没人写，是流程里少了「出图」这一关：正文写完就进了草稿箱。",
      "",
      "图里那条链路断在第 5 步，看一眼就明白。",
      "",
      "你的草稿箱里，最近一篇有图吗？",
    ].join("\n");
    const card = reviewContent({
      title: "9 篇待发稿，5 篇一张图都没有",
      body: cardBody,
      meta: { form: "card", cards: ["a.png"], digest: "草稿箱里 9 篇待发，5 篇没图。" },
    });
    check(card.ok === true, "W-47 图卡体 120 字 + 一张图能过审", JSON.stringify(card.blockers));
    check(card.stats.form === "card", "W-48 stats 记着体裁", card.stats.form);
    check(!card.blockers.some((b) => b.code === "body_too_short"), "W-49 图卡体不套 600 字门槛");

    const fat = reviewContent({
      title: "9 篇待发稿，5 篇一张图都没有",
      body: cardBody + "\n" + "这段是多余的复述。".repeat(80),
      meta: { form: "card", cards: ["a.png"], digest: "x" },
    });
    check(fat.warns.some((w) => w.code === "card_body_overweight"), "W-50 图卡体正文超 420 字要提示在抢图的活");

    const noCards = reviewContent({
      title: "9 篇待发稿，5 篇一张图都没有",
      body: cardBody,
      meta: { form: "card", digest: "x" },
    });
    check(noCards.warns.some((w) => w.code === "no_cards_yet"), "W-51 图卡体没图时先提醒（硬闸在 publish）");
    check(!noCards.blockers.some((b) => b.code === "no_cards_in_article"), "W-52 审稿阶段不因缺图直接拦死");

    const essay = reviewContent({
      title: "9 篇待发稿，5 篇一张图都没有",
      body: cardBody,
      meta: { form: "essay", digest: "x" },
    });
    check(essay.blockers.some((b) => b.code === "body_too_short"), "W-53 长文体 600 字门槛还在（没被放宽）");
  }

  /* ---- 10. 摘要（列表页第一句）不能是小标题或断句残片 ------------------ */
  {
    const root = tmpRoot("digest");
    const pipe = createWechatPipeline({ dataRoot: root, mp: { ok: true } });
    const id = pipe.newArticle({ title: "摘要验收" }).id;
    pipe.saveDraft(id, [
      "# 摘要验收",
      "",
      "## 先说结论",
      "",
      "草稿箱里堆着 9 篇等发表的稿子，其中 5 篇一张图都没有。这是流程少了看图这一关。",
      "",
      "| 阶段 | 数 |",
      "| --- | --- |",
      "| 待发 | 9 |",
    ].join("\n"));
    pipe.renderHtml(id);
    const dig = JSON.parse(fs.readFileSync(path.join(root, "wechat-mp", "articles", id, "meta.json"), "utf8")).digest;
    check(!/^\s/.test(dig), "W-35 摘要不带前导空格", JSON.stringify(dig));
    check(!/先说结论/.test(dig), "W-36 摘要不拿小标题当正文", JSON.stringify(dig));
    check(/。$/.test(dig), "W-37 摘要在句末收口，不在半句处切", JSON.stringify(dig));
    check(dig.length <= 60, "W-38 摘要 ≤60 字", String(dig.length));

    const id2 = pipe.newArticle({ title: "长句验收" }).id;
    pipe.saveDraft(id2, "这是一段特别长的开头没有任何标点一直往下写所以只能硬切并且必须留省略号给读者一个交代说明后面还有内容但是列表页放不下这么多字" + "继续写".repeat(20));
    pipe.renderHtml(id2);
    const dig2 = JSON.parse(fs.readFileSync(path.join(root, "wechat-mp", "articles", id2, "meta.json"), "utf8")).digest;
    check(/…$/.test(dig2) && dig2.length <= 60, "W-39 硬切时留省略号且不超长", JSON.stringify(dig2));
  }

  /* ---- 11. 数据不出 dataRoot ------------------------------------------ */
  const stray = fs.readdirSync(dirPipe).filter((n) => n !== "wechat-mp");
  check(stray.length === 0, "W-34 所有状态都落在 <dataRoot>/wechat-mp 之下", stray);

  await stub.close();
  await stubIp.close();
  await stub2.close();

  console.log("");
  console.log(`prove_wechat_pipeline: PASS=${pass} FAIL=${fail}`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error("gate crashed:", e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
