#!/usr/bin/env bash
# 起 Bit Bot 运行时（无 Electron，服务端形态）。
#
# 与 scripts/start-desktop.sh 的分工：
#   - 这条只起「宿主」：数据层 + HTTP 面 + 内核（懒加载），不开口子、不要图形栈；
#   - 桌面壳是它的客户端，不是它的前提。
#
# 用法：
#   BITBOT_RUNTIME_TOKEN=$(openssl rand -hex 32) bash scripts/start-runtime.sh
#   BITBOT_RUNTIME_TOKEN=... BITBOT_RUNTIME_PORT=18768 bash scripts/start-runtime.sh
#   BITBOT_RUNTIME_NO_WAIT=1 bash scripts/start-runtime.sh     # CI：不判活
#
# 凭证来源（按优先级）：
#   1. 已经 export 的环境变量；
#   2. BITBOT_ENV_LOCAL 指向的文件；
#   3. hosts/desktop/.env.local（产品里「设置 → 凭证」写的就是这份）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# 工具链只认版本够的那一份（D-022）；这里没有 moon 也能跑，只是别把旧版顶到最前。
. "$ROOT/scripts/moon_env.sh"
bitbot_use_moon_soft || true

PORT="${BITBOT_RUNTIME_PORT:-18768}"
HOST="${BITBOT_RUNTIME_HOST:-127.0.0.1}"
ENV_FILE="${BITBOT_ENV_LOCAL:-$ROOT/hosts/desktop/.env.local}"

if [[ -z "${BITBOT_RUNTIME_TOKEN:-}" ]]; then
  echo "error: BITBOT_RUNTIME_TOKEN 未设置 —— 没有 token 的运行时会把每一句指令都当自己人。" >&2
  echo "      生成一把：export BITBOT_RUNTIME_TOKEN=\$(openssl rand -hex 32)" >&2
  exit 2
fi

if [[ -f "${ENV_FILE}" ]]; then
  echo "[runtime] 载入凭证：${ENV_FILE}"
  set -a
  # shellcheck disable=SC1090
  . "${ENV_FILE}"
  set +a
else
  echo "[runtime] 没有 ${ENV_FILE}，只用当前环境变量"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "error: node not found（需要 Node 22+）" >&2
  exit 1
fi

# 数据根必须在 checkout 内：内核 cwd = dirname(DATA_ROOT)，要靠它找到 moon.mod。
DATA_ROOT="${BITBOT_DATA_ROOT:-$ROOT/data}"
case "$DATA_ROOT" in
  "$ROOT"/*) : ;;
  *)
    echo "error: BITBOT_DATA_ROOT=$DATA_ROOT 不在 $ROOT 内 —— 内核会找不到 moon.mod。" >&2
    echo "       要把数据盘挂到 $ROOT/data，而不是把数据根指到外面。" >&2
    exit 2
    ;;
esac
export BITBOT_DATA_ROOT="$DATA_ROOT"

echo "[runtime] start  host=$HOST port=$PORT data=$DATA_ROOT"

node hosts/shared/runtime_server.js &
PID=$!
trap 'kill -TERM "$PID" 2>/dev/null || true' INT TERM

if [[ "${BITBOT_RUNTIME_NO_WAIT:-0}" != "1" ]]; then
  # 进程活着 ≠ 起来好了：真打一次 /healthz，读到 schema=1 才算。
  ok=0
  for _ in $(seq 1 40); do
    if curl -fsS --noproxy '*' --max-time 2 "http://${HOST}:${PORT}/healthz" 2>/dev/null | grep -q '"schema":1'; then
      ok=1
      break
    fi
    sleep 0.25
  done
  if [[ "$ok" != "1" ]]; then
    echo "[runtime] 判活失败：/healthz 没有返回 schema=1（进程 pid=${PID}）" >&2
    kill -KILL "$PID" 2>/dev/null || true
    exit 1
  fi
  echo "[runtime] ready: http://${HOST}:${PORT}/healthz"
fi

wait "$PID"
