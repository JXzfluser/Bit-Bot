# 决策归档（D-001 ~ D-077）

> 从 `decisions.md` 移出：主文件有 80 行上限，活着的决策留在主文件（当前 D-078 ~ D-089）。
> 归档只做留痕，不再更新；要改结论，在主文件写新编号。

# 已拍板的决定

只记「以后不再反复讨论」的结论；新决定追加，不删旧理由。

## D-001 上云延后（2026-12-07）
先在本地把真实闭环跑通，再谈云。原因是现在缺的是产出，不是算力。

## D-002 UI 是薄壳（2026-12-07）
运行时独立，桌面/网页/手机只是可替换的壳。禁止把业务逻辑写进某一端 UI。

## D-003 评测先于自改（2026-12-10）
先建内容 evals，再让 Bot 改 Skill；没有评分器的自迭代不算迭代。
同一轮里 Agent 不得修改题库或评分器。

## D-004 不碰现有协作规则（2026-12-09）
`data/workspace/自媒体内容团队/00-profile/COLLAB-RULES.md` 保持现状，不还原、不提交、
不 stage。新规则写进 `harness/`。

## D-005 发布边界（2026-12-04）
发布只到公众号草稿箱；群发、付款、删除、改权限必须人明确点头。

## D-006 一次只改一处（2026-12-10）
一个目标回合只推进一步；一个实验只改一个 Skill。不同时改代码、提示和评测。

## D-007 H3 之前先扩题（2026-12-10）
H2 只证明 3 条 brief 的链路能跑，不证明 Skill 稳定涨分。进 H3 前必须
扩到 20 条 brief，并且同一 brief 至少跑 3 次；否则不拿单次分数做保留决定。

## D-008 数字漂移升为 blocker（2026-12-10）
facts 之外的阿拉伯数字会污染 20×3 的分数基线。评测层 grader 直接判该 run
失败，不再只记录；产品审稿器不改。

## D-009 A/B 只在 harness 侧放宽（2026-12-10）
正常 `A. … B. …`、`A：… B：…` 写法被生产审稿器误判为 `no_ab_cta`。只在
`harness/evals/wechat/grader.js` 里放宽并撤掉误判，不改
`hosts/shared/wechat_pipeline.js`，也不靠固定句式绕开。

## D-010 H3 判定容差选 A（robust）（2026-12-10）
H3 候选判定采用 A/robust：整体门禁至少 +10 个百分点、总分至少 +10%、候选
0 次解析失败；最多允许 1 个 brief 下降，且单 brief 降幅不超过 1/3。理由是
20×3 的单次波动会误杀整体明显更强的候选，但完全放宽会掩盖真实退化。
B/strict 保留为回滚安全档，C/loose 保留为探索档；正式写回仍要求封存题通过。

## D-011 H3.2 先冻结，不再同版 Skill 刷小补丁（2026-12-11）
H3.1 v1/v2 与 H3.2 v3 连续三次被 robust 拒绝：v3 修回 G06/G07/G12/G20，
但 G01/G13/G14/G15 导致 4 个 brief 下降，超过 `maxDrops=1`。冻结 H3.2 单点
候选，直到容差/评审规则拍板或 H3.3 给出可解释方案；正式 Skill 保持 `83095d5c...`。

## D-012 候选生成器只生成，不自动写回（2026-12-11）
H3.3 候选生成器 v0 只把失败簇写成 `harness/candidates/` 候选，不评估、不写
正式 Skill、不碰真实 `data/`；是否胜出仍由 20×3 + robust + 封存题决定。

## D-013 H3.4 写回：标题闸 + 人味闸，保留 robust 总分门（2026-12-11）
H3.4 不降 D-010 门槛，改内容侧补分：标题 ≤22 字且含数字/结果词；正文 ≥30%
短句 + 至少 1 处引语/口语/问句/时间；固定改写绝对化搭配。20×3+robust 连续
两次通过（0.8333→0.9667/3765；0.8→0.9333/3678.35，均 1 降），写回
`4d966ac0...`；release 变体 0.8833→0.9167 被拒，故后续要求同一候选连续 2 次
robust 通过，已落为 `eval_generate --confirm`。
## D-014 上下文身份以会话为准，不信任 UI 的 activeBotId（2026-12-11）
`AgentContext` 槽位是 `<bot>__<session>`；`bitbot:turn` 原先把渲染层 `activeBotId` 当权威。侧栏切会话、重启恢复、迟到列表都能让同一 session 换 Bot，上一轮上下文落在另一个文件，表现为“历史还在、模型失忆”。决策：DM 身份以标题 `<Bot 名> · DM` 为准，Host 回合入口用 `hosts/shared/session_identity.js` 再解析，渲染层 `botId` 只作非 DM 回退；验收为 `prove_session_identity` 17/0（L1）与 `prove_session_context_continuity` 5/0（错 Bot FORGOT、纠回 REMEMBERED）。非 DM 会话尚未落 `bot_id`，作为后续项。

## D-015 公众号发布卡点先查外部配置，不先改代码（2026-12-11）
`40164` 的根因是出口 IP 不在公众号 API IP 白名单，不是产品代码或凭证解析。发布链路卡住时，先跑 `wx.js doctor` 和一次真实 `cover`，按错误码归因；`40164` 只改外部白名单，不伪造 `thumb_media_id`、不改发布器绕过。微信「开发接口管理」已迁移到微信开发者平台，路径为「我的业务 → 公众号 → 基础信息 → 开发密钥 → API IP 白名单」。同时 `doctor` 只回答有没有凭证，不回显 Secret。

## D-016 Moon 工具链升级到 0.1.20261207，仓库一次性迁移新语法（2026-12-11）
CI 一直安装最新 Moon，`moon fmt --check` 因 `} derive(...)` 与 `#derive(...)` 的语法差异变红；本地 `0.1.20261012` 又无法编译新语法。决策：按 CI 的版本迁移，而不是把 CI 钉回旧版（旧版安装包已不可下载）。已用最新 `moon fmt` 迁移 167 个 `.mbt`，并用最新 `moon info` 刷新 21 个 `.mbti`；`moon check`、wasm/native 各 460 测试、`gate --all` 34/34 均以 `MOON_HOME` 指向 `/tmp/moon-full` 验证。副作用：本地旧 `~/.moon/bin` 不能再跑 `moon test`，开发前需安装最新 Moon；`scripts/eval/harness.js` 也不再强行把 `$HOME/.moon/bin` 盖到 `MOON_BIN` 前面。

## D-017 自驱动内容协同：冻结叠加，砍冗余，Goal 空转必补种（2026-12-12）
产品身份固定为「Bot/群 Bot 打真产出」。本阶段冻结：官网打磨、新端/上云/商店、
无关矩阵抬升、不推动北极星的 Skill 刷分。房间 `data/workspace/*/work/*` 嵌套
整仓克隆视为冗余，可用 `scripts/prune_room_worktrees.js --apply` 清理。每日入口
`scripts/self_drive_day.js`：无 open/blocked Goal 时按漏斗补种（人签发布闸 +
下一篇立稿）；一次会话只推一个 Goal 步骤并留证据。

## D-018 界面转正：默认从「IM 大杂烩」切到「内容团队三页」（2026-12-13）
症状：项目「不像产品」。证据不是主观感受——`hosts/desktop/index.html` 已长到 31137 行、
773 个唯一 id、103 个 panel/modal 类、14 个顶层 section；`surface.html`（1322 行）
是设计稿切出来的干净壳，但被 `main.js` 用 `BITBOT_SURFACE=1` 藏成可选，默认仍开旧页。
`surface.html` 本身也不是产品：导航是「对话/指挥/自动化 + Bot 37 / 群组 5」，
且脱离 preload 直接报「启动失败: Cannot read properties of undefined (reading 'bots')」。

决策：
1. 产品表面定为三页：**今天 / 稿件 / 数据**。今天页只回答一件事——「现在需要你点头的有几件」，
   其余是机器正在跑什么、卡在哪。不设 Bot 列表、不设群列表（用户已要求清空 Bot/群 Bot）。
2. surface 转正，旧 `index.html` 退为 `BITBOT_LEGACY=1` 兜底，不再新增入口。
3. 空状态与卡点按一等公民设计：没有阅读数据、5 篇裸稿没图这类事实，要在首屏说出来，
   而不是把「待发」做成一个说谎的数字。
4. 视觉基线见 `docs/product/shell-v1.html`（1440 宽，可直接截图比对）。

不做的：不重构那 31k 行、不为一屏新功能开新面板、不抄横向 IM 形态。
横向是 Teamily 的战场（有钱、有团队、有 iOS 和媒体），纵向公众号管线才是这里唯一的护城河。

## D-019 同题去重的分寸：机器只摆事实，删除权留给人（2026-12-13）
症状：草稿箱里同一件事三版——《一个人的内容团队：6 步从找题走到待发》
《一篇稿只让我做 2 次判断：六步走到待发》《6 步：稿子从找题走到待发》。
逐字相似度只有 0.19–0.25，任何字符串阈值都抓不住；但读者一眼就知道是同一篇，
「待发 8 篇」于是成了虚高数字。根因不是标题写得像，是**入池和立稿前没有人回头看**。

决策：
1. 判重放在纯函数里（`hosts/shared/topic_dedup.js`），两层：`dup`（强证据）与
   `suspect`（数字签名对得上，只提示）。强证据四条：归一后同标题 / 同一条证据 /
   用词重合 ≥62% / 同为「N 步」结构且落到同一结果词（6 步走到待发 ≈ 六步走到待发）。
2. 中文数字只在紧跟量词时折算（六步→6步），避免「一起」「统一」被折坏。
3. **只报不删**：草稿箱体检把同题摆出来并说「留一篇发」，不自动删账号里的东西；
   删/并是人的决定。理由：账号内容是用户的，误删不可逆，收益（少一篇重复）远小于风险。
4. **新稿显式放行**：立稿撞题直接抛错，要写第二版必须传 `allow_dup:true`——
   让「我知道它撞了」成为一个写下来的动作，而不是嘴上说「换个角度」。
5. 不做的：不做语义向量判重（成本高、不可解释）；不做自动改写标题来「躲过」判重
   （那是把重复藏起来，不是消掉）。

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

## D-029 需求走 issue：Bot 自己接单，但只有门禁能关单（2026-12-13，第 52 轮）
症状：51 轮下来每条需求只活在对话里。没有编号、没有状态、没有验收物，下一轮开工只能翻
几千行日志猜「上次做到哪」；更贵的是「做完了」全靠 Bot 自己说，没有一处能被别的会话复跑。
决策：① 需求一律进 GitHub issue（`scripts/issue_loop.js open`），带 `req`/`bot:queued`/`role/*`；
② `tick` 出计划就写死四个角色各交什么、四条验收，**不让模型每轮自由发挥验收标准**；
③ 关单只走 `close --evidence`，证据四种硬东西缺一不可：门禁 `fail=0` 且 `pass>0`、
`git cat-file -e <sha>` 认、改动全在 `harness/ docs/ scripts/`、三项必查有结果——
不全就 `rc=2`，只把差在哪贴在 issue 里，不关；④ 通道不 push、不开 PR、不动 `hosts/` `data/`，
发表/群发仍永远人点。验收：`prove_issue_loop` 40/0，进 `gate --all`（63 道）。

## D-030 需求台放进产品里：页面只消费真 label，动作只走唯一写者（2026-12-13，第 53 轮）
症状：第 52 轮把 issue 通道做出来了，但它只活在命令行——用户在产品界面上「看不见」，等于没交付。
决策：① 新增 `scripts/issue_desk.js`（只绑 127.0.0.1）+ `hosts/web/issue.html`：列表/阶段/角色全部由
`gh issue list` 的 label 翻出来，前端不自己推断；② 建单/认领/关单三个动作一律 spawn `issue_loop`，
页面不存第二份状态；关单证据不合格回 `409`（业务结论），不冒充 500；③ 热加载按「每请求重读 + `/api/version`
的 mtime+sha1」实现，改文件即生效，不做构建；④ 关单证据的允许目录加 `hosts/web/`（这棵子树干净、属产品界面），
`hosts/desktop` `hosts/shared` `data/` 仍不许碰。验收：`prove_issue_desk` 22/0，进 `gate --all`。

## D-031 需求台挂到产品自己的 origin：一个进程、一个源，本机/管理员才开（2026-12-13，第 54 轮）
症状：第 53 轮的需求台是独立一页（127.0.0.1:7788），与产品不同源、产品壳里点不到——「整体闭环」里它仍是外挂。
决策：① `scripts/issue_desk.js` 抽出 `makeDeskHandler({mount})`，独立跑与挂进运行时共用一份实现；
② 运行时把 `/issue-desk/` 与 `api/*` 挂在同一 origin，页面改用相对路径，`/issue-desk` 302 到带斜杠；
③ 这页等于 GitHub 写权限，**只对本机或管理员令牌开**，其余 403 `issue_desk_local_only`，不静默降级成只读；
④ 产品网页壳顶栏加「需求台」入口；桌面左轨（31k 行 index.html）留到下一轮，先不硬闯。
前置：`hosts/` 那 373 行更早的未提交改动（llm/runbooks/群重试）先单独入库做干净基线（`c4fa938a`）。
验收：`prove_issue_desk` 30/0（D14–D17），真起运行时 `/issue-desk/` 200、`api/issues` 返回真数据。

## D-032 巡检只接单、不关单（2026-12-13，第 55 轮）
症状：前三轮把「提 issue」做通了，但没人接单 —— 每单仍要有人在对话里喊开工，自动化名不副实。
决策：① `issue_loop drain` 把 tick+claim 合成一轮，顺手落施工单（四角色 + 四条关单闸 + 开工命令）；
② 需求台/运行时每 180s 自动扫，`/api/patrol` 手动触发，`BITBOT_ISSUE_PATROL=0` 可关；
③ **自动线止于接单与施工单**，关单仍只走 `close` 的证据判定（P31/D19 钉死巡检不调 `gh issue close`）；
④ `changed` 清单必须真在 commit 里（`changed_not_in_commit`），门禁自己也不许贴假清单。
验收：`prove_issue_loop` 53/0、`prove_issue_desk` 38/0、`gate --all` 64/64。

## D-033 类型判定先看标题、否定表达不算信号（2026-12-13，第 56 轮）
症状：巡检自动接 #42 判成 bug/eng+qa，实际是功能需求 —— 正文里「不报错」命中了 bug 词，产品与架构两棒没人接。
决策：① `guessType` 先匹配标题，标题无信号才看正文；② `不报错/不抛异常/不会失败` 等否定式先摘掉再匹配；③ 分类器改动必须有正反例门禁（P6b–P6d），不靠「看着对」。
边界：贴错类型的旧施工单不回填，留在库里当反例。
验收：`prove_issue_loop` 56/0、`gate --all` 64/64。

## D-034 桌面 App 里的需求台：一个 iframe 复用同源页，边界让步要有前置（2026-12-13，第 57 轮）
症状：前四轮的「产品里」其实是 web 壳（浏览器看板），用户天天开的桌面 App 根本没有入口 ——「怎么没体现」是事实。
决策：① App 左轨加「需求台」，面板里 iframe 装运行时同源的 `/issue-desk/`，不复制第二套 UI；② 输入框加「提需求」，草稿走 `postMessage` 只填表单、不代点建单；③ 地址只认 `bitbot.runtime.info()`，没连上就说没连上；④ `hosts/desktop/` 纳入关单边界，但前置是先把旧改动单独入库做干净基线，且 `changed` 必须在 commit 里。
边界：自然语言直接建单（内核工具）仍未做，别把「草稿一键进需求台」说成「对话里说一句就建单」。
验收：`prove_issue_desk` 55/0（D26–D27b）、`prove_issue_loop` 57/0、真 App 截图。

## D-035 需求入口是对话里的卡片，不是一页看板（2026-12-13，第 58 轮）
症状：第 57 轮把整屏页搬进 App，用户仍说「这不是我要的」—— 因为判据不是「在哪打开」，而是**要不要离开对话**。
决策：① 卡片是 `#log` 里的原生节点，不是 iframe；② 触发两条：发送时按本地规则识别（不拦发送、卡可忽略）+ 工具条「提需求」；③ 建单走内核方法 `issue.open`（服务端 spawn `issue_loop.js`，不重写 GitHub 读法）；④ 建完折起，状态走 `issue.get` 轮询，关了停；⑤ 没连上运行时就不建单。
边界：识别是词表规则，不是模型判意图；卡里不设「关单」按钮，关单仍只认证据。
验收：`prove_issue_desk` 72/0（D28–D35d）、`prove_issue_loop` 61/0（P32 系）、真 App 里建出 #45/#46 并截图。

## D-036 证据不许手填：`close --auto-evidence`（2026-12-13，第 59 轮）
症状：关单闸只认四件硬东西，但这四件一直是人手写进 JSON 的（我自己前两轮就这么贴的）—— 能挑，就等于没闸。
决策：`close --auto-evidence` 现跑 `gate --all` + 三项必查，数字从输出解析（`OK 64/64`→0 红、`FAIL 60/64`→4 红、解析不出留空），`changed` 从 commit 读，证据里记 `auto.commands`；施工单模板也改成这条路。手填 `--evidence` 只作兜底。
边界：命令可用 `BITBOT_*_CMD` 替换（测试缝），拿它绕过等于改证据来源；巡检仍只接单、不自动关单。
验收：`prove_issue_loop` 71/0（P33–P37b）、真跑 `close 47 --auto-evidence`。

## D-037　界面闭环的判据是「行为」，不是「壳里有这段字符串」（2026-12-13）

**背景**：第 60 轮把「开工/关单」做进需求卡，静态门禁全绿（`prove_issue_desk` 79/0），真机一点却是死的：
卡内 `t` 被输入框变量遮蔽，handler 第一句 `t("issueCardClaiming")` 就 `Uncaught TypeError`，按钮连状态都不变。
同批还踩到两个「环境态冒充产品缺陷」：runtime/gate 的 spawn 子进程继承 `BITBOT_RUNTIME_PORT/DATA_ROOT`，
`gate --all` 里自起 runtime 的门禁撞端口，界面关单 61/64、shell 同命令 64/64；以及关单失败原因写进 detail 后
被 5s 一次的 `tick()` 重建冲掉，人只看到「没过」。

**决定**：① 卡片内文案一律走别名 `tr()`（IIFE 里的 `t` 会被输入框遮蔽），门禁禁止裸 `t("issueCard...` 且要正反对照；
② 所有 spawn 出去跑门禁的子进程（runtime 侧、gate 侧）都剥 `BITBOT_` 前缀——**门禁判的是代码，不是这台机器当前的运行态**；
③ 失败必须自证：把 `out` 末行摆到卡上、全文进卡级变量由 `renderDetail` 贴回，不许只写「没过」；
④ `sessions.json` 这类「活着的 App 正在追写」的文件，判据改成「2.5s 内还会再变才算 app 写的」，门禁写完就收手。

**边界**：这几条只保证「界面里点下去真的会发生、失败能看出为什么」，不保证门禁本身够严；静态断言仍是主体，
行为级门禁（jsdom 里真点一次）还没做。**验证**：`prove_issue_desk` 85/0、`prove_runtime_server` 294/0、
故意 export `BITBOT_RUNTIME_PORT` 后 `gate --all` 仍 64/64；#50 在界面里点完 建单→开工→关单。

**产物**：`harness/reports/2026-12-13-ui-loop-in-app.md`、`harness/reports/issue-queue/50.md`。

**下一轮建议**：`issue.open` 从界面发起慢到 60s+（卡片停在「在建单…」），且从 `hosts/desktop` 目录启动 App 时
发消息会因 `moon run cmd/desktop_turn` 找不到路径失败——这两条是「闭环能用但启动/建单环节还不够稳」的第一优先。

---

## D-038 需求台是「侧栏的第二视图」，不是弹层

**定什么**：需求台不浮起来（整屏/抽屉/蒙层都不行），是侧栏第二种内容 —— 左轨在「需求 ↔ 对话」切 `#agents[data-view]`，`#sb-issues` 常驻。
**为什么**：用户两轮说「弹框还是很奇怪」「不应该弹框吧」。这不是尺寸问题，是层级问题：需求台和「和 Bot 对话」平权，浮层再窄也是在盖住主界面。
**边界**：侧栏只看有哪些单 + 点一行回对话挂卡；建单/开工/关单只在卡上点（不设第二处状态源）。已关按 GitHub `state` 而非 label 算；列表只读 `issue.list`，视图可见才 5s 轮询。
**怎么验证**：`prove_issue_desk` D41（常驻 DOM）/D41b（`data-view`+`setView`）/D41b2（让位必须内联 `!important`）/D41c（整仓无浮层节点）/D41d（只读 `issue.list`+`focus`）/D41e（轮询可停）/D41f（暴露 `focus`）。
**坑**：`body.grok-ui.ref-surface:not(...) #agents .v16-grouped-lists` 带 `!important` 且特异性更高，自家 CSS 压不住 —— 临时藏块只能写内联 `display:none!important`。
**产物**：`hosts/desktop/index.html`、`harness/reports/2026-12-13-sidebar-issues-view.md`。

## D-039 需求台的三种「空」和唯一出口（2026-12-13，第 65 轮）
症状：侧栏切成「需求」后没有明说的返回（只能再点左轨，读不出等于返回）；空态是一整段话在 267px 里堆三行，还把「一条单都没有」和「单都关了」混着说；角色名会挤掉标题。
决策：① 头部最左固定 `‹` 回会话，带 `title`/`aria-label`（三语）；② 两种空态一律「主行一句话（发生什么）+ 说明一句话（怎么让它发生）」，主行 13px 墨色、说明 12px 灰；③ 角色 `max-width:42%` 截断、标题优先；④ 已关单只读，不提供「再开工」。验收：`prove_issue_desk` D42b/D42c/D42d（空态两行、`‹` 与 `setView`、角色截断）。
产物：`hosts/desktop/index.html`、`harness/reports/2026-12-13-issue-desk-polish.md`。

## D-040 关单被拒要说清是哪一条，不许只说「没过」（2026-12-13，第 65 轮）
症状：`issue_loop close` 失败时界面只有 `out` 末行（`FAIL 60/64 条门禁通过`），人看不出该修哪条，只能去翻日志。
决策：① `issue_loop` 保持输出首行 `拒绝关单：<code,code>`（已有）；② runtime 在 `rc=2` 时解析成 `codes: []` 随 `{ok:false,error:"evidence_rejected"}` 返回，**不吞原文**（`out` 仍带）；③ 界面优先用 `codes` 去掉 `gate_red:`/`eval_missing:` 前缀点名，拿不到才退回末行；④ 命名到「门禁名」一级即可，暂不下沉到断言名。验收：D40（界面优先 codes、退路末行）/D40c（runtime 解析 `拒绝关单：` 且界面去前缀）；产物 `hosts/shared/runtime_server.js`、`hosts/desktop/index.html`。

## D-041 宽度不够时先退让，再谈好看（2026-12-13，第 66 轮）
症状：同一张截图里三处「别扭」，量下来都是容器宽度 vs 内容长度没兜底：输入卡工作条 143px（把写作区压成一行）、侧栏头被错误码压成逐字竖排、回到底部按钮压在居中提示上。
决策：① 短栏里的文字一律 `white-space: nowrap`，可缩的只有「计数/标题」这类，且缩成省略号，**不许逐字折行**；② 机器错误码不直出（`runtime_not_configured` 是给日志看的），界面说人话、原文进 `title`；③ 一条里超过两行的旁注（另有 N 篇、成稿标题）并进 `title`，不占行；④ 动作横排放不下就竖排成右侧窄列，不靠缩字号硬塞；⑤ 两行空态的静态文案写在 HTML 里——`data-i18n` 只在切语言时回填，只挂它会空白。
坑：绝对定位元素同时给 `left`+`right` 又显式给 `width` 时，`right` 被忽略（过约束），改一侧必须把另一侧设 `auto`（实测 x 877→1187）。
验收：`prove_issue_desk` D44/D44b、`prove_content_workbench` S3（条高 ≤80px、按钮不拼长标题、动作竖排）。

## D-042 正文只在主进程过一遍，绝不回渲染端（2026-12-13，第 67 轮）
症状：给人用的主键「复制 · 发这一篇」只复制标题；换成复制正文后连踩三层——裸 id 传进 runtime 恒 `article_id_required`、按 IPC 结构读 runtime 返回值得到 `[object Object]`（它只回 preview+sha1）、渲染端 `clipboard.write` 非手势被拒。
决策：① runtime 的只读方法一律收对象，preload 可能传裸 id，所以入参先归一（`typeof payload === "object" ? payload : {id: payload}`）；② IPC 与 runtime **同一方法必须同一形状**，页面只写一套读法；③ 需要整篇正文时走主进程（`bitbot:copy-article-body` 读文件 + `clipboard.write({text,html})`），正文不进网页内存、不破只读面边界；④ 主键要是「人真正要带走的东西」（正文），标题降次键。
验收：`prove_content_workbench` S4（主进程双格式、正文不回渲染端）/ S5（三处裸 id 归一）；真机 `pbpaste` + `osascript` 双证据。

## D-043 一次失败只留一块（2026-12-13，第 68 轮）
症状：同一次失败在群里被写成四层——`【升级给人】质量闸未过` 卡、成员行「回复失败」、`【验收】FAIL · 第 3/3 次 · 第 1 棒` 卡、「停在情报侦察员…」下一步条，同一句原因出现两到三次；用户的原话是「这界面怎么看着那么变扭」。
决策：① 失败卡标题写人话（`第 N 棒没跑通 · 谁 · 第 n/max 次`），机器腔 `【验收】PASS/FAIL` 不许回界面；② 红卡落位后**向前吸收**紧邻的升级卡与「回复失败」成员行（`roomAbsorbFailureNeighbors`），吸收数写 `dataset.absorbed` 便于真机量；③ 汇总卡凡已在上方红卡点过名的失败成员，不再复述原因、不再画接力链（全红时整卡只留「收了几份 / 有没有产物 / 重新执行」）；④ 一份都没收到时不并排写「未收齐（部分完成）」——`收齐 0/1` 已经说完了。
坑：吸收必须在 `roomAppend` **之后**调用；未进 DOM 时 `previousElementSibling` 恒为 null（首版就死在这，实测 `absorbed=""`）。
验收：`prove_agency_qa_verdict` 7/0（新增机器腔负向 + 吸收顺序断言）；真机 `esc=0 / qaFail=1 / err=0`，截图 `/tmp/f4.png`。

## D-044 侧栏第二行说职责；探活回合既不入库也不上屏（2026-12-13，第 69 轮）
症状：每个 Bot 的第二行要么是名字本身，要么是 `ListMachines: 3 registered…`；点开某个 DM 整屏英文回执（24 条里 24 条）。
决策：① 同一处样式只许有一套口径 —— 1186 行已定「bot 视图看角色行、`.meta` 让位」，5122 行又写了一段反向的（`display:block/!important`），后写的赢；重复段删掉，不再靠文件顺序决胜负；② 角色行取 `job`，`job` 等于名字或为空时回退 `description` 的第一分句 —— 字段被填成名字是数据现实，界面要能兜；③ **落库口径在两条路径上必须一致**：IPC 有 `skipSession`、runtime 没有，于是探活回合全进 `sessions.json`；服务端补 `skipStore`（`skipSession` 或正文 `ListMachines`）；④ 已经被写脏的历史在渲染层按「user ListMachines + 紧随的机器名/FFI 回执」整串跳过，全跳空时回落欢迎态（不许白屏）。
边界：不改 `sessions.json`，脏行仍在盘上；空 DM 的欢迎语仍是全局那句，按 Bot 定制另做。
验收：`prove_sidebar_summary` 12/0（R1 样式唯一、R2 角色回退、P1 服务端 skipStore、P2 界面整串跳过 + 空态回落）；真机 `lm 16→0`、`ffi 8→0`。

## D-045 空会话要先说「你在跟谁说话」（2026-12-13，第 70 轮）
症状：清掉探活回执后，空的 Bot 私聊露出全局起步页——「晚上好，我是 Bit Bot / 今天想做什么 / 进入内容工作台」，输入框还写着「给 Bit Bot 发消息…」。
决策：① DM 空态是**认人**页，不是起步页：头像 + 名字 + 一句职责 + 一行「还没聊过」+ 1–2 个按职责生成的起头；② 职责与侧栏同一口径（`job` 等于名字则回退 `description`），两处不许各写一套；③ 起头建议**只填输入框**，绝不代替人发（人闸在输入框那一步）；④ 拿不到 bot 就回落通用欢迎，宁可回到旧页也不猜；⑤ 输入框 placeholder 跟着会话走（`给 X 发消息…`）——「在跟谁说话」要在三个地方一致：标题、空态、输入框。
边界：会话对象仍没有 `bot_id`，现在靠标题反查名字；正解在 `sessions.create` 落 id，下一轮。
验收：`prove_sidebar_summary` 17/0（D1–D5）；真机两个 Bot 的 role/seeds/placeholder 各自正确，点建议后 `log` 节点数不变（未发送）。

## D-046 需求台是「视图」不是「侧栏的第二段列表」（2026-12-13，第 71 轮）
症状：点「需求台」只把左栏换成需求列表，右侧还挂着上一个 Bot 的私聊空态；顶栏仍写那个 Bot 的名字。于是用户看到的画面是「一个 Bot 的聊天页 + 一列需求」，闭环在界面上没有落点。
决策：① 需求视图是一等视图：右侧有自己的主区（`#issues-main`：标题 + 一句流转说明 + 在办列表 + 空态），会话区（`#log` / `#composer` / 身份行 / key 提示条 / 回底键）整块让位；② 顶栏中间的 pill 写「当前对象」，切过去就是「需求台」，切回来恢复 Bot 名与原字；③ 侧栏与主区**同一数据源、两种密度**：侧栏是窄目录（含「已关 N 条」折叠），主区只列在办，点一行回对话并把那张卡挂出来；④ 两个视图的顶端同高 80px、列表左缘同一条竖线（容器 55 / 正文 63），切视图不许上下跳；⑤ 让位必须内联 `!important`（外层主题表特异性更高，普通 CSS 压不住，同 D-044）。
边界：pill 的图标仍借用 Bot 的绿底，需求视图的中性配色下一轮；主区暂无「已关」折叠。
验收：`prove_sidebar_summary` 24/0（D6–D12）；真机需求视图 `imInner=[497,55,760,312]`、`composer=none`、`pill=需求台`，切回 `log=flex`、`pill=情报侦察员`；截图 `/tmp/j29-issues.png`、`/tmp/j30-back.png`。

## D-047 需求台要说「过程」，不是「结论」（2026-12-13，第 72 轮）
症状：71 轮把需求台做成右侧一栏后，那一栏只有「在办列表 + 空态」；在办 0 条时，人看到的永远是空态。闭环在 GitHub 上是齐的（建单 / 接单计划 / 认领 / 证据关单），界面上却一个字都没有。
决策：① 需求台的第二形态是**历程**不是「详情面板」：时间轴 + 每段指向的证据（commit / 门禁数字 / 时间 / 谁）；② 数据只从评论区读，`timelineOf()` 只归类不推断，认不出的记为 `note`，界面照原样显示，不编造步骤；③ 仍不开弹窗、不跳整屏，列表 ↔ 历程在主区同一块地里换形态，详情打开时主区标题让位、返回时还原；④ 点行改为开历程，「回对话」降级成详情里的一个按钮（旧口径作废，D12/D41d 同步改口径，不为过门禁绕路）；⑤ 历程为空就明说「还没有动作记录」，不画空竖线。
边界：第一段 head 现在是整条需求标题（最长 70 字），下一步换短标签；在办为 0 时仍先给空态，未改成「下面是最近关掉的 5 条」。
验收：`prove_sidebar_summary` 28/0（D12 改口径、D13–D16 新增）、`prove_issue_desk` 100/0、`gate --all` 65/65；真机点 #50 得到 4 段 `planned,claimed,closed,closed` 且第三段带 `4d3caf01`，返回后标题还原；截图 `/tmp/k6-detail50.png`、`/tmp/k7-back.png`。

## D-048 空态是给「从没建过单」的人看的，不给有历史的机器（2026-12-13，第 73 轮）
症状：72 轮把历程摊开后，最常见的一态（在办 0、历史上一堆已关）在页面上被写成「没有在办的需求 + 已关 15 条 ▾」。人读到的是「这机器什么都没跑」；同一屏还有「15 条已关 / 已关 15 条」两套说法，侧栏第二句「建单会出现在这里」答非所问。
决策：① 空态只在 `all.length === 0` 出现；有历史单、只是当下没在办时，主区写「没有在办的需求 / 下面是最近关掉的 5 条」并直接列 5 行，底部「已关 N 条」展开全部且**不重复渲染第二份**；② 同一件事只准一套词：主区与侧栏共用 `sbiClosedN`，删自造 key；③ 历程 `planned` 段 head 用短标签「接单 · 类型」（原文进 `full` 悬停），不再把需求标题抄第二遍；④ 详情正文与标题重复（相等或前缀）时不画；⑤ 门禁是行为契约：D12 口径随行为改，新增 D17–D19 锁住这三条，不为过门禁绕路。
边界：仍不弹窗、不跳整屏；建单入口仍只在对话卡片。
验收：`prove_sidebar_summary` 31/0（D12 改口径、D17–D19 新增）、`prove_issue_desk` 100/0、`prove_runtime_parity` 15/0、`gate --all` 65/65、`moon test` 460/460；真机 5 行 + 展开 15 行 + #50 首段「接单 · feature」且无重复正文；截图 `/tmp/n6-list.png`、`/tmp/n9-detail.png`。

## D-049 列表里先读需求、再读编号；按钮说动作、标签说计数（2026-12-13，第 74 轮）
背景：真机五张卡的抬头是 `#52 / 已关`、`#51 / 已关` 竖着排，人先读编号不读需求；长标题折两行把卡片撑成 62/90 两种高；主区底部那颗「已关 15 条」是按钮却写成标签。
决策：① `imRowOf` 先入标题、后入 `#N / 状态`；标题 clamp 2 行；已关只降标题色，不整体降透明（降透明像禁用项）；② 条数只有一处来源：主区按钮写「展开全部 N 条」（动作），侧栏窄栏折叠行写「已关 N 条 ▾」（计数），两处数字都取各自 `closedList.length`，不另算；③ 顶部「在办 0 条 · 最近关掉的 5 条」是一行分组标签，不再与侧栏的「在办的需求为 0」抢着说；④ 详情元信息与历程之间必有 1px `--line` 线，分隔点由 CSS 生成、不在文本里拼。
边界：仍不弹窗、不跳整屏；不在办 0 时也不把「展开全部」做成第二份列表（`dup = !hasOpen`）。
验收：`prove_sidebar_summary` 32/0（D18 改口径、新增 D20）、`gate --all` 65/65、`moon test` 460/460；真机六行 + 详情 #50 分隔线 y=251；截图 `/tmp/p74-desk4.png`、`/tmp/p74-detail50b.png`。

## D-050 在办几条写在标题边；谁来做写进详情；需求原文按 Markdown 读（2026-12-14，第 75 轮）
背景：真机第一次出现「在办 1 条」的活单（#53）。三处别扭：① 主区标题只有「需求台」，在办几条要靠数卡片；② 侧栏行第三列塞角色名单，273 宽里被截成「产品 · 架构 · 实现 …」；③ 详情正文是 Markdown 源码，`**类型**：feature`、`## 要什么` 原样摆在纸上。
决策：① 在办计数做成标题右侧胶囊「在办 N 条」，数字取 `openList.length`（与列出来的行同源），在办 0 时 `hidden` + `display:none` 不占位；② 侧栏一行只留「需求 / #N + 状态」两行字，角色名单改挂详情元信息「分工」——窄栏放不下的信息不该截成省略号硬塞；③ 正文只认小标题/有序无序列表/粗体/行内码，**只造 DOM 节点不拼 innerHTML**（需求正文谁都能写）；④ 详情标题加 `text-wrap: balance`：同一条 49 字标题在 696 宽下从 684/198 变成 432/450，末行不再只剩一两个词。
边界：仍不弹窗、不跳整屏；Markdown 只覆盖这四类，其余按原文纯文本；侧栏不新增第三行（要更多信息去详情）。
验收：`prove_sidebar_summary` 35/0（新增 D21 计数同源/0 条不占位、D22 侧栏无角色列+详情分工+标题 balance、D23 Markdown 渲染无 innerHTML）、`prove_issue_desk` 100/0、`gate --all` 65/65、`moon test` 460/460；真机 #53 计数「在办 1 条」61px、侧栏 `hasRole=false`、正文 `heads=[要什么,验收] li=3 strong=1 code=3 raw=false`。

## D-051 人发完那一下要能在界面里落账，不许把人赶回终端（2026-12-14，第 76 轮）
背景：北极星连续几周「待发 8 / 已发 0」。`feltLoopView` 的 L2 自己写着 `next_unlock = "发表后 track 回填阅读"`，界面上却没有对应按钮 —— 人按提示在后台发完，还得回终端跑 `track --title`，闭环断在「请你去发」和「发完告诉我」之间。
决策：① 新增 `attestPublished`：只认 `publish` 阶段（或已有 `media_id` 的待发稿），写 `publish_id:"manual-YYYYMMDD"` + `live_at` + `attested{by,at,note}` 并进 `track`；`not_ready` / `removed` / `no_article` 三种拒绝**一个字节都不写**；二次点击 `already:true` 不重写。② 这条路不调微信接口 —— 未认证号 `freepublish` 恒 48001，群发只能人点，人点的那一下就是回执。③ 但它**不许冒充**接口回执：`describeArticle` 对带 `attested.by` 的稿写「人确认已在后台发出」。④ 工作条只在 `level===2 && art.id` 出现这颗键，发完重读即收起，不给第二次误点。⑤ 新写路径必须登记进运行时方法表、岔路口、parity 账本、写方法白名单 —— 门禁红了是设计，不是障碍。⑥ 不在未发表的稿上点它演练成功路径：那是把北极星写成假的，成功路径只在临时数据根上验。
边界：不自动轮询微信侧是否真的发出（无凭证、也不该猜）；L3 点亮仍缺 north 入参，记完账条子会回到 L1/L2。
验收：`prove_content_workbench` 27/0（A1–A12）、`prove_runtime_server` 294/0、`prove_runtime_parity` 15/0、`gate --all` 65/65、`moon test` 460/460；真机条子 L2 四键单行不溢出、`wx.attest("no-such-id")` 回 `no_article` 且不落盘。

## D-052 发完之后那一段：板自带北极星数，条子才翻得到 L3（2026-12-14，第 77 轮）
背景：第 76 轮让「我已在后台发表」能落账，但 `feltLoopView` 在界面里只拿 `board` 调、没有 `north`，`level` 永远停在 L1/L2 —— 人点完账记上了，条子还喊「去发表」；而 `published>=1` 与 `reads>=1` 合成一个 L3，会在没有阅读样本时说「本周已有回填」。
决策：① 北极星的两个数由 `statusBoard()` 自带（`north:{published_this_week,reads_n,week_from,latest_published}`），口径与 `scripts/north_star.js` 同（本地周一、按 history 跃迁数篇、`funnel(7d)` 阅读样本）；`feltLoopView` 缺 `north` 入参时回落 `board.north`，界面各处不再各算一份。② L3 分两种说法：`reads>=1` 才是「价值回填」，只有 `published` 时说「已发出待回填 / 还差一次阅读回填」，不许冒充回填。③ 阅读数是唯一机器拿不到的数（未认证号 datacube 恒 48001）→ 条子里就地一栏「阅读数 + 记下」，走 `wx.metrics` → `wechat.pipeline.metrics`，回车即提交；运行时没起时如实回 `runtime_unavailable`，不另写一份盘。④ 工作条的「我已在后台发表」改成按「有稿在草稿箱」出现（`copy.canAttest`），不按 `level===2` —— 否则本周发过一篇后环到 L3，箱里剩下那 8 篇再也没有记账入口。⑤ L3 有阅读样本且箱里还有稿时，条子指向**下一篇**（主键复制的是下一篇的正文），不是那篇已发的。
边界：不自动抓阅读数；`reads_n` 只数「有样本的篇数」，不是阅读总量。
验收：`prove_content_workbench` 43/0（B1–B16）、`prove_felt_loop` 12/0（F11–F12）、`gate --all` 65/65、`moon test` 460/460；真机（临时数据根）L3 待回填 → 填 320 → 记下 → 翻「价值回填/本周已闭环 1 篇；箱里还有 8 篇」，`metrics.json` 落 `{read:320,source:"manual"}`，`north_star` 与板同读数（已发 1 / 阅读样本 1）。

## D-053 顶栏说「这一屏是什么」；工作条把阅读数说出来（2026-12-14，第 78 轮）
背景：需求台是侧栏第二视图 + 右侧自立主区，但顶栏仍由 `syncIdentity` 按「有没有群」算 —— 群还开着（`v16-room-active` 一直在）时就照旧画群名和「协作与产物」，左栏和主区已经是需求台。用户原话「左侧顶部和列表显示的都跟整体风格不一致」，指的就是这一屏两条规则同时成立。另一半：L3 只说「本周已闭环 1 篇」，不说这篇读了多少 —— 北极星问的是「有人看了吗」，只报篇数等于没回答。
决策：① 视图是「这一屏的对象」，优先级高于「背后开着哪个群」：`syncIdentity` 里算一次 `inIssues`，需求视图下把 `#v16-room-title` 藏起（胶囊被 setView 写成「需求台」，自然露出来）、`协作与产物/分享` 一并收起；`setView` 每次切进切出都请 `__v16SyncIdentity` 重算，避免回来时标题是空的。② 胶囊名字在 `v16-room-active` 下是被 `display:none !important` 按住的，需求视图要单独放开一行 —— 否则顶栏只剩一个 ☰。③ `north` 补 `reads_value`（本周最新一条阅读样本的原值），**没有样本时给 `null` 不给 0**：0 会被读成「这篇没人看」，是另一种假账。④ 侧栏三条观感一次收：0 在办不挂胶囊、空态只留一句、行距对齐主区（上下 10 / 行间 6 / 元信息 5），文字左缘仍钉在 16（与空态、折叠行同一条线，颜色条占的 3px 不算进文字）。
边界：不改 `issue_loop` 的 `guessType`（含「跑」判 `doc`，本轮 #56 又被判成 doc）；不自动抓阅读数。
验收：`gate --all` 65/65、`prove_sidebar_summary` 39/0（D24–D27）、`prove_content_workbench` 45/0（B17–B18）、`prove_issue_desk` 100/0、`moon test` 460/460；真机三态顶栏（群名 / ☰ 需求台 / 群名）+ 侧栏左缘 63/63/63 + 条子「本周闭环 1 篇 · 阅读 320，箱里还有 8 篇」。

## D-054 北极星只能由 Bot 自己推到「待发」；最后一格卡在账号白名单（2026-12-14，第 79 轮）
症状：78 轮之后 `ready_this_week` 仍是 0 —— 界面上每一屏都改得动，本周却没有一篇新稿被推上去；`wx.js doctor` 给 `errcode 40164`（出口 IP 不在公众号后台白名单），此前几轮笼统记成「未认证 48001」。
决策：① 北极星分子只认「本周新进入 design/publish 且审稿对得上」，所以每轮至少要有一篇新稿走完 选题→落稿→审稿→排版，只改界面不算推进；② 箱里压着多篇时，交接先推本周新稿（`north.new_ready_this_week`），旧稿退回噪声 —— Bot 这周交了哪篇，人先审哪篇；③ 推箱被 40164 挡住是账号侧动作，代码不绕：报错原文照抄，下一步由人去后台加白名单。
验收：`prove_content_workbench` B19（north 点名本周新稿）/ B20（交接优先新稿）；`ready_this_week` 0→1（`north_star.js --json`）；`gate --all` 65/65。

## D-055 账号卡住不等于稿子卡死；箱外的稿不许喊「去草稿箱搜」（2026-12-14，第 80 轮）
症状：白名单（`40164`）让稿子停在 `design`，看板照旧说「后台 → 草稿箱 → 搜优先标题」——人打开后台搜不到任何东西，只能回问一句「稿呢」。根因是 `publishHandoff` 只认 `need_you`，而箱外稿天生不在 `need_you` 里。
决策：① 交接必须分 `mode: box | local`——在箱走一键（搜标题点发表，这是真审批），箱外走手动接力包，不许混着说；② 箱里有稿时永远先点箱里那篇（能一键的 > 要手粘的），本周新稿若也在箱里才由它顶上；③ 箱外稿给 `wx.js handoff` 出的包（`paste.html` 图内联、摘要不进正文、反引号换等宽块 + `README` 三步 + 校验读数），出包前两道闸：无 html 拒、`review.draft_sha1` 对不上当前 draft 拒；④ 箱里 N 篇与本机 M 篇分成两句说，别合并成「待发 N+M 篇」；⑤ 手动接力不计入「待发」口径——北极星要的是「人只审批」，手粘是生产劳动。
坑：`need_you` 只收已在草稿箱的稿，任何拿 `need_you[0]` 当「这一次的稿」的代码在白名单没通时都会指错；`article.html` 里摘要是一段普通 `<p>`、反引号没渲染，直接粘会重复且露 Markdown。
验收：`prove_content_workbench` B21–B28（55/0，含 local 模式 `you_do` 含 `paste.html`、`can_attest=false`、出包四闸）；`wx board` 文本板先给箱里那篇、另起一句给箱外那篇。

## D-056 首图是稿子包的一部分，不是正文的一部分；design 必须自带一张（2026-12-14，第 81 轮）
症状：`publish_readiness` 第一条是「正文一张图都没有」，而 long 体稿天生没图 —— 于是每篇都得有人临时做一张图塞进 `cards/`。到第 80 轮为止 2/2 真稿都是这么来的：只要这一步靠人，Bot 就推不到「可发」，白名单通了也发不出去。第 80 轮那篇《草稿箱堆了 9 篇》更典型：`cards/arch-01.png` 在磁盘上，`article.html` 里 `<img>` 是 0。
决策：① `design` 收口成 `ensureLeadImage`——正文已有图一张不动；没有图就本机离线渲一张 1200×511@2x（headless Chrome，`cards/cover-01.png`），渲不出来如实回 `no_chrome`，不假装有图；② 首图存在而正文没引用它时由 `renderHtml` 排到最前面——**只改 `article.html`，不碰 `draft.md`**，否则审稿的 `review.draft_sha1` 会被自己作废；③ 同一句话不许在三条 design 入口各写一遍：CLI `wx.js design`、主进程 `main.js`、运行时 `host_ffi.js` 全走 `ensureLeadImage`（`prove_content_workbench` B37 钉住）；④ 新增 `hosts/shared/wechat_cover.js` 必须进 `pack-box.sh` 的 shared 清单，否则包内 `require` 是死簇（`prove_box_pack_list` B1a 会红）。
坑：按宽度硬切标题会把「9 篇」劈成「9 / 篇是裸稿」——断行只在标点后、按标点强弱排序，不用 flex 排版（页脚会被超长标题顶进正文）。
验收：`prove_content_workbench` B29–B37（67/0，含真出图 2400×1022、已有图不覆盖、纯文字稿自动补图）；`prove_box_pack_list` 24/24；`gate --all` 65/65；`moon test` 460/460；真稿《草稿箱堆了 9 篇》`<img>` 0→1、`handoff` `images_inlined` 1。

## D-057 「在箱」不等于「能发」：待发队列只许装能发的稿（2026-12-14，第 82 轮）
症状：箱里 9 篇「等你发」，其中 1 篇正文 0 张图（纯文字 941 字）。看板把它和其余 8 篇一起算成「已就绪」，人点开只会看到一屏字，然后回问「你说能发，图呢」。
决策：① 进箱前过一道门面闸（正文有图 / 有封面 / 摘要成句 / 标题没断 / 字数够），过不了的从 need_you 摘出，转「箱里那版缺件」并列进 bot_doing，条子单起一句说「别点它发表」——**宁可少报一篇，不许报一篇发不了的**；② 判据只能对「本机这份就是推上去那份」说话：`article.html` 的 mtime 晚于 `publish.json.at` 2s 即判漂移，同样不算待发，等重推；③ 判据只有一份，放在 `hosts/shared/wechat_face.js`（界面与 CLI 同读），`scripts/publish_readiness.js` require 后原样再导出；④ 新增 shared 文件必须同步 `pack-box.sh` 的 shared 清单。
边界：本轮不补图重推（`40164` 未通、重推要 API），也不删草稿箱里的稿；只把「能发 / 不能发」说清楚。
验收：`prove_content_workbench` B38–B41（72/0，含 drift 用例）；`prove_publish_readiness` 42/0 口径不变；`prove_box_pack_list` 24/24；真跑 `need_you 9→8` 且条子点名那 1 篇；`gate --all` 65/65、`moon test` 460/460。

## D-058 「先发这一篇」必须说得出理由：排序按值得发，不按最新（2026-12-14，第 83 轮）
症状：第 79 轮起 `publishHandoff` 让 `new_ready_this_week` **无条件压过** `need_you[0]`。真跑 `wx board`，它推的是 182 字、0 张表、人味 69 的那篇——只因为它是本周新稿；同一故事在箱里另有 1025 / 1725 字两版，箱里还压着 1381 字（味 92）和 1507 字（味 87）的。修「永远是旧稿」，修成了「永远是新的那篇」。
决策：① 排序口径单放 `hosts/shared/wechat_pick.js`：**厚度档**（<300 短稿 / 300 / 600 / 900 / 1200+）→ 本周新稿 → 人味 → 图/表，档与档之间才分先后，同档不比字数（12 个字的差别不配决定谁先发）；② 短稿不当主推，除非箱里只剩短稿；③ 主推必须在板上写出「为什么是这篇：N 字 · N 张表 · N 张图 · 人味 N」——说不出理由的主推，人没法否决它；④ 「先别动」的 7 篇按同一口径排序、按 id 扣掉主推（原来按「跳第一条」扣，主推换位后会把自己再列一遍）；⑤ 没有厚度数据时保持原顺序，「本周新稿优先」作为回落——GUI/老 fixture 不因新规则乱跳；⑥ 新增 shared 文件同步 `pack-box.sh`，浏览器侧靠 `index.html` 里排在 `wechat_human_board.js` 之前。
边界：不做语义查重。第 83 轮量了 14 篇三套相似度，真同义对 0.16–0.39、真不同对 0.21，**没有断层**；硬判会把不同稿当同义藏掉。查重等 topic 关联落地。档位边界（1186 字味 100 排在 1381 字味 92 之后）是人为取舍，已在报告里明写。
验收：`prove_content_workbench` B42–B50（81/0）；`prove_box_pack_list` 24/24；真跑主推 182 → 1381 字那篇且带理由；`gate --all` 65/65、`moon test` 460/460、`eval_wechat --all` PASS。

## D-059 人的那一步，先由 Bot 自己走过一遍（2026-12-14，第 84 轮）
症状：手动接力这条路（出包 → 后台粘贴 → 发表 → 回填）第 80 轮就交了，没人走过。第 84 轮真开粘贴页量了一次：⌘A 全选拿到的 1065 字里**带着页面底部那句「⌘A 全选 → ⌘C 复制 → 粘到正文区（这一段不会跟着复制）」**——`position:fixed` 不挡选区，只有 `user-select:none` 挡；而 80 轮 README 明确写着「不会跟着复制」。人照着粘一次，正文末尾就多一句自我打脸的提示，第一印象当场毁掉。同一个坑还有一处：粘贴页顶上的 `<h1>` 标题也会被一起粘进正文，而后台标题是单独一个框，等于把标题顶两遍。
决策：① 凡「交给人去走」的产物，Bot 必须先自己走一遍并留下读数，不能只交文件；② 提示条与标题块都设 `user-select:none`（标题块移出 `#pg`、提到页顶、标注「填到标题框，不进正文」），提示条从 `position:fixed` 底栏改成页顶静态条——固定层除了会被复制，还会在滚动时压住正文；③ `wechat_handoff.verifyPaste()` 做出包自检：提示条/标题块是否锁定、h1 是否正好 1 个、图片是否全内联、有没有漏出本机绝对路径、正文有没有露 Markdown 记号、表格张数对不对，任一项不过就 `paste_verify_failed` 不出包（人和 Bot 都不该拿到一个要粘完才发现坏的包）；④ 已经在公众号 CDN 上的外链图（`http(s)`）只记 warn 不拦——页面上看得见、粘过去大概率还在，但没人能离线证明，所以照出包并在读数里写「粘贴时看一眼还在不在」；⑤ 白名单（40164）是唯一还得人动手的格子，`wx.js doctor` 现查出口 IP 并给出一句能照做的动作（查不到就说查不到，不编）。
边界：自检是「页面里长什么样」的静态断言 + 一次真浏览器的选区实测，不等于「粘进公众号编辑器后一定不散」——那一步只能真人验收一次。外链图能否存活同样只到 warn。
验收：真跑《改了 78 轮界面》重出包：选区 1065 → 1007 字、`hint_copied false`、`title_in_sel false`、表格 640 宽不溢出、内联图 `naturalWidth 1200` 可见、Markdown 残留 0；`prove_content_workbench` B51–B59 → 92/0；`wx.js doctor` 输出 `egress_ip 112.97.84.95` + `do_now`；`gate --all` 65/65、`moon test` 460/460、`eval_wechat --all` PASS、`harness_audit` 47/0、`check_harness` 128/0。

## D-060 首图不是一个「装饰」，是稿子在后台列表里的唯一脸（2026-12-15，第 85 轮）
症状：真数据里 `state.kind` 本来就有三种（判断复盘 5 篇 / 结果拆解 6 篇 / 实测 2 篇，另有 1 篇空），`buildCoverHtml` 却只把 kind 拼进页眉那行小字，**版面一个像素都不变**——三种体裁在草稿箱缩略图里是一排一模一样的深色块，等于没有封面。更硬的一条：`deriveMark()` 从第 79 轮就在算「标题里第一个数字」（9 篇 / 78 轮 / 还是 0），`mark` 一路传到 `buildCoverHtml` 却**从未被渲染**——那张「巨大 0 被右缘裁掉」其实是人手工做图塞进 `cards/` 的，管线的天花板一直低于人手一次。
决策：① 首图按体裁分三版：判断复盘＝巨大数字压右下、被右缘裁切（人手那张的版式，水印 12% 白）；实测＝数字大号置顶、暖黄 `#e8b04b`、标题下移；结果拆解＝标题居中、上下双细线、青灰 `#7fb2a8` 小数字做角标——三种重心、三种颜色，缩略图里一眼分得开；② `deriveMark` 真渲出来，标题没数字就不留空框（实测版退回常规纵向节奏），空 kind 落复盘版，不空版面；③ 版面计算收进 `coverLayout()`，`buildCoverHtml` 与 `renderCover` 的读数同源——不再出现「渲的是 A、报的是 B」；④ 标题可用高度从 `511-top-92` 收到 `511-top-110`，否则实测版会挑一个刚好顶到页脚的字号；⑤ 已有 `cards/cover-01.png` 不覆盖，要重出必须 `--force`。
边界：不猜体裁——`kind` 读 `state.kind`，空就是空，宁可落默认版也不从标题里编一个体裁（编错了印在封面上更丢人）。三版都是纯 CSS 绝对定位、系统字体、不联网，仍 1200×511@2x。人手做的更好的封面（如第 79 轮那张 650 KB 的「巨大 0」）不强行覆盖。
验收：真渲三版看图（`/tmp/r85/{review,test,breakdown}/cards/cover-01.png`）；真稿《草稿箱堆了 9 篇，5 篇是裸稿》重出首图（73 KB，巨大 9 压右下）→ 重排 `article.html` → 重出粘贴包自检 `paste_ok true`、1 张内联图、摘要 12–40 字；`prove_content_workbench` B60–B64 → 98/0；`gate --all` 65/65、`moon test` 460/460、`eval_wechat --all` PASS、`harness_audit` 47/0、`check_harness` 128/0。

## D-061 通道要分层：发表不需要 API，白名单只是「让 Bot 自己推箱」的可选加速（2026-12-15，第 86 轮）
症状：`publishHandoff` 早就分了 `box/local`，`you_do` 也分了两条路，但「要不要先弄白名单」这一层从没说清。第 84 轮起 `wx.js doctor` 在 40164 时直接给出口 IP + 「把这一个 IP 加进白名单」，读起来就是发表的前置；`hint` 更硬，`can_draft=false` 一律说「没有可用凭据」——而 AppID/Secret 明明显示「连接表已配置」，人被指向去翻一个本来正确的格子。同期出口 IP 在 24 小时内从 112.97.84.95 变成 112.97.80.78，这条快捷通道自己会失效。结果 `published_this_week` 连续多轮为 0，而卡点其实只有后台那一次点击。
决策：① 顺序固定为「先说发表不用它、再说加白名单（可选）」：`doctorLine` 第一句就是「发表不需要它」并给出两条现在就能走的路（箱里稿去后台点发表 / 本机稿 handoff 出包再粘）；② `wechat_account.capsLine()` 把 `can_draft=false` 拆成「凭据没配」与「凭据好、IP 被挡」两句，后者不再说「没有可用凭据」；③ `feltLoopView` 增 `channel`（`box`/`paste`）与 `channel_line`（一句「发表这一步不用 API」+ 这条路怎么走），CLI 板打印在「为什么是这篇」之后；GUI 条子暂不外露（用户对侧栏行数敏感，同 `manual_line`/`broken_line`）。
边界：不承诺白名单一定能加通，也不劝人放弃这条通道；不做「自动加白名单」（Bot 没有后台权限，也不该有）。通道只认两条，不新增第三条。
验收：真跑 `wx.js doctor`（`do_now` 顺序如上、`hint` ＝「凭据是通的…」）；`wx.js board` 在 L2 打出「发表这一步不用 API：箱里那篇直接去后台点发表」；`prove_content_workbench` B65–B70 → 104/0；`gate --all` 65/65、`moon test` 460/460、`eval_wechat --all` PASS、`harness_audit` 47/0、`check_harness` 128/0。

## D-062 积压到上限又一篇没发，就停手：不许拿产出冒充进展（2026-12-15，第 87 轮）
症状：第 79 轮把待发推到 1 篇之后，第 80–86 轮每轮都在加「让人愿意点发表」的东西——交接包、首图、门面闸、排序、粘贴页自检、通道口径。七轮下来待发 1 → 8，`published_this_week` 一直是 0。继续产新稿只会把「人要挑的名单」变长，那一下点击反而更远。
决策：① 判据只有两个数——`need_you ≥ 5` 且 `published_this_week === 0` 即冻结建新稿（`hosts/shared/wechat_wip.js`，`WIP_CAP = 5`）；② 数只有一个来源 `gateFromBoard(statusBoard())`，调用方不许自己数（`need_you[0]` 是未排序第一条，板上主推是另一篇，两处各点一次就是两篇稿）；③ 只拦建新稿，改存量（落稿/审稿/design/出包/重推）一律不拦；④ `--force` 强开且返回 `wip_frozen: true` 留痕，本周真发一篇即自动解冻；⑤ 两条建稿入口都过闸：`wx.js new` 与运行时 `wechat.topics.promote`。
边界：冻结不解释成「产品做完了」，它是产能转向存量；不做「自动降低阈值」这类自适应（阈值被人为调低就不再是闸）。GUI 条子不显示冻结行（用户对侧栏行数敏感）。
验收：真跑 `wx.js new` → `code=wip_frozen` + `do_now` 点到主推那篇 + 退出码 2；`--force` 放行且留痕；空数据根不冻结；`wx.js board` 尾多一行冻结；`prove_content_workbench` B71–B75b → 111/0；`prove_wechat_pipeline` 111/2 → 113/0 并补进 `gate --all`（65 → 66）。

## D-063 一个界面里只能有一个「这一篇」（2026-12-15，第 88 轮）
背景：第 88 轮给条子加作品卡（封面 + 标题 + 为什么是这篇），一加就把老毛病照出来了：条子上写《一张图看懂…》（`publishHandoff` 按厚度排第一），`打开成稿 / 复制正文 / 缩略图` 却打向 `need_you[0]` 那篇 182 字六步稿（`pickWorkbenchArticle` 取未排序第一条）。人点下去拿错稿，才发现自己一直在审批 A、动手改 B。与 D-062 同源：两处各挑各的「这一篇」。
决策：① `workbenchStripCopy` 的 `article` 优先取 `felt.handoff_id`（有交接就以交接为准，只有没有交接时才退到 `pickWorkbenchArticle`）；② 标题、缩略图、复制正文、打开成稿四处共用同一个 id，标题直接进条子（`title` / `why` / `primary` 三个字段），不再只活在「复制标题」按钮后面；③ 主键位只有一个，按通道二选一：`mode=box` → 复制标题（去后台搜到它），`mode=local` → 复制正文（粘进编辑器），等回填 → 两颗都不摆；④ 已进草稿箱的稿，`wx.js cover --auto` 只出图、不改本机正文 —— 正文明晚于 `publish.json.at` 就被门面闸判「箱里那版缺件」（真跑：主推篇 8 → 7 篇，主推换成 1507 字那篇）。
边界：不做「自动挑最值得发的那一篇」之外的智能重排（排序权仍在 `wechat_pick`）；不做多稿并排；缩略图只读 `cards/cover-01.png`，不开放任意路径读图；箱内 8 篇的首图与封面要换，得等重推通道（白名单）通了才生效。
验收：真机 1440×851 条子读出 `pieceTitle=一张图看懂我们的 Agent 怎么跑完一件事`、`pieceWhy=1381 字 · 1 张表 · 1 张图 · 人味 92`、`thumb=96x41 / 2400x1022`、`primary=title`、可见键「复制标题 / 打开成稿 / 我已在后台发表」、条高 98px；`prove_content_workbench` B77–B87 → 124/0；`gate --all` 66/66；`wx.js cover --auto` 对已推箱稿输出 `cover_in_body:false` 且 `article.html` mtime 不动。

## D-064 回填那一步的主角是「已发那篇」，不是「下一篇」（2026-12-15，第 89 轮）
背景：人 23:02 点了「我已在后台发表」，环走到 L3「已发出待回填」。真机条子上：封面是《一张图看懂…》（已发那篇），标题与「1507 字 · 1 张表 · 人味 87」却是《我的 Bot 卡在 0 条选题…》（下一篇），`dataset.articleId` 指已发那篇。同一张卡两个对象 —— `D-063` 说一个界面只能有一个「这一篇」，第 88 轮修的是「标题 vs 动作」，这次是「已发 vs 下一篇」。
决策：① `needs_reads` 时新增 `publishedArt`（取 `north.latest_published`）当主角，`article / title / why` 三处同源；② 已发那篇的 `why` 不再是厚度（挑稿口径），而是「已发出 · 阅读数待回填」，界面按 `pieceDone` 给绿字；③ `copyTitle` 给空 —— 这一步没有「复制」可做，别把下一篇的标题挂在嘴上；④ 拿不到 `latest_published` 就退回挑稿口径（宁可显示厚度，也不冒充「已发出」）；⑤ 闭环闭上后 `detail` 用 `noiseNext`（「另有 N 篇已就绪」不带「先别动」），否则与 `you_do`「去发下一篇」并排打架。
边界：不替人填阅读数、也不猜后台数字（未认证号 datacube 恒 48001）；`latest_published` 只有 `id/title`，不给已发篇编厚度；箱里 7 篇仍是 12-13 冻结版，改字要等重推通道。
验收：真机 1440 读 `pieceTitle=一张图看懂我们的 Agent 怎么跑完一件事`、`pieceWhy=已发出 · 阅读数待回填`（computed `rgb(31,122,69)`）、`articleId` 指向已发那篇、`primary none`；临时数据根 `recordMetrics(read:37)` 后翻 `L3 · 价值回填`、卡片换下一篇、`primary title`；`prove_content_workbench` B88/B88b/B89/B90/B91 → 130/0。

## D-065 「粘得过去」是待发的一部分：数能显示的图，不数 img 标签（2026-12-15，第 90 轮）
背景：北极星分子是「人只审批」的闭环篇数，而人审批那一步的动作是「复制正文 → 粘进公众号编辑器」。第 90 轮逐篇数了 14 篇的图：3 篇的 `<img>` 只有 `data-local="/abs/x.png"`、没有 `src` —— 粘进编辑器就是一块空白，编辑器不报错、当场看不见，人第一次照做就会怀疑整条链路。而 `wechat_face.js` 一直用 `/<img\b/` 数标签，有标签就算「有图」；`inlineContentImages` 在干跑/没挂客户端时又原样返回（不换 mmbiz 地址），于是「标签在、图是空」的组合能一路绿灯进「等你发」。这是 D-063 同类的假账，只是记在账本的另一栏。
决策：① `wechat_face.js` 新增 `imgAudit()`（`total/ok/nosrc`，只认有非空 `src` 的），`judgeNewsItem` 用 `img_nosrc` 出问题项「N 张图只有本地路径、没有可直接显示的地址（粘进公众号是空图）」，不再「有标签就算有图」；② 复制这条路线上，剪贴板里必须是「图已经跟着走」的那一版：`bitbot:copy-article-body` 先走 `wechat_handoff.inlineLocalImages()` 把 `data-local` 内联成 data URI 再写剪贴板，并回 `images / images_missing`；③ `inlineLocalImages` 不再静默吞失败的图 —— 读不到或后缀不认识就记进 `missing`，由条子 toast 说出来（「1 张图找不到（cover-01.png）——粘过去这里是空的，粘完手动插一张」），而不是让人到编辑器里发现空白；④ 成功时 toast 也报数（「已复制正文 · 带 1 张图」），让「图跟没跟着走」成为可见事实；⑤ 回执不能压在刚点的东西上：`cmdToast` 在条子可见时按条子上沿抬位置（量到 731–765 正好压住 667–797 的条子），收起时清掉行内 `bottom`。
边界：不假装能把 data URI 提升成 mmbiz 地址（上传要素材库 + 白名单，仍 40164）；微信编辑器是否接受粘贴进来的 base64 图未在本账号验过 —— UI 只承诺「剪贴板里图不是空的」，不承诺「后台一定有图」；箱里 11 篇的 `src` 是推箱时换的 mmbiz，本改动不动它们（重渲会改 mtime 触发 `face_drift`）。
验收：`node -e` 直调 `judgeNewsItem`：data-local → `needs_fix` + 「空图」，mmbiz → `ready`，`imgAudit('<img src><img data-local><img>')` → `{total:3,ok:1,nosrc:2}`；真机 1440（重启 Electron）`window.bitbot.copyArticleBody("20261213-改了-78-轮界面-北极星还是-0")` → `{images:1, images_missing:[], html_chars:872584}`，剪贴板 `«class HTML» 874308` 字节；点「复制正文」toast「已复制正文 · 带 1 张图 · 直接粘进公众号草稿箱」，toast 625–659 与条子 667 起无重叠（overlap 0）；`prove_content_workbench` B93/B94/B95/B96 → 134/0；`gate --all` 66/66、`moon test` 460/460。

## D-066 闭环的最后一步要认「人手里那样东西」，发表要有可查的地址（2026-12-15，第 91 轮）
背景：北极星分子是「人只审批」的闭环篇数，而这一步一直有两个洞。① 回填框是 `<input type="number">` + `/^\d+$/`：人从后台抄来的是「阅读 1.2万 · 在看 23」，`type=number` 会把这类文本直接吞成空值（粘下去看起来什么都没发生），硬填也被「先填一个不小于 0 的整数」打回 —— 闭环唯一的门，认不出人手里的东西就等于焊死。② 「我已在后台发表」记的是人说的话（`attested.by = "human"`），`publish.json` 里没有地址可查；而人发完本来就会「复制链接」。
决策：① 新增 `hosts/shared/wechat_reads.js`：认标签（阅读/在看/评论/关注/点赞）、认单位（万/亿/k/千）、认千分位与全角，`1.2万` 标 `approx`、`1万+` 标 `at_least` —— 约数不冒充精确值；认不出就明说「粘后台那一行就行」，不猜。② 新增 `hosts/shared/wechat_link.js`：从一段分享文案里抠出 `mp.weixin.qq.com/s/…`，打开后比两处 —— 标题（归一化后相等或互相包含）+ 正文中段 24 字样本；**标题都对不上一律不写盘**（粘错一条不许把别人的地址钉进这篇的账本），标题对、样本没命中则只落 url 当证据、仍等人点确认。③ 同一个框两种粘法、两种说法：待发表时叫「发表回执 / 粘链接核实」，已发待回填时叫「阅读数 / 记下」；键名与提示跟着「认成什么」变（认成链接才显示「核实」），先告诉人认成了什么，再等人按。④ 核实走运行时（`wechat.pipeline.link`，写白名单只放这一个），主进程留一份同逻辑兜底；网络不在渲染层。
边界：**阅读数抓不到** —— 本轮实测公开文章页 3–4MB，`og:title`/`msg_title`/`biz/mid/idx` 都在，`read_num` 不在（由 `getappmsgext` 带签名 + cookie 现取）。所以链接只负责「发出去的是哪一篇」，阅读数仍由人给。核实要联网，抓不到就如实说「没验成」，不许在没验成时记成已发。
验收：真链 `https://mp.weixin.qq.com/s/yyCkwH3sO359BZ4K_s5MJg` → `{ok:true,title:…,biz:MzIzNjc1NzUzMw==,sample_found:true,bytes:4227231}`，故意给错样本 → `false`；临时运行时 `wechat.pipeline.link` 端到端 → `attested:true` + `publish.json.url` 落盘；真机粘别人的链接点「核实」→ toast「这条链接是《…》，不是这篇 —— 没记」且 `publish.json` 未变；`prove_content_workbench` B97–B101 → 139/0；`gate --all` 66/66、`moon test` 460/460。

## D-067 「48 小时」是这个系统的时钟：没填不是 0，太早不是没达标（2026-12-15，第 92 轮）
背景：北极星分子是「人只审批」的闭环篇数，判断这一篇好不好，靠的是 `metrics.json` 那几条样本。而这条链上有两个假事实。① 人只填了「阅读 1」，运行时把没填的分享/留言/关注一律补 0 —— 于是周复盘写出「留言全为 0：每篇文末必须留 A/B 选择题」，拿一片空白去管下一批稿。② 唯一一次真实回填发生在发出 7 小时后，`evaluate` 立刻拿这 1 次阅读去对 48 小时的 300 阅读目标，0/4「全不达标」。补出来的 0 和太早的读数，都是账本里没人观察过的事实。
决策：① 记数只记人真给的：`recordMetrics` 把 `fields`（哪几项真给了）写进样本，缺的项不写键；运行时 / 主进程 / FFI / CLI 四条入口都不再补 0。② 判据分三态：`evaluate` 每项标 `known|unknown`，`unknown[]` 单列，`passed` 只数真达标的；旧样本（没有 `fields`）里 `share/comment/new_followers` 的 0 一律不算观测（那时缺项会被补 0），非 0 仍算。③ 时间口径统一在 `dataWindow(id)` 一处：`live_at` → `attested.at` → 推箱 `at`，48 小时内 `waiting`、到点 `due`；`evaluate.pending = waiting`，调用方先看它再说话。④ 周复盘只写观测得到的约束（「留言全为 0」要求每篇都观测到 0），并把 `unfilled` / `pending` 与 markdown 里的「未填」写明。⑤ 条子上靠右一颗真文本胶囊：`数据窗口 47h` / `该回填了`（到点才换 warn 色），回填栏空着且窗口未到时提示「现在填也行；满 48 小时后填的才算成绩」，清空输入后回到这句话。⑥ `feltLoopView` 的 `north` 与 `board.north` 合并而不是二选一：`north_star.js` 只喂两个数，旧写法让 CLI 这条路永远说不出「阅读 1」，一个账本两个读数。
边界：不改写历史样本（那条 `{read:1,share:0,comment:0,new_followers:0}` 原样留着，只按「旧样本的 0 不算观测」读）；窗口到期不自动回填（公开页抓不到 `read_num`，91 轮已实测）；`48` 是产品判断，要改只改 `DATA_WINDOW_H`；北极星分子仍按「发出」计，窗口只影响判断、不影响历史计数。
验收：`prove_content_workbench` B102–B107 → 145/0；`prove_runtime_server` 295/0（新增「只给阅读数 → 账本不多长在看/留言」）；`gate --all` 66/66、`moon test` 460/460；真实数据根 `evaluate` → `{pending:true, unknown:[share_rate,new_followers,comments], remain_h:47}`，`weeklyReport` 的约束从「留言全为 0」变成空 + `unfilled` 三项；真机条子「数据窗口 47h」（虚线灰）→ 夹具到期后「该回填了」（`rgb(160,106,0)` 实线）。

## D-068 审批要的是一句话，不是体检报告（2026-12-16，第 93 轮）
背景：北极星分子是「人只审批」的闭环篇数，人这一步的动作是「看一篇，决定发不发」。条子上的作品卡给了封面、标题、`1507 字 · 1 张表 · 1 张图 · 人味 87` —— 全是**关于稿子的元数据**，没有一句「这篇讲什么」。7 篇待发并排摆在一个不会打开全文的人面前，等于让他凭字数投票。而摘要一直都在盘上（`meta.json.digest`，就是公众号小卡片那一句）：14/14 篇都有，22–46 字，5 秒读完。它从没被搬上过任何界面。
决策：① 「一句话」是一个独立字段，不是界面自己截标题：`describeArticle` 带出 `brief / brief_src`，取自 `meta.digest`；没填摘要时退回正文第一句并标 `src="draft"`，标签写「一句话（正文首句）」，**不冒充摘要**；都没有就留空，不编。② 这一格只在「待审批」这一步出现：回填阅读数时卡片的主角是成绩（`pieceDone`），摘要会被 CSS 与 JS 两道藏掉。③ 条子布局：标题 → `一句话 · 引用行`（左侧 2px 竖线、12px、最多两行、全文进 `title`）→ 厚度行；标签不带框（右上已有「数据窗口」胶囊，再加一颗会让人以为都能点）。④ CLI 板同印一行「一句话：…」，终端也要能回答「这篇讲什么」。⑤ 三个字一句话也能否掉一篇：这一格的作用是让「不发」有依据，不是让人读完全文。
边界：`digest` 是发表时的小卡片摘要，与标题、首图同属门面 —— 它不能替代正文质量判断（人真要否决内容还得打开成稿）；不自动生成摘要（生成本身就是写稿的活，且会让「摘要」和「正文」脱钩）。
坑：`refreshWorkbenchStrip` 里 `const T = (k, d) => …` 声明在函数中段，在它之前调 `T()` 会撞 TDZ、整条 refresh 抛 `ReferenceError` 而条子停在上一次的样子 —— B92 的语法检查照样绿（语法没错，错在暂时性死区）。新加这一格时踩到了，已改成 `wavegT()` 兜底，并由 B111 按函数体顺序锁住。
验收：`prove_content_workbench` B108–B111 → 149/0；`gate --all` 66/66、`moon test` 460/460；真机 1440×851 条子读数：`一句话 · 卡住我的不是模型能力，是选题这一步没有证据。`（`brief_src=digest`，行 `[544,707,477,17]`），`wb-piece-done` 切换时 `display` flex → none → flex。

## D-069 对话面只有一条中轴：卡、消息、输入卡、通知都在 525（2026-12-16，第 94 轮）
背景：用户贴 1440×837 整屏说「布局乱」。CDP 实测不是观感：同一个对话四种左边（需求卡 334 / 消息列 522 / 输入卡 525 / 未配 key 通知 605），一条 `#banner.err.collapsed` 透明却占 44px，需求卡把「已关」说两遍（脚 `#56 · 已关` + 详情 `状态：已关`）、「在 GitHub 打开」被 flex 列拉成 674px 通栏居中，条子主键 24.5px 比次键 26.5px 矮。
决策：① 对话面只有一条中轴：`--content-max`（44rem=704）居中，卡 `width:100%;margin:10px auto`；`#log` `scrollbar-gutter:stable both-edges` 抹掉 6px 滚动条带来的 3px 偏；`#cfg-strip` 与列同宽同轴；`#banner.collapsed{display:none}` —— 收起就是真的不占位。② 需求卡状态只写一处：头里一颗 `.bic-chip`（`data-st` 只管颜色），`renderDetail()` 跳过 `状态：` 行，挂单后草稿那一脚（建单/忽略）收起；链接与出处行先说话，按钮按字宽靠左。③ 同组按钮等高（26px）；文案/信息量不动（93 轮的「一句话」保留）。
边界：不重排条子与卡的信息量；不碰需求台视图内部（本来就与列同轴）；需求卡 reload 后从消息历史重建属数据层（记 backlog）；`scripts/north_star.js` 等别的会话在改的文件一字未动。
验收：真机 1440×853 四块同落 525/704、`#banner` 0×0、chip `已关`、链接 `[540,226.8,82.3,16.5]`、条子按钮 26/26/26；`prove_m42_stream` 12/0（+4）、`prove_issue_desk` 105/0（+5，含 D45b 负向对照）、`gate --all` 66/66、`moon test` 460/460。

## D-070 已关单以 state=CLOSED 为准：标签残留只作参考（2026-12-16，第 95 轮）
背景：运行时 `issue.get` 里 #45/#52/#51 都是 CLOSED，但 labels 还留 bot:building / bot:queued。对话卡 `tick()` 原来只认 labels，已关单被标「开发中/待接」还留着开工/关单按钮；需求台列表三处早已认 state 兜底，对话卡与共享摘要漏了。
决策：① 共享 `stateOf` 兼容 labels 数组与 issue 对象，`state==="CLOSED"` 优先回 done/已关，残留 bot 标签不再说话；老数组入参路径不变。② 挂上单后草稿表单（标题/正文输入框与标签）无条件藏起，已挂卡再次点开保持折叠，不露出空表单。
边界：服务端关单时清理残留 bot 标签是后端收口（另记 backlog P2）；UI 侧按 state 兜底，不拦历史数据；不改需求台既有口径与卡片信息量。
验收：真机 #45/#52 芯片 `已关`/done、动作区 hidden、二次 focus 不展开；`prove_issue_desk` D46–D46f（111/0）、`gate --all` 66/66、`moon test` 460/460。

## D-071 已关单不出 queued 待办行：详情口径跟状态走，不跟残留标签（2026-12-16，第 96 轮）
背景：#52/#51 是 CLOSED、标签残留 `bot:queued`、从未落施工单。`summary()` 缺省施工单那行只看残留标签，已关卡上仍写「施工单：还没出（巡检扫到才会落）」——一句 queued 时代的待办承诺；95 轮只修了芯片口径，详情这行漏了同一处判定。
决策：`summary()` 先取 `stateOf(it)`；已关（`st.key==='done'`）不再出「还没出」行；有 workorder 仍出「已有」；在办 queued 无施工单的老路径不变。
边界：服务端历史残留标签不在本轮回写（写 GitHub 需人拍板，记 P2）；不改卡片信息量；不把「从流中收起已关卡」并入本轮（口径另记 P1）。
验收：真机 #52 详情只剩分工 + 链接、#45 仍出「已有」；`prove_issue_desk` D47–D47c（114/0）、`gate --all` 66/66、`moon test` 460/460。

## D-072 看板四态归类口径：待接 / 施工中 / 等你补 / 已关（对标 todos.dev，2026-12-16，第 97 轮）
背景：需求台原来只有「在办 / 已关」两态，开放单内部 queued/planned/building/needs-info 不再分组，人一眼看不出单子卡在哪一关。对标 todos.dev 四态看板（待开始 / 执行中 / 待确认 / 已完成）。
决策：共享 `groupsOf(issues)` 按 `stateOf` 同源归类——CLOSED 优先 done；planned/building → 施工中；needs-info → 等你补；queued/未知开放态 → 待接；四桶保序、不写盘。界面分组排版是下一轮的事：本轮只落纯口径与门禁，不动 `renderMain` 两态结构。
边界：不引入外部 Coding Agent CLI 编排层；不做 SaaS 账号 / 云沙箱；角色名单仍不塞回窄栏（76 轮）；0 计数组省略不重复挂胶囊（守 78 轮 D24）。
验收：`prove_issue_desk` D48–D48c（117/0）、`gate --all` 66/66、`moon test` 460/460；界面验收待运行时恢复后补。

## D-073 需求台按四态分组渲染；读不到列表是「错」不是「空」（2026-12-16，第 98 轮）
背景：97 轮只落了 `groupsOf` 纯口径，需求台主区仍把开放单平铺；另外运行时掉线时侧栏说「读不到需求列表」、主区却回落成「还没有在办的需求 + 上手说明」，把读失败说成空的（97 轮真机截图即此）。
决策：① `renderMain` 开放单走 `groupsOf`，按 待接 / 施工中 / 等你补 三组渲染，组头写「组名 + 条数」，0 条的组不渲染；未落进前三桶的开放单兜底直画，不吞单；已关仍走现有折叠；在办计数口径不变（仍是 `openList.length`）。② 新增 `#im-err`：load 失败（no_runtime / 非 ok / catch）走 `setLoadErr`，主区说「读不到需求列表」+ 下一步动作，且压掉空态；读到一次就清掉错误态。
边界：不改已关折叠与详情形态；不加新数据请求；不改服务端；别的会话文件不动。
验收：fixture 渲染（隔离 Chrome + `window.bitbot` stub）三组头 待接 1 / 施工中 2 / 等你补 1、已关折 1 条；错误态 `#im-err` 显示且空态隐藏；真空列表仍显示空态；真机（运行时已恢复）在办 0 显示「最近关掉的 5 条」。`prove_issue_desk` 117→121/0（D49–D49d）、`gate --all` 66/66、`moon test` 460/460。
\n\n## D-074 已关需求卡「从对话里收起」≠ 关单；卡片详情直达需求台那张单（2026-12-16，第 99 轮）
背景：已挂单的卡在对话流里 × 只切折叠，已关的卡永远留在流里（与草稿的「忽略」不是一回事）；卡上只有「在 GitHub 打开」，没有回产品内的路。
决策：① 卡片记住当前态 `curSt`（`showState` 写入）；已关（`done`）时 × 走 `dismissCard()`——只 `stop()` 轮询 + `wrap.remove()` 摘 DOM，不调 runtime、不写盘、不改 GitHub，单仍在需求台「已关」里；在办/草稿行为不变（草稿 × / 忽略仍是丢草稿）。② × 的 title 跟着状态说人话：已关 =「从对话里收起（单还在需求台）」。③ 卡片详情加「在需求台查看」→ `window.__bitbotIssueDeskUi.detail(n)`（`setView("issues")` + `openIssueDetail(n)`）。
边界：不做离线/持久化的「已收起」标记（reload 后卡本来就不重建，等 reload 重建那轮再一起定口径）；不收需求台里的单；不加二次确认（单在需求台可找回）。
验收：真机 #56 挂卡 → chip 已关 / × title 收起 → 点 × 后 `.bb-icard` 0 张、需求台「最近关掉的 5 条」仍有 #56；点「在需求台查看」→ view=issues、`#im-detail` 显示 #56 详情；`prove_issue_desk` D50–D50e（121→126/0）、`gate --all` 66/66、`moon test` 460/460。

\n

## D-075 对话卡只给「最近一条进展」一行，完整历程留在需求台（2026-12-16，第 100 轮）
背景：issue.get 的 `timeline` 一直有（接单/认领/关单 + 时间 + commit），但只有需求台详情在读；对话里的卡只说状态/分工，说不出「最近动了什么、什么时候」。对标 todos.dev B2（进展带时间戳+耗时+状态图标）。
决策：① 卡片详情取 `timeline` 按 `at` 排序的最后一条，渲染一行 `.bic-last`：色点（`data-k` = planned `#95a3cc` / claimed `#d9a441` / closed `#3f7a52`，与需求台 `.im-tl-i` 同一套）+「最近进展 · head · commit 8 位」+「MM-DD HH:mm」；`created_at` 与 `closed_at` 都有时再拼「全程 X」。② 时间/耗时函数 `bicFmt` / `bicSpent` 与需求台 `imFmt` / `imSpent` 同口径（本机时区、分钟/小时）。③ `full` 只进 `row.title`，正文不放原文；`timeline` 为空时不出行（不编「暂无进展」）。
边界：不把整条历程搬进对话流（卡片只多 1 行）；不改需求台详情时间轴；不动 `issue_loop`/服务端；「相对时间」不做（绝对时间与需求台一致）。
验收：真机 #56 → `最近进展 · 证据过关，关单 57b882c4` / `12-14 01:12 · 全程 2 分钟` / dot `closed`；fixture 在办单 #63 → `第 100 轮认领` / 无「全程」/ dot `claimed`；无 timeline 不出行；`prove_issue_desk` D51–D51d（126→130/0）、`gate --all` 66/66、`moon test` 460/460。


## D-076 需求卡按对话记在本地、渲染完就挂回来；收起 = 从记录里删掉（2026-12-16，第 101 轮）
背景：挂过的需求卡是 DOM 临时件，reload 即散（94 轮实测 reload 后 0 张）。卡挂在 #log 上，而 #log 随群/私聊切换整块重绘 ⇒ 记录必须带「哪个对话」。
决策：① 对话标识 `window.__bitbotChatKey()` = 群 `room:<composerRoom.id>` / 私聊 `s:<activeSessionId>`，与这两个变量同作用域定义；② 本地库 `bitbot.issueCards.v1` 按对话键存 `[{num, at}]`（只存单号与时间，不存标题正文；同号去重、cap 30、localStorage 读写包 try/catch）；③ 记的时机：`__attach`（focus / `#N`）与建单成功；删的时机：`dismissCard()` 先 `forgetCard(num)` 再摘 DOM（收起过的不再回来）；④ 恢复时机三处：`openRoomChat` 转录渲染后、`loadActiveSessionTranscript` 末尾、其空会话早退分支 —— 都走 `restoreIssueCards()` → `__bitbotIssueCardUi.restore()`；⑤ `restore()` 只 `appendCard` + `__attach`（不调 runtime、不写盘，状态/进展由 tick 现读），已有同号卡跳过。
边界：不解析消息文本判卡（不把普通聊天当卡）；不跨对话恢复；不动 `renderRoomTranscript`（它只清 `.room-thread`，卡是 #log 的兄弟节点，重绘不冲掉）。
验收：真机群 `room-mxlasw6h-g4z4f`：focus(56) → 记录 `{room:…:[{num:56,at}]}` → reload 自动回 #56（chip 已关、最近进展在）→ 点 × 记录 `{}` → reload 0 张；假记录 `s:other-session`/`room:other-room` 不串对话、`restore()` 重复调不堆卡；`prove_issue_desk` D52–D52e（130→135/0）、`gate --all` 66/66、`moon test` 460/460。

## D-077 侧栏 Bot 行第二行去重去噪：不重复名字、不露探活/定时任务回执（2026-12-16，第 102 轮）
背景：94 轮投诉的「布局乱」在侧栏还有三处残留（真机 DOM 实测）：① 5 个内容团队成员的 job 被填成名字（`情报侦察员.job==="情报侦察员"`），`botRoleLine` 照抄 ⇒ 行里「名字 / 名字」叠两行；② 公号主理人 DM 里全是探活回合，`botLastTextFromMessages` 把 `ListMachines: 3 registered…` 当最近摘要 ⇒ 行里一串宿主回执；③ Bit Bot 行把 `［定时任务 …］这一轮到点没跑完：routine_bot_dispatch_failed…` 当摘要。
决策：① `botRoleLineText(b,isHidden)`（纯函数，`hosts/shared/sidebar_summary.js`；index.html `botRoleLine` 同口径）：job 去空白后等于名字（剥 ★）或为空 ⇒ 退回 description 首分句（剥「你是/你负责」、按标点断），都没有才 `bot`，标签/` · hidden` 照旧；② `isProbeText(t)` = `/^ListMachines(\s*:|\s*$)/`，`botLastTextFromMessages` 跳过（探活问句与回执都跳过）；③ `isHostNotice` 加 `^[［\[]定时任务`（系统回执，原文仍在私聊流水里可查）。
边界：不改 DM 正文渲染（探活整串跳过是第 69 轮既有行为）；不清 `sessions.json` 脏行（另一条 backlog）；不把 routine 失败隐藏到丢信息——只不让它当侧栏身份行。
验收：真机群聊视图 reload：Bit Bot→`接着改已有稿子，不要新…`、公号主理人→`公众号运营`、5 成员各出 description 首句；`prove_sidebar_summary` 39→47/0（U7–U11、S3–S5）；`gate --all` 66/66；`moon test` 460/460。
