#!/usr/bin/env node
"use strict";

/**
 * 门禁覆盖的棘轮（ratchet）。
 *
 * 问题：这仓里有 220 个 `scripts/prove_*.js|.mjs`，但 `scripts/gate.js`
 * 只登记了二十几条、CI 只跑十几条。剩下的既不在门禁里也不在 CI 里 ——
 * 它们会一直绿（因为没人跑），也会一直烂（因为没人发现）。数字本身不会
 * 自己变好，但至少**不能再变坏**：这份门禁只保证一件事 ——
 *
 *   新加的 prove_* 必须被登记（gate.js 或 moon-ci），
 *   否则就必须在 `scripts/gate_skip.json` 的 grandfathered 名单里
 *   显式承认「这条现在没人跑」，并写明为什么。
 *
 * 它不假装 184 条历史欠账已经解决：那些条目躺在 grandfathered 里，数量
 * 只会减少（新登记时这道门会要求把对应条目删掉）。
 *
 *   GR1 每个 prove_* 脚本都有归属（登记 / CI / 认账）
 *   GR2 认账名单里没有已失效的条目（已登记或文件已删）
 *   GR3 每个 exempt 条目都有非空理由
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SCRIPTS = path.join(ROOT, "scripts");
const GATE = path.join(SCRIPTS, "gate.js");
const CI = path.join(ROOT, ".github", "workflows", "moon-ci.yml");
const SKIP = path.join(SCRIPTS, "gate_skip.json");

function proveFiles() {
  return fs
    .readdirSync(SCRIPTS)
    .filter((f) => /^prove_.+\.(js|mjs)$/.test(f))
    .sort();
}

function gateNames() {
  const src = fs.readFileSync(GATE, "utf8");
  const names = new Set();
  for (const m of src.matchAll(/^\s{2}(prove_[a-z0-9_]+):\s*"([^"]+)"/gm)) names.add(m[1]);
  return names;
}

function ciNames() {
  const src = fs.readFileSync(CI, "utf8");
  const names = new Set();
  for (const m of src.matchAll(/node\s+scripts\/(prove_[a-z0-9_]+)\.(?:js|mjs)/g)) names.add(m[1]);
  return names;
}

function readSkip() {
  if (!fs.existsSync(SKIP)) return { grandfathered: [], exempt: {} };
  const doc = JSON.parse(fs.readFileSync(SKIP, "utf8"));
  return {
    grandfathered: Array.isArray(doc.grandfathered) ? doc.grandfathered : [],
    exempt: doc.exempt && typeof doc.exempt === "object" ? doc.exempt : {},
  };
}

function main() {
  const failures = [];
  const files = proveFiles();
  const byName = new Map(files.map((f) => [f.replace(/\.(js|mjs)$/, ""), f]));
  const gate = gateNames();
  const ci = ciNames();
  const skip = readSkip();
  const grand = new Set(skip.grandfathered);
  const exempt = skip.exempt;

  const covered = (name) => gate.has(name) || ci.has(name);

  // GR1
  const unowned = [];
  for (const name of byName.keys()) {
    if (covered(name)) continue;
    if (grand.has(name) || Object.prototype.hasOwnProperty.call(exempt, name)) continue;
    unowned.push(name);
  }
  if (unowned.length) {
    failures.push(
      "GR1 有 " +
        unowned.length +
        " 条 prove_* 既没进门禁/CI，也没在 gate_skip.json 里认账：\n    " +
        unowned.slice(0, 40).join("\n    ") +
        (unowned.length > 40 ? "\n    …还有 " + (unowned.length - 40) + " 条" : ""),
    );
  }

  // GR2
  for (const name of grand) {
    if (!byName.has(name)) {
      failures.push("GR2 grandfathered 里的 " + name + " 已经不存在了（文件删了就把这条删掉）");
      continue;
    }
    if (covered(name)) {
      failures.push("GR2 grandfathered 里的 " + name + " 已经登记进 gate/CI（把这条从名单里删掉）");
    }
  }

  // GR3
  for (const [name, reason] of Object.entries(exempt)) {
    if (!byName.has(name)) failures.push("GR3 exempt 里的 " + name + " 已经不存在了");
    else if (!String(reason || "").trim()) failures.push("GR3 exempt 里的 " + name + " 没写理由");
  }

  const inGate = [...byName.keys()].filter((n) => gate.has(n)).length;
  const inCi = [...byName.keys()].filter((n) => !gate.has(n) && ci.has(n)).length;
  const grandCount = [...byName.keys()].filter((n) => !covered(n) && grand.has(n)).length;
  const exemptCount = [...byName.keys()].filter((n) => !covered(n) && !grand.has(n) && Object.prototype.hasOwnProperty.call(exempt, n)).length;
  console.log(
    "prove_gate_ratchet: " +
      byName.size +
      " 条 prove_* — 门禁 " +
      inGate +
      " · 仅 CI " +
      inCi +
      " · 认账 " +
      grandCount +
      " · 豁免 " +
      exemptCount,
  );
  if (failures.length) {
    console.error("\nFAIL (" + failures.length + "):");
    for (const f of failures) console.error("  - " + f);
    return 1;
  }
  console.log("GR1 每条 prove_* 都有归属              OK");
  console.log("GR2 认账名单没有失效条目                OK");
  console.log("GR3 豁免都有理由                        OK");
  return 0;
}

process.exit(main());
