"""Compile + call the native macOS helper (bitbot_cu_mac.swift).

The helper is built on first use with the system Swift compiler and cached
under ~/Library/Caches/BitBot/cu-mac (override with BITBOT_CU_MAC_CACHE or
provide a prebuilt binary with BITBOT_CU_MAC_BIN). No PyObjC, no pip install.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Optional

try:
    import fcntl
except ImportError:  # pragma: no cover
    fcntl = None

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "bitbot_cu_mac.swift"
REPO_ROOT = HERE.parents[1]


class HelperUnavailable(RuntimeError):
    """The native helper cannot be built or run in this environment."""


def cache_dir() -> Path:
    override = (os.environ.get("BITBOT_CU_MAC_CACHE") or "").strip()
    if override:
        return Path(override)
    return Path.home() / "Library" / "Caches" / "BitBot" / "cu-mac"


def _is_exec(p: Path) -> bool:
    return p.is_file() and os.access(str(p), os.X_OK)


def ensure_binary() -> Path:
    override = (os.environ.get("BITBOT_CU_MAC_BIN") or "").strip()
    if override:
        p = Path(override)
        if _is_exec(p):
            return p
        raise HelperUnavailable(f"BITBOT_CU_MAC_BIN 不可执行：{override}")
    if not SOURCE.is_file():
        raise HelperUnavailable(f"helper source missing: {SOURCE}")
    target = cache_dir() / "bitbot_cu_mac"
    src_mtime = SOURCE.stat().st_mtime
    if _is_exec(target) and target.stat().st_mtime >= src_mtime:
        return target
    swiftc = shutil.which("swiftc") or ("/usr/bin/swiftc" if Path("/usr/bin/swiftc").exists() else None)
    if not swiftc:
        raise HelperUnavailable("未找到 swiftc（需要 Xcode Command Line Tools：xcode-select --install）")
    target.parent.mkdir(parents=True, exist_ok=True)
    lock = target.with_suffix(".lock")
    with open(lock, "w") as lf:
        if fcntl is not None:
            fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
        try:
            if _is_exec(target) and target.stat().st_mtime >= src_mtime:
                return target
            fd, tmp = tempfile.mkstemp(prefix="bitbot_cu_mac.", dir=str(target.parent))
            os.close(fd)
            try:
                proc = subprocess.run(
                    [swiftc, "-O", "-swift-version", "5", str(SOURCE), "-o", tmp],
                    capture_output=True,
                    text=True,
                    timeout=180,
                )
                if proc.returncode != 0 or not _is_exec(Path(tmp)):
                    raise HelperUnavailable(
                        "swiftc 编译失败：" + (proc.stderr or proc.stdout or "").strip()[:600]
                    )
                os.replace(tmp, str(target))
            finally:
                try:
                    if os.path.exists(tmp):
                        os.unlink(tmp)
                except OSError:
                    pass
        finally:
            if fcntl is not None:
                fcntl.flock(lf.fileno(), fcntl.LOCK_UN)
    return target


def run(cmd: str, args: Optional[list[str]] = None, timeout: float = 20.0) -> dict[str, Any]:
    """Run one helper subcommand and return its JSON object (never raises for
    non-zero helper exits; raises HelperUnavailable when the binary is missing)."""
    binary = ensure_binary()
    argv = [str(binary), cmd] + [str(a) for a in (args or [])]
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "helper_timeout", "command": cmd}
    except OSError as exc:
        raise HelperUnavailable(str(exc)) from None
    text = (proc.stdout or "").strip()
    data: dict[str, Any] = {}
    for line in reversed(text.splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                parsed = json.loads(line)
                if isinstance(parsed, dict):
                    data = parsed
                    break
            except json.JSONDecodeError:
                continue
    if not data:
        data = {
            "ok": False,
            "error": (proc.stderr or proc.stdout or "helper_no_json").strip()[:400],
        }
    data.setdefault("_exit_code", proc.returncode)
    if proc.stderr and proc.stderr.strip() and data.get("ok") is False and "error" not in data:
        data["stderr"] = proc.stderr.strip()[:400]
    return data


def helper_version() -> str:
    try:
        st = SOURCE.stat()
        return f"{int(st.st_mtime)}:{st.st_size}"
    except OSError:
        return "missing"


def compile_warmup() -> dict[str, Any]:
    """Ensure the helper is compiled; returns a small status dict."""
    t0 = time.time()
    try:
        binary = ensure_binary()
        return {"ok": True, "binary": str(binary), "ms": round((time.time() - t0) * 1000)}
    except HelperUnavailable as exc:
        return {"ok": False, "error": str(exc)}