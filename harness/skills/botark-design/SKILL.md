---
name: botark-design
description: BotArk 的页面布局、样式语言（Sand：浅底白面、单强调色、hairline 边框、胶囊按钮、弹簧动效、三列壳）与可参考架构。凡是要改 BitBot 桌面端任何界面——内容工作台三屏（今天/稿子/草稿箱）、对话区、侧栏、弹窗、设置、首启/空态/受限态/错误态——或新增页面、卡片、按钮、状态条、表单，或做 UX/UI 走查、视觉回归、样式评审时，必须先读本 Skill 并按其流程执行。
---

# BotArk 布局与样式（Sand 语言）

来源：`github.com/qybaihe/botark`（MIT）的 `src/renderer/src/styles/globals.css` 与 `src/renderer/src/components/**`；本 Skill 是给 BitBot 桌面端（vanilla JS + CSS 变量 + 现有 `hosts/desktop/` 体系）的落地版，不是 React/Tailwind 移植指南。

**硬性要求**：后续任何一轮只要碰到界面（布局 / 颜色 / 字号 / 间距 / 圆角 / 阴影 / 动效 / 文案位置 / 新组件），必须按本 Skill 的流程走；不允许凭感觉新造一套样式。

## 快速路径（按这个顺序做，别跳）

1. **读**：本文件 + 按「改什么 → 读哪份」查 `references/`（拿不准再读全量）：颜色 / 字号 / 圆角 / 阴影 / 变量 → `tokens.md`；壳层 / 头部 / 内容列 / 窄窗 → `layout.md`；按钮 / 卡片 / 弹窗 / 徽章 / 分段 / 提示条 → `components.md`；搜索胶囊 / 表单 / 对话输入条 → `inputs.md`；图标 / 注册表 → `icons.md`；弹簧 / 时长 / 按压 / 减弱动效 → `motion.md`；新增 IPC / 模块边界 → `architecture.md`；交付走查 / 已知错例 → `checklist.md`。
2. **改**：`hosts/desktop/features/<feature>.js|.css` 独立模块；图标一律 `window.__arkIcon(name, size)`；文字三语进 `i18n_dict.js`；同步升 `index.html` 的 `?v=`。
3. **验**：`node harness/skills/botark-design/scripts/verify_ui.js`（一条命令跑完 audit_style + copy_contract + architecture_health + desktop_start；加 `--full` 连 `prove_content_workbench` / `moon test` / `gate --all` 一起跑）。

## 何时触发

- 改 `hosts/desktop/**` 的 CSS、HTML 结构、`features/*.js` 渲染出的 DOM。
- 新增任何屏幕、卡片、对话框、状态条、空态、按钮、表单、列表行。
- UX/UI 走查、视觉回归、静态 UI 合同、样式审计。

## 八条铁律（违反即打回）

1. **三层底色**：外壳/侧栏 = `--bg0`（canvas `#f5f5f5`），主面/卡片 = `--surface`（`#ffffff`）。不给主区刷彩色底、渐变或大阴影；层级靠 hairline 和留白，不靠色块。
2. **只用 token**：颜色、阴影、圆角、弹簧曲线全部走 CSS 变量或 `color-mix(in srgb, var(--…) n%, transparent)`；新代码不写裸 `#hex` / `rgba()`。一个界面只有一种强调色（`--accent`）。
3. **一屏一个主 CTA**：胶囊形（`border-radius: 999px`）；其余动作用 secondary（hover tint）或 ghost（纯文字），危险动作单独 danger 变体。
4. **卡片轻**：`rounded-2xl`（16px）+ 1px hairline（`--line`）+ `--surface` + 极浅阴影；空态用 dashed 边框；禁止 22px+ 大圆角卡片、禁止重阴影卡片。
5. **字号阶梯**：UI 基准 13px / 行高 22px，说明 12px，微标 11px，面板标题 15px/600，大问候 20px/600。数字一律 `font-variant-numeric: tabular-nums`。
6. **骨架固定**：左侧栏（canvas 底 + 右侧 hairline，默认 280，可收起到 68）｜主区（白面）｜右侧 300px 抽屉弹性滑入。主内容列居中 `max-width: 1080px`，列间距 20px。
7. **动效克制**：形变（宽/高/位移/缩放）走 spring 曲线（`--ease-spring-shape` / `--ease-spring-tap`），颜色只走 `.12s`；按压 `scale(.96)`（图标按钮 `.9`）；`prefers-reduced-motion` 必须关掉。
8. **文案与诚实态**：所有可见文字走 i18n 词典（zh-CN / zh-TW / en 三语不漏）；英文界面无中文；错误/受限态说人话（下一步做什么），不回显 errcode、路径、token。
9. **图标优先**：头部/卡片/抽屉的动作用 32px 圆形图标按钮（`title` + `aria-label` 放三语文案），不要一排文字胶囊；卡头/列表项配语义图标圈；图标只从共享注册表 `window.__arkIcon(name, size)` 取（`features/botark_icons.js`，清单见 `references/icons.md`）。文字按钮只留：主 CTA、表单提交/取消、空态主按钮、危险二次确认。
10. **主功能一次只露一张脸**：对话 / 工作台驾驶舱 / 指挥台 / 需求台 互斥（`features/main_view_coord.js`）。换到非对话脸时：收起只属于对话的右侧面板（右栏统一写点 `__appRailCtx.setPanel("none")` + `#ark-info`）、收掉盖在上面的弹层、左侧 dock 激活态落到当前脸（工作台时高亮 `#ark-ws-nav`、chat 让位）。新面孔必须登记进 `FACES`，不许另写第二套关闭逻辑（见 `references/layout.md` §9）。

## 每轮 UI 改动流程

1. **读材料**：本文件 + 按快速路径的「改什么 → 读哪份」表读对应 reference，只读相关的那几份。
2. **先盘点再动手**：在 `hosts/desktop/` 找现有 token、同类组件与既有约定，能复用就不新造；新增 CSS 放 `hosts/desktop/features/<feature>.css`；缺 `--ark-*` 补充 token 时从 `assets/sand-tokens.css` 取（明暗两套已配好）；不改旧大文件风格。
3. **先写全状态**：正常态之外还要有 loading / 空态 / 受限态 / 错误态；空态 = 虚线卡 + 一句人话 + 一个主 CTA。
4. **排结构**：照 `references/layout.md` 的壳层、头部、内容列、卡片网格；不要自创边距。
5. **写样式**：值从 `references/tokens.md` 抄；只用 `var(--…)`；新增 token 必须同时给 light/dark 两个值。
6. **写文案**：键名与三语进 `hosts/desktop/i18n_dict.js`；英文无中文；不让终端用户看到技术词。
7. **自检**：逐条过 `references/checklist.md`；一条命令跑完公共校验：`node harness/skills/botark-design/scripts/verify_ui.js`（`--full` 追加 `prove_content_workbench` / `moon test` / `gate --all`；只扫某几个 CSS 就把路径跟在后面）。
8. **门禁**：`verify_ui.js --full` 全绿（脚本内置 `KNOWN_ENV_REDS` / AH-05 基线容忍，命中时标 ⚠ 并列名，仍需如实写进日志，不美化）；`prove_composer_multiline`（需运行窗口）等其它既有红也一样写明。
9. **记录**：在 `harness/reports/auto-iterate-log.md` 写清：改了哪屏、UX 决策、用了哪些 token、截图/CDP 证据、遗留。

## Token 速查（完整表见 references/tokens.md）

| 角色 | Light | Dark | BitBot 变量 |
|---|---|---|---|
| canvas / 外壳 | `#f5f5f5` | `#0e0e0e` | `--bg0` |
| 主面 / 卡片 | `#ffffff` | `#161616` / `#1f1f1f` | `--surface` |
| 墨色主文 | `#1c1c1c` | `#f5f5f5` | `--ink` |
| 次级 / 弱 / 极弱 | 68% / 52% / 34% | 68% / 50% / 32% | `--text` / `--muted`（`color-mix` 派生） |
| 分割线 / 强线 | `rgb(28 28 28/.08)` / `.14` | `rgb(245 245 245/.08)` / `.14` | `--line` |
| hover / active / sunken | `.06` / `.09` / `.04` | `.06` / `.10` / `.05` | `--fill` / `--accent-soft` |
| 强调色 | `#1e86fc`（600 `#1680f3`） | 同色 + 12% 底 | `--accent`（见 tokens.md 偏差说明） |
| 状态：在线/忙/提醒/离线/错误 | `#14c16f` / `#1e86fc` / `#f59312` / `#959595` / `#e72e3b` | 文字用 ink 变体 | `--ok`（新增）/`--accent`/`--warn`/`--muted`/`--danger` |

阴影：`shadow-soft = 0 1px 2px rgb(0 0 0/.04)`；`shadow-float = 0 2px 8px -1px rgba(0,0,0,.06), 0 1px 2px rgba(0,0,0,.04)`；弹窗 `0 24px 80px rgba(0,0,0,.24)` + `0.5px` hairline。

## 布局速查（完整见 references/layout.md）

- 壳：`sidebar 280px (240–400, 收起 68) | main flex-1 | aside 300px (可收起为 0)`；侧栏底 `--bg0` + `border-right`，主面 `--surface`。
- 头部：面板头 52px，侧栏顶 54px（macOS 让开红绿灯 `padding-left: 78px`）；头部即窗口拖拽区，交互元素 `no-drag`。
- 内容列：居中 `max-width:1080px`，`padding: 20px`，块间距 `20px`；主副两列 `minmax(0,1.4fr) minmax(0,1fr)`，`align-items:start`。
- 主功能切换（对话 / 工作台 / 指挥台 / 需求台）：左侧 dock 段控高亮当前脸；切到非对话脸时右栏与 `#ark-info` 自动收起，主区拿满宽度；弹层一并收掉（`references/layout.md` §9）。
- 卡片内边距 `14px`（`3.5`），卡间距 `10px`（`2.5`），小卡 `12px`，按钮组 `8px`。
- 读数：三格等分统计磁贴（`bg-sunken/60`，圆角 12px，数字 16px/600）。

## 组件配方速查（完整见 references/components.md）

| 组件 | 规格 |
|---|---|
| 主按钮 | 胶囊，h36/px16，accent 底白字，hover 深一档，禁用 35% 透明 |
| 次按钮 | 胶囊，h36/px16，hover tint 底 + 墨字 |
| 图标按钮 | 圆形 32px（round 版 36px + hairline 边框），按压 `scale(.9)` |
| 状态徽章 | 胶囊 h20，状态色 10–12% 底 + 深色文字，左侧 6px 圆点 |
| 分段控件 | 胶囊槽 `bg-hover` p2，选中块白色 + float 阴影，滑块 300ms glide 弹簧 |
| 输入框 | h36，圆角 8–10px，hairline strong 边框，聚焦 accent 边框 + 3px 12% 光环 |
| 搜索胶囊 | 侧栏顶 h32 pill，`--ark-hover` 槽；空时右侧 ⌘K 键帽、有内容显 ⨯ 清空钮；聚焦 surface 底 + accent 1px 边 + 4px 12% 环 |
| 对话输入条 | 浮动胶囊 `--ark-surface` + hairline + float 影，`max-width:1000px`；聚焦 accent 边 + 3px 12% 环；单行 `[＋添加][输入][联网][模型][麦克风][发送/停止]`，附件收进左「＋」菜单（含连接应用、本地执行）；发送=唯一主 CTA，生成中换圆形停止图标 |
| 弹窗 | 居中，圆角 16px，0.5px 强线，`shadow-dialog`，进 420ms shape 弹簧 / 出 160ms |
| 卡片 | `rounded-2xl` + 1px `--line` + surface + shadow-soft |
| 空态卡 | dashed 边框，居中图标圈 40px + 标题 13.5/500 + 说明 12px 弱文 |
| 提示条 | 圆角 12px，状态色 10% 底，非打断，不遮主链路 |

## 可参考架构（详见 references/architecture.md）

- 三层边界：main（Node/系统能力）/ preload（唯一桥）/ renderer（纯 UI）；`contextIsolation: true, sandbox: true, nodeIntegration: false`。
- 通道常量与 payload 类型放 `shared/`，main 与 preload 共用，防漂移；不新增同步 IPC（BitBot ADR 0016）。
- UI 只认「平台适配器契约」，换后端不动 UI；派生数据用 `collect*` + memo 化 selector，渲染层不藏业务判断。
- 弹层懒挂载（首次打开才 mount）、按面板包 ErrorBoundary、开发态挂 `window.__<app>` 测试钩子、支持 `--user-data-dir` 可移植数据目录。
- **不要照搬**：React / Tailwind / Radix 依赖、380 行 preload 大对象、巨型 shared/ipc.ts、ContextBridge 全量替换。BitBot 继续 vanilla JS + CSS 变量；新逻辑拆独立 feature 模块，先拆后加。

## 反模式（立刻打回）

- 裸 hex / rgba 颜色、渐变底、霓虹发光、彩色大阴影、厚重卡片阴影。
- 自定义一套新字号/圆角/间距；圆角混用 6/9/11/13 无规律；一屏 2 个以上实心主按钮。
- 把「今天 / 稿子 / 草稿箱」做成不同视觉语言；或让空态受限卡替换掉已有稿件的主链路。
- 在 JS 里拼接用户可见中文而不进 i18n；错误提示直接贴 `errcode`、文件路径、堆栈。
- 为做视觉把 `app_main.js` / `index.html` / `ui_v16.js` 继续写大；新增同步 IPC。

## 参考文件

- `references/tokens.md` —— 颜色/字体/圆角/阴影/层级全表 + BotArk→BitBot 映射与偏差说明。
- `references/layout.md` —— 三列壳层、头部、内容列、卡片网格、响应式与窄窗。
- `references/components.md` —— 各控件与状态的真实数值与 CSS 片段。
- `references/inputs.md` —— 搜索胶囊 / 表单字段 / 对话输入条：体量、状态矩阵、键盘与可达性、落地映射与自查。
- `references/motion.md` —— 弹簧曲线、时长、关键帧、按压与减弱动效。
- `references/architecture.md` —— 可借鉴的架构模式与 BitBot 落地红线。
- `references/checklist.md` —— 交付前走查表 + 审计脚本用法 + 已知错例。
- `references/icons.md` —— 图标优先铁律、共享注册表 `window.__arkIcon` 用法与图标清单。
- `assets/sand-tokens.css` —— 可直接引入的 `--ark-*` 补充 token（明暗两套）。
- `scripts/verify_ui.js` —— 一站式校验（audit_style + copy_contract + architecture_health + desktop_start；`--full` 追加全量）。
- `scripts/audit_style.js` —— 扫描 CSS 里的裸色值/非 token 写法。