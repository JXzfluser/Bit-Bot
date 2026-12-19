// Key names -> macOS virtual key codes and modifier flags.
// Adapted from Freefall (MIT, https://github.com/walidboulanouar/freefall):
//   src/freefall/act/keys.py and app/Sources/FreefallCore/Keys.swift
// Pure data: the parser, safety gate and tests run without macOS APIs.

"use strict";

const KEY_CODES = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9,
  b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17, o: 31, u: 32,
  i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
  "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
  "=": 24, "+": 24, "-": 27, "]": 30, "[": 33, "'": 39, ";": 41, "\\": 42, ",": 43,
  "/": 44, ".": 47, "`": 50,
  return: 36, tab: 48, space: 49, delete: 51, escape: 53, forwarddelete: 117,
  home: 115, end: 119, pageup: 116, pagedown: 121, left: 123, right: 124,
  down: 125, up: 126, help: 114, capslock: 57, f1: 122, f2: 120, f3: 99,
  f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103,
  f12: 111, volumeup: 72, volumedown: 73, mute: 74,
  cmd: 55, shift: 56, option: 58, control: 59, fn: 63,
  rightcmd: 54, rightshift: 60, rightoption: 61, rightcontrol: 62,
};

const ALIASES = {
  command: "cmd", meta: "cmd", super: "cmd", win: "cmd", "⌘": "cmd",
  rightwin: "rightcmd", rightalt: "rightoption", rightctrl: "rightcontrol",
  alt: "option", opt: "option", "⌥": "option",
  ctrl: "control", ctl: "control", "⌃": "control", "⇧": "shift",
  enter: "return", ret: "return", "↩": "return", esc: "escape",
  backspace: "delete", bksp: "delete", del: "forwarddelete",
  pgup: "pageup", pgdn: "pagedown", page_up: "pageup", page_down: "pagedown",
  arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down",
  spacebar: "space", minus: "-", equal: "=", equals: "=", comma: ",",
  period: ".", slash: "/", backslash: "\\", semicolon: ";", quote: "'",
  backtick: "`", grave: "`", plus: "+",
};

const MODIFIER_FLAGS = {
  shift: 0x00020000, control: 0x00040000, option: 0x00080000, cmd: 0x00100000,
  fn: 0x00800000, rightshift: 0x00020000, rightcontrol: 0x00040000,
  rightoption: 0x00080000, rightcmd: 0x00100000,
};

const MODIFIERS = new Set(Object.keys(MODIFIER_FLAGS));

function normalizeKey(name) {
  let k = String(name || "").trim().toLowerCase();
  if (!k) return null;
  if (k.length === 1 && Object.prototype.hasOwnProperty.call(KEY_CODES, k)) return k;
  if (process.platform === "win32" && k === "delete") return "forwarddelete";
  if (Object.prototype.hasOwnProperty.call(ALIASES, k)) k = ALIASES[k];
  return Object.prototype.hasOwnProperty.call(KEY_CODES, k) ? k : null;
}

function parseCombo(combo) {
  const text = String(combo || "").trim();
  if (text === "+") return null;
  const compact = text.replace(/ /g, "");
  let parts = compact.split("+");
  if (parts.length && parts[parts.length - 1] === "" && compact.endsWith("++")) {
    parts = parts.slice(0, -2).concat(["+"]);
  }
  const keys = [];
  for (const p of parts) {
    if (!p) return null;
    const n = normalizeKey(p);
    if (n === null) return null;
    keys.push(n);
  }
  return keys.length ? keys : null;
}

function flagsFor(keys) {
  let f = 0;
  for (const k of keys || []) f |= MODIFIER_FLAGS[k] || 0;
  return f;
}

module.exports = { KEY_CODES, ALIASES, MODIFIER_FLAGS, MODIFIERS, normalizeKey, parseCombo, flagsFor };