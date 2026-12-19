# 对话界面布局乱：一次统一的 UX/UI 检查与修复（第 94 轮 · 2026-12-16）

**三行结论**
- 上一轮（第 93 轮，`fcd7f595`）：作品卡把 `meta.digest` 搬成「一句话 ·」引用行，审批这一格能说「这篇讲什么」；顺手修了 `const T` 的 TDZ 坑并补 B111。
- 当前最大阻塞：用户贴图说「对话界面的布局怎么显示那么乱」 —— 实测同一个对话有 **四种左边**（卡 334 / 消息 522 / 输入卡 525 / 通知 605），另有一条透明的 44px 启动回执占位；卡里同一件事（状态）说了两遍。
- 本轮：把对话面统一到同一条 704px 中轴（525），拆掉隐形占位、卡内去重、条子按钮等高，并给这些约束补上门禁（M42 +4、D45 +5）。

## 1. 用户贴图里的「乱」在哪（实测，不是观感）

窗口 1440×853（截图 2884×1674@2x）。CDP 量出的盒子（逻辑像素）：

| 块 | 修前 x / 宽 | 修前问题 |
| --- | --- | --- |
| 需求卡 `.bb-icard` | **334** / 704 | `margin:10px 0 14px` ⇒ 贴左；与消息列/输入卡差了 190px |
| 消息列 `.room-thread` | 522 / 704 | 6px 滚动条只吃右边 ⇒ 居中列比输入卡偏 3px |
| 输入卡 `#composer` | 525 / 704 | 基准 |
| 未配 key 通知 `#cfg-strip` | **605** / 543 | 按字宽缩成居中胶囊，左缘对不上 |
| 启动回执 `#banner.err.collapsed` | 330,63 / 1094×**44** | `opacity:0` 但 `#banner.err` 的 padding 同权重且在后 ⇒ `max-height:0` 挡不住，透明条仍占 44px，把整条聊天往下顶 |
| 卡内状态 | 头 `#56 · 标题` + 脚 `#56 · 已关` + 详情 `状态：已关` | 同一件事说两遍（脚 + 详情） |
| 卡内「在 GitHub 打开」 | 674×17，居中 | `.bic-detail` 是 flex 列，按钮默认 stretch 成通栏 |
| 条子按钮 | 主键 24.5px / 次键 26.5px | 同组两排不一样高（「核实」是 26） |

## 2. 改了什么

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/desktop/index.html`（卡片内联 `<style>`） | `.bb-icard{width:100%;max-width:var(--content-max,720px);margin:10px auto 14px;…}` —— 卡落回与消息列、输入卡同一条 704 中轴 |
| F2 | `hosts/desktop/ui_chat.css` | `body.grok-ui #log { scrollbar-gutter: stable both-edges; }` —— 两侧都留 6px 槽，消息列 x 522 → **525**（与输入卡同轴） |
| F3 | `hosts/desktop/ui_components.css` | `#banner.collapsed { display: none; }`（写在 `#banner.err` 块之后）—— 收起的启动回执不占位，`#log` 起点 106 → **54.5** |
| F4 | `hosts/desktop/ui_chrome.css` | `body.grok-ui #cfg-strip`：`max-width: 760px !important` → `max-width: var(--content-max) !important; width: 100% !important`（605/543 → **525/704**） |
| F5 | `hosts/desktop/index.html`（需求卡脚本） | ① 头里加 `.bic-chip` 状态胶囊（`已关` / `开发中` / `待接`），`showState()` 写 chip 并 `foot.hidden = true`；② `renderDetail()` 跳过 `状态：` 行（胶囊已说），空 detail 不占位；③ `.bic-x{margin-left:0}`（靠 `headInfo` 的 `flex:1` 顶右）；④ `.bic-more{align-self:flex-start}`（按字宽靠左，82×16.5，不再 674 通栏）；⑤ `create` 成功与 `__attach` 改走 `showState`，不再往脚里写 `#56 · 已关` |
| F6 | `hosts/desktop/ui_components.css` | 条子按钮统一 `height: 26px`（主键 24.5 → 26，次键 26.5 → 26，与「核实」同高） |
| F7 | `hosts/desktop/index.html` | CSS 版本 `ui_chrome 20261212a / ui_components 20261216b / ui_chat 20261213a → 20261216c` |

**没动的（边界）**：不改卡片/条子的信息量（第 93 轮刚定的「一句话」不重排）；不改需求台视图（`im-inner` 本来就是 760 居中，实测 x=525 附近，与列同轴）；不改侧栏；不改 DM 空态（居中）；不碰别的会话正在改的文件（`scripts/north_star.js`、`scripts/check_harness.js`、`scripts/review_preview.js`、`site/*`、`data/*`）。

## 3. 真机验收（1440×853，Electron `:9231` 按最新源码 `Page.reload`）

| 项 | 修前 | 修后 |
| --- | --- | --- |
| 需求卡 x / 宽 | 334 / 704 | **525 / 704** |
| 消息列 x | 522 | **525** |
| 输入卡 x | 525 | 525 |
| 通知 `#cfg-strip` x / 宽 | 605.5 / 543 | **525 / 704** |
| 启动回执 `#banner` 盒 | 330,63 1094×44 | **0,0 0×0**（`#log` y 106 → 54.5） |
| 卡头 | `需求卡 #56 · 标题 ×` | `需求卡 #56 · 标题 [已关] ×`（chip `data-st="done"`） |
| 卡详情 | `状态：已关` / `分工：…` / 674px 居中链接 | `分工：产品 · 架构 · 实现 · 验证` / `在 GitHub 打开`（**540,226.8 82.3×16.5** 左对齐） |
| 卡脚 `.bic-foot` | 显示 `#56 · 已关` | `hidden`（建单/忽略一并收起） |
| 条子按钮高 | 主 24.5 / 次 26.5 | **26 / 26**（与 `#wb-read-save` 26 一致） |
| 草稿卡（没挂单） | — | 704 居中，chip 隐藏、脚照常（建单 / 忽略） |
| 需求台视图 | `v16-issues-view` 下 `#log/#composer/#cfg-strip` 内联 `display:none` 让位 | 未受影响（切回 `__bitbotIssueDeskUi.close()` 后复原） |
| DM 视图 | — | 同上（`#log` 满宽、`#composer` 525/704） |

截图：`/tmp/r94/final_full.png`（整屏）、`/tmp/r94/final_cards.png`（两张卡裁图）、`/tmp/r94/comp2.png`（条子）、`/tmp/r94/issues.png`（需求台）、`/tmp/r94/user.png`（用户贴图，对照）。

## 4. 门禁

| 门禁 | 结果 |
| --- | --- |
| `prove_m42_stream.js` | **12/0**（新增 4 条：`#log` 两侧留槽、`.bb-icard` 居中、`#banner.collapsed{display:none}` 在 `#banner.err` 之后、`#cfg-strip` 与阅读列同宽） |
| `prove_issue_desk.js` | **105/0**（100 → 105：D45 卡落中轴 + D45b 负向对照 + D45c 状态只在头里一颗胶囊 + D45d chip/x 顺序 + D45e 链接靠左） |
| `prove_content_workbench.js` | **149/0**（未动） |
| `gate.js --all` | **66/66**（46.0s） |
| `eval_wechat.js --all` | **PASS**（heldback 5/5） |
| `harness_audit.js` | **47/0** |
| `check_harness.js` | **128/0** |
| `moon test` | **460/460** |

## 5. 过程里记下的两个事实

- `#banner.collapsed` 的 `max-height:0` 失效不是没写，是**同权重后出现的 `#banner.err` 的 padding/margin 赢**（content-box 下 padding 仍算盒高）。只看源码会以为「已收起」。→ 负向对照：删掉 `#banner.collapsed{display:none}` 这条，M42 §7 第三条翻红。
- `scrollbar-gutter: stable both-edges` 实测把 `#log` 的 clientWidth 从 1120 变 1114，`room-thread` x 522 → 525，与 `#composer` 的 525 对齐 —— 之前 3px 的错位就是 6px 滚动条只吃右边造成的。

## 6. 未完成 / 下一轮

- 「需求卡刷新即散」：`#log` 里的卡是 DOM 临时节点，reload 后不会从消息历史重建（侧栏需求台仍在）。属于数据/渲染层，不是本轮布局范围。
- 已经发过一轮的 `meta.digest` 一句话、48h 窗口：等下个真实回填窗口到期（2026-12-17T15:02Z）看读数。
- 选题层判重（`state.topic_id`）仍挂在 backlog P1。
- 本轮改动未 push（本地领先远端 18 个提交）。