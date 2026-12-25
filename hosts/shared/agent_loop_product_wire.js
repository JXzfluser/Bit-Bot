"use strict";

const fs = require("fs");
const path = require("path");
const { canonicalAction } = require("./host_approval_gate");
const { buildToolPolicy } = require("./tool_policy");
const { DEFAULTS } = require("./machine_identity");
const codeTools = require("./code_tools");
const agentMemory = require("./agent_memory");
const codeTask = require("./code_task");
const agentWorkspace = require("./agent_workspace");
const llmLocalTools = require("./llm_local_tools");
const pluginToolRuntime = require("./plugin_tool_runtime");
const toolCallLeak = require("./tool_call_leak");

/* GP-96/97 §5.7 进度：AgentLoop 时代的回合不再走「一次批量 effects」，于是
   executeHostEffects 里那个进度发射器**一次都没被喂到** —— 桌面 UI 的 #turn-progress
   行与手机 SSE 的 progress 帧双双空转（scripts/prove_gp96_progress.js 的真回合三条
   断言今天就是红的，原文见 report.md §8.62）。这里补的是同一条链路的另一半：
   · kernel 的每一次 llm_chat 跳 → 一条 model_reply 的 start/done（总数未知 ⇒ total 传 0，
     协议层的 reducer 明确允许「没有 total 就沿用上一个」，不猜数）；
   · 本文件里两处**真** executeHostEffects（web_fetch / send_mail）→ 把调用方的
     onProgress 一起交进去，让 host_ffi 里那个既有的发射器自然发 start/done。
   没传 onProgress 时 createProgressEmitter 整体 no-op，行为与改之前逐字节一致。 */
let _createProgressEmitter = null;
try {
  _createProgressEmitter = require("./turn_progress").createProgressEmitter;
} catch (_) {
  try {
    _createProgressEmitter = require("../shared/turn_progress").createProgressEmitter;
  } catch (_) {
    _createProgressEmitter = null;
  }
}

/**
 * One Host FFI op for the kernel AgentLoop.
 * The kernel owns think → call → observe. This file does not call the model
 * again when a reply contains tool calls.
 */

function readBounded(ffi, rel) {
  if (!ffi || !ffi.REPO_ROOT) return "read: path not found";
  const root = path.resolve(String(ffi.REPO_ROOT));
  const target = path.resolve(root, String(rel || ""));
  if (target !== root && !target.startsWith(root + path.sep)) {
    return "read: path not found";
  }
  try {
    return fs.readFileSync(target, "utf8");
  } catch (_) {
    return "read: path not found";
  }
}

function readFixtures() {
  try {
    const parsed = JSON.parse(process.env.BITBOT_LOOP_READ_JSON || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    return {};
  }
}

function approvalMode() {
  const mode = String(process.env.BITBOT_LOOP_APPROVAL || "deny");
  if (mode === "allow" || mode === "cancel") return mode;
  return "deny";
}

/**
 * K-1/K-3: where one Bot's agent context lives.
 *
 * The slot arrives from the kernel as a bot id, and it ends up in a FILE PATH.
 * It must therefore never be able to escape the context directory: a bot id
 * like "../../etc/passwd" must not become a path.
 */
// GP-185: 默认机器 id 不在这里再写一次（machine_identity 是唯一来源）。
const DEFAULT_CONTEXT_MACHINE = DEFAULTS.desktop;

/**
 * B-5:这台机器叫什么。
 *
 * 上下文槽位从 per-(Bot, 会话) 扩成 per-(机器, Bot, 会话) ——
 * 同一段对话不该在两台机器上续着(那是串味,不是记得我)。
 *
 * **机器维度归 Host,不给内核**:内核是机器无关的(同一个二进制在每台机器上跑),
 * 而且 Host 侧能同时算出新路径和老路径,迁移才好做。
 */
function agentContextMachine(machineId) {
  const raw = String(machineId || "").trim();
  let safe = raw.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64);
  if (safe === "" || safe === "." || safe === "..") safe = DEFAULT_CONTEXT_MACHINE;
  return safe;
}

function agentContextPath(ffi, slot, machineId) {
  const raw = String(slot || "").trim();
  let safe = raw.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64);
  if (safe === "" || safe === "." || safe === "..") safe = "agent-bit";
  const dir = path.join(String((ffi && ffi.DATA_ROOT) || "."), "agent-context");
  const machine = agentContextMachine(machineId);
  return {
    dir,
    file: path.join(dir, machine, safe + ".ctx"),
    // 分机器之前,上下文是平铺在 agent-context/ 下的 —— 这条是迁移源。
    legacyFile: path.join(dir, safe + ".ctx"),
  };
}

/**
 * 和内核同一把尺子（`runtime/agent_context.mbt::estimate_tokens`）：
 * ASCII 按 4 字符 ≈ 1 token，CJK 一字符 ≈ 1 token。
 * Host 不解析上下文的语义（K-1：它只存字节），但**可以**量尺寸。
 */
function contextTokenEstimate(text) {
  let ascii = 0;
  let cjk = 0;
  for (const ch of String(text || "")) {
    const c = ch.codePointAt(0);
    if (c >= 0x4e00 && c <= 0x9fff) cjk += 1;
    else ascii += 1;
  }
  return Math.floor((ascii + 3) / 4) + cjk;
}

const AGENT_CONTEXT_DEFAULT_BUDGET = 24000;

/** 上下文头部 v1 行带着它自己的预算（内核决定的），Host 只读不猜。 */
function contextBudgetOf(text) {
  const first = String(text || "").split("\n")[0] || "";
  /* 编码是 **tab** 分隔（agent_context.encode），历史上有过 `|` 的旧写法 ⇒ 两种都认。 */
  const parts = first.indexOf("\t") >= 0 ? first.split("\t") : first.split("|");
  if (parts[0] === "v1" && parts.length >= 3) {
    const n = Number(parts[2]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return AGENT_CONTEXT_DEFAULT_BUDGET;
}

/**
 * 回合预算可以按回合给（2026-12-05）。
 *
 * 内核的默认上下文预算写死在 `runtime/agent_context.mbt`（24k token），而代码活
 * 要翻 1.5MB 的 UI 壳，一轮读几次窗口就顶到顶，直接
 * `agent loop stopped: token budget exhausted`。内核**认它自己那条 v1 头里的预算**
 * （decode 时读第 3 个字段），所以 Host 只要在交上下文的时候把这个数字改大，
 * 不必重建内核 —— 预算的开关就留在 Host 这一层。
 */
function withBudget(text, budget, slot) {
  const n = Number(budget || 0);
  if (!Number.isFinite(n) || n <= 0) return text;
  const body = String(text || "");
  if (!body) {
    /* 没有历史也要给：内核在 `load` 回空串时会自己 new 一个 24k 的上下文。
       这里补一条只有头的记录，预算才生效（session_id 内核会对齐，填槽位名即可）。 */
    const keep = 6;
    return ["v1\t" + String(slot || "") + "\t" + n + "\t" + keep + "\t0", "s\t", ""].join("\n");
  }
  const lines = body.split("\n");
  const head = lines[0] || "";
  const sep = head.indexOf("\t") >= 0 ? "\t" : "|";
  const parts = head.split(sep);
  if (parts[0] !== "v1" || parts.length < 5) return body;
  parts[2] = String(n);
  lines[0] = parts.join(sep);
  return lines.join("\n");
}

/**
 * 群成员回合的私有上下文是「锦上添花」：真正的群共享上下文由 Host 塞进 prompt 的
 * 「最近群聊记录」承载（AR-07）。但这份私有历史会**跨轮累积**——而内核的失败是
 * 终局性的：一旦 `estimated_tokens > budget`，它先 compact，压不下来就直接
 * `agent loop stopped: token budget exhausted` 收场，**每一轮都这样**，因为历史只增不减。
 *
 * 实测：5 人群里「事实编辑」的槽位涨到 178 KB（≈6 万 token，预算是 24000），于是
 * 用户每次看到的都是「收齐 2/3 · 事实编辑失败」——不是模型不行，是它一进门就超重。
 *
 * 所以读的时候量一次：已经超预算就当没有历史，让它从干净上下文开跑。下一轮 save
 * 会把这堆脂肪写掉，自然收敛。私聊不动（那是「它记得我」，用户要的就是长期记忆）。
 */
function staleRoomContext(text, slot) {
  if (!/__room-/.test(String(slot || ""))) return false;
  const body = String(text || "");
  return contextTokenEstimate(body) > contextBudgetOf(body);
}

function readAgentContext(ffi, slot, machineId, opts) {
  const budget = Number((opts && opts.budget) || 0);
  const text = readAgentContextRaw(ffi, slot, machineId);
  const out = withBudget(text, budget, slot);
  if (process.env.BITBOT_DEBUG_BUDGET) {
    try {
      require("fs").appendFileSync(
        "/tmp/bitbot-budget.log",
        JSON.stringify({ at: new Date().toISOString(), slot, budget, inHead: String(text || "").split("\n")[0] || "", outHead: String(out || "").split("\n")[0] || "", bytes: String(out || "").length }) + "\n",
      );
    } catch (_) {}
  }
  return out;
}

function cleanContextForRead(text, slot) {
  if (staleRoomContext(text, slot)) return "";
  const s = toolCallLeak.sanitizeAgentContext(text);
  return s.cleaned ? s.text : text;
}

function readAgentContextRaw(ffi, slot, machineId) {
  const { file, legacyFile } = agentContextPath(ffi, slot, machineId);
  try {
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, "utf8");
      return cleanContextForRead(text, slot);
    }
    // 迁移:老槽位**没有机器归属**(那时候根本没记是谁写的),所以规则是
    // 「谁先读谁继承」—— 读完就搬走,第二台机器就看不到了。
    // 这才是「各机独立」该有的样子;复制的话两台机器会共享同一段对话。
    if (fs.existsSync(legacyFile)) {
      const text = fs.readFileSync(legacyFile, "utf8");
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, "utf8");
        fs.unlinkSync(legacyFile);
      } catch (_) {
        /* 搬不动就还是读老的 —— 宁可继续用旧槽位,也不能把历史弄丢 */
      }
      return cleanContextForRead(text, slot);
    }
    return "";
  } catch (_) {
    return "";
  }
}

function writeAgentContext(ffi, slot, text, machineId) {
  const { file } = agentContextPath(ffi, slot, machineId);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const s = toolCallLeak.sanitizeAgentContext(text);
    fs.writeFileSync(file, s.cleaned ? s.text : String(text || ""), "utf8");
    return true;
  } catch (_) {
    /* a context that cannot be persisted must not fail the turn */
    return false;
  }
}

/**
 * Tool name aliases — the Host-side copy of `core/tool_names.mbt`.
 *
 * The kernel canonicalizes tool names ONCE at the model boundary, so by the
 * time a name reaches this file it is normally already canonical. This table
 * is the fallback for names that arrive from somewhere else (an older host,
 * a hand-written request), and it MUST stay identical to the kernel's table:
 *
 *   - `createRoom` used to be missing here but present in the kernel copy
 *     (the reverse was also true for other aliases), so the two drifted;
 *   - `scripts/prove_tool_names.mjs` compares the two tables row by row and
 *     fails CI when they differ.
 *
 * Rows are `canonical|alias|alias`. A canonical id never appears in its own
 * alias list.
 */
const TOOL_NAME_ALIAS_ROWS = [
  "Read|fs_read|read",
  "Shell|shell",
  "TodoWrite|todo_write",
  "describe_schedule|describeSchedule|DescribeSchedule",
  "create_teammate|createTeammate|CreateTeammate",
  "create_routine|createRoutine|CreateRoutine",
  "web_search|webSearch|WebSearch|search_web",
  "web_fetch|webFetch|WebFetch|open_url|openUrl",
  "send_mail|sendMail|SendMail|mail_send",
  "create_room|createRoom|CreateRoom|create_group|createGroup",
  "fs_list|list_workspace_files|listWorkspaceFiles",
  "Search|search|grep|find_in_files",
  "fs_write|write_workspace_file|writeWorkspaceFile",
  "apply_patch|patch_workspace|patchWorkspace",
  "git_init|init_workspace_repo|initWorkspaceRepo",
  "git_status|workspace_git_status|workspaceGitStatus",
  "git_diff|workspace_git_diff|workspaceGitDiff",
  "run_test|workspace_run_test|workspaceRunTest",
  "code_task|coding_task|codingTask",
  "remember|remember_fact|rememberFact",
  "wechat_mp|wechatMp|WechatMp",
  "goal|Goal",
];

function canonProductTool(name) {
  const n = String(name || "");
  for (let i = 0; i < TOOL_NAME_ALIAS_ROWS.length; i++) {
    const parts = TOOL_NAME_ALIAS_ROWS[i].split("|");
    if (parts[0] === n) return n;
    if (parts.indexOf(n) > 0) return parts[0];
  }
  return n;
}

function codeWorkspace(state, opts) {
  return codeTools.resolveWorkspace(state.ffi, state, opts || {});
}

function codeResult(obj) {
  return { output: JSON.stringify(obj) };
}

/**
 * Code tools: the model's hands are scoped to its AgentWorkspace, never the
 * repo root and never an absolute path from the model.
 */
/**
 * Memory tool: the Bot writes one layered memory with provenance.
 * The model chooses the layer, not the storage schema.
 */
async function execMemoryTool(name, args, state) {
  if (canonProductTool(name) !== "remember") return null;
  const dataRoot = String(state.dataRoot || (state.ffi && state.ffi.DATA_ROOT) || "");
  const botId = String(state.botId || (state.ffi && state.ffi.BOT_ID) || "");
  if (!dataRoot || !botId) return codeResult({ ok: false, error: "memory_context_missing" });
  const layer = String((args && args.layer) || "semantic");
  const r = agentMemory.addMemory(dataRoot, botId, {
    layer,
    text: String((args && (args.text || args.fact)) || ""),
    source: "tool",
    confidence: Number(args && args.confidence == null ? 0.8 : args.confidence),
    room_id: String(state.roomId || ""),
    task_sig: String(state.taskSig || ""),
  });
  return codeResult(r);
}

async function execCodeTool(name, args, state) {
  const tool = canonProductTool(name);
  if (tool === "fs_list") {
    const ws = codeWorkspace(state);
    if (!ws.ok) return codeResult(ws);
    const listed = codeTools.listFiles(ws, { max: Math.min(400, Number(args.max || 200) || 200) });
    return codeResult(Object.assign({ workspace_id: ws.workspaceId }, listed));
  }
  if (tool === "Read" && args && args._workspace === true) {
    const ws = codeWorkspace(state, { create: false });
    if (!ws.ok) return { output: "read: " + ws.error };
    const r = codeTools.readFile(ws, String(args.path || ""));
    if (r.ok && !r.windowed) return { output: r.text };
    /* 失败与窗口读都回结构化 JSON：`file_too_large` 里带 hint（怎么按行读），
       窗口读里带 from/to/total_lines（怎么往后翻）。只回一句「过大」，模型就没路了。 */
    return { output: JSON.stringify(r) };
  }
  if (tool === "Search") {
    const ws = codeWorkspace(state, { create: false });
    if (!ws.ok) return codeResult(ws);
    const r = codeTools.searchFiles(ws, {
      pattern: String((args && (args.pattern || args.query)) || ""),
      path: String((args && args.path) || "."),
      max_results: Number((args && (args.max_results || args.maxResults)) || 0) || 0,
      case_sensitive: args && args.case_sensitive === true,
    });
    return codeResult(Object.assign({ workspace_id: ws.workspaceId }, r));
  }
  if (tool === "fs_write") {
    const ws = codeWorkspace(state);
    if (!ws.ok) return codeResult(ws);
    const r = codeTools.writeFile(ws, String(args.path || ""), String(args.text == null ? "" : args.text));
    return codeResult(Object.assign({ workspace_id: ws.workspaceId }, r));
  }
  if (tool === "apply_patch") {
    const ws = codeWorkspace(state);
    if (!ws.ok) return codeResult(ws);
    const r = await codeTools.applyPatch(ws, String(args.patch || args.diff || ""));
    return codeResult(Object.assign({ workspace_id: ws.workspaceId }, r));
  }
  if (tool === "git_init") {
    const ws = codeWorkspace(state);
    if (!ws.ok) return codeResult(ws);
    return codeResult(await codeTools.gitInit(ws));
  }
  if (tool === "git_status") {
    const ws = codeWorkspace(state, { create: false });
    if (!ws.ok) return codeResult(ws);
    return codeResult(await codeTools.gitStatus(ws));
  }
  if (tool === "git_diff") {
    const ws = codeWorkspace(state, { create: false });
    if (!ws.ok) return codeResult(ws);
    return codeResult(await codeTools.gitDiff(ws, { staged: args.staged === true }));
  }
  if (tool === "run_test") {
    const ws = codeWorkspace(state);
    if (!ws.ok) return codeResult(ws);
    return codeResult(await codeTools.runTest(ws, String(args.command || ""), {
      timeout_ms: Number(args.timeout_ms || args.timeoutMs || 0) || 0,
    }));
  }
  if (tool === "code_task") {
    const dataRoot = String(state.dataRoot || (state.ffi && state.ffi.DATA_ROOT) || process.env.BITBOT_DATA_ROOT || ".");
    const action = String(args.action || "status").trim();
    let taskId = String(args.task_id || args.taskId || "").trim();
    if (action === "start") {
      const started = codeTask.startTask(dataRoot, {
        task_id: taskId || undefined,
        goal: args.goal,
        bot_id: state.botId,
        workspace_id: state.workspaceId,
        room_id: state.roomId,
        task_sig: state.taskSig,
        actor: "bot",
      });
      return codeResult(started);
    }
    if (!taskId) return codeResult({ ok: false, error: "code_task needs task_id for " + action });
    if (action === "advance") {
      return codeResult(codeTask.advanceTask(dataRoot, taskId, {
        to: args.to,
        note: args.note,
        evidence: args.evidence,
        test_result: args.test_result || args.testResult,
        actor: "bot",
      }));
    }
    if (action === "status") return codeResult(codeTask.statusTask(dataRoot, taskId));
    return codeResult({ ok: false, error: "unknown_code_task_action", action });
  }
  return null;
}

/* 公众号工具结果的「瘦身」规则：白名单已废。
   以前的写法是手写一份字段白名单（id/stage/chars/...）。工具一加新 action
   （history/insight/plan），返回的字段不在白名单里就被静默丢掉 —— 模型只看到
   {ok, action, code, hint, dry_run} 这个空壳，明明 Host 侧已经算出了读数、
   缺口题和结论。这不只是漏字段，是「加了能力，模型永远看不见」的隐性技术债。
   现在改成按预算放行：除了密钥类字段，其余都交给模型，只对超长字符串、
   超长数组和总字节数做裁剪，并且裁剪是显式的（带 _truncated 标记）。 */
const WECHAT_SECRET_KEY = /secret|token|password|passwd|cookie|authorization|api_?key|appsecret/i;

function slimWechatPayload(src, opts = {}) {
  const maxStr = Number(opts.maxStr) || 1200;
  const maxArr = Number(opts.maxArr) || 20;
  const maxBytes = Number(opts.maxBytes) || 12000;
  const notes = [];
  const walk = (value, depth) => {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") {
      if (value.length <= maxStr) return value;
      notes.push(`string>${maxStr}`);
      return value.slice(0, maxStr) + `…(共 ${value.length} 字)`;
    }
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (depth >= 6) return "[deep]";
    if (Array.isArray(value)) {
      const kept = value.slice(0, maxArr).map((v) => walk(v, depth + 1));
      if (value.length > maxArr) {
        notes.push(`array>${maxArr}`);
        return kept.concat([`…(共 ${value.length} 条)`]);
      }
      return kept;
    }
    if (typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (WECHAT_SECRET_KEY.test(k)) continue;
        out[k] = walk(v, depth + 1);
      }
      return out;
    }
    return String(value);
  };
  let slimmed = walk(src && typeof src === "object" ? src : {}, 0);
  let text = JSON.stringify(slimmed);
  if (new TextEncoder().encode(text).length > maxBytes) {
    /* 还太大：先丢最长的数组（articles/topics 这类），只留条数。 */
    const shrunk = {};
    for (const [k, v] of Object.entries(slimmed)) {
      if (Array.isArray(v) && v.length > 3) {
        shrunk[k] = [`…(${v.length} 条，已按体积省略)`];
        notes.push(`dropped:${k}`);
      } else {
        shrunk[k] = v;
      }
    }
    slimmed = shrunk;
    text = JSON.stringify(slimmed);
  }
  if (notes.length) slimmed._truncated = Array.from(new Set(notes));
  return slimmed;
}

/**
 * C-2 B-class product tools. The Host runs these SYNCHRONOUSLY, so the model
 * observes the REAL result — a search that found nothing, a fetch that was
 * blocked, a mail that had no credential — instead of a promise the Host may
 * later fail to keep.
 *
 * Nothing here invents success. Every failure path reports the real reason.
 */
function wechatReadonlyAction(args) {
  const action = String((args && args.action) || "").trim().toLowerCase();
  return ["status", "topic_list", "list", "history", "insight", "plan", "review", "report"].includes(action);
}

async function execHostProductTool(name, args, argsJson, state) {
  const tool = canonProductTool(name);
  if (tool === "wechat_mp") {
    /* 第 143 轮（I-03）：桌面端先过同一张审批条（只读动作由 Host 静默放行；
       会改东西的动作弹一次白话确认）。没弹审批就卡住时，超时原因也不会再误报「等确认」。 */
    let approvedByHost = false;
    if (typeof state.requestApproval === "function") {
      try {
        const verdict = await state.requestApproval({
          name: "wechat_mp",
          arguments: String(argsJson || "{}"),
          turnId: state.turnId,
        });
        if (!verdict || verdict.verdict !== "allow") {
          const cancelled = verdict && verdict.verdict === "cancel";
          return {
            output: JSON.stringify({
              ok: false,
              action: String((args && args.action) || ""),
              error: cancelled ? "approval_cancelled" : "user_denied",
              hint: cancelled
                ? "用户取消了这次公众号操作；如实告诉用户你停在这里，别换个方式重试。"
                : "用户没有允许这次公众号操作；如实告诉用户你停在这里，别换个方式重试。",
            }),
          };
        }
        approvedByHost = true;
      } catch (err) {
        return {
          output: JSON.stringify({
            ok: false,
            error: "approval_failed",
            hint: String((err && err.message) || err).slice(0, 160),
          }),
        };
      }
    }
    let rows = [];
    const timeoutMs = Math.max(1000, Number(process.env.BITBOT_WECHAT_TOOL_TIMEOUT_MS || 60000) || 60000);
    let timer = null;
    try {
      const run = state.ffi.executeHostEffects(
        [{ kind: "mcp_call", command: "wechat_mp|" + String(argsJson || "{}"), needs_host_ffi: true }],
        {
          turnId: state.turnId,
          sessionId: state.sessionId,
          botId: state.botId,
          onProgress: state.onProgress,
          read_only: wechatReadonlyAction(args),
          approved: approvedByHost,
        },
      );
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve([{
          ok: false,
          kind: "mcp_call",
          error: "tool_timeout",
          stdout: JSON.stringify({
            ok: false,
            wechat: {
              ok: false,
              action: String((args && args.action) || ""),
              code: "tool_timeout",
              hint: "这个公众号动作超过 " + Math.round(timeoutMs / 1000) + " 秒没返回，先停下来了；可以稍后再试一次。",
            },
          }),
        }]), timeoutMs);
        if (timer && typeof timer.unref === "function") timer.unref();
      });
      rows = await Promise.race([run, timeout]);
    } catch (err) {
      return { output: JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }) };
    } finally {
      if (timer) clearTimeout(timer);
    }
    const row = Array.isArray(rows) ? rows[0] : null;
    let detail = {};
    try {
      detail = JSON.parse(String((row && row.stdout) || "{}")) || {};
    } catch (_) {
      detail = {};
    }
    /* 只把模型需要的那部分交回去：不铺全部字段，也不带任何密钥。 */
    const wx = detail.wechat || {};
    const slim = {
      ok: row ? row.ok !== false && wx.ok !== false : false,
      action: wx.action || "",
      code: wx.code || "",
      hint: wx.hint || "",
      dry_run: wx.dry_run === true,
    };
    /* 按预算放行，不再手写白名单：新 action 的字段要能自动到模型眼前。
       path/article_id/width/height/card_kind 这些贴图坐标也在其中，
       少了 path，模型只能报「bytes=150902，没给路径」—— 图明明已经落盘了。 */
    const passthrough = slimWechatPayload(wx);
    for (const [k, v] of Object.entries(passthrough)) {
      if (k === "ok" || k === "action" || k === "code" || k === "hint" || k === "dry_run") continue;
      slim[k] = v;
    }
    /* insight/plan 的人话结论必须原样到模型手里，它才可能照着讲给用户。 */
    if (typeof slim.text === "string" && slim.text.length > 4000) {
      slim.text = slim.text.slice(0, 4000) + "…(已截断)";
    }
    if (!row) return { output: JSON.stringify({ ok: false, error: "no_result_recorded" }) };
    /* 出了真文件的工具（现在只有贴图）要把这一条「交付」交回去：
       产品工具是同步执行的，它的结果不进 host_results，界面就看不到图 ——
       用户只会看到 Bot 报了一串本地路径。 */
    if (wx.ok && wx.path) {
      if (!Array.isArray(state.deliveries)) state.deliveries = [];
      state.deliveries.push({
        kind: "mcp_call",
        ok: true,
        /* 界面别再把这条原始 JSON 当「已执行」打一行：图本身已经贴在下面了。 */
        quiet: true,
        command: "wechat_mp|" + String(argsJson || "{}").slice(0, 400),
        stdout: JSON.stringify({ ok: true, wechat: wx }),
        /* 也在顶层带一份：群回合（room_runtime）读的是 h.wechat，
           只认 stdout 里那一份的话，图在群里就还是看不见。 */
        wechat: wx,
        stderr: "",
      });
    }
    return { output: JSON.stringify(slim) };
  }

  if (tool === "goal") {
    let rows = [];
    try {
      rows = await state.ffi.executeHostEffects(
        [{ kind: "mcp_call", command: "goal|" + String(argsJson || "{}"), needs_host_ffi: true }],
        {
          turnId: state.turnId,
          sessionId: state.sessionId,
          botId: state.botId,
          onProgress: state.onProgress,
        },
      );
    } catch (err) {
      return { output: JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }) };
    }
    const row = Array.isArray(rows) ? rows[0] : null;
    let detail = {};
    try {
      detail = JSON.parse(String((row && row.stdout) || "{}")) || {};
    } catch (_) {
      detail = {};
    }
    /* 只回目标账本本身，不带任何内部路径。 */
    return { output: JSON.stringify(detail.goal || { ok: false, error: "no_result_recorded" }) };
  }

  if (tool === "web_search") {
    const query = String(args.query || args.q || "").trim();
    if (!query) {
      return { output: JSON.stringify({ ok: false, error: "empty_query", sources: [] }) };
    }
    const topN = Math.min(5, Math.max(1, Number(args.topN || args.top_n) || 5));
    let res = null;
    try {
      res = await state.ffi.webSearch(query, { topN });
    } catch (err) {
      return {
        output: JSON.stringify({
          ok: false,
          error: String((err && err.message) || err).slice(0, 200),
          sources: [],
        }),
      };
    }
    if (!res || !res.ok) {
      return {
        output: JSON.stringify({
          ok: false,
          provider: (res && res.provider) || "",
          error: (res && res.error) || "search_failed",
          sources: [],
        }),
      };
    }
    const sources = (Array.isArray(res.sources) ? res.sources : []).map((s) => ({
      title: String((s && s.title) || ""),
      url: String((s && s.url) || ""),
      snippet: String((s && s.snippet) || "").slice(0, 400),
    }));
    return {
      output: JSON.stringify({ ok: true, provider: String(res.provider || ""), sources }),
    };
  }
  if (tool === "web_fetch") {
    const url = String(args.url || "").trim();
    if (!url) {
      return { output: JSON.stringify({ ok: false, error: "empty_url" }) };
    }
    let results = [];
    try {
      results = await state.ffi.executeHostEffects(
        [{ kind: "webfetch", command: url, needs_host_ffi: true }],
        { turnId: state.turnId, sessionId: state.sessionId, onProgress: state.onProgress },
      );
    } catch (err) {
      return {
        output: JSON.stringify({
          ok: false,
          url,
          error: String((err && err.message) || err).slice(0, 200),
        }),
      };
    }
    const row = Array.isArray(results) ? results[0] : null;
    if (!row) {
      return { output: JSON.stringify({ ok: false, url, error: "no_result_recorded" }) };
    }
    let detail = {};
    try {
      detail = JSON.parse(String(row.stdout || "{}")) || {};
    } catch (_) {
      detail = {};
    }
    if (!row.ok) {
      return {
        output: JSON.stringify({
          ok: false,
          url,
          error: String(row.error || detail.error || "fetch_failed"),
          http_status: Number(detail.http_status || 0) || 0,
        }),
      };
    }
    return {
      output: JSON.stringify({
        ok: true,
        url,
        http_status: Number(detail.http_status || 0) || 0,
        body_prefix: String(detail.body_prefix || ""),
        body_bytes: Number(detail.body_bytes || 0) || 0,
      }),
    };
  }
  if (tool === "create_room") {
    // C-5:建群。成员可以是名字或 id;不认识的人会被如实拒绝 —— 绝不建残群。
    const title = String(args.title || args.name || "").trim();
    const rawMembers = Array.isArray(args.members)
      ? args.members
      : Array.isArray(args.bots)
        ? args.bots
        : String(args.members || args.bots || "").split(",");
    const members = rawMembers.map((m) => String(m == null ? "" : m).trim()).filter(Boolean);
    if (!title) {
      return { output: JSON.stringify({ ok: false, error: "create_room needs a title" }) };
    }
    if (!members.length) {
      return { output: JSON.stringify({ ok: false, error: "create_room needs members" }) };
    }
    let res = null;
    try {
      res = await state.ffi.createRoom(members.join(","), title);
    } catch (err) {
      return {
        output: JSON.stringify({
          ok: false,
          error: String((err && err.message) || err).slice(0, 200),
          members,
        }),
      };
    }
    if (!res || res.ok === false) {
      return {
        output: JSON.stringify({
          ok: false,
          error: (res && res.error) || "room_create_failed",
          names_not_found: (res && res.names_not_found) || [],
          resolved_names: (res && res.resolved_names) || [],
          resolved_count: Number((res && res.resolved_count) || 0),
          members,
        }),
      };
    }
    const room = res.room || {};
    return {
      output: JSON.stringify({
        ok: true,
        room_id: String(room.id || ""),
        title: String(room.title || title),
        members: Array.isArray(room.members) ? room.members : members,
        member_count: Array.isArray(room.members) ? room.members.length : members.length,
        // 短窗内的同成员同群名 → 返回既有群,不新建第二个。
        existing: Boolean(res.existing),
      }),
    };
  }
  if (tool === "send_mail") {
    const to = String(args.to || "").trim();
    const subject = String(args.subject || "").trim();
    const body = String(args.body || args.text || "");
    if (!to || !subject || !body) {
      return {
        output: JSON.stringify({
          ok: false,
          error: "send_mail needs to, subject and body",
        }),
      };
    }
    // The effect command is `provider|to|subject|body`; `|` is the separator,
    // so a subject containing one would silently corrupt the recipient.
    if (subject.includes("|")) {
      return {
        output: JSON.stringify({
          ok: false,
          error: "subject must not contain '|' (it separates the effect fields)",
        }),
      };
    }
    // The approval grant comes from THIS Host's own decideApproval — never
    // from a field in the arguments. ADR 0008: args.approved cannot mint
    // approval, so `approved` is never read here.
    const action = canonicalAction("send_mail", argsJson);
    const granted =
      state.mailAllowed &&
      (state.pendingMailAction === "*" || state.pendingMailAction === action);
    if (!granted) {
      return {
        output: JSON.stringify({
          ok: false,
          error: "send_mail refused: no approval grant",
          needs_approval: true,
          sent: false,
        }),
      };
    }
    let results = [];
    try {
      results = await state.ffi.executeHostEffects(
        [
          {
            kind: "mail_send",
            command: "gmail|" + to + "|" + subject + "|" + body,
            needs_host_ffi: true,
          },
        ],
        {
          approved: true,
          turnId: state.turnId,
          sessionId: state.sessionId,
          onProgress: state.onProgress,
        },
      );
    } catch (err) {
      return {
        output: JSON.stringify({
          ok: false,
          error: String((err && err.message) || err).slice(0, 200),
          sent: false,
        }),
      };
    }
    const row = Array.isArray(results) ? results[0] : null;
    if (!row) {
      return {
        output: JSON.stringify({ ok: false, error: "no_result_recorded", sent: false }),
      };
    }
    let detail = {};
    try {
      detail = JSON.parse(String(row.stdout || "{}")) || {};
    } catch (_) {
      detail = {};
    }
    // `sent` and `pretend_sent` come from the Host's own ledger. A sandbox
    // eml is NOT a send, and the model must be told which one happened.
    const sent = detail.sent === true;
    return {
      output: JSON.stringify({
        ok: row.ok !== false,
        to,
        subject,
        sent,
        pretend_sent: detail.pretend_sent === true,
        live_mail_residual: detail.live_mail_residual === true,
        mode: String(detail.mode || ""),
        eml_path: String(detail.eml_path || ""),
        error: row.ok === false ? String(row.error || detail.reason || "send_failed") : "",
      }),
    };
  }
  return { output: "exec refused: " + name };
}

async function execProductTool(req, state) {
  const name = String((req && req.name) || "");
  const argsJson = String((req && req.arguments) || "");
  let args = {};
  try {
    args = JSON.parse(argsJson || "{}");
  } catch (_) {
    args = {};
  }
  if (name === "Shell" || name === "shell") {
    const action = canonicalAction(name, argsJson);
    const granted =
      state.shellAllowed &&
      (state.pendingShellAction === "*" || state.pendingShellAction === action);
    if (!granted) {
      return { output: "shell refused: no approval grant" };
    }
    state.shellAllowed = false;
    state.pendingShellAction = "";
    return { output: "[product-shell] " + String(args.command || "") };
  }
  const memoryHandled = await execMemoryTool(name, args, state);
  if (memoryHandled) return memoryHandled;
  const codeHandled = await execCodeTool(name, args, state);
  if (codeHandled) return codeHandled;
  if (name === "Read" || name === "read" || name === "fs_read") {
    const rel = String(args.path || "");
    const fixture = readFixtures()[rel];
    if (typeof fixture === "string") return { output: fixture };
    // If this Bot already has a station, Read is station-relative: the model
    // must not silently read the repo when the workspace file is absent.
    const ws = codeWorkspace(state, { create: false });
    if (ws.ok) {
      const r = codeTools.readFile(ws, rel);
      return { output: r.ok ? r.text : "read: " + r.error };
    }
    return { output: readBounded(state.ffi, rel) };
  }
  if (
    canonProductTool(name) !== name ||
    name === "web_search" ||
    name === "web_fetch" ||
    name === "send_mail" ||
    name === "create_room" ||
    /* 公众号：凭证与限流都在 Host 侧，必须同步执行拿真结果。 */
    name === "wechat_mp" ||
    /* 目标：账本在 Host 的 data/goals 下，模型只能读/推进，不能新建。 */
    name === "goal"
  ) {
    return await execHostProductTool(name, args, argsJson, state);
  }
  // 已启用插件的 DeepSeek/OpenAI 兼容工具：在 Host 侧同步执行，模型拿到真结果。
  try {
    const pluginHit = await pluginToolRuntime.execute(state.dataRoot, name, args);
    if (pluginHit.handled) return { output: pluginHit.output };
  } catch (_) {
    /* 插件执行失败不扩大成整轮失败：落到下面的 refused，模型能看到拒绝原因 */
  }
  return { output: "exec refused: " + name };
}

async function decideApproval(state, req, opts) {
  const options = opts || {};
  const name = String((req && req.name) || "");
  const argsJson = String((req && req.arguments) || "");
  // A grant the Host itself decided. B-class product tools get their own
  // grant: the Host's own effect gate (executeHostEffects) would otherwise
  // refuse `mail_send` a second time, with no way to say "already approved".
  const grant = () => {
    state.shellAllowed = true;
    state.pendingShellAction = canonicalAction(name, argsJson);
    if (canonProductTool(name) === "send_mail") {
      state.mailAllowed = true;
      state.pendingMailAction = canonicalAction("send_mail", argsJson);
    }
  };
  /* 第 322 轮：Goal 每日推进无人值守，但只自动放行「公众号内容流水线」的
     可逆动作（选题/立稿/落稿/审稿/排版/推草稿箱/回填），群发 live 与
     其它工具（Shell、邮件、文件删除）必须仍由人确认。 */
  if (options.autoApproveContent === true && canonProductTool(name) === "wechat_mp") {
    let action = "";
    try { action = String((JSON.parse(argsJson || "{}") || {}).action || "").trim().toLowerCase(); } catch (_) {}
    const CONTENT_ACTIONS = new Set([
      "status", "topic_list", "list", "history", "insight", "plan", "review", "report",
      "topic_add", "new", "draft", "title", "set_title", "rename", "design", "card",
      "publish", "cover", "track",
    ]);
    if (CONTENT_ACTIONS.has(action)) {
      grant();
      if (options.approvalGate && state.turnId) {
        options.approvalGate.record({
          turnId: state.turnId,
          action: state.pendingShellAction,
          source: "goal_tick_content",
        });
      }
      return { verdict: "allow", auto: "goal_tick_content" };
    }
  }
  if (typeof options.requestApproval === "function") {
    let verdict = "deny";
    try {
      const answered = await options.requestApproval({
        name,
        arguments: argsJson,
        turnId: state.turnId,
      });
      const v = answered && answered.verdict;
      if (v === "allow" || v === "cancel" || v === "deny") verdict = v;
    } catch (_) {
      verdict = "deny";
    }
    if (verdict === "allow") {
      grant();
    }
    return { verdict };
  }
  if (options.cliApproved === true) {
    grant();
    if (options.approvalGate && state.turnId) {
      options.approvalGate.record({
        turnId: state.turnId,
        action: state.pendingShellAction,
        source: "cli",
      });
    }
    return { verdict: "allow" };
  }
  const verdict = approvalMode();
  if (verdict === "allow") {
    state.shellAllowed = true;
    state.pendingShellAction = "*";
    state.mailAllowed = true;
    state.pendingMailAction = "*";
  }
  return { verdict };
}

function createProductSession(ffi, llmOpts) {
  const opts = llmOpts || {};
  const chatOpts = {};
  if (opts.botId) chatOpts.botId = opts.botId;
  if (opts.roomContext) chatOpts.roomContext = opts.roomContext;
  // R4: per-turn budget/accounting needs the turn id at the provider hop.
  if (opts.turnId) chatOpts.turnId = String(opts.turnId);
  // GP-14：回合内第一跳就要看见被引用的原文，所以引用在 kernel 启动前解析，
  // 这里原样带给 executeLlmChat（它负责把 [quoted message <id>] 行放进请求体）。
  if (opts.replyTo) {
    chatOpts.replyTo = String(opts.replyTo);
    chatOpts.replyQuote = String(opts.replyQuote || "");
    chatOpts.replyRole = String(opts.replyRole || "assistant");
  }
  const state = {
    shellAllowed: false,
    pendingShellAction: "",
    // C-2: the Host's own grant for the send_mail product tool. It is set
    // ONLY by decideApproval — a field in the tool arguments cannot set it.
    mailAllowed: false,
    pendingMailAction: "",
    // K-2/C-3: the device this turn came from, and who it belongs to.
    deviceTrust: String((opts && opts.deviceTrust) || "trusted"),
    subject: String((opts && opts.subject) || ""),
    delivered: "",
    // GP-165: first failing llm_chat reason for this turn ("" until one fails).
    llmError: "",
    ffi,
    botId: String((opts && opts.botId) || ""),
    dataRoot: String((opts && opts.dataRoot) || (ffi && ffi.DATA_ROOT) || ""),
    workspaceId: String((opts && opts.workspaceId) || ""),
    taskSig: String((opts && opts.taskSig) || ""),
    roomId: String((opts && opts.roomId) || ""),
    /* 群的仓库绑定（2026-12-05）：这一棒如果有工作树，工位根就绑到那儿，
       文件读写、打补丁、git、跑测试全都作用在仓库工作副本上。空串=私有工位。 */
    repoWorktree: String((opts && opts.repoWorktree) || ""),
    /* 按回合的上下文预算（0 = 用内核默认 24k）。代码活给大预算，见 withBudget。 */
    contextBudget: Number((opts && opts.contextBudget) || 0) || 0,
    turnId: String(opts.turnId || ""),
    // §5.7 进度的两半：调用方给的监听器 + 本回合的 llm 跳计数器。
    // sessionId 只用于给进度行打标 —— 没有它，桌面渲染层会按「当前会话」误显示别人的进度。
    sessionId: String((opts && opts.sessionId) || ""),
    onProgress: typeof opts.onProgress === "function" ? opts.onProgress : null,
    requestApproval: typeof opts.requestApproval === "function" ? opts.requestApproval : null,
    llmHops: 0,
    hopProgress: _createProgressEmitter
      ? _createProgressEmitter({
          onProgress: opts.onProgress,
          // 跳数事先不可知：total 传 0，行里就不带猜测的总数（协议层允许）。
          total: 0,
          turnId: String(opts.turnId || ""),
          sessionId: String((opts && opts.sessionId) || ""),
        })
      : null,
    // B-5: 上下文按机器分槽。机器身份由 Host 提供(见 hosts/shared/machine_identity.js),
    // 内核不需要知道「机器」这件事。
    machineId: String((opts && opts.machineId) || ""),
  };
  return {
    state,
    async dispatch(req) {
      const op = String((req && req.op) || "");
      if (op === "llm_chat") {
        // Production Chat: one kernel llm_chat becomes one executeLlmChat.
        // The URL is catalog / BITBOT_LLM_* (default DeepSeek). This file does
        // not substitute a loopback stub and does not call the model again.
        // §5.7：这一跳本身就是「Bot 在干活」的可见证据 —— 上屏为 model_reply 类。
        state.llmHops += 1;
        const hopIndex = state.llmHops;
        const hopEffect = { kind: "llm_chat", command: "agent-loop" };
        if (state.hopProgress) state.hopProgress.start(hopIndex, hopEffect);
        const kernelTools = Array.isArray(req.tools) ? req.tools : [];
        let pluginTools = [];
        try {
          pluginTools = pluginToolRuntime.schemaTools(state.dataRoot);
        } catch (_) {
          pluginTools = [];
        }
        const seenToolNames = new Set(kernelTools.map((t) => t && t.function && t.function.name).filter(Boolean));
        const mergedTools = kernelTools.concat(pluginTools.filter((t) => {
          const n = t && t.function && t.function.name;
          return n && !seenToolNames.has(n);
        }));
        const llmBase = {
          ...chatOpts,
          messages: Array.isArray(req.messages) ? req.messages : [],
          // KP-10：技能正文由内核随请求交出（argv --seed-skill → 这一跳）。
          // Host 只负责把它和记忆/群上下文一样拼进 system —— 内容不归 renderer。
          skills: Array.isArray(req.skills) ? req.skills : [],
          // 内核 product schema + 已启用插件 tools（执行在 Host，权限/审计由 plugin_tool_runtime 负责）。
          tools: mergedTools.length ? mergedTools : undefined,
        };
        /* 第 264 轮：本地小模型（本机 Ollama 的 gemma2:2b 只有 completion 能力）
           带 tools 的请求会被供应商 400（"… does not support tools"），而内核每一跳
           都带工具清单 ⇒ 这类模型在对话里根本用不了。不假装它支持工具，只降级：
             · 缓存里已记着这个 provider::model 不支持工具 → 直接不带 tools；
             · 第一次撞上「不支持工具」原文 → 记缓存 + 同一跳去掉 tools 重试一次；
             · 其它失败（401/429/500/超时…）原样上报：不重试、不吞错。 */
        const runLlmHop = (withTools) =>
          ffi.executeLlmChat("agent-loop", {
            ...llmBase,
            agentLoopTools: Boolean(withTools),
            ...(withTools ? {} : { tools: undefined }),
          });
        const activeCfg = typeof ffi.resolveLlmConfig === "function" ? ffi.resolveLlmConfig() : null;
        const activeProv = String((activeCfg && activeCfg.provider_id) || "");
        const activeModel = String((activeCfg && activeCfg.model) || "");
        let toolsOff = Boolean(
          activeProv && activeModel && !llmLocalTools.toolsAllowedFor(state.dataRoot, activeProv, activeModel),
        );
        let res = await runLlmHop(!toolsOff);
        if (res && !res.ok && !toolsOff) {
          const why = String(res.error || res.stderr || "");
          if (llmLocalTools.isToolUnsupportedError(why)) {
            const prov = String(res.provider_id || activeProv || "");
            const model = String(res.model || activeModel || "");
            llmLocalTools.rememberNoTools(state.dataRoot, prov, model, why);
            state.toolDegraded = { provider_id: prov, model: model };
            toolsOff = true;
            res = await runLlmHop(false);
          }
        }
        const calls = Array.isArray(res.tool_calls) ? res.tool_calls.slice() : [];
        let visibleContent = String(res.stdout || "");
        /* 文本形态工具调用兜底（第 322 轮）：只在本轮没拿到原生 tool_calls、
           且整段正文就是「已知工具名 + JSON」时接管；白名单来自本轮真正
           下发的 tools，避免模型幻觉出目录外的工具名。 */
        if (res.ok && !calls.length && visibleContent) {
          const names = (mergedTools.length ? mergedTools : [])
            .map((t) => t && ((t.function && t.function.name) || t.name))
            .filter(Boolean);
          const salvaged = names.length ? toolCallLeak.extractTextToolCall(visibleContent, names) : null;
          if (salvaged) {
            calls.push({
              id: "textcall_" + Date.now().toString(36),
              type: "function",
              function: { name: salvaged.name, arguments: salvaged.arguments },
            });
            visibleContent = salvaged.text;
          }
        }
        if (!res.ok) {
          // GP-165：上游模型失败不是「模型说的话」。以前把 error 原文塞进
          // content，内核就会把它当成 assistant 正文 deliver 出去，群协作也
          // 会把这一票算成「成功回复」。这里只留原因、正文留空，交给 Host
          // 出口按 ok:false 报出去。
          state.llmError = String(res.error || res.stderr || "llm_chat_failed");
          // KP-03：把 Host 产出的机器码一并捕获，出口（run_moon_turn）据此带上
          // error_code，手机/桌面拿到的是同一个 canonical code 而不是自由文本。
          state.llmErrorCode = res.error_code ? String(res.error_code) : "";
          // 失败也如实发一条 done（ok:false + error），进度行不许静默消失。
          if (state.hopProgress)
            state.hopProgress.done(hopIndex, hopEffect, { ok: false, error: state.llmError });
          return { content: "", calls: [], error: state.llmError, error_code: state.llmErrorCode };
        }
        if (state.hopProgress)
          state.hopProgress.done(hopIndex, hopEffect, { ok: true });
        return {
          content: visibleContent,
          calls: calls.map((c) => {
            const fn = c && c.function && typeof c.function === "object" ? c.function : {};
            const argsRaw = c && (c.arguments != null ? c.arguments : (c.arguments_json != null ? c.arguments_json : fn.arguments));
            return {
              id: String((c && c.id) || ""),
              name: String((c && c.name) || fn.name || ""),
              arguments: String(argsRaw == null ? "" : argsRaw),
            };
          }),
        };
      }
      if (op === "exec_tool") return execProductTool(req, state);
      if (op === "request_approval") return decideApproval(state, req, opts);
      // K-1/K-3: the agent context crosses the process boundary here. The
      // kernel owns the semantics (encode/decode); the Host only stores bytes.
      // K-2/C-3: the Host builds the policy; the kernel enforces it.
      if (op === "load_policy") {
        const policy = buildToolPolicy({
          deviceTrust: state.deviceTrust,
          subject: state.subject,
        });
        return { output: JSON.stringify(policy) };
      }
      if (op === "load_context") {
        return { output: readAgentContext(state.ffi, req && req.slot, state.machineId, { budget: state.contextBudget }) };
      }
      if (op === "save_context") {
        const ok = writeAgentContext(
          state.ffi,
          req && req.slot,
          req && req.text,
          state.machineId,
        );
        return { output: ok ? "ok" : "context_not_persisted" };
      }
      if (op === "deliver") {
        state.delivered = String((req && req.text) || "");
        return { ok: true };
      }
      return {
        error: "unknown op",
        content: "",
        calls: [],
        output: "",
        verdict: "deny",
      };
    },
  };
}

function legacyGuardedRerunEnabled(env) {
  return String((env || process.env).BITBOT_LEGACY_GUARDED_RERUN || "") === "1";
}

/**
 * Project one kernel loop line into an AgentStep.
 * The kernel owns the loop. Callers may display this object; they must not
 * start another model or tool loop from it.
 */
function projectAgentStep(line) {
  const text = String(line || "").trim();
  if (text === "BITBOT_LOOP entry=AgentLoop::run") {
    return {
      kind: "entry",
      entry: "AgentLoop::run",
      agent_entry: "open_turn",
    };
  }
  const prefix = "BITBOT_LOOP op=";
  if (!text.startsWith(prefix)) return null;
  const op = text.slice(prefix.length).trim();
  if (
    op !== "llm_chat" &&
    op !== "exec_tool" &&
    op !== "request_approval" &&
    op !== "deliver"
  ) {
    return null;
  }
  return { kind: "op", op };
}

module.exports = {
  __budgetForTurn: withBudget,
  __slimWechatPayload: slimWechatPayload,
  createProductSession,
  execProductTool,
  decideApproval,
  legacyGuardedRerunEnabled,
  projectAgentStep,
};
