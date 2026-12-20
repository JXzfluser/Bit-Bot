#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_runner.js — 第 226 轮：本地 Agent 事件归一化 + runner 编排契约（切片 B1）。
 *
 * RN-01 模块边界：纯模块不写盘、不联网、不 spawn、不依赖 Electron。
 * RN-02 事件归一：未知类型/非对象丢弃；非法枚举回落默认值。
 * RN-03 正文聚合：text.delta 拼接；finished.finalText 优先覆盖流式拼接。
 * RN-04 工作过程：tool.start 待配对，tool.end 置 ok/fail；plan.update 步骤入列。
 * RN-05 文件变更：按路径去重，后者覆盖 kind/diff。
 * RN-06 权限请求：按 id 去重；非法 options 回落默认两档。
 * RN-07 finished 归位：exitCode / engineSessionId / usage 聚合。
 * RN-08 runner 守卫：host 记录 / 非法规格 / 空 prompt / 缺 adapter 均拒绝并给人话。
 * RN-09 成功闭环：fake adapter 事件流 → ok=true，正文/文件/步骤/权限齐全。
 * RN-10 超时竞态：adapter 超时至点未返回 → timeout 拒绝。
 * RN-11 adapter 抛错 → adapter_error。
 * RN-12 失败归位：exitCode 非 0 / run.error 事件 → ok=false，error 归位。
 */

const fs = require("fs");
const path = require("path");
const events = require("../hosts/shared/local_agent/events");
const runner = require("../hosts/shared/local_agent/runner");
const bot = require("../hosts/shared/local_agent_bot");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

/* RN-01 模块边界 */
for (const mod of ["events.js", "runner.js"]) {
  const src = read("hosts/shared/local_agent/" + mod);
  check(
    !/writeFile|readFileSync|readdirSync|fetch\(|https?\.request|spawnSync|execSync|spawn\(|require\(["']electron/.test(src),
    `RN-01 ${mod} 不写盘/不联网/不 spawn/不依赖 Electron`,
    src.slice(0, 160),
  );
}

/* RN-02 事件归一 */
check(events.normalizeEvent(null, 0) === null, "RN-02 null 记录丢弃");
check(events.normalizeEvent([], 0) === null, "RN-02 数组记录丢弃");
check(events.normalizeEvent({ type: "bogus" }, 0) === null, "RN-02 未知类型丢弃");
const fell = events.normalizeEvent({ type: "file.change", kind: "chmod" }, 5);
check(fell.kind === "edit", "RN-02 file.change 非法 kind 回落 edit", fell);
const toolEnd = events.normalizeEvent({ type: "tool.end", status: "broken" }, 6);
check(toolEnd.status === "fail", "RN-02 tool.end 非法 status 回落 fail", toolEnd);

/* RN-03 正文聚合 */
const a3 = events.aggregate([
  { type: "text.delta", text: "先写" },
  { type: "text.delta", text: "正文" },
  { type: "run.finished", finalText: "最终定稿", exitCode: 0 },
]);
check(a3.finalText === "最终定稿", "RN-03 finished.finalText 优先覆盖", a3.finalText);
const a3b = events.aggregate([{ type: "text.delta", text: "流式" }, { type: "text.delta", text: "拼接" }]);
check(a3b.finalText === "流式拼接", "RN-03 无 finished 时取 delta 拼接", a3b.finalText);

/* RN-04 工作过程 */
const a4 = events.aggregate([
  { type: "tool.start", name: "bash", inputSummary: "npm test" },
  { type: "plan.update", items: [{ text: "拆任务包", state: "todo" }] },
  { type: "tool.end", name: "bash", status: "ok", outputSummary: "460 passed" },
]);
const bashStep = a4.worklog.find((s) => s.kind === "tool" && s.name === "bash");
check(bashStep && bashStep.status === "ok" && bashStep.summary === "460 passed", "RN-04 tool 步骤配对置 ok", bashStep);
const planStep = a4.worklog.find((s) => s.kind === "plan");
check(planStep && planStep.name === "拆任务包" && planStep.status === "todo", "RN-04 plan 步骤入列", planStep);

/* RN-05 文件变更 */
const a5 = events.aggregate([
  { type: "file.change", path: "hosts/shared/a.js", kind: "add", diff: "+12" },
  { type: "file.change", path: "hosts/shared/a.js", kind: "edit", diff: "+12 −3" },
  { type: "file.change", path: "hosts/shared/b.js", kind: "delete" },
]);
check(a5.changedFiles.length === 2, "RN-05 文件变更按路径去重", a5.changedFiles);
const fa = a5.changedFiles.find((f) => f.path.endsWith("a.js"));
check(fa.kind === "edit" && fa.diff === "+12 −3", "RN-05 后者覆盖前者 kind/diff", fa);

/* RN-06 权限请求 */
const a6 = events.aggregate([
  { type: "permission.request", id: "p1", tool: "bash", command: "npm install", scope: "workspace", options: ["allow_once", "hack"] },
  { type: "permission.request", id: "p1", tool: "bash", command: "重复", scope: "workspace" },
  { type: "permission.request", id: "p3", tool: "bash", command: "curl x", scope: "network", options: ["hack", "x"] },
]);
check(a6.permissionRequests.length === 2, "RN-06 权限请求按 id 去重", a6.permissionRequests);
check(JSON.stringify(a6.permissionRequests[0].options) === JSON.stringify(["allow_once"]), "RN-06 保留合法 options", a6.permissionRequests[0].options);
const p3 = a6.permissionRequests.find((r) => r.id === "p3");
check(JSON.stringify(p3.options) === JSON.stringify(["allow_once", "deny"]), "RN-06 全非法 options 回落默认", p3.options);

/* RN-07 finished 归位 */
const a7 = events.aggregate([
  { type: "run.finished", exitCode: 0, engineSessionId: "sess-9", usage: { tokens: 1234, costUsd: 0.02 } },
]);
check(a7.exitCode === 0 && a7.engineSessionId === "sess-9", "RN-07 exitCode/会话 id 归位", a7);
check(a7.usage.tokens === 1234 && a7.usage.costUsd === 0.02, "RN-07 usage 归位", a7.usage);

/* RN-08 runner 守卫 */
async function main() {
const hostBot = { id: "b-host", name: "主理人", job: "写稿" };
const r8a = await runner.runLocalAgent({ record: hostBot, prompt: "写稿", adapter: () => ({ events: [] }) });
check(r8a.ok === false && r8a.error.code === "host_record", "RN-08 host 记录拒绝", r8a.error);

const badBot = { kind: "local_agent", engine: "unknown-x" };
const r8b = await runner.runLocalAgent({ record: badBot, prompt: "改代码", adapter: () => ({ events: [] }) });
check(r8b.ok === false && r8b.error.code === "invalid_spec", "RN-08 非法规格拒绝", r8b.error);

const r8c = await runner.runLocalAgent({ record: { kind: "local_agent", engine: "pi" }, prompt: "   ", adapter: () => ({ events: [] }) });
check(r8c.ok === false && r8c.error.code === "empty_prompt", "RN-08 空 prompt 拒绝", r8c.error);

const r8d = await runner.runLocalAgent({ record: { kind: "local_agent", engine: "pi" }, prompt: "改代码" });
check(r8d.ok === false && r8d.error.code === "no_adapter", "RN-08 缺 adapter 拒绝", r8d.error);

/* RN-09 成功闭环（fake adapter） */
const fakeAdapter = () => ({
  events: [
    { type: "run.started", engine: "pi", cwd: "/repo", model: "project" },
    { type: "text.delta", text: "方案已" },
    { type: "tool.start", name: "read", inputSummary: "读 AGENTS.md" },
    { type: "tool.end", name: "read", status: "ok", outputSummary: "红线已读" },
    { type: "file.change", path: "hosts/shared/c.js", kind: "edit", diff: "+8 −1" },
    { type: "permission.request", id: "p2", tool: "bash", command: "npm test", scope: "workspace", options: ["allow_once"] },
    { type: "run.finished", exitCode: 0, finalText: "方案已完成", engineSessionId: "sess-1", usage: { tokens: 500 } },
  ],
});
const r9 = await runner.runLocalAgent({
  record: { kind: "local_agent", engine: "pi" },
  prompt: "按 AGENTS.md 改本仓",
  adapter: fakeAdapter,
});
check(r9.ok === true, "RN-09 成功闭环 ok=true", r9.error);
check(r9.finalText === "方案已完成", "RN-09 正文归位", r9.finalText);
check(r9.changedFiles.length === 1 && r9.changedFiles[0].path.endsWith("c.js"), "RN-09 文件卡归位", r9.changedFiles);
check(r9.worklog.some((s) => s.kind === "tool" && s.status === "ok"), "RN-09 工作过程归位", r9.worklog);
check(r9.permissionRequests.length === 1 && r9.permissionRequests[0].command === "npm test", "RN-09 审批卡归位", r9.permissionRequests);
check(r9.engineSessionId === "sess-1" && r9.usage.tokens === 500, "RN-09 会话/用量归位", r9);

/* RN-10 超时竞态 */
const slowAdapter = () => new Promise((resolve) => setTimeout(() => resolve({ events: [] }), 60));
const r10 = await runner.runLocalAgent({
  record: { kind: "local_agent", engine: "pi" },
  prompt: "慢任务",
  adapter: slowAdapter,
  timeoutMs: 20,
});
check(r10.ok === false && r10.error.code === "timeout", "RN-10 超时按 timeout 中止", r10.error);

/* RN-11 adapter 抛错 */
const throwAdapter = () => { throw new Error("boom"); };
const r11 = await runner.runLocalAgent({
  record: { kind: "local_agent", engine: "pi" },
  prompt: "出错任务",
  adapter: throwAdapter,
});
check(r11.ok === false && r11.error.code === "adapter_error" && /boom/.test(r11.error.message), "RN-11 adapter 抛错归位", r11.error);

/* RN-12 失败归位 */
const failAdapter = () => ({ events: [{ type: "run.error", code: "not_installed", message: "pi 未安装" }] });
const r12 = await runner.runLocalAgent({
  record: { kind: "local_agent", engine: "pi" },
  prompt: "失败任务",
  adapter: failAdapter,
});
check(r12.ok === false && r12.error.code === "not_installed", "RN-12 run.error 事件归位", r12.error);

const nonzeroAdapter = () => ({ exitCode: 2, events: [{ type: "run.finished", exitCode: 2 }] });
const r12b = await runner.runLocalAgent({
  record: { kind: "local_agent", engine: "codex" },
  prompt: "非零退出",
  adapter: nonzeroAdapter,
});
check(r12b.ok === false && r12b.exitCode === 2, "RN-12 exitCode 非 0 判失败", r12b);
}

main().then(
  () => {
    console.log(`\nprove_local_agent_runner: ${pass} pass, ${fail} fail`);
    process.exit(fail ? 1 : 0);
  },
  (err) => { console.error(err); process.exit(1); },
);
