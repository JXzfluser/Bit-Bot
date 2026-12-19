#!/usr/bin/env bash
# Print MachineKind list (desktop + ios + android) via MoonBit ListMachines.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# 工具链只认版本够的那一份（D-022）；旧版会把新语法报成 trait 错误。
. "$ROOT/scripts/moon_env.sh"
bitbot_use_moon || exit 2
TARGET="${BITBOT_MOON_TARGET:-native}"
FOCUS="${1:-all}"

if ! command -v moon >/dev/null 2>&1; then
  echo "error: moon not found on PATH" >&2
  exit 1
fi

echo "[host_mobile_stub] focus=${FOCUS} target=${TARGET}"
JSON="$(cd "$ROOT" && moon run cmd/desktop_turn --target "$TARGET" -- "ListMachines")"
echo "$JSON"

# Extract kinds without requiring jq
KINDS="$(printf '%s\n' "$JSON" | tr ',' '\n' | sed -n 's/.*"kind":"\([^"]*\)".*/\1/p' | sort -u | tr '\n' ' ')"
echo "[host_mobile_stub] kinds: ${KINDS}"

case "$FOCUS" in
  all)
    echo "$JSON" | grep -q '"kind":"desktop"'
    echo "$JSON" | grep -q '"kind":"ios"'
    echo "$JSON" | grep -q '"kind":"android"'
    echo "[host_mobile_stub] ok: desktop+ios+android present"
    ;;
  ios)
    echo "$JSON" | grep -q '"kind":"ios"'
    echo "[host_mobile_stub] ok: ios present"
    ;;
  android)
    echo "$JSON" | grep -q '"kind":"android"'
    echo "[host_mobile_stub] ok: android present"
    ;;
  desktop)
    echo "$JSON" | grep -q '"kind":"desktop"'
    echo "[host_mobile_stub] ok: desktop present"
    ;;
  *)
    echo "usage: $0 [all|desktop|ios|android]" >&2
    exit 2
    ;;
esac
