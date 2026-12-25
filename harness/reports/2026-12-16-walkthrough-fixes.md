# Bit Bot 桌面版 · 新用户走查清单逐项修复（第 106 轮，2026-12-16）

来源：WorkBuddy《Bit Bot 新用户模拟走查问题清单》（本地副本 `/Users/zfl/Workbuddy/2026-12-10-20-52-47/BitBot-新用户走查问题清单-2026-12-16.md`，原链接需登录）。

## 本轮已修（真机 reload 复验）

| 编号 | 问题 | 修复 | 真机证据 |
|---|---|---|---|
| P0-1 | 失败卡全是内部术语 | 失败卡白话一行（`hopFailPlain`：missing_handoff→「没按约定在末尾写「交接」四行…下一棒没法接着干」；timeout/missing_key/rate_limit 各有白话）；技术行收进 `<details class="room-qa-raw">`「详情（技术信息）」；追加示范话术 `.room-qa-example` | 群聊首屏红卡：`第 1 棒没跑通 · 情报侦察员 · 第 3/3 次` + 白话原因 + 折叠技术信息；`shots/2026-12-16-r106-room-redcard.png` |
| P0-2 | `#sess-new` title「新对话」却弹「新建 Bot」 | 改为菜单 `#sess-new-menu`：新建对话 / 新建 Bot；title「新建（对话 / Bot）」 | 实测点开两项 rect 275,79 / 275,113.8 |
| P0-3 | 未配 key 提示条与设置页矛盾 | `refreshConfigGate` 在 `llmStatus.keyed=false` 时补查 `secrets.status().fields.BITBOT_LLM_API_KEY.present`；`paintBrainConn` 同口径 | 真机 `key_configured:true` + vault present → 不再出提示条 |
| P0-4 | Bit Bot 私聊把内核原文报错当正文、时间 00:00 | 新增 `appendHostNoticeCard`：标题「定时任务这一轮到点没跑完」、`任务 routine-xxx · 内核异常退出 · 日程没停，下次到点还会再跑`、按钮「立即补跑」、原始信息收进 `<details>`；三语字典 | 真机 DM 出现 2 张卡，`#log .msg` 含 `kernel_crashed` 明文 0 条；`shots/2026-12-16-r106-dm-notice.png` |
| P0-5 | 「自动化」看不见 Bot 级定时任务 | `host_ffi.listAllRoutines()` + `ipcMain bitbot:routines:list {all:true}`；指挥台归到「Bot 定时任务（未归属团队）」组；群资料空态提示「另有 N 条 Bot 级定时任务，在「自动化」里查看」 | 真机测试 `routines.list({roomId:''})` 仍空（旧进程）；需重启 Electron 后新 IPC 生效（代码经 `node --check`） |
| P1-1 | 群在侧栏出现两次 | 组头改「自媒体内容团队 · 成员」+ `data-group-label`；文案不再与群行同名 | 真机 group-head `自媒体内容团队 · 成员|5` |
| P1-2 | 「已完」徽标与进度 0/1 矛盾 | `command_center` 徽标：closed 且 returned<total → 「未完成」（`cmdNotDelivered` 三语） | `node --check` 过；需重启 Electron 生效 |
| P1-4 | L3 工作条常驻占半屏 | 工作条加「收起」按钮 `#wb-fold`，`localStorage bitbot.wbStripFolded.v1` 记忆，折叠隐藏工件/详情/指标等只留头部 | 真机按钮存在；非需求台视图下工作条默认隐藏 |
| P1-5 | 点「回复 成员」只塞 `@名字 ` 无提示 | 新增 `#mention-hint` 提示条「已填入 @{name}：在后面补一句要它做什么，再按回车发送」，输入即消、Esc 消 | 代码+三语；门禁通过 |
| P1-6 | 连接应用三种叫法 / 静默失败 | `caAdded` 统一「已连接」；副标题加「已连接里有预置的示例连接…」；添加失败追加 toast `X 没添加成功：reason` | 门禁通过 |
| P1-8 | English 只翻译壳 | 语言下拉选项文案改为「English（部分界面暂未翻译）」；新增文案全部走三语字典（`prove_copy_contract` 15/0） | `prove_copy_contract` 15/0；`prove_m33_grokchrome` 8/0（断言同步放宽） |
| P1-9 | 侧栏搜索不过滤 | 根因：`#bot-list [hidden]` (1,1,0) 压不过 `body.grok-ui.ref-surface… #agents .sess-row` 的 `display:flex !important`（3 id）。补同权重规则 `… #agents #bot-list .sess-row[hidden] { display:none !important }` | 真机输入「情报」：仅「情」可见，其余 `display:none` |
| P1-10 | ⋯ 菜单后 4 项被截 | `.composer-menu max-height: min(72vh, 560px)` | 真机 `clientHeight 442 === scrollHeight 442`，完整显示 |
| P2-1 | 群资料定时任务文案矛盾 | placeholder 改「…发到群里」；删除 toast 说清保留审计；时区脚注「按你的时区（{tz}）计算」 | 门禁通过 |
| P2-5 | （部分）超长提示词不折叠 | 未做（时间 00:00 真因仍未查实） | — |

## 尚未修（下一轮 backlog）

- P0-6：建队未覆盖「排版」角色说明 / 群上限 6 文案。
- P1-2 余项：顶栏「已答 N」与「已完」口径、成员「待命」应显失败、成员简介截断。
- P1-7：设置 9 页签分「常用/高级」、footer 遮挡正文、「登录=创建 profile」改名、「已配置：llm」、开发者控制台文案（动作账本/用量/快捷键等）。
- P1-8 余项：其余英文化。
- P2-2：新建 Bot 表单「编辑资料」指路、职责/描述区分、模板重名「公号主理人」、缺排版模板。
- P2-3：`brief/voice.md` 等黑话、只做这一件事矛盾。
- P2-4：需求台内部研发工单 / 新用户演示数据。
- P2-5：消息时间 `00:00` 真因（消息字段有合法 `at` ISO）、长提示词折叠。
- P2-6：并发提交界面跳变需打包版复走。
- P2-7：启动层「选题、写作、排版」示例、隐藏「能力」面板/重复隐藏按钮。
- Bot 级定时任务在「自动化」只读（暂停/补跑/删除要求 roomId 归属校验）。

## 验证

- `node scripts/prove_copy_contract.js` 15/0（新增文案全部接入三语字典）
- `node scripts/prove_m33_grokchrome.js` 8/0（English option 断言同步）
- `node scripts/prove_agency_qa_verdict.js` 12/0；`prove_content_workbench` 149/0
- `node scripts/eval_wechat.js --all` PASS；`harness_audit` 47/0；`check_harness` 128/0
- `node scripts/gate.js --all` 66/66；`moon test` 460/460
- 真机 Electron :9231 reload 逐项复验（见上表）
