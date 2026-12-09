# 把运行时跑在云服务器上

这份文档只回答一件事：**怎样让 Bit Bot 在一台没有图形界面的机器上跑起来，并且让桌面壳（或别的前端）连上去用它。**

一句话结构：

```
        ┌──────────────┐   HTTP + SSE   ┌─────────────────────────┐
        │  任意薄壳      │ ─────────────> │  runtime_server.js      │
        │ (Electron/Web) │   Bearer token │  数据层 + 内核 + 审批    │
        └──────────────┘                └─────────────────────────┘
                                              └─ data/（唯一真相）
```

壳可以换，可以同时开多个；`data/` 和业务实现只有一份，住在服务端。

## 1. 五分钟起一台

```bash
git clone <repo> /workspace/bitbot && cd /workspace/bitbot
npm --prefix hosts/desktop ci           # 只装依赖，不需要打包
export BITBOT_RUNTIME_TOKEN=$(openssl rand -hex 32)
bash scripts/start-runtime.sh
```

看到 `[runtime] ready: http://127.0.0.1:18768/healthz` 就好了。

自检三条：

```bash
curl -s localhost:18768/healthz                    # {"ok":true,"schema":1,...}
curl -s -H "Authorization: Bearer $BITBOT_RUNTIME_TOKEN" localhost:18768/methods | head -c 400
curl -s -H "Authorization: Bearer $BITBOT_RUNTIME_TOKEN" -H 'content-type: application/json' \
     -d '{"method":"sessions.list","args":[]}' localhost:18768/rpc | head -c 300
```

## 1.1 上线前跑一次自检

```bash
export PATH="$HOME/.moon/bin:$PATH"
node scripts/runtime_doctor.js --token "$BITBOT_RUNTIME_TOKEN"
```

十项，只读、不写任何文件、不改配置：Node 版本、MoonBit 内核、仓库完整、数据根
（在不在 checkout 内、可不可写）、LLM provider（含 `.env.local` 与 `active.json`
不一致的提醒）、服务可达、令牌有效、设备令牌数、事件流是否真的在吐帧。

- 全绿 → 退出码 0，可以对外；
- 有 ✗ → 退出码 1，末尾直接把「先修哪些」列出来；
- 有 `!` → 警告，通常是"能跑但别这么上线"（anon 模式、没配 provider、0 台设备）。

想顺带确认模型域名通不通，加 `--probe-llm`（会往 `/models` 发一次请求，401 也算通）。

## 2. 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `BITBOT_RUNTIME_TOKEN` | 无（**必填**） | 缺失直接退出码 2。比较是常量时间的。 |
| `BITBOT_RUNTIME_PORT` | `18768` | |
| `BITBOT_RUNTIME_HOST` | `127.0.0.1` | 只绑回环是默认形态；请用反代对外。 |
| `BITBOT_DATA_ROOT` | `<repo>/data` | **必须在 checkout 内**，否则内核 `moon exited 255`（内核 cwd 是它上一级，要找 `moon.mod`）。 |
| `BITBOT_ENV_LOCAL` | `<repo>/hosts/desktop/.env.local` | 凭证文件；服务端与桌面共用同一套白名单/掩码实现。 |
| `BITBOT_DATA_LOCK_TIMEOUT_MS` | `20000` | 写锁等待上限。 |
| `BITBOT_DATA_LOCK_STALE_MS` | `120000` | 持锁者多久没动静算死。 |
| `BITBOT_RUNTIME_APPROVAL_TIMEOUT_MS` | `120000` | 审批握手超时（超时按拒绝，不按同意）。 |
| `BITBOT_RUNTIME_HEARTBEAT_MS` | `15000` | SSE 心跳。 |
| `BITBOT_RUNTIME_EVENT_RING` | `200` | 事件环形缓冲长度：断线重连时最多补发这么多帧。 |
| `BITBOT_RUNTIME_MAX_STREAMS` | `32` | 同时在线的事件流上限，超了回 `503 too_many_streams`（泄漏的页面不能把 fd 吃完）。 |
| `BITBOT_RUNTIME_AUTH_FAIL_MAX` | `20` | 同一来源在窗口内鉴权失败多少次开始限速。 |
| `BITBOT_RUNTIME_AUTH_WINDOW_MS` | `60000` | 失败计数窗口。 |
| `BITBOT_RUNTIME_AUTH_LOCK_MS` | `60000` | 触发后锁多久（期间回 `429`，带 `retry_after_ms`）。 |
| `BITBOT_RUNTIME_ALLOW_ANON` | 关闭 | 仅限本机调试，别在生产打开。 |

## 3. 让桌面壳连过来

壳这边只要两个变量，行为就整体切到 HTTP：

```bash
export BITBOT_RUNTIME_URL=http://127.0.0.1:18768
export BITBOT_RUNTIME_TOKEN=<同一把 token>
```

`preload.js` 里只有一个岔路口：通道在 `CHANNEL_TO_METHOD` 表里（当前 89 条）且
运行时可用 → `POST /rpc`；否则原样走 IPC。**没配这两个变量时，桌面行为与改造前
完全一致**，所以可以一个环境一个环境地切，不必一次全换。

判断当前窗口到底走哪条：

```js
await window.bitbot.runtime.info()
// { enabled:true, url:"http://...", transport:"http", bridged_channels:89 }
```

订阅事件（SSE）：

```js
const off = window.bitbot.runtime.subscribe((msg) => { /* llm-stream / room-updated ... */ },
                                            { events: ["llm-stream", "room-updated"] });
```

服务端侧等价写法见 `hosts/shared/runtime_client.js`（Node 用的那份）。注意
**EventSource 不能带 header**，所以 `/events` 允许 `?token=`；对应的取舍是这条
路径不记访问日志、推荐仍然只绑回环。

事件流两条承诺：

- **每帧带 `id`（单调递增）**。EventSource 断线重连时会自动带 `Last-Event-ID`，
  服务端从环形缓冲里把漏掉的帧补发（默认 200 帧，`BITBOT_RUNTIME_EVENT_RING` 可调）；
  已经追平就不重放。这是「事件明明发生了、界面没动」的主要堵点。
- **连接数有上限**（默认 32）。超了回 `503 too_many_streams`，而不是让它悄悄把 fd 吃完。

群里"这一轮没交出来"是**一等事件**，不是正文：`rooms.list` 会给这类系统消息带上
`fail:{failed,stage,reason}`（判定在 `hosts/shared/transcript_rules.js`，一份口径），
壳负责折叠成一行"交付失败 · 第 N 棒 · 环节"并可展开原文。新增失败形态时改那一个函数，
不要在各端各写一套正则。

## 3.7 手机端能发群消息（`rooms.send`）

只读控制台不算壳。`rooms.send {room_id,text}` 只做三件事：**确认真有这个群**
（否则回 `room_not_found`，不先回 `accepted` 再失败）、**同群并发挡一道**
（`room_busy`，进程内一把锁）、**接单后立刻返回** `{ok:true,accepted:true,at}`，
真正的扇出跑在后台，进度与结果全走既有事件（`room-queued` → `room-orchestrating`
→ `room-updated` / `rooms-changed`）。壳不轮询、不改文案，只按事件收 pending。

一个真机踩到的坑，写在这里免得再踩：底部导航是 `position:fixed` 的，`main` 如果不给它
留高度（`padding-bottom:calc(58px + var(--safe-b))`），输入区就会被压在导航底下 ——
**看得见、点不到、永远发不出去**。门禁里有一条正则盯着这行。

桌面端走 `rooms.orchestrate`（同步跑完再回），手机端走 `rooms.send`（异步接单），
但**同一个群只有一把锁**：锁在 `rooms.orchestrate` 里抢（它是唯一真入口），
`rooms.send` 拿住锁再调它，靠一个 `Symbol` 键 `ROOM_LOCK_HELD` 放行 —— JSON 造不出
Symbol，外部调用方拿不到后门。撞上就回 `room_busy`，桌面显示"同样的任务正在执行中"，
手机提示"这个群还有一轮在跑，等它回来再发"。

**事件只在运行时活着的时候送得到。** 运行时中途重启，那一轮就凭空没了，`room-updated`
永远不会来 —— 光等事件的话，手机上那条 pending 会一直转圈、输入框一直禁用，用户以为
"发不出去"。所以 `rooms.list` / `rooms-changed` 给每个群带 `running: true|false`（就是
锁里那个集合），壳以它为准：在跑就显示 pending（换手机、刷新页面也看得到），不跑了但
本地还挂着 busy 就收掉并直说"这一轮被重启打断了，没有回执"。

两条壳的铁律也顺手钉进门禁：

- **输入框里的字是用户的**：`setComposer` 不许清输入框。以前每调一次就 `ta.value=""`，
  这轮跑完刷新一下，打了一半的草稿就没了。清空只发生在"已经发出去"那一下。
- **重连对齐不许把自己炸掉**：`openRoom` 是同步函数，`resync()` 里曾经写成
  `openRoom(state.room).catch(...)`，于是每次断线重连都在群视图抛 `undefined.catch`。

真跑证据（本地 18798）：`rooms.send` 回 accepted 后立刻 `rooms.orchestrate` → 0.00s 回
`room_busy`；再发一条 `rooms.send` → 同样 `room_busy`；7s 后这一轮结束，orchestrate 正常
跑通（锁释放）。门禁只钉形状（谁抢锁、谁带着锁进来、标记必须是 Symbol），因为夹具群
没有真 bot，扇出几毫秒就结束，撞不上锁。

客户端侧：重连成功（收到 `ready`）时应当主动拉一次当前视图 —— 补发能补帧，补不了
浏览器把页面挂起时丢掉的东西。`hosts/web/{index,mobile}.html` 都是这么做的。

## 3.8 手机端产物页

以前手机产物页是「先列群、再逐群 `artifacts.list`」：8 个群 8 次往返，手机上每次半秒起，
打开要转好几秒；顺序还跟着群走，最新那份常被压在最下面。现在走 `artifacts.listAll
{limit,offset}`（100 个方法）：一次扫完、按最新时间倒序、回 `total/has_more`，壳负责
按「今天/昨天/N 月 N 日」分组、行里给时:分、底部「加载更多」。

正文渲染也跟着修了两处，都是"人打开产物第一眼不该看见的东西"：

- 产物正文开头那段 YAML（`--- artifact: report … ---`）是给机器看的，渲染前剥掉；
- Markdown 表格不再是一屏竖线：390px 放不下五列，所以一行一块、列名在左值在右，
  单元格里的 `<br>` 当换行；`>` 引用渲染成左侧竖线的段落。

## 3.9 人也能给产物表态（`artifacts.review`）

产物评审以前只有 bot 那条路（`artifacts.reviewByBot`），人看完了没法表态 —— 验收就得
回电脑前。现在多一个**人**的方法（101 个方法，写方法；随后 `artifacts.share` 为 102，见 §3.10）：

`artifacts.review {room_id, artifact_id, decision: approve|block, note}`

- 打回**必须**写理由，缺了回 `review_note_required`，不落半个状态；
- 理由写进 `review.blocking`，通过时清空 —— 桌面端读的是同一份 review 字段，
  所以在手机上说"通过"，桌面那张卡片也会变成已通过；
- 它不冒充模型判断：`reviewer` 记的是 `human`，bot 评审走另一条路。
- 手机产物页正文底部因此多了「通过 / 打回」，打回时展开一句理由输入。

## 3.10 产物详情与"发到群"（`artifacts.share`）

产物页能读之后，还差两件人天天要干的事：**看清这份东西的来历**、**把它甩给另一个群**。

详情（壳侧）：标题下面补一行「交稿：谁 · ≈花多少钱」（`versions[].by` 与 `cost.usd`，
没有就不印），多版时给「版本历史（N）」展开每一版的版本号、时间、交稿人、字数。正文
第一行如果就是标题，不再重复印一遍 —— 页头已经有了。

发到群（服务端）：`artifacts.share {room_id, artifact_id, target_room_id?, note?}`（102 个
方法，写方法）。

- 产物本身一个字都不动：只在目标群的转录里追加一条 `kind:"artifact"` 的引用，带
  `artifact_id` 与 `source_room_id`；
- 缺参数回 `room_and_artifact_required`，产物不在回 `artifact_not_found`，目标群不在回
  `room_not_found`（先校验再写，不留半条假消息）；
- 成功后广播 `room-updated{reason:"artifact_shared"}` 与 `rooms-changed`，桌面/手机同时
  看到；手机群视图把这条渲染成蓝色引用卡，点开直接进产物全文；
- 默认目标就是产物所属群，也可以指定 `target_room_id`（手机上是「发到哪个群」的选择面板）。

## 3.11 回合排队（`turn_queue`，不再是 turn_in_progress）

以前运行时只跑一个回合，第二个（手机和桌面同时发、或者两台设备同时发）直接回
`turn_in_progress` —— 用户看到"发不出去"，而他那句话根本没进过队列。现在改成明规则：

- 谁先来谁跑，后来的**按顺序等**；轮到它再开始，回执里带 `queued_ms`（等了多久）；
- 等的时候广播 `turn-queued {turn_id, session_id, queue_position, active_turn_id}`，
  手机顶部状态条显示「排队中 · 前面 1 个」；进场时广播 `turn-started`；
- `turn.status` 同时给出 `active`、`queue`（含 position）与 `queue_length`；
- `turn.cancel {turn_id}` 两种都能取消：排队中的直接摘掉并回 `turn_cancelled`，不会
  让人干等一个已经不要的回合；正在跑的还是走原来那条 cancel 通路；
- 排队逻辑单独在 `hosts/shared/turn_queue.js`，不需要 LLM/HTTP 就能单测（门禁里用假
  时钟钉顺序、取消与回执）。

真跑验证（临时实例 + 真模型）：第一个回合约 1.1s 完成；第二个在 `turn.status` 里排第 1，
等了 368ms 后跑起来并正常回答；第三个排队后被 `turn.cancel` 取消，立刻拿到
`turn_cancelled`，队列归零。

## 3.12 亮色主题与"装到主屏幕"

### 主题

手机页原先只有深色。现在多一组亮色真值（`[data-theme="light"]`：底 #f4f6fb、白卡片、
深字、深描边），不是简单反色 —— 顶栏玻璃、底部输入条、代码块、蓝引用卡、toast 都各自
有一份亮色覆盖，白底上不会糊成一团。切换入口在右上「⋯ → 设置」：

- 跟随系统（默认，`prefers-color-scheme` 变化实时生效）；
- 浅色 / 深色（手动选定后按选定来，记在 `localStorage["bitbot.theme"]`）。

### PWA

- `/manifest.webmanifest`：`start_url=/m`、`display=standalone`、192/512 图标、
  亮暗两套 `theme-color`；
- `/icons/{icon-192,icon-512,apple-touch-icon}.png` 由脚本生成（蓝→靛渐变圆角 + B）；
- `/sw.js`：**只缓存壳**（`/m`、manifest、图标），`/rpc` 与 `/events` 明确跳过 ——
  活数据被缓存住，用户看到的只会是旧答案；页面走网络优先、断网回缓存；
- 运行时的静态路由只认这五个固定路径（不做目录遍历），`sw.js` 用 `no-cache`。

真跑验证：浏览器里 `serviceWorker.getRegistrations()` 有 `/sw.js` 且刷新后
`navigator.serviceWorker.controller` 为真，manifest 解析出 start=/m、display=standalone、
图标 192/512；手机上「添加到主屏幕」即可全屏打开 `/m`。

## 3.13 事件流改一次性票（`events.ticket`）

`EventSource` 不能带请求头，所以以前 `/events?token=<长期令牌>` —— 长期凭证进了 URL，
会落在浏览器历史、反代访问日志、Referer 里。现在：

- 开流之前先 `POST /rpc {method:"events.ticket"}`（带 Bearer），换一张
  `bbt_` 开头的票：默认 60 秒有效（`BITBOT_SSE_TICKET_TTL_MS`，夹在 1s–300s），
  **用一次就作废**；
- `/events?ticket=…` 只认这张票；`?token=` 默认**直接 401**，排障时可临时设
  `BITBOT_EVENTS_ALLOW_TOKEN=1` 放行（`deploy/runtime.env.example` 里有注释）；
- 断线后不能拿旧票重连：三个壳（手机 `/m`、网页 `/`、桌面 preload）都在
  `onerror` 里关流 → 重新换票 → 再开；换不到票就退避两秒重试，不认输。

真跑验证：票第一次能拿到 `ready`，同一张票第二次 401，过期票 401，瞎编 401，
`?token=` 401；页面里杀掉运行时 → 状态「连不上」；重新拉起 → 自动换票回到「在线」，
`/healthz` 的 `sse_clients` 回到 1，全程零 pageerror。

## 3.14 内容线进手机（`wechat.pipeline.*`）

公众号那 8 段（选题 → Brief → 初稿 → 审稿 → 排版 → 发布 → 跟踪 → 复盘）以前只在
桌面和内核工具里，换个壳就看不见，等于这条线不存在。现在运行时开三个**只读**方法：

| 方法 | 返回 |
| --- | --- |
| `wechat.pipeline.list` | 全部稿子 + 8 段中文名 + 按阶段计数；每行带阶段、审稿阻断/提醒数、最近一次阅读/涨粉 |
| `wechat.pipeline.get {id}` | 单篇：阶段历史、审稿结论、数据样本、正文摘要（1200 字）、HTML 字节数 |
| `wechat.weekly {from,to}` | 周复盘：篇数、最高/最低、分类均值、**下一批约束**（可直接执行的那几句） |

手机 `/m` 多了一个「内容」页：顶部是周报给的下批约束，下面是稿子；点进去看 8 段进度条、
审稿卡在哪、阅读/涨粉，还能复制阶段摘要。

**写侧一条都不开**：建稿/审稿/发布留在 Host 工具里，发布不可回滚，必须走带 AppID/Secret
与人工确认的那条路。稿件 id 会拼进文件路径，所以 `../` 这类 id 直接 `invalid_article_id`。

## 3.15 素材包导出（`wechat.cards.*`）

贴图 PNG 由桌面端的 `wx_card_render` 离屏截图产出（要 Electron 的 `BrowserWindow`），
服务端**不重画**，只负责清点与打包——没有 Chromium 就明确没有，不伪造一张空图。

| 方法 | 行为 |
| --- | --- |
| `wechat.cards.list {id}` | 列出这篇 `cards/*.png`（名字/字节/时间），只认 png |
| `wechat.cards.export {id}` | 打一个 zip：`cards/*.png` + `copy.md`（正文）+ `publish-checklist.md`（标题/阶段/卡片清单）；返回 base64、文件名、张数、字节数 |

- 没出图 → `{ok:false,error:"no_cards"}`，手机上的按钮也会直接显示“还没有卡片”，不做点了才报错的假入口；
- 单篇超过 **30MB** → `export_too_large`，先在桌面删旧版卡片；
- zip 是自带的 `hosts/shared/zip_store.js`（store 不压缩、UTF-8 文件名），不引第三方包；
- 文件用 ASCII 名（`copy.md` / `publish-checklist.md`），避免 macOS 自带 `unzip` 把中文名显示成乱码。

真跑：5 张卡片的稿子导出 **719KB**，zip 内 7 个条目、`testzip` 通过、零 pageerror。

## 3.16 人味分与审稿归档

**人味分（0–100）是发布前的硬闸门**，不是文风提示。`reviewContent` 现在多返回
`humanness: {score, ok, reasons, positives, stats}`；`score < 70` 直接进 `blockers`
（`code: "humanness_low"`），发布阶段因此拿不到 payload。

- 扣分项：模板腔（首先/其次/综上/赋能/闭环/随着…的发展）、句长过于均匀、平均句长 >40；
- 加分项：具体数字、第一人称、短句、口语、引语、提问、具体时间；
- 校准：两篇真实成稿 **70 / 84**，一段典型模板文 **32**；阈值 70。

**审稿归档**：改稿会让上一份审稿失效，但不再 `unlink`。`saveDraft` 把
`review.json` 挪进 `review-history/<时间>.json`，`wechat.pipeline.get` 返回
`review_history: {count, last_at, last_ok, last_draft_sha1}`。这样页面上能说清
「旧审稿已被哪次改稿作废」，而不是记录凭空消失、历史里却写着“审稿通过”。

## 3.17 对标信号（`wechat.signals.*`）

记「低粉出了高阅读」的样本，用来拆钩子和结构。**不是爬虫，也不做题材复刻**：
数据靠手工录，服务端只负责校验、算倍率、排序、去重。

| 方法 | 作用 | 读写 |
| --- | --- | --- |
| `wechat.signals.list` | 按倍率降序列出，带 `summary {accounts, median_ratio, max_ratio}` | 只读 |
| `wechat.signals.ingest` | 录一条：`account`、`followers`、`read`、`likes?`、`title?`、`url?`、`published_at?` | 写 |
| `wechat.signals.brief` | 生成「选题参考」markdown（倍率 / 标题 / 可拆结构 / 不可学项） | 只读 |
| `wechat.signals.remove` | 按 `id` 删除 | 写 |

**倍率 = 阅读 ÷ 粉丝**（保留两位）。三条拒收：

- `followers_invalid`：粉丝 ≤ 0，倍率没有意义；
- `not_a_hit`：阅读 < 粉丝，直接拒——那是账号体量带的，不是内容被推；
- `duplicate_signal`：同一 `url` 不重复记。

数据落 `<dataRoot>/wechat-mp/signals.json`（`{version:1, signals:[…]}`），人读、可 diff。
手机端「内容」页在“下一批约束”下面显示前 3 条（倍率标签 + 粉丝/阅读），
点「＋ 记一条」在底部表单里录，存完就地刷新。

**接进选题**：最高倍率的一条会作为外部约束进 `wechat.weekly`——既进 `constraints`
数组，也印进 markdown：「对标 ×47.91「…」：先拆它的标题钩子（带具体数字、第一人称），
下一批只借结构，不复用题材。」信号删掉后这条约束随之消失，不残留。

`wechat.signals.brief` 给的是可直接粘进选题对话的 markdown：每条样本列倍率、粉丝/阅读/
点赞率、标题、**标题里看得见的结构特征**（数字、人称、问句、反差、具体金额/时长、
身份标签），并明确写「不可学：题材、当事人身份、具体结论」。仓库里没有原文，
所以只拆标题，不假装分析正文。

**边界**：只读令牌能看；录入/删除走写方法，需要写作用域。信号只影响选题参考，
不会自动改 Brief 或标题——避免把“抄爆款”写进流水线。

### 3.18 内容漏斗与排程日志轮转（2026-12-09）

**`wechat.pipeline.funnel`（只读，113）**：`{days?}` 默认 7，夹在 1..90。返回
`steps`（选题 / 成稿 / 审稿过 / 已发布，每段带相对上一段的 `rate`）、
`reads {n, median, max}`、`topics_pool`、`stale_reviews`、`summary`。
四个数是对**同一批本周新建的稿**逐篇判定，不是按阶段名数当前状态 ——
发出去停在 `track` 的稿仍然算「成稿 / 已发布」，不会从漏斗里消失。
手机与网页内容页顶部都直接渲染这四个数，不再让人自己数。

**排程日志轮转**：`hosts/shared/routine_log_rotation.js` 在每次 fire 后每 50 次
看一眼 `data/routines` 目录，超过 800 个文件就把旧的 `fire-*.json` /
`daemon-sweep-*.json` 和 `drafts/routine-*.json` 按月并进 `archive/*.jsonl.gz`
（保留最近 500 / 200 / 500 个），归档成功才删原文件。一次性收口用：

```bash
node scripts/compact_routine_logs.js --dry-run   # 只看会动什么
node scripts/compact_routine_logs.js             # 去重任务 + 归档日志
```

`host-routines.json` 的读取与写入都走 `hosts/shared/routine_store.js`，同 id
多行会合成一行（保留有 `last_fired_at` / `next_due` 的那条），避免又出现
「一条重名任务每分钟都到期」。

### 3.19 内容写侧：放行 / 推进 / 进草稿箱（2026-12-09）

三个方法都是 `write:true`：只读设备令牌调不动。

**`wechat.pipeline.override`** `{id, reason, draft_sha1?, by?}` — 人工放行。
理由少于 10 字直接 `reason_required`；带 `draft_sha1` 时必须等于当前草稿
（否则 `stale_draft`）。写入的 `review.json` 与机器审稿同构，额外带
`overridden / by / reason / auto_ok / blockers`，并把旧结论挪进
`review-history/`；阶段历史也会留一条「人工放行：…」。改稿后这条结论
和机器审稿一样立刻作废。

**`wechat.pipeline.advance`** `{id, stage, note?}` — 一次只推一步。
跳阶段回 `stage_skip`，往回退回 `stage_not_forward`；进 `publish` 仍由
pipeline 检查「有一份和当前草稿 hash 对得上的通过审稿」。

**`wechat.publish.draft`** `{id, confirm:true}` — 只写公众号草稿箱，
不碰群发。没有 `confirm:true` 回 `need_confirm`；没排版回 `not_designed`；
缺封面回 `no_thumb`；没凭证时如实 `no_credentials`（干跑不伪造 media_id）。
**`wechat.pipeline.metrics`** `{id, read, share?, comment?, new_followers?}` —
回填公众号后台数据。阅读必填（`read_required`），其余缺省 0，写进
`metrics.json` 并把稿子推进到跟踪；漏斗与周复盘下一读立即可见。

**`wechat.cover.upload`** `{id, file?}` — 从这篇自己的 `cards/` 里挑一张
`cover*` 图上传素材库，写回 `meta.thumb_media_id`。只取文件名，路径穿越
一律拒；干跑模式返回 `dry_run:true` 且**不写假 media_id**。干跑时发布允许
一个 `DRY_RUN_COVER` 占位，请求不发出、回执也不冒充已上传。

**`goals.list` / `goals.set` / `goals.step`** — 目标对象。目标不是 prompt：
有 `success`（怎么算完成）、`due`、`budget`、`next_action`、`state`
（open/blocked/done）和 `evidence[]`。`step` 必须带证据（≥5 字），没写
`success` 不能 `done`；完成后不再接受推进。Bot 侧对应 `goal` 工具，
只有 `list / step / block` 三个动作，不能自己新建目标。

**`wechat.topics.list` / `wechat.topics.add` / `wechat.topics.promote`** —
选题池。列表按「有没有一手证据」排序，默认只回未立稿的题；`add` 收
`{title, kind?, evidence?, untested?, heat?}`，同题不重复入池；`promote`
`{id}` 才建稿目录，同一条选题只立一次（重复回 `duplicate:true` 与原稿 id）。

手机详情页对应五个动作：放行 / 推进 / 上传封面 / 回填数据 / 进草稿箱；
内容页另有选题池：加选题、点「立稿」直接进这篇稿的详情。群发仍然只在桌面做。

## 4. 反向代理

服务端只认 Bearer token，前面用 Caddy：

```
bot.example.com {
    reverse_proxy 127.0.0.1:18768
    encode zstd gzip
}
```

完整模板（SSE 单独路由 + flush_interval -1 + 访问日志 output discard + 安全头）在
`deploy/Caddyfile.example`，别只抄上面这几行。

要点：

- `GET /events` 必须关掉缓冲（Caddy 默认不缓冲，nginx 要 `proxy_buffering off;` 且
  `proxy_read_timeout` 放到 ≥ 5 分钟），否则流式会整段憋住。
- 不要把 `?token=` 写进任何会被转发的日志。
- 要公网多端用，先想清楚「谁有 token = 谁能下指令」；目前没有按用户隔离的权限层。

## 5. 常驻

```bash
sudo cp scripts/bitbot-runtime.service.example /etc/systemd/system/bitbot-runtime.service
sudo install -d -m 700 /etc/bitbot
printf 'BITBOT_RUNTIME_TOKEN=%s\n' "$(openssl rand -hex 32)" | sudo tee /etc/bitbot/runtime.env >/dev/null
sudo chmod 600 /etc/bitbot/runtime.env
sudo systemctl daemon-reload && sudo systemctl enable --now bitbot-runtime
journalctl -u bitbot-runtime -f
```

环境变量整份样例在 `deploy/runtime.env.example`；一台新机器从 0 到能用的完整顺序（含
每一步怎么确认）在 `deploy/README.md`；日常升级走 `scripts/deploy_remote.sh`（默认只打印
命令，加 `--run` 才执行）。

从**外面**验收这台机器（TLS / 令牌 / 数据面 / SSE 有没有被反代憋住）：

```
node scripts/deploy_check.js --target https://你的域名 --token <token>
```

两条硬约束：

- **守护进程只能有一个。** `daemon.ensure` 在服务端形态下回 `not_owned_here` ——
  定时任务的守护交给 systemd；服务端再 fork 一个，就是两个守护抢同一批任务。
- 停机走 `SIGTERM`：回合是长活，`TimeoutStopSec` 给足（模板里 30s），别直接 `-9`。

## 6. 数据与备份

- 所有状态都在 `data/`（`sessions` `bots` `rooms` `tasks` `routines` `llm` `workspace`…）。
  备份就备份这一个目录；`data/workspace/*/work/` 里可能有嵌套 git 仓库，别对整棵树
  `git add -A`。
- 写操作走文件锁（`hosts/shared/data_lock.js`，`O_EXCL` + 退避）。**同一时刻只能有
  一个进程在写**：不要把同一份 `data/` 同时挂给两个运行时实例。
- 凭证在 `BITBOT_ENV_LOCAL` 指向的文件里，`upsert` 语义（只改自己那几个键），
  不要手动整份覆盖。

## 7. 排错对照

| 现象 | 原因 |
| --- | --- |
| 启动即退出码 2 | 没给 `BITBOT_RUNTIME_TOKEN`。 |
| `/healthz` 通，但 `turn` 报 `fetch failed` | 模型厂商域名不可达（例：`apihub.agnes-ai.com` 在某些网络被劫持）。`export BITBOT_LLM_PROVIDER=deepseek` 或换 base_url。 |
| 内核 `moon exited 255` | `BITBOT_DATA_ROOT` 不在 checkout 内。 |
| 所有方法 404 | 连到了别的进程。先看 `/methods` 数量对不对（当前 124：111 + `wechat.signals.brief` + `wechat.pipeline.funnel` + 五个内容写方法 + 三个选题池方法 + 三个目标方法）。 |
| 壳里 `window.bitbot` undefined | preload 崩了。窗口是 `sandbox:true`，preload **不能** require 仓内模块 —— 门禁 `prove_runtime_parity` 钉了这条。 |
| 写接口偶发「同一份数据被两头改」 | 有第二个实例在写同一份 `data/`。 |

## 8. 自带的浏览器薄壳

运行时自己会在 `GET /` 发一个页面（`hosts/web/index.html`，单文件、无构建、无外链）：

```
http://<host>:18768/
```

打开 → 粘 token → 左侧导航（会话 / 群 / 待批 / 产物 / 内容）、右侧对应视图。
会话页发消息走 `/rpc` 的 `turn`，事件走 `/events`；待批页能直接「允许一次 / 拒绝」。
它和桌面壳是**同一个运行时的两个客户端**，数据完全共享：桌面里建的会话，浏览器里
立刻能看到。

导航是单源的：`GET /nav.js` 发出的目的地清单（`hosts/shared/nav.js`）同时喂网页左栏
与手机底栏，两个壳只决定怎么排（竖栏 / 底栏），id、文案、顺序、图标不再各抄一份。
桌面壳**不消费**这份清单——它的左轨是应用域导航（对话 / 自动化 / 应用 / 设置），
群、产物、内容活在各域内部；两套 taxonomy 硬合并只会得到一个谁都不像的菜单。

这就是「UI 是可替换薄壳」的可执行证明：换掉 Electron 不需要动服务端一行代码。

安全口径：页面本身不鉴权（它还没有 token），但 `/rpc` 一个都不能少；token 只存在
`sessionStorage`，不写进 HTML，也不进 URL（只有 `/events` 因为 EventSource 的限制
才允许 `?token=`）。页面与接口同源，所以不需要 CORS。

## 9. 手机端

同一个运行时还带一页手机界面：`GET /m`（或 `/mobile`）。它不是桌面界面的缩小版，
也不走第二套接口 —— 换的是布局，`/rpc` 与 `/events` 与桌面完全一样。

五个页签（同样来自 `/nav.js`）：

- **会话**：列表 + 对话 + 发言（真回合，桌面关着也行）
- **群**：每个群的成员数与最后一句话；点进去看这一轮的发言（只读）
- **待批**：待批准的动作，拒绝 / 允许（过期的只给「总是允许」，因为服务端会如实
  拒掉 `allow_once`）
- **产物**：按群列出交付物，点开读当前版本正文
- **内容**：公众号稿子的八段进度、审稿结论与人味分、导出素材包、对标信号（含录入）

两处"不假装"：群里发言在手机上**禁用并写明原因**（扇出回合几十秒，关页面就断在
半路，这条留给桌面）；产物写操作（create / version / rollback）没有开到服务端，
因为没有编排上下文就没有「谁在写第几版」。

### 9.1 设备令牌（手机用这个，别用 admin 令牌）

启动时那把 `BITBOT_RUNTIME_TOKEN` 是 **admin**：能签发/吊销设备、能调一切。
手机不该拿它 —— 丢了就是整机可写。给手机签发一把设备令牌：

```bash
curl -s -X POST localhost:18768/rpc \
  -H "Authorization: Bearer $BITBOT_RUNTIME_TOKEN" -H 'content-type: application/json' \
  -d '{"method":"runtime.devices.issue","args":[{"name":"iPhone","scopes":["read","write"]}]}'
# → {"id":"dev-…","token":"bbd_…","scopes":["read","write"]}
```

| 作用域 | 能做 |
| --- | --- |
| `read` | 一切 `write:false` 的方法（看会话/群/产物/待批） |
| `write` | 加上写方法（发言、审批、改设置） |

口径（都由服务端判，不看前端）：

- 明文令牌**只在签发那一次**返回；磁盘 `<data>/runtime/devices.json` 只存 sha256，
  备份泄漏不等于令牌泄漏；
- 设备令牌**不能**签发新设备、**不能**读 `/methods`（那是运维面）；
- 没有 `write` 就调写方法 → `403 scope_denied`；调 admin 方法 → `403 admin_only`；
- 吊销只影响那一台，下一次请求立刻 401：

```bash
curl -s -X POST localhost:18768/rpc -H "Authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' -d '{"method":"runtime.devices.revoke","args":["dev-…"]}'
curl -s -X POST localhost:18768/rpc -H "Authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' -d '{"method":"runtime.devices.list","args":[]}'
```

`/healthz` 会回 `devices` 数量，方便确认吊销生效。

> 注意：匿名 `/healthz` 只回 `ok/schema/uptime_ms/methods/auth/devices/sse_clients/events_seq`；
> `data_root` 与 `pid` 只给带 admin token 的请求 —— 探针不需要知道数据在哪，反代后面这些会被扫。
> 如果你的监控脚本原来在匿名 healthz 里取 `data_root`，要改成带 token 取，或看别的字段。

**还没做的**：签名级设备凭证（ADR 0008 的 ed25519，签名盖住方法/参数/时间戳/nonce）。
现在这层挡得住"手机丢了"和"令牌外泄后单独吊销"，挡不住拿到令牌后的重放；
公网可达之前建议再上签名那一层。

## 10. 还没搬到服务端的 62 个通道

它们归**壳**：文件/头像选择器、系统保存对话框、OS 默认程序打开、托盘/快捷键/通知、
屏幕截帧与麦克风、中继与入站 webhook、vault、electron-updater（OTA）、应用菜单、
gh CLI、grok 迁移、`daemon.ensure`。每一类在 `scripts/prove_runtime_parity.js` 的
`SHELL_ONLY` 表里都有中文理由；想改判，得同时改那张表和 `WRITE_ALLOW`，否则门禁会红。

`artifacts.reviewByBot` 已经接上了（要的正是群响应者回合，运行时侧有 `roomStack`）：
真跑一轮 1.9s，reviewer 读完交付物给回 `blocked` + 四条 blocking，并把结论写回
artifact 和任务图。
