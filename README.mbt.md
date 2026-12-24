# bitbot/bitbot

**Product = MoonBit kernel + multi-end hosts** (ADR 0005). Desktop is the shipping Host window; iOS/Android register the same `MachineKind` surface. Capability matrix: **234** CMs · **U-PASS=234** · **I-PASS=234** (Wave H6; CM-0705 platform-subset wording retained).

See [docs/ITERATION_DIRECTION.md](docs/ITERATION_DIRECTION.md) (当前迭代方向：模型/工具协议兼容 → 插件能力面 → 任务闭环 → 评测取舍), [docs/scaffold-status.md](docs/scaffold-status.md), [docs/capability-matrix.md](docs/capability-matrix.md), [docs/architecture-and-local-data.md](docs/architecture-and-local-data.md) (架构 + 本地数据落盘 map / local persistence map), [docs/adr/0005-course-correct-moonbit-desktop.md](docs/adr/0005-course-correct-moonbit-desktop.md), [hosts/README.md](hosts/README.md).

**用户向**：[快速上手](docs/user/quickstart.md) · [FAQ](docs/user/faq.md) · [故障排查](docs/user/troubleshooting.md)。
**参与开发**：[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md)。

> `PASS` means **implemented with test evidence**, not "a user can reach it". The per-CM
> reachability ledger is [docs/qa/product-readiness.md](docs/qa/product-readiness.md)
> (`node scripts/prove_readiness_ledger.mjs`): 29 user / 10 partial / 64 test-only / 131 wired-unitemised.
> Android is verified only for roster + one turn; do not reuse the desktop numbers there.

## Start Desktop (primary)

```bash
export PATH="$HOME/.moon/bin:$PATH"
bash scripts/start-desktop.sh
# Window: hosts/desktop (Bit Bot Desktop)
# Boot → moon run cmd/main --target native
# Chat → moon run cmd/desktop_turn --target native -- "<text>"
```

One MoonBit turn without the window:

```bash
moon run cmd/desktop_turn --target native -- "ListMachines"
moon run cmd/desktop_turn --target native -- "list connectors"
moon run cmd/desktop_turn --target native -- "reply via slack:C123 :: hi"
# ADR 0002 Host FFI 回注 (after Desktop executes shell/channel effects):
moon run cmd/desktop_turn --target native -- --apply-host-results \
  --turn-id t1 --prior-text "shell echo" \
  --result-ok true --result-kind shell --result-command "echo hi" \
  --result-stdout "hi" --result-stderr "" --result-error ""
# JSON v:1 includes machines kind desktop + ios + android
```

Multi-end machine list (no UI):

```bash
bash scripts/host_mobile_stub.sh
```

Default target is **native**. Wasm alternative: `BITBOT_MOON_TARGET=wasm`.

Kernel boot only:

```bash
moon run cmd/main --target native
```

## Check / test

```bash
export PATH="$HOME/.moon/bin:$PATH"
moon check
moon test
```

## Python Host (non-goal / demoted)

`scripts/bitbot_runtime/` + `:8765` Host UI and `deploy_local.sh` are **not** the product path. They are optional Host FFI experiments only. Do not advertise Python chat as Bit Bot.

Prefer `bash scripts/start-desktop.sh`.

Docs: [docs/qa/real-host-runtime.md](docs/qa/real-host-runtime.md) (legacy Host UI notes).

## Host smokes / H6 matrix I sweep

```bash
bash scripts/host_h0_smoke.sh all
bash scripts/host_h5_smoke.sh media
bash scripts/host_matrix_i_sweep.sh all
H6_FAST=1 bash scripts/host_matrix_i_sweep.sh all
```

Artifacts: `docs/qa/artifacts/h6-matrix-i/SUMMARY.json`

## 自动迭代定时任务

2026-12-10 创建，用于让 Bot 自己按轮推进 Harness 与内容 Skill 的自迭代，不需要人工每次触发。

- 名称：`BitBot H3 自动迭代`
- 频率：每小时一次，cron `0 * * * *`（Asia/Shanghai）
- 首次执行：`2026-12-10 22:00`；H3 已闭环，H3.1 两版候选已回滚，H3.2 v3「最后一道闸」20×3 仍被 robust 拒绝（0.85→0.9167，需 ≥0.95），正式 Skill 未改，D-011 已冻结 H3.2 单点候选；3 条选题各 3 次沙盒，规范选题 brief 后 harness `9/9`、产品 `0/9`，全部只差 A/B 误判；CTA 补丁预演 9 份草稿补丁后产品 `9/9`，提案未应用；审稿预演显示唯一 `design` 稿可过审、只缺当前 review，临时副本跑 `review → design` 后北极星 `ready_now` 0→1；第 11 轮新增 H3.3 只读诊断器和 `eval_generate --help` 参数保护；第 12 轮新增只读审批包，真实稿/CTA/选题三项均可复核；第 13 轮新增 H3.3 候选生成器，按失败簇产出 4 个候选，只生成不写正式 Skill；`combined` 20×3 + robust 基线 0.8667、候选 0.9167，`keep=false`；第 14 轮把诊断升级为 v2、从失败 run 摘原文证据做正向替换，`focus-absolute-claim` 20×3 基线 0.85、候选 0.9333，仍被 robust 拒绝，绝对化从 5 次降到 3 次；第 15 轮新增门禁可达性分析，证明 v1 即使修完失败 run 总分上限也只有 +9.16%，不可能过 +10%；v2 合并候选/基线 10 条证据后 20×3 门禁 60/60、0 下降、0 漂移，总分 3727.68（+8.92%），仍差 36.91 分；第 16 轮不降门槛，改从内容侧补分（标题 ≤22 字且含阿拉伯数字/结果词；正文 ≥30% 短句、至少 1 处引语/口语/问句/时间），同一候选连续两次 robust 通过（0.8333→0.9667 / 3765；0.8→0.9333 / 3678.35），正式 Skill 写回 `4d966ac0...`；release 文案变体第三次 0.8833→0.9167 被拒，D-013 因此要求后续写回连续两次通过
- 运行环境：本地电脑 `X的MacBook Air`
- 工作目录：`/Users/zfl/Downloads/bitbot`，分支 `feat/b8-duty-review`
- 平台限制：定时任务最小间隔为 1 小时；最初要求的 30 分钟被平台拒绝，按确认落为每小时

每轮任务会：

1. 读 `harness/reports/` 最新报告、`harness/facts.md`、`harness/decisions.md` 和 `harness/reports/auto-iterate-log.md`，先接上上一轮结论。
2. 按产品经理循环盘点未完成项：提 1–3 个候选需求，按用户价值、证据、成本、风险、可验证性排序，写清本轮验收标准。
3. H3 容差已定为 A/robust；候选仍按 20 条 brief × 3 次跑，涨分保留、跌分回滚，正式 Skill 只在证据足够时写回。H3.1 两版候选、H3.2 v3「最后一道闸」均被回滚，正式 Skill 未改。
4. 每轮用 `node scripts/north_star.js --write` 记一次北极星账本：本周待发/已发/新建/选题池/目标卡点；只读 data，不改产品状态。
5. 需要验证“选题能不能写到待发”时，用 `node scripts/wechat_sandbox.js --topic h3.1-stats --repeats 3` 在临时 dataRoot 跑，不写真实 `data/wechat-mp/`；3 条选题的覆盖结果见 `harness/reports/2026-12-10-sandbox-coverage.md`。
6. 执行 `eval_wechat --all`、`harness_audit`、`check_harness`；涉及代码或 Skill 时再跑 `moon test` 和 `gate --all`。
7. 把结论、验证结果、产物路径、未完成项追加到 `harness/reports/auto-iterate-log.md`，并维护 `harness/reports/auto-iterate-backlog.md`。
8. 只改 `harness/`、`docs/`、`scripts/`；不碰 `COLLAB-RULES.md`、未提交的 MoonBit 改动和产品代码；不 `git add -A`，不自动 push。
9. 遇到需要人拍板的关键取舍，停止有争议的修改，在记录和回复开头写「需要你拍板」，列选项和影响，不替人决定。

复核方式：

1. 打开豆包「定时任务」列表，按名称找到 `BitBot H3 自动迭代`。
2. 查看下次执行时间、最近运行记录和运行环境是否为本地电脑。
3. 需要暂停、恢复或改频率时，在该任务里操作；改频率时保持 `cron` 类型。
4. 如果平台以后支持小于 1 小时的间隔，再把 `0 * * * *` 改成 `*/30 * * * *`；当前不要改，平台会拒绝。
