# 已关单别再标「开发中」：状态以 `state=CLOSED` 为准（第 95 轮 · 2026-12-16）

**三行结论**
- 上一轮（第 94 轮，`2a07eb7e`）：群聊四块（卡 / 消息 / 输入卡 / 通知）统一到 704 中轴，卡内状态只说一遍，条子按钮等高。
- 当前最大阻塞：翻运行时 `issue.get`，#45 / #52 / #51 都是 **CLOSED**，标签却还留 `bot:building` / `bot:queued`；对话卡 `tick()` 只读标签 ⇒ 已关单在对话里被标成「开发中 / 待接」，还留着开工、关单按钮。
- 本轮：状态口径改成「CLOSED 优先，标签残留只作参考」；顺带堵住「已挂单的卡被再次点开后露出空草稿表单」这个 UI 窟窿；门禁 D46–D46f（111/0），真机复验两张残留卡都落「已关」。

## 1. 证据（真机运行时，不是猜）

`issue.get` 三条：

| 单号 | state | 残留 labels | 修前对话卡会显示 |
| --- | --- | --- | --- |
| #45 | CLOSED | `bot:building` | 「开发中」+ 开工按钮 |
| #52 | CLOSED | `bot:queued` | 「待接」+ 开工按钮 |
| #51 | CLOSED | `bot:queued` | 「待接」+ 开工按钮 |

代码路径：
- 需求台列表三处早已认 `state === CLOSED` 兜底成 done（`index.html` 32400 / 32559 / 32563）；
- 对话卡 `tick()`（原 33110）调 `I.stateOf(res.issue.labels)`，**只喂标签**，漏了 state；
- 共享口径 `hosts/shared/issue_card.js` 的 `stateOf(labels)` 签名只接数组，`summary()` 同样只看标签。

第二个 UI 窟窿（真机顺带发现）：已挂单的卡第二次被 `focus(n)` 点开时，`exist.dataset.open = "1"` 无条件翻开，挂上单后已经死掉的标题 / 正文草稿输入框和标签又露出来——框是空的，人看着像还能改。

## 2. 改了什么

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/shared/issue_card.js` | `stateOf` 兼容两种入参：labels 数组（老调用不变）或 issue 对象；`state === "CLOSED"` 优先回 `done/已关`，残留标签不再说话；`summary()` 改传整包 `it` |
| F2 | `hosts/desktop/index.html` | 需求台包装 `stateOf(issue)` 传整包；对话卡 `tick()` 改 `I.stateOf(res.issue)` |
| F3 | `index.html` 卡片 `<style>` | 挂上单后（`data-has-issue` 非 0）草稿输入框 / 标签无条件藏起来，即便 open 被翻开也不露 |
| F4 | `index.html` `focus(n)` | 已挂单的卡不再被强制展开：只有未挂单的草稿卡才 `open="1"`；已挂单只滚到跟前、保持折叠 |

**边界**：不改服务端关单时的标签清理（残留标签是历史数据，UI 侧兜底为准，另记 backlog）；不动需求台列表既有口径；不改卡片信息量；别的会话在改的 `north_star.js` / `check_harness.js` / `review_preview.js` / `site/*` / `data/*` 一字未碰。

## 3. 真机验收（Electron `:9231`，1440×853，reload 后挂单）

| 项 | 修前 | 修后 |
| --- | --- | --- |
| #45（CLOSED + building 残留） | 芯片「开发中」、动作区显示 | 芯片 **`已关`**（`data-st="done"`）、动作区 `hidden` |
| #52（CLOSED + queued 残留） | 芯片「待接」、动作区显示 | 芯片 **`已关`**、动作区 `hidden` |
| 已挂卡再次点开 | 露出空标题 / 正文草稿框 | 保持 `open="0"`，输入框与标签 `display:none` |
| 需求台列表 | — | #52 等已关行仍显示「已关」（回归未破） |
| 未挂草稿卡 | 输入框 / 标签可见 | 不变（数组入参与草稿路径向后兼容） |

截图：`harness/reports/shots/2026-12-16-r95-closed-stale-cards.png`（#45 / #52 两张已关卡，头 + 分工 + 施工单 + 链接，无空表单）。

## 4. 门禁

| 门禁 | 结果 |
| --- | --- |
| `prove_issue_desk.js` | **111/0**（105 → 111：D46 CLOSED+building、D46b CLOSED+queued、D46c 数组入参兼容、D46d 摘要写「已关」、D46e tick 传整包、D46f 草稿表单护住 + 折叠） |
| `gate.js --all`（带 MoonBit PATH） | **66/66**（50.7s） |
| `moon test` | **460/460** |
| `eval_wechat.js --all` | **PASS** |
| `harness_audit.js` | **47/0** |
| `check_harness.js` | **128/0** |

> 环境注记：`gate --all` 不带 `MOON_HOME=/tmp/moon-full PATH="/tmp/moon-full/bin:$HOME/.moon/bin:$PATH"` 时，`prove_runtime_server` 的 doctor 报「找不到 moon」、`prove_gp96_progress` 撞旧工具链编译错；两条都是 PATH 问题，不是本轮改动引起。

## 5. 未完成 / 下一轮

- 服务端关单时清理残留 `bot:*` 标签（#45/#52/#51 是历史残留）；UI 侧已兜底，不拦历史数据。
- 需求卡 reload 后从消息历史 / issue 列表重建（94 轮遗留，P1，口径待定）。
- 同义稿判重（`state.topic_id`，P1 后端管线）。
- 2026-12-17T15:02Z 48h 窗口到期后回填那篇阅读数，看真实产出。
