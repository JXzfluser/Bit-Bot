# Bit Bot × Orkas 桥接

这条链路把 Orkas 当成产品壳，把 Bit Bot 当成执行核心，不再由 Bit Bot 手写第二套界面。

```text
Orkas Commander / 群聊
        │  MCP stdio
        ▼
hosts/bitbot-mcp/server.js
        │  127.0.0.1 + 每次启动随机 token
        ▼
Bit Bot Host（真实 sessions / rooms / tasks / artifacts）
```

## 1. 用桥接模式启动 Bit Bot

```bash
cd hosts/desktop
BITBOT_BRIDGE=1 PATH="$HOME/.moon/bin:$PATH" npm start
```

启动后生成 `data/desktop/bridge.json`（权限 0600），里面有端口和一次性 token。普通启动不会开这个端口。

桥只允许以下方法，不接受任意 `ipcRenderer` 调用：

- `turn`
- `sessions.list` / `sessions.get` / `sessions.create`
- `bots.list`
- `rooms.list` / `rooms.orchestrate`
- `tasks.list`
- `readArtifact` / `openArtifact`
- `settings.get`

## 2. 在 Orkas 里添加 MCP 服务器

Orkas 打开 **设置 → Connectors → Add MCP server**，填：

- 名称：`Bit Bot Core`
- 类型：`stdio`
- command：`/opt/homebrew/bin/node`
- args：`/Users/zfl/Downloads/bitbot/hosts/bitbot-mcp/server.js`

保存后 Orkas 会拉起适配器并发现 7 个工具：

- `bitbot_bots`
- `bitbot_rooms`
- `bitbot_tasks`
- `bitbot_chat`
- `bitbot_room`
- `bitbot_read_artifact`
- `bitbot_open_artifact`

## 3. 验证

在 Orkas 里发：

```text
先调用 bitbot_rooms，列出真实群；然后告诉我“今日头条自媒体团队”有几个成员、几个产物。
```

应该返回 6 位成员和 2 个产物，而不是 Orkas 自己编的数据。再发：

```text
调用 bitbot_room，在“今日头条自媒体团队”里发：给团队做一份本周选题清单。
```

Orkas 只负责展示，真正的多 Bot 分发、任务落盘和产物生成仍在 Bit Bot Host 里执行。

## 4. 边界

- Orkas 的任务看板、群聊成员是 Orkas 自己的数据；Bit Bot 的房间/任务不会被镜像进去。
- 通过 MCP 可以读写 Bit Bot 真实房间与产物，但 Orkas 侧不会出现 Bit Bot 的 6 个成员头像。
- 如果要让 Orkas 群聊直接显示每个 Bit Bot 成员，需要再做一层 ACP agent 适配；当前先保证核心可调用、可落盘、可打开产物。
