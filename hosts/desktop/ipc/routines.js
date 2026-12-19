"use strict";

/**
 * ipc/routines.js — 群资料面板 / 指挥台的定时任务 IPC 域（GP-154 / GP-158 / GP-161）。
 *
 * 第 155 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */
const fs = require("fs");
const path = require("path");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const ffi = ctx.ffi;
  const runner = ctx.runner;
  const broadcast = ctx.broadcast;
  const PRODUCT_DEBUG_RE = ctx.productDebugRe;
  const DATA_ROOT = ctx.dataRoot;

/* GP-154「定时任务在群内部」— 群资料面板的定时任务读写口。
 * 两个设计约束：
 *  1) 写侧不新造调度语义。添加按钮只是把「每天9点…」这类自然语言交给内核，
 *     由内核产出 routine_schedule 效果，再走 executeHostEffects —— 与聊天里
 *     说一句话建的定时任务是同一条路，排程/5 分钟下限/诚实拒绝全都共用。
 *  2) room_id 是可选新字段，只加在 Host 侧的 routine 行上；老行不动，
 *     内核的 effect 三元组（id|cron|prompt）与 IPC 既有契约都不改。 */
ipcMain.handle("bitbot:routines:list", async (_e, payload) => {
  const roomId = String((payload && payload.roomId) || "");
  try {
    /* 第 106 轮（走查 P0-5）：{all:true} 读全部（含 room_id 为空 / Bot 级任务），
       指挥台「自动化」用它把 host 级任务也算进「全部 N 条」。 */
    if (payload && payload.all === true) return ffi.listAllRoutines();
    return ffi.listRoomRoutines(roomId);
  } catch (err) {
    return {
      ok: false,
      error: String((err && err.message) || err),
      room_id: roomId,
      routines: [],
    };
  }
});

ipcMain.handle("bitbot:routines:op", async (_e, payload) => {
  const text = String((payload && payload.text) || "").trim();
  const roomId = String((payload && payload.roomId) || "");
  if (!text) return { ok: false, error: "empty_request", reply: "" };
  if (!roomId) return { ok: false, error: "room_required", reply: "" };
  const startedAt = Date.now();
  // 先记住这个群现在有哪些定时任务：回执之后要用「真落盘了吗」来判，
  // 而不是照抄内核那句乐观回执（GP-153 的拒绝路径就长在这里）。
  let baseline = null;
  try {
    const pre = ffi.listRoomRoutines(roomId);
    baseline = new Map(
      ((pre && pre.routines) || []).map((r) => [String(r.id || ""), String(r.updated_at || "")]),
    );
  } catch (_) {
    baseline = null;
  }
  let turn;
  try {
    turn = await runner.runTurn(text, {
      botId: String((payload && payload.botId) || ""),
      sessionId: String((payload && payload.sessionId) || "room-" + roomId),
      roomId,
    });
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), reply: "" };
  }
  const msgs = (turn && Array.isArray(turn.messages)) ? turn.messages : [];
  // 施工说明与环境变量名不进面板：与落库/渲染同一形状规则（GP-148）。
  const assistantText = msgs
    .filter((m) => m && m.role === "assistant" && !PRODUCT_DEBUG_RE.test(String(m.text || "")))
    .map((m) => String(m.text));
  const failed = turn && turn.ok === false;
  // 没建成时不能回一句「已建定时任务」——内核的回执是乐观文案，Host 被
  // GP-138/GP-153 拒绝时行根本不存在。真值只认落盘：新增行，或已有行的
  // updated_at 被这次写入推前了。
  let stored = null;
  try {
    const listed = ffi.listRoomRoutines(roomId);
    const rowsNow = (listed && listed.routines) || [];
    if (baseline) {
      stored =
        rowsNow.find((r) => {
          const key = String(r && r.id || "");
          if (!baseline.has(key)) return true;
          return String((r && r.updated_at) || "") !== String(baseline.get(key) || "");
        }) || null;
    }
    // 读不到基线时不能用「有行」当证据 —— 那些行可能本来就在。
  } catch (_) {
    stored = null;
  }
  // 被拒时把 Host 自己写下的 refuse 快照原因带回去，渲染层据此说人话。
  let refuseError = "";
  if (!stored && !failed) {
    try {
      const dir = path.join(DATA_ROOT, "routines");
      const recent = fs
        .readdirSync(dir)
        .filter((f) => /^refuse-.*\.json$/.test(f))
        .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
        .sort((a, b) => b.m - a.m)[0];
      if (recent && recent.m >= startedAt) {
        const j = JSON.parse(fs.readFileSync(path.join(dir, recent.f), "utf8"));
        refuseError = String((j && j.error) || "");
      }
    } catch (_) {
      /* 读不到 refuse 快照就只报 not_stored，不猜原因 */
    }
  }
  const reply = failed || !stored ? "" : assistantText.join("\n");
  broadcast("bitbot:routines-changed", { ok: true, room_id: roomId });
  return {
    ok: Boolean(stored),
    scheduled: Boolean(stored),
    reply,
    routine: stored || null,
    room_id: roomId,
    error: failed
      ? String((turn && turn.error) || "turn_failed")
      : stored
        ? null
        : refuseError || "not_stored",
  };
});

/* GP-158：群资料面板的「暂停 / 继续」。
 * 只把 Host 已有的 routine_pause / routine_resume 能力接到界面，不新建第二条
 * 改库路径：归属校验、存在性校验、真值回执都在 ffi.routineLifecycle 里做。
 * 成功才广播 routines-changed —— 失败时重绘只会把「已暂停」显示成没发生。 */
ipcMain.handle("bitbot:routines:lifecycle", async (_e, payload) => {
  const roomId = String((payload && payload.roomId) || "");
  const id = String((payload && payload.id) || "");
  const action = String((payload && payload.action) || "");
  try {
    const res = ffi.routineLifecycle({ roomId, id, action });
    if (res && res.ok) broadcast("bitbot:routines-changed", { ok: true, room_id: roomId });
    return res;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), room_id: roomId };
  }
});
}

module.exports = { register };
