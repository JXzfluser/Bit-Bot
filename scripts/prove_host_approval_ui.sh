#!/usr/bin/env bash
# AU1–AU7. Live Electron approval card, then WP SoT must still be green.
# Missing toolchain fails closed. This does not close AR-15 and does not promote P0-3 to I.
set -euo pipefail
cd "$(dirname "$0")/.."
export ELECTRON_DISABLE_SANDBOX=1
# 工具链只认版本够的那一份（D-022）；这里没有 moon 也能跑，只是别把旧版顶到最前。
. . "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/moon_env.sh"
bitbot_use_moon_soft || true
export MOONBIT_NEW_NATIVE=0
if command -v xvfb-run >/dev/null 2>&1; then
  exec xvfb-run -a node scripts/prove_host_approval_ui.mjs
fi
exec node scripts/prove_host_approval_ui.mjs
