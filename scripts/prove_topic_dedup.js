#!/usr/bin/env node
/* prove_topic_dedup.js — 同题去重门禁
 *
 * 为什么要有这个门禁：草稿箱里真出现过同一件事的三版——
 *   《一个人的内容团队：6 步从找题走到待发》
 *   《一篇稿只让我做 2 次判断：六步走到待发》
 *   《6 步：稿子从找题走到待发》
 * 逐字相似度只有 0.2（0.25 / 0.19），纯字符串匹配抓不住；但读者一眼就知道是同一篇。
 * 于是「待发 8 篇」里其实只有 6 件事——数字虚高，比缺图更伤。
 *
 * 覆盖：
 *   1) 真实三版同题两两判 dup；
 *   2) 「6 步 / 六步 / 6步」数字写法折叠后等价；
 *   3) 全半角标点、空格、引号不影响判断；
 *   4) 挂同一条证据 → dup；
 *   5) 不相干的题不误杀；
 *   6) 数字签名对上但结构不同 → 只 suspect，不判 dup；
 *   7) 空标题不崩、不自比；
 *   8) 草稿箱体检把同题摆出来，但不改「能不能发」的判定（只报不改）；
 *   9) 入池撞题带 dup_of；立稿撞题抛错；allow_dup 是显式放行；
 *  10) 真实数据回归：本机稿件里确实抓得到同题，且没有大面积误杀。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const D = require(path.join(REPO, "hosts/shared/topic_dedup.js"));
const { auditDrafts } = require(path.join(REPO, "hosts/shared/wechat_draft_audit.js"));
const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));

let PASS = 0;
let FAIL = 0;
const ok = (m) => { PASS++; console.log("  ✓ " + m); };
const bad = (m, d) => { FAIL++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 220))); };
const eq = (name, got, want) => (got === want ? ok(name) : bad(name, JSON.stringify(got) + " ≠ " + JSON.stringify(want)));

const V1 = "一个人的内容团队：6 步从找题走到待发";
const V2 = "一篇稿只让我做 2 次判断：六步走到待发";
const V3 = "6 步：稿子从找题走到待发";

console.log("\n[1] 真实三版同题");
for (const [a, b] of [[V1, V2], [V1, V3], [V2, V3]]) {
  const r = D.compare({ title: a }, { title: b });
  r.level === "dup" ? ok("判 dup：" + a.slice(0, 12) + " <> " + b.slice(0, 12) + "（" + r.why + "）")
    : bad("漏判同题：" + a + " <> " + b, JSON.stringify(r));
}

console.log("\n[2] 数字写法折叠");
eq("「六步」折成「6步」", D.titleKey("六步走到待发"), D.titleKey("6步走到待发"));
eq("「六 步」空格不影响", D.titleKey("6 步：稿子走到待发"), D.titleKey("6步稿子走到待发"));
eq("同一标题两种写法判 dup", D.compare({ title: "六步走到待发" }, { title: "6 步走到待发" }).level, "dup");
eq("「一起」不被折成「1起」", D.titleKey("一起把稿子发出去"), "一起把稿子发出去");
eq("「统一」不被折成「统1」", D.titleKey("统一口径"), "统一口径");

console.log("\n[3] 标点/引号");
eq("全半角标点不影响", D.compare({ title: "《6 步》从找题走到待发！" }, { title: "6步，从找题走到待发。" }).level, "dup");

console.log("\n[4] 同一条证据");
const ev = D.compare(
  { title: "甲完全的另一个题目", evidence: "data/goals/goals.json" },
  { title: "乙也完全不搭界的话题", evidence: "./data/goals/goals.json" },
);
ev.level === "dup" ? ok("挂同一条证据判 dup（" + ev.why + "）") : bad("同证据漏判", JSON.stringify(ev));

console.log("\n[5] 不误杀");
const pairs = [
  ["我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型", "124 个方法的运行时，为什么我把 UI 做成薄壳"],
  ["2 次回滚后，我为什么还留着这版 Skill", "我毙掉 2 篇 AI 稿，改出 3 条审稿规矩"],
  ["一张图看懂我们的 Agent 怎么跑完一件事", "Agent 接手周报后，我每周省下 90 分钟"],
];
for (const [a, b] of pairs) {
  const r = D.compare({ title: a }, { title: b });
  r.level === "none" ? ok("不同题不判：" + a.slice(0, 10) + " <> " + b.slice(0, 10)) : bad("误杀不同题", a + " <> " + b + " = " + JSON.stringify(r));
}

console.log("\n[6] 数字签名重合只算疑似");
const sus = D.compare({ title: "9 篇待发稿，5 篇一张图都没有" }, { title: "草稿箱堆了 9 篇，5 篇是裸稿" });
sus.level === "suspect" ? ok("判 suspect 不判 dup（" + sus.why + "）") : bad("疑似级别错", JSON.stringify(sus));
eq("minLevel=dup 时不把疑似当同题", D.findPairs([
  { id: "a", title: "9 篇待发稿，5 篇一张图都没有" },
  { id: "b", title: "草稿箱堆了 9 篇，5 篇是裸稿" },
]).length, 0);

console.log("\n[7] 边界");
eq("空标题判 none", D.compare({ title: "" }, { title: "有标题" }).level, "none");
eq("无标题不参与配对", D.findPairs([{ id: "a", title: "" }, { id: "b", title: "  " }]).length, 0);
eq("一条不和自己比", D.findPairs([{ id: "a", title: V1 }]).length, 0);

console.log("\n[8] 草稿箱体检：只报不改");
const items = [
  { media_id: "m1", title: V1, digest: "这条链路值得写一篇，因为它真的被跑通过一次。" },
  { media_id: "m2", title: V2, digest: "六步里只有两次要人点头，其余都该机器跑完。" },
  { media_id: "m3", title: "完全不同的一件事：标题这么写才有结果", digest: "标题要写清楚谁变成了什么，不然读者不知道点进去能得到什么。" },
];
const arts = [
  { id: "a1", title: V1, cards: 1, digest: items[0].digest },
  { id: "a2", title: V2, cards: 1, digest: items[1].digest },
  { id: "a3", title: "完全不同的一件事：标题这么写才有结果", cards: 1, digest: items[2].digest },
];
const view = auditDrafts(items, arts);
(view.duplicates || []).length === 1 ? ok("体检报出 1 组同题两版") : bad("体检没报同题", JSON.stringify(view.duplicates));
eq("同题不改变「可发」篇数（只报不改）", view.ready, 3);
eq("行上带出撞了谁", (view.rows.find((r) => r.title === V1) || {}).dup_with.length, 1);
view.summary.join(" ").indexOf("同题两版") >= 0 ? ok("summary 里有一句人话提醒") : bad("summary 没提同题", view.summary.join(" | "));

console.log("\n[9] 入池与立稿");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-dedup-"));
const pipe = createWechatPipeline({ dataRoot: tmp });
const t1 = pipe.addTopic({ title: V1, kind: "实测", evidence: "https://example.com/a" });
eq("第一条入池不撞", t1.dup_of, undefined);
const a1 = pipe.newArticle({ title: V1, kind: "实测" });
a1 && a1.id ? ok("第一条立稿成功") : bad("第一条立稿失败");
let threw = "";
try { pipe.newArticle({ title: V2, kind: "实测" }); } catch (e) { threw = String(e.message); }
/同一个选题/.test(threw) ? ok("立稿撞题抛错（" + threw.slice(0, 40) + "…）") : bad("立稿撞题没拦住", threw);
const forced = pipe.newArticle({ title: V2, kind: "实测", allow_dup: true });
forced && forced.id ? ok("allow_dup:true 显式放行") : bad("allow_dup 没放行");
const t2 = pipe.addTopic({ title: V2, kind: "实测" });
t2.dup_of ? ok("入池撞题带 dup_of（" + t2.dup_of_title + "）") : bad("入池没记 dup_of", JSON.stringify(t2));
const t3 = pipe.addTopic({ title: "完全不搭界的一条：为什么我把发布按钮留给手", kind: "判断复盘" });
eq("不同题入池不带 dup_of", t3.dup_of, undefined);

console.log("\n[10] 真实数据回归");
const ART = path.join(REPO, "data/wechat-mp/articles");
let real = 0;
if (fs.existsSync(ART)) {
  const list = [];
  for (const id of fs.readdirSync(ART)) {
    const p = path.join(ART, id, "state.json");
    if (!fs.existsSync(p)) continue;
    try {
      const st = JSON.parse(fs.readFileSync(p, "utf8"));
      if (st && st.title) list.push({ id, title: st.title });
    } catch (_) { /* 坏文件跳过，交给别的门 */ }
  }
  real = list.length;
  const found = D.findPairs(list);
  found.length >= 1 ? ok("本机 " + real + " 篇里抓得到同题（" + found.length + " 对）") : bad("本机真实数据里一对都没抓到", JSON.stringify(list.map((x) => x.title)));
  found.length <= 5 ? ok("没有大面积误杀（" + found.length + " 对 ≤ 5）") : bad("疑似误杀过多", JSON.stringify(found.map((p) => [p.a.title, p.b.title])));
}
ok("真实稿回归 " + real + " 篇（本机有 state.json 的）");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("\nprove_topic_dedup: " + PASS + " pass, " + FAIL + " fail");
process.exit(FAIL ? 1 : 0);
