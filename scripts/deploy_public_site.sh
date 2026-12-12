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

echo "上传目录：site/    项目：bitbot-charter"
npx --yes wrangler pages deploy "$ROOT/site" \
  --project-name bitbot-charter \
  --branch main \
  --commit-dirty=true

# 这版 wrangler 没有 pages domain add；用登录态调 Pages 域名接口。
python3 - <<'PY'
import json, re, urllib.request
from pathlib import Path

cfg = Path.home().joinpath("Library/Preferences/.wrangler/config/default.toml").read_text()
m = re.search(r'oauth_token\s*=\s*"([^"]+)"', cfg)
if not m:
    raise SystemExit("找不到 wrangler oauth_token，先跑 wrangler login")
token = m.group(1)
account = "d271dfd0cff1ca6344ef9414a4ff70ef"
base = f"https://api.cloudflare.com/client/v4/accounts/{account}/pages/projects/bitbot-charter/domains"

def post(name: str) -> None:
    req = urllib.request.Request(
        base,
        data=json.dumps({"name": name}).encode(),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as res:
            body = json.loads(res.read().decode())
    except urllib.error.HTTPError as e:
        body = json.loads(e.read().decode())
        # 已绑定不算失败
        errs = body.get("errors") or []
        if any("already" in str(err).lower() or err.get("code") in (8000015, 8000016) for err in errs if isinstance(err, dict)):
            print(f"域名已存在：{name}")
            return
        raise SystemExit(f"绑定失败 {name}: {body}")
    if not body.get("success"):
        errs = body.get("errors") or []
        if any("already" in str(err).lower() for err in errs):
            print(f"域名已存在：{name}")
            return
        raise SystemExit(f"绑定失败 {name}: {body}")
    print(f"已绑定：{name}")

for host in ("ai-bot.cc", "www.ai-bot.cc"):
    post(host)
print("章程站已提交。未改 bitbot.ai-bot.cc。")
PY
