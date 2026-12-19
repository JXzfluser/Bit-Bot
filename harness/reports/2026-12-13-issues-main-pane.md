# 2026-12-13 · 需求台主区 + 界面规格统一（第 71 轮）

## 用户点名的两件事

第 71 轮的原话是「继续深度优化好，包括界面和样式显示，比如为什么需求卡片显示的位置不居中，左侧顶部和列表显示的都跟整体风格不一致」。拆成三个可验证的问题：

1. 需求卡片不居中
2. 侧栏顶部（会话视图 80px 的搜索行 vs 需求视图 44px 的标题行）与列表左缘参差
3. 点「需求台」只换左栏，右侧还挂着上一个会话的私聊空态 —— 视图不像一个产品

## 真机量到的数（改前）

| 元素 | 左缘 | 高度 | 备注 |
| --- | --- | --- | --- |
| `#welcome-card` | 30（`margin-left:30px` + 定宽 845） | — | 960 宽的欢迎区里贴左，右空 85 |
| `.sbi-head` | 47 | 44 | 会话视图顶区是 80，切视图时内容上下跳 |
| `.sbi-title` | 77 | — | 与空态 76、折叠行 53 三个左缘 |
| `.sbi-empty-t` | 76 | — | 同上 |
| `.sbi-more-row` | 53 | — | 同上 |
| `#v16-sub`（会话） | — | 80 | 会话视图顶区基准 |
| `.sbi-list` 容器 | 47 | — | 会话视图列表容器是 55 |

## 改了什么

### 1. 欢迎卡居中

`#welcome-card` 两处（`ui_v16.css` 5902 / 6027 附近）改成 `margin:0 auto; width:auto; max-width:100%`，`.w-greeting` 的 `margin-left:30px` 归零。

### 2. 需求台顶区抬到与会话视图同高

`.sbi-head` 44 → **80px**，垂直居中；刷新/浏览器两个文字按钮换成 28×28 图标按钮（`.sbi-ico`，内联 SVG，`data-i18n-title` + `data-i18n-aria` 保留、去掉 `data-i18n` 免得文字回填盖掉图形）；计数改成胶囊（11px、999px 圆角、`:empty` 不占位）。

量后：`head{h:44→80,l:47}`、`title{x:75}`、`count{l:107}`、`emptyT{x:63}`、`more{l:55}`、`list` 容器 55 —— 与侧栏 `.panel-head`(55) / `.v16-group-title` 文字(63) 同一套竖线。

### 3. 需求视图右侧自立一栏

新增 `#issues-main`（在 `#main` 内、`#log` 之前）：标题「需求台」+ 一句流转说明「对话里说一句要什么 → 卡片上点「建单」→ Bot 接单施工 → 证据关单」+ 在办列表（点一行回对话并把那张卡挂出来）+ 一条空态。

切视图时 `setView()` 做三件事：

1. `body.v16-issues-view` + `#issues-main.hidden`
2. **内联 `!important` 让位** `#v16-sub` / `#log` / `#composer` / `#cfg-strip` / `#to-bottom` —— 外层主题表里的 `!important` 压不住普通 CSS（第 69 轮同一个坑），切回来 `removeProperty` 还原
3. 顶栏中间那颗 pill 从 Bot 名换成「需求台」+ `☰`，切回来恢复原名与原字

### 4. 顺手修掉的两处

- **私聊 placeholder 被 i18n 盖回**：`wavegLangApply` 里静态扫描那一处加了 `__dmWho` 分支，但同一函数末尾还有 `inp.placeholder = wavegT(room ? ... : "placeholder")` 后跑，一次切语言就丢名字。两处都按 `__dmWho` 走（真机 `who=情报侦察员` 后 `ph=给 情报侦察员 发消息…`）。
- **头部第二行重复名字**：`ui_v16.js` 的 `role = __bot.job || description`，而 `情报侦察员.job === "情报侦察员"`。改成 job 等于名字时退 `description`，真机 `sub=发现、核验并沉淀可用于选题的公开信息… · 本机运行`。
- **私聊空态顶在上半区**：`#dm-empty` 原来靠 `margin-top: clamp(...,8vh,...)` 起头，下面留 400+。改成 `#log:has(> #dm-empty){justify-content:center}` + `margin:0 auto`，真机 `gapUp=209 / gapDown=237`。

## 验证（如实）

- `prove_sidebar_summary` **24/0**（新增 D6–D12：placeholder 两处写入、副标题回退、空态居中、需求台顶区规格、主区让位与还原、4 条文案三语齐、主区只列在办且点行挂卡）
- `gate --all` **65/65**；`eval_wechat --all` PASS；`harness_audit` 47/0；`check_harness` 128/0；`moon test` 460/460
- 真机（7305 / CDP 9231 / `/tmp/bb-ud21`）：
  - 需求视图 `imInner=[497,55,760,312]`、`titleX=529`、`composer=none`、`sub=none`、`pill=需求台`、`av=☰`、`imT=需求台`
  - 切回会话：`log=flex`、`comp=flex`、`strip=block`、`pill=情报侦察员`、`av=情`、`imHidden=true`
  - 截图 `/tmp/j29-issues.png`（需求台）、`/tmp/j25-dm.png`（私聊空态居中）、`/tmp/j30-back.png`（切回后）

## 没做的 / 下一轮

- `#bot-pill` 的 `☰` 仍落在 Bot 色的绿底上，语义上「绿点 + 需求台」不算贴切；应给需求视图一个中性底。
- 左栏空态（窄）与主区空态（宽）说的是同一件事，宽度换了但文案重复；考虑窄栏只留一句。
- `#welcome-card` 居中这一条只在 DM 会话里验到（DM 空态不走 `#welcome`），非 DM 空会话的复验还没做。
- 主区列表目前只有「在办」；需要一条「已关」折叠，与侧栏口径一致。
