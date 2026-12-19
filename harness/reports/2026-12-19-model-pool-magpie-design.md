# 第 214 轮：模型接入按 Magpie 思路重构 —— 账号池 → 统一模型池 → 优先规则链

> 日期：2026-12-19 · 分支：`feat/b8-duty-review` · 范围：模型中心（`hosts/desktop/features/model_center.*`、`hosts/shared/llm_router.js`、`hosts/desktop/ipc/llm.js`、`hosts/desktop/preload.js`、`hosts/shared/runtime_server.js`）

## 结论三句

1. **已落地 Phase 0**：多个账号/供应商下的模型汇成一个统一模型池；每档（默认 / 省钱 / 高质量）可配有序备用链；回退链 = 当前主选 → 规则内已登录模型（按顺序）→ 其余已登录模型自动兜底；未登录模型不进链，下架/未知 key 静默跳过。
2. **接入方式更灵活**：新增异步通道 `bitbot:llm:router`（`llm.router`），渲染层只经 preload 桥接；规则落盘 `data/llm/routing.json`（原子写 tmp+rename）；纯数据逻辑全部收敛在 `hosts/shared/llm_router.js`，Host FFI 仍是跨家回退的执行层。
3. **冗余已删**：旧「内置网关卡」「重复的供应商列表」「重复的 current 徽章」「写死的回退文案」连同 27 个死三语键一并移除；模型中心从五段收敛为三段：当前使用 / 账号与密钥 / 模型池与优先规则。

## 1. 参照 Magpie 的思路（对照，不照搬进程形态）

Magpie（本地模型网关）的核心做法：账号池 + 分组有序回退、429/5xx 自动故障转移、Any Agent Any Model、协议转译与提示词脱敏。

BitBot 不另起一个外部网关进程（第 208 轮已定：内核只发 `llm_chat` effect，协议转换/流式解析/跨家回退都在 Host FFI 这一层）。本轮借的是它的**组织模型**：

| Magpie 概念 | BitBot 落地 |
| --- | --- |
| 账号池 | 现有供应商目录 + 密钥/登录态（`listLlmCatalog` 回显 providers，`llm_quota` 真查余额） |
| 模型分组 / 有序回退 | 三档 profile（`default` / `cheap` / `quality`），每档一条有序链；`planChain` 计算主选→备用→自动 |
| 故障转移 | 执行层仍是 `host_ffi.llmFallbackConfigs`（同家换模型优先、跨家用各家自己 key）；本轮只持久化用户的优先意图，不改执行层 |
| Any Agent Any Model | Phase 2 规划：本地 OpenAI 兼容代理出口，把池子暴露给 Claude Code / OpenCode / Pi 等本地 Agent |
| 协议转译 / 脱敏 | Phase 3 规划：出口侧统一协议、凭据不回显、提示词与密钥脱敏 |

## 2. 架构与数据流

```
listLlmCatalog（FFI 回显 providers + active + routes）
        │
        ▼
llm_router.poolFromCatalog(catalog)  ──→ 统一模型池 pool[]
        │  （当前模型不在清单里也钉进池并标 current，防状态与事实不符）
        ▼
routing.json（用户优先规则：三档 key 有序数组）
        │
        ▼
llm_router.planChain(routing, pool, {profile})  ──→ 回退链 chain[]
        │  role: primary（当前）/ backup（规则备用）/ auto（其余已登录兜底）
        ▼
模型中心渲染：链行（↑↓✕）+ 池行（设为当前 / 加为备用 / 移出规则 / 去登录）
```

- **通道**：`bitbot:llm:router`（`llm.router`）。`payload.action` 可选：`{op: "add"|"remove"|"move"|"reset", profile, key, dir}`；不带 action 只读。
- **落盘**：`<DATA_ROOT>/llm/routing.json`，结构：

```json
{
  "version": 1,
  "updated_at": 1797689059792,
  "profiles": {
    "default": ["<provider_id>::<model>", "..."],
    "cheap": [],
    "quality": []
  }
}
```

- **key 规范**：`provider_id::model`（provider 小写归一），与 `providers.json` 顺序解耦，删一家供应商不串位。
- **纯函数边界**：`normalizeRouting / mutateRouting / planChain / poolFromCatalog` 不碰网络、不改入参；落盘由 `saveRouting` 原子写。
- **诚实态**：未授权的账号型模型不显示成已登录；查不到余额接口就如实写不可查/未登录，不填 0、不编数字（沿用第 211 轮口径）。

## 3. 模型中心三段规格（Sand 语言）

### 3.1 当前使用
- 头部标题 + 说明；右侧「测试当前模型」（复用 `secrets.probeLlm`）。
- 主卡：当前模型 `供应商 · 模型` + 已登录/未配置徽章；副标题提示链在下方。
- 回退说明条：429/5xx 先换同一家下一个模型，再换别家；每家使用自己的密钥。

### 3.2 账号与密钥
- 账号 hero（当前账号、登录态、余额头条 + 明细 + 更新时间）+ 全账号列表（登录态点、余额、登录按钮）。
- 凭据段：各直连供应商的密钥行（`legacyRow` 复用），未绑密钥的行内「登录」按钮滚动定位到对应密钥框。
- 账号型模型（WorkBuddy 等）：走账号授权通道；未授权前不进聊天链路、不假装接通。

### 3.3 模型池与优先规则
- 段控：默认 / 省钱 / 高质量（`--ark-hover` 槽 + 选中块白底 float 阴影）。
- **优先顺序链**：有序号方块 + 模型名 + `供应商 · key` + 角色徽章；主选行 accent 描边；备用行带 ↑ / ↓ / ✕；自动兜底行不显示操作。
- **模型池**：每行模型名 + `供应商 · key` + 来源徽章（实时/缓存/目录）；操作按登录态分流：
  - 当前：只留一份「当前」徽章，不再重复渲染切换按钮；
  - 已登录：「设为当前模型」+（在规则内 →「移出规则」／否则 →「加为备用」）；
  - 未登录：「登录」（滚动定位密钥行）。
- 空态：池子空时一句人话 + 引导去上方绑定账号/密钥。

## 4. 本轮删除的冗余

| 旧内容 | 处置 |
| --- | --- |
| `mc-gateway` 内置路由卡（假 App ID / endpoint / setup 详情 / 可选外部网关徽章） | 整段删除；网关只是可选补充，不占直连列表 |
| 独立「可用模型」列表与「直连供应商」列表两处重复 | 合并进模型池 + 凭据段 |
| current 徽章两份（tags 内 pill + 行尾 `current-lg`） | 只保留一份 |
| 写死的三行回退文案（`mcRoute*`） | 改为当前使用卡的一句诚实说明 |
| 死三语键 27 个（`mcGateway*` / `mcModels*` / `mcRoute*` / `mcProviders*` / `mcRouter*` / `mcOpenCredentials`） | zh-CN / zh-TW / en 三语同步删除，`prove_copy_contract` 三语键集合一致 |
| CSS 中网关/路由/页脚/重复徽章样式 | 随结构删除；新样式只走既有 `--ark-*` token，`audit_style` 0 违规 |

## 5. 分阶段路线（Phase 0 已落地，后续待办）

### Phase 0 —— 池化 + 规则 UI（本轮）
- [x] `llm_router.js` 池/链/规则纯数据模块 + 单测 `prove_llm_router.js`（20 断言：建池、主选钉入、链顺序/角色、未登录排除、未知 key 跳过、三档独立、add/remove/move/reset、落盘往返、坏文件回空）。
- [x] IPC `llm.router` + preload 桥 + runtime_server 方法表在册；`prove_runtime_parity` 账本补登 `llm.quota` / `llm.router`（本轮顺带修复上一轮遗留的 2 条账本缺失）。
- [x] 模型中心三段重写 + 冗余清理 + 三语键。

### Phase 1 —— 账号型模型代理通道（待做）
- WorkBuddy / 豆包 / 千问账号下的模型经账号授权（OAuth / 套餐 endpoint / 自定义模型清单，参照各家客户端配置）接入池子。
- 现状：仓库只有 `workbuddy_cloud` adapter 占位，未接通；未授权前界面如实显示「待授权」，不进聊天链路。
- 验收：授权后模型出现在池内并可设为当前/加备用；取消授权后移出链、不显示已登录。

### Phase 2 —— 本地 OpenAI 兼容代理出口（待做）
- 在本机起一个 OpenAI 兼容端点（默认仅绑 127.0.0.1，共享 token 鉴权），把池子按档位暴露给 Claude Code / OpenCode / Pi 等本地 Agent；Agent 侧只需填 base_url + 模型名。
- 边界：出口只读消费池子；写侧仍走单写者仲裁；不把本机密钥写进 Agent 配置。

### Phase 3 —— 熔断 / 冷却 / 脱敏（待做）
- 按账号记录 429/5xx 失败与冷却时间，链上自动跳过冷却中账号；出口侧协议转译与凭据/提示词脱敏。

## 6. 边界与不做

- 不新增同步 IPC；不增长 `app_main.js` / `host_ffi.js`；新逻辑拆独立 feature 与 shared 模块。
- 本轮不改跨家回退的执行策略（仍在 `host_ffi.llmFallbackConfigs`）；规则只是用户意图的持久化与界面投影。
- 不在界面暴露 errcode / 文件路径 / token；错误态说人话。

## 7. 验证证据

- `prove_llm_router.js`：20/0 通过。
- `prove_runtime_parity.js`：15/0（补登 `llm.quota`、`llm.router` 后全绿）。
- `prove_copy_contract.js`：16/0，三语各 2389 键一致，en 无中文。
- `audit_style.js model_center.css`：0 违规。
- `eval_wechat --all`、`harness_audit`（47/0）、`check_harness`（128/0）、`moon test`（460/460）通过。
- `gate.js --all`：69/71；既有红 `prove_gp96_progress`（缺密钥）、`prove_composer_multiline`（live 浏览器步骤，应用未在自动化环境运行）与本轮无关。
- CDP 复验（亮 / 暗 / en）：三档段控、主选徽章、备用行 ↑↓✕、设为当前、加为备用/移出规则、未登录「登录」；add → 备用入链、move up 换序、remove 移出、cheap 档规则不串 default；英文无残留键名。截图 `/tmp/214-model-light.png`、`/tmp/214-model-dark.png`、`/tmp/214-model-en.png`、`/tmp/214-model-en-pool.png`。
