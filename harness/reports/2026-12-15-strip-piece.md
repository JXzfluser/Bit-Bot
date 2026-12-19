# 第 88 轮 · 条子认得出「哪一篇」

- 上一轮完成情况：第 87 轮产线冻结已收口（`51df3576` + `34c61fc1`），`gate --all` 66/66，队列仍是 8 篇待发、`published_this_week` 仍是 0。
- 当前最大阻塞：北极星分子还靠人在后台点那一下，而界面把「先发这一篇」说得像命令、却没说清是哪一篇。
- 本轮目标：把条子补成「认得出对象 + 只留一个该做的动作」，真机验收并留证据。

## 1. 需求评审（用户价值 / 证据强度 / 成本 / 风险 / 可验证性）

真机 1440×851 群聊视图下，条子原本长这样：

```
[L2 · 人发一篇] 本周北极星卡在人发：先发这一篇
公众号后台 → 草稿箱 → 搜优先标题 → 核对 → 发表。
[ 复制正文 ]  [复制标题] [打开成稿] [我已在后台发表]
```

四个候选：

| 候选 | 用户价值 | 证据 | 成本 | 风险 | 可验证 |
| --- | --- | --- | --- | --- | --- |
| A 条子加作品卡（封面 + 标题 + 为什么是这篇） | 高：审批第一步是认得出对象 | 强：截图里没有标题、没有封面，标题只活在按钮后面 | 中（IPC + DOM + CSS） | 条子长高 | 强：DOM 读数 + 截图 |
| B 主键按通道切（box→复制标题 / local→复制正文） | 高：黑键不该指向走不通的动作 | 强：`mode=box` 时正文早在后台，复制没去处 | 低 | 与旧「主键=复制正文」注释冲突 | 强：用例 B77–B79 |
| C 条子外露 `channel_line` / `wip_line` | 中：口径更诚实 | 中：CLI 板已有，GUI 刻意不外露 | 低 | 用户对行数敏感 | 中 |
| D 给箱内 8 篇批量重出首图 | 中：后台缩略图好看 | 中：真实但被 40164 挡 | 中 | 改正文会作废门面 | 弱：要重推才生效 |

选 **A + B**：它们说的是同一件事——条子要让人「知道自己审批的是什么，以及此刻唯一该做的那一下」。C 与 D 记进 backlog。

## 2. 改动

| 文件 | 改动 |
| --- | --- |
| `hosts/shared/wechat_human_board.js` | `workbenchStripCopy` 增 `title / why / primary`；新增 `stripPrimaryOf(felt)`；**`article` 改以 `felt.handoff_id` 为准**（原来是 `pickWorkbenchArticle` 取 `need_you[0]`） |
| `hosts/desktop/index.html` | 条子加 `#wb-piece`（`#wb-thumb` + `#wb-piece-title` + `#wb-piece-why`）；`ensureWorkbenchThumb()` 按 id 缓存 data URL；主键位收成 `.wb-actions-main` 里两颗互斥键 |
| `hosts/desktop/ui_components.css` | `.wb-piece / .wb-thumb(96×41, object-fit:cover) / .wb-piece-title(12.5px/500) / .wb-piece-why(11.5px) / .wb-actions-main` |
| `hosts/desktop/preload.js` | `wx.cover(id)` |
| `hosts/desktop/main.js` | `bitbot:wx:cover`：只读 `cards/cover-01.png`，回 data URL，>4MB 拒 |
| `scripts/wx.js` | `cover --auto` 遇到已有 `publish.json.media_id` 的稿：只出图、不动正文，输出 `cover_in_body:false` + warn |
| `scripts/prove_content_workbench.js` | B77–B87（数据 5 条 + 静态 6 条）→ 124/0 |

## 3. 验证读数（真机，1440×851）

```json
{
  "headline": "本周北极星卡在人发：先发这一篇",
  "pieceTitle": "一张图看懂我们的 Agent 怎么跑完一件事",
  "pieceWhy": "1381 字 · 1 张表 · 1 张图 · 人味 92",
  "thumbVisible": true, "thumbNatural": "2400x1022", "thumbBox": "96x41",
  "primaryDataset": "title",
  "buttons": ["复制标题", "打开成稿", "我已在后台发表"],
  "stripHeight": 98
}
```

条高 74 → 98px；标题 12.5px/500 单行不截断（373px 宽），结论仍是唯一的 600 字重。

门禁：`prove_content_workbench` 124/0、`gate --all` 66/66（45.7s）、`moon test` 460/460、`eval_wechat --all` PASS（public 20/20、heldback 5/5）、`harness_audit` 47/0、`check_harness` 128/0。

## 4. 这轮踩到的两个坑（都留下了）

1. **两把选稿器各挑各的**：条子标题写的是《一张图看懂…》（`publishHandoff` 按厚度排第一），`打开成稿 / 复制正文 / 缩略图` 却指向 `need_you[0]` 那篇 182 字六步稿。加作品卡才把它照出来——人一直在审批 A、动手改 B。已统一到 `felt.handoff_id`（D-063）。
2. **`cover --auto` 会把已推箱的稿踢出待发名单**：它顺手把首图排进 `article.html`，正文明晚于 `publish.json.at` 2s，门面闸随即判「箱里那版缺件」——真跑把主推篇从 8 篇名单里挤出去，主推换成 1507 字那篇。已改成已推箱稿只出图不动正文；本轮那张误改的正文已还原（去掉插入的 `<p>`，mtime 复原到推箱那一刻），板回到 8 篇、主推回到 1381 字那篇。

## 5. 没做的

- 箱内 8 篇的首图与封面仍是 12-13 的旧版式：**要重推才生效**，而重推被 40164 挡（出口 IP 12-15 已是 `112.97.80.78`）。
- 「粘进公众号编辑器」仍无人验（表格会不会散、图会不会丢）。
- `channel_line / wip_line` 仍不外露在 GUI；`state.topic_id` 仍未写；3 篇「六步」同义稿未收敛。

## 6. 下一步建议

1. 人真发一篇 → 点「我已在后台发表」→ 回填阅读，把北极星分子从 0 推到 1（这是唯一还差的一步）。
2. 白名单通了之后按「先出图 → 再重推」批量给箱内 8 篇换封面，并把这条写成 `wx.js republish --all` 一条命令。
3. 条子若有空间，把「另有 N 篇已就绪」从 hover 提到可见的一行胶囊（仍不上侧栏）。