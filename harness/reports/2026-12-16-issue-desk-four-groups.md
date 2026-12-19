# 需求台四态分组 + 读不到列表不再假装「空」（第 98 轮 · 2026-12-16）

**三行结论**
- 上一轮（97，`64067f24`）：对标 todos.dev 出 UX/UI 拆解清单，落地四态聚类纯口径 `groupsOf`（D48），界面排版留到本轮。
- 当前最大阻塞：开放单在需求台平铺，看不出卡在「待接 / 施工中 / 等你补」哪一关；且运行时掉线时侧栏说「读不到需求列表」、主区却说「还没有在办的需求 + 上手说明」，把读失败说成了空的。
- 本轮：`renderMain` 接 `groupsOf` 分组渲染（非空组出组头 + 条数，0 组省略，未分组兜底不吞单）；新增 `#im-err` 诚实错误态，读失败不再压成空态；门禁 D49–D49d（121/0），真机 + fixture 双复验。

## 1. 证据

- 97 轮真机（运行时 :7305 掉线）：侧栏 `读不到需求列表`，主区 `还没有在办的需求 / 回到对话说一句你想要的功能或内容…` —— 同一时刻两处口径打架（截图 `r97-desk2.png`）。
- 代码：`load()` 失败分支只改侧栏 `count.textContent`，主区 `renderMain(lastIssues=[])` 走 `imEmpty.hidden = all.length > 0` ⇒ 空态被显示。
- 真实数据：19 条 issue 全部 CLOSED，无开放单可看分组；本轮用隔离 Chrome（playwright-core + `window.bitbot` stub）注入 5 条 fixture 复验分组渲染，并在 Electron 真机复验「在办 0 → 最近关掉的 5 条」。

## 2. 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| F1 | `hosts/desktop/index.html` HTML | `#im-empty` 后新增 `<div id="im-err" class="im-err" hidden></div>`（读不到列表的错误态容器） |
| F2 | `hosts/desktop/index.html` CSS | 新增 `.im-grp` / `.im-grp-t` / `.im-grp-n` 组头样式（12px muted、组名 600、条数 tabular-nums）；`.im-err` / `.im-err-t` / `.im-err-d` 错误框样式 |
| F3 | `hosts/desktop/index.html` JS `renderMain` | `hasOpen` 分支改走 `I.groupsOf(openList)`，按 `["todo","doing","blocked"]` 顺序渲染非空组：组头（`GROUPS` 文案 + `bucket.length`）+ 组内行；0 组 `continue` 不占位；未落进前三桶的开放单兜底直画（`placed` Set 判重） |
| F4 | `hosts/desktop/index.html` JS 错误态 | 新增 `imLoadErr` + `paintLoadErr()` + `setLoadErr(code)`；`load()` 无运行时 / 非 ok / catch 三路都走 `setLoadErr`；`renderMain` 里 `if (imLoadErr) imEmpty.hidden = true;` 并 `paintLoadErr()`；`render()` 成功一次就清 `imLoadErr`；`openIssueDetail` 时藏 `#im-err` |
| F5 | `hosts/desktop/index.html` 三语字典 | 新增 `imErrHint`（cn/tw/en）：「列表不是空的：运行时没连上或暂时读不到。点左上角刷新重试。」 |
| F6 | `scripts/prove_issue_desk.js` | D49 分组渲染 / D49b 兜底不吞单 / D49c 错误态 / D49d 负向对照（旧「只改侧栏不改主区」写法已不存在） |

**边界**：不改已关折叠、详情形态、在办计数口径（`imCount` 仍取 `openList.length`）；不加新数据请求；不改服务端；别的会话文件一字未动。

## 3. 复验

### 3.1 隔离 Chrome + `window.bitbot` stub（fixture：queued / planned / building / needs-info / CLOSED+building 各 1）

| 项 | 读数 |
| --- | --- |
| 组头（`.im-grp`） | `todo:待接/1`、`doing:施工中/2`、`blocked:等你补/1` |
| 行数 | 4（#61–#64）；已关 1 条折叠为「展开已关 1 条」 |
| 0 组 | 无「已关」组头、无空组占位 |
| `#im-err` | hidden；`#im-empty` hidden |
| 截图 | `harness/reports/shots/2026-12-16-r98-desk-four-groups.png` |

### 3.2 错误态 / 真空态

| 场景 | 主区 | 侧栏 | 空态 |
| --- | --- | --- | --- |
| `issue.list` 返回 `{ok:false, error:'runtime_unreachable'}` | `#im-err` 显示「读不到需求列表 / 列表不是空的：运行时没连上或暂时读不到。点左上角刷新重试。」 | `读不到需求列表` | `im-empty` hidden |
| `issue.list` 返回 `{ok:true, issues:[]}` | 无 `#im-err` | 空 | `im-empty` 显示（真空态） |

截图：`harness/reports/shots/2026-12-16-r98-desk-load-error.png`（图中顶部红色条是 stub 未实现 `bitbot.sessions.list` 的测试噪声，非应用行为）。

### 3.3 Electron 真机（:9231，运行时 :7305 本轮已重启恢复）

- 重新拉起运行时：`BITBOT_RUNTIME_TOKEN=devtoken BITBOT_RUNTIME_PORT=7305 bash scripts/start-runtime.sh`（日志 `/tmp/r98-runtime.log`：`listening http://127.0.0.1:7305 data=/Users/zfl/Downloads/bitbot/data methods=137`）。
- reload 后打开需求台：`在办 0 条 · 最近关掉的 5 条`（#56→#52），行 5、组头 0、`#im-err` hidden —— 真实数据全已关，已有路径未回归。

## 4. 门禁

| 门禁 | 结果 |
| --- | --- |
| `prove_issue_desk.js` | **121/0**（117 → 121：D49–D49d） |
| `gate.js --all`（带 MoonBit PATH） | **66/66**（44.9s） |
| `moon test` | **460/460** |
| `prove_sidebar_summary.js` | 39/0 |
| `prove_content_workbench.js` | 149/0（含 B92 内联脚本逐段语法检查） |
| `prove_m42_stream.js` | 12/0 |
| `prove_issue_loop.js` | 75/0 |
| `eval_wechat.js --all` | PASS |
| `harness_audit.js` | 47/0 |
| `check_harness.js` | 128/0 |

## 5. 未完成 / 下一轮

- **B3 待确认关口**：需求线「等人验收」可见态 + 独立 AI 审核角色评估（P1，产品 + 实现）。
- **B2 时间线**：详情时间轴与对话流进展补时间戳 / 耗时 / 状态图标（P2）。
- 已关卡从对话流本地收起（摘除≠关单，P1）。
- 服务端关单时清理残留 `bot:*` 标签（P2，需人拍板）。
- 需求卡 reload 后重建、选题层同义稿判重 `topic_id`（P1）。
- 2026-12-17T15:02Z 48h 窗口到期后回填那篇阅读数。