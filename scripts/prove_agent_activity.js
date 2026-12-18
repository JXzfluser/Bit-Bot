"use strict";

/**
 * Gate: Agent Activity Ledger v0.
 *
 * 证明四件事：
 *   1. 动作能按 room/task/bot 过滤读取，且默认只回最近 N 条；
 *   2. 汇总给出 ok/failed/耗时/token/费用，不靠猜；
 *   3. detail 里的密钥被脱敏，超长 detail 被截断；
 *   4. 坏行不会让整个账本读不动。
 */

const fs = require("fs");
const { readUiSource } = require("./lib_ui_source"); /* 第 151 轮：主脚本外移到 app_main.js 后，按界面源文本断言统一读合并源 */
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const ledger = require(path.join(ROOT, "hosts/shared/agent_activity"));

const SECRET = "sk-live-ledger-0123456789";
process.env.BITBOT_TEST_API_KEY = SECRET;

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-act-"));
  const dataRoot = path.join(root, "data");

  const a1 = ledger.appendAction(dataRoot, {
    kind: "room.turn.start",
    principal: { type: "user", id: "u-1" },
    room_id: "room-a",
    task_sig: "room-a|msg-1",
    tool: "room_turn",
    scope: "room",
    approval: "none",
    ok: true,
    duration_ms: 120,
    cost: { tokens_in: 10, tokens_out: 20 },
    trace_id: "turn-a",
    detail: { text: "开始" },
  });
  check(a1 && a1.id && a1.kind === "room.turn.start", "A1 写入一条 room.turn.start");

  ledger.appendAction(dataRoot, {
    kind: "bot.responder.end",
    principal: { type: "bot", id: "bot-a", name: "小 A" },
    room_id: "room-a",
    task_sig: "room-a|msg-1",
    bot_id: "bot-a",
    tool: "agent_turn",
    approval: "none",
    ok: false,
    duration_ms: 900,
    cost: { tokens_in: 30, tokens_out: 40, usd: 0.02 },
    trace_id: "turn-b",
    error: "provider_timeout",
    detail: {
      token: SECRET,
      note: "x".repeat(700),
    },
  });
  ledger.appendAction(dataRoot, {
    kind: "approval.decision",
    principal: { type: "user", id: "u-1" },
    room_id: "room-a",
    task_sig: "room-a|msg-1",
    bot_id: "bot-a",
    tool: "shell",
    scope: "outside_workspace",
    approval: "approved",
    ok: true,
    duration_ms: 0,
    detail: { decision: "allow_once" },
  });
  ledger.appendAction(dataRoot, {
    kind: "room.turn.end",
    principal: { type: "system", id: "host" },
    room_id: "room-b",
    task_sig: "room-b|msg-2",
    tool: "room_turn",
    approval: "none",
    ok: true,
    duration_ms: 30,
  });

  const all = ledger.readActions(dataRoot, { limit: 100 });
  check(all.length === 4, "A2 读回 4 条", all.length);

  const byRoom = ledger.readActions(dataRoot, { room_id: "room-a", limit: 100 });
  check(byRoom.length === 3, "A3 room 过滤只回 room-a 的 3 条", byRoom.length);

  const byTask = ledger.readActions(dataRoot, { task_sig: "room-a|msg-1", limit: 100 });
  check(byTask.length === 3, "A4 task_sig 过滤命中同一任务", byTask.length);

  const byBot = ledger.readActions(dataRoot, { bot_id: "bot-a", limit: 100 });
  check(byBot.length === 2, "A5 bot 过滤只回 bot-a 的 2 条", byBot.length);

  const limited = ledger.readActions(dataRoot, { limit: 2 });
  check(limited.length === 2 && limited[1].kind === "room.turn.end", "A6 limit 回最近 N 条", JSON.stringify(limited.map((r) => r.kind)));

  const summary = ledger.summarizeActions(byRoom);
  check(summary.total === 3, "A7 汇总 total", summary.total);
  check(summary.ok === 2 && summary.failed === 1, "A8 汇总成败", JSON.stringify(summary));
  check(summary.duration_ms === 1020, "A9 汇总耗时", summary.duration_ms);
  check(summary.tokens_in === 40 && summary.tokens_out === 60, "A10 汇总 token", JSON.stringify(summary));
  check(Math.abs(summary.usd - 0.02) < 1e-9, "A11 汇总费用", summary.usd);

  const raw = fs.readFileSync(ledger.activityPath(dataRoot), "utf8");
  check(!raw.includes(SECRET), "A12 账本里没有原样密钥", raw.slice(0, 200));
  check(raw.includes("[redacted]"), "A13 密钥被替换成占位符");
  const failedRow = byBot.find((r) => r.kind === "bot.responder.end");
  check(!!failedRow && failedRow.detail.length <= 4001, "A14 超长 detail 被截断", failedRow && failedRow.detail.length);
  check(!!failedRow && failedRow.error === "provider_timeout", "A15 错误分类保留");

  fs.appendFileSync(ledger.activityPath(dataRoot), "{bad json\n", "utf8");
  const afterBad = ledger.readActions(dataRoot, { limit: 100 });
  check(afterBad.length === 4, "A16 坏行跳过后仍能读", afterBad.length);

  // A17：账本不能只写不读——设置页要能看到真实记录。
  const idx = readUiSource(process.cwd());
  check(idx.includes('data-stab="activity"') && idx.includes('window.bitbot.activity.list({ limit: 100 })'), "A17 action ledger UI reads real actions");

  console.log("prove_agent_activity pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
