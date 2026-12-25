# 架构健康与启动性能基线

本文是 [ADR 0016](adr/0016-startup-performance-and-architecture-ratchet.md) 的落地台账：
记录 2026-12-18 的实测现状、本次已修复项、后续收敛路线和迭代红线。
基线由 `node scripts/prove_architecture_health.js` 机检（只许下降）。

## 1. 现状快照（2026-12-18）

| 指标 | 实测 | 归属 | 门禁 |
|------|------|------|------|
| `hosts/desktop/index.html` | 3,240 行 / 262,727 bytes | 渲染层（壳） | AH-03/AH-04 |
| `hosts/desktop/app_main.js` | 25,932 行 / 1,230,400 bytes | 渲染层主脚本（第 151 轮外移） | AH-05 |
| `hosts/desktop/features/*.js` | 4 文件 / 73,803 bytes | 渲染层功能模块（第 152 轮，原生 ESM） | 记录 |
| 内联 `<script>` 总量 | 1,336 bytes（4 块） | 渲染层 | AH-03 |
| 单个最大内联 `<script>` | 780 bytes | 渲染层 | AH-04 |
| `hosts/desktop/i18n_dict.js` | 6,778 行 / 374,353 bytes | 三语词典（外移） | AH-11 |
| `hosts/desktop/app_protocol.js` | 3,164 bytes（新） | 渲染层协议 | 记录 |
| `hosts/desktop/main.js` | 4,927 行（73 个 handler） | 主进程 | AH-05 |
| `hosts/desktop/ipc/*.js` | 21 文件 / 3,050 行（装配器 + 20 个域 / 93 个 handler） | 主进程 IPC 域（第 154–159 轮） | AH-12 |
| `hosts/shared/host_ffi.js` | 29,498 行（第 160 轮外移内置 provider 目录） | Host FFI | AH-05 |
| `hosts/desktop/product_surface.js` | 7,401 行 | 产品面 | AH-05 |
| `hosts/shared/runtime_server.js` | 4,437 行 | Runtime | AH-05 |
| `preload.js` `sendSync(` | 0 处 | 首屏 IPC | AH-06 |
| `main.js` 日志 tee 块 | 1 份 | 主进程 | AH-07 |
| Host JS vs MoonBit | ~103k 行 vs ~56k 行 | 整体 | 记录，不设硬门 |

> 行数/字节以门禁脚本实时计算为准；上表是当前高水位说明，不要手改数字逃避门禁。

## 2. 启动关键路径

```
scripts/start-desktop.sh
  ├─ moon_env 版本检查
  ├─ make_dev_app_bundle.sh（stamp 命中约 0.2s）
  ├─ 选择 BITBOT_KERNEL_BIN（dev 优先 debug/release 里较新的 exe）
  └─ electron hosts/desktop/main.js
       ├─ 顶层 require shared 模块（~50ms）
       ├─ createWindow()                    ← 首屏必须尽早走到这里
       ├─ setTimeout(250ms) warmKernel()    ← 已后移，不再挡首屏
       └─ ensureCnInbound() ∥ tunnel / daemon ← 并行，不 await 挡 activate
渲染层 index.html
  ├─ window.bitbot.boot() → bootBanner()   ← 已改为零 spawn
  └─ turn("ListMachines", {skipSession:true})
```

### 已修复（本次）

1. `hosts/desktop/main.js`：删除顶部重复 3 份的 `BITBOT_APP_LOG_FILE` tee 代码，保留 1 份。
2. `hosts/shared/run_moon_turn.js`：`bootBanner()` 不再调用 `runMoon(["run","cmd/main",...])`。
   修复了设 `BITBOT_KERNEL_BIN` 时误跑 `desktop_turn.exe run cmd/main` 的 bug，也消除了
   未设二进制时启动期触发 native 编译（最长约 59.7s）的路径；仍保持 try/catch 与
   `ok:false` 可读文案（`prove_app_identity` ID-20 兼容）。
3. `hosts/desktop/main.js`：`warmKernel()` 移到 `createWindow()` 之后异步调度，先让
   窗口/输入区挂载，再与编译器竞争 CPU。
4. `scripts/start-desktop.sh`：debug/release 二进制存在时选较新的；若源码 `.mbt` 比
   所选 exe 新，打警告提示先 `moon build --target native`（不自动编译）。

### 已修复（第 148 轮：ADR 0016 P0 收口）

5. `hosts/desktop/preload.js` + `hosts/desktop/main.js`：消除顶层
   `sendSync("bitbot:runtime:config")`。配置改为异步 `ipcRenderer.invoke`（主进程
   `ipcMain.handle`）；preload 评估时发起，首个 `invoke` / `runtime.call` 等同一个 promise
   就绪后再决定走 HTTP 还是 IPC；配置口失败退回 env / 默认 IPC。`runtime.info()` 增加
   `ready` 字段、`runtime.ready()` 可 await（不含 token）。AH-06 基线 1→0，并在 vm 沙箱里
   真跑 preload 覆盖「未配置→IPC」「已配置→HTTP」「配置失败→IPC」三条路径。
6. `hosts/desktop/main.js`：`ensureCnInbound()` 不再 `await` 挡在 `whenReady` 回调里，改为
   并行调度；`app.on("activate")` 与移动隧道不必等 inbound 端口释放（最长 9s），
   `cn-inbound listening=` 判活日志保持不变。`prove_desktop_start` 增 DS-11/DS-11b。
7. `hosts/desktop/machine_list.js`（新）+ `hosts/desktop/index.html`：`renderMachines` 外移到
   独立 JS 并写 `localStorage` 缓存；`boot()` 开头先用缓存立即画一版机器列表，`ListMachines`
   回合仍 `await` 覆盖（e2e 首条消息顺序不变）。内联脚本字节下降，AH-03/AH-04 基线同步下调。

### 已修复（第 149 轮：P1 第一步 —— 拆 index.html 的 i18n 词典）

8. `hosts/desktop/i18n_dict.js`（新）+ `hosts/desktop/index.html`：三语词典
   `WAVEG_I18N`（374KB 纯数据，zh-CN / zh-TW / en 各 2,239 键）从主内联脚本外移为
   独立 JS（`window.__bitbotI18nDict`），`index.html` 只保留同名 const 别名
   `const WAVEG_I18N = window.__bitbotI18nDict || {};`，并在主内联脚本前用
   `<script src="./i18n_dict.js"></script>` 先加载。内联脚本总量 1,677,181 → 1,303,397
   bytes、最大单块 1,603,422 → 1,229,638 bytes，AH-03/AH-04 基线同步下调；新增 AH-11/AH-11a
   在 vm 里真跑外置词典校验三语键集与 `appTitle` 样例。
9. 静态门禁适配：新增 `scripts/lib_ui_source.js`（`readUiSource` = index.html + i18n_dict.js），
   把按「界面源文本」断言文案 / i18n 键 / 三语齐全的 ~45 个 prove 门禁与桌面冒烟脚本改为读合并源；
   只量结构、行数、体积预算的门禁（`prove_architecture_health` 等）仍读 index.html 本体。
   `hosts/desktop/package.json` 打包白名单补上 `machine_list.js`、`i18n_dict.js`。

### 已修复（第 150 轮：P0 收口 —— 渲染层去 file:// 依赖，门禁样式源收敛，产物清理）

10. `hosts/desktop/app_protocol.js`（新）+ `hosts/desktop/main.js`：渲染层改走自定义协议
    `bitbot://app/desktop/<file>`（`registerSchemesAsPrivileged` 声明 standard/secure/
    supportFetchAPI/corsEnabled/stream，`whenReady` 后 `protocol.handle` 指向
    `path.resolve(__dirname, "..")`，dev 态落 `hosts/`、打包后落 `app.asar/`，所以
    `../shared` 与 `./desktop` 相对引用两种形态都成立）。`createWindow` 的
    `win.loadFile` 换成 `win.loadURL(appProtocol.urlFor(surfaceFile))`。根因：`file://`
    的 origin 是 `null`，Chromium 会拒 `<script type="module">` 的跨文件 import，不换协议
    就推不了原生 ESM。`package.json` 的 `build.files` 白名单同步补 `app_protocol.js`。
    换源后 `file://` 下的 localStorage（机器表缓存等）失效，属缓存可重建。
11. `hosts/desktop/index.html`：`command_center.js` 改 `<script type="module">`，作为
    渲染层第一个原生 ESM 模块样板。它自包含 IIFE、只通过 `window.__bitbotCommand` 对外，
    下游调用都在函数体内（用户动作时才执行），因此 module 的延后求值不影响启动。
    实测真机：`href=bitbot://app/desktop/index.html`、`origin=bitbot://app`、
    `typeof window.__bitbotCommand === "object"`、`coreReady/taskViewReady` 均 true、
    9 张样式表 rules 正常、无 pageerror。
12. `scripts/lib_ui_source.js`：新增 `stylesheetHrefs(html)` / `uiStylesheetFiles(repo)` /
    `readUiCss(repo)`（解析 `index.html` 的 `<link rel=stylesheet>`，排除 `vendor/`、`fonts/`
    与不支持的 scheme，按顺序拼接）；10 个按界面文本断言样式规则的门禁改读 `readUiCss`
    （`prove_avatar_contrast`、`prove_app_rail`、`prove_m20_ui`、`prove_m33_grokchrome`、
    `prove_m37_layout`、`prove_m39_micro`、`prove_m40_a11y`、`prove_m43_settings`、
    `prove_m51_chatsurface`、`prove_m52_archive_bottom`），样式表增删不再需要改门禁清单；
    逐个与 HEAD 对照结果完全一致。`prove_m24_window` / `prove_m42_stream` 因全量拼接会
    引入非等价断言，已回退，留待单独裁剪扫描面。
13. 产物清理：删除 `hosts/desktop/dist/`（396MB）与 `hosts/android/BitBotHost/app/build/`
    （182MB）两处 gitignored、可再生的构建产物，工作区 2.3GB → 1.7GB。

### 已修复（第 151 轮：P1 第一步 —— index.html 主脚本外移 app_main.js）

14. `hosts/desktop/app_main.js`（新，25,932 行）+ `hosts/desktop/index.html`：原第 2559–28481 行的
    最大内联脚本块（约 25,900 行 / 1.09MB，`boot()` 与整个渲染层逻辑）整块外移到独立
    **经典脚本** `<script src="./app_main.js">`（同位置、同步、非 module ⇒ 求值顺序、全局
    词法作用域、执行时的 DOM 状态与内联完全一致；首版按原样搬移、不重排缩进，避免
    模板字符串里的缩进被改坏）。`index.html` 30,711 → 4,792 行、1.56MB → 335KB；
    内联 script 8 块 / 1,303,397 bytes → 7 块 / 73,759 bytes，AH-03/04 基线同步下调；
    AH-05 新增 `appMainLines: 25932` 棘轮（只许降，后续按功能拆成多个 ESM 模块）。
    `hosts/desktop/package.json` 打包白名单补 `app_main.js`。
15. 门禁适配：`scripts/lib_ui_source.js` 的 `readUiSource` 改为按加载顺序拼
    `index.html + i18n_dict.js + app_main.js`；此前直接 `readFileSync("hosts/desktop/index.html")`
    的 ~26 个 prove 门禁改走 `readUiSource`（HTML 结构/样式类断言仍用 index.html 本体），
    逐个与改动前对照结果一致或更绿。三处判据本身做了小修：
    `prove_app_identity` 的 `scriptCodeOf` 把外移脚本一起算进「代码里有没有该符号」；
    `prove_copy_contract` 的 CC-15 负向对照改为在解析结果上删 en 槽（原先靠替换 renderer
    里第一处 `en: {…}`，依赖文件拼接顺序，主脚本外移后会落到无关对象上）；
    `prove_ui_tokens` 的扫描面显式继续包含 app_main.js，避免 T-2/T-3 因源变短假绿。

### 已修复（第 152 轮：P1 —— index.html 收壳 + features/ 可插拔功能模块）

16. `hosts/desktop/features/`（新，原生 ESM）：`index.html` 剩余的三个大内联功能块外移为
    自包含模块 —— `issue_desk_view.js`（需求台侧栏，885 行）、`issue_card_ui.js`（对话内需求卡，
    577 行，样式文本运行时注入）、`recovery_bar.js`（崩溃恢复提示条，87 行）；`features/index.js`
    为入口（按行 `import "./<feature>.js"`），文件头写明约定：新增界面功能 = 新建自包含 IIFE
    `<feature>.js`，只经 `window.__bitbot*` 对外，再在 `index.js` 加一行 import，不再回塞
    `index.html` 或 `app_main.js`。`index.html` 删除三个 `<script>` 块，加
    `<script type="module" src="./features/index.js?v=20261218a"></script>`：
    4,792 → 3,240 行、334,774 → 262,727 bytes；内联 script 7 块 / 73,759 bytes →
    **4 块 / 1,336 bytes**，AH-03/AH-04 基线下调（`indexInlineScriptCount:4`、
    `indexInlineScriptBytes:1336`、`indexMaxInlineScriptBytes:780`）。`package.json` 的
    `build.files` 补 `features/**/*`；`scripts/lib_ui_source.js` 的 `readUiSource` 自动按名
    排序拼 `features/*.js`（以后新增 feature 门禁自动覆盖）。真机探针：`bitbot://` 下
    `__bitbotSetView`/`__bitbotIssueDeskUi`/`__bitbotIssueCardUi`/`__bitbotChatKey` 均就位、
    需求卡样式已注入、无 pageerror；`e2e_desktop_shell_v2` 85/16 与基线失败集一致；
    `prove_architecture_health` 21/0。
17. 样式/文本类门禁适配：`prove_m39_micro`、`prove_m42_stream` 改为
    `readUiSource(REPO) + ui_components.css`（不再依赖 index.html 内联块文本），结果回到基线
    （11/0、9/3）。其它迁移门禁逐个复跑与改动前持平（`prove_app_identity` 29/0、
    `prove_issue_desk` 140/0、`prove_design_contract` 通过；存量红：`prove_ui_tokens` 5/4、
    `prove_m24_window` 27/4、`prove_m30_attachpreview` 9/1）。

### 已修复（第 153 轮：清冗余 —— 旧界面壳 / 孤儿脚本 / 误入库探针 / 截图目录）

18. 删除旧 v17 界面壳 `hosts/desktop/surface.{html,js,css}` + `surface_base.css`（4 文件 / 5,129 行 /
    237KB，只剩 `BITBOT_SURFACE=1` 一个逃生门与两个 prove 的字符串断言）。同步：
    `main.js` 固定 `loadURL(app_protocol.urlFor("index.html"))`；`package.json` `build.files` 去掉 4 条；
    `prove_agency_qa_verdict` G-06、`prove_decision_loop` P02-6 去掉对已删 `surface.js` 的断言
    （其余判据不变，两门仍全绿）；`ui_components.css` / `mobile_console.js` 注释去掉指向
    `surface_base.css` 的死引用。
19. 删除无引用孤儿脚本 6 个：`scripts/probe_surface_shot.mjs`、`scripts/probe_contract_gaps.mjs`、
    `scripts/shot_cmd_panel.js`、`scripts/shot_mentions.js`、`hosts/desktop/shot_cdp.mjs`、
    `replica/preview/build_preview.js`（逐个全仓 grep 确认零引用、不在 `gate_tiers.json`）。
20. 把误入库的探针残留 `.ma-probe-21643/`、`.ma-probe-31420/` 从版本库删除
    （`turn-token` / `devices.json` 4 文件）。清理未跟踪冗余目录：
    `examples/shots/`（8.9MB 截图）、`docs/design/v16-chat-surface/`（11MB 旧稿 + 截图）、
    `docs/superpowers/`（旧计划稿）、`.superpowers/`（脑暴临时服务状态）、`uploads/`（临时测试体）。
    `examples/` 只保留被 `prove_felt_loop` F9 依赖的 `L1-L2-L3.md`、`publish-one.md` 并入库；
    `GLOSSARY.md` 同样被 F9 读取，一并入库（此前是未跟踪文件 ⇒ 新克隆上 F9 会挂）。

### 已修复（第 154 轮：主进程 IPC 域可热插拔 —— ipc/ 装配器 + 首个域 wx）

21. `hosts/desktop/ipc/index.js`（新）：主进程 IPC 域装配器 `registerAll(ctx)`，按文件名排
    序扫描 `ipc/*.js`，逐个调 `mod.register(ctx)`（缺 `register` 直接抛错）；ctx =
    `{ ipcMain, dataRoot, repoRoot, upsertEnvLocal, fs, path }`。**新增一个 IPC 域 =
    放一个文件；删文件 = 整个域下线**，不再改 `main.js` 的加载清单，也不再把 100+ 个
    handler 塞进 7k 行的主入口。
22. `hosts/desktop/ipc/wx.js`（新，327 行）——第一个域：原 `main.js` 第 4671–4970 行的
    微信公众号（G-32）全部 handler（`bitbot:wx:*` 10 个）+ `wxMpClient / wxPipeline /
    wxMask / wxConfigView` 辅助；只依赖 ctx 四个字段，共享模块路径按
    `../../shared/...`（开发态 `hosts/desktop/ipc` 与打包后 `desktop/ipc` 深度一致）。
    `main.js` 该段替换为一行 `ipcDomains.registerAll({...})`，7,510 → 7,220 行；
    AH-05 `mainJsLines` 基线 7510 → 7220；`package.json` `build.files` 补 `ipc/**/*`。
    真机探针（Electron 37 + `bitbot://`）：`window.bitbot.wx` 10 个方法齐全、
    `wx.status()` 返回 `ok:true`、`wx.board()` 返回 `ok:true`、无 pageerror。
    `prove_content_workbench` 的 main 源断言改为读 `main.js + ipc/*.js`（新 helper
    `readMainSource()`）；结果 142/7，wx 相关断言全过，余 7 项为环境/日期相关的存量红
    （sandbox 截图、绝对日期等，与本次抽离无关）。

### 已修复（第 155 轮：IPC 域批量热插拔 —— 再抽 7 个域 + 通道唯一性门禁）

23. 新增 7 个 IPC 域并统一走 `ipc/index.js` 自动装配（只通过 ctx 依赖，不碰 main.js 局部状态）：
    - `ipc/routines.js`（3 个 handler：routines:list / op / lifecycle，GP-154/158/161）
    - `ipc/computer.js`（3：computer:state / frame / takeover）
    - `ipc/usage.js`（2：usage:week / voice:ingest）
    - `ipc/notify.js`（2：notify:turn / badge:set；窗口用 ctx.getMainWindow() 现取，不缓存旧引用）
    - `ipc/autostart.js`（2：autostart:get / set）
    - `ipc/daemon.js`（2：daemon:status / ensure；守护子进程/兜底定时器走 ctx getter 现取）
    - `ipc/llm.js`（6：llm:status / models / catalog / upsertProvider / saveSampling / test）
    `main.js` 7,220 → **6,873 行**（7510 → 6873，累计抽出 30 / 166 个 handler）；AH-05 基线同步收紧到 6873。
    `ipc/index.js` 装配 ctx 扩为 `{ipcMain, app, dataRoot, repoRoot, upsertEnvLocal, desktopEnvLocal,
    ffi, runner, surface, broadcast, productDebugRe, Notification, getMainWindow, getDaemonChild,
    hasDesktopSweep, autostartEnabled, applyLoginItem, readDaemonStatus, ensureRoutineDaemon,
    syncWakeSource, routineDaemonAlive, fs, path}`。
24. 真机探针（Electron 37 + `bitbot://`）：`routines.list({all:true})`、`computer.state()`、
    `usage.week()`、`daemon.status()`、`autostart.get()`、`llmStatus()`、`badge.set(0)` 全部
    返回 `ok:true`；`voice.ingest({wav_b64:""})` / `routines.lifecycle(空)` 返回预期拒绝；
    无 pageerror。
25. 门禁解耦：新增 `scripts/lib_main_source.js`（`readMainSource(repo)` = main.js + `ipc/*.js`
    按名排序），迁移 `prove_gp161_routine_remove`、`prove_gp158_routine_pause`、
    `prove_llm_budget`、`prove_content_workbench`（其本地 helper 也收敛到该库）。
    `prove_architecture_health` 新增 **AH-12**：每个 ipc 域必须导出 `register(ctx)`（8/8），
    通道名跨 main.js + ipc/*.js 唯一（166 个、0 重复）；结果 **23/0**。
    `prove_gp161` 13/0、`prove_gp158` 11/0、`prove_content_workbench` 142/7（余 7 项为环境存量红）、
    `prove_llm_budget` 14/1（T14 为存量红）。

### 已修复（第 156 轮：IPC 域第二批 —— agents / plugins / issue_desk / github）

26. 再抽 4 个域（24 个 handler），累计 12 个域 / 54 / 166 个 handler：
    - `ipc/agents.js`（14）：tasks:list、rooms:task:reassign / steer、activity:list、
      agents:state / workspace / workspace:ensure / memory、artifacts / artifacts:reviewByBot、
      prompts、llm:budget、dags、assistant:packs。10 个共享数据模块（agentActivity /
      agentState / agentWorkspace / artifactGraph / promptRegistry / llmBudget / agentMemory /
      taskDag / assistantPack）的 require 一并下沉到域文件（`../../shared/...`），main.js
      去掉这 9 个顶层依赖（assistantPack 仍留 main，供编排侧使用）。
    - `ipc/plugins.js`（5）：plugins:pick、plugins（manifest 安装/授权/启用/卸载/审计）、
      plugins:list / toolToggle / op（MCP 面板）；pluginManifest require 下沉。
    - `ipc/issue_desk.js`（1 + `issueDeskRunCli` 辅助，130 行）：需求台本地兜底 spawn
      scripts/issue_loop.js；模块内 `..` 路径按 ipc/ 层级改为三级回根。
    - `ipc/github.js`（4 + GH 辅助 155 行）：github:status / repos / createIssue（自动建群）/
      createPR；GH_CANDIDATES / resolveGhBin / ghExec / devTeamMembers 同块搬入。
    `main.js` 6,873 → **6,239 行**（7510 → 6239，-16.9%）；AH-05 基线收紧到 6239。
27. 门禁解耦：`prove_plugin_manifest`、`prove_assistant_pack` 改读 `readMainSource(ROOT)`；
    其余受影响门禁不变（`prove_llm_budget` 已在上轮迁移）。真机探针（Electron + `bitbot://`）：
    tasks.list / activity.list / agents.state / artifacts.list / prompts.list / memory.list /
    dags.list / assistant.packs / plugins.manifest.list / plugins.list / github.status 均
    `ok:true`；plugins.op 缺参、issueDesk 未知方法返回预期拒绝；无 pageerror。
    验证：`prove_architecture_health` **23/0**（AH-12 现在检查 12 个域）、
    `prove_assistant_pack` 57/0、`prove_plugin_manifest` 28/1（T27 为存量红）。

### 已修复（第 157 轮：IPC 域第三批 —— media / attachments / ota / account）

28. 再抽 4 个域（17 个 handler），累计 16 个域 / 71 / 166 个 handler：
    - `ipc/media.js`（3 + 导出口，121 行）：runtime:config、media:mic、media:micSettings；
      权限白名单 / `installMediaPermissionPolicy` / `ensureMicrophoneAccess` / `openMicSettingsPane`
      一并搬入，导出 `installPermissionPolicy()` 供 main.js `whenReady` 在首窗加载前调用。
      无 ctx 依赖（自 require electron 的 session/shell/systemPreferences）。
    - `ipc/attachments.js`（4 + 辅助，244 行）：attachments:pick / stage、screenshot:capture、
      attachments:preview；截图块（SHOT_TMP_PREFIX、runShotCmd、grabScreenToFile、
      captureWholeScreen）与缩略图缩放（scaledPreviewDataUrl）同块搬入。mainWindow →
      `ctx.getMainWindow()`、sessions.activeId() → `ctx.activeSessionId()`、app.getPath("temp") →
      `ctx.app`。
    - `ipc/ota.js`（5 + 导出口，275 行）：product:status、ota:check / download / restart、
      app:updateStatus；electron-updater 载入、otaState / persistOtaState、update-downloaded
      监听、hasBakedGithubFeed、persistAppInstallState 随域下沉；main.js 启动/菜单改调
      `otaIpc.persistAppInstallState()` / `otaIpc.checkForUpdates()`。ctx 增 `resourcesPath`、`isDevBuild`。
    - `ipc/account.js`（5 + 导出 `runAccountEffect`，73 行）：account:status / signIn / setEmail /
      signOut / switch；main.js 的 privacy:status 改调 `accountIpc.runAccountEffect(ffi, ...)`。
    main.js 去掉顶层 `session` / `systemPreferences` 解构与 autoUpdater / otaState /
    hasBakedGithubFeed / runAccountEffect 等局部；ctx 增 `activeSessionId()` getter。
    `main.js` 6,239 → **5,634 行**（7510 → 5634，-24.9%）；AH-05 基线收紧到 5634。
29. 门禁解耦：`prove_app_identity`、`prove_m30_attachpreview`、`prove_runtime_parity`、
    `prove_architecture_health`（AH-06e）改读 `readMainSource(ROOT/REPO)`。
    真机探针（Electron + `bitbot://`，隔离 DATA_ROOT）：attachments.preview（缺失路径 → 预期拒绝）、
    product.status / ota.status / account.status / privacy.status 均 `ok:true`；ota.check 在
    dev 未打包态如实返回 `residual:true`（OTA check only in packaged app）；runtime.info 正常；
    无 pageerror。验证：`prove_architecture_health` **23/0**（AH-12 检查 16 个域 / 166 通道）、
    `prove_app_identity` 29/0、`prove_m30_attachpreview` 9/1（存量红）、`prove_runtime_parity`
    13/2（存量红：门禁仍数 index.html，主脚本已外移 app_main.js）、`prove_m34_account_actions` 9/0、
    `prove_m28_usage` 14/0、`prove_m36_voicehotkey` 5/0、`prove_desktop_start` 12/0、
    `prove_effect_contract` 23/0、`prove_copy_contract` 16/0、`prove_assistant_pack` 57/0。

### 已修复（第 158 轮：IPC 域第四批 —— secrets / cn + privacy:status）

30. 再抽 2 个域并收口 1 个 handler（共 11 个），累计 18 个域 / 82 / 166 个 handler：
    - `ipc/secrets.js`（8 + 导出 `resolveVaultProtector`，375 行）：secrets:status / set / submit /
      vault / remove / runGate / probeLlm / probeCnChannels；Host vault 惰性工厂（secretVault、
      resolveVaultProtector、secretVaultProtector）与 secretProtocol / env_local / secret_vault
      依赖随域下沉；runGate 自己 spawn bash 跑验收脚本，vault 走 ctx.repoRoot / ctx.dataRoot。
      main.js 的 relayVaultNow 改为复用 `require("./ipc/secrets").resolveVaultProtector`
      （桌面 vault 与中转 vault 仍共用一个惰性保护器入口，调用点文本锚点不变）。
    - `ipc/cn.js`（2，45 行）：cn:status、cn:inbound:status；buildCnChannels 依赖下沉，
      入站实例走 `ctx.getCnInbound()` getter（实例由 main.js 的 ensureCnInbound 持有，可空）。
    - `ipc/account.js` 增 `privacy:status`（GP-106/107；常量 require 下沉到 account 域，
      复用域内 runAccountEffect），main.js 去掉 computePrivacyStatus 顶层 require。
    main.js 去掉 `secret_vault` / `cn_channels` 两个顶层 require、`SECRET_STATUS_KEYS` /
    `maskSecret` 两个解构项与 `createSecretVault` 等本地 helper；ctx 增 `getCnInbound` getter。
    `main.js` 5,634 → **5,245 行**（7510 → 5245，-30.2%）；AH-05 基线收紧到 5245。
31. 门禁解耦：`prove_m21_trust`、`prove_vault_keychain`（VK-12）改读 `readMainSource(REPO)`；
    `prove_agent_loop_electron_midrun`、`prove_host_approval_ui` 的 cn-probe 切片改读
    `hosts/desktop/ipc/secrets.js`（到 module.exports 为止）。
    真机探针（Electron + `bitbot://`，隔离 DATA_ROOT）：secrets.status / secrets.vault /
    cn.status / privacy.status 均 `ok:true`；cn.inbound:status 在隔离态如实
    `residual:"not_started"`；probeCnChannels 渠道未点燃时 `ok:false` 且 channels/inbound 在位；
    secrets.remove 未知键返回 `unknown secret`；无 pageerror。
    验证：`prove_architecture_health` **23/0**（AH-12 检查 18 个域 / 166 通道）、
    `prove_vault_keychain` 全绿、`prove_checklist_freshness` 18/0、`prove_desktop_start` 12/0、
    `prove_effect_contract` 23/0、`prove_m28_usage` 14/0、`prove_m34_account_actions` 9/0；
    存量红未新增：`prove_m21_trust` 40/5、`prove_m29_roomchat` 29/16、`prove_sandbox_secrets` 7/1
    （SK6 为沙箱 ps EPERM）、`prove_relay_secure_config` 10/1（RS-10 锚点早已是 `started = ...`，
    非本轮引入）。

### 已修复（第 159 轮：IPC 域第五批 —— links / artifacts + wx 两处归位）

32. 再抽 2 个域并归位 2 个 handler（共 11 个），累计 20 个域 / 93 / 166 个 handler：
    - `ipc/links.js`（2，27 行）：links:open、links:auditPath；实例由 main.js 创建后经
      `ctx.links` 注入（window-open / will-navigate 拦截仍在 main.js 用同一个实例），
      域内只调 `links.open` / `links.auditPath`。
    - `ipc/artifacts.js`（7，188 行）：readArtifact、exportText、saveArtifact、
      clipboard-write-rich、openArtifact、file:readText、card:render；artifact_io 实例与
      `resolveWorkspaceArtifact` 收进域内，保存对话框/剪贴板/openPath 依赖随域下沉。
      `card:render` 的渲染器 require 改为打包布局一致的 `../../shared/wx_card_render`。
    - `copy-article-body` 与 `wx:cover` 归位 `ipc/wx.js`（+2，75 行）：第 154 轮 `wxPipeline`
      随 wx 域搬走后，这两个 handler 仍留在 main.js，真机会抛
      `wxPipeline is not defined`（渲染端「复制正文」「首图缩略图」断链）——本轮一并修复。
    main.js 去掉 `createArtifactIo` 顶层 require 与所有已迁 helper，ctx 增 `links`；
    `main.js` 5,245 → **5,014 行**（7510 → 5014，-33.2%）；AH-05 基线收紧到 5015（split 计数）。
33. 门禁解耦：`prove_gp93_links.js` 的 main 源改读 `readMainSource(REPO)`（links 域合并读）；
    其余读合并源的门禁（`prove_content_workbench`、`prove_app_identity`、`prove_runtime_parity`、
    `prove_m30_attachpreview`）无需再改。真机探针（Electron + `bitbot://`，隔离 DATA_ROOT +
    BITBOT_SAVE_ARTIFACT_DIR）：links.auditPath `ok:true`；links.open 非法 scheme 返回
    `scheme_not_allowed`；readArtifact 缺失/越界返回 `missing file` / `path outside repo`；
    saveArtifact 越界 `path outside repo`；exportText / clipboard-write-rich 均 `ok:true`；
    copy-article-body / wx.cover 对不存在文章返回 `没有这篇`（不再是 ReferenceError）；
    file:readText 空路径 `empty_path`、读仓库文件 `ok:true`；card:render 实测出图
    （ok:true + width/height/bytes）；无 pageerror。
    验证：`prove_architecture_health` **23/0**（AH-12 检查 20 个域 / 166 通道）、
    `prove_app_identity` 29/0、`prove_vault_keychain` 全绿、`prove_llm_provider_catalog` 20/0；
    存量红未新增：`prove_content_workbench` 142/7、`prove_runtime_parity` 13/2、
    `prove_m30_attachpreview` 9/1、`prove_gp93_links` 12/1、`prove_m21_trust` 40/5、
    `prove_m29_roomchat` 29/16、`prove_llm_budget` 14/1。

### 已修复（第 160 轮：思考 / 推理热插拔）

34. 新增 `hosts/shared/llm_providers.js`（94 行）：内置 6 家 provider 目录从 `host_ffi.js`
    外移到纯数据模块，每家加可选 `thinking` 声明（默认 `{ enabled:false, mode:... }`，
    默认关闭 ⇒ 现有 chat 请求体一个字段不增加）。`host_ffi.js` 29,515 → **29,498 行**，
    AH-05 基线同步收紧到 29498（第 294 轮目录读取外移到 `llm_catalog_store.js` 后进一步收紧到 **29466**）。
35. 新增 `hosts/shared/llm_thinking.js`（172 行）：`thinking` 归一 / 合并 / wire payload，
    独立于巨型文件，后续加新厂商字段只动这个模块或 provider 行：
    - 支持 `enable_thinking`（通义/Kimi，发 `enable_thinking:true`）、`reasoning_effort`
      （`reasoning_effort:"low|medium|high"`）、`reasoning`（OpenAI 兼容聚合端点，`reasoning:{effort}`）、
      `thinking`（DeepSeek/Anthropic 风格 `thinking:{type:"enabled",budget_tokens?}`）、
      `payload`（任意原始对象，零代码适配）；`param` 可改字段名，`always:true` 让关闭态显式发 off 值。
    - 简写：boolean / number（budget）/ string（on/off/effort）都归一。
    - 三层优先级：provider.thinking → active.json（仅当前 provider 生效）→ env
      `BITBOT_LLM_THINKING`（0/1/effort）。
36. 持久化与暴露：`resolveLlmConfig` 返回归一 `thinking`；`llmSamplingPayload` 把启用后的
    思考字段并入流式/非流式 chat 请求体；`upsertLlmProvider` 写入/清除 providers.json 的
    `thinking`；`saveLlmSampling` 支持局部覆盖（只改 enabled/effort 不丢 provider 声明 mode）、
    显式关闭与清除覆盖，并修复首次只存采样参数时 active.json 缺 provider_id 导致
    activeMatches 恒 false 的老问题；`listLlmCatalog` / `executeLlmListModels` / `ipc/llm.js`
    status 原样回显 `thinking`（不落密钥）。
    新增门禁 `scripts/prove_llm_thinking.js`（TT-01..TT-08）**39/0**；
    验证：`prove_architecture_health` 23/0、`prove_llm_provider_catalog` 20/0、
    `prove_llm_model_picker` 10/0、`prove_llm_failover` 12/0、`prove_provider_hints` 6/0；
    存量红未新增：`prove_llm_budget` 14/1（T14 preload usage.budget）、
    `prove_production_provider` rc=2 NEEDS_LIVE、`prove_agent_loop_product_wire` MoonBit
    LooseDailyKind Eq 编译错。

### 已修复（第 161 轮：门禁减脂与存量红分诊）

37. **门禁树减脂**：`scripts/gate_tiers.json` 升到 v7，清单 288 → **325 条**
    （323 非退役 + 2 退役），补登记 37 条（36 条契约门 + `prove_llm_thinking` +
    `prove_architecture_health` + `prove_session_context_continuity`）；
    `runner_helpers` 增 `scripts/e2e_shell_ready.mjs`。接线口径扩展：`scripts/gate.js`
    的 `GATES` 表登记视同「有人跑」，共享 helper 不计门形状文件/孤门；
    `prove_session_context_continuity` 接入矩阵 L3 `G-154` 条件段（缺内核诚实 SKIP）。
    孤门 37 → **0**，未登记 `prove_*` 38 → **0**；
    `gate.js` 入口 67 → **68**（增 `prove_llm_thinking`）。
    元门禁复核：`gate_roster_check` 7/0、`prove_gate_ratchet` 260 条全部有归属、
    `prove_anchor_coverage` 8/0。
38. **门禁工具链与防残留**：`gate.js` 通过 `moon_env.sh` 的 `bitbot_use_moon`
    选出新 moon（`0.1.20261207`）并经 `MOON_BIN` 传给子进程（PATH 上旧版
    `0.1.20261012` 会产生 173 个 `#derive` 假错）；`prove_llm_provider_catalog` /
    `prove_room_relay` 的变异体与负向对照临时文件补 `exit` + 信号钩子清理，
    `.gitignore` 增 `.tmp_pc_mutant*`，删除 4 个残留文件。
39. **存量红分诊与断言跟随**：`docs/qa/gate-triage.md` 逐条记录 25 条存量红的
    根因分类与处置（gate-criterion / environment / data-hygiene / doc-ledger），
    不为了变绿改产品行为。主要包括：读源统一改 `readUiSource` / `readMainSource`
    （`prove_mobile_console`、`prove_runtime_parity`、`prove_arch_deepen`、
    `prove_m29_roomchat`）；preload 统一 `invoke(...)` helper 形态跟锚
    （`prove_llm_budget`、`prove_plugin_manifest`、`prove_m21_trust`、
    `prove_m30_attachpreview`、`prove_gp93_links`）；文案与渲染路径漂移跟锚
    （`prove_felt_loop`、`prove_content_workbench`、`prove_sidebar_summary`、
    `prove_agency_qa_verdict`、`prove_m21_trust`、`prove_gp93_links`）；
    `prove_publish_handoff_ops` 重写为 `mkdtemp` + `BITBOT_DATA_ROOT` 隔离 fixture，
    不再被真实 `data/` 污染；`wechat_cover.js` 的 Chrome 参数补 `--no-sandbox`
    解决受限沙箱截图 EPERM；`prove_sandbox_secrets` SK6 在 `ps` EPERM 时退回
    pid 文件 + `kill(pid, 0)` 判活。
40. **契约层与账本收口**：`prove_contract_layer.mjs` 非 `.mbt` 消费者只认严符号
    （修掉 `remaining` 等裸方法名别名误判），`docs/qa/contract-layer.md` 重生成
    （63 文件 / 7,051 行）；`docs/qa/product-readiness.md` 摘要与清单重生成
    （用户可达 28 · 部分可达 12 · 仅测试可达 78 · 内核接线未逐条点名 116 · 合计 234）。
41. **全量复核**：`node scripts/gate.js --all` **68/68 全绿**（约 55s）；
    `prove_architecture_health` 23/0，行数基线未上调。存量红分诊明细见
    `docs/qa/gate-triage.md`；L1 矩阵的已知红台账 `scripts/known_red_ledger.json`
    本轮未改，二者分别对账。

### 尚未修复 / 后续路线

#### P0（下一迭代优先）

- ~~preload 顶层 `sendSync`~~ / ~~`ensureCnInbound` 并行~~ / ~~首轮机器列表缓存~~（第 148 轮）
- ~~门禁与样式/脚本文件清单解耦~~（第 150 轮完成 10 个样式类门禁；`prove_m24_window`、
  `prove_m42_stream` 需单独裁剪扫描面）
- ~~渲染层脱离 `file://`、起原生 ESM~~（第 150 轮：`bitbot://` + 第 1 个 module；
  其余叶子脚本按同一样板逐个转 module）
- **构建产物与开发依赖分家**（未做）：`node_modules` 571MB 中直接依赖仅 5 个，
  207MB 是只在打包时用的 `app-builder-bin` / `electron-builder` ⇒ 改为打包时按需安装；
  `harness/reports/`（43MB 截图）移出 git；`.git/cursor` 38MB 清理。

#### P1（结构性收敛）

- **拆 `index.html`**（进行中）：三语词典 374KB 已在第 149 轮外移（内联总量降 22.3%）；
  剩余 1.23MB 最大内联块继续按功能外移（命令台、会话、设置等），保持
  `#banner`/`#machine-list`/i18n 契约；每拆一块同步下调 `prove_architecture_health.js` 基线。
- **拆 `hosts/desktop/main.js`**（进行中）：第 154–159 轮起了 `ipc/` 域装配器并搬出 20 个域
  （166 个 handler → 已出 93 个，main.js 7510 → 5014 行）；剩余 73 个 handler 集中在
  `sessions` / `turns` / `bots` / `rooms` / `approvals` / `pairing` / `relay` / `settings`
  等编排区，需要先把内部状态（sessions store、主窗口广播、回合取消、pairing 状态）getter 化
  再拆域。目标是主进程入口只留编排。
- ~~**思考热插拔**~~（第 160 轮完成）：provider 行可选 `thinking` 字段经
  `hosts/shared/llm_thinking.js` 归一后并入 chat 请求体，`ipc/llm.js` status/catalog 回显，
  默认关闭不改旧请求体；设置面板里的可视化开关仍可后续补。
- **拆 `hosts/shared/host_ffi.js`**：按工具域/会话域/审批域分包，保留现有导出面与
  `prove_runtime_parity.js` IPC 清单。
- **MoonBit 侧**：`cmd/desktop_turn`（约 12.9k 行，`turn_json.mbt` 约 5.9k 行）把产品
  回合逻辑下沉到库包，`cmd/desktop_turn` 只留入口/适配。
- **重复规则收敛**：Host 与 Kernel 的工具名/策略/密钥规则保持单一来源（已有
  `prove_tool_names.mjs`、`prove_secret_shapes.mjs` 守门）。

#### P2（长期）

- 数据层：`hosts/desktop/sessions.js` 每次 `list()/get()` 全量 `readFileSync+JSON.parse`
  且用 `Atomics.wait` 同步轮询锁；改为启动加载一次 + 增量写/缓存，或 SQLite。
- 清理多套 UI 与拷贝产物（`surface.html`/`surface.js`、`hosts/web/`、`hosts/dist/box`），
  避免改一处漏一处。
- 历史 Python/wasm 遗留路径盘点后归档或删除。

### 已修复（第 172 轮：应用菜单外移 + 补回视图「重新加载」）

24. `hosts/desktop/app_menu.js`（新，104 行）：把应用菜单模板从 `main.js` 抽出，同时补回
    第 117/118 轮被裁掉的「视图」组，只保留 `重新加载`（role reload，Cmd/Ctrl+R）与
    `强制重新加载`（role forceReload，Cmd/Ctrl+Shift+R），中英文标签齐全；`main.js`
    从 5,014 → **4,927 行**，AH-05 `mainJsLines` 基线同步收紧到 4928（`wc -l` 计 4,927 行）；`package.json`
    `build.files` 补 `app_menu.js`。注意：菜单里的重新加载只刷新渲染层，改主进程 /
    共享模块（如 Freefall）后必须重启应用才能加载新代码。`prove_app_identity` 新增
    ID-05d 守住视图菜单与双语标签。

## 3. 迭代红线（提交前自检）

1. **启动路径禁止编译/同步长阻塞**：`bootBanner()` 及窗口创建前禁止 `moon run`、spawn
   内核或同步等待端口；预热必须在 `createWindow()` 后异步调度。
2. **不新增 `sendSync` / 同步 IPC**；已有 1 处只能减少。
3. **不把新逻辑塞进已知巨型文件**：`index.html` 内联脚本、`main.js`、`host_ffi.js`、
   `product_surface.js`、`runtime_server.js` 超过基线即失败；先拆模块再写。
4. **不复制粘贴初始化块**：日志 tee 等只保留一份；公共逻辑抽 helper。
5. **不改坏证明脚本**：涉及 `bootBanner`、`start-desktop.sh`、IPC 清单时，必须跑
   `prove_app_identity.js`、`prove_desktop_start.js`、`prove_runtime_parity.js`。
6. **契约只加可选字段**：MoonBit/Host JSON、IPC、store 语义不变；见 CONTRIBUTING。

## 4. 验证命令

```bash
node scripts/gate.js --all          # 68 条全量门禁（含元门禁/契约门）
node scripts/prove_architecture_health.js
node scripts/prove_app_identity.js
node scripts/prove_desktop_start.js
node scripts/prove_ui_tokens.js
node scripts/prove_runtime_parity.js
# MoonBit 侧（需要 moon >= 0.1.20261207）
moon check && moon fmt --check && moon test --target native && moon test --target wasm
```

基线调整纪律：只有删除/外移代码导致实测下降时才下调 `BASELINE`；上调必须在 PR 里写明
理由与替代拆分计划，否则视为回归。
