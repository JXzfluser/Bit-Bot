# 第 84 轮 · 手动接力包第一次被量：⌘A 会带走那句「不会跟着复制」

日期：2026-12-14 · 分支 `feat/b8-duty-review` · 上一轮 `a14a2144`

## 一句话

80 轮交出去的粘贴页，谁也没打开过。本轮真开了一次：`⌘A` 取到的 1065 字末尾，正是页面上那句**「（这一段不会跟着复制）」**——它会被复制。人照着粘一次，正文末尾就多一句自我打脸的话。

## 为什么选这件事（需求评审）

候选与排序（用户价值 / 证据强度 / 成本 / 风险 / 可验证性）：

| 候选 | 价值 | 证据 | 成本 | 风险 | 可验证 | 结论 |
|---|---|---|---|---|---|---|
| A 粘贴页真走一遍并自检 | 高：箱外 2 篇唯一出口，且第一次印象只有一次 | 强：README 写着「不会跟着复制」，从没被量过 | 中 | 低 | 高（可断言） | **做** |
| B 40164 直给出口 IP | 中高：唯一还得人动手的格子 | 强：`doctor` 只说「不在白名单」，不说哪个 IP | 低 | 低 | 高 | **做（小件）** |
| C 同选题只留一篇（topic 落户口） | 中：3 版同故事压在箱里，但主推已指明 | 中：`wx dup` 只报事实、未联动看板 | 高 | 中（判错会藏真稿） | 中 | 不做 |
| D `guessType` 连判 5 轮错 | 低：只影响 issue 标签 | 强 | 低 | 低 | 高 | 不做（第 85 轮候选） |

判断依据：北极星分子这周已达标（`ready_this_week 1`），瓶颈是「人点那一下」。A/B 都不加库存、不铺新功能，只把「那一下」前面的坑填掉。C 会动「哪些稿能被看见」，判错代价比现状大，先等 topic 关联。

## 做了什么

### 1 粘贴页：提示条和标题块都不进选区

量出来的事实（Chromium headless + CDP，真实 `paste.html`）：

- 修前：选区 **1065 字**，`hint_copied: true`，`hint_user_select: auto`
- 修后：选区 **1007 字**，`hint_copied: false`，`hint_user_select: none`，`title_in_sel: false`

`position:fixed` 只影响排版，不影响选区；能挡住的只有 `user-select:none`（已在真页面二次实测确认）。

同一处还修掉两个连带问题：

- 顶上 `<h1>` 标题原本在 `#pg` 里，会被一起粘进正文，而后台标题是单独一个框 → 标题顶两遍。现在标题块移出 `#pg`、提到页顶、标「标题 · 填到标题框，不进正文」，同样不可选。
- 提示条从 `position:fixed` 底栏改成页顶静态条：固定层除了会被复制，滚动时还会压住正文（修前截图可见表格下方那行被压）。改后整页无覆盖。

### 2 出包自检：坏包不出门

`hosts/shared/wechat_handoff.js` 新增 `verifyPaste(pasteHtml, {tables})`，六项硬闸：

| 项 | 判据 | 不过时 |
|---|---|---|
| 提示条锁定 | `#hint` 规则含 `user-select:none` | `hint_copyable` |
| 标题块锁定 | `#head` 规则含 `user-select:none` | `head_copyable` |
| 只有一个标题 | `h1` 恰好 1 个 | `h1_count` |
| 图全内联 | 无「既非 `data:` 也非 `http(s):`」的 src | `local_img_left` |
| 无本机路径 | 不出现 `file://` / `/Users/` | `abs_path_left` |
| 无 Markdown 残留 | 无 `**` / 代码围栏 / 表格线 / 各级小标题 | `md_residue` |
| 表格不漂移 | 表格数 == `article.html` 表格数 | `table_drift` |

`buildPackage` 任一项不过即返回 `ok:false, code:"paste_verify_failed"` 并带 `issues`（文件仍落盘便于排查，但 bot 不会把人指向它）。`README.md` 读数表多一行「粘贴页自检」。

保留一条 warn：已经在公众号 CDN 上的外链图（`http(s)`）**不拦**——页面上看得见、粘过去大概率还在，但没人能离线证明，所以照出包，并在读数里写「粘贴时看一眼还在不在」。真跑《20261212-一个人的内容团队-OS》正是这种情况（`mmbiz.qpic.cn`），包照出。

### 3 白名单：把「你去查 IP」变成「加这一条」

新增 `hosts/shared/wechat_account.js`：`egressIp()`（`https://myip.ipip.net`，4s 超时，失败回空串）、`doctorLine({errcode, ip})`、`pickIpv4()`。

`node scripts/wx.js doctor` 在 `errcode 40164` 时多两行：

```
"egress_ip": "112.97.84.95",
"do_now": "把这一个 IP 加进「设置与开发 → 基本配置 → IP 白名单」：112.97.84.95（加完跑 node scripts/wx.js doctor 复验；出口 IP 会变，变了要重加）"
```

查不到 IP 时说「本机没查到当前 IP」，不编一个。非 40164 时这两个字段不出现。

## 真跑读数

三篇箱外稿全部重出包（`wx.js handoff`）：

| 稿 | 字数 | 图 | 表 | 自检 | warn |
|---|---|---|---|---|---|
| 改了 78 轮界面，北极星还是 0 | 1175 | 1（内联） | 1 | 过 | — |
| 草稿箱堆了 9 篇，5 篇是裸稿 | 94 | 1（内联） | 0 | 过 | — |
| 一个人的内容团队 OS（design 但有 media_id） | — | 1（mmbiz 外链） | 0 | 过 | 外链图待核 |

《改了 78 轮界面》粘贴页实测：选区 1007 字，表格 640 宽（容器 680）不溢出，内联图 `naturalWidth 1200` 正常显示，Markdown 残留 0，`hint_copied false`。

北极星（`north_star.js --json`）：`ready_this_week 1 / published_this_week 0 / ready_now 11 / need_you 8 / felt_level 2（L2 · 人发一篇）`，`copy_title` 仍是《一张图看懂我们的 Agent 怎么跑完一件事》。**本轮没有动分子**——改的是那一次点击之前的坑。

## 验证

| 项 | 结果 |
|---|---|
| `prove_content_workbench` | **92/0**（B51–B59 新增 10 条：锁定、标题、Markdown 残留、表格漂移、本地图、第二个标题、外链 warn、IP 行、查不到、只 40164 开口） |
| `gate --all` | **65/65**（40.9s） |
| `moon test` | 460/460 |
| `eval_wechat --all` | PASS |
| `harness_audit` | 47/0 |
| `check_harness` | 128/0 |
| `prove_box_pack_list` | 24/24（`pack-box.sh` 补 `wechat_account.js`） |

## 五条坑

1. **`position:fixed` 不挡选区**，只有 `user-select:none` 挡。写「这一段不会跟着复制」之前，先 `getSelection().toString()` 验一次。
2. **粘贴页顶上的 `<h1>` 也是正文**：后台标题是独立字段，页面标题块必须锁定并说清「填到标题框」。
3. **固定层压正文**：底栏即便不被复制，滚动时也会压住表格下沿。提示放页顶静态位。
4. **自检不能把「外链图」判成坏包**：箱里推过的稿子正文本来就指向 `mmbiz.qpic.cn`。坏包与「要人核一眼」是两件事。
5. **`buildPackage` 的期望表格数取自 `article.html`，不是 `paste.html`**：从生成结果里数，等于自己给自己出题。

## 未完成 / 下一轮

- **账号仍 40164**：`can_draft=false`，本周 `published_this_week` 仍 0。加白名单是人的动作，`doctor` 现在把 IP 递到手上（`112.97.84.95`）。
- **粘贴 → 编辑器**那一步仍没有任何人验过：本轮只证明了「页面上选出来的是干净正文」，不能证明「公众号编辑器接住表格和图片」。这是唯一还需要真人的一格。
- `guessType` 连判 5 轮错（#54/#55/#56 把含「跑」的标题判成 `doc`），下一轮候选。
- `handoff_why` / `broken_line` / `manual_line` 仍只在 CLI 与 strip 字段，GUI 未外露（用户对侧栏行数敏感）。
- 同选题 3 版仍并存；`topic_id` 未写进 `meta.json`。
