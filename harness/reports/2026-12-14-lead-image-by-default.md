# 第 81 轮 · 首图从「人临时做」变成 design 的固定产物

**上一轮完成情况**：第 80 轮给了箱外稿一条手动接力包（`wx.js handoff`）和 `box/local` 两套交接话术（`ac64ccfd`），门禁全绿。
**当前最大阻塞**：账号仍是 `40164`（出口 IP 不在白名单），箱外 2 篇进不了草稿箱；而每篇稿的「首图」还停在「人临时做一张图塞进 cards/」。
**本轮目标**：把首图这一步从人手里拿走，让 `design` 自己保证「正文有图」，Bot 才能真正独立把一篇稿推到「可发」。

## 产品判断

`publish_readiness` 的第一条判据是「正文一张图都没有」，去草稿箱之前必须过。而 long 体稿天生没有图：

- 79 轮《改了 78 轮界面》首图是我用 `image_gen` 生成、手工缩放塞进 `cards/`；
- 80 轮《草稿箱堆了 9 篇》更典型：`cards/arch-01.png` 在磁盘上，`article.html` 里 `<img>` 数量是 **0**（图存进了 cards，从没进正文）。

也就是说，即使白名单明天通了，每篇稿在「可发」之前仍然要有人现场做图。这跟「一个人的内容团队 OS」是直接冲突的：Bot 推不到可发，人就得同时干生产和审批。

选择做「离线渲一张首图」而不是「调模型生成插画」，理由是可验证性与确定性：标题→排版→截图，同一标题每次得到同一张图，能进单测、能进包、不花额度；插画那种「好不好看」的图不是这条链的瓶颈。

### 候选取舍

| 候选 | 用户价值 | 证据强度 | 成本 | 风险 | 可验证 | 结论 |
|---|---|---|---|---|---|---|
| 首图进 design（离线渲封面） | 高：每篇稿的必经一步 | 强：2/2 真稿靠人做图；一篇 `<img>`=0 | 中 | 低 | 尺寸/`<img>` 数/包内 require 全可测 | **本轮做** |
| 手动接力「粘贴保真度」预演 | 中：降低人第一次失败的概率 | 弱：没人走过，也无法复现微信编辑器 | 中高 | 中：结论证明力有限 | 难 | 不做 |
| 清理草稿箱里的裸稿 | 中：少 9 选 1 的决策负担 | 中 | 低 | 高：删草稿要 API，仍被 40164 挡 | 无 | 不做 |
| 第 3 篇新稿 | 低：箱里已压 9 篇，加库存不闭环 | — | 高 | 中 | 中 | 不做 |

## 改动

1. **`hosts/shared/wechat_cover.js`（新）**：`layoutTitle`（按字宽降字号、两行内收口）、`wrapByWidth`（只在标点后断，标点分强弱）、`buildCoverHtml`（深色底 + 细边框 + 大字标题，绝对定位）、`renderCover`（headless Chrome 出 1200×511@2x，已有 `cards/cover-01.png` 不覆盖，除非 `force`；没 Chrome 回 `no_chrome`）。
2. **`wechat_pipeline.ensureLeadImage`**：先 `renderHtml`，正文没有 `<img>` 才渲封面再排一次；已有图一张不动。
3. **`renderHtml`**：`cards/cover-01.png` 存在而正文没引用它 → 排到正文最前（只改 `article.html`，不碰 `draft.md`）。
4. **三条入口统一**：`scripts/wx.js design`、`hosts/desktop/main.js`、`hosts/shared/host_ffi.js` 都改走 `ensureLeadImage`；`wx.js cover --auto` 可单独出图。
5. **`scripts/pack-box.sh`**：shared 清单补 `wechat_handoff.js`、`wechat_cover.js`（否则包内 `require` 是死簇）。
6. **`scripts/prove_content_workbench.js`**：B29–B37（55 → 67）。

## 验证

| 项 | 结果 |
|---|---|
| `prove_content_workbench` | **67/0**（B29 长标题两行、B29b 不劈「9 篇」、B30/B30b 封面内容与外链、B31 真出图 2400×1022、B32/B32b 不覆盖与 `--force`、B33/B34 首图进正文且不重复、B35/B36 纯文字稿自补图/有图不加、B37 三条入口） |
| `prove_box_pack_list` | 24/24（补清单前是 22/24，B1a/B1c 红——`shared/wechat_pipeline.js→wechat_cover` 死簇） |
| `gate --all` | 65/65（38.7s） |
| `moon test` | 460/460 |
| `eval_wechat --all` | PASS |
| `harness_audit` / `check_harness` | 47/0 / 128/0 |
| 真稿《草稿箱堆了 9 篇，5 篇是裸稿》 | `article.html` 的 `<img>` **0→1**；`handoff` → `review_fresh true / images_inlined 1 / title_len 16 / digest 46 字 / cover_ok true / 67 KB / chars 103` |
| 真稿《改了 78 轮界面》 | 重跑 `design` 后 `cover-01.png` 仍只有 1 处引用（不重复插） |
| 北极星（`north_star.js --json`） | `ready_this_week 1 / published_this_week 0 / ready_now 11 / need_you 9`（未变） |
| `wx.js doctor` | 仍 `errcode 40164`、`can_draft false` |

## 坑

1. `publish_readiness` 判「有图」查的是 `article.html` 里的 `<img>`，不是 `cards/` 目录里有几个文件——图存进 cards 从没进正文，就是「一篇裸稿」。
2. 往 `draft.md` 里插首图引用会改 sha1，把自己刚过的审稿结论作废（`review.draft_sha1`）；首图因此只能进 `article.html`。
3. 按字宽硬切标题会劈开数量词（「9 / 篇是裸稿」）；断行必须落在标点后，且逗号句号优先于空格。
4. flex 排版在超长标题时会把页脚顶进标题下沿（目测第一版「北极星还是 0」就是）；固定版心 + 绝对定位更稳。
5. 新增 `hosts/shared/*.js` 必须同步 `pack-box.sh`，否则 `prove_box_pack_list` B1a 会报死 require——这道门是第 44 轮为「用户手里机器 Cannot find module」立的。
6. 三条 design 入口（CLI / 主进程 / 运行时）是同一句逻辑抄三份，改一处不改另外两处，人只在其中一个界面上看得到效果；B37 钉住这条。

## 产物

- `hosts/shared/wechat_cover.js`（新）
- `hosts/shared/wechat_pipeline.js`（`ensureLeadImage` + `renderHtml` 首图）
- `scripts/wx.js`（`design` 走 ensureLeadImage、`cover --auto`）
- `hosts/desktop/main.js`、`hosts/shared/host_ffi.js`（design 入口对齐）
- `scripts/pack-box.sh`、`scripts/prove_content_workbench.js`
- 真稿首图：`data/wechat-mp/articles/20261213-草稿箱堆了-9-篇-5-篇是裸稿/cards/cover-01.png`（2400×1022）

## 未完成

- 白名单仍不通：`need_you` 9、`published_this_week` 0，两篇箱外稿还在 `design`。
- 封面只做了「标题 + 体裁 + 日期」一种版式；正文里需要「结构图/对照图」时仍然靠 `wx.js card` 或人手做。
- 手动接力（出包 → 粘 → 发表 → `track`）仍没人真走过一次。
- `manual_line` 只在 CLI 板，未上 GUI 条子。
- `guessType` 含「跑」判 `doc` 未修。

## 下一轮建议

1. 白名单通了 → `wx.js cover --file cards/cover-01.png` + `wx.js publish`，把本周新稿推进草稿箱（9→10）；`need_you` 应该从 9 变 10。
2. 白名单没通 → 让人真走一遍接力包（两篇任选其一），把「粘贴会不会散表」这条假设换成一条真读数。
3. 首图版式第二步：按 `kind` 分出 2–3 种版式（复盘 / 实测 / 拆解），避免每篇文章封面长得一样。
