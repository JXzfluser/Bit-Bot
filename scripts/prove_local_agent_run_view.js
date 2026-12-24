#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_run_view.js — 外援「工作过程」面板门禁（第 330 轮）。
 *
 * RV-01 run_view 归一：步骤/文件字段、状态映射、体积封顶、空输入返回 null。
 * RV-02 diff 取证：真 git 仓库里改动的文件拿到 +/- 行；新建文件也能看到内容；
 *       非仓库/目录外路径安静返回空串（不伪造 diff）。
 * RV-03 单聊串起来：真 Pi fake CLI 跑一轮后，助手消息带 local_agent_run，
 *       步骤来自真实工具事件，文件带真实 diff；纯正文回合不挂空面板。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const runView = require("../hosts/shared/local_agent/run_view");
const { buildRunView, MAX_STEPS, MAX_DIFF } = runView;
const { fillDiffs } = require("../hosts/shared/local_agent/diff");
const chat = require("../hosts/shared/local_agent/chat");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-la-run-"));
const LOG = path.join(TMP, "fake.log");

function writeFake(name, source) {
  const js = path.join(TMP, name + ".cjs");
  fs.writeFileSync(js, source, "utf8");
  const sh = path.join(TMP, name);
  const q = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
  fs.writeFileSync(sh, "#!/bin/sh\nexec " + q(process.execPath) + " " + q(js) + ' "$@"\n', { mode: 0o755 });
  fs.chmodSync(sh, 0o755);
  return sh;
}

const fakePi = writeFake("pi-run-fake", `
"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  try { fs.appendFileSync(process.env.BITBOT_CHAT_FAKE_LOG, JSON.stringify({ prompt: input }) + "\\n"); } catch (_) {}
  const out = (o) => console.log(JSON.stringify(o));
  out({ type: "session", id: "run-view-session", cwd: process.cwd() });
  if (/WRITE_FILE/.test(input)) {
    out({ type: "tool_execution_start", toolName: "read", args: { path: "note.txt" } });
    out({ type: "tool_execution_end", toolName: "read", isError: false, result: "ok" });
    fs.writeFileSync(process.cwd() + "/run-view.txt", "hello run view", "utf8");
    out({ type: "tool_execution_start", toolName: "write", args: { path: "run-view.txt" } });
    out({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall: { name: "write", arguments: { path: "run-view.txt" } } } });
    out({ type: "tool_execution_end", toolName: "write", isError: false, result: "ok" });
    out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "RUN_VIEW_OK wrote file" } });
  } else {
    out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "RUN_VIEW_PLAIN" } });
  }
  out({ type: "agent_end" });
});
`);

(async () => {
  /* RV-01 归一与封顶 */
  {
    const empty = buildRunView({ engine: "pi", worklog: [], changedFiles: [] });
    check(empty === null, "RV-01 没有步骤也没有文件时返回 null（不挂空面板）", JSON.stringify(empty));

    const long = "x".repeat(400);
    const many = [];
    for (let i = 0; i < 40; i++) many.push({ kind: "tool", name: "tool" + i, status: i === 0 ? "done" : "failed", summary: long });
    const files = [];
    for (let i = 0; i < 20; i++) files.push({ path: "/tmp/f" + i + ".js", kind: i === 0 ? "add" : "edit", diff: long });
    const rv = buildRunView({ engine: "claude", worklog: many, changedFiles: files });
    check(rv && rv.steps.length === MAX_STEPS && rv.stepCount === MAX_STEPS, "RV-01 步骤封顶 " + MAX_STEPS + " 条", rv && rv.steps.length);
    check(rv && rv.files.length === 8 && rv.fileCount === 8, "RV-01 文件封顶 8 个", rv && rv.files.length);
    check(rv.steps[0].status === "ok" && rv.steps[1].status === "fail", "RV-01 done→ok / failed→fail 状态归一", JSON.stringify(rv.steps.slice(0, 2)));
    check(rv.steps[0].summary.length <= 160 && rv.files[0].diff.length <= MAX_DIFF, "RV-01 摘要与 diff 截断", rv.steps[0].summary.length + "/" + rv.files[0].diff.length);
    check(rv.files[0].kind === "add" && rv.files[1].kind === "edit", "RV-01 文件类型归一", JSON.stringify(rv.files.slice(0, 2).map((f) => f.kind)));
    const plan = buildRunView({ worklog: [{ kind: "plan", name: "先看 README", status: "completed" }] });
    check(plan && plan.steps[0].kind === "plan" && plan.steps[0].status === "ok" && plan.steps[0].name === "先看 README", "RV-01 计划步骤保留文本并归一状态", JSON.stringify(plan && plan.steps[0]));
  }

  /* RV-02 真实 diff */
  {
    const repo = path.join(TMP, "repo");
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n", "utf8");
    execFileSync("git", ["-C", repo, "init", "-q"]);
    execFileSync("git", ["-C", repo, "add", "a.txt"]);
    execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
    fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo-changed\n", "utf8");
    fs.writeFileSync(path.join(repo, "new.txt"), "brand new\n", "utf8");

    const filled = await fillDiffs(repo, [
      { path: path.join(repo, "a.txt"), kind: "edit", diff: "" },
      { path: "new.txt", kind: "add", diff: "" },
      { path: path.join(TMP, "outside.txt"), kind: "edit", diff: "" },
    ]);
    check(/-\s*two/.test(filled[0].diff) && /\+\s*two-changed/.test(filled[0].diff), "RV-02 已跟踪文件拿到真实 +/- 行", filled[0].diff.slice(0, 200));
    check(/brand new/.test(filled[1].diff), "RV-02 新文件也能看到内容", filled[1].diff.slice(0, 200));
    check(filled[2].diff === "", "RV-02 目录外路径不伪造 diff", filled[2].diff);
    const kept = await fillDiffs(repo, [{ path: "new.txt", kind: "add", diff: "@@ 已有 patch" }]);
    check(kept[0].diff === "@@ 已有 patch", "RV-02 引擎自带的 diff 不被覆盖", kept[0].diff);
  }

  /* RV-03 单聊串起来 */
  {
    process.env.BITBOT_LOCAL_AGENT_PI_BIN = fakePi;
    process.env.BITBOT_CHAT_FAKE_LOG = LOG;
    delete process.env.BITBOT_DATA_ROOT;
    const bot = {
      id: "pi-1",
      name: "Pi 助手",
      job: "代码助手",
      description: "负责小改动",
      prompt: "",
      kind: "local_agent",
      engine: "pi",
      permission: "plan",
      modelSource: "follow",
      cwd: TMP,
    };
    const surface = { loadBots: () => ({ bots: [bot] }) };
    const r = await chat.runDmTurn({
      surface,
      botId: "pi-1",
      sessionId: "sess-rv",
      text: "WRITE_FILE 写个文件",
      history: [],
      timeoutMs: 10000,
    });
    const msg = (r.messages || [])[0] || {};
    check(r.ok === true && msg.local_agent_run && msg.local_agent_run.engine === "pi", "RV-03 助手消息带工作过程面板数据", JSON.stringify(msg.local_agent_run && msg.local_agent_run.engine));
    const run = msg.local_agent_run || {};
    check(Array.isArray(run.steps) && run.steps.length >= 2 && run.steps.some((s) => s.name === "write" && s.status === "ok"), "RV-03 步骤来自真实工具事件", JSON.stringify(run.steps));
    check(Array.isArray(run.files) && run.files.length === 1 && /run-view\.txt$/.test(run.files[0].path), "RV-03 文件改动进面板", JSON.stringify(run.files && run.files.map((f) => f.path)));
    check(/hello run view/.test(String(run.files[0].diff || "")), "RV-03 面板里的 diff 是真实内容", String(run.files[0].diff || "").slice(0, 200));

    const r2 = await chat.runDmTurn({ surface, botId: "pi-1", sessionId: "sess-rv2", text: "只回一句话", history: [], timeoutMs: 10000 });
    const msg2 = (r2.messages || [])[0] || {};
    check(r2.ok === true && !msg2.local_agent_run, "RV-03 纯正文回合不挂空面板", JSON.stringify(msg2.local_agent_run));
  }

  /* RV-04 群聊串起来（第 331 轮）：同一个外援在群里回话，结果也要带工作过程，
     且房间侧比单聊更小一档（rooms.json 是全群共享的，不能塞整份 diff）。 */
  {
    const roomRuntime = require("../hosts/shared/room_runtime");
    process.env.BITBOT_LOCAL_AGENT_PI_BIN = fakePi;
    process.env.BITBOT_CHAT_FAKE_LOG = LOG;
    const bots = [
      {
        id: "pi-room-1", name: "Pi 群里", job: "代码助手", kind: "local_agent",
        engine: "pi", permission: "workspace", modelSource: "follow", cwd: TMP,
      },
      { id: "host-1", name: "内置助手", job: "协作" },
    ];
    let hostTurn = 0;
    const rt = roomRuntime.createRoomRuntime({
      surface: {
        dataRoot: path.join(TMP, "room-data"),
        loadBots: () => ({ bots }),
        roomsStoreStatus: () => ({ ok: true, rooms: { rooms: [{ id: "room-rv", title: "验收群", members: ["pi-room-1", "host-1"] }] } }),
        touchBotActivity: () => {},
      },
      runTurn: async () => { hostTurn++; return { ok: true, messages: [] }; },
    });
    const out = await rt.runResponderTurn("pi-room-1", "【群任务】WRITE_FILE 写个文件", { room: "room-rv", task_sig: "sig-rv", timeoutMs: 10000 });
    const run = out.local_agent_run || {};
    check(out.ok === true && run.engine === "pi", "RV-04 群回合结果带工作过程（engine=pi）", JSON.stringify({ ok: out.ok, engine: run.engine }));
    check(Array.isArray(run.steps) && run.steps.some((s) => s.name === "write" && s.status === "ok"), "RV-04 群里的步骤同样来自真实工具事件", JSON.stringify(run.steps));
    const files = Array.isArray(run.files) ? run.files : [];
    check(files.length === 1 && /run-view\.txt$/.test(files[0].path) && /hello run view/.test(files[0].diff || ""), "RV-04 群里的 diff 是 Host 现取的真实内容", JSON.stringify(files.map((f) => ({ p: f.path, d: String(f.diff || "").slice(0, 60) }))));
    check(hostTurn === 0, "RV-04 外援群回合仍不调用内置 runTurn", hostTurn);

    const big = roomRuntime.compactRunView({
      engine: "pi",
      steps: Array.from({ length: 30 }, (_, i) => ({ name: "t" + i, status: "ok", summary: "s" })),
      files: Array.from({ length: 10 }, (_, i) => ({ path: "/tmp/f" + i, kind: "edit", diff: "x".repeat(9000) })),
    });
    check(big.steps.length === roomRuntime.ROOM_RUN_MAX_STEPS && big.files.length === roomRuntime.ROOM_RUN_MAX_FILES, "RV-04 房间侧再收一档体积（" + roomRuntime.ROOM_RUN_MAX_STEPS + " 步 / " + roomRuntime.ROOM_RUN_MAX_FILES + " 文件）", big.steps.length + "/" + big.files.length);
    check(big.files.every((f) => f.diff.length <= roomRuntime.ROOM_RUN_MAX_DIFF), "RV-04 房间里的 diff 有硬上限", big.files[0].diff.length);
    check(roomRuntime.compactRunView({ engine: "pi", steps: [], files: [] }) === null && roomRuntime.compactRunView(null) === null, "RV-04 空视图仍返回 null（不写空字段）");
  }

  /* RV-05 被权限挡住的操作（第 334 轮）：群聊与单聊共用一个形状，只归一与封顶。 */
  {
    const pv = runView.buildPermissionView("claude", [
      { tool: "Write", command: "a.txt" },
      { tool: "Bash", command: "rm -rf build" },
      null,
      { tool: "x".repeat(80), command: "y".repeat(400) },
      { tool: "A" }, { tool: "B" }, { tool: "C" }, { tool: "D" },
    ], "plan");
    check(pv && pv.engine === "claude" && pv.scope === "plan", "RV-05 引擎与档位跟着卡片走", JSON.stringify({ e: pv && pv.engine, s: pv && pv.scope }));
    check(pv.items.length === runView.MAX_PERM_ITEMS, "RV-05 条数封顶（" + runView.MAX_PERM_ITEMS + " 条，null 丢掉）", pv.items.length);
    const first = pv.items[0];
    check(first.tool === "Write" && first.command === "a.txt", "RV-05 工具与命令原样保留给人看", JSON.stringify(first));
    check(pv.items.every((it) => it.tool.length <= 40 && it.command.length <= 240), "RV-05 字段长度有硬上限", JSON.stringify(pv.items[3]));
    check(runView.buildPermissionView("pi", [], "ask") === null && runView.buildPermissionView("pi", null) === null, "RV-05 没有被挡的操作就不建卡（不画空壳）");

    const row = runView.attachPermission({ kind: "bot_reply" }, { local_agent_permission: pv });
    check(row.local_agent_permission && row.local_agent_permission.items.length > 0, "RV-05 群回复行带上被挡证据", JSON.stringify(row.local_agent_permission && row.local_agent_permission.items.length));
    check(runView.attachPermission({ kind: "bot_reply" }, { local_agent_permission: { engine: "pi", items: [] } }).local_agent_permission === undefined, "RV-05 空 items 不挂字段（普通 Bot 不受影响）");
    check(runView.attachPermission({ kind: "bot_reply" }, {}).local_agent_permission === undefined, "RV-05 没有字段就不动这一行");
  }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log("\nprove_local_agent_run_view: " + (fail ? "FAIL" : "PASS") + " — " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
