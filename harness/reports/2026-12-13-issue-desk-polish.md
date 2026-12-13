# 需求台的界面收尾：出口、空态、以及「没过」要说清楚是哪条

日期：2026-12-13 ｜ 分支 `feat/b8-duty-review` ｜ 第 65 轮

## 用户要的

「继续下一步，并修复好布局和 ui」。下一步是我上轮列的工程项，布局 UI 是这条主线一直在收尾的东西。

## 三处真问题（都是我自己上一轮的遗漏）

**① 这一栏没有明说的出口。**
侧栏切成「需求」后，唯一回去的办法是再点左轨那个图标。而左轨图标没有文字，
第一次用的人不会知道「再点一下等于返回」。→ 头部最左加 `‹`，点击回「会话」，带 `title` + `aria-label`（三语）。

**② 空态是「一整段话」，在 267px 里堆成三行。**
而且两种空态混在一起说：一条单都没有（`#sbi-empty`）、有单但都关了（`.sbi-none`）。
→ 都改成「一句主行 + 一句说明」：`在办的需求为 0` / `说一句要什么，卡片上点「建单」，它就会出现在这里`。
主行 13px 墨色，说明 12px 灰。

**③ 关单失败只说「没过」。**
60 轮已经能让卡带出 `out` 末行，但末行是 `FAIL 60/64 条门禁通过` —— 还是不知道该看哪条。
`issue_loop close` 其实早就输出了结构化原因：`拒绝关单：gate_red:prove_issue_desk, eval_missing:xxx`。
→ runtime 把这行解析成 `codes: []` 带回；界面优先点名（去掉 `gate_red:` / `eval_missing:` 前缀），
拿不到 codes 才退回末行。于是卡片上会写「证据没过：prove_issue_desk」。

## 改动

`hosts/desktop/index.html`
- 头部加 `#sbi-back`（`‹`，hover 有底）；`setView("chats")`。
- `#sbi-empty` 拆成 `.sbi-empty-t` + `.sbi-empty-d`；`.sbi-none` 同样两行（`sbiNoneTitle` + 收短后的 `sbiNoneOpen`）。
- `.sbi-role` 加 `max-width: 42%`（窄栏里角色不许挤掉标题）；`.sbi-list` 细滚动条；`‹` 用 `align-self:center` 对齐基线。
- 关单失败：`codes` 优先点名，退路仍是 `out` 末行。
- 文案：新增 `sbiBack / sbiEmptyTitle / sbiEmptyDesc / sbiNoneTitle`，`sbiNoneOpen` 收短，全部三语。

`hosts/shared/runtime_server.js`
- `issue.close` 在 `rc=2` 时解析 `拒绝关单：<codes>` → 返回 `codes`。

`scripts/prove_issue_desk.js`
- D40 改成「优先 codes、退路末行」；新增 D40c 钉住 runtime 的解析与界面的去前缀；
- 新增 `runtimeSrc` 读入，断言可以同时看壳与服务端。

## 验证

- `prove_issue_desk` **98/0**、`prove_copy_contract` **15/0**（新增 4 个键三语齐、静态中文都挂 `data-i18n*`）。
- 真机（Electron + runtime 7305）：头部「‹ 需求 0 未关 … 刷新 浏览器」；
  空态两行；已关展开 15 条单行；点 `‹` 回会话（`view=chats` 已验证）。
  截图 `/tmp/ui-5-issues.png`（空态+折叠）、`/tmp/ui-6-expanded.png`（展开）。
- `gate --all`、`eval_wechat`、`harness_audit`、`check_harness` 见日志。

## 没做 / 下一轮

- 没做「点已关单也能开工」这类反向动作（关了的单不该再动）。
- 仍欠：隔离 `BITBOT_DATA_ROOT` 的启动说明、jsdom 行为级门禁（真点一次建单/关单）、
  失败明细里带上「红的是哪一条断言」（现在到门禁名一级，没到断言名）。
