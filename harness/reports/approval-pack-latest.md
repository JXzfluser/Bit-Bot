# 审批包 2026-12-12

> 只读生成；不执行 review、design、CTA 补丁或 topics 写入。下面每条都要等明确批准。

## 当前状态

- 本周待发：4；不待发：0；选题池：3 条。
- 目标：从选题立下一篇并推到待发：我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型；状态：blocked；预算：5/16 轮。

## 真实稿 review + design

- 状态：`already_ready`；唯一 design 稿已排好版、预演可过审，只缺当前 review；写回后是本周第 1 篇真实待发。
- 稿子：我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型；阶段 `publish`；正文 908 字；review `current`；预演 通过。
- draft sha1：`58e7aa0258df119f2548a8e7c88a14bd168154a7`

**预期**：{"ready_now":1,"review_state":"current","stage":"design","draft_sha1":"58e7aa0258df119f2548a8e7c88a14bd168154a7","note":"review.json 的 draft_sha1 必须等于当前 draft sha1；通过后阶段回到 design。"}

**风险**：会写真实 review.json 并把阶段暂时打回 review；若 review 失败，必须从备份恢复。

## 真实稿 review + design

- 状态：`already_ready`；唯一 design 稿已排好版、预演可过审，只缺当前 review；写回后是本周第 1 篇真实待发。
- 稿子：我毙掉 2 篇 AI 稿，改出 3 条审稿规矩；阶段 `publish`；正文 969 字；review `current`；预演 通过。
- draft sha1：`cb091100fad9b73de64a7bbd44f0e6bb04fdcabe`

**预期**：{"ready_now":1,"review_state":"current","stage":"design","draft_sha1":"cb091100fad9b73de64a7bbd44f0e6bb04fdcabe","note":"review.json 的 draft_sha1 必须等于当前 draft sha1；通过后阶段回到 design。"}

**风险**：会写真实 review.json 并把阶段暂时打回 review；若 review 失败，必须从备份恢复。

## 真实稿 review + design

- 状态：`already_ready`；唯一 design 稿已排好版、预演可过审，只缺当前 review；写回后是本周第 1 篇真实待发。
- 稿子：2 次回滚后，我为什么还留着这版 Skill；阶段 `publish`；正文 1181 字；review `current`；预演 通过。
- draft sha1：`f43c4e88beb23357f376c9b77f62fa50acbd690e`

**预期**：{"ready_now":1,"review_state":"current","stage":"design","draft_sha1":"f43c4e88beb23357f376c9b77f62fa50acbd690e","note":"review.json 的 draft_sha1 必须等于当前 draft sha1；通过后阶段回到 design。"}

**风险**：会写真实 review.json 并把阶段暂时打回 review；若 review 失败，必须从备份恢复。

## 真实稿 review + design

- 状态：`already_ready`；唯一 design 稿已排好版、预演可过审，只缺当前 review；写回后是本周第 1 篇真实待发。
- 稿子：Agent 接手周报后，我每周省下 90 分钟；阶段 `publish`；正文 653 字；review `current`；预演 通过。
- draft sha1：`8e7986e4e67c117408070bdcafc8e598e7aac995`

**预期**：{"ready_now":1,"review_state":"current","stage":"design","draft_sha1":"8e7986e4e67c117408070bdcafc8e598e7aac995","note":"review.json 的 draft_sha1 必须等于当前 draft sha1；通过后阶段回到 design。"}

**风险**：会写真实 review.json 并把阶段暂时打回 review；若 review 失败，必须从备份恢复。

## 产品 A/B 误判补丁

- 状态：`already_applied`；正常 A. … B. … 被判 no_ab_cta；沙盒 9/9 草稿补丁后可通过，合成正负例 8/8。
- 产品 sha1：`06abefd59a4c66b0e526eaf5ad4fba85690f5c40`；预演 sha1：`06abefd59a4c66b0e526eaf5ad4fba85690f5c40`；真实草稿 9/9，合成用例 8/8。
- 补丁行：`harness/reports/2026-12-10-cta-probe.json` 的 `proposed_line`。

**预期**：{"real_drafts":"9/9 通过","synthetic_cases":"8/8 符合预期","known_issue":"「我选了 A 方案，没选 B」仍会放行；这是既有误判，不在本次补丁范围。"}

**回滚**

```bash
git checkout -- hosts/shared/wechat_pipeline.js
node scripts/eval_wechat.js --all
```

**风险**：改产品审稿器会影响所有稿件；补丁只放宽 A./B. 成对出现，但仍需回归。

## 3 条选题入池

- 状态：`already_has_topics`；选题池 0 条是目标 blocked 的直接原因；3 条候选都有证据和写作边界，已做红线词规范化。
- 候选：两次回滚后，我为什么还留着这版 Skill（判断复盘）
- 候选：124 个方法的运行时，为什么我把 UI 做成薄壳（结果拆解）
- 候选：我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型（实测）

**预期**：{"topics_total":3,"note":"先只入池，不立稿、不写文章；立稿需要再确认。"}

**回滚**

```bash
# 备份 data/wechat-mp/topics.json 后再执行；当前文件不存在时，回滚就是删除新生成的文件
```

**风险**：入池是真实 data 写入，但可回滚；不会自动立稿或发布。

## 边界

- 本文件不写 `data/`、不改产品代码、不改正式 Skill。
- 真实稿的 review 会先写 `review.json` 并把阶段打回 `review`；必须再跑 `design` 才能回到待发。
- A/B 补丁只改 `CTA_PATTERNS` 一处；不修既有「没选 B」误判。
- 选题只入池，不自动立稿、不自动发布。

