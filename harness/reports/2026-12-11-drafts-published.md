# 2026-12-11 发布闭环：两篇真实稿进公众号草稿箱

## 本轮目标

用户要求「规划好继续推进」。按上一轮的约束理论判断，当前瓶颈是“草稿箱/发布”，不是继续堆 H3 或评测。因此本轮只做一件事：解除公众号 IP 白名单，把已审稿、已排版的两篇真实稿推进草稿箱。

没有做 `--live` 群发，没有改正式 Skill，没有开第三篇。

## 执行结果

### 1. IP 白名单已解除

旧路径「设置与开发 → 开发接口管理」只显示迁移通知。按微信文档改走：

1. `mp.weixin.qq.com` 扫码登录；
2. 打开「微信开发者平台」；
3. 开发者平台单独扫码登录；
4. 「我的业务 → 公众号 → 基础信息 → 开发密钥 → API IP 白名单」；
5. 原有 `103.121.208.98` 后追加 `113.80.15.229`；
6. 管理员微信扫码授权保存。

保存后页面显示：

```text
API IP白名单
103.121.208.98, 113.80.15.229
```

`wx.js doctor` 从 `40164` 恢复为：

```json
{
  "dry_run": false,
  "level": "token",
  "can_draft": true,
  "can_publish": true
}
```

### 2. 第一篇：Agent 接手周报后，我每周省下 90 分钟

- 封面：`cards/cover-1796398384382.png`
- `thumb_media_id`：`q2WemHPXgiZ-XthM2xoHSDIfmhSyUXh-HntLTYup0snQdlfiMqj9it81W--wiSJm`
- 草稿 `media_id`：`q2WemHPXgiZ-XthM2xoHSDDLWpL9BOGfMye_315veedJapsYlkHpSugtZUoex2u1`
- `state.stage`：`publish`
- 历史记录新增“草稿已进公众号草稿箱”

### 3. 第二篇：2 次回滚后，我为什么还留着这版 Skill

- 封面：以第一篇封面为版式参考生成，`cards/cover-02.png`，1330×1773
- `thumb_media_id`：`q2WemHPXgiZ-XthM2xoHSDrt1hULkI-G2G_8-4vAyyxUx3FXro6isowJEoiGjCN-`
- 草稿 `media_id`：`q2WemHPXgiZ-XthM2xoHSPJAfK-3v9BQuNcwD1oGwGrE3eFNfk6PjxFBjpK879rv`
- `state.stage`：`publish`

### 4. 浏览器侧核对

公众号后台「草稿箱 → 文章」显示 2 篇：

```text
2 次回滚后，我为什么还留着这版 Skill     更新于 21:34
Agent 接手周报后，我每周省下 90 分钟     更新于 21:33
```

这不是 API 返回值自证，而是在真实后台列表里看到了两篇。

### 5. 目标与北极星

目标 `g-mxg8khlk-68m9`「本周交付 1 篇能发的稿」已满足成功标准“草稿箱里有一篇排好版、审稿通过、有封面的稿”，用 `goal_store.step` 标记 `done`，turns_used 4/12，并写入两篇草稿的 `media_id` 证据。

`north_star --write` 后：

- `ready_now=2`
- `ready_this_week=2`
- `created_this_week=1`
- `published_this_week=0`
- `topics_total=3`
- `blocked goals=0`

### 6. 顺手修掉一个误报

`wx.js doctor` 原来只读环境变量，连接表已配凭证时仍显示“appid/secret 未配置”。本轮只改 `scripts/wx.js`：doctor 先看环境变量，再看连接表是否存在 AppID+Secret，最后才看能力探测；不回显 Secret。修复后输出：

```text
appid: 连接表已配置
secret: 连接表已配置
```

`prove_wechat_pipeline` 保持 84/0。

## 验证

- `node scripts/eval_wechat.js --all`：公开 20/20、封存 5/5
- `node scripts/harness_audit.js`：47/0
- `node scripts/check_harness.js`：128/0
- `node scripts/prove_wechat_pipeline.js`：84/0
- `PATH="$HOME/.moon/bin:$PATH" moon test`：460/460
- `PATH="$HOME/.moon/bin:$PATH" node scripts/gate.js --all`：34/34
- `node scripts/wx.js doctor`：`level=token`、`can_draft=true`
- 公众号后台草稿箱：2 篇可见
- `node scripts/north_star.js --write`：`ready_now=2`、`blocked goals=0`
- `data/goals/goals.json`：目标 `done`，turns_used=4

## 判断

- 这轮第一次把“真实稿 → 草稿箱”打通；北极星从“待发”推进到“人只审批”的前一步。
- `ready_now=2` 与之前“WIP=1”的规划冲突。现在两篇都已到草稿箱，正确做法是先发一篇、留一篇缓冲，不再立第三篇，直到有一篇发出并回填阅读数据。
- `published_this_week=0` 仍是真的：草稿不等于群发。没有用户明确批准，不能跑 `--live`。
- IP 白名单是外部配置，不属于产品代码；把路径写进事实库，避免下次再走旧入口。

## 未完成

- 人审两篇草稿，决定先发哪篇。
- 批准后 `--live` 群发，并回填阅读/分享/涨粉/留言。
- 第三篇选题 `tmxj076ng` 尚未立稿；等 WIP 降到 1 再开。
- 第二篇封面是生成图，发布前需人眼确认标题没有错字、没有被裁切。

## 下一轮建议

1. 先让用户在两篇草稿里选一篇发布；发布后 48 小时回填数据。
2. 若用户不发布，不立新稿，先把第二篇封面和摘要做人眼校对。
3. 只有 WIP 降到 1 且阅读数据回填后，才从 `tmxj076ng` 开第三篇。
