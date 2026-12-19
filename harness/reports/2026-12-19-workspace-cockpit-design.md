# 我的工作台 · 自定义驾驶舱：灵活性与扩展性设计

> 第 213 轮 · 设计提案（未改应用代码） · 2026-12-19
> 触发：用户提出「我的工作台可能会涉及很多内容 —— 分析股票、运营公众号、跟着热点新闻（到有结果可能比较久）、总结经验……思考如何做成一个自定义驾驶舱一样的功能，重点看灵活性和扩展性」。
> 遵循：`harness/skills/botark-design/SKILL.md`（Sand 语言八条铁律 + layout.md + components.md + motion.md + checklist.md）。
> 可交互预览：`harness/reports/design/workspace-cockpit-preview.html`（已发布 doubao-html）。
> 关联：第 211 轮 A25 对话富内容阅读体验、第 212 轮 A26 需求台主区化、本地 Coding Agent 外援设计。

---

## 0. 结论（三句）

1. **工作台不是「内容页面的延长」，而是「我的驾驶舱」**：回答四个问题 —— 今天该看什么（注意力）、哪些事在长期推进（航道）、哪几件等我拍板（决策）、做过的事留下了什么（经验）。股票、公众号、热点追踪、学习研究都只是「航道 + 卡片」的组合，**不为每个场景做一套页面**。
2. **灵活性来自三个可组合的原语**：**航道 Track**（长期事项：目标 / 里程碑 / 进展日志 / 下次检查 / 复盘）× **卡片 Widget**（声明式看板格：`type + source + span + views + actions`）× **视图 View**（布局方案 + 卡片子集，如 总览 / 投资 / 内容 / 追踪 / 经验）。用户可以改宽度、隐藏、加卡、装整舱模板；一句话也能让 Bot 帮你搭。
3. **扩展性来自三类注册表 + 一个声明式文件**：`cockpit.json`（v1 schema）描述一切；**卡片类型注册表**（渲染）、**数据源适配器注册表**（脚本 / 工具 / RSS / API / 手动 / 某 Bot 输出）、**卡片动作注册表**（交给 Bot / 记进展 / 催一次 / 写复盘 / 看全部）。Bot 通过 `cockpit.*` 工具写回，**驾驶舱随做事自动长出来**；原「内容工作台（今天/稿子/草稿箱）」不推倒，收成「内容」视图里的预置航道与卡片。

---

## 1. 现状盘点（为什么要升级）

| 现状 | 位置 | 对多场景的不适配 |
| --- | --- | --- |
| 工作台 = 「内容工作台 · 今天 / 稿子 / 草稿箱」 | `hosts/desktop/features/content_studio.js`（三屏：今天主 CTA + 4 个内容数字 + 快速写稿 + 账号健康 + 产物 gallery） | 信息结构写死在「稿子」上：股票、热点追踪、经验沉淀没有位置；新增场景只能再做一屏 |
| 卡片/数据来自内容流水线专用接口（`state.inv.items` 等） | `content_studio.js` 438 行起 | 没有通用的「数据源」概念，别处数据接不进来 |
| 「长期事项」无模型 | — | 热点追踪要做 3–14 天、复盘要连续 20 天：「进行中」一个状态装不下「等什么、下次什么时候看、现在积了几分」 |
| 入口层级 | 顶栏 `#app-rail-studio`「内容工作台 · 今天 / 稿子 / 草稿箱」 | 只是内容视角；用户口中的「我的工作台」应能承载多领域 |

**结论**：保留内容工作台全部能力与数据（同源，不新增接口），外层换成通用驾驶舱壳（视图 + bento 网格 + 注册表），内容三屏收成「内容」视图的预置卡片。

---

## 2. 三个原语（信息架构）

### 2.1 航道 Track —— 「到有结果可能要很久」的事

| 字段 | 说明 | 例（AI 热点追踪） |
| --- | --- | --- |
| `id / title / icon / domain` | 标识与领域 | `track-ai-embodied` · AI 热点追踪 · 科技 |
| `goal` | 一句话：做到什么程度算有结果 | 跟到可写成稿的明确结果（新品/融资/政策），最长 14 天 |
| `status` | `active 追踪中` / `watching 等待观察` / `decided 已出结果` / `paused 暂停` | watching |
| `milestones[]` | 3–5 个节点：done / now / todo | 立项 ▸ 持续观察 ▸ 信号确认 ▸ 出结论 |
| `logs[]` | 进展日志：时间 + 一句话 + 证据链接（来自对话/需求台/Bot 写入） | 今天 19:40 3 家公司发布量产计划… |
| `next_check` | 下次检查时间 + 触发条件 | 明天 08:30；或「价格 < x」「热词出现」 |
| `budget` | 时间/次数上限（防无限追） | 14 天或 12 次巡检 |
| `retro` | 结束时的复盘草稿（结论、教训、引用经验） | 待生成 |

规则：**一次只允许一条航道 `now`**；`watching` 必须带 `next_check`，不允许无主等待；结束 → 自动起草 `retro` 草稿 → 人确认后进经验库。

### 2.2 卡片 Widget —— 驾驶舱的格子

```jsonc
{
  "id": "w-watch", "type": "watchlist", "title": "自选行情",
  "span": 4,                       // 4=1/3, 6=1/2, 8=2/3, 12=全宽（12 列）
  "views": ["all", "invest"],      // 出现在哪些视图
  "trackId": "track-stock",        // 可选：挂在某条航道下
  "source": { "kind": "script", "ref": "quotes", "schedule": "*/5 * * * *", "ttl": 300 },
  "actions": ["refresh", "hand-to-bot", "open-detail"]
}
```

**内置 10 种卡片类型**（预览页「加卡片」抽屉全部可见）：

| 类型 | 用途 | 对应你的场景 |
| --- | --- | --- |
| `track` 航道进展 | 目标 + 里程碑 + 最近 2 条日志 + 下次检查 + 动作 | 热点追踪、A股复盘、任何长期事 |
| `metric` 指标磁贴 | 2–3 个数字（`bg-sunken` 圆角 12，数字 16/600） | 通用 KPI |
| `timeline` 时间线 | 一条航道的完整进展 | 追踪详情内联版 |
| `watchlist` 自选行情 | 名称/代码 + 价格 + 涨跌（ok/danger 10% 底） | 分析股票（附「仅记录，不构成投资建议」一行） |
| `heat` 热点追踪 | 热度、相关词、新信号 + 关键词 chips | 跟热点新闻 |
| `ops-funnel` 运营漏斗 | 磁贴 + 步骤流（选题→写稿→审稿→草稿箱→发布→回填） | 运营公众号 |
| `decide` 待我拍板 | 只收「不点头就不会继续」的事，每行一个动作 | 发稿确认、复盘确认 |
| `learn` 经验笔记 | 一句话 + 标签 + 来源航道 | 总结经验 |
| `sources` 数据源健康 | 每个源：就绪 / 延迟 / 失败 + 上次时间 | 可靠性 |
| `link` 外链 / `custom` 自定义图表 | 素材入口；脚本或表格出小图 | 扩展 |

### 2.3 视图 View —— 一个驾驶舱

- `views[]`：`{ id, name, icon, cards: [{widgetId, span}] }`；顶部胶囊段控切换（总览 / 投资 / 内容 / 追踪 / 经验）。
- **整舱模板**：股票复盘 / 热点追踪 / 公众号运营 / 学习研究（一键建视图 + 预置卡片 + 预置航道 + 预置数据源绑定）。
- 视图是「看的方式」，不是「另一套数据」：同一张卡可出现在多个视图，宽度可各自覆盖。

---

## 3. 灵活性设计（用户侧能改什么）

| 维度 | 交互 | 约束 |
| --- | --- | --- |
| 改布局 | 顶栏「编辑布局」→ 卡片虚线边 + 右上「宽 1/3→1/2→2/3→全宽」循环 + 「隐藏」→「完成」保存 | 12 列 bento，`span ∈ {4,6,8,12}`；<1100 退 6 列（4/6/8 合一），<760 单列 |
| 加卡片 | 顶栏「＋ 加卡片」或空态 CTA → 右侧 340 抽屉：10 种模板 + 4 个整舱模板；一键加入当前视图 | 新卡默认带一句话数据源说明；未绑定源显示诚实态 |
| 多视图 | 顶栏胶囊段控；视图改名/新建/复制/删除放「…」 | 5 个以内不进滚动 |
| 改内容 | 卡片 `…`：改宽度 / 配置数据源 / 隐藏 / 复制到其他视图 | 危险操作（删航道、删视图）二次确认，胶囊 danger 变体 |
| 统一入口 | 顶部「一句话交给 Bot」+ 快捷胶囊（新建航道 / 盘后复盘 / 追热点 / 记经验） | 内核 Bot 决定：记经验、建航道、加卡、刷新某卡；不在驾驶舱里另起一套聊天 |
| 密度与响应 | 卡间距 12、卡内 14、标题 13.5/600；窄窗自动单列 | 遵循 layout.md 间距阶梯，不新造字号 |

---

## 4. 扩展性设计（加新能力不改壳）

```
cockpit.json (v1)
 ├─ views[]                                    ← 布局层
 ├─ widgets[] ── type ─────► WidgetRegistry   ← 渲染层：ui.registerWidget(type, {render, edit, empty})
 │               source ───► SourceRegistry   ← 数据层：registerSource(kind, {fetch, validate, schedule})
 │               actions ──► ActionRegistry   ← 动作层：registerAction(name, {label, run, confirm?})
 ├─ tracks[]  (goal / milestones / logs / next_check / retro)
 └─ retros[]  (经验库条目：text / tags / trackId / confirmed)
```

1. **声明式**：整页内容都在 `cockpit.json`（`data/desktop/cockpit.json`，v1：`{version, views, widgets, tracks, retros}`），可导出、可导入、可由 Bot 生成；schema 带 `version`，迁移脚本单向。
2. **卡片类型注册表**：新增一种卡 = 注册 `{type, defaultSize, render(widget, data), sample}`，不改驾驶舱壳与其它卡；第三方视图/图表渲染器（如轻量 dashboard 库）以 `custom` 卡挂进来，不新开页面。
3. **数据源适配器注册表**：`kind ∈ {studio, script, tool, rss, api, manual, bot-output}`；每个源有 `schedule`（cron 或「打开时刷新」）、`ttl`、`lastRun`、`lastError`；拉取在 **主进程** 调度（`hosts/desktop/ipc/cockpit.js`，异步 IPC，不加 sync）；拉取失败只在卡片角上显小黄点 + 详情里说人话，不整页崩。
4. **动作注册表**：卡片动作统一为「交给 Bot / 记进展 / 催一次 / 写复盘 / 刷新 / 看全部」；「交给 Bot」把卡片上下文（标题、航道、最近日志）包成一次委托进对话，结果再写回同一张卡 —— 闭环落在已有对话 + 需求台上。
5. **Bot 工具**：`cockpit.upsertTrack` / `appendLog` / `setNextCheck` / `finishTrack`（草稿复盘）/ `upsertWidget` / `refreshSource`；权限走现有审批规则（写入 `cockpit.json` 属于用户数据，需确认一次或按「总是允许此类」）。
6. **与内容工作台关系（渐进）**：`studio` 源直接读现有 inventory（稿子/草稿箱/已发/阅读样本）；原「今天/稿子/草稿箱」三屏 → 「内容」视图的 `ops-funnel` + `decide` + 产物 gallery；旧入口 `#app-rail-studio` 保留并打开驾驶舱「内容」视图。
7. **与本地 Agent（第 212 轮）关系**：航道可由本地 Agent Bot 推进（如跑回测脚本、写热点摘要），其改动/证据作为航道日志与交付物卡进入驾驶舱 —— 驾驶舱是「结果看板」，不是执行器。
8. **模板包**：`cockpits/<id>/manifest.json`（视图 + 卡片 + 航道 + 源绑定 + 提示词）可放模板市场，一键装入；导出只读快照（HTML/飞书文档）用于分享。

---

## 5. 界面规格（Sand）

| 区域 | 规格 |
| --- | --- |
| 顶栏 52px | 左：标题「工作台」15/600；中：视图段控（胶囊槽 `bg-hover` p2，选中块 surface + float 阴影）；右：刷新圆图标钮 32 + 「编辑布局」ghost 胶囊 + 「＋ 加卡片」主胶囊（h32 sm） |
| 内容列 | `max-width:1080px`，padding 20，块间距 20（问候 / 快速委托 / 网格 / 说明） |
| 问候 | h2 20/600 + 一行 13 muted；右侧事实胶囊（`bg-sunken` h28 11–12px：3 条航道在跑 / 1 个数据源延迟 / 2 件待拍板） |
| 快速委托 | r16 卡 + 14 内边距；输入示意 h36 r10 `bg-sunken` + 主胶囊「交给 Bot」；下方快捷胶囊（`accent-soft` 底 `accent-ink`） |
| 网格 | 12 列 gap 12；卡片 r16 hairline surface shadow-soft，padding 14，列向 gap 10 |
| 卡头 | 24 图标块（r8 `bg-sunken`）+ 标题 13.5/600 + 状态徽章 h20（`dot 6 + 文案`）+ `…` 26 圆钮 |
| 航道卡 | 目标 12 muted → 里程碑行（8px 点 + 11px 标签，done=ok / now=accent + 12% 环 / todo=线色；节点间 2px 线）→ 最近进展（时间列 44 宽 11.5 faint + 正文 12.5）→ 底行「下次检查」+ 胶囊动作 |
| 行情卡 | 行：名称 12.5/500 + 代码 11 faint ／ 价格 13/600 右对齐 ／ 涨跌灰底胶囊（ok/danger 10%） |
| 运营卡 | 三格磁贴（`bg-sunken` r12，数字 16/600）+ 步骤流（h≈20 胶囊 11px：done=ok 10%，now=accent-soft，todo=sunken）+ 细线连接 |
| 经验卡 | 每条 `bg-sunken` r12 p8/10：一句话 12.5/19 + 标签胶囊 + 来源 11 muted |
| 添加抽屉 | 右侧 340px，`transform` 420ms spring；项：30 图标块 + 标题 13/500 + 说明 11.5 muted + `＋` accent |
| 详情抽屉 | 右侧 360px；分节小标 11 faint + `1px --line` r12 盒；进展行同航道卡 |
| 动效 | 抽屉/添加面板 `0.42s ease-spring-shape`；按压缩放 .96/.9；hover 120ms；`prefers-reduced-motion` 全关 |
| 三语 | 新增键示例：`wbTitle`、`wbViewAll/Invest/Content/Track/Learn`、`wbEditLayout`、`wbAddCard`、`wbEditDone`、`wbSpan`、`wbHideCard`、`wbTrackNextCheck`、`wbHandToBot`、`wbAddLog`、`wbDecideTitle`、`wbLearnTitle`、`wbSourcesTitle`、`wbNoCards`、`wbAddCardCta`、`wbTemplate*`；英文无中文；`prove_copy_contract` 守护 |

**状态矩阵**：

| 状态 | 表现 |
| --- | --- |
| 空视图 | 虚线卡 r16 p40 居中：标题 13.5/500 + 说明 12 muted + 主胶囊「＋ 加卡片」 |
| 首次使用 | 3–4 个整舱模板卡（股票复盘 / 热点追踪 / 公众号运营 / 从空白开始） |
| 数据源延迟/失败 | 卡片角上 6px warn 点 + 底部文字「延迟 · 2 小时前」；点开详情说人话 + 「重试」；页面其它卡不受影响 |
| 加载中 | 卡片骨架（与 A25 一致的 shimmer，不闪整页） |
| 未绑定源 | 卡片内单行空态 + 「选择数据源」胶囊 |
| 航道长周期 | `watching 等待观察` + 「下次检查 明天 09:35」+ 已追踪天数；超过 budget 提「结束并写复盘」 |
| 编辑态 | 卡片虚线边 + 「宽 / 隐藏」；顶栏主按钮变「完成」 |
| 受限（写入用户数据） | Bot 写回驾驶舱前在对话里给确认卡：改了什么、写哪个文件；拒绝则不落盘 |

---

## 6. 数据与架构落点

| 层 | 落点 | 说明 |
| --- | --- | --- |
| 数据文件 | `data/desktop/cockpit.json`（v1） | `{version:1, views, widgets, tracks, retros}`；读写全在主进程 |
| 主进程 IPC | `hosts/desktop/ipc/cockpit.js`（新） | `read / upsertWidget / removeWidget / upsertTrack / appendLog / finishTrack / refreshSource / runTemplate`；异步；源调度 + ttl + 失败记录 |
| 渲染层 | `hosts/desktop/features/cockpit.js/.css`（新，独立 feature） | 网格渲染 + 三段注册表（widget/source/action）+ 编辑态 + 抽屉；**不改/不增长 `app_main.js`** |
| 挂载 | `features/index.js` 注册；`index.html` 加 link；`#app-rail-studio` 打开驾驶舱 | 原 `content_studio.js` 的 inventory 渲染抽为 `studio` 源与 `ops-funnel` 卡适配器 |
| 内核工具 | `cockpit.*`（计划在 MoonBit 工具表 / 宿主工具路由新增） | 写入走现有 effect gate / 审批 |
| 测试 | `scripts/prove_cockpit.js`（新） | schema 校验、12 列 span 规则、注册表可扩展（注入假 widget/source）、空态/失败态、三语键、不增长 `app_main` |

---

## 7. 分阶段落地与验收

| 阶段 | 范围 | 验收 |
| --- | --- | --- |
| **Phase 0（1 轮）** | 驾驶舱壳 + `cockpit.json` v1 + 段控五视图 + 6 种卡（track / decide / watchlist / ops-funnel / learn / sources）+ 编辑布局（宽/隐藏）+ 添加抽屉（10 模板）+ 三语 + 空态 + 整舱模板（反映射到现有内容 inventory） | `audit_style` 0；`prove_cockpit` PASS；CDP 亮/暗/英文 + 改宽/隐藏/加卡/切视图截图；gate 不新增红；旧「内容工作台」能力在内容视图可达 |
| **Phase 1** | SourceRegistry + 主进程调度（schedule/ttl/lastRun/lastError）+ 真实源：`studio`（只读）、`manual`（手写复盘/经验）、`script` 示例（自选行情 JSON / 新闻 RSS 摘要）+ 详情抽屉 + 数据源健康卡真实态 | 断网/失败卡片诚实态；刷新按钮生效；不阻塞主线程；`prove_cockpit` 覆盖 |
| **Phase 2** | `cockpit.*` Bot 工具 + 「交给 Bot」动作闭环（卡片上下文进对话 → 结果写回日志/卡片）+ 巡检 triggers（时间 / 价格阈值 / 关键词）+ 结束航道自动起草复盘 → 经验库 + 经验被下次委托引用 | 端到端：一句话建航道 → Bot 写 2 条日志 → 触发下一次检查 → 结束出复盘草稿 → 人确认入库；写回有确认卡 |
| **Phase 3** | 模板包导入导出（`cockpits/<id>/manifest.json`）+ 模板市场入口 + 只读快照分享 + 与本地 Agent Bot 分工（实现/复核写回证据卡）+ 移动端只读查看 | 模板可导入即用；导出快照无外部资源；不新增同步 IPC |

---

## 8. 不做与风险

- **不做**：通用 BI 拖拽画布（自由坐标、公式编辑器、几十种图表）—— 只做「12 列 bento + 10 种注册卡片」；不为股票做交易/下单/荐股（只记录与复盘，明确免责声明一行）；不让驾驶舱自己循环跑任务（推进仍由对话/需求台/指挥台 + 可选本地 Agent 执行）；不做仪表盘式的全屏大数字炫技；不把内容工作台数据推倒重迁。
- **风险**：多源调度失败噪声 → 健康卡 + 不打断；`cockpit.json` 写坏 → 原子写 + 备份 + 坏文件回退空态并保留原文件；Bot 刷屏写日志 → 每航道每轮最多 1 条合并写入 + 审批；三语与文案膨胀 → 词表集中 + `prove_copy_contract`；屏幕小时格子太碎 → 断点退化单列。

---

## 9. 参考

- BotArk 设计规范：`harness/skills/botark-design/{SKILL.md,references/layout.md,references/components.md,references/motion.md,references/checklist.md}`；`assets/sand-tokens.css`
- 现有实现：`hosts/desktop/features/content_studio.js`、`hosts/desktop/features/botark_studio.css`、`hosts/desktop/index.html`（`#app-rail-studio`）
- 可交互预览：`harness/reports/design/workspace-cockpit-preview.html`（亮/暗、标注、切换视图、编辑布局改宽/隐藏、加卡片抽屉、航道详情抽屉、添加后可见、重置）