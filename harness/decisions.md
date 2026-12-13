# 决策记录（本文件：D-031 ~ D-038；更早的 D-001 ~ D-030 见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档（归档只留痕，不改结论）。
> 代码注释里提到 D-011 ~ D-015 的地方，去归档里查——编号不变。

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
