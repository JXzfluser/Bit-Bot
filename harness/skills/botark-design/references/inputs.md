# Inputs —— 搜索 / 输入框 / 对话输入条（输入控件系统）

来源：BotArk `components/ui/Input.tsx`、`components/sidebar/Sidebar.tsx`（搜索胶囊）、`components/chat/Composer.tsx`；
BitBot 落地在 `hosts/desktop/features/botark_inputs.css` + `botark_inputs.js`（第 221 轮）与 `botark_composer.css`。
**铁律**：只走 `--ark-*` / `--ink` token；焦点态统一 `--ark-accent` 环；能图标就不堆文字；新增可见文字必须进三语词典。

## 1. 三类输入，三种体量（先选对，再写样式）

| 类型 | 用在哪 | 高度 / 形状 | 字体 | 焦点 |
|---|---|---|---|---|
| **搜索胶囊 SearchPill** | 侧栏顶（`#sb-search-row` / `#sb-search`）、会话/成员过滤 | h32，`border-radius:999px`，`--ark-hover` 底 | 12px / `--ark-ink`；占位 `--ark-ink-3` | `--ark-surface` 底 + 1px `--ark-accent` 边 + 4px 12% 光环 |
| **表单字段 Field** | 设置 / 模型中心 / 重命名 / 对话框表单（`input.bb-field`、`textarea`） | h36（多行 `padding:8px 12px`），`border-radius:8–10px`，hairline strong 边 | 13px / `--ark-ink` | `--ark-accent` 边 + 3px 12% 光环 |
| **对话输入条 Composer** | 主区底部 `#composer`（`#text` + `.cm-bar` 工具条） | 浮动胶囊 `border-radius:24px`（实现 18–26 可）、`max-width:1000px`、`--ark-surface` 底 + `--ark-shadow-composer` | 13px / 行高 22px；占位 `--ark-ink-3` | `--ark-accent` 1px 边 + 3px 12% 光环（与搜索同语言） |

三者都是「**输入区本身不画实心底色块**」：浅底只给 32px 搜索胶囊做 hover 槽；字段与输入条靠 hairline 定边界。

## 2. 搜索胶囊（侧栏顶，规范实现）

结构：`[14px 放大镜图标] [input flex:1] [⨯ 清空钮（有内容时）] [⌘K 键帽（空且未聚焦时）]`

| 状态 | 槽底 | 边框/光环 | 图标色 | 右侧 |
|---|---|---|---|---|
| 默认（空、未聚焦） | `--ark-hover` | 无 | `--ark-ink-3` | `kbd.ark-input-kbd`（18px 高、5px 圆角、10.5px 字、hairline 边、`--ark-surface` 底） |
| hover | `--ark-active` | 无 | `--ark-ink-3` | 同上 |
| focus-within | `--ark-surface` | `0 0 0 1px var(--ark-accent), 0 0 0 4px color-mix(accent 12%)` | `--ark-ink` | 键帽隐藏 |
| 有内容 | 同上 / hover | 同上 | `--ark-ink` | 清空钮 `.ark-input-clear`（20px ghost 圆钮，`close` 图标 12px） |

- 清空钮：点击后 `input.value=""` → 派发 `input` 事件（让列表过滤复位）→ 焦点回输入框。`title` + `aria-label` 走 `arkSearchClear`（zh-CN 清空搜索 / zh-TW 清除搜尋 / en Clear search）。
- 键帽：mac `⌘K`，其它 `Ctrl K`；`aria-hidden="true"`，仅作提示。快捷键与侧栏搜索入口共用同一函数（`app_main.js` 的 `setSidebarSearchOpen`）。
- 清空叉统一由 `.ark-input-clear` 承担：`input[type=search]::-webkit-search-cancel-button` 一律 `appearance:none`，避免两套叉。
- Esc 清空由所在输入模块负责（`app_main.js` 不会补发 `input` 事件，增强模块要下一拍同步清空钮/键帽）。

## 3. 表单字段 Field

- label 13px/500 `--ink`；hint 12px `--muted`；error 12px `--danger-ink`（`role=alert`）；纵向 `gap:6px`。
- 输入：h36，`1px solid color-mix(ink 14%)`，`--ark-surface` 底，`--ark-shadow-soft`，`padding:0 12px`，13px `--ink`。
- 聚焦：`border-color: var(--ark-accent)` + `0 0 0 3px color-mix(accent 12%)`；无效：danger 60% 边 + danger 15% 环。
- placeholder `--ark-ink-3`（或 muted）；**错误文案贴近该字段**，不要集中堆到页尾。
- 行内重命名（侧栏双改名）：就地变成同尺寸输入框，Enter 保存、Esc 放弃、失焦保存；校验失败把原因翻成人话写回字段下或行内提示。

## 4. 对话输入条 Composer（`#composer`）

- 外层：浮动胶囊，`--ark-surface` 底、`1px` hairline、`--ark-shadow-composer`、`max-width:1000px` 居中；比正文列（760px）宽是刻意的。
- 聚焦：`border-color: var(--ark-accent)` + `0 0 0 3px color-mix(accent 12%)` + 原浮影（第 221 轮统一到 accent；不要再写 ink 灰环）。
- 多行自适应到 **200px** 后内部滚动；`resize:none`；`textarea` 行高 22px；`Shift+Enter` 换行、`Enter` 发送（IM 场景可配置）。
- **单行胶囊布局（第 222 轮定稿）**：`[＋ 添加] [输入区 flex:1] [联网] [模型胶囊] [麦克风] [发送 / 停止]`
  - 最左 `#cm-more-btn`：30px ghost 圆钮，`plus` 图标；hover `--ark-hover`，展开 `aria-expanded="true"` + `--ark-active`。**附件不再用单独的回形针**，一律收进「＋」。
  - 右侧簇 `.cm-bar`（`gap:4px`，`padding:0`）：按 `order` 排 **联网(0) → 模型(1) → 麦克风(2) → 停止(3) → 发送(4)**；`#web-search-toggle` 是 28px 图标开关（开着浅底 + 右下 5px 状态点，`.cm-state` 收 1px 读屏）。
  - 语音按钮 `#voicechat-btn` 用 **麦克风 `mic`** 图标（不要耳机/头戴式图标，用户会问「这是戴耳机还是语音？」）；`title`/`aria-label` 说明是语音对话。
  - 发送 `#send`：32px 圆钮（accent/obsidian 底 + 箭头），禁用 35%；**生成中隐藏发送，由 `#turn-cancel` 顶到同一格**。
  - `#turn-cancel`：**只做 32px 圆形停止图标钮**（`obsidian` 底 + `stop` 方块 13px），`title`/`aria-label` 走 `composerStop`；**禁止文字胶囊「取消」**，也不要和灰色发送箭头并排出现（`body.turn-busy` / `:has(#turn-cancel:not([hidden]))` 双保险隐藏 `#send`；`[hidden]` 必须 `display:none !important`）。
- **「＋」菜单 `#cm-more-pop`**：绝对定位挂在 `#composer`（向上 `bottom: calc(100% + 10px)`、左对齐），Sand 菜单：236px 宽、`padding:6px`、`border-radius:14px`、0.5px `--ark-hairline-strong`、`--ark-shadow-composer`；组标题 11px/600 `--ark-ink-3`；项 34px 高、圆角 9px、13px、图标 16px + 文案，hover `--ark-hover`、active `--ark-active`。分组与项目：
  - **附件**：上传文件（`#add-attachment-btn`）、截图作为附件（`#shot-more-btn`）
  - **更多**：把这段话变成需求（`#issue-from-draft`）、**连接应用**（`#composer-connect-apps` → 点 `#connect-apps-btn` 打开连接应用面板）、**本地执行（电脑权限）**（`#composer-local-exec` → 打开设置并切到「电脑与权限」`st-computer`，总开关 `#gp-locexec-row` 在那里）
  - 新菜单项必须 `role="menuitem"` + 图标 `window.__arkIcon` + `data-i18n` 文案（`data-i18n-title`/`data-i18n-aria` 提示），点击后先收菜单再开目标层级。
- 输入条上方的提示条（待回填 / 报错 / 连接失败）：圆角 12px、状态色 10% 底，不遮输入条主体，不替换消息流。
- 群聊占位随上下文变化（`给 X 发消息…` / `在群里发消息…`），切语言与切会话都不能把它写回默认。

## 5. 状态矩阵（每个输入控件都要想一遍）

| 状态 | 表现 | 必查 |
|---|---|---|
| default / hover | 底色或边框一档变化（120ms） | 不能只靠颜色区分可编辑区 |
| focus-visible / focus-within | accent 边 + 12% 光环 | 键盘 Tab 能到、环不被裁切 |
| filled | 清空钮出现、键帽让位 | 清空后过滤/校验同步复位 |
| disabled | 35% 透明 + `disabled` | 不响应 hover / 焦点 |
| invalid | danger 60% 边 + danger 15% 环 + 字段下 12px 人话 | 不贴 errcode / 路径 |
| loading / running | 输入条禁用发送或切停止钮 + 进度条；不要锁死整块背景 | 可中途取消 |
| 空态 | 搜索无命中：一行空态文案（`#sb-search-empty` 一类）+ 可清空的入口 | 不留空分组标题 |
| 暗色 | 走 `--ark-*` 变量，`force-dark` 下焦点环变 `--ark-accent`（`#4d9bff`） | 白底块 / 看不清的灰字 = 打回 |
| reduced-motion | 过渡 `none` | `prefers-reduced-motion` 下功能不丢 |

## 6. 键盘与可达性

- `⌘K` / `Ctrl K`：聚焦侧栏搜索（键帽只是提示，真入口在既有快捷键绑定）。
- `Esc`：先清空/退出搜索（再按才关最上层弹层）；输入条内 `Esc` 关自动补全，不直接丢草稿。
- 图标钮（清空 / 发送 / 语音 / 附件）必须 `title` + `aria-label`；状态用 `aria-pressed` / `aria-expanded`。
- 搜索输入带 `aria-label`；`type="search"` 保留语义但隐藏 UA 自带的取消叉。
- 占位符不能是唯一标签：旁边或 aria 里要有同一件事的说明。

## 7. BitBot 落地映射（改之前先看这里）

| 控件 | 文件 / 选择器 | 备注 |
|---|---|---|
| 侧栏搜索胶囊 | `index.html #sb-search-row`、`botark_inputs.css`、`botark_inputs.js` | 增强 DOM 由 JS 追加：`.ark-input-clear`、`.ark-input-kbd`、`row.dataset.arkSearchUi="1"` |
| 对话输入条 | `index.html #composer`、`ui_ref_shell.css`、`features/botark-theme.css`、`features/botark_inputs.css`（聚焦）、`features/botark_composer.css/.js`（布局/菜单/停止钮） | 聚焦态以 `botark_inputs.css` 最后加载为准；`#cm-more-btn`/`#cm-more-pop` 是 `#composer` 直接子项 |
| 工具条按钮 | `features/botark_composer.css/.js`（`#web-search-toggle` 图标化、`#cm-more-btn` 左「＋」、`#turn-cancel` 停止图标钮）、`.cm-bar` | 图标走 `window.__arkIcon`；`stop` / `shield` / `link` / `plus` / `mic` 见 icons.md；文字收 1px 读屏 |
| 字段 | `.bb-field`、`features/model_center.css` 等 | 新表单不要另起一套圆角/高度 |
| 三语键 | `i18n_dict.js`：`arkSearchClear`（第 221 轮）；`composerMoreConnectApps` / `composerTitleConnectApps` / `composerMoreLocalExec` / `composerTitleLocalExec` / `composerStop`（第 222 轮） | 三语键集合必须一致，en 无中文 |

## 8. 反模式（立刻打回）

- 搜索框里堆一排文字按钮（清除 / 筛选 / 高级…）；图标能表达的用图标 + tooltip。
- 输入条聚焦用灰色 ink 环、搜索聚焦只有一条硬边没有光环——同一产品出现两套焦点语言。
- 保留浏览器原生 search 叉又在旁边加一个自绘叉。
- 图标按钮没 `title` / `aria-label`；清空钮硬编码中文 title 不进词典。
- 输入条里出现第二个实心主按钮；发送/停止做成文字胶囊（「取消」文字钮 + 灰色发送箭头并排出现 = 打回）。
- 输入条里同时出现回形针与「＋」两套附件入口；语音按钮用耳机图标而不是麦克风。
- 弹层菜单里堆裸文字按钮（必须有图标 + 文案，新入口用 `__arkIcon`）。
- 用空态卡替换已有消息流或已有输入条；错误只弹 toast 不贴字段。
- 在 feature CSS 里写裸 `#hex` / `rgba()` / `transition: all`。

## 9. 交付前自查（追加到 checklist.md）

- [ ] 搜索胶囊：hover / focus-within（accent 1px + 4px 12% 环）/ 有内容（清空钮）/ 空（⌘K 键帽）四态都验过
- [ ] 清空钮点击后列表过滤复位、焦点回输入框；Esc 后清空钮与键帽状态正确
- [ ] 输入条聚焦是 accent 边 + 3px 12% 环，暗色下可读
- [ ] 输入条单行：左「＋」→ 输入区 → 联网 / 模型 / 麦克风 / 发送；无独立回形针；语音是麦克风图标
- [ ] 「＋」菜单可打开：附件（上传 / 截图）、更多（提需求 / 连接应用 / 本地执行）；点「连接应用」开连接应用面板、点「本地执行」开设置→电脑与权限
- [ ] 生成中只出现 32px 圆形停止图标钮（无「取消」文字），且发送箭头让位；停止后恢复发送
- [ ] 字段 h36 / 圆角 8–10 / hairline / 错误贴近字段且是人话
- [ ] 新图标来自 `window.__arkIcon`；新文案三语齐全；暗色 & reduced-motion 都过