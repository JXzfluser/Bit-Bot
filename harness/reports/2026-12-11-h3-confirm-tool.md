# H3 双跑确认工具（第 17 轮）

日期：2026-12-11
角色：产品经理 + 迭代负责人
范围：`scripts/eval_generate.js`、`scripts/check_harness.js`、`docs/harness.md`、`harness/`

## 上一轮目标完成没有

完成。第 16 轮已提交 `a249c670`：H3.4 在同一候选连续两次 20×3 + robust 通过后，正式 Skill 从 `83095d5c...` 写回 `4d966ac0...`；release 文案变体第三次被拒，D-013 要求后续写回必须连续两次通过。

## 当前最大未完成项

不是 H3 内容，而是真实内容闭环仍停在 0：真实稿 `review + design`、产品 A/B 补丁、3 条选题入池都等用户拍板；公众号仍 `dry_run=true`。H3 侧最大的工程缺口是 D-013 还靠人工跑两次，脚本没有机械闸。

## 本轮候选与排序

本机仍未安装 `cc-thinking-skills`，没有伪造该流程；按「用户价值、证据强度、实现成本、风险、可验证性」五维评审。

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A 真实稿 `review + design` | 最高，能把北极星 0→1 | 临时副本已验证 | 低 | 中，写真实 data | 高 | 等拍板 |
| B 产品 A/B 补丁 | 高，解除 9/9 草稿的唯一 blocker | 9/9 + 8/8 预演 | 低 | 中，改产品代码 | 高 | 等拍板 |
| C 3 条选题入池 | 高，解除选题池 0 | 3 条有证据 | 低 | 中，写真实 data | 高 | 等拍板 |
| D `eval_generate --confirm` | 中高，防单次误判写回 | D-013 + release 反例 | 中 | 低，只改 harness | 高 | 本轮做 |

选 D：不依赖用户授权，直接补上上一轮留下的“连续两次靠人工”缺口；不新增功能面，不碰产品代码、题库、评分器和真实 `data/`。

## 实现

`scripts/eval_generate.js` 新增：

- `--confirm`：同一候选连续跑两轮，每轮都重新生成基线和候选；两次都 `keep=true` 才算确认通过。
- `--confirm` 固定 `--repeats 3`；显式传其他值直接退出 2，避免“双跑但只跑 1 次”的假确认。
- `--confirm` 必须带 `--candidate`，且不能和 `--from-last` 同用。
- 只有 `--confirm` + `--apply --target` 且总判定通过时才写候选；任一次拒绝都恢复基线。
- 双跑报告写 `harness/reports/YYYY-MM-DD-h3-confirm-<sha8>.md` 和同名 `.json`，不覆盖 `h2-last-run.json`。
- 单跑路径、`strict/robust/loose` 判定、报告格式保持不变。

新增纯函数：

- `confirmDecision(trials)`：只接受恰好两次 trial；两次都 keep 才返回 `keep=true`，否则给出“第 N 次未过”的原因。
- `confirmReportPathFor()`：双跑报告独立命名。
- `confirmMarkdown()`：把两次基线/候选、总判定、目标写入和边界写成一页。

## 验证

- `node --check scripts/eval_generate.js`：通过。
- `node scripts/eval_generate.js --help`：显示 `--confirm` 和固定 3 次语义。
- `node scripts/eval_generate.js --confirm --dry-run --candidate harness/candidates/2026-12-11-h3.4-human-detail-v2.md --tolerance robust`：输出“2 轮，每轮基线与候选各 20 条 brief × 3 次”，未调模型。
- 缺候选：退出 2，提示 `--confirm 需要 --candidate`。
- `--repeats 1`：退出 2，提示 `--confirm 只接受 --repeats 3`。
- `check_harness`：119/0（新增 8 条：两次通过、一次拒绝、非两次 trial、dry-run 轮次、缺候选、非 3 次、报告命名、报告文案）。
- `eval_wechat --all`：公开 20/20、封存 5/5。
- `harness_audit`：47/0。
- `moon test`：460/460。
- `gate --all`：33/33。

## 边界与未完成

- 本轮没有跑真实 120 次双跑：当前没有新候选，跑一遍只会重复 H3.4 v2 的旧证据，成本高且不产生新判断。工具用单测和 dry-run 证明参数与判定；下一次有候选时直接跑 `--confirm --apply --target` 即可产出完整双跑报告。
- 正式 Skill 仍是 `4d966ac0...`；产品代码 `3ca5f582...` 无 diff；真实 `data/` 未写。
- 真实稿/CTA/选题/公众号凭证仍等用户拍板，北极星仍是 `ready_now 0`、本周待发 0、选题池 0。
- 双跑工具只执行 D-013，不改变 D-010 的 +10 门槛，也不替代封存题和用户拍板。

## 下一轮建议

- 若有用户批准：优先执行审批包，把真实稿推进到待发，不再把 H3 当主线。
- 若仍无批准：给 `--confirm` 加一个只读的“历史双跑回放”测试，或把审批包命令做成不写真实 data 的干跑执行器；不要为了显得忙碌继续加 H3 功能。
