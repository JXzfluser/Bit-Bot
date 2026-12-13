# 第 52 轮：需求入口（issue → 分工 → 认领 → 带证据关单）

日期：2026-12-13　分支：`feat/b8-duty-review`　提交：见本节末

## 一、为什么做这条

51 轮下来，用户的每条需求只活在对话里：做完就沉底，没编号、没状态、没有验收物。下一轮开工只能翻
几千行日志猜「上次做到哪」，而且「做完了」全靠 Bot 自己说——没有任何一处能被别的会话复跑。

用户本轮原话：每次需求在项目建一个 issue，通过 issue 监听，自动处理，按角色分工，评论，最终关闭 issue，
把代码写出来去迭代。

## 二、需求评审（三候选）

| 候选 | 用户价值 | 证据 | 成本 | 风险 | 可验证 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A issue 闭环通道 | 高：需求变实体，Bot 每轮自己接 | 强（用户本轮原话） | 中 | 中（会写 GitHub） | 强（mock gh 40 条） | **本轮做** |
| B `plan` 12 篇 vs 北极星 8 篇口径 | 中 | 中 | 低 | 低 | 中 | 下一轮 |
| C 幽灵稿逆向导入 | 中 | 中 | 高 | 低 | 中 | 等人拍板 |

设计上纠了一处：用户说的是「自动关闭 issue」，但**自动关单等于 Bot 自己给自己发毕业证**。
所以关单闸只认证据（门禁绿 + commit 真存在 + 改动在边界内 + 三项必查有结果），少一条就只评论不关。

## 三、做了什么

| 文件 | 作用 |
| --- | --- |
| `scripts/issue_loop.js`（新，约 480 行） | `open` / `tick` / `claim` / `close` / `status` / `watch` 六个子命令，状态全是 label |
| `scripts/prove_issue_loop.js`（新） | 40 条断言，全走 mock gh（`BITBOT_GH_BIN`），不发一个字节到真 GitHub |
| `scripts/gate.js`（改） | 挂进 `gate --all`：62 → **63** 道 |
| `docs/issue-loop.md`（新） | 状态机、命令、证据 schema、边界、第一单实走记录 |
| `harness/decisions.md` | 新增 **D-029**；D-021 移入归档（超过 80 行的规则） |
| `harness/facts.md` | 3 条事实：gh 现状、通道口径、#37 真走完 |

角色分工不是每轮自由发挥，是写死的：`feature` → 产品+架构+实现+验证；`bug` → 实现+验证；`doc` → 产品+验证。
类型判关键词，计划评论里每个角色「这一棒交什么 / 交付在哪」都是固定文本。

## 四、第一单真走了一遍（#37）

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| 建单 | `issue_loop.js open --title … --body-file` | [#37](https://github.com/JXzfluser/Bit-Bot/issues/37)，标签 `req` `bot:queued` + 四角色 |
| 出计划 | `tick --apply` | 计划评论落地（四角色表 + 四条验收 + 关单方式），`queued → planned` |
| 认领 | `claim 37 --round 52 --apply` | `planned → building` |
| 关单 | `close 37 --evidence ev.json` | `rc=0`，证据过关（`faf67a18`，2 组门禁、10 个文件）→ 评论 + `bot:done` + 关闭 |

不是演示数据：这条 issue 就是本轮需求本身。关单后复核实际状态：

```
$ gh issue view 37 --json state,labels
CLOSED  bot:done,req,role/product,role/arch,role/eng,role/qa
```

顺带说明关单闸真会拒：`close` 拿一份 `gate_all: {pass:60, fail:3}` 的证据去跑，`rc=2`、
`gh issue close` 一次都没被调用（`prove_issue_loop` P19–P19b 钉住这条）。

## 五、验证

| 检查 | 结果 |
| --- | --- |
| `prove_issue_loop` | **40/0** |
| `gate --all` | **63/63**（33.5s，新增 1 道） |
| `eval_wechat --all` | PASS |
| `harness_audit` | 47/0 |
| `check_harness` | 128/0 |

## 六、没做完 / 下一轮

- `plan` 的「12 篇等发表」与北极星「8 篇待发」两个口径仍并存（B 候选，下一轮做）。
- `tick` 目前只由每轮开头手动触发；真正的常驻监听（每 30 分钟轮询）需要装系统级定时器，**未装**，等拍板。
- 通道定义了「代码在哪」，但没定义「代码怎么合」：不 push、不开 PR，远端仍是 51 轮未推的状态。
