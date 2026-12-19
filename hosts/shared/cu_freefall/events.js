// Command -> list of OS input events (pure; dry-run and tests see exactly
// what live mode would post).
// Adapted from Freefall (MIT, https://github.com/walidboulanouar/freefall):
//   src/freefall/act/events.py + mapping.py

"use strict";

const { KEY_CODES, MODIFIERS, flagsFor } = require("./keys.js");

const SCROLL_PX_PER_LINE = 40;
const TYPE_CHUNK = 20;

function pyRound(v) {
  const f = Math.floor(v);
  const d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

class OSEvent {
  constructor(kind, opts = {}) {
    this.kind = kind;
    this.x = opts.x != null ? opts.x : null;
    this.y = opts.y != null ? opts.y : null;
    this.button = opts.button != null ? opts.button : "left";
    this.clickState = opts.clickState != null ? opts.clickState : 1;
    this.keycode = opts.keycode != null ? opts.keycode : null;
    this.key = opts.key != null ? opts.key : null;
    this.flags = opts.flags != null ? opts.flags : 0;
    this.text = opts.text != null ? opts.text : null;
    this.dx = opts.dx != null ? opts.dx : 0;
    this.dy = opts.dy != null ? opts.dy : 0;
    this.ms = opts.ms != null ? opts.ms : 0;
  }
  describe() {
    if (["mouse_move", "mouse_down", "mouse_up", "mouse_drag"].includes(this.kind)) {
      const extra = this.kind !== "mouse_move" ? ` ${this.button}` : "";
      const cs = (this.kind === "mouse_down" || this.kind === "mouse_up") && this.clickState > 1 ? ` n=${this.clickState}` : "";
      const fl = this.flags ? ` flags=0x${this.flags.toString(16)}` : "";
      const where = this.x == null || this.y == null ? "cursor" : `${this.x.toFixed(1)},${this.y.toFixed(1)}`;
      return `${this.kind}(${where})${extra}${cs}${fl}`;
    }
    if (this.kind === "key_down" || this.kind === "key_up") {
      const fl = this.flags ? ` flags=0x${this.flags.toString(16)}` : "";
      const code = this.keycode || 0;
      return `${this.kind}(${this.key}=0x${code.toString(16).padStart(2, "0")})${fl}`;
    }
    if (this.kind === "unicode") {
      const t = this.text || "";
      return `unicode('${t.slice(0, 40)}'${t.length > 40 ? "..." : ""})`;
    }
    if (this.kind === "scroll") {
      return `scroll(${this.x.toFixed(1)},${this.y.toFixed(1)} dx=${this.dx} dy=${this.dy})`;
    }
    if (this.kind === "sleep") return `sleep(${this.ms}ms)`;
    return this.kind;
  }
  toWire() {
    const d = { kind: this.kind };
    const keys = ["x", "y", "button", "click_state", "keycode", "key", "flags", "text", "dx", "dy", "ms"];
    const vals = {
      x: this.x, y: this.y, button: this.button, click_state: this.clickState,
      keycode: this.keycode, key: this.key, flags: this.flags, text: this.text,
      dx: this.dx, dy: this.dy, ms: this.ms,
    };
    for (const k of keys) {
      const v = vals[k];
      if (v === null || v === undefined) continue;
      if (["dx", "dy", "ms"].includes(k) && v === 0) continue;
      if (k === "button" && !["mouse_down", "mouse_up", "mouse_drag"].includes(this.kind)) continue;
      if (k === "click_state" && v === 1) continue;
      d[k] = v;
    }
    return d;
  }
}

class HeldState {
  constructor() {
    this.keys = [];
    this.button = null;
  }
  get modifiers() { return this.keys.filter((k) => MODIFIERS.has(k)); }
  get flags() { return flagsFor(this.modifiers); }
  describe() {
    const parts = [...this.keys];
    if (this.button) parts.push(`mouse:${this.button}`);
    return parts.length ? parts.join(", ") : "none";
  }
  clone() {
    const h = new HeldState();
    h.keys = [...this.keys];
    h.button = this.button;
    return h;
  }
}

class Mapping {
  constructor(scaleX = 1.0, scaleY = 1.0, originX = 0.0, originY = 0.0) {
    this.scaleX = scaleX;
    this.scaleY = scaleY;
    this.originX = originX;
    this.originY = originY;
  }
  static fromScreen(screen) {
    try {
      const s = screen || {};
      const w = Number(s.w || 0);
      const h = Number(s.h || 0);
      const pw = Number(s.pixel_w || 0);
      const ph = Number(s.pixel_h || 0);
      const sx = w > 0 && pw > 0 ? w / pw : 1.0;
      const sy = h > 0 && ph > 0 ? h / ph : 1.0;
      return new Mapping(sx, sy, Number(s.x || 0), Number(s.y || 0));
    } catch (_) {
      return new Mapping();
    }
  }
  toGlobal(x, y) {
    return [this.originX + Number(x) * this.scaleX, this.originY + Number(y) * this.scaleY];
  }
}

function planEvents(cmd, mapping, held) {
  const a = cmd.args;
  const f = held.flags;
  const v = cmd.verb;
  if (["move", "click", "double", "scroll", "drag"].includes(v) && mapping == null) {
    throw new Error("pointer command without a frame mapping");
  }
  if (v === "move") {
    const [x, y] = mapping.toGlobal(a.x, a.y);
    if (held.button) return [new OSEvent("mouse_drag", { x, y, button: held.button, flags: f })];
    return [new OSEvent("mouse_move", { x, y, flags: f })];
  }
  if (v === "click" || v === "double") {
    const [x, y] = mapping.toGlobal(a.x, a.y);
    const button = a.button || "left";
    const count = v === "double" ? 2 : (a.count || 1);
    const evs = [new OSEvent("mouse_move", { x, y, flags: f })];
    for (let n = 1; n <= count; n++) {
      evs.push(new OSEvent("mouse_down", { x, y, button, clickState: n, flags: f }));
      evs.push(new OSEvent("mouse_up", { x, y, button, clickState: n, flags: f }));
    }
    return evs;
  }
  if (v === "drag") {
    const [x1, y1] = mapping.toGlobal(a.x1, a.y1);
    const [x2, y2] = mapping.toGlobal(a.x2, a.y2);
    const evs = [
      new OSEvent("mouse_move", { x: x1, y: y1, flags: f }),
      new OSEvent("mouse_down", { x: x1, y: y1, flags: f }),
      new OSEvent("sleep", { ms: 50 }),
    ];
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      evs.push(new OSEvent("mouse_drag", { x: x1 + ((x2 - x1) * i) / steps, y: y1 + ((y2 - y1) * i) / steps, flags: f }));
      evs.push(new OSEvent("sleep", { ms: 12 }));
    }
    evs.push(new OSEvent("mouse_up", { x: x2, y: y2, flags: f }));
    return evs;
  }
  if (v === "scroll") {
    const [x, y] = mapping.toGlobal(a.x, a.y);
    let linesY = a.dy ? -pyRound(a.dy / SCROLL_PX_PER_LINE) : 0;
    let linesX = a.dx ? -pyRound(a.dx / SCROLL_PX_PER_LINE) : 0;
    if (a.dy && linesY === 0) linesY = a.dy > 0 ? -1 : 1;
    if (a.dx && linesX === 0) linesX = a.dx > 0 ? -1 : 1;
    return [
      new OSEvent("mouse_move", { x, y, flags: f }),
      new OSEvent("scroll", { x, y, dx: linesX, dy: linesY, flags: f }),
    ];
  }
  if (v === "type") {
    const text = String(a.text || "");
    // Chunk by grapheme (never split surrogate pairs or emoji ZWJ sequences)
    // so every MCP/JSON event carries valid Unicode text to the Swift helper.
    let units;
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      units = Array.from(seg.segment(text), (s) => s.segment);
    } catch (_) {
      units = Array.from(text);
    }
    const evs = [];
    for (let i = 0; i < units.length; i += TYPE_CHUNK) {
      evs.push(new OSEvent("unicode", { text: units.slice(i, i + TYPE_CHUNK).join(""), flags: f }));
    }
    return evs;
  }
  if (v === "press") {
    const keys = a.keys || [];
    const mods = keys.filter((k) => MODIFIERS.has(k));
    const mains = keys.filter((k) => !MODIFIERS.has(k));
    const flags = f | flagsFor(mods);
    const evs = [];
    let acc = f;
    for (const m of mods) {
      acc |= flagsFor([m]);
      evs.push(new OSEvent("key_down", { keycode: KEY_CODES[m], key: m, flags: acc }));
    }
    for (const k of mains) {
      evs.push(new OSEvent("key_down", { keycode: KEY_CODES[k], key: k, flags }));
      evs.push(new OSEvent("key_up", { keycode: KEY_CODES[k], key: k, flags }));
    }
    for (const m of [...mods].reverse()) {
      acc &= ~flagsFor([m]) | f;
      evs.push(new OSEvent("key_up", { keycode: KEY_CODES[m], key: m, flags: acc }));
    }
    return evs;
  }
  if (v === "hold" && a.key === "mouse") {
    if (held.button) return [];
    held.button = a.button || "left";
    return [new OSEvent("mouse_down", { button: held.button, flags: f })];
  }
  if (v === "release" && a.key === "mouse") {
    if (!held.button) return [];
    const button = held.button;
    held.button = null;
    return [new OSEvent("mouse_up", { button, flags: f })];
  }
  if (v === "hold") {
    const k = a.key;
    if (held.keys.includes(k)) return [];
    held.keys.push(k);
    return [new OSEvent("key_down", { keycode: KEY_CODES[k], key: k, flags: held.flags })];
  }
  if (v === "release") {
    const k = a.key;
    if (k === "all") return releaseAll(held);
    if (!held.keys.includes(k)) return [];
    held.keys = held.keys.filter((x) => x !== k);
    return [new OSEvent("key_up", { keycode: KEY_CODES[k], key: k, flags: held.flags })];
  }
  if (v === "wait") return [new OSEvent("sleep", { ms: a.ms })];
  return [];
}

function releaseAll(held) {
  const evs = [];
  if (held.button) {
    evs.push(new OSEvent("mouse_up", { button: held.button }));
    held.button = null;
  }
  while (held.keys.length) {
    const k = held.keys.pop();
    evs.push(new OSEvent("key_up", { keycode: KEY_CODES[k], key: k, flags: held.flags }));
  }
  return evs;
}

module.exports = { SCROLL_PX_PER_LINE, TYPE_CHUNK, OSEvent, HeldState, Mapping, planEvents, releaseAll };