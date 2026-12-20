# Bit Bot 架构与本地数据 README

> 这份文档回答两件事：**系统由哪几层组成、一次对话怎么跑通**；以及**数据到底存在本机哪里**。
> 文中路径都以源码开发态（`<repo>`）为准；装机后的落点不同，见 §3.1。
> 更细的契约：`docs/architecture.md`、`docs/modules.md`、`docs/events.md`、`docs/adr/*`。

---

## 1. 一句话定位

**Product = MoonBit 内核 + 多端 Host。** 内核只做策略与回合编排（纯逻辑、不碰盘、不碰网）；
所有副作用（Shell / FS / 网络 / 模型 HTTP / 渠道 / 审批卡）由 Host 侧的 FFI 执行。
桌面端（Electron）是主窗口，CLI、Android、iOS、Web 运行时壳共用同一颗内核与同一套 Host 契约。

```
┌──────────────────────────── 壳（Presentation）────────────────────────────┐
│ hosts/desktop          Electron 窗口：main.js（进程/IPC/守护）            │
│                        preload.js（桥）· index.html + app_main.js + features/* │
│ hosts/cli_host · hosts/mobile_host · hosts/android · hosts/ios · hosts/web │
└──────────────────────────────────┬────────────────────────────────────────┘
                                   │ IPC / HTTP（/v1/turn 等）
┌──────────────────────────────────▼────────────────────────────────────────┐
│ Host 层（Node，hosts/shared + hosts/desktop 业务模块）                     │
│ · host_ffi.js        effect 执行 / 模型 chat / 目录 / 记忆 / 例程 / 渠道  │
│ · product_surface.js Bot、群、设置、审批；room_orchestrator 群回合编排     │
│ · sessions.js · secret_vault.js · llm_*（adapters/router/quota/budget）    │
│ · 各类 store：memory / journal / routines / connectors / devices …         │
└──────────────────────────────────┬────────────────────────────────────────┘
                                   │ Host FFI（stdin/stdout 行协议 / argv / 回注）
┌──────────────────────────────────▼────────────────────────────────────────┐
│ MoonBit 内核（cmd/desktop_turn、cmd/main；包见 §2）                        │
│ Turn loop · 工具/effect 描述 · 审批策略 · 记忆/例程/技能类型 · 多代理协议  │
│ 不读写文件、不持有模型密钥（子进程 env 会剥掉 BITBOT_LLM_*_KEY）           │
└──────────────────────────────────┬────────────────────────────────────────┘
                                   ▼
                        本地数据面（§3，全部在本机）
   data/ · agent-tools/ · hosts/desktop/.env.local · Electron userData
```

### 一次对话怎么走

1. 渲染层（`hosts/desktop/app_main.js` + `features/*.js`）收集输入，经 `preload.js` 走 IPC 到主进程。
2. 主进程（`main.js` / `room_orchestrator.js`）调 `hosts/shared/run_moon_turn.js`：
   每个回合 spawn 一个 `cmd/desktop_turn`（或从 `kernel_server.js` 的常驻池取一个），把上下文用 argv 传入。
3. 内核产出 effect（`llm_chat`、`shell`、`fs_read`、`channel_send`、`approval_card` …），
   Host 的 `executeHostEffects` 执行后把结果回注内核（`--apply-host-results`），内核继续直到 `end_turn`。
4. 模型请求由 Host 发出（`host_ffi.executeLlmChat` → `llm_adapters` / `llm_router` / `llm_quota`）；
   密钥解析顺序：`当前 provider 自己的 env` → `active.json` → 全局 `BITBOT_LLM_*` → 目录默认。
5. 群聊走 `room_runtime` / `room_dispatch`，按成员扇出子回合；定时任务由 `routine_scheduler` 触发；
   手机/远端经 `runtime_server`（HTTP，设备密钥鉴权）进来，与桌面写同一份数据根。

---

## 2. 代码地图

| 路径 | 角色 |
|---|---|
| `core/` `runtime/` `tools/` `box_host/` `agents/` `memory/` `routines/` `skills/` `connectors/` `channels/` `stores/` `security/` `ui_protocol/` | MoonBit 内核包。`core` 类型/错误/时间；`runtime` turn 状态机；`tools` 仅 Tool/Effect 描述；`box_host` 是 HostAbi 出口（不做策略）；`agents`（含 `cloud`、`task`、`teammates`）子代理协议 |
| `cmd/desktop_turn/` `cmd/main/` | 内核入口：单回合 JSON 行协议 / 启动组装 |
| `hosts/shared/` | Host 层公共模块：`host_ffi.js`（effect 执行、模型、记忆、例程、渠道读写）、各类 store、`run_moon_turn.js`、`kernel_server.js`、`runtime_server.js`、`llm_*.js`、`event_log/event_mirror` |
| `hosts/desktop/` | Electron 壳：`main.js`（窗口/IPC/守护/崩溃恢复/数据根解析）、`preload.js`、`ipc/*`（按域拆的 IPC handler）、`product_surface.js`、`sessions.js`、`secret_vault.js`、`room_orchestrator.js`、渲染层 `index.html` + `app_main.js` + `features/*` + CSS 分层 + `i18n_dict.js`（三语） |
| `hosts/cli_host/` `hosts/mobile_host/` `hosts/android/` `hosts/ios/` `hosts/web/` | 其他 Host 壳：CLI、手机共用 Node runner、原生 Android/iOS、已启动机器的 Web 壳 |
| `hosts/bitbot-mcp/` | 对外 MCP 服务端 |
| `scripts/` | 启动/打包（`start-desktop.sh`、`pack-desktop.sh`、`pack-box.sh`）与门禁（`gate.js` + 约 200 个 `prove_*.js/.mjs/.sh`） |
| `docs/` | 架构/契约/ADR/QA/用户文档；索引见 `docs/README.md` |
| `site/` | 公开章程站静态树（`ai-bot.cc`），不是 Host，也不是内核包 |
| `harness/` `replica/` `deploy/` `examples/` | 评测/克隆/部署/示例素材，不参与产品运行时 |
| `data/` `agent-tools/` `artifacts/` `_build/` | 运行数据、用户技能、QA 产物、MoonBit 构建缓存（§3） |

渲染层是单入口大脚本 + 特性模块：`index.html` 依次加载 CSS 分层 → `i18n_dict.js` → `app_main.js` → `features/index.js`（ESM）→ `ui_v16.js`。
新界面逻辑放 `hosts/desktop/features/<name>.js/.css`；样式只用 `--ark-*` 主题 token（`prove_ui_tokens` 棘轮守着 `!important`/hex/行内字号）。

---

## 3. 本地持久化（重点）

**没有云端账号体系，也没有远程数据库：会话、群、Bot、记忆、例程、模型凭据、用量全部落在本机。**
账号是"设备密钥对 + 本地 profile"，不是 SaaS 账号。

### 3.1 数据根在哪（三级优先级）

| 运行方式 | `DATA_ROOT` | `agent-tools/`（兄弟目录） | 密钥文件 `.env.local` |
|---|---|---|---|
| 源码开发（`start-desktop.sh` / 门禁） | `<repo>/data` | `<repo>/agent-tools` | `<repo>/hosts/desktop/.env.local`（并加载 `<repo>/.env.local`） |
| 打包安装（`Bit Bot.app`） | `<userData>/data`（macOS：`~/Library/Application Support/Bit Bot/data`） | `<userData>/agent-tools` | `<userData>/.env.local` |
| 门禁/多实例隔离 | `$BITBOT_DATA_ROOT`（必须是 checkout 的**直接子目录**，内核 cwd 取它的父目录） | 取 `dirname(DATA_ROOT)/agent-tools` | `$BITBOT_ENV_LOCAL` 可单独覆盖 |

- 解析实现：`hosts/desktop/paths.js`（`resolveDataRoot` / `resolveRepoRoot` / `resolveKernelBin`），
  `host_ffi.js` 的 `createHostFfi` 认同一套优先级；`main.js` 在入口算好并显式传给各模块。
- 内核子进程的 cwd = `dirname(DATA_ROOT)`（保证 `moon run` 能解析 `moon.mod`）；
  内核环境变量会剥掉 `BITBOT_LLM_API_KEY` 与 `*/_KEY|_TOKEN|_SECRET`。
- 另一处持久面是 **Electron `userData`**（`app.getPath("userData")`）：Chromium 的 `Local Storage`、缓存、Cookie。
  渲染层只把「纯视图态」放 localStorage（§3.5）。

### 3.2 `data/` 目录地图

> 格式说明：**JSON 快照**（读-改-写、原子替换）、**JSONL**（只追加的事件/账本）、**文件**（原样落盘）。
> 写入方列的是主责模块，不是唯一调用点。

#### 对话与协作

| 路径 | 内容 | 写入方 | 格式 |
|---|---|---|---|
| `desktop/sessions.json` | 私聊会话与消息（含消息 id） | `hosts/desktop/sessions.js` | JSON |
| `desktop/rooms.json` | 群/房间元数据（成员、标题、置顶等） | `product_surface.js` | JSON |
| `rooms/<roomId>/events.jsonl` | 房间事件流（消息、任务、状态变更，含 `seq`） | `product_surface.js` / `task_dag.js` | JSONL |
| `desktop/room-deliverables/<room>/` | 群成员交付物（从私人工位搬来的真文件） | `room_delivery.js` / `product_surface.js` | 文件 |
| `desktop/tasks.json` | 任务板（待办/进行/完成） | `product_surface.js` | JSON |
| `agents/sections/*.json`、`agents/room-turns.jsonl` | 群的段落记录、成员回合账 | `product_surface.js` / `host_ffi.js` | JSON / JSONL |
| `agents/inbox/` `agents/outbox/` `agents/handoffs/` `agents/subagent-results/` | 多代理派活、交接、子代理结果 | `host_ffi.js` / `product_surface.js` | 文件/JSON |
| `dags/<roomId>/<dagId>.json` | 任务 DAG（依赖/状态） | `task_dag.js` | JSON |
| `goals/goals.json` | 目标对象（open/blocked/done + 证据） | `goal_store.js` | JSON |

#### Bot、账号与记忆

| 路径 | 内容 | 写入方 | 格式 |
|---|---|---|---|
| `desktop/bots.json` | Bot 列表与资料（主 Bot、角色、模型等）；多进程按 id 合并 + `.lock` | `product_surface.js` | JSON |
| `desktop/bot-templates.json` `bot-abilities.json` | 模板与能力开关 | `product_surface.js` | JSON |
| `consent/profile`: `desktop/account-profile.json`、`memory/profile-vault.json` | 本地账号 profile（名字/邮箱/资料） | `product_surface.js` / `host_ffi.js` | JSON |
| `agents/<botId>/state.json` | 每个 Bot 的运行态/档案快照 | `host_ffi.js` | JSON |
| `agents/<botId>/memory.json`、`memory_events.jsonl` | 分层记忆（episodic/semantic/procedural）与遗忘审计 | `agent_memory.js` | JSON / JSONL |
| `memory/desktop-host.json` | 会话级键值记忆 | `host_ffi.js` | JSON |
| `memory/shared-scopes.json`、`memory/shared-reads/` | 跨 Bot 共享记忆域与读取记录 | `host_ffi.js` | JSON / 文件 |
| `memory/updates.jsonl`、`recalls.jsonl` | 记忆写入/召回审计（每次带 `vault_path`、`pretend_*:false`） | `host_ffi.js` | JSONL |

#### 模型（供应商、路由、用量）

| 路径 | 内容 | 写入方 | 格式 |
|---|---|---|---|
| `llm/providers.json` | 供应商目录（名称、`base_url`、模型清单、`env_key`；**不落密钥**） | `host_ffi.js` | JSON |
| `llm/active.json` | 当前 provider/model、采样参数、可选的 active key | `host_ffi.js`（`llm_set_model` / `saveSampling`） | JSON |
| `llm/chats.jsonl` | 每次模型调用的用量账本（token/usage） | `llm_budget.js` / `host_ffi.js` | JSONL |
| `llm/turns/chat-*.json`、`llm/models-cache/<provider>.json` | 每次模型调用的回合回执（`mode`/`ok`/`provider_id`/`model`/`finish_reason`/错误……）；`/models` 的 6 小时缓存 | `host_ffi.js` | JSON / 文件 |
| `llm/budget.json`、`llm/prices.json` | 预算阈值、可选价格表 | `llm_budget.js` | JSON |
| `llm/local_links.json` | 本机模型来源探测结果 | `llm_local_sources.js` | JSON |
| `desktop/llm-usage.json` | 按周的用量汇总（供用量页读取） | `host_ffi.js` | JSON |
| 账号额度 | **不落盘**：每次打开模型中心经 `bitbot:llm:quota` 实时向供应商余额接口查（DeepSeek / Moonshot / OpenRouter；其余如实"不可查"） | `llm_quota.js` | — |

#### 例程、技能、插件、连接器

| 路径 | 内容 | 写入方 | 格式 |
|---|---|---|---|
| `routines/host-routines.json` | 定时/事件例程行（同 id 去重合并） | `routine_store.js` / `host_ffi.js` | JSON |
| `routines/webhooks/last_wake.txt`、`routines/drafts/` | webhook 唤醒水位、草稿 | `host_ffi.js` | 文件 / JSON |
| `agent-tools/skills/` | **用户/学习型技能**（与 `data/` 平级，避免和内置技能混在一起） | `host_ffi.js` | 文件 |
| `data/skills/` | 技能清单缓存（`list-*.json`）、技能写入记录 | `host_ffi.js` | JSON |
| `plugins/<id>/bitbot.plugin.json`、`install.json`、`audit.jsonl` | 已安装插件清单、授权记录、安装审计 | `plugin_manifest.js` | JSON / JSONL |
| `connectors/` | 各连接器状态（OAuth 态、`mcp-*` 发现/命名空间/调用缓存、`finance-calls.jsonl`、`probes.jsonl`） | `host_ffi.js` / 连接器模块 | JSON / JSONL |

#### 凭据、审批与安全

| 路径 | 内容 | 写入方 | 格式 |
|---|---|---|---|
| `secrets/vault.json` + `vault.key`（或 `vault.key.protected`） | AES-256-GCM 加密的密钥保险库；key 用 OS 钥匙串/`safeStorage` 保护，`.protected` 存在时不留明文 key | `secret_vault.js` | 密文 JSON |
| `hosts/desktop/.env.local`（打包：`<userData>/.env.local`） | 白名单内的模型 key、渠道 token 等环境变量（热加载；`.gitignore` 掉） | `env_local.js` / `main.js` | KEY=VALUE |
| `desktop/bot-secrets.json` `connection-secrets.json` `relay-secret` `host/turn-token` | Bot 级密钥、连接器密钥、中继密钥、运行时共享口令 | `main.js` / `host_ffi.js` | JSON / 文件 |
| `credentials/vault.json` + `fills.jsonl` | 网站登录**元数据**（domain/username，绝不含明文密码）与填充审计 | `host_ffi.js` | JSON / JSONL |
| `approvals/queue.jsonl` | Host 审批队列（需要人批的动作） | `host_ffi.js` | JSONL |
| `desktop/pending-approvals.jsonl` `approvals.log.jsonl` `approval-rules.json` | 桌面待批队列、审批日志、记住的允许/拒绝规则 | `product_surface.js` | JSONL / JSON |
| `desktop/cu-locks/` | Computer-use 会话锁 | `product_surface.js` | 文件 |
| `device/permission-cards.jsonl`、`compliance/content-blocklist.txt` | 设备权限卡、内容黑名单 | `host_ffi.js` | JSONL / 文本 |

#### 设备、多端与远程

| 路径 | 内容 | 写入方 | 格式 |
|---|---|---|---|
| `host/devices.json` | 设备花名册 + 设备公钥（"账号 = 设备密钥对"），吊销同源 | `device_keys.js` / `cn_inbound_server.js` | JSON |
| `runtime/devices.json` | 运行时 HTTP 服务侧的设备表 | `runtime_server.js` | JSON |
| `device/tools-*.json` | 设备工具清单缓存（按调用落盘） | `host_ffi.js` | JSON |
| `desktop/pairing.json` `bridge.json` `relay.json` `connections.json` `mobile-remote.html` | 配对、桥接、中继与远程页配置 | `main.js` / `desktop_pairing.js` | JSON / HTML |

#### 渠道与内容 / 其他域数据

| 路径 | 内容 | 写入方 | 格式 |
|---|---|---|---|
| `voice/`、`vc-<id>.json` | 语音会话与通话回执（`voices` / 通话摘要） | `host_ffi.js` / `app_main.js` | JSON / 文件 |
| `wechat-mp/` | 公众号内容流水线（文章、草稿、封面、卡片、数据复盘） | `wechat_*.js` | JSON/媒体文件 |
| `mail/` `calendar/` `voice/` `media/` | 邮件草稿与缓存、日历事件、语音会话与媒体、生成媒体 | `host_ffi.js` 等 | JSONL / 文件 |
| `delivery/` | `send-to-user.jsonl`、外发反应、Markdown/React 渲染缓存 | `host_ffi.js` / `send_to_user_surface.js` | JSONL |
| `journal/` | `events.jsonl`、`appends/`、`queries/`、`host-delivery.jsonl`、`inbound-reactions.jsonl`、`computer-use/` | `host_ffi.js` | JSONL / JSON |
| `workspaces/<botId>/<workspaceId>/` | 每个 Bot 的独立工位（`meta.json` + 文件），A/B 隔离 | `agent_workspace.js` | 文件 |
| `workspace/` | 上传文件（`uploads/`）与群工作区（按团队名分目录） | `room_orchestrator.js` / `product_surface.js` | 文件 |
| `artifacts/<room>/report-*.json` | 群产物登记（`/v1/artifacts` 供给手机/远端） | `host_ffi.js` / `cn_inbound_server.js` | JSON |
| `desktop/settings.json` | 应用设置：外观、语言、时区、本地执行、通知、未读、侧栏、搜索默认 | `product_surface.js` / `appearance_set` effect | JSON |
| `settings/` | Host 侧偏好：`notify.json`、`local-execution.json`、`panel.json`、`opens.jsonl`、`ops/`，以及每次检查更新的回执 `update-status-<id>.json` | `host_ffi.js` | JSON / JSONL |
| `todos/checklist.json` | 清单（`items[]`：id/title/status/updated_at） | `host_ffi.js` | JSON |
| `agent-context/<agent>__<scope>.ctx` | 跨进程回合上下文（ADR 0011：`load_context`/`save_context` 落盘） | `run_moon_turn.js` / `host_ffi.js` | 文件 |
| `desktop/cockpit.json` `tasks` 视图等 | 指挥台视图配置 | `app_main.js` / `product_surface.js` | JSON |
| `exports/` | Bot 导出包（可分享模板/完整包） | `host_ffi.js` | JSON/文件 |
| `box/` `host-tools/` `tmp/` | Box 模拟环境（chrome/clock/doctor/env）、文件/Shell/Webfetch 工具产物、临时文件 | `host_ffi.js` | 可重建 |

#### 运行期、遥测与可清理项

| 路径 | 说明 | 默认是否可删 |
|---|---|---|
| `desktop/run_state.json` | 崩溃恢复标记（`running`/`pid`/`active_session`），启动时检测上次非正常退出 | 删了只丢恢复提示 |
| `host-tools/` `tmp/` `traces/` `latency/` `models-cache/` `desktop/frames/` | 工具产物、临时文件、回合 trace、时延账、模型清单缓存、截图帧 | 可删（自行重建） |
| `machines/list-*.json`、`credentials/list-*.json`、`skills/list-*.json`、`device/tools-*.json`、`connectors/probe-*.json`、`routines/daemon-sweep-*.json`、`settings/update-status-*.json` | 每次调用落盘的缓存/探针/巡检/更新回执，会随使用增长（实测 `credentials/list-*.json` 与 `settings/update-status-*.json` 已各积了数十份） | 可删 |
| `audit/` | 审计输出目录（当前基本为空） | 可删 |

### 3.3 写入一致性与并发

- **原子写**：JSON 快照一律"写临时文件 → rename"（各 store 内部 `atomicWrite`），不留半截 JSON。
- **跨进程锁**：`hosts/shared/data_lock.js` 用 `O_EXCL` 建锁文件，桌面与运行时服务同时写 `sessions/rooms` 时串行化；`bots.json` / `rooms.json` 另按面分 `.lock` 并做按 id 三方合并。
- **只追加**：`*.jsonl` 事件/账本只 append，不改写历史；`seq` 单调（`docs/events.md`）。
- **事件镜像（可选，默认关）**：`BITBOT_EVENT_DUAL_WRITE=1` 时把 `sessions.json` / `rooms.json` / `pending-approvals.jsonl` 的变化以增量事件写入 SQLite（`data/events/desktop-events.sqlite`，`node:sqlite`，零原生依赖）；关着时不建库、不加载模块。读侧仍以 JSON 快照为真源（事件读模型是 T1-04 方向）。
- **粗粒度分工**：模型相关在 `data/llm/`，Bot/群/审批在 `data/desktop/`+`data/agents/`，设备在 `data/host/` 与 `data/runtime/`，域名数据各占一目录。

### 3.4 密钥与隐私边界

- 模型供应商密钥**不进 `data/` 明文**：要么在 `.env.local`（白名单键，`hosts/shared/env_local.js` 统一解析、热加载），要么进 `secrets/vault.json`（AES-256-GCM；`vault.key.protected` 由系统钥匙串/safeStorage 保护）。
- 内核进程拿不到模型密钥（`run_moon_turn.js` 启动子进程时剥离 `BITBOT_LLM_*_KEY`）。
- 账号是本地 profile（`host_ffi` 的 `account_*` effect）；隐私模式只做"能验证才说已验证"的三态报告（`privacy_status.js`），不在本地假装开关。

### 3.5 渲染层本地存储（Electron userData）

Chromium 的 localStorage 只放**纯视图态**，丢了不影响数据：

| 键 | 含义 |
|---|---|
| `bitbot.lastSessionByBot.v1`、`bitbot.lastRoom` | 每个 Bot 上次打开的会话 / 上次所在群 |
| `bitbot.sidebar.collapsedGroups`、`bitbot.sidebar.seenGroups` | 侧栏折叠与已读分组 |
| `bb.ark.ip.sections`、`bb.ark.ri.sections` | 信息面板 / 房间检查器的折叠态 |
| `bb.ark.onboarding.seen` | 新手引导已读 |
| `bitbot.issueCards.v1` | 需求卡片的本地缓存 |

持久设置（外观、语言、时区、本地执行策略、通知、侧栏等）在 `data/desktop/settings.json`，由 Host 侧维护并回显。

### 3.6 备份与迁移

- **该备份**：`data/`（至少 `desktop/`、`agents/`、`memory/`、`llm/`、`routines/`、`skills/`、`workspaces/`、`wechat-mp/`、`secrets/`、`connectors/`）、`agent-tools/`、`.env.local`。
- **不用备份**：`_build/`、`hosts/desktop/node_modules/`、`hosts/desktop/dist/`、`hosts/desktop/build/`、`data/tmp/`、`data/host-tools/`、`data/llm/models-cache/`、`data/traces/`、`artifacts/`。
- **隔离调试**：`BITBOT_DATA_ROOT=<repo>/data-probe BITBOT_ENV_LOCAL=/tmp/probe.env`（门禁所用，见 `scripts/electron_env.mjs`）。

---

## 4. 模型接入与账号额度

- **供应商目录**：`hosts/shared/llm_providers.js`（内置目录，不存密钥）+ `data/llm/providers.json`（可自定义端点）。
- **适配器注册**：`hosts/shared/llm_adapters.js` — `openai_compatible`（API Key）与 `workbuddy_cloud`（账号型，需要公开配置，未授权即 `requires_login`，不假装接通）。
- **路由与回退**：`hosts/shared/llm_router.js` 用目录 + 6 小时模型缓存同步汇总统一路由表；`llmFallbackConfigs` 做同家换模型与跨家回退（各家用自己的 key）。
- **账号与额度**：`hosts/shared/llm_quota.js` —— 账号 = 供应商 + 凭据（绑定密钥即已登录）；额度只向供应商余额接口真实查询（DeepSeek `/user/balance`、Moonshot `/v1/users/me/balance`、OpenRouter `/api/v1/credits`），其余供应商如实标注不可查；返回值只带密钥尾 4 位。
- **预算**：`llm_budget.js` 读 `data/llm/chats.jsonl` 账本与可选价格表，超阈值在下一次调用前硬停（不编造花费）。

---

## 5. 安全与审批

- Kernel 决定 effect 的"是否改状态 / 要不要问人"（`hosts/shared/effect_kinds.js` 是策略单一真源），Host 执行前过审批闸；不可逆/外发动作（`mail_send`、`channel_send`、`computer_use`、`mcp_call`）默认 `ask`。
- 审批结果落 `approvals/queue.jsonl` / `desktop/pending-approvals.jsonl`，记住的规则落 `desktop/approval-rules.json`。
- 未受信内容走 fence 与 Auto-review 策略（`untrusted_fence.js`、`security/` 包）；模型不能凭 `approved` 参数自授审批（`host_approval_gate.js`）。
- 外部动作如实报"没真发/有残差"，不静默降级或假装投递成功。

---

## 6. 多端与运行时服务

| 入口 | 说明 |
|---|---|
| 桌面 | `bash scripts/start-desktop.sh`（源码）；`scripts/pack-desktop.sh` 打安装包 |
| CLI | `node hosts/cli_host/run_turn.js --machine-kind android "…"` |
| 手机壳 | `hosts/android`、`hosts/ios` 经 `mobile_host` 共用同一 Host；配对/投递镜像落 `data/device/*-mirrors` |
| 运行时 HTTP | `hosts/shared/runtime_server.js`（`/v1/turn`、`/v1/artifacts` 等，设备密钥鉴权）；`hosts/web` 是它配套的 Web 壳 |
| 对外 MCP | `hosts/bitbot-mcp/` |

设备身份 = 密钥对（`hosts/shared/device_keys.js`，公钥入 `data/host/devices.json`），不是 SaaS 账号。

---

## 7. 质量门禁（提交前必读）

```bash
export PATH="$HOME/.moon/bin:$PATH"
moon check && moon test                      # 内核
node scripts/gate.js --list                  # 查看可点名的门
node scripts/gate.js prove_llm_adapters      # 单门（本轮新增的模型账号/额度门禁在这里）
bash scripts/smoke_grok_desktop_parity.sh    # 全量矩阵（L1 快 / L2 用户旅程 / L3 重）
```

- 门禁分层与归属：`scripts/gate_tiers.json`；窄门入口：`scripts/gate.js`。
- 架构棘轮：`scripts/prove_architecture_health.js`（巨型文件行数只许降，如 `hosts/shared/host_ffi.js` ≈ 29.5k 行、`hosts/desktop/app_main.js` ≈ 26k 行）；`prove_ui_tokens.js`（`!important` / hex / 行内字号只许降）。
- 三语字典一致：`prove_i18n_render.js` 与架构门禁 AH-11a；打包闭包：`prove_box_pack_list.js` / `prove_box_pack_closure.js` / `scripts/pack-box.sh` 的 shared 清单要同步。

---

## 8. 已知边界与架构债（如实）

1. **两个巨型文件**：`hosts/shared/host_ffi.js`、`hosts/desktop/app_main.js` 行数超架构基线，新逻辑应外移到独立模块（如 `llm_quota.js`、`features/*.js`）。
2. **`data/` 混放主数据与缓存**：`list-*.json`、`probe-*.json`、`models-cache/` 等按调用生成的缓存会持续增多，需要定期清理；本 README 已把它们单列。
3. **事件溯源只到"双写旁路"**：SQLite 事件库默认关闭，读侧仍是 JSON 快照（T1-04 方向）。
4. **WorkBuddy 账号登录（OAuth）未接通**：账号型适配器需要 WorkBuddy 云服务授权（`publicConfig`），目前是 `requires_login`，不伪造已登录或额度。
5. **旧文档漂移**：`docs/architecture.md` 仍写着 "WASM Kernel / preferred_target = wasm"，现行是 native FFI（ADR 0002 已更新）；以本 README 与 `docs/adr/` 为准。

---

## 9. 延伸阅读

- `docs/README.md` — 文档总索引
- `docs/architecture.md` / `docs/modules.md` — 架构与包约定
- `docs/events.md` — 事件模型（seq / 幂等 / 折叠）
- `docs/adr/0002-wasm-host-boundary.md` — 内核与 Host 边界（现行 native FFI）
- `docs/adr/0011-agent-context-persistence.md` — 跨进程上下文持久化
- `docs/host-ui-contract.md`、`docs/design/` — 界面契约与设计交付
- `hosts/README.md` — 各端 Host 与 HostAbi 说明
