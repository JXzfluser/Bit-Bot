# 第 77 轮：发完之后那一段（L3 点亮 + 阅读数就地回填）

日期：2026-12-14 · 分支 `feat/b8-duty-review`

## 为什么是这一段

第 76 轮让「我已在后台发表」能落账，但闭环的最后一格仍然空着：

- `feltLoopView` 在界面里只拿 `board` 调（`refreshWorkbenchStrip` → `workbenchStripCopy(board)`），**没有 `north` 入参**，`level` 永远停在 L1/L2。人点完记账、`publish.json` 也写了，条子还喊「去发表」。
- `published >= 1 || reads >= 1` 合成同一个 L3，于是「本周已发 1 篇、一条阅读样本都没有」也会说「本周已有回填」——账是假的。
- 阅读数在运行时早有写方法（`wechat.pipeline.metrics` → `recordMetrics`），界面**零入口**。未认证号 `datacube` 恒 48001，这个数只能人看一眼后台再填；不填，L3 永远点不亮。

一句话：钱已经收到了，收据还没法签。

## 候选与取舍

| 候选 | 用户价值 | 证据 | 成本 | 风险 | 结论 |
|---|---|---|---|---|---|
| A. 板自带北极星数 + L3 点亮 + 阅读数就地回填 | 高（北极星最后一段） | 强（76 轮报告、`feltLoopView` 自带 next_unlock、`metrics` 方法无界面） | 中 | 中（数据口径） | **本轮做** |
| B. 需求台三条观感（0 胶囊 / 空态两句 / 行距两套） | 低（不碰北极星） | 中 | 低 | 低 | 继续往后排 |
| C. 自动抓阅读数 | 中 | 弱（无凭证，48001） | 高 | 高（编数） | 否 |

## 改了什么

1. `hosts/shared/wechat_pipeline.js`：`weekStartMs()` / `northCounts()`，`statusBoard()` 返回体加 `north{published_this_week, reads_n, week_from, latest_published}`；口径与 `scripts/north_star.js` 一致（本地周一 00:00、按 history 阶段跃迁数篇、阅读样本沿用 `funnel(7d)`），工厂返回对象里导出两个新函数。
2. `hosts/shared/wechat_human_board.js`：
   - `feltLoopView` 的 `north` 缺省回落 `board.north`（这一条是根因修复：所有「只拿 board 调」的地方从此判得到 L3）。
   - L3 拆两种说法：`reads>=1` → 「L3 · 价值回填 / 本周已有阅读回填」；只有 `published` → 「L3 · 已发出待回填 / 本周已发 N 篇，还差一次阅读回填」，并给出「看阅读数、填进下面这一栏」这一步。
   - 新增 `needs_reads` / `can_attest` / `latest_published`；`workbenchStripCopy` 按「这一步要人做什么」选篇：要回填 → 刚发的那篇；已回填 → 箱里的下一篇。
   - L3 有阅读样本且箱里还有稿：条子写「本周已闭环 N 篇；箱里还有 M 篇」，主键复制的就是下一篇正文。
3. `hosts/desktop/index.html`：条子里加「阅读数 + 记下」一栏（`#wb-metrics/#wb-read/#wb-read-save`），只在 `copy.needsReads && art.id` 出现；`saveWorkbenchReads()` 走 `wx.metrics`，回车即提交；「我已在后台发表」的可见条件从 `level===2` 改成 `copy.canAttest`；三语各四句（`wbReadLabel/wbReadSave/wbReadDoing/wbReadOk/wbReadBad`）。
4. `hosts/desktop/preload.js`：`wx.metrics(id,opt)` + 岔路口 `"bitbot:wx:metrics": "wechat.pipeline.metrics"`。
5. `hosts/desktop/main.js`：`ipcMain.handle("bitbot:wx:metrics")` 在运行时未起时如实回 `runtime_unavailable`，**不另写一份盘**。
6. `hosts/desktop/ui_components.css`：回填栏样式（`.wb-metrics` 一行、`.wb-read` 76×26、`#wb-read-save` 与条子主键同黑底、hover 不跳蓝）。

## 验证

- `node scripts/gate.js --all` → **65/65**（38–39s）。
- `node scripts/eval_wechat.js --all` → **EVAL PASS**；`harness_audit` **47/0**；`check_harness` **128/0**；`moon test` **460/460**。
- `prove_content_workbench` **43/0**：新增 B1–B7（临时数据根：板自带 north、周起点是本地周一、attest 后 `published_this_week=1` 且带出 `latest_published`、`reads=0` 时不说「已有回填」、回填后翻「价值回填」、north 为 0 不越级）、B8–B16（界面/preload/主进程/CSS/三语接线、L3 指向下一篇、等回填时不摆 attest）。
- `prove_felt_loop` **12/0**：新增 F11（只给 board 也判得到 L3 且说「待回填」）、F12（有样本换「价值回填」）。
- `prove_runtime_parity` / `prove_runtime_server`：`wx.metrics` 进绑定账本；`wechat.pipeline.metrics` 本来就在 `WRITE_ALLOW` 里，无需补。

### 真机读数（临时数据根 `/tmp/bb-north`，runtime 7305 + App 9231）

拷一份 `data/wechat-mp` → 对 `20261213-一个人的内容团队-六步走到待发` 跑 `attestPublished`（`publish_id=manual-20261213`、`stage=track`），运行时用 `BITBOT_DATA_ROOT=/tmp/bb-north` 起：

| 态 | 条子读数 |
|---|---|
| 已发未回填 | `L3 · 已发出待回填` ·「本周已发 1 篇，还差一次阅读回填」·「公众号后台 → 内容管理 → 看这篇的阅读数，填进下面这一栏。」· 回填栏 513×26 出现 · attest 收起 |
| 填 320 → 记下 | toast「记下了 320 阅读 · 这周的闭环齐了」· `metrics.json` `{read:320,share:0,source:"manual"}` |
| 回填后 | `L3 · 价值回填` ·「本周已闭环 1 篇；箱里还有 8 篇」·「搜下一标题 → 发表，发完点「我已在后台发表」」· 主键指向下一篇（`20261213-为什么我的稿子进了草稿箱…`）· attest 重新出现 106×27 |
| 对账 | `BITBOT_DATA_ROOT=/tmp/bb-north node scripts/north_star.js --json` → `published_this_week=1`、`felt_loop.reads_n=1`、`level=3`，与板同读数 |

## 坑（这轮新踩的）

1. **条子里的输入框会被通用 `input` 规则拉满**：`#wb-read` 初始 424×26，「记下」被顶到整条最右。条子内控件先 `flex:0 0 auto` 站住自己宽度。
2. **临时数据根要连 `desktop/rooms.json` 一起拷**：只拷 `wechat-mp` 时 App 侧栏显示「还没有群组」（群组走运行时 `rooms.list`），内容群进不去、条子不出现。
3. **按钮「变蓝」不一定是配色错**：`.bb-btn-primary:hover` 是 `#1570d8`，CDP 点完后鼠标停在键上，截图里看到的蓝是 hover。量 `getComputedStyle` 才分得清。
4. `Page.captureScreenshot` 带 `clip` 放大局部，比在整屏里猜像素可靠。

## 没做（诚实记录）

- 生产数据没有动：真机上「本周已发 1 篇」是临时数据根里的记账，真实账号仍是「待发 8 / 已发 0」，等人在后台真发一篇。北极星没变。
- 只回填「阅读数」，分享 / 留言 / 新增关注仍走 `wx.metrics` 的形参（默认 0），界面没给这几格 —— 先确认「填一个数就能闭环」再谈加字段。
- 需求台三条观感（0 胶囊 / 空态两句 / 行距两套）继续排在后面。

## 下一轮建议

1. L3 的「价值」还只有 `reads_n`（样本篇数）没有实际中位数：条子可以说「本周闭环 1 篇，阅读 320」，让「价值」有数字而不只是状态。
2. 验证 `evidence` 里 `manual-*` 与真实 `publish_id` 在周复盘 / `weekly_report` 口径下不会互斥。
3. 需求台三条观感一起收（一次改完，别再拆三轮）。
