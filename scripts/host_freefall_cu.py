#!/usr/bin/env python3
"""BitBot Host computer_use adapter for the Freefall control core (macOS).

Two entry points:
1. Direct CLI (same flags as scripts/host_box_chrome_cu.py plus --mode/--target-app):
     python3 scripts/host_freefall_cu.py --command 'click 120 240' \
       --artifact-dir data/journal/computer-use/cu-1 --mode dry-run
2. Imported by scripts/host_box_chrome_cu.py on macOS when the command uses
   Freefall line grammar (`click 10 20`, `type "hi"`, ...):
     handled = maybe_handle_host_command(command, artifact_dir, url)

Outputs a cu_run.json compatible with executeComputerUse() in
hosts/shared/host_ffi.js (navigate / gui / outcome / agent_loop / evidence).

Attribution: control grammar, AX/Quartz execution plans, safety gate and
modes are adapted from Freefall (MIT, github.com/walidboulanouar/freefall).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from cu_freefall import swift_helper  # noqa: E402
from cu_freefall.driver import (  # noqa: E402
    is_freefall_command,
    normalize_mode,
    run_command_lines,
)


def _short_errors(res: dict[str, Any]) -> str:
    parts: list[str] = []
    if res.get("error"):
        parts.append(str(res.get("error")))
    for row in res.get("results") or []:
        if row.get("ok"):
            continue
        err = row.get("error") or row.get("approval_reason") or ""
        if err:
            parts.append(str(err))
    return "; ".join(dict.fromkeys(parts))[:1000]


def _summary_text(res: dict[str, Any], command: str) -> str:
    mode = res.get("mode") or "dry-run"
    rows = res.get("results") or []
    if res.get("fatal"):
        return f"freefall {mode}: blocked — {res.get('fatal')}"
    if res.get("needs_approval"):
        return f"freefall {mode}: needs approval — {res.get('approval_reason') or ''}".strip()
    if mode == "dry-run":
        planned = sum(len(r.get("planned") or []) for r in rows)
        return f"freefall dry-run: {len(rows)} 条命令，计划 {planned} 个输入事件（未注入）"
    if mode == "guide":
        ann = len(res.get("annotations") or [])
        return f"freefall guide: {len(rows)} 条只读步骤，{ann} 个标注（未注入输入）"
    injected = sum(1 for r in rows if r.get("injected"))
    posted = sum(int(r.get("posted") or 0) for r in rows)
    vias = sorted({str(r.get("via")) for r in rows if r.get("via")})
    if injected:
        return f"freefall {mode}: {len(rows)} 条命令，{injected} 条已执行（via {', '.join(vias)}），共 {posted} 个输入事件"
    if rows:
        return f"freefall {mode}: {len(rows)} 条命令，未注入输入"
    return f"freefall {mode}: 没有可执行命令（{command[:80]}）"


def build_host_summary(
    res: dict[str, Any],
    *,
    command: str,
    artifact_dir: Path,
    url: str = "",
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Turn a freefall_run result into BitBot's cu_run.json shape."""
    rows = res.get("results") or []
    mode = res.get("mode") or "dry-run"
    actions_ok = all(bool(r.get("ok")) for r in rows) if rows else bool(res.get("ok"))
    injected = any(r.get("injected") for r in rows)
    posted = sum(int(r.get("posted") or 0) for r in rows)
    planned_count = sum(len(r.get("planned") or []) for r in rows)
    screenshot = res.get("screenshot") or {}
    screenshot_ok = bool(screenshot.get("ok"))
    annotations = res.get("annotations") or []
    # Residual means "no real OS action happened"; a dry-run/guide leaves it
    # true honestly, a successful live injection closes it.
    residual = not injected
    evidence = str(artifact_dir / "freefall_run.json")
    outcome = {
        "agent_id": f"cu-freefall-{artifact_dir.name}",
        "summary": _summary_text(res, command),
        "final_url": url or None,
        "blocked_on_signin": False,
        "checkout_stage": "n/a",
        "pretend_purchased": False,
        "pretend_booked": False,
        "pretend_ordered": False,
        "os_window": True,
        "os_window_automation_residual": residual,
        "actions_ok": actions_ok,
        "screenshot_ok": screenshot_ok,
        "vision_ok": bool(annotations),
        "ocr": False,
        "ocr_residual": True,
        "paid_checkout_attempted": False,
        "mode": mode,
        "needs_approval": bool(res.get("needs_approval")),
        "approval_reason": res.get("approval_reason"),
    }
    gui = {
        "box_chrome_process": False,
        "gui_mode": f"macos-freefall-{mode}",
        "os_window": True,
        "os_window_automation_residual": residual,
        "native_os_input": {
            "platform": "darwin",
            "permissions": res.get("permissions") or {},
            "frontmost": res.get("frontmost") or {},
            "helper_ok": res.get("helper_ok"),
            "helper_error": res.get("helper_error"),
        },
        "native_os_act": {
            "enabled": mode in ("background", "drive"),
            "ok": bool(injected and actions_ok),
            "via": sorted({str(r.get("via")) for r in rows if r.get("via")}),
            "injected": injected,
            "posted": posted,
            "planned": planned_count,
            "results": [
                {
                    "index": r.get("index"),
                    "verb": r.get("verb"),
                    "ok": bool(r.get("ok")),
                    "via": r.get("via"),
                    "posted": r.get("posted"),
                    "error": r.get("error"),
                    "verdict": r.get("verdict"),
                    "code": r.get("code"),
                }
                for r in rows
            ],
            "freefall_mode": mode,
        },
        "actions": {
            "ok": actions_ok and not res.get("needs_approval"),
            "actions": [r.get("via") for r in rows],
            "results_count": len(rows),
        },
        "screenshot": screenshot if screenshot_ok else {"ok": False},
        "vision_plan": {
            "ok": bool(annotations) or bool(res.get("permissions", {}).get("accessibility_trusted")),
            "steps": annotations,
            "blocked_on_signin": False,
        },
        "freefall": {
            "mode": mode,
            "helper_ok": res.get("helper_ok"),
            "permissions": res.get("permissions") or {},
            "mapping": res.get("mapping") or {},
            "elapsed_ms": res.get("elapsed_ms"),
            "needs_approval": bool(res.get("needs_approval")),
            "approval_reason": res.get("approval_reason"),
            "denied": bool(res.get("denied")),
            "stopped": bool(res.get("stopped")),
            "annotations": annotations,
            "notes": res.get("notes") or [],
            "says": res.get("says") or [],
            "done": res.get("done"),
        },
    }
    navigate = {
        "url": url or None,
        "navigate_reachable": False,
        "public_page": bool(url),
        "blocked": False,
        "http_status": 0,
        "evidence": "freefall mac backend — local AX/Quartz control (no URL fetch)",
    }
    agent_loop = {
        "observe": {
            "frontmost": res.get("frontmost") or {},
            "permissions": res.get("permissions") or {},
        },
        "act": {
            "gui_mode": gui["gui_mode"],
            "actions": [r.get("via") for r in rows],
        },
        "vision": {
            "ok": bool(annotations),
            "steps": annotations,
            "annotations": annotations,
        },
        "outcome": outcome,
    }
    summary = {
        "ok": bool(res.get("ok")),
        "mode": "host_freefall_cu",
        "command": command,
        "evidence": evidence,
        "artifact_dir": str(artifact_dir),
        "navigate": navigate,
        "gui": gui,
        "outcome": outcome,
        "agent_loop": agent_loop,
        "freefall": gui["freefall"],
        "results": rows,
    }
    # executeComputerUse in host_ffi.js reads these top-level fields from cuHit.stdout.
    ref = {
        "evidence": evidence,
        "mode": "host_freefall_cu",
        "summary": outcome["summary"],
        "freefall_mode": mode,
        "injected": injected,
        "posted": posted,
        "planned": planned_count,
    }
    return summary, ref


def run_host_command(
    command: str,
    artifact_dir: Path,
    *,
    url: str = "",
    mode: Optional[str] = None,
    default_mode: str = "background",
    target_app: str = "",
) -> int:
    artifact_dir.mkdir(parents=True, exist_ok=True)
    try:
        m = normalize_mode(mode, default=default_mode)
        res = run_command_lines(
            command,
            mode=m,
            default_mode=default_mode,
            artifact_dir=artifact_dir,
            target_app=target_app,
        )
    except Exception as exc:  # noqa: BLE001
        res = {
            "ok": False,
            "mode": mode or default_mode,
            "fatal": "exception",
            "error": str(exc)[:400],
            "results": [],
            "permissions": {},
            "screenshot": {"ok": False},
        }
    summary, _ref = build_host_summary(res, command=command, artifact_dir=artifact_dir, url=url)
    try:
        (artifact_dir / "cu_run.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    except OSError:
        pass
    print(json.dumps(summary, ensure_ascii=False))
    return 0


def maybe_handle_host_command(
    command: str,
    artifact_dir: Path,
    url: str = "",
    *,
    mode: Optional[str] = None,
    target_app: Optional[str] = None,
) -> Optional[int]:
    """Return exit code when this command belongs to the Freefall backend,
    else None so host_box_chrome_cu.py continues on the box_chrome path."""
    if sys.platform != "darwin":
        return None
    if not is_freefall_command(command or ""):
        return None
    app = (target_app if target_app is not None else os.environ.get("BITBOT_CU_TARGET_APP", "")).strip()
    return run_host_command(
        command,
        artifact_dir,
        url=url,
        mode=mode or os.environ.get("BITBOT_CU_MODE") or None,
        default_mode="background",
        target_app=app,
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="BitBot Freefall macOS computer_use backend")
    ap.add_argument("--url", default="")
    ap.add_argument("--command", default="")
    ap.add_argument("--artifact-dir", default="", help="evidence directory (required for --command runs)")
    ap.add_argument("--gui-mode", default="")
    ap.add_argument("--mode", default="", help="dry-run|guide|background|drive (default: env BITBOT_CU_MODE or dry-run)")
    ap.add_argument("--target-app", default="")
    ap.add_argument("--allow-risky", action="store_true")
    ap.add_argument("--probe", action="store_true", help="print permissions/frontmost probe and exit")
    ap.add_argument("--warmup", action="store_true", help="compile the Swift helper and exit")
    args = ap.parse_args()

    if args.warmup:
        print(json.dumps(swift_helper.compile_warmup(), ensure_ascii=False))
        return 0
    if args.probe:
        print(json.dumps(swift_helper.run("probe"), ensure_ascii=False))
        return 0

    if not args.artifact_dir:
        ap.error("--artifact-dir is required for --command runs")
    artifact_dir = Path(args.artifact_dir)
    artifact_dir.mkdir(parents=True, exist_ok=True)
    default_mode = args.mode or "dry-run"
    t0 = time.time()
    try:
        m = normalize_mode(args.mode or None, default=default_mode)
        res = run_command_lines(
            args.command,
            mode=m,
            default_mode=default_mode,
            artifact_dir=artifact_dir,
            target_app=args.target_app,
            allow_risky=args.allow_risky,
        )
    except Exception as exc:  # noqa: BLE001
        res = {
            "ok": False,
            "mode": args.mode or "dry-run",
            "fatal": "exception",
            "error": str(exc)[:400],
            "results": [],
            "permissions": {},
            "screenshot": {"ok": False},
        }
    summary, _ref = build_host_summary(res, command=args.command, artifact_dir=artifact_dir, url=args.url)
    summary["elapsed_ms_host"] = round((time.time() - t0) * 1000)
    try:
        (artifact_dir / "cu_run.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    except OSError:
        pass
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())