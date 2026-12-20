# 本地模型对接：无工具模型降级链（第 264 轮）

> 触发：用户原话「是模型不行？所有还是要把本地能用的模型对接好，用 skill 全部优化好」。
> 一句话：**不是模型不行，是链路把带 `tools` 的请求打给了只声明 `completion` 的本地模型。**
> 本轮把「已有本地模型真正能在对话里用」这件事做实：自动降级 + 能力可见 + 门禁。

## 1. 一手证据（2026-12-20 本机实测）

| 项 | 观测 |
| --- | --- |
| 本机服务 | `/opt/homebrew/bin/ollama` 0.20.6 在跑，`127.0.0.1:11434` |
| 模型清单 | `/api/tags` 只有 `gemma2:2b`（2.6B, Q4_0） |
| 模型能力 | `POST /api/show {"name":"gemma2:2b"}` → `capabilities: ["completion"]`（**没有 `tools`**） |
| 带工具 | `POST /v1/chat/completions` + `tools` → HTTP 400 `{"error":{"message":"registry.ollama.ai/library/gemma2:2b does not support tools","type":"invalid_request_error"}}` |
| 不带工具 | 同一条请求 → HTTP 200，约 2–3 秒回话 |
| BitBot 现链路 | 内核 AgentLoop 每一跳 `agentLoopTools: true` → `host_ffi.executeLlmChat` 恒挂工具清单；`llmShouldFailover(400)` 不触发 → 用户直接看到失败 |
| 数据现状 | `data/llm/local_links.json`：ollama 已 linked → provider `ollama-local`（`models:["gemma2:2b"]`）；`active.json` 仍是 deepseek |

结论：本机**唯一**能用的本地模型，在对话里 `llm_chat` 必 400，所以「模型中心接入了、对话里用不了」。根因不在模型质量，在请求形状。

## 2. 方案（不谎报能力，只降级）

```
内核 llm_chat ──▶ wire.dispatch
                    │ ① 查 <dataRoot>/llm/model_caps.json：该 provider::model 已知 tools:false ？
                    │      是 → 直接 agentLoopTools:false（不带 tools）
                    │      否 → 照旧带 tools
                    │ ② 若带 tools 失败且原文匹配「不支持工具调用」
                    │      → 记 model_caps.json + 同一跳去掉 tools 重试一次
                    │ ③ 其它失败（401/429/500/超时…）→ 原样上报，不重试、不吞错
                    ▼
             host_ffi.executeLlmChat（零改动；host_ffi.js 行数已到基线，不动）
```

- `hosts/shared/llm_local_tools.js`（新，零依赖纯模块 + 一个 JSON 缓存）：
  - `isToolUnsupportedError(text)`：认 Ollama 原文 / 兼容网关几种说法 / 中文原文；别的不误判。
  - `modelKey(providerId, model)` → `provider::model`；`capsPath(dataRoot)` = `<dataRoot>/llm/model_caps.json`。
  - `loadCaps / saveCaps`（原子写 tmp+rename，坏 JSON 回空，不抛）、`isToolsDisabled(caps, …)`、`toolsAllowedFor(dataRoot, …)`（无记录 → true，不误伤）、`rememberNoTools(…)`。
- `hosts/shared/agent_loop_product_wire.js`：`llm_chat` 跳加上述 ① ② 三步；降级发生时 `state.toolDegraded = {provider_id, model}` 如实留痕；其它分支、错误码、进度上报逐字不变。
- 能力可见（模型中心 · 接入页 · 本机来源）：
  - `llm_local_sources.showSupportsTools(json)`：`capabilities` 含 `tools` → true；列了但不含 → false；认不出 → null（不猜）。
  - `ipc/llm.js` 的 `probeLocal`：每个来源附 `no_tools: []` —— 一半来自 `model_caps.json` 缓存，Ollama 另用 `POST /api/show`（短超时 900ms，缓存已覆盖的不重复问）当场问 `capabilities`。
  - `features/model_center.js` `localRow`：`no_tools` 非空时在本地源行多一行提示（复用既有 `.mc-local-hint`，不加 CSS）：**不支持工具调用（gemma2:2b）：对话里自动降级为纯聊天，工具类任务请换模型**。三语键 `mcLocalNoTools`（zh-CN / zh-TW / en）。

## 3. 验收与证据

| 检查 | 结果 |
| --- | --- |
| `node scripts/prove_local_tool_fallback.js` | **pass=62 fail=0**（LT-01～LT-05：识别/缓存/真实 host_ffi+本地桩 wire 链路/能力可见/接线） |
| 真实本机端到端（临时脚本，不入库） | 第 1 跳 2.1s：带 tools 撞 400 → 同跳重试 → 正文「1 + 1 等于 2 。」；`state.toolDegraded = {ollama-local, gemma2:2b}`；`data/llm/model_caps.json` 写入 `ollama-local::gemma2:2b → tools:false`；第 2 跳 232ms 直接不带 tools → 「好的！ 😊」 |
| 真实 IPC 探测（临时脚本） | `bitbot:llm:localSources` 返回 ollama `state:"linked"`, `models:["gemma2:2b"]`, `no_tools:["gemma2:2b"]` |
| 相关门禁回归 | `prove_llm_local_sources` 77/0 · `prove_model_center_tabs` 38/0 · `prove_llm_agent_routes` 68/0 · `prove_llm_gateway` 235/0 · `prove_agent_loop_product_wire` 52/0 · `prove_gp96_progress` 35/0 · `prove_agent_loop_a7_a8` 23/0 · `prove_hot_collect` 64/0 · `prove_hot_digest` 41/0 · `prove_space_sync_ui` 91/0 · `prove_box_pack_list` 25/25 · `prove_gate_ratchet` OK |
| `node scripts/gate.js --all` | **OK 95/95**（60.2s；264 新登记 `prove_local_tool_fallback`） |
| `verify_ui.js` | PASS 4/4（audit_style 20 文件 0 违规；AH-05 仅既有红：`runtime_server.js` 4479>4437、`app_main.js` 25990>25932，本轮零改动） |
| 同步的版本门禁 | `features/index.js?v=20261230c → 20261230d`（`prove_hot_collect` HC-12、`prove_hot_digest` HD-04、`prove_llm_gateway` G-15、`prove_space_sync_ui` SU-11）；未改 CSS，故 `model_center.css?v=20261229b` 不动 |
| 打包清单 | `scripts/pack-box.sh` 共享清单补 `llm_local_tools.js`（wire 在 Box 扁平包内 require 它） |

## 4. 诚实边界

- 降级 = 纯聊天：本地小模型**没有工具能力**，查文件 / 读写 / 联网 / 群协作这些工具类任务它做不了；提示里已明说「工具类任务请换模型」。不是「修好了工具调用」。
- 首次撞 400 的那一跳会有一次额外的本机往返（Ollama 本地 < 100ms，可忽略）；之后走缓存不再撞。
- 缓存键是 `provider::model`：同名模型换到别家 provider 不受影响；真实要「重测能力」可删 `<dataRoot>/llm/model_caps.json`（后续可加 UI 入口）。
- 未动 `host_ffi.js`（行数余量 2 行）、`runtime_server.js`、`app_main.js`；未新增 IPC / preload 桥 / 同步 IPC。
- `data/` 目录未跟踪，本轮真机实测写的 `data/llm/model_caps.json` 与 `data/llm/turns/*.json` 不进提交。

## 5. 下一步候选（265 评审）

1. ~~**本地模型清单同步**~~（265 done）：`llm_local_sources.diffModels` 纯函数对比接入清单与 `/api/tags` 当前清单，probeLocal 挂 `stale / stale_added / stale_removed`；IPC `op:"sync"` 刷新 provider 的 `model/models`（保留 label / env_key）并写回 `local_links.json`；模型中心本地源行出「同步模型」按钮与新增/下线计数。门禁 `prove_local_model_sync` 40/0；真机 Ollama `gemma2:2b` 清单一致 → `stale:false`。
2. **模型中心「重新检测能力」**：清 `model_caps.json` 对应项 + 重探 `/api/show`；pull 到带工具的新模型时不用手动删文件。
3. **陈旧自定义 provider 清理提示**：`data/llm/providers.json` 里躺着 `my-local`（`llama3.2`，Ollama 里没有这个模型 → model not found），对这类「base 指向本机服务但模型不在清单里」的行给一句提示 + 一键删除。注意误报边界：服务临时不可达不能判死。
4. AIHOT 后续切片（摘要句带「已在选题池 k 条」）顺延。