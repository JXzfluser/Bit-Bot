# 公众号内容 Evals v1

## 两套题

- `cases.jsonl`：20 条公开题，允许优化器读取。
- `heldback.jsonl`：5 条封存题，只在最后一轮验收时跑；不得进优化上下文。

## 一条 case 长什么样

```json
{
  "id": "w01-real-agent-ok",
  "kind": "real",
  "title": "Agent 接手周报后，我每周省下 90 分钟",
  "body": "……",
  "meta": { "digest": "……" },
  "expect": { "ok": true, "has": [], "not": [] },
  "note": "真实稿"
}
```

- `expect.ok`：期望审稿器放行还是打回。
- `expect.has`：必须出现的规则 code，blocker 或 warning 都算。
- `expect.not`：禁止出现的规则 code。
- `kind`：`real` / `derived` / `heldback`，如实标注来源，不把派生题说成真实案例。

## 评分

直接调用 `hosts/shared/wechat_pipeline.js` 的 `reviewContent`。
不调模型、不跑第二套规则，保证和生产审稿同一口径。

一条 case 通过需要同时满足：

1. `result.ok === expect.ok`
2. 所有 `expect.has` 都出现
3. 没有 `expect.not`
4. 期望打回时，至少有一个 blocker

## H2.1 briefs

`briefs.jsonl` 是 20 条生成用 brief，覆盖周报、目标循环、日志轮转、薄壳、
工具调用、干跑、证据、评测红线、内容漏斗等真实主题。每条含
`title_hint / audience / goal / facts / avoid / done / source`。

```bash
node scripts/eval_generate.js --dry-run
node scripts/eval_generate.js --repeats 1
```

生成链路是：brief → `harness/skills/wechat-writer/SKILL.md` + 模型 →
`grader.js` 评分。grader 包装 `reviewContent`，不改产品代码；facts 之外的
数字升为 blocker，A/B 识别放宽到 `A. … B. …` 等写法。候选 Skill 通过
`--candidate` 对比，`--target` 只做安全回滚演练，不写正式 Skill。

## 现在评的是什么

v1 评的是**固定稿子过不过生产审稿器**，用于校准评分器与规则，不是评 Skill 的生成能力。

H2 才会给每条 case 加 `brief`，让当前 Skill + 模型生成稿，再跑同一套 `reviewContent`。
在那之前，不要用「20/20」宣称「写作能力满分」。

## 更新 baseline

只有人明确同意题库/规则变更后才执行：

```bash
node scripts/eval_wechat.js --all --update-baseline
```

`baseline.json` 必须和题库一起提交；优化回合里它是只读的。
