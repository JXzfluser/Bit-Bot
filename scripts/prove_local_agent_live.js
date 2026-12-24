#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_live.js — 外援「跑着的时候就能看见步骤」门禁（第 339 轮）。
 *
 * 用户原话：「为什么总感觉这个项目跟主流的 agent 体验不一样呢？」
 * 主流 Agent 边跑边刷工具步骤；我们此前只在回合结束后才有工作过程面板。
 *
 * LV-01 单条 tool.start 事件能投成一条步骤（名字/状态/摘要都在）。
 * LV-02 tool.end 也能投（没有配对 start 时同样出一步，状态如实）。
 * LV-03 会话 id 一路带到广播里（渲染层才能只画当前会话）。
 * LV-04 推送有硬上限：病态回合刷 100 条也只推 MAX_PUSH 条。
 * LV-05 broadcast 抛异常不拦执行（展示链路坏了不能拖死回合）。
 * LV-06 非步骤事件（正文 delta）不推，避免把每个字都变成一步。
 */

const live = require("../hosts/shared/local_agent/live_step");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

console.log("prove_local_agent_live");

/* LV-01 —— tool.start 投成一步 */
const s1 = live.stepOf({ type: "tool.start", name: "write", inputSummary: "stop-e2e.txt" });
check(!!s1 && s1.name === "write" && s1.status === "pending", "LV-01 tool.start 投成一条 pending 步骤", JSON.stringify(s1));
check(!!s1 && /stop-e2e\.txt/.test(s1.summary), "LV-01 步骤摘要带上输入（用户能看懂它在写哪个文件）", JSON.stringify(s1));

/* LV-02 —— tool.end（没有配对 start）也出一步，状态如实 */
const s2 = live.stepOf({ type: "tool.end", name: "bash", status: "fail", outputSummary: "exit 1" });
check(!!s2 && s2.name === "bash" && s2.status === "fail", "LV-02 tool.end 状态如实（失败就是失败）", JSON.stringify(s2));

/* LV-03 —— sessionId 带到广播里 */
const got = [];
const sink1 = live.sink((channel, payload) => got.push({ channel, payload }), "sess-live-1");
sink1({ type: "tool.start", name: "write", inputSummary: "a.txt" });
check(got.length === 1 && got[0].channel === "bitbot:localAgent:step", "LV-03 推送走 bitbot:localAgent:step 通道", JSON.stringify(got.map((g) => g.channel)));
check(!!got[0] && got[0].payload.sessionId === "sess-live-1", "LV-03 会话 id 一路带到渲染层", JSON.stringify(got[0] && got[0].payload));
check(!!got[0] && got[0].payload.n === 1, "LV-03 步骤序号从 1 起", JSON.stringify(got[0] && got[0].payload.n));

/* LV-04 —— 硬上限 */
let pushed = 0;
const sink2 = live.sink(() => { pushed++; }, "sess-live-2");
for (let i = 0; i < 100; i++) sink2({ type: "tool.start", name: "read", inputSummary: "f" + i });
check(pushed === live.MAX_PUSH, "LV-04 病态回合只推 " + live.MAX_PUSH + " 条（不刷爆渲染层）", "实际推了 " + pushed);

/* LV-05 —— broadcast 抛异常不冒泡 */
let threw = false;
const sink3 = live.sink(() => { throw new Error("renderer gone"); }, "sess-live-3");
try { sink3({ type: "tool.start", name: "write", inputSummary: "x" }); } catch (_) { threw = true; }
check(!threw, "LV-05 推送失败不冒泡（展示链路坏了不拖死回合）", "异常冒出来了");

/* LV-06 —— 正文 delta 不投成步骤 */
const got4 = [];
const sink4 = live.sink((c, p) => got4.push(p), "sess-live-4");
sink4({ type: "text.delta", text: "先写一个文件再说" });
check(got4.length === 0, "LV-06 正文 delta 不变成步骤（只有工具/计划才算步骤）", JSON.stringify(got4));

console.log("\nprove_local_agent_live: " + (fail ? "FAIL" : "PASS") + " — " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
