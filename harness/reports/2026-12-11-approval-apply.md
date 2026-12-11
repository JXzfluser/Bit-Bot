# 2026-12-11 审批执行：CTA 补丁 + 选题入池 + 进草稿箱尝试

## 批准

用户对“关闭公众号 dry-run 并验证凭证，继续把这篇推进真草稿箱；批准 3 条选题入池和 CTA 补丁”回复「是」。本轮按两项都批准执行。

范围：

1. 关闭 `data/desktop/connections.json` 的 `dry_run`；
2. 尝试上传封面、进公众号草稿箱；
3. 应用产品 CTA A./B. 补丁，并补产品侧单测；
4. 3 条已批准选题入池。

没有做 `--live` 群发，没有改正式 Skill，没有立新稿。

## 执行结果

### 1. dry-run 关闭

`data/desktop/connections.json`：

- 执行前：`dry_run: true`
- 执行后：`dry_run: false`
- 备份：`/tmp/connections.json.bak-20261211-211008`

凭证实际在 `data/desktop/connection-secrets.json`，`wx.js doctor` 只检查环境变量，所以显示“未配置”；能力探测能走到微信并返回 `40164`，说明 AppID/Secret 已从连接表读到。

### 2. 封面与草稿箱：被 IP 白名单拦住

```bash
node scripts/wx.js cover \
  --id "20261204-Agent-接手周报后-我每周省下-90-分钟" \
  --file "data/wechat-mp/articles/20261204-Agent-接手周报后-我每周省下-90-分钟/cards/cover-1796398384382.png"
```

返回：

```json
{
  "ok": false,
  "code": 40164,
  "errcode": 40164,
  "errmsg": "invalid ip 113.80.15.229 ipv6 ::ffff:113.80.15.229, not in whitelist"
}
```

结论：不是 dry-run，也不是缺凭证；是公众号后台 IP 白名单没放行当前出口 IP。没有伪造 `thumb_media_id`，也没有继续 publish。

### 3. CTA A./B. 补丁

- 备份：`/tmp/wechat_pipeline.js.bak-20261211-210953`
- `hosts/shared/wechat_pipeline.js`：只把 `CTA_PATTERNS` 替换为审批包里的 `proposed_line`。
- `scripts/prove_wechat_pipeline.js`：新增 `W-17b`，验证 A./B. 成对出现的真实文末能过 CTA 闸。
- `scripts/approval_pack.js`：预演里 `current_line === proposed_line` 时状态改为 `already_applied`，避免补丁已应用后审批包仍显示 `ready_to_apply`。

第一次 `W-17b` 写错：把 A./B. 替换在正文中段，而 CTA 闸只看最后 320 字，测试失败。改为在文末追加后通过。这次失败如实保留在记录里。

### 4. 选题入池

3 条全部入池，`topics_total` 从 0 → 3：

| ID | 标题 | 类型 | 分数 |
| --- | --- | --- | ---: |
| `tmxj076ng` | 我的 Bot 卡在 0 条选题：内容自动化最缺的不是模型 | 实测 | 5 |
| `tmxj076lu` | 两次回滚后，我为什么还留着这版 Skill | 判断复盘 | 4 |
| `tmxj076mo` | 124 个方法的运行时，为什么我把 UI 做成薄壳 | 结果拆解 | 4 |

只入池，没有立稿、没有写文章。

## 验证

- `prove_wechat_pipeline`：`PASS=84 FAIL=0`（新增 W-17b 后）
- `cta_patch_probe`：真实草稿 9/9、合成正反例 8/8，`ok=true`
- `eval_wechat --all`：公开 20/20、封存 5/5，`EVAL PASS`
- `moon test`：460/460
- `gate --all`：`OK 34/34`
- `harness_audit`：`PASS=47 FAIL=0`
- `check_harness`：`PASS=128 FAIL=0`

## 北极星与目标

- `ready_now=1`、`ready_this_week=1`、`published_this_week=0`
- 选题池：3 条
- 目标 `g-mxg8khlk-68m9`：`blocked`，`turns_used=3`
- 新卡点：`113.80.15.229` 不在公众号 IP 白名单，token 取不到，封面/草稿都发不出。

## 回滚

- 连接配置：用 `/tmp/connections.json.bak-20261211-211008` 覆盖 `data/desktop/connections.json`
- CTA 补丁：用 `/tmp/wechat_pipeline.js.bak-20261211-210953` 覆盖 `hosts/shared/wechat_pipeline.js`
- 选题：删除 `data/wechat-mp/topics.json`（执行前文件不存在）

## 下一步

1. 在公众号后台「设置与开发 → 基本配置 → IP 白名单」加入 `113.80.15.229`；
2. 重跑 `wx.js cover` 上传封面，再 `wx.js publish` 进草稿箱；
3. 进草稿箱后由人预览，确认后才考虑 `--live --yes`。
