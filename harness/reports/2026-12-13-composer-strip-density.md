# 用户贴图之后：输入卡里的那条「先发这一篇」从 143px 收到 70px，侧栏头部不再竖排

日期：2026-12-13 ｜ 分支 `feat/b8-duty-review` ｜ 第 66 轮

## 用户看到的

一张截图：左侧「需」「求」被压成竖排、「刷」「新」也是、下面整片空白；右侧群聊里输入框塞着一坨东西——
`L2 · 人发一篇` + 黑按钮「复制 · 发这一篇」+ 白按钮「打开成稿 · 一篇稿只让我做 2 次判断：六步走到」
并排挤在一行，正文三行夹在中间，输入框只剩一条缝。原话：「这界面怎么看着那么变扭啊」。

## 真机复现（不是猜的）

起 runtime(7305) + App(CDP 9231)，进「自媒体内容团队」群量了一遍：

| 元素 | 改前 | 改后 |
|---|---|---|
| `#content-workbench-strip` 高 | **143px** | **70px** |
| `#composer` 高 | 232px | 157px |
| 侧栏头 `.sbi-head` 高 | **两行（字竖排）** | 一行 |

根因三条，都是「容器给定宽度 vs 内容长度」没兜住：

1. **侧栏头**：`issue.list` 失败时 `count.textContent = res.error`，把 `runtime_not_configured` 当正文写进 267px 宽的头部，
   flex 把「需求」「刷新」「浏览器」逐字压成竖排。而且 `#sbi-empty` 两行只挂了 `data-i18n`、没写静态中文，
   i18n 没跑过就是整块空白——用户截图左侧那片空就是这么来的。
2. **输入卡工作条**：`.wb-actions` 横排两个按钮，其中「打开成稿」把成稿标题拼进按钮文字（18 字上限），
   687px 里放不下 → 左列结论被挤断行、整条涨到 143px，把写作区压成一行。
3. **回到底部按钮**：绝对定位居中浮在输入卡正上方（`bottom: calc(100% + 6px)`），
   正好压在「尚未配置大模型 key」那条居中提示的下沿，读起来像那条提示的下拉箭头。

## 改动

`hosts/desktop/index.html`
- `.sbi-head` `flex-wrap: nowrap`；`.sbi-title/.sbi-link` `flex:0 0 auto; nowrap`；
  `.sbi-count` `flex:0 1 auto; min-width:0` + 省略号（可以缩，但只能缩成 `…`）。
- 列表失败不再直出错误码：`count` 说人话（新键 `sbiLoadErr`，三语），原文进 `title`。
- 空态两行补回静态中文（`data-i18n` 保留，切换语言仍覆盖）。
- 工作条：`打开成稿` 只写动作、标题进 `title`；「另有 N 篇在箱」并进结论的 `title`，不再单独占行；
  `youDo` 单行 + `title` 全文。

`hosts/desktop/ui_components.css`
- 工作条从「带边框圆角卡片」退回「输入卡顶部的一条分隔线 + 两行」：`border-top`、`padding: 8px 10px 6px`。
- `.wb-level-row{flex-wrap:nowrap}`、`.wb-headline{flex:1;nowrap;ellipsis}`、`.wb-detail/.wb-you-do` 单行省略。
- `.wb-actions{flex-direction:column}`：动作竖排在右侧窄列（横排就是断行的原因）。

`hosts/desktop/ui_ref_shell.css`
- `#to-bottom` 挪到输入卡右上角外侧（`left:auto; right:18px; bottom:calc(100%+8px)`）。
  **坑**：同时给 `left` 和 `right` 又显式给 `width` 时，`right` 被忽略（过约束）——第一版只改了 `right`，
  实测 x 仍是居中值（877），补 `left:auto` 才落到 1187。

## 验证

- 真机（`/tmp/m3.png`→`/tmp/m8.png` 一串联调）：工作条 143→86→**70px**；侧栏头一行；
  把 `#sbi-count` 手工塞 `runtime_not_configured` 后仍是 `…` 省略号（`/tmp/m5-sidebar.png`）。
- 新门禁：`prove_issue_desk` **100/0**（D44 头部抗压 / D44b 空态静态文案）、
  `prove_content_workbench` **13/0**（S3 工作条两行）。
- `gate --all`、`eval_wechat`、`harness_audit`、`check_harness` 见日志。

## 没做 / 下一轮

- `#to-bottom` 在「已滚到底」时仍显示（`hidden=false`）——本轮只解决它压字，没查显示条件，记进 backlog。
- 「未收齐（部分完成）」那行是裸文本，没和「收齐 0/1」胶囊形成层级；下一步该做成同一行的状态说明。
- 用户这轮说的「功能完善好」还差一块：工作条上的「复制 · 发这一篇」只复制标题，没有「复制正文」。
