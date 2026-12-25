# 需求线补「待验收」关口（B3 · bot:review）：口径 + 五态分组 + 标签表（第 104 轮 · 2026-12-16）

**三行结论**
- 上一轮（103，`928e94ab`）：群聊失败态只说一次，撤掉不存在的「重跑第 N 棒」指令。
- 当前最大阻塞：todos.dev 借鉴清单里最后一块高价值缺口 **B3「待确认 / 待审核」关口** —— 需求线的状态机只有 待接 → 已分工 → 开发中 → 等你补 → 已关，**没有「证据已交、还没关单」这一格**；`issue_loop close --auto-evidence` 证据过关就直接自关（自己实现、自己关单）。
- 本轮：新增 `bot:review` =「待验收」这一态 —— 共享纯口径（`stateOf` / `groupsOf` / `GROUPS`）、需求台五态分组与四种界面元素上色（侧栏色条/侧栏胶囊/详情胶囊/对话卡胶囊）、`issue_loop.js` 标签表 + 关单摘标；门禁 135 → **140/0**，fixture 真渲四组验过。

## 1. 需求评审

| 候选 | 用户价值 | 证据强度 | 实现成本 | 风险 | 可验证性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| **A. B3「待验收」态：口径 + 界面 + 标签表** | 高：北极星是「人只审批」，需求线缺的正是「等验收」这一格 | 强：todos.dev B3 条目 + 状态机只有 4 态 + `close` 直接自关 | 中：纯函数 1 处 + 界面 4 处色 + 字典/循环 2 处 + 标签表 | 低：只增态不删态；`CLOSED` 仍优先 `done`；不动关单流程 | 高：纯函数单测 + 静态断言 + fixture 真渲 | **本轮做** |
| B. 真机演练「回复 情报侦察员」是否真的重跑 | 中高 | 弱：要发一次真消息、可能跑起模型回合 | 中 | 中：会改群转录、依赖大脑 key | 低 | 下一轮单独做 |
| C. 需求台时间轴相对时间 | 中 | 中 | 低 | 低 | 高 | 后排 |

**口径决定（先定再做）**：验收与关单分开、**不给 Bot 自关单加人工闸**（否则拖慢自主迭代）；`bot:review` 由后续轮次的 QA/审核步骤写入，`close` 仍可从任意在办态直接关（保留现有 66 项门禁行为），关单时把 `bot:review` 一并摘掉。

## 2. 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/shared/issue_card.js` | `BOT_STATE.review = "待验收"`；`GROUPS` 在「施工中」后插入 `{key:"review", text:"待验收"}`（五态：待接/施工中/待验收/等你补/已关）；`groupsOf` 返回五桶 `{todo, doing, review, blocked, done}`，`bot:review → review`，`CLOSED` 仍优先 `done` |
| F2 | `hosts/desktop/index.html` | 主区分组循环两处加 `review`（`["todo","doing","review","blocked"]`）；四种界面元素上色：`.sbi-row[data-st="review"]` 紫条 `#7a5bd6`、`.sbi-st.review` / `.im-dst[data-k="review"]` 紫字 `#6a4bc4`、`.bic-chip[data-st='review']` 边界紫 |
| F3 | `scripts/issue_loop.js` | `LABELS` 加 `review: { color: "b48ae0", desc: "bot:review 证据已交，待验收（验收与关单分开）" }`；`close` 摘标列表加 `"bot:review"` |
| F4 | `scripts/prove_issue_desk.js` | D48/D48b/D48c/D49 改五态口径（+ `{number:7, labels:["bot:review"]}` 样本）；新增 D54（`stateOf`/`summary`）、D54b（标签表 + 关单摘标）、D54c（四处上色）、D54d（两处循环）、D54e（负向对照）→ **135 → 140/0** |

## 3. 验证

- 真机 Electron（:9231）reload 后 `window.__bitbotIssueCard`：`stateOf({labels:['bot:review']})` → `{key:"review", text:"待验收"}`；`groupsOf` 五键含 `review`；`GROUPS` 文案 `待接,施工中,待验收,等你补,已关`。
- Chrome fixture（`/tmp/r104/review-fixture.mjs`，5 张单含 1 张 `bot:review`）：需求台主区四组 `todo:待接/1`、`doing:施工中/1`、`review:待验收/1`、`blocked:等你补/1`（已关不占组）；侧栏 #66 行左条紫色 + 胶囊「待验收」；`detail(66)` 详情胶囊 `待验收` `data-k="review"`。截图 `harness/reports/shots/2026-12-16-r104-desk-review-group.png`（顶部红条 `window.bitbot.sessions.list is not a function` 是 fixture 桩噪声，非产品问题）。
- 门禁：`prove_issue_desk` **140/0**；`prove_issue_loop` 75/0；`prove_sidebar_summary` 47/0；`gate --all` **66/66**（44.5s）；`moon test` 460/460；`eval_wechat --all` PASS；`harness_audit` 47/0；`check_harness` 128/0。

## 4. 没做的 / 下一轮

- 没做：`issue_loop` 没有新增「写 `bot:review`」的子命令（如 `submit <n>`），`close` 流程不变 —— 写路径与「独立审核角色」评估放下一轮，先把可见态与口径立住。
- 真实 GitHub 上还没有带 `bot:review` 的单（19 张全 CLOSED），首次使用时 `issue_loop` 标签表会自动建标签。
- 下一轮建议：① 写路径：`issue_loop submit <n>`（证据过关后摘 building 加 `bot:review`、贴证据评论、**不关单**）+ 独立审核评估口径（QA 角色看证据，通过才 `close`）；② 真机演练「回复 情报侦察员」发出去是否重跑；③ 明日 12-17 23:02 数据窗口到期回填阅读数；④ 服务端关单清残留 `bot:*` 标签（需拍板）。