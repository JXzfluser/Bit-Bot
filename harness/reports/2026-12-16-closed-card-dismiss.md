# 已关需求卡可从对话流收起 + 卡片直达需求台详情（第 99 轮 · 2026-12-16）

**三行结论**
- 上一轮（98，`f403dea4`）：需求台按四态（待接 / 施工中 / 等你补 / 已关）分组渲染，并补「读不到列表」的诚实错误态。
- 当前最大阻塞：已关的需求卡挂在对话流里摘不掉（× 只切折叠，与草稿的「忽略」不是一回事）；想回看那张单还得去侧栏需求台翻，卡与需求台之间没有路。
- 本轮：已关卡的 × 改成「从对话里收起」（只摘 DOM，不关单、不回写 GitHub，单仍在需求台）；卡片详情加「在需求台查看」，直达需求台那张单的详情。门禁 D50–D50e（126/0），真机三步复验。

## 1. 证据

- 96 轮 backlog：`已关卡在对话流里无法摘除：和在办卡混在 #log，× 只切折叠；需要区分「从流中收起」与「关单」，源单仍在需求台`。
- 代码（改前）：`x.addEventListener("click", ...)` 对已挂单的卡只做 `wrap.dataset.open` 翻转；`drop`（忽略）才 `wrap.remove()`，而它只出现在未挂单的草稿上。
- 需求台侧：`window.__bitbotIssueDeskUi` 只有 `open/close/reload`，没有「打开某张单详情」的入口；卡上只有「在 GitHub 打开」，没有回产品内的路。
- 真机：19 条单全已关（#56 等），#56 的卡在对话流里只能折起来，收不走。

## 2. 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/desktop/index.html` 卡片 IIFE | 新增 `curSt`（`showState` 写入当前态）与 `dismissCard()`（`stop()` 停轮询 + `wrap.remove()` 摘 DOM，不调 runtime、不回写）；`×` 在「已挂单且已关」时走 `dismissCard()`，在办/草稿维持原行为；`忽略` 统一走 `dismissCard()` |
| F2 | `hosts/desktop/index.html` 卡片 IIFE | `×` 的 `title` 随状态变：已关 = 「从对话里收起（单还在需求台）」，其余仍是「收起这张卡」 |
| F3 | `hosts/desktop/index.html` 卡片详情 | 详情里加「在需求台查看」（`.bic-more` 文本按钮）：调 `window.__bitbotIssueDeskUi.detail(issue.number)` |
| F4 | `hosts/desktop/index.html` 需求台 | `__bitbotIssueDeskUi` 增 `detail(n)`：`setView("issues")` 后 `openIssueDetail(num)`（`renderMain` 在详情态已提前返回，不会被 5s 轮询冲掉） |
| F5 | `hosts/desktop/index.html` 三语字典 | 新增 `issueCardDismiss`、`issueCardInDesk`（cn / tw / en） |
| F6 | `scripts/prove_issue_desk.js` | D50 已关 × = 收起、在办/草稿不变；D50b title 与三语；D50c 深链与按钮；D50d 负向对照（`dismissCard` 里没有任何 `rt()` 调用）；D50e `curSt` 写入 |

**边界**：不改单的 GitHub 状态、不改标签、不写盘；不改需求台列表结构（98 轮四态分组原样）；不重构「忽略」路径。

## 3. 真机复验（Electron :9231，运行时 :7305，1440×853，真实数据 #56）

| 步骤 | 读数 |
| --- | --- |
| 1. `focus(56)` 挂上已关卡 | chip `已关` / `data-st=done`；`×` title = `从对话里收起（单还在需求台）`；详情 `分工：产品 · 架构 · 实现 · 验证` + `在需求台查看` + `在 GitHub 打开`；动作区 hidden |
| 2. 点 `×` | `.bb-icard` 数 1 → 0（卡从流里消失）；切需求台：`在办 0 条 · 最近关掉的 5 条` 里 #56 仍在，`#im-err` hidden（收起 ≠ 关单） |
| 3. 重新 `focus(56)` → 点「在需求台查看」 | view=`issues`，`#im-detail` 显示 `‹ 全部需求 / #56 / 已关 / 需求台顶栏说的是那一屏… / 建单 12-14 01:10 / 关闭 12-14 01:12 / 用时 …`，`#im-list` hidden |

截图：`harness/reports/shots/2026-12-16-r99-card-closed.png`（卡外观）、`2026-12-16-r99-desk-after-dismiss.png`（收起后需求台仍有 #56）、`2026-12-16-r99-desk-detail.png`（深链详情）。

## 4. 门禁

| 门禁 | 结果 |
| --- | --- |
| `prove_issue_desk.js` | **126/0**（121 → 126：D50–D50e） |
| `gate.js --all`（带 MoonBit PATH） | **66/66**（45.3s） |
| `moon test` | **460/460** |
| `prove_sidebar_summary.js` | 39/0 |
| `prove_content_workbench.js` | 149/0（含 B92 内联脚本逐段语法检查） |
| `prove_m42_stream.js` | 12/0 |
| `prove_issue_loop.js` | 75/0 |
| `eval_wechat.js --all` | PASS |
| `harness_audit.js` | 47/0 |
| `check_harness.js` | 128/0 |

## 5. 未完成 / 下一轮

- **需求卡 reload 重建**（P1）：卡是 DOM 临时件，reload 后不回来；先定「哪条消息算一张卡」口径，并给「从流中收起」留离线/本地标记，免得重建后收起过的又冒出来。
- **B3 待确认关口**（P1）：需求线「等人验收」可见态 + 独立审核角色评估（需先定数据口径，不轻易给 Bot 自关单加人工闸）。
- **B2 时间线**：对话流进展行补相对时间 / 耗时 / 状态图标（详情时间轴已有绝对时间与用时）。
- 服务端关单时清理残留 `bot:*` 标签（P2，需人拍板）。
- 2026-12-17T15:02Z（明日 23:02 北京时间）48h 窗口到期后回填那篇阅读数。