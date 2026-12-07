"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");
/* 运行时管线（阶段 3）：只在 BITBOT_RUNTIME_URL/TOKEN 都在时才活。
   没配就 enabled=false，界面继续走 IPC —— 不偷偷连默认地址。 */
const { createRuntimeClient } = require("../shared/runtime_client");
const runtimeClient = createRuntimeClient({});

contextBridge.exposeInMainWorld("bitbot", {
  boot: () => ipcRenderer.invoke("bitbot:boot"),
  turn: (text, opts) => ipcRenderer.invoke("bitbot:turn", text, opts || {}),
  cancelTurn: () => ipcRenderer.invoke("bitbot:turn:cancel"),
  readArtifact: (artifactPath) =>
    ipcRenderer.invoke("bitbot:readArtifact", artifactPath),
  openArtifact: (artifactPath) =>
    ipcRenderer.invoke("bitbot:openArtifact", artifactPath),
  saveArtifact: (artifactPath) =>
    ipcRenderer.invoke("bitbot:saveArtifact", artifactPath),
  exportText: (filename, content, mime) =>
    ipcRenderer.invoke("bitbot:exportText", filename, content, mime),
  // KP-07 · 「整份重画」专用的取数入口：回包带 rev，并把这个窗口的基线换成
  // 它画上去的这一份。普通读（sessions.list / bots.list）口径一字不变。
  surface: {
    read: (name) => ipcRenderer.invoke("bitbot:surface:read", name),
  },
  sessions: {
    list: () => ipcRenderer.invoke("bitbot:sessions:list"),
    get: (id) => ipcRenderer.invoke("bitbot:sessions:get", id),
    create: (title) => ipcRenderer.invoke("bitbot:sessions:create", title),
    setActive: (id) => ipcRenderer.invoke("bitbot:sessions:setActive", id),
    // GP-102: append value-free rows (secret placeholders carry a handle only).
    append: (id, messages) => ipcRenderer.invoke("bitbot:sessions:append", id, messages || []),
    rename: (id, title) => ipcRenderer.invoke("bitbot:sessions:rename", id, title),
    delete: (id) => ipcRenderer.invoke("bitbot:sessions:delete", id),
    // GP-M31 (§5.1 消息反应): toggle a reaction on a stored message.
    react: (sessionId, messageId, emoji, on) =>
      ipcRenderer.invoke("bitbot:sessions:react", { session_id: sessionId, message_id: messageId, emoji, on: on !== false }),
  },
  // Replica C3: regenerate an assistant reply (atomic replace-in-place).
  messages: {
    regenerate: (payload) => ipcRenderer.invoke("bitbot:msg:regenerate", payload || {}),
    // Grok 真机的「删除这条消息」：只删当前会话的某一条，store 走 removeMessage。
    delete: (payload) => ipcRenderer.invoke("bitbot:msg:delete", payload || {}),
  },
  // Wave G — Grok desktop parity (docs/grok-desktop-parity/ipc-contract.md §4).
  bots: {
    list: () => ipcRenderer.invoke("bitbot:bots:list"),
    op: (payload) => ipcRenderer.invoke("bitbot:bots:op", payload),
    // GP-122: OS image picker; returns {path, data_url} for the Edit Profile dialog.
    pickAvatar: () => ipcRenderer.invoke("bitbot:bots:pickAvatar"),
    // G-22: Bot settings rail (profile + real counts) and §4.6 per-Bot notify.
    detail: (id) => ipcRenderer.invoke("bitbot:bots:detail", id),
    notify: (botId, on) => ipcRenderer.invoke("bitbot:bots:notify", { bot_id: botId, on: on !== false }),
    // G-28: 分组是展示偏好，Host 存储直写（不走 kernel 意图链）。
    setGroup: (botId, group) => ipcRenderer.invoke("bitbot:bots:setGroup", { bot_id: botId, group }),
    setDeliverable: (botId, deliverable) =>
      ipcRenderer.invoke("bitbot:bots:setDeliverable", { bot_id: botId, deliverable }),
    /* 岗位 prompt（批次 5）：模板角色的完整职责写进成员记录，
       成员回合时它会进发给模型的 prompt。 */
    setPrompt: (botId, prompt) =>
      ipcRenderer.invoke("bitbot:bots:setPrompt", { bot_id: botId, prompt }),
  },
  settings: {
    get: () => ipcRenderer.invoke("bitbot:settings:get"),
    set: (patch) => ipcRenderer.invoke("bitbot:settings:set", patch),
  },
  // 麦克风：问宿主一遍 TCC 真实状态（not-determined 时才会弹系统授权框），
  // 并允许把用户送到「系统设置 → 隐私与安全性 → 麦克风」。渲染端不猜状态。
  media: {
    mic: () => ipcRenderer.invoke("bitbot:media:mic"),
    micSettings: () => ipcRenderer.invoke("bitbot:media:micSettings"),
  },
  attachments: {
    pick: (existing) => ipcRenderer.invoke("bitbot:attachments:pick", { existing: existing || 0 }),
    // GP-11: paste / drag-drop carry File objects only in the renderer; the
    // real path is resolved here with webUtils (Electron 32+ removed
    // file.path under contextIsolation) before the Host validates & stages.
    stagePaths: (files, existing = 0) => {
      const paths = (files || []).map((f) => {
        try {
          return webUtils.getPathForFile(f);
        } catch (_) {
          return "";
        }
      });
      return ipcRenderer.invoke("bitbot:attachments:stage", { paths, existing });
    },
    // GP-M30: pre-send preview for the composer chips (real bytes, read-only).
    preview: (p) => ipcRenderer.invoke("bitbot:attachments:preview", { path: p }),
    // 已经有真实磁盘路径的附件（截图落地的那一张）走同一条校验通道：
    // 数量 / 大小 / 真图片头都还在 Host 侧判，渲染层不自己放行。
    attachPaths: (paths, existing = 0) =>
      ipcRenderer.invoke("bitbot:attachments:stage", { paths: paths || [], existing }),
  },
  // 输入框的相机键：Host 藏窗口 → 系统抓屏 → 回来当附件。
  screenshot: {
    capture: (opts) => ipcRenderer.invoke("bitbot:screenshot:capture", opts || {}),
  },
  skills: {
    list: () => ipcRenderer.invoke("bitbot:skills:list"),
  },
  memory: {
    list: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "list" }, payload || {})),
    summary: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "summary" }, payload || {})),
    add: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "add" }, payload || {})),
    forget: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "forget" }, payload || {})),
    clear: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "clear" }, payload || {})),
  },
  dags: {
    list: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "list" }, payload || {})),
    get: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "get" }, payload || {})),
    create: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "create" }, payload || {})),
    start: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "start" }, payload || {})),
    complete: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "complete" }, payload || {})),
    retry: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "retry" }, payload || {})),
    events: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "events" }, payload || {})),
  },
  plugins: {
    list: (opts) => ipcRenderer.invoke("bitbot:plugins:list", opts || {}),
    op: (payload) => ipcRenderer.invoke("bitbot:plugins:op", payload),
    toolToggle: (payload) => ipcRenderer.invoke("bitbot:plugins:toolToggle", payload),
    // 本地插件包（manifest v1）与上面的 MCP 应用市场是两套东西：
    // 一个装本机目录、按权限授权；一个连接远端 MCP。不要共用 list。
    manifest: {
      list: () => ipcRenderer.invoke("bitbot:plugins", { op: "list" }),
      install: (payload) => ipcRenderer.invoke("bitbot:plugins", Object.assign({ op: "install" }, payload || {})),
      grant: (payload) => ipcRenderer.invoke("bitbot:plugins", Object.assign({ op: "grant" }, payload || {})),
      enable: (payload) => ipcRenderer.invoke("bitbot:plugins", Object.assign({ op: "enable" }, payload || {})),
      disable: (payload) => ipcRenderer.invoke("bitbot:plugins", Object.assign({ op: "disable" }, payload || {})),
      uninstall: (payload) => ipcRenderer.invoke("bitbot:plugins", Object.assign({ op: "uninstall" }, payload || {})),
      pick: () => ipcRenderer.invoke("bitbot:plugins:pick"),
    },
  },
  // GitHub 研发闭环：状态 / 仓库 / 提 issue（自动建群在 Host 侧完成）。
  github: {
    status: () => ipcRenderer.invoke("bitbot:github:status"),
    repos: (opts) => ipcRenderer.invoke("bitbot:github:repos", opts || {}),
    createIssue: (payload) => ipcRenderer.invoke("bitbot:github:createIssue", payload || {}),
    createPR: (payload) => ipcRenderer.invoke("bitbot:github:createPR", payload || {}),
  },
  // Wave M14 — Account panel (GP-74, local profile only).
  account: {
    status: () => ipcRenderer.invoke("bitbot:account:status"),
    signIn: (label) => ipcRenderer.invoke("bitbot:account:signIn", label),
    signOut: () => ipcRenderer.invoke("bitbot:account:signOut"),
    // 「我的邮箱」:本地 profile 的收件地址(定时任务外发时用它)。
    setEmail: (label, email) => ipcRenderer.invoke("bitbot:account:setEmail", { label, email }),
    switchTo: (label) => ipcRenderer.invoke("bitbot:account:switch", label),
  },
  // Wave M10 — Bot template catalog (GP-02).
  templates: {
    list: () => ipcRenderer.invoke("bitbot:templates:list"),
    create: (payload) => ipcRenderer.invoke("bitbot:templates:create", payload || {}),
  },
  approvals: {
    rule: (patch) => ipcRenderer.invoke("bitbot:approvals:rule", patch),
    listRules: () => ipcRenderer.invoke("bitbot:approvals:listRules"),
    removeRule: (pattern) => ipcRenderer.invoke("bitbot:approvals:removeRule", pattern),
    match: (info) => ipcRenderer.invoke("bitbot:approvals:match", info),
    listPending: () => ipcRenderer.invoke("bitbot:approvals:listPending"),
    decide: (id, decision) => ipcRenderer.invoke("bitbot:approvals:decide", id, decision),
    denyReceipt: (info) => ipcRenderer.invoke("bitbot:approvals:denyReceipt", info),
    runAllowed: (info) => ipcRenderer.invoke("bitbot:approvals:runAllowed", info),
  },
  answerLoopApproval: (info) => ipcRenderer.invoke("bitbot:loop-approval:answer", info || {}),
  computer: {
    frame: (opts) => ipcRenderer.invoke("bitbot:computer:frame", opts || {}),
    takeover: (opts) => ipcRenderer.invoke("bitbot:computer:takeover", opts),
    state: () => ipcRenderer.invoke("bitbot:computer:state"),
  },
  // Task 实体(B-8 批 4):跨会话的任务状态。
  tasks: {
    list: () => ipcRenderer.invoke("bitbot:tasks:list"),
  },
  // Action Graph v0：只读动作账本（谁、在哪个房间、做了什么、结果如何）。
  activity: {
    list: (payload) => ipcRenderer.invoke("bitbot:activity:list", payload || {}),
  },
  // AgentState v0：Bot 当前态。单查传 bot_id，批量不传。
  agents: {
    state: (payload) => ipcRenderer.invoke("bitbot:agents:state", payload || {}),
    workspace: (payload) => ipcRenderer.invoke("bitbot:agents:workspace", payload || {}),
    ensureWorkspace: (payload) => ipcRenderer.invoke("bitbot:agents:workspace:ensure", payload || {}),
  },
  // Artifact Graph v0：交付物、版本、评审门。
  artifacts: {
    list: (payload) => ipcRenderer.invoke("bitbot:artifacts", Object.assign({ op: "list" }, payload || {})),
    get: (payload) => ipcRenderer.invoke("bitbot:artifacts", Object.assign({ op: "get" }, payload || {})),
    create: (payload) => ipcRenderer.invoke("bitbot:artifacts", Object.assign({ op: "create" }, payload || {})),
    version: (payload) => ipcRenderer.invoke("bitbot:artifacts", Object.assign({ op: "version" }, payload || {})),
    review: (payload) => ipcRenderer.invoke("bitbot:artifacts", Object.assign({ op: "review" }, payload || {})),
    rollback: (payload) => ipcRenderer.invoke("bitbot:artifacts", Object.assign({ op: "rollback" }, payload || {})),
    reviewByBot: (payload) => ipcRenderer.invoke("bitbot:artifacts:reviewByBot", payload || {}),
  },
  prompts: {
    list: (payload) => ipcRenderer.invoke("bitbot:prompts", Object.assign({ op: "list" }, payload || {})),
    active: (payload) => ipcRenderer.invoke("bitbot:prompts", Object.assign({ op: "active" }, payload || {})),
    put: (payload) => ipcRenderer.invoke("bitbot:prompts", Object.assign({ op: "put" }, payload || {})),
    eval: (payload) => ipcRenderer.invoke("bitbot:prompts", Object.assign({ op: "eval" }, payload || {})),
    promote: (payload) => ipcRenderer.invoke("bitbot:prompts", Object.assign({ op: "promote" }, payload || {})),
    rollback: (payload) => ipcRenderer.invoke("bitbot:prompts", Object.assign({ op: "rollback" }, payload || {})),
  },
  memory: {
    list: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "list" }, payload || {})),
    summary: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "summary" }, payload || {})),
    add: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "add" }, payload || {})),
    forget: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "forget" }, payload || {})),
    clear: (payload) => ipcRenderer.invoke("bitbot:agents:memory", Object.assign({ op: "clear" }, payload || {})),
  },
  dags: {
    list: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "list" }, payload || {})),
    get: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "get" }, payload || {})),
    create: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "create" }, payload || {})),
    start: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "start" }, payload || {})),
    complete: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "complete" }, payload || {})),
    retry: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "retry" }, payload || {})),
    events: (payload) => ipcRenderer.invoke("bitbot:dags", Object.assign({ op: "events" }, payload || {})),
  },
  rooms: {
    list: () => ipcRenderer.invoke("bitbot:rooms:list"),
    create: (payload) => ipcRenderer.invoke("bitbot:rooms:create", payload || {}),
    // G-28 #4：群成员增删。渲染层只递交「哪个群、哪个 Bot、加还是减」，
    // 2–6 人与成员存在性由 Host engine 验，拒绝码原样回传。
    members: {
      update: (payload) => ipcRenderer.invoke("bitbot:rooms:members:update", payload || {}),
    },
    // 群改名。名字以前只在建群那一刻定得下来，之后界面上没有任何入口能改，
    // 建错一次就永久留在侧栏（同名群多了还分不清）。校验与落盘都在 Host：
    // 空名 / 超长 / 群不存在各有拒绝码，重名允许但把重名群 id 带回来。
    rename: (payload) => ipcRenderer.invoke("bitbot:rooms:rename", payload || {}),
    // 群资料库：读 / 加条目。写侧只碰 rooms.json 的 room.library，
    // 并且只收 repo 内的路径 —— 渲染层不自己开文件、不自己改库。
    library: {
      list: (payload) => ipcRenderer.invoke("bitbot:rooms:library:list", payload || {}),
      add: (payload) => ipcRenderer.invoke("bitbot:rooms:library:add", payload || {}),
    },
    // GP-143/144: route + fan out the task to the room's responders on the Host
    // product path — the renderer no longer builds a kernel phrase, so nothing
    // writes the transcript twice.
    orchestrate: (payload) => ipcRenderer.invoke("bitbot:rooms:orchestrate", payload || {}),
    // 刹停一个正在跑的任务(B-8 批 3):精准命中 task_sig,不是全停。
    cancelTask: (payload) => ipcRenderer.invoke("bitbot:rooms:task:cancel", payload || {}),
    // 插话:落共享板,**下一棒**看得见(正在跑的那一轮看不见 —— 如实说)。
    steerTask: (payload) => ipcRenderer.invoke("bitbot:rooms:task:steer", payload || {}),
    // 换人:把某个成员换成另一个 bot,下一棒生效。
    reassignTask: (payload) => ipcRenderer.invoke("bitbot:rooms:task:reassign", payload || {}),
    // 改向:换目标并立刻重跑同一批任务。
    replanTask: (payload) => ipcRenderer.invoke("bitbot:rooms:task:replan", payload || {}),
    // GP-146: group turns are async on the Host; (a) says which responders are
    // working now, (b) says the durable transcript gained rows. Observational
    // only — the renderer never keeps its own copy of room state.
    onRoomOrchestrating: (cb) => {
      const handler = (_e, ev) => {
        try {
          cb(ev);
        } catch (_) {
          /* ignore */
        }
      };
      ipcRenderer.on("bitbot:room-orchestrating", handler);
      return () => ipcRenderer.removeListener("bitbot:room-orchestrating", handler);
    },
    onRoomUpdated: (cb) => {
      const handler = (_e, ev) => {
        try {
          cb(ev);
        } catch (_) {
          /* ignore */
        }
      };
      ipcRenderer.on("bitbot:room-updated", handler);
      return () => ipcRenderer.removeListener("bitbot:room-updated", handler);
    },
    // KP-01: the Host already broadcasts a per-effect progress row for every
    // room responder turn (main.js roomRuntime.onProgress). Without this channel
    // the renderer could only guess "工作中…" and stay silent until the reply
    // landed. The row carries { phase, kind, category, label_key, index, total,
    // bot_id, room_id, … } — the same protocol the single-turn reducer consumes.
    onRoomTurnProgress: (cb) => {
      const handler = (_e, ev) => {
        try {
          cb(ev);
        } catch (_) {
          /* ignore */
        }
      };
      ipcRenderer.on("bitbot:room-turn-progress", handler);
      return () => ipcRenderer.removeListener("bitbot:room-turn-progress", handler);
    },
    // GP-146: the directory itself (not just one room's transcript) changed —
    // e.g. a room dropped below 2 members. Payload carries ok:false when the
    // store is unreadable, so the renderer can say so instead of "no groups".
    onRoomsChanged: (cb) => {
      const handler = (_e, ev) => {
        try {
          cb(ev);
        } catch (_) {
          /* ignore */
        }
      };
      ipcRenderer.on("bitbot:rooms-changed", handler);
      return () => ipcRenderer.removeListener("bitbot:rooms-changed", handler);
    },
  },
  // GP-154「定时任务在群内部」: the group-info panel reads and writes the
  // routines owned by one room. Write side goes through the same kernel turn a
  // chat message uses, so scheduling rules (5-minute floor, honest refusal)
  // are not duplicated here.
  routines: {
    list: (payload) => ipcRenderer.invoke("bitbot:routines:list", payload || {}),
    op: (payload) => ipcRenderer.invoke("bitbot:routines:op", payload || {}),
    // GP-158：暂停 / 继续走 Host 既有的 routine_pause / routine_resume，
    // 渲染层不自己改库，也不碰内核的 effect 形状。
    lifecycle: (payload) => ipcRenderer.invoke("bitbot:routines:lifecycle", payload || {}),
    onChanged: (cb) => {
      const handler = (_e, ev) => {
        try {
          cb(ev);
        } catch (_) {
          /* ignore */
        }
      };
      ipcRenderer.on("bitbot:routines-changed", handler);
      return () => ipcRenderer.removeListener("bitbot:routines-changed", handler);
    },
  },
  usage: {
    week: () => ipcRenderer.invoke("bitbot:usage:week"),
    budget: () => ipcRenderer.invoke("bitbot:llm:budget"),
  },
  voice: {
    ingest: (payload) => ipcRenderer.invoke("bitbot:voice:ingest", payload),
  },
  notify: {
    turn: (payload) => ipcRenderer.invoke("bitbot:notify:turn", payload),
  },
  badge: {
    set: (n) => ipcRenderer.invoke("bitbot:badge:set", n),
  },
  // GP-96 (§5.7): live turn progress events emitted at real Host effect
  // boundaries (start/done per effect) — observational only, no control surface.
  onTurnProgress: (cb) => {
    const handler = (_e, ev) => {
      try {
        cb(ev);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:turn-progress", handler);
    return () => ipcRenderer.removeListener("bitbot:turn-progress", handler);
  },
  // AgentStep projection from the kernel loop. Display only.
  onAgentLoop: (cb) => {
    const handler = (_e, step) => {
      try {
        cb(step);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:agent-loop", handler);
    return () => ipcRenderer.removeListener("bitbot:agent-loop", handler);
  },
  onLoopApproval: (cb) => {
    const handler = (_e, card) => {
      try {
        cb(card);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:loop-approval", handler);
    return () => ipcRenderer.removeListener("bitbot:loop-approval", handler);
  },
  onLlmStream: (cb) => {
    const handler = (_e, chunk) => {
      try {
        cb(chunk);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:llm-stream", handler);
    return () => ipcRenderer.removeListener("bitbot:llm-stream", handler);
  },
  // KP-02：回合开始/结束的忙闲信号。停止按钮显不显示由它决定 —— 不让渲染层
  // 自己从流式片段里猜（群里根本不走 llm-stream，猜出来的必然是错的）。
  onTurnBusy: (cb) => {
    const handler = (_e, payload) => {
      try {
        cb(payload);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:turn-busy", handler);
    return () => ipcRenderer.removeListener("bitbot:turn-busy", handler);
  },
  // M53d — 「从 Grok 搬过来」：scan 只读（返回精简清单，不含消息正文），
  // apply 只收 id 列表（{bots,rooms,sessions}），计划由 Host 重新算。
  grok: {
    scan: () => ipcRenderer.invoke("bitbot:grok:scan"),
    apply: (selection) => ipcRenderer.invoke("bitbot:grok:apply", selection || null),
  },
  onSessionsChanged: (cb) => {
    const handler = (_e, list) => {
      try {
        cb(list);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:sessions-changed", handler);
    return () =>
      ipcRenderer.removeListener("bitbot:sessions-changed", handler);
  },
  onSettingsChanged: (cb) => {
    const handler = (_e, payload) => {
      try {
        cb(payload);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:settings-changed", handler);
    return () =>
      ipcRenderer.removeListener("bitbot:settings-changed", handler);
  },
  onBotsChanged: (cb) => {
    const handler = (_e, view) => {
      try {
        cb(view);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:bots-changed", handler);
    return () => ipcRenderer.removeListener("bitbot:bots-changed", handler);
  },
  /* 扫码关联成功后主进程广播，渲染层据此把「等待扫码」翻成「已关联」，
     不用轮询，也不用用户手点刷新。 */
  onChannelBound: (cb) => {
    const handler = (_e, payload) => {
      try {
        cb(payload);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:channel-bound", handler);
    return () => ipcRenderer.removeListener("bitbot:channel-bound", handler);
  },
  onFocusSession: (cb) => {
    const handler = (_e, payload) => {
      try {
        cb(payload);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:focus-session", handler);
    return () =>
      ipcRenderer.removeListener("bitbot:focus-session", handler);
  },
  onApprovalAlwaysAllow: (cb) => {
    const handler = (_e, payload) => {
      try {
        cb(payload);
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:approval-always-allow", handler);
    return () =>
      ipcRenderer.removeListener("bitbot:approval-always-allow", handler);
  },
  onMenuSidebarToggle: (cb) => {
    const handler = () => {
      try {
        cb();
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:menu-sidebar-toggle", handler);
    return () =>
      ipcRenderer.removeListener("bitbot:menu-sidebar-toggle", handler);
  },
  onMenuNewChat: (cb) => {
    const handler = () => {
      try {
        cb();
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:menu-new-chat", handler);
    return () => ipcRenderer.removeListener("bitbot:menu-new-chat", handler);
  },
  onMenuOpenSettings: (cb) => {
    const handler = () => {
      try {
        cb();
      } catch (_) {
        /* ignore */
      }
    };
    ipcRenderer.on("bitbot:menu-open-settings", handler);
    return () => ipcRenderer.removeListener("bitbot:menu-open-settings", handler);
  },
  // 语言变化：渲染端侦测到后把 language 发给主进程，主进程按语言重建原生菜单。
  relocalizeMenu: (lang) => {
    try {
      ipcRenderer.send("bitbot:menu-relocalize", lang);
    } catch (_) {
      /* ignore */
    }
  },
  autostart: {
    get: () => ipcRenderer.invoke("bitbot:autostart:get"),
    set: (enabled) => ipcRenderer.invoke("bitbot:autostart:set", enabled),
  },
  daemon: {
    status: () => ipcRenderer.invoke("bitbot:daemon:status"),
    ensure: () => ipcRenderer.invoke("bitbot:daemon:ensure"),
  },
  llmStatus: () => ipcRenderer.invoke("bitbot:llm:status"),
  llmCatalog: () => ipcRenderer.invoke("bitbot:llm:catalog"),
  /* 某家 provider 的模型清单（实时 /models → 6h 缓存 → 目录兜底）。 */
  llmModels: (provider, opts) =>
    ipcRenderer.invoke("bitbot:llm:models", { provider, force: Boolean(opts && opts.force) }),
  // G-31: build-team-from-URL — fetch a page, extract a team via live LLM, scaffold workspace.
  webfetch: (url) => ipcRenderer.invoke("bitbot:webfetch", { url }),
  llmExtractTeam: (text) => ipcRenderer.invoke("bitbot:llm:extractTeam", { text }),
  teamCreateWorkspace: (title, rules, roles) => ipcRenderer.invoke("bitbot:team:workspace", { title, rules, roles }),
  // G-31 follow-up: read a staged attachment's text for local team extraction.
  file: {
    readText: (p) => ipcRenderer.invoke("bitbot:file:readText", { path: p }),
  },
  cnStatus: () => ipcRenderer.invoke("bitbot:cn:status"),
  cnInboundStatus: () => ipcRenderer.invoke("bitbot:cn:inbound:status"),
  pairing: {
    state: () => ipcRenderer.invoke("bitbot:pairing:state"),
    token: () => ipcRenderer.invoke("bitbot:pairing:token"),
    copy: (what) => ipcRenderer.invoke("bitbot:pairing:copy", what),
    setLan: (enabled) => ipcRenderer.invoke("bitbot:pairing:lan", enabled),
    code: (payload) => ipcRenderer.invoke("bitbot:pairing:code", payload),
  },
  /* 机器人管理：渠道列表 / 扫码关联 / 开关 / 解除。
   * 渲染层永远拿不到凭据明文 —— 列表只回 masked 尾 4 位。 */
  channel: {
    list: () => ipcRenderer.invoke("bitbot:channel:list"),
    beginBind: (payload) => ipcRenderer.invoke("bitbot:channel:begin-bind", payload || {}),
    setEnabled: (payload) => ipcRenderer.invoke("bitbot:channel:set-enabled", payload || {}),
    unbind: (payload) => ipcRenderer.invoke("bitbot:channel:unbind", payload || {}),
  },
  // A3-14 跨网中转设置：get 只回掩码视图，save 把两把凭证交给主进程的
  // secret vault（渲染端拿不到明文，也不会把明文写回 DOM）。
  relaySettings: {
    get: () => ipcRenderer.invoke("bitbot:relay:settings:get"),
    save: (patch) => ipcRenderer.invoke("bitbot:relay:settings:save", patch || {}),
    disable: () => ipcRenderer.invoke("bitbot:relay:settings:disable"),
    // A3-18：跨网配对串（含 client_token 明文）。刻意与 get 分开：
    // get 那条路永远只有掩码，只有用户显式点「生成」才会走到这里。
    bootstrap: () => ipcRenderer.invoke("bitbot:relay:bootstrap"),
  },
  // A2-5 设备花名册：只读列出已登记设备（含最近活跃），吊销走主进程写同一份文件。
  devices: {
    list: () => ipcRenderer.invoke("bitbot:devices:list"),
    revoke: (deviceId) => ipcRenderer.invoke("bitbot:devices:revoke", deviceId),
  },
  productStatus: () => ipcRenderer.invoke("bitbot:product:status"),
  ota: {
    check: () => ipcRenderer.invoke("bitbot:ota:check"),
    download: () => ipcRenderer.invoke("bitbot:ota:download"),
    restart: () => ipcRenderer.invoke("bitbot:ota:restart"),
    status: () => ipcRenderer.invoke("bitbot:app:updateStatus"),
  },
  // GP-94: renderer asks Host to open an external link (system browser only).
  links: {
    open: (payload) => ipcRenderer.invoke("bitbot:links:open", payload || {}),
    auditPath: () => ipcRenderer.invoke("bitbot:links:auditPath"),
  },
  /* 微信公众号（G-32）：配置 + 工作台。渲染层只调这些动作，
     不自己拼请求、不自己判「发成功」。 */
  botAbilities: {
    get: (botId) => ipcRenderer.invoke("bitbot:bot:abilities:get", botId),
    save: (payload) => ipcRenderer.invoke("bitbot:bot:abilities:save", payload),
  },
  /* 连接：账号级的授权与凭证都在这层（跟 GitHub 卡同一口径），
     Bot 只声明用哪个连接，不再各存一份 AppID/AppSecret。 */
  connections: {
    list: () => ipcRenderer.invoke("bitbot:conn:list"),
    save: (payload) => ipcRenderer.invoke("bitbot:conn:save", payload || {}),
    test: (payload) => ipcRenderer.invoke("bitbot:conn:test", payload || {}),
  },
  /* 公众号贴图：模板 + 文本 → PNG。spec 见 hosts/shared/wx_card.js。 */
  cards: {
    render: (payload) => ipcRenderer.invoke("bitbot:card:render", payload || {}),
  },
  wx: {
    status: () => ipcRenderer.invoke("bitbot:wx:status"),
    save: (patch) => ipcRenderer.invoke("bitbot:wx:save", patch || {}),
    list: () => ipcRenderer.invoke("bitbot:wx:list"),
    article: (id) => ipcRenderer.invoke("bitbot:wx:article", String(id || "")),
    run: (payload) => ipcRenderer.invoke("bitbot:wx:run", payload || {}),
  },
  secrets: {
    status: () => ipcRenderer.invoke("bitbot:secrets:status"),
    set: (patch) => ipcRenderer.invoke("bitbot:secrets:set", patch || {}),
    probeLlm: () => ipcRenderer.invoke("bitbot:secrets:probeLlm"),
    probeCnChannels: () =>
      ipcRenderer.invoke("bitbot:secrets:probeCnChannels"),
    runGate: () => ipcRenderer.invoke("bitbot:secrets:runGate"),
    // GP-99/100/101/102 (§8.3): the secure card's submit path. The reply is a
    // handle + mask; the value is never read back.
    submit: (payload) => ipcRenderer.invoke("bitbot:secrets:submit", payload || {}),
    vault: () => ipcRenderer.invoke("bitbot:secrets:vault"),
    remove: (name) => ipcRenderer.invoke("bitbot:secrets:remove", String(name || "")),
  },
  // GP-106/107 (§8.5): read-only account-managed privacy status; no setter.
  privacy: {
    status: () => ipcRenderer.invoke("bitbot:privacy:status"),
  },
  /* 阶段 3 的通用管线：界面可以逐个把 `bitbot.x.y()` 换成
     `bitbot.runtime.call("x.y", …)`，换一个走一个，不必一次全切。
     enabled=false 时 call 直接回 runtime_not_configured，绝不静默回落到 IPC
     冒充成功 —— 回落是调用方的决定，不是管线的。 */
  runtime: {
    info: () => ({
      enabled: runtimeClient.enabled,
      url: runtimeClient.url,
      transport: runtimeClient.transport,
    }),
    call: (method, ...args) => runtimeClient.call(method, ...args),
    subscribe: (handler, opts) => runtimeClient.subscribe(handler, opts),
    health: () => runtimeClient.health(),
  },
});
