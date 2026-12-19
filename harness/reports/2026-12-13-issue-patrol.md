# 第 55 轮：需求进来之后，谁去接（巡检 drain）

问题不是「怎么建 issue」，是「建完之后谁动」。前四轮把入口、页面、产品 origin 都做通了，
但每一单仍要有人在对话里喊一句「开工」才会被认领 —— 那不是自动化，是我手动。

## 这轮做了什么

- `scripts/issue_loop.js` 加 `drain`：一轮扫 `bot:queued` → 出四角色计划 → **直接认领** → 落一张施工单
  `harness/reports/issue-queue/<n>.md`（四角色分工、四条关单闸、开工命令）。默认 dry-run。
- `scripts/issue_desk.js` 加巡检：`GET /api/patrol` 读状态、`POST /api/patrol` 手动扫一次；
  进程活着就每 180s（`BITBOT_ISSUE_PATROL_SEC`，最小 30，`BITBOT_ISSUE_PATROL=0` 关）自动扫。
- `hosts/shared/runtime_server.js`：挂载需求台时一起 `startPatrol({round:"runtime"})`，日志落 `<data>/desktop/patrol/issue-patrol.log`。
- `hosts/web/issue.html`：顶部加巡检条 + 「立即巡检」按钮，显示间隔、上次时间、接了几张。

## 一条硬边界

**巡检只到「接单 + 施工单」，不关单。** `prove_issue_loop` P31 与 `prove_issue_desk` D19 各钉一条：
巡检跑完，`gh issue close` 一次都没被调用。关单仍旧只走 `close` 的证据判定 —— 自动接单可以，
自己给自己发毕业证不行。

## 验证

- `prove_issue_loop` 44 → **53/0**（P26–P31：dry-run 不写、认领真改 label、施工单四角色四闸、薄正文只退回、已 building 不重复认领、巡检不关单）
- `prove_issue_desk` 30 → **38/0**（D18–D21：状态可读、立即巡检真认领并落施工单、不调 close、有日志、页面有巡检条、运行时自动启动）
- `gate --all` **64/64**（32.7s）、`eval_wechat --all` PASS、`harness_audit` 47/0、`check_harness` 128/0
- 真跑：起运行时 + `BITBOT_ISSUE_PATROL_SEC=30`，让 #41 自己进来被接走（不手点），核对 label 与施工单落盘

## 仍未做

- 桌面左轨入口（31k 行 index.html）没动。
- App 内聊天直接建单：要把 `issue_loop open` 变成核心工具，不是页面输入框。
- 自动认领后的「开发」仍是某轮 agent 按施工单动手，没有独立 worker 池 —— 这一步要不要做，等下一条证据。
