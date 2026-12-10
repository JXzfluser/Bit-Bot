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

---

## 2026-12-10 H3 第 3 轮：A/robust 判定、20×3 候选胜出并写回

### 本轮目标

用户回复「A」，即选择 robust 容差。把容差写进决策，跑完候选 20 条 brief × 3 次，胜出后过封存题；证据足够才写回正式 Skill，失败必须回滚。

### 产品判断

H3 的核心不是「再跑一次评测」，而是让「涨分保留、跌分回滚」成为可执行规则。容差已拍板，本轮必须闭环到正式 Skill，不能只停在候选报告；否则 H3 仍然是手工演示。

### 执行

1. 在 `harness/decisions.md` 写入 D-010：H3 采用 A/robust，整体门禁 +10 个百分点、总分 +10%、0 解析失败；最多 1 个 brief 下降，单点降幅 ≤1/3。
2. 用 `/tmp/h3-candidate.md` 作为候选，跑 `node scripts/eval_generate.js --repeats 3 --concurrency 4 --tolerance robust --candidate /tmp/h3-candidate.md`。
3. 运行完整验证；固定封存题单独跑 `eval_wechat --heldback`，并在报告中注明它只验审稿器回归。
4. 候选胜出后写回 `harness/skills/wechat-writer/SKILL.md`，再跑一遍完整验证。
5. 补 `markdown()` 的候选对比表和 H3 标题，避免 H3 报告只显示基线、看不到逐条变化。

### 结果

- 基线：门禁 0.6，总分 2532.68，人味 76.73。
- 候选：门禁 0.8167，总分 3294.66，人味 88.52。
- 变化：门禁 +21.7 个百分点，总分 +30.1%，人味 +11.79。
- 候选 60 次生成 0 失败、数字漂移 0/60、A/B 放宽后仍被拦 0/60。
- 唯一 brief 下降：`g06-thin-shell` 33.3% → 0%，降幅 33.3 个百分点，正好等于 robust 允许上限。
- 11 个 brief 上升：g01 +66.7、g15 +66.7、g16 +100、g04/g08/g09/g12/g14/g18/g20 各 +33.3；7 个持平。
- 判定：`keep=true`，robust；正式 Skill 从 sha1 `1bc21155d395a6cae4e19103aeb782ac1cacd264` 写回为 `83095d5cc1910dcdb4bb12dfcfe45cd1ac230c42`。
- 封存题：固定 5 条通过 5/5。注意封存题没有可生成 brief，不能声称候选在封存题上重新生成过；它只证明审稿器没有回归。

### 验证

写回前：

- `eval_wechat --all`：公开 20/20、封存 5/5，EVAL PASS。
- `harness_audit`：47/0。
- `check_harness`：34/0。
- `moon test`：460/460。
- `gate --all`：33/33。

写回后复验同样全绿：公开 20/20、封存 5/5、audit 47/0、check 34/0、moon 460/460、gate 33/33。

### 产物

- `harness/reports/2026-12-10-h3.md`：H3 基线/候选对比、写回与验收。
- `harness/evals/wechat/h2-last-run.json`：本轮完整快照（含候选逐次稿）。
- `harness/skills/wechat-writer/SKILL.md`：已写回候选。
- `scripts/eval_generate.js`：H3 标题和候选对比表。
- `harness/decisions.md`：D-010。
- `harness/facts.md`、`harness/reports/auto-iterate-backlog.md`：事实与任务状态。

### 未完成 / 风险

- 封存题是固定审稿器回归集，不是候选生成质量集；「候选过封存题」目前没有直接证据，需补可生成封存 brief 或把门禁语义写清楚。
- `g06-thin-shell` 正好踩在 robust 上限，下一轮要单独看它是否真退化，不能只看总分。
- 自动候选生成器仍未做，当前候选仍是手工 `/tmp/h3-candidate.md`。
- `harness/evals/wechat/h2-last-run.json` 和 H3 报告尚未提交；H2.1 报告已恢复原样。

### 下一轮最优先

做自动候选生成器 v0：从当前正式 Skill 和弱项 brief（g06、g13、g04、g12、g18）生成候选，跑 20×3 + robust 判定，只写演练目标；同时把「封存题到底验什么」写成明确门禁语义。

---

## 2026-12-10 H3.1：G06 绝对化回归，两版候选均被回滚

### 本轮目标

H3 已闭环，但 G06 正好踩在 robust 上限（33.3% → 0%），不能当成已解决。本轮只做一件事：修 G06 的 `absolute_claim` 回归，用 20×3 + robust 验证；失败就保留证据、不改正式 Skill。

### 产品评审

- 候选需求 1：修 G06 绝对化回归。用户价值高：它是 H3 唯一踩线项，不修就会把真实退化当波动。证据强度高：3/3 次都是 `absolute_claim`，正文都写了“唯一的入口”。成本低：只改 Skill 文案。风险低：不改评分器、题库、产品代码。可验证：G06 通过率 + 全量不跌破 robust。
- 候选需求 2：自动候选生成器。用户价值高，但证据强度中、成本高、风险中；当前瓶颈是判定稳定性，不是候选产能。
- 候选需求 3：封存题语义。用户价值中、成本低，但本轮优先修真实回归。
- 排序：1 > 3 > 2。本轮做 1。
- 架构评审：只改 `harness/candidates/` 和 Skill 候选，不碰 `hosts/shared/wechat_pipeline.js`、不碰题库与 grader；候选文件独立可回滚。符合 D-003、D-006、D-008、D-009、D-010。
- 说明：本机没有 `cc-thinking-skills` 技能，未伪造其流程；按同样的用户价值/证据/成本/风险/可验证五维做了人工评审。

### 执行

1. v1 只加一条：“事实上的唯一也会被判 `absolute_claim`，改写为‘目前只有这一个入口’”；附 G06 错例。
2. v1 跑 20×3：基线 0.85 / 3349.33，候选 0.9333 / 3565.99；G06 从 0% 升到 100%，但 G12 从 66.7% 掉到 0%，原因仍是 `absolute_claim`（正文写“我不承诺绝对公平”）。robust 拒绝。
3. v2 再补一条：“黑名单词在否定句里也算；‘不承诺绝对公平’改为‘不承诺对所有人都公平’”；附 G12 错例。
4. v2 跑 20×3：基线 0.8833 / 3430.66，候选 0.95 / 3592；G06、G12 都到 100%，但 G07/G14/G20 从 100% 掉到 66.7%，并出现 1 次数字漂移（G07 的 34）。robust 拒绝。
5. 两版候选均未写回正式 Skill；正式 sha1 仍是 `83095d5cc1910dcdb4bb12dfcfe45cd1ac230c42`。

### 结果与判断

- v1：G06 修好，G12 打坏。说明“只修 G06”不够，绝对化黑名单的否定句写法是同一类问题。
- v2：G06/G12 都修好，但 3 个 brief 下降 + 1 次数字漂移。说明这次改动同时引入了新的不稳定性，不能靠“总分 +4.7%”掩盖。
- 规则边界：robust 在基线 0.8833 时要求候选 ≥0.9833；候选 0.95 即使涨 6.7 个百分点也会被拒。这是统计门槛问题，不是候选质量结论。本轮不擅自改规则，留作下一轮判断。
- 结论：H3.1 没有可写回的候选；正式 Skill 保持 H3 胜出版本。证据比“硬推一个候选”更有价值。

### 验证

- `eval_wechat --all`：公开 20/20、封存 5/5，EVAL PASS。
- `harness_audit`：47/0。
- `check_harness`：34/0。
- `moon test`：460/460。
- `gate --all`：33/33。

### 产物

- `harness/candidates/2026-12-10-h3.1-g06-absolute.md`
- `harness/candidates/2026-12-10-h3.1-absolute-v2.md`
- `harness/reports/2026-12-10-h3.1-v1-rejected.md`
- `harness/reports/2026-12-10-h3.1-v2-rejected.md`
- `harness/reports/2026-12-10-h3.1-diagnostics.json`
- `harness/facts.md`、`harness/reports/auto-iterate-backlog.md`

### 未完成 / 风险

- H3.2 还没跑：只修“否定句黑名单”一条，不同时改 G06/G12。
- robust 的 `+10 个百分点` 和 `maxDrops=1` 在 20×3 下会放大噪声；是否调整需要单独拍板，本轮不改。
- 自动候选生成器继续后置。
- 封存题语义仍未变成可执行门禁。

### 下一轮最优先

H3.2：从当前正式 Skill 出发，只加“否定句里的黑名单词也拦”这一条，附 G12 错例；跑 20×3 + robust。若仍回滚，再讨论是否调整容差，而不是继续叠文案。
