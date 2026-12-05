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
