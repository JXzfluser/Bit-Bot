#!/usr/bin/env bash
# Live Desktop/cmd product path: default chat enters AgentLoop::run.
# Not an I promotion. AR-15 stays open. A1–A8 staying green is not MVP.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# 工具链只认版本够的那一份（D-022）。
. "$ROOT/scripts/moon_env.sh"
bitbot_use_moon_soft || true
export MOONBIT_NEW_NATIVE=0

node "$ROOT/scripts/prove_agent_loop_product_wire.js"

bitbot_use_moon || { echo "FAIL moon=absent-or-too-old; cannot re-run runtime regression"; exit 1; }
MOON="$BITBOT_MOON_BIN"
# moon 的模块解析偶尔在并发/半截缓存下报假错（见 scripts/lib/moon_build_locked.sh）。
source "$ROOT/scripts/lib/moon_build_locked.sh"
moon_test_locked /tmp/wp_moon_test_runtime.log -p runtime
moon_test_locked /tmp/wp_moon_test_wbtest.log cmd/desktop_turn/agent_loop_product_wbtest.mbt
echo "prove_agent_loop_product_wire done"
