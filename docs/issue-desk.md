# 需求台：把 issue 闭环做成产品里的一个页面

一句话：**提一句 → 分工 → 开发 → 证据过关才关单**，四步都在一个页面上看得见、点得动。

## 一、怎么起

```bash
node scripts/issue_desk.js --port 7788 --open
# 需求台 http://127.0.0.1:7788
```

只绑 `127.0.0.1`（这页能建单、能关单，不该被局域网里任何人碰到）。数据每 3 秒刷新一次。

## 二、页面上有什么

| 区块 | 真数据来源 | 动作 |
| --- | --- | --- |
| 顶部计数 | `gh issue list` 的 label | 待接 / 已分工 / 开发中 / 要你补 / 已关 |
| 左列 | 同上，未关闭按编号倒序、已关闭沉底 | 点一条看详情 |
| 详情 | issue 标题、正文、角色、`在 GitHub 打开` | 「认领」按钮（只有 `bot:planned` 可点） |
| 关单 | 表单：commit / 门禁名 / pass / fail / 改动文件 | 「判证据并关单」 |
| 提需求 | 输入框：一句话标题 + 背景 | 「建单」→ 带 `req` `bot:queued` 角色标签 |

阶段全部由 label 决定，前端不自己推断 `bot:queued` 以外的状态：

| label | 页面文案 |
| --- | --- |
| `bot:queued` | 待接 |
| `bot:planned` | 已分工 |
| `bot:building` | 开发中 |
| `bot:needs-info` | 要你补一句 |
| `bot:done` / 已关闭 | 已关 |

## 三、四个动作都直连唯一写者

页面不另存状态，四个接口都 spawn `scripts/issue_loop.js`，返回值原样透给前端：

- `POST /api/open` → `issue_loop open`
- `POST /api/claim` → `issue_loop claim <n> --apply`
- `POST /api/close` → `issue_loop close <n> --evidence <tmp>`
- `GET /api/issues` → `gh issue list --json …`
- `GET /api/pack?n=<n>` → 一条单的「包」：施工单（读 `harness/reports/issue-queue/<n>.md`）+ 证据（读 issue 评论里的 `<!-- bot:evidence issue=n -->`）
- `GET /api/patrol` → 巡检状态（间隔、上次跑的时间、接了几张）
- `POST /api/patrol` → `issue_loop drain --apply`：扫 `bot:queued`、出计划、认领、落施工单

关单判不过时返回 **409**（不是 500）：`rc=2` 是「证据不全、单不关」这个业务结论，不是服务器故障。

## 三之二、巡检：单进来了谁去接

页面顶部那条「自动巡检每 180s 扫一次」不是摆设，它背后是 `issue_loop drain`：

- 进程活着就每 `BITBOT_ISSUE_PATROL_SEC`（默认 180，最小 30）扫一次 `bot:queued`；
- 接到的单 **出计划 → 打 `bot:building` → 写一张施工单** 到 `harness/reports/issue-queue/<n>.md`（四角色、四条关单闸、开工命令）；
- **不自动关单**。关单仍然只走 `close` 的证据判定 —— 自动线只到「接单」和「施工单」，毕业证不自己发；
- 运行时挂载时一起启动（`startPatrol({round:"runtime"})`），日志在 `<data>/desktop/patrol/issue-patrol.log`；`BITBOT_ISSUE_PATROL=0` 可关。

## 三之三、施工单与证据都在页面上

巡检把单接走之后，人在页面上能看见 Bot 打算怎么做，以及上次交了什么：

- 点开一单，详情下面就是**施工单全文**（四角色分工 + 四条关单闸 + 开工命令），可折叠，附「复制关单命令」；
- 已关的单多一张**证据卡**：commit、各组门禁的 pass/fail、改了哪几个文件、产物几项；
- 两样都是**只读**：施工单读文件、证据读 issue 评论，页面不另存一份状态（`/api/pack` 全程不写 GitHub）。
- 没有施工单的单不报错，只写一句「巡检接单时会落一张到 …」——没做就是没做，不装作有。
- 支持 `?n=41` 深链：从聊天里贴个链接过来，落地就是那一单。

## 三之四、桌面 App 里也有一道门（第 57 轮）

对比：「产品里」以前指 web 壳（`hosts/web/index.html`）—— 那是浏览器看板，不是天天开的那只 App。

- 左轨「连接应用」下面多一项 **需求台**（`#app-rail-issue-desk`），点开是一个整屏面板；
- 面板里装的是**运行时同源的这一页**（`<iframe src="<runtime>/issue-desk/">`），所以建单/认领/关单/巡检/施工单/证据只有一份实现，不复制 UI；
- 输入框工具条多一颗 **提需求**（`#issue-from-draft`）：你正在打的那段话就是需求正文，点一下带着草稿进需求台（`postMessage` → 页面只填表单，不代点建单）；
- 地址只从 `window.bitbot.runtime.info()` 拿，没连上运行时就说「还没连上」，不猜端口、不装空列表；
- Esc 关闭；顶栏可「在浏览器打开」。

## 三之五、对话里的需求卡（第 58 轮）

第 57 轮只是把整屏页搬进 App，用户说「这不是我要的：应该是在对话里，识别好，给张卡片填内容」。
这一轮改成卡片，判据是**卡片不是页面的缩略图**：

- 卡是对话流里的原生节点（`#log` 里一个 `.bb-icard`），不是 iframe、不是浮层；
- 两条来路：发消息时识别（捕获阶段读输入框，**不拦发送**，卡可忽略）、工具条「提需求」拿当前草稿；
- 卡里改字 → 点「建单」→ 走内核方法 `issue.open`（服务端 spawn `scripts/issue_loop.js`，一份实现）；
- 建完即折起，只留 `#45 · 开发中` + 分工 + 施工单路径；状态每 5 秒读一次 `issue.get`，**关了就停**；
- 没连上运行时就不建单，直说「设置 → 运行时」，字不丢；读不到施工单就给空串，不编。

口径都在 `hosts/shared/issue_card.js`（纯函数），桌面壳与 `prove_issue_desk` 共用同一份。

## 四、热加载

- 页面每次 `GET /` 都从磁盘重读 `hosts/web/issue.html`，`cache-control: no-store`；改完刷新就变，不重启、不构建。
- 前端每 1.5 秒拉 `/api/version`（mtime + sha1 前 12 位），变了自动 `location.reload()`——你改文件，页面自己跟上。
- 服务端不需要 watch：没有编译产物，也没有需要重启的模块状态。

## 五、门禁

`scripts/prove_issue_desk.js` 38 条，mock gh + 临时端口，一个字节不发真 GitHub：

- D1–D3：label → 阶段、角色、计数、空订单不误判「已关」
- D4–D5：页面 200 且 `no-store`；改 HTML → hash 变、新字节立刻可取（热加载真的热）
- D6：`/api/issues` 真的调 `gh issue list`
- D7–D10：建单/认领/关单三条动作真走到 `issue_loop`；不合格证据 **409 且 `gh issue close` 没被调用**
- D11–D13：未知路径 404、无标题 400、gh 挂了 502 且不假装空列表、只认本机
- D14–D17：挂进产品 origin（前缀剥离、子路径页面/接口、403、302、壳里入口）
- D18–D21：巡检状态可读、「立即巡检」真认领并落施工单、一路不调 `gh issue close`、运行时自动启动

## 六、边界（D-030）

- 关单证据允许的目录：`harness/`、`docs/`、`scripts/`、`hosts/web/`、`hosts/shared/`。`hosts/desktop/`、`data/` 仍然不许碰（那里是大块未提交工作，动了就没法判断边界）。
- 证据里的 `changed` 清单**必须真在这笔 commit 里**（`git show --name-only` 核），贴一份好看的清单会被 `changed_not_in_commit` 拒掉。
- 这页挂到运行时 origin 后（`/issue-desk/`），只对本机或管理员令牌开放；公网默认 403，不静默降级成只读。
- 不 push、不开 PR；点「关单」只改 GitHub issue 状态，不动代码。
- 「对话里提 issue」目前是页面顶部那个输入框；要让 App 内聊天直接建单，还差把 `issue_loop open` 接成 Bot 的一个工具（核心里加工具，不在本轮）。
