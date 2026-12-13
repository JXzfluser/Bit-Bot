# 第 54 轮：需求台挂进产品 origin（整体闭环，不再是外挂页面）

日期：2026-12-13　分支：`feat/b8-duty-review`　相关 issue：#40

## 一、为什么

第 53 轮的需求台是独立一页（`127.0.0.1:7788`）：不同源、产品壳里点不到、要多起一个进程。
用户要的是「体现在我项目整体闭环」——外挂页面不算。

## 二、做了什么

| 改动 | 说明 |
| --- | --- |
| `scripts/issue_desk.js`（重构） | 抽出 `makeDeskHandler({mount})`；独立跑与服务端共用同一份 handler；页面改用相对路径 |
| `hosts/shared/runtime_server.js`（+25 行） | 挂 `/issue-desk` 与 `/issue-desk/*`；无斜杠 302；非本机且非管理员 → 403 `issue_desk_local_only` |
| `hosts/web/index.html`（+1 入口） | 顶栏「需求台」按钮，同源新标签打开 |
| `scripts/prove_issue_desk.js` | 22 → **30** 条：新增 D14–D17（前缀剥离、子路径页面与接口、运行时挂载与 403、壳里入口） |
| 前置提交 `c4fa938a` | `hosts/` 373 行更早的未提交改动（llm/runbooks/群重试/草稿箱）单独入库，做干净基线 |

## 三、真跑（不是断言）

```
$ BITBOT_RUNTIME_PORT=18811 BITBOT_DATA_ROOT=/tmp/desk-rt BITBOT_RUNTIME_ALLOW_ANON=1 \
  node hosts/shared/runtime_server.js
[runtime] listening http://127.0.0.1:18811  data=/tmp/desk-rt  methods=129

$ curl -s -o /dev/null -w "%{http_code} %{redirect_url}" http://127.0.0.1:18811/issue-desk
302 http://127.0.0.1:18811/issue-desk/

$ curl -s http://127.0.0.1:18811/issue-desk/api/issues
{"ok":true,"issues":[{"n":39,…}]}

$ curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:18811/issue-desk/api/nope
404
```

headless Chrome 截图（1440×980）：计数「待接 0 / 已分工 0 / 开发中 0 / 要你补 0 / 已关 2」，
列表 #39、#37 都显示「已关」，详情读到真正文，关单表单在位。

## 四、安全口径（这页等于 GitHub 写权限）

- 只认「本机回环地址」或「管理员令牌」；其他一律 403，不静默降级成只读；
- 部署到公网时默认就是关着的，不会因为忘配环境变量就暴露一个能建单/关单的页面；
- 页面本身没有新增鉴权：它吃的还是运行时的同一套（`/rpc` 那条路照旧要 token）。

## 五、门禁

| 检查 | 结果 |
| --- | --- |
| `prove_issue_desk` | **30/0** |
| `gate --all` | **64/64**（33.6s） |
| `eval_wechat --all` | PASS |
| `harness_audit` | 47/0 |
| `check_harness` | 128/0 |

## 六、没做完

- **桌面左轨**没接：`hosts/desktop/index.html` 31137 行、rail 是「对话/指挥/自动化/设置」四个域，
  加一个域（或把需求台塞进「自动化」）需要真机验一轮，本轮不硬闯。
- **App 内聊天直接建单**没接：要把 `issue_loop open` 做成核心工具（改 `hosts/desktop` + 内核）。
- Projects 看板仍缺 `project` scope。
