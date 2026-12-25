# 第 90 轮 · 2026-12-15 · 粘得过去才算待发

**三行结论**
- 上一轮：89 轮把 L3 回填那一步收成「只认已发那篇」（`1de0cbf2`），真机与临时数据根都验过「回填 → 翻下一篇」，六道门禁全绿。
- 当前最大阻塞：北极星仍卡在「人回填一次阅读数」（`reads_n 0`），这不是 Bot 能自己跨的一步；而人真正要做的那一步（复制正文 → 粘进公众号）里藏着一个假账——3 篇的图只有本地路径，粘过去是空白。
- 本轮目标：把「粘得过去」变成待发的判据，并把复制/回执这两处 UX 修到「图跟没跟着走」看得见。

## 一、证据：14 篇里 3 篇的图是空的

逐篇数 `data/wechat-mp/articles/*/article.html` 的 `<img>`：

| 篇 | `<img>` | 有 `src` | 只有 `data-local` |
| --- | --- | --- | --- |
| 20261212-一张图看懂我们的-Agent-怎么跑完一件事（已发） | 1 | 0 | **1** |
| 20261213-改了-78-轮界面-北极星还是-0（本机待发） | 1 | 0 | **1** |
| 20261213-草稿箱堆了-9-篇-5-篇是裸稿（本机待发） | 1 | 0 | **1** |
| 其余 11 篇（箱内 / 旧稿） | 0 或 1 | 全部有 | 0 |

`<img data-local="/abs/cover-01.png">` 没有 `src`。粘进公众号编辑器 → 图位空白，编辑器不报错，当场看不出来。

而门面判据 `wechat_face.js` 用的是 `/<img\b/gi` ——**数标签，不数能显示的图**。`inlineContentImages` 在干跑 / 没挂客户端时又直接原样返回（不换 mmbiz 地址）。两者叠加，「标签在、图是空」能一路绿灯进「等你发」。这是 `D-063` 同类的假账，只是记在账本的另一栏：**「待发」这个数，必须是「人粘过去能成篇」的数。**

## 二、候选评审

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A 复制/粘贴链路不许丢图 + 判据改「能显示的图」 | 高（人照做就成篇） | 强（逐篇实测 3/14） | 低（判据 + 内联 + toast） | 低（不动箱内稿） | 强（fixture + 真机剪贴板） | **选** |
| B 让 Bot 自己抓阅读数（贴文章链接 → 解析 read_num） | 高（把回填摩擦降到一次粘贴） | 中（需真实文章 URL） | 中 | 中（反爬、无常量 URL） | 弱（本机无法端到端） | 记 backlog |
| C 箱内 7 篇重出首图并整批重推 | 中 | 强 | 中 | 高（被 40164 挡） | 弱 | 仍阻塞 |
| D 条子上加「本周目标 1 篇 · 已达成」 | 低 | 弱 | 低 | 低 | 强 | 不做（不给忙碌感铺功能） |

## 三、改了什么

1. **判据**：`hosts/shared/wechat_face.js` 新增 `imgAudit(html)` → `{total, ok, nosrc}`（只认非空、非 `data-local:` 的 `src`）；`judgeNewsItem` 用 `img_nosrc` 出问题项「N 张图只有本地路径、没有可直接显示的地址（粘进公众号是空图）」，返回值多 `img_ok / img_nosrc`。箱内 11 篇 `src` 是推箱时换的 mmbiz → 仍绿，`need_you` 计数不变（7）。
2. **复制这条路**：`hosts/desktop/main.js` 的 `bitbot:copy-article-body` 先走 `wechat_handoff.inlineLocalImages()`，把 `data-local` 内联成 data URI 再写剪贴板；回 `images / images_missing`。`inlineLocalImages` 也不再静默吞错图——读不到或后缀不认识就记进 `missing`。
3. **界面说实话**：`hosts/desktop/index.html` 复制成功按图数分三态 toast —— 「已复制正文 · 带 1 张图 · 直接粘进公众号草稿箱」/ 「已复制正文，但 1 张图找不到（cover-01.png）——粘过去这里是空的，粘完手动插一张」（warn 红底）/ 无图的旧文案。
4. **回执不再压在刚点的东西上**：真机量到 toast 固定 `bottom:92px` 落在 731–765，条子占 667–797 —— 回执正好压住条子中间那两行字。`cmdToast` 改成条子可见时按条子上沿抬（`innerHeight - r.top + 8`），收起时清掉行内 `bottom` 回到默认。

## 四、真机验收（1440×851，重启 Electron 加载新 main.js）

```
copyArticleBody("20261213-改了-78-轮界面-北极星还是-0")
→ {"ok":true,"html_chars":872584,"text_chars":1176,"images":1,"images_missing":[]}
copyArticleBody("20261212-我的-Bot-卡在-0-条选题-…")   // 箱内稿，图已是 mmbiz
→ {"ok":true,"html_chars":6323,"images":0,"images_missing":[]}
剪贴板：«class HTML» 874308 字节（data URI 已进去）
点「复制正文」toast：已复制正文 · 带 1 张图 · 直接粘进公众号草稿箱（warn=false）
toast 625–659 / 条子 667–797 → 重叠 0（改前 731–765 重叠 34px）
```

## 五、门禁与验证

| 项 | 结果 |
| --- | --- |
| `prove_content_workbench` | **134/0**（新增 B93 内联成 data URI + missing、B94 数能显示的图、B95 复制链路接线、B96 toast 抬升） |
| `gate --all` | 66/66（43.4s） |
| `moon test` | 460/460 |
| `eval_wechat --all` | PASS |
| `harness_audit` / `check_harness` | 47/0 · 128/0 |
| `wx.js board` / `north_star --json` | `need_you 7 / ready_now 10 / published_this_week 1 / reads_n 0`（与 89 轮一致，无回归） |

## 六、没做的 / 边界

- **没假装能修图**：data URI 要变成 mmbiz 地址必须走素材库上传，仍被 40164 白名单挡。界面只承诺「剪贴板里的图不是空的」，不承诺「后台一定有图」。
- **微信编辑器是否吃粘贴进来的 base64 图，本账号还没验过**（要登录后台、发文）。这是本轮唯一的未知项，已写进 `D-065` 边界。
- 箱内 11 篇没动（重渲 `article.html` 会改 mtime → 触发 `face_drift` 打成「箱里那版缺件」）。
- 已发那篇的本地 `article.html` 现在也是 `data-local`，与后台那版不一致；不回溯改它。

## 七、下一轮建议

1. 等一次真实回填落下（人的动作），把 L3 → 「价值回填」在真数据上走一遍。
2. 若白名单通了：`cover --force` 逐篇出图 + 整批重推，一次性消掉「箱内 7 篇旧首图」与「正文冻结版」两个 backlog。
3. 候选 B（贴文章链接自动抓阅读数）值得先做一次可行性验证：拿任意公开的 `mp.weixin.qq.com/s/…` 页面，看 `read_num` 在不在 HTML 里。