"""Safety gate + acting lock + kill switch for BitBot's Freefall CU backend.

Adapted from Freefall (MIT, https://github.com/walidboulanouar/freefall):
  src/freefall/safety/{gate,killswitch,acting}.py
  src/freefall/decide/local.py

Order of checks per line:
1. Guide mode only allows SHOW_VERBS (point/inspect/say/done/note/task/wait).
2. Hard deny: system session chords, system shortcuts in background mode,
   dangerous shell text typed into a computer.
3. Confirm: risky key combos, typed text with a line break (presses Return),
   clicks/presses on elements whose own name is a risky action word.
4. Low-risk lines (ordinary clicks, typing a single line, scroll, open/focus)
   run without a prompt.

In dry-run, a confirm verdict is reported as "would_ask" and planning
continues (nothing is injected). In live modes a confirm verdict stops the
batch with `needs_approval: true` unless the caller opted in with
`BITBOT_CU_RISKY_OK=1` / allow_risky=True.
"""

from __future__ import annotations

import os
import re
import threading
import unicodedata
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator, Optional

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows
    fcntl = None

MODES = ("dry-run", "guide", "background", "drive")
LIVE_MODES = ("background", "drive")

# Risky action words (Freefall local decider + zh terms kept ASCII-free).
RISKY = re.compile(
    r"\b(send(?:s|ing)?|sent|submit(?:s|ting)?|submissions?|repl(?:y|ies|ying)|forward(?:s|ing)?|"
    r"publish(?:es|ing)?|post(?:s|ing)?|tweet(?:s|ing)?|delet(?:e|es|ing|ions?)|remov(?:e|es|ing|al)|"
    r"eras(?:e|es|ing|ure)|trash(?:es|ing)?|empty(?:ing)?\s+(?:the\s+)?trash|permanently|"
    r"uninstall(?:s|ing)?|format|rm\s+-rf|drop\s+table|buy(?:s|ing)?|purchas(?:e|es|ing)|pay(?:s|ing)?|"
    r"payments?|checkout|plac(?:e|es|ing)\s+(?:an?\s+|the\s+|your\s+)?orders?|order\s+now|transfer(?:s|ring)?|"
    r"wires?|passwords?|passcodes?|passphrases?|credentials?|(?:api|secret|private)\s+keys?|"
    r"unsubscrib(?:e|es|ing)|sign(?:s|ing)?[\s-]*in|log(?:s|ging)?[\s-]*in|logins?|resend(?:s|ing)?|"
    r"cancel(?:s|ing|ling)?\s+(?:my\s+|the\s+|your\s+)?(?:subscriptions?|membership|plan|account|order))\b",
    re.I,
)
RISKY_ZH = (
    "发送", "發送", "删除", "刪除", "移除", "清空", "提交", "支付", "付款", "购买", "購買",
    "下单", "下單", "转账", "轉帳", "确认支付", "確認支付", "取消订阅", "取消訂閱", "退出登录",
    "退出登錄", "格式化", "卸载", "卸載",
)
BACKS_OUT = re.compile(
    r"^(cancel|no|not now|close|back|dismiss|never mind|取消|关闭|關閉|否)$", re.I
)

SESSION_CHORDS = [
    {"control", "cmd", "q"},
    {"cmd", "shift", "q"},
    {"cmd", "option", "shift", "q"},
    {"cmd", "option", "escape"},
    {"cmd", "option", "shift", "escape"},
]
APP_ONLY_CHORDS = [
    {"cmd", "space"},
    {"cmd", "option", "space"},
    {"cmd", "tab"},
    {"cmd", "shift", "tab"},
    {"cmd", "option", "d"},
    {"cmd", "f5"},
    {"cmd", "option", "f5"},
    {"control", "f2"},
    {"control", "f3"},
    {"control", "f8"},
    {"cmd", "shift", "3"},
    {"cmd", "shift", "4"},
    {"cmd", "shift", "5"},
    {"cmd", "shift", "control", "3"},
    {"cmd", "shift", "control", "4"},
    {"cmd", "shift", "control", "5"},
]
CONFIRM_CHORDS = [
    {"cmd", "q"},
    {"cmd", "option", "q"},
    {"cmd", "w"},
    {"cmd", "option", "w"},
    {"cmd", "delete"},
    {"cmd", "forwarddelete"},
    {"cmd", "shift", "delete"},
    {"cmd", "shift", "forwarddelete"},
    {"shift", "delete"},
    {"shift", "forwarddelete"},
    {"cmd", "return"},
]

DENY_TEXT = re.compile(
    r"(rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|\bsudo\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|"
    r"\bdiskutil\s+erase|csrutil\s+disable|"
    r"\b(?:curl|wget)\b[^\n|]*\|\s*(?:(?:env|nohup|sudo|xargs)\s+)*(?:ba|z|da)?sh\b)",
    re.I | re.M,
)

# `ACTING_LOCK`: one agent acts on this computer at a time (flock, released
# when the process exits even if killed).

MESSAGE_ACTING = (
    "另一个电脑操控任务正在执行（computer_use 锁被占用）。"
    "请先等待它结束或停止后再试。"
)


class AgentActing(ValueError):
    pass


def default_lock_path() -> Path:
    override = (os.environ.get("BITBOT_CU_LOCK_FILE") or "").strip()
    if override:
        return Path(override)
    return Path.home() / ".bitbot" / "computer_use" / "acting.lock"


def default_stop_file() -> Path:
    override = (os.environ.get("BITBOT_CU_STOP_FILE") or "").strip()
    if override:
        return Path(override)
    return Path.home() / ".bitbot" / "computer_use" / "stop"


@contextmanager
def acting_lock(path: Optional[Path] = None) -> Iterator[None]:
    p = path or default_lock_path()
    try:
        p.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(str(p), os.O_CREAT | os.O_RDWR, 0o600)
    except OSError as exc:
        raise AgentActing(f"无法创建电脑操控锁文件：{exc}") from None
    try:
        if fcntl is not None:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise AgentActing(MESSAGE_ACTING) from None
        try:
            yield
        finally:
            if fcntl is not None:
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                except OSError:
                    pass
    finally:
        os.close(fd)


class KillSwitch:
    """Esc twice within 1 s stops everything (pure logic + flag)."""

    def __init__(self, window_s: float = 1.0):
        self.window_s = window_s
        self._last_esc: Optional[float] = None
        self._stopped = threading.Event()
        self.reason: Optional[str] = None

    def on_escape(self, t: float) -> bool:
        if self._last_esc is not None and 0 <= t - self._last_esc <= self.window_s:
            self.trigger("Esc pressed twice")
            self._last_esc = None
            return True
        self._last_esc = t
        return False

    def trigger(self, reason: str) -> None:
        if not self._stopped.is_set():
            self.reason = reason
            self._stopped.set()

    @property
    def stopped(self) -> bool:
        return self._stopped.is_set()


@dataclass
class Verdict:
    verdict: str  # allow | confirm | deny
    code: str = ""
    reason: str = ""

    @property
    def allowed(self) -> bool:
        return self.verdict == "allow"


def normalize_text(text: str) -> str:
    t = unicodedata.normalize("NFKC", text or "")
    t = re.sub(r"[\u200b-\u200f\u2060\ufeff\u00ad]", "", t)
    return t


def is_risky_text(text: str) -> bool:
    t = normalize_text(text)
    if RISKY.search(t):
        return True
    return any(w in t for w in RISKY_ZH)


def risky_element_name(name: str) -> bool:
    n = (name or "").strip()
    if not n or BACKS_OUT.match(n):
        return False
    return is_risky_text(n)


def _chord_keys(keys: list[str]) -> set:
    out = set()
    for k in keys or []:
        k = k.lower()
        if k.startswith("right") and k != "right":
            k = k[5:]
        if k in {"fn", "globe"}:
            continue
        out.add(k)
    return out


def _check_deny_text(text: str) -> Optional[Verdict]:
    if DENY_TEXT.search(normalize_text(text)):
        return Verdict("deny", "dangerous_text", "文本包含高风险命令（如 sudo / rm -rf / curl|sh），拒绝执行")
    return None


def evaluate(cmd, mode: str, *, target_name: str = "", app_name: str = "", keys_in_app: Optional[bool] = None) -> Verdict:
    """Safety verdict for one parsed command (Command or el_* verbs)."""
    if mode not in MODES:
        return Verdict("deny", "bad_mode", f"未知模式 {mode!r}，允许：{', '.join(MODES)}")
    verb = cmd.verb
    if mode == "guide":
        from .commands import GUIDE_VERBS
        if verb not in GUIDE_VERBS:
            return Verdict("deny", "guide_mode", "guide_mode: Guide 只看不动；请用 point / inspect / say")
        return Verdict("allow", "guide_ok")
    if verb in {"say", "done", "note", "task", "wait", "inspect", "point_at", "el_point"}:
        return Verdict("allow", "meta")
    if verb == "press":
        keys = list(cmd.args.get("keys") or [])
        kset = _chord_keys(keys)
        if kset in SESSION_CHORDS:
            return Verdict("deny", "session_chord", "系统会话快捷键（锁屏/注销/强制退出）永不发送")
        stay = keys_in_app if keys_in_app is not None else mode == "background"
        if stay and kset in APP_ONLY_CHORDS:
            return Verdict("deny", "app_only_chord", "后台模式下不发送系统级快捷键（搜索/切换/截图/Dock 等）")
        if kset in CONFIRM_CHORDS:
            return Verdict("confirm", "risky_chord", f"快捷键 { '+'.join(keys) } 可能退出/关闭/删除，需确认")
        return Verdict("allow", "keys")
    if verb == "type":
        text = str(cmd.args.get("text") or "")
        denied = _check_deny_text(text)
        if denied:
            return denied
        if "\n" in text or "\r" in text:
            return Verdict("confirm", "text_linebreak", "输入文本包含换行（会按下回车，可能发送消息/提交表单），需确认")
        if any(ord(c) < 0x20 and c not in "\t" for c in text):
            return Verdict("confirm", "text_control_char", "输入文本包含控制字符，需确认")
        if target_name and risky_element_name(target_name):
            return Verdict("confirm", "risky_target", f"目标元素「{target_name}」是发送/删除/支付类动作，需确认")
        return Verdict("allow", "type")
    if verb in {"click", "double"}:
        if target_name and risky_element_name(target_name):
            return Verdict("confirm", "risky_target", f"目标元素「{target_name}」是发送/删除/支付类动作，需确认")
        return Verdict("allow", "click")
    if verb in {"el_press", "el_type", "el_focus"}:
        el = cmd.args.get("element") or {}
        name = " ".join(
            str(el.get(k) or "") for k in ("title", "label", "placeholder", "help", "id", "value")
        ).strip()
        if verb in {"el_press", "el_type"} and risky_element_name(name):
            return Verdict("confirm", "risky_target", f"元素「{name[:60]}」是发送/删除/支付类动作，需确认")
        if verb == "el_type":
            text = str(cmd.args.get("text") or "")
            denied = _check_deny_text(text)
            if denied:
                return denied
            if "\n" in text or "\r" in text:
                return Verdict("confirm", "text_linebreak", "输入文本包含换行，需确认")
        return Verdict("allow", "element")
    if verb == "scroll":
        return Verdict("allow", "scroll")
    if verb in {"drag", "move", "hold", "release"}:
        if target_name and verb == "drag" and risky_element_name(target_name):
            return Verdict("confirm", "risky_target", f"拖动目标「{target_name}」是高风险动作，需确认")
        return Verdict("allow", verb)
    if verb in {"open", "focus"}:
        return Verdict("allow", verb)
    return Verdict("allow", "default")