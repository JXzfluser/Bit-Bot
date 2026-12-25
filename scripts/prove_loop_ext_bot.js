#!/usr/bin/env node
"use strict";

/**
 * prove_loop_ext_bot.js — 角色 = 外援 Bot（第 347 轮）：agent 节点声明 engine/permission 后由本机外援当执行器。
 *
 * 全部走真链路 + tmp dataRoot；外援执行本身注入 runLocalAgent 替身（不联网、不 spawn、不花钱），
 * 替身收到的入参就是真 executeLocalAgent 的入参形状（record/spec/prompt/cwd/dataRoot/timeoutMs/extraCtx）。
 *
 * LB-01 定义校验与归一：engine / permission / modelSource / model / cwd；没有 engine 的老写法不受影响
 * LB-02 外援执行者：规格 → 入参 → 结果；任务/背景/前面步骤都拼进正文；失败如实带回错误码、人话与已做证据
 * LB-03 runner 路由：声明 engine 的节点走 localAgent，没声明的照旧按 role；没挂外援执行者如实失败
 * LB-04 内置模板 ext-bot-handoff 全链：Claude(plan) 出方案 → 停 gate → 人批准 → Codex(workspace) 动手 → done
 * LB-05 打回：gate 打回 → Claude 重跑一次 → 停回门口
 * LB-06 执行者装配：模板合法、有外援节点时挂 localAgent、普通流程不挂、未知流程仍 loop_not_runnable
 * LB-07 固化后仍能跑：把成功的 ext-bot run 固化为库版本 → 用库版本再跑一条并批准到 done
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const definition = require("../hosts/shared/loop/definition");
const runner = require("../hosts/shared/loop/runner");
const templates = require("../hosts/shared/loop/templates");
const inbox = require("../hosts/shared/loop/inbox_service");
const library = require("../hosts/shared/loop/library");
const extExec = require("../hosts/shared/loop/local_agent_executors");
const localAgentBot = require("../hosts/shared/local_agent_bot");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 600))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-ext-" + tag + "-"));
}

/** 替身：按引擎回不同文本，记下每次入参；可让某引擎失败。 */
function fakeRunner(opts) {
  const o = opts || {};
  const calls = [];
  const fn = async (input) => {
    calls.push(input);
    const engine = input.spec.engine;
    if (o.failEngine === engine) {
      return { ok: false, error: "local_agent_engine_unsupported", error_hint: "当前还不会驱动 " + engine, text: "做了一半", cancelled: false, changedFiles: [{ path: "half.txt", kind: "create" }], permissionRequests: [] };
    }
    if (o.cancelEngine === engine) {
      return { ok: false, error: "cancelled", error_hint: "", text: "停了", cancelled: true, changedFiles: [], permissionRequests: [] };
    }
    const dir = input.cwd || ".";
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, engine + "-out.md");
    fs.writeFileSync(file, "# " + engine + "\n" + input.prompt + "\n", "utf8");
    return {
      ok: true,
      text: engine + " 完成了：" + String(input.prompt).split("\n")[0].slice(0, 40),
      artifacts: [{ name: engine + "-out.md", path: file, kind: "file_change", change: "create" }],
      cwd: dir,
      engineSessionId: "sess-" + engine,
      changedFiles: [{ path: engine + "-out.md", kind: "create" }],
      worklog: [{ step: "write" }],
      usage: { tokens: 12 },
    };
  };
  fn.calls = calls;
  return fn;
}

async function main() {
  console.log("== LB-01 定义校验与归一 ==");
  {
    const def = {
      id: "two-bots",
      title: "两个外援",
      nodes: [
        { id: "plan", type: "agent", title: "出方案", engine: "Claude", permission: "plan", modelSource: "model", model: "claude-sonnet-4-5", cwd: "/tmp/work", prompt: "先看再写" },
        { id: "build", type: "agent", title: "动手", role: "写稿", engine: "codex", prompt: "动手" },
      ],
    };
    const v = definition.validateDefinition(def);
    check(v.ok, "LB-01 外援节点定义合法（engine 大小写不敏感、有 engine 可不写 role）", JSON.stringify(v.errors));
    const n = definition.normalizeDefinition(def);
    check(n.nodes[0].engine === "claude" && n.nodes[0].permission === "plan" && n.nodes[0].modelSource === "model" && n.nodes[0].model === "claude-sonnet-4-5" && n.nodes[0].cwd === "/tmp/work", "LB-01 归一保留 engine/permission/modelSource/model/cwd", JSON.stringify(n.nodes[0]));
    check(n.nodes[0].role === "plan" && n.nodes[1].role === "写稿", "LB-01 没写 role 的外援节点默认用节点 id 当角色名；写了就保留", JSON.stringify([n.nodes[0].role, n.nodes[1].role]));
    const n2 = definition.normalizeDefinition({ id: "x", title: "x", nodes: [{ id: "a", type: "agent", role: "选题", engine: "claude", modelSource: "project", model: "ignored" }] });
    check(!("model" in n2.nodes[0]), "LB-01 modelSource=project 时 model 被清掉（同 local_agent_bot 规格）");
    const vUnknown = definition.validateDefinition({ id: "x", title: "x", nodes: [{ id: "a", type: "agent", engine: "gemini-cli" }] });
    check(!vUnknown.ok && vUnknown.errors.some((e) => e.includes("engine 不认识")), "LB-01 不认识的 engine 被拒", JSON.stringify(vUnknown.errors));
    const vPerm = definition.validateDefinition({ id: "x", title: "x", nodes: [{ id: "a", type: "agent", engine: "claude", permission: "yolo" }] });
    check(!vPerm.ok && vPerm.errors.some((e) => e.includes("permission 非法")), "LB-01 非法 permission 被拒");
    const vModel = definition.validateDefinition({ id: "x", title: "x", nodes: [{ id: "a", type: "agent", engine: "claude", modelSource: "model" }] });
    check(!vModel.ok && vModel.errors.some((e) => e.includes("缺少 model")), "LB-01 modelSource=model 没给 model 被拒");
    const vNoRole = definition.validateDefinition({ id: "x", title: "x", nodes: [{ id: "a", type: "agent" }] });
    check(!vNoRole.ok && vNoRole.errors.some((e) => e.includes("缺少 role（或声明 engine")), "LB-01 既没 role 也没 engine 的 agent 仍被拒");
    const vOld = definition.validateDefinition({ id: "x", title: "x", nodes: [{ id: "a", type: "agent", role: "写稿" }] });
    check(vOld.ok, "LB-01 老写法（只有 role）不受影响");
    const vCwd = definition.validateDefinition({ id: "x", title: "x", nodes: [{ id: "a", type: "agent", engine: "claude", cwd: 123 }] });
    check(!vCwd.ok && vCwd.errors.some((e) => e.includes("cwd 必须是字符串")), "LB-01 cwd 非字符串被拒");
  }

  console.log("== LB-02 外援执行者 ==");
  {
    const node = { id: "plan", type: "agent", title: "出方案", role: "方案", engine: "claude", permission: "plan", modelSource: "project", prompt: "先读项目出方案" };
    const spec = extExec.specFromNode(node);
    check(spec.kind === "local_agent" && spec.engine === "claude" && spec.permission === "plan" && spec.modelSource === "project" && spec.model === "", "LB-02 节点 → local_agent 规格", JSON.stringify(spec));
    check(localAgentBot.validateLocalAgentBot(spec).ok, "LB-02 规格过 local_agent_bot 校验");
    check(extExec.specFromNode({ id: "b", type: "agent", engine: "nope" }).engine === "nope" && !localAgentBot.validateLocalAgentBot(extExec.specFromNode({ id: "b", type: "agent", engine: "nope" })).ok, "LB-02 非法 engine 不偷偷改默认，交给校验报错");

    const fake = fakeRunner();
    const exec = extExec.localAgentExecutor({ runLocalAgent: fake, dataRoot: tmpRoot("exec"), cwd: "/tmp/ext-default-cwd" });
    const state = { id: "lp-x", nodes: { prev: { title: "上一步", status: "done", text: "上一步的结论：改 README" } } };
    const res = await exec({ node, input: { prompt: "给 README 加安装说明", context: "仓库是 BitBot" }, state: { id: "lp-x", nodes: {} } });
    check(res.ok && res.text.includes("claude 完成了") && res.engine === "claude" && res.engineSessionId === "sess-claude", "LB-02 跑成功带回正文 / 引擎 / 会话", JSON.stringify({ ok: res.ok, e: res.error }));
    check(res.artifacts.length === 1 && fs.existsSync(res.artifacts[0].path), "LB-02 改动文件当产物带回且真写出");
    const call = fake.calls[0];
    check(call.record.kind === "local_agent" && call.record.id === "loop-node:lp-x:plan" && call.spec.engine === "claude" && call.spec.permission === "plan", "LB-02 传给 executeLocalAgent 的 record/spec 形状对", JSON.stringify({ k: call.record.kind, id: call.record.id }));
    check(call.cwd === "/tmp/ext-default-cwd" && String(call.dataRoot || "").includes("bitbot-loop-ext-") && call.timeoutMs > 0 && call.extraCtx && typeof call.extraCtx === "object", "LB-02 cwd / dataRoot / timeoutMs / extraCtx 都带上", JSON.stringify({ cwd: call.cwd, dr: call.dataRoot, t: call.timeoutMs }));
    check(call.prompt.includes("先读项目出方案") && call.prompt.includes("【任务】\n给 README 加安装说明") && call.prompt.includes("【背景】\n仓库是 BitBot"), "LB-02 正文 = 节点 prompt + 任务 + 背景", call.prompt);

    const fake2 = fakeRunner();
    const exec2 = extExec.localAgentExecutor({ runLocalAgent: fake2 });
    await exec2({ node, input: {}, state, workdir: "/tmp/wd" });
    check(fake2.calls[0].prompt.includes("【前面步骤的结果】") && fake2.calls[0].prompt.includes("上一步的结论：改 README"), "LB-02 已完成步骤的结论拼进正文（接力不靠人传话）", fake2.calls[0].prompt);
    check(fake2.calls[0].cwd === "/tmp/wd", "LB-02 节点没写 cwd 时用 run 的 workdir");

    const failExec = extExec.localAgentExecutor({ runLocalAgent: fakeRunner({ failEngine: "codex" }) });
    const f = await failExec({ node: { id: "b", type: "agent", engine: "codex", title: "动手" }, input: {}, state: { id: "lp-y", nodes: {} } });
    check(f.ok === false && f.error_code === "local_agent_engine_unsupported" && f.error.includes("当前还不会驱动 codex") && f.error.includes("做了一半"), "LB-02 失败如实带回错误码 + 人话 + 它说过的话", f.error);
    check(f.changedFiles.length === 1 && f.changedFiles[0].path === "half.txt", "LB-02 失败时做过的事（改动文件）也带回");
    const c = await extExec.localAgentExecutor({ runLocalAgent: fakeRunner({ cancelEngine: "claude" }) })({ node, input: {}, state: { id: "lp-z", nodes: {} } });
    check(c.ok === false && c.cancelled === true && c.error.includes("已停止"), "LB-02 被停止标记为已停止", c.error);
    const threw = await extExec.localAgentExecutor({ runLocalAgent: () => { throw new Error("boom"); } })({ node, input: {}, state: { id: "lp-t", nodes: {} } });
    check(threw.ok === false && threw.error.includes("local_agent_threw") && threw.error.includes("boom"), "LB-02 替身抛错被兜住并如实回报");
    check(typeof extExec.localAgentExecutor({}).execLocalAgentNode === "function" || typeof extExec.localAgentExecutor({}) === "function", "LB-02 不传替身时造出真 executeLocalAgent 版本");
    check(extExec.isExternalBotNode(node) === true && extExec.isExternalBotNode({ id: "a", type: "agent", role: "写稿" }) === false, "LB-02 isExternalBotNode 只认声明 engine 的 agent 节点");
  }

  console.log("== LB-03 runner 路由 ==");
  {
    const def = {
      id: "mixed",
      title: "混合节点",
      nodes: [
        { id: "plan", type: "agent", engine: "claude", permission: "plan", prompt: "出方案" },
        { id: "draft", type: "agent", role: "写稿", prompt: "写稿" },
        { id: "done-gate", type: "human_gate", title: "人看" },
      ],
    };
    const seen = [];
    const st = await runner.startRun({
      definition: def,
      input: {},
      executors: {
        agents: { 写稿: async ({ prompt }) => { seen.push("role:" + prompt); return { ok: true, text: "稿子" }; } },
        scripts: {},
        /* 第 348 轮：这条用例以前没给 workdir，替身按进程 cwd 写文件（落到仓库根，沙箱一拒就假失败）。 */
        workdir: tmpRoot("lb03"),
        localAgent: extExec.localAgentExecutor({ runLocalAgent: fakeRunner() }),
      },
    });
    check(st.status === "waiting" && st.nodes.plan.status === "done" && st.nodes.draft.status === "done", "LB-03 引擎节点走 localAgent、role 节点走 agents，跑到 gate 停下", JSON.stringify({ s: st.status, e: st.error }));
    check(seen.length === 1 && seen[0] === "role:写稿", "LB-03 role 节点没被外援抢走", JSON.stringify(seen));
    check(st.nodes.plan.text.includes("claude 完成了") && st.nodes.draft.text === "稿子", "LB-03 两个节点的结果各归各位");
    const st2 = await runner.startRun({ definition: def, input: {}, executors: { agents: {}, scripts: {} } });
    check(st2.status === "failed" && String(st2.error).includes("没有接外援执行者（localAgent）") && String(st2.error).includes("plan"), "LB-03 没挂外援执行者时如实失败并点名节点", st2.error);
  }

  console.log("== LB-04 内置模板 ext-bot-handoff 全链 ==");
  const dataRoot = tmpRoot("handoff");
  let doneRun = null;
  {
    const tpl = templates.getTemplate("ext-bot-handoff");
    check(tpl && definition.validateDefinition(tpl).ok, "LB-04 模板 ext-bot-handoff 存在且合法", JSON.stringify(tpl && definition.validateDefinition(tpl).errors));
    check(tpl.nodes[0].engine === "claude" && tpl.nodes[0].permission === "plan" && tpl.nodes[2].engine === "codex" && tpl.nodes[2].permission === "workspace", "LB-04 Claude 只读(plan) → 人看 → Codex 动手(workspace)");
    const fake = fakeRunner();
    const started = await inbox.startLoopRun({ dataRoot, loopId: "ext-bot-handoff", title: "给 README 加安装说明", input: { prompt: "给 README 加安装说明" }, runLocalAgent: fake });
    check(started.ok && started.run.status === "waiting" && started.run.cursor === "accept", "LB-04 起 run → Claude 跑完 → 停在人工审批", started.error || (started.run && started.run.status));
    check(fake.calls.length === 1 && fake.calls[0].spec.engine === "claude" && fake.calls[0].spec.permission === "plan", "LB-04 审批前只跑了 Claude，没提前跑 Codex", fake.calls.map((c) => c.spec.engine).join(","));
    check(started.run.nodes.plan.status === "done" && started.run.nodes.plan.text.includes("claude 完成了") && started.run.nodes.build.status === "pending", "LB-04 方案节点 done、动手节点还 pending");
    check(fake.calls[0].prompt.includes("【任务】\n给 README 加安装说明"), "LB-04 任务正文带进 Claude 的 prompt", fake.calls[0].prompt.slice(0, 200));
    check(started.requirement.state === "waiting" && started.requirement.loopId === "ext-bot-handoff", "LB-04 需求记 waiting");
    const wd = started.run.input.workdir;
    check(String(wd).includes(path.join("loops", "work")), "LB-04 缺省工作目录在 dataRoot/loops/work/<需求> 下", wd);
    const inbox1 = inbox.listInbox({ dataRoot });
    check(inbox1.counts.gate === 1 && inbox1.items[0].node === "accept", "LB-04 收件箱里出现这张审批卡");

    const approved = await inbox.answerGate({ dataRoot, runId: started.run.id, action: "approve", note: "方案可以", runLocalAgent: fake });
    check(approved.ok && approved.status === "done" && approved.run.nodes.build.status === "done", "LB-04 批准 → Codex 动手 → done", approved.error || approved.status);
    check(fake.calls.length === 2 && fake.calls[1].spec.engine === "codex" && fake.calls[1].spec.permission === "workspace", "LB-04 批准后才轮到 Codex（workspace 档）", fake.calls.map((c) => c.spec.engine).join(","));
    check(fake.calls[1].prompt.includes("【前面步骤的结果】") && fake.calls[1].prompt.includes("claude 完成了"), "LB-04 Codex 拿到了 Claude 的方案摘要（接力）", fake.calls[1].prompt.slice(0, 240));
    check(fake.calls[1].cwd === fake.calls[0].cwd && fake.calls[1].cwd === wd, "LB-04 两个外援在同一个工作目录里接力", JSON.stringify([fake.calls[0].cwd, fake.calls[1].cwd, wd]));
    const arts = approved.run.artifacts || [];
    check(arts.length === 2 && arts.every((a) => fs.existsSync(a.path)) && arts[0].node === "plan" && arts[1].node === "build", "LB-04 两步产物都落盘并记到 run", JSON.stringify(arts.map((a) => a.name)));
    check(approved.requirement.state === "done" && approved.requirement.cost.steps >= 3, "LB-04 需求 done、成本计入步骤", JSON.stringify(approved.requirement && approved.requirement.cost));
    check(inbox.listInbox({ dataRoot }).counts.gate === 0, "LB-04 跑完收件箱清零");
    doneRun = approved.run;
  }

  console.log("== LB-05 打回 ==");
  {
    const root = tmpRoot("sendback");
    const fake = fakeRunner();
    const st = await inbox.startLoopRun({ dataRoot: root, loopId: "ext-bot-handoff", title: "打回一次", input: { prompt: "换个方案" }, runLocalAgent: fake });
    const back = await inbox.answerGate({ dataRoot: root, runId: st.run.id, action: "send_back", note: "方案太大，重出", runLocalAgent: fake });
    check(back.ok && back.status === "waiting" && back.run.cursor === "accept", "LB-05 打回 → 重跑 Claude → 停回门口", back.error || (back.run && back.run.status));
    check(fake.calls.filter((c) => c.spec.engine === "claude").length === 2 && fake.calls.filter((c) => c.spec.engine === "codex").length === 0, "LB-05 Claude 重跑了一次，Codex 还没动", fake.calls.map((c) => c.spec.engine).join(","));
    check(back.run.nodes.accept.decisions === 1, "LB-05 只记人做了一个决定（decisions=1）", back.run.nodes.accept.decisions);
    const again = await inbox.answerGate({ dataRoot: root, runId: st.run.id, action: "approve", runLocalAgent: fake });
    check(again.ok && again.status === "done" && fake.calls.filter((c) => c.spec.engine === "codex").length === 1, "LB-05 再批准 → Codex 动手一次 → done");
  }

  console.log("== LB-06 执行者装配 ==");
  {
    /* 第 348 轮：内置模板增到 6 条（加了三条条件路由/子流程模板），这里只保证老三条还在。 */
    check(["platform-check", "wechat-content", "ext-bot-handoff"].every((id) => templates.listTemplates().includes(id)), "LB-06 内置模板列表里老三条都在", templates.listTemplates().join(","));
    const tpl = templates.getTemplate("ext-bot-handoff");
    const ex = inbox.resolveExecutors({ dataRoot, definition: tpl, run: { input: {} } });
    check(ex.ok && typeof ex.executors.localAgent === "function" && ex.executors.workdir, "LB-06 外援节点定义自动挂上 localAgent（默认真 executeLocalAgent）");
    const plain = inbox.resolveExecutors({ dataRoot, definition: templates.getTemplate("platform-check"), run: { input: {} } });
    check(plain.ok && !("localAgent" in plain.executors), "LB-06 没有外援节点的流程不挂 localAgent");
    const unknown = inbox.resolveExecutors({ dataRoot, definition: { id: "whatever", title: "x", nodes: [{ id: "s", type: "script", run: "nope" }] }, run: { input: {} } });
    check(unknown.ok === false && unknown.error === "loop_not_runnable", "LB-06 未知且无外援节点的流程仍 loop_not_runnable");
    const libMethods = new Map();
    require("../hosts/shared/loop_methods.js").register({ set: (k, v) => libMethods.set(k, v) }, dataRoot);
    check(libMethods.has("loop.inbox.start") && libMethods.has("loop.inbox.answer") && libMethods.has("loop.promote"), "LB-06 运行时方法入口齐（start/answer/promote）");
    check(extExec.definitionHasExternalBot(tpl) === true && extExec.definitionHasExternalBot(templates.getTemplate("wechat-content")) === false, "LB-06 definitionHasExternalBot 判定对");
  }

  console.log("== LB-07 固化后仍能跑 ==");
  {
    const p = inbox.promoteRun({ dataRoot, runId: doneRun.id });
    check(p.ok && p.definition.id === "ext-bot-handoff" && p.definition.base === "ext-bot-handoff" && p.definition.nodes[0].engine === "claude", "LB-07 成功的 ext-bot run 固化成库版本（engine 字段保留）", JSON.stringify(p.definition && { id: p.definition.id, base: p.definition.base, e: p.definition.nodes[0].engine }));
    check(p.definition.version === 2, "LB-07 固化为 v2", p.definition.version);
    const fake = fakeRunner();
    const st = await inbox.startLoopRun({ dataRoot, loopId: "ext-bot-handoff", title: "用固化版再跑", input: { prompt: "再跑一次" }, runLocalAgent: fake });
    check(st.ok && st.run.status === "waiting" && st.run.version === 2, "LB-07 用库版本起第二条 → 停在 gate", st.error || st.run.status);
    const dn = await inbox.answerGate({ dataRoot, runId: st.run.id, action: "approve", runLocalAgent: fake });
    check(dn.ok && dn.status === "done" && fake.calls.map((c) => c.spec.engine).join(",") === "claude,codex", "LB-07 库里固化的外援 LOOP 也能 Claude → Codex 跑完", dn.error || dn.status);
    check(library.resolveDefinition(dataRoot, "ext-bot-handoff").version === 2, "LB-07 解析到库版本 v2");
  }

  console.log(`\nprove_loop_ext_bot: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });