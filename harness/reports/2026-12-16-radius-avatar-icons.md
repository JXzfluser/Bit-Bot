# 第 111 轮（2026-12-16）· 第二轮布局样式走查 S-1/S-2/S-3：圆角三档 + 头像两档 + 图标两档

## 三行结论
- 上一轮完成情况：110 轮完成全站排版 Token（5 档字号/3 档行高/3 档字重/PingFang SC 优先，提交 `e118385c`）。
- 当前最大阻塞：一屏 10 种圆角（4/6/7/8/10/12/14/15/18/999）、头像 5 种形态（36 方块 / 2×2 拼贴 / 24 彩圆 / 24 灰圆 / 小方块）、图标 16×15·17×17·15×15·14×14 混用、侧栏箭头还是 9px「▾」字符。
- 本轮目标：圆角收 3 档（8 控件 / 12 卡片 / 999 胶囊）、头像收 2 档（36 / 24，统一圆角方块 + 统一 `--av` 配色）、图标收 2 档（16 / 13），箭头换 CSS 三角。

## 改动
- 圆角：`ui_chrome.css` 变量统一（`--radius-xs 4→8`、`--radius-sm 6→8`、`--radius-lg 10→12`、`--radius-2xl 14→12`、`--radius-bubble 18→12`、`--radius-user 18→12`、`--radius-composer 22→12`）；`surface_base.css` `--radius-pill 22→999`、`--radius-bubble 16→12`；`hosts/desktop/*.css` + `index.html` 内联 771 处 `border-radius` 字面量按区间映射：≤9px→`var(--radius-md)`、10–18px→`var(--radius-xl)`、≥19px→`var(--radius-pill)`（`50%` 与 `0` 保持原样）。
- 头像（`index.html` 末尾 111 轮内联块）：`:root` 定义 `--av-36:36px / --av-24:24px`；
  `#agents .sess-avatar` 与 `#v16-chat-head #v16-room-avatar` 统一 36×36 / r12；
  `#log .msg-grok-avatar`、`#log .v16-rs-avatar`、`#log .room-speaker .v16-rs-avatar` 统一 24×24 / r8；
  指挥台 `.cmd-member-av` / `.cmd-ov-av` 统一 24×24 / r8，并在 `command_center.js` 给成员头像补 `--av` 配色（原来灰圆 #muted，与侧栏不一致）。
- 图标（同上内联块，因内联 style 早于外链 css，带 `:not(#bb-t111)` 提权）：`#app-rail .app-rail-item svg`、`#composer .cm-bar > .cm-btn svg`、`#composer .cm-bar > #send svg` → 16×16；`.sb-search-ic svg`、`.v16-model-chip svg` → 13×13。
- 侧栏折叠箭头：`.sb-caret-btn` 文字设 `font-size:0`，`::before` 画 CSS 三角（4×5px，沿用 `.sbi-more-row` 的做法），不再依赖字体字形。

## 真机验证（Electron CDP :9231，1440×853，reload）
- 圆角分布（首屏可见）：`8px×28 / 999px×17 / 12px×17`，其余为同档组合角（`12px 12px 8px`、`12 0 0`），无 4/6/7/10/14/15/18/22 离群值；输入卡保持 `--radius-pill`（参考壳原设计）。
- 头像：侧栏 Bot/群/成员 `.sess-avatar` 全部 `36×36 / r12`；指挥台 `.cmd-member-av` `24×24 / r8` 且背景取 `--av` 彩色（紫/青/棕/绿/橙），不再全灰。
- SVG：可见图标只剩 `16×16 ×13` 与 `13×13 ×2`，原 16×15 / 17×17 / 15×15 / 14×14 全部清零。
- 截图：`harness/reports/shots/2026-12-16-r111-radius-avatar.png`（DM）、`2026-12-16-r111-command-avatars.png`（指挥台）。

## 验证
- `node scripts/eval_wechat.js --all` → EVAL PASS
- `node scripts/harness_audit.js` → PASS=47 FAIL=0
- `node scripts/check_harness.js` → PASS=128 FAIL=0
- `node scripts/prove_copy_contract.js` → PASS=15 FAIL=0
- `node scripts/prove_content_workbench.js` → pass=149 fail=0
- `node scripts/gate.js --all` → OK 66/66（43.5s）
- `moon test` → 460/460

## 未完成 / 下一轮建议
1. S-4/S-5：同一会话 6 种消息容器归并；L3 卡片「复制标题」实心但主操作「我已在后台发表」描边；「重新执行」无边框文字操作补 hover 底/描边。
2. C-3 状态色语义 token（ok/warn/danger/info 浅/深两套），顺带统一 C-1 的 0.68/0.62/0.5 三档透明度。
3. L-4 宽屏消息列（704 固定留白）、L-5 术语六词一物 + 指挥台空「Bot」分组 + 「已完/未完成」口径。
4. 旧账：P0-6 第 6 位排版角色（待拍板）、P1-2 顶栏已答/已完口径、P1-7 余项、P1-8 英文化、#45 `bot:building`、12-17 23:02 回填阅读数、push 待发话。
