# Components —— 控件与状态的真实数值

来源：BotArk `components/ui/*`、`components/canvas/*`、`components/chat/*`。Tailwind 类名已翻译为等价 CSS，颜色用 BitBot 变量。

## 按钮 Button

| 变体 | 底色 / 文字 | hover | 禁用 |
|---|---|---|---|
| primary（每屏 1 个：发送 / 创建 / 保存 / 主 CTA） | `--accent` 底，`--accent-ink` 字 | 深/浅一档（`opacity:.9` 或 accent-700） | `opacity:.35` |
| secondary（默认） | `color-mix(ink 6%)` 底，`--ink` 字 | `color-mix(ink 9%)` | `.35` |
| ghost | 透明，`--text` 字 | hover 底 + `--ink` 字 | `.35` |
| danger | 透明，`--danger` 字 | danger 10% 底 | `.35` |
| danger-confirm（二次确认态） | danger 10% 底 + `--danger` 字 | danger 15% 底 | `.35` |

尺寸：`sm` 高 28 / 左右 12 / 12px，图标 14；`md` 高 36 / 左右 16 / 14px，图标 16；`lg` 高 40 / 左右 20。
形状：`border-radius:999px`；`font-weight:500`；`white-space:nowrap`；`display:inline-flex;align-items:center;gap:8px`；按下 `scale(.96)` 走 tap 弹簧；聚焦 2px accent 环。

## 图标按钮 IconButton

- 普通：32×32 圆形，图标 18，文字色 `--text`，hover 底 `hover` tint + `--ink`。
- round（侧栏头部动作）：36×36 圆形，`1px solid var(--line)`，底 `--surface`，图标 18。
- 选中态：`--active` 底 + `--ink` 字，带 `aria-pressed="true"`；按下 `scale(.9)`。
- 必须带 `aria-label` 与 `title`（有快捷键时 `label (⌘K)` 形式）。
- **图标优先**：头部/卡头/抽屉里的动作默认就是图标按钮；只有主 CTA、表单提交/取消、空态主按钮、危险确认才用文字胶囊（详见 `references/icons.md`）。

## 状态点 / 徽章 Status

- 圆点：8px 圆（徽章内 6px）；颜色按语义（tokens.md §1）；`busy` / `attention` 可加 `pulse`。
- 徽章：胶囊 `height:20px; padding:0 8px; font-size:12px; font-weight:500; gap:6px`；底 = 状态色 10–12%，文字 = 状态 `-ink` 变体；结构 = 6px 圆点 + 文案。
- 计数角标：`min-width:18–20px; height:18–20px; padding:0 5–6px; border-radius:999px; font-size:10.5–11px; font-weight:600; tabular-nums`；放在侧栏行右端时 `accent-50` 底 + `accent-600` 字，贴在图标上时 `accent-600` 底白字 + `ring 2px surface`。

## 分段控件 SegmentedControl

- 槽：`border-radius:11px; background:hover tint; padding:2px; display:inline-flex`。
- 选中滑块：绝对定位的白色块（`--surface`），`border-radius:9px`，`shadow-float`，位移过渡 `300ms var(--ease-spring-glide)`。
- 项：`h26/30/34`，`padding 0 10/12/14`，字号 `11.5/12/13`，`font-weight:500`；未选 `--text`，选中 `--ink`；hover 文字变 `--ink`；键盘 ←/→ 切换并移动焦点；`role=tablist / tab / aria-selected`。
- 带计数：在标签后放 10.5px 的 `bg-sunken` 胶囊。

## 输入框 / 字段 Field

- label 13px/500 `--ink`；hint 12px `--muted`；error 12px `--danger-ink`（`role=alert`）；纵向 `gap:6px`。
- 输入：高 36，圆角 8–10px，`1px solid color-mix(ink 14%)`，`--surface` 底，`box-shadow: shadow-soft`，`padding:0 12px`，13px `--ink`。
- 聚焦：`border-color: var(--ark-accent)` + `0 0 0 3px color-mix(in srgb, var(--ark-accent) 12%, transparent)`；无效：danger 60% 边 + danger 15% 环。搜索胶囊（h32 pill + ⌘K 键帽 + 清空钮）与对话输入条的完整状态见 `inputs.md`。
- placeholder：`--muted`（或 faint）。多行 textarea：`padding:8px 12px`，`line-height:20px`，`resize:none`（快捷发送场景）。

## 开关 / 步进器

- SwitchPill：胶囊轨 `42×24`（sm `34×20`），选中 `--ok`/在线绿，未选 `ink 16%`；白色圆钮 20px（sm 16px），位移 `290ms var(--ease-spring-tap)`。
- NumberStepper：胶囊外框 `h32` + 0.5px 强线 + surface；左右 28px 圆形 ± 按钮，中间数字 13px/600 tabular-nums；预设值做成胶囊按钮（选中 accent 底白字）。

## 卡片

```css
.ark-card {
  border-radius: 16px;
  border: 1px solid var(--line);
  background: var(--surface);
  padding: 14px;
  box-shadow: var(--shadow-soft);
}
```

- 卡头：标题 13px/600 `--ink`，右侧计数/操作 11px `--muted` 或 sm 按钮。
- 卡内列表行：`rounded:12px; border:1px solid var(--line); padding:8px 10px; gap:8px`。
- 统计磁贴：见 layout.md §5。
- 审批/待办卡：左上 28px 圆形图标圈（状态色 12% 底），标题 13px/500，下面 1–3 行事实（`ds` 键值对：键 11px muted，值 12px ink/mono），底部动作行右对齐：次按钮（拒绝/稍后）+ 主按钮（允许），按钮 sm。
- 空态：见 layout.md §5；图标圈 40px，状态色 12% 底；标题与说明居中。

## 提示条 / 状态反馈

- 内联提示条：圆角 12px；成功 `online 10%` 底 + `online-ink` 字；警告 `warn-bg` 底 + `warn-ink` 字 + `warn-line` 边；错误 `danger-bg` 底 + `danger-ink` 字；中性 `--fill` 底 + `--text`。
- 结构：图标 16 + 文本块（标题 12.5–13/600；说明 12–13/1.6 muted）+ 右/下次级按钮（sm，胶囊）。
- 非打断原则：已有主链路（如今天屏的交接稿）时，受限/警告只在顶部挂一条提示条，**不得**用空态卡替换主内容，也不弹模态。
- Toast：底部居中或右下，圆角 12–14px，`--surface` 底 + 0.5px 强线 + `shadow-toast`，进 420ms shape 弹簧。

## 对话消息

- 用户气泡：`background: var(--user-bubble); color: var(--surface); border-radius: 12px; padding: 10px 14px; max-width: 76%;` 右对齐；同一 run 第一条给尾角（右下 4px）。
- 助手消息：无实体底，13px / 22px，`max-width: 100%`；头像 32px 在左；身份胶囊（顶栏居中）用作会话标题。
- 代码块：圆角 12px，`bg: var(--bot-bubble)`，顶部小条 11px muted 语言名 + 右侧「复制」ghost 小按钮。
- 元信息行（时间 / 发送状态）：11px muted；失败用 `--danger-ink` + 重试文字按钮；已发仅一个 12px 勾。
- 表格：表头 12px muted，`border-bottom:1px solid var(--line)`，行高 36，单元格 13px，数字 tabular-nums。

## 输入条 Composer

- 外层胶囊：`border-radius: 24px; background: var(--surface); border:1px solid color-mix(ink 12%); box-shadow: var(--shadow-float); padding: 6px 8px 6px 10px; max-width:1000px`。
- 多行自适应到 200px 高后内部滚动；聚焦时外层 `border-color` 强调 + `0 0 0 3px accent 12%`。
- 左：圆形「＋」图标按钮（30px，`plus`），附件/截图/提需求/连接应用/本地执行都收进它的向上菜单；右簇：联网（28px 图标开关）→ 模型胶囊 → 麦克风（`mic`，不是耳机）→ 发送圆按钮 32px（accent/obsidian 底白箭头；生成中让位给 32px 圆形停止图标 `stop`，不再出现「取消」文字胶囊），禁用 35%。
- 聚焦：外层 `border-color: var(--ark-accent)` + `0 0 0 3px color-mix(in srgb, var(--ark-accent) 12%, transparent)` + float 影（与搜索/字段同一套焦点语言，见 `inputs.md` §4）。
- 下方 11px faint 提示快捷键；错误提示 12px `--danger-ink`。
- 弹出菜单见「菜单 Menu / 下拉」；输入条完整结构、状态与反模式见 `inputs.md` §4。

## 对话框 Dialog

```css
.ark-dialog {
  width: min(92vw, 560px);
  max-height: min(88vh, 760px);
  border-radius: 16px;
  border: 0.5px solid color-mix(in srgb, var(--ink) 14%, transparent);
  background: var(--surface);
  box-shadow: 0 24px 80px rgba(0,0,0,.24);
  display: flex; flex-direction: column;
}
```

头 56px（左可选返回 + 标题 15px/600 + 右关闭 28px 图标按钮）；体 `padding:0 20px 20px; overflow:auto`；脚 `padding:0 20px 20px; justify-content:flex-end; gap:8px`。进：`translateY(12px) scale(.96)` → 原位，420ms shape 弹簧 + 遮罩 200ms 淡入；出：160ms sink（`translateY(6px) scale(.975)` + blur）。Esc / 遮罩 / 关闭按钮都能关；打开期间锁底层滚动。

## 菜单 Menu / 下拉

容器 `border-radius:12px; padding:6px; background:var(--surface); box-shadow:var(--shadow-pop); border:0.5px solid 强线; min-width:208px`；项 `min-height:30px; padding:6px 8px; border-radius:6px; font-size:13px; gap:8px`；hover/高亮 `hover` tint；右侧 hint 12px muted tabular-nums；危险项文字 danger；分隔线 `0.5px` 强线 + 上下 4px。弹出 `translateY(-4px) scale(.96)` 290ms tap 弹簧，退场 120ms。

## 表单 / 设置行

- 设置分区：标题 13px/600 + 说明 12px muted，下面一组行；行 `padding:10px 12px; border:1px solid var(--line); border-radius:12px`，左主文案 13px + 副文案 11.5px muted，右控件。
- 列表行选中：`--active` 底；hover：`hover` 底；不画彩色左边框。

## 图标

线性图标，描边 1.75–1.8px，尺寸：行内 14/16，头部 16–17（图标按钮内），空态圈内 20–22；颜色跟随文字（`currentColor`），不用多色填充图标（品牌头像除外）。按钮内图标不单独着色，状态性图标才用状态色。

**只用共享注册表**：`window.__arkIcon(name, size)`（`features/botark_icons.js`）；名字清单、图标优先规则与图标按钮样式见 `references/icons.md`。不要把 `<svg>` 字符串再抄进 feature。

## 文案位置约定

- 主 CTA 放右下或卡右；次按钮在其左。
- 计数一律在标题右侧胶囊里，不放标题前。
- 时间/时间戳右对齐、11px、muted。
- 错误文案贴近出错对象（输入框下 / 提示条内），不集中堆到页尾。