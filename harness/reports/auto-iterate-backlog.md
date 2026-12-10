# BitBot 自主迭代 Backlog

更新：2026-12-10（H3 第 3 轮，用户拍板 A）

北极星：Bot 驱动的一个人的内容团队 OS，每周由 Bot 自主推进到「待发、人只审批」的闭环篇数。

状态说明：`done` 已完成并有验证；`next` 本轮之后最优先；`blocked` 等人拍板；`later` 暂不做。

| 优先级 | 任务 | 状态 | 验收标准 | 证据 / 产物 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| P0 | H3 容差判定引擎 | done | `eval_generate.js` 支持 strict/robust/loose，默认 strict；有单测；不写正式 Skill | `scripts/eval_generate.js --tolerance`、`scripts/check_harness.js` 的 `[5b]` 9 项 | Harness |
| P0 | H3 容差拍板 | done | 用户选 A/B/C，或给出自己的阈值；选前不写正式 Skill | 用户 2026-12-10 选 A；`harness/decisions.md` D-010 | 用户 |
| P0 | H3 候选 20×3 + 封存题 | done | 容差定后跑候选 60 次，胜出后过 5 条封存题；失败回滚 | `harness/reports/2026-12-10-h3.md`；候选 0.8167、基线 0.6；封存 5/5 | Harness |
| P1 | 自动候选生成器 | next | 从当前 Skill + 弱项 brief 自动产出候选，不再依赖手工 `/tmp/h3-candidate.md`；候选只进演练目标 | 新脚本 + 报告 | Harness |
| P1 | 封存题自动过门 | next | 候选胜出后自动跑 heldback；掉分即拒绝写回。当前固定封存题只验审稿器，需补可生成封存 brief 或明确门禁语义 | 报告字段 + 门禁 | Harness |
| P1 | 真实发布数据回填 | later | 阅读/涨粉/留言/分享有真实值，能进内容漏斗 | `data/wechat-mp/`、`docs/qa` | 产品 + 人 |
| P2 | 云服务器部署 | later | 本地闭环稳定后再做；不因为部署打断内容产出 | 部署文档 | 人 |
| P2 | 第二可变 Skill | later | 等首个 Skill 的 H3 跑通再开，避免同时改两处 | 设计文档 | Harness |

## 本轮判断

- 用户已拍板 A/robust，H3 从「等阈值」进入「可执行判定」。
- 本轮先定容差，再跑 20×3 候选；候选胜出后才写回正式 Skill，写回后复验全绿。
- 封存题 5/5 通过，但它只验审稿器回归，不是候选生成质量；下一轮要把这条语义补清楚，避免把 5/5 当成候选过封存。
- 下一轮最优先：自动候选生成器 v0，从弱项 brief 生成候选，仍然只进演练目标，不自动写回。
