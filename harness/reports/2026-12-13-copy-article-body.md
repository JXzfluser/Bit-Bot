# 人发一篇真正要带走的是正文：主键从「复制标题」换成「复制正文」

日期：2026-12-13 ｜ 分支 `feat/b8-duty-review` ｜ 第 67 轮

## 为什么这条最重要

北极星的最后一步是人：打开公众号后台 → 草稿箱 → 贴正文 → 发表。第 66 轮的输入卡主键是「复制 · 发这一篇」，
**它只复制标题**。人能拿到的只有标题，正文还得自己去 `data/wechat-mp/articles/<id>/` 里翻——
这就是「Bot 推到待发」到「人点发表」之间最后一个手工断点。

## 真机踩到的三层坑（都修了）

**① 点下去报 `article_id_required`。**
`preload` 的 149 个通道走 `invoke(channel, ...args)`，`wx.article(id)` 把 id 当**裸字符串**传进 runtime，
而 runtime 的 handler 签名是收对象（`p0.id || p0.article_id`）——`p0` 是字符串时 `p0.id` 恒 undefined。
→ 三个方法（`get` / `advance` / `override`）统一归一：`typeof payload === "object" ? payload : { id: payload }`。

**② 复制出来是 `[object Object]`。**
runtime 的 `wechat.pipeline.get` 是**只读面**，刻意只回 `draft: {chars, preview, sha1}` + `html_bytes`，
不回整篇正文——这是它的边界，不是 bug。界面沿用 IPC 版结构去读 `r.html` / `r.draft`，于是 `String(对象)` 就成了 `[object Object]`，
还真写进了系统剪贴板（`pbpaste` 验证）。

**③ `Write permission denied`。**
`navigator.clipboard.write` 要求用户手势；自动化点击下必被拒。而「点了按钮就走」不该看手势脸色。

## 改法：正文只在主进程过一遍

新增 `bitbot:copy-article-body`（`main.js`）：主进程 `loadArticle` → 读 `article.html`（内联样式的正文片段）+ `draft.md` →
`clipboard.write({ text, html })` 双格式一次写入，返回 `{ok, html_chars, text_chars}`，**正文不回渲染端**。

这样同时满足三件事：不受渲染端剪贴板权限影响、不破 runtime 只读面「不回全文」的边界、正文不落到网页内存里。

界面侧：`copyWorkbenchBody()` 首选 `window.bitbot.copyArticleBody(id)`，失败才退回 `wx.article` + 渲染端 ClipboardItem（浏览器版仍有这条路）。

按钮顺序改成「人真正要的东西在前」：
- 主键 `#wb-copy-body`「复制正文」（实心）
- 次行 `#wb-copy-title`「复制标题」+ `#wb-open-draft`「打开成稿」

高度没变：主键独占一行、两个次键并排一行，条高仍 **70px**（上一轮刚压下来的数不能反弹）。

## 验证（真机，不是断言）

- 点「复制正文」→ toast「已复制正文 · 粘到公众号草稿箱即可」。
- `pbpaste` 读到正文首段：`![](cards/arch-01.png)` / 「六步里，人只在两个地方出现：选题过不过、这篇发不发。」
- `osascript -e 'the clipboard as record'` 里 `«class HTML»` 存在，且内容是 `<p style="margin:18px 0…">`——
  富文本带内联样式，粘进公众号编辑器能保段落与字号；纯文本处走 `draft.md`。
- 条高 70px 不变（`/tmp/c9.png`）。

新门禁：`prove_content_workbench` **15/0**（S4 主进程双格式复制、S5 runtime 裸 id 归一）。
整闸第一次出现一次偶发红（`prove_stage_artifact_contract` 并行时红，单跑 **109/0**，重跑整闸 **65/65**）——
如实记在这里，不当作通过。

## 没做 / 下一轮

- `draft.md` 里的 `![](cards/arch-01.png)` 是 markdown 图片语法：纯文本兜底会带上它；富文本走 html 不受影响。
- `#to-bottom` 在「已滚到底」时仍显示（本轮没碰）。
- 「未收齐（部分完成）」仍是裸文本。
- 北极星：本周待发 8 / 已发 0。下一步该拿这篇真走一遍「复制正文 → 后台粘贴 → 发表」，把「人只点一次」验证到系统外部。
