# AI 博主闭环：用 BitBot 运营一个 AI 内容账号

> 2026-12-20 规划（第 255 轮后，对应第 256–261 轮）。
> 关联：[`one-pager.md`](one-pager.md)、[`product-replan-2026-12.md`](product-replan-2026-12.md)、
> `hosts/shared/wechat_pipeline.js`、`hosts/shared/wechat_insight.js`、`hosts/shared/wechat_signals.js`、
> `hosts/desktop/features/content_studio.js`、`harness/skills/wechat-writer/SKILL.md`

---

## 0. 一句话结论

**能闭环，但目前只闭了「生产段」，没闭「信号段」和「复盘回流段」。**

用 BitBot 做 AI 博主，真正跑通的是这条链：
选题池 → 成稿 → 审稿/人味 → 排版配图 → 公众号草稿箱 → 人点发表 → 回填阅读。

断在三处：

1. `retro` 只是阶段名，没有任何代码把一篇已发稿推进到复盘；
2. `planNext` 会算出「下一篇写什么、依据是什么」，但只返回不落库，三屏也不展示；
3. 对标信号（`wechat_signals`）和 AI 领域热点都没有接进选题。

把这三处接上，「AI 博主」才从「一个写稿工具」变成「每周能稳定发的运营回路」。

---

## 1. 什么叫「AI 博主闭环」

一个 AI 博主的最小闭环只有六环，每环都要有**可复核的产物**，不能靠感觉：

| 环 | 回答的问题 | 产物 | 现在谁做 |
| --- | --- | --- | --- |
| 1 信号 | 这周 AI 圈有什么值得写？谁写火了？为什么？ | 信号条目（带链接与数字） | 人 / 排期 md |
| 2 选题 | 下一篇写哪个题？证据是什么？ | `topics.json` 候选（带 evidence） | 人点 / 导入 |
| 3 生产 | 稿子写到位了吗？ | `draft.md` | 流水线 + 模型 |
| 4 闸门 | 能发吗？有没有硬伤？ | `review.json`（标题/人味/去重/配图） | 确定性审稿器 |
| 5 发布 | 进箱了吗？发出去了吗？ | `publish.json`（media_id / 人确认已发） | 流水线 + 人点一次 |
| 6 复盘 | 发得怎么样？下一篇怎么改？ | `metrics.json` + 复盘结论 + 下一轮候选 | **断点** |

闭环判定标准不是「功能都有」，而是：**发完一篇的阅读数据，能自动变成下一篇的选题理由**。
这条链走通，才叫闭环；只走到「稿子进草稿箱」，那叫半程。

---

## 2. 现状盘点（代码证据，不靠印象）

| 环节 | 现有能力 | 代码证据 | 状态 |
| --- | --- | --- | --- |
| 信号 | 对标信号库：倍率 = 阅读 / 粉丝，标题结构特征（数字/第一人称/问句/反差/金额时长/身份） | `hosts/shared/wechat_signals.js`（写 `signals.json`） | 有存储，**未接计划** |
| 选题 | 选题池增删查、排期 md 导入、按分排序、同题去重 | `wechat_pipeline.js` `addTopic/rankTopics`、`topic_dedup.js`、`ipc/wx.js` `topicAdd/importPlan` | 有；只能人加或导 md |
| 生产 | 8 阶段流水线：`topic → brief → draft → review → design → publish → track → retro` | `wechat_pipeline.js` `STAGES`、`scripts/wx.js` | 有 |
| 闸门 | 标题红线/绝对化/CTA/人味分；发布就绪判据（正文至少 1 图、封面、摘要成句、标题不断） | `wechat_review.js`、`wechat_readiness.js`、`wechat_face.js`、`publish_readiness.js` | 有 |
| 配图排版 | 首图自动保障、卡片规格与渲染 | `wechat_pipeline.js` `ensureLeadImage`、`wx_cards.js`、`wx_card_render.js` | 有 |
| 发布 | 只进草稿箱；个人主体群发接口 48001，群发靠人后台点，`attestPublished` 记人确认已发进 `track` | `wechat_pipeline.js` `publishDraft/goLive/attestPublished`、`ipc/wx.js` | 有；最后一跳必须人点 |
| 数据回填 | 认人眼格式（「阅读 1.2万 · 在看 23」）解析成数字 | `wechat_reads.js`、`ipc/wx.js` `track` | 有 |
| 运营分析 | `computeInsight` 出中位数/佳篇/间隔/带图对比；`planNext` 给下一篇候选与依据；`north_star` 出周账本 | `wechat_insight.js`、`scripts/north_star.js` | 有，**但只在终端** |
| 复盘 | `retro` 在阶段表里；没有推进者、没有结论产物 | `wechat_pipeline.js`（仅 `STAGES` 与判定里出现）、`wechat_human_board.js`（未消费计划） | **空阶段** |
| 三屏 | 今天 / 稿子 / 草稿箱读 `wx.board/wx.article/wx.metrics` | `hosts/desktop/features/content_studio.js` | 不看 insight / planNext / signals |
| 多端 | 对话事件同步到 GitHub 私有仓 | `space_conversation_bridge.js`、`ipc/space_sync.js` | 内容排期与复盘结论未入空间 |
| 多平台 | 明确不做 | `one-pager.md` §2 | 不在本阶段 |

---

## 3. 五个断点（按产品价值排序）

- **B1 复盘是空阶段**：阅读回填后，系统里没有「这篇的结论」。`retro` 没人推进，复盘只活在人的脑子和终端输出里。
- **B2 计划不回灌**：`planNext` 每次现算，建议不落 `topics.json`；今天屏看不到「下一篇写什么、依据是什么」，人得回终端跑 `wx.js plan`。
- **B3 信号库断链**：`signals.json` 只存不算，`wechat_insight.js` 没有引用 `wechat_signals`，低粉高阅读的标题特征进不了计划。
- **B4 AI 热点无源**：选题靠人手工加或导入排期 md；`BITBOT_SEARCH_API_KEY` 为空时公开源也诚实拒答，AI 圈本周发生什么进不了系统。
- **B5 账号人格不在系统里**：AI 博主需要稳定的人设、栏目（实测 / 拆解 / 周报）、语气与禁区；现在只有通用的 `wechat-writer` 规则，没有账号档案。

---

## 4. Skill 怎么用：把「方法」沉淀成产品判据，而不是让用户每次手动调用

| Skill / 规范 | 在本闭环里管什么 | 落到哪个产品面 |
| --- | --- | --- |
| `harness/skills/wechat-writer/SKILL.md`（已内化） | 标题闸（≤22 字、阿拉伯数字/结果词）、人味闸（短句比例、引语、口语、问句、具体时间）、数字只抄 facts、绝对化黑名单、文末 A/B | `wechat_review.js` 审稿结果、稿子屏审稿原文 |
| `doubao-human-signal`（外部 skill） | 去 AI 味、作者声音稳定 | 账号档案的语气段 + 人味分改进规则 |
| `doubao-headlines-calendar`（外部 skill） | 周/月选题日历、标题 A/B、栏目与节点排期 | 第 257 轮：周选题生成与写回选题池 |
| `doubao-multiplatform-rewrite`（外部 skill） | 一篇母稿 → 多平台版本（公众号/小红书/微博/口播） | 第 260 轮：下游导出包（只导出，不自动发） |
| `botark-design`（项目 skill） | 三屏 / 工作台任何 UI 改动 | 第 258 轮及以后，改前必读，跑 `audit_style` / `verify_ui` |
| 五维评审（用户价值/证据/成本/风险/可验证性） | 每轮候选排序 | `auto-iterate-log.md` |

原则：**skill 是判据来源，不是运行时依赖**。产品里只落确定性规则和产物，不在运行时调 skill CLI。

---

## 5. 迭代路线（每轮一个可验收增量，不改大链路）

| 轮次 | 主题 | 改什么（输入 → 输出） | 验收标准（可数） |
| --- | --- | --- | --- |
| **256** | 复盘回流最小闭环 | `wechat_pipeline.js` 增 `retro` 结论产物（基于 `metrics.json` + `review.json` + `meta.json` 生成一句结论与形态标签），回填阅读后自动进入 `retro`；`wechat_insight.js` `planNext` 增写回 `topics.json`（`source: "retro"/"gap"`，带 evidence，按标题去重，不自动建稿）；`board`/IPC 暴露 `nextPlan` | 夹具 3 篇（已发+回填）→ 3 条 retro 结论；跑 `planNext` 后 `topics.json` 新增候选且重复运行幂等；`prove_wechat_pipeline`、`prove_wx_insight` 回归通过 |
| **257** | 信号进计划 | `wechat_signals.js` 读入 `planNext`：取倍率最高几条的标题特征，生成「标题写法 / 形态」建议，只给观察依据、不给「抄爆款」；写回候选带 `source: "signal"` | 给定信号集 → plan 出现 signal 来源建议并附「阅读/粉丝=倍率」依据；空信号集不报错、不编建议 |
| **258** | 今天屏看见「下一篇」与「本周复盘」 | `content_studio.js` 今天屏增一张「下一篇建议」卡（标题 + 依据 + 一键开写）与「本周复盘」摘要（本周已发/样本/结论）；文案三语；改前读 `botark-design` | `prove_content_workbench` 新增断言；`audit_style` 0 违规；`verify_ui` 通过；真机 CDP 截图一张 |
| **259** | AI 博主账号档案（定位 / 栏目 / 禁区） | 新增账号档案（领域、受众、栏目、语气、禁用词，存 `data/wechat-mp/account/`）；审稿器叠加档案规则；缺档案回退现状 | 档案命中规则有确定性门禁；缺档案门禁仍全绿；档案不存密钥 |
| **260** | 下游多平台导出包 | 消费 `doubao-multiplatform-rewrite` 口径：公众号母稿 → 小红书 / 微博 / 短视频口播稿导出 md 包；不自动发布、不接平台账号 | 导出包文件齐；数字只来自母稿（逐项比对一致）；不写任何平台凭据 |
| **261** | AI 热点信号源（需用户搜索 key） | 设置页引导配置 `BITBOT_SEARCH_API_KEY` 并测试连接；采集 AI 领域候选选题（带链接证据），先只读建议、不自动入池；无 key 时诚实空态 | 无 key 时界面明确说「未配置」；配 key 后真机采到 ≥1 条带链接候选 |

**建议顺序的边界**：256–258 不需要新凭据、不触碰 `runtime_server.js` / `app_main.js` / `host_ffi.js` 行数上限，先把「数据 → 下一篇」的回路接通；259 依赖账号档案的 UI 走查；260 是分发扩展；261 等用户 key。

---

## 6. 闭环验收（4 周，数字说话）

| 指标 | 口径 | 4 周目标 |
| --- | --- | --- |
| 每周真实发布 | `north_star.js` `published_this_week` | 每周 ≥ 1 篇 |
| 48 小时回填率 | 已发稿中 `metrics.json` 有阅读样本的比例 | ≥ 80% |
| 复盘回流率 | 下周新增候选中 `source` 为 `retro`/`signal` 的比例 | ≥ 1 条/周 |
| 人工动作 | 每篇需要人做的判断 | ≤ 2 次（选题点头 + 点发表） |
| 计划可用性 | `planNext` 给出的候选带 evidence 的比例 | 100%（没有证据就不给候选，只给缺口题） |

如果 4 周后「发布篇数」仍为 0，那不是工程问题，是选题与信号质量的问题——此时应停止加功能，回到信号源和账号定位。

---

## 7. 明确不做

- 不做自动群发：个人主体没有群发接口，最后一跳必须人点。
- 不做「AI 帮你写爆款」：只拆结构、给依据，不教抄。
- 不做多账号矩阵 / SaaS / 多租户。
- 第 256–258 轮不碰多平台发布；260 只做导出包，导出后发不发由人决定。