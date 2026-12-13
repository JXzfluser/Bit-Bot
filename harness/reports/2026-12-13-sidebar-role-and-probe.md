# 侧栏第二行说职责，探活回合不上屏（第 69 轮）

## 用户看到的问题

上一轮修完失败态，再接真机看侧栏，两处立刻刺眼：

1. 每个 Bot 的第二行要么是**名字本身**（「情报侦察员 / 情报侦察员」），要么是内核探活回执 `ListMachines: 3 registered (desktop + ios + android). Host kinds via @box_host.`
2. 点开「公号主理人」这个 DM，整屏都是 `ListMachines` 和 `Host FFI results applied … kind=machines_list` —— 一屏八条英文回执，看上去像坏了。

## 根因（三个，都量过）

**① CSS 里同一处被两套规则反复覆盖。** `ui_v16.css:1186` 说「bot 视图 col 二行是角色行，`.meta` 隐藏」；同一文件 5122 行又写了一遍 `:not(.v16-view-rooms) .sess-main .meta { display:block !important }` + `.v16-row-role { display:none !important }`。同特异性、后写的赢，于是屏幕上永远是 `.meta`（内核画的「最近一句」），角色行被藏。

**② 角色卡的 `job` 字段被填成了名字。** 数据里 `情报侦察员.job = "情报侦察员"`，而真职责在 `description`（「发现、核验并沉淀可用于选题的公开信息，不写成稿、不替用户下结论」）。所以即使角色行显示出来，也还是名字。

**③ runtime 落库完全不看 `skipSession`。** 桌面 IPC 那条路径早就有 `if (!skipSession)` 保护，`runtime_server.js` 把 `skipSession` 传给了内核，却在自己落库时无条件 `storeRowsFromResult` + `appendMessages`。真机数据：`公号主理人 · DM` 24 条里 24 条全是探活（每回合落「user ListMachines + 正文 + Host FFI 回执」三条），`Bit Bot · DM` 60 条里 40 条。

## 改动

- `hosts/desktop/ui_v16.css`：删掉 5122 那段反向覆盖，只留 1186 一套口径（bot 视图看角色行，`.meta` 不占位）。
- `hosts/desktop/ui_v16.js`：`decorateBotRows` 新增 `pickRole()` —— `job` 与名字相同或为空时回退 `description`，第一分句仍压到 18 字。
- `hosts/shared/runtime_server.js`：落库前算 `skipStore`（`p.skipSession` 或正文是 `ListMachines`），命中则 `stored_ids = null` 直接返回，不进历史。
- `hosts/desktop/index.html`：消息渲染前构建 `probeSkip` —— 以 user 的 `ListMachines` 为起点，向下连跳所有 assistant 回执（识别 `registered` / `host kinds via` / `machines_list` / `Host FFI results`，遇 user 停）；过滤后若一条不剩，回落欢迎态，不留白屏。
- `scripts/prove_sidebar_summary.js`：新增 R1 / R2 / P1 / P2 四条断言（12/0）。

## 真机证据

runtime 7305 / CDP 9231 / `--user-data-dir=/tmp/bb-ud19`。

- 侧栏：7 个 Bot 的第二行全部是职责 —— `Bit Bot 通用助手 · 本机运行`、`公号主理人 公众号运营`、`情报侦察员 发现、核验并沉淀可用于选题的公开信息…`、`数据复盘师 只读分析自己的内容表现…`、`事实编辑 发布前的事实核验…`、`内容主笔 把已批准的 brief 写成候选稿`、`选题策划师 从已核验的线索里挑题…`（`/tmp/g2.png`）。
- 公号主理人 DM：`ListMachines` 计数 `16 → 0`，`Host FFI results applied` `8 → 0`，页面回落欢迎态（`/tmp/g5-dm.png`）。
- Bit Bot DM：`lm=0 / ffi=0`，同样回落欢迎态（`/tmp/g5-bitbot.png`）。

## 验证

- `prove_sidebar_summary` **12/0**（原有 8 + 新增 R1/R2/P1/P2）
- `gate --all` **65/65**
- `eval_wechat --all` PASS、`harness_audit` 47/0、`check_harness` 128/0、`moon test` 460/460

## 未完成

- 空 DM 显示的仍是 Bit Bot 的全局欢迎语（「晚上好，我是 Bit Bot。」），按 Bot 定制的空态未做。
- `sessions.json` 里已落库的探活行没删（只在渲染层跳过）——下次有人直接读文件仍会看到，`sessions.json` 体积也没减。
- `#to-bottom` 已滚到底仍显示。
