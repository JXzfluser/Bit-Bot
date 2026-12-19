# Layout —— 壳层 / 头部 / 内容列 / 卡片网格

来源：BotArk `src/renderer/src/components/layout/AppShell.tsx`、`PaneHeader.tsx`、`sidebar/Sidebar.tsx`、`canvas/WorkspaceCanvas.tsx`、`chat/ChatArea.tsx`。

## 1. 三列壳（AppShell）

```
┌────────────┬──────────────────────────────────────────┬─────────────┐
│ sidebar    │ main（白面 --surface）                    │ aside 300px │
│ --bg0      │ ┌───────────────────────┬──────────────┐ │ 可收起 w=0  │
│ 280px      │ │ 主内容 / 对话 / 工作台  │ 右抽屉(可选)  │ │             │
│ 240–400    │ └───────────────────────┴──────────────┘ │             │
│ 收起 68px  │                                          │             │
└────────────┴──────────────────────────────────────────┴─────────────┘
```

| 区域 | 规则 |
|---|---|
| 侧栏 | 底 `--bg0`，右侧 `1px` hairline；宽 280（范围 240–400），收起 68；宽度过渡 `300ms ease-spring-shape`；右缘 6px 拖拽手柄（hover 才显出 2px 竖条，聚焦/拖拽变强调色） |
| 主区 | 底 `--surface`，`min-width:0` 防溢出；内部 `main` 列 `flex:1` |
| 右抽屉 | 宽 300px；只动宽度不动内容（内容固定 300 宽，避免动画中重排），`420ms ease-spring-shape`，`opacity 200ms`；关闭时 `inert` + `aria-hidden`，`width:0`，无边框 |
| 窗口 | 参考 1360×860，最小 1080×620；macOS `hiddenInset`，红绿灯在左上（约 18,28），侧栏顶让出 78px |

## 2. 头部

- 面板头（PaneHeader）：高 **52px**，水平内边距 16px，`gap:12px`；左侧图标 18px + 标题 15px/600；右侧放分段控件 / 图标按钮。
- 侧栏顶：高 **54px**，`padding: 0 12px`，按钮靠右（折叠 / 搜索 / 新建），macOS 加 `padding-left:78px`。
- 头部整条是窗口拖拽区（`-webkit-app-region: drag; user-select:none`）；里面的按钮、输入、标签加 `no-drag`。
- 头部底边用 1px `--line`（仅主区/工作台需要时），不要阴影。

## 3. 侧栏内部

```
[顶栏 54px：折叠 搜索 新建]
[工作台入口（圆角 12px 行，h36；选中 bg-active；右侧计数胶囊或快捷键）]
[置顶 / 群聊 / Bot 列表 —— 行高 36，头像 28–32，主行 13px，副行 11px muted，时间右对齐 11px]
[底栏：设置与账号（胶囊行 h36） + 2 个圆图标按钮]
```

- 列表行：圆角 10–12px，`padding: 6px 10px`；hover 用 `hover` tint，选中用 `active` tint；未读数 = 圆角胶囊 `accent-50` 底 `accent-600` 字 11px，或小圆点 `size-8px + ring-2 ring-surface` 贴在图标右上角。
- 分组标题：12px muted，`padding: 8px 10px 4px`，不加底色。
- 侧栏底部与列表之间用 `1px` 极淡线（`ink/6%`）分隔。

## 4. 主内容列（工作台 / 空态 / 首启）

- 滚动容器：`overflow-y:auto; padding: 20px`。
- 内容列：`max-width: 1080px; margin: 0 auto;`，纵向 `gap: 20px`。
- 头部问候：`h2` 20px/600 tracking-tight + 一行 13px muted 摘要（如「6 待你处理 · 2 正在运行」）。
- 快速输入卡（QuickBrief）：圆角 16px 卡，`padding:14px`；标题行 13px/500 + 右侧小选择器（胶囊 h28）；textarea 圆角 12px，`bg-sunken/30`，聚焦切白底 + accent 环；底部左「Enter 发送 · Shift+Enter 换行」11px faint，右主按钮 sm。
- 双列区：`grid-template-columns: minmax(0,1.4fr) minmax(0,1fr); gap:20px; align-items:start;`（≥1024px）；窄窗退化为单列。
- 分区标题行：图标 16 + 标题 13.5px/600 + 计数胶囊（`bg-sunken`，11px，`tabular-nums`）；行高 24px。

## 5. 卡片网格与空态

| 形态 | 规则 |
|---|---|
| 标准卡 | `border-radius:16px; border:1px solid var(--line); background:var(--surface); padding:14px; box-shadow:var(--shadow-soft)` |
| 列表空态 | 虚线边框卡（`1px dashed var(--line)`，`background: color-mix(surface 60%)`），`padding:40px 16px` 居中；上方 40px 圆形图标圈（状态色 12% 底），标题 13.5/500，说明 12px muted 最多 300px 宽 |
| 单行空态 | 标准卡 + 16px 图标 + 12.5px muted 文案，横向排列 |
| 统计磁贴 | 3 列等分 `gap:8px`；每格 `rounded-xl; background: sunken/60; padding:8px 10px`；标签 11px muted 带 6px 状态点；数字 16px/600 `tabular-nums` |
| 首启/引导卡 | 居中列 `max-width:640px`，上间距 48px；图标 40–48px；标题 24–26px/700–760；说明 14px / 1.7 muted，`max-width:540px`；步骤胶囊行；右下主按钮 |

## 6. 对话区

- 顶栏 52px：左头像 + 名称（15px/600）+ 状态副行（12px muted，带 6px 状态点）；右图标按钮组。
- 消息列：居中，正文最大宽 **760px**；用户消息右对齐，深色气泡（`--user-bubble`，`border-radius:12px`，白字，`padding:10px 14px`，最大宽 76%）；助手消息左对齐、无实体气泡底（直接铺在白面上），头像 32px 置左。
- 工具调用：胶囊行（圆角 12px，hairline 边，h≈30，图标 14 + 名称 12px + 状态 11px muted）。
- 代码块 / 表格：圆角 12px 卡片，`bg-bubble` 底，自带复制按钮；表头 12px muted，行高 36。
- 输入条：浮动在底部、胶囊圆角（≥24px 或 12px 大圆角），白底 + hairline + float 阴影；`max-width: 1000px`；左「＋」圆形图标按钮，右发送圆形按钮（accent 底白箭头，禁用 35%）；聚焦整条 accent 300 边框 + 12% 光环。输入条比正文列宽是刻意的。
- 状态提示（连接失败/未登录）：输入条上方圆角 12px 提示条，状态色 5% 底 + 20% 边；左侧图标 16，文案 13px，右侧 sm 按钮。

## 7. 弹窗 / 抽屉 / 浮层

- 模态：`width: min(92vw, 560px)`，`max-height: min(88vh, 760px)`；圆角 16px；`border: 0.5px solid line-strong`（用 `color-mix`）；遮罩 `rgba(0,0,0,.25)` + blur；居中；头 56px（标题 15px/600 + 右关 28px 图标按钮），体 `padding:0 20px 20px` 可滚，脚右对齐 `gap:8px`。
- 侧滑抽屉：宽 340–420px，贴右，`420ms ease-spring-shape` 进。
- 菜单：圆角 12px，`padding:6px`，`shadow-pop`，0.5px 强线；项高 ≥30px，圆角 6px，hover tint；危险项文字用 danger。
- 大模态（内容工作台等）：`width: min(1120px, 94vw)`，`height: min(820px, 90vh)`，圆角 18px→统一按 16px，头部 58px 可保留。

## 8. 窄窗与响应式

- < 1100px：双列区退化单列；主内容列 padding 收为 16px。
- < 900px：右抽屉改为覆盖式；侧栏允许收起至 68（图标轨 52–68px，仅图标 + 提示）。
- 窄窗下提示条（`.cs-restricted-note` 一类）纵向堆叠：图标/标题/说明一行，按钮换到下一行或右对齐；不允许横向溢出。
- 所有长标题 `text-overflow: ellipsis` 或 `line-clamp:2`，禁止撑破卡片。
## 9. 主功能切换与左右栏协调（第 221 轮）

主区同一时刻只露一张「脸」：**对话（默认） / 工作台驾驶舱 `body.ark-cockpit-inline` / 指挥台 `body.cmd-view` / 需求台 `body.v16-issues-view`**（旧内容工作台 `ark-studio-inline` 兼容）。唯一协调器：`hosts/desktop/features/main_view_coord.js`。

| 动作 | 规则 | 实现锚点 |
|---|---|---|
| 打开任一面孔 | 其它面孔立即 close（互斥，禁止两张脸叠 class） | `FACES` + `closeAllExcept(k)` + MutationObserver 盯 `body.class` 新增 |
| 打开非对话面孔 | 收掉盖在上面的弹层（模型中心/设置/连接应用…） | `dismissSheets()` |
| 打开非对话面孔 | 收掉只属于对话的右侧面板：右栏统一面板（群资料/会话详情/Bot设置/电脑/能力）+ `#ark-info` 300px 抽屉 | `closeChatOnlyPanels()`：`__appRailCtx.setPanel("none")`（唯一写点）+ `__bitbotArkInfoPanel.close()`，兜底点 `#ark-ip-close` / 摘 `ark-info-open` |
| 驾驶舱开着点侧栏列表（会话/群聊/Bot/新建/搜索/底栏） | 先收驾驶舱，让这次点击真正上屏；驾驶舱内部与 dock 段控不误关 | `SIDE_HIT` 捕获阶段监听 |
| 左侧 5 格图标 dock（工作台/对话/指挥台/需求台/连接应用） | 激活块跟当前脸走：工作台（`ark-cockpit-inline` / `ark-studio-inline`）→ 高亮 `#ark-ws-nav`、chat 让位；其余照 `#app-rail` 的 `aria-current` | `botark_shell_nav.js sync()` + `botark_shell_nav.css` `#ark-ws-nav.is-active` |
| 新功能加一张面孔 | 登记进 `FACES` 并提供幂等 `close()`；不要在子模块里自己另写一套关别家面板的逻辑 | `features/main_view_coord.js` |

验收（CDP 真机）：
- 对话里打开群资料 / 信息面板 → 点「工作台」：`room-open` / `ark-info-open` 消失，右栏宽 0，驾驶舱宽 = 窗口宽 − 侧栏宽，dock 高亮在工作台图标；
- 4 个 dock 入口逐个点：同一时刻只有 1 个 `.is-active`，从驾驶舱点「对话」能回到消息流；
- 从需求台 → 指挥台 → 工作台 连续切换不残留上一张脸的 class 或弹层。
