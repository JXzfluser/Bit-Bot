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
const { judgeNewsItem, auditAccount, formatReport, MIN_CHARS } = require(path.join(REPO, "scripts/publish_readiness.js"));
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
  const acc = await auditAccount({ mp: fakeMp });
  ok("P8 逐篇拉真字段并分层计数", acc.ok && acc.total === 2 && acc.ready === 1 && acc.with_image === 1 && acc.needs_fix === 1, JSON.stringify({ t: acc.total, r: acc.ready, i: acc.with_image }));
  ok("P8b 数自洽（有图 + 有封面都不超过总数，ready ≤ 有图）", acc.with_image <= acc.total && acc.ready <= acc.with_image && acc.ready + acc.needs_fix + acc.unknown === acc.total);
  ok("P8c 报告里两篇都在、裸稿被点名", /好稿/.test(formatReport(acc)) && /裸稿/.test(formatReport(acc)) && /一张图都没有/.test(formatReport(acc)));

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
