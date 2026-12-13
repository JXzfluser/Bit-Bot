# 决策记录（最近 8 条；更早的见 `decisions-archive.md`）

> 只写「以后会照着做」的结论：为什么这么定、边界在哪、怎么验证。
> 新决策追加在末尾，编号递增；超过 80 行就把最老的挪进归档。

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
