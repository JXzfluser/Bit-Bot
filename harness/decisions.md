# 决策记录（本文件：D-051 ~ D-062；更早的 D-001 ~ D-050 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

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
