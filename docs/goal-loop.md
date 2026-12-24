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
  "budget": { "turns": 12, "minutes": 180, "turns_used": 0, "minutes_used": 0 },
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
- 预算是硬闸：`turns_used` 记每次 step/block，`minutes_used` 记 `goal_tick` 实际派发的墙钟耗时；
  任一用尽后 `goal_tick` 停止派发、`goal` 工具拒绝继续推进，只能由人加预算或带证据收成 `done`。
  直接对话里手动 `goal step` 不会补记分钟数（没有调度器计时），因此分钟预算只约束自动派发。

## 每日怎么跑

```bash
# 只看今天会派什么，不发回合
BITBOT_DATA_ROOT=$PWD/data node scripts/goal_tick.js --dry-run

# 真跑一轮（运行时需已启动，token 与它一致）
BITBOT_RUNTIME_TOKEN=... node scripts/goal_tick.js

# 不依赖 runtime server / token：直接拉起本机内核，适合 cron / launchd
BITBOT_DATA_ROOT=$PWD/data node scripts/goal_tick.js --local
```

`goal_tick.js` 只派 `open / blocked`、到了截止日、今天还没推过的目标；每条目标一天
最多一轮。回合里 Bot 自己调用 `goal` 工具写证据，脚本不代写 —— 否则证据就变成调度器
的自说自话。

装每日计划（默认每天 09:00，`BITBOT_GOAL_HOUR` / `BITBOT_GOAL_MINUTE` 可改）：

```bash
# 先看会生成什么（macOS 打印 launchd plist；其他平台打印 cron 行）
node scripts/goal_schedule.js --print

# macOS：写入 ~/Library/LaunchAgents/com.bitbot.goal-tick.plist；--load 才交给 launchd
node scripts/goal_schedule.js --install
node scripts/goal_schedule.js --install --load
node scripts/goal_schedule.js --uninstall

# 非 macOS：把 --print --format cron 那一行加进 crontab -e
node scripts/goal_schedule.js --print --format cron
```

`--local` 需要本机有内核：开发 checkout 用 `moon`，打包态用 `BITBOT_KERNEL_BIN`；
计划文件会把当前 `BITBOT_DATA_ROOT` / `BITBOT_KERNEL_BIN` / `PATH` 一起写进环境。

## 还没做的

- 自动定时能力已具备（`goal_schedule.js` 生成/安装 launchd 或 cron，`goal_tick.js --local` 免 token），但本机计划任务尚未实际启用（没有执行 `--load`）。
- 2026-12-09 已在真实回合验证：Bot 自己 `goal list`，发现无题后 `goal block` 写证据。
- 分钟计量只覆盖 `goal_tick` 派发的自动回合；手动对话里的推进不计分钟，只计轮次。
