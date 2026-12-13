# 第 59 轮：证据不许手填（`close --auto-evidence`）

## 为什么这轮做它

关单闸（D-029）只读四件硬东西：门禁绿、commit 真存在、改动在边界内、三项必查有结果。
问题是**这四样一直是人手写进 JSON 的**：门禁数可以抄上一次的，改动清单可以只留好看的。
我这几轮自己就是这么贴的（`/tmp/ev-44.json`、`/tmp/ev-46.json` 都是我手写的）。
只要证据能手填，「只有门禁能关单」就还差一层——差的正是它最想防的那件事。

## 做了什么

`node scripts/issue_loop.js close <n> --auto-evidence [--commit <sha>]`

1. **现跑** `gate --all`、`eval_wechat --all`、`harness_audit`、`check_harness`（继承当前环境，含 `MOON_HOME`）；
2. 数字从输出里**解析**：`OK 64/64` → pass 64 / fail 0；`FAIL 60/64` → pass 60 / **fail 4**；解析不出就留空 → 闸会拒（不猜成绿）；
3. `changed` 从 `git show --name-only <commit>` 读，不从人嘴里读；
4. `commit` 默认 HEAD，可 `--commit` 指定；
5. 证据里记下 `auto.commands`（跑过哪四条命令）—— 复核的人能看见跑的是什么；
6. 结果照旧走同一把闸：不合格 `rc=2`、只评论、**不调 `gh issue close`**；
7. 施工单模板的「收尾」也改成 `--auto-evidence`，巡检落单时教的就是诚实那条路；手填 `--evidence` 保留作兜底。

## 验证

- `prove_issue_loop` 61 → **71/0**：
  - P33 / P33b / P33c：`OK 64/64`→0 红、`FAIL 60/64`→4 红、乱码→`null`（不猜）；
  - P34：`EVAL PASS` / `PASS=47 FAIL=0` 解析，没结论给空串；
  - P35 / P35b：自动证据四样齐、`auto.commands` 四条；
  - P36 / P36b：mock 命令全绿 → 真调 `gh issue close --reason completed`；
  - P37 / P37b：mock 门禁红 → `rc=2`、点名 `gate_red`、**没调 close**。
- `gate --all` **64/64**、`eval_wechat` PASS、`harness_audit` 47/0、`check_harness` 128/0。
- 真跑一次：本轮的 #47 不写任何证据 JSON，直接 `close 47 --auto-evidence`（输出见日志）。

## 边界

- 它只保证「数字来自真实命令输出 + 改动来自 commit」，**不保证门禁本身够严**（那是评测的事）；
- 命令可用 `BITBOT_GATE_CMD` 等环境变量替换——这是给测试用的缝，生产别拿它绕过（绕过等于改证据来源，属于自己骗自己）；
- 仍然**不自动关单**：`close` 是人/Bot 明确调的那一下，巡检（`drain`）依旧只接单。
