#!/usr/bin/env node
/* team_roles.js — 读 harness/team/*.md 角色卡，校验并导出
 *
 *   node scripts/team_roles.js --check         结构 + stage 合法性 + slug 唯一 + 验收可达
 *   node scripts/team_roles.js --json          结构化输出（给编排/界面用）
 *   node scripts/team_roles.js --prompt <slug> 拼一段可直接喂给 Bot 的角色说明
 *
 * 设计约束（见 harness/team/README.md）：
 *   1. 每张卡的 stage 必须在 wechat_pipeline 的 STAGES 里——角色对齐流水线，不是另立流程。
 *   2. 验收必须指向真东西：存在的脚本/文件，或 wechat_review 里真有的错误码。
 *   3. 卡住就停必须非空：宁可停，不许编。
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const TEAM_DIR = process.env.BITBOT_TEAM_DIR
  ? path.resolve(process.env.BITBOT_TEAM_DIR)
  : path.join(REPO, "harness", "team");
const REVIEW_FILE = path.join(REPO, "hosts", "shared", "wechat_review.js");

function stages() {
  try {
    const { STAGES } = require(path.join(REPO, "hosts", "shared", "wechat_pipeline.js"));
    return Array.isArray(STAGES) ? STAGES : [];
  } catch (_) {
    return [];
  }
}

function knownCodes() {
  try {
    const src = fs.readFileSync(REVIEW_FILE, "utf8");
    const out = new Set();
    const re = /code:\s*"([a-z_]+)"/g;
    let m;
    while ((m = re.exec(src))) out.add(m[1]);
    return out;
  } catch (_) {
    return new Set();
  }
}

const roster = require(path.join(REPO, "hosts", "shared", "team_roster.js"));

/* 解析只有一份（hosts/shared/team_roster.js）：运行时要读同样的卡，
   这里再写一套 parser 就是两处会漂的实现。 */
function loadAll() {
  return roster.loadTeam(TEAM_DIR).map((c) => ({
    ...c,
    file: path.relative(REPO, path.join(TEAM_DIR, c.file || "")),
  }));
}

const REQUIRED_SECTIONS = ["身份", "使命", "输入", "流程", "交付物", "验收", "卡住就停", "不做什么", "沟通风格"];

function check() {
  const cards = loadAll();
  const STAGES = stages();
  const codes = knownCodes();
  const problems = [];
  const seen = new Set();

  if (!cards.length) problems.push("harness/team 下没有角色卡");

  for (const c of cards) {
    if (!c.slug) problems.push(`${c.file}: 缺 slug`);
    if (seen.has(c.slug)) problems.push(`${c.file}: slug 重复 ${c.slug}`);
    seen.add(c.slug);
    if (!c.name) problems.push(`${c.file}: 缺 name`);
    if (!c.stage.length) problems.push(`${c.file}: 缺 stage`);
    for (const s of c.stage) {
      if (STAGES.length && !STAGES.includes(s)) problems.push(`${c.file}: stage "${s}" 不在 STAGES 里`);
    }
    if (!c.upstream) problems.push(`${c.file}: 缺 upstream（要写明借鉴哪个上游角色）`);
    for (const sec of REQUIRED_SECTIONS) {
      if (!c.sections[sec] || !c.sections[sec].trim()) problems.push(`${c.file}: 缺段落「${sec}」`);
    }
    // 验收必须指向真东西
    const acc = c.sections["验收"] || "";
    const paths = acc.match(/(?:scripts|hosts|harness|data)\/[\w./-]+/g) || [];
    const hitPath = paths.some((p) => fs.existsSync(path.join(REPO, p.split("/").slice(0, 3).join("/"))));
    const ticked = acc.match(/`([a-z_]{6,})`/g) || [];
    const hitCode = ticked.some((t) => codes.has(t.replace(/`/g, "")));
    if (!hitPath && !hitCode) problems.push(`${c.file}: 验收段没有指向任何真实脚本路径或错误码`);
  }

  // 八步必须全有人管
  const owned = new Set(cards.flatMap((c) => c.stage));
  const unowned = STAGES.filter((s) => !owned.has(s));
  if (STAGES.length && unowned.length) problems.push(`没人负责的 stage: ${unowned.join(", ")}`);

  return { cards, problems, stages: STAGES, owned: [...owned] };
}

function toPrompt(c) {
  const S = c.sections;
  return [
    `# 你的角色：${c.name}`,
    c.vibe ? `一句话：${c.vibe}` : "",
    "",
    "## 身份",
    S["身份"] || "",
    "",
    "## 使命",
    S["使命"] || "",
    "",
    "## 输入",
    S["输入"] || "",
    "",
    "## 流程",
    S["流程"] || "",
    "",
    "## 交付物",
    S["交付物"] || "",
    "",
    "## 验收（不过就停）",
    S["验收"] || "",
    "",
    "## 卡住就停",
    S["卡住就停"] || "",
    "",
    "## 不做什么",
    S["不做什么"] || "",
    "",
    "硬规矩：拿不到数据就说拿不到，不许估算；过不了闸就说没过，不许绕。",
  ].filter((l) => l !== undefined).join("\n");
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--check")) {
    const r = check();
    for (const p of r.problems) console.log("  ✗ " + p);
    console.log(`\nteam_roles: ${r.cards.length} 张卡, ${r.problems.length} 个问题, 覆盖 ${r.owned.length}/${r.stages.length} 步`);
    process.exit(r.problems.length ? 1 : 0);
  }
  if (argv.includes("--json")) {
    const r = check();
    console.log(JSON.stringify({
      ok: r.problems.length === 0,
      problems: r.problems,
      stages: r.stages,
      cards: r.cards.map((c) => ({
        slug: c.slug, name: c.name, stage: c.stage, upstream: c.upstream,
        emoji: c.emoji, vibe: c.vibe, file: c.file,
      })),
    }, null, 2));
    process.exit(r.problems.length ? 1 : 0);
  }
  const pi = argv.indexOf("--prompt");
  if (pi >= 0) {
    const slug = argv[pi + 1];
    const c = loadAll().find((x) => x.slug === slug);
    if (!c) {
      console.error("没有这个角色：" + slug);
      process.exit(1);
    }
    console.log(toPrompt(c));
    return;
  }
  /* --emit：把六张卡压成 `hosts/shared/team_cards.json`，让打包后的 app 也读得到。
     只写这一份派生文件，不动卡本身；卡改了没重跑 --emit，门禁会红。 */
  if (argv.includes("--emit")) {
    const oi = argv.indexOf("--out");
    const out = oi >= 0 ? path.resolve(argv[oi + 1]) : roster.bundlePath();
    const bundle = roster.emitBundle(TEAM_DIR);
    if (!bundle.cards.length) {
      console.error("team_roles: harness/team 下没有卡，拒绝写空 bundle");
      process.exit(1);
    }
    fs.writeFileSync(out, JSON.stringify(bundle, null, 2) + "\n");
    console.log(`team_roles: ${bundle.cards.length} 张卡 → ${path.relative(REPO, out)}`);
    return;
  }
  console.log("用法: node scripts/team_roles.js --check | --json | --emit [--out <file>] | --prompt <slug>");
}

main();
