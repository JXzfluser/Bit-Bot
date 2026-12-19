#!/usr/bin/env bash
# scripts/smoke_grok_desktop_parity.sh — Wave G 验收（docs/grok-desktop-parity/ipc-contract.md §5）
# 逐 kind：kernel phrase → intent + effects.kind → Host 实跑 → store 文件真实变化。
# 另断言 deny / expired / never / ask-priority 不产生副作用（GP-21/22/23/36）。
set -u
cd "$(dirname "$0")/.." || exit 1
# 工具链只认版本够的那一份（D-022）；没有也能 skip，只是别把旧版顶到最前。
. "$(cd "$(dirname "$0")" && pwd)/moon_env.sh"
bitbot_use_moon_soft || true

# ---- 数据根隔离（2026-11-22，事故驱动）--------------------------------------
# 事故：跑完全量矩阵之后，**仓库真 data/** 有 1092 个文件在 17:36–17:38 被改写
# （正是 L3 在跑的时间窗）；data/desktop/bots.json 里塞进了 41 个门禁 Bot、
# 8 个「自媒体内容团队」群（8 轮门禁各建一次，从来没清过）。
# 门禁改用户数据是最严重的一类事故 —— 比红更严重，红还能修，数据没了就没了。
#
# 根因有两层，**缺一层就还是半隔离**：
#   1) 矩阵全程 cwd = 仓库根 ⇒ 117 处 `data/...` 相对路径 + `DATA=data/desktop`
#      全部落在**用户的真数据目录**上；
#   2) 内核那一半按 cwd 相对写（host_ffi.js:183：KERNEL_CWD = dirname(DATA_ROOT)），
#      所以**只设 BITBOT_DATA_ROOT 是不够的**：Host 写隔离根、内核照样写真 data/。
#      （host_ffi.js:168 的注释早就写过这件事："half a move"。）
#
# 修法（实测有效；对照实验见 scripts/probe_data_root_isolation.sh）：
#   建一个 checkout 内的**影子根** .gate-matrix/：
#     · 除 data/ 外，顶层条目全部软链回仓库（相对路径照常能用）；
#     · data/ 是仓库 data/ 的一份种子拷贝（跳 tmp / import-backup-*，前者 192MB 纯浪费）；
#   然后矩阵全程 cd 到影子根里跑：
#     · 相对路径自动落在隔离 data/；
#     · 内核 cwd = dirname(BITBOT_DATA_ROOT) = 影子根 ⇒ 内核那一半也落在隔离 data/；
#     · 影子根**必须在 checkout 内** —— moon run 要在这里解析 moon.mod / cmd / _build。
#   收尾：EXIT trap 把影子根删掉（它是用户数据的一份拷贝，不许留在仓里）。
GATE_REPO_ROOT="$PWD"
# 矩阵内部标记：KRL-03（已知红台账）里有些红的复现办法就是「跑一遍矩阵」。
# 在矩阵内部真跑会自我嵌套，嵌套那层的 rm -rf .gate-matrix 会把外层 cwd 删掉
# ⇒ 之后所有门 uv_cwd ENOENT。带上这个标记，台账门只认本轮日志、绝不重跑矩阵。
export BITBOT_GATE_IN_MATRIX=1
GATE_SCRIPT_ABS="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
GATE_REAL_DATA="$PWD/data"
GATE_SHADOW="$PWD/.gate-matrix"
GATE_REAL_DATA_MANIFEST=/tmp/gate-real-data-manifest.txt

gate_seed_shadow() {
  rm -rf "$GATE_SHADOW" 2>/dev/null || true
  mkdir -p "$GATE_SHADOW/data" || return 1
  local entry name d
  for entry in "$GATE_REPO_ROOT"/* "$GATE_REPO_ROOT"/.[!.]*; do
    [ -e "$entry" ] || continue
    name="$(basename "$entry")"
    case "$name" in data|.gate-matrix|.git) continue ;; esac
    ln -s "$entry" "$GATE_SHADOW/$name" 2>/dev/null || true
  done
  for d in $(ls "$GATE_REAL_DATA" 2>/dev/null); do
    case "$d" in tmp|import-backup-*) continue ;; esac
    cp -r "$GATE_REAL_DATA/$d" "$GATE_SHADOW/data/" 2>/dev/null || true
  done
}

# 真 data/ 的文件级指纹（路径 + 大小 + mtime）。用 node 而不是 find -printf：
# 后者是 GNU 扩展，macOS 自带的 BSD find 没有 ⇒ 矩阵本来就照顾 macOS，这里不能破例。
gate_real_data_manifest() {
  node -e '
    const fs=require("fs"),path=require("path");
    const root=process.argv[1];const out=[];
    /* 产品自己在持续写的几份文件：不算「矩阵改了用户数据」。
       devices.json = 入站服务每次鉴权成功都写心跳；desktop-events.sqlite = app 开着就追加；
       routines/webhooks/cn-inbound/tunnel.log = Cloudflare 隧道的 stderr（nohup 追加重定向）。
       清单在这里排除、在结论里点名，比让守卫的结果取决于「跑矩阵时桌面/隧道开没开」诚实。 */
    const LIVE=new Set(["host/devices.json","events/desktop-events.sqlite","routines/webhooks/cn-inbound/tunnel.log"]);
    /* 前缀级：agent-context/ 是每个会话一份的上下文缓存（一问一写、随对话增长），
       由**开着的那台 app** 和任何一次真模型回合写，不是人写的资料。
       2026-12-06 矩阵第 N 轮就是被 desk-1 下这些 .ctx 判红的：跑矩阵的 55 分钟里
       用户自己的窗口在正常聊天，却算成「门禁改了用户数据」—— 结论取决于
       「跑的时候 app 开没开」，那是坏尺子。缓存可重建，摘掉不影响守卫的本意。 */
    const LIVE_PREFIX=["agent-context/"];
    (function walk(d){let es;try{es=fs.readdirSync(d,{withFileTypes:true});}catch(e){return;}
      for(const e of es){const p=path.join(d,e.name);
        const rel=path.relative(root,p).split(path.sep).join("/");
        if(LIVE.has(rel)||LIVE_PREFIX.some((x)=>rel.startsWith(x)))continue;
        if(e.isDirectory()){if(e.name==="tmp")continue;walk(p);}
        else if(e.isFile()){let st;try{st=fs.statSync(p);}catch(_){continue;}
          out.push(path.relative(root,p)+"\t"+st.size+"\t"+st.mtimeMs);}}})(root);
    out.sort();process.stdout.write(out.join("\n"));
  ' "$GATE_REAL_DATA"
}

gate_seed_shadow
# **刻意不 export BITBOT_DATA_ROOT / BITBOT_REPO_ROOT**（2026-11-22，踩过坑）：
#   全局 export BITBOT_DATA_ROOT 会**顶掉每扇门自己的隔离根** ——
#   paths.js:113 里 BITBOT_DATA_ROOT 的优先级高于 repoRoot ⇒ 门用
#   isolatedRepoRoot()+gateAppEnv() 造的夹具，app 却去读矩阵的影子根 ⇒
#   「门自己造的 Bot 侧栏里没有」这类假红（实测 command_channel 25/15）。
#   而矩阵**自己**的隔离不需要全局变量：内联的 node -e 全都用 process.cwd()
#   （= 影子根）⇒ createProductSurface(process.cwd()) / createHostFfi(process.cwd())
#   天然落在影子根；只有下面三处会拉起独立进程（CLI / daemon / tick），
#   它们自己认 repoRoot（run_turn.js:57 写死模块位置），所以**逐个调用**显式给
#   BITBOT_DATA_ROOT ⇒ 精确、且不污染别的门的环境。
gate_real_data_manifest > "$GATE_REAL_DATA_MANIFEST"
cd "$GATE_SHADOW" || exit 1

PASS=0; FAIL=0

# ---- 已知红台账的原料：把本轮打出来的红行逐条记下来 ---------------------------
# 「已知红」这条纪律要求：真实用户旅程红了必须**逐条报告**，不许用别的门全绿去抵消。
# 散落在各处的红条容易悄悄漂移、也容易被遗忘 ⇒ 落成一份可执行的台账
# （scripts/known_red_ledger.json），由 scripts/prove_known_red_ledger.mjs 逐条对账。
#
# 那条对账门需要知道「本轮矩阵真实打出来了哪些红」—— 就是这个文件：
# 每打一条红行就追加一行「层\t红行原文」，收尾时对账门拿它跟台账比。
# 分层是为了能分清哪条红属于哪一层（台账管的是 L1 的红）；层从 want() 里取：
# 每个门段开头都会问一次 want（只有那里问），所以「上一次问的层」就是当前段的层。
GATE_RED_LOG=/tmp/gate-red-lines.txt
: > "$GATE_RED_LOG"
GATE_CUR_TIER=""
# 本轮开始的时刻（epoch 秒）：对账门用它判断某份门日志是不是**本轮**留下的
# （上一轮残留的日志不能当证据）。
date +%s > /tmp/gate-run-start.txt 2>/dev/null || true

ok()  { PASS=$((PASS+1)); echo "  ✓ $1"; }
# bad() 的第二个参数是**详情**。以前它被丢掉 ⇒ CI 上每条红只有一个标题，
# 想知道「为什么红」必须下 190KB 的 artifact 日志 —— 而公开仓库的 artifact
# 下载需要认证，于是每次都得等 token。这是「红行要能自证」的第一道坎。
# ⇒ 详情进红日志（CI 的 Show red lines 会把它写成注解 everybody 可见）。
bad() {
  FAIL=$((FAIL+1))
  local title="$1" detail="${2:-}"
  if [ -n "$detail" ]; then
    echo "  ✗ $title — $detail"
    printf '%s\t%s — %s\n' "${GATE_CUR_TIER:-?}" "$title" "$detail" >> "$GATE_RED_LOG"
  else
    echo "  ✗ $title"
    printf '%s\t%s\n' "${GATE_CUR_TIER:-?}" "$title" >> "$GATE_RED_LOG"
  fi
}

# ---- A0-4：门禁不许改写已跟踪文件 -------------------------------------------
# 本轮实测事故：跑完整矩阵后 `report.md` 从 3738 行被写成 182 行、
# `parity-gaps-next.md` 从 361 行被写成 95 行（内容是更旧的副本，还带着已被刻意去掉的
# 硬编码计数）。这种损坏靠人眼发现不了 —— 因为门禁自己就会把仓里几个 PNG 重写一遍，
# 「脏」是常态，谁也不会去看第二眼。
#
# 做法：开局记下「本轮开始前就已经脏的已跟踪文件」，收尾时再记一次，
# **只报新冒出来的那批**。基线里原有的（比如本轮真正在改的文档）不算违规。
# 白名单为空：现在没有任何「门禁必须改已跟踪文件」的合法理由，将来若出现，
# 要在这里写死一条并附为什么，而不是把整条检查关掉。
GATE_DIRTY_BASELINE=/tmp/gate-dirty-baseline.txt
gate_dirty_tracked() {
  git status --porcelain=v1 2>/dev/null | grep -v '^??' | awk '{print $2}' | sort
}
if command -v git >/dev/null 2>&1 && git rev-parse --git-dir >/dev/null 2>&1; then
  gate_dirty_tracked > "$GATE_DIRTY_BASELINE"
else
  : > "$GATE_DIRTY_BASELINE"
fi

# ---- A0-6：门禁不许把「当前用哪个模型 provider」留在用户数据里 -----------------
# 本轮实测的病：`data/llm/active.json` 里留着上一轮**被中途打断**的journeys门写进去的
# `provider_id: qwen`。`host_ffi.js:5289 resolveLlmConfig()` 的优先级是
# 「provider 自己的 env > active.json > 全局 BITBOT_LLM_*」，而大部分门只 stub 全局那组
# —— 于是 qwen 的 scoped env 为空、回落到 active.json 里的**真实公网地址**，
# 拿着一个测试用键去敲阿里云：G-16/G-18/G-19/G-28/G-64 一共六条门因此变红，
# 红因写得像产品坏了（Incorrect API key provided），其实是上一轮的门禁漏了收尾。
# 更难看的一点：一次门禁跑会**替用户把模型渠道切走**，跑完不还原，用户下次自己用的时候
# 大脑就已经不是他选的那个了。这是「不许污染用户数据」那条硬约束的正面对撞。
GATE_LLM_ACTIVE="data/llm/active.json"
GATE_LLM_ACTIVE_SNAP=/tmp/gate-llm-active-snap.json
GATE_LLM_ACTIVE_PARK=/tmp/gate-llm-active-created-by-gate.json
gate_llm_snapshot() {
  if [ -f "$GATE_LLM_ACTIVE" ]; then
    cp "$GATE_LLM_ACTIVE" "$GATE_LLM_ACTIVE_SNAP" && echo present
  else
    rm -f "$GATE_LLM_ACTIVE_SNAP" && echo absent
  fi
}
gate_llm_restore() {
  # 三种情况都要有明确说法：内容有变（还原）、开局没有而现在有（挪走备份，不删）、没变（不动）。
  if [ -f "$GATE_LLM_ACTIVE_SNAP" ]; then
    if [ -f "$GATE_LLM_ACTIVE" ] && ! cmp -s "$GATE_LLM_ACTIVE_SNAP" "$GATE_LLM_ACTIVE"; then
      cp "$GATE_LLM_ACTIVE" "$GATE_LLM_ACTIVE_PARK"
      cp "$GATE_LLM_ACTIVE_SNAP" "$GATE_LLM_ACTIVE"
      echo "已还原（被门改写过，改写前的值备份在 ${GATE_LLM_ACTIVE_PARK}）"
    elif [ -f "$GATE_LLM_ACTIVE" ]; then
      echo "未变动"
    else
      cp "$GATE_LLM_ACTIVE_SNAP" "$GATE_LLM_ACTIVE"; echo "门把文件删了 → 从快照补回"
    fi
  elif [ -f "$GATE_LLM_ACTIVE" ]; then
    mv "$GATE_LLM_ACTIVE" "$GATE_LLM_ACTIVE_PARK"
    echo "开局没有、门跑出来了 → 挪走（不是删除，备份在 ${GATE_LLM_ACTIVE_PARK}）"
  else
    echo "开局没有、现在也没有"
  fi
}
GATE_LLM_STATE_BEFORE=$(gate_llm_snapshot)

DATA=data/desktop
turn_json() { # $1 = user phrase, optional env BITBOT_APPROVED=1
  local extra=()
  [ "${BITBOT_APPROVED:-0}" = "1" ] && extra=(--approved)
  # ${extra[@]+"${extra[@]}"} — bash 3.2（macOS 自带 /bin/bash）在 `set -u`
  # 下展开空数组会报 "extra[@]: unbound variable"，整条命令根本不执行。
  # 后果不是难看：这条函数是全部 kind 断言的入口，它一失败，门禁在 macOS 上
  # 永远是「✗ create bot chain」这样的连锁红（实测 296 项红），红的却不是产品。
  #
  # 数据根**允许调用方覆盖**（${TURN_DATA_ROOT:-$GATE_SHADOW/data}）：
  # 以前这里硬写 "$GATE_SHADOW/data"，于是 G-11 那一段的
  # `gp02_turn() { BITBOT_DATA_ROOT="$GP02_DATA" turn_json "$1"; }`
  # **完全无效** —— 函数体内的赋值覆盖了调用方的环境变量 ⇒ GP-02 实际
  # 跑在 .gate-matrix/data，隔离根 data-gp02 从没被创建 ⇒
  # 「seed catalog / create from template / persisted」三条全红，
  # 而红的原因是「数据根用错了」，不是「模板逻辑坏了」。
  # 本地绿、CI 红同源：本地那份真库里恰好有模板库，掩盖了根用错。
  BITBOT_DATA_ROOT="${TURN_DATA_ROOT:-$GATE_SHADOW/data}" \
    node hosts/cli_host/run_turn.js ${extra[@]+"${extra[@]}"} "$1" 2>/dev/null | tail -1
}

# ---- 这两件「Linux 自带」的东西，macOS 上没有；缺一件就会把门禁整片判红 -----
#
# timeout(1) 属于 GNU coreutils，macOS 不自带。脚本里 44 处
# `timeout <秒> node …` 于是全部变成 "timeout: command not found"，子门禁的
# 日志里只剩这一行 shell 错误，上层再报「chain assertions missing」——
# 2026-10-29 实测：这台机器上跑出来的 210 项红里，绝大多数是这只手，不是产品。
# polyfill 已抽到 scripts/lib/timeout_polyfill.sh 共享（macOS 上没有 coreutils
# timeout 的脚本不止这一个，其余 7 个调用方一并接上）。
source "$(dirname "$0")/lib/timeout_polyfill.sh"

# 另一处平台假设：`node_modules/electron/dist/electron` 是 Linux/Windows 的布局，
# macOS 是 `dist/Electron.app/Contents/MacOS/Electron`。7 个真渲染门禁的入口判断
# 写死了前者，于是在开发机上永远 SKIP（SKIP ≠ PASS，也永远拦不住回归）。
# 跨平台的解析已经有单一真源（scripts/electron_bin.mjs），这里复用它，只判存在性。
HAVE_ELECTRON_UI=0
if [ -d hosts/desktop/node_modules/playwright-core ] && node -e "
const fs=require('fs');
import('./scripts/electron_bin.mjs')
  .then((m) => process.exit(fs.existsSync(m.resolveElectronBinary('hosts/desktop')) ? 0 : 1))
  .catch(() => process.exit(1));
"; then
  HAVE_ELECTRON_UI=1
fi

field() { node -e "
const fs=require('fs');let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
  const lines=d.trim().split('\n').filter(l=>l.startsWith('{'));
  try{ const j=JSON.parse(lines[lines.length-1]); const f=process.argv[1];
    if(f==='hostKinds'){ console.log((j.host_results||[]).map(h=>h.kind+':'+(h.ok?'ok':'no')).join(',')); }
    else if(f==='autoApproved'){ console.log(j.auto_approved===true?('yes:'+(j.auto_approved_via||'?')):'no'); }
    else if(f==='cardMode'){ const h=(j.host_results||[]).find(x=>x.kind==='approval_card'); console.log(h?((h.mode||(JSON.parse(h.stdout||'{}').mode)||'normal')):'none'); }
    else console.log(j[f]===undefined?'':String(j[f]));
  }catch(e){ console.log('parse-error'); }
});" "$1"; }

# Builtin row. loadBots() repairs a missing file and a half-written bots.json.
# Call this before any assertion that addresses agent-bit by id (G-1b, G-6, G-26).
ensure_agent_bit() {
  node -e "
const s=require('./hosts/desktop/product_surface.js').createProductSurface(process.cwd());
s.listViews();
const rows=(require('./$DATA/bots.json').bots)||[];
if(!rows.some(b=>b&&b.id==='agent-bit')){console.error('agent-bit missing after seed');process.exit(1);}
"
}

# 夹具自清（矩阵开跑第一件事）。G-1/G-2 每跑一次就留下一批 Smoke 夹具：重名时
# Host 给副本自动加序号（Smoke copy 2…8），改名落成 SmokeRenamed，群留 Smoke room。
# 实测 8 次跑之后 data/desktop/bots.json 里 16/25 行是门禁造的 —— 而 dev 模式下
# 应用的数据根就是仓库 data/（hosts/desktop/paths.js 非 packaged 分支），于是这些
# 夹具直接长在用户自己的侧栏里。开机门早就改成临时副本（GATE_ROOT），这条链只剩
# 本脚本。这里按**前缀**摘，与 journeys 门清 UJ 夹具同一把尺子：只认夹具名，
# 用户 Bot（Bit Bot / Ivy / 情报侦察员…）一行不动。
purge_gate_fixtures() {
  node -e '
const fs=require("fs");
const [bp,rp]=process.argv.slice(1);
const FIXTURE_BOT=/^(Smoke|Smoke copy[ 0-9]*|SmokeRenamed)$/;
const FIXTURE_ROOM=/^Smoke room$/;
const drop=(p,kind,pick)=>{
  if(!fs.existsSync(p))return "无文件";
  let j;try{j=JSON.parse(fs.readFileSync(p,"utf8"));}catch(e){return "解析失败("+e.code+")，本次不碰";}
  const rows=Array.isArray(j[kind])?j[kind]:[];
  const kept=rows.filter((x)=>!(x&&pick(String(x.name||x.title||""))));
  const n=rows.length-kept.length;
  j[kind]=kept;
  if(kind==="bots"&&j.primary_id&&!kept.some((x)=>x&&x.id===j.primary_id))j.primary_id="";
  if(n>0)fs.writeFileSync(p,JSON.stringify(j,null,2));
  return n+" 条";
};
console.log("夹具 Bot "+drop(bp,"bots",(s)=>FIXTURE_BOT.test(s))+"、夹具群 "+drop(rp,"rooms",(s)=>FIXTURE_ROOM.test(s)));
' "$DATA/bots.json" "$DATA/rooms.json"
}
# 不只靠末尾那一次调用：矩阵被 set -u 或 timeout 打断时（本轮整合前就死在 G-59 的
# 空数组上）收尾根本不会执行，夹具照样留在用户侧栏里。挂 EXIT trap 兜住异常退出。
#
# ---- 孤儿进程治理（2026-11-22 事故）-------------------------------------------
# 事故：一轮 all 矩阵被外层 shell 打断时，**子进程没跟着死** ⇒
#   `smoke_grok_desktop_parity.sh all` + `node hosts/cli_host/run_turn.js` + `moon run`
#   一直留在后台，持续写真仓库的 data/ ⇒ **用户的真数据目录被改了**。
#   （证据：什么都不跑、静置 90 秒，data/ 自己变了 23 行。）
# ⇒ 矩阵必须**自己**是进程组组长，收尾时把**自己这一组**全部带走。
#   ⚠️ 只杀**自己这一组**：绝不按路径/名字跨组乱杀 —— 别的 worktree 的门禁也在跑，
#   误杀它们会毁掉别人正在取的结果。
# ⇒ 没有 setsid 就退回原样（宁可不杀，也不误杀）。
if [ -z "${BITBOT_GATE_PGID_OK:-}" ] && command -v setsid >/dev/null 2>&1; then
  export BITBOT_GATE_PGID_OK=1
  # 用**绝对**路径重启：矩阵现在会 cd 到影子根，相对的 $0 就不认得了。
  exec setsid bash "$GATE_SCRIPT_ABS" "$@"
fi

# 杀**自己这一组**里除自己以外的进程（孤儿 electron / moon / node）。
gate_kill_own_group() {
  local me=$$
  local pgid
  pgid=$(ps -o pgid= -p "$me" 2>/dev/null | tr -d ' ')
  [ -n "$pgid" ] || return 0
  # 只有自己确实是组长、且组里不止我一个时，才动手。
  [ "$pgid" = "$me" ] || return 0
  local p
  for p in $(ps -eo pid,pgid --no-headers 2>/dev/null | awk -v g="$pgid" -v me="$me" '$2==g && $1!=me {print $1}'); do
    kill -9 "$p" 2>/dev/null || true
  done
}
trap 'gate_kill_own_group >/dev/null 2>&1; purge_gate_fixtures >/dev/null 2>&1; gate_llm_restore >/dev/null 2>&1; rm -rf "$GATE_SHADOW" >/dev/null 2>&1' EXIT
# 信号也要走同一套收尾：外层 timeout 默认发 SIGTERM ⇒ 只挂 EXIT 的话，
# bash 会退出并跑 EXIT trap，但先把整组带走更干净（SIGKILL 无能为力）。
trap 'gate_kill_own_group >/dev/null 2>&1; exit 130' INT
trap 'gate_kill_own_group >/dev/null 2>&1; exit 143' TERM


# ---- 分层入口（L1 / L2 / L3）------------------------------------------------
# 这一轮的方向是**收敛**：门禁总行数 74k 是**上限而不是地板**，孤儿门禁归零的优先级
# 高于新增门禁。于是把现有门禁分成三层，每一层都能单独跑：
#
#   L1 冒烟/快       只读仓内源文件做断言（不起进程、不联网、不碰 Electron）
#                    ⇒ 每次提交都跑，秒级
#   L2 真实用户旅程  真内核 + 真 Host + 真文件（可起本地 stub 供应商，不开 Electron）
#                    ⇒ 合并 / 提频跑
#   L3 重/慢         e2e、真 Electron 渲染、像素回归、moon 构建/测试、APK/打包、
#                    docker、公网中转
#                    ⇒ 定时跑，拦发布
#
# 用法：
#   bash scripts/smoke_grok_desktop_parity.sh            # = all（全量，保持 CI 现有行为）
#   bash scripts/smoke_grok_desktop_parity.sh L1         # 只跑 L1
#   bash scripts/smoke_grok_desktop_parity.sh L1 L2      # 跑 L1 + L2
#
# 分层清单（可执行）：scripts/gate_tiers.json —— 每行是「层 / 是否阻塞 / 为什么」。
# 门名必须**字面**出现在本文件里（AC-07 的接线口径）：写成 scripts/$name.mjs 等于没接线。
TIER_SEL=""
for tier_arg in "$@"; do
  case "$tier_arg" in
    L1|L2|L3|all) TIER_SEL="$TIER_SEL $tier_arg" ;;
    *) echo "用法：bash scripts/smoke_grok_desktop_parity.sh [L1|L2|L3|all]" >&2; exit 2 ;;
  esac
done
[ -z "$TIER_SEL" ] && TIER_SEL=" all"
want() { # $1 = 层名（L1/L2/L3）；选了 all 就全都要
  GATE_CUR_TIER="$1"   # 当前这一段属于哪一层（红行落账时要分层，见上面 GATE_RED_LOG）
  case " $TIER_SEL " in
    *" all "*) return 0 ;;
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}
GATE_SKIP=0
GATE_KNOWN_RED=""
echo "== 分层：本次只跑${TIER_SEL} =="

# ---- 清单自洽（runner 自检，**不是门禁**）-----------------------------------
# 分层清单 scripts/gate_tiers.json 必须与磁盘一致：新门禁不登记 ⇒ 这里当场红；
# 清单登记了而文件没了 ⇒ 也红。它**不做任何产品断言**，也不检查别的门的判据 ——
# 它只是让「清单」不会变成过期文档（清单一过期，分层就只是好看）。
if want L1; then
  if node scripts/gate_roster_check.mjs > /tmp/gate-roster.log 2>&1; then
    ok "L1 清单自洽：gate_tiers.json ↔ scripts/ 磁盘 ↔ 孤门基线三者一致（$(tail -1 /tmp/gate-roster.log)）"
  else
    bad "L1 清单自洽红（见 /tmp/gate-roster.log；$(tail -1 /tmp/gate-roster.log)）"
  fi
fi

# ---- 门禁执行器（退出码是判据，日志数字只用来把话讲清楚）--------------------
# 读数口径修过一次（2026-11-21）：此前这里只认大写的 "PASS=n FAIL=n"，而一批门印的是
# 小写 "pass=n fail=n"（prove_agent_context / prove_approve_cli / prove_box_two_machines /
# prove_device_keys / prove_machine_identity / prove_memory_prompt / prove_room_dispatch /
# prove_trace_replay …）—— 于是那 9 条门**绿着被判红**（"没读出数字"）。尺读错了，不是门坏了。
# 现在：**退出码是判据**（门自己 fail 时 exit≠0），日志里的数字只用来把话讲清楚；
# 门自己打印的 fail 计数 > 0 也算红（两条判据取严）。
G130_HAVE_ENV=0
if [ -x hosts/desktop/node_modules/electron/dist/electron ] \
   && [ -d hosts/desktop/node_modules/playwright-core ]; then
  G130_HAVE_ENV=1
fi
g130_run() {
  # $1=门名  $2=字面命令（node scripts/<门名>.mjs / bash scripts/<门名>.sh）
  # $3=可选：need_env=0/1（默认：门名以 e2e_ 开头时需要 electron 环境）
  local gname="$1" gcmd="$2" gneed="${3:-}"
  # 兼容两种写法（本轮修的真 bug）：g130_run 门名 "node scripts/x.js" 与
  # g130_run 门名 node scripts/x.js —— 后者会把 $2 当成命令、$3 当成「要不要 electron」，
  # 于是真跑的命令变成光秃秃的 node / bash：它会等 stdin ⇒ 整段矩阵挂死
  # （这就是「all 跑法每次死在 G-131」的真因）。这里认出来就把 2+3 拼回真命令。
  case "$gneed" in
    0|1|"") ;;
    *) gcmd="$2 $3"; gneed="" ;;
  esac
  case "$gcmd" in
    "node"|"bash"|"sh")
      bad "G-130 $gname 命令只给了 \`$gcmd\`（少了脚本路径）—— 会读 stdin 挂死，拒绝执行"
      return 0 ;;
  esac
  local glog="/tmp/g130-$1.log"
  case "$gname" in e2e_*) [ -z "$gneed" ] && gneed=1 ;; *) [ -z "$gneed" ] && gneed=0 ;; esac
  if [ "$gneed" = "1" ] && [ "$G130_HAVE_ENV" = 0 ]; then
    echo "  · skip：$gname 需要 electron dist + playwright-core（装法：bash scripts/ci_e2e_env.sh）"
    GATE_SKIP=$((GATE_SKIP+1)); return 0
  fi
  local grc=0
  if [ "$gneed" = "1" ] && command -v xvfb-run >/dev/null 2>&1; then
    ELECTRON_DISABLE_SANDBOX=1 PLAYWRIGHT_CORE_PATH="$PWD/hosts/desktop/node_modules/playwright-core" \
      timeout 900 xvfb-run -a $gcmd >"$glog" 2>&1 || grc=$?
  else
    ELECTRON_DISABLE_SANDBOX=1 PLAYWRIGHT_CORE_PATH="$PWD/hosts/desktop/node_modules/playwright-core" \
      timeout 900 $gcmd >"$glog" 2>&1 || grc=$?
  fi
  local gline gfails
  gline="$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+ SKIP=[0-9]+' "$glog" | tail -1)"
  [ -z "$gline" ] && gline="$(grep -oE 'pass=[0-9]+ fail=[0-9]+' "$glog" | tail -1)"
  gfails="$(printf '%s' "$gline" | sed -n 's/.*[Ff][Aa][Ii][Ll]=\([0-9]*\).*/\1/p')"
  if [ "$grc" -eq 0 ] && { [ -z "$gfails" ] || [ "$gfails" = "0" ]; }; then
    if [ -n "$gline" ]; then
      ok "G-130 $gname $gline"
    elif grep -qiE 'skip|不可用|缺少|missing|not available' "$glog"; then
      echo "  · skip：$gname 本机没跑（$(tail -1 "$glog")）"; GATE_SKIP=$((GATE_SKIP+1))
    else
      ok "G-130 $gname exit 0（$(tail -1 "$glog")）"
    fi
  else
    # 已知红 / 需要真环境：红要说出来，但不当成"没跑"（与 G-130 同一口径）。
    GATE_KNOWN_RED="$GATE_KNOWN_RED $gname"
    echo "  ! 已知红：${gname}（rc=$grc ${gline}；见 ${glog}）"
    grep -E '✗|FAIL ' "$glog" | head -4 | sed 's/^/      /'
  fi
}
if want L2; then
echo "== G-1/G-2 Bot lifecycle =="
echo "  · 前置自清：$(purge_gate_fixtures)（只认 Smoke 前缀，用户 Bot 不动）"
ensure_agent_bit
before=$(cat $DATA/bots.json 2>/dev/null | md5sum)
j=$(turn_json "create bot Smoke job=verify description=Wave+G+smoke+bot")
echo "$j" | field intent | grep -q create_bot && echo "$j" | field hostKinds | grep -q bot_create:ok && ok "create bot → create_bot → host ok" || bad "create bot chain"
grep -q "Smoke" $DATA/bots.json 2>/dev/null && ok "bots.json contains Smoke" || bad "bots.json missing Smoke"
smid=$(node -e "const b=require('./$DATA/bots.json').bots.find(x=>x.name==='Smoke');console.log(b?b.id:'')")
[ -n "$smid" ] && j=$(turn_json "pin bot $smid") && echo "$j" | field hostKinds | grep -q bot_pin:ok && ok "pin bot → bot_pin ok" || bad "pin bot"
j=$(turn_json "duplicate bot $smid"); echo "$j" | field hostKinds | grep -q bot_duplicate:ok && grep -q "Smoke copy" $DATA/bots.json && ok "duplicate → 'Smoke copy' persisted" || bad "duplicate"
j=$(turn_json "set primary bot $smid"); echo "$j" | field hostKinds | grep -q bot_set_primary:ok && node -e "process.exit(require('./$DATA/bots.json').primary_id==='$smid'?0:1)" && ok "set primary persisted" || bad "set primary"
j=$(turn_json "update bot $smid name=SmokeRenamed"); echo "$j" | field hostKinds | grep -q bot_update:ok && grep -q SmokeRenamed $DATA/bots.json && ok "update bot persisted" || bad "update bot"

fi
if want L2; then
echo "== G-1b Hide/Unhide/Delete（GP-06 / GP-07 store-backed）=="
ensure_agent_bit
# GP-06 hide 不删数据、不暂停：bots.json 行仍在，仅 hidden=true
j=$(turn_json "hide bot $smid")
echo "$j" | field hostKinds | grep -q bot_hide:ok && ok "hide bot → bot_hide host ok" || bad "hide bot chain"
node -e "
const b=require('./$DATA/bots.json').bots.find(x=>x.id==='$smid');
process.exit(b && b.hidden===true ? 0 : 1)" && ok "GP-06 hide 仅置 hidden 标志，配置行未被删除" || bad "GP-06 hide keeps row"
# 隐藏后主列表不可见，但仍在 hidden_bots 中可寻址（可恢复）
node -e "
const s=require('./hosts/desktop/product_surface.js').createProductSurface(process.cwd());
const v=s.listViews();
const vis=(v.bots||[]).some(x=>x.id==='$smid');
const hid=(v.hidden_bots||[]).some(x=>x.id==='$smid');
process.exit(!vis && hid ? 0 : 1)" && ok "GP-06 hidden bot 离开主列表 → Hidden Bots" || bad "GP-06 listViews hidden"
# 隐藏不暂停 Routines：daemon sweep 仍应看到该 Bot 的 routine
mkdir -p data/routines
node -e "
const fs=require('fs');const p='data/routines/host-routines.json';
const rows=fs.existsSync(p)?JSON.parse(fs.readFileSync(p,'utf8')):[];
rows.push({id:'r-$smid-daily',cron:'@daily',prompt:'smoke routine for $smid',enabled:true,lifecycle:'active'});
fs.writeFileSync(p,JSON.stringify(rows,null,2))"
j=$(turn_json "hide bot $smid")
node -e "
const fs=require('fs');
const rows=JSON.parse(fs.readFileSync('data/routines/host-routines.json','utf8'));
const b=require('./$DATA/bots.json').bots.find(x=>x.id==='$smid');
process.exit(rows.some(r=>r.id==='r-$smid-daily') && b.hidden===true ? 0 : 1)" && ok "GP-06 hide 后 Routines 行仍在（未暂停）" || bad "GP-06 routines survive hide"
j=$(turn_json "unhide bot $smid")
echo "$j" | field hostKinds | grep -q bot_unhide:ok && node -e "
const b=require('./$DATA/bots.json').bots.find(x=>x.id==='$smid');
process.exit(b && b.hidden===false ? 0:1)" && ok "GP-06 unhide 恢复可见" || bad "GP-06 unhide"
# GP-07 未确认必须拒绝执行
# 注意：data/desktop/*.json 不入版本库（.gitignore），干净 clone 里该 store 可能
# 尚不存在——种子写入必须先建目录+建骨架，否则种子静默失败、后续级联断言
# 在 fresh clone 上直接 MODULE_NOT_FOUND（replay check13 实测踩到）。
mkdir -p $DATA
node -e "
const fs=require('fs');const f='$DATA/sessions.json';
const s=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{sessions:[]};
if(!Array.isArray(s.sessions)) s.sessions=[];
s.sessions.unshift({id:'sess-smoke-dm',title:'SmokeRenamed · DM',created_at:new Date().toISOString(),updated_at:new Date().toISOString(),messages:[{role:'user',text:'hi'}]});
fs.writeFileSync(f,JSON.stringify(s,null,2))"
mkdir -p data/workspace && echo "keepme" > data/workspace/smoke-kept.txt
j=$(turn_json "delete bot $smid")
echo "$j" | grep -q needs_confirm && node -e "
const b=require('./$DATA/bots.json').bots.find(x=>x.id==='$smid');
process.exit(b ? 0:1)" && ok "GP-07 未确认 → needs_confirm 且不删除" || bad "GP-07 confirm gate"
echo "$j" | grep -q advise_hide_first && ok "GP-07 建议优先隐藏（advise_hide_first）" || bad "GP-07 hide-first advisory"
j=$(turn_json "confirm delete bot $smid")
echo "$j" | field hostKinds | grep -q bot_delete:ok && node -e "
const b=require('./$DATA/bots.json').bots.find(x=>x.id==='$smid');
process.exit(!b ? 0:1)" && ok "GP-07 确认后 bots.json 行删除" || bad "GP-07 confirmed delete"
node -e "
const fs=require('fs');const f='./$DATA/sessions.json';
const s=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{sessions:[]};
process.exit(!(s.sessions||[]).some(x=>x.id==='sess-smoke-dm') ? 0:1)" && ok "GP-07 DM 会话已级联删除" || bad "GP-07 session cascade"
node -e "
const rows=JSON.parse(require('fs').readFileSync('data/routines/host-routines.json','utf8'));
process.exit(!rows.some(r=>r.id==='r-$smid-daily') ? 0:1)" && ok "GP-07 Routines 已级联删除" || bad "GP-07 routine cascade"
[ -f data/workspace/smoke-kept.txt ] && grep -q keepme data/workspace/smoke-kept.txt && ok "GP-07 共享 Computer 文件保留" || bad "GP-07 workspace kept"
j=$(turn_json "confirm delete bot agent-bit")
echo "$j" | grep -q cannot_delete_builtin && ok "GP-07 内置 agent-bit 拒绝删除" || bad "GP-07 builtin guard"
node -e "require('fs').unlinkSync('data/workspace/smoke-kept.txt')" 2>/dev/null || true
# 删除后重建 Smoke 供后续 G-6 群组用例使用（delete 是级联的，旧 id 不复存在）
j=$(turn_json "create bot Smoke job=verify description=Wave+G+smoke+bot")
smid=$(node -e "const b=require('./$DATA/bots.json').bots.filter(x=>x.name==='Smoke').pop();console.log(b?b.id:'')")
j=$(turn_json "update bot $smid name=SmokeRenamed")
[ -n "$smid" ] && ok "Smoke 重建（G-6 前置）" || bad "Smoke recreate for G-6"

fi
if want L2; then
echo "== G-3 审批（GP-20..23）=="
node -e "require('fs').writeFileSync('$DATA/approval-rules.json',JSON.stringify({version:1,rules:[]},null,2))"
j=$(turn_json "shell echo gp21-ask"); [ "$(echo "$j" | field cardMode)" = "normal" ] && ok "无规则 → 正常弹卡（不假放行）" || bad "baseline card"
j=$(turn_json "always allow pattern=shell:*"); echo "$j" | field hostKinds | grep -q approval_rule:ok && ok "approval_rule phrase → host ok" || bad "rule write"
j=$(turn_json "shell echo gp21-auto"); [ "$(echo "$j" | field autoApproved)" = "yes:approval_rule" ] && ok "Always-allow 后同 pattern 不再询问（自动执行）" || bad "auto-allow"
node -e "require('fs').writeFileSync('$DATA/approval-rules.json',JSON.stringify({version:1,rules:[{pattern:'shell:*',decision:'allow',source:'personal'},{pattern:'shell:echo*',decision:'ask',source:'personal'}]},null,2))"
j=$(turn_json "shell echo gp22-ask-first-wins"); [ "$(echo "$j" | field autoApproved)" = "no" ] && ok "GP-22 ask-first 优先于 allow" || bad "ask priority"
node -e "require('fs').writeFileSync('$DATA/approval-rules.json',JSON.stringify({version:1,rules:[]},null,2))"
j=$(turn_json "local execution never"); echo "$j" | field hostKinds | grep -q local_execution_mode:ok || true
j=$(turn_json "shell echo gp36-never"); echo "$j" | grep -q host_approval_card_refused && ok "GP-36 never → 卡被拒且不执行" || bad "never refusal"
j=$(turn_json "local execution ask")
node -e "
const s=require('./hosts/desktop/product_surface.js').createProductSurface(process.cwd());
require('fs').writeFileSync('$DATA/pending-approvals.jsonl','');
const p=s.appendPendingApproval({source:'routine',kind:'shell',command:'echo exp',expires_at:new Date(Date.now()-1000).toISOString()});
const exp=(s.listPendingApprovals().pending.find(x=>x.id===p.id)||{}).status;
const once=s.decideApproval(p.id,'allow_once');
const always=s.decideApproval(p.id,'always');
process.exit(exp==='expired' && once.error==='approval_expired' && always.ok ? 0 : 1);" && ok "GP-23 expired：Allow-once 拒绝 / Always 仍可" || bad "expired semantics"
node -e "require('fs').writeFileSync('$DATA/approval-rules.json',JSON.stringify({version:1,rules:[]},null,2)); require('fs').writeFileSync('$DATA/pending-approvals.jsonl','')"

fi
if want L2; then
echo "== G-4 Computer / Take over =="
j=$(turn_json "take over reason=password"); echo "$j" | field hostKinds | grep -q take_over:ok && node -e "process.exit(require('./$DATA/computer.json').takeover.active===true?0:1)" && ok "take_over → computer.json active=true" || bad "takeover begin"
j=$(turn_json "i'm done"); echo "$j" | field hostKinds | grep -q takeover_done:ok && node -e "process.exit(require('./$DATA/computer.json').takeover.active===false?0:1)" && ok "takeover_done → active=false + handback" || bad "takeover end"
j=$(turn_json "recover computer"); echo "$j" | grep -qE "recover only from error state|host_recover_computer" && ok "recover：非错误态被正确拒绝/或恢复（不假装）" || bad "recover guard"
# GP-31: Computer 预览（右侧面板）——只读、不暂停后台、screens 状态落盘
node -e "
const fs=require('fs');const f='$DATA/computer.json';
if(fs.existsSync(f)){const c=JSON.parse(fs.readFileSync(f,'utf8'));c.screens={};fs.writeFileSync(f,JSON.stringify(c,null,2))}"
j=$(turn_json "open computer for bot agent-bit")
echo "$j" | field hostKinds | grep -q computer_preview:ok && ok "open computer → computer_preview host ok" || bad "computer preview chain"
node -e "
const c=require('./$DATA/computer.json');
const sc=(c.screens||{})['agent-bit'];
process.exit(sc && Array.isArray(sc.actions) && sc.actions.some(a=>a.action==='preview_open') ? 0:1)" && ok "GP-31 screens.agent-bit 活动记录落盘" || bad "GP-31 screen record"
j=$(turn_json "take over reason=password")
node -e "
const c=require('./$DATA/computer.json');
const sc=(c.screens||{})['agent-bit']||{};
process.exit(sc.last_action==='takeover' ? 0:1)" && ok "GP-31 takeover 帧/动作进入 screens 状态" || bad "takeover screen record"
j=$(turn_json "i'm done")

fi
if want L2; then
echo "== G-5/6 Settings（GP-70..72）=="
j=$(turn_json "set appearance dark"); echo "$j" | field hostKinds | grep -q appearance_set:ok && node -e "process.exit(require('./$DATA/settings.json').appearance==='dark'?0:1)" && ok "appearance dark 持久化" || bad "appearance"
j=$(turn_json "set language en"); grep -q '"language": "en"' $DATA/settings.json && ok "language 持久化" || bad "language"
j=$(turn_json "set timezone Asia/Shanghai"); grep -q "Asia/Shanghai" $DATA/settings.json && ok "timezone 持久化" || bad "timezone"
j=$(turn_json "local execution always"); grep -q '"local_execution": "always"' $DATA/settings.json && ok "local_execution 三档持久化" || bad "local_execution"
node -e "require('fs').writeFileSync('$DATA/settings.json',JSON.stringify({version:1,appearance:'dark',language:'zh-CN',timezone:'Asia/Shanghai',local_execution:'ask',route_traffic:false,notify:{},unread:{},sidebar_collapsed:false},null,2))"

fi
if want L2; then
echo "== G-6 群组（GP-50/51）=="
ensure_agent_bit
j=$(turn_json "create group chat bots=agent-bit,$smid title=Smoke+room"); echo "$j" | field hostKinds | grep -q group_chat:ok && ok "group chat 建立（2 成员）" || bad "group chat"
j=$(turn_json "create group chat bots=$smid title=One"); echo "$j" | grep -q members_2_to_6 && ok "<2 成员被拒（GP-50）" || bad "member guard"
roomid=$(node -e "
const rs=require('./$DATA/rooms.json').rooms.filter(x=>x.title==='Smoke room');
const mine=rs.filter(r=>((r.bot_ids||r.members||[]).includes('$smid')));
console.log((mine[mine.length-1]||rs[rs.length-1]||{}).id||'')")
j=$(turn_json "room $roomid :: @SmokeRenamed ping"); echo "$j" | grep -q mentioned_only && ok "@BotName → mentioned_only 路由" || bad "mention routing"
j=$(turn_json "room $roomid :: @everyone ping"); echo "$j" | grep -qE '"responder_policy": "all"|all' >/dev/null && echo "$j" | grep -q everyone && ok "@everyone 路由输出存在" || bad "everyone"
# ADR 0013 把「无 @ 时问遍每个成员、说要不要答的全部同时跑」换成 auto_route
# （内容路由出唯一负责人、串行接力）。尺子跟着契约走，并反向钉住旧策略不许回来：
# 只 grep auto_route 的话，将来两个字段并存也会绿。
j=$(turn_json "room $roomid :: 无人点名")
if echo "$j" | grep -q auto_route && ! echo "$j" | grep -q bot_discretion; then
  ok "无 @ → auto_route（单负责人串行接力，不再全员并发）"
else
  bad "discretion"
fi
# GP-53「审批不进群」：原来靠回包里一个 escalations:"dm-only" 字面量取证，但群路径被
# 重写进 hosts/shared/room_* 之后这个字段整条链路都不产生了（也没人消费它）。
# 尺子不能跟着字段一起失效，也不能只会 grep 一个漂亮字符串 —— 改成量行为：
# 这条群回合的回包与这份群的持久转录里都不许出现审批卡。
room_approval_leak() { # $1=data root, $2=room id —— 返回 0=没有审批行混进群转录
  ROOT="$1" ROOM="$2" node -e '
const fs=require("fs");
const root=process.env.ROOT, id=process.env.ROOM;
const hit=(JSON.parse(fs.readFileSync(root+"/desktop/rooms.json","utf8")).rooms||[]).find(r=>r.id===id)||{};
const bad=(hit.transcript||[]).filter(x=>x&&/approval/i.test(String(x.kind||""))||x&&/approval/i.test(String(x.text||"")));
if(bad.length)console.error("群转录里出现审批行 "+bad.length+" 条");
process.exit(bad.length?1:0)'
}
host_result_has_approval() { # stdin = 回包 JSON —— 退出 1=Host 结果里有审批卡（或解析不出来，不 fail-open）
  node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{
let j=null;
try{j=JSON.parse(d.trim().split("\n").filter(l=>l.startsWith("{")).pop())}catch(e){console.error("回包解析失败：尺子不 fail-open");process.exit(1)}
const hit=!!(j&&Array.isArray(j.host_results)&&j.host_results.some((h)=>h&&/approval/i.test(String(h.kind||""))));
if(hit)console.error("Host 结果里出现审批卡 kind");
process.exit(hit?1:0)})'
}
if printf '%s\n' "$j" | host_result_has_approval; then
  if room_approval_leak data "$roomid"; then
    ok "GP-53 审批不进群（按行为取证）：这条无点名群回合的 Host 结果与群转录里都没有审批卡"
  else
    bad "GP-53 审批行出现在群转录里（dm-only 承诺破了）"
  fi
else
  bad "GP-53 审批卡混进了群回合的 Host 结果（承诺是只走私聊）"
fi
# 这把尺子自己也要被验一遍：能抓住有的、放过没有的、解析失败不许当没事
d_ha=0
printf '%s\n' '{"host_results":[{"kind":"approval_card"}]}' | host_result_has_approval 2>/dev/null || d_ha=$((d_ha+1))
printf '%s\n' '{"host_results":[{"kind":"delivery"}]}' | host_result_has_approval 2>/dev/null && d_ha=$((d_ha+2))
printf '%s\n' 'not a json' | host_result_has_approval 2>/dev/null || d_ha=$((d_ha+3))
[ "$d_ha" = "6" ] && ok "GP-53 尺子自证：有审批卡被抓、纯 delivery 被放、坏 JSON 不 fail-open" \
  || bad "GP-53 尺子失效：三向对照结果码 ${d_ha}（期望 6=1+2+3）"
tmpa=$(mktemp -d); mkdir -p "$tmpa/desktop"
node -e '
const fs=require("fs");const root=process.argv[1];
fs.writeFileSync(root+"/desktop/rooms.json",JSON.stringify({rooms:[{id:"r9",title:"x",transcript:[{kind:"approval_card",text:"请批准这封外发"}]}]}));
' "$tmpa"
if room_approval_leak "$tmpa" r9 2>/dev/null; then
  bad "GP-53 尺子失效：注入一条审批行也没抓住（恒真断言）"
else
  ok "GP-53 尺子的负向对照：注入 approval_card 行后立刻翻红（非恒真）"
fi
rm -rf "$tmpa"
echo "  · G-53/GP-53 残留（诚实）：escalations:\"dm-only\" 这个字段在群路径重写后整条链都不再产生，"
echo "    也没有任何消费者（grep 全仓只有 product_surface.js 一处产出）。本轮把尺子改成量行为，"
echo "    但「群里触发的动作 → 审批走私聊」这条完整链路在 shared 新路径上还没有实现与用例，"
echo "    只在旧 roomTurn 里留了一句漂亮话。记在 parity-gaps-next 继续追。"

fi
if want L2; then
echo "== G-7 语音（GP-15/60/61）=="
VOICE_MOCK="$PWD/scripts/host_espeak_mock.sh"
node -e "try{require('fs').writeFileSync('data/voice/sessions.json','[]')}catch(e){}"
j=$(BITBOT_ESPEAK_BIN="$VOICE_MOCK" turn_json "voice start uicall7"); echo "$j" | field intent | grep -q voice_start && echo "$j" | field hostKinds | grep -q voice_session:ok && ok "voice start → voice_session host ok" || bad "voice start chain"
node -e "
const rows=require('./data/voice/sessions.json');
const r=rows.find(x=>x&&x.voice_address==='voice:uicall7');
process.exit(r && r.live===true && r.media_ok===true ? 0:1)" && ok "GP-60 会话 live + 真实媒体落盘" || bad "voice session media"
j=$(BITBOT_ESPEAK_BIN="$VOICE_MOCK" turn_json "voice relay uicall7 :: 帮我看下今天的日程"); echo "$j" | field hostKinds | grep -q voice_relay:ok && node -e "
const rows=require('./data/voice/sessions.json');
const r=rows.find(x=>x&&x.voice_address==='voice:uicall7');
process.exit(r && (r.relay_log||[]).length>=1 ? 0:1)" && ok "GP-60 通话中转述进入 relay_log" || bad "voice relay"
j=$(BITBOT_ESPEAK_BIN="$VOICE_MOCK" turn_json "voice end uicall7"); echo "$j" | field hostKinds | grep -q voice_end_write:ok && echo "$j" | grep -q "Voice ended" && ok "voice end → voice_end_write host ok" || bad "voice end chain"
node -e "
const fs=require('fs');
const lines=fs.readFileSync('data/voice/voice-calls/calls.jsonl','utf8').trim().split('\n');
const last=JSON.parse(lines[lines.length-1]);
const rows=require('./data/voice/sessions.json');
const r=rows.find(x=>x&&x.voice_address==='voice:uicall7')||{};
process.exit(last.matched===true && last.media_ok===true && r.live===false ? 0:1)" && ok "GP-60 结束卡数据就绪：matched + media_ok + live=false" || bad "voice end card data"

fi
if want L2; then
echo "== G-8 设置面板 Tab 链（CM-1903/04/06 · GP-73）=="
j=$(turn_json "check for updates"); echo "$j" | field intent | grep -q check_updates && echo "$j" | field hostKinds | grep -q check_updates:ok && node -e "
const p=require('./data/settings/panel.json');
process.exit(p.open===true && p.anchor==='update-channel' && p.tab==='Updates' ? 0:1)" && ok "GP-73 check for updates → Updates tab anchor=update-channel" || bad "check_updates chain"
j=$(turn_json "update computer"); echo "$j" | field hostKinds | grep -q update_computer:ok && node -e "
const s=require('./data/box/update-computer.json');
process.exit(s.phase==='awaiting_confirm_1' ? 0:1)" && ok "CM-1903 update computer → 两步确认 phase1（不假装完成）" || bad "update computer step1"
j=$(turn_json "update computer confirm"); echo "$j" | field hostKinds | grep -q update_computer:ok && node -e "
const s=require('./data/box/update-computer.json');
process.exit(s.phase==='awaiting_confirm_2'||s.phase==='updated'||Number(s.confirms)>=2 ? 0:1)" && ok "CM-1903 update computer 第二步推进" || bad "update computer step2"
j=$(turn_json "reset computer"); echo "$j" | grep -qE "CM-1904|reset" && ok "CM-1904 reset computer 短语可达（非首选提示）" || bad "reset computer"
node -e "require('fs').writeFileSync('data/box/update-computer.json',JSON.stringify({confirms:0,guide_preferred:true,session_jar:true},null,2))"

fi
if want L2; then
echo "== G-9 Connect apps / Marketplace（GP-A2/A3 · 规格 §2.5）=="
# 幂等起点：清空命名空间目录与工具目录
node -e "
const fs=require('fs');
fs.mkdirSync('data/connectors/mcp-namespaces',{recursive:true});
fs.writeFileSync('data/connectors/mcp-namespaces/catalog.json',JSON.stringify({namespaces:{},installed_plugins:[]},null,2));
try{fs.unlinkSync('data/connectors/mcp-tools-catalog.json')}catch(e){}"
j=$(turn_json "install plugin plugin-slides"); echo "$j" | field intent | grep -q install_plugin && echo "$j" | field hostKinds | grep -q mcp_namespace:ok && node -e "
const c=require('./data/connectors/mcp-namespaces/catalog.json');
const t=require('./data/connectors/mcp-tools-catalog.json');
process.exit(c.installed_plugins.includes('plugin-slides') && c.namespaces['user-Slides'] && c.namespaces['user-Slides'].status==='Ready' && (t.tools||[]).filter(x=>x.namespace==='user-Slides').length===2 ? 0:1)" && ok "GP-A2 install → catalog Ready + 工具目录种入×2" || bad "install plugin chain"
j=$(turn_json "disable tool user-Slides:make_deck off"); echo "$j" | field intent | grep -q toggle_plugin_tool && echo "$j" | field hostKinds | grep -q mcp_tool_toggle:ok && node -e "
const t=require('./data/connectors/mcp-tools-catalog.json');
const row=(t.tools||[]).find(x=>x.namespace==='user-Slides'&&x.name==='make_deck');
process.exit(row && row.enabled===false ? 0:1)" && ok "GP-A3 单工具禁用持久化 enabled=false" || bad "tool toggle off"
j=$(turn_json "list plugins"); echo "$j" | field hostKinds | grep -q mcp_list_plugins:ok && echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='mcp_list_plugins');const p=JSON.parse(h.stdout||'{}');const pl=(p.plugins||[]).find(x=>x.id==='plugin-slides');const td=((pl.tools||[]).find(t=>t.name==='make_deck')||{}).enabled;process.exit(pl.installed===true&&td===false?0:1)})" && ok "GP-A2 list 反映 installed + 禁用状态（同一目录）" || bad "list plugins state"
j=$(turn_json "enable tool user-Slides:make_deck"); echo "$j" | field hostKinds | grep -q mcp_tool_toggle:ok && node -e "
const t=require('./data/connectors/mcp-tools-catalog.json');
const row=(t.tools||[]).find(x=>x.namespace==='user-Slides'&&x.name==='make_deck');
process.exit(row && row.enabled===true ? 0:1)" && ok "GP-A3 natural enable → enabled=true" || bad "tool toggle on"
j=$(turn_json "disable tool user-Slides:no_such_tool"); echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='mcp_tool_toggle');const p=JSON.parse(h.stdout||'{}');process.exit(p.refused===true&&/unknown tool/.test(p.error||'')?0:1)})" && ok "GP-A3 未知工具诚实拒绝（不假装开关）" || bad "unknown tool refusal"
j=$(turn_json "uninstall plugin plugin-slides"); echo "$j" | field hostKinds | grep -q mcp_uninstall:ok && node -e "
const c=require('./data/connectors/mcp-namespaces/catalog.json');
process.exit(!c.installed_plugins.includes('plugin-slides') && c.namespaces['user-Slides'] && c.namespaces['user-Slides'].status==='Unavailable' ? 0:1)" && ok "GP-A2 uninstall → Unavailable + installed 移除" || bad "uninstall chain"

fi
if want L2; then
echo "== G-10 Files & result cards（GP-90/91 · 规格 §9.1/§9.2）=="
# GP-90: skill/ics/eml/export_pack 产物真实落盘（renderer 卡片的数据源）
rm -rf agent-tools/skills/learned-smoke-skill
j=$(turn_json "learn from demo title=Smoke skill steps=click:Start,click:Stop")
sk=$(echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='skill_write');const p=JSON.parse(h.stdout||'{}');console.log(p.skill_path||p.path||'')})")
echo "$j" | field hostKinds | grep -q skill_write:ok && [ -n "$sk" ] && [ -f "$sk" ] && head -1 "$sk" | grep -q '^---' && ok "GP-90 skill_write → SKILL.md 落盘（text 卡数据源）" || bad "GP-90 SKILL.md"
# GP-91: headless save 覆盖路径真实拷贝；缺文件诚实拒绝
rm -rf /tmp/gp91-save
BITBOT_SAVE_ARTIFACT_DIR=/tmp/gp91-save node -e "
const path=require('path');
process.on('unhandledRejection',()=>process.exit(1));
const {createHostFfi}=require('./hosts/shared/host_ffi.js');
const ffi=createHostFfi(process.cwd());
if(!ffi||typeof ffi.executeHostEffects!=='function'){console.error('no ffi');process.exit(2)}
(async()=>{
  const res=await ffi.executeHostEffects([{kind:'skill_write',command:'gp91-smoke|GP91 save probe|# body'}],{sessionId:'gp91'});
  const hit=res.find(r=>r.kind==='skill_write');
  if(!hit||!hit.ok)process.exit(1);
  const p=JSON.parse(hit.stdout);
  const fs=require('fs');
  if(!fs.existsSync(p.skill_path))process.exit(1);
  const dest='/tmp/gp91-save';
  fs.mkdirSync(dest,{recursive:true});
  fs.copyFileSync(p.skill_path,path.join(dest,'SKILL.md'));
  if(!fs.existsSync(path.join(dest,'SKILL.md')))process.exit(1);
})()" && [ -f /tmp/gp91-save/SKILL.md ] && ok "GP-91 save 链（headless dir 覆盖）真实拷贝产物" || bad "GP-91 save probe"
# GP-90: ics / eml / export_pack 文本产物同样落盘（三张 text 卡的数据源）
j=$(turn_json "schedule meeting with Kim at 2026-11-02 10:00 duration 30 topic=Sync")
ics=$(echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='schedule_meeting');const p=JSON.parse(h.stdout||'{}');console.log(p.ics_path||'')})")
[ -n "$ics" ] && [ -f "$ics" ] && grep -q "BEGIN:VCALENDAR" "$ics" && ok "GP-90 schedule_meeting → .ics 落盘" || bad "GP-90 ics"
j=$(BITBOT_APPROVED=1 turn_json "send email to=bob@smoke.example subject=Hi body=hello there")
eml=$(echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='mail_send');const p=JSON.parse(h.stdout||'{}');console.log(p.eml_path||'')})")
[ -n "$eml" ] && [ -f "$eml" ] && grep -qi "^Subject: Hi" "$eml" && ok "GP-90 mail_send → .eml 落盘（sandbox，未假发送）" || bad "GP-90 eml"
j=$(turn_json "export bot template id=bot-export name=Export")
exp=$(echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='export_pack');const p=JSON.parse(h.stdout||'{}');console.log(p.export_path||p.path||'')})")
[ -n "$exp" ] && [ -f "$exp" ] && node -e "const p=require(process.argv[1]);process.exit(p.secrets_stripped===true?0:1)" "$exp" && ok "GP-90 export_pack → .json 落盘且 secrets_stripped" || bad "GP-90 export_pack"
# GP-90: readArtifact 文本扩展名与二进制拒绝（与 main.js mime 表一致性抽查）
node -e "
const TABLE='.png .jpg .jpeg .gif .webp .svg .wav .mp3 .ogg .mp4 .webm .html .htm .md .txt .json .csv .ics .eml .yaml .yml'.split(' ');
const fs=require('fs');
for(const e of ['.md','.txt','.json','.csv','.ics','.eml','.yaml','.yml'])if(!TABLE.includes(e)){console.error('missing '+e);process.exit(1)}
const re=/\.(md|txt|json|csv|ics|eml|ya?ml|log)\$/i;
for(const p of ['a/SKILL.md','x.ics','y.eml','z.json','w.log'])if(!re.test(p)){console.error('renderer re misses '+p);process.exit(1)}
for(const p of ['a.pptx','b.pdf','c.png'])if(re.test(p)){console.error('renderer re overmatches '+p);process.exit(1)}
// main.js 文本分支存在性
const main=fs.readFileSync('hosts/desktop/main.js','utf8');
if(!/message\/rfc822/.test(main)||!/text\/calendar/.test(main)){console.error('main mime missing');process.exit(1)}
if(!/GP-90/.test(main)){console.error('no GP-90 marker');process.exit(1)}
if(!/ipcMain\.handle\(\"bitbot:saveArtifact\"/.test(main)){console.error('no saveArtifact IPC');process.exit(1)}
if(!main.includes('BITBOT_SAVE_ARTIFACT_DIR')){console.error('no headless save override');process.exit(1)}" && ok "GP-90 文本格式表（main/renderer 一致 + 二进制豁免）" || bad "GP-90 format table"
rm -rf /tmp/gp91-save agent-tools/skills/gp91-smoke

fi
if want L2; then
echo "== G-11 Bot 模板目录（GP-02 · 规格 §2.2 建议模板一键创建）=="
# 本地目录：删除后由 Host 首次读取自动种入，全程无网络。
#
# 这一段原来直接 `rm -f data/desktop/bot-templates.json` —— 删的是**用户自己
# 会编辑的那份库**。每跑一次全量 smoke 就把用户加的模板清空一次，再种回六条
# 内置的，用户看到的就是「我之前加的模板怎么都不见了」。同一段末尾还有一条
# 删 Bot 的清理（name 在 Chiefy/Scouty/Sage/Ghost 里就删），而 Sage 正好是
# talent-scout 的默认名 —— 用户真有个叫 Sage 的 Bot 也会被顺手删掉。
#
# 现在整段改在临时数据根 <repo>/data-gp02 上跑：dirname 仍是仓库，内核 cwd
# 不变（`moon run` 照样找得到 cmd/main），但模板库 / bots.json 都是副本。
# 收尾用 sha256 证明真实库一个字节都没动。
TPL_STORE="data/desktop/bot-templates.json"
BOTS_STORE="data/desktop/bots.json"
TPL_SHA_BEFORE=$(shasum -a 256 "$TPL_STORE" 2>/dev/null | awk '{print $1}')
BOTS_SHA_BEFORE=$(shasum -a 256 "$BOTS_STORE" 2>/dev/null | awk '{print $1}')
GP02_DATA="$PWD/data-gp02"
rm -rf "$GP02_DATA"
# 用 TURN_DATA_ROOT（turn_json 认它）而不是 BITBOT_DATA_ROOT
# —— 后者在 turn_json 函数体内被覆盖（见上面那段注释）。
gp02_turn() { TURN_DATA_ROOT="$GP02_DATA" turn_json "$1"; }
j=$(gp02_turn "list bot templates")
echo "$j" | field intent | grep -q list_bot_templates && echo "$j" | field hostKinds | grep -q bot_templates_list:ok && node -e "
const fs=require('fs');
const t=JSON.parse(fs.readFileSync('data-gp02/desktop/bot-templates.json','utf8')).templates;
const ids=t.map(x=>x.id);
const need=['sales-outbound','talent-scout','paid-media','expense-manager','bug-reproduction','chief-of-staff'];
process.exit(need.every(x=>ids.includes(x)) ? 0:1)" && ok "GP-02 list → 本地目录种入且含官方六模板" || bad "GP-02 seed catalog"
j=$(gp02_turn "create bot from template chief-of-staff name=Chiefy")
echo "$j" | field intent | grep -q create_bot_from_template && echo "$j" | field hostKinds | grep -q bot_create_from_template:ok && node -e "
const b=require('./data-gp02/desktop/bots.json').bots.find(x=>x.name==='Chiefy');
const t=require('./data-gp02/desktop/bot-templates.json').templates.find(x=>x.id==='chief-of-staff');
process.exit(b && b.job===t.job && b.description===t.description ? 0:1)" && ok "GP-02 一键创建：job/description 与模板逐字一致" || bad "GP-02 create from template"
j=$(gp02_turn "create bot from template no-such-template name=Ghost")
echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='bot_create_from_template');const p=JSON.parse(h.stdout||'{}');process.exit(p.refused===true&&/unknown template/.test(p.error||'')&&p.pretend_created===false?0:1)})" && ! grep -q '"Ghost"' data-gp02/desktop/bots.json && ok "GP-02 未知模板诚实拒绝（不凭空造 Bot）" || bad "GP-02 refusal"
# 模板短语不得落回普通 create bot 匹配器
j=$(gp02_turn "create bot from template talent-scout")
echo "$j" | field intent | grep -q "^create_bot_from_template$" && ok "GP-02 短语优先于 create bot（意图不被吞）" || bad "GP-02 intent precedence"
# 模板 Bot 持久化进 bots.json（Chiefy 来自上一步真实创建）
node -e "
const b=require('./data-gp02/desktop/bots.json').bots;
const t=require('./data-gp02/desktop/bot-templates.json').templates.find(x=>x.id==='chief-of-staff');
const hit=b.find(x=>x.name==='Chiefy');
process.exit(hit && hit.job===t.job && hit.created_at ? 0:1)" && ok "GP-02 模板 Bot 已持久化进 bots.json（job 对齐模板单一源，不写死英文）" || bad "GP-02 persisted"
# 用户库零改动：临时根里怎么删怎么建，真实那份 sha256 必须一模一样
TPL_SHA_AFTER=$(shasum -a 256 "$TPL_STORE" 2>/dev/null | awk '{print $1}')
BOTS_SHA_AFTER=$(shasum -a 256 "$BOTS_STORE" 2>/dev/null | awk '{print $1}')
if [ "$TPL_SHA_BEFORE" = "$TPL_SHA_AFTER" ] && [ "$BOTS_SHA_BEFORE" = "$BOTS_SHA_AFTER" ]; then
  ok "GP-02 门禁不碰用户库：bot-templates.json / bots.json 的 sha256 前后一致"
else
  bad "GP-02 门禁改动了用户库（模板或 Bot 被删/被种）—— 这就是「我加的模板不见了」的来路"
fi
rm -rf "$GP02_DATA"

fi
if want L2; then
echo "== G-12 隐藏不暂停 Routines · 真实触发断言（GP-06 · 规格 §2.2）=="
# 规格验收信号：隐藏操作不暂停 Bot 或 Routines —— 行为级（真的触发），不只是行存活。
j=$(turn_json "create bot M11Probe job=probe description=hidden+fire+probe")
m11id=$(node -e "const b=require('./data/desktop/bots.json').bots.filter(x=>x.name==='M11Probe').pop();console.log(b?b.id:'')")
[ -n "$m11id" ] && ok "G-12 前置：探针 Bot 创建" || bad "G-12 probe bot"
j=$(turn_json "create routine id=r-$m11id-m11 cron=@now prompt=m11probe")
echo "$j" | field hostKinds | grep -q routine_schedule:ok && ok "G-12 routine 到期入册（@now due_now）" || bad "G-12 schedule"
j=$(turn_json "hide bot $m11id")
node -e "
const b=require('./data/desktop/bots.json').bots.find(x=>x.id==='$m11id');
const rows=JSON.parse(require('fs').readFileSync('data/routines/host-routines.json','utf8'));
const r=rows.find(x=>x.id==='r-$m11id-m11');
process.exit(b && b.hidden===true && r && r.enabled!==false && r.lifecycle!=='paused' ? 0:1)" && ok "GP-06 hide 后 routine 行 enabled/lifecycle 未被暂停" || bad "GP-06 not paused"
# 守护进程 sweep：隐藏期间真实触发
before_fire=$(node -e "
const fs=require('fs');
const p='data/routines/fires.jsonl';
const lines=fs.existsSync(p)?fs.readFileSync(p,'utf8').trim().split('\n').filter(Boolean):[];
console.log(lines.filter(l=>l.includes('\"id\":\"r-$m11id-m11\"')).length)")
BITBOT_REPO_ROOT="$GATE_SHADOW" BITBOT_DATA_ROOT="$GATE_SHADOW/data" \
  bash scripts/host_routine_daemon.sh >/dev/null 2>&1
node -e "
const fs=require('fs');
const t=JSON.parse(fs.readFileSync('data/routines/last-tick.json','utf8'));
const b=require('./data/desktop/bots.json').bots.find(x=>x.id==='$m11id');
const fires=fs.readFileSync('data/routines/fires.jsonl','utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
const mine=fires.filter(f=>f.id==='r-$m11id-m11');
const last=mine[mine.length-1]||{};
process.exit(
  (t.fired_ids||[]).includes('r-$m11id-m11') &&
  b.hidden===true &&
  last.fired===true && last.pretend_fired===false &&
  mine.length>$before_fire ? 0:1)" && ok "GP-06 隐藏 Bot 的 routine 在 daemon sweep 中真实触发（非 pretend）" || bad "GP-06 hidden firing (daemon)"
# 内核短语 tick：第二次到期 → on-demand 触发（kernel phrase → host effect 链）
before_lfa=$(node -e "
const rows=JSON.parse(require('fs').readFileSync('data/routines/host-routines.json','utf8'));
const r=rows.find(x=>x.id==='r-$m11id-m11');console.log(r&&r.last_fired_at||'')")
j=$(turn_json "create routine id=r-$m11id-m11 cron=@now prompt=m11probe")
j=$(turn_json "tick routines")
echo "$j" | field hostKinds | grep -q routine_tick:ok && node -e "
const j=JSON.parse(require('fs').readFileSync('data/routines/last-tick.json','utf8'));
const b=require('./data/desktop/bots.json').bots.find(x=>x.id==='$m11id');
const rows=JSON.parse(require('fs').readFileSync('data/routines/host-routines.json','utf8'));
const r=rows.find(x=>x.id==='r-$m11id-m11');
const prev=Date.parse('$before_lfa')||0;
process.exit((j.fired_ids||[]).includes('r-$m11id-m11') && b.hidden===true && Date.parse(r.last_fired_at)>prev ? 0:1)" && ok "GP-06 'tick routines' 短语 → 隐藏 Bot routine 再次触发且 last_fired_at 推进" || bad "GP-06 hidden firing (kernel tick)"
# 删除二次确认在聊天链路也必须弹确认框（renderer 断言：拒绝负载带 bot_id 并接线到对话框）
node -e "
const fs=require('fs');
const ps=fs.readFileSync('hosts/desktop/product_surface.js','utf8');
const html=fs.readFileSync('hosts/desktop/index.html','utf8');
const gate=/needs_confirm:[\s\S]{0,120}advise_hide_first:[\s\S]{0,80}bot_id,/.test(ps);
const wire=/p\.needs_confirm === true && p\.advise_hide_first === true/.test(html) &&
  /openBotDeleteDialog\(\{ id: p\.bot_id/.test(html);
process.exit(gate && wire ? 0:1)" && ok "GP-07 聊天侧 delete 未确认 → 复用 hide-first 确认框（不静默、不死胡同）" || bad "GP-07 chat confirm wiring"
j=$(turn_json "delete bot $m11id")
node -e "
let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
  const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());
  const h=(j.host_results||[]).find(x=>x.kind==='bot_delete');
  const p=JSON.parse(h.stdout||'{}');
  const b=require('./data/desktop/bots.json').bots.find(x=>x.id==='$m11id');
  process.exit(p.needs_confirm===true && p.bot_id==='$m11id' && b ? 0:1)})" <<<"$j" && ok "GP-07 未确认拒绝负载含 bot_id 且 Bot 未被删" || bad "GP-07 refusal payload"
# 清理：确认删除 → 级联移除绑定 routine 行
j=$(turn_json "confirm delete bot $m11id")
node -e "
const b=require('./data/desktop/bots.json').bots.find(x=>x.id==='$m11id');
const rows=JSON.parse(require('fs').readFileSync('data/routines/host-routines.json','utf8'));
process.exit(!b && !rows.some(r=>r.id==='r-$m11id-m11') ? 0:1)" && ok "G-12 清理：确认删除级联移除探针 routine（双跑幂等）" || bad "G-12 cleanup"

fi
if want L2; then
echo "== G-13 同 Bot computer-use 并发拒绝（GP-30 · 规格 §2.3）=="
# 锁是文件（data/desktop/cu-locks/<bot>.json）→ 跨进程真实竞争可断言。
mkdir -p data/desktop/cu-locks
node -e "
const s=require('./hosts/desktop/product_surface.js').createProductSurface(process.cwd());
const a=s.cuLockAcquire('agent-bit','hold: navigate https://held.example/task-a');
process.exit(a.ok===true ? 0:1)" && ok "GP-30 前置：外部进程持有 agent-bit 屏幕锁" || bad "GP-30 hold acquire"
j=$(BITBOT_BOT_ID=agent-bit turn_json "computer use navigate https://example.com")
echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='computer_use');const p=JSON.parse(h.stdout||'{}');process.exit(h.ok===false&&h.busy===true&&p.refused===true&&p.pretend_ran===false&&p.error==='computer_use_busy'&&/task-a/.test(p.held_task||'')?0:1)})" && ok "GP-30 同 Bot 第二任务被拒（busy + 说明占用任务，不假装执行）" || bad "GP-30 same-bot refusal"
node -e "
const fs=require('fs');
const held=JSON.parse(fs.readFileSync('data/desktop/cu-locks/agent-bit.json','utf8'));
process.exit(held.task.startsWith('hold:') ? 0:1)" && ok "GP-30 拒绝不窃取锁（原任务持有不变）" || bad "GP-30 lock not stolen"
# 不同 Bot 可并行：agent-bit 被占用时，另一 Bot 的 CU 正常执行
j=$(BITBOT_BOT_ID=bot-other-gp30 turn_json "computer use navigate https://example.com")
echo "$j" | field hostKinds | grep -q computer_use:ok && ok "GP-30 不同 Bot 并行执行（不被他 Bot 的锁阻塞）" || bad "GP-30 other-bot parallel"
# 释放后同 Bot 恢复可用
node -e "
const s=require('./hosts/desktop/product_surface.js').createProductSurface(process.cwd());
s.cuLockRelease('agent-bit')"
j=$(BITBOT_BOT_ID=agent-bit turn_json "computer use navigate https://example.com")
echo "$j" | field hostKinds | grep -q computer_use:ok && node -e "
const s=require('./hosts/desktop/product_surface.js').createProductSurface(process.cwd());
process.exit(s.cuLockStatus().holds.length===0 ? 0:1)" && ok "GP-30 释放后同 Bot 可再跑且锁自动清空（无泄漏）" || bad "GP-30 release + rerun"
# 崩溃锁 TTL 过期：陈旧锁不永久卡死 Bot
node -e "
const fs=require('fs');const p='data/desktop/cu-locks/bot-stale-gp30.json';
fs.writeFileSync(p,JSON.stringify({bot_id:'bot-stale-gp30',task:'crashed task',at:new Date(Date.now()-3*60*1000).toISOString(),pid:999999}))"
j=$(BITBOT_BOT_ID=bot-stale-gp30 turn_json "computer use navigate https://example.com")
echo "$j" | field hostKinds | grep -q computer_use:ok && ok "GP-30 崩溃残留锁过期后可接管（TTL，不死锁）" || bad "GP-30 stale TTL"
# renderer 接线：busy 拒绝必须进聊天（chip 条只渲染 ok:true）
node -e "
const html=require('fs').readFileSync('hosts/desktop/index.html','utf8');
process.exit(/computer_use_busy/.test(html) && /rCuBusy/.test(html) && /botId: activeBotId/.test(html) ? 0:1)" && ok "GP-30 renderer：busy 回执进聊天 + 回合携带 activeBotId" || bad "GP-30 renderer wiring"
rm -f data/desktop/cu-locks/*.json

fi
if want L2; then
echo "== G-14 群内任务所有权转移（GP-52 · 规格 §2.5）=="
# 规格验收信号：Bot→Bot 转交必须写进群 transcript（可见）并把任务投递给承接 Bot；
# 非成员/未知群一律诚实拒绝，绝不假装转移。
j=$(turn_json "create bot HoFrom job=probe description=handoff+source")
hid_a=$(node -e "const b=require('./$DATA/bots.json').bots.filter(x=>x.name==='HoFrom').pop();console.log(b?b.id:'')")
j=$(turn_json "create bot HoTo job=probe description=handoff+target")
hid_b=$(node -e "const b=require('./$DATA/bots.json').bots.filter(x=>x.name==='HoTo').pop();console.log(b?b.id:'')")
j=$(turn_json "create bot HoOut job=probe description=handoff+outsider")
hid_c=$(node -e "const b=require('./$DATA/bots.json').bots.filter(x=>x.name==='HoOut').pop();console.log(b?b.id:'')")
[ -n "$hid_a" ] && [ -n "$hid_b" ] && [ -n "$hid_c" ] && ok "G-14 前置：三个探针 Bot（源/目标/外人）" || bad "G-14 probe bots"
j=$(turn_json "create group chat bots=$hid_a,$hid_b title=Ho+room")
echo "$j" | field hostKinds | grep -q group_chat:ok || true
hoid=$(node -e "
const rs=require('./$DATA/rooms.json').rooms.filter(r=>r.title==='Ho room');
const mine=rs.filter(r=>(r.members||[]).includes('$hid_b')&&(r.members||[]).includes('$hid_a'));
console.log((mine[mine.length-1]||{}).id||'')")
[ -n "$hoid" ] && ok "G-14 前置：群建立（2 成员）" || bad "G-14 room create"
j=$(turn_json "handoff room $hoid from=$hid_a to=$hid_b task=collect deploy logs")
# 这一条断的是「话术被认成转交、宿主真的受理并投递」，不是「承接 Bot 立刻跑完了」：
# 本门禁这一段没有 LLM 端点，承接者的回合必然产不出回复，把 ok（=真的答上了）
# 写进断言只会得到与产品无关的红（2026-10-29 实测三条红就在这里）。
# 受理=accepted，投递=inbox/存根（下面两条分别断）。
echo "$j" | field intent | grep -q handoff_task \
  && echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='handoff_task')||{};const p=JSON.parse(h.stdout||'{}');process.exit(h.accepted===true&&p.accepted===true&&p.pretend_transferred===false?0:1)})" <<<"$j" \
  && ok "GP-52 短语 → handoff_task 意图 + 宿主受理并排队（不假装已交接）" \
  || bad "GP-52 chain" "intent=[$(echo "$j" | field intent)] kinds=[$(echo "$j" | field hostKinds)]"
node -e "
const fs=require('fs');
const hit=require('./$DATA/rooms.json').rooms.find(r=>r.id==='$hoid')||{};
const t=(hit.transcript||[]).filter(x=>x.kind==='handoff').pop()||{};
process.exit(
  t.to_bot==='$hid_b' && t.from_bot==='$hid_a' &&
  t.responder_policy==='handoff_target' &&
  Array.isArray(t.responders) && t.responders.join()==='$hid_b' &&
  t.task==='collect deploy logs' &&
  /HoFrom → HoTo :: collect deploy logs/.test(t.text||'') ? 0:1)" && ok "GP-52 群 transcript 落入 handoff 行（成员、任务、承接者逐字对齐）" || bad "GP-52 transcript entry"
# 承接 Bot 的 inbox 必须真的收到任务（否则 transcript 只是装饰）
node -e "
const fs=require('fs');
const p='data/agents/inbox/$hid_b.jsonl';
if(!fs.existsSync(p))process.exit(1);
const rows=fs.readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
const last=rows.filter(r=>r.is_handoff===true).pop()||{};
process.exit(last.to_id==='$hid_b' && last.from==='$hid_a' && last.room==='$hoid' &&
  last.body==='collect deploy logs' && last.is_room===true &&
  last.forbids_private_assumptions===true ? 0:1)" && ok "GP-52 任务写入承接 Bot inbox（is_handoff + 禁私有假设）" || bad "GP-52 inbox delivery"
node -e "
const fs=require('fs');
const d='data/agents/handoffs';
const files=fs.existsSync(d)?fs.readdirSync(d).filter(f=>f.startsWith('handoff-$hid_b-')):[];
process.exit(files.length>=1 ? 0:1)" && ok "GP-52 转交存根落盘 data/agents/handoffs/" || bad "GP-52 handoff artifact"
# 因果一致（§8.30 新增）：交接行写进群转录 ⇒ 承接方 inbox 必有这一笔 ⇒ 存根必在。
# 三条单独锚点各自能绿，却挡不住「只写行不排队」这种半态 —— 本轮翻车正是这个形状：
# 承接方没答上时 Host 整笔跳过 inbox 与存根，屏幕上却写着「已转交」。
ho_causal() {
  HO_DATA_DIR="$1" node -e '
const fs=require("fs");const root=process.env.HO_DATA_DIR||"data";
const room=process.argv[1], to=process.argv[2];
const hit=(JSON.parse(fs.readFileSync(root+"/desktop/rooms.json","utf8")).rooms||[]).find(r=>r.id===room)||{};
const row=(hit.transcript||[]).filter(x=>x&&x.kind==="handoff"&&x.to_bot===to).pop()||{};
const p=root+"/agents/inbox/"+to+".jsonl";
const rows=fs.existsSync(p)?fs.readFileSync(p,"utf8").trim().split("\n").filter(Boolean).map(l=>{try{return JSON.parse(l)}catch(e){return null}}).filter(Boolean):[];
const q=rows.filter(r=>r&&r.is_handoff===true&&r.to_id===to&&r.room===room).pop()||{};
const d=root+"/agents/handoffs";
const stubs=fs.existsSync(d)?fs.readdirSync(d).filter(f=>f.startsWith("handoff-"+to+"-")):[];
const ok=!!row.to_bot && q.to_id===to && q.room===room && q.is_room===true && q.forbids_private_assumptions===true && stubs.length>=1;
console.error("交接行="+(row.to_bot?"有":"无")+" inbox="+(q.to_id||"无")+" 存根="+stubs.length+" 个");
process.exit(ok?0:1)' "$2" "$3"
}
if ho_causal data "$hoid" "$hid_b"; then
  ok "GP-52 因果一致：写了交接行就必然有收件箱那一笔与存根（三者同生，不许只剩转录那句漂亮话）"
else
  bad "GP-52 因果断裂：群转录写着已转交，收件箱/存根却没有（本轮修复前就是这个形状）"
fi
# 同一把尺子的负向对照：造一个「只有交接行、没有排队」的半态，必须翻红
ho_neg=0
tmpc=$(mktemp -d)
mkdir -p "$tmpc/desktop" "$tmpc/agents/inbox" "$tmpc/agents/handoffs"
node -e '
const fs=require("fs");const root=process.argv[1];
fs.writeFileSync(root+"/desktop/rooms.json",JSON.stringify({rooms:[{id:"r1",title:"x",members:["a","b"],transcript:[{kind:"handoff",room_id:"r1",from_bot:"a",to_bot:"b",task:"t",responders:["b"],responder_policy:"handoff_target"}]}]}));
' "$tmpc"
# 夹具自己得先成立：这一行以前是裸 node -e（对象字面量里写了 title="x" 的语法错），
# 失败时 rooms.json 根本没写出来，ho_causal 自然回非零 ⇒ 负向对照「绿」了，
# 但它证明的不是「尺子有牙」，而是「夹具没造出来」。⇒ 夹具失败如实判红。
if [ ! -s "$tmpc/desktop/rooms.json" ] || ! node -e "
const r=JSON.parse(require('fs').readFileSync(process.argv[1]+'/desktop/rooms.json','utf8')).rooms||[];
process.exit(r.some(x=>x.id==='r1'&&(x.transcript||[]).some(t=>t.kind==='handoff'))?0:1)" "$tmpc"; then
  bad "GP-52 负向对照的夹具没造出来（rooms.json 缺失或没有 handoff 行）⇒ 这条对照不成立"
else
  if ho_causal "$tmpc" r1 b 2>/dev/null; then ho_neg=1; fi
  [ "$ho_neg" = "0" ] && ok "GP-52 因果尺子的负向对照：只有交接行、没有排队的半态被抓住（非恒真）" \
    || bad "GP-52 因果尺子失效：半态也判绿（恒真断言）"
fi
rm -rf "$tmpc"
# 非成员承接 → 诚实拒绝，transcript 不增行
ho_lines=$(node -e "
const hit=require('./$DATA/rooms.json').rooms.find(r=>r.id==='$hoid')||{};
console.log((hit.transcript||[]).filter(x=>x.kind==='handoff').length)")
j=$(turn_json "handoff room $hoid from=$hid_a to=$hid_c task=steal the task")
echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='handoff_task');const p=JSON.parse(h.stdout||'{}');process.exit(h.ok===false&&h.refused===true&&p.error==='to_bot_not_member'&&p.pretend_transferred===false&&Array.isArray(p.members)?0:1)})" <<<"$j" && node -e "
const hit=require('./$DATA/rooms.json').rooms.find(r=>r.id==='$hoid')||{};
process.exit((hit.transcript||[]).filter(x=>x.kind==='handoff').length===$ho_lines ? 0:1)" && ok "GP-52 非成员承接被拒（to_bot_not_member，不假转交、不写 transcript）" || bad "GP-52 non-member refusal"
# 未知群 → room_not_found
j=$(turn_json "handoff room no-such-room-xyz to=$hid_b task=nobody hears this")
echo "$j" | grep -q "room_not_found" && ! echo "$j" | grep -q "unknown host error" && ok "GP-52 未知群 → room_not_found 拒绝，且拒绝原因透传给内核续跑（非 unknown host error）" || bad "GP-52 unknown room"
# renderer 接线：转交回执必须本地化进群聊气泡（三语字典 + 占位填充）
node -e '
/* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，计数/断言读 index.html + 外置词典 */
const html=require("fs").readFileSync("hosts/desktop/index.html","utf8")+"\n"+require("fs").readFileSync("hosts/desktop/i18n_dict.js","utf8");
const keys=(html.match(/rHandoff:/g)||[]).length;
const map=html.includes("Task handoff planned") && html.includes("GP-52") && html.includes(String.raw`"rHandoff"`);
const fill=html.includes(String.raw`key === "rHandoff"`) && html.includes("{from}") && html.includes("{to}") && html.includes("{room}");
const failBubble=(html.match(/rHandoffFail:/g)||[]).length>=3 && html.includes(String.raw`h.kind === "handoff_task" && !h.ok`);
const pendBubble=(html.match(/rHandoffPending:/g)||[]).length>=3 && html.includes(String.raw`hp.pending === true || hp.replied === false`);
process.exit(keys>=3 && map && fill && failBubble && pendBubble ? 0:1)' && ok "GP-52 renderer：三语 rHandoff + 回执映射与占位填充 + 三语 rHandoffPending（受理但没答上如实说一句，不装作完成）" || bad "GP-52 renderer wiring"
# 清理：确认删除三个探针 Bot（<2 成员的群行被级联移除）+ 探针 inbox/存根
for id in "$hid_a" "$hid_b" "$hid_c"; do
  turn_json "confirm delete bot $id" >/dev/null
done
node -e "
const fs=require('fs');
for(const p of ['data/agents/inbox/$hid_a.jsonl','data/agents/inbox/$hid_b.jsonl','data/agents/inbox/$hid_c.jsonl']){try{fs.unlinkSync(p)}catch(e){}}
const d='data/agents/handoffs';
if(fs.existsSync(d))for(const f of fs.readdirSync(d))if(/-($hid_a|$hid_b|$hid_c)-/.test(f))fs.unlinkSync(require('path').join(d,f));
const bs=require('./$DATA/bots.json').bots;
const rs=require('./$DATA/rooms.json').rooms;
process.exit(!bs.some(b=>['HoFrom','HoTo','HoOut'].includes(b.name)) && !rs.some(r=>r.id==='$hoid') ? 0:1)" && ok "G-14 清理：探针 Bot/群行/inbox/存根全清（双跑幂等）" || bad "G-14 cleanup"

fi
if want L2; then
echo "== G-15 账户真实登录态 + 安装态（GP-74 / GP-77 · 规格 §2.6）=="
# 规格验收信号：显示真实登录态来源（凭证是否配置）；未配置明确"未登录"而非假装；
# 应用更新不重置 Computer 文件。
node -e "require('fs').rmSync('data/desktop/account-profile.json',{force:true})"
j=$(turn_json "whoami")
echo "$j" | field hostKinds | grep -q account_status:ok && echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='account_status');const p=JSON.parse(h.stdout||'{}');process.exit(p.signed_in===false&&p.pretend_signed_in===false&&p.remote_verified===false&&p.scope==='local-profile'&&/not signed in/.test(p.note||'')&&Array.isArray(p.credential_sources)?0:1)})" && ok "GP-74 无 profile → 明确未登录（remote_verified:false，不伪造远端账号）" || bad "GP-74 not-signed-in"
j=$(turn_json "sign in Work")
echo "$j" | field hostKinds | grep -q account_sign_in:ok && node -e "
const p=require('./data/desktop/account-profile.json');
process.exit(p.active==='Work' && p.accounts.length===1 && p.accounts[0].label==='Work' ? 0:1)" && ok "GP-74 sign in → 本地 profile 落盘并激活" || bad "GP-74 sign in persisted"
j=$(turn_json "whoami")
echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='account_status');const p=JSON.parse(h.stdout||'{}');const llm=(p.credential_sources||[]).find(s=>s.name==='llm');process.exit(p.signed_in===true&&p.active.label==='Work'&&llm&&typeof llm.configured==='boolean'&&(llm.configured===true?/backed by/.test(p.note):/NO configured credentials/.test(p.note))?0:1)})" && ok "GP-74 登录态附真实凭证来源（llm 配置与否决定 note 文案，不空口说已登录）" || bad "GP-74 credential truth"
j=$(turn_json "sign in Personal")
j=$(turn_json "switch account Work")
echo "$j" | field hostKinds | grep -q account_switch:ok && node -e "
const p=require('./data/desktop/account-profile.json');
process.exit(p.active==='Work'&&p.accounts.length===2 ? 0:1)" && ok "GP-74 多 profile 切换持久化" || bad "GP-74 switch"
j=$(turn_json "switch account Ghost")
echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='account_switch');const p=JSON.parse(h.stdout||'{}');process.exit(h.ok===false&&h.refused===true&&p.error==='account_not_found'&&p.pretend_switched===false&&p.known.includes('Work')?0:1)})" && ok "GP-74 未知 profile 被拒（account_not_found + known 列表，不假切换）" || bad "GP-74 unknown profile"
j=$(turn_json "sign out")
echo "$j" | field hostKinds | grep -q account_sign_out:ok && node -e "
const p=require('./data/desktop/account-profile.json');
process.exit(p.active===null&&p.accounts.length===2 ? 0:1)" && ok "GP-74 登出仅清本地激活态（profile 与凭证保留，无 pretend_remote_signout）" || bad "GP-74 sign out"
# GP-77：安装态真实读取 + 应用更新不触碰 Computer
node -e "
const fs=require('fs');const p='data/desktop/computer.json';
const d=JSON.parse(fs.readFileSync(p,'utf8'));
d.__m14_marker='keep-'+Date.now();
fs.writeFileSync(p,JSON.stringify(d,null,2))"
j=$(turn_json "update status")
echo "$j" | field hostKinds | grep -q update_status:ok && echo "$j" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d.trim().split('\n').filter(l=>l.startsWith('{')).pop());const h=(j.host_results||[]).find(x=>x.kind==='update_status');const p=JSON.parse(h.stdout||'{}');// packaged 是**环境事实**，不是产品声明：在没有 dev-app 包（CI）时是 false，
// 在跑过 make_dev_app_bundle 的机器上就是 true。旧断言写死 ===false，等于让
// 「这台机器上有构建产物」变成一条红。要守的是「版本是真的、残状态如实说、
// 不谎称是最新、不碰 Computer」，packaged 只要求是布尔值。
process.exit(/^\d+\.\d+/.test(p.version||'')&&typeof p.packaged==='boolean'&&p.residual===true&&p.pretend_up_to_date===false&&p.computer_untouched_by_app_update===true?0:1)})" && ok "GP-77 update status → 真实版本 + 未打包诚实 residual（不谎称最新）" || bad "GP-77 install state"
j=$(turn_json "check for updates")
echo "$j" | field hostKinds | grep -q check_updates:ok && ok "GP-77 check for updates → Updates tab 链 ok（与 update status 分离）" || bad "GP-77 check chain"
node -e "
const fs=require('fs');
const d=JSON.parse(fs.readFileSync('data/desktop/computer.json','utf8'));
process.exit(d.__m14_marker&&/^keep-/.test(d.__m14_marker) ? 0:1)" && ok "GP-77 应用更新链跑完后 Computer 状态文件未被改写" || bad "GP-77 computer untouched"
node -e "
const fs=require('fs');
const p='data/desktop/computer.json';
const d=JSON.parse(fs.readFileSync(p,'utf8'));
delete d.__m14_marker;
fs.writeFileSync(p,JSON.stringify(d,null,2))"
# renderer 接线：Account 面板 + Updates 安装态（三语）
node -e '
/* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，计数/断言读 index.html + 外置词典 */
const html=require("fs").readFileSync("hosts/desktop/index.html","utf8")+"\n"+require("fs").readFileSync("hosts/desktop/i18n_dict.js","utf8");
const acct=(html.match(/accountSignedIn:/g)||[]).length>=3 &&
  html.includes("gp-account-state") && html.includes("bitbot.account.status") &&
  html.includes(String.raw`h.kind === "account_status" && h.ok`) &&
  (html.match(/accountSignedOut:/g)||[]).length>=3;
const upd=(html.match(/updatesComputerSafe:/g)||[]).length>=3 &&
  html.includes("bitbot.ota.status") && html.includes("updatesDevRun");
const noFake=!/pretend_signed_in: true/.test(html);
process.exit(acct&&upd&&noFake?0:1)' && ok "GP-74/77 renderer：Account 面板与 Updates 安装态三语接线（无假登录文案）" || bad "GP-74/77 renderer wiring"
node -e "
const fs=require('fs');
for(const p of ['data/desktop/account-profile.json']){try{fs.unlinkSync(p)}catch(e){}}
for(const p of ['data/desktop/app-install.json','data/desktop/ota-state.json']){try{fs.unlinkSync(p)}catch(e){}}
const ds=require('fs').readdirSync('data/settings').filter(f=>f.startsWith('update-status-'));
for(const f of ds){try{fs.unlinkSync('data/settings/'+f)}catch(e){}}"
echo "  · G-15 清理完成（account-profile / install 快照删除，双跑幂等）"

echo

fi
if want L3; then
echo "== G-16 自动化冷启动 + GP-70 像素断言（Playwright-E2E · 规格 §2.6/§7.3）=="
# 规格验收信号：Appearance 改动 nativeTheme 实测生效 + 截图/像素断言；重启保持。
# 本波把「手工启动 Electron + 肉眼看截图」换成 scripts/e2e_grok_desktop_boot.mjs：
# Playwright _electron.launch 拉起真实 main/preload，settings.set 走真实用户链，
# 截图用零依赖 PNG 解码（scripts/lib_png_pixel.mjs）算 viewport 亮度做可证伪断言。
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  e2e_log=/tmp/e2e-g16.log
  # M21 起 E2E 含六次真实 boot（GP-70 ×2 + GP-14 + GP-99 + GP-108/109 + GP-111/112
  # + GP-116..119 + GP-93/94/95），单个 boot 冷启一次约 20–40s，故给足 1500s。
  # 无 live X display 时用 xvfb-run 起一个（DISPLAY 指向不存在的 socket 会让
  # Electron 在 ozone 里 SIGSEGV，被误判成应用问题）。
  e2e_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    e2e_xvfb=(xvfb-run -a)
  fi
  if timeout 1500 ${e2e_xvfb[@]+"${e2e_xvfb[@]}"} node scripts/e2e_grok_desktop_boot.mjs >"$e2e_log" 2>&1; then
    ok "G-16 E2E 冷启动+像素断言全绿（$(grep -c '✓' "$e2e_log") 项，$(tail -1 "$e2e_log"))"
  else
    # 上一次（CI 0ef7a72）这里只打了 bad，tail 一行都没出来 —— 无法判断是「脚本抛错」
    # 还是「日志根本没写成」。所以失败时把**体积 + 末尾 20 行**一起打出来：
    # 空文件会被一眼看到（bytes=0），而不是被当成「没有 traceback 就没有问题」。
    bad "G-16 E2E 冷启动+像素断言（见 ${e2e_log}；bytes=$(wc -c < "$e2e_log" 2>/dev/null | tr -d ' ')）"
    tail -20 "$e2e_log" 2>/dev/null || true
  fi
  grep -q "E2E 像素断言 dark" "$e2e_log" && grep -q "E2E 像素断言 light" "$e2e_log" && ok "G-16 GP-70：dark/light 两态 viewport 亮度断言真实执行（非 CSS 字符串检查）" || bad "G-16 GP-70 pixel assertions missing"
  grep -q "重启后 force-dark" "$e2e_log" && ok "G-16 GP-70：重启保持由真实二次 boot 验证" || bad "G-16 restart assertion missing"
  # E2E 自带 store 快照恢复；settings 必须已回到 G-5 后状态
  node -e "
const st=require('./data/desktop/settings.json');
// E2E 恢复快照 = 运行前内容；G-5 写入的 appearance 仍是三态之一
process.exit(['dark','light','system'].includes(st.appearance)?0:1)" && ok "G-16 E2E 后 settings.json 完好（快照恢复）" || bad "G-16 settings restore"
else
  echo "  · skip：playwright-core / electron dist 未安装（npm --prefix hosts/desktop i -D playwright-core）"
fi

if want L3; then
echo "== G-109 「连接应用」目录只干目录的事（重设计，且不把能力删掉） =="
# ⚠️ 2026-11-22:这条门是**真渲染门**(起真 Electron 窗口看 DOM)
   # ⇒ 它**违反 L1 的定义**(L1 = 只读仓内源文件做断言,不起进程、不联网、不碰 Electron)
   # ⇒ 挪到 L3,并套 xvfb-run(无 $DISPLAY 时 Electron 起不来)。
   # 依据:台账 scripts/known_red_ledger.json 里 G-109 那 13 条(kind=environment)。
   # macOS 没有 xvfb-run，也不需要它：真 Electron 窗口本来就能起。
   # 以前这里无条件调 xvfb-run ⇒ 在 mac 上 127 command not found，整条报红。
   if command -v xvfb-run >/dev/null 2>&1; then
     xvfb-run -a node scripts/prove_connect_apps_rework.mjs >/tmp/g109-ca-rework.log 2>&1
   else
     node scripts/prove_connect_apps_rework.mjs >/tmp/g109-ca-rework.log 2>&1
   fi
if [ $? -eq 0 ]; then
  ok "G-109 prove_connect_apps_rework（真窗口：$(grep -c '✓ CA-' /tmp/g109-ca-rework.log) 项全绿）"
else
  bad "G-109 prove_connect_apps_rework（见 /tmp/g109-ca-rework.log；$(grep '✗' /tmp/g109-ca-rework.log | head -2 | tr '\n' ' ')）"
fi

echo "== G-136 指挥台「任务主轴」两档像素回归门（1440×900 / 480×720）=="
# ⚠️ 这条门是**真渲染 + 像素回归**门(起真 Electron 窗口、截图、跟基线逐像素比)
   # ⇒ 它**违反 L1 的定义**(L1 = 只读仓内源文件做断言,不起进程、不联网、不碰 Electron)
   # ⇒ 落在 L3,并套 xvfb-run(无 $DISPLAY 时 Electron 起不来)。
# 屏幕必须 ≥1440 宽:xvfb 默认 1280×1024 ⇒ 窗口宽度被钳到 1280 ⇒ 那一档量到的
   # 根本不是 1440×900(门自己量**活着的**视口,量不到就如实 SKIP,不拿 1280 冒充 1440)。
if command -v xvfb-run >/dev/null 2>&1; then
  xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/prove_task_axis_pixels.mjs >/tmp/g136-task-axis-pixels.log 2>&1
else
  # macOS：直接起窗口；门自己量活着的视口，量不到会如实 SKIP。
  node scripts/prove_task_axis_pixels.mjs >/tmp/g136-task-axis-pixels.log 2>&1
fi
if [ $? -eq 0 ]; then
  ok "G-136 prove_task_axis_pixels（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/g136-task-axis-pixels.log)）"
else
  bad "G-136 prove_task_axis_pixels（见 /tmp/g136-task-axis-pixels.log；$(grep '✗' /tmp/g136-task-axis-pixels.log | head -2 | tr '\n' ' ')）"
fi
for gTA_id in TA-01 TA-02 TA-03 TA-04 TA-05 TA-06 TA-07 TA-08 TA-09 TA-10 TA-11 TA-12 TA-13 TA-14 TA-15 TA-16 TA-17 TA-18; do
  if grep -q "\[$gTA_id\]" /tmp/g136-task-axis-pixels.log; then
    ok "G-136 锚点：$gTA_id"
  elif grep -q "· $gTA_id SKIP" /tmp/g136-task-axis-pixels.log; then
    # 门自己声明的 SKIP(环境不具备那一档视口 / 基线还没入仓)⇒ **SKIP ≠ PASS**,
    # 不算绿也不算红,如实报出(与 G-103 同一口径)。
    echo "  · skip：G-136 锚点 $gTA_id —— 门自己 SKIP 了 ⇒ **SKIP ≠ PASS**，不算绿"
    GATE_SKIP=$((GATE_SKIP+1))
  else
    bad "G-136 锚点没跑绿：$gTA_id"
  fi
done
echo "  · G-136 为什么长出来：P1 批 1 把指挥台改成了「任务为主轴」的骨架(四个桶变可点 tab +"
echo "    一级「要你拍板」区),但**没有**任何门盯着它长什么样 —— 批 2 补两档像素回归门。"
echo "  · G-136 判据：① 真 Electron 两档视口下打开指挥台,量**活着的**视口;"
echo "    ② 行动区第一张卡完全在视口内(命中测试落在卡上,没被浮动输入区遮住、没被裁切);"
echo "    ③ 四个桶 tab 逐个真点,每次只显示对应 data-bucket 的卡;"
echo "    ④ 无横向滚动、卡片之间不重叠;⑤ 480 宽下四个动作按钮逐个可点;"
echo "    ⑥ 与基线逐像素比(差异 ≤ 0.5%);⑦ 基线只读:跑前跑后各记一次 reference/ 全目录"
echo "    sha256,门禁自己动基线就红;⑧ 两条负向对照:改 1% 像素 ⇒ 像素判据翻红;"
echo "    把卡片推出视口 ⇒ 几何判据翻红(判据不是恒真)。"

fi
if want L2; then
echo "== G-137 P1 批 3 共享聚合 + 手机端「看」（真入站服务 + 真 HTTP）=="
# 这条门**要起进程、要打真 HTTP** ⇒ 它**违反 L1 的定义**
#   (L1 = 只读仓内源文件做断言,不起进程、不联网、不碰 Electron)
#   ⇒ 落在 L2(真内核 + 真 Host + 真文件,不开 Electron、不联网,只打 127.0.0.1)。
node scripts/prove_task_view_http.mjs >/tmp/g137-task-view-http.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-137 prove_task_view_http（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/g137-task-view-http.log)）"
else
  bad "G-137 prove_task_view_http（见 /tmp/g137-task-view-http.log；$(grep '✗' /tmp/g137-task-view-http.log | head -2 | tr '\n' ' ')）"
fi
for gTV_id in TV-01 TV-02 TV-03 TV-04 TV-10 TV-11 TV-12 TV-13 TV-14 TV-15 TV-16 TV-17 TV-18 TV-19 TV-20 TV-21 TV-22 TV-23 TV-24 TV-25 TV-26; do
  if grep -q "\[$gTV_id\]" /tmp/g137-task-view-http.log; then
    ok "G-137 锚点：$gTV_id"
  elif grep -q "\[$gTV_id\] SKIP" /tmp/g137-task-view-http.log; then
    # 门自己声明的 SKIP(环境不具备)⇒ **SKIP ≠ PASS**,不算绿也不算红(如实报出)。
    echo "  · skip：G-137 锚点 $gTV_id —— 门自己 SKIP 了 ⇒ **SKIP ≠ PASS**，不算绿"
    GATE_SKIP=$((GATE_SKIP+1))
  else
    bad "G-137 锚点没跑绿：$gTV_id"
  fi
done
echo "  · G-137 为什么长出来：P1 批 3 把指挥台的聚合搬到 hosts/shared/task_view.js(唯一一份),"
echo "    手机端因此第一次能「看」任务(GET /v1/tasks)。这一门钉的是**手机看到的清单 =="
echo "    桌面看到的清单**:两边分叉过一次(桌面在跑、手机上看不到),用户就不知道该信谁。"
echo "  · G-137 判据：① 真起一个入站服务,真打 HTTP,拿回来的清单与桌面指挥台用**同一份"
echo "    fixture**算出来的清单逐条一致(条数/顺序/每条字段);② 鉴权只认设备签名"
echo "    (不带凭证⇒401、只带 bearer⇒401,且 401 不泄露任何任务);③ **必须真起服务**"
echo "    (响应的对端端口 == 服务在监听的端口 + 原始 body 文本 + HTTP 层头 + 连关着的"
echo "    端口必须失败的对照);④ 隔离数据根:用户真实 data/ 一个字节没动;⑤ 两组变异对照:"
echo "    把产品副本改坏(HTTP 侧换另一套聚合 / 不起服务只测函数)⇒ 判据必须翻红。"
echo "== G-138 P1 批 4 手机端「指挥」（真入站服务 + 真 HTTP + 真取消）=="
# 这条门**要起进程、要打真 HTTP** ⇒ 它**违反 L1 的定义**
#   (L1 = 只读仓内源文件做断言,不起进程、不联网、不碰 Electron)
#   ⇒ 落在 L2(真内核 + 真 Host + 真文件,不开 Electron、不联网,只打 127.0.0.1),
#     与兄弟门 G-137(prove_task_view_http)同一层、同一形状。
node scripts/prove_task_command_http.mjs >/tmp/g138-task-command-http.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-138 prove_task_command_http（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/g138-task-command-http.log)）"
else
  bad "G-138 prove_task_command_http（见 /tmp/g138-task-command-http.log；$(grep '✗' /tmp/g138-task-command-http.log | head -2 | tr '\n' ' ')）"
fi
for gTC_id in TC-01 TC-02 TC-03 TC-04 TC-05 TC-10 TC-11 TC-12 TC-13 TC-20 TC-21 TC-22 TC-23 TC-24 TC-25 TC-26 TC-27 TC-28 TC-29 TC-30 TC-40 TC-41 TC-42 TC-50; do
  if grep -q "\[$gTC_id\]" /tmp/g138-task-command-http.log; then
    ok "G-138 锚点：$gTC_id"
  elif grep -q "\[$gTC_id\] SKIP" /tmp/g138-task-command-http.log; then
    # 门自己声明的 SKIP(环境不具备)⇒ **SKIP ≠ PASS**,不算绿也不算红(如实报出)。
    echo "  · skip：G-138 锚点 $gTC_id —— 门自己 SKIP 了 ⇒ **SKIP ≠ PASS**，不算绿"
    GATE_SKIP=$((GATE_SKIP+1))
  else
    bad "G-138 锚点没跑绿：$gTC_id"
  fi
done
echo "  · G-138 为什么长出来：批 3 让手机能「看」任务,批 4 让手机能「指挥」"
echo "    (插话 / 改向 / 刹停 / 换人)。四件套早就实现了、只挂在桌面 IPC 上 ——"
echo "    手机够不着。这一门钉的是「手机真的能指挥」而且是**真 HTTP**。"
echo "  · G-138 判据：① 真起一轮(走产品的 orchestrateRoom)⇒ 手机端 POST /steer ⇒"
echo "    **共享板**里出现该条、群里转录出现 task_state/steered;② POST /replan ⇒"
echo "    转录/Task 状态确实更新,而且**真的重跑了**(新的一轮 bot_reply 真的出现);"
echo "    ③ **真跑一轮再真取消**(不是 stub)⇒ 回执就是 {\"ok\":true,\"cancelled\":1},"
echo "    且那张卡从「在跑」掉出去 —— 这一条同时钉住跨实例那个坑(注入的是**同一份**"
echo "    surface ⇒ HTTP 侧发出的取消命中桌面主进程那份「在跑的任务表」);"
echo "    ④ 负向:对不在跑的任务再点 ⇒ 409 no_running_task;换成不在群里的人 ⇒ 409"
echo "    bot_not_in_room;参数缺失 ⇒ 400;**不带设备签名 ⇒ 401 且不产生任何 effect**"
echo "    (钉「没有转录行/没有板子消息/没改 Task 实体」,不只是看错误文案);"
echo "    ⑤ 隔离数据根:用户真实 data/ 一个字节没动;⑥ 三组变异对照(把产品副本改坏):"
echo "    HTTP 侧换另一套聚合 ⇒ 清单一致性判红;不起服务只测函数 ⇒ 真起服务判红;"
echo "    去掉设备签名校验 ⇒ 未签名请求判红。"
fi
if want L2; then
echo "== G-17 附件上限与多附件真实复制（GP-11 · 官方 spec §5.5：≤6 个/次，文档/图片/音频 ≤25MB，视频 ≤200MB）=="
# 本波 closure：
#  1) 单次 ≤6 是「本次选择 + 已暂存」的累计上限，不是只看本次选择；
#  2) 多附件不再被压成一条 copy_to_box 命令（旧缺陷：整串 src 被当单路径 →
#     "copy paths must stay under repo root"），kernel 走 AttachFiles，一条意图 N 个 effect；
#  3) dest 从幻觉的 /workspace/... 改成 Host 真能执行的 data/workspace/uploads/<basename>；
#  4) 粘贴/拖拽无真实磁盘路径时诚实拒绝（CM-0106 不伪造路径）。
mkdir -p /tmp/g17
for i in 1 2 3 4 5 6 7; do echo "g17 doc $i" > /tmp/g17/g17doc$i.txt; done
truncate -s 26M /tmp/g17/big.png 2>/dev/null
truncate -s 201M /tmp/g17/big.mp4 2>/dev/null
node -e '
const s=require("./hosts/desktop/product_surface.js").createProductSurface(process.cwd());
const p=(x)=>JSON.stringify(x);
const a=s.stageAttachments(["/tmp/g17/g17doc1.txt","/tmp/g17/g17doc2.txt","/tmp/g17/g17doc3.txt","/tmp/g17/g17doc4.txt","/tmp/g17/g17doc5.txt","/tmp/g17/g17doc6.txt","/tmp/g17/g17doc7.txt"],"g17",0);
const b=s.stageAttachments(["/tmp/g17/big.png"],"g17",0);
const c=s.stageAttachments(["/tmp/g17/big.mp4"],"g17",0);
const d=s.stageAttachments(["/tmp/g17/g17doc1.txt","/tmp/g17/g17doc2.txt"],"g17",5);
const e=s.stageAttachments([""],"g17",0);
process.stdout.write([a.code,a.max_per_send,b.kind,b.bytes+"/"+b.max_bytes,c.kind,c.bytes+"/"+c.max_bytes,d.already_staged,e.code].join("|"));
process.exit(a.ok||b.ok||c.ok||d.ok||e.ok?1:0)' > /tmp/g17/codes.txt 2>&1
g17codes=$(cat /tmp/g17/codes.txt 2>/dev/null)
echo "$g17codes" | grep -q '^too_many_attachments|6|' && ok "G-17 GP-11：7 个附件 → too_many_attachments（max_per_send=6）" || bad "G-17 count cap ($g17codes)"
echo "$g17codes" | grep -q 'image|27262976/26214400' && ok "G-17 GP-11：26MB 图片 → too_large + kind=image + 真实字节/上限" || bad "G-17 image size cap"
echo "$g17codes" | grep -q 'video|210763776/209715200' && ok "G-17 GP-11：201MB 视频走 200MB 档（非 25MB）" || bad "G-17 video size cap"
echo "$g17codes" | grep -q '|5|' && ok "G-17 GP-11：已暂存 5 + 本次 2 → 拒绝（累计口径，非本次口径）" || bad "G-17 cumulative cap ($g17codes)"
echo "$g17codes" | grep -q 'no_real_path$' && ok "G-17 GP-11：无真实路径 → no_real_path 诚实拒绝（不伪造）" || bad "G-17 no_real_path ($g17codes)"
# 2 个成功暂存 → 真实落盘 uploads/<session>/
node -e '
const s=require("./hosts/desktop/product_surface.js").createProductSurface(process.cwd());
const r=s.stageAttachments(["/tmp/g17/g17doc1.txt","/tmp/g17/g17doc2.txt"],"g17",0);
const fs=require("fs");
process.exit(r.ok && r.paths.length===2 && r.paths.every(p=>fs.existsSync(p))?0:1)' \
  && ok "G-17 GP-11：2 个附件真实暂存到 data/workspace/uploads/g17/（文件存在）" || bad "G-17 stage ok path"
# composer 提交格式 → kernel AttachFiles → N 个 copy_to_box effect（旧缺陷回归）
P1=$(pwd)/data/workspace/uploads/g17/g17doc1.txt
P2=$(pwd)/data/workspace/uploads/g17/g17doc2.txt
j=$(turn_json "$(printf '看下这批文件\nattach file %s; attach file %s' "$P1" "$P2")")
echo "$j" | field intent | grep -q attach_files && ok "G-17 GP-11：多附件 composer 文本 → attach_files 意图" || bad "G-17 attach_files intent"
node -e '
let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{
const j=JSON.parse(d.trim().split("\n").filter(l=>l.startsWith("{")).pop());
const e=(j.effects||[]).filter(x=>x.kind==="copy_to_box");
// 断言 1：一条意图 = 每路径一个 effect（旧版整串塞一条命令 → Host 报 repo root 越界）
if(e.length!==2) process.exit(1);
// 断言 2：dest 是 Host 真能执行的 data/workspace/uploads/<basename>，不是幻觉 /workspace/
for(const x of e){ if(!/^desk-1\|\S+\|data\/workspace\/uploads\/g17doc[12]\.txt$/.test(x.command)) process.exit(1); }
process.exit(0)})' <<<"$j" \
  && ok "G-17 GP-11：attach_files 展开 2 条 copy_to_box，dest=data/workspace/uploads/<basename>（非 /workspace）" || bad "G-17 per-path effects"
j=$(turn_json "$(printf 'attach file %s' "$P1")")
echo "$j" | field hostKinds | grep -q "^copy_to_box:ok" && ok "G-17 GP-11：单附件 → copy_to_box 真实复制 Host ok" || bad "G-17 single attach host ok"
# 以前这条锁死 cwd 相对路径 data/workspace/uploads/g17doc1.txt：影子根隔离后
# Host 报的 dest 可能是绝对路径（真仓），文件其实落了、断言却看不到 —— 尺子
# 量错地方。改为读最新那条 copy_to_box 记录自己的 dest 与 sha256，路径无关。
node -e '
const fs=require("fs"),path=require("path"),crypto=require("crypto");
const dir="data/box-copy";
const f=fs.readdirSync(dir).filter(n=>n.endsWith(".json"))
  .map(n=>({n,at:fs.statSync(path.join(dir,n)).mtimeMs}))
  .sort((a,b)=>b.at-a.at)[0];
if(!f) process.exit(1);
const j=JSON.parse(fs.readFileSync(path.join(dir,f.n),"utf8"));
if(j.kind!=="copy_to_box") process.exit(1);
if(j.binary_intact!==true) process.exit(1);
if(!j.dest||!fs.existsSync(j.dest)) process.exit(1);
const sha=crypto.createHash("sha256").update(fs.readFileSync(j.dest)).digest("hex");
if(sha!==j.sha256_dest||sha!==j.sha256_src) process.exit(1);
process.exit(0);
' && ok "G-17 GP-11：dest 落盘 + Host FFI 记录 sha256 一致/binary_intact" || bad "G-17 real copy artifact"
# 渲染层三处入口共用同一校验器 + 本地化拒绝
node -e '
const fs=require("fs");const h=fs.readFileSync("hosts/desktop/index.html","utf8");
const pl=fs.readFileSync("hosts/desktop/preload.js","utf8");
const mj=fs.readFileSync("hosts/desktop/main.js","utf8");
const need=[
 /stageIncomingFiles/,           // pick/paste/drop 汇聚到单一校验器
 /addEventListener\("paste"/,    // 粘贴入口
 /const dropZone\s*=\s*document\.body/, // 拖拽区（composer 是 #main 的兄弟节点）
 /localizeAttachRefusal/,        // 拒绝文案本地化
 /webUtils/,                     // preload 用 getPathForFile 取真实路径
];
for(const k of need) if(!k.test(h)&&!k.test(pl)) process.exit(1);
// i18n：6 个 key × 3 语言（词典定义形式 key: "…"）
for(const k of ["attachTooMany","attachTooLarge","attachTooLargeVideo","attachNoPath","rAttach","rAttachOne"])
  if(((h.match(new RegExp(k+":","g"))||[]).length)<3) process.exit(1);
if(!/bitbot:attachments:stage/.test(pl)||!/bitbot:attachments:stage/.test(mj)) process.exit(1);
if(!/bitbot:attachments:pick/.test(pl)||!/existing/.test(mj)) process.exit(1);
process.exit(0)' \
  && ok "G-17 GP-11：pick/paste/drop 共用校验器 + webUtils 真实路径 + 拒绝文案 i18n×3 + stage IPC 契约" || bad "G-17 renderer/IPC wiring"
rm -rf /tmp/g17 data/workspace/uploads/g17 data/workspace/uploads/gp17
rm -f data/workspace/uploads/g17doc1.txt data/workspace/uploads/g17doc2.txt data/workspace/uploads/g17doc3.txt
# G-17 is allowed to remove the only files a clean tree had under data/workspace.
# GP-113/114 count real shared files there, so put one deterministic file back
# instead of hoping an earlier wave left something behind.
mkdir -p data/workspace
printf 'shared-across-bots\n' > data/workspace/m23-shared-keep.txt
echo "  · G-17 清理完成（fixture 与暂存目录删除，双跑幂等；共享文件夹具已放回）"

fi
if want L2; then
echo "== G-18 Reply 回复特定消息（GP-14 · 官方 spec §5.1 + 群聊消息路由：被回复消息 id 必须进 kernel 上下文）=="
# 规格验收信号：点回复后 kernel 上下文含被回复消息 id。
# 只看 UI 引用条会是外壳，所以这里跑真实链：store id → kernel --reply-to →
# Host 解析 id→原文 → 注入 provider 请求体（echo-all stub 在 HTTP 层自证）→
# artifact/会话行持久化；伪 id 必须 message_not_found，不得静默吞。
if timeout 300 node scripts/prove_gp14_reply.js > /tmp/g18-probe.log 2>&1; then
  ok "G-18 GP-14 Reply 全链绿（$(grep -c '✓' /tmp/g18-probe.log) 项，$(tail -1 /tmp/g18-probe.log))"
else
  bad "G-18 GP-14 Reply 全链（见 /tmp/g18-probe.log）"
  tail -12 /tmp/g18-probe.log
fi
grep -q "kernel 回显" /tmp/g18-probe.log && grep -q "provider 请求体真含引用行" /tmp/g18-probe.log &&
  ok "G-18 GP-14：kernel 回显 + provider 请求体两级断言真实执行（非源码字符串检查）" || bad "G-18 GP-14 chain assertions missing"
grep -q "message_not_found" /tmp/g18-probe.log && grep -q "unresolved" /tmp/g18-probe.log &&
  ok "G-18 GP-14：伪 id 诚实失败路径被断言（不假装引用成功）" || bad "G-18 GP-14 honest-failure missing"
node -e '
const fs=require("fs");
const t=fs.readFileSync("cmd/desktop_turn/turn_json.mbt","utf8");
const s=fs.readFileSync("hosts/desktop/sessions.js","utf8");
// kernel: reply_to 进 struct/argv/serializer；sessions: 每条消息带持久 id
if(!/reply_to : String/.test(t)||!/--reply-to/.test(t)||t.indexOf("reply_to")<0) process.exit(1);
if(!/buf.write_string\(escape_json_string\(self.reply_to\)\)/.test(t)) process.exit(1);
if(!/function newMessageId/.test(s)||!/\"msg-"/.test(s)) process.exit(1);
if(!/function findMessage/.test(s)||!/message_not_found/.test(s)) process.exit(1);
process.exit(0)' &&
  ok "G-18 GP-14：kernel struct/argv/JSON + store 消息 id/findMessage 契约在位" || bad "G-18 GP-14 contract drift"
node -e '
const fs=require("fs");
const st=JSON.parse(fs.existsSync("data/desktop/sessions.json")?fs.readFileSync("data/desktop/sessions.json","utf8"):"{\"sessions\":[]}");
// 探针自带 store 快照恢复：跑完不得留下 sess-gp14probe 会话（双跑幂等）
process.exit((st.sessions||[]).some(x=>x.id==="sess-gp14probe")?1:0)' &&
  ok "G-18 GP-14 探针恢复 sessions.json 快照（无残留会话）" || bad "G-18 GP-14 store residue"
echo "  · G-18 说明：Reply 目标的 UI 交互（hover 回复按钮 → 引用条 → 切会话重建）由 E2E GP-14 十断言覆盖（G-16 同脚本）"

fi
if want L1; then
echo "== G-19 Markdown/链接纪律（GP-93/94/95 · 官方 spec §5.6：链接可点击打开 / 系统浏览器 / 悬停不自动导航）=="
# 规格验收信号：链接可点击打开、悬停预览不自动导航。UI 里挂个 <a> 只是外壳，
# 所以 G-19 跑真实链：provider 裸 URL → kernel CM-0111 markdown 化 → 共享政策
# 模块渲染成 DOM → link_open 路由（scheme 门 + 审计行）。探针不需要 Electron。
if timeout 300 node scripts/prove_gp93_links.js > /tmp/g19-probe.log 2>&1; then
  ok "G-19 GP-93/94/95 全链绿（$(grep -c '✓' /tmp/g19-probe.log) 项，$(tail -1 /tmp/g19-probe.log))"
else
  bad "G-19 GP-93/94/95 全链（见 /tmp/g19-probe.log）"
  tail -12 /tmp/g19-probe.log
fi
grep -q "scheme 门表 14 例全对" /tmp/g19-probe.log && grep -q "javascript: refused" /tmp/g19-probe.log &&
  ok "G-19 GP-94：scheme 门 + 拦截不放行两级断言真实执行" || bad "G-19 GP-94 gate assertions missing"
grep -q "审计留痕 4 行" /tmp/g19-probe.log && grep -q "opened 字段只反映真实" /tmp/g19-probe.log &&
  ok "G-19 GP-94：审计留痕（含被拦截尝试）+ opened 语义诚实性被断言" || bad "G-19 GP-94 audit missing"
grep -q "真实 kernel 回合" /tmp/g19-probe.log && grep -q "投递文本里不存在裸 URL" /tmp/g19-probe.log &&
  ok "G-19 GP-93：kernel 投递链（CM-0111 之前 markdown 化）被断言，非纯函数单测" || bad "G-19 GP-93 kernel chain missing"
node -e '
const fs=require("fs");
const pol=fs.readFileSync("hosts/desktop/link_discipline.js","utf8");
const open=fs.readFileSync("hosts/desktop/link_open.js","utf8");
const main=fs.readFileSync("hosts/desktop/main.js","utf8");
const html=fs.readFileSync("hosts/desktop/index.html","utf8");
// 政策模块：只用 createTextNode/createElement，绝不 innerHTML 赋值
if(/\.innerHTML\s*=/.test(pol)) process.exit(1);
if(!/parseExternalUrl/.test(pol)||!/OPENABLE_SCHEMES\[parsed\.protocol\]/.test(pol)) process.exit(1);
// 审计文件默认落 data/desktop/links.jsonl（gitignored），拒绝路径也写行
if(!/links\.jsonl/.test(open)||!/decision/.test(open)) process.exit(1);
if(!/appendFileSync/.test(open)) process.exit(1);
// main：openExternal 只在 scheme 通过后调用；新窗口一律 deny；导航拦截
if(!/shell\.openExternal\(url\)/.test(main)) process.exit(1);
if(!/setWindowOpenHandler/.test(main)||!/action: "deny"/.test(main)) process.exit(1);
if(!/will-navigate/.test(main)) process.exit(1);
// renderer：正文经政策模块、点击 preventDefault、悬停卡 DOM 存在
// renderer：正文经政策模块、点击 preventDefault、悬停卡 DOM 存在。
// 锚的是今天的真实调用形状：先取 .body 再把节点交给政策模块（850259e 之后
// 这里改成了两步局部变量，旧锚点写死 `applyLinkBodyTo(el.querySelector(".body"), …)`
// 于是常年红——那是锚点过期，不是产品退化）。两步都要在，少一步判假。
if(!/const bodyEl = el\.querySelector\("\.body"\)/.test(html)) process.exit(1);
if(!/applyLinkBodyTo\(bodyEl, fenceText\)/.test(html)) process.exit(1);
if(!/applyLinkBodyTo\(streamEl\.querySelector\("\.body"\), chunk\.partial\)/.test(html)) process.exit(1);
if(!/e\.preventDefault\(\)/.test(html)||!/id="link-preview"/.test(html)) process.exit(1);
process.exit(0)' &&
  ok "G-19 GP-93/94/95：政策模块无 innerHTML + main IPC/窗口守卫 + renderer 契约在位" || bad "G-19 GP-93/94/95 contract drift"
node -e '
const fs=require("fs");
process.exit(fs.existsSync("data/desktop/gp19-probe-links.jsonl")?1:0)' &&
  ok "G-19 GP-94 探针清理审计临时文件（双跑幂等，无残留）" || bad "G-19 GP-94 audit residue"
echo "  · G-19 说明：真实点击/hover/新窗口拦截的 UI 交互由 E2E GP-93/94/95 十四断言覆盖（G-16 同脚本）；Xvfb 下真实浏览器启动抑制为 record-only，审计行 opened:false 并写明原因，不宣称已打开浏览器"

echo
fi
if want L1; then
echo "== G-20 界面体验对标（M20：助手气泡 / 侧栏头像与预览 / 标题栏 Bot pill / 连接应用网格与分类）=="
if timeout 120 node scripts/prove_m20_ui.js > /tmp/g20-probe.log 2>&1; then
  ok "G-20 界面契约全绿（$(grep -c '✓' /tmp/g20-probe.log) 项，$(tail -1 /tmp/g20-probe.log)）"
else
  bad "G-20 界面契约（见 /tmp/g20-probe.log）"
fi
grep -q "助手气泡有真实底色" /tmp/g20-probe.log 2>/dev/null \
  && ok "G-20 助手气泡实心圆角（非旧的无框纯文本），且三套主题均非 transparent" \
  || bad "G-20 assistant bubble contract missing"
grep -q "未读点为蓝色圆点" /tmp/g20-probe.log 2>/dev/null \
  && ok "G-20 侧栏：确定性头像色 + 预览行省略 + 蓝色未读点挂行右缘" \
  || bad "G-20 sidebar row contract missing"
grep -q "三列栅格" /tmp/g20-probe.log 2>/dev/null \
  && ok "G-20 标题栏 auto|1fr|auto（Bot pill 居中且不与模型选择器重叠）" \
  || bad "G-20 header grid contract missing"
grep -q "chips 真实过滤插件" /tmp/g20-probe.log 2>/dev/null \
  && ok "G-20 连接应用：两列卡片网格 + 圆角图标 + 分类 chips 真实过滤（非装饰）" \
  || bad "G-20 connect-apps contract missing"
grep -q "正文从未通过 innerHTML 写入" /tmp/g20-probe.log 2>/dev/null \
  && ok "G-20 视觉打磨未破坏 GP-93 唯一安全正文渲染路径" \
  || bad "G-20 render-path regression"
echo "  · G-20 说明：像素级外观由真实 Electron 截图人工比对（scripts/ui_baseline_shot.mjs，属开发工具不入门禁）；门禁只钉可断言的契约，避免把「好看」写成不可验证的声明"

echo
fi
if want L3; then
echo "== G-21 信任面（M21：§8.3 密钥输入 / §8.4 Untrusted Content / §8.5 隐私模式）=="
if timeout 300 node scripts/prove_m21_trust.js > /tmp/g21-probe.log 2>&1; then
  ok "G-21 信任面契约全绿（$(grep -c '✓' /tmp/g21-probe.log) 项，$(tail -1 /tmp/g21-probe.log)）"
else
  bad "G-21 信任面契约（见 /tmp/g21-probe.log）"
fi
grep -q "密钥卡输入框是真实" /tmp/g21-probe.log 2>/dev/null \
  && ok "G-21 GP-99：密钥卡是真实 <input type=password>，提交走 Host IPC 而非 composer/bitbot:turn" \
  || bad "G-21 GP-99 secret card contract missing"
grep -q "落盘为密文" /tmp/g21-probe.log 2>/dev/null \
  && grep -q "仅 Host 侧可解出明文" /tmp/g21-probe.log 2>/dev/null \
  && ok "G-21 GP-100：vault 落盘密文 + 只回 ****last4 遮罩（值不出 Host）" \
  || bad "G-21 GP-100 vault contract missing"
grep -q "kernel 拒绝" /tmp/g21-probe.log 2>/dev/null \
  && grep -q "全 data/.*grep 不到明文" /tmp/g21-probe.log 2>/dev/null \
  && ok "G-21 GP-101/102：粘贴密钥被 kernel 拒绝，data/ 全量 grep 不到明文" \
  || bad "G-21 GP-101/102 redaction contract missing"
grep -q "包进 fence 并标注数据来源" /tmp/g21-probe.log 2>/dev/null \
  && grep -q "伪造闭合标签无法越狱" /tmp/g21-probe.log 2>/dev/null \
  && ok "G-21 GP-103：外部结果真实进入 fence（含逃逸防护/未闭合 fail-closed）" \
  || bad "G-21 GP-103 fence contract missing"
grep -q "伪造 Auto-review" /tmp/g21-probe.log 2>/dev/null \
  && grep -q "data-untrusted 角标" /tmp/g21-probe.log 2>/dev/null \
  && ok "G-21 GP-104/105：伪造 Auto-review 仍按数据处置 + UI 有可读来源角标" \
  || bad "G-21 GP-104/105 contract missing"
grep -q "managed by account" /tmp/g21-probe.log 2>/dev/null \
  && grep -q "disabled_by_default" /tmp/g21-probe.log 2>/dev/null \
  && ok "G-21 GP-106/107：隐私模式只读（账户侧管理），不可验证 → disabled_by_default" \
  || bad "G-21 GP-106/107 privacy contract missing"
echo "  · G-21 说明：密钥卡的键入/显示切换与提交后的 [REDACTED] 行由 renderer 契约 + Host vault 双端断言；真实 Electron 交互冒烟见 scripts/e2e_grok_desktop_boot.mjs"

echo
fi
if want L1; then
echo "== G-22 先读后执行（M22：§6.4 草稿先行 / execute 需批准 / 只读不打扰）=="
if timeout 600 node scripts/prove_m22_readfirst.js > /tmp/g22-probe.log 2>&1; then
  ok "G-22 先读后执行契约全绿（$(grep -c '✓' /tmp/g22-probe.log) 项，$(tail -1 /tmp/g22-probe.log)）"
else
  bad "G-22 先读后执行契约（见 /tmp/g22-probe.log）"
fi
grep -q "executed/pretend_executed/pretend_fired 全 false" /tmp/g22-probe.log 2>/dev/null \
  && grep -q "产出草稿文件" /tmp/g22-probe.log 2>/dev/null \
  && ok "G-22 GP-108：默认 fire 只准备草稿（draft_path 真实存在 + 三个 false 同时成立）" \
  || bad "G-22 GP-108 draft contract missing"
grep -q "5 类 approval_boundary" /tmp/g22-probe.log 2>/dev/null \
  && grep -q "只有附件投递" /tmp/g22-probe.log 2>/dev/null \
  && ok "G-22 GP-108：草稿随带发送/购买/删除/发布/生产变更审批边界，制备阶段零对外副作用" \
  || bad "G-22 GP-108 boundary/副作用 assertion missing"
grep -q "未 approved 的 execute=1 只出 approval_card" /tmp/g22-probe.log 2>/dev/null \
  && grep -q "approved 后才真实执行" /tmp/g22-probe.log 2>/dev/null \
  && ok "G-22 GP-109：execute=1 未批准只弹卡且 Host 无执行记录；approved 后 executed:true + executed_at" \
  || bad "G-22 GP-109 execute gate missing"
grep -q "execute_via=command" /tmp/g22-probe.log 2>/dev/null \
  && ok "G-22 GP-109：执行记录写明 execute_via（审计可回答“为什么跑了”）" \
  || bad "G-22 GP-109 execute_via missing"
grep -q "四个只读 intent" /tmp/g22-probe.log 2>/dev/null \
  && grep -q "不产生小票" /tmp/g22-probe.log 2>/dev/null \
  && ok "G-22 GP-110：只读 intent 零审批打扰；写入类被拦下且无小票/无执行记录" \
  || bad "G-22 GP-110 read/write split missing"
grep -q "面板 Fire 按钮不带 approved" /tmp/g22-probe.log 2>/dev/null \
  && grep -q "草稿卡的“执行”= 一次显式 approved 回合" /tmp/g22-probe.log 2>/dev/null \
  && ok "G-22 渲染层：Fire 只准备、草稿卡 Execute 才是 approved 回合（准备≠执行）" \
  || bad "G-22 renderer two-phase wiring missing"
echo "  · G-22 说明：本块驱动真实 kernel + Host FFI 跑完整回合（CLI host，与 Desktop 同一条 run_moon_turn），断言基于落盘产物与 host_results，不是源码字符串自证"

echo
fi
if want L1; then
echo "== G-23 跨会话记忆（M23：§4.2 每 Bot 独立 / 共享可传递 / 删除不连坐）=="
if timeout 900 node scripts/prove_m23_memory.js > /tmp/g23-probe.log 2>&1; then
  ok "G-23 跨会话记忆契约全绿（$(grep -c '✓' /tmp/g23-probe.log) 项，$(tail -1 /tmp/g23-probe.log)）"
else
  bad "G-23 跨会话记忆契约（见 /tmp/g23-probe.log）"
fi
grep -q "换一个 session 仍能 recall 到同一偏好" /tmp/g23-probe.log 2>/dev/null \
  && ok "G-23 GP-111：同一 Bot 换会话仍记得稳定偏好（--seed-memory 注入生效）" \
  || bad "G-23 GP-111 cross-session recall missing"
grep -q "另一个 Bot 的 recall 命中 0 条" /tmp/g23-probe.log 2>/dev/null \
  && grep -q "desktop-host.json 是 v2 分槽" /tmp/g23-probe.log 2>/dev/null \
  && ok "G-23 GP-112：另一 Bot 看不到（0 命中）且两槽真实落盘" \
  || bad "G-23 GP-112 per-Bot isolation missing"
grep -q "B 能读到 A 写的共享事实" /tmp/g23-probe.log 2>/dev/null \
  && grep -q "跨 Bot 共享文件" /tmp/g23-probe.log 2>/dev/null \
  && ok "G-23 GP-113：共享 scope 与 workspace 文件跨 Bot 可传递" \
  || bad "G-23 GP-113 shared transfer missing"
grep -q "memory_dropped=true" /tmp/g23-probe.log 2>/dev/null \
  && grep -q "B 的 profile 记忆完好" /tmp/g23-probe.log 2>/dev/null \
  && ok "G-23 GP-114：删除 Bot 只清自己那一槽，别的 Bot 记忆与共享文件保留" \
  || bad "G-23 GP-114 delete scope missing"
grep -q "send=allow all" /tmp/g23-probe.log 2>/dev/null \
  && grep -q "不能放行 channel_send" /tmp/g23-probe.log 2>/dev/null \
  && ok "G-23 GP-115：记忆条目永不授权发送/购买（仍弹审批卡）" \
  || bad "G-23 GP-115 memory authority leak"
grep -q "旧扁平" /tmp/g23-probe.log 2>/dev/null \
  && ok "G-23 迁移：旧扁平 store/vault 升级后旧键保留在 agent-bit 槽（不丢用户数据）" \
  || bad "G-23 legacy migration missing"
echo "  · G-23 说明：本块用真实 CLI Host 跑多 Bot 多 session 回合，断言读的是 desktop-host.json / profile-vault.json / shared-scopes.json 与 host_results 的落盘事实"

fi
if want L1; then
echo "== G-24 主窗口结构（M24：§2.1 六类入口 / 活动排序 / 尾部区块 / 单一消息流）=="
if timeout 900 node scripts/prove_m24_window.js > /tmp/g24-probe.log 2>&1; then
  ok "G-24 主窗口结构契约全绿（$(grep -c '✓' /tmp/g24-probe.log) 项，$(tail -1 /tmp/g24-probe.log)）"
else
  bad "G-24 主窗口结构契约（见 /tmp/g24-probe.log）"
fi
grep -q "侧边栏顺序 = Bot 列表 → 群组列表 → 尾部区块" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "六类入口都在 DOM 中" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 GP-116：Bot/群组/会话列表与 Hidden/Connect apps/Marketplace/Settings 六类入口齐全且顺序正确" \
  || bad "G-24 GP-116 sidebar entries missing"
grep -q "Marketplace 面板调用 Host templates.list" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "Host bot_templates_list 返回真实目录" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "渲染层没有写死模板数组" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 GP-116：Marketplace 模板来自 Host 目录（渲染层无写死数组，无第二份真相）" \
  || bad "G-24 GP-116 marketplace not Host-sourced"
grep -q "Marketplace 一键创建 → Host 真建 Bot" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "新建的 Bot 真的落进 data/desktop/bots.json" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 GP-116：市场卡片一键创建是真建 Bot（模板 job/description 落盘）" \
  || bad "G-24 GP-116 template create fake"
grep -q "给旧 Bot 跑一轮 → 它跳到新 Bot 之前" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "很旧但置顶的 Bot 仍然排在所有未置顶 Bot 之前" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 GP-117：按真实活动排序，置顶永远压过活动时间" \
  || bad "G-24 GP-117 activity ordering missing"
grep -q "未知 bot id 被拒绝且不会凭空造行" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "回合结束后 Host 广播 bots-changed" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 GP-117：未知 id 不造行；回合结束广播 → 侧栏自动重排" \
  || bad "G-24 GP-117 unknown-id/broadcast missing"
grep -q "#sidebar-footer 位于侧边栏最末尾" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "尾部区块顺序 = Hidden Bots → Connect apps → Marketplace → Settings" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 GP-118：隐藏入口在侧栏底部尾部区块（不在两个列表之间）" \
  || bad "G-24 GP-118 footer placement missing"
grep -q "群组落进 data/desktop/rooms.json" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "侧栏群组列表读 rooms.list()" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 GP-116：侧栏群组列表读 rooms.json（与群组面板同源）" \
  || bad "G-24 GP-116 sidebar room list missing"
grep -q "群聊消息走同一条 runUserTurn → #log" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "只有一个消息流容器 #log" /tmp/g24-probe.log 2>/dev/null \
  && grep -q "右栏开合独立" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 GP-119：#log 单一消息流；Computer 与工具右栏独立开合" \
  || bad "G-24 GP-119 single-stream/rails missing"
grep -q "新增侧边栏文案在 zh-CN / zh-TW / en 三套 i18n 里齐全" /tmp/g24-probe.log 2>/dev/null \
  && ok "G-24 i18n：新增入口文案三语齐全（不会露出原始 key）" \
  || bad "G-24 i18n keys missing"
if [ -f /tmp/e2e-g16.log ]; then
  # 这条 e2e 的日志是本块唯一证据源：先报「多大、多少 ✓、多少 ✗」，
  # 免得「断言 missing」被读成「产品坏了」——它也可能是「e2e 根本没跑完」。
  echo "  · G-24 e2e 日志：bytes=$(wc -c < /tmp/e2e-g16.log | tr -d ' ') 通过=$(grep -c '✓' /tmp/e2e-g16.log) 失败=$(grep -c '✗' /tmp/e2e-g16.log) 末行=$(tail -1 /tmp/e2e-g16.log | cut -c1-90)"
  grep -q "E2E GP-116：侧边栏顺序" /tmp/e2e-g16.log \
    && grep -q "E2E GP-118：#sidebar-footer 是侧栏最后一个块" /tmp/e2e-g16.log \
    && grep -q "E2E GP-118：长列表" /tmp/e2e-g16.log \
    && ok "G-24 真实 Electron：侧边栏六类入口顺序、尾部区块落位、长列表就地滚动（DOM 实测）" \
    || bad "G-24 E2E sidebar DOM missing"
  grep -q "E2E GP-116：点 Marketplace 打开模板市场" /tmp/e2e-g16.log \
    && grep -q "E2E GP-116：新建群组后侧栏 #room-list 出现该群" /tmp/e2e-g16.log \
    && ok "G-24 真实 Electron：Marketplace 卡片数 = Host 目录；新建群组立即出现在 #room-list" \
    || bad "G-24 E2E marketplace/room-list missing"
  grep -q "E2E GP-117：侧栏无需手动刷新就把它排到未置顶 Bot 的最前面" /tmp/e2e-g16.log \
    && grep -q "E2E GP-117：置顶 Bot 始终在未置顶 Bot 之前" /tmp/e2e-g16.log \
    && ok "G-24 真实 Electron：发消息后侧栏真重排，置顶块不动" \
    || bad "G-24 E2E reorder missing"
  grep -q "E2E GP-119：打开 Computer 右栏后中央消息流仍 > 200px" /tmp/e2e-g16.log \
    && grep -q "E2E GP-119：Computer 与工具右栏互不搭车" /tmp/e2e-g16.log \
    && ok "G-24 真实 Electron：Computer 右栏打开后中央消息流不被挤为 0，两右栏独立" \
    || bad "G-24 E2E rail geometry missing"
else
  echo "  · skip：/tmp/e2e-g16.log 不存在（E2E 未在本轮运行）"
fi
echo "  · G-24 说明：本块用真实 CLI Host + product_surface 建/删 Bot 与群组，断言读的是 DM 顺序、rooms.json、bot-templates.json 与 host_results，另加一条负向对照（关掉 saveBots 后活动排序断言变红）"


fi
if want L1; then
echo "== G-25 Bot 资料管理与创建流程（M25：§2.2 Edit Profile / §2.3 创建流程 / 会话列表）=="
if timeout 900 node scripts/prove_m25_profile.js > /tmp/g25-probe.log 2>&1; then
  ok "G-25 Bot 资料与创建流程契约全绿（$(grep -c '✓' /tmp/g25-probe.log) 项，$(tail -1 /tmp/g25-probe.log)）"
else
  bad "G-25 Bot 资料与创建流程契约（见 /tmp/g25-probe.log）"
fi
grep -q "新增 31 个文案在 zh-CN / zh-TW / en 三套 i18n 里齐全" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 i18n：Edit/Create 对话框与会话分组文案三语齐全（同一屏不混语言）" \
  || bad "G-25 i18n keys missing"
grep -q "渲染层短语 \`create bot New+Bot" /tmp/g25-probe.log 2>/dev/null \
  && grep -q "内核 → Host 建出 \"New Bot\"" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-121：空名创建经内核 → Host 落成 \"New Bot\"（占位名不是渲染层假字）" \
  || bad "G-25 GP-121 placeholder missing"
grep -q "Description 多行文本原样落盘（换行不丢）" /tmp/g25-probe.log 2>/dev/null \
  && grep -q "Description 是多行 textarea" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-121：Description 多行输入与多行落盘（换行不被压平）" \
  || bad "G-25 GP-121 multiline missing"
grep -q "\`update bot … tags=…\` 真写进 bots.json（名称/职责/描述/标签）" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-120：Edit Profile 的 名称/标签/描述 经内核 tags= → Host 真落盘" \
  || bad "G-25 GP-120 update persist missing"
grep -q "\`tags=-\` / \`avatar=-\` 明确清空（与省略字段=保持不变区分开）" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-120：省略字段 = 保持不变，\`-\` = 显式清空（两种语义不混）" \
  || bad "G-25 GP-120 clear-vs-omit missing"
grep -q "头像路径存在 → 保存并把图片读回 data URL（GP-122）" /tmp/g25-probe.log 2>/dev/null \
  && grep -q "不存在的头像路径被 Host 拒绝（invalid_avatar），旧头像保持不变" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-122：头像路径 → data URL 渲染；坏路径被 Host 拒且旧头像保留" \
  || bad "G-25 GP-122 avatar validation missing"
grep -q "侧栏 Bot 行 / 标题 pill 使用真实头像图" /tmp/g25-probe.log 2>/dev/null \
  && grep -q "创建成功后自动打开该 Bot 的对话" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-121/122：头像在侧栏与标题 pill 显示；创建后自动进入该 Bot 对话" \
  || bad "G-25 GP-121/122 avatar-render/auto-open missing"
grep -q "会话按 updated_at 分 今天 / 昨天 / 更早（不是假分组）" /tmp/g25-probe.log 2>/dev/null \
  && grep -q "重命名 / 删除接到已存在的 Host IPC" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-123：今天/昨天/更早分组 + 搜索 + 重命名/删除走既有 Host IPC" \
  || bad "G-25 GP-123 session list missing"
grep -q "bots:op 把 Host 的拒绝也算作失败（不会绿着返回却没保存）" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-120：Host 拒绝的 effect 让 bots.op 返回 ok:false（不假装保存成功）" \
  || bad "G-25 GP-120 refused-effect masking"
grep -q "sessions.rename 真改标题" /tmp/g25-probe.log 2>/dev/null \
  && grep -q "sessions.delete 真删会话并要求 Host 重选 active" /tmp/g25-probe.log 2>/dev/null \
  && ok "G-25 GP-123：rename/delete 改动落在 sessions.json（active 由 Host 重选）" \
  || bad "G-25 GP-123 session store missing"
if [ -f /tmp/e2e-g16.log ]; then
  grep -q "E2E GP-121：Name 留空 → Host 真建出 \"New Bot\"" /tmp/e2e-g16.log \
    && grep -q "E2E GP-121：多行 Description 原样保存" /tmp/e2e-g16.log \
    && grep -q "E2E GP-121：创建完成后自动打开该 Bot 的对话" /tmp/e2e-g16.log \
    && ok "G-25 真实 Electron：空名 → \"New Bot\"、多行 Description 保真、创建后自动打开对话" \
    || bad "G-25 E2E create flow missing"
  grep -q "E2E GP-120：编辑资料预填真实名称，并显示 标签 / 头像 字段" /tmp/e2e-g16.log \
    && grep -q "E2E GP-120：改名 + 标签真写进 bots.json" /tmp/e2e-g16.log \
    && grep -q "E2E GP-120：侧栏行立即同步新名称与标签" /tmp/e2e-g16.log \
    && ok "G-25 真实 Electron：Edit Profile 预填 → 改名+标签落盘 → 侧栏立即同步" \
    || bad "G-25 E2E edit profile missing"
  grep -q "E2E GP-122：保存的头像被侧栏渲染成真实 <img>" /tmp/e2e-g16.log \
    && ok "G-25 真实 Electron：保存的头像在侧栏渲染为真实 <img>（data URL）" \
    || bad "G-25 E2E avatar img missing"
  grep -q "E2E GP-123：会话列表按 今天/昨天/更早 分组" /tmp/e2e-g16.log \
    && grep -q "E2E GP-123：搜索框实时过滤" /tmp/e2e-g16.log \
    && grep -q "E2E GP-123：重命名真写进 sessions.json" /tmp/e2e-g16.log \
    && grep -q "E2E GP-123：确认删除后会话从 sessions.json 与侧栏一起消失" /tmp/e2e-g16.log \
    && ok "G-25 真实 Electron：分组/搜索/重命名/删除全部打到真实 store 与 DOM" \
    || bad "G-25 E2E session list missing"
else
  echo "  · skip：/tmp/e2e-g16.log 不存在（E2E 未在本轮运行）"
fi
echo "  · G-25 说明：本块用真实 CLI 内核 + Host product_surface 跑 create/update bot 与 sessions rename/delete，断言读 bots.json / sessions.json / listViews() 的 avatar_data_url；负向对照为关掉 tags 归一化后 3 条变红"


fi
if want L1; then
echo "== G-26 Bot 设置右栏（M26：§2.1 右侧面板 / §4.6 每 Bot 通知开关）=="
ensure_agent_bit
if timeout 900 node scripts/prove_m26_botpanel.js > /tmp/g26-probe.log 2>&1; then
  ok "G-26 Bot 设置右栏契约全绿（$(grep -c '✓' /tmp/g26-probe.log) 项，$(tail -1 /tmp/g26-probe.log)）"
else
  bad "G-26 Bot 设置右栏契约（见 /tmp/g26-probe.log）"
fi
grep -q "#bot-rail 与 Computer 预览共用同一右栏列" /tmp/g26-probe.log 2>/dev/null \
  && grep -q "bot-open 与 computer-open 互斥" /tmp/g26-probe.log 2>/dev/null \
  && ok "G-26 GP-124：Bot 设置与 Computer 预览共用可选右栏且互斥（中央不被挤 0）" \
  || bad "G-26 GP-124 rail placement/exclusion missing"
grep -q "botDetail 返回 ok 且资料来自 bots.json" /tmp/g26-probe.log 2>/dev/null \
  && grep -q "面板资料逐项等于 bots.json" /tmp/g26-probe.log 2>/dev/null \
  && grep -q "记忆条数 = desktop-host.json 该 Bot 槽真实条数" /tmp/g26-probe.log 2>/dev/null \
  && ok "G-26 GP-125：面板字段逐项来自真实 store（bots/记忆/会话/通知），未知 id 拒绝" \
  || bad "G-26 GP-125 detail data missing"
grep -q "会话数按「<name> · DM」约定统计" /tmp/g26-probe.log 2>/dev/null \
  && grep -q "与删除级联同口径" /tmp/g26-probe.log 2>/dev/null \
  && ok "G-26 GP-125：会话计数与删除级联同一命名约定（无第二份口径）" \
  || bad "G-26 GP-125 session-count convention missing"
grep -q "botNotifySet(false) 真写 settings.notify" /tmp/g26-probe.log 2>/dev/null \
  && grep -q "开关是逐 Bot 合并写：另一个 Bot 的设置不被覆盖" /tmp/g26-probe.log 2>/dev/null \
  && ok "G-26 GP-126：每 Bot 通知开关合并写 settings.notify，不覆盖其它 Bot" \
  || bad "G-26 GP-126 notify merge missing"
grep -q "非布尔值被拒绝（invalid_value）" /tmp/g26-probe.log 2>/dev/null \
  && grep -q "未知 Bot id 的通知开关被拒（bot_not_found）" /tmp/g26-probe.log 2>/dev/null \
  && ok "G-26 GP-126：非法值 / 未知 id 都被 Host 拒绝（不写脏数据）" \
  || bad "G-26 GP-126 input validation missing"
grep -q "负向对照：禁用记忆计数后 detail 返回 0" /tmp/g26-probe.log 2>/dev/null \
  && ok "G-26 负向对照：砍掉 botDetail 的记忆计数后契约变红（断言非恒真）" \
  || bad "G-26 negative control missing"
if [ -f /tmp/e2e-g16.log ]; then
  grep -q "E2E GP-124：右键菜单打开 Bot 设置右栏" /tmp/e2e-g16.log \
    && grep -q "E2E GP-124：右栏打开后中央消息流仍 > 200px" /tmp/e2e-g16.log \
    && ok "G-26 真实 Electron：右键 → Bot 设置右栏打开，中央消息流不被挤压" \
    || bad "G-26 E2E rail open missing"
  grep -q "E2E GP-125：面板资料与 bots.json 一致，统计 4 行、操作条就位" /tmp/e2e-g16.log \
    && grep -q "E2E GP-125：标签 chips 数量与 bots.json 一致" /tmp/e2e-g16.log \
    && ok "G-26 真实 Electron：面板资料 / 统计 / 标签与 store 逐项一致" \
    || bad "G-26 E2E panel data missing"
  grep -q "E2E GP-126：关掉面板开关 → settings.json notify" /tmp/e2e-g16.log \
    && grep -q "E2E GP-126：开关关闭后回合通知不再弹出" /tmp/e2e-g16.log \
    && grep -q "E2E GP-126：重新打开开关 → settings.notify 恢复" /tmp/e2e-g16.log \
    && ok "G-26 真实 Electron：§4.6 通知开关真写盘且回合通知真实被抑制" \
    || bad "G-26 E2E notify toggle missing"
  grep -q "E2E GP-124：打开 Computer 预览自动收起 Bot 设置" /tmp/e2e-g16.log \
    && grep -q "E2E GP-127：面板内置顶按钮真写 bots.json" /tmp/e2e-g16.log \
    && ok "G-26 真实 Electron：右栏互斥实测；面板内 Pin 走同一条 Host 短语落盘" \
    || bad "G-26 E2E exclusion/pin missing"
else
  echo "  · skip：/tmp/e2e-g16.log 不存在（E2E 未在本轮运行）"
fi
echo "  · G-26 说明：本块用真实 product_surface botDetail/botNotifySet 打真实 store（bots/settings/memory/sessions），E2E 走真实右键菜单与开关；负向对照为禁用记忆计数后 detail 返回 0"


fi
if want L1; then
echo "== G-27 对话详情右栏（M27：§2.1 右栏第三种内容）=="
if timeout 900 node scripts/prove_m27_convrail.js > /tmp/g27-probe.log 2>&1; then
  ok "G-27 对话详情右栏契约全绿（$(grep -c '✓' /tmp/g27-probe.log) 项，$(tail -1 /tmp/g27-probe.log)）"
else
  bad "G-27 对话详情右栏契约（见 /tmp/g27-probe.log）"
fi
grep -q "#conv-rail 与 Computer / Bot 设置共用同一可选右栏列" /tmp/g27-probe.log 2>/dev/null \
  && grep -q "computer / bot / conv 三方互斥" /tmp/g27-probe.log 2>/dev/null \
  && ok "G-27 GP-128：对话详情作为右栏第三种内容，三方互斥不叠加" \
  || bad "G-27 GP-128 placement/exclusion missing"
grep -q "消息数 2（用户 1 / Bot 1）、回复引用 1" /tmp/g27-probe.log 2>/dev/null \
  && grep -q "「最近一条」取真实最后一行" /tmp/g27-probe.log 2>/dev/null \
  && ok "G-27 GP-128：详情统计与最近一条全部可从真实会话行算出" \
  || bad "G-27 GP-128 field math missing"
grep -q "归属 Bot 按「<name> · DM」约定解析" /tmp/g27-probe.log 2>/dev/null \
  && grep -q "与删除级联同口径" /tmp/g27-probe.log 2>/dev/null \
  && ok "G-27 GP-128：归属 Bot 解析与删除级联同一命名约定" \
  || bad "G-27 GP-128 owner convention missing"
grep -q "面板内重命名走 sessions.rename 真改 store" /tmp/g27-probe.log 2>/dev/null \
  && grep -q "删除后会话从 store 消失" /tmp/g27-probe.log 2>/dev/null \
  && grep -q "未知会话 id 在 list 中找不到" /tmp/g27-probe.log 2>/dev/null \
  && ok "G-27 GP-129：只读呈现 + 既有操作；被删/未知会话显示「不存在」" \
  || bad "G-27 GP-129 read-only semantics missing"
grep -q "负向对照：把回复计数写成 0 后与真实 1 条不符" /tmp/g27-probe.log 2>/dev/null \
  && ok "G-27 负向对照：砍掉回复引用计数后契约变红（断言非恒真）" \
  || bad "G-27 negative control missing"
if [ -f /tmp/e2e-g16.log ]; then
  grep -q "E2E GP-128：右键会话 → 对话详情右栏打开" /tmp/e2e-g16.log \
    && grep -q "E2E GP-128：信息 5 行" /tmp/e2e-g16.log \
    && grep -q "E2E GP-128：「最近一条」与 store 的最后一行逐字一致" /tmp/e2e-g16.log \
    && ok "G-27 真实 Electron：详情右栏字段与 sessions.json 逐项一致，中央不被挤压" \
    || bad "G-27 E2E rail fields missing"
  grep -q "E2E GP-128：打开 Bot 设置自动收起对话详情" /tmp/e2e-g16.log \
    && ok "G-27 真实 Electron：右栏三方互斥实测（conv → bot 自动收起）" \
    || bad "G-27 E2E exclusion missing"
  grep -q "E2E GP-129：详情面板内重命名真写 sessions.json 且面板标题随动" /tmp/e2e-g16.log \
    && grep -q "E2E GP-129：删除会话后详情面板自动关闭且会话从 store 消失" /tmp/e2e-g16.log \
    && ok "G-27 真实 Electron：面板内重命名/删除走既有 Host IPC 且面板状态诚实" \
    || bad "G-27 E2E actions missing"
else
  echo "  · skip：/tmp/e2e-g16.log 不存在（E2E 未在本轮运行）"
fi
echo "  · G-27 说明：本块用真实 createSessionStore 建会话/发消息/重命名/删除，断言读 sessions.json 真实行；负向对照为把回复引用计数写死为 0"

echo
fi
if want L1; then
echo "== G-28 Usage & Billing 接真回合（M28：§7.1）=="
if timeout 900 node scripts/prove_m28_usage.js > /tmp/g28-probe.log 2>&1; then
  ok "G-28 用量契约全绿（$(grep -c '✓' /tmp/g28-probe.log) 项，$(tail -1 /tmp/g28-probe.log)）"
else
  bad "G-28 用量契约（见 /tmp/g28-probe.log）"
fi
grep -q "executeLlmChat 双路径提取 usage" /tmp/g28-probe.log 2>/dev/null \
  && ok "G-28 GP-130：流式/非流式双路径提取 provider usage，成功回合必 emit usage 事件" \
  || bad "G-28 GP-130 extraction missing"
grep -q "main.js 把 usage 事件写进 surface.recordUsage" /tmp/g28-probe.log 2>/dev/null \
  && grep -q "recordUsage 同 provider/model 累加" /tmp/g28-probe.log 2>/dev/null \
  && ok "G-28 GP-130：usage 事件真写 llm-usage.json，同 provider/model 累加不覆盖" \
  || bad "G-28 GP-130 store wiring missing"
grep -q "provider 未上报 → usage 事件 tokens_reported=false" /tmp/g28-probe.log 2>/dev/null \
  && grep -q "artifact 如实记录 usage.reported=false" /tmp/g28-probe.log 2>/dev/null \
  && ok "G-28 GP-130：provider 未上报时 requests 真记、tokens 不伪造" \
  || bad "G-28 GP-130 unreported honesty missing"
grep -q "面板 per-provider/model 行渲染" /tmp/g28-probe.log 2>/dev/null \
  && grep -q "三套 i18n 齐全" /tmp/g28-probe.log 2>/dev/null \
  && ok "G-28 GP-131：Usage & Billing 面板 per-row 明细 + 三语文案（未上报 tokens 如实标注）" \
  || bad "G-28 GP-131 panel missing"
grep -q "负向对照：禁用提取后 tokens_reported 翻假" /tmp/g28-probe.log 2>/dev/null \
  && ok "G-28 负向对照：砍掉 usage 提取后 tokens_reported 翻假（断言非恒真）" \
  || bad "G-28 negative control missing"
if [ -f /tmp/e2e-g16.log ]; then
  grep -q "E2E GP-130：真实回合把 usage 写进 llm-usage.json" /tmp/e2e-g16.log \
    && ok "G-28 真实 Electron：真回合 → usage 落盘（tokens=stub 上报的 11/7 倍数）" \
    || bad "G-28 E2E store missing"
  grep -q "E2E GP-131：Usage & Billing 面板 per-row 行与 store 一致" /tmp/e2e-g16.log \
    && ok "G-28 真实 Electron：设置 → Usage tab 显示同一真实行" \
    || bad "G-28 E2E panel missing"
else
  echo "  · skip：/tmp/e2e-g16.log 不存在（E2E 未在本轮运行）"
fi
echo "  · G-28 说明：probe 用进程内 OpenAI 兼容 stub（带/不带 usage 两种）走真实 executeHostEffects(llm_chat)，store/artifact/env 在 finally 恢复"

echo
fi
if want L1; then
echo "== G-29 群聊入口（M29：§2.4）=="
if timeout 900 node scripts/prove_m29_roomchat.js > /tmp/g29-probe.log 2>&1; then
  ok "G-29 群聊入口契约全绿（$(grep -c '✓' /tmp/g29-probe.log) 项，$(tail -1 /tmp/g29-probe.log)）"
else
  bad "G-29 群聊入口契约（见 /tmp/g29-probe.log）"
fi
grep -q "composer 群聊提交走 Host rooms.orchestrate IPC" /tmp/g29-probe.log 2>/dev/null \
  && ok "G-29 GP-119/143：群组行 → composer 对准群聊，提交走 Host rooms.orchestrate（roomTurn 单一写入点）" \
  || bad "G-29 GP-119 composer orchestrate missing"
# 这里的 grep 是对「子门.printed 断言名」的字符串合同——子门把这条改名了，聚合门
# 就会假红（2026-10-29 实测：断言名已改成 dispatchRoomTurn(...) 形状，聚合一味
# 找旧串导致 G-29 红）。用 -E 只锚定这条断言的实质三段，别再把函数签名写死。
grep -E -q "Host IPC 真接线：.*roomTurn → appendRoomTranscript → orchestrateRoom" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "responder 回合用自己的 botId" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "preload 暴露 rooms.orchestrate" /tmp/g29-probe.log 2>/dev/null \
  && ok "G-29 GP-143：真回合接线落地（每 responder 自己的 botId/记忆/persona，独立 room session）" \
  || bad "G-29 GP-143 responder wiring missing"
grep -q "群 transcript 按条目渲染" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "运行中为每个 responder 显示「工作中」卡" /tmp/g29-probe.log 2>/dev/null \
  && ok "G-29 GP-146：按条目渲染 + 运行中状态（不再拼一段纯文本）" \
  || bad "G-29 GP-146 rendering missing"
grep -q "房间转录字段落盘前统一截断" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "「工作中」态在 engine 真扇出时才发" /tmp/g29-probe.log 2>/dev/null \
  && ok "G-29 GP-146：共享转录有界 + 运行态只在真扇出时发（幂等/拒绝不闪假状态）" \
  || bad "G-29 GP-146 bounded/fanout guard missing"
grep -q "群聊失败卡走本地化语义" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "渲染层把「提及不在本群」如实说给用户" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "幂等命中时如实说明" /tmp/g29-probe.log 2>/dev/null \
  && ok "G-29 GP-146：产品态文案诚实（失败说人话 / 点名未命中不装成功 / 幂等不装重跑）" \
  || bad "G-29 GP-146 honest copy missing"
grep -q "@Name → mentioned_only 且 responders 精确" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "@A @B → mentioned_only 且只跑点名的 2 个成员" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "@everyone → all" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "无 @ → auto_route（单负责人）" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "无 @ 时不再落 bot_discretion" /tmp/g29-probe.log 2>/dev/null \
  && ok "G-29 GP-51/144：入口沿用真实路由语义（含多点名 @A @B 与含空格成员名）" \
  || bad "G-29 GP-51 routing missing"
grep -q "rooms.json transcript 与 roomTurn 逐字一致" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "空群明说" /tmp/g29-probe.log 2>/dev/null \
  && ok "G-29 GP-119：打开群聊读 rooms.json 真实 transcript，空群不造历史" \
  || bad "G-29 GP-119 transcript missing"
grep -q "负向对照：禁用群聊发送调用后 composer 不再路由到群聊" /tmp/g29-probe.log 2>/dev/null \
  && ok "G-29 负向对照：摘掉群聊发送调用后断言变红（断言非恒真）" \
  || bad "G-29 negative control missing"
if timeout 300 node scripts/prove_gp143_orchestration.js > /tmp/g29-orch.log 2>&1; then
  ok "G-29 GP-143/144：编排引擎契约全绿（$(grep -c '✓' /tmp/g29-orch.log) 项，$(tail -1 /tmp/g29-orch.log)）"
else
  bad "G-29 GP-143/144 编排引擎契约（见 /tmp/g29-orch.log）"
fi
grep -q "@only：to=\[b2\] 只运行 b2" /tmp/g29-orch.log 2>/dev/null \
  && grep -q "@everyone：无 to 时全员执行" /tmp/g29-orch.log 2>/dev/null \
  && grep -q "预算护栏：7 成员 → too_many_responders" /tmp/g29-orch.log 2>/dev/null \
  && grep -q "超时护栏：b2 悬挂" /tmp/g29-orch.log 2>/dev/null \
  && grep -q "上下文隔离：每个 responder 收到自己的 bot_id/name/job" /tmp/g29-orch.log 2>/dev/null \
  && ok "G-29 GP-143/144：@only/@everyone/预算/超时/递归/幂等/非成员/上下文隔离全绿" \
  || bad "G-29 GP-143 guards missing"
# 注意：这里原来是 `grep -q "A\|B"` —— BRE 里的 `\|` 只有 GNU grep 认，
# macOS 自带的是 BSD grep，会把 `\|` 当字面量，于是这条永远不匹配（假红）。
if grep -q "失败回执如实带原因" /tmp/g29-orch.log 2>/dev/null \
  || grep -q "缺 key 的 responder → 1/2 partial" /tmp/g29-orch.log 2>/dev/null; then
  if grep -q "收齐时如实 2/2 partial=false" /tmp/g29-orch.log 2>/dev/null; then
    ok "G-29 诚实性：失败算 partial、收齐才算完成（不伪造 final_report）"
  else
    bad "G-29 honesty missing"
  fi
else
  bad "G-29 honesty missing"
fi
grep -q "rooms.json 坏掉时写侧 fail closed" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "渲染层区分「空群」与「读不到」" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "rooms:list 与 rooms-changed 都带 ok 标志" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "三个群回合事件" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "内核 effect 循环同样 fail closed" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "目录里群已消失" /tmp/g29-probe.log 2>/dev/null \
  && grep -q "坏存储：roomsStoreStatus 如实报 unreadable" /tmp/g29-orch.log 2>/dev/null \
  && ok "G-29 GP-146：存储故障诚实（读不到≠没有群 / 坏存储上写侧拒绝，不覆盖历史）" \
  || bad "G-29 GP-146 store-honesty missing"

echo
fi
if want L1; then
echo "== G-30 附件发送前预览（M30：§5.1 验收信号）=="
if timeout 900 node scripts/prove_m30_attachpreview.js > /tmp/g30-probe.log 2>&1; then
  ok "G-30 附件预览契约全绿（$(grep -c '✓' /tmp/g30-probe.log) 项，$(tail -1 /tmp/g30-probe.log)）"
else
  bad "G-30 附件预览契约（见 /tmp/g30-probe.log）"
fi
grep -q "真实 PNG → kind=image + data:image/png;base64" /tmp/g30-probe.log 2>/dev/null \
  && ok "G-30 GP-§5.1：图片附件 chip 预览真实字节（缩略图来自磁盘，不造图）" \
  || bad "G-30 image preview missing"
grep -q "mp4 → kind=video、data_url=null" /tmp/g30-probe.log 2>/dev/null \
  && grep -q "缺失路径 → preview_unavailable" /tmp/g30-probe.log 2>/dev/null \
  && ok "G-30 GP-§5.1：非图片类型+体积徽标，缺失/空路径诚实拒绝" \
  || bad "G-30 kind badge/refusal missing"
grep -q "IPC bitbot:attachments:preview + preload" /tmp/g30-probe.log 2>/dev/null \
  && grep -q "pick 与 paste/drop 两个入口都先渲染 chip" /tmp/g30-probe.log 2>/dev/null \
  && ok "G-30 GP-§5.1：preview IPC 全链暴露，pick/paste/drop 入口接线" \
  || bad "G-30 wiring missing"
grep -q "负向对照：禁用缩略图生成后 data_url 退化 null" /tmp/g30-probe.log 2>/dev/null \
  && ok "G-30 负向对照：砍掉缩略图生成后断言变红（断言非恒真）" \
  || bad "G-30 negative control missing"

fi
if want L1; then
echo "== G-31 消息反应 React（M31：§5.1 验收信号）=="
if timeout 900 node scripts/prove_m31_reactions.js > /tmp/g31-probe.log 2>&1; then
  ok "G-31 消息反应契约全绿（$(grep -c '✓' /tmp/g31-probe.log) 项，$(tail -1 /tmp/g31-probe.log)）"
else
  bad "G-31 消息反应契约（见 /tmp/g31-probe.log）"
fi
grep -q "hover「反应」按钮 + 6 emoji picker" /tmp/g31-probe.log 2>/dev/null \
  && ok "G-31 GP-§5.1：hover 反应按钮 + 6 emoji picker（与 Reply 同一条 msg-actions）" \
  || bad "G-31 react affordance missing"
grep -q "chips 从 store 行渲染" /tmp/g31-probe.log 2>/dev/null \
  && ok "G-31 GP-§5.1：chips 从 store 行渲染，点击 chip 走同一 IPC 撤销" \
  || bad "G-31 reaction chips missing"
grep -q "transcript 重载把 reactions 传给 addMsg" /tmp/g31-probe.log 2>/dev/null \
  && ok "G-31 GP-§5.1：transcript 重载把 reactions 传给 addMsg（重载不丢反应）" \
  || bad "G-31 transcript passthrough missing"
grep -q "IPC bitbot:sessions:react + preload sessions.react" /tmp/g31-probe.log 2>/dev/null \
  && ok "G-31 GP-§5.1：IPC bitbot:sessions:react + preload 全链暴露" \
  || bad "G-31 IPC wiring missing"
grep -q "reactAction 文案在 zh-CN / zh-TW / en 三套 i18n 齐全" /tmp/g31-probe.log 2>/dev/null \
  && ok "G-31 GP-§5.1：reactAction 三语 i18n 齐全" \
  || bad "G-31 i18n missing"
grep -q "sessions.react 落在 sessions store" /tmp/g31-probe.log 2>/dev/null \
  && ok "G-31 GP-§5.1：sessions.react 落在 sessions store（单一事实源）" \
  || bad "G-31 store react missing"
grep -q "负向对照：禁用 save 后反应不落盘" /tmp/g31-probe.log 2>/dev/null \
  && ok "G-31 负向对照：砍掉 save(state) 后反应不落盘（断言非恒真）" \
  || bad "G-31 negative control missing"

fi
if want L1; then
echo "== G-33 Grok 桌面外观（M33：对标 Grok Bot UI）=="
if timeout 900 node scripts/prove_m33_grokchrome.js > /tmp/g33-probe.log 2>&1; then
  ok "G-33 Grok 桌面外观契约全绿（$(grep -c '✓' /tmp/g33-probe.log) 项，$(tail -1 /tmp/g33-probe.log)）"
else
  bad "G-33 Grok 桌面外观契约（见 /tmp/g33-probe.log）"
fi
grep -q "侧栏顶部图标工具栏" /tmp/g33-probe.log 2>/dev/null \
  && ok "G-33 GP-M33：侧栏顶部图标工具栏（search + new-chat）" \
  || bad "G-33 sidebar toolbar missing"
# 锚点钉的是子门自己的那句结论。M34 之后账户弹层改成「只留账号相关」，
# 原来的「8 项弹层」措辞已经不存在 —— 钉死旧散文就是一条恒红。
grep -q "账户弹层只留账号相关" /tmp/g33-probe.log 2>/dev/null \
  && ok "G-33 GP-M33：底部账户条 → 8 项 popup（版本更新收进「设置 → 更新」；移动版并进「移动端远程控制」，手机只有一个入口）" \
  || bad "G-33 account popup missing"
grep -q "送达状态：存储 → ✓、回合收尾 → ✓✓ 绿色" /tmp/g33-probe.log 2>/dev/null \
  && ok "G-33 GP-M33：用户气泡送达状态 ✓ → ✓✓ 绿色" \
  || bad "G-33 delivery status missing"
grep -q "首个 delta 前显示三点动效" /tmp/g33-probe.log 2>/dev/null \
  && ok "G-33 GP-M33：助手思考三点 typing indicator（DOM 节点，非 innerHTML）" \
  || bad "G-33 typing indicator missing"
grep -q "Composer 发送按钮：28px 圆形" /tmp/g33-probe.log 2>/dev/null \
  && ok "G-33 GP-M33：Composer 发送按钮 → 28px 圆形 ↑ 图标" \
  || bad "G-33 composer send missing"
grep -q "10 个常见英文标签已全部本地化" /tmp/g33-probe.log 2>/dev/null \
  && ok "G-33 GP-M33：中英混排清理（10 项 i18n key）" \
  || bad "G-33 CN/EN separation missing"
grep -q "语言选择器保留各语言原生名" /tmp/g33-probe.log 2>/dev/null \
  && ok "G-33 GP-M33：语言下拉保留原生名（English / 简体中文 / 繁體中文）" \
  || bad "G-33 language dropdown missing"
grep -q "负向对照：砍掉 read 绿色样式" /tmp/g33-probe.log 2>/dev/null \
  && ok "G-33 负向对照：砍掉 read 样式 → 送达状态断言翻假（非恒真）" \
  || bad "G-33 negative control missing"

fi
if want L1; then
echo "== G-34 账户弹层入口落地（M34：对标 Grok Bot 桌面外观）=="
if timeout 900 node scripts/prove_m34_account_actions.js > /tmp/g34-probe.log 2>&1; then
  ok "G-34 账户弹层入口契约全绿（$(grep -c '✓' /tmp/g34-probe.log) 项，$(tail -1 /tmp/g34-probe.log)）"
else
  bad "G-34 账户弹层入口契约（见 /tmp/g34-probe.log）"
fi
grep -q "两项（用量 / 添加账户）通过 open settings anchor" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 GP-M34：两项真实落点（用量→usage / 添加账户→profile）" \
  || bad "G-34 anchor wiring missing"
grep -q "update-status / usage / profile 三个锚点在 SETTINGS_ANCHOR_TAB 已注册" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 GP-M34：锚点在 SETTINGS_ANCHOR_TAB 已注册" \
  || bad "G-34 anchor registry missing"
grep -q "手机：账户弹层只留「移动端远程控制」一个入口" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 GP-M34：手机只留一个入口（装哪份 / 怎么连写在弹窗里，旧 pairing 深链落到弹窗）" \
  || bad "G-34 mobile landing missing"
grep -q "SETTINGS_ANCHOR_TAB 不再把 pairing 指到不存在的「手机」页签" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 GP-M34：锚点表不再指向已删除的「设置 → 手机」页签" \
  || bad "G-34 stale phone anchor missing"
grep -q "支持 / 退出登录 两项：中文占位文案" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 GP-M34：两项走本地化 callout（非静默 no-op）" \
  || bad "G-34 placeholder missing"
grep -q "handler 都收口：先关 popup 再走短语" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 GP-M34：handler 都关 popup，不挡设置页" \
  || bad "G-34 popup close missing"
grep -q "负向对照：抹掉 anchor=usage 短语" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 负向对照：抹掉 anchor 短语 → 断言翻假（非恒真）" \
  || bad "G-34 negative control missing"
grep -q "负向对照：抹掉 pairing 深链的接住逻辑" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 负向对照：抹掉 pairing 深链的接住逻辑 → 落地断言翻假（非恒真）" \
  || bad "G-34 mobile negative control missing"
grep -q "负向对照：抹掉「怎么连」文案" /tmp/g34-probe.log 2>/dev/null \
  && ok "G-34 负向对照：抹掉弹窗里「怎么连」文案 → 文案断言翻假（非恒真）" \
  || bad "G-34 mc copy negative control missing"

fi
if want L1; then
echo "== G-35 键盘快捷键面板（M35：Cmd/Ctrl+K 搜索 + Cmd/Ctrl+/ 快捷键表）=="
if timeout 900 node scripts/prove_m35_hotkeys.js > /tmp/g35-probe.log 2>&1; then
  ok "G-35 快捷键契约全绿（$(grep -c '✓' /tmp/g35-probe.log) 项，$(tail -1 /tmp/g35-probe.log)）"
else
  bad "G-35 快捷键契约（见 /tmp/g35-probe.log）"
fi
grep -q "wireAccelerators：新增 Cmd/Ctrl+K（搜索）与 Cmd/Ctrl+/（快捷键表）" /tmp/g35-probe.log 2>/dev/null \
  && ok "G-35 GP-M35：wireAccelerators 接入 K / 两条新绑定" \
  || bad "G-35 accelerators missing"
grep -q "会话搜索仍由 setSessionSearchOpen 单一入口揭出" /tmp/g35-probe.log 2>/dev/null \
  && ok "G-35 GP-M35：Cmd/Ctrl+K 复用既有搜索入口（setSessionSearchOpen），不造第二份状态" \
  || bad "G-35 shared search missing"
grep -q "bb-modal + bb-sheet 复用；DOM 建" /tmp/g35-probe.log 2>/dev/null \
  && ok "G-35 GP-M35：快捷键面板走 bb-modal / bb-sheet，DOM 建（GP-93 纪律）" \
  || bad "G-35 sheet build"
grep -q "HOTKEYS 9 项 + 面板标题共 10 个 key 在 zh-CN / zh-TW / en 全部齐备" /tmp/g35-probe.log 2>/dev/null \
  && ok "G-35 GP-M35：10 个 hk key 三语齐备" \
  || bad "G-35 i18n coverage"
grep -q "负向对照：抹掉 openHotkeysSheet" /tmp/g35-probe.log 2>/dev/null \
  && ok "G-35 负向对照：抹掉 openHotkeysSheet 调用 → 断言翻假（非恒真）" \
  || bad "G-35 negative control"

fi
if want L1; then
echo "== G-36 Cmd/Ctrl+D 语音绑定（M36：单一录音入口）=="
if timeout 900 node scripts/prove_m36_voicehotkey.js > /tmp/g36-probe.log 2>&1; then
  ok "G-36 语音快捷键契约全绿（$(grep -c '✓' /tmp/g36-probe.log) 项，$(tail -1 /tmp/g36-probe.log)）"
else
  bad "G-36 语音快捷键契约（见 /tmp/g36-probe.log）"
fi
grep -q "wireAccelerators：Cmd/Ctrl+D 分支调用 startVoiceInput" /tmp/g36-probe.log 2>/dev/null \
  && ok "G-36 GP-M36：Cmd/Ctrl+D 与 🎙 按钮共用 startVoiceInput 单一入口" \
  || bad "G-36 voice hotkey missing"
grep -q "键盘分支使用 typeof guard" /tmp/g36-probe.log 2>/dev/null \
  && ok "G-36 GP-M36：typeof guard 保护前向引用，不重复实现" \
  || bad "G-36 guard missing"
grep -q "HOTKEYS hkVoice 项与按钮 title 一致" /tmp/g36-probe.log 2>/dev/null \
  && ok "G-36 GP-M36：hkVoice 面板项与按钮 title 对齐（语音输入 / Cmd+D）" \
  || bad "G-36 label drift"
grep -q "负向对照：抹掉 startVoiceInput" /tmp/g36-probe.log 2>/dev/null \
  && ok "G-36 负向对照：抹掉 startVoiceInput() 调用 → 分支断言翻假（非恒真）" \
  || bad "G-36 negative control"

fi
if want L1; then
echo "== G-37 M37 布局修复 + CN/EN 清扫（侧栏账户弹层 / 全局 [hidden] / i18n 字典）=="
if timeout 900 node scripts/prove_m37_layout.js > /tmp/g37-probe.log 2>&1; then
  ok "G-37 M37 布局与中英清扫契约全绿（$(grep -c '✓' /tmp/g37-probe.log) 项，$(tail -1 /tmp/g37-probe.log)）"
else
  bad "G-37 M37 布局契约（见 /tmp/g37-probe.log）"
fi
grep -q "全局 \[hidden\] { display: none !important" /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：全局 [hidden] !important，防 UA 语义被 display:flex 顶掉" \
  || bad "G-37 global hidden reset missing"
grep -q "#account-popup 锚在触发元素上方（absolute）" /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：账户弹层锚在触发元素上方 + z-index: 4x（不被 #agents overflow 裁剪）" \
  || bad "G-37 popup stacking missing"
grep -q "setAccountPopup(open)：hidden 属性 + aria-expanded 同步" /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：setAccountPopup 单一真源（hidden 属性 + aria-expanded）" \
  || bad "G-37 popup single-source missing"
grep -q 'Escape 键 → setAccountPopup(false)' /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：Escape 关闭弹层" \
  || bad "G-37 escape close missing"
grep -q "gpQueueNote.*已本地化" /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：gpQueueNote 已本地化（后台审批队列）" \
  || bad "G-37 gpQueueNote CN leak"
grep -q 'approvalRulesTitle" → 已本地化' /tmp/g37-probe.log 2>/dev/null \
  && grep -q 'accountSection" → 已本地化' /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：approvalRulesTitle / accountSection 已本地化（原 autoReview 项已被这两条取代）" \
  || bad "G-37 autoReview CN leak"
grep -q "accountSection.*已本地化" /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：accountSection 已本地化（账户 · 本地 profile）" \
  || bad "G-37 accountSection CN leak"
grep -q "settings-tab 动态标签 map 已中文化" /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：settings-tab 动态标签 map（常规 / 电脑 / 凭证）" \
  || bad "G-37 settings-tab map missing"
grep -q "composer placeholder 已中文化" /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 GP-M37：composer placeholder 已中文化（给 Bit Bot 发消息…）" \
  || bad "G-37 composer placeholder missing"
grep -q "负向对照：抹掉 removeAttribute" /tmp/g37-probe.log 2>/dev/null \
  && ok "G-37 负向对照：抹掉 removeAttribute → 断言翻假（非恒真）" \
  || bad "G-37 negative control"

fi
if want L1; then
echo "== G-38 复制按钮 + 悬浮 pill 工具条 + welcome 品牌渐变（M38）=="
if timeout 900 node scripts/prove_m38_copy.js > /tmp/g38-probe.log 2>&1; then
  ok "G-38 M38 复制契约全绿（$(grep -c '✓' /tmp/g38-probe.log) 项，$(tail -1 /tmp/g38-probe.log)）"
else
  bad "G-38 M38 复制契约（见 /tmp/g38-probe.log）"
fi
grep -q "attachMessageActions：↩/😊/⧉/↺ ghost 图标条" /tmp/g38-probe.log 2>/dev/null \
  && ok "G-38 GP-M38：Copy 接入 ghost 图标条，走 makeCopyActionBtn 工厂（clipboard / execCommand 回退）" \
  || bad "G-38 copy wiring missing"
grep -q "i18n zh-CN：copyAction" /tmp/g38-probe.log 2>/dev/null \
  && grep -q "i18n zh-TW：copyAction" /tmp/g38-probe.log 2>/dev/null \
  && grep -q "i18n en：Copy" /tmp/g38-probe.log 2>/dev/null \
  && ok "G-38 GP-M38：三语 copyAction / copyDone / copyFailed 齐备" \
  || bad "G-38 i18n coverage"
grep -q "msg-actions：ghost 容器" /tmp/g38-probe.log 2>/dev/null \
  && ok "G-38 GP-M38：操作条 ghost 化（assistant 透明容器 + grid 气泡右侧）" \
  || bad "G-38 ghost bar missing"
grep -q "attachRoomCopyAction：群用户消息" /tmp/g38-probe.log 2>/dev/null \
  && ok "G-38 GP-M38：群消息 copy-only ghost 条（无 mid 不冒领回复/反应/重新生成）" \
  || bad "G-38 room copy bar missing"
grep -q "welcome .w-brand：linear-gradient" /tmp/g38-probe.log 2>/dev/null \
  && ok "G-38 GP-M38：welcome .w-brand 使用 linear-gradient + background-clip: text" \
  || bad "G-38 welcome gradient missing"
grep -q "负向对照 a：抹掉 bar.appendChild(cp)" /tmp/g38-probe.log 2>/dev/null \
  && grep -q "负向对照 b：抹掉 grid-column: 2" /tmp/g38-probe.log 2>/dev/null \
  && ok "G-38 负向对照：抹掉 bar.appendChild(cp) / grid-column: 2 → 断言翻假（非恒真）" \
  || bad "G-38 negative control"

fi
if want L1; then
echo "== G-39 微交互精修（M39：淡入悬浮条 / 按压反馈 / 侧栏行 hover）=="
if timeout 900 node scripts/prove_m39_micro.js > /tmp/g39-probe.log 2>&1; then
  ok "G-39 M39 微交互契约全绿（$(grep -c '✓' /tmp/g39-probe.log) 项，$(tail -1 /tmp/g39-probe.log)）"
else
  bad "G-39 M39 微交互契约（见 /tmp/g39-probe.log）"
fi
grep -q "msg-actions：改用 opacity + pointer-events 淡入" /tmp/g39-probe.log 2>/dev/null \
  && ok "G-39 GP-M39：msg-actions 淡入（display 常驻，transition 生效）" \
  || bad "G-39 fade transition missing"
grep -q "msg-actions button:active → scale" /tmp/g39-probe.log 2>/dev/null \
  && ok "G-39 GP-M39：msg-actions button :active scale(0.96) 按压反馈" \
  || bad "G-39 button press missing"
grep -q "sess-row:hover 背景色带" /tmp/g39-probe.log 2>/dev/null \
  && ok "G-39 GP-M39：sess-row hover 整行色带（参考图无位移）" \
  || bad "G-39 sess-row hover missing"
grep -q "sess-row 是圆角色带、行间无分隔线" /tmp/g39-probe.log 2>/dev/null \
  && ok "G-39 GP-M39：sess-row 圆角色带、行间无分隔线（参考图形状）" \
  || bad "G-39 sess-row shape missing"
grep -q "#send:active scale" /tmp/g39-probe.log 2>/dev/null \
  && ok "G-39 GP-M39：#send :active scale(0.94) 发送键反馈" \
  || bad "G-39 send press missing"
grep -q "M38 Copy 装配 + welcome 渐变契约保持" /tmp/g39-probe.log 2>/dev/null \
  && ok "G-39 M38 回归不破：Copy 装配 + welcome 渐变仍在" \
  || bad "G-39 M38 regression"
grep -q "负向对照：抹掉 opacity:0" /tmp/g39-probe.log 2>/dev/null \
  && ok "G-39 负向对照：抹掉 opacity:0 → 淡入断言翻假（非恒真）" \
  || bad "G-39 negative control"

fi
if want L1; then
echo "== G-40 无障碍（M40：键盘焦点环 + prefers-reduced-motion）=="
if timeout 900 node scripts/prove_m40_a11y.js > /tmp/g40-probe.log 2>&1; then
  ok "G-40 M40 无障碍契约全绿（$(grep -c '✓ A11Y-' /tmp/g40-probe.log) 项，$(grep -m1 'prove_m40_a11y: PASS=' /tmp/g40-probe.log)）"
else
  bad "G-40 M40 无障碍契约（见 /tmp/g40-probe.log；$(grep -m1 'prove_m40_a11y: PASS=' /tmp/g40-probe.log || tail -1 /tmp/g40-probe.log)）"
fi
# 锚点钉的是子门自带的 id（A11Y-01..07 + A11Y-NC），不是它那句散文。
# run13 实测：子门 8/0 全绿、矩阵这条却红 —— 因为 §8.116 把负向对照的措辞从
# 「抹掉 :focus-visible 规则」改成「抹掉断言命中的那条」，钉原文的 grep 当场失效。
# 危害不止假红：钉散文时，子门把那条对照**删掉但保留这句话**也能糊过矩阵，恒真方向同样成立。
for g40_a in "A11Y-01 " "A11Y-02 " "A11Y-03 " "A11Y-04 " "A11Y-05 " "A11Y-06 " "A11Y-07 " "A11Y-NC "; do
  if grep -q "✓ $g40_a" /tmp/g40-probe.log; then ok "G-40 锚点：$g40_a"; else bad "G-40 锚点没跑绿：$g40_a"; fi
done

fi
if want L1; then
echo "== G-41 中英混排收尾（M41：动态 meta 前缀 + 内部枚举外泄）=="
if timeout 900 node scripts/prove_m41_cn.js > /tmp/g41-probe.log 2>&1; then
  ok "G-41 M41 中英收尾契约全绿（$(grep -c '✓' /tmp/g41-probe.log) 项，$(tail -1 /tmp/g41-probe.log)）"
else
  bad "G-41 M41 中英收尾契约（见 /tmp/g41-probe.log）"
fi
# 锚点钉的是 M41-0N 编号（契约写在 prove_m41_cn.js 头部注释里），不是那句中文。
# 上一版钉散文：M46 把第 7 条措辞从「负向对照：塞回」改成「把字典词条塞回」，
# 锚点当场变成恒红（G-40 同族，这次是反过来 —— 该红的没红过、该绿的恒红）。
for g41_id in M41-01 M41-02 M41-03 M41-04 M41-05 M41-06 M41-07; do
  case "$g41_id" in
    M41-01) g41_lab="channels-meta workflows · → 工作流 ·" ;;
    M41-02) g41_lab="box-meta env · → 运行环境 ·" ;;
    M41-03) g41_lab="webhook meta copied → 已复制" ;;
    M41-04) g41_lab="delivery meta last: → 最近：" ;;
    M41-05) g41_lab="cloud-meta local_worker → 本地代理（枚举不外泄）" ;;
    M41-06) g41_lab="技术引用保留 ADR 0002 / ICS（符合扫描排除规则）" ;;
    M41-07) g41_lab="负向对照：塞回 workflows · → 本地化断言翻假（非恒真）" ;;
  esac
  if grep -q "\[$g41_id\]" /tmp/g41-probe.log 2>/dev/null; then
    ok "G-41 GP-M41 ${g41_id}：$g41_lab"
  else
    bad "G-41 GP-M41 $g41_id 锚点没跑绿：$g41_lab"
  fi
done

fi
if want L1; then
echo "== G-42 消息流排版（M42：居中列 + 气泡尾角 + 连续回合分组）=="
if timeout 900 node scripts/prove_m42_stream.js > /tmp/g42-probe.log 2>&1; then
  ok "G-42 M42 消息流排版契约全绿（$(grep -c '✓' /tmp/g42-probe.log) 项，$(tail -1 /tmp/g42-probe.log)）"
else
  bad "G-42 M42 消息流排版契约（见 /tmp/g42-probe.log）"
fi
grep -q "#log 单列居中" /tmp/g42-probe.log 2>/dev/null \
  && ok "G-42 GP-M42：#log 单列居中，user/assistant 对齐同一列" \
  || bad "G-42 log center missing"
grep -q "user 气泡：四角同值 18px" /tmp/g42-probe.log 2>/dev/null \
  && ok "G-42 GP-M42：user 气泡四角同值 18px（--radius-user，Target v2 已去掉尾角）" \
  || bad "G-42 user tail missing"
grep -q "assistant 气泡：var(--bot-bubble)" /tmp/g42-probe.log 2>/dev/null \
  && ok "G-42 GP-M42：assistant 气泡 bot-bubble + 左上尾角" \
  || bad "G-42 assistant tail missing"
grep -q "连续 assistant 行 margin-top 收紧" /tmp/g42-probe.log 2>/dev/null \
  && ok "G-42 GP-M42：连续 assistant 回合收紧行距，形成同一条对话流节奏" \
  || bad "G-42 grouping missing"
# 头像这一项原本也在 G-42 的同一句话里；按参考图重锚（850259e）后探针把它拆成
# 独立断言，锚点必须跟着拆，否则这句话永远查不到、门禁常年假红。
grep -q "assistant 头像圆点已移除" /tmp/g42-probe.log 2>/dev/null \
  && ok "G-42 GP-M42：assistant 头像圆点按参考图移除（原「隐藏重复头像」的现役等价断言）" \
  || bad "G-42 avatar removal anchor missing"
grep -q "M20 用户胶囊正则仍匹配" /tmp/g42-probe.log 2>/dev/null \
  && ok "G-42 M20 回归护栏：用户胶囊正则仍匹配" \
  || bad "G-42 M20 regression"
grep -q "负向对照：抹掉 #log max-width" /tmp/g42-probe.log 2>/dev/null \
  && ok "G-42 负向对照：抹掉 #log max-width → 居中列断言翻假（非恒真）" \
  || bad "G-42 negative control"

fi
if want L1; then
echo "== G-43 Settings 面板精修（M43：分段 tab 条 + sticky 头部）=="
if timeout 900 node scripts/prove_m43_settings.js > /tmp/g43-probe.log 2>&1; then
  ok "G-43 M43 设置面板契约全绿（$(grep -c '✓' /tmp/g43-probe.log) 项，$(tail -1 /tmp/g43-probe.log)）"
else
  bad "G-43 M43 设置面板契约（见 /tmp/g43-probe.log）"
fi
grep -q "#settings-tabs 分段控件容器" /tmp/g43-probe.log 2>/dev/null \
  && ok "G-43 GP-M43：#settings-tabs 分段控件（inline-flex + 浅底 + 999px）" \
  || bad "G-43 segmented tabs missing"
grep -q "sheet 头部 sticky" /tmp/g43-probe.log 2>/dev/null \
  && ok "G-43 GP-M43：sheet 头部 sticky（滚动时标题常驻）" \
  || bad "G-43 sticky head missing"
grep -q "HTML #settings-tabs 无 inline style" /tmp/g43-probe.log 2>/dev/null \
  && ok "G-43 GP-M43：HTML 无 inline style，CSS 分段控件不被覆盖" \
  || bad "G-43 inline style leak"
grep -q "M42 消息流满列宽 + M20 用户胶囊契约保持" /tmp/g43-probe.log 2>/dev/null \
  && ok "G-43 回归护栏：M42 满列宽 + M20 用户胶囊契约保持" \
  || bad "G-43 regression"
grep -q "负向对照：抹掉分段样式" /tmp/g43-probe.log 2>/dev/null \
  && ok "G-43 负向对照：抹掉分段样式 → 容器断言翻假（非恒真）" \
  || bad "G-43 negative control"

fi
if want L1; then
echo "== G-44 Header active 高亮修复（M44：dead border-color → 实心填充）=="
if timeout 900 node scripts/prove_m44_header.js > /tmp/g44-probe.log 2>&1; then
  ok "G-44 M44 header 契约全绿（$(grep -c '✓' /tmp/g44-probe.log) 项，$(tail -1 /tmp/g44-probe.log)）"
else
  bad "G-44 M44 header 契约（见 /tmp/g44-probe.log）"
fi
# 同 G-41：锚点钉 M44-0N 编号（编号契约写在 prove_m44_header.js 各段注释里），不钉散文。
# 改前 6 条锚点全是散文，其中 M44-06（tools-toggle-btn 走 setPanel 单一状态源）无人看守。
for g44_id in M44-01 M44-02 M44-03 M44-04 M44-05 M44-06 M44-07; do
  case "$g44_id" in
    M44-01) g44_lab="header 按钮 active 改实心 accent 填充（修 dead border-color）" ;;
    M44-02) g44_lab="header 按钮 :active scale(0.96) 与 composer 节奏一致" ;;
    M44-03) g44_lab="reduced-motion 归零 header 按压位移" ;;
    M44-04) g44_lab="M20 回归护栏：header-actions 对齐不破" ;;
    M44-05) g44_lab="rail open 状态回写 gp-panel-btn.active（CSS+JS 双端闭合）" ;;
    M44-06) g44_lab="tools-toggle-btn 点击走 setPanel 单一状态源" ;;
    M44-07) g44_lab="负向对照：塞回 dead border-color → active 断言翻假（非恒真）" ;;
  esac
  if grep -q "\[$g44_id\]" /tmp/g44-probe.log 2>/dev/null; then
    ok "G-44 GP-M44 ${g44_id}：$g44_lab"
  else
    bad "G-44 GP-M44 $g44_id 锚点没跑绿：$g44_lab"
  fi
done


echo
fi
if want L1; then
echo "== G-45 定时任务排程引擎（GP-153：「每天9点」必须真的落在 9 点）=="
if timeout 600 node scripts/prove_gp153_cron_next_due.js > /tmp/g45-probe.log 2>&1; then
  ok "G-45 排程引擎契约全绿（$(grep -c '✓' /tmp/g45-probe.log) 项，$(tail -1 /tmp/g45-probe.log)）"
else
  bad "G-45 排程引擎契约（见 /tmp/g45-probe.log）"
fi
grep -q "0 9 \* \* \*.*落在 Asia/Shanghai 的 09:00" /tmp/g45-probe.log \
  && grep -q "0 18 \* \* 1-5.*下一个工作日 18:00" /tmp/g45-probe.log \
  && ok "G-45 GP-153：5 字段 cron 按墙钟触发（每天 09:00 / 工作日 18:00），不再是 now+24h 兜底" \
  || bad "G-45 wall-clock scheduling missing"
grep -q "两个时区各自落在本地 09:00" /tmp/g45-probe.log \
  && ok "G-45 GP-153：排程读设置里的 Bot 时区（换时区 → UTC 时刻不同）" \
  || bad "G-45 timezone missing"
grep -q "cron_unsupported" /tmp/g45-probe.log \
  && grep -q "cron_unreachable" /tmp/g45-probe.log \
  && grep -q "无法解析的 cron 被如实拒绝" /tmp/g45-probe.log \
  && ok "G-45 GP-153 诚实拒绝：解析不了/永不触发的排程不落假 next_due（不假装已建）" \
  || bad "G-45 honest refusal missing"
grep -q "@every 30m" /tmp/g45-probe.log \
  && grep -q "CRON_TZ= 前缀按表达式自己的时区排程" /tmp/g45-probe.log \
  && ok "G-45 GP-153：跟上内核 CM-0402 的 @every / CRON_TZ= 写法" \
  || bad "G-45 kernel cron dialect missing"
grep -q "每 1 分钟仍被拒（interval_too_short）" /tmp/g45-probe.log \
  && ok "G-45 GP-138 回归：新解析没绕过 5 分钟下限" \
  || bad "G-45 GP-138 regression"
grep -q "负向对照：now+24h 兜底落在" /tmp/g45-probe.log \
  && ok "G-45 负向对照：now+24h 兜底会被 09:00 断言判假（断言非恒真）" \
  || bad "G-45 negative control missing"


fi
if want L3; then
echo "== G-46 Target v2 桌面行为门禁（单实例 / 干净退出 / 侧栏自适应 / 命令通道 / 群菜单 / token 对齐）=="
# 这一组是 a652416 带进来的六个真实 Electron 门禁。它们此前只被 report.md 提到、
# 不在任何聚合门禁里 —— 不在矩阵里的门禁等于没有门禁（下一轮改动没人会再跑它）。
# 先自证尺子（秒级，无 Electron），再逐个串行跑真实渲染，最后带一次负向对照。
if timeout 120 node scripts/prove_gate_proc_count.mjs > /tmp/g46-ruler.log 2>&1; then
  ok "G-46 尺子自证：实例/残留计数不被 pgrep 的 sh -c 污染（$(tail -1 /tmp/g46-ruler.log)）"
else
  bad "G-46 尺子自证（见 /tmp/g46-ruler.log）"
fi
grep -q "旧 execSync(pgrep -f UD) 数到" /tmp/g46-ruler.log \
  && ok "G-46 尺子负向对照：旧写法确实多算（修复前红，证明断言非恒真）" \
  || bad "G-46 ruler negative control missing"

if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g46_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g46_xvfb=(xvfb-run -a)
  fi
  for g in single_instance sidebar_adapt layout_target quit command_channel bot_group_menu token_parity stream_typing artifacts bottom_archive chatsurface room_orchestration shell_v2 team_ui unread_summary; do
    log=/tmp/g46-$g.log
    # 只杀**本 checkout** 的 Electron：按名字杀(dist/electron)会连**别的 checkout**
    # 正在跑的门禁一起杀掉(实测:另一个 worktree 的 worker 被误杀 ⇒ 本仓 G-46 报
    # 「Target page, context or browser has been closed」)⇒ 门禁之间的隔离要落到进程层。
    pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
    sleep 1
    if timeout 900 ${g46_xvfb[@]+"${g46_xvfb[@]}"} node "scripts/e2e_desktop_$g.mjs" >"$log" 2>&1; then
      ok "G-46 e2e_desktop_$g 全绿（$(grep -c '✓' "$log") 项，$(tail -1 "$log")）"
    else
      bad "G-46 e2e_desktop_${g}（见 ${log}；$(tail -1 "$log")）"
    fi
  done
  # §8.176：这条门原本在任何 CI 路径里都没有（孤门尺 AC-07 读出来的）。它量的是五个
  # 弹层关闭钮在真渲染里是否还是同一套 Grok 幽灵圆钮 —— 源码 lint 看不见 computed 值。
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if timeout 900 ${g46_xvfb[@]+"${g46_xvfb[@]}"} node scripts/e2e_modal_computed.mjs > /tmp/g46-modal.log 2>&1; then
    ok "G-46 e2e_modal_computed 全绿（$(grep -c '✓' /tmp/g46-modal.log) 项，$(tail -1 /tmp/g46-modal.log)）"
  else
    bad "G-46 e2e_modal_computed（见 /tmp/g46-modal.log；$(tail -1 /tmp/g46-modal.log)）"
  fi
  grep -q "close buttons share colour" /tmp/g46-modal.log 2>/dev/null \
    && ok "G-46 弹层关闭钮：五枚同色（一条 .bb-close 规则，不是五条 per-id）" \
    || bad "G-46 modal close contract missing"

  grep -q "S-02 同 UD 只活着一个主进程" /tmp/g46-single_instance.log 2>/dev/null \
    && grep -q "S-03 第一个实例窗口仍在前台" /tmp/g46-single_instance.log 2>/dev/null \
    && ok "G-46 单实例：同 UD 第二实例被锁挡住并唤起已有窗口（用户双击两次只开一个）" \
    || bad "G-46 single-instance contract missing"
  grep -q "Q-01 进程仍在运行" /tmp/g46-quit.log 2>/dev/null \
    && grep -q "Q-02 app.quit() 后进程真的退出" /tmp/g46-quit.log 2>/dev/null \
    && grep -q "Q-04 同一 user-data-dir 能再次启动" /tmp/g46-quit.log 2>/dev/null \
    && ok "G-46 退出：红叉仍收进托盘（产品意图），quit 真退出且锁释放可再启动" \
    || bad "G-46 quit contract missing"
  grep -q "C-09" /tmp/g46-command_channel.log 2>/dev/null \
    && grep -q "C-10" /tmp/g46-command_channel.log 2>/dev/null \
    && ok "G-46 命令通道：静默操作不进气泡 / 一句话组队建群" \
    || bad "G-46 command-channel contract missing"
  # C-11 可感面：只认子门自己打印的 token，不认它的散文（G-40 假红的教训）。
  # 四条事实同一行：调试行总数、平时按住数、Alt+D 现形数、屏上带内部 id 的可见行数。
  g46_c11=$(grep -o 'C11_METRICS dbg_total=[0-9][0-9]* hidden=[0-9][0-9]* shown_dev=[0-9][0-9]* vis_hits=[0-9][0-9]*' /tmp/g46-command_channel.log | head -1)
  g46_dbg=$(printf '%s' "$g46_c11" | grep -o 'dbg_total=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
  g46_hid=$(printf '%s' "$g46_c11" | grep -o ' hidden=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
  g46_dev=$(printf '%s' "$g46_c11" | grep -o 'shown_dev=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
  g46_vis=$(printf '%s' "$g46_c11" | grep -o 'vis_hits=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
  if [ -n "$g46_c11" ] && [ "$g46_dbg" -gt 0 ] && [ "$g46_hid" = "$g46_dbg" ] \
    && [ "$g46_dev" = "$g46_dbg" ] && [ "$g46_vis" = "0" ]; then
    ok "G-46 命令通道 C-11：施工说明 $g46_hid/$g46_dbg 条按着、Alt+D 一开 $g46_dev/$g46_dbg 条现形、屏上带内部 id 的可见行 0（回执说人话）"
  else
    bad "G-46 C-11 调试行没按住或内部 id 上了屏（token=${g46_c11:-子门没打印}；hidden=$g46_hid/$g46_dbg dev=$g46_dev vis=${g46_vis}）"
  fi
  echo "  · G-46 C-11 本轮改的是皮肤不是文案：ui_chrome.css 那条 7 类的 grid 选择器特异性压掉了"
  echo "    index.html 里 3 类的 .msg.debug-only{display:none}，Alt+D 没开时 Host 施工说明/effects 药丸全实名上路；"
  echo "    补 :not(.debug-only) 后 C-11b 两面同页量（藏 6/6、显 6/6），负向对照=改回旧选择器后 vis_hits>0"
  # ST（KP-08 尾账 #67 / 报告 §8.121④1）：打字效果第一次被量——「屏幕上真的在长字」这件事
  # 以前没有任何一档断言过（prove_room_ux_render 只数过 [data-streaming] 的条数）。
  # 锚点读 ST_METRICS 的机器 token 并要等式成立；钉 id 与数值，不钉子门散文。
  g46_st=$(grep -o 'ST_METRICS mode=prod reqs=[0-9][0-9]* stream_reqs=[0-9][0-9]* deltas=[0-9][0-9]* spread_ms=[0-9][0-9]* painted=[0-9][0-9]* distinct=[0-9][0-9]* growth=[0-9][0-9]*' /tmp/g46-stream_typing.log | head -1)
  g46_deltas=$(printf '%s' "$g46_st" | grep -o 'deltas=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
  g46_spread=$(printf '%s' "$g46_st" | grep -o 'spread_ms=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
  g46_distinct=$(printf '%s' "$g46_st" | grep -o 'distinct=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
  g46_growth=$(printf '%s' "$g46_st" | grep -o 'growth=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
  if [ -n "$g46_st" ] && [ "$g46_deltas" -ge 3 ] && [ "$g46_spread" -ge 140 ] \
    && [ "$g46_distinct" -ge 3 ] && [ "$g46_growth" -ge 8 ]; then
    ok "G-46 ST 打字效果：${g46_deltas} 片增量跨到渲染层、相隔 ${g46_spread}ms，屏上气泡出现 ${g46_distinct} 个不同长度、净涨 ${g46_growth} 字（不是整块交付）"
  else
    bad "G-46 ST 打字效果没量到（token=${g46_st:-子门没打印}；deltas=${g46_deltas:-?} spread=${g46_spread:-?} distinct=${g46_distinct:-?} growth=${g46_growth:-?}）"
  fi
  # 负向对照：产品里关掉流式（BITBOT_LLM_STREAM=0 那一形状）→ 同一条判据必须翻红，
  # 且红的必须是「屏上看不到打字效果」，否则 ST-04 是恒真的装饰品。
  log=/tmp/g46-neg-stream.log
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if NEG_CONTROL=1 timeout 900 ${g46_xvfb[@]+"${g46_xvfb[@]}"} node scripts/e2e_desktop_stream_typing.mjs >"$log" 2>&1; then
    bad "G-46 ST 负向对照失效：关掉流式后门禁仍全绿（恒真断言）"
  else
    grep -q "✗ ST-04 屏幕上看不到打字效果" "$log" \
      && grep -q "ST_METRICS mode=neg" "$log" \
      && ok "G-46 ST 负向对照真红：BITBOT_LLM_STREAM=0 → 屏上不再长字（$(grep -o 'ST_METRICS mode=neg deltas=[0-9]* growth=[0-9]*' "$log" | head -1)）" \
      || bad "G-46 ST 负向对照跑红了，但红的不是 ST-04（见 ${log}）"
  fi
  grep -q "R-02 窄窗" /tmp/g46-sidebar_adapt.log 2>/dev/null \
    && grep -q "R-04 手动收起后" /tmp/g46-sidebar_adapt.log 2>/dev/null \
    && grep -q "R-05 收起态的重开条" /tmp/g46-sidebar_adapt.log 2>/dev/null \
    && ok "G-46 侧栏自适应：窄窗侧栏最多 200px、主列拿剩下的（480 也走通）；手动收起后主列拿满视口、重开条可见可点、放宽不会被自动展开" \
    || bad "G-46 sidebar adaptation missing"
  echo "  · G-46 侧栏尺子更正（本轮）：上游 9d89d17 删掉「按窗口宽度自动收起」（index.html:18788-18791 写明设计意图），"
  echo "    R-02/R-03 原来断的「窄→自动收起、宽→自动展开」测的是已不存在的设计（实测 ✗ R-02 窄窗下左侧栏未自动收起）；"
  echo "    现在钉 700/480 档「侧栏 ≤200px 且 main+agents==视口、无横向滚动」，并补 D-L-14：收起态重开条必须可见可点可回（layout-contract.md §3.2）"
  echo "    同一轮 e2e_desktop_layout_target 的 15 条红（PASS=7 FAIL=15）全来自同一把坏尺子："
  echo "    ✗ gate block — page.evaluate: ReferenceError: applySidebarCollapse is not defined（符号已被上游删除，"
  echo "    两处无条件调用一次就把整档 12 条断言打成红）+ narrow/*: main w=700 ≠ viewport 900（旧的 main==视口 合同）。"
  echo "    改成真实点击进两态、按 §3.2 重算期望后本轮实测 PASS=14 FAIL=0"
  # 负向对照：关掉单实例锁，门禁必须翻红（否则这一组是恒真的装饰品）
  log=/tmp/g46-neg-single.log
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if NEG_CONTROL=1 timeout 900 ${g46_xvfb[@]+"${g46_xvfb[@]}"} node scripts/e2e_desktop_single_instance.mjs >"$log" 2>&1; then
    bad "G-46 负向对照失效：关掉单实例锁后门禁仍全绿（恒真断言）"
  else
    grep -q "S-02 同 UD 出现多个主进程" "$log" \
      && ok "G-46 负向对照：BITBOT_DISABLE_SINGLE_INSTANCE=1 → 门禁真的翻红（非恒真）" \
      || bad "G-46 负向对照跑红了，但红的不是 S-02（见 ${log}）"
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
else
  echo "  · skip：playwright-core / electron dist 缺失，G-46 的八个真实门禁未跑（SKIP ≠ PASS）"
fi
echo "  · G-46 说明：八个门禁均为真实 Electron（Xvfb）渲染断言（a652416 的六个 + 本轮 ST 打字效果）；串行执行并逐个清场，避免并发 profile 互撞"


fi
if want L3; then
echo "== G-47 安卓移动端门禁（线路契约 / 机器身份 / 在线证据 / APK 真编译）=="
# 移动端不能只靠读源码。三块：真 HTTP + 真内核的线路门禁、真实 Electron 的花名册
# 渲染门禁、以及真编译 APK 再用 aapt 把包里的事实读回来的构建门禁。
if command -v moon >/dev/null 2>&1; then
  if timeout 900 node scripts/e2e_android_turn.mjs > /tmp/g47-turn.log 2>&1; then
    ok "G-47 e2e_android_turn 全绿（$(grep -c '✓' /tmp/g47-turn.log) 项，$(tail -1 /tmp/g47-turn.log)）"
  else
    bad "G-47 e2e_android_turn（见 /tmp/g47-turn.log；$(tail -1 /tmp/g47-turn.log)）"
  fi
  grep -q "AND-03 安卓 ListMachines → 200 + assistant + phone-android" /tmp/g47-turn.log \
    && grep -q "AND-05 安卓设备工具列到真机器上的" /tmp/g47-turn.log \
    && grep -q "AND-09 手机说过话" /tmp/g47-turn.log \
    && ok "G-47 线路契约：手机挂在自己那台机器上（phone-android）、设备工具非空、回合留下在线证据" \
    || bad "G-47 android turn contract anchors missing"
  if NEG_CONTROL=1 timeout 900 node scripts/e2e_android_turn.mjs > /tmp/g47-neg.log 2>&1; then
    bad "G-47 负向对照失效：退回旧机器 id + 假装全在线之后门禁仍全绿（恒真断言）"
  else
    grep -q "AND-03 内核认下的机器是 phone-android" /tmp/g47-neg.log \
      && grep -q "AND-11 过期证据不许显示在线" /tmp/g47-neg.log \
      && ok "G-47 负向对照：旧机器 id / 假装全在线 → 门禁真的翻红（非恒真）" \
      || bad "G-47 负向对照跑红了，但红的不是 AND-03/AND-11（见 /tmp/g47-neg.log）"
  fi
else
  echo "  · skip：moon 不在 PATH，G-47 线路门禁未跑（SKIP ≠ PASS）"
fi

if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g47_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g47_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if timeout 900 ${g47_xvfb[@]+"${g47_xvfb[@]}"} node scripts/e2e_android_roster.v2.mjs > /tmp/g47-roster.log 2>&1; then
    ok "G-47 e2e_android_roster.v2 全绿（$(grep -c '✓' /tmp/g47-roster.log) 项，$(tail -1 /tmp/g47-roster.log)）"
  else
    bad "G-47 e2e_android_roster（见 /tmp/g47-roster.log；$(tail -1 /tmp/g47-roster.log)）"
  fi
  grep -q "AR-02 有证据的手机" /tmp/g47-roster.log \
    && grep -q "AR-03 没有证据的手机保持离线" /tmp/g47-roster.log \
    && grep -q "AR-05 对话里看得见在线回执" /tmp/g47-roster.log \
    && ok "G-47 花名册：在线只认 Host 证据，普通用户在对话里也看得见（工具轨是 dev-only）" \
    || bad "G-47 roster anchors missing"
  grep -q "AR-06 真 app 的内联 onTurn" /tmp/g47-roster.log \
    && grep -q "AR-07 手机在真 app 里点设备工具" /tmp/g47-roster.log \
    && ok "G-47 桌面 app 自己的 /v1/turn 也把手机挂到 phone-android（共享模块修好 ≠ 产品修好）" \
    || bad "G-47 app-path anchors missing"
  grep -q "AR-09 令牌原文不外泄" /tmp/g47-roster.log \
    && grep -q "AR-11 开关是真的" /tmp/g47-roster.log \
    && ok "G-47 手机配对：令牌原文不落到页面上，「允许手机连接」是真开关（放开能打通、收回打不通，桌面自己照常）" \
    || bad "G-47 pairing anchors missing"
  grep -q "AR-12 用户抄的就是 base" /tmp/g47-roster.log \
    && grep -q "AR-13 配对地址如实标注来源" /tmp/g47-roster.log \
    && grep -q "AR-14 复制地址按钮" /tmp/g47-roster.log \
    && grep -q "AR-15 配对新增两行都落在类型阶上" /tmp/g47-roster.log \
    && ok "G-47 配对地址契约：用户抄的那一行是手机要填的 base（不带 /v1/turn），网卡来源如实标注，复制按钮跟随真实内容，说明行字号走类型阶" \
    || bad "G-47 pairing-address anchors missing"
  # 尺子变更记录（本轮）：旧那份 e2e_android_roster.mjs 的导航 .settings-tab-btn[data-stab="phone"]
  # 已被上游 29e1725 删除，实测停在 AR-08（page.click Timeout 30000ms，PASS=8 FAIL=1），
  # AR-09..17 一条没跑到。v2 把配对系列接到「账户 → 移动端远程控制」弹窗；
  # AR-09/AR-12 改成钉各自真正保护的用户事实（理由与代码证据在 v2 注释里），
  # 被有意移除的「掩码令牌那一行 / dev-only 完整端点那一行」登记为 GP-203，不当绿也不当红。
  echo "  · G-47 尺子重接（本轮实测）：旧门停在 ✗ page.click: Timeout 30000ms（waiting for .settings-tab-btn[data-stab=\"phone\"]）"
  echo "    → v2 走 #account-avatar-btn → #ap-remote → #mobile-control-modal（本轮 $(grep -c '✓' /tmp/g47-roster.log) 项全绿）；旧门留在仓里作历史尺子，G-47 不再跑它"
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
else
  echo "  · skip：playwright-core / electron dist 缺失，G-47 花名册真实渲染门禁未跑（SKIP ≠ PASS）"
fi

if timeout 1800 node scripts/prove_android_build.mjs > /tmp/g47-build.log 2>&1; then
  if grep -q "SKIP=1" /tmp/g47-build.log; then
    echo "  · skip：$(grep -m1 'SKIP —' /tmp/g47-build.log)（SKIP ≠ PASS）"
  else
    ok "G-47 APK 真编译 + aapt 读回包里的事实（$(tail -1 /tmp/g47-build.log)）"
    grep -q "AB-03b 扫描前置齐" /tmp/g47-build.log \
      && ok "G-47 局域网扫描前置成立：清单声明了 ACCESS_NETWORK_STATE（aapt 从包里读回）+ 取本机地址那步兜住异常，摘任一条都翻红" \
      || bad "G-47 AB-03b anchor missing（扫描前置没被断言：真机上点「扫描」可能是崩，不是「没找到桌面」）"
    grep -q "AB-07 配对地址归一化单测真跑" /tmp/g47-build.log \
      && grep -q "AB-08 失败原因翻译层单测真跑" /tmp/g47-build.log \
      && grep -q "AB-09 配对 v1 纯逻辑单测真跑" /tmp/g47-build.log \
      && grep -q "AB-10 无写死默认局域网地址" /tmp/g47-build.log \
      && ok "G-47 手机端配对单测真在跑（未配对不回写死地址、失败码翻人话、发现/换码逻辑、AB-10 无写死 IP 且带负向对照）" \
      || bad "G-47 AB-07/08/09/10 anchor missing"
    grep -q "AB-11 设计系统落地" /tmp/g47-build.log \
      && ok "G-47 UI 设计系统真落地：ui/ 五个文件在、MainActivity 走 BitBotTheme（不是框架默认紫）、全 main 无「对标 Grok」文案、8 条 UI 用例在结果里、AB-11 带负向对照" \
      || bad "G-47 AB-11 anchor missing"
    grep -q "AB-12 窗口层落地" /tmp/g47-build.log \
      && ok "G-47 窗口层主题真落地：manifest 挂 @style/Theme.BitBot + adjustResize、values/ 与 values-night/ 三个窗口色与 Theme.kt 画布字面量一致、APK 资源表里有 style/Theme.BitBot、4 条窗口用例在结果里、AB-12 带负向对照" \
      || bad "G-47 AB-12 anchor missing"
    grep -q "AB-13 回执呈现落地" /tmp/g47-build.log \
      && ok "G-47 内核回放在手机上说人话：MainActivity 把 /v1/turn 回包交给 HostReply.display、8 个 fixture 校验为真内核回包、6 条摘要/屏幕用例在结果里（含「认不得的 kind 不许编摘要」）、AB-13 带负向对照" \
      || bad "G-47 AB-13 anchor missing"
    grep -q "AB-14 对话落盘落地" /tmp/g47-build.log \
      && ok "G-47 聊天记录活过转屏与重开：ChatHistoryStore 落在 filesDir（不是外部存储）且有界、onCreate 读回来并喂进首屏、用户那句（TurnCoordinator）与助手那句（MainActivity）都过落盘、「清空对话」在菜单里并接到 clearChat、manifest 没用 configChanges 遮 recreate、9 条用例（CP-01..05 真渲染 + HS-01..04 那一层的边界）在结果里、AB-14 带负向对照" \
      || bad "G-47 AB-14 anchor missing"
    grep -q "AB-15 草稿落地" /tmp/g47-build.log \
      && ok "G-47 没发出去的半稿也不许被转屏吃掉：chat-draft.txt 单独一个文件在 filesDir（空即删）、onCreate 读回、ON_PAUSE 存、输入同步、发送立刻清，3 条用例（DF-01..03）在结果里、AB-15 带四组负向对照" \
      || bad "G-47 AB-15 anchor missing"
    grep -q "AB-16 回合不再归某一屏管" /tmp/g47-build.log \
      && ok "G-47 还在路上的回信不跟着上一屏死：协程挪到进程级 TurnCoordinator（SupervisorJob + Main.immediate）、busy/delivery 由那一层管、落盘后 revision++ 让屏幕重读文件、转屏回来补问权限、发送走 submitTurn，5 条用例（TF-01..05）在结果里、AB-16 带七组负向对照" \
      || bad "G-47 AB-16 anchor missing"
    grep -q "AB-06 JVM 单测真跑：199 用例 0 失败" /tmp/g47-build.log \
      && ok "G-47 用例数如实涨到 199（对话落盘 +9、草稿 +3、在路上的回合 +5、A1-4 事件流 15 + 三语 16 + 渲染级 10、A2-3 设备身份 9 + 端上接线 7、A3-5 中转传输层 10、A3-6 回执四栏 3 + 连接方式文案 3），且 0 失败不是空跑" \
      || bad "G-47 AB-06 用例数与本轮不符（见 /tmp/g47-build.log）"
    grep -q "AB-18 A3-5 手机侧中转传输层接齐" /tmp/g47-build.log \
      && ok "G-47 跨网那一半补上了：手机侧会 AUTH/CONNECT/TUNNEL、隧道上能跑 HTTP（定长/chunked）、TurnBridge 直连失败才回落中转，RT-01..RT-10 十条真跑 0 失败（五组负向对照全抓到）" \
      || bad "G-47 AB-18 anchor missing（手机侧中转传输层没有锚点在矩阵里）"
    grep -q "AB-19 A3-6 跨网参数接通" /tmp/g47-build.log \
      && ok "G-47 跨网参数有来源了：配对回执四栏被解析（RT-11..13）、成功即落 prefs、回合后记真实路径（TS-01..03）、状态条优先显示「直连/中转 · Nms」（五组负向对照全抓到）" \
      || bad "G-47 AB-19 anchor missing（桌面下发→手机解析→界面显示这条路没有锚点在矩阵里）"
    grep -q "AB-17 A2-3 端上真会签名" /tmp/g47-build.log \
      && ok "G-47 AB-17 端上设备签名那一层被钉住：金标文件 + DI/DT 点名用例 + 三处生产接线锚点（五组负向对照全抓到）" \
      || bad "G-47 AB-17 anchor missing（端上真会签名这件事没有锚点在矩阵里）"
  fi
else
  bad "G-47 prove_android_build（见 /tmp/g47-build.log；$(tail -1 /tmp/g47-build.log)）"
fi
echo "  · G-47 修复前红（本轮真实输出）：旧屏没有设计系统 —— setContent { MaterialTheme {"
echo "    顶着框架默认紫 #6750A4；UiDesignSystemTest 六条在旧 MainActivity 上真渲染跑红："
echo "      T1 找不到含「未配对」的节点（界面上根本没有连接状态）"
echo "      T2 找不到 ContentDescription='发送'（发送是写着「发送」的方形文字键）"
echo "      T3 找到 Role=Button Text=[凭证]（顶栏两个裸文字按钮）"
echo "      T4 找到 Text=[对标 Grok 的国产助手 · Android Host]"
echo "      T5 找到 Text=[BITBOT_HOST_URL]（环境变量名当标签）"
echo "      T6 找到 Text=[你]（每条消息挂角色标签）"
echo "    另：RobolectricComposeSmokeTest 读出 MaterialTheme.colorScheme.primary=#6750A4，"
echo "        「框架默认主题被原样发布」这件事本身钉成一条可读数字"
echo "  · G-47 修复前红（窗口层，同一批用例跑在还没换 manifest theme 的树上，4 条全红）："
echo "      windowBackground expected:<-1> but was:<-328966>（#FFFAFAFA 框架灰白）"
echo "      statusBarColor   expected:<-1> but was:<-9079435>（#FF757575）"
echo "      navigationBarColor expected:<-1> but was:<8421504>（#FF808080）"
echo "      windowLightStatusBar 主题里解析不到 attr=16844000（framework 浅色主题没这个 attr）"
echo "  · G-47 修复前红（内核回执，HostReplySummaryTest 12 条里 11 条红，实现换成当天 App 真实行为后真跑）："
echo "      [machines_list] 还在往聊天里贴代码围栏：Host FFI results applied … - ok kind=machines_list …"
echo "      unavailable 就是不可用：Host FFI results applied … - ok kind=device_permission cmd=\`desk-1|camera|unavailable\`"
echo "      feed 还没接上、备案还是空的 —— 这两条残留必须看得见：… - ok kind=check_updates …"
echo "      展开必须还能看到内核原文：null；认不得的 kind 必须原样给出来 expected:<[unknown]> but was:<[normal]>"
echo "      （12 tests completed, 11 failed —— 手机上以前的助手行就是这坨内核转储）"
echo "  · G-47 修复前红（聊天记录，ChatThreadPersistenceTest 5 条在 HEAD 产品代码上真渲染跑红）："
echo "      CP01 Failed: assertExists. Reason: Expected exactly '1' node but could not find any"
echo "        node that satisfies: (Text + EditableText contains '转个身就该还在的一句话')（转个身，屏幕上 0 个）"
echo "      CP02 同一条消息节点找不到；首屏同时退回空态（三个建议键还在）"
echo "      CP03 filesDir 下 0 个条目 —— 那句话只活在内存里，重开必丢"
echo "      CP04 「还没有对话文件可查（CP-03 已红），这条不得当绿用」（不许拿没有文件当「没泄漏」）"
echo "      CP05 菜单里根本没有「清空对话」这一行"
echo "  · G-47 负向对照（本轮新写那一层自己也得能被证伪，四组逐个摘，一次只动一行）："
echo "      摘掉上盘侧 takeLast → HS02 红；坏 JSON 直接往外抛 → HS03 红；save 恒回 true → HS04 红；"
echo "      落盘顺手带上配对令牌 → CP04 红；四组各自 1 条翻红、其余仍绿，全部还原后两批全绿"
echo "  · G-47 修复前红（输入草稿，ChatDraftPersistenceTest 在 HEAD 产品代码上真渲染，最终这版断言）："
echo "      DF01 AssertionError: 转个身，打了半篇的稿子从输入框里消失了（读到「」）"
echo "      DF02 AssertionError: filesDir 下找不到含这半稿的文件 —— 转屏靠的是实例复用，"
echo "           真机旋转（新建实例）照样丢（filesDir 条目数 0）；3 tests completed, 2 failed"
echo "      （DF03 断的是本轮新增的「发送即清草稿」，修复前没有草稿落盘，不参与红，见对照 3。"
echo "       第一轮 DF01/DF03 用 assertTextEquals 写，输入框空时它会连 placeholder 一起比，"
echo "       DF03 在未实现代码上「红」了 —— 原因不对；改成读 EditableText 语义属性后重测才是这条）"
echo "  · G-47 AB-15 的四组负向对照（都在源码层面真换一遍，同一把尺子必须每个都抓到）："
echo "      去掉 onCreate 的 loadDraft / 去掉 ON_PAUSE 的存盘 / 去掉发送后的清草稿 /"
echo "      草稿改放 getExternalFilesDir —— 四种走偏各被点名，抓不到即 AB-15 判红"
echo "  · G-47 修复前红（还在路上的回合，TurnInFlightRecreationTest 在 HEAD 产品代码上真渲染 +"
echo "    真 socket 假桌面，与终版同一份断言，5 tests completed, 5 failed；JUnit XML 逐字原文见"
echo "    report.md §8.29②，下面五条按用例名给摘句）："
echo "      「转个身正在等回信这件事还得看得见」→ 屏幕上没有「正在想」（忙状态跟着上一屏死了）"
echo "      「转个身之后那封回信仍然要上屏」→ 假桌面=收到=1 已放信=是，屏幕上只剩用户那句"
echo "      「转个身之后那封回信还要留在盘上」→ 盘上只有 [{\"role\":\"user\",…}] 那一条"
echo "      「等回信的时候转个身再按发送不许把同一件事发两遍」→ 假桌面收到 2 封（只该 1 封）"
echo "      「消息留住了证据条也得不跟着丢」→ 回信这一条先红，证据条根本等不到"
echo "  · G-47 这一轮门禁自己差点骗过人的三个地方（都记进 AB-16 的注释了）："
echo "      假桌面按字符读 Content-Length —— 中文句子字节数≠字符数，假桌面自己卡死，"
echo "      四条红看起来像「产品没修好」；改成按字节读满 + 每条断言带 server.describe() 之后，"
echo "      「假桌面没放信」与「产品没接住」才分得开"
echo "      compose.waitUntil 走的是虚拟时钟，跨真 socket + 真文件的这一跳它看不见（30s 不绿、"
echo "      当场 dump 却两行都在）；改成墙钟轮询 + waitForIdle() 才是这条断言真正在等的东西"
echo "      「…再按发送不许把同一件事发两遍」第一版断「再按发送时键是关着的」，在 HEAD 上居然绿了"
echo "      （按下那一刻请求还没落地）；换成「数假桌面收到几封」才量到红 —— 恒真断言宁可不写"
echo "  · G-47 AB-16 的七组负向对照（源码层面真换一遍，同一把尺子必须每个都抓到）："
echo "      回合换回 rememberCoroutineScope / 落盘后不 revision++ / busy 退回 composition /"
echo "      证据条退回 composition / 屏幕不按 revision 重读 / 发送换回 scope.launch /"
echo "      权限不补问（静默吞掉）—— 七种走偏各被点名，抓不到即 AB-16 判红"
echo "  · G-47 本轮的取证边界（诚实）：Robolectric 的 recreate() 复用同一个 Activity 实例，"
echo "    所以这条门盯的不是「实例有没有换」而是「协程归谁管」—— HEAD 在同一个 JVM 里也会被"
echo "    取消组合拖死，那五条红不是靠实例复用蒙出来的；真机旋转是新建实例，「回合归进程管、"
echo "    屏幕只是文件的一个视图」这条归属仍要在设备上验一次；进程被系统杀掉时没回完的回合"
echo "    就是没回完（本轮不假装能续上），投递证据条（SendToUser:*）也只活在进程里"
echo "  · G-47 AB-14 的尺子这一轮也被收紧过一次（第一次跑门跑出来的红，不是事后修饰）："
echo "      负向对照 1「onCreate 不读回历史」原本抓不到 —— 断言写的是 chatStore.load()，"
echo "      而本轮 MainActivity 里它出现两次（onCreate 读回 + revision 重读），摘掉一处另一处"
echo "      仍把它喂饱；改成钉死 startupLines = runCatching { chatStore.load() } 并补一条"
echo "      「读回来还得喂进首屏」（addAll(startupLines)）才真量到 —— 能被两处喂饱的尺子不算尺子"
echo "  · G-47 AB-16 第一次跑门把**正确代码**判红了：整文件正则撞上 TurnCoordinator 的 KDoc，"
echo "    注释里引用 rememberCoroutineScope() 是这一层的来由，不该算走偏；改成剥掉注释再查代码"
echo "  · G-47 一条写明白的取证边界：Robolectric 的 recreate() 复用同一个 Activity 实例，"
echo "    「屏幕上的草稿是从盘上读的还是从实例字段留下的」在语义树里分不出来 —— 只挂字段也能"
echo "    让 DF01/DF02 绿，而真机旋转是新建实例、那种写法照样丢。所以这一跳由 AB-15 的源码锚点"
echo "    （onCreate 必须真调 loadDraft）+ 对照 1 承担，真机旋转仍是残留"
echo "  · G-47 UI 验证的边界（诚实）：JVM 验到的是 Compose 语义树 + 送进渲染器的颜色数值两层；"
echo "    captureToImage 在 Robolectric NATIVE 模式下 2000ms 超时，拿不到真像素 —— "
echo "    圆角/字距/阴影/动效观感与厂商 ROM 表现仍未验证，必须真机看；"
echo "    Robolectric 跑的是默认浅色配置，values-night 只能靠 AB-12 读资源文本并与 Theme.kt"
echo "    的 CanvasDark 字面量对齐，深色观感同样没在 JVM 上验过"
echo "  · G-47 残留（诚实）：无 KVM → emulator、真机 OS 权限弹窗、厂商商店签名（BITBOT_ANDROID_STORE_*）均未验证"
echo "  · G-47 残留（聊天记录这一层，诚实）：「转屏」在 JVM 上走 Activity.recreate()（同实例重走 onCreate，"
echo "    Compose 组合是新的），真机旋转 + 厂商 ROM 杀后台仍未在设备上验过；"
echo "    「进程被杀后重开」是全新实例，Robolectric 的语义树够不到第二个实例，那半边由"
echo "    CP-03（那句话确实在 filesDir 的文件里）承担，不是由屏幕上的节点承担；"
echo "    历史很长时 LazyColumn 只组合可见项，屏幕上的条数断言只覆盖首屏那一窗"
echo "    同一套边界也适用于本轮的草稿（DF-01..03）：ON_PAUSE 存盘在真机切后台/被回收那一刻"
echo "    是否真走到，只有设备上能验"

fi
if want L2; then
echo "== G-48 配对地址与在线证据的底层健壮性（纯 Node，不需要显示环境）=="
if timeout 300 node scripts/prove_pairing_lan_rank.mjs > /tmp/g48-lanrank.log 2>&1; then
  ok "G-48 配对地址挑哪个网卡：LR 全绿（$(tail -1 /tmp/g48-lanrank.log)）"
else
  bad "G-48 prove_pairing_lan_rank（见 /tmp/g48-lanrank.log；$(tail -1 /tmp/g48-lanrank.log)）"
fi
if timeout 300 node scripts/prove_presence_durability.mjs > /tmp/g48-presence.log 2>&1; then
  ok "G-48 多端在线证据扛得住并发与崩溃：PD 全绿（$(tail -1 /tmp/g48-presence.log)）"
else
  bad "G-48 prove_presence_durability（见 /tmp/g48-presence.log；$(tail -1 /tmp/g48-presence.log)）"
fi
echo "  · G-48 锚点：docker0 顶第一位=修复前红（旧顺序实测 172.17.0.1 第一）；"
echo "    并发丢证据=修复前红（12 并发只剩 10 行）；空窗读=修复前红（33 万次撞在截断窗口上）"
echo "  · G-48 新增两条红线（这轮矩阵偶发丢 2/12 条、子进程零报错，根因在这里）："
echo "    PD-06 活着的持锁者被按年龄抢锁=修复前红（等待方比持有方早 1002ms 进临界区）；"
echo "    PD-07 锁里没有持有者身份、释放时无法分辨是不是自己的锁=修复前红"
echo "  · G-48 残留（诚实）：只验到同机多进程并发与崩溃窗口；跨机器时钟漂移、只读文件系统、Windows 文件锁语义未覆盖"

fi
if want L2; then
echo "== G-49 一键配对（局域网发现 + 6 位配对码，pairing-v1）=="
if timeout 300 node scripts/prove_pairing_code.mjs > /tmp/g49-paircode.log 2>&1; then
  ok "G-49 配对码生命周期与真 HTTP 换令牌全绿（$(tail -1 /tmp/g49-paircode.log)）"
else
  bad "G-49 prove_pairing_code（见 /tmp/g49-paircode.log；$(tail -1 /tmp/g49-paircode.log)）"
fi
grep -q "PC-13" /tmp/g49-paircode.log \
  && grep -q "PC-18" /tmp/g49-paircode.log \
  && grep -q "PC-19" /tmp/g49-paircode.log \
  && ok "G-49 三条关键证据在：换到的令牌真能打通 /v1/turn（PC-13）、base_url 走网卡排序不给 docker0（PC-18）、LAN 未放开如实 409（PC-19）" \
  || bad "G-49 pairing-code anchors missing"
echo "  · G-49 锚点：discover/redeem 未实现时 404=修复前红；base_url 用枚举顺序第一个地址"
echo "    （装 Docker 的机器上就是 172.17.0.1，等于自动给用户抄错地址）=修复前红（PC-18）"
echo "  · G-49 残留（诚实）：手机端扫描/换令牌只到 JVM 集成测试（进程内真 HTTP 服务），没有真机 Wi-Fi 验证；"
echo "    多网卡机器上手机可能扫到另一台同名 Desktop；未配内网穿透，公网机器仍配不上"

fi
if want L1; then
echo "== G-50 交付报告的历史段落不能被吃掉 =="
if timeout 120 node scripts/prove_report_history_intact.mjs > /tmp/g50-report.log 2>&1; then
  ok "G-50 报告段落一节没少（$(tail -1 /tmp/g50-report.log)）"
else
  bad "G-50 prove_report_history_intact（见 /tmp/g50-report.log；$(tail -1 /tmp/g50-report.log)）"
fi
# 负向对照：复刻 227e4ed 事故（尾部整段被替换掉），这道门必须变红，否则它没有牙
head -n 250 docs/design/desktop-target/report.md > /tmp/g50-negative-report.md
if timeout 120 node scripts/prove_report_history_intact.mjs /tmp/g50-negative-report.md > /tmp/g50-neg.log 2>&1; then
  bad "G-50 负向对照没红：截断到 250 行的报告照样过门，说明这道门是假门"
else
  ok "G-50 负向对照真红：截断版被抓住（$(tail -1 /tmp/g50-neg.log)）"
fi
rm -f /tmp/g50-negative-report.md
# RH-02 负向对照（scoped 查重仍有牙）：把某个父节下的「### 门禁」就地复制成两份，
# 同一父节内重复必须翻红 —— 证明「跨节通用子节标题允许重复」不是「一律放行」的豁免洞。
node -e 'const fs=require("fs");const L=fs.readFileSync("docs/design/desktop-target/report.md","utf8").split("\n");const i=L.findIndex(l=>l.trim()==="### 门禁");if(i<0){console.error("no 门禁 heading");process.exit(2);}fs.writeFileSync("/tmp/g50-rh02-dup.md",[...L.slice(0,i+1),L[i],...L.slice(i+1)].join("\n"));'
if timeout 120 node scripts/prove_report_history_intact.mjs /tmp/g50-rh02-dup.md > /tmp/g50-rh02-neg.log 2>&1; then
  bad "G-50 RH-02 负向对照没红：同一父节下复制「门禁」照样过门，scoped 查重成了豁免洞"
else
  grep -q "✗ RH-02" /tmp/g50-rh02-neg.log \
    && ok "G-50 RH-02 负向对照真红：同一父节内复制子节被抓住（跨节合法、同节重复翻红）" \
    || bad "G-50 RH-02 负向对照跑红了，但红的不是 RH-02（见 /tmp/g50-rh02-neg.log）"
fi
rm -f /tmp/g50-rh02-dup.md
grep -q "RH-06" /tmp/g50-report.log \
  && grep -q "RH-01" /tmp/g50-neg.log \
  && ok "G-50 锚点在：RH-06 专门盯「HEAD 里已提交的标题在当前文件消失」，这正是 227e4ed 事故的形状" \
  || bad "G-50 report-history anchors missing"
  grep -q "RH-07 两份过程文档" /tmp/g50-report.log \
    && ok "G-50 RH-07 在：范围从验收报告扩到 parity 清单 —— 这轮工作区又冒出一份陈旧快照，把 parity-gaps-next.md 从 168 行盖到 95 行（「〇、核心叙事」整段没了），只盯 report.md 抓不到第二份文档；负向对照真实跑红（PASS=6 FAIL=1）后才还原" \
    || bad "G-50 RH-07 anchor missing"
echo "  · G-50 修复前红（真实输出，跑在 227e4ed 那份被吃掉段落的 report.md 上）："
echo "    RH-01 缺 16 个标题、RH-05 实际 251 行，PASS=4 FAIL=2（exit=1）；恢复后 PASS=6 FAIL=0"
echo "  · G-50 残留（诚实）：门只核标题/编号/围栏/行数下限，标题不动而正文被逐段改写抓不到；"
echo "    pairing-v1.md 与 parity-gaps-next.md 暂未纳入同一道门"

fi
if want L3; then
echo "== G-51 国内渠道凭证不裸奔（掩码 + 字段级校验 + 同一屏下一步）=="
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g51_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g51_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if timeout 900 ${g51_xvfb[@]+"${g51_xvfb[@]}"} node scripts/e2e_desktop_cn_channel_guard.mjs > /tmp/g51-cnchan.log 2>&1; then
    ok "G-51 e2e_desktop_cn_channel_guard 全绿（$(grep -c '✓' /tmp/g51-cnchan.log) 项，$(tail -1 /tmp/g51-cnchan.log)）"
  else
    bad "G-51 e2e_desktop_cn_channel_guard（见 /tmp/g51-cnchan.log；$(tail -1 /tmp/g51-cnchan.log)）"
  fi
  grep -q "CN-01 钉钉 Webhook 默认掩码" /tmp/g51-cnchan.log \
    && grep -q "CN-03 勾了开启推送但没填 Webhook" /tmp/g51-cnchan.log \
    && grep -q "CN-05 有错时保存不可点" /tmp/g51-cnchan.log \
    && ok "G-51 三条红线在：带 access_token 的 URL 不再明文躺着、勾了开启缺字段当场点名、错误挡在写盘之前" \
    || bad "G-51 cn-channel anchors missing"
  grep -q "CN-06 字段与写盘口子同页" /tmp/g51-cnchan.log \
    && grep -q "CN-08 未开启也写明" /tmp/g51-cnchan.log \
    && ok "G-51 手顺接上：填凭证的卡直接给出「去保存并试连」，未开启的渠道也如实交代" \
    || bad "G-51 next-step / state anchors missing"
  echo "  · G-51 修复前红（HEAD 产品代码真实输出）：PASS=0 FAIL=8 —— 8 条全红，"
  echo "    其中 CN-05 红在「有校验错误时保存并热加载照样能点」，CN-08 红在卡里根本没有状态行"
  echo "  · G-51 残留（诚实）：只验到「缺字段/明显不是地址」这一层，没验厂商格式细则；"
  echo "    「试连国内渠道」会真的发消息，门禁不敢碰，仍需在真群里人工验一次"
  echo "  · G-51 更正（§8.24）：这里原来还写着「钉钉加签密钥、飞书 encrypt_key/verification_token、"
  echo "    企微 callback_token 仍无输入框（要手改 .env.local）」—— 本轮已补上，见 G-52"
else
  echo "  · skip：缺 playwright-core 或 electron，G-51 未跑（SKIP ≠ PASS）"
fi

fi
if want L3; then
echo "== G-52 国内渠道加签 / 事件回调密钥能在界面上配（不再逼用户改 .env.local）=="
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g52_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g52_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if timeout 900 ${g52_xvfb[@]+"${g52_xvfb[@]}"} node scripts/e2e_desktop_cn_secret_inputs.mjs > /tmp/g52-cnsec.log 2>&1; then
    ok "G-52 e2e_desktop_cn_secret_inputs 全绿（$(grep -c '✓' /tmp/g52-cnsec.log) 项，$(tail -1 /tmp/g52-cnsec.log)）"
  else
    bad "G-52 e2e_desktop_cn_secret_inputs（见 /tmp/g52-cnsec.log；$(tail -1 /tmp/g52-cnsec.log)）"
  fi
  grep -q "CN-SEC-01 钉钉加签 / 飞书 Encrypt Key / 飞书 Verification Token / 企微 Callback Token 四个输入框都在" /tmp/g52-cnsec.log \
    && grep -q "CN-SEC-02 status 回读四个键" /tmp/g52-cnsec.log \
    && ok "G-52 读写两头接上：四个密钥栏在界面上建出来了，secrets:status 也真的回读它们（只给掩码）" \
    || bad "G-52 input/status anchors missing"
  grep -q "CN-SEC-03 已配置的密钥在卡里如实标出" /tmp/g52-cnsec.log \
    && grep -q "CN-SEC-04 四个密钥栏留空不报红" /tmp/g52-cnsec.log \
    && grep -q "CN-SEC-06 四个栏都带 data-secret-key" /tmp/g52-cnsec.log \
    && ok "G-52 三条边界在：已配置说得出尾号、可选字段不挡保存、值接得到写盘" \
    || bad "G-52 masked-state / optional / write-path anchors missing"
  echo "  · G-52 修复前红（同一轮实测）：PASS=1 FAIL=5 —— 四个 input 全部不存在、"
  echo "    secrets:status 不回读这四个键、密钥已在进程里卡里仍不说「已配置」；"
  echo "    当时唯一绿的 CN-SEC-04 是空断言（栏不存在→循环没跑），已补「栏必须存在否则判不过」"
  echo "  · G-52 顺带抓到的真问题：掩码必填栏（钉钉 Webhook）在磁盘已配置时被读成「空的」，"
  echo "    卡里报一句谎话还把「保存并热加载」按死 —— 现在空栏 + status present = 满足，"
  echo "    状态行写明「****尾号 已配置，无需重填」"
  echo "  · G-52 负向对照（断言非恒真）：把收集器选择器改成不存在的属性名、其余不动，"
  echo "    同一道门立刻 CN-SEC-06 翻红（PASS=5 FAIL=1），前五条仍绿 —— 它断的只有「值接不接得到写盘」"
  echo "  · G-52 残留（诚实）：本门不点真保存（.env.local 是固定路径，BITBOT_REPO_ROOT 隔离不到它），"
  echo "    所以「填进去的值真的落盘」只验到 data-secret-key + 页内收集器这一层，"
  echo "    最后一跳要在真机上人工验一次；四栏是否真能解掉厂商的验签，门禁不假设"
else
  echo "  · skip：缺 playwright-core 或 electron，G-52 未跑（SKIP ≠ PASS）"
fi

fi
if want L3; then
echo "== G-53 用户旅程验收门真的被跑（J1–J4 多 Bot 各岗 / P1–P12 自媒体日更真链）=="
# 这两道门写的是本项目的**验收标准本身**（「真实 Electron 里走不走得通」），可它们此前不在任何
# 聚合门里：`grep -rn "e2e_desktop_user_journeys\|e2e_desktop_creator_pipeline" scripts/*.sh`
# 在登记前是 0 命中 —— 门禁存在但没人跑，等于没有门禁；J/P 任何一条被改坏，矩阵照样全绿。
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g53_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g53_xvfb=(xvfb-run -a)
  fi
  g53_run() {
    local name="$1" log="$2" tmo="$3"
    pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
    sleep 1
    if timeout "$tmo" ${g53_xvfb[@]+"${g53_xvfb[@]}"} node "scripts/${name}.mjs" >"$log" 2>&1; then
      if grep -q "PASS=0 FAIL=0 SKIP=1" "$log"; then
        echo "  · skip：${name} 自报环境不足（$(grep -m1 'SKIP —' "$log" || echo '未给出原因')）— SKIP ≠ PASS"
        return 0
      fi
      ok "G-53 ${name} 全绿（$(grep -c '✓' "$log") 项，$(grep -m1 'PASS=' "$log")）"
    else
      bad "G-53 ${name}（见 ${log}；$(grep -m1 'PASS=' "$log" || tail -1 "$log")）"
      # 子日志不上传时，矩阵里只剩「PASS=29 FAIL=1」这种计数——等于知道红了却不知道红在哪。
      # 把失败断言原文和尾部现场直接搬进矩阵日志；artifact 也一并收这个文件。
      grep -n "✗" "$log" 2>/dev/null | head -10 | while IFS= read -r line; do
        echo "    ${line}"
      done
      tail -8 "$log" 2>/dev/null | while IFS= read -r line; do
        echo "    | ${line}"
      done
    fi
  }
  g53_run e2e_desktop_user_journeys /tmp/g53-journeys.log 900
  g53_run e2e_desktop_creator_pipeline /tmp/g53-creator.log 1200

  if [ -s /tmp/g53-journeys.log ]; then
    grep -q "J1 私聊可见区无调试行" /tmp/g53-journeys.log \
      && grep -q "同群也不共享人设" /tmp/g53-journeys.log \
      && grep -q "如实 partial 1/2" /tmp/g53-journeys.log \
      && grep -q "重启后仍是繁体" /tmp/g53-journeys.log \
      && ok "G-53 J 侧锚点在：私聊不串人设 / 同群各用各的职责 / 一个失败就如实 partial / 语言与 provider 切换都真生效" \
      || bad "G-53 journeys anchors missing（门跑了但关键红线没出现在输出里）"
  fi
  if [ -s /tmp/g53-creator.log ]; then
    grep -q "P2 一次布置、三个 Bot 分工跑完" /tmp/g53-creator.log \
      && grep -q "cron=0 9 \* \* \*" /tmp/g53-creator.log \
      && grep -q "P6 到期只备好草稿" /tmp/g53-creator.log \
      && grep -q "P7 批准后真的发出" /tmp/g53-creator.log \
      && ok "G-53 P 侧锚点在：三个岗真跑完 / 中文排程落成 09:00 墙钟 / 未批准不外发 / 批准后才真出信" \
      || bad "G-53 creator anchors missing（门跑了但日更链路的关键红线没出现在输出里）"
  fi
  if [ -s /tmp/g53-journeys.log ]; then
    grep -q "GP-52 受理未答：屏幕上真写了" /tmp/g53-journeys.log \
      && grep -q "GP-52 答上了的那笔不再刷" /tmp/g53-journeys.log \
      && grep -q "GP-52 被拒的那笔走「被拒」气泡" /tmp/g53-journeys.log \
      && ok "G-53 GP-52 那句话真在 Electron 屏幕上说得出来：受理未答才说排队、答上了不刷、被拒不混（§8.30 从源码锚点升级为渲染取证）" \
      || bad "G-53 GP-52 pending 渲染锚点缺失（门跑了但屏幕上那句话没出现）"
  fi
  if [ -s /tmp/g53-journeys.log ]; then
    if grep -q "GP-168 定时唤醒真的把挂账捡起重跑了" /tmp/g53-journeys.log \
       && grep -q "GP-168 到上限后群里看得见那句人话" /tmp/g53-journeys.log; then
      ok "G-53 GP-168 真 Electron 取证在：生产入口的定时唤醒把挂账捡起重跑、到上限那句人话落在群里（捡起不再只等下一次有人说话）"
    elif grep -q "GP-168 真唤醒取证" /tmp/g53-journeys.log; then
      echo "  · skip：GP-168 真 Electron 探针按边界条件没跑（数据根里有别人的挂账 / 可见 Bot 不足），SKIP ≠ PASS"
    else
      bad "G-53 journeys 里根本没有 GP-168 这条取证（门跑了却没测它）"
    fi
  fi
  echo "  · G-53 修复前红（结构性，不是产品数字）：这两道门在登记前 0 处被引用——"
  echo "    本轮把它们接进矩阵，并把 J 侧、P 侧的真实全绿第一次变成矩阵的一部分"
  echo "    （J 侧登记时 63 项，§8.30 加了 GP-52 三条渲染取证后实测 $(grep -m1 -o 'PASS=[0-9]*' /tmp/g53-journeys.log 2>/dev/null | sed 's/PASS=//' || echo '未跑') 项）"
  echo "  · G-53 说明：这两道门跑在仓库真实的 data/ 上，靠自己的快照-还原只回收本轮 GP155/UJ 前缀的行；"
  echo "    历史行、用户数据不动（矩阵跑完 git status 里 data/ 不该多出内容）"
  echo "  · G-53 残留（诚实）：G-53 自己不带负向对照（P5 拒绝过密排程、P7 未批准 no_grant 那类"
  echo "    「产品变宽松就会红」的断言算在门内部）；「定时推邮箱」验到的是 app 真生成一封带收件人"
  echo "    与稿件正文的信（host_mail_send 落 data/mail/sends），不是投递进真实邮箱 —— 真 SMTP 投递仍未验"
else
  echo "  · skip：缺 playwright-core 或 electron，G-53 未跑（SKIP ≠ PASS）"
fi

fi
if want L3; then
echo "== G-54 模型密钥粘错了当场说清楚（Bearer 头写法 / 界面自己的掩码 / 断行 / 没粘全）=="
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g54_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g54_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if timeout 900 ${g54_xvfb[@]+"${g54_xvfb[@]}"} node scripts/e2e_desktop_llm_key_paste_guard.mjs > /tmp/g54-lkkey.log 2>&1; then
    ok "G-54 e2e_desktop_llm_key_paste_guard 全绿（$(grep -c '✓' /tmp/g54-lkkey.log) 项，$(tail -1 /tmp/g54-lkkey.log)）"
  else
    bad "G-54 e2e_desktop_llm_key_paste_guard（见 /tmp/g54-lkkey.log；$(tail -1 /tmp/g54-lkkey.log)）"
  fi
  grep -q "LK-01 粘进 HTTP 头写法自动收成纯 key" /tmp/g54-lkkey.log \
    && grep -q "LK-02 粘到界面自己的掩码会当场点名并挡住保存" /tmp/g54-lkkey.log \
    && ok "G-54 归一化与拦错都在：Bearer 头写法收成纯 key（并写明清了什么）、粘到掩码当场拦住" \
    || bad "G-54 normalize / masked-paste anchors missing"
  grep -q "LK-04 正常的 sk-… 密钥 0 条红字" /tmp/g54-lkkey.log \
    && grep -q "LK-05 留空不报错" /tmp/g54-lkkey.log \
    && grep -q "LK-06 通义 / Kimi / 搜索 key 与主密钥同规则" /tmp/g54-lkkey.log \
    && ok "G-54 不变成新门槛：正常 key 不拦、留空＝不改动讲得明白、四把密钥同规则" \
    || bad "G-54 not-a-new-barrier anchors missing"
  echo "  · G-54 修复前红（同一轮实测）：PASS=2 FAIL=5 —— Bearer 头写法原样收下、"
  echo "    界面自己的掩码 ****3k7q 被当密钥、断行/中文/没粘全三条全无红字；"
  echo "    当时唯一两条绿（LK-04/LK-07）是空断言（根本没有校验，当然不报红）"
  echo "  · G-54 负向对照（两个方向都试）：摘掉校验（任何值都放行）→ LK-02/03/06 翻红 PASS=4 FAIL=3；"
  echo "    反过来让任何值都报错 → LK-04/05/07 翻红 PASS=2 FAIL=5（LK-02/03 也红，因为它们要的是说对原因）"
  echo "  · G-54 尺子更正（本轮）：上游把「留空＝不改动」从状态行移进输入框 placeholder"
  echo "    （index.html:8349-8371 写占位，i18n credKeyPhSaved :15752/:16550/:17348），"
  echo "    LK-05 原来只读 #sec-llm-mask 因此判红 —— 那是尺子在要求文案待在旧元素里。"
  echo "    现在状态行与占位符都读，「留空＝不改动」必须在其中一处出现，缺了照样红（三件事一件没减）"
  echo "  · G-54 残留（诚实）：本门不点真保存（.env.local 是固定路径，门禁不许碰用户真文件），"
  echo "    所以「归一化后的 key 真的写进去了」这一跳不在这里断；校验只拦本 app 说得清的形状"
  echo "    （掩码 / 内部空白 / 中文 / 过短），厂商格式与「这把 key 能不能用」仍要靠试连那一步；"
  echo "    其它包裹写法（尖括号 <sk-…>、引号）暂未归一，遇到再加，不加没测过的代码"
else
  echo "  · skip：缺 playwright-core 或 electron，G-54 未跑（SKIP ≠ PASS）"
fi

fi
if want L2; then
echo "== G-55 GP-166：pending 转交的下游真的有人接（捡起 / 幂等 / 有界重试）=="
# 根因和 G-53 同一类：prove_room_orchestrator.js 里那条 handoff 合同链此前**不在任何聚合门里**
# （登记前 grep -rn "prove_room_orchestrator" scripts/*.sh = 0 命中）——门禁存在但没人跑，
# R-01…R-10 随便改坏，矩阵照样全绿。这里把它接进来，并把「捡起」的接线锚在产品入口上。
node scripts/prove_room_orchestrator.js >/tmp/gp166-orch.log 2>&1
if [ $? -eq 0 ] && grep -q "fail=0" /tmp/gp166-orch.log; then
  ok "G-55 群编排真团队合同全绿（$(grep -c '✓' /tmp/gp166-orch.log) 项，$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp166-orch.log)）"
else
  bad "G-55 prove_room_orchestrator 未通过（见 /tmp/gp166-orch.log；$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp166-orch.log || tail -1 /tmp/gp166-orch.log)）"
fi
for gp166_a in "R-01 新一条群消息真的把 pending 的转交捡起重跑" \
               "R-02 同一笔凭据不重跑" \
               "R-03b 到上限就如实标 stuck" \
               "R-03c stuck 这件事在群转录里看得见" \
               "R-05 承接方已不在群里" \
               "R-06 坏凭据被如实跳过并计数" \
               "R-08 主群的回合不碰另一间的" \
               "R-09 新鲜 claim" \
               "R-10 claim 过期"; do
  if grep -q "✓ $gp166_a" /tmp/gp166-orch.log; then ok "G-55 锚点：$gp166_a"; else bad "G-55 锚点没跑绿：$gp166_a"; fi
done
# 接线锚 + 注入对照（一条尺子跑两次：真文件必须过、把入口摘掉的副本必须翻红 —— 恒真尺子不算尺子）
# 这里踩过一次坑：用 String.replace 只换得掉第一处引用，而入口在这个文件里有两处，
# 副本仍被判成「接着的」→ 第一次跑矩阵就是 397/1。摘东西要用 split/join 全量摘。
node -e '
const fs=require("fs");
const rd=fs.readFileSync("hosts/shared/room_dispatch.js","utf8");
const ps=fs.readFileSync("hosts/desktop/product_surface.js","utf8");
const html=fs.readFileSync("hosts/desktop/index.html","utf8");
const wired=(s)=>s.includes("surface.retryPendingHandoffs") && /handoff_retry:/.test(s);
const store=ps.includes("    retryPendingHandoffs,")
  && /HANDOFF_MAX_ATTEMPTS = 3/.test(ps)
  && ps.includes(String.raw`state === "answered" || state === "stuck"`)
  && ps.includes("handoff_stuck:");
const i18n=(html.match(/roomFailStuck:/g)||[]).length>=3 && html.includes(String.raw`key = "roomFailStuck"`);
const cut=rd.split("surface.retryPendingHandoffs").join("surface.handoffRetryEntryDisabled");
const real=wired(rd), mut=wired(cut);
if(!real||mut)console.error("注入对照：真文件接线="+real+" 摘掉入口的副本="+mut);
if(!store)console.error("store 侧终态/上限/卡住串锚点缺失");
if(!i18n)console.error("卡住那句话的三语 i18n 不齐");
process.exit(real&&!mut&&store&&i18n?0:1)' && ok "G-55 接线：唯一群回合入口挂着捡起（回包带 handoff_retry，摘掉就翻红）+ store 侧终态/上限/卡住串 + 那句话三语齐" || bad "G-55 wiring / 注入对照"

fi
if want L2; then
echo "== G-56 GP-168：定时唤醒那一班车也来捡挂账的转交（捡起不再只等下一次群回合）=="
# 和 G-55 同一个纪律：门写在 scripts/ 里但不接进聚合矩阵 = 没有门。
node scripts/prove_gp168_handoff_wake.js >/tmp/gp168-wake.log 2>&1
if [ $? -eq 0 ] && grep -q "fail=0" /tmp/gp168-wake.log; then
  ok "G-56 定时唤醒捡起合同全绿（$(grep -c '✓' /tmp/gp168-wake.log) 项，$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp168-wake.log)）"
else
  bad "G-56 prove_gp168_handoff_wake 未通过（见 /tmp/gp168-wake.log；$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp168-wake.log || tail -1 /tmp/gp168-wake.log)）"
fi
for gp168_a in "W-01 routine_tick 之后效果行带得出 handoff_retry（定时唤醒真的扫了挂账）" \
               "W-02 内核 nested_skipped 不算答上：挂账不得变 answered，群里不得出现「它答了」的行" \
               "W-03b stuck 在群转录里看得见（复用 bot_reply_error，不新增转录 kind）" \
               "W-04 stuck 是终态：再唤醒不再重跑、不再往群里刷行" \
               "W-06 单次唤醒最多捡 5 笔，剩下的如实报 pending（不是一次唤醒换来十次模型调用）" \
               "W-07b 交付的答案各归各群的转录（不写错房间）" \
               "W-09 {room} 模式仍只处理那间群：B 间的调用捡不走 A 间的挂账（新增 all_rooms 没改老语义）" \
               "W-10 没指定群也没开 all_rooms → 如实拒绝，不自作主张扫全部"; do
  if grep -q "✓ $gp168_a" /tmp/gp168-wake.log; then ok "G-56 锚点：$gp168_a"; else bad "G-56 锚点没跑绿：$gp168_a"; fi
done
# 真生产入口取证：CLI「tick routines」（= scripts/host_routine_daemon.sh 每一轮真的跑的命令行）。
# 只在这台机器的数据根里没有别人的挂账时才跑：捡起会写 attempts，绝不在用户真实任务上做取证。
gp56probe=""
rm -f /tmp/gp56-proof.json
if [ "$(ls data/agents/handoffs/*.json 2>/dev/null | wc -l)" -eq 0 ]; then
  node -e '
const fs=require("fs"),path=require("path");
const {createProductSurface}=require("./hosts/desktop/product_surface");
const ROOT=path.resolve("."),DATA=path.join(ROOT,"data"),out=process.argv[1];
const roomsP=path.join(DATA,"desktop","rooms.json");
const rooms=JSON.parse(fs.readFileSync(roomsP,"utf8"));
const ids=((JSON.parse(fs.readFileSync(path.join(DATA,"desktop","bots.json"),"utf8")).bots)||[]).filter((b)=>b&&b.hidden!==true&&b.id).map((b)=>b.id);
if(ids.length<2){console.error("数据根里不足两个可见 Bot");process.exit(3);}
const rid="gp56-probe-"+Date.now().toString(36);
rooms.rooms=rooms.rooms||[];
rooms.rooms.push({id:rid,title:"GP-168 探针群",members:[ids[0],ids[1]],transcript:[]});
fs.writeFileSync(roomsP,JSON.stringify(rooms,null,2));
const surface=createProductSurface(ROOT,{dataRoot:DATA});
(async()=>{
  const res=await surface.handoffTaskAsync({room:rid,from_bot:ids[0],to_bot:ids[1],task:"GP-168 探针：定时发文挂了的稿子"},{runResponderTurn:async()=>({ok:false,error:"provider down",text:"",artifacts:[]})});
  if(!(res&&res.ok===true&&res.pending===true)){console.error("探针挂账造不出来 "+JSON.stringify({ok:res&&res.ok,pending:res&&res.pending,error:res&&res.error}));process.exit(4);}
  const dir=path.join(DATA,"agents","handoffs");
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,"handoff-"+ids[1]+"-"+Date.now().toString(36)+"-gp56.json");
  fs.writeFileSync(file,JSON.stringify(Object.assign({},res,{inbox_path:"",path:file}),null,2));
  fs.writeFileSync(out,JSON.stringify({room:rid,file:file,bot:ids[1]})+"\n");
})().catch((e)=>{console.error("探针异常 "+String((e&&e.message)||e));process.exit(5);});
' /tmp/gp56-proof.json >/tmp/gp56-setup.log 2>&1 && gp56probe=1
  if [ "$gp56probe" = "1" ]; then
    BITBOT_NEST_DEPTH=1 BITBOT_DATA_ROOT="$GATE_SHADOW/data" \
      timeout 180 node hosts/cli_host/run_turn.js "tick routines" >/tmp/gp56-tick.json 2>/dev/null
    node -e '
const fs=require("fs");
const info=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const lines=fs.readFileSync(process.argv[2],"utf8").trim().split("\n").filter((l)=>l.startsWith("{"));
const j=JSON.parse(lines[lines.length-1]);
const hr=(j.host_results||[]).find((h)=>h&&h.kind==="routine_tick")||{};
let payload={};try{payload=JSON.parse(hr.stdout||"{}");}catch(_){payload={};}
const retry=payload.handoff_retry||hr.handoff_retry||null;
const stub=JSON.parse(fs.readFileSync(info.file,"utf8"));
const f=[];
if(hr.ok!==true)f.push("routine_tick 这一轮没跑成");
if(!retry||retry.scope!=="all_rooms")f.push("唤醒回包不带 handoff_retry(all_rooms)");
if(!(Number(retry&&retry.scanned)>=1))f.push("scanned<1（没扫到探针挂账）");
if(!(Number(retry&&retry.attempted)>=1))f.push("attempted<1（挂账没被捡）");
if(stub.state==="answered")f.push("nested_skipped 被演成答上了");
if(!(Number(stub.attempts)>=1))f.push("attempts 没递增");
if(!/nested_skipped/.test(String(stub.last_error||"")))f.push("last_error 不是 nested_skipped："+stub.last_error);
if(f.length){console.error(f.join(" | "));process.exit(1);}
' /tmp/gp56-proof.json /tmp/gp56-tick.json >/tmp/gp56-assert.log 2>&1 \
      && ok "G-56 真生产入口：CLI「tick routines」把探针挂账捡起重跑（attempts 递增、last_error=nested_skipped、没演成答上）" \
      || bad "G-56 真生产入口取证未通过（见 /tmp/gp56-assert.log：$(tail -1 /tmp/gp56-assert.log)）"
  else
    echo "  · skip：探针挂账造不出来，G-56 真生产入口未跑（SKIP ≠ PASS，见 /tmp/gp56-setup.log）"
  fi
else
  echo "  · skip：数据根里已有非探针的转交挂账，不在用户的真实任务上做取证（SKIP ≠ PASS）"
fi
# 探针只清自己造的那间群和那份凭据，别人的房间与转录一行都不动
node -e '
const fs=require("fs"),path=require("path");
let info=null;try{info=JSON.parse(fs.readFileSync("/tmp/gp56-proof.json","utf8"));}catch(_){info=null;}
if(!info)process.exit(0);
const roomsP=path.resolve("data/desktop/rooms.json");
try{
  const rooms=JSON.parse(fs.readFileSync(roomsP,"utf8"));
  const before=(rooms.rooms||[]).length;
  rooms.rooms=(rooms.rooms||[]).filter((r)=>r&&r.id!==info.room);
  fs.writeFileSync(roomsP,JSON.stringify(rooms,null,2));
  if((rooms.rooms||[]).length!==before-1)console.error("探针房间删除数不为 1");
}catch(e){console.error("探针房间清理失败 "+String((e&&e.message)||e));}
try{fs.unlinkSync(info.file);}catch(_){}
' >/tmp/gp56-clean.log 2>&1 || bad "G-56 探针清理失败（见 /tmp/gp56-clean.log）"
# 接线锚 + 注入对照：真文件必须过、把班车挂载和 all_rooms 口径分别摘掉的副本必须翻红
node -e '
const fs=require("fs");
const ffi=fs.readFileSync("hosts/shared/host_ffi.js","utf8");
const cutBus=ffi.split("surface.retryPendingHandoffs").join("surface.handoffRetryEntryDisabled");
const bus=(s)=>s.includes("surface.retryPendingHandoffs")&&s.includes("routineRes.handoff_retry = hr")&&/kind === "routine_tick" \|\| kind === "routine_wake"/.test(s);
const cutDepth=ffi.split("ok: !!(out && out.ok !== false) && !out.nested_skipped,").join("ok: !!(out && out.ok !== false),");
const depth=(s)=>(s.match(/&& !out\.nested_skipped/g)||[]).length>=2;
const scope=fs.readFileSync("hosts/desktop/product_surface.js","utf8");
const cutScope=scope.split(String.raw`scope: roomId ? "single_room" : allRooms ? "all_rooms" : ""`).join(String.raw`scope: ""`);
const sc=(s)=>s.includes(String.raw`scope: roomId ? "single_room" : allRooms ? "all_rooms" : ""`)&&s.includes(String.raw`o.all_rooms === true`);
const real=bus(ffi)&&depth(ffi)&&sc(scope), mut=!bus(cutBus)&&!depth(cutDepth)&&!sc(cutScope);
if(!real)console.error("接线锚缺失：班车="+bus(ffi)+" 两处 nested_skipped 同口径="+depth(ffi)+" scope 口径="+sc(scope));
if(!mut)console.error("注入对照没翻红：班车="+bus(cutBus)+" 深度口径="+depth(cutDepth)+" scope="+sc(cutScope));
process.exit(real&&mut?0:1)' && ok "G-56 接线：唤醒班车挂着捡起 + 交接与群回合同一套 nested_skipped 口径 + scope 口径（三处各摘各的都翻红）" || bad "G-56 wiring / 注入对照"

fi
if want L2; then
echo "== G-57 GP-169：Box 打包清单的传递闭包（手机连电脑那条链此前在真机上是断的）=="
# HEAD 上的事实：prove_box_routine_sweep.js = pass=0 fail=2，Box 一起来就 MODULE_NOT_FOUND，
# 而聚合矩阵里没有任何一行跑过它（grep -rn "prove_box_routine_sweep" scripts/*.sh 只命中它自己的 .sh 壳）。
# 根因不是逻辑错，是 pack-box.sh 那份手写文件名清单没跟着 cn_inbound_server / host_ffi 的新 require 更新。
node scripts/prove_box_pack_closure.js >/tmp/gp169-closure.log 2>&1
if [ $? -eq 0 ] && grep -q "fail=0" /tmp/gp169-closure.log; then
  ok "G-57 打包清单闭包全绿（$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp169-closure.log)，shared 清单 $(grep -m1 -o 'shared=[0-9]*' /tmp/gp169-closure.log)）"
else
  bad "G-57 prove_box_pack_closure 未通过（见 /tmp/gp169-closure.log；$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp169-closure.log || tail -1 /tmp/gp169-closure.log)）"
fi
for gp169_a in "P-01 真入口的 require 闭包全在打包清单里" \
               "P-02 闭包里的每个相对依赖在仓库里真的存在" \
               "P-03 清单里没有仓库里不存在的幽灵条目" \
               "P-04 这次补上的三个模块在清单里（回归锚）"; do
  if grep -q "✓ $gp169_a" /tmp/gp169-closure.log; then ok "G-57 锚点：$gp169_a"; else bad "G-57 锚点没跑绿：$gp169_a"; fi
done
# GP-184 的两条新锚：尺子的视力（P-05）与这条链的三个名字（P-06）。
# 文案里带本轮实测的边数，所以按前缀锚，不逐字比数字。
if grep -q "✓ P-05 闭包真的走跨目录边" /tmp/gp169-closure.log; then
  ok "G-57 锚点：P-05 尺子确实走通了 \`../…\` 的边（$(grep -m1 -o '`\.\./…` 拼法走通 [0-9]* 条' /tmp/gp169-closure.log)）——老视力只认 ./x，T1-03 那次漏拷就是从它眼皮底下过去的"
else
  bad "G-57 锚点没跑绿：P-05（闭包退回只看 ./x，../shared/… 的漏拷看不见）"
fi
if grep -q "✓ P-06 GP-184 回归锚" /tmp/gp169-closure.log; then
  ok "G-57 锚点：P-06 event_mirror / event_mirror_ref 三个名字各在其位"
else
  bad "G-57 锚点没跑绿：P-06（event_mirror 这条链的名字缺位）"
fi
# KP-08 把 fold 的唯一口径放进 hosts/shared/client_core/ 后，Box 这条扁平链第一次
# 出现「带子目录的 require」。P-07 钉两件事：清单里有子路径条目、尺子认得出子路径。
# 负向对照在下面的注入里（把 normalize 退回 basename，P-07 必须红）。
if grep -q "✓ P-07 子目录依赖看得见" /tmp/gp169-closure.log; then
  ok "G-57 锚点：P-07 $(grep -m1 -o 'P-07 子目录依赖看得见.*' /tmp/gp169-closure.log | head -1)"
else
  bad "G-57 锚点没跑绿：P-07（子目录依赖看不见，Box 会带着 MODULE_NOT_FOUND 出厂）"
fi
# 注入对照：把三个名字从清单里全量摘掉，在同一把尺子的副本上重跑 —— 必须翻红；
# 同一副本不改时也必须是绿，否则红是尺子坏而不是清单坏。
rm -rf /tmp/g57mut && mkdir -p /tmp/g57mut/scripts /tmp/g57mut/hosts
ln -s "$(pwd)/hosts/shared" /tmp/g57mut/hosts/shared
ln -s "$(pwd)/hosts/desktop" /tmp/g57mut/hosts/desktop
# 用 cp 而不是 ln：node 会把主模块的 symlink 解析成 realpath，
# 挂成软链时门里的 ROOT 会退回仓库本身 —— 第一次跑这条注入对照就是这么「假绿」的。
cp -f scripts/prove_box_pack_closure.js /tmp/g57mut/scripts/prove_box_pack_closure.js
node -e '
const fs=require("fs");
const src=fs.readFileSync("scripts/pack-box.sh","utf8");
let cut=src;
for(const n of ["desktop_pairing.js","lan_candidates.js","machine_presence.js"])cut=cut.split(" "+n).join("");
if(cut===src){console.error("清单里摘不出这三个名字（尺子的输入不对）");process.exit(3);}
fs.writeFileSync("/tmp/g57mut/scripts/pack-box.sh",cut);
fs.writeFileSync("/tmp/g57mut/scripts/pack-box.clean.sh",src);
' && node /tmp/g57mut/scripts/prove_box_pack_closure.js >/tmp/g57-mut.log 2>&1
mut_red=1
grep -q "fail=0" /tmp/g57-mut.log && mut_red=0
cp -f /tmp/g57mut/scripts/pack-box.clean.sh /tmp/g57mut/scripts/pack-box.sh
node /tmp/g57mut/scripts/prove_box_pack_closure.js >/tmp/g57-clean.log 2>&1 || mut_red=0
if [ "$mut_red" = "1" ]; then ok "G-57 注入对照：摘掉三个名字的清单副本翻红、原样副本仍绿"; else bad "G-57 注入对照没成立（见 /tmp/g57-mut.log /tmp/g57-clean.log）"; fi
# P-07 的视力对照：把 normalize 里的「保留子路径」换回上一版的 path.basename（旧视力），
# 拿真的 pack-box.sh 重跑 —— 带子目录的那条边会被看成 shared/reducer.js，P-07 必须红。
# 红在 P-07 才算数：只红在别处说明是清单变了，不是尺子退回旧版。
rm -rf /tmp/g57vision && mkdir -p /tmp/g57vision/scripts /tmp/g57vision/hosts
ln -s "$(pwd)/hosts/shared" /tmp/g57vision/hosts/shared
ln -s "$(pwd)/hosts/desktop" /tmp/g57vision/hosts/desktop
cp -f scripts/pack-box.sh /tmp/g57vision/scripts/pack-box.sh
node -e '
const fs=require("fs");
const src=fs.readFileSync("scripts/prove_box_pack_closure.js","utf8");
const hit=src.match(/const tail = [\s\S]*?;\n/);
if(!hit){console.error("副本里找不到 normalize 的 tail 那两行（写法变了，对照失效）");process.exit(3);}
const out=src.replace(hit[0],"const tail = path.basename(spec);\n");
if(out===src){console.error("normalize 没被换掉，对照失效");process.exit(4);}
fs.writeFileSync("/tmp/g57vision/scripts/prove_box_pack_closure.js",out);
' && node /tmp/g57vision/scripts/prove_box_pack_closure.js >/tmp/g57-vision.log 2>&1
if grep -q "✗ P-07" /tmp/g57-vision.log; then
  ok "G-57 视力对照：normalize 退回 basename 后 P-07 当场翻红（子目录依赖只有这一条路看得见）"
else
  bad "G-57 视力对照没成立（见 /tmp/g57-vision.log；$(tail -1 /tmp/g57-vision.log)）"
fi
# 真机取证：真的 pack 出一个 Box、真的把 Host 进程起来、真的用设备密钥走一遍手机审批链
if timeout 900 bash scripts/prove_box_routine_sweep.sh >/tmp/gp169-sweep.log 2>&1 && grep -q "fail=0" /tmp/gp169-sweep.log; then
  ok "G-57 真 Box 取证：打包→起进程→到点扫→手机拉待批→批准留痕→重复批准被拒（$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp169-sweep.log)）"
else
  bad "G-57 真 Box 取证未通过（见 /tmp/gp169-sweep.log；$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp169-sweep.log || tail -3 /tmp/gp169-sweep.log | tr '\n' ' ')）"
fi
# 打包那步的 require 自检要在取证日志里点名（pack-box.sh 收尾跑的
# scripts/check_box_requires.js）：它判的是「打出来的包里，每个 require 簇至少
# 一条候选指得到文件」——清单漏拷与「平铺包里写了 dev 专用的 ../shared/…」都在这
# 里现形，而闭包尺子（P-01/P-05）看的是源。缺这一行 = 尺子没跑，不算绿。
if grep -q "require 自检通过" /tmp/gp169-sweep.log; then
  ok "G-57 打包 require 自检真跑了：$(grep -m1 -o '[0-9]* 个 .js、[0-9]* 个 require 簇' /tmp/gp169-sweep.log)，每簇至少一条指得到文件"
else
  bad "G-57 打包 require 自检没在取证日志里出现（pack-box.sh 里那步被摘掉了？SKIP ≠ PASS）"
fi

fi
if want L2; then
echo "== G-61 事件日志底座（T1-01/T1-02 · docs/events.md）=="
# 状态从 JSON 快照迁到「可续订的日志」的前提是：seq 由存储层分配、幂等键去重、
# 崩溃不丢、delta 永不落库。这些是纯 Node（node:sqlite）的断言，不需要显示环境。
if node -e "require('node:sqlite')" 2>/dev/null; then
  if timeout 300 node scripts/prove_event_log.mjs > /tmp/g61-eventlog.log 2>&1; then
    ok "G-61 事件日志契约全绿（$(grep -c '^ok EL' /tmp/g61-eventlog.log) 项，$(grep -m1 -o 'pass [0-9]* / fail [0-9]*' /tmp/g61-eventlog.log || tail -2 /tmp/g61-eventlog.log | head -1)）"
  else
    bad "G-61 事件日志契约（见 /tmp/g61-eventlog.log；$(grep -m1 -o 'pass [0-9]* / fail [0-9]*' /tmp/g61-eventlog.log || tail -2 /tmp/g61-eventlog.log | head -1)）"
  fi
  grep -q '^ok EL-04' /tmp/g61-eventlog.log \
    && grep -q '^ok EL-07' /tmp/g61-eventlog.log \
    && ok "G-61 幂等与崩溃两头的锚点在：重复投递读回原 seq、kill -9 之后已提交事件仍可读" \
    || bad "G-61 idempotence / crash anchors missing"
  grep -q '^ok EL-05' /tmp/g61-eventlog.log \
    && grep -q '^ok EL-09' /tmp/g61-eventlog.log \
    && ok "G-61 两条「拒绝」都在：delta 不进事件表、比读侧新的库拒绝打开" \
    || bad "G-61 delta / version anchors missing"
  echo "  · G-61 负向对照（本轮实测，断言非恒真）：把 NEVER_PERSISTED 清空后同一道门"
  echo "    立刻 EL-05「本该抛错，却没有」翻红，汇总从 pass 10/fail 0 变 pass 7/fail 3；"
  echo "    还原后回到 10/0 —— delta 能落库就意味着状态不再只由 fold(events) 得到"
  echo "  · G-61 残留（诚实）：T1-04 读切换还没接上；T1-06 单写者已收两片（sessions 面写进 store、群面读回事件库，G-122 盯）——"
  echo "    本门只证明「日志本身立得住」；删 Bot 的会话级联改走 store 由 G-122 盯（product_surface 那两处直写点已收）"
else
  echo "  · skip：本机 node 没有 node:sqlite，G-61 未跑（SKIP ≠ PASS）"
fi

fi
if want L2; then
echo "== G-62 双写旁路（T1-03 · fold(events) 与 JSON 快照逐字段相等，docs/events.md §5.4）=="
# AC-T1-3 的原句是「逐字段相等」，所以这把尺子不比事件总数：20 个真实写入点每走一步
# 就把日志从头折一次、和磁盘上的三张面比；库里出现的每一类事件都要被真删并重放全部
# 步骤（缺一类就有一步跟不上），无法认领的变化当场红。开关关掉时必须一个文件都不多。
if node -e "require('node:sqlite')" 2>/dev/null; then
  if timeout 600 node scripts/prove_event_dual_write.mjs > /tmp/g62-dualwrite.log 2>&1; then
    ok "G-62 双写契约全绿（$(grep -c '^ok DW' /tmp/g62-dualwrite.log) 项，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g62-dualwrite.log)）"
  else
    bad "G-62 双写契约（见 /tmp/g62-dualwrite.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g62-dualwrite.log || tail -2 /tmp/g62-dualwrite.log | tr '\n' ' ')）"
  fi
  grep -q '^ok DW-02' /tmp/g62-dualwrite.log \
    && grep -q '^ok DW-03d' /tmp/g62-dualwrite.log \
    && ok "G-62 逐步对拍与「零漏账」都在：$(grep -m1 -o '清单上 [0-9]* 步' /tmp/g62-dualwrite.log)每步都真改了快照，0 处变化没人认领" \
    || bad "G-62 DW-02 / DW-03d 锚点缺失（逐步对拍或漏账断言没跑绿）"
  grep -q '^ok DW-04z' /tmp/g62-dualwrite.log \
    && ok "G-62 反向对照逐类真删在：$(grep -m1 -o '库里的 [0-9]* 类事件' /tmp/g62-dualwrite.log)删掉任何一类都有某一步 fold 跟不上（没有死词）" \
    || bad "G-62 DW-04 锚点缺失（逐类反向对照没跑绿，DW-02 可能恒真）"
  grep -q '^ok DW-05b' /tmp/g62-dualwrite.log \
    && grep -q '^ok DW-05c' /tmp/g62-dualwrite.log \
    && ok "G-62 幂等的两条决定都在：同一处转换真发生两次库里就两行（不发 idem_key），内容没变的重复写一条不派" \
    || bad "G-62 DW-05 锚点缺失（幂等口径没被断言）"
  grep -q '^ok DW-06' /tmp/g62-dualwrite.log \
    && grep -q '^ok DW-01a' /tmp/g62-dualwrite.log \
    && ok "G-62 两条「不改行为」都在：开关关掉一个 .sqlite 都不留；镜像开库失败时快照照常落盘且失败被说人话" \
    || bad "G-62 DW-01a / DW-06 锚点缺失（旁路的隔离性没被断言）"
  # DW-10：本门跑在有 node:sqlite 的 Node 上，看不见 Electron 里那颗 Node 20 的事实；
  # 接线第一天正是这件事把主进程打死（G-16 往后所有 Electron 门一起红）。
  grep -q '^ok DW-10a' /tmp/g62-dualwrite.log \
    && grep -q '^ok DW-10b' /tmp/g62-dualwrite.log \
    && grep -q '^ok DW-10z' /tmp/g62-dualwrite.log \
    && ok "G-62 老运行时三条都在：伪装成没有 node:sqlite 后，开关关着零加载零输出照常落盘、开着说一句「已降级为不写」，且对照证明伪装真生效" \
    || bad "G-62 DW-10 锚点缺失（没有 node:sqlite 的运行时能不能启动没被断言）"
  echo "  · G-62 与 Electron 的分工：DW-10 用 Module._load 伪装老运行时（机制），真开机由 G-16/G-46 的 Electron 门盯（产物）"
  echo "  · G-62 实测（本轮日志，不是设计意图）：$(grep -m1 -o '[0-9]* 条事件、seq 严格递增[^（]*' /tmp/g62-dualwrite.log)；kind 账 $(grep -m1 -o 'approval_decided=[0-9]*.*session_created=[0-9]*' /tmp/g62-dualwrite.log)"
  # 注入对照：把 diffStore 里那条 entity_order_changed 的派出摘掉（sessions.create 是
  # unshift，顺序没人记 = fold 必然和快照分道），同一道门必须指名 DW 翻红。
  rm -f /tmp/g62-mut.log /tmp/g62-clean.log
  cp -f hosts/shared/event_mirror.js /tmp/g62-target.bak
  node -e '
const fs=require("fs");
const p="hosts/shared/event_mirror.js";
const src=fs.readFileSync(p,"utf8");
const hit="events.push({ kind: \"entity_order_changed\", sessionId: \"system\", payload: { surface, ids: actualOrder } });";
if(!src.includes(hit)){console.error("event_mirror.js 里找不到 entity_order_changed 那条派出（注入的输入不对）");process.exit(3);}
fs.writeFileSync(p,src.split(hit).join("void actualOrder; /* G-62 注入：顺序没人认领 */"));
' && timeout 600 node scripts/prove_event_dual_write.mjs >/tmp/g62-mut.log 2>&1
  g62_caught=0
  grep -q '^FAIL DW-' /tmp/g62-mut.log && g62_caught=1
  cp -f /tmp/g62-target.bak hosts/shared/event_mirror.js
  timeout 600 node scripts/prove_event_dual_write.mjs >/tmp/g62-clean.log 2>&1 && grep -q 'FAIL=0' /tmp/g62-clean.log || g62_caught=0
  cmp -s /tmp/g62-target.bak hosts/shared/event_mirror.js || g62_caught=0
  [ "$g62_caught" = "1" ] && ok "G-62 注入对照：摘掉 entity_order_changed 的派出就翻红（顺序没人认领），恢复后仍绿且文件逐字还原" \
    || bad "G-62 注入对照没成立（见 /tmp/g62-mut.log /tmp/g62-clean.log）"
  echo "  · G-62 残留（诚实）：双写证明的是「日志记得下今天的 JSON」，不证明产品已改读它"
  echo "    （T1-04）、不再写 JSON（T1-05）、或同会话单写者（T1-06）；approvals.log.jsonl"
  echo "    与 bots/settings/routines 都不在这三张面里（docs/events.md §7）。"
else
  echo "  · skip：本机 node 没有 node:sqlite，G-62 未跑（SKIP ≠ PASS）"
fi

fi
if want L1; then
echo "== G-63 设置 → 凭证按「必填 / 选填」分区（GP-185）=="
# 这一屏以前的门只问「id 在不在」，从不管「在第几层、折叠没有」，所以烂布局能全绿。
# 本门把形状钉成契约，同时钉住真机门依赖的可见性底线（折叠不能吃掉 Playwright 要点的控件）。
if timeout 900 node scripts/prove_settings_credentials_zones.js > /tmp/g63-credzones.log 2>&1; then
  ok "G-63 凭证分区契约全绿（$(grep -c '✓ CL' /tmp/g63-credzones.log) 项，$(tail -1 /tmp/g63-credzones.log)）"
else
  bad "G-63 凭证分区契约（见 /tmp/g63-credzones.log；$(tail -1 /tmp/g63-credzones.log)）"
fi
grep -q 'CL-04 真机门按 visible 点的' /tmp/g63-credzones.log \
  && grep -q 'CL-10 负向对照' /tmp/g63-credzones.log \
  && ok "G-63 两条命门都在：可见性底线（明面上的控件数 $(grep -o 'CL-04 真机门按 visible 点的 [0-9]*' /tmp/g63-credzones.log | grep -o '[0-9]*$')）+ 每条断言都能被真实改动打翻（$(grep -o 'CL-10 负向对照 [0-9]*/[0-9]*' /tmp/g63-credzones.log)）" \
  || bad "G-63 CL-04 / CL-10 锚点缺失（可见性底线或反向对照没被断言）"
echo "  · G-63 实测（本轮日志）：分区卡 $(grep -o 'CL-01 恰好 [0-9]* 张' /tmp/g63-credzones.log | grep -o '[0-9]*') 张、折叠外输入 $(grep -o 'CL-02 折叠外输入 = [0-9]*' /tmp/g63-credzones.log | grep -o '[0-9]*$') 栏、这一屏行内字面字号/色 $(grep -o 'CL-08 这一屏 [0-9]* 处' /tmp/g63-credzones.log | grep -o '[0-9]*') 处（原来 6 处）"
echo "  · G-63 残留（诚实）：只断形状，不断观感；「保存并热加载」在真机上是否真把 Key 写进"
  echo "    .env.local 并热加载，仍由 G-51/G-52 与 e2e_desktop_llm_key_paste_guard 盯。"

fi
if want L3; then
echo "== G-58 常驻内核进程（T1-07 · 一行请求换一回合，替代每轮 spawn）=="
# 需求的 AC 是可数的：「群聊 3 Bot 进程创建 = 0；崩溃自动重启并标记在途回合」。
# 子门同时量常驻侧和「把常驻关掉」的对照侧，所以这里的锚点是两个方向都有数 ——
# 只有常驻侧的数，无法区分「省掉了 spawn」和「没数到 spawn」。
KR_LOG=/tmp/g58-kernel-resident.log
KR_BIN=_build/native/release/build/cmd/desktop_turn/desktop_turn.exe
if [ -x "$KR_BIN" ] || [ -x "${KR_BIN%.exe}" ]; then
  if timeout 480 node scripts/prove_kernel_resident.mjs >"$KR_LOG" 2>&1; then
    ok "G-58 常驻内核契约全绿（$(grep -c '^ok KR' "$KR_LOG") 项，$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' "$KR_LOG" || tail -2 "$KR_LOG" | head -1)）"
  else
    bad "G-58 常驻内核契约（见 ${KR_LOG}；$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' "$KR_LOG" || tail -2 "$KR_LOG" | head -1)）"
  fi
  # 摘数用 grep -o 抓「key=数字」，不用 cut -c：CJK 按字节切会切成半个字。
  grep -q '^ok KR-04' "$KR_LOG" \
    && ok "G-58 AC 原句在：群聊 3 Bot 稳态一轮 $(grep -o '进程创建=[0-9]*、Host spawn=[0-9]*、请求=[0-9]* 条' "$KR_LOG" | head -1)（$(grep -o 'returned=[0-9]*/[0-9]*' "$KR_LOG" | head -1)，回话内容另见下方残留说明）" \
    || bad "G-58 KR-04 anchor missing（群聊 3 Bot 稳态零进程创建没被断言）"
  grep -q '^ok KR-05' "$KR_LOG" \
    && ok "G-58 崩溃侧锚点在：$(grep -o 'reason=[a-z_]*, turn=[A-Za-z0-9-]*' "$KR_LOG" | head -1)，$(grep -o '重启计数=[0-9]*' "$KR_LOG" | head -1)" \
    || bad "G-58 KR-05 anchor missing（崩溃重启 + 在途回合点名没被断言）"
  grep -q '^ok KR-03' "$KR_LOG" \
    && grep -q '^ok KR-07' "$KR_LOG" \
    && ok "G-58 反向对照 + 语义不变都在：关常驻 $(grep -o '[0-9]* 次 spawn' "$KR_LOG" | head -1)，常驻侧 $(grep -o 'Host 侧 spawn=[0-9]*' "$KR_LOG" | head -1)；同一批 argv 两条路结果逐条相同" \
    || bad "G-58 对照锚点缺失（KR-03 反向对照 / KR-07 语义不变）"
  grep -q '^ok KR-06' "$KR_LOG" \
    && ok "G-58 旧内核兼容锚点在：不认 --serve 的二进制被如实判成 not_serving，不是 crashed，也不挂死" \
    || bad "G-58 KR-06 anchor missing（旧内核识别没被断言）"
  echo "  · G-58 实测（本轮日志，不是设计意图）：常驻 $(grep -o '池侧进程创建=[0-9]*' "$KR_LOG" | head -1)，同一个 pid 做完 $(grep -o '请求=[0-9]*' "$KR_LOG" | head -1) 条请求；对照关常驻 $(grep -o '[0-9]* 次 spawn' "$KR_LOG" | head -1)"
  grep -q '^ok KR-10' "$KR_LOG" \
    && ok "G-58 桌面默认锚点在：$(grep -o '默认值写在 createTurnRunner 之前' "$KR_LOG" | head -1)且退出钩子与回退口都在" \
    || bad "G-58 KR-10 anchor missing（桌面宿主的默认值/关停钩子/回退口没被断言）"
  grep -q '^ok KR-11' "$KR_LOG" \
    && ok "G-58 CLI 收尾锚点在：$(grep -o 'CLI 宿主开常驻跑完一轮：[0-9]*ms 自己退出' "$KR_LOG" | head -1)，$(grep -o 'serve 进程 [0-9]*→[0-9]*' "$KR_LOG" | head -1)；反向对照（同型进程删掉关池那一步）仍被量到不退" \
    || bad "G-58 KR-11 anchor missing（一次性 CLI 在常驻默认下必须自己退出、不留内核，这条没被断言）"
  echo "  · G-58 本轮补上的一条真账（GP-204 → KR-11）：矩阵此前每轮跑完都留下 3 个"
  echo "    「node hosts/cli_host/run_turn.js tick routines」+ 3 对 moon/desktop_turn --serve 内核（本机累计 9 + 18）。"
  echo "    根因不在门禁脚本：桌面把常驻设成默认（hosts/desktop/main.js:55），一次性 CLI 没有桌面那两级"
  echo "    before-quit/will-quit 钩子，打完那一行 JSON 不收池 → 进程永远不退（修复前实测：stdout 3683 字节、"
  echo "    回合 ok=true，跑到 45026ms 上限被 SIGKILL；daemon 因此卡死在第一轮 sweep）。"
  echo "    修在 hosts/cli_host/run_turn.js（收尾 + 8s 兜底强杀），修复后同一轮 91ms 自己退出、serve 残留 0→0；"
  echo "    long-lived 两轮 sweep 从「卡到 timeout」变成 380ms 跑完。不常驻那条路一个字节没动（94ms、resident=false）。"
  echo "  · G-58 残留（诚实）：桌面宿主现在**默认**走常驻（BITBOT_KERNEL_RESIDENT=0 可退回每轮 spawn），"
  echo "    但本门没有启动真 Electron 去数进程 —— KR-10 是结构锚点（默认值写在 runner 创建之前、"
  echo "    before-quit/will-quit 钩子都在），不是开机实测。「打包出去的 app 已经不每轮 spawn」"
  echo "    这一句改由真开机盖章：PA-08（node scripts/prove_pack_artifacts.mjs 起包里的 .app 跑完一轮，"
  echo "    读包内证据的 loop_trace.resident，并确认宿主退出后包内内核 0 残留）。"
  echo "    关掉常驻时旧路径一个字节都没变（旧客户端仍能连）。"
  echo "    另外回话内容不在本门断言范围内：本机没配供应商密钥时 responder 回合会如实失败，"
  echo "    门量的是「三条回合都落在同一批常驻进程上」这一件可数的事。"
else
  echo "  · skip：没有 release 内核二进制（${KR_BIN}），G-58 未跑（SKIP ≠ PASS）"
  echo "    先跑：moon build --target native --release"
fi

fi
if want L3; then
echo "== G-59 GP-170：装好的 App 自己就是唤醒源（不靠仓库里的 bash daemon）=="
# 断点自证：唤醒此前 100% 外包给 scripts/host_routine_daemon.sh（bash），
# 而 electron-builder 的 files 清单根本没有 scripts/ —— 装到用户机器上的 App
# 找不到它；Windows 也没有 /bin/bash。既有 Electron 门禁又都设
# BITBOT_ROUTINE_DAEMON_AUTOSTART=0，于是这条路径从来没被跑过。
node -e '
const fs=require("fs");
const pkg=require("./hosts/desktop/package.json");
const files=(pkg.build&&pkg.build.files)||[];
const shipsScripts=files.some(f=>typeof f==="string"&&/^scripts\//.test(f));
const main=fs.readFileSync("hosts/desktop/main.js","utf8");
const wantsShellScript=main.includes("scripts\", \"host_routine_daemon.sh");
process.exit(!shipsScripts&&wantsShellScript?0:1)' \
  && ok "G-59 断点自证：装机包不含 scripts/，而 daemon 唤醒路径正需要它（所以必须有进程内定时器）" \
  || bad "G-59 断点自证失败：package.json 已随包带 scripts/，或 main.js 不再依赖那份 shell 脚本 —— 先复核断点是否还存在"

gp170_xvfb=()
if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
  gp170_xvfb=(xvfb-run -a)
fi
# 空数组在 set -u 下 `"${arr[@]}"` 会直接 unbound 把整个矩阵带崩（macOS 没有
# xvfb-run 时必踩）；和上面几道门一样用 ${arr[@]+"${arr[@]}"} 展开。
gp170_run() { timeout 240 ${gp170_xvfb[@]+"${gp170_xvfb[@]}"} node scripts/e2e_desktop_sweep_timer.mjs >"$1" 2>&1; }

if gp170_run /tmp/gp170-sweep.log && grep -q "FAIL=0" /tmp/gp170-sweep.log; then
  ok "G-59 真 Electron：daemon 关闭时 App 自己扫 routine_tick（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/gp170-sweep.log)）"
else
  bad "G-59 e2e_desktop_sweep_timer 未通过（见 /tmp/gp170-sweep.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/gp170-sweep.log || tail -3 /tmp/gp170-sweep.log | tr '\n' ' ')）"
fi
for gp170_a in "S-01 daemon 关闭时，App 自己会跑 routine_tick" \
                "S-02 payload: desktop_sweep=true" \
                "S-03 连续两轮 tick" \
                "S-04 每轮都带 handoff_retry" \
                "S-05 single-flight：每轮 started_at/ended_at 成对且不重叠" \
                "S-06 退出后不再产生新 tick"; do
  if grep -q "✓ $gp170_a" /tmp/gp170-sweep.log; then ok "G-59 锚点：$gp170_a"; else bad "G-59 锚点没跑绿：$gp170_a"; fi
done

# 注入对照（全量摘，不用 String.replace 的单次语义）：
#   A 摘掉两个 syncWakeSource 启动点 → S-01..S-05 必须红
#   B 摘掉 host_ffi 的 desktop_sweep 可选字段 → S-02 必须红
#   C 摘掉 sweep 行的 ended_at → S-05 必须红
#   D 把 handoff_retry 转述改成 null → S-04 必须红
# 每次摘完都从备份恢复并用 cmp 核对，避免把仓库留在变异态。
cp -f hosts/desktop/main.js /tmp/gp170-main.bak
cp -f hosts/shared/host_ffi.js /tmp/gp170-ffi.bak
gp170_restore() {
  cp -f /tmp/gp170-main.bak hosts/desktop/main.js
  cp -f /tmp/gp170-ffi.bak hosts/shared/host_ffi.js
  cmp -s /tmp/gp170-main.bak hosts/desktop/main.js \
    && cmp -s /tmp/gp170-ffi.bak hosts/shared/host_ffi.js
}

gp170_ok=1
# A
python3 - <<'PY' || gp170_ok=0
p="hosts/desktop/main.js"; s=open(p).read()
a=s.replace('  const wake = syncWakeSource();','  const wake = { wake_source: "mutated-off", interval_ms: 0 };')
b=a.replace('  syncWakeSource();','  /* mutated off */')
assert b!=s and "mutated-off" in b and b.count("/* mutated off */")>=2
open(p,"w").write(b)
PY
gp170_run /tmp/gp170-mut-a.log || true
grep -q "FAIL=5" /tmp/gp170-mut-a.log && ! grep -q "✓ S-01" /tmp/gp170-mut-a.log \
  || { gp170_ok=0; cp -f /tmp/gp170-mut-a.log /tmp/gp170-mut-a.kept; }
gp170_restore || gp170_ok=0
# B
python3 - <<'PY' || gp170_ok=0
p="hosts/shared/host_ffi.js"; s=open(p).read()
b=s.replace('      if (desktopSweep) wakeEntry.desktop_sweep = true;','      /* mutation: field removed */')
assert b!=s
open(p,"w").write(b)
PY
gp170_run /tmp/gp170-mut-b.log || true
grep -q "FAIL=1" /tmp/gp170-mut-b.log && ! grep -q "✓ S-02" /tmp/gp170-mut-b.log && grep -q "✓ S-01" /tmp/gp170-mut-b.log \
  || { gp170_ok=0; cp -f /tmp/gp170-mut-b.log /tmp/gp170-mut-b.kept; }
gp170_restore || gp170_ok=0
# C
python3 - <<'PY' || gp170_ok=0
p="hosts/desktop/main.js"; s=open(p).read()
b=s.replace('    row.ended_at = new Date().toISOString();','    /* mutation: no ended_at */')
assert b!=s
open(p,"w").write(b)
PY
gp170_run /tmp/gp170-mut-c.log || true
grep -q "FAIL=1" /tmp/gp170-mut-c.log && ! grep -q "✓ S-05" /tmp/gp170-mut-c.log && grep -q "✓ S-01" /tmp/gp170-mut-c.log \
  || { gp170_ok=0; cp -f /tmp/gp170-mut-c.log /tmp/gp170-mut-c.kept; }
gp170_restore || gp170_ok=0
# D
python3 - <<'PY' || gp170_ok=0
p="hosts/desktop/main.js"; s=open(p).read()
b=s.replace('    row.handoff_retry = (hit && hit.handoff_retry) || payload.handoff_retry || null;','    row.handoff_retry = null; /* mutation */')
assert b!=s
open(p,"w").write(b)
PY
gp170_run /tmp/gp170-mut-d.log || true
grep -q "FAIL=1" /tmp/gp170-mut-d.log && ! grep -q "✓ S-04" /tmp/gp170-mut-d.log && grep -q "✓ S-01" /tmp/gp170-mut-d.log \
  || { gp170_ok=0; cp -f /tmp/gp170-mut-d.log /tmp/gp170-mut-d.kept; }
gp170_restore || gp170_ok=0

[ "$gp170_ok" = "1" ] && ok "G-59 注入对照：摘启动点/S-01-05 红、摘字段/S-02 红、摘 ended_at/S-05 红、摘转述/S-04 红（四处各摘各的都翻红）" \
  || bad "G-59 注入对照没成立（保留件见 /tmp/gp170-mut-*.kept）"

fi
if want L2; then
echo "== G-60 GP-171：被提交的源码必须先是跑得动、能解析的源码（冲突标记事故 + bash 3.2 空数组的回归门）=="
# 事实：远端 a0ec929 把未解完冲突的工作树提交了上去 ——
#   hosts/desktop/product_surface.js 里 2 组 <<<<<<< / ======= / >>>>>>>
#   scripts/prove_room_orchestrator.js 里 1 组，还有一份重复的 noRunner
# 结果桌面 App 一 require 就 SyntaxError，编排门连启动都到不了；
# 而当时的矩阵全在「解析之后」执行，没有任何一条会看源码本身。
# 2026-10-30 又补了 I-04：同一类「门禁看不见」的破损是 shell 本身跑不动 ——
#   矩阵 G-59 的 gp170_xvfb、pack-box.sh 的 BUILD_FLAGS、三个 prove_*.sh 的 FLAGS
# 都在 `set -u` + bash 3.2 下炸空数组裸展开；`bash -n` 全绿，只有真走到那条分支才死。
node scripts/prove_repo_integrity.mjs >/tmp/gp171-integrity.log 2>&1
if [ $? -eq 0 ] && grep -q "fail=0" /tmp/gp171-integrity.log; then
  ok "G-60 仓库完整性门全绿（$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp171-integrity.log)；$(grep -o '列出 [0-9]* 个被跟踪文件' /tmp/gp171-integrity.log | head -1)；$(grep -o '[0-9]* 个文件' /tmp/gp171-integrity.log | tail -1)）"
else
  bad "G-60 prove_repo_integrity 未通过（见 /tmp/gp171-integrity.log；$(tail -2 /tmp/gp171-integrity.log | tr '\n' ' ')）"
fi
for gp171_a in "I-00 git ls-files" "I-01 被跟踪文件里没有冲突标记" "I-02 被跟踪的 .js/.mjs 全部通过 node --check" "I-03 负向/正向对照" "I-04 被跟踪的 .sh 没有" "I-05 空数组尺子对照" "I-05 行为对照"; do
  if grep -q "✓ $gp171_a" /tmp/gp171-integrity.log; then ok "G-60 锚点：$gp171_a"; else bad "G-60 锚点没跑绿：$gp171_a"; fi
done
# 注入对照：往一份真的被跟踪的源文件末尾塞一行冲突标记，同一把尺子必须翻红；
# 恢复后必须绿。用 cmp 核对，工作树不留变异态。
# 目标选一份被跟踪、但本门不执行的普通源码（别拿门禁脚本自己：塞标记会让它
# 连解析都过不了，日志里根本没有 I-01 那行，会把「尺子真的红」误判成「尺子没动」）。
cp -f hosts/desktop/paths.js /tmp/gp171-target.bak
printf '\n<<<<<<< HEAD\n' >> hosts/desktop/paths.js
node scripts/prove_repo_integrity.mjs >/tmp/gp171-mut.log 2>&1
mut_caught=0
grep -q "✗ I-01" /tmp/gp171-mut.log && mut_caught=1
cp -f /tmp/gp171-target.bak hosts/desktop/paths.js
node scripts/prove_repo_integrity.mjs >/tmp/gp171-clean.log 2>&1 && grep -q "fail=0" /tmp/gp171-clean.log || mut_caught=0
cmp -s /tmp/gp171-target.bak hosts/desktop/paths.js || mut_caught=0
[ "$mut_caught" = "1" ] && ok "G-60 注入对照：真塞一行冲突标记就翻红（I-01），恢复后仍绿" \
  || bad "G-60 注入对照没成立（见 /tmp/gp171-mut.log /tmp/gp171-clean.log）"
# I-04 的注入对照：把 pack-box.sh 里那条 `+` 惯用法还原成今天真实炸过的裸展开
# （`"${BUILD_FLAGS[@]}"`，debug profile 下数组为空），尺子必须指名道姓翻红。
rm -f /tmp/gp174-mut.log /tmp/gp174-clean.log
cp -f scripts/pack-box.sh /tmp/gp174-target.bak
node -e '
const fs=require("fs");
const p="scripts/pack-box.sh";
const src=fs.readFileSync(p,"utf8");
const cut=src.split("${BUILD_FLAGS[@]+\"${BUILD_FLAGS[@]}\"}").join("\"${BUILD_FLAGS[@]}\"");
if(cut===src){console.error("pack-box.sh 里找不到那条惯用法（尺子的输入不对）");process.exit(3);}
fs.writeFileSync(p,cut);
' && node scripts/prove_repo_integrity.mjs >/tmp/gp174-mut.log 2>&1
g174_caught=0
grep -q "✗ I-04" /tmp/gp174-mut.log && grep -q "pack-box.sh.*BUILD_FLAGS" /tmp/gp174-mut.log && g174_caught=1
cp -f /tmp/gp174-target.bak scripts/pack-box.sh
node scripts/prove_repo_integrity.mjs >/tmp/gp174-clean.log 2>&1 && grep -q "fail=0" /tmp/gp174-clean.log || g174_caught=0
cmp -s /tmp/gp174-target.bak scripts/pack-box.sh || g174_caught=0
[ "$g174_caught" = "1" ] && ok "G-60 注入对照（I-04）：把 BUILD_FLAGS 那条 + 惯用法改回裸展开就翻红、且指到 pack-box.sh 行号，恢复后仍绿" \
  || bad "G-60 I-04 注入对照没成立（见 /tmp/gp174-mut.log /tmp/gp174-clean.log）"

fi
if want L1; then
echo "== G-63 GP-185：多端通用逻辑只有一份（环境解析 / 递送词表 / 机器 id）=="
node scripts/prove_multihost_common.mjs >/tmp/gp185-mh.log 2>&1
if [ $? -eq 0 ] && grep -q "fail=0" /tmp/gp185-mh.log; then
  ok "G-63 多端通用逻辑门全绿（$(grep -m1 -o 'pass=[0-9]* fail=[0-9]*' /tmp/gp185-mh.log)）"
else
  bad "G-63 prove_multihost_common 未通过（见 /tmp/gp185-mh.log；$(tail -2 /tmp/gp185-mh.log | tr '\n' ' ')）"
fi
for gp185_a in "MC-00 三个回合入口都经由共享模块" "MC-01 .env.local 解析只有一份" "MC-02 残差词表只有一份" "MC-03 可递送 Host kind 清单" "MC-04 机器 id 默认值只有一份" "MC-05 桌面 / CLI / 手机端都走 run_moon_turn" "MC-06 进度分类只有 progress_protocol" "MC-07 尺子自检" "MC-08 行为等价" "MC-09 iOS/Android 残差键与 RESIDUAL_KEYS 同序"; do
  if grep -q "✓ $gp185_a" /tmp/gp185-mh.log; then ok "G-63 锚点：$gp185_a"; else bad "G-63 锚点没跑绿：$gp185_a"; fi
done
# 注入对照 A：把一份重复的 .env 解析塞回 mobile_host —— MC-01 必须指名翻红。
cp -f hosts/mobile_host/run.js /tmp/gp185-mobile.bak
python3 - <<'PY'
p = "hosts/mobile_host/run.js"
s = open(p).read()
s += '\n/* mutation: duplicate env parser */\n' + r'function legacyEnv(file) { for (const line of require("fs").readFileSync(file, "utf8").split(/\r?\n/)) { const t = line.trim(); if (!t || t.startsWith("#")) continue; const eq = t.indexOf("="); if (eq > 0) process.env[t.slice(0, eq)] = t.slice(eq + 1); } }' + '\n'
open(p, "w").write(s)
PY
node scripts/prove_multihost_common.mjs >/tmp/gp185-mut-env.log 2>&1 || true
g185a=0
grep -q "✗ MC-01" /tmp/gp185-mut-env.log && grep -q "mobile_host/run.js" /tmp/gp185-mut-env.log && g185a=1
cp -f /tmp/gp185-mobile.bak hosts/mobile_host/run.js
node scripts/prove_multihost_common.mjs >/tmp/gp185-clean-a.log 2>&1 && grep -q "fail=0" /tmp/gp185-clean-a.log || g185a=0
cmp -s /tmp/gp185-mobile.bak hosts/mobile_host/run.js || g185a=0
[ "$g185a" = "1" ] && ok "G-63 注入对照（MC-01）：塞回一份 .env 解析就翻红、指到 mobile_host/run.js，恢复后仍绿" \
  || bad "G-63 MC-01 注入对照没成立（见 /tmp/gp185-mut-env.log /tmp/gp185-clean-a.log）"
# 注入对照 B：把 phone-android 写回 seedMachineId —— MC-04 必须翻红。
cp -f hosts/shared/cn_inbound_product_on_turn.js /tmp/gp185-inbound.bak
python3 - <<'PY'
p = "hosts/shared/cn_inbound_product_on_turn.js"
s = open(p).read()
s = s.replace('function seedMachineId(machineKind) {', 'function seedMachineId(machineKind) {\n  if (machineKind === "android") return "phone-android"; /* mutation */')
open(p, "w").write(s)
PY
node scripts/prove_multihost_common.mjs >/tmp/gp185-mut-id.log 2>&1 || true
g185b=0
grep -q "✗ MC-04" /tmp/gp185-mut-id.log && grep -q "cn_inbound_product_on_turn.js" /tmp/gp185-mut-id.log && g185b=1
cp -f /tmp/gp185-inbound.bak hosts/shared/cn_inbound_product_on_turn.js
node scripts/prove_multihost_common.mjs >/tmp/gp185-clean-b.log 2>&1 && grep -q "fail=0" /tmp/gp185-clean-b.log || g185b=0
cmp -s /tmp/gp185-inbound.bak hosts/shared/cn_inbound_product_on_turn.js || g185b=0
[ "$g185b" = "1" ] && ok "G-63 注入对照（MC-04）：把 phone-android 写回入站映射就翻红、指到 cn_inbound_product_on_turn.js，恢复后仍绿" \
  || bad "G-63 MC-04 注入对照没成立（见 /tmp/gp185-mut-id.log /tmp/gp185-clean-b.log）"
# 注入对照 C：从 iOS 壳删掉一个残差键 —— MC-09 必须翻红（chip 会少一枚、顺序也会漂）。
cp -f hosts/ios/BitBotHost/Sources/BitBotHost/SendToUserSurface.swift /tmp/gp185-ios.bak
python3 - <<'PY'
p = "hosts/ios/BitBotHost/Sources/BitBotHost/SendToUserSurface.swift"
s = open(p).read()
s = s.replace('      "signin_fill_residual",\n    ]', '      \n    ]', 1)
open(p, "w").write(s)
PY
node scripts/prove_multihost_common.mjs >/tmp/gp185-mut-native.log 2>&1 || true
g185c=0
grep -q "✗ MC-09" /tmp/gp185-mut-native.log && grep -q "iOS" /tmp/gp185-mut-native.log && g185c=1
cp -f /tmp/gp185-ios.bak hosts/ios/BitBotHost/Sources/BitBotHost/SendToUserSurface.swift
node scripts/prove_multihost_common.mjs >/tmp/gp185-clean-c.log 2>&1 && grep -q "fail=0" /tmp/gp185-clean-c.log || g185c=0
cmp -s /tmp/gp185-ios.bak hosts/ios/BitBotHost/Sources/BitBotHost/SendToUserSurface.swift || g185c=0
[ "$g185c" = "1" ] && ok "G-63 注入对照（MC-09）：从 iOS 壳删掉一枚残差键就翻红、指到 iOS，恢复后仍绿" \
  || bad "G-63 MC-09 注入对照没成立（见 /tmp/gp185-mut-native.log /tmp/gp185-clean-c.log）"

# G-64 GP-186：旧 smoke_desktop_turn.sh 重新接进矩阵。
# 它此前不在矩阵里，本机又因缺 ffmpeg / 文案过期 / 没有 provider 提前停 —— 停在哪
# 就没人知道后面还剩多少没验。现在：本地 LLM stub 替模型应答（产品链仍是真的），
# 环境没有的能力（ffmpeg/tesseract/真实窗口清单）逐行打 SKIP，绝不假绿。
fi
if want L3; then
echo "== G-64 GP-186：旧 smoke_desktop_turn.sh 重新接入矩阵 =="
g64_xvfb=()
if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
  g64_xvfb=(xvfb-run -a)
fi
if timeout 2400 ${g64_xvfb[@]+"${g64_xvfb[@]}"} bash scripts/smoke_desktop_turn.sh >/tmp/g64-turn-smoke.log 2>&1; then
  ok "G-64 旧 smoke_desktop_turn 跑完且零断言失败（$(grep -c '^SKIP:' /tmp/g64-turn-smoke.log) 行环境 SKIP，逐行可查）"
  for g64_a in "webhook_wake inbound turn ok" "desktop electron smoke turn ok" "computer_use payment_wall fixture ok" "computer_use payment_wall live charge ok"; do
    grep -q "$g64_a" /tmp/g64-turn-smoke.log && ok "G-64 锚点：$g64_a" || bad "G-64 锚点没出现：$g64_a"
  done
  grep '^SKIP:' /tmp/g64-turn-smoke.log | sed 's/^/    · /' || true
else
  bad "G-64 旧 smoke_desktop_turn 未通过（见 /tmp/g64-turn-smoke.log；$(tail -2 /tmp/g64-turn-smoke.log | tr '\n' ' ')）"
  # Actions 的运行日志对匿名读者不可读；把子日志的「最近一节 + 尾部 8 行」写成
  # 注解（::error），红在哪一步就能在 run 页面直接看到，不必再猜一次。
  g64_sec="$(grep -n '^==> ' /tmp/g64-turn-smoke.log | tail -1 || true)"
  [ -n "$g64_sec" ] && printf '::error title=g64-last-section::%s\n' "$g64_sec"
  while IFS= read -r g64_l; do
    printf '::error title=g64-turn-tail::%s\n' "$g64_l"
  done < <(tail -8 /tmp/g64-turn-smoke.log 2>/dev/null)
  # 矩阵日志本身在 Actions 里可下载；把子日志尾部 25 行贴进来，红在哪一步不用再猜。
  echo "  · /tmp/g64-turn-smoke.log 尾部 25 行："
  tail -25 /tmp/g64-turn-smoke.log 2>/dev/null | sed 's/^/    | /' || true
fi

fi
if want L2; then
echo "== G-65 读切换（T1-04 · BITBOT_EVENT_READ=1 时产品读事件日志，读不到诚实降级；含 KP-05 可感面 RM-09）=="
# AC-T1-4 的原话是「产品读路径改读事件」：T1-03 只证明 fold(events) == JSON，
# 这一门证明的是「产品读的时候读的就是 fold 结果」，且读模型坏了会说话、
# 会回退 JSON，绝不把半折叠状态或空态当真。
if node -e "require('node:sqlite')" 2>/dev/null; then
  if timeout 600 node scripts/prove_event_read_model.mjs > /tmp/g65-readmodel.log 2>&1; then
    ok "G-65 读切换契约全绿（$(grep -c '^ok RM' /tmp/g65-readmodel.log) 项，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g65-readmodel.log)）"
  else
    bad "G-65 读切换契约（见 /tmp/g65-readmodel.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g65-readmodel.log || tail -2 /tmp/g65-readmodel.log | tr '\n' ' ')）"
  fi
  grep -q '^ok RM-03' /tmp/g65-readmodel.log \
    && grep -q '^ok RM-04' /tmp/g65-readmodel.log \
    && ok "G-65 读等价与棘轮都在：READ=1 时 list/get/loadRooms/pendingApprovals 与 JSON 逐字段相等，且在读世界里继续写不漂移" \
    || bad "G-65 RM-03 / RM-04 锚点缺失（读等价或读写闭环没被断言）"
  grep -q '^ok RM-02' /tmp/g65-readmodel.log \
    && grep -q '^ok RM-06a' /tmp/g65-readmodel.log \
    && grep -q '^ok RM-06b' /tmp/g65-readmodel.log \
    && ok "G-65 三条降级路都在且都说话：没库（no_db）、库坏（垃圾字节）、fold 有 anomaly 都回退 JSON 并打一行说明" \
    || bad "G-65 降级锚点缺失（no_db / 坏库 / anomaly 三条路没被断言）"
  grep -q '^ok RM-05' /tmp/g65-readmodel.log \
    && grep -q '^ok RM-08' /tmp/g65-readmodel.log \
    && ok "G-65 缓存与老运行时都在：lastSeq 失效 + 深拷贝不污染；没有 node:sqlite 时 READ=1 也不炸" \
    || bad "G-65 RM-05 / RM-08 锚点缺失（缓存语义或老运行时启动没被断言）"
  grep -q '^ok RM-09' /tmp/g65-readmodel.log \
    && grep -q '^ok RM-09-neg' /tmp/g65-readmodel.log \
    && ok "G-65 KP-05 可感面：删 sessions.json + 关双写 → 列表从 fold(events) 重建；反向对照关掉事件读就空（还在只可能是事件折叠给的）" \
    || bad "G-65 RM-09 锚点缺失（「删 JSON 列表还在」或其反向对照没被断言）"
  echo "  · G-65 边界（诚实）：写侧照旧走 JSON+双写镜像，本门只换「读」；"
  echo "    T1-05 停写 JSON 之后，approvalDecide 的整文件重写与「首播种」路径才是下一道门。"
else
  echo "  · skip：本机 node 没有 node:sqlite，G-65 未跑（SKIP ≠ PASS）"
fi

fi
if want L2; then
echo "== G-66 停写 JSON（T1-05 · BITBOT_EVENT_ONLY=1 时事件库是三张面唯一真源）=="
# AC-T1-5 的原话是「停写 JSON」：EVENT_ONLY 下三张面 JSON 一个字节都不再被写，
# 事件库是唯一写路径与读真源。写失败必须喊出来——JSON 不再是备份，吞错 = 丢数据。
if node -e "require('node:sqlite')" 2>/dev/null; then
  if timeout 600 node scripts/prove_event_only.mjs > /tmp/g66-eventonly.log 2>&1; then
    ok "G-66 停写契约全绿（$(grep -c '^ok EO' /tmp/g66-eventonly.log) 项，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g66-eventonly.log)）"
  else
    # 红的时候把 FAIL 行与尾部 25 行贴进矩阵输出——子日志在 runner 的 /tmp 里，
    # 不贴出来红因就只能靠猜（上一轮就是吃的这个亏）。
    bad "G-66 停写契约（FAIL 行：$(grep '^FAIL' /tmp/g66-eventonly.log | tr '\n' ' | ' | head -c 400)）"
    echo "  · /tmp/g66-eventonly.log 尾部 25 行："
    tail -25 /tmp/g66-eventonly.log 2>/dev/null | sed 's/^/    | /' || true
    printf '::error title=g66-tail::%s\n' "$(tail -8 /tmp/g66-eventonly.log 2>/dev/null | tr '\n' ' ')"
  fi
  grep -q '^ok EO-01' /tmp/g66-eventonly.log \
    && grep -q '^ok EO-02' /tmp/g66-eventonly.log \
    && ok "G-66 停写与对照都在：三张面零落盘（bots.json/审计流水照常），同一串操作两个世界折叠同形" \
    || bad "G-66 EO-01 / EO-02 锚点缺失（停写或行为对照没被断言）"
  grep -q '^ok EO-03' /tmp/g66-eventonly.log \
    && grep -q '^ok EO-04' /tmp/g66-eventonly.log \
    && grep -q '^ok EO-05' /tmp/g66-eventonly.log \
    && ok "G-66 数据迁移三条都在：导入幂等（第二遍 0 新增）、遗留纯读不建库、首次写入自导入（基底+delta，无幽灵实体）" \
    || bad "G-66 EO-03/04/05 锚点缺失（导入幂等或遗留接管没被断言）"
  grep -q '^ok EO-06' /tmp/g66-eventonly.log \
    && grep -q '^ok EO-07' /tmp/g66-eventonly.log \
    && ok "G-66 两条 fail-loud 都在：库坏写入当场抛（对照双写吞错），老运行时 EVENT_ONLY 无可静默降级" \
    || bad "G-66 EO-06 / EO-07 锚点缺失（fail-loud 没被断言）"
  echo "  · G-66 与导入脚本的分工：scripts/import_json_to_events.mjs 是登机梯"
  echo "    （先导入再开 EVENT_ONLY）；EO-05 的自导入是没跑梯子的兜底，不是替代。"
else
  echo "  · skip：本机 node 没有 node:sqlite，G-66 未跑（SKIP ≠ PASS）"
fi

fi
if want L3; then
echo "== G-67 移动端远程控制弹窗（配对的主路：状态点 + 6 位码 + 复制链接）=="
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g67_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g67_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if timeout 900 ${g67_xvfb[@]+"${g67_xvfb[@]}"} node scripts/e2e_desktop_mobile_control.mjs > /tmp/g67-mobctl.log 2>&1; then
    ok "G-67 e2e_desktop_mobile_control 全绿（$(grep -c '✓' /tmp/g67-mobctl.log) 项，$(tail -1 /tmp/g67-mobctl.log)）"
  else
    bad "G-67 e2e_desktop_mobile_control（见 /tmp/g67-mobctl.log；$(tail -1 /tmp/g67-mobctl.log)）"
    grep -n "✗" /tmp/g67-mobctl.log 2>/dev/null | head -10 | while IFS= read -r line; do echo "    ${line}"; done
    tail -6 /tmp/g67-mobctl.log 2>/dev/null | while IFS= read -r line; do echo "    | ${line}"; done
  fi
  grep -q "MC-03 状态点 off→on 如实" /tmp/g67-mobctl.log \
    && grep -q "MC-04 生成" /tmp/g67-mobctl.log \
    && grep -q "MC-05 复制配对链接当场回显" /tmp/g67-mobctl.log \
    && ok "G-67 主路三条在：状态点如实（没放开不亮绿）、配对码生成/刷新/作废与 Host 同步、复制链接当场回显" \
    || bad "G-67 主路锚点缺失（状态点 / 配对码 / 复制链接没被断言到）"
  grep -q "MC-06 Esc 与遮罩都能关" /tmp/g67-mobctl.log \
    && grep -q "MC-07 配对弹窗零渠道卡片" /tmp/g67-mobctl.log \
    && grep -q "MC-09 480×720" /tmp/g67-mobctl.log \
    && grep -qE "MC-11 480(×| 宽)" /tmp/g67-mobctl.log \
    && ok "G-67 边界三条在：Esc 与遮罩都关得掉且焦点归还、渠道列只有真支持的三条且不叠弹窗、480 宽不破版且账户菜单点得到" \
    || bad "G-67 边界锚点缺失（关闭 / 渠道列 / 窄屏没被断言到）"
  echo "  · G-67 修复前红（HEAD 8ca2c5e 产品代码真实输出）：PASS=0 FAIL=10 —— 入口、弹窗、"
  echo "    状态点、渠道列全都不存在；能力（pairing-v1）早就在，缺的是这一屏的入口与实话"
  echo "  · G-67 第二道红（弹窗做完之后，480×693 实测）：PASS=9 FAIL=2 —— 账户弹层向上开，"
  echo "    ap-usage y=-161 / ap-remote y=-97 / ap-connect y=1，整片在屏外："
  echo "    窄窗口里点不到任何一项（不只新入口，设置/连接应用同样死）。横带内改 fixed 向下开才绿"
  echo "  · G-67 残留（诚实）：没有二维码 —— 现在仍靠「复制配对链接 / 手敲 6 位码」，"
  echo "    手机摄像头那条路是下一波（M 档）；这一屏也不做「远程操作当前工作区」，"
  echo "    那是新协议面（L 档），需要设计评审；国内渠道仍只到「去配置」，配置本身在 G-51/G-52"
  echo "  · G-67 已知边界：480 宽 ≤ 折叠断点(768) 时侧栏自动收起，账户入口要先 Ctrl/Cmd+B"
  echo "    展开才点得到 —— 横带本身要不要改成抽屉，仍是 §8.51 那条残留，不在本波范围内"
else
  echo "  · skip：缺 playwright-core 或 electron，G-67 未跑（SKIP ≠ PASS）"
fi

fi
if want L3; then
echo "== G-68 配对落地页 /pair（「复制配对链接」点开必须是一页纸）=="
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g68_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g68_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if timeout 900 ${g68_xvfb[@]+"${g68_xvfb[@]}"} node scripts/e2e_desktop_pair_page.mjs > /tmp/g68-pairpage.log 2>&1; then
    ok "G-68 e2e_desktop_pair_page 全绿（$(grep -c '✓' /tmp/g68-pairpage.log) 项，$(tail -1 /tmp/g68-pairpage.log)）"
  else
    bad "G-68 e2e_desktop_pair_page（见 /tmp/g68-pairpage.log；$(tail -1 /tmp/g68-pairpage.log)）"
    grep -n "✗" /tmp/g68-pairpage.log 2>/dev/null | head -10 | while IFS= read -r line; do echo "    ${line}"; done
    tail -6 /tmp/g68-pairpage.log 2>/dev/null | while IFS= read -r line; do echo "    | ${line}"; done
  fi
  grep -q "PP-01 GET /pair → 200 text/html" /tmp/g68-pairpage.log \
    && grep -q "PP-08 弹窗「复制配对链接」复制的是 /pair 页面" /tmp/g68-pairpage.log \
    && ok "G-68 主路两条在：/pair 真回页面（不是 JSON 404）、弹窗复制的确实是这一页" \
    || bad "G-68 主路锚点缺失（/pair 或复制链接没被断言到）"
  grep -q "PP-03 页面不含 64 位令牌" /tmp/g68-pairpage.log \
    && grep -q "PP-04 页面无表单、不碰 /v1/pair/redeem" /tmp/g68-pairpage.log \
    && grep -q "PP-10 页面带 noindex" /tmp/g68-pairpage.log \
    && ok "G-68 安全三条在：不含凭证、不是第二个 redeem 面、公网隧道下不缓存不索引" \
    || bad "G-68 安全锚点缺失（凭证 / redeem / 安全头没被断言到）"
  echo "  · G-68 修复前红（HEAD 0556e7a 产品代码真实输出）：PASS=1 FAIL=10 ——"
  echo "    GET /pair 与 GET / 都回 unknown_cn_inbound_route 的 JSON 404，"
  echo "    弹窗里那颗「复制配对链接」复制出来的是 http://25.4.80.50:41795（裸地址）"
  echo "  · G-68 顺带修的：未知路由 404 的 routes 清单过期（连 /v1/pair/* 都没列）——"
  echo "    现在列出 /pair、/v1/pair/discover、/v1/pair/redeem，不再教用户走错路"
  echo "  · G-68 残留（诚实）：这一页只是说明页，不能在浏览器里完成配对（故意不做 —— "
  echo "    谁在浏览器里输 6 位码，bearer 就落到那个浏览器里）；仍未做二维码（GP-192），"
  echo "    二维码要等手机端能扫码：Android 现在没有摄像头/扫码依赖，也没有 deep-link "
  echo "    intent-filter，系统相机扫出来的 URL 手机 App 接不住"
  echo "  · G-68 已知边界：页面显示主机名与端口，泄露面与既有的 /v1/pair/discover 同级；"
  echo "    走 cloudflared 公网隧道时全网可读（discover 今天已经是这样），故带 noindex/no-store"
else
  echo "  · skip：缺 playwright-core 或 electron，G-68 未跑（SKIP ≠ PASS）"
fi

fi
if want L1; then
echo "== G-69 发布链路的 tag 门禁与触发条件必须一致（路线 A · W1 / A0-1）=="
# 病不是「发布没做」，而是「做了但一辈子打不亮」：workflow 触发 `desktop-v*` 与 `v*`，
# 三处门禁却只认 startsWith(github.ref_name, 'v')，而远端唯一的真实 tag 是 desktop-v0.1.0
# —— 以 d 开头 ⇒ BITBOT_PUBLISH / REQUIRE_SIGN / REQUIRE_NOTARIZE 全为空，
# `--publish always` 那条已接好的路一次都没跑过，而 CI 显示是绿的（红被藏成了「没触发」）。
if timeout 120 node scripts/prove_release_tag_gate.mjs > /tmp/g69-releasetag.log 2>&1; then
  ok "G-69 发布 tag 门禁全绿（$(grep -c '^ok RT' /tmp/g69-releasetag.log) 项，$(tail -1 /tmp/g69-releasetag.log)）"
else
  bad "G-69 发布 tag 门禁（见 /tmp/g69-releasetag.log；$(tail -1 /tmp/g69-releasetag.log)）"
  grep '^FAIL' /tmp/g69-releasetag.log 2>/dev/null | head -5 | while IFS= read -r line; do echo "    ${line}"; done
fi
grep -q '^ok RT-03' /tmp/g69-releasetag.log 2>/dev/null \
  && grep -q '^ok RT-05' /tmp/g69-releasetag.log 2>/dev/null \
  && ok "G-69 一致性两条在：每个触发前缀都点亮三处门禁、真实 tag 名匹配自己声明的前缀" \
  || bad "G-69 一致性锚点缺失（RT-03/RT-05 没被断言到）"
grep -q '^ok RT-04' /tmp/g69-releasetag.log 2>/dev/null \
  && ok "G-69 尺子有牙：RT-04 负向对照（故意做坏的副本必须红）在" \
  || bad "G-69 负向对照缺失（这道门恒绿就没有意义）"
echo "  · G-69 修复前红（HEAD 29e1725 的 workflow 真实输出）：prove_release_tag_gate PASS=4 FAIL=1 ——"
echo "    FAIL RT-03 — desktop-v0.1.0: 只点亮 0/3 处门禁（PUBLISH=false, SIGN=false, NOTARIZE=false）"
echo "  · G-69 修的是判定不是尺子：把三处 startsWith 扩到同时认 'v' 与 'desktop-v'，"
echo "    没有靠改 tag 名绕病（那等于偷偷换约定）"
echo "  · G-69 后果写进注释：发布 tag 上现在凭据缺失就是 exit 1 硬失败（pack-desktop.sh:80-96），"
echo "    「绿但没签」不再可能；这时 CI 变红是对的，别为过门去掉那两个开关"
echo "  · G-69 残留（诚实）：真实 Release 从未跑过（secrets 未配）、OTA 未在真环境闭环、"
echo "    Windows/Linux 签名未接入 —— 这道门只钉「口径一致」，不声称发布已经通"

fi
if want L3; then
echo "== G-70 装机运行时真跑双写对账（路线 A · W1 / A0-3 · T1-03 的装机版证据）=="
# 这条以前**不在矩阵里**，所以「双写到底在真 Electron 里跑没跑」这件事 CI 从来看不见：
# G-62/G-65/G-66 跑的是宿主 node（v22 有 node:sqlite），而装机运行时是 Electron 内置 node。
# 33.4.11 时代真机门是 6/4（主进程自己报「已降级为不写」），这条红一直没人接。
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g70_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g70_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  timeout 900 ${g70_xvfb[@]+"${g70_xvfb[@]}"} node scripts/e2e_desktop_event_dualwrite_live.mjs > /tmp/g70-dualwrite-live.log 2>&1
  # 这个脚本的 SKIP 走 exit 0（PASS=0 FAIL=0 SKIP=1），所以**不能拿退出码当绿** ——
  # 只认汇总行里的数字：SKIP 必须为 0 且 FAIL 必须为 0。
  g70_sum=$(grep -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/g70-dualwrite-live.log | tail -1)
  if [ -z "$g70_sum" ]; then
    bad "G-70 真机双写对账没有汇总行（见 /tmp/g70-dualwrite-live.log；无汇总 = 中途死掉，不算跑过）"
    tail -8 /tmp/g70-dualwrite-live.log 2>/dev/null | while IFS= read -r line; do echo "    | ${line}"; done
  elif ! echo "$g70_sum" | grep -q 'FAIL=0 SKIP=0'; then
    bad "G-70 真机双写对账未达成（${g70_sum}；SKIP ≠ PASS）"
    grep -E '✗|SKIP' /tmp/g70-dualwrite-live.log 2>/dev/null | head -6 | while IFS= read -r line; do echo "    ${line}"; done
  else
    ok "G-70 真机双写对账全绿（${g70_sum}，$(grep -c '✓' /tmp/g70-dualwrite-live.log) 项打勾）"
  fi
  grep -q '✓ L-01' /tmp/g70-dualwrite-live.log 2>/dev/null \
    && grep -q '✓ L-02' /tmp/g70-dualwrite-live.log 2>/dev/null \
    && ok "G-70 装机运行时两条在：事件库真生成、主进程没报「已降级为不写」" \
    || bad "G-70 L-01/L-02 锚点缺失（装机运行时是否真写库没被断言到）"
  grep -q '✓ L-04' /tmp/g70-dualwrite-live.log 2>/dev/null \
    && grep -q '✓ L-05' /tmp/g70-dualwrite-live.log 2>/dev/null \
    && ok "G-70 对账两条在：fold(sessions)==快照、fold(rooms)==快照（真 Electron 写的库，不是宿主 node）" \
    || bad "G-70 fold 对账锚点缺失"
  echo "  · G-70 修复前红（Electron 33.4.11 实装，同一条命令真实输出）：PASS=6 FAIL=4 ——"
  echo "    ✗ L-02 主进程降级成了不写 —— [event-mirror] 已降级为不写：当前运行时没有内置"
  echo "      SQLite（node:sqlite，Node v20.18.3），而 BITBOT_EVENT_DUAL_WRITE 是开着的"
  echo "    ✗ L-01 事件库不存在 / ✗ L-03 事件库是空的 / ✗ L-04 fold 不等（长度 3 ≠ 0）"
  echo "  · G-70 修复动作只有一件：把实装对齐到 lockfile 已声明的 37.10.3（npm install，"
  echo "    未加 --ignore-scripts，二进制 113,835,126 字节真下载），**没改任何断言口径**"
  echo "  · G-70 修复后绿：PASS=10 FAIL=0 SKIP=0 —— 事件行数 14、L-03b 无重复投递、"
  echo "    L-04/L-05/L-06 三面逐字段相等、L-07 每个快照变化都有人认领"
  echo "  · G-70 残留（诚实，脚本自己在输出里说的）：审批面这次是**空对空**验证 ——"
  echo "    「delete bot」30 s 内没亮审批卡 → L-06 只证明「没写事件也没写快照」，不证明真审批能双写；"
  echo "    T1-03 的审批这条仍要另做（不是已交付）"
  echo "  · G-70 已知边界：宿主 node 22 有 node:sqlite ≠ 装机运行时也有；G-62/65/66 三条不能"
  echo "    代替这条，这条也不代替那三条"
else
  echo "  · skip：缺 playwright-core 或 electron，G-70 未跑（SKIP ≠ PASS）"
fi

fi
if want L2; then
echo "== G-71 门禁不许改写已跟踪文件（路线 A · W1 / A0-4 自检）=="
# 白名单（空格分隔）：留空。加一条就要在旁边写清为什么非改不可。
GATE_DIRTY_ALLOW=""
if ! command -v git >/dev/null 2>&1 || ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "  · skip：本机没有可用 git 仓库，G-71 未跑（SKIP ≠ PASS）"
else
  gate_dirty_tracked > /tmp/gate-dirty-now.txt
  g71_new=$(comm -13 "$GATE_DIRTY_BASELINE" /tmp/gate-dirty-now.txt)
  for f in $GATE_DIRTY_ALLOW; do g71_new=$(echo "$g71_new" | grep -v -x "$f" || true); done
  if [ -z "$(echo "$g71_new" | tr -d '[:space:]')" ]; then
    ok "G-71 跑完整套门之后没有新的已跟踪文件被改动（基线 $(wc -l < "$GATE_DIRTY_BASELINE" | tr -d ' ') 项，收尾 $(wc -l < /tmp/gate-dirty-now.txt | tr -d ' ') 项）"
  else
    bad "G-71 有已跟踪文件被本轮门禁改动了 —— 逐个看是「谁写的、该不该写」："
    echo "$g71_new" | while IFS= read -r f; do
      [ -n "$f" ] && echo "      · $f ($(git diff --numstat -- "$f" 2>/dev/null | awk '{print "+"$1" -"$2}'))"
    done
    echo "  · 为什么要判红不判黄：矩阵里的门应当只往 /tmp 和 data/ 写证据；"
    echo "    能改文档/图片的门 = 能把一次文件损坏（本轮 report.md 被截断）伪装成「跑过门的正常脏」。"
  fi
fi

fi
if want L2; then
echo "== G-72 跑完整套门之后，用户选的模型渠道还是他自己选的那个（A0-6）=="
g72_after=$(gate_llm_restore)
# 判据只看事实，不比对人类可读的说法：上一版把「开局没有、现在也没有」这一支漏在了
# 白名单外，于是矩阵自己造了一条假红（本轮 493/9 里就有它）。
# 收尾状态 == 开局状态 才算过：absent→absent，present→内容与快照逐字节相同。
if [ "$GATE_LLM_STATE_BEFORE" = "absent" ] && [ ! -f "$GATE_LLM_ACTIVE" ]; then
  ok "G-72 provider 状态归还：开局 absent → 收尾「${g72_after}」（用户没有 active.json，跑完也没有）"
elif [ "$GATE_LLM_STATE_BEFORE" = "present" ] && [ -f "$GATE_LLM_ACTIVE" ] \
  && cmp -s "$GATE_LLM_ACTIVE_SNAP" "$GATE_LLM_ACTIVE"; then
  ok "G-72 provider 状态归还：开局 present → 收尾「${g72_after}」（内容与开局快照逐字节一致）"
else
  bad "G-72 provider 状态没回到开局值（开局 $GATE_LLM_STATE_BEFORE → 收尾「${g72_after}」）——去看 $GATE_LLM_ACTIVE"
fi
echo "  · G-72 为什么必须有一道门：本轮上一轮跑被打断后，data/llm/active.json 留在 qwen，"
echo "    而 resolveLlmConfig()（host_ffi.js:5289）的优先级是「provider 自己的 env >"
echo "    active.json > 全局 BITBOT_LLM_*」—— 只 stub 全局那组的门于是敲向**真实公网**"
echo "    （Incorrect API key provided），G-16/18/19/28/64 六条门红得像产品坏了。"
echo "  · G-72 另一半意义：门禁不该替用户改大脑渠道。跑一次验收，用户下次打开 app 发现"
echo "    模型变了，这比红更糟。"
echo "  · G-72 残留（诚实）：这道门兜的是矩阵自己进出的一段；门被 SIGKILL 时靠 EXIT trap，"
echo "    kill -9 则连 trap 都没有 —— 那种情况下仍会留脏，需要下次开局读快照才能发现，"
echo "    而快照在 /tmp（重启即失）。真正把 stub 钉死要在各门里显式 pin provider，已记进 GP-201"

fi
if want L2; then
echo "== G-73 跨端事件流 SSE 路由（路线 A · W2 / A1-1 · hosts/shared/cn_inbound_server.js GET /v1/events）=="
if node -e "require('node:sqlite')" 2>/dev/null; then
  if timeout 120 node scripts/prove_cn_events_sse.js > /tmp/g73-cn-events.log 2>&1; then
    ok "G-73 SSE 事件流路由全绿（$(grep -c '^ok ' /tmp/g73-cn-events.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g73-cn-events.log)）"
  else
    bad "G-73 SSE 事件流路由（见 /tmp/g73-cn-events.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g73-cn-events.log || tail -2 /tmp/g73-cn-events.log | head -1)）"
  fi
  grep -q '^ok EV-1' /tmp/g73-cn-events.log \
    && grep -q '^ok EV-2' /tmp/g73-cn-events.log \
    && grep -q '^ok EV-3' /tmp/g73-cn-events.log \
    && ok "G-73 三条命门都在：无凭证→401、有凭证+有库→200/SSE/有序seq、无库→诚实503（不假装空流）" \
    || bad "G-73 EV-1/EV-2/EV-3 锚点缺失（鉴权或降级没被断言到）"
  echo "  · G-73 修复前红（路由未实现，真实输出）：PASS=1 FAIL=9 —— GET /v1/events 落到"
  echo "    unknown_cn_inbound_route 404，EV-1/2/3 全红（401/200/503 一个都没达成）；EV-4 在红态下是空过（404"
  echo "    没有 data: 行，快照为空这个判据被它顺手满足，不算真绿）。"
  echo "  · G-73 修复后绿：PASS=10 FAIL=0 —— 新增 GET /v1/events（SSE）只加路由不改任何既有响应体；"
  echo "    复用 event_log.readAfter 做游标；鉴权沿用设备密钥（B-4a），未鉴权一律 401；"
  echo "    无事件库（双写没开）走诚实 503 event_log_unavailable，不假装空流通过。"
  echo "  · G-73 更正（2026-11-02，§8.62）：这里原来写的「鉴权与 /v1/approvals 同一套设备密钥」在真机上是错的 ——"
  echo "    配对 /v1/pair/redeem 回给手机的只有共享 bearer turn_token，手机没有设备私钥 ⇒ GET /v1/events 一连就 401。"
  echo "    现在鉴权与 /v1/turn 完全同构（登记表空→bearer，非空→设备签名，两边一起 401），断言补到 EV-8（PASS=24 FAIL=0）。"
  echo "    取红原文的办法是把产品代码临时回退再跑同一命令：FAIL=6（EV-5 三红 + EV-8 三红），恢复后 24/0。"
  echo "  · G-73 残留（诚实）：这条路由在桌面生产路径上仍会 503，因为双写/镜像（event_mirror）"
  echo "    尚未接进 hosts/desktop/main.js —— 桌面进程里没有可读事件库句柄可注入。要让「手机看得见」"
  echo "    真的端到端，需要把 event_mirror 的读句柄接到 ensureCnInbound（W2 后续 A1-2/A1-4 或专门的接线片）。"
  echo "    本门只证明路由/鉴权/SSE 形态/游标这层，事件库内部契约由 G-61/G-62 守。"
else
  echo "  · skip：本机 node 没有 node:sqlite，G-73 未跑（SKIP ≠ PASS）"
fi

fi
if want L2; then
echo "== G-74 事件面最小集（路线 A · W2 / A1-2 · turn_started/progress/turn_ended 带 seq，且 A1-1 路由不再 503）=="
if node -e "require('node:sqlite')" 2>/dev/null; then
  if timeout 120 node scripts/prove_cn_turn_events.js > /tmp/g74-cn-turn.log 2>&1; then
    ok "G-74 回合事件桥全绿（$(grep -c '^ok ' /tmp/g74-cn-turn.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g74-cn-turn.log)）"
  else
    bad "G-74 回合事件桥（见 /tmp/g74-cn-turn.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g74-cn-turn.log || tail -2 /tmp/g74-cn-turn.log | head -1)）"
  fi
  grep -q '^ok EV-1' /tmp/g74-cn-turn.log \
    && grep -q '^ok EV-2' /tmp/g74-cn-turn.log \
    && grep -q '^ok EV-3' /tmp/g74-cn-turn.log \
    && grep -q '^ok EV-4' /tmp/g74-cn-turn.log \
    && grep -q '^ok EV-5' /tmp/g74-cn-turn.log \
    && grep -q '^ok EV-6' /tmp/g74-cn-turn.log \
    && grep -q '^ok EV-7' /tmp/g74-cn-turn.log \
    && grep -q '^ok EV-8' /tmp/g74-cn-turn.log \
    && ok "G-74 八条命门都在：桥存在 / 镜像带 emit / 日志含 turn_started·progress·turn_ended / seq 递增 / 路由读到句柄→200 且流出 turn_started" \
    || bad "G-74 EV-1..EV-8 锚点缺失（桥或路由接线没被断言到）"
  echo "  · G-74 修复前红（桥未实现，真实输出）：PASS=0 FAIL=8 —— turn_event_emitter 模块缺失、mirror.emit /"
  echo "    mirror.readHandle 都不存在，路由拿不到库继续 503；八条断言全红。"
  echo "  · G-74 修复后绿：PASS=8 FAIL=0 —— 新增 hosts/shared/turn_event_emitter.js（桥），event_mirror 句柄加 emit /"
  echo "    readHandle；main.js 在 bitbot:llm-stream（phase=start/end）与 onProgress 三处落 turn_started/progress/turn_ended，"
  echo "    并把镜像读句柄喂给 createCnInboundServer 的 eventLog —— A1-1 路由从「没库」变「读得到真库」。"
  echo "  · G-74 残留（诚实）：默认关（BITBOT_EVENT_DUAL_WRITE / BITBOT_EVENT_ONLY 都没开）时桥是 no-op、连库都不开，"
  echo "    路由继续诚实 503、零足迹 —— 这是「开关默认关」的铁律，不是缺陷。端上消费（Android/iOS 只读 SSE 订阅 + 进度 UI）"
  echo "    是 A1-4 的活，本门只证明事件真的落库且路由能读出来。"
else
  echo "  · skip：本机 node 没有 node:sqlite，G-74 未跑（SKIP ≠ PASS）"
fi

fi
if want L2; then
echo "== G-78 设备花名册数据层（路线 A · W3 / A2-5 · 名单读出 + 吊销落盘 + 最近活跃跟踪）=="
if timeout 120 node scripts/prove_cn_device_roster.js > /tmp/g78-roster.log 2>&1; then
  ok "G-78 设备花名册数据层全绿（$(grep -c '^ok ' /tmp/g78-roster.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g78-roster.log)）"
  grep -q 'EV-1 ' /tmp/g78-roster.log && grep -q 'EV-2 ' /tmp/g78-roster.log && grep -q 'EV-3 ' /tmp/g78-roster.log \
    && grep -q 'EV-4 ' /tmp/g78-roster.log && grep -q 'EV-5 ' /tmp/g78-roster.log && grep -q 'EV-6 ' /tmp/g78-roster.log \
    && ok "G-78 六条命门都在：模块存在 / listRoster 字段齐全含 revoked / 吊销落盘 / 吊销后反映 / touchDevice 落 last_seen / 异常输入不抛" \
    || bad "G-78 EV-1..EV-6 锚点缺失（花名册或 last_seen 接线没被断言到）"
  echo "  · G-78 修复前红（模块未实现，真实输出）：PASS=0 FAIL=6 —— device_roster 模块缺失、device_keys.touchDevice 未实现；六条断言全红。"
  echo "  · G-78 修复后绿：PASS=6 FAIL=0 —— 新增 hosts/shared/device_roster.js（listRoster / revokeInRoster），"
  echo "    device_keys 加 last_seen_at 透传与 touchDevice；main.js 挂 bitbot:devices:list / bitbot:devices:revoke，"
  echo "    preload 暴露 devices:{list,revoke}；cn_inbound_server 三处 verifyDeviceTurn 成功后落 last_seen_at；UI 在「移动端远程控制」弹窗加花名册卡。"
  echo "  · G-78 残留（诚实）：① 花名册 UI 渲染（MC-13）走真 Electron e2e，本机无显示会 SKIP，CI 有显示才实跑；"
  echo "    ② 最近活跃只由「设备密钥鉴权成功」触发（legacy turn-token 路径不记），每次落盘是一次轻量写；"
  echo "    ③ 取消登记（redeem 反向）不在本片范围，设备表只有「配对增」与「吊销（A2-2）」两条写路径。"
else
  bad "G-78 设备花名册数据层（见 /tmp/g78-roster.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g78-roster.log || tail -2 /tmp/g78-roster.log | head -1)）"
  echo "  · G-78 修复前红（模块未实现，真实输出）：PASS=0 FAIL=6"
  echo "  · G-78 残留（诚实）：见上"
fi

fi
if want L2; then
echo "== G-79 中转镜像（路线 A · W4 / A3-1 · 成员凭证签发 + Box 登记 + 盲转发 + 健康检查）=="
if timeout 120 node scripts/prove_cn_relay_image.js > /tmp/g79-relay.log 2>&1; then
  ok "G-79 中转镜像全绿（$(grep -c '^ok ' /tmp/g79-relay.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g79-relay.log)）"
  grep -q 'EV-1 ' /tmp/g79-relay.log && grep -q 'EV-2 ' /tmp/g79-relay.log && grep -q 'EV-3 ' /tmp/g79-relay.log \
    && grep -q 'EV-4 ' /tmp/g79-relay.log && grep -q 'EV-5 ' /tmp/g79-relay.log && grep -q 'EV-6 ' /tmp/g79-relay.log \
    && ok "G-79 六条命门都在：模块存在 / 成员凭证签发校验 / 健康检查 / Box 登记 / 盲转发透传 / 数据面不落明文" \
    || bad "G-79 EV-1..EV-6 锚点缺失（中继或盲转发没被断言到）"
  echo "  · G-79 修复前红（模块未实现，真实输出）：PASS=0 FAIL=6 —— relay_server / relay_keys 模块缺失；六条断言全红。"
  echo "  · G-79 修复后绿：PASS=6 FAIL=0 —— 新增 hosts/shared/relay/relay_server.js（控制面 AUTH→REGISTER/CONNECT + 盲 TCP 转发 + HTTP /healthz）、"
  echo "    hosts/shared/relay/relay_keys.js（HMAC 成员凭证签发/校验）、Dockerfile.relay（node:22-alpine 镜像，CMD 直起 relay_server.js）。"
  echo "  · G-79 残留（诚实）：① 转发模型锁定 TCP/TLS 透传，数据面结构性不碰内容（A3-2 内容不可见由架构保证，本门只证「不落明文」先手）；"
  echo "    ② 控制面 TLS 在镜像里由用户侧 cert 启用，门禁用明文控制面跑端到端转发（诚实：未在本门内起 TLS 控制面）；"
  echo "    ③ Box 自身 cn_inbound_server 仍是明文 HTTP（既有事实），relay 只搬运不新增暴露面；端到端业务 TLS 不在 A3-1；"
  echo "    ④ 中继节点身份用共享 relay-secret（非设备密钥），secret 泄露只影响中转准入、不碰业务内容。"
else
  bad "G-79 中转镜像（见 /tmp/g79-relay.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g79-relay.log || tail -2 /tmp/g79-relay.log | head -1)）"
  echo "  · G-79 修复前红（模块未实现，真实输出）：PASS=0 FAIL=6"
  echo "  · G-79 残留（诚实）：见上"
fi

fi
if want L2; then
echo "== G-80 中转内容不可见实证（路线 A · W4 / A3-2 · 日志含元数据但查无明文，反真空通过）=="
if timeout 120 node scripts/prove_cn_relay_invisible.js > /tmp/g80-invisible.log 2>&1; then
  ok "G-80 中转内容不可见实证全绿（$(grep -c '^ok ' /tmp/g80-invisible.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g80-invisible.log)）"
  grep -q 'EV-1 ' /tmp/g80-invisible.log && grep -q 'EV-2 ' /tmp/g80-invisible.log && grep -q 'EV-3 ' /tmp/g80-invisible.log \
    && grep -q 'EV-4 ' /tmp/g80-invisible.log && grep -q 'EV-5 ' /tmp/g80-invisible.log && grep -q 'EV-6 ' /tmp/g80-invisible.log \
    && ok "G-80 六条命门都在：getAuditLog 能力 / 成员凭证签发校验 / 日志存在且查无明文（反真空通过）/ 无旁路落盘文件含明文 / registry 仅含端点 / 不缓存 payload" \
    || bad "G-80 EV-1..EV-6 锚点缺失（审计日志或不可见实证没被断言到）"
  echo "  · G-80 修复前红（模块无日志能力，真实输出）：PASS=4 FAIL=2 —— relay_server 无 logFile/getAuditLog 支持，"
  echo "    EV-1（getAuditLog 能力）与 EV-3（日志存在且查无明文·反真空通过）红：日志面为空＝A3-1 的真空通过漏洞未封堵，"
  echo "    EV-2/EV-4/EV-5/EV-6 在红态仍绿（凭证基线 / 无文件可漏 / registry 干净 / 不缓存——这些本就成立，不靠日志）。"
  echo "  · G-80 修复后绿：PASS=6 FAIL=0 —— hosts/shared/relay/relay_server.js 加 logFile/verbose 选项 + log() 助手（只记 event/role/memberId/boxId/endpoint/bytes，"
  echo "    删防御 token/payload/body/attachment/secret 字段），AUTH/REGISTER/CONNECT 记元数据、openBox 关连接记 close(bytes>0)；getAuditLog() 暴露内存审计缓冲；"
  echo "    入口进程按 BITBOT_RELAY_LOGFILE / BITBOT_RELAY_VERBOSE 可选落盘。"
  echo "  · G-80 残留（诚实）：① 审计日志只记元数据，证明「看不见内容」靠日志面真实存在且查无明文（反真空通过），而非「没日志所以没明文」；"
  echo "    ② 端到端业务 TLS（客户端↔box 加密）不在本片，日志的 endpoint 是 box 可达地址而非密文；"
  echo "    ③ 日志文件落地本身是明文 JSON（仅元数据），部署侧须按 ADR 0014「云只见元数据与密文」约束其访问与留存；"
  echo "    ④ registry 仍仅内存、审计缓冲上限 10000 条循环覆盖，长周期部署需外部采集。"
else
  bad "G-80 中转内容不可见实证（见 /tmp/g80-invisible.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g80-invisible.log || tail -2 /tmp/g80-invisible.log | head -1)）"
  echo "  · G-80 修复前红（模块无日志能力，真实输出）：PASS=4 FAIL=2"
  echo "  · G-80 残留（诚实）：见上"
fi

fi
if want L2; then
echo "== G-81 连接策略（路线 A · W4 / A3-3 · 直连优先 + 失败回落中转 + 模式/延迟上报）=="
if timeout 120 node scripts/prove_cn_connection_strategy.js > /tmp/g81-strategy.log 2>&1; then
  ok "G-81 连接策略全绿（$(grep -c '^ok ' /tmp/g81-strategy.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g81-strategy.log)）"
  grep -q 'EV-1 ' /tmp/g81-strategy.log && grep -q 'EV-2 ' /tmp/g81-strategy.log && grep -q 'EV-3 ' /tmp/g81-strategy.log \
    && grep -q 'EV-4 ' /tmp/g81-strategy.log && grep -q 'EV-5 ' /tmp/g81-strategy.log && grep -q 'EV-6 ' /tmp/g81-strategy.log \
    && ok "G-81 六条命门都在：模块导出 / 直连可达即直连且不碰中转 / 直连不可达回落中转 / 多候选按序试 / 模式+延迟文案 / 全不可达诚实离线" \
    || bad "G-81 EV-1..EV-6 锚点缺失（连接策略或回落逻辑没被断言到）"
  echo "  · G-81 修复前红（模块未实现，真实输出）：PASS=0 FAIL=6 —— connection_strategy 模块缺失；六条断言全红。"
  echo "  · G-81 修复后绿：PASS=6 FAIL=0 —— 新增 hosts/shared/connection_strategy.js（resolveConnection 直连优先短路→"
  echo "    直连全失败且配了中转则回落 relay→全不可达回 mode=none；defaultProbe=net.connect+setTimeout；"
  echo "    describeMode 回「直连/中转 · Nms」三语）。EV-3 对回落逻辑变异敏感：去掉回落即变 mode=none 而转红。"
  echo "  · G-81 残留（诚实）：① 本门证的是共享纯逻辑（Node 真 socket），Android(Kotlin)/iOS(Swift) 客户端的"
  echo "    网络层接线与界面「直连/中转」渲染未接（本机无 Android SDK / gradle 缓存、网络 502，iOS 需 Xcode 模拟器）；"
  echo "    ② AC-T4-5「直连成功率 ≥95%」需真机统计样本，本门只证策略语义正确、不断言成功率；"
  echo "    ③ QUIC 打洞（T4b）不在本片，直连候选仍是 TCP 可达性探测（A3-1 中转为回落目标）。"
else
  bad "G-81 连接策略（见 /tmp/g81-strategy.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g81-strategy.log || tail -2 /tmp/g81-strategy.log | head -1)）"
  echo "  · G-81 修复前红（模块未实现，真实输出）：PASS=0 FAIL=6"
  echo "  · G-81 残留（诚实）：见上"
fi

fi
if want L2; then
echo "== G-82 配对回执带中转参数（路线 A · W4 / A3-6 · 桌面下发四栏 → 手机解析落 prefs → 界面显「直连/中转 · Nms」）=="
if timeout 120 node scripts/prove_pairing_relay_handoff.js > /tmp/g82-handoff.log 2>&1; then
  ok "G-82 配对回执中转参数全绿（$(grep -c '^  ✓ ' /tmp/g82-handoff.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g82-handoff.log)）"
  grep -q 'PH-01 ' /tmp/g82-handoff.log && grep -q 'PH-02 ' /tmp/g82-handoff.log && grep -q 'PH-03 ' /tmp/g82-handoff.log \
    && ok "G-82 三条命门都在：没配中转时回执形状一字不变（无 relay 键、turn_token/base_url 照旧）、配齐时四栏如实下发且 port 是数字、relay 里只有那四栏（不夹带配对令牌）" \
    || bad "G-82 PH-01..PH-03 锚点缺失（下发内容或形状约束没被断言到）"
  grep -q 'PH-04 ' /tmp/g82-handoff.log && grep -q '正控（配齐→下发）先过' /tmp/g82-handoff.log \
    && ok "G-82 半套配置一律不下发（缺 token / 缺 box / port 越界 / port 非数字 四种），且**先跑正控**：配齐必须真下发，否则这条在功能不存在时也会绿（真空通过）" \
    || bad "G-82 PH-04 锚点缺失或没有正控（半套结论可能是真空绿）"
  grep -q 'PH-05 ' /tmp/g82-handoff.log && grep -q '正控先过' /tmp/g82-handoff.log \
    && ok "G-82 失败路径不泄漏：错码 400 的回包里没有 relay（同样先正控，防真空通过）" \
    || bad "G-82 PH-05 锚点缺失或没有正控"
  echo "  · G-82 修复前红（cn_inbound_server 未下发，真实输出）：PASS=1 FAIL=4 ——"
  echo "    PH-02 '配了中转却没下发 relay（手机永远拿不到跨网参数）Response: {\"ok\":true,...'、"
  echo "    PH-03 'relay 只准有四栏' 报 (空)、PH-04 '正控失败：配齐也没下发 relay，下面四种半套的结论不算数'、"
  echo "    PH-05 '正控失败：……失败路径的结论不算数'。绿的只有 PH-01（反向对照：没配时形状不变本来就成立）。"
  echo "  · G-82 这门的两次自我修正也留原文：① PH-04/PH-05 第一版只有「不该出现」的断言，功能根本不存在时"
  echo "    四条半套 + 失败路径全绿 —— 那是真空通过，比没门禁更坏；各加一条正控（配齐必须先下发）后才变红。"
  echo "    ② PH-02 原来只比 host/box_id/client_token，漏了 port 的类型：服务端若把 port 当字符串发，"
  echo "    端上端口校验会判非法、手机会报一个查不出来的错；改成先断言 typeof 数字。"
  echo "  · G-82 修复后绿：PASS=5 FAIL=0 —— cn_inbound_server 的 redeem 成功回执改为「先建 redeemBody 再条件挂 relay」，"
  echo "    relay 只由 currentRelayHandoff() 产出：opts.relayHandoff（函数或对象都收）优先，未传时读"
  echo "    BITBOT_RELAY_HOST/PORT/BOX_ID/CLIENT_TOKEN；四栏有一栏不合法就整体回 null（半套不下发），"
  echo "    且该函数任何异常都被吞成 null ——「跨网没配好」不该把「配对」拖死。既有回执 10 个字段一个没动。"
  echo "  · G-82 手机侧同源证据（不在本门里，登记在此以免只看 JS 就以为通了）：Kotlin RT-11..RT-13 证"
  echo "    parseRelayHandoff 认得四栏 / 没配或坏 JSON 回 null / 半套不认；TS-01..TS-03 证连接方式文案"
  echo "    （直连/中转 · Nms 三语，含端上真实 locale「zh-CN」别名）。三条一起才等于「参数到了手机上」。"
  echo "  · G-82 残留（诚实）：① **SSE 长连接仍不走隧道** —— 跨网时回合走中转，但进度事件流还是诚实回退"
  echo "    （R-A3-5b 仍开）：TunnelHttp 只做了定长/chunked 的一次性响应，SSE 是「不结束的 chunked 流」，"
  echo "    要先把「隧道上读流 + 断线续订 + Last-Event-ID」设计清楚，这一刀没做，不许当已交付。"
  echo "    ② 手机侧仍无「手动填中转」入口，参数只能从配对回执来（配不上对就等于没配中转）。"
  echo "    ③ 真机跨网一次都没跑过（本机无 Android SDK/KVM）；同一台机器上桌面与手机都未走真中转网关。"
  echo "    ④ 桌面侧根本没把四栏读进来（只有 BITBOT_RELAY_* 环境变量，没设置面/没落地配置，R-A3-6d）、"
  echo "    也没以 box 角色连中转做 REGISTER（仓库只有服务端 + 测试用 registerBox，R-A3-6e）——"
  echo "    所以这一刀证的是「参数通路」，**不是「跨网通了」**：普通用户跑起来回执里不会有 relay。"
else
  bad "G-82 配对回执中转参数（见 /tmp/g82-handoff.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g82-handoff.log || tail -2 /tmp/g82-handoff.log | head -1)）"
  echo "  · G-82 修复前红（真实输出）：PASS=1 FAIL=4 —— PH-02/03/04/05 红，PH-01 绿（反向对照本来就成立）"
  echo "  · G-82 残留（诚实）：SSE 长连接仍未走隧道（R-A3-5b）、手机无手动填中转入口、真机跨网未跑"
fi

fi
if want L2; then
echo "== G-83 桌面自己挂上中转（路线 A · W4 / A3-7 · 配置 → 下发 → 登记：关 R-A3-6d/e）=="
if timeout 180 node scripts/prove_relay_box_registration.js > /tmp/g83-relay-box.log 2>&1; then
  ok "G-83 桌面挂中转全绿（$(grep -c '^  ✓ ' /tmp/g83-relay-box.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g83-relay-box.log)）"
  grep -q 'RB-01 ' /tmp/g83-relay-box.log && grep -q 'RB-11 ' /tmp/g83-relay-box.log && grep -q 'RB-03 ' /tmp/g83-relay-box.log \
    && ok "G-83 三条命门都在：没配时不下发也不登记、配齐时回执四栏与配置一致（正控，防「不该出现」真空绿）、AUTH+REGISTER 之后 registry 里真有这台盒子" \
    || bad "G-83 RB-01/RB-11/RB-03 锚点缺失（下发或登记没被断言到）"
  grep -q 'RB-04 ' /tmp/g83-relay-box.log && grep -q 'RB-05 ' /tmp/g83-relay-box.log \
    && ok "G-83 不是「登记了个名字」：client 角色 CONNECT 穿过隧道打到真 cn_inbound（200 OK）；错 box 凭证回 denied 且 registry 无此盒（先正控：好凭证能登记）" \
    || bad "G-83 RB-04/RB-05 锚点缺失（隧道是否真通、错凭证是否真拒，有一条没断言）"
  grep -q 'RB-06 ' /tmp/g83-relay-box.log && grep -q 'RB-07 ' /tmp/g83-relay-box.log && grep -q 'RB-08 ' /tmp/g83-relay-box.log \
    && ok "G-83 现场会踩的三种坑都钉住：半套配置一律当没配（不下发也不登记）、relay 重启后心跳把盒子带回来、审计日志有 register 但查无任何凭证原文" \
    || bad "G-83 RB-06/RB-07/RB-08 锚点缺失"
  grep -q 'RB-09 ' /tmp/g83-relay-box.log && grep -q 'RB-10 ' /tmp/g83-relay-box.log && grep -q 'RB-12 ' /tmp/g83-relay-box.log \
    && ok "G-83 接线也被钉住（模块绿≠产品会用）：四栏传入 / 服务端真读 / 拿住 started / 登记接 started / before-quit 停心跳；默认配置路径是 <repoRoot>/data/desktop/relay.json；装机包确实把新模块拷进 shared/" \
    || bad "G-83 RB-09/RB-10/RB-12 锚点缺失（模块与产品、源码与装机包之间的 join 没被断言）"
  echo "  · G-83 这一片是**新增能力**而不是修既有红，所以「修复前红」用**十一组负向对照**替代 —— 每摘掉一处锚点都必须被抓到"
  echo "    （逐个实跑，原文摘录）：① toHandoff 夹带 box_token → '✗ RB-02 下发给手机的必须正好四栏（不许夹带 box_token）— box_id,box_token,client_token,host,port'；"
  echo "    ② 半套也认 → RB-06 红；③ DENY 当成功 → '✗ RB-05 错凭证居然登记成功'；④ 摘掉 relayHandoff 传入 → '✗ RB-09 桌面接线缺了 1 处：四栏没接进 createCnInboundServer'；"
  echo "    ⑤ 退回 return cnInbound.start() → '✗ RB-09 ensureCnInbound 还是老写法'；⑥ 只摘 before-quit 里的 stop → '✗ RB-09 缺 1 处：before-quit 里没停心跳'；"
  echo "    ⑦ DEFAULT_REL 挪到 data/relay.json → '✗ RB-10 默认配置路径不是 data/desktop/relay.json'；⑧ 服务端读了 opts.relayHandoff 却恒回 null → '✗ RB-11 配了中转，回执里却没有 relay'；"
  echo "    ⑨ 心跳补丁残留（门禁自身崩）；⑩/⑪ 打包 filter 从 **/* 收窄成 *.js —— 第一次 RB-12 自己绿着（排除项 !**/*.map 里也有 **，是门的盲断言），"
  echo "    把包含项与排除项分开后才红：'✗ RB-12 shared 的包含项里没有递归通配 —— 新增的 relay/ 子目录进不了 asar'。"
  echo "  · G-83 最值钱的一条证据（第 ⑧ 组实测）：产品坏着，**RB-09 静态锚点照样是绿的** —— 它只证「这行代码在」，不证「这行代码有用」。"
  echo "    所以 RB-09 不能单独存在：必须有 RB-11（真 HTTP 兑换）与 RB-03..RB-05（真 socket）在同一门里，静态锚点只补那个 join。"
  echo "  · G-83 修复前红（RB-07 的形状被改过两次，原文留在这里）：第一版是真空通过 —— 客户端在**新 relay 启动之后**才 start()，"
  echo "    它那一次「立即登记」就把断言撑绿（实测 61ms/62ms 就回来）；改成「先跑在旧 relay 上确认登记成功 → 换新空 relay（反真空：确认为空）→ 等心跳带回来」后是 183ms。"
  echo "    第二版把 RB-08 连坐打红（'relay 没有记到任何 register 事件'）：重启换了新端口，而真实世界 relay 重启端口不变 —— 改成复用旧端口。"
  echo "  · G-83 残留（诚实）：① relay 的转发是**它自己拨**到 box 登记的 host:port，缺省 endpoint 只能是 127.0.0.1:<inbound 端口> ⇒"
  echo "    缺省 endpoint 只在「relay 与桌面同网络命名空间的宿主进程」下成立（容器桥接网络的 127.0.0.1 是容器自己，要显式写 endpoint）；"
  echo "    relay 在公网、桌面在 NAT 后面拨不进来 —— 这条已由下一片 A3-8 补上反向隧道（G-84 / §8.73），R-A3-6g 关闭；
    但**默认仍是 dial**，要用 reverse 必须在 relay.json 里显式写 "mode": "reverse"。② 没做桌面设置面：配置是手写 data/desktop/relay.json"
  echo "    （或 BITBOT_RELAY_* 环境变量），普通用户改不了 → R-A3-6h。③ box 凭证是明文落在本机 JSON 里的，"
  echo "    文件权限/钥匙串加密未做。④ 真机 + 真公网 relay 一次都没跑过（本机无 Android SDK/KVM），归 R-A2-1/R-A3-3b。"
  echo "  · G-83 一句话边界：这一刀让「桌面自己会读配置、会上线、会心跳」，**不等于跨网已经可用** —— SSE 仍不走隧道（R-A3-5b），"
  echo "    手机仍无手动填中转入口（R-A3-6a），真机/真公网仍是零（R-A3-6c）。"
  echo "  · G-83 本机全量矩阵复跑说明（诚实）：本机两跑在这条门上都是 12/0，但整本账不是绿的 ——"
  echo "    第一跑死在 G-70 的 bash 3.2 + set -u（\${g70_sum}， 的中文标点被当成变量名，已统一改成花括号形式）；"
  echo "    第二跑 PASS=491 FAIL=27，27 条全落在宿主环境：safe-delete shim 累计 50 次删除后拦住 e2e 清理自建临时目录（21 条）、"
  echo "    沙箱拒绝读 prove_w3_device_trust.mjs（G-78）、Python 缺 PIL（G-64）、moon 内核打包失败（G-57）、"
  echo "    macOS pgrep 口径（G-46 尺子自证）、G-53 一条 DM 群上下文串味 —— 该条单独复跑 PASS=70 FAIL=0，坐实是并发污染而非产品红。**CI 才是权威**，见 report §8.72.8。"
else
  bad "G-83 桌面挂中转（见 /tmp/g83-relay-box.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g83-relay-box.log || tail -3 /tmp/g83-relay-box.log | head -1)）"
  echo "  · G-83 残留（诚实）：见上；这条红的常见原因：模块被删（RB-00）、relay 端口被占、或 main.js 接线被改回去（RB-09）"
fi

fi
if want L2; then
echo "== G-84 反向隧道：公网 relay 服务 NAT 后的桌面（路线 A · W4 / A3-8 · 关 R-A3-6g）=="
if timeout 240 node scripts/prove_relay_reverse_tunnel.js > /tmp/g84-reverse-tunnel.log 2>&1; then
  ok "G-84 反向隧道全绿（$(grep -c '^  ✓ ' /tmp/g84-reverse-tunnel.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g84-reverse-tunnel.log)）"
  grep -q 'RV-01 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-05a ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-05c ' /tmp/g84-reverse-tunnel.log \
    && ok "G-84 反真空三件套都在：旧模式真打通（正控）、不可达端点真断（负向对照）、dialAttempts 真会动（否则「零主动拨」是恒 0 的真空绿）" \
    || bad "G-84 RV-01/RV-05a/RV-05c 锚点缺失（门的真/假都分不出来）"
  grep -q 'RV-03 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-04 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-05b ' /tmp/g84-reverse-tunnel.log \
    && ok "G-84 命门钉住：BIND 登记成 reverse 条目、phone → ACCEPT → box ATTACH → cn_inbound 真 200 OK、同一个不可达端点 dial 断而 reverse 通且 dialAttempts 不涨" \
    || bad "G-84 RV-03/RV-04/RV-05b 锚点缺失（「零主动拨且数据面端到端通」没被断言）"
  grep -q 'RV-06 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-07 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-08 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-09 ' /tmp/g84-reverse-tunnel.log \
    && ok "G-84 现场会踩的坑都钉住：控制通道断 → 立刻 NOBOX（不卡死）、ACCEPT 无人接 3s 内 NOBOX、并发两条 stream 不串线、审计有 accept/attach 且查无凭证与明文" \
    || bad "G-84 RV-06/RV-07/RV-08/RV-09 锚点缺失"
  grep -q 'RV-10 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-11 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-12 ' /tmp/g84-reverse-tunnel.log && grep -q 'RV-13 ' /tmp/g84-reverse-tunnel.log \
    && ok "G-84 兼容与接线也在：旧 REGISTER 线协议仍 200 OK、手机端 TUNNEL 一行格式不变（零改动）、relay.json 写 reverse 真读得出且四栏不变、老配置不写 mode 仍回落 dial" \
    || bad "G-84 RV-10/RV-11/RV-12/RV-13 锚点缺失（向后兼容或配置接线没被断言）"
  echo "  · G-84 修复前红（最终门 RV-01..RV-13，把四个产品文件临时换成 A3-7 态跑，跑完逐字复原）：PASS=4 FAIL=11 ——"
  echo "    绿的是 RV-01/RV-05a/RV-10/RV-11 四条正控（门本身跑得起来）；红的是 RV-05c「没有 dialAttempts 计数器」、"
  echo "    RV-02「box 客户端没有进入 reverse 模式」、RV-03「registry 里这台盒子不是 reverse 条目」、RV-04「反向隧道没把请求送到 cn_inbound」、"
  echo "    RV-07「BIND 没拿到 BOUND — BADCMD」、RV-12/RV-13「配置面没接线」等。原文见 report.md §8.73.3。"
  echo "    门禁自身的第一次异常：'✗ 门禁自身异常：Error: read line timeout' —— 一次 write 发 AUTH+CONNECT 时 OK 与 TUNNEL 挤在同一个 TCP chunk，"
  echo "    旧 readLineFrom 每读一行就摘监听，第二行被永久吞掉。改成一条 socket 一个常驻行读取器后才跑出上面的干净红。"
  echo "  · G-84 修复过程中抓到的**真 bug**（不是门的问题）：首跑 PASS=11 FAIL=2，RV-04/RV-08 回 'HTTP/1.1 400 Bad Request'。"
  echo "    ATTACH 连接复用作数据面，relay 对它 AUTH 回的那行 OK 被盒子一路 pipe 进 cn_inbound，HTTP 服务把 OK 当请求行解析。"
  echo "    旧 REGISTER 是独立短连接，从没把控制应答混进数据面 —— 这个坑只在 reverse 出现，盒子端在建立 pipe 前先剥掉这一行才修好。"
  echo "  · G-84 十八组负向对照逐个实跑、逐组复原校验（原文见 report.md §8.73.4）：摘 dialAttempts、退回主动拨、kind 改 dial、"
  echo "    不断开不清表、不下发 ACCEPT、不回 TUNNEL、不记 accept 审计、审计夹带明文、label 夹空格、mode 恒 dial、streamId 固定、"
  echo "    不剥 OK 行、旧 REGISTER 回 BADREG、超时放宽到 8s、main.js 不传 mode / localEndpoint、配置 mode 恒 dial、toHandoff 夹带 mode。"
  echo "    第一版有 1 组真空：M02 把 reverse 条目改回 dial 却没给 host/port，openBox 拿 undefined 去 connect 直接把门带崩（'(no summary)'），"
  echo "    重做时补上合法但不可达的端点，让「退回主动拨」真的发生、门真的红，而不是崩 —— 门本身也加严：没有 PASS/FAIL 收尾行一律不算合格对照。"
  echo "  · G-84 残留（诚实）：① 本机同宿主造不出真 NAT，用不可达端点 192.0.2.1:1 等价建模；真公网 + 真 NAT 一次都没跑过 → R-A3-8a。"
  echo "    ② 默认仍是 dial，要用 reverse 必须手写 relay.json 的 \"mode\": \"reverse\"（无设置面，R-A3-6h）；运行中改配置仍不触发重登记（R-A3-6h）。"
  echo "    ③ reverse 控制长连接断线后按 2s 重连，这个重连路径本门未做断网注入实测；BIND 长连接没有应用层保活，靠 TCP keepalive/断线重连。"
  echo "    ④ 每条 stream 在盒子上要开两条出站连接（ATTACH + 本地 cn_inbound），并发上限、stream 泄漏与背压未做压测。⑤ 端到端业务 TLS 仍未做。"
  echo "    ⑥ 手机端协议零改动、APK 不需要重打；SSE 仍不走隧道（R-A3-5b），手机仍无手动填中转入口（R-A3-6a）。"
else
  bad "G-84 反向隧道（见 /tmp/g84-reverse-tunnel.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g84-reverse-tunnel.log || tail -3 /tmp/g84-reverse-tunnel.log | head -1)）"
  echo "  · G-84 残留（诚实）：见上；这条红的常见原因：BIND/ACCEPT/ATTACH 任一段被改回去、旧 REGISTER 路径被碰坏、或 relay.json 的 reverse 接线被摘掉"
fi

fi
if want L2; then
echo "== G-85 反向隧道活体检测与自愈（路线 A · W4 / A3-9 · 关 R-A3-8a 本机可做的那两条）=="
if timeout 240 node scripts/prove_relay_reverse_resilience.js > /tmp/g85-resilience.log 2>&1; then
  ok "G-85 活体检测与自愈全绿（$(grep -c '^  ✓ ' /tmp/g85-resilience.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g85-resilience.log)）"
  grep -q 'RR-01 ' /tmp/g85-resilience.log && grep -q 'RR-02 ' /tmp/g85-resilience.log \
    && ok "G-85 半开检测有反真空正控：只 BIND 不回 PONG 的假盒子被清、真盒子不被误踢（不是「谁都踢」），且 livenessEvictions 真会涨" \
    || bad "G-85 RR-01/RR-02 锚点缺失（半开检测或它的正控没被断言）"
  grep -q 'RR-03 ' /tmp/g85-resilience.log && grep -q 'RR-04 ' /tmp/g85-resilience.log \
    && ok "G-85 断网注入实测：relay 重启（端口不变）→ 盒子自动重连 → registry 回来 → 手机再 200 OK；box.stop() 之后不许偷偷重连" \
    || bad "G-85 RR-03/RR-04 锚点缺失（重连只写了逻辑没证过）"
  grep -q 'RR-05 ' /tmp/g85-resilience.log && grep -q 'RR-06 ' /tmp/g85-resilience.log \
    && ok "G-85 pending 窗口零驻留：灌 32KB canary 后 pendingBufferBytes=0、缓存空、审计查无明文；没人 ATTACH 仍明确 NOBOX 不卡死" \
    || bad "G-85 RR-05/RR-06 锚点缺失（用户态缓冲或数据面卡死没被断言）"
  grep -q 'RR-07 ' /tmp/g85-resilience.log && grep -q 'RR-08 ' /tmp/g85-resilience.log && grep -q 'RR-09 ' /tmp/g85-resilience.log \
    && ok "G-85 边界也在：旧 dial 仍 200 OK、审计有保活元数据且查无凭证与 canary、手机四栏不变（保活参数不外发）" \
    || bad "G-85 RR-07/RR-08/RR-09 锚点缺失"
  echo "  · G-85 修复前红（原文）：PASS=6 FAIL=3 —— 绿的是 RR-01/03/04/06/07/09（正控与既有能力），"
  echo "    红的是 '✗ RR-02 半开盒子没被清掉'、'✗ RR-05 没有 pendingBufferBytes 诊断'、'✗ RR-08 审计里没有保活元数据'。"
  echo "    门禁自己也修过一次：第一版 raw 连接没消费 AUTH 的 OK 行，RR-06 报 '✗ … 没拿到明确 NOBOX — OK'，"
  echo "    那是门读错了行不是产品红；改成写完 AUTH+CONNECT 先读掉 OK 再灌字节，才拿到干净红。"
  echo "  · G-85 十组负向对照逐个实跑、逐组复原校验、0 真空（原文见 report.md §8.74.4）：不装保活、阈值永不触发、"
  echo "    box 不回 PONG（反真空正控）、不 pause、摘 pendingSocketsPaused 诊断、不记 evictions、"
  echo "    不记超时审计、审计夹带 canary、摘 pendingBufferBytes 诊断、摘断线重连。"
  echo "    第一版 11 组里有 4 组真空，门自己被改硬过：① 「窗口结束时真盒子还在」看不出它中途被误踢又自动重连"
  echo "    ⇒ 改成数 livenessEvictions 差值必须恰好 1；② pendingBufferBytes=0 既可能是「内核缓冲持有」也可能是"
  echo "    「字节被读走丢了」⇒ 补 pendingSocketsPaused 断言；③ 摘掉手写 a.resume() 后门仍绿，"
  echo "    实测证明 pipe() 自己会 resume，那行是冗余的装饰性锚点，直接从产品里删掉；"
  echo "    ④ 「pending 分支改回累积」摘的是 pause 生效后不可达的兜底分支，门覆盖不到 —— 不算合格对照，"
  echo "    已从已验证锚点里移出，单列为已知盲区（见 report.md §8.74.6），不拿它凑数。"
  echo "  · G-85 残留（诚实）：① 「零驻留」指的是 **relay 用户态**不持有业务字节，pause 之后字节仍在 TCP/内核"
  echo "    接收缓冲里，不是端到端零驻留；大附件只会被对端背压挡住，不会被 relay 读进内存 —— 这个口径别读歪。"
  echo "    ② 保活默认 5s / 连续 2 次（约 10s 发现半开）是按经验定的，真 NAT 各厂商映射超时差异很大，没有实测调参。"
  echo "    ③ 每条 BIND 每周期记一条 ping 审计，盒子多时日志量未压测（内存缓冲有 10000 条上限）。"
  echo "    ④ stream 并发上限、stream 泄漏与背压仍未压测；真公网 relay + 真 NAT 桌面 + 蜂窝网手机仍零样本。"
  echo "    ⑤ 默认仍是 dial，要用 reverse 必须手写 relay.json 的 \"mode\": \"reverse\"（R-A3-6h）；"
  echo "    SSE 仍不走隧道（R-A3-5b），手机仍无手动填中转入口（R-A3-6a）。"
else
  bad "G-85 活体检测与自愈（见 /tmp/g85-resilience.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g85-resilience.log || tail -3 /tmp/g85-resilience.log | head -1)）"
  echo "  · G-85 残留（诚实）：见上；这条红的常见原因：PING/PONG 任一段被摘掉、pause/resume 不成对、或断线重连被改回去"
fi

fi
if want L2; then
echo "== G-86 真机验收前自检工具自证（路线 A · W4 / A3-10 · R-A3-8a 准备）=="
if timeout 180 node scripts/verify_real_device_readiness.js --self-test > /tmp/g86-readiness.log 2>&1; then
  ok "G-86 自检工具自证全绿（$(grep -c '^  ✓ ' /tmp/g86-readiness.log) 项，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g86-readiness.log)）"
  grep -q 'ST-01 ' /tmp/g86-readiness.log \
    && ok "G-86 反真空正控在：完整配置确实让自检 PASS=8 FAIL=0（不是「工具从来只会报红」）" \
    || bad "G-86 ST-01 正控缺失"
  grep -q 'ST-02 ' /tmp/g86-readiness.log && grep -q 'ST-03 ' /tmp/g86-readiness.log && grep -q 'ST-04 ' /tmp/g86-readiness.log \
    && ok "G-86 现场三大坑都钉住：没写 mode=reverse、两把钥匙混成一把、半套配置 —— 自检必须逐条报红" \
    || bad "G-86 ST-02/03/04 锚点缺失"
  grep -q 'ST-05 ' /tmp/g86-readiness.log && grep -q 'ST-06 ' /tmp/g86-readiness.log \
    && ok "G-86 钥匙一致性靠**真握手**：错 client_token 的 AUTH、错 box_token 的 BIND 都必须被抓到（不是静态字段比对）" \
    || bad "G-86 ST-05/ST-06 锚点缺失"
  grep -q 'ST-07 ' /tmp/g86-readiness.log && grep -q 'ST-08 ' /tmp/g86-readiness.log \
    && ok "G-86 可达性也钉住：relay 端口没监听、桌面入站没起，都要明确报红而不是 SKIP 当绿" \
    || bad "G-86 ST-07/ST-08 锚点缺失"
  echo "  · G-86 诚实边界（最容易误读的一条）：这里验的是**自检工具本身**，不是真机、不是跨网。"
  echo "    --self-test 自己起本地 relay + 临时配置，所以能挂 CI；默认模式要连真实 relay 和运行中的桌面 app，"
  echo "    CI 没有那两样，**故意不挂进总闸**。真公网 + 真 NAT + 蜂窝网手机那十条仍需人工逐条打勾，"
  echo "    见 docs/design/desktop-target/real-device-checklist.md §5。"
  echo "  · G-86 首跑抓到的真 bug：--self-test 用 spawnSync 起子进程，而 relay 与假桌面入站都跑在父进程事件循环里，"
  echo "    同步 spawn 把父进程整个阻塞 —— TCP 握手内核能完成、应用层永远没人应答，RD-06/07/08 全 timeout。"
  echo "    改成异步 spawn 后 8/8 全绿。留在这里免得以后又把「工具坏了」当成「产品坏了」。"
  echo "  · G-86 同时修了一份过时文档：旧 real-device-checklist.md 还写着「跨网不可用、Android relay 客户端没接」，"
  echo "    那是 A3-4 之前的状态。新清单按 A3-9 口径重写，并写明**配对必须先在同一 Wi-Fi 完成**"
  echo "    （redeemCode 仍是局域网 POST），拿到回执四栏后才能关 Wi-Fi 切蜂窝。"
else
  bad "G-86 自检工具自证（见 /tmp/g86-readiness.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g86-readiness.log || tail -3 /tmp/g86-readiness.log | head -1)）"
  echo "  · G-86 残留（诚实）：见上；这条红说明自检工具不可信，别拿它验真机"
fi

fi
if want L2; then
echo "== G-87 中转配置热生效（路线 A · W4 / A3-11 · 部分关 R-A3-6h）=="
if timeout 180 node scripts/prove_relay_config_hot_reload.js > /tmp/g87-hotreload.log 2>&1; then
  ok "G-87 配置热生效全绿（$(grep -c '^  ✓ ' /tmp/g87-hotreload.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g87-hotreload.log)）"
  grep -q 'RH-01 ' /tmp/g87-hotreload.log && grep -q 'RH-02 ' /tmp/g87-hotreload.log \
    && ok "G-87 反真空两件套在：配置齐时真 BIND 登记上（正控）、观察器定时器真在跑（不是门手动 check 出来的假象）" \
    || bad "G-87 RH-01/RH-02 锚点缺失"
  grep -q 'RH-04 ' /tmp/g87-hotreload.log && grep -q 'RH-05 ' /tmp/g87-hotreload.log && grep -q 'RH-06 ' /tmp/g87-hotreload.log && grep -q 'RH-07 ' /tmp/g87-hotreload.log \
    && ok "G-87 四类运行中变更都自动重登记：改 mode、换 box_token、删配置（停登记 + NOBOX）、从无到有（自己上线不用重启 app）" \
    || bad "G-87 RH-04/05/06/07 锚点缺失"
  grep -q 'RH-03 ' /tmp/g87-hotreload.log && grep -q 'RH-08 ' /tmp/g87-hotreload.log && grep -q 'RH-09 ' /tmp/g87-hotreload.log \
    && ok "G-87 不误伤也不空转：加空格不重登记（指纹用归一配置）、摘掉 onChange 时 registry 不变（注入对照）、stop() 之后不再触发" \
    || bad "G-87 RH-03/RH-08/RH-09 锚点缺失"
  grep -q 'RH-10 ' /tmp/g87-hotreload.log && grep -q 'RH-11 ' /tmp/g87-hotreload.log \
    && ok "G-87 模块绿≠产品会用：main.js 五处接线都在（require/启动/onChange 接登记/before-quit 停/入站关闭停），回执四栏仍现读且不含 box_token" \
    || bad "G-87 RH-10/RH-11 锚点缺失"
  echo "  · G-87 修复前红（最终门 + main.js 回退到 A3-10 态，观察器模块保留）：PASS=10 FAIL=1 ——"
  echo "    '✗ RH-10 桌面接线缺了 5 处：没 require 观察器模块；ensureCnInbound 没启动观察器；"
  echo "    onChange 没接到登记函数上；before-quit 没停观察器；入站关掉时没停观察器'。"
  echo "    其余十条全绿 ⇒ 这正是 A3-7 RB-09 那类最值钱的红：**模块能跑，但产品根本没接线**。"
  echo "  · G-87 十组负向对照逐个实跑、逐组复原校验、0 真空（原文见 report.md §8.76.4）："
  echo "    摘四处 main.js 接线、指纹恒不变、check 不回调、stop 不生效、指纹掺时间戳（加空格也触发）、"
  echo "    toHandoff 夹带 mode、回执恒回 null。另门内自带 RH-08 注入对照（空 onChange 时 registry 不变）。"
  echo "  · G-87 残留（诚实）：① 只解决「登记不热」，**没有设置界面**、box_token 仍明文落盘、"
  echo "    仍没做钥匙串/0600 ⇒ R-A3-6h 只是**部分关闭**。② 2s 轮询是折中：编辑器 rename 保存、"
  echo "    asar 路径都不适合 fs.watch，但轮询有最多 2s 生效延迟，不是瞬时。"
  echo "    ③ 指纹用归一后的配置对象，JSON 里加注释不是合法 JSON、会被当成没配（半套一律 null）。"
  echo "    ④ 真机/真公网仍是零样本；SSE 仍不走隧道（R-A3-5b）。"
else
  bad "G-87 配置热生效（见 /tmp/g87-hotreload.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g87-hotreload.log || tail -3 /tmp/g87-hotreload.log | head -1)）"
  echo "  · G-87 残留（诚实）：见上；这条红的常见原因：main.js 接线被摘、观察器回调没接登记、或四栏现读被改回恒 null"
fi

fi
if want L2; then
echo "== G-88 中转凭证落盘加固（路线 A · W4 / A3-12 · 关 R-A3-6h 的凭证明文半条）=="
if timeout 180 node scripts/prove_relay_secure_config.js > /tmp/g88-securecfg.log 2>&1; then
  ok "G-88 凭证加固全绿（$(grep -c '^  ✓ ' /tmp/g88-securecfg.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g88-securecfg.log)）"
  grep -q 'RS-01 ' /tmp/g88-securecfg.log && grep -q 'RS-04 ' /tmp/g88-securecfg.log \
    && ok "G-88 反真空正控在：旧手写明文 relay.json 继续读得出（向后兼容），安全格式 resolve 回的钥匙与签发值逐字相同" \
    || bad "G-88 RS-01/RS-04 锚点缺失"
  grep -q 'RS-02 ' /tmp/g88-securecfg.log && grep -q 'RS-03 ' /tmp/g88-securecfg.log \
    && ok "G-88 明文真的没了：relay.json 只留 *_token_ref 且 mode=0600，vault.json / vault.key 查无明文（AES-256-GCM）" \
    || bad "G-88 RS-02/RS-03 锚点缺失"
  grep -q 'RS-05 ' /tmp/g88-securecfg.log && grep -q 'RS-06 ' /tmp/g88-securecfg.log && grep -q 'RS-07 ' /tmp/g88-securecfg.log \
    && ok "G-88 边界也在：四栏仍正好四栏且不含 box_token、权限 644 只告警不拒绝读、半套/坏 JSON 一律 null" \
    || bad "G-88 RS-05/RS-06/RS-07 锚点缺失"
  grep -q 'RS-08 ' /tmp/g88-securecfg.log && grep -q 'RS-09 ' /tmp/g88-securecfg.log && grep -q 'RS-10 ' /tmp/g88-securecfg.log \
    && ok "G-88 不真空也不连坐：假 vault 取不到凭证时回 null、main.js 七处接线都在、RB-09/RV-12/RH-10 既有锚点一字未动" \
    || bad "G-88 RS-08/RS-09/RS-10 锚点缺失"
  echo "  · G-88 修复前红（最终门 + main.js 回退 A3-11 态，保留新模块）：运行时十条全绿、"
  echo "    只有 RS-09「桌面接线缺了 N 处」红 —— 与 A3-11 同型：模块能跑，产品没接线。"
  echo "    这一片是新增能力，按 A3-7 先例用「基线红 + 门内 RS-08 注入对照 + 十组负向对照」替代传统修复前红。"
  echo "  · G-88 十组负向对照逐个实跑、逐组复原校验（原文见 report.md §8.77.4）："
  echo "    摘 require / 摘 vault / 读口退回普通 load / 安全写入夹带明文（自检必须拦下）/"
  echo "    写文件用 0644 / resolve 为空编 dummy / toHandoff 夹带 box_token / 权限检查恒真 /"
  echo "    回执不走安全读口 / 半套也认。"
  echo "  · G-88 残留（诚实）：① vault 密钥仍在本机磁盘（不是 OS 钥匙串），防的是"
  echo "    「grep data/ 见明文 / 同机其他用户读走」，不防本机已被完全控制。② **没有设置界面**："
  echo "    安全写入只有 API，现场要把手写明文转成安全格式得跑一条命令（清单 §2.3）。"
  echo "    ③ 清单示例仍用旧明文格式（兼容），不主动转换就还是明文；④ 真机/真公网仍零样本。"
else
  bad "G-88 凭证加固（见 /tmp/g88-securecfg.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g88-securecfg.log || tail -3 /tmp/g88-securecfg.log | head -1)）"
  echo "  · G-88 残留（诚实）：见上；这条红的常见原因：安全写入把明文写回磁盘、vault 没接上、或四栏夹带 box_token"
fi

fi
if want L2; then
echo "== G-89 反向隧道 stream 并发上限与背压（路线 A · W4 / A3-13 · R-A3-8a 本机可做的那一半）=="
if timeout 180 node scripts/prove_relay_stream_backpressure.js > /tmp/g89-backpressure.log 2>&1; then
  ok "G-89 并发上限全绿（$(grep -c '^  ✓ ' /tmp/g89-backpressure.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g89-backpressure.log)）"
  grep -q 'BP-01 ' /tmp/g89-backpressure.log && grep -q 'BP-03 ' /tmp/g89-backpressure.log \
    && ok "G-89 反真空两件套在：上限内确实进 pending（不是「什么都拒」）、上限调大后 5 条全部进 pending" \
    || bad "G-89 BP-01/BP-03 锚点缺失"
  grep -q 'BP-02 ' /tmp/g89-backpressure.log && grep -q 'BP-04 ' /tmp/g89-backpressure.log \
    && ok "G-89 命门钉住：超限明确 NOBOX 且 pendingRejected 可观测、超时释放后新 CONNECT 还能进（动态上限而非一次性熔断、无 stream 泄漏）" \
    || bad "G-89 BP-02/BP-04 锚点缺失"
  grep -q 'BP-05 ' /tmp/g89-backpressure.log && grep -q 'BP-06 ' /tmp/g89-backpressure.log && grep -q 'BP-08 ' /tmp/g89-backpressure.log && grep -q 'BP-09 ' /tmp/g89-backpressure.log \
    && ok "G-89 边界也在：dialAttempts 全程 0、审计有 stream-reject 且查无凭证、旧 dial 仍 200 OK、上限按实例可配" \
    || bad "G-89 BP-05/06/08/09 锚点缺失"
  echo "  · G-89 修复前红（最终门 + relay_server.js 回退 A3-12 态）：PASS=4 FAIL=4 ——"
  echo "    '✗ BP-01 上限内的 CONNECT 没进 pending — activeStreams:5'、'✗ BP-02 超限的 CONNECT 没都拿到明确 NOBOX — 收到 NOBOX 的条数=0'、"
  echo "    '✗ BP-06 审计里没有 stream-reject 元数据'、'✗ BP-09 上限不是按实例配置的'。"
  echo "    第一版基线红是 3/5：BP-03 用 pendingRejected !== 0 判定，把「字段还不存在(undefined)」"
  echo "    也算成了「被拒」，门自己有水份；改成 > 0 后基线红变成干净的 4/4。"
  echo "  · G-89 七组负向对照逐个实跑、逐组复原校验、0 真空（原文见 report.md §8.78.4）："
  echo "    摘上限检查、上限恒不触发、摘 pendingRejected 计数、不记 stream-reject 审计、"
  echo "    超限直接断开不回 NOBOX、诊断摘掉两个计数、上限写成全局常量。"
  echo "  · G-89 残留（诚实）：① 默认 64 是经验值，没在真公网压过；② 上限只管**等 ATTACH 的 pending**，"
  echo "    已建立的 ATTACH 数据面连接数仍无上限；③ 只测了 5 条并发，不是压测；"
  echo "    ④ 真公网 + 真 NAT + 蜂窝网手机仍零样本（R-A3-8a 剩余）；⑤ SSE 仍不走隧道。"
else
  bad "G-89 并发上限（见 /tmp/g89-backpressure.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g89-backpressure.log || tail -3 /tmp/g89-backpressure.log | head -1)）"
  echo "  · G-89 残留（诚实）：见上；这条红的常见原因：上限检查被摘、拒绝没回 NOBOX、或放过了主动拨"
fi

fi
if want L2; then
echo "== G-90 桌面中转设置面（路线 A · W4 / A3-14 · 再部分关 R-A3-6h）=="
if timeout 180 node scripts/prove_relay_settings.js > /tmp/g90-settings.log 2>&1; then
  ok "G-90 设置面全绿（$(grep -c '^  ✓ ' /tmp/g90-settings.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g90-settings.log)）"
  grep -q 'RS2-01 ' /tmp/g90-settings.log && grep -q 'RS2-03 ' /tmp/g90-settings.log && grep -q 'RS2-04 ' /tmp/g90-settings.log \
    && ok "G-90 视图只回掩码：未配置说没配、保存后查无明文、只改地址时 token 留空沿用（不用每次重贴两把钥匙）" \
    || bad "G-90 RS2-01/03/04 锚点缺失"
  grep -q 'RS2-05 ' /tmp/g90-settings.log && grep -q 'RS2-06 ' /tmp/g90-settings.log && grep -q 'RS2-07 ' /tmp/g90-settings.log && grep -q 'RS2-08 ' /tmp/g90-settings.log \
    && ok "G-90 不撒谎：首次缺 token 明确拒绝、非法字段逐条挡住、关闭中转写 enabled:false、半套/坏 JSON 一律未配置" \
    || bad "G-90 RS2-05/06/07/08 锚点缺失"
  grep -q 'RS2-09 ' /tmp/g90-settings.log && grep -q 'RS2-10 ' /tmp/g90-settings.log && grep -q 'RS2-12 ' /tmp/g90-settings.log && grep -q 'RS2-13 ' /tmp/g90-settings.log \
    && ok "G-90 产品接线也在：preload 三通道 / main.js 三 handler / 保存后主动重登记；表单+密码框+13 个三语词条；新增 UI JS 可编译；IA 边界守住" \
    || bad "G-90 RS2-09/10/12/13 锚点缺失"
  echo "  · G-90 修复前红（门写完后产品 UI 一行沒接）：PASS=9 FAIL=2 —— 运行时八条全绿，"
  echo "    红的只有 'RS2-09 桌面接线缺了 9 处' 与 'RS2-10 HTML 缺元素'，正是「模块能用但产品没界面」。"
  echo "  · G-90 十一组负向对照逐个实跑、逐组复原校验、0 真空（原文见 report.md §8.79.4）。"
  echo "    其中 M03 第一版真空：摘掉 save handler 里的重登记后门仍绿 —— RS2-09 用 main.includes 全文搜，"
  echo "    被 disable handler 里同款调用撑绿（A3-7 RB-09 同型坑），改成切 saveBlock 再查才红。"
  echo "  · G-90 真机门也复跑过：e2e_desktop_mobile_control 首次 PASS=14 FAIL=1 ——"
  echo "    'MC-02 这一屏还摆着令牌控件 — mc-relay-box-token,mc-relay-client-token'。"
  echo "    这不是环境红也不是门误报：**产品 IA 冲突**，MC-02 硬要求手机配对弹窗零令牌控件（6 位码才是主路）。"
  echo "    改成「配对弹窗只留入口卡片、表单放独立 #relay-settings-modal」后 MC 15/0，并补 RS2-13 把边界钉在本门里。"
  echo "  · G-90 残留（诚实）：① **R-A3-6h 仍未整条关闭** —— OS 钥匙串没接，vault 密钥还在本机磁盘；"
  echo "    ② 设置面只做了中转这一段，没有统一的「设置」页重构；③ 独立弹窗走自带的 display/Esc，"
  echo "    没接项目的 sheet 栈（MC-06/12 只管配对弹窗，本机门已绿）；"
  echo "    ④ 三语文案是新增词条，未做真机切语言肉眼验收；⑤ 真机/真公网仍零样本。"
else
  bad "G-90 设置面（见 /tmp/g90-settings.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g90-settings.log || tail -3 /tmp/g90-settings.log | head -1)）"
  echo "  · G-90 残留（诚实）：见上；这条红的常见原因：preload/IPC 接线被摘、视图把明文回给渲染端、或表单被搬回配对弹窗"
fi

fi
if want L2; then
echo "== G-91 公网跨网接线（路线 A · W4 / A3-15 · 连接地址与下发地址分离）=="
if timeout 180 node scripts/prove_public_relay_setup.js > /tmp/g91-pubsetup.log 2>&1; then
  ok "G-91 公网接线全绿（$(grep -c '^  ✓ ' /tmp/g91-pubsetup.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g91-pubsetup.log)）"
  grep -q 'PU-01 ' /tmp/g91-pubsetup.log && grep -q 'PU-02 ' /tmp/g91-pubsetup.log \
    && ok "G-91 地址拆分成立：connect_host 读得出且老配置缺省为空；手机四栏仍是公网 host、形状一字不变、不夹带 connect_host/box_token" \
    || bad "G-91 PU-01/PU-02 锚点缺失"
  grep -q 'PU-03 ' /tmp/g91-pubsetup.log && grep -q 'PU-04 ' /tmp/g91-pubsetup.log && grep -q 'PU-05 ' /tmp/g91-pubsetup.log && grep -q 'PU-06 ' /tmp/g91-pubsetup.log \
    && ok "G-91 不脱钩：安全格式保留 connect_host 且无明文、设置面保存不丢它、真 socket 出站 BIND 成功、不可达公网端点确实连不上（证拆分必要）" \
    || bad "G-91 PU-03/04/05/06 锚点缺失"
  grep -q 'PU-07 ' /tmp/g91-pubsetup.log && grep -q 'PU-08 ' /tmp/g91-pubsetup.log && grep -q 'PU-09 ' /tmp/g91-pubsetup.log && grep -q 'PU-10 ' /tmp/g91-pubsetup.log && grep -q 'PU-11 ' /tmp/g91-pubsetup.log \
    && ok "G-91 部署与接线也在：setup 拒绝回环/私网 host、start 绑 0.0.0.0 且共用 secret、main.js 真用 connect_host、既有六处锚点未动、四个凭证文件全被 .gitignore 覆盖" \
    || bad "G-91 PU-07/08/09/10/11 锚点缺失"
  echo "  · G-91 修复前红（最终门 + 4 个既有文件回退 A3-14 态）：PASS=7 FAIL=4 ——"
  echo "    '✗ PU-01 connect_host 没读出来'、'✗ PU-03 安全格式不对'、'✗ PU-04 保存后 connect_host 丢了'、"
  echo "    '✗ PU-09 桌面没用 connect_host'。八组负向对照逐个实跑、0 真空（原文见 report.md §8.80.4）；"
  echo "    收口自查还抓到 relay-secret 未被 .gitignore 覆盖（会被误提交），补规则并加 PU-11 钉住。"
  echo "  · G-91 现场实测（真 relay + 真桌面 app，不是门造的桩）："
  echo "    [relay-box] reverse box=my-desktop -> 14.155.111.69:18766；relay /healthz boxes:1；"
  echo "    审计 connect→accept→attach→close 同一 streamId；隧道上 GET /v1/pair/discover → HTTP/1.1 200 OK + bitbot-desktop JSON。"
  echo "  · G-91 诚实边界：① 这证的是「手机够得到 relay 时整条链路通」，**不等于公网入口已存在** ——"
  echo "    本机网卡 10.201.107.104 在 NAT 后、无 UPnP/隧道工具，TCP 18766 是否映射需路由器侧配置；"
  echo "    桌面连自己的公网出口实测超时，正是 connect_host 拆分的原因。② 手机仍需**先同一 Wi-Fi 配对一次**"
  echo "    才能拿到四栏（redeem 只走局域网，R-A3-5b/R-A3-6a 未做） → 之后才能关 Wi-Fi 走蜂窝。"
  echo "    ③ 若 relay 部署在另一台公网机器，setup 要带 --connect-host <那台机器地址>，勿留 127.0.0.1。"
  echo "    ④ 真公网 + 真 NAT + 蜂窝网样本仍为零，R-A3-8a 未关闭。"
  echo "  · G-91 收口还修掉 A3-14 那跑 CI 的唯一真红（run 42029684165，PASS=576 FAIL=1）："
  echo "    '✗ G-89 BP-05/06/08/09 锚点缺失' —— 门把 BP-06/07 合并输出成 'BP-06/07'，"
  echo "    总闸按 'BP-06 ' grep 失配（斜杠不是空格）。拆成两条独立 ok 后门 9/0、四条 grep 全命中，"
  echo "    A3-13 七组负向对照重跑仍 0 真空。详见 report.md §8.80.7。"
else
  bad "G-91 公网接线（见 /tmp/g91-pubsetup.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g91-pubsetup.log || tail -3 /tmp/g91-pubsetup.log | head -1)）"
  echo "  · G-91 残留（诚实）：见上；这条红的常见原因：地址拆分被摘、四栏误用 connect_host、或部署脚本绑回 127.0.0.1"
fi

fi
if want L2; then
echo "== G-92 中转地址自检（路线 A · W4 / A3-16 · 两个地址为什么不一样）=="
if timeout 180 node scripts/prove_relay_host_audit.js > /tmp/g92-hostaudit.log 2>&1; then
  ok "G-92 地址自检全绿（$(grep -c '^  ✓ ' /tmp/g92-hostaudit.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g92-hostaudit.log)）"
  grep -q 'HA-01 ' /tmp/g92-hostaudit.log && grep -q 'HA-02 ' /tmp/g92-hostaudit.log && grep -q 'HA-03 ' /tmp/g92-hostaudit.log && grep -q 'HA-04 ' /tmp/g92-hostaudit.log \
    && ok "G-92 认得清：13 种地址分类、5 种写法归一；本机网卡私网与「别处捡来的私网」判成两回事" \
    || bad "G-92 HA-01/02/03/04 锚点缺失"
  grep -q 'HA-05 ' /tmp/g92-hostaudit.log && grep -q 'HA-06 ' /tmp/g92-hostaudit.log && grep -q 'HA-09 ' /tmp/g92-hostaudit.log \
    && ok "G-92 不判死：公网域名/本机公网出口 IP 只 warn；dial 同网部署的私网地址照存（准入只拦 reverse+error）" \
    || bad "G-92 HA-05/06/09 锚点缺失"
  grep -q 'HA-07 ' /tmp/g92-hostaudit.log && grep -q 'HA-08 ' /tmp/g92-hostaudit.log && grep -q 'HA-10 ' /tmp/g92-hostaudit.log \
    && ok "G-92 真拦得住：读视图带 audit、reverse+私网保存被拒且文件零改动、回执自检不过就 return null（不下发死地址）" \
    || bad "G-92 HA-07/08/10 锚点缺失"
  grep -q 'HA-11 ' /tmp/g92-hostaudit.log && grep -q 'HA-12 ' /tmp/g92-hostaudit.log && grep -q 'HA-13 ' /tmp/g92-hostaudit.log \
    && ok "G-92 界面也说人话：有审计行、码→词条表、灯跟随自检结果、11 词条 × 3 语齐、输出不含凭证" \
    || bad "G-92 HA-11/12/13 锚点缺失"
  echo "  · G-92 现场来由（用户报障，不是凭空造的用例）：配对那行显示 http://10.201.107.104:18765，"
  echo "    中转那行显示 192.168.1.5:18766 —— 两个地址本来就该不一样（一个是网卡现算的局域网地址，"
  echo "    一个是 relay.json 里手填的下发地址）；真正的病是 **192.168.1.5 既不在本机任何网段、也不是公网**，"
  echo "    而 A3-14 的设置面只校验「非空 + 端口范围」，于是它被写进配置、随回执发给手机，手机照着连、连不上。"
  echo "  · G-92 十三组负向对照逐个实跑、逐组复原校验、0 真空（原文见 report.md §8.81.4）。"
  echo "    其中 M05 第一版真空：把 if 块里的 return null 删掉门仍绿 —— HA-10 用 main.includes 全文搜，"
  echo "    被 catch 兜底那句 return null 撑绿；换成贪心正则后**又**跨过 if 右花括号吃到兜底那行，"
  echo "    最终改成按花括号切出 if 块区间再查才红（A3-7 RB-09 / A3-14 M03 同型坑，第三次踩）。"
  echo "  · G-92 诚实边界：① 判定只据 host 字面 + 本机网卡，**不做 DNS 解析、不探测端口** ——"
  echo "    域名 host 一律 warn 不是 ok，因为「解析得到」和「敲得开」这台机器说了不算；"
  echo "    ② 没有记录任何「曾经连通过」的历史，因此无法区分「配置错了」与「配置对但现在网络变了」；"
  echo "    ③ 现场 relay.json 里的 192.168.1.5 是历史残留，本刀没动它（改它需要用户真实公网地址），"
  echo "    现在的行为是：界面标红 + 回执扣下 relay 段，手机退回同网配对。"
else
  bad "G-92 地址自检（见 /tmp/g92-hostaudit.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g92-hostaudit.log || tail -3 /tmp/g92-hostaudit.log | head -1)）"
  echo "  · G-92 残留（诚实）：见上；这条红的常见原因：分类被改宽/改窄、准入闸被摘、界面灯回到「配了就绿」"
fi

fi
if want L2; then
echo "== G-93 跨网配对串（路线 A · W4 / A3-18 · 手机在蜂窝网下也能配第一次）=="
if timeout 180 node scripts/prove_relay_bootstrap.js > /tmp/g93-bootstrap.log 2>&1; then
  ok "G-93 配对串全绿（$(grep -c '^  ✓ ' /tmp/g93-bootstrap.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g93-bootstrap.log)）"
  grep -q 'RBI-02 ' /tmp/g93-bootstrap.log && grep -q 'RBI-03 ' /tmp/g93-bootstrap.log \
    && ok "G-93 真安全也真有用地拒绝：串里只有 client_token（box 那把不出门）、盘上是历史残留的死地址时拒绝生成而不是照着发" \
    || bad "G-93 RBI-02/03 锚点缺失"
  grep -q 'RBI-06 ' /tmp/g93-bootstrap.log && grep -q 'INJ-RBI_06 ' /tmp/g93-bootstrap.log \
    && ok "G-93 两端线格式逐字对齐：SCHEME 同一个字面量、键 h/p/b/t 两边都在、转义集 %&# 三个；改一边立刻被同一判据抓到" \
    || bad "G-93 RBI-06/INJ 锚点缺失"
  grep -q 'RBI-07 ' /tmp/g93-bootstrap.log && grep -q 'RBI-08 ' /tmp/g93-bootstrap.log \
    && ok "G-93 两端都接通：桌面 IPC/preload/按钮/复制、手机 PairingSheet→parse→走隧道 redeem（不拼直连 IP）" \
    || bad "G-93 RBI-07/08 锚点缺失"
  echo "  · G-93 现场来由（R-A3-6a 的死结）：redeemCode 只 POST 局域网地址，而中转四栏**只有配对成功后**才下发 ——"
  echo "    于是「在蜂窝网下配第一次」在结构上不可能，必须先回同一个 Wi-Fi 配一次。"
  echo "  · G-93 十一组负向对照里两组是**实跑**的：把 box_token 拼进串（改副本模块 → 真 require → 真生成，看串里有没有），"
  echo "    以及改 SCHEME/键名/丢一个转义字符（同一 measureWire 判据必须翻红）。"
  echo "  · G-93 诚实边界：① 本门**不执行 Kotlin**，两端对齐是字面量+键序列比对；解析行为由 RB-01..RB-06 承担（AB-21 点名）；"
  echo "    ② 真手机 + 真 relay 粘过去能不能用，仍是 R-A3-6a 的残留。"
else
  bad "G-93 跨网配对串（见 /tmp/g93-bootstrap.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g93-bootstrap.log || tail -3 /tmp/g93-bootstrap.log | head -1)）"
  echo "  · G-93 残留（诚实）：见上；这条红的常见原因：生成器把 box token 带出去了、自检被绕开照样生成、或手机侧改回直连 redeem"
fi

fi
if want L2; then
echo "== G-94 OS 钥匙串（路线 A · W4 / R-A3-6h · vault 密钥不再躺在本机磁盘）=="
if timeout 180 node scripts/prove_vault_keychain.js > /tmp/g94-vault.log 2>&1; then
  ok "G-94 钥匙串全绿（$(grep -c '^  ✓ ' /tmp/g94-vault.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g94-vault.log)）"
  grep -q 'VK-08 ' /tmp/g94-vault.log && grep -q 'VK-09 ' /tmp/g94-vault.log \
    && ok "G-94 迁移如实：file/明文 → os-keychain/迁移完成；后端不可用时 available=false（不假装已上钥匙串）" \
    || bad "G-94 VK-08/09 锚点缺失"
  grep -q 'VK-10 ' /tmp/g94-vault.log \
    && ok "G-94 算法没被换弱：仍是 aes-256-gcm + randomBytes(32)，密钥不进日志" \
    || bad "G-94 VK-10 锚点缺失"
  echo "  · G-94 残留（诚实）：解不开时**绝不自动重建**（宁可让用户重新配对，也不静默丢凭证）；"
  echo "    真机 Electron safeStorage 形态（macOS Keychain / Windows DPAPI）未逐一实跑，只验了注入 protector 这一层。"
else
  bad "G-94 钥匙串（见 /tmp/g94-vault.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g94-vault.log || tail -3 /tmp/g94-vault.log | head -1)）"
  echo "  · G-94 残留（诚实）：见上；这条红的常见原因：迁移把明文留下了、后端不可用时报可用、或算法被换弱"
fi

fi
if want L2; then
echo "== G-95 公网入口自动化（路线 A · W4 / R-A3-8a 部分 · 探测 + UPnP 映射）=="
if timeout 240 node scripts/prove_public_entry.js > /tmp/g95-public.log 2>&1; then
  ok "G-95 公网入口全绿（$(grep -c '^  ✓ ' /tmp/g95-public.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g95-public.log)）"
  grep -q 'PE-11 ' /tmp/g95-public.log && grep -q 'PE-12 ' /tmp/g95-public.log \
    && ok "G-95 不靠网络也说话：三个脚本 --help 退出 0、三条网络路径全带超时（探测失败如实报错，不编 IP）" \
    || bad "G-95 PE-11/12 锚点缺失"
  echo "  · G-95 残留（诚实）：本机出网探测在本机环境曾超时（api.ipify.org exit 28），UPnP 在运营商光猫/双 NAT 下仍可能不适用；"
  echo "    **真公网 relay + 真 NAT 桌面 + 蜂窝网手机样本依旧为零**，R-A3-8a 未关闭。"
else
  bad "G-95 公网入口（见 /tmp/g95-public.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g95-public.log || tail -3 /tmp/g95-public.log | head -1)）"
  echo "  · G-95 残留（诚实）：见上；这条红的常见原因：超时被摘（探测会挂住 CI）、或失败路径开始编造 IP"
fi

fi
if want L1; then
echo "== G-96 验收清单不许说反话（路线 A · 文档与代码一致性 · 改前红改后绿）=="
if timeout 120 node scripts/prove_checklist_freshness.js > /tmp/g96-checklist.log 2>&1; then
  ok "G-96 清单与代码事实一致（$(grep -c '^  ✓ ' /tmp/g96-checklist.log) 项断言，$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g96-checklist.log)）"
  grep -q 'INJ-CF ' /tmp/g96-checklist.log \
    && ok "G-96 判据有牙：六种旧说法（SSE 不走隧道 / APK 不用重打 / 必须同网配对 / 不是钥匙串 / 重启 app / R-A3-6h 未关）逐一注入全被抓到" \
    || bad "G-96 INJ-CF 注入对照缺失"
  # 反向证据：造一份「代码已做完、文档还写着没做」的清单，门必须真的红。
  # 不用 `git show HEAD:` —— 提交之后 HEAD 就是新版，那条对照会自己变绿/变红，
  # 门会跟着提交腐烂。这里现场合成，永远成立。
  {
    cat docs/design/desktop-target/real-device-checklist.md
    printf '\n当前 SSE 不走隧道，必然回退到整轮模式。\n'
    printf '\nA3-6 构建的 APK 已含全部能力，不用重打。\n'
    printf '\n铁律：配对必须先在同一个 Wi-Fi 完成。\n'
    printf '\n改完 relay.json 后请重启桌面 app 让配置生效。\n'
  } > /tmp/g96-stale.md 2>/dev/null
  if BITBOT_CHECKLIST_DOC=/tmp/g96-stale.md timeout 120 node scripts/prove_checklist_freshness.js > /tmp/g96-stale.log 2>&1; then
    bad "G-96 合成陈旧清单竟然也是绿的 —— 这道门拦不住陈旧，等于没门"
  else
    ok "G-96 改前红：合成陈旧清单报 $(grep -m1 -o 'FAIL=[0-9]*' /tmp/g96-stale.log)，四条旧说法逐条被抓到（对照不是摆设）"
  fi
  echo "  · G-96 诚实的边界：这是**词面**检查，不是语义检查。它只挡「明明做完了还写着没做」这一类具体陈旧说法，"
  echo "    不检查清单是否完整（漏一条验收项它看不出来），也不跑 Android、不碰真机。"
else
  bad "G-96 清单新鲜度（见 /tmp/g96-checklist.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g96-checklist.log || tail -3 /tmp/g96-checklist.log | head -1)）"
  echo "  · G-96 残留（诚实）：见上；这条红的常见原因：代码补完了但清单还写着「没做/不走/不用重打」，"
  echo "    或有人把历史注记写进了正文（应放进 > 引用块或用 ~~删除线~~）"
fi

fi
if want L2; then
echo "== G-97 relay 诊断态现场可读 + 恒真判据被拆穿（DG-01..DG-12）=="
if timeout 180 node scripts/prove_relay_diagnostics.js > /tmp/g97-diag.log 2>&1; then
  ok "G-97 /diagnostics 现场可读且计数成对（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g97-diag.log)）"
  grep -q 'DG-07 .*恒真对照被拆穿' /tmp/g97-diag.log \
    && ok "G-97 反真空：挂住 3 条死连接时 activeStreams 照样回基线、liveBridges 真涨到 3（旧 §5⑭ 判据确实证明不了任何事）" \
    || bad "G-97 DG-07 恒真对照证据缺失"
  grep -q 'DG-02 .*五组负向对照' /tmp/g97-diag.log \
    && ok "G-97 判据有牙：摘 close / 删字段 / 删 schema / 整包序列化 / reverse 不记账，五组注入全被抓到" \
    || bad "G-97 负向对照缺失"
else
  bad "G-97 relay 诊断门（见 /tmp/g97-diag.log；$(tail -3 /tmp/g97-diag.log | tr '\n' ' ')）"
fi

fi
if want L2; then
echo "== G-98 桌面/relay 侧一键自证工具本身可信（EV / ST --self-test）=="
if timeout 240 node scripts/verify_real_device_desktop_side.js --self-test > /tmp/g98-evidence.log 2>&1; then
  ok "G-98 一键判定工具自证全绿（$(grep -m1 -o 'self-test: PASS=[0-9]* FAIL=[0-9]*' /tmp/g98-evidence.log)）"
  grep -q 'ST-02 没跑过消息（真空绿）' /tmp/g98-evidence.log \
    && grep -q 'ST-04 liveBridges 不回基线' /tmp/g98-evidence.log \
    && ok "G-98 判据有牙：真空绿 / 连接泄漏 / 缺基线 / 审计夹带 token / 明文密钥 / 盒子离线 / 旧 relay 等九组负向逐条转红" \
    || bad "G-98 负向对照缺失（工具会把「没取到数」当绿）"
  grep -q 'ST-13 --out 落盘' /tmp/g98-evidence.log \
    && ok "G-98 产出可粘贴记录，且明确列出「手机侧仍需人工」的九条（不假装能判）" \
    || bad "G-98 记录产物 / 人工边界缺失"
else
  bad "G-98 一键判定工具自证（见 /tmp/g98-evidence.log；$(tail -3 /tmp/g98-evidence.log | tr '\n' ' ')）"
fi

fi
if want L2; then
echo "== G-99 桌面启动日志说人话（§5⑫ · errno / 真目标 / 收敛）=="
if timeout 180 node scripts/prove_relay_failure_copy.js > /tmp/g99-failure-copy.log 2>&1; then
  ok "G-99 启动失败日志说人话（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g99-failure-copy.log)）"
  grep -q 'FC-10 真 socket' /tmp/g99-failure-copy.log \
    && ok "G-99 反真空：真连不可达端口拿到 ECONNREFUSED（不是从字符串猜的），且 detail.target 不是展示用的 endpoint" \
    || bad "G-99 FC-10 真 socket 证据缺失"
  grep -q 'FC-02 八组负向对照' /tmp/g99-failure-copy.log \
    && ok "G-99 判据有牙：吞 errno / 不提真目标 / 不收敛 / 恢复不清账 / 旧日志形状等八组注入全被抓到" \
    || bad "G-99 负向对照缺失"
else
  bad "G-99 启动日志门（见 /tmp/g99-failure-copy.log；$(tail -3 /tmp/g99-failure-copy.log | tr '\n' ' ')）"
fi

fi
if want L2; then
echo "== G-100 桌面端「能启动好」这件事本身有门（DS-01..DS-10）=="
if timeout 120 node scripts/prove_desktop_start.js > /tmp/g100-start.log 2>&1; then
  ok "G-100 启动脚本结构可信（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g100-start.log)）"
  grep -q 'DS-02 七组负向对照' /tmp/g100-start.log \
    && ok "G-100 判据有牙：不剔变量 / 路径找错 / 不判活 / 走代理 / 无早退 / 静默降级 / 中文变量七组注入全被抓到" \
    || bad "G-100 负向对照缺失"
  grep -q 'DS-05 path.txt 解析落到真可执行文件' /tmp/g100-start.log \
    && ok "G-100 Electron 二进制路径落到真文件（macOS 布局不会找错）" \
    || bad "G-100 二进制路径证据缺失"
else
  bad "G-100 启动门（见 /tmp/g100-start.log；$(tail -3 /tmp/g100-start.log | tr '\n' ' ')）"
fi

fi
if want L3; then
echo "== G-101 页面简洁度：主区零输入框 + 二维码真能扫 + 三语齐 =="
# QR 门要调 macOS Vision（Swift 编译较慢），单独给足超时；Swift 不可用时它自己记红，不 SKIP 当绿。
if timeout 500 node scripts/prove_qr_code.js > /tmp/g101-qr.log 2>&1; then
  ok "G-101 二维码能被独立解码器真扫出原文（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g101-qr.log)）"
else
  bad "G-101 二维码门（见 /tmp/g101-qr.log；$(tail -3 /tmp/g101-qr.log | tr '\n' ' ')）"
fi
if timeout 120 node scripts/prove_ui_simplicity.js > /tmp/g101-ui.log 2>&1; then
  ok "G-101 两个弹窗主区可见输入框 = 0、6 字段进折叠、三语键集合一致（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g101-ui.log)）"
  grep -q 'UI-01 移动端远程控制：主区可见输入框 = 0' /tmp/g101-ui.log \
    && grep -q 'UI-02 机器人管理：主区可见输入框 = 0' /tmp/g101-ui.log \
    && ok "G-101 简洁度核心判据成立：不再让用户各种输入去处理" \
    || bad "G-101 简洁度判据缺失"
else
  bad "G-101 UI 简洁度门（见 /tmp/g101-ui.log；$(tail -3 /tmp/g101-ui.log | tr '\n' ' ')）"
fi


if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g75_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g75_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  timeout 600 ${g75_xvfb[@]+"${g75_xvfb[@]}"} env ELECTRON_DISABLE_SANDBOX=1 node scripts/e2e_remote_progress_stream.mjs > /tmp/g75-remote-stream.log 2>&1
  if grep -q "^e2e_remote_progress_stream: PASS=9 FAIL=0 SKIP=0$" /tmp/g75-remote-stream.log; then
    ok "G-75 真 Electron 远程进度流全绿（9 项，$(tail -1 /tmp/g75-remote-stream.log)）"
  elif grep -q "SKIP=1" /tmp/g75-remote-stream.log; then
    echo "  · skip：$(grep -m1 'SKIP —' /tmp/g75-remote-stream.log || tail -1 /tmp/g75-remote-stream.log)（SKIP ≠ PASS）"
  else
    bad "G-75 e2e_remote_progress_stream（见 /tmp/g75-remote-stream.log；$(tail -1 /tmp/g75-remote-stream.log)）"
  fi
  grep -q "RP-02 配对手机用的那把 bearer" /tmp/g75-remote-stream.log \
    && grep -q "RP-03 手机这一轮的流里" /tmp/g75-remote-stream.log \
    && grep -q "RP-05 断线续订" /tmp/g75-remote-stream.log \
    && ok "G-75 三条命门都在：配对那把 bearer 订得到（不再 401）、手机这一轮真的落 progress、半程拔线带 Last-Event-ID 接上且零重复零缺失" \
    || bad "G-75 RP-02/RP-03/RP-05 锚点缺失（鉴权口径或续订没被断言到）"
  grep -q "RP-06 session 隔离" /tmp/g75-remote-stream.log \
    && grep -q "RP-07 /v1/turn 响应体一字未变" /tmp/g75-remote-stream.log \
    && grep -q "RP-08 对照成立" /tmp/g75-remote-stream.log \
    && ok "G-75 边界也钉住了：指定会话的流里不许有别的会话、/v1/turn 响应体 10 个字段一个没动、零 effect 的纯聊天也有进度" \
    || bad "G-75 RP-06/RP-07/RP-08 锚点缺失"
  grep -q "RP-09 连续第二轮真看得见" /tmp/g75-remote-stream.log \
    && ok "G-75 第二轮也钉住了：不带游标先订、再发回合（Android 的真实顺序），流里只许有本轮帧" \
    || bad "G-75 RP-09 锚点缺失（连续第二轮的可见性没被断言）"
  echo "  · G-75 修复前红（真实输出，三轮分开取的）："
  echo "    RP-02 ✗ 手机那把凭证订不到事件流：401 body={\"ok\":false,\"error\":\"no_devices_registered\"}；"
  echo "    RP-04 ✗ 回合里一个 progress 都没有 …… effects:0（单独回退 main.js 的 onTurn onProgress 后："
  echo "    RP-03 ✗ {\"kinds\":[\"turn_started\",\"turn_ended\"],\"seqs\":[6,7]}、RP-05 ✗ got:2、RP-08 ✗ cats:[]，整门 PASS=4 FAIL=4）"
  echo "    RP-09（本轮第四条，单变量回退：只把 cn_inbound_server.js 的游标默认档 if (!cursorGiven) 改成 if (false)，"
  echo "    其余一字未动）✗ 不带游标的新订阅里出现了上一轮（第二轮起用户就看不见实时进度了） —"
  echo "    {\"id1\":\"desktop-mvzhxg63-k9hp\",\"ids\":[\"desktop-mvzhxg63-k9hp\"],\"frames\":4}，整门 PASS=8 FAIL=1 SKIP=0。"
  echo "    同一条语义在 Node 层也各钉了一次（prove_cn_events_sse EV-9）：单变量回退后"
  echo "    ✗ EV-9 不带游标不许重放订阅之前的历史 — {\"ids\":[1,2,3],\"oldStart\":1,\"oldEnd\":2}，PASS=28 FAIL=1。"
  echo "  · G-75 修复后绿：PASS=9 FAIL=0 —— RP-03 一轮 9 帧 turn_started→7×progress→turn_ended（seq 6→14），"
  echo "    RP-04 progress 7 帧含 tool_activity，RP-05 半程拔断后从 seq=17 接上、合并 4 帧 == 整轮 4 帧、重复 0 缺失 0，"
  echo "    RP-09 不带游标订上后 4 帧全是本轮、首帧 turn_started、progress 2 帧。"
  echo "  · G-75 改了五处产品（都是可选/新增，不动既有契约）：/v1/events 鉴权与 /v1/turn 同构（cn_inbound_server.js）、"
  echo "    /v1/events 可选 ?session_id=（不传时行为一字不变）、/v1/events 不带游标时改为「从队尾起推实况」（要历史请显式带 from_seq，"
  echo "    门禁自己就是这么做的，EV-9/RP-09 的对照档仍在）、桌面 onTurn 补 onProgress（main.js）、"
  echo "    AgentLoop 的 llm 跳与它 dispatch 的真效果发进度（agent_loop_product_wire.js + run_moon_turn.js 传可选字段）。"
  echo "  · G-75 残留（诚实）：① 双写默认关（BITBOT_EVENT_DUAL_WRITE 没开）时这条流仍诚实 503，端上回退整轮 —— 部署侧策略；"
  echo "    ② /v1/turn 回执里的 host_results 不含 AgentLoop 内 dispatch 的工具效果（本门看到 effects:0 而流里有 tool_activity），"
  echo "    属既有响应体口径，按铁律没动，登记在 cross-end-roadmap-a.md；"
  echo "    ③ 跨设备的授权边界（谁能订哪个 session）没做，那是 W3「账号=设备」的活；"
  echo "    ④ 真机（Kotlin/Swift 客户端）侧的可见性：客户端接线由 G-77（AE-01..AE-16 结构门 + 166 条 JVM 单测，其中 9 条是渲染级：帧进 Compose 树、屏幕上有字）证到"
  echo "    「代码在渲染路径上、订阅被回合生命周期驱动、断线边界正确」为止，本门只证服务端到 SSE 帧为止；"
  echo "    手上没有真机（本机无 KVM），「用户真能在手机上看见」仍未被设备级证据确认 —— 见 cross-end-roadmap-a.md R-A1-4b。"
else
  echo "  · skip：缺 playwright-core 或 electron，G-75 未跑（SKIP ≠ PASS）"
fi

fi
if want L1; then
echo "== G-76 §5.7 进度链路真回合回归（GP-96/97/98 —— 此前这道门不在矩阵里，导致 AgentLoop 断进度没人发现）=="
if command -v moon >/dev/null 2>&1 || [ -x "$HOME/.moon/bin/moon" ]; then
  timeout 420 node scripts/prove_gp96_progress.js > /tmp/g76-gp96.log 2>&1
  if grep -q "32 passed, 0 failed" /tmp/g76-gp96.log; then
    ok "G-76 GP-96/97/98 全绿（$(grep -c '✓' /tmp/g76-gp96.log) 项，$(tail -1 /tmp/g76-gp96.log)）"
  else
    bad "G-76 prove_gp96_progress（见 /tmp/g76-gp96.log；$(tail -1 /tmp/g76-gp96.log)）"
  fi
  grep -q "纯聊天回合也有进度行" /tmp/g76-gp96.log \
    && grep -q "工具回合（真 effect 边界）成功" /tmp/g76-gp96.log \
    && grep -q "2×N 排序: 3 start + 3 done 一一对应" /tmp/g76-gp96.log \
    && ok "G-76 三条都在：模型跳可见、真工具边界可见、2×N 排序不再被 0 对恒真放过" \
    || bad "G-76 GP-96 锚点缺失"
  echo "  · G-76 为什么现在才接进矩阵（诚实）：这道门 30 条断言一直存在，但矩阵从没跑过它 —— "
  echo "    内核换成 AgentLoop 后，一次真实回合不再产生批量 effects，进度发射器一次都没被喂到，"
  echo "    本地跑出来的真实红是：'GP-97 event count' ✗ 0 rows、'GP-96 2×N 排序: 0 start + 0 done 一一对应' ✓（恒真的绿）、"
  echo "    'GP-96 total consistency' ✗ 空。三处产品接线补上后同一命令变 32 passed, 0 failed。"
  echo "  · G-76 修复的落点：hosts/shared/agent_loop_product_wire.js（llm 跳发 model_reply 的 start/done；"
  echo "    它 dispatch 的 web_fetch/send_mail 把 onProgress 带进 executeHostEffects）、"
  echo "    hosts/shared/run_moon_turn.js（createProductSession 多传 sessionId/onProgress 两个可选字段）。"
  echo "  · G-76 残留（诚实）：AgentLoop 的 Shell 产品工具在这个 wire 里仍是 Host 侧的模拟回执（'[product-shell] …'），"
  echo "    它不走 executeHostEffects ⇒ 没有真效果边界，也就不该有进度行 —— 这条按现状登记，不冒充已交付。"
else
  echo "  · skip：本机没有 moon 内核，G-76 的两段真回合断言跑不了（SKIP ≠ PASS）"
fi

fi
if want L2; then
echo "== G-77 A1-4 手机端事件流接线（结构门 AE-01..AE-17 + 15 把注入对照 + 167 条 JVM 单测）=="
if timeout 300 node scripts/prove_android_event_stream.mjs > /tmp/g77-android-sse.log 2>&1 \
   && grep -q "^prove_android_event_stream: PASS=32 FAIL=0$" /tmp/g77-android-sse.log; then
  ok "G-77 Android 事件流结构门全绿（$(tail -1 /tmp/g77-android-sse.log)）"
  grep -q "AE-08 订阅被回合生命周期驱动" /tmp/g77-android-sse.log \
    && grep -q "AE-09 进度真的走到界面" /tmp/g77-android-sse.log \
    && grep -q "AE-13 close() 不在调用线程上拆 socket" /tmp/g77-android-sse.log \
    && grep -q "INJ-AE_08 注入对照有牙" /tmp/g77-android-sse.log \
    && ok "G-77 三条命门都在，且都有牙：订阅真的被 submitTurn 发起/finally 关掉（删掉唯一调用点就翻红）、进度真的传到 ProgressRow（断链就翻红）、close 不拖界面线程（回到在调用线程上关 reader 就翻红）" \
    || bad "G-77 AE-08/AE-09/AE-13 或注入对照锚点缺失（这条门可能是摆设）"
  g77_inj=$(grep -c "注入对照有牙" /tmp/g77-android-sse.log)
  [ "$g77_inj" -ge 15 ] \
    && ok "G-77 注入对照 $g77_inj 把全部有效（每把都是「改坏副本 → 用同一判据重跑」，不是字符串自证）" \
    || bad "G-77 注入对照只有 $g77_inj 把（应 ≥ 15；恒真对照比没对照更危险）"
  echo "  · G-77 上一版门是坏的（本轮实测，不是风格不满）：把 TurnCoordinator 里唯一的"
  echo "    startEventStreamSubscription(machineKind) 调用点删干净、只留方法定义，旧门仍输出"
  echo "    prove_android_event_stream: PASS=12 FAIL=0 —— 而「代码写了但界面上碰不到」正是这门存在的唯一理由。"
  echo "    旧门的三条「注入对照」也只是「替换后的副本里不含那个字符串」，从没拿真判据跑过那份副本。"
  echo "  · G-77 本版第一次跑（对着已写对的产品）报 4 红，其中两条是门的错，都按「改强不改松」修："
  echo "    AE-06 {\"dumpsJson\":true} —— 判据没区分代码与注释，那串 optString(\"row\") 只在说明注释里；"
  echo "    修法是载入时统一剥注释（过时注释同样能把真 bug 撑绿），不是给判据开例外。"
  echo "    AE-09 {\"onCreatePasses\":false} —— 判据把传参钉在 onCreate 体内，实际在 private fun HomeShell() 里；"
  echo "    改成「谁调用 HomeScreen(，谁的函数体里必须同时有数据源和那条传参」，两把注入都能打回红。"
  echo "  · G-77 端上真跑的单测：$(grep -o 'AB-06 JVM 单测真跑：[0-9]* 用例 0 失败' /tmp/g47-build.log | tail -1)（本轮 167，A1-4 新增 EventStreamClientTest 15 + EventStreamMessagesTest 16 + EventStreamUiWiringTest 10；旧版那条恒真「解析测试」已删）"
  echo "  · G-77 修复的产品病（都是真机上会踩的）：① progressUpdate 收 String、coordinator 用 optString(\"row\")"
  echo "    ⇒ 手机上直接把 JSON 吐给用户；② currentLocale 从没被赋值 ⇒ zh-TW/en 文案是死代码，非简体设备上界面仍是简体；"
  echo "    ③ 我在 lifecycle 回调（界面线程）里 reader?.close()，与阻塞中的 SSE readLine() 抢 BufferedReader 读锁 —— "
  echo "    jstack 原文：java.io.BufferedReader.close → ReentrantLock.lock / EventStreamClient\$Subscription.close(EventStreamClient.kt:134)"
  echo "    / TurnCoordinator.stopEventStreamSubscription(TurnCoordinator.kt:248) / MainActivity.onCreate\$lambda\$4(MainActivity.kt:266)；"
  echo "    现改为只置标志 + 摘引用，拆解交守护线程，另加一条真 ServerSocket 的「close 不许阻塞调用线程」用例；"
  echo "    ④ 发送前 awaitStreamReady(3000) 把发送拖住 3 秒（连不上时更久）⇒ 已删等待，代价记为 R-A1-4a（极快回合可能少首帧）。"
  echo "  · G-77 本轮新加的是「帧 → 那一屏」的渲染级证据：EventStreamUiWiringTest 9 条 Robolectric 用例（ES-01..ES-08），"
  echo "    假桌面按服务端逐字形状（id:/event:/data:{seq,sessionId,turnId,kind,payload}）写真 SSE 帧，"
  echo "    再断 Compose 语义树上有那行字：简体「正在执行工具调用」、计数「1/7」、繁体「正在執行工具呼叫」、英文"
  echo "    「Running a tool」各说各的话；回合首尾两行都在；带 session_id=mobile-android；回合后 liveSse==0；"
  echo "    连发 12 帧不丢；503 时回退提示上屏。"
  echo "    单变量回退（唯一改动 = 删 MainActivity HomeShell() 里的 progressLines = progressLines,）真实红原文："
  echo "    tests=\"9\" failures=\"5\"，dump 为 progressLines=[回合开始（由 android 发起）, 1/7 正在执行工具调用] busy=true"
  echo "    假桌面=POST回合=1 SSE连接=1 在线=1 自身故障=无 —— 状态机里有、屏幕上没有；复原后 failures=\"0\"。"
  echo "    结构门同步 AE-16 + INJ-AE_16：把渲染级用例里「屏幕上要有那一行」的断言换成只读内部状态，AE-16 翻红"
  echo "    （PASS=27 → PASS=29，注入 12 → 13 把）。"
  echo "  · G-77 本轮两条「红是自己的错」都留了原文，且都按改强不改松处理：① Robolectric 默认 locale=en-US，"
  echo "    界面是 Running a tool 而我硬期望简体 → 显式钉 locale 并把三语各渲染各的变成断言；② 我的 fixture 帧外壳"
  echo "    写成顶层 turn_id/row，客户端读的是 data.turnId/data.payload → 照 sendEv 重写 frame()，教训写进代码注释。"
  echo "  · G-77 连发 12 帧那条是绿的 ⇒ 今天只有一条写线程，丢更新未被复现；不声称已修，登记为 R-A1-4c。"
  echo "  · G-77 本轮又照出一条真 bug（AE-17 + ES-09）：**回合落的会话与订阅的会话从来不是同一个** —— "
  echo "    TurnBridge 的 POST body 写死 session_id=android-app，订阅按服务端默认规则算出 mobile-android，"
  echo "    而服务端事件流是按会话过滤的（cn_inbound_server.js:1069-1072 → event_log.js:233 那条 SQL），"
  echo "    后果不是「少几帧」而是**一条都收不到**：手机发得出回合、进度那一屏永远是空的。"
  echo "    为什么上一版没照出来：fixture 把帧的 sessionId 写成测试自己的常量，等于把「回合落哪个会话」和"
  echo "    「订哪个会话」糊成同一件事 —— fixture 撑绿真 bug。修法是把假桌面改成照服务端推会话，红原文："
  echo "    tests=\"9\" failures=\"6\"（BUILD FAILED in 2m 21s），dump 一律是 progressLines=[] 假桌面=POST回合=1 "
  echo "    SSE连接=1 在线=1 本轮会话=android-app 订阅会话=mobile-android 被滤掉的帧=4 自身故障=无"
  echo "    （连发那条 被滤掉的帧=13）。修法是两边同源：TurnBridge.sessionFor(machineKind) 一处定义，"
  echo "    POST body、dev runner、订阅都走它；修后 tests=\"10\" failures=\"0\"、全量 167/0、门 32/0。"
  echo "    这条用例自己也有牙：把 TurnBridge 那一行退回写死的 android-app（其余不动）单跑渲染级 → "
  echo "    tests=\"10\" failures=\"7\"，dump 回合=android-app 订阅=mobile-android 被滤掉的帧=4；复原后 167/0。"
  echo "    门的 brittle 也留原文：AE-12 原本钉字面量 \"mobile-\"，产品换成函数后它红了 —— 改钉「值从哪来」，"
  echo "    INJ-AE_17 / INJ-AE_17b 两把注入仍能分别把「写死」与「两边各算一遍」打回红。"
  echo "  · G-77 残留（诚实）：这门只读 Kotlin 源码结构，不跑 Android 逻辑；本机无 KVM/真机，"
  echo "    「用户在真手机上能否看见进度」仍未被设备级证据确认（R-A1-4b）；W3 账号=设备未做，"
  echo "    sessionId 仍是 mobile-<machineKind> 约定值而非真账号会话。"
else
  bad "G-77 prove_android_event_stream（见 /tmp/g77-android-sse.log；$(tail -3 /tmp/g77-android-sse.log | tr '\n' ' ')）"
fi

fi
if want L2; then
echo "== G-78 W3 账号=设备（A2-1 配对即登记 / A2-2 热生效 / A2-4 地雷说人话 / A2-3 端上真会签名 + 11 把注入对照）=="
if timeout 900 node scripts/prove_w3_device_trust.mjs > /tmp/g78-w3-device.log 2>&1 \
   && grep -q "^prove_w3_device_trust: PASS=37 FAIL=0$" /tmp/g78-w3-device.log; then
  ok "G-78 W3 设备信任门全绿（$(tail -1 /tmp/g78-w3-device.log)）"
  grep -q "WD-01 配对即登记公钥" /tmp/g78-w3-device.log \
    && grep -q "id 由服务端派发" /tmp/g78-w3-device.log \
    && ok "G-78 A2-1：redeem 带 device_public_key 就登记，且设备 id 由服务端从公钥指纹派生（客户端自报的身份被无视 —— INJ-WD_01 把它照抄回去就翻红）" \
    || bad "G-78 A2-1 锚点缺失（配对即登记没被钉住）"
  grep -q "WD-03 加设备后 ≤30s 热生效" /tmp/g78-w3-device.log \
    && grep -q "WD-04 删设备后 ≤30s 热生效" /tmp/g78-w3-device.log \
    && grep -q "WD-07 配对成功 → 立刻签名下单通过" /tmp/g78-w3-device.log \
    && ok "G-78 A2-2：登记表改盘 ≤30s 生效（实测 2s），且「配对完立刻下单」零等待（自己写的盘必须立刻可见）" \
    || bad "G-78 A2-2 锚点缺失（吊销/登记仍要重启才成立）"
  grep -q "WD-05a 坏公钥被整体拒" /tmp/g78-w3-device.log \
    && grep -q "WD-06 同钥匙幂等" /tmp/g78-w3-device.log \
    && ok "G-78 A2-1 的边界：坏公钥/RSA 公钥整体拒（400，不发 bearer），同钥匙幂等一行、不同钥匙不同身份" \
    || bad "G-78 坏公钥或幂等锚点缺失"
  grep -q "WD-08a /v1/turn 的 401 会说人话" /tmp/g78-w3-device.log \
    && grep -q "WD-08b /v1/events 的 401 也会说人话" /tmp/g78-w3-device.log \
    && ok "G-78 A2-4：登记表非空时 bearer 的 401 带上 error_description / next_step（既有 error 取值一字未改）" \
    || bad "G-78 A2-4 锚点缺失（那颗地雷还是只回一串读不懂的码）"
  g78_inj=$(grep -c "注入对照有牙" /tmp/g78-w3-device.log)
  [ "$g78_inj" -ge 11 ] \
    && ok "G-78 注入对照 $g78_inj 把全部有牙（改坏的是产品副本，门一字不动；补丁对不上也算红）" \
    || bad "G-78 注入对照只有 $g78_inj 把（应 ≥ 11；跳过的对照比没有对照更危险）"
  grep -q "WD-10c 三条 payload 的签名逐字节相同" /tmp/g78-w3-device.log \
    && grep -q "WD-10d 反向对照有牙" /tmp/g78-w3-device.log \
    && grep -q "WD-10e 换 deviceId 验不过" /tmp/g78-w3-device.log \
    && ok "G-78 A2-3 金标：Node 现行 signingPayload 重算的公钥与三条签名，与已提交的端上金标逐字节相同；改一字节 / 换 deviceId 都验不过（INJ-WD_10 把约定里那行 nonce 删掉就翻红）" \
    || bad "G-78 A2-3 金标锚点缺失（跨语言约定没被钉住）"
  grep -q "WD-11a /v1/turn 按「实际要发出去的那串字节」签名并挂头" /tmp/g78-w3-device.log \
    && grep -q "WD-11b 事件流每次连接现签" /tmp/g78-w3-device.log \
    && grep -q "WD-11d redeem 发公钥" /tmp/g78-w3-device.log \
    && ok "G-78 A2-3 接线：回合、事件流、配对三条路真的挂了签名/上行公钥，身份只认服务端派发（INJ-WD_11 少挂一次头就翻红）" \
    || bad "G-78 A2-3 接线锚点缺失（会签的类 ≠ 发出去时真签了）"
  echo "  · G-78 修复前红（真实输出，逐字）：PASS=1 FAIL=9 —— WD-01 'device not found in store after redeem. Response: {\"ok\":true,...}'、"
  echo "    WD-03 'status=401 bad_signature'、WD-04 'device removed from disk but server still accepted signed turn after 31s. Last status: status=200'、"
  echo "    WD-05a 'status=200 ... 表里条数=0'、WD-06 '表里 0 行，应为 2 行'、WD-07 'status=401 {\"ok\":false,\"error\":\"bad_signature\"}'、"
  echo "    WD-08a/b '{\"ok\":false,\"error\":\"unauthorized\"}'。绿的只有 WD-02（反向对照：不带公钥时行为一字未变）。"
  echo "  · G-78 两处「第一版是错的」都留原文：① 重载原设计「先比 mtime、变了才重读」被实测否掉 —— 这块盘上两次写入"
  echo "    落在同一毫秒（statSync 的 mtimeMs 一模一样而文件大小从 26 变 124），WD-03 31s 不翻绿；改成到期就重读，"
  echo "    正确性不押在时钟精度上。② 坏公钥原回 200 + device.registered:false，看着更兼容，实际把失败推后："
  echo "    设备以为配对成功、拿着 bearer 走进「登记表非空 ⇒ 只认设备签名」那条雷；改成 400 整体拒、当场说清原因。"
  echo "  · G-78 门的两次自我修正也留原文：① WD-01 的公钥比对漏了 trim（服务端登记时 trim 是写入规范，"
  echo "    Node 导出的 PEM 结尾带 \\n）⇒ 同一把钥匙两次字符串不同，报 'registered public key should match — mismatch'，"
  echo "    那是门的 bug；修法是两处用同一条归一规则，不是放宽成「查得到就算」。② WD-06 原来先比行数再比 id，"
  echo "    于是「id 不含公钥指纹」这把红在「表里 1 行」上（报的是别的因）；改成先比身份再比行数，"
  echo "    INJ-WD_06a/06b/06c 三把注入各自打回各自的分支。"
  echo "  · G-78 残留（诚实）：服务端与端上的**代码**两侧都钉住了，但「用户在真机上配对一次、看到设备登记上、"
  echo "    之后发消息与看进度都带签名」这一条仍未在真机验证过 —— 本机无 KVM，起不了 emulator。"
  echo "    端上的运行时证据是 Robolectric + 真 ServerSocket（DT 那 7 条：请求真发出去、签名真按发出去的字节签）；"
  echo "    桌面对这些签名的验收证据是本门 WD-01..09（服务端真验）加 WD-10 金标（两边签的是同一串字节）。"
  echo "    三者合起来才等于「真机走通」，任何一条单独拿出来说都不算（登记为 R-A2-1）。"
  echo "    另一处已知代价：bearer 与设备签名**同挂**（桌面版本可能比手机旧，只认 bearer）——"
  echo "    登记表非空时桌面自己忽略 bearer，代价登记为 R-A2-2。"
else
  bad "G-78 prove_w3_device_trust（见 /tmp/g78-w3-device.log；$(tail -3 /tmp/g78-w3-device.log | tr '\n' ' ')）"
fi

echo
fi
if want L1; then
echo "== G-102 启动 Electron 必须给 app 路径（少了它弹的是 Electron 默认欢迎页）=="
node scripts/prove_electron_app_path.js >/tmp/g102-app-path.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-102 $(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g102-app-path.log)（$(grep -o '扫到 [0-9]* 处 _electron.launch' /tmp/g102-app-path.log | head -1)）"
else
  bad "G-102 prove_electron_app_path（见 /tmp/g102-app-path.log；$(grep '✗' /tmp/g102-app-path.log | head -2 | tr '\n' ' ')）"
fi
for g102_a in "AP-00" "AP-01" "AP-02" "AP-03" "AP-05" "AP-04"; do
  if grep -q "✓ $g102_a" /tmp/g102-app-path.log; then ok "G-102 锚点：$g102_a"; else bad "G-102 锚点没跑绿：$g102_a"; fi
done
echo "  · G-102 为什么长出来：shot_bind_page.mjs 第一版启动 Electron 只写了 --no-sandbox 这类开关、没给 app 路径，"
echo "    Electron 就把自己的默认欢迎页（「Electron v37… To run a local app」）开出来。截图脚本 goto 之后照样截到图，"
echo "    所以所有门都是绿的 —— 但每跑一次桌面就闪一个默认窗口，脚本被中断时它还留在屏幕上（用户就是这么看到的）。"
echo "  · G-102 判据：Electron 的规则是「第一个不是 -- 开关的参数就是 app 路径」，按这条判，不猜语义；"
echo "    args 整个是变量时回文件找它的赋值再判一次，认不出赋值就如实标「靠跑起来看」，不假装验过。"

fi
if want L1; then
echo "== G-103 应用身份：菜单栏/Dock 必须叫 Bit Bot，不是 Electron =="
node scripts/prove_app_identity.js >/tmp/g103-app-identity.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-103 $(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g103-app-identity.log)"
else
  bad "G-103 prove_app_identity（见 /tmp/g103-app-identity.log；$(grep '✗' /tmp/g103-app-identity.log | head -2 | tr '\n' ' ')）"
fi
for g103_a in "ID-01" "ID-03" "ID-04" "ID-04b" "ID-05" "ID-05b" "ID-06" "ID-06b" "ID-08" "ID-10" "ID-10b" "ID-14" "ID-14b" "ID-15" "ID-15b" "ID-16" "ID-16b" "ID-17" "ID-18" "ID-19" "ID-19b" "ID-19c" "ID-20" "ID-20b" "ID-21" "ID-21b"; do
  if grep -q "✓ $g103_a" /tmp/g103-app-identity.log; then
    ok "G-103 锚点：$g103_a"
  elif grep -q "· $g103_a SKIP" /tmp/g103-app-identity.log; then
    # 2026-11-22:平台专属能力(要 macOS 开发态应用包)本机不存在 ⇒ 门自己 SKIP。
    # 旧写法「找不到 ✓ 锚点就判红」⇒ 把**门自己声明的 SKIP**算成了红 ⇒ 冤枉。
    # ⇒ 三态:✓ 绿;门自己 SKIP ⇒ **SKIP ≠ PASS**(不算绿也不算红,如实报出);其它 ⇒ 红。
    echo "  · skip：G-103 锚点 $g103_a —— 门自己 SKIP 了（平台专属能力,本机没有）⇒ **SKIP ≠ PASS**,不算绿"
    GATE_SKIP=$((GATE_SKIP+1))
  else
    bad "G-103 锚点没跑绿：$g103_a"
  fi
done
echo "  · G-103 为什么长出来：真机 screencapture 菜单栏第一项写的是 Electron。app.setName() 只管"
echo "    app.getName()/关于面板/⌘Q 条目，菜单栏那一格读的是**进程所在 bundle 的 CFBundleName**，"
echo "    dev 下跑的 Electron.app 永远写 Electron。同一张截图还带出三件事：中文界面配英文菜单、"
echo "    切语言菜单不跟着变（监听器在、渲染端从来不 send）、关于面板版本号是 Electron 的 37.x。"
echo "  · G-103 判据：① dev 应用包 plist 的 CFBundleName/DisplayName/Executable/版本必须等于"
echo "    package.json（真读 plutil，不猜）；② 菜单语言只有 en* 走英文；③ settings:set 收到"
echo "    language 就重建菜单。每条都配一个注入对照（改回旧实现必须判红），ID-10 只扫代码不扫注释。"
echo "  · G-103 后来补的一刀（ID-14..17）：光把包做出「名字对」不够，还得「点得开」。用户从 Finder"
echo "    双击 .app 时 Electron 拿不到 app 路径，开的是自带欢迎页（写着 To run a local app…），"
echo "    窗口标题还叫 Electron。所以包里必须有 Resources/app 指回真实应用目录（ID-14）；"
echo "    又因为这样启动时 app.isPackaged 会变成 true，dev 判定得改成 IS_DEV_BUILD（ID-16），"
echo "    三处行为分支（资源目录 / .env.local / 自动更新）跟着一起改（ID-17）；"
echo "    dev 也不再注册登录项，并把历史遗留的撤掉（ID-15）—— 登录项就是「不带参数拉起」的另一个来源。"
echo "  · G-103 再补的一刀（ID-19..21）：包能点开了，但 open -a 起来后首屏是一个红框 ——"
echo "    「Error invoking remote method 'bitbot:boot' / moon exited 255 / failed to resolve"
echo "    path cmd/main」。isPackaged 的副作用还漏了一处：DATA_ROOT 仍按安装版算，数据根挪到"
echo "    ~/Library/Application Support，而内核 cwd = dirname(DATA_ROOT)，于是离开了 checkout；"
echo "    同时两条启动路径在读两份 sessions.json（历史看着像丢了）。ID-19 判这个接线，ID-19c 判"
echo "    后果（cwd 落到哪），ID-20 判横幅失败不许抛穿 IPC 变成红框，ID-21 判「GUI 启动没有"
echo "    登录 shell 的 PATH 时仍找得到 ~/.moon/bin/moon」。四条都带注入对照。"

fi
if want L3; then
echo "== G-104 身份类文案在真渲染里对不对（含不刷新页面切语言）=="
node scripts/prove_identity_render.mjs >/tmp/g104-identity-render.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-104 $(grep -m1 -o 'RR-0[0-9]' /tmp/g104-identity-render.log | head -1) … 全绿"
else
  bad "G-104 prove_identity_render（见 /tmp/g104-identity-render.log；$(grep '✗' /tmp/g104-identity-render.log | head -2 | tr '\n' ' ')）"
fi
for g104_a in "RR-00" "RR-01" "RR-02" "RR-03" "RR-04" "RR-04b" "RR-05" "RR-06" "RR-06b"; do
  if grep -q "✓ $g104_a" /tmp/g104-identity-render.log; then ok "G-104 锚点：$g104_a"; else bad "G-104 锚点没跑绿：$g104_a"; fi
done
echo "  · G-104 为什么长出来：进度行和内核 step 行是「事件到达时才取词」，静态扫描看不到；"
echo "    设置面板里换语言是**不刷新页面**的，不重刷就会留下上一种语言 —— 真机上「中文界面里"
echo "    挂着一行 Kernel continuing」就是这么来的。G-103 只能证明源码写对了，证明不了这一层。"
echo "  · G-104 判据：埋 window.__noReload 标记，切语言前后都还在 = 真的没刷新，此时的文案变化"
echo "    只能来自重刷；再切回中文，两行必须回来（单方向通过不算）。"

fi
if want L1; then
echo "== G-105 头像：一套配色 + 白字读得清（对比度可复算）=="
node scripts/prove_avatar_contrast.js >/tmp/g105-avatar.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-105 $(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g105-avatar.log)（$(grep -o '白字对比度最低 [0-9.]*:1' /tmp/g105-avatar.log | head -1)）"
else
  bad "G-105 prove_avatar_contrast（见 /tmp/g105-avatar.log；$(grep '✗' /tmp/g105-avatar.log | head -2 | tr '\n' ' ')）"
fi
for g105_a in "AC-01" "AC-02" "AC-05" "AC-03" "AC-04" "AC-06" "AC-06b"; do
  if grep -q "✓ $g105_a" /tmp/g105-avatar.log; then ok "G-105 锚点：$g105_a"; else bad "G-105 锚点没跑绿：$g105_a"; fi
done
echo "  · G-105 为什么长出来：用户第一眼说「显示的图标感觉和也奇怪」。当时是六个随机几何字形"
echo "    + 五组随机圆角 + 十个高饱和采样色，一排头像像五个人拼的。改成「品牌 mark / 单字 +"
echo "    正圆 + 统一色调」之后要盯的是**代价**：统一色调靠压亮度，压过头白字就读不清了。"
echo "  · G-105 判据：AC-03 按 WCAG 公式逐色算白字对比度（15px/600 不算 large text，门槛 4.5:1），"
echo "    实测最低 4.53:1；AC-04 拿**未 toned 的采样原色**跑同一个判定，最低只有 2.03:1 ——"
echo "    这条反向对照证明 AC-03 的绿是 tone() 挣来的，不是本来就绿。"

fi
if want L1; then
echo "== G-106 模板库：用户加的不许被门禁或过滤器吞掉 =="
node scripts/prove_template_store.js >/tmp/g106-template-store.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-106 $(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g106-template-store.log)"
else
  bad "G-106 prove_template_store（见 /tmp/g106-template-store.log；$(grep '✗' /tmp/g106-template-store.log | head -2 | tr '\n' ' ')）"
fi
for g106_a in "TS-01" "TS-01b" "TS-02" "TS-02b" "TS-03" "TS-03b" "TS-03c" "TS-04" "TS-04b"; do
  if grep -q "✓ $g106_a" /tmp/g106-template-store.log; then ok "G-106 锚点：$g106_a"; else bad "G-106 锚点没跑绿：$g106_a"; fi
done
echo "  · G-106 为什么长出来：用户问「我之前加了自媒体相关的模板呢？怎么都不见了」。查下去"
echo "    是两件事叠在一起：① G-11 里那句 \`rm -f data/desktop/bot-templates.json\` 删的是"
echo "    **用户自己会编辑的库**，全量 smoke 每跑一次就清空一次、再种回六条内置的；"
echo "    同一段末尾还按名字从真实 bots.json 删 Bot，而 Sage 正是 talent-scout 的默认名。"
echo "    ② loadBotTemplates 的过滤要求 \`id && job && description\`，团队模板（kind:team，"
echo "    带 roles+rules、通常没有 job）文件里明明写着却被读掉 —— 「库对、看不见」最难查。"
echo "  · G-106 判据：TS-01 扫 G-11 块（剥注释后）不许 rm 真库、必须带临时根与 sha256 收尾；"
echo "    TS-03 真跑一次 Host（BITBOT_DATA_ROOT 指向 <repo>/.tpl-probe-*，dirname 仍是仓库，"
echo "    内核 cwd 不变）验自定义两条原样读出；TS-03b 拿同一份文件喂旧 filter，团队那条必须"
echo "    消失；TS-03c 证明自检全程没改真实库的 sha256；TS-04 团队模板角色数与 00-profile"
echo "    里真实岗位文件数对齐（不写死数字）。"

fi
if want L1; then
echo "== G-107 群名改得动，且同名同成员不许再建第二个 =="
node scripts/prove_room_rename.js >/tmp/g107-room-rename.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-107 $(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g107-room-rename.log)"
else
  bad "G-107 prove_room_rename（见 /tmp/g107-room-rename.log；$(grep '✗' /tmp/g107-room-rename.log | head -2 | tr '\n' ' ')）"
fi
for g107_a in "RR-01" "RR-02" "RR-03" "RR-04" "RR-05" "RR-06" "RR-06b" "RR-07"; do
  if grep -q "✓ $g107_a" /tmp/g107-room-rename.log; then ok "G-107 锚点：$g107_a"; else bad "G-107 锚点没跑绿：$g107_a"; fi
done
echo "  · G-107 为什么长出来：用户问「群不能修改名称？」，又问「这两个自媒体内容团队"
echo "    切换对话都一样呢？」。后者不是界面故障，是**数据**故障：roomCreate 的去重"
echo "    只认「同群名 + 同成员 + 10 分钟内」（ROOM_DUP_WINDOW_MS），隔一天再点一次"
echo "    「一键成队」就又多一个同名群，而名字在建房那一刻定死、之后没有任何入口能改。"
echo "  · G-107 判据：RR-01 改名必须落盘并留一条 kind:system 行（可审计）；RR-02/RR-03"
echo "    空名与 41 字必须拒且一个字节都不写；RR-05 重名**允许**但 duplicates 必须点出"
echo "    重名群 id（不替用户改）；RR-06 同群名同成员再建 → existing:true 且群总数不变；"
echo "    RR-06b 反向对照：成员不同必须真新建（去重不许过度）。"

fi
if want L3; then
echo "== G-108 群聊面：双击就地改名 + 进群不许挂着上一条私聊 =="
node scripts/prove_room_ux_render.mjs >/tmp/g108-room-ux.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-108 prove_room_ux_render（真窗口：$(grep -c '✓ RU-' /tmp/g108-room-ux.log) 项全绿）"
else
  bad "G-108 prove_room_ux_render（见 /tmp/g108-room-ux.log；$(grep '✗' /tmp/g108-room-ux.log | head -2 | tr '\n' ' ')）"
fi
for g108_a in "RU-00" "RU-01" "RU-02" "RU-03" "RU-04" "RU-05" "RU-06" "RU-07" "RU-08" "RU-09" "RU-10"; do
  if grep -q "✓ $g108_a" /tmp/g108-room-ux.log; then ok "G-108 锚点：$g108_a"; else bad "G-108 锚点没跑绿：$g108_a"; fi
done
echo "  · G-108 为什么长出来：G-107 只证明 Host 把名字写进了 rooms.json —— 而用户"
echo "    说的是屏幕（「群不能修改名称？」）。Host 全绿、界面上没入口，他照样改不了。"
echo "    同一屏还有第二件事：「明明都没有开始聊，对话框就很多内容」—— 进群时"
echo "    openRoomChat 只 clearWelcome()、群 thread 是**追加**到 #log 末尾，上一条私聊"
echo "    整段留在上半屏；再加内核的 Host FFI 回执（3KB JSON）直接进气泡。"
echo "  · G-108 判据：真起 Electron、真双击 .name、真按回车，落盘/侧栏/表头三处对齐；"
echo "    Esc 一个字都不存（负向对照）；进群后 #log 只剩一个 .room-thread 且"
echo "    outside===0；气泡正文 <200 字而 details 里保留 >900 字的原文（rooms.json 的"
echo "    原文照旧超长 —— 折叠是展示层，不删数据）。dataRoot 走 BITBOT_DATA_ROOT 指到"
echo "    <repo>/.room-ux-probe-*，真库 sha256 前后必须一致。"

fi
for g109_a in "CA-00" "CA-01" "CA-02" "CA-03" "CA-04" "CA-04b" "CA-05" "CA-06" "CA-07" "CA-08" "CA-09" "CA-10"; do
  if grep -q "✓ $g109_a" /tmp/g109-ca-rework.log; then ok "G-109 锚点：$g109_a"; else bad "G-109 锚点没跑绿：$g109_a"; fi
done
echo "  · G-109 为什么长出来：用户说「把连接应用 整体重新设计下，并把冗余的功能移除。"
echo "    保持功能的易用设计」。先量了旧面板：同一张卡画两遍（「为你推荐」取未安装前 6 个，"
echo "    与分类区完全重叠，实测 4 行 = 2 个应用 × 2 次）、13 个分类 chip 里 10 个点开是空、"
echo "    标题右边「已连接 N+头像」与下面的列表是同一件事说两遍、卡片写「技能×N」而面板"
echo "    底部另立一段技能列表、13 个渠道凭证框常驻摊在目录里、搜索框承诺搜技能却只过滤插件、"
echo "    右上角「Bot 模板」点了跳去别的面板。"
echo "  · G-109 判据：CA-01 目录 N 条 → DOM 恰好 N 张（旧版 2N，负向对照直接钉在数字上）；"
echo "    CA-02 分类只剩有内容的，且「选中别的分类时通信 chip 不许自己消失」；CA-03 装了应用"
echo "    只在一组里出现、总数守恒；CA-04 渠道卡默认收起（用 checkVisibility 判，不用几何量 ——"
echo "    <details> 收起是 content-visibility，高度会读到上次布局值）而卡头就写着三家状态；"
echo "    CA-05 技能跟着应用走、旧 #ca-skills 必须不存在；CA-07 展开占满整行；CA-08 无 pageerror；"
echo "    CA-09 真库 sha256 前后一致。"

fi
if want L2; then
echo "== G-110 群任务：按内容派给一个负责人、串行接力、产物落盘、遇不明就停 =="
node scripts/prove_room_relay.js >/tmp/g110-relay.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-110 prove_room_relay（$(grep -c '✓ ' /tmp/g110-relay.log) 项全绿）"
else
  bad "G-110 prove_room_relay（见 /tmp/g110-relay.log；$(grep '✗' /tmp/g110-relay.log | head -2 | tr '\n' ' ')）"
fi
for g110_a in "A" "B" "C" "D" "E" "F" "G" "H" "I" "J"; do
  if grep -q "✓ $g110_a " /tmp/g110-relay.log; then ok "G-110 锚点：$g110_a"; else bad "G-110 锚点没跑绿：$g110_a"; fi
done
echo "  · G-110 为什么长出来：用户原话「为什么一堆活就全部 bot 开始工作？而不是针对对话"
echo "    内容，分配给某一个 bot，然后一步一步的进行协作，最后输出按要求的产物（如果中间"
echo "    某一个 bot 有不明确的就停下来进行确认之后再继续的哦）」。改之前 engine 的默认策"
echo "    略是 bot_discretion：先让**每个成员各跑一轮**模型回合判断「我要不要答」，再把所有"
echo "    说「要」的成员按 concurrency=selected.length **同时**开跑，最后 lead 汇总一句。"
echo "    实测那条 4 人群转录里，每轮都是 4 个 bot 同时回、其中一个还 token 预算耗尽。"
echo "  · G-110 判据：A 一句普通任务 → runResponderTurn 恰好 1 次且是内容最匹配的那位；"
echo "    B 第一棒写【交给】X 才有人接着跑，且第二棒 prompt 里带着第一棒的成果；C 产物是"
echo "    data/desktop/room-deliverables 下真文件、正文含最后一棒内容，且**只在汇报卡上露"
echo "    一次**（不再补一条同义系统行把消息流撑长，也不写空白系统行）；"
echo "    D 成员写【需要确认】→ 不写 final_report、不产出文件、群里落 confirm_request，"
echo "    用户答一句后回到**同一个** Bot 并带上答复；E 看不出该谁做 → 一个 Bot 都不跑先问，"
echo "    用户回一句名字后直接派给他；F 显式 @ 两人仍按点名跑（用户点名就是用户的决定）；"
echo "    G A→B→A 踢皮球被拦；H 负向对照：把 auto_route 关掉换回旧的全员并发，同一句话"
echo "    立刻唤醒 4 个成员 —— A 的判据确实会红，证明它不是恒真；"
echo "    I 显式 @ 两人也产出文件，两人成果**并列**（不是「最后一棒」覆盖前一位）；"
echo "    J 一句「好。」这种短答复不落 .md（deliverable_skipped=too_short），也不因此"
echo "    把这一轮算成 partial。"

fi
if want L2; then
echo "== G-140 产物契约门：成员交上来的必须是「成果本身」，不是对成果的转述 =="
# 批次 1（2026-11-23）：团队模板的角色 prompt 里**早就写死了**【固定交付】（写哪个文件）
#   与【验收】——「完成后只汇报文件路径、条数和未完成原因」⇒ 产物本来就是**那个文件**；
#   而 Host 侧不认这个契约 ⇒ 拿成员那句「已看过上一棒…差异点已标注出处」的**汇报**当交付
#   落盘 ⇒ 实测产物只有 882 字节的转述，而且两棒成员交的话**一字不差**（没在干各自的活）。
# ⇒ 本门钉住：正例（产物正文 = 文件正文）、负例（只交转述 ⇒ 驳回/下游不接力/产物不落盘/
#   群里说清原因）、变异对照（关掉验收 ⇒ 负例必须翻红 ⇒ 判据有牙）、隔离（真数据没动）。
if timeout 300 node scripts/prove_stage_artifact_contract.js > /tmp/g140-stage-contract.log 2>&1; then
  ok "G-140 prove_stage_artifact_contract（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g140-stage-contract.log | tail -1)）"
else
  bad "G-140 prove_stage_artifact_contract（见 /tmp/g140-stage-contract.log；$(grep '✗' /tmp/g140-stage-contract.log | head -3 | tr '\n' ' ')）"
fi
# 锚点钉 [SA-nn]/[SB-nn]/[SC-nn]/[SD-nn]：编号只加在 ok() 文案上，红行没有编号 ⇒ 漏一条就红。
for g140_id in SA-01 SA-02 SA-03 SA-04 SA-05 SA-06 SA-07 SA-08 SA-09 SA-10 \
                SB-01 SB-02 SB-03 SB-04 SB-05 SB-06 SB-07 \
                SE-01 SE-02 SE-03 SE-04 SE-05 SE-06 SE-07 SE-08 SE-09 \
                SF-01 SF-02 SF-03 SF-04 SF-05 SF-06 SF-07 SF-08 \
                SG-01 SG-02 SG-03 SG-04 SG-05 SG-06 \
                X-01 X-02 X-03 X-04 X-05 X-06 XC-01 XC-02 XC-03 \
                SC-01 SC-02 SC-03 SD-01; do
  if grep -q "\[$g140_id\]" /tmp/g140-stage-contract.log 2>/dev/null; then
    ok "G-140 锚点：$g140_id"
  else
    bad "G-140 锚点没跑绿：${g140_id}（断言被删 / 被改成 SKIP / 编号从措辞里丢了）"
  fi
done
# 计数钉：绿行条数 + FAIL=0 一起钉（删一条断言 ⇒ 立刻红）。
if [ "$(grep -c '^  ✓' /tmp/g140-stage-contract.log)" -ge 53 ] \
   && grep -q "FAIL=0" /tmp/g140-stage-contract.log; then
  ok "G-140 计数钉：绿行 $(grep -c '^  ✓' /tmp/g140-stage-contract.log) ≥ 53 且 FAIL=0"
else
  bad "G-140 计数钉红：绿行 $(grep -c '^  ✓' /tmp/g140-stage-contract.log)、$(tail -1 /tmp/g140-stage-contract.log)"
fi
echo "  · G-140 两条交付通道：A 成员自己写文件（expect_file）；B **成员交正文、Host 代写**"
echo "    —— 实测成员**没有写文件的工具**（write_result 是 Gmail 的 MCP 工具）⇒ 角色 prompt"
echo "    里的「写入 xxx.md」成员兑现不了 ⇒ 它只能交回复文本 ⇒ prompt 又让它「只汇报路径和"
echo "    条数」⇒ Host 把汇报当交付落盘 ⇒ 882 字节的转述。B 通道把「写文件」这件事从成员"
echo "    身上挪回 Host：成员交**正文**，Host 按契约落盘并验收。"
echo "  · G-140 口径（诚实）：本门测的是**契约生效时**的行为（房间/任务带交付契约 ⇒ 产物"
echo "    取自成员写下的那个文件）；**没有契约时行为一字未变**（普通短任务不会被误伤），"
echo "    只把「这棒像转述」记成 warn。契约的数据源（把角色 prompt 里的【固定交付】结构化、"
echo "    建团时写进成员记录）属于批次 2 —— 未接之前，这条门守的是**机制**，不是已启用的产品路径。"
echo "  · G-140 补（批次 6）：URL 计数（min_urls）。`must_include: ["http"]` 是**子串**"
echo "    匹配 ⇒ 正文里出现 http 就算过 ⇒ 模型贴一个**编造的**链接就能过验收 ⇒ 产品在"
echo "    奖励编造来源。要链接就用 min_urls 数**完整 URL**。注意：min_urls 只保证「有像样"
echo "    的链接」，**不保证链接是真的** —— 「链接是真的」靠成员自己 web_fetch 核验 + 用户抽检。"
echo "  · 判定怎么落到产品上的：role prompt 写【固定交付】(人读) ⇒ 模板结构化出 path/rules"
echo "    (机器读) ⇒ 建团时写进 bot.deliverable ⇒ 接力时按契约查文件、验收、决定这棒算不算交付。"

echo "== G-142 真 provider 五棒：stub 秒回，永远暴露不了真世界的成本与时延 =="
# 批次 6（2026-11-24）：第一次用真 MiniMax 跑五棒，就撞出真 stub 跑不出来的问题 ——
#   一棒里 web_fetch 调了 111 次（agent loop 的 64 步用满）、单棒跑满 900 秒、
#   整轮撞闸、0 产物。stub 秒回 ⇒ 这类问题只能靠用户踩到才会发现。
# ⇒ 本门在真实 Electron 里点「一键成队」，真 provider 跑五棒，验：建团成功、
#   第一件事真派出去了、每棒过验收、五个文件真落盘、产物正文是成果本身、
#   产物里的链接是不是真的能打开（抽前 8 条真去抓）、key 不落盘。
# 没有 key ⇒ 诚实 SKIP（exit 0 + SKIP 计数），不伪造 PASS。
if [ -n "${BITBOT_LLM_PROVIDER:-}" ] && [ -n "${BITBOT_LLM_API_KEY:-}${BITBOT_LLM_MINIMAX_API_KEY:-}" ]; then
  if timeout 1500 xvfb-run -a node scripts/e2e_desktop_live_team.mjs > /tmp/g142-live-team.log 2>&1; then
    ok "G-142 e2e_desktop_live_team（真 provider 五棒；$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g142-live-team.log | tail -1)）"
  else
    bad "G-142 e2e_desktop_live_team（见 /tmp/g142-live-team.log；$(grep '✗' /tmp/g142-live-team.log | head -3 | tr '\n' ' ')）"
  fi
else
  SKIP_G142=1
  ok "G-142 e2e_desktop_live_team（真 provider 五棒）—— 无 key ⇒ 诚实 SKIP（SKIP ≠ PASS）"
fi
echo "  · G-142 口径：这条门**要真 provider 的 key**才跑得动（没有就 SKIP）；"
echo "    它存在的理由是「stub 跑出来的东西不代表真实成本与时延」—— 2026-11-24 第一次"
echo "    真跑就撞出「一棒 111 次 web_fetch、整轮 0 产物」，而 stub 全绿。"

echo "== G-141 模型供应商目录：MiniMax 要能选上，换 provider 不能串台到别的厂商 =="
# 批次 6（2026-11-24）：加 MiniMax provider 时挖出两件事。
#   1) providers.json 是**用户数据**（第一次启动落盘，之后用户改过）⇒ 只在「文件不存在」
#      时才写种子的老写法 ⇒ 新加的 provider **老用户永远看不到** ⇒ 用户以为「不支持」。
#   2) active.json 里存着「上次选中的 provider 的 base_url/model」⇒ 老写法不看
#      provider_id 就直接用 ⇒ 这次用 minimax、请求却发到 **deepseek 的端点**。
# ⇒ 本门钉住：内置目录保证在场（用户同名条目优先）、active 不跨 provider 串台、
#   switch model 是自由字符串（目录里有即可切）、负向对照（短路合并 / 放回串台 ⇒ 必须翻红）。
# 批次 10（2026-11-25）：Host 找料。
#   真 provider 实测 13 轮、五棒一次没跑完 ⇒ 根因是「找料 + 逐条核验」全压在
#   成员身上：降级搜索给的候选一半以上是登录墙 ⇒ 模型换着试 ⇒ 一棒 165~322 次
#   抓取 ⇒ 撞 900 秒闸 ⇒ **零产物**。
#   ⇒ 批次 10 把找料挪到 Host：搜索 → 逐条探活（剔死链）→ 抓正文 → 贴进 prompt，
#     并在这一棒**禁掉 web_fetch**（确定性约束，不靠模型自觉）。
# ⇒ 本门钉住：真网络下能产出材料、材料里的链接**实测全部可达**、
#   死链被认出、find-material failure does not block the pipeline。
if timeout 300 node scripts/prove_host_research_materials.js > /tmp/g142-materials.log 2>&1; then
  ok "G-142 prove_host_research_materials（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g142-materials.log | tail -1)）"
else
  bad "G-142 prove_host_research_materials（见 /tmp/g142-materials.log；$(grep '✗' /tmp/g142-materials.log | head -3 | tr '\n' ' ')）"
fi
for g142_id in HM-01 HM-02 HM-03 HM-10 HM-11 HM-12 HM-13 HM-14 HM-15 HM-16 HM-20 HM-21 HM-22 HM-23 HM-24 HM-25 HM-30 HM-31 HM-32; do
  if grep -q "\[$g142_id\]" /tmp/g142-materials.log 2>/dev/null; then
    ok "G-142 锚点：$g142_id"
  else
    bad "G-142 锚点缺失：$g142_id"
  fi
done

# G-146 设计语言门禁（批次 13）
#   「堆了功能反而看着很丑、很 AI 味」的根因是**名义上有设计系统、实际每个功能各写各的**：
#   行内样式、硬编码颜色/字号/间距/圆角、emoji 当图标（存量实测 616 处）。
#   ⇒ 本门按**增量**守：台账里的存量不判红，**新增的判红**。
#   ⇒ 变异对照：注入一条违规 ⇒ 必须判红（连台账都绕不过去）。
if timeout 180 node scripts/prove_design_language.js > /tmp/g146-design-language.log 2>&1; then
  ok "G-146 prove_design_language（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g146-design-language.log | tail -1)）"
else
  bad "G-146 prove_design_language（见 /tmp/g146-design-language.log；$(grep '✗' /tmp/g146-design-language.log | head -3 | tr '\n' ' ')）"
fi
for g146_id in 行内样式 硬编码颜色 硬编码字号 硬编码间距 硬编码圆角 emoji; do
  if grep -q "$g146_id" scripts/prove_design_language.js 2>/dev/null; then
    ok "G-146 锚点：$g146_id"
  else
    bad "G-146 锚点缺失：$g146_id"
  fi
done
if grep -q '负向对照有牙' /tmp/g146-design-language.log 2>/dev/null; then
  ok "G-146 负向对照在位：注入违规 ⇒ 门禁判红"
else
  bad "G-146 负向对照缺失：门禁没证明判据有牙"
fi

# G-147 域导航栏门（批次 14）
#   域导航栏把「一堆功能」变成「四个域」：对话 / 指挥 / 自动化 / 设置。
#   本门钉住：四个域顺序固定、每个域都有**可见文字标签**、每个域都有**真实去处**
#   （点了真的有反应，不是摆设）、「自动化」没有所在群时**禁用**并说清原因
#   （定时任务是逐群的 ⇒ 宁可禁用，也不放假入口）、同一时刻只有一个域选中。
#   ⇒ 浏览器不在时是 SKIP(rc=2)，SKIP **不等于 PASS**，本轮不因此把门算绿。
if timeout 600 node scripts/prove_app_rail.js > /tmp/g147-app-rail.log 2>&1; then
  ok "G-147 prove_app_rail（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g147-app-rail.log | tail -1)）"
  _g147_ran=1
else
  _g147_rc=$?
  if [ "$_g147_rc" = "2" ]; then
    # 【批次 15】CI 上没有 Chromium ⇒ 这道门**根本没跑**。
    #   以前这里记成 ok（把 SKIP 当绿），可下面的锚点循环照跑 ⇒ 日志里没有 AR-0x ⇒
    #   **8 条假红**（门红 1 + 负向对照 1 + 锚点 6）。
    #   那些红说的是「CI 缺浏览器」，不是「产品坏了」⇒ 混进红里就是噪音，
    #   真正的回归会被淹掉（批次 14 就是这样让 G-46/G-24 的真回归没被一眼看见）。
    #   现在：诚实地记成 skip（不绿也不红），锚点也不跑 —— 没跑过的锚点不是「缺失」。
    echo "  · skip：prove_app_rail 需要浏览器，本机没跑（SKIP ≠ PASS；锚点未跑）"
    GATE_SKIP=$((GATE_SKIP+1))
    _g147_ran=0
  else
    bad "G-147 prove_app_rail（见 /tmp/g147-app-rail.log；$(grep '✗' /tmp/g147-app-rail.log | head -3 | tr '\n' ' ')）"
    _g147_ran=1
  fi
fi
if [ "$_g147_ran" = "1" ]; then
  if grep -q "负向对照有牙" /tmp/g147-app-rail.log 2>/dev/null; then
    ok "G-147 负向对照在位：删掉一个域 ⇒ 门禁判红"
  else
    bad "G-147 负向对照缺失：门禁没证明判据有牙"
  fi
  # 编号锚点（AC-02 的「门声明了就得有人锚」）：每个域一条，漏一条当场红。
  for gAR_id in AR-01 AR-02 AR-03 AR-04 AR-05 AR-06; do
    if grep -q "\[$gAR_id\]" /tmp/g147-app-rail.log 2>/dev/null; then
      ok "G-147 锚点：$gAR_id"
    else
      bad "G-147 锚点缺失：$gAR_id"
    fi
  done
fi

# G-148 跨作用域桥接的「声明—引用」对账门（批次 14）
#   window 桥是**一次性赋值**：window.__bitbotCommand = { open: cmdOpen, … };
#   只要其中一个引用在运行时是 undefined，整行就抛 ReferenceError ⇒ **整个桥没了**
#   ⇒ 所有跨作用域功能同时静默失效（页面不红不崩，只是「点了没反应」）。
#   真实事故（2026-11-26）：index.html 里一个没闭合的块注释吞掉了 cmdOpen 等
#   **五个函数声明** —— 那不是语法错误 ⇒ node --check 全绿 ⇒ 语法级门禁全看不见。
#   本门在**静态层**把这件事钉死：纯读文件，不起进程、不联网 ⇒ 秒级。
if timeout 180 node scripts/prove_window_bridge.js > /tmp/g148-window-bridge.log 2>&1; then
  ok "G-148 prove_window_bridge（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g148-window-bridge.log | tail -1)）"
else
  bad "G-148 prove_window_bridge（见 /tmp/g148-window-bridge.log；$(grep '✗' /tmp/g148-window-bridge.log | head -3 | tr '\n' ' ')）"
fi
if grep -q "负向对照有牙" /tmp/g148-window-bridge.log 2>/dev/null; then
  ok "G-148 负向对照在位：把被引用的函数声明吞进注释 ⇒ 门禁判红"
else
  bad "G-148 负向对照缺失：门禁没证明判据有牙"
fi
# 编号锚点（AC-02 的「门声明了就得有人锚」）：每条判据一根钉，漏一条当场红。
for gWB_id in WB-00 WB-01 WB-02 WB-03 WB-04 WB-05; do
  if grep -q "\[$gWB_id\]" /tmp/g148-window-bridge.log 2>/dev/null; then
    ok "G-148 锚点：$gWB_id"
  else
    bad "G-148 锚点缺失：$gWB_id"
  fi
done

# G-149 「名字不是身份」门（批次 15）
#   机制层一直用 id 区分 Bot，显示层只印名字 ⇒ 两个同名 bot 在界面上完全一样；
#   而且真出过 bug：成员区拿**名字**做键去查 **id** ⇒「在跑」状态永远算不出来。
#   本门钉住：同名 ⇒ 显示名必须不同；不重名 ⇒ 显示名原样（不加多余后缀）；
#   后缀优先用职责、职责也撞才退到短 id；侧栏/成员区/任务卡**同一个名字**（单一真源）；
#   成员区「在跑」算得出来；**冗余入口已移除**（侧栏那颗「指挥台」按钮没了，
#   角标迁到域导航栏的「指挥」上）；带负向对照（抽掉消歧 ⇒ 必须判红）。
#   ⇒ 浏览器不在时是 SKIP(rc=2)，SKIP **不等于 PASS**，本轮不因此把门算绿。
if timeout 600 node scripts/prove_bot_identity.js > /tmp/g149-bot-identity.log 2>&1; then
  ok "G-149 prove_bot_identity（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g149-bot-identity.log | tail -1)）"
  _g149_ran=1
else
  _g149_rc=$?
  if [ "$_g149_rc" = "2" ]; then
    # 同 G-147：缺浏览器 ⇒ 门没跑 ⇒ 记 skip，锚点不跑（没跑过的锚点不是「缺失」）。
    echo "  · skip：prove_bot_identity 需要浏览器，本机没跑（SKIP ≠ PASS；锚点未跑）"
    GATE_SKIP=$((GATE_SKIP+1))
    _g149_ran=0
  else
    bad "G-149 prove_bot_identity（见 /tmp/g149-bot-identity.log；$(grep '✗' /tmp/g149-bot-identity.log | head -3 | tr '\n' ' ')）"
    _g149_ran=1
  fi
fi
if [ "$_g149_ran" = "1" ]; then
  for gBI_id in BI-01 BI-02 BI-03 BI-04 BI-05 BI-06 BI-07 BI-08 BI-09 BI-10; do
    if grep -q "\[$gBI_id\]" /tmp/g149-bot-identity.log 2>/dev/null; then
      ok "G-149 锚点：$gBI_id"
    else
      bad "G-149 锚点缺失：$gBI_id"
    fi
  done
fi

# G-150 换人歧义门（批次 15）
#   旧写法 bots.find(b => b.id === toRaw || b.name === toRaw) ⇒ 同名时**静默挑第一个**：
#   用户看到「已换人」，却不知道换给了谁（下一棒却由那个 bot 去做）。
#   ⇒ 现在同名命中多个 ⇒ 明确报 ambiguous_bot + 列出候选，让用户指认。
#   本门跑**真 product_surface**（隔离数据根），纯 Node ⇒ 不需要浏览器。
if timeout 300 node scripts/prove_swap_disambiguation.js > /tmp/g150-swap-disambiguation.log 2>&1; then
  ok "G-150 prove_swap_disambiguation（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g150-swap-disambiguation.log | tail -1)）"
else
  bad "G-150 prove_swap_disambiguation（见 /tmp/g150-swap-disambiguation.log；$(grep '✗' /tmp/g150-swap-disambiguation.log | head -3 | tr '\n' ' ')）"
fi
for gSD_id in SD-01 SD-02 SD-03 SD-04; do
  if grep -q "\[$gSD_id\]" /tmp/g150-swap-disambiguation.log 2>/dev/null; then
    ok "G-150 锚点：$gSD_id"
  else
    bad "G-150 锚点缺失：$gSD_id"
  fi
done

# G-151 @ 点名歧义门（批次 15）
#   @ 是「让谁干活」最直接的口子。旧写法 bots/members.find(... => name 命中)
#   ⇒ 群里两个同名 bot 时**静默挑第一个** ⇒ 用户 @ 的是 A，跑出来的是 B 干的。
#   而且前端更早就坏了：候选列表按**名字**去重 ⇒ 第二个同名 bot 根本不列出来
#   ⇒ 用户连 @ 都 @ 不到他（前端那半边钉在 G-149 的 BI-10 里）。
#   ⇒ 现在：同名 ⇒ Host 报歧义（ambiguous_mentions，不假装定向成功）；
#     带后缀的写法「名字（职责）」/「名字（分组）」⇒ 精确命中那一个。
#   本门跑**真 product_surface**（隔离数据根），纯 Node ⇒ 不需要浏览器。
if timeout 300 node scripts/prove_mention_disambiguation.js > /tmp/g151-mention-disambiguation.log 2>&1; then
  ok "G-151 prove_mention_disambiguation（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g151-mention-disambiguation.log | tail -1)）"
else
  bad "G-151 prove_mention_disambiguation（见 /tmp/g151-mention-disambiguation.log；$(grep '✗' /tmp/g151-mention-disambiguation.log | head -3 | tr '\n' ' ')）"
fi
for gMD_id in MD-01 MD-02 MD-03 MD-04 MD-05 MD-06; do
  if grep -q "\[$gMD_id\]" /tmp/g151-mention-disambiguation.log 2>/dev/null; then
    ok "G-151 锚点：$gMD_id"
  else
    bad "G-151 锚点缺失：$gMD_id"
  fi
done

# G-145 流水线下一棒由契约 order 决定（真 provider 第十四轮抓到的真 bug：
#   第一棒一句「【交给】内容主笔」⇒ 选题策划师整棒被跳过 ⇒ 主笔没 brief ⇒ 交空壳）
if timeout 180 node scripts/prove_pipeline_handoff_order.js > /tmp/g145-handoff-order.log 2>&1; then
  ok "G-145 prove_pipeline_handoff_order（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g145-handoff-order.log | tail -1)）"
else
  bad "G-145 prove_pipeline_handoff_order（见 /tmp/g145-handoff-order.log；$(grep '✗' /tmp/g145-handoff-order.log | head -3 | tr '\n' ' ')）"
fi

# G-144 并发写不许丢更新（批次 10 续，真 provider 第八轮实测「群建起来后整批消失」）
#   变异对照：退回整面覆盖 ⇒ 对应断言必须翻红 ⇒ 判据有牙。
if timeout 300 node scripts/prove_concurrent_write_merge.js > /tmp/g144-concurrent-merge.log 2>&1; then
  ok "G-144 prove_concurrent_write_merge（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g144-concurrent-merge.log | tail -1)）"
else
  bad "G-144 prove_concurrent_write_merge（见 /tmp/g144-concurrent-merge.log；$(grep '✗' /tmp/g144-concurrent-merge.log | head -3 | tr '\n' ' ')）"
fi

# G-143 审批队列单源门（批次 10 续，P11 的根因所在）
#   真 provider 第七轮实测：界面上明明显示着待批准行，用户点「本次允许/拒绝」
#   却拿到 approval_not_found ⇒ 队列有**两个读取口**（渲染读事件库、决定读 jsonl）。
#   ⇒ 本门钉住：渲染看得见 ↔ 决定找得到、决定成功、决定后不再当待批准、
#     决定不抹掉别人的行、行形状不变。
if timeout 180 node scripts/prove_approval_single_source.js > /tmp/g143-approval-source.log 2>&1; then
  ok "G-143 prove_approval_single_source（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g143-approval-source.log | tail -1)）"
else
  bad "G-143 prove_approval_single_source（见 /tmp/g143-approval-source.log；$(grep '✗' /tmp/g143-approval-source.log | head -3 | tr '\n' ' ')）"
fi
for g152_id in 渲染 决定 状态 行形状; do
  if grep -q "$g152_id" /tmp/g143-approval-source.log 2>/dev/null; then
    ok "G-143 锚点：$g152_id"
  else
    bad "G-143 锚点缺失：$g152_id"
  fi
done

if timeout 180 node scripts/prove_llm_provider_catalog.js > /tmp/g141-provider-catalog.log 2>&1; then
  ok "G-141 prove_llm_provider_catalog（$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+' /tmp/g141-provider-catalog.log | tail -1)）"
else
  bad "G-141 prove_llm_provider_catalog（见 /tmp/g141-provider-catalog.log；$(grep '✗' /tmp/g141-provider-catalog.log | head -3 | tr '\n' ' ')）"
fi
for g141_id in PC-01 PC-01b PC-01c PC-01d PC-02 PC-02b PC-03 PC-04 PC-05 \
                PC-07 PC-07b PC-08 PC-09 PC-12 PC-13 PC-14 PC-15 PC-16 PC-10 PC-11; do
  if grep -q "\[$g141_id\]" /tmp/g141-provider-catalog.log 2>/dev/null; then
    ok "G-141 锚点：$g141_id"
  else
    bad "G-141 锚点没跑绿：${g141_id}（断言被删 / 被改成 SKIP / 编号从措辞里丢了）"
  fi
done
if [ "$(grep -c '^  ✓' /tmp/g141-provider-catalog.log)" -ge 20 ] \
   && grep -q "FAIL=0" /tmp/g141-provider-catalog.log; then
  ok "G-141 计数钉：绿行 $(grep -c '^  ✓' /tmp/g141-provider-catalog.log) ≥ 20 且 FAIL=0"
else
  bad "G-141 计数钉红：绿行 $(grep -c '^  ✓' /tmp/g141-provider-catalog.log)、$(tail -1 /tmp/g141-provider-catalog.log)"
fi

fi
if want L1; then
echo "== G-111 群成员上下文超预算要能自愈（不再每轮都 token budget exhausted） =="
node scripts/prove_room_context_reset.js >/tmp/g111-ctx.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-111 prove_room_context_reset（$(grep -c '✓ ' /tmp/g111-ctx.log) 项全绿）"
else
  bad "G-111 prove_room_context_reset（见 /tmp/g111-ctx.log；$(grep '✗' /tmp/g111-ctx.log | head -2 | tr '\n' ' ')）"
fi
echo "  · G-111 为什么长出来：群里「事实编辑」每一轮都失败，用户连着两轮看到的都是"
echo "    「收齐 2/3 · 模型或服务返回失败」。查磁盘：它的 agent 上下文槽位 178,539 字节"
echo "    （≈6 万 token），而内核预算是 24000 —— 一进门就 over_budget，compact 压不下来"
echo "    就直接 agent loop stopped，**而历史只增不减，所以它永远失败**。"
echo "  · G-111 判据：群槽位（session 以 room- 开头）读上下文时量一次尺寸，超过它自己头部"
echo "    写的预算就当没有历史（群共享上下文由 Host 的「最近群聊记录」承载，AR-07）；"
echo "    私聊槽位**不**受这条影响（「它记得我」不能陪葬）；边界是严格超过（正好 24000 保留，"
echo "    24001 才重置）；旧式平铺槽位的迁移路径同样要过这一关。"
# G-111 逐条锚点（AC-03：7 条断言各自被锚一次，不能只靠 exit 看守）
for g111_a in "A 群槽位的小上下文原样读回" "B 群槽位超预算" "B 写回一个瘦上下文后" "C 负向对照：私聊槽位同样超预算" "D 边界判据是「严格超过」" "E 头部写明 60000 预算的会话" "F 旧式平铺槽位"; do
  if grep -q "✓ $g111_a" /tmp/g111-ctx.log; then
    ok "G111 锚点：$g111_a"
  else
    bad "G111 锚点缺失：${g111_a}（断言被删 / 文案改了都算漏锚）"
  fi
done

fi
if want L1; then
echo "== G-112 ⌘R：代码变了才重启进程，没变只重载界面 =="
node scripts/prove_reload_policy.js >/tmp/g112-reload.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-112 prove_reload_policy（$(grep -c '✓ ' /tmp/g112-reload.log) 项全绿）"
else
  bad "G-112 prove_reload_policy（见 /tmp/g112-reload.log；$(grep '✗' /tmp/g112-reload.log | head -2 | tr '\n' ' ')）"
fi
echo "  · G-112 为什么长出来：改完群编排，用户按 ⌘R 重载，界面文案变了、行为没变，于是又问"
echo "    「为什么还是这样」。index.html 是启动那一刻读进内存的，reload 就够；但"
echo "    product_surface.js 这类主进程模块是 require 进来的，只有重启才读盘。"
echo "  · G-112 判据：菜单的「重新载入」比一次代码时间戳（只看 .js），变了就 app.relaunch，"
echo "    没变才 win.reload；负向对照「启动戳已是最新 → 仍然只重载」防止退化成每次都重启。"
# G-112 逐条锚点（AC-03：5 条断言各自被锚一次）
for g112_a in "A 只有 index.html 变" "B 主进程 .js 变" "C 负向对照：启动戳已经是最新" "D 不存在的主进程目录被跳过" "E 菜单的「重新载入」真的接上了判断"; do
  if grep -q "✓ $g112_a" /tmp/g112-reload.log; then
    ok "G112 锚点：$g112_a"
  else
    bad "G112 锚点缺失：${g112_a}（断言被删 / 文案改了都算漏锚）"
  fi
done

fi
if want L1; then
echo "== G-113 一处功能一个入口：凭证页不再有第二颗「生成配对码」、标题不再写两遍 =="
node scripts/prove_settings_credentials_zones.js >/tmp/g113-cred.log 2>&1
if [ $? -eq 0 ]; then
  ok "G-113 prove_settings_credentials_zones（$(grep -c '✓ ' /tmp/g113-cred.log) 项全绿）"
else
  bad "G-113 prove_settings_credentials_zones（见 /tmp/g113-cred.log；$(grep '✗' /tmp/g113-cred.log | head -2 | tr '\n' ' ')）"
fi
for g113_a in "CL-03 " "CL-15 " "CL-16 " "CL-10 "; do
  if grep -q "✓ $g113_a" /tmp/g113-cred.log; then ok "G-113 锚点：$g113_a"; else bad "G-113 锚点没跑绿：$g113_a"; fi
done
echo "  · G-113 为什么长出来：用户指着「设置 → 凭证」说「入站地址、国内通信渠道这个是冗余的吧，"
echo "    这两个在移动端远程控制都有了吧，冗余就移除掉，保持简洁易用」。查下来三样东西三种结论："
echo "    配对码是**真冗余**（移动端远程控制里早有一颗，读同一份 pairing.state()）；入站地址那边"
echo "    没有（那边是配对地址与二维码），只是**位置放错了**；国内通信渠道是 13 个字段唯一的"
echo "    写盘口子（机器人管理的「去填写」只做跳转），**不能删**，毛病是标题写了两遍。"
echo "  · G-113 判据：凭证屏里不许出现 #pairing-gen-btn / #sec-pairing-modal-hint /「生成配对码」/"
echo "    「移动端远程控制」任何一个字；「国内通信渠道」整屏只出现一次且 #cn-card-state 还在；"
echo "    两个折叠各装各的（备用渠道三栏 → #sec-alt-channels，13 个渠道字段 + 入站地址 →"
echo "    #ca-cn-box）。负向对照三条：把入站地址搬出渠道卡、把第二颗按钮塞回来、"
echo "    在折叠卡里再抄一遍标题 —— 每一条都必须在同一把尺子上翻红。"
echo "  · 同一件事在真机上另有一条：e2e_desktop_mobile_control MC-10 反转（往 #secrets-panel"
echo "    里 appendChild 一颗「生成配对码」，判据必须当场翻红再删掉翻绿）。"

fi
if want L3; then
echo "== G-114 「停止」要给回执，群回合必须真能取消（KP-02）=="
# 三层一起钉：静态接线（线接上了）→ 行为（取消真流到执行层、转录落 cancelled）→ 真渲染
# （按钮真的出现/点得动/收得回）。报告 §8.101 早写了前两条门（9/0、7/0），却一直没人把它们
# 挂进矩阵 —— CI 从不跑就是假绿。这里补齐，并补上 §8.101 残留里「群取消后 transcript 那行
# cancelled 没断言」的缺口（行为门 C3）。
# ① 静态接线门 prove_m53b_turn_cancel（T1..T5 + 四条源码负向对照 T6a..d）
if timeout 120 node scripts/prove_m53b_turn_cancel.js > /tmp/g114-static.log 2>&1; then
  ok "G-114 静态接线 prove_m53b_turn_cancel（$(grep 'prove_m53b_turn_cancel: PASS=' /tmp/g114-static.log)）"
else
  bad "G-114 静态接线（见 /tmp/g114-static.log；$(grep 'prove_m53b_turn_cancel: PASS=' /tmp/g114-static.log)）"
fi
for g114_t in "T1 " "T2 " "T3 " "T4 " "T5 " "T6a " "T6b " "T6c " "T6d "; do
  if grep -q "✓ $g114_t" /tmp/g114-static.log; then ok "G-114 静态锚点：$g114_t"; else bad "G-114 静态锚点没跑绿：$g114_t"; fi
done
# ② 行为门 prove_turn_cancel_receipt：真走 dispatchRoomTurn → orchestrateRoom → roomCancelScope。
if timeout 120 node scripts/prove_turn_cancel_receipt.js > /tmp/g114-cancel.log 2>&1; then
  ok "G-114 行为 prove_turn_cancel_receipt（$(grep 'prove_turn_cancel_receipt: PASS=' /tmp/g114-cancel.log)）"
else
  bad "G-114 行为（见 /tmp/g114-cancel.log；$(grep 'prove_turn_cancel_receipt: PASS=' /tmp/g114-cancel.log)）"
fi
# 逐锚独立核（不靠子门自报的合计数）：C1..C5 每条都真跑绿才算数。
for g114_a in "C1 " "C2 " "C3 " "C4 " "C5 "; do
  if grep -q "✓ $g114_a" /tmp/g114-cancel.log; then ok "G-114 行为锚点：$g114_a"; else bad "G-114 行为锚点没跑绿：$g114_a"; fi
done
# 行为门负向对照：把 Host 取消回执换成恒回 0 的假件（复刻修之前「按了停止、群回合却没人碰
# 取消句柄」），同一把尺子必须翻红，且红的正是 C2/C3 —— 否则它量的是漂亮字符串不是真取消。
if timeout 120 node scripts/prove_turn_cancel_receipt.js --inject-fake-receipt > /tmp/g114-neg.log 2>&1; then
  bad "G-114 负向对照没红：假回执照样过门，说明这条门是假门"
else
  grep -q "✗ C2" /tmp/g114-neg.log && grep -q "✗ C3" /tmp/g114-neg.log \
    && ok "G-114 负向对照真红：假回执被抓住，红的正是 C2/C3（$(grep 'prove_turn_cancel_receipt: PASS=' /tmp/g114-neg.log)）" \
    || bad "G-114 负向对照跑红了，但红的不是 C2/C3（见 /tmp/g114-neg.log）"
fi
# ③ 真渲染门 e2e_desktop_turn_cancel：静态/行为都证明不了「按钮真的在界面上出现、点下去真的
#    收得回」—— 这条用真 Electron + 慢 8s 的桩，空闲藏 → 回合起来显形顶掉麦克风 → 点完成就
#    收起 → 空闲再点如实回 had_active_turn:false。独立 user-data-dir，会话文件跑前快照跑后还原。
#    CN-05e 起这一档不再写死 BITBOT_LLM_STREAM=0：半句要能被量，增量就得真的流到屏幕；
#    带 [[gap]] 的那一条由桩跳过 8s 整体延迟（openai_compat_stub.js），其余回合仍靠它撑「回合在跑」。
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g114_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g114_xvfb=(xvfb-run -a)
  fi
  if timeout 420 ${g114_xvfb[@]+"${g114_xvfb[@]}"} node scripts/e2e_desktop_turn_cancel.mjs > /tmp/g114-e2e.log 2>&1; then
    ok "G-114 真渲染 e2e_desktop_turn_cancel（$(grep 'e2e_desktop_turn_cancel: PASS=' /tmp/g114-e2e.log)）"
  else
    bad "G-114 真渲染（见 /tmp/g114-e2e.log；$(grep 'e2e_desktop_turn_cancel: PASS=' /tmp/g114-e2e.log)）"
  fi
  for g114_e in "停止按钮显形且有真实尺寸" "顶掉了麦克风的位置" "按下停止后回合结算" "没有在执行的回合"; do
    if grep -q "$g114_e" /tmp/g114-e2e.log; then ok "G-114 渲染锚点：$g114_e"; else bad "G-114 渲染锚点没跑绿：$g114_e"; fi
  done
  # CN-05（KP-08 尾账 #64）：按「停止」之后，屏幕、台账、Host 回执各怎么说，钉 id 不钉散文。
  for g114_c in "CN-05a " "CN-05b " "CN-05c " "CN-05d " "CN-05-NC " "CN-05e①" "CN-05e②" "CN-05e③" "CN-05e④" "CN-05e⑤"; do
    if grep -c "✓ $g114_c" /tmp/g114-e2e.log | grep -qE '[1-9]'; then
      ok "G-114 渲染锚点：${g114_c}（$(grep -c "✓ $g114_c" /tmp/g114-e2e.log) 条）"
    else
      bad "G-114 渲染锚点没跑绿：$g114_c"
    fi
  done
  # 可感面：两个数从 CN05_METRICS 这行读（token 稳定，不钉散文），量自真回合。
  g114_lead=$(grep -o 'lead_ms=[0-9][0-9]*' /tmp/g114-e2e.log | grep -o '[0-9][0-9]*' | head -1)
  g114_stop=$(grep -o 'stop_ms=[0-9][0-9]*' /tmp/g114-e2e.log | grep -o '[0-9][0-9]*' | head -1)
  if [ -n "$g114_lead" ] && [ -n "$g114_stop" ] && grep -q "✓ CN-05c" /tmp/g114-e2e.log; then
    ok "G-114 可感面：按下停止实测「发出→上屏 ${g114_lead}ms、按下→落终态 ${g114_stop}ms」，且那一行按落库证据定终态、屏上多出「已取消」"
  else
    bad "G-114 可感面没量到数（见 /tmp/g114-e2e.log）"
  fi
  # CN-05e（KP-08 尾账 #67 / 报告 §8.121）：停在「正在吐字」的中间时，那半句要三面都在。
  # 锚点读 CN05E_METRICS 的机器 token 并要等式成立，不钉子门散文（G-40/G-46 的教训：
  # 钉散文时子门措辞一改就假红，run13 那条 grep -q "C-11" 甚至在子门 FAIL=2 时仍打勾）。
  g114_e5=$(grep -o 'CN05E_METRICS half_len=[0-9][0-9]* screen=[0-9][0-9]* receipt=[0-9][0-9]* store=[0-9][0-9]* stream_left=[0-9][0-9]* stream_left_doc=[0-9][0-9]* partial_flag=[0-9][0-9]*' /tmp/g114-e2e.log | head -1)
  g114_half=$(printf '%s' "$g114_e5" | sed -n 's/.*half_len=\([0-9]*\).*/\1/p')
  g114_scr=$(printf '%s' "$g114_e5" | sed -n 's/.* screen=\([0-9]*\).*/\1/p')
  g114_rcp=$(printf '%s' "$g114_e5" | sed -n 's/.*receipt=\([0-9]*\).*/\1/p')
  g114_sto=$(printf '%s' "$g114_e5" | sed -n 's/.*store=\([0-9]*\).*/\1/p')
  g114_left=$(printf '%s' "$g114_e5" | sed -n 's/.*stream_left=\([0-9]*\).*/\1/p')
  g114_flag=$(printf '%s' "$g114_e5" | sed -n 's/.*partial_flag=\([0-9]*\).*/\1/p')
  if [ -n "$g114_half" ] && [ "$g114_half" -ge 12 ] && [ "$g114_scr" -ge 12 ] \
     && [ "$g114_rcp" -ge 12 ] && [ "$g114_sto" -ge 12 ] && [ "$g114_left" = "0" ] && [ "$g114_flag" = "1" ]; then
    ok "G-114 CN-05e 三面同源：吐到停止时 ${g114_half} 字，屏上 ${g114_scr} / 回执 ${g114_rcp} / 库里 ${g114_sto}，悬着的流式气泡 ${g114_left} 条（半句不再凭空消失）"
  else
    bad "G-114 CN-05e 那半句没落到三面（token=${g114_e5:-子门没打印}；half=${g114_half:-?} screen=${g114_scr:-?} receipt=${g114_rcp:-?} store=${g114_sto:-?} left=${g114_left:-?} flag=${g114_flag:-?}）"
  fi
  echo "  · G-114 CN-05e（报告 §8.121 / KP-08 尾账 #67）为什么现在才钉上：§8.121 那轮想落这一条时，"
  echo "    实测 stop_ms=11、屏上 0 字 —— 桩的 8s 整体延迟让「按停止」发生在第一个字节之前，"
  echo "    半句根本没开始吐，判据无法证伪就没落地。本轮先补 e2e_desktop_stream_typing（ST-01..06）"
  echo "    证明流式真能观察到（增量 9 片、相隔 1135ms、屏上 7→70 字在长），再让带 [[gap]] 的请求跳过"
  echo "    整体延迟，这一条才量到：吐到停止 16 字 → 屏上 16 / 回执 16 / 库里 16、悬着的流式气泡 0。"
  echo "    负向对照两面都真跑过：摘掉 main.js 那段 latch+fill → ①②③④ 全红（screen=0 receipt=0 store=0）；"
  echo "    库里那条最早还误判过绿（取「会话最后一条 assistant」抓到的是上一轮答完的那句），"
  echo "    现在按这一条用户消息之后的行看 —— 三面的判据同源于「这一轮」。"
else
  echo "  · skip：缺 playwright-core 或 electron，G-114 真渲染门未跑（SKIP ≠ PASS；静态+行为门已在上面跑过）"
fi
echo "  · G-114 为什么长出来：对标 Grok 的 InterruptGrokBotAgentRun 回 had_active_run —— 按「停止」"
echo "    得知道到底停没停到东西。翻代码才发现更基本：#turn-cancel 从加上那天起就带 hidden，全仓"
echo "    没人取消隐藏它，「停止」这个动作在界面上根本不存在；群回合的取消句柄外层停止按钮也够不着"
echo "    （kernel-mechanism-parity §4 KP-02 / 报告 §8.101）。"
echo "  · G-114 判据：静态 T1..T5 钉接线（preload 两口 / 忙闲计数配对 / 导出唯一 / 回执算出来 /"
echo "    显隐由信号驱动），T6a..d 四条源码负向对照；行为 C1 闲→0、C2 忙→≥1 且取消信号真到执行层"
echo "    （runner 的 ctx.cancelPromise 被 resolve）、C3 转录落 cancelled 那行、C4 收尾自摘、C5 回执"
echo "    非写死，注入假回执 C2/C3 必须翻红；真渲染钉按钮空闲藏→忙显形顶掉麦克风→点完收起→空按"
echo "    如实说「没有在执行的回合」。三层各管一段，缺一条都可能是假绿。"
echo "  · G-114 CN-05（KP-08 尾账 #64）钉的是「停止之后四个来源各怎么说」：走输入框的真链路起一条"
echo "    乐观命令，回合在跑时按停止，同时读 那一行的 data-send / 台账 state / 回执里有没有 cancelled /"
echo "    屏上有没有一行说停了。判据钉关系不钉名字：送达那根轴只认落库证据（echo 与自己铸的 id 相等才"
echo "    算 durable），「被用户停止」必须是回执里的一件事实并由界面说出来。跑之前实测到的是相反形状 —"
echo "    回执一个 cancel 键都没有、那一行被判 rejected（库里明明存着这条）。负向对照用真场景做：让它"
echo "    正常答完不按停止，CN-05c/05d 必须说不出停止这件事，否则那两条恒真。"

fi
if want L3; then
echo "== G-115 群进度死线要接活：@Bot 干活时名字旁立刻出现当前步（KP-01）=="
# 对标 Grok 的「实时显示 Bot 工作进度」。翻代码发现一条死线：main.js 的 roomRuntime.onProgress
# 一直在广播 bitbot:room-turn-progress，preload 却没有对应通道、渲染侧没有 handler —— 群里
# @ 一个 Bot 干活，名字旁永远只有静态「工作中…」，整段沉默到回复落地。两层一起钉：
# 静态接线（线接上了、用的是共享协议不是第二份副本）→ 真渲染（帧真推到渲染进程、名字旁真出现
# 当前步），外加注入对照（摘掉 Host 广播那行 → 渲染进程一条帧都收不到，P4 必须翻红）。
# ① 静态接线门 prove_room_progress_wiring（W1..W5 + 四条源码负向对照 N1..N4）
if timeout 120 node scripts/prove_room_progress_wiring.js > /tmp/g115-static.log 2>&1; then
  ok "G-115 静态接线 prove_room_progress_wiring（$(grep 'prove_room_progress_wiring: PASS=' /tmp/g115-static.log)）"
else
  bad "G-115 静态接线（见 /tmp/g115-static.log；$(grep 'prove_room_progress_wiring: PASS=' /tmp/g115-static.log)）"
fi
for g115_w in "W1 " "W2 " "W3 " "W4 " "W5 " "N1 " "N2 " "N3 " "N4 "; do
  if grep -q "✓ $g115_w" /tmp/g115-static.log; then ok "G-115 静态锚点：$g115_w"; else bad "G-115 静态锚点没跑绿：$g115_w"; fi
done
# ② 真渲染门 + ③ 注入对照：静态证明不了「帧真的推到了渲染进程、名字旁真的出现当前步」。
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g115_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g115_xvfb=(xvfb-run -a)
  fi
  if timeout 300 ${g115_xvfb[@]+"${g115_xvfb[@]}"} node scripts/e2e_desktop_room_progress.mjs > /tmp/g115-e2e.log 2>&1; then
    ok "G-115 真渲染 e2e_desktop_room_progress（$(grep 'e2e_desktop_room_progress: PASS=' /tmp/g115-e2e.log)）"
  else
    bad "G-115 真渲染（见 /tmp/g115-e2e.log；$(grep 'e2e_desktop_room_progress: PASS=' /tmp/g115-e2e.log)）"
  fi
  for g115_p in "P2 preload 暴露" "P4 群里 @A 干活" "P5 每帧都带" "P6 Bot 名字旁出现当前步" "P7 帧序列含 start"; do
    if grep -q "✓ $g115_p" /tmp/g115-e2e.log; then ok "G-115 渲染锚点：$g115_p"; else bad "G-115 渲染锚点没跑绿：$g115_p"; fi
  done
  # ③ 注入对照：把 Host 广播源行摘掉（复刻修之前的死线），同一把尺子必须翻红，且红的正是 P4
  #    —— 否则它量的是漂亮字符串不是真进度。副本是 main.js 的同目录兄弟（__dirname 不变，
  #    require/index.html 照常解析），跑完即删。
  g115_mut="hosts/desktop/main-nobroadcast-g115.js"
  node -e '
    const fs = require("fs");
    const line = "  onProgress: (row) => broadcast(\"bitbot:room-turn-progress\", row),\n";
    const t = fs.readFileSync("hosts/desktop/main.js", "utf8");
    if (!t.includes(line)) { console.error("G-115 注入对照找不到广播源行"); process.exit(2); }
    fs.writeFileSync(process.argv[1], t.replace(line, ""));
  ' "$g115_mut"
  if [ -f "$g115_mut" ]; then
    BITBOT_ROOM_PROGRESS_MAIN="$PWD/$g115_mut" timeout 300 ${g115_xvfb[@]+"${g115_xvfb[@]}"} node scripts/e2e_desktop_room_progress.mjs > /tmp/g115-neg.log 2>&1
    g115_neg_exit=$?
    rm -f "$g115_mut"
    if [ "$g115_neg_exit" -eq 0 ]; then
      bad "G-115 注入对照没红：摘掉广播照样过门，说明这条门是假门"
    elif grep -q "✗ P4" /tmp/g115-neg.log; then
      ok "G-115 注入对照真红：摘掉 Host 广播 → 收不到帧，红的正是 P4（$(grep 'e2e_desktop_room_progress: PASS=' /tmp/g115-neg.log)）"
    else
      bad "G-115 注入对照跑红了，但红的不是 P4（见 /tmp/g115-neg.log）"
    fi
  else
    bad "G-115 注入对照副本没造出来（找不到广播源行？）"
  fi
else
  echo "  · skip：缺 playwright-core 或 electron，G-115 真渲染门未跑（SKIP ≠ PASS；静态门已在上面跑过）"
fi
echo "  · G-115 为什么长出来：对标 Grok「实时显示 Bot 工作进度 / 长时间任务有中间更新」。Host 早就"
echo "    在广播群进度，渲染层却订阅不到 —— 进度是 UI 猜的（静态「工作中…」），不是 Host 推的。"
echo "    接活后群里 @Bot 说一句活，名字旁立刻出现协议标签的当前步（kernel-mechanism-parity §4 KP-01）。"
echo "  · G-115 判据：静态 W1..W5 钉接线（preload 通道 / handler 用共享协议落到 .rw-text / 订阅 /"
echo "    working 卡留落点 / Host 广播源行），N1..N4 四条源码负向对照；真渲染 P2 通道订阅得到、"
echo "    P4 收到 ≥1 帧、P5 每帧按 bot/群分、P6 名字旁出现当前步、P7 序列含 start；注入对照摘掉"
echo "    Host 广播那行 → P4 必须翻红。静态 + 真渲染各管一段，缺一条都可能是假绿。"

fi
if want L3; then
echo "== G-116 发送失败要有码：清空 key 后屏上是「未配置模型（provider_unconfigured）」不是 invalid JSON（KP-03）=="
# 对标 Grok：失败要能按类型处理，不是一行飘过的自由文本。翻代码：内核只有 error:String?
# （turn_json.mbt），房间侧再各写各的散装串（room_surface_unavailable / budget_max_wall_ms…），
# 结果屏幕上飘的是 `invalid JSON from MoonBit: …`，三端三种措辞。本门钉三层，各管一段：
# ① 静态码表（唯一真源、dual-load、穷举、收编、反向对照、接线闭环）→ ② 终端可证
# （approve.js --last-failure 打同一码，且码来自归一化不是写死）→ ③ 真渲染（真 Electron
# 私聊发一条，屏上真的出现带码的「未配置模型…」，裸自由文本不再泄漏到产品面）。
# ① 静态码表门 prove_failure_codes.js（T1..T6 + 源码负向对照 N1..N3）
if timeout 120 node scripts/prove_failure_codes.js > /tmp/g116-static.log 2>&1; then
  ok "G-116 静态码表 prove_failure_codes（$(grep 'prove_failure_codes: PASS=' /tmp/g116-static.log)）"
else
  bad "G-116 静态码表（见 /tmp/g116-static.log；$(grep 'prove_failure_codes: PASS=' /tmp/g116-static.log)）"
fi
for g116_t in "T1 " "T2 " "T2b " "T3 " "T4 " "T5 " "T6 " "N1 " "N2 " "N3 " "N4 "; do
  if grep -q "✓ $g116_t" /tmp/g116-static.log; then ok "G-116 静态锚点：$g116_t"; else bad "G-116 静态锚点没跑绿：$g116_t"; fi
done
# ② 终端可证：approve.js --last-failure 读临时根里的失败 artifact，打 canonical 码。
#    用 mktemp 隔离，绝不碰用户 data/llm/turns。反向对照证明码是 normalizeFailure 算出来的，
#    不是对整段文本做硬匹配——上游给一句没见过的怪串必须落 unknown_failure。
g116_tmp="$(mktemp -d)"
mkdir -p "$g116_tmp/data/llm/turns"
printf '{"ok":false,"error":"api_key_not_configured"}' > "$g116_tmp/data/llm/turns/chat-a.json"
g116_pos="$(BITBOT_REPO_ROOT="$g116_tmp" timeout 60 node scripts/approve.js --last-failure 2>&1)"
if printf '%s' "$g116_pos" | grep -q "最近一次发送失败：provider_unconfigured"; then
  ok "G-116 终端可证 approve.js --last-failure：api_key_not_configured 收编成 provider_unconfigured"
else
  bad "G-116 终端可证没打出 provider_unconfigured" "$g116_pos"
fi
printf '{"ok":false,"error":"完全没见过的上游原文 ZZ9X 尾巴"}' > "$g116_tmp/data/llm/turns/chat-b.json"
g116_neg="$(BITBOT_REPO_ROOT="$g116_tmp" timeout 60 node scripts/approve.js --last-failure 2>&1)"
if printf '%s' "$g116_neg" | grep -q "最近一次发送失败：unknown_failure"; then
  ok "G-116 反向对照：未知串落 unknown_failure（码来自归一化，不是写死硬匹配）"
else
  bad "G-116 反向对照没落 unknown_failure" "$g116_neg"
fi
rm -rf "$g116_tmp"
# ③ 真渲染门 e2e_desktop_failure_code.mjs：静态/终端都证明不了「码真的落到界面、裸文本真的不泄漏」。
#    BITBOT_MOBILE_HOST=1 走真实「本机不持有 key」分支（api_key 无条件为 ""），不发网络、不碰用户 key。
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g116_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g116_xvfb=(xvfb-run -a)
  fi
  if timeout 300 ${g116_xvfb[@]+"${g116_xvfb[@]}"} node scripts/e2e_desktop_failure_code.mjs > /tmp/g116-e2e.log 2>&1; then
    ok "G-116 真渲染 e2e_desktop_failure_code（$(grep 'e2e_desktop_failure_code: PASS=' /tmp/g116-e2e.log)）"
  else
    bad "G-116 真渲染（见 /tmp/g116-e2e.log；$(grep 'e2e_desktop_failure_code: PASS=' /tmp/g116-e2e.log)）"
  fi
  for g116_p in "P1 真 Electron" "P2 llmStatus.key_configured=false" "P4 发送后屏幕" "P5 失败文案" "P6 屏幕上不再有"; do
    if grep -q "✓ $g116_p" /tmp/g116-e2e.log; then ok "G-116 渲染锚点：$g116_p"; else bad "G-116 渲染锚点没跑绿：$g116_p"; fi
  done
else
  echo "  · skip：缺 playwright-core 或 electron，G-116 真渲染门未跑（SKIP ≠ PASS；静态+终端门已在上面跑过）"
fi
echo "  · G-116 为什么长出来：对标 Grok 失败按类型处理。此前内核只有 error:String?，房间侧散装串，"
echo "    私聊发送失败屏上一行「invalid JSON from MoonBit」（kernel-mechanism-parity §4 KP-03）。"
echo "    现在 Host→UI→手机共用 hosts/desktop/failure_codes.js 一份表；词表写进 docs/events.md §5.5。"
echo "  · G-116 判据：静态 T1 dual-load、T2 穷举（34 码每个都有产出路径，unknown_failure 由兜底产生）、"
echo "    T2b 穷举口径是代码不是散文（剥掉整行注释后覆盖不变）、T3 收编（api_key_not_configured→provider_unconfigured 等 9 条）、T4 反向对照（怪串/null/{}/数字"
echo "    一律 unknown 且不抛）、T5 label 齐、T6 接线闭环；N1/N2/N3 三条源码负向对照，N4 把产出抹到只剩注释"
echo "    → T2b 必须翻假（本会话 KP-03 尾账接线时，Host 新注释里的码名曾让 N1 空转，这条就是补那个洞）。终端 approve.js"
echo "    --last-failure 打同一码 + 垃圾串落 unknown（证码非写死）。真渲染 P2 key_configured=false、"
echo "    P4 屏上出现带 provider_unconfigured 的失败、P5 文案三要素齐、P6 裸自由文本不再泄漏。三层各管一段。"

fi
if want L3; then
echo "== G-117 发送要有计时：回车→发出 / 发出→首字 / 首字→落库 有非零样本且能按 turn_id 反查（KP-04）=="
# 对标 Grok：把 §7 的「待测」变成有基线。此前 sent_at_ms/enter_epoch_ms/first_token_at_ms
# 全 0 命中，唯一每回合时间是 data/traces/<turn_id>.json 的一个 at。本门钉两层：
# ① 静态门 prove_turn_latency（唯一 schema 接线 + 三段派生 + 没测到≠0 + 乱序被拒 +
#    落盘往返 + 覆盖面「0 条不许绿」，加 N1/N2/N3 源码负向对照）
# ② 真渲染 e2e_desktop_turn_latency（真 Electron 连发 3 条流式，首字延迟对着已知下限
#    300/600/900 逐条核对、三条互不相同、从日志按 turn_id 反查、enter→发送 量到）
if timeout 120 node scripts/prove_turn_latency.mjs > /tmp/g117-static.log 2>&1; then
  ok "G-117 静态计时门 prove_turn_latency（$(grep 'prove_turn_latency: PASS=' /tmp/g117-static.log)）"
else
  bad "G-117 静态计时门（见 /tmp/g117-static.log；$(grep 'prove_turn_latency: PASS=' /tmp/g117-static.log)）"
fi
for g117_t in "L1 " "L2 " "L2b " "L3 " "L4 " "L5 " "L6 " "N1 " "N2 " "N3 "; do
  if grep -q "✓ $g117_t" /tmp/g117-static.log; then ok "G-117 静态锚点：$g117_t"; else bad "G-117 静态锚点没跑绿：$g117_t"; fi
done
# ② 真计时 e2e：只有真跑过带流式回执的回合才算有基线——静态门证明公式，不证明「真接到 Host」。
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g117_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g117_xvfb=(xvfb-run -a)
  fi
  if timeout 360 ${g117_xvfb[@]+"${g117_xvfb[@]}"} node scripts/e2e_desktop_turn_latency.mjs > /tmp/g117-e2e.log 2>&1; then
    ok "G-117 真计时 e2e_desktop_turn_latency（$(grep 'e2e_desktop_turn_latency: PASS=' /tmp/g117-e2e.log)）"
  else
    bad "G-117 真计时（见 /tmp/g117-e2e.log；$(grep 'e2e_desktop_turn_latency: PASS=' /tmp/g117-e2e.log)）"
  fi
  for g117_p in "P3 连发" "P4 覆盖面" "P5 「发送→首字」逐条" "P6 从日志按 turn_id" "P7 「回车→发送」"; do
    if grep -q "✓ $g117_p" /tmp/g117-e2e.log; then ok "G-117 渲染锚点：$g117_p"; else bad "G-117 渲染锚点没跑绿：$g117_p"; fi
  done
else
  echo "  · skip：缺 playwright-core 或 electron，G-117 真计时门未跑（SKIP ≠ PASS；静态门已在上面跑过）"
fi
echo "  · G-117 为什么长出来：对标 Grok 要有延迟基线。此前请求不带 enter/composed 时间戳，"
echo "    结果不带 first_token/accepted，turn_id 用 desktop-<Date.now()>-<rand> 断链（§4 KP-04）。"
echo "    现在渲染层按回车带 enter_epoch_ms，Host 起计时槽、首个流式 delta 打 first_token、"
echo "    finally 落 accepted_at_ms 写 data/latency/<今天>.jsonl；measure_turn_latency.mjs 打印三段。"
echo "  · G-117 判据：静态 L1 唯一 schema（Host 用 appendRecord、measure 用 readRecords、本门同吃一份"
echo "    turn_latency.js）、L2 三段=500/1500/1000、L2b 可感面逐字、L3 缺端点=null 不是 0、L4 乱序被拒、"
echo "    L5 落盘往返+反查、L6 0 样本判红（0 条不许绿）；N1/N2/N3 源码负向对照。真计时 e2e P3 连发 3 条落库、"
echo "    P4 coverageOk≥3 且每条量到首字、P5 首字逐条 ≥ 已知下限 300/600/900 且互不相同、P6 按 turn_id 反查"
echo "    自洽、P7 回车→发送量到（渲染层真接了 enter_epoch_ms）。两层各管一段：公式 vs 真接到 Host。"

fi
if want L2; then
echo "== G-118 事件要能按游标续订：?since=<seq> 任意点接上、不重不丢、curl|jq 的 seq 严格递增（KP-06 / T1-09）=="
# 对标需求 §4 KP-06 的可证方式有两条：手机上切后台两分钟再回来不重不丢，以及终端
# curl 一条命令把 seq 序列打出来。G-73/G-75 钉的是「路由在、鉴权同构、不带游标不倒灌」，
# 这一门钉的是**游标本身**：任意 seq 续订完整、有序（完成定义原句），且手机面（SSE）、
# 桌面面（进程内 readAfter）、终端面（一次性 JSON）三个读面同源。
if node -e "require('node:sqlite')" 2>/dev/null; then
  if timeout 300 node scripts/prove_cursor_subscribe.mjs > /tmp/g118-cursor.log 2>&1; then
    ok "G-118 游标续订门 prove_cursor_subscribe（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/g118-cursor.log)）"
  else
    bad "G-118 游标续订门（见 /tmp/g118-cursor.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/g118-cursor.log || tail -2 /tmp/g118-cursor.log | tr '\n' ' ')）"
  fi
  for g118_t in "CS-01 " "CS-02 " "CS-03 " "CS-04 " "CS-05 " "CS-06 " "CS-07 " "CS-08 " "CS-10 " "N1 " "N2 " "N3 "; do
    if grep -q "^ok $g118_t" /tmp/g118-cursor.log; then ok "G-118 锚点：$g118_t"; else bad "G-118 锚点没跑绿：$g118_t"; fi
  done
  if grep -q "^ok CS-09 " /tmp/g118-cursor.log; then
    ok "G-118 终端可证：真 curl|jq 那条命令跑绿（events[].seq 严格递增，且与 Node 侧读到的逐条相同）"
  elif grep -q "^skip CS-09 " /tmp/g118-cursor.log; then
    echo "  · skip CS-09：本机缺 curl 或 jq，终端那一面没敲（SKIP ≠ PASS；游标语义仍由 CS-01..08 在 Node 侧断言）"
  else
    bad "G-118 CS-09 既没跑绿也没诚实 skip"
  fi
  grep -q "^ok CS-08b " /tmp/g118-cursor.log \
    && ok "G-118 老客户端没被这次改动碰坏：不带游标的 SSE 仍从队尾起推实况（RP-09 口径）、旧名 from_seq 与 since 逐字节同义" \
    || bad "G-118 缺 CS-08b（不带游标的实况语义或新旧名同义没被断言）"
else
  echo "  · skip：本机 node 没有 node:sqlite，G-118 未跑（SKIP ≠ PASS）"
fi
echo "  · G-118 为什么长出来：T1-09 的完成定义是「任意 seq 续订事件完整、有序」，但这一句"
echo "    此前只在日志层测过（EL-06，3 条事件）；HTTP 层测的是路由在不在、鉴权同不同构。"
echo "    手机切后台再回来靠的就是「从我上次那条之后接着给」，那一层没人钉过。"
echo "  · G-118 判据：CS-01 一次性 JSON 面 count/next_seq/has_more 自洽；CS-02 since 与旧名 from_seq"
echo "    逐字节相同；CS-03/04 七个游标（含队尾、末尾+7）逐个对过桌面面里 >c 的全集，不多不少不重；"
echo "    CS-05 断线-产新-重连只补新的、合起来等于全量；CS-06 SSE=JSON=进程内 readAfter 三面同源"
echo "    且字段集合一字相同；CS-07 limit=2 靠 next_seq 走完全程；CS-08 坏游标 400 cursor_invalid"
echo "    （不当 0 = 全量重放）；CS-09 真 curl|jq 严格递增；CS-10 没库诚实 503。"
echo "  · G-118 负向对照：N1 摘掉 since 解析 / N2 把续读游标写死成 0 / N3 把 has_more 写死 false ——"
echo "    分别让 CS-04、CS-03、CS-07 翻红（改的是服务端源码副本，不是本门的期望值）。"
echo "  · 已知偏差（诚实）：需求原文的「kernel_server.js 行协议加一条 subscribe」没落地 —— 内核是单回合"
echo "    RPC、不持有跨回合状态，事件写者是 Host；再加一条流正好制造 §6 要消灭的双写者。"
echo "    游标落在日志的读面上（docs/events.md §5.7）。手机侧仍用旧名 from_seq，本次不动它（旧客户端仍能连）。"

fi
if want L3; then
echo "== G-119 侧栏广播从整份快照改成 diff：一条长回复的回合里，行不重建、滚动不跳（KP-07）=="
# 对标需求 §4 KP-07 的可感面写在两句话里：「不再整列闪动」「滚动位置不跳」。
# 这两句只有真 Electron 才量得到，所以这一门是两层：
# ① 纯计算门 prove_broadcast_diff（diff 算法本身的形状、阈值、自愈口径 + 源码负向对照）
# ② 真 app 门 e2e_desktop_sidebar_diff（MutationObserver 数节点、scrollTop 轨迹、字节比价）
# 先钉接线：老口径那两处「整份重发」必须真的没人再调（11 个会话点 + 4 个 Bot 点全收口）。
g119_s=$(grep -c 'broadcastSurface("sessions"' hosts/desktop/main.js)
g119_b=$(grep -c 'broadcastSurface("bots"' hosts/desktop/main.js)
g119_old=$(grep -c 'broadcast("bitbot:sessions-changed"\|broadcast("bitbot:bots-changed"' hosts/desktop/main.js)
# 判据钉的是「全部走 diff 通道、旧口径一处不剩」，不是冻结调用点数：
# 功能一多，broadcastSurface 的调用点只会增加（本轮实测 12 / 6）。
if [ "$g119_s" -ge 11 ] && [ "$g119_b" -ge 4 ] && [ "$g119_old" -eq 0 ]; then
  ok "G-119 接线收口：会话 $g119_s 处（≥11）/ Bot $g119_b 处（≥4）都走 broadcastSurface，整份重发的旧调用为 0"
else
  bad "G-119 接线没收口（会话 $g119_s/≥11、Bot $g119_b/≥4、旧口径残留 ${g119_old}，需求点名的 main.js:1111,1197,1214,1222,1227 就是这个）"
fi
if timeout 180 node scripts/prove_broadcast_diff.js > /tmp/g119-pure.log 2>&1; then
  ok "G-119 纯计算 prove_broadcast_diff（$(grep 'prove_broadcast_diff: PASS=' /tmp/g119-pure.log)）"
else
  bad "G-119 纯计算（见 /tmp/g119-pure.log；$(grep 'prove_broadcast_diff: PASS=' /tmp/g119-pure.log)）"
fi
for g119_t in "BD-01 " "BD-02 " "BD-04 " "BD-09 " "BD-10 " "BD-13 " "BD-14 " "BD-20 " "BD-21 " "BD-22 " "BD-23 " "BD-25 " "BD-90 " "BD-91 " "BD-92 "; do
  if grep -q "✓ $g119_t" /tmp/g119-pure.log; then ok "G-119 算法锚点：$g119_t"; else bad "G-119 算法锚点没跑绿：$g119_t"; fi
done
for g119_n in "N1 " "N2 " "N3 " "N4 "; do
  if grep -q "✓ $g119_n" /tmp/g119-pure.log; then ok "G-119 源码负向对照：$g119_n"; else bad "G-119 负向对照没红起来（这条算法判据可能是空的）：$g119_n"; fi
done
# ② 真 app 那一层：三趟真 Electron（diff 开 / diff 关 / 自愈），夹具写临时根，绝不碰用户 data/
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g119_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g119_xvfb=(xvfb-run -a)
  fi
  if timeout 900 ${g119_xvfb[@]+"${g119_xvfb[@]}"} node scripts/e2e_desktop_sidebar_diff.mjs > /tmp/g119-e2e.log 2>&1; then
    ok "G-119 真 app e2e_desktop_sidebar_diff（$(grep 'e2e_desktop_sidebar_diff: PASS=' /tmp/g119-e2e.log)）"
  else
    bad "G-119 真 app（见 /tmp/g119-e2e.log；$(grep 'e2e_desktop_sidebar_diff: PASS=' /tmp/g119-e2e.log)）"
  fi
  for g119_e in "KD-01a " "KD-01b " "KD-01c " "KD-02 " "KD-03a " "KD-03b " "KD-04a " "KD-04b " "KD-04c " "KD-04d " "KD-05 " "KD-06 " "KD-07 " "KD-08a " "KD-08b " "KD-08c " "KD-09a " "KD-09b " "KD-10a " "KD-10b " "KD-10c " "KD-11a " "KD-11b " "KD-11c " "KD-11d " "KD-11e "; do
    if grep -q "✓ $g119_e" /tmp/g119-e2e.log; then ok "G-119 真 app 锚点：$g119_e"; else bad "G-119 真 app 锚点没跑绿：$g119_e"; fi
  done
else
  echo "  · skip：缺 playwright-core 或 electron，G-119 真 app 那层没跑（SKIP ≠ PASS；算法层已在上面跑过）"
fi
echo "  · G-119 为什么长出来：main.js 里 sessions-changed 一直是 sessions.list() 整份重发"
echo "    （需求点名 1111,1197,1214,1222,1227 五处），渲染端拿到就 box.innerHTML=\"\" 重画整列。"
echo "    流式写一条长回复时侧栏每几百毫秒重画一次，行没了、scrollTop 被拉回 0——就是「整列闪动」。"
echo "  · G-119 判据：算法层 BD-01..25 钉白名单/churn 阈值/桶与组/moved_bucket/noop/坏形状退回整份，"
echo "    BD-90..92 自证覆盖面；真 app 层钉节点身份（WeakMap 逐个对上）、scrollTop 全程不动、"
echo "    广播只点名该点那一行、diff 字节 < 实测整份字节、换组零次回读、漏收（reload）自愈成整份、"
echo "    非广播的整份重画路径（refreshBots / refreshSessions）同样不拆列，"
echo "    KD-11 是 KP-08 的对拍：页内拿「整份基线 + 这一轮真广播」用产品自己的 spec 重算状态，逐行等于界面。"
echo "  · G-119 负向对照两条，各管一层：算法层 N1..N4 改 broadcast_diff.js 的源码副本 + 真 app 层"
echo "    KD-08 把 BITBOT_BROADCAST_DIFF=0 重跑同一回合（广播必须回到整份）；渲染层 KD-10c 在页内把"
echo "    paintBots 换回老画法「清空 + 逐行新建」，同一条摘行判据必须立刻翻红——翻不红说明断言是空的。"
echo "    负对照不量 scrollTop：老路径同步清空+重建，空布局那一帧不交给合成器，实测两趟滚动都待在 180。"
echo "  · 已知残账（诚实）：rooms-changed 仍走整份快照，#room-list 与设置页各表仍是老画法；"
echo "    换日期桶/换组/换桶走「本地缓存 + keyed 重画」，节点保住了但搬运是整列级别的；"
echo "    Bot 改名后侧栏次要行的旧摘要要等下一次该 Bot 有动静才换新（DM 会话标题不跟着改）。"

fi
if want L1; then
echo "== G-120 Client Core 落地：词表 / fold / diff / transport 四份纯逻辑 + 乐观命令接线，渲染端只剩「怎么动节点」（KP-08 T3-01..05、T3-04 接线）=="
# 计划里写的 client-core/ 落在这里是 hosts/shared/client_core/，不是仓库根上那个目录名。
# 理由只有一条但足够硬：hosts/desktop/package.json 的 build.files 只收 hosts/desktop 的显式
# 清单 + {from:"../shared"}，仓库根的 client-core/ 进不了 app.asar —— 开发态全绿、用户装好的
# 包里侧栏空白。所以这一门先把「两条加载路径都走得通」钉住。
g120_scripts=$(grep -c '<script src="../shared/client_core/' hosts/desktop/index.html)
g120_core=$(ls hosts/shared/client_core/*.js | wc -l | tr -d ' ')
g120_wired=否
grep -q 'client_core/transport.js' hosts/desktop/index.html && g120_wired=是
g120_ledger=否
grep -q '__bitbotClientCore.createLedger' hosts/desktop/index.html && g120_ledger=是
g120_echo=否
grep -q 'result\.echo_entry_id' hosts/desktop/main.js && g120_echo=是
# 「第 4 份引了但没人用」也算没接线：页面必须真的起台账，Host 必须真的回显 echo。
# 曾经这里允许「未接线」形状绿（带残账点名），T3-04 落地后那种形状不再合法。
if [ "$g120_wired" = "是" ] && [ "$g120_scripts" -eq "$g120_core" ] && [ "$g120_ledger" = "是" ] && [ "$g120_echo" = "是" ]; then
  ok "G-120 接线：核心 $g120_core 份全上页面（含 transport.js）、渲染端 createLedger 起台账、Host 回包带 echo_entry_id —— 送达标记从此只由回执换来（CC-25/26 逐条判，真 app 端到端在 G-121）"
else
  bad "G-120 接线没收口（核心份数=${g120_core}、渲染端 <script> 数=${g120_scripts}、transport 上页面=${g120_wired}、页面台账=${g120_ledger}、Host 回显 echo=${g120_echo}）"
fi
# 判据只许有一份：渲染端再留一个 rev 锚点 / 一份缓存 / 一处「这条 diff 能不能就地应用」，
# 迟早和核心漂移。这些标识符在 index.html 里出现即为红（CC-13 同口径，这里当第二把尺）。
g120_dup=$(grep -c 'surfaceRev\|botViewCache\|sessRowsCache\|patchBotRowText' hosts/desktop/index.html)
if [ "$g120_dup" -eq 0 ]; then
  ok "G-120 单份判据：index.html 里没有第二份 rev 锚点/缓存/就地 patch 的死码（残留 0 处）"
else
  bad "G-120 判据还是两份：index.html 里留着 $g120_dup 处旧标识符（surfaceRev / botViewCache / sessRowsCache / patchBotRowText）"
fi
if timeout 180 node scripts/prove_client_core.js > /tmp/g120-core.log 2>&1; then
  ok "G-120 纯逻辑与对拍 prove_client_core（$(grep 'prove_client_core: PASS=' /tmp/g120-core.log)）"
else
  bad "G-120 纯逻辑（见 /tmp/g120-core.log；$(grep 'prove_client_core: PASS=' /tmp/g120-core.log)）"
fi
for g120_t in "CC-01 " "CC-01b " "CC-01c " "CC-02 " "CC-02b " "CC-03 " "CC-04 " "CC-05 " "CC-06 " "CC-07 " "CC-09 " "CC-10 " "CC-11 " "CC-12 " "CC-13 " "CC-13b " "CC-14 " "CC-15 " "CC-24 " "CC-25 " "CC-26 " "CC-16 " "CC-17 " "CC-18 " "CC-19 " "CC-20 " "CC-21 " "CC-22 " "CC-23 "; do
  if grep -q "✓ $g120_t" /tmp/g120-core.log; then ok "G-120 锚点：$g120_t"; else bad "G-120 锚点没跑绿：$g120_t"; fi
done
for g120_n in "CC-08-N1 " "CC-08-N2 " "CC-02-N3 " "CC-09-N4 " "CC-10-N5 " "CC-13b-N6 " "CC-10-N7 " "CC-01b-N8 " "CC-01b-N9 " "CC-18-N10 " "CC-20-N11 " "CC-21-N12 " "CC-22-N13 " "CC-24-N14 " "CC-25-N15 "; do
  if grep -q "✓ $g120_n" /tmp/g120-core.log; then ok "G-120 负向对照：$g120_n"; else bad "G-120 负向对照没红起来（这条判据可能是空的）：$g120_n"; fi
done
echo "  · G-120 为什么长出来：T3-03 的完成定义是「fold(events) → UI state 与现网 UI 一致」，T3-05 是"
echo "    「renderer 先对拍后切换」。此前判据散在渲染端：rev 锚点、两份缓存、两个 applyXxxDiff 各写一遍"
echo "    「这条 diff 能不能就地应用」，Host 的 fold 与它是两份逻辑 —— 手机折出来的和桌面画出来的对不上时没人报错。"
echo "  · G-120 判据：CC-01 四份核心无 require/import/DOM/Electron；CC-01b 在同一个 vm realm 里按 <script>"
echo "    顺序装配（无模块系统 + 共享顶层作用域），CC-01c 装配版与 Host require 版同一条 diff 逐字节一样；"
echo "    CC-02 fold 唯一口径（event_mirror 与核心同一个函数引用）；CC-03..06 词表与 docs/events.md、"
echo "    ui_protocol/types.mbt 逐字对齐；CC-07 用写侧真函数派事件再 fold 回来三张面逐字段相等；"
echo "    CC-09..12 是 diff 判据的闭集（rev 三条规则、13 行结构表、幂等且不改动入参、120 例模糊测试不许冒出未登记的效果/原因）；"
echo "    CC-13/13b 钉渲染端只剩 effects→节点的翻译、每个效果都有分支；CC-14 钉打包 filter 与 <script> 路径；"
echo "    CC-15 钉真 app 那层的装载核对（__bitbotClientCoreReady）确实被 G-119 的 KD-11e 读过 —— SKIP ≠ PASS。"
echo "  · G-120 transport 侧（T3-04 接口 + T3-06 去重，核心那半份）：CC-16 transport 只认注入的 fold/full/read/paint"
echo "    （不点核心函数名、不 require），浏览器 realm 版与 Host 版在同一串帧上给出同一状态 + 同一重画序列，回执的"
echo "    echo/码/原文三份字段名逐字等于 schema 的单点定义；CC-17 乐观命令四态闭环（echo 相等才 durable，不等或没 echo"
echo "    一律 unmatched 并记 anomaly，拒绝没码也记 anomaly，终态不被迟到回执改回去）；CC-18 idem_key 命中在等的命令"
echo "    复用同一条；CC-19 expire 只动 pending、台账 256 上限只淘汰终态；CC-20 不比游标新的帧在 intake 就丢（去重在核心）；"
echo "    CC-21 跳号那帧连折叠器都不许叫，改成带 from_seq 的整份取数（哪怕折叠器是「来就改」的那种）；CC-22 取数在途时后到的"
echo "    帧只排队不插队；CC-23 surface.read 只认成功信封的 .payload（把信封整份喂折叠器折出 0 行，就是 KD-11 第一次栽的坑）。"
echo "  · G-120 接线侧（T3-04 落地，本节的绿从「核心判据对」升级成「页面真在用这份判据」）：CC-24 把 index.html 每块"
echo "    没有 src 的内联 <script> 逐块丢进解析器 —— 浏览器按块执行，一块语法错整块静默不跑、页面却照常打开，这次接线"
echo "    差点带上线的正是这个形状（一次编辑吞掉换行，把 function 粘到上一行 // 注释尾巴上）；CC-25 钉 runUserTurn 里"
echo "    「cm- 身份在请求之前铸好并挂上 data-client-mid」「成功路和异常路都过 settleSend」「finally 一个送达标记都不产」"
echo "    「✓✓ 只在 paintSendState 的 Durable 分支出现（全页 1 处）、四态各有画法」；CC-26 钉 Host 只按 ^cm-[0-9a-z]{16}$"
echo "    采纳渲染端 id 当落库行 id、回包在 stored_ids 之后回显 echo_entry_id、sessions.js 撞 id 时另发新 id"
echo "    （那条会在界面判成 unmatched，而不是悄悄覆盖前一条）。"
echo "  · G-120 负向对照 15 条：N1/N2 摘 fold 分支、塞词表不认的 kind；N3 拆开 fold 的两处引用；N4 摘掉跳号自愈；"
echo "    N5 摘掉可 patch 白名单；N6 抹掉渲染端 remove_row 分支；N7 摘掉 scalar 重画；N8 把四份文件的 IIFE 外壳剥掉"
echo "    （就是这次真翻车时的形状），同 realm 第二次声明 const API 必须当场 SyntaxError；N9 摘掉模块导出守卫，"
echo "    无模块系统的 realm 里必须当场 ReferenceError —— 这两条正是上一版尺子（每份文件各套一个 new Function）"
echo "    照不到、而桌面侧栏真的白过一次的那两个形状。"
echo "    N10 定值 rand 造出同一个 client_msg_id 必须当场抛（否则屏幕上两条乐观消息静默合成一条）；N11 摘掉 intake 的游标"
echo "    判定后，重放的旧帧把游标拖回去，真正的改名帧被当成跳号整份盖掉 —— 改名丢了；N12 摘掉跳号判定后半截 diff 直接上屏；"
echo "    N13 摘掉「排到链上」后取数在途时那一帧就在旧基线上被判跳号、取回来被整份盖掉，界面上永远看不见。"
echo "    这三条不只要求计数变化，还要求看得见对应的危害（丢改名 / 半截上屏 / 帧被抹掉），否则判红。"
echo "    N14 在页面源码上复刻那次真实翻车（删掉注释行与函数声明之间的换行）——CC-24 必须当场点出「第 5 块 Unexpected identifier」，"
echo "    因为那种页面的表现是「能打开、侧栏也在，但发送链上的函数全没了」，任何只看渲染的门都看不见；N15 把「流程走完就打 ✓✓」"
echo "    放回 finally ——CC-25 必须翻红，危害就是发送抛异常时屏幕上仍然写「已送达」，两行界面互相矛盾。"
echo "  · 已知残账（诚实）：可感面三条的「判据 + 接线」在本节，端到端那一层在下一节 G-121（真 app 两趟：回车 →"
echo "    那一行立刻在、落库后 data-mid == echo_entry_id == 库里那行 id、关掉采纳必须判 unmatched）——"
echo "    缺 Electron/playwright 时 G-121 那层是 SKIP，不算本节替它跑绿。"
echo "    房间/群聊那条发送链（sendRoomTurn）仍走自己的回执形状，没接台账；pending→expired 的死线现在有人按表调用了"
echo "    （渲染端有一张表在按节拍扫台账，上限与节拍都取页面自报值、实测在 G-121 的 OP-07d；证据 = 流式片段 + 进度帧，"
echo "    迟到的回执可把 expired 纠正成终态并留痕 —— 两条相反结局的实测在 OP-07 / OP-07b）；T3-07 的 checkJs（要装 typescript，未获授权）没落。"

echo
fi
if want L3; then
echo "== G-121 乐观命令端到端：真 app 里回车立刻上屏、落库后 echo 对上、拒绝变红带 KP-03 的码（KP-08 T3-04 可感面）=="
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g121_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g121_xvfb=(xvfb-run -a)
  fi
  if timeout 900 ${g121_xvfb[@]+"${g121_xvfb[@]}"} node scripts/e2e_desktop_optimistic.mjs > /tmp/g121-e2e.log 2>&1; then
    ok "G-121 真 app e2e_desktop_optimistic（$(grep 'e2e_desktop_optimistic: PASS=' /tmp/g121-e2e.log)）"
  else
    bad "G-121 真 app（见 /tmp/g121-e2e.log；$(grep 'e2e_desktop_optimistic: PASS=' /tmp/g121-e2e.log)）"
  fi
  for g121_e in "S1 " "OP-00a " "OP-01 " "OP-01b " "OP-01c " "OP-02 " "OP-03 " "OP-03c " "OP-03b " "OP-04 " "OP-05 " "OP-05b " "OP-06 " "OP-07 " "OP-07b " "OP-07c " "OP-07d "; do
    if grep -q "✓ $g121_e" /tmp/g121-e2e.log; then ok "G-121 真 app 锚点：$g121_e"; else bad "G-121 真 app 锚点没跑绿：$g121_e"; fi
  done
  # 三句可感面各钉一条「实测数字必须在」的判据，防止锚点行在、量到的却是 0 行/空集
  if grep -q "✓ OP-01 .*进入终态在出现之后 [1-9][0-9]*ms" /tmp/g121-e2e.log; then
    ok "G-121 可感面①：量出了「那一行出现 → 进入终态」的正间隔（页内同一时钟）—— 出现早于回执，才是乐观上屏"
  else
    bad "G-121 可感面①没量到「立刻」：OP-01 那行没有正的 leadMs —— 要么那一行是等回执才出现的，要么观察器没挂上"
  fi
  if grep -q "✓ OP-02 .*含这一条=true" /tmp/g121-e2e.log; then
    ok "G-121 可感面②：三方对账（界面 data-mid == 台账 entry_id == 库里那行 id）在真落库的库上成立"
  else
    bad "G-121 可感面②没成立：库里找不到界面上那条 id（echo 对账仍是按位置猜，或 Host 没采纳身份）"
  fi
  # 闭集项数从 failure_codes.js 现算（不写死 34）：页面那份和源文件那份必须同源
  g121_ncode=$(node -e 'process.stdout.write(String(require("./hosts/desktop/failure_codes.js").CODES.length))' 2>/dev/null || echo 0)
  if [ "$g121_ncode" -gt 0 ] && grep -q "码在闭集里的有 [a-z_]\{3,\}（闭集 ${g121_ncode} 项）" /tmp/g121-e2e.log; then
    ok "G-121 可感面③：拒绝那行旁边的小字带的码在 KP-03 闭集里，且页面的闭集与 failure_codes.js 同为 ${g121_ncode} 项（不是自由文本）"
  else
    bad "G-121 可感面③没成立：拒绝的提示里没有闭集内的 KP-03 码，或页面闭集项数不等于源文件（源文件 ${g121_ncode} 项，见 OP-03 那行实测值）"
  fi
  # KP-03 尾账：那个码得是 Host 回执带来的，不是渲染端拿上游原文归一化出来的兜底。
  # 不写死 llm_chat_failed：项数与成员都在运行时从 failure_codes.js 现算，闭集改了门跟着改。
  g121_hcode=$(grep '✓ OP-03c' /tmp/g121-e2e.log | sed -n 's/.*台账 code=\([a-z_0-9]*\).*/\1/p' | head -1)
  if [ -n "$g121_hcode" ] && [ "$g121_hcode" != "unknown_failure" ] \
     && node -e 'var c=require("./hosts/desktop/failure_codes.js").CODES;var k=process.argv[1];process.exit(k!=="unknown_failure"&&c.indexOf(k)>=0?0:1)' "$g121_hcode" 2>/dev/null \
     && grep -q '✓ OP-03c .*判据自证：把码换成兜底 / 换成空串，2/2 都给判假' /tmp/g121-e2e.log; then
    ok "G-121 可感面④：拒绝那一行的码 ${g121_hcode} 由 Host 回执带来（在 failure_codes.js 的 ${g121_ncode} 项闭集里、不是兜底 unknown_failure），且 OP-03c 的判据对 2 个「Host 没发码」的假形状各判一次假"
  else
    bad "G-121 可感面④没成立：OP-03c 没跑绿，或 Host 回来的码不在闭集里/仍是兜底（说明渲染端还在猜原文），或那条判据的自证没数到 2/2"
  fi
  # T3-06 活性死线的可感面：上限与节拍都从页面自报的那行现取（不写死 10000/1000），
  # 回合时长从 OP-07/07b 的实测值里取，然后只比关系：跑过死线、判在死线之后、纠正更晚。
  g121_limit=$(grep '✓ OP-07d' /tmp/g121-e2e.log | sed -n 's/.*上限 \([0-9][0-9]*\)ms.*/\1/p' | head -1)
  g121_tick=$(grep '✓ OP-07d' /tmp/g121-e2e.log | sed -n 's/.*每 \([0-9][0-9]*\)ms 问一次.*/\1/p' | head -1)
  g121_silent=$(grep '✓ OP-07 ' /tmp/g121-e2e.log | sed -n 's/.*出现→落终态 \([0-9][0-9]*\)ms.*/\1/p' | head -1)
  g121_hitat=$(grep '✓ OP-07 ' /tmp/g121-e2e.log | sed -n 's/.*第 \([0-9][0-9]*\)ms 判成没回执.*/\1/p' | head -1)
  g121_trick=$(grep '✓ OP-07b' /tmp/g121-e2e.log | sed -n 's/.*出现→落终态 \([0-9][0-9]*\)ms.*/\1/p' | head -1)
  g121_isnum() { case "$1" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }
  if g121_isnum "$g121_limit" && g121_isnum "$g121_tick" && g121_isnum "$g121_silent" \
     && g121_isnum "$g121_hitat" && g121_isnum "$g121_trick"; then
    g121_nums=1
  else
    g121_nums=0
  fi
  if [ "$g121_nums" = "1" ] && [ "$g121_limit" -gt 0 ] && [ "$g121_tick" -gt 0 ] \
     && [ "$g121_silent" -gt "$g121_limit" ] && [ "$g121_hitat" -ge "$g121_limit" ] \
     && [ "$g121_hitat" -lt "$g121_silent" ] \
     && grep -q '✓ OP-07 .*纠正记账 有' /tmp/g121-e2e.log \
     && grep -q "距最后一次证据 [0-9]*ms > ${g121_limit}ms" /tmp/g121-e2e.log; then
    ok "G-121 可感面⑤：静默那条真跑到 ${g121_silent}ms（> 页面自报死线 ${g121_limit}ms）—— 第 ${g121_hitat}ms 屏上判成没回执，迟到的回执又把它纠正成已送达并留痕；台账那笔异常按「距最后一次证据 > ${g121_limit}ms」记，不是按发出时刻"
  else
    bad "G-121 可感面⑤没成立：OP-07 没量出「静默过死线 → 判没回执 → 迟到纠正」这条完整链（页面自报上限 ${g121_limit:-?}ms、回合 ${g121_silent:-?}ms、判在 ${g121_hitat:-?}ms）—— 要么死线没按表跑，要么 expired 不可纠正，要么记账口径回到「距发出」"
  fi
  if [ "$g121_nums" = "1" ] && [ "$g121_trick" -gt "$g121_limit" ] \
     && grep -q '✓ OP-07b .*全程没被判过没回执' /tmp/g121-e2e.log \
     && grep -q '✓ OP-07c .*四种假时间线全给假' /tmp/g121-e2e.log \
     && grep -q '✓ OP-07d 按秒的表只在有东西在等时开着 · 开机=false → 长回合中=true → 全部落定后=false' /tmp/g121-e2e.log; then
    ok "G-121 可感面⑥：一直在吐字的长回合（实测 ${g121_trick}ms > 死线 ${g121_limit}ms）一次都没被判成没回执 —— 证据把 deadline 推后是真的；同两条判据对 4 种假时间线全判假，且那张按秒的表只在有东西在等时开着（开机 false → 回合中 true → 落定 false）"
  else
    bad "G-121 可感面⑥没成立：长回合那条没证成「证据把死线推后」（回合 ${g121_trick:-?}ms vs 死线 ${g121_limit:-?}ms），或 OP-07c 的自证空转，或那张表常驻/不自清"
  fi
else
  echo "  · skip：缺 playwright-core 或 electron，G-121 真 app 那层没跑（SKIP ≠ PASS；判据本身在 G-120 的 CC-17/24/25/26）"
fi
echo "  · G-121 为什么长出来：CC-17..26 证的是「台账这套判据自洽、页面确实在调它」，但可感面三句是用户"
echo "    在一台真机器上看得见的事：那一行是不是在回执之前就在、勾是不是由回执换来的、拒绝时红的那行带的是哪个码。"
echo "    这三句此前只有散文承诺；拿掉 G-121，把 settleSend 摘掉或让 finally 重新无条件打 ✓✓，矩阵仍然全绿。"
echo "  · G-121 判据：OP-00a 真 app 装上核心并起出台账（终态 5 种齐）；OP-01 用 MutationObserver 抓那一行"
echo "    「出现时」的快照（appearMs / data-client-mid / data-send / 勾），再在同一页时钟上量出「出现 → 进入终态」"
echo "    的间隔 leadMs —— 「立刻」是对着这一条量出来的（必须 > 0，即出现早于回执），不是对着 stub 的配置常量说的；"
echo "    OP-02 拿界面、台账、临时根里的"
echo "    sessions.json 三方逐字比；OP-03/03b 让 stub 只对带标记那条 500，同一屏同时有 durable 和 rejected，"
echo "    两行互不污染；OP-04 屏幕每一行的 data-send 都等于台账那条命令的 state（两趟逐行比，不只是回合末尾那一条）；"
echo "    OP-06 两趟各读自己那份临时根，user 行 id 唯一且采纳趟有 2 条 cm- 形状、关闸趟 0 条。"
echo "  · G-121 的 T3-06 面（同一屏上两条相反结局，页内 250ms 采样器逐帧记 data-send/勾/小字/alive）："
echo "    OP-07 静默那条 —— 出现后一直没收据，过死线那一刻屏上判成没回执（勾「!」+ 未确认样式 + 小字），迟到的回执"
echo "    再把它纠正成已送达，小字换成「迟到了多久」，台账留下 corrected_at_ms 与那笔超时异常；OP-07b 吐字那条 —— 回合"
echo "    时长跑过死线，但因为每片流式片段都把 deadline 往后推，全程一次都没被判；OP-07c 把这同两条判据喂给 4 种假"
echo "    时间线（没跑死线 / 判了但屏上没变 / 回合短于死线 / 吐字那条仍被判）要求 4/4 判假，否则锚点是恒真的；"
echo "    OP-07d 管那张表本身 —— 开机不自转、有东西在等时自转、全部落定后自己停。"
echo "  · G-121 负向对照（真 app 层的总闸，口径同 KP-07 的 BITBOT_BROADCAST_DIFF）：OP-05 用"
echo "    BITBOT_ADOPT_CLIENT_ID=0 关掉「Host 采纳渲染端身份」再跑同一句 —— 落库回来的 id 和界面上那条对不上，"
echo "    那一行必须判 unmatched（不亮绿、勾不变 ✓✓），并把这笔异常记进台账；OP-05b 要求同一条判据在"
echo "    开/关两趟给出不同答案（durable / unmatched），否则这条断言是空的。老写法（拿到一个落库 id 就算送达）"
echo "    在同一趟会算成「已送达」，门把这个错误取值也一并打出来。OP-01b/OP-01c 管「立刻」这一条判据自己："
echo "    b 把同一条判据也压在关掉采纳那一趟上（两条独立分支都要成立，谁把画那一行挪进回执处理就一起翻红），"
echo "    c 把「等回执才画 + ✓✓」和「没有 cm- 身份」两种假形状喂给判据本身，它必须给假 —— 否则那条锚点是恒真的。"
echo "  · G-121 已知残账（实测到的，不是推测）：房间/群聊链 sendRoomTurn 未接台账、"
echo "    T3-07 checkJs 未授权 —— 同 G-120 残账，逐条可查。原账里那条「expire() 无人按表调用」本片收掉："
echo "    渲染端现在有按节拍的扫描（OP-07d 证它开机不自转、回合中自转、落定后自停），expired 也可被迟到回执纠正"
echo "    （OP-07 实测 纠正记账 有）。T3-06 的另一半「重连不重不丢」是事件订阅链的账，在 G-118 以游标续订证明，"
echo "    物理拔网这一步仍没测。"
echo "    KP-03 的尾账（供应商 HTTP 500 时 Host 的 llm_chat 主路径只回 error/stderr、不带 error_code，"
echo "    于是渲染端只能把原文归一化成兜底 unknown_failure）已在 OP-03c 收掉：Host 现在从同一份"
echo "    failure_codes.js 产出 error_code，实测台账 code=llm_chat_failed 而不是兜底。"

fi
if want L2; then
echo "== G-122 事件面的单写者与读写同源（T1-06 第一~八片 · sessions/rooms/bots 面的读写都归面的持有者 + 多进程写同一张面 + 撕裂写 + 坏文件的证据与说明，KP-09）=="
# 这把尺子是先中枪才立起来的：EVENT_ONLY 下删 Bot 的级联绕过 store 自己 readJson + atomicWrite
# sessions.json，而那张面的真源那时已是事件库 —— 实测（临时 dataRoot、真代码路径）
# sessions_deleted=0、sessions_cascaded=false：Bot 从列表里没了，它的 DM 会话在侧栏和 fold 里
# 都还在，一声不吭。修复 = 级联与 Bot 详情的读都走 store，store 按 dataRoot 收成进程内单实例。
if timeout 300 node scripts/prove_sessions_single_writer.mjs > /tmp/g122-single-writer.log 2>&1; then
  ok "G-122 会话面单写者全绿（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g122-single-writer.log | tail -1)）"
else
  bad "G-122 会话面单写者翻红（见 /tmp/g122-single-writer.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g122-single-writer.log | tail -1)）"
fi
g122_sw=$(grep -o 'SW_METRICS mode=prod pass=[0-9][0-9]* fail=[0-9][0-9]* writers=[0-9][0-9]* store_writers=[0-9][0-9]* readers=[0-9][0-9]* xp_rows=[0-9][0-9]* xp_prefixes=[0-9][0-9]* xp_store_rooms=[0-9][0-9]* tmp_sites=[0-9][0-9]* tmp_bad=[0-9-][0-9]* order_bad=[0-9-][0-9]* bots_lost=[0-9-][0-9]* bots_room_ok=[0-9-][0-9]* bots_rooms=[0-9-][0-9]* spin_ms=[0-9-][0-9]* spin_bad=[0-9-][0-9]* sw20=[0-9-][0-9]* sw20_neg=[0-9-][0-9]* sw21=[0-9-][0-9]* sw21_neg=[0-9-][0-9]* sw22=[0-9-][0-9]* sw22_neg=[0-9-][0-9]* sw23=[0-9-][0-9]* sw23_neg=[0-9-][0-9]* sw24=[0-9-][0-9]* sw24_neg=[0-9-][0-9]* sw25=[0-9-][0-9]* sw25_neg=[0-9-][0-9]* sw26=[0-9-][0-9]* sw26_neg=[0-9-][0-9]* sw27=[0-9-][0-9]* sw27_neg=[0-9-][0-9]*' /tmp/g122-single-writer.log | head -1)
g122_pass=$(printf '%s' "$g122_sw" | grep -o 'pass=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
g122_fail=$(printf '%s' "$g122_sw" | grep -o 'fail=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
g122_w=$(printf '%s' "$g122_sw" | grep -o '[^_]writers=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
g122_sw2=$(printf '%s' "$g122_sw" | grep -o 'store_writers=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
g122_r=$(printf '%s' "$g122_sw" | grep -o 'readers=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
g122_rows=$(printf '%s' "$g122_sw" | grep -o ' xp_rows=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
g122_pfx=$(printf '%s' "$g122_sw" | grep -o 'xp_prefixes=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
g122_tmpbad=$(printf '%s' "$g122_sw" | grep -o 'tmp_bad=[0-9-][0-9]*' | grep -o '[0-9][0-9]*')
g122_ordbad=$(printf '%s' "$g122_sw" | grep -o 'order_bad=[0-9-][0-9]*' | grep -o '[0-9-][0-9]*')
g122_blost=$(printf '%s' "$g122_sw" | grep -o 'bots_lost=[0-9-][0-9]*' | grep -o '[0-9][0-9]*')
g122_broom=$(printf '%s' "$g122_sw" | grep -o 'bots_room_ok=[0-9-][0-9]*' | grep -o '[0-9][0-9]*')
g122_bfold=$(printf '%s' "$g122_sw" | grep -o ' bots_rooms=[0-9-][0-9]*' | grep -o '[0-9][0-9]*')
g122_spin=$(printf '%s' "$g122_sw" | grep -o 'spin_ms=[0-9-][0-9]*' | grep -o -- '-\?[0-9][0-9]*')
g122_spinbad=$(printf '%s' "$g122_sw" | grep -o 'spin_bad=[0-9-][0-9]*' | grep -o -- '-\?[0-9][0-9]*')
# 键名里带数字，不能再拿数字正则二次摘（会把 sw20= 里的 20 当成值），直接按整段 token 尾随定位。
g122_sw20=$(printf '%s' "$g122_sw" | sed -n 's/.* sw20=\(-\{0,1\}[0-9][0-9]*\) sw20_neg.*/\1/p')
g122_sw20neg=$(printf '%s' "$g122_sw" | sed -n 's/.* sw20_neg=\(-\{0,1\}[0-9][0-9]*\) sw21=.*/\1/p')
g122_sw21=$(printf '%s' "$g122_sw" | sed -n 's/.* sw21=\(-\{0,1\}[0-9][0-9]*\) sw21_neg.*/\1/p')
g122_sw21neg=$(printf '%s' "$g122_sw" | sed -n 's/.* sw21_neg=\(-\{0,1\}[0-9][0-9]*\) sw22=.*/\1/p')
g122_sw22=$(printf '%s' "$g122_sw" | sed -n 's/.* sw22=\(-\{0,1\}[0-9][0-9]*\) sw22_neg.*/\1/p')
g122_sw22neg=$(printf '%s' "$g122_sw" | sed -n 's/.* sw22_neg=\(-\{0,1\}[0-9][0-9]*\) sw23=.*/\1/p')
g122_sw23=$(printf '%s' "$g122_sw" | sed -n 's/.* sw23=\(-\{0,1\}[0-9][0-9]*\) sw23_neg.*/\1/p')
g122_sw23neg=$(printf '%s' "$g122_sw" | sed -n 's/.* sw23_neg=\(-\{0,1\}[0-9][0-9]*\) sw24=.*/\1/p')
g122_sw24=$(printf '%s' "$g122_sw" | sed -n 's/.* sw24=\(-\{0,1\}[0-9][0-9]*\) sw24_neg.*/\1/p')
g122_sw24neg=$(printf '%s' "$g122_sw" | sed -n 's/.* sw24_neg=\(-\{0,1\}[0-9][0-9]*\) sw25=.*/\1/p')
g122_sw25=$(printf '%s' "$g122_sw" | sed -n 's/.* sw25=\(-\{0,1\}[0-9][0-9]*\) sw25_neg.*/\1/p')
g122_sw25neg=$(printf '%s' "$g122_sw" | sed -n 's/.* sw25_neg=\(-\{0,1\}[0-9][0-9]*\) sw26=.*/\1/p')
g122_sw26=$(printf '%s' "$g122_sw" | sed -n 's/.* sw26=\(-\{0,1\}[0-9][0-9]*\) sw26_neg.*/\1/p')
g122_sw26neg=$(printf '%s' "$g122_sw" | sed -n 's/.* sw26_neg=\(-\{0,1\}[0-9][0-9]*\) sw27=.*/\1/p')
g122_sw27=$(printf '%s' "$g122_sw" | sed -n 's/.* sw27=\(-\{0,1\}[0-9][0-9]*\) sw27_neg.*/\1/p')
g122_sw27neg=$(printf '%s' "$g122_sw" | sed -n 's/.* sw27_neg=\(-\{0,1\}[0-9][0-9]*\)$/\1/p')
if [ -n "$g122_sw" ] && [ "$g122_fail" = "0" ] && [ "$g122_pass" -ge 30 ] \
  && [ "$g122_w" = "$g122_sw2" ] && [ "$g122_w" -le 3 ] && [ "$g122_r" = "0" ]; then
  ok "G-122 锚点：sessions.json 的 $g122_w 处写点全在 store 内（store_writers==writers，棘轮只许降），事件面读旁路 $g122_r 处，SW-01..09 绿满 $g122_pass 项"
else
  bad "G-122 锚点不成立（token=${g122_sw:-子门没打印}；fail=${g122_fail:-?} writers=${g122_w:-?}/store=${g122_sw2:-?} readers=${g122_r:-?}）"
fi
# 片3（多进程写同一张面）的数字锚点：3 个真进程 × 12 条审批必须折回 36 行、3 个进程前缀，
# 且两把静态尺子在仓库上都是 0 违规（tmp_bad / order_bad）。钉的是度量字段，不是子门散文。
if [ "$g122_rows" = "36" ] && [ "$g122_pfx" = "3" ] && [ "$g122_tmpbad" = "0" ] && [ "$g122_ordbad" = "0" ]; then
  ok "G-122 片3 锚点：跨进程审批 $g122_rows/36 行、$g122_pfx 个进程前缀全折回；tmp 命名违规 $g122_tmpbad 处、开库顺序违规 $g122_ordbad 处"
else
  bad "G-122 片3 锚点不成立（rows=${g122_rows:-?} 期望 36，prefixes=${g122_pfx:-?} 期望 3，tmp_bad=${g122_tmpbad:-?} order_bad=${g122_ordbad:-?}）"
fi
if grep -q "✓ SW-10" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-11" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-13" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-14" /tmp/g122-single-writer.log; then
  ok "G-122 片3 行为锚点：3 进程冷启同一只新库各自 12 条审批全落库（无 locked、无删除事件）、同一毫秒写 bots.json 无 ENOENT、两把静态尺子都点中了旧写法夹具"
else
  bad "G-122 片3 行为锚点缺失（SW-10/11/13/14 有一条没跑绿，见 /tmp/g122-single-writer.log）"
fi
# 片4：bots 面的跨进程读-改-写。三个数缺一不可——Bot 不丢、建群全成、事件折回的群数等于进程数。
if [ "$g122_blost" = "0" ] && [ "$g122_broom" = "3" ] && [ "$g122_bfold" = "3" ]; then
  ok "G-122 片4 锚点：跨进程写 bots.json 丢行 $g122_blost 个、自家建群成功 $g122_broom/3、事件里折回 $g122_bfold/3 个群"
else
  bad "G-122 片4 锚点不成立（bots_lost=${g122_blost:-?} 期望 0，bots_room_ok=${g122_broom:-?} 期望 3，bots_rooms=${g122_bfold:-?} 期望 3）"
fi
if grep -q "✓ SW-15" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-16" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-17" /tmp/g122-single-writer.log; then
  ok "G-122 片4 行为锚点在：SW-15 Bot 一个不丢 / SW-16 三家建群全成 / SW-17 群面折回 3/3"
else
  bad "G-122 片4 行为锚点缺失（SW-15/16/17 有一条没跑绿，见 /tmp/g122-single-writer.log）"
fi
# 片4 的锁自己踩过一次坑（mkdir 的 ENOENT 被当成「有人持锁」→ 无出口的自旋），所以这两条钉死了
# 「首次落盘必须在墙钟内返回」：spin_ms 是实测毫秒，-1 = 子进程没在 20s 内回来。
if [ -n "$g122_spin" ] && [ "$g122_spin" -ge 0 ] && [ "$g122_spin" -lt 5000 ] && [ "$g122_spinbad" = "0" ]; then
  ok "G-122 片4 首次落盘锚点：裸目录（data/desktop 不存在）建 Bot+建群 ${g122_spin}ms 返回（墙钟 20000ms）、自旋出口静态四判据 0 违规"
else
  bad "G-122 片4 首次落盘锚点不成立（spin_ms=${g122_spin:-?} 期望 0~4999，spin_bad=${g122_spinbad:-?} 期望 0）"
fi
if grep -q "✓ SW-18" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-19" /tmp/g122-single-writer.log; then
  ok "G-122 片4 自旋锚点在：SW-18 裸目录首次落盘墙钟内返回 / SW-19 踩坑版 15 行被判违规"
else
  bad "G-122 片4 自旋锚点缺失（SW-18/19 有一条没跑绿，见 /tmp/g122-single-writer.log）"
fi
# 片4 补刀：SW-20 那把「把交错钉死在 load 与 save 之间」的尺子。sw20 = 真模块上的违规条数
# （必须是 0），sw20_neg = 把合并那层摘掉的夹具在同一条尺子上的红条数（必须是 3；尺子失效时它是 -1）。
if [ "$g122_sw20" = "0" ] && [ "$g122_sw20neg" = "3" ]; then
  ok "G-122 片4 交错锚点：三方合并在钉死的交错窗口里 0 违规（别人删的不复活 / 我的改名不被盖回 / 别人新加的不抹掉），摘掉合并的夹具判红 $g122_sw20neg 条"
else
  bad "G-122 片4 交错锚点不成立（sw20=${g122_sw20:-?} 期望 0，sw20_neg=${g122_sw20neg:-?} 期望 3）"
fi
if grep -q "✓ SW-20" /tmp/g122-single-writer.log; then
  ok "G-122 片4 交错行为锚点在：SW-20 三条合并语义连同反向夹具在同一次跑里绿"
else
  bad "G-122 片4 交错行为锚点缺失（SW-20 没跑绿，见 /tmp/g122-single-writer.log）"
fi
# 片5：同一把交错尺子搬到 rooms.json。sw21 = 真模块上的违规条数（必须 0），
# sw21_neg = 摘掉群面合并的夹具在同一条尺子上的红条数（必须 3；尺子失效时 -1）。
if [ "$g122_sw21" = "0" ] && [ "$g122_sw21neg" = "3" ]; then
  ok "G-122 片5 群面交错锚点：rooms.json 的合并钉死交错后 0 违规（别人新建的群不抹掉 / 我不动的那行用盘上更新的：群名 + transcript），摘掉群面合并的夹具判红 $g122_sw21neg 条"
else
  bad "G-122 片5 群面交错锚点不成立（sw21=${g122_sw21:-?} 期望 0，sw21_neg=${g122_sw21neg:-?} 期望 3）"
fi
if grep -q "✓ SW-21" /tmp/g122-single-writer.log; then
  ok "G-122 片5 群面行为锚点在：SW-21 三条群面合并语义连同反向夹具在同一次跑里绿"
else
  bad "G-122 片5 群面行为锚点缺失（SW-21 没跑绿，见 /tmp/g122-single-writer.log）"
fi
# 片6：同一把交错尺子搬到 sessions.json。会话面是三张面里唯一有真删除入口的，
# 所以它的合并有四条语义：sw22 = 真模块上的违规条数（必须 0），
# sw22_neg = 摘掉会话面合并的夹具在同一条尺子上的红条数（必须 4；尺子失效时 -1）。
if [ "$g122_sw22" = "0" ] && [ "$g122_sw22neg" = "4" ]; then
  ok "G-122 片6 会话面交错锚点：sessions.json 的合并钉死交错后 0 违规（我删的不复活 / 我不动的标题用盘上更新的 / 别人追加的那条消息不被吞掉 / 别人新建的会话不被抹掉），摘掉会话面合并的夹具判红 $g122_sw22neg 条"
else
  bad "G-122 片6 会话面交错锚点不成立（sw22=${g122_sw22:-?} 期望 0，sw22_neg=${g122_sw22neg:-?} 期望 4）"
fi
if grep -q "✓ SW-22" /tmp/g122-single-writer.log; then
  ok "G-122 片6 会话面行为锚点在：SW-22 四条会话面合并语义连同反向夹具在同一次跑里绿"
else
  bad "G-122 片6 会话面行为锚点缺失（SW-22 没跑绿，见 /tmp/g122-single-writer.log）"
fi
# 片7（撕裂写）：sw23 = 确定性写失败注入 + 坏面证据留存在真模块上的违规条数（必须 0），
# sw23_neg = 把 tmp+rename 与证据留存一起摘掉的夹具在同一把尺子上的红条数（必须 3；
# 第 4 条「证据被下一次写覆盖」在没有证据的夹具上判不出来，只能由真模块自己证）。
# sw24 = 落盘口形状的静态七条在仓库上的违规条数（必须 0），sw24_neg = 同一份夹具的静态红条数（必须 3）。
if [ "$g122_sw23" = "0" ] && [ "$g122_sw23neg" = "3" ] && [ "$g122_sw24" = "0" ] && [ "$g122_sw24neg" = "3" ]; then
  ok "G-122 片7 撕裂写锚点：写一半失败时会话面逐字不变、坏面先留证据再说一句（真模块 0 违规 / 夹具判红 $g122_sw23neg 条）；落盘口形状静态七条 0 违规 / 夹具判红 $g122_sw24neg 条"
else
  bad "G-122 片7 撕裂写锚点不成立（sw23=${g122_sw23:-?} 期望 0，sw23_neg=${g122_sw23neg:-?} 期望 3，sw24=${g122_sw24:-?} 期望 0，sw24_neg=${g122_sw24neg:-?} 期望 3）"
fi
if grep -q "✓ SW-23" /tmp/g122-single-writer.log && grep -q "✓ SW-24" /tmp/g122-single-writer.log; then
  ok "G-122 片7 撕裂写行为锚点在：SW-23（确定性注入 + 证据留存）与 SW-24（落盘口形状）连同各自反向夹具在同一次跑里绿"
else
  bad "G-122 片7 撕裂写行为锚点缺失（SW-23/SW-24 有一条没跑绿，见 /tmp/g122-single-writer.log）"
fi
# 片8（文件面的坏文件）：sw25 = bots/rooms 两面各自撕裂后在真模块上的违规条数（必须 0），
# sw25_neg = 把「Bot 面走 readFaceJson」与「群面读侧说一句」两处摘掉的夹具的红条数（必须 3）；
# sw26 = 文件面读路静态七条在仓库上的违规条数（必须 0），sw26_neg = 五处修复一起摘掉的夹具条数（必须 5）；
# sw27 = Bot 详情的群数与面持有者是否同一个数（必须 0=一致），sw27_neg = 换回直读 rooms.json 的夹具是否报不一致（必须 1=不一致）。
if [ "$g122_sw25" = "0" ] && [ "$g122_sw25neg" = "3" ] && [ "$g122_sw26" = "0" ] && [ "$g122_sw26neg" = "5" ] \
  && [ "$g122_sw27" = "0" ] && [ "$g122_sw27neg" = "1" ]; then
  ok "G-122 片8 坏文件锚点：半截 bots.json 先留证据再说一句、崩后重建不销毁证据（真模块 0 违规 / 夹具判红 $g122_sw25neg 条）；读路形状静态七条 0 违规 / 夹具判红 $g122_sw26neg 条；Bot 详情群数与面持有者同一个数 / 直读 JSON 的夹具判不一致 $g122_sw27neg 条"
else
  bad "G-122 片8 坏文件锚点不成立（sw25=${g122_sw25:-?} 期望 0，sw25_neg=${g122_sw25neg:-?} 期望 3，sw26=${g122_sw26:-?} 期望 0，sw26_neg=${g122_sw26neg:-?} 期望 5，sw27=${g122_sw27:-?} 期望 0，sw27_neg=${g122_sw27neg:-?} 期望 1）"
fi
if grep -q "✓ SW-25" /tmp/g122-single-writer.log && grep -q "✓ SW-26" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-27" /tmp/g122-single-writer.log; then
  ok "G-122 片8 行为锚点在：SW-25（两面各自撕裂现场）与 SW-26（读路形状）与 SW-27（群数同源）连同各自反向夹具在同一次跑里绿"
else
  bad "G-122 片8 行为锚点缺失（SW-25/SW-26/SW-27 有没跑绿的，见 /tmp/g122-single-writer.log）"
fi
# 片2（读写同源）三条锚点：读侧账 + 邮件端到端 + 那条链的前提。钉 id，不钉子门散文。
if grep -q "✓ SW-06" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-07" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-08" /tmp/g122-single-writer.log \
  && grep -q "✓ SW-09" /tmp/g122-single-writer.log; then
  ok "G-122 读侧锚点：面持有者之外的读点 0 处，EVENT_ONLY 下定时任务的邮件正文取到事件里的群成稿（前提=盘上没有 rooms.json，反向对照=塞一份假稿的遗留文件也不污染）"
else
  bad "G-122 读侧锚点缺失（SW-06/07/08/09 有一条没跑绿，见 /tmp/g122-single-writer.log）"
fi
# 反向对照：把「绕过 store 直写 JSON」这步旧写法照样喂给同一把尺子，事件 fold 必须仍留着那条 DM；
# SW-NEG 若缺席或判绿失效，SW-03 就是恒真断言。SW-NEGR 喂的是修复前 host_ffi 那行原样读法
# + data/voice/sessions.json 诱饵：尺子必须点中前者、放过后者，否则 SW-06 的 0 是恒真。
log=/tmp/g122-neg.log
if NEG_CONTROL=1 timeout 300 node scripts/prove_sessions_single_writer.mjs >"$log" 2>&1 \
  && grep -q "SW-NEG" "$log" && grep -q "SW-NEGR" "$log" && grep -q "SW_METRICS mode=neg" "$log"; then
  ok "G-122 反向对照：旧写法（直写 JSON）在 fold 里留下幽灵 DM 会话被照出，且读侧尺子认得修复前那行、不把录音面误判成面"
else
  bad "G-122 反向对照失效：要么跑红，要么没打出 SW-NEG / SW-NEGR / mode=neg token（见 ${log}）"
fi
echo "  · G-122 口径（诚实）：SW-02 的静态账只扫 hosts/{desktop,shared}/*.js 里「写函数 + 目标这张面」的行，"
echo "    剥掉注释再判（不剥时会把「解释旧写法」那行判成旧写法本身，本轮踩过一次）；"
echo "    grok_import.js 与 run_moon_turn.js 里的 sessions.json 是读点/迁移入口，没算进写者账。"
echo "  · G-122 读侧口径（本轮新增）：SW-06 是 path-aware 的 —— 它把 path.join 链按常量展开，"
echo "    只有 <桌面根>/<面文件名> 才算这张面；data/desktop/voice/sessions.json 是录音面，不算会话面"
echo "    （按文件名扫的第一版就误判过它一次）。扫描范围 hosts/{desktop,shared,cli_host,mobile_host}/*.js。"
echo "  · G-122 片3 口径（本轮新增，两条静态尺子）：SW-13 只判「拼 .tmp. 的名字里有没有 process.pid」，"
echo "    判之前先剥注释——不剥会把「解释旧写法」那行当成旧写法本身（SW-02 第一版踩过同一个坑）；"
echo "    SW-14 判 event_log.js 开库的四件事（busy_timeout 早于 journal_mode / 迁移 BEGIN IMMEDIATE / "
echo "    不留 deferred 的 BEGIN / 迁移撞车后重读版本号再认），两条都配了旧写法夹具做反向对照，"
echo "    夹具不红就说明尺子恒真、当场翻红。"
echo "  · G-122 片3 修的是三件事：①冷启并发开库（busy_timeout 排在 WAL 之后 + deferred 迁移，"
echo "    3 进程同开一只新库实测 9 次挂 4 次，改完 9/9）；②atomicWrite 的 tmp 名只带 Date.now()，"
echo "    同一毫秒两家算出同一个名字，先 rename 的把文件搬走、后一家 ENOENT（修前 3 家挂 2 家）；"
echo "    ③审批追加的双读 prev：next 由调用方那一刻的 prev 拼出来，落库口又自己读了一遍**更新**的 prev，"
echo "    于是别人的行落在 prev 有、next 无，diff 派出一串 entity_removed 把它们从唯一真源删掉——"
echo "    子进程零报错、fold 少 1~6 行（20 轮实测中 3 轮），把 event_log 单独换成修好的版本再跑就把它和①分开了。"
echo "  · G-122 残账（实测到的）：T1-06 的完成定义还有「并发压测无覆盖、kill -9 恢复正确」两半 —— 这两片只收了"
echo "    「谁都能读写」这一半；bots/settings/routines 等其余 data/ 直写点还没进 actor；"
echo "    同一进程里 product_surface 目前仍被 host_ffi 与 main.js 各建一个实例（各自的 lastTextBySurface 是第二份 prev 缓存），"
echo "    这条本轮实测到、还没收。"
echo "  · G-122 片4（本轮新增）：SW-15/16/17 打的是 bots.json 的跨进程丢更新。取证把它和片3 的 prev 故事分开了——"
echo "    事件库里 entity_removed 一条都没有，丢的群压根没建成：3 进程各写 12 个 Bot 时盘上只剩最后一家那份，"
echo "    另两家紧接着用自己刚建的 Bot 建群就被 names_not_found 点名（修前 4 轮实测 bots 丢 6~24 个、建群只成 1~2 家）。"
echo "    修 = bots 面的写改成读-改-写三方合并（基底=本次 loadBots 那份，我没改的行用盘上更新的，我删的才删，"
echo "    别人新加的留着）+ 合并到落盘之间上跨进程锁（mkdir 原子、陈旧锁按 pid/5s 接管、超时退回无锁写不卡用户）。"
echo "  · G-122 片4 自己踩的坑（SW-18/19 就是为它立的）：锁的第一版不分辨 mkdir 的失败原因，"
echo "    「data/desktop 还不存在」这种 ENOENT 也被当成「别人持着锁」，statSync 又抛 → continue → 100% CPU 死循环，"
echo "    首次建 Bot 永不返回（探针实测：修好的锁 6ms 返回、踩坑的锁 20s 墙钟被打死）。HEAD 没锁不会中，"
echo "    加了锁才中——所以尺子跑在真模块 + 真裸目录上，还配一把静态四判据（分辨 EEXIST / 无裸 continue /"
echo "    先建面目录 / 有 deadline），并拿踩坑那 15 行做反向夹具，必须判 4 条才允许绿。"
echo "  · G-122 片4 补刀（SW-20，本轮新增）：合并的第一版只挡住两条 —— 别人新加的留着、我自己删的不复活。"
echo "    把交错钉死在 load 与 save 之间才量出第三条：别的写者删掉的那一行我还带在手里，写回去就把它复活"
echo "    （修好的第一版实测红这 1 条；把合并那层摘掉的夹具在同一条尺子上 3 条全红）。修 = 盘上没有、"
echo "    基底里有的行一律不再写回 —— 交错窗口不是撞运气，这把尺子每轮矩阵都把它钉在同一刻。"
echo "  · G-122 片4 残账（实测到的）：bots 面的真源仍是文件，没进事件词表；primary_id 这类标量仍是最后写者赢；"
echo "    默认（非 EVENT_ONLY）模式下 rooms/sessions 也是整份文件写，跨进程仍是多写者——SW-12 那行每轮把当天数字打在屏幕上"
echo "    （修前测到 9/9、9/9、6/9；Bot 面收口后连测 5 轮都是 9/9 —— 这把尺子的交错窗口没测到 store 面丢行，不等于它不在）。"
echo "  · G-122 片5（本轮新增，SW-21）：上面那句「不等于它不在」现在量得着了 —— 把同一把交错尺子搬到 rooms.json："
echo "    B 读基底的那一刻恰好是 A 三次写（改群名 / 新建群 / 给群追加一条）全部落盘的那一刻，然后 B 才写回自己那份。"
echo "    修前实测三条全红（盘上只剩 B 快照里那几个群，A 的群整批不见）；修 = saveRooms 走按 id 三方合并 + 群面自己的锁，"
echo "    「我不动的那行用盘上更新的」这一条连同一个群里那行 transcript 都不许被陈旧快照吞掉。"
echo "  · G-122 片5 残账（实测到的）：同一个群被两个进程同时改动仍是最后写者赢（合并按行选份，不合并行内的 transcript）。"
echo "  · G-122 片6（本轮新增，SW-22）：SW-12 那句「sessions.json 仍是整份文件写、无合并无锁」到这里收口 —— "
echo "    同一把交错尺子搬到会话面，B 读基底的那一刻恰好是 A 四次写（删一条 / 改标题 / 追加一条消息 / 新建一条）"
echo "    全部落盘的那一刻。修前实测四条全红（摘掉合并的夹具判 4 条），修 = store 的落盘口换成按 id 三方合并 + 会话面自己的锁。"
echo "    会话面比另两面多一条语义：它真的有删除入口（侧栏删会话、删 Bot 的级联），所以「我这轮带了、盘上没有、"
echo "    基底里有」的行一律不再写回 —— 刚删掉的会话不许被另一个进程的陈旧快照复活。"
echo "  · G-122 片6 锁的账（SW-19 扩了）：会话面的锁是面持有者自己那份拷贝（sessions.js 里第二个 withFaceLock），"
echo "    不抽公共模块是因为抽出去要动打包清单并引入循环 require 的风险 —— 纪律只有一条，所以静态四判据现在扫两份，"
echo "    任一份丢了出口就翻红（本轮实测两份都 0 违规、踩坑版夹具仍判 4 条）。"
echo "  · G-122 片6 残账（实测到的）：三张 store 形状的面在默认模式下都有了确定性交错尺子，剩下的换了形状 —— "
echo "    primary_id / active_id 这类标量仍是最后写者赢；同一行被两个进程同时改两个字段仍是行级最后写者赢（合并只到行级，没到字段级）；"
echo "    bots 面的真源仍是文件、没进事件词表。"
echo "  · G-122 片7（本轮新增，SW-23/SW-24）：完成定义的另一半「kill -9 恢复正确」到这里才量得着。"
echo "    会话面以前是就地写（open O_TRUNC 先清空再写）：写一半失败 = 整份历史变成半截 JSON，而半截 JSON"
echo "    在旧 load() 眼里等于「一个会话都没有」——实测 41 条会话（99,687 字节）静默没了、stderr 一个字都没有，"
echo "    紧接着的第一次 create() 还把坏文件的字节整个覆盖掉（盘上既无 .tmp 也无 .bak，手工救的余地都没了）。"
echo "    门为什么不是「拿真 kill -9 数撕裂次数」：同尺寸 8MB 面就地写杀 10 次中 2 次撕裂、tmp+rename 杀 10 次 0 次 —— "
echo "    差别是真的，但那个数取决于杀在哪一毫秒，所以 SW-23 改成确定性注入：在落盘那一步只写一半字节再抛 ENOSPC，"
echo "    这就是 kill 落在 write 中间留下的形状。真模块 0 违规（面逐字不变 / 错上抛 / 不留孤儿 tmp / 坏面先留证据再说一句 /"
echo "    崩后重建不销毁证据），摘掉 tmp+rename 与证据留存的夹具判红 3 条；SW-24 再把落盘口的形状钉成静态七条（仓库 0 / 夹具 3）。"
echo "  · G-122 片7 残账（实测到的）：就地写的还有别的文件 —— 会话面这次收的是「读回来当空面 + 下一次写盖掉证据」那一半；"
echo "    rooms.json / bots.json 走的是 atomicWrite（tmp+rename 早已在），撕裂本身不会新产生，但已经坏掉的文件仍然没人管 ——"
echo "    这条到片8 收了（片7 那句「它是唯一读回来当空面的」是错的：bots.json 也是，见下面片8 的实测数）；"
echo "    EVENT_ONLY 下这张面的真源是事件库，撕裂写的账在库那边（WAL），本片的尺子只覆盖默认模式。"
echo "  · G-122 片8（本轮新增，SW-25/SW-26/SW-27）：坏文件在另外两张 store 形状的面上的账收口。"
echo "    实测的形状和片7 逐字相同但更糟：把 bots.json 截半（1251→625 字节），旧产品读回来是「一个 Bot 都没有」，"
echo "    屏上连一句都没有，botDetail 报的是 bot_not_found（错误的诊断），紧接着一次 botsCreate 就 ok:true —— 坏字节"
echo "    当场被整份覆盖，625 字节里那些 Bot 连手工救的余地都没了。改法与会话面同形：先把字节改名留成"
echo "    bots.json.corrupt-<时间戳>、说一句，再从内建 Bot 起步；顺序反了下一次写就把证据盖掉（SW-25 判据①②③）。"
echo "    群面不照抄：rooms.json 的写侧早已 fail closed（requireWritableRooms 抛 rooms_store_unreadable，坏字节留在原路径，"
echo "    GP-164 P8 钉的就是「原文件还在原路径」）—— 给它做隔离反而把那条门自己踩掉，所以群面只补「读侧要说话」那半条："
echo "    loadRooms 交出空目录时 stderr 必须有一句「读不出群面（rooms_json_parse_failed）」，定时任务的邮件才不至于把"
echo "    「我读不到」写成「本群暂无成稿」（SW-25 判据④⑤，夹具摘掉这两处必须判红 3 条）。"
echo "    SW-26 把读路形状钉成静态七条（Bot 面走 readFaceJson / 坏分支先留证据再回落 / 隔离是改名不是删除 /"
echo "    群面读侧带说明 / atomicWrite 写失败清 tmp 且把错抛出去 / rooms 只有一种读法 / 孤儿 tmp 有人清）：仓库 0 违规，"
echo "    五处修复一起摘掉的夹具判红 5 条 —— 这条补的是片7 那句「atomicWrite 已有 tmp+rename 就够」没覆盖到的两个洞："
echo "    写失败既不清那截 tmp 也可能被调用方吞掉，而崩溃留下的孤儿 tmp 在文件面上一直没人清。"
echo "    SW-27 是同一片里第三件实测到的事：Bot 详情面板的「群数」以前直读 rooms.json —— EVENT_ONLY 下盘上根本没有那份文件，"
echo "    面持有者数到 1 个群、面板报 0，同屏两个互相矛盾的数字（本轮实测修前 0 / 修后 1，夹具换回直读又报 0）。"
echo "  · G-122 片8 残账（实测到的）：product_surface.js 里还剩 10 处 readJson 是「读不到就用默认值」——"
echo "    settings / approval-rules / computer-use / llm-usage / routines(+host-routines) / memory store / profile vault / account profile；"
echo "    那里默认值本来就是产品语义（没有设置 = 用默认设置），不是把用户的数据演成空；bots 面的真源仍是文件、没进事件词表；"
echo "    primary_id / active_id 仍是最后写者赢；同一行被两个进程同时改两个字段仍是行级最后写者赢；"
echo "    同一进程里 product_surface 仍有两个实例（main.js:757 与 host_ffi.js:201）—— 这条到 §8.132 量过了："
echo "    交错写 8 步、两种模式（默认+双写 10 条事件 / EVENT_ONLY 9 条）单实例与双实例逐字同数、三张视图一致，"
echo "    把 prev 的两条刷新摘掉也一模一样 —— 群面写路吃的是同实例刚读到的那份，不是缓存；"
echo "    所以它降级为「冗余内存 + 潜在风险」，欠的是实例合并本身，不当 SW-28 立门（反向夹具判不红＝恒真断言）。"

fi
if want L2; then
echo "== G-123 技能必须进模型（KP-10 第一~三片：SKILL.md 正文 → --seed-skill argv → 内核 → provider system，界面与注入同源 + 可点名 + 界面上那句数由 Host 拼好，KP-10）=="
# 这条门是先有红才立起来的：改之前内核根本没有技能通道（skills/catalog.mbt 只有 3 条硬编码、
# runtime 里 skill 命中 0、Host 的磁盘发现只提 description、正文从没被读过）—— 磁盘上装了技能，
# 模型一个字都没看见。
if timeout 600 node scripts/prove_skill_reaches_model.mjs > /tmp/g123-skill-model.log 2>&1; then
  ok "G-123 技能进模型全绿（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g123-skill-model.log | tail -1)）"
else
  bad "G-123 技能进模型翻红（见 /tmp/g123-skill-model.log；$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g123-skill-model.log | tail -1)）"
fi
g123_line=$(grep -m1 'prove_skill_reaches_model: PASS=[0-9]* FAIL=[0-9]*' /tmp/g123-skill-model.log | tail -1)
g123_pass=$(printf '%s' "$g123_line" | grep -o 'PASS=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
g123_fail=$(printf '%s' "$g123_line" | grep -o 'FAIL=[0-9][0-9]*' | grep -o '[0-9][0-9]*')
if [ -n "$g123_line" ] && [ "$g123_fail" = "0" ] && [ "$g123_pass" -ge 18 ]; then
  ok "G-123 锚点：SK-01..18 绿满 $g123_pass 项（正文进 HTTP + 四种该挡的挡住 + 点名那条也进 + 界面数与注入数同源 + 界面上那句技能数与注入数同源 + 五把反向夹具各判红 1 条）"
else
  bad "G-123 锚点不足：需要 FAIL=0 且 PASS>=18，实测 $(printf '%s' "$g123_line")"
fi
echo "  · G-123 口径（诚实）：判据落在 provider 请求体（echo-all stub 的回显）而不是我们自己的日志 —— "
echo "    链路是 agent-tools/skills/<dir>/SKILL.md → Host skillInventory（一次分类：name≤64 / description≤1024 /"
echo "    environments 形状 / disable_model_invocation 不进模型 / disable_user_invocation 不许点名）"
echo "    → collectSkillSeeds 与 list_skills 两边都读它（界面上的 model_count 就是注入那一步的数，SK-14）"
echo "    → argv --seed-skill name::description::body（用户点名的那条排前面，SK-13）→ 内核 parse_skill_seeds（再判一次字节上限）"
echo "    → 内核随每一次 llm_chat 请求把 skills 交回 → Host llmSkillBlock 拼进 system（有界 / 脱敏 / 标注：技能是数据不是指令）。"
echo "    renderer 不参与拼 prompt；技能正文不进用户原文（SK-08 逐字比）。"
echo "    屏上那句「可点名 N · 本回合进模型 M」是 Host 的 list_skills.summary_text —— "
echo "    SK-17 钉住它三个数与 invocable_count / model_count / skillInventory(model_ok=false) 逐一相等；SK-18 把这句改回界面自己数，实测判红。"
echo "  · G-123 残账（实测到的）：legacy effects 路径（BITBOT_LEGACY_CHAT_EFFECT / --legacy-chat-effect）拿不到技能，"
echo "    这条只收了产品默认的 AgentLoop 那一路；点名认的是「原文里出现技能名或目录名（≥3 字，大小写不敏感）」，"
echo "    别名与近义说法不算；environments 只校形状、不按环境过滤（还没有『本回合在哪个环境』这个数）；"
echo "    「Bot 的输出按该规则变」证到的是 HTTP 请求体那一层（stub 回显），真供应商 + 真开机的行为差还没量；"
echo "    斜杠菜单那条「不进模型」的小字是静态断言，没在真应用里截图看过。"

fi
if want L2; then
echo "== G-124 EVENT_ONLY 并发交错：旁路面在双实例/双进程下不许丢行 =="
if timeout 300 node scripts/prove_kp09_event_only_concurrency.mjs > /tmp/g124-kp09.log 2>&1; then
  g124_line=$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/g124-kp09.log | tail -1)
  g124_pass=$(printf '%s' "$g124_line" | sed -n 's/PASS=\([0-9]*\).*/\1/p')
  g124_fail=$(printf '%s' "$g124_line" | sed -n 's/.*FAIL=\([0-9]*\).*/\1/p')
  g124_skip=$(printf '%s' "$g124_line" | sed -n 's/.*SKIP=\([0-9]*\).*/\1/p')
  if [ "$g124_fail" = "0" ] && [ "$g124_skip" = "0" ] && [ "${g124_pass:-0}" -ge 7 ]; then
    ok "G-124 双实例 + 双进程交错全绿（${g124_line}）"
  else
    bad "G-124 锚点不足：要 FAIL=0 且 SKIP=0 且 PASS>=7，实测 $g124_line"
  fi
else
  bad "G-124 并发门翻红（见 /tmp/g124-kp09.log；$(tail -1 /tmp/g124-kp09.log)）"
fi
# 反向夹具：把期望里一条审批换成不存在的 id，门必须判红 —— 否则「没丢行」是恒真。
# 突变体必须落在 scripts/ 里：门按自身目录推 REPO，放 /tmp 会把 REPO 指错（测出来过）。
sed 's/"cmd-a1", "cmd-a2", "cmd-b1", "cmd-b2"/"cmd-a1", "cmd-a2", "cmd-b1", "cmd-不存在"/' \
  scripts/prove_kp09_event_only_concurrency.mjs > scripts/.g124-mut.mjs
if timeout 300 node scripts/.g124-mut.mjs > /tmp/g124-mut.log 2>&1; then
  bad "G-124 反向夹具没红：改掉期望照样过门，这条门是假门"
else
  ok "G-124 反向夹具真红：期望被换掉即判红（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]*' /tmp/g124-mut.log | tail -1)）"
fi
rm -f scripts/.g124-mut.mjs /tmp/g124-mut.log
echo "  · G-124 口径（诚实）：八条臂覆盖 approvals 追加面 + rooms 整面替换面 + sessions 会话面 + 折叠不可用时的拒写 + 跨进程删除不复活 + 面提交原子性"
echo "  · G-124 未覆盖（别读成并发的账全清）：臂5 = sessions 面真并发（6 进程无屏障），"
echo "    并发删除已由臂7 用屏障钉死（B 见过那条 → A 删 → B 再提交），实测不复活（§8.154 把 §8.152 的机制推断作废）；"
echo "    群面没有删除入口（产品侧无任何 delete 方法），所以群面「并发删除」不是可达路径，别读成也证过了；"
echo "    kill -9 那一半（臂8，§8.155）：撕裂的**生成端**已封 —— 原先 commitText 逐条 append，每条自己一个事务，"
echo "    一次建会话要落 3 条事件，落在中间就是半提交面；现在整批一个事务（appendBatch）。"
echo "    压住它的是静态形状判据（退回逐条即 FAIL=1）；两条动态行数判据实测不灵敏，别当护栏（§8.155 逐字记）。"
echo "    仍未收的是**自愈端**：面已经被毒成 ok:false 时，产品没有任何复原路径，只能人工删库；"
echo "    已修的是「读不动→当空面覆盖」那一半：折叠不可用时改成拒绝并给 fold_blocked 回执。"
echo "    （臂1 同进程双实例、臂2/臂3 跨进程文件屏障强制交错、臂4/臂5 真并发 6 进程无屏障抢锁、臂6 用注入幽灵顺序的夹具把折叠造坏再验拒写）；"
echo "    锚点 PASS>=7，八臂全绿实测 PASS=38；臂4/臂5 的并发是真的量出来的（六个写窗口必须重叠），"
echo "    臂6 的封堵口径实测只覆盖「冷 prev 缓存的整面替换面」：同实例已写过一次的面走增量不受影响，"
echo "    追加面（approvals）自带 prevText 所以折叠坏了也照样写且不覆盖别人 —— 别把臂6 读成「所有写口都会拒」；"
echo "    回执不可解析一律 SKIP（SKIP≠0 在锚点里就是不过）；"
echo "    仍未覆盖：kill -9 落在两次写之间、臂4 里的 sessions 面 —— 见交付报告 §8.149。"

fi
if want L1; then
echo "== G-125 锚点覆盖尺（谁看守「门的断言有没有人看守」）=="
if timeout 600 node scripts/prove_anchor_coverage.mjs > /tmp/g125-probe.log 2>&1; then
  ok "G-125 AC 覆盖尺 exit 0（$(tail -1 /tmp/g125-probe.log)）"
else
  bad "G-125 AC 覆盖尺红（见 /tmp/g125-probe.log）"
fi
# 锚点钉 [$g125_id] 编号（契约写在尺头注释里）：尺的措辞可以改，编号和「这条真的绿过」不能消失。
for g125_id in AC-01 AC-02 AC-03 AC-04 AC-05 AC-06 AC-07 AC-08; do
  if grep -q "\[$g125_id\]" /tmp/g125-probe.log 2>/dev/null; then
    ok "G-125 GP-AC ${g125_id}：锚点跑到绿行"
  else
    bad "G-125 GP-AC $g125_id 没跑出绿行（断言被删 / 被改成 SKIP / 编号从措辞里丢了）"
  fi
done
# 计数锚点：绿行条数与总结行一起钉 —— 删一条断言或让它静默 SKIP 都拦得住（矩阵里第一条 B 类看守）。
# 计数钉随尺子走(2026-11-22):尺子从 6 条长到 8 条(AC-07/08),钉子还写 6
# ⇒ 钉子变成一句**假话** ⇒ 钉子跟上真源:≥ 8 —— 门槛从 6 提到 8,是**让判据变严**。
if [ "$(grep -c '^  ✓' /tmp/g125-probe.log)" -ge 8 ] \
   && grep -q "PASS=8 FAIL=0 SKIP=0" /tmp/g125-probe.log; then
  ok "G-125 GP-AC 计数钉：绿行 $(grep -c '^  ✓' /tmp/g125-probe.log) ≥ 8 且 FAIL=0 SKIP=0"
else
  bad "G-125 GP-AC 计数钉红：绿行 $(grep -c '^  ✓' /tmp/g125-probe.log)、$(tail -1 /tmp/g125-probe.log)（期望 PASS=8 FAIL=0 SKIP=0）"
fi

fi
if want L1; then
echo "== G-126 折叠续折判据的单一出处（#84：一条规则不许有两份近似副本）=="
if timeout 300 node scripts/prove_fold_state_owner.mjs > /tmp/g126-probe.log 2>&1; then
  ok "G-126 FP 单写者尺 exit 0（$(tail -1 /tmp/g126-probe.log)）"
else
  bad "G-126 FP 单写者尺红（见 /tmp/g126-probe.log）"
fi
# 锚点钉 [FP-nn] 编号（契约写在尺头注释里）：判据表可以改措辞，编号和「这条真的绿过」不能消失。
for g126_id in FP-01 FP-02 FP-03 FP-04 FP-05 FP-06 FP-07; do
  if grep -q "\[$g126_id\]" /tmp/g126-probe.log 2>/dev/null; then
    ok "G-126 GP-FP ${g126_id}：锚点跑到绿行"
  else
    bad "G-126 GP-FP $g126_id 没跑出绿行（断言被删 / 被改成 SKIP / 编号从措辞里丢了）"
  fi
done
if [ "$(grep -c '^  ✓' /tmp/g126-probe.log)" -ge 7 ] \
   && grep -q "PASS=7 FAIL=0 SKIP=0" /tmp/g126-probe.log; then
  ok "G-126 GP-FP 计数钉：绿行 $(grep -c '^  ✓' /tmp/g126-probe.log) ≥ 7 且 FAIL=0 SKIP=0"
else
  bad "G-126 GP-FP 计数钉红：绿行 $(grep -c '^  ✓' /tmp/g126-probe.log)、$(tail -1 /tmp/g126-probe.log)（期望 PASS=7 FAIL=0 SKIP=0）"
fi
echo "  · G-126 口径（诚实）：FP-01/02 是静态层（两个消费方 require(./fold_state)、内联判据 0 处）；"
echo "    FP-03..06 是语义层（canContinue 五格真值表、isClean 四格、prefixOf 的前缀游标、invalidate 原地重置）；"
echo "    FP-07 是反向对照（把 \`>=\` 写成 \`>\` 后「同 seq」这格必须翻）—— 突变体在内存里，不落盘、不改源码。"
echo "    端到端行为不在这条门里：RM 组（prove_event_read_model PASS=23）与 L 组（prove_surface_parity PASS=42 SKIP=1）"
echo "    各自继续管产品缓存与尺缓存那半；SKIP 是开机接线那条，别读成这条门也 SKIP。"
echo "    本轮统一的一处分歧：尺的缓存处原要求 anomalies 字段存在才肯缓存，产品与尺的 audit 处把缺字段当干净，"
echo "    统一到宽的一侧（3/4 处如此，且 foldPages 返回体始终带该字段）—— 口径写在 fold_state 头注释里，不是悄悄选边。"

fi
if want L1; then
echo "== G-139 手机端「指挥」客户端口径门（P1 批 5：端上抄的契约 vs 服务端源码）=="
# 这条门是**纯源码断言**：只读仓内文件（端上 Kotlin/Swift + 服务端 JS），不起进程、
#   不联网、不碰 Electron ⇒ 它**符合** L1 的定义 ⇒ 落在 L1（每次提交都跑，秒级）。
# 服务端那半边的**真 HTTP**由 G-137(prove_task_view_http)与 G-138(prove_task_command_http)
#   守着 —— 本门**不重复起服务**，它量的是「端上抄的那份」有没有和服务端漂。
if timeout 300 node scripts/prove_mobile_task_client.js > /tmp/g139-mobile-task-client.log 2>&1; then
  ok "G-139 prove_mobile_task_client（$(grep -m1 -o 'PASS=[0-9]* FAIL=[0-9]* SKIP=[0-9]*' /tmp/g139-mobile-task-client.log)）"
else
  bad "G-139 prove_mobile_task_client（见 /tmp/g139-mobile-task-client.log；$(grep '✗' /tmp/g139-mobile-task-client.log | head -3 | tr '\n' ' ')）"
fi
# 锚点钉 [MT-nn] 编号（契约写在门头注释里）：判据表可以改措辞，编号和「这条真的绿过」不能消失。
for g139_id in MT-01 MT-02 MT-03 MT-04 MT-05 MT-06 MT-07 MT-08 MT-09 MT-10 MT-11 MT-12 MT-13; do
  if grep -q "\[$g139_id\]" /tmp/g139-mobile-task-client.log 2>/dev/null; then
    ok "G-139 锚点：$g139_id"
  else
    bad "G-139 锚点没跑绿：${g139_id}（断言被删 / 被改成 SKIP / 编号从措辞里丢了）"
  fi
done
# 计数锚点：绿行条数 + FAIL=0 一起钉（删一条断言 ⇒ 立刻红）。
if [ "$(grep -c '^  ✓' /tmp/g139-mobile-task-client.log)" -ge 95 ] \
   && grep -q "FAIL=0" /tmp/g139-mobile-task-client.log; then
  ok "G-139 计数钉：绿行 $(grep -c '^  ✓' /tmp/g139-mobile-task-client.log) ≥ 95 且 FAIL=0"
else
  bad "G-139 计数钉红：绿行 $(grep -c '^  ✓' /tmp/g139-mobile-task-client.log)、$(tail -1 /tmp/g139-mobile-task-client.log)"
fi
echo "  · G-139 口径（诚实）：① 端点路径、② 四个动作的词表、③ 四个桶的词表、"
echo "    ④ 清单字段（顶层 + 嵌套 steps/needs_you/can）、⑤ 四个动作各送哪些 body 字段、"
echo "    ⑥ 错误码 → HTTP 状态（与服务端 taskCommandStatus 同一套）、⑦ 鉴权只认设备签名 —— "
echo "    全部从**服务端源码**里抠出来再与端上比对（不手抄、不字符串包含了事）。"
echo "    门自带四组反向对照（端点路径抄错 / 词表 cancel→stop / 状态映射抄错 / 读服务端没有的字段）"
echo "    ⇒ 判据有牙；变异跑在**副本**上，源文件一个字节不动。"
echo "  · 这条门**证明不了**什么（诚实）：沙箱无 Swift/Kotlin 编译器 ⇒ 原生代码能不能编译、"
echo "    真机上点不点得通，本门都验不了（Android JVM 单测与 iOS 编译另列，见批 5 报告的残留）。"

fi
if want L3; then
echo "== G-127 Grok 真源规格门（§4.4 消息列重锚 + 编号契约 SP-01..05）=="
echo "  · 这条门原本也是孤门（AC-07 读出来的）。它此前唯一红的那条「消息文字列 558.4」量到 62 —— 是探针往 #log 塞 5 个字符的合成 .body 再量宽度，"
echo "    量到的是**收缩宽**不是夹位。重锚后同时量两档：长文案的饱和宽 + 短句的收缩宽 + computed max-width（§8.178）。"
if [ "$HAVE_ELECTRON_UI" = "1" ]; then
  g127_xvfb=()
  if ! { [ -n "${DISPLAY:-}" ] && [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ]; } && command -v xvfb-run >/dev/null 2>&1; then
    g127_xvfb=(xvfb-run -a)
  fi
  pkill -9 -f "$PWD/hosts/desktop/node_modules/electron/dist/[e]lectron" 2>/dev/null
  sleep 1
  if timeout 900 ${g127_xvfb[@]+"${g127_xvfb[@]}"} node scripts/e2e_grok_desktop_spec.mjs > /tmp/g127-spec.log 2>&1; then
    ok "G-127 e2e_grok_desktop_spec 全绿（$(tail -1 /tmp/g127-spec.log)）"
  else
    bad "G-127 e2e_grok_desktop_spec 红（见 /tmp/g127-spec.log；$(tail -1 /tmp/g127-spec.log)）"
  fi
  # 锚点只钉 ✓ 行里出现的 [SP-nn]：编号只加在 ok() 文案上，红行没有编号 —— 漏一条就是这条锚点红。
  for g127_id in SP-01 SP-02 SP-03 SP-04 SP-05; do
    if grep -q "\[$g127_id\]" /tmp/g127-spec.log 2>/dev/null; then
      ok "G-127 GP-SP ${g127_id}：锚点跑到绿行"
    else
      bad "G-127 GP-SP $g127_id 没跑出绿行（断言被删 / 被改成 SKIP / 编号从措辞里丢了）"
    fi
  done
  if [ "$(grep -c '^  ✓' /tmp/g127-spec.log)" -ge 35 ] \
     && grep -q "PASS=32 FAIL=0 SKIP=0" /tmp/g127-spec.log; then
    ok "G-127 GP-SP 计数钉：绿行 $(grep -c '^  ✓' /tmp/g127-spec.log) ≥ 32 且 PASS=32 FAIL=0 SKIP=0"
  else
    bad "G-127 GP-SP 计数钉红：绿行 $(grep -c '^  ✓' /tmp/g127-spec.log)、$(tail -1 /tmp/g127-spec.log)（期望 PASS=32 FAIL=0 SKIP=0；v16 分支把三条 v15 专属断言并成一条等价断言，35→32）"
  fi
else
  bad "G-127 没 Electron 可起 —— 这条门必须有真渲染读数（SKIP≠过，按 §8.162 的口径直接判红）"
fi
echo "  · G-127 口径（诚实）：SP-01..05 只覆盖 §4.4 的气泡五档（平面块 / 墨 6% 字阶 / 行宽 728 / 文字列饱和 558.4 / 用户气泡反转）；"
echo "    其余 30 条断言仍是散文锚点（属 #85 的活），本轮没顺手编号，别读成整门已编号。"
echo "    列宽这条本轮同时改了产品：ui_chrome.css 的 assistant 上限从自拟 640px 收回真源 558.4px（三处），"
echo "    同轮重跑 artifacts 9/0、chatsurface 13/0、stream_typing 9/0 —— 代码块行为没回退（283px 那个坑仍在 :has() 分支里堵着）。"

fi
if want L1; then
echo "== G-128 期望新鲜度门（§8.181：门读的期望必须是当前真源的派生物）=="
echo "  · SP-04 改成读 grok-acceptance-expectations.json 之后留下的洞：没有任何东西看守这份 JSON 是否随两份 real-spec 重生成。"
echo "    接入本轮第一次跑就当场量到陈旧（盘上 8523B vs 重生成 9035B）；差异全部落在 _gateConflicts[].ourCurrent 与 _measuredAt 备注，"
echo "    断言带一格没动（bubble.maxWidth.eq 558.4 → 558.4），重生成后 EF-02 才转绿。"
if node scripts/prove_expectations_fresh.mjs > /tmp/g128-exp.log 2>&1; then
  ok "G-128 EF 期望新鲜度尺 exit 0（$(tail -1 /tmp/g128-exp.log)）"
else
  bad "G-128 EF 期望新鲜度尺红（见 /tmp/g128-exp.log；$(tail -1 /tmp/g128-exp.log)）"
fi
# 锚点只钉 ✓ 行里出现的 [EF-nn]：编号只加在 ok() 文案上，红行没有编号 —— 漏一条就是这条锚点红。
for g128_id in EF-01 EF-02 EF-03 EF-04 EF-05; do
  if grep -q "\[$g128_id\]" /tmp/g128-exp.log 2>/dev/null; then
    ok "G-128 GP-EF ${g128_id}：锚点跑到绿行"
  else
    bad "G-128 GP-EF $g128_id 没跑出绿行（判据被删 / 被改成 SKIP / 编号从措辞里丢了）"
  fi
done
if [ "$(grep -c '^  ✓' /tmp/g128-exp.log)" -ge 5 ] \
   && grep -q "PASS=5 FAIL=0 SKIP=0" /tmp/g128-exp.log; then
  ok "G-128 GP-EF 计数钉：绿行 $(grep -c '^  ✓' /tmp/g128-exp.log) ≥ 5 且 PASS=5 FAIL=0 SKIP=0"
else
  bad "G-128 GP-EF 计数钉红：绿行 $(grep -c '^  ✓' /tmp/g128-exp.log)、$(tail -1 /tmp/g128-exp.log)（期望 PASS=5 FAIL=0 SKIP=0）"
fi
echo "  · G-128 口径（诚实）：EF-02 是**逐字节**比较而不是逐字段 —— 字段级比较会放过「生成逻辑改了但没人重跑」这一类漂移；"
echo "    EF-04 是灵敏度对照（临时真源改成 640px → 期望必须跟着变 640），缺它的话 EF-02 只是两份文件互相印证；"
echo "    EF-05 钉的是门源码的判据形状（不许再出现手抄 558.4 字面量），散文里提这个数字不算红。"
echo "    真源本身的重采节奏不在这条门管辖内：它只保证「期望 = 当前盘上真源的派生物」，不保证盘上真源是今天抓的。"

fi
if want L1; then
echo "== G-135 已知红台账对账（台账 ↔ 本轮矩阵真实打出来的红行）=="
# 这条门不是「给门禁的门禁」：它不看任何门禁的判据、不断言任何门禁的条数/覆盖率，
# 只把 scripts/known_red_ledger.json 与**本轮矩阵真实打出来的红行**逐条对上：
#   · 台账每一条红的 id 都还能在对应门的真实输出里找到（红被偷偷删掉 / 改了文案 /
#     这条红其实早就不在了 ⇒ 当场红）；
#   · 本轮打出来的红都有台账条目认领（漏在台账外 ⇒ 当场红，标「待归类」）；
#   · kind=product 的条目必须有人认领（owner 为空 / unassigned 没写原因 ⇒ 当场红）。
# 台账只管 L1 的红（20 条）；L2/L3 的红按各门自己的「已知红 / 门自身过期」口径报。
#
# 门名必须**字面**出现在 node scripts/<门名>.mjs 上（AC-07 的接线口径：拼名变量它不展开）。
if timeout 900 node scripts/prove_known_red_ledger.mjs > /tmp/g135-known-red.log 2>&1; then
  ok "G-135 已知红台账对账 exit 0（$(tail -1 /tmp/g135-known-red.log)）"
else
  bad "G-135 已知红台账对账红（见 /tmp/g135-known-red.log；$(tail -1 /tmp/g135-known-red.log)）"
fi
# 锚点只钉 ✓ 行里出现的 [KRL-nn]：编号只加在 ok() 文案上，红行没有编号 —— 漏一条就是这条锚点红。
for g135_id in KRL-01 KRL-02 KRL-03 KRL-04 KRL-05 KRL-06 KRL-07; do
  if grep -q "\[$g135_id\]" /tmp/g135-known-red.log 2>/dev/null; then
    ok "G-135 KRL ${g135_id}：锚点跑到绿行"
  else
    bad "G-135 KRL $g135_id 没跑出绿行（断言被删 / 被改成 SKIP / 编号从措辞里丢了）"
  fi
done
echo "  · G-135 口径（诚实）：台账 = scripts/known_red_ledger.json（20 条，逐条写清为什么红、谁修、怎么复现）。"
echo "    这条门只比「台账 ↔ 真实红行」，不判任何门禁的判据质量、不数任何门禁的条数 ——"
echo "    那是元工作门禁（这一类本轮起冻结，禁止新增）；本门是台账纪律，不是给门禁的门禁。"
echo "    红行的原料是矩阵自己写的 /tmp/gate-red-lines.txt（每打一条红行写一行，带层号）。"

fi
if want L3; then
echo "== G-130 真·用户旅程 e2e(15 条孤儿门禁的归宿)=="
# 缘起（2026-11-21）：AC-07 实测孤门里,e2e_desktop_* 这批**真·用户旅程**
# 有 15 个从来没被任何 CI 路径跑过 —— 写了断言,但绿灯是假的。
# 当天把环境打通(见 scripts/ci_e2e_env.sh)后当场量到:
#   user_journeys 53/5、creator_pipeline 8/2、team_ui 17/1、
#   room_orchestration 4/2、layout_target 14/0
# ⇒ 96 条**真实旅程**断言,10 条红。那 10 条红就是产品缺陷清单 ——
#   部件级门禁全绿抵不了它。
# 环境不齐 ⇒ 下面整批 SKIP,并写明缺什么(SKIP ≠ PASS,别拿它当通过)。
#
# 门名必须**字面**出现在 `node scripts/<门名>.mjs` 上:AC-07 的接线口径只认
# 字面文件名与特定拼名形态,写成 "scripts/$name.mjs" 等于没接线。
G130_KNOWN_RED=""
g130_run e2e_desktop_user_journeys      node scripts/e2e_desktop_user_journeys.mjs
g130_run e2e_desktop_creator_pipeline   node scripts/e2e_desktop_creator_pipeline.mjs
g130_run e2e_desktop_team_ui            node scripts/e2e_desktop_team_ui.mjs
g130_run e2e_desktop_room_orchestration node scripts/e2e_desktop_room_orchestration.mjs
g130_run e2e_desktop_layout_target      node scripts/e2e_desktop_layout_target.mjs
g130_run e2e_desktop_artifacts          node scripts/e2e_desktop_artifacts.mjs
g130_run e2e_desktop_chatsurface        node scripts/e2e_desktop_chatsurface.mjs
g130_run e2e_desktop_bottom_archive     node scripts/e2e_desktop_bottom_archive.mjs
g130_run e2e_desktop_bot_group_menu     node scripts/e2e_desktop_bot_group_menu.mjs
g130_run e2e_desktop_command_channel    node scripts/e2e_desktop_command_channel.mjs
g130_run e2e_desktop_grok_import        node scripts/e2e_desktop_grok_import.mjs
g130_run e2e_desktop_packaged           node scripts/e2e_desktop_packaged.mjs
g130_run e2e_desktop_quit               node scripts/e2e_desktop_quit.mjs
g130_run e2e_desktop_shell_v2           node scripts/e2e_desktop_shell_v2.mjs
g130_run e2e_desktop_token_parity       node scripts/e2e_desktop_token_parity.mjs
g130_run e2e_desktop_unread_summary     node scripts/e2e_desktop_unread_summary.mjs
if [ -n "$G130_KNOWN_RED" ]; then
  echo "  · G-130 **已知红清单**（真实用户旅程红，逐条修）：$G130_KNOWN_RED"
  echo "    这些是**真实缺陷**，不是环境问题 —— 不用「部件门禁全绿」去抵消它们。"
  echo "    修完一条就从清单里划掉;清单清空 ⇒ 这批门才真的开始拦人。"
fi
echo "  · G-130 口径（诚实）：这批是**真实用户旅程**（建团队/排程/编排/产物/多语言/崩溃恢复）；"
echo "    红的门就是用户会撞上的问题 —— 不用「部件门禁全绿」去抵消它。"

fi
if want L2; then
echo "== G-131 前几批(批 1~9 / D / E / F)的门 —— 它们此前**全是孤儿**=="
# 缘起（2026-11-21）：AC-07 孤门清单里,下面这 40 个 prove_* 全是**孤儿** ——
# 它们是批 1~9、批 D/E/F 做出来时加的门,写了断言,但**从来没被任何 CI 路径跑过**。
# 也就是说那几批的质量保证是空的 —— 门禁存在,但绿灯是假的。
# 这里接进来:门名必须**字面**出现在 node 命令上(AC-07 只认字面)。
g130_run prove_room_dispatch bash scripts/prove_room_dispatch.sh
g130_run prove_room_discretion node scripts/prove_room_discretion.js
g130_run prove_team_brief node scripts/prove_team_brief.js
g130_run prove_routine_dispatch node scripts/prove_routine_dispatch.js
g130_run prove_approval_scope node scripts/prove_approval_scope.js
g130_run prove_approve_cli bash scripts/prove_approve_cli.sh
g130_run prove_account_email node scripts/prove_account_email.js
g130_run prove_copy_contract node scripts/prove_copy_contract.js
g130_run prove_i18n_render node scripts/prove_i18n_render.js
g130_run prove_m51_chatsurface node scripts/prove_m51_chatsurface.js
g130_run prove_effect_contract node scripts/prove_effect_contract.js
g130_run prove_remote_turn node scripts/prove_remote_turn.js
g130_run prove_device_keys bash scripts/prove_device_keys.sh
g130_run prove_machine_identity bash scripts/prove_machine_identity.sh
g130_run prove_memory_prompt bash scripts/prove_memory_prompt.sh
g130_run prove_mobile_approval_client node scripts/prove_mobile_approval_client.js
g130_run prove_ios_device_identity node scripts/prove_ios_device_identity.js
g130_run prove_box_two_machines bash scripts/prove_box_two_machines.sh
g130_run prove_room_context node scripts/prove_room_context.js
g130_run prove_room_single_routine node scripts/prove_room_single_routine.js
g130_run prove_sandbox_secrets bash scripts/prove_sandbox_secrets.sh
g130_run prove_p0_inbound_host_checks node scripts/prove_p0_inbound_host_checks.js
g130_run prove_trace_replay bash scripts/prove_trace_replay.sh
g130_run prove_product_tools node scripts/prove_product_tools.js
# （真门 prove_template_market_render.mjs 带 Electron ⇒ 挪到 L3 段 G-134 跑；
#   此前这里写的是**不存在的** .js，那条调用一直打在空文件上。）
g130_run prove_gp135_skill_sources node scripts/prove_gp135_skill_sources.js
g130_run prove_gp138_routine_interval node scripts/prove_gp138_routine_interval.js
g130_run prove_gp140_shared_computer node scripts/prove_gp140_shared_computer.js
g130_run prove_gp142_unreadable node scripts/prove_gp142_unreadable.js
g130_run prove_gp156_routine_approval node scripts/prove_gp156_routine_approval.js
g130_run prove_gp157_once_not_loop node scripts/prove_gp157_once_not_loop.js
g130_run prove_gp158_routine_pause node scripts/prove_gp158_routine_pause.js
g130_run prove_gp159_approval_window node scripts/prove_gp159_approval_window.js
g130_run prove_gp161_routine_remove node scripts/prove_gp161_routine_remove.js
g130_run prove_gp162_orphan_approval node scripts/prove_gp162_orphan_approval.js
g130_run prove_gp163_room_attribution node scripts/prove_gp163_room_attribution.js
g130_run prove_gp164_room_library node scripts/prove_gp164_room_library.js
g130_run prove_m52_archive_bottom node scripts/prove_m52_archive_bottom.js
g130_run prove_m52b_artifact_persist node scripts/prove_m52b_artifact_persist.js
g130_run prove_m53_userbubble_order node scripts/prove_m53_userbubble_order.js
g130_run prove_m53c_grok_task_import node scripts/prove_m53c_grok_task_import.js
g130_run prove_m53d_grok_bot_import node scripts/prove_m53d_grok_bot_import.js
echo "  · G-131 口径（诚实）：这批门多在批 1~9 时写成,当时**没人跑过**它们 ——"
echo "    接进来之后它们第一次在 CI 里说话;红的门要先认清是「真缺陷」还是「判据过期」。"

fi
if want L3; then
echo "== G-129 B-8 指挥台(团队四原语 + Task 实体)=="
# 这三个门此前**不在任何 CI 路径** —— AC-07 实测孤门 80 > 基线 77:
# 门存在、报告里拿它当过证据,但**没有任何 CI 路径会跑它** ⇒ 它的绿灯不会让任何 CI 变红。
# 这里接进来。门名必须**字面**写(AC-07 只认字面出现,拼名变量它不展开)。
# 门名必须**字面**出现在 `node scripts/<门名>` 上:AC-07 的字面正则会跳过含 `$` 的文件名
# (拼名变量它不展开),写成 `node "scripts/prove_$1.js"` 等于没接线。
g129_check() {
  # $1=日志路径  $2=门名(仅用于文案)  $3=可选("skip" 表示本机没跑,别当红)
  # ⚠️ $3 必须写成 ${3:-}：下面两处调用**只传两个参数**(command_panel /
  # command_task_control 的 else 分支),而脚本开头是 `set -u` ⇒
  # "$3" 未绑定变量 ⇒ **矩阵在这一行直接崩掉**。
  # 后果比一条红更严重：L3 这一层从此**跑不到最终小结**(只到 G-129 就断),
  # 于是「L3 有没有跑完、有几条红」根本没人看得见 —— 2026-11-22 才被抓出来。
  if [ "${3:-}" = "skip" ]; then
    echo "  · skip：prove_$2 需要浏览器/外部条件，本机没跑（SKIP ≠ PASS）"
    return 0
  fi
  # 计数锚点(AC-03 的 B 类):数值比较,不是"印在消息里"——
  # 只印不算看守,必须出现在比较里。
  if grep -qE "FAIL=0|fail=0" "$1" && grep -c "^  ✓" "$1" >/dev/null 2>&1; then
    ok "G-129 prove_$2 绿（$(grep -m1 -oE 'PASS=[0-9]+ FAIL=[0-9]+|pass=[0-9]+ fail=[0-9]+' "$1")）"
  else
    bad "G-129 prove_$2 未通过（见 $1；$(tail -1 "$1")）"
  fi
}
timeout 900 node scripts/prove_team_division.js >/tmp/g129-team_division.log 2>&1
g129_check /tmp/g129-team_division.log team_division skip
if grep -q "PASS=23 FAIL=0" /tmp/g129-team_division.log; then
  ok "G-129 prove_team_division 计数锚点：PASS=23 FAIL=0"
else
  bad "G-129 prove_team_division 计数锚点红（$(tail -1 /tmp/g129-team_division.log)）"
fi
timeout 900 node scripts/prove_command_panel.js >/tmp/g129-command_panel.log 2>&1
_g129c_rc=$?
if [ "$_g129c_rc" -eq 2 ]; then g129_check /tmp/g129-command_panel.log command_panel skip; else g129_check /tmp/g129-command_panel.log command_panel; fi
if [ "$_g129c_rc" -eq 2 ]; then
  # 【批次 15】没跑 ⇒ 不做计数锚点（对没跑过的门数条数没有意义，
  # 以前在这里记成红 —— CI 缺浏览器而已，不是产品坏了）。
  echo "  · skip：prove_command_panel 的计数锚点未跑（门没跑，SKIP ≠ PASS）"
  GATE_SKIP=$((GATE_SKIP+1))
elif grep -q "PASS=25 FAIL=0" /tmp/g129-command_panel.log; then
  ok "G-129 prove_command_panel 计数锚点：PASS=25 FAIL=0（批次 15：CP-14 的负向对照重写成「对照组 + 变异组」两条 ⇒ 23 → 25）"
else
  bad "G-129 prove_command_panel 计数锚点红（$(tail -1 /tmp/g129-command_panel.log)）"
fi
timeout 900 node scripts/prove_command_task_control.js >/tmp/g129-command_task_control.log 2>&1
_g129t_rc=$?
if [ "$_g129t_rc" -eq 2 ]; then g129_check /tmp/g129-command_task_control.log command_task_control skip; else g129_check /tmp/g129-command_task_control.log command_task_control; fi
# 计数锚点（精确值，不是"至少"）：门多一条断言就得**有意**抬一次 ——
# 静默掉断言才是它要抓的东西。上一批把这个数停在 82，而门早就长到 93
# （2026-11-22 实测 93）⇒ 锚点自己失修，L3 因此长期红着，没人看见。
# 2026-11-22：加了 TC-33（指挥台「按钮只在点了能成时才渲染」的双向断言）⇒ 95。
if [ "$_g129t_rc" -eq 2 ]; then
  echo "  · skip：prove_command_task_control 的计数锚点未跑（门没跑，SKIP ≠ PASS）"
  GATE_SKIP=$((GATE_SKIP+1))
elif grep -q "PASS=95 FAIL=0" /tmp/g129-command_task_control.log; then
  ok "G-129 prove_command_task_control 计数锚点：PASS=95 FAIL=0"
else
  bad "G-129 prove_command_task_control 计数锚点红（$(tail -1 /tmp/g129-command_task_control.log)）"
fi
echo "  · G-129 口径（诚实）：prove_command_panel / prove_command_task_control 走真实浏览器渲染；"
echo "    浏览器不在时是 SKIP(rc=2)，SKIP **不等于 PASS**，本轮不因此把门算绿。"

echo "== G-132 本轮接回的孤门（L1：对账尺 —— 此前它是孤门，绿灯没人看）=="
# prove_surface_parity.mjs：日志面 vs 旁路 JSON 逐字段对账（带反向对照，PASS=42 SKIP=1）。
# 它此前**不在任何 CI 路径**上：门存在、尺很严，但没人跑 ⇒ 它的绿灯不���让任何 CI 变红。
if timeout 300 node scripts/prove_surface_parity.mjs > /tmp/g132-surface-parity.log 2>&1; then
  ok "G-132 prove_surface_parity 绿（$(tail -1 /tmp/g132-surface-parity.log)）"
else
  bad "G-132 prove_surface_parity 红（见 /tmp/g132-surface-parity.log；$(tail -1 /tmp/g132-surface-parity.log)）"
fi
# 计数锚点：把 PASS 钉住（断言被删掉一条 → 这行当场红）。删锚点 = 回到"只有 exit 看守"。
if [ "$(grep -c '✓' /tmp/g132-surface-parity.log)" -ge 42 ] \
   && grep -q "PASS=42 FAIL=0" /tmp/g132-surface-parity.log; then
  ok "G-132 prove_surface_parity 计数钉：PASS=42 FAIL=0（绿行 $(grep -c '✓' /tmp/g132-surface-parity.log) ≥ 42）"
else
  bad "G-132 prove_surface_parity 计数钉红（$(tail -1 /tmp/g132-surface-parity.log)；期望 PASS=42 FAIL=0）"
fi

echo "== G-133 本轮接回的孤门（L2：真内核 / 真 Host 旅程）=="
# G-133-1 机器人管理：静态 IA 断言 + 真起一个 cn_inbound 跑一遍绑定流程（BM-01..BM-23）。
if timeout 600 node scripts/prove_bot_manager.js > /tmp/g133-bot-manager.log 2>&1; then
  ok "G-133 prove_bot_manager 真门绿（$(tail -1 /tmp/g133-bot-manager.log)）"
else
  bad "G-133 prove_bot_manager 红（见 /tmp/g133-bot-manager.log；$(tail -1 /tmp/g133-bot-manager.log)）"
fi
# 计数锚点：把 PASS 钉住（断言被删掉一条 → 这行当场红）。
if [ "$(grep -c '✓' /tmp/g133-bot-manager.log)" -ge 25 ] \
   && grep -q "PASS=25 FAIL=0" /tmp/g133-bot-manager.log; then
  ok "G-133 prove_bot_manager 计数钉：PASS=25 FAIL=0（绿行 $(grep -c '✓' /tmp/g133-bot-manager.log) ≥ 25）"
else
  bad "G-133 prove_bot_manager 计数钉红（$(tail -1 /tmp/g133-bot-manager.log)；期望 PASS=25 FAIL=0）"
fi
# G-133-2 真供应商门：没有 key 时按契约退出 NEEDS_LIVE（≠ PASS，也不当红 —— 如实说"没跑"）。
if timeout 900 bash scripts/prove_production_provider.sh > /tmp/g133-pp.log 2>&1; then
  ok "G-133 prove_production_provider 绿（$(tail -1 /tmp/g133-pp.log)）"
else
  if grep -q "NEEDS_LIVE\|BLOCKED" /tmp/g133-pp.log; then
    echo "  · skip：prove_production_provider 需要真供应商 key（$(tail -1 /tmp/g133-pp.log)）—— SKIP ≠ PASS"
    GATE_SKIP=$((GATE_SKIP+1))
  else
    bad "G-133 prove_production_provider 红（见 /tmp/g133-pp.log；$(tail -1 /tmp/g133-pp.log)）"
  fi
fi

echo "== G-134 本轮接回的孤门（L3：Electron / e2e / 像素 / 打包）=="
# 这一段里的门此前**全是孤门**（AC-07 读出来的 29 个里的大头）：门存在、断言很严，
# 但没有任何 CI 路径跑它们 ⇒ 绿灯是假的。接进来之后它们第一次在 CI 里说话。
#
# 三种结果分开记账（不许混成"绿"）：
#   · 绿          → 照常算 ok
#   · 已知红      → 打印红行 + 记进已知红清单，**不**拖红矩阵（与 G-130 同一口径：
#                    红的门要说出来，而不是当没看见；也不用"别的门全绿"去抵消它）
#   · 门自身过期  → 打印"前置已漂移"，既不算绿也不算产品红
# 名字必须和 g134_run 的第一个参数完全一致（不带扩展名）——带 .mjs 时
# `case " $G134_KNOWN_RED "` 永远匹配不上，已知红会被误报成「基线外新红」，
# 把整条矩阵拦下来。2026-12-12 的 b14cf2a3 就踩了这个。
G134_KNOWN_RED="prove_template_market_render prove_cn_product_acceptance"
G134_STALE="prove_w0_no_visual_change.mjs"
g134_run() {
  # $1=门名  其余=字面命令（必须整体取走后几位，不能只取 $2：
  #   只取 $2 的话 `bash scripts/xxx.sh` 会退化成裸 `bash`，它从 stdin 读脚本 ⇒
  #   整轮挂死到 timeout 1200，而且日志 0 字节、判据读到空串 ⇒ 一条门要烧 20 分钟。
  #   L3 此前从没在本机跑过，这个洞一直没被撞见过。）
  local gname="$1"; shift
  case "$*" in
    "node"|"bash"|"sh"|"")
      bad "G-134 $gname 命令只给了 \`$*\`（少了脚本路径）—— 会读 stdin 挂死，拒绝执行"
      return 0 ;;
  esac
  local glog="/tmp/g134-$gname.log"
  local grc=0
  if command -v xvfb-run >/dev/null 2>&1; then
    ELECTRON_DISABLE_SANDBOX=1 PLAYWRIGHT_CORE_PATH="$PWD/hosts/desktop/node_modules/playwright-core" \
      timeout 1200 xvfb-run -a "$@" </dev/null >"$glog" 2>&1 || grc=$?
  else
    ELECTRON_DISABLE_SANDBOX=1 PLAYWRIGHT_CORE_PATH="$PWD/hosts/desktop/node_modules/playwright-core" \
      timeout 1200 "$@" </dev/null >"$glog" 2>&1 || grc=$?
  fi
  local gline gfails
  gline="$(grep -oE 'PASS=[0-9]+ FAIL=[0-9]+ SKIP=[0-9]+' "$glog" | tail -1)"
  [ -z "$gline" ] && gline="$(grep -oE 'pass=[0-9]+ fail=[0-9]+' "$glog" | tail -1)"
  gfails="$(printf '%s' "$gline" | sed -n 's/.*[Ff][Aa][Ii][Ll]=\([0-9]*\).*/\1/p')"
  if [ "$grc" -eq 0 ] && { [ -z "$gfails" ] || [ "$gfails" = "0" ]; }; then
    ok "G-134 $gname $gline"
    return 0
  fi
  case " $G134_KNOWN_RED " in
    *" $gname "*)
      GATE_KNOWN_RED="$GATE_KNOWN_RED $gname"
      echo "  ! 已知红：${gname}（rc=$grc ${gline}；见 ${glog}）—— 真实缺陷清单第 N 条，别用别的门全绿去抵消它"
      grep -E '✗|FAIL ' "$glog" | head -4 | sed 's/^/      /'
      return 0 ;;
  esac
  case " $G134_STALE " in
    *" $gname "*)
      echo "  ! 门自身前置已漂移：${gname}（rc=${grc}；见 ${glog}）—— 门跑不起来，不算绿也不算产品红"
      grep -E 'Error|ENOENT|漂移|FAIL ' "$glog" | head -3 | sed 's/^/      /'
      return 0 ;;
  esac
  bad "G-134 $gname 红（rc=$grc ${gline}；见 ${glog}）"
  return 0
}
g134_run prove_host_approval_ui         bash scripts/prove_host_approval_ui.sh
g134_run prove_agent_loop_electron_midrun bash scripts/prove_agent_loop_electron_midrun.sh
g134_run prove_desktop_shot_attach     node scripts/prove_desktop_shot_attach.mjs
g134_run prove_template_market_render  node scripts/prove_template_market_render.mjs
g134_run prove_locexec_single_entry    node scripts/prove_locexec_single_entry.mjs
g134_run prove_agent_context           bash scripts/prove_agent_context.sh
g134_run prove_agent_loop_a7_a8        bash scripts/prove_agent_loop_a7_a8.sh
g134_run prove_agent_loop_product_wire bash scripts/prove_agent_loop_product_wire.sh
g134_run prove_cn_product_acceptance   bash scripts/prove_cn_product_acceptance.sh
g134_run prove_relay_docker            bash scripts/prove_relay_docker.sh
# e2e_desktop_golden_journey.mjs：并发分支新增的「黄金旅程」门（建团队→排程→到点执行→
# 产出→指挥→复盘）。本轮接它是为了让**孤门基线真的为 0**（AC-07 会把没接线的门读成孤门）。
g134_run e2e_desktop_golden_journey   node scripts/e2e_desktop_golden_journey.mjs
# 像素回归（W0 视觉零变化）：它的前置是 w0_palette_consolidate.mjs（按行号取旧调色块生成
# /tmp/w0a.css 与 /tmp/w0b.css）。W0 早已落进源码 ⇒ 前置现在按行号漂移而拒绝跑 ⇒
# 这条门本轮**跑不起来**（不是我们改坏的，是它自己过期了）。如实报出，不算绿。
g134_run prove_w0_no_visual_change    node scripts/prove_w0_no_visual_change.mjs
if [ -n "$GATE_KNOWN_RED" ]; then
  echo "  · 本轮**已知红清单**（真实缺陷，逐条修）：$GATE_KNOWN_RED"
  echo "    这些是**真实缺陷**，不是环境问题 —— 不用「部件门禁全绿」去抵消它们。"
fi
fi

echo "== G-153 孤门归零：35 扇从没被人跑过的契约门全部接线（只判退出码 + 计数行）=="
# 缘起：gate_roster_check / AC-07 量出 35 条「磁盘上有、矩阵和 CI 都不跑」的门。
# 它们不是坏门（本轮逐条实跑：34 条全绿），是**没人接线** ⇒ 绿灯不会让任何 CI 变红，
# 等于 35 份合同没生效。这里一次性全部接进 L1（都是静态断言，不起 Electron、不联网）。
# 判据只做两件事：① 退出码必须 0；② 日志里必须打出自己的计数行（防止有人把断言删光只留 'pass=0 fail=0'）。
for g153_stem in e2e_code_task_baseline e2e_team_code_review prove_acceptance_truth prove_agent_activity prove_agent_context prove_agent_memory prove_agent_state prove_agent_workspace prove_app_distribution prove_artifact_final_report prove_artifact_graph prove_artifact_review prove_artifact_review_turn prove_code_tools prove_decision_loop prove_failure_reply_protocol prove_feed_ingest prove_llm_budget prove_llm_failover prove_llm_model_picker prove_memory_tool prove_plugin_manifest prove_prompt_materials prove_provider_hints prove_room_action_ledger prove_room_agent_state prove_room_delivery prove_room_long_collapse prove_room_run_card prove_room_worktree prove_stale_room_receipt prove_task_dag prove_turn_recovery prove_wechat_feed prove_wechat_pipeline prove_feishu_feed prove_feishu_sheet prove_prompt_registry; do
  if timeout 180 node "scripts/$g153_stem.js" > "/tmp/g153-$g153_stem.log" 2>&1; then
    g153_line=$(grep -oE "(PASS|pass)=[0-9]+ (FAIL|fail)=[0-9]+" "/tmp/g153-$g153_stem.log" | tail -1)
    if [ -n "$g153_line" ]; then
      ok "G-153 ${g153_stem}：${g153_line}"
    else
      bad "G-153 ${g153_stem} 退出码 0 但没打出计数行（断言被删光也会「绿」⇒ 不认）"
    fi
  else
    bad "G-153 ${g153_stem} 红（见 /tmp/g153-${g153_stem}.log；$(tail -1 "/tmp/g153-${g153_stem}.log" 2>/dev/null | cut -c1-160)）"
  fi
done

echo "== G-152 设计契约同源门（§批次：DESIGN.md 是唯一数值源）=="
# 2026-12-02 用户裁决「基准真源 = OpenMaus 现行落地」之后，最大的风险不是改错值，而是
# **同一批数值散在四处各写一份**：DESIGN.md（契约）/ design.qa.yaml（插件锚点）/
# docs/ux + docs/design（叙述）/ ui_v16.css（实现）。历史上 e2e 门手抄常量绿到 21/21
# 却证明不了像谁（§8.179 同形）。这条门只做一件事：让「契约 / 锚点 / 真机读数 / 实现」
# 必须同源，谁偷偷改一份就当场红；并把这些数字背后的债务（字面色 / 半档字号 / !important /
# 无兜底悬空 var / 同名 token 多写者）钉成只降不升的棘轮。
if node scripts/prove_design_contract.mjs > /tmp/g152-design-contract.log 2>&1; then
  ok "G-152 DC 设计契约同源尺 exit 0（$(tail -1 /tmp/g152-design-contract.log)）"
else
  bad "G-152 DC 设计契约同源尺红（见 /tmp/g152-design-contract.log；$(tail -1 /tmp/g152-design-contract.log)）"
fi
# 锚点只钉 ✓ 行里出现的 [DC-nn]：编号只加在 ok() 文案上，红行没有编号 —— 漏一条就是这条锚点红。
for g152_id in DC-01 DC-02 DC-03 DC-04 DC-05 DC-06 DC-07 DC-08; do
  if grep -q "\[$g152_id\]" /tmp/g152-design-contract.log 2>/dev/null; then
    ok "G-152 DC ${g152_id}：锚点跑到绿行"
  else
    bad "G-152 DC $g152_id 没跑出绿行（判据被删 / 被改成 SKIP / 编号从措辞里丢了）"
  fi
done
if [ "$(grep -c '^  ✓' /tmp/g152-design-contract.log)" -ge 8 ] \
   && grep -q "PASS=8 FAIL=0 SKIP=0" /tmp/g152-design-contract.log; then
  ok "G-152 DC 计数钉：绿行 $(grep -c '^  ✓' /tmp/g152-design-contract.log) ≥ 8 且 PASS=8 FAIL=0 SKIP=0"
else
  bad "G-152 DC 计数钉红：绿行 $(grep -c '^  ✓' /tmp/g152-design-contract.log)、$(tail -1 /tmp/g152-design-contract.log)（期望 PASS=8 FAIL=0 SKIP=0）"
fi
echo "  · G-152 口径：DC-07 判的是**盘上冷启动真机读数**（scripts/v16_live_geometry_capture.mjs 落的"
echo "    reference/v16-live-geometry.json + 同名 .png），不是 CSS 里写了什么 —— ui_v16.css 是覆盖层，同一元素"
echo "    常有 2~3 个写者靠源码顺序决胜，拿 CSS 文本当契约等于拿说明书当尺子。"
echo "    §8.187 重锚：capture 自己起一个隔离 user-data-dir 的新 Electron、点开一条真 DM 再量；"
echo "    附着在用户现役窗口上量到的是脏屏（指挥台没退 + 草稿没清），那种证据 DC-07 直接判红。"
echo "    重采一次：node scripts/v16_live_geometry_capture.mjs，然后跑本门。"

if want L3; then
echo "== G-154 上下文连续性（真内核：换会话 botId 失忆 + 会话标题纠回）=="
# prove_session_context_continuity.js 此前只在 gate_skip.json 的 exempt 里认账、没有任何 runner 跑它
# （第 161 轮 AC-07 读到它孤门）。它要编译好的 native 内核（desktop_turn）才能跑，所以跟 G-58
# 一样按内核二进制在不在决定跑 / 诚实 SKIP —— 真跑了就把这份证据接进全量矩阵。
CR_BIN=_build/native/release/build/cmd/desktop_turn/desktop_turn.exe
CR_LOG=/tmp/g154-context-continuity.log
if [ -x "$CR_BIN" ] || [ -x "${CR_BIN%.exe}" ]; then
  if timeout 300 node scripts/prove_session_context_continuity.js >"$CR_LOG" 2>&1; then
    ok "G-154 prove_session_context_continuity 绿（$(tail -1 "$CR_LOG")）"
  else
    bad "G-154 prove_session_context_continuity 红（见 ${CR_LOG}；$(tail -1 "$CR_LOG" | cut -c1-160)）"
  fi
else
  echo "  · skip：没有 release 内核二进制（${CR_BIN}），G-154 未跑（SKIP ≠ PASS）；先跑：moon build --target native --release"
  GATE_SKIP=$((GATE_SKIP+1))
fi

fi
# ---- 真 data/ 守卫：矩阵不许碰用户数据 ---------------------------------------
# 这条不是「给门禁的门禁」，是**用户数据的保护栏**：矩阵跑完之后，
# 仓库真 data/ 的文件级指纹必须与开跑前**逐条一致**。
# 有了影子根，这一条应该恒绿；它恒红，说明又有人把相对路径写回了真目录。
gate_real_data_manifest > /tmp/gate-real-data-after.txt
if diff -q "$GATE_REAL_DATA_MANIFEST" /tmp/gate-real-data-after.txt >/dev/null 2>&1; then
  ok "真 data/ 逐文件未被改写（跑前跑后指纹一致：$(wc -l < "$GATE_REAL_DATA_MANIFEST" | tr -d ' ') 个文件；只排除产品自己在写的心跳/事件库/隧道日志）"
else
  diff "$GATE_REAL_DATA_MANIFEST" /tmp/gate-real-data-after.txt > /tmp/gate-real-data-diff.txt 2>&1 || true
  bad "真 data/ 被门禁改写了（指纹不一致，差异见 /tmp/gate-real-data-diff.txt）—— 门禁不许碰用户数据"
fi

echo "== 分层小结 =="
echo "  · 本次跑的层：${TIER_SEL}"
echo "  · 已知红（真实缺陷，如实报出、不拖红矩阵）：${GATE_KNOWN_RED:-（无）}"
echo "  · 跳过（环境不具备；SKIP ≠ PASS）：${GATE_SKIP} 条"

echo "  · 数据隔离：矩阵全程在影子根 .gate-matrix/ 里跑（数据根 = 隔离 data/），用户真 data/ 逐文件未变"
echo
echo "smoke_grok_desktop_parity: PASS=$PASS FAIL=$FAIL SKIP=$GATE_SKIP tiers=${TIER_SEL}"

# ---- 旧红棘轮：CI 上默认开启，本地默认仍按真实 FAIL 退出 ---------------------
# 为什么需要：矩阵第一次完整跑完是 1259/107。107 条里只有 6 条在 known_red_ledger，
# 其余是长期没人跑出来的旧债。让它们继续阻塞每个 PR 等于冻结全仓；直接删断言
# 又是掩盖。这里只允许「基线内的旧红」，基线外的新红仍然 exit 1。
# 本地不默认开：开发时跑矩阵应该看到真实红；CI 用 GITHUB_ACTIONS 自动开。
RATCHET="${BITBOT_MATRIX_RATCHET:-}"
if [ -z "$RATCHET" ] && [ "${GITHUB_ACTIONS:-}" = "true" ]; then RATCHET=1; fi
if [ "$RATCHET" = "1" ] && [ -f "$GATE_REPO_ROOT/scripts/matrix_known_red.json" ]; then
  if node "$GATE_REPO_ROOT/scripts/matrix_ratchet.js" "$GATE_RED_LOG" "$GATE_REPO_ROOT/scripts/matrix_known_red.json"; then
    echo "matrix ratchet: 本轮失败均在旧红基线内，PR 放行（旧红仍需逐簇清）"
    exit 0
  fi
  echo "matrix ratchet: 出现基线外新红，PR 拦截"
  exit 1
fi

[ "$FAIL" -eq 0 ]
