# 已核实的事实 · 每条带日期与来源，没有来源的不要写进来。
## 项目
- 2026-12-09：运行时 HTTP 面 124 个方法；`goal` 工具已在真实回合中被 Bot 调用，
  能 `list`、`block` 并写 evidence。来源：`docs/goal-loop.md`、`data/goals/goals.json`。
- 2026-12-09：代码门禁 `moon test` 460/460、runtime prove 293/0、pipeline 83/0、
  `gate --all` 33/33。来源：本机执行记录。
- 2026-12-04：两篇真实文章已跑过流水线；其中《Agent 接手周报后，我每周省下 90 分钟》
  正文 653 字、人味分 84、审稿无 blocker。来源：`data/wechat-mp/articles/`。
- 2026-12-10：H2 3 条 brief × 3 次，基线 8/9 过审、降级候选 1/6，正式 Skill 未变。来源：`harness/reports/2026-12-10-h2.md`。
- 2026-12-11：H3.3 v2 合并候选/基线证据后 20×3 候选 1.0/3727.68、60/60、0 下降、0 漂移，总分 +8.92% 未到 +10%（差 36.91），`keep=false`；门禁可达性显示无失败 run，需均分 188.23。H3.4 加“标题闸（≤22 字、阿拉伯数字/结果词）+人味闸（短句 30%、引语、口语、问句、时间）+固定改写”，v2 候选两次 robust 通过（基线 0.8333→候选 0.9667、总分 3340.99→3765；确认 0.8→0.9333、3252.66→3678.35，均 1 个下降），release 变体第三次 0.9167 被拒；正式 Skill 从 `83095d5c...` 写回 `4d966ac0...`。第 17 轮新增 `eval_generate --confirm`：同一候选连跑两轮 20×3，两次都 keep 才允许 `--apply`；`check_harness` 119/0，未跑真实 120 次双跑。来源：`...-v2-result.md`、`...-h3.4-human-detail-v2.md`、`...-v2-confirm.md`、`...-h3.4-release.md`、`2026-12-11-h3-confirm-tool.md`。
- 2026-12-11：`scripts/approval_pack.js` 只读生成三项审批包；真实稿/CTA/选题均为 `ready_to_apply`，真实 data、产品代码、正式 Skill 未写。来源：`harness/reports/2026-12-11-approval-pack.md`。第 18 轮新增 `scripts/approval_rehearse.js`：真实稿/选题只在临时 dataRoot 执行，article `rehearsed_pass`（review current、design、draft sha1 `8e7986...`）、topics 3/3、文章数 2→2；CTA `evidence_checked` 9/9、8/8、仅改一行；真实 `data/wechat-mp` 树 hash 和产品 sha1 前后一致；`check_harness` 128/0。来源：`harness/reports/2026-12-11-approval-rehearse-round.md`。
- 2026-12-10：H2.1 生成评测 20 条 brief × 3 次（60 次）；基线门禁通过 35/60
  （0.5833），总分 2496.34，人味均分 76.78；数字漂移 blocker 0/60 触发，
  单测用「facts 只允许 124、正文写 117」验证会拦；A/B 放宽后 0/60 次仍被
  `no_ab_cta` 拦。来源：`harness/reports/2026-12-10-h2.1.md`。
- 2026-12-10：`eval_generate.js` 支持 `--tolerance strict|robust|loose`，默认
  strict；`check_harness` 34/0、`gate --all` 33/33、`moon test` 460/460。
  用 `/tmp/h3-last-run.json` 回放，strict 拒绝候选，robust/loose 保留候选；
  当时正式 `wechat-writer/SKILL.md` 未改，后续 H3 拍板后才写回。来源：`harness/reports/auto-iterate-log.md`。
- 2026-12-10：H3 容差拍板为 A/robust。正式跑 20 条 brief × 3 次：基线
  门禁 0.6、总分 2532.68、人味 76.73；候选门禁 0.8167、总分 3294.66、
  人味 88.52；候选 0 次生成失败、0 次数字漂移、0 次 A/B 误拦。唯一
  下降是 `g06-thin-shell` 33.3% → 0%，正好等于 robust 上限。来源：
  `harness/reports/2026-12-10-h3.md`。
- 2026-12-10：H3 候选已写回正式 `harness/skills/wechat-writer/SKILL.md`，
  sha1 `1bc21155d395a6cae4e19103aeb782ac1cacd264` →
  `83095d5cc1910dcdb4bb12dfcfe45cd1ac230c42`。写回后复验：公开 20/20、
  封存 5/5、audit 47/0、check 34/0、moon 460/460、gate 33/33。来源：
  `harness/reports/2026-12-10-h3.md`、本机验证日志。
- 2026-12-10：固定封存题 5 条 `eval_wechat --heldback` 通过 5/5，但它验证的是
  审稿器回归，不是候选生成质量；封存题没有可生成 brief，不能把 5/5 当成
  候选在封存题上重新生成的证据。来源：`harness/evals/wechat/heldback.jsonl`。
- 2026-12-10：H3.1 两版均被 robust 回滚：v1 基线 0.85 / 3349.33、候选
  0.9333 / 3565.99，G06 0→100% 但 G12 66.7→0%；v2 基线 0.8833 / 3430.66、
  候选 0.95 / 3592，G06/G12 到 100%，G07/G14/G20 掉到 66.7%，并有 1 次数字
  漂移（G07 的 34）。正式 Skill 未改。来源：
  `harness/reports/2026-12-10-h3.1-v1-rejected.md`、`...-v2-rejected.md`。
- 2026-12-10：H3.1 暴露 robust 的统计边界：基线 0.8833 时，候选 0.95 只涨
  6.7 个百分点，达不到 +10 个百分点门槛；同时 20×3 下单个 brief 的
  100% → 66.7% 很容易出现，`maxDrops=1` 会放大噪声。没有擅自改规则。
  来源：`harness/reports/2026-12-10-h3.1-diagnostics.json`。
## 公众号

- 连接 appid 末四位 `7cd1`，当前 `dry_run=false`，群发确认开启。来源：本机连接配置。
- 真实文章目录：`data/wechat-mp/articles/`；草稿为 `draft.md`，状态为 `state.json`。

## 未核实 / 待补

- 阅读数据、涨粉、留言、分享的真实回填值。
- 云服务器部署成本与域名备案路径。
- 手机端在真实机型上的表现。

## 2026-12-10 北极星与内容链路

- 2026-12-10：北极星周账本 `scripts/north_star.js` 只读 data；待发只算
  `design/publish` 且当前 `review.ok`、`draft_sha1` 匹配 draft、`article.html` 存在。
  当前窗口 `2026-12-07 ~ 2026-12-13`：本周待发 `0`、已发 `0`、新建 `0`；
  存量 `2` 篇（`design` 1 篇缺当前 review 不计待发、`track` 1 篇），选题池 `0`、阅读 `0`。
- 2026-12-10：当前 1 条未完成目标「本周交付 1 篇能发的稿」状态 `blocked`，
  预算 `1/12` 轮；卡点是选题池为空、公众号仍是 `dry_run=true`。
  来源：`data/goals/goals.json`。
- 2026-12-10：H3.2 v3 20×3 robust 被拒：基线 0.85 / 3373.35、候选 0.9167 / 3553；
  G01 字数、G13 标题、G14「唯一结论」、G15「万能挡箭牌」失败；正式 Skill 未改。
- 2026-12-10：3 条选题候选在 `harness/reports/2026-12-10-topic-candidates.md`；没写 `topics.json`，入池需要用户授权。
- 2026-12-10：内容沙盒候选 1 在临时 dataRoot 里 harness `3/3`、产品 `0/3`（全因 `no_ab_cta`），正式 data 未动。来源：`harness/reports/2026-12-10-content-sandbox.md`。
- 2026-12-10：3 条选题各 3 次沙盒：原始 brief `6/9`（3 次「唯一」`absolute_claim`），规范 facts/avoid 后 `9/9`，产品仍 `0/9` 且只 `no_ab_cta`。来源：`harness/reports/2026-12-10-sandbox-coverage.md`。
- 2026-12-10：CTA 补丁预演 `scripts/cta_patch_probe.js`：9 份沙盒草稿补丁后产品 `9/9`，8 条合成正负例 `8/8`；提案未应用，产品代码未改。来源：`harness/reports/2026-12-10-cta-probe.md`。
- 2026-12-10：`scripts/review_preview.js` 只读预演：唯一 `design` 稿正文 653 字、人味 84、
  blocker 0、当前 review `missing`，下一步 `review_then_design`；不写 review。来源：`.../2026-12-10-review-preview.md`。
- 2026-12-10：临时 `dataRoot` 跑 `review → design` 后预演 `ready_now:true`、北极星 `ready_now:1`、`ready_this_week:1`；真实 data 未写。
## 2026-12-11 对话上下文连续性

- 2026-12-11：上下文断链根因是回合入口把 UI `activeBotId` 当权威，同一 session 换 Bot 后槽位换文件；修复为 DM 标题解析 + Host 再算。`prove_session_identity` 17/0、`prove_session_context_continuity` 5/0（错 Bot 答 FORGOT、纠回答 REMEMBERED）、`gate --all` 34/34。来源：`harness/reports/2026-12-11-session-context-identity.md`。
- 2026-12-11：公众号 IP 白名单已加 `113.80.15.229`（沿途 `103.121.208.98`），入口是微信开发者平台→我的业务→公众号→基础信息→开发密钥，需管理员扫码。两篇稿均已进草稿箱：第一篇 `media_id=q2WemHPXgiZ-XthM2xoHSDDLWpL9BOGfMye_315veedJapsYlkHpSugtZUoex2u1`，第二篇 `media_id=q2WemHPXgiZ-XthM2xoHSPJAfK-3v9BQuNcwD1oGwGrE3eFNfk6PjxFBjpK879rv`；后台草稿箱 2 篇可见，目标 `g-mxg8khlk-68m9` done，`ready_now=2`、`published_this_week=0`。`wx.js doctor` 已改为识别连接表凭证。来源：`harness/reports/2026-12-11-drafts-published.md`。

- 2026-12-13：需求走 issue：`scripts/issue_loop.js`（open/tick/claim/close/status/watch），状态全 label；关单只认证据四件（门禁 `fail=0 且 pass>0`、`git cat-file -e` 认 commit、改动全在 `harness/ docs/ scripts/`、三项必查键齐），缺一 `rc=2` 不关；`prove_issue_loop` 40/0、`gate --all` 63/63。来源：`harness/reports/2026-12-13-issue-loop.md`、`D-029`。
- 2026-12-13：第一单 #37 是真需求，走完 open→tick（4 角色计划）→claim→close；建单前仓库 0 个 open issue、编号从 37 起（与 PR 共用），`gh` 已登录 `JXzfluser`。`tick` 幂等，常驻监听由每轮开头 `tick --apply` 承担。第 53 轮加需求台：`scripts/issue_desk.js` 服务 `hosts/web/issue.html`（只绑 127.0.0.1:7788），页面真读 `gh issue list` 的 label、动作 spawn `issue_loop`、改 HTML 靠 `/api/version` 的 hash 自动 reload；`prove_issue_desk` 22/0、`gate --all` 64/64；证据允许目录加 `hosts/web/`。来源：`docs/issue-desk.md`、`D-030`。第 54 轮把它挂进产品 origin：`/issue-desk/` 由 `runtime_server` 直接服务（`makeDeskHandler({mount})`），只对本机或管理员开、否则 403；真起运行时验证 302 → 200 → `api/issues` 真数据；`prove_issue_desk` 30/0。来源：`gh issue list`。第 52 轮起真的推了远端：`feat/b8-duty-review` tip `30d88667`（github.com:443 直连不通、api.github.com 通，只能走 `scripts/push_via_api.js`），PR #38 已开；拉取同样不通，`origin/feat/b8-duty-review` 要 `git update-ref` 手动跟。；第 55 轮补上「谁去接」：`issue_loop drain`（扫 `bot:queued` → 出计划 → 认领 → 落 `harness/reports/issue-queue/<n>.md` 施工单），需求台每 180s 自动扫一次（`/api/patrol`，运行时挂载即启动），**自动线只到接单不关单**；`prove_issue_loop` 53/0、`prove_issue_desk` 38/0。来源：`harness/reports/2026-12-13-issue-patrol.md`、`D-032`。；第 56 轮把施工单与证据摆进页面（`GET /api/pack?n=`，只读文件与评论，`?n=` 深链），并修掉 `guessType` 把正文「不报错」当 bug 信号的误判（先看标题、否定表达先摘）：`prove_issue_desk` 48/0、`prove_issue_loop` 56/0。来源：`harness/reports/2026-12-13-issue-pack-and-type.md`、`D-033`。；第 57 轮把闭环装进桌面 App：左轨「需求台」+ 输入框「提需求」（草稿 postMessage 进同一页），地址只从 `bitbot.runtime.info()` 拿；`hosts/desktop/` 纳入关单边界；真起 App 用 CDP 验证并截图。来源：`harness/reports/2026-12-13-desktop-issue-desk.md`、`D-034`。；第 58 轮改成对话内需求卡（原生 `.bb-icard`，非 iframe）：发送时按词表规则识别不拦发送 + 工具条「提需求」出卡，建单走内核 `issue.open`（spawn `issue_loop.js`），状态轮询 `issue.get`；口径在 `hosts/shared/issue_card.js`；`prove_issue_desk` 72/0、`prove_issue_loop` 61/0。来源：`harness/reports/2026-12-13-chat-issue-card.md`、`D-035`。；第 59 轮 `issue_loop close --auto-evidence` 现跑门禁与三项必查、数字从输出解析（`FAIL 60/64`→4 红）、`changed` 从 commit 读，手填 `--evidence` 只作兜底；施工单模板同步；`prove_issue_loop` 71/0。来源：`harness/reports/2026-12-13-auto-evidence.md`、`D-036`。；第 60 轮闭环终于落进界面：卡片上「开工（认领 + 施工单）」「关单（现跑门禁取证）」两键走 `issue.claim/issue.close`，对话里输 `#48` 即挂卡跟进。真机踩出三处「看着能用其实是死的」：卡内 `t` 被输入框遮蔽（`Uncaught TypeError`，点了毫无反应）、runtime/gate 的 spawn 子进程继承 `BITBOT_RUNTIME_PORT/DATA_ROOT` 致自起 runtime 的门禁撞端口（界面 61/64、shell 64/64）、关单失败原因被每 5s 的 `tick` 重建 detail 冲掉。三处都修并留回归（D39/D39b、W-ENV、D40/D40b）；`prove_issue_desk` 85/0、`prove_runtime_server` 294/0；#50 在界面里点完 建单→开工→关单。来源：`harness/reports/2026-12-13-ui-loop-in-app.md`、`D-037`。；第 62 轮把需求台从「弹层」改成侧栏第二视图（`#issue-desk-layer`/`idk-*`/iframe 全删，`#agents` 内常驻 `#sb-issues`，左轨在「需求↔会话」切，列表只读 `issue.list`、点行回对话挂卡）：**这类页面里临时藏块只能写内联 `display:none!important`** —— `body.grok-ui.ref-surface:not(...) #agents .v16-grouped-lists` 带 `!important` 且特异性更高，自家 CSS 压不住；已关单按 GitHub `state=CLOSED` 显示（`#45` not planned 关、label 停在 `bot:building`）；`prove_issue_desk` 91/0（D41b2 钉内联 important）、`prove_copy_contract` 15/0。来源：`harness/reports/2026-12-13-sidebar-issues-view.md`。；第 63 轮把这一栏按「还要干什么」排版：在办的单（`state != CLOSED`）占版面、已关折成 `已关 N 条`（默认收起、`aria-expanded` 同步），状态靠左侧 3px 色条（`[data-st]`）扫而不是彩色字；活单右侧带 `rosterOf` 角色；空活单说人话、首次「读取中…」；折叠箭头用 CSS 三角（`▾` 在部分字体会缩成一点）；`prove_issue_desk` 96/0（D42–D42e）。活单视觉是页面内临时 DOM 验的（库里 0 条未关），没为截图去建单污染远端。来源：`harness/reports/2026-12-13-issue-list-density.md`。；第 64 轮拆开「建单卡半分钟」：真因是 `ensureLabels()` 给 11 个标签各跑一次 `gh label create --force`（串行 ~10-12s，`gh api` 单次往返实测 0.87~1.05s）＋ `runtime_server.js` 的 `runIssueCli` 用 `spawnSync` 把单线程服务端冻住（healthz/轮询/SSE 全停）。改法：标签先 `gh label list` 一次只补缺、建单只发一次 create（label 报错才补后重试）、`runIssueCli` 改 async spawn+Promise（超时 SIGKILL、剥 `BITBOT_`）并复用给 long 版，六个调用点全 await；测试缝 `BITBOT_ISSUE_LOOP` 可塞假 CLI。实测端到端 **2571ms**（探针单 `#52`，建完 not planned 关）；慢动作期间 healthz 最慢 4ms、两个 2s 请求并发 2049ms（`prove_runtime_async_issue` 14/0，已进 gate）；界面 15s 未回改说「网络慢：单已提交，别重复点」。**服务端 RPC 里不许再出现 spawnSync。**来源：`harness/reports/2026-12-13-issue-open-latency.md`。；第 65 轮收需求台的界面账：头部固定 `‹` 回会话（此前只能再点左轨，读不出等于返回），两种空态统一成「主行+说明」两行（`#sbi-empty` 与 `.sbi-none` 分开说：一条单都没有 vs 单都关了），角色 `max-width:42%` 不挤标题，列表细滚动条；关单被拒不再只说「没过」——runtime 在 `rc=2` 时把 `拒绝关单：<codes>` 解析成 `codes:[]` 带回，界面去 `gate_red:`/`eval_missing:` 前缀点名到门禁名；`prove_issue_desk` 98/0（D40 改写 + D40c 同时断言壳与服务端）、`prove_copy_contract` 15/0、`gate --all` 65/65。D-031 已挪进归档腾出行数（D-039/D-040）。来源：`harness/reports/2026-12-13-issue-desk-polish.md`。；第 66 轮按用户贴图修真机布局：输入卡工作条 `#content-workbench-strip` 143px→70px（按钮不拼成稿标题、旁注并进 `title`、动作竖排在右窄列、整条退回「输入卡顶部一条分隔线+两行」），`#composer` 232→157px；侧栏头被 `issue.list` 错误码压成竖排 → `.sbi-head` nowrap + `.sbi-count` 只许省略号 + 错误码改说人话（`sbiLoadErr` 三语、原文进 title）；空态两行补回静态中文（只挂 `data-i18n` 会空白）；`#to-bottom` 挪到输入卡右上角外侧——**过约束**：同时给 `left`+`right`+`width` 时 `right` 被忽略，补 `left:auto` 才生效。`prove_issue_desk` 100/0（D44/D44b）、`prove_content_workbench` 13/0（S3）、`gate --all` 65/65。D-032 已挪进归档（D-041 入账）。来源：`harness/reports/2026-12-13-composer-strip-density.md`。；第 67 轮把「人发一篇」的最后一棒接上：输入卡主键从「复制 · 发这一篇」（只复制标题）换成**复制正文**——主进程新增 `bitbot:copy-article-body`（读 `article.html` 内联样式正文 + `draft.md`，`clipboard.write({text,html})` 双格式，正文不回渲染端）；真机 `pbpaste` 读到正文首段、`osascript` 记录含 `«class HTML»` 且 `<p style="margin:18px 0…">`。连踩三层：① preload 把 id 当裸串传进 runtime → 恒 `article_id_required`（`pipeline.get/advance/override` 三处入参已归一）；② runtime 只读面只回 `draft:{chars,preview,sha1}`，按 IPC 结构读会得到 `[object Object]`（**IPC 与 runtime 同方法同形状**已写进 D-042）；③ 渲染端 `clipboard.write` 非手势 `Write permission denied`。`prove_content_workbench` 15/0（S4/S5）、gate --all 65/65（首跑 64/65 为并行偶发，单条 109/0）。来源：`harness/reports/2026-12-13-copy-article-body.md`。
- 2026-12-13：群聊一次失败只留一块——红卡标题写人话（`第 N 棒没跑通 · 谁 · 第 n/max 次`），落位后**向前吸收**紧邻升级卡与「回复失败」行（吸收必须在 `roomAppend` **之后**，未进 DOM 时 `previousElementSibling` 恒 null）；汇总卡对已点名失败成员不复述、全红不画接力链。同一轮再修三处：① `ui_v16.css` 里 5122 行那段把 1186 行「bot 视图看角色行」整条反向覆盖（都带 `!important`，后者按文件顺序赢）→ 删掉重复段，侧栏第二行固定是职责；② 角色卡 `job` 被填成名字时回退 `description`（`pickRole`）；③ **runtime 落库漏了 `skipSession`**（IPC 那条早有），探活 `ListMachines` 每次起 App 都写进 `sessions.json`（真机 24/24、40/60 条）→ 服务端 `skipStore` 拦截 + 界面按「user ListMachines + 紧随回执」整串跳过、全跳空回落欢迎态。`prove_agency_qa_verdict` 7/0、`prove_sidebar_summary` 12/0、`gate --all` 65/65。来源：`harness/reports/2026-12-13-room-failure-merge.md`、`2026-12-13-sidebar-role-and-probe.md`、`D-043`、`D-044`。第 70 轮：空 Bot 私聊改成「认人」空态（头像 + 名字 + 职责 + 按职责生成的起头，只填框不发），职责与侧栏同一口径；输入框 placeholder 跟会话（`给 X 发消息…`）；会话对象无 `bot_id`，空态靠标题反查名字。`prove_sidebar_summary` 17/0、`gate --all` 65/65。来源：`harness/reports/2026-12-13-dm-empty-state.md`、`D-045`。 第 71 轮（界面规格统一 + 需求台主区）：需求视图右侧自立一栏 `#issues-main`（标题 + 流转说明 + 在办列表 + 空态），`setView()` 内联 `!important` 让 `#log/#composer/#v16-sub/#cfg-strip/#to-bottom` 并还原，pill 切「需求台」；`.sbi-head` 44→80 与会话顶区同高、刷新/浏览器改 28×28 SVG 图标、计数改胶囊、列表左缘统一 63；`#welcome-card` 改 `margin:0 auto`；`#dm-empty` 由 `#log:has(> #dm-empty)` 垂直居中；私聊 placeholder 的第二处写入（`wavegLangApply` 末尾）也按 `__dmWho`；头部副标题在 `job===name` 时退 `description`；`prove_sidebar_summary` 24/0（D6–D12）、`gate --all` 65/65。来源：`harness/reports/2026-12-13-issues-main-pane.md`、`D-046`。 第 72 轮（需求台历程）：`scripts/issue_loop.js` 的 `packIssue` 补 `created_at/closed_at/body/timeline`，评论归类抽成纯函数 `timelineOf()`（planned/claimed/closed/note + commit）；主区 `#im-detail` 就地展开时间轴，「15 条已关」可展开，点行改为开历程、回对话降级为按钮；外部跳转改走归壳 `openExternal`；`prove_sidebar_summary` 28/0（D13–D16）、`prove_issue_desk` 100/0、`gate --all` 65/65。来源：`harness/reports/2026-12-13-issue-timeline.md`、`D-047`。　同日再改：在办为 0 时主区说「没有在办的需求 · 下面是最近关掉的 5 条」，空态只留给从未建单；历程接单段 head 改「接单 · 类型」短标签（原文悬停）、正文与标题重复不画第二遍；`prove_sidebar_summary` 31/0（D12 改口径、D17–D19 新增）。来源：`harness/reports/2026-12-13-issue-none-state.md`、`D-048`。　同日再改：需求台卡片标题在上、`#N/状态` 在下，标题 2 行截断，已关只降标题色；`在办 0 条 · 最近关掉的 5 条` 一行分组标签；无在办时折叠按钮写「展开全部 N 条」、侧栏留「已关 N 条」；详情元信息与历程间 1px `.im-dsep`，分隔点由 CSS 生成；主区上留白 34（与侧栏首行齐平）；`prove_sidebar_summary` 32/0（D18 改口径、新增 D20）。来源：`harness/reports/2026-12-13-issue-row-anatomy.md`、`D-049`。；第 75 轮（需求台在办态）：第一次拿真单 #53 看到「在办」，于是补三处——① 主区标题右侧「在办 N 条」胶囊取 `openList.length`（与列出来的行同源），在办 0 时 `hidden`+`display:none` 不占位；② 侧栏行不再塞角色名单（273 宽里只会被截成「产品 · 架构 · 实现 …」），分工改挂详情元信息；③ 详情正文按 Markdown 读（小标题/列表/粗体/行内码，只造 DOM 节点、不用 innerHTML），标题加 `text-wrap: balance`（同一条 49 字在 696 宽：684/198 → 432/450）；`prove_sidebar_summary` 35/0（新增 D21–D23）、`gate --all` 65/65、`moon test` 460/460。来源：`harness/reports/2026-12-14-issue-open-state.md`、`D-050`、`gh issue #53`。；第 76 轮补上「人发完那一下」：`wechat_pipeline.attestPublished` 只认 `publish` 阶段、写 `publish_id:manual-YYYYMMDD`+`attested` 并进 `track`，三种拒绝不落盘、二点幂等；运行时写方法 `wechat.pipeline.attest`、岔路口 `bitbot:wx:attest`、工作条 L2 第三颗次键「我已在后台发表」；新写路径会同时红 `prove_runtime_server`（写方法白名单）与 `prove_runtime_parity`（绑定账本），按设计补账；改 `main.js`/`preload.js`/`runtime_server.js` 必须重启 App **和**运行时，只 reload 会得到「未知动作」；上一轮遗留 Electron（`/tmp/bb-ud21`）会一直占着 9231，「改了没生效」先查 `lsof -ti :9231`；真机上不在未发表的稿上点 attest（那是把北极星写成假的），成功路径只在临时数据根验。；第 77 轮补上「发完之后那一段」：`statusBoard()` 自带 `north{published_this_week,reads_n,week_from,latest_published}`（口径同 `scripts/north_star.js`：本地周一、按 history 跃迁数篇、`funnel(7d)` 阅读样本），`feltLoopView` 缺 `north` 入参回落 `board.north` —— 此前界面只拿 board 调，`level` 永远到不了 L3，人点完记账条子还喊「去发表」；L3 按有无阅读样本分「已发出待回填 / 价值回填」两种说法（`published>=1` 不再说「本周已有回填」）。阅读数是机器唯一拿不到的数（未认证号 datacube 恒 48001），条子里就地一栏「阅读数 + 记下」走 `wx.metrics`→`wechat.pipeline.metrics`（运行时早已有该方法、此前零界面），回车即提交，运行时没起如实回 `runtime_unavailable` 不另写盘。工作条「我已在后台发表」改按 `copy.canAttest`（有稿在草稿箱）出现而非 `level===2`，否则本周发过一篇环到 L3 之后箱里 8 篇再没有记账入口；L3 有阅读样本且箱里还有稿时条子指向下一篇（主键复制下一篇正文）。真机（临时数据根 `/tmp/bb-north`，runtime 7305 用 `BITBOT_DATA_ROOT` 指过去、`rooms.json` 也要一并拷过去否则「还没有群组」）实测：L3 待回填 → 填 320 → 记下 → 翻「价值回填/本周已闭环 1 篇；箱里还有 8 篇」，`metrics.json` 落 `{read:320,source:"manual"}`，`north_star` 与板同读数（已发 1 / 阅读样本 1）；`prove_content_workbench` 43/0（B1–B16）、`prove_felt_loop` 12/0（F11–F12）、`gate --all` 65/65、`moon test` 460/460。UI 坑：条子里的数字输入被通用 `input` 的「拉满剩余宽度」推成 424px，「记下」被顶到最右 —— 条子内控件一律 `flex:0 0 auto` 先站住自己的宽度。来源：`harness/reports/2026-12-14-reads-backfill.md`、`D-052`。
