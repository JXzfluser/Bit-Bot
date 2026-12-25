# 需求入口：一条需求从「你说一句」走到「关单」

以前每条需求只活在对话里，Bot 做完就沉底：没编号、没状态、没有验收物，下一轮只能翻几千行日志猜「上次做到哪」。这张单把需求变成实体，让 Bot 每轮自己接、自己交证据、才能关。

## 一、状态机（全是 label，在 issue 列表上一眼能看）

| 标签 | 含义 | 谁加的 |
| --- | --- | --- |
| `req` | 这条是用户提的需求 | `open` |
| `bot:queued` | 刚建，等 Bot 接 | `open` |
| `bot:planned` | 已出角色分工与验收标准 | `tick` |
| `bot:building` | 某轮已认领，正在改 | `claim` |
| `bot:review` | 证据已交，待验收（验收与关单分开，第 104–105 轮） | `submit` |
| `bot:needs-info` | 正文太薄，退回问人 | `tick` |
| `(closed)` | 证据过关，已关 | `close` |

角色标签 `role/product`、`role/arch`、`role/eng`、`role/qa` 由类型决定：

- `feature` → 产品 + 架构 + 实现 + 验证
- `bug` → 实现 + 验证
- `doc` → 产品 + 验证

类型不靠模型每轮发挥，关键词判：`坏了|不对|失败|报错|回归|修复…` → bug，`文档|说明|口径|README…` → doc，其余 feature。
**先看标题**（需求自己的话），标题没信号才看正文；`不报错`、`不抛异常` 这类否定表达先被摘掉再匹配 ——
巡检按类型自动分工，判错就等于产品与架构两棒没人接（D-033）。

## 二、命令

```bash
# 建单（正文走 stdin，不进命令行）
node scripts/issue_loop.js open --title "<需求>" --body-file /tmp/req.md

# 出计划：默认 dry-run 只打印，--apply 才写 GitHub
node scripts/issue_loop.js tick --apply

# 某轮认领
node scripts/issue_loop.js claim 37 --round 52 --apply

# 交验收：证据过关 → 摘 building/planned/queued、加 bot:review、贴证据评论，不关单（第 105 轮）
node scripts/issue_loop.js submit 37 --auto-evidence [--commit <sha>] [--dry-run]

# 关单：只认证据（可从任意在办态包括 bot:review 直接关，并摘掉 bot:review）
node scripts/issue_loop.js close 37 --evidence /tmp/ev.json

# 巡检一轮：扫 bot:queued → 出计划 → 直接认领 → 落一张施工单
node scripts/issue_loop.js drain --round 55          # 默认 dry-run
node scripts/issue_loop.js drain --apply --round 55  # 施工单写到 harness/reports/issue-queue/<n>.md

# 看板 / 常驻监听
node scripts/issue_loop.js status
node scripts/issue_loop.js watch --interval 300 --apply
```

每轮固定动作：**开工先 `drain --apply`**（它把 tick + claim 合成一步，顺手落施工单）；只出计划不认领时用 `tick --apply`。它是幂等的——只处理 `bot:queued`，处理完就换成 `bot:planned`，不会重复刷评论。

- 内核对接口：`issue.open`（写）、`issue.get`、`issue.list`（只读），实现只是 spawn 本脚本，
  读侧给 `--json` 形状（`view <n> --json` 带 labels / workorder / evidence）。

## 三、关单闸（这条是整个通道的价值所在）

`close` 不读「说得对不对」，只读四件硬东西。任何一条不成立 → `rc=2`，把差在哪贴在 issue 里，**不关**：

1. **门禁绿**：证据里至少一组 `gates`，每组 `fail === 0` 且 `pass > 0`（没跑过不算绿）。
2. **commit 真存在**：`git cat-file -e <sha>^{commit}` 认。
3. **改动在边界内**：`changed` 非空，且每个都在 `harness/`、`docs/`、`scripts/`、`hosts/web/`、`hosts/shared/`、`hosts/desktop/`。改了 `data/` 或根目录 → `out_of_boundary`。
4. **三项必查有结果**：`eval_wechat`、`harness_audit`、`check_harness` 三个键缺一个就拒（缺键等于没跑）。

**证据从哪来（第 59 轮起）**：首选 `close <n> --auto-evidence` —— 现跑 `gate --all` 与三项必查，
数字从命令输出里解析（`OK 64/64`→0 红，`FAIL 60/64`→4 红，解析不出就留空、闸会拒），
`changed` 从 `git show --name-only <commit>` 读，并在证据里记下 `auto.commands`。
手写 `--evidence ev.json` 保留作兜底，但它有「挑好的贴」的空间，不是首选。

证据 JSON：

```json
{
  "issue": 37,
  "commit": "abc1234",
  "gates": { "gate_all": { "pass": 63, "fail": 0 }, "prove_issue_loop": { "pass": 40, "fail": 0 } },
  "evals": { "eval_wechat": "PASS", "harness_audit": "47/0", "check_harness": "128/0" },
  "changed": ["scripts/issue_loop.js", "docs/issue-loop.md"],
  "artifacts": ["harness/reports/2026-12-13-issue-loop.md"]
}
```

为什么这么严：这条通道最容易被「一句已完成」骗过去。关单闸把「做完了」翻译成「门禁跑绿了 + 有 commit + 改动在圈里」，三样都能被别的会话复跑。

## 四、边界（写死，未随轮次变化）

- **不 push、不开 PR**：仓库 51 轮未 push 远端，推不推由人拍板；通道只负责本地 commit + issue 状态。
- **不动 `hosts/`、`data/`**：那是另一个边界（第 47–51 轮连续挂了 5 轮的「干净检出」问题，需要人拍板才能入库）。
- **不自动发布公众号**：发表/群发永远人点，这条不因 issue 通道而变。
- `watch` 只是本地轮询；真正的「常驻监听」由每轮的 `tick --apply` 承担，不额外装系统级定时器。

## 五、门禁

`scripts/prove_issue_loop.js`，40 条断言，全走 mock gh（`BITBOT_GH_BIN`），一个字节不发真 GitHub：

- P1–P8：类型判定、角色集合、计划评论（四角色行 / 四条验收 / 幂等标记）、薄正文识别与追问措辞
- P9–P15：关单闸七种拒绝（门禁红、commit 假、越界、空改动、缺必查、issue 对不上、没门禁）+ 全绿放行
- P16–P18：tick dry-run 不写、apply 真的评论+挪标签+建标签、薄正文退回不打计划
- P19–P20：`close` 拒绝时**没有**调 `gh issue close`；过关时真调 `--reason completed` 并打 `bot:done`
- P21–P23：open dry-run 不建单、open 带对标签且正文走 stdin、status 列状态与角色

## 六、第一单怎么走的（2026-12-13，第 52 轮）

1. `open` → [#37](https://github.com/JXzfluser/Bit-Bot/issues/37)，自动打 `req` `bot:queued` + 四个角色标签
2. `tick --apply` → 计划评论落地（四角色表 + 四条验收 + 关单方式），状态 `queued → planned`
3. `claim 37 --round 52` → `building`
4. 本轮实现 + 跑门禁 → 写证据 → `close`（见 `harness/reports/2026-12-13-issue-loop.md`）

## 七、验收

- `node scripts/prove_issue_loop.js` → 40/0
- 已挂进 `gate --all`（63 道）
- 这条 issue 自己走完整闭环（建单 → 计划 → 认领 → 证据 → 关闭），不是演示数据
