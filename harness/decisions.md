# 决策记录（本文件：D-056 ~ D-067；更早的 D-001 ~ D-055 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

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
