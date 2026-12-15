# 第 92 轮 · 2026-12-15 · 48 小时是这个系统的时钟

**三行结论**
- 上一轮：回填框认「人手里那样东西」（一行数 / 一条链接），链接核实才记账。
- 当前最大阻塞：**账本把「没填」当「0」**——人只填了阅读，账本立刻长出三个没人观察过的 0，周复盘据此写出「留言全为 0，每篇文末必须留 A/B 选择题」去管下一批稿；同时发出 7 小时的「阅读 1」被拿去对 48 小时的 300 目标，结论必然是「全不达标」。
- 本轮：把 48 小时做成这个系统唯一的时间口径——没填就是 unknown、窗口没到就是 pending，条子上靠右一颗真文本胶囊把「还有几小时」说出来。

## 一、证据（改前实测，真实数据根）

```
$ node -e '…weeklyReport({from:"2026-12-08",to:"2026-12-15"})…'
{ "published": 1,
  "constraints": ["留言全为 0：每篇文末必须留 A/B 选择题，并在下一篇回应上一轮投票。"] }

$ node -e '…p.evaluate("20261212-一张图看懂我们的-Agent-怎么跑完一件事")…'
{"ok":true,"passed":0,"total":4,
 "checks":[{"key":"read48","got":1,"want":300,"pass":false},
           {"key":"share_rate","got":0,"want":0.02,"pass":false},
           {"key":"new_followers","got":0,"want":2,"pass":false},
           {"key":"comments","got":0,"want":3,"pass":false}]}
```

账本里那条唯一的真实样本是 `{read:1, share:0, comment:0, new_followers:0}`（12-15 23:29 写）。**人只给了阅读 1**，三个 0 是运行时 `for (const k of ["share","comment","new_followers"]) if (metrics[k] === null) metrics[k] = 0;` 补出来的。两个后果都发生了：

| 补出来的 0 去了哪 | 说出来的假话 |
| --- | --- |
| `weeklyReport` 的约束段 | 「留言全为 0」→ 下一批被要求「每篇文末留 A/B 选择题」，依据是一片空白 |
| `evaluate` 的 4 项判定 | 分享率 0、新增关注 0、留言 0 —— 三项都没人看过 |
| 条子 headline | 「阅读 1」没有时间前提，离开发出 7 小时这个事实，它就是「这篇没人看」 |

## 二、需求评审（四候选）

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A 「48 小时」数据窗口：没填≠0 + 太早不判 + 条子说出来 | 高（北极星唯一的读数要可信） | 强（周复盘凭空出约束、evaluate 0/4 都是当场跑出来的） | 中 | 中（改 metrics 形状，要看所有读它的地方） | 强 | **选** |
| B 同义稿判重（`duplicate_title_groups` 恒 0，3 篇「六步」同义稿没被认出来） | 中 | 中（判重是精确标题比对） | 中 | 低 | 中 | 记 backlog，下一轮 |
| C 已发那篇补 `url` | 高 | 强 | 极低 | 无 | 强 | 依赖人粘一次链接，本轮不替它编 |
| D 箱内 7 篇重推封面 | 中 | 强 | 高 | 高（`40164` 挡着） | 弱 | 不做 |

选 A，并把 B/C 记进 backlog。理由是同一类病：**账本里出现一个没人观察过的数**——91 轮修的是「人手里的格式认不出」，这一轮修的是「人没说的事被当成事实」。

## 三、改动

1. `hosts/shared/wechat_pipeline.js`
   - `DATA_WINDOW_H = 48`；`publishTimeOf(id)`（`live_at` → `attested.at` → 推箱 `at`）；`dataWindow(id,{nowMs})` 回 `{state:waiting|due|no_publish, published_at, due_at, remain_h, over_h, window_h}`，`remain_h` 向下取整并至少 1（还剩 46.2 小时就说「还有 46 小时」，不让人以为能提前看）。
   - `recordMetrics` 写 `fields`（人真给了哪几项），缺的项**不写键**。
   - `knownFieldsOf(sample)`：有 `fields` 照它认；旧样本（92 轮前、没有 `fields`）里 `share/comment/new_followers` 的 **0 不算观测**（那时缺项会被补 0），非 0 仍算（旧代码不会替人编非零），`read` 例外（一直必填）。
   - `evaluate(id, targets, opts)`：新增 `state: known|unknown`、`unknown[]`、`known_total`、`pending`、`window`；`passed` 永远是「真达标几项」，而 `pending` 告诉调用方「先别当结论」。
   - `weeklyReport`：rows 里未填项留 `null`；「留言全为 0」只在**每一篇都观测到 0** 时成立；新增 `unfilled[]`（分享/留言/新增关注各几篇未填）与 `pending[]`；markdown 把未填写成「未填」并加一行「数据窗口未到 N 篇…（未填的不当 0）」。
   - `northCounts().latest_published` 带上 `published_at / due_at / window_state / remain_h / over_h / window_h`，导出 `dataWindow / publishTimeOf / DATA_WINDOW_H`。
2. `hosts/shared/runtime_server.js`（`wechat.pipeline.metrics`）：没填的项不写键、不补 0；`read` 仍必填。
3. `hosts/desktop/main.js`（`track`）、`hosts/shared/host_ffi.js`（`track`）、`scripts/wx.js track`：同一条规矩——只交人真给的项。
4. `hosts/shared/wechat_human_board.js`
   - `north` 与 `board.north` **合并**（旧写法二选一：CLI 那条路只带两个数，导致条子永远说不出「阅读 1」，同一个账本两个读数）。
   - 新增 `window_state/window_h/window_span_h/window_chip/window_line`；有样本时 headline 加「（还在长）」；未回填且窗口未到时 headline 换「数据还在长（47 小时后回填才算数）」、`you_do` 换成「现在想填也行；48 小时后填的才是这篇的成绩」；终端板上多印一行 `window_line`。
5. `hosts/desktop/index.html`
   - `#wb-level-row` 末尾加 `#wb-window` 胶囊（真文本，`title` 放完整说法）；`refreshWorkbenchStrip` 渲染 `copy.windowChip/windowState/windowLine`。
   - 回填栏空着且窗口未到时，提示位显示「现在填也行；满 48 小时后填的才算成绩」（`wbWindowNote` 记住这句话，输入框清空后能回到它，不让人看到一片空白）。
   - 三语词条 `wbWindowSoon`；CSS 版本号 `20261215b → 20261215c`。
6. `hosts/desktop/ui_components.css`：`.wb-window`（10px、虚线胶囊、`margin-left:auto` 靠右）+ `[data-state="due"]` 换 `--warn` 实线（唯一该催的时刻）。
7. 门禁：`prove_content_workbench` 新增 **B102**（窗口算法：41h/2h/过点 8h/没 live_at 退推箱）、**B103**（只填阅读→三项 unknown；真填 0 算观测；旧样本补的 0 不算）、**B104**（7 小时 pending、48 小时后才落结论）、**B105**（周复盘不许凭空写约束、markdown 写「未填」）、**B106**（条子胶囊 + 三语 + CSS 接线）、**B107**（north 只喂两个数时 CLI 与 GUI 读同一个数）；`prove_runtime_server` 新增「只给阅读数 → 账本不多长在看/留言」。B4/B100 的旧断言随口径更新。

## 四、真机读数（1440×851，Electron 39246 / 运行时 7305）

| 场景 | 读数 |
| --- | --- |
| 真实数据根（已发 7 小时、阅读 1） | headline「本周闭环 1 篇 · 阅读 1（还在长），箱里还有 7 篇」；胶囊「数据窗口 47h」`waiting`、`rgba(28,28,28,.68)`、虚线；`title`「数据窗口 · 还有 47 小时（发出不满 48 小时，阅读数还会长，别当成绩）」 |
| 临时数据根 · 窗口未到 + 未回填 | headline「本周已发 1 篇 · 数据还在长（46 小时后回填才算数）」；胶囊「数据窗口 46h」；回填栏标签「阅读数」、提示「现在填也行；满 48 小时后填的才算成绩」 |
| 同上 · 粘一行数再清空 | 提示变「= 阅读 37」→ 清空后回到「现在填也行；满 48 小时后填的才算成绩」 |
| 临时数据根 · 已过 48 小时 | 胶囊「该回填了」`rgb(160,106,0)` 实线；headline「本周已发 1 篇，还差一次阅读回填」；`you_do`「看这篇的阅读数，填进下面这一栏」；提示位空着（这时不该再说「太早」） |

截图：`/tmp/r92/strip.png`（整条）、`/tmp/r92/real-full.png`（整屏）、`/tmp/r92/strip-right.png`（右侧胶囊）。

## 五、门禁

| 门 | 结果 |
| --- | --- |
| `prove_content_workbench` | **145/0**（B1–B107） |
| `prove_runtime_server` | **295/0** |
| `prove_wechat_pipeline` | 113/0 |
| `gate --all` | **66/66**（46.7s） |
| `moon test` | 460/460 |
| `eval_wechat --all` / `harness_audit` / `check_harness` | PASS · 47/0 · 128/0 |

中途一次失败（如实记）：收尾复跑出现 `prove_gp96_progress` FATAL `moon exited 255`，原因是 `/tmp/moon-full` 的 `include/moonbit.h` 与 `lib/core/moon.mod` 被清掉（工具链不全，非代码回归）。重装同版本 `0.1.20261207` 到 `/tmp/moon-full` 后 `moon test` 460/460、`gate --all` 66/66 复绿；安装脚本写进 `~/.zshrc` 的一行已删除。

## 六、边界

- 真实账本里那条样本（`read:1, share:0, comment:0, new_followers:0`）**没有被改写**：它是旧代码写的，本轮的规则是「旧样本里的 0 不算观测」，不影响历史留痕。
- 窗口到期不等于自动回填：到点只是把条子从「还在长」换成「该回填了」，数仍要人给（91 轮已确认公开页抓不到 `read_num`）。
- `48` 是产品判断（公众号阅读 48 小时内基本定型），不是平台给的数；要改就改 `DATA_WINDOW_H` 一处。
- 本周闭环数仍按「发出」计：数据窗口只影响**判断**，不影响北极星分子——否则这周会从 1 掉回 0，等于拿时间差改历史。

## 七、下一轮建议

1. 同义稿判重：`duplicate_title_groups` 只比精确标题，3 篇「六步」稿没被认出来（backlog 已记证据）。
2. 已发那篇补 `url`（人粘一次）；有了 `url` 就给条子一颗「打开链接」（走壳 `openExternal`）。
3. 「另一个会话在改 `scripts/north_star.js`」这件事要收口：本轮只在 `wechat_human_board.js` 里做了字段合并，`north_star.js` 里 `feltNorth` 仍只带两个数。