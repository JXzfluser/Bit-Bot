# ADR 0017 — 自托管空间：账号、多端与数据归属

- 状态：**Proposed → Amended by ADR 0018**（2026-12-20：D4「GitHub 不做对话内容同步」被 [ADR 0018](0018-github-data-plane-cloudflare-control-plane.md) 取代；D1/D2/D5 仍有效，D3 单写者改为 Git 文件级单写者）
- 日期：2026-12-20
- 关联：ADR 0014（跨端定调：一个客户端核心，内核自持 loop，云只转发）、ADR 0008（远端回合鉴权与沙箱）、`docs/runtime-server-deploy.md`、`deploy/README.md`、`docs/design/account-and-multidevice-plan.md`（落地方案与分期）、`docs/design/p1-task-axis-and-mobile-command.md`（"不做 Hosted Server"口径）
- 修订对象：ADR 0014 第 38/58/67/90 行中「不引入 SaaS 账号体系（账号 = 设备密钥对）」与「不做 Hosted Server」两句，**限定范围**放宽；其余决策不变
- 实现（规划中）：`hosts/shared/runtime_space.js`（新增）、`hosts/shared/runtime_devices.js`（扩字段）、`hosts/shared/runtime_server.js`（挂载点）、`hosts/web/`（登录/加入）、`hosts/desktop/`（连接空间）

## 背景

用户自有一台阿里云服务器与域名，希望把 BitBot 从"单机桌面应用"做成真正可多端使用的产品，并提出三个具体问题：

1. 账号体系怎么做；
2. 多端怎么真正做起来；
3. 对话内容是否放进 GitHub 私有仓库以保证多端共享，配置留在部署环境。

仓库里已有的底子（不重造）：

| 能力 | 现状 | 证据 |
|---|---|---|
| 服务端单写者 | HTTP + SSE（`/rpc`、`/events`、`/healthz`、`/methods`），业务/数据层/内核/审批/事件都在 `data/` 一侧 | `hosts/shared/runtime_server.js:3880`（`authOf`）起；`docs/runtime-server-deploy.md` |
| 两种角色 | `admin`（env `BITBOT_RUNTIME_TOKEN`，常量时间比较）与 `device`（`bbd_` 令牌）；`device` 写方法看 `write` 标志、`adminOnly` 方法 403 | `runtime_server.js:3880-3890`、`4380-4405` |
| 设备令牌 | `bbd_` + 24 字节随机；磁盘只存 sha256；scope `read`/`write`；一设备一令牌、可单吊销 | `hosts/shared/runtime_devices.js:14-15, 65-81`；方法 `runtime.devices.issue/list/revoke`（`runtime_server.js:2878/2892/2904`），落盘 `data/runtime/devices.json`（`runtime_server.js:3878`） |
| SSE 一次性票据 | `events.ticket` 签发 `bbt_` 票据（默认 60s、用一次作废）；`/events` 默认不再接受 `?token=` | `runtime_server.js:664, 3895-3930, 4322-4335` |
| 爆破防护 | 同来源 60s 错 20 次锁 60s 回 429；带对令牌的请求不受影响 | `runtime_server.js:3937-3960` |
| 事件日志 | `node:sqlite`，`seq AUTOINCREMENT` 由库分配，`idem_key` 唯一索引即去重 | `hosts/shared/event_log.js:12-14, 54, 64` |
| 桌面壳连远端 | `BITBOT_RUNTIME_URL` + `BITBOT_RUNTIME_TOKEN` 同时存在时，preload 的 `CHANNEL_TO_METHOD` 走 HTTP，否则原样 IPC | `hosts/desktop/preload.js:4, 22-23, 137` |
| Web/PWA 薄壳 | `hosts/web/{index,mobile,issue}.html` + `manifest.webmanifest` + `sw.js`；令牌存 `localStorage["bitbot.mobile.token"]` | `hosts/web/mobile.html:777, 788, 2397-2405` |
| 部署模板 | 阿里云 Ubuntu 7 步：Node22/MoonBit、用户 `bitbot`、`/etc/bitbot/runtime.env`、systemd、Caddy（`flush_interval -1`、访问日志 discard、只连 `127.0.0.1:18768`）、`runtime_doctor.js` + `deploy_check.js`、`deploy_remote.sh`、`tar data/` 备份 | `deploy/README.md` §1–§7、`deploy/Caddyfile.example` |
| 本机"账号" | `account.*` 是本地 profile（label + email，`scope: "local-profile"`，`remote_verified: false`），**不是鉴权** | `hosts/desktop/product_surface.js:6773-6800, 6855-6880`；`runtime_server.js:1839-1863` |
| 配对/签名/中转 | ed25519 设备密钥对（`device_keys.js`）、局域网 6 位短码配对（`desktop_pairing.js`）、盲转发 relay（`hosts/shared/relay/relay_server.js`） | ADR 0008、`docs/design/desktop-target/pairing-v1.md` |

既有定调与本诉求的张力（必须显式回答，不能装作没看见）：

- `docs/design/one-person-company.md:67`：不做 SaaS / 多租户 / 账号体系；
- `docs/product/product-replan-2026-12.md:36`：云同步账号体系列为 S3 暂缓；
- `docs/design/p1-task-axis-and-mobile-command.md`：产品的形态是"用户自己机器上的可指挥团队"，不是 SaaS、不是托管平台；
- 但同一份 `p1` 文档（第 317/436/437 行）与 ADR 0014 第 90 行也写明"只出自托管镜像，企业/用户自建"——**自建服务器并不与"不做 SaaS"冲突，冲突的只是"托管平台"**。本 ADR 把这条线划清。

## 决策

### D1 · 自托管空间（Space）= 一次部署 = 一个空间

一个空间 = 一台用户自己的服务器（阿里云）+ 一个数据根（`data/`）+ 一个域名（建议子域 `bot.<你的域名>`，不要把 apex 指到 runtime）。空间内只有这一份真相源，**单写者**不变量（ADR 0014 的 I2）不变。空间可以由一个人用（单人 + 多端），也可以有多个成员（家人 / 小团队），但**不做对外多租户、不做计费、不做第三方登录**——"不做 SaaS"仍然成立。

### D2 · 账号 = 空间成员 + 设备令牌；登录 = 用口令换一枚 `bbd_` 设备令牌

- 实体只有三个：**空间**（`data/runtime/space.json`）、**成员**（`members.json`：显示名、可选邮箱、role `owner|member`、scrypt 口令哈希）、**设备**（既有 `devices.json`，每条加 `member_id` / `kind` / `last_seen_at`）。
- **不引入 cookie 会话，不新增鉴权通道**：Web / PWA / 桌面登录成功后，服务端为"这次登录的那台设备"签发一枚普通 `bbd_` 令牌（与今天"设备里签发令牌"完全同构），客户端照旧用 `Authorization: Bearer` + `events.ticket`。吊销设备 = 该端立刻失效，逻辑零新增。
- 首次初始化走**主人绑定码**：`data/` 里还没有 owner 时，服务端生成一次性绑定码写到 `data/runtime/bootstrap.txt`（0600）并打印到日志；浏览器打开 `https://域名` 输入绑定码 → 设置 owner 名 + 口令 → 服务端建 owner 成员与该设备令牌 → 删除 `bootstrap.txt`。绑定码用后即焚，之后只能由已登录 owner 生成邀请码。
- 新设备加入：已登录的任一端生成**加入码**（短时、一次性、可带 role）或二维码（`空间 URL + code`），新设备兑换后拿到自己的设备令牌。
- 新增 RPC 命名空间 **`space.*`**（避免与本地 profile 的 `account.*` 撞名）：`space.publicInfo`（登录页用，返回空间名与是否已初始化，不需鉴权）、`space.bootstrap`、`space.login`、`space.whoami`、`space.invite.create`、`space.invite.redeem`、`space.devices.list`、`space.devices.revoke`、`space.members.list`、`space.members.remove`。其中 `space.devices.revoke` 不重复造：直接沿用/包装既有 `runtime.devices.*`，只多一个"member 只能吊销自己的设备，owner 可吊销全部"的约束。
- 口令用 `node:crypto` 的 `scrypt`（无新原生依赖）；所有凭据落盘只存哈希（与 `runtime_devices.js:32` 同一约定）；成员名/口令登录走既有爆破限速（`runtime_server.js:3937`）。
- 角色边界：**凭据（LLM key、公众号密钥、各连接器 token）只在服务端**，永不下发；客户端只持有 `空间 URL + 自己的设备令牌`；对客户端只暴露"已配置/未配置"布尔（`product_surface.js:6755-6779` 的 `credentialSourceTruth` 已有）。

### D3 · 多端 = 一个数据根 + 多个薄壳；同步靠"单写者 + 事件流",不靠合并

- 服务端是唯一写者。所有端（桌面 Electron、Web/PWA、未来原生壳）只做两件事：`POST /rpc` 发命令、`GET /events?ticket=bbt_…` 从 cursor 订阅事件（断线带 `Last-Event-ID` 补发）。客户端 fold 成 UI 状态——这是 `hosts/shared/client_core/` 与 `docs/next-target-requirements.md` T1/T3 的原计划，本 ADR 把它从"原路线"提到"空间账号落地后的下一步必做"。
- **禁止两处同时写同一个空间**：桌面端一旦"连接到空间"，本地 `data/` 不再是这个空间的一份副本，只是一个独立的本地空间（或纯缓存）。双写会复现 `deploy/README.md` 排错表里的"同一份数据被两头改"。
- 拓扑 B（本机为主 + 手机经 LAN 配对或 relay 隧道接入）**保留、共存**：给"不想把数据放云上"的场景；relay（`hosts/shared/relay/relay_server.js`，盲转发、默认反向模式）是它的通道，不是本 ADR 的前置。

### D4 · GitHub 私有仓库不做对话内容的多端同步；只允许"加密冷备"

- 多端"共享"的唯一机制是"大家连的是同一个空间"（D1/D3）。GitHub 仓库里继续放：代码、部署模板（`deploy/`）、脱敏样例（`*.example`）。
- 不放：`data/` 任何文件（含 `data/runtime/devices.json`、`data/connectors/*`、事件日志、会话、产物）。备份首选阿里云 OSS（同 region、内网）；GitHub 私有仓库只能作为**可选的异地冷备**，且上传的必须是 `age`/gpg **公钥加密后的归档**（私钥在密码管理器里、不在服务器上），永远不传明文、不做实时推送。
- 拒绝理由（按"会真的坏"排序）：
  1. **语义不匹配**：真相源是每会话追加日志 + 库分配的单调 `seq` + `idem_key` 幂等（`event_log.js:12-14`）。Git 是快照 + 三方合并；两台设备各说一句话 → push 冲突 → 要么丢一轮对话，要么人工合 JSON。这不是"偶尔冲突"，是每次并发必冲突。
  2. **没有单写者原语**：GitHub 的 `force push`/分支保护管不住客户端直写；靠纪律必然坏。
  3. **延迟/可用性**：一轮对话 1 次 commit+push+pull（秒级且会失败），国内访问 github.com 不稳定，GitHub API 限速 5000 次/小时，扛不住轮询。
  4. **权限粒度不够**：仓库权限是"人 × 仓库"，做不到"这台手机只读"/"吊销这 1 台设备"；PAT 落手机/桌面明文文件，泄露面比 `bbd_` 令牌大。
  5. **秘密删不干净**：`data/` 里混着模型密钥、公众号密钥、设备令牌哈希；明文进过 git 历史就一直留在那儿，私有仓库也不例外。
  6. **服务条款与用途**：GitHub 不是应用后端存储，滥用有被限流/封禁风险。
- 如果只是想要"跨设备看到我的对话"，D1 的空间服务器已经给了；如果只是想要"电脑坏了数据还在"，OSS + 加密冷备已经给了。GitHub 没有必须由它来满足的需求。

### D5 · 架构红线如何不破

- `runtime_server.js` 受 AH-05 行数棘轮约束（只降不升）。`space.*` 的实现放在新模块 `hosts/shared/runtime_space.js`（纯逻辑 + 落盘，可单测），`runtime_server.js` 只加一个挂载点；为了不涨行，顺手把 `account.*`/`runtime.devices.*` 这组内聚方法块拆进模块，做到净增 ≤ 0。
- 桌面端接入空间：由主进程在 `createWindow()` 之前把空间 URL 与令牌放进 preload 可见的配置（例如 `process.env` 赋值或 `webPreferences.additionalArguments`），**不新增 `ipcRenderer.sendSync`**（ADR 0016 红线，`preload.js` ≤ 1 保持）。
- 令牌本地存放：桌面端用 Electron `safeStorage`（OS keychain），Web/PWA 沿用 `localStorage`（单用户自托管、无第三方脚本；可随时在「设备」里吊销）。

## 拒绝的替代

| 替代方案 | 为何拒绝 |
|---|---|
| GitHub 私有仓库做实时同步（git-sync 守护进程 / 定时 pull） | D4 六条 |
| 引入现成 SaaS 账号 / Auth0 / Supabase 等外部 IdP | 与"不做 SaaS 账号体系"及"数据只在自己的机器上"冲突；多一个会挂的依赖 |
| 在服务端做 cookie 会话层 | 没必要：`bbd_` 每设备令牌已覆盖鉴权/吊销/作用域/限速；少一条并行鉴权通道就少一类洞 |
| 客户端直连数据库 / 开公网 Postgres | 单写者与最小暴露面都被破坏；Caddy 只反代 127.0.0.1:18768 |
| 用 CRDT 做多端合并 | 我们只有一个写者，不需要合并；引入 CRDT 等于同时引入两套真相源 |
| 把凭据（LLM key、公众号密钥）下发到各端 | 泄露面从 1 台服务器变成 N 台设备；配置本来就该留在部署环境 |

## 后果

- 正面：多端第一次有了统一语义（连同一个空间 = 同一份数据）；账号模型只有三张表、一条鉴权通道；阿里云 7 步部署今天就能跑（Phase 0 零代码）。
- 代价：空间里的数据在云上（属主自己的云），隐私边界从"本机"变成"本机 + 自己的服务器"，需强口令 + HTTPS + 尽快备份（OSS）；服务器挂了所有端都停（可接受，单人产品）。
- 与 ADR 0014 的关系：0014 的"设备密钥对 = 身份"在传输层继续成立；本 ADR 只是在它之上加"成员"这一层人类可读的身份，并把"自建服务器空间"从"不做"改为"支持、但只支持自建"（与 0014 第 90 行"只出自托管镜像"一致）。

## 验收（规划中的门禁）

- `scripts/prove_runtime_space.js`：口令慢哈希 + 常量时间比较；绑定码只能用一次；邀请码一次性 + TTL；吊销设备后该令牌 401；member 不能吊销他人设备、不能调 `adminOnly` 方法；凭据类方法返回值不含明文。
- `scripts/prove_architecture_health.js`：`runtime_server.js` 行数不高于本 ADR 落地前基线；`preload.js` `sendSync` 仍 ≤ 1。
- `deploy_check.js --target https://<域名> --token <admin>` 0 阻塞；`runtime_doctor.js` 0 阻塞。

## 开放问题（待用户拍板后把状态改为 Accepted）

| # | 问题 | 建议 |
|---|---|---|
| Q1 | 域名用哪个子域？服务器在国内需 ICP 备案，未备案则 443 不可用 | 用 `bot.<你的域名>`；确认域名已备案 |
| Q2 | 数据放云端还是本机为主 | 单人内容工作流建议全部上云（空间模式）；敏感场景保留本机 + relay |
| Q3 | 第一版要不要多成员 | 先只要 owner 一个成员 + 多设备；`members` 表按 D2 建好但邀请入口 Phase 2 再开 |
| Q4 | 备份目的地 | 阿里云 OSS 为主；GitHub 私有仓加密冷备可选（默认不开） |