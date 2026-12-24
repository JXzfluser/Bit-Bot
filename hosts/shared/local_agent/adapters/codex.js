"use strict";

/**
 * Codex CLI headless adapter：`codex exec --json --skip-git-repo-check -C <cwd> -s <sandbox> -`。
 * 提示词走 stdin（结尾的 `-` 告诉 codex 从 stdin 读）；stdout 的 JSONL 归一成
 * BitBot 统一事件。`plan` → read-only，`workspace` → workspace-write；
 * `ask` 在 headless 下无法逐条询问，按最保守的 read-only 运行，不偷偷放宽。
 */

const { resolveBin, clip, summarize, runJsonLines } = require("./cli");

const SANDBOX = { plan: "read-only", workspace: "workspace-write", ask: "read-only" };

function buildArgs(spec, cwd, extraArgs) {
  const args = ["exec", "--json", "--skip-git-repo-check", "-C", cwd, "-s", SANDBOX[spec.permission] || "read-only"];
  if (Array.isArray(extraArgs) && extraArgs.length) args.push(...extraArgs);
  if (!(Array.isArray(extraArgs) && extraArgs.includes("-m")) && spec.modelSource === "model" && spec.model) {
    args.push("--model", spec.model);
  }
  args.push("-");
  return args;
}

function mapChangeKind(kind) {
  const k = String(kind || "").toLowerCase();
  if (k === "add" || k === "create" || k === "created") return "add";
  if (k === "delete" || k === "deleted" || k === "remove") return "delete";
  return "edit";
}

function makeParser(push, state) {
  let finished = false;
  return (line) => {
    let o;
    try { o = JSON.parse(line); } catch (_) { return; }
    if (!o || typeof o !== "object") return;
    const type = String(o.type || "");
    if (type === "thread.started") {
      state.sessionId = String(o.thread_id || state.sessionId || "");
      push({ type: "run.started", engine: "codex", cwd: state.cwd, model: state.model });
      return;
    }
    if (type === "turn.completed") {
      finished = true;
      const u = o.usage || {};
      // OpenAI 的 input_tokens 已含 cached tokens，不再重复相加。
      const tokens = ["input_tokens", "output_tokens"].reduce(
        (n, k) => n + (Number.isFinite(Number(u[k])) ? Number(u[k]) : 0), 0,
      );
      push({
        type: "run.finished",
        exitCode: 0,
        finalText: state.text,
        engineSessionId: state.sessionId,
        usage: { tokens },
      });
      return;
    }
    if (type === "turn.failed" || type === "error") {
      finished = true;
      const msg = (o.error && (o.error.message || o.error)) || o.message || "Codex 返回错误";
      push({ type: "run.error", code: type === "turn.failed" ? "turn_failed" : "codex_error", message: clip(msg, 500) });
      return;
    }
    if (type === "item.completed" && o.item && typeof o.item === "object") {
      const item = o.item;
      if (item.type === "agent_message" && item.text) {
        state.text += (state.text ? "\n\n" : "") + String(item.text);
        push({ type: "text.delta", text: String(item.text) });
      } else if (item.type === "command_execution") {
        push({ type: "tool.start", name: "shell", inputSummary: summarize(item.command) });
        push({
          type: "tool.end",
          name: "shell",
          status: item.status === "failed" || (Number.isInteger(item.exit_code) && item.exit_code !== 0) ? "fail" : "ok",
          outputSummary: summarize(item.aggregated_output),
        });
      } else if (item.type === "file_change" && Array.isArray(item.changes)) {
        for (const ch of item.changes) {
          if (!ch || !ch.path) continue;
          push({ type: "file.change", path: String(ch.path), kind: mapChangeKind(ch.kind), diff: String(ch.diff || "") });
        }
      } else if (item.type === "mcp_tool_call") {
        const name = String(item.tool || item.name || "mcp");
        push({ type: "tool.start", name, inputSummary: summarize(item.arguments) });
        push({ type: "tool.end", name, status: item.error ? "fail" : "ok", outputSummary: summarize(item.result || item.error) });
      } else if (item.type === "todo_list" && Array.isArray(item.items)) {
        push({
          type: "plan.update",
          items: item.items.map((x) => ({ text: String((x && (x.text || x.content)) || ""), state: String((x && x.completed) ? "done" : "todo") })),
        });
      }
    }
  };
}

function createAdapter(opts) {
  const o = opts || {};
  return async function codexAdapter({ spec, prompt, ctx }) {
    const c = ctx || {};
    const bin = resolveBin("codex", o);
    const events = [];
    /* 第 337 轮：同一条事件也实时交给 runner（ctx.onEvent）。
       这样外层超时兜底收束时，已经跑过的步骤不会随 Promise 一起被丢掉。 */
    const push = (ev) => {
      events.push(ev);
      if (typeof c.onEvent === "function") { try { c.onEvent(ev); } catch (_) {} }
    };
    if (!bin) {
      push({ type: "run.error", code: "engine_not_found", message: "本机没有找到 codex 可执行文件；先安装 Codex CLI 或检查 PATH。" });
      return { events, exitCode: 127 };
    }
    const state = { text: "", sessionId: "", cwd: String(c.cwd || process.cwd()), model: String(spec.model || "") };
    const parser = makeParser(push, state);
    const timeoutMs = Number(c.timeoutMs) || 300000;
    const extra = c.modelBridge && Array.isArray(c.modelBridge.extraArgs) ? c.modelBridge.extraArgs : [];
    const res = await runJsonLines({
      bin,
      args: buildArgs(spec, state.cwd, extra),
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
      push({ type: "run.error", code: "timeout", message: `Codex 超过 ${timeoutMs}ms 未完成，已终止。` });
    } else if (!events.some((e) => e.type === "run.finished" || e.type === "run.error")) {
      if (res.exitCode && res.exitCode !== 0) {
        push({ type: "run.error", code: "nonzero_exit", message: clip(res.stderr || `Codex 退出码 ${res.exitCode}`, 500) });
      } else {
        push({
          type: "run.finished",
          exitCode: res.exitCode == null ? 1 : res.exitCode,
          finalText: state.text,
          engineSessionId: state.sessionId,
          usage: {},
        });
      }
    }
    return { events, exitCode: res.exitCode, engineSessionId: state.sessionId };
  };
}

module.exports = { createAdapter, buildArgs, makeParser };
