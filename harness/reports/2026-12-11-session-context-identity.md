# 2026-12-11 对话上下文断链：定位与修复

## 结论

“对话时上下文连接不起来”不是 `AgentContext` 没有持久化。跨进程门禁
`bash scripts/prove_agent_context.sh` 一直是 `pass=16 fail=0`，同一 Bot、同一
session 的上一轮事实确实会进入下一轮 provider payload。

断点在**回合入口的 Bot 身份**：上下文槽位是 `<bot>__<session>`，而
`bitbot:turn` 原来直接信任渲染层的 `activeBotId`。这是 UI 状态，会和用户正在
看的会话脱节。Bot 一旦算错，同一段历史就读不到自己的文件 —— 界面里消息都在，
模型却像失忆。

本轮把身份改成**以会话为准**，并在 Host 回合入口再算一次，作为最后防线。

## 复现证据

新增 `scripts/prove_session_context_continuity.js`，用真 native 内核 + 本地
stub 供应商，在临时 dataRoot 里跑三步：

1. 在 `公众号主笔 · DM` 会话里说“我叫小林”，Bot 用 `bot-writer`；
2. 同一会话改用错的 `agent-bit`，问“我叫什么” → `FORGOT`；
3. 回合入口按标题纠回 `bot-writer`，再问同一句 → `REMEMBERED`。

实跑结果：

```
ok SC1 第一轮在 writer bot 下跑通 (OK)
ok SC2 上下文落在 writer bot 自己的槽位 (agent-context/desk-1/bot-writer__sess-writer.ctx)
ok SC3 换成错的 bot 就读不到历史（复现失忆） (FORGOT)
ok SC4 回合入口从会话标题纠回 writer bot (bot-writer)
ok SC5 纠回后同一句话读到历史 (REMEMBERED)
prove_session_context_continuity pass=5 fail=0
```

这不是“模型记性差”，是槽位换了文件。

## 三条真实漂移路径

1. **侧栏点会话行**：`activateSessionById` 只 `setActive(sid)`，不更新
   `activeBotId`。从 Bit Bot 点进“公众号主笔 · DM”，历史加载了，但下一回合
   仍带 `agent-bit`。
2. **重启/冷启动恢复会话**：`loadActiveSessionTranscript` 只恢复 session，
   `activeBotId` 回到默认 `agent-bit`。
3. **迟到的会话列表**：`paintSessionList` 原来无条件
   `activeSessionId = payload.active_id`。一份在切换前发出的列表回来，会把
   用户刚切到的会话弹回旧会话。

另有 `refreshComputerState` 点电脑画面芯片会改 `activeBotId`，也会造成同类
漂移；本轮通过“回合入口以会话标题为准”兜住，不再依赖 UI 状态正确。

## 修复

| 文件 | 改动 |
| --- | --- |
| `hosts/shared/session_identity.js` | 新增纯函数：DM 标题解析、Bot 解析、回合 Bot 决策、列表刷新时的 active 会话保持 |
| `hosts/desktop/main.js` | `bitbot:turn` 用 `turnBotIdForSession` 从会话标题解析 Bot；latency/trace/`touchBotActivity` 都用解析后的 id |
| `hosts/desktop/index.html` | 恢复会话时同步 Bot 胶囊；发送时优先用会话标题对应的 Bot；列表刷新只在当前会话不存在时才接受 `active_id` |
| `docs/adr/0011-agent-context-persistence.md` | 补记“上下文身份以会话为准”的不变量 |
| `scripts/prove_session_identity.js` | 17 例纯函数门禁 |
| `scripts/prove_session_context_continuity.js` | 5 例真内核连续性证据（L2，需 `BITBOT_KERNEL_BIN`） |
| `scripts/gate.js` / `gate_tiers.json` / `gate_skip.json` | 身份门进 L1 全量门禁；连续性门登记为需内核的豁免证据 |

## 验证

- `node scripts/prove_session_identity.js`：`pass=17 fail=0`
- `node scripts/prove_session_context_continuity.js`：`pass=5 fail=0`
- `node scripts/eval_wechat.js --all`：`EVAL PASS`（公开 20/20、封存 5/5）
- `node scripts/harness_audit.js`：`PASS=47 FAIL=0`
- `node scripts/check_harness.js`：`PASS=128 FAIL=0`
- `moon test`：460/460
- `node scripts/gate.js --all`：`OK 34/34`

## 不变量

- 同一 DM 会话的上下文槽位，不因 UI 的 `activeBotId`、侧栏切换、重启或迟到
  列表而改变。
- Host 不把渲染层状态当权威；会话标题是 DM 身份的来源。
- 用户正在看的会话，不会被一份迟到的列表弹走；只有会话被删或尚未选择时，
  才接受列表的 `active_id`。

## 未完成 / 风险

- 非 DM 会话（标题是用户第一句话）仍依赖调用方 `botId`。若用户在这种会话里
  手动切换 Bot，上下文仍可能分槽。彻底修需要给 session store 增加 `bot_id`
  字段并在创建时落库；本轮未做，已记入 backlog。
- 本轮未启动真实 Electron 做点击回归；UI 改动通过语法检查、Host 纯函数门禁和
  真内核连续性门禁验证。建议下一次人工打开桌面端时，按“Bit Bot → 侧栏点
  ‘公众号主笔 · DM’ → 连发两句”走一遍。
