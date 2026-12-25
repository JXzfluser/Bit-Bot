# 账号体系与多端方案（自托管空间） v1

> 状态：**方案稿**（2026-12-20，本轮只出方案，未改产品代码）
> 关联：[ADR 0017](../adr/0017-self-hosted-space-and-account.md)（决策）、[ADR 0014](../adr/0014-cross-end-direction.md)、[ADR 0008](../adr/0008-remote-turn-auth-and-sandbox.md)、[`runtime-server-deploy.md`](../runtime-server-deploy.md)、[`deploy/README.md`](../../deploy/README.md)、[`next-target-requirements.md`](../next-target-requirements.md)（T1/T3/T4a）
> 口径：每条"已有"都标证据（`文件:行号`）；仓库里查不到的写 **需要新增**。

---

## 0. 一页纸

| # | 结论 | 依据 |
|---|---|---|
| 1 | **账号体系**：不做中心化账号、不做 cookie 会话；做「自托管空间」= 一台服务器一个数据根 + 成员表 + 设备令牌。**登录 = 成员名/口令（或加入码）换一枚 `bbd_` 设备令牌**，鉴权/吊销/作用域/限速全部复用现有通道，零新增鉴权路径 | `runtime_server.js:3880-3890`（`authOf`）、`runtime_devices.js:65-81`（签发）、`runtime_server.js:2878/2892/2904`（`runtime.devices.*`） |
| 2 | **多端**：一个空间只有这一个 `data/`、一个写者；桌面 / Web / PWA / 未来原生壳都是薄壳：`POST /rpc` 发命令 + `GET /events?ticket=` 订阅事件。多端一致不是"同步"，是"连的是同一个空间" | `runtime_server.js:664`（`events.ticket`）、`event_log.js:12-14`（库分配 `seq`）、`preload.js:4,22-23,137`（桌面切 HTTP 已有） |
| 3 | **对话内容不放 GitHub 私有仓库做同步**；GitHub 私有仓库最多做 `age`/gpg **公钥加密**后的冷备（默认不开），备份主场是阿里云 OSS。配置/凭据永远只在部署环境（`/etc/bitbot/runtime.env`、`.env.local`、vault），不进任何仓库、不下发到端 | 见 §1 六条理由 |
| 4 | **今天就能跑通 Phase 0（0 代码）**：阿里云按 `deploy/README.md` 7 步起 runtime → 签 `bbd_` 令牌 → 手机开 `https://域名/m`、桌面设 `BITBOT_RUNTIME_URL/TOKEN` | `deploy/README.md` §1–§7 |
| 5 | **今天缺的是三件事**：① 登录页仍是"手贴 `bbd_` 令牌"；② 没有成员/邀请/绑定码；③ 桌面端接入空间只能靠环境变量、没有首启引导。按 §5 分期，Phase 1 最小可用 | `hosts/web/mobile.html:777,788`、`preload.js:22-23` |
| 6 | **硬约束**：`runtime_server.js` 受 AH-05 行数棘轮（只降不升），`space.*` 落新模块 `hosts/shared/runtime_space.js`，挂载点加入时把 `account.*`/`runtime.devices.*` 块拆出做到净增 ≤ 0；桌面不新增 `sendSync` | `prove_architecture_health.js:212-229`、ADR 0016 |

---

## 1. 三个问题直答

### 1.1 账号体系怎么做？

**空间（Space）+ 成员（Member）+ 设备（Device）** 三张表，全部落 `data/runtime/`：

| 表 | 文件 | 字段 | 说明 |
|---|---|---|---|
| 空间 | `data/runtime/space.json`（新） | `id`, `name`, `created_at`, `schema` | 一次部署 = 一个空间 |
| 成员 | `data/runtime/members.json`（新） | `id`, `name`（空间内唯一）, `email?`, `role: owner\|member`, `pw_salt`, `pw_hash`（scrypt）, `created_at` | 人 |
| 设备 | `data/runtime/devices.json`（已有，扩字段） | 现有 `id,name,scopes,token_sha256,created_at,revoked_at,note` + 新增 `member_id`, `kind: desktop\|web\|pwa\|cli`, `last_seen_at` | 端；一个成员多台设备，各自可吊销 |

- 与 `account.*` 的关系：`account.*` 是本地 profile（`product_surface.js:6773-6800`，`scope:"local-profile"`），**保持不动**、也不做鉴权。新 RPC 命名空间用 **`space.*`**，互不撞名。
- **不引入 cookie 会话**：Web/PWA/桌面登录成功后，服务端给"这次登录的那台设备"签发一枚常规 `bbd_` 令牌，客户端照旧 `Authorization: Bearer` + `events.ticket`（`bbt_`，默认 60s、一次性，`runtime_server.js:3895-3930`）。这样 `authOf` 的 `admin`/`device` 两角色、`write` 标志、`adminOnly` 403、爆破限速（`runtime_server.js:3937`）、按设备吊销**一行都不用改**。
- 口令：`node:crypto` 的 `scrypt`（不引原生依赖）+ 每成员随机 salt；比较用 `timingSafeEqual`；落盘只存哈希（与 `runtime_devices.js:32` 同约定）。
- 凭据边界：LLM key、公众号密钥、连接器 token **只在服务器**；客户端只拿 `空间 URL + 自己的设备令牌`；对端只回"已配置/未配置"布尔（`product_surface.js:6755-6779` 已有 `credentialSourceTruth`）。

### 1.2 多端怎么真正做起来？

一个数据根 + 多个薄壳，分两件事：

**A. 通道（今天已有）**
- 服务端：`runtime_server` 已提供 `/rpc`、`/events`（SSE，带 `Last-Event-ID` 断线补偿，`runtime_server.js:4340-4350`）、`/healthz`、`/methods`（仅 admin）。
- 桌面：`BITBOT_RUNTIME_URL` + `BITBOT_RUNTIME_TOKEN` 同存时 `CHANNEL_TO_METHOD`（`preload.js:137`）走 HTTP，否则原样 IPC。
- 手机/浏览器：`hosts/web/mobile.html` 已能贴令牌、发消息、看产物（`TOKEN_KEY="bitbot.mobile.token"`，`mobile.html:788`）。
- 对外：Caddy 模板已处理 SSE 不缓冲、访问日志丢弃（`?token=` 不进日志）、只反代 `127.0.0.1:18768`。

**B. 一致性与体验（缺的）**
1. **登录/加入**（Phase 1）：Web 登录页从"贴令牌"升级为"成员 + 口令"或"加入码 / 扫码"；桌面首启"连接到我的空间"。
2. **单写者硬保证**（Phase 3，对应 `docs/next-target-requirements.md` T1/T3）：目前桌面在本机模式下有 14 处直写 `data/`；切到空间模式后，桌面渲染层必须走 `client_core` 的 命令→事件流，否则就等于"一台电脑在本地写、一台手机在远端写"——`deploy/README.md` 排错表里"同一份数据被两头改"就是这种事故。
3. **功能对齐**：Web 壳先覆盖「对话/群聊/产物/审批」，内容工作台等重界面后迁（依赖 `client_core/reducer.js` 骨架成熟）。

### 1.3 对话内容放 GitHub 私有仓库吗？

**不放来做同步。** 多端"共享"由"大家连同一个空间"给出，不由 git 给出。GitHub 私有仓库的角色降级为"可选、加密、离线冷备"，且默认关闭。六条理由见 ADR 0017 D4，按"会真的坏"排序：

| # | 理由 | 落地到本项目 |
|---|---|---|
| 1 | 语义不匹配 | 真相源是每会话追加日志 + 库分配 `seq` + `idem_key` 幂等（`event_log.js:12-14,54,64`）；Git 是快照 + 三方合并。两端各说一句 → push 冲突 → 丢对话或手合 JSON |
| 2 | 无单写者原语 | 分支保护管不住客户端直写；靠纪律必坏 |
| 3 | 延迟/可达性 | 每轮一次 commit/push/pull；国内访问 github.com 不稳定；API 限速 5000/h |
| 4 | 权限粒度 | 仓库权限是"人 × 仓库"，做不到"这台手机只读/吊销 1 台设备"；PAT 落端上泄露面 > `bbd_` |
| 5 | 秘密删不干净 | `data/` 混着模型密钥、公众号密钥、设备令牌哈希；进过 git 历史就一直在 |
| 6 | 服务条款 | GitHub 不是应用后端存储 |

**正确分工**：

| 东西 | 放哪 | 进 git？ |
|---|---|---|
| 代码、部署模板、样例配置 | 本仓库（及可选 GitHub 私有仓/公开仓） | 进 |
| `data/`（会话、群、产物、事件日志、设备表、凭据库） | 服务器 `/opt/bitbot/data/`；备份 → 阿里云 OSS（同 region） | **不进** |
| 服务器配置/密钥（`BITBOT_RUNTIME_TOKEN`、`BITBOT_LLM_API_KEY`、公众号密钥…） | `/etc/bitbot/runtime.env`（0600，systemd `EnvironmentFile`）、`hosts/desktop/.env.local`、`data/credentials/vault.json` | **永不进** |
| 客户端本地配置 | 桌面：空间 URL + 设备令牌（`safeStorage`）；Web/PWA：`localStorage["bitbot.mobile.token"]` | 不进、且不含第三方密钥 |
| 冷备（可选） | `age` 公钥加密后的 `tar data/` → GitHub 私有仓库 Release 资产或 OSS | 只进密文 |

---

## 2. 账号体系设计（Phase 1 最小可用）

### 2.1 三条流

**流 A · 首次初始化（主人绑定码）**
1. 服务器首次启动，`data/runtime/space.json` 不存在 → 生成 8 位绑定码（大写字母+数字，避开 0/O/1/I），写 `data/runtime/bootstrap.txt`（0600）并打印到启动日志；`space.publicInfo` 返回 `{ bootstrapped:false }`。
2. 浏览器打开 `https://域名` → 薄壳登录页识别 `bootstrapped:false` → 显示"初始化空间"表单：绑定码 + 你的名字 + 口令。
3. `space.bootstrap({ code, name, password })`：校验绑定码（常量时间、失败限速）→ 建 owner 成员 → 建本设备（`kind:"web"`）→ 签发 `bbd_` 令牌 → 删除 `bootstrap.txt`。
4. 登录页存令牌（同今天 `mobile.html:2405` 的做法）→ 进入。

**流 B · 老成员在新设备登录**
- Web/PWA：登录页填「成员名 + 口令」→ `space.login({ name, password })` → 服务端建新设备记录（`kind` 由 `User-Agent` 粗分 `web|pwa`，可改名）→ 返回 `{ token, device_id, member }`。
- 桌面：首启/设置里「连接到我的空间」→ 填 `https://域名` → 选"用口令登录"或"用加入码"→ 拿令牌 → 主进程 `safeStorage` 存盘 → 在 `createWindow()` 前写入 preload 可读配置（`process.env.BITBOT_RUNTIME_URL/TOKEN` 或 `webPreferences.additionalArguments`，不新增 `sendSync`）→ reload 生效。

**流 C · 已登录设备邀请新设备（加入码/扫码）**
- 任一端「设备与成员」→「添加设备」→ `space.invite.create({ role })` → 得 8 位加入码（TTL 10 分钟、一次性）+ 二维码内容 `https://域名/join?code=XXXXXXXX`。
- 新端打开链接或填码 → `space.invite.redeem({ code, device_name })` → 建设备 + 签发 `bbd_` 令牌（若邀请码带 role）。码用后作废，失败走限速。

### 2.2 RPC 清单（新命名空间 `space.*`）

| 方法 | `write` | `adminOnly` | 未登录可调 | 作用 |
|---|---|---|---|---|
| `space.publicInfo` | false | false | ✅ | `{ name, bootstrapped, domain }`，登录页用，不泄露敏感信息 |
| `space.bootstrap` | true | false | ✅（仅未初始化时） | 绑主；之后调用永远 `already_bootstrapped` |
| `space.login` | true | false | ✅ | 成员名 + 口令 → 签设备令牌 |
| `space.whoami` | false | false | ❌ | 返回当前 `{ member, device, role }`（`device` 令牌也能问"我是谁"） |
| `space.invite.create` | true | false | ❌ | 已登录成员/owner 生成加入码 |
| `space.invite.redeem` | true | false | ✅（凭码） | 加入码 → 设备令牌 |
| `space.members.list` / `space.members.remove` | false / true | true | ❌ | owner 专属 |
| `space.devices.list` / `space.devices.revoke` | false / true | false（owner 可吊销全部；member 仅自己） | ❌ | 复用/包装既有 `runtime.devices.*`（`runtime_server.js:2878-2915`） |

落盘：`space.json` / `members.json` / `devices.json`（扩字段）/ `invites.json`（一次性码哈希 + 过期）。所有令牌与码**只存 sha256**。

### 2.3 安全清单（与既有门禁对齐）

- 绑定码/邀请码/口令失败都计入既有 `noteAuthFail` 限速（20 次/60s → 锁 60s，`runtime_server.js:3937-3960`）；带对令牌的请求不受影响。
- 口令 scrypt（`N=16384,r=8,p=1` 起步，参数写进记录以便升级）；比较一律 `timingSafeEqual`。
- 服务仍只 `127.0.0.1:18768`，公网只经 Caddy HTTPS（`deploy/Caddyfile.example`：SSE `flush_interval -1`、`log output discard`）。
- 新空间首次上线：强口令（≥10 位）、尽快完成 `deploy_check.js` 0 阻塞、每天 `tar data/` → OSS。
- 后续（Phase 4 可选项）：在 `bbd_` 之上叠 ed25519 设备签名（`device_keys.js` 已有、ADR 0008），让"令牌被截"也不等于"永久可写"。

### 2.4 实现边界（守住架构棘轮）

- 新增 `hosts/shared/runtime_space.js`：`createSpaceStore({ dir })`（读/写三张表、scrypt、发码/验码、签发/校验设备令牌的成员绑定）——纯 Node 模块、可单测。
- `hosts/shared/runtime_server.js`：只加 `wireSpace(ctx)` 一个挂载点；**同一次改动内**把 `account.*` 五个方法与 `runtime.devices.*` 三个方法迁到模块，使本文件行数不高于改动前（AH-05 基线只降不升，`prove_architecture_health.js:212-229`）。
- 门禁：新增 `scripts/prove_runtime_space.js`（绑定码一次性、邀请码 TTL/一次性、吊销即 401、member 越权 403、返回值无明文口令/令牌之外的内容）。

---

## 3. 多端架构

### 3.1 两个拓扑，共存不混用

| | 拓扑 A · 自托管空间（本 ADR 主角） | 拓扑 B · 本机为主 + 远程接入（ADR 0014 原路线，保留） |
|---|---|---|
| `data/` 在哪 | 阿里云服务器 | 你的电脑 |
| 谁写 | 服务器 runtime 进程（单写者） | 本机桌面进程（单写者） |
| 手机怎么连 | 直接 `https://域名` / PWA | LAN 6 位短码配对（`desktop_pairing.js`）或 relay 隧道（`hosts/shared/relay/relay_server.js`） |
| 7×24 定时任务/公众号 | ✅ 服务器常驻 | ❌ 电脑关机就停 |
| 隐私边界 | 自己的云 | 只有本机 |
| 现状 | **今天可用（贴令牌）**；Phase 1 起有登录 | 已有配对/隧道组件，未整合 |

**同一空间只选一种拓扑。** 桌面端切到空间模式后，本地 `data/` 成为另一个独立空间（不是缓存、不双向同步）。

### 3.2 同步模型（为什么不需要 git / CRDT）

```
端 A ──POST /rpc {method,args}──▶ runtime_server（唯一写者）──写──▶ data/（event_log: seq AUTOINCREMENT）
   ◀──GET /events?ticket=bbt_…（Last-Event-ID 续订）── 事件流（1,2,3,…）
端 B ──同一套 ──▶ 同一个 runtime_server
```

- `seq` 由库分配、调用方传不进来（`event_log.js:12`）；`idem_key` 唯一索引即去重（`event_log.js:14,64`）；客户端只存 cursor。
- 断线 = 带 `Last-Event-ID` 重连补发（`runtime_server.js:4340`）；离线期间只有"输入框里的草稿"是端本地的。
- 客户端状态 = `hosts/shared/client_core/{schema,reducer,transport,diff_apply}.js` 现有骨架 fold 事件流。

### 3.3 各端现状与缺口

| 端 | 现有 | 缺口（按 Phase） |
|---|---|---|
| Web/PWA（`hosts/web/`） | HTTP+SSE、发消息、产物、`sw.js`/`manifest`、`localStorage` 令牌 | P1：登录/初始化/加入页；P2：设备管理入口；P3：功能向桌面靠拢（先对话/群/产物/审批） |
| 桌面（Electron） | 远端模式经 `BITBOT_RUNTIME_URL/TOKEN` 走 HTTP（`preload.js:4,22-23`）；本机模式全功能 | P2：首启「连接到我的空间」（口令/加入码）→ `safeStorage` → 主进程注入配置；P3：渲染层切 `client_core` 才允许空间模式下写 |
| 阿里云服务器 | 7 步部署模板、体检脚本、升级脚本、备份 | P0：按文档跑一遍；P1：`space.*`；每日 `tar data/` → OSS 定时（systemd timer） |
| 原生 iOS/Android | 骨架 | P4 |

---

## 4. 阿里云 + 域名落地要点

1. 按 `deploy/README.md` §1–§7：Node 22 + MoonBit → `bitbot` 用户 + `/opt/bitbot` → `/etc/bitbot/runtime.env`（`BITBOT_RUNTIME_TOKEN` 至少 32 字节随机、`BITBOT_LLM_API_KEY` 等）→ systemd `bitbot-runtime.service` → Caddy（改域名、保留 SSE/日志/上游三处）→ `runtime_doctor.js` + `deploy_check.js` 两套 0 阻塞。
2. **域名**：用子域 `bot.<你的域名>`，Caddy 自动 ACME 签证书；不要把 apex 指向 runtime（与公开站 `ai-bot.cc` 的部署分离，ADR 0015）。**国内 ECS 的 80/443 绑域名需 ICP 备案**；若该域名未备案，先只走 IP+高位端口/或换香港区实例。
3. **安全组**：只放 22（限自己 IP）、80、443；18768 不出本机。
4. **备份**：每天 `tar -C /opt/bitbot -czf - data` → 阿里云 OSS（同 region 内网 endpoint、版本化 + 生命周期）；`data/workspace/*/work/` 里可能有嵌套 git 仓，别对整棵树 `git add -A`（`deploy/README.md` 已提醒）。
5. **升级/回滚**：`scripts/deploy_remote.sh --run`；回滚 `git checkout <上一 commit> && systemctl restart bitbot-runtime`。
6. **GitHub 私有仓库（可选）**：只放 `age -r <公钥> ... backup.tar.gz` 的密文，私钥不放服务器；默认不开。

---

## 5. 分期路线与验收

| 阶段 | 内容 | 验收（可机检/可眼见） | 主要文件 |
|---|---|---|---|
| **P0** 部署（0 代码） | 按 §4 在阿里云起 runtime；签 1 枚 `bbd_` 令牌；手机开 `/m`、桌面设两个 env | `deploy_check` 0 阻塞；手机与桌面看到同一会话、同一产物；桌面重启后仍连远端 | （不改代码）`deploy/README.md` |
| **P1** 账号 v1 | `runtime_space.js` + `space.*` + 绑定码/邀请码/登录 + Web 登录/初始化/加入页 | `prove_runtime_space` 全绿；绑定码二次使用拒绝；吊销设备后该端 ~30s 内 401（下一次请求）；`runtime_server.js` 行数不增；`moon test` 460+ 不红 | `hosts/shared/runtime_space.js`（新）、`runtime_server.js`（挂载点）、`hosts/web/{index,mobile}.html`、`scripts/prove_runtime_space.js`（新） |
| **P2** 多端体验 | 桌面首启"连接到我的空间"（口令/加入码/扫码）→ `safeStorage`；两端「设备与成员」页（列表/改名/吊销/生成加入码） | 桌面新机 3 步接入；在一端吊销另一台手机后，手机刷新回登录页；全程无 `sendSync`、`preload.js` `sendSync` 计数仍 ≤ 1；新界面过 `botark-design` 审计 | `hosts/desktop/`、`hosts/desktop/features/*`、`hosts/web/` |
| **P3** 单写者收口 | T1 事件日志成为唯一写路径 + T3 `client_core` 接桌面；Web 壳补功能 | 桌面在空间模式下无直写 `data/`（静态扫 + 运行断言）；断网 1 分钟重连后事件不丢不重；两台端同时发指令顺序一致 | `docs/next-target-requirements.md` T1/T3 对应文件 |
| **P4** 增强 | 可选 relay（不暴露公网时的隧道）、ed25519 签名叠层、推送、原生壳 | 按需 | `hosts/shared/relay/`、`hosts/shared/device_keys.js` |

**建议下一轮（第 230 轮）只做 P1 的第一刀**：`hosts/shared/runtime_space.js` 纯模块 + `prove_runtime_space.js`（不接 HTTP，只立门禁）——因为它是纯模块、不碰 `index.html`/`runtime_server.js` 行数基线，风险最低、可独立验收。

---

## 6. 风险与止损

| 风险 | 触发信号 | 止损 |
|---|---|---|
| 服务器数据丢失 | 磁盘故障/误删 | 每日 OSS 备份 + 首次上线前手动 `tar data/` 验证能恢复 |
| 公网被爆破 | 429 日志多 | 限速已有（`runtime_server.js:3937`）；强口令；P1 后关闭"仅 admin 可用绑定码"之外的匿名面 |
| 双写同一空间 | 报"同一份数据被两头改" | P3 之前：桌面空间模式只读不写本地 `data/`；文档写明 |
| 备案/域名不可达 | `deploy_check` 报 TLS 失败 | 备案前用香港区实例或 IP+端口（功能可跑、体验降级） |
| AH-05 行数继续涨 | `prove_architecture_health` 红 | `space.*` 走新模块；挂载点加入时同拆 `account.*` 块 |
| `bbd_` 令牌被截 | 异常设备/异地写入 | 设备页一键吊销；P4 叠 ed25519 签名 |

---

## 7. 待拍板（收到答复即把 ADR 0017 状态改 Accepted，并开始 P1）

1. 域名用 `bot.<哪个域名>`？该域名是否已 ICP 备案（决定国内 ECS 443 是否可用）？
2. 数据是全放阿里云（推荐，多人多端最顺），还是保留"本机为主 + relay"？
3. 第一版是否只要 owner 一人 + 多设备？（建议是；成员与邀请码入口 P2 再开）
4. 备份用阿里云 OSS 即可，还是同时开 GitHub 私有仓加密冷备？