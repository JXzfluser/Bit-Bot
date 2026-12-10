# 已核实的事实

每条带日期与来源；没有来源的不要写进来。

## 项目

- 2026-12-09：运行时 HTTP 面 124 个方法；`goal` 工具已在真实回合中被 Bot 调用，
  能 `list`、`block` 并写 evidence。来源：`docs/goal-loop.md`、`data/goals/goals.json`。
- 2026-12-09：代码门禁 `moon test` 460/460、runtime prove 293/0、pipeline 83/0、
  `gate --all` 33/33。来源：本机执行记录。
- 2026-12-04：两篇真实文章已跑过流水线；其中《Agent 接手周报后，我每周省下 90 分钟》
  正文 653 字、人味分 84、审稿无 blocker。来源：`data/wechat-mp/articles/`。
- 2026-12-10：H2 生成评测 3 条 brief × 3 次；基线 8/9 过审（0.889），
  降级候选 1/6（0.167）；正式 `wechat-writer/SKILL.md` sha1 未变。
  来源：`harness/reports/2026-12-10-h2.md`。

- 2026-12-10：H2.1 生成评测 20 条 brief × 3 次（60 次）；基线门禁通过 35/60
  （0.5833），总分 2496.34，人味均分 76.78；数字漂移 blocker 0/60 触发，
  单测用「facts 只允许 124、正文写 117」验证会拦；A/B 放宽后 0/60 次仍被
  `no_ab_cta` 拦。来源：`harness/reports/2026-12-10-h2.1.md`。

- 2026-12-10：`eval_generate.js` 支持 `--tolerance strict|robust|loose`，默认
  strict；`check_harness` 34/0、`gate --all` 33/33、`moon test` 460/460。
  用 `/tmp/h3-last-run.json` 回放，strict 拒绝候选，robust/loose 保留候选；
  当时正式 `wechat-writer/SKILL.md` 未改，后续 H3 拍板后才写回。来源：`harness/reports/auto-iterate-log.md`。

- 2026-12-10：H3 容差拍板为 A/robust。正式跑 20 条 brief × 3 次：基线
  门禁 0.6、总分 2532.68、人味 76.73；候选门禁 0.8167、总分 3294.66、
  人味 88.52；候选 0 次生成失败、0 次数字漂移、0 次 A/B 误拦。唯一
  下降是 `g06-thin-shell` 33.3% → 0%，正好等于 robust 上限。来源：
  `harness/reports/2026-12-10-h3.md`。

- 2026-12-10：H3 候选已写回正式 `harness/skills/wechat-writer/SKILL.md`，
  sha1 `1bc21155d395a6cae4e19103aeb782ac1cacd264` →
  `83095d5cc1910dcdb4bb12dfcfe45cd1ac230c42`。写回后复验：公开 20/20、
  封存 5/5、audit 47/0、check 34/0、moon 460/460、gate 33/33。来源：
  `harness/reports/2026-12-10-h3.md`、本机验证日志。

- 2026-12-10：固定封存题 5 条 `eval_wechat --heldback` 通过 5/5，但它验证的是
  审稿器回归，不是候选生成质量；封存题没有可生成 brief，不能把 5/5 当成
  候选在封存题上重新生成的证据。来源：`harness/evals/wechat/heldback.jsonl`。

## 公众号

- 连接 appid 末四位 `7cd1`，当前 `dry_run=true`，群发确认开启。来源：本机连接配置。
- 真实文章目录：`data/wechat-mp/articles/`；草稿为 `draft.md`，状态为 `state.json`。

## 未核实 / 待补

- 阅读数据、涨粉、留言、分享的真实回填值。
- 云服务器部署成本与域名备案路径。
- 手机端在真实机型上的表现。
