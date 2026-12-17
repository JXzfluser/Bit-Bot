"use strict";

/**
 * 第 138 轮（第八轮走查 G-10）：在办需求「到底走到哪了」。
 *
 * 只根据 issue.get 返回的事实（labels + timeline + created_at）归纳，不编造进度：
 *   - 仅有「接单 / 认领」且已过 6 小时 ⇒ waiting_start：已认领，还没开始动手；
 *   - 最新一条是计划/认领 ⇒ starting；
 *   - 其它按最新动作原样说。
 * 返回 status + 下一步建议；界面负责翻译与按钮（催一下 / 取消）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.__bitbotIssueProgress = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function () {
  function hoursSince(iso, nowMs) {
    const t = new Date(String(iso || "")).getTime();
    if (!t) return 0;
    const ms = (Number(nowMs) || Date.now()) - t;
    return ms > 0 ? ms / 3600000 : 0;
  }

  function lastTimeline(pack) {
    const rows = Array.isArray(pack && pack.timeline) ? pack.timeline.slice() : [];
    rows.sort((a, b) => String(a && a.at).localeCompare(String(b && b.at)));
    return rows;
  }

  function issueProgressOf(pack, nowMs) {
    const p = pack && typeof pack === "object" ? pack : {};
    const labels = Array.isArray(p.labels) ? p.labels.map(String) : [];
    const state = String(p.state || "").toUpperCase();
    const timeline = lastTimeline(p);
    const last = timeline.length ? timeline[timeline.length - 1] : null;
    const ageH = hoursSince(p.created_at, nowMs);
    if (state === "CLOSED" || labels.includes("bot:done")) {
      return { status: "closed", stale: false, last, next: "closed", age_hours: ageH };
    }
    if (labels.includes("bot:cancelled")) {
      return { status: "cancelled", stale: false, last, next: "cancelled", age_hours: ageH };
    }
    if (labels.includes("bot:review")) {
      return { status: "review", stale: false, last, next: "review", age_hours: ageH };
    }
    const kinds = new Set(timeline.map((x) => String((x && x.kind) || "")));
    const onlyAck = kinds.size > 0 && [...kinds].every((k) => k === "planned" || k === "claimed");
    const building = labels.includes("bot:building");
    if (onlyAck && ageH >= 6) {
      return { status: "waiting_start", stale: true, last, next: "nudge_or_cancel", age_hours: ageH };
    }
    if (onlyAck) {
      return { status: "starting", stale: false, last, next: "wait", age_hours: ageH };
    }
    if (building) {
      return { status: "building", stale: false, last, next: "wait", age_hours: ageH };
    }
    return { status: "queued", stale: false, last, next: "wait", age_hours: ageH };
  }

  return { issueProgressOf };
});
