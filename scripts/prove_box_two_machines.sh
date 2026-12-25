#!/usr/bin/env bash
# Gate: a packed Box really answers a signed turn from another machine (B-1).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# 工具链只认版本够的那一份（D-022）；这里没有 moon 也能跑，只是别把旧版顶到最前。
. "$ROOT/scripts/moon_env.sh"
bitbot_use_moon_soft || true
node scripts/prove_box_two_machines.js
