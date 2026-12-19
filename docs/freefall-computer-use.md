# Freefall 电脑操控内核集成（macOS）

第 165 轮把 [Freefall](https://github.com/walidboulanouar/freefall)（MIT，macOS 语音/屏幕操控电脑的本地 agent）里「操控电脑」的核心能力移植进 BitBot 的 `computer_use` 执行层，让桌面端在 macOS 上可以真正用无障碍元素 + Quartz 事件操控本机应用。

## 集成了什么

| Freefall 模块 | BitBot 落点 | 说明 |
| --- | --- | --- |
| `commands.py` 行命令语法 | `scripts/cu_freefall/commands.py` | `click X Y`、`type "…"`、`press cmd+t`、`scroll`、`drag`、`inspect`、`point`、`open`、`focus`、`done`、`#N` 元素命令；兼容 `click:120,240` 等产品工具别名 |
| `act/keys.py` 键码/组合键 | `scripts/cu_freefall/keys.py` | macOS 虚拟键码、修饰键 flags、`parse_combo` |
| `act/events.py` 事件规划 | `scripts/cu_freefall/events.py` | 纯函数把命令翻译成 `OSEvent`（dry-run/测试看到的就是 live 会发的事件），含 Retina 截图像素→全局坐标 `Mapping` |
| `act/quartz.py` / `ax.py` / `executor.py` | `scripts/cu_freefall/bitbot_cu_mac.swift` | 原生 Swift 辅助程序（无 PyObjC/pip 依赖）：`probe` 权限探测、`elements` AX 元素表、`hit` 坐标命中、`ax-at`/`ax-index`/`ax-type` 无障碍动作、`act` CGEvent 注入、`open`/`focus`、`crop` 区域裁剪；首次调用自动用系统 `swiftc` 编译并缓存到 `~/Library/Caches/BitBot/cu-mac` |
| `safety/gate.py` + `decide/local.py` | `scripts/cu_freefall/safety.py` | 模式闸（guide 只看不动）、硬拒绝（锁屏/注销组合键、后台模式系统快捷键、`sudo`/`rm -rf`/`curl\|sh` 等危险文本）、二次确认（退出/删除/发送/支付类目标与组合键、含换行的输入）、double-Esc 急停逻辑、跨进程 `acting.lock` 互斥锁 |
| `safety/killswitch.py` + `acting.py` | 同上 + Swift `act` | Swift `act` 内置 Esc 双击监听（CGEventTap listenOnly，失败则退化为事件间读 stop 文件）；stop 文件默认 `~/.bitbot/computer_use/stop`，锁文件默认 `~/.bitbot/computer_use/acting.lock` |
| MCP Server | `scripts/cu_freefall/mcp_server.py` | stdio MCP（Content-Length 帧）：`freefall_observe`、`freefall_act`、`freefall_elements`、`freefall_stop`、`freefall_status`、`freefall_set_mode` |
| 规划/模型/STT/Overlay | 不移植 | BitBot 已有自己的 LLM/回合规划与界面；本集成只提供「执行 + 安全 + 观察」内核 |

## 接入点

```
LLM / MCP / 产品工具
      │  computer_use effect（既有审批闸）
      ▼
hosts/shared/host_ffi.js  executeComputerUse(cuCmd)
      ▼  spawn python3 scripts/host_box_chrome_cu.py --command <cuCmd>
scripts/host_box_chrome_cu.py
      ├─ macOS + Freefall 行语法 ──▶ scripts/host_freefall_cu.py ──▶ scripts/cu_freefall/driver.py
      │                                                      └─▶ bitbot_cu_mac（Swift，自动编译缓存）
      └─ 其他命令 ──▶ 原 box_chrome / CDP 路径（不变）
```

- 触发条件（`cu_freefall.driver.is_freefall_command`）：`darwin` 上命令首行以 Freefall 动词开头（`click 10 20`、`type "hi"`、`press cmd+t`…）。`shopping:… :: NAVIGATE …`、`https://…`、`click:40,40` 仍走原 box_chrome 路径。
- `BITBOT_CU_BACKEND=freefall` 强制走本后端，`=box_chrome` 强制关闭。
- 未改动 `hosts/shared/host_ffi.js` 一行，不触碰 ADR 0016 的任何行数/字节基线。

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

坐标是主屏截图（像素，Retina 自动换算为 Quartz 点）。`#N` 来自 `freefall_elements` 或 Host 回合自动拉取的 AX 元素表；动作前会校验 role/name，表过期返回 `stale_target`。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `BITBOT_CU_MODE` | `dry-run` / `guide` / `background` / `drive` |
| `BITBOT_CU_BACKEND` | `freefall` 强制本后端，`box_chrome` 强制关闭 |
| `BITBOT_CU_TARGET_APP` | 默认目标 App 名或 bundle id（background 模式） |
| `BITBOT_CU_RISKY_OK=1` | 允许 confirm 级动作（发送/删除/支付/含换行输入），仅供审批后的调用方 |
| `BITBOT_CU_STOP_FILE` / `BITBOT_CU_LOCK_FILE` | 覆盖 stop / acting.lock 路径（测试用） |
| `BITBOT_CU_MAC_BIN` | 预编译辅助程序路径（跳过自动编译） |
| `BITBOT_CU_MAC_CACHE` | 辅助程序缓存目录 |

## 权限

- 辅助功能（Accessibility）：注入事件与读取 AX 元素表必需。未授权时 live 模式直接返回 `accessibility_not_trusted`，不会假装成功。
- 屏幕录制（Screen Recording）：仅截图/`inspect` 需要；未授权时截图为 `ok:false`，其余动作不受影响。
- `python3 scripts/host_freefall_cu.py --probe` 可查看当前权限与前台 App。
- 首次使用会自动 `swiftc` 编译辅助程序（约 2-10 秒），缓存后毫秒级启动；`--warmup` 可提前编译。

## 安全闸

1. **guide 模式**：只允许只读动作，写动作返回 `deny / guide_mode`。
2. **硬拒绝**：`cmd+control+q`、`cmd+option+escape` 等系统会话键；`background` 下的系统级快捷键（`cmd+space`、`cmd+tab`、截图键等）；输入文本含 `sudo`、`rm -rf`、`curl … | sh`、`diskutil erase` 等。
3. **二次确认（confirm）**：`cmd+q`/`cmd+w`/`cmd+delete` 等；文本含换行或控制字符；点击/按下的元素名字命中发送、提交、删除、支付、购买、确认等中英文风险词（`Cancel` 等退出词放行）。live 模式遇到 confirm 会停在当前命令并返回 `needs_approval: true` + `approval_reason`，不执行该命令及后续命令；`dry-run` 标记 `would_ask` 后继续规划。
4. **并发互斥**：同一时间只允许一个 live 会话持有 `acting.lock`，冲突返回 `computer_use_lock_busy`。
5. **急停**：连续 1 秒内按两次 Esc（或写 stop 文件 / MCP `freefall_stop`）立即停止，Swift 侧释放已按下的键与鼠标键。
6. **隐私**：结果与证据里的 `type` 文本只记录长度，不回显内容；不截取 AX 安全输入框的值。

## MCP 配置示例

```json
{
  "mcpServers": {
    "bitbot-freefall": {
      "command": "python3",
      "args": ["/Users/zfl/Downloads/bitbot/scripts/cu_freefall/mcp_server.py", "--mode", "background"]
    }
  }
}
```

## 测试与门禁

- 单元测试（30 条，纯 Python 不碰真实输入）：`python3 -m unittest discover -s scripts/cu_freefall -p 'test_*.py' -v`
- 门禁：`node scripts/prove_freefall_computer_use.mjs`（文件契约、Host 接线、dry-run CLI、安全闸、MCP 握手、Swift 辅助程序 probe、单元测试）

## 第三方许可

Freefall — MIT License，Copyright (c) 2026 Freefall contributors，<https://github.com/walidboulanouar/freefall>。本目录中的命令语法、按键表、事件规划、安全闸规则与 Swift 无障碍/事件实现均改编自该项目，保留相同 MIT 许可。