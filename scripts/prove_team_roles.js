#!/usr/bin/env node
/* prove_team_roles.js — 角色卡的门禁
 *
 * 覆盖：
 *   1) 六张卡结构完整（frontmatter + 九个段落），--check 必须 0 问题；
 *   2) 八步流水线每步都有人主责，且 stage 全部来自 STAGES（不另立流程）；
 *   3) 验收段必须指向真东西（脚本路径或 wechat_review 里真有的错误码）；
 *   4) 负向：把卡弄坏（删 slug / 改 stage 成不存在的步 / 掏空验收）必须被拦下；
 *   5) --prompt 拼出来的说明不能是空壳。
 *
 * 纪律：负向用例在 tmp 目录里改副本，不动仓库里的卡。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const TEAM = path.join(REPO, "harness", "team");
const SCRIPT = path.join(REPO, "scripts", "team_roles.js");

let PASS = 0;
let FAIL = 0;
const ok = (m) => { PASS++; console.log("  ✓ " + m); };
const bad = (m, d) => { FAIL++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 240) : "")); };

function run(args, env) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: REPO, encoding: "utf8", env: { ...process.env, ...(env || {}) }, stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status === undefined ? 1 : e.status, out: String((e.stdout || "") + (e.stderr || "")) };
  }
}

// ---------- 1) 正向 ----------
const chk = run(["--check"]);
chk.code === 0 ? ok("--check 通过（结构 + stage + slug + 验收可达）") : bad("--check 失败", chk.out);

const js = run(["--json"]);
let parsed = null;
try { parsed = JSON.parse(js.out); } catch (_) { /* 下面报 */ }
if (!parsed) bad("--json 不是合法 JSON", js.out.slice(0, 200));
else {
  parsed.ok === true ? ok("--json ok=true") : bad("--json ok!=true", JSON.stringify(parsed.problems));
  parsed.cards.length === 6 ? ok("六张角色卡") : bad("卡数量", parsed.cards.length);
  const owned = new Set(parsed.cards.flatMap((c) => c.stage));
  const missing = (parsed.stages || []).filter((s) => !owned.has(s));
  missing.length === 0 ? ok("八步流水线每步都有主责人") : bad("没人负责的步", missing.join(","));
  const slugs = parsed.cards.map((c) => c.slug);
  new Set(slugs).size === slugs.length ? ok("slug 唯一") : bad("slug 重复", slugs.join(","));
  const noUpstream = parsed.cards.filter((c) => !c.upstream);
  noUpstream.length === 0 ? ok("每张卡都写了上游参照") : bad("缺上游参照", noUpstream.map((c) => c.slug).join(","));
}

// ---------- 2) 正向：prompt ----------
const pr = run(["--prompt", "intel"]);
pr.code === 0 && /# 你的角色：情报侦察员/.test(pr.out) && /卡住就停/.test(pr.out) && pr.out.length > 400
  ? ok("--prompt 拼出完整角色说明（含卡住就停）")
  : bad("--prompt 输出不成形", pr.out.slice(0, 200));
const prBad = run(["--prompt", "no-such-role"]);
prBad.code !== 0 ? ok("--prompt 未知角色时报错退出") : bad("--prompt 未知角色居然成功");

// ---------- 3) 负向：改坏副本必须被拦 ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-team-"));
const files = fs.readdirSync(TEAM).filter((f) => /^\d+.*\.md$/.test(f));
for (const f of files) fs.copyFileSync(path.join(TEAM, f), path.join(tmp, f));

// 3a 删 slug
const a = path.join(tmp, "01-intel.md");
fs.writeFileSync(a, fs.readFileSync(a, "utf8").replace(/^slug:.*$/m, ""));
const r1 = run(["--check"], { BITBOT_TEAM_DIR: tmp });
r1.code !== 0 && /缺 slug/.test(r1.out) ? ok("负向：缺 slug 被拦") : bad("缺 slug 没被拦", r1.out);

// 3b 把 stage 改成流水线里不存在的步
fs.copyFileSync(path.join(TEAM, "01-intel.md"), a);
const b = path.join(tmp, "03-writer.md");
fs.writeFileSync(b, fs.readFileSync(b, "utf8").replace(/^stage:.*$/m, "stage: copywriting"));
const r2 = run(["--check"], { BITBOT_TEAM_DIR: tmp });
r2.code !== 0 && /不在 STAGES 里/.test(r2.out) ? ok("负向：stage 不在 STAGES 被拦") : bad("非法 stage 没被拦", r2.out);

// 3c 掏空验收（只剩空话）
fs.copyFileSync(path.join(TEAM, "03-writer.md"), b);
const c = path.join(tmp, "04-fact-editor.md");
let txt = fs.readFileSync(c, "utf8");
txt = txt.replace(/## 验收（不过就停）[\s\S]*?(?=\n## )/, "## 验收（不过就停）\n质量要高。\n");
fs.writeFileSync(c, txt);
const r3 = run(["--check"], { BITBOT_TEAM_DIR: tmp });
r3.code !== 0 && /验收段没有指向/.test(r3.out) ? ok("负向：验收只有空话被拦") : bad("空话验收没被拦", r3.out);

// 3d 删掉一段必填
fs.copyFileSync(path.join(TEAM, "04-fact-editor.md"), c);
const d = path.join(tmp, "05-designer.md");
let t2 = fs.readFileSync(d, "utf8");
t2 = t2.replace(/## 不做什么[\s\S]*?(?=\n## )/, "");
fs.writeFileSync(d, t2);
const r4 = run(["--check"], { BITBOT_TEAM_DIR: tmp });
r4.code !== 0 && /缺段落「不做什么」/.test(r4.out) ? ok("负向：缺必填段被拦") : bad("缺段没被拦", r4.out);

fs.rmSync(tmp, { recursive: true, force: true });

// ---------- 4) 运行时：短标准进 roomContext ----------
const roster = require(path.join(REPO, "hosts/shared/team_roster.js"));
const rc = require(path.join(REPO, "hosts/shared/room_context.js"));

const cards = roster.loadTeam();
cards.length === 6 ? ok("运行时读到六张卡") : bad("运行时读卡数量", cards.length);

const briefIssues = [];
for (const c of cards) {
  const b = roster.standardsBrief(c);
  if (!b) briefIssues.push(c.slug + ":空");
  else {
    if (b.length > 600) briefIssues.push(c.slug + ":超长 " + b.length);
    if (b.indexOf("【本棒标准") !== 0) briefIssues.push(c.slug + ":没有抬头");
    if (b.indexOf("验收：") < 0) briefIssues.push(c.slug + ":没有验收");
    if (/[\/、，,；]$/.test(b)) briefIssues.push(c.slug + ":结尾是半句");
    if (/\{\{|undefined|\[object/.test(b)) briefIssues.push(c.slug + ":有脏字符");
  }
}
briefIssues.length === 0 ? ok("六张卡的短标准都成形（≤600 字、有验收、不是半句）") : bad("短标准有问题", briefIssues.join(" | "));

const hit = roster.cardForMember({ name: "情报侦察员" }, cards);
hit && hit.slug === "intel" ? ok("按名字能认出这一棒（情报侦察员 → intel）") : bad("名字匹配失败", hit && hit.slug);
const hitId = roster.cardForMember({ id: "agent-writer", name: "随便" }, cards);
hitId && hitId.slug === "writer" ? ok("按 id 也能认出（agent-writer → writer）") : bad("id 匹配失败", hitId && hitId.slug);
roster.cardForMember({ name: "不属于六棒的家伙" }, cards) === null
  ? ok("对不上卡就是 null（不硬套）") : bad("未知成员被硬套了卡");

const bots = [{ id: "agent-intel", name: "情报侦察员", job: "情报侦察员" }];
const ctx = rc.buildRoomContext({ room: { id: "r-prove", title: "验证", members: ["agent-intel"] }, bots, botId: "agent-intel" });
ctx && ctx.role === "intel" && /【本棒标准 · 情报侦察员】/.test(ctx.self_prompt)
  ? ok("roomContext 带上了这一棒的标准（role=intel）")
  : bad("roomContext 没带上标准", ctx && ctx.role);

const ctx2 = rc.buildRoomContext({ room: { id: "r-prove2", members: ["x"] }, bots: [{ id: "x", name: "路人甲" }], botId: "x" });
ctx2 && ctx2.role === "" && !/【本棒标准/.test(ctx2.self_prompt)
  ? ok("没对上的成员不会被动塞标准") : bad("路人甲也被塞了标准", ctx2 && ctx2.role);

console.log(`\nprove_team_roles: ${PASS} pass, ${FAIL} fail`);
process.exit(FAIL ? 1 : 0);
