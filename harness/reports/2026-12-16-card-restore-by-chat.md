# 需求卡按「哪个对话」记在本地：reload / 切回同一个对话时挂回来（第 101 轮 · 2026-12-16）

**三行结论**
- 上一轮（100，`c1204b8b`）：对话卡详情显示「最近进展」一行（色点 + 一句话 + 时间 · 全程耗时）。
- 当前最大阻塞：挂过的需求卡是 DOM 临时件，reload 一下就全没了（94 轮就记过：reload 后 `.bb-icard` 0 张，得重新 `focus(n)` 才回来）。
- 本轮：挂过的卡按对话标识记在本地（`bitbot.issueCards.v1`，只存单号 + 时间，不存标题正文）；群转录 / 私聊转录渲染完自动挂回来；「从对话里收起」会把它从记录里删掉，收起过的不再回来。门禁 D52–D52e（135/0），真机 4 步复验。

## 1. 口径（先定，再写）

- **哪条消息算一张卡？** 不解析消息文本。卡是「人点名过 / 建过单」的产物：`__attach(n)`（`focus(n)`、`#N` 引用）与建单成功两处记下 `{num, at}` —— 真相永远是 `issue.get`，本地只记「这里挂过哪张单」。
- **算哪个对话的？** `window.__bitbotChatKey()`：群聊 `room:<id>`（`composerRoom.id`），私聊 `s:<sessionId>`（`activeSessionId`）。与 `composerRoom`/`activeSessionId` 同一个作用域里定义，不在卡片 IIFE 里猜。
- **什么时候挂回来？** 对话渲染完：`openRoomChat` 的 `await renderRoomTranscript(rm.id)` 之后；`loadActiveSessionTranscript` 的末尾与空会话早退分支 —— 三处都调 `restoreIssueCards()`（转调 `__bitbotIssueCardUi.restore()`）。
- **收起过怎么办？** 99 轮的 `dismissCard()` 先 `forgetCard(num)` 再摘 DOM：收起 = 从记录里删掉，reload 不再冒出来。
- **边界**：同一对话最多记 30 条；`localStorage` 读写都包 try/catch（隐私模式忽略）；`restore()` 不调 runtime、不写盘 —— 只 `appendCard` + `__attach`，状态/进展由 tick 现读；已有同号卡跳过（不堆第二张）。

## 2. 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/desktop/index.html` 主 IIFE | `composerRoom` 旁新增 `window.__bitbotChatKey()`（`room:<id>` / `s:<activeSessionId>`）与 `restoreIssueCards()`（容错转调卡片 UI 出口，失败不打断对话渲染） |
| F2 | `hosts/desktop/index.html` 主 IIFE | `openRoomChat` 转录渲染后、`loadActiveSessionTranscript` 末尾与空会话早退分支，各加 `restoreIssueCards()` |
| F3 | `hosts/desktop/index.html` 卡片 IIFE | 新增 `CARD_STORE = "bitbot.issueCards.v1"`、`cardKey()`、`readCardStore`/`writeCardStore`、`rememberCard(num)`（去重后追加，cap 30）、`forgetCard(num)`（空了就删 key） |
| F4 | `hosts/desktop/index.html` 卡片 IIFE | `__attach` 与建单成功各记一次 `rememberCard`；`dismissCard()` 改为 `if (num) forgetCard(num); stop(); wrap.remove();` |
| F5 | `hosts/desktop/index.html` 卡片 IIFE | 新增 `restore()`：读当前对话的记录，跳过已有同号卡，`appendCard` + `__attach`；`__bitbotIssueCardUi` 暴露 `restore` |
| F6 | `scripts/prove_issue_desk.js` | D50/D50d/D41f 跟上新签名（dismiss 先忘记录、出口多 `restore`）；新增 D52 chatKey / D52b 存储口径 / D52c 三处恢复时机 / D52d restore 不调 runtime 不堆卡 / D52e 负向（收起必须忘） |

## 3. 真机复验（Electron :9231，运行时 :7305，1440×853，群聊 `自媒体内容团队` = `room:room-mxlasw6h-g4z4f`）

| 步骤 | 读数 |
| --- | --- |
| 0. 清空 `bitbot.issueCards.v1`，`__bitbotChatKey()` | `room:room-mxlasw6h-g4z4f`；`__bitbotIssueCardUi` 键 = `appendCard, fromDraft, focus, restore` |
| 1. `focus(56)` → 读本地记录 | `{"room:room-mxlasw6h-g4z4f":[{"num":56,"at":"2026-12-16T13:05:25.470Z"}]}`（只有单号与时间） |
| 2. **reload**（不点任何东西） | `.bb-icard[data-has-issue="56"]` 自动在流里；chip `已关`；`最近进展 · 证据过关，关单 57b882c4 / 12-14 01:12 · 全程 2 分钟`；记录仍在该对话键下 |
| 3. 点 × 收起 → 读本地 → **reload** | 记录变 `{}`；reload 后 `.bb-icard` 0 张（收起过的不再回来） |
| 4. 再挂 #56，并往 `s:other-session` / `room:other-room` 塞假记录 → `restore()` ×2 | `restore1:0, restore2:0`，卡数 1，无 #99/#98 ⇒ 按对话隔离、不堆重复、不串对话 |

截图：`harness/reports/shots/2026-12-16-r101-card-restored-after-reload.png`（reload 后自动回来的卡）、`2026-12-16-r101-after-dismiss-no-return.png`（收起后 reload 不再出现）。

## 4. 门禁

| 门禁 | 结果 |
| --- | --- |
| `prove_issue_desk.js` | **135/0**（130 → 135：D52–D52e，另改 D41f/D50/D50d 三处旧断言） |
| `gate.js --all`（带 MoonBit PATH） | **66/66**（47.0s） |
| `moon test` | **460/460** |
| `prove_content_workbench.js` | 149/0（含 B92 内联脚本逐段语法检查） |
| `eval_wechat.js --all` | PASS |
| `harness_audit.js` | 47/0 |
| `check_harness.js` | 128/0 |

## 5. 未完成 / 下一轮

- **B3 待确认关口**（P1）：需求线「等人验收」可见态 + 独立审核角色评估（不给定 Bot 自关单加人工闸）。
- 需求台详情时间轴相对时间（P2/可选）。
- 服务端关单时清理残留 `bot:*` 标签（P2，需人拍板）。
- 2026-12-17T15:02Z（明日 12-17 23:02 北京时间）48h 窗口到期后回填那篇阅读数。
- 观察项：`restore()` 挂回的卡排在该对话流的最后（与挂卡时一致）；若人在读长转录的开头，需要滚到底才看得到 —— 若真机反馈「看不到」，下轮再考虑「回到顶部时给一行提示」。