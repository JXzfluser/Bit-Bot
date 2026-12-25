# 第 112 轮（2026-12-16）· 第二轮走查 S-4/S-5：主按钮跟着关键动作走 + 消息容器收成三种语言

## 三行结论
- 上一轮完成情况：111 轮完成圆角三档 / 头像两档 / 图标两档统一（提交 `71c7f23f`）。
- 当前最大阻塞：L3 工作条把「复制标题」做成实心主按钮、真正关键一步「我已在后台发表」却是描边；「这一轮的结果不对？」整行描边像可点按钮但只有右边文字可点，「重新执行」无边框不像按钮；失败卡/通知卡圆角 8、内边距 10×12，与「下一步」卡 12/12×14 不同一套。
- 本轮目标：每区域只留一个主按钮；消息容器收成「卡片 / 气泡 / 轻行」三套语言并统一卡片几何。

## 改动
- S-4（`hosts/desktop/index.html` `refreshWorkbenchStrip` 末尾）：按 `attBtn.hidden` 计算 `wbHasAttest`；有「我已在后台发表」时它拿 `bb-btn-primary`（实心），`wb-copy-title` / `wb-copy-body` 去掉主按钮类退为描边；没有发表入口时复制键回主位。静态 HTML 不用改，运行时按状态切换。
- S-5 容器（`index.html` 末尾 112 轮内联块 + `ui_v16.css` 源规则）：
  - 卡片族统一：`.room-qa-card`（失败卡）、`.host-notice-card`（定时任务通知卡）→ `padding: 12px 14px`、`border-radius: var(--radius-xl)`，与 `.room-next`（下一步卡）同几何；
  - `.rr-deliverable.rr-rerun`（「这一轮的结果不对？」整行）去掉边框/圆角/底色/44px 最小高度，退成透明轻行；右侧「重新执行」改成明确的 26px 描边胶囊次级按钮（`1px solid var(--line)`、`--radius-pill`、hover 有底色与边框反馈），不再像一行可点容器却只有字能点。
  - 至此会话里的容器只有三种语言：气泡（用户）、卡片（失败/下一步/通知，统一 12px 圆角 + 12×14 内边距 + 1px 描边）、轻行（重跑兜底、汇总文字）。

## 真机验证（Electron CDP :9231，1440×853，reload 后打开群聊）
- `.room-qa-card`：border 1px / radius 12px / padding 12px 14px；`.room-next` 同 12px / 12px 14px。
- `.rr-deliverable.rr-rerun`：border 0 / background 透明 / padding 2px 0；其按钮：26px 高、1px 描边、999px 胶囊、白底。
- 截图 `harness/reports/shots/2026-12-16-r112-msg-containers.png`：L3 工作条里「我已在后台发表」为实心主按钮，「复制标题」「打开成稿」为描边次级。
- D-087。

## 验证
- `node scripts/eval_wechat.js --all` → EVAL PASS
- `node scripts/harness_audit.js` → PASS=47 FAIL=0
- `node scripts/check_harness.js` → PASS=128 FAIL=0
- `node scripts/prove_copy_contract.js` → PASS=15 FAIL=0
- `node scripts/prove_content_workbench.js` → pass=149 fail=0
- `node scripts/gate.js --all` → OK 66/66（44.1s）
- `moon test` → 460/460

## 未完成 / 下一轮建议
1. C-3 状态色语义 token（ok/warn/danger/info 浅/深两套）+ C-1 次级文字透明度收一档（0.68/0.62/0.5 → 一档）。
2. L-4 宽屏消息列（704 固定留白）、L-5 术语六词一物 + 指挥台空「Bot」分组 + 「已完/未完成」口径。
3. 旧账：P0-6 第 6 位排版角色（待拍板）、P1-2 顶栏已答/已完口径、P1-7 余项、P1-8 英文化、#45 `bot:building`、12-17 23:02 回填阅读数、push 待发话。
