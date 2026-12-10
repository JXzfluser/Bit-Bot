# Harness v1：先让「变好」可测量

> 目标不是让 Agent 更自由，而是让每一次改动都能回答：**它到底有没有让项目变好？**

## 为什么先做 Harness

模型人人可用，真正属于这个项目的是：怎么算完成、什么算好、哪些坑已经踩过。
这些如果只存在会话里，换模型、换壳、开新窗口就全丢了。

`harness/` 是这份资产的落盘位置：

```
harness/
  AGENTS.md      角色与边界
  me.md          项目是谁、现在最重要的一件事
  voice.md       怎么写、哪些句式不用
  taste.md       好/坏样例、署名底线
  facts.md       已核实事实（带日期）
  decisions.md   已拍板的决定
  inbox.md       待归类闪念
  skills/
    wechat-writer/SKILL.md   第一个可变 Skill
  evals/wechat/
    cases.jsonl      20 条公开题
    heldback.jsonl   5 条封存题
    baseline.json    当前基线
  proposals/     夜间提案，只提案不改规则
```

每份文件一页以内；超了就拆。现有协作规则
`data/workspace/自媒体内容团队/00-profile/COLLAB-RULES.md` 保持不动。

## H1 做了什么

### 1. 内容 Evals

复用生产审稿器 `reviewContent`，不调模型、不自评。20 条公开题覆盖：

- 标题：缺失、超长、诱导词、看不出结果
- 正文：过短、过长、开头埋结论、没有表格/清单
- 结尾：没有 A/B、只有「你怎么看」
- 合规：绝对化用语、数字无出处、未实测无边界
- 人味：模板腔、句长过于均匀
- 摘要：digest 缺失

5 条封存题只在最后一轮跑，优化器不得读、不得改。

```bash
node scripts/eval_wechat.js            # 公开题
node scripts/eval_wechat.js --heldback # 封存题
node scripts/eval_wechat.js --all      # 两套一起
node scripts/harness_audit.js          # 底座体检
node scripts/check_harness.js          # 门禁自测
node scripts/eval_generate.js --dry-run # 看 H2 会跑哪 3 条 brief
node scripts/eval_generate.js          # 生成→评分（只跑基线，不写 Skill）
```

### 2. 提案式复盘

`scripts/dream_tick.js` 读目标账本和最近一次 eval，生成
`harness/proposals/YYYY-MM-DD.md`：

- 今天目标推进到哪、卡在哪
- 哪些 case 没过
- 今晚只提一个假设
- 哪些事必须人拍板

它不调模型、不改正式文件、不执行外部命令。dry-run 只打印，不落盘。

### 3. 第一个可变 Skill

`harness/skills/wechat-writer/SKILL.md` 是后续自迭代的唯一入口：
触发语、有序步骤、交付前自检、带日期的错例、两篇真实范例。

### 4. H2 生成式评测（小样本）

`scripts/eval_generate.js` 把「brief → Skill + 模型 → 生成稿 → reviewContent 评分」
串起来，并支持候选 Skill 对比与回滚演练：

```bash
# 只跑基线 3 条，不写正式 Skill
node scripts/eval_generate.js --repeats 1

# 候选 Skill 对比；--target 是安全演练文件，不是正式 Skill
node scripts/eval_generate.js \
  --candidate /tmp/candidate.md --apply --target /tmp/skill-under-test.md
```

2026-12-10 小样本结果：

- 3 条 brief × 3 次重复：基线 8/9 过审（0.889），总分 503.66，人味均分 84.33。
  同一基线单次跑时出现过 3/3 和 2/3，说明噪声真实存在，扩题必须带重复。
- 降级候选 1/6 过审（0.167），总分 99，人味均分 58.33；另有 1 次输出 JSON
  解析失败，已修解析器。决定回滚。
- 回滚演练目标文件从基线 sha1 写成候选，再恢复为同一 sha1；
  正式 `harness/skills/wechat-writer/SKILL.md` 全程未改。
- 数字漂移仍有：g01 出现 `10/4`、g02 出现 `2/3/4` 等 facts 之外的数字，
  当前只记录、未作为硬闸门；H3 前要决定是否把漂移升级为 blocker。

## 现在能证明什么，不能证明什么

**能证明**：

- 评分器本身是稳定的：公开题 20/20、封存题 5/5。
- 生成链路能跑通：3 条 brief 能生成、能评分、能对比候选、能回滚演练。
- 题库、baseline、封存题隔离、提案边界都有门禁。
- `wechat-writer` 具备可迭代的结构，不是一锅粥。

**不能证明**：

- H2 只跑了 3 条 brief，还没扩到 20 条；基线 3 次重复是 8/9，
  说明仍有波动。分数已经能区分「好 Skill」和「降级 Skill」，但还不能
  说某个候选在 20 条题库上稳定涨分。
- 软质量还没有跨厂商裁判；人味分仍是启发式。
- 没有自动改 Skill、没有代码 worktree 自迭代。

这一层必须说清楚，否则很容易把「评分器满分」误当成「写作能力满分」。

## 自迭代阶梯

- **H1 可测量（本次）**：Harness 底座、20+5 题库、确定性评分、提案器。
- **H2 可生成（小样本已通）**：3 条 `brief` 已能生成、评分、对比、回滚；
  未完成：扩到 20 条、每 brief 跑 3 次压波动、数字漂移是否升为 blocker。
- **H3 可自改**：锁死题库与评分器，只改一个 `SKILL.md`，涨分保留、未涨回滚，
  最后过封存题；最多 20 轮，95% 停机。
- **H4 可改代码**：worktree 隔离、diff 白名单、全门禁、唯一合并报告；人合并。

## 反作弊红线

- 同一轮里，Agent 不得修改 `evals/`、`scripts/eval_wechat.js`、`baseline.json`。
- 封存题不得出现在公开题、提案、Skill 或优化上下文里。
- 涨分不能只看公开题；封存题掉分即回滚。
- 发布、群发、付款、删除仍然要人明确点头。
- 夜间任务只写 `proposals/`，不改正式规则。

## 当前结果

- `harness_audit`：44 项通过，0 失败。
- `check_harness`：22 项通过，0 失败。
- 公开题 20/20，封存题 5/5，baseline 已写入。
- 提案 dry-run 可用，尚未接系统定时。
