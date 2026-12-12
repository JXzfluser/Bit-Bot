# 真实稿审稿预演：只缺 review，不需要改 A/B

日期：2026-12-10（第 9 轮）

## 结论先说

那篇停在 `design` 的稿《Agent 接手周报后，我每周省下 90 分钟》现在去审**能过**：

- 正文 653 字（产品口径），人味分 84/100
- blocker `0`，warn `0`
- 当前 `review.json` 缺失，阶段 `design`，所以北极星算 `ready_now = 0`
- 这篇文末已经有「选 A 还是 B」，**不需要**产品 A/B 补丁；A/B 误判仍影响沙盒生成稿

在临时 `dataRoot` 里按真实命令跑 `review → design`，结果：

| 指标 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 阶段 | `design` | `design` |
| 当前 review | `missing` | `current` |
| 北极星 `ready_now` | 0 | 1 |
| 北极星 `ready_this_week` | 0 | 1 |
| `not_ready` | 1 篇 `review_missing` | 0 |

这证明：真实稿要变成「待发」，只差一次被批准的重审 + 重排，不需要改产品代码，也不需要写新稿。

## 为什么不是直接重审

`reviewArticle` 会写真实 `review.json`，并把阶段打回 `review`；对已经停在 `design` 的稿，之后还必须再跑一次 `design` 才能回到待发。直接重审会短暂把稿子从「待发」打回「审稿」，属于产品数据写入，需要用户拍板。

所以本轮只做只读预演 + 临时副本验证，不改真实状态。

## 改动

新增 `scripts/review_preview.js`：

```bash
node scripts/review_preview.js --id <article-id>
node scripts/review_preview.js --all --write
```

它做四件事：

1. 读当前 `draft.md`、`article.html`、`review.json`、`state.json`；
2. 复用生产 `reviewContent` 预演审稿，不另写规则；
3. 判断当前 review 是 `missing / not_ok / stale / current`；
4. 给出下一步：`none_ready`、`review_then_design`、`review`、`design`、`fix_content_then_review` 等。

报告写入 `harness/reports/review-preview-latest.md` / `.json`。

`scripts/check_harness.js` 新增 `[5d]` 7 条单测，覆盖缺审稿、当前审稿、审稿过期、design 稿重审后要重排、当前审稿已可审批、draft 稿先审稿、内容 blocker 未清先修内容。

## 临时副本验证

复制 `data/wechat-mp` 和 `data/goals` 到 `mktemp -d`，设置 `BITBOT_DATA_ROOT` 后执行：

```bash
node scripts/wx.js review --id 20261204-Agent-接手周报后-我每周省下-90-分钟
node scripts/wx.js design --id 20261204-Agent-接手周报后-我每周省下-90-分钟
node scripts/review_preview.js --id 20261204-Agent-接手周报后-我每周省下-90-分钟 --json
node scripts/north_star.js --json
```

结果：

- `review`：`ok: true`，blocker `0`，warn `0`，人味 84，`draft_sha1 8e7986e4e67c117408070bdcafc8e598e7aac995`
- `design`：`ok: true`，HTML 5078 bytes
- 预演：阶段 `design`，`ready_now: true`，`review_state: current`，`next_action: none_ready`
- 北极星：`ready_now: 1`，`ready_this_week: 1`，`not_ready: []`

临时目录已删除；真实 `data/` 未被写入。

## 验证

- `node --check scripts/review_preview.js`：通过
- `node --check scripts/check_harness.js`：通过
- `node scripts/review_preview.js --all --write`：`EXIT=0`
- `node scripts/check_harness.js`：`PASS=47 FAIL=0`（原 40，新增 7）
- `node scripts/eval_wechat.js --all`：公开 20/20、封存 5/5，`EVAL PASS`
- `node scripts/harness_audit.js`：`PASS=47 FAIL=0`
- `moon test`：460/460
- `node scripts/gate.js --all`：33/33

## 边界

- 只改 `scripts/review_preview.js`、`scripts/check_harness.js` 和 Harness 报告/文档；
- 没改 `hosts/shared/wechat_pipeline.js`、正式 Skill、题库、grader；
- 没写真实 `review.json`、没改真实 `state.json`、没写 `topics.json`、没发布；
- 临时 `dataRoot` 只用于验证修复路径，验证后删除。

## 下一步

需要用户拍板：是否批准对真实稿执行一次 `review` + `design`。批准后预期：

1. 真实 `review.json` 写入，绑定当前 draft sha1；
2. 重新排版，阶段回到 `design`；
3. 北极星 `ready_now` 从 0 变 1，本周第一次出现「人只审批」的真实待发。

如果用户选择暂不动，则维持 `ready_now = 0`，并在 backlog 里继续标 `review_missing`。
