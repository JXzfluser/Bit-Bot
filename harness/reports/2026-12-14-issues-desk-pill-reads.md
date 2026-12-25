# 第 78 轮：顶栏说「这一屏」，条子说「读了多少」

日期：2026-12-14 · 分支 `feat/b8-duty-review` · 单 #56

## 为什么是这两件

上一轮把闭环最后一段接上了（板自带 `north`、L3 分「待回填 / 价值回填」、阅读数就地填）。真机复验时先撞到一句话：

> 「发完之后那一段：条子要判得到 L3」这条单关了，可我点进需求台，顶栏还是「自媒体内容团队 / 协作与产物」。

这就是用户从第 66 轮起反复说的「左侧顶部和列表显示的都跟整体风格不一致」。查下去不是样式问题：**需求台这一屏，有两条规则同时成立**——`setView()` 说「这一屏是需求台」，`syncIdentity()` 说「你背后开着一个群」。群只要开着（`v16-room-active` 一直在），顶栏就画群名，`协作与产物 / 分享` 也还在，点了会去开一个看不见的群资料。

第二件是上一轮留下的口径债：L3 说「本周已闭环 1 篇」。北极星问的是「有人看了吗」，只报篇数等于没回答。

候选与取舍：

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证 | 结论 |
|---|---|---|---|---|---|---|
| 顶栏按「这一屏」算 + 侧栏三条观感收口 | 高（每天看的界面，被点名三轮） | 强（真机截图 + 代码两条规则） | 小 | 中（`ui_v16.js` 里的身份同步是热点） | 真机三态 + 静态断言 | **本轮做** |
| 条子说实际阅读数 | 中高（北极星可读性） | 强（上一轮 backlog 已列） | 小 | 低 | 板/条子契约 + 真机 | **本轮做** |
| 生产 attest（人真发一篇） | 最高 | — | — | — | 需要人 | 排队（要人） |
| `guessType` 含「跑」判 doc | 低 | 中 | 小 | 低 | 单测 | 推迟（#56 又被判成 doc，记一笔） |

## 改了什么

1. **顶栏说这一屏**（`hosts/desktop/ui_v16.js`）
   - `syncIdentity()` 开头算一次 `inIssues = body.classList.contains("v16-issues-view")`；房间分支里 `roomTitleEl.hidden = inIssues`（文字仍写好，只是不摆出来）。标题一藏，`#v16-chat-head:has(#v16-room-title:not([hidden])) #bot-pill{display:none}` 那条规则自然失效，胶囊（已被 `setView` 写成「需求台」+ ☰）露出来。
   - `syncRoom()` 的隐藏条件加 `v16-issues-view`：`协作与产物 / 分享` 在需求台下不再出现。
   - `hosts/desktop/index.html` 的 `setView()`：切进/切出都请 `window.__v16SyncIdentity()` 重算一次（这个桥本来就是给跨 IIFE 用的），否则回群聊时标题是空的。
   - `hosts/desktop/ui_v16.css`：补一行 `body.grok-ui.v16-issues-view #bot-pill .bot-pill-name { display: inline !important; }` —— 群开着时胶囊名字被 `v16-room-active` 那条 `!important` 按着，不放开就只剩一个 ☰。
2. **侧栏三条观感**（`hosts/desktop/index.html`）
   - 计数：`count.textContent = openList.length ? … : ""`，文案从「{open} 未关」改成「{open} 在办」（三语）。0 在办时同一个 0 被说三遍的问题消失。
   - 空态：删掉 `sbiNoneOpen`（三语 key 一并删），窄栏只留「在办的需求为 0」；操作说明只在主区。`sbi-none` 高度实测 82 → 40。
   - 行距：`.sbi-row` `padding: 8px 8px 8px 5px` → `10px 10px 10px 5px` + `margin-bottom: 6px`；`.sbi-t` 行高 1.45 → 1.55；`.sbi-m` `margin-top: 3px` → `5px`，与主区卡片（`11px 14px` / 行间 6 / 元信息 5）同一套节奏。左右不对称是故意的：颜色条占 3px，文字左缘要钉在 16（与空态、折叠行同一条线）。
3. **条子说得出阅读数**（`hosts/shared/wechat_pipeline.js`、`hosts/shared/wechat_human_board.js`）
   - `northCounts()` 顺带扫一遍本周样本，给 `reads_value`（最新一条原值）与 `reads_latest{id,title,read}`；**无样本时 `reads_value: null`，不给 0**。
   - `feltLoopView()` 有数字时写「本周闭环 N 篇 · 阅读 320（，箱里还有 M 篇）」，没数字才退回原来的两种说法。

## 验证读数

| 项 | 结果 |
|---|---|
| `gate --all` | 65/65（39.5s） |
| `prove_sidebar_summary` | 39/0（新增 D24 计数、D25 空态、D26 行距、D27 顶栏闸） |
| `prove_content_workbench` | 45/0（新增 B17 无样本不给数、B18 回填后说 320） |
| `prove_issue_desk` | 100/0（D42d/D18 换成新口径） |
| `prove_felt_loop` | 12/0 |
| `eval_wechat --all` | PASS |
| `harness_audit` / `check_harness` | 47/0 / 128/0 |
| `moon test` | 460/460 |

真机（隔离数据根 `/tmp/bb-r78`，runtime 7305 + App 9231 + `/tmp/bb-ud28`）：

- **顶栏三态**：群聊 `自媒体内容团队 | 群聊 · 5 位成员 | 协作与产物` → 需求台 `☰ | 需求台`（无「协作与产物」，`roomBtn.hidden=true`）→ 回群聊复原。
- **侧栏**：`#sbi-count` `display:none`；`.sbi-none` 一句话、高 40；在办行（探针）`padding 10px 10px 10px 5px`、`margin-bottom 6px`、元信息 `margin-top 5px`、标题行高 20.15（13×1.55）。
- **三处左缘**：在办行文字 63、空态 63、折叠行 63（1440 窗口）。
- **条子**：`north{published_this_week:1, reads_n:1, reads_value:320}` → `L3 · 价值回填` /「本周闭环 1 篇 · 阅读 320，箱里还有 8 篇」/ youDo 指向下一篇；回填栏收起、attest 仍在。
- 未动生产数据（`data/` 一行没写）。

## 这轮踩到的坑（新）

1. **先分清你改的是哪个顶栏**。App 里有两个 `<header>`：旧的 `#bot-pill` 那条（`display:none`，rect 全 0）和 v16 的 `#v16-chat-head`。我第一版把闸加在 `updateBotPill` / `showRoomInHeader` 上——DOM 读出来是「需求台」，截图还是群名，因为那两颗都在改一条看不见的顶栏。**读 DOM 拿到值 ≠ 眼睛看到的值，两个 header 都要用 `getBoundingClientRect()` 确认谁在屏上。**
2. **`v16-room-active` 比视图活得更久**：先开群、再进需求台，群并没关，它一直是 active。任何「按有没有群决定顶栏」的写法都会和视图打架，闸要按**视图**而不是按**群**。
3. **胶囊名字被 `!important` 按住**：藏了 `#v16-room-title` 之后顶栏只剩 ☰，因为 `body.grok-ui.v16-room-active #bot-pill .bot-pill-name{display:none!important}`。需求视图要显式放开，且要排在后面才压得住。
4. **左右 padding 不能对称改**：`.sbi-row` 左缘是 8(list) + 3(色条) + 5 = 16，和空态 / 折叠行同一条线；把左边也改成 10 会让列表比空态右移 2px——正是用户说的「不一致」。改间距只动上下和右。
5. **`issue_loop` 的 `guessType` 第二次判错**：#56 标题里没有「跑」也被判成 `doc`（和 #54/#55 一样）。不影响流程，但 labels 会误导 role 分组，记进 backlog。

## 没做 / 下一轮

- 生产数据仍「待发 8 / 已发 0」：真机上还没有一次**真实**的 attest + 阅读回填（本轮的 320 在隔离根里）。这条要人。
- 分享 / 留言 / 新增关注三格仍没有界面（`wx.metrics` 形参支持）。
- `guessType` 口径未修。
- 需求台详情页在 1440 下的行宽（760）与侧栏 267 的节奏是否还要再对一次，等用户看过这一版再说。
