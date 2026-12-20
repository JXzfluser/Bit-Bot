# 控制面部署（阿里云 ECS + Cloudflare Tunnel → `api.ai-bot.cc`）

> 对应 ADR 0018 D2/D3、`hosts/shared/cloud_control_server.js`、`scripts/prove_cloud_control.js`。
> 控制面只存**账号 / 设备令牌哈希 / 配置**，不存用户实际数据（会话、事件、产物、记忆走 GitHub 私有仓）。

## 0. 前置

- 阿里云 ECS（已备案），能 SSH 登录（把本机 `~/.ssh/id_ed25519.pub` 加到 ECS 的 `~/.ssh/authorized_keys`）。
- Cloudflare：`api.ai-bot.cc` 的 CNAME → 隧道 `bitbot-api`（`7f9d457b-b223-467a-a221-029332d0d6f3`）**已建**（2026-12-20 本机 `cloudflared tunnel create/route dns` 完成）。
- ECS 上不需要开放入站 80/443：`cloudflared` 是出站连接（443/7844）。

## 1. 同步最小文件到 ECS

控制面最小依赖只有三个文件（不需要整仓、不需要 MoonBit）：

```
/opt/bitbot/hosts/shared/cloud_control_server.js
/opt/bitbot/hosts/shared/runtime_devices.js
/opt/bitbot/hosts/shared/space_sync_layout.js
```

```bash
ssh <user>@120.79.221.113 'sudo mkdir -p /opt/bitbot/hosts/shared /opt/bitbot/control /etc/bitbot && sudo chown -R $USER /opt/bitbot'
scp hosts/shared/cloud_control_server.js hosts/shared/runtime_devices.js hosts/shared/space_sync_layout.js <user>@120.79.221.113:/opt/bitbot/hosts/shared/
```

Node 22（若 ECS 没有）：

```bash
ssh <user>@120.79.221.113 'node -v || (curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs)'
```

## 2. 环境变量 + systemd

```bash
# 本机生成 control.env（0600）再拷过去
TOKEN=$(openssl rand -hex 32)
sed "s/replace-with-openssl-rand-hex-32/$TOKEN/" deploy/control.env.example > /tmp/control.env
scp /tmp/control.env <user>@120.79.221.113:/tmp/control.env
ssh <user>@120.79.221.113 'sudo install -m 600 /tmp/control.env /etc/bitbot/control.env && rm /tmp/control.env'
scp scripts/bitbot-control.service.example <user>@120.79.221.113:/tmp/bitbot-control.service
ssh <user>@120.79.221.113 'sudo cp /tmp/bitbot-control.service /etc/systemd/system/bitbot-control.service && sudo systemctl daemon-reload && sudo systemctl enable --now bitbot-control && sudo systemctl status bitbot-control --no-pager | head -12'
```

确认（ECS 本机）：

```bash
ssh <user>@120.79.221.113 'curl -s http://127.0.0.1:18770/healthz'
# {"ok":true,"service":"bitbot-control","version":1,"time":"...","bootstrapped":false}
```

首次启动时 `journalctl -u bitbot-control | grep 绑定码` 会打印 8 位绑定码（同时写在 `/opt/bitbot/control/bootstrap.txt`，0600，用后即焚）。
**绑定码不要贴到聊天/日志里**。

## 3. cloudflared（ECS 上）

```bash
ssh <user>@120.79.221.113 'curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o /tmp/cloudflared.deb && sudo dpkg -i /tmp/cloudflared.deb'
# 把本机 ~/.cloudflared/7f9d457b-b223-467a-a221-029332d0d6f3.json 与配置样例拷到 ECS
scp ~/.cloudflared/7f9d457b-b223-467a-a221-029332d0d6f3.json <user>@120.79.221.113:/tmp/tunnel.json
scp deploy/control/cloudflared-config.yml.example <user>@120.79.221.113:/tmp/cloudflared-config.yml
ssh <user>@120.79.221.113 'sudo install -d -m 700 /etc/cloudflared && sudo install -m 600 /tmp/tunnel.json /etc/cloudflared/7f9d457b-b223-467a-a221-029332d0d6f3.json && sudo install -m 600 /tmp/cloudflared-config.yml /etc/cloudflared/config.yml && sudo cloudflared --config /etc/cloudflared/config.yml service install && sudo systemctl enable --now cloudflared && rm /tmp/tunnel.json'
```

确认（本机）：

```bash
curl -s https://api.ai-bot.cc/healthz
# {"ok":true,"service":"bitbot-control","version":1,"time":"...","bootstrapped":false}
```

## 4. 初始化主人（绑定码 → owner + 首台设备令牌）

```bash
CODE=<ECS 上 journalctl 显示的 8 位绑定码>
curl -s -X POST https://api.ai-bot.cc/v1/space/bootstrap \
  -H 'content-type: application/json' \
  -d '{"code":"'$CODE'","name":"zfl","password":"<≥10 位强口令>","device_name":"桌面 · MacBook"}'
# → { ok:true, space:{space_id,name,repo}, member:{role:"owner"}, device:{...}, token:"bbd_…" }
```

之后登录（任何端）：

```bash
curl -s -X POST https://api.ai-bot.cc/v1/space/login -H 'content-type: application/json' \
  -d '{"name":"zfl","password":"<口令>","device_name":"手机 · PWA"}'
```

- `GET /v1/config`：脱敏配置（密钥只回 `configured: true`）。
- `GET /v1/space/status`：空间、成员、设备（无令牌哈希）。
- `POST /v1/space/revoke`（仅 `Authorization: Bearer $CONTROL_TOKEN`）：管理员兜底吊销某台设备（保留用于恢复）。
- `POST /v1/space/devices/revoke`（第 252 轮；owner 设备令牌，`{"id":"dev-…"}`）：应用内移除已登记设备。
  - 仅 owner 设备（`role=owner` 成员登记过的 `device_ids`）或 admin 令牌；需要 `write` scope；
  - 不能吊销当前设备（`400 cannot_revoke_current_device`）；不能吊销最后一名 owner 的唯一可用设备（`400 last_owner_device`，需用上面的 admin 路由恢复）；
  - 幂等：已吊销设备再次调用返回 `200 already_revoked:true` 且 `revoked_at` 不变；
  - `devices.json` 记录 `revoked_at/revoked_by/revoked_by_role` 审计字段；被吊销设备令牌下一次请求立刻 `401 unauthorized`。
  - 部署：同步 `cloud_control_server.js`、`runtime_devices.js` 到 `/opt/bitbot/hosts/shared/` → `node --check` → `systemctl restart bitbot-control` → `curl https://api.ai-bot.cc/healthz`。

> 绑定完成后 `bootstrap.txt` 自动删除；之后只能靠成员名 + 口令登录。

## 5. Cloudflare 规则（面板一次性，建议做）

| 规则 | 值 |
|---|---|
| Cache Rules | `api.ai-bot.cc/*` → Bypass cache |
| WAF 速率限制 | `api.ai-bot.cc/v1/space/login`、`/v1/space/bootstrap`：60s 20 次/IP |
| SSL/TLS | Full (strict)，Always Use HTTPS |
| Speed | Rocket Loader 关 |
| Access | **不加**（设备令牌即门禁，Access 会挡非浏览器客户端） |

## 6. 体检

```bash
curl -s https://api.ai-bot.cc/healthz
curl -s https://api.ai-bot.cc/v1/public-info
# 无令牌访问 /v1/config → 401 unauthorized
```

## 7. 停止/回滚

```bash
ssh <user>@120.79.221.113 'sudo systemctl disable --now bitbot-control cloudflared'
```

数据在 `/opt/bitbot/control/`（`space.json`、`members.json`、`devices.json`、`config.json`），
备份：`tar -C /opt/bitbot -czf control-$(date +%F).tar.gz control`；**其中没有用户会话正文**。


## 8. 上线记录（2026-12-20 第 233 轮，已执行）

- 目标机实为**阿里云轻量应用服务器**（SWAS，不在 ECS 实例列表里）：华南1（深圳），实例 ID `37eeeff3fdde4a07be3f992ebd767a0b`（Moltbot-lyle），公网 120.79.221.113，Alibaba Cloud Linux 3.21.04，2 vCPU / 2 GiB / 40 GiB ESSD；已预装 Node `v24.21.0` 与 `cloudflared 2026.10.0`（`/usr/local/bin/cloudflared`），不需要再做 §1 的 Node 安装与 §3 的安装包下载。
- SSH 授权：本机在阿里云 SWAS 控制台「命令助手」下发一次性 Shell 命令（命令 ID `c-sz076m5hi87jz7k`，名 `bitbot-add-ssh-key-20261220`）把 `ssh-ed25519 … zhufl02@onewo.com` 幂等追加到 `/root/.ssh/authorized_keys`，随后 `ssh root@120.79.221.113` 免密可登。上线确认后该命令可在控制台删除。
- 已落盘（均已验证）：

| 项 | 路径 / 单元 | 状态 |
| --- | --- | --- |
| 控制面代码 3 文件 | `/opt/bitbot/hosts/shared/{cloud_control_server,runtime_devices,space_sync_layout}.js` | ✅ `node --check` 通过 |
| 环境变量 | `/etc/bitbot/control.env`（0600，`CONTROL_TOKEN` = `openssl rand -hex 32`） | ✅ |
| systemd | `/etc/systemd/system/bitbot-control.service` → `bitbot-control` enabled + active；RSS ≈ 35 MB；只监听 `127.0.0.1:18770` | ✅ |
| Tunnel 凭据与配置 | `/etc/cloudflared/config.yml`、`/etc/cloudflared/7f9d457b-b223-467a-a221-029332d0d6f3.json`（均 0600，目录 700） | ✅ |
| cloudflared 服务 | `cloudflared --config /etc/cloudflared/config.yml service install` → `cloudflared.service` enabled + active，4 条 QUIC 连接在线上；metrics 127.0.0.1:20241 | ✅ |
| 空间状态 | `bootstrapped: false`；`/opt/bitbot/control/bootstrap.txt`（0600，9 B）已生成，绑定码只在 ECS 上看 | ⏸ 等用户设口令完成 bootstrap |

- 公网验收（本机 curl）：`https://api.ai-bot.cc/healthz` → 200 `{"ok":true,"service":"bitbot-control","version":1,…,"bootstrapped":false}`；`/v1/public-info` → 200；`/v1/config` 无令牌 → 401；`/nope` → 404；`POST /v1/space/login`（未知成员）→ 401 `invalid_credentials`；`/v1/space/status` 无令牌 → 401。`https://www.ai-bot.cc/` 与 `https://ai-bot.cc/` 仍 200；`https://bitbot.ai-bot.cc/` 仍 530（既有 `bitbot-desktop` 隧道未运行，属 ADR 0015 锁定不动范围）。
- 尚未做：① `space.bootstrap`（需用户自己定 ≥10 位口令；绑定码不贴聊天，在 ECS 上 `cat /opt/bitbot/control/bootstrap.txt` 或 `journalctl -u bitbot-control` 查看）；② Cloudflare 面板规则（§5：Cache bypass / WAF 限速 / SSL strict / Rocket Loader）需面板操作或 Zone API Token。
- 容量提示：该机 2 GiB 内存 available ≈ 270 MB、根分区 89%（≈4.2 GB 空闲），同机还跑着 nginx（80/443）、aihot / paperclip / postgres / mongo / omniroute 等。控制面只占 ~35 MB 可行，但不要在这台机再加重型服务，并留意磁盘。

## 9. 第 236 轮补记（2026-12-20）：控制面新路由上线

- 已部署 `hosts/shared/cloud_control_server.js` 到 `/opt/bitbot/hosts/shared/` 并 `systemctl restart bitbot-control`。
- 新增路由：`POST /v1/space/bind-repo`（owner 设备；匿名 GitHub API 校验，私有仓须 `allow_private:true` 并返回 `verified:false`）、`POST /v1/space/invite`（owner 设备；8 位一次性加入码，TTL 默认 600s）、`POST /v1/space/redeem`（匿名 + 限速；凭码建 member 并签发 `bbd_` 设备令牌）、`POST /v1/config`（owner 设备；`CONFIG_WRITE_WHITELIST` 白名单，秘密键名一律拒写）。
- 新增数据文件：`/opt/bitbot/control/invites.json`（0600，只存邀请码 sha256）。`members.json` 的 owner 行新增 `device_ids`（owner 名下设备 id 列表）。
- 公网验证：`curl https://api.ai-bot.cc/healthz` → 200 `bootstrapped:true`。

## 10. 第 242 轮补记（2026-12-20）：手机只读代理上线（`/m` 手机页 + `/v1/space/conversations*`）

**做的是什么**：手机浏览器打开 `https://api.ai-bot.cc/m`，用电脑上同一套账号（昵称 + 口令）或空间主人发的加入码登录，就能只读查看空间里的 bot 对话；对话正文不落服务器，每次由控制面用空间主人授权的 GitHub **只读**令牌现读私有仓 `sessions/<id>/events/*.ndjson`，经 `mergeEvents` + `fromEvents` 合成。

**新增/变更文件**（拷到 ECS `/opt/bitbot/hosts/shared/`，再 `systemctl restart bitbot-control`）：

| 文件 | 说明 |
| --- | --- |
| `hosts/shared/cloud_control_server.js` | 新路由：`GET /m`（自包含手机只读页，CSP 仅内联脚本/样式 + 同源 fetch）；`GET/POST /v1/space/github-token`（owner 设备 + write scope；POST 先校验再落 `dataDir/github.json` 0600，响应/日志不回显令牌）；`GET /v1/space/conversations`、`GET /v1/space/conversations/<id>`（任意已登录 `bbd_` 读 scope 设备） |
| `hosts/shared/space_github_read.js` | 新纯模块：GitHub REST Contents + Blob 只读客户端（`verify` / `listConversations` / `getConversation`；只用 GET；8s 超时；错误码 `github_token_invalid` / `github_forbidden` / `github_rate_limited` / `github_unreachable` / `session_not_found` / `bad_session_id`） |
| `hosts/shared/space_mobile_page.js` | 新纯模块：`renderMobilePage()` 返回自包含手机只读 HTML（登录 / 加入码 / 会话列表 / 对话正文，`localStorage` 存 `bbd_`，全部 `textContent` 渲染，无外部资源，错误文案说人话） |

**依赖**：沿用控制面已有 3 文件（`runtime_devices.js`、`space_sync_layout.js`、`space_conversation_bridge.js`，最后这个第 241 轮起在 ECS 上已有）；零第三方依赖（用 Node 24 内置 `fetch`）。

**配置 GitHub 只读令牌**（空间主人一次性；把 `--from-gh` 或 `--token <fine-grained 只读 PAT>` 二选一）：

```bash
node scripts/space_set_github_token.js --from-gh            # 用本机 gh CLI 已登录的令牌
node scripts/space_set_github_token.js --token ghp_xxx      # 或显式给一个只读 PAT
node scripts/space_set_github_token.js --show               # 只看 configured / repo / configured_at
```

脚本读本机 `~/.bitbot/space-owner.json` 里的 owner 设备令牌，调 `POST /v1/space/github-token`；令牌只走 HTTPS 到控制面，落盘 `/opt/bitbot/control/github.json`（0600），升级建议：在 GitHub 建一个 **只读 Contents 的 fine-grained PAT**（只授权 `JXzfluser/bitbot-space`，Permissions → Contents: Read-only），再用 `--token` 覆盖。

**数据边界**：`/opt/bitbot/control/` 只有 `space.json` / `members.json` / `devices.json` / `config.json` / `invites.json` / `github.json`，**没有会话正文**；会话正文唯一真源是 GitHub 私有仓。

**门禁**：`node scripts/gate.js prove_space_mobile_read`（本地 GitHub 桩 + 真控制面，53 项）。

**同轮上线时发现并修掉的线上 P0（已写进 `prove_space_mobile_read` SMR-11）**：

1. **owner 设备被误判 403 `owner_only`**：2026-12-20 10:43 在本机做的 bootstrap 发生在第 236 轮（引入 `device_ids`）之前，`/opt/bitbot/control/members.json` 里 owner 行没有 `device_ids` → `isOwnerDevice()` 对真实桌面设备返回 false，`invite` / `bind-repo` / `github-token` / `config` 写接口全 403。修复：控制面启动时 `migrateOwnerDeviceIds()` 幂等回填（取创建时间不晚于 owner+2s 的在用设备），已部署生效。
2. **Cloudflare 隧道公网慢/超时**：ECS 本机 `https://api.ai-bot.cc/m` 稳定 1.3–1.6s，但本机经公网 HTTPS 偶发 10s+ 超时（隧道 QUIC 日志多次 `failed to dial to edge with quic`）→ `/etc/cloudflared/config.yml` 加 `protocol: http2` 并重启 `cloudflared`（推荐协议由 precheck 变为 `http2`）；`scripts/space_set_github_token.js` 对网络失败重试一次。

## 11. 第 243 轮补记（2026-12-20）：桌面端 git 通道网络失败时 REST 直推兜底（纯桌面侧，无需 ECS 部署）

**做的是什么**：桌面同步默认仍走 git 通道；当 `clone/fetch/push` 被归为「网络不可达」（超时 / 连接失败）时，自动改走 GitHub REST Contents/Blob API 把本设备事件片段直推私有仓；认证失败 / 冲突 / 普通 git 失败不降级，如实记失败。pull 也网络失败时本轮跳过远端合并（git 恢复后自动补齐），不拿陈旧本地目录当远端状态。

**变更文件（桌面侧，不进 ECS）**：

| 文件 | 说明 |
| --- | --- |
| `hosts/shared/space_github_api_push.js` | 新纯模块：`createApiPusher(...)` 直推 `sessions/<id>/events/<deviceId>.ndjson`，复用 `planPush` 去重 / `mergeEvents` 合序 / `scanForSecrets` 护栏；fetch 可注入；幂等；错误码归一 |
| `hosts/desktop/ipc/space_sync.js` | 降级链路：`buildApiPusher(state)`（缺令牌/缺仓库返回 null）；仅 `network` 失败走 REST 兜底；summary 带 `degraded/fallbackEvents/pullNetwork`；降级成功清陈旧 `lastError` |
| `hosts/shared/space_sync_client.js` | `appendEvents` 失败结果补透传 `detail/message`，供上层按 stderr 归类网络失败 |

**边界**：兜底只覆盖推送方向；生产兜底复用桌面已存 GitHub PAT；手机页仍只读。

**门禁**：`node scripts/gate.js prove_space_api_push`（28/0，AP-01..AP-09：纯模块 + 真 IPC 降级集成）。

## 12. 第 244 轮补记（2026-12-20）：真机 App 接入与开发态数据路径（纯桌面侧，无需 ECS 部署）

- 开发态（`start-desktop.sh`）`DATA_ROOT=<repo>/data`（`paths.js resolveDataRoot`），所以本机同步状态在 `<repo>/space-sync/`（`state.json`、`token.enc`/`control-token.enc` 0600），私有仓镜像在 `<repo>/space-repo/`；两者已加入 `.gitignore`，绝不入库。打包版仍在 `<userData>/space-sync` 与 `<userData>/space-repo`。
- 真实 App 登录/连接入口仍是 设置 → 数据仓库（或 CDP 调 `window.bitbot.space.control.login` / `window.bitbot.space.sync.connect`）；`sync:connect` 现已原样保留 `state.control`，不会再把已登录账号抹成匿名 member。
- 手动真机验收：`node scripts/space_real_sync_accept.js`（真实令牌 + 真实私有仓，临时 userData，不碰真实 App 数据；推 main 的临时会话验完会自动删除）。
- 回归：`prove_space_api_push` 40/0（AP-10 up-to-date 不虚报 / AP-11 兜底后镜像复位不冲突）、`prove_space_control_client` 64/0（CSC-07 connect 保留账号态）。

## 8. 部署记录（增量）

- 第 252 轮（2026-12-20）：已部署 `cloud_control_server.js` + `runtime_devices.js` 到 ECS（旧文件备份为 `*.bak-252`），`bitbot-control` active，公网 `/healthz` 200；公网 `POST /v1/space/devices/revoke` 未登录 401 `unauthorized`（未知路由 404），证明新路由已上线。

## 13. 第 271 轮补记（2026-12-20）：公众号 API 固定出口中转（ECS 侧）

**做的是什么**：桌面端本机出口 IP 会变（12-11/14/15 三天三个 IP），公众号后台的 IP 白名单永远追不上。在既有控制面加两条受保护路由，让公众号 API 从阿里云固定出口（120.79.221.113）打出去：

| 路由 | 鉴权 | 说明 |
| --- | --- | --- |
| `POST /v1/wx/proxy` | 登录 + owner 设备/管理员 + `write` scope | body `{path, method, query, body}` 或 `{path, method, query, raw_base64, content_type}`；只放行 `^/cgi-bin/[A-Za-z0-9_/]+$`、禁 `//` `..`、GET/POST；query 键名 `[A-Za-z0-9_]+` ≤30 键、值 ≤512；上游 20s 超时；请求体上限 12MB（仅此路由，其余仍 64KB）；回 `{ok:true,data:<微信原始 JSON>}`，中转层失败 502 `wx_unreachable` / `wx_bad_response` |
| `GET /v1/wx/egress` | 登录 + `read` scope | 回 `{ok:true,egress_ip}`（来自 `WX_EGRESS_IP`） |

**新增环境变量**：`/etc/bitbot/control.env` 增 `WX_EGRESS_IP=120.79.221.113`；可选 `WX_API_BASE`（默认 `https://api.weixin.qq.com`，仅测试用）。

**部署与实测（第 271 轮）**：`cloud_control_server.js` 覆盖到 `/opt/bitbot/hosts/shared/`（旧文件 `*.bak-271`）→ `node --check` → `systemctl restart bitbot-control` active → 公网 `/healthz` 200 → 未登录 `/v1/wx/proxy`、`/v1/wx/egress` 均 401 → 用管理员令牌经本地控制面调 `/cgi-bin/stable_token`（假 appid 只读探测）拿到微信真实回包 `{"errcode":40013,"errmsg":"invalid appid …"}`（证明固定出口可达微信）→ `/v1/wx/egress` 回 `120.79.221.113`。桌面端：有控制面设备令牌自动走 `/v1/wx/proxy`，无令牌或 `BITBOT_WX_MP_EGRESS=direct` 保持本机直连。

**边界**：中转只代理 `/cgi-bin/*`，不是开放代理；`appsecret` 只在设备 → 控制面的 TLS 请求体里过，不落 ECS 日志（只记 path 与 status）。**公众号后台还需把 120.79.221.113 加进 IP 白名单一次**（用户侧操作）。

**门禁**：`node scripts/gate.js prove_wx_fixed_egress`（29/0）。
