# BitBot 自主迭代 Backlog

更新：2026-12-10（第 4 轮：北极星账本 + 选题候选；H3.2 等容差拍板）

北极星：Bot 驱动的一个人的内容团队 OS，每周由 Bot 自主推进到「待发、人只审批」的闭环篇数。

状态说明：`done` 已完成并有验证；`next` 下一轮最优先；`blocked` 等人拍板或等凭证；`later` 暂不做。

| 优先级 | 任务 | 状态 | 验收标准 | 证据 / 产物 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| P0 | 北极星周账本 | done | 只读 data，输出本周待发/已发/新建/选题/阅读/目标卡点；支持 `--json`、`--write` | `scripts/north_star.js`、`harness/reports/north-star-latest.md` | Harness |
| P0 | 3 条一手证据选题候选 | blocked | 每条有标题、类型、证据路径、钩子、风险；不写 `topics.json` | `harness/reports/2026-12-10-topic-candidates.md` | 用户授权 |
| P0 | 按候选 1 入池并立稿 | next | 用户授权后 `topics.add → topics.promote → 初稿 → review`；本周待发 ≥1 | 待执行；候选 1 为 H3.1 统计陷阱 | 产品 + Harness |
| P0 | H3.2 单点候选：否定句黑名单 | blocked | 只加一条约束，跑 20×3 + robust；当前 robust 下不可胜出 | 需先拍板容差；H3.1 v2 基线 0.8833、候选 0.95 | 用户 + Harness |
| P0 | 公众号凭证 / 关闭 dry-run | blocked | 能拿到真 `media_id`，稿子能进真草稿箱；不伪造 | 连接 appid 末四位 `7cd1`；当前 `dry_run=true` | 用户 |
| P1 | 自动候选生成器 | later | 从当前 Skill + 弱项 brief 自动产出候选，只进演练目标 | 新脚本 + 报告 | Harness |
| P1 | 封存题自动过门 | later | 候选胜出后自动跑 heldback；掉分即拒绝写回。当前固定封存题只验审稿器 | 报告字段 + 门禁 | Harness |
| P1 | 真实发布数据回填 | later | 阅读/涨粉/留言/分享有真实值，能进内容漏斗 | `data/wechat-mp/`、`docs/qa` | 产品 + 人 |
| P2 | 云服务器部署 | later | 本地闭环稳定后再做；不因为部署打断内容产出 | 部署文档 | 人 |
| P2 | 第二可变 Skill | later | 等首个 Skill 的 H3 跑通再开，避免同时改两处 | 设计文档 | Harness |

## 本轮判断

- 北极星账本给出硬数：本周待发 `0`、已发 `0`、新建 `0`、选题池 `0`，目标 `blocked`。
- 当前瓶颈不是 H3 分数，而是没有带证据的题可写；所以先把选题候选备好，再谈 Skill 自改。
- H3.2 在 robust 的 `+10` 门槛下没有可胜出的单点候选：基线 `0.8833` 时单条 brief 最多加 `1.67` 个百分点。继续跑只会制造假进度，先等容差拍板。
- 下一轮最优先：用户授权候选 1 入池后，直接跑到 `design`，让本周闭环从 `0` 变 `1`。
