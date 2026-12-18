# Glossary

Domain language for Bit Bot content / WeChat Host. Architecture vocabulary lives in the `codebase-design` skill (module, interface, depth, seam, adapter, leverage, locality).

## Content lanes

| Term | Meaning |
| --- | --- |
| **machine_ready** | 本机可推箱：`design`/`publish` + 当前审稿匹配 draft sha1 + 有 HTML，且未标撤箱。不等于「人该去发表」。 |
| **human_draft_box** | 微信草稿箱仍有稿、等人点发表（`isInDraftBoxForHuman`）。statusBoard 的 `need_you`。 |
| **待发（口语）** | 禁止单独使用。说话时必须带前缀：本机可推箱 / 草稿箱等人。 |
| **felt_loop** | 可感生产力环：`feltLoopView` 输出的 L1→L2→L3。多稿在箱时只推一篇主 CTA，其余标 `noise_line`。 |
| **L1** | 看见板 / 机器推进：能读 board，尚未到「人该发」。 |
| **L2** | 人发一篇：`human_draft_box≥1` 且有 `copy_title`；产品只催这一篇。 |
| **L3** | 价值回填：本周已发或有阅读样本（`track`）。 |

## Honesty

| Term | Meaning |
| --- | --- |
| **deleted_from_draft_box** | 本地 `publish.json` 标记：微信侧草稿已删；仍可保留 `media_id` 历史。board / north_star 不得再催发表。 |
| **markDeletedFromDraftBox** | 在 `draftDelete` 成功后由 pipeline 打标的动作（幂等）。 |

## Modules (Host)

| Module | Interface (caller learns) |
| --- | --- |
| `wechat_readiness` | `isReadyRecord` / `inspectArticle` → machine_ready + issue |
| `wechat_human_board` | `feltLoopView` / `humanBoardView` / `boardSafeRow` → 人话、L1–L3、无 media_id |
| `wechat_review` | `reviewContent` / `humannessScore` / `scoreTopic` → 纯审稿 |
| `wechat_pipeline` | 阶段编排 + WeChat adapter；再导出 review / board |
| `content_workbench` | `pickLiveContentRoom`；board 助手再导出 human_board |
