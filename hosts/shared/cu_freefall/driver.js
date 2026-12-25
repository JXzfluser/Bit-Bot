// BitBot computer_use driver backed by the Freefall control core.
//
// Modes (same as Freefall):
//   dry-run     parse + safety + plan OS events, post nothing, capture nothing
//   guide       inspect / point / say only, never mutates input
//   background  AX first (press/focus/type), else CGEventPostToPid: pointer stays put
//   drive       real CGEventPost to the HID stream (moves the pointer / focuses apps)
//
// Adapted from Freefall (MIT, https://github.com/walidboulanouar/freefall).

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const swiftHelper = require("./swift_helper.js");
const { Command, Rejected, elementDescribe, elementName, parseAll } = require("./commands.js");
const { HeldState, Mapping, OSEvent, planEvents, releaseAll } = require("./events.js");
const {
  LIVE_MODES, MODES, AgentActing, actingLock, defaultStopFile, evaluate,
} = require("./safety.js");

const execFileAsync = promisify(execFile);

const TEXT_ROLES = new Set(["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]);
const MODE_ALIASES = {
  dryrun: "dry-run",
  dry_run: "dry-run",
  dry: "dry-run",
  bg: "background",
  live: "drive",
  hid: "drive",
};

function normalizeMode(mode, defaultMode = "dry-run") {
  let raw = String(mode || process.env.BITBOT_CU_MODE || defaultMode || "dry-run").trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(MODE_ALIASES, raw)) raw = MODE_ALIASES[raw];
  if (!MODES.includes(raw)) throw new Error(`unknown mode '${raw}'; use one of ${MODES.join(", ")}`);
  return raw;
}

class ElementTable {
  constructor(rows = [], pid = 0, table = null, app = "") {
    this.rows = [...rows];
    this.pid = Number(pid || 0);
    this.table = table != null ? table : null;
    this.app = app || "";
  }
  static fromRows(rows, pid, table, app = "") {
    return new ElementTable(rows, pid, table, app);
  }
  get(n) {
    for (const r of this.rows) {
      if (Number(r.n || 0) === Number(n)) return r;
    }
    return null;
  }
}

function nameOf(el) {
  for (const k of ["title", "label", "placeholder", "help", "id", "value"]) {
    const v = el && el[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function hitTargetName(hit) {
  if (!hit) return "";
  const chain = hit.chain || [];
  for (const el of chain.slice(0, 3)) {
    if (!el || typeof el !== "object") continue;
    if (el.role === "AXApplication") break;
    const name = nameOf(el);
    if (name) return name.slice(0, 120);
  }
  return "";
}

function findExecutable(name, fallback) {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const p = path.join(d, name);
    if (swiftHelper.isExec(p)) return p;
  }
  return fallback;
}

async function captureScreenshot(outPath) {
  const binp = findExecutable("screencapture", "/usr/sbin/screencapture");
  if (!fs.existsSync(binp)) return { ok: false, error: "screencapture_missing" };
  try {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await execFileAsync(binp, ["-x", "-t", "png", outPath], {
      encoding: "utf8", timeout: 15000, maxBuffer: 4 * 1024 * 1024,
    });
  } catch (e) {
    const msg = e && (e.stderr || e.message) ? String(e.stderr || e.message) : String(e);
    return { ok: false, error: msg.slice(0, 200) };
  }
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
    return { ok: false, error: "screencapture_failed" };
  }
  return { ok: true, path: outPath, bytes: fs.statSync(outPath).size, tool: "screencapture" };
}

function writeEventsFile(artifactDir, events, seq) {
  const p = path.join(artifactDir, `events-${seq}.json`);
  fs.writeFileSync(p, JSON.stringify(events.map((e) => e.toWire())), "utf8");
  return p;
}

function pyRound(v) {
  const f = Math.floor(v);
  const d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class Session {
  constructor(opts) {
    const o = opts || {};
    this.mode = o.mode;
    this.artifactDir = o.artifactDir;
    this.targetApp = String(o.targetApp || "").trim();
    const riskyEnv = ["1", "true", "yes", "on"].includes(String(process.env.BITBOT_CU_RISKY_OK || "").trim().toLowerCase());
    // Explicit false (e.g. a Host env snapshot without RISKY_OK) must win over
    // the ambient process env; undefined keeps standalone CLI/MCP env support.
    this.allowRisky = o.allowRisky !== undefined ? Boolean(o.allowRisky) : riskyEnv;
    this.stopFile = o.stopFile || defaultStopFile();
    this.lockPath = o.lockPath || null;
    this.useLock = o.useLock !== false;
    this.capture = o.capture !== false;
    this.helper = o.helperRun || swiftHelper.run;
    this.probe = {};
    this.helperOk = false;
    this.helperError = "";
    this.targetError = "";
    this.mapping = new Mapping();
    this.held = new HeldState();
    this.seq = 0;
    this.screenshot = { ok: false };
    this.table = null;
    this.elementTableInvalid = false;
    this.targetPid = null;
    this.lastPid = null;
    this.frontmost = {};
    this._hits = new Map();
    this.rows = [];
    this.annotations = [];
    this.notes = [];
    this.tasks = [];
    this.says = [];
    this.doneSummary = null;
    this.needsApproval = false;
    this.approvalReason = "";
    this.stopped = false;
    this.denied = false;
  }

  stopRequested() {
    try { return fs.existsSync(this.stopFile); } catch (_) { return false; }
  }

  async _call(cmd, args = [], timeout = 20.0) {
    try {
      return await this.helper(cmd, args || [], timeout);
    } catch (e) {
      if (e instanceof swiftHelper.HelperUnavailable) {
        this.helperError = e.message || String(e);
        return { ok: false, error: "helper_unavailable", detail: this.helperError };
      }
      return { ok: false, error: String(e && e.message ? e.message : e).slice(0, 200) };
    }
  }

  async probePermissions() {
    const r = await this._call("probe", [], 10);
    this.probe = r || {};
    this.helperOk = Boolean(this.probe.ok);
    if (!this.helperOk) this.helperError = String(this.probe.error || this.helperError || "helper_unavailable");
    this.frontmost = this.probe.frontmost || {};
    this.mapping = Mapping.fromScreen(this.probe.main_screen || {});
    if (this.targetApp && this.helperOk) {
      const pid = await this._resolveApp(this.targetApp);
      if (pid) {
        this.targetPid = pid;
        this.lastPid = pid;
      } else {
        this.targetError = "target_app_not_running";
      }
    }
  }

  async _resolveApp(name) {
    const r = await this._call("elements", ["--app", name, "--limit", "1"], 8);
    if (!r.ok) return null;
    const pid = Number(r.pid || 0);
    return pid || null;
  }

  frontmostPid() {
    const p = Number(this.frontmost.pid || 0);
    return p || null;
  }

  async hit(gx, gy) {
    const key = `${pyRound(gx)},${pyRound(gy)}`;
    if (this._hits.has(key)) return this._hits.get(key);
    let res;
    if (!this.helperOk) res = { ok: false, error: "helper_unavailable" };
    else res = await this._call("hit", ["--x", gx.toFixed(2), "--y", gy.toFixed(2)], 6);
    this._hits.set(key, res);
    return res;
  }

  async ensureScreenshot() {
    if (this.screenshot.ok || this.screenshot.attempted) return this.screenshot;
    this.screenshot = { ok: false, attempted: true };
    if (!this.probe.screen_recording) {
      this.screenshot.error = "screen_recording_not_granted";
      return this.screenshot;
    }
    this.screenshot = await captureScreenshot(path.join(this.artifactDir, "screenshot.png"));
    return this.screenshot;
  }

  async ensureTable() {
    if (this.table !== null) return this.table;
    if (!this.helperOk) return null;
    const pid = this.targetPid || this.frontmostPid();
    if (!pid) return null;
    const r = await this._call("elements", ["--pid", String(pid), "--limit", "150"], 10);
    if (!r.ok) return null;
    this.table = ElementTable.fromRows(r.elements || [], Number(r.pid || pid), r.table, r.app || "");
    return this.table;
  }

  async postEvents(events, opts) {
    const mode = opts.mode;
    const pid = opts.pid != null ? opts.pid : null;
    if (!events.length) return { ok: true, posted: 0, events: 0, via: "noop" };
    this.seq += 1;
    const wl = writeEventsFile(this.artifactDir, events, this.seq);
    const args = ["--mode", mode, "--events-file", wl, "--stop-file", this.stopFile];
    if (mode === "background") {
      if (!pid) return { ok: false, error: "no_target_pid_for_background" };
      args.push("--pid", String(pid));
    }
    const res = await this._call("act", args, 30);
    if (res.stopped) this.stopped = true;
    return res;
  }

  _pidForEvents(pointHit) {
    if (this.targetPid) return this.targetPid;
    if (pointHit && pointHit.pid) {
      const p = Number(pointHit.pid);
      if (p > 0) return p;
    }
    if (this.lastPid) return this.lastPid;
    return this.frontmostPid();
  }

  _row(cmd, kw = {}) {
    const base = {
      index: cmd.index,
      verb: cmd.verb,
      command: cmd.verb !== "type" ? cmd.raw : `type "<${String(cmd.args.text || "").length} chars>"`,
      mode: this.mode,
    };
    return { ...base, ...kw };
  }

  async _executeEventCommand(cmd, pointHit = null) {
    const mapping = this.mapping;
    const state = this.held.clone();
    let events;
    try {
      events = planEvents(cmd, mapping, state);
    } catch (e) {
      return this._row(cmd, { ok: false, error: `plan_failed: ${e && e.message ? e.message : e}` });
    }
    const planned = events.map((e) => e.describe());
    if (this.mode === "dry-run") {
      this.held = state;
      return this._row(cmd, { ok: true, via: "dry-run", injected: false, planned, posted: 0 });
    }
    this.held = state;
    let res;
    let via;
    if (this.mode === "background") {
      const pid = this._pidForEvents(pointHit);
      res = await this.postEvents(events, { mode: "background", pid });
      via = "pid-events";
    } else {
      res = await this.postEvents(events, { mode: "drive" });
      via = "hid-events";
    }
    return this._row(cmd, {
      ok: Boolean(res.ok),
      via: res.via || via,
      injected: Boolean(res.ok),
      posted: res.posted || 0,
      planned,
      error: res.error || "",
      stopped: Boolean(res.stopped),
    });
  }

  _planOnly(cmd) {
    const state = this.held.clone();
    try {
      return planEvents(cmd, this.mapping, state).map((e) => e.describe());
    } catch (_) {
      return [];
    }
  }

  _clickGlobalEvents(gx, gy, button, count, flags = 0) {
    const evs = [new OSEvent("mouse_move", { x: gx, y: gy, flags })];
    for (let n = 1; n <= count; n++) {
      evs.push(new OSEvent("mouse_down", { x: gx, y: gy, button, clickState: n, flags }));
      evs.push(new OSEvent("mouse_up", { x: gx, y: gy, button, clickState: n, flags }));
    }
    return evs;
  }

  async _axActionAt(pid, gx, gy, action, text = "") {
    const args = ["--pid", String(pid), "--x", gx.toFixed(2), "--y", gy.toFixed(2), "--action", action];
    if (text) args.push("--text", text);
    return this._call("ax-at", args, 8);
  }

  async _handleClick(cmd) {
    const a = cmd.args;
    const [gx, gy] = this.mapping.toGlobal(a.x, a.y);
    const hit = this.helperOk ? await this.hit(gx, gy) : null;
    const button = a.button || "left";
    const count = a.count || 1;
    const planned = this._planOnly(cmd);
    if (this.mode === "dry-run") {
      return this._row(cmd, {
        ok: true, via: "dry-run", injected: false, planned, posted: 0,
        global_point: [Number(gx.toFixed(1)), Number(gy.toFixed(1))],
      });
    }
    const pid = this._pidForEvents(hit);
    const elem = (hit && (hit.app_element || (hit.chain || [])[0])) || {};
    const role = String(elem.role || "");
    if (this.mode === "background" && this.helperOk && button === "left" && pid) {
      if (TEXT_ROLES.has(role)) {
        const r = await this._axActionAt(pid, gx, gy, "focus");
        if (r.ok) {
          this.lastPid = pid;
          return this._row(cmd, {
            ok: true, via: "ax-focus", injected: true, posted: 0, planned,
            element: elem && Object.keys(elem).length ? elementDescribe(elem) : "",
          });
        }
      } else if (count === 1) {
        const r = await this._axActionAt(pid, gx, gy, "press");
        if (r.ok) {
          this.lastPid = pid;
          return this._row(cmd, {
            ok: true, via: "ax-press", injected: true, posted: 0, planned,
            element: elem && Object.keys(elem).length ? elementDescribe(elem) : "",
          });
        }
      }
    }
    const evs = this._clickGlobalEvents(gx, gy, button, count, this.held.flags);
    const res = await this.postEvents(evs, { mode: this.mode, pid: this.mode === "background" ? pid : null });
    if (this.mode === "background") {
      if (res.error === "no_target_pid_for_background") {
        return this._row(cmd, { ok: false, via: "background", error: "no_target_pid_at_point", planned });
      }
      var via = "pid-events";
    } else {
      var via = "hid-events";
    }
    this.lastPid = pid || this.lastPid;
    return this._row(cmd, {
      ok: Boolean(res.ok), via, injected: Boolean(res.ok), posted: res.posted || 0,
      planned, error: res.error || "", stopped: Boolean(res.stopped),
    });
  }

  async _handleType(cmd, pointHit = null) {
    const text = String(cmd.args.text || "");
    const planned = this._planOnly(cmd);
    if (this.mode === "dry-run") {
      return this._row(cmd, { ok: true, via: "dry-run", injected: false, planned, posted: 0, text_len: text.length });
    }
    const pid = this._pidForEvents(pointHit);
    if (this.mode === "background" && this.helperOk && pid) {
      const r = await this._call("ax-type", ["--pid", String(pid), "--text", text, "--append"], 8);
      if (r.ok) {
        this.lastPid = pid;
        return this._row(cmd, {
          ok: true, via: "ax-type", injected: true, posted: 0, planned,
          observed: { value_len: r.value_len }, text_len: text.length,
        });
      }
    }
    const state = this.held.clone();
    const events = planEvents(cmd, this.mapping, state);
    this.held = state;
    let res;
    let via;
    if (this.mode === "background") {
      res = await this.postEvents(events, { mode: "background", pid });
      via = "pid-events";
    } else {
      res = await this.postEvents(events, { mode: "drive" });
      via = "hid-events";
    }
    return this._row(cmd, {
      ok: Boolean(res.ok), via, injected: Boolean(res.ok), posted: res.posted || 0,
      planned, error: res.error || "", stopped: Boolean(res.stopped), text_len: text.length,
    });
  }

  async _handleElement(cmd) {
    const a = cmd.args;
    const el = a.element || {};
    const elPid = Number(el.pid || 0);
    const currentPid = this.targetPid || this.frontmostPid();
    if (this.elementTableInvalid || (elPid && currentPid && elPid !== currentPid)) {
      return this._row(cmd, {
        ok: false, error: "stale_element_table", element: elementDescribe(el),
        element_pid: elPid || null, target_pid: currentPid || null,
      });
    }
    const pid = currentPid || elPid;
    if (!pid) return this._row(cmd, { ok: false, error: "no_target_pid_for_element" });
    const n = Number(a.el);
    const role = String(el.role || "");
    const name = elementName(el);
    if (cmd.verb === "el_point") {
      const fx = Number(el.x || 0), fy = Number(el.y || 0), fw = Number(el.w || 0), fh = Number(el.h || 0);
      const ann = {
        kind: "point", label: a.label || name, el: n,
        x: fx + fw / 2.0, y: fy + fh / 2.0, frame: [fx, fy, fw, fh], role,
      };
      this.annotations.push(ann);
      return this._row(cmd, { ok: true, via: "annotation", annotation: ann });
    }
    const action = { el_press: "press", el_focus: "focus", el_type: "type" }[cmd.verb];
    let planned = [];
    let center = null;
    try {
      center = [Number(el.x || 0) + Number(el.w || 0) / 2.0, Number(el.y || 0) + Number(el.h || 0) / 2.0];
      if (cmd.verb === "el_press") planned = [`click(${center[0].toFixed(1)},${center[1].toFixed(1)})`];
      else if (cmd.verb === "el_type") planned = [`type('<${String(a.text || "").length} chars>') to #${n}`];
      else planned = [`focus(#${n})`];
    } catch (_) { center = null; }
    if (this.mode === "dry-run") {
      return this._row(cmd, { ok: true, via: "dry-run", injected: false, planned, posted: 0, element: elementDescribe(el) });
    }
    const args = ["--pid", String(pid), "--index", String(n), "--action", action];
    if (role) args.push("--expect-role", role);
    if (name) args.push("--expect-name", name);
    if (cmd.verb === "el_type") args.push("--text", String(a.text || ""), "--append");
    const r = await this._call("ax-index", args, 8);
    if (r.ok) {
      this.lastPid = pid;
      return this._row(cmd, {
        ok: true, via: r.via || `ax-${action}`, injected: true, posted: 0,
        planned, element: elementDescribe(el),
      });
    }
    if (cmd.verb === "el_press" && center !== null) {
      const evs = this._clickGlobalEvents(center[0], center[1], "left", 1, this.held.flags);
      const res = await this.postEvents(evs, { mode: this.mode, pid: this.mode === "background" ? pid : null });
      return this._row(cmd, {
        ok: Boolean(res.ok), via: this.mode === "background" ? "pid-events" : "hid-events",
        injected: Boolean(res.ok), posted: res.posted || 0, planned,
        error: res.ok ? "" : (r.error || res.error || "ax_action_failed"),
      });
    }
    if (cmd.verb === "el_type") {
      // Typing fallback must never spray keys at an arbitrary focused field:
      // focus the intended element first, and fail honestly if that fails.
      const focusArgs = ["--pid", String(pid), "--index", String(n), "--action", "focus"];
      if (role) focusArgs.push("--expect-role", role);
      if (name) focusArgs.push("--expect-name", name);
      const fr = await this._call("ax-index", focusArgs, 8);
      if (!fr.ok) {
        return this._row(cmd, {
          ok: false, via: "ax-focus", error: fr.error || r.error || "ax_focus_failed", planned,
        });
      }
      this.lastPid = pid;
      const text = String(a.text || "");
      const state = this.held.clone();
      const events = planEvents(new Command("type", { text }, text), this.mapping, state);
      this.held = state;
      const res = await this.postEvents(events, { mode: this.mode, pid: this.mode === "background" ? pid : null });
      return this._row(cmd, {
        ok: Boolean(res.ok), via: this.mode === "background" ? "pid-events" : "hid-events",
        injected: Boolean(res.ok), posted: res.posted || 0, planned,
        error: res.ok ? "" : (res.error || r.error || "ax_type_fallback_failed"),
      });
    }
    return this._row(cmd, { ok: false, via: `ax-${action}`, error: r.error || "ax_action_failed", planned });
  }

  async _handleInspect(cmd) {
    const a = cmd.args;
    const region = [Number(a.x), Number(a.y), Number(a.w), Number(a.h)];
    if (this.mode === "dry-run") return this._row(cmd, { ok: true, via: "dry-run", region });
    const shot = await this.ensureScreenshot();
    if (!shot.ok) return this._row(cmd, { ok: false, error: shot.error || "screenshot_failed", region });
    this.seq += 1;
    const out = path.join(this.artifactDir, `inspect-${this.seq}.png`);
    const r = await this._call("crop", ["--src", shot.path, "--x", String(region[0]), "--y", String(region[1]),
      "--w", String(region[2]), "--h", String(region[3]), "--out", out], 10);
    if (r.ok) {
      return this._row(cmd, { ok: true, via: "inspect", region, path: out, width: r.w, height: r.h });
    }
    return this._row(cmd, { ok: false, error: r.error || "crop_failed", region, path: shot.path });
  }

  _handlePointCoords(cmd) {
    const a = cmd.args;
    const [gx, gy] = this.mapping.toGlobal(a.x, a.y);
    const ann = {
      kind: "point", label: a.label || "", x: a.x, y: a.y,
      global_x: Number(gx.toFixed(1)), global_y: Number(gy.toFixed(1)),
    };
    this.annotations.push(ann);
    return this._row(cmd, { ok: true, via: "annotation", annotation: ann });
  }

  async execute(cmd) {
    const v = cmd.verb;
    if (v === "click" || v === "double") return this._handleClick(cmd);
    if (v === "type") return this._handleType(cmd);
    if (["el_press", "el_type", "el_focus", "el_point"].includes(v)) return this._handleElement(cmd);
    if (v === "press") return this._executeEventCommand(cmd);
    if (v === "drag") {
      const [x1, y1] = this.mapping.toGlobal(cmd.args.x1, cmd.args.y1);
      const hit = this.helperOk ? await this.hit(x1, y1) : null;
      return this._executeEventCommand(cmd, hit);
    }
    if (v === "scroll") {
      const [x, y] = this.mapping.toGlobal(cmd.args.x, cmd.args.y);
      const hit = this.helperOk ? await this.hit(x, y) : null;
      return this._executeEventCommand(cmd, hit);
    }
    if (["move", "hold", "release"].includes(v)) return this._executeEventCommand(cmd);
    if (v === "wait") {
      const ms = Number(cmd.args.ms || 0);
      if (this.mode === "dry-run") {
        return this._row(cmd, { ok: true, via: "dry-run", planned: [`sleep(${ms}ms)`], injected: false });
      }
      const deadline = Date.now() + Math.min(Math.max(ms, 0), 10000);
      while (Date.now() < deadline) {
        if (this.stopRequested()) {
          this.stopped = true;
          break;
        }
        await sleep(Math.min(50, Math.max(0, deadline - Date.now())));
      }
      return this._row(cmd, { ok: true, via: "wait", injected: false, stopped: this.stopped });
    }
    if (v === "inspect") return this._handleInspect(cmd);
    if (v === "point_at") return this._handlePointCoords(cmd);
    if (v === "open") {
      const target = String(cmd.args.text || "");
      if (this.mode === "dry-run") return this._row(cmd, { ok: true, via: "dry-run", planned: [`open("${target}")`] });
      const r = await this._call("open", ["--target", target], 10);
      if (r.ok) {
        this.frontmost = { name: target };
        const pid = await this._resolveApp(target);
        if (pid) { this.targetPid = pid; this.lastPid = pid; }
      }
      return this._row(cmd, { ok: Boolean(r.ok), via: "open", injected: Boolean(r.ok), opened_kind: r.kind, error: r.error || "" });
    }
    if (v === "focus") {
      const target = String(cmd.args.text || "");
      if (this.mode === "dry-run") return this._row(cmd, { ok: true, via: "dry-run", planned: [`focus("${target}")`] });
      const r = await this._call("focus", ["--target", target], 10);
      if (r.ok && r.pid) {
        this.targetPid = Number(r.pid);
        this.lastPid = this.targetPid;
        this.elementTableInvalid = false;
      } else if (!r.ok) {
        // A failed focus must not let the next #N silently act on the old app.
        this.elementTableInvalid = true;
      }
      return this._row(cmd, { ok: Boolean(r.ok), via: "focus", injected: Boolean(r.ok), pid: r.pid, error: r.error || "" });
    }
    if (v === "say") {
      this.says.push(String(cmd.args.text || ""));
      return this._row(cmd, { ok: true, via: "say" });
    }
    if (v === "note") {
      this.notes.push(String(cmd.args.text || ""));
      return this._row(cmd, { ok: true, via: "note" });
    }
    if (v === "task") {
      this.tasks.push({ ...cmd.args });
      return this._row(cmd, { ok: true, via: "task", op: cmd.args.op });
    }
    if (v === "done") {
      this.doneSummary = String(cmd.args.text || "");
      return this._row(cmd, { ok: true, via: "done", summary: this.doneSummary });
    }
    return this._row(cmd, { ok: false, error: `unsupported_verb: ${v}` });
  }

  async run(text) {
    const t0 = Date.now();
    fs.mkdirSync(this.artifactDir, { recursive: true });
    // Pre-parse without a table so pure prose / malformed input fails fast
    // instead of returning ok:true with zero commands executed.
    const preliminary = parseAll(text, { elements: null });
    if (!preliminary.length && String(text || "").trim()) {
      return this.result(t0, "no_commands", "没有解析到可执行命令；请使用 Freefall 行语法，例如 click 120 240 或 type \"文本\"");
    }
    let release = null;
    if (LIVE_MODES.includes(this.mode)) {
      // Take the mutex before probe/screenshot/AX reads so a blocked second
      // session doesn't observe or disturb the active turn and fails fast.
      if (this.useLock) {
        try {
          release = actingLock(this.lockPath || undefined);
        } catch (e) {
          if (e instanceof AgentActing) return this.result(t0, "computer_use_lock_busy", e.message);
          throw e;
        }
      }
      // Only clear a previous stop flag once this live session owns the turn.
      // A blocked second session must never erase another session's stop flag.
      try { if (this.stopRequested()) fs.unlinkSync(this.stopFile); } catch (_) { /* ignore */ }
    }
    try {
      await this.probePermissions();
      if (this.helperOk && this.targetApp && this.targetPid === null) {
        return this.result(t0, "target_app_not_running", `目标 App 没在运行或名字不对：${this.targetApp}`);
      }
      if (LIVE_MODES.includes(this.mode)) {
        if (!this.helperOk) return this.result(t0, "helper_unavailable", this.helperError || "helper_unavailable");
        if (!this.probe.accessibility_trusted) {
          return this.result(
            t0, "accessibility_not_trusted",
            "需要给 BitBot（或运行它的终端）开启「辅助功能」权限：系统设置 → 隐私与安全性 → 辅助功能",
          );
        }
      }
      let parsed = preliminary;
      const needsTable = /^\s*(?:press|click|type|focus|point)\s+#\d+/im.test(text || "");
      if (needsTable && this.helperOk && this.probe.accessibility_trusted) {
        // `focus "App"` followed by `#N` lines: when no explicit target app was
        // configured, resolve the focused app before loading the table so #N
        // refers to that app rather than whatever happened to be frontmost.
        if (!this.targetApp && !this.targetPid && parsed[0] instanceof Command && parsed[0].verb === "focus") {
          const focusName = String(parsed[0].args.text || "").trim();
          if (focusName) {
            const pid = await this._resolveApp(focusName);
            if (pid) { this.targetPid = pid; this.lastPid = pid; }
          }
        }
        const table = await this.ensureTable();
        if (table !== null) parsed = parseAll(text, { elements: table });
      }
      if (this.capture && ["background", "drive", "guide"].includes(this.mode) && this.probe.screen_recording) {
        await this.ensureScreenshot();
      }
      for (const p of parsed) {
        if (this.stopped) break;
        if (this.stopRequested()) {
          this.stopped = true;
          break;
        }
        if (p instanceof Rejected) {
          this.rows.push({
            index: p.index, ok: false, rejected: true, command: p.raw,
            error: p.reason, mode: this.mode,
          });
          continue;
        }
        const cmd = p;
        let targetName = "";
        if (this.helperOk && this.probe.accessibility_trusted
            && (cmd.verb === "click" || cmd.verb === "double" || cmd.verb === "drag")) {
          const [gx, gy] = cmd.verb === "drag"
            ? this.mapping.toGlobal(cmd.args.x1, cmd.args.y1)
            : this.mapping.toGlobal(cmd.args.x, cmd.args.y);
          const pointHit = await this.hit(gx, gy);
          targetName = hitTargetName(pointHit);
        }
        const verdict = evaluate(cmd, this.mode, {
          target_name: targetName,
          app_name: String((this.frontmost && this.frontmost.name) || ""),
        });
        if (verdict.verdict === "deny") {
          this.denied = true;
          const denyRow = this._row(cmd, {
            ok: false, denied: true, verdict: "deny", code: verdict.code, error: verdict.reason,
          });
          if (targetName) denyRow.target_name = targetName.slice(0, 120);
          this.rows.push(denyRow);
          continue;
        }
        if (verdict.verdict === "confirm") {
          if (this.mode === "dry-run") {
            const row = await this.execute(cmd);
            row.verdict = "would_ask";
            row.code = verdict.code;
            row.note = verdict.reason;
            this.rows.push(row);
            if (cmd.verb === "done") break;
            continue;
          }
          if (this.allowRisky) {
            const row = await this.execute(cmd);
            row.verdict = "allow_risky";
            row.code = verdict.code;
            this.rows.push(row);
            if (cmd.verb === "done") break;
            continue;
          }
          this.needsApproval = true;
          this.approvalReason = verdict.reason;
          const askRow = this._row(cmd, {
            ok: false, needs_approval: true, verdict: "confirm", code: verdict.code,
            approval_reason: verdict.reason, error: `needs_approval: ${verdict.reason}`,
          });
          if (targetName) askRow.target_name = targetName.slice(0, 120);
          this.rows.push(askRow);
          break;
        }
        const row = await this.execute(cmd);
        if (targetName && ["click", "double", "drag"].includes(cmd.verb) && !("element" in row)) {
          row.target_name = targetName.slice(0, 120);
        }
        this.rows.push(row);
        if (this.stopped) break;
        if (this.stopRequested()) { this.stopped = true; break; }
        if (cmd.verb === "done") break;
      }
    } finally {
      if (LIVE_MODES.includes(this.mode) && this.helperOk) {
        const evs = releaseAll(this.held);
        if (evs.length) {
          try { await this.postEvents(evs, { mode: this.mode, pid: this._pidForEvents() }); } catch (_) { /* ignore */ }
        }
      }
      if (release) release();
    }
    return this.result(t0);
  }

  result(t0, fatal = "", error = "") {
    const out = {
      ok: !fatal && !this.needsApproval && !this.denied && !this.stopped && this.rows.every((r) => Boolean(r.ok)),
      mode: this.mode,
      backend: "freefall-macos",
      helper_ok: this.helperOk,
      helper_error: this.helperError || null,
      permissions: {
        accessibility_trusted: Boolean(this.probe.accessibility_trusted),
        screen_recording: Boolean(this.probe.screen_recording),
      },
      frontmost: this.probe.frontmost || {},
      target_app: this.targetApp || null,
      target_pid: this.targetPid,
      mapping: {
        scale_x: this.mapping.scaleX, scale_y: this.mapping.scaleY,
        origin_x: this.mapping.originX, origin_y: this.mapping.originY,
      },
      results: this.rows,
      annotations: this.annotations,
      notes: this.notes,
      tasks: this.tasks,
      says: this.says,
      done: this.doneSummary,
      needs_approval: this.needsApproval,
      approval_reason: this.approvalReason || null,
      stopped: this.stopped,
      denied: this.denied,
      screenshot: this.screenshot.ok ? this.screenshot : { ok: false, error: this.screenshot.error || "not_captured" },
      elapsed_ms: Date.now() - t0,
    };
    if (fatal) {
      out.fatal = fatal;
      out.error = error || fatal;
    }
    try {
      fs.writeFileSync(path.join(this.artifactDir, "freefall_run.json"), JSON.stringify(out, null, 2) + "\n", "utf8");
    } catch (_) { /* ignore */ }
    return out;
  }
}

async function runCommandLines(text, opts = {}) {
  const mode = normalizeMode(opts.mode || null, opts.defaultMode || "dry-run");
  const artifactDir = opts.artifactDir || path.join(process.cwd(), "freefall-cu-run");
  const sess = new Session({
    mode,
    artifactDir,
    targetApp: opts.targetApp || "",
    allowRisky: opts.allowRisky !== undefined ? Boolean(opts.allowRisky) : undefined,
    stopFile: opts.stopFile || null,
    lockPath: opts.lockPath || null,
    useLock: opts.useLock !== false,
    capture: opts.capture !== false,
    helperRun: opts.helperRun || null,
  });
  return sess.run(text);
}

function isFreefallCommand(command, env = null) {
  const envObj = env && typeof env === "object" ? env : process.env;
  const backend = String(envObj.BITBOT_CU_BACKEND || "").trim().toLowerCase();
  if (["box_chrome", "chrome", "off"].includes(backend)) return false;
  if (["freefall", "mac", "freefall-mac"].includes(backend)) return true;
  const lines = String(command || "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const first = lines[0].toLowerCase();
  if (first.startsWith("https://") || first.startsWith("http://")) return false;
  const head = first.split(/\s+/)[0].replace(/:+$/, "");
  const verbs = new Set([
    "move", "click", "double", "drag", "scroll", "type", "press", "hold", "release",
    "wait", "inspect", "say", "done", "task", "note", "point", "focus", "open",
    "rightclick", "doubleclick", "hover", "key", "hotkey", "sleep", "finish", "write",
  ]);
  if (head.includes(":")) return false;
  return verbs.has(head);
}

module.exports = {
  TEXT_ROLES, normalizeMode, ElementTable, hitTargetName, captureScreenshot, Session,
  runCommandLines, isFreefallCommand,
};