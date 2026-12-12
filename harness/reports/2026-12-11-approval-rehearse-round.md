# 第 18 轮：审批命令干跑执行器

日期：2026-12-11
角色：产品经理 + 迭代负责人
范围：`scripts/approval_rehearse.js`、`scripts/check_harness.js`、`docs/harness.md`、`harness/`

## 上一轮目标完成没有

完成。第 17 轮已提交 `eaafb976`：`eval_generate --confirm` 固定两轮 20×3，两次都 `keep=true` 才允许 `--apply`；`check_harness` 119/0；未跑真实 120 次双跑，边界已写清。

## 当前最大未完成项

真实内容闭环仍是 0：真实稿 `review + design`、产品 A/B 补丁、3 条选题入池都等用户拍板；公众号仍 `dry_run=true`。第 17 轮留下的工程缺口是：审批包给了命令，但没有一条命令证明这些命令在真实状态下能执行、后置条件成立、且不会碰真实 `data/`。

## 产品评审

本机仍未安装 `cc-thinking-skills`（`find` 覆盖 Doubao skills、`~/.agents/skills` 均无同名目录），没有伪造该流程；按「用户价值、证据强度、实现成本、风险、可验证性」五维评审。

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A 真实稿 `review + design` | 最高，0→1 | 临时副本已验证 | 低 | 中，写真实 data | 高 | 等拍板 |
| B 产品 A/B 补丁 | 高，解除 9/9 唯一 blocker | 9/9 + 8/8 预演 | 低 | 中，改产品代码 | 高 | 等拍板 |
| C 3 条选题入池 | 高，解除选题池 0 | 3 条有证据 | 低 | 中，写真实 data | 高 | 等拍板 |
| D 审批命令干跑执行器 | 中高，降低拍板后的执行风险 | 审批包 + 第 9 轮临时副本 | 中 | 低，只写临时目录 | 高 | 本轮做 |

选 D：不依赖授权，不写真实内容；把「审批包说能执行」变成「临时副本里真的执行过，且真实 data/产品文件未变」。这不是新功能面，是审批链路的验证层。

## 架构评审

- 只改 `scripts/`、`docs/`、`harness/`；不碰 `hosts/shared/wechat_pipeline.js`、题库、评分器和真实 `data/`。
- 复用 `approval_pack.js --json` 的决策，不复制审批判断；复用 `createWechatPipeline` 和 `loadPreview`，不复制流水线逻辑。
- 真实稿和选题在 `mkdtemp` 的临时 dataRoot 执行；默认清理，`--keep` 才保留。
- CTA 不应用补丁，只核对预演报告、产品 sha1、9/9 与 8/8、`proposed_line` 只改一行。
- 前后对真实 `data/wechat-mp` 做树 hash、对产品文件做 sha1；任一变化退出 2。
- 不绕过用户批准；dry-run 通过不等于允许写真实 data。

## 改动

1. 新增 `scripts/approval_rehearse.js`：读取审批包，在临时 dataRoot 执行真实稿 `review + design`、3 条 `topic add`，核对后置条件；CTA 走证据核对。
2. 新增纯函数 `articlePostcondition`、`topicsPostcondition`、`ctaEvidencePostcondition`、`ctaLine`、`summaryOf`、`markdown`、`parseArgs`，便于单测。
3. `check_harness.js` 新增 `[5i]` 9 条单测：真实稿后置条件、缺失/过期/sha 漂移、CTA 证据匹配、sha 漂移、无变化、选题 3 条、数量不足/重复、未知参数、报告边界。
4. `docs/harness.md` 新增“审批命令干跑”一节，当前 `check_harness` 更新为 128/0。
5. 生成 `harness/reports/2026-12-11-approval-rehearse.md/.json` 与 `approval-rehearse-latest.md/.json`。

## 实跑结果

- 真实稿：`rehearsed_pass`；临时副本 review `current`、stage `design`、`ready_now=true`、正文 653 字、draft sha1 `8e7986e4e67c117408070bdcafc8e598e7aac995`。
- 选题：`rehearsed_pass`；3 条入池，标题不重复，文章数 2→2。
- CTA：`evidence_checked`；产品 sha1 与预演一致 `3ca5f582...`，真实草稿 9/9、合成 8/8，补丁只改 `CTA_PATTERNS` 一行。
- 不变量：真实 `data/wechat-mp` 树 hash 前后一致；产品文件 sha1 前后一致。
- 失败：0；跳过：0。

## 验证

- `node --check scripts/approval_rehearse.js`、`node --check scripts/check_harness.js`：通过。
- `node scripts/approval_rehearse.js --help`：可读，边界清楚。
- `node scripts/approval_rehearse.js --write`：三项按上述结果落报告。
- `node scripts/eval_wechat.js --all`：公开 20/20、封存 5/5，`EVAL PASS`。
- `node scripts/harness_audit.js`：47/0。
- `node scripts/check_harness.js`：128/0。
- `moon test`：460/460。
- `node scripts/gate.js --all`：33/33。

## 边界与未完成

- 本轮没有写真实 `review.json`、没有写真实 `topics.json`、没有应用 CTA 补丁、没有改正式 Skill。
- 干跑通过只证明命令与后置条件成立，不等于用户已批准，也不等于公众号已发布。
- 真实稿/CTA/选题/公众号凭证仍等拍板；北极星仍是 `ready_now 0`、本周待发 0、选题池 0。
- `approval_rehearse` 的 CTA 只做证据核对，不替代产品补丁后的全量回归。

## 下一轮建议

- 若有批准：按审批包执行真实稿/选题；CTA 按预演补丁应用并跑全量门禁。
- 若仍无批准：不再堆审批工具；优先做真实内容链路的阻塞分析或等用户给一条选题证据。不要为了显得忙碌继续新增功能。
