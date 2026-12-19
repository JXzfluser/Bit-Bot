#!/usr/bin/env python3
"""BitBot Freefall MCP server (stdio, Content-Length framed JSON-RPC).

Mirrors Freefall's MCP surface (observe / act / stop / mode) on top of the
BitBot Freefall driver, so Claude Code, Cursor or BitBot itself can call the
local computer-control tools.

Run:
  python3 scripts/cu_freefall/mcp_server.py [--mode background|dry-run|guide|drive]
                                            [--artifact-root DIR] [--audit-log PATH]

Tools:
  freefall_observe   — permissions, frontmost app, screen bounds, latest screenshot
  freefall_act       — run Freefall command lines (same safety gate as Host)
  freefall_elements  — Accessibility element table of the frontmost/target app
  freefall_stop      — write the stop flag (stops the next act / running batch)
  freefall_status    — session mode, stop flag, last result summary
  freefall_set_mode  — switch session mode while idle
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, Optional, TextIO

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from cu_freefall import swift_helper  # noqa: E402
from cu_freefall.driver import normalize_mode, run_command_lines  # noqa: E402
from cu_freefall.safety import MODES, default_stop_file  # noqa: E402

PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "bitbot-freefall-cu-mcp"
SERVER_VERSION = "0.1.0"

TOOLS = [
    {
        "name": "freefall_observe",
        "description": "Observe this Mac: permissions, frontmost app, cursor, screen bounds and (optional) latest screenshot.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "capture": {"type": "boolean", "default": True, "description": "Capture a fresh screenshot (needs Screen Recording)."},
                "include_image": {"type": "boolean", "default": False, "description": "Return the screenshot as MCP image content (base64 PNG)."},
            },
        },
    },
    {
        "name": "freefall_act",
        "description": ("Run Freefall command lines in order through the safety gate. Grammar: "
                        "click X Y, type \"text\", press cmd+t, scroll X Y DX DY, drag X1 Y1 X2 Y2, "
                        "open \"Safari\", focus \"Safari\", inspect X Y W H, point X Y \"label\", done \"summary\". "
                        "Coordinates are screenshot pixels of the main display. Modes: dry-run, guide, background (default), drive."),
        "inputSchema": {
            "type": "object",
            "properties": {
                "lines": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Freefall command lines, executed in order.",
                },
                "mode": {"type": "string", "enum": list(MODES), "description": "Override session mode for this call."},
                "target_app": {"type": "string", "description": "Optional app name/bundle id for background mode."},
                "allow_risky": {"type": "boolean", "default": False, "description": "Allow confirm-level actions (send/delete/pay) for this call."},
            },
            "required": ["lines"],
        },
    },
    {
        "name": "freefall_elements",
        "description": "List the Accessibility element table (#N, role, name, frame) of the frontmost or named app.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "app": {"type": "string", "description": "App name or bundle id (default: frontmost app)."},
                "limit": {"type": "integer", "default": 150},
            },
        },
    },
    {
        "name": "freefall_stop",
        "description": "Cancel the current task / stop flag: a fresh act is required to resume.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "freefall_status",
        "description": "Session mode, stop flag, kill switch state, helper availability and last act summary.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "freefall_set_mode",
        "description": "Select the session input mode while idle (dry-run|guide|background|drive).",
        "inputSchema": {
            "type": "object",
            "properties": {"mode": {"type": "string", "enum": list(MODES)}},
            "required": ["mode"],
        },
    },
]


class AuditLog:
    def __init__(self, path: Optional[Path]) -> None:
        self.path = path
        self._fh: Optional[TextIO] = None
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            self._fh = path.open("a", encoding="utf-8")

    def write(self, span: Dict[str, Any]) -> None:
        line = json.dumps(span, ensure_ascii=False)
        sys.stderr.write(line + "\n")
        sys.stderr.flush()
        if self._fh is not None:
            self._fh.write(line + "\n")
            self._fh.flush()

    def close(self) -> None:
        if self._fh is not None:
            self._fh.close()
            self._fh = None


def read_message(stdin: TextIO) -> Optional[Dict[str, Any]]:
    # Content-Length counts UTF-8 *bytes*, so frame on the binary buffer when it
    # exists; text-mode read(n) counts characters and deadlocks on CJK bodies.
    stream = getattr(stdin, "buffer", stdin)
    binary = stream is not stdin
    header_line = stream.readline()
    if not header_line:
        return None
    if isinstance(header_line, bytes):
        header_line = header_line.decode("utf-8", "replace")
    header_line = header_line.rstrip("\r\n")
    if header_line.lower().startswith("content-length:"):
        try:
            length = int(header_line.split(":", 1)[1].strip())
        except ValueError:
            return None
        while True:
            line = stream.readline()
            if isinstance(line, bytes):
                line = line.decode("utf-8", "replace")
            if line in ("", "\n", "\r\n"):
                break
            if not line:
                return None
        body = stream.read(length)
        if len(body) < length:
            return None
        if isinstance(body, bytes):
            body = body.decode("utf-8", "replace")
        try:
            return json.loads(body)
        except json.JSONDecodeError:
            return None
    if not header_line.strip():
        return None
    try:
        return json.loads(header_line)
    except json.JSONDecodeError:
        return None


def write_message(stdout: TextIO, msg: Dict[str, Any]) -> None:
    out = getattr(stdout, "buffer", stdout)
    if out is not stdout:
        raw = json.dumps(msg, ensure_ascii=False).encode("utf-8")
        out.write(f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii") + raw)
    else:
        # Text-only stream: keep payload ASCII so byte length == char length.
        raw = json.dumps(msg, ensure_ascii=True)
        out.write(f"Content-Length: {len(raw)}\r\n\r\n" + raw)
    out.flush()


def tool_result(text: str, is_error: bool = False, image_bytes: Optional[bytes] = None) -> Dict[str, Any]:
    content: list[dict[str, Any]] = [{"type": "text", "text": text}]
    if image_bytes:
        content.append({
            "type": "image",
            "data": base64.b64encode(image_bytes).decode("ascii"),
            "mimeType": "image/png",
        })
    return {"content": content, "isError": is_error}


class FreefallMcpServer:
    def __init__(self, mode: str, artifact_root: Path, audit: AuditLog) -> None:
        self.mode = mode
        self.artifact_root = artifact_root
        self.audit = audit
        self.initialized = False
        self.last_result: Optional[Dict[str, Any]] = None
        self.act_seq = 0

    def _span(self, method: str, ok: bool, detail: str = "", **extra: Any) -> None:
        span = {"ts": time.time(), "method": method, "ok": ok, "detail": detail}
        span.update(extra)
        self.audit.write(span)

    def handle(self, msg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        method = msg.get("method")
        msg_id = msg.get("id")
        params = msg.get("params") or {}
        if method == "initialize":
            self.initialized = True
            self._span("initialize", True, "mcp initialize")
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                },
            }
        if method in ("notifications/initialized", "initialized"):
            return None
        if method == "tools/list":
            self._span("tools/list", True, f"n={len(TOOLS)}")
            return {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": TOOLS}}
        if method == "tools/call":
            name = params.get("name") or ""
            args = params.get("arguments") or {}
            result = self._call_tool(name, args)
            return {"jsonrpc": "2.0", "id": msg_id, "result": result}
        if method == "ping":
            return {"jsonrpc": "2.0", "id": msg_id, "result": {}}
        if msg_id is not None:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            }
        return None

    def _call_tool(self, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        try:
            if name == "freefall_observe":
                return self._observe(args)
            if name == "freefall_act":
                return self._act(args)
            if name == "freefall_elements":
                return self._elements(args)
            if name == "freefall_stop":
                sf = default_stop_file()
                try:
                    sf.parent.mkdir(parents=True, exist_ok=True)
                    sf.write_text(f"stopped {time.time()}\n", encoding="utf-8")
                except OSError as exc:
                    return tool_result(f"error: cannot write stop flag: {exc}", is_error=True)
                self._span("freefall_stop", True, str(sf))
                return tool_result(json.dumps({"ok": True, "stop_file": str(sf), "note": "next act requires a fresh call"}, ensure_ascii=False))
            if name == "freefall_status":
                status = {
                    "ok": True,
                    "mode": self.mode,
                    "modes": list(MODES),
                    "stop_flag": default_stop_file().exists(),
                    "stop_file": str(default_stop_file()),
                    "helper": {
                        "source": str(swift_helper.SOURCE),
                        "source_present": swift_helper.SOURCE.is_file(),
                    },
                    "last_summary": self._last_summary(),
                }
                self._span("freefall_status", True, "status")
                return tool_result(json.dumps(status, ensure_ascii=False))
            if name == "freefall_set_mode":
                mode = str(args.get("mode") or "").strip().lower()
                if mode not in MODES:
                    return tool_result(f"error: unknown mode {mode!r}; use one of {', '.join(MODES)}", is_error=True)
                self.mode = mode
                self._span("freefall_set_mode", True, mode)
                return tool_result(json.dumps({"ok": True, "mode": self.mode}, ensure_ascii=False))
            return tool_result(f"error: unknown tool {name}", is_error=True)
        except Exception as exc:  # noqa: BLE001
            self._span("tools/call", False, str(exc)[:300], tool=name)
            return tool_result(f"error: {exc}", is_error=True)

    def _last_summary(self) -> Optional[Dict[str, Any]]:
        r = self.last_result
        if not r:
            return None
        return {
            "ok": r.get("ok"),
            "mode": r.get("mode"),
            "needs_approval": r.get("needs_approval"),
            "done": r.get("done"),
            "results_count": len(r.get("results") or []),
            "summary": r.get("summary"),
        }

    def _observe(self, args: Dict[str, Any]) -> Dict[str, Any]:
        probe = swift_helper.run("probe", timeout=10)
        capture = bool(args.get("capture", True))
        include_image = bool(args.get("include_image", False))
        shot: Dict[str, Any] = {"ok": False}
        image_bytes: Optional[bytes] = None
        if capture and probe.get("screen_recording"):
            from cu_freefall.driver import _capture_screenshot
            out_dir = self.artifact_root / f"observe-{int(time.time() * 1000)}"
            out_dir.mkdir(parents=True, exist_ok=True)
            shot = _capture_screenshot(out_dir / "screenshot.png")
            if include_image and shot.get("ok"):
                try:
                    image_bytes = Path(shot["path"]).read_bytes()
                except OSError:
                    image_bytes = None
        # Freshness: a stop flag stays until the next act clears it.
        data = {
            "ok": bool(probe.get("ok")),
            "mode": self.mode,
            "permissions": {
                "accessibility_trusted": bool(probe.get("accessibility_trusted")),
                "screen_recording": bool(probe.get("screen_recording")),
            },
            "frontmost": probe.get("frontmost") or {},
            "cursor": probe.get("cursor") or {},
            "screens": probe.get("screens") or [],
            "screenshot": shot,
            "stop_flag": default_stop_file().exists(),
            "last_summary": self._last_summary(),
        }
        self._span("freefall_observe", bool(probe.get("ok")), f"capture={capture} include_image={include_image}")
        return tool_result(json.dumps(data, ensure_ascii=False), is_error=not bool(probe.get("ok")), image_bytes=image_bytes)

    def _act(self, args: Dict[str, Any]) -> Dict[str, Any]:
        lines = args.get("lines")
        if isinstance(lines, str):
            text = lines
        elif isinstance(lines, list):
            text = "\n".join(str(x) for x in lines)
        else:
            return tool_result("error: lines must be an array of command strings", is_error=True)
        if not text.strip():
            return tool_result("error: lines is empty", is_error=True)
        mode = str(args.get("mode") or self.mode).strip().lower()
        if mode not in MODES:
            return tool_result(f"error: unknown mode {mode!r}", is_error=True)
        target_app = str(args.get("target_app") or "").strip()
        allow_risky = bool(args.get("allow_risky", False))
        self.act_seq += 1
        run_dir = self.artifact_root / f"mcp-{int(time.time() * 1000)}-{self.act_seq}"
        res = run_command_lines(
            text,
            mode=mode,
            default_mode=mode,
            artifact_dir=run_dir,
            target_app=target_app,
            allow_risky=allow_risky,
        )
        self.last_result = res
        self._span(
            "freefall_act", bool(res.get("ok")),
            f"mode={mode} lines={len(text.splitlines())}",
            needs_approval=bool(res.get("needs_approval")),
            denied=bool(res.get("denied")),
        )
        out = dict(res)
        out["artifact_dir"] = str(run_dir)
        is_err = not bool(res.get("ok")) or bool(res.get("needs_approval")) or bool(res.get("denied"))
        return tool_result(json.dumps(out, ensure_ascii=False), is_error=is_err)

    def _elements(self, args: Dict[str, Any]) -> Dict[str, Any]:
        limit = args.get("limit", 150)
        argv: list[str] = []
        app = str(args.get("app") or "").strip()
        if app:
            argv += ["--app", app]
        try:
            argv += ["--limit", str(int(limit))]
        except (TypeError, ValueError):
            argv += ["--limit", "150"]
        r = swift_helper.run("elements", argv, timeout=10)
        self._span("freefall_elements", bool(r.get("ok")), f"app={app or 'frontmost'} count={r.get('count')}")
        return tool_result(json.dumps(r, ensure_ascii=False), is_error=not bool(r.get("ok")))


def main() -> int:
    ap = argparse.ArgumentParser(description="BitBot Freefall CU stdio MCP server")
    ap.add_argument("--mode", default=os.environ.get("BITBOT_CU_MODE") or "background")
    ap.add_argument("--artifact-root", type=Path, default=None)
    ap.add_argument("--audit-log", type=Path, default=None)
    args = ap.parse_args()
    mode = normalize_mode(args.mode, default="background")
    root = args.artifact_root or (Path.home() / ".bitbot" / "computer_use" / "mcp-runs")
    audit = AuditLog(args.audit_log)
    server = FreefallMcpServer(mode, root, audit)
    audit.write({
        "ts": time.time(), "server": SERVER_NAME, "method": "boot", "ok": True,
        "detail": "stdio MCP server started", "pid": os.getpid(), "mode": mode,
    })
    try:
        while True:
            msg = read_message(sys.stdin)
            if msg is None:
                break
            if "method" in msg and "id" not in msg:
                server.handle(msg)
                continue
            resp = server.handle(msg)
            if resp is not None:
                write_message(sys.stdout, resp)
    finally:
        audit.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())