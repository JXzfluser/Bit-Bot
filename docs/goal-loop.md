# 目标推进循环（Goal v1）

目标不是一句 prompt，而是一个可查询对象：**怎么算完成、什么时候到期、下一步做什么、
凭什么说做完了**。没有这四件，自动化就会退化成每天重放同一句话。

## 一条目标长什么样

```json
{
  "id": "g-...",
  "title": "本周交付 1 篇能发的稿",
  "success": "草稿箱里有一篇排好版、审稿通过、有封面的稿",
  "due": "2026-12-16",
  "budget": { "turns": 12, "minutes": 180, "turns_used": 0 },
  "owner_bot": "bot-3473c1",
  "next_action": "从选题池挑一条有证据的",
  "state": "open",
  "evidence": []
}
```

规则：

- `step` 必须带 `evidence`（真实产出：稿 id、文件路径、链接、回填数字）。
- 没写 `success` 的目标不能 `done` —— 否则「完成」没有判定标准。
- 卡住就 `blocked`，`blocker` 写清需要人做什么；不要用「已完成」掩盖没做成。
- `done` 之后不再接受 `step`。

## 每日怎么跑

```bash
# 只看今天会派什么，不发回合
BITBOT_DATA_ROOT=$PWD/data node scripts/goal_tick.js --dry-run

# 真跑一轮（运行时需已启动，token 与它一致）
BITBOT_RUNTIME_TOKEN=... node scripts/goal_tick.js
```

`goal_tick.js` 只派 `open / blocked`、到了截止日、今天还没推过的目标；每条目标一天
最多一轮。回合里 Bot 自己调用 `goal` 工具写证据，脚本不代写 —— 否则证据就变成调度器
的自说自话。

本地可以挂一条 cron（示例，按需改时间）：

```cron
0 9 * * * cd /Users/zfl/Downloads/bitbot && BITBOT_RUNTIME_TOKEN=... node scripts/goal_tick.js >> /tmp/goal-tick.log 2>&1
```

上云后再换成 systemd timer；**现在不做**，先把本地一周跑通。

## 还没做的

- 系统定时（cron/launchd）尚未安装，当前需要手动或自己挂。
- 2026-12-09 已在真实回合验证：Bot 自己 `goal list`，发现无题后 `goal block` 写证据。
- 系统定时仍未安装；`goal_tick` 需手动或自挂 cron。
- 预算只记账不强制停：Host 没有可靠的分钟计量，先让人看得见。
