# 第 110 轮（2026-12-16）· 第二轮布局样式走查 T-1/T-2：全站排版 Token 收敛

## 三行结论
- 上一轮完成情况：109 轮修完 P0 L-1 空白会话、L-2 窄窗侧栏、L-3 提示条、S-6 主按钮 hover、C-2 暗色对比度（提交 `6237486b`）。
- 当前最大阻塞：一屏 9 档字号（5 档小数）、约 27 种字重/行高组合、字重 420/650、字体族 Plus Jakarta 优先于 PingFang SC。
- 本轮目标：落全站排版 Token（5 档字号 / 3 档行高 / 3 档字重 / PingFang SC 优先），把 957 处字号、486 处字重、449 处行高、65 处 `font:` 简写统一到变量。

## 改动
- Design Token 定义（`hosts/desktop/index.html` 末尾内联样式）：
  `--fs-11/12/13/15/20`、`--lh-16/20/24`、`--fw-400/500/600`；
  `body.grok-ui { --font-ui: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Plus Jakarta Sans", -apple-system, ... }`；
  `body.grok-ui, button, input, textarea, select { font-family: var(--font-chat, var(--font-ui)); }`；`#sess-new { font-size: var(--fs-13); }`。
- 批量收敛（`hosts/desktop/*.css` + `index.html`，脚本按区间映射，非盲改）：
  - `font-size` 957 处 → 5 档变量（<11→11，<12.5→12，<14.5→13，<17→15，≥17→20）。
  - `font-weight` 486 处 → 3 档（≤450→400，≤550→500，≥600→600；420/450/650/700 归并）。
  - `line-height` 449 处 + 26 处 `!important` px → 3 档（≤16→16，≤20→20，其余→24；纯数字 1 保留给单行图标，1.4→16，1.5/1.55→20，1.6/1.7→24）。
  - `font:` 简写 65 处（含 `10.5px/16px` 等）→ 同套字号/字重/行高变量。
  - 字体族：`ui_ref_shell.css` / `ui_chrome.css` 的 `--font-ui` 改为 PingFang SC 优先；两处 `Plus Jakarta Sans` 声明改走 `var(--font-chat)`；`ui_v16.css` `--chat-leading: 1.72 → 1.6`（15px×1.6=24px，对齐 `--lh-24`）；`ui_chrome.css` `--leading: 1.45 → var(--lh-24)`（原值导致 15px→21.75px 的继承泄漏）。
- 门禁适配（值变了但契约等价）：`scripts/prove_chat_type_surface.js` 接受 `--chat-leading: 1.6`；`scripts/prove_sidebar_summary.js` `.sbi-t` 接受 `line-height: var(--lh-20)`。

## 真机验证（Electron CDP :9231，1440×853，reload）
- 首屏 222 个可见元素：
  - 字号：`15px×104 / 12px×59 / 13px×51 / 11px×8`（4 档在用，20px 用于标题；无小数、无 9/10.5/13.33）。
  - 字重：`400×159 / 500×34 / 600×29`（无 420/650/700）。
  - 行高：`24px×124 / 20px×61 / 16px×7` 为主（其余为 `line-height:1` 的单行图标/折叠按钮与 11–15px 小徽标，属单行控件）。
  - 字体族：全部 `"PingFang SC"` 优先（原 Plus Jakarta Sans 188 处）。
- 设置面板：字号 13/12/20/10.5→全部 Token 档（10.5 已消灭）；字重 400/500/600。
- L-1 无回退：DM 长消息折叠 `.body ch=144, overflow:hidden, line-height:24px`，`#log` 可视滚动正常，last bottom 683 < 视口 853。
- 截图：`harness/reports/shots/2026-12-16-r110-typo-dm.png`。

## 验证
- `node scripts/eval_wechat.js --all` → EVAL PASS
- `node scripts/harness_audit.js` → PASS=47 FAIL=0
- `node scripts/check_harness.js` → PASS=128 FAIL=0
- `node scripts/prove_copy_contract.js` → PASS=15 FAIL=0
- `node scripts/prove_content_workbench.js` → pass=149 fail=0
- `node scripts/gate.js --all` → OK 66/66（42.8s）
- `moon test` → 460/460

## 未完成 / 下一轮建议
1. S-1/S-2/S-3：圆角 10 种收 3 档（8/12/999）、头像 5 形态收 2 档（36/24）、图标 2 档（16/13，▾/+ 换 SVG）。
2. S-4/S-5：会话 6 种消息容器归并；L3 卡片主操作实心/次操作描边；「重新执行」文字操作补 hover/描边。
3. C-3 状态色语义 token（ok/warn/danger/info 浅深两套）。
4. L-4 宽屏消息列、L-5 术语六词一物 + 空分组 + 计数口径。
5. 旧账：P0-6 排版角色（待拍板）、P1-2 顶栏口径、P1-7 余项、P1-8 英文化、#45 `bot:building`、12-17 23:02 回填阅读数、push 待发话。
