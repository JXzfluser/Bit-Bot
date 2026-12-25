# BotArk 全面复刻规划（BitBot × qybaihe/botark v0.22.0）

> 依据：`harness/skills/botark-design/`（强制 Skill）、BotArk 源码 `src/renderer/src/**`、`ios/BotArk/**`、`android/.../ui/theme/ArkTheme.kt`。
> 原则：**复刻布局、样式语言与功能面，不照搬 React/Tailwind/Radix 与 380 行 preload**；桌面新增 UI 一律放 `hosts/desktop/features/*.{css,js}`（不碰 `app_main.js` / `index.html` 内联脚本基线），移动端保留全部 id/类名/JS 钩子。

## 一、表面映射（BotArk → BitBot）

| BotArk 表面 | BitBot 落点 | 现状 | 阶段 |
| --- | --- | --- | --- |
| 三列壳：侧栏 280 · 主面 · 右抽屉 300，主面白底无圆角 | `#agents` / `#main` / `#room-rail` 等 | 已有三列，主面 `#fcfcfc` 带 12px 圆角、侧栏 268 | P1 本轮 |
| Sand token 明暗两套 | `--ref-*` + `--ark-*` | `--ref-*` 基本对齐，卡片/主面底色与 BotArk 有差 | P1 本轮 |
| 侧栏：搜索 pill / 新建 / 分组标题 / 行 rounded-12 hover/active | `#agents .sess-row` `.agent-item` | 已有 | P1 本轮微调 |
| 对话：用户实心墨色气泡 · 助手浅灰卡 · 代码卡 | `#log .msg.user` `.msg.assistant` | 169 轮已做单聊；群聊 `.room-user` 仍浅灰 | P1 本轮 |
| 输入条：圆角卡 + hairline + soft shadow，发送按钮胶囊 | `#composer` | 已对齐 | 已具备 |
| 工作台画布：QuickBrief / NeedsYou / WorkingNow / AccountsHealth / Artifacts | 桌面「工作台」内容工作室 | 已有今天/待批/内容线；缺 NeedsYou 聚合视图 | P2 |
| 命令面板（⌘K，分组 + 键盘导航） | 桌面全局 | 未发现 | P2 |
| 引导 OnboardingGuide（3 步：模型 → 渠道 → 第一条内容） | `#welcome` / 首启引导 | 已有首启引导（183 轮收口） | P2 对齐视觉 |
| 设置面板（分组分段 + 明暗/主题/同步） | `#settings-panel` | 已有 | P2 对齐视觉 |
| 消息气泡组件（角色胶囊 / 状态 / 复制重试） | `.msg .role` 等 | 169 轮已有 | 已具备 |
| 移动同步（设备配对 / 二维码 / 在线状态） | 桌面 `#mobile-control-modal` + 运行时 `/v1/pair/*` | 已有配对链路 | 已具备 |
| 移动端：ArkTheme 明暗色板、canvas `#FAF8F5`/`#0D0E12`、Prism 顶光、logo 24 圆角 7 | `hosts/web/mobile.html` | 仍是深色蓝紫渐变 `#090b0f` + `#3b82f6` | P1 本轮 |
| 移动端：悬浮墨色胶囊 dock（`#16171D` 95%，激活胶囊 `#FBF9F6`，激活才显示标签） | `hosts/web/mobile.html` `<nav id="tabbar">` | 全宽贴底五 tab 常显标签 | P1 本轮 |
| 移动端 4 tab：Chats / Rooms / Approvals / Sync | `hosts/shared/nav.js` 五目的地：会话/群/待批/产物/内容 | nav.js 被多壳与 prove 脚本消费，**不改 id/顺序** | 保留五目的地，视觉走 4-tab 胶囊 dock 语言 |
| 移动端：气泡/卡片/hairline/按钮胶囊/连接卡 | `.bubble` `.card` `.btn` `.gate` | 深色玻璃风 | P1 本轮 |
| 适配器 11 平台 | BitBot 自身域：Bot / 群 / 内容工作室 / 指挥台 / 需求台 / 产物 | 不照搬 | — |

## 二、阶段与验收

### P1（第 170 轮，本轮）
1. **桌面 `hosts/desktop/features/botark-theme.css`**
   - `--ref-app` 亮 `#ffffff` / 暗 `#161616`；`--ref-sidebar-w: 280px`。
   - `#main` 与 `#agents` 去掉顶部 12px 圆角，改 1px hairline 分隔。
   - 用户气泡统一实心墨色（含群聊 `.msg.user.room-user`），文字 `#FCFBF9`；暗色回落实心浅色/深灰。
   - 卡片/输入条/内容工作室条：`radius 16` + hairline + soft shadow。
   - `:focus-visible` 2px accent ring、`prefers-reduced-motion` 降级、细滚动条。
   - 验收：`node harness/skills/botark-design/scripts/audit_style.js hosts/desktop/features/botark-theme.css` PASS；`prove_app_identity` / `prove_desktop_start` / `prove_content_workbench` 不回归；CDP 截图肉眼对齐。
2. **移动端 `hosts/web/mobile.html`（追加 `<style id="bb-ark-mobile">`，保留既有 344 行样式作为回退基底）**
   - ArkTheme 亮/暗两套变量（`--bg/--surface/--hairline/--text/--accent/--good/--warn/--bad` 等）。
   - 移除蓝紫渐变背景，改 canvas 纯底 + 顶部 Prism 光（blue 6% → violet 3% → transparent，高 220）。
   - 顶栏：logo 圆角 7 Prism 渐变、标题 19/700、状态 chip、圆形图标按钮。
   - 气泡：助手 = surface 卡 + hairline + soft shadow；用户 = 墨色实心胶囊；系统 = 虚线。
   - 底栏：悬浮墨色胶囊 dock（左右 14、底 10+safe、`border-radius:999px`、`padding:5px`、白 11% 描边、`0 10px 22px rgba(0,0,0,.22)`），激活项近白胶囊 + 深色文字，**仅激活显示标签**（`font-size:0` → `.on` 恢复 12.5px；纯 CSS，不改 DOM）。
   - 按钮/输入/卡片/Sheet/连接卡：胶囊 + hairline + soft shadow；`.btn.primary` 改 accent 实心；状态标签用 emerald/amber/rose 语义色。
   - `main` 底部留白足够避开悬浮 dock；`#toast` 上移。
   - 验收：`prove_mobile_console.js`、`prove_mobile_approval_client.js`、`prove_mobile_task_client.js` PASS；`gate.js --all` 全绿；390×844 截图核对。

### P2（下一轮起）
- 桌面 **命令面板 ⌘K**：`hosts/desktop/features/command_palette.js`（沿用 BotArk `CommandPalette` 分组/方向键/Enter/Esc），入口：⌘K / 侧栏搜索框聚焦。
- 工作台 **NeedsYou 聚合**：把「待批 / 待发 / 待填回执」三类"需要人"项收进工作台首屏的 NeedsYou 卡（数据走既有 runtime 只读接口）。
- 首启引导 / 设置面板视觉对齐（分段控件、卡片分组）。
- 移动端 `nav.js` 是否收敛为 4 tab（Chats/Rooms/Approvals/Sync）：需同步 `hosts/web/index.html`、`hosts/web/issue.html`、`prove_mobile_*` 后再做。
- 存量 `content_studio.css` 26 处裸色值收敛到 `--ark-*` / `--warn-*` / `--danger-*`。

## 三、不照搬清单
React/Tailwind/Radix 重写、380 行 preload、2244 行 shared/ipc、巨型 App.tsx、11 个第三方平台适配器、运行时 Python / swiftc。