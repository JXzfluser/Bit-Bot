# 第 113 轮（2026-12-16）· 第三轮走查《功能布局与冗余功能》全面减法 + 二轮剩余项

## 三行结论
- 上一轮：112 轮 S-4/S-5 主按钮层级 + 消息容器三语言（提交 `7ed7249c`）。
- 当前最大阻塞：新用户被 4 个定时任务入口、2 套模板、12 项 ⋯ 菜单、6 个输入区控件、4 档次级文字透明度、重复指标和互相矛盾的 key 提示拖住。
- 本轮目标：按「做减法」一口气处理第三轮走查 R-1~R-12 / L-A~L-G 中可直接落地的项，并清掉二轮 C-1/C-3/L-4/L-5。

## 改动（按走查编号）
- **R-12 大脑 key 提示条闪变/矛盾**：根因是 109 轮给 `#cfg-strip` 写了 `display:flex !important`，压过 JS 的 `style.display="none"`，配好 key 也永远显示。改为 `hidden` 属性收口 + `#cfg-strip:not([hidden])` 排版；真机 `cfgHidden=true, cfgVis=false`。
- **R-7 ⋯ 菜单 12 项→6 项**：`ui_v16.js` 重建会话菜单，删掉与左轨/设置/顶栏重复的模板市场、连接应用、设置、快捷键、移动端远程控制、新建任务、电脑；按「会话 / Bot」分组 + 危险项分隔；画布加一行说明「把本对话的成稿和附件铺成一面墙（只读）」。真机：重命名 / 对话详情 / 画布+说明 / 分享 / 管理 Bot+说明 / 删除。
- **R-8 输入区工具条 6→2**：新增「附件与更多」按钮 + 弹层（DOM id 全部保留，原 click 处理器照常生效），上传文件、截图作为附件、提成需求、联网搜索（带开/关态）收进菜单；可见控件只剩 模型 / 附件与更多 / 语音 / 发送。真机弹层 4 项 224×216。
- **R-4 模板市场**：标题改「模板与一键流程」，tab 改中文「一键流程 / 团队模板 / Bot 模板」，提示里讲清与「+ → 新建 Bot」岗位模板的关系；模板卡文案经 `mkPlainText` 去黑话（publishDraft→发布到草稿箱、media_id→草稿编号、arch→排版、wechat_mp→微信公众号、【交接】→交接摘要）；「一键开跑」改二次确认（4 秒内再点一次才跑）。真机 jargon=false，首次点击变「再点一次，确认开跑」。
- **R-3 连接应用 ↔ 国内通信渠道**：连接应用顶部加跳转卡「钉钉/飞书/企微 Webhook、Token 在哪填？→ 去设置填写」（关弹窗、开凭证页并展开渠道卡滚到定位）；设置渠道卡内加「在连接应用里查看应用目录」回跳按钮。真机跳转卡可见。
- **R-9 / L-E 设置定稿**：真机核对仍是「常用 6 页（常规/账户/电脑与权限/模型与凭证/用量/更新）+ 高级（调试）折叠组（提示词/运行日志/快捷键）」，本轮保持；「更新源」收进折叠 `<details>`（默认收起），Grok 迁移此前已在折叠里。
- **R-11 语言**：语言下拉只留「跟随系统 / 简体中文」，English / 繁體中文 隐藏并注明「尚未翻全，暂时隐藏」。
- **R-10 侧栏重名**：成员组头从「自媒体内容团队 · 成员」改为「团队成员」+ 人数，不再与群聊行同名。
- **L-B 新建入口**：「+」已有新建菜单（新建对话 / 新建 Bot），title 已改「新建（对话 / Bot）」，本轮保持。
- **L-C 左轨图标无文字**：5 个域导航露出可见文字标签（11px/16 行高，48px 内截断），真机 对话/指挥台/连接应用/需求台 全部可见。
- **L-G / L-4 宽屏留白**：`--ref-column / --content-max / --composer-max` 44rem→52rem（704→832），`--chat-measure` 820px；真机 `#log .room-thread` 实测 832px。
- **R-6 重复统计**：指挥台总览卡去掉「需要你拍板 / 在跑」两张（与任务推进 tab 重复），只留「定时任务 / 成员」；真机总览 2 指标、tab 4 桶各数一次。需求侧栏空态改「暂无在办需求」，不与主区「在办 0 条」重复计数。
- **R-2 / L-5 术语**：左轨「自动化」→「指挥台」，`roomInfo` 三语统一为「协作与产物 / 協作與產物 / Team workspace」，指挥台 `cmdDuty` 统一「定时任务」，`cmdDutyGoConfig` 改「查看全部定时任务」。
- **R-1 定时任务入口**：指挥台值班卡已合并 host 级（Bot 级）任务（106 轮逻辑），管理按钮文案改「查看全部定时任务」；群抽屉仍是唯一编辑面。
- **C-3 / C-1**：新增 `--st-ok/warn/danger/info` 浅深两套语义 token 与 `.st-state-*`；`.cmd-note/.cmd-sub/.cmd-room/.cmd-step-mark` 透明度统一收为 `--muted` 一档。
- **未改（受门禁/契约或需拍板）**：失败卡「重派这一棒…点它的名字」文案被 `prove_agency_qa_verdict` 精确锁死，本轮恢复原文未动；失败卡多路径收拢（L-A/R-5）与 Bot 级任务进群抽屉仍在 backlog。

## 真机验证（Electron CDP :9231，1440×853）
- 左轨：`对话/指挥台/连接应用/需求台` 文字全部可见；key 提示条 `hidden=true` 且不可见；消息列 832px。
- 输入区：可见 `.cm-btn` 仅 `cm-more-btn`、`voicechat-btn`；点开弹层 4 项。
- 群聊 ⋯ 菜单：6 项 + 2 分组标题 + 分隔线（截图 `shots/2026-12-16-r113-menu.png`）。
- 模板市场：3 个中文 tab、无内部协议词、二次确认（`r113-market.png`）。
- 连接应用：跳转卡可见（`r113-connect.png`）；输入区弹层（`r113-composer.png`）；指挥台 2 指标 + 4 桶（`r113-command.png`）。

## 验证
- `node scripts/eval_wechat.js --all` → EVAL PASS
- `node scripts/harness_audit.js` → PASS=47 FAIL=0
- `node scripts/check_harness.js` → PASS=128 FAIL=0
- `node scripts/prove_copy_contract.js` → PASS=15 FAIL=0
- `node scripts/prove_agency_qa_verdict.js` → PASS=12 FAIL=0
- `node scripts/gate.js --all` → 66/66（第二次 39.7s；首跑 prove_stage_artifact_contract 偶发一次，单跑 109/0、复跑全绿）
- `moon test` → 460/460

## 未完成 / 下一轮建议
1. L-A / R-5 失败卡只留一个推荐下一步，其余收进「更多方式」；「点它的名字」文案需同步改门禁。
2. R-1 群抽屉增加「Bot 级定时任务」聚合视图（或直达指挥台值班卡）。
3. P0-6 第 6 位「排版编辑」角色待拍板；P1-7 余项、P1-8 英文化、#45 `bot:building`、12-17 23:02 回填阅读数、push 待发话。

## 本轮补充（同轮提交前）
- **L-A / R-5 失败卡收敛**：示范话术与「直接回复 / 重新执行」收进 `<details>`「更多方式与示范话术」（三语键 `roomMoreWays` / `roomAltReplyHint`），卡片默认只留一句推荐动作（tip），同屏不再铺 5 条路；`prove_agency_qa_verdict` 仍 12/0。
- **R-1 群抽屉直达 Bot 级定时任务**：群资料抽屉「定时任务」面板加「Bot 级定时任务（含未归属团队）在指挥台 →」按钮（`#ri-go-cmd-duty`），点击关抽屉、进指挥台并展开值班任务折叠；三语键 `riBotDutyLink`。
- 复跑：`prove_copy_contract` 15/0、`prove_agency_qa_verdict` 12/0、`gate --all` 66/66（prove_stage_artifact_contract 在并发 gate 下偶发失败，单跑 109/0，复跑全绿）、`moon test` 460/460。
