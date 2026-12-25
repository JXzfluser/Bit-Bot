"use strict";

/**
 * Claude Code headless adapter：`claude -p --output-format stream-json --verbose`。
 * 提示词走 stdin，不把长任务塞进命令行参数；解析到的助手文本/工具调用/结果
 * 翻译成 BitBot 统一事件（见 ../events.js）。
 */

const fs = require("fs");
const path = require("path");

const { resolveBin, clip, summarize, runJsonLines } = require("./cli");

const PERMISSION_MODE = {
  plan: "plan",
  workspace: "acceptEdits",
  /* 第 341 轮：「每步都问」不再是一个假的档位。以前 manual 在 headless 下等于
     「全都拒」，挂上 --permission-prompt-tool stdio 后引擎会在每个需要授权的
     工具调用前发 control_request(can_use_tool)，由宿主（审批卡）回 allow/deny。 */
  ask: "default",
};

/* 「每步都问」档：从 stdin 读 JSONL 用户消息、并通过 stdin 回控制响应。 */
function isAsk(spec) {
  return Boolean(spec && spec.permission === "ask");
}

function buildArgs(spec, extraArgs) {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", PERMISSION_MODE[spec.permission] || "plan"];
  if (isAsk(spec)) args.push("--permission-prompt-tool", "stdio", "--input-format", "stream-json");
  if (Array.isArray(extraArgs) && extraArgs.length) args.push(...extraArgs);
  if (!(Array.isArray(extraArgs) && extraArgs.includes("--settings")) && spec.modelSource === "model" && spec.model) {
    args.push("--model", spec.model);
  }
  return args;
}

/* stream-json 输入格式要求把用户话包成一条 user 消息（一行 JSON）。 */
function streamInput(prompt) {
  return JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "text", text: String(prompt || "") }] },
  }) + "\n";
}

/* 控制响应：allow 原样带回 input；deny 带一句给人看的原因。 */
function controlResponse(requestId, decision, input) {
  const d = decision && typeof decision === "object" ? decision : {};
  const resp = d.allow
    ? { behavior: "allow", updatedInput: d.updatedInput && typeof d.updatedInput === "object" ? d.updatedInput : (input || {}) }
    : { behavior: "deny", message: clip(d.message || "用户没有批准这一步", 200) };
  return JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: String(requestId || ""), response: resp } }) + "\n";
}

/* 被挡操作要给人看：优先给「哪个文件 / 哪条命令」，而不是一整串 JSON。
   summarize() 是给工具步骤用的紧凑摘要，直接拿来当「被挡的操作」太机器味。 */
function denialText(input, cwd) {
  const i = input && typeof input === "object" ? input : {};
  const p = i.file_path || i.path || i.notebook_path || i.filePath;
  if (p) {
    /* 工作区内的文件说相对路径（主流 Agent 就这么显示），外部的保留全路径。
       macOS 上 /var 与 /private/var 指向同一处，所以要按真实路径也比一次。 */
    const abs = String(p);
    const roots = [String(cwd || "")];
    try { roots.push(fs.realpathSync(String(cwd || ""))); } catch (_) { /* 目录不在就算了 */ }
    for (const r0 of roots) {
      const root = String(r0).replace(/[\\/]+$/, "");
      if (!root) continue;
      const rel = path.relative(root, abs);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel;
    }
    return abs;
  }
  if (typeof i.command === "string" && i.command.trim()) return i.command.trim();
  if (typeof i.query === "string" && i.query.trim()) return i.query.trim();
  if (typeof i.pattern === "string" && i.pattern.trim()) return i.pattern.trim();
  return summarize(i) || "";
}

function usageTokens(u) {
  if (!u || typeof u !== "object") return 0;
  const keys = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"];
  return keys.reduce((n, k) => n + (Number.isFinite(Number(u[k])) ? Number(u[k]) : 0), 0);
}

function makeParser(push, state) {
  let sawResult = false;
  return (line) => {
    let o;
    try { o = JSON.parse(line); } catch (_) { return; }
    if (!o || typeof o !== "object") return;
    if (o.type === "control_request") {
      /* 第 341 轮：引擎在每个要授权的工具调用前停在这里，等宿主点头。
         宿主不回，引擎就一直等 —— 所以没有审批通道时必须当场拒绝，不能装作没看见。 */
      const req = o.request && typeof o.request === "object" ? o.request : {};
      if (req.subtype === "can_use_tool") {
        const input = req.input && typeof req.input === "object" ? req.input : {};
        const meta = {
          id: String(o.request_id || ""),
          toolUseId: String(req.tool_use_id || ""),
          tool: String(req.tool_name || req.display_name || "tool"),
          command: denialText(input, state.cwd).slice(0, 240),
          input,
        };
        if (typeof state.onAsk === "function") state.onAsk(meta);
        else push({ type: "permission.request", id: meta.toolUseId || meta.id, tool: meta.tool, command: meta.command, scope: "ask" });
      }
      return;
    }
    if (o.type === "system" && o.subtype === "init") {
      state.sessionId = String(o.session_id || state.sessionId || "");
      push({ type: "run.started", engine: "claude", cwd: String(o.cwd || ""), model: String(o.model || "") });
      return;
    }
    if (o.type === "assistant" && o.message && Array.isArray(o.message.content)) {
      if (o.session_id) state.sessionId = String(o.session_id);
      for (const block of o.message.content) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "text" && block.text) {
          state.text += String(block.text);
          push({ type: "text.delta", text: String(block.text) });
        } else if (block.type === "tool_use") {
          const name = String(block.name || "tool");
          if (block.id) state.toolNames[block.id] = name;
          push({ type: "tool.start", name, inputSummary: summarize(block.input) });
          const fp = block.input && (block.input.file_path || block.input.path || block.input.notebook_path);
          if (fp && /^(Write|Edit|MultiEdit|NotebookEdit)$/i.test(name)) {
            push({ type: "file.change", path: String(fp), kind: /^Write$/i.test(name) ? "add" : "edit", diff: "" });
          }
        }
      }
      return;
    }
    if (o.type === "user" && o.message && Array.isArray(o.message.content)) {
      for (const block of o.message.content) {
        if (!block || block.type !== "tool_result") continue;
        const name = state.toolNames[block.tool_use_id] || "tool";
        push({
          type: "tool.end",
          name,
          status: block.is_error ? "fail" : "ok",
          outputSummary: summarize(block.content),
        });
      }
      return;
    }
    if (o.type === "result") {
      sawResult = true;
      /* 「每步都问」档下 stdin 一直开着等控制响应；回合收尾就把它关上，
         否则 stream-json 输入模式下引擎会继续等下一句，看着像卡住。 */
      if (typeof state.endInput === "function") state.endInput();
      /* 被权限挡住的操作（第 332 轮）：Claude 在 headless 下不会停下来问，
         而是把没执行成的操作用 permission_denials 一次性报回来。
         以前这段被整段丢掉 ⇒ 用户只看到「任务没做完」，不知道是被权限卡住。
         这里如实转成 permission.request，交给宿主决定要不要提权重试。 */
      const denials = Array.isArray(o.permission_denials) ? o.permission_denials : [];
      for (let i = 0; i < denials.length && i < 6; i++) {
        const d = denials[i] || {};
        push({
          type: "permission.request",
          id: String(d.tool_use_id || "denial-" + i),
          tool: String(d.tool_name || "tool"),
          command: denialText(d.tool_input, state.cwd).slice(0, 240),
          scope: String(state.permission || ""),
        });
      }
      const err = Boolean(o.is_error) || (o.subtype && o.subtype !== "success");
      if (err) {
        push({ type: "run.error", code: String(o.subtype || "claude_error"), message: clip(o.result || "Claude Code 返回错误", 500) });
      }
      push({
        type: "run.finished",
        exitCode: err ? 1 : 0,
        finalText: String(o.result || state.text || ""),
        engineSessionId: String(o.session_id || state.sessionId || ""),
        usage: { tokens: usageTokens(o.usage), costUsd: Number(o.total_cost_usd) || 0 },
      });
    }
  };
}

function createAdapter(opts) {
  const o = opts || {};
  return async function claudeAdapter({ spec, prompt, ctx }) {
    const c = ctx || {};
    const bin = resolveBin("claude", o);
    const events = [];
    /* 第 337 轮：同一条事件也实时交给 runner（ctx.onEvent）。
       这样外层超时兜底收束时，已经跑过的步骤不会随 Promise 一起被丢掉。 */
    const push = (ev) => {
      events.push(ev);
      if (typeof c.onEvent === "function") { try { c.onEvent(ev); } catch (_) {} }
    };
    if (!bin) {
      push({ type: "run.error", code: "engine_not_found", message: "本机没有找到 claude 可执行文件；先安装 Claude Code 或检查 PATH。" });
      return { events, exitCode: 127 };
    }
    const ask = isAsk(spec);
    let stdin = null;
    const decided = new Set();
    const state = {
      text: "", sessionId: "", toolNames: {}, permission: String(spec.permission || ""), cwd: String(c.cwd || process.cwd()),
      endInput: () => { if (stdin) stdin.end(); },
      onAsk: (meta) => {
        /* 一次审批只回一次；宿主给 allow/deny，没通道/超时/出错一律按 deny 处理并留证。
           allow 只对这一回合的这一步生效 —— 不改 Bot 配置、不写永久白名单。 */
        const finish = (decision) => {
          if (!meta.id || decided.has(meta.id)) return;
          decided.add(meta.id);
          const d = decision && typeof decision === "object" ? decision : { allow: false, message: "审批结果无效，这一步没执行" };
          if (stdin) stdin.write(controlResponse(meta.id, d, meta.input));
          if (!d.allow) {
            push({ type: "permission.request", id: meta.toolUseId || meta.id, tool: meta.tool, command: meta.command, scope: "ask" });
          }
        };
        const asker = typeof c.askPermission === "function" ? c.askPermission : null;
        if (!asker) return finish({ allow: false, message: "当前没有审批通道，这一步没执行" });
        let timer = null;
        const limit = Number(c.askTimeoutMs) > 0 ? Number(c.askTimeoutMs) : 120000;
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => resolve({ allow: false, message: "等审批超时，这一步没执行" }), limit);
          if (timer.unref) timer.unref();
        });
        const asked = Promise.resolve()
          .then(() => asker({ id: meta.id, tool: meta.tool, command: meta.command, input: meta.input }))
          .catch(() => ({ allow: false, message: "审批通道出错，这一步没执行" }));
        /* 超时要和「等回执」赛跑，而不是等回执回来再比 —— 通道不回的时候只能靠它兜底。 */
        Promise.race([asked, timeout]).then((d) => { clearTimeout(timer); finish(d); });
      },
    };
    let parser = makeParser(push, state);
    const timeoutMs = Number(c.timeoutMs) || 300000;
    const extra = c.modelBridge && Array.isArray(c.modelBridge.extraArgs) ? c.modelBridge.extraArgs : [];
    const res = await runJsonLines({
      bin,
      args: buildArgs(spec, extra),
      cwd: c.cwd || process.cwd(),
      env: c.env || process.env,
      input: ask ? streamInput(prompt) : prompt,
      timeoutMs,
      cancelPromise: c.cancelPromise,
      holdStdin: ask,
      onStdin: (handle) => { stdin = handle; },
      onLine: (line) => parser(line),
    });
    if (res.spawnError) {
      push({ type: "run.error", code: "spawn_failed", message: clip(res.spawnError, 300) });
    } else if (res.cancelled) {
      push({ type: "run.error", code: "cancelled", message: "已取消本次执行" });
    } else if (res.timedOut) {
      push({ type: "run.error", code: "timeout", message: `Claude Code 超过 ${timeoutMs}ms 未完成，已终止。` });
    } else if (!events.some((e) => e.type === "run.finished")) {
      if (res.exitCode && res.exitCode !== 0) {
        push({ type: "run.error", code: "nonzero_exit", message: clip(res.stderr || `Claude Code 退出码 ${res.exitCode}`, 500) });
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

module.exports = { createAdapter, buildArgs, makeParser, usageTokens, isAsk, streamInput, controlResponse };
