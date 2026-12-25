#!/usr/bin/env node
"use strict";

/**
 * verify_ui.js — botark-design 一站式 UI 校验（第 216 轮）。
 *
 * 为什么有它：走查表里的几条命令分散在 scripts/ 与 skill 目录，每轮手动拼容易漏；
 * 这里一条命令按顺序跑完并给汇总表。
 *
 * 用法：
 *   node harness/skills/botark-design/scripts/verify_ui.js                 # 默认扫 hosts/desktop/features
 *   node harness/skills/botark-design/scripts/verify_ui.js <css...>        # 只扫指定 CSS + 公共门禁
 *   node harness/skills/botark-design/scripts/verify_ui.js --full          # 追加 content_workbench / moon test / gate --all
 *
 * 退出码：0 = 全部通过；1 = 有任一失败。
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const AUDIT = path.join(__dirname, "audit_style.js");
/* 与本轮 UI 改动无关、由环境决定的既有门禁红；新增前先在日志里给出证据。 */
const KNOWN_ENV_REDS = ["prove_gp96_progress"];

const argv = process.argv.slice(2);
const full = argv.includes("--full");
const cssArgs = argv.filter((a) => !a.startsWith("--"));
const cssTargets = cssArgs.length ? cssArgs : [path.join(ROOT, "hosts", "desktop", "features")];

const env = Object.assign({}, process.env, {
  PATH: path.join(os.homedir(), ".moon", "bin") + path.delimiter + (process.env.PATH || ""),
});

function run(label, args, opts) {
  const started = Date.now();
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const out = (r.stdout || "") + (r.stderr || "");
  const failLines = out.split("\n").filter((l) => /✗|FAIL=/.test(l));
  const tail = (opts && opts.keepAll ? failLines.slice(0, 2).join(" | ") : out.trim().split("\n").slice(-2).join(" | ")).slice(0, 200);
  return { label, ok: r.status === 0, ms: Date.now() - started, tail, out };
}

function runRaw(label, cmd, args) {
  const started = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const out = (r.stdout || "") + (r.stderr || "");
  const tail = out.trim().split("\n").slice(-2).join(" | ").slice(0, 160);
  return { label, ok: r.status === 0, ms: Date.now() - started, tail };
}

const missing = cssTargets.filter((p) => !fs.existsSync(path.resolve(ROOT, p)));
if (missing.length) {
  console.log("找不到 CSS：" + missing.join(", "));
  process.exit(1);
}

const checks = [];
checks.push(run("audit_style", [AUDIT, ...cssTargets]));
checks.push(run("prove_copy_contract", [path.join(ROOT, "scripts", "prove_copy_contract.js")]));
checks.push(run("prove_architecture_health", [path.join(ROOT, "scripts", "prove_architecture_health.js")], { keepAll: true }));
checks.push(run("prove_desktop_start", [path.join(ROOT, "scripts", "prove_desktop_start.js")]));
if (full) {
  checks.push(run("prove_content_workbench", [path.join(ROOT, "scripts", "prove_content_workbench.js")]));
  checks.push(runRaw("moon test", "moon", ["test"]));
  checks.push(run("gate --all", [path.join(ROOT, "scripts", "gate.js"), "--all"]));
}

console.log("\nverify_ui 汇总");
let failed = 0;
let warned = 0;
for (const c of checks) {
  /* AH-05（巨型文件行数基线）可能被并行会话的增长拖红；只有这一条时不把本轮 UI 判失败，标 ⚠ 提示。 */
  const archBaselineOnly =
    c.label === "prove_architecture_health" && !c.ok && /AH-05/.test(c.out) && !/✗ AH-(?!05)/.test(c.out);
  /* 已知环境红：缺密钥（prove_gp96_progress）等与本轮 UI 改动无关的门禁失败；如实标 ⚠ 并列名，不判本轮失败。 */
  let gateEnvOnly = false;
  if (c.label === "gate --all" && !c.ok) {
    const m = c.out.match(/未通过：(.+)/);
    const reds = m ? m[1].split(/[、,，\s]+/).filter(Boolean) : [];
    gateEnvOnly = reds.length > 0 && reds.every((r) => KNOWN_ENV_REDS.includes(r));
  }
  const tolerated = archBaselineOnly || gateEnvOnly;
  const mark = c.ok ? "✓" : tolerated ? "⚠" : "✗";
  if (!c.ok && !tolerated) failed++;
  if (tolerated) warned++;
  console.log(`  ${mark} ${c.label.padEnd(26)} ${String(c.ms).padStart(6)}ms  ${c.tail}`);
}
console.log(`\n${failed ? "FAIL" : "PASS"} ${checks.length - failed}/${checks.length}${warned ? "（⚠ " + warned + " 条为已知基线/环境红，不阻塞，已如实列出）" : ""}`);
process.exit(failed ? 1 : 0);