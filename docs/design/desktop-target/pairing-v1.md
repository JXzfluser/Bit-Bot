# 配对 v1：局域网自动发现 + 6 位配对码（pairing-v1）

## 为什么要这一份

现状要求用户手抄两样东西：桌面配对地址（`http://192.168.x.x:18765`）和 64 位配对令牌。
真机反馈是：装完 App 第一屏是说明书，抄错一个字符就 401。这不是文案问题，是流程问题 ——
配对这件事本身应该像投屏/隔空投送那样：**在可信设备上点一下同意，另一台设备输一个短码**。

本文件是桌面端与手机端共同遵守的唯一线协议。两边都只许按此实现，不许各自发明字段。

## 不变的前提（不要动）

- ADR 0008：`POST /v1/turn` 仍要 `Authorization: Bearer <token>`；loopback 绑定仍是默认，
  放开局域网仍由「允许手机连接」/ `BITBOT_BIND_LAN=1` 决定。
- 配对令牌本身**不变**：仍是桌面已有的那一个 64 位 bearer。短码只是「把它交给这台手机」的
  引导流程，不引入第二套长期凭证。
- 现有 JSON 契约只加可选字段，不改语义、不删字段。
- 401 的流量不记在线证据（这条逻辑不变）。

## 安全口径（写清楚，别自欺）

- 局域网内 `/v1/turn` 的 bearer 本来就是明文 HTTP 传输 —— 能在 LAN 上嗅探的人今天就已经
  能看到令牌。因此「用短码换令牌」相对现状**不是**新的泄露面；但短码必须做到：
  1. 6 位数字，`crypto.randomInt` 生成（不许 `Math.random`）；
  2. 默认 TTL 5 分钟，过期即失效；
  3. 一次性：换过一次立刻作废（同一台手机重装要重新生成）；
  4. 每个码最多 5 次尝试，超了直接作废（防爆破；1e6 空间 × 5 次 ≈ 5e-6 蒙对概率）；
  5. 比较用常量时间（`crypto.timingSafeEqual`），失败原因不区分「不存在」与「已过期」，
     免得给攻击者当探针；
  6. 桌面 UI 上码可以被「立即作废」。
- `/v1/pair/discover` 只回答「这里有一台 Desktop、叫什么、在哪个端口」，**绝不**返回令牌、
  令牌掩码、或任何可推导令牌的东西。泄露面与已有的 `/health` 同级。

## 线协议

### 1) 发现（免鉴权，只读）

```
GET /v1/pair/discover
→ 200 {
  "ok": true,
  "service": "bitbot-desktop",
  "name": "ZFL-PC",            // os.hostname()，原样
  "version": 1,                // 本协议版本，将来只加字段
  "port": 18765,               // 实际绑定端口，不写死
  "pairing": {
    "code_active": true,       // 当前有没有有效的配对码
    "expires_in_ms": 214377    // code_active=false 时为 0
  }
}
```

- 不做任何鉴权，不要求 token；不记 presence。
- 未生成码时也要回答（`code_active:false`），否则手机没法告诉用户「桌面在，但还没点生成」。

### 2) 换令牌（免鉴权，但要短码；这是唯一的 bootstrap 面）

```
POST /v1/pair/redeem
{ "code": "482913", "device_name": "Pixel 7", "machine_kind": "android" }

→ 200 { "ok": true, "turn_token": "<64 位>", "base_url": "http://192.168.1.10:18765",
        "expires_in_ms": 0 }
→ 400 { "ok": false, "error": "invalid_code" }        // 码错/不存在/已过期/已用过，统一这个
→ 400 { "ok": false, "error": "attempts_exceeded" }   // 这个码尝试次数用满，已作废
→ 400 { "ok": false, "error": "bad_request" }         // 缺 code / JSON 不合法
→ 409 { "ok": false, "error": "pairing_not_open" }    // 桌面没放开局域网（LAN 未开）
```

- `machine_kind` 只允许 `android` / `ios`；其它值按 `bad_request` 处理（不新增机器身份）。
- 成功后该码立即作废，且**只能成功一次**。
- 失败也要计数（`attempts_exceeded` 之后连对的码也失效）。
- 成功应答额外带可选字段 `base_url_scope`：`private` / `cgnat` / `public` / `link_local` /
  `loopback`，说明这个 `base_url` 是从哪类网卡来的（真源 `hosts/shared/lan_candidates.js`，
  与桌面界面同一套排序 —— 桌面把 docker0 顶第一位是 bug，把 172.17.0.1 交给手机同样是 bug）。
  手机端**必须**读它：非 `private` 时配对成功也要如实提醒「手机大概率连不通」，
  不许静默保存一个连不通的地址当成功。
- 端口不许写死：桌面端口可被 `BITBOT_CN_INBOUND_PORT` 改，所以手机端扫描要接受候选端口，
  并以 discover 应答里的 `port` 为准做后续 redeem；UI 要能改端口（默认 18765，存 prefs）。

### 3) 生成 / 作废（只在桌面本机，IPC，不走网络）

`bitbot:pairing:code`，入参 `{ action: "issue" | "revoke" }`
→ `{ ok:true, code:"482913", expires_in_ms:299988, attempts_left:5 }`
→ revoke：`{ ok:true, code:"" }`
`pairingState()` 增加可选字段：`pair_code`、`pair_code_expires_in_ms`、`pair_code_attempts_left`、
`pair_page_url`（G-68 新增，可选；老客户端忽略即可）。

### 4) 配对说明页（只读，`GET /pair`；`GET /` 同页）

桌面弹窗里那颗按钮叫**复制配对链接**，那它复制出去的东西点开就必须是一页纸。
以前复制的是裸 `http://ip:port`，粘到微信 / 手机浏览器里得到的是
`unknown_cn_inbound_route` 的 JSON 404 —— 名字叫链接却不是链接，是半真。

```
GET /pair  → 200 text/html（未鉴权，只读）
```

页面上只有三块：**这是哪台桌面**（hostname + 实际端口）、**手机下一步做什么**
（打开 App → 点「连接 Desktop」→ 输 6 位码）、**现在能不能连**（局域网没放开时写
「只在桌面自己这台机器上开着」；放开时按 `lan_candidates` 的排名逐条列地址并标出
它是 private / cgnat / public / link_local，口径与桌面弹窗同一份真源）。

三条不许越过的线（`scripts/e2e_desktop_pair_page.mjs` 钉死）：

1. **不含任何凭证**：64 位令牌与配对码原文都不出现在这一页（它未鉴权，局域网里谁都敲得开）。
2. **不是第二个 redeem 面**：没有表单、不 fetch `/v1/pair/redeem`。谁在浏览器里输 6 位码，
   bearer 就落到那个浏览器里 —— 那不是配对的客户端，是白送一个令牌。配对动作只在 App 里做。
3. **不引外部资源**，并带 `noindex` / `no-store` / `nosniff` / `default-src 'none'`：
   走 `scripts/cn_inbound_tunnel.sh` 的公网隧道时这一页全网可见，不许被缓存、被索引。

顺带修的：未知路由的 404 应答里 `routes` 清单已经过期（连 `/v1/pair/*` 都没列），
现在列出 `/pair`、`/v1/pair/discover`、`/v1/pair/redeem`。

## 手机端流程（目标：两步，零抄写）

1. 首屏未配对时：对话区照常可用，中间一个「连接 Desktop」按钮（不再摆三段说明）。
2. 点下去 → 本机扫描：取手机自己的 Wi-Fi IPv4，枚举同 /24 的 1..254 打
   `GET /v1/pair/discover`（并发 32、单点超时 350ms），列出应答的桌面（名字 + IP）。
3. 点一台 → 输入 6 位码 → `POST /v1/pair/redeem` → 成功就把 `base_url` 与 `turn_token`
   写进 prefs，直接回到对话，可以开始说话。
4. 「凭证」里手填地址 + 令牌保留为高级兜底（不删），但不再是唯一入口。

失败必须说人话并区分：没搜到（「同一 Wi-Fi 里没找到 Desktop，桌面上点一下『生成配对码』」）、
码错（「配对码不对，还剩 N 次机会」）、码过期/用过（「配对码已失效，回桌面重新生成一个」）、
桌面没放开（「桌面那边还没点『允许手机连接』」）。

## 验收口径与已落地结果

| 证据 | 门禁 | 结果 |
| --- | --- | --- |
| 配对码生命周期（生成/TTL/一次性/次数用满/常量时间比较/revoke） | `scripts/prove_pairing_code.mjs` PC-01..08 | 全绿 |
| 真 HTTP：discover 形状与不含令牌、错码、对码、再用一次、次数用满、过期、非法入参 | 同上 PC-09..17 | 全绿 |
| **换到的令牌真能打通 `/v1/turn`** | 同上 PC-13 | 全绿 |
| base_url 走网卡排序，不给 docker0（PC-18）、LAN 未放开如实 409（PC-19） | 同上 | 全绿 |
| 桌面面板：生成配对码出 6 位数字 + 倒计时、可作废 | `scripts/e2e_android_roster.v2.mjs` AR-16/17（真 Electron） | 20/0 |
| 桌面「移动端远程控制」弹窗：入口、状态点 off→on 如实、码生成/刷新/作废与 Host 每步一致、复制链接回显、弹窗内零令牌控件、Esc/遮罩关闭且焦点归还、渠道列只有钉钉/飞书/企业微信且「去配置」真跳转、480 宽不破版 | `scripts/e2e_desktop_mobile_control.mjs` MC-01..11（真 Electron，G-67） | 11/0 |
| 配对说明页真 HTTP：`GET /pair` 与 `GET /` 回 200 text/html、写明主机名/端口/下一步、不含令牌与配对码、无表单不碰 redeem、未放开时说实话、404 清单不再过期、无外部资源、带 noindex/no-store/nosniff/CSP、弹窗复制的确实是这一页 | `scripts/e2e_desktop_pair_page.mjs` PP-01..10（真 Electron + 真 socket，G-68） | 11/0（修复前红 PASS=1 FAIL=10） |
| 手机端纯逻辑（/24 枚举、discover 解析、码校验、四种失败映射、scope 提醒） | `PairingDiscoveryTest`（23 条） | 全绿 |
| 手机端**真 HTTP 集成**（进程内 ServerSocket 起服务，走真 socket 校字段与映射） | `PairingIntegrationTest`（17 条，ephemeral 端口，无 skip 路径） | 全绿 |
| 门禁把上面几条钉成「真在跑」 | `prove_android_build.mjs` AB-09、AB-10（含负向对照） | 10/0 |

JVM 单测合计 66 用例 0 失败；内核回归 `moon test ./cmd/desktop_turn` 33/33、`moon test runtime` 54/54；
视觉 token 门禁 5/0 且行内字面字号基线未涨（新增文字一律走 class + token）。

## 浏览器控制台（/m）也走设备身份

- 闸从「只收口令」改成两栏：6 位配对码（主路）＋ 访问口令（只在一台设备都没登记时有效）。
- 浏览器用 WebCrypto 生成 ed25519；**只有公钥**经 `/v1/pair/redeem`（`machine_kind: mobile`）登记，
  私钥以不可导出的 `CryptoKey` 存在 IndexedDB，脚本读不到明文。
- 每个回合按 `device_keys.signingPayload` 的字节口径签名（`id\nts\nnonce\n` + body），
  带 `x-bitbot-device/timestamp/nonce/signature` 四个头；登记表非空后浏览器口令不再被接受。
- 换登记时带 `omit_turn_token: true`：回执里不出现共享 bearer，网页里不落令牌。
- 设备被吊销/换表后，浏览器第一次发送收 401 `unknown_device` → 页面清掉本地 device id 并重新要求配对。
- 桌面「移动端远程控制」弹窗里多一行「浏览器远程页」：地址同源于 `pairing.state().console_url`
  （有固定公网入口给公网，否则给本机局域网地址），一键复制；有公网入口时状态行改说「公网可用」，
  不再让用户以为必须同 Wi-Fi。
- 门禁：`prove_mobile_console`（M13/M14/M15 静态线）＋ `prove_mobile_console_pairing`（真起服务，P1–P7：
  登记、只存公钥、签名回合被接受、口令被拒、篡改拒、nonce 重放拒、配对码一次性）。

## 残留（诚实）

- 手机端扫描与换令牌只到 JVM 进程内真 HTTP 集成，**没有真机 Wi-Fi 验证**（本机无 KVM，
  起不了 emulator）；`ConnectivityManager` 取本机 IPv4 的代码路径未在真机跑过。
- 多网卡 / 多 Desktop 的局域网里，手机可能列出同名或别人的机器 —— v1 只按 `name` 展示，
  没有指纹确认这一步。
- 桌面端口默认 18765 可改，手机侧要手动同步一次端口（v1 未做端口广播）。
- 公网 / 跨网段机器仍配不上（没有内网穿透产品路径），此时 discover 也扫不到。
- 未做二维码方案。**卡点不在桌面侧，在手机侧**：`hosts/android/.../build.gradle.kts`
  现在没有任何摄像头 / 扫码依赖（CameraX、ML Kit 都没有），`AndroidManifest.xml`
  也只有 LAUNCHER 一个 intent-filter —— 系统相机扫出来的 URL 手机 App 接不住，
  所以桌面就算画出一张 QR 也只是张装饰图（造一个消费不掉的入口，比不做更糟）。
  落地需要三件事一起：桌面 QR 编码器（vendored，别把 64 位令牌放进去）、
  Android 扫码或 deep-link、真机验收。做完 v1 的 6 位短码仍保留作为无摄像头兜底。
  桌面侧现在给的是独立弹窗 + 状态点 + 「复制配对链接」（G-67 MC-01..11），
  链接点开是只读说明页（G-68 PP-01..10），仍然不是扫码。
- 「在手机上继续指挥当前工作区」已经接了第一半（见下节），剩下的是审批交互与产物卡片。

## 手机接回桌面同一条对话（P0，已落地）

- 只读面（都要求设备签名，`requireDeviceRead`）：`GET /v1/workspace` 给 Bot/群/任务清单，
  `GET /v1/session?id=` 给最近 200 条，`GET /v1/room?id=` 给群转录与成员。
  没有新造协议 —— 这三条接口在手机孤岛之前就在服务端里，客户端一直没接。
- 手机顶栏多「会话」：底部抽屉列桌面上的对话（名称 / 最近一句 / 条数 · 时间），
  选中后顶栏副标题变成会话名，正文拉桌面历史，输入框的每一句带上 `session_id`。
- `/v1/turn` 收到 `session_id` 且这一轮成功时，服务端把 `{role:"user"}` 与助手文本
  **append 进 `data/desktop/sessions.json` 的同一条会话**，再广播 `sessions` 让桌面侧栏当场刷新。
  只在 id 已存在时写；ad-hoc 的 `remote-web-*` 不会凭空长出一条桌面会话。
- 手机本地那条新对话与桌面会话分开存（`bitbot_remote_desk_thread` / `bitbot_remote_thread`），
  「清屏」只清手机这一屏；`backToLocal()` 回手机自己的新对话。
- 群组：手机会话抽屉里每个群标「群组 · 可直接说」，点开就能接着说（见下节）。
- 门禁：`prove_mobile_console` 20 项（M16 钉住 `signedFetch`、`/v1/workspace`、
  `/v1/session?id=`、`session_id` 取值、会话按钮与列表容器；M21 钉住群发言）；
  `prove_mobile_console_pairing` 13 项（P8 签名读工作区、P9 读会话、P10 手机回合写进同一条会话、
  P11 ad-hoc 不造会话）。
- 真机公网验过一遍：`https://bitbot.ai-bot.cc/m` 配对 → 抽屉 38 行 → 打开 `Bit Bot · DM`
  读到 12 条 → 发一句 → 桌面 `sessions.json` 该会话 12 → 14，最后两条正是用户原话与回复。

## 待批准：手机不再对着转圈猜（P0 第二半）

- 手机回合的信任是 `limited`：出网、改文件、执行命令会挂进桌面的审批队列，那一轮就停在那儿。
  以前 `/m` 只有一张沉默的输入框，用户不知道在等谁。
- 现在输入框上方有一条窄条「N 条操作在等批准 · 看」；点开抽屉顶部就是「等你批准」，
  每条给出**人话的类别**（联网请求 / 改文件 / 执行命令 / 设备操作）＋ 命令前 240 字，
  两个按钮：`批准这一次`（`allow_once`）与 `拒绝`（`deny`）。超过 3 条只展开前 3 条，其余计数。
- 数据来源就是已有的 `GET /v1/approvals` 与 `POST /v1/approvals/<id>/decide`，都走设备签名；
  配对成功、每次发完回合、打开抽屉、每 20 秒（页面可见时）各刷一次。
- 门禁：`prove_mobile_console` M17（页面有窄条/抽屉区/两个动作）；`prove_mobile_console_pairing`
  P12（签名读清单，`count=1`、kind/command 对得上）、P13（`allow_once` 后队列清零）。

## 一段回复只有一份渲染（P1 第一步）

- 新增 `hosts/shared/message_view.js`：把「一段模型输出 → DOM」收成唯一实现。
  手机页由 `mobile_console.js` 在客户端脚本之前内联同一份文件；
  桌面侧下一次动渲染时再切过来（`renderMarkdownBody` 现在仍是 marked + DOMPurify，
  不动它，避免一次翻掉已经验收过的桌面排版）。
- 安全口径比「marked + sanitizer」更窄：全程 `createElement` / `createTextNode`，
  **不拼 HTML 字符串**，所以模型输出里的 `<script>`、`<img onerror>` 永远只是文本；
  链接只认 `http(s)`（`javascript:`、`data:`、相对路径退化成文字），外链带
  `rel="noopener noreferrer"`；图片语法不生成 `<img>`（否则渲染进程会去拉远端），
  留成「说明：地址」。
- 顺手补上手机原先没有的：四级到六级标题、嵌套列表（子列表挂在父 `<li>` 里）、
  无序/有序混排各起列表、代码块语言标记、可点外链。
- 门禁 `prove_message_view`（15 项，Node 里用最小 DOM 假件跑，不需要浏览器）：
  HTML 只成文本、不出现 innerHTML/eval、标题档位、代码块原样、表格、嵌套列表、
  列表类型切换、引用/分隔线、粗体/行内代码、https 链接属性、非 http 链接退化、
  图片降级、未闭合代码块收尾、手机页确实内联同一份。
  `prove_mobile_console` M8/M9 改成断言「不再自带解析、先内联共享渲染器」。
- 已经挂进 `scripts/gate.js`（连同 `prove_device_keys`、`prove_cn_device_roster`），
  以后这三道也能被 `node scripts/gate.js <name>` 点名跑。

## 手机上看得见成稿（P1 第二步）

- 桌面 Bot/群交出来的产物在 `data/artifacts/<room>/<artifact_id>.json`，里面有 `title`、
  `type`、`versions[].text`。手机此前只能看对话文字，Bot 说「已写到 …md」等于死句。
- 新增两条只读路（设备签名，`requireDeviceRead`）：
  `GET /v1/artifacts` 给最近 40 份（标题/类型/字数/时间/群名），
  `GET /v1/artifact?id=` 给正文（上限 12 万字符，超出标注已截断）。
- 安全口径：**不接受路径**。列表给的是数据面里的 `artifact_id`
  （`^[A-Za-z0-9._-]{1,160}$`），详情只按 id 在索引里找；
  `../secrets` 这类直接 400 `bad_artifact_id`，找不到 404。手机读不到 `data/artifacts` 之外。
- 展示口径：产物 JSON 顶上的 `--- artifact: report … ---` 是给机器的头，返回前剥掉（原文不动）；
  列表标题按首行压成 48 字（有些产物把整段任务原话当标题），同一群里重名只留一条并标「还有 N 份」。
- 页面：抽屉顶部「最近产物」，点开整屏一张卡（正文自己滚，不跟输入框抢位置），
  正文用同一份 `message_view` 渲染。
- 门禁：`prove_mobile_console` M20（列表/详情/查看器都在），
  `prove_mobile_console_pairing` P14（签名读清单）、P15（按 id 读正文；坏 id 400、不存在 404）。

## 手机在群里接着说（P2 可达性第一步）

- 以前 `/m` 打开群只给一句「这里先只看转录，要发言去桌面」——那等于把第二个工作面
  又收回一个只读窗口。现在抽屉里每个群标「群组 · 可直接说」，点开就是同一个群。
- 服务端这条路**本来就存在**：`POST /v1/room/send`（设备签名）校验群 id 后调
  `surface.orchestrateRoom({room, task, message_id})`，回 `202 {accepted:true}`。
  手机没有另写一套编排，只是把输入框接到这条路上。
- 口径：202 只说明「团队已接下」，页面照实说「已交给这个群，团队在跑，可能要一两分钟」，
  然后每 4 秒回读 `GET /v1/room?id=`，有新行才追加（跳过自己的 user 行，等到第一条回话就停）。
  换群 / 回本地 / 切会话时 `roomPollToken` 变化，旧轮询自己退出，不会把 A 群的回话贴到 B 群。
- 群转录不在手机落盘（`saveThread` 在群模式下直接返回）：镜像只读，避免与桌面漂移。
- 拒绝口径原样用服务端的：群不存在 404 `room_not_found`、没正文 400 `text_required`、
  没签名 401；手机把 `error_description`/`next_step` 摆出来，并给「重试」。
- 门禁：`prove_mobile_console` M21（客户端确实走 `/v1/room/send`、有 `pollRoom`、
  不再有「只看转录」）；`prove_mobile_console_pairing` P16（签名 202 + `orchestrateRoom`
  收到的 room/task/message_id 与手机发的一致）、P16b（404 / 400 / 401 三条拒绝口径）。
- 真机只验到「打开群 + 输入解禁 + 顶栏与占位符是群名」；没在真机上真的触发一次群编排
  （会起一轮多 bot 团队、花预算），这一步留给用户自己按。

## 手机上看得见、也刹得住正在跑的团队（P2 可达性第二步）

- 服务端早就有一整套指挥面：`GET /v1/tasks`（与桌面同一份 `task_view.aggregate`）
  和 `POST /v1/tasks/<task_sig>/{steer,replan,cancel,swap}`（调桌面同一个
  `surface.{steer,replan,cancel,reassign}RoomTask`）。手机一条都没接 ——
  团队跑飞了只能在桌面上停，这是第二工作面最贵的一个缺口。
- 手机抽屉新增「正在跑的团队」：最多 3 条，按「可刹停 → 等你拍板 → 其它」排；
  每条给标题、群名、阶段（在跑 / 等你拍板 / 已回话 / 已收口…，认不出来就原样显示）、
  `已回 N/M`。阶段优先看 `bucket`，`state` 兜底，不编词。
- 两个动作：
  - **刹停**：两段式（先变「确认停」，4 秒内再点才真停），走
    `POST /v1/tasks/<sig>/cancel`（`task_sig` 里带 `|`，路径段一律
    `encodeURIComponent`，契约在 `hosts/shared/task_view.js`，不另抄正则）。
  - **插话**：点「插话」收起抽屉，输入框变「插话到「<任务>」…」，下一句走
    `/v1/tasks/<sig>/steer`；按服务端回的 `current_turn_sees` 如实说
    「这一轮就看得见」还是「下一棒才看得见」。
- 顺手修掉一个真 bug：抽屉以前只有 `.sheet-body` 自己滚，产物/待批准/任务
  三段被 `max-height` 裁在卡片外（任务段根本滚不到）。改成整张卡滚，
  标题与底部条 sticky；`.sheet-body` 不再自己滚。
- 门禁：`prove_mobile_console` M23（客户端确实接 `/v1/tasks`、cancel、steer、
  两段式按钮、`taskSec`/`taskList`）；`prove_mobile_console_pairing` P17（签名读清单、
  `can.cancel`/`can.steer`）、P18（刹停 + 插话，参数按桌面函数形状原样转交）、
  P18b（缺 `room_id` 400 / 没签名 401）。21/21 与 22/22。
- 真机公网验过：`/m` 打开抽屉 → 「正在跑的团队」列出 3 条真实任务
  （公众号内容工厂 · 等你拍板）+「还有 81 条」。**没有**在真机上真的点刹停/插话
  （会停掉真实批次 / 插进真实一轮），留给用户自己按。

### 原生 App 与网页端同一套口径（2026-12-05 补）

- 网页 `/m` 能指挥团队之后，原生 App 落在服务端后面：Android 与 iOS 的
  `TaskCommandClient` 都不读 `member_refs`（换人时只能说 id，说不出是谁）、
  错误码表里没有 `ambiguous_bot`（服务端在「这个名字对上不止一个人」时回它，
  App 只会显示一句「失败」）。
- 已补齐：两端都读 `member_refs`（`[{id,name}]`）、都登记 `ambiguous_bot` → 409；
  Android 悬浮菜单补「指挥任务」一行（底部「指挥」页之外，从菜单一步进指挥台）。
- 门禁：`prove_mobile_task_client` 101/0 并进 `gate.js` 与 CI。
  **诚实边界**：这道门是纯源码断言，机器上没有 Kotlin/Swift 工具链 ⇒
  不证明能编译、也不证明真机上点得通。
