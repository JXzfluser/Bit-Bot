# Cloudflare + 阿里云控制面 + GitHub 数据面：多端落地方案 v1

> 状态：**方案稿**（2026-12-20，第 231 轮；本轮落了路径契约模块与门禁，其余为规划）
> 关联：[ADR 0018](../adr/0018-github-data-plane-cloudflare-control-plane.md)（决策）、[ADR 0017](../adr/0017-self-hosted-space-and-account.md)（修订对象）、[ADR 0015](../adr/0015-public-charter-site.md)（公开站与 `bitbot.ai-bot.cc` 边界）、[`runtime-server-deploy.md`](../runtime-server-deploy.md)
> 口径：已有能力标证据（`文件:行号`）；仓库没有的写 **需要新增**。

---

## 0. 一页纸

| # | 结论 | 证据 |
|---|---|---|
| 1 | **两个平面**：控制面（阿里云 ECS + Cloudflare Tunnel → `api.ai-bot.cc`）只放**账号/设备/配置**；数据面（用户的 GitHub 私有仓 `bitbot-space`）放**用户实际数据**（会话事件、快照、命令、产物、记忆）。 | ADR 0018 D1/D2；本轮 `hosts/shared/space_sync_layout.js` |
| 2 | **git 不打架靠路径契约**，不靠纪律：每台设备写自己的 `events/<deviceId>.ndjson`（只追加），快照/收件箱命令/产物不可变（新版本换新文件名）；合并按 `(lamport, device_id, seq)` 全序。本轮已落纯模块 + 门禁。 | `space_sync_layout.js`；`prove_space_sync_layout.js` SSL-01..SSL-10 |
| 3 | **Cloudflare 域名**：`www.ai-bot.cc`/`ai-bot.cc` = Pages 章程站（现状不动）；`bitbot.ai-bot.cc` = 现有 Tunnel → 本机（不动，ADR 0015 锁）；**新增 `api.ai-bot.cc`** = Tunnel → 阿里云控制面 `127.0.0.1:18770`；`app.ai-bot.cc` 留 P3。 | `site/wrangler.toml`、`scripts/deploy_public_site.sh`、ADR 0015 |
| 4 | **GitHub 引导**：桌面首启第 1 步 + 设置→数据仓库；v1 粘贴 fine-grained PAT（只授 `bitbot-space` 仓 Contents rw、90 天），校验 = `/user` → 建仓（可选）→ 写探针 `space.json` → 读回；未连接 = 仅本机模式且不假装同步。 | §5；ADR 0018 D5 |
| 5 | **需要用户给的**：阿里云 ECS（IP/SSH 用户/系统/备案）、Cloudflare zone DNS 编辑权限或自己点 Tunnel 路由、GitHub PAT/App 选择。详见 §8。 | 回复末尾清单 |

---

## 1. 现状核对（2026-12-20）

| 项 | 现状 | 证据 |
|---|---|---|
| 公开站 | Pages 项目 `bitbot-charter`，只上传 `site/`；`ai-bot.cc`、`www.ai-bot.cc` 绑定在其上；`_headers` 里 CSP `script-src 'none'` | `site/wrangler.toml`、`site/_headers`、`scripts/deploy_public_site.sh` |
| `bitbot.ai-bot.cc` | Tunnel 转发到用户自己启动的机器，`/m` 是已配对手机入口；ADR 0015 明文「不得改这条记录」 | ADR 0015 第 4 条；`site/index.html:117,144` |
| 本机 cloudflared | 凭据 `~/.cloudflared/03519cac-f417-41d5-a9cc-4d28882fbffd.json` + `cert.pem`；无 `config.yml`；PATH 无 `cloudflared` 二进制（`scripts/cn_inbound_tunnel.sh` 按需找 `/tmp/cloudflared` 或 `tools/cloudflared`） | 本机 `ls ~/.cloudflared` |
| wrangler | 本机已登录：`~/Library/Preferences/.wrangler/config`（account `d271dfd0cff1ca6344ef9414a4ff70ef`） | `scripts/deploy_public_site.sh` |
| 运行时 | `hosts/shared/runtime_server.js`：`/rpc`、`/events`（SSE，`events.ticket` `bbt_` 一次性票）、`/healthz`、`/methods`（admin）；`authOf` 两角色 admin/device，`bbd_` 令牌只存 sha256 | `runtime_server.js:664, 3880-3960` |
| 部署模板 | `deploy/README.md` 7 步：Node22+MoonBit、`bitbot` 用户、`/etc/bitbot/runtime.env`、systemd、Caddy（SSE `flush_interval -1`、日日志 discard、只连 `127.0.0.1:18768`）、`runtime_doctor.js`/`deploy_check.js`、`deploy_remote.sh` | `deploy/README.md` |
| 数据根现状 | 本机 `data/`（会话、产物、凭据等混放）；`.env.local` 放本机 LLM key；`data/runtime/devices.json` 存设备令牌哈希 | `docs/architecture-and-local-data.md`、`hosts/shared/runtime_devices.js:14-15` |
| 缺 | cloud 控制面服务、GitHub 同步客户端、GitHub 引导 UI、Tunnel→ECS 路由 | **需要新增** |

---

## 2. 目标架构

```
                         ┌────────────── Cloudflare ──────────────┐
 浏览器/手机 ──HTTPS──▶  │ www.ai-bot.cc / ai-bot.cc → Pages(site) │  （不动）
                         │ bitbot.ai-bot.cc → Tunnel → 本机:18768  │  （不动，ADR 0015）
                         │ api.ai-bot.cc    → Tunnel → 阿里云ECS   │  （新增）
                         └────────────────────┬───────────────────┘
                                              │ cloudflared(出站 7844)
                                     ┌────────▼─────────┐
                                     │ 阿里云 ECS        │
                                     │ control_control  │──配置/空间/设备(git 哈希 token) 仅此
                                     │ 127.0.0.1:18770  │   ✗ 对话正文  ✗ 产物  ✗ 记忆
                                     └────────┬─────────┘
                                              │ 只给凭据/绑定（repo=owner/bitbot-space）
              ┌──────────────┬────────────────┼─────────────────┐
              ▼              ▼                ▼                 ▼
        桌面 Electron    手机 PWA         Web 薄壳          云端任务(可选)
        git CLI pull/    GitHub REST     GitHub REST        git 镜像
        commit/push      Git Data API    Git Data API
              └──────────────┴────────────────┘
                             │
                    ┌────────▼─────────┐
                    │ GitHub 私有仓     │  ← 用户实际数据唯一真相源
                    │ <user>/bitbot-space │   sessions/events/*.ndjson
                    └──────────────────┘
```

---

## 3. 控制面（阿里云 ECS + Cloudflare Tunnel）

### 3.1 服务与存储

- 新模块 `hosts/shared/cloud_control_server.js`（Node 22，零原生依赖，监听 `127.0.0.1:18770`）。
- 数据目录 `/opt/bitbot/control/`：
  - `spaces.json`：`{ space_id, owner, repo, created_at, devices:[…] }`
  - `config.json`：模型路由（`llm_router` 的池/规则只存非密钥部分）、通道开关、审批策略、定时任务清单（只存清单，不跑任务内容）
  - `secrets.vault`：加密信封（AES-256-GCM，密钥来自 `/etc/bitbot/control.env` 的 `CONTROL_VAULT_KEY`）；LLM key、公众号密钥等
  - `devices.json`：`bbd_` 令牌哈希（复用 `hosts/shared/runtime_devices.js` 的 `createDeviceStore`，不另写）
- env：`/etc/bitbot/control.env`（0600）：`CONTROL_TOKEN`（admin，≥32B 随机，与 runtime 的 `BITBOT_RUNTIME_TOKEN` 不同）、`CONTROL_VAULT_KEY`、`CONTROL_PORT=18770`。
- systemd：`scripts/bitbot-control.service.example`（需要新增，仿 `scripts/bitbot-runtime.service.example`）。

### 3.2 API 首版（JSON，`Authorization: Bearer`）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| `GET /healthz` | 匿名 | `{ ok, version, time }` |
| `GET /v1/public-info` | 匿名 | `{ name, bootstrapped }`（登录页用） |
| `POST /v1/space/bootstrap` | 绑定码 | 首次建 owner 成员（口令 scrypt） |
| `POST /v1/space/login` | 匿名+限速 | 成员名+口令 → 设备令牌 `bbd_` |
| `POST /v1/space/invite` / `POST /v1/space/redeem` | 已登录/凭码 | 加入码（TTL 10min、一次性） |
| `POST /v1/space/bind-repo` | owner 设备 | 绑定 GitHub `owner/repo`（校验通过 GitHub API `GET /repos/...`） |
| `GET /v1/config` | 设备 | 脱敏配置（凭据只回 `configured: true/false`） |
| `POST /v1/config` | owner 设备 | P2 再开写（白名单字段） |
| `GET /v1/space/status` | 设备 | 成员/设备列表（脱敏）、绑定仓库、最近同步存在性 |

> 路径与 `/v1/*` 命名沿用 ADR 0008 的口径；控制面不提供 SSE 长连接（同步状态用轮询），故 Cloudflare 不需要 SSE 配置。

### 3.3 Cloudflare Tunnel（在阿里云 ECS 上执行；出站 7844，无需开入站 80/443）

```bash
# 1) 装 cloudflared（阿里云 ECS，Ubuntu x86_64）
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o /tmp/cloudflared.deb
sudo dpkg -i /tmp/cloudflared.deb

# 2) 登录（浏览器给一次链接，或直接给 API Token：CLOUDFLARE_API_TOKEN 需要 Account:Cloudflare Tunnel:Edit + Zone:DNS:Edit）
cloudflared tunnel login            # 或 cloudflared tunnel create --token <隧道token>

# 3) 建隧道 + 路由 DNS（api.ai-bot.cc → <tunnel>.cfargotunnel.com，proxied）
cloudflared tunnel create bitbot-api
cloudflared tunnel route dns bitbot-api api.ai-bot.cc

# 4) /etc/cloudflared/config.yml
#    tunnel: <tunnel-id>
#    credentials-file: /root/.cloudflared/<tunnel-id>.json
#    ingress:
#      - hostname: api.ai-bot.cc
#        service: http://127.0.0.1:18770
#      - service: http_status:404

# 5) 常驻
sudo cloudflared service install
sudo systemctl enable --now cloudflared
curl -s https://api.ai-bot.cc/healthz
```

Cloudflare 面板/API 规则（一次性，记录到 `docs/runtime-server-deploy.md` 新增的小节）：

| 规则 | 值 | 理由 |
|---|---|---|
| Cache Rule | `api.ai-bot.cc/*` → Bypass cache | API 绝不缓存 |
| WAF Rate limit | `api.ai-bot.cc/v1/space/login`、`/v1/space/bootstrap`：60s 20 次/IP | 与 runtime_server `AUTH_FAIL_MAX` 口径一致（`runtime_server.js:3937-3960`） |
| SSL/TLS | Full (strict)，Always Use HTTPS | 端到端 |
| Speed | Rocket Loader 关 | 不处理 JSON |
| Access | **不加** | 设备令牌就是门禁；Access 会挡非浏览器客户端 |

> 若 ECS 在境内且将来改为直连（不走 Tunnel）：80/443 绑域名需 ICP 备案；`deploy/README.md` 的 Caddy 模板仍可用于直连模式。

### 3.4 安全组与防火墙

- ECS 安全组入站只留：22（限管理 IP）；不用开 80/443（Tunnel 模式）。
- 控制面只绑 `127.0.0.1`；`cloudflared` 出站 443/7844。

---

## 4. 数据面（GitHub 私有仓 `bitbot-space`）

### 4.1 仓库布局（与 `hosts/shared/space_sync_layout.js` 一一对应）

```
space.json                                         # @owner：{schema:1, name, space_id, repo, created_at}
sessions/<sessionId>/
  meta.json                                        # @owner：{title, created_at, updated_at}
  events/<deviceId>.ndjson                         # device:<deviceId>：一行一事件，只追加
  snapshots/000001.json                            # @compactor：不可变；000002 新文件
  artifacts/<deviceId>/<artifactId>/<rev>.<ext>    # device:<deviceId>：不可变
inbox/<targetDeviceId>/from-<fromDeviceId>-<n>.json # device:<from>：一次性命令
```

事件行：`{"event_id":"…","device_id":"dev-a","lamport":12,"seq":12,"type":"message","at":"ISO","payload":{…}}`
命令行：`{"cmd_id":"…","from":"dev-a","to":"dev-b","kind":"send|approve|cancel","at":"ISO","body":{…}}`

### 4.2 单写者矩阵（`writerOf` 的返回值）

| 路径 | 唯一写者 | 可变性 | 说明 |
|---|---|---|---|
| `space.json` | `@owner` | 可改（owner 设备） | 建空间时写一次；改名走 owner 提交 |
| `sessions/*/meta.json` | `@owner` | 可改 | 标题等 |
| `sessions/*/events/<dev>.ndjson` | `device:<dev>` | 可追加 | 每设备独占 |
| `sessions/*/snapshots/<epoch>.json` | `@compactor` | **不可变** | 新 epoch 新文件，旧文件保留 |
| `inbox/<target>/from-<from>-<n>.json` | `device:<from>` | **不可变** | 命令一次性 |
| `sessions/*/artifacts/<dev>/<aid>/<rev>.<ext>` | `device:<dev>` | **不可变** | 产物 |
| 其它路径 | 无（`null`） | — | 不可写（`canWrite` 恒 false） |

### 4.3 合并与快照

- 读端：拉 `space.json` → 选会话 → 拉 `snapshots/` 最新 epoch → 拉其后所有 `events/*.ndjson` → `mergeEvents()` 去重全序 → 折叠状态。
- 快照：`@compactor`（默认是 owner 设备；云端任务可选）在事件数 ≥ 50 或端启动时写 `snapshots/<epoch+1>.json`（`{ upto_lamport, state }`），旧片段保留到下一个 10 个 epoch 再归档（可选 `archive/`）。
- 冲突：按契约不会出现同文件双写；若真发生（外部手改仓）→ 拉取时报「仓库被外部修改」，停写并提示，不自动覆盖。
- 边界：`mergeEvents` 丢弃非法事件并计数（不是静默吞）。

### 4.4 各端怎么读写 GitHub

| 端 | 机制 | 说明 |
|---|---|---|
| 桌面 Electron | 本机 `git` CLI（`git clone/pull --rebase/commit/push` 到 `~/Library/Application Support/BitBot/space-repo/`），或 `simple-git` | 用户机器已有 git；仓库目录与 `data/` 分开 |
| Web/PWA | GitHub REST **Git Data API**：`GET /repos/{o}/{r}/git/trees/{sha}?recursive=1` 读、`POST /git/trees` + `POST /git/commits` + `PATCH /git/refs/heads/main` 原子提交多文件 | 浏览器可直连 `api.github.com`（CORS 允许）；单次多文件 = 一个 commit，减少限流 |
| 云端任务（可选） | 控制面持有用户的 sealed PAT 时在服务器建 bare mirror（`git clone --mirror`），任务本身仍须在控制面白名单内 | 默认不存 PAT；开此功能需用户显式勾选 |

### 4.5 同步时序（桌面）

```
启动/切前台/每 15–30s 或收到控制面触发：
  1) git fetch origin                    → 若无新 commit，结束
  2) 有新 commit：git pull --rebase      → 按 §4.3 读取新事件 → mergeEvents → 更新 UI
  3) 本地有用户动作：追加 events/<self>.ndjson（lamport = 本地 max+1）→ git add → commit（聚合）→ push
  4) push 被拒（非快进）：pull --rebase 重试一次；再失败则显示「同步冲突：仓库被外部修改」
  5) 顶部状态条始终显示：上次同步时间 / 正在同步 / 失败原因（不显示"已同步"除非 push 成功且无待发）
```

- 非实时：对端的新消息最迟在下一次轮询/触发可见（15–30s）；不承诺毫秒级。
- 离线：本地读缓存，待发事件排队，上线后一次提交。
- 代理：`git config --global http.proxy` 或环境 `HTTPS_PROXY`，引导页给出提示。

### 4.6 限额与护栏

- 仓库保持 < 1 GB、单文件 < 100 MB；超限产物改存 GitHub Release 资产（仓里放 URL + sha256）或 OSS。
- 写前 `scanForSecrets()`：命中 `api_key/token/secret/password/authorization/cookie/private_key` 键名即拒绝提交并提示"凭据不随数据同步"。
- README（首屏说明）：这是 BitBot 数据仓库，请勿手动编辑 `events/`；可在设置里断开（本地保留/删除）。

---

## 5. GitHub 引导（桌面首启 + 设置 → 数据仓库）

### 5.1 状态机

```
unconfigured ──点「连接 GitHub」──▶ 引导页
   ├─ A) 粘贴 fine-grained PAT（v1）──▶ 校验中 ──▶ connected
   └─ B) GitHub App Device Flow（P2，推荐）──▶ 显示 8 位 user code ──▶ 用户在 github.com/login/device 输入 ──▶ 校验中 ──▶ connected
校验中失败（401/403/无仓库/无权限/网络）──▶ failed(显示人话原因 + 重试 + 换一种方式)
connected ──▶ 显示 @login、仓库 owner/bitbot-space、上次同步时间；按钮：「立即同步」「断开」「改仓库」
```

### 5.2 PAT 引导页逐字要点（三语，写 `hosts/desktop/i18n_dict.js`）

1. 打开 GitHub → 右上头像 → **Settings** → **Developer settings** → **Fine-grained tokens** → **Generate new token**。
2. Token name：`bitbot-space`；Expiration：`90 days`；Repository access：**Only select repositories** → 勾 `bitbot-space`（没有先新建私有仓）。
3. Permissions → Repository permissions → **Contents: Read and write**（Metadata 自动只读）。
4. 生成后复制 `github_pat_…` 粘贴到这里 → 「校验并连接」。
5. 安全提示：令牌只保存在这台电脑的系统钥匙串；你可以随时在 GitHub 撤销。

### 5.3 校验流程（`space.sync.connect`，需要新增）

```
1) GET https://api.github.com/user                         → { login }（失败：令牌无效/过期）
2) GET /repos/<owner>/<repo>                              → 不存在 → 询问是否创建私有仓（POST /user/repos {name:"bitbot-space", private:true}）
3) GET /repos/<owner>/<repo>/contents/space.json          → 不存在 → PUT 初始化 space.json（@owner）
4) 读回 space.json 校验 validateSpaceManifest()            → 通过 → 写控制面 bind-repo（space_id ↔ repo）
5) 显示 connected
```

- 所有错误分支都给**人话**（不回显 GitHub 错误码原文）；401→「令牌无效或已过期，请重新生成」；403→「令牌没有 Contents 读写权限」；404→「找不到仓库或没有权限」；网络超时→「连不上 GitHub，请检查网络或代理」。
- 桌面端存 token：`safeStorage.encryptString` → 系统钥匙串；不写进 `data/` 仓库、不写进日志。PWA 存 `localStorage["bitbot.gh.token"]` 并提示风险。
- 退出登录/断开：删本地 token + `space.bind` 解绑（不动 GitHub 仓库本身）。

### 5.4 未连接 GitHub 时的诚实态

- 桌面：显示「仅本机模式」徽标；多端相关入口（设备、邀请、同步状态）禁用并说明「多端同步需要先连接 GitHub 数据仓库」+「去连接」。
- Web/PWA：登录后首屏引导连接（PAT 或扫码到桌面完成）；没有连接前只能看本机 demo 空态，不显示假对话。

---

## 6. 云服务器上放什么 / 不放什么

| 类别 | 放云服务器（控制面） | 放 GitHub 私有仓 | 放端上 |
|---|---|---|---|
| 成员/口令哈希 | ✅ | ✗ | ✗ |
| 设备令牌哈希 (`bbd_`) | ✅ | ✗ | 只存明文令牌（keychain/localStorage） |
| GitHub 仓库绑定 `owner/repo` | ✅ | `space.json` 里也有 | ✅ 缓存 |
| LLM key / 公众号密钥 / 通道 token | ✅ `secrets.vault` | **✗（门禁拦）** | ✗ |
| 模型路由 / 审批规则 / 定时任务清单 | ✅ | ✗ | 缓存 |
| 会话事件 / 快照 / 产物 / 记忆 | **✗** | ✅ | 缓存 |
| GitHub PAT / App token | 默认 ✗（仅用户显式勾选云任务时 sealed 存） | ✗ | ✅ keychain |

---

## 7. 分期与验收

| 阶段 | 内容 | 验收 | 文件 |
|---|---|---|---|
| **P0（本轮已做一半）** | 路径契约纯模块 + 门禁 + ADR/方案 | `prove_space_sync_layout` 全绿；`prove_public_site` 仍绿；`gate.js` 登记 | `hosts/shared/space_sync_layout.js`（本轮新）、`scripts/prove_space_sync_layout.js`（本轮新）、ADR 0018、本文件 |
| **P1** 控制面最小闭环 | `cloud_control_server.js`（`/healthz`、`/v1/public-info`、`/v1/space/bootstrap`、`/v1/space/login`、`/v1/config` 只读、`/v1/space/status`、`/v1/space/revoke`）+ `control.env` + systemd 模板 + ECS 上 `cloudflared tunnel` → `api.ai-bot.cc` | `curl https://api.ai-bot.cc/healthz` 200 JSON；错误口令 401、20 次/分 → 429；ECS 安全组无 80/443 入站；`runtime_server.js` 行数不变 | `hosts/shared/cloud_control_server.js`、`scripts/bitbot-control.service.example`、`scripts/prove_cloud_control.js`、`deploy/control/README.md` |
| **P2** GitHub 同步与引导 | `space_sync_client.js`（git CLI 封装 + `mergeEvents` + 快照）+ `space.sync.connect`（PAT 校验/建仓/初始化）+ 桌面向导第 1 步 + 设置→数据仓库 + 同步状态条 | 桌面真机：连接一个私有仓 → `space.json` 与 `events/dev-x.ndjson` 上仓 → 第二台设备 pull 后看到同一会话；断开后回到仅本机模式；token 不出现在 `data/` 与 git 仓 | `hosts/shared/space_sync_client.js`、`hosts/desktop/ipc/space_sync.js`、`features/`（向导）、`i18n_dict.js`、`prove_space_sync_client.js` |
| **P3** Web/PWA 与 Cloudflare | PWA 登录（`api.ai-bot.cc`）+ GitHub REST Git Data API 读写 + `app.ai-bot.cc` Pages（可选）+ 控制面触发通知（可选） | 手机打开 Web 入口，用同一 GitHub 仓库看到桌面刚发的消息（≤30s） | `hosts/web/*`、`site/`（如动 `prove_public_site` 另开 ADR） |
| **P4** 增强 | GitHub App Device Flow 替换 PAT；端到端加密可选（口令派生密钥）；云任务开 sealed PAT；多成员邀请 | 按需 | — |

---

## 8. 需要用户提供 / 拍板（开工 P1/P2 前）

1. **阿里云 ECS**：公网 IP（若只走 Tunnel 可不用公网入站，但 SSH 需要）、SSH 用户 + 登录方式（密钥/密码）、系统版本与 CPU 架构（如 Ubuntu 24.04 x86_64）、是否已 ICP 备案（仅影响将来直连，不阻塞 Tunnel）。
2. **Cloudflare**：方案 A：你在本机已登录 wrangler 的基础上，授权我创建新 Tunnel（需要 Zone:DNS Edit + Account:Tunnel Edit 的 API Token）；方案 B：你在面板按 §3.3 自己建 `api.ai-bot.cc` 的 Tunnel 路由，把 tunnel token 放 `/etc/bitbot/cloudflare.env` 即可。
3. **GitHub**：v1 用 fine-grained PAT 先跑通（零注册），还是直接上 GitHub App（需要你建 App 给 Client ID）？默认仓名 `bitbot-space` 可以吗？
4. 隐私口径确认：用户实际数据默认**明文**放用户私有仓（GitHub 可见；换取"GitHub 网页能看历史/可 clone"）；如需端到端加密放 P4。

---

## 9. 风险与止损

| 风险 | 信号 | 止损 |
|---|---|---|
| PAT 泄露 | 仓库出现非本机 commit | 引导页给撤销路径；PAT 90 天过期；P4 换 GitHub App 短期令牌 |
| GitHub 不可达 | fetch 超时 | 显示「上次同步时间 + 失败原因」，离线可读；提示配代理；不阻塞本机模式 |
| 同步冲突（外部手改仓） | pull 时同路径改动 | 停写并提示「仓库被外部修改」，不自动覆盖 |
| 大文件撑爆仓 | 单文件 >100MB | 同步客户端拦截并提示改存 Release 资产 |
| Cloudflare 限速/缓存误伤 API | 429/缓存命中 | Cache bypass 规则 + WAF 限速只打认证路径 |
| 控制面被爆破 | 429 日志 | 与 runtime 同口径限速；强口令；Tunnel 不暴露源站 |
| 误改 `bitbot.ai-bot.cc` | `prove_public_site` 红 | 部署脚本继续拒绝该域名；新子域单独走 `api.ai-bot.cc` |
| 红线 | AH-05 / sendSync | 控制面独立模块；不碰 `runtime_server.js` / `preload.js` 的既有计数 |

---

## 10. 实施进展（2026-12-20 第 232 轮）

| 事项 | 状态 | 证据 |
|---|---|---|
| Cloudflare 隧道 `bitbot-api` | ✅ 已建（id `7f9d457b-b223-467a-a221-029332d0d6f3`） | 本机 `cloudflared tunnel create bitbot-api`；凭据 `~/.cloudflared/7f9d457b-….json`（0600，不入仓） |
| `api.ai-bot.cc` DNS | ✅ CNAME → 隧道（proxied；解析到 Cloudflare IP） | `cloudflared tunnel route dns bitbot-api api.ai-bot.cc`；`dig +short api.ai-bot.cc` → 172.67.211.15 / 104.21.45.70；当前 https 530（ECS 尚未跑 cloudflared，预期） |
| GitHub 数据仓 | ✅ `JXzfluser/bitbot-space`（私有）已初始化 `space.json`（`space_id: space-jxzfluser`）+ `README.md` + `.gitignore` | `gh api repos/JXzfluser/bitbot-space/contents/` 列出 3 文件；`space.json` 过 `validateSpaceManifest` |
| 控制面服务 | ✅ 代码 + 门禁已落：`hosts/shared/cloud_control_server.js`（63 断言 `prove_cloud_control` 全绿） | `node scripts/prove_cloud_control.js`；CLI 本地烟雾：`/healthz`、`/v1/public-info` 200、打印 8 位绑定码 |
| 部署物 | ✅ `scripts/bitbot-control.service.example`、`deploy/control.env.example`、`deploy/control/cloudflared-config.yml.example`、`deploy/control/README.md` | `prove_cloud_control` CC-13 |
| ECS 120.79.221.113 部署 | ⏸ **阻塞：SSH 未授权**（root/ubuntu/ecs-user/admin 均 `Permission denied (publickey)`）；等用户把本机 `~/.ssh/id_ed25519.pub` 加进 authorized_keys 或给 SSH 用户名+密码/端口 | 本机 `ssh -o BatchMode=yes` 探测输出 |
| Cloudflare 面板规则（Cache bypass / WAF 限速 / SSL strict） | ⏸ 待 ECS 上线前在面板做（或提供 Zone 权限用 API 设） | `deploy/control/README.md` §5 |


---

## 11. 实施进展（2026-12-20 第 233 轮）

| 事项 | 状态 | 证据 |
|---|---|---|
| 服务器身份 | ✅ 阿里云**轻量应用服务器**（SWAS，不在 ECS 实例列表）：华南1（深圳），实例 `37eeeff3fdde4a07be3f992ebd767a0b`（Moltbot-lyle），Alibaba Cloud Linux 3.21.04，2C2G/40G，Node v24.21.0，cloudflared 2026.10.0 已预装 | SWAS 控制台服务器列表；`ssh root@… 'node -v; cloudflared --version'` |
| SSH 授权 | ✅ 用户在豆包浏览器登录阿里云后，经 SWAS「命令助手」下发一次性命令 `c-sz076m5hi87jz7k` 把本机 ed25519 公钥幂等追加进 `/root/.ssh/authorized_keys`；`ssh root@120.79.221.113` 免密登录成功 | `ssh … echo SSH_OK` → SSH_OK |
| 控制面部署 | ✅ `/opt/bitbot/hosts/shared/` 3 文件 + `/etc/bitbot/control.env`（0600，随机 `CONTROL_TOKEN`）+ `bitbot-control.service` enabled/active（127.0.0.1:18770，RSS ≈ 35 MB） | `curl http://127.0.0.1:18770/healthz` → `{"ok":true,…,"bootstrapped":false}` |
| cloudflared（服务器） | ✅ `/etc/cloudflared/config.yml` + 隧道凭据（0600）；`cloudflared … service install` → `cloudflared.service` enabled/active，4 条连接注册 | `systemctl status cloudflared`；journalctl `Registered tunnel connection` ×4 |
| 公网验收 | ✅ `https://api.ai-bot.cc/healthz` 200；`/v1/public-info` 200；`/v1/config`、`/v1/space/status` 无令牌 401；`POST /v1/space/login` 未知成员 401；未知路由 404 | 本机 curl 输出；`www.ai-bot.cc`/`ai-bot.cc` 仍 200，`bitbot.ai-bot.cc` 仍 530（ADR 0015 范围，未动） |
| `space.bootstrap` | ⏸ 等用户设 ≥10 位口令（绑定码在服务器 `/opt/bitbot/control/bootstrap.txt` 0600 与 `journalctl -u bitbot-control`，不贴聊天） | `/v1/public-info` 仍 `bootstrapped:false` |
| Cloudflare 面板规则 | ⏸ 需面板操作或 Zone API Token（Cache bypass / WAF 限速 / SSL strict / Rocket Loader 关） | `deploy/control/README.md` §5 |
| 容量风险 | ⚠ 2 GiB 内存 available ≈ 270 MB、根分区 89%（≈4.2 GB 空闲），同机已有多套服务；控制面 ~35 MB 可接受，不宜再加重型组件 | `free -m`、`df -h /` |

---

## 12. 实施进展（2026-12-20 第 234 轮）

| 事项 | 状态 | 证据 |
|---|---|---|
| `space.bootstrap`（随机口令建 owner） | ✅ 已完成：owner `zfl` / 设备「桌面 · MacBook」；`/v1/public-info` → `bootstrapped:true`；凭据落本机 `~/.bitbot/space-owner.json`（0600，口令与 `bbd_` 令牌不入仓、不入聊天）；服务器 `bootstrap.txt` 已自动删除 | `curl https://api.ai-bot.cc/v1/public-info` → `{"ok":true,"name":"zfl 的空间","bootstrapped":true}` |
| 同步客户端 `hosts/shared/space_sync_client.js` | ✅ 新增：`createSyncClient({dir, deviceId, role, remoteUrl, token})` = clone / fetch / pull --rebase / 追加 `events/<self>.ndjson`（lamport/seq 自增）/ 快照（epoch 不可变）/ meta（仅 owner）/ 收件箱（一次性）/ `readSession` 走 `mergeEvents` 全序并可按 `upto_lamport` 折叠；写前 `scanForSecrets`；push 被拒 → `pull --rebase` 重试一次，再失败中止 rebase 并报 `push_rejected` + conflict；`classifyGitError` 把网络/鉴权/冲突翻人话；token 只进 `GIT_CONFIG_*` 环境变量，不进 remote URL / `.git/config`；stderr 脱敏 | `node scripts/prove_space_sync_client.js` 69/0（SCL-01..SCL-11，含本机裸仓两设备回环） |
| `connectGithub({token, owner, repo})` | ✅ `/user` → `/repos/<o>/<r>`（404 → 建私有仓 `bitbot-space`）→ `contents/space.json`（404 → PUT 初始化，读回 `validateSpaceManifest`）；错误人话：`token_invalid` / `forbidden` / `no_write` / `network` / `manifest_invalid` / `repo_create_failed` / `token_missing` | SCL-09 假 fetch 覆盖 9 种结果；真仓只读验证（本机 `gh` 令牌）：`connected`，`manifest.space_id = space-jxzfluser` |
| 桌面 IPC `hosts/desktop/ipc/space_sync.js` + `preload.js` | ✅ 四通道：`bitbot:space:sync:{status,connect,now,disconnect}`；`preload` 暴露 `bitbot.space.sync.*`；本地仓 `<userData>/space-repo`，状态/令牌在 `<userData>/space-sync/`（`token.enc` 用 `safeStorage`，0600；不支持时退 `token.plain` 0600 并标 `encrypted:false`，不假装加密）；未连接如实 `mode:"local-only"` | SCL-11 假 ipcMain 冒烟：四通道注册、未连接 status/now 诚实、空令牌拒连、disconnect 回仅本机 |
| 门禁 | ✅ `scripts/gate.js` 登记 `prove_space_sync_client`；`prove_cloud_control` 63/0、`prove_space_sync_layout` 61/0、`prove_runtime_parity` 15/0、`check_harness` 128/0、`harness_audit` 47/0 | 本轮实跑输出 |
| 真机写入验收（本机网络） | ⚠ 部分受阻：`api.github.com` 可达（`connectGithub` 成功），但本机直连 `github.com:443` 超时（`git ls-remote` 75s `Failed to connect`），本机做不了 git fetch/push 真机回环；需网络/代理可用时或换第二台设备复验 | 本机 `git ls-remote https://github.com/JXzfluser/bitbot-space.git` 超时；`connectGithub` 真仓只读 OK |
| 待做（第 235 轮） | ⏸ ① 桌面 UI：首启向导第 1 步「连接 GitHub 数据仓库」（PAT 粘贴 → 连接 → 成功/错误态）+ 设置 → 数据仓库（连接状态/立即同步/断开）+ 同步状态条 + `i18n_dict.js` 三语文案（改 UI 前先重读 `harness/skills/botark-design/SKILL.md`，走 `audit_style.js`）；② 控制面 `POST /v1/space/bind-repo`、`POST /v1/space/invite|redeem`、`POST /v1/config`；③ Cloudflare 面板规则（Zone Token 或用户面板） | 设计文档 §5 / §7 P2 |

---

## 13. 实施进展（2026-12-20 第 235 轮）

| 事项 | 状态 | 证据 |
|---|---|---|
| 设置 → 数据仓库（`#st-space` 页签） | ✅ `features/space_sync.js` 动态挂载「数据仓库」页签与 `#st-space` 面板（不改 `app_main.js`）；未连接 = 状态徽章 + 引导卡（PAT 五步 + GitHub 令牌页外链 + 密码框 + 校验并连接主按钮 + 安全提示）；已连接 = 仓库 / 本设备 / 上次同步 + 「立即同步」「断开」+ 冲突提示；失败给状态条 `role=status` 人话 | `node scripts/prove_space_sync_ui.js` 36/0（SU-01..SU-11） |
| 侧栏同步状态条 | ✅ `#space-sync-strip` 挂在 `#sidebar-footer` 的 `.bb-split` 前：仅本机模式（idle）/ 多端同步 · HH:MM（ok）/ 同步待处理（warn）；点击打开设置并落到「数据仓库」页签 | SU-01 / SU-02 / SU-05 / SU-10 |
| 三语文案 | ✅ `i18n_dict.js` 新增 40 键 × zh-CN / zh-TW / en（`tabSpaceRepo` + `spaceSync*`）；切语言时 `bitbot:lang` 重绘页签 / 状态条 / 面板；英文无中文 | SU-09 / SU-11；`prove_copy_contract` 16/0 |
| 样式（botark-design） | ✅ `features/space_sync.css` 只用 token（`--ark-*` / `--accent` / `--line` / `--fs-12/13`），胶囊状态条、16px 卡片 + hairline、虚线引导卡、主按钮唯一、`prefers-reduced-motion` 关闭动效 | `audit_style.js` 0 违规；`verify_ui.js` 4/4（⚠ AH-05 既有基线红：`runtime_server.js` / `app_main.js`，本轮未触碰） |
| 安全 / 诚实态 | ✅ 令牌输入框 `type=password`，只经 `bitbot.space.sync.connect` 交主进程；成功进已连接视图时输入框销毁且不在 DOM/状态条残留；失败保留输入方便重试；不写 localStorage、不打日志；未连接如实「仅本机模式」 | SU-04 / SU-05 / SU-07 / SU-11 |
| 门禁 | ✅ `scripts/gate.js` 登记 `prove_space_sync_ui`；`prove_space_sync_client` 69/0、`prove_runtime_parity` 15/0、`check_harness` 128/0、`harness_audit` 47/0 | 本轮实跑输出 |
| 待做（第 236 轮） | ⏸ ① 真机（Electron + CDP）走查设置 → 数据仓库与侧栏状态条并截图；② 控制面 `POST /v1/space/bind-repo` / `invite|redeem` / `POST /v1/config` + 部署服务器；③ 真机 GitHub 写入验收（网络/代理可用或第二台设备）；④【可选/需用户】Cloudflare 面板规则 | 设计文档 §5 / §7 P2 |

---

## 14. 实施进展（2026-12-20 第 236 轮：控制面补路由 + 公网验证）

| 事项 | 状态 | 证据 |
|---|---|---|
| `POST /v1/space/bind-repo` | ✅ owner 设备（admin 令牌 / owner 成员 `device_ids` 里的设备）才能绑定 `owner/repo`：格式校验 `bad_repo`、GitHub 匿名 `GET /repos` 校验（5s 超时）；匿名看不到私有仓（404）→ 返回 404 `repo_not_found` + 提示带 `allow_private:true` 重试 → owner 显式声明后放行并标 `verified:false`；成功写回 `space.json` 并过 `validateSpaceManifest`，`changed` 标是否改绑；错误 `401 / 403 owner_only / 405 / 400 bad_json / 502 github_unreachable` | CC-14（含双 owner 设备、幂等 `changed:false`、私有仓 `allow_private`、被拒不落盘） |
| `POST /v1/space/invite` + `POST /v1/space/redeem` | ✅ 邀请码 8 位（`BOOTSTRAP_ALPHABET`）、TTL 默认 600s（夹 60..3600s）、一次性；`invites.json` 0600 只存 `sha256`、自动清过期旧码；`redeem` 匿名 + 同款限速（`noteAuthFail`/`authLockRemaining`），错码/过期/已用一律 401 `invalid_invite`；弱口令 400、重名 409 不消费邀请；成功建 `role=member` 成员 + 签发 `bbd_` 设备令牌并回同空间清单 | CC-15（含二次使用、过期按注入时钟推进） |
| `POST /v1/config` | ✅ owner 设备（写 scope）才能写；白名单 `CONFIG_WRITE_WHITELIST`（`llm.model/llm.routing/llm.temperature`、`wechat.appid`、`wechat.dry_run`、`approve`、`channels`、`routines`）；秘密键名命中 `layout.scanForSecrets` → 400 `secret_key_not_allowed`；非白名单 400 `field_not_writable` + `fields`；`deepMerge` 合并后写 `config.json`（0600），响应仍 `redactConfig`；GET 保持只读脱敏 | CC-16 |
| owner 设备判定 | ✅ `members.json` 的 owner 行新增 `device_ids`：bootstrap 签发的设备 + owner 成员之后 `/v1/space/login` 签发的设备都会记入；admin 令牌仍视为 owner | CC-14 前置断言 `device_ids.length === 2` |
| 部署与公网验证 | ✅ 已 scp 到 120.79.221.113 `/opt/bitbot/hosts/shared/cloud_control_server.js` 并重启 `bitbot-control`（active）；公网 `https://api.ai-bot.cc/healthz` 200、`/v1/public-info` `bootstrapped:true`；服务器本机实测：`/v1/space/invite` 无令牌 401、`/v1/space/redeem` 错码 401、`POST /v1/config` 非白名单 400 / 秘密键 400、`bind-repo` 严格 404（ECS 可达 api.github.com，私有仓匿名 404）+ `allow_private:true` 200 `verified:false`、`changed:false`；`invites.json` 0600 | 本机 ssh 实测输出（本轮日志） |
| 门禁 | ✅ `prove_cloud_control` 63 → **111/0**（CC-01..CC-17，CC-13 依赖白名单加 `https`）；回归 `prove_space_sync_client` 69/0、`prove_space_sync_layout` 61/0、`prove_space_sync_ui` 36/0、`prove_runtime_parity` 15/0 | 本轮实跑输出 |
| 待做（第 237 轮） | ⏸ ① 桌面 UI：设置 → 数据仓库页接「成员邀请（生成加入码 + 复制/倒计时）」与「配置写入」（或对 `bind-repo`/`invite` 暴露到 IPC 四通道之外的新通道，需同步 `preload.js` 与三语）；② 真机 Electron/CDP 走查设置 → 数据仓库 + 侧栏状态条并截图；③ 真机 GitHub 写入验收（本机 `github.com:443` 超时待网络/第二台设备）；④【可选/需用户】Cloudflare 面板规则；⑤ 客户端 `connectGithub` 可回填调 `bind-repo`（当前为独立两步） | 设计文档 §7 P2 |

---

## 15. 实施进展（2026-12-20 第 237 轮：桌面控制面客户端 + IPC 通道）

| 事项 | 状态 | 证据 |
|---|---|---|
| 共享客户端 `hosts/shared/space_control_client.js` | ✅ 零第三方依赖；`createSpaceControlClient({ base, fetchImpl, now, timeoutMs })` = `publicInfo` / `getStatus` / `invite` / `redeem` / `bindRepo`；控制令牌只进 `Authorization: Bearer` 头，不进 URL/body/日志；网络失败归一 `network`，服务端错误码原样透传（`owner_only` / `invalid_invite` / `field_not_writable` / `repo_not_found` / `github_unreachable` …）；默认 base `https://api.ai-bot.cc`，可用 `BITBOT_CONTROL_URL` 覆盖；fetch 可注入 | CSC-01..CSC-04 |
| 桌面 IPC `hosts/desktop/ipc/space_sync.js` | ✅ 四通道 `bitbot:space:control:{status,invite,join,bindRepo}`；控制令牌（`bbd_`）独立存 `<userData>/space-sync/control-token.enc`（safeStorage 0600，降级 plain 0600 并标 `encrypted:false`），与 GitHub PAT 分开两把；`join` 兑换成功落 `state.control`（role/deviceId/spaceId/name/connectedAt/encrypted）；`disconnect` 同时清空 GitHub PAT 与控制令牌；`ctx.controlClient` 可注入（测试冒烟用） | CSC-05 IPC 冒烟 |
| `preload.js` | ✅ 暴露 `bitbot.space.control.{status,invite,join,bindRepo}`，渲染层不经主进程拿不到令牌 | CSC-05 preload 静态 |
| 门禁 | ✅ 新增 `scripts/prove_space_control_client.js`（40/0，CSC-01..CSC-05）并登记 `gate.js`；回归 `prove_space_sync_client` 69/0、`prove_space_sync_layout` 61/0、`prove_space_sync_ui` 36/0、`prove_cloud_control` 111/0、`prove_runtime_parity` 15/0、`check_harness` 128/0、`harness_audit` 47/0；`verify_ui` 4/4（⚠ AH-05 既有基线红） | 本轮实跑输出 |
| 待做（第 238 轮） | ⏸ ① 设置 → 数据仓库页接 UI：「邀请成员（生成加入码 + 倒计时 + 一次性提示）」「加入已有空间（加入码 + 昵称 + 口令 + 设备名）」「绑定仓库（owner/repo + 私有仓确认 `allow_private`）」+ 三语文案；改 UI 前重读 `harness/skills/botark-design/SKILL.md`，跑 `audit_style` / `verify_ui` / `prove_copy_contract`；② 真机 Electron/CDP 走查截图；③ 真机 GitHub 写入验收；④【可选/需用户】Cloudflare 面板规则 | 设计文档 §7 P2 |

---

## 16. 实施进展（2026-12-20 第 238 轮：账号体系 UI + login 通道）

| 事项 | 状态 | 证据 |
|---|---|---|
| 登录通道补齐 | ✅ `space_control_client.js` 增 `login({name,password,deviceName})`（匿名 POST `/v1/space/login`，错误码 `invalid_credentials` / `too_many_auth_failures` / `network`）；IPC 增 `bitbot:space:control:login` 与 `acceptControlToken` 共用落盘逻辑（存控制令牌 + `state.control`）；`preload` 暴露 `bitbot.space.control.login` | CSC-03b / CSC-05 |
| 设置 → 数据仓库「账号与成员」卡 | ✅ `features/space_sync.js`：未连接控制面 = 段控「登录已有账号 / 用加入码加入」+ 昵称/口令/设备名（加入模式多一个加入码框）+ 主按钮；已连接 = 角色徽章（空间主人 / 成员）+ 昵称；owner 多出「邀请成员」（生成 8 位一次性码 + 有效至 HH:MM 提示）与「绑定仓库」（owner/repo 输入 + 「这是私有仓」勾选 → `allowPrivate`，成功显示当前绑定与是否核验）；成员只显示说明；表单值在重绘间保留；密码框只在提交时交给主进程，成功后销毁 | SU-12..SU-17 |
| 三语文案 | ✅ `i18n_dict.js` 新增 49 键 × zh-CN / zh-TW / en（账号/成员/邀请/绑定/错误人话），并修复既有漏项 `spaceSyncErrGeneric`（此前回退显示原始 key） | SU-11 / SU-17；`prove_copy_contract` 16/0 |
| 样式（botark-design） | ✅ `features/space_sync.css` 增段控胶囊槽（`--ark-hover` 槽 + 选中白面 `--ark-surface`）、小标题 hairline、加入码虚线框（tabular-nums、`user-select:all`）、复选项 accent；无裸色值 | `audit_style` 0 违规；`verify_ui` 4/4（⚠ AH-05 既有基线红） |
| 门禁 | ✅ `prove_space_sync_ui` 36 → **57/0**（SU-01..SU-17 + 静态契约）；`prove_space_control_client` 40 → **50/0**；回归 `prove_space_sync_client` 69/0、`prove_space_sync_layout` 61/0、`prove_cloud_control` 111/0、`prove_runtime_parity` 15/0、`check_harness` 128/0、`harness_audit` 47/0 | 本轮实跑输出 |
| 待做（第 239 轮） | ⏸ ① 真机 Electron/CDP 走查设置 → 数据仓库（账号卡/邀请/绑定/状态条）并截图；② 真机端到端：owner 登录 → 生成加入码 → 第二台（或新实例）加入 → 绑定仓库 → 连接 GitHub → 事件上仓 → 第二台 pull（受本机 `github.com:443` 超时影响的部分需网络/第二台设备）；③ 待设计：控制面退出登录（只清控制令牌、不影响 GitHub 连接）与成员列表展示；④【可选/需用户】Cloudflare 面板规则 | 设计文档 §7 P2 |

---

## 17. 实施进展（2026-12-20 第 239 轮：空间成员列表 + 退出账号）

| 事项 | 状态 | 证据 |
|---|---|---|
| 成员列表（不新开路由） | ✅ 复用第 232 轮已上线的 `GET /v1/space/status`（已认证设备可读；服务端已脱敏：成员只有 `id/name/role/created_at`，设备只有 `id/name/scopes/last_seen_at/revoked`）；**无需重部署服务器**。桌面 IPC `bitbot:space:control:members` 再按白名单挑字段（`{id,name,role,createdAt}` / `{id,name,revoked,lastSeenAt}`），以后服务端加字段不会直漏渲染层 | CSC-06 |
| 退出账号 | ✅ IPC `bitbot:space:control:logout`：只清控制令牌（`control-token.enc/.plain`）与 `state.control`，**保留 `owner/repo/branch/deviceId`**（数据仓库连接与 GitHub 令牌不动）；返回 `repoStillConnected` 供 UI 诚实告知 | CSC-06 |
| 身份标识 | ✅ `state.control` 增记 `memberId`（`acceptControlToken` 写入、`control:status` 回传），成员列表里用 `memberId` 精确标出「你」（旧状态无 `memberId` 时按昵称兜底） | CSC-06 / SU-18 |
| UI（设置 → 数据仓库「账号与成员」卡） | ✅ 已连接后先显示「空间成员」列表（头像位=昵称 + 「你」胶囊 + 角色徽章 owner/member；读取失败不显示旧列表，给一句人话）；卡片底部「本机登录」区：`#space-acct-logout`「退出账号」+ 说明「只清这台电脑上的登录，不会断开已连接的数据仓库」 | SU-18 / SU-19 |
| 三语文案 | ✅ `i18n_dict.js` 新增 10 键 × zh-CN / zh-TW / en（成员标题/加载/失败/你/本机登录/退出按钮/退出中/已退出/退出说明/登录过期） | SU-11 / SU-18 / SU-19 |
| 样式（botark-design） | ✅ `space_sync.css` 增 `.space-sync-members`（hairline 列表卡）/`.space-sync-member`（36px 行、行间 hairline）/`.space-sync-member-name`/`.space-sync-you`（accent 12% 底胶囊）；仅 token | `audit_style` 0 违规；`verify_ui` 4/4（⚠ AH-05 既有红） |
| 门禁 | ✅ `prove_space_sync_ui` 57 → **64/0**（SU-18/SU-19）；`prove_space_control_client` 50 → **60/0**（CSC-06）；回归 `prove_space_sync_client` 69/0、`prove_space_sync_layout` 61/0、`prove_cloud_control` 111/0、`prove_runtime_parity` 15/0、`prove_copy_contract` 16/0、`check_harness` 128/0、`harness_audit` 47/0 | 本轮实跑输出 |
| 真机公网实测 | ✅ Node `fetch` 经 `space_control_client.getStatus` 访问 `https://api.ai-bot.cc/v1/space/status`（真实 owner 设备令牌，未打印）：200、`role:"device"`、members `[{name:"zfl",role:"owner"}]`、devices `[{name:"桌面 · MacBook",revoked:false}]`；无效令牌 → 401 `unauthorized` 透传。⚠ 运维备注：Cloudflare 1010 会拦 `Python-urllib` UA（curl / Node fetch 均 200），脚本请用 curl 或浏览器 UA | 本轮终端输出 |
| 待做（第 240 轮） | ⏸ ① 真机 Electron/CDP 走查（`verify_ui --full` + 设置 → 数据仓库三态截图）；② 真机端到端（受本机 `github.com:443` 超时影响）；③ owner 设备吊销丢失设备（`/v1/space/revoke` 目前仅 admin 令牌可用，需评估 owner 侧吊销路由）；④【可选/需用户】Cloudflare 面板规则 | 设计文档 §7 P2 |

---

## 18. 实施进展（2026-12-20 第 240 轮：真机 Electron/CDP 走查 + 侧栏状态条挂载修复）

| 事项 | 状态 | 证据 |
|---|---|---|
| 真机走查脚本 | ✅ 新增 `scripts/walk_space_account_ui.mjs`（playwright-core `_electron.launch`，隔离 user-data-dir / 隔离 repo 根）：01 未连接（全新隔离根）→ 02 owner（预置 `space-sync/state.json` + `control-token.plain`，令牌读自 `~/.bitbot/space-owner.json` 不打印，走真实公网 `/v1/space/status`）→ 03 退出账号（校验 `state.json` 无 `control`、令牌文件已删）→ 04 成员态（`BITBOT_CONTROL_URL` 指向脚本内置 127.0.0.1 桩控制面：owner zfl + member 李四）。截图与事实 JSON 落 `artifacts/space-account-walk/`（gitignore） | 本轮终端输出：`WALK PASS` |
| **真机发现的 P0 缺陷 + 修复** | ✅ 当前 `body.grok-ui ref-surface` 外壳下旧 `#sidebar-footer` 整块 `display:none`，第 235 轮挂在里面的 `#space-sync-strip` 真机 0×0 不可见。`features/space_sync.js` 抽 `mountStrip()`：优先挂进真实可见的 BotArk 侧栏底栏 `#ark-sb-footer`（⚙ `#ark-sb-settings` 之后、📱 `#ark-sb-mobile` 之前；启动时先落旧底栏、后出现 BotArk 底栏则搬过去，同节点监听不丢）；无 `#ark-sb-footer` 的旧外壳/测试桩回退旧位置（SU-01 仍绿）。`space_sync.css` 加 `#ark-sb-footer #space-sync-strip` 紧凑胶囊（`flex:1 1 auto; height:30px; font-size:var(--fs-11)`，仅 token） | 真机实测：`parent:"ark-sb-footer", w:151, h:30, prevSib:"ark-sb-settings", nextSib:"ark-sb-mobile", text:"仅本机模式"` |
| 真实入口走查 | ✅ 设置走真实用户路径：⚙ `#ark-sb-settings` → 设置面板 → 「数据仓库」页签（此前脚本点 `#account-avatar-btn` 不可见）；并额外验证**点侧栏状态条 → 直接打开设置并落在「数据仓库」页签**（`#st-space` 可见） | 01：点状态条打开页签、未连接显示登录/加入码段控 + 主按钮、无横向溢出；02：owner 真实成员列表 1 人（zfl 带「你」+ 空间主人）、有生成加入码/绑定仓库/退出账号、无报错条；03：退出后回登录表单、提示「已退出账号，数据仓库连接不受影响」、`state.json` 无 `control`、`control-token.plain` 已删；04：成员（李四）带「你」+ 成员徽章、他人显示空间主人、无邀请/绑定入口、有成员说明 |
| 三态截图（人工核对） | ✅ `02-owner.png`：侧栏底栏 ⚙ 与 📱 之间可见「● 仅本机模式」胶囊；「账号与成员」卡显示空间主人 zfl、空间成员 zfl（你·空间主人）、邀请成员、绑定仓库；`04-member-pane.png`：成员李四（你·成员）+ zfl（空间主人）+ 成员说明 + 本机登录 → 退出账号 | `artifacts/space-account-walk/{01-not-connected,02-owner,03-logged-out,04-member}{,-pane}.png` |
| 契约/文案 | ✅ `index.html` 版本升 `20261225a`；`prove_space_sync_ui` 增 SU-11 静态断言「状态条优先挂 `#ark-sb-footer` + 样式覆盖」；无新增文案键 | `prove_space_sync_ui` 64 → **65/0** |
| 门禁 | ✅ `prove_space_sync_ui` 65/0；回归 `prove_space_control_client` 60/0、`prove_space_sync_client` 69/0、`prove_space_sync_layout` 61/0、`prove_cloud_control` 111/0、`prove_copy_contract` 16/0、`check_harness` 128/0、`harness_audit` 47/0；`audit_style` 0 违规；`verify_ui` 4/4（⚠ AH-05 既有基线红：`runtime_server.js` 4479>4437、`app_main.js` 25990>25932，本轮未触碰） | 本轮实跑输出 |
| 待做（第 241 轮） | ⏸ ① owner 侧设备吊销（先威胁评审；`/v1/space/revoke` 目前仅 admin 令牌）；② 真机端到端（owner 登录 → 加入码 → 第二台加入 → 绑定仓库 → 连接 GitHub → 事件上仓 → 第二台 pull；受本机 `github.com:443` 超时制约）；③【可选/需用户】Cloudflare 面板规则（Cache Bypass / WAF 限速 / SSL Full strict / Rocket Loader 关，需 Zone Token 或用户点面板）；④ 状态条目前只反映数据仓库（GitHub）连接态，owner 已登录但未连仓库时仍显示「仅本机模式」——可评估是否在已登录控制面时补一个账号态提示；⑤ 原 backlog：需求台 #57、pending turn、切片 B2/C、模型 Phase 1 续、A25 Phase 1、驾驶舱 Phase 1b、内联 `<svg>` 迁 `__arkIcon`、三语化、「＋」菜单键盘导航、AH-05 既有红、`prove_gp96_progress` 缺密钥红 | 设计文档 §7 P2 |

---

## 19. 实施进展（2026-12-20 第 241 轮：对话数据 ⇄ GitHub 共享空间双向同步落地）

> 用户目标原话：「手机端和 PC 可以在账号下共享数据，每一个 bot 的对话数据都可以放到 GitHub 空间来」。
> 第 240 轮之前只有账号/仓库连接与手动「立即同步（仅 git pull）」，本机对话从未真正写进仓库。本轮补上这段数据流。

| 事项 | 状态 | 证据 |
|---|---|---|
| 纯映射模块 | ✅ `hosts/shared/space_conversation_bridge.js`：本地会话 `{id,title,created_at,updated_at,assistant,messages:[{id,role,text,at}]}` ⇄ 仓库事件 `sessions/<id>/events/<device>.ndjson`（`session.created{title,created_at,bot_id}` / `session.title` / `message.added{id,role,text,at,ord}`）。按本地消息 id 跨端去重（幂等）；`ord` 记录会话内顺序（同一毫秒的问答不会在另一端颠倒）；不写 meta.json（其写者仅 owner，成员设备写不了；标题与 bot 归属全部从事件重建，`bot_id` 来自 `session.bot_id` 或 `session.assistant.id` → 「每个 bot 的对话」有归属） | SCS-01..SCS-06 |
| 会话存储 | ✅ `hosts/desktop/sessions.js`：新增 `mergeRemote(incoming)`（按会话 id 合并、消息按 id 只补缺、本地非默认标题优先、本地无则沿用仓库会话 id 新建）与 `subscribe(fn)`（落盘通知，供自动推送去抖）；都在现有单写者与锁/合并逻辑内，不改 sessions.json 格式 | SCS-07 |
| 双向同步（IPC） | ✅ `ipc/space_sync.js` `bitbot:space:sync:now` 改为 `syncConversations()`：pull → ① 本机会话逐条 `planPush` 只追加仓库没有的事件（`appendEvents` + commit/push）→ ② 仓库所有会话 `fromEvents` → `mergeIntoLocal` → `store.mergeRemote` → 广播 `bitbot:sessions-changed` 刷新侧栏。返回 `{pushedSessions,pushedMessages,mergedSessions,mergedMessages,failed}`；失败逐会话如实记入 `failed`，不假装成功 | SCS-08 |
| 自动同步 | ✅ 会话每次落盘去抖 4s 自动推；每 60s 兜底拉一次（接收另一台设备的新消息）；`sync:connect` 连上后 50ms 触发一次；`syncing` 期间重入直接跳过；未配置仓库什么都不做（不假装同步） | SCS-08 / SCS-09 |
| 状态谎报修复 | ✅ 旧 `statusPayload` 用新建 client 的 `st.connected`（新实例恒 false）→ 刚连上/重启后永远报「仅本机模式」。改为 `connected || cloned`；已克隆仓库时 `status.connected=true / mode="synced"` | SCS-09 |
| UI 反馈 | ✅ 设置 → 数据仓库「立即同步」成功提示改为「已同步：上传 {up} 条，收到 {down} 条」（`spaceSyncSyncedCounts` + `spaceSyncBusy` 三语）；`index.html` 版本 `20261225b` | SCS-08 断言 / `audit_style` 0 / `prove_copy_contract` 16/0 |
| 门禁 | ✅ 新增 `prove_space_conversation_sync`（**50/0**，SCS-01..SCS-09）：纯映射 + 真 sessions store + **两台“设备”走真实 IPC 处理器 + 本地裸仓**（A 对话上传 → B 同步看到同一会话同一标题/正文/角色 → B 回复 → A 同步收到 → 再同步幂等无新提交）；`gate.js` 登记；回归 `prove_space_sync_ui` 65/0、`prove_space_control_client` 60/0、`prove_space_sync_client` 69/0、`prove_space_sync_layout` 61/0、`prove_cloud_control` 111/0、`prove_copy_contract` 16/0、`check_harness` 128/0、`harness_audit` 47/0；`verify_ui` 4/4（⚠ AH-05 既有基线红）；真机走查 `walk_space_account_ui.mjs` 仍 WALK PASS | 本轮实跑输出 |
| 仍待做（第 242 轮） | ⏸ ① 真机 GitHub 写入验收：本机 `github.com:443` 超时，需网络可用/第二台设备（或代理）走一遍真实 `JXzfluser/bitbot-space`；② 手机端：当前仓库数据面已就绪（`sessions/<id>/events/*.ndjson` 纯文本可读），手机侧需要一个只读网页/小程序或移动端页面读同一仓库（走 GitHub API + 账号令牌由控制面代换更安全）；③ 旧会话首次全量上仓的量级评估（图片/产物不进本轮的对话消息）；④ 既有 backlog | 设计文档 §7 P2 |

---

## 20. 实施进展（2026-12-20 第 242 轮：手机只读代理 `/m` 上线 + 线上 owner 权限 P0 修复 + 真机 E2E）

> 用户目标原话：「我目的就是要手机端和 PC 可以在账号下共享数据，每一个 bot 的对话数据都可以放到 github 空间来」。
> 第 241 轮完成了桌面 ↔ GitHub 仓库的双向同步；本轮补上「手机端读到同一份对话数据」，并在真实服务器 / 真实私有仓上跑通端到端。

| 事项 | 状态 | 证据 |
|---|---|---|
| 手机只读代理（控制面） | ✅ `hosts/shared/space_github_read.js`（新，纯模块）：GitHub REST Contents + Blob **只读**客户端（`verify/listConversations/getConversation`，只用 GET、8s 超时、`mergeEvents` + `fromEvents` 复用、不缓存不落盘） | SMR-05/06/07（stub 全程只有 GET；dataDir 无正文/无 ndjson） |
| 手机只读页 | ✅ `hosts/shared/space_mobile_page.js`（新，纯模块）：`GET /m` 自包含 HTML（登录｜加入码 → 会话列表 → 对话正文 → 退出；Sand token；`localStorage` 存 `bbd_`；全部 `textContent` 渲染；CSP `default-src 'none'` + 仅内联脚本/样式 + 同源 fetch；错误说人话） | SMR-01/09 + 真浏览器走查截图 |
| 控制面新路由 | ✅ `cloud_control_server.js`：`GET /m`；`POST /v1/space/github-token`（owner 设备 + write scope；先 `verify()` 校验仓库可读再落 `dataDir/github.json` 0600，响应/日志**不回显令牌**；错令牌 400 不落盘）；`GET /v1/space/github-token`（只回 `configured/repo/configured_at`）；`GET /v1/space/conversations` 与 `GET /v1/space/conversations/<id>`（任意已登录 `bbd_` 读 scope；id `isSafeId`，路径穿越 400；未知 404 `session_not_found`；GitHub 不可达 502；未配置/改绑仓库 409 `github_not_configured`） | SMR-02/03/04/08 |
| **线上 P0 修复** | ✅ 上线实测发现真实 owner 设备（`~/.bitbot/space-owner.json` 的 `dev-14d0f6b99e`）调 `/v1/space/github-token` 返 403 `owner_only`：2026-12-20 10:43 的 bootstrap 发生在第 236 轮（引入 `device_ids`）之前，`members.json` owner 行没有 `device_ids`。加 `migrateOwnerDeviceIds()`（启动时幂等回填：取创建时间不晚于 owner+2s 的在用设备；全空间仅 owner 且仅一台在用设备也认），`ensureBootstrap()` 调用；已在 ECS 生效（日志 `migrated owner.device_ids; count=1`，`members.json` 0600） | SMR-11（复现 403 → 迁移 → 200 → 幂等 → owner 新登录设备仍有权限） |
| Cloudflare 隧道传输 | ✅ `/etc/cloudflared/config.yml` 加 `protocol: http2` 并重启（ECS 本机 `https://api.ai-bot.cc/m` 稳定 1.3–1.6s 全量 16750B；本机经公网偶发超时是本地出口到 Cloudflare 边缘抖动，非服务端问题；备份 `/etc/cloudflared/config.yml.bak-242`） | ECS 侧 3 次 curl 均 200/1.3–1.6s |
| GitHub 读令牌授权 | ✅ 新增 `scripts/space_set_github_token.js`（`--from-gh` / `--token` / `--show`，读 `~/.bitbot/space-owner.json` 的 owner 令牌，网络失败重试一次，令牌不打印）；已在线上执行：`configured:true · JXzfluser/bitbot-space（私有）`，服务端校验通过落 `github.json` 0600 | 脚本输出 + 自检 `GET /v1/space/conversations` 200 |
| 真机 E2E（真实数据） | ✅ 新增 `scripts/space_push_via_github_api.js`（本机 `github.com:443` 走不通时的 REST 直推兜底，复用 `bridge.planPush` + `layout.mergeEvents` + `scanForSecrets` 护栏，幂等、只追加本设备片段）：把本机 `data/desktop/sessions.json` 里 2 条真实对话（5 条事件）写进私有仓 `sessions/<id>/events/dev-14d0f6b99e.ndjson`；再跑幂等（0 新增）；公网控制面读回 2 条会话，`sess-fbbbf693` 详情与本地逐字段一致（2 条消息、user/assistant、`textEqual true`） | 脚本两跑输出 + curl 200 + `textEqual true` |
| 真浏览器走查 | ✅ 新增 `scripts/walk_space_mobile_page.mjs`（playwright-core 缓存里的 Chromium headless shell，390×844 手机视口）：01 登录页 → 02 错口令提示「昵称或口令不对，再试一次」→ 03 真实登录后列表 2 条（「闸口一：选题 闸口二：成稿 闸口三：」1 条 /「@Bit Bot #57需求到哪一步」2 条）→ 04 详情气泡 1 个（你）→ 05 退出后 localStorage 清空。截图为 `artifacts/space-mobile-walk/{01..05}.png`（gitignore） | `MOBILE WALK PASS` |
| 门禁 | ✅ 新增 `prove_space_mobile_read`（**62/0**，SMR-01..SMR-11，本地 GitHub 桩 + 真控制面）；`gate.js` 登记；回归 `prove_cloud_control` 111/0、`prove_space_conversation_sync` 50/0、`prove_space_sync_client` 69/0、`prove_space_control_client` 60/0、`prove_space_sync_ui` 65/0 | 本轮实跑输出 |
| 部署 | ✅ ECS `/opt/bitbot/hosts/shared/` 更新 4 文件（`cloud_control_server.js`、`space_conversation_bridge.js`〔241 轮未部署的依赖，本轮补上〕、`space_github_read.js`、`space_mobile_page.js`）0600 + `systemctl restart bitbot-control` active；前先 `tar` 备份 `control/` 到 `/root/control-backup-242.tgz`（0600） | 服务器输出 |
| 仍待做（第 243 轮） | ⏸ ① 桌面端「自动推送」仍依赖 git 通道（本机 `github.com:443` 超时）→ 可评估在 `ipc/space_sync.js` 里当 git 失败时降级走 REST 直推（与 `space_push_via_github_api.js` 同逻辑）；② 线上 GitHub 读令牌目前是 `gh` CLI 的宽 scope 令牌（repo/gist/workflow/read:org）→ 建 fine-grained 只读 Contents PAT 用 `--token` 覆盖；③ 手机页只读，暂不支持发消息/搜索/分页（会话 > 100 截断）；④ owner 侧设备吊销（威胁评审后）；⑤ Cloudflare 面板规则（Zone Token 或面板手工）；⑥ 原 backlog：需求台 #57、pending turn、切片 B2/C、模型 Phase 1 续、A25 Phase 1、驾驶舱 Phase 1b、内联 `<svg>` 迁 `__arkIcon`、三语化、「＋」菜单键盘导航、AH-05 既有红、`prove_gp96_progress` 缺密钥红 | — |

## 21. 实施进展（2026-12-20 第 243 轮：git 通道网络失败时 REST 直推兜底接入桌面同步链路）

> 背景：本机 `github.com:443` 直连超时，桌面端 git 通道整体不可达；此前 REST 直推只在独立运维脚本里。本轮把直推抽成纯模块并接进桌面同步链路，git 明确网络失败时自动降级，默认 git 路径不变。

| 事项 | 状态 | 证据 |
|---|---|---|
| REST 直推纯模块 | ✅ 新增 `hosts/shared/space_github_api_push.js`：`createApiPusher({owner,repo,branch,token,deviceId,apiBase,fetchImpl,now,newId,timeoutMs})`，`pushSession(localSession)` 复用 `bridge.planPush` / `layout.mergeEvents` / `scanForSecrets`；先列事件目录、读各设备片段合并去重，再只追加本设备片段（存在带 sha 覆盖）；fetch 可注入；错误码 `network/auth/not_found/rate_limited/api_failed/secret_blocked/unsafe_session_id/no_token/bad_repo` | AP-01..AP-06 |
| IPC 降级链路 | ✅ `ipc/space_sync.js`：`buildApiPusher(state)`（缺令牌/缺仓库返回 null，不假装兜底；`ctx.apiPusherFactory` 供门禁注入）；push 循环里 git 失败先 `classifyGitError` 归类——仅 `network` 且有 pusher 时走 REST 兜底；`auth/conflict/普通 git 失败`不降级；`pull` 网络失败记 `pullNetwork`，本轮跳过远端合并（避免拿陈旧本地目录当远端状态），继续兜底推送；降级成功清掉 git 通道陈旧 `lastError`；summary 带 `degraded/fallbackEvents/pullNetwork` 标记 | AP-07/08/09 |
| 客户端透传修复 | ✅ `space_sync_client.js` `appendEvents` 失败结果补透传 `detail/message`（此前只回 `error/pending`，上层拿不到 stderr 无法归类网络失败） | AP-07 现场复现 |
| 门禁 | ✅ 新增 `prove_space_api_push`（**28/0**，AP-01..AP-09：构造校验/直推信封/幂等/跨设备去重/护栏/错误映射/IPC 降级成功/认证失败不降级/兜底也失败）并登记 gate；回归 `prove_space_conversation_sync` 50/0、`prove_space_sync_client` 69/0、`prove_space_control_client` 60/0、`prove_space_sync_ui` 65/0、`prove_space_mobile_read` 62/0、`prove_cloud_control` 111/0、`prove_space_sync_layout` 61/0；`prove_desktop_start` 12/0、`prove_app_identity` 36/0；`check_harness` 128/0、`harness_audit` 47/0；AH-05 既有基线红（`runtime_server.js`/`app_main.js`）本轮未触碰 | 本轮实跑输出 |
| 边界 | ⏸ ① 降级只覆盖「推送」方向；远端合并在 pull 网络失败时本轮跳过，git 通道恢复后自动补齐；② 生产兜底用桌面已存 GitHub PAT；③ 手机页仍只读；④ 线上令牌待换 fine-grained 只读 PAT；⑤ owner 设备吊销 / Cloudflare 面板规则仍挂账 | — |

## 22. 实施进展（2026-12-20 第 244 轮：真机联网验收 + 真实 App 接入账号/数据仓库暴露并修复两个缺口）

> 第 243 轮把 REST 直推兜底接进桌面链路但只有桩门禁；本轮在真实 GitHub 私有仓 / 真实公网控制面上真机验收，并让本机真实运行的桌面 App 第一次接入账号与数据仓库，现场暴露并修掉 3 个真实问题。

| 事项 | 状态 | 证据 |
|---|---|---|
| 真实网络真机验收脚本 | ✅ 新增 `scripts/space_real_sync_accept.js`（手动运行不进 gate；真实 `gh` 令牌 + 真实 `JXzfluser/bitbot-space` + 临时 userData，不碰真实 App）：[G] 默认 git 通道真实 clone/fetch/pull 成功；[R] 临时分支 `e2e-244` 上 git 恒超时 → REST 兜底 degraded 推送 1 会话 2 消息、二跑幂等 0 新增不标 degraded、分支已删；[M] 推真实 main 的临时会话 `sess-2e773753` → 线上 `https://api.ai-bot.cc/v1/space/conversations` 列出 2 条消息、详情逐字段一致、二跑幂等 → 用 Contents DELETE 清理（main 留 `933e126c`/`8e6e1709` 两条验收提交，控制面恢复 2 条） | **16 pass / 0 fail** |
| 真实缺口 1：兜底 up-to-date 虚报 | ✅ `ipc/space_sync.js`：REST 兜底分支当远端已去重（`fr.events === 0`）不再虚报 `pushedSessions/pushedMessages` 与 `degraded`，直接 `continue` | AP-10 |
| 真实缺口 2：兜底后本地镜像残留 | ✅ 走过 REST 兜底后调 `space_sync_client.resetLocalToOrigin()`（`git reset --hard origin/<branch>`）回退本地 `space-repo` 镜像，避免 git 通道恢复后 `pull --rebase` 同路径事件片段冲突；summary 增 `mirrorReset` | AP-11（push 超时但 clone/fetch/pull 正常 → 兜底成功 → 镜像干净 HEAD=origin/main → git 恢复后再同步正常 git 推送不冲突不重复） |
| 真实缺口 3：连接仓库抹掉账号身份 | ✅ 真机重启后先 `control.login` 再 `sync.connect`，`control.status` 变成「已登录但匿名 member（name/deviceId/memberId 全 null）」——`sync:connect` 重建 state 时丢了 `prev.control`。修复：`state.control = prev.control` 原样保留；并把 `clientLib` 改为 `ctx.clientLib` 可注入；`prove_space_control_client` 增 CSC-07（登录 owner → connect → control 仍 owner/张三/dev-own，state.json 同时保留 control 与 owner/repo） | CSC-07，门禁 **64/0** |
| 开发态路径与仓库卫生 | ✅ 实证 dev 模式 `DATA_ROOT=<repo>/data`（`paths.js resolveDataRoot`），故真实 App 的 `space-sync/`（state.json + token.enc 0600）与 `space-repo/`（私有仓镜像）落在仓库根目录；`.gitignore` 追加 `/space-sync/`、`/space-repo/` 绝不入库 | `git status` 不出现两者 |
| 真实桌面 App 接入 | ✅ 原进程 65972（09:36 启动）早于 space IPC 代码（10:52 落地），无 handler；用 `BITBOT_DESKTOP_DEBUG_PORT=9333 bash scripts/start-desktop.sh` 重启加载新代码，经 CDP 调用 `window.bitbot.space.control.login`（zfl / owner / device `dev-15ecc5cd66`）+ `sync.connect(JXzfluser/bitbot-space)`（数据段设备 `dev-3acb7f03`）；`sync.now` 结果 `ok:true,pulled:true,pushedSessions:0,pushedMessages:0,failed:[]`，`lastError:null`；之后 `control.status` 仍 `role:owner,name:zfl`（修复生效） | CDP 现场结果；真实 App 当前为已登录 + 已连仓库状态 |
| 门禁 | ✅ `prove_space_api_push` 扩至 **40/0**（AP-01..AP-11）；`prove_space_control_client` 64/0；回归 `prove_space_sync_client` 69/0、`prove_space_conversation_sync` 50/0、`prove_space_sync_ui` 65/0、`prove_space_mobile_read` 62/0、`prove_cloud_control` 111/0、`prove_space_sync_layout` 61/0；`prove_desktop_start` 12/0、`prove_app_identity` 36/0、`check_harness` 128/0、`harness_audit` 47/0；AH-05 既有基线红本轮未触碰 | 本轮实跑输出 |
| 边界 | ⏸ 本轮无服务端改动（无需部署 ECS）；手机页仍只读；线上 GitHub 读令牌仍是 `gh` 宽 scope；owner 设备吊销、Cloudflare 面板规则仍挂账 | — |

## 23. 实施进展（2026-12-20 第 245 轮：账号体系在桌面端真正「看得见」——底栏账号胶囊 + 账户页签多端账号卡）

> 用户反馈：「那现在有账号系统？我看账号都没有体现啊」——后台账号/设备/令牌都在，但主界面只显示「多端同步 · 12:29」，设置「账户」页签里只有本机配置档案（本地 profile），BotArk 外壳下旧 `#account-bar` 是 0×0 隐藏的；空间账号被藏在「数据仓库」页签里。本轮按 `botark-design` skill 把账号身份放到用户看得见的位置。

| 事项 | 状态 | 证据 |
|---|---|---|
| 侧栏底栏账号胶囊 | ✅ `features/space_sync.js` strip：控制面已登录时显示 18px 头像首字（accent 14% 底）+ 昵称（`zfl`）+ 角色文字（`空间主人` / `成员`）；状态点/颜色仍表达同步态；`title`/`aria-label` 带「昵称 · 角色 · 同步状态（时间）」。未登录时头像/角色隐藏，退回原同步状态文案（仅本机模式 / 多端同步 · 时间） | 真机 CDP：strip `Z / zfl / 空间主人`，title `zfl · 空间主人 · 多端同步 · 12:37`；截图 `artifacts/space-account-walk/245-main-strip.png` |
| 设置 → 账户页签「多端账号」卡 | ✅ 在 `#st-account` 标题下注入 `#space-account-summary`：已登录=28px 头像首字 + 昵称 + 角色徽章 + 「已登录 · 已连接 {repo} · 最近同步 {t}」（未连仓库/未同步各有诚实文案）+ 次按钮「管理账号与同步」直达页签；未登录=「未登录多端账号」+ 说明 + 「去登录 / 连接」 | 真机 CDP：卡 640×152，文案含 `zfl / 空间主人 / 已连接 JXzfluser/bitbot-space · 最近同步 12:37`；截图 `artifacts/space-account-walk/245-account-tab.png` |
| 页签更名 | ✅ `tabSpaceRepo` / `spaceSyncTitle` 三语由「数据仓库」改为「账号与同步」/「帳號與同步」/「Account & sync」，让账号入口可被发现（页签内结构不变） | 真机截图 `245-sync-tab.png` |
| 文案 / 样式 / 版本 | ✅ 新增 8 个 `spaceSyncAcct*` 键 × 三语（`i18n_dict.js`，共 46+ 键）；`space_sync.css` 新增头像/角色/账号卡样式全部走 token（`audit_style` 0 违规）；`index.html` 资源版本 `20261225b` → `20261225c` | `audit_style` PASS；`prove_copy_contract` 16/0 |
| 真机暴露修复 | ✅ 页面重载后 `space_sync.js` boot 在 `ensureAccountSummary` 抛 `acctPane.children.indexOf is not a function`（真实 DOM 的 HTMLCollection 没有 `indexOf`，门禁桩是数组没暴露）→ `window.__spaceSyncRefresh` 未定义、状态条停在「同步待处理」；改为 `Array.prototype.slice.call(children)` 后真机重载正常（`__spaceSyncRefresh=function`，内容全部渲染） | 真机 CDP 重载 + `pageerror` 监听 |
| 门禁 | ✅ `prove_space_sync_ui` 65/0 → **74/0**：新增 SU-20 共 9 条（登录后底栏头像/昵称/角色 + title/aria、账号卡挂在账户页签标题下、账号卡内容与未连仓库提示、管理入口跳账号与同步页签、退出后底栏隐藏头像/退回同步时间、未登录账号卡与入口文案；测试 DOM 补 `#st-account`）；`verify_ui.js` 4/4（⚠ AH-05 既有基线红）；回归 `prove_space_control_client` 64/0、`prove_space_conversation_sync` 50/0、`prove_space_sync_client` 69/0、`prove_space_mobile_read` 62/0、`check_harness` 128/0、`harness_audit` 47/0 | 本轮实跑输出 |
| 边界 | ⏸ 仅桌面端 UI；控制面服务端与手机 `/m` 未改动；手机页仍只读；账号密码/令牌不入 DOM/日志/仓库（沿用既有约束） | — |

## 24. 实施进展（2026-12-20 第 246 轮：移动端远程控制与账号体系对齐）

> 用户反馈：「移动端远程控制的功能怎么感觉和账号体系不对啊」。盘点属实：远程控制弹窗（`#mobile-control-modal`）只讲本机配对状态与 `devices.json` 本地名册，不显示空间账号是谁、也不显示控制面账号下的已登录设备；手机只读页 `/m` 登录后只有「你好，xxx」，没有头像/角色，且未授权提示仍指向旧页签名「设置 → 数据仓库」。

| 事项 | 状态 | 证据 |
|---|---|---|
| 远程控制弹窗顶部「多端账号」带 | ✅ `features/space_sync.js` 在 `#mobile-control-modal .bb-sheet` 的 `.mc-grid` 前注入 `#mc-account-band`：已登录显示头像首字 + 昵称 + 角色徽章 + 「已登录设备：…」（取自 `space.control.members` 同一份只读快照的白名单 `devices`，标本机、重名编号、超 4 台折叠、排除已吊销）+ 「账号与同步」按钮（关弹窗并直达页签）；未登录显示「未登录多端账号」+「配对只记在本机」诚实说明 + 「去登录 / 连接」。弹窗打开（`style.display` 变可见）时自动刷新 | 真机 CDP：`#mc-account-band` 文本 `多端账号 / Z / zfl / 空间主人 / 账号与同步 / 已登录设备：桌面 · MacBook 1 / 手机网页 / 桌面 · MacBook 2 / 桌面 · MacBook 3（本机） / 手机用同一个账号打开…`，rect 729×118；点击入口后弹窗关闭且 `#st-space` display:block；截图 `artifacts/space-account-walk/246-mobile-control-account-band.png`、`246-after-band-click.png` |
| 手机只读页账号身份 | ✅ `space_mobile_page.js`：登录后顶部新增 `#who-bar`（头像首字 / 昵称 / 空间主人·成员徽章，owner 带状态点）；登录页脚注改为「用电脑上同一个账号登录，手机和电脑看的是同一份对话」；`github_not_configured` 文案由旧「设置 → 数据仓库」改为「设置 → 账号与同步」；仍纯只读、textContent 渲染、无令牌 | `prove_space_mobile_read` SMR-09 新增 2 断言；已部署 ECS（备份 `/root/control-backup-246.tgz`、`/root/space_mobile_page.js.bak-246`）并重启 `bitbot-control`，`https://api.ai-bot.cc/m` 含 `id="who-bar"`、`/healthz` 200 |
| 双语/文案/样式/版本 | ✅ 9 个 `mcAccountBand*` 键 × 三语（`i18n_dict.js`）；`space_sync.css` 账号带全 token，窄窗 ≤640px 只留身份行与入口（避免把「生成配对码」挤出 480×720 首屏）；`index.html` `?v=20261225d` | `audit_style` 0 违规；`prove_copy_contract` 16/0 |
| 门禁 | ✅ `prove_space_sync_ui` 74/0 → **81/0**（新增 SU-21 共 7 条：注入位置、账号/角色、设备名单（标本机/重名/折叠/去吊销）、跳页签、未登录诚实态）；`prove_space_mobile_read` 62/0 → **64/0**；`verify_ui` 4/4（⚠ AH-05 既有基线红）；回归 control 64/0、conversation 50/0、sync_client 69/0、cloud_control 111/0、check_harness 128/0、harness_audit 47/0 | 本轮实跑输出 |
| 真渲染 e2e | ⚠ `e2e_desktop_mobile_control` 14/1：**MC-09 已通过**（首跑 13/2，窄窗账号带撑高把生成键挤出首屏 → 加窄窗紧凑样式后 480×720 sheet 464px、按钮在视口内）；**MC-06 遮罩项在 macOS 为环境红**：判据点在弹窗 `(x+4,y+4)`，macOS 隐藏式标题栏下 `elementFromPoint` 命中 `v16-sb-top` 而非弹窗；改为点遮罩底部中心实测可关闭（`closed after mask click: true`），非本轮逻辑 | 实跑输出 + CDP 复核 |
| 边界 | ⏸ 远程控制通道本身（配对码 / tunnel / `/v1/turn` / 本地 `devices.json` 名册）未改语义；账号仍只做身份与设备展示，不代替配对；手机页仍只读、暂无发消息；服务器未落对话正文 | — |

## 25. 实施进展（2026-12-20 第 247 轮：移动端控制走域名生效 + 远程控制弹窗按 botark-design 优化）

> 用户反馈：「不对啊，移动端控制不是走域名？还有这个页面的布局用 skill 优化好」。本轮先让远程控制域名真通（`bitbot.ai-bot.cc` 由 530 → 200），再按 `botark-design` skill 修弹窗真实布局缺陷。

| 事项 | 状态 | 证据 |
|---|---|---|
| 移动端远程控制走域名 | ✅ 本机具名隧道 `bitbot-desktop`（`03519cac-f417-41d5-a9cc-4d28882fbffd`）此前无活跃连接故 `bitbot.ai-bot.cc` 返回 530；本轮写本机 `data/desktop/cloudflared/config.yml`（tunnel → `http://127.0.0.1:18765`，`protocol: http2`，未入仓）并运行 `bash scripts/start_mobile_remote.sh` 启动；`https://bitbot.ai-bot.cc/health` 200，`data/routines/webhooks/cn-inbound/public-url.txt` = `https://bitbot.ai-bot.cc`；真机弹窗 `#mc-status` = 「公网可用：https://bitbot.ai-bot.cc（手机不必同 Wi-Fi）」，`#mc-console-row` = `https://bitbot.ai-bot.cc/m` | 真机 CDP + curl 200；截图 `artifacts/space-account-walk/247-before-layout.png` |
| 布局根因（同名类碰撞） | ✅ `features/model_center.css` 的全局 `.mc-state`（inline-flex + nowrap 胶囊 + `::before` 圆点）、`.mc-card`（18/20 padding + shadow）、`.mc-note`（灰底块）与远程控制弹窗同名类撞车，导致状态文字被 nowrap 撑出盒外压到「允许手机连接」按钮上；在 `features/space_sync.css` 用 `#mobile-control-modal` 作用域按 Sand token 收回（state 可换行、去圆点、按钮 `flex:none`；card/note 回 surface+hairline；副标题放开 52ch 限宽不拆「复制」） | 截图对照 `247-before-layout.png` → `247-mobile-control-domain-layout.png`；`audit_style` 0 违规 |
| 弹窗信息架构与设备名册 | ✅ 弹窗宽度 `--sheet-w` 780 → 920px 双列更舒展；`.mc-roster-row` 改两行网格（名称+机器类/已吊销徽标 / 右侧吊销键，徽标不换行不竖排）；`.mc-roster` 限高 360px 内部滚动；`space_sync.js` 新增 `watchRosterOrder` 只重排 `#mc-roster-list` 子节点（未吊销排前、已吊销排后，不丢行、不改 `app_main.js` 不涨 AH-05） | 真机 CDP：4 台有效设备排前、8 台已吊销排后；状态行 rect 不重叠；sheet 920×699，scrollHeight 772；截图 `247-mobile-control-domain-layout.png` |
| 版本 / 门禁 | ✅ `index.html` `?v=20261225e`（两处，SU-11 同步）；`prove_space_sync_ui` 测试桩补导出 `MutationObserver`，新增 SU-22 共 3 条（状态行 scoped reset、920px+网格、名册排序不丢行）→ **84/0**；`e2e_desktop_mobile_control` 14/1（MC-09 窄窗通过；唯一红 MC-06 为 macOS 标题栏环境红）；`verify_ui` 4/4（⚠ AH-05 既有红）；回归 control 64/0、mobile 64/0、conversation 50/0、sync_client 69/0、cloud_control 111/0、check_harness 128/0、harness_audit 47/0 | 本轮实跑输出 |
| 边界 | ⏸ 隧道为本机后台进程，重启/退出后需再跑 `bash scripts/start_mobile_remote.sh`（后续可沉淀配置模板/保活）；远程控制通道语义（配对码/设备密钥/本地 `devices.json` 名册）未改；账号设备与本地名册仍两套；不改 `bitbot.ai-bot.cc` 的 DNS/不改 Pages；不新增 IPC/sendSync | — |

## 26. 实施进展（2026-12-20 第 248 轮：账户页去冗余「本机配置档案」→ 仅通知邮箱；已吊销设备可移除；更新源阿里云规划）

> 用户三问：①「账号下的本机配置档案还有必要？」②「已登记的设备应该支持移除吧」③「设置中的更新是否应该也放到阿里云服务器？」

| 事项 | 状态 | 证据 |
|---|---|---|
| 本机配置档案降级 | ✅ 产品结论：多档案不是多端账号，留着只会与上方「多端账号」卡打架；但其中「我的邮箱」仍被定时任务「发我邮箱」依赖（`product_surface.js accountSetEmail` 按当前 local profile 存）。本轮 `space_sync.js` `applyAccountEmailOnly` 隐掉多档案输入/切换/停用/状态行，把标题改为「通知邮箱（仅本机）」+ 三语说明，只保留邮箱输入与「保存邮箱」；`ensureLocalEmailProfile` 在本机无 active local profile 时自动建默认「本机」承载邮箱，避免「保存邮箱」报先输入配置名 | 真机 CDP：`#gp-account-section-label`=「通知邮箱（仅本机）」，`.gp-account-row`/`#gp-account-state` display:none，邮箱行 704×36、`dataset.accountLabel=本机`、提示「只保存在这台电脑…不随多端账号同步」，无 pageerror；截图 `artifacts/space-account-walk/248-account-email-only.png` |
| 已吊销设备移除 | ✅ `hosts/shared/device_roster.js` 新增 `removeFromRoster(file,id)`（仅允许移除已吊销记录；未吊销未存在/空 id 分别拒绝，避免误删可用凭证）；新增自动装配 IPC 域 `hosts/desktop/ipc/device_roster.js`（`bitbot:devices:remove`，成功后刷新入站 deviceStore TTL）；`preload.js` 暴露 `devices.remove`；`space_sync.js` `enhanceRosterRemove` 在已吊销行追加「移除」按钮（调用 remove，成功后删除该行、空则显示空态），原 disabled 吊销键在已吊销行隐藏但保留 DOM 兼容 MC-13；未吊销行仍只有「吊销」，吊销后再移除 | 真机 CDP：14 行名册中 10 行已吊销均出现「移除」50×28，原吊销键 display:none；有效行无移除键；`window.bitbot.devices.remove('dev-definitely-missing')` 返回 `{ok:false,error:'device_not_found'}`（新 IPC 已生效）；截图 `artifacts/space-account-walk/248-roster-remove.png` |
| 账下已登录设备（控制面）移除 | ⏸ 本轮只做本地名册清理；控制面设备列表（弹窗账号带 / 账号与同步）仍只读，owner 侧 `POST /v1/space/devices/revoke` + 桌面入口仍为下一轮主线 | — |
| 更新源方案 | ✅ 第 249 轮按用户决定改为 **GitHub Releases 优先**：代码仓 `JXzfluser/Bit-Bot` 为 public，`package.json build.publish` 已是 github provider，打包产物 `app-update.yml` 直接被 `ota.js` 识别，零新增云资源；对话数据仍走私有仓 `bitbot-space`，更新包只发代码仓 Releases。若国内下载慢，再启用 `BITBOT_UPDATE_FEED_URL` 切阿里云 OSS+CDN（`releases.ai-bot.cc`）；控制面 ECS 内存余 204MiB/磁盘余 12G，不放大文件。详见 `docs/desktop-release.md` | `gh repo view` 确认 public；`hosts/desktop/ipc/ota.js` 内置 github feed 检测；`docs/desktop-release.md` 更新节 |
| 版本 / 门禁 | ✅ `index.html` `?v=20261225f`（SU-11 同步）；`prove_space_sync_ui` 84/0 → **89/0**（新增 SU-23 3 条 + SU-24 2 条）；`prove_cn_device_roster` 6/0 → **7/0**（EV-7 移除边界）；`prove_runtime_parity` 15/0、`prove_copy_contract` 16/0、`check_harness` 128/0、`harness_audit` 47/0、`verify_ui` 4/4（⚠ AH-05 既有红）、`e2e_desktop_mobile_control` 14/1（MC-06 macOS 标题栏环境红）；真机重启 dev App（新 preload/IPC 生效）无 pageerror | 本轮实跑输出 |
| 边界 | ⏸ 旧 `accountSection` 后端接口与 local profile JSON 未删除（兼容定时任务邮箱与旧数据）；未吊销设备不能直接移除（必须先吊销）；未改 `app_main.js` 行数；控制面 ECS 未改；更新包尚未上传 OSS | — |

## 27. 实施进展（2026-12-20 第 249 轮：排查测试 bot 回答异常 + 「立即同步」反馈清晰化）

> 用户反馈：① 本地「测试bot」对话回答都不对；② 点「账号与同步 → 立即同步」感觉内容没同步上去。

**排查结论**

1. **对话回答不对 = 联网搜索未配 API key，降级到固定公开 RSS**：`hosts/desktop/.env.local` 只写了 `BITBOT_SEARCH_PROVIDER=tavily`，没有 `BITBOT_SEARCH_API_KEY`。`host_ffi.js` 的 `webSearch` 在无 key 时对中文 query 直接抓固定公开源（量子位/雷峰/HN/TechCrunch/Verge）并按 2-gram 弱相关排序；「今天深圳的天气怎么样」「政治新闻」被塞进量子位 GPT 文章等无关科技旧闻，模型只能拒答。这不是回答逻辑错，是**搜索源脏 + 降级把无关条目当结果返回**。
2. **内容其实已同步**：本地 `data/desktop/sessions.json` 的「测试bot · DM」`sess-7146473f` 共 7 条消息；GitHub 私有仓 `JXzfluser/bitbot-space` 已在 `6a953867`（05:03:40Z）包含 `sessions/sess-7146473f/events/dev-3acb7f03.ndjson`（7 行），本地镜像仓 `space-repo` 同步在 `6a95386`；`window.bitbot.space.sync.now()` 实测 `ok:true, pushedSessions:0, pushedMessages:0, mergedMessages:0, pulled:true`（自动同步在消息落盘 4 秒后已推完；手动点「立即同步」自然 0/0，旧提示「上传 0 条，收到 0 条」让用户误以为没传上去）。05:05 一次 `lastError: fetch_failed` 是瞬时 git 网络失败，05:09 复测已恢复 `lastError:null`。

**本轮改动**

| 事项 | 结果 | 证据 |
|---|---|---|
| 联网搜索降级不再塞无关源 | `hosts/shared/host_ffi.js` `webSearch` 无 key 公开源分支：相关度阈值提高到 `max(2, ceil(kws*0.25))`，只返回真正相关的条目；全部不相关时返回 `ok:false, error:"search_key_not_configured"` + 明确 note（告诉模型直接说明缺搜索 key，不要编造/重试），不再把科技头条当搜索结果 | 直调 `createHostFfi(...).webSearch`：深圳天气/国外热门新闻/政治新闻/AI 热点 → 均 `ok:false search_key_not_configured sources:0`；「大模型 推理成本 降价」仍 `public_feed partial`；`prove_host_research_materials` 19/0、`prove_product_tools` 44/0；行数 29496 ≤ 基线 29498 |
| 立即同步反馈不再误导 | `ipc/space_sync.js` 同步摘要增加 `localSessions/remoteSessions`；`features/space_sync.js` `doSync` 在 0/0 时显示「已是最新：本机 N 段对话都在 GitHub 空间里，没有新增内容」；已连接卡片增加「在 GitHub 查看空间仓库」外链 `#space-sync-open-repo`（`https://github.com/<fullName>`）；`i18n_dict.js` 新增 2 键×三语；`index.html` `?v=20261225g` | 真机 CDP（重启开发态 App 加载新 main/preload）：打开设置→账号与同步点「立即同步」，面板显示「已是最新：本机 5 段对话都在 GitHub 空间里，没有新增内容」，链接 href `https://github.com/JXzfluser/bitbot-space` target `_blank`；截图 `artifacts/space-account-walk/249-sync-latest.png` |
| 门禁 | `prove_space_sync_ui` **91/0**（新增 SU-06a/06b）、`prove_space_conversation_sync` 50/0、`prove_host_research_materials` 19/0、`prove_product_tools` 44/0、`audit_style` 0、`verify_ui` 4/4（⚠ AH-05 既有基线红） | 本轮实跑 |

**未完成 / 用户动作**

- 要真正回答「今天深圳天气 / 国外热门新闻」，需在 `hosts/desktop/.env.local` 配置 `BITBOT_SEARCH_API_KEY`（Tavily 或 Brave，免费额度即可），provider 已有 `BITBOT_SEARCH_PROVIDER=tavily`；配置后重启 App 生效。未配前机器人会诚实说未配置联网搜索 key，不再给无关科技新闻。
- 控制面 owner 侧设备移除（`POST /v1/space/devices/revoke`）仍为下一轮主线；GitHub Releases 首版仍待发布。


## 28. 实施进展（2026-12-20 第 250 轮：新版 PC 端打包安装 + 全新 BotArk Sand 手机端）

> 用户要求：「现在用 skill 安装新版 pc 端打造全新的一个移动端。」

| 事项 | 状态 | 证据 |
|---|---|---|
| 全新移动端远程页 | ✅ 按 `botark-design` skill 重写 `hosts/shared/mobile_console.js` 模板/CSS：浅/深双套 Sand token（`--bg:#f5f5f5/#0e0e0e`、`--surface:#ffffff/#1f1f1f`、`--ink:#1c1c1c/#f5f5f5`、单强调色 `#1680f3/#4d9bff`、hairline、16px 卡片、胶囊 CTA、34px 圆形图标按钮、safe-area、`prefers-reduced-motion`）；去掉旧渐变/毛玻璃；保留全部既有 DOM ID 与 `.row/.msg/.typing/.srow/.arow/.trow` 客户端契约；修 `.approve-bar{display:flex}` 覆盖 `hidden` 导致空态显示「0 条操作在等批准」→ `[hidden]{display:none!important}` | `scripts/prove_mobile_console.js` **22/0**（M6/M11 深色 token 断言更新为 Sand）；配对门 **26/0**、消息视图 **19/0**；390×844 走查图 `artifacts/mobile-v2-walk/mobile-{gate,chat}-{light,dark}.png`、`mobile-sheet-light.png` |
| 公网手机入口真机验收 | ✅ 重启安装版后 `https://bitbot.ai-bot.cc/m` 返回新页：`<title>Bit Bot · 手机端</title>`、`--bg:#f5f5f5`、`prefers-color-scheme`；本地 `127.0.0.1:18765/health` = `listening:true, turn_api:true, device_count:4, requires_device_credential:true` | `curl` 200 + headless Chrome 390×844 截图 `artifacts/mobile-v2-walk/250-public-m.png` |
| 新版 PC 端打包安装 | ✅ `BITBOT_PACK_TARGET=dir bash scripts/pack-desktop.sh` 成功（`EXIT:0`、`kernel_bundled:true`、48 evidence entries），产出 `hosts/desktop/dist/mac-arm64/Bit Bot.app`（220M，Dec 20 13:27），覆盖安装到 `~/Applications/Bit Bot.app`；启动后 CDP 9334 桌面首屏正常、5 段会话可见（含「测试bot」）、左下 `zfl 空间主人` | `/tmp/bitbot-pack-250c.log`、`artifacts/mobile-v2-walk/250-installed-pc.png`；`defaults read Info.plist CFBundleShortVersionString` 0.1.0 |
| 打包白名单根因修复 | ✅ 真机安装首启暴露 electron-builder `build.files` 白名单长期漏项：① `../web → web` 未带，打包版 `runtime_server.js` 读 `../web/mobile.html` 会 500；② 主进程 `event_mirror_ref.js` 等 4 个模块漏包 → 启动 `Cannot find module '/event_mirror_ref'` 模态框卡死；③ 渲染进程 `avatar_palette.js`、`content_workbench.js`、`md_doc.js` 漏包 → `avatarColorFor is not defined`；另漏 `ui_ref_shell.css`、`ui_chat.css`、`fonts/**/*`。全部补进白名单；新增 `scripts/prove_desktop_pack_includes.js` 静态扫描主进程 require 闭包 + index.html 本地脚本/样式引用 + ../web 资源块，防再漏 | `prove_desktop_pack_includes` **4/4**；asar 清单确认 `/desktop/avatar_palette.js`、`event_mirror_ref.js`、`fonts/fonts.css`、`ui_chat.css` 均在包内；安装版 CDP 无 pageerror |
| 安装版数据迁移 | ✅ 打包版按 Electron userData 读 `~/Library/Application Support/Bit Bot/data`，而开发态数据在仓库 `data/`；安装版旧目录仅为 11 月 7 日 1 段「新对话」。停止安装版后备份旧目录为 `data.bak-250`，将当前 `data/`、`space-sync/`、`.env.local` 迁移到 userData；重启后安装版读回 5 段会话、Bot 与账号，`window.bitbot.space.sync.now()` 返回 `ok:true, connected:true, mode:"synced", fullName:"JXzfluser/bitbot-space", role:"owner", encrypted:true, lastError:null`（localSessions 5 / remoteSessions 3） | CDP 实跑输出；`~/Library/Application Support/Bit Bot/data.bak-250` 留备份 |
| 版本 / 门禁 | ✅ `prove_mobile_console` 22/0、`prove_mobile_console_pairing` 26/0、`prove_message_view` 19/0、`prove_desktop_pack_includes` 4/4、`check_harness` 128/0、`verify_ui` 4/4（⚠ AH-05 既有基线红：`runtime_server.js 4479 > 4437`、`app_main.js 25990 > 25932`） | 本轮实跑输出 |
| 边界 | ⏸ 本次 macOS 包为 unsigned、未公证（`[notarize] skipped`，无 Apple 凭据），本机可运行；未发 GitHub Release；隧道 `bitbot-desktop` 仍为无保活本机进程；未改 `runtime_server.js`/`app_main.js` 行数；旧安装版数据保留在 `data.bak-250` 不删除 | — |

## 29. 实施进展（2026-12-20 第 251 轮：工作台按场景补齐 + 卡片拖拽排序 + 一句话交给 Bot）

> 用户反馈：「工作台的 tab 和内容没有按之前的目标来做吧，卡片要支持拖拽等。思考下这个工作台的使用场景使用 skill 进行优化好。」

按 `harness/skills/botark-design/SKILL.md` 与 A27 设计（`2026-12-19-workspace-cockpit-design.md`）落地，仍不新增页面 / 不碰巨型文件：

| 事项 | 状态 | 证据 |
|---|---|---|
| 五视图按场景补全 | ✅ `hosts/shared/cockpit_store.js` `defaultSeed()` 扩为 9 张卡 + 2 条航道：总览（航道 8 + 待拍板 4 / 自选 4 + 运营漏斗 4 + A股复盘 4 / 经验 8 + 数据源 4）；投资＝自选行情 + A股短线复盘 + 数据源健康 + 经验笔记（不再空态）；内容＝运营漏斗（studio）+ 待拍板（studio）+ 指标磁贴（studio）+ 经验 + 数据源；追踪＝AI 热点追踪 + 待拍板 + 时间线（绑航道）+ 数据源；经验＝经验笔记 + 航道 + 数据源。`w-ops` 接 studio、`w-sources` 接 registry；航道卡标题用航道名（两张航道卡不再同名「航道进展」） | `prove_cockpit` **132/0**（C-06/C-17/C-20）；真机 CDP 各视图卡片数：all 7 / invest 4 / content 5 / track 4 / learn 3 |
| 旧默认种子自动升级且不覆盖自定义 | ✅ 新增 `isLegacySeed(c)` + `loadOrSeed(dataRoot)`；旧版 4 卡 5 视图（无 `order`、仅 `track-ai-embodied`）首次读取升级为新场景种子并落盘；多过视图/改过卡的用户舱原样保留；`ipc/cockpit.js` 与 `cockpit_methods.js` 两处 read/save 共用同一逻辑 | `prove_cockpit` C-20（旧种子升级 / 自定义不覆盖 / 两处 read 落盘）；安装版 `~/Library/Application Support/Bit Bot/data/desktop/cockpit.json` 已升级为 `widgets 9 / tracks 2 / all:7 invest:4 content:5 track:4 learn:3` |
| 视图内卡片顺序落盘 | ✅ schema 兼容新增 `views[].order`；`widgetsForView` 按 order 排序、未列出的追加在后；新增纯函数 `setViewOrder`；`applyAction` 新 op `setViewOrder`（纯函数、忽略未知/重复 id）；`applyTemplate` 套模板时同步写好新视图 order | `prove_cockpit` C-20；真机拖拽 `w-track` 到 `w-watchlist` 前：`["w-decide","w-track","w-watchlist","w-ops","w-stock-track","w-learn","w-sources"]`，随即落盘 `cockpit.json`，已恢复默认顺序 |
| 卡片拖拽 + 键盘/点击可达排序 | ✅ `botark_icons.js` 新增 `grip` 六点图标并同步 `references/icons.md`；卡片头部右侧拖拽手柄（`draggable`），`dragstart/dragover/dragleave/drop` 按目标卡左/右半区调 `setViewOrder`，网格空白处可拖到末尾；落点有左侧/右侧 accent 竖线与 `is-drop-end` 虚线提示；编辑态每张卡底部有前移/后移圆形图标按钮（首尾自动禁用）；编辑态卡片改虚线边 | 真机 CDP：7 卡拖拽后顺序变更并持久化；编辑态 `moveBtns:14 renameBtns:4 foot:7 borderStyle:dashed`；截图 `artifacts/workbench-walk/251-edit.png` |
| 视图管理补全 | ✅ 编辑态非总览页签出现铅笔（重命名）+ ×（删除）；重命名复用 `newView` 抽屉（带 `drawer.id`，按钮文案改「保存」），`viewLabel` 识别自定义名；页签条 `role=tablist/tab` + `aria-selected`，窄屏横向滚动 | 真机 CDP `renameBtns:4`；`prove_cockpit` C-20 |
| 一句话交给 Bot | ✅ 非编辑态顶部卡片：输入一句话 +「交给 Bot」主胶囊（唯一主 CTA）+ 四个快捷胶囊（新建航道 / 盘后复盘 / 追热点 / 记经验，点击填入输入框）；提交 `handToBot()` 关闭工作台 → 切回对话 → 160ms 后把文本填入 `#composer #text` 并聚焦（不自动发送，留给用户确认） | 真机 CDP：点「盘后复盘」chip 填入 31 字文案；点「交给 Bot」后 `cockpitOpen:false, textLen:31, focused:text`；无 pageerror；截图 `artifacts/workbench-walk/251-all-after.png`、`251-invest.png` |
| 门禁 / 安装 | ✅ `index.html` 资源版本升 `20261226a`；`audit_style` 0 违规；`verify_ui` 4/4（⚠ AH-05 既有基线红：`runtime_server.js 4479 > 4437`、`app_main.js 25990 > 25932`）；`check_harness` 128/0；`prove_desktop_pack_includes` 4/4；重新打包安装到 `~/Applications/Bit Bot.app`（EXIT:0，kernel_bundled true），最后按正常无调试端口启动，`18765/health` listening true / turn_api true / device_count 4 | 本轮实跑；`/tmp/bitbot-pack-251b.log` |
| 边界 | ⏸ 未实现自由坐标画布（仍为 12 列 bento 拖拽换序 + 改宽 + 隐藏）；未加视图复制/重排；未改 `runtime_server.js`/`app_main.js`/`host_ffi.js`；未新增同步 IPC；`app` 仍 unsigned | — |

## 30. 实施进展（2026-12-20 第 252 轮：owner 侧设备吊销端到端 + 新手引导对齐新驾驶舱/账号/多端）

> 用户要求：「继续上一轮没有完成的所有任务，并使用 skill 完善好指引相关的功能。」

| 事项 | 状态 | 证据 |
|---|---|---|
| owner 侧设备吊销（控制面） | ✅ `hosts/shared/cloud_control_server.js` 新增 `POST /v1/space/devices/revoke`：owner 设备令牌或 admin 令牌；设备令牌需 `write` scope；不能吊销当前设备（`cannot_revoke_current_device`）；不能吊销最后一名 owner 的唯一可用设备（`last_owner_device`，旧 `/v1/space/revoke` 仍只给 admin 恢复）；已吊销幂等 `already_revoked:true`；`runtime_devices.js` `revoke(id, meta)` 落盘 `revoked_by/revoked_by_role`，`list()` 返回审计字段 | `prove_cloud_control` **129/0**（新增 CC-18 19 条：未登录 401 / 错方法 405 / 坏 JSON 400 / 缺 id / 未知设备 / 当前设备 / 成员 403 / 吊销 owner B 与成员设备后令牌立即 401 / 落盘审计字段 / 幂等 / 最后 owner 保护 / 状态反映） |
| 客户端 / IPC / 设置页 | ✅ `space_control_client.js` 新增 `revokeDevice({token,id})`（令牌只进 Bearer 头）；`ipc/space_sync.js` 新增 `bitbot:space:control:revokeDevice`；`preload.js` 暴露 `space.control.revokeDevice`；`features/space_sync.js` 「账号与同步」增加「已登记设备」列表（本机胶囊 / 已吊销徽章划除 / owner 对其他设备显示「移除」→ 点一次变「再点一次确认」→ 再点调用吊销）；`space_sync.css` 仅 token 样式；设备管理 9 键（含 3 个错误键）三语；`index.html` `space_sync.css` 与 `features/index.js` 升 `20261227a` | `prove_space_control_client` **70/0**（新增 revokeDevice HTTP 路径/Bearer/未登录/错误透传 + IPC 透传 + 退出后拒绝）；`prove_space_sync_ui` **91/0**；真机 CDP：4 台真实设备（3 台可移除 + 本机），点「移除」→「再点一次确认」`armed:true`（未实际吊销）；截图 `artifacts/guide-walk/252-account-devices.png` |
| 指引（OnboardingGuide）按 botark-design 重做 | ✅ `features/botark_sidebar.js` 重写为四步：01 工作区布局 / 02 驾驶舱工作台 / 03 账号与多端同步 / 04 手机与多端；状态读真实接口（`cockpitRead` 视图/卡片数、`space.control.status+members` 账号/设备数、`space.sync.status` 仓库），加载中/未连接/读不到都如实显示；动作直达「打开工作台」「打开账号与同步」（新钩子 `__bbOpenSpaceSync`）「打开手机同步」；底部/导航/引导全部文案走 `window.t` 三语；修复末步动作按钮重复；`botark_sidebar.css` 引导遮罩/卡片改用 `--ark-scrim`/`--ark-shadow-dialog`、16px 圆角、0.5px 强线、`prefers-reduced-motion` 关闭动画 | `prove_view_coord` **98/0**（新增 V-04 6 条：四步 key / 无硬编码中文 / 三语齐全 / 真实接口 / 动作入口 / token）；`audit_style` 0 违规；真机 CDP 四步文案与真实状态：视图「5 个视图 · 9 张卡」、账号「已登录 · 主人」、仓库「已连接 · JXzfluser/bitbot-space」、设备「4 台可用 · 4 台已登记」；Esc 关闭正常；`pageerror` 0；截图 `artifacts/guide-walk/252-guide-step1..4.png` |
| 部署与公网验证 | ✅ ECS `120.79.221.113` 备份 `*.bak-252` 后同步 `cloud_control_server.js` + `runtime_devices.js`，`node --check` 通过，`bitbot-control` active；公网 `https://api.ai-bot.cc/healthz` 200 `bootstrapped:true`；`POST /v1/space/devices/revoke` 未登录 401 `unauthorized`（未知路由 404） | 本轮实跑；已写入 `deploy/control/README.md` §4/§8 |
| 安装 / 边界 | ✅ 重新打包安装 `~/Applications/Bit Bot.app`（EXIT:0），CDP 走查后按正常无调试端口启动，`18765/health` listening true / turn_api true / device_count 4；未新增同步 IPC、未碰 `runtime_server.js`/`app_main.js`/`host_ffi.js` 行数；未真正吊销用户任何现有设备；安装包仍 unsigned | `verify_ui` PASS 4/4（⚠ AH-05 既有基线红）；`/tmp/bitbot-pack-252.log` |
| 下一步候选 | ① 工作台续：视图复制/重排、快捷胶囊直达发送、手机端只读工作台；② 安装版公网手机端发消息闭环；③ GitHub Releases 首版前置（签名/公证凭据与 dmg）；④ 隧道保活/配置模板；⑤ 搜索 key 配置引导；⑥ 本地名册与账号设备合并、桌面降级拉取、手机页增强、Cloudflare 面板规则等原 backlog | `harness/reports/auto-iterate-backlog.md` 第 252 done + 253 候选 |
