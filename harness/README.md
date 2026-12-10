# Bit Bot Harness

这是 Bit Bot 的「私人操作系统」，不是产品功能。目标只有一个：把人的纠正、品味和判断，
沉淀成模型可读、可评、可回滚的文件，让同一个模型换壳后仍然认得这个项目。

## 加载顺序

1. `AGENTS.md`：角色、边界、什么必须问人。
2. `me.md`：这个项目是谁、为谁做、现在最重要的一件事。
3. `voice.md`：怎么写、哪些句式一律不用。
4. `taste.md`：什么算好、什么算坏、署名底线。
5. `facts.md`：已核实的事实与数字，带日期。
6. `decisions.md`：已经拍过的板，避免反复讨论。
7. `inbox.md`：还没归类的闪念，周度清理。

每份文件一页以内。超了就拆，不要让它变成第二本说明书。

## 自迭代的硬边界

- 一次只改一个 `skills/<name>/SKILL.md`，不同时改代码、提示和评测。
- `evals/` 与 `scripts/eval_wechat.js` 在优化回合里只读；改题库或评分器必须单独提案、人工审。
- 涨分才保留，未涨回滚；最后必须过 `heldback.jsonl`。
- 任何对外动作（发布、群发、付款、删除）仍然要人明确点头。
- 夜间任务只写 `proposals/`，不改正式文件、不自动提交。

## 常用命令

```bash
node scripts/eval_wechat.js            # 跑 20 条公开 case
node scripts/eval_wechat.js --heldback # 跑 5 条封存 case
node scripts/harness_audit.js          # 检查文件、页数、题库和 baseline
node scripts/dream_tick.js --dry-run   # 只看今晚会提什么案
node scripts/eval_generate.js --dry-run # H2.1：看 20 条 brief
node scripts/eval_generate.js --help    # 只看用法，不跑基线、不覆盖报告
node scripts/eval_diagnose.js --write   # 只读拆解最近一次 20×3 的失败簇
node scripts/candidate_gen.js --write    # 从失败簇生成候选；不评估、不写正式 Skill
node scripts/wechat_sandbox.js --topic h3.1-stats --repeats 3 # 临时 dataRoot 跑选题→稿→审稿
node scripts/review_preview.js --all --write # 只读预演真实稿审稿；不写 review.json
node scripts/approval_pack.js --write   # 只读生成审批包：真实稿/CTA/选题三项
```

## 现在做到哪

- 已有：目标循环（`goal_tick`）、代码门禁（`moon test` / `gate --all`）、本目录底座。
- 已有：公众号内容 20 + 5 题库，复用 `reviewContent` 做确定性评分。
- 已通：H2.1 20 条 brief × 3 次的生成→评分→回滚演练；数字漂移是 blocker，A/B 在 harness grader 放宽；正式 Skill 未改。
- 已通：H3 单 Skill 自改与写回（A/robust）；H3.1 两版候选被回滚；H3.2 v3「最后一道闸」20×3 仍被 robust 拒绝（0.85→0.9167，需 ≥0.95），正式 Skill 未再改；D-011 冻结 H3.2 单点候选。
- 已有：`scripts/eval_diagnose.js` 只读诊断最近一次 20×3，输出失败簇、brief 降幅、逐次失败与修复动作；`eval_generate --help` 不再误跑基线，未知参数直接拒绝。
- 已有：`scripts/candidate_gen.js` 从诊断失败簇生成单点/合并候选，只写 `harness/candidates/`，不调模型、不评估、不写正式 Skill；v2 会合并候选侧与基线侧的失败原文，按上下文生成正向替换，最多 5 条，不把失败原句塞回候选。v1 `focus-absolute-claim` 20×3 门禁 `0.9333`；v2 合并证据后门禁 `1.0`、60/60、0 下降、0 漂移，总分 `3727.68`（+8.92%），仍被 robust 的 +10% 总分门拒绝。
- 已有：`scripts/eval_diagnose.js` 的 v2 输出包含 `failure_evidence` 和 `gate_feasibility`：先算「剩余失败 run 全修到通过均分」的总分上限，再判断门禁是否可达；不调模型、不改 Skill。
- 已通：H3.4 标题闸 + 人味闸。同一候选连续两次 20×3 + robust 通过（0.8333→0.9667 / 3765；0.8→0.9333 / 3678.35，均 1 个下降），正式 Skill 写回 `4d966ac0...`；release 文案变体第三次被拒，D-013 要求后续写回连续两次通过，D-010 的 +10 总分门不变。
- 已有：`scripts/north_star.js` 北极星周账本（只读 data，输出待发/已发/选题/目标卡点）；待发要求当前 review 匹配当前 draft 且有排版 HTML。
- 已有：`scripts/wechat_sandbox.js` 内容链路沙盒；3 条选题各 3 次，规范选题 facts/avoid 后 harness `9/9`，产品审稿 `0/9` 且全部只差 `no_ab_cta`（正常 `A./B.` 被误判）。
- 已有：`scripts/cta_patch_probe.js` 产品 A/B 补丁预演；9 份沙盒草稿补丁后产品 `9/9`，8 条合成正负例 `8/8`，提案未应用。
- 已有：`scripts/review_preview.js` 只读审稿预演；真实 `design` 稿 653 字、人味 84、blocker 0、只缺当前 review；临时 dataRoot 跑 `review → design` 后北极星 `ready_now` 0→1。
- 已有：`scripts/approval_pack.js` 只读审批包；把真实稿、CTA 补丁、选题入池三项写成前置检查、命令、预期和回滚，不执行写入。真实稿/CTA/选题当前均为 `ready_to_apply`。
- 未做：真实稿 `review + design` 待拍板、产品 A/B 误判待拍板、H3.4 双跑确认尚未脚本化、跨厂商裁判、代码 worktree。H3 的 +10 总分门不再需要为 H3.4 下调。
