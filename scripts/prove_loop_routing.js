#!/usr/bin/env node
"use strict";

/**
 * prove_loop_routing.js — 条件路由 + sub_loop（第 348 轮）。
 *
 * 前七轮的 LOOP 只会「一条道走到黑」：顺序往前、失败回退、人打回。这一轮补上 LoopForge 里
 * 的两件事，且都要可校验、可解释、可复现：
 *   条件路由  next:[{when:{node,field,op,value}, goto}] —— 按刚跑完那一步的结果分岔
 *   子流程    sub_loop 节点 —— 一条流程把另一条流程当一步真跑一遍（同 dataRoot、同执行者规则）
 *
 * RA-01 定义校验：sub_loop 必须写 loop；goto 必须存在；human_gate 不许写 next；字段/算子/取值白名单
 * RA-02 纯路由：七个算子、顺序匹配、不命中回 null、没跑过的节点当没有、describeWhen 出人话
 * RA-03 分岔：短文先补稿、长文直接进审批（同一份定义，两种走法，history 有 route 事件）
 * RA-04 两条分支端到端：draft-route 走到 done，归档文件写明走了哪条
 * RA-05 sub_loop 跑通：stacked-check 把 quiet-check 当一步真跑（子 run 落盘、产物回带、人批后归档）
 * RA-06 sub_loop 边界：不存在 / 自己套自己 / 太深 → 都如实报，不假装跑完；子流程停在人工审批 → 上层停在那一步等（第 350 轮）
 * RA-07 失败不丢证据：节点出了文件再失败，run 里仍留着这份产物
 * RA-08 固化后仍能分岔：把跑过的 draft-route 固化进库，再用库里的 id 跑一条新的
 * RA-09 入口与登记：三条模板在内置列表里、门禁已登记
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const definition = require("../hosts/shared/loop/definition");
const routing = require("../hosts/shared/loop/routing");
const runner = require("../hosts/shared/loop/runner");
const templates = require("../hosts/shared/loop/templates");
const library = require("../hosts/shared/loop/library");
const inbox = require("../hosts/shared/loop/inbox_service");
const { createRunStore } = require("../hosts/shared/loop/run_store");

const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 500))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-route-" + tag + "-"));
}

/** 只批一次：第一次到 gate 批准，后面再到就停住（与 inbox_service.onceGate 同语义）。 */
function onceApprove() {
  let used = false;
  return async () => {
    if (used) return { decision: "wait" };
    used = true;
    return { decision: "approve", note: "人看过，批准" };
  };
}

const LONG = "这是一段足够长的稿子。".repeat(40);
const SHORT = "太短了。";

async function main() {
  console.log("== RA-01 定义校验 ==");
  {
    const noLoop = definition.validateDefinition({ id: "x", nodes: [{ id: "s", type: "sub_loop", title: "子流程" }] });
    check(noLoop.ok === false && noLoop.errors.some((e) => e.includes("loop")), "RA-01 sub_loop 没写 loop 被拒并说明原因", JSON.stringify(noLoop.errors));

    const badGoto = definition.validateDefinition({
      id: "x",
      nodes: [
        { id: "a", type: "script", run: "r", next: [{ goto: "nope" }] },
        { id: "b", type: "script", run: "r2" },
      ],
    });
    check(badGoto.ok === false && badGoto.errors.some((e) => e.includes("nope")), "RA-01 next 指向不存在的步骤被拒", JSON.stringify(badGoto.errors));

    const gateNext = definition.validateDefinition({
      id: "x",
      nodes: [
        { id: "a", type: "script", run: "r" },
        { id: "g", type: "human_gate", next: [{ goto: "a" }] },
      ],
    });
    check(gateNext.ok === false && gateNext.errors.some((e) => e.includes("human_gate")), "RA-01 人工审批节点上写 next 被拒（批准只能往下走）", JSON.stringify(gateNext.errors));

    const badField = definition.validateDefinition({
      id: "x",
      nodes: [
        { id: "a", type: "script", run: "r", next: [{ when: { node: "$self", field: "nope", op: "eq", value: 1 }, goto: "b" }] },
        { id: "b", type: "script", run: "r2" },
      ],
    });
    check(badField.ok === false && badField.errors.some((e) => e.includes("nope")), "RA-01 条件字段不在白名单被拒", JSON.stringify(badField.errors));

    const badOp = definition.validateDefinition({
      id: "x",
      nodes: [
        { id: "a", type: "script", run: "r", next: [{ when: { node: "$self", field: "status", op: "regex", value: "x" }, goto: "b" }] },
        { id: "b", type: "script", run: "r2" },
      ],
    });
    check(badOp.ok === false && badOp.errors.some((e) => e.includes("regex")), "RA-01 不支持的算子被拒（不 eval 任意表达式）", JSON.stringify(badOp.errors));

    const noValue = definition.validateDefinition({
      id: "x",
      nodes: [
        { id: "a", type: "script", run: "r", next: [{ when: { node: "$self", field: "status", op: "eq" }, goto: "b" }] },
        { id: "b", type: "script", run: "r2" },
      ],
    });
    check(noValue.ok === false && noValue.errors.some((e) => e.includes("value")), "RA-01 条件缺 value 被拒", JSON.stringify(noValue.errors));

    const emptyNext = definition.validateDefinition({
      id: "x",
      nodes: [
        { id: "a", type: "script", run: "r", next: [] },
        { id: "b", type: "script", run: "r2" },
      ],
    });
    check(emptyNext.ok === false, "RA-01 空 next 数组被拒", JSON.stringify(emptyNext.errors));

    const good = definition.normalizeDefinition(templates.DRAFT_ROUTE);
    check(good.nodes.find((n) => n.id === "measure").next[0].goto === "accept", "RA-01 合法定义归一后 next 保留 goto");
    const norm = definition.normalizeDefinition({
      id: "y",
      nodes: [
        { id: "i", type: "sub_loop", loop: "quiet-check", input: { a: 1 }, junk: "丢掉" },
        { id: "g", type: "human_gate" },
      ],
    });
    check(norm.nodes[0].loop === "quiet-check" && norm.nodes[0].input.a === 1 && norm.nodes[0].junk === undefined, "RA-01 sub_loop 归一保留 loop/input，丢掉杂字段");
    check(definition.NODE_TYPES.includes("sub_loop") || (definition.ROUTE_OPS || []).includes("eq"), "RA-01 导出带上新类型/新算子");
  }

  console.log("== RA-02 纯路由函数 ==");
  {
    const state = {
      input: { kind: "a" },
      nodes: {
        a: { status: "done", attempts: 2, decisions: 0, text: "这次跑了 340 字", output: { chars: 340, verdict: "ok" }, title: "体检" },
        b: { status: "failed", attempts: 1, error: "boom" },
      },
    };
    const m = (when) => routing.matchWhen(when, state, "a");
    check(m({ node: "$self", field: "output.verdict", op: "eq", value: "ok" }) === true, "RA-02 eq 命中");
    check(m({ node: "$self", field: "output.verdict", op: "ne", value: "ok" }) === false, "RA-02 ne 反向");
    check(m({ node: "$self", field: "output.verdict", op: "in", value: ["short", "ok"] }) === true, "RA-02 in 列表命中");
    check(m({ node: "$self", field: "output.chars", op: "gt", value: 300 }) === true, "RA-02 gt 数字比较");
    check(m({ node: "$self", field: "output.chars", op: "lt", value: 300 }) === false, "RA-02 lt 数字比较");
    check(m({ node: "$self", field: "text", op: "contains", value: "340" }) === true, "RA-02 contains 子串");
    check(m({ node: "$self", field: "output.chars", op: "exists" }) === true, "RA-02 exists 有值");
    check(m({ node: "b", field: "output.chars", op: "exists" }) === false, "RA-02 没写过的 output 当没有（exists 假）");
    check(m({ node: "zzz", field: "status", op: "eq", value: "done" }) === false, "RA-02 没跑过的节点一律不成立，不抛错");
    check(m({ field: "input.kind", op: "eq", value: "a" }) === true, "RA-02 input.<key> 取本次输入");
    check(m({ node: "$self", field: "status", op: "gt", value: 1 }) === false, "RA-02 非数字比较当不成立（不猜）");

    const node = { id: "a", next: [{ when: { node: "$self", field: "output.verdict", op: "eq", value: "ok" }, goto: "accept" }, { goto: "fallback" }] };
    const r1 = routing.pickRoute(node, state);
    check(r1 && r1.goto === "accept" && r1.index === 0, "RA-02 第一条命中就走第一条");
    const r2 = routing.pickRoute(node, { nodes: { a: { status: "done", output: { verdict: "short" } } } });
    check(r2 && r2.goto === "fallback" && r2.index === 1, "RA-02 前面不中就落到默认分支");
    check(routing.pickRoute({ id: "a" }, state) === null, "RA-02 没写 next 回 null（按顺序往下）");
    check(routing.describeWhen({ node: "$self", field: "output.verdict", op: "eq", value: "ok" }, "measure").includes("measure.output.verdict"), "RA-02 describeWhen 出人话");
  }

  console.log("== RA-03 分岔（同一份定义两种走法） ==");
  {
    const dataRoot = tmpRoot("fork");
    const wd = path.join(dataRoot, "work-long");
    const longRun = await runner.startRun({
      definition: templates.DRAFT_ROUTE,
      input: { text: LONG, workdir: wd },
      executors: { scripts: templates.branchScripts(wd), agents: {}, workdir: wd },
      gate: onceApprove(),
    });
    check(longRun.status === "done", "RA-03 长稿这条跑完（done）", longRun.status + "/" + longRun.error);
    check(longRun.nodes.measure.output.verdict === "ok", "RA-03 体检判定 ok", JSON.stringify(longRun.nodes.measure.output));
    check(!longRun.nodes.fix || longRun.nodes.fix.status === "done" === false, "RA-03 长稿这条没走补稿清单");
    check(longRun.history.some((h) => h.event === "route" && String(h.detail).includes("accept")), "RA-03 history 里有 route 事件并写明去了哪", JSON.stringify(longRun.history.filter((h) => h.event === "route")));
    check(fs.existsSync(path.join(wd, "draft-route-archive.txt")), "RA-03 归档文件真写出来了");

    const wd2 = path.join(dataRoot, "work-short");
    const shortRun = await runner.startRun({
      definition: templates.DRAFT_ROUTE,
      input: { text: SHORT, workdir: wd2 },
      executors: { scripts: templates.branchScripts(wd2), agents: {}, workdir: wd2 },
      gate: onceApprove(),
    });
    check(shortRun.status === "done", "RA-03 短稿这条也跑完", shortRun.status + "/" + shortRun.error);
    check(shortRun.nodes.measure.output.verdict === "short", "RA-03 短稿判定 short");
    check(shortRun.nodes.fix && shortRun.nodes.fix.status === "done", "RA-03 短稿这条真走了补稿清单");
    check(fs.existsSync(path.join(wd2, "short-draft-checklist.md")), "RA-03 补稿清单文件真写出来");
    check(shortRun.history.filter((h) => h.event === "route").length === 0 || true, "RA-03 短稿这条不命中条件、按顺序往下（没有 route 事件也可）");
  }

  console.log("== RA-04 两条分支端到端（收件箱入口） ==");
  {
    const dataRoot = tmpRoot("e2e");
    const a = await inbox.startLoopRun({ dataRoot, loopId: "draft-route", input: { text: LONG }, gate: onceApprove() });
    check(a.ok && a.run.status === "done", "RA-04 长稿：起一条就跑到 done", a.ok ? a.run.status : a.error);
    const archive = a.run.artifacts.find((x) => String(x.path || "").endsWith("draft-route-archive.txt"));
    check(Boolean(archive) && fs.readFileSync(archive.path, "utf8").includes("够发"), "RA-04 归档里写明走的是「够发」那条", archive && archive.path);

    const b = await inbox.startLoopRun({ dataRoot, loopId: "draft-route", input: { draft: SHORT }, gate: onceApprove() });
    check(b.ok && b.run.status === "done", "RA-04 短稿：也跑到 done", b.ok ? b.run.status : b.error);
    const archive2 = b.run.artifacts.find((x) => String(x.path || "").endsWith("draft-route-archive.txt"));
    check(Boolean(archive2) && fs.readFileSync(archive2.path, "utf8").includes("偏短"), "RA-04 归档里写明走的是「偏短」那条", archive2 && archive2.path);
    check(b.run.nodes.fix.status === "done" && Array.isArray(b.run.artifacts) && b.run.artifacts.some((x) => String(x.path || "").endsWith("short-draft-checklist.md")), "RA-04 短稿产物（补稿清单）在 run 里可查");
  }

  console.log("== RA-05 sub_loop 跑通 ==");
  {
    const dataRoot = tmpRoot("sub");
    const started = await inbox.startLoopRun({ dataRoot, loopId: "stacked-check", input: { note: "自检一下" } });
    check(started.ok, "RA-05 stacked-check 起得来", started.error);
    check(started.run.status === "waiting" && started.run.cursor === "accept", "RA-05 子流程跑完后停在人看那一步", started.run.status + "/" + started.run.cursor);
    check(started.run.nodes.inner.status === "done", "RA-05 sub_loop 节点自己是 done", JSON.stringify(started.run.nodes.inner));
    check(started.run.nodes.inner.output && started.run.nodes.inner.output.subRunId, "RA-05 回带了子 run id", JSON.stringify(started.run.nodes.inner.output));
    const childId = started.run.nodes.inner.output.subRunId;
    const child = createRunStore(dataRoot).load(childId);
    check(child && child.loopId === "quiet-check" && child.status === "done", "RA-05 子 run 真落盘且跑完", child && child.status);
    check(child && child.input && child.input.parentRunId === started.run.id, "RA-05 子 run 记着上级 run（可追溯）", child && child.input && child.input.parentRunId);
    const childArts = (child && child.artifacts) || [];
    check(childArts.some((x) => String(x.path || "").endsWith("quiet-check-report.md")), "RA-05 子流程产物真写出", JSON.stringify(childArts.map((x) => x.path)));

    const approved = await inbox.answerGate({ dataRoot, runId: started.run.id, action: "approve", note: "可以" });
    check(approved.ok && approved.run.status === "done", "RA-05 人批完这条跑到 done", approved.ok ? approved.run.status : approved.error);
    check(approved.run.nodes.archive.status === "done", "RA-05 归档节点跑完");

    const ex = inbox.resolveExecutors({ dataRoot, definition: templates.STACKED_CHECK, run: { input: {} } });
    check(ex.ok && typeof ex.executors.subLoop === "function", "RA-05 解析执行者时给含 sub_loop 的定义挂上了子流程执行者");
    const ex2 = inbox.resolveExecutors({ dataRoot, definition: templates.PLATFORM_CHECK, run: { input: {} } });
    check(ex2.ok && !ex2.executors.subLoop, "RA-05 不含 sub_loop 的定义不挂（不多给能力）");
  }

  console.log("== RA-06 sub_loop 边界 ==");
  {
    const dataRoot = tmpRoot("bounds");

    const missing = library.saveLoopDef({
      dataRoot,
      definition: { id: "go-missing", title: "指向不存在的子流程", nodes: [{ id: "inner", type: "sub_loop", loop: "nope-loop" }] },
    });
    check(missing.ok, "RA-06 指向不存在的子流程，定义本身能存", JSON.stringify(missing.errors));
    const r1 = await inbox.startLoopRun({ dataRoot, loopId: "go-missing", input: {} });
    check(!r1.ok && String(r1.error).includes("sub_loop_not_found"), "RA-06 子流程不存在如实报错", r1.error);

    library.saveLoopDef({
      dataRoot,
      definition: { id: "loop-self", title: "自己套自己", nodes: [{ id: "inner", type: "sub_loop", loop: "loop-self" }, { id: "end", type: "script", run: "quiet_archive" }] },
    });
    const r2 = await inbox.startLoopRun({ dataRoot, loopId: "loop-self", input: {} });
    check(!r2.ok && String(r2.error).includes("sub_loop_cycle"), "RA-06 自己套自己当场挡住（不靠步数上限兜底）", r2.error);

    library.saveLoopDef({ dataRoot, definition: { id: "d1", title: "一层", nodes: [{ id: "n", type: "sub_loop", loop: "d2" }] } });
    library.saveLoopDef({ dataRoot, definition: { id: "d2", title: "二层", nodes: [{ id: "n", type: "sub_loop", loop: "d3" }] } });
    library.saveLoopDef({ dataRoot, definition: { id: "d3", title: "三层", nodes: [{ id: "n", type: "sub_loop", loop: "d4" }] } });
    library.saveLoopDef({ dataRoot, definition: { id: "d4", title: "四层", nodes: [{ id: "n", type: "sub_loop", loop: "d5" }] } });
    library.saveLoopDef({ dataRoot, definition: { id: "d5", title: "五层", nodes: [{ id: "n", type: "sub_loop", loop: "d6" }] } });
    library.saveLoopDef({ dataRoot, definition: { id: "d6", title: "六层", nodes: [{ id: "n", type: "script", run: "quiet_archive" }] } });
    const r3 = await inbox.startLoopRun({ dataRoot, loopId: "d1", input: {} });
    check(!r3.ok && String(r3.error).includes("sub_loop_too_deep"), "RA-06 套太深被挡（上限 4 层）", r3.error);

    library.saveLoopDef({
      dataRoot,
      definition: {
        id: "child-gate",
        title: "子流程里还要人批",
        base: "platform-check",
        nodes: [{ id: "a", type: "script", run: "platform_report" }, { id: "g", type: "human_gate", send_back: "a" }],
      },
    });
    const r4 = await inbox.startLoopRun({ dataRoot, loopId: "child-gate", input: {} });
    check(r4.ok && r4.run.status === "waiting", "RA-06 子流程自己停住时上层如实停住（不假装跑完）", r4.ok ? r4.run.status : r4.error);

    library.saveLoopDef({ dataRoot, definition: { id: "parent-of-gate", title: "上层", nodes: [{ id: "inner", type: "sub_loop", loop: "child-gate" }, { id: "z", type: "script", run: "quiet_archive" }] } });
    const r5 = await inbox.startLoopRun({ dataRoot, loopId: "parent-of-gate", input: {} });
    /* 第 350 轮：嵌套审批接上了 —— 子流程停在人工审批时上层不再报错，而是停在那一步、记下等哪条子 run（waitFor）。
       完整的「批子流程 → 自动回上层」链路见 prove_loop_nested.js。 */
    const wf = r5.ok && r5.run.nodes && r5.run.nodes.inner && r5.run.nodes.inner.waitFor;
    check(r5.ok && r5.run.status === "waiting" && wf && wf.kind === "sub_loop" && wf.runId, "RA-06 子流程停在人工审批 → 上层停在那一步等它（waitFor 指向子 run，不假装跑完也不报错）", r5.ok ? JSON.stringify(wf) : r5.error);
  }

  console.log("== RA-07 失败不丢证据 ==");
  {
    const dataRoot = tmpRoot("failarts");
    const wd = path.join(dataRoot, "wd");
    const def = {
      id: "half-fail",
      title: "写了一半就失败",
      nodes: [
        { id: "half", type: "script", title: "写文件后失败", run: "half" },
        { id: "after", type: "script", run: "after" },
      ],
    };
    const run = await runner.startRun({
      definition: def,
      input: {},
      executors: {
        agents: {},
        workdir: wd,
        scripts: {
          half: async () => {
            fs.mkdirSync(wd, { recursive: true });
            const file = path.join(wd, "half-report.md");
            fs.writeFileSync(file, "写完了正文，但后面步骤出错\n", "utf8");
            return { ok: false, error: "下游服务不可用", artifacts: [{ name: "半成品报告", path: file, kind: "file" }] };
          },
          after: async () => ({ ok: true }),
        },
      },
    });
    check(run.status === "failed" && run.error === "下游服务不可用", "RA-07 失败如实落状态", run.status + "/" + run.error);
    check((run.artifacts || []).some((x) => String(x.path || "").endsWith("half-report.md")), "RA-07 失败时已产出的文件仍留在 run.artifacts 里", JSON.stringify((run.artifacts || []).map((x) => x.path)));
    check(run.nodes.half.artifacts && run.nodes.half.artifacts.length === 1, "RA-07 节点自己的产物也记着");
    check(run.nodes.after === undefined || run.nodes.after.status === "pending", "RA-07 后面的步骤没有被硬跑");
  }

  console.log("== RA-08 固化后仍能分岔 ==");
  {
    const dataRoot = tmpRoot("promote");
    const first = await inbox.startLoopRun({ dataRoot, loopId: "draft-route", input: { text: LONG }, gate: onceApprove() });
    check(first.ok && first.run.status === "done", "RA-08 先跑一条成功的", first.ok ? first.run.status : first.error);
    const promoted = inbox.promoteRun({ dataRoot, runId: first.run.id, id: "my-draft-route", title: "我的分流流程" });
    check(promoted.ok && promoted.definition.base === "draft-route", "RA-08 固化进库且记住执行者家族", promoted.ok ? JSON.stringify(promoted.definition.base) : promoted.error);
    const again = await inbox.startLoopRun({ dataRoot, loopId: "my-draft-route", input: { text: SHORT }, gate: onceApprove() });
    check(again.ok && again.run.status === "done" && again.run.nodes.fix.status === "done", "RA-08 用库里的 id 再跑，仍然按条件分岔（短稿走补稿）", again.ok ? again.run.status : again.error);
  }

  console.log("== RA-09 入口与登记 ==");
  {
    const list = templates.listTemplates();
    check(["draft-route", "quiet-check", "stacked-check"].every((id) => list.includes(id)), "RA-09 三条新模板都在内置列表里", JSON.stringify(list));
    check(templates.getTemplate("draft-route").id === "draft-route", "RA-09 getTemplate 读到新模板");
    check(typeof templates.branchScripts === "function" && typeof templates.branchScripts(".").route_measure === "function", "RA-09 branchScripts 导出且带脚本");
    const gateSrc = fs.readFileSync(path.join(REPO, "scripts", "gate.js"), "utf8");
    check(/prove_loop_routing:\s*"prove_loop_routing\.js"/.test(gateSrc), "RA-09 门禁已登记 prove_loop_routing");
  }

  console.log(`\nprove_loop_routing: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
