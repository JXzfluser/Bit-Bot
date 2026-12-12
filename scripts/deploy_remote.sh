#!/usr/bin/env bash
# 把一台已经初始化好的服务器更新到「当前分支」——只做三件事：
#   1) 远端 ff-only 拉代码（不 reset、不 --force，拉不动就停）；
#   2) 重启 systemd 单元，等它真的起来；
#   3) 让 deploy_check 从外面验收一遍。
#
# 默认**只打印命令**，加 --run 才真的通过 ssh 执行 —— 部署这种事不该被顺手跑掉。
#
#   ./scripts/deploy_remote.sh --host me@1.2.3.4 --dir /opt/bitbot
#   ./scripts/deploy_remote.sh --host me@1.2.3.4 --dir /opt/bitbot --url https://bot.example.com --token … --run
set -euo pipefail

HOST=""
DIR="/opt/bitbot"
BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"
URL=""
TOKEN="${BITBOT_RUNTIME_TOKEN:-}"
SERVICE="bitbot-runtime"
RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --dir) DIR="${2:-}"; shift 2 ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --url) URL="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --service) SERVICE="${2:-}"; shift 2 ;;
    --run) RUN=1; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "不认识的参数：$1" >&2; exit 2 ;;
  esac
done

if [[ -z "$HOST" ]]; then
  echo "缺 --host（形如 me@1.2.3.4）。加 -h 看用法。" >&2
  exit 2
fi

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
step() { printf '  $ %s\n' "$*"; }
ssh_run() {
  local cmd="$1"
  step "ssh $HOST '$cmd'"
  if [[ "$RUN" == "1" ]]; then
    ssh -o BatchMode=yes "$HOST" "$cmd"
  fi
}

say "0. 本地预检"
step "git status --porcelain（未提交的改动不会被打包上去，先确认它们是你不要的）"
git status --porcelain | grep -v 'COLLAB-RULES' | head -10 || true
step "目标分支：$BRANCH"

say "1. 远端环境（Node 18+ / moon / 仓库）"
ssh_run "command -v node && node -v && command -v git"
ssh_run "test -d '$DIR/.git' && echo 'repo ok' || echo 'repo missing'"
ssh_run "ls '$DIR/moon.mod' >/dev/null && echo 'checkout ok'"
ssh_run "PATH=\$HOME/.moon/bin:\$PATH command -v moon || echo 'moon 不在 PATH（内核跑不起来）'"

say "2. 拉代码（ff-only，拉不动就停）"
ssh_run "cd '$DIR' && git fetch --all --prune && git checkout '$BRANCH' && git pull --ff-only origin '$BRANCH'"

say "3. 服务器本机自检（文件/内核/凭证/数据根）"
ssh_run "cd '$DIR' && PATH=\$HOME/.moon/bin:\$PATH BITBOT_RUNTIME_TOKEN=\$(sudo sed -n 's/^BITBOT_RUNTIME_TOKEN=//p' /etc/bitbot/runtime.env) node scripts/runtime_doctor.js"

say "4. 重启并确认真的起来了"
ssh_run "sudo systemctl restart '$SERVICE' && sleep 2 && systemctl is-active '$SERVICE'"
ssh_run "cd '$DIR' && curl -sS --max-time 5 http://127.0.0.1:18768/healthz"

say "5. 从外面验收（网络面：TLS / 令牌 / 数据面 / SSE）"
if [[ -n "$URL" ]]; then
  step "node scripts/deploy_check.js --target '$URL' --token …"
  if [[ "$RUN" == "1" && -n "$TOKEN" ]]; then
    node scripts/deploy_check.js --target "$URL" --token "$TOKEN"
  fi
else
  echo "  （没给 --url，跳过。服务器上跑完再来：node scripts/deploy_check.js --target https://你的域名 --token …）"
fi

say "回滚"
echo "  代码：ssh $HOST 'cd $DIR && git checkout <上一个 commit> && sudo systemctl restart $SERVICE'"
echo "  数据：改之前先 tar 一份 $DIR/data —— 代码能回滚，写坏的数据不能。"

if [[ "$RUN" != "1" ]]; then
  echo
  echo "上面全是**打印**，什么都没执行。确认无误后加 --run 再来一遍。"
fi
