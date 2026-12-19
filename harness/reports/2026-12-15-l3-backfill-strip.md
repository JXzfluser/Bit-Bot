# 第 89 轮 · 回填那一步，卡片说的必须是「你抄的那篇」

## 三行结论

- **上一轮**：88 轮把条子做成作品卡（封面 + 标题 + 为什么是这篇）+ 主键随通道，gate 66/66，队列 8 篇、本周 0 篇。
- **当前最大阻塞**：本周北极星已从 0 推到 1（人 23:02 点了「我已在后台发表」），但环走到 L3 之后，条子上「已发」与「下一篇」混在同一张卡里，人不知道该抄哪篇的阅读数。
- **本轮目标**：让 L3 回填这一步的条子只认一篇（已发那篇），并把「回填完翻到下一篇」这条切换用真数据跑通。

## 0. 现场起点（本轮开局真机读数）

人已经动手了：`data/wechat-mp/articles/20261212-一张图看懂我们的-Agent-怎么跑完一件事/publish.json`
变成 `mode: live` + `publish_id: manual-20261215`、`attested.at 2026-12-15T15:02:46Z`。

```
north_star: ready_this_week 1 / published_this_week 1 / published_now 2
            created_this_week 1 / ready_now 10 / need_you 7
felt:       level 3 / "L3 · 已发出待回填" / needs_reads true / channel box
strip:      headline 「本周已发 1 篇，还差一次阅读回填」
            pieceTitle 《我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型》
            pieceWhy   「1507 字 · 1 张表 · 1 张图 · 人味 87」   ← 下一篇
            article.id 20261212-一张图看懂我们的-Agent-怎么跑完一件事 ← 已发那篇
            primary none / 可见键 ["记下","打开成稿"]
```

真机改前读数（截图 `/tmp/r89/strip88.png` 被改后同名覆盖，只剩这一段 JSON）：封面是《一张图看懂…》，标题是《我的 Bot 卡在 0 条选题…》，理由是那篇的厚度。同一张卡上两个对象 —— `D-063` 说「一个界面里只能有一个这一篇」，第 88 轮修的是「标题 vs 动作」，这一轮是「已发篇 vs 下一篇」。

## 1. 需求评审（四候选）

| # | 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证 |
| --- | --- | --- | --- | --- | --- | --- |
| A | L3 回填条子只认一篇（标题/理由与 `article` 同源）+ 理由换成「已发出 · 阅读数待回填」 | 高：此刻屏幕上唯一要做的事就是回填，卡片却指着另一篇 | 强：真机读数 + 截图，`article` 与 `title` 两个字段当场对不上 | 低：一个函数 + 一条 CSS | 低 | 强：node 断言 + 不变式 + 真机 CDP |
| B | 「回填完翻到下一篇」端到端复验（77 轮只在临时数据根验过一次，且没验 `detail` 口径） | 中高：闭环的第二半 | 中：`metrics.json` 至今只有 1 篇旧稿、本次真实回填尚未发生 | 低：临时数据根跑一遍 | 低 | 强：读数前后对比 |
| C | 箱内 8 篇首图/封面重出（`republish --all`） | 高 | 强 | 中 | 高：白名单 40164 未通，改正文会触发 `face_drift` | 弱 |
| D | 条子「另有 N 篇已就绪」收成可见胶囊 | 低 | 弱 | 低 | 低 | 弱 |

选 **A + B**（同一件事的两半：先说清这一篇是谁，再说清填完往哪走）。C 被账号闸挡着（记进 backlog「等白名单」），D 记进 backlog 不动。

顺手在同一处收掉一个自相矛盾：闭环闭上（阅读数已填）之后 `detail` 还写「另有 6 篇已就绪，**先别动**」，而 `you_do` 已经喊「去发下一篇」。同一句在两种状态要换口气。

## 2. 改动

| 文件 | 改了什么 |
| --- | --- |
| `hosts/shared/wechat_human_board.js` | `workbenchStripCopy`：新增 `publishedArt`（`needs_reads` 时以 `latest_published` 为主角）；`article` / `title` / `why` 三处同源；已发那篇的 `why` = 「已发出 · 阅读数待回填」、`copyTitle` 给空（这一步没有「复制」可做）；新增 `pieceDone` 字段。新增 `noiseNext`（「另有 N 篇已就绪」不带「先别动」），只在闭环闭上时用 |
| `hosts/desktop/index.html` | `#wb-piece` 按 `copy.pieceDone` 切 `wb-piece-done`；`hideWorkbenchStrip` 收起时摘掉这个类；`ui_components.css` 版本号 `20261212a → 20261215a`（否则样式走缓存，「绿字」永远不出现） |
| `hosts/desktop/ui_components.css` | `.wb-piece-done .wb-piece-why { color: var(--ok, #1f7a45) }` —— 必须带兜底值（见坑 2） |
| `scripts/prove_content_workbench.js` | 新增 B88 / B88b / B89 / B90 / B91 / B92（124 → 130） |

## 3. 真机验收（1440×851，改后）

```
headline  「本周已发 1 篇，还差一次阅读回填」
piece     封面《一张图看懂…》+ 标题《一张图看懂我们的 Agent 怎么跑完一件事》
why       「已发出 · 阅读数待回填」   computed rgb(31,122,69)
thumb     96×41 / natural 2400×1022
dataset   articleId=20261212-一张图看懂…（回填对象＝已发那篇）primary=none
可见键     ["记下","打开成稿"]；条高 130
```

空值点「记下」→ toast「先填一个不小于 0 的整数」，`metrics.json` 未生成（不写假数）。

端到端（临时数据根 `/tmp/r89/data`，`cp -Rp` 保住 mtime，否则门面闸会把 8 篇全判成「箱里那版缺件」）：

```
BEFORE  已发待回填 / 卡片＝已发那篇 / primary none
WRITE   recordMetrics(read:37) → samples 1
AFTER   L3 · 价值回填 / headline「本周闭环 1 篇 · 阅读 37，箱里还有 7 篇」
        detail「本周已发 1 篇 · 另有 6 篇已就绪」        ← 不再说「先别动」
        卡片＝《我的 Bot 卡在 0 条选题…》1507 字 / primary title
```

## 4. 两个坑（都值得记）

1. **加一行清理，整页停摆**：`hideWorkbenchStrip` 里 `const pieceEl` 已经存在（88 轮加的），我又声明了一次 → SyntaxError，界面连群列表都不出来（`body` class 掉了 `v16-room-active`，`refreshWorkbenchStrip` 直接 `undefined`）。而所有静态接线门禁照样全绿，因为它们只查「这句话在不在」。⇒ 新增 **B92**：把 `index.html` 的 7 段内联脚本逐段 `node --check`，解析失败即红。
2. **`var(--ok)` 在这页是空的**：`surface_base.css` 没被这一页加载，token 表来自 `ui_chrome.css`（有 `--warn/--danger`，没有 `--ok`）。自定义属性在**计算期**失效时不是「退回上一条规则」，而是取继承值 —— 所以绿字变成正文黑，看上去像没生效。⇒ 改成 `var(--ok, #1f7a45)`。
3. 附带：CSS 带 `?v=` 版本号，改样式不换版本号就永远读缓存（这轮踩了一次，改完仍显示旧色）。

## 5. 没做的

- 阅读数没有替人填：真实数据根的 `metrics.json` 仍是空的，`published_this_week 1 / reads_n 0`。这一步只能人看一眼后台。
- 箱内 8 篇首图仍是 12-13 旧版式，`republish --all` 等白名单。
- 「粘进公众号编辑器」那一步仍无人验（表格会不会散、图会不会丢）。
- 条子上「另有 N 篇已就绪」仍只在 `headline.title`（悬停可见），没做成可见胶囊。

## 6. 下一步建议

1. P0：等那一次真实回填（后台看阅读数 → 条子填 → 记下），把 L3 从「已发出待回填」推到「价值回填」，本轮临时数据根已证明这条路径会翻到下一篇。
2. P0：`wx.js republish --all`（先 `cover --force` 再整批重推）—— 前提是白名单里出现当前出口 IP（12-15 现场 `112.97.80.78`）。
3. P1：把「人真粘一次」变成一条可执行的核对清单（粘贴页 README 里已有六项，缺的是人点一次的回执）。