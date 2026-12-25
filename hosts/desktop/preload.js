"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");
/* 运行时管线（阶段 3）：只在 BITBOT_RUNTIME_URL/TOKEN 都在时才活。
   没配就 enabled=false，界面继续走 IPC —— 不偷偷连默认地址。
   注意：窗口是 sandbox:true，preload 里**不能** require 仓内模块（只有 electron
   和几个内建 polyfill 可用）。所以这里就地写一份最小客户端，算法与
   hosts/shared/runtime_client.js 对齐：POST /rpc 带 Bearer；事件先换一次性票，再 GET /events?ticket=。
   共享层那份留给 Node 侧（main / 脚本 / 服务端），两边不互相 require。 */
/* ARCH-04：配置异步从主进程拿（不再 sendSync 阻塞首屏）。preload 评估时先发起
   读取；首个 invoke / runtime.call 都会 await 同一个 promise，就绪后再决定走
   HTTP 还是 IPC。sandbox 下 process.env 不可靠，主进程没回话/失败时退回 env，
   两边都没有就是 disabled（默认行为与改动前一致：原样走 IPC）。 */
let rtCfg = { url: "", token: "" };
let rtCfgReady = null;
let rtCfgSettled = false;
/* 全文件唯一的直连 IPC 出口：岔路口与异步配置口都走它（门禁数「直连 IPC 1 处」）。 */
const ipcDirect = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
function envRuntimeCfg() {
  try {
    return {
      url: (process.env && process.env.BITBOT_RUNTIME_URL) || "",
      token: (process.env && process.env.BITBOT_RUNTIME_TOKEN) || "",
    };
  } catch {
    return { url: "", token: "" };
  }
}
function normalizeRuntimeCfg(c) {
  const src = c && typeof c === "object" ? c : envRuntimeCfg();
  return {
    url: String(src.url || "").replace(/\/+$/, ""),
    token: String(src.token || ""),
  };
}
function loadRuntimeConfig() {
  if (!rtCfgReady) {
    rtCfgReady = ipcDirect("bitbot:runtime:config")
      .then((c) => { rtCfg = normalizeRuntimeCfg(c); })
      .catch(() => { rtCfg = normalizeRuntimeCfg(null); })
      .then(() => { rtCfgSettled = true; return rtCfg; });
  }
  return rtCfgReady;
}
loadRuntimeConfig();
const runtimeClient = {
  get enabled() { return !!(rtCfg.url && rtCfg.token); },
  get url() { return rtCfg.url; },
  get transport() { return this.enabled ? "http" : "none"; },
  get settled() { return rtCfgSettled; },
  async call(method, ...args) {
    await loadRuntimeConfig();
    if (!this.enabled) return { ok: false, error: "runtime_not_configured" };
    try {
      const resp = await fetch(rtCfg.url + "/rpc", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + rtCfg.token },
        body: JSON.stringify({ method, args }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        return { ok: false, error: (data && (data.error || data.code)) || "http_" + resp.status };
      }
      return data && Object.prototype.hasOwnProperty.call(data, "result") ? data.result : data;
    } catch (e) {
      return { ok: false, error: "runtime_unreachable", detail: String((e && e.message) || e) };
    }
  },
  async health() {
    await loadRuntimeConfig();
    if (!this.enabled) return { ok: false, error: "runtime_not_configured" };
    try {
      const resp = await fetch(rtCfg.url + "/healthz");
      return { ok: resp.ok, status: resp.status };
    } catch (e) {
      return { ok: false, error: "runtime_unreachable" };
    }
  },
  subscribe(handler, opts) {
    if (rtCfgSettled && !this.enabled) throw new Error("runtime_not_configured");
    let es = null;
    let closed = false;
    let retry = null;
    const onMsg = (ev) => {
      let payload = null;
      try { payload = JSON.parse(ev.data); } catch { payload = { raw: ev.data }; }
      try { handler(payload); } catch {}
    };
    const names = (opts && opts.events) || null;
    /* 一次性票：长期 token 只放在 POST 的请求头里，不落 URL。 */
    const open = async () => {
      if (closed) return;
      await loadRuntimeConfig();
      if (closed) return;
      /* 没配运行时：订阅静默结束（不会冒充已连上，也不空转重试）。 */
      if (!this.enabled) return;
      let ticket = "";
      try {
        const r = await fetch(rtCfg.url + "/rpc", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + rtCfg.token },
          body: JSON.stringify({ method: "events.ticket", args: [{}] }),
        });
        const d = await r.json().catch(() => null);
        ticket = (d && d.result && d.result.ticket) || "";
      } catch {
        ticket = "";
      }
      if (closed || !ticket) {
        if (!closed) retry = setTimeout(open, 2000);
        return;
      }
      es = new EventSource(rtCfg.url + "/events?ticket=" + encodeURIComponent(ticket));
      if (names && names.length) names.forEach((n) => es.addEventListener(n, onMsg));
      else es.onmessage = onMsg;
      es.onerror = () => {
        if (closed) return;
        try { es.close(); } catch {}
        es = null;
        clearTimeout(retry);
        retry = setTimeout(open, 1500);
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      if (es) es.close();
    };
  },
};
/* 阶段 3 的**唯一**岔路口：渲染层还照旧写 `bitbot.x.y()`，但到这里先看有没有
   配运行时（BITBOT_RUNTIME_URL + TOKEN）。
   - 配了，且这个通道已经有服务端方法 → 走 HTTP（同一个数据根、同一份业务实现）；
   - 没配，或通道还没搬（壳专属：文件选择器、系统通知、屏幕截帧…）→ 原样走 IPC。
   默认（没配环境变量）行为与改动前**一字不差** —— 这也是为什么能一步一步换。 */
const CHANNEL_TO_METHOD = {
  "bitbot:boot": "boot",
  "bitbot:turn": "turn",
  "bitbot:turn:cancel": "turn.cancel",
  "bitbot:loop-approval:answer": "turn.approval",
  "bitbot:readArtifact": "readArtifact",
  "bitbot:saveArtifact": "saveArtifact",
  "bitbot:exportText": "exportText",
  "bitbot:surface:read": "surface.read",
  "bitbot:sessions:list": "sessions.list",
  "bitbot:sessions:get": "sessions.get",
  "bitbot:sessions:create": "sessions.create",
  "bitbot:sessions:setActive": "sessions.setActive",
  "bitbot:sessions:append": "sessions.append",
  "bitbot:sessions:rename": "sessions.rename",
  "bitbot:sessions:delete": "sessions.delete",
  "bitbot:sessions:react": "sessions.react",
  "bitbot:bots:list": "bots.list",
  "bitbot:bots:detail": "bots.detail",
  "bitbot:bots:op": "bots.op",
  "bitbot:bots:setGroup": "bots.setGroup",
  "bitbot:bots:setPrompt": "bots.setPrompt",
  "bitbot:bots:setDeliverable": "bots.setDeliverable",
  "bitbot:rooms:list": "rooms.list",
  "bitbot:rooms:create": "rooms.create",
  "bitbot:rooms:orchestrate": "rooms.orchestrate",
  "bitbot:rooms:task:steer": "rooms.task.steer",
  "bitbot:rooms:task:reassign": "rooms.task.reassign",
  "bitbot:rooms:task:cancel": "rooms.task.cancel",
  "bitbot:tasks:list": "tasks.list",
  "bitbot:settings:get": "settings.get",
  "bitbot:settings:set": "settings.set",
  "bitbot:secrets:status": "secrets.status",
  "bitbot:secrets:set": "secrets.set",
  "bitbot:secrets:probeLlm": "secrets.probeLlm",
  "bitbot:secrets:probeCnChannels": "secrets.probeCnChannels",
  "bitbot:llm:status": "llm.status",
  "bitbot:llm:catalog": "llm.catalog",
  "bitbot:llm:models": "llm.models",
  "bitbot:llm:quota": "llm.quota",
  "bitbot:llm:router": "llm.router",
  "bitbot:llm:localSources": "llm.localSources",
  "bitbot:cockpit:read": "cockpit.read",
  "bitbot:cockpit:save": "cockpit.save",
  "bitbot:cockpit:hotCollect": "cockpit.hotCollect",
  "bitbot:llm:upsertProvider": "llm.upsertProvider",
  "bitbot:llm:saveSampling": "llm.saveSampling",
  "bitbot:llm:test": "llm.test",
  "bitbot:llm:extractTeam": "llm.extractTeam",
  "bitbot:llm:budget": "llm.budget",
  "bitbot:cn:status": "cn.status",
  "bitbot:plugins": "plugins.manifest",
  "bitbot:assistant:packs": "assistant.packs",
  "bitbot:plugins:list": "plugins.list",
  "bitbot:plugins:op": "plugins.op",
  "bitbot:plugins:toolToggle": "plugins.toolToggle",
  "bitbot:attachments:preview": "attachments.preview",
  "bitbot:badge:set": "badge.set",
  "bitbot:approvals:listPending": "approvals.listPending",
  "bitbot:approvals:decide": "approvals.decide",
  "bitbot:approvals:rule": "approvals.rule",
  "bitbot:approvals:listRules": "approvals.listRules",
  "bitbot:approvals:removeRule": "approvals.removeRule",
  "bitbot:approvals:match": "approvals.match",
  "bitbot:approvals:denyReceipt": "approvals.denyReceipt",
  "bitbot:approvals:runAllowed": "approvals.runAllowed",
  "bitbot:activity:list": "activity.list",
  "bitbot:agents:state": "agents.state",
  "bitbot:agents:workspace": "agents.workspace",
  "bitbot:agents:memory": "memory",
  "bitbot:conn:list": "connections.list",
  "bitbot:conn:save": "connections.save",
  "bitbot:conn:test": "connections.test",
  "bitbot:prompts": "prompts",
  "bitbot:dags": "dags",
  "bitbot:daemon:status": "daemon.status",
  "bitbot:wx:list": "wechat.pipeline.list",
  "bitbot:wx:board": "wechat.pipeline.board",
  "bitbot:wx:article": "wechat.pipeline.get",
  "bitbot:wx:attest": "wechat.pipeline.attest",
  "bitbot:wx:metrics": "wechat.pipeline.metrics",
  "bitbot:wx:link": "wechat.pipeline.link",
  /* wx.run 是主进程公众号/洞察动作门面；选题入池动作对齐 wechat.topics.add（第 262 轮）。 */
  "bitbot:wx:run": "wechat.topics.add",
  "bitbot:wx:sync": "wechat.pipeline.sync",
  "bitbot:daemon:ensure": "daemon.ensure",
  "bitbot:file:readText": "file.readText",
  "bitbot:webfetch": "webfetch",
  "bitbot:team:workspace": "team.createWorkspace",
  "bitbot:msg:delete": "messages.delete",
  "bitbot:msg:regenerate": "messages.regenerate",
  "bitbot:routines:list": "routines.list",
  "bitbot:routines:op": "routines.op",
  "bitbot:routines:lifecycle": "routines.lifecycle",
  "bitbot:account:status": "account.status",
  "bitbot:account:signIn": "account.signIn",
  "bitbot:account:setEmail": "account.setEmail",
  "bitbot:account:signOut": "account.signOut",
  "bitbot:account:switch": "account.switch",
  "bitbot:usage:week": "usage.week",
  "bitbot:loop-inbox:list": "loop.inbox.list",
  "bitbot:loop-inbox:answer": "loop.inbox.answer",
  "bitbot:loop-inbox:start": "loop.inbox.start",
  "bitbot:loop-inbox:promote": "loop.promote",
  "bitbot:product:status": "product.status",
  "bitbot:bot:abilities:get": "botAbilities.get",
  "bitbot:privacy:status": "privacy.status",
  "bitbot:voice:ingest": "voice.ingest",
  "bitbot:skills:list": "skills.list",
  "bitbot:templates:list": "templates.list",
  "bitbot:runbooks:list": "runbooks.list",
  "bitbot:templates:create": "templates.create",
  "bitbot:computer:state": "computer.state",
  "bitbot:artifacts:reviewByBot": "artifacts.reviewByBot",
};

/* 岔路口本身。名字叫 invoke 是为了让 149 个调用点改一个词就换管道；
   壳专属通道原样落回 ipcRenderer。ARCH-04：先等异步配置就绪再分岔，
   不靠启动期同步 IPC 抢跑。 */
function invoke(channel, ...args) {
  const method = CHANNEL_TO_METHOD[channel];
  if (!method) return ipcDirect(channel, ...args);
  return loadRuntimeConfig().then(() => {
    if (runtimeClient.enabled) return runtimeClient.call(method, ...args);
    return ipcDirect(channel, ...args);
  });
}


contextBridge.exposeInMainWorld("bitbot", {
  /* 第 289 轮：门禁隔离开关 —— 门禁起 app 时 BITBOT_SKIP_HOME_LANDING=1，
     首次落地不自动开工作台（e2e 默认要看对话面）；真实用户启动不设，照常落工作台。 */
  bootEnv: { skipHomeLanding: String((typeof process !== "undefined" && process.env && process.env.BITBOT_SKIP_HOME_LANDING) || "") === "1", platform: String((typeof process !== "undefined" && process.platform) || "") },
  boot: () => invoke("bitbot:boot"),
  turn: (text, opts) => invoke("bitbot:turn", text, opts || {}),
  cancelTurn: () => invoke("bitbot:turn:cancel"),
  readArtifact: (artifactPath) =>
    invoke("bitbot:readArtifact", artifactPath),
  openArtifact: (artifactPath) =>
    invoke("bitbot:openArtifact", artifactPath),
  /* 富文本剪贴板：html 保样式、text 兜纯文本 */
  clipboardWriteRich: (payload) => invoke("bitbot:clipboard-write-rich", payload),
  /* 复制成稿正文：主进程读文件 + 写剪贴板，正文不回渲染端 */
  copyArticleBody: (articleId) => invoke("bitbot:copy-article-body", articleId),
  saveArtifact: (artifactPath) =>
    invoke("bitbot:saveArtifact", artifactPath),
  exportText: (filename, content, mime) =>
    invoke("bitbot:exportText", filename, content, mime),
  // KP-07 · 「整份重画」专用的取数入口：回包带 rev，并把这个窗口的基线换成
  // 它画上去的这一份。普通读（sessions.list / bots.list）口径一字不变。
  surface: {
    read: (name) => invoke("bitbot:surface:read", name),
  },
  sessions: {
    list: () => invoke("bitbot:sessions:list"),
    get: (id) => invoke("bitbot:sessions:get", id),
    create: (title, opts) => invoke("bitbot:sessions:create", title, opts || null),
    setActive: (id) => invoke("bitbot:sessions:setActive", id),
    // GP-102: append value-free rows (secret placeholders carry a handle only).
    append: (id, messages) => invoke("bitbot:sessions:append", id, messages || []),
    rename: (id, title) => invoke("bitbot:sessions:rename", id, title),
    delete: (id) => invoke("bitbot:sessions:delete", id),
    // GP-M31 (§5.1 消息反应): toggle a reaction on a stored message.
    react: (sessionId, messageId, emoji, on) =>
      invoke("bitbot:sessions:react", { session_id: sessionId, message_id: messageId, emoji, on: on !== false }),
  },
  // Replica C3: regenerate an assistant reply (atomic replace-in-place).
  messages: {
    regenerate: (payload) => invoke("bitbot:msg:regenerate", payload || {}),
    // Grok 真机的「删除这条消息」：只删当前会话的某一条，store 走 removeMessage。
    delete: (payload) => invoke("bitbot:msg:delete", payload || {}),
  },
  // Wave G — Grok desktop parity (docs/grok-desktop-parity/ipc-contract.md §4).
  bots: {
    list: () => invoke("bitbot:bots:list"),
    op: (payload) => invoke("bitbot:bots:op", payload),
    // GP-122: OS image picker; returns {path, data_url} for the Edit Profile dialog.
    pickAvatar: () => invoke("bitbot:bots:pickAvatar"),
    // G-22: Bot settings rail (profile + real counts) and §4.6 per-Bot notify.
    detail: (id) => invoke("bitbot:bots:detail", id),
    notify: (botId, on) => invoke("bitbot:bots:notify", { bot_id: botId, on: on !== false }),
    // G-28: 分组是展示偏好，Host 存储直写（不走 kernel 意图链）。
    setGroup: (botId, group) => invoke("bitbot:bots:setGroup", { bot_id: botId, group }),
    setDeliverable: (botId, deliverable) =>
      invoke("bitbot:bots:setDeliverable", { bot_id: botId, deliverable }),
    /* 岗位 prompt（批次 5）：模板角色的完整职责写进成员记录，
       成员回合时它会进发给模型的 prompt。 */
    setPrompt: (botId, prompt) =>
      invoke("bitbot:bots:setPrompt", { bot_id: botId, prompt }),
  },
  settings: {
    get: () => invoke("bitbot:settings:get"),
    set: (patch) => invoke("bitbot:settings:set", patch),
  },
  // 麦克风：问宿主一遍 TCC 真实状态（not-determined 时才会弹系统授权框），
  // 并允许把用户送到「系统设置 → 隐私与安全性 → 麦克风」。渲染端不猜状态。
  media: {
    mic: () => invoke("bitbot:media:mic"),
    micSettings: () => invoke("bitbot:media:micSettings"),
  },
  attachments: {
    pick: (existing) => invoke("bitbot:attachments:pick", { existing: existing || 0 }),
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
      return invoke("bitbot:attachments:stage", { paths, existing });
    },
    // GP-M30: pre-send preview for the composer chips (real bytes, read-only).
    preview: (p) => invoke("bitbot:attachments:preview", { path: p }),
    // 已经有真实磁盘路径的附件（截图落地的那一张）走同一条校验通道：
    // 数量 / 大小 / 真图片头都还在 Host 侧判，渲染层不自己放行。
    attachPaths: (paths, existing = 0) =>
      invoke("bitbot:attachments:stage", { paths: paths || [], existing }),
  },
  // 输入框的相机键：Host 藏窗口 → 系统抓屏 → 回来当附件。
  screenshot: {
    capture: (opts) => invoke("bitbot:screenshot:capture", opts || {}),
  },
  skills: {
    list: () => invoke("bitbot:skills:list"),
  },
  memory: {
    list: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "list" }, payload || {})),
    summary: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "summary" }, payload || {})),
    add: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "add" }, payload || {})),
    forget: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "forget" }, payload || {})),
    clear: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "clear" }, payload || {})),
  },
  dags: {
    list: (payload) => invoke("bitbot:dags", Object.assign({ op: "list" }, payload || {})),
    get: (payload) => invoke("bitbot:dags", Object.assign({ op: "get" }, payload || {})),
    create: (payload) => invoke("bitbot:dags", Object.assign({ op: "create" }, payload || {})),
    start: (payload) => invoke("bitbot:dags", Object.assign({ op: "start" }, payload || {})),
    complete: (payload) => invoke("bitbot:dags", Object.assign({ op: "complete" }, payload || {})),
    retry: (payload) => invoke("bitbot:dags", Object.assign({ op: "retry" }, payload || {})),
    events: (payload) => invoke("bitbot:dags", Object.assign({ op: "events" }, payload || {})),
  },
  assistant: {
    packs: () => invoke("bitbot:assistant:packs"),
  },
  plugins: {
    list: (opts) => invoke("bitbot:plugins:list", opts || {}),
    op: (payload) => invoke("bitbot:plugins:op", payload),
    toolToggle: (payload) => invoke("bitbot:plugins:toolToggle", payload),
    // 本地插件包（manifest v1）与上面的 MCP 应用市场是两套东西：
    // 一个装本机目录、按权限授权；一个连接远端 MCP。不要共用 list。
    manifest: {
      list: () => invoke("bitbot:plugins", { op: "list" }),
      install: (payload) => invoke("bitbot:plugins", Object.assign({ op: "install" }, payload || {})),
      grant: (payload) => invoke("bitbot:plugins", Object.assign({ op: "grant" }, payload || {})),
      enable: (payload) => invoke("bitbot:plugins", Object.assign({ op: "enable" }, payload || {})),
      disable: (payload) => invoke("bitbot:plugins", Object.assign({ op: "disable" }, payload || {})),
      setTool: (payload) => invoke("bitbot:plugins", Object.assign({ op: "tool" }, payload || {})),
      uninstall: (payload) => invoke("bitbot:plugins", Object.assign({ op: "uninstall" }, payload || {})),
      audit: (limit) => invoke("bitbot:plugins", { op: "audit", limit: limit || 20 }),
      pick: () => invoke("bitbot:plugins:pick"),
    },
  },
  // GitHub 研发闭环：状态 / 仓库 / 提 issue（自动建群在 Host 侧完成）。
  github: {
    status: () => invoke("bitbot:github:status"),
    repos: (opts) => invoke("bitbot:github:repos", opts || {}),
    createIssue: (payload) => invoke("bitbot:github:createIssue", payload || {}),
    createPR: (payload) => invoke("bitbot:github:createPR", payload || {}),
  },
  // 多端数据仓（ADR 0018 P2）：GitHub 私有仓同步连接面；token 只进主进程，不回渲染层。
  space: {
    sync: {
      status: () => invoke("bitbot:space:sync:status"),
      connect: (payload) => invoke("bitbot:space:sync:connect", payload || {}),
      now: () => invoke("bitbot:space:sync:now"),
      disconnect: () => invoke("bitbot:space:sync:disconnect"),
    },
    // 控制面（账号/成员/绑定仓库）；控制令牌与 GitHub PAT 分开两把，只存主进程。
    control: {
      status: () => invoke("bitbot:space:control:status"),
      invite: (payload) => invoke("bitbot:space:control:invite", payload || {}),
      join: (payload) => invoke("bitbot:space:control:join", payload || {}),
      login: (payload) => invoke("bitbot:space:control:login", payload || {}),
      bindRepo: (payload) => invoke("bitbot:space:control:bindRepo", payload || {}),
      revokeDevice: (payload) => invoke("bitbot:space:control:revokeDevice", payload || {}),
      members: () => invoke("bitbot:space:control:members"),
      logout: () => invoke("bitbot:space:control:logout"),
    },
  },
  // Wave M14 — Account panel (GP-74, local profile only).
  account: {
    status: () => invoke("bitbot:account:status"),
    signIn: (label) => invoke("bitbot:account:signIn", label),
    signOut: () => invoke("bitbot:account:signOut"),
    // 「我的邮箱」:本地 profile 的收件地址(定时任务外发时用它)。
    setEmail: (label, email) => invoke("bitbot:account:setEmail", { label, email }),
    switchTo: (label) => invoke("bitbot:account:switch", label),
  },
  // Wave M10 — Bot template catalog (GP-02).
  templates: {
    list: () => invoke("bitbot:templates:list"),
    create: (payload) => invoke("bitbot:templates:create", payload || {}),
  },
  runbooks: {
    list: () => invoke("bitbot:runbooks:list"),
  },
  approvals: {
    rule: (patch) => invoke("bitbot:approvals:rule", patch),
    listRules: () => invoke("bitbot:approvals:listRules"),
    removeRule: (pattern) => invoke("bitbot:approvals:removeRule", pattern),
    match: (info) => invoke("bitbot:approvals:match", info),
    listPending: () => invoke("bitbot:approvals:listPending"),
    decide: (id, decision) => invoke("bitbot:approvals:decide", id, decision),
    denyReceipt: (info) => invoke("bitbot:approvals:denyReceipt", info),
    runAllowed: (info) => invoke("bitbot:approvals:runAllowed", info),
  },
  answerLoopApproval: (info) => invoke("bitbot:loop-approval:answer", info || {}),
  computer: {
    frame: (opts) => invoke("bitbot:computer:frame", opts || {}),
    takeover: (opts) => invoke("bitbot:computer:takeover", opts),
    state: () => invoke("bitbot:computer:state"),
  },
  // Task 实体(B-8 批 4):跨会话的任务状态。
  tasks: {
    list: () => invoke("bitbot:tasks:list"),
  },
  // Action Graph v0：只读动作账本（谁、在哪个房间、做了什么、结果如何）。
  activity: {
    list: (payload) => invoke("bitbot:activity:list", payload || {}),
  },
  // AgentState v0：Bot 当前态。单查传 bot_id，批量不传。
  agents: {
    state: (payload) => invoke("bitbot:agents:state", payload || {}),
    workspace: (payload) => invoke("bitbot:agents:workspace", payload || {}),
    ensureWorkspace: (payload) => invoke("bitbot:agents:workspace:ensure", payload || {}),
  },
  // Artifact Graph v0：交付物、版本、评审门。
  artifacts: {
    list: (payload) => invoke("bitbot:artifacts", Object.assign({ op: "list" }, payload || {})),
    get: (payload) => invoke("bitbot:artifacts", Object.assign({ op: "get" }, payload || {})),
    create: (payload) => invoke("bitbot:artifacts", Object.assign({ op: "create" }, payload || {})),
    version: (payload) => invoke("bitbot:artifacts", Object.assign({ op: "version" }, payload || {})),
    review: (payload) => invoke("bitbot:artifacts", Object.assign({ op: "review" }, payload || {})),
    rollback: (payload) => invoke("bitbot:artifacts", Object.assign({ op: "rollback" }, payload || {})),
    reviewByBot: (payload) => invoke("bitbot:artifacts:reviewByBot", payload || {}),
  },
  prompts: {
    list: (payload) => invoke("bitbot:prompts", Object.assign({ op: "list" }, payload || {})),
    active: (payload) => invoke("bitbot:prompts", Object.assign({ op: "active" }, payload || {})),
    put: (payload) => invoke("bitbot:prompts", Object.assign({ op: "put" }, payload || {})),
    eval: (payload) => invoke("bitbot:prompts", Object.assign({ op: "eval" }, payload || {})),
    promote: (payload) => invoke("bitbot:prompts", Object.assign({ op: "promote" }, payload || {})),
    rollback: (payload) => invoke("bitbot:prompts", Object.assign({ op: "rollback" }, payload || {})),
  },
  memory: {
    list: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "list" }, payload || {})),
    summary: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "summary" }, payload || {})),
    add: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "add" }, payload || {})),
    forget: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "forget" }, payload || {})),
    clear: (payload) => invoke("bitbot:agents:memory", Object.assign({ op: "clear" }, payload || {})),
  },
  dags: {
    list: (payload) => invoke("bitbot:dags", Object.assign({ op: "list" }, payload || {})),
    get: (payload) => invoke("bitbot:dags", Object.assign({ op: "get" }, payload || {})),
    create: (payload) => invoke("bitbot:dags", Object.assign({ op: "create" }, payload || {})),
    start: (payload) => invoke("bitbot:dags", Object.assign({ op: "start" }, payload || {})),
    complete: (payload) => invoke("bitbot:dags", Object.assign({ op: "complete" }, payload || {})),
    retry: (payload) => invoke("bitbot:dags", Object.assign({ op: "retry" }, payload || {})),
    events: (payload) => invoke("bitbot:dags", Object.assign({ op: "events" }, payload || {})),
  },
  rooms: {
    list: () => invoke("bitbot:rooms:list"),
    create: (payload) => invoke("bitbot:rooms:create", payload || {}),
    // G-28 #4：群成员增删。渲染层只递交「哪个群、哪个 Bot、加还是减」，
    // 2–6 人与成员存在性由 Host engine 验，拒绝码原样回传。
    members: {
      update: (payload) => invoke("bitbot:rooms:members:update", payload || {}),
    },
    // 群改名。名字以前只在建群那一刻定得下来，之后界面上没有任何入口能改，
    // 建错一次就永久留在侧栏（同名群多了还分不清）。校验与落盘都在 Host：
    // 空名 / 超长 / 群不存在各有拒绝码，重名允许但把重名群 id 带回来。
    rename: (payload) => invoke("bitbot:rooms:rename", payload || {}),
    // 群资料库：读 / 加条目。写侧只碰 rooms.json 的 room.library，
    // 并且只收 repo 内的路径 —— 渲染层不自己开文件、不自己改库。
    library: {
      list: (payload) => invoke("bitbot:rooms:library:list", payload || {}),
      add: (payload) => invoke("bitbot:rooms:library:add", payload || {}),
    },
    // GP-143/144: route + fan out the task to the room's responders on the Host
    // product path — the renderer no longer builds a kernel phrase, so nothing
    // writes the transcript twice.
    orchestrate: (payload) => invoke("bitbot:rooms:orchestrate", payload || {}),
    // 刹停一个正在跑的任务(B-8 批 3):精准命中 task_sig,不是全停。
    cancelTask: (payload) => invoke("bitbot:rooms:task:cancel", payload || {}),
    // 插话:落共享板,**下一棒**看得见(正在跑的那一轮看不见 —— 如实说)。
    steerTask: (payload) => invoke("bitbot:rooms:task:steer", payload || {}),
    // 换人:把某个成员换成另一个 bot,下一棒生效。
    reassignTask: (payload) => invoke("bitbot:rooms:task:reassign", payload || {}),
    // 改向:换目标并立刻重跑同一批任务。
    replanTask: (payload) => invoke("bitbot:rooms:task:replan", payload || {}),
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
    list: (payload) => invoke("bitbot:routines:list", payload || {}),
    op: (payload) => invoke("bitbot:routines:op", payload || {}),
    // GP-158：暂停 / 继续走 Host 既有的 routine_pause / routine_resume，
    // 渲染层不自己改库，也不碰内核的 effect 形状。
    lifecycle: (payload) => invoke("bitbot:routines:lifecycle", payload || {}),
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
    week: () => invoke("bitbot:usage:week"),
    budget: () => invoke("bitbot:llm:budget"),
  },
  /* 第 345 轮：LOOP 收件箱（今天需要你决定什么 + 对人审 gate 的批准 / 打回 / 重跑）。 */
  loopInbox: {
    list: (payload) => invoke("bitbot:loop-inbox:list", payload || {}),
    answer: (payload) => invoke("bitbot:loop-inbox:answer", payload || {}),
    start: (payload) => invoke("bitbot:loop-inbox:start", payload || {}),
    promote: (payload) => invoke("bitbot:loop-inbox:promote", payload || {}),
  },
  voice: {
    ingest: (payload) => invoke("bitbot:voice:ingest", payload),
  },
  notify: {
    turn: (payload) => invoke("bitbot:notify:turn", payload),
  },
  badge: {
    set: (n) => invoke("bitbot:badge:set", n),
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
  // 第 339 轮：外援跑着的时候就把步骤推过来（主流 Agent 是边跑边看得见）。
  // 只推「步骤摘要」（工具名/状态/一行输入输出），不推原始事件、不推文件内容。
  onLocalAgentStep: (cb) => {
    const handler = (_e, payload) => {
      try { cb(payload); } catch (_) { /* ignore */ }
    };
    ipcRenderer.on("bitbot:localAgent:step", handler);
    return () => ipcRenderer.removeListener("bitbot:localAgent:step", handler);
  },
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
    scan: () => invoke("bitbot:grok:scan"),
    apply: (selection) => invoke("bitbot:grok:apply", selection || null),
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
    get: () => invoke("bitbot:autostart:get"),
    set: (enabled) => invoke("bitbot:autostart:set", enabled),
  },
  daemon: {
    status: () => invoke("bitbot:daemon:status"),
    ensure: () => invoke("bitbot:daemon:ensure"),
  },
  /* 第 138 轮（G-08）：崩溃恢复提示与上次位置。 */
  recovery: {
    take: () => invoke("bitbot:recovery:take"),
    dismiss: () => invoke("bitbot:recovery:dismiss"),
    markActive: (payload) => { try { ipcRenderer.send("bitbot:recovery:markActive", payload || {}); } catch (_) {} },
    onNotice: (cb) => {
      const handler = (_e, payload) => { try { cb && cb(payload || {}); } catch (_) {} };
      ipcRenderer.on("bitbot:recovery:notice", handler);
      return () => ipcRenderer.removeListener("bitbot:recovery:notice", handler);
    },
  },
  llmStatus: () => invoke("bitbot:llm:status"),
  llmCatalog: () => invoke("bitbot:llm:catalog"),
  /* 某家 provider 的模型清单（实时 /models → 6h 缓存 → 目录兜底）。 */
  llmModels: (provider, opts) =>
    invoke("bitbot:llm:models", { provider, force: Boolean(opts && opts.force) }),
  /* 账号与额度：登录态（有没有绑定密钥）+ 供应商余额接口查到的当前额度。 */
  llmQuota: () => invoke("bitbot:llm:quota"),
  /* 模型池 + 优先规则：统一模型池、分档位回退链；带 action 时改规则并落盘 routing.json。 */
  llmRouter: (payload) => invoke("bitbot:llm:router", payload || {}),
  /* 标准协议出口（第 227 轮）：127.0.0.1 回环 OpenAI 兼容网关；密钥只在桌面主进程，列表只回尾 4 位。 */
  llmGateway: (payload) => invoke("bitbot:llm:gateway", payload || {}),
  /* 多账号会话保持（第 227 轮）：账号状态 / 冷却 / 会话刷新；只回掩码，不回明文密钥。 */
  llmAccounts: (payload) => invoke("bitbot:llm:accounts", payload || {}),
  /* 个人实验模式（第 228 轮，默认关闭）：会话凭据导入；token 只写 .env.local，回包只给掩码。 */
  llmExperimental: (payload) => invoke("bitbot:llm:experimental", payload || {}),
  /* 本机账号 / 本机模型授权接入（第 220 轮，Magpie 式）：探测 + 一键接入 / 断开。 */
  llmLocalSources: (payload) => invoke("bitbot:llm:localSources", payload || {}),
  /* 每个本机 Coding Agent 选哪个模型（第 258 轮，Magpie 式 Agents 页）：档位或池 key，落 data/llm/agent_routes.json。 */
  llmAgentRoutes: (payload) => invoke("bitbot:llm:agentRoutes", payload || {}),
  /* 本地 Coding Agent 只读探测（第 224 轮，Phase 0）：只回路径 / 版本 / 状态，不执行任务。 */
  localAgentsProbe: () => invoke("bitbot:localAgents:probe"),
  localAgentsCreate: (payload) => invoke("bitbot:localAgents:createBot", payload || {}),
  localAgentRevertFile: (payload) => invoke("bitbot:localAgents:revertFile", payload || {}),
  localAgentSetPermission: (payload) => invoke("bitbot:localAgents:setPermission", payload || {}),
  /* 驾驶舱：读起步舱/当前布局；带 action 时 mutate 并原子落盘 cockpit.json。 */
  cockpitRead: () => invoke("bitbot:cockpit:read"),
  cockpitSave: (payload) => invoke("bitbot:cockpit:save", payload || {}),
  /* 抓一轮热点源（第 261 轮）：RSS/JSON → events.json；仅用户点「抓取热点」时调用。 */
  cockpitHotCollect: (payload) => invoke("bitbot:cockpit:hotCollect", payload || {}),
  llmUpsertProvider: (payload) => invoke("bitbot:llm:upsertProvider", payload || {}),
  llmSaveSampling: (payload) => invoke("bitbot:llm:saveSampling", payload || {}),
  llmTest: (payload) => invoke("bitbot:llm:test", payload || {}),
  // G-31: build-team-from-URL — fetch a page, extract a team via live LLM, scaffold workspace.
  webfetch: (url) => invoke("bitbot:webfetch", { url }),
  llmExtractTeam: (text) => invoke("bitbot:llm:extractTeam", { text }),
  teamCreateWorkspace: (title, rules, roles) => invoke("bitbot:team:workspace", { title, rules, roles }),
  // G-31 follow-up: read a staged attachment's text for local team extraction.
  file: {
    readText: (p) => invoke("bitbot:file:readText", { path: p }),
  },
  cnStatus: () => invoke("bitbot:cn:status"),
  cnInboundStatus: () => invoke("bitbot:cn:inbound:status"),
  pairing: {
    state: () => invoke("bitbot:pairing:state"),
    token: () => invoke("bitbot:pairing:token"),
    copy: (what) => invoke("bitbot:pairing:copy", what),
    setLan: (enabled) => invoke("bitbot:pairing:lan", enabled),
    code: (payload) => invoke("bitbot:pairing:code", payload),
  },
  /* 机器人管理：渠道列表 / 扫码关联 / 开关 / 解除。
   * 渲染层永远拿不到凭据明文 —— 列表只回 masked 尾 4 位。 */
  channel: {
    list: () => invoke("bitbot:channel:list"),
    beginBind: (payload) => invoke("bitbot:channel:begin-bind", payload || {}),
    setEnabled: (payload) => invoke("bitbot:channel:set-enabled", payload || {}),
    unbind: (payload) => invoke("bitbot:channel:unbind", payload || {}),
  },
  // A3-14 跨网中转设置：get 只回掩码视图，save 把两把凭证交给主进程的
  // secret vault（渲染端拿不到明文，也不会把明文写回 DOM）。
  relaySettings: {
    get: () => invoke("bitbot:relay:settings:get"),
    save: (patch) => invoke("bitbot:relay:settings:save", patch || {}),
    disable: () => invoke("bitbot:relay:settings:disable"),
    // A3-18：跨网配对串（含 client_token 明文）。刻意与 get 分开：
    // get 那条路永远只有掩码，只有用户显式点「生成」才会走到这里。
    bootstrap: () => invoke("bitbot:relay:bootstrap"),
  },
  // A2-5 设备花名册：只读列出已登记设备（含最近活跃），吊销走主进程写同一份文件。
  devices: {
    list: () => invoke("bitbot:devices:list"),
    revoke: (deviceId) => invoke("bitbot:devices:revoke", deviceId),
    remove: (deviceId) => invoke("bitbot:devices:remove", deviceId),
  },
  productStatus: () => invoke("bitbot:product:status"),
  ota: {
    check: () => invoke("bitbot:ota:check"),
    download: () => invoke("bitbot:ota:download"),
    restart: () => invoke("bitbot:ota:restart"),
    status: () => invoke("bitbot:app:updateStatus"),
  },
  // GP-94: renderer asks Host to open an external link (system browser only).
  links: {
    open: (payload) => invoke("bitbot:links:open", payload || {}),
    auditPath: () => invoke("bitbot:links:auditPath"),
  },
  /* 微信公众号（G-32）：配置 + 工作台。渲染层只调这些动作，
     不自己拼请求、不自己判「发成功」。 */
  botAbilities: {
    get: (botId) => invoke("bitbot:bot:abilities:get", botId),
    save: (payload) => invoke("bitbot:bot:abilities:save", payload),
  },
  /* 连接：账号级的授权与凭证都在这层（跟 GitHub 卡同一口径），
     Bot 只声明用哪个连接，不再各存一份 AppID/AppSecret。 */
  connections: {
    list: () => invoke("bitbot:conn:list"),
    save: (payload) => invoke("bitbot:conn:save", payload || {}),
    test: (payload) => invoke("bitbot:conn:test", payload || {}),
  },
  /* 公众号贴图：模板 + 文本 → PNG。spec 见 hosts/shared/wx_card.js。 */
  cards: {
    render: (payload) => invoke("bitbot:card:render", payload || {}),
  },
  wx: {
    status: () => invoke("bitbot:wx:status"),
    sync: () => invoke("bitbot:wx:sync"),
    /* 第 301 轮：主进程弹文件选择器，导入公众号后台导出表（.xlsx/.csv/.tsv）到 history.json。 */
    importHistory: () => invoke("bitbot:wx:import-history"),
    save: (patch) => invoke("bitbot:wx:save", patch || {}),
    list: () => invoke("bitbot:wx:list"),
    board: () => invoke("bitbot:wx:board"),
    article: (id) => invoke("bitbot:wx:article", String(id || "")),
    run: (payload) => invoke("bitbot:wx:run", payload || {}),
    /* 人发完点一下：把「人确认已发」记进 publish.json 并进 track（不调微信接口）。 */
    attest: (id, opt) => invoke("bitbot:wx:attest", Object.assign({ id: String(id || "") }, opt || {})),
    /* 人看一眼后台把阅读数填回来：未认证号拿不到 datacube，这个数只能人给。 */
    metrics: (id, opt) => invoke("bitbot:wx:metrics", Object.assign({ id: String(id || "") }, opt || {})),
    /* 人把「发出去的那条链接」粘过来：主进程打开核实标题与正文，对得上才记已发。 */
    link: (id, text) => invoke("bitbot:wx:link", { id: String(id || ""), text: String(text || "") }),
    /* 首图缩略图：主进程读 cards/cover-01.png 回 data URL（条子上认得出是哪一篇） */
    cover: (id) => invoke("bitbot:wx:cover", String(id || "")),
  },
  secrets: {
    status: () => invoke("bitbot:secrets:status"),
    set: (patch) => invoke("bitbot:secrets:set", patch || {}),
    probeLlm: () => invoke("bitbot:secrets:probeLlm"),
    probeCnChannels: () =>
      invoke("bitbot:secrets:probeCnChannels"),
    runGate: () => invoke("bitbot:secrets:runGate"),
    // GP-99/100/101/102 (§8.3): the secure card's submit path. The reply is a
    // handle + mask; the value is never read back.
    submit: (payload) => invoke("bitbot:secrets:submit", payload || {}),
    vault: () => invoke("bitbot:secrets:vault"),
    remove: (name) => invoke("bitbot:secrets:remove", String(name || "")),
  },
  // GP-106/107 (§8.5): read-only account-managed privacy status; no setter.
  privacy: {
    status: () => invoke("bitbot:privacy:status"),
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
      bridged_channels: Object.keys(CHANNEL_TO_METHOD).length,
      ready: runtimeClient.settled,
    }),
    /* 需要等配置就绪的调用方 await 这个口（不含 token）。 */
    ready: () => loadRuntimeConfig().then(() => ({
      enabled: runtimeClient.enabled,
      url: runtimeClient.url,
      transport: runtimeClient.transport,
    })),
    call: (method, ...args) => runtimeClient.call(method, ...args),
    subscribe: (handler, opts) => runtimeClient.subscribe(handler, opts),
    health: () => runtimeClient.health(),
  },
  /* 第 120 轮（走查 W-01）：本地桌面（不连 runtime）时的需求台兜底。
     显式单独一条通道：不冒充 runtime，调用方自己决定 runtime 不可用时才走它。 */
  issueDesk: {
    call: (method, ...args) => invoke("bitbot:issueDesk:call", { method, args }),
  },
});
