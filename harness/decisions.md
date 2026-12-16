# 决策记录（本文件：D-075 ~ D-086；更早的 D-001 ~ D-074 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

## D-075 对话卡只给「最近一条进展」一行，完整历程留在需求台（2026-12-16，第 100 轮）
背景：issue.get 的 `timeline` 一直有（接单/认领/关单 + 时间 + commit），但只有需求台详情在读；对话里的卡只说状态/分工，说不出「最近动了什么、什么时候」。对标 todos.dev B2（进展带时间戳+耗时+状态图标）。
决策：① 卡片详情取 `timeline` 按 `at` 排序的最后一条，渲染一行 `.bic-last`：色点（`data-k` = planned `#95a3cc` / claimed `#d9a441` / closed `#3f7a52`，与需求台 `.im-tl-i` 同一套）+「最近进展 · head · commit 8 位」+「MM-DD HH:mm」；`created_at` 与 `closed_at` 都有时再拼「全程 X」。② 时间/耗时函数 `bicFmt` / `bicSpent` 与需求台 `imFmt` / `imSpent` 同口径（本机时区、分钟/小时）。③ `full` 只进 `row.title`，正文不放原文；`timeline` 为空时不出行（不编「暂无进展」）。
边界：不把整条历程搬进对话流（卡片只多 1 行）；不改需求台详情时间轴；不动 `issue_loop`/服务端；「相对时间」不做（绝对时间与需求台一致）。
验收：真机 #56 → `最近进展 · 证据过关，关单 57b882c4` / `12-14 01:12 · 全程 2 分钟` / dot `closed`；fixture 在办单 #63 → `第 100 轮认领` / 无「全程」/ dot `claimed`；无 timeline 不出行；`prove_issue_desk` D51–D51d（126→130/0）、`gate --all` 66/66、`moon test` 460/460。

## D-076 需求卡按对话记在本地、渲染完就挂回来；收起 = 从记录里删掉（2026-12-16，第 101 轮）
背景：挂过的需求卡是 DOM 临时件，reload 即散（94 轮实测 reload 后 0 张）。卡挂在 #log 上，而 #log 随群/私聊切换整块重绘 ⇒ 记录必须带「哪个对话」。
决策：① 对话标识 `window.__bitbotChatKey()` = 群 `room:<composerRoom.id>` / 私聊 `s:<activeSessionId>`，与这两个变量同作用域定义；② 本地库 `bitbot.issueCards.v1` 按对话键存 `[{num, at}]`（只存单号与时间，不存标题正文；同号去重、cap 30、localStorage 读写包 try/catch）；③ 记的时机：`__attach`（focus / `#N`）与建单成功；删的时机：`dismissCard()` 先 `forgetCard(num)` 再摘 DOM（收起过的不再回来）；④ 恢复时机三处：`openRoomChat` 转录渲染后、`loadActiveSessionTranscript` 末尾、其空会话早退分支 —— 都走 `restoreIssueCards()` → `__bitbotIssueCardUi.restore()`；⑤ `restore()` 只 `appendCard` + `__attach`（不调 runtime、不写盘，状态/进展由 tick 现读），已有同号卡跳过。
边界：不解析消息文本判卡（不把普通聊天当卡）；不跨对话恢复；不动 `renderRoomTranscript`（它只清 `.room-thread`，卡是 #log 的兄弟节点，重绘不冲掉）。
验收：真机群 `room-mxlasw6h-g4z4f`：focus(56) → 记录 `{room:…:[{num:56,at}]}` → reload 自动回 #56（chip 已关、最近进展在）→ 点 × 记录 `{}` → reload 0 张；假记录 `s:other-session`/`room:other-room` 不串对话、`restore()` 重复调不堆卡；`prove_issue_desk` D52–D52e（130→135/0）、`gate --all` 66/66、`moon test` 460/460。

## D-077 侧栏 Bot 行第二行去重去噪：不重复名字、不露探活/定时任务回执（2026-12-16，第 102 轮）
背景：94 轮投诉的「布局乱」在侧栏还有三处残留（真机 DOM 实测）：① 5 个内容团队成员的 job 被填成名字（`情报侦察员.job==="情报侦察员"`），`botRoleLine` 照抄 ⇒ 行里「名字 / 名字」叠两行；② 公号主理人 DM 里全是探活回合，`botLastTextFromMessages` 把 `ListMachines: 3 registered…` 当最近摘要 ⇒ 行里一串宿主回执；③ Bit Bot 行把 `［定时任务 …］这一轮到点没跑完：routine_bot_dispatch_failed…` 当摘要。
决策：① `botRoleLineText(b,isHidden)`（纯函数，`hosts/shared/sidebar_summary.js`；index.html `botRoleLine` 同口径）：job 去空白后等于名字（剥 ★）或为空 ⇒ 退回 description 首分句（剥「你是/你负责」、按标点断），都没有才 `bot`，标签/` · hidden` 照旧；② `isProbeText(t)` = `/^ListMachines(\s*:|\s*$)/`，`botLastTextFromMessages` 跳过（探活问句与回执都跳过）；③ `isHostNotice` 加 `^[［\[]定时任务`（系统回执，原文仍在私聊流水里可查）。
边界：不改 DM 正文渲染（探活整串跳过是第 69 轮既有行为）；不清 `sessions.json` 脏行（另一条 backlog）；不把 routine 失败隐藏到丢信息——只不让它当侧栏身份行。
验收：真机群聊视图 reload：Bit Bot→`接着改已有稿子，不要新…`、公号主理人→`公众号运营`、5 成员各出 description 首句；`prove_sidebar_summary` 39→47/0（U7–U11、S3–S5）；`gate --all` 66/66；`moon test` 460/460。

## D-078 群聊失败态只说一次：红卡说全，下一步条只留动作；不再提示不存在的「重跑第 N 棒」（2026-12-16，第 103 轮）
背景：一轮失败时同一件事说四遍（红卡「没跑通」/ 下一步条「有人报错没交上」+「没跑通…重派一次」/ 升级卡「回复『重跑第 N 棒』」），而红卡注释本就写着「验收卡是唯一说全的那块」。全仓 grep：`重跑第` 只有三处文案、无任何处理器 ⇒ 死指令。
决策：① `roomNextStepBar` 失败行改用 `roomNextStopped`（不再用 `roomNextStoppedBad`，三语键删）；`roomNextFailedHint` 改成只给动作的句子（`重派这一棒：点右侧「回复」，或在下面点它的名字。`），不复读失败、不拼名字；头部的 `0 位发言 · 1 位失败` 计数保留。② 红卡升级提示改指真按钮：`…点下面「回复 {who}」再交代一次。`；升级卡 `gateTipRetry` 三语改为「改契约/提示词后，在下面回复一句再试。」；后端 `product_surface.js` 升级行尾句同改（`【升级给人】` 开头不变）。③ 判据：`重跑第`/`rerun hop` 在 index.html 与 product_surface.js 归零。
边界：不实现新的「重跑一棒」能力、不动状态机；后端文案改动需 App 重启才作用于新写进转录的升级行，界面渲染即时生效。
验收：真机群聊 reload：下一步条 `停在 情报侦察员，接下来由你定。` + `重派这一棒：点右侧「回复」，或在下面点它的名字。`，红卡提示含 `点下面「回复 情报侦察员」再交代一次`；`prove_agency_qa_verdict` 7→12/0；`gate --all` 66/66；`moon test` 460/460。

## D-079 需求线补「待验收」态 bot:review：五态分组 + 四处上色 + 标签表；关单仍可直接自关（2026-12-16，第 104 轮）
背景：todos.dev 借鉴清单 B3（待确认/待审核关口）——需求线状态机缺「证据已交、等人验收」这一格；`close --auto-evidence` 证据过关即自关（自实现自关单）。
决策：① `issue_card.js`：`BOT_STATE.review="待验收"`；`GROUPS` 五态「待接/施工中/待验收/等你补/已关」（review 插在 doing 后）；`groupsOf` 返回五桶，`CLOSED` 仍优先 `done`；② 界面四处上色：侧栏色条 `.sbi-row[data-st="review"]` #7a5bd6、侧栏胶囊 `.sbi-st.review`、详情胶囊 `.im-dst[data-k="review"]` #6a4bc4、对话卡 `.bic-chip[data-st='review']`；主区两处分组循环加 `review`；③ `issue_loop.js` LABELS 加 `review`（色 b48ae0）+ close 摘标列表加 `bot:review`；④ **不**给自关单加人工闸：`close` 行为不变，`bot:review` 留给后续 `submit`/独立审核写路径。
边界：本轮不新增写 `bot:review` 的子命令；真实 GitHub 暂无 `bot:review` 单，标签由 `issue_loop` 标签表在首次使用时建。
验收：真机 `stateOf({labels:['bot:review']})`→`{key:'review',text:'待验收'}`；Chrome fixture 需求台四组含 `review:待验收/1`、侧栏 #66 行紫条+「待验收」、详情胶囊 `data-k=review`；`prove_issue_desk` 135→140/0（D48 系列改五态 + D54–D54e）；`gate --all` 66/66；`moon test` 460/460。

## D-080 交验收是独立一步（submit），与关单分开（第 105 轮）
- `issue_loop submit <n> --auto-evidence|--evidence` 复用 `close` 的证据闸；过了 → 贴证据评论 + 摘 building/planned/queued 加 `bot:review`，**不调 `gh issue close`**；不过 rc=2 贴评论不摘标。
- `close` 行为不变（证据过关仍直接 `bot:done` + 关单，可从 review 直接关并摘 `bot:review`）；不给 Bot 自关单加人工闸。
- 独立审核角色先不拆 `role/reviewer`（单人 + Bot，审核人就是用户）；等有「除用户外的人验收」再评估。
- 验证：prove_issue_loop P38–P40c（75→81/0）；docs/issue-loop.md 状态机表与命令段同步。

## D-081 走查清单的失败态与布局按「先白话说人话、技术细节可展开」修（第 106 轮）
- 背景：WorkBuddy 新用户走查清单 23 条。根因集中在三类：① 内部术语直接当正文（P0-1 失败卡、P0-4 DM 原始报错、P0-5 群/宿主定时任务口径不一）；② 作者样式 `!important` 压过 `[hidden]`（P1-9 搜索不过滤）；③ 无收起的常驻条（P1-4 工作条）。
- 决策：失败态一律「白话一行 + 技术信息收进 `<details>`」，并给可抄的示范话术；`#sess-new` 改成两项菜单（新建对话 / 新建 Bot）；`[hidden]` 过滤规则必须写到与被覆盖规则同等权重；新增可见文案一律走三语字典（`prove_copy_contract` 守）。
- 边界：不新增功能；`main.js`/`host_ffi.js` 的 `routines:list {all:true}` 需重启 Electron 生效；走查未修项记入 backlog。
- 验证：真机 reload 逐项（搜索仅「情」可见、菜单两项、⋯ 菜单 442/442、DM 通知卡、红卡白话）；`gate --all` 66/66、`moon test` 460/460、`eval_wechat --all` PASS。

## D-082 设置面板分「常用 / 高级（调试）」两层，新用户页不露开发者项（第 107 轮）
- 背景：走查 P1-7——9 个页签一视同仁，Grok 迁移/提示词/动作账本/快捷键与「常规」混排，新用户看不懂；「登录」实为创建本地配置、「已配置：llm」是机器名。
- 决策：常用 6 页（常规/账户/电脑与权限/模型与凭证/用量/更新）常驻；提示词/运行日志/快捷键收进「高级（调试）」折叠组；Grok 迁移收进 `<details>`；不删任何能力。账户按钮改「启用这份配置 / 停用当前配置」，凭证来源名映射成「大模型/钉钉/飞书…」。模板预填名称与已有 Bot 重名时自动加序号，不覆盖用户手改名。
- 边界：只改前端展示与文案，不改变 account/templates 后端语义；三语字典同步，`prove_copy_contract` 守。
- 验证：真机 reload（默认可见 6 页签、高级组高 0、凭证页最后一段底 632 / 保存条顶 646、账号页「已配置：大模型」、模板名「公号主理人 2」）；`gate --all` 66/66、`moon test` 460/460。

## D-083 消息时间跨天带月-日；超长用户消息折 6 行；成员上限写明剩余名额（第 108 轮）
- 背景：走查 P2-5 的 `00:00` 查实是本地时间正好 00:00（`2026-12-13T16:00:04Z` = Asia/Shanghai 12-14 00:00），不是取不到时间；但只写时刻像占位符。超长用户提示词（1486 字）整段铺满气泡。P0-6 群资料只说「最多 6 位」。
- 决策：`clockOf` 今天的消息写 `HH:MM`，非今天写 `MM-DD HH:MM`；用户消息 >480 字默认折 6 行渐隐 + 「展开全文（{n} 字）」按钮，点开变完整；群资料成员上限追加「当前 {used}/{n}，还能再加 {left} 位（比如「排版」）」/「已满 {n} 位」；暂不新增第 6 位流水线角色（改角色契约需拍板）。
- 边界：不改消息数据；不改群成员上限（6 不变）；模板 description 更新只对新模板创建生效。
- 验证：真机 reload（DM `12-14 00:00` / `00:00`；1486 字消息 144px↔1798px）；`gate --all` 66/66、`moon test` 460/460。

## D-084 折叠消息必须同时钉死 overflow；窄窗自动收侧栏不写设置；主按钮 hover 走单色混合（第 109 轮）
- 背景：第二轮布局样式走查 L-1 是 108 轮折叠 CSS 的回归——`ui_ref_shell.css` 的 `body.grok-ui.ref-surface:not(#ref-scope-x):not(#ref-scope-y) #log .msg.user > .body { overflow: visible !important }` 权重更高，把 `overflow:hidden` 压回 visible，隐藏内容撑出 1192px 幻影高度，滚到底最后一条消息跑到视口外（整片空白）。另 L-2 820px 下侧栏 268px 占 38%；L-3 提示条被「去配置」/浮动 ↓ 压字；S-6 主按钮 hover 走的蓝色 #1570d8 在单色壳里不搭；C-2 深色错误色 #c0554d 对比 4.01:1。
- 决策：折叠框 `overflow:hidden !important` + `max-height:9.6em !important` 用同权重选择器保底（改 `ui_ref_shell` 的可见性规则时先复跑 L-1）；≤1100px 首次进入自动 `setSidebarHidden(true,{persist:false})`，用户手动作优先，拉宽自动恢复；`#cfg-strip` 改 flex + 文字 ellipsis + 右 44px 留白，`#to-bottom` 归位输入卡右下 (right:40,bottom:8)；主按钮 hover 用 `color-mix(accent 84%, accent-ink 16%)` + 阴影，不用蓝色；暗色 `--p-dk-danger` 提亮到 `#d9766d`。
- 边界：不改用户设置里的侧栏偏好；不改 button 结构；字体/圆角/头像/图标/消息容器等系统统一不在本轮做（见 backlog）。
- 验证：真机 reload `#log sh 1874→709`、`.body {ch144, overflow:hidden}`、last bottom 683；Emulation 820×640 `sidebar=collapsed, #agents w0, #composer w704`、恢复 1440 自动展开；`gate --all` 66/66、`moon test` 460/460。

## D-085 全站排版只用 5 档字号 / 3 档行高 / 3 档字重；中文界面 PingFang SC 优先（第 110 轮）
- 背景：二轮走查 T-1/T-2——一屏 9 档字号（10/11/11.5/12/12.5/13/13.5/14/15，5 档小数）、27 种字号·字重·行高组合、字重 420/650、字体族 Plus Jakarta Sans 压过中文；另 `--leading:1.45` 与 `--chat-leading:1.72` 让 15px 算出 21.75/25.8px 泄漏到侧栏与正文。
- 决策：`:root` 只认 `--fs-11/12/13/15/20`、`--lh-16/20/24`、`--fw-400/500/600`；映射规则 <11→11、<12.5→12、<14.5→13、<17→15、≥17→20；字重 ≤450→400、≤550→500、≥600→600；行高 px ≤16→16、≤20→20、其余→24（`line-height:1` 留给单行图标/胶囊）；中文 `--font-ui` / `--font-chat` 均 PingFang SC 优先；正文 `--chat-leading:1.6`（15×1.6=24），`--leading: var(--lh-24)`。新组件只准引用 Token，不写裸 px。
- 边界：不删层级、不改任何文案/布局尺寸以外的结构；代码块等宽字体保留 `--font-mono`；单行控件 `line-height:1` 是刻意例外。
- 验证：真机 222 可见元素字号 15/12/13/11（+20 标题）、字重 400/500/600、行高 24/20/16 为主、字体全 PingFang SC；设置面板无 10.5px；L-1 折叠未回退；`gate --all` 66/66、`moon test` 460/460。


## D-086 圆角 3 档（8/12/999）+ 头像 2 档（36/24 圆角方块彩色）+ 图标 2 档（16/13）（第 111 轮）
- 背景：二轮走查 S-1/S-2/S-3——一屏 10 种圆角；头像 5 形态（侧栏 36 r10 方块 / 群 2×2 拼贴 / 指挥台 24 彩圆 / 成员 24 灰圆 / 系统小方块）；图标 16×15·17×17·15×15·14×14 混用；侧栏箭头是 9px「▾」字符。
- 决策：`border-radius` 只准三档——`var(--radius-md)` 8px 控件、`var(--radius-xl)` 12px 卡片、`var(--radius-pill)` 999px 胶囊（`50%` 仅用于圆点/圆形按钮，`0` 用于贴边）；头像只准两档——36（侧栏 `.sess-avatar`、群聊头 `#v16-room-avatar`）与 24（聊天/日志 `.v16-rs-avatar`、指挥台 `.cmd-member-av`），统一圆角方块 r12/r8、统一由 `--av` 上色；图标只准 16 / 13 两档；折叠箭头用 CSS 三角不用字形。内联 style 在文档序早于外链 css，覆盖 ref_shell 时必须多带一个 `:not(#id)` 提权。
- 边界：不改头像生成逻辑与 `avatarColorFor` 取色算法，只补指挥台取色与尺寸圆角；输入卡保持 pill（参考壳原设计）。
- 验证：真机圆角 8/12/999 三档；侧栏头像 36/r12；指挥台 24/r8 彩色；可见 SVG 仅 16×16 与 13×13；`gate --all` 66/66、`moon test` 460/460。
