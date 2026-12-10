# BitBot 自主迭代 Backlog

更新：2026-12-10（H3.1 绝对化回归实验，v1/v2 均回滚）

北极星：Bot 驱动的一个人的内容团队 OS，每周由 Bot 自主推进到「待发、人只审批」的闭环篇数。

状态说明：`done` 已完成并有验证；`next` 本轮之后最优先；`blocked` 等人拍板；`later` 暂不做。

| 优先级 | 任务 | 状态 | 验收标准 | 证据 / 产物 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| P0 | H3 容差判定引擎 | done | `eval_generate.js` 支持 strict/robust/loose，默认 strict；有单测；不写正式 Skill | `scripts/eval_generate.js --tolerance`、`scripts/check_harness.js` 的 `[5b]` 9 项 | Harness |
| P0 | H3 容差拍板 | done | 用户选 A/B/C，或给出自己的阈值；选前不写正式 Skill | 用户 2026-12-10 选 A；`harness/decisions.md` D-010 | 用户 |
| P0 | H3 候选 20×3 + 封存题 | done | 容差定后跑候选 60 次，胜出后过 5 条封存题；失败回滚 | `harness/reports/2026-12-10-h3.md`；候选 0.8167、基线 0.6；封存 5/5 | Harness |
| P0 | H3.1 G06 绝对化回归 | done | 只改 Skill，目标是 G06 从 0/3 提升且不跌破 robust | v1/v2 均回滚；`harness/reports/2026-12-10-h3.1-diagnostics.json` | Harness |
| P0 | H3.2 单点候选：只修“否定句黑名单” | next | 只加一条约束，拆开 G06/G12 两个变量；跑 20×3 + robust | 候选文件 + 新报告 | Harness |
| P1 | 自动候选生成器 | later | 从当前 Skill + 弱项 brief 自动产出候选，不再依赖手工 `/tmp/h3-candidate.md`；候选只进演练目标 | 新脚本 + 报告 | Harness |
| P1 | 封存题自动过门 | later | 候选胜出后自动跑 heldback；掉分即拒绝写回。当前固定封存题只验审稿器，需补可生成封存 brief 或明确门禁语义 | 报告字段 + 门禁 | Harness |
| P1 | 真实发布数据回填 | later | 阅读/涨粉/留言/分享有真实值，能进内容漏斗 | `data/wechat-mp/`、`docs/qa` | 产品 + 人 |
| P2 | 云服务器部署 | later | 本地闭环稳定后再做；不因为部署打断内容产出 | 部署文档 | 人 |
| P2 | 第二可变 Skill | later | 等首个 Skill 的 H3 跑通再开，避免同时改两处 | 设计文档 | Harness |

## 本轮判断

- 用户已拍板 A/robust，H3 已闭环；H3.1 不是再改规则，而是用真实候选检验规则。
- H3.1 v1 修好 G06 但打坏 G12；v2 同时修好 G06/G12，却出现 3 个 brief 下降和 1 次数字漂移，仍被 robust 回滚。正式 Skill 未改。
- 这说明本轮候选“有局部收益但整体不稳”，不是规则错；下一轮拆成单点候选，只修“否定句黑名单”，不同时改 G06/G12。
- 自动候选生成器继续后置：候选生成不是当前瓶颈，判定稳定性和单点实验纪律才是。
- 下一轮最优先：H3.2 单点候选 + 20×3 + robust；如果仍回滚，再讨论是否要调整容差。
