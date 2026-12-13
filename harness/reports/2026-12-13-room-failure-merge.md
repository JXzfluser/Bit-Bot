# 群聊失败态收敛：一次失败只留一块（第 68 轮）

## 用户看到的问题

用户贴的截图里，同一件事被写成四层，从上到下：

1. `【升级给人】质量闸未过` 卡（正文抄了整段失败原因）
2. 成员行「情报侦察员 · 回复失败 / 模型或服务返回失败，未取得该成员的产出。」
3. `【验收】FAIL · 第 3/3 次 · 第 1 棒` 卡（问题行又抄一遍同一句原因）
4. 「下一步 0 位发言 · 1 位失败 / 停在情报侦察员…」条

一句话被读三遍，且标题是机器视角（`【验收】FAIL · 第 3/3 次 · 第 1 棒`），要人自己翻译成「谁、哪一棒、试了几次、为什么」。

## 改动

`hosts/desktop/index.html`

- `renderRoomStageDone`：标题改人话 —— PASS 用 `第 N 棒过了 · 谁`，FAIL 用 `第 N 棒没跑通 · 谁 · 第 n/max 次`；hop 为空退成「这一棒」。同时写 `dataset.reason` / `dataset.who`。
- 新增 `roomAbsorbFailureNeighbors(card, reason, who)`：从红卡往前最多看 3 个兄弟，只吸收 `.room-escalate-card`（文本含同一句原因前 12 字）与「回复失败」成员行，遇到别的块立即停；吸收数写 `dataset.absorbed`。
- 调用顺序：`roomAppend(card)` **在前**、吸收在后（见下「踩坑」）。
- `renderRoomFinalReport(e, failWho)`：主循环记下本轮红过的成员；汇总卡里凡已点名的失败成员不再画行、不再复述原因；全红时不画接力链、不重复任务原文，整卡只留「收齐 n/N / 有没有产物 / 重新执行」。
- 升级卡标题三语改「卡住了 · 质量闸没过 · 等你一句话」（原 `【升级给人】质量闸未过`）；同一句原因已在红卡讲过时，这张升级卡不再渲染。
- `收齐 0/N` 时不再并排写「未收齐（部分完成）」；「这一轮没有产出可用产物」去掉括号补充。

`scripts/prove_agency_qa_verdict.js`：断言跟人话口径（PASS/FAIL 标题），新增两条负向 —— ① `【验收】PASS|FAIL` 不许回界面；② 吸收必须「先 roomAppend 再 absorb」。7/0。

## 踩坑（已记 D-043）

首版把 `roomAbsorbFailureNeighbors` 放在 `roomAppend(card)` **之前**调用。此时 `card.parentElement` 为 null，`card.previousElementSibling` 恒为 null，吸收静默失效 —— 真机量到 `absorbed=""`、`esc` 仍为 2。改成先落位再吸收后：`absorbed="2"`、`esc=0`、`err=0`、`qaFail=1`。

## 真机证据

runtime 7305 / CDP 9231 / `--user-data-dir=/tmp/bb-ud18`，`/tmp/drive.mjs` 驱动。

- 修前：`{qa:1, qaFail:1, esc:2, replyFail:1, heads:["第 1 棒没跑通 · 情报侦察员 · 第 3/3 次"], absorbed:""}`
- 修后：`{esc:0, qaFail:1, err:0, heads:["第 1 棒没跑通 · 情报侦察员 · 第 3/3 次"]}`
- 截图：`/tmp/f2.png`（吸收生效）、`/tmp/f4.png`（终态：红卡 → 三行汇总 → 下一步条）

## 验证

- `eval_wechat.js --all`：PASS
- `harness_audit.js`：47 / 0
- `check_harness.js`：128 / 0
- `gate.js --all`：第一次 64/65（`prove_agency_qa_verdict` 红，因标题文案变了而断言没跟），改断言后 **65/65**
- `moon test`：460 / 460

## 未完成

- 「下一步」条与红卡仍各有一句「情报侦察员没跑通」（前者是动作引导，暂留）。
- 侧栏成员行副标题等于名字（「情报侦察员 / 情报侦察员」），属成员卡信息设计问题，下一轮。
- `#to-bottom` 已滚到底仍显示。
