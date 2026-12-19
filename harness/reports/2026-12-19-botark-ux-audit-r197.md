# BotArk 复刻 · UX / UI / 功能全量走查（第 197 轮）

> 依据 `harness/skills/botark-design/SKILL.md` 与 `references/checklist.md` 的走查表，对本机运行中的 BitBot 桌面（CDP 9333，1470×858）逐屏实测，对照 `/tmp/botark/src/renderer/src/` 源码与 `docs/assets/*.webp` 参考截图。
> 证据类型：源码行号 / CDP computed style / 截图（`/tmp/bitbot-197-*.png`）。

## 1. 走查总表

| # | 面 | 发现 | 级别 | 对照依据 | 状态 |
| --- | --- | --- | --- | --- | --- |
| A1 | 单聊 · Composer | 聚焦时浏览器在胶囊卡里再画一圈蓝色 UA focus ring（computed `outline: solid 2px color(srgb 0.086 0.502 0.953 / 0.7)`），与 `#composer` 自身 1px hairline 叠成「框中框」；BotArk 聚焦只让卡框加深一格（`focus-within:border-ink/15`） | P0 | `components/chat/Composer.tsx`、`botark-light.webp` | **本轮已修**（`botark_chat_layout.css`：`#text/textarea:focus-visible` outline none，焦点反馈交给 `#composer:focus-within` 的 `--ark-hairline-strong`） |
| A2 | 群聊 · 右详情 | `#room-rail` 原始形态：320px、头部「群资料」+ 文字「关闭」按钮、无 Room Hero（头像簇/群名/N 位成员）、Tabs 为 999 胶囊而非分段滑块、无 Section 折叠头与计数胶囊 | P0 | `rooms/RoomInspectorPanel.tsx`、`feature-rooms-light.webp` | **本轮已修**（见 §2） |
| A3 | 群聊 · 交互 | 点对话头居中胶囊无响应（只有右上「群资料」按钮能开），与「胶囊 = 详情开关」的 BotArk 交互不一致；胶囊无 `aria-expanded` | P0 | `components/chat/ChatHeader.tsx`（`data-capsule` → `toggleInfoPanel`，`aria-expanded={infoOpen}`） | **本轮已修**（点胶囊开合 + Enter/Space + `aria-expanded`/`aria-controls`） |
| A4 | 群聊 · 关闭钮 | `#ri-close` 有全局 `.bb-btn::after{content:"×"}`，图标化后冒出第二个 × | P0（回归） | 实测截图 `× ×` | **本轮已修**（`::after{content:none}`） |
| A5 | 单聊 · Composer 形态 | 仍为双行卡（textarea 行 36px + `#composer-more` 工具行，总高 90px）；BotArk 是单行胶囊（~52px，`+ 输入 [↑]`），模型 chip 挪不到同一行 | P1 | `components/chat/Composer.tsx` | done（第 198 轮：单行 56px 胶囊、radius 26px、输入与工具条同行；`prove_composer_multiline` 7/0） |
| A6 | 单聊 · InfoPanel | 196 轮已做概览/活动/记忆；缺「设置」tab —— 编辑/置顶/复制/隐藏/设 Primary/删除/记忆增删仍在老 `#bot-rail`（仅右键菜单可达） | P1 | `info/InfoPanel.tsx` | 部分 done（第 199 轮：Hero 铅笔内联重命名、概览「管理」Section 置顶/取消置顶/复制/隐藏/恢复/设 Primary 走 `bots.op` 静默写入、记忆 tab 可增可删走 `memory.add/forget`；编辑资料/删除仍在右键菜单与 `#bot-rail`） |
| A7 | 单聊 · 对话内容 | 长报告 Article Card（>360 字 markdown → 文章卡 + 头部「文章/报告文档 · N 字 · 右侧画布阅读」+ 展开/收起） | P1 | `components/chat/MessageBubble.tsx`、`botark-light.webp` | done（第 200 轮：`features/botark_article_card.js/.css`；阈值 >360 字且含标题/表格/围栏或 >800 字；头部图标砖+标题+字数元信息、折叠 340px+渐变遮罩、底栏展开/阅读；复用既有 `#doc-pane` 阅读面；明暗 CDP 截图 `/tmp/bitbot-200-light.png`、`/tmp/bitbot-200-dark.png`） |
| A8 | 群聊 · 编排能力 | `RoomInspectorPanel` 的「编排」分区（自主接力/手动 @、单轮上限 stepper）、群名重命名（pencil InlineEdit）、成员拖拽迁群在 BitBot 无对应真实接口/入口，未复刻 | P1 | `rooms/RoomInspectorPanel.tsx` L100–170 | 记录（缺真实 API，不为壳而造） |
| A9 | 群聊 · 任务区 | 成员面板里 app_main 渲染的「任务 N」列表样式保留旧版，与新的 Section 头/卡片语言略不一致 | P2 | 截图 `/tmp/bitbot-197-room-members-light.png` | done（第 199 轮群聊验收卡 Sand 化；第 201 轮成员面板「任务 / 产物」列表统一：`botark_room_inspector.css` §6——Section 头 chevron + 计数胶囊（对齐「成员」头）、任务行为 12px hairline 卡片 + `--ark-surface` + hover 描边加深、状态胶囊 done=状态绿 12% 底 + 绿墨字 / waiting=状态橙 14% 底 + 橙墨字 + 6px 状态点；明暗截图 `/tmp/bitbot-201-members-light.png`、`/tmp/bitbot-201-members-dark.png`） |
| A10 | 群聊 · 消息卡 | 群聊错误卡（红底大卡「第 1 步没跑通…」）与 BotArk 中性消息卡语言不统一；群聊顶栏仍保留「群资料」文本按钮 + ⋯（作为既有入口保留）；失败卡公开行曾回显 `connect ETIMEDOUT IP:443` 等原始英文网络错误 | P2 | `/tmp/bitbot-197-room-artifacts-light.png` | done（第 199 轮视觉统一，纯 CSS 不动业务逻辑；明暗截图 `/tmp/bitbot-199-room-light.png`、`/tmp/bitbot-199-room-dark.png`。第 202 轮补文案人话归一化：独立 feature 模块 `features/botark_error_copy.js` 后处理 `.room-qa-why`，五类网络错误（超时/拒绝/DNS/中断/5xx）归成三语人话并保留前缀，原始错误留在既有 `.room-qa-raw` 技术详情；探针 5 类样本全归一化、非网络对照样本不动；三语 15 键齐全；明暗截图 `/tmp/bitbot-202-why-light.png`、`/tmp/bitbot-202-why-dark.png`。第 204 轮同规则扩到指挥台「任务推进」列表 / 任务步骤：`TARGETS` 加 `#cmd-detail .cmd-line`、`#cmd-detail .cmd-step-text`，`prefixOf` 只在冒号后紧跟可分类网络错误时保留前缀（`.cmd-step-text` 的 `IP:443` 冒号不再误当前缀）；实测 25 条任务里 22 个原始英文错误节点归一化为「情报侦察员：目标服务拒绝连接，结果没交回来；稍后可以再试一次。」/「情报侦察员：网络连接超时，结果没交回来；稍后可以再试一次。」/「目标服务拒绝连接，…」，全文档原始错误残留 0、`dataset.arkEcRaw` 留原串；截图 `/tmp/bitbot-204-cmd-after.png`、`/tmp/bitbot-204-cmd-dark.png`） |
| A11 | 启动/主页 | 刷新后偶发主区自动回到内嵌工作台（body 残留 `ark-studio-inline` 且 `#studio-modal` 可见；需手动 `__bitbotContentStudio.close()` 才回到聊天），与用户「一进主页就弹出来」的旧反馈同类 | P1 | CDP 多次观测 body class | done（第 198 轮：移除 `content_studio.js` 的 `maybeBootOpen` 启动调用，保留入口与 `clearBootStale`；reload 实测默认落单聊欢迎页） |
| A12 | 设置 / 工作台 / ⌘K / 需求台 | 194/193/191 轮已核：只占主区、208 子导航、明暗可读；⌘K 消息命中高亮已修 | — | 第 193/194 轮日志 | done |
| A13 | 深色巡检 | 指挥台 `#app-rail-command` 仍待巡检；设置面板深层联动仍挂 `app_main.js`（AH-05 基线禁增长） | P2 | 第 191/193 轮未完成项 | done（第 199 轮深色回填框；第 201 轮指挥台整页深色巡检：首屏 / 任务推进列表 / 右侧成员·定时任务·待发清单 / 「全部定时任务」弹层 / 「待发清单」弹层 / `#cmd-dock` 明暗可读，程序扫描白底 0 命中、低对比文本 0 命中；截图 `/tmp/bitbot-201-cmd-dark.png`、`-2.png`、`-3.png`、`-routine-dark.png`、`-todo-dark.png`） |
| A14 | 移动端 | 184 轮已落 Ark 明暗主题与悬浮胶囊 dock；四视图（Chats/Rooms/Approvals/Sync）与扫码配对未做；18765 进程缓存旧模块需重启复验 | P2 | `hosts/web/mobile.html`、`docs/design/botark-replication-plan.md` | later |
| A15 | 文案 / token / a11y | 新增可见文案全部入 `i18n_dict.js` 三语（本轮 +1 键×3）；图标关闭钮补 `aria-label/title`（跟随三语）；折叠头 `aria-expanded`；`audit_style` 0 违规 | — | checklist §1 | **本轮通过** |
| A16 | 单聊 · 消息行 | 助手消息仍是旧三段式：头像/名字/角色/时间横排在气泡上方一行（`.msg-grok-head`），每行重复；连续同一 Bot 的头像不收敛；meta 不随 hover 显隐 | P1 | `components/chat/MessageBubble.tsx`、`MessageList.tsx` | done（第 203 轮：`features/botark_chat_rows.js/.css` —— 头像 28px 挪进左列槽 `.ark-row-av`，名字/角色/时间并进 `.msg-actions.ark-row-meta`（默认 opacity 0，hover/focus 显形），连续同一 Bot 消息 `.ark-row--cont` 隐头像，气泡 18px / 8px 14px / 14·24 / 6% 墨底 / `max-width: min(78%,640px)`，消息列 padding 24/32/28、max-width 860；CDP 探针量测头像 28×28 x=446、气泡 x=484、meta opacity 0→hover 1、暗色气泡 rgb(242 242 242/.06)；截图 `/tmp/bitbot-203-probe.png`、`-hover.png`、`-dark.png`。第 204 轮修用户行带引用条错行：`.msg.user:has(> .msg-reply-quote)` 引用行 1 / 气泡行 2 / 折叠钮行 3 / 时间·操作·状态行 4（原来 `.body` 也占行 1 与引用条叠在同一格）；CDP 探针量测引用 y=395 b=423、气泡 y=429（gap 6px）、actions 行 4、overlap=false；截图 `/tmp/bitbot-204-quote.png`） |
| A17 | 外壳 · 左侧导航 | 64px 图标轨 + 268px 侧栏两套导航并存（左轨 对话/工作台/指挥台/需求台/连接应用，侧栏又一套）；「新建对话」药丸按钮与 BotArk 圆钮不同构；列表密度/字号/品牌标与 BotArk 单栏 280 不一致；「群聊协作」折叠头双箭头「▾▾」 | P1 | `components/layout/AppShell.tsx`、`sidebar/Sidebar.tsx` | done（第 203 轮：`features/botark_shell_nav.js/.css` —— `--ref-rail-w:0` / `--ref-sidebar-w:280`、`#app-rail` 隐藏，4 个去处镜像到侧栏 `#ark-sb-nav` 行（36 高 / 12 圆角 / 16 图标，代理原按钮点击并同步 aria-current 与角标）；顶行 54px 让位红绿灯 78px；搜索 32 胶囊；新建 32 圆钮「+」；列表行 48 / 头像 32 / 副行与时间 11px；折叠头只留一颗三角；底栏品牌标黑底白 B；CDP 量测 `#agents` x=0 w=280、`#main` x=280、`#ark-sb-nav` 4 行；截图 `/tmp/bitbot-203-after1.png`、`/tmp/bitbot-203-caret2.png`） |
| A18 | 弹窗 · 新建 Bot / 重命名 / 删除确认 / 权限确认（18 个 `.bb-modal`） | 弹窗沿用旧样式：标题 20/500、输入 34 高 12 圆角（`ui_chrome.css` `!important` 钉死）、按钮 31 高 8 圆角非胶囊、遮罩 0.35、无进场弹簧；4 个无头弹窗（权限确认 / 重命名 / 删除会话 / 删除 Bot）无关闭 × 也不能 Esc 关；新建 Bot 弹窗在 i18n 刷新后标题被改回「编辑资料」 | P1 | `components/ui/Dialog.tsx`、`Button.tsx`、`Field.tsx`、`globals.css`（`--shadow-dialog`、`dialog-rise`） | done（第 205 轮：`features/botark_dialogs.css` + `botark_dialogs.js` + `botark-theme.css` 4 个新 token —— 居中 `.bb-sheet` 统一 16 圆角 / 0.5px 强线 / shadow-dialog / padding 20 / 标题 15/600/20 / 说明 13/20 / 输入 36 高 10 圆角聚焦蓝边 3px 环 / 胶囊按钮 28（primary accent、danger 10%）/ 420ms shape 进场 + 220ms 遮罩；4 个无头弹窗注入 `.ark-dlg-head` + 28×28 × 并支持 Esc；`fixBotFormTitle` 修新建/编辑标题与副标题对齐；CDP 量测 `#bot-edit-modal` 560×732 圆角 16 阴影 `0 24px 80px`、`#session-rename-modal` 420×165 点 × 关闭、Esc 关 `#session-delete-modal`/`#bot-delete-dialog`、暗色 rgb(31,31,31)；截图 `/tmp/bitbot-205-botform.png`、`/tmp/bitbot-205-botform-dark.png`、`/tmp/bitbot-205-rename.png`；右抽屉 3 个与设置面板/画布/产物/分享本轮排除） |

## 2. 本轮落地的复刻（A2 / A3 / A4 + A1）

对照 `rooms/RoomInspectorPanel.tsx`、`components/info/Section.tsx`、`components/chat/ChatHeader.tsx`：

- 壳层：#room-rail 仍贴聊天头下沿、300px（`--ref-drawer-w: 300px`）、`--ark-main` 画布 + 左侧 0.5px `--ark-hairline`，与 196 轮 InfoPanel 同宽同几何。
- PaneHeader：52px，隐藏 `#ri-title` 文本；关闭钮改 32px 圆形图标（`font-size:0` + SVG mask ×），hover `--ark-hover`、active `scale(.9)`、`focus-visible` 焦点环；`aria-label/title` 跟随三语。
- Quiet Room Hero：成员头像簇（取 `.ri-member .ri-av` 的首字与 `--av` 色，最多 3 枚 + `+N` 胶囊，2px `--ark-main` 描边叠压；无成员时回退群组图标）+ 群名 15/600 + 「N 位成员」12 muted（新增三语键 `arkRiMembers`）。数据全部来自真实 DOM。
- Gliding Tabs：`--ark-hover` 槽、圆角 10、内边距 2；滑块 `.ark-ri-thumb` 白面 `--ark-surface` + `--ark-shadow-bubble/card`，`transform/width` 0.3s `--ark-ease`；用 rAF + 点击后重摆，实测切换「成员」时 thumb 与选中项 delta=0 / 宽差=0。
- Collapsible Section：产物 / 定时任务 / 资料库三面板注入 Section 头（chevron 旋转、标题 data-i18n、计数胶囊实时读列表条数）；点击折叠 `hidden` 等价行为（`ark-ri-collapsed`），状态存 localStorage `bb.ark.ri.sections`，`aria-expanded` 同步。成员面板复用 app_main 的 `.v16-ri-members-head`，按 Section 头样式渲染（chevron mask + 计数胶囊）。
- 卡片与行：`.ri-item` 12px 圆角 + 0.5px hairline + hover 加深；成员行圆角 10 + hover `--ark-hover`；按钮胶囊。
- 交互：点对话头居中胶囊开合群资料（忽略按钮内点击，键盘 Enter/Space 可用）；既有右上「群资料」按钮行为与 id 不变；`aria-expanded/aria-controls` 与面板状态同步；Esc 既有面板行为不变。
- 边界：未改 `app_main.js`、未改任何被 prove 钉死的源规则与 id；新增文件 `botark_room_inspector.js` / `.css` 由 `features/index.js` import 并挂 `<link>`，版本号已升。

## 3. 需求评审（产品经理视角）

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A. 群聊右栏 RoomInspectorPanel 化 + 点胶囊开合 + Composer 聚焦双层框 | 高：群聊是自媒体内容团队唯一多 Bot 协作入口，右栏是群聊时唯一上下文面板；聚焦蓝框位于全应用最高频输入 | 强：源码对照 + 实测 computed + 截图 | 中 | 低（纯增量文件 + 高特定度覆盖） | 强：CDP 量 rect/thumb/computed + 明暗截图 + 门禁 | **本轮执行** |
| A19 | 外壳 · 左侧栏布局 | 5 条 36px 大字去处行（工作台/对话/指挥台/需求台/连接应用）占掉首屏 186px，最近对话被压到 y=256；底栏「设置与账号」大字行 + 三图标；群聊头像浅灰圆角方 + 13px 小色块；与用户「像豆包那样收进对话、能简洁就用图标」诉求不符 | P1 | `sidebar/Sidebar.tsx`、`WorkspaceNavButton.tsx`、`components.md` 分段控件 | done（第 206 轮：`features/botark_shell_nav.js/.css` —— `#ark-nav-dock` 32px 图标段控（`--ark-hover` 槽 / 选中 `--ark-surface` + `--ark-shadow-bubble` / 5 格等分 51+49×4 / 图标 17px / 文字进 1px 读屏与 tooltip / 角标 15px 右上小胶囊）；底栏 `#ark-sb-settings` 32 圆钮隐藏文字与品牌标；群聊头像 32 实心圆 `--av` 底；CDP 最近对话 y 256→102、点需求台行 active 且源按钮 aria-current=page；截图 `/tmp/bitbot-206-after.png`、`/tmp/bitbot-206-dark.png`） |
| A20 | 单聊 · Composer 联网搜索 | 开关冷启动后显示「关」（`search_default=true`、`aria-pressed=true`，但 `.cm-state` 文案与 `aria-checked` 未同步——水合只改了 aria-pressed，sync 闭包在另一个 IIFE）；且第 113 轮被移进「附件与更多」弹层，`ui_ref_shell.css` 为它准备的 28px 图标钮配方悬空 | P0 | `ui_ref_shell.css` `#composer .cm-bar > #web-search-toggle` 配方、`app_main.js` `wireComposerControls` | done（第 206 轮：`features/botark_composer.js/.css` —— 把 `#web-search-toggle` 搬回 `.cm-bar` 做 28px 地球图标钮（开着浅底 + 右下 5px 实心点，文字 1px 读屏），`role=switch`；`sync()` 冷启动/点击后把 aria-pressed 镜像到 aria-checked、`.cm-state`（`data-i18n=toggleOn|toggleOff` 三语）与 `.is-on`；CDP：重载后 pressed/checked=true/state=开/data-i18n=toggleOn/底 rgba(28,28,28,.09)；点一下 关/false/持久 false，再点回 开/true/持久 true；截图 `/tmp/bitbot-206-after.png`、`/tmp/bitbot-206-dark.png`） |
| B. Composer 单行 pill 重排 | 中高（首屏最显著形态差） | 中（需先算 `prove_composer_multiline` / `#composer-more` 约束） | 中高 | 中（多行输入/附件条/模型菜单回归） | 中 | 下一轮 |
| C. InfoPanel 补「设置」tab 迁入 `#bot-rail` 写操作 | 高（右键入口不可发现） | 中（`openBotRail` 在 IIFE 内，非全局） | 中高 | 中 | 中 | 再下一轮 |
| D. 启动自动回到工作台（A11） | 中（影响「一进主页」观感） | 强（本轮多次复现） | 低中 | 低 | 强 | done（第 198 轮） |

## 4. 验证结论（详见 auto-iterate-log.md 第 197 轮）

- `audit_style`：`botark_room_inspector.css` / `botark_chat_layout.css` / `botark_info_panel.css` 均 PASS，0 违规。
- `eval_wechat --all` EVAL PASS；`harness_audit` 47/0；`check_harness` 128/0；`prove_copy_contract` 16/0；`prove_content_workbench` 157/0；`prove_issue_desk` 142/0；`prove_architecture_health` 22/1（既有 AH-05）。
- `moon test` 460/460；`gate.js --all` 68/69（唯一红为既有 `prove_gp96_progress`，缺供应商密钥）。
- CDP：`#room-rail` `x=1170,w=300,bg=rgb(255,255,255)`；Hero `自媒体内容团队 / 5 位成员 / 4 枚头像簇`；thumb 对齐；折叠/展开/aria 通过；胶囊开合后 `data-panel=none`、`aria-expanded=false`；既有「群资料」按钮开合仍有效；单聊 InfoPanel 不受影响（w=300 x=1170）；`#text:focus-visible` outline none。