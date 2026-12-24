# 本地 Coding Agent 接入 BitBot：作为 Bot 与外援团队的方案

> 第 212 轮 · 设计提案（未改内核 / 未接真引擎） · 2026-12-19
> 触发：用户问「这个设计需求开发 是否可以把本地的 pi 或者 opencode claude code 等主流的 agent 作为一个 bot 或者组建团队去处理」。
> 关联：`docs/next-target-requirements.md` §8「反面清单」（外包 agent loop 不做）、`docs/non-goals.md`、`harness/reports/2026-12-19-chat-rich-content-reading-design.md`（A25 对话阅读结构）。

---

## 0. 结论（先看这三句）

1. **可以接，而且值得接**；但定位是「**本地执行手 / 外援**」，不是把 BitBot 的 agent loop 外包出去。BitBot 内核仍拥有自己的 loop、审批、记忆与证据链（`docs/next-target-requirements.md` 已把「外包 agent loop」列为反面清单，这条不动）。
2. **推荐路径是「先工具、再 Bot、后团队」**：Phase 1 先把本机已装好的 CLI Agent（Claude Code / OpenCode / Pi / Codex）封装成一个内核工具 `LocalAgent.Run`；Phase 2 再升级成 `kind:"local_agent"` 的外援 Bot，可拉进群聊；Phase 3 才是「内核 Bot 当 PM/验收 + 本地 Agent 当实现/复核」的开发小队，并进需求台闭环。
3. **协议上优先 ACP，其次各家 headless JSON，PTY 只兜底**：OpenCode 原生 `opencode acp`；Claude Code / Codex 有 ACP adapter（ACP v2 Preview 已带 Claude / Codex 适配与后台工作、子代理能力）([ACP Updates](https://agentclientprotocol.com/updates)、[ACP v2 Preview](https://agentclientprotocol.com/announcements/acp-v2-preview))；退一步用 `claude -p --output-format stream-json`([Claude Code Headless](https://code.claude.com/docs/en/sdk/sdk-headless))、`opencode run --format json` / `opencode serve`([OpenCode CLI](https://opencode.ai/docs/zh-cn/cli/)、[OpenCode Server](https://opencode.ai/docs/server))、Pi 的 print/JSON、RPC、SDK 模式([pi.dev](https://pi.dev/))。

---

## 1. 为什么这件事对 BitBot 成立

| 已有底座 | 位置 | 对本地 Agent 的支持含义 |
| --- | --- | --- |
| Bot 数据模型（id / name / job / prompt / 分组 / 置顶） | `data/desktop/bots.json`、`hosts/desktop/product_surface.js` | 加 `kind` + `provider` 字段即可承载「本地 Agent Bot」，UI 侧栏 / 群聊 / 卡片全部可复用 |
| 群聊回合编排（speaker / bot_reply / 任务分派 / 群协作汇总） | `hosts/desktop/product_surface.js`、`hosts/shared/agent_loop_product_wire.js` | 本地 Agent 作为一个成员被点名或分工时，只需把「这个成员的回合」交给外部执行器而不是内核 LLM |
| 需求台 + 指挥台 + 审批卡 + 证据校验 + gate | `hosts/desktop/features/issue_desk_view.js`、`scripts/prove_*.js`、`scripts/gate.js` | 「建单 → 分工 → 执行 → 拿证据 → 人拍板关单」已存在，只缺一个能干活的实现者 |
| Skills / MCP / Box Host ABI / effect gate | `hosts/shared/tool_policy.js`、`hosts/shared/effect_kinds.js` | 审批策略、工具策略、外部进程执行都有明确挂点；本地 CLI 调用属于 host 侧 effect，不塞进 kernel |
| 内核自有 loop + 证据文化 | `docs/agent-core/README.md`、`AGENTS.md` | 内核 loop 继续是默认与差异化；外部 Agent 只是多一种「执行手」provider |

**本轮就是一个天然样本**：需求台布局修复（A26）这种活 —— 读仓库、改 3 个文件、跑 `audit_style` + `prove_issue_desk` + gate、交截图 —— 正是 Claude Code / OpenCode 擅长的「repo 级、验收命令明确」任务；而「为什么改、改哪块、什么算过」的判断仍由内核 PM / 人拍板。

---

## 2. 三层接入：工具 → Bot → 团队

### L0 工具 `LocalAgent.Run`（第一步，风险最低）

- 形态：内核 Bot（如默认「公号主理人」或新「开发搭档」）手里的一个工具，类似现在的 MCP 工具 / 队友 `SendToAgent`。
- 输入：`{ engine, cwd, prompt, mode: "plan"|"workspace"|"ask", timeout_s, session_id? }`
- 输出：`{ final_text, events[], changed_files[], diff_stat, exit_code, engine_session_id, usage }`
- 好处：**内核 loop 一点不动**；PM/记忆/审批/证据全在 BitBot 里；不上线新 Bot 类型，不碰群聊协议。

### L1 Bot `kind:"local_agent"`（外援 Bot）

- `bots.json` 增字段：`kind: "local_agent"`，`provider: { engine: "claude-code"|"opencode"|"pi"|"codex", command, args?, model?, cwd, permission: "plan"|"workspace"|"ask" }`。
- 在对话里和它单聊 = 触发一次 run；在群聊里作为成员 = 被 @ 或分配到工位时执行；转写统一入会话。
- 角色示例：**实现手**（Claude Code，可改本仓）、**复核手**（OpenCode / Pi，只读审查 + 独立视角）、**脚本手**（Pi，小步快跑，token 省）。

### L2 团队（开发小队）

| 角色 | 由谁担任 | 产出 | 约束 |
| --- | --- | --- | --- |
| 产品 / 架构（PM） | BitBot 内核 Bot（当前主会话 / Organizer） | 任务包：目标、改动范围、禁止项（AGENTS.md 红线、不 push）、验收命令、需要人拍板的点 | 不直接写代码 |
| 实现 | `local_agent` Bot（Claude Code 首选） | 补丁 / 改动文件 + 自测输出 | 只在独立 `git worktree` 内改；默认不 push、不提交，交 diff |
| 复核 | 另一个 `local_agent` Bot（OpenCode 或 Pi，换引擎避免同源盲区） | 审查意见 + 独立跑同一组验证命令 | 只读 |
| 验收 | BitBot 内核验收 Bot + 真实 gate 脚本 | 证据卡（audit / prove / gate / 截图） | 证据不全不得关单 |
| 发布 | 人 | 拍板合并 / 发布 | 需求台「做完拿证据给你确认，你点头才关单」 |

**端到端一条需求**：需求台建单 → PM 拆任务包并选执行者 → 宿主给实现 Bot 开 worktree → 实现 Bot 跑完后事件回流到群聊 / 需求卡（正文 + 工作过程折叠 + 改动文件卡）→ 复核 Bot 审 diff 并重跑验证 → 验收 Bot 汇总证据卡 → 人确认 → 关单 / 丢弃 worktree。失败最多重试 N 次，超限转人工。

---

## 3. 引擎适配矩阵

| 引擎 | 首选通道 | 备选通道 | 续聊 | 权限 / 审批 | 备注 |
| --- | --- | --- | --- | --- | --- |
| **Claude Code** | `claude -p --output-format stream-json --input-format stream-json`；或 ACP adapter | Agent SDK | `--resume <session_id>` / `--continue` | `--permission-mode`、`--allowedTools` / `--disallowedTools`、`--permission-prompt-tool` 把审批转回宿主（`--print` 下可用） | headless 文档齐；`--print` 不接受 `--bg/--cloud` 等交互参数 |
| **OpenCode** | `opencode acp`（stdio JSON-RPC，ACP） | `opencode run --format json`；`opencode serve` HTTP API + `opencode run --attach` | `--session <id>` / `--continue` / `--fork` | `--auto`（自动批准）**默认禁用**；ACP 下走权限请求 | `opencode acp` 支持内置工具、MCP、AGENTS.md、权限；`serve` 有 OpenAPI + Basic Auth |
| **Pi** | print / JSON 模式；RPC 模式或 SDK 嵌入 | 终端 PTY（不推荐） | 由 Pi 会话存储 / RPC 管理 | 默认工具 read / bash / edit / write；`--tools` / `--no-tools` 可裁剪 | 极简 harness，注意有两个 npm 包名，以 pi.dev 官方安装说明为准 |
| **Codex CLI** | ACP adapter（ACP v2 Preview 已含 Codex adapter） | headless JSON | 由 adapter 管理 | 由 adapter / CLI 权限模式 | 可选，后补 |

**适配层硬要求**：每条引擎都要先做**能力探测**（`which <bin>` → `--version` → 必要 `--help` 查 flag），adapter 不假设固定版本；启动失败 / 未登录 / 版本不支持要给明确人话卡片与下一步，不留白。

---

## 4. 事件归一化（所有引擎 → 同一套 BitBot 事件）

```text
{ type: "run.started",   runId, engine, cwd, model }
{ type: "text.delta",    text }
{ type: "tool.start",    name, inputSummary }
{ type: "tool.end",      name, status: "ok"|"fail", outputSummary }
{ type: "plan.update",   items: [{ text, state }] }
{ type: "permission.request", id, tool, command, scope, options: ["allow_once","allow_always","deny"] }
{ type: "file.change",   path, kind: "add"|"edit"|"delete", diff }
{ type: "run.finished",  exitCode, finalText, engineSessionId, usage: { tokens, costUsd? } }
{ type: "run.error",     code, message }
```

映射到桌面端（沿用 A25 阅读结构）：

| 归一化事件 | 界面呈现 |
| --- | --- |
| `text.delta` / `finalText` | 助手正文（760 阅读列，Markdown） |
| `tool.*` / `plan.update` | 折叠成一行 `.ark-worklog`「工作过程 · N 步 · 42s」，点开看步骤/命令/截断输出 |
| `file.change` | 交付物托盘里的对象卡（文件名 + +12 −3 + 「看 diff / 保存」），不把整段 diff 糊在正文 |
| `permission.request` | 审批卡（标题「Claude Code 想运行：npm test」，按钮「允许一次 / 总是允许这类 / 拒绝」），超时按拒绝处理 |
| `run.finished` + 验证输出 | 证据卡（退出码、耗时、token/费用、跑了哪些命令） |
| `run.error` | 诚实错误卡（未安装 / 未登录 / 超时 / 进程被杀），带「重试 / 换引擎 / 看日志」 |

---

## 5. 权限、安全与边界（不可省）

1. **默认最小权限**：`plan`（只读、只出方案）或 `workspace`（仅允许改指定工作目录）；**绝不默认** `--auto`、`--dangerously-skip-permissions`、`--yolo` 一类全自动开关。
2. **审批沿用 BitBot 的闸门**：push、删除、发消息、装依赖、联网、改 `data/`、动凭据 —— 全部回到现有 effect gate / 审批卡 / 人工拍板。
3. **凭据隔离**：用用户本机 CLI 自己的登录态，BitBot 不读、不存、不转发其 token；子进程环境变量走白名单，不带 `bot-secrets` / 模型 key。
4. **目录与进程隔离**：cwd 必须是用户显式授权的白名单目录；并行任务一律 `git worktree` 各自开分支，不共享工作区；子进程独立进程组，超时 kill 整棵树；输出限流截断。
5. **注入面**：仓库文件、issue 正文、网页内容都按不可信输入处理；外部 Agent 自己发起的权限请求也要能被宿主拦截。
6. **审计与成本**：每次 run 落一条事件日志（引擎、cwd、参数摘要、diff 哈希、退出码、token/费用、耗时）；设单次超时与并发上限。
7. **禁止项写进任务包**：不 push、不改 `data/`、不碰密钥、不跳过 `audit_style` / `gate` / `moon test` 证据；AGENTS.md 与 ADR 0016 红线原样塞给实现 Bot。

---

## 6. UI 设计（Sand 语言）

| 面 | 设计 |
| --- | --- |
| 连接入口 | 模型中心 / 设置新增「本地 Agent」段：自动检测本机 `claude` / `opencode` / `pi` / `codex`，每行 = 32px 图标块 + 名称 + 路径/版本（12px 弱文）+ 状态胶囊（`就绪` good / `未登录` warn / `未安装` 灰）+「测试连接」ghost 胶囊 |
| 新建 Bot | 模板卡新增「本地 Agent（外援）」：选引擎、选工作目录、写角色 prompt、权限三段控件 `只读方案 / 可改本仓 / 每步都问`（默认中间） |
| 侧栏行 | 复用 `.sess-row`，头像右下角加 12px 引擎角标；副行显示引擎 · 就绪/运行中 |
| 对话内 | 同 A25：正文 + `.ark-worklog` 折叠 + 交付物托盘（diff 文件卡）；执行中状态行「Claude Code 正在改 hosts/desktop/...」 |
| 审批卡 | 复用现有审批卡组件：命令摘要 + 范围 + 允许一次 / 总是允许 / 拒绝；超时显示已拒绝 |
| 需求台 | 卡片增加「执行者」标签（Bot 名 + 引擎图标）与「证据」折叠区；主区保持 780 列 |
| 文案 | 三语进 `i18n_dict.js`（如 `laConnectTitle`、`laReady`、`laNeedLogin`、`laNotInstalled`、`laTestConn`、`laPermAllowOnce`、`laPermAllowAlways`、`laPermDeny` 等）；英文无中文 |

---

## 7. 分阶段落地与验收

| 阶段 | 范围 | 关键改动 | 验收标准 |
| --- | --- | --- | --- |
| **Phase 0（第 224 轮已落地）** | 只读探测 + 模型中心「本地 Agent 外援引擎」段 | `hosts/shared/local_agents_probe.js`（纯模块：bin 候选目录 + `--version`，超时 3s）+ `hosts/desktop/ipc/local_agents.js` 只读域 + preload `localAgentsProbe` + `features/model_center.js` 段 + 三语 + `prove_local_agents.js` 47/0 | 三态 `ready`/`not_found`/`unavailable` → 胶囊 `online`/`muted`/`warn`；已装 → 版本 + `就绪`；不执行任何用户任务；不读凭据、不落盘；`audit_style` 0；gate 不新增红 |
| **Phase 1** | `LocalAgent.Run` 工具 + 首个引擎（OpenCode 或 Claude Code headless JSON）+ 审批卡 + 事件折叠 + diff 托盘 | 新 `hosts/shared/local_agent/{runner,events,adapters/*}.js`（host 侧，不进 kernel）+ 内核工具注册 + feature 卡片；`fake` CLI 脚本（node）作确定性门禁 | 用假 CLI 跑通：文本流 → 正文；工具 → `.ark-worklog`；diff → 文件卡；权限请求 → 审批卡可允许/拒绝；失败/超时有人话；不 push |
| **Phase 2** | ACP 统一通道（`opencode acp`；Claude / Codex ACP adapter）+ 续聊 + 会话配置 | ACP client（stdio JSON-RPC，initialize / session/new / session/prompt / session/update / permission + cancel） | 同一套接口挂 ≥2 个引擎；换引擎只换 adapter；中断可取消；会话可续 |
| **Phase 3** | `kind:"local_agent"` Bot + 群聊成员 + 需求台分工 + worktree 隔离 + 复核 Bot + 证据卡 + 「开发小队」模板 | bots.json schema、`product_surface.js` 回合路由（本地 Bot 走宿主 runner）、issue_desk 执行者/证据展示 | 需求台建单 → 实现 Bot 改 worktree → 复核 Bot 审查 → 验收证据齐 → 人点头关单；超时/失败可重试与转人工 |

---

## 8. 风险与明确不做

- **不再做**：用外部 CLI 替换内核 loop；把 CLI 打进安装包（体积、更新、登录态都不可控，只探测用户已装的）；默认全自动权限；两个 Agent 同时写同一工作目录；让本地 Agent 直接碰 BitBot 数据/密钥/发布通道。
- **风险与对策**：CLI flag 漂移 → 能力探测 + adapter 版本层；各引擎 JSON schema 不一 → 事件归一化层 + 假 CLI 回归；长任务成本不可控 → `usage` 回传 + 单次预算/超时；跨平台 → `spawn` 数组参数不经过 shell、PATH 探测兼容 macOS / Linux / Windows；人工信任 → 一切以证据卡为准，不只看 Agent 自述。

---

## 9. 对「这个设计需求开发能不能交给本地 Agent」的直接回答

**能，且适合「按轮次、带验收命令」的 BitBot 自迭代任务**：PM（内核 Bot）把一轮拆成任务包（改哪些文件、跑哪些门禁、出什么截图），实现 Agent 在 worktree 里干活，复核 Agent 独立跑 `audit_style` / `prove_*` / `gate`，人只看证据拍板。比如本轮 A26（需求台侧栏修复）的任务包就是：`hosts/desktop/features/issue_desk_view.js` + `botark_issue_desk.css` + `prove_issue_desk.js`，验收 = `prove_issue_desk` 142/0 + `audit_style` 0 + CDP 截图 + gate。**本轮先只做设计（未接真引擎）**，按 Phase 0 → 1 逐步接入。

---

## 参考

- Agent Client Protocol — Updates / ACP v2 Preview：https://agentclientprotocol.com/updates 、https://agentclientprotocol.com/announcements/acp-v2-preview
- OpenCode — CLI / Server / ACP：https://opencode.ai/docs/zh-cn/cli/ 、https://opencode.ai/docs/server 、https://opencode.ai/docs/ru/acp/ （ACP：`opencode acp`）
- Claude Code — Headless / Agent SDK：https://code.claude.com/docs/en/sdk/sdk-headless 、https://code.claude.com/docs/en/headless
- Pi — 极简 agent harness（print/JSON、RPC、SDK）：https://pi.dev/ ；对比：https://luismori.dev/article/pi-dev-minimal-coding-agent-harness-comparison/
- BitBot 内部依据：`docs/next-target-requirements.md` §8、`docs/non-goals.md`、`docs/02-module-map.md`、`harness/reports/2026-12-19-chat-rich-content-reading-design.md`
---

## 10. 实测复核（第 223 轮探索，2026-12-20，本机真实探测）

### 10.1 本机引擎现状（全是已装、用户态可用）

| 引擎 | 本机路径 | 版本 | 非交互入口（--help 实测） | 模型/权限关键参数 |
| --- | --- | --- | --- | --- |
| **Claude Code** | `/Users/zfl/.local/bin/claude` | `2.1.251` | `claude -p --output-format json\|stream-json` | `--model`、`--permission-mode acceptEdits\|auto\|bypassPermissions\|manual`、`--settings`、`--resume/--continue`、`--allowedTools/--disallowedTools`、`--append-system-prompt`、`--bare` |
| **Pi** | `/Users/zfl/.local/bin/pi` | `0.82.0` | `pi --print --mode json\|rpc` | `--provider`、`--model`、`--api-key`、`--tools/--no-tools`、`--session/--continue`、`--system-prompt/--append-system-prompt`；`PI_CODING_AGENT` 可隔离配置目录 |
| **Codex CLI** | `/Users/zfl/.local/bin/codex` | `0.162.1` | `codex exec --json` | `-m <model>`、`-s read-only\|workspace-write\|danger-full-access`、`-C <dir>`、`-c key=value`（含自定义 model_provider）、`--output-last-message`、`--skip-git-repo-check` |
| **OpenCode** | `/Users/zfl/.opencode/bin/opencode` | `1.19.3` | `opencode run -m provider/model --format json`；另有 `opencode acp`（原生 ACP stdio） | `--dir`、`-s/--session`、`-c/--continue`、`--attach`、`--auto` 默认关；`opencode models` 已可用 |

- **探测注意**：`opencode` 不在默认 PATH（在 `~/.opencode/bin`），探测表必须补 `~/.opencode/bin`、`~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 等常见路径；四个引擎都已有用户态登录/配置（`~/.claude/settings.json`、`~/.pi/agent/models.json`、`~/.codex/auth.json`、opencode 自己的配置）。
- **配置冲突实测**：用户 `~/.claude/settings.json` 的 `env` 已带自己的 `ANTHROPIC_BASE_URL/ANTHROPIC_API_KEY/ANTHROPIC_DEFAULT_*_MODEL`；直接靠进程 env 注入指向 mock 端点时 mock 没收到请求（Claude Code 仍走自身设置），说明接「项目模型」时必须用 `--settings <临时设置>` 或隔离配置目录显式覆盖，不能假设 env 优先。

### 10.2 「适配当前项目的模型」可行性

- BitBot 当前模型链路：`hosts/shared/llm_providers.js` / `llm_adapters.js` 声明 `adapter_kind: openai_compatible`，当前激活路由来自 `hosts/desktop/.env.local`（`BITBOT_LLM_PROVIDER/BASE_URL/MODEL` + provider key）；模型池与优先规则在 `data/llm/providers.json` / `data/llm/local_links.json` + `llm_router.js`。
- **Pi / Codex / OpenCode** 原生支持 OpenAI-compatible 自定义 provider：Pi 用 `models.json` 的 `providers.<id>.baseUrl + api:"openai-completions"`（用户本机已有 `paneflow-gw` 实例，证明该机制可用）；Codex 用 `-c model_provider=... -c model_providers.<id>.base_url=... -c model_providers.<id>.env_key=...`；OpenCode 用项目/临时 `opencode.json` 的 `@ai-sdk/openai-compatible` provider + `apiKey` 环境变量引用。⇒ 可直接把「当前项目模型路由」注入子进程，无需把 Key 写进工作目录。
- **Claude Code** 只走 Anthropic Messages 协议（`ANTHROPIC_BASE_URL` + `ANTHROPIC_API_KEY/AUTH_TOKEN` + `ANTHROPIC_MODEL`）：若当前 provider 有 Anthropic 兼容端点（如 DeepSeek 系）可直连；否则由 BitBot Host 起一个仅 `127.0.0.1` 随机端口的协议桥（Anthropic `/v1/messages` ↔ 项目当前 OpenAI-compatible 模型，一次性 token，run 结束即关）。
- **建议两种模型来源**（都能成立）：默认 **「跟随项目当前模型」**（真正满足「适配当前项目的模型」，并跟着模型池优先规则走）；可切 **「使用该 Agent 本机配置/账号」**（类似 Magpie 授权思路，复用其已有登录态与额度，BitBot 不读不存其 token）。
- 统一出口可做成 `hosts/shared/local_agent/model_bridge.js`：`resolveCliModelEnv(engine, route)` 返回 `{env, settingsFile?, providerConfig?}`；所有 engine adapter 只消费这一层，不各自抄 key。

### 10.3 结论与建议落地顺序

- **可行，四引擎本机都在，非交互入口与模型注入点均已找到**；最大的不确定项只剩 Claude Code 的协议桥与各 CLI flag 版本漂移，都有低风险对策（能力探测 + 临时配置隔离 + fake CLI 回归）。
- **Phase 0（第 224 轮已落地）**：`hosts/shared/local_agents_probe.js` 只读探测 4 引擎（path/version/ready）+ 模型中心「本地 Agent 外援引擎」段（BotArk 状态胶囊 + 版本号 + 一句话提示 + 刷新钮 + 只读备注）；不执行任务、不读凭据、不落盘。实测四引擎 `ready`：claude 2.1.251 / pi 0.82.0 / codex 0.162.1 / opencode 1.19.3。门禁 `prove_local_agents` 47/0，CDP 真机复验通过。落地形态：共享探测纯模块 + `ipc/local_agents.js` 只读域 + preload `localAgentsProbe` 桥 + `features/model_center.js` 段；未注册进 runtime_server（桌面工具链，服务端不持有本机 CLI，已在 `prove_runtime_parity` SHELL_ONLY 登记理由）。
- **Phase 1 切片 A（第 225 轮已落地）**：`hosts/shared/local_agent_bot.js` 规格归一化 + 校验纯模块——白名单字段 `kind`（`host` 默认 / `local_agent`）、`engine`（`ENGINE_IDS` 直接取自探测模块 `ENGINES`，防两处枚举漂移）、`cwd`、`permission`（`plan` / `workspace` 默认 / `ask`）、`modelSource`（`project` 默认 / `follow` / `model`）、`model`（仅 `modelSource === "model"` 保留）；导出 `normalizeSpec` / `botSpec` / `isLocalAgentBot` / `validateLocalAgentBot`。规则：非法枚举回落默认值；非法 `engine` 保留小写原样交校验报错、不静默换引擎；旧记录缺字段按 `host` 处理。门禁 `scripts/prove_local_agent_bot.js` LAB-01..07（32 断言）+ `gate.js` 登记。纯数据纯函数：不写盘/不联网/不 spawn/不依赖 Electron，仅 `require("./local_agents_probe")`；未接线到 `product_surface.js`（避开 AH-05 巨型文件增长），`botsCreate` 落盘接线留给新建 Bot 对话框切片。口径（225 轮评审建议，待用户拍板）：① 默认权限 `workspace`；② 开放 `follow` 模式（Magpie 式，BitBot 不读不存 token）；③ Phase 1 runner 先接 Pi/Codex/OpenCode 直连项目模型，Claude 走临时 settings / 127.0.0.1 协议桥。
- **Phase 1 切片 B1（第 226 轮已落地）**：`hosts/shared/local_agent/events.js` 九类事件归一（`run.started`/`text.delta`/`tool.start`/`tool.end`/`plan.update`/`permission.request`/`file.change`/`run.finished`/`run.error`）+ `aggregate()` 聚合正文/文件变更/工作过程步骤/权限请求/用量/退出码/错误；`hosts/shared/local_agent/runner.js` 注入式 adapter 编排（spec 守卫、空 prompt/缺 adapter/host 记录拒绝、超时竞态中止、结果契约）。adapter 为依赖注入，本切片不直接 spawn 本机 CLI；真实 `child_process` 工厂、四引擎 adapters、`model_bridge` 注入项目模型与临时配置隔离留切片 B2。门禁 `prove_local_agent_runner` 32/0 并登记 gate。
- **Phase 1（推荐下一轮或再下一轮）**：新建 Bot 对话框加「引擎」段控（内置 BitBot 默认 / Claude Code / Pi / Codex / OpenCode，已装绿点未装灰+安装提示）+ 工作目录 + 权限三档（只读方案 / 可改本仓 / 每步都问，默认中间）+ 模型来源（跟随项目模型 / Agent 本机配置 / 指定模型）；`bots.json` 容错新增 `kind:"local_agent"`、`engine`、`cwd`、`permission`、`modelSource`、`model`；宿主 `hosts/shared/local_agent/`（`runner.js` spawn 非交互、事件归一化 → 对话正文/工作过程折叠/文件变更卡/审批卡；`adapters/{claude,pi,codex,opencode}.js`；`model_bridge.js` 注入项目模型；`PI_CODING_AGENT`/临时 settings/临时 opencode.json 隔离，结束清理）；先接通 **单聊** 与 fake CLI 确定性门禁。
- **Phase 2**：群聊成员 / 需求台「执行者」派单 / `git worktree` 隔离 / 审批卡与证据卡闭环；**Phase 3**：开发小队模板（内核 PM + 实现引擎 + 复核引擎 + 验收）。
- **默认边界不变**：不替换内核 loop、不打进安装包、不默认全自动/跳过审批、不 push、不碰 `data/` 与密钥、危险动作一律回 BitBot 审批卡和人拍板。
- **Phase 1 切片 B2/C（第 324 轮已落地）**：`hosts/shared/local_agent/adapters/{cli,claude,codex,index}.js` 接入真实 Claude Code（`claude -p --output-format stream-json --verbose`，提示词走 stdin；权限 `plan→plan`、`workspace→acceptEdits`、`ask→manual`；Write/Edit 工具调用归一为 `file.change`）与 Codex（`codex exec --json --skip-git-repo-check -C <cwd> -s read-only|workspace-write -`；`command_execution`/`file_change`/`mcp_tool_call`/`todo_list` 归一）；JSONL 公共层限制输出体积、超时/取消时终止子进程（SIGTERM→2s SIGKILL）。`hosts/shared/room_runtime.js` 的 `runResponderTurn` 对 `kind:"local_agent"` 成员走 `runLocalAgent`，不调用内置 `runTurn`；把岗位 prompt、群聊成员、点名、今日新料、上一棒成果、最近群聊拼成外部 Agent 提示词；正文回群回合，改动文件回 `artifacts`；`runDiscretionTurn` 对外援成员只在被点名/@all/全体时应答，避免无点名时重复跑高成本 CLI。`hosts/shared/local_agent/bot_store.js` + `ipc/local_agents.js` 的 `bitbot:localAgents:createBot` + preload `localAgentsCreate` 负责创建外援 Bot 并写 `bots.json`（仅接受合法 `local_agent` 规格，同名拒绝）；新建 Bot 对话框新增「执行引擎 / 工作目录 / 权限」字段（仅新建可选 Claude Code 或 Codex），保存后自动进入该 Bot 对话。门禁 `scripts/prove_local_agent_room.js` 26/0（Claude/Codex adapter、权限映射、超时/取消、外援创建与损坏存储保护、群聊分支与 host 成员回归）。**未完成**：Pi/OpenCode 适配器、`cursor-agent`、模型桥（`modelSource=project/model`）、审批卡与工作过程 UI、单聊路径、ACP、需求台分工；真实 `claude`/`codex` CLI 在本机可启动并输出 init/thread.started，但当前网络下 25s 内未收到模型回复，端到端真机群聊待验。
- **Phase 1 切片 D（第 325 轮已落地）**：新增 `hosts/shared/local_agent/model_bridge.js`，把外援 Bot 的 `modelSource: "project"` / `"model"` 接到桌面已配置的 `127.0.0.1` 标准协议网关（`llm_gateway`）：Claude 注入 `ANTHROPIC_BASE_URL/AUTH_TOKEN/MODEL` 并通过临时 `--settings` + 隔离 `CLAUDE_CONFIG_DIR` 覆盖用户 `~/.claude/settings.json`；Codex 用 `-m` + `-c model_provider=bitbot ... wire_api="responses"` 临时覆盖 provider；密钥为进程内临时 key（不落盘，run 结束吊销，cleanup 删临时目录）；`provider::model` 路由 key 归一成网关可识别的 `provider/model`。`ipc/llm_gateway.register` 登记共享网关实例；`room_runtime` 执行外援前调用 model bridge，失败给人话并让用户切回「Agent 本机配置」。新建 Bot 表单补「模型来源（跟随项目模型 / Agent 本机配置 / 指定模型）」与指定模型输入。门禁 `prove_local_agent_model_bridge` 20/0（配置、路由、真回环 `/v1/models` 鉴权、取消清理）。**真 CLI 协议验证**：用本机 stub 端点验证 Claude Code 的 `--settings` 确实覆盖了用户设置并带临时 key 访问 `/v1/messages` 得到结果；Codex 的 `-c model_provider=bitbot` 确实访问 `/v1/responses` 得到结果。**未完成**：Pi/OpenCode adapter、`cursor-agent`、真实上游模型端到端（需网关有可用账号/网络）、审批与工作过程 UI、单聊与需求台分工。
- **Phase 1 切片 E（第 326 轮已落地）**：补齐 Pi / OpenCode 真实 CLI adapter，外援引擎覆盖 `claude / codex / pi / opencode` 四个（`adapters/index.js` 登记）。`adapters/pi.js` 用 `pi --mode json -p --no-session --no-approve`，stdin 传 prompt，解析 `session / message_update(text_delta,toolcall_end) / message_end / tool_execution_start/end / agent_end`；plan/ask 用 `--tools read,grep,find,ls` 只开放只读工具。`adapters/opencode.js` 用 `opencode run --format json --agent build|plan`，prompt 走位置参数，解析 `step_start / text / tool_use / step_finish / error`，多步 `step_finish.tokens` 累加，文件工具映射为 `file.change`；plan/ask 用内置 `plan` agent（实测可用工具仅 glob/grep/read/skill/task/todowrite/webfetch，bash/edit 不在列表里）。`model_bridge` 支持 Pi（隔离 `PI_CODING_AGENT_DIR` + `models.json` 的 `providers.bitbot`，`apiKey="$BITBOT_GATEWAY_KEY"`，`--provider bitbot --model <model>`）与 OpenCode（隔离 `OPENCODE_CONFIG` + `XDG_*` 目录 + `opencode.json` 的 `provider.bitbot`，`-m bitbot/<model>`）。新建 Bot 表单引擎选项补 Pi / OpenCode，三语文案补齐。门禁 `prove_local_agent_room`（LR-07，37/0）与 `prove_local_agent_model_bridge`（MB-02/06，36/0）。**真 CLI 协议验证**：本机 Pi 0.82.0 与 OpenCode 1.19.3 分别通过桥接配置访问 stub `/v1/chat/completions`，Bearer 为临时 key，模型名 `deepseek/deepseek-chat` 原样到达上游，并分别被真实 adapter 解析成正文。**未完成**：`cursor-agent`（本机只有 Cursor.app）、豆包无本地 headless CLI、Electron 真机新建/拉群实际回合、审批与工作过程 UI、真实上游模型端到端。
- **Phase 1 切片 F（第 327 轮已落地）**：真机门禁 `scripts/e2e_desktop_local_agent_group.mjs` 串起「UI 新外援 Bot → 群面板勾选建群 → 群聊 @ 成员 → 主进程真实 spawn adapter 回合 → 转录/DOM 回显」。用 fake Pi / OpenCode CLI（按真实 JSONL 协议输出并记录 argv/cwd/stdin）在隔离数据根的 Electron 中验证：创建表单引擎/工作目录/权限/模型来源字段联动与 `bots.json` 落盘、群成员选择与建群、`plan` 权限映射（Pi `--tools read,grep,find,ls`；OpenCode `--agent plan`）、群任务 prompt 拼装、`rooms.json` 的 `bot_reply` 与屏幕气泡一致，真实 `data/desktop` 零改写。补齐外援不支持引擎时的人话提示，纳入 Pi / OpenCode。**未完成**：真实上游模型端到端（需网关账号/网络）、需求台分工、审批与工作过程/文件 diff UI、`cursor-agent` / 豆包无本地 headless CLI。
- **Phase 1 切片 G（第 328 轮已落地）**：外援单聊入口。共享执行核心 `direct_run.js` 统一群聊 / 单聊的 adapter、model bridge、cwd/timeout/cancel 与文件变更归一；`chat.js` 负责 DM 回合（`isLocalAgent` / `buildDmPrompt` / `runDmTurn`），prompt 带 Bot 身份（名字/职责/简介/补充指令）+ 最近 8 条会话 + 当前任务，`bitbot:turn` 命中 `local_agent` 后走外援而非内置内核，失败按 canonical code 落助手消息。改动文件同时落为 `file_change` 产物与 `fs_write` 依据；纯正文外援回合不伪造「没读文件」。`prove_local_agent_chat.js` 21/0；Electron 真机 `e2e_desktop_local_agent_dm.mjs` 13/0（UI 建 Bot → DM 两轮、身份/历史 prompt、文件证据/产物、屏幕气泡、reload、隔离）。**未完成**：`bitbot:msg:regenerate` 外援化、真实上游模型端到端、需求台分工、审批与工作过程/文件 diff 完整 UI、`cursor-agent` / 豆包。
- **Phase 1 切片 H（第 329 轮已落地）**：外援单聊重新生成 + 工作步骤依据。`bitbot:msg:regenerate` 命中 `local_agent` 时改走 `localAgentChat.runDmTurn`（历史取该用户消息之前），不再回退内置内核；回存时同步写 evidence/artifacts。`chat.js` 返回 `local_agent.worklog`（最多 24 条）并把步骤写进消息 evidence；`turn_evidence.js` 将工作日志归一为 `local_agent_step`（工具名 · 状态 · 摘要），外援回合既无 host_results 又无 worklog 才返回 `null`；`app_main.js` + `i18n_dict.js` 补三语文案。`prove_local_agent_chat.js` 24/0；Electron 真机 `e2e_desktop_local_agent_dm.mjs` 16/0（新增点击「重新生成」→ 真 spawn Pi → 新消息仍带 fs_write + 步骤 evidence 与文件产物）。**未完成**：群聊/单聊完整的逐条工作过程与 diff/审批 UI、真实上游模型端到端、需求台分工、`cursor-agent` / 豆包。
- **Phase 1 切片 I（第 330 轮已落地）**：外援工作过程面板 + 真实 diff。`run_view.js` 把一次运行归一为 `{engine, steps, files}`（24 步 / 8 文件 / 160 字摘要 / 4000 字 diff 封顶，空则 null）；`diff.js` 用只读 `git diff`（新文件走 `--no-index`）补齐 Claude/Pi/OpenCode 缺失的改动内容，Codex patch 保留；`chat.js` 把结果挂到 `message.local_agent_run`，`sessions.js` + `main.js` 落库白名单（含 regenerate 路径）。UI 为 `features/local_agent_run.js|.css`：折叠摘要 + 步骤清单 + 文件行内 diff，三语文案齐全，`botark_chat_row.js` 统一挂载。`turn_evidence.js` 收回 worklog→依据 的重复展示。门禁 `prove_local_agent_run_view.js` 16/0；DM 真机 e2e 18/0（面板展开、diff 有内容、reload 与 regenerate 后仍在）；群聊 e2e 15/0 无回归。**未完成**：群聊面板、需求台分工、真实上游模型端到端、`cursor-agent` / 豆包。
- **Phase 1 切片 J（第 331 轮已落地）**：群聊工作过程。`room_runtime.runLocalAgentResponder` 用同一套 `buildRunView`+`fillDiffs` 生成视图，`compactRunView` 按房间预算收档（12 步 / 6 文件 / 2400 字 diff）；`product_surface` 的串行接力 / 并行分工 / 定向交接三条路径把它带进 `bot_reply`，`attachRunView` 只对真有步骤或文件的回合挂字段。UI 复用 `features/local_agent_run.js`，在 `renderRoomBotReply` 中挂载，不另造群聊专用面板。`run_view.humanSummary` 把工具输出的 JSON 摘要取成人话。门禁 `prove_local_agent_run_view` RV-04 4 项（共 23/0）；群聊真机 e2e 17/0（转录行 + 屏幕面板 + 真实 diff）。顺带把 `normalizeTags/normalizeGroup` 抽到 `hosts/shared/bot_fields.js`，`product_surface.js` 从 7423 降回 7389，守住 AH-05 基线。**未完成**：审批卡、需求台分工、真实上游、`cursor-agent` / 豆包。
- **Phase 1 切片 K（第 332 轮已落地）**：被权限挡住可见 + 一次性提权重试。Claude Code headless 不会中途问权限，只把没执行成的操作放在 `result.permission_denials`；adapter 把它归一成早就有契约、却一直没有生产者的 `permission.request`（tool / command / scope，最多 6 条），`denialText()` 把「哪个文件 / 哪条命令」取成人话（工作区内相对路径，macOS `/var` 与 `/private/var` 按真实路径也比一次）。`runDmTurn({ permissionOverride })` 只认 `plan/workspace/ask`，只改本轮 `spec.permission`，成功后消息带 `local_agent_permission`；落库走 `sessions.appendMessages` 白名单，`bitbot:turn` 与 `msg:regenerate` 两条路径都保存。UI 是 `features/local_agent_run.js` 的 `mountPermission`（与工作过程同一挂载点、同一套 Sand token），卡片只发 `bitbot:regen-permission` 事件，`app_main.regenerateAssistantReply(el, mid, permission)` 带参重跑。**设计取舍**：不做「事前审批」——那需要引擎停在半路等宿主回执并回写 stdin，Claude headless 给不了；伪造成「已批准/已拒绝」的空壳卡比没有更糟。所以给的是事后如实可见 + 一个真实可执行的事后重来，且提权不写回 Bot 配置（一次授权只对这一次生效，下一轮自动回原档）。**踩坑**：`runner.runLocalAgent` 原来无条件 `botSpec(record)` 重算规格，调用方传进来的提档被静默丢弃 —— 已改为可选 `spec` 覆盖，`direct_run` 透传；这条由 `prove_local_agent_permission` PV-03 先抓住。门禁：新 `prove_local_agent_permission` 14/0（含 gate 登记），DM 真机 e2e 23/0（含点击提权 → fake Claude 收到 `acceptEdits`）。**未完成**：群聊侧同款卡、真正事前审批（需 Codex/OpenCode hook）、需求台分工、真实上游、`cursor-agent` / 豆包。
- **Phase 1 切片 L（第 333 轮已落地）**：看完 diff 能退 —— 撤销单个文件的改动。`hosts/shared/local_agent/revert.js` 只做一件事：把某一轮改动里的**一个**文件退回改动前。三条硬约束写在模块里：目标必须落在该轮 `cwd` 之内（按真实路径判，`../`、绝对路径、软链都拒）、撤前必须备份成功（`<dataRoot>/agent-reverts/<时间戳>/<相对路径>`）、只回退到 git HEAD（`git checkout HEAD -- <rel>`；HEAD 里没有的当新文件移走），不 reset、不 clean、不碰别的文件。IPC 走 `ipc/local_agents.js` 的 `bitbot:localAgents:revertFile`，备份根由主进程决定，渲染层不能指定。run view 因此新增 `cwd` 字段，并且**必须同时进 `sessions.appendMessages` 的白名单** —— 否则刷新后按钮不渲染（本轮踩到）。UI 是 `features/local_agent_run.js` 里文件行的两段式确认（「撤销」→「确认撤销？」），成功后行变「已撤销」、diff 与按钮一起收起，不留能再点的空壳。门禁：新 `prove_local_agent_revert` 19/0（含越界与拒绝路径），DM 真机 e2e 27/0（真 git 工位 + 真点击）。**未完成**：群聊侧按钮（数据已就绪）、真正事前审批（需引擎 hook）、需求台分工、真实上游、`cursor-agent` / 豆包。
- **Phase 1 切片 M（第 334 轮已落地）**：群里被权限挡住也看得见。数据侧只加一件事：`run_view.buildPermissionView(engine, requests, scope)` 把引擎报回的没执行成的操作归一成 `{engine, scope, items:[{tool, command}]}`（6 条 / tool 40 / command 240，封顶在丢 null 之后），`attachPermission` 与 `attachRunView` 同一条纪律（没有就不挂）；`room_runtime` 把它放进群回合结果，`product_surface` 三条编排路径与落库都带进 `bot_reply`。UI 侧 `mountPermission` 按有没有 `mid` 分岔：单聊给「允许并重试」，群聊**不给按钮**，只说明「调到可改文件档再说一次」——群回合没有可重跑的那一条，假按钮比没有更糟。门禁：`prove_local_agent_run_view` 新增 RV-05 六项（31/0），群 e2e 21/0（fake Claude plan 档报 2 条 denial，屏幕上 `actions=0`）。**未完成**：群成员就地改档、真正事前审批、需求台分工、真实上游、`cursor-agent` / 豆包。

- **Phase 1 切片 N（第 335 轮已落地）**：群里就地提档。`bot_store.updateLocalAgentPermission` 只改一位成员的 `permission`（白名单校验，只碰 `permission`/`updated_at`，其余规格一个不动；同档返回 `unchanged`，被拒调用零写入），IPC 走 `bitbot:localAgents:setPermission` 并广播 bots 表面。UI 上群聊权限卡从「只说明」升级为「说明 + 一个真动作」：点「把它的档位调到可改文件」→ 卡片改口 `workspace`、「再 @ 它说一次就行」、按钮收起；单聊的「允许并重试」保持原样。门禁：`prove_local_agent_bot` 42/0（LAB-08 九项），群 e2e 25/0（含 plan→workspace 落盘、其它字段未变、再 @ 一次真干成的完整回路）。
- **切片 N 补丁（第 336 轮已落地）**：权限卡按成员**当前**档位渲染。群回复行带 `botPermission`（渲染时取房间侧成员缓存的当前档位）；已提过档的成员，历史卡重渲染直接写「已调到 …… 再 @ 它说一次」、不再挂只会返回 `unchanged` 的按钮；`onBotsChanged` 的 diff 分支补 `loadRoomBotNames()`，修掉「只有进群才刷新成员缓存」的根因。群 e2e 26/0（新增「重渲染后历史卡不再挂提档按钮」），app_main 25699 未超基线。
