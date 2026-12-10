# 三选题沙盒覆盖：A/B 是唯一剩余的产品 blocker

日期：2026-12-10
分支：`feat/b8-duty-review`
状态：已完成。3 条选题各 3 次，规范选题 brief 后 harness `9/9`，产品审稿 `0/9`，全部只差 `no_ab_cta`。

## 目标

上一轮只跑了候选 1，能证明“这一条能写”，不能证明“这批选题都能写”。这轮回答三个问题：

1. 当前 `wechat-writer` Skill 对 3 条候选是否都能稳定写到 harness 过审？
2. `absolute_claim` 是候选 1 的特例，还是通用问题？
3. 排除内容侧问题后，产品审稿的 blocker 是不是只剩 A/B 误判？

## 做法

- 用 `scripts/wechat_sandbox.js`，3 条选题各跑 3 次；临时 `dataRoot`，不写真实 `data/wechat-mp/`。
- 正式 Skill sha1：`83095d5cc1910dcdb4bb12dfcfe45cd1ac230c42`。
- 第一轮用原始 `harness/evals/wechat/topic-candidates.json`；第二轮只规范选题 facts / avoid，不改 Skill、不改 grader、不改产品代码。

## 第一轮：3 条里只有 1 条稳定

| 选题 | Harness | 产品 | 失败 blocker |
| --- | --- | --- | --- |
| `h3.1-stats` | 3/3 | 0/3 | 产品仅 `no_ab_cta` |
| `thin-shell` | 2/3 | 0/3 | 1 次 `absolute_claim`，正文写「业务状态的唯一副本」 |
| `zero-topics` | 1/3 | 0/3 | 2 次 `absolute_claim`，正文写「唯一目标」，来自 facts |
| 合计 | 6/9 | 0/9 | 3 次「唯一」 + 9 次 A/B 误判 |

这说明两件事：

- `absolute_claim` 不是候选 1 的特例。3 条里 2 条会踩，合计 3/9 次。
- 「唯一」有两个来源：一是 facts 里直接写「唯一目标」，模型照抄；二是模型自己把“只有一份状态”写成「唯一副本」。

## 第二轮：只规范选题 brief，不改 Skill

改动只在 `harness/evals/wechat/topic-candidates.json`：

- `zero-topics` 的 fact 从「唯一目标当前是 blocked」改成「当前只有 1 条目标，状态是 blocked」，事实不变，去掉红线 token。
- `thin-shell` 和 `zero-topics` 的 `avoid` 增加具体替换：不要写「唯一副本」/「唯一目标」，改成「只有运行时持有业务状态」/「当前只有 1 条目标」。
- 没有改正式 Skill、题库、grader、产品审稿器，也没有写真实 `topics.json`。

结果：

| 选题 | Harness | 产品 | 人味 | 字数 |
| --- | --- | --- | --- | --- |
| `h3.1-stats` | 3/3 | 0/3 | 88 / 80 / 75 | 1032 / 936 / 874 |
| `thin-shell` | 3/3 | 0/3 | 84 / 82 / 82 | 887 / 928 / 824 |
| `zero-topics` | 3/3 | 0/3 | 97 / 93 / 100 | 831 / 734 / 677 |
| 合计 | 9/9 | 0/9 | 都 ≥ 74 | 677–1032 |

- 9 次 harness 全部 0 blocker、0 数字漂移。
- 9 次产品审稿全部只有一条 `no_ab_cta`；没有第二次 `absolute_claim`。
- 9 次 harness 都识别到 A/B 并撤掉了产品误判（`cta_widened`）。
- 三份 `h3.1-stats` 仍是上一轮的草稿，本轮没有重新生成，用来做同口径对照。

## 结论

1. **A/B 误判现在是唯一剩下的产品 blocker**：3 条选题、9 次生成，产品审稿 `0/9`，全部只差 `no_ab_cta`。
2. **「唯一」是内容输入问题，不是模型随机抽风**：facts 里写「唯一目标」，模型就照抄；模型也会把“只有一份状态”改写成「唯一副本」。在选题 brief 里做红线词规范化后，这 3 条都不再踩。
3. **这不证明 Skill 已经完美**：只覆盖 3 条选题，不能外推到所有题；如果 brief 不带红线词约束，「唯一」仍可能回来。通用 Skill 修复仍属于 H3.2，受 robust 容差拍板阻塞。
4. **这不证明真实待发已经打通**：还没有写真实 `topics.json`，公众号仍是 `dry_run=true`，没有真 `media_id`。

## 需要拍板

产品 A/B 误判仍然只有三条路，建议不变：

- **A. 改产品审稿器**：`CTA_PATTERNS` 增加 `A. ... B. ...` / `A：... B：...`，一处改动 + 单测。真实链路能自动过审；需要你明确点头改产品代码。
- **B. 保持产品代码不动**：Skill 文末固定写“你选 A 还是 B？”。能过审，但等于用固定句式绕开误判。
- **C. 每次人工放行**：用现有 `overrideReview`，带理由和草稿 sha1。不改代码，但人要从“只审批内容”变成“每次替审稿器擦误判”。

我的建议仍是 A。现在不是“可能误判”，而是 3 条选题 9 次全部只差这一条；继续让内容侧绕，会把假阳性固化成流程。

## 产物

- `harness/reports/content-sandbox/sandbox-2026-12-10T14-52-16-706Z-thin-shell/`
- `harness/reports/content-sandbox/sandbox-2026-12-10T14-52-16-707Z-zero-topics/`
- `harness/reports/content-sandbox/sandbox-2026-12-10T14-53-05-235Z-thin-shell/`
- `harness/reports/content-sandbox/sandbox-2026-12-10T14-53-05-206Z-zero-topics/`
- 对照：`harness/reports/content-sandbox/sandbox-2026-12-10T14-47-27-996Z-h3.1-stats/`

## 下一步

- 你选 A：下一轮只改 `CTA_PATTERNS` 一处，补单测，跑全量验证，再用 3 条选题各 3 次复跑，目标产品审稿 `9/9`；通过后按候选 1 入池。
- 你选 B/C：把选择写进 `harness/decisions.md`，再决定是否入池；本轮不替你做这个决定。
- 在此之前，不写真实 `topics.json`，不写正式 Skill，不动公众号。
