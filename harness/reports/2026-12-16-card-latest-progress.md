# 对话卡显示「最近进展」：类型点 + 一句话 + 时间 · 全程耗时（第 100 轮 · 2026-12-16）

**三行结论**
- 上一轮（99，`856bbafa`）：已关需求卡可从对话流收起（≠ 关单）+ 卡片详情可直达需求台那张单。
- 当前最大阻塞：对话里的卡只说「状态 + 分工 + 在 GitHub 打开」，说不出「这单最近发生了什么、什么时候动的」（时间线只在需求台详情里）。
- 本轮：卡片详情加一行「最近进展」——类型色点（接单/认领/关单）+ 最近一条 `head`（+ commit）+ 时间（已关再加「全程耗时」）；完整历程仍在需求台详情。门禁 D51–D51d（130/0），真机 + 在办单 fixture 双复验。

## 1. 证据

- `issue.get` 真实返回（#56）：`timeline` 3 条（planned `接单 · doc` 17:11:04Z → claimed `第 78 轮认领` 17:11:10Z → closed `证据过关，关单` + commit `57b882c4` 17:12:31Z），卡片此前完全不读 timeline。
- 对标 todos.dev 借鉴清单 B2：`进展带时间戳 + 耗时 + 状态图标`（P2，本轮做「对话流进展」这一半；需求台详情已有绝对时间/用时与三色点）。
- 99 轮已把「在需求台查看」放到卡片上：卡片给一句最近进展，想看全程一点就到 —— 两轮连成一条线。

## 2. 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/desktop/index.html` 卡片 IIFE | `renderDetail` 里取 `issue.timeline` 按 `at` 排序取最后一条，追加 `.bic-last` 行：`.bic-dot[data-k=<kind>]` + `.bic-last-t`（`最近进展 · head`，有 commit 时截 8 位）+ `.bic-last-m`（`MM-DD HH:mm`；`created_at`→`closed_at` 都有时再拼 `全程 X 分钟`） |
| F2 | `hosts/desktop/index.html` CSS | `.bic-last`（flex、12.5px muted、单行省略）与 `.bic-dot` 三色点：planned `#95a3cc` / claimed `#d9a441` / closed `#3f7a52`（与需求台 `.im-tl-i` 同一套）；`.bic-last-m::before` 补分隔点 |
| F3 | `hosts/desktop/index.html` 工具函数 | 新增 `bicFmt(iso)`（本机时区 `MM-DD HH:mm`）与 `bicSpent(a,b)`（`<1 / N 分钟 / H 小时 M 分`），口径与需求台 `imFmt`/`imSpent` 一致 |
| F4 | `hosts/desktop/index.html` 三语字典 | 新增 `issueCardLatest`（cn「最近进展」/ tw「最近進展」/ en "Latest"） |
| F5 | `scripts/prove_issue_desk.js` | D51 取 timeline 最后一条 + 三件套；D51b `bicFmt`/`bicSpent` 与「全程」只在有 `closed_at` 时出；D51c 三色点 CSS + 三语齐全；D51d 负向对照（正文只放 `head`，`full` 只进 `title`） |

**边界**：不改需求台详情时间轴（已有）；不动 `issue_loop`/服务端；无 timeline 时不占位（不编造「暂无进展」行）；卡片高度只多 1 行，不搬全部历程进流。

## 3. 复验

### 3.1 Electron 真机（:9231，运行时 :7305，1440×853，#56 真实数据）

| 项 | 读数 |
| --- | --- |
| chip | `已关`（data-st=done） |
| `.bic-last` 文本 | `最近进展 · 证据过关，关单 57b882c4` + `12-14 01:12 · 全程 2 分钟`（meta 前有 `::before` 分隔点 `·`） |
| `.bic-dot` | `data-k=closed`（绿 `#3f7a52`） |
| 详情顺序 | `分工：产品 · 架构 · 实现 · 验证` → 最近进展行 → `在需求台查看` → `在 GitHub 打开` |

截图：`harness/reports/shots/2026-12-16-r100-card-latest.png`。

### 3.2 隔离 Chrome + `window.bitbot` stub（在办单 #63 fixture：planned → claimed，无 `closed_at`）

| 项 | 读数 |
| --- | --- |
| chip | `开发中`；动作区可见（`关单（现跑门禁取证）`） |
| `.bic-last` 文本 | `最近进展 · 第 100 轮认领` + `12-16 18:02`（**无「全程」**，因为没关单） |
| `.bic-dot` | `data-k=claimed`（琥珀 `#d9a441`） |
| 无 timeline 的单（#56 夹具） | 不出 `.bic-last` 行（不占位、不编造），详情只剩「在需求台查看 / 在 GitHub 打开」 |

截图：`harness/reports/shots/2026-12-16-r100-card-inflight.png`（顶部红条是 stub 未实现 `bitbot.sessions.list` 的测试噪声）。

## 4. 门禁

| 门禁 | 结果 |
| --- | --- |
| `prove_issue_desk.js` | **130/0**（126 → 130：D51–D51d） |
| `gate.js --all`（带 MoonBit PATH） | 第 1 次 **65/66**：`prove_stage_artifact_contract` 红；单跑 **PASS=109/0**；第 2 次 **66/66**、第 3 次 **66/66** ⇒ 判为并行抖动，非本轮改动引入（该门禁不读 `hosts/desktop/index.html`） |
| `moon test` | **460/460** |
| `prove_sidebar_summary.js` | 39/0 |
| `prove_content_workbench.js` | 149/0（含 B92 内联脚本逐段语法检查） |
| `eval_wechat.js --all` | PASS |
| `harness_audit.js` | 47/0 |
| `check_harness.js` | 128/0 |

## 5. 未完成 / 下一轮

- **需求卡 reload 后重建**（P1）：卡是 DOM 临时件，reload 后不回来；先定「哪条消息算一张卡」口径 + 与 99 轮「从对话里收起」对齐的已收起标记。
- **B3 待确认关口**（P1）：需求线「等人验收」可见态 + 独立审核角色评估（不给定 Bot 自关单加人工闸）。
- B2 剩余：需求台详情时间轴补相对时间（"多久之前"）——可选，现已有绝对时间/用时。
- 服务端关单时清理残留 `bot:*` 标签（P2，需人拍板）。
- 2026-12-17T15:02Z（明日 12-17 23:02 北京时间）48h 窗口到期后回填那篇阅读数。