# 已关单别再挂「施工单还没出」的待办承诺（第 96 轮 · 2026-12-16）

**三行结论**
- 上一轮（第 95 轮，`8ea417d0`）：已关单以 `state=CLOSED` 为准，标签残留只作参考，芯片与动作区不再被残留标签带偏。
- 当前最大阻塞：已关单的**详情行**还在说 queued 时代的话——#52 / #51 是 CLOSED、标签残留 `bot:queued`、从未落施工单，对话卡详情却挂着「施工单：还没出（巡检扫到才会落）」，一句还在排队的待办承诺。
- 本轮：`summary()` 对已关单跳过 queued 待办提示；有施工单的已关卡仍出「已有」，在办单路径不变。门禁 D47–D47c（114/0），真机复验 #52 该行消失、#45 保留「已有」。

## 1. 证据（真机运行时，不是猜）

`issue.get` 三条（同第 95 轮盘点）：

| 单号 | state | 残留 labels | workorder | 修前详情行 |
| --- | --- | --- | --- | --- |
| #52 | CLOSED | `bot:queued` | 无 | 「施工单：还没出（巡检扫到才会落）」 |
| #51 | CLOSED | `bot:queued` | 无 | 同上 |
| #45 | CLOSED | `bot:building` | 有 | 「施工单：已有（…/45.md）」（正确，保留） |

代码路径：`hosts/shared/issue_card.js` 的 `summary()` 里，施工单缺省时只看 `botLabel(labels) === "bot:queued"`，没有先看单是否已关。第 95 轮把芯片口径修成 CLOSED 优先，但**详情这一行漏了同一处口径**——已关单仍按 queued 残留标签出待办提示。

真机（修前 `r96-before.png`）：#52 卡片详情第二行即「施工单：还没出（巡检扫到才会落）」。

## 2. 改了什么

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/shared/issue_card.js` | `summary()`：施工单缺省时，先取 `stateOf(it)`；`st.key === "done"`（已关）不再出「还没出」行；有 workorder 的已关卡仍出「已有」行；在办 queued 无施工单的老路径不变 |

**边界**：不改服务端标签清理（历史残留另记 backlog P2）；不动需求台列表口径；不新增「已关卡可从对话流摘除」（口径未定，记 backlog P1）；别的会话在改的 `north_star.js` / `check_harness.js` / `review_preview.js` / `site/*` / `data/*` 一字未碰。

## 3. 真机验收（Electron `:9231`，1440×853，reload 后 `focus(52)` / `focus(45)`）

| 项 | 修前 | 修后 |
| --- | --- | --- |
| #52（CLOSED + queued 残留 + 无施工单） | 分工 + 「施工单：还没出」+ 链接 | 分工 + 链接（**待办行消失**），芯片 `已关`/done |
| #45（CLOSED + building 残留 + 有施工单） | 分工 + 施工单已有 + 链接 | 不变（仍出「已有（…/45.md）」） |
| 在办 queued 无施工单（门禁 D47b） | 「还没出」行 | 不变（向后兼容） |

截图：`harness/reports/shots/2026-12-16-r96-closed-card-no-stale-workorder.png`。

## 4. 门禁

| 门禁 | 结果 |
| --- | --- |
| `prove_issue_desk.js` | **114/0**（111 → 114：D47 已关无施工单不出待办行、D47b 在办 queued 向后兼容、D47c 已关有施工单仍出「已有」） |
| `gate.js --all`（带 MoonBit PATH） | **66/66**（42.9s） |
| `moon test` | **460/460** |
| `prove_content_workbench.js` | **149/0** |
| `prove_issue_loop.js` | **75/0** |
| `eval_wechat.js --all` | **PASS** |
| `harness_audit.js` | **47/0** |
| `check_harness.js` | **128/0** |

> 环境注记：`gate --all` 不带 `MOON_HOME=/tmp/moon-full PATH="/tmp/moon-full/bin:$HOME/.moon/bin:$PATH"` 时，`prove_runtime_server` doctor 报「找不到 moon」、`prove_gp96_progress` 撞旧工具链编译错；两条都是 PATH 问题，不是本轮改动引起。

## 5. 未完成 / 下一轮

- **P1** 已关卡在对话流里可本地收起 / 摘除：已关卡和在办卡混在 `#log` 里，× 只切换折叠；需要定「从流中摘除 ≠ 关单」的口径（源单仍在需求台）。
- **P2** 服务端关单时把残留 `bot:*` 标签归到 `bot:done`；#45 / #52 / #51 是历史手动关单残留，UI 已兜底，回写 GitHub 需人拍板。
- **P1** 需求卡 reload 后从消息历史 / issue 列表重建（94 轮遗留，口径待定）。
- **P1** 选题层同义稿判重（`state.topic_id`，后端管线）。
- 2026-12-17T15:02Z 48h 窗口到期后回填那篇阅读数，看真实产出。
