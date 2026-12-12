#!/usr/bin/env node
"use strict";

/**
 * Harness 体检：先保证「底座是完整的」，再谈自迭代。
 * 只读检查，不改任何文件。
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const H = path.join(ROOT, "harness");
const REQUIRED = [
  "README.md",
  "AGENTS.md",
  "me.md",
  "voice.md",
  "taste.md",
  "facts.md",
  "decisions.md",
  "inbox.md",
];
const MAX_LINES = 80;

function lines(file) {
  return fs.readFileSync(file, "utf8").split("\n").length;
}

function jsonl(file) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function main() {
  const pass = [];
  const fail = [];
  const check = (ok, msg) => (ok ? pass : fail).push(msg);

  for (const name of REQUIRED) {
    const file = path.join(H, name);
    const exists = fs.existsSync(file);
    check(exists, `存在 ${name}`);
    if (!exists) continue;
    check(fs.statSync(file).size > 0, `${name} 非空`);
    const n = lines(file);
    check(n <= MAX_LINES, `${name} 不超过 ${MAX_LINES} 行（${n}）`);
  }

  const casesFile = path.join(H, "evals", "wechat", "cases.jsonl");
  const heldFile = path.join(H, "evals", "wechat", "heldback.jsonl");
  check(fs.existsSync(casesFile), "存在公开题库");
  check(fs.existsSync(heldFile), "存在封存题库");

  let cases = [];
  let held = [];
  try {
    cases = jsonl(casesFile);
    held = jsonl(heldFile);
  } catch (err) {
    fail.push(`题库 JSONL 解析失败：${err.message}`);
  }

  check(cases.length === 20, `公开题 20 条（${cases.length}）`);
  check(held.length === 5, `封存题 5 条（${held.length}）`);

  const ids = [...cases, ...held].map((c) => c.id);
  check(new Set(ids).size === ids.length, "case id 不重复");
  check(cases.every((c) => c.id && c.expect && Array.isArray(c.expect.has)), "公开题字段完整");
  check(held.every((c) => c.id && c.expect && Array.isArray(c.expect.has)), "封存题字段完整");
  const caseIds = new Set(cases.map((c) => c.id));
  check(held.every((c) => !caseIds.has(c.id)), "封存题不在公开题里");

  const briefsFile = path.join(H, "evals", "wechat", "briefs.jsonl");
  check(fs.existsSync(briefsFile), "存在 H2 briefs.jsonl");
  let briefs = [];
  try {
    briefs = fs.existsSync(briefsFile) ? jsonl(briefsFile) : [];
  } catch (err) {
    fail.push(`briefs.jsonl 解析失败：${err.message}`);
  }
  check(briefs.length === 20, `H2 brief 20 条（${briefs.length}）`);
  check(new Set(briefs.map((b) => b.id)).size === briefs.length, "H2 brief id 不重复");
  check(briefs.every((b) => b.id && Array.isArray(b.facts) && b.done), "H2 brief 字段完整");

  const graderFile = path.join(H, "evals", "wechat", "grader.js");
  check(fs.existsSync(graderFile), "存在 harness grader");
  if (fs.existsSync(graderFile)) {
    const g = fs.readFileSync(graderFile, "utf8");
    check(g.includes("numbers_drift"), "grader 有数字漂移 blocker");
    check(g.includes("hasWideAbChoice"), "grader 有放宽 A/B");
  }

  const baseFile = path.join(H, "evals", "wechat", "baseline.json");
  check(fs.existsSync(baseFile), "存在 baseline.json");
  if (fs.existsSync(baseFile)) {
    try {
      const base = JSON.parse(fs.readFileSync(baseFile, "utf8"));
      check(base.public_total === 20, `baseline public_total=20（${base.public_total}）`);
      check(base.heldback_total === 5, `baseline heldback_total=5（${base.heldback_total}）`);
      check(typeof base.public_pass_rate === "number", "baseline 有 public_pass_rate");
      check(typeof base.heldback_pass_rate === "number", "baseline 有 heldback_pass_rate");
    } catch (err) {
      fail.push(`baseline.json 解析失败：${err.message}`);
    }
  }

  check(fs.existsSync(path.join(H, "proposals")), "存在 proposals/ 目录");
  check(fs.existsSync(path.join(H, "reports")), "存在 reports/ 目录");
  check(!fs.existsSync(path.join(H, "evals", "wechat", "cases.optimized.jsonl")), "没有偷偷生成第二套公开题");

  for (const msg of pass) console.log("  ✓ " + msg);
  for (const msg of fail) console.log("  ✗ " + msg);
  console.log(`\nPASS=${pass.length} FAIL=${fail.length}`);
  process.exit(fail.length === 0 ? 0 : 1);
}

main();
