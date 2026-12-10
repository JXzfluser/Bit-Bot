# BitBot 自主迭代 Backlog

更新：2026-12-11（第 15 轮：门禁可达性 + v2 证据合并；v2 门禁 60/60、0 下降、0 漂移，总分 +8.92% 仍差 36.91 分，robust 总分门待拍板；真实稿/CTA/选题仍等拍板）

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
| P0 | 按候选 1 入池并立稿 | blocked | 用户授权且 A/B 阻塞解除后 `topics.add → topics.promote → 初稿 → review`；本周待发 ≥1 | 3 条选题 harness 均 3/3；候选 1 为 H3.1 统计陷阱 | 产品 + Harness |
| P0 | H3.2 单点候选：否定句黑名单 | blocked | D-011 冻结；继续同版刷补丁收益低；解冻需容差/评审规则拍板或 H3.3 生成器给出可解释方案 | H3.1 v2 基线 0.8833、候选 0.95；H3.2 v3 0.85→0.9167；正式 Skill 未改 | 用户 + Harness |
| P0 | H3.2 v3 最后一道闸候选验证 | done | 20 条 brief × 3 次 + robust；候选不过门即回滚，正式 Skill 不变 | `harness/candidates/2026-12-10-h3.2-final-gate.md`、`harness/reports/2026-12-10-h3.2-v3-rejected.md`、`...-diagnostics.json`；基线 0.85/3373.35，候选 0.9167/3553，`keep=false` | Harness |
| P0 | H3.3 评测诊断器 | done | 只读 `h2-last-run.json`，输出 brief 降幅、逐次失败、候选失败簇和修复动作；`--write` 写 md/json；不调模型、不改 Skill/data | `scripts/eval_diagnose.js`、`harness/reports/2026-12-11-h3.3-diagnostics.md/.json`；失败簇 `absolute_claim` 2、`body_too_short` 2、`title_too_long` 1；`check_harness` 61/0 | Harness |
| P0 | 评测脚本参数安全 | done | `eval_generate --help` 不跑基线、不覆盖 H2.1；未知参数退出 2；补单测 | `scripts/eval_generate.js`、`scripts/check_harness.js` `[5f]`；H2.1 报告 hash 不变 | Harness |
| P0 | 一页审批包 | done | 只读生成真实稿/CTA/选题三项，含前置检查、命令、预期、回滚；不执行写入 | `scripts/approval_pack.js`、`harness/reports/2026-12-11-approval-pack.md/.json`、`approval-pack-latest.md/.json`；三项均 `ready_to_apply`；`check_harness` 71/0 | Harness |
| P0 | H3.2 单点候选冻结 | done | 用 D-011 记录连续三次被拒证据；不再同版 Skill 刷黑名单；正式 Skill 保持 `83095d5c...` | `harness/decisions.md` D-011、`harness/reports/2026-12-10-h3.2-v3-rejected.md` | 产品 + Harness |
| P0 | 公众号凭证 / 关闭 dry-run | blocked | 能拿到真 `media_id`，稿子能进真草稿箱；不伪造 | 连接 appid 末四位 `7cd1`；当前 `dry_run=true` | 用户 |
| P0 | H3.3 候选生成器 v0 | done | 从诊断失败簇生成单点/合并候选；只写 `harness/candidates/`，不调模型、不评估、不写正式 Skill；未知失败码不编规则 | `scripts/candidate_gen.js`、`harness/reports/2026-12-11-h3.3-candidate-plan.md/.json`、4 个 `2026-12-11-h3.3-*.md`；`check_harness` 85/0 | Harness |
| P0 | 评估 combined 生成候选 | done | 20×3 + robust；不过门就记录失败簇，不写正式 Skill | `2026-12-11-h3.3-combined-result.md`；基线 0.8667 / 3392.99，候选 0.9167 / 3539.67，`keep=false`；absolute_claim 5 次 | Harness |
| P0 | H3.3 候选生成器 v1 | done | 从失败 run 抽取具体句子，按上下文生成正向替换；不靠黑名单枚举；仍只写 `harness/candidates/` | `scripts/eval_diagnose.js` v2、`scripts/candidate_gen.js`、`harness/reports/2026-12-11-h3.3-v1-focus-result.md`；`check_harness` 96/0 | Harness |
| P0 | 评估 v1 focus-absolute-claim | done | 20×3 + robust；不过门就记录失败簇和下降 brief，不写正式 Skill | `2026-12-11-h3-592d3024.md`、`2026-12-11-h3.3-v1-diagnostics.md/.json`；基线 0.85/3381.34，候选 0.9333/3537.98，`keep=false`；绝对化 5→3，g05/g13 下降 | Harness |
| P0 | 门禁可达性分析 | done | 诊断先算「剩余失败 run 全修到当前通过均分」的总分上限；上限低于 +10% 时直接标不可达，避免盲目再跑 20×3 | `scripts/eval_diagnose.js` 的 `gate_feasibility`；v1 上限 3691.05（+9.16%），低于 3719.47；`check_harness` 111/0 | Harness |
| P0 | H3.3 v2 证据合并 | done | 候选侧证据优先、基线侧补齐；最多 5 条正向替换；仍只写候选，不写正式 Skill | `scripts/candidate_gen.js` v2、`2026-12-11-h3.3-v2-diagnostics.md/.json`、`2026-12-11-h3.3-candidate-plan.md`；合并 10 条证据 | Harness |
| P0 | 评估 v2 focus-absolute-claim | done | 20×3 + robust；记录门禁、总分、下降 brief、漂移和 A/B | `2026-12-11-h3.3-v2-focus.md`、`...-v2-focus-diagnostics.md/.json`；基线 0.8833/3422.35，候选 1.0/3727.68，60/60、0 下降、0 漂移，总分 +8.92%，差 36.91，`keep=false` | Harness |
| P0 | H3 robust 总分门槛复核 | blocked | 用户拍板 A 降到 +5% / B 保留 +10% 但增加门禁等效通道 / C 人工 override / D 继续追 1% 总分 | v2 已经 60/60、0 下降、0 漂移；`2026-12-11-h3.3-v2-result.md` 四个选项与影响 | 用户拍板 |
| P1 | H3.3 v3 human-detail 候选 | later | 只有选 D 才做；目标把通过 run 均分从 186.38 提到 188.23；需接受可能重新引入门禁失败 | v2 总分差 36.91；`gate_feasibility.required_pass_run_avg` | Harness |
| P1 | H3.3 成本语境 / 标题候选 | later | 分别评审“最便宜”正向写法与 title buffer，不把两类风险压进一个合并候选 | v1 g05 `最便宜`、g13 `title_too_long` | Harness + 产品 |
| P1 | 封存题自动过门 | later | 候选胜出后自动跑 heldback；掉分即拒绝写回。当前固定封存题只验审稿器 | 报告字段 + 门禁 | Harness |
| P1 | 真实发布数据回填 | later | 阅读/涨粉/留言/分享有真实值，能进内容漏斗 | `data/wechat-mp/`、`docs/qa` | 产品 + 人 |
| P2 | 收紧「没选 B」既有误判 | later | `我选了 A 方案，没选 B` 不应被当成 A/B 选择题；不能误伤合法「选 A」 | `harness/evals/wechat/cta-cases.json` 的 `known_issues`；需单独评估 `选\s*[ABC]` 的负向语境 | Harness |
| P2 | 云服务器部署 | later | 本地闭环稳定后再做；不因为部署打断内容产出 | 部署文档 | 人 |
| P2 | 第二可变 Skill | later | 等首个 Skill 的 H3 跑通再开，避免同时改两处 | 设计文档 | Harness |

## 本轮判断

- 第 14 轮已完成；第 15 轮没有直接再刷一个候选，而是先回答「robust 还值不值得跑」。
- 新增 `gate_feasibility`：先算「剩余失败 run 全修到当前通过 run 均分」的总分上限。v1 的 4 个失败 run 即使全修到 184.55，总分上限也只有 3691.05（+9.16%），低于 3719.47（+10%），说明单点修失败 run 不可能过门。
- v2 合并候选侧 3 条 + 基线侧 7 条证据，去重后生成 5 条正向替换；20×3 基线 0.8833/3422.35，候选 1.0/3727.68，60/60 门禁、0 下降、0 漂移、0 A/B 误拦，但总分 +8.92%，仍差 36.91 分。
- 关键判断：这不是「候选内容不行」，而是「总分门与门禁门不同步」。候选已经没有失败 run，总分上限就是当前 3727.68；要过 +10%，需要所有 run 均分从 186.38 提到 188.23。
- 没有擅自改 D-010。`2026-12-11-h3.3-v2-result.md` 给出 A/B/C/D 四个选项，建议 B（保留 +10%，增加门禁等效通道），但等用户拍板。
- 正式 Skill 仍是 `83095d5c...`；产品代码、真实 `data/` 未写；真实内容闭环仍是待发 0、已发 0、新建 0、选题池 0，阻塞仍在用户拍板和 `dry_run`。
