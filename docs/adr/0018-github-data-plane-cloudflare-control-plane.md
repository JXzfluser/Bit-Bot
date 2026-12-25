# ADR 0018 — 控制面走 Cloudflare + 阿里云，用户数据面走 GitHub 私有仓

- 状态：**Accepted**（2026-12-20 用户拍板方向；实现分期见 [`docs/design/cloudflare-github-multidevice-plan.md`](../design/cloudflare-github-multidevice-plan.md)）
- 日期：2026-12-20
- 关联：ADR 0017（自托管空间：账号、多端与数据归属）、ADR 0015（公开章程站 `ai-bot.cc`）、ADR 0008（远端回合鉴权）、`deploy/README.md`、`docs/design/cloudflare-github-multidevice-plan.md`
- 修订：**取代 ADR 0017 的 D4**（原结论「GitHub 不做对话内容同步」）；ADR 0017 的 D1/D2/D5 继续有效，D3 的「单写者」保留、实现从「服务端 DB 单写」改为「Git 文件级单写者 + 追加日志」
- 实现（规划中）：`hosts/shared/space_sync_layout.js`（**本轮已落，路径契约**）、`hosts/shared/cloud_control_server.js`（新增）、`hosts/shared/space_sync_client.js`（新增）、`hosts/desktop/features/`（GitHub 引导向导）、`hosts/web/`（PWA 同步）

## 背景

用户 2026-12-20 的新指令（原话要点）：

> 我 cloudflare 已经有 https://www.ai-bot.cc/ 域名和 https://bitbot.ai-bot.cc/ 这些域名，去上 cloudflare 规划好。部分配置数据可以规划放到云服务器，但用户实际数据如果要多端同步那走 github。要引导用户配置 github 规划。如果需要我提供阿里云服务器告诉我。

仓库里的 Cloudflare / 域名现状（不重造，先核对）：

| 域名 | 现在是什么 | 证据 |
|---|---|---|
| `ai-bot.cc`、`www.ai-bot.cc` | 公开章程站，Cloudflare Pages 项目 `bitbot-charter`（上传目录只有 `site/`，无脚本无表单） | `site/wrangler.toml`、`scripts/deploy_public_site.sh`、`scripts/prove_public_site.js`、ADR 0015 |
| `bitbot.ai-bot.cc` | Cloudflare Tunnel 转发到用户自己启动的机器（已配对设备入口 `bitbot.ai-bot.cc/m`）；ADR 0015 明文禁止公开站部署改这条记录 | ADR 0015 第 4 条、`site/index.html:117,144`、`site/boundary.html:58` |
| 本机 Tunnel 凭据 | `~/.cloudflared/03519cac-f417-41d5-a9cc-4d28882fbffd.json` + `cert.pem`（2026-11-29 生成；无 `config.yml`，路由在云端管理） | 本机 `ls ~/.cloudflared` |
| Cloudflare 账号 | account id `d271dfd0cff1ca6344ef9414a4ff70ef`；本机 wrangler 已登录（`~/Library/Preferences/.wrangler/config`） | `scripts/deploy_public_site.sh` |
| 服务端运行时 | `hosts/shared/runtime_server.js`（单写者、HTTP+SSE、`bbd_` 设备令牌、`space` 账号方案见 ADR 0017）；`deploy/` 为 Caddy + systemd 自托管模板 | `deploy/README.md`、`runtime_server.js:3880-3960` |

用户决定改变了 ADR 0017 D4 的结论：「用户实际数据走 GitHub 做多端同步」。本 ADR 不再争论方向，而是回答**怎么让它在 git 上真的不打架、以及怎么引导用户配置**。

## 决策

### D1 · 两个平面，职责写死

| | 控制面（云服务器，配置与身份） | 数据面（用户自己的 GitHub 私有仓，用户实际数据） |
|---|---|---|
| 放什么 | 空间注册（space_id ↔ GitHub `owner/repo` 绑定）、成员与设备令牌（只存哈希）、配置（模型路由、连接器凭据、公众号/通道配置、审批策略、定时任务清单）、GitHub OAuth broker、同步存在性日志 | 会话 `meta`、事件片段、快照、收件箱命令、产物、记忆片段 |
| 不放什么 | 对话正文、事件流、产物内容、记忆 | 任何密钥/令牌/口令（`scanForSecrets` 门禁拦） |
| 谁写 | 控制面服务进程 | 用户设备 + 用户自己的 GitHub（git） |
| 归属 | 部署者（阿里云 + Cloudflare 账号） | 用户自己的 GitHub 账号，用户随时可 clone / 导出 / 删仓 |
| 今天状态 | cloud 控制面**需要新增**；`deploy/` 已有 Caddy+systemd 模板可借 | 路径契约 `hosts/shared/space_sync_layout.js` **本轮已落** |

### D2 · 控制面（阿里云 ECS + Cloudflare Tunnel → `api.ai-bot.cc`）

- 服务：新增 `hosts/shared/cloud_control_server.js`（Node 单进程，监听 `127.0.0.1:18770`，**公网端口 0 个**；只有 JSON API，没有 SSE 长连接要求）。
- 存储：`/opt/bitbot/control/` 下 `spaces.json`、`devices.json`、`config.json`、`secrets.vault`（加密信封；密钥来自 `/etc/bitbot/control.env`）。
- 鉴权：沿用 ADR 0017 D2 的「成员 + `bbd_` 设备令牌（仅存 sha256）+ 限速」模型，不新造账号通道。
- 配置面首版只做**只读下发**：`control.config.get`（返回脱敏配置：模型路由、已配置布尔、通道状态）；写配置留到 P2（`control.config.set`，仅 owner 设备）。
- 云服务器**不保存用户数据**：不落事件、不落产物、不落会话。要让定时任务在云端跑，只在控制面存「任务清单」，执行仍回用户设备 / GitHub 动作。

### D3 · Cloudflare 规划（域名与隧道）

| 子域 | DNS 目标 | 来源 | 状态 |
|---|---|---|---|
| `ai-bot.cc`、`www.ai-bot.cc` | Cloudflare Pages `bitbot-charter`（`site/`） | 现有 | **不动**；仍走 `scripts/deploy_public_site.sh`，`prove_public_site.js` 守门（ADR 0015） |
| `bitbot.ai-bot.cc` | Cloudflare Tunnel → 用户本机 runtime `127.0.0.1:18768`（个人自托管/已配对入口） | 现有 | **不改记录**（ADR 0015 第 4 条）；本机 `cloudflared` 继续用 `~/.cloudflared/03519…json` |
| `api.ai-bot.cc` | Cloudflare Tunnel → 阿里云 ECS 控制面 `127.0.0.1:18770` | **新增** | 本 ADR 的新增项 |
| `app.ai-bot.cc` | 可选：Cloudflare Pages 放 Web/PWA 薄壳（静态，连 `api.ai-bot.cc` + GitHub API） | 新增（P3） | 可后置 |

- 做法：在阿里云 ECS 上装 `cloudflared`，`cloudflared tunnel create bitbot-api`（或复用账号里已有 tunnel 新建一条），`cloudflared tunnel route dns <tunnel> api.ai-bot.cc`，systemd 运行 `cloudflared tunnel run`；ECS 安全组**不需要**开放入站 80/443（Tunnel 是出站 7844），因此 ICP 备案不是阻塞项（仍建议备案，便于将来直连/CDN）。
- Cloudflare 规则（`api.ai-bot.cc`）：
  1. Cache Rules：`api.ai-bot.cc/*` 一律 **Bypass cache**（API 绝不缓存）；
  2. WAF 限速：`/auth/*`、`/space/login` 等认证路径 60s/20 次（与 runtime_server 现有口径一致，`runtime_server.js:3937`）；`/sync/status` 高频路径放宽；
  3. Speed：关 Rocket Loader、关 Email Obfuscation、Auto Minify 关（API 无 HTML）；
  4. SSL/TLS：Full (strict)；源站由 Tunnel 终结，无需源站证书；
  5. 不给 `api.ai-bot.cc` 加 Cloudflare Access（设备令牌就是门禁；Access 会挡 API 客户端）。
- 凭据：Cloudflare API token / tunnel token / account id 只存 `/etc/bitbot/cloudflare.env`（0600），不进仓库、不进 `docs/`。
- 现有 `site/` 文案**本轮不改**：`bitbot.ai-bot.cc/m` 的对外口径仍是「已配对转发到本机」。若 P3 要把官方 Web 入口迁到 `app.ai-bot.cc`，届时另开 ADR 改 ADR 0015 与 `prove_public_site.js` 断言，不顺手改。

### D4 · 数据面（GitHub 私有仓）：路径级单写者，结构性不冲突

ADR 0017 D4 列的六条理由里，真正会坏事的只有「冲突 / 权限 / 秘密」三条；本决策逐条给出结构性解法，并以纯模块契约钉住（`hosts/shared/space_sync_layout.js`，`prove_space_sync_layout` 门禁）：

| 0017 的担忧 | 本 ADR 的解法 | 证据 |
|---|---|---|
| git 三方合并会冲突 | **路径级单写者**：每台设备只写 `sessions/<sid>/events/<deviceId>.ndjson`（独占、只追加）；跨端**没有共享的可写文件**；快照/收件箱命令/产物不可变（已存在不可再写，新版本换新文件：新 epoch / 新 rev）→ `pull --rebase` 不产生内容冲突 | `space_sync_layout.js` `writerOf/isImmutable/canWrite`；`prove_space_sync_layout` SSL-02/03/05 |
| 没有单写者原语 | 写者由**函数**决定而不是纪律：`writerOf(path)` 返回 `device:<id>` / `@owner` / `@compactor`；未知路径不可写。门禁静态断言两台设备的事件片段路径必不同、互不可写 | SSL-02/SSL-04 |
| 合并需定序 | `mergeEvents()`：按 `event_id` 去重 + 全序 `(lamport, device_id, seq)`，结果与输入顺序无关（确定性） | SSL-06 |
| 权限粒度 | fine-grained PAT（仅 1 个仓库 `bitbot-space`、Contents read/write、90 天过期）或 GitHub App 1h 短期令牌；可单独吊销 | D5 |
| 秘密进历史 | 用户数据仓禁放凭据：`scanForSecrets()` 键名门禁 + 同步客户端写前扫描；凭据只在控制面/本机 keychain | SSL-07 |
| 延迟/可达性 | 同步不是实时：桌面用本机 `git` CLI（有 `git` 即可）；PWA 用 GitHub REST Git Data API 单次多文件 commit；轮询 `15–30s` 或切前台触发；界面必须显示「上次同步时间 / 失败原因」，不假装已同步；国内可达性差时提示配代理 | 设计文档 §4.5 |
| 服务条款 | 私有仓只存用户自己的数据、同步频率低（一轮对话聚合 1 次 commit）、仓库建议 <1GB、单文件 <100MB（大产物放 Release 资产/OSS，仓里放引用） | 设计文档 §4.6 |

仓库布局（`bitbot-space`，私有）：

```
space.json                                   # @owner：{schema, name, space_id, repo, created_at}
sessions/<sessionId>/
  meta.json                                  # @owner：标题/创建时间
  events/<deviceId>.ndjson                   # device:<deviceId>：只追加
  snapshots/000001.json                      # @compactor：不可变，新 epoch 换新文件
  artifacts/<deviceId>/<artifactId>/<rev>.<ext>   # device:<deviceId>：不可变
inbox/<targetDeviceId>/from-<fromDeviceId>-<n>.json  # device:<from>：一次性命令（发消息/审批/取消）
```

- 事件行最小字段：`event_id`、`device_id`、`lamport`、`seq`、`type`、`at`、`payload`。
- 「实时性」由控制面轻量通知补偿（可选）：数据仍只走 GitHub；控制面只发「仓库有新 commit」的触发（不携带内容）。
- 与 ADR 0017 的托管 runtime 模式共存：`server` 数据根（`data/` 在服务器）保留为「整机托管」选项；`repo` 数据根（GitHub）为默认多端模式。同一空间二选一，不双写。

### D5 · GitHub 引导（必须让用户 3 步内配好，且失败说人话）

入口：**桌面首启向导第 1 步**「连接你的 GitHub 数据仓库」+ 设置 →「数据仓库」；Web/PWA 登录后同页。

| 步骤 | 界面 | 实际动作 |
|---|---|---|
| 0 | 说明卡：为什么是 GitHub（数据归你、随时可导出；我们不在云端存对话） | 纯文案（三语） |
| 1 | 两个按钮：**一键授权（GitHub App / Device Flow，推荐）** ｜ **粘贴 fine-grained PAT（v1 先做）** | PAT 引导页逐项写清：GitHub → Settings → Developer settings → Fine-grained tokens → 选/建仓库 `bitbot-space` → Repository permissions: Contents = Read and write → 过期 90 天 |
| 2 | 校验进度：`GET /user`（显示 @login）→ 仓库不存在则 `POST /user/repos` 建私有 `bitbot-space`（或让用户选已有仓库）→ 写探针 `space.json` commit → 读回 | 全成功才显示「已连接 · 刚同步」；任何一步失败显示人话原因 + 重试 |
| 3 | 完成 | token 存本机：桌面 `safeStorage`（keychain）/ PWA `localStorage`（提示风险）；控制面**默认不存** token |

- **未连接 GitHub**：桌面仍是完整「仅本机模式」；Web/PWA 与多端入口显示「多端同步需要先连接 GitHub 私有仓」+「去连接」按钮，不假装已同步。
- **PAT vs GitHub App**：v1 先做 fine-grained PAT（零注册、当天可跑通）；P2 换 GitHub App Device Flow（用户输 8 位码，端上不再碰长寿命 PAT）。两者共用同一个「连接校验」状态机。
- 三语文案进 `hosts/desktop/i18n_dict.js`；向导界面按 `harness/skills/botark-design/SKILL.md`（改 UI 前必读，本轮不写 UI）。

### D6 · 红线不破

- `site/`、`scripts/deploy_public_site.sh`、`scripts/prove_public_site.js`、ADR 0015 的 `bitbot.ai-bot.cc` 记录：**本轮不动**，`prove_public_site` 必须仍绿。
- `runtime_server.js` 行数棘轮（AH-05）不碰：控制面是新模块 `cloud_control_server.js`，不接线现有 runtime。
- 凭据不复用 `BITBOT_RUNTIME_TOKEN`：控制面用自己的 `CONTROL_TOKEN`（env），与 runtime 的 admin token 隔离。
- 云服务器绝不保存用户实际数据；数据面文件不得包含秘密（`scanForSecrets`）。

## 拒绝的替代

- **全量用户数据放云服务器 `data/`**（ADR 0017 D1 原方案）：用户已明确否掉；云服务器只留配置。
- **Cloudflare D1 / R2 / KV 当用户数据面**：用户已选 GitHub；R2 还引入新的存储账单与迁移。
- **服务端数据库做多端单写者（又回到 0017）**：同上。
- **把 GitHub 当实时消息总线（每消息一 commit）**：commit 太碎、触发限流；改为「一轮对话聚合一次提交 + 可选控制面触发通知」。
- **把 PAT 存到服务器再下发**：丢 token 等于丢仓；v1 只存端上，云端不落。

## 后果

- 正面：数据归用户（可 clone/导出/删仓）；云端只存配置，泄露面小；多端一致靠路径契约而非同步算法；`api.ai-bot.cc` 独立子域，不碰现有 `bitbot.ai-bot.cc` 与 `site/` 门禁。
- 代价：非实时（轮询 15–30s，依赖 GitHub 可达性）；需要用户有 GitHub 账号并完成一次授权；大产物不能进仓；`prove_space_sync_layout` 需长期守住路径契约。

## 验收（本轮已落 / 规划中）

- 本轮：`node scripts/prove_space_sync_layout.js` 全绿（SSL-01..SSL-10）；`node scripts/prove_public_site.js` 仍绿；`scripts/gate.js` 已登记。
- 规划中：P1 控制面 API + `api.ai-bot.cc` Tunnel 打通（`curl https://api.ai-bot.cc/healthz` 200）；P2 桌面 GitHub 向导（真机连一次私有仓）；P3 PWA 用 GitHub API 读同一仓库。

## 需要用户提供 / 拍板（拿到即可开工 P1）

1. **阿里云 ECS**：公网 IP（或告诉我无需直连、只用 Tunnel）、SSH 用户与登录方式（密钥/密码）、系统与架构（Ubuntu 22/24？x86_64/arm64）、是否已 ICP 备案（Tunnel 方案不阻塞，仅影响将来直连）。
2. **Cloudflare**：是否允许在本机用现有 wrangler 登录态创建新 Tunnel（`cloudflared tunnel create`）或将 zone `ai-bot.cc` 的 DNS 编辑权限给我（需要 Zone:DNS Edit 的 API Token）；或者你自己在面板按设计文档 §3 建 `api.ai-bot.cc` 的 Tunnel 路由。
3. **GitHub**：v1 用 fine-grained PAT 先跑通可以吗？（若要 GitHub App Device Flow，需要你注册一个 GitHub App 并提供 Client ID）
4. 默认私有仓名用 `bitbot-space` 可以吗？

## 实施进展（2026-12-20 第 232 轮，已收到用户答复）

- 用户提供：阿里云 ECS `120.79.221.113`（已备案）；Cloudflare 本机已有登录态/凭据；GitHub 仓库 `https://github.com/JXzfluser/bitbot-space`（私有，已确认）。
- 已做：`cloudflared tunnel create bitbot-api` + `tunnel route dns bitbot-api api.ai-bot.cc`（隧道 id `7f9d457b-b223-467a-a221-029332d0d6f3`，CNAME 已解析到 Cloudflare）；GitHub 仓库已提交 `space.json`（`space_id: space-jxzfluser`）/`README.md`/`.gitignore`；控制面 `hosts/shared/cloud_control_server.js` + 63 条门禁 + systemd/env/cloudflared 模板 + `deploy/control/README.md`。
- 待做 / 阻塞：ECS 上部署控制面与 cloudflared（⏸ 等 SSH 授权：把本机 `~/.ssh/id_ed25519.pub` 加到 ECS `authorized_keys`，或提供 SSH 用户名+密码/端口）；Cloudflare 面板 Cache bypass / WAF 限速 / SSL strict 规则；P2 GitHub 同步客户端与桌面引导向导。


## 实施进展（2026-12-20 第 233 轮，服务器上线完成）

- 用户在本机豆包浏览器登录阿里云 → 用轻量应用服务器控制台「命令助手」下发一次性命令（`c-sz076m5hi87jz7k`，名 `bitbot-add-ssh-key-20261220`）把本机 `ssh-ed25519` 公钥幂等写入 `/root/.ssh/authorized_keys`；随后 `ssh root@120.79.221.113` 免密登录成功。目标机实为**轻量应用服务器**（实例 `37eeeff3fdde4a07be3f992ebd767a0b` / Moltbot-lyle，华南1深圳，Alibaba Cloud Linux 3.21.04，Node v24.21.0，cloudflared 2026.10.0 已预装）。
- 已部署（按 `deploy/control/README.md`，实际步骤回填在其 §8）：`/opt/bitbot/hosts/shared/{cloud_control_server,runtime_devices,space_sync_layout}.js`；`/etc/bitbot/control.env`（0600，随机 `CONTROL_TOKEN`）；`bitbot-control.service` enabled + active（127.0.0.1:18770，RSS ≈ 35 MB）；`/etc/cloudflared/{config.yml,7f9d457b-b223-467a-a221-029332d0d6f3.json}`（0600）→ `cloudflared.service` enabled + active（4 条 QUIC 连接注册）。
- 公网验收：`https://api.ai-bot.cc/healthz` → 200 `{"ok":true,"service":"bitbot-control","version":1,…,"bootstrapped":false}`；`/v1/public-info` → 200；`/v1/config`、`/v1/space/status` 无令牌 → 401；`POST /v1/space/login` 未知成员 → 401 `invalid_credentials`；未知路由 → 404。`www.ai-bot.cc`/`ai-bot.cc` 仍 200；`bitbot.ai-bot.cc` 仍 530（未动，ADR 0015 锁定）。
- 待办：`space.bootstrap`（等用户设 ≥10 位口令；绑定码在服务器 `/opt/bitbot/control/bootstrap.txt` 0600，不贴聊天）；Cloudflare 面板三条规则（Cache bypass / WAF 限速 / SSL strict）；P2 GitHub 同步客户端与桌面引导向导。
- 容量风险：2 GiB 内存 available ≈ 270 MB、根分区 89%，同机还跑 nginx/aihot/paperclip/postgres/mongo/omniroute 等；控制面仅 ~35 MB，可共存，但不宜再加重型服务。

## 实施进展（2026-12-20 第 234 轮，P2 数据面客户端 + 桌面 IPC 落地）

- `space.bootstrap`：随机 28 位口令建 owner `zfl` 与设备「桌面 · MacBook」；`/v1/public-info` 返回 `bootstrapped:true`；凭据在本机 `~/.bitbot/space-owner.json`（0600，不入仓、不入聊天），服务器 `bootstrap.txt` 已自动删除。
- `hosts/shared/space_sync_client.js`（新）：本机 `git` CLI 封装（clone/fetch/pull --rebase/commit/push，`execFile` 不经 shell）+ `space_sync_layout` 契约读写（设备片段追加、快照/meta 仅 owner、收件箱一次性）+ `mergeEvents` 全序合并 + 写前 `scanForSecrets` + 冲突不覆盖（rebase 失败即中止并标 conflict）+ `connectGithub`（fine-grained PAT `/user`→`/repos`→缺仓建私有仓→缺 `space.json` 初始化→读回校验）。token 只进一次性 `GIT_CONFIG_*` 环境变量，不进 remote URL / `.git/config` / 日志。
- 桌面：`hosts/desktop/ipc/space_sync.js` 四通道（`bitbot:space:sync:{status,connect,now,disconnect}`），`preload.js` 暴露 `bitbot.space.sync.*`；本地仓 `<userData>/space-repo`，状态/令牌在 `<userData>/space-sync/`（`safeStorage` 加密 0600，不支持加密时明示降级）；未连接如实显示 `local-only`。
- 门禁：`scripts/prove_space_sync_client.js` 69/0（含本机裸仓两设备回环：克隆/追加/合并/快照/写者边界/收件箱/推送冲突/connectGithub 九态/IPC 冒烟），已登记 `gate.js`；关联门禁 `prove_cloud_control` 63/0、`prove_space_sync_layout` 61/0。
- 未完成：桌面向导/设置页 UI 与三语文案（第 235 轮）；控制面 `bind-repo`/`invite`/`redeem`/`POST /v1/config`；本机直连 `github.com:443` 超时，真机 git 写入验收待网络可用或第二台设备。

## 实施进展（2026-12-20 第 235 轮，桌面 UI：设置 → 数据仓库 + 侧栏同步状态条）

- `hosts/desktop/features/space_sync.js`（新）：只经 `window.bitbot.space.sync` 通信、不改 `app_main.js`——动态挂「数据仓库」页签（在高级折叠开关前）、`#st-space` 面板（在 `#settings-anchors` 后）、侧栏底部 `#space-sync-strip`；未连接展示 PAT 五步引导 + 密码框 + 校验并连接；已连接展示仓库/设备/上次同步 + 立即同步/断开；其它页签被点或设置重开自动复位本面板；`bitbot:lang` 重绘。
- `hosts/desktop/features/space_sync.css`（新）：只用 Sand token（`--ark-*` / `--accent` / `--line`），`audit_style` 0 违规。
- `hosts/desktop/i18n_dict.js`：新增 40 键 × 三语（zh-CN / zh-TW / en）；`index.html` 引入 CSS 并升 `features/index.js?v=20261222a`；`features/index.js` 加 `import "./space_sync.js"`。
- 门禁：`scripts/prove_space_sync_ui.js` 36/0（自带最小 DOM 桩真跑模块：挂载/未连接/空令牌/连接中/成功/同步成功与网络失败/令牌无效/断开/切语言/其它页签收起/静态与三语契约），已登记 `gate.js`；`prove_copy_contract` 16/0、`verify_ui` 4/4（AH-05 为既有基线红，本轮未触碰 runtime_server.js / app_main.js）。
- 未完成：真机 Electron/CDP 走查截图；控制面 `bind-repo` / `invite|redeem` / `POST /v1/config`；真机 GitHub 写入验收；Cloudflare 面板规则。

## 实施进展（2026-12-20 第 236 轮，控制面补路由：bind-repo / invite+redeem / POST config）

- `hosts/shared/cloud_control_server.js`：新增 `POST /v1/space/bind-repo`（owner 设备绑定 `owner/repo`，匿名 GitHub API 校验，私有仓须 `allow_private:true` 且回 `verified:false`，写回 `space.json`）、`POST /v1/space/invite`（8 位一次性加入码，TTL 默认 600s，`invites.json` 0600 只存 sha256）、`POST /v1/space/redeem`（匿名 + 限速，凭码建 `role=member` 成员并签发 `bbd_` 设备令牌，邀请即焚）、`POST /v1/config`（owner 设备 + `CONFIG_WRITE_WHITELIST` 白名单 + 秘密键名 `scanForSecrets` 拒写 + `deepMerge` 落盘 0600，响应仍脱敏）；owner 成员行新增 `device_ids` 记录其所有设备（bootstrap + 后续 login）。新增内置依赖 `https`（仅用于 `defaultGithubRepoCheck`，5s 超时，可注入替换）。
- `scripts/prove_cloud_control.js`：63 → 111 断言（CC-14..CC-17），CC-13 依赖白名单补 `https`。
- 部署：已同步服务器并重启，公网 `https://api.ai-bot.cc/healthz` 200；服务器本机实测新路由鉴权/白名单/私有仓绑定均符合预期。
- 未完成：桌面 UI 对邀请/成员/配置写入的入口；真机 CDP 走查；真机 GitHub 写入验收（本机 `github.com:443` 超时）；Cloudflare 面板规则。

## 实施进展（2026-12-20 第 237 轮，桌面控制面客户端 + IPC 通道）

- 新增 `hosts/shared/space_control_client.js`：零依赖控制面客户端，封装 `publicInfo` / `getStatus` / `invite` / `redeem` / `bindRepo`；`bbd_` 控制令牌只进 Authorization 头；网络失败归一 `network`，服务端错误码透传；fetch 可注入。
- 桌面 IPC `hosts/desktop/ipc/space_sync.js` 增四通道 `bitbot:space:control:{status,invite,join,bindRepo}`；控制令牌独立加密存储（与 GitHub PAT 分离），`join` 落 `state.control`，`disconnect` 双清；`preload.js` 暴露 `bitbot.space.control.*`。
- 门禁：`prove_space_control_client` 40/0（CSC-01..CSC-05，注入假控制客户端冒烟）；回归既有门禁不增红。
- 未完成：设置页 UI 表单与三语；真机 CDP 走查；真机 GitHub 写入验收；Cloudflare 面板规则。

## 实施进展（2026-12-20 第 238 轮，账号体系 UI 闭环）

- 控制面客户端 / IPC / preload 补 `login`（匿名 `/v1/space/login`；成功后与 `join` 共用 `acceptControlToken` 存控制令牌并写 `state.control`）。
- `hosts/desktop/features/space_sync.js` 在「设置 → 数据仓库」加「账号与成员」卡：未连接 = 登录/加入码双模式表单；已连接 = 角色徽章 + 昵称，owner 可邀请成员（8 位一次性码 + 有效时间）与绑定仓库（私有仓勾选 → `allow_private`），成员仅显示说明。
- `i18n_dict.js` 新增 49 键 × 三语并补上漏掉的 `spaceSyncErrGeneric`；`space_sync.css` 增段控/加入码/复选样式（仅 token）。
- 门禁：`prove_space_sync_ui` 57/0、`prove_space_control_client` 50/0；`verify_ui` 4/4（AH-05 既有红未触碰）。
- 未完成：真机 CDP 走查与端到端（需网络/第二台设备）；控制面「退出登录」与成员列表展示；Cloudflare 面板规则。

## 实施进展（2026-12-20 第 239 轮，账号体系收尾：成员列表 + 退出账号）

- 成员列表**复用** `GET /v1/space/status`（已认证设备可读、服务端已脱敏），不新开 `/v1/space/members`，服务器零改动零重部署；桌面 IPC `bitbot:space:control:members` 做字段白名单映射。
- `bitbot:space:control:logout`：只清控制令牌与 `state.control`，保留 GitHub 数据面字段（`owner/repo/branch/deviceId`）；控制面不提供设备自助吊销，服务端令牌吊销仍走 admin 的 `/v1/space/revoke`（owner 侧吊销留待评估）。
- UI：设置 → 数据仓库「账号与成员」卡增「空间成员」列表（`memberId` 标「你」+ 角色徽章）与「本机登录 → 退出账号」；新增 10 键 × 三语；`space_sync.css` 仅 token。
- 门禁：`prove_space_sync_ui` 64/0、`prove_space_control_client` 60/0；`verify_ui` 4/4（AH-05 既有红未触碰）；公网真实 `/v1/space/status` 实测 200。
- 未完成：真机 CDP 走查与端到端；owner 侧设备吊销；Cloudflare 面板规则。

## 实施进展（2026-12-20 第 240 轮，真机 Electron/CDP 走查 + 侧栏状态条挂载修复）

- 新增真机走查脚本 `scripts/walk_space_account_ui.mjs`（隔离 user-data-dir / repo 根；01 未连接 → 02 owner 真实公网 status → 03 退出账号 → 04 成员态桩控制面），`WALK PASS`，截图落 `artifacts/space-account-walk/`。
- 真机发现并修复 P0：`grok-ui` 外壳下旧 `#sidebar-footer` 整块 `display:none`，`#space-sync-strip` 不可见；`features/space_sync.js` `mountStrip()` 优先挂进可见的 `#ark-sb-footer`（⚙ 之后、📱 之前），无则回退旧底栏；`space_sync.css` 只加紧凑胶囊覆盖（仅 token）。
- 真实入口：⚙ `#ark-sb-settings` → 设置 → 「数据仓库」；点状态条直接打开该页签。
- 门禁：`prove_space_sync_ui` 65/0（SU-11 增挂载静态断言）；其余回归全绿；`verify_ui` 4/4（AH-05 既有红未触碰）。
- 未完成：owner 侧设备吊销；真机端到端（受 `github.com:443` 超时制约）；Cloudflare 面板规则（需用户授权）。

## 实施进展（2026-12-20 第 241 轮，对话数据 ⇄ GitHub 共享空间双向同步）

- 新增 `hosts/shared/space_conversation_bridge.js`（会话 ⇄ 事件纯映射：`session.created`/`session.title`/`message.added`，消息 id 跨端去重、`ord` 保序、`bot_id` 归属）。
- `sessions.js` 增 `mergeRemote`（按会话 id 合并、消息只增不改）与 `subscribe`（落盘通知）。
- `ipc/space_sync.js` `sync:now` 改为双向 `syncConversations()`（pull → 推送本机缺的事件 → 拉取合并仓库会话 → 广播 `bitbot:sessions-changed`）；会话落盘去抖 4s 自动推、每 60s 兜底拉；修 `statusPayload` 用 `cloned` 判连接，不再谎报「仅本机模式」。
- UI 同步完成提示改为「已同步：上传 X 条，收到 Y 条」（三语）。
- 门禁：新增 `prove_space_conversation_sync` 50/0（含两台设备真 IPC + 裸仓回环）；回归全绿；`verify_ui` 4/4（AH-05 既有红）。
- 未完成：真机 GitHub 写入验收（`github.com:443` 超时）；手机端读取同一仓库的页面。

## 实施进展（2026-12-20 第 242 轮，手机只读代理 `/m` + 线上 owner 权限 P0 修复 + GitHub 读令牌）

- 控制面新增 `GET /m`（`space_mobile_page.js` 渲染的自包含只读手机页：账号/加入码登录 → 会话列表 → 对话正文，localStorage 存 `bbd_`，textContent 渲染，CSP 仅内联+同源）、`POST|GET /v1/space/github-token`（owner 设备 + write scope；校验后落 `dataDir/github.json` 0600，永不回显）、`GET /v1/space/conversations[/<id>]`（已登录读 scope 设备；`space_github_read.js` 只用 GET 读 GitHub Contents/Blob → `mergeEvents` + `fromEvents` 现场合成；不缓存不落盘）。
- 线上 P0：第 233 轮 bootstrap 的 owner 行缺 `device_ids` → 真实 owner 设备 owner_only 全 403。`migrateOwnerDeviceIds()` 启动幂等回填，已部署生效。
- Cloudflare Tunnel 改 `protocol: http2`（ECS 本机公网路径稳定）；发 `scripts/space_set_github_token.js`（`--from-gh` 已在线上配置：`configured:true`，仓库 `JXzfluser/bitbot-space` 私有）。
- 真机 E2E：`scripts/space_push_via_github_api.js` 把本机 2 条真实对话推入私有仓（5 条事件，幂等），公网控制面读回一致；`scripts/walk_space_mobile_page.mjs` 真浏览器手机视口走查 `MOBILE WALK PASS`。
- 门禁：新增 `prove_space_mobile_read` 62/0（SMR-01..SMR-10 + 线上 P0 回归 SMR-11）并登记 gate；回归 `prove_cloud_control` 111/0、`prove_space_conversation_sync` 50/0、`prove_space_sync_client` 69/0、`prove_space_control_client` 60/0、`prove_space_sync_ui` 65/0。
- 未完成：桌面端 git 失败时降级 REST 直推；线上令牌换 fine-grained 只读 Contents PAT；手机页搜索/分页；owner 侧设备吊销；Cloudflare 面板规则。

## 实施进展（2026-12-20 第 243 轮，git 通道网络失败时 REST 直推兜底接入桌面同步链路）

- 新增 `hosts/shared/space_github_api_push.js`（纯模块）：GitHub REST Contents/Blob 直推 `sessions/<id>/events/<deviceId>.ndjson`，复用 `bridge.planPush` 去重 + `layout.mergeEvents` 合序 + `scanForSecrets` 护栏；fetch 可注入；幂等只追加本设备片段；错误码归一（network/auth/not_found/rate_limited/api_failed/secret_blocked/…）。
- `ipc/space_sync.js`：git 失败按 `classifyGitError` 归类，仅 `network` 且 pusher 可用时降级 REST 直推；auth/conflict/普通 git 失败不降级；pull 网络失败记 `pullNetwork` 跳过本轮远端合并，继续兜底推送；降级成功清陈旧 `lastError`；summary 带 `degraded/fallbackEvents/pullNetwork`。
- `space_sync_client.js`：`appendEvents` 失败结果补透传 `detail/message`，使上层能拿 stderr 做网络归类。
- 边界：降级只覆盖推送方向；pull 网络失败时远端合并本轮跳过，git 恢复后自动补齐；生产兜底复用桌面已存 PAT；手机页仍只读。
- 门禁：新增 `prove_space_api_push` 28/0（AP-01..AP-09）；回归全绿（conversation 50/0、client 69/0、control 60/0、ui 65/0、mobile 62/0、cloud_control 111/0、layout 61/0、desktop_start 12/0、app_identity 36/0）；AH-05 既有基线红未触碰。
- 未完成：线上令牌换 fine-grained 只读 Contents PAT；手机页搜索/分页/发消息；owner 侧设备吊销；Cloudflare 面板规则。

## 实施进展（2026-12-20 第 244 轮，真机联网验收 + 真实 App 接入修复）

- 新增 `scripts/space_real_sync_accept.js`（手动真机验收，不进 gate）：真实令牌 + 真实私有仓 + 临时 userData，跑默认 git 通道、REST 兜底（临时分支，用完删除）、REST 推真实 main → 线上控制面 `/v1/space/conversations` 读回 → Contents DELETE 清理；16/0 通过。
- `ipc/space_sync.js`：REST 兜底 up-to-date（`fr.events===0`）不再虚报推送与 degraded；走过兜底后调 `space_sync_client.resetLocalToOrigin()` 回退本地镜像（summary 增 `mirrorReset`），避免 git 恢复后同路径片段冲突；`sync:connect` 重建 state 时保留 `prev.control`（此前会抹掉已登录账号身份，真机现场暴露：zfl/owner → 匿名 member）；`clientLib` 可由 `ctx.clientLib` 注入。
- `hosts/shared/space_sync_client.js`：新增 `resetLocalToOrigin()`。
- `scripts/prove_space_api_push.js` 扩 AP-10/AP-11 → 40/0；`prove_space_control_client.js` 增 CSC-07 → 64/0。
- `.gitignore` 忽略开发态落在仓库根的 `/space-sync/`（state + token.enc）与 `/space-repo/`（镜像）。
- 真实 App：重启加载新代码后经 CDP 登录 owner `zfl` 并连接 `JXzfluser/bitbot-space`，`sync.now` pulled 成功、0 失败，账号态保持 owner。
- 未完成：线上读令牌换 fine-grained 只读 Contents PAT；手机页增强/发消息；owner 设备吊销；Cloudflare 面板规则；既有 backlog。

## 实施进展（2026-12-20 第 245 轮，桌面端账号体现）

- `features/space_sync.js`：侧栏底栏状态条在控制面已登录时显示头像首字 + 昵称 + 角色（`title/aria` 带角色与同步时间），未登录退回同步状态文案；设置「账户」页签标题下注入 `#space-account-summary` 多端账号卡（头像/昵称/角色徽章/已连接仓库与最近同步/「管理账号与同步」→ 账号与同步页签；未登录显示「未登录多端账号」+「去登录 / 连接」）。
- `i18n_dict.js`：`tabSpaceRepo`/`spaceSyncTitle` 更名「账号与同步」；新增 8 个 `spaceSyncAcct*` 键 × 三语。`space_sync.css` 头像/角色/账号卡样式全 token。`index.html` 版本 `20261225c`。
- 真机重载暴露 `HTMLCollection.indexOf` 不存在导致 boot 中断（门禁桩为数组未覆盖），改 `Array.prototype.slice.call` 修复。
- 门禁：`prove_space_sync_ui` 74/0（新增 SU-20 9 条）；`verify_ui` 4/4（AH-05 既有红）；回归全绿；真机截图 `artifacts/space-account-walk/245-*.png`。
- 未完成：线上 GitHub 读令牌换 fine-grained 只读 PAT；owner 多设备吊销；手机页增强；桌面 REST 降级拉取；既有 backlog。

## 实施进展（2026-12-20 第 246 轮，移动端远程控制与账号体系对齐）

- `features/space_sync.js`：`#mobile-control-modal` 的 `.bb-sheet` 内、`.mc-grid` 前注入 `#mc-account-band`（多端账号带）：已登录=头像首字/昵称/角色徽章/控制面已登录设备（标本机、重名编号、超 4 台折叠、排除已吊销，复合同一份 `space.control.members` 快照）+「账号与同步」按钮（关弹窗并跳页签）；未登录=「未登录多端账号」+ 配对只记本机的说明 +「去登录 / 连接」；弹窗可见时自动刷新。`space_sync.css` 新增账号带样式并加 ≤640px 紧凑规则。
- `i18n_dict.js` 新增 9 个 `mcAccountBand*` 键 × 三语；`index.html` 升 `?v=20261225d`。
- `space_mobile_page.js`：登录后顶部 `#who-bar` 显示头像/昵称/空间主人·成员；登录页与未授权提示对齐当前页签「账号与同步」；仍只读、textContent、无令牌。已备份并部署 ECS `/opt/bitbot/hosts/shared/space_mobile_page.js`，重启 `bitbot-control`，公网 `/m` 验证含 `id="who-bar"`。
- 门禁：`prove_space_sync_ui` 81/0（+SU-21 7 条）、`prove_space_mobile_read` 64/0（+2），`verify_ui` 4/4（AH-05 既有红），回归全绿；`e2e_desktop_mobile_control` 14/1（MC-09 窄窗回归已修；MC-06 遮罩为 macOS 标题栏点 (4,4) 环境红，底部遮罩实测可关）。
- 未完成：远程控制通道与账号令牌尚未打通（手机远程控制仍走配对码/本地设备名册）；本地名册里已吊销项堆积；owner 设备吊销；fine-grained 只读 PAT；手机页增强。

## 实施进展（2026-12-20 第 247 轮，远程控制域名生效 + 弹窗布局按 botark-design 修复）

- 域名链路：`bitbot.ai-bot.cc` 走本机具名隧道 `bitbot-desktop` → `http://127.0.0.1:18765`（桌面 `cn_inbound_server`，仍遵守 ADR 0015「只转发用户自己启动的机器」）；本轮启动隧道后 `/health` 200、弹窗「公网可用 / 浏览器远程页」显示 `https://bitbot.ai-bot.cc/m`。隧道配置 `data/desktop/cloudflared/config.yml` 含本机路径，不入仓。
- 根因与修复：`features/model_center.css` 通用 `.mc-card/.mc-state/.mc-note` 与远程控制弹窗同名类碰撞（`.mc-state` 被压成 nowrap 胶囊，状态文字与按钮重叠）；在 `features/space_sync.css` 以 `#mobile-control-modal` 作用域按 Sand token 收回，弹窗 `--sheet-w: 920px`、副标题不限宽；设备名册行改两行网格、列表限高 360px 滚动；`space_sync.js` `watchRosterOrder` 仅重排 `#mc-roster-list` 子节点让有效设备在前（不丢行、不改 `app_main.js`）。
- `index.html` 升 `?v=20261225e`；`prove_space_sync_ui` 84/0（新增 SU-22 3 条，测试桩导出 `MutationObserver`）；`e2e_desktop_mobile_control` 14/1（MC-09 通过；MC-06 macOS 标题栏环境红）；`verify_ui` 4/4（AH-05 既有红）。
- 未完成：隧道保活/配置模板；owner 侧设备吊销；本地名册与账号设备合并；fine-grained 只读 Contents PAT；桌面降级拉取；手机页增强。

## 实施进展（2026-12-20 第 248 轮，账户页去冗余 + 已吊销设备移除 + 更新源阿里云规划）

- 账户：`space_sync.js` 隐藏设置 → 账户里的旧「本机配置档案」多档案表单（不是多端账号，不再占主位），标题改「通知邮箱（仅本机）」只保留邮箱 + 保存；无 active local profile 时自动建默认「本机」承载定时任务「发我邮箱」的收件地址。后端 `accountSignIn/accountSetEmail` 保留兼容。
- 设备移除：`device_roster.js` 新增 `removeFromRoster`（仅已吊销记录可移除），新增 IPC 域 `ipc/device_roster.js`（`bitbot:devices:remove`，自动装配）与 `preload.devices.remove`；`space_sync.js` 在已吊销行补「移除」按钮（有效行仍需先吊销），移除后同步删行/空态并刷新入站设备表。
- 更新源：建议走阿里云 OSS + CDN 自定义域名，不放控制面 ECS（内存 204MiB 可用、磁盘余 12G）；`ota.js` 已有 generic feed 环境变量，待 feed 上线切 `build.publish` 为 generic 重新打包，详见 `docs/desktop-release.md`。
- 门禁：`prove_space_sync_ui` 89/0（+SU-23/24）、`prove_cn_device_roster` 7/0（+EV-7）、`prove_runtime_parity` 15/0、`verify_ui` 4/4（AH-05 既有红）、e2e 14/1（MC-06 环境红）。
- 未完成：控制面 owner 侧设备移除（`POST /v1/space/devices/revoke`）；OSS 更新源创建与首版上传；隧道保活；fine-grained 只读 PAT；桌面降级拉取。

## 调整（2026-12-20 第 249 轮，更新源按用户决定改走 GitHub Releases）

- 用户提出「更新包放到这个仓库的 GitHub 不就好了？」核对：`JXzfluser/Bit-Bot` 为 public 仓库，`hosts/desktop/package.json` 的 `build.publish` 已是 github provider，`ota.js` 打包后读 `resources/app-update.yml` 直接走 GitHub Releases，无需额外 Bucket/域名/令牌。
- 结论：更新源以 GitHub Releases 为默认，对话数据仍在私有仓 `JXzfluser/bitbot-space`，两者分离；阿里云 OSS + CDN（`releases.ai-bot.cc` via `BITBOT_UPDATE_FEED_URL`）降级为国内网络下载慢时的加速备选，控制面 ECS 仍不放大文件。
- 待办：真正发一版 Release 资产并验证打包版「检查更新」；补齐签名/公证。

## 实施记录（2026-12-20 第 249 轮，测试 bot 搜索降级修复 + 同步反馈）

- 测试 bot 回答异常根因：`BITBOT_SEARCH_PROVIDER=tavily` 但缺 `BITBOT_SEARCH_API_KEY`，`webSearch` 中文 query 降级到固定科技 RSS 并把无关条目当搜索结果；已把无 key 公共源分支改为相关度阈值过滤，无相关时诚实返回 `search_key_not_configured`（不返回空 sources 假成功）。
- 「立即同步」其实已同步：测试 bot 会话 7 条事件已在 `JXzfluser/bitbot-space` `6a953867`；UI 改为 0/0 时提示「已是最新：本机 N 段对话都在 GitHub 空间里」，并给 GitHub 仓库外链；同步摘要新增 `localSessions/remoteSessions`。
- 待用户动作：配置搜索 API key 才能得到实时天气/新闻；后续主线仍是 owner 侧控制面设备移除与 GitHub Releases 首版。

