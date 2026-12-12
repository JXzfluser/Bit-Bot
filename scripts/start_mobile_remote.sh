#!/usr/bin/env bash
# start_mobile_remote.sh — 一条命令把「手机浏览器远程指挥」的公网入口开起来。
#
# 只做三件事：确认桌面入站活着、起 cloudflared、把带口令的链接写出来。
# 不做的事：不生成第二套服务、不改 /v1/turn 的鉴权、不把 token 打到公网页面。
#
# 优先用固定域名（data/desktop/cloudflared/config.yml 存在时）：
#   bitbot.ai-bot.cc  →  http://127.0.0.1:18765
# 没配固定域名才退回 Cloudflare 临时隧道。
#
# 用法：
#   bash scripts/start_mobile_remote.sh
#   BITBOT_MOBILE_HOSTNAME=bitbot.ai-bot.cc bash scripts/start_mobile_remote.sh
#   BITBOT_MOBILE_REMOTE_PORT=18765 bash scripts/start_mobile_remote.sh
#
# 产物（都在 data/ 下，不进 git）：
#   data/desktop/mobile-remote-url.txt   完整链接（含 #t= 口令）
#   data/routines/webhooks/cn-inbound/public-url.txt  裸公网地址
#   data/routines/webhooks/cn-inbound/tunnel.log      cloudflared 日志
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${BITBOT_MOBILE_REMOTE_PORT:-18765}"
OUT="$ROOT/data/routines/webhooks/cn-inbound"
URL_FILE="$ROOT/data/desktop/mobile-remote-url.txt"
LOG="$OUT/tunnel.log"
PIDFILE="$OUT/tunnel.pid"
NAMED_CONFIG="$ROOT/data/desktop/cloudflared/config.yml"
NAMED_HOST="${BITBOT_MOBILE_HOSTNAME:-bitbot.ai-bot.cc}"
mkdir -p "$OUT" "$ROOT/data/desktop"

if ! curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  echo "桌面入站没在 :$PORT 上。先启桌面：" >&2
  echo "  cd $ROOT && PATH=\"\$HOME/.moon/bin:\$PATH\" BITBOT_BRIDGE=1 bash scripts/start-desktop.sh" >&2
  exit 1
fi

CF="${BITBOT_CLOUDFLARED:-}"
if [[ -z "$CF" ]]; then
  if command -v cloudflared >/dev/null 2>&1; then
    CF="$(command -v cloudflared)"
  elif [[ -x "$ROOT/data/desktop/tools/cloudflared" ]]; then
    CF="$ROOT/data/desktop/tools/cloudflared"
  elif [[ -x "$ROOT/tools/cloudflared" ]]; then
    CF="$ROOT/tools/cloudflared"
  else
    echo "没找到 cloudflared。装一个或设置 BITBOT_CLOUDFLARED 指向二进制。" >&2
    exit 1
  fi
fi

# 固定域名优先。具名隧道不带临时地址，链接跨重启稳定。
if [[ -f "$NAMED_CONFIG" ]]; then
  if [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    :
  else
    "$CF" tunnel --config "$NAMED_CONFIG" run bitbot-desktop >"$LOG" 2>&1 &
    echo $! >"$PIDFILE"
  fi
  PUBLIC="https://${NAMED_HOST}"
  for _ in $(seq 1 20); do
    sleep 1
    if curl -fsS --max-time 4 "${PUBLIC}/health" >/dev/null 2>&1; then
      break
    fi
  done
  if ! curl -fsS --max-time 5 "${PUBLIC}/health" >/dev/null 2>&1; then
    echo "固定域名 ${PUBLIC} 还没通，看日志：$LOG" >&2
    tail -20 "$LOG" >&2 || true
    exit 1
  fi
else
  # 没配固定域名才用临时隧道；每次重开都会换地址。
  if [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    :
  else
    rm -f "$URL_FILE"
    "$CF" tunnel --url "http://127.0.0.1:${PORT}" --no-autoupdate >"$LOG" 2>&1 &
    echo $! >"$PIDFILE"
  fi
  PUBLIC=""
  for _ in $(seq 1 40); do
    sleep 1
    PUBLIC="$(grep -oE 'https://[a-zA-Z0-9.-]+\.trycloudflare\.com' "$LOG" | head -1 || true)"
    [[ -n "$PUBLIC" ]] && break
  done
  if [[ -z "$PUBLIC" ]]; then
    echo "隧道没给出公网地址，看日志：$LOG" >&2
    tail -20 "$LOG" >&2 || true
    exit 1
  fi
fi

TOKEN="$(tr -d '\n' < "$ROOT/data/host/turn-token")"
LINK="${PUBLIC}/m#t=${TOKEN}"
printf '%s\n' "$LINK" >"$URL_FILE"
printf '%s\n' "$PUBLIC" >"$OUT/public-url.txt"
chmod 600 "$URL_FILE" 2>/dev/null || true

echo "手机遥控入口："
echo "  $LINK"
echo
echo "二维码入口页："
echo "  $ROOT/data/desktop/mobile-remote.html"
echo
if [[ -f "$NAMED_CONFIG" ]]; then
  echo "固定域名：${PUBLIC}（具名隧道 bitbot-desktop）"
else
  echo "注意：这是 Cloudflare 临时隧道，隧道进程关掉链接就失效；重启会换地址。"
fi
