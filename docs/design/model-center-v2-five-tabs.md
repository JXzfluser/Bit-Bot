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
## 7. 第 292 轮：模型中心去噪 + WorkBuddy 额度接入

- **供应商页去噪**：默认只列已配置 / 当前在用 / 账号型供应商（`S.showUnconfigured=false`）；未配置的收进 `.mc-prov-more` 折叠钮（`mcProvMoreUnconfigured` / `mcProvLessUnconfigured`），点「登录」跳供应商页时自动展开（`focusProviderKey`）。真机：5 家已配置可见，另 5 家收进「更多未配置的供应商（5）」。
- **网关页去噪**：已吊销出口密钥不再逐条占位，只留 `.mc-gw-hidden` 一行「已吊销的密钥 N 条已隐藏」；多账号会话只列 `ready` / `cooldown`，未登录 / 待绑定收成一行「未登录 / 待绑定的会话 N 个已隐藏」。真机：密钥 1 行 + 隐藏 5 条，会话 5 行 + 隐藏 4 个。
- **WorkBuddy 额度接入（只读、诚实）**：
  - 新增 `hosts/shared/llm_workbuddy_account.js`：读 `~/.workbuddy/auth/workbuddy-desktop.info` 的明文安全字段（uid / uin 尾号、登录有效期）与 `~/.workbuddy/cache/acc-product-config-v3-*.json` 的 `models`（id / name / credits 积分倍率 / 上下文 / 能力位）；**绝不读取或回传 accessToken / refreshToken / 加密信封**；余额不落本机，`quota.status="local_only"`，UI 引导去 WorkBuddy 客户端查看。
  - `hosts/desktop/ipc/llm_gateway.js` 增 `workbuddyAccount` op；`model_center.js` 用量页新增 `buildWorkbuddyUsageCard()` + `paintWorkbuddyUsage()`：登录态徽章、账号尾号、登录有效期、67 个模型（前 8 个带积分倍率 chip + `+59`）、诚实说明。
  - 真机结果：`installed=true, logged_in=true, uid_tail=03c8, expires_at=2027-01-17, models=67, 快速 x0.15 / 均衡 x0.50 / 极致 x1.00`。
- **门禁**：`prove_model_center_tabs.js` 66→72 断言（新增 T-07a2 折叠展开、T-12d WorkBuddy 额度卡、T-16a–d 只读模块，含加密字段不回传 / 过期 / 缺目录）；`audit_style` 0；`verify_ui` 4/4（⚠ 既有 AH-05）；`gate --all` 101/101。
- **版本串**：`features/index.js?v=20261221f`、`model_center.css?v=20261221a`（同步 9 个门禁与 `prove_workbuddy_agent` WB-05）。
- **遗留**：路由页三张组卡与 13 项链/模型池尚未去噪；剩余积分走 WorkBuddy 私有接口不接入（不破解加密凭据）；`usage` 页未登录供应商行仍全列。

## 8. 第 293 轮：WorkBuddy 接入生效可验证 + 移除 OpenRouter

- **WorkBuddy 生效状态（只读）**：`hosts/shared/llm_workbuddy_account.js` 增 `readPickedUp(home)`，读 `~/.workbuddy/product-snapshots/acc-product-config-v3-*.json`（缺失时降级 `cache/`），按 `vendor=bitbot` 或 `name` 以 `BitBot · ` 开头识别 BitBot 条目，返回 `picked_up / picked_count / picked_at / picked_custom`。`readModels()` 过滤掉 BitBot 自定义条目，额度卡仍只统计 WorkBuddy 自家 67 个模型。
- **IPC / UI**：`workbuddyStatus` / `workbuddyLink` / `workbuddyUnlink` 回包合并已识别字段；模型中心 WorkBuddy 行已接入时区分「WorkBuddy 已识别 {n} 个 BitBot 模型」（`mcWbPickedMeta`）与「已写入 {n} 个模型 · 重启 WorkBuddy 后生效」（`mcWbLinkedMeta`），接入成功后重新拉取状态。真实本机数据：`picked_up=true, picked_count=9, picked_custom=true`（WorkBuddy 已把条目改写为 `custom-local:*` 并加 `tags:["custom"]`，满足其 `isLocalCustomModel` / `selectConversationModels` 条件）。
- **移除 OpenRouter**：`llm_providers.js` 删目录项并导出 `RETIRED_LLM_PROVIDER_IDS=["openrouter"]`；`llm_quota.js` 删额度规格；`app_main.js` 删设置映射；`i18n_dict.js` 删三语 3 键（共 9 行）；`host_ffi.js` 的 `loadLlmProviders()` 与 `llm_accounts.js` 的 `normalizeAccounts()` 读取时过滤老用户 `providers.json` / `accounts.json` 里的残留条目（不删用户文件）；同步 `prove_llm_adapters.js`（LA-13/14/16 改写 + LA-25 反例 + LA-26 老数据过滤）、`prove_llm_thinking.js`（TT-01 目录 8→7）与文档注释。真机：供应商页 `ready=5, more=4`、`hasOpenRouter=false`；用量页 8 行账号、`hasOpenRouter=false`。
- **版本串**：`features/index.js?v=20261221g`（同步 9 个门禁与 `prove_workbuddy_agent` WB-05）；`model_center.css` 未改。
- **门禁**：`prove_workbuddy_agent` 90→95；`prove_llm_adapters` 24→26；`prove_model_center_tabs` 72/0；`prove_llm_gateway` 235/0；`prove_llm_thinking` 39/0；`audit_style` 0；`verify_ui` 4/4（既有 ⚠ AH-05）；`gate --all` 101/101。
- **遗留**：WorkBuddy 模型选择器里自定义分组的最终展示由 WorkBuddy 客户端决定（本机产品配置已确认识别）；BitBot 对话模型选择器仍只列 BitBot 已配置供应商，不直连 WorkBuddy 加密凭据。

## 9. 第 294 轮：WorkBuddy 可用模型直接进入 BitBot 对话模型选择器

- **问题**：WorkBuddy 已识别 9 个 BitBot 模型，但 BitBot 自己「更换模型」选择器来自 `listLlmCatalog()` 目录，没有任何 WorkBuddy 相关分组；用户不想切去 WorkBuddy 客户端找。
- **方案（只读 + 回环，不碰凭据）**：新增 `hosts/shared/llm_workbuddy_gateway.js`，读取 `~/.workbuddy/models.json` 中 BitBot 写入的条目（`vendor=bitbot` / `name` 以 `BitBot · ` 开头），只接受 `127.0.0.1 / localhost / ::1` 的 `/v1/chat/completions` 地址，合成内存虚拟 provider `workbuddy-gateway`（label「WorkBuddy 可用模型」，`thinking` 默认关闭，模型别名 `default/cheap/quality` 排前，其余 6 个池模型跟随）。
  - key 取条目里的 `apiKey`（仅 Host 内存解析用，不进 `listLlmCatalog` / providers.json / 日志）；移动宿主（`BITBOT_MOBILE_HOST=1`）不暴露。
  - `hosts/shared/llm_catalog_store.js` 承接 `providers.json` 读取/种子/合并并附加虚拟 provider；`host_ffi.js` 29498 → **29466** 行（AH-05 基线同步收紧），`upsertLlmProvider` 写盘前 `withoutVirtual()` 剥掉虚拟行与明文 key。
  - 本机网关 `llm_gateway.js` 的 `catalogSafe()` 过滤 `workbuddy_gateway`：`/v1/models` 不列它、路由别名派发不选它，避免「alias → 本机网关 → 自己」递归或把虚拟模型再写回 WorkBuddy。
- **UI**：`features/model_center.js` 的 `buildPicker()` 把 `workbuddy-gateway` 行排到最上面，分组名走 `provLabel()` + 新三语键 `mcWbGatewayLabel`；供应商管理页 / 实时清单刷新 / 额度账号列表排除该虚拟 provider（避免出现清钥匙、查额度等做不了的按钮）。
- **真机**：`listLlmCatalog` providers 10 家，`workbuddy-gateway`：9 个模型、`key_configured=true`、`hasKey=false`；打开模型中心「更换模型」首组即「WorkBuddy 可用模型」（`default` / `cheap` / `quality` / `deepseek/deepseek-chat` / `qwen/qwen-plus` / `moonshot/moonshot-v1-8k` / `agnes/agnes-3.0-flash` / `agnes/agnes-3.0-pro` / `ollama-local/gemma2:2b`）；供应商页 / 用量页不含虚拟文本。截图 `artifacts/workbench-walk/294-picker-wb.png`。
- **门禁**：新增 `prove_workbuddy_dialog_models.js`（38 断言：纯函数边界 / readProvider / 临时 dataRoot 切模型 + resolveLlmConfig 回环 key + executeLlmChat 打桩校验 Authorization 与 model / providers.json 不落盘 / 网关不自循环 / UI 三语与排除）。`prove_workbuddy_agent` 95/0、`prove_llm_thinking` 39/0、`prove_box_pack_list` 25/25、`prove_llm_adapters` 26/0、`prove_llm_gateway` 235/0、`verify_ui` 4/4（⚠ 既有 AH-05 `runtime_server.js 4479>4437`）。
