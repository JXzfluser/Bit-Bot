#!/usr/bin/env bash
# 只发布 site/ 到 Cloudflare Pages 项目 bitbot-charter。
# 域名只允许 ai-bot.cc 与 www.ai-bot.cc。
# bitbot.ai-bot.cc 是运行时转发，本脚本拒绝接管它。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if [[ "${1:-}" == *bitbot.ai-bot.cc* ]]; then
  echo "拒绝：bitbot.ai-bot.cc 是运行时转发，不由公开站接管。" >&2
  exit 2
fi

node "$ROOT/scripts/prove_public_site.js"

cd "$ROOT/site"

echo "上传目录：site/    项目：bitbot-charter"
npx --yes wrangler pages deploy . --project-name bitbot-charter --commit-dirty=true

npx --yes wrangler pages domain add ai-bot.cc --project-name bitbot-charter
npx --yes wrangler pages domain add www.ai-bot.cc --project-name bitbot-charter

echo "章程站已提交。未改 bitbot.ai-bot.cc。"
