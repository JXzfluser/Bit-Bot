# BitBot 自主迭代 Backlog

更新：2026-12-13（第 59 轮：`close --auto-evidence` —— 现跑门禁+三项必查、数字从输出解析、changed 从 commit 读；施工单模板同步；`prove_issue_loop` 61→71；#47。
旧：2026-12-13（第 58 轮：需求入口改成对话内卡片（原生节点非 iframe），识别 + 提需求两条来路，建单走内核 `issue.open`，状态轮询 `issue.get`；`prove_issue_desk` 55→72、`prove_issue_loop` 57→61；#45/#46。
旧：2026-12-13（第 57 轮：闭环装进桌面 App —— 左轨「需求台」+ 输入框「提需求」，iframe 复用同源页；`hosts/desktop/` 纳入边界（旧改动先入库 `2b8bf384`）；`prove_issue_desk` 48→55、`prove_issue_loop` 56→57；#44。
旧：2026-12-13（第 56 轮：施工单与证据进页面（`/api/pack` 只读）+ 修 `guessType` 误判；`prove_issue_desk` 38→48、`prove_issue_loop` 53→56；#42/#43。
旧：2026-12-13（第 55 轮：巡检 `drain` —— 扫 `bot:queued` 自动分工+认领+落施工单，需求台/运行时每 180s 自动扫；**自动线不关单**；`prove_issue_loop` 44→53、`prove_issue_desk` 30→38；#41）

北极星：Bot 驱动的一个人的内容团队 OS，每周由 Bot 自主推进到「待发、人只审批」的闭环篇数。

状态说明：`done` 已完成并有验证；`next` 下一轮最优先；`blocked` 等人拍板或等凭证；`later` 暂不做。

| 优先级 | 任务 | 状态 | 验收标准 | 证据 / 产物 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| P0 | 需求入口改成对话里的卡片（不是一页） | done | 卡是 `#log` 原生节点；发送时识别不拦发送；「提需求」拿草稿出卡；建单走 `issue.open`；建完折起、`issue.get` 轮询、关了停；没连上不建单 | `hosts/shared/issue_card.js`、`prove_issue_desk` 72/0、`D-035`；#46；第 58 轮 | 产品 + Host |
| P0 | 桌面 App 里能进需求台、能从对话草稿提需求 | done | 左轨有入口、点开整屏面板装同源 `/issue-desk/`；输入框「提需求」把草稿 postMessage 过去只填表单；没连运行时说实话；真 App + CDP 截图 | `hosts/desktop/index.html`、`hosts/web/issue.html`、`prove_issue_desk` 55/0、`D-034`；#44；第 57 轮 | 产品 + Host |
| P0 | 需求台：施工单与证据进详情页（只读，`?n=` 深链） | done | `/api/pack?n=` 只读文件与评论、不写 GitHub；没施工单不报错；页面有施工单区+复制关单命令+证据卡；`?n=` 直落某单 | `scripts/issue_desk.js` `packOf`、`hosts/web/issue.html`、`prove_issue_desk` 48/0；#42；第 56 轮 | 产品 + Host |
| P0 | 修 `guessType` 误判：正文「不报错」被当 bug | done | 标题优先、否定式先摘；`prove_issue_loop` P6b–P6d 正反例；旧施工单不回填 | `scripts/issue_loop.js` `typeSignal`、`prove_issue_loop` 56/0、`D-033`；#43；第 56 轮 | 产品 |
| P0 | 巡检：单进来自动接（分工→认领→施工单），不自动关单 | done | dry-run 不写 GitHub；apply 真改 label 并落 `harness/reports/issue-queue/<n>.md`（四角色+四闸）；已 building 不重复认领；巡检全程不调 `gh issue close`；运行时挂载即启动 | `scripts/issue_loop.js` `drain`、`scripts/issue_desk.js` `startPatrol`、`hosts/web/issue.html` 巡检条、`prove_issue_loop` 53/0、`prove_issue_desk` 38/0、`D-032`、#41；第 55 轮 | 产品 + Host |
| P0 | 需求台挂进产品 origin（/issue-desk/ + 本机管理员闸） | done | 页面与 api 同源、一个进程；`/issue-desk` 302 到带斜杠；非本机非管理员 403；网页壳顶栏有入口；`gate --all` 64/64 | `scripts/issue_desk.js` `makeDeskHandler`、`hosts/shared/runtime_server.js`、`hosts/web/index.html`、`prove_issue_desk` 30/0、`D-031`、#40；第 54 轮 | 产品 + Host |
| P0 | 需求台：在产品里看/提/领/关 issue + 热加载 | done | 页面阶段全由 label 翻出；三个写动作 spawn `issue_loop`；证据不合格 409 且不关单；改 HTML 靠 `/api/version` 自动 reload；`gate --all` 64/64 | `scripts/issue_desk.js`、`hosts/web/issue.html`、`prove_issue_desk` 22/0、`docs/issue-desk.md`、`D-030`、#39；第 53 轮 | 产品 + Harness |
| P0 | 给需求卡补一条行为级门禁（jsdom 真点一次建单） | next | 在 jsdom 里点「建单」，断言卡从输入态折成状态态、状态行出现单号；不再只靠「壳里有这段字符串」 | 现有 D29–D35 是静态断言，容易自我满足 | 产品 + 质量 |
| P0 | 对话里说一句就建单（`issue_loop open` 接成内核工具） | next | 对话里「提个需求：…」→ 真的建出 issue 并回链接；工具失败要如实说，不假装建了 | 要改内核工具面 + Host 执行；本轮只做到草稿进需求台 | 产品 + 内核 |
| P1 | `hosts/desktop/content_workbench.js` 等未跟踪文件入库 | next | 干净检出能跑通，不再缺模块 | `harness/tracked_gaps.json` 的 known 项 | Harness |
| P1 | GitHub Projects 看板 | blocked | 建 Project 并把 #37/#39/PR #38 挂进去 | 缺 `project` scope，需人 `gh auth refresh -s project` | 用户 |
| P0 | 需求入口：issue 闭环（建单/分工/认领/带证据关单） | done | `open` 打 `req`+`bot:queued`+角色；`tick` 出四角色计划且幂等；`close` 证据不全 `rc=2` 且不调 `gh issue close`；`gate --all` 63/63 | `scripts/issue_loop.js`、`scripts/prove_issue_loop.js` 40/0、`docs/issue-loop.md`、`D-029`、#37 已关闭；第 52 轮 | 产品 + Harness |
| P0 | `close` 自己跑门禁生成证据（不再手填 JSON） | done | `--auto-evidence` 现跑 `gate --all`+三项必查，`FAIL 60/64` 解析成 4 红、解析不出就留空；`changed` 从 commit 读；不合格 rc=2 且不调 close；施工单模板同步 | `scripts/issue_loop.js`、`prove_issue_loop` 71/0（P33–P37b）、`D-036`；#47；第 59 轮 | 产品 + Harness |
| P0 | `plan` 与北极星「待发」口径收口 | done（第 119 轮） | 两处数一致：同一谓词 `inspectArticle` 出 ready/not_ready；plan 规则行区分「可推箱 N」与「在稿未就绪 M」，不再笼统「等发表」；真机对账 ready 11 / not_ready 2 与北极星一致 | `hosts/shared/wechat_insight.js`、`scripts/prove_wx_insight.js` 17/0；真机 `wx.js insight`/`wx.js plan`；第 119 轮 | 产品 + Harness |
| P0 | 《2 次回滚后，我为什么还留着这版 Skill》补首图 | done | arch spec 过闸（11 词全在正文）、渲 1080×1760、`fit_first_card` 插正文、review/design/publish 走完；后台 `body_imgs` 0→1、草稿仍 10 篇、图在真图床 | `cards/arch-1797150791426.png`、`harness/evals/wechat/card-specs/arch-rollback.json`、`2026-12-13-publish-gate.md`；第 51 轮 | 产品 + 设计 |
| P0 | publish 前核摘要（挡住「发布成功、门面被换掉」） | done | 本机摘要不成句时 publish 不发（rc=2）；`--fix-digest` 先写本机再发；`--force-digest` 显式逃生；P19–P23 绿 | `scripts/publish_readiness.js` `precheckLocalDigest`、`scripts/wx.js publish`、`prove_publish_readiness` 42/42；`D-028`；第 51 轮 | 产品 + Harness |
| P0 | 本机 4 篇坏 `meta.digest` | done | 后台有真值抄后台，否则取正文里那句；本机扫描 0 篇坏值 | 日志第 51 轮对照表；`syncLocalDigest` | 产品 |
| P0 | AE-17 群协作显式点名修复 | done | `mentioned_only` / `all` 不再被成员自决筛空；`bot_discretion` / `auto_route` 不变；AE 全量 26/26 | `hosts/desktop/product_surface.js`；`eval/run.js` 26/0、AE-17 单场景 1/0；本日志第 23 轮 | 产品 + Host |
| P0 | Android 单测编译修复 | done | 不再依赖 `com.sun.net.httpserver`；`TaskCommandUiWiringTest` 4/4；不改产品默认首屏 | `TaskCommandUiWiringTest.kt`；`compileUniversalDebugUnitTestKotlin` 成功、目标用例 4/4 | Android + 测试 |
| P0 | Android 27 个既有 UI 失败 | done | 全量 `testUniversalDebugUnitTest` 0 failed；不改默认 `AppTab.Workspace` | `MainActivity.openChat()` + `bitbot://chat`；5 个测试类显式直达聊天；`TaskCommandSheet` 回调回主线程；全量 250/250；日志第 24 轮 | Android + 测试 |
| P0 | `moon fmt` 工具链漂移 | blocked | 三选一拍板：固定 CI Moon 版本 / 只检查改动文件 ratchet / 全仓迁移；选定后 `moon fmt --check` 绿 | 最新工具链 `/tmp/moon-latest` 可复现；约 11527 处 `} derive(`，分支改动 `.mbt` 108 个 | 用户 + Harness |
| P0 | 提交并推送 PR #35 修复 | done | 两处修复 + Android 夹具已提交推送；`agent-eval` 绿、APK 全量 250/250 | `03b4f5c8`、`ed8d7cf4`、`ae1fbe0a`；APK 全量本地 BUILD SUCCESSFUL；`moon` 仍 red | 产品 |
| P0 | 新稿 + 四张贴图 + 真草稿箱 | done | 标题 ≤22 字；正文 ≥600 字、有表格/清单、A/B 在末尾；review `blockers=[]` `warns=[]`、人味 ≥85；cover/point 1080×1440、end 1080×1080；`cover` 拿真 `thumb_media_id`、`publish` 拿真 `media_id`；草稿箱按 `media_id` 可查且无同名重复 | `data/wechat-mp/articles/20261212-我毙掉-2-篇-AI-稿-改出-3-条审稿规矩/`；`scripts/wx_cards.js`；`docs/wechat-content/09-cards.md`；`harness/reports/2026-12-12-wechat-card-loop.md`；review 人味 92、969 字；draft `total=4` 命中、旧版不在 | 产品 + Harness |
| P0 | 草稿箱摘要批量修复 `drafts --fix` | done | 默认只算不写、`--apply` 只改摘要；真账号 2 篇可发 → 5 篇可发、写回 6 篇 0 失败；摘要不以「数据来源：」开头 | `hosts/shared/wechat_draft_audit.js` `proposeFixes`、`hosts/shared/wechat_pipeline.js` `autoDigest`、`scripts/wx.js drafts --fix`、`scripts/prove_digest.js`（20/0）；日志第 42 轮 | 产品 + Host |
| P0 | 缺图补齐（4 篇 → 1 篇） | done | 每篇一份内容相关 arch spec 出图；`drafts --check` 5 可发 → **8 可发** | 已出图 3 张：`arch-1797138900880/1797138921316/1797138937910.png`；顺手修模板两个坑（数组 spec 塌成一块、出口连接词写死「或」）+ `prove_wx_card_cli` 7/0；日志第 42 轮 42b | 设计 + 产品 |
| P0 | 选题去重（草稿/已发/池内互查） | done | 入池带 `dup_of`；立稿撞题抛错、要写第二版须 `allow_dup:true`；体检把同题两版单列并说「留一篇发」 | `hosts/shared/topic_dedup.js`（dup/suspect 两层）、`wechat_pipeline.addTopic/newArticle`、`wechat_draft_audit.duplicates`、`wx.js dup`；`prove_topic_dedup` 31/0；真机 13 篇抓 3 对；`D-019`；日志第 43 轮 | 产品 + Harness |
| P0 | 打包后角色卡可读（`loadTeam` 空） | done | 默认目录读不到时回落同源 `team_cards.json`；包里读得到 6 张卡、认得出一棒；无 bundle 时 0 张不编 | `hosts/shared/team_roster.js`（emit/loadBundle）、`hosts/shared/team_cards.json`、`scripts/team_roles.js --emit`、`scripts/prove_box_pack_list.js` 16/16；`D-020`；日志第 44 轮 | 运行时 |
| P0 | 打包清单漏 10 个模块（Box 开机 `Cannot find module`） | done | 实战 11 个死 require 簇 → 只剩基线里那 1 条；`pack-box.sh` 缺文件直接拒绝打包 | 实测输出见日志第 44 轮；`scripts/pack-box.sh` 补 `wechat_review/team_roster/topic_dedup/wechat_insight/…` + `team_cards.json` | 运行时 |
| P0 | `room_orchestrator → room_context` 在平铺包里指不到 | done | 包内零死簇；基线 `dead` 清空后 B1 仍绿；真包里「四行写全」判 `ok`、没写仍判 `missing_handoff` | `scripts/box_relink_shared.js`（只改包里确有副本的那几条）、`pack-box.sh` 自检前跑它、`prove_box_pack_list` B6a–B6e（24/24）；`box_pack_baseline.json` `dead: []`；真包对照见日志第 45 轮；`D-021` | 运行时 + 内核 |
| P0 | 真打一次包并 boot | done | `pack-box.sh` exit 0；`start.sh` 起得来；`/health`、`/v1/status` 200 | `/tmp/box-real`（开机实测）与 `hosts/dist/box`（`built_at 2026-12-13T07:02:54Z`、`profile=release`）；日志第 45 轮 | 运行时 |
| P0 | `pack-box.sh` 被旧 Moon 工具链顶掉（172 个 trait 错误） | done | PATH 上有 `moon` 就不覆盖 `~/.moon/bin`；打包 exit 0、真二进制进包 | `scripts/pack-box.sh`；对照 `0.1.20261012`（172 err）vs `0.1.20261207`（exit 0） | Harness |
| P0 | `decisions.md` 超 80 行（audit 恒红） | done | 主文件 ≤80 行；`harness_audit` 47/0；归档不改结论 | D-011~D-015 原样移入 `harness/decisions-archive.md`；`D-021` | Harness |
| P1 | `scripts/` 里 10 处 `PATH="${HOME}/.moon/bin:$PATH"` 同一颗雷 | next | 每个脚本「PATH 有 moon 就不覆盖」；各自跑一遍有真实回执 | `stage_kernel.sh`、`start-runtime.sh`、`deploy_local.sh`、`prove_*.sh`；日志第 45 轮记账 | Harness |
| P1 | 同题两版「留哪篇」建议 | later | 给一条可执行建议（留 review 过、有图的那篇），删除仍由人点；不自动删 | `drafts --check` 的 duplicates 段；`D-019` | 产品 |
| P1 | 那 1 组真实同题两版 | blocked | 人决定删哪篇后，按 `media_id` 从草稿箱删除，箱内 10 → 9 篇；**定之前不给《6 步…》补图**（补了能发 8→9，但两篇讲同一件事） | 《6 步从找题走到待发》`needs_fix`（缺图）/《一篇稿只让我做 2 次判断…》`ready`；第 51 轮结论 | 人 + 产品 |
| P1 | 门禁对墙外站点的硬依赖 | done | 真网络用例按候选取本机可达站点；全不可达时明确 SKIP 并报数，不冒充通过/失败 | `scripts/prove_stage_artifact_contract.js` G3-06（example.com→baidu），109/0 | Harness |
| P1 | 长指令拆分风险复核 | done | 粘贴/fill 含换行只产生一条 user message；`Shift+Enter` 换行不发送；`prove_composer_multiline` 绿；归属写入报告 | 复现：粘贴/fill 正确；`keyboard.type` 裸 `\\n` 为自动化反模式；`harness/reports/2026-12-12-composer-multiline.md`；`scripts/prove_composer_multiline.js` | 产品 + Host |
| P1 | `wx.js card` 子命令 | done | `wx.js card --file <json>` 复用 `wx_cards.js`；不再要求调用方区分 Electron/Chrome | `renderCardsFromSpec`；`prove_wx_card_cli` 4/0；`harness/reports/2026-12-12-sim-wait-and-wx-card.md` | Harness |
| P2 | 两篇草稿与内容侧 | frozen | 用户已判定成稿不可用；不重写、不立第三篇、不删除；只有用户重新给出可用标准才恢复 | 两篇 `media_id` 保留在草稿箱；`published_this_week=0` | 用户 + 产品 |
| P0 | 对话上下文断链修复 | done | DM 会话的上下文槽位不因 activeBotId/切会话/重启/迟到列表而改变；Host 从会话标题解析 Bot；真内核复现错 Bot 失忆、纠回后恢复 | `hosts/shared/session_identity.js`、`prove_session_identity` 17/0、`prove_session_context_continuity` 5/0、`harness/reports/2026-12-11-session-context-identity.md`；`gate --all` 34/34 | 产品 + Host |
| P1 | 非 DM 会话绑定 bot_id | later | 普通会话（标题是首句）在 session store 落 `bot_id`，切 Bot 后上下文不再分槽 | 当前仍依赖调用方 `botId`；ADR 0011 补记、D-014 | Harness |
| P0 | 北极星周账本 | done | 只读 data，输出本周待发/已发/新建/选题/阅读/目标卡点；支持 `--json`、`--write` | `scripts/north_star.js`、`harness/reports/north-star-latest.md` | Harness |
| P0 | 待发口径修正 | done | `design/publish` 只有当前 `review.ok`、`draft_sha1` 匹配当前 draft、`article.html` 存在才算待发；不能把缺审稿的 design 报成待发 | `scripts/north_star.js`、`scripts/check_harness.js`（47/0）、`harness/reports/2026-12-10-north-star-readiness.md`；真实账本 `ready_now 1→0`、`not_ready 1 review_missing` | Harness |
| P0 | 真实稿审稿预演 | done | 只读真实稿，复用生产 `reviewContent`；回答能否过审、当前 review 状态、重审是否会打回阶段；不写 review、不改 stage | `scripts/review_preview.js`、`harness/reports/2026-12-10-review-preview.md`、`review-preview-latest.md/.json`；design 稿 653 字、人味 84、blocker 0、`review_missing`、下一步 `review_then_design` | Harness |
| P0 | 真实稿 review+design 修复 | done | 用户批准后对真实稿执行 `wx.js review` + `wx.js design`；真实 `ready_now` 从 0→1，review 绑定当前 draft sha1 | 已执行：review `ok=true`、blockers 0、人味 84、sha1 `8e7986e4...` 匹配、stage `design`、`ready_now=1`；报告 `harness/reports/2026-12-11-real-article-review-design.md` | 用户批准 + Main |
| P0 | 内容链路沙盒 | done | 临时 dataRoot 跑候选 1 的入池→立稿→生成→审稿；不写真实 data | `scripts/wechat_sandbox.js`、`harness/reports/2026-12-10-content-sandbox.md` | Harness |
| P0 | 三选题沙盒覆盖 | done | 3 条选题各 3 次；区分内容侧绝对化与产品 A/B；不写真实 data | 原始 brief harness `6/9`，规范 facts/avoid 后 `9/9`；报告 `2026-12-10-sandbox-coverage.md` | Harness |
| P0 | 选题 brief 红线词规范化 | done | facts 不写「唯一」「100%」等红线 token；avoid 给具体替换句 | `harness/evals/wechat/topic-candidates.json`；thin-shell/zero-topics 从 2/3、1/3 升到 3/3 | Harness |
| P0 | CTA 补丁预演 | done | 不改产品代码，预演 `CTA_PATTERNS` 只放宽 A./B.；9 份真实草稿补丁后产品 `9/9`，合成正负例 `8/8` | `scripts/cta_patch_probe.js`、`harness/evals/wechat/cta-cases.json`、`harness/reports/2026-12-10-cta-probe.md` | Harness |
| P0 | 产品 A/B 误判 | done | 正常 `A. ... B. ...` 不再被判 `no_ab_cta`；改动仅一处并补单测 | 已应用 `CTA_PATTERNS` 单行补丁；`prove_wechat_pipeline` 84/0（W-17b）、`cta_patch_probe` 9/9、8/8；报告 `harness/reports/2026-12-11-approval-apply.md` | 用户批准 + Harness |
| P0 | 3 条一手证据选题候选 | done | 每条有标题、类型、证据路径、钩子、风险；不写 `topics.json` | 候选报告 `harness/reports/2026-12-10-topic-candidates.md`；3 条已真实入池 `tmxj076ng/lu/mo` | 用户授权 + Harness |
| P0 | 按候选 1 立稿 | done | 选题池已有 3 条后，选 1 条 `promote → 初稿 → review`；本周待发 ≥1 | 第二篇 `20261211-2-次回滚后-我为什么还留着这版-Skill` 已从 `tmxj076lu` 立稿，review 100 分、design、已进草稿箱；`created_this_week=1` | 产品 + Harness |
| P0 | H3.2 单点候选：否定句黑名单 | blocked | D-011 冻结；继续同版刷补丁收益低；解冻需容差/评审规则拍板或 H3.3 生成器给出可解释方案 | H3.1 v2 基线 0.8833、候选 0.95；H3.2 v3 0.85→0.9167；正式 Skill 未改 | 用户 + Harness |
| P0 | H3.2 v3 最后一道闸候选验证 | done | 20 条 brief × 3 次 + robust；候选不过门即回滚，正式 Skill 不变 | `harness/candidates/2026-12-10-h3.2-final-gate.md`、`harness/reports/2026-12-10-h3.2-v3-rejected.md`、`...-diagnostics.json`；基线 0.85/3373.35，候选 0.9167/3553，`keep=false` | Harness |
| P0 | H3.3 评测诊断器 | done | 只读 `h2-last-run.json`，输出 brief 降幅、逐次失败、候选失败簇和修复动作；`--write` 写 md/json；不调模型、不改 Skill/data | `scripts/eval_diagnose.js`、`harness/reports/2026-12-11-h3.3-diagnostics.md/.json`；失败簇 `absolute_claim` 2、`body_too_short` 2、`title_too_long` 1；`check_harness` 61/0 | Harness |
| P0 | 评测脚本参数安全 | done | `eval_generate --help` 不跑基线、不覆盖 H2.1；未知参数退出 2；补单测 | `scripts/eval_generate.js`、`scripts/check_harness.js` `[5f]`；H2.1 报告 hash 不变 | Harness |
| P0 | 一页审批包 | done | 只读生成真实稿/CTA/选题三项，含前置检查、命令、预期、回滚；不执行写入 | `scripts/approval_pack.js`、`harness/reports/2026-12-11-approval-pack.md/.json`、`approval-pack-latest.md/.json`；三项均 `ready_to_apply`；`check_harness` 71/0 | Harness |
| P0 | H3.2 单点候选冻结 | done | 用 D-011 记录连续三次被拒证据；不再同版 Skill 刷黑名单；正式 Skill 保持 `83095d5c...` | `harness/decisions.md` D-011、`harness/reports/2026-12-10-h3.2-v3-rejected.md` | 产品 + Harness |
| P0 | 公众号进草稿箱 | done | 出口 IP 进白名单后能拿到 token，封面拿到真 `thumb_media_id`，稿子进真草稿箱；不伪造 | IP 白名单已加 `113.80.15.229`；两篇均返回真 `media_id`，后台草稿箱 2 篇可见；`wx.js doctor` `level=token`；报告 `harness/reports/2026-12-11-drafts-published.md` | 用户授权 + Harness |
| P0 | 两篇草稿人审与发布回填 | blocked | 人选一篇 `--live`；发布后 48 小时回填阅读/分享/涨粉/留言；不夹带第三篇 | 两篇 `media_id` 已记录；当前 `published_this_week=0`；等用户选篇和群发批准 | 用户 + 产品 |
| P2 | doctor 凭证来源误报 | done | 连接表已配 AppID/Secret 时 doctor 不再显示“未配置”；不回显 Secret | 只改 `scripts/wx.js`；`appid/secret=连接表已配置`；`prove_wechat_pipeline` 84/0 | Harness |
| P0 | H3.3 候选生成器 v0 | done | 从诊断失败簇生成单点/合并候选；只写 `harness/candidates/`，不调模型、不评估、不写正式 Skill；未知失败码不编规则 | `scripts/candidate_gen.js`、`harness/reports/2026-12-11-h3.3-candidate-plan.md/.json`、4 个 `2026-12-11-h3.3-*.md`；`check_harness` 85/0 | Harness |
| P0 | 评估 combined 生成候选 | done | 20×3 + robust；不过门就记录失败簇，不写正式 Skill | `2026-12-11-h3.3-combined-result.md`；基线 0.8667 / 3392.99，候选 0.9167 / 3539.67，`keep=false`；absolute_claim 5 次 | Harness |
| P0 | H3.3 候选生成器 v1 | done | 从失败 run 抽取具体句子，按上下文生成正向替换；不靠黑名单枚举；仍只写 `harness/candidates/` | `scripts/eval_diagnose.js` v2、`scripts/candidate_gen.js`、`harness/reports/2026-12-11-h3.3-v1-focus-result.md`；`check_harness` 96/0 | Harness |
| P0 | 评估 v1 focus-absolute-claim | done | 20×3 + robust；不过门就记录失败簇和下降 brief，不写正式 Skill | `2026-12-11-h3-592d3024.md`、`2026-12-11-h3.3-v1-diagnostics.md/.json`；基线 0.85/3381.34，候选 0.9333/3537.98，`keep=false`；绝对化 5→3，g05/g13 下降 | Harness |
| P0 | 门禁可达性分析 | done | 诊断先算「剩余失败 run 全修到当前通过均分」的总分上限；上限低于 +10% 时直接标不可达，避免盲目再跑 20×3 | `scripts/eval_diagnose.js` 的 `gate_feasibility`；v1 上限 3691.05（+9.16%），低于 3719.47；`check_harness` 111/0 | Harness |
| P0 | H3.3 v2 证据合并 | done | 候选侧证据优先、基线侧补齐；最多 5 条正向替换；仍只写候选，不写正式 Skill | `scripts/candidate_gen.js` v2、`2026-12-11-h3.3-v2-diagnostics.md/.json`、`2026-12-11-h3.3-candidate-plan.md`；合并 10 条证据 | Harness |
| P0 | 评估 v2 focus-absolute-claim | done | 20×3 + robust；记录门禁、总分、下降 brief、漂移和 A/B | `2026-12-11-h3.3-v2-focus.md`、`...-v2-focus-diagnostics.md/.json`；基线 0.8833/3422.35，候选 1.0/3727.68，60/60、0 下降、0 漂移，总分 +8.92%，差 36.91，`keep=false` | Harness |
| P0 | H3 robust 总分门槛复核 | done | 不降门槛，改从内容侧补分；用现有 robust 连续两次通过才算写回 | H3.4 v2 连续两次通过：0.8333→0.9667 / 3765、0.8→0.9333 / 3678.35，均 1 个下降；D-010 不变，A/B/C/D 不再需要 | Harness |
| P0 | H3.4 标题闸 + 人味闸候选 | done | 标题 ≤22 字且含阿拉伯数字/结果词；正文 ≥30% 短句、至少 1 处引语/口语/问句/时间；20×3 + robust 连续两次通过 | `harness/candidates/2026-12-11-h3.4-human-detail-v2.md`、`2026-12-11-h3.4-human-detail-v2.md`、`...-v2-confirm.md`；人味 95.08/94.43 | Harness |
| P0 | H3.4 正式 Skill 写回 | done | 写回前移除候选标记，避免 `candidate_gen` 误剥离；封存题 5/5；public 20/20 | 正式 Skill sha1 `4d966ac0...`；`eval_wechat --all` 20/20、`--heldback` 5/5 | Harness |
| P0 | H3.4 release 变体稳定性 | done | 记录反例：单次 20×3 在基线 0.88 附近会误判；不得用单次结果写回 | `2026-12-11-h3.4-release.md`：0.8833→0.9167，`keep=false`；D-013 要求连续两次 | Harness |
| P1 | eval_generate 双跑确认 | done | 一条命令跑同一候选两次 20×3，两次都 `keep=true` 才允许 `--apply`；只读报告，不改题库/评分器 | `scripts/eval_generate.js` 的 `--confirm`/`confirmDecision`；`check_harness` 119/0；报告 `harness/reports/2026-12-11-h3-confirm-tool.md`；未跑真实 120 次 | Harness |
| P1 | 审批命令干跑执行器 | done | 读取审批包；真实稿/选题在临时 dataRoot 执行并核对后置条件；CTA 核对证据和单行补丁；真实 data/产品文件前后不变 | `scripts/approval_rehearse.js`、`2026-12-11-approval-rehearse.md/.json`、`2026-12-11-approval-rehearse-round.md`；article `rehearsed_pass`、topics 3/3、CTA `evidence_checked` 9/9、8/8；`check_harness` 128/0 | 产品 + Harness |
| P1 | 审批真实执行（CTA/选题） | done | 用户批准后按审批包备份、执行、验证、回滚；CTA 应用后跑全量门禁；选题只入池不立稿 | CTA 已应用、84/0；选题 3 条已入池；`harness/reports/2026-12-11-approval-apply.md`；gate 34/34 | 用户批准 + Harness |
| P1 | H3.3 v3 human-detail 候选 | later | 只有选 D 才做；目标把通过 run 均分从 186.38 提到 188.23；需接受可能重新引入门禁失败 | v2 总分差 36.91；`gate_feasibility.required_pass_run_avg` | Harness |
| P1 | H3.3 成本语境 / 标题候选 | later | 分别评审“最便宜”正向写法与 title buffer，不把两类风险压进一个合并候选 | v1 g05 `最便宜`、g13 `title_too_long` | Harness + 产品 |
| P1 | 封存题自动过门 | later | 候选胜出后自动跑 heldback；掉分即拒绝写回。当前固定封存题只验审稿器 | 报告字段 + 门禁 | Harness |
| P1 | 真实发布数据回填 | later | 阅读/涨粉/留言/分享有真实值，能进内容漏斗 | `data/wechat-mp/`、`docs/qa` | 产品 + 人 |
| P2 | 收紧「没选 B」既有误判 | later | `我选了 A 方案，没选 B` 不应被当成 A/B 选择题；不能误伤合法「选 A」 | `harness/evals/wechat/cta-cases.json` 的 `known_issues`；需单独评估 `选\s*[ABC]` 的负向语境 | Harness |
| P2 | 云服务器部署 | later | 本地闭环稳定后再做；不因为部署打断内容产出 | 部署文档 | 人 |
| P2 | 第二可变 Skill | later | 等首个 Skill 的 H3 跑通再开，避免同时改两处 | 设计文档 | Harness |

## 本轮判断

- 第 15 轮已完成；第 16 轮没有继续问「门槛降不降」，而是先证明现有 +10 总分门可以靠内容侧补分过。
- H3.4 v2 在「绝对化改写」之上加标题闸和人味闸：标题 ≤22 字且含阿拉伯数字/结果词；正文 ≥30% 短句、至少 1 处引语/口语/问句/时间。
- 同一候选连续两次 20×3 + robust 通过：0.8333→0.9667 / 3340.99→3765；0.8→0.9333 / 3252.66→3678.35，均只容忍 1 个 brief 下降；人味 95.08 / 94.43。
- 正式 Skill 写回 `4d966ac0...`；写回前移除 `h3.3/h3.4-candidate` 标记，避免 `candidate_gen` 未来误剥离。public 20/20、heldback 5/5、audit 47/0、check 111/0、moon 460/460、gate 33/33。
- 反例：release 文案变体第三次 0.8833→0.9167 被拒，说明单次 20×3 在基线 0.88 附近会因波动误判；D-013 要求后续写回同一候选连续两次通过，D-010 的 +10 总分门不变。
- 真实北极星仍未变：待发 0、已发 0、新建 0、选题池 0；真实稿 `review + design`、产品 A/B、3 条选题入池仍等用户拍板。H3.4 是 Skill 质量进展，不算内容闭环进展。
- 第 17 轮把 D-013 落成 `eval_generate --confirm`：固定两轮 20×3，两次都 keep 才允许 `--apply`；任一次拒绝恢复基线，不覆盖 `h2-last-run.json`。
- 本轮没有跑真实 120 次双跑：没有新候选，重复旧候选不产生新判断；用 8 条单测和 `--dry-run` 验证轮次、参数、判定和报告，`check_harness` 119/0。
- 第 18 轮把审批包从“可读命令”推进到“可执行干跑”：真实稿在临时副本 `review + design` 后 `ready_now=true`、review current、stage design；3 条选题入池 3/3、文章数不变；CTA 证据 9/9、8/8 且仅改一行；真实 data 树 hash 和产品 sha1 前后一致。
- 干跑通过不等于用户批准，也不等于公众号发布；CTA 仍是 `evidence_checked`，不是 `applied`。
- 真实内容仍卡在同一处：真实稿未审、CTA 未改、选题池 0、公众号 dry_run；下一轮若仍无拍板，不再堆审批工具，改做真实内容链路的阻塞分析或等用户给一条选题证据。
- 第 21 轮把“等拍板”的三项真实执行了：CTA A./B. 补丁已应用（`prove_wechat_pipeline` 84/0、探针 9/9+8/8），3 条选题已入池（0→3），公众号 `dry_run` 已关。
- 发布卡点从“dry-run / 凭证”收敛为外部配置：出口 IP `113.80.15.229` 不在公众号 IP 白名单，`wx.js cover` 返回 `40164`；没有伪造 `thumb_media_id`，没有继续 publish。
- 审批包修正：`current_line === proposed_line` 时 CTA 状态显示 `already_applied`，不再在补丁已应用后继续提示“待应用”。
- 真实稿 `ready_now=1` 没变，但“待发”不等于“草稿箱”；目标仍 blocked，turns_used=3。
- 下一轮只有白名单放行才继续发布链路；否则做非 DM 会话 `bot_id` 绑定或 CI `moon fmt` 漂移清理，不重复催同一项。
- 第 22 轮白名单已放行：`113.80.15.229` 加入公众号 API IP 白名单，`wx.js doctor` 回到 `level=token`、`can_draft=true`。
- 两篇稿都已进草稿箱，后台列表可见；目标「本周交付 1 篇能发的稿」已用两篇 `media_id` 证据标记 done，`turns_used=4/12`。
- 北极星仍是 `published_this_week=0`：草稿不等于群发；`--live` 必须等用户明确批准。
- `ready_now=2` 与 WIP=1 冲突；先发一篇、留一篇缓冲，不从 `tmxj076ng` 立第三篇。
- `doctor` 已能识别连接表凭证，避免把“连接表已配”误报成“未配置”；只在 `scripts/wx.js` 改，没动凭证解析。
- 第 23 轮用户明确否定两篇成稿“根本无法使用”，只认可通道打通；内容侧冻结，不再以“待发篇数”掩盖成稿质量问题。
- AE-17 不是群协作整体坏了，而是团队模式下成员自决越权覆盖 `mentioned_only`；修复后 AE 全量 26/0、gate 26/26。
- Android APK 红灯的编译根因已修：测试不再依赖 JDK 私有 `HttpServer`；目标用例 4/4。全量仍 27 个 UI 失败，属于既有测试与产品首屏假设错位，不伪装成全绿。
- `moon fmt` 是工具链升级导致的语法迁移，不是业务 bug；在用户有未提交 MoonBit 改动时不做全仓格式化，先拍板方案。
- 北极星没有因为工程修复而前进：`published_this_week=0` 未变；下一轮先把 PR 修复送进 CI，再处理 Android 测试与格式迁移。
- 第 24 轮没有把首屏改回聊天：新增 `openChat()` 与 `bitbot://chat`，只让外部请求切一次 tab；产品默认仍是工作区。
- 5 个测试类改为显式直达聊天，`UiDesignSystemTest.T1` 改断产品现文案「还没连接桌面」；Android 全量 250/250。
- PR #35 只剩 `moon fmt`：不是业务缺陷，是格式化器版本漂移；需要先定「固定版本 / 改动文件 ratchet / 全仓迁移」，不在用户有未提交 `.mbt` 时贸然格式化。

## 第 25 轮后的待办（结构化）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | PR #35 合入 main | CI 全绿，待人拍板合入 | 6 条检查全绿；`mergeable=MERGEABLE`、`mergeStateStatus=CLEAN`，head `5e125309` | `gh pr checks 35`、run `48943415644` | 人 + 迭代负责人 |
| P0 | matrix 旧红 ratchet | 已落地并修记账 bug | 基线 108 条；`G134_KNOWN_RED` 名字对齐、`keyOf` 剥 rc 尾巴；CI 只拦真新红 | `scripts/matrix_ratchet.js` / `scripts/matrix_known_red.json` / `scripts/smoke_grok_desktop_parity.sh` | 测试架构 |
| P0 | G-134 子门 rc=5 取证 | 进行中 | 下一轮拿到 `/tmp/g134-prove_template_market_render.log`，判定 Xvfb 抖动还是真红 | `.github/workflows/desktop-parity.yml` artifact 路径 | 测试架构 |
| P1 | 矩阵重复触发治理 | 已完成 | `feat/**` 不再 push 触发；同 commit 只保留 PR 一条矩阵 | `.github/workflows/desktop-parity.yml` | CI |
| P0 | 公开站门归属 | 已完成 | `prove_public_site` 进 `gate.js`，不再靠 grandfather 名单；30/0 | `scripts/gate.js` / `scripts/prove_public_site.js` | 测试架构 |
| P0 | APK 测试依赖去外网 | 已完成 | 删除 `mockwebserver`，JDK `ServerSocket` 假桌面；250/250 | `TaskCommandUiWiringTest.kt` / `app/build.gradle.kts` | Android + 测试 |
| P0 | APK 繁体用例偶发红 | 待修 | 同 commit 连续 3 次 CI 必过，不靠重跑 | `EventStreamUiWiringTest.kt:170` | Android + 测试 |
| P0 | 矩阵 108 条旧红逐簇清 | 进行中 | 基线只许缩短；G-108/G-134/G-57 优先 | `scripts/matrix_known_red.json` | 测试架构 |
| P1 | 本地 Moon 版本要求文档化 | 待做 | README 或开发脚本明确要求 `0.1.20261207+` | D-016 | 文档 |
| P1 | 公众号内容恢复 | 冻结 | 用户给出可用标准后再开；`published_this_week=0` | `data/wechat-mp/` | 产品 |
| P2 | 非 DM 会话 `bot_id` 绑定 | 待做 | 非 DM 会话也有稳定身份，不靠标题回退 | D-014 | 内核 |

## 第 28 轮后的待办（结构化）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 对标稿走完对话闭环 | done | sess-fe5f6afc 确认 arch 后成稿→review 无 blocker→四图→cover→publish 进草稿箱；报告含 media_id | article `20261212-一张图看懂我们的-Agent-怎么跑完一件事`；media `…pZ4A_3r0ofAP`；人味 92；`harness/reports/2026-12-12-arch-article-loop.md` | 迭代负责人 |
| P0 | 草稿箱去重 | done | 《一个人的内容团队 OS》v1 与近稿只留终版；旧版 draft/delete | 终版 `…SHN0YbQ…`；删 v1+近稿；`wx.js drafts/draft-delete`；`harness/reports/2026-12-12-draft-dedup.md`；prove 90/0 | 迭代负责人 |
| P1 | 无人值守对话通道 | 待拍板 | 设备凭证登记后 /v1/turn 可替代 GUI 发消息；不自行造凭证 | `docs/adr/0008-remote-turn-auth-and-sandbox.md` | 人 + 内核 |
| P1 | decisions.md 归档约定 | done | 超 80 行时旧决定移入 archive 且指针可查；不改结论 | `harness/decisions-archive.md`（D-001~D-015）、主文件 79 行；`harness_audit` 47/0；第 45 轮 | Harness |
| P1 | 侧栏摘要口径回归 | done | 重启后侧栏不再出现 Host FFI 施工行；prove 绿；目检截图 | `hosts/shared/sidebar_summary.js`；`scripts/prove_sidebar_summary.js`；`harness/reports/2026-12-12-sidebar-summary.md`；shot `harness/reports/shots/2026-12-12-sidebar-summary.png` | 桌面 |
| P2 | wx.js card 子命令 | done | CLI 一条命令出四图并写回 meta.cards | `wx.js card --file`；`prove_wx_card_cli` 4/0；`2026-12-12-sim-wait-and-wx-card.md` | 工具 |
| P1 | sim_user waitTurn 挂死 | done | 长回合后 say 在数秒内返回；`done` 算空闲 | `scripts/sim_user.mjs` isTurnIdle；`prove_sim_user_wait` 4/0；smoke waited_ms≈4s | 工具 |
| P0 | 待发口径诚实（删箱不催发） | done | 标 `deleted_from_draft_box` 的稿不进 need_you / 不算待发 | `wechat_draft_box.js`；prove W-79b–e；ready 9→7；`2026-12-12-draft-box-honesty.md` | 产品 + Host |
| P1 | digest 回填消假 warn | done | 正文有「摘要：」则 review 无 digest_missing；不覆盖已有 meta | `ensureDigest`；W-19b–g；对标稿重审 warns=[]；`2026-12-12-digest-sync.md` | 产品 + Host |
| P0 | 内容工作台脊柱 | done | 主 CTA 进内容房；strip 人话 board + 打开成稿；无 media_id；不进内核 | `content_workbench.js`；`prove_content_workbench` 9/0；`2026-12-13-content-workbench.md`；shot | 产品 + Host |
| P0 | 人发交接（复制标题 + wx board） | done | strip「复制标题」；`wx board` 人话无 media_id；prove 12/0；机器立稿目标收口 | `publishHandoffTitle`；`wx.js board`；`prove_content_workbench` 12/0；`2026-12-13-publish-handoff.md`；shot | 产品 + Host |
| P0 | 人审发布 1 篇 + track | blocked | 公众号后台点发表；告标题后 `wx track --title` 回填 | `g-mxk88dxx`；`published_this_week` 0→≥1 | 人 + 产品 |
| P0 | 交接度量 + 选题卫生 | done | north_star `publish_handoff`；选题 5/5 挂稿；`wx find/track --title`；欢迎卡无 media_id | `2026-12-13-ops-handoff-hygiene.md`；prove ops 5/0 | 产品 + Host |
| P0 | WeChat Host deepen（六候选） | done | readiness/human_board/review 模块；双车道；删箱打标；list 红action | `GLOSSARY.md`；`prove_arch_deepen`；`2026-12-13-arch-deepen.md` | 产品 + Host |
| P0 | self_drive 待发时不立新稿 | done | 有草稿箱待发时不种「立下一篇」；跳过已挂 article_id 选题 | `self_drive_day.js`；`prove_self_drive_seed` 2/0 | Harness |

## 第 29 轮（产品定调后）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | D1 真发表一篇并回填 | 待做（要人点发表） | `published_this_week` 0→1；reading 样本 ≥1 | `harness/reports/north-star-latest.md` | 人 + 迭代负责人 |
| P0 | 图必须跟稿 | 已修待验（host_ffi 未提交） | 新稿 publish 回执 `cards=4`；无 id 渲图返回 `card_not_filed` | `hosts/shared/host_ffi.js` | 桌面 |
| P0 | 4 条红门禁收口 | 待做 | gate 47/47；不留半截通道 | `prove_copy_contract` / `prove_runtime_parity` / `prove_room_relay` / `prove_stage_artifact_contract` | 桌面 + 内核 |
| P1 | 三屏收口（今天/稿子/草稿箱） | 待做 | 首屏入口 ≤3；稿子屏四图与审稿原文同屏 | `docs/product/one-pager.md` | 桌面 |
| P1 | 3 个陌生人各发一篇 | 待做 | 3/3 在 30 分钟内拿到可发稿；卡点有复现步骤 | 用户访谈记录 | 产品 |

## 第 30 轮（运营回路：历史 → 诊断 → 计划）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 历史 → 诊断 → 计划 三步可调用 | done | `wechat_mp action=history/insight/plan` 与 `wx.js history/insight/plan` 均可用；诊断数能与样本逐一对账 | `hosts/shared/wechat_insight.js`（工作区）；`scripts/prove_wx_insight.js` 15/0；`docs/product/ops-loop.md` | 产品 + 内核 |
| P0 | 未认证号的历史入口 | done | 接口返回 48001 时如实报错并给导入兜底；导入不冲掉已有历史 | `prove_wx_insight` B1/B2；真账号 `wx.js history` 回 48001 | Host |
| P0 | LLM 参数面板「点保存没反应」 | done | 四个管道方法有服务端实现；写方法白名单登记；parity 绿 | `hosts/shared/runtime_server.js`（工作区）；`prove_runtime_parity` 15/0；`prove_runtime_server` 293/0 | 桌面 |
| P1 | SF-04 红是门禁解析错 | done | 按真实语义还原种子文案；交接尾巴只许一份 | `scripts/prove_stage_artifact_contract.js` 109/0 | Harness |
| P0 | `prove_copy_contract` 收口 | 待做 | 10 处硬编码中文 + 5 处拼句改走三语字典；表单 label/placeholder 挂 `data-i18n` | `hosts/desktop/index.html`；`prove_copy_contract` | 桌面 |
| P0 | `prove_room_relay` 收口 | 待做 | deliverable 通知只出现一份（C 判据绿） | `hosts/desktop/room_orchestrator.js`；`prove_room_relay` | 桌面 + Host |
| P0 | 把工作区里的 hosts/ + .mbt 改动入库 | 待拍板 | `wechat_insight.js`、`host_ffi` 三护栏、`preload` 两映射、schema 三动作进版本库 | `git status` 中 hosts/、cmd/ | 人（边界） |
| P0 | D1 真发表一篇并回填 | 待做（要人点发表） | `published_this_week` 0→1；reading 样本 ≥1；`insight` 从「0 篇」变成有数 | `harness/reports/north-star-latest.md` | 人 + 迭代负责人 |
| P1 | 三屏收口（今天/稿子/草稿箱） | 待做 | 首屏一条 CTA；稿子屏四图与审稿原文同屏 | `docs/product/one-pager.md` | 桌面 |
| P2 | 「今天」屏直接露出 insight 三行 | 待做 | 首屏能看到「等发表 N / 没配图 M / 标题告警 K」，不用问模型 | `docs/product/ops-loop.md` §七 | 桌面 |
| P2 | 发布 48 小时自动催回填 | 待做 | 到期未回填的稿在「草稿箱」屏标红，并给一条 `track` 命令 | `wechat_pipeline` metrics | Host |

## 第 31 轮（门禁清零）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | `prove_copy_contract` 收口 | done | 新增 26 键 × 3 语言；静态表单挂 data-i18n；渲染器 0 处硬编码中文 | `hosts/desktop/index.html`（工作区）；prove 15/0 | 桌面 |
| P0 | `prove_room_relay` 收口 | done | 阶段闸系统行不再复述产物；无空白系统行 | `hosts/desktop/product_surface.js`（工作区）；prove 30/0 | 桌面 + Host |
| P0 | gate 全绿 | done | `gate --all` 48/48 | 28.9s 全跑日志见本轮 log | Harness |
| P0 | **修复入库（hosts/ + cmd/）** | 待拍板（最急） | 干净 clone 上 `gate --all` 仍 48/48；不夹带 data/ | `git status` 中 hosts/、cmd/ | 人（边界） |
| P0 | D1 真发表一篇并回填 | 待做（要人点发表） | `published_this_week` 0→1；`insight` 出现阅读样本 | `harness/reports/north-star-latest.md` | 人 + 迭代负责人 |
| P1 | 三屏收口 + 首屏露出 insight 三行 | 待做 | 首屏一条 CTA；「等发表 N / 没配图 M / 标题告警 K」不用问模型 | `docs/product/one-pager.md`、`docs/product/ops-loop.md` | 桌面 |

## 第 33 轮（工具结果可见性）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 工具结果白名单债（模型看不到新字段） | done | `insight` 在真对话里返回 history/reads/formats/local/notes/text 全量 | `hosts/shared/agent_loop_product_wire.js`；`scripts/prove_wechat_tool_payload.js` 23/0 | Host |
| P0 | `action` 回填 | done | 三分支返回 `action:"history\|insight\|plan"`，不再是空串 | `hosts/shared/host_ffi.js`；prove B1/B2 | Host |
| P0 | 门禁覆盖「新字段静默丢失」 | done | 未知字段/数组/密钥/裁剪/交付/失败详情 6 类判据全绿 | `scripts/gate.js` 49/49 | Harness |
| P1 | 真对话跑 `plan` | 待做 | 对话里回出选题依据（含真实数字），不是空壳 | 应用内对话记录 | 迭代负责人 |
| P1 | 5 篇裸稿补结构图 | 待做 | `insight.local.waiting_without_cards` 5→0；每篇 `meta.cards` 有真实文件 | `data/wechat-mp/articles/*/meta.json` | 内容 + Host |
| P1 | D1 真发表一篇并回填 | 待拍板（要人点发表） | `published_this_week` 0→1；insight 出现阅读样本 | `harness/reports/north-star-latest.md` | 人 + 迭代负责人 |
| P2 | 「今天」屏露出 insight 三行 | 待做 | 首屏可见「等发表 9 / 没配图 5 / 标题告警 2」 | `docs/product/ops-loop.md` §七 | 桌面 |
| P2 | 历史数据导入路径 | 待拍板 | 用户导出后台表 → `wx.js history --import` → insight 有阅读中位数 | `data/wechat-mp/history.json` | 人（导出）+ Host |

## 第 34 轮（对话与 UI 体验）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | L2 卡片同一句说两遍 | done | `you_do` 与 `noise_line` 各说一件事；U6c 判据绿 | `wechat_human_board.js`、`index.html`；prove 12/0 | 桌面 + Host |
| P0 | 「在箱 6」与「等发表 9」口径打架 | done | 卡片改说「另有 N 篇已就绪」，不再与 insight 的 9 并排矛盾 | 真界面截图 | 桌面 |
| P0 | 进度「3/1」 | done | index ≤ total（GP-97b） | `progress_protocol.js`；prove_gp96 33/0 | 桌面 |
| P0 | 收工后仍显示「模型正在回复」 | done | 完成态说「这一步已经做完 · ✓N」并自动退场（含丢帧兜底） | `index.html`；progDone 三语 | 桌面 |
| P0 | 六步竖列灰字 | done | 收成一条横向进度带，收工同退场 | `index.html` + `ui_components.css`；截图 | 桌面 |
| P0 | 门禁自身不可靠（PATH 顺序 / stub 泄漏 / 未登记） | done | `run_moon_turn` PATH 末尾兜底；stub 必杀；gp96 进 `gate --all` | `gate --all` 50/50 | Harness |
| P1 | 输入框 placeholder 与实际 Bot 不符 | 待做 | 「公号主理人」会话里不再写「给 Bit Bot 发消息…」 | `index.html` | 桌面 |
| P1 | 5 篇裸稿补结构图 | 待做 | `waiting_without_cards` 5→0 | `data/wechat-mp/articles/*/meta.json` | 内容 + Host |
| P1 | 真发表一篇并回填 | 待拍板（要人点发表） | `published_this_week` 0→1 | north-star 报告 | 人 + 迭代负责人 |
| P2 | 「今天」屏露出三行事实 | 待做 | 首屏可见「等发表 9 / 没配图 5 / 标题告警 2」 | `docs/product/ops-loop.md` | 桌面 |

## 第 34 轮（真对话推稿 + 体验修复）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 对话推完一篇到待发 | done | state.history topic→draft→review→design→publish 五段齐；thumb_media_id 非空；cards 归档 | `data/wechat-mp/articles/20261213-为什么我的稿子进了草稿箱-却一张图都没有/` | 迭代负责人 |
| P0 | 列表页摘要坏句 | done | 摘要整句、无前导空格、不拿小标题当正文、句末收口 | `hosts/shared/wechat_pipeline.js` autoDigest；prove W-35…W-39 | Host |
| P0 | 进度条收工不退场 | done | 迟到帧不再点亮「这一步已经做完 ✓ N」 | `hosts/desktop/index.html`；prove_gp96 35/0 | 桌面 |
| P1 | 审稿只 warn 时自动收口 | 待做 | 标题无结果词/缺摘要 → Bot 直接改完再发布，不再问人 | `wechat_pipeline.reviewArticle` + prompt | Host + Skill |
| P1 | 5 篇裸稿补 arch 图 | 待做 | `waiting_without_cards` 5→0 | 各稿 `meta.cards` | 内容 + Host |
| P1 | D1 真发表一篇 | 待拍板（人点发表） | `published_this_week` 0→1；insight 出现阅读样本 | `harness/reports/north-star-latest.md` | 人 |
| P2 | 「今天」屏露出三行事实 | 待做 | 首屏可见 等发表/没配图/标题告警 | `docs/product/ops-loop.md` §七 | 桌面 |

## 第 35 轮（体裁：图卡体）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 体裁 form（card/essay）进审稿 | done | card 体 94 字 + 1 图 → ok=true、0 blocker 0 warn；essay 600 字门槛不变 | `hosts/shared/wechat_review.js`；prove W-47…W-53（113/0） | Host |
| P0 | 图卡体真产出一篇 | done | 正文 ≤420 字、结尾问句、arch 图归档、摘要整句 | `data/wechat-mp/articles/20261213-草稿箱堆了-9-篇-5-篇是裸稿/` | 迭代负责人 |
| P0 | 内核 schema 支持 form | done | `wechat_mp.new` 可传 form；moon test 460/460 | `cmd/desktop_turn/agent_loop_product_tools.mbt` | 内核 |
| P1 | plan 直接给 arch spec 雏形 | 待做 | plan 的每条选题带 `card_spec`（6 行主流程 + 断点/代价），Bot 不用现编 | `wechat_insight.planNext` | Host |
| P1 | 图卡体的图与正文去重检查 | 待做 | 正文里出现图里的条目名 → warn「别复述图」 | `wechat_review` | Host |
| P1 | D1 真发表一篇 | 待拍板（人点发表） | `published_this_week` 0→1 | `harness/reports/north-star-latest.md` | 人 |
| P2 | 5 篇旧裸稿补图 | 待做 | `waiting_without_cards` 5→0 | 各稿 `meta.cards` | 内容 |

## 第 36 轮（对话正文排版）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 围栏消息不再整条降级 | done | 围栏段纯文本 + 来源标签；围栏外 h2/p/表格照常渲染；`applyLinkBodyTo(bodyEl, fenceText)` 消失 | `hosts/shared/message_view.js` `renderMixedInto`；`scripts/prove_chat_body_layout.js`（30/0） | Host |
| P0 | 正文排版（行宽/节奏/表格/quote） | done | `#log .msg .body.bb-md` 有 74ch 行宽、段落 12px、表格边框、quote 滚动；CSS 版本号已换 | `hosts/desktop/ui_chat.css`；prove W-82…W-89 | 桌面 |
| P0 | 两条渲染路径共用收尾 | done | 链接政策/代码装饰只有一份 `decorateRenderedBody` | `hosts/desktop/index.html` | 桌面 |
| P1 | 团队第 1 棒 3/3 失败根因 | 待做 | 定位是截断还是 provider 失败；缺交接时先重试一次再判死 | `data/desktop/tasks.json`（`room-mxlasw6h-g4z4f`，`missing_handoff`） | 迭代负责人 + Host |
| P1 | 围栏混排真机复现 | 待做 | 造一条带围栏的真实交付，截图确认 quote 块出现 | 需一次联网检索回合 | 迭代负责人 |
| P1 | plan 直接给 arch spec 雏形 | 待做 | plan 每条选题带 `card_spec`（6 行主流程 + 断点/代价） | `wechat_insight.planNext` | Host |
| P1 | 图卡体的图与正文去重检查 | 待做 | 正文出现图里的条目名 → warn「别复述图」 | `wechat_review` | Host |
| P1 | D1 真发表一篇 | 待拍板（人点发表） | `published_this_week` 0→1 | `harness/reports/north-star-latest.md` | 人 |
| P2 | 5 篇旧裸稿补图 | 待做 | `waiting_without_cards` 5→0 | 各稿 `meta.cards` | 内容 |

## 第 37 轮（公众号：数据进得来 + 待发看得清）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 后台导出表真能读进来 | done | .xlsx / GBK csv / TSV / UTF-8 csv 都能读；汇总行不进库；老 .xls 明确拒绝 | `hosts/shared/table_import.js`；`scripts/prove_wx_import.js`（21/0） | Host |
| P0 | 导入 → 诊断闭环 | done | 导入后 insight 出中位数/最好最差/发布间隔 | 临时库实测：3 篇、中位数 186、间隔 1 天 | Host |
| P0 | 丢进 imports/ 就认领 | done | `history` 先读 `data/wechat-mp/imports/` 最新表，没有才问接口 | `wechat_insight.syncOrImport`；prove W-99…W-99d | Host + 对话 |
| P0 | 草稿箱体检（只读） | done | 9 篇 → 可发 1 / 先修 7 / 无对照 1，每条带理由 | `node scripts/wx.js drafts --check`；`prove_wx_draft_audit.js`（15/0） | 迭代负责人 |
| P1 | 修那 7 篇（图/摘要/标题） | 待拍板（要写账号） | 4 篇补图 + 6 篇摘要改成整句 + 2 篇标题改成「谁+变成什么」 | `drafts --check` 输出 | 人点头 → Host |
| P1 | 人发第一篇 | 待拍板（人点发表） | `published_this_week` 0→1；48h 后能导出第一张表 | `harness/reports/north-star-latest.md` | 人 |
| P1 | 48h 后回填第一张表 | 待做（依赖上一条） | `history --import` 后 insight 有真实阅读样本 | `data/wechat-mp/imports/` | 迭代负责人 |
| P2 | drafts --check 接进对话 | 待做 | `wechat_mp action=drafts check=true` 可用（需改内核 schema 并重建） | `cmd/desktop_turn/agent_loop_product_tools.mbt` | 内核 + Host |
| P2 | 团队第 1 棒 missing_handoff 根因 | 待做 | 定位截断 vs provider 失败；缺交接先重试一次 | `data/desktop/tasks.json`（`room-mxlasw6h-g4z4f`） | 迭代负责人 |

## 第 38 轮（按参考图交付一篇）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 结构图 + 极短引导真产出一篇 | done | 1080×1760 结构图 + 182 字正文；review ok、0 blocker 0 warn；进草稿箱 | `data/wechat-mp/articles/20261213-一个人的内容团队-六步走到待发/` | 迭代负责人 |
| P1 | plan/new 直接产出 card_spec | 待做 | plan 的每条选题带 `card_spec`，Bot 不用手写 JSON | `wechat_insight.planNext` / `wechat_pipeline.newArticle` | Host |
| P1 | 标题首版就过闸 | 待做 | `new` 时按「数字/结果词」生成标题，不再靠事后改 | `wechat_review` title_not_result | Host + Skill |

## 第 39 轮（慢打磨）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 首屏改成「今天要你点几件」 | done | 空会话渲染真账（标题/怎么做/数量分档/示例句）；board 拿不到退回旧提示 | `hosts/desktop/surface.js` `paintToday`；截图 `/tmp/today2.png` | 迭代负责人 |
| P0 | 拍界面的卡尺 | done | 一条命令拍 1440×940 首屏 + console 错误 + boot_failed | `scripts/probe_surface_shot.mjs` | 迭代负责人 |
| P1 | 默认界面切到 surface | 待做（等点头） | 默认开 surface，`BITBOT_LEGACY=1` 回旧页；旧页不再新增入口 | `hosts/desktop/main.js:1790` | 迭代负责人 |
| P1 | 侧栏换「今天/稿件/数据」 | 待做 | 三个入口对应三页，Bot/群列表移出默认导航 | `surface.html` rail | 界面 |
| P2 | 卡片补「看正文」 | 待做 | 首屏能预览这篇文章的图和正文，不用跳后台 | `wx.article` | 界面 |

## 第 40 轮（角色卡）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 六张角色卡 + 校验器 + 门禁 | done | 8/8 步有主责；`team_roles --check` 0 问题；prove 12/0；gate 54/54 | `harness/team/`、`scripts/team_roles.js`、`scripts/prove_team_roles.js` | 迭代负责人 |
| P1 | 派单时自动带角色卡 | done | roomContext 带出 `role` + 四行短标准；认不出不硬套；prove 19/0 | `hosts/shared/team_roster.js`、`room_context.self_prompt` | 运行时 |
| P2 | 角色卡的度量接真数 | 待做 | 每张卡至少一条能从 `data/` 算出来的指标（打回率 / 出图成功率 / 进箱成功率） | `wx.js report` | 数据 |

| P1 | 打包后仍能读到角色卡 | done | 包内 6 张卡可读（`team_cards.json` 同源 bundle），无 bundle 时 0 张不编 | `hosts/shared/team_cards.json`、`prove_box_pack_list` B2–B5；第 44–45 轮 | 运行时 |

## 第 46 轮（工具链版本闸）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 脚本别再无条件把 `~/.moon/bin` 顶到 PATH 最前 | done | 24 个脚本接入 `moon_env.sh`；版本 < 门槛当场 exit 2 并打版本；prove 15/15；gate 58/58 | `scripts/moon_env.sh`、`scripts/prove_moon_env.js`、D-022 | 迭代负责人 |
| P0 | 迁移后用新脚本真打一次包、真开一次机 | done | `pack-box` 出 release 包（built_at 2026-12-13T07:13:36Z）；`/health` `/v1/status` 200 | `hosts/dist/box`、`/tmp/box-boot46.log` | 运行时 |
| P1 | 机器上没有合规 moon 时的「装哪一版」 | 待做（人装 SDK） | 新机器照 D-016 装 ≥0.1.20261207；或 `BITBOT_MOON` 指过去 | `scripts/moon_env.sh` 的错误提示 | 人 |
| P1 | 默认界面切到 surface | 待做（等点头） | 默认开 surface，`BITBOT_LEGACY=1` 回旧页 | `hosts/desktop/main.js` | 迭代负责人 |
| P1 | plan 直接给 arch spec 雏形 | 待做 | 每条选题带 `card_spec`（6 行主流程 + 断点/代价） | `wechat_insight.planNext` | Host |
| P1 | D1 真发表一篇 | 待拍板（人点发表） | `published_this_week` 0→1 | `harness/reports/north-star-latest.md` | 人 |
| P2 | 5 篇旧裸稿补图 | 待做 | `waiting_without_cards` 5→0 | 各稿 `meta.cards` | 内容 |

## 第 47 轮（出图前的 spec 闸）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 空壳 spec 不再渲成「成功」 | done | 空壳 `ok=false`/`code=spec_invalid`；不写 `meta.cards`、不留 png；报清缺哪几项 | `scripts/wx_card_spec.js`、`scripts/wx_cards.js`、`prove_wx_card_spec` V1/V7、D-023 | 迭代负责人 |
| P0 | 图上的字以正文为准（可机核） | done | `coverage` 报出正文没有的词并指向「改正文」；真卡例 11 词全中 | `wx_card_spec.coverage`、`wx.js card --draft`、prove V9 | 内容 + 迭代负责人 |
| P0 | `plan --spec` 每条题自带图骨架 | done | 每条 plan 有 `card_spec`（kind=arch、holes≥4），且骨架过不了闸 | `scripts/wx.js plan --spec`、prove V10 | Host |
| P1 | 三张真卡 spec 入库做回归基线 | done | `harness/evals/wechat/card-specs/*.json` 三份 0 error；28 字 chip 说明只 warn | `harness/evals/wechat/card-specs/`、prove V3 | 设计 |
| P1 | 静默截断（>8 步 / >3 chip）当错 | done | 超出行数判 `too_many`，不再悄悄丢第 9 步 | `wx_card_spec.validateArch`、prove V5 | 迭代负责人 |
| P1 | CTA 卡的 3 处措辞与正文不一致 | 只报不改 | goal「一条能跑完的链路」、出口「人点审稿/人点群发」正文里没有原话；要对齐得改正文并重审 | `prove_wx_card_spec` 的 INFO 行；D-019 | 人 + 内容 |
| P2 | `plan` 与北极星的「待发」口径不一致 | done（第 119 轮） | 统一到同一就绪谓词：insight 复用 `wechat_readiness.inspectArticle`，输出 ready/not_ready；文案区分可推箱与在稿未就绪 | `wechat_insight.local.ready/not_ready` 对齐 `north_star.js` readiness；prove 17/0 | 数据 |
| P2 | 出口连接词默认「或」，语义是「且」时要传 `out_join` | 待做 | 骨架按题给默认 `out_join`（两处点头=且） | `wx_card.archHtml`、`skeleton` | 设计 |
| P0 | 干净检出上 `wx.js` 加载不了（`wechat_draft_box`/`wechat_readiness` 从没提交） | blocked（等人允许 hosts/ 入库） | `git archive HEAD` 后 `node scripts/wx.js card` 能跑；`tracked_gaps.json` 清零 | `scripts/prove_tracked_tree.js`、`harness/tracked_gaps.json`、`/tmp/bb-head` 复现 | 人 + 迭代负责人 |
| P0 | HEAD 的 `wx_cards.js` 没有 `renderCardsFromSpec` 且无条件 `main()` | done | 有导出、`require.main === module` 守卫；`wx.js card` 不再一 require 就 exit 1 | `scripts/wx_cards.js` | 迭代负责人 |

## 第 48 轮（图账本）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 每张图留 spec 侧车，图上字可复核 | done | 出图即落 `X.spec.json`；审计能判「有 spec / 字相符 / 措辞不同 / 图字不符」四态 | `scripts/card_audit.js`、`scripts/wx_cards.js`、`prove_card_audit` C1–C3 | 迭代负责人 |
| P0 | 记录 ≠ 有图：悬挂要报出来 | done | 22 条记录 / 20 文件时报「悬挂 2」，不把记录数当图片数 | `harness/reports/2026-12-13-card-ledger.md`、prove C4 | 数据 |
| P0 | 审计只读，不许改 meta/图 | done | 审计前后 `data/` 树 sha1 一致 | `prove_card_audit` C6 | 迭代负责人 |
| P1 | 「措辞不同」与「图字不符」分两档 | done | 名首能在正文找到判 near（5 词/1 张），否则 miss（12 词/3 张）；不合并成一档 | `wx_card_spec.coverage`、prove C5 | 内容 + 迭代负责人 |
| P1 | 草稿箱检查顺手带出图账本 | done | `wx.js drafts --check` 末行报记录/文件/有 spec/遗留/悬挂/不符 | `scripts/wx.js` | Host |
| P1 | 3 张真卡 spec 回填成侧车 | done | 3 张 png 各有 spec，`source` 记 backfill 来源，过 spec 闸 | `data/…/cards/*.spec.json`（不入库）、`harness/evals/wechat/card-specs/` | 设计 |
| P1 | 遗留 17 张无 spec 的图 | 待做 | 本周要发的 8 篇里每张图都有 spec 或明确标「历史图」，`legacy` 归零或解释清楚 | `node scripts/wx.js cards` | 设计 + 内容 |
| P1 | 3 张图字不符（薄壳 8 词 / CTA 3 词 / 0 条 6 词） | 只报不改（D-019） | 要么改正文对齐并重审，要么接受现状并在报告里留档 | `harness/reports/2026-12-13-card-ledger.md` | 人 + 内容 |
| P2 | `plan` 与北极星「待发」口径不一 | 待做 | `plan` 12 篇 vs 北极星 7 篇：统一或各自写清 | `wechat_insight.local.waiting` vs `north_star.js` | 数据 |
| P2 | 出口连接词默认「或」（语义应为「且」） | 待做 | 骨架按题给默认 `out_join` | `wx_card.archHtml`、`skeleton` | 设计 |
| P0 | 干净检出上 `wx.js` 加载不了 | blocked（等人允许 hosts/ 入库） | `git archive HEAD` 后 `wx.js card` 能跑；`tracked_gaps.json` 清零 | `prove_tracked_tree`、`harness/tracked_gaps.json` | 人 + 迭代负责人 |

## 第 49 轮（图要进正文 / 后台口径）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 「能发」改按后台真字段判 | done | `publish_readiness` 只看正文字段；没凭证报 no_credentials 不装 ready | `scripts/publish_readiness.js`、`prove_publish_readiness` P1–P8 | 迭代负责人 |
| P0 | 图进正文（不只进 meta） | done | 7 篇后台正文有图、能发；`fit_first_card` 幂等、默认干跑、优先挑有 spec 的图 | `scripts/fit_first_card.js`、`harness/reports/2026-12-13-account-readiness.md` | 内容 + 迭代负责人 |
| P0 | 两个口径并列、以后台为准 | done | `drafts --check` 同时报本地/后台，差额点名「图只进了 meta」 | `scripts/wx.js`、prove P8c | Host |
| P1 | 摘要成句 | done（2 篇） | CTA 稿 40 字成句、9 篇稿摘要 ≥12 字 | `data/…/meta.json`、readiness 报告 | 内容 |
| P1 | 3 篇后台仍无图 | 待做 | 首篇《一个人的内容团队：6 步…》《2 次回滚后…》补图后带图；《Flash 升了…》补封面+摘要 | `node scripts/publish_readiness.js` | 设计 + 内容 |
| P1 | `20261212-一个人的内容团队-OS` 后台 media_id 失效 | 待修 | 本地 publish.json 与后台对账，重进草稿箱（避免重复） | 40007 记录、`wx.js publish` | 迭代负责人 |
| P1 | 同题两版收口 | 待人拍板（D-019 只报不改） | 留一篇发、另一篇并或删 | `wx.js dup --drafts` | 人 |
| P2 | 遗留 17 张无 spec 的图 | 待做 | 本周要发的每张图都有侧车或标历史图 | `wx.js cards` | 设计 |

## 第 50 轮后的待办（当前有效）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 摘要/标题门面闸 + 幽灵稿判据 | done | 五类摘要毛病、标题砍断、本机无源都判 needs_fix；提案只从正文取句；干跑不动盘 | `scripts/publish_readiness.js`、`prove_publish_readiness` 34/34、`docs/wechat-content/10-face.md`、`D-027` | 产品 + Harness |
| P0 | 修 3 篇机器摘要 | done | 后台 `draftList` 仍 10 篇、无重复副本；3 篇摘要成句；本地 `meta.digest` 同步 | `harness/reports/2026-12-13-face-line.md`；`node scripts/publish_readiness.js` 现 7 篇 ready | 产品 |
| P0 | 两篇无图补首图 | next | 各出一张内容相关的 arch 卡（过 spec 闸）→ 插首图 → review/design/publish；后台 ready 7→9 | `wx.js card --file`、`fit_first_card.js`；草稿箱《6 步从找题走到待发》《2 次回滚后…》 | 设计 + 产品 |
| P0 | 幽灵稿《Flash 升了…》 | blocked（等人） | 人决定删或补源；补源需先走通「后台稿 → 本机 draft.md/meta/publish」逆向导入 | 后台 media_id `q2WemHPXgiZ-XthM2xoHSJk6Oz3eFAScRrN6d_Hq4Wh14JQXTPWNfJvX-uaf5OLe`；本机无源 | 人 + 产品 |
| P1 | `autoDigest` 根因：挑中「数据来源」行 + 40 字硬截 | next | 生成摘要跳过数据来源行、按句末/括号边界收；单测覆盖截断在括号内 | `hosts/shared/wechat_pipeline.js`（超出提交边界，需扩边界或人拍板） | Harness |
| P1 | 同题两版收口 | blocked（等人） | 留 `ready` 那篇、另一篇并/删；箱内 10→9 | `drafts --check` duplicates 段；`D-019` 只报不删 | 人 + 产品 |
| P1 | 干净检出跑通 `wx.js` | blocked（等人） | `hosts/shared/wechat_draft_box.js`、`wechat_readiness.js` 入库后 `git archive HEAD` 可 require | `harness/tracked_gaps.json` 2 条 known | 人 + 运行时 |
| P2 | 北极星仍 0 篇发表 | blocked（人闸） | 人在后台点发表 1 篇并回填 `wx.js track` | `harness/reports/north-star-latest.md`（7 待发 / 0 已发） | 人 |

> 注：本文件上方的长表是历史轮次账本（第 1–27 轮），保留不动；判断以本节 + `auto-iterate-log.md` 最新一轮为准。

## 第 60 轮后的待办（当前有效）

| 优先级 | 任务 | 状态 | 验收标准 | 证据路径 | 负责人/角色 |
|---|---|---|---|---|---|
| P0 | 界面闭环：建单→开工→关单三步都在卡上点完 | done | 卡上「开工」「关单」真调用 `issue.claim/issue.close`；状态按五态显隐；已关收动作条 | `hosts/desktop/index.html`、`harness/reports/2026-12-13-ui-loop-in-app.md`、#50 | 产品 + 实现 |
| P0 | 卡内 `t` 被遮蔽致按钮点了没反应 | done | 文案走 `tr()`；门禁禁裸 `t("issueCard...` 且正反对照 | `prove_issue_desk` D39/D39b（85/0） | 实现 |
| P0 | 界面关单假红（61/64 vs shell 64/64） | done | runtime 与 gate 双侧剥 `BITBOT_`；污染环境下 `gate --all` 仍 64/64 | `prove_runtime_server` W-ENV（294/0） | 实现 + QA |
| P0 | 关单失败只说「没过」 | done | 卡上带出 out 末行、全文不被 tick 冲掉；三语带 `{why}` | `prove_issue_desk` D40/D40b | 实现 |
| P0 | `issue.open` 从界面发起慢到 60s+ | done | 真因两条：`ensureLabels` 11 次串行 label force（→ 只 list 一次补缺）+ 服务端 `spawnSync` 冻住事件循环（→ async spawn）。实测端到端 **2571ms**；慢动作期间 healthz 4ms；新增 `prove_runtime_async_issue` 14/0 | `harness/reports/2026-12-13-issue-open-latency.md`、`prove_runtime_async_issue`、`#52`（探针，已 not planned 关） | 实现 + 架构 |
| P0 | 隔离运行（`BITBOT_DATA_ROOT` 指到源码树外）时发消息只报 `moon exited 255` | next | 内核 cwd = `dirname(DATA_ROOT)`，隔离根里没有 `moon.mod`；要提前说人话「隔离运行跑不了内核回合，用仓库 data 或打包版内核」，并写进启动说明。**上一轮把它误判成「从 hosts/desktop 启动就失败」，真因是这条** | `/tmp/app4b.log`、`hosts/shared/run_moon_turn.js` `KERNEL_CWD` | 实现 |
| P1 | 失败原因结构化（门禁红 → 哪一条） | next | 卡上能点名「`prove_stage_artifact_contract` SD-01 红」，不是只有末行 | `issue_loop close` 输出解析 | 实现 |
| P0 | 需求台「弹层态」（整屏 / 抽屉 / 蒙层）全部退役 | done | 整仓无 `#issue-desk-layer` / `idk-*` / `issue-desk-frame`；`#agents` 内常驻 `#sb-issues`；点左轨在「需求／会话」间切 | `prove_issue_desk` D41/D41b/D41b2–D41f（91/0）、`harness/reports/2026-12-13-sidebar-issues-view.md`、`/tmp/sb-4-issues.png` | 产品 + 实现 |
| P1 | 需求台让位块被外部 `!important` 压住 | done | `yieldToIssues()` 写内联 `display:none!important`、切回 `removeProperty`；D41b2 正反对照 | `hosts/desktop/index.html`、`prove_issue_desk` D41b2 | 实现 |
| P1 | 已关单按 GitHub `state` 显示，不跟过期 label | done | `state=CLOSED` → 「已关」+ 标题变淡；`未关` 计数用 state 算 | `#45`（not planned 关、label 停在 `bot:building`） | 实现 |
| P0 | 需求列表只看在办的单（已关折叠） | done | 活单在前、已关折成 `已关 N 条`（默认收起、aria-expanded 同步）；状态靠左侧色条；空活单说人话；首次「读取中…」 | `prove_issue_desk` D42/D42b–D42e（96/0）、`harness/reports/2026-12-13-issue-list-density.md`、`/tmp/l-3-collapsed.png` | 产品 + 实现 |
| P2 | 列表里能否直接开工/关单 | hold | 只有复用 `issue.claim/close` 且卡上状态同步才做，否则不做 | — | 产品 |
| P1 | 行为级门禁：jsdom 里真点一次建单/开工 | next | 卡从输入态折成状态态、按钮真触发 RPC，静态断言退居其次 | 新 `prove_*_behavior.js` | QA |
| P2 | 北极星仍 0 篇发表 | blocked（人闸） | 人在后台点发表 1 篇并回填 `wx.js track` | `harness/reports/north-star-latest.md` | 人 |
| P1 | 需求台界面收尾：`‹` 出口 / 两种空态拆成两行 / 关单拒绝点名到门禁名 | done | 头部 `‹` 回会话（三语 `title`/`aria`）；`#sbi-empty` 与 `.sbi-none` 各「主行+说明」两行；角色 `max-width:42%`；`issue.close` rc=2 时 runtime 回 `codes`、界面去前缀点名到门禁名 | `prove_issue_desk` 98/0（D40 改写 + D40c）、`prove_copy_contract` 15/0（新增 4 键三语）、`gate --all` 65/65、`harness/reports/2026-12-13-issue-desk-polish.md`、`/tmp/ui-5-issues.png`、`/tmp/ui-6-expanded.png`、`D-039`/`D-040`；第 65 轮 | 产品 + 实现 |
| P0 | 输入卡「先发这一篇」工作条把写作区压成一行（143px） | done | 条高 ≤80px（实测 70px）；按钮不拼标题、旁注进 title、动作竖排；`prove_content_workbench` S3 | `hosts/desktop/ui_components.css`、`hosts/desktop/index.html`、`/tmp/m8.png`；第 66 轮 | 产品 + 实现 |
| P0 | 侧栏头被错误码压成竖排、空态整片空白 | done | 头部一行到底（`.sbi-head` nowrap + `sbi-count` 省略号）；错误码说人话、原文进 title；空态两行有静态中文；`prove_issue_desk` D44/D44b | `/tmp/m5-sidebar.png`、`harness/reports/2026-12-13-composer-strip-density.md`；第 66 轮 | 实现 |
| P1 | `#to-bottom` 已滚到底仍显示、曾压在「未配置 key」提示上 | next | 滚动到底即 `hidden=true`（现为 false）；位置固定在输入卡右上角外侧（已做） | `hosts/desktop/ui_ref_shell.css`、真机 m8 | 实现 |
| P1 | 工作条只有「复制 · 发这一篇」，没有「复制正文」 | next | 主键旁给「复制正文」，复制的是 `wx.article` 的 draft/html 正文；无正文时置灰并说明 | `hosts/desktop/index.html`、`scripts/wx.js article` | 产品 + 实现 |
| P2 | 「未收齐（部分完成）」是裸文本，与「收齐 0/1」胶囊无层级 | next | 并进同一行状态说明（胶囊右侧灰字），不再单独一段 | 群协作汇总渲染 | 实现 |
| P0 | 输入卡主键「复制 · 发这一篇」只复制标题，人拿不到正文 | done | 主进程读 article.html+draft.md、`clipboard.write({text,html})` 双格式；正文不回渲染端；按钮改「复制正文/复制标题/打开成稿」，条高仍 70px；`prove_content_workbench` S4 | `/tmp/c9.png`、`pbcopy`/`osascript` 验证、`harness/reports/2026-12-13-copy-article-body.md`；第 67 轮 | 产品 + 实现 |
| P0 | `wx.article(id)` 经 runtime 恒 `article_id_required`、正文变 `[object Object]` | done | runtime `pipeline.get/advance/override` 归一裸 id；`prove_content_workbench` S5 钉三处 | `hosts/shared/runtime_server.js`；第 67 轮 | 实现 |
| P1 | 渲染端 `navigator.clipboard.write` 非手势时 `Write permission denied` | done | 复制走主进程 `clipboard.write`，渲染端只在浏览器版兜底 | `hosts/desktop/main.js`；第 67 轮 | 实现 |
| P1 | 拿这篇真走一遍「复制正文→后台粘贴→发表」，把「人只点一次」验到系统外 | next | 后台粘贴后段落/字号/图片位置不丢；发表后回填 `wx.js track`，北极星已发 0→1 | `data/wechat-mp/articles/20261213-一个人的内容团队-六步走到待发` | 人 + 产品 |
| P0 | 一次失败在群里被写成四层、同一句原因读三遍 | done | 红卡标题人话；向前吸收升级卡与「回复失败」行；汇总卡已点名成员不复述、全红不画接力链；`prove_agency_qa_verdict` 7/0（含机器腔负向 + 吸收顺序） | `/tmp/f2.png`、`/tmp/f4.png`、`harness/reports/2026-12-13-room-failure-merge.md`；第 68 轮 | 产品 + 实现 |
| P1 | 侧栏成员行副标题等于名字（「情报侦察员 / 情报侦察员」） | next | 副标题换成角色一句话职责或最近一次产出，不再重复名字 | `hosts/desktop/index.html` 成员列表渲染 | 设计 + 实现 |
| P1 | 群聊「下一步」条与红卡仍各留一句「没跑通」 | next | 下一步条只留动作（回复 / 去指挥台），失败事实只在红卡出现一次 | 群聊底部 next-step bar | 实现 |
| P0 | 侧栏第二行是名字本身或 `ListMachines: 3 registered…` 回执 | done | 删 `ui_v16.css` 5122 反向覆盖（样式只留一套）；`job` 等于名字时回退 `description`；`prove_sidebar_summary` R1/R2 | `/tmp/g2.png`、`harness/reports/2026-12-13-sidebar-role-and-probe.md`；第 69 轮 | 设计 + 实现 |
| P0 | 探活回合 `ListMachines` 被落库，DM 整屏英文回执（24/24、40/60 条） | done | runtime 落库补 `skipStore`（IPC 早有的口径）；界面按「user + 紧随回执」整串跳过、全跳空回落欢迎态；`prove_sidebar_summary` P1/P2 | `/tmp/g5-dm.png`、`/tmp/g5-bitbot.png`；第 69 轮 | 实现 |
| P1 | 空 DM 显示 Bit Bot 的全局欢迎语（「晚上好，我是 Bit Bot。」） | next | 空 Bot DM 显示按 Bot 定制的空态（头像 + 名字 + 一句职责 + 一个可点的起步动作） | `hosts/desktop/index.html` `welcomeMarkup()` | 设计 + 实现 |
| P1 | `sessions.json` 里的探活脏行仍在盘上 | next | 一次性清理脚本（只删 `ListMachines` 回合三连），跑前备份，跑后报删除条数 | `data/desktop/sessions.json` | 实现 + 人确认 |
| P1 | 空 DM 显示 Bit Bot 的全局欢迎语（「晚上好，我是 Bit Bot。」） | done | `dmEmptyMarkup` 按「X · DM」回查 bots：头像 + 名字 + 职责 + 按职责生成的起头；只填框不发；取不到回落 welcome；placeholder 跟会话；`prove_sidebar_summary` D1–D5（17/0） | `/tmp/i1.png`、`/tmp/i2.png`、`harness/reports/2026-12-13-dm-empty-state.md`；第 70 轮 | 设计 + 实现 |
| P1 | 会话对象没有 `bot_id`，DM 相关展示全靠标题解析名字 | next | `sessions.create` 落 `bot_id`；空态/placeholder/头像都读 id，标题只作显示 | `hosts/desktop/main.js` sessions、`product_surface.js` | 实现 |
| P1 | `sessions.json` 里的探活脏行仍在盘上（只在渲染层跳过） | next | 一次性清理脚本（只删 `ListMachines` 回合三连），跑前备份，跑后报删除条数 | `data/desktop/sessions.json` | 实现 + 人确认 |
| P1 | `#welcome-card` 不居中（`margin-left:30px` + 定宽 845，贴左 30，右侧空 85） | done | `margin:0 auto; width:auto; max-width:100%`（两处）+ `.w-greeting` margin 归零；真机待补非 DM 空会话复验 | `hosts/desktop/ui_v16.css`；第 71 轮 | 实现 |
| P0 | 侧栏两个视图顶部高度与列表左缘三处参差（44 vs 80；title 77 / 空态 76 / 折叠行 53） | done | `.sbi-head` 80px、图标按钮 28×28、计数胶囊、空态与折叠行左缘 63；`prove_sidebar_summary` D9 | `/tmp/j29-issues.png`、`harness/reports/2026-12-13-issues-main-pane.md`；第 71 轮 | 设计 + 实现 |
| P0 | 点「需求台」只换左栏，右侧还挂着上一个会话的私聊空态 | done | 新增 `#issues-main`（标题 + 流转说明 + 在办列表 + 空态）；`setView()` 内联 `!important` 让位 `#log/#composer/#v16-sub/#cfg-strip/#to-bottom` 并还原；pill 改「需求台」；`prove_sidebar_summary` D10–D12 | `/tmp/j29-issues.png`、`/tmp/j30-back.png`；第 71 轮 | 产品 + 实现 |
| P1 | 私聊 placeholder 被 `wavegLangApply` 末尾第二处写入盖回「给 Bit Bot 发消息…」 | done | 两处都按 `__dmWho`；真机切 en/zh 三轮仍为「给 情报侦察员 发消息…」；`prove_sidebar_summary` D6 | `hosts/desktop/index.html`；第 71 轮 | 实现 |
| P1 | 头部第二行写成「情报侦察员 · 本机运行」（job 等于名字） | done | `job === name` 时退 `description`；真机 sub 为真职责；D7 | `hosts/desktop/ui_v16.js`；第 71 轮 | 设计 + 实现 |
| P2 | 私聊空态顶在上半区（下留 400+ 空白） | done | `#log:has(> #dm-empty){justify-content:center}`；真机 gapUp 209 / gapDown 237；D8 | `/tmp/j25-dm.png`；第 71 轮 | 实现 |
| P1 | 需求视图的 pill 仍是 Bot 绿底 + `☰`，语义不贴 | next | 需求视图给 pill 中性底（或用 ink 图标），与 Bot 身份态区分 | `hosts/desktop/index.html` `setView()`、`ui_v16.css` `#bot-pill` | 设计 |
| P2 | 左栏空态与主区空态文案重复 | next | 窄栏只留一句「没有在办的需求」，动作说明只在主区 | `.sbi-empty` 渲染 | 产品 |
| P2 | 主区列表缺「已关」折叠（侧栏有「已关 N 条」） | next | 主区尾部加同口径折叠行，计数与侧栏一致 | `renderMain()` | 实现 |
| P0 | 需求台只有「在办列表 + 空态」，在办 0 条时闭环在界面上看不见 | done | `packIssue` 补 `created_at/closed_at/body/timeline`；`timelineOf()` 纯函数；主区 `#im-detail` 就地展开历程（时间轴 + 四色段点 + commit）；点行开历程、详情时标题让位；`prove_sidebar_summary` D12–D16（28/0） | `/tmp/k6-detail50.png`、`/tmp/k7-back.png`、`harness/reports/2026-12-13-issue-timeline.md`；第 72 轮 | 产品 + 实现 |
| P1 | 主区没有「已关」折叠，15 条历史单只能去侧栏看 | done | 「15 条已关 ▾」+ 展开 15 行（`is-closed` 降透明度）；真机展开 15 行 | `/tmp/k7-back.png`；第 72 轮 | 实现 |
| P1 | 详情里的外部跳转直连 `window.bitbot.shell.openExternal`，`prove_runtime_parity` 红 | done | 改走归壳 `window.bitbot.openExternal`；D41d 口径改成「三处都归壳、无直连」 | `scripts/prove_issue_desk.js`、`scripts/prove_runtime_parity.js` 15/0；第 72 轮 | 实现 |
| P2 | 需求视图 pill 借 Bot 绿底 | done | `body.v16-issues-view #bot-pill .bot-pill-avatar` 改 `--chip` 中性底 | `/tmp/k6-detail50.png`；第 72 轮 | 设计 |
| P1 | 历经第一段 head 是整条需求标题（70 字），与列表标题重复 | done | 接单计划段改短标签「接单 · 类型 feature」，原文进 `full` 悬停看 | `scripts/issue_loop.js` `timelineOf`；`prove_sidebar_summary` D19 | 产品 |
| P2 | 侧栏「已关 15 条」与主区「15 条已关」文案不一致 | done | 两处共用 `sbiClosedN`，删自造 `imClosedAll` | `prove_sidebar_summary` D18 | 实现 |
| P2 | 在办为 0 时主区先给空态再说已关 | done | 空态只在从未建单时出现；无在办给「最近关掉的 5 条」，展开不重复渲染 | `prove_sidebar_summary` D17；`/tmp/n6-list.png` | 产品 |
| P2 | 详情元信息与历程连成一片，缺分隔 | next | 元信息与「历程」标题间加一条 1px 淡线（不引入新色） | `hosts/desktop/index.html` `.im-detail` | 设计 |
| P3 | 在办 > 0 时主区顶部没有计数 | next | 主区标题右侧补「在办 N 条」胶囊，与侧栏 pill 同源 | `renderMain()` | 实现 |
| P1 | 北极星「待发 → 人审批 → 已发」仍差一步人操作 | next | 拿一篇真稿走完「复制正文 → 后台粘贴 → 发表」，记录卡点 | `harness/reports/` | 人 + 产品 |
| P2 | 详情元信息与历程连成一片，缺分隔 | done | `.im-dsep` 1px（`--line` 色，不引新色）；元信息分隔点改 `span + span::before`，删 `metaN` 死变量；真机 y=251 | `prove_sidebar_summary` D20；`/tmp/p74-detail50b.png`；第 74 轮 | 设计 |
| P1 | 卡片先读编号再读需求；长标题把卡片撑成两三种高 | done | `imRowOf` 标题先入；`.im-ti` clamp 2 行；padding 11/14、行距 6；已关只降标题色不整体降透明 | `prove_sidebar_summary` D20；`/tmp/p74-desk4.png`；第 74 轮 | 产品 + 实现 |
| P2 | 主区顶部四层小字，第三层与侧栏「在办的需求为 0」重复 | done | `.im-none` 收成一行分组标签「在办 0 条 · 最近关掉的 5 条」；主区上留白 56→34 与侧栏首行齐平 | `prove_sidebar_summary` D20；第 74 轮 | 设计 |
| P2 | 主区折叠按钮写「已关 15 条」像计数，不像能点 | done | 无在办时按钮改 `imExpandAll`「展开全部 N 条」，侧栏保留「已关 N 条 ▾」；D18 口径改为「按钮说动作、标签说计数」 | `prove_sidebar_summary` D18；第 74 轮 | 产品 |
| P3 | 在办 > 0 时主区顶部没有计数 | next | 主区标题右侧补「在办 N 条」胶囊，与侧栏 pill 同源 | `renderMain()` | 实现 |
| P2 | 详情标题长句在 760 宽里断行生硬 | next | 标题 18px 或容器放宽到 800，再判一次 | `.im-dt` / `.im-inner` | 设计 |
| P1 | 北极星「待发 → 人审批 → 已发」仍差一步人操作 | next | 13 篇全部 publish、正文与 mmbiz 图齐备；需在登录后台的窗口里点一次发表并记录卡点 | `harness/reports/` | 人 + 产品 |
| P1 | 在办 > 0 时主区没有「在办 N 条」计数，要看几条得数卡片 | done | 标题右侧胶囊取 `openList.length`；0 条 `hidden`+`display:none` 不占位；真机「在办 1 条」61px | `prove_sidebar_summary` D21；`/tmp/p75-open2.png`；第 75 轮 | 实现 |
| P2 | 侧栏行第三列角色串被截成「产品 · 架构 · 实现 …」 | done | 去掉 `.sbi-role`，侧栏只留需求 / #N + 状态；分工挂详情元信息「分工」 | `prove_sidebar_summary` D22；第 75 轮 | 设计 |
| P2 | 详情正文把 `**类型**`、`## 要什么` 摆成源码 | done | `imMdInto` 只认小标题/列表/粗体/行内码，只造节点不用 innerHTML | `prove_sidebar_summary` D23；`/tmp/p75-detail53b.png`；第 75 轮 | 实现 |
| P2 | 详情长标题硬断、末行剩一两个词 | done | `.im-dt` 加 `text-wrap: balance`；49 字 696 宽 684/198 → 432/450 | `prove_sidebar_summary` D22；第 75 轮 | 设计 |
| P2 | 侧栏行距与主区卡片 padding 两套 | next | 侧栏行 8/8/5 与主区 11/14 对齐，先量再改 | `hosts/desktop/index.html` `.sbi-row` | 设计 |
| P1 | 北极星「待发 → 人审批 → 已发」仍差一步人操作 | next | 13 篇 publish、正文与 mmbiz 图齐备；需在登录后台的窗口里点一次发表并记录卡点 | `harness/reports/` | 人 + 产品 |
| P0 | 人发完没有地方告诉 Bot 已发，只能回终端跑 track | done | `attestPublished` 只认待发稿、落 `manual-*` + `attested` 并进 track，三种拒绝不动文件；`wechat.pipeline.attest` 写方法 + 岔路口 + 主进程落回口；工作条 L2 第三颗次键「我已在后台发表」；`prove_content_workbench` A1–A12（27/0） | `harness/reports/2026-12-14-publish-attest.md`、`/tmp/p76-strip4.png`；第 76 轮 | 产品 + 实现 |
| P2 | 工作条次键均分宽度，七字标签断成两行、比旁边高 7px | done | 次键 `flex:0 0 auto` + `white-space:nowrap`；真机四键 `25/27/27/27` 高、单行不溢出 | `hosts/desktop/ui_components.css`；第 76 轮 | 设计 |
| P2 | attest 的账和微信回执在详情里说同一句话 | done | 带 `attested.by` 的稿写「人确认已在后台发出」，别的一律保留「微信侧已发出」 | `prove_content_workbench` A5；第 76 轮 | 产品 |
| P1 | 记完账工作条进不了 L3（strip 没有 north 入参） | next | 补 `north.published_this_week` 或直接数 `board.done`，L3「价值回填」要能真的点亮 | `hosts/desktop/index.html` `refreshWorkbenchStrip` | 实现 |
| P0 | 真机上还没有一次成功的 attest 读数 | next | 等人在后台发一篇后点一次，记录 `publish_id` / 北极星已发 +1 | `harness/reports/` | 人 + 产品 |
| P2 | 在办 0 时侧栏仍挂「0 未关」胶囊，与主区「0 条不占位」自相矛盾 | next | 0 条时 `hidden`，>0 时文案统一成「N 在办」 | `#sbi-count` / `render()` | 设计 |
| P2 | 侧栏空态两句、与主区分组标签重复 | next | 窄栏只留「在办的需求为 0」，动作说明只在主区 | `.sbi-none` / `sbiNoneOpen` | 设计 |
| P2 | 侧栏行距与主区卡片 padding 两套 | next | 侧栏行 8/8/8/5 与主区 11/14 对齐，先量再改 | `.sbi-row` / `.im-row` | 设计 |
| P0 | 记完账工作条进不了 L3（strip 没有 north 入参） | done | `statusBoard()` 自带 `north{published_this_week,reads_n,latest_published}`，`feltLoopView` 回落 `board.north`；`prove_content_workbench` B1–B3、`prove_felt_loop` F11 | `harness/reports/2026-12-14-reads-backfill.md`；第 77 轮 | 实现 |
| P0 | 「已发」被当成「已回填」说（无样本也说本周已有回填） | done | L3 拆「已发出待回填 / 价值回填」；`reads=0` 时写「还差一次阅读回填」并给「看阅读数」这一步 | `prove_content_workbench` B4；`prove_felt_loop` F12；`/tmp/p77-final1.png` | 产品 |
| P0 | 阅读数只有终端/脚本入口，人发完没有任何地方填 | done | 条子就地一栏「阅读数 + 记下」走 `wx.metrics`→`wechat.pipeline.metrics`，回车即提交；运行时未起如实回 unavailable | `prove_content_workbench` B6/B8–B13；真机 320 落 `metrics.json` | 产品 + 实现 |
| P1 | 本周发过一篇后环到 L3，箱里剩下的稿再没有记账入口 | done | attest 可见条件从 `level===2` 改为 `copy.canAttest`（有稿在草稿箱）；条子指向下一篇 | `prove_content_workbench` B15/B16；真机 attest 106×27 复现 | 实现 |
| P2 | 条子里的输入框被通用 `input` 拉满 424px，「记下」被顶到最右 | done | `.wb-read` 加 `flex:0 0 auto` + 76×26；`#wb-read-save` 黑底、hover 不跳蓝 | `/tmp/p77-zoom.png`；第 77 轮 | 设计 |
| P1 | 条子只说「有阅读样本」不说「阅读多少」 | next | L3 带本周这篇的实际阅读数（取 `metrics` 最新样本），说「本周闭环 1 篇，阅读 320」 | `hosts/shared/wechat_human_board.js` | 产品 |
| P2 | 临时数据根只拷 `wechat-mp` 时侧栏「还没有群组」，内容群进不去 | done | 复验配方补一条：`desktop/rooms.json` 一起拷；已写进报告「坑」 | `harness/reports/2026-12-14-reads-backfill.md` | 实现 |
| P0 | 生产数据仍「待发 8 / 已发 0」，真机上没有一次成功 attest | next | 人真在后台发一篇 → 点「我已在后台发表」→ 回填阅读数，记录 `publish_id` 与北极星已发 +1 | `harness/reports/` | 人 + 产品 |
| P2 | 在办 0 时侧栏仍挂「0 未关」胶囊 / 空态两句重复 / 行距两套 | next | 三处一次改完：0 条 `hidden`、空态只留主行、侧栏行距对齐主区 11/14 | `#sbi-count` / `.sbi-none` / `.sbi-row` | 设计 |
| P1 | 需求台顶栏画的是「背后开着的群」，左栏和主区已经是需求台 | done | `syncIdentity` 算 `inIssues` 藏 `#v16-room-title`、`syncRoom` 收「协作与产物/分享」、`setView` 切视图请 `__v16SyncIdentity` 重算；胶囊名字在需求视图单独放开 | `prove_sidebar_summary` D27；真机三态 `群名 / ☰ 需求台 / 群名`；第 78 轮 | 设计 + 实现 |
| P2 | 在办 0 时侧栏仍挂「0 未关」胶囊 | done | 0 条时 `count.textContent=""`（`:empty` 隐藏），>0 才写「{open} 在办」（三语） | `prove_sidebar_summary` D24；真机 `display:none`；第 78 轮 | 设计 |
| P2 | 侧栏空态两句、与主区动作说明重复 | done | 删 `sbiNoneOpen`（三语），窄栏只留「在办的需求为 0」；实测 82 → 40 高 | `prove_sidebar_summary` D25 / `prove_issue_desk` D42d；第 78 轮 | 设计 |
| P2 | 侧栏行距 8/8/5 与主区卡片 11/14 两套 | done | `.sbi-row` 上下 10 + 行间 6、`.sbi-t` 1.55、`.sbi-m` 5；左缘保持 16（颜色条 3 不算进文字），三处实测 63/63/63 | `prove_sidebar_summary` D26；第 78 轮 | 设计 |
| P1 | 条子只说「有阅读样本」不说「阅读多少」 | done | `north.reads_value`（本周最新样本原值，无样本 `null` 不给 0）+ `feltLoopView` 写「本周闭环 1 篇 · 阅读 320」 | `prove_content_workbench` B17/B18；`/tmp/p78-strip.png`；第 78 轮 | 产品 |
| P0 | 生产数据仍「待发 8 / 已发 0」，真机上没有一次真实 attest + 回填 | next | 人真在后台发一篇 → 点「我已在后台发表」→ 回填阅读数，记录 `publish_id` 与北极星 +1 | `harness/reports/` | 人 + 产品 |
| P2 | `issue_loop` 的 `guessType` 把含「跑」的标题判成 `doc`（#54/#55/#56 都被判错） | next | 改成按 `--type` 优先、标题只做兜底；补一条单测 | `scripts/issue_loop.js` | 实现 |
| P2 | 分享 / 留言 / 新增关注三格没有界面 | next | `wx.metrics` 形参已支持，条子回填栏扩成一行三格或收进「更多」 | `hosts/desktop/index.html` | 产品 + 设计 |
| P0 | 北极星分子长期为 0：十几轮只改界面，本周没有一篇新稿到待发 | done | 一篇新稿走完 选题→落稿→审稿→排版，`ready_this_week 0→1`（审稿 0 blocker / 0 warn、人味 100、首图在） | `harness/reports/2026-12-14-first-draft-to-ready.md`；`north_star.js --json`；第 79 轮 | 产品 |
| P1 | 箱里 11 篇时交接不点名「本周新稿」，人先看到的总是旧稿 | done | `north.new_ready_this_week{id,title}` + `publishHandoffTitle` 在 need_you 里优先它 | `prove_content_workbench` B19/B20（47/0）；第 79 轮 | 实现 |
| P0 | 推箱被 `40164`（出口 IP 不在白名单）挡住，此前误记为「未认证 48001」 | next | 人把当前出口 IP 加进 后台 → 设置与开发 → 基本配置 → IP 白名单；再 `wx.js cover` + `wx.js publish`，`need_you` 9→10 | `wx.js doctor`（`can_draft=false, errcode=40164`）；第 79 轮报告 | 人 + 产品 |
| P2 | `issue_loop` 的 `guessType` 把含「跑」的标题判成 `doc`（#54/#55/#56 连续判错） | next | 改成按 `--type` 优先、标题只做兜底；补一条单测 | `scripts/issue_loop.js` | 实现 |
| P2 | long 体稿件没有自动首图，`publish_readiness` 会拦在「正文一张图都没有」 | next | 落稿后自动出一张 1200×511 首图并写进 `cards/` | `scripts/publish_readiness.js`；第 79 轮坑 2 | 实现 |
| P0 | 白名单未通时，箱外那篇稿没有任何人能走完的出口，交接还喊「去草稿箱搜标题」 | done | `wx.js handoff` 出 `paste.html/README.md/meta.json`（图内联、摘要不重复、反引号换等宽块），交接按 `box/local` 两套话术 | `harness/reports/2026-12-14-handoff-for-blocked-account.md`；`prove_content_workbench` B21–B28（55/0）；第 80 轮 | 产品 |
| P1 | 箱里 9 篇 + 本机 2 篇被一句「另有 N 篇已就绪」混成一个数 | done | `manual_line` 单起一句「另有 N 篇本机待发（未进箱），要手动接力」；噪声只数箱里 | `prove_content_workbench` B21/B22；`wx board` 文本板；第 80 轮 | 实现 |
| P1 | 手动接力这条路还没被真人走过一次（粘贴会不会散表、封面尺寸够不够） | next | 真走一遍：出包 → 后台粘贴 → 发表 → `wx.js track --read <n>`，记下耗时与表格/图片是否完好 | `data/wechat-mp/articles/20261213-改了-78-轮界面-北极星还是-0/handoff/README.md` | 人 + 产品 |
| P2 | `manual_line` 只在 CLI 板出现，GUI 条子看不到箱外稿的出口 | next | 等一次真实使用再决定是否占条子第三行（用户对侧栏行数敏感） | `hosts/shared/wechat_human_board.js`；第 80 轮报告「没做的」 | 产品 + 设计 |
| P0 | long 体稿没有自动首图，`publish_readiness` 拦在「正文一张图都没有」，每篇都要人临时做图 | done | `design` 走 `ensureLeadImage`：没图就本机离线渲 1200×511@2x（`cards/cover-01.png`）并排进 `article.html`；有图不动；没 Chrome 如实回 `no_chrome` | `prove_content_workbench` B29–B37（67/0）；`prove_box_pack_list` 24/24；真稿 `<img>` 0→1；`harness/reports/2026-12-14-lead-image-by-default.md` | 产品 + 实现 |
| P1 | 首图只存在于 `cards/`、从没进正文（80 轮那篇 `<img>`=0 就是裸稿） | done | `renderHtml` 把 `cards/cover-01.png` 排到正文最前（只改 `article.html`，不碰 `draft.md`，不作废审稿 sha1） | `prove_content_workbench` B33/B34；真稿 `handoff images_inlined 1` | 实现 |
| P2 | 新增 `hosts/shared/*.js` 不进 `pack-box.sh` 就是包内死 require | done | 清单补 `wechat_handoff.js` / `wechat_cover.js`；B1a/B1c 复绿 | `prove_box_pack_list` 22/24 → 24/24 | 实现 |
| P2 | 三条 design 入口（CLI / 主进程 / 运行时）各写一遍同一句逻辑 | done | 全走 `ensureLeadImage`，B37 钉住 | `prove_content_workbench` B37 | 实现 |
| P2 | 首图只有一种版式（标题 + 体裁 + 日期），复盘/实测/拆解长得一样 | next | 按 `kind` 分 2–3 种版式，颜色与重心不同，仍离线渲 | `hosts/shared/wechat_cover.js` `buildCoverHtml` | 设计 + 实现 |
| P2 | 正文要「结构图/对照图」时仍得靠 `wx.js card` 或人手做 | next | 把 `card` 的 spec 出图与首图并成一条「图产出」路径，一次 design 出齐 | `scripts/wx.js card` | 实现 |
| P0 | 「箱里有稿」被当成「人能发」：9 篇待发里 1 篇正文 0 图（纯文字 941 字），看板算它已就绪 | done | 箱里分支过门面闸，缺件/漂移的转「箱里那版缺件」，`need_you 9→8`；条子单起一句点名 | `prove_content_workbench` B38–B41（72/0）；`wx board`；`harness/reports/2026-12-14-queue-only-publishable.md` | 产品 + 实现 |
| P1 | 门面判据只在 `scripts/`，界面读不到（要凭证读后台才判得动） | done | 判据搬进 `hosts/shared/wechat_face.js`，`publish_readiness` require + 原样再导出，一份规则两处用 | `prove_publish_readiness` 42/0；`prove_box_pack_list` 24/24 | 实现 |
| P1 | 本机在推箱后又改过时，本机判据会替后台那版背书（反向撒谎） | done | 比 `article.html` mtime 与 `publish.json.at`：晚于推箱 2s 即判 `face_drift`，转缺件、等重推 | B39（含 drift 用例） | 实现 |
| P0 | 那篇纯文字稿仍在草稿箱里发不了 | next | `wx.js cover --auto --id <id>` 补首图 → 账号通了 `publish` 重推一版；在此之前看板只说「别点它」 | `data/wechat-mp/articles/20261212-一个人的内容团队-6-步从找题走到待发/` | 人 + 产品 |
| P1 | 三篇稿讲同一件事（六步从找题走到待发）压在箱里，人去后台会挑不过来 | next | 先按标题/摘要聚类出「同一件事」的组，只留最早一篇在「等你发」，其余降级成噪声或等重写 | `north_star.js --json`（`duplicate_title_groups` 只看标题文字，抓不到这类同义重写） | 产品 |
| P2 | `issue_loop` 的 `guessType` 把含「跑」的标题判成 `doc` | next | 按 `--type` 优先、标题只做兜底，补一条单测 | `scripts/issue_loop.js` | 实现 |
| P0 | 「先发这一篇」按「最新」排：箱里 8 篇时主推 182 字、人味 69 那篇，只因它是本周新稿 | done | 排序口径单放 `wechat_pick.js`（厚度档 → 本周新稿 → 人味 → 图表），短稿不当主推，板上写「为什么是这篇」；真跑主推变成 1381 字 · 味 92 那篇 | `prove_content_workbench` B42–B50（81/0）；`harness/reports/2026-12-14-pick-by-worth.md`；第 83 轮 | 产品 + 实现 |
| P1 | 噪声列表按「跳第一条」扣主推，主推换位后会把自己再列一遍 | done | 按 id 扣；噪声也按同一口径排序（人要多发一篇时第一个就是下一篇最值） | B49；`wx board` 真跑 | 实现 |
| P2 | 没有厚度数据的老 fixture 会被新排序打乱 | done | `rankRows` 一条 value 都没有时返回原顺序 | B47；B20/B21 未动 | 实现 |
| P1 | 同一件事在箱里有 3 版（182 / 1025 / 1725 字），人搜标题会挑不过来 | next | 不做字面查重（14 篇相似度无断层）；先让 `wx topic` 把 `meta.topic_id` 写进稿，再按 topic 只留一篇在「等你发」 | `harness/reports/2026-12-14-pick-by-worth.md`「为什么不做语义查重」 | 产品 |
| P2 | 厚度档边界（1200）是人为的：1186 字味 100 排在 1381 字味 92 之后 | next | 若真实使用里人总改选，再考虑把「人味」提到档前或加「已读优先」；现在先按写明的口径跑 | `D-058` 边界；`wechat_pick.js` `TIERS` | 产品 |
| P0 | 粘贴页写着「这一段不会跟着复制」，实际 ⌘A 会把它带走（`position:fixed` 不挡选区） | done | `#hint`/`#head` 设 `user-select:none`，提示条改页顶静态；真页选区 1065→1007、`hint_copied false` | `prove_content_workbench` B51/B53（92/0）；`harness/reports/2026-12-14-handoff-first-use.md` | 实现 |
| P0 | 40164 只说「IP 不在白名单」，不说哪个 IP——人得先去查 | done | `wx.js doctor` 现查出口 IP 并给一句照做的话（`egress_ip` / `do_now`），查不到就说查不到 | B57/B57b/B58；现场 `112.97.84.95` | 实现 |
| P1 | 粘贴页顶部标题会一起粘进正文，后台标题框再填一遍等于顶两次 | done | 标题块移出 `#pg`、页顶静态标注「填到标题框，不进正文」、同样 `user-select:none` | B51/B53b；`title_in_sel false` | 实现 |
| P0 | 「粘进公众号编辑器」那一步至今没有任何人验过：表格会不会散、图会不会丢只有真人能答 | next | 有人真粘一次；散了就把散点写回 `wechat_handoff`（表格加 `table-layout` 兜底或改成分段），别猜 | `harness/reports/2026-12-14-handoff-first-use.md` 未完成项 | 人 + 产品 |
| P2 | `issue_loop` 的 `guessType` 把含「跑」的标题判成 `doc`（连判 5 轮） | next | 按 `--type` 优先、标题只做兜底，补一条单测 | `scripts/issue_loop.js` | 实现 |
| P1 | 三种体裁的首图版面一模一样：判断复盘 / 结果拆解 / 实测在草稿箱缩略图里是一排同款深色块 | done | 按 kind 出三版（数字压右下被裁 / 数字置顶暖黄 / 居中双线青灰角标），重心与主色都不同；真稿重出 73 KB 首图并重出粘贴包 | `prove_content_workbench` B60–B61（98/0）；`harness/reports/2026-12-15-cover-by-kind.md`；`/tmp/r85/{review,test,breakdown}` | 设计 + 实现 |
| P1 | `deriveMark` 算出的「巨大数字」传进 `buildCoverHtml` 却从未渲染——79 轮那张「巨大 0」是人手做的图 | done | `mark` 真渲（460px 压右下、被右缘裁），无数字不留空框、空 kind 落默认版；渲染与读数同源走 `coverLayout()` | B62/B62b/B63/B64 | 实现 |
| P2 | `renderCover` 用默认参数另算一遍 `layoutTitle` 只为打印，改版后会「渲 76px、报 92px」 | done | 读数改走 `coverLayout()`，一处计算两处用 | B64；`wx.js cover --auto` 真跑读数一致 | 实现 |
| P1 | `prove_runtime_server` 随机取 18000–18899、`prove_box_two_machines` 随机取 18700–19099，区间重叠会撞口（本轮首次 `gate --all` 64/65） | done | 改成 `net.listen(0)` 让内核分空口；改后单跑 294/0、`gate --all` 65/65 | 第 85 轮首次 64/65 → 单跑 294/0 → 改后 65/65；`facts.md` 末条 | 实现 |
| P2 | `prove_box_two_machines` 仍随机取 18700–19099 | next | 同法改成内核分空口 | `scripts/prove_box_two_machines.js:183` | 实现 |
| P0 | 箱里 8 篇的首图仍是旧版式：本地改 `cards/` 不改后台，要重推才生效 | next | 白名单通了重跑 `wx.js cover --id <id> --force` → `renderHtml` → `publish`；在此之前看板不宣称箱里是新图 | `data/wechat-mp/articles/*/cards/cover-01.png` | 人 + 实现 |
| P1 | 出口 IP 24 小时内从 `112.97.84.95` 变 `112.97.80.78`，白名单这条路径会自己失效，却仍被当成默认发布通道 | next | 把 `channel`（`paste` / `draft`）显式进 `feltLoopView` 与看板文案，`doctor` 口气改成「这条路会反复失效，主通道是本机出包 + 人粘」 | `wechat_human_board.js` `feltLoopView`；`wechat_account.js` `doctorLine` | 产品 + 实现 |

| P0 | `wx.js doctor` 在 40164 时给「把这一个 IP 加进白名单」，被读成「加白名单才能发」；出口 IP 24h 内从 .84.95 变 .80.78 | done | `doctorLine` 顺序改为「发表不需要它：箱里稿去后台点发表 / 本机稿 handoff 出包」→「想让 Bot 直接推箱（可选）：加这个 IP」；用例 B65–B69 | `harness/reports/2026-12-15-channel-two-doors.md`；`prove_content_workbench` 104/0；`D-061`；第 86 轮 | 产品 |
| P1 | `can_draft=false` 一律说「没有可用凭据」，把「凭据好、IP 被挡」说成凭据没配（现场 AppID/Secret 显示「连接表已配置」） | done | 新增 `wechat_account.capsLine()` 三态：已通 / 凭据是通的但 IP 不在白名单 / 真没凭据；`wx.js doctor` 的 `hint` 改走它 | B70；真跑 `doctor` 输出「凭据是通的…」；第 86 轮 | 实现 |
| P1 | 板从来不说「这一篇从哪条路进公众号」，也不说发表要不要 API | done | `feltLoopView` 增 `channel`(box/paste/空) + `channel_line`（「发表这一步不用 API：…」），CLI 板打在「为什么是这篇」之后；GUI 不外露（侧栏行数敏感） | B65–B68；真跑 `wx board` L2 那一行；`D-061`；第 86 轮 | 产品 + 实现 |
| P1 | `issue_loop` 的 `guessType` 连续 5 轮把需求判成 `doc`，报告一直记错原因（「含『跑』」） | done | 真因是**正文**里的「口径」「说明」：两词移出 `DOC_WORDS`，`--type` 显式优先（`guessType(t,b,explicit)`），`cmdOpen` 传 `args.type` | 用例 P6e–P6h；`prove_issue_loop` 71→75/0；第 86 轮 | 实现 |
| P2 | `prove_box_two_machines` 仍随机取 18700–19099，与别的门禁区间重叠会撞口 | done | 同 85 轮做法改 `net.listen(0)` 内核分空口 | `prove_box_two_machines` 24/24；`gate --all` 65/65；第 86 轮 | 实现 |
| P0 | 北极星分子仍 0：8 篇待发全在箱里，人还没点那一下 | next | 人在后台发一篇 → 点「我已在后台发表」→ 回填阅读数，北极星 +1 | `north_star.js --json`（现 `ready 1 / published 0 / need_you 8 / L2`） | 人 + 产品 |
| P1 | `channel_line` 只在 CLI 板与字段里，GUI 条子还没有位置 | next | 若真机上人反复回终端看这条路，再考虑占第三行；现在按用户对侧栏行数的敏感度先不外露 | `wechat_human_board.js` `feltLoopView`；第 86 轮「没做的」 | 产品 + 设计 |
| P1 | 若下一轮 `published_this_week` 仍为 0，说明话术不是卡点，人对「发公众号」本身没动力 | next | 先量：doctor/board 口径改后是否有人动手；真不动就换选题与激励，不再叠加看板文案 | 第 86 轮 log「下一步」 | 产品 |
| P0 | 待发队列只涨不消：七轮加「让人愿意点发表」的东西，`published_this_week` 一直 0，队列 1 → 8 | done | 在制品上限：`need_you ≥ 5` 且本周 0 篇即冻结建新稿；`--force` 强开留痕、发一篇自动解冻；只拦新稿不拦存量 | `hosts/shared/wechat_wip.js`；`prove_content_workbench` B71–B75b（111/0）；真跑 `new` → `wip_frozen` 退出码 2；`D-062`；第 87 轮 | 产品 |
| P1 | 产线闸第一版用 `need_you[0]` 点名，点到的是未排序的 182 字那篇，板上主推却是 1381 字那篇 | done | 点名走 `feltLoopView().wip_line`，与板同源；判据只从 `gateFromBoard(statusBoard())` 数 | `prove_content_workbench` B73；真跑 `do_now` 已指到主推；第 87 轮 | 实现 |
| P1 | `prove_wechat_pipeline` 常年 111/2 红却没人发现，因为它不在 `gate --all` 里 | done | fixture 补正文图 + 封面 + 摘要（82 轮门面闸是真因，闸没错）；补进 gate（65 → 66）并从认账名单删 | 113/0；`gate --all` 66/66；`prove_gate_ratchet` GR2 OK；第 87 轮 | 实现 |
| P1 | 8 篇箱内稿的正文是 12-13 冻住的：本机改字不改后台，改了就 `face_drift` 变缺件 | next | 先有一条能重推的路（白名单通或换通道），再动箱内文字；在那之前只改箱外稿 | `data/wechat-mp/articles/*/publish.json`（`at` 07:59–08:33）；第 87 轮报告「没做的」 | 人 + 实现 |
| P2 | 正文里带本机路径 / 稿件 id / 轮次号（14 篇里 4 篇，主推 1 处） | next | 若有了重推通道再加对外口径闸（warn 级），否则判脏了也只能看着 | 第 87 轮报告候选 B | 产品 |
| P0 | 条子说「先发这一篇」却不显示是哪一篇；主键「复制正文」在 box 通道里没有去处 | done | 加作品卡（封面 96×41 + 标题 12.5/500 + 为什么是这篇）+ 主键随通道（box→复制标题 / local→复制正文 / 等回填→无）；真机 1440 读数为证 | `harness/reports/2026-12-15-strip-piece.md`；`prove_content_workbench` B77–B87（124/0）；`/tmp/r88/strip88.png` | Bot（第 88 轮） |
| P0 | 条子标题来自 `publishHandoff`（厚度第一），`打开成稿 / 复制正文 / 缩略图` 却指向 `pickWorkbenchArticle` 的 `need_you[0]` —— 审批 A、动手改 B | done | `workbenchStripCopy.article` 改以 `felt.handoff_id` 为准，四处共用同一 id；D-063 | `wechat_human_board.js`；B87 | Bot（第 88 轮） |
| P0 | `wx.js cover --auto` 会把已推箱的稿重排正文 → 门面闸判「箱里那版缺件」→ 稿子从待发名单消失（真跑 8 → 7） | done | 已推箱稿只出图不动正文（`cover_in_body:false` + warn）；本轮误改正文已还原、mtime 复原 | `scripts/wx.js` cover 段；`wx.js board` 回到 8 篇 | Bot（第 88 轮） |
| P1 | 箱内 8 篇首图/封面仍是 12-13 旧版式，85 轮的新版式只覆盖箱外稿 | next | 做 `wx.js republish --all`（先 `cover` 出图、再整批重推），前提是白名单通了；在此之前单篇只出图不改正文 | `data/wechat-mp/articles/*/cards/cover-01.png` 仅 3 篇有 | Bot（下一轮） |
| P2 | 条子上「另有 N 篇已就绪」只在 hover 的 title 里，看不见 | next | 若有空间，收成一行可见胶囊（仍不上侧栏、不占两行） | `strategy: strip_detail` 现只并进 `headline.title` | 设计 |
| P0 | L3 回填那一步的卡片有两个对象：图是已发那篇的封面，标题与「1507 字 · 1 张表」却是下一篇 —— 人不知道该抄哪篇的阅读数（D-063 第三次复发） | done | `needs_reads` 时 `article / title / why` 三处同源（`publishedArt` 取 `latest_published`），理由换「已发出 · 阅读数待回填」+ 绿字，`copyTitle` 给空；B88/B88b/B90 钉住 | `harness/reports/2026-12-15-l3-backfill-strip.md`；`prove_content_workbench` 124→130；真机 `pieceTitle=一张图看懂…`、`computed rgb(31,122,69)` | Bot（第 89 轮） |
| P1 | 闭环闭上（阅读数已填）后条子同时说「去发下一篇」与「另有 6 篇已就绪，先别动」 | done | 新增 `noiseNext`（不带「先别动」），只在 `hasReads` 分支用；B89 钉住 | `wechat_human_board.js`；临时数据根真跑 `L3 · 价值回填` 读数为证 | Bot（第 89 轮） |
| P0 | 界面多声明一个 `const` 就整页停摆（群列表都不出来），静态接线门禁全绿也发现不了 | done | 新增 B92：`index.html` 七段内联脚本逐段 `node --check`；本轮由它抓到 | `prove_content_workbench` B92；第 89 轮现场 | Bot（第 89 轮） |
| P0 | 阅读数回填至今没在真实数据上发生（`metrics.json` 仅 1 篇旧稿，`reads_n 0`） | next | 人看一眼后台 → 条子填 → 记下；填完自动翻下一篇（本轮临时数据根已验证会翻、`primary` 回到「复制标题」） | `data/wechat-mp/articles/*/metrics.json`；`north_star.js --json` 现 `published_this_week 1 / reads_n 0` | 人 + 产品 |
| P1 | 箱内 7 篇首图/封面仍是 12-13 旧版式，要重推才生效；`republish --all` 还没有 | next | 白名单通了再做：`cover --force` 逐篇出图 → 整批 `publish`；之前单篇只出图不改正文 | `data/wechat-mp/articles/*/cards/cover-01.png` 仅 4 篇有 | 人 + 实现 |
| P2 | 样式改了但 `?v=` 版本号没换 → 浏览器读缓存，「已经改好」其实没生效（第 89 轮踩过一次） | next | 出一条改 CSS 的检查项：改 `ui_components.css`/`ui_v16.css` 必须同时换 `index.html` 里的版本号 | 第 89 轮 绿字不出现 → 换 `20261212a → 20261215a` 才生效 | 实现 |
| P0 | 「复制正文」把只有 `data-local` 的图原样放进剪贴板 —— 粘进公众号是空白，编辑器不报错、当场看不出来（3/14 篇中招） | done | 复制链路先 `inlineLocalImages` 内联成 data URI；失败记 `missing` 并由 toast 说出文件名 | 真机 `images:1` / 剪贴板 `«class HTML» 874308`；`prove_content_workbench` B93 | Bot（第 90 轮） |
| P0 | 门面闸数 `<img>` 标签不数能显示的图，干跑推箱时「标签在、图是空」能绿进「等你发」 | done | `imgAudit()` 只认非空 `src`，`img_nosrc>0` 判缺件；`judgeNewsItem` 返回 `img_ok/img_nosrc` | `wechat_face.js`；B94；箱内 11 篇仍 `need_you 7` 无回归 | Bot（第 90 轮） |
| P1 | 回执 toast 固定 `bottom:92px`，正好压住条子中间那两行字 | done | 条子可见时按上沿抬 toast，收起清行内位置 | 真机 731–765/667–797 → 625–659，重叠 0；B96 | Bot（第 90 轮） |
| P1 | 阅读数只能靠人看后台手填；若给一次文章链接就能自动抓 `read_num`，「回填」摩擦会降到一次粘贴 | next | 先验可行性：拿任意公开 `mp.weixin.qq.com/s/…` 看 `read_num` 是否在 HTML 里；再决定是否做「贴链接回填」 | 尚未做；`north_star --json` 现 `reads_n 0` | 实现（下一轮） |
| P0 | 回填框是 `type=number` + `/^\d+$/`：人从后台抄来「阅读 1.2万 · 在看 23」，`type=number` 会把这类文本洗成空串（粘下去看起来没发生），硬填被打回「先填一个不小于 0 的整数」——闭环唯一的门认不出人手里的东西 | done | `wechat_reads.parse()` 认标签/单位/千分位/全角，约数标 `approx`、下限标 `at_least`；输入框改 `type=text`，边粘边显示「= 阅读 12000 · 在看 23（约数）」；B97 | `hosts/shared/wechat_reads.js`；真机 155px 不截断 | Bot（第 91 轮） |
| P0 | 「我已在后台发表」只记一句人话（`attested.by="human"`），`publish.json` 没有地址可查，账本背后是无据的断言 | done | `wechat_link.verify()` 打开链接比标题 + 正文中段 24 字；标题不对**不写盘**，两处都对上才记已发并落 `url/url_biz/url_mid/url_idx`；B98/B99 | `hosts/shared/wechat_link.js` + `pipeline.recordLink`；真机粘别人的链接被拒、该篇 `publish.json` 一字未动 | Bot（第 91 轮） |
| P1 | 同一个框两种粘法得说清楚：人不知道这里该粘数还是粘链接，也不知道按下去会发生什么 | done | 键名跟着识别结果变（认成链接 → 「核实」，认成数 → 「记下」，认不出 → 黄字提示 + 回「记下」）；待发表时整栏改称「发表回执」；B100/B101 | 真机四种输入读数 | Bot（第 91 轮） |
| P2 | 「贴链接自动抓 read_num」验可行性 | done（不可行） | 4 条真链接全 200、3–4MB，`og:title`/`biz/mid/idx` 在，`read_num` **不在**（`getappmsgext` 带签名 + cookie）。结论：不做，链接只负责「是哪一篇」 | `harness/reports/2026-12-15-link-evidence.md` 第四节 | Bot（第 91 轮） |
| P0 | 已发那篇的 `publish.json` 仍没有 `url`：账本知道「发过」，但指不到那条文章 | next | 人把后台「复制链接」粘一次 → 条子「核实」→ 落 `url`；若提示「不是这篇」说明被删/被改，账本要如实降级 | `data/wechat-mp/articles/20261212-一张图看懂…/publish.json` 现只有 `mode/media_id/at/publish_id/live_at/attested` | 人 + Bot（下一轮） |
| P1 | `evaluate()` 把没填的 `share/comment/new_followers` 当 0：分享率 0 会被读成「没人分享」，与「没填」不是一件事 | next | 未填留 `null`/不写键，`evaluate` 里 `unknown` 不参与达标判断（`passed` 与 `total` 都要能解释）；补 prove 用例 | `runtime_server.js` 的 `metrics` 强制补 0 那段；`wechat_pipeline.evaluate` | 实现（下一轮） |
| P1 | url 有了之后条子上还少一颗「打开链接」：分享/回看得回后台找 | next | 走壳的 `window.bitbot.openExternal`（不许直连 `shell`），只在 `publish.json.url` 存在时出现 | 依赖上一条 | 实现（下下轮） |
| P1 | 同义稿判重：`duplicate_title_groups` 只比精确标题，3 篇「六步」同义稿（182/941/1507 字）没被认出来 | next | 归一化 + 关键词交集判「讲的是同一件事」，命中就进「候选合并」而不是新建；不许只加数字不改判据 | `scripts/north_star.js` 现 `duplicate_title_groups 0`；箱内 3 篇同义稿并存 | 实现（下一轮） |
| P0 | 账本把「没填」当 0：人只填阅读 1，运行时补出 `share/comment/new_followers` 三个 0，周复盘据此写「留言全为 0，每篇文末必须留 A/B 选择题」 | done | `recordMetrics` 写 `fields`、缺项不写键；`knownFieldsOf` 判定旧样本的 0 不算观测；四条写入口都不补 0 | 真实数据根 `weeklyReport` 约束从 1 条假约束变成 0 条 + `unfilled` 三项；`prove_runtime_server` 新增用例；D-067 | Bot（第 92 轮） |
| P0 | 发出 7 小时的「阅读 1」被拿去对 48 小时的 300 目标，`evaluate` 判 0/4「全不达标」 | done | `dataWindow()`（`live_at`→`attested.at`→`at`，48h）；`evaluate.pending`；每项 `known/unknown` | 真实数据根 `evaluate` → `{pending:true, remain_h:47, unknown:[share_rate,new_followers,comments]}`；B102/B103/B104 | Bot（第 92 轮） |
| P1 | 条子上「这篇发出多久、什么时候填才有意义」看不见，人只能猜 | done | 靠右真文本胶囊「数据窗口 47h」/「该回填了」（到点才换 warn 色）；回填栏空着时提示「现在填也行；满 48 小时后填的才算成绩」，清空能回到这句话 | 真机 47h 虚线灰 / 夹具到期 `rgb(160,106,0)` 实线；B106 | Bot（第 92 轮） |
| P1 | CLI（`north_star.js` 只喂两个数）与 GUI 对同一个账本读出两个结果：CLI 说不出「阅读 1」 | done | `feltLoopView` 合并 `north` 与 `board.north`；`north_star.js` 的 `feltNorth` 仍只带两个数（别的会话在改，本轮不碰） | B107；`wx.js board` 与真机条子同一句 | Bot（第 92 轮） |
| P2 | 历史样本 `{read:1,share:0,...}` 里的三个 0 是旧代码补的，无法与「真填 0」区分 | next（已有读法） | 不重写历史；靠 `fields` 缺失判定，且只把 0 当未观测（非 0 仍算） | D-067 边界段；B103 第三条分支 | 产品 |
| P0 | 条子能说「这一篇有多厚、发出多久」，说不出「这一篇讲什么」：作品卡只有 `1507 字 · 1 张表 · 1 张图 · 人味 87`，而 `meta.digest`（22–46 字，14/14 篇都在）从没被搬上任何界面 | done | `describeArticle` 带 `brief/brief_src`（digest → 退正文第一句并标 draft → 空）；作品卡标题与厚度行之间加「一句话 ·」引用行（12px、左 2px 竖线、两行截断、只在待审批时出现）；CLI 板同印；D-068 | `prove_content_workbench` B108–B110（145→149/0）；真机 `brief_src=digest`、行 `[544,707,477,19]`、`wb-piece-done` 时 flex→none | Bot（第 93 轮） |
| P0 | 在 `const T` 之前调 `T()` 撞 TDZ：整条 `refreshWorkbenchStrip` 抛 `ReferenceError`，新加的一格永远不出现，而 B92 的 `node --check` 照样绿 | done | 「一句话」标签改走 `wavegT()` 兜底；新增 B111 按函数体顺序查裸 `T(` | B111；真机现场（`rowHidden:true`、几何全 0）→ 修后正常 | Bot（第 93 轮） |
| P1 | 同义稿判重：`duplicate_title_groups` 只比精确标题（恒 0），而 4 篇「一个人的内容团队/六步」讲的是同一件事 | next | 别用标题字面硬判：第 93 轮量到 0.78/0.70/0.40/0.18 **连续无断层**（与 D-058 正文口径一致），且箱里 7 篇两两最高 0.25、高分那几篇都不在箱里。改走选题层：把 `state.topic_id` 落成字段，同选题多稿自动标「同族，留最厚那篇」 | 第 93 轮报告 §2 的相似度表；`north_star.js --json` 现 `duplicate_title_groups 0` | 实现（下一轮） |
| P2 | `north_star.js` 的 `feltNorth` 仍只带 `published_this_week / reads_n`，缺 `reads_value`（board 侧已合并绕过，脚本侧未改） | next | 等改该文件的会话落地后同步；别在两个会话里同时动同一个文件 | `scripts/north_star.js`（工作区 `M`，非本轮改动） | 实现 |
| P0 | 对话界面「布局乱」（用户贴 1440×837 整屏）：同一对话四种左边——需求卡 334 / 消息列 522 / 输入卡 525 / 通知 605；另有透明 `#banner.err.collapsed` 占 44px | done | `.bb-icard{width:100%;margin:10px auto 14px}`；`#log{scrollbar-gutter:stable both-edges}`；`#banner.collapsed{display:none}`（在 `#banner.err` 之后）；`#cfg-strip` `max-width:var(--content-max)+width:100%`；四块同落 525、全部 704 宽 | 真机读数：卡 525/704、消息 525、输入卡 525、通知 525/704、banner 0×0；`prove_m42_stream` 12/0（+4） | Bot（第 94 轮） |
| P0 | 需求卡状态说两遍（脚 `#56 · 已关` + 详情 `状态：已关`），`在 GitHub 打开` 被 flex 列拉成 674px 通栏居中 | done | 头里一颗 `.bic-chip`（`data-st` 只管颜色）；`showState()` 写 chip + `foot.hidden=true`；`renderDetail()` 跳过 `状态：` 行且空 detail 不占位；`.bic-x{margin-left:0}`；`.bic-more{align-self:flex-start}`（82×16.5） | 真机：chip `已关`、详情 `分工：…` + 链接 `[540,226.8,82.3,16.5]`；`prove_issue_desk` D45–D45e → 105/0 | Bot（第 94 轮） |
| P2 | 条子按钮同组不等高：主键 24.5px / 次键 26.5px / 核实 26px | done | `.wb-actions .bb-btn`、`.wb-actions-sub .bb-btn` 统一 `height:26px` + `line-height:1`；CSS 版本 `20261216c` | 真机量：主/次/核实 均 26 | Bot（第 94 轮） |
| P1 | 需求卡刷新即散：`#log` 里的卡是 DOM 临时节点，reload 后不会从消息历史重建（侧栏需求台仍在） | next | 从房间消息历史（或 `issue.list` 最近已关）重建挂过的卡；先定「哪条消息算一张卡」的口径，别每次刷新都冒新卡 | 第 94 轮真机：reload 后 `.bb-icard` 0 张（需 `focus(56)` 才回来） | 实现（下一轮） |
| P0 | 已关单在对话卡里被标成「开发中/待接」：#45/#52/#51 都是 CLOSED 但 labels 残留 bot:building/queued，对话卡 tick 只认标签，还留着开工/关单按钮 | done | `stateOf` 兼容数组/对象，`state===CLOSED` 优先回 done；tick 传整包 issue；summary 传整包 | 真机：#45/#52 芯片 `已关`/done、动作区 hidden；`prove_issue_desk` D46–D46e → 111/0 | Bot（第 95 轮） |
| P1 | 已挂单的卡第二次点开露出空标题/正文草稿框：`focus` 对已存在卡无条件 `open=1`，挂上单后表单已死 | done | CSS `[data-has-issue]:not([data-has-issue='0'])` 藏输入框/标签；`focus` 已挂卡不强制展开，只滚到跟前折叠 | 真机：二次 focus `open=0`、输入框 `display:none`；D46f | Bot（第 95 轮） |
| P2 | 服务端关单时不清残留 `bot:*` 标签（#45 building、#52/#51 queued 是历史残留） | next | 关单收口把 bot 标签归到 `bot:done`；UI 侧已按 state 兜底，历史数据不拦 | `issue.get` 三条残留；D-070 边界段 | 实现（下一轮） |

| P0 | 已关卡详情挂着 queued 待办承诺：#52/#51 CLOSED + 残留 queued + 无施工单，`summary()` 仍出「施工单：还没出（巡检扫到才会落）」 | done | `summary()` 先取 `stateOf(it)`，`st.key==='done'` 不出「还没出」行；有 workorder 仍出「已有」；在办 queued 路径不变 | 真机：#52 只剩分工+链接、#45 仍出「已有」；`prove_issue_desk` D47–D47c → 114/0；`D-071` | Bot（第 96 轮） |
| P1 | 已关卡在对话流里无法摘除：和在办卡混在 `#log`，× 只切折叠；需要区分「从流中收起」与「关单」，源单仍在需求台 | next | 已定口径：本地收起只影响当前流（DOM 临时件，reload 本就清空），不回写 GitHub；收起后需求台与 issue 历史不动；收起动作不删卡数据 | 第 96 轮真机：两张已关卡常驻聊天流；× 行为见 `index.html` 卡片 IIFE | 实现（下一轮） |

| P1 | 对标 todos.dev 四态看板：需求台开放单按「待接 / 施工中 / 等你补」分组，非空组出计数小标题；纯口径 `groupsOf` 已落地（D48），界面排版未接 | next | `renderMain` 调 `groupsOf` 分桶渲染；0 组省略不占位（守 D24 不重复挂 0）；已关仍走现有折叠；在办计数口径不变 | `hosts/shared/issue_card.js` `groupsOf`/`GROUPS`；`docs/ux/todos-dev-borrow-analysis.md` §3 B1；`prove_issue_desk` D48 | 实现（下一轮） |
| P2 | 进展时间线补时间戳 + 耗时 + 状态图标（对标 todos Activity 流）：详情时间轴与对话流进展都可取相对时间/耗时 | next | `timelineOf` 条目带时间；流上进展行显示相对时间与耗时；状态图标按 queued/planned/building/done 区分 | 分析文档 §2 P4；72 轮 `timelineOf` | 实现 |
| P1 | 需求线补「待确认 / 待审核」关口：等人验收的可见态；评估独立 AI 审核角色进团队（对标 todos 两道关口 + 独立审核） | next | 新增待确认态归类；条子/需求卡显示「等人验收」；审核与关单分开；不自动合并 | 分析文档 §3 B3；北极星「人只审批」 | 产品 + 实现 |
| P2 | 交付物内联预览：需求侧 diff / 文档 / 媒体在应用内直接看，不只给 GitHub 链接 | later | 复用成稿预览通道；只读预览入口；外链仍走 openExternal | 分析文档 §2 P7 | 实现 |

| P1 | 需求台四态分组上屏：开放单按 待接 / 施工中 / 等你补 分组，非空组出组头+条数，0 组省略 | done | `renderMain` 走 `groupsOf`；`.im-grp` 组头；未分组兜底不吞单；`imCount` 仍取 `openList.length` | fixture 渲染：待接1/施工中2/等你补1、已关折 1 条；`prove_issue_desk` D49–D49b → 121/0 | Bot（第 98 轮） |
| P0 | 读不到需求列表时主区回落成「还没有在办的需求」：侧栏说读不到、主区说空，同一屏两处口径打架 | done | 新增 `#im-err`；no_runtime/非 ok/catch 三路走 `setLoadErr`；错误时压掉空态；读到一次清错误态；三语 `imErrHint` | 错误态 `#im-err` 显示且空态 hidden；真空列表仍显示空态；D49c–D49d；截图 `2026-12-16-r98-desk-load-error.png` | Bot（第 98 轮） |

| P1 | 已关需求卡在对话流里摘不掉：已挂单的 × 只切折叠，不能「从对话里收起」（与草稿的「忽略」不是一回事） | done | 卡片记 `curSt`；已关时 × 走 `dismissCard()`（`stop()`+`wrap.remove()`，不调 runtime、不回写 GitHub、不改单）；在办/草稿行为不变；× title 随状态说人话；三语 `issueCardDismiss` | 真机 #56：chip 已关 → 点 × 后 `.bb-icard` 0 张；需求台「最近关掉的 5 条」仍有 #56；`prove_issue_desk` D50/D50b/D50d/D50e → 126/0；截图 `2026-12-16-r99-card-closed.png` | Bot（第 99 轮） |
| P1 | 需求卡上只有「在 GitHub 打开」，没有回产品内的路：想回看那张单得去侧栏需求台翻 | done | 详情加「在需求台查看」→ `__bitbotIssueDeskUi.detail(n)`（`setView("issues")` + `openIssueDetail(n)`，详情态下 `renderMain` 提前返回不被轮询冲掉）；三语 `issueCardInDesk` | 真机：点击后 view=issues、`#im-detail` 显示 #56（建单/关闭/用时）；D50c；截图 `2026-12-16-r99-desk-detail.png` | Bot（第 99 轮） |

| P2 | 对标 todos.dev B2：对话卡上的进展没有时间戳/状态图标/耗时，timeline 只有需求台详情在读 | done | `renderDetail` 取 `timeline` 最后一条 → `.bic-last` 一行：`.bic-dot[data-k]` 三色点（同 `.im-tl-i`）+ `最近进展 · head · commit8` + `MM-DD HH:mm` + 已关加 `全程 X`；`full` 只进 title；无 timeline 不出行；三语 `issueCardLatest` | 真机 #56：`最近进展 · 证据过关，关单 57b882c4 / 12-14 01:12 · 全程 2 分钟` dot closed；fixture 在办 #63：`第 100 轮认领 / 12-16 18:02` dot claimed 无全程；D51–D51d → 130/0；截图 `2026-12-16-r100-card-latest.png` | Bot（第 100 轮） |
| P1 | 挂过的需求卡是 DOM 临时件：reload 或切对话回来就全没了（94 轮实测 reload 后 0 张） | done | 对话标识 `__bitbotChatKey()`（群 `room:<id>`／私聊 `s:<sid>`）+ `bitbot.issueCards.v1` 按对话键存 `[{num,at}]`（只存单号时间，去重 cap 30）；`__attach`/建单记，`dismissCard` 先 `forgetCard`；三处恢复（openRoomChat 转录后、loadActiveSessionTranscript 末尾与空会话早退）经 `restoreIssueCards()`→`restore()`（不调 runtime、不写盘、同号跳过） | 真机：focus(56)→记录 `{room:…:[{num:56,at}]}`→reload 自动回 #56（chip 已关、最近进展在）→× 收起记录 `{}`→reload 0 张；塞 `s:other-session`/`room:other-room` 不串对话、restore×2 不堆卡；D52–D52e → 135/0；截图 `2026-12-16-r101-card-restored-after-reload.png`、`2026-12-16-r101-after-dismiss-no-return.png` | Bot（第 101 轮） |
| P1 | 侧栏 Bot 行第二行乱：团队成员「名字 / 名字」叠两行；公号主理人显示 `ListMachines: 3 registered…`；Bit Bot 显示 `［定时任务…］routine_bot_dispatch_failed…` | done | `botRoleLineText`：job===名字（剥 ★）或空 ⇒ description 首分句，再退 `bot`；`isProbeText` 跳过 `ListMachines` 问句/回执；`isHostNotice` 加 `［定时任务`；index.html 同口径 | 真机 reload：Bit Bot→`接着改已有稿子，不要新…`、公号主理人→`公众号运营`、5 成员各出 description 首句；U7–U11、S3–S5 → 47/0；截图 `2026-12-16-r102-sidebar-before.png` / `2026-12-16-r102-sidebar-after.png` | Bot（第 102 轮） |
| P1 | 群聊「下一步」条与红卡仍各留一句「没跑通」；红卡/升级卡还教一句不存在的「重跑第 N 棒」 | done | 下一步条失败行用 `roomNextStopped`、提示改动作句（三语，删 `roomNextStoppedBad`）；红卡提示指向真按钮「回复 {who}」；`gateTipRetry` 三语与 `product_surface.js` 升级行改「回复一句再试」；`重跑第`/`rerun hop` 全仓归零 | 真机 reload：下一步条 `停在 情报侦察员，接下来由你定。` + `重派这一棒：点右侧「回复」，或在下面点它的名字。`；红卡提示 `点下面「回复 情报侦察员」再交代一次`；`prove_agency_qa_verdict` 7→12/0；截图 `2026-12-16-r103-before.png` / `2026-12-16-r103-after.png` | Bot（第 103 轮） |
| P1 | 需求线补「待确认 / 待审核」关口（B3）：缺「证据已交、等人验收」态 | done（口径+界面+标签表） | `issue_card.js` 增 `bot:review`=待验收、五态分组 `todo/doing/review/blocked/done`（CLOSED 优先 done）；index.html 四处上色 + 主区两处循环加 review；`issue_loop.js` LABELS 加 review + close 摘标加 bot:review；不给定 Bot 自关单加人工闸 | 真机 stateOf/groupsOf；fixture 需求台 `review:待验收/1` + 侧栏 #66 紫条 + 详情胶囊 data-k=review；`prove_issue_desk` 135→140/0（D54–D54e）；截图 `2026-12-16-r104-desk-review-group.png` | Bot（第 104 轮） |
| P1 | 待验收态的写路径（`issue_loop submit`：摘 building 加 bot:review、贴证据评论不关单）与独立审核角色评估 | done | 新增 `submit` 子命令（dry-run 可验）；`close` 可从 review 关并摘标；审核口径先写成文档不动状态机 | `scripts/issue_loop.js`（cmdSubmit）、`prove_issue_loop` P38–P40c 81/0、`docs/issue-loop.md`、`harness/reports/2026-12-16-issue-submit-review.md` | 产品 + 实现 | 新增 `submit` 子命令（dry-run 可验）；`close` 可从 review 关并摘标；审核口径先写成文档不动状态机 | `scripts/issue_loop.js`、`prove_issue_loop` | 产品 + 实现 |
| P1 | 需求台/对话卡没有「交验收」入口：`submit` 只有 CLI，人看不到也点不到 | next | 需求台详情或对话卡在 `bot:building` 态给「交验收」按钮/命令提示（三语），dry-run 或弹确认后调 runtime/CLI；`prove_issue_desk`/`prove_content_workbench` 加断言 | `hosts/desktop/index.html`、`scripts/prove_issue_desk.js` | 产品 + 实现 |
| P2 | `issue_loop status` 看板未单列 `bot:review` 计数（五态已上色） | next | status 输出加「待验收 N 条」并列出单号；prove_issue_loop 加断言 | `scripts/issue_loop.js`、`scripts/prove_issue_loop.js` | 实现 |
| P0 | 走查清单 P0-1/2/3/4/5：失败卡黑话、新建入口误导、key 提示矛盾、DM 原始报错、Bot 级定时任务不可见 | done | 见报告逐项 | 真机：红卡白话+折叠详情、`#sess-new` 菜单两项、DM 通知卡 2 张明文 0、搜索结果仅命中 1 行、⋯ 菜单 442/442；`gate --all` 66/66 | Bot（第 106 轮） |
| P1 | 走查清单 P1-1/4/5/6/8/9/10 + P2-1：组头重名、工作条不可收、@ 无提示、已连接三种叫法、搜索不过滤、菜单截断、定时文案矛盾 | done | 见报告 | 真机 reload 逐项；`prove_copy_contract` 15/0 | Bot（第 106 轮） |
| P0 | 走查 P1-7：设置 9 页签开发者控制台、footer 遮正文、「已配置：llm」等 | next | 设置页分「常用/高级」两栏；footer 不再压正文；开发者项收进「高级」；「登录=创建 profile」改名；三语；`prove_copy_contract` 绿 | `hosts/desktop/index.html`、`harness/reports/2026-12-16-walkthrough-fixes.md` | 产品 + 实现 |
| P0 | 走查 P0-6：建队未覆盖「排版」角色、群成员上限 6 只剩 1 位 | next | 建队模板含排版角色或说明；上限文案说清；真机走查 | `hosts/desktop/index.html` | 产品 + 实现 |
| P1 | 走查 P2-2/2-3：新建 Bot 重名「公号主理人」、简介黑话 `brief/voice.md` | next | 模板名去重、简介改人话、缺排版模板 | `hosts/desktop/index.html` | 实现 |
| P1 | 走查 P1-2 余项 / P2-5：顶栏「已答」口径、成员待命应显失败、时间 `00:00` 真因、长提示词折叠 | next | 见报告 | `hosts/desktop/index.html`、`command_center.js` | 实现 |
| P2 | 走查 P2-4/2-6/2-7：需求台内部工单、并发跳变、隐藏遗留文案 | next | 见报告 | `hosts/desktop/index.html` | 产品 + 实现 |
| P1 | 走查 P1-7a/b/c/d/e：设置 9 页签开发者混排、Grok 迁移在常规页、底栏压正文、用量/账本命名、账户「登录」与「已配置：llm」 | done | 常用 6 页 + 「高级（调试）」折叠组（提示词/运行日志/快捷键）；迁移收进 details；底栏留白 14px；账户文案白话（已配置：大模型） | 真机：默认可见 6 页签、高级组高 0、凭证页底 632/条顶 646、账户页新文案；gate 66/66；截图 `2026-12-16-r107-settings-general.png` | Bot（第 107 轮） |
| P1 | 走查 P2-2：模板「公众号运营」预填「公号主理人」重名、副标题指路不存在的「编辑资料」 | done | 选模板查已有名，重名自动加序号；副标题改「创建后在左侧 Bot 列表点它」 | 真机 `bc-name=公号主理人 2`，副标题新文案 | Bot（第 107 轮） |
| P0 | 走查 P0-6：建队未覆盖「排版」、成员上限 6 只剩 1 位 | next | 决策：补排版角色或建队说明；上限文案说清；真机走查 | `hosts/shared/host_ffi.js`、`hosts/desktop/index.html` | 产品 + 实现 |
| P1 | 走查 P2-5：消息时间 `00:00` 真因 + 长提示词折叠 | next | 时间取消息 `at`；超长用户消息折叠；真机 DM 验证 | `hosts/desktop/index.html` | 实现 |
| P2 | 走查 P2-7：启动层「选题、写作、排版」旧示例与隐藏遗留按钮 | next | 文案与实际一致；清理重复隐藏节点 | `hosts/desktop/index.html` | 实现 |
| P1 | 走查 P1-7 余项 / P1-8 其余英文化：凭证页可选接线、权限矩阵、提示词无版本仍露按钮、用量「1 个型号」重复、更新页设计说明 | next | 见报告 `2026-12-16-settings-ia-and-bot-template.md` | `hosts/desktop/index.html` | 实现 |
| P2 | 走查 P2-3/2-4：简介黑话 brief/voice.md、需求台内部工单 | next | 简介改人话；新用户环境需求台演示数据 | `hosts/desktop/index.html`、`data/workspace/` | 产品 + 实现 |
| P1 | 走查 P2-5：消息时间 `00:00` 像占位符、超长用户提示词铺满气泡 | done | `clockOf` 非今天带 `MM-DD HH:MM`（真因：旧消息本地正好是 00:00，并非取不到时间）；用户消息 >480 字折 6 行 + 「展开全文（N 字）」 | 真机 DM：`12-14 00:00` / `00:00`；1486 字消息 144px↔1798px；截图 `2026-12-16-r108-dm-fold.png` | Bot（第 108 轮） |
| P1 | 走查 P0-6：群成员上限不解释剩余名额与「排版」 | done（说明侧） | 群资料：「群聊最多可有 6 位成员。当前 5/6，还能再加 1 位（比如「排版」）。」；模板 description 补 5 岗位 + 排版说明 | 三语 + 代码路径；`prove_copy_contract` 15/0 | Bot（第 108 轮） |
| P2 | 走查 P2-7：启动/欢迎层遗留「选题、写作、排版」「能力面板」旧示例 | done | 静态 `welcomeHint` 对齐实际欢迎语 | `hosts/desktop/index.html` | Bot（第 108 轮） |
| P0 | 走查 P0-6 续：真正新增第 6 位「排版编辑」角色 | next | 需先拍板：是否改 5 棒流水线顺序与角色契约（host_ffi roles + 门禁） | `hosts/shared/host_ffi.js` | 产品拍板 |
| P1 | 走查 P1-2 余项：顶栏「已答 N」与「已完」口径、成员「待命」应显失败、成员简介截断 | next | 顶栏计数口径统一；失败成员状态显失败；简介不截断 | `hosts/desktop/index.html`、`command_center.js` | 实现 |
| P1 | 走查 P1-7 余项：权限矩阵折叠、提示词空版本藏按钮、用量「1 个型号」重复、更新页设计说明、凭证页可选接线 | next | 见报告 `2026-12-16-msg-fold-and-limits.md` | `hosts/desktop/index.html` | 实现 |
| P2 | 走查 P2-3/2-4/2-6/2-7：简介黑话、需求台内部工单、打包版复走、隐藏重复导航按钮 | next | 见报告 | `hosts/desktop/index.html`、`data/workspace/` | 产品 + 实现 |
| P0 | 二轮走查 L-1：Bit Bot 会话整片空白（折叠长消息 overflow:visible 撑出 1192px 幻影高度） | done | 折叠框同权重 `overflow:hidden !important`；`#log sh 1874→709`，最后一条落在视口内 | 真机 reload；`shots/2026-12-16-r109-layout-fix.png`；报告 `2026-12-16-layout-style-fixes.md` | Bot（第 109 轮） |
| P1 | 二轮走查 L-2/L-3/S-6/C-2：窄窗侧栏、提示条压字/↓按钮重叠、主按钮 hover、深色错误色 AA | done | ≤1100px 自动收起（不改设置、不抢手动作）；提示条 ellipsis+避让；主按钮 hover/active；`--p-dk-danger #d9766d` | 820×640：`sidebar=collapsed/#agents w0/#composer w704`；`shots/2026-12-16-r109-narrow-820.png`；gate 66/66 | Bot（第 109 轮） |
| P1 | 二轮走查 T-1/T-2：字号 9 档/行高 19 种/字重 420·650/字体族三套 | done（第 110 轮） | 定 Design Token：5 档字号(11/12/13/15/20)、3 档行高(16/20/24)、3 档字重(400/500/600)、中文 PingFang SC 优先；逐组件替换 + 截图回归 | `hosts/desktop/*.css`、`index.html` 内联样式 | 设计 + 实现 |
| P1 | 二轮走查 S-1/S-2/S-3：圆角 10 种、头像 5 形态、图标 3 档+字符箭头 | done（第 111 轮） | 圆角收 3 档(8/12/999)、头像 2 档(36/24 同形态同色系)、图标 2 档(16/13)，▾/+ 换 SVG | `ui_v16.css`、`ui_ref_shell.css`、`index.html` | 设计 + 实现 |
| P1 | 二轮走查 S-4/S-5：会话 6 种消息容器、L3 卡片主次按钮倒置、「重新执行」无边框 | done（第 112 轮） | 消息容器归并（系统提示/气泡/失败卡/通知卡），主操作实心、次操作描边、文字操作给描边或 hover 底 | `ui_v16.css`、`index.html` renderRoomStageDone/L3 卡片 | 设计 + 实现 |
| P2 | 二轮走查 C-3/L-4/L-5：状态色无体系、宽屏 704 留白、术语六词一物 | next | ok/warn/danger/info 语义 token（浅/深）；消息列宽屏适度放宽；统一术语表（群聊/团队/协作面板），空分组不渲染，计数口径对齐 | `hosts/desktop/*.css`、i18n 三语字典 | 产品 + 实现 |
| P1 | 二轮走查 T-1/T-2 续：残余 `line-height:1` 单行控件与小徽标 11–15px | accepted | 单行图标/胶囊用 1 属刻意例外，不再强拉成 16/20/24；新组件一律用 Token | 真机 222 元素分布见 `2026-12-16-typography-tokens.md` | Bot（第 110 轮） |

| P0 | 第三轮走查 R-12：大脑 key 提示条与设置「已配置」矛盾且闪变 | done（第 113 轮） | `#cfg-strip` 改 hidden + `:not([hidden])` 排版；真机 hidden=true 不可见 | `hosts/desktop/index.html` | Bot |
| P0 | 第三轮走查 R-7：⋯ 菜单 12 项 6 项重复、无分组 | done（第 113 轮） | 6 项分组（会话/Bot/危险），画布带说明，删掉重复入口 | `hosts/desktop/ui_v16.js`；`shots/2026-12-16-r113-menu.png` | Bot |
| P0 | 第三轮走查 R-8：输入区 6 个控件重叠、语义错位 | done（第 113 轮） | 可见只剩 模型/附件与更多/语音；上传/截图/提需求/联网进弹层 | `hosts/desktop/index.html`；`shots/2026-12-16-r113-composer.png` | Bot |
| P0 | 第三轮走查 R-4：两套模板体系无说明、英文 tab、内部协议词、一键开跑无确认 | done（第 113 轮） | 中文 tab + 关系说明 + `mkPlainText` 去黑话 + 二次确认 | `shots/2026-12-16-r113-market.png` | Bot |
| P0 | 第三轮走查 R-3：连接应用与国内通信渠道互不相通 | done（第 113 轮） | 双向跳转卡/按钮 | `shots/2026-12-16-r113-connect.png` | Bot |
| P1 | 第三轮走查 R-9/R-11/L-C/L-G/R-6/R-10/R-2 | done（第 113 轮） | 设置保持 6+高级、更新源折叠；隐藏未完成语言；左轨文字可见；列宽 832；指挥台 2 指标；团队成员组头；术语统一 | 真机采样 + `shots/2026-12-16-r113-command.png` | Bot |
| P1 | 第三轮走查 L-A/R-5：失败卡同屏 5 种推进方式 | done（第 113 轮） | 推荐动作 + `<details>`「更多方式与示范话术」；prove_agency_qa_verdict 12/0 | `hosts/desktop/index.html` | Bot |
| P1 | 第三轮走查 R-1：群抽屉只看群级定时任务，Bot 级只在指挥台 | done（第 113 轮） | 抽屉加 `#ri-go-cmd-duty` 直达指挥台并展开值班卡折叠 | `hosts/desktop/index.html` | Bot |
| P1 | 二轮走查 T-2 残余 / C-1 / C-3 | done（第 113 轮） | C-3 语义色 token（浅/深）+ C-1 次级文字收 --muted 一档 | `hosts/desktop/index.html` | Bot |
| P1 | 一轮走查 P1-7 残余：提示词无版本 4 按钮、用量重复「1 个型号」、更新/用量工程口吻、权限矩阵与云端电脑过重 | done（第 114 轮） | 无版本隐藏多余按钮；用量只报请求数；说明改用户语言；审批矩阵/云端电脑/重置折进 details | `shots/2026-12-16-r114-settings-computer.png` | Bot |
| P1 | 一轮走查 P1-2 残余：指挥台摘要「已答」与任务桶「已完」打架 | done（第 114 轮） | cmdScope 改「已完」取 counts.closed；真机 1 件已完 = 已完 1 | `shots/2026-12-16-r114-command.png` | Bot |
| P2 | 一轮走查 P2-1/P2-2 残余：删除 toast 0 计数矛盾、模板重名、自动化残留 | done（第 114 轮） | riRemovedPlain；模板重名加「 2」；riRoutinesHostNote 改「指挥台」 | `hosts/desktop/index.html` | Bot |
| P2 | 一轮走查 P2-3：成员简介夹 brief / voice.md 黑话 | done（第 116 轮） | 渲染层 `plainBotCopy` 映射 brief→选题单、voice.md→语气规范（不改 gitignored 数据）；侧栏/群成员/详情一致 | `shots/2026-12-16-r116-home.png` | 产品 + 实现 |
| P2 | 一轮走查 P2-4：需求台内部研发工单 | next | 新用户环境清空或演示数据，需拍板 | `data/`、需求台 | 产品拍板 |
| P2 | 一轮走查 P2-1：定时任务没有编辑（只能删了重建） | next | 需 Host routines 更新接口 + 抽屉表单回填 | `hosts/desktop/index.html`、Host API | 实现 |

| P0 | 新用户走查 NU-01：群聊里点「新建对话」后头/placeholder 仍是群聊（混合态） | done（第 116 轮） | `startBlankSession` 先 `exitRoomChat()`，切 Bot 视图、头部胶囊/placeholder/高亮对齐 Bit Bot；真机 rooms=false/active=false/ph=给 Bit Bot 发消息… | `shots/2026-12-16-r116-newchat.png` | 实现 |
| P0 | 新用户走查 NU-02：成稿回复只给内部路径，无可点击预览/打开入口 | done（第 116 轮） | 回复末尾渲染成稿产物卡（预览成稿/浏览器打开），绝对路径收成 article.html；预览弹窗含 data URL 封面图 | `shots/2026-12-16-r116-artifact-card.png`、`r116-artifact-preview.png` | 设计 + 实现 |
| P1 | 新用户走查 NU-03/04：需求卡先于回复且标题取整段 prompt；内容需求仍用研发分工/GitHub | done（第 116 轮） | 默认折叠一行保留建单/忽略+修改、已有草稿复用不叠卡、追问跳过弹卡；标题首句≤24 字；内容需求显示「选题·主笔·审校·排版」并隐藏 GitHub（#57 已验证） | `prove_issue_desk` 140/0；`shots/2026-12-16-r116-artifact-card.png` | 产品 + 实现 |
| P1 | 新用户走查 NU-05：「协作与产物」打开的是群资料，无产物列表；指挥台无新成稿 | done（第 116 轮） | 群右侧默认「产物」tab 列最近 8 篇可预览/打开；指挥台侧卡「最近成稿」列最近 4 篇；`wx.list` 接运行时 `wechat.pipeline.list` | `shots/2026-12-16-r116-room-rail.png`；`prove_runtime_parity` 15/0 | 产品 + 实现 |
| P2 | 新用户走查 NU-06/07/08/09：回执文案、首屏默认群聊+简介黑话、＋菜单缺新建群聊、需求深链落群聊 | done（第 116 轮） | 延迟回执改「已确认送达…」；brief/voice.md 展示层映射「选题单/语气规范」；＋菜单补新建群聊；需求在对话里打开按卡记录切回来源会话 sess-15f5b9a6 | `shots/2026-12-16-r116-home.png`；`prove_session_identity` 17/0、`prove_copy_contract` 15/0 | 实现 |
| P0 | 新用户走查 NU-10：新建对话会话不进侧栏，刷新后消失（点 Bit Bot 回旧对话） | done（第 116 轮） | Bot 视图加「最近对话」只列有消息的非 DM 会话；每 Bot 记住上次会话（localStorage）；首句自动改 18 字短标题；刷新后点头像/会话可回 sess-15f5b9a6 并恢复 4 条消息 | `shots/2026-12-16-r116-home.png`；`sessions.list/get` | 实现 |
| P1 | 用户截图走查 R117-01：应用菜单 7 项过杂 + 菜单栏显示 Electron | done（第 117 轮） | 菜单收成 应用/编辑/窗口 三组；`npm start` 走 dev-app Bit Bot 身份包；`prove_app_identity` 35/0；`app.setName` 不动 bundle 名仍会显示 Electron 的坑已写进 main.js 注释 | `shots/2026-12-16-r117-shell-clean.png` | 实现 |
| P1 | 用户截图走查 R117-02：左侧导航与交通灯不对齐、图标旁文字残边 | done（第 117 轮） | `--ref-rail-w` 46→64px，交通灯 x=6 居中于 x=32 中线；高权重隐藏 `.app-rail-item > span`（width 0）；窄窗 ≤900 保持 44px；真机 64px 栏 / 图标中心 32 / 灯组中心约 32 | `shots/2026-12-16-r117-shell-clean.png` | 设计 + 实现 |
| P1 | 用户截图走查 R117-03：输入框被内容工作条撑成乱团 | done（第 117 轮） | 工作条从 `#composer` 移到 `#main` 输入框上方独立轻卡、折叠单行、按钮横排；`#composer` 恢复两行简洁白卡（81px、24px 圆角）；`prove_content_workbench` 149/0 | `shots/2026-12-16-r117-shell-clean.png` | 设计 + 实现 |
| P2 | 门禁健康：`e2e_desktop_token_parity` 与 `layout_target` key 漂移、sidebar_adapt 持久折叠首态 | next | 门禁自身清理状态/基线对齐，不混进产品改动 | `e2e_desktop_token_parity`、`e2e_desktop_sidebar_adapt` 输出 | 实现 |
| P1 | 用户截图走查 R118-01：Edit/Window 菜单英文系统模板 + ⋯ 弹层露内部键 | done（第 118 轮） | 显式中文 role 模板；tt() 缺键兜底中文；三语补 v16MenuGroupSession/Bot；macOS 注入自动填充/听写/表情如实记录为系统行为 | `shots/2026-12-16-r118-menu-center.png`；osascript 菜单复验 | 实现 |
| P1 | 用户截图走查 R118-02：收起态左下浮散按钮 + 左栏不协调 | done（第 118 轮） | reopen 并入左轨品牌块下首格 28px 网格；点「对话」图标亦可展开；底部只留齿轮 | `shots/2026-12-16-r118-rail-collapsed.png`；prove_app_rail 14/0 | 设计 + 实现 |
| P1 | 用户截图走查 R118-03：聊天头标题居中 + 窄窗点击被劫持 | done（第 118 轮） | 绝对居中 + 动作区 z2/标题 z1；≤700 回落左对齐；⋯ 菜单 gap2 收紧 | layout_target 13/1、sidebar_adapt 5/3（均既存失败） | 设计 + 实现 |
| P2 | 门禁合同对齐：窄窗导航栏 44 vs 64 两把尺子各钉各的 | done（第 118 轮） | 撤 ≤900 44px 回落；sidebar_adapt 常量 52/44→64/64 与 layout_target 同合同 | 两门禁复跑回基线 | 实现 |
| P0 | 新用户走查 W-01：需求台首屏失败态「没读到需求」+ 刷新指路错 | done（第 120 轮） | 本地 IPC 兜底（Electron 主进程 spawn 加 ELECTRON_RUN_AS_NODE=1）、错误态白话+重试；真机显示「1 在办」1 行 | `shots/2026-12-17-r120-issue-desk-ok.png`；`prove_issue_desk` 140/0 | 实现 |
| P0 | 新用户走查 W-02：连接应用点添加静默失败 + 可添加组在首屏外 | done（第 120 轮） | hosts/shared/host_ffi.js PLUGIN_NS 补 5 个插件；成功判定 r.ok&&!r.refused + toast；可添加置顶；真机飞书添加成功 可添加 5→4 / 已连接 7→8 | `shots/2026-12-17-r120-connect-apps.png` | 实现 |
| P1 | 新用户走查 W-03/09/15：引导卡溢出 706px / 未说清能做什么 / 无回看入口 | done（第 120 轮） | 压缩至 508px 一屏；副标白话+操作提示；成功标准折叠；＋菜单「再看一次新手引导」三语 | `shots/2026-12-17-r120-welcome-fits.png` | 设计 + 实现 |
| P1 | 新用户走查 W-04/05/06：输入区歧义文案、MoonBit 黑话、空发送静默 | done（第 120 轮） | 「把这段话变成需求」；「正在准备…」；开/关加冒号；空发送 toast+禁用态 .is-empty（真机验证） | 真机 CDP 采样；prove_copy_contract 15/0 | 实现 |
| P1 | 新用户走查 W-07/12：指挥台口径打架、内部术语、双输入框 | done（第 120 轮） | 成员并集 5；room-xxx 兜底「未命名群」（duty 行+任务卡）；cron 人话；归档标签白话；有卡片输入时隐藏 dock（真机 dock=0） | `shots/2026-12-17-r120-command-center.png` | 实现 |
| P1 | 新用户走查 W-08/10/14：设置路径「凭证」错名、权限无白话、开发者信息 | done（第 120 轮） | 路径统一「设置 → 模型与凭证 → …」三语；权限顶部加白话说明；页脚只留 v0.1.0；旧版导入文案白话 | prove_copy_contract 15/0 | 实现 |
| P1 | 新用户走查 W-11/13：消息操作条纯图标+删除无确认；左轨纯图标 | done（第 120 轮） | 操作条图标+文字、删除二步确认；左轨 48×44 图标+9px 小字（真机 4 条操作条带中文） | `shots/2026-12-17-r120-rail-labels.png` | 设计 + 实现 |
| P2 | 新用户走查 W-16：术语密度高（闸口/五棒/交接/选题→Brief→成稿） | next | 下轮系统收口需求卡与 Bot 首屏回复；改前查 prove_issue_desk D44b 断言 | 走查文档 W-16 | 产品 + 实现 |
| P2 | 指挥台计数口径：概览「已完 10」（任务数）vs 任务行「已完 0/1」（步骤数） | next | 二选一改名让用户不觉得打架，产品拍板 | 走查 W-07 | 产品 |
| P2 | 新用户走查 W-16：需求台说明与团队简介「接单施工/每棒只交草稿」术语 | done（第 121 轮） | imDesc 三语改白话「在对话里说你要什么 → 建单 → Bot 排工去做 → 做完拿证据给你看，才算完成」；团队简介「每棒」→「每位成员」；主理人 prompt 加白话规则（builtin_version 3） | `shots/2026-12-17-r121-issue-desk-plain.png`；prove_copy_contract 15/0 | 实现 |
| P2 | 指挥台计数口径：概览「已完 10」vs 任务行「已完 0/1」 | done（第 121 轮） | 任务行改「已交回 0/1」（新键 cmdReturnedLine 三语），与概览「件已完」不再打架；真机全部显示已交回 | 真机 CDP 采样 + gate 65/66 | 实现 |
| P2 | 群聊进度卡「第 N 棒/这一棒/已回 N 棒」仍用内部词 | next | 需同步 prove_agency_qa_verdict / prove_agency_activation 字面量断言，产品拍板后做 | 走查 W-16；两门禁 | 产品 + 实现 |
| P2 | 群聊进度卡「第 N 棒/这一棒/已回 N 棒/重派这一棒」与群报告/失败原因露「棒」术语 | done（第 122 轮） | 用户可见全部改「步 / 已交回 N 份 / 重派这一步」；交接卡「下一步只做」；升级行/群报告同步；协议标签与 prompt 保持不动；`prove_agency_qa_verdict` 4 处断言同步 | 真机 `wavegT` 实测新文案；`shots/2026-12-17-r122-plain-step.png`；gate 65/66 | 实现 |
| P2 | 门禁健康：桌面端后台写 `data/desktop/sessions.json` 致 `prove_stage_artifact_contract` SD-01 偶发红 | done（第 122 轮，流程） | 跑 gate 前先停桌面端（`pkill -f "build/dev-app/Bit Bot.app"`）；已记录在案，不改产品代码 | 停掉桌面端后 gate 稳定 65/66（连跑 2 次） | 实现 |
| P0 | 第六轮 F-01：「进入内容工作台」主按钮落到 4 天前失败群聊 | done（第 123 轮） | 按钮改「打开最近的内容群聊（· N 篇待发）」；进入给历史进度 toast；不再假装工作台 | 真机 CDP；`shots/2026-12-17-r123-scene-confirm.png` | 实现 |
| P0 | 第六轮 F-03：「今晚一篇」直接跳到旧 DM 代发黑话指令 | done（第 123 轮） | 先弹白话确认卡「先不开始/开始」；确认后开新会话（带时间戳），提示词改白话去 arch/wechat_mp/闸口/贴图 | 真机 CDP 弹窗验证 + `prove_copy_contract` 15/0 | 实现 |
| P1 | 第六轮 F-02/F-04/F-05：失败提示两条路、审批 Allow/Deny、取消后无引导+红字回执 | done（第 123 轮） | hint 只留「点右侧回复」；按钮改「允许继续/先别继续」+「它想执行：」；取消 toast 引导；sendLateNote 改「已送达」 | `prove_agency_qa_verdict` 12/0；真机 allow 文案实测 | 实现 |
| P1 | 第六轮 F-06/F-07/F-10/F-12/F-13：搜索漏最近对话、新建群组英文示例、导航摘要露历史提示词、口径打架、命名不一 | done（第 123 轮） | 搜索过滤 `.sb-recent-row`；统一「新建群聊」+ 去 `Group ·`；职责优先；无发言不写「0 位发言」；统一「群资料」 | 真机 CDP：搜索 0/4、Bot meta 通用助手/公众号运营 | 实现 |
| P1 | 第六轮 F-08：需求台无输入/去对话入口、施工中 vs 开发中、#57 演示卡 | next | issue-desk 页顶部加「说一句你想做什么」入口；状态统一一个词；示例卡移出或标注 | 走查文档 F-08；`prove_issue_desk` D44b/D48c | 产品 + 实现 |
| P1 | 第六轮 F-09：删除无二次确认/toast（120 轮已实现，待真机复核命中） | next | 真机复核二步确认可见性与命中区域，必要时放大确认态 | 走查 F-09；`e2e_desktop_*` | 实现 |
| P2 | 第六轮 F-11：群聊术语密度（人味 87/数据窗口 2h/收齐 0/1/交接四行/内核继续下一步 1/1） | next | 逐项换白话并同步门禁字面量 | 走查 F-11 | 产品 + 实现 |
| P2 | 第六轮 F-01 尾巴：失败 QA 卡技术细节默认折叠 | next | 技术详情 `<details>` 折叠，只留结论与下一步 | 走查 F-01 | 实现 |
| P1 | 第六轮 F-08：需求台无「去对话」入口、施工中/开发中两套词 | done（第 124 轮） | 需求台头部加「说一句你想做什么」主按钮回对话并聚焦输入框（三语 imGoChat）；`BOT_STATE.building` 与 `issue_desk.js` 统一「施工中」 | 真机 CDP：`v16-issues-view=true`、按钮可见、点击后 focus=text；`shots/2026-12-17-r124-issue-desk-go-chat.png`；`prove_issue_desk` 140/0 | 实现 |
| P2 | 第六轮 F-11（部分）：内核继续下一步 / 改契约提示词 等黑话 | done（第 124 轮） | `progContinuing` 三语改「继续做下一步」；升级提示与 `gateTipRetry` 改「改完要求后，在下面回复一句再试」；`prove_agency_qa_verdict` 同步 | `prove_agency_qa_verdict` 12/0；`prove_copy_contract` 15/0 | 实现 |
| P2 | 第六轮 F-11 余项：人味 87 / 数据窗口 2h / 收齐 0/1 / 交接四行 / 第 3/3 次 | next | 只改展示层口语化，同步 `prove_content_workbench` / `prove_gp143_orchestration` 断言，协议标签不动 | 走查 F-11 | 产品 + 实现 |
| P2 | 第六轮 F-09：删除二步确认真机复核（当前会话仅 2 条非持久化消息，未见删除按钮） | next | 用有真实持久化消息的会话复测 `.is-confirming`/4s 复位/二点才删 | 走查 F-09；`index.html` 删除按钮逻辑 | 实现 |
| P2 | 走查示例卡 #57（历史需求）留在本地需求台 | next | 属本地 data 数据非源码；产品决定清理或标注 | 走查 F-08 | 产品 |
| P2 | 第六轮 F-11：QA 失败卡「第 3/3 次」与群汇报「收齐 r/t」 | done（第 125 轮） | 失败卡改「已试 N 次，到上限了 / 第 N 次尝试（最多 M 次）」；`roomReportCount` 三语改「交回 {r}/{t} 份 / returned {r}/{t}」；同步 `prove_agency_qa_verdict` 断言 | `prove_agency_qa_verdict` 12/0；`prove_copy_contract` 15/0 | 实现 |
| P2 | 第六轮 F-09：删除二步确认真机复核 | done（第 125 轮） | 真实会话 sess-d057c404 复测：4 条删除按钮，一点变「🗑确认删除？」+ is-confirming + data-armed=1（未二点、未删数据） | `shots/2026-12-17-r125-delete-confirm.png`；真机 CDP 采样 | 实现 |
| P2 | 第六轮 F-11 余项：「人味 87 / 数据窗口 2h」展示层白话 | next | 需改 `hosts/shared/wechat_pick.js` / `wechat_human_board.js`（本轮边界禁 stage `wechat_*.js`）并同步 `prove_content_workbench` B106 字面量，待产品拍板 | 走查 F-11；prove_content_workbench:1585 | 产品 + 实现 |
| P2 | 群交接协议标签「交接四行 / 下一棒只做」 | next | 改需同步 prompt、解析与 fixture，影响面大，单独立项 | 走查 F-11；prove_stage_artifact_contract | 产品 + 实现 |
| P2 | 走查示例卡 #57 与孤儿题材 tmxq96yhq | next | 均为本地 data 数据，待产品拍板清理 | 走查 F-08；prove_publish_handoff_ops | 产品 |
| P0 | 千人千面：助理包 v1 规范 + 只读加载器 + 官方内置「内容团队」包 + 白话权限展示 | done（第 126 轮） | `bitbot.plugin.json` 增可选 `assistant`（白名单 job/style/greeting/cards/routines，未知/可执行字段拒绝）与 `evals`；新建 `assistant_pack.js`（`assistant.packs` 只读合并视图，6 权限白话）；内置 `builtin.media-content-team`；桌面「连接应用 → 本地插件包」展示「内置助理包」只读行；三语 10 键；`pack-box.sh` 拷模块与目录；`docs/assistant-pack-v1.md`；`prove_assistant_pack` 33/0 并登记 gate | 真机 CDP 文本 + `shots/2026-12-17-r126-assistant-packs.png`；gate 66/67；`prove_copy_contract` 15/0；`prove_runtime_server` 295/0；`prove_runtime_parity` 15/0；`prove_box_pack_list` 24/24；`moon test` 460/460 | 实现 |
| P1 | 助理包 v1 后续①：已装用户包行用白话权限 + 展示角色/能力 | next | `renderLocalPlugins` 接 `assistant.packs()` 的 `permission_labels`/`assistant.job`，不再裸露 `fs.read` 等键 | 第 126 轮日志未完成项 | 实现 |
| P1 | 助理包 v1 后续②：内置/已装包「用这个助理开聊」 | next | 一键新建会话/群聊，把 `assistant.job/greeting/skills` 喂给会话；先确认再创建 | 第 126 轮日志未完成项 | 实现 |
| P1 | 助理包 v1 后续③：`routines` 接入定时任务（启用时询问，默认不自动跑） | next | 安装/启用带 routines 的包时弹确认，确认后注册到 routines；停用/卸载时摘除 | 第 126 轮日志未完成项；`docs/assistant-pack-v1.md` §5 | 实现 |
| P1 | 千人千面 P0：权限与运行账本可视化（v1 只读账本） | done（第 132 轮） | 安装/授权/启用/停用/卸载落 `dataRoot/plugins/audit.jsonl`（时间、动作、包名、授予权限、成功/失败），界面「最近动作」只读展示最近 8 条；坏行跳过不拖垮读取；parity 账本登记 `plugins.manifest.audit` | `shots/2026-12-17-r132-audit-ledger.png`；`prove_assistant_pack` F1–F4/E12；`prove_runtime_parity` 15/0 | 实现 |
| P2 | 审计账本 v2：从记录直接回退（撤回授权 / 一键停用） | next | v1 只读，回退走既有停用/卸载；后续评估在审计行加「撤回」动作并回写授权/启用状态 | 第 132 轮日志未完成项 | 产品 + 实现 |
| P1 | 千人千面 P1：Bot 生成助理包草稿 → 自测 → 审批 → 安装 → 回滚 | next | 先只允许 skills/routines/cards；草稿存候选目录，人审批后走 `plugins.manifest` 安装 | 第 126 轮需求探索 | 产品 + 实现 |
| P2 | 千人千面 P2：助理包本地导出/导入分享 | next | 目录打包 zip 导出，导入先校验 manifest + 预览权限 | 第 126 轮需求探索 | 实现 |
| P1 | 助理包 v1 后续①：已装用户包行用白话权限 + 展示角色/能力 | done（第 127 轮） | `renderLocalPlugins` 读 `caAssistantPacks` 的 `permission_labels`/`assistant.job`，行副标题「角色 · 状态 · 能做什么：白话」 | 真机 CDP；`prove_assistant_pack` E5；gate 66/67 | 实现 |
| P1 | 助理包 v1 后续②：内置/已装包「用它开聊」 | done（第 127 轮） | 启用助理包显示按钮：新建「助理名 · MM-DD HH:mm」会话 + `assistant.greeting` 落开场白 + 关弹层 + 退旧群上下文 + 聚焦输入框 + toast；三语 3 键 | 真机 CDP：新会话/弹层隐藏/开场白/焦点 `shots/2026-12-17-r127-pack-chat-*.png`；`prove_assistant_pack` 36/0 | 实现 |
| P1 | 助理包 v1 后续④：开聊后顶部/输入框仍显示「Bit Bot · 通用助手 / 给 Bit Bot 发消息…」 | next | 会话记住所属助理包（id/name/job/avatar），标题栏与输入框占位随助理切换；无包会话保持 Bit Bot | 第 127 轮真机截图 `shots/2026-12-17-r127-pack-chat-opened.png` | 产品 + 实现 |
| P1 | 助理包 v1 后续④：会话绑定助理身份（顶部名称/角色 + 输入框占位） | done（第 128 轮） | `sessions.create(title,{assistant:{id,name,job}})` 持久化；`applySessionChatIdentity` 助理分支设胶囊/`__activeAssistant`；`loadActiveSessionTranscript` 占位「给 <助理名> 发消息…」；`ui_v16` 副标题用助理角色；刷新 Bot 不回滚、切回普通会话恢复 Bit Bot | 真机三步切换验证 `shots/2026-12-17-r128-assistant-identity.png`；`prove_assistant_pack` 42/0；gate 66/67 | 实现 |
| P1 | 助理包 v1 后续⑤：助理会话的回合带上 `assistant.style/skills`（当前回合仍走默认内核） | next | 会话带 `assistant.id` 时，turn 入口注入对应助理包 style/skills（或 hooks/mcp 授权面），无包会话不变 | 第 128 轮日志未完成项；`applySessionChatIdentity` | 产品 + 实现 |
| P0 | 新用户走查（第 129 轮）：「授权并启用」一键授予全部权限，与「权限逐项授予」文案矛盾，危险权限无白话确认 | next | 启用前弹白话权限确认：逐项列出（读你的文件/联网/在本机运行命令…），可只勾部分或取消；只授予勾选项 | 第 129 轮真机 `shots/2026-12-17-r129-pack-enabled.png`；`docs/assistant-pack-v1.md` §1 | 产品 + 实现 |
| P1 | 新用户走查（第 129 轮）：`routines`（晚间复盘 21:00）安装后界面不可见、不进定时任务 | next | 助理包行展示 routine 摘要（如「每天 21:00 晚间复盘」），启用时询问是否注册，停用/卸载摘除 | 第 129 轮真机；`docs/assistant-pack-v1.md` §5 | 产品 + 实现 |
| P2 | 新用户走查（第 129 轮）：已装包行显示内部 id + 版本偏吵；示例包「每日复盘」可作回归样例 | done（第 131 轮） | 行标题改「名字 · 版本」，id 收到悬停 title；E11 钉住标题不含 id 插值 | `shots/2026-12-17-r131-row-title-tooltip.png`；`prove_assistant_pack` E11 | 实现 |
| P0 | 新用户走查（第 129 轮）：「授权并启用」一键授予全部权限，与「权限逐项授予」文案矛盾 | done（第 130 轮） | 启用前弹 `#ca-perm-modal` 白话权限确认：逐项 checkbox（默认勾选）、只授予勾选项、少勾拦下并提示、可「先不启用」/Esc/点遮罩取消；无权限包给直接启用说明；三语 6 键 | 真机 `shots/2026-12-17-r130-perm-confirm.png` / `r130-perm-enabled.png`；`prove_assistant_pack` 48/0；gate 66/67 | 实现 |
| P2 | 新用户走查（第 129 轮）：助理包行不显示定时安排 | done（第 130 轮） | `caRoutineWhen`/`caRoutineSummary` 把 cron 说成「每天 21:00 / 每周一 09:00」；内置/已装行都显示「定时：…」；三语 `caRoutineLabel` | 真机行文本；`prove_assistant_pack` E10d | 实现 |
| P1 | 助理包定时真正接入定时任务 | next | 启用带 routines 的包时按行摘要确认是否注册到 routines；停用/卸载摘除；不默认自动跑。**前置阻塞（产品拍板）**：现有 routines 是 room 作用域（`host_ffi.listRoomRoutines`/`roomId` 必填），需先定 routine 触发落到哪个助理会话/群；再做启用注册、停用/卸载摘除、UI 确认 | 第 131 轮日志未完成项；`docs/assistant-pack-v1.md` §5；`hosts/shared/host_ffi.js` listRoomRoutines | 产品 + 实现 |
| P0 | 第七轮走查 P0-1：「一句话 → 成稿」跑不通（第一棒被 missing_handoff 判死、连撞 3 次 0 产物） | done（第 133 轮） | ① 收尾四行改软约定：缺收尾只记 `soft_handoff` 仍放行，`room_context` 缺失才硬失败 `handoff_parser_missing`；② 判失败保留 `failed_draft` 并在失败卡折叠展示/复制；③ 失败卡只留一条主动作「让它重写一次」（一键发白话重写请求）；④ 重试按失败码与次数分策略；界面去「交接/下一棒/重派」行话 | 真机 `shots/2026-12-17-r133-fail-card.png`；`prove_box_pack_list` 25/25（B6e/B6e'）；`prove_agency_qa_verdict` 18/0；gate 66/67 | 实现 |
| P0 | 第七轮走查 P0-2：进度口径自相矛盾（指挥台「2 件已完」vs 任务行「未完成 · 已交回 0/1」） | done（第 134 轮） | 任务终态统一 成功/没跑通/在跑/等你；「成功」只算真产出可用产物（`taskDelivered`）；失败单列「没跑通 N」+ 一句话原因（服务端 `outcome_reason`，去行话截 48 字）；顶部、任务行、胶囊读同一个 `task_view.outcomeStats/outcomeOf`；同屏无「已完 2 vs 未完成 ×2」 | 真机 `shots/2026-12-17-r134-command-outcome.png`、`shots/2026-12-17-r134-room-capsule.png`；`hosts/shared/task_view.js`、`command_center.js`、`ui_v16.js`、`surface.js`、`index.html`；`prove_decision_loop` 24/0（P02-1..7）；`prove_mobile_task_client` 101/0（MT-06 补 outcome/outcome_reason）；gate 66/67；日志第 134 轮 | 产品 + 实现 |
| P1 | 第七轮走查 P1-3：「待发几篇 / 在哪」四处数字不一 | done（第 137 轮） | 给「待发」唯一定义并让主按钮直接打开那 N 篇列表；每篇标状态（已发布 / 已进草稿箱 / 本机已排版 / 缺件）；验收：数量与各视图一致，点主按钮看到的就是那 N 篇 | 第七轮走查 P1-3 原文 | 产品 + 实现 |
| P1 | 第七轮走查 P1-4：定时任务内部提示词原文做任务名；守护没起界面不说 | done（第 137 轮） | 用一句话概括任务名；`routine-daemon ok=false` 时界面黄条「定时器没开启，任务不会按时跑 · 一键开启」；统一入口；验收：无提示词原文；守护关闭时界面可见并能一键开 | 第七轮走查 P1-4 原文 | 产品 + 实现 |
| P1 | 第七轮走查 P1-5：应用 2 次崩溃（Network service / GPU exit 15），第二次 listen EADDRINUSE 18765 | done（第 138 轮） | 崩溃后自动拉起并提示「已恢复，刚才任务中断可续跑」；启动先等端口释放；验收：强杀后能自动恢复且端口不冲突 | 已完成（与 G-08 同）：run_state 记录非正常退出与上次群聊/会话，重启恢复条「已恢复，刚才那轮中断，可以接着跑」+「去接着跑」点回原会话；`kill -9` 两次真机验证通过（`shots/2026-12-17-r138-recovery-bar.png`）；启动 `waitPortRelease(18765,9000)` + EADDRINUSE 重试，重启日志无端口冲突；gate 66/67；日志第 138 轮 | 实现 |
| P2 | 第七轮走查小文案 3 条：「发布前核对：还差几项」→「还差 1 项：去后台点发表」；成功标准「五棒过验收」「media_id」→ 五步 / 草稿箱里有这篇；需求卡明确「建单=让团队接力做 / 忽略=只是聊一句」 | done（第 139 轮） | 按走查原文逐条改展示层文案，同步 `prove_copy_contract` / `prove_agency_qa_verdict` 断言 | 已完成：新增 `rcVerdictPlain` →「还差 1 项：去公众号后台点发表」/「还差 N 项」；`mkPlainText` 成功标准人话化（「草稿箱里有这篇；还没群发」「五步过验收；至少 1 篇进待发」），欢迎页两处 + 市场同源；需求卡 `.bic-hint`「建单：让团队接力去做 · 忽略：只是聊一句（不留单）」三语齐；真机两张截图 `r139-welcome-plain.png`、`r139-card-hint.png`；`prove_copy_contract` 16/0（CC-16）、`prove_agency_qa_verdict` 34/0；gate 66/67；日志第 139 轮 | 实现 |
| P0 | 第八轮走查 G-01：坏链校验误杀正常 Markdown 链接（1445 字完整成稿被判「没有产出可用产物」） | done（第 135 轮） | 解析器先拆 Markdown `[文字](目标)`（只校验目标；目标含非 ASCII 才判坏），裸 URL 遇中文标点/文字截断再判；坏链/链接数不足纳入质量闸重试；失败卡有草稿时主按钮「用这篇 · 存为草稿」，一键落成公众号本机草稿进产物；真坏链仍判红（G2-04 / G2-10） | `hosts/desktop/room_orchestrator.js`、`product_surface.js`、`index.html`、`ui_v16.css`；`prove_agency_qa_verdict` 23/0（G-01 行为/静态/三语）；真机 `shots/2026-12-17-r135-adopt-draft.png`；gate 66/67；日志第 135 轮 | 产品 + 实现 |
| P0 | 第八轮走查 G-02：重试口径矛盾（「第 2 次尝试（最多 3 次）」vs「试了 2 次」）+ 一键重写伪装成用户消息 | done（第 135 轮） | 失败卡次数统一成「试了 n 次，到上限了」/「试了 n 次，先停下（重试修不了这种问题）」/「第 n 次没跑通（会自动再试，最多 m 次）」；可重试的坏链类跑满 3 次；一键重写走 `internal:true` → 落系统行（不画用户气泡、原文留 `internal_prompt`） | `product_surface.js`、`room_dispatch.js`、`main.js`、`index.html`；`prove_agency_qa_verdict` 23/0；真机失败卡头「试了 2 次，先停下（重试修不了这种问题）」；gate 66/67；日志第 135 轮 | 产品 + 实现 |
| P0 | 第八轮走查 G-03：「用它开聊」从需求台打开后主区仍停需求台（看不到开场白/回复） | done（第 136 轮） | `openAssistantPackChat` 结尾强制切到对话视图（移 `v16-issues-view`、显示 `#log`、滚最新），覆盖需求台/指挥台/连接应用/弹层所有入口；加门禁：需求台→连接应用→用它开聊→可见 greeting | 已完成：`openAssistantPackChat` 走 IIFE 导出 `window.__bitbotSetView("chats")` + DOM 兜底，转录前后各切一次并滚到底；根因修复 `ui_v16.syncIdentity` 无活跃群时不再按胶囊名字反查旧群（否则退群还原群名→切视图又点回旧群顶掉新会话）；真机：内容团队群聊→需求台→连接应用→每日复盘「用它开聊」→ `body` 无 issues/room 类、`#log` 可见并显示开场白、占位「给 每日复盘 发消息…」，内置内容团队同样通过（`shots/2026-12-17-r136-packchat-visible.png`）；`prove_agency_qa_verdict` 27/0；gate 66/67；日志第 136 轮 | 产品 + 实现 |
| P1 | 第八轮走查 G-04：失败卡草稿内层滚动+底部条常驻，复制按钮被裁切 | done（第 136 轮） | 草稿改整卡展开/抽屉、去嵌套滚动；底部价值回填条可收起不占聊天高度；配合 G-01「用这篇」 | 已完成：`.room-qa-draft-body` 去 240px 内层滚动（整卡展开 overflow visible）；`.room-qa-draft-tools` 把「复制」提到 `<pre>` 前；草稿展开 toggle 时自动收起 163px 底部价值条（`is-folded` 压成一行 ~19px）；真机 `elementFromPoint` 命中复制按钮自身、草稿 pre 920px 全展开（`shots/2026-12-17-r136-draft-expanded.png`）；`prove_agency_qa_verdict` 27/0；gate 66/67；日志第 136 轮 | 实现 |
| P1 | 第八轮走查 G-05/G-06：「待发」唯一定义与数字一致；主 CTA 直达待发列表；旧失败轮折叠 | done（第 137 轮） | 全站「待发」同一数据源（已发布/已进微信草稿箱/本机已排版/缺件），点数字开那 N 篇；主 CTA 打开待发列表；群聊首屏旧失败轮折叠 | 已完成：`wechat_human_board.pendingInventory` 唯一定义（可发但未发=已在微信草稿箱+本机已排版；缺件/还在写/已发布/移除也列清）；真实数据 9 篇待发（草稿箱 6 + 本机已排版 3；缺件 1、还在写 1、已发布 3、移除 2）；欢迎主按钮「查看待发清单 · 9 篇待发」点开 `#pending-sheet`（标题「待发清单 · 9 篇待发」，分 待发 9/缺件 1/还在写 1/已发布 5）；指挥台改「待发清单」计数 9 + 底部「查看全部待发（9）」开同一清单，今日卡同源；群聊旧失败轮折叠为 `.room-old-fails`「历史 2 轮没跑通（点开看）」内含 2 张旧卡，首屏只留最新 1 张失败卡（`shots/2026-12-17-r137-pending-sheet.png`、`r137-room-oldfolds.png`、`r137-command-pending.png`）；`prove_agency_qa_verdict` 30/0、`prove_copy_contract` 15/0；gate 66/67；日志第 137 轮 | 产品 + 实现 |
| P1 | 第八轮走查 G-07：定时任务白话名 + 真实清单页 + 守护未开黄条一键开启 | done（第 137 轮） | 任务名用一句话概括；「查看全部定时任务」打开真实清单；`routine-daemon ok=false` 时黄条「定时器没开启，任务不会按时跑 · 一键开启」 | 已完成：新增 `hosts/shared/routine_name.js`（提示词→白话任务名：「改一遍已有稿子」「每日复盘」），指挥台 duty 行/群资料列表/归档行/清单页全用；底部「查看全部定时任务」开 `#routine-sheet` 真实清单页（按群分组、白话名、下次/已完成/暂停/@daily、可去管理）；`daemon.status` 返回实时 `alive` + `desktop_sweep`，黄条只在守护与桌面兜底都没开时显示「定时任务没开启，任务不会按时跑 · 一键开启」；`daemon.ensure` 支持 `manual:true` 人手一键开启不被 `DAEMON_AUTOSTART=0` 拦；真机：杀守护 + `BITBOT_DESKTOP_SWEEP_MS=0` → 黄条出现（`r137-daemon-warn.png`），点一键开启 → 守护拉起 `alive=true`、toast「定时器已开启，任务会按时跑。」、黄条消失；清单页 `r137-routine-sheet.png`；gate 66/67；日志第 137 轮 | 产品 + 实现 |
| P1 | 第八轮走查 G-08：崩溃自恢复 + 恢复提示 + 启动等 18765 端口释放 | done（第 138 轮） | 崩溃后自动拉起并提示「已恢复，刚才那轮中断，可续跑」；启动先等端口释放；验收：强杀后能自动恢复且端口不冲突 | 已完成：`main.js` initCrashRecovery/child-process-gone/render-process-gone + recovery IPC；`preload.js` `bitbot.recovery`（走 invoke 岔路口）；`index.html` `#recovery-bar` 恢复条与「去接着跑」（按 active_session 点回 `.sess-row[data-session-id]`）；真机 `kill -9` 两次重启恢复条可见并点回会话 `sess-d8086cb1`，重启日志 `cn-inbound listening=true port=18765` 无 EADDRINUSE（`r138-recovery-bar.png`）；`prove_agency_qa_verdict` 33/0；gate 66/67；日志第 138 轮 | 实现 |
| P2 | 第八轮走查 G-09/G-10：助理回复展示依据/能力；在办需求 #57 进度说明 | done（第 138 轮） | 回复下方展示读了哪些文件/是否调用连接，没做不说「我去查」；在办需求显示最近动作/下一步/可催办或取消 | 已完成：新增 `turn_evidence.js` + `assistant_turn_context.js`（助理包 style/skills/routines 真注入 + 诚实规则），turn/regenerate 落库挂 evidence（sessions.js 与 append IPC 双处保留）；回复下方 `.msg-evidence` 可展开逐项 ✓/✗（无调用明说「这一轮没有读文件，也没有调用连接或命令」），真机验证通过（`r138-evidence.png`）；`issue_progress.js` UMD 进度状态（#57 → waiting_start「已认领，还没开始动手」+ 最近动作 + 下一步 + 「催一下」/二次确认「取消这单」，CLI/runtime/IPC 三路打通），真机进度卡通过（`r138-issue-progress.png`）；gate 66/67；日志第 138 轮 | 产品 + 实现 |
| P0 | 第九轮电脑操作走查 H-01：kernel_timeout 后用户消息/本轮进度整段消失，英文内核错误串到 Bit Bot 私聊 | done（第 140 轮） | 超时也保留用户消息与已完成步骤；在发起会话用白话收尾+重试+技术详情折叠；错误只写回发起会话 | 已完成：`main.js` `buildTurnFailureResult` 兜底落库（error_code/technical_detail/retryable/host_notice/progress_steps），`bitbot:turn` try/catch + 无 messages 内核失败兜底，`sessions.js`/append IPC 双处保留；`index.html` `appendMsgTech` 折叠已完成步骤/技术详情 + 恢复失败轮重试按钮，`runUserTurn` 记录 `turnSessionId` 防串会话、错误白话收尾。真机：IPC 写入失败轮→重启→显示「这一轮已完成 2 步」+技术详情+「这轮没跑完。重试」无 Bot 头像（`shots/2026-12-17-r140-timeout-plain.png`）；`prove_agency_qa_verdict` 35/0；gate 66/67；日志第 140 轮 | 实现 |
| P0 | 第九轮电脑操作走查 H-02：一轮只读 Shell 拆成 3+ 次逐条确认，原文 JSON+开发机绝对路径+英文 Shell | done（第 140 轮） | 只读命令合并为一次授权；白话写要做啥；提供「仅这一次 / 只读命令本次会话都允许 / 不允许」；原始命令收进详情 | 已完成：新增 `hosts/shared/shell_approval_plan.js`（只读分类+白话摘要，拒绝命令替换/写重定向/find -delete/sed -i 等）；`main.js` `resolveProductApproval` 标 readonly/plain_summary/source，会话只读授权命中直接放行，`bitbot:loop-approval:answer` 支持 `allow_readonly_session`；审批条主文「它想在你电脑上看一下（只读）：data/wechat-mp 里有哪些文件」+ 三按钮 + 原始命令折叠；真机截图 `r140-approval-card.png`；`prove_agency_qa_verdict` 35/0；gate 66/67；日志第 140 轮 | 实现 |
| P1 | 第九轮电脑操作走查 H-03：审批条跨会话仍显示在别的会话底部且不标来源 | done（第 140 轮） | 标「来自 公号主理人 · 今晚一篇」+ 可跳到发起会话；不在发起会话时改顶部轻提示「有 1 条命令等你确认」 | 已完成：审批卡来源行 + `renderLoopApprovalPlacement` 按 `currentApprovalCard/__bbGetActiveSessionId` 判断同会话/别处；别处隐藏底栏显示 `#approval-elsewhere` 顶部轻提示+「去看看」，`goToLoopApprovalSession()` 回发起会话并恢复审批条；真机切会话→顶部提示→点去看看回到发起会话（`r140-approval-elsewhere.png`）；`prove_agency_qa_verdict` 35/0；gate 66/67；日志第 140 轮 | 实现 |
| P1 | 第九轮电脑操作走查 H-04：定时任务「一键开启」只弹红条 `BITBOT_ROUTINE_DAEMON_AUTOSTART=0`、黄条仍在 | done（第 141 轮） | 白话+下一步（重启再来点/去设置打开），env 名进详情；能开就直接开 | 已完成：`main.js` 失败返回 `error_code/technical_detail`；`renderDaemonWarn` 点击后复读 status，`r.ok && alive2` 才报成功；失败 toast 白话+下一步、原始 env 收进 `details.dw-tech`「技术详情」；真机 `AUTOSTART=0 SWEEP=0` 下杀守护黄条出现→点一键开启 `alive=true child_pid=52638` 黄条隐藏；三语齐；`prove_agency_qa_verdict` 36/0；gate 66/67；日志第 141 轮 | 实现 |
| P1 | 第九轮电脑操作走查 H-05：场景包会话未绑定助理身份（占位仍「给 Bit Bot 发消息…」，落盘无 `assistant` 字段） | done（第 141 轮） | 场景包开助理会话走同一 `sessions.create(title,{assistant})` 绑定入口；回归：场景包→开写→占位「给 公号主理人 发消息…」且落盘带 assistant | 已完成：`runWelcomeScene` 传 `assistantMeta:{id:bot.id,name, job}` → `openBotDmReady` 以 `{assistant}` 创建会话；`applySessionChatIdentity` 命中 Bot 时保持 `activeBotId=asBot.id`；真机点今晚一篇：`sess-0afc7269` 落盘 `assistant:{id:"bot-5b6dd3",name:"公号主理人",job:"公众号运营"}`，占位「给 公号主理人 发消息…」，回复正常 2 条（`r141-scene-assistant.png`）；自测会话已删；`prove_agency_qa_verdict` 36/0；gate 66/67；日志第 141 轮 | 实现 |
| P1 | 第九轮电脑操作走查 H-07：欢迎卡「输入你自己的回答…」与底部「给 Bit Bot 发消息…」两个输入框并存 | done（第 141 轮） | 同一时刻只留一个输入框（欢迎卡内联输入并入底部输入或隐藏其一） | 已完成：删除 `welcomeMarkup` 的 `.wc-own/#welcome-own` 与 `ui_v16.js` 旧回车桥接；真机欢迎页 `#welcome-own` 0 个、`#composer textarea` 1 个、场景包 3 按钮可见（`r141-welcome-single-input.png`）；`prove_agency_qa_verdict` 36/0；gate 66/67；日志第 141 轮 | 实现 |
| P2 | 第九轮电脑操作走查 H-06：欢迎卡成功标准行话（media_id / 凭证 / 五棒 / 每棒【交接】/ 闸口） | done（第 139/147 轮） | `mkPlainText` 成功标准人话化：「草稿箱里有这篇；还没群发」「五步都通过检查；至少 1 篇进待发」，欢迎页两处+市场同源 | 已在第 139 轮完成主干；第 147 轮把残留「五步过验收」「卡点闸口」再收成「五步都通过检查」「卡在哪一步」；`prove_copy_contract` 16/0 | 实现 |
| P1 | 第九轮电脑操作走查 H-09：专用实例 22:52:33 再崩（GPU exit_code=15 + Network service crashed，今日第 5 次） | done（第 142 轮） | 用当前构建复测 138 轮崩溃自恢复：启动时若有非正常退出显示「已恢复，刚才那轮中断，可以接着跑」+「去接着跑」回到原会话；启动等 18765 释放 | 已完成复测：HEAD `aa3f4191` 当前构建连续 `kill -9` 两次重启，boot 日志 `crash-recovery detected previous unclean exit` + `cn-inbound listening=true port=18765` 无 EADDRINUSE；恢复条「已恢复，刚才那轮中断，可以接着跑」+「去接着跑」两次都出现，点击后回到 `sess-2282725c` 且恢复条收起（`r142-recovery-bar.png`、`r142-recovery-retest.png`）；本轮无源码改动；日志第 142 轮 | 实现 |
| P0 | 第十轮电脑操作走查 I-03：点开头写后 Bot 调 `wechat_mp`×2 需要确认，但 `#loop-approval` 全程 display:none、无任何确认入口，约 3 分钟超时且文案固定「等你确认等太久」，点重试复现 | done（第 143 轮） | `wechat_mp` 等工具的确认请求必须落到可见审批条（同 Shell 一套：白话「要调用 微信公众平台（wechat_mp）去…」+ 仅这一次/本次会话允许/不允许 + 来源会话+bot）；超时文案按真实原因（等确认 vs 工具卡住）；没弹审批前别判「等太久」 | 已完成：新增 `wechat_approval_plan.js`（只读静默/写动作白话）；`agent_loop_product_wire` 公众号工具执行前走 `requestApproval`，只读静默、写动作弹同卡；`main.js` `wechatTurnGrants/wechatSessionGrants` 支持仅这一次/本次会话允许/不允许并清授权，超时按 `awaitingApproval` 区分「等你确认等太久」vs「这一步卡住了：工具过了很久也没返回」；`index.html` 主文「它想用公众号做这一步：…」+「本次会话允许」+ 等待回执文案改「还没收到回执，正在等回应」；`host_ffi` 只读公众号调用免写队列；`wechat_mp` 接口 20s 超时、`wx_card_render` load/capture 各 15s、`wechat_cover` Chrome 20s、单次公众号工具 60s 超时；真机：卡可见（`shots/2026-12-18-r143-wechat-approval.png`）、仅这一次后整轮完成、本次会话允许后下一轮不再弹、不允许如实停手；`prove_agency_qa_verdict` 37/0；`prove_wechat_pipeline` 113/0；`moon test` 460/460；日志第 143 轮 | 实现 |
| P1 | 第十轮电脑操作走查 I-04：点「重试」把同一句用户话再落一遍库（sess-86ed87a2 6 条里同句+同超时各 2 份） | done（第 144 轮） | 重试复跑同一 user mid/幂等 key 不追加用户气泡；旧失败轮折叠或替换 | 已完成：Host 收到 `retryOf` 后不再落第二条 user 行，回执复用原用户消息 id；渲染端不新增用户气泡、不铸新台账，旧失败助手行与重试条折叠；`prove_agency_qa_verdict` 38/0 | 实现 |
| P1 | 第十轮电脑操作走查 I-05：消息旁红色「!」却配文「已送达」；「这轮没跑完/重试」渲染到消息列外左缘；「已完成 1 步」与「这轮没跑完」同屏 | done（第 144 轮） | 单一状态（未送达=!+「没送达（你的话还在）」；已送达=✓✓）；失败块放助手气泡尾部同列宽；统一「只完成 1 步，没跑完」 | 已完成：去掉绿勾上叠加的「已送达」备注；失败步骤改「只完成 N 步，没跑完」；失败块限定 760px 对话列宽并左对齐；失败助手行标 `turn-failed` | 实现 |
| P1 | 第十轮电脑操作走查 I-01：待发清单「看稿」被清单弹窗压住（z 90 > 预览 80）→ 屏幕无变化 | done（第 144 轮） | 开预览先关清单或提预览 z | 已完成：打开成稿预览前关闭待发清单；预览弹窗层级抬到 z=91；真机复验清单 `none`、预览 `flex`、层级 91 | 实现 |
| P1 | 第十轮电脑操作走查 I-02：「先跟 Bit Bot 单聊」落到「公号主理人」DM | done（第 144 轮） | 改文案或改落点，点完要有明确变化 | 已完成：欢迎卡 DM 入口改为复用通用空白会话流程，身份回默认 Bit Bot；真机复验新会话标题「新建对话」、无 assistant 绑定、占位「给 Bit Bot 发消息…」 | 实现 |
| P1 | 第十轮电脑操作走查 I-10：需求台 #57 在办需求无催办/取消/任何入口（138 轮承诺未落地）；I-09 需求台先闪空态 1.5s 再出内容 | done（第 145/147 轮） | 在办列表行与详情都给催办/取消；首屏去空态闪烁 | 已完成：#57 列表行直接显示「催一下/取消这单」，行点击按摘要打开详情；I-09 列表未回来前先显示「读取中…」，不再先闪「还没有在办的需求」空态 | 实现 |
| P1 | 第十轮电脑操作走查 I-11/I-12：内容团队群同屏计数打架（0 成功/3 没跑通 vs 已交回 2 份/第 1、2 步过了）与行话/机器路径（第 1 棒、3 棒边界、落盘路径 /workspace/…、证据 /Users/…、L3 价值回填、数据窗口 26h、阅读 1（还在长）、人味 100） | done（第 145 轮） | 步骤级计数与交付份数分开；群聊展示去行话/去绝对路径 | 已完成：步骤卡改「已走完 N 步」；渲染层隐藏本机路径并把棒次/本棒/下一棒改成白话；状态板去掉 L 级、数据窗口、人味等内部说法；真机群 DOM 扫描 0 条路径/行话 | 实现 |
| P1 | 第十轮电脑操作走查 I-06/I-07/I-08：指挥台历史旧群不再冒充真实群；失败原因按失败码白话；定时任务清单可暂停/继续/删除并显示提示词；助理包例行标注未接入调度 | done（第 146 轮） | 群数按真实群列表统计；旧群历史任务兜底「历史任务」；失败原因去掉交接/棒次/坏链内部说法；弹窗内暂停/继续/两下确认删除/提示词摘要；助理包例行与 host 调度例行消歧 | 第 146 轮；截图 `shots/2026-12-18-r146-routine-sheet.png`、`shots/2026-12-18-r146-assistant-pack.png`；群名重复消歧未在当前数据复现，留后续产品/数据拍板 | 实现 |
| P2 | 第十轮电脑操作走查 I-13/I-14 + H-06 收尾：群底「打开成稿」跳系统 Chrome 开 file://（统一应用内预览）；侧栏群名悬停原生 tooltip 露内部 bot id；成功标准余「五步过验收」「卡点闸口」 | done（第 147 轮） | 统一应用内预览；tooltip 去内部 id；两处再白话 | 第 147 轮；群底「打开成稿」复用应用内成稿预览弹层；侧栏 tooltip 只保留群名/人数；成功标准转「五步都通过检查」「卡在哪一步」 | 实现 |
| P0 | ADR 0016 / architecture-health P0：preload 顶层 `sendSync("bitbot:runtime:config")` 阻塞首屏；main.js `ensureCnInbound()` 判活等待拖住后续初始化；首轮 `ListMachines` 串行到 boot() 末尾机器区才第一次有内容 | done（第 148 轮） | 异步运行时配置（未配置走 IPC、已配置走 HTTP）；inbound 判活与窗口加载并行；机器列表本地缓存先渲染再刷新 | 第 148 轮；`preload.js` 配置改 `ipcRenderer.invoke`/`ipcMain.handle` + `loadRuntimeConfig`，AH-06 基线 1→0；`main.js` inbound 改并行调度 + DS-11；新增 `machine_list.js` + boot 缓存先画，AH-03/04 基线下调（1678320→1677181 / 1604561→1603422），main.js 7511→7510 | 实现 |
| P1 | ADR 0016 / architecture-health P1 第一步：拆 index.html —— 374KB 三语词典 WAVEG_I18N 内联在主脚本里（内联总量 1.68MB、单块 1.60MB） | done（第 149 轮） | 词典外移到独立 JS（window.__bitbotI18nDict）并在主内联脚本前加载；内联基线同步下调，门禁读取面适配 | 第 149 轮；新增 hosts/desktop/i18n_dict.js（6778 行 / 374353 bytes，三语各 2239 键）；index.html 37476→30707 行（1937240→1563713 bytes），内联总量 1677181→1303397、最大块 1603422→1229638；AH-03/04 下调 + 新增 AH-11/AH-11a（21/0）；新增 scripts/lib_ui_source.js 适配 ~45 个 prove 门禁 + smoke_grok_desktop_parity.sh；package.json 补 machine_list.js/i18n_dict.js；真机 CDP 三语切换与 banner/机器列表/runtime.ready 正常 | 实现 |
| P1 | 集成 Freefall 操控电脑内核到 BitBot computer_use（macOS 原生 AX/Quartz 后端、四模式、安全闸、MCP） | done（第 165 轮） | 不移植模型/STT/Overlay，只落执行/安全/观察；macOS 行语法路由到新后端、其他命令保持 box_chrome；dry-run/guide/background/drive + 拒绝/确认/锁/急停；门禁与单测 | 第 165 轮：`scripts/cu_freefall/*` + `scripts/host_freefall_cu.py` + `scripts/host_box_chrome_cu.py` 路由 + `scripts/prove_freefall_computer_use.mjs` 29/0 + 单测 30/30 + `docs/freefall-computer-use.md`；`moon test` 460/460；真机 probe/AX/ax-press 验证；未改 host_ffi.js | 实现 |
| P1 | Freefall 演示暴露的三处真实缺陷：AX 元素名顺序不一致、target_app 缺失静默回退前台、MCP 中文 Content-Length 帧死锁 | done（第 166 轮） | 元素名规则统一并带 pid；指定目标 App 不存在时 fail-fast；MCP 读写按 UTF-8 字节帧 | 第 166 轮：单测 32/32、`prove_freefall_computer_use` 29/0；真机 background AX 输入+点击演示与 MCP 中文指令全通 | 实现 |
| P1 | Freefall 操控内核去 Python 化：控制核迁到 Node/JS（`hosts/shared/cu_freefall`），移除本轮新增 Python，Swift 辅助程序预编译进安装包 | done（第 167 轮） | 不引入 Python 运行时与 swiftc 依赖；安装包新增约 190KB 预编译二进制（当前 arm64），JS 复用应用 Node 运行时 | 第 167 轮：新增 9 个 JS 模块 + 32 条 JS 单测（全过）；删除 `scripts/cu_freefall/` 与 `scripts/host_freefall_cu.py`；`host_ffi.js` 内联 1 行路由保持 29498 基线内；`package.json` extraResources→cu-mac；`prove_freefall_computer_use` 32/0；真机 `BitBotDemo` ax-type+ax-press 验证「clicked count=3」；文档更新 | 实现 |
| P1 | Freefall 集成优化与真实缺陷修复：`focus "App"` 误拒、锁竞争误删 stop、wait 不可打断、el_type 盲打、MCP stop 排队停不下来、Host outcome 字段/并发 env 串味、非 arm64 ENOEXEC | done（第 168 轮） | stop 永远即时生效；el_type 聚焦失败不盲打；Host 保留 backend/done 等 outcome 字段且不改进程 env；非 arm64 跳过随包 arm64 helper 回退 swiftc | 第 168 轮：`commands/safety/driver/host_adapter/mcp_server/cli/swift_helper/host_ffi` 修复；单测 38/38；`prove_freefall_computer_use` 34/0（新增 FF-09e 越队急停、FF-12 Host 真路由）；干净真机 `BitBotDemo` focus/ax-type/ax-press + done 通过（clicked count=1）；文档更新 | 实现 |
| P1 | Freefall 安全与诚实性收口：el_type 危险文本被风险目标 confirm 盖住可绕过硬拒绝、Host env 快照漏全局 env、先探测后拿锁、focus "App" 后 #N 用旧前台元素表、纯散文静默 ok、Host 外层拒绝仍 ok:true | done（第 169 轮） | 危险文本硬拒绝优先于目标确认；每次调用 env 快照自洽（mode/target/risky/stop/lock 不回落全局）；live 先拿锁再探测；首行 focus 先解析目标 pid 取表；无可执行命令报 no_commands；Host 结果 ok 反映 denied/needs_approval/stopped/fatal | 第 169 轮：`safety/driver/host_adapter/host_ffi/cli` 修复；单测 44/44；`prove_freefall_computer_use` 35/0（新增 FF-12b 拒绝 ok:false）；真机无 `--target-app` 仅 `focus "BitBotDemo"` 完成 ax-type+ax-press（target_pid=19752，clicked count=1）；文档/日志更新 | 实现 |
| P1 | Freefall 遗留项：Intel x86_64 无预编译 helper；未验证 `extraResources/cu-mac` 真实打包布局 | done（第 170 轮） | helper 升级 universal（arm64+x86_64）且 Intel 直接命中随包二进制；真实 `electron-builder --dir` 产物中 helper 路径/架构/执行与 asar 排除均验收 | 第 170 轮：universal helper 385,056 bytes（ad-hoc 签名，x86_64 切片静态验符号/依赖/签名，arm64 真机 `BitBotDemo` 通过）；`swift_helper.js` 允许 `arm64/x64`；门禁加 FF-10a2/FF-10f→37/0、单测 44/44；`electron-builder@26.18.0 --dir` BUILD_RC=0，`Resources/cu-mac/bitbot_cu_mac` probe ok、`app.asar` 无 `cu_freefall/bin` 重复；真机真机演示 target_pid=60674、clicked count=1；全套门禁+moon test 460/460（仅既有 `app_main.js` AH-05 未碰） | 实现 |
| P1 | Freefall 深度审计：急停 act 仍 ok:true/MCP isError:false、MCP `allow_risky:"false"` 真值化、MCP 队列 handler 异常卡死、风险 drag 无 confirm、focus 切换/失败旧元素表误操作、AX 回退成功残留旧错误、emoji 代理对被分块截断、`rm -r -f` 漏拒、CLI 失败仍退出 0 | done（第 171 轮） | 急停返回 ok:false/stopped:true 且 Host/MCP/CLI 不包装成功；allow_risky 只认 boolean true；队列逐请求兜异常；drag 起点走风险 confirm；focus 换目标/失败后旧 #N 拒绝为 stale_element_table；回退成功 error 清空；JS+Swift 按 grapheme/Character 分块；rm 拆参数/长参数递归强制拒绝；CLI 非 ok 退出 1 | 第 171 轮：`driver/mcp_server/events/safety/host_adapter/cli/bitbot_cu_mac.swift` 修复并重编 universal helper 412,768 bytes；单测 51/51；门禁 38/0（新增 FF-09c2、FF-09e 急停 ok:false、CLI 非零断言）；真机 `BitBotDemo` target_pid=2693 中文+emoji ax-type/ax-press 通过，Swift `act` unicode 事件读回 `HAS_SEQ=true`；全套门禁+moon test 460/460（仅既有 `app_main.js` AH-05 未碰） | 实现 |
| P1 | 菜单缺「重新加载」且旧进程运行的不是最新代码：第 117/118 轮裁剪菜单把 Reload 移除；pid 3552 启动早于 Freefall 共享模块修改 | done（第 172 轮） | 菜单补回刷新入口（重新加载/强制重新加载，双语），不撑破 AH-05；重启加载最新代码并真机验证菜单 | 第 172 轮：新增 `hosts/desktop/app_menu.js` 抽出菜单模板并补「视图」组（role reload/forceReload），`main.js` 5014→4927 行、AH-05 基线 5015→4928、package 白名单补 app_menu.js、prove_app_identity 新增 ID-05d（36/0）；重启新 pid 84288 使用 `~/.moon`，osascript 读到菜单 `Apple, Bit Bot, 编辑, 视图, 窗口` 与子项 `重新加载, 强制重新加载`；架构 22/1（仅既有 app_main.js）、desktop_start 12/0、check_harness 128/0 | 实现 |
| P0 | 产品体验与能力未重规划：对外仍是团队/群/需求台/Freefall 等技术概念，公众号闭环散在旧待发清单与输入卡工作条里 | done（第 173 轮） | 三屏闭环成为主路径（今天 / 稿子 / 草稿箱），能力按 S0–S3 分层，启动默认落今天，所有动作读真实数据 | 第 173 轮：新增 `docs/product/product-replan-2026-12.md`、`features/content_studio.js/.css`，左轨 `#app-rail-studio`，欢迎 CTA 捕获进三屏；真机验证今天事实 6/3/2/1、稿子详情 1181 字/1 图/4 动作、草稿箱四段 6/3/2/3 与回填输入、写下一篇预填；`prove_content_workbench` 152/0（B112）、identity 36/0、desktop_start 12/0、architecture 22/1（仅既有 app_main）、check_harness 128/0、moon test 460/460 | 实现 |
| P0 | 首启空状态与配置引导（replan 174）：无凭证/无内容时工作台尚未引导配置模型与公众号；无 board 时仅回退原界面 | in_progress（174a 完成规格与只读审计；176b 已接 readiness 三态卡片与既有入口；177a 已补 VM 分类夹具与看板不可用诚实态；178a 已补 CLI 空数据根三态夹具；179a 已补 dry-run / 40164 受限分支夹具；180a 已补 UI 合同静态差账 B117；181a 已把受限条件接入桌面 readiness 分类与空态卡片；182a 已补已有稿件今天屏非打断式受限提示；183a 已补 blocked 夹具与三类受限已有稿件提示断言；176c 待补两步配置表单、Electron CDP 六态真机复验与 AR-01~AR-06 闭环） | 干净安装首次启动落在今天屏的空状态；两步引导模型 Key 与公众号连接，不要求终端/仓库；无稿件时给「写下一篇」主动作；看板未读到时不冒充无稿件；凭据已配但干跑/IP 白名单/blocked 阻塞时，不误讲成缺凭据；已有稿件时受限提示不打断交接主链路 | 174a：`docs/product/first-run-setup-spec.md`、`scripts/first_run_setup_audit.js`、`harness/reports/2026-12-19-first-run-setup-audit.json`；176b：`features/content_studio.js` readiness 分类/配置卡/1.2s 超时兜底，`prove_content_workbench` B113；177a：B114 VM 夹具覆盖模型/公众号/无稿件/ready/不可用；178a：B115 CLI 夹具 `model/channel/empty` 三态；179a：B116 CLI 夹具 `channel-dry/channel-ip`，证据 `harness/reports/2026-12-19-first-run-fixtures.json`；180a：B117 UI 合同差账，证据 `harness/reports/2026-12-19-first-run-ui-contract.json`；181a：`channelCondition()`、`channel-dry/channel-ip` 受限卡、三语与琥珀样式；182a：`restrictedNotice()`、`.cs-restricted-note`、三语提示条与 B114/B117 第七行合同；真机只读探针在 40164/16 篇场景读到提示条；183a：`channel-blocked` CLI 夹具、B114 dry/ip/blocked 已有稿件提示断言、B117 第八行 blocked 合同；176c 仍需临时数据根 + CDP 复验缺模型/缺公众号/无稿件/干跑/40164/blocked 六态与按钮跳转 | 产品 + 实现 |
| P1 | 第 173 轮三屏工作台三语/归属回归：`content_studio.js` 存在硬编码中文，左轨入口缺 `data-i18n-*`，`copyArticleBody` 调用未进 runtime parity 归属表；输入框真机探针被工作台遮罩拦截 | done（第 175 轮清掉门禁红项；残留文案迁移另列 P2） | 门禁已复现的 CC-01/CC-04/CC-10 回绿；静态 title/span 挂 i18n；`copyArticleBody` 归壳；工作台收起后输入框可点击 | 第 175 轮：`prove_copy_contract` PASS=16 FAIL=0；`prove_runtime_parity` 15/0；`prove_composer_multiline` 7/0；`prove_content_workbench` 152/0；真机 CDP 复验左轨属性与今天屏标题 | 实现 |
| P2 | 工作台残留展示文案三语迁移：`content_studio.js` 中部分 `el(..., "中文")` 文案尚未逐键进字典；当前契约门禁未直接扫描这类字符串，英文界面验收时可能残留中文 | next | 逐屏清点今天/稿子/草稿箱可见文案，补 `cs*` 三语键；若加强 CC-01 扫描需保证无硬编码直接赋值 | 第 175 轮日志“未完成 / 失败如实记录”；`hosts/desktop/features/content_studio.js` | 实现 |
| P1 | 发布闭环与内容质量闸（replan 175/176）：草稿箱→复制正文→后台发表→回执/阅读回填联动；四图绑定与审稿拦截回流修改 | todo（后续轮） | 工作台内可连续完成看稿、复制、核对、发表回执与回填；审稿拦截项能一键进修改 | 待实现 |
| P1 | BotArk 复刻 P1：桌面 Sand 对齐（主面纯白去圆角 / 侧栏 280 / 群聊用户实心气泡 / 卡片 hairline+soft shadow / focus-visible / reduced-motion） | done（第 184 轮） | `audit_style` PASS；CDP 计算样式 `#main` #fff、`#agents` 280、`.room-user` obsidian；identity/desktop_start/content_workbench/copy_contract/gate 不回归 | `hosts/desktop/features/botark-theme.css`、`index.html` link、`docs/design/botark-replication-plan.md`、`/tmp/bitbot-ark-170.png`、`auto-iterate-log.md` 第 184 轮 | 产品 + 实现 |
| P1 | BotArk 复刻 P1：移动端 ArkTheme 明暗两套 + 悬浮墨色胶囊 dock（激活项近白胶囊且仅激活显示标签）+ 远程指挥页同主题 | done（第 184 轮） | 五目的地 id/顺序不变，`prove_mobile_console*`/`approval`/`task`/`pairing` 全过；无头 390×844 明暗截图；远程页渲染 `--bg=#FAF8F5`、发送键 `#1680F3` | `hosts/web/mobile.html`（`#bb-ark-mobile`）、`hosts/shared/mobile_console.js`（`#bb-ark-mobile`）、`/tmp/mobile-ark-light.png`、`/tmp/mobile-ark-dark.png`、`/tmp/remote-shell.png` | 产品 + 实现 |
| P1 | 远程手机页与 18768 移动页真机在线复验（18765 进程仍缓存旧模块，需重启后核对；18768 未启动） | next | 重启桌面后 `curl 127.0.0.1:18765/m` 含 `bb-ark-mobile`；真机浏览器明暗两套与悬浮 dock 截图 | 第 184 轮日志「未完成项」 | 实现 |
| P2 | 桌面命令面板 ⌘K（BotArk CommandPalette：分组 + 方向键 + Enter/Esc） | done（第 185 轮） | 新 `features/command_palette.js` + `<link>`；不增 `app_main.js` 行数与 index 内联脚本；⌘K 打开、输入过滤跳转会话/工作台/设置/消息 | `hosts/desktop/features/command_palette.js/.css`、CDP 9333 实测（分组 会话与群+命令 32 行、↑↓/Enter/Esc）、`/tmp/bitbot-palette-185.png`、`prove_m35_hotkeys` 7/0、`prove_copy_contract` 16/0 | 产品 + 实现 |
| P2 | 工作台 NeedsYou 聚合（待批/待发/待填回执收进首屏 NeedsYou 卡） | done（第 185 轮，Today 屏「需要你拍板 / Bot 正在做」两卡读 `wx.board()` need_you/bot_doing，含空态与「看这篇」跳稿子详情） | 只读现有 runtime 接口；空态不造假；CDP 截图 | `hosts/desktop/features/content_studio.js/.css` `#cs-canvas`、`/tmp/bitbot-today-canvas-185.png`、`prove_content_workbench` 157/0 | 产品 + 实现 |
| P1 | 进主页弹框：`maybeBootOpen()` 每次启动全屏打开工作台模态 | done（第 186 轮） | 工作台改为主区内嵌页（`body.ark-studio-inline`），首屏即今天屏但不遮主界面；左轨/侧栏可见；点左轨其它入口回聊天 | `features/content_studio.js`、`features/botark-theme.css`、`/tmp/bitbot-inline-186.png`、CDP 交互回归 | 产品 + 实现 |
| P1 | BotArk AppShell 布局对齐（侧栏「工作台」导航行 + NeedsYou 徽标、左轨 40px 紧凑圆图标；完整合并 rail/侧栏仍留 next） | done 部分（第 187 轮） | 导航行在侧栏最上、徽标读 `need_you`、点击开内嵌工作台；左轨 40×40 圆钮纯图标；`audit_style` PASS | `features/botark_sidebar.js/.css`、`/tmp/bitbot-187.png`、CDP 实测 | 产品 + 实现 |
| P1 | BotArk WorkspaceCanvas QuickBrief 一句话下达 + AccountsHealth 账号健康卡 | done（第 187 轮） | `#ark-quickbrief` 提交复用 `#composer #text` + `#send`；`#ark-health` 读 `readiness.raw` 不造假 | `features/content_studio.js`、`botark_sidebar.css`、CDP 无副作用桩验证、`/tmp/bitbot-187.png` | 产品 + 实现 |
| P1 | BotArk AppShell 完整合并：rail 与侧栏合并成单个 BotArk 侧栏（工作区标题行 / 左轨并入；底部设置与账号 / 手机同步 / 引导已落） | next | 主页第一眼是 BotArk 布局；不破坏 `prove_content_workbench` / `prove_m35_hotkeys` / `prove_app_identity` 对既有 id 的断言 | `docs/design/botark-replication-plan.md`、`harness/skills/botark-design/references/layout.md`、第 189 轮日志 | 产品 + 实现 |
| P2 | BotArk Sidebar footer + OnboardingGuide 三步行引导 | done（第 189 轮） | footer 贴底三入口；设置行开设置、手机钮开配对面板；引导三步读真实 readiness/看板；Esc/跳过记已读并隐藏未读点；CSS 0 违规 | `features/botark_sidebar.js/.css`、`/tmp/bitbot-189.png`、`/tmp/bitbot-189-guide.png`、CDP 实测 | 产品 + 实现 |
| P1 | 深色主题巡检 + 引导弹窗头/关闭钮修复（`body.grok-ui header{display:none!important}` 吞掉 `.ark-guide-head`） | done（第 191 轮） | 引导头 display=flex 且高>0、标题/序号/×可见可点；深色主页/工作台/引导可读；`audit_style` PASS；测后恢复浅色 | `features/botark_sidebar.css`、`/tmp/bitbot-191-*.png`、CDP 实测 | 产品 + 实现 |
| P2 | 深色巡检续：设置面板 / ⌘K 命令面板 / 指挥台 / 需求台明暗可读性 + 命令面板消息命中高亮取证 | done 大部分（第 193 轮：设置/⌘K/需求台深色已核，修消息搜索漏命中 + 需求台徽标白底白字；剩指挥台） | 逐屏切深色核对对比度与裁切；命中消息 `.cp-flash`/`mark` 有截图 | 第 191 轮日志「未完成项」 | 产品 + 实现 |
| P2 | 存量 `content_studio.css` 26 处裸色值收敛到明暗语义 token `--cs-*` | done（第 192 轮） | `audit_style.js hosts/desktop/features/content_studio.css` 违规 26→0；浅色徽标色与改前一致、深色切亮色墨；门禁不回归 | `features/content_studio.css`、`/tmp/bitbot-192.png`、`/tmp/bitbot-192-dark.png`、`checklist.md` 基线更新 | 产品 + 实现 |
| P2 | BotArk 功能面续作（P2）：设置分段、命令面板消息命中高亮取证 | 部分 done（第 193 轮：命令面板消息分组修复 + `<mark>` 高亮 + `.cp-flash` 闪烁取证；剩设置分段） | 逐项直译 `/tmp/botark/src/renderer/src/components/canvas/*` 与 `onboarding/*`；读真实接口；空态诚实；每项 `audit_style` PASS + CDP 截图 | `docs/design/botark-replication-plan.md`、`auto-iterate-log.md` 第 185/188 轮「未完成项」 | 产品 + 实现 |
| P2 | BotArk ArtifactsGallery 产物画廊（第 188 轮卡片；第 190 轮补齐搜索 + 状态分段控件 + 计数 + 查看更多 + 网格溢出修复） | done（第 188/190 轮） | 分段按真实状态计数并过滤、搜索命中/空态、超过 12 条可跳稿子；3 列等宽无横向溢出；新增 CSS 0 违规 | `features/content_studio.js` `buildGallery()`、`features/botark_sidebar.css`、`/tmp/bitbot-190.png`、CDP 实测 | 产品 + 实现 |
| P2 | 移动端 BotArk 四视图（Chats/Rooms/Approvals/Sync 设置）与扫码配对复刻 | later | 对照 `ios/BotArk/Sources/Views/*.swift` 评估映射到 `hosts/web/mobile.html` 与 `hosts/shared/mobile_console.js`，保留现有五目的地 id/顺序 | `docs/design/botark-replication-plan.md` | 产品 + 实现 |
| P1 | BotArk 复刻（第 194 轮）：设置改主区整页视图、聊天头居中胶囊、对话气泡（用户墨色胶囊 / 助手 6% 墨底 18px 圆角 + 圆头像）、消息操作条 hover 显形 | done（第 194 轮） | 设置只占主区（left=rail+sidebar）无全屏遮罩、标题与 × 可见、208px 子导航；单聊头居中胶囊 centerDelta=0；气泡与操作条 computed 符合 BotArk token；明暗截图；`audit_style` 0；门禁不回归 | `hosts/desktop/features/botark_chat_layout.css`、`hosts/desktop/index.html`、`/tmp/bitbot-194-*.png`、`auto-iterate-log.md` 第 194 轮 | 产品 + 实现 |
| P2 | BotArk 复刻：设置迁出模态 DOM 为独立主区视图（`← 返回` 胶囊 + 状态机 + 子导航计数）；右侧 300px InfoPanel；长报告 Article Card；Composer 单行 pill 对齐 | next | 读 `/tmp/botark` 对应组件源码；不改被静态证明钉死的源规则；`audit_style` 0 + CDP 明暗截图 + gate 不新增红 | 第 194 轮「未完成项」 | 产品 + 实现 |
| P1 | BotArk 复刻（第 196 轮）：右侧 300px InfoPanel 抽屉（点单聊对话头胶囊开合 / Esc / 关闭钮；BotHero 头像+名+状态点·平台；分段 Tabs 概览/活动/记忆 + 滑块；折叠 Section 卡 + 三格磁贴；通知开关接 `bots.notify`；与既有右栏/设置/工作台互斥）；修单聊胶囊 Bot 名被压成 0 宽 | done（第 196 轮） | 打开后栅格 `64/280/826/300`、面板 `w=300 bg=--ark-main 左边 0.5px hairline`；Esc / 再点 / 关闭钮可收起且 `aria-expanded` 同步；Tabs 三段可点可 ←→ 且 thumb 与选中项对齐；数据全走真实接口、空态/错误态诚实；`setPanel("conv")`/开设置/进群聊/进工作台自动收起；胶囊名字可见且 `centerDelta=0`；`audit_style` 0；门禁 68/69 不新增红 | `features/botark_info_panel.js/.css`、`features/botark_chat_layout.css`、`i18n_dict.js`（+31 键×3 语）、`index.html`、`features/index.js`、`/tmp/bitbot-196-info-light.png`、`/tmp/bitbot-196-info-dark.png`、`auto-iterate-log.md` 第 196 轮 | 产品 + 实现 |
| P1 | BotArk 复刻（下一轮候选）：群聊右栏统一成 300px InfoPanel（RoomInspectorPanel 形态：成员/资料库/定时任务进 `#ark-info`，点群名胶囊开合，老 `#room-rail` 先列迁移清单）；InfoPanel 补「设置」tab 迁入老 `#bot-rail` 写操作；长报告 Article Card；Composer 单行 pill | next | 先读 `/tmp/botark` 的 `RoomInspectorPanel.tsx` 与 `#room-rail` 相关 prove 断言；不改被静态证明钉死的源规则；`audit_style` 0 + CDP 明暗截图 + gate 不新增红 | 第 196 轮「未完成项」/「下一轮建议」 | 产品 + 实现 |
| P0 | BotArk 全量走查（第 197 轮，UX/UI/功能）：群聊右栏 RoomInspectorPanel 化（300px、仅 × PaneHeader、Room Hero 头像簇/群名/N 位成员、分段 Tabs 滑块、折叠 Section + 计数胶囊、卡片 12px hairline）+ 点对话头胶囊开合群资料 + Composer 聚焦双层蓝框 | done（第 197 轮） | `#room-rail` w=300 x=1170 bg `--ark-main`；胶囊开合 `aria-expanded/controls` 同步、Enter/Space 可用、既有「群资料」按钮不变；thumb 与选中项 delta=0；Section 折叠状态持久化；`#text:focus-visible` outline none；`audit_style` 0；门禁 68/69 不新增红 | `harness/reports/2026-12-19-botark-ux-audit-r197.md`、`features/botark_room_inspector.js/.css`、`features/botark_chat_layout.css`、`i18n_dict.js`（+1 键×3）、`/tmp/bitbot-197-room-artifacts-light.png`、`/tmp/bitbot-197-room-dark.png`、`auto-iterate-log.md` 第 197 轮 | 产品 + 实现 |
| P1 | 启动偶发自动落回内嵌工作台（刷新后 body 残留 `ark-studio-inline`、`#studio-modal` 可见），对应历史反馈「一进主页就弹出来」 | next | 冷启动/刷新后首屏是单聊或今天屏而不是工作台覆盖；不破坏 `prove_content_workbench` | 走查报告 A11；第 197 轮 CDP 观测 | 产品 + 实现 |
| P1 | Composer 单行 pill 对齐 BotArk（90px 双行卡 → 单行 ~52px，模型 chip / 附件 / 语音同排） | next | 首屏输入卡高度接近 BotArk；多行输入/附件条/模型菜单/`prove_composer_multiline` 不回归；`audit_style` 0 | 走查报告 A5 | 产品 + 实现 |
| P1 | InfoPanel 补「设置」tab / 入口，迁老 `#bot-rail` 写操作（编辑/置顶/复制/隐藏/Primary/删除/记忆增删） | next | 右键菜单仍可用；新入口可达；写操作失败诚实提示；不改 `app_main.js` 增长 | 走查报告 A6 | 产品 + 实现 |
| P2 | 长报告 Article Card（>360 字 markdown 文章卡 + 右侧画布阅读）；Room 任务区与错误卡视觉统一；指挥台深色巡检；移动端四视图/扫码配对与 18765 旧模块重启复验 | later | 对照 `/tmp/botark` 对应组件与参考截图；真实数据；`audit_style` 0 + CDP 截图 | 走查报告 A7/A9/A10/A13/A14 | 产品 + 实现 |
| P1 | 第 198 轮：启动不自动弹工作台（A11）+ Composer 单行胶囊（A5，56px/radius 26） | done（第 198 轮） | reload 后 `body` 不含 `ark-studio-inline`、默认落单聊欢迎页；侧栏工作台行/左轨工作台仍可开、点其它左轨按钮关闭；`#composer` 高 56、radius 26px、明暗/群聊/回复条换行验过；`prove_composer_multiline` 7/0；`audit_style` 0；gate 68/69 不新增红 | `features/content_studio.js`、`index.html`（bb-composer-v162-css）、`features/botark_chat_layout.css`、`/tmp/bitbot-198-composer.png`、`/tmp/bitbot-198-composer-dark.png`、`auto-iterate-log.md` 第 198 轮 | 产品 + 实现 |
| P1 | InfoPanel 补「设置」tab / Bot 管理入口，迁老 `#bot-rail` 写操作（编辑/置顶/复制/隐藏/Primary/删除/记忆增删） | next | 右键菜单仍可用；新入口可达；写操作有确认/失败诚实提示；不改 `app_main.js` 增长；`audit_style` 0 + CDP 明暗截图 | 走查报告 A6 | 产品 + 实现 |
| P2 | 群聊失败卡与「任务 N」区视觉统一（A10/A9，降红块面积、12px hairline 卡片、胶囊按钮）；指挥台深色巡检（A13）；长报告 Article Card（A7）；移动端四视图/扫码配对复验（A14） | next | 对照 `/tmp/botark` 对应组件与参考截图；真实数据；`audit_style` 0 + CDP 截图 | `harness/reports/2026-12-19-botark-ux-audit-r197.md` A7/A9/A10/A13/A14 | 产品 + 实现 |
| P1 | 第 199 轮：InfoPanel 功能化（Hero 铅笔重命名 / 概览「管理」置顶·复制·隐藏·Primary 静默写入 / 记忆 tab 增删）+ 群聊验收卡 Sand 化 + 深色回填框修复 | done（第 199 轮） | CDP 实测改名后还原、pin 往返、记忆增删还原且对话流无气泡污染；管理/记忆失败有诚实提示；`.room-qa-card` 明暗截图可读；`#wb-read` 深色 `--ark-surface/--ark-ink`；`prove_copy_contract` 16/0、`prove_agency_qa_verdict` 41/0、`audit_style` 0；gate 68/69 不新增红 | `features/botark_info_panel.js/.css`、`features/botark_chat_layout.css`、`i18n_dict.js`（+14 键×3）、`/tmp/bitbot-199-info-overview.png`、`/tmp/bitbot-199-info-memory.png`、`/tmp/bitbot-199-room-light.png`、`/tmp/bitbot-199-room-dark.png`、`auto-iterate-log.md` 第 199 轮 | 产品 + 实现 |
| P1 | 长报告 Article Card（A7：>360 字 markdown 文章卡 + 头部元信息 + 展开/收起 + 右侧画布阅读） | done（第 200 轮） | 阈值 >360 字且结构元素或 >800 字；卡头图标砖+标题+字数；折叠 340px+遮罩；底栏展开/阅读；复用 `#doc-pane`；`audit_style` 0 + 明暗 CDP 截图；不增长 app_main | `features/botark_article_card.js/.css`、`/tmp/bitbot-200-light.png`、`/tmp/bitbot-200-dark.png`、`/tmp/gate200.log`、走查报告 A7 | 产品 + 实现 |
| P2 | 成员面板「任务 N」列表统一（A9 剩余）+ 指挥台深色巡检（A13）+ 群聊失败卡错误文案人话归一化（独立 feature 模块） | next | 对照 BotArk 组件；明暗截图；文案三语；`audit_style` 0 | 走查报告 A9/A13；第 199 轮未完成项 | 产品 + 实现 |
| P1 | InfoPanel 编辑资料 / 删除 Bot 入口（A6 剩余，需从 InfoPanel 触达 `openBotEditForm`/`openBotDeleteDialog` 而不增长 app_main） | later | 不改 app_main 增长（AH-05）；右键菜单与 `#bot-rail` 仍可用 | 走查报告 A6；第 199 轮未完成项 | 产品 + 实现 |
| P2 | 成员面板「任务 / 产物」列表 Sand 化（A9 剩余）+ 指挥台整页深色巡检（A13） | done（第 201 轮） | 任务区 Section 头 chevron + 计数胶囊与「成员」头一致；任务/产物行 12px hairline 卡片 + hover 描边；状态胶囊 done=绿 12%/waiting=橙 14% + 6px 状态点；指挥台深色（首屏/列表/右侧三卡/两个弹层/输入条）白底 0 + 低对比 0；`audit_style` 0；gate 68/69 不新增红 | `features/botark_room_inspector.css` §6、`index.html`（`?v=20261219d`）、`/tmp/bitbot-201-members-light.png`、`/tmp/bitbot-201-members-dark.png`、`/tmp/bitbot-201-cmd-dark*.png`、`/tmp/bitbot-201-routine-dark.png`、`/tmp/bitbot-201-todo-dark.png`、`/tmp/gate201.log`、`auto-iterate-log.md` 第 201 轮 | 产品 + 实现 |
| P2 | 群聊失败卡错误文案人话归一化（A10 剩余：`room-qa-why` 里 `connect ETIMEDOUT/ECONNREFUSED IP:443` 等原始英文错误） | done（第 202 轮） | 独立 feature 模块 `features/botark_error_copy.js` 后处理 `.room-qa-why`（不改 app_main）；五类网络错误（超时/拒绝/DNS/中断/5xx）归成三语人话、保留「<谁> 这一步没交出可用的结果」前缀；原错误留既有 `.room-qa-raw` 技术详情 + `dataset.arkEcRaw`；探针 5 类样本全归一化、非网络对照样本不动；三语 15 键齐全；`audit_style` 0；gate 68/69 不新增红 | `features/botark_error_copy.js`、`features/index.js`、`i18n_dict.js`、`/tmp/bitbot-202-why-light.png`、`/tmp/bitbot-202-why-dark.png`、`/tmp/gate202.log`、`auto-iterate-log.md` 第 202 轮 | 产品 + 实现 |
| P2 | 移动端四视图（Chats/Rooms/Approvals/Sync）/扫码配对复验（A14）+ 18765 旧模块重启复验 | next | 对照 `/tmp/botark/ios` 与 `hosts/web/mobile.html`；保留现有目的地 id/顺序；重启 18765 后验真机接口 | 走查报告 A14；`docs/design/botark-replication-plan.md` | 产品 + 实现 |

| P1 | 第 203 轮：A16 单聊消息行 BotArk 化（头像 28px 左列槽 `.ark-row-av` + 气泡 18px / 8px 14px / 14·24 / 6% 墨底 / max-width min(78%,640px) + 名字·角色·时间并进 `.msg-actions.ark-row-meta` 默认 opacity 0 / hover·focus 显形 + 连续同一 Bot `.ark-row--cont` 隐头像 + 消息列 padding 24/32/28、max-width 860） | done（第 203 轮） | 独立 feature 模块 `botark_chat_rows.js/.css`，不改 app_main、`.msg-actions` 保持 `.msg` 直接子节点（renderReactions 回插不坏），仅 `#main:not(.v16-rooms-scope)`；CDP 探针量测头像 28×28 x=446、气泡 x=484、meta opacity 0→hover 1；暗色气泡 rgb(242 242 242/.06)；`audit_style` 0；gate 68/70 不新增红 | `features/botark_chat_rows.js/.css`、`features/index.js`、`index.html`（`?v=20261219p`）、`/tmp/bitbot-203-probe.png`、`/tmp/bitbot-203-probe-hover.png`、`/tmp/bitbot-203-probe-dark.png`、`/tmp/gate203.log`、`auto-iterate-log.md` 第 203 轮 | 产品 + 实现 |
| P1 | 第 203 轮：A17 左侧栏统一为 BotArk 单栏（`--ref-rail-w:0` / `--ref-sidebar-w:280` 隐藏 `#app-rail`；4 个去处镜像到侧栏 `#ark-sb-nav` 行代理原按钮点击 + 同步 aria-current / 角标；顶行 54px 让位红绿灯 78px；搜索 32 胶囊；新建 32 圆钮「+」；列表行 48 / 头像 32 / 副行与时间 11px；折叠头只留一颗三角；底栏品牌标黑底白 B） | done（第 203 轮） | 独立 feature 模块 `botark_shell_nav.js/.css`；`#agents` x=0 w=280、`#main` x=280、`#app-rail` display none；`#ark-sb-nav` 4 行（对话 active，高 36）；别处对 `#app-rail` 的引用继续可用；`#bot-collapse-btn` font-size 0 修「▾▾」；`audit_style` 0；gate 68/70 不新增红 | `features/botark_shell_nav.js/.css`、`features/index.js`、`index.html`（`botark_shell_nav.css?v=20261219b`）、`/tmp/bitbot-203-after1.png`、`/tmp/bitbot-203-after2.png`、`/tmp/bitbot-203-caret2.png`、`/tmp/gate203.log`、`auto-iterate-log.md` 第 203 轮 | 产品 + 实现 |
| P1 | 第 204 轮候选：A16 剩余（真实长对话里 article-card / 失败卡 / 引用 / reactions / 表格代码块在 640 气泡内复验）+ A17 剩余（窄窗布局、`prove_app_rail` 更新、侧栏「最近对话」去留）+ A6 编辑资料/删除入口桥接 + 复核欢迎页场景包卡片裁切 | next | 逐类 CDP 复验；窄窗不挤压主区；`prove_app_rail` 与新单栏一致；不增长 app_main（AH-05）；`audit_style` 0 + 明暗截图 | 走查报告 A16/A17/A6；第 203 轮日志「未完成项」 | 产品 + 实现 |
| P2 | 第 204 轮：A10 续 —— 指挥台「任务推进」列表 `.cmd-line` / 任务步骤 `.cmd-step-text` 原始英文网络错误人话归一化（复用 202 轮 5 类规则 + 三语 15 键，`prefixOf` 保留「情报侦察员：」前缀且不把 `IP:443` 冒号当前缀） | done（第 204 轮） | 独立 feature 模块扩 `TARGETS` 3 项，不改 `app_main.js`/`command_center.js`；reload 后 22 个原始错误节点归一化、全文档原始错误残留 0、`dataset.arkEcRaw` 留原串；纯函数 9 例（7 命中 + 2 对照不动 + 幂等）；明暗截图可读；`audit_style` 0；gate 69/70 不新增红 | `features/botark_error_copy.js`、`index.html`（`features/index.js?v=20261219q`）、`/tmp/bitbot-204-cmd-after.png`、`/tmp/bitbot-204-cmd-dark.png`、`/tmp/gate204.log`、`auto-iterate-log.md` 第 204 轮 | 产品 + 实现 |
| P1 | 第 204 轮：A16 补丁 —— `.msg.user` 带 `.msg-reply-quote` 时引用条与气泡叠在同一格（`grid-row:1`）修复：引用 1 / 气泡 2 / 折叠钮 3 / 时间·操作·状态 4 | done（第 204 轮） | 仅追加 `:has(> .msg-reply-quote)` 错行规则；CDP 探针量测引用 y=395 b=423、气泡 y=429（gap 6px）、`overlapQuoteBody=false`，无引用条对照行号不变；`/tmp/bitbot-204-quote.png`；`audit_style` 0 | `features/botark_chat_rows.css`、`/tmp/bitbot-204-probe.mjs`、`/tmp/bitbot-204-quote.png`、`auto-iterate-log.md` 第 204 轮 | 产品 + 实现 |
| P1 | 第 205 轮：A18 弹窗统一 BotArk Sand Dialog（token `--ark-shadow-dialog`/`--ark-scrim`/`--ark-radius-dialog`/`--ark-ease-spring`；`botark_dialogs.css` 覆盖居中 `.bb-sheet`：16 圆角 + 0.5px 强线 + shadow-dialog + padding 20 + 标题 15/600/20 + 说明 13/20 + 输入 36 高 10 圆角聚焦蓝边 3px 环 + textarea + 胶囊按钮 28/primary accent/danger 10% + 模板 chip 胶囊 + 420ms shape 进场 + 220ms 遮罩；`botark_dialogs.js` 给 4 个无头弹窗注入 `.ark-dlg-head` + 28×28 × 并支持 Esc、按 `#bc-tpl-row` 修正新建/编辑标题与副标题 `data-i18n`、`MutationObserver` 重播进场） | done（第 205 轮） | 不改 `app_main.js`/`i18n_dict.js`，无同步 IPC；CDP：`#bot-edit-modal` 560 宽 / 圆角 16 / 边 0.5px / 阴影 `0 24px 80px` / 标题 15/600 / 输入 36 高聚焦 rgb(22,128,243)+3px 环 / 按钮 28 胶囊黑底白字 / × 28×28 / 遮罩 .3；`session-rename` 头注入 + × 28×28 + 点 × 关闭；`session-delete`、`bot-delete` Esc 关闭；暗色 rgb(31,31,31)+白字+暗阴影；`audit_style` 4 文件 0；gate 69/70 不新增红 | `features/botark_dialogs.css`、`features/botark_dialogs.js`、`features/botark-theme.css`、`features/index.js`、`index.html`、`/tmp/bitbot-205-botform.png`、`/tmp/bitbot-205-botform-dark.png`、`/tmp/bitbot-205-rename.png`、`/tmp/gate205.log`、走查报告 A18、`auto-iterate-log.md` 第 205 轮 | 产品 + 实现 |
| P2 | 第 205 轮补丁：新建 Bot 弹窗标题/副标题在任意 i18n 刷新后被改回「编辑资料」/新建文案（`fixBotFormTitle` 按 `#bc-tpl-row` 可见性对齐 `botCreateTitle`/`botEditTitle` 与 `bfSubCreate`/`bfSubEdit` 的 `data-i18n` 与文本） | done（第 205 轮） | `openBotCreateForm()` + `settings.set({appearance:"light"})` 后标题仍「新建 Bot」、`data-i18n="botCreateTitle"` | `features/botark_dialogs.js`、`auto-iterate-log.md` 第 205 轮 | 产品 + 实现 |
| P1 | 第 206 轮候选：A18 续（右抽屉模型/广场 + 设置面板头部 Sand 化；剩余居中弹窗逐个截图验收；`e2e_modal_computed.mjs` 断言更新）+ A17 窄窗侧栏/`prove_app_rail` + A6 编辑资料/删除入口桥接 | next | 逐弹窗 CDP 截图；不改 `app_main.js`（AH-05）；`audit_style` 0；gate 不新增红 | 走查报告 A18/A17/A6；第 205 轮日志「未完成项」 | 产品 + 实现 |

| P0 | 第 206 轮：A19 左侧栏去处图标段控（5 个去处收进 `#ark-nav-dock` 32px 图标段控，文字进 tooltip + 1px 读屏；`--ark-hover` 槽 + 选中 `--ark-surface`/`--ark-shadow-bubble`；角标右上 15px 小胶囊）+ 底栏图标化（`#ark-sb-settings` 32 圆钮、隐藏品牌标与「设置与账号」文字）+ 群聊头像改 32px 实心圆 | done（第 206 轮） | 原按钮/监听/id 不动，点击代理 `.click()`；CDP：dock x=10 y=56 259×36、5 格 51/49/49/49/49、工作台/对话/指挥台/需求台/连接应用 tooltip 齐全、对话 active、点需求台行 active 且源按钮 aria-current=page、角标 15×15 在 dock 内；最近对话 y 256→102；群聊头像 32 圆 rgb(68,30,143)；底栏 32 圆钮；明暗截图 `/tmp/bitbot-206-after.png`、`/tmp/bitbot-206-dark.png`；`audit_style` 5 文件 0；gate 69/70 不新增红 | `features/botark_shell_nav.js`、`features/botark_shell_nav.css`、`features/index.js`、`index.html`、`/tmp/bitbot-206-now.png`、`/tmp/bitbot-206-after.png`、`/tmp/bitbot-206-dark.png`、`/tmp/gate206.log`、走查报告 A19、`auto-iterate-log.md` 第 206 轮 | 产品 + 实现 |
| P0 | 第 206 轮：A20 联网搜索开关搬回输入条做 28px 图标钮（地球图标 + 开着浅底/右下 5px 实心点，文字 1px 读屏）+ 修「一直显示关」：`sync()` 把 `aria-pressed` 镜像到 `aria-checked`/`.cm-state`（`data-i18n=toggleOn|toggleOff` 三语）/`.is-on`，`role=switch` | done（第 206 轮） | 新增独立 feature `botark_composer.js/.css`，不改 `app_main.js`；CDP 冷启动 `search_default=true` → 开关在 `.cm-bar` 28×28、pressed/checked=true、state=开、data-i18n=toggleOn、底 rgba(28,28,28,.09)；点一下 → 关/false/透明/持久 false；再点 → 开/true/持久 true；暗色开着底 rgba(255,255,255,.11)；明暗截图；`audit_style` 0 | `features/botark_composer.js`、`features/botark_composer.css`、`features/index.js`、`index.html`、`/tmp/bitbot-206-after.png`、`/tmp/bitbot-206-dark.png`、走查报告 A20、`auto-iterate-log.md` 第 206 轮 | 产品 + 实现 |
| P1 | 第 207 轮候选：豆包式对话壳规格（去处入口移进对话头/输入条，或侧栏可收起到 68px 图标栏）；模型胶囊/取消按钮图标化 + `#cm-more-btn` title 去「联网」字样（三语）；A18 续（右抽屉/设置面板头部 Sand 化 + `e2e_modal_computed.mjs` 断言） | next | 先出交互规格再改；不改 `app_main.js` 增长（AH-05）；`audit_style` 0；gate 不新增红 | 第 206 轮日志「未完成项/下一轮建议」、走查报告 A18/A19/A20 | 产品 + 实现 |
| P0 | 第 207 轮：A21 内容工作台头部 Sand 化（刷新/关闭 52×32 边框文字钮 → 32px 圆形图标钮；页签 → `--ark-hover` 槽分段控件 + 选中 `--ark-surface`/`--ark-shadow-bubble`；品牌标 24/r8、标题 15/600；正文 `.cs-btn` 一律胶囊，主按钮实心 accent） | done（第 207 轮） | 只装饰不改 `content_studio.js` 结构/监听；CDP：`.cs-icon-btn` 32×32 r999 透明底含 17px svg + 1px 读屏标签（刷新/关闭）；`.cs-tabs` 222×36 r12；active tab 50×32 r9 白底 + `rgba(0,0,0,.08) 0 1px 2px`；点刷新 → 状态「正在刷新…」；点关闭 → 移除 `ark-studio-inline`；`.cs-btn-primary` 123×36 r999；暗色槽 rgba(255,255,255,.06)/选中块 rgb(31,31,31)；截图 `/tmp/bitbot-207-after.png`、`/tmp/bitbot-207-dark.png`；`audit_style` 0；gate 69/70 不新增红 | `features/botark_studio.js`（新）、`features/botark_studio.css`（新）、`features/index.js`、`index.html`、走查报告 A21、`auto-iterate-log.md` 第 207 轮、`/tmp/bitbot-207-after.png`、`/tmp/bitbot-207-dark.png` | 产品 + 实现 |
| P1 | 第 207 轮候选：A18 续（右抽屉模型中心/广场 + 设置面板头部 Sand 化 + `e2e_modal_computed.mjs` 断言更新）；内容工作台内部卡片 token 对齐（`.cs-panel`/`.cs-banner`/`.ark-art-card`）；模型胶囊图标化 + `#cm-more-btn` title 去「联网」；豆包式对话壳规格 | next | 先规格后实现；不改 `app_main.js` 增长（AH-05）；`audit_style` 0；gate 不新增红 | 第 207 轮日志「未完成项/下一轮建议」、走查报告 A18/A20/A21 | 产品 + 实现 |
| P0 | 第 208 轮：A22 侧栏「＋」改扇出圆盘快捷入口（去掉冗余的「再看一次新手引导」；3 项改 40px 圆形图标钮：对话气泡＋/双人/Bot，沿弧扇出 + 四分之一圆盘底板 + 悬停提示胶囊；保留原按钮与点击监听） | done（第 208 轮） | 不改 `app_main.js`；CDP：`#sess-new-menu` 枢轴 (253,27) 0×0、3 项无 newGuide；3 枚圆钮 @ (160,19)/(180,60)/(220,81) 40×40 r999、18px svg；点＋→开且 aria-expanded=true；点项→关；点外部/Esc→关；语言切换 New chat/New group chat/New Bot；暗色圆钮 #2e2e2e 浮在 #1f1f1f 底板上；截图 `/tmp/bitbot-208-open.png`、`/tmp/bitbot-208-dark.png`；`audit_style` 0；gate 复跑 69/70 不新增红 | `features/botark_newmenu.js`（新）、`features/botark_newmenu.css`（新）、`features/index.js`、`index.html`、走查报告 A22、`auto-iterate-log.md` 第 208 轮、`/tmp/gate208b.log` | 产品 + 实现 |
| P1 | 第 208 轮候选：A18 续（右抽屉模型中心/广场 + 设置面板头部 Sand 化 + `e2e_modal_computed.mjs` 断言更新）；内容工作台内部卡片 token 对齐；扇出圆盘键盘左右切换；豆包式对话壳规格 | next | 先规格后实现；不改 `app_main.js` 增长（AH-05）；`audit_style` 0；gate 不新增红 | 第 208 轮日志「未完成项/下一轮建议」、走查报告 A18/A22 | 产品 + 实现 |
| P0 | 第 209 轮：A23 需求台（主区 + 侧栏 + 详情）Sand 化 + 用途说清（「这里是你交给 Bot 做的事」；三语 `imDesc`/`imGoChat`/`imEmptyTitle`/`imEmptyDesc`/`sbiEmptyTitle`/`sbiEmptyDesc`/`imNone`/`imRecent` + 静态默认文案） | done（第 209 轮） | 新增独立装饰器 `botark_issue_desk.js/.css`（状态胶囊按 `BOT_STATE` 文本补 `data-k` 上色；内容列 780、卡片 r16 surface+hairline+shadow-card、按钮全 999 胶囊、侧栏头 52 + 28 圆钮、暗色零裸色）；不改 `issue_desk_view.js`/`app_main.js`；CDP 主区/详情/暗色/英文截图 + computed；`audit_style` 0；gate 69/70 不新增红 | `features/botark_issue_desk.js`（新）、`features/botark_issue_desk.css`（新）、`features/index.js`、`index.html`、`scripts/prove_issue_desk.js`、`i18n_dict.js`（随 `76306775`）、走查报告 A23、`auto-iterate-log.md` 第 209 轮、`/tmp/bitbot-209-*.png`、`/tmp/gate209b.log` | 产品 + 实现 |
| P1 | 第 209 轮候选：A18 续（右抽屉模型中心/广场 + 设置面板头部 Sand 化 + `e2e_modal_computed.mjs` 断言更新）；需求状态/动作文案三语化（英文仍显示中文状态）；内容工作台内部卡片 token 对齐；豆包式对话壳规格 | next | 先规格后实现；不改 `app_main.js` 增长（AH-05）；`audit_style` 0；gate 不新增红 | 第 209 轮日志「未完成项/下一轮建议」、走查报告 A18/A23 | 产品 + 实现 |
| P0 | 第 210 轮：A24 侧栏「＋」扇出圆盘改回 BotArk 紧凑弹出菜单（贴按钮正下方、右缘对齐、188 宽 r14 surface + 0.5px hairline-strong + shadow-composer；3 行 34 高「16px 图标 + 13px 文案」r9 hover tint；弹簧 280ms + 项错峰 22ms；↑/↓/Home/End 键盘导航；Esc 后焦点回「＋」） | done（第 210 轮） | 去掉圆盘底板/圆钮/悬停提示；保留原按钮与原 click 监听、保留去「再看一次新手引导」；不改 `app_main.js`；CDP：菜单 188×113 @ (81,49) r14、右缘 269=按钮右缘、3 项 179×34；键盘/外点/项点击/Esc 焦点回退；英文 New chat/New group chat/New Bot；暗色面板 #1f1f1f；`audit_style` 0；gate 69/70 不新增红 | `features/botark_newmenu.js`、`features/botark_newmenu.css`、`index.html`、走查报告 A24、`auto-iterate-log.md` 第 210 轮、`/tmp/bitbot-210-*.png`、`/tmp/gate210.log` | 产品 + 实现 |
| P1 | 第 210 轮候选：A18 续（右抽屉模型中心/广场 + 设置面板头部 Sand 化 + `e2e_modal_computed.mjs` 断言更新）；「＋」打开时激活底 + 侧栏收起时菜单自适应；需求状态/动作文案三语化；内容工作台内部卡片 token 对齐；豆包式对话壳规格 | next | 先规格后实现；不改 `app_main.js` 增长（AH-05）；`audit_style` 0；gate 不新增红 | 第 210 轮日志「未完成项/下一轮建议」、走查报告 A18/A24 | 产品 + 实现 |
| P0 | 第 211 轮：A25 对话富内容阅读体验整体设计（主流 Agent 盘点 + 现状证据 + 六原则 + 正文/过程折叠/交付物托盘/阅读器四层结构 + 对象卡·图片组·音频·视频·内联可视化·代码表格·外链图·用户附件 chips 配方 + 8 状态矩阵 + 动效 + 三语/无障碍 + Phase 0–3 路线 + 走查清单；可交互预览页亮/暗/标注开关/灯箱/音频/转写/视频/复制/保存，已发布 doubao-html） | done（第 211 轮） | 设计文档 `harness/reports/2026-12-19-chat-rich-content-reading-design.md`；预览 `harness/reports/design/chat-rich-content-preview.html` 经 `shot.py` 快检 consoleErrors 0 / brokenImages 0 / 三张截图（亮、暗+转写、灯箱 1/4）；发布 release finished 并由 present_files 交付；未改应用代码 | 设计文档、预览 HTML、走查报告 A25、`auto-iterate-log.md` 第 211 轮、`/tmp/chat-rich-preview-{light,dark,lb}.png` | 产品 |
| P1 | 第 211 轮候选：Phase 0 按设计规格落地对话对象卡装饰器（`features/botark_chat_media.js/.css` + `chat-md.css`：藏 `attachment` 技术标签、`.media-label` 拆对象卡头、按钮胶囊、图片组 2 列 4:3 + `+N`、音频/视频/文件对象卡、代码块/表格 token 化、灯箱工具条缩放/翻页/复制）；三语键入 `i18n_dict.js`；随后 Phase 1 `.ark-tray` + `.ark-worklog`、Phase 2 统一阅读器、Phase 3 内联可视化 + 外链图卡 | next | 只装饰不改旧 DOM 类名与监听；不改 `app_main.js` 增长（AH-05）；`audit_style` 0；CDP 明暗/英文截图；gate 69/70 不新增红 | 第 211 轮设计文档 §5/§7/§10、走查报告 A25 | 产品 + 实现 |
| P0 | 第 212 轮：A26 需求台只占主区、左侧栏恢复会话栏（删 `YIELD`/`yieldToIssues`、`#sb-issues` 只留隐藏兜底；侧栏点击会话/Bot/群聊/搜索/新建自动退出需求台；修房间态 CSS 把 Bot 列表藏掉的串扰） | done（第 212 轮） | `issue_desk_view.js` 不再隐藏 `#sb-search-row`/`#sb-bots-rooms`/`#sidebar-footer`、不改 `#sb-title`；`botark_issue_desk.css` 加需求视图下 `#bot-list/#bot-strip/#sb-bots-rooms>.panel-title/#room-list` 显示 override；不改/不增长 `app_main.js`；`prove_issue_desk` 142/0；`audit_style` 0；CDP 亮/暗截图左侧栏为搜索+图标段控+群聊协作+Bot 列表，点 `#room-list .sess-row` 后 `#issues-main.hidden=true` | `features/issue_desk_view.js`、`features/botark_issue_desk.css`、`index.html`（`?v=20261220d`）、`scripts/prove_issue_desk.js`、走查报告 A26、`auto-iterate-log.md` 第 212 轮、`/tmp/212-issues-fixed2.png`、`/tmp/212-issues-dark.png` | 产品 + 实现 |
| P0 | 第 212 轮：本地 Coding Agent（Pi / OpenCode / Claude Code / Codex）作为 BitBot 外援 Bot 与开发小队的设计方案（结论：不替换内核 loop，走「工具 `LocalAgent.Run` → `kind:local_agent` Bot → PM/实现/复核/验收小队」；协议优先 ACP，其次 headless JSON；默认最小权限、不 push、worktree 隔离、审批/凭据/审计边界；Sand UI 规格；Phase 0–3 路线） | done 设计（第 212 轮，`harness/reports/2026-12-19-local-agent-bots-design.md`；未改代码） | 设计文档含现状盘点、引擎适配矩阵、事件归一化、权限安全、UI 规格、分阶段验收、不做清单；Phase 0 范围明确为只读探测 `claude/opencode/pi/codex` + 设置页「本地 Agent」段 | 设计文档、走查报告 A26、`auto-iterate-log.md` 第 212 轮 | 产品 |
| P1 | 第 212 轮候选：① 本地 Agent Phase 0（只读探测 + 设置页「本地 Agent」列表：`features/botark_local_agents.js/.css` + 三语 + fake CLI fixtures）；② 对话富内容 Phase 0 装饰器；③ A18 续（右抽屉模型中心/广场 + 设置面板头部 Sand 化）；④ 需求状态/动作文案三语化；⑤ 清理 `#sb-issues` 遗留隐藏 DOM/旧 `.sbi-*` 样式 | next | 先规格后实现；不改 `app_main.js` 增长（AH-05）；`audit_style` 0；gate 不新增红（并行会话改动导致的 `prove_runtime_parity`/`prove_composer_multiline` 需以单跑为准） | 第 212 轮日志「未完成项/下一轮建议」、走查报告 A25/A26 | 产品 + 实现 |
| P1 | 第 213 轮：A27 我的工作台→自定义驾驶舱设计（三原语 航道×卡片×视图；10 种注册卡片 + widget/source/action 三注册表 + `cockpit.json` v1；长期事项 next_check/budget/retro；Bot 工具 `cockpit.*` 写回；内容工作台收编为「内容」视图预置卡；Sand UI 规格与状态矩阵；Phase 0–3） | done 设计（第 213 轮） | 设计文档 + 可交互预览 HTML（五视图切换、编辑布局改宽/隐藏、加卡抽屉 10 模板、航道详情抽屉、亮/暗、标注）；发布 doubao-html release finished；未改应用代码 | `harness/reports/2026-12-19-workspace-cockpit-design.md`、`harness/reports/design/workspace-cockpit-preview.html`、走查报告 A27、`auto-iterate-log.md` 第 213 轮 | 产品 |
| P1 | 第 213 轮候选：按设计落工作台 Phase 0（`features/cockpit.js/.css` + `data/desktop/cockpit.json` + 段控五视图 + 6 种卡 + 编辑布局 + 加卡抽屉 + 三语 + `prove_cockpit`） | next | 独立 feature，不改/不增长 `app_main.js`；`audit_style` 0；gate 不新增红 | 第 213 轮设计文档 §7、走查报告 A27 | 产品 + 实现 |
| P0 | 第 214 轮：A28 模型接入按 Magpie 思路重构 Phase 0 —— 账号池 → 统一模型池 → 三档优先规则链（默认/省钱/高质量）；`llm_router.js` 纯数据模块（池化/planChain/mutateRouting/原子写 routing.json）；异步通道 `bitbot:llm:router` + preload 桥 + runtime_server 方法表在册；模型中心三段重写（当前使用/账号与凭据/模型池与优先规则）；删旧网关卡/重复列表/重复 current 徽章/27 个死三语键 | done（第 214 轮） | `prove_llm_router` 21/0；`prove_runtime_parity` 15/0；`prove_runtime_server` 295/0；`prove_copy_contract` 16/0；`audit_style` 0；eval EVAL PASS；harness_audit 47/0；check_harness 128/0；moon test 460/460；gate 69/71（既有红 gp96 缺密钥、composer_multiline 需运行窗口，与本轮无关）；CDP 亮/暗/en 复验加备用/上移/移出/三档独立；设计文档 `harness/reports/2026-12-19-model-pool-magpie-design.md` | `hosts/shared/llm_router.js`、`hosts/desktop/ipc/llm.js`、`preload.js`、`hosts/shared/runtime_server.js`、`features/model_center.js/.css`、`i18n_dict.js`、`scripts/prove_llm_router.js`、`prove_runtime_parity.js`、`prove_runtime_server.js`、`gate.js`、走查报告 A28、`auto-iterate-log.md` 第 214 轮 | 产品 + 实现 |
| P1 | 第 214 轮候选：① Phase 1 账号型代理通道（WorkBuddy/豆包/千问 OAuth/套餐 endpoint/自定义模型清单，未接通前界面如实待授权、不进聊天链路）；② Phase 2 本地 OpenAI 兼容出口（127.0.0.1 + 共享 token，暴露给 Claude Code/OpenCode/Pi）；③ Phase 3 熔断/冷却跳过 + 出口协议转译与脱敏；④ 驾驶舱 Phase 0 落应用；⑤ A25 对话富内容 Phase 0 装饰器；⑥ A18 续（右抽屉模型/广场 + 设置面板头部 Sand 化 + `e2e_modal_computed.mjs` 旧断言） | next | 先规格后实现；不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`audit_style` 0；gate 不新增红；未授权不假装登录、错误态说人话 | 第 214 轮设计文档 §5 路线、走查报告 A28、第 213 轮日志「未完成项」 | 产品 + 实现 |
| P0 | 第 215 轮：A29 自定义驾驶舱（我的工作台）Phase 0 落应用 —— 三原语 航道×卡片×视图；`cockpit_store.js` 纯数据层（归一/校验/视图取卡/span 归一/纯函数 mutate/原子写/种子）；异步 IPC `bitbot:cockpit:read/save` + preload 桥 + runtime_server 在册；独立 feature `cockpit.js/.css`；五视图段控、12 列 bento、decide/track/metric/learn 四适配器、其余六类诚实占位、编辑布局（宽度循环/隐藏）、加卡抽屉 10 模板；三语 36 键；`prove_cockpit` 31/0 | done（第 215 轮） | 不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`audit_style` 0；`prove_runtime_parity` 15/0、`prove_runtime_server` 295/0、`prove_copy_contract` 16/0；eval EVAL PASS；harness_audit 47/0；check_harness 128/0；moon test 460/460；gate 70/72（既有红 gp96 缺密钥、composer_multiline 需运行窗口，与本轮无关）；CDP 亮/暗/en 复验段控/网格/编辑/隐藏/抽屉/空态/三语；修复种子未落盘首改丢卡、抽屉 meta 未挂行、抽屉开合类未切、en 段控/标题仍中文三处真机问题；截图 `/tmp/215-cockpit-light.png`、`/tmp/215-cockpit-dark.png`、`/tmp/215-cockpit-en.png` | `hosts/shared/cockpit_store.js`、`hosts/desktop/ipc/cockpit.js`、`hosts/desktop/features/cockpit.js/.css`、`scripts/prove_cockpit.js`、`preload.js`、`hosts/shared/runtime_server.js`、`features/index.js`、`index.html`、`i18n_dict.js`、`prove_runtime_parity.js`、`prove_runtime_server.js`、`gate.js`、走查报告 A29、`auto-iterate-log.md` 第 215 轮 | 产品 + 实现 |
| P1 | 第 215 轮候选：① 驾驶舱 Phase 1 SourceRegistry 主进程调度（studio/manual/script 真实源 + 详情抽屉 + 数据源健康卡真实态；内容视图接 inventory/草稿箱/已发/阅读样本，航道卡接长期事项数据源）；② Phase 2 `cockpit.*` Bot 工具 + 「交给 Bot」动作闭环 + 巡检 triggers + 航道结束起草复盘入库；③ Phase 3 模板包导入导出 + 只读快照分享 + 本地 Agent 分工；④ A25 对话富内容 Phase 0 装饰器；⑤ 模型 Phase 1 账号型授权通道；⑥ A18 续（右抽屉模型/广场 + 设置面板头部 Sand 化 + `e2e_modal_computed.mjs` 旧断言） | next | 先规格后实现；不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`audit_style` 0；gate 不新增红；未接入类型保持诚实占位、不伪造行情/余额数字 | 第 213 轮设计文档 §7 阶段验收、走查报告 A29、第 215 轮日志「未完成项」 | 产品 + 实现 |
| P0 | 第 216 轮：图标优先落地 + botark-design Skill 整合 —— 共享图标注册表 `features/botark_icons.js`（`window.__arkIcon` 约 55 图标）；驾驶舱顶栏/卡头/编辑态（宽度 pill + 隐藏）/抽屉（关闭 + 模板图标 + 加号 + 空态 CTA）图标化；`cockpit` 两方法拆到 `hosts/shared/cockpit_methods.js`（`runtime_server.js` 4521→4471）；Skill 新增 `references/icons.md`、`scripts/verify_ui.js` 一站式校验（已知环境红标 ⚠ 列名），SKILL.md 加快速路径与铁律 9，components/checklist 同步；`prove_cockpit` 加 C-09/C-10 | done（第 216 轮） | `prove_cockpit` 40/0（C-09 注册表/映射/无内联 `<svg>`、C-10 图标按钮契约）；`prove_runtime_parity` 15/0、`prove_runtime_server` 295/0、`prove_copy_contract` 16/0；`verify_ui --full` PASS 7/7（⚠ AH-05 基线、gp96 缺密钥）；eval/harness_audit/check_harness/moon test 全过；gate 71/72；CDP 亮/编辑/抽屉/加卡/暗/英文复验；`audit_style` 0 | `features/botark_icons.js`、`features/cockpit.js/.css`、`hosts/shared/cockpit_methods.js`、`harness/skills/botark-design/{SKILL.md,references/icons.md,scripts/verify_ui.js}`、`/tmp/216-cockpit-{light,edit,drawer,dark,en}.png`、走查报告 A30、`auto-iterate-log.md` 第 216 轮 | 产品 + 实现 |
| P1 | 第 216 轮候选：① 驾驶舱 Phase 1 SourceRegistry 第一步（内容视图接草稿箱/已发真实计数与列表 + 详情抽屉，无数据保持诚实空态）；② 余下 feature 内联 `<svg>` 迁到 `window.__arkIcon`（studio/shell_nav/newmenu/sidebar/info_panel/room_inspector/article_card/command_palette，每批加静态断言）；③ A25 对话富内容 Phase 0 装饰器；④ 模型 Phase 1 账号型授权通道；⑤ 212 本地 Agent Phase 0；⑥ A18 续（右抽屉模型/广场 + 设置面板头部 Sand 化 + `e2e_modal_computed.mjs` 旧断言）；⑦ 需求状态/动作文案三语化 | next | 先规格后实现；不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`verify_ui.js` 一条命令校验；gate 不新增红；段控文字 tab 属有意决策不再改 | 第 213 轮设计文档 §7、第 215/216 轮日志「未完成项」、走查报告 A30 | 产品 + 实现 |
| P0 | 第 217 轮：驾驶舱「灵活 + 可扩展」—— `cockpit_store.js` 增 `COCKPIT_TEMPLATES`（股票复盘/热点追踪/公众号运营/学习研究）、`upsertView/removeView/nextViewId`、`setWidgetItems/setWidgetTiles/setTrackLogs/appendTrackLog/setTrackStatus`、纯函数写入口 `applyAction`（15 op，返回 `{ok, cockpit, error?, viewId?, trackId?}`）；`ipc/cockpit.js` 与 `cockpit_methods.js` 保存去重都走 `applyAction`；`cockpit.js` 重写：10 类卡渲染器 + 10 类「编辑内容」表单、加卡抽屉分「整舱模板 / 卡片」两段、新建视图（名 + 8 图标选择）、编辑态删除视图、铅笔「编辑内容」图标钮；三语 +41 键；`prove_cockpit` +C-11..C-15 → 81/0 | done（第 217 轮） | `prove_cockpit` 81/0；`prove_runtime_parity` 15/0、`prove_runtime_server` 295/0、`prove_copy_contract` 16/0；`verify_ui --full` PASS 7/7（⚠ AH-05 基线、gp96 缺密钥）；eval EVAL PASS、harness_audit 47/0、check_harness 128/0、moon test 460/460；`audit_style` 0；CDP 亮/暗/英文复验整舱模板 4 种、自选涨跌胶囊+免责声明、heat/logs/ops-funnel/link 编辑保存、新建视图（名字/图标保留）与删除、Esc 先收抽屉；截图 `/tmp/217-{drawer-tpl,stock-view,dark,en}.png` | `hosts/shared/cockpit_store.js`、`hosts/shared/cockpit_methods.js`、`hosts/desktop/ipc/cockpit.js`、`hosts/desktop/features/cockpit.js/.css`、`hosts/desktop/i18n_dict.js`、`hosts/desktop/index.html`、`scripts/prove_cockpit.js`、走查报告 A31、`auto-iterate-log.md` 第 217 轮 | 产品 + 实现 |
| P1 | 第 217 轮候选：① 驾驶舱 Phase 1 SourceRegistry 第一步（内容视图接草稿箱/已发真实计数与列表 + 详情抽屉，无数据诚实空态；卡片刷新接源；数据源健康卡真实态）；② 驾驶舱体验补口：track 卡状态切换接 `setTrackStatus`、视图图标显示在段控标签、ops-funnel 步骤可视文案、timeline 绑航道日志追加而非整行替换；③ 余下 feature 内联 `<svg>` 迁到 `window.__arkIcon`；④ 模型 Phase 1 账号型授权通道；⑤ 212 本地 Agent Phase 0；⑥ A25 对话富内容 Phase 0 装饰器；⑦ A18 续；⑧ 需求状态/动作文案三语化 | next（第 218 轮已落 ①/② 部分：SourceRegistry+studio 只读源+源脚注/详情抽屉+数据源健康卡+航道状态胶囊+段控图标；余：script/RSS/API 源、主进程调度、ops-funnel 可视文案、timeline 追加） | 先规格后实现；不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`verify_ui.js` 一条命令校验；gate 不新增红；未接入源不伪造数据 | 第 213 轮设计文档 §7、第 217 轮日志「未完成项」、走查报告 A31 | 产品 + 实现 |
| P0 | 第 218 轮：驾驶舱 Phase 1a —— 新建 `hosts/shared/cockpit_sources.js` 源注册表（`registerSource/getSource/listSources/collectAll`，异常接住成 fail 不抛），内置 `studio`（公众号）只读真实源（`wechat_pipeline` 的 `statusBoard()` + `funnel({days:7})`）；种子/「公众号运营」模板内容卡接 `studio`，两处 read 回传 `sources` 快照（不新增 IPC）；驾驶舱源卡只读渲染真实读数（待拍板真实待发稿+「等你发表」、指标磁贴 4 数、运营漏斗 4 步 done/now/todo）+ 卡底源脚注 + 「数据源详情」抽屉 + 数据源健康卡走注册表 + 航道状态胶囊四档点击 `setTrackStatus` 落盘 + 视图段控带图标 + 刷新钮忙态；修 `close()` 未隐藏外壳盖住输入框的回归（C-19）；三语 +19 键；`prove_cockpit` +C-16..C-19 → 109/0 | done（第 218 轮） | `prove_cockpit` 109/0；`prove_runtime_parity` 15/0、`prove_runtime_server` 295/0、`prove_copy_contract` 16/0、`prove_desktop_start` 12/0、`prove_composer_multiline` 7/0；`verify_ui --full` PASS 7/7（⚠ AH-05 基线、`prove_gp96_progress` 缺密钥）；eval EVAL PASS、harness_audit 47/0、check_harness 128/0、moon test 460/460；`audit_style` 0；CDP 亮/暗/英复验：总览真实 4 卡、公众号运营模板三张 studio 卡 + 真实漏斗、数据源详情抽屉、数据源健康卡、航道状态四档循环落盘、刷新忙态、Esc 关闭后不遮输入框；截图 `/tmp/218-{overview,wechat-view2,detail,track,registry,dark,en}.png` | 第 217 轮日志「未完成项」、`harness/reports/2026-12-19-workspace-cockpit-design.md` §7、走查报告 A32 | 产品 + 实现 |
| P1 | 第 219 轮候选：① 驾驶舱 Phase 1b：源缓存与刷新（`ttl`/`lastRun`/`lastError` + 主进程定时刷新 + 卡片级刷新接源）+ ops-funnel 步骤可视文案 + timeline 绑航道追加 + 源失败态真机可注入复验；② 模型 Phase 1 账号型授权通道（WorkBuddy/豆包/千问账号池代理）；③ 余下 feature 内联 `<svg>` 迁 `window.__arkIcon`；④ 212 本地 Agent Phase 0；⑤ A25 对话富内容 Phase 0 装饰器；⑥ A18 续；⑦ 需求状态/动作文案三语化 | next | 先规格后实现；不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`verify_ui.js` 一条命令校验；gate 不新增红；未接入源不伪造数据，失败如实显示 | 第 218 轮日志「未完成项」、走查报告 A32、213 设计文档 §7 | 产品 + 实现 |
| P0 | 第 219 轮：主区面孔互斥协调（`features/main_view_coord.js`：驾驶舱/指挥台/需求台/旧工作台互斥 + 换脸收弹层 + 驾驶舱开着点侧栏先收；侧栏「工作台」改走 `#app-rail-studio`）+ A25 对话富内容阅读 Phase 0 装饰器（`features/botark_chat_media.js/.css`：对象卡头/图集 2 列 4:3 + `+N`/片段折叠/胶囊主按钮/灯箱缩放工具条） | done（第 219 轮） | `prove_view_coord.js` PASS=48；`audit_style` 0；gate 72/73（唯一红 `prove_gp96_progress` 缺密钥）；`verify_ui --full` 6/7（`prove_composer_multiline` live 被残留 `cmd-view` 挡住，关掉后 PASS=7/0）；CDP 亮色复验 7 条路径；三语 +7 键 | 第 219 轮 log、`/tmp/219-chat-media-light.png` | 产品 + 实现 |
| P1 | 第 220 轮：模型 Phase 1 本机账号/本机模型「授权接入」（Magpie 式）——`hosts/shared/llm_local_sources.js` 探测 6 源（WorkBuddy/豆包/千问/iFlow/Ollama/Magpie），明文凭据或本机服务一键授权成 provider 进模型池、可一键断开；加密信封/沙箱 Cookie 如实标状态不破解；模型中心「本机账号接入」段（图标块 + 状态胶囊 + 胶囊动作） | done（第 220 轮） | 真机：Ollama 与 iFlow 接入/断开全链路（provider、`.env.local`、`local_links.json`、`llmRouter` 池出现 `glm-4.7` 后清空）；`prove_llm_local_sources` 77/0、`audit_style` 0、`verify_ui --full` 7/7、gate 73/74（唯一红 `prove_gp96_progress` 缺密钥）；亮/暗截图 `/tmp/220-local-light.png`、`/tmp/220-local-dark.png` | `hosts/shared/llm_local_sources.js`、`hosts/shared/env_local.js`、`hosts/desktop/ipc/llm.js`、`hosts/desktop/ipc/secrets.js`、`hosts/desktop/preload.js`、`hosts/shared/runtime_server.js`、`features/model_center.js/.css`、`i18n_dict.js`、`index.html`、`scripts/prove_llm_local_sources.js`、`scripts/gate.js`、`auto-iterate-log.md` 第 220 轮、走查报告 A34 | 产品 + 实现 |
| P1 | 第 221 轮候选：① 模型 Phase 1 续——模型池里给本机授权 provider 标「本机」来源 + 一键「设为当前/加为备用」、Magpie 网关运行态真机接入、WorkBuddy/豆包的官方网关/账号 OAuth 正规通道调研；② A25 Phase 1 对象托盘 `.ark-tray` + 过程折叠 `.ark-worklog`；③ 驾驶舱 Phase 1b（源缓存/定时刷新/ops-funnel 步骤可视文案/timeline 追加）；④ 余下 feature 内联 `<svg>` 迁 `window.__arkIcon`；⑤ 需求状态/动作文案三语化 | next | — | 第 220 轮 log 未完成项 | 产品 + 实现 |
| P0 | 第 221 轮：主功能切换左右栏协调（换非对话脸收右栏统一面板 + `#ark-info`、dock 高亮跟随当前脸到 `#ark-ws-nav`）+ 输入框系统（侧栏搜索胶囊四态/清空钮/⌘K 键帽、输入条 accent 焦点）+ botark-design Skill 新增 `references/inputs.md` 与铁律 10 | done（第 221 轮） | CDP：群资料/信息面板开着切工作台 → 右栏宽 0、`panel=none`、驾驶舱满宽 1189；dock 四视图各仅 1 个 `.is-active`；搜索 focus 环 accent 1px+4px 12%、有内容显清空钮、点清空复位、⌘K 键帽、暗色环 rgb(77,155,255)；`prove_view_coord` 66/0、`audit_style` 0、`verify_ui --full` 7/7（⚠ AH-05/ gp96）、gate 73/74（唯一红 gp96）；截图 `/tmp/221-cockpit-clean.png`、`/tmp/221-search-typed.png`、`/tmp/221-search-dark.png` | `features/main_view_coord.js`、`features/botark_shell_nav.js/.css`、`features/botark_inputs.js/.css`、`features/index.js`、`index.html`、`i18n_dict.js`、`harness/skills/botark-design/{SKILL.md,references/inputs.md,references/layout.md,references/checklist.md,references/components.md}`、`scripts/prove_view_coord.js`、`auto-iterate-log.md` 第 221 轮、走查报告 A35 | 产品 + 实现 |
| P1 | 第 222 轮候选：① 模型 Phase 1 续（本机授权 provider 模型池「本机」来源标 + 一键设为当前/加为备用、Magpie 运行态接入验证、WorkBuddy/豆包官方通道调研）；② 主功能切换续（对话返回可选恢复上次右栏；指挥台/需求台占位与视图名三语走查）；③ A25 Phase 1 对象托盘 `.ark-tray` + 过程折叠 `.ark-worklog`；④ 驾驶舱 Phase 1b（源缓存/定时刷新/ops-funnel 步骤文案/timeline 追加）；⑤ 余下 feature 内联 `<svg>` 迁 `window.__arkIcon`；⑥ 需求状态/动作文案三语化 | next | 先规格后实现；不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`verify_ui.js` 一条命令校验；gate 不新增红；新功能先读 `references/inputs.md` 与 `layout.md` §9 | 第 221 轮日志「未完成项/下一轮建议」、走查报告 A34/A35 | 产品 + 实现 |
| P0 | 第 222 轮：对话输入条单行重排（左「＋」统一附件/更多菜单 = 上传文件/截图/提需求/连接应用/本地执行（电脑权限）；语音换麦克风；生成中取消文字钮改 32px 圆形停止图标，隐藏发送；菜单向上 Sand 化）+ 设置本地执行入口核对（已有 `设置→电脑与权限→本地执行（电脑权限）` `#gp-locexec-row`）+ Skill `references/inputs.md` 升级 | done（第 222 轮） | CDP 1470×858：`#cm-more-btn` 30×30 @ (473,805) 是 `#composer` 首子项、`#text` 起 x=511；菜单 236×243 向上在 (469,540)、5 项 34 高各有图标、点「连接应用」→ `#connect-apps-modal` display flex 且菜单收起、点「本地执行」→ `#settings-panel` display flex + active tab=computer + `#gp-locexec-row` 可见；`#voicechat-btn` SVG 为麦克风 rect x=9 y=3；生成中 `#send` display none、`#turn-cancel` 32×32 @ (1251,804) 黑底白方块、无文字；亮/暗/生成中截图 `/tmp/222-composer-{idle,menu,busy,dark}.png`；`prove_view_coord` 92/0、`audit_style` 0、`prove_copy_contract` 16/0、`verify_ui --full` 7/7（⚠ AH-05 基线、gp96 缺密钥）、eval EVAL PASS、harness_audit 47/0、check_harness 128/0、moon test 460/460、gate 73/74（唯一红 gp96） | `hosts/desktop/index.html`、`hosts/desktop/i18n_dict.js`、`features/botark_composer.js/.css`、`features/botark_icons.js`、`features/index.js`、`harness/skills/botark-design/{SKILL.md,references/inputs.md,references/components.md,references/checklist.md,references/icons.md}`、`scripts/prove_view_coord.js`、`scripts/prove_agent_loop_electron_midrun.mjs`、`auto-iterate-log.md` 第 222 轮、走查报告 A36 | 产品 + 实现 |
| P1 | 第 223 轮候选：① 模型 Phase 1 续（本机授权 provider 模型池「本机」来源标 + 一键设为当前/加为备用、Magpie 运行态接入验证、WorkBuddy/豆包官方通道调研）；② 主功能切换续（对话返回可选恢复上次右栏；指挥台/需求台占位与视图名三语走查）；③ A25 Phase 1 对象托盘 `.ark-tray` + 过程折叠 `.ark-worklog`；④ 驾驶舱 Phase 1b（源缓存/定时刷新/ops-funnel 步骤文案/timeline 追加）；⑤ 余下 feature 内联 `<svg>` 迁 `window.__arkIcon`；⑥ 需求状态/动作文案三语化；⑦ 输入条「＋」菜单补齐键盘导航（↑↓/Home/End/Esc/焦点回「＋」）与焦点可见 | next | 先规格后实现；不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`verify_ui.js` 一条命令校验；gate 不新增红；新输入控件先读 `references/inputs.md` §4 | 第 221/222 轮日志「未完成项/下一轮建议」、走查报告 A35/A36 | 产品 + 实现 |
| P1 | 第 223 轮探索：本地 Coding Agent 作 Bot（claude 2.1.251 / pi 0.82.0 / codex 0.162.1 / opencode 1.19.3 本机全已装；非交互入口 + 模型注入点 + Claude 协议桥结论写入设计文档 §10）+ 建议 Phase 0 探测列表 / Phase 1 新建 Bot 选引擎 + 单聊 adapter + 项目模型注入 | explored（第 223 轮，未改应用代码） | 设计文档 `harness/reports/2026-12-19-local-agent-bots-design.md` §10；`auto-iterate-log.md` 第 223 轮；本机 help/版本探测输出 | 设计文档 §10、`auto-iterate-log.md` 第 223 轮 | 产品 |
| P0 | 第 224 轮：本地 Agent Phase 0 只读探测 —— `hosts/shared/local_agents_probe.js` 探测 4 引擎（path/version/三态 ready/not_found/unavailable，spawnSync `--version` 3s 超时，不读凭据/不联网/不落盘）+ `ipc/local_agents.js` 只读域 + preload `localAgentsProbe` + 模型中心「本地 Agent 外援引擎」段（图标圈 + 引擎名 + 状态胶囊 + 版本 + 提示 + 刷新钮 + 只读备注）+ 三语 18 键 + `prove_local_agents.js` 47/0 | done（第 224 轮） | 不改/不增长 `app_main.js`/`host_ffi.js`/`runtime_server.js`；不新增同步 IPC；未注册进运行时桥（桌面工具链，SHELL_ONLY 登记理由）；`audit_style` 0；`prove_copy_contract` 16/0、`prove_runtime_parity` 15/0、`prove_view_coord` 92/0、`prove_desktop_start` 12/0、`prove_app_identity` 36/0、harness_audit 47/0、check_harness 128/0、moon test 460/460；CDP 9333 真机复验四行 ready：claude 2.1.251 / pi 0.82.0 / codex 0.162.1 / opencode 1.19.3；en 零中文泄漏；⚠ AH-05 既有基线非本轮引入 | `hosts/shared/local_agents_probe.js`、`hosts/desktop/ipc/local_agents.js`、`preload.js`、`features/model_center.js`、`i18n_dict.js`、`index.html`、`scripts/prove_local_agents.js`、`gate.js`、`prove_runtime_parity.js`、设计文档 §7/§10.3、走查报告 A37、`auto-iterate-log.md` 第 224 轮、`/tmp/224-local-agents.png` | 产品 + 实现 |
| P1 | 第 225 轮候选：① 本地 Agent Phase 1：新建 Bot 对话框「引擎」段控（内置 BitBot / Claude Code / Pi / Codex / OpenCode，已装绿点/未装灰+安装提示）+ 工作目录 + 权限三档 + 模型来源（跟随项目模型 / Agent 本机配置 / 指定模型）；`bots.json` 容错新增 `kind:"local_agent"`、`engine`、`cwd`、`permission`、`modelSource`、`model`；宿主 `hosts/shared/local_agent/`（runner 非交互 spawn、事件归一化 → 正文/过程折叠/文件变更卡/审批卡；adapters；model_bridge 注入项目模型；临时配置隔离结束清理）；先单聊 + fake CLI 确定性门禁；② 模型 Phase 1 续（本机 provider 来源标/一键设当前备用/Magpie 运行态）；③ 「＋」菜单键盘导航；④ A25 Phase 1；⑤ 驾驶舱 Phase 1b | next | 先拍板默认权限档与「跟随 Agent 本机配置/额度」模式；不改/不增长 `app_main.js`/`host_ffi.js`；不新增同步 IPC；`verify_ui.js` 一条命令校验；gate 不新增红；默认最小权限、不 push、不读不存 Agent token；Claude 无 Anthropic 端点走 127.0.0.1 协议桥 | 设计文档 §10、第 223/224 轮日志 | 产品 + 实现 |
| P0 | 第 225 轮：本地 Agent Phase 1 切片 A —— `hosts/shared/local_agent_bot.js` Bot 规格白名单归一 + 校验纯模块（`kind` host/local_agent、`engine` 对齐探测模块、`cwd`、`permission` plan/workspace/ask、`modelSource` project/follow/model、`model` 仅 model 来源保留；`normalizeSpec`/`botSpec`/`isLocalAgentBot`/`validateLocalAgentBot`；非法枚举回落默认、非法 engine 不静默换引擎、旧记录按 host）+ `scripts/prove_local_agent_bot.js` 32/0 + `gate.js` 登记 | done（第 225 轮） | 纯数据纯函数，不写盘/不联网/不 spawn/不依赖 Electron，仅 require 探测模块；未接线 `product_surface.js`（避开 AH-05 巨型文件增长）；不改/不增长 `app_main.js`/`host_ffi.js`/`runtime_server.js`；不新增同步 IPC；`prove_local_agent_bot` 32/0、`prove_local_agents` 47/0、`prove_copy_contract` 16/0、`prove_runtime_parity` 15/0、`prove_view_coord` 92/0、`prove_desktop_start` 12/0、`prove_app_identity` 36/0、harness_audit 47/0、check_harness 128/0、moon test 460/460；⚠ AH-05 既有基线与 gp96 缺密钥非本轮引入 | `hosts/shared/local_agent_bot.js`、`scripts/prove_local_agent_bot.js`、`scripts/gate.js`、设计文档 §10.3、`auto-iterate-log.md` 第 225 轮 | 产品 + 实现 |
| P0 | 第 226 轮候选：① 本地 Agent Phase 1 切片 B —— 宿主 `hosts/shared/local_agent/`（`runner.js` 非交互 spawn + 事件归一化 → 正文/过程折叠/文件变更卡/审批卡、`adapters/{claude,pi,codex,opencode}.js`、`model_bridge.js` 注入项目模型、临时配置隔离结束清理）+ fake CLI 确定性门禁，先单聊最小闭环；② 本地 Agent Phase 1 切片 C —— 新建 Bot 对话框「引擎」段控（内置 BitBot / Claude Code / Pi / Codex / OpenCode，已装绿点未装灰+安装提示）+ 工作目录 + 权限三档 + 模型来源；`bots.json` 容错新增 `kind:"local_agent"` 等字段（`botsCreate` 接线放独立模块）；③ 模型 Phase 1 续；④ 输入条「＋」菜单键盘导航；⑤ A25 Phase 1；⑥ 驾驶舱 Phase 1b | next | 先拍板默认权限档（建议 workspace）、是否开放 follow 模式（建议开放）、先接哪几个引擎（建议 Pi/Codex/OpenCode 直连，Claude 走临时 settings/协议桥）；不改/不增长 `app_main.js`/`host_ffi.js`/`product_surface.js`/`runtime_server.js`；不新增同步 IPC；不默认 `--auto`、不 push、不读不存 Agent token；危险动作回审批卡 | 设计文档 §10.3、第 225 轮日志「未完成项/下一轮建议」 | 产品 + 实现 |
| P0 | 第 226 轮：本地 Agent Phase 1 切片 B1 —— `hosts/shared/local_agent/events.js` 九类事件归一 + `aggregate()`（正文/文件变更/工作过程步骤/权限请求/用量/退出码/错误）；`runner.js` 注入式 adapter 编排（spec 守卫、空 prompt/缺 adapter/host 记录拒绝、超时竞态中止、结果契约）；`prove_local_agent_runner.js` 32/0 + gate 登记 | done（第 226 轮） | 纯数据纯函数，不直接 spawn/不联网/不依赖 Electron；adapter 注入；未接线桌面运行时，未进 pack-box 清单（接线切片再补）；不改/不增长 `app_main.js`/`host_ffi.js`/`product_surface.js`/`runtime_server.js`；不新增同步 IPC；`prove_local_agent_runner` 32/0、`prove_local_agent_bot` 32/0、`prove_local_agents` 47/0、`prove_copy_contract` 16/0、`prove_runtime_parity` 15/0、`prove_view_coord` 92/0、`prove_desktop_start` 12/0、`prove_app_identity` 36/0、harness_audit 47/0、check_harness 128/0、moon test 460/460；⚠ AH-05 既有基线与 gp96 缺密钥非本轮引入 | `hosts/shared/local_agent/events.js`、`hosts/shared/local_agent/runner.js`、`scripts/prove_local_agent_runner.js`、`scripts/gate.js`、设计文档 §10.3、`auto-iterate-log.md` 第 226 轮 | 产品 + 实现 |
| P0 | 第 227 轮候选：① 切片 B2：真实 spawn 工厂（进程组/超时整棵树 kill/输出限流截断/环境白名单）+ 至少一个直连引擎 adapter（Pi 或 Codex）+ `model_bridge.js` 项目模型路由注入 env/临时配置（不落盘工作目录、结束清理）+ fake CLI 脚本化 fixture 门禁；② 切片 C：新建 Bot 对话框「引擎」段控 + `bots.json` 容错 `kind/engine/cwd/permission/modelSource/model` 接线（独立模块避开 `product_surface.js` 增长）；③ 模型 Phase 1 续；④ 输入条「＋」菜单键盘导航；⑤ A25 Phase 1；⑥ 驾驶舱 Phase 1b | next | 先拍板默认权限档（建议 workspace）、follow 模式（建议开放）、先接引擎（建议 Pi/Codex/OpenCode 直连，Claude 临时 settings/协议桥）；不改/不增长 `app_main.js`/`host_ffi.js`/`product_surface.js`/`runtime_server.js`；不新增同步 IPC；不默认 `--auto`、不 push、不读不存 Agent token；危险动作回审批卡 | 设计文档 §4/§5/§10.3、第 226 轮日志「未完成项/下一轮建议」 | 产品 + 实现 |
