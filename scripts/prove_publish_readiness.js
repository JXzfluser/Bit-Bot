#!/usr/bin/env node
"use strict";

/**
 * 门禁：账号侧「能不能发」的判定 + 首图接进正文，都不许说谎。
 *
 * 全部用 fixture 打，不连微信。要点：
 *   1. 判 ready 只看读者真能看到的东西（正文有图、封面在、摘要成句、字数够）
 *   2. 没凭证时如实报 no_credentials，绝不退化成「ready」
 *   3. 首图接入幂等：已经有图就不动；没有卡就明说「先出图」
 *   4. 报告里的数自洽（with_image / with_thumb / ready 相加不超过总数）
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { judgeNewsItem, auditAccount, formatReport, digestIssue, titleIssue, proposeDigest, planFixes, precheckLocalDigest, MIN_CHARS } = require(path.join(REPO, "scripts/publish_readiness.js"));
const { planFit, fitOne } = require(path.join(REPO, "scripts/fit_first_card.js"));

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass += 1; process.stdout.write("  ✓ " + name + "\n"); }
  else { fail += 1; process.stdout.write("  ✗ " + name + (detail ? "  → " + detail : "") + "\n"); }
}

function body(n) {
  return "<p style=\"x\">" + "字".repeat(n) + "</p>";
}

process.stdout.write("prove_publish_readiness\n");

/* ---- P1–P4 判定：只看后台真字段 ---- */
const withImg = judgeNewsItem({ title: "a", content: '<p><img src="https://x/1.png"></p>' + body(400), digest: "一句话说完这件事的结果，读者一眼能懂。", thumb_media_id: "t1" });
ok("P1 有图 + 有封面 + 摘要成句 → ready", withImg.verdict === "ready", JSON.stringify(withImg.issues));
ok("P1b 数得清正文几张图", withImg.body_imgs === 1, String(withImg.body_imgs));

const noImg = judgeNewsItem({ title: "b", content: body(400), digest: "一句话说完这件事的结果，读者一眼能懂。", thumb_media_id: "t1" });
ok("P2 正文没图 → needs_fix 且点名「一张图都没有」", noImg.verdict === "needs_fix" && /一张图都没有/.test(noImg.issues.join("|")));

const noThumb = judgeNewsItem({ title: "c", content: '<img src="https://x/1.png">' + body(400), digest: "一句话说完这件事的结果，读者一眼能懂。", thumb_media_id: "" });
ok("P3 没封面 → needs_fix 且点名 no_thumb", noThumb.verdict === "needs_fix" && /没有封面/.test(noThumb.issues.join("|")));

const shortDigest = judgeNewsItem({ title: "d", content: '<img src="https://x/1.png">' + body(400), digest: "太短", thumb_media_id: "t1" });
ok("P4 摘要太短 → needs_fix", shortDigest.verdict === "needs_fix" && /摘要太短/.test(shortDigest.issues.join("|")));

const cutDigest = judgeNewsItem({ title: "e", content: '<img src="https://x/1.png">' + body(400), digest: "这句话说到一半就被切了没有任何句末标点所以读者在列表页看到的永远只是一句半截子的话", thumb_media_id: "t1" });
ok("P4b 摘要截断在半句 → needs_fix", /截断/.test(cutDigest.issues.join("|")), cutDigest.issues.join("|"));

const short = judgeNewsItem({ title: "f", content: '<img src="https://x/1.png">' + body(50), digest: "一句话说完这件事的结果，读者一眼能懂。", thumb_media_id: "t1" });
ok("P5 正文比 " + MIN_CHARS + " 字还短 → needs_fix", short.verdict === "needs_fix" && /正文太短/.test(short.issues.join("|")));

/* 这个号是「一张图 + 极短引导」，120 字的稿子必须放行，别拿假警报烦人。 */
const brief = judgeNewsItem({ title: "g", content: '<img src="https://x/1.png">' + body(130), digest: "一句话说完这件事的结果，读者一眼能懂。", thumb_media_id: "t1" });
ok("P6 极短引导（130 字）放行", brief.verdict === "ready", JSON.stringify(brief.issues));

/* ---- P7–P8 没凭证不许装成 ready ---- */
(async () => {
  const dryMp = {
    draftList: async () => ({ ok: false, code: "no_credentials", dry_run: true }),
  };
  const dry = await auditAccount({ mp: dryMp });
  ok("P7 没凭证 → ok:false / no_credentials", dry.ok === false && dry.code === "no_credentials", JSON.stringify(dry));
  ok("P7b 没凭证时报告不编数字", !/现在能发/.test(formatReport(dry)));

  const fakeMp = {
    draftList: async () => ({ ok: true, items: [{ media_id: "m1" }, { media_id: "m2" }] }),
    draftGet: async (id) => (id === "m1"
      ? { ok: true, item: [{ title: "好稿", content: '<img src="https://x/1.png">' + body(300), digest: "一句话说完这件事的结果，读者一眼能懂。", thumb_media_id: "t1" }] }
      : { ok: true, item: [{ title: "裸稿", content: body(300), digest: "一句话说完这件事的结果，读者一眼能懂。", thumb_media_id: "t1" }] }),
  };
  /* 门禁里不给真 data/：本机源按 media_id 对，没给索引就全成幽灵稿了。 */
  const acc = await auditAccount({ mp: fakeMp, localIndex: { m1: "art-1", m2: "art-2" } });
  ok("P8 逐篇拉真字段并分层计数", acc.ok && acc.total === 2 && acc.ready === 1 && acc.with_image === 1 && acc.needs_fix === 1, JSON.stringify({ t: acc.total, r: acc.ready, i: acc.with_image }));
  ok("P8b 数自洽（有图 + 有封面都不超过总数，ready ≤ 有图）", acc.with_image <= acc.total && acc.ready <= acc.with_image && acc.ready + acc.needs_fix + acc.unknown === acc.total);
  ok("P8c 报告里两篇都在、裸稿被点名", /好稿/.test(formatReport(acc)) && /裸稿/.test(formatReport(acc)) && /一张图都没有/.test(formatReport(acc)));

  /* ---- P13–P18 门面那一行：摘要/标题也是读者看到的东西，不许蒙混 ---- */
  const good = { title: "我把 3 端接到一套运行时之后", digest: "三端共用一套运行时，UI 只留展示态，改一处不用同步三处。", content: '<img src="https://x/1.png">' + body(400), thumb_media_id: "t1" };
  ok("P13 摘要成句 + 标题完整 → ready（不误报）", judgeNewsItem(good).verdict === "ready", JSON.stringify(judgeNewsItem(good).issues));

  const srcDigest = Object.assign({}, good, { digest: "数据来源：docs/runtime-server-deploy.md（方法面 124）。" });
  ok("P13b 摘要在念文件名 → needs_fix", /念文件名|数据来源/.test(judgeNewsItem(srcDigest).issues.join("|")), judgeNewsItem(srcDigest).issues.join("|"));

  const cutParen = Object.assign({}, good, { digest: "本机 3 周记录（2026-11-16 至 2026-12-0。" });
  ok("P13c 摘要括号没闭合 → needs_fix", /括号没闭合/.test(judgeNewsItem(cutParen).issues.join("|")), judgeNewsItem(cutParen).issues.join("|"));

  const sameAsTitle = Object.assign({}, good, { title: "我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型", digest: "我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型。" });
  ok("P13d 摘要只是标题重一遍 → needs_fix", /标题重了一遍/.test(judgeNewsItem(sameAsTitle).issues.join("|")), judgeNewsItem(sameAsTitle).issues.join("|"));

  const padDigest = Object.assign({}, good, { digest: "  三端共用一套运行时，UI 只留展示态，改一处不用同步三处。" });
  ok("P13e 摘要前后带空格 → needs_fix（列表页会顶格）", /多余空白/.test(judgeNewsItem(padDigest).issues.join("|")), judgeNewsItem(padDigest).issues.join("|"));

  /* 后台真标题：「Flash 升了、搜索开了：给做 Agent 的人一」——自动化砍到上限留下的伤口。 */
  const cutTitle = Object.assign({}, good, { title: "Flash 升了、搜索开了：给做 Agent 的人一" });
  ok("P14 标题末字是「一」→ needs_fix 且说「像被砍断」", /砍断/.test(judgeNewsItem(cutTitle).issues.join("|")), judgeNewsItem(cutTitle).issues.join("|"));
  ok("P14b 短标题（<18 字）以虚词结尾不误报", titleIssue("先说完这件事") === "", titleIssue("先说完这件事"));

  /* ---- P15 摘要提议只从正文挑，不编 ---- */
  const bodyText = "数据来源：docs/x.md（方。\n\n先说结论：三端共用一套运行时之后，UI 这一层几乎不再存业务状态。\n\n这不是审美。\n";
  const prop = proposeDigest(bodyText, { title: "三端一套运行时" });
  ok("P15 提案跳过「数据来源」行、去掉「先说结论：」", prop.digest === "三端共用一套运行时之后，UI 这一层几乎不再存业务状态。", JSON.stringify(prop));
  ok("P15b 提案自己也过得了摘要闸", digestIssue(prop.digest, {}) === "", digestIssue(prop.digest, {}));
  const longSentence = "这句话很长很长很长很长很长很长很长很长很长很长，长到超过摘要上限还在继续往后写。";
  const prop2 = proposeDigest(longSentence, {});
  ok("P15c 太长在逗号处收句，不以半句结尾", /[。]$/.test(prop2.digest) && prop2.digest.length <= 45, JSON.stringify(prop2));
  const noSentence = ["![](a.png)", "", "短。", ""].join("\n");
  ok("P15d 挑不出成句的就返回空串，不硬凑", proposeDigest(noSentence, {}).digest === "");

  /* ---- P16–P17 本机对不上源 = 幽灵稿，不算待发 ---- */
  const ghostMp = {
    draftList: async () => ({ ok: true, items: [{ media_id: "ghost" }] }),
    draftGet: async () => ({ ok: true, item: [{ title: "好标题，句子完整", content: '<img src="https://x/1.png">' + body(300), digest: "这是一句完整的人话摘要，读者一眼能懂。", thumb_media_id: "t1" }] }),
  };
  const ghost = await auditAccount({ mp: ghostMp, localIndex: {} });
  ok("P16 后台有、本机无源 → needs_fix 且点名幽灵稿", ghost.ready === 0 && ghost.orphans === 1 && /幽灵稿/.test(ghost.rows[0].issues.join("|")), JSON.stringify(ghost.rows[0]));
  ok("P16b 对得上源就不报幽灵稿", acc.orphans === 0);

  /* ---- P18 修法：有源才敢提议，没源就交给人 ---- */
  const tmpPlan = fs.mkdtempSync(path.join(os.tmpdir(), "faceplan-"));
  const art = path.join(tmpPlan, "wechat-mp", "articles", "art-1");
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, "draft.md"), "数据来源：docs/a.md（方。\n\n把查数、成稿、发群三步交给同一个 Agent，每周能省下 90 分钟。\n");
  const acc2 = {
    rows: [
      { title: "有源的一篇", media_id: "m1", local_id: "art-1", issues: ["摘要在念文件名（「数据来源：…」），读者只会看到一个路径"], digest: "数据来源：docs/a.md（方。" },
      { title: "没源的一篇", media_id: "m2", local_id: "", issues: ["本机没有这篇的源（后台幽灵稿，Bot 改不了，不算待发）"], digest: "" },
    ],
  };
  const plan = planFixes(acc2, { dataRoot: tmpPlan });
  ok("P18 有源的给出摘要修法（用正文那句）", plan.plans[0].action === "digest" && plan.plans[0].to === "把查数、成稿、发群三步交给同一个 Agent，每周能省下 90 分钟。", JSON.stringify(plan.plans[0]));
  ok("P18b 没源的判 manual，不装能改", plan.plans[1].action === "manual" && /人拍板|改不了/.test(plan.plans[1].why), JSON.stringify(plan.plans[1]));
  ok("P18c 计划只读：draft.md 没被动过", /数据来源/.test(fs.readFileSync(path.join(art, "draft.md"), "utf8")));
  fs.rmSync(tmpPlan, { recursive: true, force: true });

  /* ---- P19–P22 发布前再核一次：publish 会把本机摘要原样写回后台 ----
   * 第 51 轮真踩：补完首图 publish，后台摘要从成句退回家机器垃圾，全程没报错。 */
  const tmpPub = fs.mkdtempSync(path.join(os.tmpdir(), "prepub-"));
  function seedPub(articleId, meta, draft) {
    const d = path.join(tmpPub, "wechat-mp", "articles", articleId);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify(meta));
    fs.writeFileSync(path.join(d, "draft.md"), draft);
    return d;
  }
  seedPub("good", { title: "好标题，句子完整", digest: "把查数、成稿、发群三步交给同一个 Agent，每周能省下 90 分钟。" }, "正文\n");
  const pcOk = precheckLocalDigest("good", { dataRoot: tmpPub });
  ok("P19 本机摘要成句 → 放行", pcOk.ok === true, JSON.stringify(pcOk));

  seedPub("bad", { title: "2 次回滚后，我为什么还留着这版 Skill", digest: " 2 次回滚后，我为什么还留着这版 Skill 上周，我把同一版 Skill 又跑了一遍：20 条 brief，每条 3" },
    "上周，我把同一版 Skill 又跑了一遍：20 条 brief，每条 3 次。分数涨了，我还是把它回滚了。\n");
  const pcBad = precheckLocalDigest("bad", { dataRoot: tmpPub });
  ok("P20 本机摘要不成句 → 拦住并说清毛病", pcBad.ok === false && pcBad.code === "digest_not_speakable" && /摘要/.test(pcBad.issue), JSON.stringify(pcBad));
  ok("P20b 拦住的同时给出正文里那句", /把同一版 Skill/.test(pcBad.proposal), pcBad.proposal);
  ok("P20c 提案自己过闸（不是拿半句换半句）", digestIssue(pcBad.proposal, { title: "2 次回滚后，我为什么还留着这版 Skill" }) === "");

  ok("P21 没有 meta.json → 报 no_meta，不抛异常", precheckLocalDigest("nope", { dataRoot: tmpPub }).code === "no_meta");

  /* P22 真拦在 publish 上：子进程跑 wx.js，退出码 2，且没有走到建稿那一步。 */
  const cp = require("child_process");
  const run = cp.spawnSync(process.execPath, [path.join(REPO, "scripts/wx.js"), "publish", "--id", "bad"], {
    env: Object.assign({}, process.env, { BITBOT_DATA_ROOT: tmpPub }),
    encoding: "utf8",
  });
  ok("P22 publish 被摘要闸拦下（rc=2，不装发布成功）", run.status === 2 && /digest_not_speakable/.test(run.stdout), "rc=" + run.status + " out=" + String(run.stdout).slice(0, 120));
  ok("P22b 拦下时本机 meta 没被偷偷改过", JSON.parse(fs.readFileSync(path.join(tmpPub, "wechat-mp", "articles", "bad", "meta.json"), "utf8")).digest.startsWith(" 2 次回滚"));

  const runForce = cp.spawnSync(process.execPath, [path.join(REPO, "scripts/wx.js"), "publish", "--id", "bad", "--force-digest"], {
    env: Object.assign({}, process.env, { BITBOT_DATA_ROOT: tmpPub }),
    encoding: "utf8",
  });
  ok("P23 --force-digest 是显式逃生门（不再卡在摘要闸）", !/digest_not_speakable/.test(runForce.stdout), String(runForce.stdout).slice(0, 120));
  fs.rmSync(tmpPub, { recursive: true, force: true });

  /* ---- P9–P12 首图接进正文 ---- */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fitcard-"));
  const dir = path.join(tmp, "art");
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cards", "a.png"), "png");
  fs.writeFileSync(path.join(dir, "cards", "a.spec.json"), "{}");

  const plan1 = planFit({ draft: "正文第一段。\n", meta: { cards: [path.join(dir, "cards/a.png")] }, dir });
  ok("P9 有卡、正文没图 → insert 相对路径", plan1.action === "insert" && plan1.line === "![](cards/a.png)", JSON.stringify(plan1));

  const plan2 = planFit({ draft: "![](cards/a.png)\n\n正文\n", meta: { cards: [path.join(dir, "cards/a.png")] }, dir });
  ok("P10 正文已有图 → skip（幂等）", plan2.action === "skip");

  const plan3 = planFit({ draft: "正文\n", meta: { cards: [] }, dir });
  ok("P11 没有卡 → skip 且说先出图", plan3.action === "skip" && /先出图/.test(plan3.reason));

  const plan4 = planFit({ draft: "正文\n", meta: { cards: [path.join(dir, "cards", "gone.png")] }, dir });
  ok("P11b 卡片是悬挂记录 → skip 且点名", plan4.action === "skip" && /悬挂/.test(plan4.reason), plan4.reason);

  /* 干跑必须不写盘。 */
  const d2 = path.join(tmp, "wechat-mp", "articles", "art2");
  fs.mkdirSync(path.join(d2, "cards"), { recursive: true });
  fs.writeFileSync(path.join(d2, "cards", "b.png"), "png");
  fs.writeFileSync(path.join(d2, "meta.json"), JSON.stringify({ cards: [path.join(d2, "cards/b.png")] }));
  fs.writeFileSync(path.join(d2, "draft.md"), "原文\n");
  const before = fs.readFileSync(path.join(d2, "draft.md"), "utf8");
  const prevRoot = process.env.BITBOT_DATA_ROOT;
  process.env.BITBOT_DATA_ROOT = tmp;               /* fitOne 走 dataRoot()，门禁里指到临时目录 */
  const dryRun = fitOne("art2", { apply: false });
  process.env.BITBOT_DATA_ROOT = prevRoot === undefined ? "" : prevRoot;
  if (prevRoot === undefined) delete process.env.BITBOT_DATA_ROOT;
  ok("P12 干跑不改文件", fs.readFileSync(path.join(d2, "draft.md"), "utf8") === before && dryRun.applied === false && dryRun.action === "insert");

  fs.rmSync(tmp, { recursive: true, force: true });

  process.stdout.write("prove_publish_readiness: " + pass + " passed, " + fail + " failed\n");
  if (fail) process.exitCode = 1;
})();
