# 北极星待发口径修正

日期：2026-12-10（第 8 轮）

## 问题

`scripts/north_star.js` 原来只按阶段名统计待发：

```js
const readyNow = articles.filter((a) => ["design", "publish"].includes(a.stage));
```

这会把「改稿后 `review.json` 被移进 `review-history/`、阶段却仍停在 `design`」的稿也算成待发。真实数据里就有一篇：

- 稿：`20261204-Agent-接手周报后-我每周省下-90-分钟`
- 阶段：`design`
- `draft.md`、`article.html` 存在
- **没有当前 `review.json`，也没有 `review-history/`**

所以账本此前显示 `ready_now = 1`，但这篇并不能被人直接审批进草稿箱。

## 改动

`scripts/north_star.js` 新增：

- `isReadyRecord({ stage, draft, html, review })`
- `readinessIssue(...)`
- `inspectArticle(pipeline, article)`

待发必须同时满足：

1. 阶段是 `design` 或 `publish`；
2. 当前 `draft.md` 非空；
3. `article.html` 非空；
4. 当前 `review.json` 存在且 `ok === true`；
5. `review.draft_sha1` 等于当前 `draft.md` 的 sha1。

不满足时输出可解释原因：`draft_missing`、`html_missing`、`review_missing`、`review_not_ok`、`review_stale`。

`scripts/check_harness.js` 新增 `[5c]` 6 条单测，覆盖：当前审稿匹配、缺审稿、审稿过期、缺排版、两种原因文案。

## 修正前后

| 指标 | 修正前 | 修正后 |
| --- | ---: | ---: |
| `ready_now` | 1 | 0 |
| `ready_this_week` | 0 | 0 |
| `not_ready` | 未输出 | 1 篇，`review_missing` |
| `published_now` | 1 | 1 |
| `topics_total` | 0 | 0 |

修正后的账本明确写出：

> 1 篇停在 design/publish 但不能算待发：《Agent 接手周报后，我每周省下 90 分钟》缺当前 review。

## 验证

- `node --check scripts/north_star.js`：通过
- `node --check scripts/check_harness.js`：通过
- `node scripts/check_harness.js`：`PASS=40 FAIL=0`
- `node scripts/north_star.js --write`：`EXIT=0`，账本显示 `ready_now = 0`、`not_ready = 1`
- `node scripts/eval_wechat.js --all`：公开 20/20、封存 5/5，`EVAL PASS`
- `node scripts/harness_audit.js`：`PASS=47 FAIL=0`
- `moon test`：460/460
- `node scripts/gate.js --all`：33/33

## 边界

- 只改 `scripts/north_star.js` 和 `scripts/check_harness.js`；没有改产品审稿器、正式 Skill、题库、grader。
- 只读真实 `data/`；没有写 `topics.json`、没有改文章阶段、没有写公众号。
- 账本报告 `harness/reports/north-star-latest.md` / `.json` 由脚本重新生成。

## 下一步

1. 这篇 `design` 稿要么重审到与当前 draft 一致，要么回退阶段；在它没有当前 review 前，不能算待发。
2. 选题池仍是 0；真实入池仍需用户授权。
3. 产品 A/B 误判仍需用户拍板；本轮没有改产品代码。
