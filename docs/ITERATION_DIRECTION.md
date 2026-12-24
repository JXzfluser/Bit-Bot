# BitBot 迭代方向（当前主线）

> 目标不是把 BitBot 做成“能力列表很长的工具箱”，而是做成**能自己推进任务、到点交付、人只审批**的本地 Agent 工作台。
> 北极星：一个 Bot 在真实数据上连续 7 天把选题推进到待发，人只看审批；周账本见 `harness/reports/north-star-latest.md`。

## 现在在哪

| 已落地 | 证据 |
|---|---|
| Goal v1 目标对象 + 每日 tick + 预算硬闸（轮次/分钟） | `hosts/shared/goal_store.js` / `scripts/goal_tick.js` |
| 本机自动唤醒（macOS launchd，每日 09:00，免 token `--local`） | `scripts/goal_schedule.js`，`com.bitbot.goal-tick` |
| DeepSeek / OpenAI 兼容 provider + 模型目录合并 + 思考参数 | `hosts/shared/llm_providers.js` / `llm_thinking.js` |
| 本地插件 manifest v1（安装/授权/启用/审计，支持 skills/agents/hooks/mcpServers） | `hosts/shared/plugin_manifest.js` |
| 插件 `tools[]` 接受 DeepSeek Chat Completions 嵌套格式与 Responses 扁平格式 | `hosts/shared/plugin_tools.js`（第 316 轮） |
| 桌面/移动端主体 UI 对齐主流 Agent 阅读面 | `hosts/desktop/features/botark_chat_*.css` |

**还没闭环的短板**：插件声明的工具还没有真正接入模型回合调度；插件清单只能“看见”，不能“调用”；真实数据上 Goal 还没有跑完一周端到端；也没有 4 周价值评测。

## 接下来的方向（按优先级）

### P0 — 模型 / 工具协议兼容（扩展能力的入口）

**问题**：DeepSeek 的“插件”不是独立安装包格式，而是 OpenAI 兼容的 `tools`（function calling）协议；用户带一套 DeepSeek/OpenAI 函数声明来，BitBot 应该能直接收、能路由、能被模型调用。

**已做（第 316 轮）**：
- 插件清单新增可选 `tools[]`，接受 DeepSeek/OpenAI 两种函数声明格式，按 DeepSeek 文档限制校验（最多 128 个、name 1–64 字符、description ≤1024、parameters 为对象）。
- 统一归一为 Chat Completions 嵌套格式，并提供 `toResponsesTools()` 转 Responses API 扁平格式。
- 内置 DeepSeek 目录补当前模型 `deepseek-v4-pro` / `deepseek-flash`，保留旧模型名兼容老配置。

**下一步（P0.1）**：
- 插件工具的**执行适配器**：把 `tools[]` 映射到已有 `mcpServers`（或显式启用的 HTTP handler），调用前走权限与审计，不允许清单里写一段代码就直接执行。
- 在 Agent 回合里把已启用插件的工具名/摘要注入 tool catalog，和内置 21 个工具同一套 `name + JSON Schema` 契约；模型调用后回填结构化观测。
- 模型中心/插件面板显示“这个插件提供哪些工具”，并支持按工具开关。

**验收**：一个只带 `bitbot.plugin.json` + `tools[]` + MCP/HTTP handler 的示例插件，安装授权启用后，模型能在对话里真实调用并把结果写回对话；门禁覆盖拒绝未授权调用。

### P0 — 插件能力面（从“装得上”到“用得上”）

- 插件 manifest 继续只做本地安装、显式授权、审计；不做插件市场/远程下载/签名。
- 把插件 skills / tools / MCP 统一成一张 **Capability Catalog**，桌面和移动端读同一份数据。
- 卸载/停用时撤销已注册工具，避免“面板没了但模型还能调”。

### P1 — 任务闭环（I5：一周端到端）

- 用真实数据跑通：选题 → 稿 → 自审 → 送审 → 排版/封面 → 草稿箱 → 回填 → 周报。
- 人只做发布审批；失败/阻塞要能在对话里看到原因和下一步建议，而不是只写日志。
- 当前前置：真实 `data/goals/goals.json` 还没有目标；先用 `scripts/self_drive_day.js --seed-only` 种下本周目标，再由 `goal_tick --local` 每日推进。

### P1 — 评测与取舍（I6）

- 维护 4 周基线四列（待发/已发/人工分钟/返工次数），至少 5 条 AE 真任务场景。
- 连续两周达不到「≥1 篇/周、人工 <30 分钟/篇」就缩减垂直方向，不加新功能。

### P2 — 主流 Agent 体验一致性

- 继续收敛失败态、工具步骤条、审批卡、引用注脚和媒体卡的展示；任何 `hosts/desktop/` 改动仍按 `harness/skills/botark-design/SKILL.md` 流程与门禁走。

## 明确不做（当前阶段）

- 插件市场、远程一键安装、代码签名：等本地插件执行闭环与权限模型跑稳再开。
- 为每个新场景写正则分支：只加“能力”，场景由模型组合。
- 在没有一周真实数据前继续堆功能卡片。
