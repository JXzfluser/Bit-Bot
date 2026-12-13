#!/usr/bin/env node
/* prove_box_pack_list.js — 打包清单的门（第 44 轮）
 *
 * 为什么需要这道门：产品发给用户的那台机器（Box / asar app）和开发机不一样，
 * 它只有 `pack-box.sh` 那张**人工维护**的允许清单。清单少一个文件，包照样打得出来，
 * 症状却要到用户手里才出现：Box 一开机 `Cannot find module`，角色卡一张都读不到，
 * 「六个角色」在开发态看着好好的，在产品里等于没有。
 *
 * 第 44 轮做之前，这张清单已经漏了 11 个 require 簇（`wechat_review`、`team_roster`、
 * `topic_dedup`、`wechat_insight`…）—— 谁都没发现，因为没人会在打完包以后再去 require 一遍。
 *
 * 这道门不「看代码猜」，而是**真按清单摆一份包**，然后：
 *   B1 包内每个相对 require 至少有一条指得到文件（复用 check_box_requires 这把尺子）；
 *   B2 包内 `team_roster.loadTeam()` 有 6 张卡（没有 harness/team 目录，只能靠 bundle）；
 *   B3 卡能被认出来（`cardForMember` 按名字对上）且四行短标准拼得出来；
 *   B4 bundle 与 `harness/team/*.md` 同源（改卡不重跑 --emit → 红）；
 *   B5 包内没有 bundle 时不编卡（0 张，而不是从哪儿凑六张）。
 *
 * 用法：node scripts/prove_box_pack_list.js [--verbose]
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const PACK = path.join(REPO, "scripts", "pack-box.sh");
const VERBOSE = process.argv.includes("--verbose");

let checks = 0;
let failed = 0;
const fails = [];

function ok(name, cond, detail) {
  checks += 1;
  if (cond) {
    if (VERBOSE) console.log("  ✓ " + name);
    return true;
  }
  failed += 1;
  fails.push(name + (detail ? "：" + detail : ""));
  console.log("  ✗ " + name + (detail ? "：" + detail : ""));
  return false;
}

/* ---- 1. 从 pack-box.sh 里读真清单（不抄一份，否则守卫的是副本） ---------- */
const sh = fs.readFileSync(PACK, "utf8");
const blocks = [...sh.matchAll(/for f in ([\s\S]*?); do/g)].map((m) => m[1].replace(/\\\n/g, " "));
ok("pack-box.sh 有两张清单（shared / root）", blocks.length === 2, "拿到 " + blocks.length);

const sharedList = (blocks[0] || "").trim().split(/\s+/).filter(Boolean);
const rootList = (blocks[1] || "").trim().split(/\s+/).filter(Boolean);
ok("shared 清单非空且含 team_roster.js", sharedList.includes("team_roster.js"), sharedList.length + " 项");
ok("清单把 team_cards.json 拷进包", /team_cards\.json/.test(sh));

/* ---- 2. 按清单摆一份「包」----------------------------------------------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-boxsim-"));
try {
  fs.mkdirSync(path.join(tmp, "shared"), { recursive: true });
  let missingRepo = [];
  for (const f of sharedList) {
    const src = path.join(REPO, "hosts", "shared", f);
    if (!fs.existsSync(src)) { missingRepo.push("hosts/shared/" + f); continue; }
    fs.mkdirSync(path.dirname(path.join(tmp, "shared", f)), { recursive: true });
    fs.copyFileSync(src, path.join(tmp, "shared", f));
  }
  for (const f of rootList) {
    const src = path.join(REPO, "hosts", "desktop", f);
    if (!fs.existsSync(src)) { missingRepo.push("hosts/desktop/" + f); continue; }
    fs.copyFileSync(src, path.join(tmp, f));
  }
  ok("清单里点名的文件在仓库里都存在", missingRepo.length === 0, missingRepo.join(", "));

  const bundleSrc = path.join(REPO, "hosts", "shared", "team_cards.json");
  ok("hosts/shared/team_cards.json 已生成", fs.existsSync(bundleSrc));
  if (fs.existsSync(bundleSrc)) fs.copyFileSync(bundleSrc, path.join(tmp, "shared", "team_cards.json"));

  /* B1：包内 require 闭包（复用打包收尾那把尺子）。
     已知债放在 box_pack_baseline.json 里，门禁要求它**只许缩短**：
     出现新的死簇 → 红；基线里那条其实已经修好了 → 也红（僵尸基线）。 */
  const r1 = spawnSync(process.execPath, [path.join(REPO, "scripts", "check_box_requires.js"), tmp], {
    encoding: "utf8",
  });
  const deadNow = (r1.stderr || "").split("\n")
    .map((l) => l.match(/·\s*(\S+)\s*→\s*(\S+?)（/))
    .filter(Boolean)
    .map((m) => ({ from: m[1], module: m[2] }));
  const base = JSON.parse(fs.readFileSync(path.join(REPO, "scripts", "box_pack_baseline.json"), "utf8"));
  const baseKeys = new Set(base.dead.map((d) => d.from + "→" + d.module));
  const nowKeys = new Set(deadNow.map((d) => d.from + "→" + d.module));
  const freshNew = [...nowKeys].filter((k) => !baseKeys.has(k));
  const zombie = [...baseKeys].filter((k) => !nowKeys.has(k));
  ok("B1a 包里没有新出现的死 require", freshNew.length === 0, freshNew.join(", "));
  ok("B1b 基线不为僵尸（修好的必须从 baseline 删掉）", zombie.length === 0,
    zombie.join(", ") + " 已能解析，请从 box_pack_baseline.json 删除");
  ok("B1c 已知债只剩基线里那几条", nowKeys.size === baseKeys.size || freshNew.length || zombie.length,
    "现在 " + nowKeys.size + " 条 / 基线 " + baseKeys.size + " 条");

  /* B2–B3：在「没有 harness/team」的包里，角色卡仍然读得到、认得出来 */
  const probe = `
    const r = require(${JSON.stringify(path.join(tmp, "shared", "team_roster.js"))});
    const cards = r.loadTeam();
    const brief = cards[0] ? r.standardsBrief(cards[0]) : "";
    const hit = r.cardForMember({ name: "情报侦察员" }, cards);
    console.log(JSON.stringify({
      n: cards.length,
      slugs: cards.map((c) => c.slug),
      names: cards.map((c) => c.name),
      hasSec: cards.every((c) => c.sections && (c.sections["使命"] || "").length > 4 && (c.sections["验收"] || "").length > 4),
      briefLines: brief ? brief.split("\\n").length : 0,
      briefHead: brief.split("\\n")[0] || "",
      briefLen: brief.length,
      hit: hit ? hit.slug : "",
    }));
  `;
  const r2 = spawnSync(process.execPath, ["-e", probe], { encoding: "utf8" });
  let pack = {};
  try { pack = JSON.parse((r2.stdout || "").trim().split("\n").pop()); } catch (_) { pack = {}; }
  ok("B2 打包后能读到 6 张角色卡", pack.n === 6, "读到 " + pack.n + "；" + (r2.stderr || "").slice(0, 200));
  ok("B2 六棒 slug 齐全", JSON.stringify(pack.slugs) === JSON.stringify(["intel", "topic-planner", "writer", "fact-editor", "designer", "publisher"]),
    JSON.stringify(pack.slugs));
  ok("B2 每张卡都有使命与验收段", pack.hasSec === true);
  ok("B3 能按名字认出这一棒", pack.hit === "intel", "认出 " + (pack.hit || "（空）"));
  ok("B3 四行短标准拼得出来且不超预算", pack.briefLines >= 3 && pack.briefLen > 0 && pack.briefLen <= 560 + 40,
    pack.briefLines + " 行 / " + pack.briefLen + " 字");

  /* B4：bundle 与 md 同源 —— 改卡不重跑 --emit，这里必须红 */
  const roster = require(path.join(REPO, "hosts", "shared", "team_roster.js"));
  const fresh = roster.emitBundle(path.join(REPO, "harness", "team"));
  const committed = JSON.parse(fs.readFileSync(bundleSrc, "utf8"));
  const same = JSON.stringify(fresh) === JSON.stringify(committed);
  ok("B4 team_cards.json 与 harness/team/*.md 同源", same,
    same ? "" : "卡改了没重跑 node scripts/team_roles.js --emit");
  ok("B4 bundle 里不带 raw（只留运行时要用的字段）", fresh.cards.every((c) => c.raw === undefined));

  /* B5：没有 bundle 时不许编卡 —— 空就是空，产品里不该凭空长出六个角色 */
  const noBundle = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-nobundle-"));
  try {
    fs.mkdirSync(path.join(noBundle, "shared"));
    fs.copyFileSync(path.join(REPO, "hosts", "shared", "team_roster.js"), path.join(noBundle, "shared", "team_roster.js"));
    const r3 = spawnSync(process.execPath, ["-e",
      `const r=require(${JSON.stringify(path.join(noBundle, "shared", "team_roster.js"))});console.log(r.loadTeam().length);`],
      { encoding: "utf8" });
    ok("B5 没有 bundle 也没有 md 时是 0 张（不编）", (r3.stdout || "").trim() === "0", (r3.stdout || "").trim());
  } finally {
    fs.rmSync(noBundle, { recursive: true, force: true });
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nprove_box_pack_list: ${checks - failed}/${checks} 通过`);
if (failed) {
  for (const f of fails) console.log("  - " + f);
  process.exit(1);
}
