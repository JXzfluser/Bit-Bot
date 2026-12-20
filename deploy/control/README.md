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
- `POST /v1/space/revoke`（仅 `Authorization: Bearer $CONTROL_TOKEN`）：吊销某台设备。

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