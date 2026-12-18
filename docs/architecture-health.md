# 架构健康与启动性能基线

本文是 [ADR 0016](adr/0016-startup-performance-and-architecture-ratchet.md) 的落地台账：
记录 2026-12-18 的实测现状、本次已修复项、后续收敛路线和迭代红线。
基线由 `node scripts/prove_architecture_health.js` 机检（只许下降）。

## 1. 现状快照（2026-12-18）

| 指标 | 实测 | 归属 | 门禁 |
|------|------|------|------|
| `hosts/desktop/index.html` | 30,707 行 / 1,563,713 bytes | 渲染层 | AH-03/AH-04 |
| 内联 `<script>` 总量 | 1,303,397 bytes（8 块） | 渲染层 | AH-03 |
| 单个最大内联 `<script>` | 1,229,638 bytes | 渲染层 | AH-04 |
| `hosts/desktop/i18n_dict.js` | 6,778 行 / 374,353 bytes | 三语词典（外移） | AH-11 |
| `hosts/desktop/main.js` | 7,510 行 | 主进程 | AH-05 |
| `hosts/shared/host_ffi.js` | 29,515 行 | Host FFI | AH-05 |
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

### 尚未修复 / 后续路线

#### P0（下一迭代优先）

- 原三项（preload 顶层 `sendSync`、`ensureCnInbound` 启动并行化、首轮 `ListMachines` 缓存先渲染）
  已在第 148 轮完成，AH-06 基线已清零；下一轮可从 P1 里挑第一块外移。

#### P1（结构性收敛）

- **拆 `index.html`**（进行中）：三语词典 374KB 已在第 149 轮外移（内联总量降 22.3%）；
  剩余 1.23MB 最大内联块继续按功能外移（命令台、会话、设置等），保持
  `#banner`/`#machine-list`/i18n 契约；每拆一块同步下调 `prove_architecture_health.js` 基线。
- **拆 `hosts/desktop/main.js`**：窗口/菜单/托盘、IPC 注册、进程启动（daemon、inbound、
  tunnel）分模块；目标把主进程入口压到编排层。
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
