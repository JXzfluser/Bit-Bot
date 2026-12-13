#!/usr/bin/env bash
# 工具链只用一版（D-016 / D-022）：找到「能编译这棵树」的 moon，否则当场说清楚。
#
# 为什么需要这个文件
# ------------------
# 以前每个脚本开头都写 `export PATH="${HOME}/.moon/bin:${PATH}"`，等于**无条件**
# 把本机那份 moon 顶到最前。本机是 0.1.20261012 时，明明 `PATH` 前面已经有新版本，
# 也会被换掉，于是整棵树报 172 个
# `OrdinaryStoreIo does not implement trait Eq / Debug` —— 看起来像源码坏了，
# 实际是用错工具链，而且报错里一个字都没提版本。第 45 轮打一次包踩中一次。
#
# 口径（照抄即可）
#   . "$ROOT/scripts/moon_env.sh"
#   bitbot_use_moon || exit 2          # 真要用 moon 的脚本
#   bitbot_use_moon_soft || true       # 只跑 node、顺手 prepend 过的脚本
#
# 选哪一份：先看调用方指定的（BITBOT_MOON / BITBOT_MOON_BIN / 已在 PATH 上的 moon），
# 再看 BITBOT_MOON_FALLBACKS（默认 ~/.moon/bin/moon 与 /tmp/moon-full/bin/moon）；
# **只认版本够的**，都不够就把每份的版本打出来并返回 2，
# 而不是让 172 个假错误替它说话。
#
# 不做什么：不自动下载/安装工具链（联网装 SDK 是人的决定），不改 CI。

BITBOT_MOON_MIN="${BITBOT_MOON_MIN:-0.1.20261207}"
BITBOT_MOON_FALLBACKS="${BITBOT_MOON_FALLBACKS-${HOME}/.moon/bin/moon:/tmp/moon-full/bin/moon}"

# 版本号点分数字比较：$1 >= $2 返回 0。
_bitbot_ver_ge() {
  awk -v a="$1" -v b="$2" 'BEGIN{
    n = split(a, A, "."); m = split(b, B, ".")
    for (i = 1; i <= 3; i++) {
      x = (i <= n ? A[i] : 0) + 0
      y = (i <= m ? B[i] : 0) + 0
      if (x > y) exit 0
      if (x < y) exit 1
    }
    exit 0
  }'
}

_bitbot_moon_version() {
  "$1" version 2>/dev/null | head -1 | awk '{print $2}'
}

# 候选列表（去重、保序）：BITBOT_MOON、BITBOT_MOON_BIN、PATH 上的 moon、fallbacks。
_bitbot_moon_candidates() {
  local onpath fb item
  local -a list=()
  [ -n "${BITBOT_MOON:-}" ] && list+=("${BITBOT_MOON}")
  [ -n "${BITBOT_MOON_BIN:-}" ] && list+=("${BITBOT_MOON_BIN}")
  onpath="$(command -v moon 2>/dev/null || true)"
  [ -n "$onpath" ] && list+=("$onpath")
  fb="${BITBOT_MOON_FALLBACKS}"
  if [ -n "$fb" ]; then
    local IFS=':'
    # shellcheck disable=SC2206
    local -a extra=($fb)
    unset IFS
    for item in ${extra[@]+"${extra[@]}"}; do
      [ -n "$item" ] && list+=("$item")
    done
  fi
  local seen="|" c
  for c in ${list[@]+"${list[@]}"}; do
    case "$seen" in *"|${c}|"*) continue ;; esac
    seen="${seen}${c}|"
    printf '%s\n' "$c"
  done
}

# 成功：0（PATH 与 MOON_HOME 已指向可用版本）；找不到可用版本：2。
bitbot_use_moon() {
  local cand ver dir
  while IFS= read -r cand; do
    [ -n "$cand" ] && [ -x "$cand" ] || continue
    ver="$(_bitbot_moon_version "$cand")"
    if [ -n "$ver" ] && _bitbot_ver_ge "$ver" "$BITBOT_MOON_MIN"; then
      dir="$(cd "$(dirname "$cand")" && pwd)"
      case ":${PATH}:" in
        *":${dir}:"*) ;;
        *) PATH="${dir}:${PATH}" ;;
      esac
      export PATH
      # moon 的模块缓存挂在 MOON_HOME 下；换二进制不换 MOON_HOME 会读到半截缓存。
      MOON_HOME="$(cd "${dir}/.." && pwd)"
      export MOON_HOME
      BITBOT_MOON_BIN="$cand"
      export BITBOT_MOON_BIN
      if [ "${BITBOT_MOON_QUIET:-0}" != "1" ]; then
        echo "[moon_env] ${ver} @ ${dir} (need >= ${BITBOT_MOON_MIN})" >&2
      fi
      return 0
    fi
  done < <(_bitbot_moon_candidates)

  echo "error: 需要 moon >= ${BITBOT_MOON_MIN}（D-016 迁到这版语法），本机没有可用的：" >&2
  while IFS= read -r cand; do
    [ -n "$cand" ] || continue
    if [ -x "$cand" ]; then
      echo "  ${cand} -> $(_bitbot_moon_version "$cand")" >&2
    else
      echo "  ${cand} -> 不存在" >&2
    fi
  done < <(_bitbot_moon_candidates)
  echo "  旧版会把新语法报成 'X does not implement trait Eq/Debug'（上百个头文件全红），那不是源码坏了。" >&2
  echo "  装最新 Moon，或 BITBOT_MOON=/path/to/moon ...；CI 装的就是最新版（见 D-016）。" >&2
  return 2
}

# 软版本：有版本够的就用它，没有就**什么也不改**并返回非零。
# 给「只跑 node、顺手 prepend 了一下」的脚本用：它们不该因为没有工具链而失败，
# 但也不该把本机那份旧 moon 顶到 PATH 最前（D-022）。
bitbot_use_moon_soft() {
  local prev="${BITBOT_MOON_QUIET:-}"
  BITBOT_MOON_QUIET=1
  bitbot_use_moon 2>/dev/null
  local rc=$?
  if [ -n "$prev" ]; then BITBOT_MOON_QUIET="$prev"; else unset BITBOT_MOON_QUIET; fi
  return "$rc"
}
