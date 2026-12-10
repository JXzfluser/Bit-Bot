# BitBot 自主迭代 Backlog

更新：2026-12-10（第 9 轮：真实稿审稿预演；临时副本证明 review+design 后 ready 0→1）

北极星：Bot 驱动的一个人的内容团队 OS，每周由 Bot 自主推进到「待发、人只审批」的闭环篇数。

状态说明：`done` 已完成并有验证；`next` 下一轮最优先；`blocked` 等人拍板或等凭证；`later` 暂不做。

| 优先级 | 任务 | 状态 | 验收标准 | 证据 / 产物 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| P0 | 北极星周账本 | done | 只读 data，输出本周待发/已发/新建/选题/阅读/目标卡点；支持 `--json`、`--write` | `scripts/north_star.js`、`harness/reports/north-star-latest.md` | Harness |
| P0 | 待发口径修正 | done | `design/publish` 只有当前 `review.ok`、`draft_sha1` 匹配当前 draft、`article.html` 存在才算待发；不能把缺审稿的 design 报成待发 | `scripts/north_star.js`、`scripts/check_harness.js`（47/0）、`harness/reports/2026-12-10-north-star-readiness.md`；真实账本 `ready_now 1→0`、`not_ready 1 review_missing` | Harness |
| P0 | 真实稿审稿预演 | done | 只读真实稿，复用生产 `reviewContent`；回答能否过审、当前 review 状态、重审是否会打回阶段；不写 review、不改 stage | `scripts/review_preview.js`、`harness/reports/2026-12-10-review-preview.md`、`review-preview-latest.md/.json`；design 稿 653 字、人味 84、blocker 0、`review_missing`、下一步 `review_then_design` | Harness |
| P0 | 真实稿 review+design 修复 | blocked | 用户批准后对真实稿执行 `wx.js review` + `wx.js design`；真实 `ready_now` 从 0→1，review 绑定当前 draft sha1 | 临时 dataRoot 已验证：预演 `ready_now:true`、北极星 `ready_now:1`、`ready_this_week:1`；真实 data 未写 | 用户拍板 |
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

- 第 9 轮只读预演确认：唯一 `design` 稿正文 653 字、人味 84、blocker 0，当前 review `missing`，下一步是 `review_then_design`，不是修内容。
- 临时 `dataRoot` 已验证真实修复路径：`review → design` 后预演 `ready_now:true`、北极星 `ready_now:1`、`ready_this_week:1`；真实 data 未写。
- 这篇文末已有「选 A 还是 B」，不需要产品 A/B 补丁；A/B 误判仍影响沙盒生成稿，仍是 P0 blocker。
- 下一轮最优先：用户批准对真实稿执行 `review` + `design`；批准后先写入 review、再重排，最后刷新北极星，预期 `ready_now=1`。若用户暂不动，则维持 `ready_now=0`，不替用户写真实 review。
