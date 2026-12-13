# 第 79 轮：把北极星的分子从 0 推到 1，然后撞上 40164

- 上一轮完成情况：第 78 轮顶栏按视图算、侧栏三条观感收口、条子带阅读数（`57b882c4`），门禁 65/65，`#56` CLOSED。
- 当前最大阻塞：`north_star` 的分子 `ready_this_week` 长期是 0 —— 十几轮都在改界面，本周没有一篇新稿被推到待发；且此前把「推不进草稿箱」笼统记成「未认证 → 48001」。
- 本轮目标：Bot 自己走完 选题→落稿→审稿→排版，把 `ready_this_week` 从 0 推到 1；顺带让交接点得到「本周新稿」的名字。

## 为什么这轮不碰界面

用户从第 66 轮起盯界面，最近五轮都在需求台与顶栏。但北极星的定义是「每周由 Bot 自主推进到『待发、人只审批』的闭环篇数」，读数是 `ready_this_week`。第 78 轮那一屏改完，这个数还是 0。

界面改动有确定回报：量一次像素、截一张图就知道对了。稿子没有这种即时反馈，任何一步卡住数就不动。产品判断：**这一轮必须产出一篇真稿，界面一个像素都不动**——否则「一个人的内容团队 OS」就退化成「一个人的界面工程」。

## 候选与取舍

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| 一篇新稿走完到待发 | 高（就是北极星分子） | 强（`ready_this_week 0`） | 中 | 中（内容判断） | 强（账本读数） | **本轮做** |
| 交接点名本周新稿 | 中（人先审哪篇） | 中（箱里 11 篇，主推是旧稿） | 低 | 低 | 强（单测） | **本轮做（小组件）** |
| 修 `guessType` 含「跑」判 doc | 低 | 强 | 低 | 低 | 强 | 推到下一轮 |

## 做了什么

1. **选题 + 落稿**：`wx.js topic add`（`tmxm5j1j1`，证据指向 `auto-iterate-log.md#第78轮`）→ `wx.js new --title "改了 78 轮界面，北极星还是 0" --form long`（id `20261213-改了-78-轮界面-北极星还是-0`，id 前缀取 UTC 日期，与历史稿一致）。
2. **正文 951 字**：先说结论（本周待发 0），一张四行对照表（我忙的事 / 当场能验吗 / 北极星动了吗），四条改法清单，文末 A/B。数字全部来自本机账本，文首写「数据来源」。
3. **首图**：`cards/cover-01.png`（1200×511，深色 + 巨大「0」），正文首行 `![](cards/cover-01.png)`。
4. **审稿**：`wx.js review` → `ok:true`，blocker 0、warn 0，人味分 100（短句比 0.51、句长 sd 16、模板腔 0 处）。
5. **排版**：`wx.js design` → `article.html` 6188 字节；账本读数 `ready_this_week 0→1`、`created_this_week 1`、`ready_now 11`。
6. **代码（小组件）**：`northCounts()` 新增 `new_ready_this_week{id,title}`（本周进入 design/publish、且当前仍停在这两个阶段的最后一篇）；`publishHandoffTitle()` 在 `need_you` 里优先它 —— 箱里压着十几篇时，人先审 Bot 这周交的那篇，旧稿退回噪声。

## 验证读数（全部实跑）

| 项 | 读数 |
| --- | --- |
| `north_star.js --json` | `ready_this_week 1`（原 0）、`created_this_week 1`、`ready_now 11`、`topics_orphan 0` |
| gaps 变化 | 「本周没有新稿推进到待发」这条消失；剩下「本周没有新稿进入已发/跟踪」等 4 条 |
| `prove_content_workbench` | 47/0（新增 B19 north 点名本周新稿、B20 交接优先新稿） |
| `gate --all` | 65/65（39.4s） |
| `moon test` | 460/460 |
| `eval_wechat --all` | PASS |
| `harness_audit` / `check_harness` | 47/0 / 128/0 |

## 新阻塞：40164，不是「未认证」

`node scripts/wx.js doctor`：

```
capabilities: { level: "none", can_draft: false, can_publish: false,
                can_read_stats: false, errcode: 40164,
                hint: "当前出口 IP 不在公众号后台的 IP 白名单里：设置与开发 → 基本配置 → IP 白名单" }
```

所以这篇停在 `design`（本机待发：审稿过、有首图、html 生成），**没有进微信草稿箱**。此前几轮把它记成「未认证 → `freepublish/*`、`datacube/*` 恒 48001」，那一半是真的（发布与数据接口），但「进草稿箱」这一步今天先被出口 IP 白名单挡住，两者的解锁动作不同：白名单是人去后台加当前 IP，认证是账号资质。

解锁后命令是现成的：`wx.js cover --id <id> --file cards/cover-01.png`（拿 `thumb_media_id`）→ `wx.js publish --id <id>`。

## 坑

1. **`design` 只等于「本机待发」**：`north_star` 的 ready 口径（design/publish + 审稿匹配）不检查封面与草稿箱，所以账本上「到待发」和「人能在后台看到」是两件事，报告里必须分开写，不能拿账本读数冒充已进箱。
2. **纯文字稿永远进不了箱**：`publish_readiness` 要求正文至少一张图、且封面在。写 long 体时必须同时出首图，否则到 publish 那一步会被自己的就绪检查拦住。
3. **`wx.js` 的 id 前缀取 UTC 日期**：本机 12-14 凌晨生成，id 是 `20261213-…`，与历史稿同规律，不要以为是写错了日期。
4. `wx.js board --json` 输出的是 human_board 形状（`ok/copy_title/need_you…`），不含 `north` —— 读北极星要用 `wx.js board` 的完整形态或直接 `north_star.js --json`。

## 产物

- 稿：`data/wechat-mp/articles/20261213-改了-78-轮界面-北极星还是-0/`（`draft.md` 951 字、`article.html`、`review.json`、`cards/cover-01.png`、`state.json` stage=`design`）
- 选题：`data/wechat-mp/topics.json` 的 `tmxm5j1j1`（已链稿）
- 代码：`hosts/shared/wechat_pipeline.js`（`northCounts` 加 `new_ready_this_week`）、`hosts/shared/wechat_human_board.js`（`publishHandoffTitle` 优先本周新稿）、`scripts/prove_content_workbench.js`（B19/B20）

## 未做 / 下一轮

- 推箱（`cover` + `publish`）没做：被 40164 挡，需要人先在后台把当前出口 IP 加进白名单。
- 本周「已发/跟踪」仍是 0：箱里已有 9 篇等人发，这一格只能由人动。
- `guessType` 含「跑」判 `doc`（#54/#55/#56 连续判错）仍未修。
- 下一轮建议：① 若白名单已加，把这篇推进草稿箱，`need_you` 从 9 变 10，并在真机上点一次「我已在后台发表」；② 修 `guessType`；③ 给 long 体补一条自动首图（现在靠人/靠模型临时生成）。
