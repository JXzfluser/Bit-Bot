# 第 60 轮：界面里走完需求闭环（建单 → 开工 → 关单），以及三处「看着能用其实是死的」

日期：2026-12-13　分支：feat/b8-duty-review　轮次：#48 → #49 → #50（#51 重复关闭）

## 用户要什么

「继续把页面处理好，在界面去走一个闭环」。翻译成判据：**建单、开工（认领 + 落施工单）、关单（现跑门禁取证）三步都能在桌面 App 的需求卡上点完，不用回终端。**

## 做了什么

1. 服务端三个写方法：`issue.claim`（spawn `drain --apply --issue <n> --round <r>`）、`issue.close`（spawn `close <n> --auto-evidence`，900s）、`issue.patrol`。都不在 runtime 里重写「怎么判证据」。
2. 卡片动作条：按状态显隐——待接/已分工 → 「开工（认领 + 施工单）」；开发中 → 「关单（现跑门禁取证）」；已关 → 整条收起，状态写「已关（bot:done）」。
3. 跟进已有的单：对话里输 `#48` / `跟进 #48` 就把卡挂到那张单上（只读状态，不新建）。
4. 文案全走 i18n（zh-CN / zh-TW / en 三套，带 `{why}` / `{err}` 插值），`prove_copy_contract` 15/0。

## 三个真 bug（都是「界面看着正常、其实没反应」）

| # | 现象 | 真因 | 修法 | 回归 |
|---|---|---|---|---|
| 1 | 点「开工」/「关单」毫无反应，连文案都不变 | 卡内 `t` 被输入框变量遮蔽 → `Uncaught TypeError: t is not a function`，handler 在第一句就死 | 文案改走别名 `tr()`，并禁止 IIFE 里出现裸 `t("issueCard...` | `prove_issue_desk` D39 / D39b（正反对照） |
| 2 | 界面点关单必然「证据没过」，同一条命令在 shell 里 64/64 | runtime 与 gate 的 spawn 子进程继承了 `BITBOT_RUNTIME_PORT` / `BITBOT_DATA_ROOT`，`gate --all` 里那些「自起一个 runtime」的门禁撞在同一个端口/数据根上，凭空红 3~4 组 | runtime 侧 `cleanEnv()` 与 `gate.js` 双侧剥掉 `BITBOT_` 前缀 | `prove_runtime_server` W-ENV；实测污染环境下 `gate --all` 也 64/64 |
| 3 | 关单失败只说「没过」，人还得回终端重跑才知道为什么 | `close` 已经把 `out` 带回来了，但 UI 没用；即使塞进详情，也会被每 5s 的 `tick()` 重建 `detail` 冲掉 | 失败时把 `out` 末行直接写到卡上、全文存 `lastOut` 由 `renderDetail` 贴回；`prove_issue_desk` D40 / D40b | D40 / D40b |
| 4 | 门禁偶发 SD-01 红（`data/desktop/sessions.json` 一变就红） | 用户自己开着的桌面 App 在持续追写会话账本 | 判据改成「2.5s 内还会再变才算活着的 app 写的」，门禁写完就收手，真 app 会继续写 | `prove_stage_artifact_contract` SD-01 detail 会写明是 app 在写 |

## 真机走完的那一遍（截图是界面，不是终端）

1. 卡片里建单 → **#48**（先建单后实现，避免自证）。
2. 输 `#50` 挂卡 → 点「开工（认领 + 施工单）」→ 卡变「#50 · 开发中 · 施工单：已有（harness/reports/issue-queue/50.md）」。
3. 点「关单（现跑门禁取证）」→ 卡上先写「跑门禁取证中…（约 1 分钟，别关窗口）」→ 约 100s 后 **#50 CLOSED / bot:done**，动作条收起，详情里留着施工单与 GitHub 链接。
4. `#51` 是排查 `open` 卡住时在 shell 补建的同一需求，按重复 `not planned` 关闭，评论写明证据以 #50 为准。

截图：`/tmp/loop-f-card.png`（卡里填好）、`/tmp/loop-g-filed.png`（建出 #50）、`/tmp/loop-h-claiming.png`（开工中）、`/tmp/loop-i-building.png`（开发中 + 施工单）、`/tmp/loop-j-closed.png`（已关）。

## 验证

- `node scripts/eval_wechat.js --all`：PASS
- `node scripts/harness_audit.js`：47/0
- `node scripts/check_harness.js`：128/0
- `node scripts/gate.js --all`：**64/64**（在「故意 export 了 BITBOT_RUNTIME_PORT」的环境里也 64/64）
- `prove_issue_desk` 81 → **85/0**；`prove_runtime_server` 293 → **294/0**；`prove_copy_contract` 15/0
- 关闭：#48（79efc227）、#49（91b5a409）、#50（4d3caf01，界面里点完的）、#51（重复，not planned）

## 诚实边界 / 没做完

- `issue.open` 从界面发起时慢到 60s+，本轮先用 `#50` 挂卡继续（单最终还是建出来了，但卡片停在「在建单…」很久）。**下一轮第一优先：查 open 的慢与超时**（gh 调用链 + 卡片超时兜底）。
- 关单失败原因的「自动归类」（门禁红 → 具体哪条）还只是把末行贴上来，没做结构化解析。
- 这轮的演示是「先做后建单」：功能本身在第 3 步已经实现，才补的 #50；报告如实写，不假装是先接单再开工。
- 桌面 App 从 `hosts/desktop` 目录启动时 `moon run cmd/desktop_turn` 找不到路径（发消息失败）；从仓库根 `./hosts/desktop/node_modules/.bin/electron hosts/desktop` 启动才正常。启动方式要写进产品说明，不然用户从图标打开就撞这个。
