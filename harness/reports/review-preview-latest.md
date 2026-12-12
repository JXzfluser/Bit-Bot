# 审稿只读预演

生成时间：2026-12-10T15:23:46.381Z

| 稿子 | 阶段 | 现在待发 | 当前 review | 预演能过 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| Agent 接手周报后，我每周省下 90 分钟 | design | 否 | missing | 是 | 先审稿，再重排（会暂时打回 review） |

## 明细

### Agent 接手周报后，我每周省下 90 分钟

- id：`20261204-Agent-接手周报后-我每周省下-90-分钟`
- 阶段：`design`；正文 653 字（产品口径）；draft sha1：`8e7986e4e67c117408070bdcafc8e598e7aac995`
- 当前 review：`missing`；不待发原因：`review_missing`
- 预演审稿：通过；blocker：0；warn：0
- 人味分：84/100；下一步：先审稿，再重排（会暂时打回 review）
- **注意**：真实审稿会把阶段打回 `review`；要回到待发，必须再跑一次 `design`。

## 边界

- 只读 `data/`；没有写 `review.json`、没有改 stage、没有发布。
- 预演复用生产 `reviewContent`，不另写一套审稿规则。
- 真正应用需要在用户拍板后执行 `review` + `design`；本脚本不会自动写。
