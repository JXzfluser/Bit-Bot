"use strict";

/**
 * 界面 ↔ 运行时 的覆盖度账本（阶段 3 的判据，不是装饰）。
 *
 * 换管道的风险不在"能不能换"，而在"换到一半，有一半按钮悄悄不工作了"。
 * 所以这里把三件事钉成数字：
 *   1. 渲染层（index.html + app_main.js + features/*）到底调了哪些 `bitbot.*`，各几次；
 *   2. 这些调用里，多少个已经有运行时方法接得住（或明确归壳）；
 *   3. 还有哪些没接 —— 按调用次数排序打出来，下一批补哪个不用猜。
 *
 * 判据是**只增不减**：覆盖数低于本文件记的门槛就红。这样"今天能跑"不会在某次
 * 重构后变成"昨天还能跑的按钮今天没反应"而没人发现。
 */

const fs = require("fs");
const path = require("path");
const { readMainSource } = require("./lib_main_source");
const { readUiSource } = require("./lib_ui_source");

const REPO = path.resolve(__dirname, "..");
/* 渲染层源 = index.html + i18n_dict + app_main.js + features/*（第 151/152 轮外移后，
   只读 index.html 会量到 0 个调用点 —— 第 161 轮改读合并源）。 */
const PRELOAD = path.join(REPO, "hosts", "desktop", "preload.js");
const SERVER = path.join(REPO, "hosts", "shared", "runtime_server.js");

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log("  ✓ " + name);
  } else {
    fail += 1;
    console.log("  ✗ " + name + (detail === undefined ? "" : "  " + JSON.stringify(detail)));
  }
}

/* 渲染层路径 → 运行时方法。左边是界面里写的，右边是 /rpc 的 method。
   名字不一致的地方（cancelTurn / llmStatus / cnStatus）正是最容易漏的地方。 */
const BINDINGS = {
  readArtifact: "readArtifact",
  saveArtifact: "saveArtifact",
  "artifacts.reviewByBot": "artifacts.reviewByBot",
  exportText: "exportText",
  "surface.read": "surface.read",
  "loopInbox.list": "loop.inbox.list",
  "loopInbox.answer": "loop.inbox.answer",
  "loopInbox.start": "loop.inbox.start",
  "sessions.list": "sessions.list",
  "sessions.get": "sessions.get",
  "sessions.create": "sessions.create",
  "sessions.setActive": "sessions.setActive",
  "sessions.rename": "sessions.rename",
  "sessions.delete": "sessions.delete",
  "sessions.append": "sessions.append",
  "sessions.react": "sessions.react",
  "rooms.task.steer": "rooms.task.steer",
  "rooms.task.reassign": "rooms.task.reassign",
  "rooms.task.cancel": "rooms.task.cancel",
  "bots.list": "bots.list",
  "bots.detail": "bots.detail",
  "rooms.list": "rooms.list",
  "rooms.create": "rooms.create",
  "rooms.orchestrate": "rooms.orchestrate",
  "tasks.list": "tasks.list",
  "settings.get": "settings.get",
  "settings.set": "settings.set",
  turn: "turn",
  cancelTurn: "turn.cancel",
  "turn.approval": "turn.approval",
  "templates.list": "templates.list",
  "templates.create": "templates.create",
  "secrets.status": "secrets.status",
  "secrets.set": "secrets.set",
  llmStatus: "llm.status",
  cnStatus: "cn.status",
  "plugins.list": "plugins.list",
  "plugins.manifest": "plugins.manifest",
  "assistant.packs": "assistant.packs",
  "attachments.preview": "attachments.preview",
  "bots.op": "bots.op",
  "bots.setGroup": "bots.setGroup",
  "approvals.listPending": "approvals.listPending",
  "approvals.decide": "approvals.decide",
  "activity.list": "activity.list",
  "approvals.listRules": "approvals.listRules",
  "approvals.removeRule": "approvals.removeRule",
  "approvals.rule": "approvals.rule",
  "secrets.probeLlm": "secrets.probeLlm",
  "routines.lifecycle": "routines.lifecycle",
  "computer.state": "computer.state",
  "connections.list": "connections.list",
  "connections.test": "connections.test",
  prompts: "prompts",
  "prompts.list": "prompts.list",
  "prompts.active": "prompts.active",
  "usage.budget": "llm.budget",
  "messages.delete": "messages.delete",
  "plugins.op": "plugins.op",
  llmExtractTeam: "llm.extractTeam",
  "account.status": "account.status",
  "account.signIn": "account.signIn",
  "account.setEmail": "account.setEmail",
  "account.signOut": "account.signOut",
  "account.switchTo": "account.switch",
  "usage.week": "usage.week",
  productStatus: "product.status",
  llmCatalog: "llm.catalog",
  llmModels: "llm.models",
  llmQuota: "llm.quota",
  llmRouter: "llm.router",
  cockpitRead: "cockpit.read",
  cockpitSave: "cockpit.save",
  cockpitHotCollect: "cockpit.hotCollect",
  "bots.setPrompt": "bots.setPrompt",
  "bots.setDeliverable": "bots.setDeliverable",
  "routines.list": "routines.list",
  "agents.state": "agents.state",
  "agents.workspace": "agents.workspace",
  "file.readText": "file.readText",
  webfetch: "webfetch",
  "dags.get": "dags",
  "skills.list": "skills.list",
  "messages.regenerate": "messages.regenerate",
  "routines.op": "routines.op",
  "secrets.probeCnChannels": "secrets.probeCnChannels",
  answerLoopApproval: "turn.approval",
  teamCreateWorkspace: "team.createWorkspace",
  boot: "boot",
  "approvals.denyReceipt": "approvals.denyReceipt",
  "approvals.runAllowed": "approvals.runAllowed",
  "botAbilities.get": "botAbilities.get",
  "memory.list": "memory",
  "memory.add": "memory",
  "memory.forget": "memory",
  "privacy.status": "privacy.status",
  "voice.ingest": "voice.ingest",
  "connections.save": "connections.save",
  "plugins.manifest.list": "plugins.manifest",
  "plugins.manifest.install": "plugins.manifest",
  "plugins.manifest.grant": "plugins.manifest",
  "plugins.manifest.enable": "plugins.manifest",
  "plugins.manifest.disable": "plugins.manifest",
  "plugins.manifest.uninstall": "plugins.manifest",
  "plugins.manifest.audit": "plugins.manifest",
  "plugins.toolToggle": "plugins.toolToggle",
  "daemon.status": "daemon.status",
  "wx.list": "wechat.pipeline.list",
  "wx.board": "wechat.pipeline.board",
  "wx.article": "wechat.pipeline.get",
  "wx.attest": "wechat.pipeline.attest",
  "wx.metrics": "wechat.pipeline.metrics",
  "wx.link": "wechat.pipeline.link",
  "wx.sync": "wechat.pipeline.sync",
  /* wx.run 是 Electron 主进程的公众号/洞察动作门面（new/draft/plan/retro/topicAdd/hotTopic…），
     落库的选题动作对齐 wechat.topics.add；其余动作走 wechat.pipeline.*。 */
  "wx.run": "wechat.topics.add",
  llmUpsertProvider: "llm.upsertProvider",
  llmSaveSampling: "llm.saveSampling",
  llmTest: "llm.test",
  "runbooks.list": "runbooks.list",
};

/* 事件订阅：渲染层的 onXxx 不是"方法"，是 SSE 上的一条事件名。
   这里逐条钉住"服务端到底有没有广播它"，免得订阅了一个永远不会来的事件。 */
const EVENTS = {
  onTurnProgress: "turn-progress",
  onAgentLoop: "agent-step",
  onLoopApproval: "loop-approval",
  "rooms.onRoomOrchestrating": "room-orchestrating",
  "rooms.onRoomTurnProgress": "room-turn-progress",
  "rooms.onRoomUpdated": "room-updated",
  "rooms.onRoomsChanged": "rooms-changed",
  onBotsChanged: "bots-changed",
  onSessionsChanged: "sessions-changed",
  onLlmStream: "llm-stream",
  onSettingsChanged: "settings-changed",
};

/* 归壳：这些**不该**有运行时方法。OS 打开文件、任务栏角标、系统托盘、文件选择器、
   SSE 事件订阅 —— 服务端没有屏幕也没有 Dock。留在这里是为了让"没覆盖"这个数字
   不被它们稀释。 */
const SHELL_ONLY = {
  openArtifact: "OS 默认程序打开",
  openExternal: "交给 OS 浏览器打开外链（服务端没有浏览器）",
  "links.open": "同上：工作台热点详情「打开原文」走归壳 links.open（IPC → link_open 纪律，仅 http/https；服务端没有浏览器）",
  "runtime.info": "运行时连没连上，读的是主进程 env，是桌面壳自己的判断",
  "badge.set": "Dock/任务栏角标",
  "attachments.pick": "系统文件选择器",
  "pairing.copy": "剪贴板",
  copyArticleBody: "主进程剪贴板写正文（服务端没有剪贴板，也不回整篇正文）",
  clipboardWriteRich: "主进程剪贴板写纯文本/富文本（服务端没有剪贴板；模型中心复制 Agent 接入片段用它）",
  "wx.status": "公众号配置/能力状态读本机 env 与连接 vault；服务端不持有桌面壳配置，密钥只回掩码视图",
  "pairing.code": "本机配对码（要读硬件）",
  onTurnBusy: "busy 事件（走 SSE，不是方法）",
  "ota.check": "自动更新靠 electron-updater + 打包态",
  "ota.download": "同上（要写入应用目录并重启）",
  "ota.restart": "同上",
  "ota.status": "安装/更新状态读的是打包态元数据",
  pairing: "本机配对依赖桌面入站监听（cnInbound）",
  "pairing.state": "同上",
  "pairing.setLan": "同上（要改本机网卡监听）",
  cnInboundStatus: "入站监听是桌面宿主的能力，服务端未起",
  "channel.list": "手机绑定通道，靠桌面入站",
  "channel.beginBind": "同上",
  "channel.setEnabled": "同上",
  "channel.unbind": "同上",
  "devices.list": "设备名册由入站服务维护",
  "devices.revoke": "同上",
  "relaySettings.get": "中继配置存在本机 vault（OS 钥匙串）",
  "relaySettings.save": "同上",
  "relaySettings.bootstrap": "同上",
  "relaySettings.disable": "同上",
  "secrets.vault": "保险库用 OS 钥匙串加密（safeStorage）",
  "secrets.submit": "同上",
  "secrets.remove": "同上",
  "secrets.runGate": "跑本机验收脚本（bash 子进程）",
  "onChannelBound": "入站事件，服务端未起入站",
  "onApprovalAlwaysAllow": "由 approvals.decide 的回执替代，不再单播",
  llmLocalSources: "本机账号 / 本机模型授权接入（Magpie 式）读的是桌面本机应用的登录态与本机服务（Ollama / Magpie 网关），服务端不持有这些凭据",
  llmGateway: "标准协议出口跑在桌面主进程的 127.0.0.1 回环监听上（OpenAI 兼容 /v1）；网关密钥与监听配置只在本机桌面，服务端不持有",
  llmAccounts: "多账号会话保持读的是桌面本机 .env.local / 本机登录态与冷却记录，服务端不持有这些凭据",
  llmExperimental: "个人实验模式（会话凭据导入）写的是桌面本机 .env.local 与 providers.json，服务端不持有本机会话凭据",
  localAgentsProbe: "本地 Coding Agent（claude/pi/codex/opencode）探测读的是桌面本机可执行文件与版本号，属于桌面工具链；服务端不持有本机 CLI，Phase 0 也不执行任务",
  localAgentsCreate: "创建外援 Bot（kind=local_agent）写的是桌面本机 data/desktop/bots.json，并依赖本机 CLI 登录态；服务端不持有本机 Agent 配置",
  llmAgentRoutes: "本机 Coding Agent 的模型选择存桌面本机 data/llm/agent_routes.json，只驱动 127.0.0.1 网关给本机 CLI 的接入片段；服务端不持有本机 Agent 配置",
  "grok.scan": "Grok 迁移读本机桌面数据目录（hosts/desktop/grok_import）",
  "grok.apply": "同上",
  "github.status": "读本机 gh CLI 的登录态（工具链，不是服务状态）",
  "daemon.ensure": "守护进程交给部署件（systemd），服务端不自建",
  "attachments.stagePaths": "路径来自系统文件选择器（壳）",
  "autostart.get": "开机自启是系统级设置",
  "bots.notify": "系统通知",
  "notify.turn": "系统通知",
  "bots.pickAvatar": "系统文件选择器",
  "computer.frame": "本机屏幕截帧",
  "screenshot.capture": "本机屏幕截取（要系统录屏权限）",
  "media.mic": "麦克风录音",
  "onMenuNewChat": "菜单事件（壳）",
  "onMenuSidebarToggle": "菜单事件（壳）",
  "onFocusSession": "菜单事件（壳）",
  relocalizeMenu: "重建应用菜单（壳）",
  "plugins.manifest.pick": "系统目录选择器",
};

/* 当前门槛：绑定过的调用点。只许涨。 */
const COVERED_FLOOR = 187;

function main() {
  console.log("[1] 读三份事实");
  const html = readUiSource(REPO);
  const server = fs.readFileSync(SERVER, "utf8");

  const methods = new Set();
  const mre = /methods\.set\("([^"]+)"/g;
  let m;
  /* 方法表来源：runtime_server.js + 按域拆出的 hosts/shared/*_methods.js（ADR 0016 巨型文件棘轮）。 */
  const methodSources = [server];
  const sharedDir = path.join(REPO, "hosts", "shared");
  for (const f of fs.readdirSync(sharedDir).sort()) {
    if (f.endsWith("_methods.js")) methodSources.push(fs.readFileSync(path.join(sharedDir, f), "utf8"));
  }
  for (const src of methodSources) {
    mre.lastIndex = 0;
    while ((m = mre.exec(src))) methods.add(m[1]);
  }
  check("运行时方法表读得出来", methods.size >= 30, methods.size);

  console.log("[2] 渲染层到底调了什么（只数调用，不数命名空间）");
  const counts = {};
  const cre = /bitbot\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\s*\(/g;
  while ((m = cre.exec(html))) counts[m[1]] = (counts[m[1]] || 0) + 1;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  check("渲染层调用点数得出", total > 100, total);

  console.log("[3] 绑定表里的方法必须真的存在（防止账本自己骗自己）");
  const dangling = Object.entries(BINDINGS)
    .filter(([, method]) => !methods.has(method))
    .map(([api, method]) => `${api} → ${method}`);
  check("每个绑定都有服务端方法接", dangling.length === 0, dangling);

  console.log("[4] 覆盖度");
  let covered = 0;
  let shell = 0;
  let events = 0;
  const missing = [];
  for (const [api, n] of Object.entries(counts)) {
    if (BINDINGS[api]) covered += n;
    else if (EVENTS[api]) events += n;
    else if (SHELL_ONLY[api]) shell += n;
    else missing.push([api, n]);
  }
  missing.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const pct = total ? ((covered / total) * 100).toFixed(1) : "0";

  console.log(
    `  · 调用点 ${total}：已接 ${covered}（${pct}%）/ 事件 ${events} / 归壳 ${shell} / 未接 ${total - covered - events - shell}`,
  );
  console.log("  · 未接 top10：" + missing.slice(0, 10).map(([k, v]) => `${k}×${v}`).join("，"));

  check(`已接调用点不少于 ${COVERED_FLOOR}（只增不减）`, covered >= COVERED_FLOOR, covered);
  /* 这条才是"搬完了"的定义：每个渲染层调用都得有归属 —— 已接、走事件、
     或明确归壳并写清理由。留一个"说不清"的，就是将来某天按钮不响的来源。 */
  check("没有归属不清的调用（已接/事件/归壳之外为 0）", missing.length === 0, missing.slice(0, 10));

  /* 这几个是"最常用却最容易漏"的，单列出来：它们的名字和渲染层写法不一样
     （cancelTurn / llmStatus / cnStatus），改名时最容易掉。 */
  const mustHave = ["turn", "cancelTurn", "llmStatus", "cnStatus", "readArtifact", "sessions.list"];
  const lost = mustHave.filter((k) => !BINDINGS[k]);
  check("高频且易漏的绑定都还在", lost.length === 0, lost);

  console.log("[5] 岔路口：preload 的通道 → 方法表");
  const preload = fs.readFileSync(PRELOAD, "utf8");
  const bridged = {};
  const bre = /"(bitbot:[^"]+)":\s*"([^"]+)"/g;
  let b;
  while ((b = bre.exec(preload))) bridged[b[1]] = b[2];
  check("岔路口表读得出来", Object.keys(bridged).length >= 40, Object.keys(bridged).length);
  const badBridge = Object.entries(bridged)
    .filter(([, m]) => !methods.has(m))
    .map(([ch, m]) => `${ch} → ${m}`);
  check("每个桥过去的通道都有服务端方法", badBridge.length === 0, badBridge);
  /* 除了岔路口自己那一行回落，preload 里不该再有直连 IPC 的调用 ——
     否则就是"绕过管道偷偷走 IPC"，换管道时那条永远测不到。 */
  const directInvokes = (preload.match(/ipcRenderer\.invoke\(/g) || []).length;
  check("preload 只剩岔路口里一处直连 IPC", directInvokes === 1, directInvokes);
  /* 界面里调过、且已接的方法，必须在岔路口表里 —— 不然"已接"只是账面上的。 */
  const unmapped = [...new Set(Object.values(BINDINGS))]
    .filter((m) => !Object.values(bridged).includes(m))
    /* 这两个是通过 op 分发入口（bitbot:prompts）到达的，通道名不单列 */
    .filter((m) => !["sessions.react", "prompts.list", "prompts.active"].includes(m))
    .slice(0, 10);
  check("已接的绑定都在岔路口表里", unmapped.length === 0, unmapped);

  /* 窗口是 sandbox:true —— preload 里 require 仓内模块会直接炸掉整个
     exposeInMainWorld，界面变成「bitbot is undefined」。这条尺子就是为那次
     真踩到的坑立的：口子必须开在 preload 自己身上。 */
  const mainSrc = readMainSource(REPO);
  const sandboxed = /sandbox:\s*true/.test(mainSrc);
  check("窗口仍是 sandbox:true（所以 preload 不能 require 仓内模块）", sandboxed);
  check("preload 没有 require 仓内共享模块", !/require\(["']\.\.\//.test(preload));
  check("preload 的运行时配置走异步口（ARCH-04：不再 sendSync 阻塞首屏）",
    /ipcDirect\("bitbot:runtime:config"\)/.test(preload) &&
    !/sendSync\(/.test(preload) &&
    /ipcMain\.handle\("bitbot:runtime:config"/.test(mainSrc));

  console.log("[6] 订阅的每个事件都得真有人广播");
  const notBroadcast = Object.entries(EVENTS)
    .filter(([, ev]) => !server.includes(`"${ev}"`))
    .map(([api, ev]) => `${api} → ${ev}`);
  check("事件表里每条都能在服务端找到广播", notBroadcast.length === 0, notBroadcast);

  check(
    "归壳清单里没有混进可服务化的东西",
    !Object.keys(SHELL_ONLY).some((k) => BINDINGS[k]),
    Object.keys(SHELL_ONLY).filter((k) => BINDINGS[k]),
  );

  console.log("");
  console.log(`PASS=${pass} FAIL=${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
