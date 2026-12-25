# 侧栏 Bot 行第二行去重去噪：不重复名字，不露探活 / 定时任务回执（第 102 轮 · 2026-12-16）

**三行结论**
- 上一轮（101，`95bd1436`）：挂过的需求卡按对话记在本地，reload / 切回自动挂回来。
- 当前最大阻塞（UX）：94 轮「布局看着乱」的投诉在**左栏**还剩三处——真机 DOM 实测：5 个团队成员行「情报侦察员 / 情报侦察员」叠两行名字；公号主理人行第二行是 `ListMachines: 3 registered (desktop + ios + android)…`；Bit Bot 行第二行是 `［定时任务 routine-cn-342950］这一轮到点没跑完：routine_bot_dispatch_failed: kernel_crashed…`。
- 本轮：三处都在「第二行从哪来」这一条线上（`botRoleLine` 照抄 job、`botLastTextFromMessages` 把探活回合与定时任务回执当摘要）—— 纯函数统一口径，index.html 同步，真机 7 行全部读通。

## 1. 需求评审（候选排序）

| 候选 | 用户价值 | 证据强度 | 实现成本 | 风险 | 可验证性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| **A. 侧栏 Bot 行第二行去重去噪** | 高：用户一打开 App 首先看到的就是它，94 轮截图里就在 | 强：真机 DOM + `bots.json` + `sessions.json` 逐字对得上 | 低：1 个纯函数模块 + index.html 三处 + 门禁 | 低：只改「无摘要时的兜底」与「哪些行不算摘要」，正文渲染不动 | 高：真机 reload 逐行读数 + 纯函数单测 | **本轮做** |
| B. B3 待确认 / 待审核关口 | 中高：闭环最后一格「人只审批」缺可见态 | 中：设计稿无真单在待确认态 | 中高：要定独立审核角色口径，改需求台 + 卡片 + 门禁 | 中：容易做成给 Bot 自关单加人工闸，反而拖慢北极星 | 中 | 下一轮优先 |
| C. 群聊「下一步」条与红卡各留一句「没跑通」 | 中：同一件事说两遍 | 中：真机截图可见 | 低 | 低：改文案结构 | 高 | 后排（B 之前小活） |

**为什么选 A**：三处看着是三件事，其实是同一个缺口——「Bot 行第二行该说什么」没有统一口径（v16 头部与角色行在 69 轮已有 job===name 退 description 的规矩，但侧栏 `botRoleLine` 与 `botLastTextFromMessages` 没跟上）。改一处口径，三处一起好，还顺手把 `hosts/shared/sidebar_summary.js`（此前未入库）补进仓库。

## 2. 根因（不是猜的）

- `data/desktop/bots.json`：5 个内容团队成员的 `job === name`（`情报侦察员.job = "情报侦察员"`，`description = "发现、核验并沉淀可用于选题的公开信息，不写成稿、不替用户下结论"`）→ `botRoleLine` 输出 `(b.job || "bot")` 就是名字本身。
- `data/desktop/sessions.json`：`公号主理人 · DM` 24 条全是 `ListMachines` 问句 + `ListMachines: 3 registered…` + `Host FFI results applied` 探活三连（前两条不属于 `DEBUG_LINE_RE`/`isHostNotice`，所以被当成摘要）；`Bit Bot · DM` 末尾是 `［定时任务 routine-cn-342950］这一轮到点没跑完…`。
- 真机群聊视图（`body.v16-view-rooms`）行 DOM：`name` + `meta`（即上面两行）+ `.v16-row-role`（69 轮已对，但群视图下 `display:none`）+ `v16-row-time`。

## 3. 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/shared/sidebar_summary.js`（入库） | 新增 `isProbeText(t)`（`/^ListMachines(\s*:|\s*$)/`）并在 `botLastTextFromMessages` 里跳过；`isHostNotice` 加 `^[［\[]定时任务`；新增 `botRoleLineText(b, isHidden)`：job 剥 ★ 去空白后 === 名字或为空 ⇒ 退回 description 首分句（剥「你是/你负责」，按 `，。；;（(` 断），再退 `bot`；标签与 ` · hidden` 照旧 |
| F2 | `hosts/desktop/index.html` | `isHostNotice` 加定时任务回执 + 新增 `isProbeText`；`botLastTextFromMessages` 加 `if (isProbeText(txt)) continue;`；`botRoleLine(b, isHidden)` 改成同一口径（注释指向纯函数真源） |
| F3 | `scripts/prove_sidebar_summary.js` | 新增 U7（探活跳过/全探活给空）、U8（job===名字退 description）、U9（真 job 不误伤）、U10（标签/隐藏/★/你负责）、U11（定时任务回执跳过）、S3/S4/S5（index.html 同口径 + 纯函数导出齐）→ **39 → 47/0** |

## 4. 真机复验（Electron :9231，1440×853，群聊视图，reload 后）

| 行 | 改前第二行 | 改后第二行 |
| --- | --- | --- |
| Bit Bot | `［定时任务 routine-cn-342950］这一轮到点没跑完：routine_bot_dispatch_failed: kernel_c…` | `接着改已有稿子，不要新…`（上一条真实正文） |
| 公号主理人 | `ListMachines: 3 registered (desktop + ios + android). Host kinds via @box_host. …` | `公众号运营` |
| 情报侦察员 | `情报侦察员` | `发现、核验并沉淀可用于选题的公开信息`（行内省略号截断） |
| 数据复盘师 | `数据复盘师` | `只读分析自己的内容表现与改进方向` |
| 事实编辑 | `事实编辑` | `发布前的事实核验、结构检查与风格审校` |
| 内容主笔 | `内容主笔` | `把已批准的 brief 写成候选稿` |
| 选题策划师 | `选题策划师` | `从已核验的线索里挑题、定角度、产出 brief` |

截图：`harness/reports/shots/2026-12-16-r102-sidebar-before.png`、`2026-12-16-r102-sidebar-after.png`。

## 5. 门禁

| 门禁 | 结果 |
| --- | --- |
| `prove_sidebar_summary.js` | **47/0**（39 → 47） |
| `gate.js --all`（带 MoonBit PATH） | **首跑 65/66**：`prove_stage_artifact_contract` 红 → 单跑 **PASS=109/0** → 重跑 `gate --all` **66/66**（42.2s）。与第 100 轮同型并行抖动，如实记录 |
| `moon test` | 460/460 |
| `prove_content_workbench.js` | 149/0 |
| `prove_issue_desk.js` | 135/0 |
| `eval_wechat.js --all` | PASS |
| `harness_audit.js` | 47/0 |
| `check_harness.js` | 128/0 |

## 6. 没做的 / 下一轮

- 没做：不清 `sessions.json` 探活脏行（P1 backlog，需备份+一次性脚本）；不改 DM 正文渲染；不隐藏 routine 失败事实（原文仍在私聊流水）。
- 下一轮建议：① **B3 待确认 / 待审核关口**（P1）；② 群聊「下一步」条与红卡复读「没跑通」（小活）；③ 明日 12-17 23:02 数据窗口到期回填阅读数；④ 服务端关单清残留 `bot:*` 标签（需拍板）；⑤ 侧栏时间列 `12-13` 对没有对话的 Bot 是否该显示（观察项）。