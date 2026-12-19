# Tokens —— 颜色 / 字体 / 圆角 / 阴影 / 层级

来源：BotArk `src/renderer/src/styles/globals.css`（`@theme` + `:root[data-theme='dark']`）。

## 1. 颜色（Light → Dark）

| Token | Light | Dark |
|---|---|---|
| `canvas`（外壳/侧栏底） | `#f5f5f5` | `#0e0e0e` |
| `main`（主面） | `#ffffff` | `#161616` |
| `surface`（卡片/浮层） | `#ffffff` | `#1f1f1f` |
| `bubble`（助手气泡） | `rgb(28 28 28 / .06)` | `rgb(245 245 245 / .06)` |
| `bubble-user`（用户气泡） | `#1c1c1c` | `#f5f5f5` |
| `hover` | `rgb(28 28 28 / .06)` | `rgb(245 245 245 / .06)` |
| `active` | `rgb(28 28 28 / .09)` | `rgb(245 245 245 / .10)` |
| `sunken` | `rgb(28 28 28 / .04)` | `rgb(245 245 245 / .05)` |
| `line`（hairline） | `rgb(28 28 28 / .08)` | `rgb(245 245 245 / .08)` |
| `line-strong` | `rgb(28 28 28 / .14)` | `rgb(245 245 245 / .14)` |
| `ink` | `#1c1c1c` | `#f5f5f5` |
| `ink-secondary` | `rgb(28 28 28 / .68)` | `rgb(245 245 245 / .68)` |
| `ink-muted` | `rgb(28 28 28 / .52)` | `rgb(245 245 245 / .50)` |
| `ink-faint` | `rgb(28 28 28 / .34)` | `rgb(245 245 245 / .32)` |

### 强调色（Grok Bot Sand blue）

`accent-50 #eff6ff` · `100 #dbeafe` · `200 #bfdbfe` · `300 #93c5fd` · `400 #4d9bff` · `500 #1e86fc` · `600 #1680f3`（默认按钮底）· `700 #126fd4`（hover）
暗色下 `accent-50 = rgb(24 132 252 / .12)`、`accent-100 = rgb(24 132 252 / .22)`。

### 状态色

| 语义 | 圆点/填充 | 文字（AA，按 10–12% 底 tint） |
|---|---|---|
| online | `#14c16f` | `#17784f`（暗 `#29cb78`） |
| busy | `#1e86fc` | `#1d4ed8`（暗 `#4d9bff`） |
| attention | `#f59312` | `#95620a`（暗 `#fb9500`） |
| offline | `#959595` | `#6b6b75`（暗 `#959595`） |
| error | `#e72e3b` | `#c32f37`（暗 `#ff6463`） |

徽章底 = 对应色 10%（busy/attention 12%），文字 = 对应 `-ink`；暗色下文字切到暗色 ink 变体。

## 2. BotArk → BitBot 变量映射

BitBot 已有 `--p-lt-*` / `--p-dk-*` → `--bg0/--bg1/--surface/--ink/--text/--muted/--line/--fill/--accent/--accent-ink/--warn/--danger`（定义在 `hosts/desktop/ui_chrome.css`）。**优先用现有变量，不重复造。**

| BotArk 概念 | BitBot 现有变量 | 说明 |
|---|---|---|
| canvas | `--bg0` | 已对齐（`#f5f5f5` / 暗 `#0e0e0e` 档） |
| main / surface | `--surface` | 已对齐 `#ffffff` / 暗 `#1f1f1f` |
| hover / active / sunken | `--fill` / `--accent-soft` | 用 `color-mix(in srgb, var(--ink) 6%, transparent)` 表达更贴近 BotArk |
| ink / secondary / muted / faint | `--ink` / `--text` / `--muted` | faint 用 `color-mix(in srgb, var(--ink) 34%, transparent)` |
| line / line-strong | `--line` | 强线用 `color-mix(in srgb, var(--ink) 14%, transparent)` |
| 主 CTA | `--accent` / `--accent-ink` | **有意偏差**：BitBot 现 `--accent` 为近黑（明）/ 纸白（暗），来自 Grok 真源 D-1；保留。若哪天切 BotArk 蓝，只改 `--p-lt-accent: #1680f3; --p-lt-accent-ink: #fff` 与暗色 `-ink` 一处，组件里不得写死 `#1e86fc` |
| 在线绿 / 提醒橙 | `--ok`（若缺则 `--warn`） | 缺 `--ok` 时在 `assets/sand-tokens.css` 取 `--ark-status-*` |
| 弹簧曲线 | `--ease-spring-*`（见 motion.md） | 新增到 `assets/sand-tokens.css` |
| 圆角 | BitBot `--radius-md=8 / --radius-lg=12 / --radius-xl=12 / --radius-pill=999` | 卡片 16px 用 `--ark-radius-card: 16px` 或 `var(--radius-2xl, 16px)` |

## 3. 字体

```css
--font-sans: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', 'Inter Variable', ui-sans-serif, sans-serif;
--font-mono: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, monospace;
```

| 用途 | 字号 / 行高 / 字重 | 备注 |
|---|---|---|
| 正文 UI | 13px / 22px / 400 | `--text-ui: .875rem` |
| 说明 caption | 12px / 16px / 400 | `--text-caption: .75rem` |
| 微标 / 角标 | 11px / 14px / 500–600 | 计数徽章 `tabular-nums` |
| 面板标题 | 15px / 20px / 600 | `letter-spacing: -0.01em` |
| 大问候 | 20px / 28px / 600 | tracking-tight |
| 大字标题（空态/首启） | 24–26px / 1.3 / 700–760 | 只用于空态页，不用于普通卡片 |
| 统计数字 | 16px / 20px / 600 | `font-variant-numeric: tabular-nums` |
| 侧栏条目 | 13px / 500–600 | 副行 11–12px muted |

字重只用 400 / 500 / 600（标题最多 700）；不用 800/900。数字、快捷键、计数一律 `tabular-nums`。

## 4. 间距 / 圆角

- 间距基准 4px：常用 2(8) 2.5(10) 3(12) 3.5(14) 4(16) 5(20) 6(24)。卡片内边距 14；卡间 10；区块间 20；页面边 20–28。
- 圆角：小控 6–8px · 输入 8–10px · 分段槽 11px / 块 9px · 按钮 999px 胶囊 · 卡片 16px · 弹窗 16px · 徽章 999px。

## 5. 阴影

| Token | 值 | 用途 |
|---|---|---|
| `shadow-hairline` | `0 0 0 1px rgb(20 20 20/.04)` | 扁平卡补线 |
| `shadow-soft` | `0 1px 2px rgb(0 0 0/.04)` | 普通卡片 / 输入框 |
| `shadow-float` | `0 2px 8px -1px rgb(0 0 0/.06), 0 1px 2px rgb(0 0 0/.04)` | 分段滑块 / 下拉 |
| `shadow-card` | `0 2px 8px -1px rgb(0 0 0/.05), 0 1px 2px rgb(0 0 0/.03)` | 抬升卡 |
| `shadow-pop` | `0 10px 20px -3px rgb(0 0 0/.10), 0 4px 6px -4px rgb(0 0 0/.10)` | 菜单 / 浮层 |
| `shadow-dialog` | `0 24px 80px rgb(0 0 0/.24)` | 模态 |
| `shadow-toast` | `0 8px 28px rgb(0 0 0/.14)` | toast |

暗色：浮层加 `0 0 0 0.5px rgb(255 255 255/.06~.08)` 描边，阴影透明度加深。**禁止**给静态卡片加 `0 12px 40px` 级别的重阴影。

## 6. 层级

`z-raise 2` · `z-sticky 3` · `z-menu 40` · `z-modal 60` · toast 70+。
BitBot 现状：`.cs-modal` 用 `z-index: 62`，继续沿用；浮层层级不得越过模态。

## 7. 焦点与可访问性

- `:focus-visible { outline: 2px solid accent-600; outline-offset: 2px; }`；输入框自己画 focus（border accent-300 + 3px 12% 光环），全局 outline 关闭。
- 文本对比度：正文对底 ≥ 4.5:1；状态文字用 `-ink` 变体（不用圆点色直接当正文）。
- 所有纯图标按钮必须有 `aria-label` 与 `title`（含快捷键）；`aria-pressed` / `aria-current` 标状态。
- 最小点击热区 32px（图标按钮）/ 28px（小号）。