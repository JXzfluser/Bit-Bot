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

关单判不过时返回 **409**（不是 500）：`rc=2` 是「证据不全、单不关」这个业务结论，不是服务器故障。

## 四、热加载

- 页面每次 `GET /` 都从磁盘重读 `hosts/web/issue.html`，`cache-control: no-store`；改完刷新就变，不重启、不构建。
- 前端每 1.5 秒拉 `/api/version`（mtime + sha1 前 12 位），变了自动 `location.reload()`——你改文件，页面自己跟上。
- 服务端不需要 watch：没有编译产物，也没有需要重启的模块状态。

## 五、门禁

`scripts/prove_issue_desk.js` 22 条，mock gh + 临时端口，一个字节不发真 GitHub：

- D1–D3：label → 阶段、角色、计数、空订单不误判「已关」
- D4–D5：页面 200 且 `no-store`；改 HTML → hash 变、新字节立刻可取（热加载真的热）
- D6：`/api/issues` 真的调 `gh issue list`
- D7–D10：建单/认领/关单三条动作真走到 `issue_loop`；不合格证据 **409 且 `gh issue close` 没被调用**
- D11–D13：未知路径 404、无标题 400、gh 挂了 502 且不假装空列表、只认本机

## 六、边界（D-030）

- 关单证据允许的目录从 `harness/ docs/ scripts/` 扩到 **加 `hosts/web/`**：页面属于产品界面，且这棵子树是干净的；`hosts/desktop`、`hosts/shared`、`data/` 仍然不许碰。
- 不 push、不开 PR；点「关单」只改 GitHub issue 状态，不动代码。
- 「对话里提 issue」目前是页面顶部那个输入框；要让 App 内聊天直接建单，还差把 `issue_loop open` 接成 Bot 的一个工具（核心里加工具，不在本轮）。
