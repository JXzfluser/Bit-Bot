# 需求台从「弹层」改成「侧栏第二视图」

日期：2026-12-13 ｜ 分支 `feat/b8-duty-review` ｜ 第 62 轮

## 用户怎么说

> 「怎么感觉界面左侧的弹框还是很奇怪啊」
> 「不应该弹框吧，继续优化好」

两次指向同一件事：**需求台不该是任何形式的浮层**。前两版分别是整屏面板（57 轮）、左侧抽屉（61 轮），
都是「盖住界面」的形态，而用户要的是「界面里本来就有一块地方放需求」。

## 判断（产品）

一个东西要不要「浮」起来，取决于它是不是临时打断。需求台不是：它是这个产品的第二种主内容 ——
一边是「和 Bot 对话」，一边是「这台 Bot 手上有哪些单」。这两件事应该同权并列，用同一个侧栏位置切换，
而不是让第二个盖住第一个。

所以形态定为：**侧栏内的第二视图**。左轨「需求」图标点一下，侧栏从「会话」变成「需求」；再点一下回去。
不新开页、不加蒙层、不压键盘 Esc。

## 做了什么

1. **删掉浮层**：`#issue-desk-layer` / `#issue-desk-frame` / `.idk-mask` / `.idk-panel` / `.idk-*` 全清；
   仓库里不再有第二个 iframe 页面入口（`hosts/web/issue.html` 仍在，只在显式点「浏览器」时用系统浏览器打开）。
2. **侧栏加一块 `#sb-issues`**：在 `#agents` 内、`#sidebar-footer` 之前，含标题「需求」、`共 N · 未关 M`、
   「刷新」「浏览器」、列表 `#sbi-list`、空态 `#sbi-empty`。
3. **视图切换 `setView("issues"|"chats")`**：写 `#agents[data-view]`；需求视图下让会话侧的块全让位。
4. **列表只读**：`issue.list` → 每行「标题（两行截断） + `#号` + 状态徽标」；视图可见时 5s 刷新，离开即停。
5. **点一行 = 回对话挂那张卡**：`window.__bitbotIssueCardUi.focus(n)`；已挂过就展开滚过去，没挂过就建一张空卡再挂。
   建单 / 开工 / 关单仍然只在对话里那张卡上点 —— 一处实现，不复制第二份。
6. **已关以 GitHub 为准**：`state` 是 `CLOSED` 就显示「已关」并淡一行，
   不再跟着过期 label 撒谎（#45 是 not planned 关的，label 还停在 `bot:building`）。

## 踩到的真坑

`#sb-bots-rooms` 隐藏不掉（第一次改完截图，会话列表还在）。原因不是选择器写错：`body.grok-ui.ref-surface:not(#ref-scope-x):not(#ref-scope-y) #agents .v16-grouped-lists`
这条带 `!important`、特异性比我的规则高，外部表怎么写都赢不了。
最后改成 `setView()` 直接写**内联 `display:none !important`**，切回来 `removeProperty` 交还原样式 ——
内联 important 才压得住作者表里的 important。

## 验证

- `prove_issue_desk` **91/0**（D41 / D41b / D41b2–D41f 重写成「侧栏视图」口径：常驻 DOM、靠 `data-view` 切换、
  整仓无浮层节点、列表走 `issue.list`、5s 轮询可停、卡片暴露 `focus`；D41b2 专门钉住「让位必须走内联 important」）。
- `prove_copy_contract` **15/0**（新增 `sbi*` 七个键三语齐、静态中文都挂 `data-i18n*`、脚本里不硬编码中文）。
- 真机（Electron + 运行时 7301）：点左轨 → 侧栏变「需求 共 14 · 未关 0」，14 行真实单；
  点第 2 行 → 回会话视图、对话里挂出 #50 卡（状态/分工/施工单/GitHub 链接都在）。
  截图 `/tmp/sb-4-issues.png`、`/tmp/sb-5-list.png`、`/tmp/sb-6-card.png`。

## 没做 / 下一轮

- 需求视图里不能直接开工/关单（要回对话点卡）。留着是有意的：写动作集中在卡上，避免两处状态。
  若用户要「列表里直接开工」，再加行内动作，但必须复用同一批 `issue.claim/close`。
- 列表没有按状态分组/筛选。#45 这种 `CLOSED` 但 label 脏的单会混在中间，下一步可加「只看未关」开关。
