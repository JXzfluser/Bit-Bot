# Bot 私聊空态：说「你在跟谁说话」（第 70 轮）

## 用户看到的问题

上一轮把探活回执从 DM 里清掉后，空的 Bot 私聊暴露出另一个问题：点开「公号主理人」，屏幕上写着

> 晚上好，我是 Bit Bot。
> 今天想做什么？ / 进入内容工作台 / 场景包（今晚一篇、内容周、出事了）/ 成功标准…

——这是**全局起步页**，跟「你在跟谁说话」无关。输入框还写着「给 Bit Bot 发消息…」。

## 改动

- `hosts/desktop/index.html` 新增 `async function dmEmptyMarkup(title)`：
  - 按 `^(.+?) · DM$` 解析对象名；`surface.read("bots")` 回查拿 `job` / `description` / 首字；
  - 职责口径与侧栏一致：`job` 等于名字或为空 → 回退 `description` 第一分句；
  - 色块由名字哈希取固定五色之一（同一人每次同色，不随会话变）；
  - 起头建议按职责关键词给 1–2 条（选题 / 写稿 / 核验 / 数据 / 排版 / 运营），都没有就「说说你想让它做什么」；
  - 取不到 bot 时返回 `""`，调用方 `|| welcomeMarkup()` 回落通用欢迎（不猜、不空屏）。
- 渲染入口两处改用它；输入框 placeholder 按会话标题改：`给 公号主理人 发消息…`。
- 建议按钮走 `#dm-empty .dme-start` 分支：**只填输入框 + 聚焦**，不代替人发（`log` 节点数不变即为证据）。
- `hosts/desktop/ui_components.css`：#dm-empty 窄栏（400px）居中样式 + 44px 头像块 + 999px 胶囊按钮。

## 真机证据

runtime 7305 / CDP 9231 / `--user-data-dir=/tmp/bb-ud20`。

- 公号主理人：`name=公号主理人`、`role=公众号运营`、`seeds=["把一篇稿推进到待发"]`、placeholder `给 公号主理人 发消息…`，`#welcome` 不存在（`/tmp/i1.png`）。
- 情报侦察员：`role=发现、核验并沉淀可用于选题的公开信息`、`seeds=["从今天的信源里挑 3 个选题","核验这篇稿里的事实与结构"]`、placeholder `给 情报侦察员 发消息…`（`/tmp/i2.png`）。
- 点建议：`val="从今天的信源里挑 3 个选题"`、`focused=true`、`log` 仍是 1 个节点（空态）——**没有发送**。

## 验证

- `prove_sidebar_summary` **17/0**（新增 D1–D5：按标题解析回查 bots、回落兜底、placeholder 认人、建议只填不发、样式存在）
- `gate --all` **65/65**
- `eval_wechat --all` PASS、`harness_audit` 47/0、`check_harness` 128/0、`moon test` 460/460

## 未完成

- 会话对象仍不存 `bot_id`，空态靠标题反查名字 —— 改名或重名时会退成「只有名字」（已兜底，但不精确）；正解是在 `sessions.create` 落 `bot_id`。
- `sessions.json` 里的探活脏行仍在盘上。
- `#to-bottom` 已滚到底仍显示。
