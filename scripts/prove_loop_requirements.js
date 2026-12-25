#!/usr/bin/env node
"use strict";

/**
 * prove_loop_requirements.js — 需求对象 + run 落盘 + 「今天需要你决定什么」（第 344 轮）。
 *
 * LR-01 run 落盘：save/load/list 过滤、坏文件不拖垮列表、remove
 * LR-02 需求创建：标题/loopId 必填，写进 <dataRoot>/loops/requirements.json
 * LR-03 起 run（platform-check，没人审批）→ 状态 waiting，run 文件落在 <dataRoot>/loops/runs/
 * LR-04 attachRun：需求状态跟着 run 走（waiting），产物 / 成本 / 当前 run 都记上；重复 attach 幂等
 * LR-05 「今天需要你决定什么」：停住的 gate 在列表里，带 runId / 节点 / 可执行动作 / 需求标题
 * LR-06 批准续批 → done，需求变 done，成本累加，产物 2 个；列表清零
 * LR-07 失败的 run：列表里出现 run_failed，带失败原因与重跑动作；attach 后需求 failed
 * LR-08 被挡 / 预算用尽的目标：列表里出现 goal_blocked（blocked 与 budget_exhausted 两种）
 * LR-09 命令行 loop_decisions.js --json 读同一份数据，输出条数与读模型一致
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const runner = require("../hosts/shared/loop/runner");
const templates = require("../hosts/shared/loop/templates");
const { createRunStore, runFile } = require("../hosts/shared/loop/run_store");
const requirements = require("../hosts/shared/loop/requirements");
const { decideToday, describeDecision } = require("../hosts/shared/loop/decisions");
const { createGoalStore } = require("../hosts/shared/goal_store");

const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 500))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-rq-" + tag + "-"));
}

async function main() {
  console.log("== LR-01 run 落盘 ==");
  {
    const dataRoot = tmpRoot("store");
    const store = createRunStore(dataRoot);
    const st = runner.initState({ id: "demo", version: 1, nodes: [{ id: "a", type: "script", title: "甲", run: "x" }] }, { k: 1 }, "lp-store-1");
    await store.save(st);
    const file = runFile(dataRoot, "lp-store-1");
    check(fs.existsSync(file) && file.includes(path.join("loops", "runs")), "LR-01 run 文件落在 <dataRoot>/loops/runs/<id>.json", file);
    const loaded = store.load("lp-store-1");
    check(loaded && loaded.id === "lp-store-1" && loaded.input.k === 1, "LR-01 load 读回同一条 run");
    await store.save({ ...st, id: "lp-store-2", status: "waiting" });
    check(store.list().length === 2, "LR-01 list 返回 2 条", store.list().length);
    check(store.list({ status: "waiting" }).length === 1 && store.list({ status: "waiting" })[0].id === "lp-store-2", "LR-01 list 按 status 过滤");
    fs.writeFileSync(path.join(store.dir, "broken.json"), "{not json", "utf8");
    check(store.list().length === 2, "LR-01 坏文件不让整张列表崩掉", store.list().length);
    const leftover = fs.readdirSync(store.dir).filter((n) => n.includes(".tmp-"));
    check(leftover.length === 0, "LR-01 写入用临时文件 + rename，不留 .tmp", leftover.join(","));
    check(store.remove("lp-store-2") === true && store.load("lp-store-2") === null, "LR-01 remove 删得掉");
  }

  console.log("== LR-02 需求创建 ==");
  {
    const dataRoot = tmpRoot("create");
    check(requirements.createRequirement({ dataRoot, title: "", loopId: "platform-check" }).error === "title_required", "LR-02 空标题被拒");
    check(requirements.createRequirement({ dataRoot, title: "做一件事", loopId: "" }).error === "loopId_required", "LR-02 缺 loopId 被拒");
    const r = requirements.createRequirement({ dataRoot, title: "平台自检一次", source: "cli", loopId: "platform-check", loopVersion: 1, input: { note: "手测" } });
    check(r.ok && /^rq-/.test(r.requirement.id), "LR-02 建出来带 rq- 前缀 id", r.requirement && r.requirement.id);
    check(r.requirement.state === "open" && r.requirement.source === "cli", "LR-02 初始状态 open，来源记上");
    const file = requirements.requirementsPath(dataRoot);
    check(fs.existsSync(file) && file.includes(path.join("loops", "requirements.json")), "LR-02 存在 <dataRoot>/loops/requirements.json", file);
    check(requirements.listRequirements(dataRoot).length === 1 && requirements.getRequirement(dataRoot, r.requirement.id).title === "平台自检一次", "LR-02 list/get 读得回");
  }

  console.log("== LR-03 起 run 停 gate，run 落盘 ==");
  const dataRoot = tmpRoot("full");
  const workdir = path.join(dataRoot, "work");
  const store = createRunStore(dataRoot);
  const reqRes = requirements.createRequirement({ dataRoot, title: "平台自检一次", source: "cli", loopId: "platform-check", loopVersion: 1 });
  const reqId = reqRes.requirement.id;
  const run1 = await runner.startRun({
    definition: templates.PLATFORM_CHECK,
    input: { workdir, requirementId: reqId },
    executors: { scripts: templates.platformScripts(workdir), agents: {} },
    store,
  });
  {
    check(run1.status === "waiting" && run1.cursor === "accept", "LR-03 没人审批 → waiting，cursor 停在 accept", run1.status + "/" + run1.cursor);
    const onDisk = store.load(run1.id);
    check(onDisk && onDisk.status === "waiting" && onDisk.nodes.accept.status === "waiting", "LR-03 run 状态真写进 data/loops/runs");
    check(decideToday({ dataRoot }).counts.gate === 1, "LR-04 没 attach 需求也在「今天要决定」里（按 run 事实，不靠需求）");
  }

  console.log("== LR-04 attachRun ==");
  {
    const att = requirements.attachRun({ dataRoot, requirementId: reqId, run: store.load(run1.id) });
    check(att.ok && att.requirement.state === "waiting", "LR-04 需求状态跟着 run 变成 waiting", att.requirement && att.requirement.state);
    check(att.requirement.currentRunId === run1.id && att.requirement.runs.length === 1, "LR-04 记下 currentRunId 与 runs[0]");
    check(att.requirement.runs[0].waitingNode === "accept" && att.requirement.runs[0].steps === 2, "LR-04 run 摘要带 waitingNode=accept、steps=2", JSON.stringify(att.requirement.runs[0]));
    check(att.requirement.artifacts.length === 1 && att.requirement.artifacts[0].name === "自检报告" && fs.existsSync(att.requirement.artifacts[0].path), "LR-04 产物（自检报告）记进需求且文件真实存在", JSON.stringify(att.requirement.artifacts));
    const again = requirements.attachRun({ dataRoot, requirementId: reqId, run: store.load(run1.id) });
    check(again.requirement.runs.length === 1 && again.requirement.artifacts.length === 1, "LR-04 同一条 run 重复 attach 幂等", again.requirement.runs.length + "/" + again.requirement.artifacts.length);
    check(requirements.attachRun({ dataRoot, requirementId: "rq-nope", run: store.load(run1.id) }).error === "requirement_not_found", "LR-04 不存在的需求如实报错");
  }

  console.log("== LR-05 今天需要你决定什么 ==");
  {
    const rep = decideToday({ dataRoot });
    const it = rep.items.find((x) => x.kind === "gate");
    check(Boolean(it) && it.runId === run1.id && it.node === "accept", "LR-05 读出停住的 gate（runId + 节点 accept）", JSON.stringify(it));
    check(it && it.requirementId === reqId && it.title.includes("平台自检一次"), "LR-05 标题带需求名，能对回需求", it && it.title);
    check(it && ["approve", "send_back", "rerun_from"].every((a) => it.actions.includes(a)), "LR-05 动作齐：approve / send_back / rerun_from", it && it.actions && it.actions.join(","));
    check(it && Array.isArray(it.artifacts) && it.artifacts.length === 1 && it.artifacts[0].name === "自检报告", "LR-05 决策项带着这一步的产物，不用再翻");
    check(typeof describeDecision(it) === "string" && describeDecision(it).includes("要你审批"), "LR-05 人话描述含 [要你审批]");
  }

  console.log("== LR-06 批准续批 → done ==");
  {
    const resumed = await runner.resumeRun({
      state: store.load(run1.id),
      definition: templates.PLATFORM_CHECK,
      executors: { scripts: templates.platformScripts(workdir), agents: {} },
      gate: async () => ({ decision: "approve", note: "看过了，可以归档" }),
      store,
    });
    check(resumed.status === "done" && resumed.nodes.archive.status === "done", "LR-06 批准后跑完，archive 完成", resumed.status + "/" + resumed.error);
    const att = requirements.attachRun({ dataRoot, requirementId: reqId, run: store.load(run1.id) });
    check(att.requirement.state === "done", "LR-06 需求跟着变成 done", att.requirement.state);
    check(att.requirement.artifacts.length === 2 && att.requirement.artifacts.some((a) => a.name === "归档记录"), "LR-06 产物累加到 2 个（自检报告 + 归档记录）", att.requirement.artifacts.length);
    check(att.requirement.cost.steps === 4 && att.requirement.cost.gateRounds === 1, "LR-06 成本：4 步（report + gate×2 + archive）、审批轮次 1", JSON.stringify(att.requirement.cost));
    const rep = decideToday({ dataRoot });
    check(rep.counts.gate === 0 && rep.counts.run_failed === 0 && rep.items.length === 0, "LR-06 批准完列表清零", JSON.stringify(rep.counts));
  }

  console.log("== LR-07 失败的 run ==");
  {
    const def = {
      id: "will-fail",
      title: "一条会失败的流程",
      version: 1,
      nodes: [
        { id: "a", type: "script", title: "会失败的脚本", run: "boom" },
        { id: "b", type: "script", title: "后面一步", run: "ok" },
      ],
    };
    const req2 = requirements.createRequirement({ dataRoot, title: "跑一条会失败的流程", source: "chat", loopId: "will-fail" });
    const st = await runner.startRun({
      definition: def,
      input: { requirementId: req2.requirement.id },
      executors: { scripts: { boom: async () => ({ ok: false, error: "脚本炸了：找不到输入文件" }), ok: async () => ({ ok: true, text: "不该跑到这" }) }, agents: {} },
      store,
    });
    check(st.status === "failed" && st.nodes.b.attempts === 0, "LR-07 失败停住，不往后跑", st.status);
    const att = requirements.attachRun({ dataRoot, requirementId: req2.requirement.id, run: st });
    check(att.requirement.state === "failed" && att.requirement.runs[0].failedNode === "a", "LR-07 需求变 failed，记下失败节点 a");
    const rep = decideToday({ dataRoot });
    const it = rep.items.find((x) => x.kind === "run_failed");
    check(Boolean(it) && it.runId === st.id && it.detail.includes("脚本炸了"), "LR-07 列表出现 run_failed，带失败原因", it && it.detail);
    check(it && it.actions.includes("rerun_from") && it.requirementId === req2.requirement.id, "LR-07 带 rerun_from 动作与需求 id");
  }

  console.log("== LR-08 被挡 / 预算用尽的目标 ==");
  {
    const gs = createGoalStore({ dataRoot });
    const g1 = gs.add({ title: "等客户回话的目标", success: "客户确认", budget: { turns: 5, minutes: 60 } });
    gs.update(g1.goal.id, { state: "blocked", blocker: "等对方回邮件，已催两次" });
    const g2 = gs.add({ title: "只剩一枪的目标", success: "跑完一次真实调用", budget: { turns: 1, minutes: 60 } });
    const stepped = gs.step(g2.goal.id, { evidence: "跑了一步，把预算用掉了" });
    check(stepped.ok && gs.budgetStatus(stepped.goal).exhausted, "LR-08 测试目标预算真用尽", JSON.stringify(gs.budgetStatus(stepped.goal)));
    const rep = decideToday({ dataRoot });
    const items = rep.items.filter((x) => x.kind === "goal_blocked");
    check(rep.counts.goal_blocked === 2 && items.length === 2, "LR-08 两条目标都进了列表", JSON.stringify(rep.counts));
    const blocked = items.find((x) => x.goalId === g1.goal.id);
    const exhausted = items.find((x) => x.goalId === g2.goal.id);
    check(blocked && blocked.why === "blocked" && blocked.detail.includes("等对方回邮件"), "LR-08 blocked 目标：原因原样带出", blocked && blocked.detail);
    check(exhausted && exhausted.why === "budget_exhausted" && exhausted.detail.includes("turns"), "LR-08 预算用尽目标：写明用的是哪项预算", exhausted && exhausted.detail);
    check(blocked && blocked.actions.includes("update_goal") && exhausted.actions.includes("close_goal"), "LR-08 目标项也带可做动作");
  }

  console.log("== LR-09 命令行读同一份数据 ==");
  {
    const out = execFileSync(process.execPath, [path.join(REPO, "scripts", "loop_decisions.js"), "--data-root", dataRoot, "--json"], { encoding: "utf8" });
    const parsed = JSON.parse(out);
    const direct = decideToday({ dataRoot });
    check(parsed.counts.total === direct.counts.total && parsed.counts.run_failed === 1 && parsed.counts.goal_blocked === 2, "LR-09 CLI --json 条数与读模型一致", JSON.stringify(parsed.counts));
    const text = execFileSync(process.execPath, [path.join(REPO, "scripts", "loop_decisions.js"), "--data-root", dataRoot], { encoding: "utf8" });
    check(text.includes("今天需要你决定什么") && text.includes("要你看一眼") && text.includes("目标被挡"), "LR-09 CLI 文本输出有人话分类", text.slice(0, 120));
    const empty = tmpRoot("empty");
    const t2 = execFileSync(process.execPath, [path.join(REPO, "scripts", "loop_decisions.js"), "--data-root", empty], { encoding: "utf8" });
    check(t2.includes("没有要你决定的事"), "LR-09 没数据就直说没有，不编", t2.slice(0, 80));
  }

  console.log(`\nprove_loop_requirements: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });