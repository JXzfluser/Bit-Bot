#!/usr/bin/env node
"use strict";

/**
 * prove_loop_library.js — LOOP 库：把跑成功的 run 固化成一个版本化 LOOP（第 346 轮）。
 *
 * 全部走真链路与 tmp dataRoot：library.js ← inbox_service.js ← runner / run_store / requirements。
 *
 * LL-01 存 / 读 / 版本：校验不过被拒；同一 id 再存 +1 版本；旧版本还查得到；列表带版本与来源
 * LL-02 固化只认 done：停在审批的 run 被拒（run_not_done）；批准跑完后固化成功，带 base 与 fromRunId
 * LL-03 固化出来的 LOOP 能跑第二条：startLoopRun(库里 id) → 停 gate → 批准 → done，产物真写出
 * LL-04 换 id / 换标题固化：执行者仍按 base 认（跑得起来、停得下来、批得完）
 * LL-05 解析顺序：库里有同名就先用库（版本更新）；没有回内置；都没有回 null
 * LL-06 错误如实回：run 不存在 / 坏 id / 来源流程找不到 / 库定义被改坏 → 校验拦住
 * LL-07 入口：IPC 通道 promote 通、preload 岔路口有条目、运行时方法 loop.promote 在
 * LL-08 命令行 loop_library.js：--promote / --list / --show / --run --gate approve 都能用
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const library = require("../hosts/shared/loop/library");
const inbox = require("../hosts/shared/loop/inbox_service");
const templates = require("../hosts/shared/loop/templates");
const { createRunStore } = require("../hosts/shared/loop/run_store");

const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 500))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-lib-" + tag + "-"));
}

function goodDef(id) {
  return {
    id,
    title: "两段脚本流程",
    version: 1,
    base: "platform-check",
    nodes: [
      { id: "a", type: "script", title: "第一步", run: "platform_report" },
      { id: "g", type: "human_gate", title: "人看", send_back: "a", max_rounds: 2 },
      { id: "b", type: "script", title: "归档", run: "platform_archive" },
    ],
  };
}

async function main() {
  console.log("== LL-01 存 / 读 / 版本 ==");
  {
    const dataRoot = tmpRoot("save");
    const badDef = library.saveLoopDef({ dataRoot, definition: { id: "x", title: "没节点", nodes: [] } });
    check(badDef.ok === false && badDef.error === "invalid_definition" && badDef.errors.some((e) => e.includes("至少需要一个节点")), "LL-01 校验不过被拒并说明原因", JSON.stringify(badDef.errors));
    check(library.saveLoopDef({ dataRoot, definition: { ...goodDef("OK_ID"), id: "Bad ID" } }).error === "bad_loop_id", "LL-01 非法 id 被拒（大写/空格不行）");
    const v1 = library.saveLoopDef({ dataRoot, definition: goodDef("two-step") });
    check(v1.ok && v1.definition.version === 1 && v1.definition.base === "platform-check", "LL-01 存第一条 → v1（base 保留）", JSON.stringify(v1.definition && v1.definition.version));
    const file = library.defFile(dataRoot, "two-step");
    check(fs.existsSync(file) && file.includes(path.join("loops", "definitions")), "LL-01 落在 <dataRoot>/loops/definitions/two-step.json", file);
    const v2 = library.saveLoopDef({ dataRoot, definition: { ...goodDef("two-step"), title: "两段脚本流程（改）" } });
    check(v2.ok && v2.definition.version === 2 && v2.definition.title.includes("改"), "LL-01 再存一次 → v2（同一 id 升版本）");
    check(library.getLoopDef(dataRoot, "two-step").version === 2, "LL-01 getLoopDef 给最新版");
    check(library.getLoopDefVersion(dataRoot, "two-step", 1).title === "两段脚本流程", "LL-01 旧版本还查得到");
    const list = library.listLoopDefs(dataRoot);
    check(list.length === 1 && list[0].id === "two-step" && list[0].version === 2 && list[0].versions === 2 && list[0].nodeCount === 3, "LL-01 列表带版本 / 版本数 / 节点数", JSON.stringify(list[0]));
    check(library.getLoopDef(dataRoot, "nope") === null && library.getLoopDef(dataRoot, "../etc/passwd") === null, "LL-01 不存在 / 路径穿越的 id 回 null");
  }

  console.log("== LL-02 固化只认 done ==");
  const dataRoot = tmpRoot("promote");
  const started = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "第一次自检" });
  {
    check(started.ok && started.run.status === "waiting", "LL-02 起一条自检 run，停在审批");
    const early = inbox.promoteRun({ dataRoot, runId: started.run.id });
    check(early.ok === false && early.error === "run_not_done" && early.status === "waiting", "LL-02 停在审批的 run 不给固化（run_not_done）", JSON.stringify(early));
    const approved = await inbox.answerGate({ dataRoot, runId: started.run.id, action: "approve" });
    check(approved.ok && approved.status === "done", "LL-02 批准跑完 done");
    const p = inbox.promoteRun({ dataRoot, runId: started.run.id });
    check(p.ok && p.definition.id === "platform-check" && p.definition.version === 2, "LL-02 固化成功：同 id 升到 v2（内置 v1 → 固化 v2）", JSON.stringify(p.definition && { id: p.definition.id, v: p.definition.version }));
    check(p.definition.base === "platform-check" && p.definition.source && p.definition.source.fromRunId === started.run.id, "LL-02 记下 base 与 fromRunId（溯源）", JSON.stringify(p.definition.source));
    check(p.definition.nodes.length === 3 && p.definition.nodes.map((n) => n.id).join(",") === "report,accept,archive", "LL-02 节点原样搬过来");
    const stored = library.getLoopDef(dataRoot, "platform-check");
    check(stored && stored.version === 2 && stored.source.fromRunId === started.run.id, "LL-02 库里读得到 v2");
  }

  console.log("== LL-03 固化出来的 LOOP 能跑第二条 ==");
  {
    const second = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "用固化版再跑一次", source: "cli" });
    check(second.ok && second.run.status === "waiting" && second.run.nodes.accept.status === "waiting", "LL-03 用库里 v2 起第二条 → 停在 gate", second.error || (second.run && second.run.status));
    check(second.requirement && second.requirement.loopId === "platform-check" && second.requirement.loopVersion === 2, "LL-03 需求记的是 v2", JSON.stringify(second.requirement && { id: second.requirement.loopId, v: second.requirement.loopVersion }));
    const done2 = await inbox.answerGate({ dataRoot, runId: second.run.id, action: "approve" });
    check(done2.ok && done2.status === "done" && done2.requirement.state === "done", "LL-03 批准后第二条也跑完 done", done2.status + "/" + done2.error);
    check((done2.run.artifacts || []).length === 2 && done2.run.artifacts.every((a) => fs.existsSync(a.path)), "LL-03 两条产物都真写出", JSON.stringify((done2.run.artifacts || []).map((a) => a.name)));
    const p2 = inbox.promoteRun({ dataRoot, runId: second.run.id });
    check(p2.ok && p2.definition.version === 3, "LL-03 再固化一次 → v3", p2.definition && p2.definition.version);
  }

  console.log("== LL-04 换 id / 换标题固化 ==");
  {
    const srcVersion = library.resolveDefinition(dataRoot, started.run.loopId).version;
    const p = inbox.promoteRun({ dataRoot, runId: started.run.id, id: "my-check", title: "我的自检流程" });
    check(p.ok && p.definition.id === "my-check" && p.definition.title === "我的自检流程", "LL-04 换 id / 标题固化成功", JSON.stringify(p.definition && { id: p.definition.id, t: p.definition.title }));
    check(p.definition.base === "platform-check" && p.definition.version === srcVersion + 1, "LL-04 base 仍是 platform-check，版本接在源版本 " + srcVersion + " 后面", JSON.stringify({ b: p.definition.base, v: p.definition.version }));
    const st = await inbox.startLoopRun({ dataRoot, loopId: "my-check", title: "跑「我的自检流程」" });
    check(st.ok && st.run.status === "waiting" && st.run.loopId === "my-check", "LL-04 库里的新 id 能起 run（执行者按 base 认）", st.error || (st.run && st.run.status));
    const dn = await inbox.answerGate({ dataRoot, runId: st.run.id, action: "approve" });
    check(dn.ok && dn.status === "done" && dn.requirement.loopId === "my-check", "LL-04 新 id 的 run 也能批准跑完", dn.status);
    const inboxReport = inbox.listInbox({ dataRoot });
    check(inboxReport.ok && inboxReport.counts.gate === 0, "LL-04 收件箱清空");
  }

  console.log("== LL-05 解析顺序 ==");
  {
    check(library.resolveDefinition(dataRoot, "platform-check").version === 3, "LL-05 库里有同名就先用库（v3 盖过内置 v1）");
    const empty = tmpRoot("resolve");
    const t = library.resolveDefinition(empty, "platform-check");
    check(t && t.version === 1 && templates.getTemplate("platform-check").id === "platform-check", "LL-05 库里没有就回内置模板");
    check(library.resolveDefinition(empty, "no-such") === null, "LL-05 都没有回 null");
  }

  console.log("== LL-06 错误如实回 ==");
  {
    check(inbox.promoteRun({ dataRoot, runId: "lp-nope" }).error === "run_not_found", "LL-06 run 不存在 → run_not_found");
    const badId = inbox.promoteRun({ dataRoot, runId: started.run.id, id: "Bad ID" });
    check(badId.ok === false && badId.error === "bad_loop_id", "LL-06 坏 id → bad_loop_id");
    const failRun = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", title: "会失败的任务", workdir: "/dev/null/cannot-write" });
    check(failRun.ok === false && failRun.run && failRun.run.status === "failed", "LL-06 写不进去的 run 如实 failed", failRun.error);
    check(inbox.promoteRun({ dataRoot, runId: failRun.run.id }).error === "run_not_done", "LL-06 失败的 run 不给固化（run_not_done）");
    /* 手工把库里的定义改坏（节点类型乱写）→ 起 run 时校验拦住，不当它能跑 */
    const broken = tmpRoot("broken");
    library.saveLoopDef({ dataRoot: broken, definition: { id: "half-baked", title: "坏流程", base: "platform-check", nodes: [{ id: "a", type: "script", title: "脚本", run: "platform_report" }] } });
    const file = library.defFile(broken, "half-baked");
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    doc.versions[0].definition.nodes[0].type = "teleport";
    fs.writeFileSync(file, JSON.stringify(doc, null, 2));
    const brokenStart = await inbox.startLoopRun({ dataRoot: broken, loopId: "half-baked", title: "坏定义" });
    check(brokenStart.ok === false && /^invalid_definition/.test(String(brokenStart.error)), "LL-06 库定义被改坏 → 起 run 时校验拦住", brokenStart.error);
  }

  console.log("== LL-07 入口（IPC / preload / 运行时方法） ==");
  {
    const handlers = {};
    require("../hosts/desktop/ipc/index.js").registerAll({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dataRoot, repoRoot: REPO }, { only: ["loop_inbox.js"] });
    check(typeof handlers["bitbot:loop-inbox:promote"] === "function", "LL-07 IPC 域注册了 bitbot:loop-inbox:promote");
    const r = await handlers["bitbot:loop-inbox:promote"](null, { runId: started.run.id, id: "ipc-check", title: "IPC 固化的" });
    check(r.ok && r.definition.id === "ipc-check" && Array.isArray(r.loops) && r.loops.some((l) => l.id === "ipc-check"), "LL-07 IPC promote 真通，回带最新库列表");
    const pre = fs.readFileSync(path.join(REPO, "hosts", "desktop", "preload.js"), "utf8");
    check(/"bitbot:loop-inbox:promote":\s*"loop\.promote"/.test(pre) && /promote:\s*\(payload\)\s*=>\s*invoke\("bitbot:loop-inbox:promote"/.test(pre), "LL-07 preload 岔路口与 loopInbox.promote 都在");
    const map = new Map();
    require("../hosts/shared/loop_methods.js").register({ set: (k, v) => map.set(k, v) }, dataRoot);
    check(map.has("loop.promote") && map.get("loop.promote").write === true, "LL-07 运行时方法 loop.promote 注册上（写）");
    const rp = await map.get("loop.promote").run({ runId: started.run.id, id: "rt-check" });
    check(rp.ok && rp.definition.id === "rt-check", "LL-07 loop.promote 真跑得通");
  }

  console.log("== LL-08 命令行 ==");
  {
    const cli = path.join(REPO, "scripts", "loop_library.js");
    const out1 = execFileSync(process.execPath, [cli, "--data-root", dataRoot, "--promote", started.run.id, "--id", "cli-check", "--title", "命令行固化的"], { encoding: "utf8" });
    check(out1.includes("已固化") && out1.includes("cli-check"), "LL-08 --promote 输出固化结果", out1.slice(0, 120));
    const out2 = execFileSync(process.execPath, [cli, "--data-root", dataRoot, "--list"], { encoding: "utf8" });
    check(out2.includes("two-step") === false && out2.includes("cli-check") && out2.includes("my-check"), "LL-08 --list 列出库里的 LOOP", out2.slice(0, 200));
    const out3 = execFileSync(process.execPath, [cli, "--data-root", dataRoot, "--show", "cli-check"], { encoding: "utf8" });
    check(out3.includes("LOOP cli-check") && out3.includes("human_gate") && out3.includes("固化自 run"), "LL-08 --show 打出节点与来源", out3.slice(0, 160));
    const out4 = execFileSync(process.execPath, [cli, "--data-root", dataRoot, "--run", "cli-check", "--gate", "approve", "--title", "命令行跑一条"], { encoding: "utf8" });
    check(out4.includes("状态 done") && out4.includes("产物："), "LL-08 --run --gate approve 跑完并打出产物", out4.slice(0, 200));
  }

  console.log(`\nprove_loop_library: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });