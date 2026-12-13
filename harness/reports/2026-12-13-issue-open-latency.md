# 建单为什么卡半分钟：一次网络往返 vs 十二次

日期：2026-12-13 ｜ 分支 `feat/b8-duty-review` ｜ 第 64 轮

## 现象

60 轮真机时记过：「`issue.open` 从界面发起慢到 60s+，卡片停在『在建单…』」。
62/63 轮都把它列成 P0，本轮处理。

## 拆开看是两件事

**① 建单前先同步了 11 个标签。**
`scripts/issue_loop.js` 的 `ensureLabels()` 是「每个标签跑一次 `gh label create --force`」，
标签表里有 `req`、6 个 `bot:*`、4 个 `role/*` —— 串行 11 次网络往返。而它刚好只在建单前调用。
本机 `gh api` 单次往返实测 **0.87~1.05s**，11 次就是 **10~12s**，网差时翻几倍。

**② 服务端是 `spawnSync`。**
`hosts/shared/runtime_server.js` 的 `runIssueCli` 用同步子进程。服务端单线程 ——
子进程跑多久，整台运行时（healthz、别的卡的状态轮询、SSE、任何 RPC）就停多久。
所以不只是「建单慢」，是「建单时整个界面是冻的」。两者叠加就是「点了没反应，半分钟才出号」。

## 改法

1. `ensureLabels()`：先 `gh label list --limit 200 --json name,color` 一次，**只补真缺的**（正常 0 次写入）。
   新增 `issue_loop labels` 子命令可计量：`标签就绪：11 个，新建 0 个`，实测 **1.44s**。
2. `cmdOpen`：**建单只发一次 create**；gh 拒绝且错误里含 label 时，才补标签再重试一次。
   正常路径从「12 次往返」降到「1 次」。
3. `runIssueCli` 改 **async spawn + Promise**（带超时 SIGKILL，剥 `BITBOT_` 环境）；
   `runIssueCliLong` 直接复用。六个调用点（list/view/open/claim/close/patrol）全部 `await`。
4. 加测试缝 `BITBOT_ISSUE_LOOP`：门禁可以用一个「故意睡 2s」的假 CLI 验证「服务端不被阻塞」。
   真路径始终是仓库里的 `scripts/issue_loop.js`。
5. 界面兜底：建单 15s 未回，状态行换成「网络慢：单已提交，别重复点（回来会自动变成 #号）」，
   成功/失败都清掉这个定时器（`clearSlow`）。

## 验证

**端到端（真建单，随后 not planned 关闭）**

| | 旧 | 新 |
|---|---|---|
| `issue.open` 端到端 | ≈ 12s+（11 次 label 往返） | **2571ms**（1 次 create 往返，实测 `#52`） |

`#52`「（验收单）建单耗时探针」建完即 `gh issue close 52 --reason "not planned"`，状态已确认 `CLOSED`。
不做这一步就没有真数字，做了就留下一条诚实的探针记录。

**新门禁 `prove_runtime_async_issue`（14/0，已接进 `gate --all`）**

- 源码口径 A1–A7：async spawn、超时 kill、long 复用、六处 await、剥 `BITBOT_`、测试缝。
- 建单路径 B1–B3：只 list 一次 / 只 create 一次 / `labels` 可计量。
- 行为口径 C1–C4（假 CLI 睡 2s）：
  - **慢动作在跑时 healthz 最慢 4ms**（改造前会被卡满 2s）；
  - 慢动作最终仍返回 `ok`，且确实慢过 1.5s；
  - 两个 2s 请求并发完成 **2049ms**（不串行）。

**其余**：`prove_runtime_server` 294/0（runtime 改动后复跑）、`prove_issue_desk` 97/0（新增 D43 慢网提示）、
`prove_copy_contract` 15/0、`gate --all` 见日志。

## 没做 / 注意

- `gh` 本身一次往返 ~1s 改不了（网络）。2.5s 已是「一次往返 + 进程启动」的下界。
- 没有做「本地预分配编号」：那会和 GitHub 真编号打架，宁可等 2.5s 拿真号。
- 仍欠：隔离 `BITBOT_DATA_ROOT` 的启动说明、失败原因结构化到条款级、jsdom 行为级门禁。
