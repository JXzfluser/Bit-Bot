#!/usr/bin/env node
"use strict";

/**
 * 把 12 月排期（或任何同格式的排期表）导进选题池。
 *
 * 只做一件事：读 markdown 表格里「日期 | 标题 | 类型 | … | 证据要求」的行，
 * 逐条 addTopic。没有证据列的题一律 ready=false —— 排期里写了标题不等于能写。
 *
 *   node scripts/wx_import_plan.js --plan docs/wechat-content/2026-12-content-plan.md
 *   node scripts/wx_import_plan.js --plan … --dry-run
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline"));

function argMap(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const n = argv[i + 1];
    if (n === undefined || n.startsWith("--")) out[k] = true;
    else { out[k] = n; i += 1; }
  }
  return out;
}

const KINDS = ["实测", "结果拆解", "判断复盘", "互动"];

function parsePlan(md) {
  const rows = [];
  for (const line of String(md).split(/\r?\n/)) {
    if (!/^\|\s*W\d/.test(line)) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    const [week, date, title, kind] = cells;
    const evidence = cells[cells.length - 1] || "";
    rows.push({ week, date, title, kind, evidence });
  }
  return rows;
}

function main() {
  const a = argMap(process.argv.slice(2));
  const planFile = a.plan || path.join(REPO, "docs/wechat-content/2026-12-content-plan.md");
  if (!fs.existsSync(planFile)) {
    console.error("✗ 排期文件不存在：" + planFile);
    process.exitCode = 1;
    return;
  }
  const rows = parsePlan(fs.readFileSync(planFile, "utf8"));
  if (!rows.length) {
    console.error("✗ 没有解析到排期行（期望以 `| W1` 开头的表格行）");
    process.exitCode = 1;
    return;
  }
  if (a["dry-run"]) {
    process.stdout.write(JSON.stringify(rows, null, 2) + "\n");
    process.stdout.write(`解析到 ${rows.length} 条，干跑未写入\n`);
    return;
  }
  const pipe = createWechatPipeline({ dataRoot: process.env.BITBOT_DATA_ROOT || path.join(REPO, "data") });
  const existing = new Set(pipe.rankTopics().map((t) => t.title));
  let added = 0;
  for (const r of rows) {
    if (existing.has(r.title)) continue;
    /* 排期表里的「证据要求」是要求，不是证据。只有当它写的是实际可回链的路径/链接，
       才算有证据；否则 ready=false，等情报侦察员补。 */
    const evidence = /^https?:\/\/|^docs\/|^data\//.test(r.evidence) ? r.evidence : "";
    pipe.addTopic({
      title: r.title,
      kind: KINDS.includes(r.kind) ? r.kind : "",
      evidence,
      heat: 0,
      note: `${r.week} ${r.date}｜证据要求：${r.evidence}`,
    });
    added += 1;
  }
  process.stdout.write(JSON.stringify({ plan: planFile, rows: rows.length, added, skipped: rows.length - added }, null, 2) + "\n");
}

main();
