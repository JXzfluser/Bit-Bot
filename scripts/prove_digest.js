#!/usr/bin/env node
/* prove_digest.js — 摘要规则的门禁
 *
 * 为什么要有这个门禁：摘要此前零覆盖，于是「数据来源：本机 data/goals/...」
 * 这种脚注被当成导语写进了 10 篇草稿的列表页摘要——读者看到一个文件路径，
 * 直接划走。这不是样式问题，是「点不点进去」的问题。
 *
 * 覆盖：
 *   1) 脚注行（数据来源/口径/说明/注/备注）不当摘要；
 *   2) 「先说结论：X」剥壳留 X，而不是整行丢掉、也不是连壳一起用；
 *   3) 标题/图/表格/列表/引用行跳过；
 *   4) `**加粗**` 被去掉标记后不留空格洞（「是 选题 。」→「是选题。」）；
 *   5) 60 字内断句收口，超长硬切带省略号，不切在逗号上；
 *   6) digestIssue 与 autoDigest 同口径：重算出来的摘要必须能过闸；
 *   7) 回归：本机真实文章（存在才测）重算后过闸，且不以脚注开头。
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { autoDigest } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
const { digestIssue } = require(path.join(REPO, "hosts/shared/wechat_draft_audit.js"));

let PASS = 0;
let FAIL = 0;
const ok = (m) => { PASS++; console.log("  ✓ " + m); };
const bad = (m, d) => { FAIL++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 200))); };
const eq = (name, got, want) => (got === want ? ok(name) : bad(name, JSON.stringify(got) + " ≠ " + JSON.stringify(want)));

// ---------- 1) 脚注不能当摘要 ----------
const footnote = [
  "数据来源：本机 data/goals/goals.json、harness/reports/north-star.json",
  "",
  "我把公众号这条链路从找题到进草稿箱全跑了一遍，卡住我的不是模型能力，是选题没有证据。",
].join("\n");
const f1 = autoDigest(footnote);
f1.startsWith("数据来源") ? bad("脚注被当成摘要", f1) : ok("脚注行跳过，取正文");
/选题没有证据/.test(f1) ? ok("取到真正的正文首句") : bad("正文首句取错", f1);

eq("「口径：」同样跳过", autoDigest("口径：只统计本机返回\n\n这篇讲的是审稿闸怎么拦住自夸式标题，一共三条规矩。").startsWith("口径") ? "BAD" : "OK", "OK");

// ---------- 2) 「先说结论」剥壳留正文 ----------
const lead = "先说结论：这条链路能跑完一件事，靠的不是模型多聪明，而是每一步都真的返回了结果。";
const l1 = autoDigest(lead);
l1.startsWith("先说结论") ? bad("导语壳没剥", l1) : ok("导语壳剥掉");
l1.startsWith("这条链路") ? ok("壳后面的正文留下") : bad("正文丢了", l1);

// ---------- 3) 标题/列表/表格/引用跳过 ----------
const mixed = [
  "# 我的标题",
  "## 一、六步，每步都有返回",
  "| 步 | 返回 |",
  "- 列表项不是摘要",
  "> 引用不是摘要",
  "",
  "我把六步拆开画成一张图，每一步都必须有机器可读的返回，卡住就停。",
].join("\n");
const m1 = autoDigest(mixed);
/^我把六步/.test(m1) ? ok("标题/表格/列表/引用全部跳过") : bad("跳行规则漏了", m1);

// ---------- 4) 加粗不留空格洞 ----------
const bold = "卡住我的不是模型能力，是**选题这一步没有证据**。模型能写，但不知道该写什么。";
const b1 = autoDigest(bold);
/\s[，。]/.test(b1) ? bad("标点前有空格", b1) : ok("标点前无空格");
/是 选题/.test(b1) ? bad("汉字之间留了空格", b1) : ok("汉字之间无空格洞");

// ---------- 5) 长度收口 ----------
const long = "第一句讲清楚这件事的结论是什么，长度刚好合适。".repeat(4);
const g1 = autoDigest(long);
g1.length <= 60 ? ok("60 字内收口（" + g1.length + " 字）") : bad("超长未收口", g1.length);
/[。！？…]$/.test(g1) ? ok("以句末标点收口") : bad("收口标点不对", g1);
/,+$/.test(g1) ? bad("切在逗号上", g1) : ok("不切在逗号上");

eq("空正文返回空串", autoDigest(""), "");
eq("只有空白返回空串", autoDigest("   \n\n  "), "");

// ---------- 6) 重算结果必须能过闸 ----------
for (const [name, body] of [["脚注稿", footnote], ["导语稿", lead], ["混合稿", mixed], ["加粗稿", bold]]) {
  const d = autoDigest(body);
  const issue = digestIssue(d);
  issue ? bad(name + "重算后过不了闸", issue + " | " + d) : ok(name + "重算后过闸");
}

// 负向：闸本身要能拦住旧 bug 的样子
digestIssue("数据来源：本机 data/goals/goals.json、harness/reports") ? ok("闸能拦住脚注式摘要") : bad("闸放过了脚注式摘要");
digestIssue("先说结论：这条链路能跑完一件事") ? ok("闸能拦住带壳摘要") : bad("闸放过了带壳摘要");

// ---------- 7) 真实文章回归（有才测） ----------
const ART = path.join(REPO, "data/wechat-mp/articles");
let real = 0;
if (fs.existsSync(ART)) {
  for (const id of fs.readdirSync(ART)) {
    const p = path.join(ART, id, "draft.md");
    if (!fs.existsSync(p)) continue;
    const d = autoDigest(fs.readFileSync(p, "utf8"));
    if (!d) continue;
    real++;
    const issue = digestIssue(d);
    if (issue) bad("真实稿「" + id.slice(0, 18) + "」摘要不过闸", issue + " | " + d);
    if (/^(数据来源|口径|来源)[:：]/.test(d)) bad("真实稿「" + id.slice(0, 18) + "」摘要仍是脚注", d);
  }
}
ok("真实稿回归 " + real + " 篇（本机有正文的）");

console.log("\nprove_digest: " + PASS + " pass, " + FAIL + " fail");
process.exit(FAIL ? 1 : 0);
