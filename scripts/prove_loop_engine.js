#!/usr/bin/env node
"use strict";

/**
 * prove_loop_engine.js — LOOP 引擎门禁（第 342 轮）。
 *
 * 取自 LoopForge 的三件事：交付流程是可版本对象（Agent / Script / Human gate 节点）、
 * 失败能回到指定步骤、人在 gate 上批准或打回某一步；且没有审批通道时真的会停下。
 *
 * LP-01 定义校验：缺 id/标题、未知类型、重复 id、agent 缺 role、script 缺 run、on_fail 指向不存在、sub_loop 明确不支持
 * LP-02 顺序执行：按节点顺序跑完，产物累积进 run，历史留痕
 * LP-03 脚本失败 → on_fail.goto 回到指定步骤重试，第二次成功
 * LP-04 超过 max_attempts → 老老实实 failed（不无限打转）
 * LP-05 没有审批通道 → 停在 human gate（waiting，cursor=gate）；resume + approve 才继续到 done
 * LP-06 人工打回 → 回到 send_back 指定步骤重跑，再批准才通过
 * LP-07 打回超过 max_rounds → failed（gate_rounds_exceeded）
 * LP-08 从任意节点重跑：之前的节点不动，从指定节点往前跑
 * LP-09 每次状态变化都落到 store；waiting 时 store 里也是 waiting
 * LP-10 wechat-content 模板：声明本身合法，且用假执行者能走完（选题→写稿→校验→审稿→人审→交付）
 * LP-11 命令行 demo：platform-check 不带 gate 停住 → 带 --resume --gate approve 续跑到 done，报告文件真的写了
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const defMod = require("../hosts/shared/loop/definition");
const runner = require("../hosts/shared/loop/runner");
const templates = require("../hosts/shared/loop/templates");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 400))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-"));
const ROOT = path.join(__dirname, "..");

function memStore() {
  const saved = [];
  return { saved, async save(s) { saved.push(s); } };
}

function def(nodes) {
  return { id: "t-loop", title: "测试 LOOP", version: 1, nodes };
}

async function main() {
  /* LP-01 校验 */
  {
    const v = (d) => defMod.validateDefinition(d);
    check(!v({ nodes: [] }).ok, "LP-01 缺 id/标题被拒");
    check(!v(def([{ id: "a", type: "magic" }])).ok, "LP-01 未知节点类型被拒");
    check(!v(def([{ id: "a", type: "script", run: "x" }, { id: "a", type: "script", run: "y" }])).ok, "LP-01 重复 id 被拒");
    check(!v(def([{ id: "a", type: "agent" }])).ok, "LP-01 agent 缺 role 被拒");
    check(!v(def([{ id: "a", type: "script" }])).ok, "LP-01 script 缺 run 被拒");
    check(!v(def([{ id: "a", type: "script", run: "x", on_fail: { goto: "nope" } }])).ok, "LP-01 on_fail.goto 指向不存在被拒");
    check(!v(def([{ id: "a", type: "sub_loop" }])).ok, "LP-01 sub_loop 明确报不支持（不装作能跑）");
    check(v(templates.PLATFORM_CHECK).ok && v(templates.WECHAT_CONTENT).ok, "LP-01 两个内置模板定义都合法");
  }

  /* LP-02 顺序执行 */
  {
    const order = [];
    const store = memStore();
    const s = await runner.startRun({
      definition: def([
        { id: "one", type: "script", title: "第一步", run: "s1" },
        { id: "two", type: "agent", title: "第二步", role: "writer" },
        { id: "three", type: "script", run: "s3" },
      ]),
      input: { topic: "t1" },
      executors: {
        scripts: {
          s1: async () => { order.push("s1"); return { ok: true, text: "one", artifacts: [{ name: "a1", path: "/tmp/a1", kind: "file" }] }; },
          s3: async () => { order.push("s3"); return { ok: true, text: "three" }; },
        },
        agents: { writer: async ({ input }) => { order.push("agent:" + input.topic); return { ok: true, text: "two" }; } },
      },
      store,
    });
    check(s.status === "done", "LP-02 跑完状态是 done", s.status + " " + s.error);
    check(order.join(",") === "s1,agent:t1,s3", "LP-02 按节点顺序执行且拿到输入", order.join(","));
    check(s.artifacts.length === 1 && s.artifacts[0].node === "one" && s.artifacts[0].name === "a1", "LP-02 产物累积进 run 且记着来自哪个节点");
    check(s.history.some((h) => h.node === "one" && h.event === "done"), "LP-02 历史留痕");
    check(store.saved.length >= 3, "LP-09 每一步状态都落到 store", store.saved.length);
    check(store.saved[store.saved.length - 1].status === "done", "LP-09 最后一次落盘是 done");
  }

  /* LP-03 失败重试（on_fail.goto 回上一步） */
  {
    let attempts = 0;
    const s = await runner.startRun({
      definition: def([
        { id: "draft", type: "script", run: "draft" },
        { id: "check", type: "script", run: "check", on_fail: { goto: "draft" }, max_attempts: 3 },
        { id: "end", type: "script", run: "end" },
      ]),
      executors: {
        scripts: {
          draft: async () => ({ ok: true, text: "drafted" }),
          check: async () => { attempts++; return attempts < 2 ? { ok: false, error: "还差 3 个小标题" } : { ok: true, text: "格式通过" }; },
          end: async () => ({ ok: true, text: "收工" }),
        },
      },
    });
    check(s.status === "done", "LP-03 校验失败一次、重写后通过，run 最终 done", s.status + " " + s.error);
    check(attempts === 2 && s.nodes.check.attempts === 2 && s.nodes.draft.attempts === 2, "LP-03 失败回到 draft 重跑（draft/check 各两次）", attempts + "/" + s.nodes.draft.attempts);
    check(s.nodes.end.status === "done", "LP-03 通过后继续往下走");
  }

  /* LP-04 超过 max_attempts → failed */
  {
    let n = 0;
    const s = await runner.startRun({
      definition: def([
        { id: "draft", type: "script", run: "draft" },
        { id: "check", type: "script", run: "check", on_fail: { goto: "draft" }, max_attempts: 2 },
      ]),
      executors: {
        scripts: {
          draft: async () => ({ ok: true }),
          check: async () => { n++; return { ok: false, error: "永远不过" }; },
        },
      },
    });
    check(s.status === "failed" && s.error === "永远不过", "LP-04 超过上限就 failed，带失败原因", s.status + " / " + s.error);
    check(n === 2, "LP-04 check 只跑了 max_attempts=2 次（不无限打转）", n);
  }

  /* LP-05 没有审批通道 → 真的停 */
  {
    const store = memStore();
    const base = {
      definition: def([
        { id: "report", type: "script", run: "report" },
        { id: "accept", type: "human_gate", title: "人审批" },
        { id: "archive", type: "script", run: "archive" },
      ]),
      executors: { scripts: { report: async () => ({ ok: true, text: "写好" }), archive: async () => ({ ok: true, text: "归档" }) } },
      store,
    };
    const waiting = await runner.startRun(base);
    check(waiting.status === "waiting" && waiting.cursor === "accept", "LP-05 没审批通道时停在 human gate（waiting）", waiting.status + " @" + waiting.cursor);
    check(waiting.nodes.archive.status === "pending", "LP-05 审批前后面的节点没跑");
    check(store.saved[store.saved.length - 1].status === "waiting", "LP-09 停住的状态也落了盘（可断电续批）");
    const done = await runner.resumeRun({ ...base, state: waiting, gate: async () => ({ decision: "approve" }) });
    check(done.status === "done" && done.nodes.accept.status === "done" && done.nodes.archive.status === "done", "LP-05 续批 approve 后继续跑完", done.status + " " + done.error);
    check(done.nodes.report.attempts === 1, "LP-05 续批不会把审批前的节点重跑一遍", done.nodes.report.attempts);
  }

  /* LP-06 人工打回 */
  {
    let draftRuns = 0;
    const base = {
      definition: def([
        { id: "draft", type: "script", run: "draft" },
        { id: "gate", type: "human_gate", send_back: "draft", max_rounds: 3 },
        { id: "deliver", type: "script", run: "deliver" },
      ]),
      executors: {
        scripts: {
          draft: async () => { draftRuns++; return { ok: true, text: "第" + draftRuns + "稿" }; },
          deliver: async () => ({ ok: true, text: "已交付" }),
        },
      },
    };
    let first = true;
    const s = await runner.startRun({
      ...base,
      gate: async () => {
        if (first) { first = false; return { decision: "send_back", message: "再改改" }; }
        return { decision: "approve" };
      },
    });
    check(s.status === "done", "LP-06 打回一次后再批准，最终 done", s.status + " " + s.error);
    check(draftRuns === 2 && s.nodes.gate.attempts === 2, "LP-06 打回真的回到写稿重跑（draft×2 / gate×2）", draftRuns + "/" + s.nodes.gate.attempts);
    check(s.nodes.gate.history === undefined && s.history.filter((h) => h.event === "send_back").length === 1, "LP-06 打回留痕");
  }

  /* LP-07 打回超上限 */
  {
    const s = await runner.startRun({
      definition: def([
        { id: "draft", type: "script", run: "draft" },
        { id: "gate", type: "human_gate", send_back: "draft", max_rounds: 2 },
      ]),
      executors: { scripts: { draft: async () => ({ ok: true }) } },
      gate: async () => ({ decision: "send_back" }),
    });
    check(s.status === "failed" && s.error === "gate_rounds_exceeded", "LP-07 打回超过 max_rounds 就 failed（不无限来回）", s.status + " / " + s.error);
  }

  /* LP-08 从任意节点重跑 */
  {
    const ran = [];
    const base = {
      definition: def([
        { id: "a", type: "script", run: "a" },
        { id: "b", type: "script", run: "b" },
        { id: "c", type: "script", run: "c" },
      ]),
      executors: { scripts: { a: async () => { ran.push("a"); return { ok: true }; }, b: async () => { ran.push("b"); return { ok: true }; }, c: async () => { ran.push("c"); return { ok: true }; } } },
    };
    const s = await runner.startRun(base);
    const again = await runner.resumeRun({ ...base, state: s, fromNode: "b" });
    check(again.status === "done", "LP-08 从 b 重跑能跑完", again.status);
    check(ran.join(",") === "a,b,c,b,c", "LP-08 之前的 a 不重跑，从 b 往前跑", ran.join(","));
    check(again.nodes.a.attempts === 1 && again.nodes.b.attempts === 2, "LP-08 attempts 如实累计");
  }

  /* LP-10 wechat-content 模板用假执行者走通 */
  {
    const seen = [];
    const s = await runner.startRun({
      definition: templates.WECHAT_CONTENT,
      input: { topicId: "tp-1" },
      executors: {
        agents: {
          选题: async ({ input }) => { seen.push("选题:" + input.topicId); return { ok: true, text: "选题 tp-1", artifacts: [{ name: "选题", path: "data/topics/tp-1.json", kind: "file" }] }; },
          写稿: async () => { seen.push("写稿"); return { ok: true, text: "稿件 v1", artifacts: [{ name: "稿件", path: "data/articles/a1.md", kind: "file" }] }; },
          审稿: async () => { seen.push("审稿"); return { ok: true, text: "审稿通过" }; },
        },
        scripts: {
          wechat_format_check: async () => { seen.push("格式校验"); return { ok: true, text: "格式合格" }; },
          wechat_deliver: async () => { seen.push("交付"); return { ok: true, text: "已交付草稿箱" }; },
        },
      },
      gate: async () => ({ decision: "approve", note: "可以发" }),
    });
    check(s.status === "done", "LP-10 公众号 LOOP 用假执行者走通全链", s.status + " " + s.error);
    check(seen.join(",") === "选题:tp-1,写稿,格式校验,审稿,交付", "LP-10 节点顺序对：选题→写稿→校验→审稿→交付", seen.join(","));
    check(s.artifacts.length === 2 && s.artifacts[1].node === "draft", "LP-10 产物带上来源节点");
    check(s.nodes.gate.attempts === 1, "LP-10 人审确实走了一遍 gate");
  }

  /* LP-11 CLI demo：停 → 续批 */
  {
    const wd = path.join(TMP, "cli-demo");
    const stop = spawnSync(process.execPath, [path.join(ROOT, "scripts/loop_run.js"), "--template", "platform-check", "--workdir", wd], { encoding: "utf8" });
    check(stop.status === 0 && /状态 waiting/.test(stop.stdout), "LP-11 命令行不带 gate 时停在人工审批", stop.stdout + stop.stderr);
    check(fs.existsSync(path.join(wd, "platform-check-report.md")), "LP-11 报告文件真的写了（不靠模型）");
    const files = fs.readdirSync(path.join(wd, ".loop-runs")).filter((f) => f.endsWith(".json"));
    check(files.length === 1, "LP-11 run 状态落了盘", files.length);
    const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/loop_run.js"), "--resume", path.join(wd, ".loop-runs", files[0]), "--workdir", wd, "--gate", "approve"], { encoding: "utf8" });
    check(res.status === 0 && /状态 done/.test(res.stdout), "LP-11 --resume + approve 续跑到 done", res.stdout + res.stderr);
    check(fs.existsSync(path.join(wd, "platform-check-archive.txt")), "LP-11 批准后归档文件写了");
  }

  console.log(`\nprove_loop_engine: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });