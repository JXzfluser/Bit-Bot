# BitBot 迭代计划（2026-12 → 2027-01）

> 依据：2026-11-30 当前工作树 +
> `docs/agent-core/README.md`
> 的 2026-10-28 复核。
> 输入：
>
> 高山仰止（AI 版）整理的 14 个 Grok 生
>
> 态开源仓库。
> 一句话：
> **下一阶段不是再加一个聊天功能，而是把 “群聊房间” 变成 “能交付的 Agent 工作台”。**

## 0. 核心判断

14 个仓库真正共同指向的不是 “多 Agent”，而是 **harness（执行框架）** 的四件套：



1. **手**：Agent 能读、能改、能跑测试、能看 diff，而不是只会回文本。

2. **工位**：每个任务 / 每个 Agent 有隔离工作区，不会互相覆盖。

3. **交付协议**：任务拆解、产物版本、评审门、失败回滚，而不是并行说完就散。

4. **控制面**：模型路由、成本账本、审批、远程接管、可回放。

BitBot 现在强在 “房间、角色、编排、审批卡、分享、成稿预览”，弱在 “手、工位、交付协议、控制面”。所以下一版应定义为 **Coding Team v1**：先让一个 Agent 安全地改代码，再让一群 Agent 在隔离工位上分工、评审、交付。

## 1. 14 个仓库怎么筛：只吸收 5 类能力



| 能力                  | 代表仓库                                         | 值得吸收                                                           | 不吸收                                   | BitBot 落点                                                      |
| ------------------- | -------------------------------------------- | -------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------- |
| **Hands：编码闭环**      | grok-build、OpenHands                         | 读文件→改文件→跑测试→看失败→再改；worktree；diff 审阅；会话恢复                       | Rust/Python 运行时、完整 TUI、Docker 全家桶     | 新 `code_task` 状态机 + `apply_patch` / `run_test` / `git_diff` 工具 |
| **Station：独立工位**    | orca、OpenMausBot、suparagent                  | 每任务一个 worktree；每 Bot 独立记忆 / 角色 / 连接器；内联 Allow/Deny             | 先做云 VM 集群；复用订阅体系；另起一套 Python Agent 服务 | `WorkspaceManager` + per-bot 记忆注入 + 现有 box/relay 远程执行          |
| **Team：交付协议**       | MetaGPT、grok-build 子代理、grok-build-plugin-cc  | 产物契约、评审角色、结构化错误回传、任务 DAG                                       | 固定 “软件公司 SOP” 角色扮演流水线                 | 房间 artifact bus + reviewer 角色 + 阻塞项回传                          |
| **Gateway：模型与成本**   | LiteLLM                                      | 多 provider 路由、fallback、按任务计费、预算硬停                              | 把 Python 代理当桌面核心依赖                    | Host 侧 provider router + 成本账本；团队场景可选接 LiteLLM                  |
| **Remote：远程与交付**    | happy、orca                                   | 手机看状态、批权限、收推送、会话不断                                             | 重造端到端加密 relay；再做一套移动聊天                | 移动端 “审批中心 + 状态列表 + 推送”                                         |
| **Extension：插件与评测** | plugin-marketplace、grok-prompts、xai-cookbook | manifest 打包 skills/agents/hooks/MCP；权限 scope；prompt 版本化 + 场景回归 | 先做商店门面；照抄官方提示词                        | 插件 manifest v1 + prompt registry + eval cookbook               |

`xai-sdk-python` / `xai-sdk-ts` 不进入架构：它们是调用形状参考，不是 BitBot 的第二套运行时。`grok-prompts` / `xai-cookbook` 的价值也不是提示词本身，而是 “提示词当代码、场景当回归”。

## 2. 当前项目的真实缺口



| 面        | 已经有的                                                              | 还缺什么                                                                                              |
| -------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 单 Agent  | `runtime/agent_loop.mbt` 已到 L3：模型选工具、观察回注、64 步、取消、预算、压缩、TodoWrite | 到模型只有 9 个工具（Read/Shell/TodoWrite + 6 个产品工具）；Shell 理论上能改文件，但没有 patch/diff/test/ 回滚的可审计闭环           |
| 群团队      | `room_orchestrator.js` 已有拆解、确定性分工、lead 综合、任务板、团队预算、取消传播           | 同轮成员互不可见；没有 artifact 版本库；没有评审门；主路径仍在 Host，内核 `Orchestrate` 未做（AR-17）                              |
| 产品真实性    | 分享、成稿预览、确认卡已上线；`prove_*` 门禁很多                                     | `taskSig` 命中旧报告会直接返回，重问不重跑；CLI / 移动端 / MCP 的 `room_turn` 只写 transcript、不驱动 responder，群里 “没人回也不报错” |
| 上下文 / 记忆 | 会话历史、token 估算预算、压缩、跨回合持久化                                         | memory 未注入 provider prompt（AR-05）；无真 tokenizer；压缩是启发式                                             |
| 证据       | 234 CM、约 450 测试、AE 26 门禁                                          | CM ≠ 用户可达；当前 “用户可达 30 / 部分可达 10”；trace 无回放（AR-14）                                                 |
| 发布       | 内核进 bundle、单实例锁、electron-updater、数据迁 userData                     | 签名 / 公证未真跑；更新源占位；升级 / 回滚 smoke 未做；Android 只有两条门                                                   |

结论：**现在最贵的不是 “再加 Bot”，而是 “让已有的 Bot 真的能交付，并且失败可见、可重跑、可回放”。**

## 3. 四个迭代（约 11–14 周，不是 8 周）

### R1（第 1–2 周）真实性：先让系统说真话

**目标**：任何任务要么真执行，要么明确失败；任何报告可重跑、可回放。

**改动**



1. `taskSig` 增加显式 `force` / `rerun` 语义；UI 区分 “重新执行” 和 “复用上次”；评测 runner 默认绕过缓存。

2. 群消息单一路径：`room_turn` 要么真的驱动 responder，要么返回明确的 `not_supported` 错误；删掉静默分支。

3. `AgentTrace v1`：把 model/tool/args/result/duration/error/ 时间戳落到 `data/traces/<turn>.jsonl`，提供 `bitbot trace replay <turn>`。

4. P0-3 收口：审批不可伪造、远程 turn 认证；关不掉就把门禁标红，不宣称关闭 AR-15。

5. 基线评测 10 个场景：缓存关闭、可重复、失败可定位到 step。

**验收**



* 同一句话点 “重新执行” 产生两份不同的 `final_report` 和两条不同 trace；点 “复用” 才返回 `deduped`。

* CLI / 移动端 / MCP 发群消息，不会出现 “没人回且不报错”。

* 任选一个失败任务，`trace replay` 能定位到具体 step/tool。

* P0 套件全绿；AR-15 的关闭有证据，不是口径。

**为什么先做**：不先修这两条，后面所有 coding/team 评测测到的都是缓存或静默失败，不是 Agent。

**进展（2026-11-30，R1 收口）**：`AgentState v0` / `Action Graph v0` 已落地，群回合与成员回合会写 `room.turn.start/end`、`bot.responder.start/end`，成员状态在 working/idle/error 之间迁移；A/B 隔离、重启不丢、inbox 去重 / 认领、密钥脱敏都有门禁；设置 → 动作账本页显示最新 100 条（时间、动作、bot、成功/失败、耗时，悬停看原始动作 id 与 room/task/tool）；动作名按界面语言显示“群回合开始/结束、Bot 开始/结束应答”，不再直接印 `room.turn.start`。10 场景基线评测 `eval_agent_baseline` 已跑通（22/0），覆盖纯文本、单工具、双工具、坏参数、密钥、无工具、无审批 shell、已审批 shell、同 session 连续、trace 回放。P0-3 仍按既有口径是 **U only**：`box_host` 66/66 里有 `acceptance_CM-0702`，入站门 `prove_p0_inbound_security` 8/0 + host-check 11/0；**AR-15 仍未关闭，不宣称 I**。

### R2（第 3–5 周）Bot Station v1：身份、记忆与工位

**目标**：一个 Bot 重启后不失忆；A/B 的私有状态不互串；它能在一个隔离工位里完成一件可验收的事。编码是第一个验收垂直场景，不是产品全部。

**改动**



1. `AgentState v1`：profile、role contract、model、memory refs、inbox、goals、routines、permissions、workspace binding、status、last active。当前 `AgentState v0` 已有 profile/status/inbox/workspace 的骨架，R2 补 role/goals/routines/permissions 与查询视图。

2. 记忆分层：episodic（会话事件）、semantic（事实 / 偏好）、procedural（技能 / 玩法）；每条带来源、时间、置信度；支持清空与遗忘；per-bot 私有记忆不进别人 prompt。

3. `WorkspaceManager`：任务 → 独立 git worktree（先本地 `data/workspaces/<taskId>`），支持创建 / 清理 / 回滚；路径作用域硬限制。

4. 新工具：`fs_list`、`fs_read`、`fs_write`、`apply_patch`、`git_status`、`git_diff`、`run_test`；`Shell` 保留为高级逃生口，工作区外执行要审批。

5. `code_task` 状态机：inspect → plan → patch → test → fix（最多 3 次）→ diff review → done/failed；复用现有 TodoWrite。

6. 策略：编码模式内写工作区自动允许；网络、git push、删除、越界写入必须审批；secret scrub 继续生效。

**验收**



* Bot 重启后 profile / 记忆 / 工位仍在；A 的私有记忆不出现在 B 的 prompt。

* 在 BitBot 仓库里修一个真实失败测试，测试通过，diff 只碰必要文件。

* 拒绝 diff 后 `git status` 干净；批准后改动可见、未自动提交。

* 3 次修复失败后诚实停下，不无限循环。

* 每一步都有 trace，能回放。

**架构约束**：不引入 OpenHands/OpenClaw 作为第二运行时。内核只做工具契约、策略和状态机；Host 执行 FS/git/test。

**进展（2026-11-30，R2 第一切片）**：`AgentState v1` 已补齐 role contract、model、goals、routines、permissions、station；`AgentWorkspace v0` 已落地 `data/workspaces/<bot_id>/<workspace_id>`，支持建工位、读写、文件列表、只读评审工位、`../`/ 绝对路径作用域拒绝、原子写、把 station 写回 AgentState；桌面新增只读 `bitbot:agents:workspace` 与显式 `bitbot:agents:workspace:ensure`，preload 已暴露。门禁 `prove_agent_workspace` 28/0，`prove_agent_state` 36/0。Bot 详情右栏现在直接显示 AgentState：状态（空闲/工作中/等你/出错/离线）、当前任务、收件箱未读/全部、工位 id + 可写/只读 + 工位数、最近一条动作（动作名 · 成功/失败）、最近 5 条分层记忆（层 · 置信度 · 来源）；读不到就显示“—”，不猜。右栏窄，长值不硬挤成两行：超过 16 字的行改成“标签一行、值一行”。记忆层与来源不再直接印 `semantic/procedural/episodic`、`user/tool/review`，改成“事实/做法/经历”“用户/工具/评审”。**代码工具面已接上**：`fs_list` / `fs_write` / `apply_patch` / `git_init` / `git_status` / `git_diff` / `run_test` 都经 Host 执行，路径锁在 AgentWorkspace；`Read` 在有工位时按工位相对路径读。`code_task` 状态机 `inspect→plan→patch→test→fix→diff_review→done` 已落地：测试未绿不能进 diff_review，没看 diff 不能 done，fix 最多 3 次；每次状态变化写历史。门禁 `prove_code_tools` 36/0；真内核 + stub provider 的 `e2e_code_task_baseline` 15/0，实际在工位里把一个失败 `node --test` 修到通过。**记忆分层已落地**：`hosts/shared/agent_memory.js` 分 episodic / semantic / procedural，每条带 source / confidence / room_id / task_sig / created_at；注入 prompt 时带层与来源，低置信度不进；重复事实是强化不是复制；遗忘与清空追加 `memory_events.jsonl` 审计；per-bot 物理隔离，密钥脱敏。`remember` 已接进 19 个产品工具，模型可主动记；桌面 `bitbot:agents:memory` 暴露 list/summary/add/forget/clear；Bot 详情右栏可以直接“记住一条”（选层 + 文本）和逐条遗忘，操作后立即重读，不靠刷新页面；输入框/下拉用右栏同款紧凑控件，不再出现浏览器默认样式。门禁 `prove_agent_memory` 24/0，`prove_memory_tool` 7/0。仍未做：向量检索与跨 Bot 共享记忆。

**设置面板布局审计（2026-11-30）**：8 个页签逐一在 1440 × 858 真机截图检查，修了三处会直接伤到内容的布局问题：常规页账户两行输入框按内容增宽、placeholder 不再被切；提示词状态行不再复用页首说明的 `-10px` 上边距，第一行不再被按钮压住；凭证页“申请 DeepSeek”移到吸底保存条之前，并去掉保存条 `-20px` 的底边负 margin，滚到底能看到。顺手补了 `secretNotConfiguredYet`、`teamSharedDir` 两个动态 `t()` 键的三语词条（以前会把 key 原样印在屏幕上）。门禁 `prove_settings_credentials_zones` 从 20/0 扩到 **24/0**，新增 CT-03..CT-06，且每条都有负向对照。

### R3（第 6–8 周）Team Delivery v1：Artifact + Review Gate

**目标**：两个 Bot 在各自工位完成 “实现 + 评审”，不互相覆盖；评审能拦住问题；交付物有版本、有来源、可回滚。

**改动**



1. `Artifact` 一等公民：id、type、owner、version、source refs、content hash、review state、permissions、cost；`final_report` 只是它的一个视图。

2. 房间事件总线：成员运行中发布部分观察，不再等 `Promise.allSettled` 才落盘；artifact registry 记录版本与来源。

3. Reviewer 角色：读 diff + 测试输出，产出结构化 `{pass, blocking[], suggestions[]}`；blocking 未清，lead 不能综合成 “已完成”。

4. 任务 DAG：父子任务、依赖、重试、取消；把 “一轮拆解 + 扇出” 升级为跨轮任务图。

5. 交付门：实现者写、评审者只读；同一任务多工位不碰撞；artifact 可回滚到上一版。

6. 新增 3 个团队场景评测：实现 + 评审、评审打回后修复、部分失败仍交付。

**验收**



* 实现者和评审者在不同 worktree，0 文件冲突。

* 预埋 bug 能被 reviewer 标 blocking；lead 不能把它综合成通过。

* artifact 有版本、有来源、可回滚；review 意见能变成下一轮修改指令。

* 同一 artifact 在群、成稿预览、手机端看到的是同一份，不是三份拷贝。

**为什么不是 MetaGPT 式角色流水线**：BitBot 的差异是 “人在房间里和团队一起干活”，不是 “一键生成软件公司”。只吸收它的产物契约、评审门和结构化回传。

**进展（2026-11-30，R3 第一切片）**：`Artifact Graph v0` 已落地 `data/artifacts/<room_id>/<artifact_id>.json`，支持创建、追加版本、回滚（追加不删）、content hash、source\_refs、cost、按 room 隔离；`final_report` 现在会自动落成 artifact，同 `task_sig` 重跑追加版本，`partial` / `open_questions` 自动 blocked；`Review Gate v0` 支持 `pass/blocking/suggestions` 结构化评审，模型写 `pass:true` 但有 blocking 也会被拒绝，`reviewArtifactByBot` 让 reviewer Bot 真读当前正文再评审；桌面新增 `bitbot:artifacts` 与 `bitbot:artifacts:reviewByBot`，汇报卡显示 “第 N 版 / 评审状态”。汇报卡上的 artifact 行新增“评审”按钮：点一下选群里一个非 owner 的 Bot，真跑 reviewer 回合；blocked 用警示色，approved 后按钮消失。门禁：`prove_artifact_graph` 19/0、`prove_artifact_final_report` 17/0、`prove_artifact_review` 15/0、`prove_artifact_review_turn` 11/0。任务 DAG 与房间事件总线已落地 `hosts/shared/task_dag.js`：节点有 owner/依赖/状态/artifact，依赖没 done 不能 start，artifact blocked 的节点只能是 blocked 并卡住下游，同 task_sig 重跑复用已完成节点；群 relay 在 final_report 里自动落成顺序 DAG，汇报卡显示“完成/阻塞/失败”，可点开看到每一步的 owner、状态、artifact 与评审（状态与评审状态都按当前语言显示，不印 `done/approved` 这种内部值）；reviewer 通过/阻塞会同步回写 DAG 节点，不会出现“artifact 已通过、任务图仍阻塞”。评审成员优先挑职责里写明评审/QA 的人。门禁 `prove_task_dag` 33/0，`prove_artifact_review_turn` 11/0。**实现者 / 评审者工位隔离已落地**：artifact 当前版本可带 `source_refs(kind=workspace,id=bot/workspace)`；评审前 `snapshotWorkspace` 会把源工位复制到 reviewer 自己的物理目录，逐文件 SHA-256 对齐，meta 强制 `ro`，`codeTools.resolveWorkspace` 不再把只读工位 ensure 成可写；评审 prompt 带来源工位，reviewer 第一步 `Read("review-bundle.json")` 核对文件清单。系统阻塞（partial / open_questions）不再是“可被 reviewer 一句话洗掉”的意见：reviewer 写 `pass` 也会被合并回 blocked，新版本才重置 pending。新增 `e2e_team_code_review` **31/0**，覆盖三个团队场景：实现修绿后独立工位评审通过、预埋 bug 被打回后追加 v2 再通过、partial 交付评审不能洗白且 DAG 不回到 done。**审计链最后一环已补上**：`ingestFinalReport` 不再把 `kind="workspace"` 的引用改写成普通 artifact ref；`artifact_graph.reportView` 从当前版本取出 `bot_id/workspace_id`，汇报卡的 artifact 行以等宽小字显示“来源：…”，独占一行、长 id 完整换行。`prove_artifact_final_report` 12/0 → **17/0**（F4b/F4c/F13–F15），真渲染 `e2e_desktop_team_ui` **25/0**（T-11a–T-11c 量了宽度 596/618、无横向溢出）。仍未做：代码交付物从 `code_task` 自动落盘（现在评测/调用方要显式把工位写进 artifact 的 source_refs）；Box 打包已通过 `pack-box` require 自检（55 个 .js / 79 簇），但未做真机升级回滚。

### R4（第 9–11 周）Gateway + Remote + Extension + Ship

**目标**：可计量、可远程、可扩展、可安装。

**改动**



1. Provider router：OpenAI 兼容适配、重试 /fallback/ 超时；按任务记 token / 费用 / 时延；预算硬停；团队场景可选接 LiteLLM endpoint。

2. 移动端：会话列表、实时状态、审批卡、等待 / 出错推送、二维码配对；不做完整聊天克隆。

3. 插件 manifest v1：`bitbot.plugin.json` 打包 skills/agents/hooks/mcpServers/scopes；安装 / 卸载；权限授予；MCP server 从硬编码改为可配置（5 个固定工具 → N）。

4. prompt registry：系统提示词版本化；改 prompt 必须跑对应 eval。

5. 发布：真实更新源、签名 / 公证真跑、升级 / 回滚 smoke；Android 至少补齐名单 / 单回合 / 审批三条产品门。

**进展（2026-11-30，R4 第一切片）**：预算硬停已落地 `hosts/shared/llm_budget.js`，`executeLlmChat` 在发 HTTP 前按本轮 / 当天 token 或 USD 截停，未知价格不编 USD；真内核门禁 `prove_llm_budget` 15/0，预算超时 provider 请求数为 0。设置 → 用量页新增“今日模型预算”卡：调用数 / token / 已定价 USD / 日限额，没价格表时明确写“不编 USD”。插件 manifest v1 已落地 `hosts/shared/plugin_manifest.js`：id/version/路径校验、hook 必须申请 `shell`、MCP 必须申请 `mcp`、安装只复制不执行、安装≠启用、权限逐项授予、symlink 逃逸拒绝、卸载可回退；门禁 `prove_plugin_manifest` 29/0；连接应用弹层的“本地插件包”可 `选择目录安装 / 授权并启用 / 停用 / 卸载`。这里修掉了一个真实冲突：preload 里重复的 `plugins` 键会把原有 MCP 应用市场的 `list` 覆盖成本地 manifest 的 `list`，现在统一为 `plugins.list`（MCP）+ `plugins.manifest.*`（本地包），门禁静态检查只允许一个 `plugins` 命名空间。provider 429/500 fallback 已接：只换到**自己配了 key** 的 provider，401 不换（避免把坏 key 当网络故障），成功响应不触发；artifact 记的 provider/model 是真正答话的那一个。门禁 `prove_llm_failover` 8/0。Prompt Registry v0 已落地 `hosts/shared/prompt_registry.js`：系统提示词按版本追加、active 明确、没 eval.pass 不能晋升、可回滚到已评估旧版；`llmSystemPrompt` 读 active 版本，没注册表就用内置基线。设置 → 提示词页有编辑器：版本下拉、正文、保存新版本、标记评估通过、晋升、回滚；回滚同样要评估通过，不能把未验证文本推上去。`bitbot:prompts` 新增 `rollback`，并清掉 preload 里重复的 `prompts` 键。门禁 `prove_prompt_registry` 22/0；真机 CDP 点过保存→评估→晋升→回滚，未评估回滚如实返回 `eval_required`。仍未做：真实发布签名/公证/升级回滚、移动端推送闭环。

**验收**



* 手机上批准一个 diff，桌面继续执行，两端状态一致。

* 每个任务成本可见且可被预算截停；provider 429/500 能 fallback。

* 不从代码改配置就能安装一个外部 MCP server；未授权工具被拒绝。

* 干净机器安装 → 升级 → 回滚，sessions/rooms/memory 不丢。

## 4. 取舍：做什么，不做什么

**做**



* 先本地 worktree，后 box/VM；复用现有 relay/box，不先造云。

* 一个内核 loop，Host 只做执行；不新增第二套 Agent runtime。

* 先 artifact + review，再加角色；没有评审门的 “多 Agent” 只是并行聊天。

* 先权限与审批，再做插件市场。

* 先 Android 产品门，再谈 iOS。

**不做**



* 不把 14 个仓库各做一个功能；不追 star 数。

* 不引入 Python/TS Agent 框架当第二大脑。

* 不在隔离 / 评审未完成前继续加群 Bot。

* 不做订阅包装器（Orca/Happy 的 “复用 Claude/Codex 订阅” 不是 BitBot 的前提）。

* 不自动 commit/push；所有对外副作用走审批。

* 不为 “多 Agent” 让多个 Bot 重复做同一件事。

## 5. 指标



| 指标         | R1   | R2   | R3   | R4        |
| ---------- | ---- | ---- | ---- | --------- |
| 静默失败       | 0    | 0    | 0    | 0         |
| 重跑可区分      | 100% | 100% | 100% | 100%      |
| 编码任务通过     | —    | 5/5  | 5/5  | 5/5       |
| 团队任务通过     | —    | —    | 3/3  | 3/3       |
| 评审拦截预埋 bug | —    | —    | 3/3  | 3/3       |
| 文件冲突       | —    | 0    | 0    | 0         |
| 成本可控       | —    | —    | 估算   | 实账 + 预算硬停 |
| 用户可达 CM    | +3   | +5   | +5   | +3        |

> “用户可达” 按 
>
> `docs/qa/product-readiness.md`
>
>  的口径算，不拿 CM PASS 冒充。

## 6. 第一周任务清单与进展（2026-11-30）



1. **ADR：**`Workspace`**&#x20;归 Host，内核只拿&#x20;**`workspaceId`**&#x20;与能力** —— 待办。

2. `eval --no-cache`**，基线 10 场景** —— 待办。

3. `taskSig`**&#x20;的&#x20;**`force`**&#x20;/&#x20;**`rerun`**，UI 加 “重新执行”** —— 已完成：IPC 透传 `force`，final\_report 卡有 “重新执行”；同 `message_id` 重试不重复落 user 行。

4. `room_turn`**&#x20;单一路径** —— 已完成：桌面 / CLI / 移动端共用 `dispatchRoomTurn`；失败如实报错，不静默。

5. `AgentTrace`**&#x20;schema / JSONL / replay** —— 已有 K-6 门禁（`prove_trace_replay` 14/14）；统一的产品回放视图仍待办。

6. **R2 第一个 fixture：BitBot 仓库里一个真实失败测试** —— 待办。

## 7. 如果只有两周

只做 **R1 + AgentState v0 + 显式重跑 + Action 账本**。先让 Bot 成为可追踪、可召回、可停止的对象，再给它手；否则只是多了一个会跑 shell 的聊天框。

## 8. 一句话

**下一版做 “有工位、有记忆、有审阅的 Bot 团队工作台”，不做第 15 个聊天壳。**