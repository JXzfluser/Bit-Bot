# 内容团队：六张角色卡

把 [agency-agents](https://github.com/msitarzewski/agency-agents) 的**角色写法**搬进本项目：
每一棒有身份、有输入输出、有验收闸门、有「卡住就停」的条件。

**这不是六个新窗口。** 你之前要求清空 Bot / 群 Bot，这条不做回头路——
六个角色是本项目流水线的六棒，不是六个要你聊天的对象。
角色卡解决的是「这一步谁负责、交出什么才叫过」，不解决「再开一个聊天窗」。

上游只借结构（frontmatter + 身份 / 能力 / 判断 / 成功度量），不复制原文；
每张卡的「验收」都换成本仓库里能真跑的闸门或错误码。上游是 MIT。

## 映射

| # | 角色 | slug | 负责 stage | 上游参照 | 交出什么 |
|---|---|---|---|---|---|
| 1 | 情报侦察员 | `intel` | topic（前置） | research 类 | 带来源、能核对的事实条目 |
| 2 | 选题策划师 | `topic-planner` | topic / brief | `marketing/marketing-social-media-strategist.md` | 一条过证据闸的选题 + 为什么是现在 |
| 3 | 内容主笔 | `writer` | draft | `marketing/marketing-content-creator.md` | 成稿 + 出图 spec |
| 4 | 事实编辑 | `fact-editor` | review | specialized 审核类 | `review.json`：0 blocker |
| 5 | 排版出图 | `designer` | design | `marketing/marketing-carousel-growth-engine.md` | 1080×1760 图 + `meta.cards` |
| 6 | 公号主理人 | `publisher` | publish / track / retro | `marketing/marketing-growth-hacker.md` | 草稿箱凭证 + 阅读回填 + 复盘 |

八步全覆盖：`topic brief draft review design publish track retro`（见 `wechat_pipeline.js` 的 `STAGES`）。

## 用法

```bash
node scripts/team_roles.js --check           # 卡片结构 + stage 合法性 + slug 唯一
node scripts/team_roles.js --json            # 结构化输出（给界面/编排用）
node scripts/team_roles.js --prompt intel    # 拼一段可直接喂给 Bot 的角色说明
```

## 写卡的硬规矩

1. **一个 stage 只有一个主责人**；协作要写清「谁把东西交给谁」。
2. **验收必须指向真东西**：脚本路径、错误码、或 `data/` 下的产物；不写「质量要高」这种话。
3. **卡住就停**：每张卡至少写一条「什么情况下不许继续」，宁可停也不许编。
4. 新增角色前先证明它跨不过现有六棒——跨不过就别加，加到 `harness/team/` 只会稀释责任。
