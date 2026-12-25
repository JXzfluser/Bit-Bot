# ADR 0016 — 启动性能与架构棘轮：把慢启动和巨型文件挡在门外

- 状态：Accepted
- 日期：2026-12-18
- 决策者：Bitbot

## 背景

桌面端首次启动慢、且问题容易复发，根因不是单个慢函数，而是几条结构性缺口：

1. **启动路径上跑编译器/游离参数。** `hosts/shared/run_moon_turn.js` 的
   `bootBanner()` 调 `runMoon(["run", "cmd/main", ...])`；`runMoon()` 在设了
   `BITBOT_KERNEL_BIN` 时实际执行的是 `desktop_turn.exe run cmd/main --target native`
   （拿内核算子当 moon CLI），实际返回的是 fake `host_effect` turn JSON；未设二进制时
   则真的走 `moon run`，源码/缓存过期会触发约 59.7s 的 native 编译。更糟的是
   `hosts/desktop/main.js` 原先在 `createWindow()` 之前调用 `runner.warmKernel()`，
   把编译和首屏绘制/首轮 `ListMachines` 串在一条关键路径上。
2. **巨型单文件。** `hosts/desktop/index.html` 约 1.94MB / 37,496 行，其中单个内联
   `<script>` 约 1.60MB；`hosts/desktop/main.js` 约 7,500 行，
   `hosts/shared/host_ffi.js` 约 29,500 行；同一段日志 tee 代码曾复制 3 份。
3. **启动期同步 IPC。** `hosts/desktop/preload.js` 顶层 `ipcRenderer.sendSync` 取
   runtime 配置，主进程忙时会把同步阻塞放大到首屏。
4. **缺少棘轮。** UI 已有 `prove_ui_tokens.js` 只许降，但启动路径/文件体量/重复代码
   没有对应门禁，修一次还能再长回来。

## 决策

1. **ARCH-01 启动横幅零 spawn。** `bootBanner()` 只返回内核目标元数据，不在启动时
   调用 `moon run` 或 spawn 内核。横幅是锦上添花，回合循环才是产品；失败仍然只返回
   `ok:false` + 可读文案，不抛穿 IPC（保持 ID-20）。
2. **ARCH-02 预热让位首屏。** `runner.warmKernel()` 必须在 `createWindow()` 之后
   异步调度（当前延迟 250ms），禁止在窗口创建前同步启动编译器/内核进程。
3. **ARCH-03 开发态二进制选新不选旧。** `scripts/start-desktop.sh` 在 debug/release
   `desktop_turn.exe` 中选较新者；若存在比所选二进制新的 `.mbt`，显式警告要求
   `moon build --target native`，但不把编译塞回启动脚本。
4. **ARCH-04 同步 IPC 冻结。** `preload.js` 的 `sendSync` 计数不得增加；当前 1 处作为
   技术债锁定，后续改动只能异步化/移除，不能新增。
5. **ARCH-05 体量与内联棘轮。** `index.html` 内联脚本总量/单个最大块、`main.js`、
   `host_ffi.js`、`product_surface.js`、`runtime_server.js` 行数设高水位基线，只许下降；
   新逻辑必须进独立模块并把基线随重构下调。
6. **ARCH-06 重复代码清零。** `main.js` 顶部日志 tee 只保留一份；护栏禁止重复块回流。
7. **ARCH-07 自动门禁。** 新增 `scripts/prove_architecture_health.js`（AH-01..AH-08），
   接入 `.github/workflows/moon-ci.yml` 与 `CONTRIBUTING.md` 提交前清单。
   静态源码 lint 不能替代 e2e，但能阻止已知结构债回流。

## 拒绝的替代

- **继续用 `moon run` 预热换来“第一条消息快”。** 它把首次编译成本从第一条消息挪到
  首屏，用户感知更差；正确做法是构建期产出二进制 + dev 脚本校验新鲜度，预热只在窗口
  之后异步进行。
- **只在文档里写规范、不加门禁。** 仓库已有 `prove_*` 证明文化；没有执行的规范会在下
  一轮迭代失效。
- **一次性拆分 1.6MB 内联脚本。** 风险高、会影响历史补丁与 i18n 扫描；先用棘轮冻结
  增长，再按模块逐步外移（见 `docs/architecture-health.md` P1）。

## 后果

- 启动横幅不再验证 `cmd/main` 可运行；它只描述目标。若需要真实 banner，应作为显式
  诊断命令运行，而不是首屏握手的一部分。
- 修改 `hosts/desktop/index.html`、`main.js` 或 `host_ffi.js` 时，护栏会在体量上涨时
  报红；需要拆分或删除旧代码，而不是上调基线。
- 已有 `prove_app_identity.js`（ID-19/ID-20）与 `prove_desktop_start.js`（DS-01..DS-10）
  仍为兼容约束，调整相关代码必须同步保证它们通过。

## 验收

- `node scripts/prove_architecture_health.js` 通过（AH-01..AH-08 全绿）。
- `node scripts/prove_app_identity.js`、`node scripts/prove_desktop_start.js` 通过。
- 开发态启动时 `hosts/desktop/main.js` 不再在 `createWindow()` 前调用 `warmKernel`。
- 后续优化路线与测量方法见 `docs/architecture-health.md`。
