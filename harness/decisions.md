# 决策记录（最近 5 条：D-020 ~ D-024；更早的 D-001 ~ D-019 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

## D-020 打包后角色卡：同源 JSON，不许靠「开发机读得到」

日期：2026-12-13（第 44 轮）

事实：`loadTeam` 读的是 `<repo>/harness/team`。产品发出去的是 asar / 平铺包，里面没有
`harness/`，于是**开发态六个角色齐活，用户手里一个都没有**，而我们自己看不出来——
开发机永远读得到目录。同一张允许清单（`scripts/pack-box.sh`）这轮实测漏了 10 个
模块（`wechat_review` / `team_roster` / `topic_dedup` / `wechat_insight`…），
Box 一开机就 `Cannot find module`，只是没人打完包再 require 一遍。

决策：
1. 角色卡另存一份**同源**派生文件 `hosts/shared/team_cards.json`，由
   `node scripts/team_roles.js --emit` 从 md 生成；运行时目录读不到才用它。
2. 回落**只对默认路径**生效：调用方显式给了目录，读不到就是 0 张，不许被包里的副本
   顶上（否则 `--check` 会把错路径当成功）。
3. 同源由门禁守：改卡不重跑 `--emit` → `prove_box_pack_list` B4 红。
4. 打包清单不再靠人盯：`prove_box_pack_list` 真按 `pack-box.sh` 摆一份包再 require
   一遍，并断言包里读得到 6 张卡、认得出一棒、四行短标准拼得出来。
5. 已知债写进 `scripts/box_pack_baseline.json`（第 44 轮 1 条，第 45 轮已清零：见 D-021），
   **只许缩短**：新死簇红，修好后不删基线也红（僵尸基线等于把伤口藏起来）。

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
