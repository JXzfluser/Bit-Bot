# 人发完这一篇，界面里没有地方告诉 Bot 已发（第 76 轮，#54）

## 为什么这一轮不是继续修需求台

北极星账本连续几周是同一句：**待发 8 / 已发 0**，缺口写「人闸最小动作：后台草稿箱搜标题 → 点发表 → 回来跑 track --title」。前半句是产品该保留的人闸；后半句是产品欠的债 —— 人按界面提示发完，还得回终端敲命令，北极星才动。

`feltLoopView` 自己已经把这句话写在条上：L2 的 `next_unlock = "发表后 track 回填阅读"`。界面上没有任何按钮对应它。这就是「闭环」缺的最后一段：不是没做，是**只做到「请你去发」，没做「发完了告诉我」**。

需求台那几条 `next`（侧栏 0 也在占位胶囊、空态两句重复、行距两套）本轮不动 —— 它们影响观感，不影响北极星；等有人真的发完一篇、L3 有数据再说。

## 改动

| 层 | 文件 | 做了什么 |
|---|---|---|
| 流水线 | `hosts/shared/wechat_pipeline.js` | 新增 `attestPublished(id,{by,at,note})`：只认 `publish` 阶段（或已有 `media_id` 的待发稿）；写 `publish.json` 的 `mode:"live"` / `publish_id:"manual-YYYYMMDD"` / `live_at` / `attested{by,at,note}`，`stampStage(id,"track")`；二次调用 `already:true` 不重写；`not_ready` / `removed` / `no_article` 三种拒绝都**不动文件** |
| 口径 | 同上 `describeArticle` | 带 `attested.by` 的已发稿，详情写「人确认已在后台发出」，不冒充微信回执 |
| 运行时 | `hosts/shared/runtime_server.js` | 新增写方法 `wechat.pipeline.attest`（`validArticleId` 校验 → pipeline → 回 `article` + `board`） |
| 壳 | `hosts/desktop/preload.js` | `wx.attest` 走岔路口 `bitbot:wx:attest → wechat.pipeline.attest` |
| 壳 | `hosts/desktop/main.js` | `ipcMain.handle("bitbot:wx:attest")`（运行时没起时的落回口）；`wx:run` 的 `action=attest` 也留一份 |
| 界面 | `hosts/desktop/index.html` | 工作条第三个次键「我已在后台发表」，只在 `level===2 && art.id` 出现；点击 → 记账 → 重读条子；三语各四句 |
| 样式 | `hosts/desktop/ui_components.css` | 次键 `flex:0 0 auto` + `nowrap`：均分宽度会把七字标签断成两行、高 7px |
| 门禁 | `scripts/prove_content_workbench.js` | A1–A6 落盘契约（临时数据根）、A7–A12 接线与三语 |
| 门禁 | `scripts/prove_runtime_parity.js` / `prove_runtime_server.js` | 账本收 `wx.attest`；写方法白名单收 `wechat.pipeline.attest` |

## 验证（如实）

- `prove_content_workbench` **27/0**（新增 12 条）；`prove_runtime_server` 294/0；`prove_runtime_parity` 15/0
- `gate --all` **65/65**（36.9s）；`moon test` 460/460；`eval_wechat --all` PASS；`harness_audit` 47/0；`check_harness` 128/0
- 隔离数据根（`os.tmpdir()`）上的落盘读数：`publish_id="manual-20261214"`、`attested.by="owner"`、`stage=track`、二次调用 `already:true`、`design` 阶段不写 `publish.json`、`deleted_from_draft_box` 的稿拒绝、`statusBoard` 里这篇从 `need_you` 挪进 `done`
- 真机（7305 / 9231 / `/tmp/bb-ud26`）：内容群工作条 `L2 · 人发一篇` / `本周北极星卡在人发：先发这一篇` / `公众号后台 → 草稿箱 → 搜优先标题 → 核对 → 发表。`，四颗键 `复制正文 254×25 / 复制标题 70×27 / 打开成稿 70×27 / 我已在后台发表 106×27`，均单行、无溢出
- 全链路（真机里从渲染层调）：`window.bitbot.wx.attest("no-such-id")` → `{code:"no_article", hint:"没有这篇：no-such-id"}`；直接打运行时 RPC 同结果，均未写任何文件
- **没做**：真机上点成一次成功 attest。真稿只有人真的在后台发过才该点 —— 在没发的稿上点一次，就把北极星「已发」写成假的。成功路径由 A1–A6 在临时数据根上验，不做假样本

## 坑

- 只改渲染层 → `location.reload()` 够；改 `main.js` / `preload.js` / `runtime_server.js` → **必须重启 App 和运行时**。这轮先只 reload，`wx.attest` 回了「未知动作：attest」，白查一轮。
- 上一轮遗留的 Electron（`--user-data-dir=/tmp/bb-ud21`）仍占着 9231，新起的实例绑不上端口，CDP 一直在问旧进程要 DOM —— 表现为「改了没生效」。起 App 前先 `lsof -ti :9231`。
- 新方法进运行时，`prove_runtime_server` 的写方法白名单和 `prove_runtime_parity` 的绑定账本会同时红：它们就是用来逼「新写路径必须登记」的，按设计补账，不改口径绕。

## 未完成 / 下一轮

- 真机点成一次成功的 attest（等人在后台发一篇之后）。
- 工作条进 L3 还需要 `north.published_this_week`，strip 目前只读 `wx.board()`，没有 north 入参 → 记完之后条子回到 L1/L2，而不是 L3。下一轮补 north 或直接读 `board.done`。
- 需求台三条观感 `next`（在办 0 时侧栏仍挂「0 未关」胶囊、空态两句重复、侧栏行距与主区两套）仍未做。
