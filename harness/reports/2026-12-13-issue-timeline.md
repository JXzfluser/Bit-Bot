# 2026-12-13 · 需求台：一条单的历程（第 72 轮）

## 起因

第 71 轮把需求台做成右侧自立的一栏，但那一栏只有「在办列表 + 空态」。当时仓库里 15 条单全是 CLOSED、在办 0，所以主区永远是一条空态 —— 界面有了容器，**闭环本身仍然看不见**。用户这十几轮反复问的就是这一句：「我项目怎么没有体现闭环」。

闭环在 GitHub 上其实是齐的：建单、接单计划、认领、证据关单，四段都在评论里。缺的是把它读出来、摆在人眼前。

## 产品判断

北极星是「Bot 推到待发、人只审批」。人要不要信这件事，取决于他能不能在三十秒内回答两个问题：**这张单走到哪一步了、凭什么算完成**。所以需求台的第二形态不是「详情面板」，是**历程**：时间轴 + 每段指向的证据（commit / 门禁数字）。

选这个而不是继续修配色，是因为配色是审美，历程是信任。

## 做了什么

### 1. 数据侧：把「过程」读出来

`scripts/issue_loop.js` 的 `packIssue` 原来只给 `number/title/state/url/labels/workorder/evidence`。补四样：

- `created_at` / `closed_at`（`readIssue` 多取两个标量，不额外发请求）
- `body`（需求原文，界面截 600 字）
- `timeline`：评论 → 段落，抽成纯函数 `timelineOf(comments)` 并导出

`timelineOf` 只做归类不做推断：首行含「证据/关单」→ `closed`，含「认领/claim」→ `claimed`，含「接单/施工/计划」→ `planned`，其余 `note`；并从未尾提取 `commit：<sha>`。

### 2. 界面侧：主区第二形态

`#im-detail` 与列表同处一块地（不开弹窗、不跳整屏）：

```
‹ 全部需求
#50  [已关]
门禁要跑在干净环境里：…
建单 12-13 18:44 · 关闭 12-13 18:46 · 用时 2 分钟
<需求原文>
历程
● Bot 接单：…            12-13 18:44 · JXzfluser
● 第 ui 轮认领            12-13 18:45 · JXzfluser
● 证据过关，关单          12-13 18:46 · JXzfluser · 4d3caf01
● 规范 SHA（推送后重写）   12-13 18:50 · JXzfluser
[在对话里打开] [在 GitHub 看]
```

- 点行 = 开历程；回对话挪到详情里的按钮（原来的「点行回对话」口径作废）
- 详情打开时主区标题与说明让位，返回时还原 —— 一屏只有一个标题
- 已关折成「15 条已关 ▾」，展开按 gh 顺序铺满
- 历程为空时不画竖线（`is-empty`），写「还没有动作记录」
- 时间全按本机时区，不出现 UTC

### 3. 顺手

- 需求视图的 pill 改中性底（`--chip`），不再借 Bot 的绿
- 「在 GitHub 看」走归壳 `window.bitbot.openExternal`，不直接碰 `shell`（`prove_runtime_parity` 那 1 条红就是这一步逼出来的）

## 验证（如实）

- `prove_sidebar_summary` **28/0**（D12 改口径；新增 D13 `timelineOf` 四类 + commit、D14 packIssue 四个新字段、D15 详情在主区内、D16 9 条文案三语齐）
- `prove_issue_desk` **100/0**（D41d 由「openExternal 恰好 2 处」改成「三处都归壳、没有直连 shell」）
- `gate --all` **65/65**、`eval_wechat --all` PASS、`harness_audit` 47/0、`check_harness` 128/0、`moon test` 460/460
- 真机（7305 / CDP 9231 / `/tmp/bb-ud22`）：
  - 需求台 `#im-closed` 可见、按钮「15 条已关」、展开 15 行
  - 点 #52（无评论）→ 详情标题、`建单 12-13 19:53 · 关闭 12-13 19:53 · 用时 <1 分钟`、`steps=0`、写「还没有动作记录」
  - 点 #50 → `steps=4`、`kinds=["planned","claimed","closed","closed"]`、第 3 段带 `4d3caf01`
  - 返回 → `detail=false`、`head=false`（标题还原）、折叠仍展开
  - 截图 `/tmp/k6-detail50.png`（历程）、`/tmp/k7-back.png`（返回）、`/tmp/k4-detail.png`（无评论单）

## 坑

- 起 App 后第一次 `location.reload()` 之前，DOM 里还是**上一版 index.html**（新节点 `#im-closed` 不存在）。真机验证前必须先 reload，否则会误判成「代码没生效」。
- `issue.get` 的 RPC 形状是 `{method,args:[n]}`，不是 `{params}`；用 curl 直连排查时要按 args 传。
- `prove_issue_desk` 的 D41d 数的是 `openExternal(` 出现次数，加一处跳转就会红 —— 这种「数个数」的断言在行为变化时该同步改口径，不要为了过门禁去绕过归壳。

## 未完成 / 下一轮

- 历程里第 1 段 head 是整条需求标题（最长 70 字），列表页同样的标题会换两行；考虑在历程里改用「接单 · 类型 feature」这种短标签。
- 侧栏「已关 15 条」与主区「15 条已关」两处文案不一致。
- 主区在办为 0 时，仍然先给一条空态再说已关；可以考虑「没有在办，下面是最近关掉的 5 条」。
- 北极星：待发 8 / 已发 0；「复制正文 → 后台粘贴 → 发表」仍需人走一遍。
