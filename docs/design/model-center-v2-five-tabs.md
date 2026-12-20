# 模型中心 v2 —— 按 Magpie 五个页签推翻重写（第 266 轮）

> 面向：BitBot 桌面端 `hosts/desktop/features/model_center.js` / `model_center.css` 与相关门禁。
> 决策：不再在 257–265 的「三页签壳子」上打补丁，按 Magpie（usemagpie.ai）的一级 IA 整屏重写。

## 1. 为什么推翻

第 257 / 258 / 264 / 265 轮都在旧三页签（接入 / 选用 / Agent）里继续堆：
凭证区还在回调 app_main 遗留的旧供应商行（`legacyRow`），本机账号 / 实验模式藏在 `<details>`，
网关与 Agent 混在第三页，CSS 里 `.mc-card/.mc-note/.mc-pill/.mc-btn` 还是**全局裸类**，
被迫在 `#mobile-control-modal` 写反向覆盖。用户连续反馈「乱 / 拉胯」。

根因不是卡片多，而是**一级信息架构缺位**：没把「模型从哪来 / 怎么排先后 / 给谁用 / 怎么对外 / 花了多少」
分成互不串台的地方。

## 2. 新 IA：固定五个页签

| 页签 | id | 回答的问题 | 主要内容 |
| --- | --- | --- | --- |
| 选用 | `models` | 给每个「用模型的地方」选模型 | ① BitBot 对话 hero（当前模型 / 状态 / meta / 测试当前 / 更换模型）＋ 内联搜索选择器；② 本机 Coding Agent 四行（模型下拉 + 接入片段） |
| 供应商 | `providers` | 模型从哪来 | 一行一家（字母 mark + 徽章 + 模型数 · host）；展开 = 模型 chips（点一下设为当前）+ 填/清密钥 + 刷新实时清单；「＋ 添加供应商」= 本机服务 / 本机账号授权 / 自定义端点三组 |
| 路由 | `routing` | 先后顺序怎么排 | 三张路由组卡（default / cheap / quality，`profile/<id>`）＋ 当前组顺序链（主选 / 备用 / 自动兜底，备用行 ↑↓✕）＋ 统一模型池（设为当前 / 加为备用 / 未登录→登录） |
| 网关 | `gateway` | 怎么对外 | 一张卡三段：本机网关状态（启停 / 地址 / 累计）+ 出口密钥（新建一次性明文 / 吊销）+ 多账号会话（状态 / 重试 / 刷新） |
| 用量 | `usage` | 花了多少 | 当前账号 hero（额度 / 明细 / 更新时间）+ 全部账号行（登录态 / 额度 / 未登录→登录） |

交互约定：
- 顶栏 `.mc-tabbar` = 胶囊分段槽 + 右侧 32px 圆形「刷新全部」；默认页 `models`。
- 「未登录 → 登录」三条入口（选择器、模型池、用量行）统一 `focusProviderKey(providerId)`：
  切到供应商页、展开该家、滚动并聚焦密钥框。
- 所有状态变化走 `paint()`：按当前页签从模块状态重建整块 `.mc-pane`，输入焦点与滚动位置靠 `data-fk` 保留。
- 加载器（`loadRouter / loadLocalSources / loadExperimental / loadLocalAgents / loadAgentRoutes /
  loadAgentPresets / loadGateway / loadAccounts / loadProvModels`）用 `inflight` 去重，完成后 `paint()`；
  数据是全局的，旧请求回来也直接落状态，不做 seq 丢弃。

## 3. 保留的能力（零回退）

- 第 258 轮：每个本机 Coding Agent 一行，模型下拉 + 接入片段（`llmAgentRoutes` / `agentPresets`，复制优先走主进程剪贴板桥再降级 `execCommand`）。
- 第 264 轮：本地小模型「不支持工具调用」提示（`s.no_tools` / `mcLocalNoTools` / `.mc-local-caps`）。
- 第 265 轮：linked 服务的清单差异计数 + 「同步模型」（`s.stale` / `mcLocalSync*` / `llmLocalSources({op:"sync"})`）。
- 第 228 轮：实验模式（自定义端点）收进「添加供应商」第三组，默认关闭 + 风险条 + 表单 + 导入列表。
- 网关三协议出口、出口密钥一次性明文、多账号会话状态机文案全部原样保留（只换信息层级，不再折叠）。

## 4. 样式与作用域（botark-design）

- 新 `model_center.css` **每条选择器都以 `#model-modal` 起头**（门禁 T-15 机器化检查），
  彻底消除与 `#mobile-control-modal .mc-*` 的撞名；旧文件里 144 个全局裸 `mc-*` 类已清空，
  已核对 `index.html` 移动端弹窗不依赖其中任何一条（`ui_chrome.css` 自带一套）。
- 只用 `--ark-*` token（淡色 `color-mix`），无裸 hex / `!important` / `transition: all`（`audit_style` 0 违规）。
- Sand 语言：胶囊按钮（主 CTA accent 底）、32px 圆形图标按钮（图标只从 `window.__arkIcon`）、
  h20 状态徽章（圆点 + 10% 状态色底）、16px 卡片 hairline + surface、空态 dashed、输入 h36 聚焦 accent 环、
  `tabular-nums`、字号 13/12/11、标题 15/600、hero 20/600。
- 文案全部走 `T()`，三语进 `i18n_dict.js`：本轮新增 35 键（三处等数），删旧页签键 `mcTabConnect / mcTabUse / mcTabAgents`，
  改写 `modelCenterSubtitle / mcGwTitle / mcGwSub / mcAgentShareNotRunning / mcCurrentHint` 指向新页签。

## 5. 门禁

- `scripts/prove_model_center_tabs.js` 整体重写（66 断言，T-01～T-15）：五页签 / hero / 选择器（搜索 / 未登录跳转 / 已登录 switchTo）/
  Agent 行与片段 / 换模型 / 供应商展开 + 保存/移除密钥 + 实时清单 / 添加供应商两组本机源 + 同步 / 实验模式启用 + 表单 /
  路由三卡 + 链移动/移除 + 池按钮 / 网关三段 + 新建/吊销密钥 + 启停 + 重试 / 用量 hero + 登录跳转 / Host 太旧不炸 /
  旧串反例 / CSS 作用域。
- 版本串：`features/index.js?v=20261230f`、`model_center.css?v=20261229c`，同步 HC-12 / HD-04 / G-10 / G-15 / L-09 / MS-04 / LT-04 / SU-11。
- `prove_llm_agent_routes.js` 的三语键清单改用新页签键。

## 6. 边界 / 遗留

- 不改 `app_main.js` / `runtime_server.js` / `host_ffi.js`（AH-05 基线红保持原样）；`C.legacyRow` 本轮起不再被调用（app_main 侧死代码清理留后续轮次，需同步下调 AH-05 基线）。
- 不做：路由组策略模式（smart/rotate/usage）、Usage token/费用统计（需网关 audit 补 usage）、精准改用户本地 Agent 配置文件。