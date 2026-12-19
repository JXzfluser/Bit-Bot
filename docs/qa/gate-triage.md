# 门禁存量红分诊台账（第 161 轮）

> 机器复核：`node scripts/gate.js --all`（68 条全量）
> 元门禁：`node scripts/gate_roster_check.mjs` / `node scripts/prove_gate_ratchet.js` /
> `node scripts/prove_anchor_coverage.mjs`
> 更新：2026-12-19

## 1. 这轮做了什么

两件事，一起收口：

1. **门禁树减脂**：把散落在 `scripts/` 下、没人跑也没登记的 `prove_*` 门禁收回清单，
   补齐 `gate_tiers.json` 的归属与理由；`gate.js` 的入口表作为「有人跑」的来源之一，
   共享 helper 不再被当成孤门。孤门数从 37 条清到 **0**。
2. **存量红分诊**：对 `gate.js --all` 及周边存量红逐条定位根因，
   把「门禁判据过期 / 读源形状过期 / 测试污染真数据 / 环境限制 / 台账漂移」
   与「真产品缺陷」分开；能修断言的修断言，环境类做可复现兜底，不硬凑绿。

> 原则：不为了让门变绿去改产品行为；每条修复只动门禁判据、读源方式、
> 测试隔离或文档台账。唯一涉及运行期文件的是 `hosts/shared/wechat_cover.js`
> 在 Chrome 启动参数补 `--no-sandbox`（受限沙箱下截图所需，与 `wx_cards.js` 一致）。

## 2. 门禁树减脂结果

| 项 | 第 160 轮后 | 第 161 轮后 |
|----|------------|------------|
| `gate_tiers.json` gates | 288（含 2 退役） | **325（323 非退役 + 2 退役）** |
| 孤门（未接线且未退役） | 37 | **0** |
| 未登记 `prove_*` | 38 | **0**（GR1 260 条全部有归属） |
| `runner_helpers` | 1 | 2（新增 `scripts/e2e_shell_ready.mjs`） |
| `gate.js` GATES 入口 | 67 | **68**（新增 `prove_llm_thinking`） |
| `gate_skip.json` 认账 | 180 + 豁免 1 | 不变（`prove_session_context_continuity` 豁免理由更新为已接 L3 条件段） |

接线口径扩展（写入 `gate_tiers.json` 的 `purpose` / `one_entry_point` / `orphan_rule`）：

- 在 `scripts/gate.js` 的 `GATES` 表登记的文件，视同「有人跑」的接线来源；
- `manifest.runner_helpers` 里的共享 helper（`gate_roster_check.mjs`、`e2e_shell_ready.mjs`）
  不计入门形状文件与孤门，但必须在磁盘上存在；
- `prove_session_context_continuity` 接入矩阵 L3 条件段（`G-154`），内核没编译时诚实
  `SKIP`，台账明确 **SKIP ≠ PASS**。

## 3. 存量红分诊表

分类口径沿用 `known_red_ledger.json` 的 kind 词表：
`gate-criterion`（门禁判据/读源漂移，产品没坏）、`environment`（机器/工具链/沙箱不具备）、
`data-hygiene`（测试污染真实数据或残留）、`doc-ledger`（文档台账计数漂移）。

| # | 门禁 | 分诊 kind | 根因（一句话） | 处置 | 复核结果 |
|---|------|-----------|----------------|------|----------|
| 1 | `prove_gate_ratchet` | gate-criterion | 新增 `prove_llm_thinking` 等未在清单/认账表登记，GR1 报归属缺失 | 清单补登记 37 条 + `runner_helpers` 口径；GATES 表登记纳入接线来源 | GR1/2/3 OK（260 条 prove_*：门禁 68 / 仅 CI 11 / 认账 180 / 豁免 1） |
| 2 | `prove_anchor_coverage` | gate-criterion | AC-07 把 34 条只在 `gate.js` 登记的门禁 + 3 条未登记门当成孤门 | 读 `gate.js` GATES 表并入接线来源；AC-08 反向对照同步纳入 | 8/0，孤门 0 |
| 3 | `prove_gate_roster_check` | gate-criterion | 清单 288 条与磁盘 323 个门形状文件对不上 | 补 37 条（36 契约门 + `prove_llm_thinking` + `prove_architecture_health` + `prove_session_context_continuity`）；`e2e_shell_ready.mjs` 归 helper | 7/0 |
| 4 | `prove_box_pack_list` | gate-criterion | `pack-box.sh` 的 shared 清单漏了第 160 轮新增的 `llm_providers.js` / `llm_thinking.js` | 补入清单 | 25/25 |
| 5 | `prove_llm_provider_catalog` | data-hygiene | 变异体 `.tmp_pc_mutant_<pid>.js` 在进程被 kill/timeout 时 `finally` 跑不到，残留进 `hosts/shared` | `MUTANT_TEMPS` 集合 + `exit`/SIGINT/SIGTERM/SIGHUP 清理；`.gitignore` 增 `.tmp_pc_mutant*`；删 4 个残留 | 20/0 |
| 6 | `prove_room_relay` | data-hygiene | 负向对照副本 `.negative_control_*` 同上，异常退出残留 | `NEG_TEMPS` 集合 + 同上钩子 | 30/0 |
| 7 | `prove_gp96_progress` | environment | PATH 上 `~/.moon/bin/moon` 是旧版 0.1.20261012，不认 `#derive` 新语法，报 173 个假错 | `gate.js` 通过 `moon_env.sh` 的 `bitbot_use_moon` 选新 moon（0.1.20261207），经 `MOON_BIN` 传给子进程 | 35/0 |
| 8 | `prove_mobile_console` | gate-criterion | 拆文件后仍只读 `index.html`，读不到 `app_main.js` / `features/*.js` | 改 `readUiSource` / `readMainSource` 合并源 | 22/0 |
| 9 | `prove_runtime_parity` | gate-criterion | 同上，只读 `index.html` | 改 `readUiSource(REPO)` | 15/0 |
| 10 | `prove_arch_deepen` | gate-criterion | 仍直接读 `main.js`，IPC 拆域后锚点搬进 `ipc/*.js` | 改 `readMainSource(REPO)` | 10/0 |
| 11 | `prove_sidebar_summary` | gate-criterion | issue desk 拆域后 `openIssueDetail` / `openIssueDetailPack` 锚点移动 | 按新文件锚点重写 D12 判据 | 47/0 |
| 12 | `prove_felt_loop` | gate-criterion | 文案漂移：`value` 标签改为「已回填阅读」 | 同步断言文案 | 12/0 |
| 13 | `prove_content_workbench` | gate-criterion + environment | 文案漂移（「还在涨 · 41h」「发出约 41 小时…」「刚发出不足 48 小时」等）+ 受限沙箱 Chrome 启动报 EPERM | 同步 B6/B105/B106 断言；`wechat_cover.js` 补 `--no-sandbox` | 149/0 |
| 14 | `prove_publish_handoff_ops` | data-hygiene | 直接读真实 `data/wechat-mp/`，被用户新加的两条未挂 `article_id` 的选题污染；断言与真数据互相干扰 | 整文件重写为 `mkdtemp` 隔离 fixture + 子进程 `BITBOT_DATA_ROOT`，保留原断言意图（F1/F2/S1/N1/T1） | 5/0 |
| 15 | `prove_agency_qa_verdict` | gate-criterion | IPC 拆域后 `desktop_sweep` 从字面量改为 `ctx.hasDesktopSweep()` / `hasDesktopSweep: () => Boolean(desktopSweepTimer)` | 更新 G-07 双锚点判据 | 41/0 |
| 16 | `prove_contract_layer` | gate-criterion + doc-ledger | 裸方法名别名（如 `remaining`）让 JS 属性被误判成生产消费者；另 5 个文件被同样误判 | 非 `.mbt` 消费者只认严符号（`strictSyms`）；重生成 `docs/qa/contract-layer.md`（63 文件 / 7,051 行） | CL1/CL2/CL3 OK |
| 17 | `prove_llm_budget` | gate-criterion | T14 断言 preload 仍写 `ipcRenderer.invoke(...)`，实际已统一为 `invoke(...)` helper | 断言改为 `budget: () => invoke("bitbot:llm:budget")` | 15/0 |
| 18 | `prove_plugin_manifest` | gate-criterion | T27 断言 `manifest.list` 仍用 `ipcRenderer.invoke` 直调 | 断言改为 `manifest: {… list: () => invoke("bitbot:plugins", { op: "list" }) }` | 29/0 |
| 19 | `prove_relay_secure_config` | gate-criterion | RS-10 锚点仍是 `const started = await cnInbound.start();`，main.js 现为 `started = ...` | 更新锚点（第 158 轮已发现，本轮收口） | 11/0 |
| 20 | `prove_m21_trust` | gate-criterion | GP-99 preload `invoke` 形态；GP-103 探针写死 `moon` 并前置旧 PATH；GP-105 渲染路径已改为 `renderMarkdownBody` / `renderUntrustedBody` 走 `BitBotMessageView` | 三条断言按现码更新；探针支持 `MOON_BIN` 且不再硬塞旧 `~/.moon/bin` | 45/0 |
| 21 | `prove_m29_roomchat` | gate-criterion | 仍读原始 `index.html`/`main.js`；preload `orchestrate` 用 `invoke`；`roomTurn` 多参签名；`renderRoomFinalReport(e, failWho)` | 改合并源；preload 形态；按锚点更新四处断言；负向对照改为内存对照，不再写回界面源文件 | 45/0 |
| 22 | `prove_m30_attachpreview` | gate-criterion | preload `attachments.preview` 已改为 `invoke("bitbot:attachments:preview", { path: p })` | 更新断言 | 10/0 |
| 23 | `prove_gp93_links` | gate-criterion | 渲染路径切到 `BitBotMessageView`（`renderMarkdownBody` / `renderUntrustedBody`）；preload `links.open` 用 `invoke` | 更新判据并保留「正文不走 innerHTML」检查 | 21/0 |
| 24 | `prove_sandbox_secrets` | environment | SK6 用 `ps -eo args` 判超时子进程是否还活着；受限沙箱里 `ps` 直接 EPERM | 命令先写 pid 文件再 `exec sleep 30`；`ps` 失败时退回 `process.kill(pid, 0)` 判活（语义不变） | 8/0 |
| 25 | `prove_readiness_ledger` | doc-ledger | contract-layer 修正后 `unwired` 变少 + 矩阵新增 CMs，`product-readiness.md` 摘要与列表过期 | 重生成摘要与清单：用户可达 28 / 部分可达 12 / 仅测试可达 78 / 内核接线 116 / 合计 234 | RD1/RD2/RD3 OK |

### 汇总

- `gate.js --all`：修复前 **55/67**（12 条红）→ 中间态 67/68（只剩 `prove_readiness_ledger`）
  → 最终 **68/68 全绿**（约 55s）。
- 元门禁：`gate_roster_check` 7/0、`prove_gate_ratchet` 全 OK、`prove_anchor_coverage` 8/0、
  `prove_architecture_health` 23/0。
- 与 `scripts/known_red_ledger.json` 的关系：台账管的是 **L1 矩阵**
  （`smoke_grok_desktop_parity.sh L1`）打出来的红行，本轮未改矩阵 L1 段，
  台账 28 条保持原样；本文件分诊的是 `gate.js` 及其周边存量红，二者互不替代。

## 4. 怎么防回潮

1. 新门禁必须同时在 `gate_tiers.json` 有归属、在 `gate_skip.json` 有条目
   （或进 `gate.js` GATES 表），否则 `prove_gate_ratchet` / `prove_gate_roster_check` 直接红。
2. 断言门禁读渲染层/主进程源一律走 `readUiSource` / `readMainSource`，不直读
   `index.html`、`main.js`；拆域/拆文件时优先改读源而不是改门禁。
3. 会写临时文件的变异体/负向对照门禁必须注册 `exit` + 信号钩子清理，临时文件另入 `.gitignore`。
4. 行为测试读写真数据目录时用 `mkdtemp` 隔离 + `BITBOT_DATA_ROOT`，禁止指向 `data/`。
5. 依赖 moon 的门禁从 `gate.js` 注入的 `MOON_BIN` 取二进制，不写死 `moon` 或 `~/.moon/bin`。
6. 沙箱里可能被禁用的系统工具（`ps`、Chrome 无 `--no-sandbox`）要有等价兜底判据，
   不允许把环境限制伪装成绿。
