"""BitBot computer_use driver backed by the Freefall control core.

Modes (same as Freefall):
  dry-run     parse + safety + plan OS events, post nothing, capture nothing
  guide       inspect / point / say only, never mutates input
  background  AX first (press/focus/type), else CGEventPostToPid: pointer stays put
  drive       real CGEventPost to the HID stream (moves the pointer / focuses apps)

Modes are opt-in: direct CLI defaults to dry-run; the BitBot Host wrapper
passes default_mode="background" after the existing computer_use approval gate.
"""

from __future__ import annotations

import copy
import json
import os
import re
import shutil
import subprocess
import time
from contextlib import nullcontext
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from . import swift_helper
from .commands import (
    Command,
    Rejected,
    element_describe,
    element_name,
    parse_all,
)
from .events import HeldState, Mapping, OSEvent, plan_events, release_all
from .safety import (
    LIVE_MODES,
    MODES,
    AgentActing,
    Verdict,
    acting_lock,
    default_stop_file,
    evaluate,
)

TEXT_ROLES = {"AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"}
MODE_ALIASES = {
    "dryrun": "dry-run",
    "dry_run": "dry-run",
    "dry": "dry-run",
    "bg": "background",
    "live": "drive",
    "hid": "drive",
}


def normalize_mode(mode: Optional[str], default: str = "dry-run") -> str:
    raw = (mode or os.environ.get("BITBOT_CU_MODE") or default or "dry-run").strip().lower()
    raw = MODE_ALIASES.get(raw, raw)
    if raw not in MODES:
        raise ValueError(f"unknown mode {raw!r}; use one of {', '.join(MODES)}")
    return raw


@dataclass
class ElementTable:
    rows: list[dict[str, Any]] = field(default_factory=list)
    pid: int = 0
    table: Optional[str] = None
    app: str = ""

    @classmethod
    def from_rows(cls, rows: list[dict[str, Any]], pid: int, table: Optional[str], app: str = "") -> "ElementTable":
        return cls(rows=list(rows), pid=int(pid or 0), table=table, app=app)

    def get(self, n: int) -> Optional[dict[str, Any]]:
        for r in self.rows:
            try:
                if int(r.get("n") or 0) == int(n):
                    return r
            except (TypeError, ValueError):
                continue
        return None


def _name_of(el: dict[str, Any]) -> str:
    for k in ("title", "label", "placeholder", "help", "id", "value"):
        v = el.get(k)
        if isinstance(v, str) and v.strip():
            return v.strip()
    return ""


def _hit_target_name(hit: Optional[dict[str, Any]]) -> str:
    if not hit:
        return ""
    chain = hit.get("chain") or []
    for el in chain[:3]:
        if not isinstance(el, dict):
            continue
        if el.get("role") == "AXApplication":
            break
        name = _name_of(el)
        if name:
            return name[:120]
    return ""


def _capture_screenshot(path: Path) -> dict[str, Any]:
    binp = shutil.which("screencapture") or "/usr/sbin/screencapture"
    if not Path(binp).exists():
        return {"ok": False, "error": "screencapture_missing"}
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        proc = subprocess.run([binp, "-x", "-t", "png", str(path)], capture_output=True, text=True, timeout=15)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)[:200]}
    if proc.returncode != 0 or not path.exists() or path.stat().st_size == 0:
        return {"ok": False, "error": (proc.stderr or "screencapture_failed").strip()[:200]}
    return {"ok": True, "path": str(path), "bytes": path.stat().st_size, "tool": "screencapture"}


def _events_file(artifact_dir: Path, events: list[OSEvent], seq: int) -> Path:
    p = artifact_dir / f"events-{seq}.json"
    p.write_text(json.dumps([e.to_wire() for e in events], ensure_ascii=False), encoding="utf-8")
    return p


class Session:
    def __init__(
        self,
        *,
        mode: str,
        artifact_dir: Path,
        target_app: str = "",
        allow_risky: bool = False,
        stop_file: Optional[Path] = None,
        use_lock: bool = True,
        capture: bool = True,
        helper_run=None,
    ):
        self.mode = mode
        self.artifact_dir = artifact_dir
        self.target_app = (target_app or "").strip()
        self.allow_risky = allow_risky or os.environ.get("BITBOT_CU_RISKY_OK", "").strip().lower() in (
            "1", "true", "yes", "on",
        )
        self.stop_file = stop_file or default_stop_file()
        self.use_lock = use_lock
        self.capture = capture
        self.helper = helper_run or swift_helper.run
        self.probe: dict[str, Any] = {}
        self.helper_ok = False
        self.helper_error = ""
        self.target_error = ""
        self.mapping = Mapping()
        self.held = HeldState()
        self.seq = 0
        self.screenshot: dict[str, Any] = {"ok": False}
        self.table: Optional[ElementTable] = None
        self.target_pid: Optional[int] = None
        self.last_pid: Optional[int] = None
        self.frontmost: dict[str, Any] = {}
        self._hits: dict[tuple[int, int], dict[str, Any]] = {}
        self.rows: list[dict[str, Any]] = []
        self.annotations: list[dict[str, Any]] = []
        self.notes: list[str] = []
        self.tasks: list[dict[str, Any]] = []
        self.says: list[str] = []
        self.done_summary: Optional[str] = None
        self.needs_approval = False
        self.approval_reason = ""
        self.stopped = False
        self.denied = False

    # ---- helpers -----------------------------------------------------

    def _call(self, cmd: str, args: Optional[list[str]] = None, timeout: float = 20.0) -> dict[str, Any]:
        try:
            return self.helper(cmd, args or [], timeout=timeout)
        except swift_helper.HelperUnavailable as exc:
            self.helper_error = str(exc)
            return {"ok": False, "error": "helper_unavailable", "detail": str(exc)}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)[:200]}

    def probe_permissions(self) -> None:
        r = self._call("probe", timeout=10)
        self.probe = r
        self.helper_ok = bool(r.get("ok"))
        if not self.helper_ok:
            self.helper_error = str(r.get("error") or self.helper_error or "helper_unavailable")
        self.frontmost = r.get("frontmost") or {}
        self.mapping = Mapping.from_screen(r.get("main_screen") or {})
        if self.target_app and self.helper_ok:
            pid = self._resolve_app(self.target_app)
            if pid:
                self.target_pid = pid
                self.last_pid = pid
            else:
                self.target_error = "target_app_not_running"

    def _resolve_app(self, name: str) -> Optional[int]:
        r = self._call("elements", ["--app", name, "--limit", "1"], timeout=8)
        if not r.get("ok"):
            return None
        try:
            return int(r.get("pid") or 0) or None
        except (TypeError, ValueError):
            return None

    def frontmost_pid(self) -> Optional[int]:
        try:
            p = int(self.frontmost.get("pid") or 0)
            return p or None
        except (TypeError, ValueError):
            return None

    def hit(self, gx: float, gy: float) -> dict[str, Any]:
        key = (round(gx), round(gy))
        if key in self._hits:
            return self._hits[key]
        if not self.helper_ok:
            res: dict[str, Any] = {"ok": False, "error": "helper_unavailable"}
        else:
            res = self._call("hit", ["--x", f"{gx:.2f}", "--y", f"{gy:.2f}"], timeout=6)
        self._hits[key] = res
        return res

    def ensure_screenshot(self) -> dict[str, Any]:
        if self.screenshot.get("ok") or self.screenshot.get("attempted"):
            return self.screenshot
        self.screenshot = {"ok": False, "attempted": True}
        if not self.probe.get("screen_recording", False):
            self.screenshot["error"] = "screen_recording_not_granted"
            return self.screenshot
        self.screenshot = _capture_screenshot(self.artifact_dir / "screenshot.png")
        return self.screenshot

    def ensure_table(self) -> Optional[ElementTable]:
        if self.table is not None:
            return self.table
        if not self.helper_ok:
            return None
        pid = self.target_pid or self.frontmost_pid()
        if not pid:
            return None
        r = self._call("elements", ["--pid", str(pid), "--limit", "150"], timeout=10)
        if not r.get("ok"):
            return None
        self.table = ElementTable.from_rows(
            r.get("elements") or [], int(r.get("pid") or pid), r.get("table"), r.get("app") or ""
        )
        return self.table

    def post_events(self, events: list[OSEvent], *, mode: str, pid: Optional[int] = None) -> dict[str, Any]:
        if not events:
            return {"ok": True, "posted": 0, "events": 0, "via": "noop"}
        self.seq += 1
        wl = _events_file(self.artifact_dir, events, self.seq)
        args = ["--mode", mode, "--events-file", str(wl), "--stop-file", str(self.stop_file)]
        if mode == "background":
            if not pid:
                return {"ok": False, "error": "no_target_pid_for_background"}
            args += ["--pid", str(pid)]
        res = self._call("act", args, timeout=30)
        if res.get("stopped"):
            self.stopped = True
        return res

    def _pid_for_events(self, point_hit: Optional[dict[str, Any]] = None) -> Optional[int]:
        if self.target_pid:
            return self.target_pid
        if point_hit and point_hit.get("pid"):
            try:
                p = int(point_hit.get("pid"))
                if p > 0:
                    return p
            except (TypeError, ValueError):
                pass
        if self.last_pid:
            return self.last_pid
        return self.frontmost_pid()

    # ---- command execution -------------------------------------------

    def _row(self, cmd: Command, **kw: Any) -> dict[str, Any]:
        base: dict[str, Any] = {
            "index": cmd.index,
            "verb": cmd.verb,
            "command": cmd.raw if cmd.verb != "type" else f'type "<{len(str(cmd.args.get("text") or ""))} chars>"',
            "mode": self.mode,
        }
        base.update(kw)
        return base

    def _execute_event_command(self, cmd: Command, point_hit: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        mapping = self.mapping
        state = copy.deepcopy(self.held)
        try:
            events = plan_events(cmd, mapping, state)
        except Exception as exc:  # noqa: BLE001
            return self._row(cmd, ok=False, error=f"plan_failed: {exc}")
        planned = [e.describe() for e in events]
        if self.mode == "dry-run":
            # Keep hold/release semantics for later planning only.
            self.held = state
            return self._row(cmd, ok=True, via="dry-run", injected=False, planned=planned, posted=0)
        self.held = state
        if self.mode == "background":
            pid = self._pid_for_events(point_hit)
            res = self.post_events(events, mode="background", pid=pid)
            via = "pid-events"
        else:
            res = self.post_events(events, mode="drive")
            via = "hid-events"
        return self._row(
            cmd,
            ok=bool(res.get("ok")),
            via=res.get("via") or via,
            injected=bool(res.get("ok")),
            posted=res.get("posted", 0),
            planned=planned,
            error=res.get("error") or "",
            stopped=bool(res.get("stopped")),
        )

    def _plan_only(self, cmd: Command, point_hit: Optional[dict[str, Any]] = None) -> list[str]:
        state = copy.deepcopy(self.held)
        try:
            return [e.describe() for e in plan_events(cmd, self.mapping, state)]
        except Exception:  # noqa: BLE001
            return []

    def _click_global_events(
        self, gx: float, gy: float, button: str, count: int, flags: int = 0
    ) -> list[OSEvent]:
        evs = [OSEvent("mouse_move", gx, gy, flags=flags)]
        for n in range(1, count + 1):
            evs.append(OSEvent("mouse_down", gx, gy, button=button, click_state=n, flags=flags))
            evs.append(OSEvent("mouse_up", gx, gy, button=button, click_state=n, flags=flags))
        return evs

    def _ax_action_at(self, pid: int, gx: float, gy: float, action: str, text: str = "") -> dict[str, Any]:
        args = ["--pid", str(pid), "--x", f"{gx:.2f}", "--y", f"{gy:.2f}", "--action", action]
        if text:
            args += ["--text", text]
        return self._call("ax-at", args, timeout=8)

    def _handle_click(self, cmd: Command) -> dict[str, Any]:
        a = cmd.args
        x, y = a["x"], a["y"]
        gx, gy = self.mapping.to_global(x, y)
        hit = self.hit(gx, gy) if self.helper_ok else None
        button = a.get("button", "left")
        count = a.get("count", 1)
        planned = self._plan_only(cmd, hit)
        if self.mode == "dry-run":
            return self._row(cmd, ok=True, via="dry-run", injected=False, planned=planned, posted=0,
                             global_point=[round(gx, 1), round(gy, 1)])
        pid = self._pid_for_events(hit)
        elem = (hit or {}).get("app_element") or ((hit or {}).get("chain") or [{}])[0]
        role = str((elem or {}).get("role") or "")
        if self.mode == "background" and self.helper_ok and button == "left" and pid:
            if role in TEXT_ROLES:
                r = self._ax_action_at(pid, gx, gy, "focus")
                if r.get("ok"):
                    self.last_pid = pid
                    return self._row(cmd, ok=True, via="ax-focus", injected=True, posted=0, planned=planned,
                                     element=element_describe(elem or {}) if elem else "")
            elif count == 1:
                r = self._ax_action_at(pid, gx, gy, "press")
                if r.get("ok"):
                    self.last_pid = pid
                    return self._row(cmd, ok=True, via="ax-press", injected=True, posted=0, planned=planned,
                                     element=element_describe(elem or {}) if elem else "")
        evs = self._click_global_events(gx, gy, button, count, self.held.flags)
        res = self.post_events(evs, mode=self.mode, pid=pid if self.mode == "background" else None)
        if self.mode == "background":
            if res.get("error") == "no_target_pid_for_background":
                return self._row(cmd, ok=False, via="background", error="no_target_pid_at_point", planned=planned)
            via = "pid-events"
        else:
            via = "hid-events"
        self.last_pid = pid or self.last_pid
        return self._row(cmd, ok=bool(res.get("ok")), via=via, injected=bool(res.get("ok")),
                         posted=res.get("posted", 0), planned=planned, error=res.get("error") or "",
                         stopped=bool(res.get("stopped")))

    def _handle_type(self, cmd: Command, point_hit: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        text = str(cmd.args.get("text") or "")
        planned = self._plan_only(cmd, point_hit)
        if self.mode == "dry-run":
            return self._row(cmd, ok=True, via="dry-run", injected=False, planned=planned, posted=0,
                             text_len=len(text))
        pid = self._pid_for_events(point_hit)
        if self.mode == "background" and self.helper_ok and pid:
            r = self._call("ax-type", ["--pid", str(pid), "--text", text, "--append"], timeout=8)
            if r.get("ok"):
                self.last_pid = pid
                return self._row(cmd, ok=True, via="ax-type", injected=True, posted=0, planned=planned,
                                 observed={"value_len": r.get("value_len")}, text_len=len(text))
        state = copy.deepcopy(self.held)
        events = plan_events(cmd, self.mapping, state)
        self.held = state
        if self.mode == "background":
            res = self.post_events(events, mode="background", pid=pid)
            via = "pid-events"
        else:
            res = self.post_events(events, mode="drive")
            via = "hid-events"
        return self._row(cmd, ok=bool(res.get("ok")), via=via, injected=bool(res.get("ok")),
                         posted=res.get("posted", 0), planned=planned, error=res.get("error") or "",
                         stopped=bool(res.get("stopped")), text_len=len(text))

    def _handle_element(self, cmd: Command) -> dict[str, Any]:
        a = cmd.args
        el = a.get("element") or {}
        # Never let an element action drift to another app: use the pid
        # recorded with the element table row first.
        pid = int(el.get("pid") or 0) or self.target_pid or self.frontmost_pid()
        if not pid:
            return self._row(cmd, ok=False, error="no_target_pid_for_element")
        n = int(a["el"])
        role = str(el.get("role") or "")
        name = element_name(el)
        if cmd.verb == "el_point":
            fx, fy, fw, fh = (float(el.get(k) or 0) for k in ("x", "y", "w", "h"))
            ann = {
                "kind": "point",
                "label": a.get("label") or name,
                "el": n,
                "x": fx + fw / 2.0,
                "y": fy + fh / 2.0,
                "frame": [fx, fy, fw, fh],
                "role": role,
            }
            self.annotations.append(ann)
            return self._row(cmd, ok=True, via="annotation", annotation=ann)
        action = {"el_press": "press", "el_focus": "focus", "el_type": "type"}[cmd.verb]
        planned: list[str] = []
        center = None
        try:
            center = (float(el.get("x") or 0) + float(el.get("w") or 0) / 2.0,
                      float(el.get("y") or 0) + float(el.get("h") or 0) / 2.0)
            if cmd.verb == "el_press":
                planned = [f"click({center[0]:.1f},{center[1]:.1f})"]
            elif cmd.verb == "el_type":
                planned = [f"type('<{len(str(a.get('text') or ''))} chars>') to #{n}"]
            else:
                planned = [f"focus(#{n})"]
        except Exception:  # noqa: BLE001
            center = None
        if self.mode == "dry-run":
            return self._row(cmd, ok=True, via="dry-run", injected=False, planned=planned, posted=0,
                             element=element_describe(el))
        args = ["--pid", str(pid), "--index", str(n), "--action", action]
        if role:
            args += ["--expect-role", role]
        if name:
            args += ["--expect-name", name]
        if cmd.verb == "el_type":
            args += ["--text", str(a.get("text") or ""), "--append"]
        r = self._call("ax-index", args, timeout=8)
        if r.get("ok"):
            self.last_pid = pid
            return self._row(cmd, ok=True, via=r.get("via") or f"ax-{action}", injected=True, posted=0,
                             planned=planned, element=element_describe(el))
        # Fallbacks by mode
        if cmd.verb == "el_press" and center is not None:
            evs = self._click_global_events(center[0], center[1], "left", 1, self.held.flags)
            res = self.post_events(evs, mode=self.mode, pid=pid if self.mode == "background" else None)
            return self._row(cmd, ok=bool(res.get("ok")), via="pid-events" if self.mode == "background" else "hid-events",
                             injected=bool(res.get("ok")), posted=res.get("posted", 0), planned=planned,
                             error=r.get("error") or res.get("error") or "")
        if cmd.verb == "el_type":
            text = str(a.get("text") or "")
            state = copy.deepcopy(self.held)
            events = plan_events(Command("type", {"text": text}, text), self.mapping, state)
            self.held = state
            res = self.post_events(events, mode=self.mode, pid=pid if self.mode == "background" else None)
            return self._row(cmd, ok=bool(res.get("ok")), via="pid-events" if self.mode == "background" else "hid-events",
                             injected=bool(res.get("ok")), posted=res.get("posted", 0), planned=planned,
                             error=r.get("error") or res.get("error") or "")
        return self._row(cmd, ok=False, via=f"ax-{action}", error=r.get("error") or "ax_action_failed",
                         planned=planned)

    def _handle_inspect(self, cmd: Command) -> dict[str, Any]:
        a = cmd.args
        x, y, w, h = int(a["x"]), int(a["y"]), int(a["w"]), int(a["h"])
        if self.mode == "dry-run":
            return self._row(cmd, ok=True, via="dry-run", region=[x, y, w, h])
        shot = self.ensure_screenshot()
        if not shot.get("ok"):
            return self._row(cmd, ok=False, error=shot.get("error") or "screenshot_failed", region=[x, y, w, h])
        self.seq += 1
        out = self.artifact_dir / f"inspect-{self.seq}.png"
        r = self._call("crop", ["--src", str(shot["path"]), "--x", str(x), "--y", str(y),
                                "--w", str(w), "--h", str(h), "--out", str(out)], timeout=10)
        if r.get("ok"):
            return self._row(cmd, ok=True, via="inspect", region=[x, y, w, h], path=str(out),
                             width=r.get("w"), height=r.get("h"))
        return self._row(cmd, ok=False, error=r.get("error") or "crop_failed", region=[x, y, w, h],
                         path=shot["path"])

    def _handle_point_coords(self, cmd: Command) -> dict[str, Any]:
        a = cmd.args
        gx, gy = self.mapping.to_global(a["x"], a["y"])
        ann = {
            "kind": "point",
            "label": a.get("label") or "",
            "x": a["x"],
            "y": a["y"],
            "global_x": round(gx, 1),
            "global_y": round(gy, 1),
        }
        self.annotations.append(ann)
        return self._row(cmd, ok=True, via="annotation", annotation=ann)

    def execute(self, cmd: Command) -> dict[str, Any]:
        v = cmd.verb
        if v in {"click", "double"}:
            return self._handle_click(cmd)
        if v == "type":
            return self._handle_type(cmd)
        if v in {"el_press", "el_type", "el_focus", "el_point"}:
            return self._handle_element(cmd)
        if v == "press":
            return self._execute_event_command(cmd)
        if v == "drag":
            x1, y1 = self.mapping.to_global(cmd.args["x1"], cmd.args["y1"])
            hit = self.hit(x1, y1) if self.helper_ok else None
            return self._execute_event_command(cmd, hit)
        if v == "scroll":
            x, y = self.mapping.to_global(cmd.args["x"], cmd.args["y"])
            hit = self.hit(x, y) if self.helper_ok else None
            return self._execute_event_command(cmd, hit)
        if v in {"move", "hold", "release"}:
            return self._execute_event_command(cmd)
        if v == "wait":
            ms = int(cmd.args.get("ms") or 0)
            if self.mode == "dry-run":
                return self._row(cmd, ok=True, via="dry-run", planned=[f"sleep({ms}ms)"], injected=False)
            time.sleep(min(max(ms, 0), 10_000) / 1000.0)
            return self._row(cmd, ok=True, via="wait", injected=False)
        if v == "inspect":
            return self._handle_inspect(cmd)
        if v == "point_at":
            return self._handle_point_coords(cmd)
        if v == "open":
            target = str(cmd.args.get("text") or "")
            if self.mode == "dry-run":
                return self._row(cmd, ok=True, via="dry-run", planned=[f'open("{target}")'])
            r = self._call("open", ["--target", target], timeout=10)
            if r.get("ok"):
                self.frontmost = {"name": target}
                pid = self._resolve_app(target)
                if pid:
                    self.target_pid = pid
                    self.last_pid = pid
            return self._row(cmd, ok=bool(r.get("ok")), via="open", injected=bool(r.get("ok")),
                             opened_kind=r.get("kind"), error=r.get("error") or "")
        if v == "focus":
            target = str(cmd.args.get("text") or "")
            if self.mode == "dry-run":
                return self._row(cmd, ok=True, via="dry-run", planned=[f'focus("{target}")'])
            r = self._call("focus", ["--target", target], timeout=10)
            if r.get("ok") and r.get("pid"):
                self.target_pid = int(r["pid"])
                self.last_pid = self.target_pid
            return self._row(cmd, ok=bool(r.get("ok")), via="focus", injected=bool(r.get("ok")),
                             pid=r.get("pid"), error=r.get("error") or "")
        if v == "say":
            self.says.append(str(cmd.args.get("text") or ""))
            return self._row(cmd, ok=True, via="say")
        if v == "note":
            self.notes.append(str(cmd.args.get("text") or ""))
            return self._row(cmd, ok=True, via="note")
        if v == "task":
            self.tasks.append(dict(cmd.args))
            return self._row(cmd, ok=True, via="task", op=cmd.args.get("op"))
        if v == "done":
            self.done_summary = str(cmd.args.get("text") or "")
            return self._row(cmd, ok=True, via="done", summary=self.done_summary)
        return self._row(cmd, ok=False, error=f"unsupported_verb: {v}")

    # ---- run ---------------------------------------------------------

    def run(self, text: str) -> dict[str, Any]:
        t0 = time.time()
        self.artifact_dir.mkdir(parents=True, exist_ok=True)
        if self.mode in LIVE_MODES:
            try:
                if self.stop_file.exists():
                    self.stop_file.unlink()
            except OSError:
                pass
        self.probe_permissions()
        if self.helper_ok and self.target_app and self.target_pid is None:
            # Explicit target_app must be honoured; falling back to the
            # frontmost app would type/click into an unrelated window.
            return self.result(
                t0,
                fatal="target_app_not_running",
                error=f"目标 App 没在运行或名字不对：{self.target_app}",
            )
        if self.mode in LIVE_MODES:
            if not self.helper_ok:
                return self.result(t0, fatal="helper_unavailable", error=self.helper_error or "helper_unavailable")
            if not self.probe.get("accessibility_trusted", False):
                return self.result(
                    t0,
                    fatal="accessibility_not_trusted",
                    error="需要给 BitBot（或运行它的终端）开启「辅助功能」权限：系统设置 → 隐私与安全性 → 辅助功能",
                )
        # parse without frame bounds (agents pass screenshot/global coords)
        parsed = parse_all(text, elements=None)
        needs_table = bool(
            re.search(r"(?im)^\s*(?:press|click|type|focus|point)\s+#\d+", text or "")
        )
        if needs_table and self.helper_ok and self.probe.get("accessibility_trusted", False):
            table = self.ensure_table()
            if table is not None:
                parsed = parse_all(text, elements=table)
        if self.capture and self.mode in ("background", "drive", "guide") and self.probe.get("screen_recording"):
            self.ensure_screenshot()

        lock_ctx = acting_lock() if (self.mode in LIVE_MODES and self.use_lock) else nullcontext()
        try:
            with lock_ctx:
                for p in parsed:
                    if self.stopped:
                        break
                    if isinstance(p, Rejected):
                        self.rows.append({
                            "index": p.index, "ok": False, "rejected": True,
                            "command": p.raw, "error": p.reason, "mode": self.mode,
                        })
                        continue
                    cmd = p
                    target_name = ""
                    point_hit = None
                    if cmd.verb in {"click", "double"} and self.helper_ok and self.probe.get("accessibility_trusted"):
                        gx, gy = self.mapping.to_global(cmd.args["x"], cmd.args["y"])
                        point_hit = self.hit(gx, gy)
                        target_name = _hit_target_name(point_hit)
                    verdict: Verdict = evaluate(
                        cmd, self.mode,
                        target_name=target_name,
                        app_name=str(self.frontmost.get("name") or ""),
                    )
                    if verdict.verdict == "deny":
                        self.denied = True
                        self.rows.append(self._row(
                            cmd, ok=False, denied=True, verdict="deny",
                            code=verdict.code, error=verdict.reason,
                        ))
                        continue
                    if verdict.verdict == "confirm":
                        if self.mode == "dry-run":
                            row = self.execute(cmd)
                            row.update({"verdict": "would_ask", "code": verdict.code,
                                        "note": verdict.reason})
                            self.rows.append(row)
                            if cmd.verb == "done":
                                break
                            continue
                        if self.allow_risky:
                            row = self.execute(cmd)
                            row.update({"verdict": "allow_risky", "code": verdict.code})
                            self.rows.append(row)
                            if cmd.verb == "done":
                                break
                            continue
                        self.needs_approval = True
                        self.approval_reason = verdict.reason
                        self.rows.append(self._row(
                            cmd, ok=False, needs_approval=True, verdict="confirm",
                            code=verdict.code, approval_reason=verdict.reason,
                            error=f"needs_approval: {verdict.reason}",
                        ))
                        break
                    row = self.execute(cmd)
                    if target_name and cmd.verb in {"click", "double"} and "element" not in row:
                        row["target_name"] = target_name[:120]
                    self.rows.append(row)
                    if self.stopped:
                        break
                    if cmd.verb == "done":
                        break
        except AgentActing as exc:
            return self.result(t0, fatal="computer_use_lock_busy", error=str(exc))
        finally:
            # Let go of held keys/buttons in live modes, whatever happened.
            if self.mode in LIVE_MODES and self.helper_ok:
                evs = release_all(self.held)
                if evs:
                    try:
                        self.post_events(evs, mode=self.mode, pid=self._pid_for_events())
                    except Exception:  # noqa: BLE001
                        pass
        return self.result(t0)

    def result(self, t0: float, fatal: str = "", error: str = "") -> dict[str, Any]:
        out: dict[str, Any] = {
            "ok": not fatal and not self.needs_approval and not self.denied
                  and all(bool(r.get("ok")) for r in self.rows),
            "mode": self.mode,
            "backend": "freefall-macos",
            "helper_ok": self.helper_ok,
            "helper_error": self.helper_error or None,
            "permissions": {
                "accessibility_trusted": bool(self.probe.get("accessibility_trusted")),
                "screen_recording": bool(self.probe.get("screen_recording")),
            },
            "frontmost": self.probe.get("frontmost") or {},
            "target_app": self.target_app or None,
            "target_pid": self.target_pid,
            "mapping": {
                "scale_x": self.mapping.scale_x, "scale_y": self.mapping.scale_y,
                "origin_x": self.mapping.origin_x, "origin_y": self.mapping.origin_y,
            },
            "results": self.rows,
            "annotations": self.annotations,
            "notes": self.notes,
            "tasks": self.tasks,
            "says": self.says,
            "done": self.done_summary,
            "needs_approval": self.needs_approval,
            "approval_reason": self.approval_reason or None,
            "stopped": self.stopped,
            "denied": self.denied,
            "screenshot": self.screenshot if self.screenshot.get("ok") else {
                "ok": False, "error": self.screenshot.get("error") or "not_captured",
            },
            "elapsed_ms": round((time.time() - t0) * 1000),
        }
        if fatal:
            out["fatal"] = fatal
            out["error"] = error or fatal
        try:
            (self.artifact_dir / "freefall_run.json").write_text(
                json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
        except OSError:
            pass
        return out


def run_command_lines(
    text: str,
    *,
    mode: Optional[str] = None,
    default_mode: str = "dry-run",
    artifact_dir: Optional[Path] = None,
    target_app: str = "",
    allow_risky: bool = False,
    stop_file: Optional[Path] = None,
    use_lock: bool = True,
    capture: bool = True,
) -> dict[str, Any]:
    m = normalize_mode(mode, default=default_mode)
    ad = Path(artifact_dir) if artifact_dir else Path(os.getcwd()) / "freefall-cu-run"
    sess = Session(
        mode=m, artifact_dir=ad, target_app=target_app, allow_risky=allow_risky,
        stop_file=stop_file, use_lock=use_lock, capture=capture,
    )
    return sess.run(text)


def is_freefall_command(command: str) -> bool:
    """True when a computer_use command string is Freefall line-grammar.

    Existing product commands (`shopping:... :: NAVIGATE ...`, URLs, `click:40,40`
    playbooks) stay on the box_chrome path unless BITBOT_CU_BACKEND=freefall
    explicitly selects this backend.
    """
    backend = (os.environ.get("BITBOT_CU_BACKEND") or "").strip().lower()
    if backend in {"box_chrome", "chrome", "off"}:
        return False
    if backend in {"freefall", "mac", "freefall-mac"}:
        return True
    lines = [ln.strip() for ln in str(command or "").splitlines() if ln.strip()]
    if not lines:
        return False
    first = lines[0].lower()
    if first.startswith("https://") or first.startswith("http://"):
        return False
    head = first.split()[0].rstrip(":")
    verbs = {
        "move", "click", "double", "drag", "scroll", "type", "press", "hold", "release",
        "wait", "inspect", "say", "done", "task", "note", "point", "focus", "open",
        "rightclick", "doubleclick", "hover", "key", "hotkey", "sleep", "finish", "write",
    }
    # `click:40,40` (colon form) is a product action token -> box_chrome path.
    if ":" in head:
        return False
    return head in verbs