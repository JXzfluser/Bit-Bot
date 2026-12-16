# 第 105 轮：issue_loop submit —— 待验收态的写路径（验收与关单分开）

日期：2026-12-16 · 分支 feat/b8-duty-review · 承接 D-079（第 104 轮 bot:review 五态与上色）

## 问题
第 104 轮给需求线补了「待验收」态（`bot:review` 标签表 + 五态分组 + 四处上色），但没有任何写路径会
把单子放进这个态：`tick`/`claim` 只走到 `bot:building`，`close --auto-evidence` 证据过关后直接
`bot:done` + `gh issue close`。于是「证据已交、等人验收」在真实链路里永远空着。

## 产品判断
- 验收与关单分开：`submit` 让「活干完了、证据齐了」先落到看得见的一格（需求台「待验收」组、侧栏紫条），
  人（或独立审核角色）再决定是 `close` 还是退回。
- **不**给 Bot 自关单加人工闸：`close` 行为完全不变（证据过关仍直接 `bot:done` + 关单），`submit` 是
  可选的上游关口，不是必经门。
- 证据闸复用 `judgeEvidence`（四件硬东西）与 `evidenceComment`：`submit` 不收比 `close` 更松的证据。
- 拒绝（rc=2）时与 `close` 同口径：贴评论说明差在哪，不摘标、不加 `bot:review`、不关单。
- `--dry-run` 全链路不写 GitHub（可作门禁验证面）。

## 改动
- `scripts/issue_loop.js`
  - 新增 `cmdSubmit(args)`：`--auto-evidence [--commit sha]` 或 `--evidence file`（二选一，同 `close`）；
    `judgeEvidence` 不过 → 打印「拒绝交验收：<codes>」+ 注释，rc=2；过了 → `comment(n, body)` →
    `editLabels(n, ["bot:review"], ["bot:building","bot:planned","bot:queued"])`，**不调 `gh issue close`**；
    dry-run 在 comment 之前返回。
  - `main` 分发加 `case "submit"`；用法文本加两行；文件头状态机注释加 `bot:review`。
  - `close` 未改（已能从 review 关并摘 `bot:review`，第 104 轮完成）。
- `scripts/prove_issue_loop.js`：新增 P38 / P38b / P39 / P40 / P40b / P40c（75 → **81/0**）
  - P38 submit --auto-evidence：edits.log 含 `--add-label bot:review` 与 `--remove-label bot:building,bot:planned,bot:queued`，closed.log 为空，输出「已提交验收：#7」。
  - P38b 评论带证据（auto-evidence）。
  - P39 门禁有红：rc=2、点名 `gate_red`、无 edit、无 close。
  - P40 --dry-run：无 edit / 无评论 / 无 close，输出说明会置待验收。
  - P40b 用法含 submit 两行。
  - P40c close 行为不变：仍 `--reason completed` 并摘 `bot:building,bot:planned,bot:queued,bot:review`。
- `docs/issue-loop.md`：状态机表加 `bot:review` 行；命令段加 `submit` 示例；关单说明注明可从 review 关并摘标。

## 独立审核角色评估（不动状态机，先写口径）
- 现有角色：`role/product|arch|eng|qa`（`guessType` 定分工）。独立审核若单独立角色，需要新 label 与分派逻辑，
  收益是在多人/多 Bot 协作时审核者与实现者分离；当前是单人 + Bot 自主循环，审核人就是用户本人（需求台「待验收」组），
  再拆角色只增加标签噪音。结论：**先不加 `role/reviewer`**；等出现「除用户外有人验收」的真实场景再评估。
- 反向缺口（留给下一轮）：`submit` 目前只有 CLI，需求台/对话卡上没有「交验收」按钮；以及在 `status`/看板里
  bot:review 单的计数展示（五态已上色，status 输出尚未单列 review 计数）。

## 验证
- `node scripts/prove_issue_loop.js` → **PASS=81 FAIL=0**
- `node scripts/eval_wechat.js --all` → EVAL PASS
- `node scripts/harness_audit.js` → PASS=47 FAIL=0
- `node scripts/check_harness.js` → PASS=128 FAIL=0
- `node scripts/gate.js --all`（MOON_HOME=/tmp/moon-full）→ **OK 66/66 条门禁通过 45.1s**
- `moon test` → Total tests: 460, passed: 460, failed: 0

## 未做 / 下一轮建议
1. 需求台/对话卡 UI 的「交验收」入口（把 submit 能力暴露给人，而不是只留 CLI）。
2. 真机演练：点「回复 情报侦察员」后这一棒是否真的重跑（需一条真跑证据）。
3. `issue_loop status` 单列 `bot:review` 计数；`#45` 残留 `bot:building` 的服务端清理需拍板。
4. 12-17 23:02（北京时间）48h 数据窗口到期后回填阅读数。
