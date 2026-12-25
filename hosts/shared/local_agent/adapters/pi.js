"use strict";

/**
 * Pi headless adapter：`pi --mode json -p --no-session`。
 * 提示词走 stdin；stdout 的 JSONL 事件归一成 BitBot 统一事件。
 * 权限映射：plan / ask 只开放只读工具（read,grep,find,ls），workspace 用默认工具；
 * 非交互模式不信任项目本地 `.pi` 扩展（--no-approve），避免执行仓库里的未知脚本。
 */

const { resolveBin, clip, summarize, runJsonLines } = require("./cli");

const READ_ONLY_TOOLS = "read,grep,find,ls";

function buildArgs(spec, extraArgs) {
  const args = ["--mode", "json", "-p", "--no-session", "--no-approve"];
  if (spec.permission === "plan" || spec.permission === "ask") args.push("--tools", READ_ONLY_TOOLS);
  if (Array.isArray(extraArgs) && extraArgs.length) args.push(...extraArgs);
  const hasModel = Array.isArray(extraArgs) && (extraArgs.includes("--model") || extraArgs.includes("--provider"));
  if (!hasModel && spec.modelSource === "model" && spec.model) args.push("--model", String(spec.model));
  return args;
}

function resultText(result) {
  if (typeof result === "string") return result;
  if (result && Array.isArray(result.content)) {
    return result.content.map((c) => (c && c.type === "text" ? String(c.text || "") : "")).filter(Boolean).join("\n");
  }
  return summarize(result);
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c) => (c && c.type === "text" ? String(c.text || "") : "")).join("");
}

function usageOf(u) {
  if (!u || typeof u !== "object") return 0;
  if (Number.isFinite(Number(u.totalTokens))) return Number(u.totalTokens);
  return ["input", "output", "cacheRead", "cacheWrite"].reduce(
    (n, k) => n + (Number.isFinite(Number(u[k])) ? Number(u[k]) : 0), 0,
  );
}

function makeParser(push, state) {
  let finished = false;
  return (line) => {
    let o;
    try { o = JSON.parse(line); } catch (_) { return; }
    if (!o || typeof o !== "object") return;
    const type = String(o.type || "");
    if (type === "session") {
      state.sessionId = String(o.id || state.sessionId || "");
      state.cwd = String(o.cwd || state.cwd || "");
      push({ type: "run.started", engine: "pi", cwd: state.cwd, model: state.model });
      return;
    }
    if (type === "message_start" && o.message && o.message.role === "assistant") {
      if (o.message.model) state.model = String(o.message.model);
      return;
    }
    if (type === "message_update") {
      const ame = o.assistantMessageEvent || {};
      if (ame.type === "text_delta" && ame.delta) {
        state.sawTextDelta = true;
        state.text += String(ame.delta);
        push({ type: "text.delta", text: String(ame.delta) });
      } else if (ame.type === "toolcall_end" && ame.toolCall) {
        const tc = ame.toolCall;
        const nm = String(tc.name || "").toLowerCase();
        const args = tc.arguments && typeof tc.arguments === "object" ? tc.arguments : {};
        const fp = args.path || args.file_path || args.notebook_path;
        if (fp && (nm === "write" || nm === "edit" || nm === "patch")) {
          push({ type: "file.change", path: String(fp), kind: nm === "write" ? "add" : "edit", diff: "" });
        }
      }
      return;
    }
    if (type === "message_end" && o.message && o.message.role === "assistant") {
      const msg = o.message;
      if (msg.model) state.model = String(msg.model);
      if (!state.sawTextDelta) {
        const text = contentText(msg.content);
        if (text) {
          state.sawTextDelta = true;
          state.text += text;
          push({ type: "text.delta", text });
        }
      }
      const u = msg.usage || {};
      state.tokens += usageOf(u);
      state.costUsd += Number(u.cost && u.cost.total) || 0;
      if (msg.stopReason === "error" || msg.stopReason === "aborted") {
        push({
          type: "run.error",
          code: msg.stopReason === "aborted" ? "pi_aborted" : "pi_error",
          message: clip(msg.errorMessage || "Pi 返回错误", 500),
        });
      }
      return;
    }
    if (type === "tool_execution_start") {
      push({ type: "tool.start", name: String(o.toolName || "tool"), inputSummary: summarize(o.args) });
      return;
    }
    if (type === "tool_execution_end") {
      push({
        type: "tool.end",
        name: String(o.toolName || "tool"),
        status: o.isError ? "fail" : "ok",
        outputSummary: clip(resultText(o.result), 240),
      });
      return;
    }
    if (type === "agent_end" || type === "agent_settled") {
      if (finished || type === "agent_settled") return;
      finished = true;
      push({
        type: "run.finished",
        exitCode: 0,
        finalText: state.text,
        engineSessionId: state.sessionId,
        usage: { tokens: state.tokens, costUsd: Number(state.costUsd.toFixed(6)) },
      });
    }
  };
}

function createAdapter(opts) {
  const o = opts || {};
  return async function piAdapter({ spec, prompt, ctx }) {
    const c = ctx || {};
    const bin = resolveBin("pi", o);
    const events = [];
    /* 第 337 轮：同一条事件也实时交给 runner（ctx.onEvent）。
       这样外层超时兜底收束时，已经跑过的步骤不会随 Promise 一起被丢掉。 */
    const push = (ev) => {
      events.push(ev);
      if (typeof c.onEvent === "function") { try { c.onEvent(ev); } catch (_) {} }
    };
    if (!bin) {
      push({ type: "run.error", code: "engine_not_found", message: "本机没有找到 pi 可执行文件；先安装 Pi 或检查 PATH。" });
      return { events, exitCode: 127 };
    }
    const state = { text: "", sessionId: "", cwd: String(c.cwd || process.cwd()), model: String(spec.model || ""), sawTextDelta: false, tokens: 0, costUsd: 0 };
    const parser = makeParser(push, state);
    const timeoutMs = Number(c.timeoutMs) || 300000;
    const extra = c.modelBridge && Array.isArray(c.modelBridge.extraArgs) ? c.modelBridge.extraArgs : [];
    const res = await runJsonLines({
      bin,
      args: buildArgs(spec, extra),
      cwd: state.cwd,
      env: c.env || process.env,
      input: prompt,
      timeoutMs,
      cancelPromise: c.cancelPromise,
      onLine: (line) => parser(line),
    });
    if (res.spawnError) {
      push({ type: "run.error", code: "spawn_failed", message: clip(res.spawnError, 300) });
    } else if (res.cancelled) {
      push({ type: "run.error", code: "cancelled", message: "已取消本次执行" });
    } else if (res.timedOut) {
      push({ type: "run.error", code: "timeout", message: `Pi 超过 ${timeoutMs}ms 未完成，已终止。` });
    } else if (!events.some((e) => e.type === "run.finished" || e.type === "run.error")) {
      if (res.exitCode && res.exitCode !== 0) {
        push({ type: "run.error", code: "nonzero_exit", message: clip(res.stderr || `Pi 退出码 ${res.exitCode}`, 500) });
      } else {
        push({
          type: "run.finished",
          exitCode: res.exitCode == null ? 1 : res.exitCode,
          finalText: state.text,
          engineSessionId: state.sessionId,
          usage: { tokens: state.tokens, costUsd: Number(state.costUsd.toFixed(6)) },
        });
      }
    }
    return { events, exitCode: res.exitCode, engineSessionId: state.sessionId };
  };
}

module.exports = { createAdapter, buildArgs, makeParser };
