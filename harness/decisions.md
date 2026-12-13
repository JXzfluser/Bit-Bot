# 决策记录（本文件：D-034 ~ D-042；更早的 D-001 ~ D-033 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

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
