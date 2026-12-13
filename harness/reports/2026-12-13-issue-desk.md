# 第 53 轮：需求台 —— 把 issue 闭环做成产品里的一个页面

日期：2026-12-13　分支：`feat/b8-duty-review`

## 一、为什么做

第 52 轮把 issue 通道做出来了，但它只活在命令行。用户的原话是「怎么没体现在我的项目上」——
看不见就等于没交付。本轮把这个闭环搬进产品界面：**提一句 → 分工 → 开发 → 证据过关才关单**。

## 二、做了什么

| 文件 | 作用 |
| --- | --- |
| `scripts/issue_desk.js`（新，约 290 行） | 本地服务：`/`（页面）、`/api/issues`、`/api/open`、`/api/claim`、`/api/close`、`/api/version` |
| `hosts/web/issue.html`（新，约 300 行） | 需求台页面：计数、列表、详情、关单表单、提需求输入框 |
| `scripts/prove_issue_desk.js`（新） | 22 条断言，mock gh + 临时端口 |
| `scripts/issue_loop.js`（改 1 行） | 关单证据允许目录加 `hosts/web/` |
| `scripts/gate.js`（改） | 挂进 `gate --all`：63 → **64** |

页面上的阶段全部由 label 翻出来，前端不推断：`bot:queued`→待接、`bot:planned`→已分工、
`bot:building`→开发中、`bot:needs-info`→要你补一句、`bot:done`/已关闭→已关。

三个写动作（建单/认领/关单）一律 spawn `scripts/issue_loop.js`，页面不存第二份状态；
关单证据不合格返回 **409**（业务结论），不冒充 500。

## 三、热加载

- 每次 `GET /` 从磁盘重读页面，`cache-control: no-store`；
- 前端每 1.5s 拉 `/api/version`（mtime + sha1 前 12 位），变了自动 `location.reload()`；
- 没有构建、没有需要重启的模块状态——改文件即生效。

## 四、真机验证

本机起 `node scripts/issue_desk.js --port 7788`，headless Chrome 截图：计数「待接 0 / 已分工 0 / 开发中 1 /
要你补 0 / 已关 1」；列表里 #39 显示「开发中」+ 四个角色 chip，#37 显示「已关」；详情区读到真正文；
关单表单与按钮在位。截图为 `/tmp/desk.png`。

## 五、门禁

| 检查 | 结果 |
| --- | --- |
| `prove_issue_desk` | **22/0** |
| `gate --all` | **64/64**（33.9s） |
| `eval_wechat --all` | PASS |
| `harness_audit` | 47/0 |
| `check_harness` | 128/0 |

调试时自己踩的坑：断言把未关闭列表的顺序写死（实际按编号倒序）、mock 在 `reset()` 后没重写 `issue-39.json`
导致 `claim` 读不到单、`shapeIssues` 的角色断言取错了元素——三处都是测试写错，产品逻辑未变。

## 六、没做完

- **Projects 看板没建**：`gh` 只有 `repo` 权限，`read:project`/`project` 缺，需要一次 `gh auth refresh -s project`
  （浏览器授权）。所以这轮先把「项目界面」落在产品自己的需求台上。
- **App 内聊天直接建单**没做：需要把 `issue_loop open` 接成 Bot 的一个核心工具（改 `hosts/desktop` 与核心），
  现在入口是需求台顶部的输入框。
- 需求台还没挂进桌面左轨（要改 `runtime_server.js` 路由 + `nav.js`，而 `runtime_server.js` 里有 82 行
  更早的未提交改动，一动就会混进来）。
