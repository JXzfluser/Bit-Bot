# LOOP 主线任务规划（第 342 轮起）

> 目标：把 BitBot 从「聊天 + 定时任务」推进到「**可版本化的交付流程（LOOP）+ 人在关键点决定**」。
> 依据：LoopForge（Tencent，MIT）的做法——LOOP = Agent / Script / Human gate 节点 + 失败回到指定步 + 人批准或打回某步；以及 BitBot 自己的诚实底线（不伪造放行、没有通道就真的停）。
> 架构词汇按 `codebase-design` skill：module / interface / depth / seam / adapter / leverage / locality；领域词按 `GLOSSARY.md`。

## 现状（起点）

- `hosts/shared/wechat_pipeline.js`：公众号流程写死在代码里，改一步要改代码；没有「节点」概念，也没有「打回第 N 步重跑」。
- `hosts/shared/goal_store.js` + `scripts/goal_tick.js`：目标 + 预算 + tick，但目标是「每天派一句 prompt」，不是可复用流程。
- `hosts/shared/local_agent/*`：四个引擎的 adapter、工作过程、diff、撤销、停止、事前审批协议（第 341 轮）——**执行者**已经够好，缺的是「谁来按什么顺序调用它」。
- 没有「需求 / 运行 / 产物 / 成本」串起来的对象。

## 模块设计（v1 已落，第 342 轮）

```
hosts/shared/loop/
  definition.js   validateDefinition / normalizeDefinition   （纯校验，不碰 IO）
  runner.js       startRun / resumeRun                       （纯编排，执行者注入）
  templates.js    platform-check / wechat-content + platformScripts（确定性脚本）
scripts/loop_run.js   命令行：跑模板、停在 gate、--resume 续批、--from 从某节点重跑
scripts/prove_loop_engine.js  门禁（已登记 scripts/gate.js）
```

接口（调用方只需知道这些）：

- `startRun({definition, input, executors:{agents,scripts,workdir}, gate, store})` → run 状态。
- `resumeRun({state, definition, ..., gate, fromNode?})` → 续批 / 重跑。
- 节点三类型：`agent`（按 role 找执行者）/ `script`（按 run 找确定性脚本）/ `human_gate`（等 `gate(node,state,artifacts)` 回 `approve|send_back`）。
- 三条硬规则：没有 gate → `status:"waiting"` 真停；失败按 `on_fail.goto` 回去且有 `max_attempts`；打回按 `send_back` 回去且有 `max_rounds`。

## 轮次拆分（持续迭代）

| 轮次 | 任务 | 验收（门禁） |
|---|---|---|
| **342（本轮）** | LOOP 引擎 v1：定义校验 + runner（顺序 / 失败回退 / gate 暂停-续批 / 从节点重跑 / 落盘）+ 两个内置模板 + CLI demo | `prove_loop_engine` 40/0；`loop_run --template platform-check` 停 gate → `--resume --gate approve` 到 done，报告文件真实写出 |
| 343 | **挂真实执行者**：把现有内容流水线的函数接成 `wechat-content` 的 5 个执行者（选题/写稿/审稿 agent → 走既有模型回合；格式校验/交付 script → 走既有脚本），用真数据跑通一条 run | 新 `prove_loop_wechat.js`：一条真 run 从选题到交付，产物路径可打开；失败可回到 draft |
| **344（已落）** | **需求对象**：goal 升级为 requirement（id、来源、指向的 LOOP、run、产物、成本）；run 状态写 `data/loops/runs/`；「今天需要你决定什么」读模型 `hosts/shared/loop/decisions.js` + `scripts/loop_decisions.js` | `prove_loop_requirements` 44/0 |
| **345（桌面已落）** | **收件箱 / 审批卡（桌面）**：`hosts/shared/loop/inbox_service.js`（list / start / answer：批准、打回后停回门口、从某步重跑）+ IPC 域 `ipc/loop_inbox.js` + preload `loopInbox` + 运行时方法 `loop.inbox.*` + 桌面铃铛角标与 Sand 面板 `features/loop_inbox.{js,css}` | `prove_loop_inbox` 49/0；`verify_ui` 4/4；**手机端与真机点击 e2e 未做**（见 345b） |
| 345b（下一步） | **手机点批准**：把 `loop.inbox.list/answer` 接到手机页（`cloud_control_server.js` 的 `/m` 页 + JSON 接口，需走它自己的登录态）；真机 CDP e2e：run 停在 gate → 点批准 → done；打回 → 重跑后停回门口 | 手机侧接口测试 + 桌面真机截图/点击 e2e |
| **346（已落）** | **从一次成功的 run 固化成一个版本化 LOOP**：`hosts/shared/loop/library.js` —— 存 `<dataRoot>/loops/definitions/<id>.json`（`{id, versions:[{version, savedAt, definition}], updatedAt}`，先校验后存、每次 +1 版本、旧版本可查）；`promoteRunToLoop` 只认 `status:"done"` 的 run（停在审批/失败一律 `run_not_done`），固化时记 `base`（执行者家族）与 `source.fromRunId`，版本接在源版本后面（内置 v1 → 固化 v2），可换 `id` / `title`；`resolveDefinition` 先库后内置模板，`inbox_service` 的 start/answer 都走它、执行者按 `base` 认。入口：`scripts/loop_library.js`（`--list/--show/--promote/--run [--gate approve]`）+ `bitbot:loop-inbox:promote` ↔ `loop.promote`（preload `loopInbox.promote`）。**目录偏差**：规划原写 `data/loops/<id>.json`，因 `loops/` 已放 `runs/` 与 `requirements.json`，改用 `loops/definitions/<id>.json` | `prove_loop_library` 43/0（LL-01…LL-08：存取版本、只认 done、固化版能跑第二条、换 id 仍按 base 认执行者、库优先解析、坏定义被校验拦住、IPC/preload/运行时方法、CLI 全通）；`prove_loop_inbox` 49/0 回归 |
| **347（已落）** | **角色 = 外援 Bot**：`agent` 节点可声明 `engine`（claude / codex / pi / opencode，枚举与 `local_agent_bot` 同源）/ `permission`（plan / workspace / ask）/ `modelSource`（project / follow / model）/ `model` / `cwd`，有 engine 时 `role` 可省（默认节点 id）；`runner` 见到 engine 就把节点交给注入的 `executors.localAgent`，没声明 engine 的老流程照旧按 `role`；新增 `hosts/shared/loop/local_agent_executors.js`（节点 → 外援 Bot 规格 → 调 `direct_run.executeLocalAgent`：模型桥接、权限档、diff、工作过程与群聊/单聊同一条链路；正文 = 节点 prompt + 任务 + 背景 + 已完成步骤结论；失败带回错误码 + 人话 + 已做证据）；`inbox_service.resolveExecutors` 对含外援节点的定义自动挂 `localAgent`（可传 `runLocalAgent` 替身，不联网）；新内置模板 `ext-bot-handoff`：Claude 只读(plan) 出方案 → 人看(gate) → Codex 动手(workspace) | `prove_loop_ext_bot` 61/0（LB-01…LB-07：定义校验归一、执行者入参/结果/失败/停止、runner 路由、模板全链「Claude → 停 gate → 批准 → Codex → done」、打回重跑、执行者装配、固化后仍能跑）；**真实 Claude / Codex 调用未在门禁里跑**（用替身，需可用模型） |
| **348（已落）** | **条件路由 + sub_loop**（v1 明确拒绝、LoopForge 天天在用的两件事）：①`next:[{when:{node,field,op,value}, goto}]` —— 新模块 `hosts/shared/loop/routing.js`（`eq/ne/in/gt/lt/contains/exists` 七个算子；只看**已经跑过的**节点 `status/attempts/decisions/text/title/output.<key>/error` 与 `input.<key>`，不 eval；逐条匹配第一条命中，全不中就按顺序往下；没跑过的节点/没写过的字段当「没有」，不抛错）；`definition.js` 加 `sub_loop` 节点类型与 `validateRoutes`（goto 必须存在、`human_gate` 上写 next 直接拒、字段/算子/取值白名单），归一保留 `next` 与 `sub_loop` 的 `loop/input`；`runner.js` 成功分支走 `routing.pickRoute` 并把「第几条 + 条件人话」记进 history 的 `route` 事件。②`sub_loop` 节点 —— `inbox_service.makeSubLoop`：把另一条 LOOP 当一步**真跑一条新 run**（同 dataRoot、同执行者规则；子 run 记 `parentRunId/parentNode` 可追溯；深度上限 4 层、自引用当场挡、子流程停在人工审批明确报 `sub_loop_needs_approval` 并指出子 run id，不假装跑完）。③失败分支现在也保留已产出的 `artifacts`（证据不丢）。内置模板从 3 条增到 6 条：`draft-route`（measure 按去空白字数 ≥300 分岔：够发直接人看 / 偏短先出补稿清单）、`quiet-check`（纯脚本自检）、`stacked-check`（把 quiet-check 当一步子流程 → 人看 → 归档），`templates.branchScripts` 提供 5 个确定性脚本 | `prove_loop_routing` 68/0（RA-01…RA-09：定义校验、七个算子与顺序匹配、同一份定义两种走法、两条分支端到端、sub_loop 跑通（子 run 落盘/产物回带/人批后归档）、边界（不存在/自引用/太深/嵌套审批）、失败保留证据、固化后仍能分岔、门禁登记）；`prove_loop_engine` 40/0、`prove_loop_inbox` 49/0、`prove_loop_library` 43/0、`prove_loop_ext_bot` 61/0 回归 |
| **349（已落）** | **收件箱面板补「起一条流程」「固化为流程」**（前八轮引擎能做、界面做不到的两件事）：①`listInbox` 的读模型多回两块 —— `loops`（可起流程：内置 6 条 + 库里固化的，同 id 库版本盖过内置、不重复；每条带 `needs`：`""` 能直接跑 / `"model"` 要模型回合（wechat-content）/ `"local_agent"` 要本机 CLI Agent（ext-bot-handoff））与 `promotable`（跑成功、还没固化过的 run，最近 5 条：runId / loopId / 标题 / 步数 / 产物数）；`library.promotedRunIds` 按**所有版本**的 `source.fromRunId` 算，避免同 id 再固化一次后老 run 又冒回列表。②`features/loop_inbox.js`：头下加一条「起一条流程」bar（标签 + 下拉 `#loop-inbox-pick` + 次按钮 `#loop-inbox-start-go`，点开始 → `loopInbox.start({loopId})`；`model_turn_unavailable` 给专门人话「这条要接模型才能跑，换一条不用模型的试试」）；列表末尾加「跑完了，可以固化成流程」区（`doneCard`：流程 id / 步数 / 产物数 + 「固化为流程」次按钮 → `loopInbox.promote({runId})`）。③`features/loop_inbox.css`：面板改纵向 flex（多一条 bar 不靠 grid 行号，hidden 时不占行）、`.loop-inbox-start` bar、`.loop-inbox-pill.is-done`、「开始」按钮不换行；全部走 `--ark-*` token。④三语 +13 键；`index.html` 的 `loop_inbox.css?v=` bump。**没加新 IPC 通道**（全走已有的 list / start / answer / promote） | `prove_loop_panel` 44/0（LP-01…LP-07：loops 清单与 needs、同 id 库版本不重复、promotable 只收 done 且固化后消失/不回流、假 ipcMain 走真 `ipc/index.js`：list → start → gate 卡 → approve → promotable → promote → loops 变 library、未知流程与要模型的如实报、UI 静态合同（三个锚点 / 走 window.bitbot.loopInbox / CSS token / 版本号 bump）、三语 13 键齐全且英文无中文、门禁登记）；回归 `prove_loop_engine` 40/0、`wechat` 22/0、`requirements` 44/0、`inbox` 49/0、`library` 43/0、`ext_bot` 61/0、`routing` 68/0、`prove_copy_contract` 16/0、`verify_ui` 4/4（`architecture_health` 既有 AH-05 红已如实标）；**真机 e2e**（`BITBOT_DATA_ROOT` 临时目录 + 调试口 9333 + `sim_user.mjs`）：开面板 → 选 platform-check 点开始 → 出 gate 卡 → 点批准 → 出「跑完了」卡 → 点「固化为流程」→ `platform-check:library:v2` 落盘、promotable 清零 → 选 wechat-content 点开始 → 如实提示要模型 |
| **350（已落）** | **嵌套审批**：子流程停在 human gate 时不再报 `sub_loop_needs_approval` 失败 —— ①`runner.js` 等待协议：执行者回 `{wait:true, waitFor}`，这一步记 `waiting`（cursor 留在这步、`st.waitFor` 落盘），不记失败也不假装跑完；成功/失败清 `waitFor`；打回 / 从某步重跑把 `waitFor` 清掉（重做那步 = 重做）。②`inbox_service.makeSubLoop`：子 run 停在 gate → 回 `waitFor:{kind:"sub_loop", runId}`；上层被接回时按节点上的 `waitFor` 找回**同一条**子 run（done 回带 `output.subRunId` / waiting 继续等 / failed 如实 `sub_loop_failed`）。③`decisions.waitingOnChild`：停在「等子流程」那步的 run 不进 gate 列表；子流程那张卡带 `parentRunId` 与「这是上层流程的一步子流程，批完会自动接着往上跑」说明。④`answerGate`：对等子流程的上层 run 直接点批准挡回 `waiting_on_sub_loop`；子 run 批完 `done` → `resumeAncestors` 一层层往上续跑（`gate=wait`，上层后面遇到自己的人工审批会停、不越过人审；最多 4 层；装配不出执行者记 `resumed:[{status:"blocked"}]`）；返回值多 `resumed`。⑤`needsOf` 递归看子流程缺什么；内置模板 +1 → 7 条：`stacked-gate`（sub_loop platform-check → 人看 → 归档）。界面零改动、无新 IPC / 新文案 | `prove_loop_nested` 69/0（LN-01…LN-12：等待协议、收件箱归属、挡回上层批准、批子接回上层、批上层 done、打回子流程、上层打回重做子 run、三层嵌套、子流程失败不假装接回、嵌套 needs、真 IPC、登记）；旧用例随结构改 4 处（RA-06 子流程停审批、panel 模板数 6→7）；全量 LOOP 门禁 + `verify_ui` 4/4；真机 e2e（`artifacts/loop-nested-350/`） |
| 351（下一步） | **345b 手机点批准**：把 `loop.inbox.list/answer` 接到手机 `/m` 页（`cloud_control_server.js` + 它自己的登录态），手机上能看收件箱、点批准 / 打回 / 从某步重跑（含嵌套子流程卡）；或把「等子流程时上层那张卡」也在界面标出来 | 手机侧接口测试 + 真机 e2e |

## 非目标（这轮不做）

- 不做服务器编排 / 多租户 / Docker 沙箱（一人公司的本地控制面，走本机 + git 备份回滚）。
- 不做新的 UI 大改；345 轮的界面改动走 `harness/skills/botark-design/SKILL.md` 与它的门禁。
- 不把 `wechat_pipeline.js` 删掉重写——先在它外面套一层 LOOP，跑通再收敛。