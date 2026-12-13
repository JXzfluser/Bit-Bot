# 决策记录（最近 7 条：D-025 ~ D-031；更早的 D-001 ~ D-020 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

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

