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

## 2026-12-10 22:13 第 2 轮（手动触发）

**状态：正常推进；H3 容差仍待你拍板，但已完成一个独立增量，不再整轮空转。**

### 上一轮目标完成没有

没有。上一轮的目标是「先定 H3 容差」，但容差被任务定义为需要人拍板，不能替用户决定。正式 Skill 仍未改。

### 当前最大阻塞

不是代码，而是判定规则不可执行：旧 `decide()` 只有「任一 brief 下降即回滚」，所以上一轮明显更强的候选被一条 `g13-h2-sample` 的 1/3 波动挡住。用户还没选 A/B/C，但可以先让 A/B/C 变成可执行参数。

### 本轮产品判断

候选需求有三个：

1. 继续等用户拍板 H3 容差；
2. 做自动候选生成器；
3. 先把容差判定做成可执行引擎。

本轮选 3。理由：它不替用户选阈值，但把「选完就能跑」这件事打通；自动候选生成器依赖容差判定，先做引擎更稳。验收标准是 strict/robust/loose 三档可切换，默认 strict，9 个合成样本覆盖边界，且不写正式 Skill。

### 实际改动

- `scripts/eval_generate.js`
  - 新增 `--tolerance strict|robust|loose`，兼容 `B/A/C` 别名；
  - `decide(base, cand, tolerance)` 改为纯函数，默认 `strict` 保持旧行为；
  - `robust`：整体门禁 +10 个百分点、总分 +10%、0 解析失败；最多 1 个 brief 下降，单 brief 降幅 ≤1/3；
  - `loose`：整体门禁 +10 个百分点、总分 +10%、0 解析失败；最多 2 个 brief 下降，单 brief 降幅 ≤2/3；
  - 报告写入 `tolerance` 字段；`--dry-run` 显示容差；
  - 加 `require.main` 守卫并导出 `decide`，供门禁测试直接调用。
- `scripts/check_harness.js`
  - 新增 `[5b] H3 判定容差` 9 项：strict 拒绝单点下降、robust 容忍 1 个 1/3 下降、loose 容忍 2 个 1/3 下降、单点掉 1.0 仍拒绝、整体涨幅不足拒绝、候选生成失败/缺 brief 拒绝、A 别名走 robust。
- `docs/harness.md`
  - 补容差用法、边界和 9 项测试说明；更新当前门禁计数。
- `harness/reports/auto-iterate-backlog.md`
  - 新建任务池：P0 容差拍板/候选对比，P1 自动候选生成器/封存题自动过门，P2 真实回填与上云。
- 正式 `harness/skills/wechat-writer/SKILL.md` 未改。

### 验证结果

- `node scripts/eval_wechat.js --all`：公开 20/20、封存 5/5，EVAL PASS。
- `node scripts/harness_audit.js`：PASS=47 FAIL=0。
- `node scripts/check_harness.js`：PASS=34 FAIL=0（原 25，新增 9）。
- `node scripts/gate.js --all`：OK 33/33。
- `moon test`：460/460，failed 0。
- `node --check scripts/eval_generate.js`、`node --check scripts/check_harness.js`：通过。

### 用上一轮真实快照回放

用 `/tmp/h3-last-run.json` 的基线/候选跑新 `decide()`：

- strict：`keep=false`，原因仍是 `g13-h2-sample 门禁通过率下降`。
- robust：`keep=true`，整体门禁 `0.7368 → 0.95`，总分 `2720.67 → 3591.66`，容忍 1 个下降，最大 `g13-h2-sample` 33.3 个百分点。
- loose：`keep=true`，同上。

这说明引擎能把「明显更强但有一条波动」的候选保留下来，但本轮没有正式写回，也没有重新跑 20×3。`/tmp` 快照不是仓内证据，只用于判定逻辑回放。

### 产物路径

- `scripts/eval_generate.js`
- `scripts/check_harness.js`
- `docs/harness.md`
- `harness/reports/auto-iterate-backlog.md`
- `harness/reports/auto-iterate-log.md`

### 未完成

- H3 容差 A/B/C 仍待你拍板；未拍板前不写正式 Skill。
- 候选 20×3 对比和封存题未跑；需要容差确定后再跑。
- 自动候选生成器未做；如果下一轮仍没拍板，先做它，只生成候选、不写回。

### 下一轮最优先

如果用户已拍板：把选定容差写进 `harness/decisions.md`，跑候选 20×3 并过封存题。
如果仍未拍板：做自动候选生成器 v0，把「当前 Skill + 弱项 brief → 候选文件 → 演练对比」跑通，仍然不写正式 Skill。

### 边界核对

- 只改 `harness/`、`docs/`、`scripts/`。
- 没有改 `COLLAB-RULES.md`、未提交的 MoonBit 改动、产品 `hosts/shared/wechat_pipeline.js`。
- 没有 `git add -A`，没有 push。
