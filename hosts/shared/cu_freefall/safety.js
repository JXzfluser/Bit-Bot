// Safety gate + acting lock + kill switch for BitBot's Freefall CU backend.
// Adapted from Freefall (MIT, https://github.com/walidboulanouar/freefall):
//   src/freefall/safety/{gate,killswitch,acting}.py
//   src/freefall/decide/local.py

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { GUIDE_VERBS } = require("./commands.js");

const MODES = ["dry-run", "guide", "background", "drive"];
const LIVE_MODES = ["background", "drive"];

const RISKY = /\b(send(?:s|ing)?|sent|submit(?:s|ting)?|submissions?|repl(?:y|ies|ying)|forward(?:s|ing)?|publish(?:es|ing)?|post(?:s|ing)?|tweet(?:s|ing)?|delet(?:e|es|ing|ions?)|remov(?:e|es|ing|al)|eras(?:e|es|ing|ure)|trash(?:es|ing)?|empty(?:ing)?\s+(?:the\s+)?trash|permanently|uninstall(?:s|ing)?|format|rm\s+-rf|drop\s+table|buy(?:s|ing)?|purchas(?:e|es|ing)|pay(?:s|ing)?|payments?|checkout|plac(?:e|es|ing)\s+(?:an?\s+|the\s+|your\s+)?orders?|order\s+now|transfer(?:s|ring)?|wires?|passwords?|passcodes?|passphrases?|credentials?|(?:api|secret|private)\s+keys?|unsubscrib(?:e|es|ing)|sign(?:s|ing)?[\s-]*in|log(?:s|ging)?[\s-]*in|logins?|resend(?:s|ing)?|cancel(?:s|ing|ling)?\s+(?:my\s+|the\s+|your\s+)?(?:subscriptions?|membership|plan|account|order))\b/i;
const RISKY_ZH = [
  "发送", "發送", "删除", "刪除", "移除", "清空", "提交", "支付", "付款", "购买", "購買",
  "下单", "下單", "转账", "轉帳", "确认支付", "確認支付", "取消订阅", "取消訂閱", "退出登录",
  "退出登錄", "格式化", "卸载", "卸載",
];
const BACKS_OUT = /^(cancel|no|not now|close|back|dismiss|never mind|取消|关闭|關閉|否)$/i;

const SESSION_CHORDS = [
  ["control", "cmd", "q"],
  ["cmd", "shift", "q"],
  ["cmd", "option", "shift", "q"],
  ["cmd", "option", "escape"],
  ["cmd", "option", "shift", "escape"],
].map((a) => new Set(a));
const APP_ONLY_CHORDS = [
  ["cmd", "space"],
  ["cmd", "option", "space"],
  ["cmd", "tab"],
  ["cmd", "shift", "tab"],
  ["cmd", "option", "d"],
  ["cmd", "f5"],
  ["cmd", "option", "f5"],
  ["control", "f2"],
  ["control", "f3"],
  ["control", "f8"],
  ["cmd", "shift", "3"],
  ["cmd", "shift", "4"],
  ["cmd", "shift", "5"],
  ["cmd", "shift", "control", "3"],
  ["cmd", "shift", "control", "4"],
  ["cmd", "shift", "control", "5"],
].map((a) => new Set(a));
const CONFIRM_CHORDS = [
  ["cmd", "q"],
  ["cmd", "option", "q"],
  ["cmd", "w"],
  ["cmd", "option", "w"],
  ["cmd", "delete"],
  ["cmd", "forwarddelete"],
  ["cmd", "shift", "delete"],
  ["cmd", "shift", "forwarddelete"],
  ["shift", "delete"],
  ["shift", "forwarddelete"],
  ["cmd", "return"],
].map((a) => new Set(a));

const DENY_TEXT = /(rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|\brm\s+(?=[^\n;|&]*(?:-[a-z]*r[a-z]*\b|--recursive\b))(?=[^\n;|&]*(?:-[a-z]*f[a-z]*\b|--force\b))[^\n;|&]*|\bsudo\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|\bdiskutil\s+erase|csrutil\s+disable|\b(?:curl|wget)\b[^\n|]*\|\s*(?:(?:env|nohup|sudo|xargs)\s+)*(?:ba|z|da)?sh\b)/im;

const MESSAGE_ACTING =
  "另一个电脑操控任务正在执行（computer_use 锁被占用）。" +
  "请先等待它结束或停止后再试。";

class AgentActing extends Error {
  constructor(message) {
    super(message);
    this.name = "AgentActing";
  }
}

function defaultLockPath() {
  const override = String(process.env.BITBOT_CU_LOCK_FILE || "").trim();
  if (override) return override;
  return path.join(os.homedir(), ".bitbot", "computer_use", "acting.lock");
}

function defaultStopFile() {
  const override = String(process.env.BITBOT_CU_STOP_FILE || "").trim();
  if (override) return override;
  return path.join(os.homedir(), ".bitbot", "computer_use", "stop");
}

function pidAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

// Cross-process mutex using O_CREAT|O_EXCL. A stale lock whose pid is gone
// (or an old empty lock file left by a previous implementation) is reclaimed.
function actingLock(lockPath) {
  const p = lockPath || defaultLockPath();
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  let fd = null;
  for (let attempt = 0; attempt < 2 && fd === null; attempt++) {
    try {
      fd = fs.openSync(p, "wx", 0o600);
    } catch (e) {
      if (e && e.code === "EEXIST") {
        let holder = 0;
        try {
          const raw = fs.readFileSync(p, "utf8");
          const m = /^\s*(\d+)/.exec(raw);
          holder = m ? parseInt(m[1], 10) : 0;
        } catch (_) {
          holder = 0;
        }
        if (holder && pidAlive(holder)) throw new AgentActing(MESSAGE_ACTING);
        try { fs.unlinkSync(p); } catch (_) { /* raced */ }
        continue;
      }
      throw new AgentActing(`无法创建电脑操控锁文件：${e && e.message ? e.message : e}`);
    }
  }
  if (fd === null) throw new AgentActing(MESSAGE_ACTING);
  try {
    fs.writeSync(fd, `${process.pid}\n`);
  } catch (_) { /* best effort */ }
  let released = false;
  return function release() {
    if (released) return;
    released = true;
    try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(p); } catch (_) { /* ignore */ }
  };
}

class KillSwitch {
  constructor(windowS = 1.0) {
    this.windowS = windowS;
    this.lastEsc = null;
    this._stopped = false;
    this.reason = null;
  }
  onEscape(t) {
    if (this.lastEsc !== null && t - this.lastEsc >= 0 && t - this.lastEsc <= this.windowS) {
      this.trigger("Esc pressed twice");
      this.lastEsc = null;
      return true;
    }
    this.lastEsc = t;
    return false;
  }
  trigger(reason) {
    if (!this._stopped) {
      this.reason = reason;
      this._stopped = true;
    }
  }
  get stopped() { return this._stopped; }
}

class Verdict {
  constructor(verdict, code = "", reason = "") {
    this.verdict = verdict;
    this.code = code;
    this.reason = reason;
  }
  get allowed() { return this.verdict === "allow"; }
}

function normalizeText(text) {
  let t = String(text || "").normalize("NFKC");
  t = t.replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "");
  return t;
}

function isRiskyText(text) {
  const t = normalizeText(text);
  if (RISKY.test(t)) return true;
  return RISKY_ZH.some((w) => t.includes(w));
}

function riskyElementName(name) {
  const n = String(name || "").trim();
  if (!n || BACKS_OUT.test(n)) return false;
  return isRiskyText(n);
}

function setEquals(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function chordKeys(keys) {
  const out = new Set();
  for (const raw of keys || []) {
    let k = String(raw).toLowerCase();
    if (k.startsWith("right") && k !== "right") k = k.slice(5);
    if (k === "fn" || k === "globe") continue;
    out.add(k);
  }
  return out;
}

function checkDenyText(text) {
  if (DENY_TEXT.test(normalizeText(text))) {
    return new Verdict("deny", "dangerous_text", "文本包含高风险命令（如 sudo / rm -rf / curl|sh），拒绝执行");
  }
  return null;
}

function hasLineBreak(text) {
  return text.includes("\n") || text.includes("\r");
}

function hasControlChar(text) {
  return Array.from(text).some((c) => c.charCodeAt(0) < 0x20 && c !== "\t");
}

function evaluate(cmd, mode, opts = {}) {
  const targetName = opts.target_name || opts.targetName || "";
  const keysInApp = opts.keys_in_app !== undefined ? opts.keys_in_app : (opts.keysInApp !== undefined ? opts.keysInApp : null);
  if (!MODES.includes(mode)) {
    return new Verdict("deny", "bad_mode", `未知模式 '${mode}'，允许：${MODES.join(", ")}`);
  }
  const verb = cmd.verb;
  if (mode === "guide") {
    if (!GUIDE_VERBS.has(verb)) {
      return new Verdict("deny", "guide_mode", "guide_mode: Guide 只看不动；请用 point / inspect / say");
    }
    return new Verdict("allow", "guide_ok");
  }
  if (["say", "done", "note", "task", "wait", "inspect", "point_at", "el_point"].includes(verb)) {
    return new Verdict("allow", "meta");
  }
  if (verb === "press") {
    const keys = [...(cmd.args.keys || [])];
    const kset = chordKeys(keys);
    if (SESSION_CHORDS.some((c) => setEquals(c, kset))) {
      return new Verdict("deny", "session_chord", "系统会话快捷键（锁屏/注销/强制退出）永不发送");
    }
    const stay = keysInApp !== null ? keysInApp : mode === "background";
    if (stay && APP_ONLY_CHORDS.some((c) => setEquals(c, kset))) {
      return new Verdict("deny", "app_only_chord", "后台模式下不发送系统级快捷键（搜索/切换/截图/Dock 等）");
    }
    if (CONFIRM_CHORDS.some((c) => setEquals(c, kset))) {
      return new Verdict("confirm", "risky_chord", `快捷键 ${keys.join("+")} 可能退出/关闭/删除，需确认`);
    }
    return new Verdict("allow", "keys");
  }
  if (verb === "type") {
    const text = String(cmd.args.text || "");
    const denied = checkDenyText(text);
    if (denied) return denied;
    if (hasLineBreak(text)) {
      return new Verdict("confirm", "text_linebreak", "输入文本包含换行（会按下回车，可能发送消息/提交表单），需确认");
    }
    if (hasControlChar(text)) {
      return new Verdict("confirm", "text_control_char", "输入文本包含控制字符，需确认");
    }
    if (targetName && riskyElementName(targetName)) {
      return new Verdict("confirm", "risky_target", `目标元素「${targetName}」是发送/删除/支付类动作，需确认`);
    }
    return new Verdict("allow", "type");
  }
  if (verb === "click" || verb === "double") {
    if (targetName && riskyElementName(targetName)) {
      return new Verdict("confirm", "risky_target", `目标元素「${targetName}」是发送/删除/支付类动作，需确认`);
    }
    return new Verdict("allow", "click");
  }
  if (["el_press", "el_type", "el_focus"].includes(verb)) {
    const el = cmd.args.element || {};
    const name = ["title", "label", "placeholder", "help", "id", "value"]
      .map((k) => String(el[k] || "")).join(" ").trim();
    if (verb === "el_type") {
      // Hard deny / confirm checks on the text must run BEFORE the risky-target
      // confirm: otherwise an approved (allowRisky) click on a "发送" field
      // would bypass the dangerous-text deny for "sudo rm -rf /" etc.
      const text = String(cmd.args.text || "");
      const denied = checkDenyText(text);
      if (denied) return denied;
      if (hasLineBreak(text)) {
        return new Verdict("confirm", "text_linebreak", "输入文本包含换行，需确认");
      }
      if (hasControlChar(text)) {
        return new Verdict("confirm", "text_control_char", "输入文本包含控制字符，需确认");
      }
    }
    if ((verb === "el_press" || verb === "el_type") && riskyElementName(name)) {
      return new Verdict("confirm", "risky_target", `元素「${name.slice(0, 60)}」是发送/删除/支付类动作，需确认`);
    }
    return new Verdict("allow", "element");
  }
  if (verb === "scroll") return new Verdict("allow", "scroll");
  if (["drag", "move", "hold", "release"].includes(verb)) {
    if (targetName && verb === "drag" && riskyElementName(targetName)) {
      return new Verdict("confirm", "risky_target", `拖动目标「${targetName}」是高风险动作，需确认`);
    }
    return new Verdict("allow", verb);
  }
  if (verb === "open" || verb === "focus") return new Verdict("allow", verb);
  return new Verdict("allow", "default");
}

module.exports = {
  MODES, LIVE_MODES, MESSAGE_ACTING, AgentActing, KillSwitch, Verdict,
  defaultLockPath, defaultStopFile, actingLock, normalizeText, isRiskyText, riskyElementName, evaluate,
};