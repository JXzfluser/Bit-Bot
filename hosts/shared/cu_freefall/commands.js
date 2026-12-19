// Freefall line-command grammar, trimmed for BitBot's computer_use backend.
//
// Adapted from Freefall (MIT, https://github.com/walidboulanouar/freefall):
//   src/freefall/commands.py

"use strict";

const { MODIFIERS, normalizeKey, parseCombo } = require("./keys.js");

const VERBS = new Set([
  "move", "click", "double", "drag", "scroll", "type", "press", "hold", "release",
  "wait", "inspect", "say", "done", "task", "note", "point", "focus", "open",
]);
const VERB_ALIASES = {
  doubleclick: "double", double_click: "double", dblclick: "double",
  rightclick: "click", right_click: "click", mouse_move: "move", hover: "move",
  key: "press", hotkey: "press", keypress: "press", sleep: "wait",
  finish: "done", write: "type",
};
const ELEMENT_VERBS = new Set(["el_press", "el_type", "el_focus"]);
const MUTATING = new Set(["click", "double", "drag", "type", "press", "hold", "scroll", "open", ...ELEMENT_VERBS]);
const GUIDE_VERBS = new Set(["say", "done", "note", "task", "wait", "inspect", "point_at", "el_point"]);
const STRING_VERBS = new Set(["type", "say", "done", "note", "point", "open"]);
const MAX_WAIT_MS = 10000;
const MAX_TYPE_CHARS = 2000;
const MAX_POINT_CHARS = 200;
const MAX_OPEN_CHARS = 200;
const MAX_LABEL_CHARS = 120;
const MAX_ELEMENT_ID = 100000;

const NUM = "-?\\d+(?:\\.\\d+)?";
const NUM_RE = new RegExp(`^${NUM}$`);
const ELEMENT_RE = /^#(\d{1,6})\b([\s\S]*)$/;
const PREFIX_RE = /^(?:[-*\u2022]\s+|\d+[.)]\s+)/;
const ALIAS_LINE_RE = /^(click|type|scroll):(.*)$/i;

class Command {
  constructor(verb, args, raw, index = 0, source = null) {
    this.verb = verb;
    this.args = args;
    this.raw = raw;
    this.index = index;
    this.source = source;
  }
  describe() { return this.raw; }
}

class Rejected {
  constructor(raw, reason, index = 0) {
    this.raw = raw;
    this.reason = reason;
    this.index = index;
  }
}

function quote(text) {
  const s = String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t");
  return `"${s}"`;
}

function unquote(text) {
  let s = String(text).trim();
  if (s.length >= 2 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]) s = s.slice(1, -1);
  const out = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === "\\" && i + 1 < s.length) {
      const nxt = s[i + 1];
      const map = { n: "\n", t: "\t", '"': '"', "'": "'", "\\": "\\" };
      out.push(Object.prototype.hasOwnProperty.call(map, nxt) ? map[nxt] : nxt);
      i += 2;
    } else {
      out.push(s[i]);
      i += 1;
    }
  }
  return out.join("");
}

function unterminatedQuote(s) {
  if (s.length < 2 || (s[0] !== '"' && s[0] !== "'")) return false;
  let i = 1;
  while (i < s.length) {
    if (s[i] === "\\") { i += 2; continue; }
    if (s[i] === s[0]) return false;
    i += 1;
  }
  return true;
}

function isPrintable(text) {
  return !/[\u0000-\u001f\u007f-\u009f]/.test(text);
}

function clean(line) {
  let s = String(line || "")
    .replace(/\u201c/g, '"').replace(/\u201d/g, '"').replace(/\u2018/g, "'").replace(/\u2019/g, "'")
    .trim();
  s = s.replace(PREFIX_RE, "");
  s = s.replace(/`+$/, "").trim();
  s = s.replace(/^([A-Za-z_]+)\((.*)\)\s*;?$/, "$1 $2");
  return s;
}

function pyRound(v) {
  const f = Math.floor(v);
  const d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

function parseNums(tokens, n) {
  if (tokens.length < n) return null;
  const out = [];
  for (const t of tokens.slice(0, n)) {
    if (!NUM_RE.test(t)) return null;
    const value = Number(t);
    if (!(value >= -(2 ** 31) && value <= 2 ** 31 - 1)) return null;
    out.push(pyRound(value));
  }
  return out;
}

function parseLabel(tail) {
  let t = String(tail || "").trim();
  if (t.startsWith(":")) t = t.slice(1).trim();
  if (!t) return "";
  if (!(t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0])) return null;
  const text = unquote(t).split(/\s+/).filter(Boolean).join(" ");
  if (text.length > MAX_LABEL_CHARS || !isPrintable(text)) return null;
  return text;
}

function elementName(el) {
  for (const k of ["title", "label", "placeholder", "help", "id"]) {
    const v = el && el[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function elementRole(el) {
  const r = String((el && el.role) || "");
  return (r.startsWith("AX") ? r.slice(2) : r).toLowerCase() || "element";
}

function elementDescribe(el) {
  const name = elementName(el);
  if (name) return `${elementRole(el)} ${quote(name.slice(0, 80))}`;
  return elementRole(el);
}

function isUpperFirst(word) {
  return /^[A-Z]/.test(String(word || "")[0] || "");
}

function elementLine(verb, verbRaw, verbWord, rest, raw, index, elements) {
  const bad = (reason) => new Rejected(raw, reason, index);
  const m = ELEMENT_RE.exec(rest);
  if (!m) return isUpperFirst(verbWord) ? null : bad(`${verb} needs #N (an element id from the table)`);
  const n = parseInt(m[1], 10);
  let tail = m[2].trim();
  if (!(n >= 1 && n <= MAX_ELEMENT_ID)) return bad(`no element #${n} in the table`);
  let text = null;
  let label = null;
  let kind;
  if (verb === "point") {
    label = parseLabel(tail);
    if (label === null) return bad('point #N takes an optional quoted label: point #N "label"');
    kind = "el_point";
  } else if (verb === "press" || verb === "click") {
    if (verbRaw === "rightclick" || verbRaw === "right_click" || tail) {
      return bad("press #N takes no options; use coordinates for right or multiple clicks");
    }
    kind = "el_press";
  } else if (verb === "focus") {
    if (tail) return bad("focus #N takes no options");
    kind = "el_focus";
  } else {
    if (tail.startsWith(":")) tail = tail.slice(1).trim();
    if (!(tail.length >= 2 && (tail[0] === '"' || tail[0] === "'") && tail[tail.length - 1] === tail[0])) {
      return bad('type #N needs quoted text: type #N "text"');
    }
    text = unquote(tail);
    if (!text) return bad("type needs text");
    if (text.length > MAX_TYPE_CHARS) return bad(`type text longer than ${MAX_TYPE_CHARS} chars`);
    kind = "el_type";
  }
  if (elements == null) return bad("no element table this turn; use coordinates");
  const el = elements.get(n);
  if (!el || typeof el !== "object") return bad(`no element #${n} in the table`);
  if (kind !== "el_focus" && kind !== "el_point" && el.enabled === false) return bad(`element #${n} is disabled`);
  const args = { el: n, element: el, table: elements.table != null ? elements.table : null };
  let line;
  if (kind === "el_point") {
    args.label = label || elementName(el).slice(0, MAX_LABEL_CHARS);
    line = `point #${n}` + (label ? ` ${quote(label)}` : "");
  } else if (text === null) {
    line = `${kind === "el_focus" ? "focus" : "press"} #${n}`;
  } else {
    args.text = text;
    line = `type #${n} ${quote(text)}`;
  }
  return new Command(kind, args, line, index, raw !== line ? raw : null);
}

function parseLine(line, opts = {}) {
  let width = opts.width != null ? opts.width : null;
  let height = opts.height != null ? opts.height : null;
  const index = opts.index != null ? opts.index : 0;
  const elements = opts.elements != null ? opts.elements : null;
  const rawOrig = String(line || "").trim();
  let inputLine = line;
  const am = ALIAS_LINE_RE.exec(rawOrig);
  if (am) {
    const op = am[1].toLowerCase();
    const arg = am[2].trim();
    const pairRe = new RegExp(`^${NUM}\\s*,\\s*${NUM}$`);
    if (op === "click" && pairRe.test(arg)) {
      inputLine = "click " + arg.replace(",", " ");
    } else if (op === "type" && arg) {
      inputLine = "type " + quote(arg);
    } else if (op === "scroll" && pairRe.test(arg)) {
      inputLine = "scroll 0 0 0 " + arg.split(",")[1];
    } else {
      return null;
    }
  }
  const s = clean(inputLine);
  if (!s || s.startsWith("#") || s.startsWith("//")) return null;
  const m = /^([A-Za-z_]+)\b([\s\S]*)$/.exec(s);
  if (!m) return null;
  const verbWord = m[1];
  const verbRaw = verbWord.toLowerCase();
  let rest = m[2].trim();
  const verb = Object.prototype.hasOwnProperty.call(VERB_ALIASES, verbRaw) ? VERB_ALIASES[verbRaw] : verbRaw;
  if (!VERBS.has(verb)) return null;
  const raw = s;
  const bad = (reason) => new Rejected(raw, reason, index);
  const inBounds = (x, y) => {
    if (width === null || height === null) return x >= 0 && y >= 0;
    return x >= 0 && x < width && y >= 0 && y < height;
  };

  if (["focus", "press", "click", "type", "point"].includes(verb) && rest.startsWith("#")) {
    return elementLine(verb, verbRaw, verbWord, rest, raw, index, elements);
  }
  if (verb === "focus") {
    let tail = rest;
    if (tail.startsWith(":")) tail = tail.slice(1).trim();
    if (unterminatedQuote(tail)) return bad("unterminated quoted string");
    const text = unquote(tail).trim();
    if (!text) return bad('focus needs an app name: focus "Safari"');
    if (text.length > MAX_OPEN_CHARS || !isPrintable(text)) {
      return bad(`focus app name must be 1-${MAX_OPEN_CHARS} printable chars`);
    }
    return new Command("focus", { text }, raw, index);
  }

  if (verb === "point" && new RegExp(`^${NUM}`).test(rest)) {
    const pm = new RegExp(`^(${NUM})[\\s,]+(${NUM})([\\s\\S]*)$`).exec(rest);
    const xy = pm ? parseNums([pm[1], pm[2]], 2) : null;
    if (xy === null) return bad('point needs X Y: point X Y "label"');
    if (!inBounds(xy[0], xy[1])) return bad(`point ${xy[0]},${xy[1]} outside screenshot`);
    const label = parseLabel(pm[3]);
    if (label === null) return bad('point X Y takes an optional quoted label: point X Y "label"');
    return new Command("point_at", { x: xy[0], y: xy[1], label }, raw, index);
  }

  if (STRING_VERBS.has(verb)) {
    const quoted = rest.length >= 2 && (rest[0] === '"' || rest[0] === "'") && rest[rest.length - 1] === rest[0];
    if (!quoted && isUpperFirst(verbWord)) return null;
    if (rest.startsWith(":")) rest = rest.slice(1).trim();
    if (unterminatedQuote(rest)) return bad("unterminated quoted string");
    const text = unquote(rest);
    if (verb === "type" && !text) return bad("type needs text");
    if (verb === "type" && text.length > MAX_TYPE_CHARS) return bad(`type text longer than ${MAX_TYPE_CHARS} chars`);
    if (verb === "point" && !(text.trim() && text.length <= MAX_POINT_CHARS && isPrintable(text))) {
      return bad(`point needs one short instruction (1-${MAX_POINT_CHARS} printable chars)`);
    }
    if (verb === "open" && !(text.trim() && text.length <= MAX_OPEN_CHARS && isPrintable(text))) {
      return bad(`open needs an app, folder or link (1-${MAX_OPEN_CHARS} printable chars)`);
    }
    return new Command(verb, { text }, raw, index);
  }

  const tokens = rest.split(/[\s,]+/).filter(Boolean);

  if (verb === "move" || verb === "double") {
    const xy = parseNums(tokens, 2);
    if (xy === null) return tokens.length && new RegExp(`^${NUM}`).test(tokens[0]) ? bad(`${verb} needs X Y`) : null;
    if (!inBounds(xy[0], xy[1])) return bad(`point ${xy[0]},${xy[1]} outside screenshot`);
    return new Command(verb, { x: xy[0], y: xy[1] }, raw, index);
  }

  if (verb === "click") {
    const xy = parseNums(tokens, 2);
    if (xy === null) return tokens.length && new RegExp(`^${NUM}`).test(tokens[0]) ? bad("click needs X Y") : null;
    if (!inBounds(xy[0], xy[1])) return bad(`point ${xy[0]},${xy[1]} outside screenshot`);
    let button = verbRaw === "rightclick" || verbRaw === "right_click" ? "right" : "left";
    let count = 1;
    for (const t of tokens.slice(2)) {
      const tl = t.toLowerCase();
      if (["left", "right", "middle"].includes(tl)) button = tl;
      else if (/^x[1-3]$/.test(tl)) count = parseInt(tl[1], 10);
      else return bad(`unknown click option '${t}'`);
    }
    if (!(count >= 1 && count <= 3)) return bad("click count must be 1-3");
    return new Command("click", { x: xy[0], y: xy[1], button, count }, raw, index);
  }

  if (verb === "drag") {
    const v = parseNums(tokens, 4);
    if (v === null) return bad("drag needs X1 Y1 X2 Y2");
    if (!(inBounds(v[0], v[1]) && inBounds(v[2], v[3]))) return bad("drag point outside screenshot");
    return new Command("drag", { x1: v[0], y1: v[1], x2: v[2], y2: v[3] }, raw, index);
  }

  if (verb === "scroll") {
    const v = parseNums(tokens, 4);
    if (v === null) return bad("scroll needs X Y DX DY");
    if (!inBounds(v[0], v[1])) return bad("scroll point outside screenshot");
    return new Command("scroll", { x: v[0], y: v[1], dx: v[2], dy: v[3] }, raw, index);
  }

  if (verb === "inspect") {
    const v = parseNums(tokens, 4);
    if (v === null) return bad("inspect needs X Y W H");
    if (v[2] <= 0 || v[3] <= 0) return bad("inspect needs positive W H");
    return new Command("inspect", { x: v[0], y: v[1], w: v[2], h: v[3] }, raw, index);
  }

  if (verb === "press") {
    if (!tokens.length) return bad("press needs KEY[+KEY]");
    const combo = rest.includes("+") ? parseCombo(rest.replace(/ /g, "")) : parseCombo(tokens[0]);
    if (combo === null) return bad(`unknown key in '${rest}'`);
    return new Command("press", { keys: combo }, raw, index);
  }

  if (verb === "hold" || verb === "release") {
    if (!tokens.length) return bad(`${verb} needs KEY`);
    if (tokens[0].toLowerCase() === "mouse") {
      const button = tokens.length > 1 ? tokens[1].toLowerCase() : "left";
      if (!["left", "right", "middle"].includes(button)) return bad(`unknown mouse button '${tokens[1]}'`);
      return new Command(verb, { key: "mouse", button, modifier: false }, raw, index);
    }
    if (verb === "release" && tokens[0].toLowerCase() === "all") return new Command("release", { key: "all" }, raw, index);
    const key = normalizeKey(tokens[0]);
    if (key === null) return bad(`unknown key '${tokens[0]}'`);
    return new Command(verb, { key, modifier: MODIFIERS.has(key) }, raw, index);
  }

  if (verb === "wait") {
    const v = parseNums(tokens, 1);
    if (v === null) return bad("wait needs MS");
    if (!(v[0] >= 0 && v[0] <= MAX_WAIT_MS)) return bad(`wait must be 0-${MAX_WAIT_MS} ms`);
    return new Command("wait", { ms: v[0] }, raw, index);
  }

  if (verb === "task") {
    const sp = rest.indexOf(" ");
    const sub = (sp >= 0 ? rest.slice(0, sp) : rest).toLowerCase();
    const tail = sp >= 0 ? rest.slice(sp + 1) : "";
    if (sub === "add") {
      if (unterminatedQuote(tail)) return bad("unterminated quoted string");
      const text = unquote(tail);
      if (!text) return bad("task add needs text");
      return new Command("task", { op: "add", text }, raw, index);
    }
    if (sub === "activate" || sub === "done") {
      const tid = tail.trim().replace(/^"+|"+$/g, "");
      if (!/^[0-9]{1,18}$/.test(tid)) return bad(`task ${sub} needs a numeric ID`);
      return new Command("task", { op: sub, id: parseInt(tid, 10) }, raw, index);
    }
    return bad("task needs add|activate|done");
  }

  return null;
}

class LineParser {
  constructor(opts = {}) {
    this.width = opts.width != null ? opts.width : null;
    this.height = opts.height != null ? opts.height : null;
    this.buffer = "";
    this.count = 0;
    this.inFence = false;
    this.prose = [];
    this.elements = opts.elements != null ? opts.elements : null;
  }
  feed(chunk) {
    this.buffer += String(chunk || "");
    const out = [];
    while (this.buffer.includes("\n")) {
      const idx = this.buffer.indexOf("\n");
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      out.push(...this.line(line));
    }
    return out;
  }
  flush() {
    const line = this.buffer;
    this.buffer = "";
    return line.trim() ? this.line(line) : [];
  }
  line(line) {
    const stripped = String(line || "").trim();
    let work = line;
    if (stripped.startsWith("```")) {
      this.inFence = !this.inFence;
      const rest = stripped.replace(/^`+/, "").trim();
      if (!rest || (/^[A-Za-z0-9_-]+$/.test(rest) && !VERBS.has(rest.toLowerCase()))) return [];
      work = rest;
    }
    const p = parseLine(work, { width: this.width, height: this.height, index: this.count, elements: this.elements });
    if (p === null) {
      if (stripped) this.prose.push(stripped);
      return [];
    }
    this.count += 1;
    return [p];
  }
}

function parseAll(text, opts = {}) {
  const p = new LineParser(opts);
  return p.feed(text || "").concat(p.flush());
}

module.exports = {
  VERBS, GUIDE_VERBS, MUTATING, MAX_WAIT_MS, Command, Rejected, LineParser,
  quote, unquote, elementName, elementRole, elementDescribe, parseLine, parseAll,
};