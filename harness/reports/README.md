# H2 评测报告

`eval_generate.js` 每次运行写一份 `YYYY-MM-DD-h2.1.md`，记录：

- 基线与候选的总分、门禁通过率、人味均分
- 每条 brief 的每次 run、blockers、warns、数字漂移
- 候选保留/回滚决定，以及正式 Skill 的 sha1 是否变化

报告入库作为证据；运行时还会写 `h2-last-run.json` 机器快照，不入库。
