# 公众号贴图（09）

贴图不是「文生图」。它是一套固定版式 + 每期换文案，所以能做对的前提是
**模板渲染**，不是让模型每次现编一张图。

## 一、为什么这件事以前做不成

把 Grok Bot 的 asar 解开看过（`/Applications/Grok Bot.app/Contents/Resources/app.asar`
→ 726 个 js/json/css）：它的自动化是「Bot + schedule + 模板渲染」三层。
依赖里有 `@anysphere/card-photo-text`，UI 是 `chunk-bot-manage-automations` /
`chunk-automation-detail-panel`，数据形如
`{automations:[{schedule,isEnabled,recent}]}` —— 每条日程挂在一个 Bot 名下。

拿这个尺子量 Bit Bot，缺的不是模型，是三层：

1. **渲染层**：模板 + 文案 → 位图。以前是 0，模型只能描述「一张卡片长什么样」，
   给不出一个 1080×1440 的 png。
2. **可重复的作业**：日程只能「到点跑一个 prompt 回合」，没有把
   选题 → 成稿 → 渲四张 → 进草稿箱 串成一次能重复的活。
3. **写操作的门**：公众号草稿箱要凭证和 `thumb_media_id`。凭证没配时整条链路
   会卡在最后一米（现在按干跑处理，只出图不发送）。

补渲染层时还撞出四个内核缺陷，都是「看着排上了，实际永远不出东西」这一类：

- 工具面声明了 `card`，执行体不存在 → 模型一调就落到未知 action；
- 桌面端从来没注册过 turn runner，Bot 名下的日程到点派活直接
  `routine_turn_runner_missing`，界面一声不响；
- 排程只能挂群（`room_id`），DM 里对某个 Bot 说「每天做这件事」没有归属；
- 默认拉起的是 shell 排程守护，那个进程拿不到 App 里的模型凭证，
  每轮只回一句「密钥还没配置」。另外到点那一轮默认 120s，
  一次「搜题 → 成稿 → 渲四张」会被切成 `kernel_timeout`。

## 二、现在的形状

```
wechat_mp { action: "card", card_kind: "cover|point|end|arch", id, title, lead, lines, ... }
  → hosts/shared/wx_card.js        版式 → 确定性 HTML
  → hosts/shared/wx_card_render.js 离屏 BrowserWindow → PNG（retina 缩放回声明宽度）
  → <dataRoot>/wechat-mp/articles/<id>/cards/xxx.png，并记进 meta.json 的 cards[]
```

出图之后，图**直接显示在对话里**（和 `generate_image` 同一套渲染），刷新也还在：
消息行的 `artifacts[]` 会记一条 `wx_card`。这里以前断在三处——
工具结果白名单把 `path` 砍掉了、同步执行的工具结果不进 `host_results`（界面没东西可画）、
刷新时只认几个固定 kind。三处都补上了。

版式：`cover` / `point` 1080×1440，`end` 1080×1080，`arch` 1080×1760。文字卡两套主题：`paper`、`ink`。结构图颜色固定，不跟主题走。
字号按标题字数降阶（108→64），中段整体垂直居中，页脚钉底。

一天一套四张：

| 张 | 给什么 | 纪律 |
|---|---|---|
| cover | title（结果）、lead（一句结论）、lines（≤3 条，每条 ≤15 字） | 数字必须和正文一致 |
| point ×2 | head（一句判断）、body（两段短句）、index/total | 进度条由 index/total 决定 |
| end | head（收口）、body（一句行动）、account | 收尾卡不进要点列表 |
| arch | 一张图讲清系统。title、accent、lead、goal（名字\|一句话）、example、lines（主流程，每行名字\|一句话，最多 6 行）、loop（循环，最多 3 行）、loop_at、head / body（左右支撑，首行是名字）、outputs（两行）、summary | 用户要结构图时用这张，不要用文字卡冒充。循环默认插在倒数第二步之前 |

### 命令行批渲染（不依赖桌面进程）

桌面工具一次只出一张；每天四张、或要在脚本/定时任务里复现时，用批渲染：

```bash
node scripts/wx_cards.js /tmp/cards.json
```

`cards.json` 给 `id` 和 `cards[]`，每张按上面的字段传；脚本复用同一份
`hosts/shared/wx_card.js`，用本机 Chrome 无头截图，尺寸与桌面端一致，
并把绝对路径写回 `meta.json.cards[]`。找不到 Chrome 时用
`BITBOT_CHROME_BIN` 指定。

## 三、日程怎么挂

在 Bot 的 DM 里说「每天早上 8 点做一套今天的贴图」，它调 `create_routine`，
行上会带 `bot_id`。到点由**桌面进程**（唯一拿着模型凭证的进程）跑一轮：
`routine_tick → routine_fire → dispatchRoutineToBot → 写回这个 Bot 的 DM 会话`。

到点失败也会在 DM 留一句「这一轮到点没跑完：<原因>」，不再静默。

## 四、真进草稿箱（2026-12-12 已跑通）

`wx.js cover` 上传封面拿 `thumb_media_id`，
`wx.js publish` 写入 `publish.json.media_id` 并进公众号草稿箱；
`wx.js publish --live --yes` 才会群发。

## 五、还没做

- 多账号：主题（paper/ink）和署名现在按次传，没有账号级默认。

## 一套图属于一个群，不属于谁的私聊

生产在群里发生：情报找题 → 选题定角度 → 主笔成稿 → 审校核事实 → 排版出四张图，
最后一条回复就是交付物，四张图并排挂在那条发言下面（`公众号贴图 · 共 4 张`）。

以前图只在「公号主理人」的私聊里出现，原因是三处：群回合只认写了文件的 Host 效应
（`artifact_path`），不认贴图的 `png`；产物的数组没随群转录落库；界面上同轮多张图
各画一张卡。三处都改了。

每日 08:00 的日程已经挂到「公众号内容工厂」这个群（`routine-cn-833543`），不再挂私聊 Bot。

## 六、出图前的闸：空壳不许渲成「成功」（2026-12-13）

**症状**：`{kind:"arch", title:"空壳测一下"}` 也能 `exit 0`。渲出来是一张
1080×1760、内容只占顶部、下面大半是空蓝块、目标框写着「用户目标」的图；
`ok:true`，还写进 `meta.cards` —— 后面 `drafts --check` 会把它算成「有图」。
这类「看起来成了」的产物比失败贵：它一路穿到草稿箱，人点开才发现不对。

**现在分两层**：

1. **判据**（`scripts/wx_card_spec.js`）：`validateSpec` / `validateCard` 按
   渲染器真正画出来的那几个字校验——标题、强调词在不在标题里、目标、主流程 4–8 步、
   循环 chip、出口、总结；每段的字数按**三张人看过的真卡**实测值定上限
   （`harness/evals/wechat/card-specs/` 是这三张的 spec，门禁要求它们仍然 0 error）。
   超过 8 步、超过 3 个 chip 一律算错：渲染器只画前几个，后面的会被**静默丢掉**。
2. **执行**（`renderCardsFromSpec`）：校验不过就**不渲、不写 meta**，报
   「第 N 张缺 accent/goal/lines/…」。真要强渲得显式 `--force`，回执里带 `forced:true`。

**图上每个词都要能在正文里找到**：`coverage(card, draftText)` 只核名词性的位
（目标、步骤名、循环名、出口、总结），不核说明文字（说明允许是正文的压缩）。
稿子自己写的规矩是「图上的字全部来自正文」，以前只能人肉核，现在能机器核。
它只报 warn：「正文没有这个词」该退回改正文，而不是改图——这个取舍留给人。

**命令行**：

```
node scripts/wx.js plan --spec            # 每条计划自带一张图的骨架（结构齐全、内容留洞）
node scripts/wx.js card --file s.json --check --draft draft.md   # 只校验：缺什么、哪些词正文没有
node scripts/wx.js card --file s.json --draft draft.md           # 过闸才渲，过不了不出图
```

骨架带 `（待补）` 标记，天然过不了闸——它只借形状，不借内容；照着正文把洞填掉。

## 七、图账本：每张图都要能复核

出图成功时，渲染器会在 png 旁边落一份 `X.spec.json`（含 `at` / `source` / 整张卡的 `card`）。
这份侧车是「这张图是按什么字画出来的」的唯一凭据——没有它，图和正文对不对得上只能靠人眼看。

```bash
node scripts/wx.js cards            # 全箱图账本（md）
node scripts/wx.js cards --json      # 同上，给脚本用
node scripts/card_audit.js --write harness/reports/card-ledger.md
```

账本把「有图」拆成六种状态，**不合并**：

| 状态 | 含义 | 该怎么办 |
|---|---|---|
| `auditable` | 有 spec、过 spec 闸、图上字在正文里都有 | 可发 |
| `wording_diff` | 图上的词是正文的改写（名首能在正文找到） | 可接受，但尽量对齐原话 |
| `words_not_in_draft` | 图上词正文里找不到 | 改正文或改图，二者必须一致 |
| `legacy` | 图在、没有 spec | 照正文补 spec 回填 |
| `dangling` | `meta.cards` 记录指向不存在的文件 | 删记录（不要只删文件） |
| `invalid_spec` | 侧车 spec 过不了闸 | 修 spec 重渲 |

审计**默认只读**：不改 meta、不动图、不删记录。只报，让人决定。

## 八、图要进正文，不是进 meta

第 49 轮拿后台真字段一核才发现：草稿箱里所有稿子的正文 `<img>` 都是 **0**。图确实画出来了，
也存在 `meta.cards` 里，但排版只认 `draft.md` 里的 `![alt](path)` 那一行——那一行从来没写过，
所以 `article.html` 没图，后台自然也没图。人在后台点开看到的还是纯文字长文。

所以判「能不能发」不能看本机，要看后台。两个命令：

```bash
node scripts/publish_readiness.js        # 只读后台真字段：正文有图? 封面在? 摘要成句? 字数够?
node scripts/fit_first_card.js --all     # 干跑：哪几篇该把首图插到正文最前面
node scripts/fit_first_card.js --all --apply
```

`fit_first_card.js` 只做一件事：在 `draft.md` 最前面插一行 `![](cards/<file>)`，一个字正文都不改。
优先挑**有 spec 侧车**的那张图（那张的字能对回正文）。写完要自己跑
`wx.js review` → `wx.js design` → `wx.js publish`——review 的 `draft_sha1` 会变，这是正常的。

`drafts --check` 现在会同时报两个口径：本地的「能发」数的是 `meta.cards`，后台的「能发」数的是正文里真有几张图。
两个数不一样时**以后台为准**，差额就是「图只进了 meta」。
