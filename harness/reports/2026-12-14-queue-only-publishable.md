# 待发的队列里不许有发不了的稿

第 82 轮 · 2026-12-14 · 分支 `feat/b8-duty-review`

## 一句话

箱里 9 篇「等你发」里，有 1 篇正文 0 张图——人在后台点开它只会看到一屏纯文字，发不了；而看板把它和其余 8 篇一起算成「已就绪」。本轮把这 1 篇从「等你发」里摘出来，单独说清它缺什么。

## 为什么这轮做这个

三行盘点：

- 上一轮：第 81 轮把首图变成 `design` 的固定产物（`2848b42f`，13 文件），门禁全绿。
- 最大阻塞：账号 `40164` 仍没通，10 篇稿压在草稿箱等人发；本周（12-14 起）`published_this_week` 还是 0。
- 本轮目标：**别让人点进一篇发不了的稿**。

北极星这周的分母已经达标（`ready_this_week 1 / target 1`），瓶颈不在 Bot 产能，在人那一下点。所以本轮不加库存、不铺新功能——把「等你发」这个数弄干净。理由很直接：人之所以肯照看板做，是因为看板说「这篇能发」时它真能发；只要掺进一篇发不了的，「待发 N 篇」这个数就废了。

## 证据（本轮现核）

拿本机房里的 10 篇 in-box 稿，逐篇过一遍门面判据（`publish_readiness.judgeNewsItem`，输入取本机 `article.html` / `meta.digest` / `meta.thumb_media_id`）：

| 标题 | 正文图 | 封面 | 字数 | 判定 |
|---|---|---|---|---|
| Agent 接手周报后，我每周省下 90 分钟 | 1 | 有 | 649 | ready |
| 2 次回滚后，我为什么还留着这版 Skill | 1 | 有 | 1186 | ready |
| 124 个方法的运行时，为什么我把 UI 做成薄壳 | 1 | 有 | 721 | ready |
| **一个人的内容团队：6 步从找题走到待发** | **0** | 有 | 941 | **needs_fix：正文一张图都没有** |
| 6 步：稿子从找题走到待发（已撤箱） | 0 | 有 | 1646 | 已撤箱，不算待发 |
| 一张图看懂我们的 Agent 怎么跑完一件事 | 1 | 有 | 1381 | ready |
| 我毙掉 2 篇 AI 稿，改出 3 条审稿规矩 | 1 | 有 | 971 | ready |
| 我的 Bot 卡在 0 条选题 | 1 | 有 | 1507 | ready |
| 一篇稿只让我做 2 次判断：六步走到待发 | 1 | 有 | 182 | ready |
| 9 篇待发稿，5 篇一张图都没有 | 1 | 有 | 1025 | ready |

同时核了「本机这份是不是就是推上去的那份」：10 篇的 `article.html` mtime 全部比 `publish.json.at` 早 1–3 秒（推箱时读的就是同一份），所以这份判据对后台那版有解释力；本轮也把这条做成判据——**推箱之后本机又改过的，不再替后台那版背书**。

## 改了什么

1. `hosts/shared/wechat_face.js`（新）：把 `judgeNewsItem / titleIssue / digestIssue / normText / plainText` 和三个阈值从 `scripts/publish_readiness.js` 挪进 shared。判据原来只在终端、还要凭证读后台；现在 `hosts/shared` 里有一份，界面和 CLI 读同一套。
2. `scripts/publish_readiness.js`：改成 require 并原样再导出（`prove_publish_readiness` 42/0 未动），**判据只有一份**。
3. `hosts/shared/wechat_pipeline.js` 的 `describeArticle` 箱里分支：进箱前先过门面闸。过不了（或缺件、或本机在推箱后又改过）→ `who: "bot"`、`status: "箱里那版缺件"`、`detail` 写清缺什么 + 「账号通了补图重推一版」；`evidence` 带 `face_issues / face_drift`。
4. `hosts/shared/wechat_human_board.js`：新增 `broken_line`（「箱里另有 N 篇缺件（纯文字 / 没封面），别点它发表」），文本板单起一段点名；缺件的稿不再混进「机器还在做的」里数第二遍。`workbenchStripCopy` 透传 `brokenLine`（界面暂不外露，等一次真实使用再定）。
5. `scripts/pack-box.sh`：shared 清单补 `wechat_face.js`（漏了就成包内死 require）。
6. `scripts/prove_content_workbench.js` B38–B41（67 → 72）：纯文字稿不占名额、缺件单列并说清缺什么、条子另起一句且噪声只数真能发的、交接只指能发的那篇。顺手把 B2 的 fixture 补成「真能发的一份」（原来只有 `state.json` + `publish.json`，正文和 meta 都没有——那本来是假 fixture）。

## 验证

| 项 | 结果 |
|---|---|
| `eval_wechat.js --all` | PASS（public 20/20、heldback 5/5） |
| `harness_audit.js` | PASS=47 FAIL=0 |
| `check_harness.js` | PASS=128 FAIL=0 |
| `gate --all` | **OK 65/65**（41.0s） |
| `moon test` | 460/460 |
| `prove_content_workbench` | **72/0**（B38–B41 新增） |
| `prove_publish_readiness` | 42/0（判据搬家后口径不变） |
| `prove_box_pack_list` | 24/24 |
| `prove_felt_loop` | 12/0 |

真跑读数：

- `wx board`：`need_you 9 → 8`，新增一段「箱里另有 1 篇缺件（纯文字 / 没封面），别点它发表：- 「一个人的内容团队：6 步从找题走到待发」」，噪声从 8 → 7，优先标题不变（「一篇稿只让我做 2 次判断：六步走到待发」）。
- `north_star.js --json`：`ready_this_week 1 / published_this_week 0 / ready_now 11 / need_you 8 / felt L2 · 人发一篇`。
- `wx.js doctor`：仍 `errcode 40164 / can_draft false`（账号侧没动）。

## 坑

1. 「在箱」只证明 `media_id` 在，不证明人点开能看到东西——`need_you` 必须再过一道门面闸，否则这个数迟早会撒谎。
2. 判据只能在「本机这份就是推上去的那份」时说话；比 mtime 与 `publish.json.at` 是最省的判断（10/10 都是早 1–3 秒）。推箱后又改过的，一律按「后台那版是旧的」处理，不替它背书。
3. 判据放 `scripts/` 的模块界面读不到，放 `hosts/shared/` 才能两处共用；新增 shared 文件必须同步 `pack-box.sh`（`prove_box_pack_list` 会红）。
4. 缺件的稿已经在 `bot_doing` 里，文本板若照旧再列一遍「机器还在做的」，同一篇会被数两次——两处必须互斥。

## 未完成（如实）

- 那篇纯文字稿仍躺在草稿箱里：补图要重推，重推要 API，`40164` 没通。看板现在只做「别点它」，不做「已经修好」。
- 两篇箱外稿（`design`）仍等手动接力，那条路仍没人真走过。
- 首图仍只有一种版式；`guessType` 含「跑」判 `doc` 未修；分享/留言/关注三格仍无界面。
- 本轮未 push：远端仍 `de60fa30`，本地 `2848b42f`。

## 下一轮建议

1. 白名单通了：先给那篇纯文字稿补图重推（`cover --auto` → `publish`），再看 `need_you` 是不是 9 篇全部 ready。
2. 没通：把「箱里 N 篇里 2 篇标题讲的是同一件事」清出来（3 篇都在讲六步走到待发），合并同类稿比再造新稿更值。
3. `guessType` 那条小债顺手收（含「跑」判 `doc`，连续 4 单判错）。
