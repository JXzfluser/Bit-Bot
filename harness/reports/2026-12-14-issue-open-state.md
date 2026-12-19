# 第 75 轮：第一次有单在跑时，需求台该怎么说「在办」

日期：2026-12-14　分支：`feat/b8-duty-review`

## 为什么是这一轮

前 74 轮改需求台时，手上从来没有一条**在办**的单：所有截图都是「在办 0 · 最近关掉的 5 条」。用户在会话里反复说「我项目怎么没有体现闭环」「从对话开始去闭环」，缺的正是「有单在跑」这一态的证据。

这一轮的做法不是再造一个探针单，而是**让本轮自己的需求走一遍产品自己的路**：`issue_loop open` 建单 → `tick --apply` 出四角色计划 → `claim` 认领 → 实现 → 门禁 → `close --auto-evidence`。单子是真的，改动也是真的；界面看到的是真数据。

单号：https://github.com/JXzfluser/Bit-Bot/issues/53

## 真机看到的三处别扭（改前）

在 `7305` runtime + `9231` CDP 下打开需求台，`#53` 已经躺在列表里（`开发中`），于是第一次能看见「在办」这一态：

1. **在办几条，界面上没有数**。主区标题只有「需求台」，要知道跑着几条得数卡片；无在办时反而有「在办 0 条」的分组标签 —— 有单的时候信息更少。
2. **侧栏行第三列塞着角色名单**，273 宽的栏里被截成 `产品 · 架构 · 实现 …`。截断的省略号比不给更别扭：既读不全，又抢走标题的宽度。
3. **详情正文是 Markdown 源码**。`**类型**：feature`、`## 要什么`、`1. …` 原样摆在纸上，一条需求看起来像没排版的 diff。

## 改了什么

| 位置 | 改前 | 改后 |
|---|---|---|
| 主区标题 | 只有「需求台」 | 右侧胶囊「在办 1 条」，取 `openList.length`（与列出来的行同源）；在办 0 时不占位 |
| 侧栏行 | 需求 / `#53 开发中` / `产品 · 架构 · 实现 …`（截断） | 需求 / `#53 开发中`，两行到底；角色挂 `data-roster` 不外显 |
| 详情元信息 | 建单 / 关闭 / 用时 | 多一项「分工 产品 · 架构 · 实现 · 验证」 |
| 详情正文 | `textContent` + `white-space: pre-wrap` | 小标题 / 有序无序列表 / 粗体 / 行内码；**只造 DOM 节点，不拼 innerHTML** |
| 详情标题 | `wrap` 硬断 | `text-wrap: balance` |
| 主区折叠按钮 | 有在办时「15 条已关」 | 「展开已关 15 条」（按钮说动作），与无在办时的「展开全部 15 条」同族 |

### `text-wrap: balance` 是量出来的，不是感觉

同一条 49 字标题，容器 696 宽、18px/1.45，在页面里现场建两个离屏节点量每行宽度：

- `text-wrap: wrap`：`[684, 198]` —— 第二行只占 28%，末行剩几个词；
- `text-wrap: balance`：`[432, 450]` —— 两行几乎等长。

行数都是 2，高度都是 52px，差别只在断点位置。

## 门禁

- `prove_sidebar_summary` **35/0**：新增 D21（计数在标题右侧、取 `openList.length`、0 条 `display:none` 不占位）、D22（侧栏无 `sbi-role` 列、分工进详情、`.im-dt` 有 `text-wrap: balance`）、D23（正文走 `imMdInto`、无 `white-space: pre-wrap`、不用 `innerHTML`）；D16 文案表补 `imCount`/`imRoles`（12 条三语）。
- `prove_issue_desk` 100/0、`prove_runtime_parity` 15/0、`gate --all` **65/65**、`moon test` **460/460**、`eval_wechat --all` PASS、`harness_audit` 47/0、`check_harness` 128/0。

## 真机读数

- 列表态：`#im-count` = `在办 1 条`（宽 61px，`hidden=false`）；侧栏 `hasRole=false`、`meta` = `#53 / 开发中`；折叠按钮 `展开已关 15 条`。
- 详情态 `#53`：`#issues-main .im-h` 让位（`hidden=true`）；`meta` = `建单 12-14 00:01 / 分工 产品 · 架构 · 实现 · 验证`；`steps=2`（`接单 · feature`、`第 75 轮认领`）；正文 `heads=[要什么,验收]`、`li=3`、`strong=1`、`code=3`、`raw=false`（正文里已无 `**` / `##`）。
- 截图：`/tmp/p75-open.png`（改前，两张卡都不是在办态的那一版）、`/tmp/p75-open2.png`（在办 1 条）、`/tmp/p75-detail53.png`（Markdown 未渲染）、`/tmp/p75-detail53b.png`（渲染后）。

## 坑

- 单子 `#53` 的 `body` 里写了验收条款，`guessType` 与 `tick` 都按 feature 走通；`claim --round 75` 写进历程的第二段就是「第 75 轮认领」——**历程里的轮次是人给的，不是脚本猜的**。
- 正文渲染换了 `imMdInto` 之后 `.im-dbody` 必须去掉 `white-space: pre-wrap`，否则块级子节点之间会多出空行。
- 详情的 `T` 在 `renderDetail` 里是另一个作用域，`I`（`window.__bitbotIssueCard`）在这里没有绑定，直接引用 `I.rosterOf` 会抛 `I is not defined`；要按 `window.__bitbotIssueCard` 取。

## 未完成 / 下一轮

1. **北极星仍卡在人手动点发表**：13 篇 `publish`、正文与 mmbiz 图齐备，`已发 0` 差一次「复制正文 → 后台粘贴 → 发表」。
2. 在办 > 0 时主区没有「已关」在下方展开的第二种排布验证（本轮关单后要再看一次关闭态）。
3. 侧栏 273 宽的行距与主区卡片 11/14 的 padding 仍是两套，只是不再有截断的角色列——下次可对齐。
