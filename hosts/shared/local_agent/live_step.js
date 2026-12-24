"use strict";

/**
 * live_step.js — 第 339 轮：外援「跑着的时候就能看见步骤」。
 *
 * 为什么有它（用户原话）：
 *   「为什么总感觉这个项目跟主流的 agent 体验不一样呢？」
 *   主流 Agent 是一边跑一边把工具步骤刷出来；我们此前只在回合**结束**后
 *   才把工作过程面板挂上去 —— 跑三分钟，界面上三分钟什么都没有，只有
 *   一个转圈，看起来就像卡住了。
 *
 * 边界（与 run_view 的分工）：
 *   · 这里只做「单条事件 → 一条步骤摘要」的即时投影，不读文件、不算 diff；
 *   · 真正的完整工作过程仍由 run_view.buildRunView 在收束时归一（含封顶）；
 *   · 推送有硬上限（MAX_PUSH），病态回合刷几千条事件也不会把渲染层打爆；
 *   · broadcast 失败一律吞掉 —— 展示链路出问题不能反过来打断执行。
 */

const events = require("./events");

/* 单回合最多推送多少条步骤。到了就静默停止推送，回合照常跑完、结果照常落库。 */
const MAX_PUSH = 40;

/**
 * 单条事件 → 一条步骤 { name, status, summary }；不是步骤类事件就返回 null。
 * 直接复用 events.aggregate 的工作过程投影，避免这里再写一套同义逻辑
 * （两套投影一定会漂移：面板与实时流的步骤名对不上，用户会以为丢步）。
 */
function stepOf(ev) {
  if (!ev || typeof ev !== "object") return null;
  let worklog = [];
  try {
    worklog = events.aggregate([ev]).worklog || [];
  } catch (_) {
    return null;
  }
  const last = worklog.length ? worklog[worklog.length - 1] : null;
  if (!last) return null;
  const name = String(last.name || "").trim();
  if (!name) return null;
  return {
    kind: String(last.kind || "tool").slice(0, 12),
    name: name.slice(0, 40),
    status: String(last.status || "").slice(0, 20),
    summary: String(last.summary || "").slice(0, 160),
  };
}

/**
 * 造一个事件接收器：把每一步广播给渲染层。
 * @param {(channel:string, payload:object)=>void} broadcast Host 的广播函数
 * @param {string} sessionId 这一轮属于哪个会话（渲染层据此只画当前会话）
 */
function sink(broadcast, sessionId) {
  const sid = String(sessionId || "");
  let n = 0;
  return function onStep(ev) {
    if (typeof broadcast !== "function") return;
    if (n >= MAX_PUSH) return;
    const step = stepOf(ev);
    if (!step) return;
    n += 1;
    try {
      broadcast("bitbot:localAgent:step", { sessionId: sid, n, step, capped: n >= MAX_PUSH });
    } catch (_) {
      /* 推送失败不拦执行 */
    }
  };
}

module.exports = { MAX_PUSH, stepOf, sink };
