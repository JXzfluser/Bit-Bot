# 交付前走查表 + 审计脚本 + 已知错例

## 1. 走查表（每轮 UI 改动逐条勾）

结构 / 布局
- [ ] 用了三列壳：侧栏（`--bg0` + 右 hairline）｜主区（`--surface`）｜右抽屉（300px 可收起）
- [ ] 主功能切换（对话/工作台/指挥台/需求台）互斥：换到非对话脸时右栏与 `#ark-info` 自动收起、弹层收掉、左侧 dock 高亮当前脸（见 `layout.md` §9）
- [ ] 主内容列居中、`max-width:1080px`、块间距 20、卡间距 10、卡内边距 14
- [ ] 头部高度 52/54，macOS 红绿灯让位；可拖拽区与 `no-drag` 正确
- [ ] 主区没有彩色底、渐变或大阴影

颜色 / Token
- [ ] 没有新增裸 hex / rgba / hsl（含 box-shadow 里的裸色）
- [ ] 一屏只有一个强调色，只有一个实心主按钮
- [ ] 新按钮/卡片用胶囊与 16px 圆角；状态徽章用 10–12% tint + `-ink` 文字
- [ ] 暗色（`body.force-dark` / 系统暗）下不出现亮白壳、不可读灰字

状态完整
- [ ] 正常 / 加载 / 空态 / 受限态 / 错误态 都画出并接了文案键
- [ ] 空态 = 虚线卡 + 图标圈 + 人话 + 主 CTA（或明确说明为何没有）
- [ ] 已有主链路时，警告/受限用非打断提示条，不用空态卡替换主内容
- [ ] 错误/受限文案不回显 `errcode`、文件路径、token；说明了下一步做什么

文案 / i18n
- [ ] 所有新增可见文案进 `hosts/desktop/i18n_dict.js`，zh-CN / zh-TW / en 三语齐全
- [ ] 英文界面没有残留中文
- [ ] 不出现行话（如内部字段名、状态枚举值）直接展示给用户

输入控件（第 221 轮，完整见 `inputs.md`）
- [ ] 搜索胶囊四态齐全：默认（`--ark-hover` + ⌘K 键帽）/ hover / focus-within（surface 底 + accent 1px 边 + 4px 12% 环）/ 有内容（⨯ 清空钮）；清空后过滤复位、焦点回输入框
- [ ] 清空钮 / 键帽是图标 + 键帽，不堆文字；清空钮 title/aria 走 `arkSearchClear` 三语键
- [ ] 对话输入条聚焦 accent 边 + 3px 12% 环；工具条图标优先；发送是唯一主 CTA；多行 ≤200px 内滚
- [ ] 输入条左「＋」→ 输入 → 联网 / 模型 / 麦克风 / 发送；无独立回形针；语音是麦克风图标；「＋」菜单含连接应用与本地执行（电脑权限）
- [ ] 生成中只有 32px 圆形停止图标钮，不出现文字「取消」，也不与灰色发送箭头同时出现
- [ ] 表单字段 h36 / 8–10 圆角 / hairline / 错误贴近字段；暗色与 reduced-motion 下输入控件可读可用

图标（图标优先）
- [ ] 头部 / 卡片 / 抽屉的动作用图标按钮（32px，小号 28px，`title` + `aria-label` 三语），不是一排文字胶囊
- [ ] 卡头 / 列表行有语义图标圈（24–30px 圆形 + 5% ink 底），不是空白方块
- [ ] 图标走 `window.__arkIcon(name, size)`，名字在 `references/icons.md` 清单里；没有在 feature 里重写 `<svg>` 字符串
- [ ] 切换态有 `aria-pressed` / `aria-expanded` 与 `.is-on`；选中/悬停/按压颜色全走 token

交互 / 动效
- [ ] 按压 scale(.96 / 图标 .9)，hover 只变底色/文字色（.12s）
- [ ] 进/出动画用 motion.md 的曲线与时长；有 `prefers-reduced-motion` 兜底
- [ ] 模态打开锁滚动，Esc 关闭最上层；隐藏面板 `inert` / 不被 Tab 聚焦
- [ ] 图标按钮有 `aria-label` 与 `title`；状态有 `aria-pressed` / `aria-current` / `role=alert`

验证 / 证据
- [ ] 一条命令跑公共校验：`node harness/skills/botark-design/scripts/verify_ui.js`（audit_style + copy_contract + architecture_health + desktop_start；`--full` 追加 content_workbench / moon test / gate --all）—— 通过，或列出豁免/既有红
- [ ] 只扫指定 CSS：`node harness/skills/botark-design/scripts/audit_style.js <改过的 css>`
- [ ] 如改了渲染层：至少一条确定性断言 +（能拿真机时）CDP 只读证据；拿不到就如实写「未真机复验」

## 2. 审计脚本

```bash
node harness/skills/botark-design/scripts/audit_style.js hosts/desktop/features/content_studio.css
node harness/skills/botark-design/scripts/audit_style.js            # 默认扫 hosts/desktop/features/*.css
```

规则：
- `raw-color`：声明里出现 `#hex`、`rgb/rgba()`、`hsl/hsla()`。允许的办法：`var(--…)`、`color-mix(in srgb, var(--…), transparent)`；确属遮罩/图片压暗等不可避免的中性 alpha，在该行末尾写 `/* botark-ignore: 原因 */`。
- `transition-all`：`transition: all …`（会把无关属性也动画化，改用具体属性）。

退出码：0 = 无违规；1 = 有违规。

存量基线：`hosts/desktop/features/content_studio.css` 原有 26 处 raw-color，已于第 192 轮全部收敛到该文件顶部 `:root` / `body.force-dark` 的 `--cs-*` 语义 token（状态色、纸张预览底色、琥珀提示条），当前 0 违规。新改 CSS 一律不得新增裸色值；状态色用 `--ark-*` 或 `--cs-*`，并在深色 `body.force-dark` 下确认可读。

## 3. 已知错例（带日期）

- 2026-12-19（BitBot 第 182 轮前）：内容工作台今天屏在 `condition=ip_whitelist` 且已有 16 篇稿件时只显示交接稿，没有受限提示，用户以为能直接推箱。改法：顶部挂非打断式提示条 `.cs-restricted-note`（琥珀 10% 底 + 状态点 + 标题/说明/「检查连接设置」次按钮），主 CTA 与草稿箱链路不动。→ 教训：**受限态不能只藏在 readiness 数据里，也不能用空态卡顶替已有主链路。**
- 2026-12-19（BotArk 对照）：`index.html` 旧注释里提到「头部因全局 header 隐藏规则未显示」之后一口气把整块头改成 div 并一路加内联样式。→ 教训：**先查 token / 既有类，再加规则；不要用一整段内联样式盖掉全局样式。**
- 2026-12-19（对照 BotArk 截图）：用户气泡用了浅色气泡 + 强调色描边，与 BotArk 的深色实心气泡视觉重量不一致。→ 教训：**用户消息 = 深色实心气泡右对齐；助手消息 = 白面直接铺开、头像在左。**
- 2026-12-19（第 221 轮）：对话里开着群资料（`room-open`）或 Bot 信息面板（`ark-info-open`）点工作台，300px 右栏不收，驾驶舱右列被压住；同时 dock 高亮还留在对话图标上。→ 教训：**主功能换脸 = 收右栏 + 收弹层 + 同步 dock 高亮；右栏只走 `__appRailCtx.setPanel("none")` 唯一写点。**

## 4. 对照参考

- 视觉基准截图（BotArk 仓库 `docs/assets/`）：`botark-light.webp`（三列：侧栏 / 对话 / 右详情）、`botark-dark.webp`、`feature-rooms-light.webp`（协作房间）。
- 代码基准：`src/renderer/src/styles/globals.css`（token 与弹簧）、`components/layout/AppShell.tsx`（三列壳）、`components/canvas/WorkspaceCanvas.tsx`（工作台内容列与卡片）、`components/ui/*`（控件配方）。
- 快照位置：`/tmp/botark`（只读参考；需要时 `git clone --depth 1 https://github.com/qybaihe/botark.git /tmp/botark` 重新获取）。