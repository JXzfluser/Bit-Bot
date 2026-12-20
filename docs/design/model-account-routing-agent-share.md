# 模型账号路由与本机 Coding Agent 共享（第 253 轮）

> 状态：已落地（2026-12-20）
> 关联：[`account-and-multidevice-plan.md`](./account-and-multidevice-plan.md)、[`desktop-release.md`](../desktop-release.md)
> 目标：让本机主流 Coding Agent（Claude Code / Codex CLI / Pi / OpenCode）通过 BitBot 标准协议出口，共用 BitBot 账号池、路由别名与模型；同时补齐模型账号路由出口。

---

## 1. 一页纸

| 问题 | 结论 |
| --- | --- |
| 账号池在哪 | 仍在桌面壳本机 `llm_accounts`（凭据只在本机，不上传服务器、不进仓库） |
| 共享怎么做 | 桌面壳起回环 LLM 网关 `127.0.0.1:<port>`，对外提供三种标准协议出口；本机 Agent 只拿网关地址 + 网关 key |
| 支持哪些协议 | OpenAI Chat Completions `POST /v1/chat/completions`、Anthropic Messages `POST /v1/messages`（含 `count_tokens`）、OpenAI Responses `POST /v1/responses` |
| 路由别名 | `GET /v1/models` 在真实 `provider/model` 之外追加 `default` / `cheap` / `quality`（`owned_by:"bitbot"`，`routing_profile`） |
| 本机 Agent 接入 | 模型中心「共享给本机 Coding Agent」按网关状态生成四张接入卡，一键复制环境变量 + 配置片段；不写用户全局配置、不读旧 key |
| 账号切换/限流 | 三协议共用同一套 `planCandidates` → 账号冷却 → 失败切换 → 审计；流式 SSE 按协议编码 |

---

## 2. 架构

```
Claude Code ──/v1/messages──┐
Codex CLI  ──/v1/responses─┤
Pi         ─/v1/chat/completions─┤   回环网关 hosts/shared/llm_gateway.js
OpenCode   ─/v1/chat/completions─┤   ├─ 鉴权（网关 key 哈希）
                                 │   ├─ 路由：default / cheap / quality → planCandidates
                                 │   ├─ 账号池：llm_accounts（本机凭据）+ 冷却/切换
                                 │   └─ 转译桥：
                                 │        llm_anthropic_bridge.js
                                 │        llm_responses_bridge.js
                                 └──────────────► 上游 provider（OpenAI/Anthropic 兼容）
```

### 2.1 模块边界

- `hosts/shared/llm_anthropic_bridge.js`：Anthropic Messages ⇄ OpenAI Chat Completions 纯转译（system 块、文本/图片、`tool_use`/`tool_result`、tools/input_schema/tool_choice、stop_sequences、max_tokens、usage、stop_reason）；有状态 SSE 编码器（`message_start` → `content_block_start/delta/stop` → `message_delta` → `message_stop`），支持文本与 `input_json_delta` 工具流；`approxInputTokens` 供 `count_tokens`。
- `hosts/shared/llm_responses_bridge.js`：OpenAI Responses ⇄ Chat Completions 纯转译（`instructions`/`input`、`function_call`/`function_call_output`、flat tools、`max_output_tokens`、`tool_choice`）；流式编码 `response.created` / `output_item.added` / `content_part.added` / `output_text.delta/done` / `function_call_arguments.delta/done` / `output_item.done` / `response.completed|failed`；namespace 工具与 reasoning 项跳过不伪造。
- `hosts/shared/llm_agent_presets.js`：纯函数，按 `baseUrl/model/key?` 生成四个 Agent 的接入片段，不写盘、不读用户凭据。
- `hosts/shared/llm_gateway.js`：网关主体；三协议共用账号计划/冷却切换/审计；`completeChat` 按 format 输出 OpenAI / Anthropic / Responses 响应；`pipeStream` 按 format 选用 SSE 编码器。
- `hosts/desktop/ipc/llm_gateway.js`：新增 `action.op === "agentPresets"`；未运行时如实返回 `gateway_not_running`。
- `hosts/desktop/features/model_center.js/.css` + `i18n_dict.js`：模型中心「共享给本机 Coding Agent」四张卡 + 复制按钮 + 密钥占位提示；全 token 样式、三语文案。

---

## 3. 协议与路由契约

### 3.1 端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/v1/models` | 真实 `provider/model` + 路由别名 `default` / `cheap` / `quality`（仅当 `planCandidates` 真能派发候选时出现） |
| `POST` | `/v1/chat/completions` | OpenAI Chat Completions（流式/非流式/工具） |
| `POST` | `/v1/messages` | Anthropic Messages（Bearer 或 `x-api-key`；错误体为 Anthropic `type:"error"`） |
| `POST` | `/v1/messages/count_tokens` | 输入 token 估算 |
| `POST` | `/v1/responses` | OpenAI Responses（流式/非流式/函数工具）；错误体为 OpenAI `error` |

### 3.2 账号路由与审计

- 请求 model 为 `default` / `cheap` / `quality` 时走对应路由档案，按账号池可用性、优先顺序、冷却时间派发候选；上游失败自动切换下一个候选。
- 三协议共用限流、网关 key 校验、账号健康记录与审计；审计只记录 `key_id` / key 尾号 / model / stream / provider / 状态 / 耗时，不落明文 key、不落 prompt。

### 3.3 安全边界

- 网关只监听 `127.0.0.1`；密钥哈希存本机数据目录；新建 key 明文只在创建当次回包出现。
- Agent 配置 JSON（Pi / OpenCode）只引用环境变量 `BITBOT_GATEWAY_KEY`；预设未传 key 时只提供 `<GATEWAY_KEY>` 占位符，不伪造、不落盘。
- 不下发、不上传本机账号凭据；云服务器只承载账号/空间控制面，不持有本机 LLM key。

---

## 4. 四个 Agent 接入方式

| Agent | 协议 | 入口 | 配置方式 |
| --- | --- | --- | --- |
| Claude Code | Anthropic | `origin` + `/v1/messages` | `ANTHROPIC_BASE_URL=origin`、`ANTHROPIC_AUTH_TOKEN=<key>`、`ANTHROPIC_MODEL=default`、`ANTHROPIC_SMALL_FAST_MODEL=default`、`CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1`，运行 `claude` |
| Codex CLI | OpenAI Responses | `/v1/responses` | `codex exec --skip-git-repo-check -m default -c model_provider=bitbot -c 'model_providers.bitbot.name="BitBot"' -c 'model_providers.bitbot.base_url="<base>"' -c model_providers.bitbot.env_key=BITBOT_GATEWAY_KEY -c 'model_providers.bitbot.wire_api="responses"' "你的任务"`，不改全局配置 |
| Pi | OpenAI Chat | `/v1/chat/completions` | 合并 `~/.pi/agent/models.json` 的 `providers.bitbot`（`baseUrl`、`api:"openai-completions"`、`apiKey:"$BITBOT_GATEWAY_KEY"`、`models:[{id:"default"}]`），运行 `pi --provider bitbot --model default -p "你好"` |
| OpenCode | OpenAI Chat | `/v1/chat/completions` | 合并项目/全局 `opencode.json` 的 `provider.bitbot`（`npm:"@ai-sdk/openai-compatible"`、`options.baseURL`、`options.apiKey:"{env:BITBOT_GATEWAY_KEY}"`、`models.default`），运行 `opencode run -m bitbot/default "你好"` |

---

## 5. 验收证据（第 253 轮）

- 门禁：`prove_llm_gateway` 234/0（G-13/G-14/G-15/G-16）、`prove_view_coord` 98/0、`prove_runtime_parity` 15/0、`prove_desktop_pack_includes` 4/4、`prove_copy_contract` 16/0、`prove_space_sync_ui` 91/0、`check_harness` 128/0、`audit_style` 0 违规、`verify_ui` PASS 4/4（⚠ AH-05 既有基线红）。
- 真实 CLI（隔离 HOME 后经 BitBot 网关 → stub 上游）：Claude Code `OK`（≈1s）、Codex CLI `OK`（≈10s）、Pi `OK`（≈0.4s）、OpenCode `OK`（≈2s）；stub 收到 6 次 `/v1/chat/completions`，审计 6 条 `true:default`。
- 安装版真机 CDP：模型中心「共享给本机 Coding Agent」四张预设卡渲染、复制按钮可用、无 pageerror（见迭代日志）。

---

## 6. 后续可选

1. 路由档案可视化编辑：在模型中心给 `default` / `cheap` / `quality` 配置候选池顺序。
2. 网关局域网/域名出口：当前仅回环；跨端共享账号池需要另外的 TLS + 鉴权方案，不默认放开。
3. 用量账本按 Agent/网关 key 聚合展示。