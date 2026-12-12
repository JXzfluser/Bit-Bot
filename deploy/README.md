# 把 Bit Bot 放到一台服务器上

目标：一台全新的 Linux（Ubuntu 22.04+）从零到 `https://你的域名` 能用，手机和浏览器都能连。
**所有状态都在 `data/` 里**，代码和状态分开备份；运行时只绑回环，对外一律走 Caddy。

公开章程站不是这份部署。`ai-bot.cc` 只放 `site/` 里的静态页（ADR 0015）。
现有转发名 `bitbot.ai-bot.cc` 继续指向你自己启动的机器。不要把运行时指到 apex。

顺序就是下面 7 步，每一步都有「怎么确认这一步真的成了」。

---

## 1. 系统依赖

```bash
sudo apt update && sudo apt install -y git curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v     # 要 ≥ 18（内核与运行时都用原生 fetch）
```

MoonBit 内核（回合跑不起来多半是它没装）：

```bash
curl -fsSL https://cli.moonbitlang.com/install/unix.sh | bash
export PATH="$HOME/.moon/bin:$PATH"
moon version
```

**确认**：`node -v` 与 `moon version` 都有输出。

## 2. 用户与目录

```bash
sudo useradd -m -s /bin/bash bitbot
sudo mkdir -p /opt/bitbot && sudo chown bitbot:bitbot /opt/bitbot
sudo -u bitbot git clone https://github.com/JXzfluser/Bit-Bot.git /opt/bitbot
cd /opt/bitbot && sudo -u bitbot git checkout <要跑的分支>
```

**确认**：`ls /opt/bitbot/moon.mod` 存在（内核要求 checkout 里有它）。

## 3. 令牌与凭证

```bash
sudo install -d -m 700 /etc/bitbot
sudo cp /opt/bitbot/deploy/runtime.env.example /etc/bitbot/runtime.env
sudo chmod 600 /etc/bitbot/runtime.env
sudo -e /etc/bitbot/runtime.env      # 把 BITBOT_RUNTIME_TOKEN 换成 openssl rand -hex 32 的输出
```

`BITBOT_DATA_ROOT` 必须**在 checkout 里**（例：`/opt/bitbot/data`），否则回合会以
`moon exited 255` 失败 —— 内核的 cwd 是 `dirname(DATA_ROOT)`，它要在那儿找 `moon.mod`。

模型凭证走产品自己的 `hosts/desktop/.env.local`（「设置 → 凭证」写的就是它），
或直接写在 `runtime.env` 里。

**确认**：`sudo sed -n 's/^\(BITBOT_RUNTIME_TOKEN=\).*/\1<ok>/p' /etc/bitbot/runtime.env` 有输出，
且 `runtime.env` 权限是 `600`。

## 4. 常驻（systemd）

```bash
sudo cp /opt/bitbot/scripts/bitbot-runtime.service.example /etc/systemd/system/bitbot-runtime.service
sudo systemctl daemon-reload && sudo systemctl enable --now bitbot-runtime
sudo systemctl status bitbot-runtime --no-pager
curl -s http://127.0.0.1:18768/healthz
```

**两条硬约束**

- **守护进程只能有一个**：定时任务的守护归 systemd，服务端再 fork 一个就是两个守护抢同一批任务
  （`daemon.ensure` 在服务端形态下会回 `not_owned_here`，这是对的）。
- **停机走 SIGTERM**：回合是长活，模板里 `TimeoutStopSec=30`，别上来就 `-9`。

**确认**：`systemctl is-active bitbot-runtime` 回 `active`，`/healthz` 有 JSON。

## 5. 对外（Caddy）

```bash
sudo apt install -y caddy
sudo cp /opt/bitbot/deploy/Caddyfile.example /etc/caddy/Caddyfile
sudo sed -i 's/bot.example.com/你的域名/' /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

模板里三件事别删：SSE 那条 `flush_interval -1`、访问日志 `output discard`（`?token=`
就在 query 里）、上游只连 `127.0.0.1:18768`。

**确认**：浏览器打开 `https://你的域名/` 能看到薄壳登录页；`curl -sI` 有 HSTS 头。

## 6. 两套体检

```bash
# 服务器本机：文件/内核/凭证/数据根/服务可达/令牌/事件流
cd /opt/bitbot && PATH=$HOME/.moon/bin:$PATH \
  BITBOT_RUNTIME_TOKEN=$(sudo sed -n 's/^BITBOT_RUNTIME_TOKEN=//p' /etc/bitbot/runtime.env) \
  node scripts/runtime_doctor.js

# 从你的电脑：TLS 证书、令牌认不认、数据面、SSE 有没有被反代憋住
node scripts/deploy_check.js --target https://你的域名 --token <token>
```

两个都 0 阻塞，才算「这台机器真的能给人用」。`deploy_check` 会直接点名最常见的坑：
公网走 http、反代缓冲 SSE、反代没转发 `Authorization`（回 401）。

## 7. 升级与回滚

```bash
# 先看它要做什么（默认只打印，不执行）
./scripts/deploy_remote.sh --host bitbot@1.2.3.4 --dir /opt/bitbot --url https://你的域名

# 确认无误再真的跑
./scripts/deploy_remote.sh --host bitbot@1.2.3.4 --dir /opt/bitbot --url https://你的域名 --run
```

回滚：

```bash
ssh bitbot@1.2.3.4 'cd /opt/bitbot && git checkout <上一个 commit> && sudo systemctl restart bitbot-runtime'
```

备份：`tar -C /opt/bitbot -czf data-$(date +%F).tar.gz data` —— **代码能回滚，写坏的数据不能**。
`data/workspace/*/work/` 里可能有嵌套 git 仓库，别对整棵树 `git add -A`。

---

## 手机怎么连

1. 手机打开 `https://你的域名/m`；
2. 在桌面端「设备」里签发一把 `bbd_` 开头的设备令牌（带 `read,write`）；
3. 手机粘贴令牌即可。丢了就在桌面端吊销重发。

## 排错对照

| 现象 | 原因 |
| --- | --- |
| 启动即退出码 2 | 没给 `BITBOT_RUNTIME_TOKEN`。 |
| `moon exited 255` | `BITBOT_DATA_ROOT` 不在 checkout 里。 |
| `/healthz` 通但回合 `fetch failed` | 厂商域名不可达。显式 `BITBOT_LLM_PROVIDER=deepseek`。 |
| 手机「在线」但界面不动 | 反代在缓冲 `/events`。见 `deploy/Caddyfile.example`。 |
| 写接口偶发「同一份数据被两头改」 | 有第二个进程在写同一份 `data/`。 |
