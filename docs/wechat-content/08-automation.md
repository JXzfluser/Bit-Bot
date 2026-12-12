# 公众号全链路自动化（08）

这条链路把「选题 → 审稿 → 发布 → 运营 → 跟踪 → 调整」做成一条**有闸口的状态机**，
不是一堆脚本。状态在 `<dataRoot>/wechat-mp/`，人读的镜像在 `docs/wechat-content/`。

## 一、七段与各自的闸口

| 段 | 谁产出 | 机器负责什么 | 过不去的后果 |
|---|---|---|---|
| 选题 | 情报侦察员的事实卡（`01-inbox`） | 给每个候选打「能不能写出一手证据」的分 | 没 `--evidence` 的题 `ready=false`，进不了 Brief |
| Brief | 选题策划师（`02-briefs`） | 建稿、绑题号 | 没有题号就是野稿，复盘时不算 |
| 稿 | 主笔（`03-drafts`） | 落稿即作废上一次审稿（按内容 hash） | 改一个字，旧的 OK 立刻失效 |
| 审稿 | 审校（`04-review`） | 6 条硬规则 + 4 条提醒，机器先筛一遍 | 有 blocker 就死，发布拿不到 payload |
| 排版 | 排版（`07-design`） | markdown → 内联样式 HTML（微信会剥 class） | 没 HTML 不发 |
| 发布 | 人点头 | 草稿 → 群发两步分离，群发必须 `--yes` | 没封面素材、没审稿一律拒 |
| 跟踪/复盘 | 数据复盘师（`06-analysis`） | 48h 四项指标判定 + 周复盘生成下一批约束 | 没数据就明说「数据不足」，不硬下结论 |

## 二、三种自动化程度（按你手上的权限）

1. **没有 AppID/Secret**：选题、写稿、审稿、排版、复盘全自动；发布返回
   `no_credentials` 干跑预览，不会伪造 `media_id`。
2. **有认证号 + IP 白名单**：`publish` 直接进草稿箱，人到后台点一下群发，或
   `publish --live --yes` 全自动（不可撤回，慎用）。
3. **只能登后台、没有接口**：内容与审稿照旧自动；发布用 `design` 产出的
   `article.html` 粘贴；数据用后台导出，`track --file` 回填。

## 三、命令

```bash
node scripts/wx.js doctor                     # 现在能干什么，缺什么
node scripts/wx.js topic add --title "…" --kind 实测 --evidence <可回链>
node scripts/wx.js topic list                 # 按「能不能写」排序
node scripts/wx.js new --title "…" --kind 实测 --topic t1
node scripts/wx.js draft --id <id> --file draft.md
node scripts/wx.js review --id <id>           # 退出码 2 = 有 blocker
node scripts/wx.js design --id <id>           # 产出 article.html + meta.json
node scripts/wx.js cover --id <id> --file cover.png
node scripts/wx.js publish --id <id>          # 只进草稿箱
node scripts/wx.js publish --id <id> --live --yes
node scripts/wx.js track --id <id> --read 312 --share 9 --comment 3 --followers 2
node scripts/wx.js eval --id <id>             # 48h 四项达标情况
node scripts/wx.js report --from 2026-12-01 --to 2026-12-07
node scripts/wx_import_plan.js --plan docs/wechat-content/2026-12-content-plan.md
```

## 四、凭证

写进 `hosts/desktop/.env.local`（已被 gitignore）：

```
BITBOT_WX_MP_APPID=wx…
BITBOT_WX_MP_SECRET=…
# 可选：只干跑
BITBOT_WX_MP_DRY_RUN=1
```

三个必须知道的事实：

- 草稿/发布接口只对**认证**的公众号开放；未认证订阅号会返回 `48001`。
- 调用方出口 IP 必须在「设置与开发 → 基本配置 → IP 白名单」里，否则 `40164`。
- 草稿必须带封面 `thumb_media_id`，只能来自素材库（`cover` 命令就是干这个）。

## 五、审稿规则（机器先筛，人再拍板）

硬拦（blocker）：标题诱导词、标题 >32 字、正文 <600 字、前三段全是长段、
没有表格且清单不足 4 条、文末没有 A/B 选择题、绝对化用语。

提醒（warn）：标题 25–32 字会被截断、标题看不出结果、数字没有「数据来源」
或就近 `[src:…]`、写了「未实测」却没交代边界、没有摘要。

这些规则都可解释，报的是 code + 人话，不是「不合格」三个字。

## 六、明确不做

- 不做自动洗稿 / 搬运，选题必须有可回链证据。
- 不伪造热榜数据；热度只作排序参考，不作为选题依据。
- 不自动回复留言、不自动群发：发布这一步永远要人落最后一下。
- 不把「推荐 95.8%」解释成内容被认可——复盘只写数据说了什么。
