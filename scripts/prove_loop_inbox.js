#!/usr/bin/env node
"use strict";

/**
 * prove_loop_inbox.js — LOOP 收件箱 / 人审审批（第 345 轮）。
 *
 * 走的是真链路：inbox_service → runner → run_store / requirements / decisions（全部落 tmp dataRoot）；
 * 界面那一段用「假 ipcMain + 真 ipc/index.js 装配器」验通道，再核对 preload 与运行时方法表。
 *
 * LI-01 起一条自检 run：停在 gate，需求 waiting，收件箱列出来（带步骤清单与产物）
 * LI-02 批准：流程跑完 done，需求 done，收件箱清零，归档文件真写出
 * LI-03 打回：回到上一步重跑 → **重新停在门口**（不自动批准、不判失败）→ 再批准才 done
 * LI-04 从某步重跑：从指定步骤往后跑，跑到 gate 停住等人；再批准 done
 * LI-05 错误如实回：坏动作 / run 不存在 / 不在等待 / 打回目标不存在 / 重跑步骤不存在 / 要模型的流程没接模型
 * LI-06 runner 语义：审批通道回 {decision:"wait"} → 停住（status=waiting，cursor 仍在 gate）
 * LI-07 IPC 域：ipc/index.js 自动装配出 3 个通道；list / start / answer 真通
 * LI-08 preload 面：loopInbox.list/answer/start 与岔路口表里的通道都在
 * LI-09 运行时方法：loop.inbox.list / loop.inbox.answer / loop.inbox.start 注册得上、真跑得通
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const runner = require("../hosts/shared/loop/runner");
const inbox = require("../hosts/shared/loop/inbox_service");
const { createRunStore } = require("../hosts/shared/loop/run_store");
const { decideToday } = require("../hosts/shared/loop/decisions");
const requirements = require("../hosts/shared/loop/requirements");

const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 500))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-inbox-" + tag + "-"));
}

async function main() {
  console.log("== LI-01 起一条自检 run ==");
  const dataRoot = tmpRoot("flow");
  const started = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "自检一次" });
  {
    check(started.ok && started.run.status === "waiting" && started.run.cursor === "accept", "LI-01 startLoopRun → 停在 gate accept", started.run && (started.run.status + "/" + started.run.cursor));
    check(started.requirement && started.requirement.state === "waiting" && started.requirement.currentRunId === started.run.id, "LI-01 需求跟着变 waiting，currentRunId 指向这条 run");
    check(fs.existsSync(path.join(dataRoot, "loops", "requirements.json")), "LI-01 需求落到 loops/requirements.json");
    const report = inbox.listInbox({ dataRoot });
    const it = report.items.find((x) => x.kind === "gate" && x.runId === started.run.id);
    check(report.ok && Boolean(it) && it.node === "accept" && it.requirementId === started.requirement.id, "LI-01 收件箱列出这条 gate（带需求 id）", JSON.stringify(it && it.node));
    check(it && Array.isArray(it.steps) && it.steps.length === 3 && it.steps.map((s) => s.id).join(",") === "report,accept,archive", "LI-01 gate 项带步骤清单（给「从某步重跑」用）", it && JSON.stringify(it.steps));
    check(it && Array.isArray(it.artifacts) && it.artifacts.length === 1 && fs.existsSync(it.artifacts[0].path), "LI-01 产物（自检报告）真写出，随决策项带出");
  }

  console.log("== LI-02 批准 ==");
  {
    const res = await inbox.answerGate({ dataRoot, runId: started.run.id, action: "approve", note: "看过，可以归档" });
    check(res.ok && res.status === "done" && res.run.nodes.archive.status === "done", "LI-02 批准后跑完 done", res.status + "/" + (res.run && res.run.error));
    check(res.requirement && res.requirement.state === "done" && res.requirement.artifacts.length === 2, "LI-02 需求变 done，产物累到 2 个", res.requirement && res.requirement.state);
    const archive = path.join(dataRoot, "loops", "work", started.requirement.id, "platform-check-archive.txt");
    check(fs.existsSync(archive), "LI-02 归档文件真写出", archive);
    check(inbox.listInbox({ dataRoot }).counts.total === 0, "LI-02 收件箱清零");
    const onDisk = createRunStore(dataRoot).load(started.run.id);
    check(onDisk && onDisk.status === "done" && onDisk.nodes.accept.status === "done", "LI-02 run 文件状态落盘为 done");
  }

  console.log("== LI-03 打回重做 ==");
  {
    const s2 = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "打回测试" });
    check(s2.ok && s2.run.status === "waiting", "LI-03 起第二条 run 停在 gate");
    const back = await inbox.answerGate({ dataRoot, runId: s2.run.id, action: "send_back", note: "报告重写" });
    check(back.ok && back.status === "waiting" && back.run.cursor === "accept", "LI-03 打回后重跑完**停回门口**（waiting，不自动放行）", back.status + "/" + (back.run && back.run.cursor));
    check(back.run.nodes.report.attempts === 2 && back.run.nodes.accept.status === "waiting" && back.run.nodes.accept.decisions === 1 && back.run.nodes.archive.status === "pending", "LI-03 真的回到上一步重跑（report×2 / 审批走了 1 个决定 / archive 未跑）", JSON.stringify({ r: back.run.nodes.report.attempts, a: back.run.nodes.accept.status, d: back.run.nodes.accept.decisions, ar: back.run.nodes.archive.status }));
    check(!back.run.error && back.requirement.state === "waiting", "LI-03 不判失败、需求仍是 waiting");
    const rep = inbox.listInbox({ dataRoot });
    check(rep.items.filter((x) => x.kind === "gate" && x.runId === s2.run.id).length === 1, "LI-03 打回后它还在「今天要你决定」里等人再看");
    const fin = await inbox.answerGate({ dataRoot, runId: s2.run.id, action: "approve" });
    check(fin.ok && fin.status === "done" && fin.requirement.state === "done", "LI-03 再批准才 done", fin.status);
  }

  console.log("== LI-04 从某步重跑 ==");
  {
    const s3 = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "重跑测试" });
    const re = await inbox.answerGate({ dataRoot, runId: s3.run.id, action: "rerun_from", node: "report" });
    check(re.ok && re.status === "waiting" && re.run.cursor === "accept", "LI-04 从 report 重跑 → 跑到 gate 停住等人", re.status + "/" + (re.run && re.run.cursor));
    check(re.run.nodes.report.attempts === 2 && re.run.nodes.accept.attempts === 2 && re.run.nodes.archive.status === "pending", "LI-04 report 真重跑了一次，后面的还没跑");
    const reGate = await inbox.answerGate({ dataRoot, runId: s3.run.id, action: "rerun_from", node: "accept" });
    check(reGate.ok && reGate.status === "waiting" && reGate.run.cursor === "accept", "LI-04 从 gate 自己重跑 → 仍停在门口（不偷偷放行）", reGate.status);
    const noNode = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "默认回上一步" });
    const reDef = await inbox.answerGate({ dataRoot, runId: noNode.run.id, action: "rerun_from" });
    check(reDef.ok && reDef.status === "waiting" && reDef.run.nodes.report.attempts === 2, "LI-04 不传步骤时默认从上一步重跑", reDef.status + "/" + (reDef.run && reDef.run.nodes.report.attempts));
    const fin = await inbox.answerGate({ dataRoot, runId: s3.run.id, action: "approve" });
    check(fin.ok && fin.status === "done", "LI-04 重跑后再批准 done");
  }

  console.log("== LI-05 错误如实回 ==");
  {
    const waitRun = (await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "错误路径" })).run;
    check((await inbox.answerGate({ dataRoot, runId: waitRun.id, action: "whatever" })).error === "bad_action", "LI-05 不认识的动作被拒（bad_action）");
    check((await inbox.answerGate({ dataRoot, runId: "lp-nope", action: "approve" })).error === "run_not_found", "LI-05 run 不存在如实回 run_not_found");
    check((await inbox.answerGate({ dataRoot, runId: waitRun.id, action: "approve", goto: "nope" })).ok === true, "LI-05 approve 时忽略 goto（不误用）");
    check((await inbox.answerGate({ dataRoot, runId: waitRun.id, action: "approve" })).error === "run_not_waiting", "LI-05 已经跑完的 run 再批准 → run_not_waiting");
    const w2 = (await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "打回目标错" })).run;
    check((await inbox.answerGate({ dataRoot, runId: w2.id, action: "send_back", goto: "nope" })).error === "bad_goto", "LI-05 打回目标不在流程里 → bad_goto");
    check((await inbox.answerGate({ dataRoot, runId: w2.id, action: "rerun_from", node: "nope" })).error === "bad_node", "LI-05 重跑步骤不存在 → bad_node");
    const w3 = (await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "模型流程" })).run;
    const wx = await inbox.startLoopRun({ dataRoot, loopId: "wechat-content", title: "公众号一篇" });
    check(wx.ok === false && wx.error === "model_turn_unavailable", "LI-05 要模型的流程没接 modelTurn → 如实回 model_turn_unavailable（不假装写成）", wx.error);
    const unknown = await inbox.startLoopRun({ dataRoot, loopId: "no-such-loop" });
    check(unknown.ok === false && unknown.error === "unknown_loop", "LI-05 不存在的流程 → unknown_loop");
    check(waitRun && w3, "LI-05 前置 run 都在");
  }

  console.log("== LI-06 runner：审批通道回 wait ==");
  {
    const def = {
      id: "wait-demo",
      title: "等一等示例",
      version: 1,
      nodes: [
        { id: "a", type: "script", title: "第一步", run: "s" },
        { id: "g", type: "human_gate", title: "人看", send_back: "a" },
        { id: "b", type: "script", title: "第二步", run: "s" },
      ],
    };
    let calls = 0;
    const st = await runner.startRun({ definition: def, executors: { scripts: { s: async () => ({ ok: true, text: "做了" }) }, agents: {} }, gate: async () => (++calls === 1 ? { decision: "wait" } : { decision: "approve" }) });
    check(st.status === "waiting" && st.cursor === "g" && st.nodes.b.attempts === 0, "LI-06 gate 回 wait → 停住，不往后跑", st.status + "/" + st.cursor);
    check(st.nodes.g.attempts === 1 && !st.error, "LI-06 不记成打回、也不记成失败（attempts=1，无 error）");
    const nxt = await runner.resumeRun({ state: st, definition: def, executors: { scripts: { s: async () => ({ ok: true, text: "做了" }) }, agents: {} }, gate: async () => ({ decision: "approve" }) });
    check(nxt.status === "done" && nxt.nodes.b.status === "done", "LI-06 wait 之后续批批准 → 正常跑完");
  }

  console.log("== LI-07 IPC 域 ==");
  {
    const handlers = {};
    const fakeIpc = { handle: (ch, fn) => { if (handlers[ch]) throw new Error("dup " + ch); handlers[ch] = fn; } };
    const ipcIndex = require("../hosts/desktop/ipc/index.js");
    const reg = ipcIndex.registerAll({ ipcMain: fakeIpc, dataRoot, repoRoot: REPO }, { only: ["loop_inbox.js"] });
    check(reg.includes("loop_inbox.js") && Object.keys(handlers).sort().join(",") === "bitbot:loop-inbox:answer,bitbot:loop-inbox:list,bitbot:loop-inbox:promote,bitbot:loop-inbox:start", "LI-07 装配器只装 loop_inbox，注册 4 个通道", Object.keys(handlers).join(","));
    const started2 = await handlers["bitbot:loop-inbox:start"](null, { loopId: "platform-check", title: "IPC 起一条" });
    check(started2.ok && started2.run.status === "waiting", "LI-07 IPC start → 停在 gate");
    const listed = await handlers["bitbot:loop-inbox:list"](null, {});
    check(listed.ok && listed.items.some((x) => x.runId === started2.run.id && x.kind === "gate"), "LI-07 IPC list 读得到这条 gate");
    const approved = await handlers["bitbot:loop-inbox:answer"](null, { runId: started2.run.id, action: "approve" });
    check(approved.ok && approved.status === "done", "LI-07 IPC answer approve → done");
    const listed2 = await handlers["bitbot:loop-inbox:list"](null, {});
    check(!listed2.items.some((x) => x.runId === started2.run.id), "LI-07 批准后 IPC list 不再列它");
  }

  console.log("== LI-08 preload 面 ==");
  {
    const pre = fs.readFileSync(path.join(REPO, "hosts", "desktop", "preload.js"), "utf8");
    check(/"bitbot:loop-inbox:list":\s*"loop\.inbox\.list"/.test(pre) && /"bitbot:loop-inbox:answer":\s*"loop\.inbox\.answer"/.test(pre) && /"bitbot:loop-inbox:start":\s*"loop\.inbox\.start"/.test(pre), "LI-08 岔路口表里有 3 条 loop-inbox 通道");
    check(/loopInbox:\s*\{[\s\S]{0,400}list:[\s\S]{0,200}answer:[\s\S]{0,200}start:/.test(pre), "LI-08 preload 暴露 loopInbox.list / answer / start");
  }

  console.log("== LI-09 运行时方法 ==");
  {
    const map = new Map();
    const methods = { set: (name, def) => map.set(name, def) };
    require("../hosts/shared/loop_methods.js").register(methods, dataRoot);
    check(["loop.inbox.list", "loop.inbox.answer", "loop.inbox.start"].every((k) => map.has(k)), "LI-09 三个运行时方法都注册上");
    check(map.get("loop.inbox.list").write === false && map.get("loop.inbox.answer").write === true && map.get("loop.inbox.start").write === true, "LI-09 只读 / 写 标记正确");
    const r1 = await map.get("loop.inbox.start").run({ loopId: "platform-check", title: "运行时起一条" });
    check(r1.ok && r1.run.status === "waiting", "LI-09 loop.inbox.start 真跑 → waiting");
    const r2 = await map.get("loop.inbox.list").run({});
    check(r2.ok && r2.items.some((x) => x.runId === r1.run.id), "LI-09 loop.inbox.list 读得到");
    const r3 = await map.get("loop.inbox.answer").run({ runId: r1.run.id, action: "approve" });
    check(r3.ok && r3.status === "done", "LI-09 loop.inbox.answer approve → done");
    const r4 = await map.get("loop.inbox.start").run({ loopId: "wechat-content", title: "远程要模型" });
    check(r4.ok === false && r4.error === "model_turn_unavailable", "LI-09 远程调要模型的流程 → 如实 model_turn_unavailable");
    const rs = fs.readFileSync(path.join(REPO, "hosts", "shared", "runtime_server.js"), "utf8");
    check(/require\("\.\/loop_methods"\)\.register\(methods, DATA_ROOT\)/.test(rs), "LI-09 runtime_server.js 一行注册了 loop_methods");
    const reqs = requirements.listRequirements(dataRoot);
    check(reqs.length >= 6 && decideToday({ dataRoot }).counts.gate >= 1, "LI-09 需求与收件箱读得到（需求 " + reqs.length + " 条）");
  }

  console.log(`\nprove_loop_inbox: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });