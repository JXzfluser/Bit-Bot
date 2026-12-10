# BitBot 自主迭代 Backlog

更新：2026-12-10（第 5 轮：内容链路沙盒；产品 A/B 误判成为真实待发 blocker）

北极星：Bot 驱动的一个人的内容团队 OS，每周由 Bot 自主推进到「待发、人只审批」的闭环篇数。

状态说明：`done` 已完成并有验证；`next` 下一轮最优先；`blocked` 等人拍板或等凭证；`later` 暂不做。

| 优先级 | 任务 | 状态 | 验收标准 | 证据 / 产物 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| P0 | 北极星周账本 | done | 只读 data，输出本周待发/已发/新建/选题/阅读/目标卡点；支持 `--json`、`--write` | `scripts/north_star.js`、`harness/reports/north-star-latest.md` | Harness |
| P0 | 内容链路沙盒 | done | 临时 dataRoot 跑候选 1 的入池→立稿→生成→审稿；不写真实 data | `scripts/wechat_sandbox.js`、`harness/reports/2026-12-10-content-sandbox.md` | Harness |
| P0 | 产品 A/B 误判 | blocked | 正常 `A. ... B. ...` 不再被判 `no_ab_cta`；改动仅一处并补单测 | 沙盒 harness 3/3、产品 0/3；`hosts/shared/wechat_pipeline.js` 的 `CTA_PATTERNS` | 用户拍板 |
| P0 | 3 条一手证据选题候选 | blocked | 每条有标题、类型、证据路径、钩子、风险；不写 `topics.json` | `harness/reports/2026-12-10-topic-candidates.md`、`harness/evals/wechat/topic-candidates.json` | 用户授权 |
| P0 | 按候选 1 入池并立稿 | next | 用户授权且 A/B 阻塞解除后 `topics.add → topics.promote → 初稿 → review`；本周待发 ≥1 | 沙盒草稿 3 份；候选 1 为 H3.1 统计陷阱 | 产品 + Harness |
| P0 | H3.2 单点候选：否定句黑名单 | blocked | 只加一条约束，跑 20×3 + robust；当前 robust 下不可胜出 | 需先拍板容差；H3.1 v2 基线 0.8833、候选 0.95 | 用户 + Harness |
| P0 | 公众号凭证 / 关闭 dry-run | blocked | 能拿到真 `media_id`，稿子能进真草稿箱；不伪造 | 连接 appid 末四位 `7cd1`；当前 `dry_run=true` | 用户 |
| P1 | 自动候选生成器 | later | 从当前 Skill + 弱项 brief 自动产出候选，只进演练目标 | 新脚本 + 报告 | Harness |
| P1 | 封存题自动过门 | later | 候选胜出后自动跑 heldback；掉分即拒绝写回。当前固定封存题只验审稿器 | 报告字段 + 门禁 | Harness |
| P1 | 真实发布数据回填 | later | 阅读/涨粉/留言/分享有真实值，能进内容漏斗 | `data/wechat-mp/`、`docs/qa` | 产品 + 人 |
| P2 | 云服务器部署 | later | 本地闭环稳定后再做；不因为部署打断内容产出 | 部署文档 | 人 |
| P2 | 第二可变 Skill | later | 等首个 Skill 的 H3 跑通再开，避免同时改两处 | 设计文档 | Harness |

## 本轮判断

- 沙盒证明：当前 Skill 能写，候选 1 在 harness 口径 `3/3` 过审，人味 `88/80/75`。
- 真实待发卡在产品审稿器：正常 `A. ... B. ...` 3 次都被判 `no_ab_cta`，产品审稿 `0/3`。
- 第一次沙盒 `0/3` 是内容侧 facts 的 `100%` 命中产品红线；改成 `3/3` 后消失，说明候选 facts 要先去红线 token。
- 下一轮最优先：用户拍板 A/B 误判怎么解；在此之前不写真实 `topics.json`，不碰产品代码。
