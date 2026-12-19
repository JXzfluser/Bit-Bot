"use strict";

/**
 * Bit Bot 运行时 HTTP 面 —— 服务端主进程，不依赖 Electron。
 *
 * 为什么要有它：桌面壳（Electron）现在同时是「界面」和「宿主」，所以它只能待在
 * 有 GUI 的机器上，搬服务器就得 xvfb。这一层把「宿主」抽出来：数据层、内核、
 * 定时守护都住在这里，Electron / 浏览器 / 手机都只是客户端。
 *
 * 设计口径：
 *   - 与 Electron **共用同一份** sessions / product_surface，不抄业务逻辑；
 *   - 默认只绑 127.0.0.1，鉴权用共享 token（BITBOT_RUNTIME_TOKEN），常量时间比较；
 *   - 没有 token 就拒绝启动（除非显式 BITBOT_RUNTIME_ALLOW_ANON=1，用于本机调试）；
 *   - 方法表是白名单，未知方法一律 404，不做「反射式」调用；
 *   - 本文件先只开只读方法：写侧要等单写者仲裁落地（阶段 2），
 *     否则两个进程写同一份 data/ 只会把偶发问题换个地方偶发。
 *
 * 启：
 *   BITBOT_RUNTIME_TOKEN=$(openssl rand -hex 32) node hosts/shared/runtime_server.js
 * 验：
 *   curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:18768/healthz
 */

const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { createDeviceStore } = require("./runtime_devices");
const { createGoalStore } = require("./goal_store");
const { spawn, spawnSync } = require("child_process");

const REPO_ROOT = path.resolve(__dirname, "../..");
const DATA_ROOT = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(REPO_ROOT, "data");

const PORT = Number(process.env.BITBOT_RUNTIME_PORT || 18768);
const HOST = String(process.env.BITBOT_RUNTIME_HOST || "127.0.0.1");
const TOKEN = String(process.env.BITBOT_RUNTIME_TOKEN || "").trim();
const ALLOW_ANON = String(process.env.BITBOT_RUNTIME_ALLOW_ANON || "") === "1";
const MAX_BODY = 8 * 1024 * 1024;

/* 公众号内容线的 8 个阶段。顺序就是 wechat_pipeline 的 STAGES：这里只补中文名，
   不另立一套顺序（两套顺序迟早会对不上）。 */
const WECHAT_STAGE_CN = {
  topic: "选题",
  brief: "Brief",
  draft: "初稿",
  review: "审稿",
  design: "排版",
  publish: "发布",
  track: "跟踪",
  retro: "复盘",
};

/* 稿件 id 会拼进文件路径：只允许"没有分隔符、没有 .."的一段名字。
   中文标题是正常的，不能一刀切成 ASCII。 */
function validArticleId(id) {
  const s = String(id || "");
  return Boolean(s) && s.length <= 120 && !s.includes("/") && !s.includes("\\") && !s.includes("..") && !s.includes("\0");
}

function parseJsonLoose(text, fallback) {
  try { return JSON.parse(text); } catch (_) { return fallback; }
}

/* 薄壳页面是单文件（内联脚本与样式，没有构建链），所以 script/style 必须放开
   inline；但外链加载、表单外发、被别的站套 iframe 一律不许 —— 一个 token
   存在页面里的东西，不该能被第三方页面框住或被注入外链脚本。 */
const SHELL_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/* 凭证落哪个文件：桌面源码跑是 hosts/desktop/.env.local；服务端没有 userData，
   用 BITBOT_ENV_LOCAL 可以指走（部署时建议指到 /etc/bitbot/runtime.env 之外的
   私有路径，别放进 repo）。口径与桌面一致：只 upsert 这一批键，绝不整份重载。 */
const ENV_LOCAL_FILE = String(process.env.BITBOT_ENV_LOCAL || "").trim()
  ? path.resolve(String(process.env.BITBOT_ENV_LOCAL).trim())
  : path.join(REPO_ROOT, "hosts/desktop/.env.local");

/* ---- 数据层：与桌面宿主同一份实现 ---------------------------------- */

function loadStores() {
  const { getSessionStore } = require("../desktop/sessions");
  const { createProductSurface } = require("../desktop/product_surface");
  const sessions = getSessionStore(REPO_ROOT, { dataRoot: DATA_ROOT });
  const surface = createProductSurface(REPO_ROOT, { dataRoot: DATA_ROOT, sessions });
  return { sessions, surface };
}

/* ---- 方法表 --------------------------------------------------------- */

/**
 * 每个方法都只是把桌面宿主里同名 IPC 的**同一段逻辑**搬过来：
 * 桌面侧 `ipcMain.handle("bitbot:rooms:list", …)` 调的就是 surface.roomsStoreStatus()，
 * 这里调的是同一个函数。运输层不同，业务实现只有一份。
 */
/* 去标签取正文：与服务端 webfetch、桌面 webfetch 用的是同一条规则（纯函数，
   没有 DOM、没有执行）。 */
function stripHtmlToText(html) {
  if (!html) return "";
  let s = String(html);
  s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<[^>]+>/g, " ");
  s = s.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">").replace(/&quot;/gi, "\"").replace(/&#39;/gi, "'");
  s = s.replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").replace(/ +/g, " ").trim();
  return s;
}

function buildMethods({ sessions, surface, hub, getRunner, getRoomStack, artifactIo, dataRoot }) {
  const ok = (payload) => ({ ok: true, ...payload });
  const { withDataLock } = require("./data_lock");
  const { classifyRoomFailure } = require("./transcript_rules");
const { createDeviceStore } = require("./runtime_devices");
  const {
    ALLOWED_SECRET_KEYS,
    SECRET_STATUS_KEYS,
    maskSecret,
    createEnvLocalStore,
  } = require("./env_local");
  const { parseEnvFile } = require("./host_env");
  const { buildCnChannels } = require("./cn_channels");
  const agentMemory = require("./agent_memory");
  const botAbilities = require("./bot_abilities");
  const { computePrivacyStatus } = require("./privacy_status");
  const pluginManifest = require("./plugin_manifest");
  const assistantPack = require("./assistant_pack");
  const taskDag = require("./task_dag");
  const agentState = require("./agent_state");
  const agentWorkspace = require("./agent_workspace");
  const connections = require("./connections");
  const promptRegistry = require("./prompt_registry");
  const llmBudget = require("./llm_budget");
  const wxMpMod = require("./wechat_mp");
  const { createWechatPipeline } = require("./wechat_pipeline");
  const { createSignalStore, titleFeatures } = require("./wechat_signals");
  const { createZip } = require("./zip_store");
  const agentActivity = require("./agent_activity");
  const { createApprovalGate, actionFromKind } = require("./host_approval_gate");
  /* grants 只活在**本进程**里：它记录"这一轮被批准过什么"。跨进程共享没有意义
     （另一台机器批的，不该放行这台机器上的同一条命令）。 */
  const approvalGate = createApprovalGate();
  const envLocalStore = createEnvLocalStore({
    file: ENV_LOCAL_FILE,
    allowedKeys: ALLOWED_SECRET_KEYS,
    parse: parseEnvFile,
  });
  const ffiOf = () => {
    const r = getRunner();
    return r && r.ffi ? r.ffi : null;
  };
  const resolveLlm = () => {
    const ffi = ffiOf();
    if (!ffi || typeof ffi.resolveLlmConfig !== "function") return null;
    try {
      const cfg = ffi.resolveLlmConfig();
      return {
        provider_id: cfg.provider_id,
        label: cfg.label,
        model: cfg.model,
        base_url: cfg.base_url,
        key_configured: Boolean(cfg.key_configured),
        key_source: cfg.key_source,
      };
    } catch (_) {
      return null;
    }
  };

  /* 所有写方法都必须过这一层：不是"顺手加个锁"，而是**新写方法默认必须走它**。
     绕过它直接写盘的代码，门禁查不出来，但下一次"群怎么少了一个"就会查出来。 */
  const write = (fn) => (...args) => {
    try {
      return withDataLock(dataRoot || DATA_ROOT, () => fn(...args));
    } catch (err) {
      if (err && err.message === "data_lock_timeout") {
        return { ok: false, error: "data_lock_timeout", holder: err.holder || null };
      }
      return { ok: false, error: String((err && err.message) || err) };
    }
  };

  const methods = new Map();

  /* 分页只在**显式传参**时生效：桌面那条 IPC 一直在调 sessions.list/get 且不要分页，
     默认行为必须一字不动（多返回几个字段是无害的，少返回会话不是）。 */
  const pageOf = (all, opts) => {
    const o = opts || {};
    const limit = Number(o.limit) > 0 ? Math.min(Math.floor(Number(o.limit)), 500) : 0;
    const offset = Math.max(0, Math.floor(Number(o.offset) || 0));
    if (!limit) return { rows: all, paged: false };
    const rows = all.slice(offset, offset + limit);
    return { rows, paged: true, limit, offset, has_more: offset + rows.length < all.length, total: all.length };
  };

  methods.set("sessions.list", {
    write: false,
    run: async (opts) => {
      const res = sessions.list();
      const all = res && Array.isArray(res.sessions) ? res.sessions : null;
      if (!all) return res;
      const page = pageOf(all, opts);
      if (!page.paged) return res;
      return Object.assign({}, res, {
        sessions: page.rows,
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        has_more: page.has_more,
      });
    },
  });

  methods.set("sessions.get", {
    write: false,
    run: async (id, opts) => {
      const res = sessions.get(String(id || ""));
      const sess = res && res.session;
      const msgs = sess && Array.isArray(sess.messages) ? sess.messages : null;
      if (!msgs) return res;
      const limit = Number(opts && opts.limit) > 0 ? Math.min(Math.floor(Number(opts.limit)), 2000) : 0;
      if (!limit || msgs.length <= limit) return res;
      /* 只回尾巴：会话是追加写的，最老的几十条对「现在说到哪」没有信息量；
         要更早的，壳把 limit 加大再来一次（offset 从尾部算，语义比绝对下标稳）。 */
      const tail = msgs.slice(-limit);
      return Object.assign({}, res, {
        session: Object.assign({}, sess, { messages: tail }),
        message_total: msgs.length,
        has_more: true,
      });
    },
  });

  methods.set("bots.list", {
    write: false,
    run: async () => {
      try {
        return surface.listBotsView();
      } catch (err) {
        return {
          ok: false,
          error: String((err && err.message) || err),
          bots: [],
          hidden_bots: [],
        };
      }
    },
  });

  /* 群面：交付失败是"这一轮没交出来"的事实，得让三个端用同一把尺子认。
     判定放在服务端（transcript_rules.classifyRoomFailure），响应里给每条系统消息
     带上 `fail:{failed,stage,reason}` —— 壳只负责折叠/标红，不再各自猜正则。 */
  const annotateRoomFailures = (room) => {
    const tr = Array.isArray(room && room.transcript) ? room.transcript : null;
    if (!tr || !tr.length) return room;
    let changed = false;
    const next = tr.map((m) => {
      if (!m || m.kind !== "system") return m;
      try {
        const c = classifyRoomFailure(m.text);
        if (!c.failed) return m;
        changed = true;
        return Object.assign({}, m, { fail: c });
      } catch (_) {
        return m;
      }
    });
    return changed ? Object.assign({}, room, { transcript: next }) : room;
  };

  /* 同一个群只允许一轮在跑 —— 桌面（rooms.orchestrate，同步跑完）和手机
     （rooms.send，异步接单）是两条入口，但必须是**同一把锁**：否则桌面正跑着
     这一群，手机再发一条就会并出两支队伍，各写各的 transcript。
     内部放行用 Symbol 当键：JSON 永远造不出 Symbol，外部调用方拿不到后门。 */
  const roomsInFlight = new Set();
  const ROOM_LOCK_HELD = Symbol("room-lock-held");
  /* 群列表里带 running —— 壳靠它自愈。事件只在「活着」的时候送得到：运行时被
     重启时那一轮就凭空没了，事件永远不来，光等事件的话手机上那条 pending 会一直
     转圈、输入框一直禁用。以服务端这份 running 为准，壳就不必相信「我记得它在跑」。 */
  const markRunning = (room) =>
    room && typeof room === "object" ? Object.assign({}, room, { running: roomsInFlight.has(room.id) }) : room;

  methods.set("rooms.list", {
    write: false,
    run: async () => {
      try {
        // 坏掉的 rooms.json 不能报成「一个群都没有」——读不到就说读不到。
        const st = surface.roomsStoreStatus();
        if (!st || !st.ok) {
          return {
            ok: false,
            error: (st && st.error) || "rooms_store_unreadable",
            rooms: { version: 1, rooms: [] },
          };
        }
        const store = st.rooms || {};
        const list = Array.isArray(store) ? store : Array.isArray(store.rooms) ? store.rooms : [];
        const rooms = list.map((r) => markRunning(annotateRoomFailures(r)));
        return ok({ rooms: Array.isArray(store) ? rooms : Object.assign({}, store, { rooms }) });
      } catch (err) {
        return {
          ok: false,
          error: String((err && err.message) || err),
          rooms: { version: 1, rooms: [] },
        };
      }
    },
  });

  methods.set("tasks.list", {
    write: false,
    run: async () => {
      try {
        return ok({ tasks: surface.listTasks() });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), tasks: [] };
      }
    },
  });

  /* 需求通道（issue）—— 只把 scripts/issue_loop.js 已经做过的事包成方法，
     不在这里重写「怎么读 GitHub」：一份实现，桌面卡片/网页/CLI 看到的是同一份事实。 */
  const REPO_ROOT = path.resolve(__dirname, "..", "..");
  /* 测试缝：门禁要能用一个「故意很慢」的假 CLI 来验证服务端不被阻塞，
     真路径始终是仓库里的 scripts/issue_loop.js。 */
  const ISSUE_LOOP = process.env.BITBOT_ISSUE_LOOP || path.join(REPO_ROOT, "scripts", "issue_loop.js");
  /* 这里是 async spawn，不是 spawnSync —— 服务端是单线程：
     spawnSync 跑多久，整台运行时（别的卡的状态、SSE、healthz、任何 RPC）就停多久。
     建单/关单这些动作本来就要几秒到几十秒，同步等于把界面冻在那儿。 */
  const runIssueCli = (argv, ms) => {
    return new Promise((resolve) => {
      let out = "";
      let err = "";
      let done = false;
      const finish = (code) => {
        if (done) return;
        done = true;
        resolve({ code, out: out.trim(), err: err.trim() });
      };
      const child = spawn(process.execPath, [ISSUE_LOOP].concat(argv), {
        cwd: REPO_ROOT,
        env: cleanEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch (e) { /* 已经退了 */ }
        err = err || ("timeout after " + (ms || 120000) + "ms");
        finish(1);
      }, ms || 120000);
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      child.on("error", (e) => { clearTimeout(timer); err = String((e && e.message) || e); finish(1); });
      child.on("close", (code) => { clearTimeout(timer); finish(code === null ? 1 : code); });
    });
  };

  methods.set("issue.list", {
    write: false,
    run: async () => {
      const r = await runIssueCli(["list", "--json"]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_list_failed", issues: [] };
      try {
        const data = JSON.parse(r.out || "{}");
        return { ok: true, issues: Array.isArray(data.issues) ? data.issues : [] };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), issues: [] };
      }
    },
  });

  methods.set("issue.get", {
    write: false,
    run: async (n) => {
      const num = Number(n);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await runIssueCli(["view", String(num), "--json"]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_view_failed", issue: null };
      try {
        return { ok: true, issue: JSON.parse(r.out || "{}") };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), issue: null };
      }
    },
  });

  methods.set("issue.open", {
    write: true,
    run: write(async (title, body) => {
      const t = String(title || "").trim().slice(0, 120);
      const b = String(body || "").trim().slice(0, 8000);
      if (!t) return { ok: false, error: "title_required" };
      if (b.length < 12) return { ok: false, error: "body_too_thin" };
      const r = await runIssueCli(["open", "--title", t, "--body", b]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_open_failed" };
      const m = /\/issues\/(\d+)\s*$/.exec(r.out) || /\/issues\/(\d+)/.exec(r.out);
      const url = (r.out.split("\n").filter((x) => x.indexOf("/issues/") !== -1).pop() || "").trim();
      return { ok: true, number: m ? Number(m[1]) : 0, url };
    }),
  });

  /* 界面里的闭环动作：开工（认领 + 落施工单）、关单（现跑门禁取证）、巡检一次。
     共同点：都是 spawn `scripts/issue_loop.js` —— 服务端不自己拼 GitHub 调用，
     也不在这里重写「怎么判证据」。关单慢（要现跑全量门禁），超时给足。 */
  /* 子进程环境要干净：runtime 自己带 BITBOT_RUNTIME_PORT / BITBOT_DATA_ROOT，
     原样透传会让 `gate --all` 里那些「起一个自己的 runtime」的门禁撞在同一个
     端口/数据根上，凭空红 3~4 组（60 轮实测：界面点关单 61/64，shell 里 64/64）。
     只剥 BITBOT_ 前缀；MOON_HOME / PATH / HOME 照旧继承。 */
  const cleanEnv = () => {
    const out = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!/^BITBOT_/.test(k)) out[k] = v;
    }
    return out;
  };

  const runIssueCliLong = (argv, ms) => runIssueCli(argv, ms || 300000);

  methods.set("issue.claim", {
    write: true,
    run: write(async (n, round) => {
      const num = Number(n);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await runIssueCliLong(["drain", "--apply", "--issue", String(num), "--round", String(round || "ui")], 180000);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_claim_failed" };
      return { ok: true, out: r.out };
    }),
  });

  methods.set("issue.close", {
    write: true,
    run: write(async (n) => {
      const num = Number(n);
      if (!num) return { ok: false, error: "issue_number_required" };
      /* 现跑门禁取证：本机全量门禁约 35s，加三项必查留足 15 分钟。 */
      const r = await runIssueCliLong(["close", String(num), "--auto-evidence"], 900000);
      if (r.code === 2) {
        /* CLI 已经把「哪条没过」写成 `拒绝关单：gate_red:prove_x, eval_missing:...`。
           把它结构化成 codes 带回去 —— 界面就能点名，而不是只说「没过」再让人翻日志。 */
        const line = (/(?:拒绝关单|证据没过)：([^\n]+)/.exec(r.out) || [])[1] || "";
        const codes = line.split(",").map((x) => x.trim()).filter(Boolean);
        return { ok: false, error: "evidence_rejected", codes, out: r.out };
      }
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_close_failed", out: r.out };
      return { ok: true, out: r.out };
    }),
  });

  methods.set("issue.nudge", {
    write: true,
    run: write(async (n) => {
      const num = Number(n);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await runIssueCli(["nudge", String(num), "--json"]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_nudge_failed" };
      return { ok: true, number: num };
    }),
  });

  methods.set("issue.cancel", {
    write: true,
    run: write(async (n) => {
      const num = Number(n);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await runIssueCli(["cancel", String(num), "--json"]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_cancel_failed" };
      return { ok: true, number: num };
    }),
  });

  methods.set("issue.patrol", {
    write: true,
    run: write(async (round) => {
      const r = await runIssueCliLong(["drain", "--apply", "--round", String(round || "ui")], 300000);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_patrol_failed" };
      return { ok: true, out: r.out };
    }),
  });

  methods.set("settings.get", {
    write: false,
    run: async () => {
      try {
        // 桌面侧还会并上 nativeTheme.themeSource —— 那是 Electron 的叶子能力，
        // 服务端没有主题概念，如实缺省而不是编一个值出来。
        return ok({ settings: surface.getSettings(), theme_source: null });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* ---- 回合 ---------------------------------------------------------- *
   * 与桌面 `ipcMain.handle("bitbot:turn")` 同一颗内核、同一份 sessions。
   * 差别只在运输层：桌面把进度广播给窗口，这里广播给 SSE 订阅者。
   * ------------------------------------------------------------------ */
  const { createTurnQueue } = require("./turn_queue");
  /* 一个回合在跑、后来的按顺序等 —— 不再把第二个人的话丢回 turn_in_progress。 */
  const turnQueue = createTurnQueue({ broadcast: (name, payload) => hub.broadcast(name, payload) });
  const turnState = { pendingApproval: null, queue: turnQueue.state };

  function awaitApproval(req, turnId) {
    return new Promise((resolve) => {
      const id = "rt-approval-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
      const settle = (verdict) => {
        clearTimeout(timer);
        if (turnState.pendingApproval && turnState.pendingApproval.id === id) {
          turnState.pendingApproval = null;
        }
        resolve({ verdict });
      };
      const timer = setTimeout(() => {
        // 没人答就是 deny，不假装批准。超时本身也要说出口。
        hub.broadcast("loop-approval-timeout", { id, turn_id: turnId, after_ms: APPROVAL_TIMEOUT_MS });
        settle("deny");
      }, APPROVAL_TIMEOUT_MS);
      turnState.pendingApproval = { id, turnId, settle };
      hub.broadcast("loop-approval", {
        id,
        turn_id: turnId,
        name: String((req && req.name) || ""),
        arguments: String((req && req.arguments) || "").slice(0, 8000),
        timeout_ms: APPROVAL_TIMEOUT_MS,
      });
    });
  }

  methods.set("turn", {
    write: true,
    run: async (textOrOpts, maybeOpts) => {
      const p = textOrOpts && typeof textOrOpts === "object" ? textOrOpts : (maybeOpts || {});
      const body = String(
        textOrOpts && typeof textOrOpts === "object" ? textOrOpts.text : textOrOpts || "",
      ).trim();
      if (!body) return { ok: false, error: "empty_text" };
      const runner = getRunner();
      if (!runner) return { ok: false, error: "runtime_unavailable" };

      let sessionId = String(
        p.sessionId || (typeof sessions.activeId === "function" && sessions.activeId()) || "",
      );
      /* 桌面永远有一个存在的会话，服务端不一定：手机上发第一句时可能一个会话都没有。
         不补这一步，回合照样能答，但**答完就忘**——落不进 sessions.json，
         下一次读历史什么都没有。所以这里先保证会话存在。 */
      if (!sessionId || !sessions.get(sessionId)) {
        const created = sessions.create(String(body).slice(0, 24));
        sessionId = created && created.session ? created.session.id : "runtime-session";
      }
      const turnId = "rt-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
      const cancelState = { requested: false };
      let releaseCancel = () => {};
      const cancelPromise = new Promise((resolve) => {
        releaseCancel = () => {
          if (cancelState.requested) return;
          cancelState.requested = true;
          resolve();
        };
      });
      const admitted = await turnQueue.begin({ id: turnId, sessionId, cancelState, release: releaseCancel });
      if (admitted && admitted.cancelled) return { ok: false, error: "turn_cancelled", turn_id: turnId };
      const queuedMs = Number((admitted && admitted.queued_ms) || 0);
      hub.broadcast("llm-stream", {
        phase: "start",
        session_id: sessionId,
        turn_id: turnId,
        user: body.slice(0, 200),
        queued_ms: queuedMs,
      });
      try {
        const { resolveMachineId } = require("./machine_identity");
        const result = await runner.runTurn(body, {
          sessionId,
          machineId: resolveMachineId({ kind: "desktop" }),
          machineKind: "desktop",
          channel: "",
          turnId,
          approved: Boolean(p.approved),
          cliApproved: false,
          skipSession: Boolean(p.skipSession),
          botId: String(p.botId || "").trim() || undefined,
          agentLoop: Boolean(p.agentLoop),
          replyTo: String(p.replyTo || "").trim() || undefined,
          resolveReply: (id) => (typeof sessions.findMessage === "function" ? sessions.findMessage(id) : null),
          requestApproval: (req) => awaitApproval(req, turnId),
          onProgress: (ev) =>
            hub.broadcast(
              "turn-progress",
              Object.assign({}, ev, {
                session_id: String((ev && ev.session_id) || sessionId),
                turn_id: turnId,
              }),
            ),
          onLoop: (line) => hub.broadcast("agent-step", { turn_id: turnId, line: String(line || "").slice(0, 4000) }),
          isCancelled: () => cancelState.requested,
          cancelPromise,
        });
        hub.broadcast("turn-done", {
          turn_id: turnId,
          ok: Boolean(result && result.ok),
          error: (result && result.error) || null,
        });
        /* 落库：桌面那条 IPC 在 runTurn 之后做同一件事。服务端不做的话，
           回合答得再好，下一次读历史也是空的 —— 这正是"服务会忘事"的形态。 */
        /* 但探活回合不许进历史：IPC 那条路径早就有 skipSession 保护，服务端漏了，
           于是每次起 App 的 `ListMachines` 都写进 sessions.json（真机量到 60 条里 40 条），
           侧栏和对话区被英文回执占满。两条路径必须同一口径。 */
        const skipStore =
          Boolean(p.skipSession) ||
          /^listmachines$/i.test(String(body || "").trim()) ||
          /^list machines$/i.test(String(body || "").trim());
        if (skipStore) {
          result.stored_ids = null;
          return Object.assign({ turn_id: turnId, queued_ms: queuedMs, skipped_store: true }, result);
        }
        try {
          const { storeRowsFromResult } = require("./transcript_rules");
          const { rows, withheld } = storeRowsFromResult(body, result);
          if (withheld.length) result.debug_messages = withheld;
          const appended = withDataLock(DATA_ROOT, () => sessions.appendMessages(sessionId, rows));
          if (appended && appended.ok && appended.session) {
            const all = appended.session.messages || [];
            const tail = all.slice(Math.max(0, all.length - rows.length)).map((r) => r.id);
            result.stored_ids = { user: tail[0] || "", assistant: tail.slice(1) };
          } else if (appended && appended.error) {
            result.store_error = String(appended.error);
          }
          hub.broadcast("sessions-changed", { session_id: sessionId });
        } catch (err) {
          // 落库失败不能让用户以为「回答没发生过」，回执里说清楚。
          result.store_error = String((err && err.message) || err);
        }
        return Object.assign({ turn_id: turnId, queued_ms: queuedMs }, result);
      } catch (err) {
        const msg = String((err && err.message) || err);
        hub.broadcast("turn-done", { turn_id: turnId, ok: false, error: msg });
        return { ok: false, turn_id: turnId, error: msg };
      } finally {
        turnQueue.end(turnId);
      }
    },
  });

  methods.set("turn.cancel", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const wanted = String(p.turn_id || "").trim();
      /* 排在后面的也要能取消：否则用户只能干等一个自己已经不要的回合。 */
      if (wanted && turnQueue.cancelQueued(wanted)) {
        return { ok: true, had_active_turn: false, cancelled_queued: true, turn_id: wanted };
      }
      const a = turnQueue.state.active;
      // 没在跑就说没在跑 —— 桌面那条 KP-02 的同一口径，不假成功。
      if (!a || (wanted && a.id !== wanted)) return { ok: true, had_active_turn: false };
      a.release();
      hub.broadcast("turn-cancel", { turn_id: a.id });
      return { ok: true, had_active_turn: true, turn_id: a.id };
    },
  });

  /* 开 SSE 之前先换一张一次性票：把长期凭证留在请求头里，URL 上只出现过期即废的票。 */
  methods.set("events.ticket", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      try {
        const issued = issueSseTicket({ role: "device" }, p.ttl_ms);
        return Object.assign({ ok: true }, issued);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("turn.approval", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const pending = turnState.pendingApproval;
      if (!pending || (p.id && String(p.id) !== pending.id)) {
        return { ok: false, error: "no_pending_approval" };
      }
      const verdict = p.verdict === "allow" ? "allow" : p.verdict === "cancel" ? "cancel" : "deny";
      pending.settle(verdict);
      return { ok: true, verdict };
    },
  });

  methods.set("turn.status", {
    write: false,
    run: async () => {
      const q = turnQueue.status();
      return {
        ok: true,
        active: q.running,
        queue: q.queue,
        queue_length: q.queue_length,
        pending_approval: turnState.pendingApproval ? turnState.pendingApproval.id : null,
      };
    },
  });

  /* ---- 会话与设置（写侧第一批） ---------------------------------------
     只放「桌面同名 IPC 已经在做、且不依赖窗口」的那几个。群与流水线
     （rooms.create / rooms.orchestrate）留到下一批：它们要先把 renderer
     侧的确认流程搬到服务端，不能只搬函数。
     ------------------------------------------------------------------ */

  methods.set("sessions.create", {
    write: true,
    run: write(async (title, opts) => {
      const r = sessions.create(String(title || "").trim() || "新对话", opts || null);
      hub.broadcast("sessions-changed", { created: r && r.session ? r.session.id : "" });
      return r;
    }),
  });

  methods.set("sessions.setActive", {
    write: true,
    run: write(async (id) => {
      const r = sessions.setActive(String(id || ""));
      hub.broadcast("sessions-changed", { active_id: r && r.active_id });
      return r;
    }),
  });

  methods.set("sessions.rename", {
    write: true,
    run: write(async (id, title) => {
      if (typeof sessions.rename !== "function") return { ok: false, error: "rename unsupported" };
      const r = sessions.rename(String(id || ""), String(title || ""));
      hub.broadcast("sessions-changed", { renamed: String(id || "") });
      return r;
    }),
  });

  methods.set("sessions.delete", {
    write: true,
    run: write(async (id) => {
      if (typeof sessions.remove !== "function") return { ok: false, error: "delete unsupported" };
      const r = sessions.remove(String(id || ""));
      hub.broadcast("sessions-changed", { deleted: String(id || "") });
      return r;
    }),
  });

  methods.set("settings.set", {
    write: true,
    run: write(async (patch) => {
      const p = patch && typeof patch === "object" ? patch : {};
      const r = surface.patchSettings(p);
      if (r && r.ok) {
        hub.broadcast("settings-changed", r);
        // 时区变了要落到进程 env，不然定时任务还按旧时区算。
        if (p.timezone) process.env.BITBOT_TZ = String(p.timezone);
      }
      return r;
    }),
  });

  /* ---- 群与流水线（写侧第二批） ---------------------------------------
     与桌面同一条扇出路径（shared/room_dispatch）：桌面、CLI、手机都走它。
     Q-6 的教训是「扇出只在桌面做」会变成别的端发群消息没人回、还不报错。
     ------------------------------------------------------------------ */

  const roomsPayload = () => {
    try {
      const st = surface.roomsStoreStatus();
      if (!st || !st.ok) return { ok: false, error: (st && st.error) || "rooms_store_unreadable" };
      const store = st.rooms || {};
      const list = Array.isArray(store) ? store : Array.isArray(store.rooms) ? store.rooms : [];
      const rooms = list.map((r) => markRunning(annotateRoomFailures(r)));
      return { ok: true, rooms: Array.isArray(store) ? rooms : Object.assign({}, store, { rooms }) };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  };

  methods.set("rooms.create", {
    write: true,
    run: write(async (payload) => {
      const p = payload || {};
      const res = surface.roomCreate(String(p.members || "").trim(), String(p.title || "").trim(), p.origin);
      if (res && res.ok) hub.broadcast("rooms-changed", roomsPayload());
      return res;
    }),
  });

  /* 手机端的入口：扇出是几十秒到几分钟的长活，不该让一个手机页面把 HTTP 请求
     挂上十分钟（锁屏、切后台、地铁进隧道都会断）。所以这里**只接单**：记下在跑、
     立刻回 accepted，进度与结果全走事件（room-queued / room-orchestrating /
     room-updated），壳只负责看。 */
  methods.set("rooms.send", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const roomId = String(p.room_id || "").trim();
      const text = String(p.text || "").trim();
      if (!roomId || !text) return { ok: false, error: "room_and_text_required" };
      /* 接单之前先确认真有这么个群：回 accepted 却对着一个不存在的房间扇出，
         等于把「已排上」当谎话说出去。读一次 rooms 存储，几十微秒的事。 */
      let list = null;
      try {
        const st = surface.roomsStoreStatus();
        if (!st || !st.ok) return { ok: false, error: "rooms_store_unreadable", room_id: roomId };
        const store = st.rooms || {};
        list = Array.isArray(store) ? store : Array.isArray(store.rooms) ? store.rooms : [];
      } catch (err) {
        return { ok: false, error: "rooms_store_unreadable", room_id: roomId };
      }
      if (!list.some((r) => r && r.id === roomId)) return { ok: false, error: "room_not_found", room_id: roomId };
      if (roomsInFlight.has(roomId)) return { ok: false, error: "room_busy", room_id: roomId };
      const orchestrate = methods.get("rooms.orchestrate");
      if (!orchestrate) return { ok: false, error: "room_stack_unavailable" };
      roomsInFlight.add(roomId);
      const at = new Date().toISOString();
      hub.broadcast("room-queued", { room_id: roomId, text: text.slice(0, 200), at });
      Promise.resolve()
        .then(() => orchestrate.run({ room_id: roomId, text, message_id: p.message_id, force: p.force, [ROOM_LOCK_HELD]: true }))
        .catch(() => {
          /* orchestrate 内部已经把失败广播成 room-updated，这里只保证在跑标记会清掉 */
        })
        .finally(() => roomsInFlight.delete(roomId));
      return { ok: true, accepted: true, room_id: roomId, at };
    },
  });

  methods.set("rooms.orchestrate", {
    /* 长活，不进文件锁：它不是一次读-改-写，而是几十秒到几分钟的扇出，
       锁住它会让整个数据根的其它写全排在后面。扇出内部由 surface 自己的
       原子写与 transcription 口径保证一致性。 */
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const roomId = String(p.room_id || "").trim();
      const text = String(p.text || "").trim();
      if (!roomId || !text) return { ok: false, error: "room_and_text_required" };
      const stack = getRoomStack();
      if (!stack) return { ok: false, error: "room_stack_unavailable" };
      /* 锁在 rooms.orchestrate 这一层：这是唯一的真入口，手机那条走 send 会带
         ROOM_LOCK_HELD 上来（锁已经由 send 拿住），不会自己再抢一次。 */
      const lockHeld = p[ROOM_LOCK_HELD] === true;
      if (!lockHeld) {
        if (roomsInFlight.has(roomId)) return { ok: false, error: "room_busy", room_id: roomId };
        roomsInFlight.add(roomId);
      }
      const bots = (surface.loadBots().bots) || [];
      try {
        const res = await stack.dispatchRoomTurn({
          surface,
          roomId,
          text,
          messageId: String(p.message_id || ""),
          force: Boolean(p.force),
          deps: {
            runResponderTurn: stack.runtime.runResponderTurn,
            selectResponders: stack.runtime.selectResponders,
            // 综合回合是独立依赖（不是成员回合），吃同一份团队预算与取消通道。
            synthesize: stack.turns.runSynthesisTurn,
            // 拆解建议：模型只提建议，分工由宿主确定性执行。
            proposeDecomposition: stack.turns.runDecompositionProposal,
            maxTurns: Number(process.env.BITBOT_ROOM_BUDGET_TURNS || 7),
            maxWallMs: Number(process.env.BITBOT_ROOM_BUDGET_WALL_MS || 600000),
            maxTokens: Number(process.env.BITBOT_ROOM_BUDGET_TOKENS || 200000),
            maxFailOpen: Number(process.env.BITBOT_ROOM_MAX_FAIL_OPEN || 2),
            duplicateThreshold: Number(process.env.BITBOT_ROOM_DUPLICATE_THRESHOLD || 0.82),
            leadBotId: process.env.BITBOT_ROOM_LEAD_BOT || "",
            timeoutMs: Number(process.env.BITBOT_ROOM_RESPONDER_TIMEOUT_MS || 120000),
            onFanout: (ev) =>
              hub.broadcast("room-orchestrating", {
                room_id: roomId,
                task: (ev && ev.task) || text,
                responders: ((ev && ev.responders) || []).map((r) => ({
                  id: r.id,
                  name: (bots.find((b) => b && b.id === r.id) || {}).name || r.name || r.id,
                })),
                member_count: (ev && ev.member_count) || 0,
                policy: (ev && ev.policy) || "",
                at: new Date().toISOString(),
              }),
          },
        });
        hub.broadcast("room-updated", {
          room_id: roomId,
          ok: Boolean(res && res.ok),
          returned: res && res.returned,
          total: res && res.total,
          partial: Boolean(res && res.partial),
          error: res && res.ok ? undefined : (res && res.error) || "orchestrate_failed",
        });
        hub.broadcast("rooms-changed", roomsPayload());
        return res;
      } catch (err) {
        // 抛错也要让订阅者知道这一棒没成，别让界面一直停在「正在跑」。
        hub.broadcast("room-updated", {
          room_id: roomId,
          ok: false,
          error: String((err && err.message) || err),
        });
        return { ok: false, error: String((err && err.message) || err), room_id: roomId };
      } finally {
        if (!lockHeld) roomsInFlight.delete(roomId);
      }
    },
  });

  methods.set("rooms.task.steer", {
    write: true,
    run: write(async (payload) => {
      const p = payload || {};
      return surface.steerRoomTask(p.task_sig, p.room_id, p.text);
    }),
  });

  methods.set("rooms.task.reassign", {
    write: true,
    run: write(async (payload) => {
      const p = payload || {};
      return surface.reassignRoomTask(p.task_sig, p.room_id, p.from_bot, p.to_bot);
    }),
  });

  methods.set("rooms.task.cancel", {
    write: true,
    run: write(async (payload) => {
      const p = payload || {};
      const taskSig = String(p.task_sig || "").trim();
      const roomId = String(p.room_id || "").trim();
      const reason = String(p.reason || "user_stop").trim() || "user_stop";
      if (!taskSig) return { ok: false, cancelled: 0, error: "task_sig_required" };
      const out = surface.cancelRoomTask(taskSig, reason);
      if (out && out.ok && roomId) {
        try {
          surface.appendRoomTranscript(roomId, {
            kind: "task_state",
            room_id: roomId,
            task_sig: taskSig,
            state: "cancelled",
            reason,
            at: new Date().toISOString(),
          });
        } catch (_) {
          /* 落盘失败不该让「已经停了」变成「没停」 */
        }
      }
      if (out && out.ok) hub.broadcast("room-updated", { room_id: roomId, task_sig: taskSig, state: "cancelled" });
      return out;
    }),
  });

  /* ---- 界面高频：快照 / Bot 详情 / 模板 / 产物 -------------------------
     readArtifact 在 index.html 里出现 20 次、openArtifact 10 次、saveArtifact 8 次，
     是「换管道」之前必须先在服务端站住的一组。
     ------------------------------------------------------------------ */


  /* ---- 凭证与状态（渲染层 settings 面板的高频调用）------------------ */

  methods.set("secrets.status", {
    write: false,
    run: async () => {
      const fields = {};
      for (const k of SECRET_STATUS_KEYS) {
        const m = maskSecret(process.env[k]);
        fields[k] = {
          present: m.present,
          masked: m.masked,
          /* 非密钥开关/URL 回读原值 —— 与桌面同一套判定。少回读一个，界面就会从
             「未勾选」开始，用户只改一个 key 保存，就把默认开启的审核门写成 0。 */
          value:
            /_POST$|_MODEL$|_BASE_URL$|_CHAT_ID$|_AGENT_ID$|_TOUSER$|_FILING$|_FEED_URL$|_PROVIDER$|_API_BASE$|_MODERATION$/.test(
              k,
            ) && !/_TOKEN$|_KEY$|_WEBHOOK$/.test(k)
              ? String(process.env[k] || "")
              : undefined,
        };
      }
      const llm = resolveLlm();
      return {
        ok: true,
        path: envLocalStore.path,
        fields,
        llm: llm ? { provider_id: llm.provider_id, model: llm.model, key_configured: llm.key_configured } : null,
        pretend_ready: false,
      };
    },
  });

  methods.set("secrets.set", {
    write: true,
    run: async (patch) => {
      /* 走共享 upsert：只写这一批键。这里**不许**再 loadEnvFiles({overwrite:true})，
         否则会把启动器给的值整份盖掉（04ae49b7 的坑）。 */
      const saved = envLocalStore.upsert(patch || {});
      if (!saved || !saved.ok) return saved || { ok: false, error: "save_failed", pretend_saved: false };
      const llm = resolveLlm();
      return Object.assign({}, saved, {
        llm: llm ? { provider_id: llm.provider_id, model: llm.model, key_configured: llm.key_configured } : null,
        reloaded: false,
      });
    },
  });

  methods.set("llm.status", {
    write: false,
    run: async () => {
      const ffi = ffiOf();
      if (!ffi || typeof ffi.resolveLlmConfig !== "function") {
        return { ok: false, error: "runtime_unavailable", pretend_ready: false };
      }
      const cfg = resolveLlm();
      if (!cfg) return { ok: false, error: "resolve_failed", pretend_ready: false };
      return Object.assign({ ok: true, env_local_hint: envLocalStore.path, pretend_ready: false }, cfg);
    },
  });

  methods.set("llm.quota", {
    write: false,
    run: async () => {
      const ffi = ffiOf();
      if (!ffi || typeof ffi.listLlmCatalog !== "function") {
        return { ok: false, items: [], error: "runtime_unavailable" };
      }
      const cat = ffi.listLlmCatalog();
      const llmQuota = require("./llm_quota");
      return await llmQuota.listQuota(cat.providers || [], cat.active || {});
    },
  });

  methods.set("llm.router", {
    write: true,
    run: async (payload) => {
      const ffi = ffiOf();
      if (!ffi || typeof ffi.listLlmCatalog !== "function") {
        return { ok: false, error: "runtime_unavailable", routing: require("./llm_router").emptyRouting(), pool: [], profiles: {} };
      }
      const router = require("./llm_router");
      const cat = ffi.listLlmCatalog();
      let routing = router.loadRouting(DATA_ROOT);
      if (payload && payload.action) {
        routing = router.saveRouting(DATA_ROOT, router.mutateRouting(routing, payload.action));
      }
      const pool = router.poolFromCatalog(cat);
      const profiles = {};
      for (const p of router.PROFILE_IDS) profiles[p] = router.planChain(routing, pool, { profile: p });
      return { ok: true, routing, pool, profiles, active: cat.active || {} };
    },
  });

  methods.set("cockpit.read", {
    write: false,
    run: async () => {
      const cockpit = require("./cockpit_store");
      let c = cockpit.loadCockpit(DATA_ROOT);
      let seeded = false;
      if (!c.views.length && !c.widgets.length) {
        c = cockpit.defaultSeed();
        seeded = true;
        /* 首读即落盘，后续写以磁盘种子为底，避免种子只活在客户端。 */
        cockpit.saveCockpit(DATA_ROOT, c);
      }
      return { ok: true, cockpit: c, seeded };
    },
  });

  methods.set("cockpit.save", {
    write: true,
    run: async (payload) => {
      const cockpit = require("./cockpit_store");
      let c = cockpit.loadCockpit(DATA_ROOT);
      if (!c.views.length && !c.widgets.length) c = cockpit.defaultSeed();
      const action = payload && payload.action;
      if (action && typeof action === "object") {
        const op = String(action.op || "");
        switch (op) {
          case "upsertWidget":
            c = cockpit.upsertWidget(c, action.widget);
            break;
          case "removeWidget":
            c = cockpit.removeWidget(c, action.id);
            break;
          case "setSpan":
            c = cockpit.setSpan(c, action.id, action.span);
            break;
          case "setHidden":
            c = cockpit.setHidden(c, action.id, action.hidden);
            break;
          case "appendWidgetToView":
            c = cockpit.appendWidgetToView(c, action.id, action.viewId);
            break;
          default:
            return { ok: false, error: "unknown_action", cockpit: c };
        }
      } else if (payload && payload.cockpit) {
        c = payload.cockpit;
      }
      const saved = cockpit.saveCockpit(DATA_ROOT, c);
      return { ok: true, cockpit: saved };
    },
  });

  methods.set("cn.status", {
    write: false,
    run: async () => {
      const channels = buildCnChannels(process.env);
      const anyLive = channels.some((c) => c.live_ready);
      return {
        ok: true,
        channels,
        any_live_ready: anyLive,
        /* 服务端**没有**起入站监听：这一项如实报 not_started，不假装和桌面一样
           "在收消息"。要收回调得单独跑 inbound 宿主。 */
        inbound: { listening: false, residual: "not_started_in_runtime" },
        pretend_live: false,
      };
    },
  });

  /* ---- 插件面板（只读） --------------------------------------------- */

  methods.set("plugins.list", {
    write: false,
    run: async (opts) => {
      const ffi = ffiOf();
      if (!ffi || typeof ffi.executeHostEffects !== "function") {
        return { ok: false, plugins: [], error: "runtime_unavailable", pretend_listing: false };
      }
      const query = String((opts && opts.query) || "");
      try {
        const results = await ffi.executeHostEffects(
          [{ kind: "mcp_list_plugins", command: query ? "q=" + query : "q=" }],
          { sessionId: "plugins-panel" },
        );
        const hit = (results || []).find((r) => r && r.kind === "mcp_list_plugins");
        let payload = {};
        try {
          payload = JSON.parse((hit && hit.stdout) || "{}");
        } catch (_) {
          payload = {};
        }
        return {
          ok: Boolean(hit && hit.ok),
          plugins: Array.isArray(payload.plugins) ? payload.plugins : [],
          count: payload.count != null ? payload.count : null,
          query: payload.query || query || null,
          error: hit && !hit.ok ? hit.error || "host_failed" : undefined,
          pretend_listing: false,
        };
      } catch (err) {
        return { ok: false, plugins: [], error: String((err && err.message) || err), pretend_listing: false };
      }
    },
  });

  /* 界面的 plugins.manifest 走的是另一个通道（bitbot:plugins 的 op 分发）。
     服务端只放行只读的 op:"list"；install/grant/enable 是写，没搬 —— 未知 op
     一律拒，不做反射式转发。 */
  methods.set("plugins.manifest", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const op = String(p.op || "list");
      try {
        if (op === "list") return pluginManifest.listPlugins(dataRoot);
        if (op === "install") return pluginManifest.installPlugin(dataRoot, p.source_dir, { force: p.force === true });
        if (op === "grant") return pluginManifest.grantPermissions(dataRoot, p.id, p.permissions || []);
        if (op === "enable") return pluginManifest.setEnabled(dataRoot, p.id, true);
        if (op === "disable") return pluginManifest.setEnabled(dataRoot, p.id, false);
        if (op === "uninstall") return pluginManifest.uninstallPlugin(dataRoot, p.id);
        if (op === "audit") return pluginManifest.readAudit(dataRoot, Number(p.limit) || 20);
        return { ok: false, error: "unknown_plugin_op", op };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 助理包 v1（第 126 轮）：只读合并视图（内置 + 用户装的包），权限已翻成白话。 */
  methods.set("assistant.packs", {
    write: false,
    run: async () => {
      try {
        return assistantPack.listPacks(dataRoot);
      } catch (err) {
        return { ok: false, packs: [], error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("plugins.toolToggle", {
    write: true,
    run: async (opts) => {
      const ns = String((opts && opts.namespace) || "").trim();
      const tool = String((opts && opts.tool) || "").trim();
      const enabled = Boolean(opts && opts.enabled);
      if (!ns || !tool) return { ok: false, error: "namespace+tool required" };
      const ffi = ffiOf();
      if (!ffi || typeof ffi.executeHostEffects !== "function") {
        return { ok: false, error: "runtime_unavailable" };
      }
      try {
        const results = await ffi.executeHostEffects(
          [{ kind: "mcp_tool_toggle", command: `${ns}|${tool}|${enabled ? "on" : "off"}` }],
          { sessionId: "plugins-panel" },
        );
        const hit = (results || []).find((r) => r && r.kind === "mcp_tool_toggle");
        let payload = {};
        try {
          payload = JSON.parse((hit && hit.stdout) || "{}");
        } catch (_) {
          payload = {};
        }
        return {
          ok: Boolean(hit && hit.ok),
          refused: Boolean(payload.refused),
          error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
          namespace: ns,
          tool,
          enabled,
        };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 定时任务守护：状态从盘上读（daemon-status.json）。**不在这里 fork 守护进程** ——
     部署件已给 systemd unit，由它托管；服务再 spawn 一个只会出现两个守护抢同一批
     定时任务。ensure 因此如实回 not_owned_here。 */
  methods.set("daemon.status", {
    write: false,
    run: async () => {
      const fs = require("fs");
      const p = path.join(dataRoot, "routines", "daemon-status.json");
      try {
        if (fs.existsSync(p)) return { ok: true, path: p, status: JSON.parse(fs.readFileSync(p, "utf8")) };
      } catch (_) {
        /* ignore */
      }
      return { ok: true, path: p, status: { daemon: false, long_lived: false, note: "no daemon-status yet" } };
    },
  });

  methods.set("daemon.ensure", {
    write: true,
    run: async () => ({
      ok: false,
      skipped: true,
      error: "not_owned_here",
      note: "守护进程由部署件（systemd）托管；服务端不 fork 第二个守护",
    }),
  });

  /* ---- 附件预览（只读） --------------------------------------------- */

  methods.set("attachments.preview", {
    write: false,
    run: async (payload) => {
      const p = String((payload && payload.path) || "");
      try {
        const r = surface.attachmentPreview(p);
        /* 桌面会再叠一层 nativeImage 缩略图；服务端没有 Chromium，不假装有。
           前端拿到 data_url 缺失 + residual 自己决定要不要显示原图。 */
        if (r && r.ok && r.kind === "image" && !r.data_url) {
          return Object.assign({}, r, { preview_scaled: false, residual: "no_native_image" });
        }
        return r;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* ---- Bot 卡片操作 / 审批 / 活动账本 -------------------------------- *
   * 这一组是"界面点一下就要变"的通道：新建 Bot、改分组、批/拒一条待批准、
   * 翻动作账本。全部调桌面同一份 surface / host_approval_gate / agent_activity，
   * 服务端不另写一套判定。
   * ------------------------------------------------------------------ */
  methods.set("bots.op", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const phrase = String(p.phrase || "").trim();
      if (!phrase) return { ok: false, error: "empty phrase" };
      const runner = getRunner();
      if (!runner || typeof runner.runTurn !== "function") {
        return { ok: false, error: "runtime_unavailable" };
      }
      try {
        const { resolveMachineId } = require("./machine_identity");
        const result = await runner.runTurn(phrase, {
          sessionId: "bot-ops",
          machineId: resolveMachineId({ kind: "desktop" }),
          machineKind: "desktop",
          channel: "",
          approved: p.approved === true,
          skipSession: true,
        });
        /* 界面要拿到真实建出来的那一行（好直接打开它的会话），不能让它去
           列表里猜。Host 拒绝的效果（头像不存在、Bot 未知）也要读成失败，
           不能是一个"绿了但其实没改"的回合。 */
        let hostPayload = null;
        try {
          const hit = ((result && result.host_results) || []).find(
            (h) => h && (h.kind === "bot_create" || h.kind === "bot_update"),
          );
          hostPayload = hit && hit.stdout ? JSON.parse(hit.stdout) : null;
        } catch (_) {
          hostPayload = null;
        }
        const effectOk = !hostPayload || hostPayload.ok !== false;
        const out = {
          ok: Boolean(result && result.ok) && effectOk,
          intent: (result && result.intent) || null,
          turn: result,
          host_payload: hostPayload,
          view: (() => {
            try {
              return surface.listBotsView();
            } catch (_) {
              return null;
            }
          })(),
        };
        if (out.ok) hub.broadcast("bots-changed", {});
        return out;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("bots.setGroup", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      try {
        const r = surface.botsSetGroup({ bot_id: p.bot_id, group: p.group });
        if (r && r.ok) hub.broadcast("bots-changed", {});
        return r;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), mode: "host_bot_group" };
      }
    },
  });

  methods.set("approvals.listPending", {
    write: false,
    run: async () => {
      try {
        const res = surface.listPendingApprovals();
        /* 任务被删了，它挂出来的待批准行仍在队列里（发不发是用户的决定）。
           行本身不带任务 id，用 Host 既有的触发历史补一个 routine_gone，
           让它看得见来路。 */
        if (res && Array.isArray(res.pending)) {
          const ffi = ffiOf();
          let owners = null;
          try {
            owners = ffi && ffi.routineApprovalOwners ? ffi.routineApprovalOwners() : null;
          } catch (_) {
            owners = null;
          }
          const map = owners && owners.by_approval;
          if (map) {
            for (const it of res.pending) {
              if (!it || it.source !== "routine") continue;
              const hit = map[String(it.id)];
              if (hit && hit.alive === false) it.routine_gone = true;
            }
          }
        }
        return res;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), items: [] };
      }
    },
  });

  methods.set("approvals.decide", {
    write: true,
    run: async (id, decision) => {
      try {
        const gate = approvalGate;
        const res = surface.decideApproval(id, String(decision || ""), new Date().toISOString());
        /* 「允许一次 / 总是允许」之后必须记一条 grant，否则用户点了批准、
           动作还是被拦 —— 这不是提示问题，是功能没通。 */
        if (res && res.ok && (res.decision === "allow_once" || res.decision === "always")) {
          const turnId = String((res.item && res.item.turn_id) || "pending:" + res.id);
          const grant = gate.record({
            turnId,
            action: actionFromKind(res.kind, res.command),
            source: "ui",
          });
          if (grant) res.grant_turn_id = grant.turnId;
        }
        if (res && res.ok) hub.broadcast("approvals-changed", { id: String(id || "") });
        return res;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("activity.list", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      try {
        const actions = agentActivity.readActions(dataRoot, {
          room_id: p.room_id || p.roomId || "",
          task_sig: p.task_sig || p.taskSig || "",
          bot_id: p.bot_id || p.botId || "",
          kind: p.kind || "",
          since: p.since || "",
          limit: p.limit || 200,
        });
        return { ok: true, mode: "agent_activity_v0", actions, summary: agentActivity.summarizeActions(actions) };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* ---- 审批规则 / 定时任务 / 本机屏状态 ------------------------------- */

  methods.set("approvals.listRules", {
    write: false,
    run: async () => {
      try {
        return surface.listApprovalRules();
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), rules: [] };
      }
    },
  });

  methods.set("approvals.rule", {
    write: true,
    run: async (patch) => {
      try {
        const r = surface.upsertApprovalRule(patch || {});
        if (r && r.ok) hub.broadcast("approvals-changed", {});
        return r;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("approvals.removeRule", {
    write: true,
    run: async (pattern) => {
      try {
        const r = surface.removeApprovalRule(String(pattern || ""));
        if (r && r.ok) hub.broadcast("approvals-changed", {});
        return r;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("approvals.match", {
    write: false,
    run: async (info) => {
      try {
        const kind = String((info && info.kind) || "");
        const command = String((info && info.command) || "");
        let decision = surface.approvalRuleMatch(kind, command);
        /* 没规则命中时，本机类动作跟 local_execution 走（GP-36）。
           这里不自作主张改成 allow —— 服务端同样要尊重用户设的 never。 */
        if (!decision && (kind === "shell" || kind === "computer_use")) {
          const wrap = surface.getSettings();
          const st = (wrap && wrap.settings) || wrap || {};
          if (st.local_execution === "always") decision = "allow";
          if (st.local_execution === "never") decision = "deny";
        }
        return { ok: true, decision };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), decision: null };
      }
    },
  });

  methods.set("routines.lifecycle", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const roomId = String(p.roomId || "");
      const id = String(p.id || "");
      const action = String(p.action || "");
      const ffi = ffiOf();
      if (!ffi || typeof ffi.routineLifecycle !== "function") {
        return { ok: false, error: "runtime_unavailable", room_id: roomId };
      }
      try {
        const res = ffi.routineLifecycle({ roomId, id, action });
        if (res && res.ok) hub.broadcast("routines-changed", { ok: true, room_id: roomId });
        return res;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), room_id: roomId };
      }
    },
  });

  /* 凭证页的「试一下」：真去打一次模型，不假装。气囊：这把 key 可能是坏的就
     得回 ok:false，而不是"看起来探通了"。 */
  methods.set("secrets.probeLlm", {
    write: false,
    run: async () => {
      const ffi = ffiOf();
      if (!ffi || typeof ffi.executeHostEffects !== "function") {
        return { ok: false, pretend_probe: false, error: "runtime_unavailable" };
      }
      try {
        const results = await ffi.executeHostEffects([{ kind: "llm_chat", command: "ping" }], {
          sessionId: "secrets-probe",
        });
        const hit = (results || []).find((r) => r && r.kind === "llm_chat") || null;
        return {
          ok: Boolean(hit && hit.ok),
          pretend_probe: false,
          result: hit
            ? {
                ok: hit.ok,
                error: hit.error || "",
                stdout_prefix: String(hit.stdout || "").slice(0, 160),
                provider_id: hit.provider_id,
                model: hit.model,
              }
            : { ok: false, error: "no llm_chat result" },
        };
      } catch (err) {
        return { ok: false, pretend_probe: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("computer.state", {
    write: false,
    run: async () => {
      try {
        return { ok: true, computer: surface.loadComputer() };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), computer: null };
      }
    },
  });

  /* ---- 会话行写入 / 反应（消息面高频小写） --------------------------- */

  methods.set("sessions.append", {
    write: true,
    run: (id, messages) =>
      withDataLock(dataRoot, () => {
        /* 渲染层可能落一条"密钥占位行"（role + text + secret_handle）。
           这里只保留值无关的字段 —— 落盘的东西从不带明文密钥。 */
        const rows = Array.isArray(messages) ? messages : [];
        const safe = rows
          .filter((m) => m && typeof m === "object" && m.role)
          .map((m) => ({
            role: String(m.role),
            text: String(m.text || ""),
            ...(m.secret_handle ? { secret_handle: String(m.secret_handle) } : {}),
            ...(m.reply_to ? { reply_to: String(m.reply_to) } : {}),
          }));
        const res = sessions.appendMessages(String(id || ""), safe);
        hub.broadcast("sessions-changed", {});
        return res;
      }),
  });

  methods.set("sessions.react", {
    write: true,
    run: (payload) => {
      const p = payload || {};
      if (typeof sessions.react !== "function") {
        return { ok: false, error: "react unsupported" };
      }
      return withDataLock(dataRoot, () => {
        const r = sessions.react(p.session_id, p.message_id, p.emoji, p.on);
        if (r && r.ok) hub.broadcast("sessions-changed", {});
        return r;
      });
    },
  });

  /* ---- 连接（公众号等外部账号）/ 提示词版本 / 预算 / 删消息 ------------- */

  methods.set("connections.list", {
    write: false,
    run: async () => {
      try {
        return { ok: true, connections: connections.list(dataRoot) };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("connections.save", {
    write: true,
    run: async (payload) => {
      const p = payload && typeof payload === "object" ? payload : {};
      const id = String(p.id || "").trim();
      if (!id) return { ok: false, error: "empty connection id" };
      const cfg = p.config && typeof p.config === "object" ? p.config : {};
      const saved = connections.save(dataRoot, id, cfg);
      if (!saved.ok) return saved;
      /* 凭证逐键 setSecret：空值跳过，不做"把空串当删除"的猜测。 */
      const sec = p.secrets && typeof p.secrets === "object" ? p.secrets : {};
      for (const [k, v] of Object.entries(sec)) {
        if (!String(v == null ? "" : v).trim()) continue;
        const r = connections.setSecret(dataRoot, id, k, v);
        if (!r.ok) return r;
      }
      return { ok: true, connection: connections.get(dataRoot, id) };
    },
  });

  methods.set("connections.test", {
    write: false,
    run: async (payload) => {
      const p = payload && typeof payload === "object" ? payload : {};
      const id = String(p.id || "").trim();
      /* 只实现了公众号这一条真探测；别的 id 明确说不知道，不假装"连上了"。 */
      if (id !== "wechat_mp") return { ok: false, error: "unknown_connection: " + id };
      try {
        const cfg = connections.resolvedWechat(dataRoot, process.env);
        if (!cfg.appid || !cfg.secret) {
          return { ok: false, code: "no_credentials", hint: "AppID / AppSecret 还没填全" };
        }
        const mp = wxMpMod.createWechatMp({
          dataRoot,
          env: Object.assign({}, process.env, {
            BITBOT_WX_MP_APPID: cfg.appid,
            BITBOT_WX_MP_SECRET: cfg.secret,
            BITBOT_WX_MP_DRY_RUN: cfg.dry_run ? "1" : "0",
            BITBOT_WX_MP_API_BASE: cfg.api_base,
          }),
        });
        const caps = await mp.capabilities();
        return { ok: true, dry_run: cfg.dry_run, capabilities: caps };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 提示词版本：读的两个放只读方法，写的合并成一个 op 分发（判定仍走
     prompt_registry，这里只做白名单，不让客户端塞未知 op）。 */
  methods.set("prompts.list", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      try {
        return promptRegistry.listVersions(dataRoot, p.name);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("prompts.active", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      try {
        return promptRegistry.getActive(dataRoot, p.name);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("prompts.op", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const op = String(p.op || "").trim();
      try {
        if (op === "put") return promptRegistry.putVersion(dataRoot, p.name, p);
        if (op === "eval") return promptRegistry.recordEval(dataRoot, p.name, p.version_id, p.result || p);
        if (op === "promote") {
          return promptRegistry.promote(dataRoot, p.name, p.version_id, { rollback: p.rollback === true });
        }
        if (op === "rollback") return promptRegistry.promote(dataRoot, p.name, p.version_id, { rollback: true });
        return { ok: false, error: "unknown_prompt_op", op };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 渲染层用的是单个 `bitbot.prompts(payload)`，靠 op 分发 —— 这里照它的形状
     提供同一个入口，内部仍走上面三个方法，口径不重复。 */
  methods.set("prompts", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const op = String(p.op || "list");
      if (op === "list") return methods.get("prompts.list").run(p);
      if (op === "active") return methods.get("prompts.active").run(p);
      if (op === "put" || op === "eval" || op === "promote" || op === "rollback") {
        return methods.get("prompts.op").run(p);
      }
      return { ok: false, error: "unknown_prompt_op", op };
    },
  });

  methods.set("llm.budget", {
    write: false,
    run: async () => {
      try {
        /* 账本只读；未知价格不编 USD（llm_budget 的口径）。 */
        return llmBudget.snapshot(dataRoot);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("messages.delete", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const sessionId = String(p.sessionId || sessions.activeId() || "").trim();
      const entryId = String(p.entryId || "").trim();
      if (!sessionId || !entryId) return { ok: false, error: "invalid_request" };
      return withDataLock(dataRoot, () => {
        const got = sessions.get(sessionId);
        if (!got || !got.ok || !got.session) return { ok: false, error: "session_not_found" };
        const rm = sessions.removeMessage(sessionId, entryId);
        if (!rm || rm.ok === false) return { ok: false, error: (rm && rm.error) || "remove_failed" };
        hub.broadcast("sessions-changed", {});
        return { ok: true, session_id: sessionId, removed: entryId };
      });
    },
  });

  /* ---- 插件装卸 / 从正文反推团队结构 ---------------------------------- */

  methods.set("plugins.op", {
    write: true,
    run: async (opts) => {
      const action = String((opts && opts.action) || "");
      const pluginId = String((opts && opts.plugin_id) || "").trim();
      if (!pluginId || (action !== "install" && action !== "uninstall")) {
        return { ok: false, error: "action must be install|uninstall with plugin_id" };
      }
      const ffi = ffiOf();
      if (!ffi || typeof ffi.executeHostEffects !== "function") {
        return { ok: false, error: "runtime_unavailable", pretend_registered: false };
      }
      const kind = action === "install" ? "mcp_namespace" : "mcp_uninstall";
      try {
        const results = await ffi.executeHostEffects([{ kind, command: pluginId }], {
          sessionId: "plugins-panel",
        });
        const hit = (results || []).find((r) => r && r.kind === kind);
        let payload = {};
        try {
          payload = JSON.parse((hit && hit.stdout) || "{}");
        } catch (_) {
          payload = {};
        }
        return {
          ok: Boolean(hit && hit.ok),
          refused: Boolean(payload.refused),
          error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
          plugin_id: payload.plugin_id || pluginId,
          namespace: payload.namespace || null,
          status: payload.status || null,
          skills: Array.isArray(payload.skills) ? payload.skills : null,
          tools: Array.isArray(payload.tools) ? payload.tools : null,
          pretend_registered: false,
          pretend_uninstalled: false,
        };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), pretend_registered: false };
      }
    },
  });

  /* 建团向导的"从这篇正文反推团队"：一次 llm_chat + 严格的 JSON 取用。
     取不出 roles 就明确说 no_roles，不编一个团队出来。 */
  methods.set("llm.extractTeam", {
    write: false,
    run: async (opts) => {
      const text = String((opts && opts.text) || "").trim();
      if (!text) return { ok: false, reason: "empty_text" };
      const ffi = ffiOf();
      if (!ffi || typeof ffi.executeHostEffects !== "function") {
        return { ok: false, needs_key: true, reason: "runtime_unavailable" };
      }
      const sys =
        "你是团队架构师。读下面这篇教程/正文，反推出它描述的团队结构。\n" +
        '只输出一个 JSON 对象（不要解释、不要 markdown 代码块），结构：\n' +
        '{ "title": string, "roles": string[], "task": string, "rules": string }\n' +
        "title 是团队名；roles 是 2-6 个简短岗位名（中文优先）；\n" +
        "task 是一句话团队目标；rules 是统一协作规则（可空字符串）。";
      const prompt = sys + "\n\n—— 正文开始 ——\n" + text.slice(0, 24000) + "\n—— 正文结束 ——\n输出 JSON：";
      try {
        const results = await ffi.executeHostEffects([{ kind: "llm_chat", command: prompt }], {
          sessionId: "team-extract",
        });
        const hit = (results || []).find((r) => r && r.kind === "llm_chat") || null;
        if (!hit || !hit.ok) {
          return {
            ok: false,
            needs_key: true,
            reason: "llm_unavailable",
            error: (hit && hit.error) || "no llm_chat result",
          };
        }
        const raw = String(hit.stdout || "").trim();
        let json = "";
        const a = raw.indexOf("{");
        const b = raw.lastIndexOf("}");
        if (a >= 0 && b > a) json = raw.slice(a, b + 1);
        let parsed = null;
        if (json) {
          try {
            parsed = JSON.parse(json);
          } catch (_) {
            parsed = null;
          }
        }
        if (!parsed) {
          try {
            parsed = JSON.parse(raw);
          } catch (_) {
            return { ok: false, reason: "bad_json", raw };
          }
        }
        const roles = Array.isArray(parsed.roles) ? parsed.roles.map(String).filter(Boolean).slice(0, 6) : [];
        if (!roles.length) return { ok: false, reason: "no_roles", parsed };
        return {
          ok: true,
          title: String(parsed.title || "").trim() || "新建团队",
          roles,
          task: parsed.task ? String(parsed.task) : "",
          rules: parsed.rules ? String(parsed.rules) : "",
        };
      } catch (err) {
        return { ok: false, reason: "exception", error: String((err && err.message) || err) };
      }
    },
  });

  /* ---- 账号 / 用量 / 产品状态 / 模型目录 ----------------------------- */

  const runAccountEffect = async (kind, command) => {
    const ffi = ffiOf();
    if (!ffi || typeof ffi.executeHostEffects !== "function") {
      return { ok: false, refused: false, payload: {}, error: "runtime_unavailable" };
    }
    try {
      const results = await ffi.executeHostEffects([{ kind, command }], { sessionId: "account-panel" });
      const hit = (results || []).find((r) => r && r.kind === kind);
      let payload = {};
      try {
        payload = JSON.parse((hit && hit.stdout) || "{}");
      } catch (_) {
        payload = {};
      }
      return {
        ok: Boolean(hit && hit.ok),
        refused: Boolean(payload.refused),
        payload,
        error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
      };
    } catch (err) {
      return { ok: false, refused: false, payload: {}, error: String((err && err.message) || err) };
    }
  };

  methods.set("account.status", {
    write: false,
    run: () => runAccountEffect("account_status", "whoami"),
  });

  methods.set("account.signIn", {
    write: true,
    run: (label) => runAccountEffect("account_sign_in", String(label || "").trim().replace(/ /g, "+")),
  });

  /* 邮箱是**用户自己填的**，不走 effect：让模型去产生"设置邮箱"这种 intent，
     等于多开一条能被别人触发的路。 */
  methods.set("account.setEmail", {
    write: true,
    run: async (payload) => {
      try {
        const p = payload || {};
        return surface.accountSetEmail(String(p.label || "").trim(), String(p.email || "").trim());
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("account.signOut", {
    write: true,
    run: () => runAccountEffect("account_sign_out", "local"),
  });

  methods.set("account.switch", {
    write: true,
    run: (label) => runAccountEffect("account_switch", String(label || "").trim().replace(/ /g, "+")),
  });

  methods.set("usage.week", {
    write: false,
    run: async () => {
      try {
        return { ok: true, usage: surface.weekView() };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 产品状态：备案/审核门/OTA 都是"有没有配"的事实。服务端没有 app.isPackaged，
     也没有 updater —— 这两项如实回 false + residual，不冒充"已就绪"。 */
  methods.set("product.status", {
    write: false,
    run: async () => {
      let llm = null;
      const ffi = ffiOf();
      try {
        llm = ffi && typeof ffi.listLlmCatalog === "function" ? ffi.listLlmCatalog() : null;
      } catch (_) {
        llm = null;
      }
      const filingIcp = Boolean(String(process.env.BITBOT_ICP_FILING || "").trim());
      const filingAlgo = Boolean(String(process.env.BITBOT_ALGORITHM_FILING || "").trim());
      const moderation = process.env.BITBOT_CONTENT_MODERATION === "1";
      const otaFeed = Boolean(String(process.env.BITBOT_UPDATE_FEED_URL || "").trim());
      return {
        ok: true,
        desktop_first: false,
        mobile_deferred: false,
        mobile_ready: false,
        llm: llm && llm.active ? llm.active : null,
        filing: { icp: filingIcp, algorithm: filingAlgo, residual: !(filingIcp || filingAlgo) },
        content_moderation: { armed: moderation, residual: !moderation },
        ota: {
          feed_configured: otaFeed,
          updater_loaded: false,
          packaged: false,
          last_check: null,
          last_result: null,
          update_available: false,
          update_downloaded: false,
          error: null,
          residual: true,
        },
        pretend_complete: false,
      };
    },
  });

  methods.set("llm.models", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      const provider = String(p.provider || "").trim();
      const ffi = ffiOf();
      if (!ffi || typeof ffi.llmProviderModels !== "function") {
        return { ok: false, provider_id: provider, models: [], residual: "host_too_old" };
      }
      try {
        /* /v1/models 每家 OpenAI 兼容端点都有；force 是界面上的"刷新"，
           绕过 6 小时缓存。 */
        return await ffi.llmProviderModels(provider, { force: Boolean(p.force) });
      } catch (err) {
        return { ok: false, provider_id: provider, models: [], residual: String((err && err.message) || err) };
      }
    },
  });

  /* 界面上的「加一个 OpenAI 兼容端点 / 存 sampling / 测连通」三条写路径。
     以前只有主进程 ipc 有实现，管道这边是空的：preload 已经切到管道，
     于是点保存没反应 —— 面板看着能用，其实不落盘。这里补齐，实现仍只有一份（ffi）。 */
  methods.set("llm.upsertProvider", {
    write: true,
    run: async (payload) => {
      const ffi = ffiOf();
      if (!ffi || typeof ffi.upsertLlmProvider !== "function") return { ok: false, error: "host_too_old" };
      try {
        return ffi.upsertLlmProvider(payload || {});
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("llm.saveSampling", {
    write: true,
    run: async (payload) => {
      const ffi = ffiOf();
      if (!ffi || typeof ffi.saveLlmSampling !== "function") return { ok: false, error: "host_too_old" };
      try {
        return ffi.saveLlmSampling(payload || {});
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("llm.test", {
    write: false,
    run: async (payload) => {
      const ffi = ffiOf();
      if (!ffi || typeof ffi.testLlmConnection !== "function") return { ok: false, error: "host_too_old" };
      try {
        return await ffi.testLlmConnection(payload || {});
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("llm.catalog", {
    write: false,
    run: async () => {
      const ffi = ffiOf();
      try {
        if (ffi && typeof ffi.listLlmCatalog === "function") return ffi.listLlmCatalog();
        const cfg = resolveLlm();
        if (!cfg) return { ok: false, error: "runtime_unavailable", pretend_ready: false };
        return {
          ok: true,
          active: {
            provider_id: cfg.provider_id,
            label: cfg.label,
            model: cfg.model,
            key_configured: Boolean(cfg.key_configured),
          },
          providers: [],
          pretend_ready: false,
        };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), pretend_ready: false };
      }
    },
  });

  /* Runbooks：data/desktop/runbooks.json，给模板市场的「场景包」页用。 */
  methods.set("runbooks.list", {
    write: false,
    run: async () => {
      const roots = [];
      if (DATA_ROOT) roots.push(path.join(DATA_ROOT, "desktop", "runbooks.json"));
      if (typeof REPO_ROOT === "string" && REPO_ROOT) roots.push(path.join(REPO_ROOT, "data", "desktop", "runbooks.json"));
      roots.push(path.join(__dirname, "..", "..", "data", "desktop", "runbooks.json"));
      let file = "";
      for (const f of roots) {
        try {
          if (fs.existsSync(f)) { file = f; break; }
        } catch (_) { /* 换下一个 */ }
      }
      if (!file) return { ok: false, runbooks: [], error: "runbooks_missing" };
      try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        const list = Array.isArray(raw) ? raw : raw && raw.runbooks;
        return { ok: true, runbooks: Array.isArray(list) ? list : [], path: file };
      } catch (err) {
        return { ok: false, runbooks: [], error: String((err && err.message) || err) };
      }
    },
  });

  /* ---- Bot 提示词/交付契约 / 定时任务列表 / 工位 / 读文本 ------------- */

  methods.set("bots.setPrompt", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      try {
        const r = surface.updateBot({
          bot_id: p.bot_id,
          prompt: p.prompt === undefined ? undefined : p.prompt,
        });
        if (r && r.ok) hub.broadcast("bots-changed", {});
        return r;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), mode: "host_bot_update" };
      }
    },
  });

  methods.set("bots.setDeliverable", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      try {
        const r = surface.updateBot({
          bot_id: p.bot_id,
          deliverable: p.deliverable === undefined ? undefined : p.deliverable,
        });
        if (r && r.ok) hub.broadcast("bots-changed", {});
        return r;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), mode: "host_bot_update" };
      }
    },
  });

  methods.set("routines.list", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      const roomId = String(p.roomId || "");
      const ffi = ffiOf();
      if (!ffi || typeof ffi.listRoomRoutines !== "function") {
        return { ok: false, error: "runtime_unavailable", room_id: roomId, routines: [] };
      }
      try {
        return ffi.listRoomRoutines(roomId);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), room_id: roomId, routines: [] };
      }
    },
  });

  methods.set("agents.state", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      try {
        const botId = p.bot_id || p.botId;
        if (botId) {
          return { ok: true, mode: "agent_state_v1", state: agentState.loadState(dataRoot, botId) };
        }
        const states = agentState.listStates(dataRoot);
        return { ok: true, mode: "agent_state_v1", states, summary: agentState.summarizeStates(states) };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("agents.workspace", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      const botId = String(p.bot_id || p.botId || "").trim();
      if (!botId) return { ok: false, error: "bot_id_required" };
      try {
        if (p.rel || p.path) {
          return {
            ok: true,
            mode: "agent_workspace_v0",
            result: agentWorkspace.readFile(dataRoot, botId, p.workspace_id || p.workspaceId, p.rel || p.path),
          };
        }
        if (p.files === true) {
          return {
            ok: true,
            mode: "agent_workspace_v0",
            result: agentWorkspace.listFiles(dataRoot, botId, p.workspace_id || p.workspaceId),
          };
        }
        return { ok: true, mode: "agent_workspace_v0", workspaces: agentWorkspace.listWorkspaces(dataRoot, botId) };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 建团向导"从附件里读正文"：只读、限 512KB。这里**不**跟着桌面去信任任意
     路径 —— 允许的根只有数据根与仓库，越界一律拒。 */
  methods.set("file.readText", {
    write: false,
    run: async (opts) => {
      const raw = String((opts && opts.path) || "").trim();
      if (!raw) return { ok: false, error: "empty_path" };
      const abs = path.resolve(raw);
      const roots = [path.resolve(dataRoot), path.resolve(REPO_ROOT)];
      const inside = roots.some((r) => abs === r || abs.startsWith(r + path.sep));
      if (!inside) return { ok: false, error: "outside_allowed_root", path: abs };
      try {
        const st = require("fs").statSync(abs);
        if (!st.isFile()) return { ok: false, error: "not_a_file" };
        if (st.size > 512 * 1024) return { ok: false, error: "too_large", size: st.size };
        const text = require("fs").readFileSync(abs, "utf8");
        return { ok: true, text, bytes: Buffer.byteLength(text, "utf8") };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* ---- 网页取文 / DAG / 技能清单 / 渠道试连 --------------------------- */

  methods.set("webfetch", {
    write: false,
    run: async (opts) => {
      const url = String((opts && opts.url) || "").trim();
      if (!url) return { ok: false, reason: "empty_url" };
      /* 用户显式指的本地文件：从盘上读（不是"执行"），去掉标签再给正文。
         只允许数据根/仓库内，和 file.readText 同一条边界。 */
      if (/^file:\/\//i.test(url) || /^(?:\/|[A-Za-z]:\\)/.test(url)) {
        const fpath = path.resolve(url.replace(/^file:\/\//i, ""));
        const roots = [path.resolve(dataRoot), path.resolve(REPO_ROOT)];
        const inside = roots.some((r) => fpath === r || fpath.startsWith(r + path.sep));
        if (!inside) return { ok: false, reason: "outside_allowed_root", url };
        try {
          const raw = require("fs").readFileSync(fpath, "utf8");
          const text = stripHtmlToText(raw);
          if (!text) return { ok: false, reason: "empty_body", source: "file" };
          return { ok: true, text: text.slice(0, 60000), url, source: "file", http_status: 200 };
        } catch (err) {
          return { ok: false, reason: "read_failed", error: String((err && err.message) || err), source: "file" };
        }
      }
      const ffi = ffiOf();
      if (!ffi || typeof ffi.executeHostEffects !== "function") {
        return { ok: false, reason: "runtime_unavailable", url };
      }
      try {
        const results = await ffi.executeHostEffects([{ kind: "webfetch", command: url }], {
          sessionId: "webfetch-panel",
        });
        const hit = (results || []).find((r) => r && r.kind === "webfetch") || null;
        if (!hit || !hit.ok) {
          const wf = (hit && hit.webfetch) || {};
          return {
            ok: false,
            reason: (hit && hit.error) || "fetch_failed",
            url,
            source: "http",
            http_status: wf.http_status || null,
          };
        }
        return {
          ok: true,
          text: String(hit.stdout || "").slice(0, 60000),
          url,
          source: "http",
          http_status: (hit.webfetch && hit.webfetch.http_status) || 200,
        };
      } catch (err) {
        return { ok: false, reason: "exception", error: String((err && err.message) || err), url };
      }
    },
  });

  methods.set("dags", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const op = String(p.op || "list");
      const roomId = String(p.room_id || p.roomId || "");
      try {
        if (op === "list") return taskDag.listDags(dataRoot, roomId);
        if (op === "get") return taskDag.getDag(dataRoot, roomId, p.dag_id);
        if (op === "create") return taskDag.createDag(dataRoot, roomId, p);
        if (op === "start") return taskDag.startNode(dataRoot, roomId, p.dag_id, p.node_id);
        if (op === "complete") return taskDag.completeNode(dataRoot, roomId, p.dag_id, p.node_id, p);
        if (op === "retry") return taskDag.retryNode(dataRoot, roomId, p.dag_id, p.node_id);
        if (op === "events") return taskDag.readEvents(dataRoot, roomId, p);
        return { ok: false, error: "unknown_dag_op", op };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("skills.list", {
    write: false,
    run: async () => {
      const runner = getRunner();
      if (!runner || typeof runner.runTurn !== "function") {
        return { ok: false, skills: [], error: "runtime_unavailable" };
      }
      try {
        /* 走一条真内核回合（不是读一个静态清单）：list_skills 是 Host effect，
           服务端与桌面因此列的是同一批技能。 */
        const { resolveMachineId } = require("./machine_identity");
        const result = await runner.runTurn("list skills", {
          sessionId: "skills-pick",
          machineId: resolveMachineId({ kind: "desktop" }),
          machineKind: "desktop",
          channel: "",
          skipSession: true,
        });
        const hit = ((result && result.host_results) || []).find((h) => h && h.kind === "list_skills");
        if (!hit || !hit.ok) {
          return { ok: false, skills: [], error: (hit && hit.error) || "no list_skills host result" };
        }
        let payload = null;
        try {
          payload = JSON.parse(hit.stdout);
        } catch (_) {
          payload = null;
        }
        return { ok: true, skills: (payload && payload.skills) || [], raw: payload };
      } catch (err) {
        return { ok: false, skills: [], error: String((err && err.message) || err) };
      }
    },
  });

  /* 渠道试连：POST 开关没开就**不发**，如实回 residual；开了才真发一条，
     并且只有 host 回 live_* 才算 live —— 不假装"打通了"。 */
  methods.set("secrets.probeCnChannels", {
    write: false,
    run: async () => {
      const ffi = ffiOf();
      const probes = [
        { id: "dingtalk", post: "BITBOT_DINGTALK_POST", addr: "dingtalk:cid-probe", body: "Bit Bot 渠道试连 · 钉钉" },
        {
          id: "feishu",
          post: "BITBOT_FEISHU_POST",
          addr: `feishu:${String(process.env.BITBOT_FEISHU_CHAT_ID || "oc_probe").trim()}`,
          body: "Bit Bot 渠道试连 · 飞书",
        },
        {
          id: "wecom",
          post: "BITBOT_WECOM_POST",
          addr: `wecom:${String(process.env.BITBOT_WECOM_TOUSER || "BitBotProbe").trim()}`,
          body: "Bit Bot 渠道试连 · 企微",
        },
      ];
      const channels = [];
      for (const p of probes) {
        if (process.env[p.post] !== "1") {
          channels.push({
            connector: p.id,
            armed: false,
            live_ok: false,
            residual: `${p.post}!=1 — Settings→凭证 勾选 live`,
            pretend_live: false,
          });
          continue;
        }
        if (!ffi || typeof ffi.executeHostEffects !== "function") {
          channels.push({ connector: p.id, armed: true, live_ok: false, error: "runtime_unavailable", pretend_live: false });
          continue;
        }
        try {
          const results = await ffi.executeHostEffects(
            [{ kind: "channel_send", command: `${p.addr} :: ${p.body}` }],
            { sessionId: "cn-probe", approved: true },
          );
          const hit = (results || []).find((r) => r && r.kind === "channel_send") || null;
          const live =
            Boolean(hit && hit.ok) &&
            (hit.live_post === true || (hit.mode && String(hit.mode).startsWith("live")));
          channels.push({
            connector: p.id,
            armed: true,
            live_ok: live,
            mode: hit && hit.mode,
            error: (hit && hit.error) || (!hit ? "no channel_send result" : ""),
            pretend_live: false,
          });
        } catch (err) {
          channels.push({
            connector: p.id,
            armed: true,
            live_ok: false,
            error: String((err && err.message) || err),
            pretend_live: false,
          });
        }
      }
      const anyLive = channels.some((c) => c.live_ok);
      return {
        ok: anyLive,
        pretend_probe: false,
        any_live: anyLive,
        channels,
        inbound: { listening: false, residual: "not_started_in_runtime" },
      };
    },
  });

  /* ---- 重生成一条回答 / 在群里建定时任务 ----------------------------- */

  methods.set("messages.regenerate", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const sessionId = String(p.sessionId || sessions.activeId() || "").trim();
      const entryId = String(p.entryId || "").trim();
      if (!sessionId || !entryId) return { ok: false, error: "invalid_request" };
      const runner = getRunner();
      if (!runner || typeof runner.runTurn !== "function") {
        return { ok: false, error: "runtime_unavailable" };
      }
      const got = sessions.get(sessionId);
      if (!got || !got.ok || !got.session) return { ok: false, error: "session_not_found" };
      const msgs = Array.isArray(got.session.messages) ? got.session.messages : [];
      let idx = -1;
      for (let i = 0; i < msgs.length; i++) {
        if (msgs[i] && String(msgs[i].id) === entryId) {
          idx = i;
          break;
        }
      }
      if (idx < 0) return { ok: false, error: "message_not_found" };
      if (msgs[idx].role !== "assistant") return { ok: false, error: "not_assistant" };
      let prompt = "";
      for (let i = idx - 1; i >= 0; i--) {
        if (msgs[i] && msgs[i].role === "user") {
          prompt = String(msgs[i].text || "");
          break;
        }
      }
      if (!prompt) return { ok: false, error: "no_prompt" };

      const turnId = "rt-regen-" + Date.now().toString(36);
      const cancelState = { requested: false };
      let releaseCancel = () => {};
      const cancelPromise = new Promise((resolve) => {
        releaseCancel = () => {
          if (cancelState.requested) return;
          cancelState.requested = true;
          resolve();
        };
      });
      /* 先排队、真轮到自己了再删旧回答：被排在后面时不该提前动历史。 */
      const admitted = await turnQueue.begin({ id: turnId, sessionId, cancelState, release: releaseCancel });
      if (admitted && admitted.cancelled) return { ok: false, error: "turn_cancelled", turn_id: turnId };
      /* 先删后跑：把旧回答从历史里摘掉再生成新的，避免出现"两条回答"。
         删除要过写锁，回合本身不持锁（长活）。 */
      const rm = withDataLock(dataRoot, () => sessions.removeMessage(sessionId, entryId));
      if (!rm || rm.ok === false) {
        turnQueue.end(turnId);
        return { ok: false, error: (rm && rm.error) || "remove_failed" };
      }
      hub.broadcast("llm-stream", {
        phase: "start",
        session_id: sessionId,
        turn_id: turnId,
        user: prompt.slice(0, 200),
        queued_ms: Number((admitted && admitted.queued_ms) || 0),
      });
      try {
        const { resolveMachineId } = require("./machine_identity");
        const result = await runner.runTurn(prompt, {
          sessionId,
          machineId: resolveMachineId({ kind: "desktop" }),
          machineKind: "desktop",
          channel: "",
          turnId,
          skipSession: true,
          requestApproval: (req) => awaitApproval(req, turnId),
          onProgress: (ev) =>
            hub.broadcast(
              "turn-progress",
              Object.assign({}, ev, { session_id: String((ev && ev.session_id) || sessionId), turn_id: turnId }),
            ),
          onLoop: (line) => hub.broadcast("agent-step", { turn_id: turnId, line: String(line || "").slice(0, 4000) }),
          isCancelled: () => cancelState.requested,
          cancelPromise,
        });
        hub.broadcast("turn-done", { turn_id: turnId, ok: Boolean(result && result.ok), error: (result && result.error) || null });

        /* 只补 assistant 那几行：user 那条还在历史里，不该被写第二遍。 */
        try {
          const { storeRowsFromResult } = require("./transcript_rules");
          const { rows } = storeRowsFromResult(prompt, result);
          const assistantRows = rows.slice(1);
          const appended = withDataLock(dataRoot, () => sessions.appendMessages(sessionId, assistantRows));
          if (appended && appended.ok && appended.session) {
            const all = appended.session.messages || [];
            result.stored_ids = { assistant: all.slice(Math.max(0, all.length - assistantRows.length)).map((r) => r.id) };
          } else if (appended && appended.error) {
            result.store_error = String(appended.error);
          }
          hub.broadcast("sessions-changed", { session_id: sessionId });
        } catch (err) {
          result.store_error = String((err && err.message) || err);
        }
        return Object.assign({ ok: Boolean(result && result.ok), turn_id: turnId, regenerated: entryId }, result);
      } catch (err) {
        const msg = String((err && err.message) || err);
        hub.broadcast("turn-done", { turn_id: turnId, ok: false, error: msg });
        return { ok: false, turn_id: turnId, error: msg };
      } finally {
        turnQueue.end(turnId);
      }
    },
  });

  /* 群里"帮我建个定时任务"：内核回执是**乐观文案**，真值只认落盘 ——
     新增一行，或已有行的 updated_at 被这次写入推前。被拒时把 Host 写下的
     refuse 快照原因带回去，让界面说人话。 */
  methods.set("routines.op", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const text = String(p.text || "").trim();
      const roomId = String(p.roomId || "");
      if (!text) return { ok: false, error: "empty_request", reply: "" };
      if (!roomId) return { ok: false, error: "room_required", reply: "" };
      const startedAt = Date.now();
      const ffi = ffiOf();
      const runner = getRunner();
      if (!runner || typeof runner.runTurn !== "function" || !ffi) {
        return { ok: false, error: "runtime_unavailable", reply: "" };
      }
      let baseline = null;
      try {
        const pre = ffi.listRoomRoutines(roomId);
        baseline = new Map(((pre && pre.routines) || []).map((r) => [String(r.id || ""), String(r.updated_at || "")]));
      } catch (_) {
        baseline = null;
      }
      let turn;
      try {
        turn = await runner.runTurn(text, {
          botId: String(p.botId || ""),
          sessionId: String(p.sessionId || "room-" + roomId),
          roomId,
        });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), reply: "" };
      }
      const { PRODUCT_DEBUG_RE } = require("./transcript_rules");
      const msgs = turn && Array.isArray(turn.messages) ? turn.messages : [];
      const assistantText = msgs
        .filter((m) => m && m.role === "assistant" && !PRODUCT_DEBUG_RE.test(String(m.text || "")))
        .map((m) => String(m.text));
      const failed = turn && turn.ok === false;
      let stored = null;
      try {
        const listed = ffi.listRoomRoutines(roomId);
        const rowsNow = (listed && listed.routines) || [];
        if (baseline) {
          stored =
            rowsNow.find((r) => {
              const key = String((r && r.id) || "");
              if (!baseline.has(key)) return true;
              return String((r && r.updated_at) || "") !== String(baseline.get(key) || "");
            }) || null;
        }
        /* 读不到基线时不能用"有行"当证据 —— 那些行可能本来就在。 */
      } catch (_) {
        stored = null;
      }
      let refuseError = "";
      if (!stored && !failed) {
        try {
          const dir = path.join(dataRoot, "routines");
          const recent = require("fs")
            .readdirSync(dir)
            .filter((f) => /^refuse-.*\.json$/.test(f))
            .map((f) => ({ f, m: require("fs").statSync(path.join(dir, f)).mtimeMs }))
            .sort((a, b) => b.m - a.m)[0];
          if (recent && recent.m >= startedAt) {
            const j = JSON.parse(require("fs").readFileSync(path.join(dir, recent.f), "utf8"));
            refuseError = String((j && j.error) || "");
          }
        } catch (_) {
          /* 读不到 refuse 快照就只报 not_stored，不猜原因 */
        }
      }
      const reply = failed || !stored ? "" : assistantText.join("\n");
      hub.broadcast("routines-changed", { ok: true, room_id: roomId });
      return {
        ok: Boolean(stored),
        scheduled: Boolean(stored),
        reply,
        routine: stored || null,
        room_id: roomId,
        error: failed ? String((turn && turn.error) || "turn_failed") : stored ? null : refuseError || "not_stored",
      };
    },
  });

  /* 建团：把共享工位的骨架真正落到 data/workspace/<团队>/。
     目录名与内置模板的交付契约一致（01-inbox / 02-briefs / 03-drafts /
     04-review / 05-publish / 06-analysis）—— 建错名字，成员写文件时还得
     现造目录，人看目录树也分不清哪份是哪一棒。 */
  methods.set("team.createWorkspace", {
    write: true,
    run: async (opts) => {
      const o = opts || {};
      const title = String(o.title || "").trim();
      if (!title) return { ok: false, error: "empty_title" };
      const safe = (title.replace(/[\\/:*?"<>|]+/g, "_").trim() || "team").slice(0, 48);
      const root = path.join(dataRoot, "workspace", safe);
      const fs = require("fs");
      try {
        fs.mkdirSync(root, { recursive: true });
        const sub = ["00-profile", "01-inbox", "02-briefs", "03-drafts", "04-review", "05-publish", "06-analysis"];
        sub.forEach((d) => fs.mkdirSync(path.join(root, d), { recursive: true }));
        const voice = [
          "# 账号声音 / Voice",
          "",
          "> 由教程反推生成。把账号定位、语气、受众填进来，各角色据此交付。",
          "",
          "- 定位：",
          "- 受众：",
          "- 语气：",
          "- 禁忌：",
          "",
        ].join("\n");
        fs.writeFileSync(path.join(root, "00-profile", "voice.md"), voice, "utf8");
        if (o.rules) {
          fs.writeFileSync(
            path.join(root, "00-profile", "COLLAB-RULES.md"),
            "# 统一协作规则\n\n" + String(o.rules).trim() + "\n",
            "utf8",
          );
        }
        if (Array.isArray(o.roles) && o.roles.length) {
          const index = ["# 角色岗位 Prompt（由教程反推生成）", ""];
          for (const r of o.roles) {
            const name = String((r && r.name) || "").trim();
            const prompt = String((r && r.prompt) || (r && r.description) || "").trim();
            if (!name || !prompt) continue;
            const safeName = name.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 40) || "role";
            fs.writeFileSync(path.join(root, "00-profile", safeName + ".md"), "# " + name + "\n\n" + prompt + "\n", "utf8");
            index.push("- " + name + " → 00-profile/" + safeName + ".md");
          }
          if (index.length > 2) {
            fs.writeFileSync(path.join(root, "00-profile", "ROLES.md"), index.join("\n") + "\n", "utf8");
          }
        }
        hub.broadcast("rooms-changed", { reason: "team_workspace_created", room_id: null });
        return { ok: true, path: root, title: safe, dirs: sub };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* ---- 启动横幅 / 拒绝回执 / 放行重放 / 能力与记忆 / 隐私 / 录音 --------- */

  methods.set("boot", {
    write: false,
    run: async () => {
      const runner = getRunner();
      if (!runner || typeof runner.bootBanner !== "function") {
        return { ok: false, error: "runtime_unavailable" };
      }
      try {
        return await runner.bootBanner();
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("approvals.denyReceipt", {
    write: true,
    run: async (info) => {
      const i = info || {};
      try {
        return surface.denyApprovalReceipt({
          source: i.source || "chat",
          kind: String(i.kind || "chat_action"),
          command: String(i.command || ""),
        });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 「允许后重放」：必须有 grant 才放行，没有就 no_grant —— 不能因为客户端
     说"刚才批过了"就替它相信。computer_use 重放要和同一个 Bot 的锁同道。 */
  methods.set("approvals.runAllowed", {
    write: true,
    run: async (info) => {
      const i = info || {};
      const kind = String(i.kind || "");
      const command = String(i.command || "");
      const ALLOWABLE = ["shell", "channel_send", "mail_send", "mcp_call", "computer_use"];
      if (!ALLOWABLE.includes(kind)) return { ok: false, error: "kind_not_replayable" };
      const turnId = String(i.turn_id || i.turnId || "");
      const grant = approvalGate.consume(turnId, actionFromKind(kind, command));
      if (!grant) return { ok: false, error: "no_grant", granted: false };
      const ffi = ffiOf();
      if (!ffi || typeof ffi.executeHostEffects !== "function") {
        return { ok: false, error: "runtime_unavailable", granted: true };
      }
      try {
        const out = await ffi.executeHostEffects([{ kind, command }], {
          approved: true,
          botId: String(i.bot_id || "") || undefined,
        });
        const hr = Array.isArray(out) ? out[0] : null;
        return {
          ok: Boolean(hr && hr.ok),
          granted: true,
          error: (hr && hr.error) || (hr ? undefined : "no_host_result"),
          kind,
        };
      } catch (err) {
        return { ok: false, granted: true, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("botAbilities.get", {
    write: false,
    run: async (botId) => {
      const id = String((botId && botId.botId) || botId || "").trim();
      if (!id) return { ok: false, error: "empty bot id" };
      try {
        const view = botAbilities.publicConfig(dataRoot, id);
        return { ok: true, abilities: view || null };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("memory", {
    write: true,
    run: async (payload) => {
      const p = payload || {};
      const op = String(p.op || "list");
      const botId = String(p.bot_id || p.botId || "");
      try {
        if (op === "list") return agentMemory.listMemory(dataRoot, botId, p);
        if (op === "summary") return agentMemory.summarizeMemory(dataRoot, botId);
        if (op === "add") return agentMemory.addMemory(dataRoot, botId, p);
        if (op === "forget") return agentMemory.forgetMemory(dataRoot, botId, p.memory_id || p.id);
        if (op === "clear") return agentMemory.clearLayer(dataRoot, botId, p.layer);
        return { ok: false, error: "unknown_memory_op", op };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("privacy.status", {
    write: false,
    run: async () => {
      let account = {};
      try {
        const st = await runAccountEffect("account_status", "whoami");
        account = (st && st.payload && st.payload.active) || {};
      } catch (_) {
        account = {};
      }
      /* 本地 profile 没有 provider 背书的隐私声明，所以 privacy_verified
         保持未定义 —— 不编一个"已开启"。 */
      return computePrivacyStatus({ env: process.env, account });
    },
  });

  methods.set("voice.ingest", {
    write: true,
    run: async (payload) => {
      const b64 = String((payload && payload.wav_b64) || "");
      if (!b64) return { ok: false, error: "empty wav", residual: "empty_recording" };
      const fs = require("fs");
      try {
        const dir = path.join(dataRoot, "desktop", "voice");
        fs.mkdirSync(dir, { recursive: true });
        const wavPath = path.join(dir, "voice-" + Date.now().toString(36) + ".wav");
        fs.writeFileSync(wavPath, Buffer.from(b64, "base64"));
        return {
          ok: true,
          wav_path: wavPath,
          bytes: fs.statSync(wavPath).size,
          /* 沙箱里没有 STT：转写如实回 null，绝不编一段"听到的话"。 */
          transcript: null,
          residual: "no_stt",
          pretend_transcript: false,
        };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), residual: "voice_error" };
      }
    },
  });

  /* ---- 壳专属：如实说"要壳" ---------------------------------------- */

  methods.set("badge.set", {
    write: false,
    run: async () => ({
      ok: false,
      error: "needs_shell",
      residual: "os_badge_is_a_shell_capability",
    }),
  });

  methods.set("surface.read", {
    write: false,
    run: async (name) => {
      const n = String(name || "").trim();
      try {
        const payload = n === "sessions" ? sessions.list() : surface.listViews();
        // 桌面侧带 rev 做增量；服务端先只给全量，客户端按 mode:"full" 处理。
        return { ok: true, surface: n, rev: null, payload: Object.assign({}, payload, { mode: "full", surface: n }) };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("bots.detail", {
    write: false,
    run: async (botId) => {
      try {
        return surface.botDetail(String(botId || ""));
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("templates.list", {
    write: false,
    run: async () => {
      const runner = getRunner();
      if (!runner || !runner.ffi) {
        return { ok: false, templates: [], error: "runtime_unavailable", pretend_fetched: false };
      }
      try {
        const results = await runner.ffi.executeHostEffects(
          [{ kind: "bot_templates_list", command: "" }],
          { sessionId: "templates-panel" },
        );
        const hit = (results || []).find((r) => r && r.kind === "bot_templates_list");
        let payload = {};
        try {
          payload = JSON.parse((hit && hit.stdout) || "{}");
        } catch (_) {
          payload = {};
        }
        return {
          ok: Boolean(hit && hit.ok),
          templates: Array.isArray(payload.templates) ? payload.templates : [],
          count: payload.count != null ? payload.count : null,
          source: payload.source || null,
          error: hit && !hit.ok ? hit.error || "host_failed" : undefined,
          pretend_fetched: false,
        };
      } catch (err) {
        return { ok: false, templates: [], error: String((err && err.message) || err), pretend_fetched: false };
      }
    },
  });

  methods.set("templates.create", {
    write: true,
    run: write(async (opts) => {
      const o = opts || {};
      const tplId = String(o.templateId || "").trim();
      const name = String(o.name || "").trim();
      if (!tplId) return { ok: false, error: "empty template id", pretend_created: false };
      const runner = getRunner();
      if (!runner || !runner.ffi) {
        return { ok: false, error: "runtime_unavailable", pretend_created: false };
      }
      const enc = (v) => String(v || "").replace(/\s+/g, "+");
      const results = await runner.ffi.executeHostEffects(
        [{ kind: "bot_create_from_template", command: "template=" + enc(tplId) + " name=" + enc(name) }],
        { sessionId: "templates-panel" },
      );
      const hit = (results || []).find((r) => r && r.kind === "bot_create_from_template");
      let payload = {};
      try {
        payload = JSON.parse((hit && hit.stdout) || "{}");
      } catch (_) {
        payload = {};
      }
      return {
        ok: Boolean(hit && hit.ok && payload.ok !== false && !payload.refused),
        refused: payload.refused === true,
        error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
        bot: payload.bot || null,
        template_id: payload.template_id || tplId,
        pretend_created: false,
      };
    }),
  });

  methods.set("readArtifact", {
    write: false,
    run: async (artifactPath) => artifactIo.readArtifact(artifactPath),
  });

  methods.set("exportText", {
    write: true,
    run: (filename, content, mime) =>
      artifactIo.exportText(
        filename,
        content,
        mime,
        String(process.env.BITBOT_SAVE_ARTIFACT_DIR || "").trim() || path.join(DATA_ROOT, "downloads"),
      ),
  });

  methods.set("saveArtifact", {
    write: true,
    run: (artifactPath) => {
      /* 桌面这条弹系统保存框；服务端没有框，就落到一个**说得出**的目录，
         并把路径回给客户端（浏览器侧可以再拉一次 readArtifact 存下来）。
         不假装"保存成功"却不知道存哪了。 */
      const raw = String(artifactPath || "").trim();
      if (!raw) return { ok: false, error: "empty path" };
      const read = artifactIo.readArtifact(raw);
      if (!read.ok) return { ok: false, error: read.error, pretend_saved: false };
      try {
        const dir = String(process.env.BITBOT_SAVE_ARTIFACT_DIR || "").trim() || path.join(DATA_ROOT, "downloads");
        fs.mkdirSync(dir, { recursive: true });
        const dest = path.join(dir, path.basename(read.path));
        fs.copyFileSync(read.path, dest);
        return { ok: true, saved_path: dest, bytes: fs.statSync(read.path).size, headless: true, pretend_saved: false };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), pretend_saved: false };
      }
    },
  });

  /* ---- 设备令牌（只有 admin 能碰） ------------------------------------- */
  methods.set("runtime.devices.issue", {
    write: true,
    adminOnly: true,
    run: async (payload) => {
      try {
        const res = deviceStore.issue(payload || {});
        if (res && res.ok) hub.broadcast("settings-changed", { scope: "devices" });
        return res;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("runtime.devices.list", {
    write: false,
    adminOnly: true,
    run: async () => {
      try {
        return deviceStore.list();
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("runtime.devices.revoke", {
    write: true,
    adminOnly: true,
    run: async (id) => {
      try {
        const res = deviceStore.revoke(id);
        if (res && res.ok) hub.broadcast("settings-changed", { scope: "devices" });
        return res;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 手机端要「看这轮的产物」，桌面走的是一整个 artifacts op 分发（含 create /
     version / rollback）。服务端先只开读：list / get。写产物是桌面编排器的产物，
     没有编排就没有「谁在写第几版」的上下文，硬开写只会造出孤儿版本。 */
  /* 公众号内容线：写侧（建稿/审稿/发布）留在 Host 工具里，运行时不抢——发布
     不可回滚，必须由带着 AppID/Secret 与人工确认的那条路走。这里只开**读**，
     让手机/网页也能看到「稿子走到哪一段、审稿卡在哪、发出去效果如何」。
     以前这条线只在桌面和内核工具里，换个壳就看不见，等于没有。 */
  /* 公众号客户端跟桌面同一份凭证来源（data/desktop 的连接配置），
     干跑开关也照抄；没有 AppID/Secret 就返回 null，让 pipeline 如实说
     no_client，而不是拿一个空壳假装能发。 */
  const wechatMpClient = () => {
    try {
      const cfg = connections.resolvedWechat(dataRoot || DATA_ROOT, process.env);
      if (!cfg.appid || !cfg.secret) return null;
      const wxMpMod = require("./wechat_mp");
      return wxMpMod.createWechatMp({
        dataRoot: dataRoot || DATA_ROOT,
        env: Object.assign({}, process.env, {
          BITBOT_WX_MP_APPID: cfg.appid,
          BITBOT_WX_MP_SECRET: cfg.secret,
          BITBOT_WX_MP_DRY_RUN: cfg.dry_run ? "1" : "0",
          BITBOT_WX_MP_API_BASE: cfg.api_base,
        }),
      });
    } catch (_) {
      return null;
    }
  };

  const wechatPipeline = () => createWechatPipeline({ dataRoot: dataRoot || DATA_ROOT, mp: wechatMpClient() });

  const wechatRow = (p, a) => {
    const review = parseJsonLoose(p.readFileOr(a.id, "review.json", ""), null);
    const metrics = parseJsonLoose(p.readFileOr(a.id, "metrics.json", ""), { samples: [] });
    const samples = Array.isArray(metrics && metrics.samples) ? metrics.samples : [];
    const last = samples[samples.length - 1] || {};
    return {
      id: a.id,
      title: a.title || a.id,
      kind: a.kind || "",
      stage: a.stage,
      stage_cn: WECHAT_STAGE_CN[a.stage] || a.stage,
      created_at: a.created_at || "",
      updated_at: a.updated_at || "",
      review_ok: review ? Boolean(review.ok) : null,
      humanness: review && review.humanness ? Number(review.humanness.score) : null,
      blockers: review && Array.isArray(review.blockers) ? review.blockers.length : 0,
      warns: review && Array.isArray(review.warns) ? review.warns.length : 0,
      read: Number(last.read) || 0,
      share: Number(last.share) || 0,
      comment: Number(last.comment) || 0,
      new_followers: Number(last.new_followers) || 0,
      measured_at: last.at || "",
    };
  };

  methods.set("wechat.pipeline.list", {
    write: false,
    run: async () => {
      try {
        const p = wechatPipeline();
        const articles = p.listArticles().map((a) => wechatRow(p, a));
        const counts = {};
        for (const s of p.STAGES) counts[s] = 0;
        for (const a of articles) counts[a.stage] = (counts[a.stage] || 0) + 1;
        return {
          ok: true,
          total: articles.length,
          stages: p.STAGES.map((s) => ({ id: s, cn: WECHAT_STAGE_CN[s] || s })),
          counts,
          articles,
        };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), articles: [] };
      }
    },
  });

  methods.set("wechat.pipeline.funnel", {
    write: false,
    run: async (payload) => {
      const p0 = payload || {};
      try {
        const p = wechatPipeline();
        if (typeof p.funnel !== "function") return { ok: false, error: "runtime_unavailable", steps: [] };
        return p.funnel({ days: p0.days });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), steps: [] };
      }
    },
  });

  methods.set("wechat.pipeline.board", {
    write: false,
    run: async () => {
      try {
        const p = wechatPipeline();
        if (typeof p.statusBoard !== "function") {
          return { ok: false, error: "runtime_unavailable", headline: "", articles: [] };
        }
        return p.statusBoard();
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), headline: "", articles: [] };
      }
    },
  });

  methods.set("wechat.pipeline.get", {
    write: false,
    run: async (payload) => {
      /* IPC 侧（preload 的 invoke）可能把 id 直接当参数传进来，这里一律归一成对象 ——
         否则 p0.id 取不到，界面只看到 article_id_required。 */
      const p0 = (payload && typeof payload === "object") ? payload : { id: payload };
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      try {
        const p = wechatPipeline();
        const state = p.loadArticle(id);
        const draft = p.readFileOr(id, "draft.md", "");
        const html = p.readFileOr(id, "article.html", "");
        const review = parseJsonLoose(p.readFileOr(id, "review.json", ""), null);
        const metrics = parseJsonLoose(p.readFileOr(id, "metrics.json", ""), { samples: [] });
        const meta = parseJsonLoose(p.readFileOr(id, "meta.json", ""), {});
        /* 旧的审稿结论不是被抹掉，而是挪进 review-history/（改稿即作废）。
           这里把「有几份、最后一份什么时候」一起给壳，页面才说得清现状。 */
        let historyFiles = [];
        try {
          const hd = path.join(dataRoot || DATA_ROOT, "wechat-mp", "articles", id, "review-history");
          historyFiles = fs.readdirSync(hd).filter((n) => n.endsWith(".json"));
        } catch (_) { historyFiles = []; }
        let lastHist = null;
        if (historyFiles.length) {
          const sorted = historyFiles.slice().sort();
          lastHist = parseJsonLoose(p.readFileOr(id, "review-history/" + sorted[sorted.length - 1], ""), null);
        }
        return {
          ok: true,
          article: wechatRow(p, state),
          state,
          review,
          metrics,
          review_history: {
            count: historyFiles.length,
            last_at: lastHist && lastHist.at ? lastHist.at : "",
            last_ok: lastHist ? Boolean(lastHist.ok) : null,
            last_draft_sha1: lastHist && lastHist.draft_sha1 ? lastHist.draft_sha1 : "",
          },
          cover: {
            thumb_media_id: String(meta.thumb_media_id || ""),
            cards: Array.isArray(meta.cards) ? meta.cards.length : 0,
            cover_cards: (Array.isArray(meta.cards) ? meta.cards : []).filter((f) => /cover/i.test(path.basename(String(f)))).length,
          },
          draft: {
            chars: draft.replace(/\s/g, "").length,
            preview: draft.slice(0, 1200),
            /* 放行要绑定当前这一版：壳拿它回传，服务端再对一次。 */
            sha1: crypto.createHash("sha1").update(draft).digest("hex"),
          },
          html_bytes: html.length,
        };
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        return { ok: false, error: msg };
      }
    },
  });

  /* ---- 内容写侧：放行 / 推进 / 进草稿箱 --------------------------------
     三个动作都会改变稿子状态，所以全带 write:true（只读令牌做不了）。
     发布只到「公众号草稿箱」：群发（freepublish）没有在这个面上暴露。 */
  methods.set("wechat.pipeline.override", {
    write: true,
    run: async (payload) => {
      /* IPC 侧（preload 的 invoke）可能把 id 直接当参数传进来，这里一律归一成对象 ——
         否则 p0.id 取不到，界面只看到 article_id_required。 */
      const p0 = (payload && typeof payload === "object") ? payload : { id: payload };
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      const reason = String(p0.reason || "").trim();
      if (reason.length < 10) return { ok: false, error: "reason_required", hint: "请写清为什么可以发（至少 10 个字）" };
      try {
        const p = wechatPipeline();
        const r = p.overrideReview(id, {
          reason,
          draft_sha1: String(p0.draft_sha1 || ""),
          by: String(p0.by || "human"),
        });
        return r;
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        return { ok: false, error: msg };
      }
    },
  });

  methods.set("wechat.pipeline.advance", {
    write: true,
    run: async (payload) => {
      /* IPC 侧（preload 的 invoke）可能把 id 直接当参数传进来，这里一律归一成对象 ——
         否则 p0.id 取不到，界面只看到 article_id_required。 */
      const p0 = (payload && typeof payload === "object") ? payload : { id: payload };
      const id = String(p0.id || p0.article_id || "").trim();
      const stage = String(p0.stage || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      try {
        const p = wechatPipeline();
        if (!p.STAGES.includes(stage)) return { ok: false, error: "unknown_stage", stage };
        const state = p.loadArticle(id);
        const from = p.STAGES.indexOf(state.stage);
        const to = p.STAGES.indexOf(stage);
        /* 一次只推一步：跳阶段会让「审稿/排版」这些闸口形同虚设；
           往回退要走显式的返工入口，这里不做。 */
        if (to !== from + 1) {
          return {
            ok: false,
            error: to <= from ? "stage_not_forward" : "stage_skip",
            from: state.stage,
            stage,
            hint: to <= from ? "只能往前走一步；返工请从改稿重新开始" : "不能跳阶段：只能推进到下一个阶段",
          };
        }
        const next = p.advance(id, stage, String(p0.note || "手动推进"));
        return { ok: true, from: state.stage, stage, article: wechatRow(p, next) };
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        if (/审稿没通过/.test(msg)) return { ok: false, error: "review_blocked", hint: msg };
        if (/审稿后又改过/.test(msg)) return { ok: false, error: "stale_review", hint: msg };
        return { ok: false, error: msg };
      }
    },
  });

  methods.set("wechat.publish.draft", {
    write: true,
    run: async (payload) => {
      const p0 = payload || {};
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      /* 只进草稿箱也要显式确认：这一步会在公众号后台留下真草稿。 */
      if (p0.confirm !== true) {
        return { ok: false, error: "need_confirm", hint: "会真的写进公众号草稿箱：confirm: true 才执行" };
      }
      try {
        const p = wechatPipeline();
        const r = await p.publishDraft(id);
        if (!r || r.ok === false) {
          return {
            ok: false,
            error: (r && r.code) || "publish_failed",
            hint: (r && r.hint) || "",
            raw: r || null,
          };
        }
        return {
          ok: true,
          dry_run: Boolean(r.dry_run),
          media_id: r.media_id || "",
          mode: "draft",
          hint: r.dry_run ? "没有配置公众号凭证：这次是干跑，没有真的写草稿箱" : "已进草稿箱（未群发）",
        };
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        if (/还没排版/.test(msg)) return { ok: false, error: "not_designed", hint: msg };
        return { ok: false, error: msg };
      }
    },
  });

  methods.set("wechat.pipeline.metrics", {
    write: true,
    run: async (payload) => {
      const p0 = payload || {};
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      const num = (v) => {
        if (v === undefined || v === null || v === "") return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
      };
      /* 没填的项不写键、也不补 0：人只给了阅读数，账本就不该长出
         「在看 0 / 留言 0」——那是没人观察过的数（第 92 轮，D-067）。
         判据层（evaluate / weeklyReport）靠 sample.fields 分辨「填了 0」与「没填」。 */
      const metrics = { source: String(p0.source || "manual") };
      for (const k of ["read", "share", "comment", "new_followers"]) {
        const v = num(p0[k]);
        if (v !== null) metrics[k] = v;
      }
      if (metrics.read === undefined) return { ok: false, error: "read_required", hint: "至少填阅读数；其余可留空" };
      try {
        const p = wechatPipeline();
        const r = p.recordMetrics(id, metrics);
        return { ok: true, samples: r.samples, article: wechatRow(p, p.loadArticle(id)) };
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        return { ok: false, error: msg };
      }
    },
  });

  /* 人把「发出去的那条链接」粘进来（第 91 轮）：打开看一眼，标题 + 正文样本
     两处都对得上才记成已发并落 url。没验成如实回，不替人断言「发了」。
     阅读数抓不到（`read_num` 不在公开页 HTML 里，要签名 + cookie），别在这里假装能抓。 */
  methods.set("wechat.pipeline.link", {
    write: true,
    run: async (payload) => {
      const p0 = payload && typeof payload === "object" ? payload : {};
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      const text = String(p0.text || p0.url || "").trim();
      if (!text) return { ok: false, code: "no_url", hint: "先粘一条文章链接" };
      try {
        const link = require("./wechat_link");
        const pipe = wechatPipeline();
        const url = link.pickUrl(text);
        if (!url) return { ok: false, code: "no_url", hint: "没从这段话里看出链接（只认 mp.weixin.qq.com/s/…）" };
        const expect = pipe.linkExpect(id);
        const v = await link.verify(url, { expectSample: expect.sample });
        if (!v.ok) return Object.assign({ ok: false, id }, v);
        const titleSame = link.sameTitle(expect.title, v.title);
        const r = pipe.recordLink(id, {
          url: v.url,
          url_title: v.title,
          url_biz: v.biz,
          url_mid: v.mid,
          url_idx: v.idx,
          sample_found: v.sample_found,
          title_same: titleSame,
          at: v.at,
        });
        return Object.assign({}, r, {
          ok: Boolean(r && r.ok),
          local_title: expect.title,
          url_title: v.title,
          bytes: v.bytes,
          board: r && r.ok ? pipe.statusBoard() : null,
        });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 人在公众号后台点完发表之后的那一下：不调微信接口，只把「人确认已发」落账并进 track。
     未认证号 freepublish 恒 48001，群发只能人点 —— 这一步就是人闸的回执。 */
  methods.set("wechat.pipeline.attest", {
    write: true,
    run: async (payload) => {
      const p0 = payload || {};
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      try {
        const p = wechatPipeline();
        const r = p.attestPublished(id, { by: String(p0.by || "human"), note: String(p0.note || "") });
        if (!r.ok) return r;
        return Object.assign({}, r, { article: wechatRow(p, p.loadArticle(id)), board: p.statusBoard() });
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        return { ok: false, error: msg };
      }
    },
  });

  methods.set("wechat.cover.upload", {
    write: true,
    run: async (payload) => {
      const p0 = payload || {};
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      try {
        const p = wechatPipeline();
        p.loadArticle(id);
        const articleDir = path.join(dataRoot || DATA_ROOT, "wechat-mp", "articles", id);
        const cardsDir = path.join(articleDir, "cards");
        const metaFile = path.join(articleDir, "meta.json");
        const meta = parseJsonLoose(p.readFileOr(id, "meta.json", ""), {});
        const cards = (Array.isArray(meta.cards) ? meta.cards : []).map((f) => path.basename(String(f)));
        /* 只允许传这篇自己的卡片目录里的文件：不让客户端拿任意路径去上传。 */
        const wanted = String(p0.file || "").trim();
        const coverName = wanted
          ? path.basename(wanted)
          : cards.filter((n) => /cover/i.test(n)).sort().pop() || "";
        if (!coverName || !/^[\w.\-\u4e00-\u9fa5]+\.(png|jpg|jpeg)$/i.test(coverName)) {
          return { ok: false, error: "no_cover", hint: "这篇还没有封面卡片：先在桌面拍一张 cover 图" };
        }
        const filePath = path.join(cardsDir, coverName);
        if (!fs.existsSync(filePath)) {
          return { ok: false, error: "cover_not_found", hint: "卡片目录里没有这张图：" + coverName };
        }
        const mp = wechatMpClient();
        if (!mp) return { ok: false, error: "no_credentials", hint: "AppID / AppSecret 还没填全" };
        const r = await mp.addMaterialImage(filePath, coverName);
        if (!r.ok) return { ok: false, error: r.code || "upload_failed", hint: r.hint || "", raw: r };
        if (r.media_id) {
          const next = Object.assign({}, meta, { thumb_media_id: r.media_id, updated_at: new Date().toISOString() });
          fs.mkdirSync(articleDir, { recursive: true });
          fs.writeFileSync(metaFile, JSON.stringify(next, null, 2));
          return { ok: true, media_id: r.media_id, url: r.url || "", file: filePath };
        }
        return {
          ok: true,
          dry_run: true,
          file: filePath,
          hint: "干跑：没有产生 media_id；发布时会用占位封面干跑，不会真的进草稿箱",
        };
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        return { ok: false, error: msg };
      }
    },
  });

  /* ---- 选题池：选题会不产出「灵感」，只产出能立稿的三条 ---------------
     池子回答「值不值得写」：一手证据、类型、是否未实测，排序只看这三件。
     立稿才建目录，且一条选题只立一次 —— 重复点不能长出两篇同名稿。 */
  const TOPIC_KINDS = ["实测", "结果拆解", "判断复盘"];

  methods.set("wechat.topics.list", {
    write: false,
    run: async (payload) => {
      const p0 = payload || {};
      try {
        const rows = wechatPipeline().rankTopics();
        const list = rows.map((t) => Object.assign({}, t, {
          promoted: Boolean(t.article_id),
          why: (t.ranked && t.ranked.why) || [],
          ready: Boolean(t.ranked && t.ranked.ready),
        }));
        const open = list.filter((t) => !t.promoted);
        return {
          ok: true,
          topics: p0.include_promoted ? list : open,
          count: open.length,
          ready: open.filter((t) => t.ready).length,
        };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), topics: [] };
      }
    },
  });

  methods.set("wechat.topics.add", {
    write: true,
    run: async (payload) => {
      const p0 = payload || {};
      const title = String(p0.title || "").trim();
      if (title.length < 2) return { ok: false, error: "title_required", hint: "标题至少 2 个字" };
      if (title.length > 80) return { ok: false, error: "title_too_long" };
      const kind = String(p0.kind || "").trim();
      if (kind && !TOPIC_KINDS.includes(kind)) return { ok: false, error: "kind_invalid", allowed: TOPIC_KINDS };
      try {
        const p = wechatPipeline();
        const norm = (x) => String(x || "").replace(/\s+/g, "").toLowerCase();
        const dup = p.rankTopics().find((t) => norm(t.title) === norm(title));
        if (dup) return { ok: true, duplicate: true, topic: dup };
        const topic = p.addTopic({
          title,
          kind,
          evidence: Boolean(p0.evidence),
          untested: Boolean(p0.untested),
          heat: Math.max(0, Number(p0.heat) || 0),
          hook: String(p0.hook || "").trim().slice(0, 200),
          note: String(p0.note || "").trim().slice(0, 300),
        });
        return { ok: true, topic };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("wechat.topics.promote", {
    write: true,
    run: async (payload) => {
      const p0 = payload || {};
      const id = String(p0.id || p0.topic_id || "").trim();
      if (!id) return { ok: false, error: "topic_id_required" };
      /* 产线闸（第 87 轮）：这条路径和 `wx.js new` 一样会建新稿，
         积压到上限又一篇没发时同样该停手；要写就显式 force。 */
      const pipe = wechatPipeline();
      const gate = pipe.wipGate();
      if (gate.frozen && p0.force !== true) {
        const wip = require("./wechat_wip");
        return {
          ok: false,
          error: "wip_frozen",
          gate,
          do_now: wip.lineOf(gate, {}),
          exits: gate.exits,
        };
      }
      try {
        const r = pipe.promoteTopic(id, { title: p0.title });
        return Object.assign({ ok: true }, r);
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这个选题/.test(msg)) return { ok: false, error: "topic_not_found", id };
        if (/今天已经有同标题的稿/.test(msg)) return { ok: false, error: "article_exists", hint: msg };
        return { ok: false, error: msg };
      }
    },
  });

  /* ---- 目标：Bot 驱动的那条主线 ---------------------------------------
     目标不是 prompt：有「怎么算完成」、截止、预算、下一步和证据。
     没有证据的「做完了」只能 blocked，不能 done —— 这是目标与复读机的区别。 */
  const goalStore = () => createGoalStore({ dataRoot: dataRoot || DATA_ROOT });

  methods.set("goals.list", {
    write: false,
    run: async (payload) => {
      const p0 = payload || {};
      try {
        const r = goalStore().list({
          state: p0.state ? String(p0.state) : "",
          owner_bot: p0.owner_bot ? String(p0.owner_bot) : "",
          include_done: p0.include_done !== false,
        });
        return Object.assign({ ok: true }, r);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), goals: [] };
      }
    },
  });

  methods.set("goals.set", {
    write: true,
    run: async (payload) => {
      const p0 = payload || {};
      try {
        const store = goalStore();
        const id = String(p0.id || "").trim();
        if (id) {
          const r = store.update(id, {
            title: p0.title,
            success: p0.success,
            due: p0.due,
            owner_bot: p0.owner_bot,
            next_action: p0.next_action,
            metric: p0.metric,
            target: p0.target,
            budget: p0.budget,
          });
          return r;
        }
        return store.add({
          title: p0.title,
          success: p0.success,
          due: p0.due,
          owner_bot: p0.owner_bot,
          next_action: p0.next_action,
          metric: p0.metric,
          target: p0.target,
          budget: p0.budget,
        });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("goals.step", {
    write: true,
    run: async (payload) => {
      const p0 = payload || {};
      const id = String(p0.id || p0.goal_id || "").trim();
      if (!id) return { ok: false, error: "goal_id_required" };
      try {
        return goalStore().step(id, {
          evidence: p0.evidence,
          next_action: p0.next_action,
          state: p0.state,
          blocker: p0.blocker,
          current: p0.current,
          by: p0.by,
        });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  methods.set("wechat.weekly", {
    write: false,
    run: async (payload) => {
      const p0 = payload || {};
      try {
        const p = wechatPipeline();
        const report = p.weeklyReport({
          from: p0.from || undefined,
          to: p0.to || undefined,
          extra_constraints: signalConstraint(),
        });
        return Object.assign({ ok: true }, report);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 低粉爆款的信号库：只读列表 + 手工录入 / 删除。倍率 = 阅读/粉丝，
     低于 1 的"爆款"直接拒收——宁缺毋滥，不然选题会被噪声带跑。 */
  const signalStore = () => createSignalStore({ dataRoot: dataRoot || DATA_ROOT });

  /* 对标信号进周复盘：只进一条，且只谈「拆钩子」，不谈「照着写」。
     信号库没数据时返回空数组，报告保持原样。 */
  const signalConstraint = () => {
    try {
      const top = signalStore().list({ limit: 1 }).signals[0];
      if (!top) return [];
      const feats = titleFeatures(top.title);
      return ["对标 ×" + top.ratio + "「" + (top.title || top.account) + "」：先拆它的标题钩子（"
        + (feats.length ? feats.join("、") : "开头第一句") + "），下一批只借结构，不复用题材。"];
    } catch (_) {
      return [];
    }
  };

  methods.set("wechat.signals.list", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      try {
        const r = signalStore().list({ limit: p.limit });
        return Object.assign({ ok: true }, r);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), signals: [] };
      }
    },
  });

  methods.set("wechat.signals.brief", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      try {
        const r = signalStore().brief({ limit: p.limit });
        return Object.assign({ ok: true }, r);
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), markdown: "" };
      }
    },
  });

  methods.set("wechat.signals.ingest", {
    write: true,
    run: write((payload) => signalStore().add(payload || {})),
  });

  methods.set("wechat.signals.remove", {
    write: true,
    run: write((payload) => {
      const p = payload || {};
      return signalStore().remove(p.id || p.signal_id);
    }),
  });

  /* 卡片是内容线唯一的「货物」：PNG 已经在桌面端拍好了，这里负责清点与打包，
     不在服务端重画（离屏截图要 Electron，云端没有就是没有，不假装出了图）。 */
  const wechatCardsOf = (p, id) => {
    const dir = path.join(dataRoot || DATA_ROOT, "wechat-mp", "articles", id, "cards");
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { return []; }
    return names
      .filter((n) => /\.png$/i.test(n))
      .map((n) => {
        const file = path.join(dir, n);
        let st = null;
        try { st = fs.statSync(file); } catch (_) { st = null; }
        return { name: n, path: file, bytes: st ? st.size : 0, mtime: st ? st.mtime.toISOString() : "" };
      })
      .filter((x) => x.bytes > 0)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  };

  methods.set("wechat.cards.list", {
    write: false,
    run: async (payload) => {
      const p0 = payload || {};
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      try {
        const p = wechatPipeline();
        const state = p.loadArticle(id);
        const files = wechatCardsOf(p, id).map((f) => ({ name: f.name, bytes: f.bytes, mtime: f.mtime }));
        return { ok: true, id, title: state.title || id, total: files.length, files };
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        return { ok: false, error: msg };
      }
    },
  });

  methods.set("wechat.cards.export", {
    write: false,
    run: async (payload) => {
      const p0 = payload || {};
      const id = String(p0.id || p0.article_id || "").trim();
      if (!id) return { ok: false, error: "article_id_required" };
      if (!validArticleId(id)) return { ok: false, error: "invalid_article_id" };
      try {
        const p = wechatPipeline();
        const state = p.loadArticle(id);
        const files = wechatCardsOf(p, id);
        if (!files.length) {
          return { ok: false, error: "no_cards", id, hint: "这篇还没出图：先让「公众号配图」跑一次 card 动作" };
        }
        const draft = p.readFileOr(id, "draft.md", "");
        const entries = files.map((f) => ({ name: "cards/" + f.name, data: fs.readFileSync(f.path), mtime: new Date(f.mtime || Date.now()) }));
        entries.push({ name: "copy.md", data: draft || "（这篇还没有 draft.md）" });
        entries.push({
          name: "publish-checklist.md",
          data: [
            "# " + (state.title || id),
            "",
            "- 稿件 id：" + id,
            "- 阶段：" + (WECHAT_STAGE_CN[state.stage] || state.stage),
            "- 更新：" + (state.updated_at || ""),
            "- 卡片：" + files.length + " 张（" + files.map((f) => f.name).join("、") + "）",
            "",
            "> 发布不在手机上做：走桌面/工具里带 AppID 与人工确认的那条路。",
            "",
          ].join("\n"),
        });
        const totalBytes = entries.reduce((n, e) => n + Buffer.byteLength(String(e.data)), 0);
        if (totalBytes > 30 * 1024 * 1024) {
          return { ok: false, error: "export_too_large", bytes: totalBytes, hint: "单篇素材超过 30MB，先在桌面端删掉旧版卡片" };
        }
        const zip = createZip(entries);
        return {
          ok: true,
          id,
          filename: id + "-素材包.zip",
          count: files.length,
          bytes: zip.length,
          base64: zip.toString("base64"),
        };
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (/没有这篇/.test(msg)) return { ok: false, error: "article_not_found", id };
        return { ok: false, error: msg };
      }
    },
  });

  methods.set("artifacts.list", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      const roomId = String(p.room_id || p.roomId || "").trim();
      if (!roomId) return { ok: false, error: "room_id_required" };
      try {
        const g = require("./artifact_graph");
        const artifacts = g.listArtifacts(DATA_ROOT, roomId);
        return { ok: true, room_id: roomId, artifacts, summary: g.summarizeArtifacts(artifacts) };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 所有群的产物一次拿回来。手机端以前是「先列群、再逐群 artifacts.list」——
     8 个群就是 8 次往返，手机上每次半秒起，打开产物页要转好几秒；而且先后顺序
     取决于群顺序，最新那份常常压在下面。这里一次扫完、按时间倒序、带分页。 */
  methods.set("artifacts.listAll", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      const limit = Math.min(Math.max(Number(p.limit) || 40, 1), 200);
      const offset = Math.max(Number(p.offset) || 0, 0);
      try {
        const g = require("./artifact_graph");
        const st = surface.roomsStoreStatus();
        const store = (st && st.rooms) || {};
        const rooms = Array.isArray(store) ? store : store.rooms || [];
        const rows = [];
        for (const r of rooms) {
          if (!r || !r.id) continue;
          for (const a of g.listArtifacts(DATA_ROOT, r.id)) {
            const versions = Array.isArray(a.versions) ? a.versions : [];
            const last = versions[versions.length - 1] || {};
            rows.push({
              room_id: r.id,
              room_title: r.title || r.id,
              artifact_id: a.artifact_id,
              title: a.title || a.artifact_id,
              type: a.type || "",
              at: a.updated_at || last.at || "",
              current_version: a.current_version || versions.length || 0,
              version_count: versions.length,
              review: (a.review && a.review.state) || "",
            });
          }
        }
        rows.sort((x, y) => String(y.at).localeCompare(String(x.at)));
        return {
          ok: true,
          total: rows.length,
          limit,
          offset,
          has_more: rows.length > offset + limit,
          artifacts: rows.slice(offset, offset + limit),
        };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), artifacts: [] };
      }
    },
  });

  methods.set("artifacts.get", {
    write: false,
    run: async (payload) => {
      const p = payload || {};
      const roomId = String(p.room_id || p.roomId || "").trim();
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!roomId || !artifactId) return { ok: false, error: "room_and_artifact_required" };
      try {
        const g = require("./artifact_graph");
        const artifact = g.getArtifact(DATA_ROOT, roomId, artifactId);
        return artifact ? { ok: true, artifact } : { ok: false, error: "artifact_not_found" };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  /* 评审是一次真回合：reviewer 先读 artifact 的**当前版本**（代码类交付物还要先
     复制一份只读快照到自己的工位），再产出结构化评审，并把结论同步回任务图。
     与群扇出同理，几十秒量级，不进文件锁 —— 锁住它会把整个数据根的写全排在后面；
     写 artifact 由 surface 自己的原子写兜底。
     缺 room / artifact / reviewer 一律如实拒绝，不默认挑一个 bot 冒充评审。 */
  /* 人对自己产物的表态：通过 / 打回（打回必须写一句为什么）。
     bot 的评审走 artifacts.reviewByBot，是另一条路 —— 这里不冒充模型判断，
     只是把人做的决定落进同一份 review 字段，桌面端看到的也是这一份。 */
  methods.set("artifacts.review", {
    write: true,
    run: write(async (payload) => {
      const p = payload || {};
      const roomId = String(p.room_id || p.roomId || "").trim();
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      const decision = String(p.decision || p.state || "").trim().toLowerCase();
      const note = String(p.note || p.reason || "").trim();
      if (!roomId || !artifactId) return { ok: false, error: "room_and_artifact_required" };
      if (!/^(approve|approved|block|blocked)$/.test(decision)) return { ok: false, error: "review_decision_required" };
      const state = decision === "approve" || decision === "approved" ? "approved" : "blocked";
      if (state === "blocked" && !note) return { ok: false, error: "review_note_required" };
      try {
        const g = require("./artifact_graph");
        const res = g.reviewArtifact(DATA_ROOT, roomId, artifactId, {
          state,
          reviewer: String(p.reviewer || "human").slice(0, 120),
          at: new Date().toISOString(),
          /* 打回的理由就是"拦住它的原因"：写成 blocking，别的壳读到的也是它。 */
          blocking: state === "blocked" ? [note] : [],
          suggestions: state === "approved" && note ? [note] : [],
        });
        if (res && res.ok) {
          hub.broadcast("room-updated", { room_id: roomId, reason: "artifact_review" });
          hub.broadcast("rooms-changed", roomsPayload());
        }
        return res;
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    }),
  });

  /* 把一份产物"贴到群里"：产物本身不动，只是在目标群的转录里留一条引用
     （kind: artifact，带 artifact_id 与来源群）。手机上看到好东西想直接甩给
     某个群，不必先回电脑复制粘贴。 */
  methods.set("artifacts.share", {
    write: true,
    run: write(async (payload) => {
      const p = payload || {};
      const roomId = String(p.room_id || p.roomId || "").trim();
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      const targetId = String(p.target_room_id || p.targetRoomId || roomId).trim();
      if (!roomId || !artifactId) return { ok: false, error: "room_and_artifact_required" };
      if (!targetId) return { ok: false, error: "target_room_required" };
      try {
        const g = require("./artifact_graph");
        const a = g.getArtifact(DATA_ROOT, roomId, artifactId);
        if (!a) return { ok: false, error: "artifact_not_found" };
        const st = surface.roomsStoreStatus();
        if (!st || !st.ok) return { ok: false, error: "rooms_store_unreadable" };
        const store = st.rooms || {};
        const list = Array.isArray(store) ? store : Array.isArray(store.rooms) ? store.rooms : [];
        const target = list.find((r) => r && r.id === targetId);
        if (!target) return { ok: false, error: "room_not_found", target_room_id: targetId };
        const note = String(p.note || "").trim().slice(0, 400);
        const text = "📄 " + String(a.title || artifactId) + "（第 " + (a.current_version || 1) + " 版）" + (note ? "\n" + note : "");
        const app = surface.appendRoomTranscript(targetId, {
          kind: "artifact",
          room_id: targetId,
          speaker: "room",
          text,
          artifact_id: a.artifact_id,
          source_room_id: roomId,
          at: new Date().toISOString(),
        });
        if (app && app.ok === false) return { ok: false, error: app.error || "share_failed" };
        hub.broadcast("room-updated", { room_id: targetId, reason: "artifact_shared" });
        hub.broadcast("rooms-changed", roomsPayload());
        return { ok: true, shared: true, artifact_id: a.artifact_id, target_room_id: targetId, target_room_title: target.title || targetId };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    }),
  });

  methods.set("artifacts.reviewByBot", {
    write: true,
    run: async (payload) => {
      const stack = getRoomStack();
      if (!stack) return { ok: false, error: "room_stack_unavailable" };
      const p = payload || {};
      const res = await surface.reviewArtifactByBot(p, { runResponderTurn: stack.runtime.runResponderTurn });
      if (res && res.ok && res.artifact) {
        hub.broadcast("room-updated", { room_id: String(p.room_id || p.roomId || ""), reason: "artifact_review" });
      }
      return res;
    },
  });

  return methods;
}

/* ---- HTTP ----------------------------------------------------------- */

function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a || ""), "utf8");
  const y = Buffer.from(String(b || ""), "utf8");
  if (x.length !== y.length) return false;
  try {
    return crypto.timingSafeEqual(x, y);
  } catch (_) {
    return false;
  }
}

/* 两个角色：
   - admin：启动时那把 BITBOT_RUNTIME_TOKEN，能签发/吊销设备、能调一切；
   - device：runtime_devices 签出的 bbd_ 令牌，只有被授予的作用域。
   设备令牌**不能**变成 admin —— 没有任何「升级」入口，只能重新签发。 */
const deviceStore = createDeviceStore({ file: path.join(DATA_ROOT, "runtime", "devices.json") });

function authOf(req) {
  if (ALLOW_ANON && !TOKEN) return { ok: true, role: "admin", device: null };
  const header = String(req.headers.authorization || "");
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m) return { ok: false, role: "", device: null };
  const raw = m[1].trim();
  if (TOKEN && timingSafeEqual(raw, TOKEN)) return { ok: true, role: "admin", device: null };
  let dev = null;
  try { dev = deviceStore.findByToken(raw); } catch (_) { dev = null; }
  if (dev) return { ok: true, role: "device", device: dev };
  return { ok: false, role: "", device: null };
}

/* ---- 一次性 SSE 票据 -------------------------------------------------
 * EventSource 不能带请求头，凭证只能进 URL；URL 会进历史、进反代日志、进 Referer。
 * 票据把「长期凭证进 URL」换成「一次性、几十秒的票进 URL」：用一次就作废，
 * 被截下来也已经没用。
 * -------------------------------------------------------------------- */
const SSE_TICKET_DEFAULT_MS = Number(process.env.BITBOT_SSE_TICKET_TTL_MS || 60000);
const SSE_TICKET_MIN_MS = 1000;
const SSE_TICKET_MAX_MS = 300000;
const sseTickets = new Map();

function issueSseTicket(who, ttlMs) {
  const asked = Number(ttlMs);
  const ms = Number.isFinite(asked) && asked > 0
    ? Math.min(SSE_TICKET_MAX_MS, Math.max(SSE_TICKET_MIN_MS, Math.round(asked)))
    : SSE_TICKET_DEFAULT_MS;
  const ticket = "bbt_" + crypto.randomBytes(18).toString("hex");
  sseTickets.set(ticket, {
    role: (who && who.role) || "device",
    device: (who && who.device) || null,
    expiresAt: Date.now() + ms,
  });
  const timer = setTimeout(() => sseTickets.delete(ticket), ms);
  if (timer && typeof timer.unref === "function") timer.unref();
  return { ticket, expires_in_ms: ms, expires_at: new Date(Date.now() + ms).toISOString() };
}

/* 只认一次：取出来就删，过期的当没有。 */
function consumeSseTicket(raw) {
  const t = String(raw || "").trim();
  if (!t) return null;
  const hit = sseTickets.get(t);
  if (!hit) return null;
  sseTickets.delete(t);
  if (hit.expiresAt < Date.now()) return null;
  return hit;
}

function authorized(req) {
  return authOf(req).ok;
}

/* 鉴权失败的限速：只绑回环时它没什么用，一旦挂了反代就是唯一挡爆破的东西。
   口径：同一来源 60s 内错 20 次就锁 60s，回 429；**带对 token 的请求永远不受影响**
   —— 反代后面所有用户共用一个来源 IP，不能让一个人的爆破把其他人一起锁死。 */
const AUTH_FAIL_WINDOW_MS = Number(process.env.BITBOT_RUNTIME_AUTH_WINDOW_MS || 60000);
const AUTH_FAIL_MAX = Number(process.env.BITBOT_RUNTIME_AUTH_FAIL_MAX || 20);
const AUTH_LOCK_MS = Number(process.env.BITBOT_RUNTIME_AUTH_LOCK_MS || 60000);
const authFails = new Map();

function clientIp(req) {
  const raw = String((req.socket && req.socket.remoteAddress) || "");
  return raw.replace(/^::ffff:/, "") || "unknown";
}

function authLockRemaining(ip) {
  const rec = authFails.get(ip);
  if (!rec) return 0;
  const now = Date.now();
  if (rec.lockedUntil > now) return rec.lockedUntil - now;
  if (rec.lockedUntil || now - rec.firstAt > AUTH_FAIL_WINDOW_MS) {
    authFails.delete(ip);
    return 0;
  }
  return 0;
}

function noteAuthFail(ip) {
  const now = Date.now();
  let rec = authFails.get(ip);
  if (!rec || now - rec.firstAt > AUTH_FAIL_WINDOW_MS) rec = { count: 0, firstAt: now, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= AUTH_FAIL_MAX) rec.lockedUntil = now + AUTH_LOCK_MS;
  authFails.set(ip, rec);
  if (authFails.size > 1024) authFails.clear();
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const HUB_HEARTBEAT_MS = Number(process.env.BITBOT_RUNTIME_HEARTBEAT_MS || 15000);
const APPROVAL_TIMEOUT_MS = Number(process.env.BITBOT_RUNTIME_APPROVAL_TIMEOUT_MS || 120000);

/* 事件总线。三件事必须做对，否则手机端/薄壳会出现「明明发生了，界面没动」：
   1. 每一帧带 id（单调递增 seq）—— EventSource 重连时会自动带 Last-Event-ID；
   2. 留一个环形缓冲，重连时把断线期间漏掉的帧补发；
   3. 连接数有上限，否则一个泄漏的页面把 fd 吃完，服务看着还活着但不干活。 */
const EVENT_RING_SIZE = Number(process.env.BITBOT_RUNTIME_EVENT_RING || 200);
const MAX_STREAMS = Number(process.env.BITBOT_RUNTIME_MAX_STREAMS || 32);

function createHub(opts = {}) {
  const clients = new Set();
  const ringSize = Number(opts.ringSize || EVENT_RING_SIZE);
  const maxClients = Number(opts.maxClients || MAX_STREAMS);
  const ring = [];
  let seq = 0;

  const writeTo = (res, text) => {
    try {
      res.write(text);
      return true;
    } catch (_) {
      clients.delete(res);
      return false;
    }
  };

  const hub = {
    add(res, { lastId } = {}) {
      clients.add(res);
      res.on("close", () => clients.delete(res));
      /* 断线补偿：只补客户端真的缺的那几帧，不重放整个历史。 */
      const want = String(lastId == null ? "" : lastId).trim();
      if (want && /^\d+$/.test(want)) {
        const from = Number(want);
        for (const item of ring) if (item.seq > from) writeTo(res, item.frame);
      }
      return true;
    },
    isFull: () => clients.size >= maxClients,
    maxClients: () => maxClients,
    size: () => clients.size,
    seq: () => seq,
    broadcast(name, payload) {
      seq += 1;
      const text = `id: ${seq}\nevent: ${name}\ndata: ${JSON.stringify(payload == null ? {} : payload)}\n\n`;
      ring.push({ seq, frame: text });
      if (ring.length > ringSize) ring.splice(0, ring.length - ringSize);
      for (const res of clients) writeTo(res, text);
    },
  };
  const timer = setInterval(() => {
    for (const res of clients) {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch (_) {
        clients.delete(res);
      }
    }
  }, HUB_HEARTBEAT_MS);
  timer.unref();
  hub.stop = () => clearInterval(timer);
  return hub;
}

function createRuntimeServer(opts = {}) {
  const stores = opts.stores || loadStores();
  const hub = opts.hub || createHub();
  let runner = null;

  /* 内核与 Host FFI 是懒加载的：只读客户端不该为了一列群名去 spawn 内核。
     FFI 的流式回调也只在这里装一次 —— 装两遍会让同一段 token 推两次。 */
  function getRunner() {
    if (runner) return runner;
    try {
      const { createTurnRunner } = require("./run_moon_turn");
      runner = createTurnRunner(REPO_ROOT, { dataRoot: DATA_ROOT });
      if (runner.ffi && typeof runner.ffi.setLlmStreamHandler === "function") {
        runner.ffi.setLlmStreamHandler((chunk) => hub.broadcast("llm-stream", chunk));
      }
      return runner;
    } catch (err) {
      process.stderr.write(`[runtime] 内核装载失败：${(err && err.message) || err}\n`);
      runner = null;
      return null;
    }
  }

  /* 群栈：与桌面同一份 room_runtime / room_dispatch / room_turns。
     只在这里拼装（依赖注入），业务逻辑一行不抄。 */
  let roomStack = null;
  function getRoomStack() {
    if (roomStack) return roomStack;
    const runner = getRunner();
    if (!runner) return null;
    try {
      const { createRoomRuntime, roomSafeText } = require("./room_runtime");
      const { createRoomTurns } = require("./room_turns");
      const { buildRoomContextForSurface } = require("./room_context");
      const { dispatchRoomTurn } = require("./room_dispatch");
      const secretProtocol = require("../desktop/secret_protocol");
      const { resolveMachineId } = require("./machine_identity");

      const safe = (raw) => roomSafeText(raw, secretProtocol);
      const machineId = resolveMachineId({ kind: "desktop" });
      const buildContext = (roomId, botId, ctx, task) =>
        buildRoomContextForSurface(stores.surface, roomId, botId, ctx, task, {
          sanitize: safe,
          env: process.env,
        });

      const runtime = createRoomRuntime({
        runTurn: (text, ctx) => runner.runTurn(text, ctx),
        surface: stores.surface,
        dataRoot: DATA_ROOT,
        secretProtocol,
        machineKind: "desktop",
        machineId,
        onProgress: (row) => hub.broadcast("room-turn-progress", row),
        onBotActivity: () => hub.broadcast("bots-changed", {}),
      });

      const turns = createRoomTurns({
        runTurn: (text, ctx) => runner.runTurn(text, ctx),
        surface: stores.surface,
        machineKind: "desktop",
        machineId,
        buildRoomContext: buildContext,
        safeText: safe,
        env: process.env,
      });

      const ffi = runner.ffi;
      // 「改向 ⇒ 立刻重跑」这种不显式传 deps 的路径也要拿得到 runner，
      // 否则转录里多一条 replanned 却没有人重跑 —— 那是界面在说谎。
      stores.surface.setRoomRuntimeDeps({
        runResponderTurn: runtime.runResponderTurn,
        resetStageFetchBudget: () => {
          try {
            if (ffi && typeof ffi.resetStageFetchBudget === "function") ffi.resetStageFetchBudget();
          } catch (_) {
            /* 清额度失败不影响这一棒 */
          }
        },
        setStageMaterialProvided: (v, why) => {
          try {
            if (ffi && typeof ffi.setStageMaterialProvided === "function") return ffi.setStageMaterialProvided(v, why);
          } catch (_) {
            /* 设置失败不影响这一棒 */
          }
          return false;
        },
        setStageFetchMax: (n, why) => {
          try {
            if (ffi && typeof ffi.setStageFetchMax === "function") return ffi.setStageFetchMax(n, why);
          } catch (_) {
            /* 设置失败不影响这一棒 */
          }
          return -1;
        },
        selectResponders: runtime.selectResponders,
        verifyLinks: (urls) => {
          if (!ffi || typeof ffi.verifyLinkReachability !== "function") return Promise.resolve([]);
          return ffi.verifyLinkReachability(urls, { timeoutMs: 9000, concurrency: 3, max: 12 });
        },
        prepareMaterials: (input) => {
          if (!ffi || typeof ffi.prepareResearchMaterials !== "function") {
            return Promise.resolve({ ok: false, reason: "prepare_materials_unavailable", candidates: [], skipped: 0 });
          }
          return ffi.prepareResearchMaterials(input);
        },
      });

      roomStack = { runtime, turns, dispatchRoomTurn, machineId, safe };
      return roomStack;
    } catch (err) {
      process.stderr.write(`[runtime] 群栈装配失败：${(err && err.message) || err}\n`);
      return null;
    }
  }

  const { createArtifactIo } = require("./artifact_io");
  const artifactIo = createArtifactIo({ repoRoot: REPO_ROOT, dataRoot: DATA_ROOT });
  const methods = buildMethods({ ...stores, hub, getRunner, getRoomStack, artifactIo, dataRoot: DATA_ROOT });  const startedAt = Date.now();
  let issueDeskHandler = null;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;

    /* 需求台（D-031）：把 issue 闭环挂到产品自己的 origin 下，页面与接口同一个源。
       这页能建单、能关单，等于 GitHub 的写权限 —— 只对本机与管理员开，
       部署到公网时默认关着（403，不静默降级成只读）。 */
    if (p === "/issue-desk" || p.startsWith("/issue-desk/")) {
      const addr = String((req.socket && req.socket.remoteAddress) || "");
      const loop = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
      const who = authOf(req);
      if (!loop && !(who.ok && who.role === "admin")) {
        return sendJson(res, 403, { ok: false, error: "issue_desk_local_only" });
      }
      if (p === "/issue-desk") {
        // 页面里的 api/* 是相对路径，必须以 / 结尾才对得上
        res.writeHead(302, { location: "/issue-desk/" });
        return res.end();
      }
      if (!issueDeskHandler) {
        const desk = require(path.join(REPO_ROOT, "scripts", "issue_desk.js"));
        issueDeskHandler = desk.makeDeskHandler({
          htmlPath: path.join(__dirname, "..", "web", "issue.html"),
          mount: "/issue-desk",
        }).handler;
        /* 巡检跟页面一起醒：进程活着就每 3 分钟扫一次 bot:queued，
           接单 + 落施工单；关单仍旧只认证，不在这条自动线上。 */
        process.env.BITBOT_PATROL_LOG_DIR = process.env.BITBOT_PATROL_LOG_DIR
          || path.join(DATA_ROOT, "desktop", "patrol");
        desk.startPatrol({ round: "runtime" });
      }
      return issueDeskHandler(req, res);
    }

    if (p === "/healthz" && (req.method === "GET" || req.method === "HEAD")) {
      // 健康检查不鉴权：systemd / 探针要能在没有 token 的情况下判活。
      // 只回计数与版本，不回任何业务数据；**路径与 pid 只给 admin**
      // —— 探针不需要知道 data_root 在哪，反代后面这些是要被扫的。
      const who = authOf(req);
      const verbose = who.ok && who.role === "admin";
      const body = {
        ok: true,
        schema: 1,
        uptime_ms: Date.now() - startedAt,
        methods: methods.size,
        auth: TOKEN ? "bearer" : "anon",
        devices: (() => { try { return deviceStore.list().devices.filter((d) => !d.revoked).length; } catch (_) { return null; } })(),
        sse_clients: hub.size(),
        events_seq: hub.seq(),
      };
      if (verbose) {
        body.pid = process.pid;
        body.data_root = DATA_ROOT;
      }
      return sendJson(res, 200, body);
    }

    /* 导航单源：两个浏览器薄壳都从这里取目的地清单，不在各自的 HTML 里
       再抄一份标签/顺序/图标。它是静态常量，不含任何用户数据。 */
    if (p === "/nav.js" && (req.method === "GET" || req.method === "HEAD")) {
      try {
        const js = fs.readFileSync(path.join(__dirname, "nav.js"));
        res.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "content-length": js.length,
          "cache-control": "no-cache",
          "x-content-type-options": "nosniff",
        });
        return res.end(req.method === "HEAD" ? undefined : js);
      } catch (err) {
        return sendJson(res, 404, { ok: false, error: "nav_missing" });
      }
    }

    /* 浏览器薄壳：同一个 origin 下有页面，就不需要 CORS，也不需要把 token 编进
       URL（页面自己让用户粘，存 sessionStorage）。这里只发静态文件，不带任何
       业务数据；/rpc 该验的 token 一个都不能少。 */
    if ((p === "/" || p === "/index.html" || p === "/app") && (req.method === "GET" || req.method === "HEAD")) {
      try {
        const html = fs.readFileSync(path.join(__dirname, "..", "web", "index.html"));
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": SHELL_CSP,
        });
        return res.end(req.method === "HEAD" ? undefined : html);
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: "shell_missing" });
      }
    }

    /* 手机端：任务优先的一页（会话 / 群 / 待批 / 产物），同一个 /rpc + /events。
       它不是桌面界面的缩小版，也不是第二套接口 —— 换的是布局，不是契约。 */
    if ((p === "/m" || p === "/mobile") && (req.method === "GET" || req.method === "HEAD")) {
      try {
        const html = fs.readFileSync(path.join(__dirname, "..", "web", "mobile.html"));
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": SHELL_CSP,
        });
        return res.end(req.method === "HEAD" ? undefined : html);
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: "mobile_shell_missing" });
      }
    }

    /* PWA 件：manifest / 图标 / service worker。只认这三类固定路径，不做目录遍历
       —— 手机「添加到主屏幕」要的正是这四样。 */
    {
      const PWA_FILES = {
        "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json; charset=utf-8"],
        "/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
        "/icons/icon-192.png": ["icons/icon-192.png", "image/png"],
        "/icons/icon-512.png": ["icons/icon-512.png", "image/png"],
        "/icons/apple-touch-icon.png": ["icons/apple-touch-icon.png", "image/png"],
      };
      const hit = PWA_FILES[p];
      if (hit && (req.method === "GET" || req.method === "HEAD")) {
        try {
          const buf = fs.readFileSync(path.join(__dirname, "..", "web", hit[0]));
          res.writeHead(200, {
            "content-type": hit[1],
            "content-length": buf.length,
            "cache-control": p === "/sw.js" ? "no-cache" : "public, max-age=86400",
            "x-content-type-options": "nosniff",
            "service-worker-allowed": "/",
          });
          return res.end(req.method === "HEAD" ? undefined : buf);
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: "pwa_asset_missing", asset: p });
        }
      }
    }

    if (p === "/events" && req.method === "GET") {
      /* EventSource 不能带 header → 凭证只能进 URL。现在优先用一次性票据
         （?ticket=，用一次作废）；?token= 是旧路径，默认不再接受，只有显式
         设了 BITBOT_EVENTS_ALLOW_TOKEN=1 才放行（排障时临时开）。 */
      const ip = clientIp(req);
      const ticket = String(url.searchParams.get("ticket") || "");
      const qToken = String(url.searchParams.get("token") || url.searchParams.get("access_token") || "");
      const allowQueryToken = String(process.env.BITBOT_EVENTS_ALLOW_TOKEN || "") === "1";
      let authed = authOf(req).ok;
      if (!authed && ticket) {
        const used = consumeSseTicket(ticket);
        authed = Boolean(used);
      }
      if (!authed && allowQueryToken && qToken) {
        authed = Boolean(TOKEN && timingSafeEqual(qToken, TOKEN)) ||
          Boolean((() => { try { return deviceStore.findByToken(qToken); } catch (_) { return null; } })());
      }
      if (!authed) {
        noteAuthFail(ip);
        const wait = authLockRemaining(ip);
        if (wait) return sendJson(res, 429, { ok: false, error: "too_many_auth_failures", retry_after_ms: wait });
        return sendJson(res, 401, { ok: false, error: "unauthorized" });
      }
      if (hub.isFull()) {
        return sendJson(res, 503, { ok: false, error: "too_many_streams", max: hub.maxClients() });
      }
      /* 断线补偿：EventSource 重连时自己带 Last-Event-ID，老客户端则用 ?last_id=。 */
      const lastId = String(req.headers["last-event-id"] || url.searchParams.get("last_id") || "");
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ schema: 1, pid: process.pid, seq: hub.seq() })}\n\n`);
      hub.add(res, { lastId });
      return;
    }

    if (p === "/methods" && req.method === "GET") {
      const who = authOf(req);
      if (!who.ok) {
        noteAuthFail(clientIp(req));
        const wait = authLockRemaining(clientIp(req));
        if (wait) return sendJson(res, 429, { ok: false, error: "too_many_auth_failures", retry_after_ms: wait });
        return sendJson(res, 401, { ok: false, error: "unauthorized" });
      }
      /* 方法清单是给运维看的（也暴露了写方法名单），设备令牌不给。 */
      if (who.role !== "admin") return sendJson(res, 403, { ok: false, error: "admin_only" });
      return sendJson(res, 200, {
        ok: true,
        methods: [...methods.entries()].map(([name, m]) => ({ name, write: Boolean(m.write) })),
      });
    }

    if (p === "/rpc" && req.method === "POST") {
      const who = authOf(req);
      if (!who.ok) {
        const ip = clientIp(req);
        noteAuthFail(ip);
        const wait = authLockRemaining(ip);
        if (wait) return sendJson(res, 429, { ok: false, error: "too_many_auth_failures", retry_after_ms: wait });
        return sendJson(res, 401, { ok: false, error: "unauthorized" });
      }
      let payload = null;
      try {
        payload = JSON.parse(await readBody(req));
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: String((err && err.message) || err) });
      }
      const method = String((payload && payload.method) || "");
      const args = Array.isArray(payload && payload.args) ? payload.args : [];
      const hit = methods.get(method);
      if (!hit) {
        return sendJson(res, 404, { ok: false, error: "unknown_method", method });
      }
      /* 作用域是服务端判的，不看前端传了什么：没 write 就是不能写。 */
      if (who.role !== "admin") {
        if (hit.adminOnly) {
          return sendJson(res, 403, { ok: false, error: "admin_only", method });
        }
        const scopes = (who.device && who.device.scopes) || [];
        if (hit.write && !scopes.includes("write")) {
          return sendJson(res, 403, { ok: false, error: "scope_denied", method, need: "write" });
        }
      }
      try {
        const result = await hit.run(...args);
        return sendJson(res, 200, { ok: true, method, result });
      } catch (err) {
        // 异常要说出口，不吞成空结果 —— 这正是这一轮在修的那类问题。
        return sendJson(res, 200, {
          ok: false,
          method,
          error: String((err && err.message) || err),
        });
      }
    }

    return sendJson(res, 404, { ok: false, error: "not_found", path: p });
  });

  /* 回合是长活：桌面那条 invoke 没有 HTTP 的 300s 上限，这里也不能有，
     否则一条长回合会被传输层掐断，还看起来很像是内核挂掉。 */
  server.requestTimeout = 0;
  server.headersTimeout = 60000;

  return {
    server,
    methods,
    stores,
    hub,
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(PORT, HOST, () => {
          server.removeListener("error", reject);
          resolve({ host: HOST, port: PORT });
        });
      });
    },
    close() {
      hub.stop();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

module.exports = { createRuntimeServer, createHub, loadStores, DATA_ROOT, REPO_ROOT };

if (require.main === module) {
  if (!TOKEN && !ALLOW_ANON) {
    process.stderr.write(
      "[runtime] 拒绝启动：BITBOT_RUNTIME_TOKEN 未设置。\n" +
        "  生成一把：export BITBOT_RUNTIME_TOKEN=$(openssl rand -hex 32)\n" +
        "  本机调试可显式放开：BITBOT_RUNTIME_ALLOW_ANON=1\n",
    );
    process.exit(2);
  }
  const app = createRuntimeServer();
  app
    .listen()
    .then(({ host, port }) => {
      process.stderr.write(
        `[runtime] listening http://${host}:${port}  data=${DATA_ROOT}  methods=${app.methods.size}\n`,
      );
    })
    .catch((err) => {
      process.stderr.write(`[runtime] 启动失败：${(err && err.message) || err}\n`);
      process.exit(1);
    });

  const stop = () => {
    app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
