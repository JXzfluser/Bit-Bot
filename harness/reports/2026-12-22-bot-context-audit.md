# 2026-12-22 · Bot 上下文链路审计（第 300 轮）

## 结论

上下文持久化本身（ADR 0011：`load_context` / `save_context` + `<bot>__<session>` 槽位）是通的，真内核门禁也一直绿。问题不在「有没有存」，而在**普通会话没有落库 Bot 身份**：回合入口每轮都从渲染层 `activeBotId` 取 Bot，UI 状态一漂，同一个 session 就去读另一个槽位文件，界面历史还在、模型却「失忆」。本轮把这个已知 P1 修掉。

## 发现的问题（按证据强度排序）

1. **P1 · 普通会话无 `bot_id`，回合 Bot 身份不稳定（已修）**
   - 代码：`resolveTurnBotId` 对非 DM 会话直接回退 `requestedBotId`；`sessions.create` 只写 `assistant`，没有 `bot_id`；`sessions.list` 也不回传 `bot_id`。
   - 真实数据：本机 `sessions.json` 中普通会话 `sess-f969a1b7`（标题「闸口一：选题 闸口二：成稿 闸口三：」）、`sess-fbbbf693`（「@Bit Bot #57需求到哪一步」）都没有 `assistant` / `bot_id`，上下文只落在 `agent-bit__<session>.ctx`。一旦用户在这条会话里换到别的 Bot、或重启后 `activeBotId` 回默认值前切到另一 Bot，下一轮就会改读 `<另一个 bot>__<session>.ctx` → `FORGOT`。
   - 与既有空间同步也不一致：`space_conversation_bridge.js` 与 `sessions.mergeRemote` 早已认 `bot_id`，但本地创建/读取/身份解析没有接上。
2. **中 · 旧 DM 会话没有 `assistant`，只靠标题里的 Bot 名兜底（被同一修复覆盖）**
   - 旧 DM 会话标题是 `<Bot 名> · DM`，Bot 改名后标题匹配不到就会回退 `requestedBotId`，槽位漂移。首回合把解析结果绑定到 `bot_id` 后，改名不再影响。
3. **已知边界（本轮未改，记录在案）**
   - 上下文路径把 `<bot>__<session>` 截断到 64 字符；超长 Bot id / 会话 id 会碰撞（当前 Bot id 都短，未触发）。
   - 上下文是明文落盘；ADR 0011 已记录缺少「清空记忆」显式路径。
   - 长私聊上下文靠内核 compact / 预算兜底；群聊超预算会丢弃旧私有上下文（既有设计）。

## 修复

| 文件 | 改动 |
| --- | --- |
| `hosts/desktop/sessions.js` | `create(title, { bot_id })` 接受并清洗 `bot_id`；`list()` 回传 `bot_id`；新增 `bindBot(id, botId)`：只填空不覆盖，助理包会话不抢归属，非法值拒绝；`bindBot` 纳入只读面拦截包装 |
| `hosts/shared/session_identity.js` | `sessionOwnerBotId` / `resolveTurnBotId` / `resolveSessionTurnBotId` 认 `bot_id` 为最高优先级，不命中已删除 Bot 时回退后续判定；新增 `resolveAndBindSessionTurnBotId` 供 Host 回合入口「解析 + 首回合绑定」 |
| `hosts/desktop/main.js` | `turnBotIdForSession` 改走 `resolveAndBindSessionTurnBotId`，普通会话第一回合落库 `bot_id`，绑定失败不挡回合；`main.js` 行数守回 4925 ≤ 4928 |
| `hosts/desktop/app_main.js` | `applySessionChatIdentity` 对带 `bot_id` 的会话同步 `activeBotId` + 顶部胶囊（名字取 Bot 列表），不再只在 DM 标题命中时才同步；`index.html` 的 `app_main.js?v=` bump 为 `20261222b` |
| `scripts/prove_session_identity.js` | SI26–SI35：落库 `bot_id` 压过过期 requestedBotId、归属回传、已删 Bot 回退、`bindBot` 只填不覆盖/助理包不抢/非法拒绝、`create(bot_id)`、整合器首回合绑定（35/0） |
| `scripts/prove_session_context_continuity.js` | SC6–SC9：真 native 内核复现普通会话（标题是首句）按 `bot_id` 纠回 writer bot 并记得历史（9/0） |

## 验证

- `BITBOT_KERNEL_BIN=hosts/desktop/resources/kernel/bin/desktop_turn node scripts/prove_session_context_continuity.js`：**PASS=9 FAIL=0**（SC1–SC5 旧 DM，SC6–SC9 普通会话 `bot_id`）。
- `node scripts/prove_session_identity.js`：**pass=35 fail=0**。
- `node scripts/gate.js --all`：**104/104**。
