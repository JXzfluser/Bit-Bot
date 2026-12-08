"use strict";

/* 一次只跑一个回合，但**不丢第二个**：排在后面，轮到它再跑。
 *
 * 以前第二个人（比如手机和桌面同时发）会直接回 `turn_in_progress`，人看到的是
 * "发不出去"，而他的那句话根本没进队列。这里把暗规则改成明规则：谁先来谁跑，
 * 后来的按顺序等，等多久说得出（`queued_ms`），取消也取消得掉。
 *
 * 队列本身不认识 LLM、不认识 HTTP：只负责顺序与广播，方便单测里把时间捏在手上。
 */

function createTurnQueue(opts) {
  const o = opts || {};
  const broadcast = typeof o.broadcast === "function" ? o.broadcast : () => {};
  const now = typeof o.now === "function" ? o.now : () => Date.now();
  const state = { active: null, queue: [] };

  /* 排队广播：每个人都要知道自己前面还有几个，不然"卡住"和"排队"分不清。 */
  function announce() {
    state.queue.forEach((t, i) => {
      broadcast("turn-queued", {
        turn_id: t.id,
        session_id: t.sessionId,
        queue_position: i + 1,
        active_turn_id: state.active ? state.active.id : null,
      });
    });
  }

  function begin(turn) {
    if (!state.active) {
      turn.startedAt = now();
      state.active = turn;
      return Promise.resolve({ turn, queued_ms: 0 });
    }
    turn.queuedAt = now();
    return new Promise((resolve) => {
      turn.__admit = resolve;
      state.queue.push(turn);
      broadcast("turn-queued", {
        turn_id: turn.id,
        session_id: turn.sessionId,
        queue_position: state.queue.length,
        active_turn_id: state.active.id,
      });
    });
  }

  /* 跑完一个就让下一个进场；返回被放行的 turn_id（没人排队则 null）。 */
  function end(turnId) {
    if (!state.active || state.active.id !== turnId) return null;
    const next = state.queue.shift();
    if (!next) {
      state.active = null;
      return null;
    }
    next.startedAt = now();
    state.active = next;
    const waited = next.startedAt - next.queuedAt;
    broadcast("turn-started", {
      turn_id: next.id,
      session_id: next.sessionId,
      queued_ms: waited,
      queue_left: state.queue.length,
    });
    if (next.__admit) {
      const admit = next.__admit;
      next.__admit = null;
      admit({ turn: next, queued_ms: waited });
    }
    announce();
    return next.id;
  }

  /* 取消排队中的某一个：不占着位置干等，直接告诉等的人"被取消了"。 */
  function cancelQueued(turnId) {
    const id = String(turnId || "");
    const i = state.queue.findIndex((t) => t && t.id === id);
    if (i < 0) return false;
    const [turn] = state.queue.splice(i, 1);
    if (turn.cancelState) turn.cancelState.requested = true;
    if (turn.__admit) {
      const admit = turn.__admit;
      turn.__admit = null;
      admit({ turn, cancelled: true });
    }
    broadcast("turn-dequeued", { turn_id: id, reason: "cancelled", queue_left: state.queue.length });
    announce();
    return true;
  }

  function status() {
    return {
      running: state.active
        ? { turn_id: state.active.id, session_id: state.active.sessionId, started_at: state.active.startedAt }
        : null,
      queue: state.queue.map((t, i) => ({ turn_id: t.id, session_id: t.sessionId, position: i + 1 })),
      queue_length: state.queue.length,
    };
  }

  return { begin, end, cancelQueued, status, state };
}

module.exports = { createTurnQueue };
