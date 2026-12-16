# 决策记录（本文件：D-065 ~ D-076；更早的 D-001 ~ D-064 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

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

## D-074 已关需求卡「从对话里收起」≠ 关单；卡片详情直达需求台那张单（2026-12-16，第 99 轮）
背景：已挂单的卡在对话流里 × 只切折叠，已关的卡永远留在流里（与草稿的「忽略」不是一回事）；卡上只有「在 GitHub 打开」，没有回产品内的路。
决策：① 卡片记住当前态 `curSt`（`showState` 写入）；已关（`done`）时 × 走 `dismissCard()`——只 `stop()` 轮询 + `wrap.remove()` 摘 DOM，不调 runtime、不写盘、不改 GitHub，单仍在需求台「已关」里；在办/草稿行为不变（草稿 × / 忽略仍是丢草稿）。② × 的 title 跟着状态说人话：已关 =「从对话里收起（单还在需求台）」。③ 卡片详情加「在需求台查看」→ `window.__bitbotIssueDeskUi.detail(n)`（`setView("issues")` + `openIssueDetail(n)`）。
边界：不做离线/持久化的「已收起」标记（reload 后卡本来就不重建，等 reload 重建那轮再一起定口径）；不收需求台里的单；不加二次确认（单在需求台可找回）。
验收：真机 #56 挂卡 → chip 已关 / × title 收起 → 点 × 后 `.bb-icard` 0 张、需求台「最近关掉的 5 条」仍有 #56；点「在需求台查看」→ view=issues、`#im-detail` 显示 #56 详情；`prove_issue_desk` D50–D50e（121→126/0）、`gate --all` 66/66、`moon test` 460/460。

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
