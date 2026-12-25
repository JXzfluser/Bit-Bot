# 第 93 轮 · 2026-12-16 · 审批要的是一句话，不是体检报告

**三行结论**

- 上一轮：48 小时成了这个系统的时钟——没填是 unknown、窗口没到是 pending，条子右上那颗胶囊说「还有 46 小时」。
- 当前最大阻塞：条子能说「这一篇有多厚、发出多久」，**说不出「这一篇讲什么」**；7 篇待发摆在一个不会打开全文的人面前，等于让他凭字数投票。
- 本轮：把 `meta.json.digest`（公众号小卡片那一句，22–46 字，14/14 篇都有）搬上作品卡，标题与厚度行之间多一行「一句话 ·」，只在「待审批」这一步出现；CLI 板同印。

---

## 1. 盘点（第 92 轮之后）

- `git log` tip = `d41f3bb0`（92 轮），本地领先远端 16 个提交，未 push。
- 工作区仍有 70 条别的会话的改动（`scripts/north_star.js`、`scripts/check_harness.js`、`scripts/review_preview.js`、`site/*`、`data/*` 等），本轮一个字节没碰。
- 北极星（`node scripts/north_star.js --json`，机器时钟 UTC 2026-12-15T16:10）：`ready_this_week 1 / published_this_week 1 / ready_now 10 / need_you 7 / reads_n 1 / felt_level 3`，最新那篇 `window_state waiting / remain_h 46`。
- 已发那篇 `publish.json` 仍无 `url`；`metrics.json` 仍只有 `{read:1, share:0, comment:0, new_followers:0}`（本轮不改写它，按「旧样本的 0 不算观测」读）。

## 2. 需求评审（产品经理视角）

三个候选，按「用户价值 / 证据强度 / 实现成本 / 风险 / 可验证性」排：

| # | 候选 | 价值 | 证据 | 成本 | 风险 | 可验证 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | **审批这一格给一句话**（作品卡显示 `meta.digest`） | 高：人这一步的动作是「看一篇决定发不发」，没一句话就只能凭字数 | 强：14/14 篇 digest 都在盘上、条子上一个字都没有 | 低 | 低 | 强（条子读数） | **选** |
| B | 同义稿判重（标题字面相似度） | 中：4 篇「一个人的内容团队/六步」同族 | 中：见下方测量 | 中 | 中（会误伤） | 中 | 本轮不做，记 backlog |
| C | 已发那篇补 `url` + 条子「打开链接」 | 中 | 强 | 低 | 低 | 强 | 依赖人粘一次，不做 |

B 为什么不选（顺手把测量记录在这里，免得下一轮重新量）：

```
标题（去日期、去标点、汉字数字归一）两两包含度/雅可比：
0.78  一个人的内容团队：6 步从找题走到待发  <>  一个人的内容团队 OS              (1012 字 / 1087 字)
0.70  一个人的内容团队：6 步从找题走到待发  <>  6 步：稿子从找题走到待发          (1012 字 / 1725 字)
0.40  6 步：稿子从找题走到待发              <>  一篇稿只让我做 2 次判断：六步走到待发 (1725 / 182)
0.18  9 篇待发稿，5 篇一张图都没有          <>  草稿箱堆了 9 篇，5 篇是裸稿         (1025 / 94)
```

同族确实存在（4 篇讲同一件事），但 **0.78 / 0.70 / 0.40 / 0.18 连续，没有断层**——和 D-058 在正文上量到的结论一样。更关键的是：那 3 篇高分的现在都不在箱里（`1087` design + `deleted_from_draft_box`、`1725` 已删、`1012` 判「箱里那版缺件」），**箱里 7 篇两两最高只有 0.25**，本轮做判重没有可修的真实对象。真正该留给下一轮的是「选题层判重」（`topic_id` 至今没写进 `state.json`，靠标题字面永远抓不准）。

A 的验收标准（写死在这里，门禁照它写）：

1. 有 `meta.digest` → 条子给这一句，`brief_src = digest`；
2. 没摘要 → 退回正文第一句，`brief_src = draft`，标签写「一句话（正文首句）」，不冒充摘要；
3. 都没有 → 留空，不编；
4. 只在「待审批」这一步出现（回填阅读数时不摆）；
5. CLI 板同一句；
6. 三语齐、CSS 版本换新。

## 3. 改动（按层）

| 层 | 文件 | 改了什么 |
| --- | --- | --- |
| 数据 | `hosts/shared/wechat_pipeline.js` | 新增 `briefOf(dir, draft)`：`meta.digest` → 去 Markdown 后的正文第一句（8–60 字）→ 空；`describeArticle` 四个分支都带出 `brief / brief_src` |
| 板 | `hosts/shared/wechat_human_board.js` | `publishHandoff`（box 与 local 两条路）带 `brief/briefSrc`；`feltLoopView` 出 `handoff_brief / handoff_brief_src`；`workbenchStripCopy` 出 `brief/briefSrc`，`pieceDone`（已发那篇）时给空；CLI 板多印一行「一句话：…」/「一句话（正文第一句，这篇没填摘要）：…」 |
| 界面 | `hosts/desktop/index.html` | 作品卡里加 `#wb-piece-brief-row`（`标签 + 引用行`），渲染逻辑放在标题与厚度行之间；标签走 `wavegT` 兜底；三语 `wbBriefTag / wbBriefTagDraft`；CSS 版本 `20261216a → 20261216b` |
| 样式 | `hosts/desktop/ui_components.css` | `.wb-brief-row` / `.wb-brief-tag`（10px 无框 + 尾随「·」）/ `.wb-piece-brief`（12px、左侧 2px 竖线、`-webkit-line-clamp: 2`）；`.wb-piece-done .wb-brief-row { display: none }` |
| 门禁 | `scripts/prove_content_workbench.js` | 新增 **B108**（取自 digest / 退正文首句并标 src）、**B109**（回填那一步不摆）、**B110**（DOM + 两行截断 + 已发隐藏 + 三语 + CSS 版本）、**B111**（`refresh` 里不许在 `const T` 之前调 `T()`）→ 145 → **149/0** |

## 4. 真机验收（1440×851，Electron 按最新源码重启，运行时 `:7305` 137 methods）

| 读数 | 值 |
| --- | --- |
| 条子 headline | 本周闭环 1 篇 · 阅读 1（还在长），箱里还有 7 篇 |
| 标题 | 我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型 |
| **一句话** | **卡住我的不是模型能力，是选题这一步没有证据。**（`brief_src = digest`） |
| 标签 | 一句话 · |
| 厚度行 | 1507 字 · 1 张表 · 1 张图 · 人味 87 |
| 数据窗口胶囊 | 数据窗口 46h |
| 引用行几何 | `[544, 707, 477, 19]`（12px/17px，单行不截断） |
| 条子整体 | `[534, 654, 687, 145]`（比 92 轮高约 25px，未越出输入卡） |
| 已发那篇（`wb-piece-done`） | 引用行 `display` flex → **none** → flex |
| `ui_components.css` | `file:///…ui_components.css?v=20261216b` 已加载 |

截图：`/tmp/r93/strip93b.png`（条子裁图 1520×320）、`/tmp/r93/full2.png`（整屏 2880×1706）。

## 5. 门禁

| 门禁 | 读数 |
| --- | --- |
| `node scripts/eval_wechat.js --all` | PASS |
| `node scripts/harness_audit.js` | 47 / 0 |
| `node scripts/check_harness.js` | 128 / 0 |
| `node scripts/gate.js --all` | **66/66**（40.6s） |
| `prove_content_workbench` | **149 / 0** |
| `moon test` | 460 / 460 |

## 6. 踩到的坑（如实记）

「一句话」的标签第一版写成 `T("wbBriefTag")`，而这个函数里 `const T = (k, d) => …` **声明在函数中段**——于是整条 `refreshWorkbenchStrip` 抛 `ReferenceError: T is not defined`，条子停在上一次的样子：DOM 在、`brief` 文本也在，就是 `rowHidden: true`、几何全 0。B92 的七段内联脚本 `node --check` 照样绿——**语法没错，错在暂时性死区**。

处理：改用 `wavegT()`（字典没就绪时自己兜底返回键名），并新增 B111 按函数体顺序查「`const T` 之前有没有裸 `T(`」。这条门禁是这次真机才发现的，静态接线门禁补不上，属于 B92 的漏网形状。

## 7. 边界（没做的）

- 摘要不替代正文判断：`digest` 是门面（与标题、首图同级），人真要否决内容还得「打开成稿」。
- 不自动生成摘要：生成本身是写稿的活，且会让摘要与正文脱钩。
- 同义稿判重本轮没做（理由见 §2），`north_star.js` 的 `duplicate_title_groups` 仍只比精确标题（=0）；该文件被别的会话改着，未碰。
- 已发那篇的 `url` 仍空，条子上没有「打开链接」。
- 「粘进公众号编辑器」整段实操仍未真验（D-065 边界），`data URI 图会不会被编辑器吃掉` 依旧未知。

## 8. 下一轮建议

1. **选题层判重**：`state.json.topic_id` 至今没写；把「这一篇来自哪条选题」落成字段，同选题多稿自动标「同族，留最厚那篇」——比标题字面相似度可靠（本轮量过：0.78/0.70/0.40/0.18 无断层）。
2. **人这一侧的证据**：12 天、7 篇待发、0 次点击发表。要么人真不需要这个出口，要么「打开 App 看到条子」这一步根本没发生——下一轮值得量「条子被渲染过几次」，别再靠猜。
3. 12-17 15:02 窗口到期：那时回填的数字才算这篇的成绩（当前 `remain_h 46`）。