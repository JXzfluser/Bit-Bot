#!/usr/bin/env bash
# Gate: a machine that stays on does its job on time, and another machine can
# approve what it asks for (B-1 补 + B-6).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# 工具链只认版本够的那一份（D-022）；这里没有 moon 也能跑，只是别把旧版顶到最前。
. "$ROOT/scripts/moon_env.sh"
bitbot_use_moon_soft || true
node scripts/prove_box_routine_sweep.js
