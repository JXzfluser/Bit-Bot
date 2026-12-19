# 闭环的最后一步要认「人手里那样东西」

**三行结论**
- 上一轮（`2d5d8750`）：把「粘得过去」变成待发判据 —— 3 篇只有 `data-local` 的图不再算「有图」，复制链路先内联再进剪贴板，回执不再压在条子上。
- 当前最大阻塞：闭环最后一步的两处口径都对着「机器想要的格式」，没对着人手里的东西 —— 回填框是 `type=number` + 只收整数（粘「阅读 1.2万 · 在看 23」被洗成空值），「我已在后台发表」只记一句话、账本里没有可查的地址。
- 本轮：这一栏改成**认人手里那样东西**（后台那一行数 / 发完复制的那条链接），链接要打开核实标题与正文、对得上才记账，同时把「阅读数抓不到」这条实测结论钉下来。

## 一、盘点（本轮开局读数）

- 分支 `feat/b8-duty-review`，HEAD `2d5d8750`，本地领先远端 14 个提交，未 push。
- 北极星：`ready_this_week 1 / published_this_week 1 / ready_now 10 / published_now 2 / need_you 7 / target 1`，`felt_level` 从 **L3 · 已发出待回填** 变成 **L3 · 价值回填**。
- 变的是账本：已发那篇 `metrics.json` 多了一条 `{read:1, source:"manual", at:"2026-12-15T15:29:39.023Z"}`，条子读「本周闭环 1 篇 · 阅读 1，箱里还有 7 篇」。本轮没有往真实数据根写任何 metrics —— 这条不是本轮的代码写的。
- 于是 91 轮的落点不是「再补一条数」，而是：**这一步为什么还得人来、能不能让「人只做一个最自然的动作」**。

## 二、需求评审（四候选）

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A 回填框认「人眼那一行」（1.2万/千分位/带标签整段），并先把认成什么说出来 | 高：闭环唯一的门 | 强：代码就是 `/^\d+$/`，`type=number` 会洗掉中文文本 | 低（纯函数 + 一栏 UI） | 低 | 强（单测 + 真机读数） | **选** |
| B 粘链接 → Bot 打开核实「发出去的是哪一篇」，账本落 url | 高：把「人说的」变「可查的」 | 强：`publish.json` 只有 `mode/media_id/at`，没有地址；`attested.by="human"` | 中（新模块 + 运行时方法 + IPC） | 中（联网；粘错链接会污染账本） | 强（真链 + 拒收用例） | **选**（与 A 合成一次「一个框两种粘法」） |
| C 贴链接自动抓 `read_num` | 高（回填摩擦降到一次粘贴） | 弱：未验证 | 中 | 中 | 弱 | 先做可行性实测 |
| D 条子上外露 `wip_line` / `channel_line` | 低 | 中 | 低 | 低（用户对行数敏感） | 中 | 不做 |

C 的可行性本轮**实测掉了**（见第四节），所以只做 A+B。

## 三、改动

1. `hosts/shared/wechat_reads.js`（新，UMD）：`parse(text)` 认标签（阅读/在看/评论/关注/点赞）、认单位（万/億/k/千/百）、认千分位与全角；`1.2万` 标 `approx`、`1万+` 标 `at_least`；没有标签的多个数只把第一个当阅读，其余进 `unknown`，不硬塞给别人。`describe()` 给界面一句话。
2. `hosts/shared/wechat_link.js`（新，UMD）：`pickUrl()` 从整段分享文案里抠地址（去 `scene=`/`#rd`，非 `mp.weixin.qq.com` 一律不认）、`cleanUrl`、`isArticleUrl`、`squash/sameTitle`、`sampleOf`（正文中段 24 字）、`metaOf`（`og:title`/`msg_title`/`biz/mid/idx`/删除判据）、`verify(url,{expectSample})`。
3. `hosts/shared/wechat_pipeline.js`：新增 `linkExpect(id)`（本地标题 + 正文样本）与 `recordLink(id, ev)`。**标题对不上直接不写盘**；标题对、样本没命中只落 url 当证据、仍等人点确认；两处都对上才 `mode:"live"` + `publish_id` + `attested.by:"human+link"` + 进 `track`。
4. `hosts/shared/runtime_server.js`：新增写方法 `wechat.pipeline.link`（网络在服务端，渲染层不碰）。
5. `hosts/desktop/main.js` / `preload.js`：`bitbot:wx:link` IPC（运行时没起时的兜底）+ `wx.link(id, text)`；岔路口表登记 `bitbot:wx:link → wechat.pipeline.link`。
6. `hosts/desktop/index.html`：回填框 `type="number"` → `type="text"`（`type=number` 会把「阅读 1.2万」洗成空串，粘下去看起来什么都没发生）；新增 `#wb-read-hint` 边粘边认；`submitWorkbenchLink()`；**键名跟着识别结果变**（认成链接才显示「核实」，认成数显示「记下」，认不出回到「记下」并给黄字提示）；待发表时这一栏出现并改称「发表回执 / 发表后把文章链接粘这里」；三语词条 `wbReadPh/wbLinkLabel/wbLinkPh/wbLinkSave/wbLinkDoing`。
7. `hosts/desktop/ui_components.css`：`.wb-read` 76 → 188px、`::placeholder`、`.wb-read-hint`（`is-warn`、`:empty` 不占位）；版本号 `20261215a → 20261215b`（不换版本号读缓存，等于没改）。
8. `scripts/wx.js`：`link --id --url`（CLI 也能核实）；`scripts/pack-box.sh` 清单补 `wechat_reads.js`/`wechat_link.js`（箱子少一个文件要等用户手里才炸）。
9. 门禁：`prove_content_workbench` B97–B101（→139/0）；`prove_runtime_parity` 绑定表补 `wx.link`；`prove_runtime_server` 写方法白名单补 `wechat.pipeline.link`。

## 四、实测：阅读数抓不到（这条比代码重要）

拿仓库里已有的 4 条真公众号链接（`mp.weixin.qq.com/s/…`）实测：

| 链接尾号 | HTTP | 页面大小 | `og:title` | `read_num` | `biz/mid/idx` |
| --- | --- | --- | --- | --- | --- |
| `…59BZ4K_s5MJg` | 200 | 4,227,231 | 有 | **无** | 有 |
| `…QquNjZESFgA` | 200 | 4,152,856 | 有 | **无** | 有 |
| `…WOHp0T0UdXr-xA` | 200 | 4,138,298 | 有 | **无** | 有 |
| `…HXzueeQWQd8LeQ` | 200 | 2,985,823 | 有 | **无** | 有 |

结论：**「贴链接自动抓阅读数」不可行** —— 阅读数由 `getappmsgext` 带签名 + cookie 现取，公开 HTML 里没有。所以链接只负责「发出去的是哪一篇」，阅读数仍由人给。这条写进 `D-066` 的边界，也把 backlog 上那条「贴链接抓 read_num」判为不可行（不再挂着）。

能核实的部分是真能核实的：同一条链接给错样本 → `sample_found:false`；给对的和错的两条分别 `true/false`。

## 五、验证

| 门 | 结果 |
| --- | --- |
| `prove_content_workbench` | **139/0**（新增 B97 认人眼格式、B98 抠链接、B99 核实通过才记账、B100 接线、B101 边粘边认） |
| `gate --all` | **66/66**（42.0s） |
| `moon test` | 460/460 |
| `eval_wechat --all` / `harness_audit` / `check_harness` | PASS / 47/0 / 128/0 |

真机（1440×851，Electron 重启、运行时重启到 137 methods）：

| 场景 | 读数 |
| --- | --- |
| 空 | `hint` 空 · 键「记下」 · 标签「发表回执」 |
| 粘 `阅读 1.2万 · 在看 23` | `= 阅读 12000 · 在看 23（约数）` · 键「记下」 · 提示宽 155px 不截断 |
| 粘 `https://mp.weixin.qq.com/s/…` | `认成链接 · 去核实是哪一篇` · 键变「核实」 |
| 乱写 `abc` | `没认出数字 · 粘后台那一行就行`（黄）· 键回到「记下」 |
| 粘**别人的**链接点「核实」 | toast「这条链接是《阿里视频合体首作给我看爽了！…》，不是这篇 —— 没记」；该篇 `publish.json` 仍只有 `mode/media_id/at`，**一个字没写** |
| 临时数据根 + 临时运行时端到端 | `wechat.pipeline.link` → `{ok:true, verified:true, attested:true, title_same:true, sample_found:true}`，`publish.json` 落 `url/url_title/url_biz/url_mid/url_idx/url_checked_at/attested.by="human+link"`，`state.stage` → `track` |
| 临时数据根「只对上标题」 | `attested:false`，只落 url + `url_sample_found:false`，`hint` 说「还没敢记成已发，确认后在下面点「我已在后台发表」」 |

截图：`/tmp/r91/band2.png`（条子：发表回执 · 输入框 · 「认成链接 · 去核实是哪一篇」· 核实）、`/tmp/r91/strip-l3.png`（整屏）。

## 六、边界

- 微信公开页抓不到阅读数（已实测 4 条），不承诺「自动回填」。
- 核实要联网；抓不到/超时/页面没标题一律 `ok:false`，**没验成就不记已发**。
- 只认 `mp.weixin.qq.com` 文章地址；别的域名拒收（`not_article`）。
- 已发那篇的 `url` 现在还没有 —— 人把它复制过来粘一次，账本才有地址；本轮没有替它编一个。
- 箱里 7 篇仍是 12-13 冻结版、首图旧版式，重推仍被 `40164` 挡；本轮不动。
- 未 push（本地领先远端 15 个提交）。

## 七、下一轮建议

1. **等人把已发那篇的链接粘一次** —— 这一下就把账本的 `url` 补齐，north 也终于有「可查的地址」；若粘进来提示「不是这篇」，说明那篇被删/被改，账本要如实降级。
2. 「已发那篇」补上 url 之后，条子上给它一颗「打开链接」（走壳的 `openExternal`），分享/回看都不用回后台。
3. `evaluate()` 现在把没填的 `share/comment/new_followers` 当 0（运行时 `metrics` 强制补 0）—— 分享率 0 会被读成「没人分享」，与「没填」不是一件事。下一轮把「不知道」与「0」分开（`null` 不参与达标判断）。
4. 箱内 7 篇重推通道（白名单通了再动）：`cover --force` → 整批 `publish`。