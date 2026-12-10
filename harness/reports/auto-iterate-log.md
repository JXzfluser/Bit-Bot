# BitBot H3 自动迭代记录

## 2026-12-10 22:00 第 1 轮

**状态：需要你拍板（H3 判定容差）**

本轮只做到 H3 入口，没有改正式 `harness/skills/wechat-writer/SKILL.md`，也没有把候选写回。

### 上一轮结论

- H2.1 已完成：20 条 brief × 3 次 = 60 次生成。
- 基线门禁通过 35/60（0.5833），总分 2496.34，人味均分 76.78。
- 数字漂移 blocker 已落地，单测用「facts 只允许 124、正文写 117」验证会拦。
- A/B 放宽只在 harness grader，产品 `hosts/shared/wechat_pipeline.js` 未改。
- 报告：`harness/reports/2026-12-10-h2.1.md`。

### 本轮验证

- `node scripts/eval_wechat.js --all`：公开 20/20、封存 5/5，EVAL PASS。
- `node scripts/harness_audit.js`：PASS=47 FAIL=0。
- `node scripts/check_harness.js`：PASS=25 FAIL=0。
- 本轮没有改代码或正式 Skill，没有跑 `moon test` / `gate --all`。

### H3 候选证据（上一轮手工探针，未写正式 Skill）

- 基线：门禁 0.7368，总分 2720.67，人味 77.77；1 次 JSON 解析失败。
- 候选：门禁 0.95，总分 3591.66，人味 88.03；0 次解析失败。
- 11 个 brief 上升，1 个 brief 下降：`g13-h2-sample` 从 100% 降到 66.7%。
- 现有 `decide()` 是「任一 brief 通过率下降就回滚」，所以上一轮把候选回滚了。
- 候选文件：`/tmp/h3-candidate.md`（临时探针，不在仓内）。
- 原始快照：`/tmp/h3-last-run.json`（临时，不在仓内）。

### 需要你拍板的容差

**A. 稳健容差（我倾向这个）**

- 整体门禁通过率至少提升 10 个百分点；
- 总分至少提升 10%；
- 候选 0 次解析失败；
- 最多 1 个 brief 下降，且单 brief 降幅不超过 1/3（3 次里掉 1 次）。
- 按这组条件，上一轮候选会被保留。

**B. 严格容差**

- 任何 brief 的通过率下降都回滚。
- 这是当前 `decide()` 的行为，最保守，但会挡住整体明显更好的候选。

**C. 宽松容差**

- 整体门禁提升 10 个百分点、总分提升 10%；
- 允许最多 2 个 brief 下降，单 brief 最大降幅 2/3。
- 更容易保留候选，但过拟合风险更高。

### 未完成

- 容差未写进 `harness/decisions.md`，因为这是需要你拍板的关键取舍。
- 新候选的 20×3 对比和封存题未跑；等容差确定后再跑。
- 正式 Skill sha1 仍是 `1bc21155d395a6cae4e19103aeb782ac1cacd264`。

### 边界核对

- 只写了本记录；没有改 `COLLAB-RULES.md`、未提交的 MoonBit 改动或产品代码。
- 没有 `git add -A`，没有 push。
