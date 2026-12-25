"use strict";

/* 出图前的 spec 闸 —— 门禁。
 *
 * 被守的那件事：`renderCardsFromSpec` 以前只认「有 id、cards 非空」，
 * 于是 `{kind:"arch", title:"空壳测一下"}` 也能 exit 0：渲出一张 1080×1760、
 * 内容只占顶部、底部大半是空蓝块、「用户目标」占位框的图，`ok:true`，
 * 还写进 `meta.cards` —— 后面复查会把它算成「有图」。这类「看起来成了」的
 * 产物比失败贵：它一路穿到草稿箱，人点开才发现不对。
 *
 * 门禁分两层守：判据层（`wx_card_spec` 说什么算缺）与执行层
 * （`renderCardsFromSpec` 真的不渲、不写 meta）。只测判据不够——判据对了但
 * 渲染器照样画，等于没修。
 *
 * 基线不靠「我觉得应该多长」：三张人看过、已进草稿箱的真卡 spec 躺在
 * `harness/evals/wechat/card-specs/`，它们必须仍然 0 error。闸比现实严，
 * 只会逼人 `--force` 绕过去。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const { validateSpec, validateCard, skeleton, coverage, pairs, HOLE } = require(path.join(ROOT, "scripts/wx_card_spec.js"));
const { renderCardsFromSpec, findChrome } = require(path.join(ROOT, "scripts/wx_cards.js"));

const results = [];
function ok(name, cond, detail) {
  results.push({ name, ok: Boolean(cond), detail: detail == null ? "" : String(detail) });
}
function eq(name, got, want) {
  ok(name, got === want, "got=" + JSON.stringify(got) + " want=" + JSON.stringify(want));
}

const SPECS = path.join(ROOT, "harness/evals/wechat/card-specs");
const FIXTURES = ["arch-agent-loop.json", "arch-thin-shell.json", "arch-zero-topics.json", "arch-rollback.json"];

function loadFixture(f) {
  return JSON.parse(fs.readFileSync(path.join(SPECS, f), "utf8"));
}

function tmpArticle(id) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wx-spec-gate-"));
  const dir = path.join(root, "wechat-mp", "articles", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id, title: "gate" }) + "\n");
  return { root, dir };
}

const codes = (r) => (r.errors || []).map((e) => e.code + "@" + e.field);

/* ---------- V1 判据层：空壳 ---- */
{
  const r = validateCard({ kind: "arch", title: "空壳测一下" });
  ok("V1 空壳 arch 判不过", r.ok === false);
  ok("V1b 点名缺主流程且说清后果", (r.errors || []).some((e) => e.field === "lines" && /空色块/.test(e.message)),
    JSON.stringify(codes(r)));
  ok("V1c 目标/出口/总结都点出来", ["goal", "outputs", "summary"].every((f) => (r.errors || []).some((e) => e.field === f)));
}

/* ---------- V2 骨架：结构齐全、内容留洞，所以自然判不过 ---- */
{
  const sk = skeleton({ title: "9 篇待发稿，5 篇一张图都没有", topic_id: "t1" });
  const r = validateSpec({ id: "a", cards: [sk] });
  const inc = (r.errors || []).find((e) => e.code === "spec_incomplete");
  ok("V2 骨架判不过", r.ok === false);
  ok("V2b 收成一条「还差这几位」", Boolean(inc) && /goal/.test(inc.message) && /summary/.test(inc.message), inc && inc.message);
  ok("V2c 骨架的洞都标了 HOLE", JSON.stringify(sk).includes(HOLE));
  ok("V2d 骨架不会漏掉占位词", (r.errors || []).every((e) => e.code !== "placeholder"));
}

/* ---------- V3 真卡基线：人看过的三张必须仍然过 ---- */
{
  for (const f of FIXTURES) {
    const r = validateSpec(loadFixture(f));
    eq("V3 " + f + " 0 error", r.errors.length, 0);
  }
  /* 前 3 张的循环都是 1 个 chip；这张是第 1 张真渲出来的双 chip 循环，
     补上「循环讲得清」的那条路（单 chip 只报 warn，双 chip 才算讲清）。 */
  const twoChip = validateSpec(loadFixture("arch-rollback.json"));
  ok("V3d 双 chip 循环的真卡也 0 error", twoChip.errors.length === 0 && (loadFixture("arch-rollback.json").cards[0].loop || []).length === 2,
    JSON.stringify(twoChip.errors));
  const thin = validateSpec(loadFixture("arch-thin-shell.json"));
  ok("V3b 28 字 chip 说明只报 near_limit 不拦", (thin.warnings || []).some((w) => w.code === "near_limit") && thin.errors.length === 0);
}

/* ---------- V4 强调词必须在标题里 ---- */
{
  const s = JSON.parse(JSON.stringify(loadFixture("arch-agent-loop.json")));
  s.cards[0].accent = "这个词标题里没有";
  const r = validateSpec(s);
  ok("V4 强调词不在标题被判错", (r.errors || []).some((e) => e.code === "accent_not_in_title"), JSON.stringify(codes(r)));
}

/* ---------- V5 步数：太少是空壳，太多是静默截断 ---- */
{
  const few = JSON.parse(JSON.stringify(loadFixture("arch-agent-loop.json")));
  few.cards[0].lines = ["找题|a", "定题|b", "成稿|c"];
  const r1 = validateSpec(few);
  ok("V5 3 步判太少", (r1.errors || []).some((e) => e.code === "too_few"));

  const many = JSON.parse(JSON.stringify(loadFixture("arch-agent-loop.json")));
  many.cards[0].lines = ["1|a", "2|b", "3|c", "4|d", "5|e", "6|f", "7|g", "8|h", "9|i"];
  const r2 = validateSpec(many);
  ok("V5b 9 步判静默截断", (r2.errors || []).some((e) => e.code === "too_many" && e.field === "lines"), JSON.stringify(codes(r2)));
}

/* ---------- V6 loop_at 掉出主流程 ---- */
{
  const s = JSON.parse(JSON.stringify(loadFixture("arch-agent-loop.json")));
  const n = pairs(s.cards[0].lines, 99).length;
  s.cards[0].loop_at = n;
  const r = validateSpec(s);
  ok("V6 loop_at 落在最后一步后判错", (r.errors || []).some((e) => e.code === "loop_at_out_of_range"), "lines=" + n + " " + JSON.stringify(codes(r)));
}

/* ---------- V7 执行层：空壳不渲、不写 meta、不留 png ---- */
{
  const id = "gate-hollow";
  const { root, dir } = tmpArticle(id);
  const before = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  const r = renderCardsFromSpec({ id, cards: [{ kind: "arch", title: "空壳测一下", name: "hollow" }] }, { dataRoot: root });
  eq("V7 空壳渲染返回 false", r.ok, false);
  eq("V7b 错误码 spec_invalid", r.code, "spec_invalid");
  const after = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  eq("V7c meta.cards 未被写入", JSON.stringify(after.cards || null), JSON.stringify(before.cards || null));
  const cardsDir = path.join(dir, "cards");
  eq("V7d 没留下 png", fs.existsSync(cardsDir) ? fs.readdirSync(cardsDir).length : 0, 0);
  ok("V7e 报错说清缺哪几项", /缺/.test(r.message || ""), r.message);
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- V8 执行层：真卡照常渲出来（没浏览器就明说 SKIP，不冒充） ---- */
{
  const chrome = findChrome();
  if (!chrome) {
    results.push({ name: "V8 真卡渲染", ok: true, skipped: true, detail: "SKIP：本机没有 Chrome/Chromium，执行层用 V7 覆盖，渲染未验" });
  } else {
    const id = "gate-real";
    const { root, dir } = tmpArticle(id);
    const spec = JSON.parse(JSON.stringify(loadFixture("arch-agent-loop.json")));
    spec.id = id;
    spec.cards[0].name = "real";
    const r = renderCardsFromSpec(spec, { dataRoot: root });
    eq("V8 真卡渲染成功", r.ok, true);
    eq("V8b 尺寸 1080×1760", r.cards && r.cards[0] && r.cards[0].width + "x" + r.cards[0].height, "1080x1760");
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
    eq("V8c meta.cards 追加 1 条", (meta.cards || []).length, 1);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/* ---------- V9 图上的字要在正文里找得到 ----
 * 正向用「正文里真有的词」构造，不拿现成卡当正例：现成那张 CTA 卡本身就有 3 处
 * 措辞和正文不一致（见 INFO），拿它当正例等于用缺陷证明闸是好的。 */
{
  /* V9 不再读 data/ 里的真实稿件（data 会被重置，门禁不能挂在 dev 数据上）：
     用内联夹具正文承担正向用例——图上的词都在正文原话里找得到。 */
  const draft = [
    "这条链路跑下来，靠的不是模型多聪明。",
    "流程分六步：找题，从本机报告里捞候选；定题，打分排序；成稿，按体裁写；审稿，按硬规则过一遍；排版，转成内联样式；贴图，出图。",
    "审稿不过，退回成稿重写；图字不符，退回正文改字。",
    "审稿点头，看一眼再定；群发点头，发不发由人决定。",
  ].join("\n");
  const fromText = {
    goal: "这条链路|靠的不是模型多聪明",
    lines: ["找题|从本机报告里捞候选", "定题|打分排序", "成稿|按体裁写", "审稿|按硬规则过一遍", "排版|转成内联样式", "贴图|出图"],
    loop: ["审稿不过|退回成稿重写", "图字不符|退回正文改字"],
    outputs: ["审稿点头|看一眼", "群发点头|发不发由人决定"],
  };
  const good = coverage(fromText, draft);
  ok("V9 正文里真有的词不误报", good.ok === true, good.message);

  const bad = coverage(fromText, "这篇正文只讲一件完全不搭的事：我换了键盘。");
  ok("V9b 正文没有的词被抓出来", bad.ok === false && bad.misses.length > 0, bad.message);
  ok("V9c 报错指向改正文", /退回改正文/.test(bad.message));

  const real = coverage(loadFixture("arch-agent-loop.json").cards[0], draft);
  results.push({ name: "V9d 现成 CTA 卡的图字覆盖（只报不判）", ok: true, skipped: true, detail: "INFO：" + real.message });
}

/* ---------- V10 plan 自带骨架（真跑 CLI） ---- */
{
  const { execFileSync } = require("child_process");
  let out = "";
  try {
    out = execFileSync(process.execPath, [path.join(ROOT, "scripts/wx.js"), "plan", "--spec", "--json", "--n", "3"], { cwd: ROOT, encoding: "utf8" });
  } catch (err) {
    out = String((err && err.stdout) || "");
  }
  let r = null;
  try { r = JSON.parse(out); } catch (_) { r = null; }
  const plan = (r && r.plan) || [];
  ok("V10 plan --spec 有产出", plan.length > 0, "plan=" + plan.length);
  ok("V10b 每条都带 card_spec", plan.length > 0 && plan.every((p) => p.card_spec && p.card_spec.kind === "arch"));
  ok("V10c 骨架标了洞且过不了闸", plan.length > 0 && plan.every((p) => (p.card_spec.holes || []).length >= 4 && validateSpec({ id: "x", cards: [p.card_spec] }).ok === false));
}

/* ---------- V11 后门必须显式：--force 才渲 ---- */
{
  const id = "gate-force";
  const { root } = tmpArticle(id);
  const r = renderCardsFromSpec({ id, cards: [{ kind: "arch", title: "空壳测一下", name: "forced" }] }, { dataRoot: root, force: true });
  ok("V11 force 才放行且留痕", r.ok === true && r.forced === true, JSON.stringify({ ok: r.ok, forced: r.forced }));
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- 汇总 ---- */
const hard = results.filter((r) => !r.skipped);
const pass = hard.filter((r) => r.ok).length;
const fail = hard.length - pass;
for (const r of results) {
  if (!r.ok) process.stdout.write("FAIL " + r.name + " :: " + r.detail + "\n");
  else if (r.skipped) process.stdout.write("SKIP " + r.name + " :: " + r.detail + "\n");
}
process.stdout.write("prove_wx_card_spec: " + pass + "/" + hard.length + " 通过" + (fail ? "，" + fail + " 失败" : "") + "\n");
process.exit(fail ? 1 : 0);
