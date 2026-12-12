#!/usr/bin/env node
/* 存量团队的交付契约回填。
 *
 * 为什么需要这个脚本：
 *   契约的来源是**模板数据**（data/desktop/bot-templates.json 里每个角色的
 *   deliverable），建团时由 runTeamBrief 落到 bot 记录上。但模板在补上
 *   deliverable 之前建的群，成员记录里没有契约 ⇒ 验收走 no_contract 分支，
 *   成员回一段话就算过、Host 也把这段话当成果 —— 这一整套契约对老团队是失效的。
 *   这个脚本只做一件事：按「模板角色名 = Bot 的 job/name」把缺失的契约补上。
 *
 * 三条硬约束：
 *   1. 只补**没有**契约的 Bot，已有契约一律不覆盖（可能是用户手改过的）；
 *   2. 默认 dry-run，要写盘必须显式 --apply，且写前备份；
 *   3. 不改任何别的字段（不改 prompt、不改分组、不建群）。
 *
 * 用法：
 *   node scripts/backfill_team_deliverable.js             # 看会补哪些，不写盘
 *   node scripts/backfill_team_deliverable.js --apply      # 写盘（自动备份）
 *   node scripts/backfill_team_deliverable.js --bots bot-a,bot-b --apply
 *   （角色名会跨团队重名，落点目录却属于某个群 ⇒ 写盘前请点名群成员）
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

function main() {
  const dataRoot = String(arg("data", process.env.BITBOT_DATA_ROOT || path.join(REPO, "data")));
  const tplPath = path.join(dataRoot, "desktop", "bot-templates.json");
  const botsPath = path.join(dataRoot, "desktop", "bots.json");
  const only = arg("template", "");
  /* 角色名会跨团队重名（两个团队都有「内容主笔」），但落点目录属于**某个群**。
     所以真正写盘时应该点名：只给这个群里的人补，别顺手改另一个团队。 */
  const onlyBots = String(arg("bots", "") || "").split(",").map((x) => x.trim()).filter(Boolean);
  const apply = arg("apply", false) === true;

  if (!fs.existsSync(tplPath) || !fs.existsSync(botsPath)) {
    console.error("找不到 bot-templates.json 或 bots.json：" + dataRoot);
    return 2;
  }
  const tpls = JSON.parse(fs.readFileSync(tplPath, "utf8")).templates || [];
  const store = JSON.parse(fs.readFileSync(botsPath, "utf8"));
  const bots = Array.isArray(store.bots) ? store.bots : [];

  /* 角色名 → 契约。同名角色在多个模板里出现时，后者不覆盖前者
     （契约是数据，冲突就该人来定，不该由脚本猜）。 */
  const byRole = new Map();
  for (const t of tpls) {
    if (only && String(t.id) !== String(only)) continue;
    for (const r of Array.isArray(t.roles) ? t.roles : []) {
      const name = String((r && r.name) || "").trim();
      if (!name || !r.deliverable) continue;
      if (byRole.has(name)) continue;
      byRole.set(name, { template: String(t.id), deliverable: r.deliverable });
    }
  }
  if (!byRole.size) {
    console.log("模板里没有带 deliverable 的角色，什么都没做。");
    return 0;
  }

  const plan = [];
  for (const b of bots) {
    if (!b || !b.id) continue;
    if (onlyBots.length && onlyBots.indexOf(b.id) < 0) continue;
    if (b.deliverable && (b.deliverable.dir || b.deliverable.path)) continue;
    const keys = [String(b.name || "").trim(), String(b.job || "").trim()];
    const hit = keys.map((k) => byRole.get(k)).find(Boolean);
    if (!hit) continue;
    plan.push({ bot_id: b.id, name: b.name, job: b.job, from: hit.template, deliverable: hit.deliverable });
  }

  if (!plan.length) {
    console.log("没有需要回填的 Bot（都有契约，或角色名对不上模板）。");
    return 0;
  }
  for (const p of plan) {
    console.log(
      ["补", p.bot_id, p.name || p.job, "←", p.from,
        JSON.stringify(p.deliverable)].join(" "),
    );
  }
  if (!apply) {
    console.log("\ndry-run：加 --apply 才会写盘（写前自动备份）。");
    return 0;
  }

  const backupDir = path.join(dataRoot, "desktop", "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupDir, "bots.json.pre-deliverable-backfill-" + stamp);
  fs.copyFileSync(botsPath, backup);

  const byId = new Map(plan.map((p) => [p.bot_id, p.deliverable]));
  for (const b of bots) {
    const d = byId.get(b.id);
    if (!d) continue;
    b.deliverable = Object.assign({}, d);
    b.updated_at = new Date().toISOString();
  }
  fs.writeFileSync(botsPath, JSON.stringify(store, null, 2) + "\n", "utf8");
  console.log("\n已写入 " + plan.length + " 个 Bot；备份：" + backup);
  return 0;
}

process.exit(main());
