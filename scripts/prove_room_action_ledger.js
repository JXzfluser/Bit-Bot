"use strict";

/**
 * Gate: room dispatch writes to the Action Graph.
 *
 * 这一层不测模型，只测「宿主有没有把动作记下来」：
 *   - 一次群回合留下 start + end，task_sig 可追；
 *   - 失败回合留下 ok:false，不是静默；
 *   - force 原样传到 orchestrateRoom（重跑是显式意图，不靠猜）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const { dispatchRoomTurn } = require(path.join(ROOT, "hosts/shared/room_dispatch"));
const ledger = require(path.join(ROOT, "hosts/shared/agent_activity"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function makeSurface(dataRoot, orchestrateImpl) {
  const calls = [];
  const rooms = { rooms: [{ id: "r1", title: "测试群", members: ["bot-a"], transcript: [] }] };
  return {
    dataRoot,
    calls,
    appended: 0,
    roomTurn(roomId, text, now, messageId) {
      return {
        ok: true,
        transcript_entry: {
          kind: "user", room_id: roomId, text,
          responders: ["bot-a"], responder_policy: "auto_route",
          message_id: messageId, at: now,
        },
      };
    },
    loadRooms() { return rooms; },
    appendRoomTranscript(roomId, entry) {
      const room = rooms.rooms.find((r) => r.id === roomId);
      if (room) room.transcript.push(entry);
      this.appended += 1;
      return { ok: true };
    },
    orchestrateRoom(input) {
      calls.push(input);
      return orchestrateImpl(input);
    },
    retryPendingHandoffs() { return { ok: true, retried: 0 }; },
  };
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-room-act-"));
  const dataRoot = path.join(root, "data");

  const surface = makeSurface(dataRoot, () => ({
    ok: true, total: 1, returned: 1, partial: false,
    final_report: { kind: "final_report", task_sig: "r1|m1" },
  }));
  const res = await dispatchRoomTurn({ surface, roomId: "r1", text: "做一件事", messageId: "m1" });
  check(res && res.ok, "RD1 群回合成功返回");
  check(surface.calls.length === 1, "RD2 扇出被调用一次", surface.calls.length);
  check(surface.calls[0].force === false, "RD3 默认不是 force", surface.calls[0].force);

  const rows = ledger.readActions(dataRoot, { room_id: "r1", limit: 50 });
  const start = rows.find((r) => r.kind === "room.turn.start");
  const end = rows.find((r) => r.kind === "room.turn.end");
  check(!!start && start.task_sig === "r1|m1", "RD4 账本记下 room.turn.start", JSON.stringify(start));
  check(!!end && end.ok === true, "RD5 账本记下成功的 room.turn.end", JSON.stringify(end));
  check(!!end && end.duration_ms >= 0, "RD6 账本有耗时", end && end.duration_ms);
  check(!!end && end.trace_id === "m1", "RD7 账本带 trace_id");

  const failedSurface = makeSurface(dataRoot, () => ({
    ok: false, error: "orchestrate_failed", total: 0, returned: 0,
  }));
  await dispatchRoomTurn({ surface: failedSurface, roomId: "r1", text: "失败任务", messageId: "m2" });
  const failedRows = ledger.readActions(dataRoot, { task_sig: "r1|m2", limit: 50 });
  check(failedRows.some((r) => r.kind === "room.turn.end" && r.ok === false && r.error === "orchestrate_failed"), "RD8 失败回合也落账，且 ok:false");

  const beforeRetry = surface.appended;
  await dispatchRoomTurn({ surface, roomId: "r1", text: "做一件事", messageId: "m1" });
  check(surface.appended === beforeRetry, "RD9 同一 message_id 重试不重复落 user 行", surface.appended);

  await dispatchRoomTurn({ surface, roomId: "r1", text: "重跑", messageId: "m3", force: true });
  check(surface.calls[2] && surface.calls[2].force === true, "RD10 force 原样传到 orchestrateRoom");
  check(surface.appended === beforeRetry + 1, "RD11 新 message_id 才落新 user 行", surface.appended);

  console.log("prove_room_action_ledger pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error("prove_room_action_ledger crashed — " + String((e && e.stack) || e));
  console.log("prove_room_action_ledger pass=" + pass + " fail=" + (fail + 1));
  process.exit(1);
});
