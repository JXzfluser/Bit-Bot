"use strict";

/**
 * runner.js — 第 226 轮：本地 Agent runner 编排（Phase 1 切片 B1）。
 *
 * 定位：把「一条 local_agent Bot 记录 + 一句任务」交给注入的 adapter 执行，
 * 再用 events.js 聚合出统一结果契约。本模块只做编排与守卫，不直接 spawn 进程：
 * 真实 `child_process` 工厂、引擎 adapters、model_bridge、审批裁决在后续切片接线。
 *
 * 边界（延续 Phase 0 / 切片 A）：
 *   - 纯编排 + 纯函数；不联网、不写盘、不依赖 Electron；
 *   - 内置 host 记录不走本 runner；非法规格 / 空 prompt / 缺 adapter 直接拒绝并给人话；
 *   - 超时竞态：到点未返回即按 timeout 中止，不等待 adapter 自愈；
 *   - 不读不存 Agent 本机 token；环境白名单与临时配置隔离不在本切片。
 */

const botSpecModule = require("../local_agent_bot");
const events = require("./events");

const DEFAULT_TIMEOUT_MS = 120000;

function cleanStr(v) {
  return typeof v === "string" ? v.trim() : "";
}

function reject(code, message) {
  return {
    ok: false,
    spec: null,
    finalText: "",
    changedFiles: [],
    worklog: [],
    permissionRequests: [],
    usage: {},
    exitCode: null,
    engineSessionId: "",
    error: { code, message },
    events: [],
    eventCount: 0,
  };
}

function withTimeout(promise, ms) {
  return new Promise((resolve, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise({ code: "timeout" }), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); rejectPromise(err); },
    );
  });
}

/**
 * 执行一次本地 Agent run。
 *
 * 入参：
 *   record   Bot 记录（bots.json 条目，经 local_agent_bot 规格归一）
 *   prompt   任务正文（不可信输入，原样透传，由 adapter 边界处理）
 *   ctx      附加上下文 { home, env, systemDirs, ... }，可空
 *   adapter  注入执行器：`adapter({ spec, prompt, ctx }) => { events[], exitCode?, engineSessionId?, usage? } | Promise<...>`
 *   timeoutMs 超时毫秒，缺省 120000
 *
 * 返回结果契约（与 events.aggregate 对齐，外加 ok / error / spec）。
 */
async function runLocalAgent({ record, prompt, ctx, adapter, timeoutMs, spec: specOverride }) {
  /* spec 可由调用方覆盖（第 332 轮「允许并重试」的一次性提档）。
     以前这里无条件重算 botSpec(record)，调用方传进来的提档会被悄悄丢掉。 */
  const spec = specOverride || botSpecModule.botSpec(record);

  if (!botSpecModule.isLocalAgentBot(record)) {
    return reject("host_record", "内置 BitBot 记录不走本地 Agent runner");
  }

  const validation = botSpecModule.validateLocalAgentBot(spec);
  if (!validation.ok) {
    return reject("invalid_spec", "Bot 规格校验未通过：" + validation.errors.join("; "));
  }

  const task = cleanStr(prompt);
  if (!task) {
    return reject("empty_prompt", "任务正文为空，无法发起本地 Agent");
  }

  if (typeof adapter !== "function") {
    return reject("no_adapter", "未注入执行 adapter，本切片不直接 spawn 本机 CLI");
  }

  const deadline = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

  /* 第 337 轮：adapter 每条事件都实时落到 liveEvents。外层超时兜底先于某些
     adapter 收尾时，已经跑过的步骤仍然能带回去给用户看，不再只剩一句「超时」。 */
  const liveEvents = [];
  const baseCtx = Object.assign({}, ctx || {}, {
    timeoutMs: deadline,
    onEvent: (ev) => {
      if (ev && liveEvents.length < 2000) liveEvents.push(ev);
      /* 第 339 轮：调用方也可以实时收事件（渲染层「跑着就能看见步骤」）。
         推送失败一律吞掉 —— 展示链路不能反过来打断执行。 */
      if (typeof (ctx && ctx.onEvent) === "function") { try { ctx.onEvent(ev); } catch (_) { /* ignore */ } }
    },
  });
  let adapterResult;
  try {
    adapterResult = await withTimeout(
      adapter({ spec, prompt: task, ctx: baseCtx }),
      deadline,
    );
  } catch (err) {
    if (err && err.code === "timeout") {
      const partial = events.aggregate(liveEvents);
      return Object.assign(reject("timeout", `执行超过 ${deadline}ms，已按超时中止`), {
        spec,
        finalText: partial.finalText,
        changedFiles: partial.changedFiles,
        worklog: partial.worklog,
        permissionRequests: partial.permissionRequests,
        events: partial.events,
        eventCount: partial.eventCount,
      });
    }
    const message = err && (err.message || String(err));
    return reject("adapter_error", "执行 adapter 出错：" + (message || "未知错误"));
  }

  const rawEvents =
    adapterResult && Array.isArray(adapterResult.events) ? adapterResult.events : [];
  const aggregated = events.aggregate(rawEvents);
  const fallbackExitCode =
    adapterResult && Number.isInteger(adapterResult.exitCode) ? adapterResult.exitCode : null;
  const exitCode = aggregated.exitCode !== null ? aggregated.exitCode : fallbackExitCode;
  const engineSessionId =
    aggregated.engineSessionId || (adapterResult && adapterResult.engineSessionId) || "";
  const usage =
    aggregated.usage && Object.keys(aggregated.usage).length > 0
      ? aggregated.usage
      : (adapterResult && adapterResult.usage) || {};
  const ok = aggregated.error === null && (exitCode === null || exitCode === 0);

  return {
    ok,
    spec,
    finalText: aggregated.finalText,
    changedFiles: aggregated.changedFiles,
    worklog: aggregated.worklog,
    permissionRequests: aggregated.permissionRequests,
    usage,
    exitCode,
    engineSessionId,
    error: aggregated.error,
    events: aggregated.events,
    eventCount: aggregated.eventCount,
  };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  runLocalAgent,
};
