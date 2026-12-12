# Harness v1：先让「变好」可测量

> 目标不是让 Agent 更自由，而是让每一次改动都能回答：**它到底有没有让项目变好？**

## 为什么先做 Harness

模型人人可用，真正属于这个项目的是：怎么算完成、什么算好、哪些坑已经踩过。
这些如果只存在会话里，换模型、换壳、开新窗口就全丢了。

`harness/` 是这份资产的落盘位置：

```
harness/
  AGENTS.md      角色与边界
  me.md          项目是谁、现在最重要的一件事
  voice.md       怎么写、哪些句式不用
  taste.md       好/坏样例、署名底线
  facts.md       已核实事实（带日期）
  decisions.md   已拍板的决定
  inbox.md       待归类闪念
  skills/
    wechat-writer/SKILL.md   第一个可变 Skill
  evals/wechat/
    cases.jsonl      20 条公开题
    heldback.jsonl   5 条封存题
    baseline.json    当前基线
  proposals/     夜间提案，只提案不改规则
```

每份文件一页以内；超了就拆。现有协作规则
`data/workspace/自媒体内容团队/00-profile/COLLAB-RULES.md` 保持不动。

## H1 做了什么

### 1. 内容 Evals

复用生产审稿器 `reviewContent`，不调模型、不自评。20 条公开题覆盖：

- 标题：缺失、超长、诱导词、看不出结果
- 正文：过短、过长、开头埋结论、没有表格/清单
- 结尾：没有 A/B、只有「你怎么看」
- 合规：绝对化用语、数字无出处、未实测无边界
- 人味：模板腔、句长过于均匀
- 摘要：digest 缺失

5 条封存题只在最后一轮跑，优化器不得读、不得改。

```bash
node scripts/eval_wechat.js            # 公开题
node scripts/eval_wechat.js --heldback # 封存题
node scripts/eval_wechat.js --all      # 两套一起
node scripts/harness_audit.js          # 底座体检
node scripts/check_harness.js          # 门禁自测
node scripts/eval_generate.js --dry-run # 看 H2.1 会跑哪 20 条 brief
node scripts/eval_generate.js --help    # 只看用法，不跑基线、不覆盖报告
node scripts/eval_generate.js          # 生成→评分（只跑基线，不写 Skill）
node scripts/eval_diagnose.js --write  # 只读拆解最近一次 20×3 的失败簇
```

### 2. 提案式复盘

`scripts/dream_tick.js` 读目标账本和最近一次 eval，生成
`harness/proposals/YYYY-MM-DD.md`：

- 今天目标推进到哪、卡在哪
- 哪些 case 没过
- 今晚只提一个假设
- 哪些事必须人拍板

它不调模型、不改正式文件、不执行外部命令。dry-run 只打印，不落盘。

### 3. 第一个可变 Skill

`harness/skills/wechat-writer/SKILL.md` 是后续自迭代的唯一入口：
触发语、有序步骤、交付前自检、带日期的错例、两篇真实范例。

### 4. H2.1 生成式评测（20 条 × 3 次）

`scripts/eval_generate.js` 把「brief → Skill + 模型 → 生成稿 → harness grader 评分」
串起来，并支持候选 Skill 对比与回滚演练。grader 包装生产 `reviewContent`，
不改产品代码；它做两件评测层的事：放宽 A/B 识别、把 facts 之外的数字升为 blocker。

```bash
# 只跑基线 20 条 × 3 次，不写正式 Skill
node scripts/eval_generate.js --repeats 3 --concurrency 4

# 候选 Skill 对比；--target 是安全演练文件，不是正式 Skill
node scripts/eval_generate.js \
  --candidate /tmp/candidate.md --apply --target /tmp/skill-under-test.md

# 指定判定容差；默认 strict，robust/loose 仍待用户拍板后才可用于写回
node scripts/eval_generate.js --candidate /tmp/candidate.md --tolerance robust
```

2026-12-10 H2.1 基线结果（20 条 brief × 3 次 = 60 次生成）：

- 基线总分 2496.34，门禁通过 35/60（0.5833），人味均分 76.78。
- 主要 blocker：人味低 15 次、绝对化 11 次、标题超长 3 次；无 JSON 解析失败。
- 数字漂移：本轮 0/60 次触发；单测用「facts 只允许 124，正文写 117」验证会拦。
- A/B 放宽：`A. … B. …`、`A：… B：…`、`A 还是 B` 都能过；放宽后 0/60 次仍被
  `no_ab_cta` 拦。产品 `hosts/shared/wechat_pipeline.js` 未改。
- 弱项集中：g15（0/3）、g06/g08/g09/g11/g12/g13/g18（各 1/3）。
- 历史小样本（H2）：3 条 × 3 次，基线 8/9，降级候选 1/6，回滚演练通过；
  正式 Skill 的 sha1 全程未改。

### 5. H3 判定容差引擎（2026-12-10）

`eval_generate.js` 现在把「候选保留/回滚」做成可执行参数，默认仍是旧的严格规则：

- `strict` / `B`：任一 brief 下降即回滚；总分必须提升。默认值。
- `robust` / `A`：整体门禁 +10 个百分点、总分 +10%、0 次解析失败；最多 1 个
  brief 下降，单 brief 降幅 ≤1/3。
- `loose` / `C`：整体门禁 +10 个百分点、总分 +10%、0 次解析失败；最多 2 个
  brief 下降，单 brief 降幅 ≤2/3。

这只是判定引擎，不等于默认规则。H3 已由 D-010 选定 `robust`；命令默认仍是
`strict`，候选演练要显式传 `--tolerance robust`。只有 `decision.keep=true` 且
封存题通过，才允许写回正式 `harness/skills/wechat-writer/SKILL.md`。
`check_harness.js` 的 `[5b]` 用 9 个合成样本覆盖：strict 拒绝单点下降、robust
容忍 1 个 1/3 下降、loose 容忍 2 个 1/3 下降、单点掉 1.0 仍拒绝、整体涨幅不足
拒绝、候选生成失败/缺 brief 拒绝。2026-12-10 的 H3.2 v3「最后一道闸」在 robust
下仍被拒：基线 0.85、候选 0.9167，未到 0.95 门槛，且 4 个 brief 下降。
2026-12-11 的 D-011 决定冻结 H3.2 单点候选，不再同一版 Skill 继续刷黑名单。

### 5.1 H3.3 评测诊断（2026-12-11）

`scripts/eval_diagnose.js` 只读一次 `h2-last-run.json`，把 20×3 的失败压成
可行动的簇：每个 brief 的基线/候选门禁、降幅、逐次失败的 blocker、数字漂移、
字数与标题长度、候选失败次数和对应修复动作。它不调模型、不写 Skill、不碰
真实 `data/`。

```bash
node scripts/eval_diagnose.js                 # 打印 Markdown
node scripts/eval_diagnose.js --json          # 结构化输出
node scripts/eval_diagnose.js --write         # 写 harness/reports/YYYY-MM-DD-h3.3-diagnostics.{md,json}
```

2026-12-11 对 H3.2 v3 的诊断：候选失败簇为 `absolute_claim` 2 次、
`body_too_short` 2 次、`title_too_long` 1 次；下降 brief 是 g01（-66.7 个百分点）、
g13/g14/g15（各 -33.3 个百分点），g12 上升 100 个百分点。该报告只解释已有
快照，不重新生成稿，也不改变正式 Skill。

`eval_generate.js` 同时补了参数安全：`--help` / `-h` 在读取题库和 provider
之前返回，不再误跑基线覆盖 `2026-12-10-h2.1.md`；未知参数直接以退出码 2
拒绝，避免拼错参数时静默跑默认基线。候选报告默认写
`YYYY-MM-DD-h3-<sha8>.md`，不再落到 `h2.1.md`；需要固定路径时用 `--report`。

### 6. 内容链路沙盒（2026-12-10）

`scripts/wechat_sandbox.js` 用一个带一手证据的候选，在临时 `dataRoot` 里走
`addTopic → promoteTopic → 生成 → saveDraft → reviewArticle → grade`，不写仓库
的 `data/wechat-mp/`，用来回答“当前 Skill 能不能把这条候选写到过审”。

```bash
node scripts/wechat_sandbox.js --topic h3.1-stats --repeats 3
```

2026-12-10 的结果：候选 1 在 harness 口径 `3/3` 过审，人味 `88/80/75`；产品审稿
`0/3`，唯一 blocker 是 `no_ab_cta`，因为正文用了正常的 `A. ... B. ...`，产品
`CTA_PATTERNS` 不认这种写法。随后把沙盒扩到 3 条选题各 3 次：原始 brief 下
harness 只有 `6/9`，`thin-shell` `2/3`、`zero-topics` `1/3` 都因正文写「唯一」
被判 `absolute_claim`；只规范选题 facts/avoid（不改 Skill、grader、产品代码）
后 harness `9/9`，产品仍 `0/9` 且每次只差 `no_ab_cta`。这说明真实待发的阻塞
是产品审稿器的 A/B 误判，不是生成质量；是否改产品代码需要用户拍板。

另一个边界：候选 `facts` 里不能直接放 `100%`、`唯一` 这类被产品红线禁止的
token；第一次 `0/3` 就是模型照抄 facts 的 `100%`，第 6 轮又有 3 次照抄
「唯一目标」或把“只有一份状态”写成「唯一副本」。改用 `3/3` 计数表达、并在
`avoid` 里给具体替换句后，harness 才能稳定过。

### 7. 产品 A/B 补丁预演（2026-12-10）

`scripts/cta_patch_probe.js` 不修改产品代码：它把 `hosts/shared/wechat_pipeline.js`
复制到临时目录，只替换 `CTA_PATTERNS` 一行后 `require`，用 9 份真实沙盒草稿和
一组合成正负例回答“如果只放宽 A./B.，会不会误放行”。

```bash
node scripts/cta_patch_probe.js --json
```

2026-12-10 结果：9 份沙盒草稿补丁后产品审稿 `9/9`（补丁前全部只差
`no_ab_cta`）；8 条合成正负例 `8/8` 符合预期，单独 A、单独 B、短清单、
`A 股/B 股`、普通长清单仍会被拦。另记录一条既有误判：`没选 B` 会被
`/选\s*[ABC]\b/` 放行，这不是本次补丁引入，若要修需单独收紧，风险更高。

这个探针只产出证据，不应用补丁。是否改产品 `CTA_PATTERNS` 仍由用户拍板；
应用前要补产品侧单测并跑全量门禁。

### 8. 真实稿审稿预演（2026-12-10）

`scripts/review_preview.js` 只读真实 `data/`，复用生产 `reviewContent`，回答
“这篇现在去审会不会过、过了以后还要不要重排”，不写 `review.json`、不改阶段。

```bash
node scripts/review_preview.js --id <article-id>
node scripts/review_preview.js --all --write
```

为什么要先预演：`reviewArticle` 会把阶段打回 `review`；已经停在 `design` 的稿
重审后必须再跑一次 `design` 才能回到待发。预演会把 `review_then_design` 和
“重审会暂时打回 review”直接写出来，避免拿真实数据试错。

2026-12-10 结果：唯一 `design` 稿《Agent 接手周报后，我每周省下 90 分钟》
正文 653 字、人味 84、blocker `0`、warn `0`；当前 `review` 为 `missing`，
下一步 `review_then_design`。在临时 `dataRoot` 里复制 `wechat-mp` 和 `goals`
后跑真实 `review → design`，预演变为 `ready_now: true`、`review_state: current`，
北极星 `ready_now` 从 0 到 1。真实 `data/` 未写。

`check_harness.js` 的 `[5d]` 用 7 条单测覆盖缺审稿、当前审稿、审稿过期、
design 稿重审后要重排、当前审稿已可审批、draft 稿先审稿、内容 blocker 未清先修。

### 9. 一页审批包（2026-12-11）

`scripts/approval_pack.js` 只读当前状态，把三个需要人拍板的事项压成同一页：
真实稿 `review + design`、产品 A/B 补丁、3 条选题入池。每项都带前置检查、
批准后的命令或改动、预期写入和回滚；它不执行任何写操作。

```bash
node scripts/approval_pack.js          # 打印 Markdown
node scripts/approval_pack.js --json   # 结构化输出
node scripts/approval_pack.js --write  # 写 harness/reports/YYYY-MM-DD-approval-pack.{md,json}
```

2026-12-11 生成结果：三项都是 `ready_to_apply`，但真实 `data/`、产品代码和正式
Skill 都没动。

- 真实稿：`design`、653 字、预演可过审、`review_missing`、draft sha1
  `8e7986e4...`；批准后先备份，再 `review` + `design`，预期 `ready_now=1`。
- CTA：产品 sha1 与预演一致；9 份真实草稿补丁后 `9/9`，8 条合成用例 `8/8`；
  批准后只改 `CTA_PATTERNS` 一处，再跑探针和全量回归。
- 选题：池子 0 条，3 条候选都有证据；批准后只执行 `topic add`，不自动立稿。

`check_harness.js` 的 `[5g]` 用 10 条单测覆盖：可执行稿、两步命令、预期
`ready_now=1`、当前审稿已待发、内容不通过拦截、CTA sha1 匹配/漂移、选题命令、
本地日期汇总和只读边界。审批包是“降低拍板成本”，不是“替代拍板”；北极星真实值
仍要等命令实际执行后才会变。

### 10. H3.3 候选生成器 v0（2026-12-11）

`scripts/candidate_gen.js` 把一次诊断里的失败簇，翻译成可复跑的 Skill 候选：

```bash
node scripts/candidate_gen.js                  # 只打印计划，不写文件
node scripts/candidate_gen.js --json           # 结构化计划
node scripts/candidate_gen.js --write          # 写候选和计划到 harness/
```

它只做确定性映射，不调模型：`absolute_claim` → 绝对化整句重写、`body_too_short`
→ 正文字数留 100 字余量、`title_too_long` → 标题先按 20 字收口。每个失败簇生成
一个单点候选，再生成一个合并候选；未知失败码只进计划，不编规则。候选只在正式
Skill 末尾追加一段带 `h3.3-candidate` 标记的内容，重复生成会替换旧段，不会叠加；
它不评估、不写正式 Skill、不碰真实 `data/`。

2026-12-11 对 H3.2 v3 诊断生成 4 个候选：`focus-absolute-claim`、
`focus-body-too-short`、`focus-title-too-long`、`combined`；计划见
`harness/reports/2026-12-11-h3.3-candidate-plan.md`。候选只是待评估输入，
不能把“生成了候选”当成“候选胜出”；下一步仍要跑 20×3 + robust。

`combined` 已跑 20×3 + robust：基线 `0.8667` / `3392.99`，候选 `0.9167` /
`3539.67`，`keep=false`。门禁只涨 `5.0` 个百分点、总分只涨 `4.3%`，都没到
`+10%` 门槛；g03、g06、g14 各降 `33.3` 个百分点。失败簇只剩
`absolute_claim` 5 次，具体是 g06 三次“唯一持有方”、g03“唯一的对照”、
g14“唯一结论”。这说明否定式黑名单枚举不够，v1 要从失败 run 抽具体句子
做正向替换，不能再靠“不要写唯一/绝对/最”的通用句。结果见
`harness/reports/2026-12-11-h3.3-combined-result.md`。

v1 已把诊断升级为 `h3.3-diagnostics/v2`，新增 `failure_evidence`：只摘正文里
真正命中产品绝对化黑名单的句子，表格行保留整行。候选生成器按证据上下文
选择正向写法，只追加到 `absolute_claim` 规则，不把失败原句塞回候选，避免
模型照抄。`focus-absolute-claim` 20×3 + robust：基线 `0.85` / `3381.34`，
候选 `0.9333` / `3537.98`，`keep=false`；门禁涨 `8.33` 个百分点、总分涨
`4.63%`，仍未到 `+10%`；g05、g13 各降 `33.3` 个百分点。候选绝对化从 5 次
降到 3 次，但 g05“最便宜”和 g13 标题超长不在本候选证据/规则内，见
`harness/reports/2026-12-11-h3.3-v1-focus-result.md`。

v2 先做门禁可达性：`eval_diagnose` 新增 `gate_feasibility`，把「剩余失败
run 全修到当前通过 run 均分」能拿到的总分上限算出来。v1 的 4 个失败 run
即使全修到 `184.55`，总分上限也只有 `3691.05`（`+9.16%`），低于 robust 的
`3719.47`（`+10%`）。这说明单点修失败 run 不可能过门，问题不在「还差一条
规则」。

v2 候选合并候选侧 3 条与基线侧 7 条原文，去重后生成 5 条正向替换；20×3 +
robust：基线 `0.8833` / `3422.35` / `87.48`，候选 `1.0` / `3727.68` /
`89.23`；候选 60/60 门禁、0 解析失败、0 数字漂移、0 A/B 误拦、0 brief 下降，
但总分 `+8.92%`，仍差 `36.91` 分到 `+10%`，`keep=false`。诊断显示候选已无
失败 run，总分上限就是 `3727.68`，要让所有 run 均分从 `186.38` 提到
`188.23` 才够总分门。这个结果把问题从「候选内容」推到「robust 总分门是否
该改」，需要用户拍板；正式 Skill 未写回。见
`harness/reports/2026-12-11-h3.3-v2-result.md`、`...-v2-focus-diagnostics.md`。

`check_harness.js` 的 `[5h]` 已覆盖：失败簇映射、未知失败码保留、
标记写入、基线正文保留、嵌套列表格式、重复生成不叠加、单点/合并候选、拒绝
没有候选的诊断、证据合并与去重、普通「唯一」/成本/结论上下文、门禁可达性、
`--help` 和未知参数边界。

### 11. H3 双跑确认（2026-12-11）

D-013 规定后续写回必须同一候选连续两次 robust 通过。`eval_generate.js` 的
`--confirm` 把这条规则做成机械闸：

```bash
node scripts/eval_generate.js \
  --candidate harness/candidates/<candidate>.md \
  --tolerance robust --confirm --apply --target harness/skills/wechat-writer/SKILL.md
```

- `--confirm` 固定 `--repeats 3`，连跑两轮；每轮都重新生成基线和候选，避免拿
  旧基线和新候选比较。
- 两次都 `keep=true` 才允许 `--apply`；任一次拒绝都恢复基线，不写候选。
- 必须同时给 `--candidate`；不能和 `--from-last` 同用；双跑报告写
  `YYYY-MM-DD-h3-confirm-<sha8>.md/.json`，不覆盖 `h2-last-run.json`。
- 它只执行 D-013，不改变 D-010 的 +10 总分门，也不替代封存题和用户拍板。

`check_harness.js` 的 `[5f]` 用 8 条单测覆盖：两次通过、一次拒绝、非两次
trial、dry-run 固定 2 轮 × 3 次、缺候选、非 3 次重复、报告命名和报告文案。
本轮没有跑真实 120 次双跑（没有新候选），只用单测和 dry-run 验证工具；完整
双跑报告留给下一次有候选时生成。

### 12. 审批命令干跑（2026-12-11）

`scripts/approval_rehearse.js` 把一页审批包里的三项，在临时 dataRoot 里按批准后的
命令走一遍；它不替代用户拍板，只证明命令可执行、后置条件成立：

```bash
node scripts/approval_rehearse.js          # 打印 Markdown
node scripts/approval_rehearse.js --json   # 结构化输出
node scripts/approval_rehearse.js --write  # 写 harness/reports/*approval-rehearse*
node scripts/approval_rehearse.js --keep   # 保留临时 dataRoot 排查
```

- 真实稿：在临时副本执行 `wx.js review` + `wx.js design`，核对 `ready_now=true`、
  `review_state=current`、`stage=design`、`draft_sha1` 与审批包一致。
- 选题：在临时副本执行 3 条 `topic add`，核对入池 3 条、标题不重复、文章数不变。
- CTA：不应用补丁，只核对预演报告 `ok`、产品 sha1 一致、9/9 与 8/8，以及
  `proposed_line` 只改 `CTA_PATTERNS` 一行。
- 前后对真实 `data/wechat-mp` 做树 hash、对产品文件做 sha1；任一变化即退出 2。
- 临时目录默认清理；不写真实 `review.json`/`topics.json`，不应用 CTA，不绕过批准。

2026-12-11 实跑：真实稿 `rehearsed_pass`（review current、design、draft sha1
`8e7986...`）；选题 `rehearsed_pass`（3 条，文章数 2→2）；CTA `evidence_checked`
（9/9、8/8）；真实 data 与产品文件均未变。`check_harness` 新增 9 条纯函数/参数
单测，当前 128/0。

## 现在能证明什么，不能证明什么

**能证明**：

- 评分器本身是稳定的：公开题 20/20、封存题 5/5。
- 生成链路能跑通：20 条 brief 能生成、能评分、能对比候选、能回滚演练。
- 题库、baseline、封存题隔离、提案边界都有门禁。
- `wechat-writer` 具备可迭代的结构，不是一锅粥。

**不能证明**：

- H2.1 的 35/60 是当前 Skill 的基线，不是「写作能力」上限；人味和绝对化
  仍是主要失分点，H3 只能证明候选在这 20 条题上是否稳定涨分。
- 数字漂移 blocker 本轮没被触发，不等于规则无效；单测已覆盖，但还需要
  一次刻意注入漂移的回归。
- 软质量还没有跨厂商裁判；人味分仍是启发式。
- 没有自动改 Skill、没有代码 worktree 自迭代。

这一层必须说清楚，否则很容易把「评分器满分」误当成「写作能力满分」。

## 自迭代阶梯

- **H1 可测量（本次）**：Harness 底座、20+5 题库、确定性评分、提案器。
- **H2.1 可生成（已通）**：20 条 `brief` × 3 次已能生成、评分、对比、回滚；
  数字漂移是 blocker，A/B 在 harness grader 放宽；正式 Skill 未改。
  基线 35/60，弱项是人味与绝对化。
- **H3 可自改**：锁死题库与评分器，只改一个 `SKILL.md`，涨分保留、未涨回滚，
  最后过封存题；最多 20 轮，95% 停机。
- **H4 可改代码**：worktree 隔离、diff 白名单、全门禁、唯一合并报告；人合并。

## 反作弊红线

- 同一轮里，Agent 不得修改 `evals/`、`scripts/eval_wechat.js`、`baseline.json`。
- 封存题不得出现在公开题、提案、Skill 或优化上下文里。
- 涨分不能只看公开题；封存题掉分即回滚。
- 发布、群发、付款、删除仍然要人明确点头。
- 夜间任务只写 `proposals/`，不改正式规则。

## 当前结果

- `harness_audit`：47 项通过，0 失败。
- `check_harness`：128 项通过，0 失败。
- 公开题 20/20，封存题 5/5，baseline 已写入。
- H3.4 已写回正式 `wechat-writer/SKILL.md`（sha1 `4d966ac0...`）：标题闸
  ≤22 字且含阿拉伯数字/结果词，人味闸要求 ≥30% 短句、至少 1 处引语/
  口语/问句/时间，并固定改写评测里出现的绝对化搭配。同一候选连续两次
  20×3 + robust 通过（0.8333→0.9667 / 3765；0.8→0.9333 / 3678.35），
  均只容忍 1 个 brief 下降。release 文案变体第三次 0.8833→0.9167 被拒，
  D-013 要求后续写回连续两次通过，D-010 的 +10 总分门不变。
- `eval_generate --confirm` 已落地：同一候选连跑两轮 20×3，两次都
  `keep=true` 才允许 `--apply`；只执行 D-013，不改门槛、不碰产品代码和
  真实 `data/`。见 `harness/reports/2026-12-11-h3-confirm-tool.md`。
- 提案 dry-run 可用，尚未接系统定时。
