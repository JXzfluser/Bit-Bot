# Icons —— 图标优先与共享图标注册表

来源：BotArk `components/ui/*` 的线性图标用法；BitBot 落地为「一个共享注册表 + 三处约定」。

## 1. 图标优先铁律（第 216 轮起，违反即打回）

1. **工具栏 / 头部动作 / 卡片操作 / 抽屉开合**一律用 **32px 圆形图标按钮**（小号 28px），不吃文字胶囊；文案放进 `title` + `aria-label`（三语）。
2. **文字按钮只留给**：一屏唯一的主 CTA（可带「图标 + 文字」）、表单提交/取消、空态主按钮、危险二次确认。一屏同时出现 3 个以上文字按钮 = 没走本规范。
3. **导航型 tab / 分段控件**保留文字标签（它是标题不是按钮）；分段控件不硬塞图标。
4. **每个列表项 / 卡头**放一个 24–30px 圆形图标圈（类型语义图标 + 5% ink 底），不要用空白方块占位。
5. 图标按钮必须有 `aria-label` 与 `title`；切换态加 `aria-pressed` / `aria-expanded`，选中态 `.is-on`（`--ark-active` 底 + `--ark-ink`）。
6. 只允许用注册表里已有的名字；缺就先往注册表加（并同步本文件清单），不得在 feature 里另写一份 `<svg>` 字符串。

## 2. 共享注册表

文件：`hosts/desktop/features/botark_icons.js`（`features/index.js` 里在其它 feature 之前 import）。

```js
window.__arkIcon("refresh", 16);   // → '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" ...>…</svg>'
window.__arkIconNames;             // 所有可用图标名（测试 / 走查用）
```

规范：`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`stroke-width="1.8"`、round cap/join、`aria-hidden="true"`。
尺寸：行内 14 / 16，头部图标按钮 16–17，卡头图标圈内 15–16，空态圈内 20–22。颜色只跟 `currentColor`，状态色只给状态图标。

标准用法：

```js
function iconButton(name, size, label, extraClass) {
  const b = el("button", "cp-icon-btn" + (extraClass ? " " + extraClass : ""));
  b.innerHTML = window.__arkIcon(name, size);
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}
```

## 3. 图标清单（名字 → 语义 → 常用位置）

| 分组 | 名字 | 语义 | 常用位置 |
|---|---|---|---|
| 动作 | `plus` | 新建 / 添加 | 主 CTA 图标钮、模板行「＋」、空态 CTA |
| 动作 | `close` | 关闭 / 取消 | 抽屉头、对话框头 |
| 动作 | `check` | 完成 / 已确认 | 编辑布局切到「完成」态 |
| 动作 | `refresh` | 刷新 | 面板头 |
| 动作 | `pencil` | 编辑 | 行内编辑 |
| 动作 | `layout` | 编辑布局 | 工作台顶栏 |
| 动作 | `columns` | 宽度 / 分栏 | 编辑态「改宽度」 |
| 动作 | `eye-off` / `eye` | 隐藏 / 显示 | 编辑态隐藏卡片 |
| 动作 | `trash` | 删除 | 行尾危险动作 |
| 动作 | `search` / `settings` / `more` | 搜索 / 设置 / 更多 | 头部、行尾 |
| 动作 | `grip` | 六点拖拽手柄 | 卡片拖拽排序（第 251 轮） |
| 动作 | `send` / `stop` / `mic` / `plus` / `clip` | 发送 / 停止生成 / 语音 / 「＋」添加 / 附件项 | 输入条、生成中 |
| 动作 | `minus` / `fit` | 缩小 / 适配窗口 | 图片查看器缩放工具条（第 305 轮） |
| 动作 | `shield` / `link` | 本地执行（电脑权限）/ 连接应用 | 输入条「＋」菜单、设置入口 |
| 动作 | `copy` / `download` | 复制 / 下载 | 交付物、代码块 |
| 动作 | `chevron-down` / `chevron-right` / `chevron-left` / `arrow-right` | 展开 / 进入 / 返回 | 列表行、抽屉 |
| 动作 | `sparkles` / `bell` / `calendar` / `folder` | 智能 / 通知 / 日期 / 文件夹 | 各处 |
| 内容 | `file-text` / `image` / `video` / `music` | 文档 / 图片 / 视频 / 音频 | 对话对象卡、内容视图 |
| 内容 | `code` / `table` | 代码 / 表格 | 对话富内容 |
| 驾驶舱/视图 | `layout-grid` / `trend-up` / `target` / `book` | 总览 / 投资 / 追踪 / 经验 | 视图、卡片 |
| 驾驶舱/卡片 | `flag` / `bar-chart` / `clock` / `flame` / `funnel` / `circle-check` / `database` / `link` | 航道 / 指标 / 时间线 / 热点 / 漏斗 / 拍板 / 数据源 / 外链 | 卡头图标圈、模板行 |

## 4. 图标按钮样式基线（可直接抄）

```css
.icon-btn {
  width: 32px; height: 32px;
  display: inline-flex; align-items: center; justify-content: center;
  padding: 0; border: 0; border-radius: 999px;
  background: transparent; color: var(--ark-ink-2);
  transition: background .12s ease, color .12s ease, transform .12s ease;
}
.icon-btn svg { display: block; }
.icon-btn:hover { background: var(--ark-hover); color: var(--ark-ink); }
.icon-btn:active { transform: scale(.9); }
.icon-btn.is-on { background: var(--ark-active); color: var(--ark-ink); }
.icon-btn-primary { background: var(--ark-accent); color: var(--accent-ink); }
```

## 5. 交付前自查

- [ ] 头部/卡片/抽屉里的动作是图标按钮（有 `title` + `aria-label`），不是一排文字胶囊
- [ ] 卡头 / 列表行有语义图标圈，不是空白方块
- [ ] 用的是 `window.__arkIcon(name)`，没有在 feature 里重写 `<svg>` 字符串
- [ ] 图标按钮尺寸 32 / 小号 28；按压 `scale(.9)`；`prefers-reduced-motion` 下无过渡依赖
- [ ] 亮 / 暗两套下图标颜色可读（走 `--ark-ink` / `--ark-ink-2`，不写色值）