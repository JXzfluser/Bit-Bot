#!/usr/bin/env node
"use strict";

/**
 * matrix_ratchet — 全量矩阵的「旧红不挡、新红必挡」棘轮
 *
 * 缘起：`Desktop Parity Matrix` 第一次完整跑完是 PASS=1259 FAIL=107。
 * 这 107 条里只有 6 条登记在 known_red_ledger，其余 101 条是长期没人跑的旧债；
 * 继续让它们阻塞每个 PR，等于全仓冻结。这里把「当前失败集合」当高水位：
 *   · 失败项在基线里 → 允许（旧红，仍逐条打印）；
 *   · 出现基线外的新红 → 退出码 1，PR 不放行；
 *   · 基线里的项被修掉 → 只报告，不要求同步改基线（下次重锚时删）。
 *
 * 输入格式两种都吃：
 *   1) 矩阵自己的 /tmp/gate-red-lines.txt：`层\t标题 — 详情`
 *   2) CI artifact 的 parity-matrix.log：`  ✗ 标题 — 详情`
 * 比对粒度是「门 + 锚点标题」：详情里的路径、计数、耗时全部丢掉，避免今天 429、
 * 明天 14/1 把同一条红认成新红。新增一个锚点会得到新 key，照样会被拦住。
 *
 * 用法：
 *   node scripts/matrix_ratchet.js /tmp/gate-red-lines.txt scripts/matrix_known_red.json
 */

const fs = require("fs");
const path = require("path");

const currentFile = process.argv[2] || "/tmp/gate-red-lines.txt";
const baselineFile = process.argv[3] || path.join(__dirname, "matrix_known_red.json");

function keyOf(raw) {
  let s = String(raw).replace(/\x1b\[[0-9;]*m/g, "").trim();
  if (!s) return "";
  const tab = s.indexOf("\t");
  if (tab >= 0) s = s.slice(tab + 1);
  s = s.replace(/^✗\s*/, "").trim();
  s = s.split(" — ")[0];
  // 从第一条「证据尾巴」起整段砍掉：`（见 /tmp/...）` 或 `（rc=5 ；见 /tmp/...）`。
  // 不能剥掉所有括号 —— `G-108 ...（RU-00）` 里的锚点正是要比对的粒度；
  // 也不能用 `[^（）]*` 做尾匹配 —— 证据里常嵌 `（会弹欢迎页）`，一嵌套就匹配不到，
  // 同一扇门会因为详情文字变化被误判成「新红」。
  const ev = s.search(/（(?:rc=\d+\s*[；;]\s*)?见\s/);
  if (ev >= 0) s = s.slice(0, ev);
  s = s.replace(/\s*红\s*$/, "").trim();
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

function readKeys(file) {
  if (!fs.existsSync(file)) return null;
  if (file.endsWith(".json")) {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    return new Set((doc.keys || []).map(keyOf).filter(Boolean));
  }
  return new Set(
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .map(keyOf)
      .filter(Boolean),
  );
}

const current = readKeys(currentFile);
if (!current) {
  console.error(`matrix_ratchet: 找不到本轮红日志 ${currentFile}`);
  process.exit(2);
}
const baseline = readKeys(baselineFile);
if (!baseline) {
  console.error(`matrix_ratchet: 找不到基线 ${baselineFile}`);
  process.exit(2);
}

const fresh = [...current].filter((k) => !baseline.has(k)).sort();
const fixed = [...baseline].filter((k) => !current.has(k)).sort();

console.log(`matrix_ratchet: 本轮红 ${current.size} 条 / 基线 ${baseline.size} 条`);
if (fixed.length) {
  console.log(`  已修掉 ${fixed.length} 条（可从基线删除，不强制）：`);
  fixed.slice(0, 10).forEach((k) => console.log(`    - ${k}`));
  if (fixed.length > 10) console.log(`    … 另 ${fixed.length - 10} 条`);
}
if (fresh.length) {
  console.error(`  ✗ 新红 ${fresh.length} 条（不在基线里，必须当轮修）：`);
  fresh.forEach((k) => console.error(`    + ${k}`));
  process.exit(1);
}
console.log("  ✓ 没有基线外的新红：旧红不挡 PR，新红仍会被拦");
