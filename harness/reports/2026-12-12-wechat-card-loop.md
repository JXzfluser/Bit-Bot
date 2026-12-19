# 2026-12-12 公众号贴图闭环：一篇能读完的稿 + 四张可发的图 + 真草稿箱

## 结论

本轮没有继续修 CI，也没有重写被否的两篇旧稿。做了一件更接近北极星的事：
从「为什么旧稿不能用」写出一篇新稿，配齐封面 1、要点 2、收尾 1，并真实推进到公众号草稿箱。

- 新稿：`20261212-我毙掉-2-篇-AI-稿-改出-3-条审稿规矩`
- 审稿：`passed=true`，blockers 0，warns 0，人味 92，非空白 969 字，1 张表、5 条清单
- 贴图：4 张，`cover-01.png` / `point-01.png` / `point-02.png` / `end-01.png`
- 草稿箱：`media_id=q2WemHPXgiZ-XthM2xoHSIC7gkCoDSVKaaWgXCOBiqrS8REUVHVt18QyOmU3BGXb`
- 后台核验：`draft/batchget` 找到该 `media_id`，标题、摘要、封面 `thumb_media_id` 都在；上一版同名草稿已删除，没有重复条目

## 产品判断

上一轮的真实状态是：工程门禁健康，但内容侧被用户判死，旧稿「根本无法使用」。
继续修 CI 不会让北极星前进一步；再生成一篇同类内部复盘，也只会增加一篇没人想读的稿。

所以本轮只做一个需求：

> 用「两篇稿被毙」这件真事，写一篇对同样用 AI 写稿的人有用的判断复盘；
> 同时把「文章 → 四张图 → 草稿箱」的最后一公里跑通，留下可复用入口。

候选与取舍：

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 结论 |
|---|---|---|---|---|---|
| A. 再写一条选题池里的内部复盘 | 低，旧稿已证明读者不买 | 中 | 低 | 高，重复被否 | 不做 |
| B. 写「AI 写稿最贵的是审稿」，以两篇被毙稿为证据 | 高，面向同样用 AI 写稿的人 | 高，653 字/84 分/0 blocker 都有本机记录 | 中 | 中，容易写成自我辩解 | 本轮做 |
| C. 只补 CLI 的 card 子命令 | 中，工程价值 | 高 | 低 | 低，但不产生内容增量 | 作为 B 的配套做 |

验收标准：

1. 标题 ≤22 字、正文 ≥600 字、有表格或 ≥4 条清单、数字有来源、结尾 A/B 在最后 320 字内；
2. 审稿 `blockers=[]`、`warns=[]`，人味 ≥85；
3. 四张图尺寸正确（cover/point 1080×1440，end 1080×1080），文案与正文一致；
4. `wx.js cover` 拿到真 `thumb_media_id`，`wx.js publish` 拿到真 `media_id`；
5. 草稿箱能按 `media_id` 查到，且不出现同名重复草稿；
6. 不群发、不 `--live`。

## 做了什么

### 1. 写稿与过闸

新稿没有走「让 Bot 自由生成」：先用本机两篇旧稿的真实审稿记录定事实，再写正文。
第一次审稿被 `absolute_claim` 和 `no_ab_cta` 拦下，原因是正文里出现了「绝对化词」这四个字，
以及结尾只写了「回 A 或 B」没有触发审稿器的 A/B 正则。改成「夸张词」和「选 A 还是 B」后通过。

随后人工复读又改了三处，避免「分数过了但读起来不像人」：

- 去掉正文里的反引号：排版模板不解析 inline code，`wechat-writer` 会原样露出反引号；
- 去掉写给工程看的仓库路径，改成读者能懂的数据来源；
- 把「删了」统一成「毙了」：两篇稿仍在本地，没有真删，动作要说准。

最终审稿：

```json
{"ok":true,"blockers":[],"warns":[],"humanness":{"score":92,"ok":true},
 "stats":{"chars":969,"paragraphs":25,"tables":1,"lists":5}}
```

### 2. 四张贴图

文案与正文对齐：

- 封面：`我毙掉 2 篇 AI 稿` / `机器给了 84 分，我还是毙了` / `653 字，0 拦截`、`人味 92 分`、`3 条审稿规矩`
- 要点 1：`分数过了，人为什么还毙`，正文说清机器只审格式
- 要点 2：`能发的稿，先有现场`，正文给时间、动作、结果
- 收尾：`别问「你怎么看」`，给一个今晚能做完的动作

四张都逐张打开看过：中文没有回退字形，标题没有溢出，页脚没有被裁。

### 3. 补上命令行批渲染

桌面 `wechat_mp action=card` 一次只出一张，`scripts/wx.js` 也没有 `card` 子命令。
本轮新增 `scripts/wx_cards.js`：复用 `hosts/shared/wx_card.js` 生成 HTML，
用本机 Chrome 无头截图，一次渲染任意张，并把绝对路径写回 `meta.json.cards[]`。

```bash
node scripts/wx_cards.js /tmp/cards.json
```

这不是另起一套模板：版式、字号、尺寸仍由 `wx_card.js` 决定，和桌面端同源；
区别只是渲染器从 Electron 离屏窗口换成 Chrome headless，方便脚本和定时任务调用。
Electron 直接跑批渲染时在本机遇到 `Mach rendezvous failed`，因此没有把 Electron 作为依赖。

### 4. 真草稿箱

```text
wx.js doctor      -> level=token, can_draft=true
wx.js cover       -> thumb_media_id=q2Wem...SDx-z4IZ...
wx.js publish     -> media_id=q2Wem...SIC7gk...
draft/batchget    -> found=true, title/digest/thumb 都在
```

中途因为改标题里的动作词和摘要，产生过两版同名草稿；已用 `draft/delete` 删掉旧版，
最终草稿箱只保留一版。没有调用 `--live`，没有群发。

## 验证

| 检查 | 结果 |
|---|---|
| `node scripts/eval_wechat.js --all` | EVAL PASS；public 20/20、heldback 5/5 |
| `node scripts/harness_audit.js` | PASS=47 FAIL=0 |
| `node scripts/check_harness.js` | PASS=128 FAIL=0 |
| `/tmp/moon-full/bin/moon test` | 460/460 |
| `node scripts/gate.js --all` | OK 35/35，30.3s |
| `node --check scripts/wx_cards.js` | OK |
| 草稿箱核验 | total=4，目标 `media_id` 命中，旧版不在列表 |

注意：`$HOME/.moon/bin/moon` 不是本轮使用的版本，直接 `moon test` 会在
`stores/store.mbt` 报 `derive`/`Eq`/`Debug` 错误；用 `/tmp/moon-full/bin/moon`
（0.1.20261207）才是 460/460。CI 固定版本这件事仍按 backlog 的 `moon fmt` 漂移项处理。

## 产物

- 文章目录：`data/wechat-mp/articles/20261212-我毙掉-2-篇-AI-稿-改出-3-条审稿规矩/`
  - `draft.md`
  - `review.json`
  - `article.html`
  - `cards/cover-01.png`、`point-01.png`、`point-02.png`、`end-01.png`
  - `publish.json`
- 批渲染脚本：`scripts/wx_cards.js`
- 贴图规范更新：`docs/wechat-content/09-cards.md`
- 本报告：`harness/reports/2026-12-12-wechat-card-loop.md`

## 还没完成

- 这篇仍停在草稿箱，等人读一遍再决定是否 `--live`；本轮没有替用户做发布决定。
- 旧的两篇被否稿没有删除，也没有改写；它们不计入「可用产出」。
- 对话侧没有用「公众号内容工厂」六角色跑完整条线：本轮用自动化键盘输入长指令时，
  桌面 DM 把它按行拆成多条，每条只拿到片段，Bot 无法一次拿到完整参数。最终四张图走的是
  批渲染脚本，不是 Bot 自己调工具。真实用户粘贴同样内容是否也会拆分尚未复现，因此先记为
  **待验证的体验风险**，不当作已定位缺陷。
- 多账号主题/署名默认值仍未做。

## 下一轮建议

1. 人审这篇草稿；通过就 `wx.js publish --live --yes`，随后 48 小时回填数据，北极星才会从「待发」走到「已发」。
2. 修「长指令被按行拆成多条」：输入框发送前保留整段文本，只把换行当内容，不当发送键；
   补一条 prove，覆盖「含换行的一段指令只产生一条 user message」。
3. 把 `wx_cards.js` 接进 `wx.js card --file`，让 Bot 不必记 Electron/Chrome 的差异。
4. CI 固定 Moon 版本，消掉本地/CI 的 `moon fmt` 漂移。
