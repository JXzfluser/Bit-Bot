# 工作台·内容板块 × AIHOT 融合方案

> 2026-12-20（第 260 轮）。
> 关联：[`ai-blogger-loop.md`](ai-blogger-loop.md)（B4：AI 热点无源）、
> `hosts/shared/hot_events.js`、`hosts/shared/cockpit_sources.js`、`hosts/shared/cockpit_store.js`、
> `hosts/desktop/features/cockpit.js`、`scripts/prove_hot_events.js`
> 参考实现：<https://github.com/KKKKhazix/AIHOT>（MIT 代码，线上 `aihot.news`）

---

## 0. 一句话结论

**借 AIHOT 的「事件热度 + 热点信号」算法，不搬它的引擎。**

AIHOT 是一套需要 Node 24 + Fastify + PostgreSQL + pg-boss + Docker Compose 的服务端系统，桌面端内嵌它既跑不动也不划算；真正对 BitBot 有用的是它已经把「多源报道同一件事 → 按热度排序 → 标趋势/徽章」的口径验证清楚了。本轮把这套口径收成一个零依赖纯模块 `hosts/shared/hot_events.js`，挂成驾驶舱的第三个数据源 `hot`，在「工作台 · 内容」视图里落一张 **AI 热点** 卡（`w-aihot`，`heat` 卡类型），补上 AI 博主闭环里「信号段没有 AI 热点源」的 B4 断点第一步。

---

## 1. AIHOT 的实现拆解（读源码后的结论）

| 段 | AIHOT 怎么做的 | 对 BitBot 的取舍 |
| --- | --- | --- |
| 采集 | 六种信源（RSS / 网页列表 / JSON / X / 外部推送 / 公众号），分 T1、T1.5、T2 三级 | **不搬**：桌面端不做爬虫与调度；本轮只定义 `events.json` 输入契约，采集适配放 261 轮 |
| 预筛 + 双评分 | 0–100 两次独立打分取平均，按分级门槛（T1 ≥ 60 / T1.5 ≥ 65 / T2 ≥ 76）决定是否可当「编辑精选来源」 | **只留字段**：参与者保留 `tier` 与 `kind: "editorial" | "signal"`，门槛判断留给采集侧 |
| 事件聚簇 | 向量 + 模型判断「同一件事 / 后续 / 两件事」 | **不搬**：聚类发生在采集侧，进 `events.json` 的已经是「一个事件 + 多个参与者」 |
| 热度与热榜 | `heat-v1-48h-halflife24h`：48 小时窗口、24 小时半衰期、每独立来源只算一次、入榜需 ≥ 2 个独立来源且 ≥ 1 个编辑来源；趋势对比 6 小时前；徽章 `surge / new / rising` | **照搬口径**，落地为 `hot_events.js` 纯函数 |
| 日报 / 周报 / 月报 | 每天 08:00 规则编排、不调模型；周月报由日报汇编 | 放 263 轮：先在内容视图出一张摘要卡，不新建编排器 |

**许可边界（写死）**：AIHOT 代码 MIT，条款允许个人非商业 / 公益 / 组织内部免费；面向外部商业产品、代理或再分发须书面授权，且不得使用 AIHOT 名字与 Logo。因此 BitBot 的融合方式只能是「口径参考 + 自实现」，**不默认绑定 `aihot.news` 的任何接口或数据**；如用户日后自行接入其开放 API（`/api/v1/agent`，匿名 GET、每 IP 每小时 150 次），属于用户自担合规的采集适配，产品默认不开启。（第 286 轮经用户确认，仅在其本机数据根 `data/wechat-mp/hot/sources.json` 自行配置 `https://aihot.news/api/v1/hot-topics`；仓库与默认种子仍不内置任何第三方源。）

---

## 2. 本轮（260）落地内容

### 2.1 纯模块 `hosts/shared/hot_events.js`（零 require、不联网、不写盘）

常量：`HEAT_WINDOW_HOURS = 48`、`HALF_LIFE_HOURS = 24`、`MIN_PARTICIPANTS = 2`、`MIN_EDITORIAL = 1`、`TREND_LOOKBACK_HOURS = 6`、`HOT_RULE_VERSION = "heat-v1-48h-halflife24h"`。

| 函数 | 口径 |
| --- | --- |
| `normalizeEvent(raw)` | 缺标题返回 `null`；参与者丢缺 `source` / 坏时间项；`publishedAt` 别名可用；`name` 回落 `source` |
| `activeSources(parts, atMs)` | 48 小时窗口内、每个独立来源只取**最新一条**（重复抓取不多算）；同刻 `editorial` 优先 `signal` |
| `heatAt(parts, atMs)` | `Σ 0.5 ^ (age_h / 24)`；窗口外与未来时间不计 |
| `heatIndex(heat)` | `round(heat * 100) / 10`，展示量表 = `heat × 10`（一位小数） |
| `trendOf(parts, atMs)` | 与 6 小时前各用各的 48 小时窗口比：之前为 0 → `new`；涨 > 10% → `up`；跌 > 10% → `down`；否则 `flat` |
| `badgesOf(parts, atMs)` | `surge`：近 6 小时 ≥ 3 个来源且占在窗来源过半；`new`：首次报道 < 6 小时；`rising`：非 surge 且涨幅 > 15% |
| `rankHot(events, atMs, {limit})` | 只留「≥ 2 个独立来源且 ≥ 1 个编辑来源」且窗内有来源的事件；按热度降序、并列看最近报道时间、再按 id；返回 `{rule, at, window_hours, half_life_hours, min_participants, candidates, entries[]}` |

### 2.2 数据源 `hot`（`hosts/shared/cockpit_sources.js`）

- 文件：`<dataRoot>/wechat-mp/hot/events.json`，接受裸数组或 `{ "events": [...] }`。
- 四态都诚实，错误文案说人话、不回显路径：

| 情况 | 返回 |
| --- | --- |
| 没有文件 | `ok:true, state:"warn"` + 「还没有热点数据；接入一个热点源后，这里会按热度列出」 |
| 空数组 / 窗口里没有成形事件 | `ok:true, state:"warn"` + 「热点窗口里还没有成形的事件（同一件事至少 2 个独立来源报道）」 |
| 坏 JSON | `ok:false, state:"fail"` |
| 有成形事件 | `ok:true, state:"ok"` + `entries`（前 20 条）+ `counts:{events, qualified}` |

### 2.3 输入契约（采集侧只需要产出这个）

```json
{
  "events": [
    {
      "id": "gpt-next-launch",
      "title": "某模型发布",
      "url": "https://example.com/story",
      "participants": [
        { "source": "量子位", "publishedAt": "2026-12-20T08:00:00Z", "kind": "editorial", "tier": "T1" },
        { "source": "机器之心", "publishedAt": "2026-12-20T09:10:00Z", "kind": "signal", "tier": "T1_5" }
      ]
    }
  ]
}
```

- `id` 可省，缺省回落 `url` 再回落标题；`kind` 缺省按 `editorial`；`tier` 仅留痕不参与本轮计算。
- 「同一件事」由采集侧完成聚簇后写进同一个 `participants` 数组；BitBot 不猜。

### 2.4 驾驶舱接线

- `cockpit_store.js`：`WIDGET_SOURCE_KINDS` 加 `hot`；默认种子 10 卡，内容视图 `order = w-ops, w-decide, w-metric, w-aihot, w-learn, w-sources`——先看生产指标，再看 AI 热点，再回选题学习与数据源；`w-aihot` 只进 `content` 视图、宽 4；「热点追踪」整舱模板的 `heat` 卡改接 `hot` 源；新增 `isSceneSeed251` 指纹让既有 9 卡场景种子首次读取时升级出 AI 热点卡，**用户动过顺序/卡片的舱不覆盖**。
- `cockpit.js`：`HOT_TYPES = ["heat"]`；`hotModel(w)` 读 `hot` 快照前 6 条 → 三列（事件 / 热度 / 来源数 · 趋势）；`renderHeat` 吃 `ctx.model`（手动 `heat` 卡无 model 时照旧读 `w.items`）；`hot` 源没读数时走诚实空态（`cp-src-err` / `cp-empty-line`），底部有源脚注，点开详情出标题 / 热度 / 来源 · 趋势 · 链接三行。
- `i18n_dict.js`：三语 8 键（`wbSrcHot`、`wbHotEmpty`、`wbHotHeat`、`wbHotSources`、`wbHotTrendNew/Up/Down/Flat`），en 无中文，zh-TW 用繁体。
- 未改 CSS：复用既有 `.cp-heat-row` / `.cp-empty-line` / `.cp-src-err` 等类，`audit_style` 0 违规。

### 2.5 采集适配（第 261 轮）：源 → events.json

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/shared/hot_collect.js` | `readSources / addSource / removeSource` 管 `<dataRoot>/wechat-mp/hot/sources.json`（`{schema, sources:[{name,url,kind?,tier?}]}`，缺文件 `no_sources`、坏 JSON / 无合法源 `bad_config`）；`parseHotPayload` 吃 RSS 2.0 / Atom（复用 `feed_ingest.parseFeedItems`）与 JSON（数组 / `{items:[…]}` / `{events:[…]}` 预聚簇）；`clusterItems` **确定性归并**（同归一化标题，或条目自带 `event` 键 → 同一事件）；`mergeEvents` 与既有 `events.json` 合并（同事件 id 合参与者、48h 窗口外丢、同 source 同刻 editorial 优先）；`collectHot` 逐源抓取 + 记健康度 + 原子写盘，全部失败不覆盖旧文件 |
| 归并口径（诚实） | 只做确定性归并：同归一化标题（全角转半角、小写、去空白标点）或 JSON 源自带 `event` 分组键。语义聚簇（模型判断「同一件事 / 后续 / 两件事」）不做，宁可少归不误归；缺发布时间的条目按抓取时间记，未来时间钳到抓取时间 |
| 写盘形状 | `{schema:"bitbot.hot.events/v1", updated_at, sources:[{name,ok,count,error}], events:[…]}` —— 第 260 轮 `cockpit_sources.collectHot` 直接读 `events` |
| CLI | `node scripts/hot.js add --name 量子位 --url <RSS/JSON> [--kind signal] [--tier T1]`；`sources`；`remove --name`；`collect [--dry-run] [--json]`；`top [--limit 10]` |
| IPC / 运行时 | `bitbot:cockpit:hotCollect`（`ipc/cockpit.js`）+ 运行时方法 `cockpit.hotCollect`（`cockpit_methods.js`）+ preload `cockpitHotCollect`；与 `cockpit.read/save` 同一套 async 通道 |
| 卡片抓取条 | AI 热点卡底部多一枚 ghost 胶囊「抓取热点」+ 一行结果人话（已抓到 n 个事件、m 个成形 / 哪个源失败）；点它才联网，平时读盘零请求；文案三语 7 键（`wbHotFetch* / wbHotNoSources / wbHotBadConfig / wbHotFetchFail`） |

---

### 2.6 事件 → 选题池（第 262 轮）：热榜条目一键入池

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/shared/wechat_insight.js` | `hotRanked(nowMs, limit)` 读 `<dataRoot>/wechat-mp/hot/events.json`，复用 `hot_events.rankHot` 出成形热榜；`hotToCandidate(e)` 折选题候选：题面=事件标题、`kind` 留空（类型由人拍板，不替人归类）、`evidence` 指回来源链接（无链接指回 `events.json#事件 id`）、`heat` 记展示热度、`hot` 留快照（来源名 / 来源数 / 趋势 / 徽章 / 最近报道时间）；`hotCandidates()` 取前 5 |
| `planNext` 候选顺序 | 池内 orphan → 复盘回流 retro → **热点 hot** → 缺口题 gap；`persist:true` 写回 `topics.json` 时热点候选带 `heat` / `hot` 快照，标题归一化去重、幂等 |
| `addHotTopic({id|title})` | 单条入池：先按 id 精确、再按归一化标题在热榜匹配；池内（或已立稿）已有同标题 → `{ok:true, added:false, reason:"dup"}`；热榜找不到 → `{ok:false, code:"not_found"}`；缺参 → `code:"missing"`；只入池不立稿、不改状态 |
| IPC / CLI | `bitbot:wx:run` 新增 `hotTopic` action（`ipc/wx.js`，与 `plan/retro` 同一通道）；CLI `wx.js hotadd --id <event-id>`（`--title` 按标题匹配）；preload 桥表补 `bitbot:wx:run → wechat.topics.add` 账本条目；`prove_runtime_parity` BINDINGS 同步登记 |
| 卡片按钮 | AI 热点卡每条热榜条目行尾一枚 28px 幽灵图标钮（`plus`，复用 `.cp-icon-btn-sm`，无新增 CSS）；点一下走 `wx.run({action:"hotTopic"})`；结果写进热点卡结果行（已加入 / 池里已有 / 没加上稍后再试）；手动 heat 卡没有事件 id，不出现这个钮；文案三语 4 键（`wbHotAddTopic / wbHotAdded / wbHotAddDup / wbHotAddFail`） |

---

### 2.7 今日 AI 热点摘要（第 263 轮）：内容视图的确定性摘要块

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/shared/hot_events.js` `digestHot(entries)` | 纯函数，只数事实、不写观点、不读时钟、不联网：入参是 `rankHot(...).entries`（已按热度降序），返回 `{count, lead, trends}`——`count` 成形事件数；`lead` 最热那一条快照 `{id,title,heat,participants,trend}`（没成形事件为 `null`）；`trends` 趋势分布 `{new,up,down,flat}`（四项之和恒等 `count`）。缺标题的条目不进摘要，未知趋势记 `flat`；不改入参 |
| `hosts/shared/cockpit_sources.js` `collectHot` | 快照 `data` 增两字段：`digest: digestHot(entries)`（空态也给 `{count:0, lead:null, trends:{…0}}`）与 `window_hours`（摘要句的「近 {h} 小时」读快照，不写死） |
| `hosts/desktop/features/cockpit.js` `hotDigest(d)` | 只把快照里算好的事实折成句子（不调模型、不发请求、不拼中文）：`asOf` = 快照时间（`fmtClock`）；`lead` 句 = `wbHotDigestLead` 填 `{h,n,title,heat,src,trend}`（趋势词复用既有 `wbHotTrend*`）；`moves` = 只列非零的趋势项（新进榜 / 上升 / 回落，`·` 连接）；`d.digest` 缺 / `count` 0 / 缺 `lead` → `null` |
| 卡片渲染 `renderHotDigest(body, dg)` | 放在 `w-aihot`（及任何接 `hot` 源的 `heat` 卡）列表**上方**：标题行「今日 AI 热点摘要 · 截至 HH:MM」+ 主句 + 趋势行（可空）+ 脚注「只按来源数和时间衰减算，不调模型；先核对原文再动笔」。`renderHeat` 先走空态 `return` 再出摘要 → **有数据才出、无数据不占位**；手动 `heat` 卡没 model，不出摘要 |
| 样式 `cockpit.css` | 新增 `.cp-hot-digest` 组 6 条规则：只用 `var(--ark-ink*)` / `var(--ark-hairline)` token，底部一根 hairline 分隔，无底块填色、无裸色值；`audit_style` 0 违规 |
| 文案 `i18n_dict.js` | 三语 7 键：`wbHotDigestTitle / wbHotDigestAsOf / wbHotDigestLead / wbHotDigestNew / wbHotDigestUp / wbHotDigestDown / wbHotDigestNote`；en 无中文、zh-TW 繁体 |
| 版本 | `index.html`：`cockpit.css?v=20261230b`、`features/index.js?v=20261230c`（同步 `prove_hot_collect` HC-12 / `prove_llm_gateway` G-15 / `prove_space_sync_ui` SU-11） |

**为什么不新建 `text` 卡**：`WIDGET_TYPES` 没有 `text` 类型，新加一种卡就要动默认种子 / 种子指纹 / 加卡抽屉 / 编辑表单，而「无数据不占位」对一张常驻卡反而不成立（卡位永远在）；折进已有 `heat` 卡的摘要块，无数据时整块不渲染，与「有数据才出、无数据不占位」逐字对齐。

### 2.8 自定义布局下的「AI 热点」卡加回入口（第 285 轮）

背景：第 260 轮把 `w-aihot` 放进默认种子，但种子升级指纹 `isSceneSeed251` 只对「完全没动过」的舱生效；用户自定义过的驾驶舱（含股票卡等）不会自动插入 `w-aihot`。而「加卡片」抽屉里只有手动「热点追踪」模板（`{type:"heat", key:"wbTplHeat"}`），`addTemplate` 只认 registry、其余一律落 `manual`，`hotCapable = kind === "hot"` 永远不成立——自定义布局下没有任何入口能把 AI 热点卡加回来。

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/desktop/features/cockpit.js` `TEMPLATES` | 增 `{ type: "heat", key: "wbTplAihot", source: "hot" }`（紧随手动「热点追踪」），抽屉多一行「AI 热点」模板 |
| `addTemplate(tpl)` | 抽屉模板行改传整条模板；`addTemplate` 兼容旧字符串调用，按 `def.source === "registry" \|\| def.source === "hot"` 落源，默认 `manual`；新卡 `views:[state.view]`、新 id `w-heat-<ts>`，只追加到当前视图、不动用户已排好的其他卡 |
| `renderCard` 标题 | `srcKind(w)==="hot" && w.type==="heat"` 派生 `T("wbTplAihot")`（种子 `w-aihot` 与手动加的 AI 热点卡同名；手动 heat 卡仍是「热点追踪」）；不存本地化 title，切语言仍对 |
| `hosts/desktop/i18n_dict.js` | 三语 1 键 `wbTplAihot`（`AI 热点` / `AI 熱點` / `AI hot topics`）；`index.html` `features/index.js?v=20261221a`（同步 9 个门禁版本串） |
| 门禁 | `prove_cockpit` 新增 C-23 共 12 条（静态契约 + 抽 `addTemplate` 沙箱真跑四路落源）；`prove_cockpit` 164/0、`gate --all` 101/101、`verify_ui` 4/4（AH-05 既有红） |

使用路径：工作台 → 「内容」（或任意视图）→ 编辑布局 → 加卡片 → 「AI 热点」。有数据仍须用户自配热点源（`node scripts/hot.js add …` 后点「抓取热点」），不默认绑定 `aihot.news`。


### 2.9 接入 AI 热点源第一版：AIHOT 预聚簇 JSON + gzip 响应（第 286 轮）

背景：第 285 轮把「AI 热点」卡加回了自定义布局，但卡片需要至少 2 个独立来源才能进榜（`rankHot` 门槛），普通 RSS 源只归一化标题、跨媒体几乎不会撞成同一事件，配一堆 RSS 也出不了榜。AIHOT 开放接口 `https://aihot.news/api/v1/hot-topics`（说明见 `https://aihot.news/api/v1/agent`，机器可读 `https://aihot.news/openapi-v1.json`）返回自带多源聚簇的热点条目 JSON：`{items:[{title, sourceNames:[…], latestAt, links:{original,story,aihot}, storyPublicId, sourceCount, …}]}`，且**必须带 `Accept-Encoding` 压缩头（否则 406）**。故本轮在采集层做两处通用适配，不写死 AIHOT：

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/shared/feed_ingest.js` `httpGetText` | 请求头加 `Accept-Encoding: gzip`；响应带 `Content-Encoding: gzip` 时 `zlib.gunzipSync` 解压，坏流返回 `{ok:false, error:"bad_gzip"}`（其余调用方不受影响） |
| `hosts/shared/hot_collect.js` `itemsFromJson` | 识别「预聚簇热点条目」形状：`items[]` 每项带非空 `sourceNames` 数组；把一条展开成 `sourceNames` 去重后的多个参与者（同 `at=latestAt`、`event=storyPublicId||id||title`、`url=links.original||links.story||links.aihot||it.url`、`kind/tier` 沿用源配置），普通 `{items:[{title,url}]}` 源不受影响 |
| 归并口径 | 不放宽 `rankHot` 门槛：同一事件自带 ≥2 个独立来源即自然过线，单源条目不进榜但留档；不做「AI 判断相关度」 |
| 用户侧接入（非默认） | `node scripts/hot.js add --root "<用户数据根>" --name "AIHOT 热榜" --url "https://aihot.news/api/v1/hot-topics" --tier T1` → `collect --root …`。本机实测：20 个参与者 → 10 个事件 → 4 条入榜（Top1「Anthropic限制Claude用于LLM预训练研究」4 源 heat 34.3）。**不加 `--kind signal`**（signal 源不参与 editorial 门槛）；条款：个人非商业/公益/组织内部免费，对外商业需书面授权；同一 IP 每小时 ≤150 次 |
| 门禁 | `prove_hot_collect` 新增 HC-13 共 5 条（预聚簇展开/去重/继承源配置、collectHot 成形与单源留档、普通 items 不误判、本地 HTTP 服务发 gzip 响应走 CLI 全链路）；`prove_hot_collect` 69/0 |

放置建议：`hosts/shared/feed_ingest.js` 的 gzip 支持是通用能力（RSS/Atom/JSON 源都受益），未来若接其他需压缩的源无需再改采集器。


### 2.10 热点条目点开「热点详情」抽屉（第 287 轮）

背景：第 286 轮接上真数据后，AI 热点卡里的热榜条目只是静态文字 +「＋加入选题池」小钮，用户反馈「内容不能点击查看详情」。本轮把每条热榜行做成整行按钮：点开右侧「热点详情」抽屉，看得到排名、热度、趋势、参与来源清单、最近更新时间，并能「打开原文」或「加入选题池」。

| 模块 / 入口 | 做什么 |
| --- | --- |
| `cockpit.js` `renderHeat` | 每条带 `id` 的热榜行内核换成 `<button class="cp-heat-main is-click">`（标题/热度/来源趋势 + 尾随 chevron），点击 `state.drawer = { kind:"hotItem", id }` 开详情抽屉；手动模板/无 id 的 heat 条目保持纯文本不可点（不放假入口）；`＋加入选题池` 仍为独立按钮，不嵌套在行按钮里 |
| `cockpit.js` `hotEntryById` / `renderHotDetailDrawer` / `DRAWER_TITLE.hotItem` | 按事件 id 从 `srcEntry("hot").data.entries` 读真实读数（不从 DOM 反推）；抽屉标题「热点详情」；正文：条目标题、`榜单第 n 位` + `热度 n` + `n 个来源 · 趋势` 胶囊、`参与来源` 清单（`source_names` 逐源胶囊）、`最近更新 HH:MM`；主 CTA「打开原文」仅在条目有 `url` 时出现，走 `window.bitbot.links.open({url, source:"cockpit-hot"})`（归壳外链纪律）；次按钮「加入选题池」复用 `addHotTopic`；条目已不在热榜时出空态「这条热点已不在当前热榜里」 |
| `cockpit.css` | 新增 `.cp-heat-main`（撑满行内左区、hover `color-mix(--ark-ink 5%)` tint、按压 `scale(.98)`、`border-radius:8px`）、`.cp-heat-go`、`.cp-hot-det-title/-meta/-srcs/-time`；全部 token，无裸色值 |
| `i18n_dict.js` | 三语 6 键：`wbHotDetailTitle / wbHotDetailRank / wbHotDetailSources / wbHotDetailTime / wbHotDetailOpen / wbHotDetailGone`；`index.html` `cockpit.css?v=20261231a`、`features/index.js?v=20261221b`（同步 10 个门禁版本串） |
| 门禁 | `prove_hot_collect` 新增 HC-14 共 7 条（抽屉接线、整行按钮 + 不嵌套、links.open 仅在有 url 时、来源清单/i18n、三语 6 键、en 无中文、token-only 样式）；`prove_hot_collect` 76/0 |


### 2.11 默认工作台「总览」也出 AI 热点卡（第 288 轮）

背景：用户反馈「默认工作台落在总览，为什么总览看不到 AI 热点，要切到内容才看到」。根因：第 260 轮把种子卡 `w-aihot` 的 `views` 写死成 `["content"]`，默认起始视图是 `all`（总览），所以新用户首屏看不到；用户自定义布局的那张卡同样只在内容视图。

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/shared/cockpit_store.js` `defaultSeed` | `w-aihot` 的 `views` 改为 `["all", "content"]`；总览 `all` 的 `order` 在 `w-ops`（运营漏斗）之后插入 `w-aihot`：`w-track,w-decide,w-watchlist,w-ops,w-aihot,w-stock-track,w-learn,w-sources` |
| `cockpit_store.js` `isSceneSeed260` + `loadOrSeed` | 新增第 260 轮默认种子指纹（10 卡、总览无 w-aihot 的原始顺序）；只有完全没自定义过的旧 260 种子舱自动升级到新种子（总览带出 AI 热点）；自定义过的舱保持原样不覆盖 |
| 用户自定义布局（本机） | 退出安装版 → 备份 `cockpit.json`（`cockpit.json.bak-288-*`）→ 该用户卡 `w-heat-mxx8h568` 的 `views` 补 `all`（`["all","content"]`），总览 `order` 在 `w-ops` 后插入该卡；其他卡一张没动 |
| 门禁 | `prove_cockpit` C-17/C-20 与 `prove_hot_events` H-10 断言同步（总览 8 卡 / 内容视图不变），H-10 新增 4 条 260 种子升级用例；`prove_hot_events` 73/0、`prove_cockpit` 164/0 |

### 2.12 首次进入项目默认落地工作台（第 289 轮）

背景：用户要求「首次进入项目 默认 是 工作台页面 为首页」。此前启动只落在对话/欢迎页，工作台要手动点侧栏工作台或左轨工作台。

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/desktop/features/cockpit.js` | 模块加载后 `scheduleLandHome()` 等壳节点（`#agents`/`#main`）和 preload 桥 `cockpitRead` 就绪（最多等 10s）→ `landHomeOnce()`：没落过就调 `open()` 并把 `localStorage["bb.home.workbench.v1"]="1"` 记一笔；之后重启不再强拉，用户自己关掉/切去对话不受影响，侧栏工作台随时可再开 |
| 门禁隔离（`preload.js` + `scripts/electron_env.mjs`） | preload 暴露 `window.bitbot.bootEnv.skipHomeLanding`（读 `BITBOT_SKIP_HOME_LANDING=1`）；`gateAppEnv` 默认设该变量，e2e/门禁仍以对话面为首屏做断言，不受首启自动落地影响；真实用户启动不设，照常落工作台 |
| `hosts/desktop/index.html` + 9 个门禁脚本 | `features/index.js?v=20261221b → 20261221c`，同步 `prove_workbuddy_agent`/`prove_hot_collect`/`prove_hot_digest`/`prove_local_tool_fallback`/`prove_local_model_sync`/`prove_llm_gateway`/`prove_space_sync_ui`/`prove_bot_session_scope`/`prove_chat_prose_layout` 版本串 |
| 门禁 | `prove_cockpit` 新增 C-24 共 8 条：静态契约 + 沙箱真跑（首次自动开并落标记、二次启动不再开）+ preload/gateAppEnv 隔离开关；`prove_cockpit` 172/0 |

### 2.13 AI 热点卡左侧「日历线」（第 290 轮）

背景：用户提议「参考 https://aihot.news/daily 类似日历的线条会不会更好」。AIHOT 日报往期列表左列是大号日期 + 星期小字；我们把它降到工作台 AI 热点卡内，作为热榜条目的日期栏与贯穿竖线。

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/desktop/features/cockpit.js` | `hotModel` 给每条热榜补 `at: it.latest_at \|\| it.first_at`（只用真实时间，不读时钟）；`renderHeat` 当任一（≤6 条）条目带 `at` 时整列切 `.cp-heat-list.is-cal`：左侧 `.cp-heat-cal` 日期大字（两位补零）+ 星期小字（`wbDow0..6`），行内改两行排版（标题最多两行 + 右箭头 / 第二行热度 + 来源·趋势）；无时间的手动 heat 卡不画日历列，保持旧单行样式 |
| `hosts/desktop/features/cockpit.css` | `.cp-heat-cal::before` 1px 竖线用 `var(--ark-hairline)`，首/尾行只留半截不伸出列表；日期/星期用 `--ark-surface` 底压线，颜色/字号全走 token，无裸色 |
| `hosts/desktop/i18n_dict.js` | 三语 7 键 `wbDow0..6`（周日…周六 / 週日…週六 / Sun…Sat） |
| 版本串 | `cockpit.css?v=20261231a → 20261231b`、`features/index.js?v=20261221c → 20261221d`，同步 10 个门禁 |
| 门禁 | `prove_cockpit` 新增 C-25 共 6 条（真实时间字段 / 无时间不画 / 日期+星期渲染 / 竖线 hairline token / 首尾收半截 / 星期键三语齐）；`prove_cockpit` 178/0 |

### 2.14 设置回到居中弹窗 + Windows 外壳修正（第 291 轮）

背景：用户反馈两点——①「设置改为弹窗的方式会更好用」：第 194 轮把 `#settings-panel` 改成了主区整页视图，切到设置会把当前页面整个顶掉；②「整个界面需要考虑 Windows 的展示时有菜单这些问题」：窗口选项写死 macOS `hiddenInset` + 交通灯坐标，CSS 里 `#app-rail` 顶部 38px、`#agents .v16-sb-top` 左侧 78px 都是给红绿灯留的，Windows 没灯却白留一截，且 Windows 原生菜单栏默认会显示出来。

| 模块 / 入口 | 做什么 |
| --- | --- |
| `hosts/desktop/features/botark_chat_layout.css` | 设置恢复为居中 Sand Dialog：`#settings-panel.bb-modal` 居中 + `--ark-scrim` 遮罩；`#settings-sheet` `min(920px,100vw-48px) × min(680px,100vh-48px)`、208px 侧签 + 内容区、`--ark-radius-dialog` 16px 圆角、hairline 强线、`--ark-shadow-dialog`；背景页保留在遮罩后 |
| `hosts/desktop/features/platform_chrome.js/.css` | 新模块：读 `window.bitbot.bootEnv.platform` 写 `html[data-platform]` + `body.is-<platform>`；`is-win32`/`is-linux` 时把 `#app-rail` 顶部 38→12px、`#agents .v16-sb-top` 内边距换成 `0 12px 10px`（收回红绿灯安全带）；macOS 不变 |
| `hosts/desktop/main.js` | `titleBarStyle` 按平台分支（darwin `hiddenInset`，其它 `default` 原生标题栏）+ `autoHideMenuBar: true`；win32 创建窗口后 `setMenuBarVisibility(false)`（与 `setTitle` 合行，行数仍 4927 ≤ 4928 基线） |
| `hosts/desktop/preload.js` | `bootEnv` 增 `platform` 字段（`typeof process` 保护，兼容门禁 sandbox）；保留 `skipHomeLanding` 原字段名与 C-24 断言 |
| 版本串 | `botark_chat_layout.css?v=20261219g → 20261221a`、新增 `platform_chrome.css?v=20261221a`、`features/index.js?v=20261221d → 20261221e`，同步 9 个断言版本串的门禁 |
| 门禁 | `prove_cockpit` 新增 C-26 共 10 条（弹窗居中/token/尺寸、平台模块接入、preload platform、主进程窗口选项、菜单栏隐藏）；`prove_cockpit` 187/0；顺带修复 `prove_architecture_health` 的 preload 沙箱 `process is not defined` 回归 |

---

## 3. 验证

| 检查 | 结果 |
| --- | --- |
| `node scripts/prove_hot_events.js`（第 260 轮门禁） | PASS=73 FAIL=0（H-01～H-12：归一化 / 公式 / 去重 / 门槛 / 展示热度 / 趋势三态 / 徽章三态 / 排序并列 / 四态数据源 / 种子与升级 / 客户端与三语契约 / 纯模块） |
| `node scripts/prove_hot_collect.js`（第 261 轮新门禁，已登记 `gate.js`） | PASS=76 FAIL=0（HC-01～HC-14：归一化键 / 读源 / 增删幂等 / 五种载荷解析 / 确定性归并 / 合并窗口 / 主流程写盘并与 hot 源对上 / 部分失败与全部失败不覆盖 / 干跑幂等坏文件重建 / 预聚簇 / 本地 HTTP + CLI 端到端 / 接线与三语契约 / 预聚簇热点条目 JSON（AIHOT 形状）展开 + gzip 响应 CLI 端到端 / 热榜条目点击开「热点详情」抽屉接线 + 三语 6 键 + token-only 样式） |
| `node scripts/prove_hot_topics.js`（第 262 轮新门禁，已登记 `gate.js`） | PASS=15 FAIL=0（HT-01～HT-04：planNext hot 候选字段齐全且 kind 留空、单来源不进候选、persist 写回带 heat/hot 快照且幂等不立稿、addHotTopic 命中/重复/未知/缺参/未成形五态、IPC/CLI/卡片接线与三语契约） |
| `node scripts/prove_hot_digest.js`（第 263 轮新门禁，已登记 `gate.js`） | PASS=41 FAIL=0（HD-01～HD-05：digestHot 空/坏输入与事实计数、不改入参、不读时钟、不联网；collectHot 快照带 digest 与 entries 对账、坏 JSON 不出摘要；客户端契约 + 空态 return 先于摘要 + CSS 只用 token + 三语 7 键；抽 hotDigest 真跑：没摘要/count 0/缺 lead → null，有数据折句只列非零趋势） |
| `node scripts/prove_cockpit.js` | PASS=187 FAIL=0（WB_KEYS 补 7 键；C-24 首启落工作台 8 条；C-25 热点卡日历线 6 条；C-26 设置弹窗 + Windows 外壳 10 条） |
| `node scripts/prove_runtime_parity.js` | PASS=15 FAIL=0（新 IPC 通道已入桥表与绑定表） |
| `node scripts/prove_gate_ratchet.js` | GR1–GR3 OK（286 条 prove_* 全有归属） |
| `node scripts/gate.js --all` | OK 101/101（55.8s，第 290 轮复跑） |
| `node harness/skills/botark-design/scripts/verify_ui.js` | PASS 4/4（audit_style 20 文件 0 违规；AH-05 仅既有红；三轮均未动 `runtime_server.js`/`app_main.js`/`host_ffi.js`） |

---

## 4. 后续切片

| 轮次 | 目标 | 产物 | 验收 |
| --- | --- | --- | --- |
| ~~261~~（已做） | 热点采集适配：把「一个热点源」落到 `events.json` | `hosts/shared/hot_collect.js` + `scripts/hot.js` + `bitbot:cockpit:hotCollect` / `cockpit.hotCollect` + 卡片抓取条 | 见 §2.5；`prove_hot_collect` 64/0 |
| ~~262~~（已做） | 事件 → 选题：热榜条目一键进选题池 | `wechat_insight` 增 `source:"hot"` 候选 + `addHotTopic`；IPC `hotTopic` / CLI `hotadd`；热点卡行尾「加入选题池」 | 写回 `topics.json` 幂等；不自动立稿；`prove_hot_topics` 15/0 |
| ~~263~~（已做） | 今日 AI 热点摘要：内容视图确定性摘要块（不调模型） | `hot_events.digestHot` + `collectHot` 快照 `digest`/`window_hours` + `cockpit.js` `hotDigest`/`renderHotDigest`（`heat` 卡 `hot` 源内）+ 三语 7 键 | 见 §2.7；有数据才出、无数据不占位；`prove_hot_digest` 41/0 |
| 285（已做：加回入口） | 自定义布局下把 AI 热点卡加回来（加卡片抽屉独立模板绑 hot 源） | `cockpit.js` TEMPLATES / `addTemplate` / 标题派生 + 三语 `wbTplAihot` | 见 §2.8；`prove_cockpit` 164/0 |
| 286（已做：接源适配） | AI 热点卡真有数据：采集层支持预聚簇热点条目 JSON + gzip 响应，用户数据根接入 AIHOT hot-topics | `feed_ingest.js` httpGetText gzip；`hot_collect.js` itemsFromJson 预聚簇；`prove_hot_collect` HC-13 | 见 §2.9；`prove_hot_collect` 69/0；用户本机 collect 实测 10 事件 / 4 入榜 |
| 287（已做：点击详情） | 热榜条目点开「热点详情」抽屉：排名/热度/趋势/参与来源清单/更新时间 + 打开原文 + 加入选题池 | `cockpit.js` `renderHeat` 整行按钮 + `renderHotDetailDrawer` + 三语 6 键 + `.cp-heat-main` 等 token 样式 | 见 §2.10；`prove_hot_collect` HC-14（76/0） |
| 288（已做：默认总览可见） | 默认工作台首屏「总览」就能看到 AI 热点卡（不再只藏在内容视图） | `cockpit_store.js` `defaultSeed` w-aihot views `all,content` + all order 插在 w-ops 后；`isSceneSeed260` 升级指纹；用户布局补 all | 见 §2.11；`prove_hot_events` 73/0、`prove_cockpit` 164/0 |
| 290（已做：热点卡日历线） | AI 热点卡热榜条目左侧加日期 + 星期 + 竖线（仿 AIHOT 日报往期），带真实时间才画 | `cockpit.js` `hotModel.at` + `renderHeat` `.cp-heat-list.is-cal` 两行排版；`cockpit.css` `.cp-heat-cal`；`i18n_dict.js` `wbDow0..6`；`prove_cockpit` C-25 | 见 §2.13；`prove_cockpit` 178/0；真数据根 CDP 4 条热榜各带「21 周一 / 20 周日」日历列且点行仍开详情 |
| 291（已做：设置弹窗 + Windows 外壳） | 设置从主区整页改回居中 Sand Dialog；Windows 隐藏菜单栏、改原生标题栏并去掉 macOS 红绿灯留白 | `botark_chat_layout.css` 弹窗样式；新增 `features/platform_chrome.js/.css`；`preload.js` `bootEnv.platform`；`main.js` 平台分支窗口选项；`prove_cockpit` C-26 | 见 §2.14；`prove_cockpit` 187/0；安装版 CDP 弹窗 920×680 居中 / 16px 圆角 / Esc 关闭，`is-win32` 模拟下 `#app-rail` 38→12px、`.v16-sb-top` padding 归位 |
| 289（已做：首启落工作台） | 首次进入项目默认落在工作台（首页），不再先落对话/欢迎页 | `cockpit.js` `scheduleLandHome`/`landHomeOnce` + `bb.home.workbench.v1`；preload `bootEnv.skipHomeLanding` + `gateAppEnv` 隔离；`index.html` 版本串同步 9 门禁 | 见 §2.12；`prove_cockpit` C-24（172/0）；安装版首启 CDP 无点击即工作台总览 8 卡、二次启动不强拉 |
| 264（候选） | 摘要再往前一步：① 摘要句带「已在选题池 k 条 / 未入池 n 条」计数（读 `wechat-mp/topics.json`，仍不调模型）；② 摘要块上一个「把未入池的最热几条加入选题池」 | 待评审 | 待定 |

---

## 5. 不做什么（红线）

- 不内嵌 AIHOT 的 PostgreSQL / pg-boss / Fastify / Docker Compose，不在桌面端起第二个服务。
- 不默认请求 `aihot.news` 或任何第三方热点接口；不代用户同意第三方条款（第 286 轮仅经用户确认在其本机数据根写了一条 `AIHOT 热榜` 源）。
- 不改 `runtime_server.js` / `app_main.js` / `host_ffi.js`（本轮零改动），不新增同步 IPC。
- 不在热榜里做「AI 判断相关度」：进榜只认来源数、编辑来源、时间衰减三个确定性因子。