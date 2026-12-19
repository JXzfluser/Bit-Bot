# Motion —— 弹簧 / 时长 / 按压 / 减弱动效

来源：BotArk `globals.css` 的 `@theme`（`--ease-spring-*`、`--animate-*`、keyframes）与 `press` / `press-icon` utility。

## 1. 核心原则

- **形状走弹簧，颜色走短时**：尺寸、位置、位移、缩放用 spring 曲线；颜色、透明度只用 `.12s–.22s` 固定时长。
- **只动 transform / opacity / width / height**；已定位元素用独立 `translate` 属性，避免 `transform` 冲突。
- **按压反馈统一**：文字按钮 `scale(.96)`，图标按钮 `scale(.9)`，过渡 `290ms var(--ease-spring-tap)`。
- `prefers-reduced-motion: reduce` 时所有动画/过渡压到 `0.01ms`。

## 2. 弹簧曲线（采样成 CSS `linear()`，直接可用）

```css
--ease-spring-shape: linear(0, 0.051, 0.169, 0.315, 0.464, 0.6, 0.716, 0.81, 0.882, 0.935, 0.972, 0.996, 1.01, 1.017, 1.02, 1.019, 1.017, 1.015, 1.012, 1.009, 1.006, 1.004, 1.003, 1.002, 1); /* ω=20 ζ=.78 ≈420ms */
--ease-spring-tap:   linear(0, 0.054, 0.178, 0.328, 0.478, 0.614, 0.728, 0.819, 0.887, 0.937, 0.971, 0.993, 1.006, 1.012, 1.015, 1.015, 1.013, 1.011, 1.009, 1.007, 1.005, 1.003, 1.002, 1.001, 1); /* ω=30 ζ=.8 ≈290ms */
--ease-spring-pop:   linear(0, 0.07, 0.239, 0.453, 0.669, 0.858, 1.004, 1.103, 1.156, 1.171, 1.159, 1.13, 1.093, 1.057, 1.024, 0.999, 0.982, 0.973, 0.971, 0.973, 0.978, 0.984, 0.99, 0.996, 1); /* ω=22.4 ζ=.49 ≈430ms */
--ease-spring-glide: linear(0, 0.06, 0.188, 0.332, 0.469, 0.587, 0.685, 0.763, 0.824, 0.87, 0.905, 0.931, 0.95, 0.964, 0.974, 0.981, 0.987, 0.991, 0.993, 0.995, 0.997, 0.998, 0.998, 0.999, 1); /* ω=31.6 ζ=1 ≈300ms */
--ease-exit: cubic-bezier(0.4, 0, 1, 1);
```

选用：面板/抽屉宽度、弹窗升降 → `shape`（420ms）；按钮按压、开关滑块、下拉进出 → `tap`（290ms）；徽章/头像弹出 → `pop`（430ms）；分段控件滑块位移 → `glide`（300ms）；退场 → `exit`（120–160ms）。

## 3. 时长表

| 交互 | 时长 |
|---|---|
| hover / 颜色 / 透明度 | `120ms ease` |
| 退场（菜单、弹窗、遮罩） | `120–160ms`，`--ease-exit` |
| 淡入 / 遮罩 | `220ms ease-out`（遮罩带 6px 模糊淡入） |
| 面板宽度（侧栏 300ms / 右抽屉 420ms） | `ease-spring-shape` |
| 弹窗 / 命令面板 / Toast 进 | `420ms ease-spring-shape` |
| 菜单进出 | `290ms ease-spring-tap` |
| 步进 / 滑块 / 开关 | `290ms ease-spring-tap` |
| 打字三点循环 | `1.2s ease-in-out infinite` |
| shimmer 扫光 | `1.6s linear infinite` |

## 4. 共用按压 utility（可直接抄到 BitBot）

```css
.ark-press {
  transition:
    scale 290ms var(--ease-spring-tap),
    background-color .12s ease, color .12s ease,
    border-color .12s ease, box-shadow .12s ease, opacity .12s ease;
}
.ark-press:active:not(:disabled):not([aria-disabled='true']) { scale: .96; }

.ark-press-icon { transition: scale 290ms var(--ease-spring-tap), background-color .12s ease, color .12s ease; }
.ark-press-icon:active:not(:disabled):not([aria-disabled='true']) { scale: .9; }
```

用 `scale` 独立属性而不是 `transform: scale()`，避免覆盖定位/位移。

## 5. 常用关键帧（只动 transform/opacity）

| 名称 | 从 → 到 | 用途 |
|---|---|---|
| pop-drop | `translateY(-4px) scale(.96)` → 无 | 上方弹出的菜单 |
| pop-lift | `translateY(4px) scale(.96)` → 无 | 下方弹出的菜单 |
| pop-out | → `opacity:0; scale(.97); blur(2px)` | 菜单退场（120ms） |
| dialog-rise | `translateY(12px) scale(.96)` → 无 | 弹窗进 |
| dialog-sink | → `translateY(6px) scale(.975); blur(3px)` | 弹窗出（160ms） |
| palette-in | `translateY(-10px) scale(.96)` → 无 | 命令面板 |
| toast-in | `translateY(16px) scale(.94)` → 无 | Toast |
| step-in | `translateY(10px) scale(.97)` → 无 | 步骤/引导卡逐条进 |
| veil-in | `opacity:0; blur(6px)` → 无 | 遮罩/浮层底 |
| typing | 三点：opacity .3→1 + `translateY(-2px)` | 正在输入 |
| shimmer | 背景位置 150% → -50% | 进行中的文字扫光 |

## 6. 在 BitBot 的落地

1. 新增/修改 `hosts/desktop/features/<feature>.css` 时，从 `assets/sand-tokens.css` 拿曲线变量；文件顶部若未加载，先确认 `index.html` 已引该 css。
2. 已有类（如 `.cs-btn`）补 hover/active 过渡时，用 `.ark-press` 等价规则：`transition: scale 290ms var(--ease-spring-tap), background-color .12s ease, color .12s ease, border-color .12s ease`，`:active` 时 `scale:.96`。
3. 模态/抽屉进出若用 CSS transition，时长与曲线按表；JS 控制 `display:none` 时先用过渡结束事件或 `transitionend`，不要直接瞬切。
4. 虚线空态/提示条出现可用 `step-in` 轻入（420ms），不做弹跳、不做旋转、不做无限闪烁（加载态和进行中的 pulse 除外）。
5. 任何新动效都必须被 `@media (prefers-reduced-motion: reduce)` 兜住。

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
```

## 7. 禁止

- 用 `linear` / `ease-in-out` 做尺寸或位移动画（除滑块 glide 等已规定）。
- 超过 500ms 的进入动画；连续弹跳吸引注意；无限旋转装饰（加载指示除外）。
- 同时给同一元素用 `transform` 和 `translate` 做两条位移（会打架）。