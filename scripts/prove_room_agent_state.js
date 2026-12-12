"use strict";

/**
 * Gate: room responder writes AgentState + Action Graph.
 *
 * 这是“Bot 有状态”的最小产品路径：一个成员回合开始 → working，结束 → idle/error；
 * 同时账本留下 bot.responder.start/end。A/B 不互串。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const { createRoomRuntime } = require(path.join(ROOT, "hosts/shared/room_runtime"));
const agentState = require(path.join(ROOT, "hosts/shared/agent_state"));
const ledger = require(path.join(ROOT, "hosts/shared/agent_activity"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function makeSurface(dataRoot) {
  return {
    dataRoot,
    loadBots() {
      return {
        bots: [
          { id: "bot-a", name: "小 A", job: "写作", group: "内容" },
          { id: "bot-b", name: "小 B", job: "审校", group: "内容" },
        ],
      };
    },
    roomsStoreStatus() {
      return {
        ok: true,
        rooms: {
          rooms: [{
            id: "r1", title: "测试群", members: ["bot-a", "bot-b"],
            transcript: [{ kind: "user", text: "写一篇", at: "2026-11-30T00:00:00Z" }],
          }],
        },
      };
    },
    touchBotActivity() {},
  };
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-room-state-"));
  const dataRoot = path.join(root, "data");
  const surface = makeSurface(dataRoot);

  let mode = "ok";
  const runtime = createRoomRuntime({
    surface,
    runTurn: async () => {
      if (mode === "fail") return { ok: false, error: "provider_timeout", messages: [] };
      return { ok: true, messages: [{ role: "assistant", text: "写好了" }] };
    },
  });

  const out = await runtime.runResponderTurn("bot-a", "写一篇", {
    room: "r1", task_sig: "r1|m1", userText: "写一篇",
  });
  check(out && out.ok && out.text === "写好了", "RS1 成员回合成功");
  const a = agentState.loadState(dataRoot, "bot-a");
  check(a.status === "idle", "RS2 结束后状态回 idle", a.status);
  check(a.current === null, "RS3 结束后不挂 current");
  check(a.profile.name === "小 A" && a.profile.job === "写作", "RS4 profile 快照写入", JSON.stringify(a.profile));
  check(!!a.last_active_at, "RS5 last_active_at 写入");

  const b = agentState.loadState(dataRoot, "bot-b");
  check(b.status === "idle" && b.profile.name === "", "RS6 B 未被 A 的回合污染");

  const rows = ledger.readActions(dataRoot, { task_sig: "r1|m1", limit: 50 });
  const start = rows.find((r) => r.kind === "bot.responder.start");
  const end = rows.find((r) => r.kind === "bot.responder.end");
  check(!!start && start.bot_id === "bot-a", "RS7 账本记下 responder.start", JSON.stringify(start));
  check(!!end && end.ok === true && end.duration_ms >= 0, "RS8 账本记下 responder.end + 耗时", JSON.stringify(end));

  mode = "fail";
  const failed = await runtime.runResponderTurn("bot-a", "再写一篇", {
    room: "r1", task_sig: "r1|m2", userText: "再写一篇",
  });
  check(failed && failed.ok === false, "RS9 失败回合如实失败");
  const a2 = agentState.loadState(dataRoot, "bot-a");
  check(a2.status === "error" && a2.last_error === "provider_timeout", "RS10 失败后状态 error + 原因", JSON.stringify(a2));
  const failedEnd = ledger.readActions(dataRoot, { task_sig: "r1|m2", kind: "bot.responder.end", limit: 10 })[0];
  check(!!failedEnd && failedEnd.ok === false && failedEnd.error === "provider_timeout", "RS11 失败动作也落账");

  // 重新建一个 runtime（模拟宿主重启）→ 状态仍在，不靠内存。
  const runtime2 = createRoomRuntime({ surface, runTurn: async () => ({ ok: true, messages: [{ role: "assistant", text: "ok" }] }) });
  await runtime2.runResponderTurn("bot-b", "审一下", { room: "r1", task_sig: "r1|m3" });
  const b2 = agentState.loadState(dataRoot, "bot-b");
  check(b2.profile.name === "小 B" && b2.last_active_at !== "", "RS12 重启后 B 的状态仍在");

  console.log("prove_room_agent_state pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error("prove_room_agent_state crashed — " + String((e && e.stack) || e));
  console.log("prove_room_agent_state pass=" + pass + " fail=" + (fail + 1));
  process.exit(1);
});
