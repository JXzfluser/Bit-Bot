"use strict";

/**
 * OpenCode headless adapter：`opencode run --format json -m <provider/model> <prompt>`。
 * stdout 的原始 JSON 事件归一成 BitBot 统一事件。
 * 权限映射：plan / ask 走内置只读 plan agent；workspace 走 build agent。
 * 项目模型模式下由 model_bridge 注入隔离的 OPENCODE_CONFIG 与临时 key。
 */

const { resolveBin, clip, summarize, runJsonLines } = require("./cli");

function buildArgs(spec, prompt, extraArgs) {
  const args = ["run", "--format", "json", "--agent", spec.permission === "plan" || spec.permission === "ask" ? "plan" : "build"];
  if (Array.isArray(extraArgs) && extraArgs.length) args.push(...extraArgs);
  const hasModel = Array.isArray(extraArgs) && extraArgs.includes("-m");
  if (!hasModel && spec.modelSource === "model" && spec.model) args.push("-m", String(spec.model));
  args.push(String(prompt || ""));
  return args;
}

function mapFileChange(tool, input) {
  const nm = String(tool || "").toLowerCase();
  const fp = input && (input.filePath || input.file_path || input.path);
  if (!fp) return null;
  if (nm === "write" || nm === "create") return { path: String(fp), kind: "add" };
  if (nm === "edit" || nm === "patch" || nm === "apply_patch" || nm === "multiedit") return { path: String(fp), kind: "edit" };
  return null;
}

function makeParser(push, state) {
  let started = false;
  return (line) => {
    let o;
    try { o = JSON.parse(line); } catch (_) { return; }
    if (!o || typeof o !== "object") return;
    const type = String(o.type || "");
    if (o.sessionID && !state.sessionId) state.sessionId = String(o.sessionID);
    if (!started && (type === "step_start" || type === "text" || type === "tool_use" || type === "step_finish")) {
      started = true;
      push({ type: "run.started", engine: "opencode", cwd: state.cwd, model: state.model });
    }
    if (type === "text" && o.part && o.part.text) {
      state.text += String(o.part.text);
      push({ type: "text.delta", text: String(o.part.text) });
      return;
    }
    if (type === "tool_use" && o.part) {
      const p = o.part;
      const name = String(p.tool || "tool");
      const st = p.state && typeof p.state === "object" ? p.state : {};
      push({ type: "tool.start", name, inputSummary: summarize(st.input) });
      const meta = st.metadata && typeof st.metadata === "object" ? st.metadata : {};
      const exit = Number.isInteger(meta.exit) ? meta.exit : 0;
      push({
        type: "tool.end",
        name,
        status: st.status === "error" || exit !== 0 ? "fail" : "ok",
        outputSummary: clip(st.output || st.title || "", 240),
      });
      const change = mapFileChange(name, st.input);
      if (change) push({ type: "file.change", path: change.path, kind: change.kind, diff: "" });
      return;
    }
    if (type === "step_finish" && o.part) {
      const p = o.part;
      const tk = p.tokens && typeof p.tokens === "object" ? p.tokens : {};
      const n = Number.isFinite(Number(tk.total)) ? Number(tk.total)
        : (Number.isFinite(Number(tk.input)) ? Number(tk.input) : 0) + (Number.isFinite(Number(tk.output)) ? Number(tk.output) : 0);
      state.tokens += n;
      state.costUsd += Number(p.cost) || 0;
      if (p.reason === "error") {
        push({ type: "run.error", code: "opencode_error", message: clip(p.error || "OpenCode 返回错误", 500) });
      }
      return;
    }
    if (type === "error") {
      const err = o.error || {};
      const msg = (err.data && err.data.message) || err.message || o.message || "OpenCode 返回错误";
      push({ type: "run.error", code: "opencode_error", message: clip(msg, 500) });
    }
  };
}

function createAdapter(opts) {
  const o = opts || {};
  return async function opencodeAdapter({ spec, prompt, ctx }) {
    const c = ctx || {};
    const bin = resolveBin("opencode", o);
    const events = [];
    /* 第 337 轮：同一条事件也实时交给 runner（ctx.onEvent）。
       这样外层超时兜底收束时，已经跑过的步骤不会随 Promise 一起被丢掉。 */
    const push = (ev) => {
      events.push(ev);
      if (typeof c.onEvent === "function") { try { c.onEvent(ev); } catch (_) {} }
    };
    if (!bin) {
      push({ type: "run.error", code: "engine_not_found", message: "本机没有找到 opencode 可执行文件；先安装 OpenCode 或检查 PATH。" });
      return { events, exitCode: 127 };
    }
    const state = { text: "", sessionId: "", cwd: String(c.cwd || process.cwd()), model: String(spec.model || ""), tokens: 0, costUsd: 0 };
    const parser = makeParser(push, state);
    const timeoutMs = Number(c.timeoutMs) || 300000;
    const extra = c.modelBridge && Array.isArray(c.modelBridge.extraArgs) ? c.modelBridge.extraArgs : [];
    const res = await runJsonLines({
      bin,
      args: buildArgs(spec, prompt, extra),
      cwd: state.cwd,
      env: c.env || process.env,
      input: "",
      timeoutMs,
      cancelPromise: c.cancelPromise,
      onLine: (line) => parser(line),
    });
    if (res.spawnError) {
      push({ type: "run.error", code: "spawn_failed", message: clip(res.spawnError, 300) });
    } else if (res.cancelled) {
      push({ type: "run.error", code: "cancelled", message: "已取消本次执行" });
    } else if (res.timedOut) {
      push({ type: "run.error", code: "timeout", message: `OpenCode 超过 ${timeoutMs}ms 未完成，已终止。` });
    } else if (!events.some((e) => e.type === "run.finished" || e.type === "run.error")) {
      if (res.exitCode && res.exitCode !== 0) {
        push({ type: "run.error", code: "nonzero_exit", message: clip(res.stderr || `OpenCode 退出码 ${res.exitCode}`, 500) });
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

module.exports = { createAdapter, buildArgs, makeParser, mapFileChange };
