#!/usr/bin/env bash
# AC — K-1/K-3 gate: the agent context survives the process.
#
# The kernel is spawned per turn, so an in-process context dies with the
# process. This gate proves the context CROSSES that boundary: a fact planted
# in one turn is present in the next turn's provider payload, and a DIFFERENT
# Bot's slot does not see it.
#
# It is NOT a model-quality promotion: the provider is a local stub that only
# checks whether the fact is PRESENT. What it proves is the context crosses
# the process boundary — not that the model reasons well about it.
#
# Usage:
#   bash scripts/prove_agent_context.sh
#   BITBOT_KERNEL_BUILD=debug bash scripts/prove_agent_context.sh   # faster
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# 工具链只认版本够的那一份（D-022）；旧版会把新语法报成 trait 错误。
. "$ROOT/scripts/moon_env.sh"
bitbot_use_moon || exit 2

PROFILE="${BITBOT_KERNEL_BUILD:-release}"
FLAGS=()
if [[ "$PROFILE" == "release" ]]; then FLAGS+=(--release); fi

echo "== AC0 build the kernel (profile=$PROFILE) =="
# BITBOT_KERNEL_BUILD!=release 时 FLAGS 是空数组，set -u + bash 3.2 下会 unbound。
# 并发/半截缓存下 moon 偶尔报假错（见 scripts/lib/moon_build_locked.sh）：
# 同一棵树上重跑就过。真编译错三次都错，所以这里只是摘掉竞态。
source "$ROOT/scripts/lib/moon_build_locked.sh"
if ! moon_build_locked /tmp/ac_build.log --target native ${FLAGS[@]+"${FLAGS[@]}"}; then
  echo "FAIL AC0 — kernel build failed"; tail -20 /tmp/ac_build.log; exit 1
fi
BIN_DIR="$ROOT/_build/native/$PROFILE/build/cmd/desktop_turn"
BIN=""
for c in "$BIN_DIR/desktop_turn" "$BIN_DIR/desktop_turn.exe"; do
  [[ -x "$c" ]] && BIN="$c" && break
done
if [[ -z "$BIN" ]]; then
  echo "FAIL AC0 — kernel binary missing under $BIN_DIR"; exit 1
fi
export BITBOT_KERNEL_BIN="$BIN"
echo "ok AC0 — kernel built: ${BIN#$ROOT/}"

echo "== AC1..AC4 the context crosses the process boundary =="
node "$ROOT/scripts/prove_agent_context.js"
rc=$?
if [ $rc -ne 0 ]; then
  echo "FAIL AC — the agent context did not survive the process"
  exit 1
fi

echo
echo "== AC summary: the agent context survives the turn boundary =="
exit 0
