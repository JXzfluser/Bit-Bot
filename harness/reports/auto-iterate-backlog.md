# BitBot 自主迭代 Backlog

更新：2026-12-10（第 8 轮：北极星待发口径修正；A/B 仍是产品 blocker）

北极星：Bot 驱动的一个人的内容团队 OS，每周由 Bot 自主推进到「待发、人只审批」的闭环篇数。

状态说明：`done` 已完成并有验证；`next` 下一轮最优先；`blocked` 等人拍板或等凭证；`later` 暂不做。

| 优先级 | 任务 | 状态 | 验收标准 | 证据 / 产物 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| P0 | 北极星周账本 | done | 只读 data，输出本周待发/已发/新建/选题/阅读/目标卡点；支持 `--json`、`--write` | `scripts/north_star.js`、`harness/reports/north-star-latest.md` | Harness |
| P0 | 待发口径修正 | done | `design/publish` 只有当前 `review.ok`、`draft_sha1` 匹配当前 draft、`article.html` 存在才算待发；不能把缺审稿的 design 报成待发 | `scripts/north_star.js`、`scripts/check_harness.js`（40/0）、`harness/reports/2026-12-10-north-star-readiness.md`；真实账本 `ready_now 1→0`、`not_ready 1 review_missing` | Harness |
| P0 | 内容链路沙盒 | done | 临时 dataRoot 跑候选 1 的入池→立稿→生成→审稿；不写真实 data | `scripts/wechat_sandbox.js`、`harness/reports/2026-12-10-content-sandbox.md` | Harness |
| P0 | 三选题沙盒覆盖 | done | 3 条选题各 3 次；区分内容侧绝对化与产品 A/B；不写真实 data | 原始 brief harness `6/9`，规范 facts/avoid 后 `9/9`；报告 `2026-12-10-sandbox-coverage.md` | Harness |
| P0 | 选题 brief 红线词规范化 | done | facts 不写「唯一」「100%」等红线 token；avoid 给具体替换句 | `harness/evals/wechat/topic-candidates.json`；thin-shell/zero-topics 从 2/3、1/3 升到 3/3 | Harness |
| P0 | CTA 补丁预演 | done | 不改产品代码，预演 `CTA_PATTERNS` 只放宽 A./B.；9 份真实草稿补丁后产品 `9/9`，合成正负例 `8/8` | `scripts/cta_patch_probe.js`、`harness/evals/wechat/cta-cases.json`、`harness/reports/2026-12-10-cta-probe.md` | Harness |
| P0 | 产品 A/B 误判 | blocked | 正常 `A. ... B. ...` 不再被判 `no_ab_cta`；改动仅一处并补单测 | 3 选题 × 3 次 harness `9/9`、产品 `0/9`，全部只差 `no_ab_cta`；补丁预演 9/9、8/8；`hosts/shared/wechat_pipeline.js` 的 `CTA_PATTERNS` | 用户拍板 |
| P0 | 3 条一手证据选题候选 | blocked | 每条有标题、类型、证据路径、钩子、风险；不写 `topics.json` | `harness/reports/2026-12-10-topic-candidates.md`、`harness/evals/wechat/topic-candidates.json`（已做红线词规范化） | 用户授权 |
| P0 | 按候选 1 入池并立稿 | next | 用户授权且 A/B 阻塞解除后 `topics.add → topics.promote → 初稿 → review`；本周待发 ≥1 | 3 条选题 harness 均 3/3；候选 1 为 H3.1 统计陷阱 | 产品 + Harness |
| P0 | H3.2 单点候选：否定句黑名单 | blocked | 只加一条约束，跑 20×3 + robust；当前 robust 下不可胜出 | 需先拍板容差；H3.1 v2 基线 0.8833、候选 0.95 | 用户 + Harness |
| P0 | 公众号凭证 / 关闭 dry-run | blocked | 能拿到真 `media_id`，稿子能进真草稿箱；不伪造 | 连接 appid 末四位 `7cd1`；当前 `dry_run=true` | 用户 |
| P1 | 自动候选生成器 | later | 从当前 Skill + 弱项 brief 自动产出候选，只进演练目标 | 新脚本 + 报告 | Harness |
| P1 | 封存题自动过门 | later | 候选胜出后自动跑 heldback；掉分即拒绝写回。当前固定封存题只验审稿器 | 报告字段 + 门禁 | Harness |
| P1 | 真实发布数据回填 | later | 阅读/涨粉/留言/分享有真实值，能进内容漏斗 | `data/wechat-mp/`、`docs/qa` | 产品 + 人 |
| P2 | 收紧「没选 B」既有误判 | later | `我选了 A 方案，没选 B` 不应被当成 A/B 选择题；不能误伤合法「选 A」 | `harness/evals/wechat/cta-cases.json` 的 `known_issues`；需单独评估 `选\s*[ABC]` 的负向语境 | Harness |
| P2 | 云服务器部署 | later | 本地闭环稳定后再做；不因为部署打断内容产出 | 部署文档 | 人 |
| P2 | 第二可变 Skill | later | 等首个 Skill 的 H3 跑通再开，避免同时改两处 | 设计文档 | Harness |

## 本轮判断

- 北极星账本此前的 `ready_now = 1` 是错的：唯一 `design` 稿没有当前 `review.json`，不能算待发。第 8 轮已改为「当前 review 匹配 + 有排版 HTML」才算，真实值变为 `ready_now = 0`、`not_ready = 1 review_missing`。
- 这次修正让指标更难看，但更可信；不要把“阶段名到了 design”当成“人可以直接审批”。
- A/B 仍是产品 blocker；选题池仍是 `0`，真实入池仍需授权。
- 下一轮最优先：用户选那篇 `design` 稿「重审 / 回退 / 暂不动」，以及 A/B 方案。若允许重审，只跑 `reviewArticle`，确认 `review.ok` 和 sha1 匹配；通过前不写 `topics.json`、不改正式 Skill。
