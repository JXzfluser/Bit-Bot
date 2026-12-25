#!/usr/bin/env node
"use strict";

/**
 * prove_loop_nested.js — 嵌套审批（第 350 轮）：子流程停在人工审批时，审批冒泡到上层收件箱，批完自动接回上层。
 *
 * 第 348 轮加了 sub_loop，但子流程自己停在 gate 时只能报 `sub_loop_needs_approval` 失败 ——
 * 真实交付（LoopForge 的 sub-LOOP）里子流程一样可以有人工审批。这一轮把它接通：
 *   - 子 run 停在 gate → 上层 sub_loop 那一步回 {wait:true, waitFor:{kind:"sub_loop", runId}}，上层真停在那一步
 *     （status=waiting、cursor 留在这步、节点上记 waitFor），不记失败、不假装跑完；
 *   - 收件箱只出**子流程那张审批卡**（上层等子流程的 run 不算审批卡；卡上标 parentRunId 与「子流程」说明）；
 *   - 对上层 run 直接点批准 → 如实挡回 waiting_on_sub_loop（并指出该批哪条子 run）；
 *   - 子 run 批完（done）→ answerGate 自动把上层从 sub_loop 那步接回来（一层层往上，最多 4 层）；
 *     上层接着跑到自己的人工审批会停下（不越过人审、不直接 done）；
 *   - 打回子流程 = 子 run 重跑停回门口（还是同一条子 run，上层不另起）；打回/从某步重跑上层时
 *     sub_loop 那步重做 = 清掉 waitFor、起一条新的子 run；
 *   - 子流程批完后面那步失败 → 子 run failed、上层不被假装接回跑完，收件箱出子流程的失败卡。
 *   - 新增内置模板 stacked-gate（sub_loop platform-check → 人看 → 归档）。
 *
 * LN-01 起 stacked-gate：上层停住、waitFor 指向子 run、子 run 停在它自己的门
 * LN-02 收件箱：只出子流程那张审批卡（带 parentRunId / 子流程说明），上层不出现
 * LN-03 对上层 run 点批准 → waiting_on_sub_loop（指出子 run），上层状态没被动过
 * LN-04 批子流程 → 子 run done → 上层自动接回、停在自己的审批（不是 done）
 * LN-05 批上层自己的门 → 整条 done、归档脚本真写文件
 * LN-06 打回子流程 → 同一条子 run 重跑停回门口；上层仍等它；不另起子 run
 * LN-07 上层在自己的门打回 → sub_loop 那步重做 → 起一条新子 run；批新子 → 上层接回 → done
 * LN-08 三层嵌套（grand → stacked-gate → platform-check）：只出最里层卡；一层层批、一层层接回
 * LN-09 子流程后半段失败：子 run failed、上层停着不被假装接回、收件箱出子流程失败卡
 * LN-10 入口：内置 stacked-gate 可起且 needs 为空；上层套要模型的子流程 → needs=model
 * LN-11 走真 IPC（start → list → 对上层 answer 被挡 → 批子 → list 换成上层卡 → 批上层 → done）
 * LN-12 门禁已登记
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const inbox = require("../hosts/shared/loop/inbox_service");
const library = require("../hosts/shared/loop/library");
const templates = require("../hosts/shared/loop/templates");
const { createRunStore } = require("../hosts/shared/loop/run_store");

const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 500))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-nested-" + tag + "-"));
}

function fakeIpc(dataRoot) {
  const handlers = {};
  require("../hosts/desktop/ipc/index.js").registerAll({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dataRoot, repoRoot: REPO }, { only: ["loop_inbox.js"] });
  return handlers;
}

const gateCards = (rep) => (rep && Array.isArray(rep.items) ? rep.items : []).filter((x) => x && x.kind === "gate");

async function main() {
  console.log("== LN-01 起 stacked-gate：上层停在那一步等子流程 ===");
  {
    const dataRoot = tmpRoot("start");
    const store = createRunStore(dataRoot);
    const started = await inbox.startLoopRun({ dataRoot, loopId: "stacked-gate", input: {} });
    check(started.ok && started.run.status === "waiting", "LN-01 stacked-gate 起得来，停住（不失败）", started.error || (started.run && started.run.status));
    const parent = started.run;
    check(parent.cursor === "inner" && parent.nodes.inner.status === "waiting", "LN-01 上层停在第 1 步 inner（cursor 留在那一步）", parent.cursor + "/" + (parent.nodes.inner && parent.nodes.inner.status));
    const wf = parent.nodes.inner.waitFor;
    check(wf && wf.kind === "sub_loop" && wf.runId && wf.loopId === "platform-check", "LN-01 节点上记着 waitFor（等的是哪条子 run）", JSON.stringify(wf));
    const child = store.load(wf.runId);
    check(child && child.status === "waiting" && child.loopId === "platform-check", "LN-01 子 run 真落盘、停在它自己的人工审批", child && child.status + "/" + child.cursor);
    check(child.input.parentRunId === parent.id && child.input.parentNode === "inner", "LN-01 子 run 记着上级 run 与上级节点（可追溯）", JSON.stringify({ p: child.input.parentRunId, n: child.input.parentNode }));
    check(parent.history.some((h) => h.event === "waiting" && h.node === "inner") && !parent.history.some((h) => h.event === "fail"), "LN-01 上层 history 记的是 waiting 不是 fail", JSON.stringify(parent.history.slice(-3)));

    console.log("== LN-02 收件箱只出子流程那张审批卡 ==");
    const rep = inbox.listInbox({ dataRoot });
    const cards = gateCards(rep);
    check(cards.length === 1 && cards[0].runId === child.id, "LN-02 收件箱只有子流程那一张审批卡（上层等子流程的不算审批卡）", JSON.stringify(cards.map((c) => c.runId)));
    check(cards[0].parentRunId === parent.id, "LN-02 卡上标着 parentRunId", cards[0] && cards[0].parentRunId);
    check(/子流程/.test(String(cards[0].detail || "")), "LN-02 卡的说明里讲清楚「这是上层流程的一步子流程，批完会自动接着往上跑」", cards[0] && cards[0].detail);
    check(rep.counts.gate === 1, "LN-02 counts.gate 只算子流程那 1 张", JSON.stringify(rep.counts));

    console.log("== LN-03 对上层 run 点批准 → 如实挡回 waiting_on_sub_loop ==");
    const wrong = await inbox.answerGate({ dataRoot, runId: parent.id, action: "approve" });
    check(!wrong.ok && wrong.error === "waiting_on_sub_loop" && wrong.childRunId === child.id, "LN-03 对上层 run 点批准被挡住，并指出该批哪条子 run", JSON.stringify(wrong).slice(0, 220));
    check(/子流程/.test(String(wrong.hint || "")), "LN-03 挡回时给人话（该对子流程那张卡做决定）", wrong.hint);
    const still = store.load(parent.id);
    check(still.status === "waiting" && still.nodes.inner.waitFor && still.nodes.inner.waitFor.runId === child.id, "LN-03 挡完之后上层状态一个字没动");

    console.log("== LN-04 批子流程 → 自动接回上层 ==");
    const a = await inbox.answerGate({ dataRoot, runId: child.id, action: "approve" });
    check(a.ok && a.run.status === "done", "LN-04 批准子流程的门 → 子 run 跑到 done", a.error || (a.run && a.run.status));
    check(Array.isArray(a.resumed) && a.resumed.length === 1 && a.resumed[0].runId === parent.id && a.resumed[0].status === "waiting", "LN-04 子 run 跑完自动把上层接回来（上层接着跑、停在自己的审批）", JSON.stringify(a.resumed));
    const pAfter = store.load(parent.id);
    check(pAfter.nodes.inner.status === "done" && !pAfter.nodes.inner.waitFor, "LN-04 上层 sub_loop 那步变 done、waitFor 清掉", JSON.stringify(pAfter.nodes.inner).slice(0, 200));
    check(pAfter.nodes.inner.output && pAfter.nodes.inner.output.subRunId === child.id, "LN-04 子 run 的结果回带成这一步的 output（subRunId）", JSON.stringify(pAfter.nodes.inner.output));
    check(pAfter.status === "waiting" && pAfter.cursor === "accept" && pAfter.nodes.accept.status === "waiting", "LN-04 上层接着跑到自己的人工审批停下（不越过人审）", pAfter.status + "/" + pAfter.cursor);
    check(pAfter.nodes.archive === undefined || pAfter.nodes.archive.status === "pending", "LN-04 上层后面的步骤没有被提前跑");
    const cards2 = gateCards(a.decisions);
    check(cards2.length === 1 && cards2[0].runId === parent.id && cards2[0].node === "accept", "LN-04 收件箱换成上层自己的审批卡", JSON.stringify(cards2.map((c) => c.runId + ":" + c.node)));

    console.log("== LN-05 批上层自己的门 → 整条 done ==");
    const b = await inbox.answerGate({ dataRoot, runId: parent.id, action: "approve" });
    check(b.ok && b.run.status === "done", "LN-05 再批上层自己的门 → 整条跑完", b.error || (b.run && b.run.status));
    check(b.run.nodes.archive && b.run.nodes.archive.status === "done", "LN-05 归档那步真跑了");
    const arch = (b.run.artifacts || []).find((x) => String(x.path || "").endsWith("quiet-check-archive.txt"));
    check(Boolean(arch) && fs.existsSync(arch.path), "LN-05 归档脚本真写了文件", JSON.stringify(arch));
    check(Array.isArray(b.resumed) && b.resumed.length === 0, "LN-05 顶层 run 跑完没有上层可接（resumed 为空）", JSON.stringify(b.resumed));
  }

  console.log("== LN-06 打回子流程：同一条子 run 重跑停回门口 ==");
  {
    const dataRoot = tmpRoot("sendback");
    const store = createRunStore(dataRoot);
    const s = await inbox.startLoopRun({ dataRoot, loopId: "stacked-gate", input: {} });
    const parent = s.run;
    const childId = parent.nodes.inner.waitFor.runId;
    const c0 = store.load(childId);
    const sb = await inbox.answerGate({ dataRoot, runId: childId, action: "send_back", note: "重写自检报告" });
    check(sb.ok && sb.run.status === "waiting" && sb.run.nodes.accept.status === "waiting", "LN-06 打回子流程：子 run 重跑完停回门口", sb.error || (sb.run && sb.run.status));
    check(sb.run.id === childId && (sb.run.nodes.report.attempts || 0) >= 2 && sb.run.steps > c0.steps, "LN-06 还是同一条子 run、report 步骤真重跑了（步数增加）", JSON.stringify({ id: sb.run.id, att: sb.run.nodes.report.attempts, steps: sb.run.steps, before: c0.steps }));
    check(Array.isArray(sb.resumed) && sb.resumed.length === 0, "LN-06 子流程还停着时上层不被接回", JSON.stringify(sb.resumed));
    const p1 = store.load(parent.id);
    check(p1.status === "waiting" && p1.nodes.inner.waitFor.runId === childId, "LN-06 上层仍等着同一条子 run（没另起一条）", JSON.stringify(p1.nodes.inner.waitFor));
    const cards = gateCards(inbox.listInbox({ dataRoot }));
    check(cards.length === 1 && cards[0].runId === childId, "LN-06 收件箱里还是只有子流程那一张卡", JSON.stringify(cards.map((c) => c.runId)));
  }

  console.log("== LN-07 上层打回 → sub_loop 那步重做 = 起一条新的子 run ==");
  {
    const dataRoot = tmpRoot("parent-back");
    const store = createRunStore(dataRoot);
    const s = await inbox.startLoopRun({ dataRoot, loopId: "stacked-gate", input: {} });
    const parentId = s.run.id;
    const child1 = s.run.nodes.inner.waitFor.runId;
    const a1 = await inbox.answerGate({ dataRoot, runId: child1, action: "approve" });
    check(a1.ok && a1.resumed && a1.resumed[0].runId === parentId && a1.resumed[0].status === "waiting", "LN-07 先批子流程 → 上层停在自己的门");
    const pb = await inbox.answerGate({ dataRoot, runId: parentId, action: "send_back", note: "子流程重做一遍" });
    check(pb.ok && pb.run.status === "waiting" && pb.run.cursor === "inner", "LN-07 上层在自己的门打回 → 回到 sub_loop 那一步", pb.error || (pb.run && pb.run.cursor));
    const wf2 = pb.run.nodes.inner.waitFor;
    check(wf2 && wf2.kind === "sub_loop" && wf2.runId && wf2.runId !== child1, "LN-07 打回重做子流程 → 起了一条新的子 run（不沿用上次的结论）", JSON.stringify(wf2));
    const c3 = store.load(wf2.runId);
    check(c3 && c3.status === "waiting" && c3.input.parentRunId === parentId, "LN-07 新子 run 停在它自己的门口");
    const cards = gateCards(inbox.listInbox({ dataRoot }));
    check(cards.length === 1 && cards[0].runId === wf2.runId, "LN-07 收件箱换成新子 run 那张卡", JSON.stringify(cards.map((c) => c.runId)));
    const a2 = await inbox.answerGate({ dataRoot, runId: wf2.runId, action: "approve" });
    check(a2.ok && a2.run.status === "done" && a2.resumed && a2.resumed[0].runId === parentId && a2.resumed[0].status === "waiting", "LN-07 批新子 run → 上层接回、停在自己的门", JSON.stringify(a2.resumed));
    const pNow = store.load(parentId);
    check(pNow.nodes.inner.output && pNow.nodes.inner.output.subRunId === wf2.runId, "LN-07 上层这一步的 output 换成新子 run 的 id", JSON.stringify(pNow.nodes.inner.output));
    const fin = await inbox.answerGate({ dataRoot, runId: parentId, action: "approve" });
    check(fin.ok && fin.run.status === "done", "LN-07 批上层自己的门 → done", fin.error || (fin.run && fin.run.status));
  }

  console.log("== LN-08 三层嵌套（grand → stacked-gate → platform-check） ==");
  {
    const dataRoot = tmpRoot("stack3");
    const store = createRunStore(dataRoot);
    const saved = library.saveLoopDef({
      dataRoot,
      definition: { id: "grand", title: "三层：上层套「子流程要人批」", base: "quiet-check", nodes: [{ id: "mid", type: "sub_loop", loop: "stacked-gate" }, { id: "after", type: "script", run: "quiet_archive" }] },
    });
    check(saved.ok, "LN-08 三层上层流程能存进库", JSON.stringify(saved.errors));
    const g = await inbox.startLoopRun({ dataRoot, loopId: "grand", input: {} });
    check(g.ok && g.run.status === "waiting" && g.run.cursor === "mid", "LN-08 顶层停在第 1 步等 mid", g.error || (g.run && g.run.cursor));
    const mid = store.load(g.run.nodes.mid.waitFor.runId);
    check(mid && mid.loopId === "stacked-gate" && mid.status === "waiting" && mid.nodes.inner.waitFor, "LN-08 mid 是 stacked-gate 的 run，它又停在等最里层");
    const deepId = mid.nodes.inner.waitFor.runId;
    const deep = store.load(deepId);
    check(deep && deep.loopId === "platform-check" && deep.status === "waiting", "LN-08 最里层是 platform-check 的 run，停在自己的门");
    const cards1 = gateCards(inbox.listInbox({ dataRoot }));
    check(cards1.length === 1 && cards1[0].runId === deepId, "LN-08 收件箱只出现最里层那张审批卡", JSON.stringify(cards1.map((c) => c.runId)));

    const d1 = await inbox.answerGate({ dataRoot, runId: deepId, action: "approve" });
    check(d1.ok && d1.run.status === "done", "LN-08 批最里层 → 它 done", d1.error || (d1.run && d1.run.status));
    check(d1.resumed && d1.resumed.length === 1 && d1.resumed[0].runId === mid.id && d1.resumed[0].status === "waiting", "LN-08 接回 mid；mid 跑到自己的门又停下（不越过 mid 的人审）", JSON.stringify(d1.resumed));
    const midAfter = store.load(mid.id);
    check(midAfter.cursor === "accept" && midAfter.nodes.inner.status === "done", "LN-08 mid 的 sub_loop 那步 done、停在 accept 门", midAfter.cursor);
    const gStill = store.load(g.run.id);
    check(gStill.status === "waiting" && gStill.nodes.mid.waitFor.runId === mid.id, "LN-08 顶层还停着等 mid（没被提前放行）", JSON.stringify(gStill.nodes.mid.waitFor));
    const cards2 = gateCards(inbox.listInbox({ dataRoot }));
    check(cards2.length === 1 && cards2[0].runId === mid.id && cards2[0].node === "accept", "LN-08 收件箱换成 mid 自己的审批卡", JSON.stringify(cards2.map((c) => c.runId + ":" + c.node)));

    const d2 = await inbox.answerGate({ dataRoot, runId: mid.id, action: "approve" });
    check(d2.ok && d2.run.status === "done", "LN-08 批 mid 的门 → mid 跑完", d2.error || (d2.run && d2.run.status));
    check(d2.resumed && d2.resumed.length === 1 && d2.resumed[0].runId === g.run.id && d2.resumed[0].status === "done", "LN-08 mid 跑完 → 顶层自动接回并一路跑到 done", JSON.stringify(d2.resumed));
    const gFin = store.load(g.run.id);
    check(gFin.status === "done" && gFin.nodes.after && gFin.nodes.after.status === "done", "LN-08 顶层 done 且 after 脚本跑完", gFin.status + "/" + (gFin.nodes.after && gFin.nodes.after.status));
    check(gateCards(inbox.listInbox({ dataRoot })).length === 0, "LN-08 全批完收件箱没有遗留审批卡");
  }

  console.log("== LN-09 子流程批完后面那步失败 → 不假装把上层接回跑完 ==");
  {
    const dataRoot = tmpRoot("fail");
    const store = createRunStore(dataRoot);
    const sc = library.saveLoopDef({
      dataRoot,
      definition: { id: "child-boom", title: "子流程后半段会失败", base: "platform-check", nodes: [{ id: "a", type: "script", run: "platform_report" }, { id: "g", type: "human_gate", send_back: "a" }, { id: "boom", type: "script", run: "not_registered_script" }] },
    });
    check(sc.ok, "LN-09 会失败的子流程定义能存", JSON.stringify(sc.errors));
    library.saveLoopDef({ dataRoot, definition: { id: "parent-await", title: "上层等一个会失败的子流程", base: "quiet-check", nodes: [{ id: "inner", type: "sub_loop", loop: "child-boom" }, { id: "z", type: "script", run: "quiet_archive" }] } });
    const pf = await inbox.startLoopRun({ dataRoot, loopId: "parent-await", input: {} });
    check(pf.ok && pf.run.status === "waiting" && pf.run.nodes.inner.waitFor && pf.run.nodes.inner.waitFor.kind === "sub_loop", "LN-09 上层停住等子流程");
    const childId = pf.run.nodes.inner.waitFor.runId;
    const ansF = await inbox.answerGate({ dataRoot, runId: childId, action: "approve" });
    check(ansF.ok && ansF.run.status === "failed", "LN-09 批完子流程的门后它后面那步失败 → 子 run failed", ansF.error || (ansF.run && ansF.run.status));
    check(Array.isArray(ansF.resumed) && ansF.resumed.length === 0, "LN-09 子 run 失败不把上层假装接回", JSON.stringify(ansF.resumed));
    const pAfter = store.load(pf.run.id);
    check(pAfter.status === "waiting" && (!pAfter.nodes.z || pAfter.nodes.z.status === "pending"), "LN-09 上层还停在那一步，后面的步骤没往下跑", pAfter.status + "/" + (pAfter.nodes.z && pAfter.nodes.z.status));
    const repF = inbox.listInbox({ dataRoot });
    const failed = repF.items.filter((x) => x.kind === "run_failed");
    check(failed.length === 1 && failed[0].runId === childId, "LN-09 收件箱出现子流程的失败卡（可对它从某步重跑）", JSON.stringify(failed.map((x) => x.runId)));
    check(repF.items.filter((x) => x.kind === "gate").length === 0, "LN-09 上层等一个已失败的子流程时不冒审批卡");
  }

  console.log("== LN-10 入口：内置 stacked-gate 与嵌套 needs ==");
  {
    check(templates.listTemplates().includes("stacked-gate"), "LN-10 内置模板里有 stacked-gate", templates.listTemplates().join(","));
    const rep = inbox.listInbox({ dataRoot: tmpRoot("choices") });
    const sg = rep.loops.find((l) => l.id === "stacked-gate");
    check(sg && sg.source === "builtin" && sg.needs === "", "LN-10 stacked-gate 列为能直接跑的流程（needs 为空）", JSON.stringify(sg));
    const d10 = tmpRoot("needs");
    library.saveLoopDef({ dataRoot: d10, definition: { id: "wrap-wechat", title: "上层套公众号流程", base: "quiet-check", nodes: [{ id: "inner", type: "sub_loop", loop: "wechat-content" }, { id: "z", type: "script", run: "quiet_archive" }] } });
    const w = inbox.listInbox({ dataRoot: d10 }).loops.find((l) => l.id === "wrap-wechat");
    check(w && w.needs === "model", "LN-10 子流程要模型 → 上层流程也标成「要模型」", JSON.stringify(w));
  }

  console.log("== LN-11 走真 IPC ==");
  {
    const dataRoot = tmpRoot("ipc");
    const h = fakeIpc(dataRoot);
    const st = await h["bitbot:loop-inbox:start"](null, { loopId: "stacked-gate" });
    check(st.ok && st.run && st.run.status === "waiting" && st.run.nodes.inner.waitFor, "LN-11 IPC start stacked-gate 起得来、停住等子流程", st.error || (st.run && st.run.status));
    const childId = st.run.nodes.inner.waitFor.runId;
    const l1 = await h["bitbot:loop-inbox:list"](null, { limit: 20 });
    const c1 = gateCards(l1);
    check(c1.length === 1 && c1[0].runId === childId, "LN-11 IPC list 里出的是子流程的审批卡", JSON.stringify(c1.map((x) => x.runId)));
    const wrong = await h["bitbot:loop-inbox:answer"](null, { runId: st.run.id, action: "approve" });
    check(!wrong.ok && wrong.error === "waiting_on_sub_loop", "LN-11 对上层 run 点批准如实回 waiting_on_sub_loop（不假装批准）", JSON.stringify(wrong).slice(0, 180));
    const a1 = await h["bitbot:loop-inbox:answer"](null, { runId: childId, action: "approve" });
    check(a1.ok && a1.run.status === "done" && a1.resumed && a1.resumed[0].runId === st.run.id, "LN-11 IPC 批子流程 → 上层被接回");
    const c2 = gateCards(await h["bitbot:loop-inbox:list"](null, { limit: 20 }));
    check(c2.length === 1 && c2[0].runId === st.run.id && c2[0].node === "accept", "LN-11 IPC list 换成上层的审批卡", JSON.stringify(c2.map((x) => x.runId + ":" + x.node)));
    const a2 = await h["bitbot:loop-inbox:answer"](null, { runId: st.run.id, action: "approve" });
    check(a2.ok && a2.run.status === "done", "LN-11 IPC 批上层自己的门 → done", a2.error || (a2.run && a2.run.status));
    const l3 = await h["bitbot:loop-inbox:list"](null, { limit: 20 });
    check(gateCards(l3).length === 0 && l3.promotable.some((x) => x.runId === st.run.id), "LN-11 全批完：没有遗留审批卡，顶层 run 进「跑完了」区");
  }

  console.log("== LN-12 门禁已登记 ==");
  {
    const gateSrc = fs.readFileSync(path.join(REPO, "scripts", "gate.js"), "utf8");
    check(/prove_loop_nested:\s*"prove_loop_nested\.js"/.test(gateSrc), "LN-12 scripts/gate.js 已登记 prove_loop_nested");
  }

  console.log(`\nprove_loop_nested: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });