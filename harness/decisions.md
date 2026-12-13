# 已拍板的决定

只记「以后不再反复讨论」的结论；新决定追加，不删旧理由。

## D-001 上云延后（2026-12-07）
先在本地把真实闭环跑通，再谈云。原因是现在缺的是产出，不是算力。

## D-002 UI 是薄壳（2026-12-07）
运行时独立，桌面/网页/手机只是可替换的壳。禁止把业务逻辑写进某一端 UI。

## D-003 评测先于自改（2026-12-10）
先建内容 evals，再让 Bot 改 Skill；没有评分器的自迭代不算迭代。
同一轮里 Agent 不得修改题库或评分器。

## D-004 不碰现有协作规则（2026-12-09）
`data/workspace/自媒体内容团队/00-profile/COLLAB-RULES.md` 保持现状，不还原、不提交、
不 stage。新规则写进 `harness/`。

## D-005 发布边界（2026-12-04）
发布只到公众号草稿箱；群发、付款、删除、改权限必须人明确点头。

## D-006 一次只改一处（2026-12-10）
一个目标回合只推进一步；一个实验只改一个 Skill。不同时改代码、提示和评测。

## D-007 H3 之前先扩题（2026-12-10）
H2 只证明 3 条 brief 的链路能跑，不证明 Skill 稳定涨分。进 H3 前必须
扩到 20 条 brief，并且同一 brief 至少跑 3 次；否则不拿单次分数做保留决定。

## D-008 数字漂移升为 blocker（2026-12-10）
facts 之外的阿拉伯数字会污染 20×3 的分数基线。评测层 grader 直接判该 run
失败，不再只记录；产品审稿器不改。

## D-009 A/B 只在 harness 侧放宽（2026-12-10）
正常 `A. … B. …`、`A：… B：…` 写法被生产审稿器误判为 `no_ab_cta`。只在
`harness/evals/wechat/grader.js` 里放宽并撤掉误判，不改
`hosts/shared/wechat_pipeline.js`，也不靠固定句式绕开。

## D-010 H3 判定容差选 A（robust）（2026-12-10）
H3 候选判定采用 A/robust：整体门禁至少 +10 个百分点、总分至少 +10%、候选
0 次解析失败；最多允许 1 个 brief 下降，且单 brief 降幅不超过 1/3。理由是
20×3 的单次波动会误杀整体明显更强的候选，但完全放宽会掩盖真实退化。
B/strict 保留为回滚安全档，C/loose 保留为探索档；正式写回仍要求封存题通过。

## D-011 H3.2 先冻结，不再同版 Skill 刷小补丁（2026-12-11）
H3.1 v1/v2 与 H3.2 v3 连续三次被 robust 拒绝：v3 修回 G06/G07/G12/G20，
但 G01/G13/G14/G15 导致 4 个 brief 下降，超过 `maxDrops=1`。冻结 H3.2 单点
候选，直到容差/评审规则拍板或 H3.3 给出可解释方案；正式 Skill 保持 `83095d5c...`。

## D-012 候选生成器只生成，不自动写回（2026-12-11）
H3.3 候选生成器 v0 只把失败簇写成 `harness/candidates/` 候选，不评估、不写
正式 Skill、不碰真实 `data/`；是否胜出仍由 20×3 + robust + 封存题决定。

## D-013 H3.4 写回：标题闸 + 人味闸，保留 robust 总分门（2026-12-11）
H3.4 不降 D-010 门槛，改内容侧补分：标题 ≤22 字且含数字/结果词；正文 ≥30%
短句 + 至少 1 处引语/口语/问句/时间；固定改写绝对化搭配。20×3+robust 连续
两次通过（0.8333→0.9667/3765；0.8→0.9333/3678.35，均 1 降），写回
`4d966ac0...`；release 变体 0.8833→0.9167 被拒，故后续要求同一候选连续 2 次
robust 通过，已落为 `eval_generate --confirm`。
## D-014 上下文身份以会话为准，不信任 UI 的 activeBotId（2026-12-11）
`AgentContext` 槽位是 `<bot>__<session>`；`bitbot:turn` 原先把渲染层 `activeBotId` 当权威。侧栏切会话、重启恢复、迟到列表都能让同一 session 换 Bot，上一轮上下文落在另一个文件，表现为“历史还在、模型失忆”。决策：DM 身份以标题 `<Bot 名> · DM` 为准，Host 回合入口用 `hosts/shared/session_identity.js` 再解析，渲染层 `botId` 只作非 DM 回退；验收为 `prove_session_identity` 17/0（L1）与 `prove_session_context_continuity` 5/0（错 Bot FORGOT、纠回 REMEMBERED）。非 DM 会话尚未落 `bot_id`，作为后续项。

## D-015 公众号发布卡点先查外部配置，不先改代码（2026-12-11）
`40164` 的根因是出口 IP 不在公众号 API IP 白名单，不是产品代码或凭证解析。发布链路卡住时，先跑 `wx.js doctor` 和一次真实 `cover`，按错误码归因；`40164` 只改外部白名单，不伪造 `thumb_media_id`、不改发布器绕过。微信「开发接口管理」已迁移到微信开发者平台，路径为「我的业务 → 公众号 → 基础信息 → 开发密钥 → API IP 白名单」。同时 `doctor` 只回答有没有凭证，不回显 Secret。

## D-016 Moon 工具链升级到 0.1.20261207，仓库一次性迁移新语法（2026-12-11）
CI 一直安装最新 Moon，`moon fmt --check` 因 `} derive(...)` 与 `#derive(...)` 的语法差异变红；本地 `0.1.20261012` 又无法编译新语法。决策：按 CI 的版本迁移，而不是把 CI 钉回旧版（旧版安装包已不可下载）。已用最新 `moon fmt` 迁移 167 个 `.mbt`，并用最新 `moon info` 刷新 21 个 `.mbti`；`moon check`、wasm/native 各 460 测试、`gate --all` 34/34 均以 `MOON_HOME` 指向 `/tmp/moon-full` 验证。副作用：本地旧 `~/.moon/bin` 不能再跑 `moon test`，开发前需安装最新 Moon；`scripts/eval/harness.js` 也不再强行把 `$HOME/.moon/bin` 盖到 `MOON_BIN` 前面。

## D-017 自驱动内容协同：冻结叠加，砍冗余，Goal 空转必补种（2026-12-12）
产品身份固定为「Bot/群 Bot 打真产出」。本阶段冻结：官网打磨、新端/上云/商店、
无关矩阵抬升、不推动北极星的 Skill 刷分。房间 `data/workspace/*/work/*` 嵌套
整仓克隆视为冗余，可用 `scripts/prune_room_worktrees.js --apply` 清理。每日入口
`scripts/self_drive_day.js`：无 open/blocked Goal 时按漏斗补种（人签发布闸 +
下一篇立稿）；一次会话只推一个 Goal 步骤并留证据。

## D-018 界面转正：默认从「IM 大杂烩」切到「内容团队三页」（2026-12-13）
症状：项目「不像产品」。证据不是主观感受——`hosts/desktop/index.html` 已长到 31137 行、
773 个唯一 id、103 个 panel/modal 类、14 个顶层 section；`surface.html`（1322 行）
是设计稿切出来的干净壳，但被 `main.js` 用 `BITBOT_SURFACE=1` 藏成可选，默认仍开旧页。
`surface.html` 本身也不是产品：导航是「对话/指挥/自动化 + Bot 37 / 群组 5」，
且脱离 preload 直接报「启动失败: Cannot read properties of undefined (reading 'bots')」。

决策：
1. 产品表面定为三页：**今天 / 稿件 / 数据**。今天页只回答一件事——「现在需要你点头的有几件」，
   其余是机器正在跑什么、卡在哪。不设 Bot 列表、不设群列表（用户已要求清空 Bot/群 Bot）。
2. surface 转正，旧 `index.html` 退为 `BITBOT_LEGACY=1` 兜底，不再新增入口。
3. 空状态与卡点按一等公民设计：没有阅读数据、5 篇裸稿没图这类事实，要在首屏说出来，
   而不是把「待发」做成一个说谎的数字。
4. 视觉基线见 `docs/product/shell-v1.html`（1440 宽，可直接截图比对）。

不做的：不重构那 31k 行、不为一屏新功能开新面板、不抄横向 IM 形态。
横向是 Teamily 的战场（有钱、有团队、有 iOS 和媒体），纵向公众号管线才是这里唯一的护城河。
