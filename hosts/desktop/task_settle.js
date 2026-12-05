"use strict";

/**
 * task_settle — 把「当时答过了、但那一轮没收口」的历史 waiting 结案。
 *
 * 为什么需要它：Task 实体在过去从来不写 running（见 task_view.js 的 R-12 注）。
 * 用户明明回了一句、机器人也继续跑了，state 却永远停在 waiting ——
 * 界面上靠一条启发式（「问题之后有没有用户发言」）把它藏起来，
 * tasks.json 里却一直说「还有人等你拍板」。两边说的不是一件事。
 *
 * 这里把那一条启发式**落到数据上**：有答复就写 answered + 答复原文 + 时间。
 * 「answered」不是 done：那一轮没出产物，卡片上会单独挂「已答未出产物」。
 *
 * 纯函数，不碰文件；脚本与门禁共用这一份判据。
 */

const USER_KINDS = ["user"];

function parseAt(v) {
  const t = Date.parse(String(v || ""));
  return Number.isFinite(t) ? t : NaN;
}

/**
 * @param {Array} rooms      rooms.json 的 rooms[]
 * @param {Array} tasks      tasks.json 的 tasks[]
 * @param {Object} [opts]    { now }
 * @returns {{ settled: Array, kept: Array, skipped: Array }}
 */
function settleAnsweredWaits(rooms, tasks, opts) {
  const o = opts || {};
  const nowIso = String(o.now || new Date().toISOString());
  const byRoom = new Map();
  for (const r of Array.isArray(rooms) ? rooms : []) {
    if (!r || !r.id) continue;
    byRoom.set(String(r.id), r);
  }
  const settled = [];
  const kept = [];
  const skipped = [];
  const out = [];

  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || !t.id) continue;
    const state = String(t.state || "");
    if (state !== "waiting") {
      out.push(t);
      continue;
    }
    const room = byRoom.get(String(t.room_id || ""));
    if (!room) {
      /* 群已经删了：这不是「等人拍板」，是孤魂。不动它，但如实计数。 */
      skipped.push({ id: t.id, why: "room_missing" });
      kept.push(t);
      out.push(t);
      continue;
    }
    const since = parseAt(t.waiting_since || t.updated_at || t.created_at);
    if (!Number.isFinite(since)) {
      skipped.push({ id: t.id, why: "no_timestamp" });
      kept.push(t);
      out.push(t);
      continue;
    }
    const tr = Array.isArray(room.transcript) ? room.transcript : [];
    let hit = null;
    for (const row of tr) {
      if (!row || USER_KINDS.indexOf(String(row.kind || "")) < 0) continue;
      const at = parseAt(row.at);
      if (!Number.isFinite(at) || at <= since) continue;
      if (!hit || at < hit.at) hit = { at, text: String(row.text || "") };
    }
    if (!hit) {
      kept.push(t);
      out.push(t);
      continue;
    }
    const next = Object.assign({}, t, {
      state: "answered",
      question: "",
      waiting_since: "",
      answered_at: new Date(hit.at).toISOString(),
      answer: String(hit.text || "").slice(0, 500),
      closed_at: nowIso,
      reason: "answered_before_state_fix",
      updated_at: nowIso,
    });
    settled.push({ id: t.id, room_id: t.room_id, answer: next.answer.slice(0, 80) });
    out.push(next);
  }
  return { tasks: out, settled, kept, skipped };
}

module.exports = { settleAnsweredWaits };
