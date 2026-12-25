"use strict";

/**
 * Shared room runtime — the responder / discretion turns of a group chat.
 *
 * Q-6: 「CLI / 移动端发的群消息没人回,而且不报错」。
 * 扇出这一步原先只在 hosts/desktop/main.js 的 Electron IPC handler 里;
 * 别的端(CLI、移动端、cn_inbound 的 /v1/turn、任何走内核 room_turn effect
 * 的调用)根本没有这一步。消息落盘了,没人回,也没报错。
 *
 * 这份实现把「谁该回 → 每个成员真的跑一个内核回合 → 汇总」从桌面搬下来,
 * 桌面和别的端用同一份代码 —— 一条路径,不会一个端回、另一个端不回。
 *
 * 需要注入的只有三样:
 *   runTurn        —— 跑一个 Bot 回合(桌面用 runner.runTurn,CLI 用同一个 runner)
 *   surface        —— 群/成员/转录的读写
 *   secretProtocol —— 脱敏规则(可空;空则只做调试行过滤)
 */

const path = require("path");
const { buildRoomContext: buildRoomContextData } = require("./room_context");
const {
  buildDiscretionPrompt,
  parseDiscretionReply,
  parseDiscretionDecision,
} = require("./room_discretion");
const { resolveMachineId } = require("./machine_identity");
const agentState = require("./agent_state");
const agentActivity = require("./agent_activity");
const localAgentBot = require("./local_agent_bot");
const { executeLocalAgent } = require("./local_agent/direct_run");
const { buildRunView, buildPermissionView } = require("./local_agent/run_view");
const { fillDiffs } = require("./local_agent/diff");

/* 群转录是全群共享的 rooms.json：一条 bot_reply 带 4000 字 diff 会把整个房间
   撑大（转录留 200 条）。单聊的完整视图已由 run_view 封顶，这里再收一档，
   够看清改了什么，不把文件内容搬进房间。 */
const ROOM_RUN_MAX_STEPS = 12;
const ROOM_RUN_MAX_FILES = 6;
const ROOM_RUN_MAX_DIFF = 2400;

function compactRunView(view) {
  if (!view || typeof view !== "object") return null;
  const steps = (Array.isArray(view.steps) ? view.steps : []).slice(0, ROOM_RUN_MAX_STEPS);
  const files = (Array.isArray(view.files) ? view.files : []).slice(0, ROOM_RUN_MAX_FILES).map((f) => ({
    path: String((f && f.path) || "").slice(0, 200),
    kind: String((f && f.kind) || "edit"),
    diff: String((f && f.diff) || "").slice(0, ROOM_RUN_MAX_DIFF),
  }));
  if (!steps.length && !files.length) return null;
  /* rooms.json 是全群共享的：cwd 也截短，够面板「撤销」定位即可。 */
  return { engine: String(view.engine || ""), cwd: String(view.cwd || "").slice(0, 300), steps, files };
}

/** 调试/协议行不进共享转录。与桌面同一条规则。 */
const ROOM_DEBUG_RE =
  /(收到，正在用 MoonBit 内核处理|\[host\] ADR 0002|booting MoonBit|moon run cmd\/|Host effect planned|已计划 Host 效果|已计划群聊（GP-\d+|非 LocalBrain|BITBOT_LLM_[A-Z0-9_]*|token_refused|needs_host_ffi|__bb)|^已计划[^\n]*(Host |GP-|CM-|BITBOT_)/;

function roomSafeText(raw, secretProtocol) {
  let s = String(raw == null ? "" : raw);
  // token 形状的文本永远不进共享转录。
  if (secretProtocol && Array.isArray(secretProtocol.TOKEN_RULES)) {
    for (const rule of secretProtocol.TOKEN_RULES) {
      if (rule && rule.re) s = s.replace(new RegExp(rule.re.source, "g"), secretProtocol.REDACTED);
    }
  }
  return s
    .split("\n")
    .filter((line) => !ROOM_DEBUG_RE.test(line))
    .join("\n")
    .trim();
}

/**
 * 从编排 prompt 里取出「用户那一句」。
 *
 * 群里的 prompt 是编排器拼的（【群任务】+【你的分工】+【共享任务板】…），但
 * 定时任务要存的是用户原话，不是脚手架。所有 responder / synthesis prompt
 * 都以 `【群任务】<原话>` 开头，所以这一行就是权威来源。
 */
function taskLineOf(prompt) {
  const m = /(?:【群任务】|群任务[：:])\s*([^\n]*)/.exec(String(prompt || ""));
  return m ? String(m[1]).trim() : "";
}

/**
 * @param {object} o
 * @param {Function} o.runTurn        (text, ctx) => Promise<result>
 * @param {object} o.surface
 * @param {object} [o.secretProtocol]
 * @param {Function} [o.onProgress]    (row) => void
 * @param {string}  [o.machineId]
 * @param {string}  [o.machineKind]
 * @param {number}  [o.discretionTimeoutMs]
 */
function createRoomRuntime(o) {
  const opts = o || {};
  const runTurn = opts.runTurn;
  const surface = opts.surface;
  const dataRoot = String(
    opts.dataRoot || (surface && surface.dataRoot) || process.env.BITBOT_DATA_ROOT || "",
  ).trim();
  const secretProtocol = opts.secretProtocol || null;
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  // B-2: 机器身份不再写死(默认仍是 desk-1,单机行为不变)。
  const machineId = resolveMachineId({ kind: opts.machineKind, explicit: opts.machineId });
  const machineKind = String(opts.machineKind || "desktop");
  const discretionTimeoutMs = Number(
    opts.discretionTimeoutMs || process.env.BITBOT_ROOM_DISCRETION_TIMEOUT_MS || 30000,
  );

  const safe = (raw) => roomSafeText(raw, secretProtocol);

  /* AgentState/Action Graph 都是诊断与状态，不是业务数据：
     写不进去不能改变成员回合的结果。 */
  function setResponderState(botId, status, extra) {
    if (!dataRoot) return;
    try {
      agentState.setStatus(dataRoot, botId, {
        status,
        ...(extra || {}),
      });
    } catch (_) { /* 状态写失败不影响回合 */ }
  }

  function recordResponderAction(input) {
    if (!dataRoot) return;
    try {
      agentActivity.appendAction(dataRoot, input);
    } catch (_) { /* 账本写失败不影响回合 */ }
  }

  function bots() {
    try {
      return (surface && surface.loadBots && surface.loadBots().bots) || [];
    } catch (_) {
      return [];
    }
  }

  function findBot(id) {
    const want = String(id || "").trim();
    if (!want) return null;
    return bots().find((b) => b && (b.id === want || b.name === want)) || null;
  }

  /** 群今天的新料（按房间的信源现取）。
   *  缘起（2026-12-05 实测）：ctx.materials 只在接力/扇出两处赋值，单答、交接、
   *  汇总这些路径一律没有料 ⇒ 同一句「用今天材料」有时有料有时没料。
   *  这里按房间自己的 feeds 现取一次；没绑信源 / 今天没新料 ⇒ 空串（老行为）。 */
  function feedMaterialsForRoom(room) {
    try {
      if (!room || !Array.isArray(room.feeds) || !room.feeds.length) return "";
      const feedIngest = require("./feed_ingest");
      const dataRoot = process.env.BITBOT_DATA_ROOT || path.resolve(__dirname, "..", "..", "data");
      const got = feedIngest.todayMaterialsFor({ dataRoot, room });
      return (got && got.text) || "";
    } catch (_) {
      return "";
    }
  }

  /** 群上下文:群名 + 成员 + 本轮被 @ 的人 + 最近 N 条转录。DM 路径不调它。 */
  function buildRoomContext(roomId, botId, ctx, task) {
    const rid = String(roomId || "").trim();
    if (!rid || !surface) return null;
    let room = null;
    try {
      const st = surface.roomsStoreStatus();
      if (!st || !st.ok) return null;
      room = ((st.rooms && st.rooms.rooms) || []).find((r) => r && r.id === rid) || null;
    } catch (_) {
      return null;
    }
    if (!room) return null;
    return buildRoomContextData({
      room,
      bots: bots(),
      botId,
      mentionedNames: (ctx && ctx.mentioned_names) || [],
      selfName: (ctx && ctx.name) || "",
      currentTask: task,
      /* Host 取回的材料（批次 10 续）：走 roomContext/system 通道。
         ctx 没带（单答/交接/汇总这些路径历史上都不带）⇒ 按 room id 从群里
         的信源现取一次今天的料。同一句话不能因为走了哪条路径而有时有料有时没料。 */
      materials: (ctx && ctx.materials) || feedMaterialsForRoom(room),
      /* 上一棒成果正文（批次 11 续）：独立预算的 system 通道。 */
      prevDeliverable: (ctx && ctx.prevDeliverable) || "",
      maxPrevDeliverable: Number(process.env.BITBOT_ROOM_PREV_MAX || 12000),
      sanitize: safe,
      maxField: 80,
      maxTotal: Number(process.env.BITBOT_ROOM_CONTEXT_MAX || 4000),
      maxRecent: Number(process.env.BITBOT_ROOM_RECENT_MAX || 6),
      maxLine: Number(process.env.BITBOT_ROOM_RECENT_LINE_MAX || 320),
    });
  }

  /** 外援 Bot：把群上下文 + 任务交给本机 CLI Agent，再把结果接回群回合契约。 */
  async function runLocalAgentResponder(bot, task, ctx, info) {
    const spec = localAgentBot.botSpec(bot);
    const rc = buildRoomContext(info.room, info.id, ctx, task);
    const parts = [];
    if (rc) {
      if (rc.self_prompt) parts.push("【你的岗位与边界】\n" + rc.self_prompt);
      if (rc.title) parts.push("【群聊】" + rc.title);
      if (Array.isArray(rc.members) && rc.members.length) {
        parts.push("【群成员】\n" + rc.members.map((m) => "- " + m.name + (m.job ? "（" + m.job + "）" : "")).join("\n"));
      }
      if (Array.isArray(rc.mentioned) && rc.mentioned.length) parts.push("【本轮点名】" + rc.mentioned.join("、"));
      if (rc.materials) parts.push("【今天的新料】\n" + rc.materials);
      if (rc.prev_deliverable) parts.push("【上一棒成果】\n" + rc.prev_deliverable);
      if (Array.isArray(rc.recent) && rc.recent.length) {
        parts.push("【最近群聊】\n" + rc.recent.map((r) => "[" + (r.speaker || r.kind || "群聊") + "] " + r.text).join("\n"));
      }
    }
    parts.push("【群聊回复要求】\n直接完成任务，不要反问确认；最后用简洁中文说明结果、改动了哪些文件，以及需要其他成员跟进的事。");
    parts.push("【当前任务】\n" + String(task || ""));
    const cwd = String((ctx && ctx.repoWorktree) || spec.cwd || process.env.BITBOT_PROJECT_ROOT || process.cwd()).trim();
    const out = await executeLocalAgent({
      record: bot,
      spec,
      prompt: parts.join("\n\n"),
      cwd,
      timeoutMs: (ctx && ctx.timeoutMs) || process.env.BITBOT_LOCAL_AGENT_TIMEOUT_MS || 300000,
      dataRoot: dataRoot || process.env.BITBOT_DATA_ROOT,
      env: process.env,
      cancelPromise: ctx && ctx.cancelPromise,
      extraCtx: {
        roomId: info.room, botId: info.id,
        /* 第 341 轮：群里也能接审批通道；没给就退回「没有通道 ⇒ 当场拒绝」。 */
        ...(ctx && typeof ctx.askPermission === "function" ? { askPermission: ctx.askPermission } : {}),
      },
    });
    if (!out.ok) {
      /* 第 338 轮：群里这一棒被停下 / 失败时，也要把已经做过的事带回群里 ——
         单聊第 337 轮已经这么做，群里不能只回一句「没跑成」。体积按房间档再收一次。 */
      let partialRun = null;
      try {
        partialRun = compactRunView(
          buildRunView({
            engine: spec.engine,
            cwd: out.cwd || cwd,
            worklog: out.worklog || [],
            changedFiles: await fillDiffs(out.cwd || cwd, out.changedFiles || []),
          }),
        );
      } catch (_) {
        partialRun = null;
      }
      let partialPerm = null;
      try {
        partialPerm = buildPermissionView(spec.engine, out.permissionRequests || [], spec.permission);
      } catch (_) {
        partialPerm = null;
      }
      return {
        ok: false,
        error: safe(out.error || "local_agent_failed"),
        error_hint: safe(out.error_hint || ""),
        text: safe(out.text || ""),
        artifacts: [],
        cancelled: Boolean(out.cancelled || /cancel/i.test(String(out.error || ""))),
        local_agent_run: partialRun,
        local_agent_permission: partialPerm,
      };
    }
    const artifacts = (out.artifacts || []).map((a) => ({
      name: a.name,
      path: a.path,
      kind: "file_change",
    }));
    /* 群回复也带「工作过程」：单聊能展开的工具步骤与真实 diff，群里同样看得到 ——
       不然同一个外援在群里只回一段正文，成员没法判断它到底动过哪些文件。
       diff 用只读 git diff 现取（引擎不提供），房间侧再收一档体积。 */
    let localAgentRun = null;
    try {
      localAgentRun = compactRunView(
        buildRunView({
          engine: spec.engine,
          cwd: out.cwd || cwd,
          worklog: out.worklog || [],
          changedFiles: await fillDiffs(out.cwd || cwd, out.changedFiles || []),
        }),
      );
    } catch (_) {
      localAgentRun = null; // 视图失败不影响这一棒回话
    }
    /* 被权限挡住的操作（第 334 轮）：群里也得看得见 —— 成员只回一句「没干成」，
       别人没法判断该不该给它提档。群里没有「就地重跑这一轮」，所以只带证据，不带动作。 */
    let localAgentPermission = null;
    try {
      localAgentPermission = buildPermissionView(spec.engine, out.permissionRequests || [], spec.permission);
    } catch (_) {
      localAgentPermission = null;
    }
    return {
      ok: true,
      text: safe(out.text || ""),
      artifacts,
      progress: 0,
      local_agent_run: localAgentRun,
      local_agent_permission: localAgentPermission,
    };
  }

  /** 成员回合:一个 Bot 真的跑一轮,回话就是它的答案。 */
  async function runResponderTurn(botId, task, ctx) {
    const id = String(botId || "").trim();
    if (!id) return { ok: false, error: "responder_missing", text: "", artifacts: [] };
    const bot = findBot(id);
    if (!bot) return { ok: false, error: "bot_not_found", text: "", artifacts: [] };
    const room = String((ctx && ctx.room) || "room");
    const rows = [];
    const startedAt = Date.now();
    const startedIso = new Date().toISOString();
    const taskSig = String((ctx && ctx.task_sig) || "");
    const traceId = String((ctx && ctx.trace_id) || (taskSig ? taskSig + ":" + id : ""));
    setResponderState(id, "working", {
      current: { room_id: room, task_sig: taskSig, since: startedIso },
      last_active_at: startedIso,
      last_error: "",
      ...(bot ? { profile: { name: bot.name || "", role: bot.group || "", job: bot.job || "" } } : {}),
    });
    recordResponderAction({
      kind: "bot.responder.start",
      principal: { type: "bot", id, name: bot.name || "" },
      room_id: room,
      task_sig: taskSig,
      bot_id: id,
      tool: "agent_turn",
      scope: "room",
      approval: "none",
      ok: true,
      trace_id: traceId,
      detail: { task: String(task || "").slice(0, 300) },
    });
    const finish = (out) => {
      const result = out || {};
      const ok = Boolean(result.ok);
      setResponderState(id, ok ? "idle" : "error", {
        current: null,
        last_active_at: new Date().toISOString(),
        last_error: ok ? "" : String(result.error || "turn_failed"),
      });
      recordResponderAction({
        kind: "bot.responder.end",
        principal: { type: "bot", id, name: bot.name || "" },
        room_id: room,
        task_sig: taskSig,
        bot_id: id,
        tool: "agent_turn",
        scope: "room",
        approval: "none",
        ok,
        duration_ms: Date.now() - startedAt,
        trace_id: traceId,
        error: ok ? "" : String(result.error || "turn_failed"),
        detail: {
          text: String(result.text || "").slice(0, 500),
          artifacts: Array.isArray(result.artifacts) ? result.artifacts.length : 0,
        },
      });
      return result;
    };
    try {
      if (localAgentBot.isLocalAgentBot(bot)) {
        return finish(await runLocalAgentResponder(bot, task, ctx, { id, room }));
      }
      const result = await runTurn(String(task || ""), {
        sessionId: "room-" + room + "-" + id,
        machineId,
        machineKind,
        channel: "",
        // 编排不改变审批语义:群回合同样必须过原审批门。
        approved: false,
        botId: id,
        // 群里说出来的排程要归这个群管。
        roomId: room,
        // 代码工位按群回合隔离：同一 task_sig 的成员共享一个工位，
        // 重跑落在同一目录；不同群/不同消息不会互相覆盖。
        taskSig,
        /* 显式 workspaceId 优先：artifact review 要把 reviewer 放到自己的
           只读快照工位，不能再落回作者的群任务工位。 */
        workspaceId: String((ctx && ctx.workspaceId) || "")
          || (taskSig ? "task-" + taskSig.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) : ""),
        /* 群的仓库绑定（2026-12-05）：本棒的工作树由编排层准备好，这里原样带进回合。 */
        repoWorktree: String((ctx && ctx.repoWorktree) || ""),
        /* 代码活的上下文预算（2026-12-05）：绑了仓库 ⇒ 一场活要翻很多文件，
           24k 不够用，读两次窗口就顶到 `token budget exhausted`。
           预算开关在 Host 层（kernel 认自己 v1 头里的数字），见 withBudget。 */
        contextBudget: (ctx && ctx.repoWorktree)
          ? Number(process.env.BITBOT_REPO_CONTEXT_BUDGET || 96000)
          : Number((ctx && ctx.contextBudget) || 0) || 0,
        /* 排程要存的是「用户那句话」。传下去的是编排后的 prompt（含【共享任务板】
           和别人的发言），模型会把它整块抄进 routine 的 prompt —— 到点触发时等于
           每天重做一次编排。ctx.userText 是用户原话；调用方没给就从 prompt 的
           【群任务】行里取（所有 responder prompt 都有这一行）。 */
        userText: String((ctx && ctx.userText) || taskLineOf(task) || ""),
        roomContext: buildRoomContext(room, id, ctx, task),
        cancelPromise: (ctx && ctx.cancelPromise) || undefined,
        onProgress: (ev) => {
          const row = Object.assign({}, ev, { bot_id: id, room_id: room });
          rows.push(row);
          if (onProgress) {
            try {
              onProgress(row);
            } catch (_) {
              /* 进度广播不能影响回合 */
            }
          }
        },
      });
      const host = result && Array.isArray(result.host_results) ? result.host_results : [];
      const failed = host.filter((h) => h && h.ok === false);
      const assistants = ((result && result.messages) || [])
        .filter((m) => m && m.role === "assistant" && m.text)
        .map((m) => safe(m.text))
        .filter(Boolean);
      /* 产物两类：写了文件的 Host 效应（artifact_path），以及产品工具自己
         出的图（wechat card 把 png 落在 articles/<id>/cards/ 下，路径在
         h.wechat.path）。后者以前群里完全看不见 —— 图在磁盘上，群里只有一句话。 */
      const artifacts = [];
      for (const h of host) {
        if (!h || h.ok === false) continue;
        const direct = h.artifact_path ? String(h.artifact_path) : "";
        if (direct) artifacts.push({ name: path.basename(direct), path: direct });
        const wx = h.wechat;
        if (wx && wx.ok !== false && wx.action === "card" && wx.path) {
          const wp = String(wx.path);
          if (!artifacts.some((a) => a.path === wp)) {
            artifacts.push({ name: path.basename(wp), path: wp, kind: "wx_card" });
          }
        }
      }
      if (result && result.ok === false) {
        return finish({
          ok: false,
          error: safe((result && result.error) || (failed[0] && failed[0].error) || "turn_failed"),
          /* 批次 6：provider 报错了 ⇒ 带上**人话 + 指路**（余额不足去充值…）。
           * 群里那一行给用户看的是这句，不是 llm_http_402 这种机器码。 */
          error_hint: safe(
            (failed[0] && failed[0].error_hint && failed[0].error_hint.message) ||
              (result && result.error_hint && result.error_hint.message) ||
              "",
          ) || undefined,
          text: assistants.join("\n"),
          artifacts,
        });
      }
      if (failed.length) {
        const f = failed.find((h) => h.kind === "llm_chat") || failed[0];
        return finish({
          ok: false,
          error: safe(f.error || "host_effect_failed"),
          error_hint: safe((f && f.error_hint && f.error_hint.message) || "") || undefined,
          text: assistants.join("\n"),
          artifacts,
        });
      }
      if (!assistants.length) return finish({ ok: false, error: "no_reply", text: "", artifacts });
      try {
        if (surface && typeof surface.touchBotActivity === "function") surface.touchBotActivity(id);
        if (typeof opts.onBotActivity === "function") opts.onBotActivity(id);
      } catch (_) {
        /* 活跃度戳是尽力而为 */
      }
      return finish({ ok: true, text: assistants.join("\n"), artifacts, progress: rows.length });
    } catch (err) {
      return finish({ ok: false, error: safe((err && err.message) || String(err)), text: "", artifacts: [] });
    }
  }

  /** 自决回合:「我这轮要不要应答」。 */
  async function runDiscretionTurn(botId, task, ctx) {
    const id = String(botId || "").trim();
    if (!id) return { ok: false, error: "responder_missing", text: "" };
    const bot = findBot(id);
    if (!bot) return { ok: false, error: "bot_not_found", text: "" };
    const roomId = String((ctx && ctx.room) || "room");
    const decisionCtx = Object.assign({}, ctx, { mentioned_names: [] });
    if (localAgentBot.isLocalAgentBot(bot)) {
      const name = String(bot.name || "").trim().toLowerCase();
      const text = String(task || "").toLowerCase();
      const hit = Boolean(name && text.includes(name)) || text.includes("@all") || text.includes("全体");
      return { ok: true, respond: hit, claim: hit ? "外援执行" : "", text: hit ? "提到我" : "没提到我" };
    }
    try {
      const result = await runTurn(buildDiscretionPrompt({ bot, task, work: (ctx && ctx.work) || null }), {
        sessionId: "room-" + roomId + "-" + id + "-discretion",
        machineId,
        machineKind,
        channel: "",
        approved: false,
        botId: id,
        roomId,
        /* 自决回合只该产出 YES/NO。它原来是个完整内核回合，工具全套可用 ——
           实测它替用户建了定时任务（prompt 里明明写着「不要调用工具」）。
           判定环节只放行 llm_chat：不靠提示词自觉，靠执行层不给。 */
        sideEffectPolicy: "text_only",
        roomContext: buildRoomContext(roomId, id, decisionCtx, task),
      });
      if (!result || result.ok === false) {
        return {
          ok: false,
          error: safe((result && result.error) || "discretion_turn_failed"),
          text: "",
        };
      }
      const text = ((result.messages || [])
        .filter((m) => m && m.role === "assistant" && m.text)
        .map((m) => String(m.text))
        .join("\n"));
      // 老解析只回 YES/NO;新解析额外带回**认领**(这个成员负责哪一段)。
      const decision = parseDiscretionDecision(text);
      if (!decision || decision.respond === null) {
        return { ok: false, error: "discretion_unclear", text: safe(text).slice(0, 200) };
      }
      return {
        ok: true,
        respond: decision.respond,
        claim: decision.claim || "",
        text: decision.text || safe(text).slice(0, 200),
      };
    } catch (err) {
      return { ok: false, error: safe((err && err.message) || String(err)), text: "" };
    }
  }

  /**
   * 成员自决:每个候选成员真的跑一轮自决回合。
   * 失败 → 失败开放(respond: true)并记下原因 —— **不许静默跳过成员**。
   */
  async function selectResponders({ room, task, candidates, work }) {
    const list = Array.isArray(candidates) ? candidates : [];
    const withTimeout = (promise, ms) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("discretion_timeout")), ms);
        Promise.resolve(promise).then(
          (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          },
        );
      });
    const decisions = await Promise.all(
      list.map(async (candidate) => {
        const ctx = {
          room,
          bot_id: candidate.id,
          name: candidate.name,
          job: candidate.job,
          description: candidate.description,
          /* 群绑了仓库（2026-12-05）：自决回合要知道「这一单是改代码」，
             否则内容角色会按职责判断答 NO —— 实测两票 NO、整轮 0 人应答。 */
          work: work || null,
          mentioned_names: [],
        };
        try {
          const out = await withTimeout(runDiscretionTurn(candidate.id, task, ctx), discretionTimeoutMs);
          if (out && out.ok && typeof out.respond === "boolean") {
            return {
              bot_id: candidate.id, name: candidate.name,
              respond: out.respond,
              // 认领:这个成员负责哪一段。没有 = 沿用老行为(各做各的)。
              claim: String(out.claim || ""),
            };
          }
          return {
            bot_id: candidate.id,
            name: candidate.name,
            respond: true,
            fail_open: true,
            error: safe((out && out.error) || "discretion_failed"),
          };
        } catch (err) {
          return {
            bot_id: candidate.id,
            name: candidate.name,
            respond: true,
            fail_open: true,
            error: safe((err && err.message) || String(err)),
          };
        }
      }),
    );
    /* 绑了仓库的群，代码活**不许整轮 0 人应答**（2026-12-05 实测：两个内容角色
       各答 NO，用户看到的是「这一轮没人接」，活根本没开始）。自决是建议，不是否决权：
       全员 NO 就按成员顺序挑第一个接，并如实标记 forced（页面能看出是硬派的）。 */
    let responders = decisions.filter((d) => d.respond).map((d) => d.bot_id);
    let forced = false;
    if (!responders.length && work && work.repo && list.length) {
      const first = decisions.find((d) => d.bot_id === list[0].id) || decisions[0];
      if (first) {
        first.respond = true;
        first.responder_forced = true;
        first.claim = first.claim || "代码活：先动手改，再报证据";
        responders = [first.bot_id];
        forced = true;
      }
    }
    return {
      ok: true,
      responders,
      forced,
      decisions,
    };
  }

  return {
    buildRoomContext,
    runResponderTurn,
    runDiscretionTurn,
    selectResponders,
    roomSafeText: safe,
  };
}

module.exports = {
  createRoomRuntime,
  roomSafeText,
  ROOM_DEBUG_RE,
  /* 只给门禁用：房间侧比单聊更小的一档封顶（rooms.json 是全群共享的）。 */
  compactRunView,
  ROOM_RUN_MAX_STEPS,
  ROOM_RUN_MAX_FILES,
  ROOM_RUN_MAX_DIFF,
};
