# 产物与文档规范 v1

一句话：**一份产物就是一份文档，一份文档只有一种骨架，一种类型只有一个渲染器。**
这条规矩定在这里，是为了不再出现「同一个 md，在聊天里一个样、在灯箱里一个样、
导出又是第三个样」，也不是为了多一个功能点。

---

## 1. 产物契约（机器读）

产物存在 `data/artifacts/<room_id>/<artifact_id>.json`，字段由 `artifactGraph` 管：

| 字段 | 含义 | 谁写 |
|---|---|---|
| `artifact_id` | `report-<task_sig>` / `<type>-<hash>`，只做机器标识，**不进界面** | 运行时 |
| `type` | `text/markdown`、`text/html`、`image/png`、`application/pdf` … | 产出方 |
| `title` | 人读标题，一句话，不带换行 | 产出方 |
| `owner_bot` | 产出者；群汇报是 `room` | 产出方 |
| `task_sig` | 任务指纹，同指纹重跑 = 追加版本，不新建产物 | 运行时 |
| `versions[]` | 每次产出追加一条（`version` / `at` / `text` / `content_hash`） | 运行时 |
| `review` | `pending` / `approved` / `blocked`（blocked 必须带 blocking 理由） | 评审链 |

界面上的名字从 `title` 或文档 frontmatter 来，**永远不显示 `artifact_id`**。

## 2. 文档骨架（人读）

Markdown 产物开头必须有 frontmatter，正文固定四段，顺序不许变：

```markdown
---
artifact: report          # report | draft | note | spec
title: <标题>
task: <这一轮的任务>
version: 2
status: complete | partial
authors: [情报侦察员, 选题策划师]
updated: 2026-12-05T03:38:54Z
---

# <标题>

> 结论：一句话。由 N/总数与完成情况直接算出来，不编。

## 交付概览

| # | 环节 | 状态 | 交付 | 缺口 |
|---|---|---|---|---|
| 1 | 情报侦察员 | 部分完成 · 有文件 | intel/xxx.md | 站内数据缺失 |

## 1. 情报侦察员 · 部分完成 · 有文件

<这一棒的原话>
```

几条硬约束：

1. **结论先行。** 第一段就是「成了没有、缺什么」，不让用户读三千字再自己总结。
2. **状态三态。** 完成 / 部分完成 / 未完成。成员自己写「没做成」的，不许被记成完成；
   只交了说明没交文件的，标「仅说明」，不标「已交付」。
3. **每人一节，标题带序号与状态。** 目录就是协作链路（第 1 棒 → 第 2 棒）。
4. **表格里不出现 markdown 语法**，单元格是给人看的短句。
5. **代码由 `buildReportDocument()` 生成**（`hosts/desktop/product_surface.js`，纯函数），
   任何入口（导出、分享、画布）都复用它，不许各自拼字符串。

## 3. 渲染管线（唯一入口）

```
文件 / artifact
   │  MdDoc.typeOf(path, mime)      ← 类型判定只在这一处
   ▼
MdDoc.render(type, text)
   │  ├─ frontmatter → meta
   │  ├─ DOC_RENDERERS[type](body) → { html, outline }
   ▼
openDocView(art)                    ← 视图只做布局，不解析内容
   ├─ 标题（正文已有 h1 就不重复）
   ├─ 元信息 chips（状态 / 版本 / 作者 / 团队）
   ├─ 目录（H2/H3 锚点，≥2 条才显示，滚动高亮当前节）
   └─ 正文
```

- 渲染器在 `hosts/desktop/md_doc.js`，markdown 复用已 vendor 的 `marked` + `DOMPurify`
  （产物正文来自模型，等同不可信输入，必须先 sanitize 再进 DOM）。**不手写 markdown 解析器。**
- 非文档类型（图片 / 视频 / 音频 / PDF）不走这条管线，交给系统或专用视图。
- 未知类型如实交给系统打开，不猜、不假装能预览。

### 3.1 在哪儿读：接管对话列，不开浮层

点开产物不是「弹一个压暗背景的窗」，而是**这一列自己换成阅读面**：

```
#main
 ├─ #log        对话          ──┐
 ├─ #composer   输入          ──┤ 打开时让位（display:none）
 └─ #doc-pane   阅读面        ←─┘ 打开时占满
      .dp-bar     ← 返回对话 / 文件名 + 体积 / 保存
      #dp-body    目录 + 正文，或图片 / 视频 / 音频（居中不超过一屏）
```

理由：浮层把「我正在读的东西」从工作区里拎出去，背景压暗、边距挤、
关闭后回到原处还要重新找位置；阅读本来就是这一页的原生动作，给它一个
常驻的格子比盖一张纸更省事。同一块面板同时承载分享（见 §6）。

几条实现约束，都是踩过的：

- **状态位挂 `body`**（`body.bb-doc-open`），不要挂 `#main` 的 class ——
  `#main` 会被视图同步重建，挂上去的 class 会被抹掉。
- 让 `#log` / `#composer` 让位用的选择器，**必须和 `.ref-surface` 那条链同权重**：
  现库里 `body.grok-ui.ref-surface:not(#ref-scope-x):not(#ref-scope-y) #composer`
  自带两个 `:not(#id)`，id 计数是 3，`body.bb-doc-open #main > #composer`
  只有 2，压不住（实测 `display` 仍是 `flex`，面板底部被输入框盖住 81px）。
- 关闭有三条路：返回键 / `Esc` / 分享面板的「关闭」。三条都走同一个
  `closeArtifactLightbox()`，否则总有一条漏掉状态或漏掉「送 DOM 回家」。
- 分享面板是把既有 `.rr-share-sheet` **挪进** `#dp-body`，不重写一份；
  清空 `#dp-body` 之前必须先把它挪回 `#room-share-modal`，
  否则一次 `Esc` 就连同监听一起删掉，下次点分享是空白。
- 返回时恢复 `#log` 的滚动位置（存在 `#doc-pane.dataset.logScroll`），
  用户回到对话还在刚才那一屏。

## 4. 扩展点

| 想加什么 | 改哪里 | 不许改哪里 |
|---|---|---|
| 新文件类型（如 `.xlsx` 预览） | `MdDoc.register("sheet", fn)` 一条注册 + 一个视图分支 | 不许在调用点写 if-else |
| 新产物种类（如配图集、海报） | `artifact.type` + 对应渲染器 | 不许给每个群/每个 Bot 单独写页面 |
| 新文档段落（如「风险清单」） | `buildReportDocument()` 里加一段，全团队同时生效 | 不许在某个成员的输出里特判 |

新增能力只有一种做法：**在注册表里加一条，而不是在每个调用点加一个开关。**

## 5. 验收清单

- [ ] 群里点产物 → 应用内打开，不弹系统窗口。
- [ ] 文档有标题、元信息、目录；目录点得动，滚动会高亮。
- [ ] 报告第一屏能读到「成了没有、缺什么」。
- [ ] 成员自述「没做成」的那一节，状态不是「完成」。
- [ ] 关掉重开、换群再回来，同一个文件长得一样。
- [ ] 新类型只加一条注册，调用点零改动。

## 6. 带出去的时候：分享与导出

分享出去的文档，和别人在应用里读到的那份必须是同一个东西。所以导出只调用
一个函数，不另写版式：

```
Markdown 骨架（frontmatter + 标题 + 结论 + 分节）
   │  MdDoc.toStandaloneHtml(md, {title})
   ▼
自包含 HTML（内联 DOC_CSS）+ .md 原文
```

- `MdDoc.toStandaloneHtml()` 在 `md_doc.js`，渲染走同一个 `render()`：
  网页版看到的分节、表格、引用和应用内一致。
- 导出 HTML 的内联样式只有一份常量 `MdDoc.DOC_CSS`。**改字阶时它和
  `ui_components.css` 的 `.doc-body` 要一起改**——这是本规范唯一允许的
  「两处」，因为导出文件离开应用后拿不到 CSS 变量。
- 群聊记录（transcript）也是一份产物：`artifact: transcript`，
  一条消息一节 `## 序号. 名字 · 时间`，目录就是时间线。
- 旧行为（把每段文字 escape 后塞进卡片、`<br>` 换行）已删除：
  收到的人看到的是原文，不是文档。
- 分享不出浮层：它和产物读的是同一块 `#doc-pane`（§3.1），只是
  `data-view="share"` 时去掉弹层外壳（阴影、圆角、居中、自带标题行），
  顶部同一条返回栏。

## 7. 交付契约：模板是来源，验收与报告共用一份判据

「成员该交什么」不写在代码里，写在模板数据里：

| 层 | 位置 | 谁读 |
|---|---|---|
| 角色契约 | `data/desktop/bot-templates.json` → `roles[].deliverable` | 建团时 `runTeamBrief` 写进 bot 记录 |
| 成员契约 | `bots.json` → `bot.deliverable` | `pickStageContract()` 挑出这一棒的契约 |
| 验收 | `room_orchestrator.judgeStage()` | 决定这一棒算不算交付、Host 是否落盘 |

- 契约字段：`{ dir, file, rules:{ min_chars, min_items, must_include, … } }`；
  `expect_file: true` 只给**真能自己写文件**的角色用，团队角色默认走
  「成员交正文、Host 按契约落盘」（成员没有写共享目录的工具）。
- 落点按群解析：`dir` 相对 `data/workspace/<群名>/`，`{date}`/`{week}` 由 Host 替换。
  内容团队的角色落点（与内置模板、角色 prompt、建团时创建的目录**同一套**）：
  情报 `01-inbox`、选题 `02-briefs`、主笔 `03-drafts`、审校 `04-review`、
  可发布稿 `05-publish`、复盘 `06-analysis`。
  这三处以前不一致（建团建的是 `01-brief/02-plan/03-draft`，prompt 和契约写的是
  `01-inbox/02-briefs/03-drafts`）⇒ 成员写文件时现造目录、人也分不清哪份是哪一棒。
  改法是把建团骨架改成契约那一套，而不是让契约去迁就旧目录。
- **「我做不了」不是交付。** 判据只有一份：`selfReportsNotDelivered()`
  （`room_orchestrator.js`），验收与报告都调它。成员说「这一件没做成 /
  我写不了」时，这一棒判红、报告里标「未完成」，并且**不会**被写成一篇文件
  混进下游。
- 「交没交文件」在报告里先看结构化证据（`stage.artifact_path`、`artifacts[]`），
  正文里提到的路径只作为兜底——提到路径不等于文件存在。

## 8. 存量回填

模板补上契约之前建的群，成员记录里没有契约。用
`node scripts/backfill_team_deliverable.js --bots <id,id> --apply` 回填：
只补缺失的、写前备份、不改别的字段。角色名会跨团队重名，所以写盘要点名群成员。

存量交付文档（`data/desktop/room-deliverables/`）用
`node scripts/reshape_room_deliverable_md.js --file <md> --apply` 改成新骨架：
成员正文逐字保留，只把成员里的小标题降一级；结论取自同一轮报告 artifact，
没有就用一句实话（不编）。这两个脚本都不改正文措辞、不改文件名。
