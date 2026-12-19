# Freefall 电脑操控内核集成（macOS）

第 165 轮把 [Freefall](https://github.com/walidboulanouar/freefall)（MIT，macOS 语音/屏幕操控电脑的本地 agent）里「操控电脑」的核心能力移植进 BitBot 的 `computer_use` 执行层；第 167 轮把控制核心从 Python 整体迁到 Node/JS 并随应用打包，**不再需要系统 `python3`，运行期也不再调用 `swiftc`**；第 168 轮补齐真机回归中暴露的缺陷：`focus "App"` 解析、并发场景 stop 标志被误删、MCP `freefall_stop` 排队无法中断在途动作、`el_type` 回退盲打、Host outcome 字段丢失与并发环境变量串味等；第 169 轮继续收紧安全与诚实性：`el_type` 危险文本优先于风险目标 confirm、Host 每调用 env 快照彻底隔离（mode/target/risky/stop/lock）、live 会话先拿锁再探测、`focus "App"` 后续 `#N` 自动按目标 App 取元素表、纯散文/非法输入返回 `fatal:"no_commands"`、Host 外层在拒绝/需确认/急停/致命错误时不再返回 `ok:true`；第 170 轮把 Swift helper 升级为 universal（arm64 + x86_64）并实跑 `electron-builder --dir` 验收打包布局；第 171 轮继续审计并修掉 7 类真实问题：急停后 act 仍报 `ok:true`、`allow_risky` 非布尔值被真值化、MCP 队列遇 handler 异常卡死、风险拖动未走 confirm、focus 切换/失败后旧元素表误操作、回退成功残留旧错误、emoji/代理对在事件分块被截断，并收紧 `rm -r -f`/`--recursive --force` 硬拒绝与 CLI 失败退出码。

## 集成了什么

| Freefall 模块 | BitBot 落点（`hosts/shared/cu_freefall/`） | 说明 |
| --- | --- | --- |
| `commands.py` 行命令语法 | `commands.js` | `click X Y`、`type "…"`、`press cmd+t`、`scroll`、`drag`、`inspect`、`point`、`open`、`focus`、`done`、`#N` 元素命令；兼容 `click:120,240` 等产品工具别名 |
| `act/keys.py` 键码/组合键 | `keys.js` | macOS 虚拟键码、修饰键 flags、`parseCombo` |
| `act/events.py` 事件规划 | `events.js` | 纯函数把命令翻译成事件对象（dry-run/测试看到的就是 live 会发的事件），含 Retina 截图像素→全局坐标 `Mapping` |
| `act/quartz.py` / `ax.py` / `executor.py` | `bitbot_cu_mac.swift` + `bin/bitbot_cu_mac` | 原生 Swift 辅助程序（无 PyObjC/pip 依赖）：`probe` 权限探测、`elements` AX 元素表、`hit` 坐标命中、`ax-at`/`ax-index`/`ax-type` 无障碍动作、`act` CGEvent 注入、`open`/`focus`、`crop` 区域裁剪；**预编译 universal 二进制（arm64 + x86_64，macOS 12+，约 403KB，ad-hoc 签名）随安装包放进 `extraResources/cu-mac/bitbot_cu_mac`**，开发环境可回退到 `swiftc` 编译缓存 `~/Library/Caches/BitBot/cu-mac` |
| `safety/gate.py` + `decide/local.py` | `safety.js` | 模式闸（guide 只看不动）、硬拒绝（锁屏/注销组合键、后台模式系统快捷键、`sudo`/`rm -rf`/`curl\|sh` 等危险文本）、二次确认（退出/删除/发送/支付类目标与组合键、含换行的输入）、double-Esc 急停逻辑、跨进程 `acting.lock` 互斥锁 |
| `safety/killswitch.py` + `acting.py` | `safety.js` + Swift `act` | Swift `act` 内置 Esc 双击监听（CGEventTap listenOnly，失败则退化为事件间读 stop 文件）；stop 文件默认 `~/.bitbot/computer_use/stop`，锁文件默认 `~/.bitbot/computer_use/acting.lock` |
| Swift 调用与解析 | `swift_helper.js` | 解析顺序：`BITBOT_CU_MAC_BIN` → 打包 `resources/cu-mac/bitbot_cu_mac` → 模块旁 `bin/bitbot_cu_mac` → 缓存/`swiftc` 编译回退；`execFile` 无 shell。随包二进制为 universal（arm64 + x86_64），Intel/Apple Silicon 都直接命中；其他架构自动跳过并回退 `swiftc`，缺编译器时给出明确错误而不是 ENOEXEC |
| 会话驱动 | `driver.js` / `host_adapter.js` / `cli.js` | 会话状态机、AX 元素表校验、证据落盘、Host summary 契约、CLI 入口 |
| MCP Server | `mcp_server.js` | Node stdio MCP（Content-Length UTF-8 字节帧，中文安全）：`freefall_observe`、`freefall_act`、`freefall_elements`、`freefall_stop`、`freefall_status`、`freefall_set_mode` |
| 规划/模型/STT/Overlay | 不移植 | BitBot 已有自己的 LLM/回合规划与界面；本集成只提供「执行 + 安全 + 观察」内核 |

## 接入点

```
LLM / MCP / 产品工具
      │  computer_use effect（既有审批闸）
      ▼
hosts/shared/host_ffi.js  executeComputerUse(cuCmd)
      ├─ macOS + Freefall 行语法 ──▶ hosts/shared/cu_freefall/host_adapter.js
      │                                  └─▶ driver.js ─▶ swift_helper.js ─▶ 随包 bin/bitbot_cu_mac（Swift）
      └─ 其他命令 ──▶ scripts/host_box_chrome_cu.py（原 box_chrome / CDP 路径，不变）
```

- 触发条件（`driver.js` 的 `isFreefallCommand(command, env)`）：`darwin` 上命令首行以 Freefall 动词开头（`click 10 20`、`type "hi"`、`press cmd+t`…）。`shopping:… :: NAVIGATE …`、`https://…`、`click:40,40` 仍走原 box_chrome 路径。显式传入的 env 快照优先于 `process.env`（Host 路由把本次调用环境 `cuEnv` 传进去）。
- Host summary 的 `outcome` 保留对外可见字段：`backend`（默认 `freefall-macos`）、`mode`、`done`、`denied`、`stopped`、`fatal`、`error`、`helper_ok`、`target_app`、`target_pid`；`host_ffi` 包装外层 `stdout.mode` 仍按既有契约固定为 `host_box_chrome_cu`，Freefall 细节在 `gui.gui_mode`/`gui.native_os_act.freefall_mode` 与 `outcome`。Freefall 路由的 Host 结果行 `ok` 在 `denied`/`needs_approval`/`stopped`/`fatal` 或 `summary.ok=false` 时为 `false`（不再把拒绝或卡住当成功）。
- 纯散文或无法解析的命令返回 `ok:false, fatal:"no_commands"`，不会静默返回空结果 `ok:true`。live 会话先拿 `acting.lock` 再探测/截屏/取元素表，被锁挡住的第二会话不会产生副作用或清掉 stop 标志。没有显式 `target_app` 时，首行 `focus "App"` 会在加载元素表前先解析该 App 的 pid，后续 `#N` 指向目标 App 而不是旧前台 App。
- `BITBOT_CU_BACKEND=freefall` 强制走本后端，`=box_chrome` 强制关闭。
- 本轮在 `hosts/shared/host_ffi.js` 的 `runBoxChromeCuOnce` 仅新增 1 行 darwin Freefall 路由（文件仍为 29498 行，贴住 ADR 0016 基线）；Freefall 相关 Python 文件（`scripts/cu_freefall/`、`scripts/host_freefall_cu.py`）已删除，`scripts/host_box_chrome_cu.py` 里的 Freefall 路由已移除。

## 四种模式

| 模式 | 行为 | 何时用 |
| --- | --- | --- |
| `dry-run` | 解析 + 安全闸 + 事件规划，不注入、不截屏（CLI 默认） | 预演、测试、不确定坐标时 |
| `guide` | 只允许 `point`/`inspect`/`say`/`done` 等只读动作，返回标注 | 只看不动 |
| `background` | 优先 AX 动作（press/focus/set value），否则 `CGEventPostToPid`；鼠标指针不移动（Host 路由默认） | 日常后台操控 |
| `drive` | `CGEventPost` 到 HID 流，真实移动指针/切换前台 | 后台 AX 不生效的 App |

模式解析优先级：显式 `--mode` > 环境变量 `BITBOT_CU_MODE` > 调用方默认（Host 路由 `background`，独立 CLI `dry-run`，MCP 默认 `background`）。

## 命令速查

```
click 120 240 [left|right|middle] [x2]     double 120 240
move 120 240                               drag 10 20 300 400
scroll 120 240 0 300                       type "你好，世界"
press cmd+shift+t                          hold cmd / release cmd
wait 300                                   inspect 0 0 800 600
open "Safari"                              focus "Safari"
point 120 240 "在这里"                      point #3 "保存"
press #3 / focus #3 / type #3 "文本"       done "已完成"
say "短回复" / note "笔记" / task add "任务"
```

坐标是主屏截图（像素，Retina 自动换算为 Quartz 点）。`#N` 来自 `freefall_elements` 或 Host 回合自动拉取的 AX 元素表；动作前会校验 role/name，表过期返回 `stale_target`；同一批命令里 `focus "App"` 切换了目标 pid 或 focus 失败后，后续 `#N` 会直接返回 `stale_element_table`，不会拿旧元素表去操作另一个 App（需要新 App 元素时请分两轮执行）。`focus #N` 走元素表，`focus "Safari"` / `focus Safari` 走应用名解析（按前台 App / bundle id / 进程名找到目标并置前，未闭合引号或空目标直接拒绝）。`el_type` 失败回退 AX 设置值时，会先用 `ax-index --action focus` 确认焦点，聚焦失败直接返回 `ok:false, via:"ax-focus"`，不再朝未知焦点盲打键盘；`el_press`/`el_type` 回退成功时结果行 `error` 为空，不再残留首次 AX 失败的旧错误。`type` 事件按 grapheme 分块（`Intl.Segmenter`），Swift 侧同样按完整字符切 20 UTF-16 单元，不会截断 emoji/代理对。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `BITBOT_CU_MODE` | `dry-run` / `guide` / `background` / `drive` |
| `BITBOT_CU_BACKEND` | `freefall` 强制本后端，`box_chrome` 强制关闭 |
| `BITBOT_CU_TARGET_APP` | 默认目标 App 名或 bundle id（background 模式） |
| `BITBOT_CU_RISKY_OK=1` | 允许 confirm 级动作（发送/删除/支付/含换行输入）；CLI 未显式传 `--allow-risky` 时读取它。Host 适配器按显式参数或本次调用环境快照判断（快照没有该变量就是不允许，不受进程全局 env 影响），MCP 需在 `freefall_act` 参数里显式传布尔 `allow_risky:true`（传字符串 `"false"`/`"true"` 会直接报参数错误，不做真值化） |
| `BITBOT_CU_STOP_FILE` / `BITBOT_CU_LOCK_FILE` | 覆盖 stop / acting.lock 路径（测试用） |
| `BITBOT_CU_MAC_BIN` | 指定 Swift 辅助程序路径（跳过所有自动解析/编译） |
| `BITBOT_CU_MAC_CACHE` | 辅助程序缓存目录（仅开发回退编译时使用） |

## 权限与运行依赖

- 辅助功能（Accessibility）：注入事件与读取 AX 元素表必需。未授权时 live 模式直接返回 `accessibility_not_trusted`，不会假装成功。
- 屏幕录制（Screen Recording）：仅截图/`inspect` 需要；未授权时截图为 `ok:false`，其余动作不受影响。
- `node scripts/host_freefall_cu.js --probe` 可查看当前权限与前台 App。
- **正常安装/运行零编译、零 Python**：预编译 `hosts/shared/cu_freefall/bin/bitbot_cu_mac` 经 `hosts/desktop/package.json` 的 `extraResources` 映射为 `resources/cu-mac/bitbot_cu_mac`，`swift_helper.js` 直接命中它；只有二进制缺失的开发环境才会回退到 `swiftc` 编译缓存（`--warmup` 可提前编译）。安装包不包含 `cu_freefall/bin/**` 进 asar，避免重复。

## 安全闸

1. **guide 模式**：只允许只读动作，写动作返回 `deny / guide_mode`。
2. **硬拒绝**：`cmd+control+q`、`cmd+option+escape` 等系统会话键；`background` 下的系统级快捷键（`cmd+space`、`cmd+tab`、截图键等）；输入文本含 `sudo`、`rm -rf`/`rm -r -f`/`rm --recursive --force`、`curl … | sh`、`diskutil erase` 等。
3. **二次确认（confirm）**：`cmd+q`/`cmd+w`/`cmd+delete` 等；文本含换行或控制字符；点击/按下/拖动的元素名字命中发送、提交、删除、支付、购买、确认等中英文风险词（`Cancel` 等退出词放行），拖动起点同样做 AX 命中检查。`type #N` 先做危险文本硬拒绝与换行/控制字符检查，再判风险目标，确保即使调用方已批准 confirm 级目标也不会绕过 `sudo`/`rm -rf` 等硬拒绝。live 模式遇到 confirm 会停在当前命令并返回 `needs_approval: true` + `approval_reason`，不执行该命令及后续命令；`dry-run` 标记 `would_ask` 后继续规划。
4. **并发互斥**：同一时间只允许一个 live 会话持有 `acting.lock`，冲突返回 `computer_use_lock_busy`。旧 stop 文件只在本会话拿到锁之后清理，被锁挡住的第二会话不会误删正在运行会话的急停标志。
5. **急停**：连续 1 秒内按两次 Esc（或写 stop 文件 / MCP `freefall_stop`）立即停止，Swift 侧释放已按下的键与鼠标键。JS 会话每轮命令前后检查 stop 文件，`wait` 按 50ms 分片轮询可被及时打断（结果行 `via:"wait", stopped:true`，整个 act 返回 `ok:false, stopped:true`，Host/MCP 都把急停当未完成而非成功）；MCP 的 `freefall_stop` 在解析帧时越队处理，立即写 stop 并先于在途 `act` 回包，解决「排在 act 后面停不下来」；`freefall_status` 返回 `busy`/`act_count`、`observe` 截图失败带 `capture_disabled`/`screen_recording_not_granted`/`not_captured` 原因。MCP 串行队列对每个请求单独兜异常：handler 抛错只回该请求 `-32603` 并写审计，不会把后续请求卡死在 `processing=true`。
6. **隐私**：结果与证据里的 `type` 文本只记录长度，不回显内容；不截取 AX 安全输入框的值。

## CLI / MCP 用法

```bash
# CLI（Node，默认 dry-run）
node scripts/host_freefall_cu.js --probe
node scripts/host_freefall_cu.js --mode dry-run \
  --command $'click 100 200\ntype "hello"\ndone "ok"' --artifact-dir /tmp/cu-dry
```

```json
{
  "mcpServers": {
    "bitbot-freefall": {
      "command": "node",
      "args": ["/Users/zfl/Downloads/bitbot/hosts/shared/cu_freefall/mcp_server.js", "--mode", "background"]
    }
  }
}
```

## 测试与门禁

- 单元测试（51 条，纯 JS、不碰真实输入，live 路径用 fake helper）：`node hosts/shared/cu_freefall/test_cu_freefall.js`
- 门禁：`node scripts/prove_freefall_computer_use.mjs`（38 项：文件契约、零 Python 校验、Host 接线与 `createHostFfi` 真路由干跑（含拒绝时外层 ok:false）、dry-run CLI、安全闸、MCP 握手/参数校验/越队快速停止、随包 universal Swift helper 解析 + probe、`extraResources` 打包检查与 `process.resourcesPath` 查找、静态守卫）
- CLI `--command` 为必填，缺失/空白返回退出码 2；`--warmup` / `--probe` 失败返回退出码 1；命令解析为空时返回 `fatal:"no_commands"`；`summary.ok=false`（拒绝/需确认/急停/致命错误）返回退出码 1。

## 第三方许可

Freefall — MIT License，Copyright (c) 2026 Freefall contributors，<https://github.com/walidboulanouar/freefall>。本目录中的命令语法、按键表、事件规划、安全闸规则与 Swift 无障碍/事件实现均改编自该项目，保留相同 MIT 许可（见 `hosts/shared/cu_freefall/LICENSE.freefall`）。