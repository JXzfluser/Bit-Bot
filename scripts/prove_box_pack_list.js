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
 *   B5 包内没有 bundle 时不编卡（0 张，而不是从哪儿凑六张）；
 *   B6 包根文件指向 `../shared/X` 的 require 由打包层改指到包内副本，且只改「包里真有」
 *      的那几条（第 45 轮：`room_orchestrator → room_context` 就是漏了这一层）。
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
     先跑打包层那一步路径改写（与 pack-box.sh 同一条命令，不复制逻辑），再自检。
     已知债放在 box_pack_baseline.json 里，门禁要求它**只许缩短**：
     出现新的死簇 → 红；基线里那条其实已经修好了 → 也红（僵尸基线）。 */
  const relink = (dir) => spawnSync(process.execPath,
    [path.join(REPO, "scripts", "box_relink_shared.js"), dir], { encoding: "utf8" });
  const r0 = relink(tmp);
  ok("B1 打包层改指共享模块这一步跑得通", r0.status === 0, (r0.stderr || "").slice(0, 200));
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
  /* 严格相等：不给自己留「反正 B1a/B1b 已经红了」的出口 —— 那种写法在真出问题时反而通过。 */
  ok("B1c 包内死簇与基线逐条对得上", nowKeys.size === baseKeys.size,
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

  /* B6：包根 → 包内 shared 的路径差，由打包层改好；只改「包里真有」的那几条。
     这一条守的是第 45 轮那个真症状：交接四行写全了，Box 上仍判 missing_handoff ——
     因为 `require("../shared/room_context")` 从包根出发指到包外，又被 try/catch 咽掉。 */
  const rootJs = fs.readdirSync(tmp).filter((f) => f.endsWith(".js"));
  const stillOut = rootJs.filter((f) =>
    /require\(\s*(['"])\.\.\/shared\/[^'"]+\1\s*\)/.test(fs.readFileSync(path.join(tmp, f), "utf8")));
  ok("B6a 包根文件不再指向包外 shared", stillOut.length === 0, stillOut.join(", "));

  const r4 = spawnSync(process.execPath,
    [path.join(REPO, "scripts", "box_relink_shared.js"), tmp, "--check"], { encoding: "utf8" });
  ok("B6a' 改写是完整的（--check 不再有可改没改）", r4.status === 0, (r4.stderr || "").slice(0, 200));

  const r5 = relink(tmp);
  ok("B6b 改写幂等（再跑一次 0 处改动）", /0 处 \.\.\/shared/.test(r5.stdout || ""), (r5.stdout || "").trim());

  /* 反证：包里没有这份副本时，改写**不许**动手 —— 否则「漏拷文件」会被伪装成「已修好」。
     做法：拿一份真包，抽掉 shared/room_context.js 再跑改写 + 自检，必须仍然红。 */
  const holey = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-hole-"));
  try {
    fs.cpSync(tmp, holey, { recursive: true });
    fs.rmSync(path.join(holey, "shared", "room_context.js"));
    /* 先把包根恢复成「还没改写」的样子，才能观察改写有没有越权。 */
    const f = path.join(holey, "room_orchestrator.js");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/require\((['"])\.\/shared\/room_context\1\)/g,
      'require("../shared/room_context")'));
    const before = fs.readFileSync(f, "utf8");
    relink(holey);
    const after = fs.readFileSync(f, "utf8");
    ok("B6c 包内没有副本时不改写（不把漏拷伪装成路径问题）", after === before);
    const r6 = spawnSync(process.execPath, [path.join(REPO, "scripts", "check_box_requires.js"), holey],
      { encoding: "utf8" });
    ok("B6c' 漏拷了 room_context 时自检仍然红", r6.status !== 0 && /room_context/.test(r6.stderr || ""));
  } finally {
    fs.rmSync(holey, { recursive: true, force: true });
  }

  /* 功能证据：包内那份 room_context 真能把四行交接解析成「写全了」。
     只证明模块与解析器在包里可用；「Box 上不再判 missing_handoff」还要靠 B6a 的路径。 */
  const handoff = "【交接】\n完成了：把 3 条选题的证据补齐\n证据在：harness/reports/x.md\n"
    + "还缺：第 4 条的一手数据\n下一棒只做：写成 300 字初稿";
  const r7 = spawnSync(process.execPath, ["-e",
    `const rc=require(${JSON.stringify(path.join(tmp, "shared", "room_context.js"))});`
    + `const r=rc.parseHandoffCard(${JSON.stringify(handoff)});`
    + `console.log(JSON.stringify({complete:!!r&&r.complete,next:r?r.next:"",missingW:r?r.weak_missing:null}));`],
    { encoding: "utf8" });
  let h = {};
  try { h = JSON.parse((r7.stdout || "").trim().split("\n").pop()); } catch (_) { h = {}; }
  ok("B6d 包内 room_context 认得出四行交接（complete=true）",
    h.complete === true && h.missingW === false && /初稿/.test(h.next || ""),
    JSON.stringify(h) + (r7.stderr || "").slice(0, 160));

  /* B6e：症状级的证据。真打一次包时在 Box 里跑过同一段对照：
     改写前「四行写全」也判 missing_handoff（模块找不到被 try/catch 咽掉）。
     第 133 轮（第七轮价值走查 P0-1）起，四行交接由硬门槛改为**软约定**：
       四行写全 → ok（无 soft_handoff）
       没写四行 → 仍 pass:true，只记 soft_handoff=missing（正文保留，不整轮判死）
       包内缺 room_context → 仍硬失败 handoff_parser_missing（漏拷文件不能被伪装成通过）
     以后谁把 relink 那一步摘了，B6e 仍会当场红。 */
  const gateProbe = `
    const m = require(${JSON.stringify(path.join(tmp, "room_orchestrator.js"))});
    const full = "这一棒把 3 条选题的证据补齐了，每条的来源与数字都写进了产物。\\n\\n【交接】\\n"
      + "完成了：3 条选题的证据补齐\\n证据在：harness/reports/x.md\\n还缺：第 4 条的一手数据\\n下一棒只做：写成 300 字初稿";
    const none = "这一棒把 3 条选题的证据补齐了，每条的来源与数字都写进了产物。";
    const c = { path: "out.md", rules: { require_handoff: true } };
    const jf = m.judgeStage({ text: full, contract: c });
    const jn = m.judgeStage({ text: none, contract: c });
    console.log(JSON.stringify({
      full: jf.code, fullPass: !!jf.pass, fullSoft: jf.soft_handoff || "",
      none: jn.code, nonePass: !!jn.pass, noneSoft: jn.soft_handoff || "", noneWarn: !!jn.warn,
    }));
  `;
  const r8 = spawnSync(process.execPath, ["-e", gateProbe], { encoding: "utf8" });
  let v = {};
  try { v = JSON.parse((r8.stdout || "").trim().split("\n").pop()); } catch (_) { v = {}; }
  ok("B6e 包内 judgeStage：四行写全判 ok、没写四行也放行（软约定 soft_handoff=missing）",
    v.full === "ok" && v.fullPass === true && !v.fullSoft
      && v.none === "ok" && v.nonePass === true && v.noneSoft === "missing" && v.noneWarn === true,
    JSON.stringify(v) + (r8.stderr || "").slice(0, 200));

  /* B6e'：漏拷 room_context 的包仍要硬失败，不能因为改软约定被顺手放过。 */
  const holey2 = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-hole2-"));
  try {
    fs.cpSync(tmp, holey2, { recursive: true });
    fs.rmSync(path.join(holey2, "shared", "room_context.js"));
    const probe2 = `
      const m = require(${JSON.stringify(path.join(holey2, "room_orchestrator.js"))});
      const c = { path: "out.md", rules: { require_handoff: true } };
      const j = m.judgeStage({ text: "只有正文，没有任何收尾。", contract: c });
      console.log(JSON.stringify({ pass: !!j.pass, code: j.code }));
    `;
    const r9 = spawnSync(process.execPath, ["-e", probe2], { encoding: "utf8" });
    let v2 = {};
    try { v2 = JSON.parse((r9.stdout || "").trim().split("\n").pop()); } catch (_) { v2 = {}; }
    ok("B6e' 漏拷 room_context 时仍硬失败（handoff_parser_missing）",
      v2.pass === false && v2.code === "handoff_parser_missing",
      JSON.stringify(v2) + (r9.stderr || "").slice(0, 200));
  } finally {
    fs.rmSync(holey2, { recursive: true, force: true });
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nprove_box_pack_list: ${checks - failed}/${checks} 通过`);
if (failed) {
  for (const f of fails) console.log("  - " + f);
  process.exit(1);
}
