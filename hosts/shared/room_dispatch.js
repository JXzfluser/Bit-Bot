"use strict";

/**
 * Shared room dispatch — the ONE path a user message takes into a room.
 *
 * Q-6: 「CLI / 移动端发的群消息没人回,而且不报错」。
 *
 * 根因不在内核,在于**扇出这一步只在桌面 Electron 的 IPC handler 里**:
 *   hosts/desktop/main.js  →  bitbot:rooms:orchestrate
 *     → surface.roomTurn + appendRoomTranscript + surface.orchestrateRoom(扇出)
 * 而所有非桌面路径(CLI、移动端、cn_inbound 的 /v1/turn、任何走内核 effect 的
 * 调用)落到 host_ffi.js 的 `room_turn` effect 执行分支时,只做了
 * roomTurn + appendRoomTranscript —— **没有 orchestrateRoom**。
 * 消息落盘了,没人回,也没报错。
 *
 * 所以这里把「路由 → 落转录 → 扇出 → 汇总」收成��个函数,桌面和别的端都调它。
 * 一条路径 ⇒ 不会一个端回、另一个端不回。
 *
 * 诚实性:任何一步失败都**如实返回错误**,绝不把「没回话」演成「回好了」。
 */

const nowIso = () => new Date().toISOString();
const activity = require("./agent_activity");

/** 账本是诊断材料，不是业务数据：写不进去不能改变这一回合的结果。 */
function recordActivity(dataRoot, input) {
  try {
    return activity.appendAction(dataRoot, input);
  } catch (_) {
    return null;
  }
}

/**
 * 总时限闸。
 *
 * 成员回合各自有超时（自决 30s / 成员 120s），但「自决 → 扇出 → 汇总 → 捡转交」
 * 串起来仍可能拖很久（6 人群 = 6 次自决 + N 次成员回合 + 一次综合）。没有总闸时，
 * 只要某一环不返回，桌面那侧的 IPC 就**永不回来**——用户看到的是「消息发出去了、
 * 没人回、连报错都没有」，跟 Bot 故意不理他一模一样。
 *
 * 到闸即失败：如实报超时，并把这一轮写进群转录（由调用方补一条 final_report）。
 */
function withDeadline(promise, ms) {
  const limit = Number(ms);
  if (!Number.isFinite(limit) || limit <= 0) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error("room turn exceeded " + limit + "ms");
      err.code = "room_turn_deadline";
      reject(err);
    }, limit);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** 每次进入 = 一条新消息 = 一个新 id。渠道侧有稳定投递 id 时由调用方传入。 */
function newMessageId(prefix) {
  const p = String(prefix || "msg");
  return `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * @param {object} o
 * @param {object} o.surface      product surface (rooms/bots/transcript)
 * @param {string} o.roomId
 * @param {string} o.text
 * @param {string} [o.messageId]  投递 id:同一次投递重试 ⇒ 同一个 id ⇒ 幂等;
 *                               用户再发一遍 ⇒ 新 id ⇒ 新的任务
 * @param {object} [o.deps]       扇出依赖(runResponderTurn / selectResponders / synthesize …)
 * @param {boolean} [o.force]     显式重跑:忽略幂等命中
 * @param {number}  [o.deadlineMs] 本轮总时限(默认 BITBOT_ROOM_TURN_DEADLINE_MS / 300s)
 * @param {string} [o.now]
 */
async function dispatchRoomTurn(o) {
  const opts = o || {};
  const surface = opts.surface;
  const roomId = String(opts.roomId || "").trim();
  const text = String(opts.text || "").trim();
  const now = opts.now || nowIso();

  if (!surface || typeof surface.roomTurn !== "function") {
    return { ok: false, error: "room_surface_unavailable", mode: "host_room_dispatch" };
  }
  if (!roomId) {
    return { ok: false, error: "room_and_text_required", mode: "host_room_dispatch" };
  }
  if (!text) {
    return { ok: false, error: "room_and_text_required", mode: "host_room_dispatch" };
  }

  // 幂等键:投递 id 优先,没有就现生成一个(新的一次投递 = 新的任务)。
  const messageId = String(opts.messageId || "").trim() || newMessageId("room-msg");

  // Action Graph v0: 房间回合也进账本。账本按 dataRoot 落地；调用方没传时
  // 回落 surface.dataRoot（product_surface 已暴露），再回落环境变量。
  const dataRoot = String(
    opts.dataRoot || (surface && surface.dataRoot) || process.env.BITBOT_DATA_ROOT || "",
  ).trim();
  const taskSig = roomId + "|" + messageId;
  const startedAt = Date.now();
  const principal = opts.principal && typeof opts.principal === "object"
    ? opts.principal
    : { type: "user", id: "" };
  const finish = (payload) => {
    const out = payload || {};
    recordActivity(dataRoot, {
      kind: "room.turn.end",
      principal,
      room_id: roomId,
      task_sig: taskSig,
      tool: "room_turn",
      scope: "room",
      approval: "none",
      ok: Boolean(out.ok),
      duration_ms: Date.now() - startedAt,
      trace_id: messageId,
      error: out.error || "",
      detail: {
        task: String(text || "").slice(0, 500),
        total: out.total,
        returned: out.returned,
        partial: out.partial,
        deduped: out.deduped,
        paused: out.paused,
        skipped: out.skipped,
        mode: out.mode,
      },
    });
    return out;
  };
  recordActivity(dataRoot, {
    kind: "room.turn.start",
    principal,
    room_id: roomId,
    task_sig: taskSig,
    tool: "room_turn",
    scope: "room",
    approval: "none",
    ok: true,
    trace_id: messageId,
    detail: { task: String(text || "").slice(0, 500) },
  });

  // 总时限。Host 侧的总闸比渲染层的兜底略短：先由 Host 如实收口,
  // 渲染层那份只是「Host 自己也卡住」时的最后一道防线。
  /* 整轮总时限（批次 6）：默认从 300s 放大到 **900s**。
   * 实测（真 MiniMax，五棒流水线）：第一棒（要联网的成员）自己就吃掉 217 秒
   * ⇒ 整轮 300 秒**必然**撞闸 ⇒ 用户看到的是 `room_turn_timeout`，
   * 群里一个字也没有 —— 看起来像「我的团队坏了」，其实只是慢。
   * stub 秒回 ⇒ 300 秒绰绰有余 ⇒ 这个坑在门禁里从来没暴露过。
   * ⇒ 宁可多等（用户随时可指挥，可以去看别的），也不要默认失败。
   *   要调回去：BITBOT_ROOM_TURN_DEADLINE_MS。 */
  const deadlineMs = Number(
    (opts && opts.deadlineMs) || process.env.BITBOT_ROOM_TURN_DEADLINE_MS || 900000,
  );

  // 1) 路由:谁该回、怎么回,由 roomTurn 决定(@点名 / 全员 / 成员自决)。
  let routed;
  try {
    routed = surface.roomTurn(roomId, text, now, messageId, {
      internal: Boolean(opts.internal),
      note: String(opts.note || ""),
    });
  } catch (e) {
    return finish({
      ok: false,
      error: "rooms_store_unreadable",
      detail: String((e && e.message) || e),
      mode: "host_room_dispatch",
      room_id: roomId,
    });
  }
  if (!routed || !routed.ok) {
    // 群不存在 / 转录不可读 —— 如实报错。**不假装消息送到了。**
    return finish({
      ok: false,
      error: (routed && routed.error) || "route_failed",
      mode: "host_room_dispatch",
      room_id: roomId,
      message_id: messageId,
    });
  }

  const entry = routed.transcript_entry || {};

  /* 同一条投递（同一个 message_id）可能被渠道重试，也可能被“重新执行”复用。
     后者的语义是“同一件事再跑一遍”，不是“用户又说了一遍”——所以已经落过的
     user 行不再重复落。账本里仍然会有新的 room.turn.start/end，重跑可见。 */
  let alreadyRecorded = false;
  if (messageId && typeof surface.loadRooms === "function") {
    try {
      const data = surface.loadRooms();
      const room = ((data && data.rooms) || []).find((r) => r && r.id === roomId);
      alreadyRecorded = Boolean(
        room && (room.transcript || []).some(
          (e) => e && e.kind === "user" && String(e.message_id || "") === messageId,
        ),
      );
    } catch (_) {
      alreadyRecorded = false;
    }
  }

  // 2) 落转录(单一写入点)。
  if (!alreadyRecorded && typeof surface.appendRoomTranscript === "function") {
    try {
      const app = surface.appendRoomTranscript(roomId, entry);
      if (app && app.ok === false) {
        return finish({
          ok: false,
          error: app.error || "rooms_store_unreadable",
          mode: "host_room_dispatch",
          room_id: roomId,
          message_id: messageId,
        });
      }
    } catch (e) {
      return finish({
        ok: false,
        error: "rooms_store_unreadable",
        detail: String((e && e.message) || e),
        mode: "host_room_dispatch",
        room_id: roomId,
        message_id: messageId,
      });
    }
  }

  // 3) 扇出 + 汇总。没有这一步,消息就是石沉大海(Q-6 的正身)。
  if (typeof surface.orchestrateRoom !== "function") {
    return finish({
      ok: false,
      error: "orchestrator_unavailable",
      mode: "host_room_dispatch",
      room_id: roomId,
      message_id: messageId,
      note: "the message was routed and recorded, but nothing was asked to answer",
    });
  }

  let res;
  try {
    res = await withDeadline(
      surface.orchestrateRoom({
        room: roomId,
        task: text,
        to: entry.responders || [],
        policy: entry.responder_policy || "",
        message_id: messageId,
        force: Boolean(opts.force),
        report: opts.report,
        // 无人值守(定时任务到点):「看不出该谁做」在常开机器上问不到人 ⇒
        // 任务会永远卡着。编排器据此走兜底,而不是停下来等一个不会来的回答。
        unattended: Boolean(opts.unattended),
        deps: opts.deps || {},
      }),
      deadlineMs,
    );
  } catch (e) {
    // 到闸 = 这一轮没能在时限内收齐。**如实**说超时,并往群里落一条汇报：
    // 否则群里只剩用户那一句，看起来就像「没人理」。
    const timedOut = (e && e.code) === "room_turn_deadline";
    if (timedOut && typeof surface.appendRoomTranscript === "function") {
      try {
        surface.appendRoomTranscript(roomId, {
          kind: "final_report",
          room_id: roomId,
          responder_policy: entry.responder_policy || "",
          task: String(text || "").slice(0, 200),
          task_sig: roomId + "|" + messageId,
          responders: [],
          total: 0,
          returned: 0,
          partial: true,
          skipped: true,
          sections: [],
          artifacts: [],
          error: "room_turn_timeout",
          at: now,
        });
      } catch (_) {
        /* 汇报写不下去也不能把超时吞成成功 */
      }
    }
    return finish({
      ok: false,
      error: timedOut ? "room_turn_timeout" : "orchestrate_failed",
      detail: String((e && e.message) || e),
      mode: "host_room_dispatch",
      room_id: roomId,
      message_id: messageId,
      deadline_ms: deadlineMs,
    });
  }

  if (!res || res.ok === false) {
    return finish({
      ok: false,
      error: (res && res.error) || "orchestrate_failed",
      mode: "host_room_dispatch",
      room_id: roomId,
      message_id: messageId,
      detail: res && res.detail,
      note: res && res.note,
      returned: (res && res.returned) || 0,
      total: (res && res.total) || 0,
    });
  }

  // 4) 顺手捡起「受理成立但这轮没答上」的转交凭据（GP-166）。
  //    放在用户那句话已经落盘、本轮扇出已经跑完之后：捡起是搭同一班车，不是插队。
  //    它失败不能把用户这轮的答案判成「没回」—— 但捡了几笔、有没有又卡住，
  //    必须原样带在回包里（新增**可选**字段 handoff_retry，既有契约字段一个不动）。
  let handoffRetry = null;
  if (typeof surface.retryPendingHandoffs === "function") {
    try {
      handoffRetry = await surface.retryPendingHandoffs({ room: roomId, deps: opts.deps || {} });
    } catch (e) {
      handoffRetry = {
        ok: false,
        mode: "host_handoff_retry",
        error: "handoff_retry_failed",
        detail: String((e && e.message) || e),
      };
    }
  }

  // 5) 如实汇总:N/总,不是「成功」。
  const total = Number(res.total || 0);
  const returned = Number(res.returned || 0);
  return finish({
    ok: true,
    mode: "host_room_dispatch",
    room_id: roomId,
    message_id: messageId,
    responder_policy: entry.responder_policy || "",
    // GP-53 契约：审批/Secret 卡不进群 transcript，只进对应 Bot 私聊。
    // roomTurn 把这个决定写在 escalations 上，扇出结果必须原样带出去——
    // 否则桌面/CLI/移动端读到的路由信息里，唯独「升级去哪」没了，契约成了空话。
    escalations: routed.escalations || "",
    responders: entry.responders || [],
    total,
    returned,
    partial: Boolean(res.partial) || returned < total,
    deduped: Boolean(res.deduped),
    skipped: Boolean(res.skipped),
    // auto_route（单负责人串行接力）的四个新事实，必须一路透到渲染层：
    //   paused / awaiting —— 这一轮停在「等用户回答」，不是失败也不是完成；
    //   routed            —— 宿主凭什么把活派给他（内容匹配 / 用户点名 / 上一问的答复）；
    //   relay / deliverable —— 走了哪几棒、产物落在哪。
    // 少带一个，用户就分不清「卡住了」和「问完了」，也点不到产物。
    paused: Boolean(res.paused) || undefined,
    awaiting: res.awaiting || undefined,
    message: res.message || undefined,
    routed: res.routed || undefined,
    relay: res.relay || undefined,
    deliverable: res.deliverable === undefined ? undefined : res.deliverable,
    final_report: res.final_report || null,
    handoff_retry: handoffRetry,
  });
}

module.exports = { dispatchRoomTurn, newMessageId };
