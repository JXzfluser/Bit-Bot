# 决策记录（最近 8 条：D-021 ~ D-028；更早的 D-001 ~ D-020 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

## D-021 平铺包的路径差在打包层改（2026-12-13，第 45 轮）
`hosts/desktop/*.js` 的 `require("../shared/X")` 在仓库里对，进平铺包就指到包外；
`room_orchestrator → room_context` 因此被 try/catch 咽成「Bot 没写交接」。
决策：`scripts/box_relink_shared.js` 打包时只改「包里确有副本」的那几条，源文件不动；
指不到的留给 `check_box_requires` 红。验收：`prove_box_pack_list` B6。

## D-022 工具链只认「版本够的那一份」，别把 ~/.moon/bin 顶到 PATH 最前（2026-12-13，第 46 轮）
症状：第 45 轮打包报 172 个 trait 错误、零二进制，源头是脚本开头那句
`export PATH="${HOME}/.moon/bin:${PATH}"`——不管 PATH 上有没有新版，都换成旧版。
决策：脚本一律经 `scripts/moon_env.sh`：按 BITBOT_MOON → PATH → BITBOT_MOON_FALLBACKS 找
**第一个版本 ≥ 0.1.20261207（D-016）**的 moon，换二进制时同步换 MOON_HOME；
找不到就 exit 2，并打出每份候选的版本（不许再用 172 个假错误替它说话）。
只跑 node 的脚本走 `bitbot_use_moon_soft`：有新版就用，没有就不动 PATH、不失败。
验收：`scripts/prove_moon_env.js` S1–S8，进 `gate --all`。

## D-023 出图前先过 spec 闸：空壳不许渲成「成功」，图上字以正文为准（2026-12-13，第 47 轮）
症状：`{kind:"arch", title:"空壳测一下"}` 也能 exit 0——渲出 1080×1760、内容只占顶部、
底部大半是空蓝块、目标框写着「用户目标」的图，`ok:true`，还写进 `meta.cards`；
`drafts --check` 随后把它算成「有图」。这类「看起来成了」的产物比失败贵。
决策：渲染前过 `scripts/wx_card_spec.js` 的判据（字段齐、长度按三张真卡实测上限、
占位词、超 8 步/超 3 chip 一律当错——渲染器只画前几个会静默丢）；不过就不渲、不写 meta，
强渲必须显式 `--force` 并回执 `forced:true`。`coverage` 核图上的词在不在正文里，只报 warn：
不一致时退回改正文，不改图。验收：`prove_wx_card_spec` V1–V11，进 `gate --all`。

## D-024 本地绿不算绿：门禁要能回答「HEAD 上加载得起来吗」（2026-12-13，第 47 轮）
症状：`git archive HEAD` 出来后 `node scripts/wx.js card` 第一句就死（`Cannot find module
'./wechat_draft_box'`）——`wechat_pipeline.js` require 的两个模块工作区有、从没提交过；
所有门禁都在工作区跑，所以永远是绿的。HEAD 的 `wx_cards.js` 还缺 `renderCardsFromSpec`、
末尾无条件 `main()`，一 require 就 exit 1。
决策：新增 `prove_tracked_tree`（从内容 CLI 五个入口走 HEAD 的 require 可达图，只走已跟踪文件），
断点必须登记在 `harness/tracked_gaps.json`——白名单只准变短，修好不删登记就红。
不把「全仓 require 全核一遍」当闸：那版 21 条报错里 19 条是测试夹具/生成器字符串的假报，
假报警的闸只会教人绕过。验收：`prove_tracked_tree` T1–T6，进 `gate --all`。

## D-025 图账本：记录不算图，图要能复核

症状：全箱 `meta.cards` 22 条记录只有 20 个文件（2 条悬挂指向第 42 轮删掉的坏图），
20 张图里 20 张没有 spec——「8 篇可发」里的「有图」一直不可复核，人只能自己看图猜。
决策：`scripts/card_audit.js` 做**只读账本**，状态分 `auditable`（有 spec、过闸、字相符）/ `wording_diff`
/ `words_not_in_draft` / `legacy` / `dangling` / `invalid_spec`；`spec_ok` 与 `auditable` 分开计数。
出图成功即写 `X.spec.json` 侧车。`coverage()` 分两档：正文有原话→通过；只有名首能在正文找到→`near`（措辞不同）；
都不是才是 `miss`。理由：全混成一档会天天喊狼来了，人就不看了。验收：`prove_card_audit` C1–C8（含审计前后 data 树 sha1 不变）。

## D-026 图要进正文；「能发」以后台为准

症状：草稿箱 10 篇的正文 `<img>` 全是 0，而 `drafts --check` 说「8 篇可发」。根因：图只进了
`meta.cards`，排版只认 `draft.md` 的 `![](path)` 行，那行从没写过 → `article.html` 无图 → 后台无图。
决策：① `scripts/publish_readiness.js` 按后台真字段判（正文有图 + 封面 + 摘要成句 + 字数≥120；
120 是因为这个号是「一张图+极短引导」，wechat-writer 的 card 体本就 80–420 字，设 200 是假警报）；
② `scripts/fit_first_card.js` 只把首图插到 `draft.md` 最前面（幂等、默认干跑、优先挑有 spec 侧车的图），一个字正文都不改；
③ `wx.js drafts --check` 两个口径并列，**以后台为准**。验收：`prove_publish_readiness` P1–P12 进 gate。

## D-027 摘要和标题也是门面：读者第一眼看的是它

症状：后台 10 篇里 3 篇摘要是 `数据来源：docs/…（方。`（autoDigest 挑中「数据来源」行再 40 字硬截，
截在括号中间）、1 篇摘要是标题重一遍、1 篇标题被砍成「…给做 Agent 的人一」。第 49 轮的判据只量
「图/封面/字数」，这 4 篇全报「能发」——判据没覆盖读者真看到的那一行。
决策：① `publish_readiness` 判 ready 再加三项：摘要成句（不念文件名、括号闭合、不是标题复读、
无前后空白）、标题没被砍断、**本机能对上源**（对不上是幽灵稿，Bot 改不了，不算待发）；
② 修法只用正文里的一句（优先 `<文章>/digest.txt`，其次 `proposeDigest`），挑不出来就报「要人写」，不编；
③ 标题只报不改；④ `--apply` 写回账号后必须同步本地 `digest` 与 `media_id`（`draft/update` 可能换 id，
不回写就制造幽灵稿）。验收：`prove_publish_readiness` P13–P18。

## D-028 发布前再核一次摘要：publish 会把本机那行写回后台

症状：第 51 轮给《2 次回滚后》补首图，review/design 都过，publish 返回 `ok:true`、草稿仍 10 篇、
图的 `src` 已在真图床——但后台摘要从「上周，我把同一版 Skill 又跑了一遍…」退回成本机那行机器垃圾
「 2 次回滚后…每条 3」。根因：`wechat_pipeline.draftPayload` 是 `meta.digest || autoDigest(body)`，
本机 `meta.json` 里的旧垃圾优先，publish 原样写回。第 50 轮的闸只在「核账号」时看一眼，挡不住写。
决策：① `publish` 前先过 `precheckLocalDigest(id)`：本机摘要不成句就**不发**（rc=2，打印毛病与正文里那句可用的话），
`--fix-digest` 先写本机再发，`--force-digest` 是显式逃生门（会原样写回后台，必须人有意为之）；
② 顺手把本机 4 篇坏摘要修掉：后台有真值的抄后台（它是人已经看过的），否则用正文里那句，挑不出来就留着报；
③ 结论：**判据要贴在写入点上，不能只贴在盘点脚本里**——同一份判断，写之前跑才拦得住。验收：`prove_publish_readiness` P19–P23。
