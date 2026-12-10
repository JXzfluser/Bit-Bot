# Inbox

还不需要归类的闪念、观察到的问题、想试的方向。每周清一次：删掉、移进 decisions/，或变成实验。

- 手机端选题池为空时仍显示入口，等有真实 topics 数据再验收。
- 公众号干跑是否关闭，等用户拍板；关闭前不伪造 `media_id`。
- `r--daily` smoke 任务仍每天空触发，是否删除待定。
- 跨厂商软质量裁判还没接；先只用确定性硬规则，避免自评自判。
- 3 条带一手证据的选题候选已写进 `harness/reports/2026-12-10-topic-candidates.md`；入池需要用户授权，未改 `topics.json`。
- 内容沙盒复现：候选 1 harness `3/3`、产品 `0/3`，正常 `A./B.` 被产品判 `no_ab_cta`；是否改 `CTA_PATTERNS` 待拍板。
- 3 选题覆盖（2026-12-10）：规范 brief 后 harness `9/9`，产品 `0/9` 且全部只差 `no_ab_cta`；原始 brief 下 3 次「唯一」`absolute_claim`。见 `harness/reports/2026-12-10-sandbox-coverage.md`。
- CTA 补丁预演（2026-12-10）：9 份沙盒草稿补丁后产品 `9/9`，8 条合成正负例 `8/8`；提案未应用，等 A/B 拍板。见 `harness/reports/2026-12-10-cta-probe.md`。
- 审稿预演（2026-12-10）：唯一 design 稿可过审、只缺当前 review；临时 dataRoot 跑 `review → design` 后北极星 `ready_now` 0→1。真实稿未写，等批准。见 `harness/reports/2026-12-10-review-preview.md`。
- H3.2 v3 最后一道闸（2026-12-10）：20×3 基线 0.85 / 3373.35、候选 0.9167 / 3553，robust 拒绝；修回 G06/G07/G12/G20，但 G01/G13/G14/G15 下降。正式 Skill 未改。见 `harness/reports/2026-12-10-h3.2-v3-rejected.md`。
- H3.3 诊断器（2026-12-11）：只读拆解最近一次 20×3，候选失败簇为 `absolute_claim` 2、`body_too_short` 2、`title_too_long` 1；g01 -66.7 个百分点，g13/g14/g15 各 -33.3，g12 +100。报告 `harness/reports/2026-12-11-h3.3-diagnostics.md`。D-011 冻结 H3.2 单点候选。
- 审批包（2026-12-11）：`scripts/approval_pack.js` 只读生成真实稿/CTA/选题三项，全部 `ready_to_apply`；命令、预期、回滚都在 `harness/reports/2026-12-11-approval-pack.md`，真实 data 未写。
- H3.3 候选生成器（2026-12-11）：`scripts/candidate_gen.js` 按诊断失败簇生成 3 个单点 + 1 个合并候选，只写 `harness/candidates/`；未评估、未写正式 Skill。见 `harness/reports/2026-12-11-h3.3-candidate-plan.md`。
- H3.3 v1 证据驱动候选（2026-12-11）：诊断 v2 从失败 run 摘原文，只生成正向替换；`focus-absolute-claim` 20×3 门禁 0.9333，仍被 robust 拒绝（需 ≥0.95）；g05 的“最便宜”、g13 标题超长不在本候选规则内。见 `harness/reports/2026-12-11-h3.3-v1-focus-result.md`。
- H3.3 v2 门禁可达性 + 证据合并（2026-12-11）：`eval_diagnose` 现在算「剩余失败 run 全修到通过均分」的总分上限；v1 上限只有 +9.16%，证明单点修失败 run 不可能过 +10%。v2 合并 10 条证据后 20×3 门禁 60/60、0 下降、0 漂移，总分 3727.68（+8.92%），仍差 36.91 分。问题已从「内容不够」变成「robust 总分门是否该改」，等拍板。见 `harness/reports/2026-12-11-h3.3-v2-result.md`。
- H3.4 标题闸 + 人味闸（2026-12-11）：不降门槛，改内容侧补分；同一候选连续两次 robust 通过（0.8333→0.9667/3765；0.8→0.9333/3678.35），正式 Skill 写回 `4d966ac0...`。release 文案变体第三次 0.8833→0.9167 被拒，说明单次 20×3 在基线 0.88 附近仍会误判；后续写回按 D-013 要求连续两次。见 `harness/reports/2026-12-11-h3.4-human-detail-v2.md`、`...-v2-confirm.md`、`...-h3.4-release.md`。
