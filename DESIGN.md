---
version: alpha
name: BitBot-Desktop-OpenMaus
description: Bit Bot 桌面端（hosts/desktop）的设计契约。壳层为 Telegram 式的浮起卡面界面，参考 milind-soni/OpenMausBot 的 Sidebar + ChatView 骨架；数值基准 = 冷启动新进程的真机读数（1440×858，force-light，2026-12-02），不再以 Grok Bot.app 的 728/760/280/18px 口径为验收标准。

colors:
  primary: "#1c1c1c"
  on-primary: "#fcfcfc"
  ink: "#1c1c1c"
  muted: "rgba(28, 28, 28, 0.68)"
  secondary: "rgba(28, 28, 28, 0.52)"
  hairline: "rgba(28, 28, 28, 0.08)"
  edge: "rgba(28, 28, 28, 0.10)"
  canvas: "#fcfcfc"
  raised: "#ffffff"
  selected: "#f0f0f0"
  inset: "#f2f2f2"
  bubble-user: "#ededee"
  bubble-assistant: "#f7f7f5"
  danger: "#b3403a"
  warning: "#a06a00"
  online: "#2f9e62"
  unread: "#0b6dd3"

typography:
  display-lg:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: 0px
  heading-md:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: 0px
  heading-sm:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 14px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: 0px
  body-md:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.625
    letterSpacing: 0px
  body-sm:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0px
  label-md:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.45
    letterSpacing: 0px
  row-title:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.35
    letterSpacing: 0px
  row-preview:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 12.5px
    fontWeight: 400
    lineHeight: 1.36
    letterSpacing: 0px
  caption:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: 0px
  micro:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 11px
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: 0px
  tag:
    fontFamily: '-apple-system, "system-ui", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 10px
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: 0.01em
  code-md:
    fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace'
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0px

rounded:
  none: 0px
  xs: 4px
  sm: 6px
  md: 8px
  lg: 10px
  xl: 12px
  bubble: 16px
  composer: 22px
  full: 999px

spacing:
  xxs: 4px
  xs: 6px
  sm: 8px
  md: 10px
  lg: 12px
  xl: 16px
  inset: 30px
  tail: 85px
  topbar: 56px
  rail: 56px
  hairline: 0.5px

components:
  topbar:
    height: 56px
    width: 100%
    backgroundColor: "{colors.canvas}"
  sidebar:
    width: 320px
    backgroundColor: "{colors.canvas}"
  chat-frame:
    width: 960px
    backgroundColor: "{colors.canvas}"
    padding: "0px 85px 0px 30px"
  chat-column:
    width: 845px
    backgroundColor: "{colors.canvas}"
  nav-footer:
    width: 320px
    height: 124px
    backgroundColor: "{colors.canvas}"
  search-pill:
    height: 34px
    backgroundColor: "{colors.inset}"
    textColor: "{colors.ink}"
    typography: "{typography.caption}"
    padding: "0px 12px"
  contact-row:
    height: 58px
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.row-title}"
    rounded: "{rounded.xl}"
    padding: "8px"
  contact-avatar:
    size: 36px
    backgroundColor: "{colors.inset}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
  chat-identity:
    height: 32px
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.heading-sm}"
    rounded: "{rounded.none}"
  chat-identity-avatar:
    size: 24px
    backgroundColor: "{colors.online}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.full}"
  composer-card:
    width: 845px
    height: 48px
    rounded: "{rounded.composer}"
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body-sm}"
    padding: "0px"
  btn-send:
    size: 34px
    rounded: "{rounded.full}"
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
  btn-attach:
    size: 28px
    rounded: "{rounded.full}"
    backgroundColor: "{colors.raised}"
    textColor: "{colors.muted}"
  btn-voice:
    size: 26px
    rounded: "{rounded.full}"
    backgroundColor: "{colors.raised}"
    textColor: "{colors.muted}"
  bubble-user:
    maxWidth: 560px
    rounded: "{rounded.bubble}"
    backgroundColor: "{colors.bubble-user}"
    textColor: "{colors.ink}"
    typography: "{typography.body-md}"
    padding: "10px 16px"
  bubble-assistant:
    maxWidth: 560px
    rounded: "{rounded.bubble}"
    backgroundColor: "{colors.bubble-assistant}"
    textColor: "{colors.ink}"
    typography: "{typography.body-md}"
    padding: "10px 16px"
  row-selected:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.ink}"
    typography: "{typography.row-title}"
    rounded: "{rounded.xl}"
---

# Bit Bot 桌面端设计契约

## Overview

Bit Bot 桌面端是一个「对话即产品」的多 Bot 编排客户端：一个侧栏当通讯录，一个正文列当对话，
指挥台复用同一套骨架。**界面语言是克制的**：浅底 + 浮起白卡、`{spacing.hairline}` 发丝线分层、墨色排版、
只有语义色才允许上色。

2026-12-02 用户裁决：**基准真源 = OpenMausBot 现行落地**（`milind-soni/OpenMausBot` 的
`Sidebar + ChatView` 骨架）。此前对标 Grok Bot.app 的几何口径（composer 728、pane 760、
sidebar 280、气泡 18px + 深色反色、助手气泡墨 6% 平面块）**作废为历史留档**，
见 `docs/design/desktop-target/` 与本报告 §8.186。
本文件是唯一数值出口：任何门禁、CSS、文档要引用这些数值，必须从这里读，不许手抄常量。

数值的取证方式（§8.187 重锚）：**冷启动新进程**。探针 `scripts/v16_live_geometry_capture.mjs`
自己起一个隔离 `user-data-dir` 的 Electron，点开一条真 DM，再读
`getBoundingClientRect()` / `getComputedStyle()`，落盘
`docs/design/desktop-target/reference/v16-live-geometry.json`（同进程同状态另落一张
`v16-live-geometry.png` 作为可见证据）；`scripts/prove_design_contract.mjs` 的 DC-07 判
「契约值 == 这份读数」。第一版探针是 CDP 附着在用户现役窗口上量的，把指挥台覆盖层与带草稿的
输入框当成了标准（写下 61 / 38 / 40 / 12·520 等一组污染值），该口径已作废，见 Known Gaps。
置信标注：confirmed = 本轮冷启动读到；likely = 源码一致但未逐屏实测；conflict = 与其他权威源打架。

## Colors

- 页面底是 `{colors.canvas}`（`#fcfcfc`，真机 `body` 读数），**浮起面才是** `{colors.raised}`
  （`#ffffff`：`{components.composer-card}`、`{components.btn-attach}`、`{components.btn-voice}`）。
  分层靠 `{spacing.hairline}` `{colors.edge}` 描边 + 极轻阴影 + 两档近白底，不靠灰底大卡片、不靠渐变。（confirmed）
- 墨色 `#1c1c1c` 同时是 `{colors.ink}` 与 `{colors.primary}`：本产品没有品牌色，主行动 = 墨色。
  `{colors.on-primary}` 是 `#fcfcfc`，不是纯白，留一点纸感。（confirmed）
- 次级文字有两档：`{colors.muted}`（0.68，正文辅助、控件标签）与 `{colors.secondary}`
  （0.52，联系行最后一句预览）。两档都是真机读数，不是拍脑袋；曾经散落的
  `rgba(28,28,28,.055/.09/.11/.5/.6)` 近亲档位属于设计债，收口方向是并入
  `hairline` / `edge` / `muted` / `secondary`。（confirmed + debt）
- 语义色只有四条腿：`{colors.danger}` 危险、`{colors.warning}` 需要注意、`{colors.online}` 在跑/在线、
  `{colors.unread}` 未读点。绿色不得用于装饰（`{components.chat-identity-avatar}` 是品牌头像底，属既有例外），
  红色不得用于普通强调。（likely）
- 头像识别色由运行时注入：`--av` / `--rs-avatar` 走 `style.setProperty()`
  （`hosts/desktop/ui_v16.js:1529`、`hosts/desktop/index.html:3982`）。这是**唯一允许的动态色**，
  且只能落在头像上。（confirmed）

## Typography

- 中文用系统栈 `-apple-system → system-ui → PingFang SC → Hiragino Sans GB → Microsoft YaHei`
  （真机 `body` 的 computed 值就是这一串，契约按它写，不再写理想化的 `SF Pro Text`）；
  数字统一 `font-variant-numeric: tabular-nums`。（confirmed）
- **字阶锁十二档**：10 / 11 / 12 / 12.5* / 13 / 14 / 15 / 16 / 18，对应
  `{typography.tag}` / `{typography.micro}` / `{typography.caption}` / `{typography.row-preview}` /
  `{typography.label-md}` / `{typography.body-sm}` / `{typography.row-title}` /
  `{typography.heading-sm}` / `{typography.body-md}` / `{typography.heading-md}` /
  `{typography.display-lg}`（14px 按字重分 `{typography.row-title}` 500 与 `{typography.heading-sm}` 600）。
  其中 **12.5 是落地现值、属半档债**（标 *）：字号族重构时收敛到 12px，届时 DC-03 的
  `maxOffLadderType` 棘轮必须同步下降。其余半档（9.5 / 10.5 / 11.5 / 13.5 / 14.5 / 15.5 / 16.5）
  与越界档（17 / 19 / 21）禁止新增。（confirmed，当前有违反）
- 角色分工：10 给域栏标签与头像字母；11 给辅助说明与时间戳；12 给控件与表单标签；12.5 给联系行预览；
  13 给列表主行与代码；14 给联系行名字、聊天头身份与输入卡；15 给正文气泡；16 给弹窗标题；
  18 只给空态大标题。（confirmed / likely）
- 正文行高 1.625（真机 15px / 24.375px），联系行 1.35，气泡内边距 10×16。（confirmed）

## Layout

1440×900 是设计基准，1440×858 是本轮冷启动实测窗口。几何是一条中轴贯通：

| 区块 | 值 | 置信 |
|---|---|---|
| 顶栏高 | 56 | confirmed |
| 侧栏宽 | 320 | confirmed |
| 侧栏底部导航 | 320 × 124（自动化 / 连接应用 / 我） | confirmed |
| 侧栏搜索条高 | 34 | confirmed |
| 联系人行 | 58 高 · 36 头像 · 圆角 12 | confirmed |
| 正文 frame | 960 居中 | confirmed |
| frame 左内缩 / 右内缩 | 30 / 85 | confirmed |
| 内容列（消息行容器） | 845 | confirmed |
| 输入区 frame | 960（与正文同轴） | confirmed |
| 输入卡 | 845 × 48，圆角 22，`{spacing.hairline}` `{colors.edge}` | confirmed |
| 聊天头身份 | 32 高 · 24 头像 · 14/600 | confirmed |
| DM 回合容器间距 | 0（见下） | confirmed |

`{spacing.inset}` 30 是「内容从中轴线左移 30」的唯一来源；任何列宽都不得自己再加 26/30 这类内缩。
`{spacing.hairline}` 是发丝**线宽**（不是间距刻度），与 `{colors.edge}` / `{colors.hairline}` 成对使用；
描边一律写成 `{spacing.hairline} {colors.edge}`，不许在 CSS 里各写各的 `0.5px` / `1px`。
窄窗（≤1280）frame 收成 `100% - 32`，内容列随 frame 走，不引入第三条中轴。（likely）

**回合节奏是现状而非设计**：`#log` 是 `display:flex` 且 `gap: 0px`，相邻 `.msg` 的行框首尾相接
（真机 gap = 0，`.msg` 无 margin/padding）；屏幕上的留白来自行内 `.msg-actions`（26~30px）与
用户消息的 `.v16-msg-time`（15px）。也就是说「22px 统一节奏」只存在于旧文档叙述里。
要真正的容器级节奏，得在节奏族重构时把 gap 显式落到 `#log`，并同步本表。（confirmed 现状 / needs-design-decision 目标）

## Shapes

圆角刻度里真在用的：`{rounded.xl}` 12 给联系人行与选中块，`{rounded.bubble}` 16 给
`{components.bubble-user}` 与 `{components.bubble-assistant}`，`{rounded.composer}` 22 给输入卡，
`{rounded.full}` 999 给头像与圆形动作键，`{rounded.none}` 给聊天头身份（它不是 pill）。
**助手消息在 DM 里是有卡面的**（`{colors.bubble-assistant}` + 16 圆角），群聊线程里才铺平成
`room-speaker + 正文`；两种界面都由同一个 `.body` 选择器族决定，改样式时必须分别复测。（confirmed）

## Elevation & Depth

- 浮起 = `{colors.raised}` 白底 + `{spacing.hairline}` `{colors.edge}` 描边 + 极轻阴影，坐在 `{colors.canvas}` 上。
  输入卡实测 `border-top-width = {spacing.hairline} / rgba(28,28,28,0.1)`。（confirmed）
- 选中态是整块 `{colors.selected}`（`#f0f0f0`），**不是 3px 黑条**，也不是底色加深的小胶囊。（confirmed）
- 弹层分两族：模态（设置 / 新建 / 命令面板）压 scrim、四档宽度；锚定浮层（更多 / 账户 / 附件 / 模型）
  贴触发控件、不压 scrim、点外部关闭。（likely）

## Components

冷启动真机读数（1440×858，点开 Bit Bot DM）：`{components.composer-card}` 845×48 / 圆角 22、
`{components.btn-send}` 34、`{components.btn-attach}` 28、`{components.btn-voice}` 26、
`{components.bubble-user}` 与 `{components.bubble-assistant}` 都是 max 560 / 圆角 16 / 内缩 10×16，
底色分别 `{colors.bubble-user}` 与 `{colors.bubble-assistant}`；
`{components.chat-identity}` 32 高（24 头像 + 14/600 名字）、`{components.search-pill}` 34、
`{components.contact-row}` 58 高（36 头像、名字 `{typography.row-title}`、预览 `{typography.row-preview}`
+ `{colors.secondary}`）。DM 的 `.msg-grok-head` 计算值是 `display:none`（高 0）——
每条回复不再挂身份行，这是有意的。（confirmed）

状态要求（实现必须覆盖，缺一即视为回归）：

- `{components.btn-send}`：空输入也是实心 `{colors.primary}`，只靠 `cursor` 与 `aria-disabled` 表达不可用，
  不许只用 opacity 糊过去。
- `{components.row-selected}`：选中行同时给 `aria-current`，键盘方向键可达。
- 悬停：`{components.composer-card}` 内的三颗按钮 hover 才出现底色；正文时间戳默认隐藏、hover 出现，
  真实时间必须仍在 DOM 里，不得伪造。
- 群聊每条保留 `发言人 + 时间`（`{typography.micro}`），DM 不重复挂身份行。（confirmed）

## Do's and Don'ts

- **Do** 用 `{colors.*}` / `{typography.*}` / `{rounded.*}` 的语义名写样式；**Don't** 在
  `ui_v16.css` 里新增字面色值、半档字号或新的 `!important`。
- **Do** 把新数值先加进本文件再落地；**Don't** 让门禁脚本里出现第二套常量——期望一律从这里读
  （`scripts/design_contract.mjs` 是唯一解析口）。
- **Do** 一条几何只有一个写者；**Don't** 用同名 token 在不同媒体查询里反复改写
  （历史教训：`--sidebar-w` 同时有 280 / 260 / 240 / 200 四个写者）。
- **Don't** 引用未定义的 token 且不留兜底。本轮实测 `index.html` 级联里有 57 处
  「无定义无兜底」的 `var()`，静默退化成继承值（`--ink-2`×16、`--surface-2`×14、`--faint`×11 等），
  列在下面的债务台账里。
- **Don't** 用截图反推几何，也 **Don't** 把用户正在操作的窗口当取证对象：覆盖层没退、草稿没清，
  量到的就是脏值（§8.187 踩过一次）。取证只走冷启动探针。

## Responsive Behavior

- ≤1280：`{components.chat-frame}` 改 `min(960px, 100% - 32)`，`{components.sidebar}` 保持 320；
  群资料右栏自动收起。
- 窄窗先截断标题（`text-overflow: ellipsis`），不挤压顶栏右侧动作；按钮一律 `flex: none`。
- 顶栏整条 `-webkit-app-region: drag`，按钮 / 搜索 / `＋` 标 `no-drag`。（likely）

## Known Gaps

- **作废口径（逐字留档）**：本文件 2026-12-02 第一版写的「输入卡 845×61、发送键 38、身份 pill 40/999、
  用户气泡 12 圆角 / 520 上限 / `#f2f3f5` / 9×13 内缩、助手消息无泡（`{rounded.none}` + 透明底）、
  消息行间距 18」——那组数取自附着在用户现役窗口的 CDP 读数，当时指挥台覆盖层未退、输入框带草稿，
  **不是产品冷启动的对话面**。冷启动真值是 48 / 34 / 32·24 头像·14-600 / 16·560·`#ededee`·10×16 /
  助手有卡面 `#f7f7f5` / 容器 gap 0。旧数值一律以本节记录为准作废，不得再引用。
- `needs-design-decision` 暗色：`ui_v16.css` 108 个 distinct 字面色意味着暗色模式在 v16 覆盖层必然失效。
  要么把 v16 全面接入 `ui_chrome.css` 的 `--p-lt-* / --p-dk-*` 原语层，要么正式宣布 v16 只支持浅色并让
  `force-light` 成为契约。
- `needs-design-decision` 文档与实现的冲突：`docs/design/v16-chat-surface/README.md` 写「composer 80–112、
  圆角 16、正文 640」，`docs/ux/grok-parity-goal-2026-11.md` 写「15.5px 正文 / 22px 节奏 / composer 896」，
  冷启动真机是「卡 845×48 圆角 22、正文 15/1.625、列 845、容器 gap 0」。本文件按真机取值，
  两份文档需同步改写（#14 W7）。
- `needs-design-decision` 死规则：`ui_v16.css:2152` 仍按 720 锁 `#composer`（被后写的 960 骨架覆盖），
  注释还写着「输入卡还是 720、正文 640」；`--chat-card-pct` 只存在于注释里且无人引用；
  `--composer-max: 720px` 对当前 DOM 不再生效。
- `needs-design-decision` 联系行预览 12.5px 是半档债，`{colors.secondary}` 0.52 与 `{colors.muted}` 0.68
  并存也是近亲档位债；字号/颜色族重构时收敛，DC-03 棘轮随之下降。
- 债务台账（由 `scripts/prove_design_contract.mjs` 的 DC-03 棘轮，只许降不许升；同一组数字必须写进
  `design.qa.yaml` 的 `debt:`，两份不同源 DC-05 就红）：字面色值 108、半档/越界字号 92、
  `!important` 765、无兜底悬空 `var()` 57、同名 token 多写者 3、inline style 144。
- 未实测的组件：设置六页、命令面板、群资料右栏 —— 本轮冷启动探针没读到，落地前需补一次真机读数。
