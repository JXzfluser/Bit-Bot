# 第 109 轮（2026-12-16）· 第二轮布局样式走查（WorkBuddy 清单）逐项修复 P0 + 布局/组件

## 三行结论
- 上一轮完成情况：108 轮修完消息时间 `MM-DD HH:MM`、长消息折叠、成员上限说明、欢迎示例（提交 `91b6c8b2`）。
- 当前最大阻塞：第二轮走查清单 L-1 为 108 轮折叠 CSS 的回归（折叠框 `overflow:visible` 被 ui_ref_shell `!important` 压过 → 会话整片空白/幻影滚动 1192px）；另有窄窗口侧栏挤压、提示条被按钮压字、主按钮无 hover、深色错误色不达 AA。
- 本轮目标：修 P0（L-1）与 L-2/L-3/S-6/C-2，真机复验留证；字体/圆角/头像/图标/消息容器等系统性统一进 backlog 排下一轮。

## 清单逐项状态（第二轮 · 布局与样式走查）
| 编号 | 级别 | 问题 | 本轮状态 | 证据 |
|---|---|---|---|---|
| L-1 | P0 | Bit Bot 会话整片空白（折叠框溢出撑出 1192px 幻影高度，滚到底最后一条 bottom=-431） | **已修** | 真机 reload：`#log {sh:1874→709, ch:657}`，长消息 `.body {ch:144, sh:1525, overflow:hidden}`，last bottom 683（视口 853）；截图 `shots/2026-12-16-r109-layout-fix.png` |
| L-2 | P1 | 窄窗口 820px 侧栏 268px 占 38.3%，聊天列仅 ~390px 且无折叠 | **已修** | Emulation 820×640：`sidebar=collapsed`、`#agents w=0`、`#composer w=704/x=81`、`#sidebar-reopen-tab` 可见（x=9 w=28）、无横向滚动；恢复 1440 自动展开；截图 `shots/2026-12-16-r109-narrow-820.png` |
| L-3 | P1 | 提示条文字不换行不省略被「去配置」压住；浮动 ↓ 压提示条右端 | **已修** | 真机：`#cfg-strip flex`，文字区 `ellipsis`，按钮 x1131-1184 与文字右缘 1123 不重叠；`#to-bottom` 改回输入卡右下（x1165-1189,y811-835），与提示条 (y634-675) 不重叠 |
| S-6 | P2 | 主按钮 hover 无反馈（原 `.bb-btn-primary:hover` 是蓝色 #1570d8，与 Grok 单色壳不搭） | **已修** | 新增 `body.grok-ui .bb-btn-primary:hover` 用 `color-mix(accent 84%, accent-ink 16%)` + 阴影 + 按压态；真机 styleSheets 命中 2 条 hover 规则 |
| C-2 | P2 | 深色模式错误卡标题 #c0554d on #161616 对比 4.01:1 < AA | **已修** | `ui_chrome.css` `--p-dk-danger: #d9766d`（对比 ≈5.9:1） |
| T-3 | P2 | 长消息降 13px 与相邻 15px 跳变 | 未复现 | 真机测当前两条长消息 `.body fontSize` 均 15px，与相邻一致；不再单独处理 |
| T-1/T-2 | P1 | 一屏 9 档字号 / 27 组合 / 19 行高 / 字重 420、650 / 字体族三套 | **未做 → backlog** | 需要 Design Token 层（5 档字号 11/12/13/15/20、3 档行高 16/20/24、3 档字重 400/500/600、PingFang SC 优先），影响全站，下一轮专项做并跑截图回归 |
| S-1/S-2/S-3 | P1 | 一屏 10 种圆角；头像 5 种形态；图标 3 档+字符箭头 | **未做 → backlog** | 圆角收 3 档（8/12/999）、头像 2 档（36/24 同形态）、图标 2 档（16/13） |
| S-4/S-5 | P1 | 同一会话 6 种消息容器；L3 卡片「复制标题」实心而主操作「我已在后台发表」描边；「重新执行」无边框 | **未做 → backlog** | 统一消息容器族 + 按钮层级（主操作实心 / 次级描边 / 文字操作补齐描边或 hover 底） |
| L-4 | P2 | 消息列固定 704px 宽屏留白 | **未做 → backlog** | 宽屏可放宽到 760/820 或让列随窗口适度伸缩 |
| L-5 | P2 | 术语漂移（群聊协作/群组/团队/团队指挥台/群资料/协作与产物六词一物；指挥台空「Bot」分组；「已完 1」口径） | **未做 → backlog** | 统一叫法表 + 空分组不渲染 |
| L-6 | — | 保持项（指挥台 1000px 指标 4→2 列、设置弹窗 788 宽未溢出、无横向滚动） | 保持 | 本轮回归未见破坏 |
| C-3 | P2 | 状态色缺体系 | **未做 → backlog** | 定 ok/warn/danger/info 四组语义 token（浅/深两套） |

## 改动
- `hosts/desktop/index.html`
  - 内联样式新增 109 轮块：L-1 同权重 `!important` `overflow:hidden; max-height:9.6em`（压过 ui_ref_shell 的 `overflow:visible !important`）；S-6 主按钮 hover/active；L-3 `#cfg-strip` flex + 文字 ellipsis + 右留白 44px；`#composer #to-bottom` 归位输入卡右下（right:40 bottom:8）。
  - 脚本新增 `initNarrowSidebarAuto()`：`innerWidth<=1100` 且用户本次会话未手动动过侧栏 → 自动收起（`persist:false`，不写设置）；拉回 >1100 且仍是自动收起态 → 自动恢复；resize 监听 + 启动 600ms/1500ms 兜底（排在 boot 回放设置之后）。
- `hosts/desktop/ui_chrome.css`：`--p-dk-danger` `#c0554d → #d9766d`。
- `harness/reports/shots/2026-12-16-r109-layout-fix.png`、`2026-12-16-r109-narrow-820.png`。

## 验证（必跑 + 专项）
- `node scripts/eval_wechat.js --all` → EVAL PASS
- `node scripts/harness_audit.js` → PASS=47 FAIL=0
- `node scripts/check_harness.js` → PASS=128 FAIL=0
- `node scripts/prove_copy_contract.js` → PASS=15 FAIL=0
- `node scripts/prove_content_workbench.js` → pass=149 fail=0
- `node scripts/gate.js --all` → OK 66/66（43.2s）
- `moon test` → 460/460
- 真机（Electron CDP :9231，1440×853 + Emulation 820×640）见上表证据列。

## 未完成 / 下一轮建议
1. T-1/T-2 排版 Token 统一（字号/行高/字重/字体族，先定 CSS 变量再逐组件替换，配截图回归）。
2. S-1/S-2/S-3 圆角 3 档 + 头像 2 档 + 图标 2 档统一。
3. S-4/S-5 消息容器族与按钮层级（主操作/次级/文字操作）统一。
4. C-3 状态色语义 token（浅/深）。
5. L-4 宽屏消息列、L-5 术语表统一（六词一物、空分组、计数口径）。
6. 旧账：P0-6 第 6 位「排版编辑」（待拍板）、P1-2 顶栏口径、P1-7 余项、P1-8 英文化、服务端 #45 `bot:building`、12-17 23:02 回填阅读数、是否 push。
