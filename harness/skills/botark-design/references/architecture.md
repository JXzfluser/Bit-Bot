# Architecture —— BotArk 里值得参考的做法，以及 BitBot 的落地边界

来源：BotArk `electron.vite.config.ts`、`vite.shared.mts`、`src/main/index.ts`、`src/preload/index.ts`、`src/shared/ipc.ts`、`src/adapters/types.ts`、`src/renderer/src/App.tsx`、`store/*`、`workspace/canvasModel.ts`、`components/ui/ErrorBoundary.tsx`、`hooks/useGlide.ts`。

读之前先读本仓 `docs/architecture-health.md` 与 `docs/adr/0016-startup-performance-and-architecture-ratchet.md`。**BotArk 是 React/Tailwind/Radix 技术栈，BitBot 是 vanilla JS + CSS 变量；只借模式，不换框架。**

## 1. 进程边界与安全

| 做法 | BotArk | 对 BitBot 的意义 |
|---|---|---|
| 三层严格分离 | main（Node/系统）、preload（唯一桥）、renderer（纯 UI） | 继续维持；新能力不得从 renderer 直接读 fs / spawn |
| 窗口安全 | `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false` | 保持；不要为省事放开 |
| 唯一 preload 桥 | `contextBridge.exposeInMainWorld` 暴露一个分命名空间对象（`window.electron.<platform>.<op>`），renderer 只通过 `lib/bridge` 取 | BitBot 的 `window.bitbot.*`（wx / llm / runtime …）按同一思路：**按域分命名空间，每个方法一个语义动作** |
| 通道与类型放 shared | `src/shared/ipc.ts` 定义 `XXX_CHANNELS` 常量与 payload 类型；main 注册与 preload 转发都 import 同一份 | 新增原生能力时，把通道名/payload 放 `hosts/shared/*`，两边引用同一常量，避免字符串漂移 |
| 不做同步 IPC | 全部 `invoke/handle` + 事件订阅（`onEvent` 返回退订函数） | 与 ADR 0016 一致：`preload.js` 同步通道 ≤1（目标 0），禁止新增 `ipcRenderer.sendSync` |
| 可移植数据目录 | 启动时 `resolveUserDataDir({argv, env, …})`，支持 `--user-data-dir` / 环境变量覆盖 | BitBot 做首启/空数据根夹具与隔离 CDP 复验时，正需要这种隔离启动方式 |

## 2. 适配器契约（UI 只认接口）

BotArk `src/adapters/types.ts`：「PlatformAdapter 是 UI 接触平台的唯一面；此模块不引入 DOM/Node/Electron，便于先在 renderer 跑、以后搬主进程」。

落地到 BitBot：
- 平台/通道（公众号、模型、草稿箱…）各自有明确的能力对象，UI 只读 `{ ok, errcode, can_draft, … }` 这类诚实字段，不猜内部状态。
- 状态分类（如 `classifyReadiness()`）是纯函数，放可单测的模块，UI 只负责把分类结果映射成卡片/提示条。
- 换后端只换适配器实现，不动三屏布局与文案键。

## 3. 状态与派生数据

- BotArk：Zustand 按域切片（botStore / prefsStore / promptStore / roomStore），组件用细粒度 selector；派生队列（待你处理 / 正在运行 / 产物）是纯函数 `collect*` + `memoizeWorkspaceSelector` + 单测（`canvasModel.test.ts`），视图不藏业务判断。
- BitBot：渲染函数保持「拿数据 → 分类 → 渲染」三段；分类与文案键选择抽成可 VM 单测的纯函数（现有 `prove_content_workbench.js` 的 B113–B117 就是这种思路），别把判断散在字符串拼接里。

## 4. 渲染性能与启动

- BotArk：重视图 `React.lazy` + `Suspense`；弹层用 `OnDemandMount`（首次打开才挂载，打开过就保留以播退场动画）；`<aside inert={!asideOpen}>` 收起后不可聚焦；宽度动画只动容器、内容定宽防重排。
- BitBot 对应：首启只渲染可见屏；重模块（工作台、编辑器、预览）按需加载/挂载；惰性内容别在启动链路同步构造；隐藏面板用 `inert`/`aria-hidden` + 不参与布局（`display:none` 或 `width:0`）；动画只动边缘容器不动内部文本。
- ADR 0016 红线不变：`bootBanner()` 不 spawn `moon`/kernel；`warmKernel()` 在 `createWindow()` 之后延迟；启动路径零编译。

## 5. 错误隔离

- BotArk：最外层 `ErrorBoundary`，主区/右侧面板再各自包一层并带 `resetKey`（切会话/切视图自动复位）；组件名带 `surface` 标签便于定位。
- BitBot：每个 feature 模块的渲染入口自带 try/catch 兜底并显示诚实错误卡（不是空白屏）；切换屏时重置错误态；错误文案走词典并可重试。

## 6. 可测试性与证据

- BotArk：单测与被测文件同目录（`*.test.ts`）；e2e 通过 `window.__bothub`（store/rooms/prefs/registry）在 dev 或 `?e2e=1` / localStorage 标记下暴露测试钩子。
- BitBot：继续用确定性夹具（CLI 空数据根 + Node VM + 静态合同）作为主门禁；需要真机证据时用 CDP 只读探针；可在 debug 命名空间暴露最小 `debug` 对象（只读、生产可关），不要在页面里放任意的全局写入口。

## 7. 交互基础设施

- 浮层栈锁：BotArk `useOverlayLock(open)` 打开浮层时锁底层滚动/快捷键；多浮层按栈顺序处理 Esc。BitBot 模态（`.cs-modal` 等）打开时也应锁滚动，Esc 先关最上层。
- 键盘：快捷键集中定义（`lib/shortcuts`），按钮 `title` 附带快捷键，命令面板统一入口。
- 分段滑块：`useGlide` 读选中项 `offsetLeft/offsetWidth`，用 `translate` 过渡 300ms glide 弹簧；BitBot 可写等价小函数（约 30 行）而不是给每个 tab 各自做高亮底。

## 8. 安全与隐私

- BotArk：本地存储加密（macOS Keychain / Windows DPAPI），零遥测，代理 fail-closed，路径 `realpath` 校验。
- BitBot：凭证只落本地安全存储；日志与错误提示不回显 token / AppID Secret / 完整路径；外发请求按通道显式授权。

## 9. 不要照搬

| BotArk 做法 | 为什么不照搬 | 替代 |
|---|---|---|
| React + Tailwind + Radix | BitBot 是 vanilla JS + CSS 变量体系，引入等于重写 | 用 CSS 变量 + 小工具类；浮层用现有实现 |
| 380 行单文件 preload 大对象 | 巨型文件是架构债；本仓 `preload.js` 有同步通道基线上限 | 按域拆小模块，由入口汇总 |
| 2244 行 `shared/ipc.ts` | 单文件清单难维护 | 按域拆 `hosts/shared/<域>.js`，各带通道常量 |
| 巨型 `App.tsx` 里塞启动水合逻辑 | 启动链路膨胀 | 启动保持轻；初始化分模块、可延迟 |
| 官网的 obsidian 暗色 + 渐变大标题 | 那是营销站，不是桌面应用语言 | 应用内永远是 Sand 浅/暗；营销页另论 |

## 10. 碰桌面启动路径时必须守的门禁

- `node scripts/prove_architecture_health.js`（只降不升；SHA-05 等基线随重构下调）
- `node scripts/prove_app_identity.js`、`node scripts/prove_desktop_start.js`
- `node scripts/prove_runtime_parity.js`、`node scripts/prove_copy_contract.js`、`node scripts/prove_content_workbench.js`
- `PATH="$HOME/.moon/bin:$PATH" node scripts/gate.js --all`；涉及内核 `moon test`
- 提交边界：只动与任务相关的文件；`hosts/desktop/index.html` 这类历史脏文件不能整文件暂存，先核对 hunk。