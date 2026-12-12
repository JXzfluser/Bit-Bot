#!/usr/bin/env bash
# 共用：把 `moon build` / `moon test` 从「谁先跑」里摘出去。
#
# 撞见过的假红（2026-12-06，G-134 里 4 条门一起红）：
#   Error: Failed to solve package relationship
#   Caused by: Cannot find import 'bitbot/bitbot/core' in bitbot/bitbot@0.1.0
# 同一棵树上紧接着重跑就 `Finished`。根因是 MoonBit 的模块解析 / `_build`
# 缓存里留了半截状态（另一条门、另一份 node 侧构建、或 app 侧同时在写同一份
# module 元数据），不是代码错。拿这种瞬时状态判门「红」，等于让门的结论取决于
# 别的进程什么时候在跑。
#
# 所以：同一个 module 只允许一个 moon 进程进来（mkdir 互斥），失败最多重试 3 次。
# 真编译/真测试错三次都错 —— 重试不掩盖任何真问题，只摘掉竞态。
#
# 用法：
#   source scripts/lib/moon_build_locked.sh
#   moon_build_locked /tmp/xx_build.log --target native --release || exit 1
#   moon_test_locked  /tmp/xx_test.log  -p runtime        || exit 1

_moon_locked_run() { # $1=build|test  $2=日志文件  其余=参数
  local what="$1" log="$2"; shift 2
  local lock="${TMPDIR:-/tmp}/bitbot-moon-build.lock"
  local waited=0
  while ! mkdir "$lock" 2>/dev/null; do
    sleep 0.5
    waited=$((waited + 1))
    # 上一个持有者崩了会留下空锁：等满 2 分钟就自己往前走，别把整轮挂死。
    if [ "$waited" -gt 240 ]; then break; fi
  done
  local attempt=1 rc=1
  while :; do
    if moon "$what" "$@" >"$log" 2>&1; then rc=0; break; fi
    rc=1
    if [ "$attempt" -ge 3 ]; then break; fi
    attempt=$((attempt + 1))
    sleep 2
  done
  rmdir "$lock" 2>/dev/null || true
  if [ "$rc" -ne 0 ]; then tail -20 "$log" >&2; fi
  return "$rc"
}

moon_build_locked() { local log="$1"; shift; _moon_locked_run build "$log" "$@"; }
moon_test_locked()  { local log="$1"; shift; _moon_locked_run test  "$log" "$@"; }
