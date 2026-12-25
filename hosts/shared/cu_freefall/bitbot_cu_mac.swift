// bitbot_cu_mac.swift — native macOS computer-control helper for BitBot.
//
// Ported/adapted from Freefall (https://github.com/walidboulanouar/freefall, MIT):
//   app/Sources/FreefallClient/{AX,Executor,EventPoster,ApplicationNames}.swift
// and the Python act/ax plans. Self-contained: AppKit + ApplicationServices +
// CoreGraphics only, so it compiles with the system Swift toolchain (no PyObjC).
//
// Commands (all print one JSON object on stdout):
//   probe
//   elements [--pid PID] [--app NAME] [--point X,Y] [--limit N]
//   ax-at --pid PID --x X --y Y --action press|focus|setvalue|type|inspect [--text TEXT]
//   ax-type --pid PID --text TEXT [--index N] [--append]
//   act --mode drive|background --pid PID --events-file FILE [--stop-file FILE]
//   open --target TEXT
//   focus --target TEXT
//   crop --src FILE --x X --y Y --w W --h H --out FILE
//
// Coordinates are global Quartz points (top-left origin). Python converts
// screenshot pixels to these points with `Mapping`.

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

let OUR_TAG: Int64 = 0x42543155  // "BT1U" marker in kCGEventSourceUserData

func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let s = String(data: data, encoding: .utf8) {
        print(s)
    } else {
        print("{\"ok\":false,\"error\":\"json_encode_failed\"}")
    }
}

func fail(_ message: String, extra: [String: Any] = [:]) -> Never {
    var o: [String: Any] = ["ok": false, "error": message]
    for (k, v) in extra { o[k] = v }
    emit(o)
    exit(1)
}

func argValue(_ args: [String], _ name: String) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}

func argFlag(_ args: [String], _ name: String) -> Bool {
    return args.contains(name)
}

func intArg(_ args: [String], _ name: String, _ def: Int? = nil) -> Int? {
    guard let v = argValue(args, name) else { return def }
    return Int(v)
}

func doubleArg(_ args: [String], _ name: String) -> Double? {
    guard let v = argValue(args, name) else { return nil }
    return Double(v)
}

// MARK: - Accessibility wrappers (from Freefall AX.swift)

struct AXNode {
    let element: AXUIElement
    init(_ e: AXUIElement) { self.element = e }

    static func application(_ pid: pid_t) -> AXNode { AXNode(AXUIElementCreateApplication(pid)) }
    static var systemWide: AXNode { AXNode(AXUIElementCreateSystemWide()) }

    func attr(_ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(element, name as CFString, &value)
        return err == .success ? value : nil
    }

    func string(_ name: String) -> String? {
        guard let v = attr(name) else { return nil }
        if let s = v as? String { return s }
        if let n = v as? NSNumber { return n.stringValue }
        return nil
    }

    var role: String { string(kAXRoleAttribute) ?? "" }
    var subrole: String { string(kAXSubroleAttribute) ?? "" }
    var title: String { string(kAXTitleAttribute) ?? "" }
    var identifier: String { string(kAXIdentifierAttribute) ?? "" }
    var label: String { string(kAXDescriptionAttribute) ?? "" }
    var placeholder: String { string(kAXPlaceholderValueAttribute) ?? "" }
    var help: String { string(kAXHelpAttribute) ?? "" }
    var value: String? { string(kAXValueAttribute) }
    var enabled: Bool { (attr(kAXEnabledAttribute) as? Bool) ?? true }
    var isSecure: Bool { role == "AXTextField" && subrole == "AXSecureTextField" }
    var pid: pid_t {
        var p: pid_t = 0
        AXUIElementGetPid(element, &p)
        return p
    }

    var children: [AXNode] {
        guard let arr = attr(kAXChildrenAttribute) as? [AXUIElement] else { return [] }
        return arr.map(AXNode.init)
    }

    var focused: AXNode? {
        guard let v = attr(kAXFocusedUIElementAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
        return AXNode(v as! AXUIElement)
    }

    var windows: [AXNode] {
        guard let arr = attr(kAXWindowsAttribute) as? [AXUIElement] else { return [] }
        return arr.map(AXNode.init)
    }

    var frame: CGRect? {
        guard let p = attr(kAXPositionAttribute), let s = attr(kAXSizeAttribute) else { return nil }
        var point = CGPoint.zero
        var size = CGSize.zero
        guard CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        AXValueGetValue(p as! AXValue, .cgPoint, &point)
        AXValueGetValue(s as! AXValue, .cgSize, &size)
        return CGRect(origin: point, size: size)
    }

    var actions: [String] {
        var names: CFArray?
        guard AXUIElementCopyActionNames(element, &names) == .success, let arr = names as? [String] else { return [] }
        return arr
    }

    @discardableResult
    func perform(_ action: String) -> Bool {
        return AXUIElementPerformAction(element, action as CFString) == .success
    }

    @discardableResult
    func set(_ name: String, _ value: CFTypeRef) -> Bool {
        return AXUIElementSetAttributeValue(element, name as CFString, value) == .success
    }

    func element(at point: CGPoint) -> AXNode? {
        var out: AXUIElement?
        guard AXUIElementCopyElementAtPosition(element, Float(point.x), Float(point.y), &out) == .success, let e = out else {
            return nil
        }
        return AXNode(e)
    }

    /// Hit test with a fallback: when the app does not answer, walk windows for
    /// the smallest element containing the point (Freefall's elementOrDeepest).
    func elementOrDeepest(at p: CGPoint) -> AXNode? {
        var hit = element(at: p)
        if let h = hit, h.role == "AXApplication" { hit = nil }
        if let h = hit, let f = h.frame, !f.contains(p) { hit = nil }
        let containers: Set<String> = [
            "AXApplication", "AXWindow", "AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea",
        ]
        if let h = hit, !containers.contains(h.role) { return h }
        var best: (AXNode, CGFloat)?
        var stack: [AXNode] = []
        if let h = hit, h.role != "AXApplication" {
            stack = [h]
        } else {
            stack = windows
        }
        stack = stack.filter { $0.frame?.contains(p) ?? false }
        var seen = 0
        while let n = stack.popLast(), seen < 3000 {
            seen += 1
            guard let f = n.frame, f.contains(p) else { continue }
            let area = f.width * f.height
            if best == nil || area <= best!.1 { best = (n, area) }
            stack.append(contentsOf: n.children)
        }
        return best?.0
    }
}

enum AXPermission {
    static var trusted: Bool { AXIsProcessTrusted() }
}

func frontmostAppInfo() -> [String: Any] {
    guard let app = NSWorkspace.shared.frontmostApplication else { return [:] }
    return [
        "name": app.localizedName ?? "",
        "bundle_id": app.bundleIdentifier ?? "",
        "pid": Int(app.processIdentifier),
    ]
}

func findApp(_ nameOrBundle: String) -> NSRunningApplication? {
    let q = nameOrBundle.lowercased()
    for app in NSWorkspace.shared.runningApplications {
        let n = (app.localizedName ?? "").lowercased()
        let b = (app.bundleIdentifier ?? "").lowercased()
        if n == q || b == q { return app }
    }
    for app in NSWorkspace.shared.runningApplications {
        let n = (app.localizedName ?? "").lowercased()
        let b = (app.bundleIdentifier ?? "").lowercased()
        if n.contains(q) || b.contains(q) { return app }
    }
    return nil
}

func appPid(_ args: [String]) -> pid_t? {
    if let p = intArg(args, "--pid"), p > 0 { return pid_t(p) }
    if let app = argValue(args, "--app"), !app.isEmpty {
        if let running = findApp(app) { return running.processIdentifier }
        return nil
    }
    return NSWorkspace.shared.frontmostApplication?.processIdentifier
}

// MARK: - Element table (from Freefall ElementTable.swift)

let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]

// Must match commands.element_name() in Python: title → label → placeholder →
// help → identifier, so --expect-name lines up across the two processes.
func nodeName(_ node: AXNode) -> String {
    for s in [node.title, node.label, node.placeholder, node.help, node.identifier] where !s.isEmpty {
        return s
    }
    return ""
}
let pressRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton",
    "AXLink", "AXDisclosureTriangle", "AXMenuBarItem", "AXTab",
]

func elementDict(_ node: AXNode, n: Int? = nil) -> [String: Any] {
    var d: [String: Any] = ["role": node.role, "enabled": node.enabled]
    d["pid"] = Int(node.pid)
    if !node.title.isEmpty { d["title"] = node.title }
    if !node.label.isEmpty { d["label"] = node.label }
    if !node.identifier.isEmpty { d["id"] = node.identifier }
    if !node.placeholder.isEmpty { d["placeholder"] = node.placeholder }
    if !node.help.isEmpty { d["help"] = node.help }
    if !node.isSecure, let v = node.value, !v.isEmpty { d["value"] = String(v.prefix(200)) }
    if node.isSecure { d["secure"] = true }
    let frame = node.frame ?? .zero
    d["x"] = Double(frame.origin.x)
    d["y"] = Double(frame.origin.y)
    d["w"] = Double(frame.size.width)
    d["h"] = Double(frame.size.height)
    let acts = node.actions
    if !acts.isEmpty { d["actions"] = acts }
    if let n = n { d["n"] = n }
    return d
}

struct Collected {
    let node: AXNode
    let dict: [String: Any]
    let actionable: Bool
    let enabled: Bool
    let x: Double
    let y: Double
    let hasLayer: Bool
}

func collectElements(pid: pid_t, limit: Int = 150) -> ([[String: Any]], [AXNode], Bool) {
    let app = AXNode.application(pid)
    var out: [Collected] = []
    var stack: [(AXNode, Int, Bool)] = []
    for w in app.windows { stack.append((w, 0, true)) }
    if stack.isEmpty {
        for c in app.children where c.role == "AXWindow" { stack.append((c, 0, true)) }
    }
    var seen = 0
    while let (node, depth, layer) = stack.popLast(), seen < 4000 {
        seen += 1
        let role = node.role
        if role.isEmpty || role == "AXApplication" { continue }
        guard let f = node.frame, f.width > 0, f.height > 0 else { continue }
        let name = [node.title, node.label, node.identifier, node.placeholder].first(where: { !$0.isEmpty }) ?? ""
        let actionable = pressRoles.contains(role) || textRoles.contains(role)
            || (node.actions.contains(kAXPressAction) && role != "AXWindow")
        let visible = actionable || !name.isEmpty || (node.value != nil && !node.isSecure)
        if visible {
            let dict = elementDict(node)
            out.append(Collected(
                node: node, dict: dict, actionable: actionable, enabled: node.enabled,
                x: Double(f.origin.x), y: Double(f.origin.y), hasLayer: layer))
        }
        if depth < 14 {
            let kids = node.children
            var i = kids.count - 1
            while i >= 0 {
                let cr = kids[i].role
                let childLayer = layer || ["AXMenu", "AXPopover", "AXSheet", "AXDialog"].contains(cr)
                stack.append((kids[i], depth + 1, childLayer))
                i -= 1
            }
        }
    }
    func group(_ e: Collected) -> Int {
        (e.hasLayer ? 0 : 3) + (e.actionable ? (e.enabled ? 0 : 1) : 2)
    }
    let sorted = out.enumerated().sorted { a, b in
        let ka = (group(a.element), a.element.y / 8, a.element.x, a.offset)
        let kb = (group(b.element), b.element.y / 8, b.element.x, b.offset)
        return ka < kb
    }.map(\.element)
    let capped = Array(sorted.prefix(max(0, limit)))
    var rows: [[String: Any]] = []
    var nodes: [AXNode] = []
    for (i, e) in capped.enumerated() {
        var d = e.dict
        d["n"] = i + 1
        if !e.enabled { d["enabled"] = false }
        rows.append(d)
        nodes.append(e.node)
    }
    return (rows, nodes, sorted.count > capped.count)
}

// MARK: - Events (from Freefall act/quartz.py + EventPoster.swift)

func mouseTypes(_ button: String) -> (CGEventType, CGEventType, CGEventType, CGMouseButton) {
    switch button {
    case "right":
        return (.rightMouseDown, .rightMouseUp, .rightMouseDragged, .right)
    case "middle":
        return (.otherMouseDown, .otherMouseUp, .otherMouseDragged, .center)
    default:
        return (.leftMouseDown, .leftMouseUp, .leftMouseDragged, .left)
    }
}

final class Poster {
    let source: CGEventSource?
    let mode: String
    let pid: pid_t?
    let stopFile: String?
    var stopped = false
    var posted = 0
    var heldButtons: Set<String> = []
    var heldKeys: [Int: Int64] = [:]

    init(mode: String, pid: pid_t?, stopFile: String?) {
        self.mode = mode
        self.pid = pid
        self.stopFile = stopFile
        self.source = CGEventSource(stateID: .hidSystemState)
    }

    func shouldStop() -> Bool {
        if stopped { return true }
        if let p = stopFile, FileManager.default.fileExists(atPath: p) {
            stopped = true
            return true
        }
        if escStop.triggered {
            stopped = true
            return true
        }
        return false
    }

    func post(_ ev: CGEvent) {
        ev.setIntegerValueField(.eventSourceUserData, value: OUR_TAG)
        if mode == "background", let p = pid {
            ev.postToPid(p)
        } else {
            ev.post(tap: .cghidEventTap)
        }
        posted += 1
    }

    func releaseAll() {
        // Let go of held keys/buttons so a stop never leaves input stuck.
        for (code, flags) in heldKeys {
            if let ev = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: false) {
                ev.flags = CGEventFlags(rawValue: UInt64(flags))
                post(ev)
            }
        }
        heldKeys.removeAll()
        for b in heldButtons {
            let (_, upType, _, btn) = mouseTypes(b)
            let p = CGEvent(source: nil)?.location ?? .zero
            if let ev = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: p, mouseButton: btn) {
                post(ev)
            }
        }
        heldButtons.removeAll()
    }
}

// Double-Esc stop (Freefall safety/killswitch.py). The listener is optional:
// if Input Monitoring blocks the tap, act still checks the stop file between
// events and exits honestly.
final class EscStop {
    var lastEsc: Double = -100
    var triggered = false
    func onEvent(_ type: CGEventType, _ ev: CGEvent) {
        guard type == .keyDown else { return }
        let code = ev.getIntegerValueField(.keyboardEventKeycode)
        if code == 53 {  // Esc
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastEsc <= 1.0 {
                triggered = true
            }
            lastEsc = now
        }
    }
}

let escStop = EscStop()

func eventTapCallback(
    proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, refcon: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    escStop.onEvent(type, event)
    return Unmanaged.passUnretained(event)
}

func startEscTap() -> Bool {
    let mask = (1 << CGEventType.keyDown.rawValue)
    guard let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
        eventsOfInterest: CGEventMask(mask), callback: eventTapCallback, userInfo: nil)
    else { return false }
    if let src = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) {
        CFRunLoopAddSource(CFRunLoopGetCurrent(), src, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
    }
    return true
}

func runAct(_ args: [String]) -> Never {
    guard let mode = argValue(args, "--mode"), ["drive", "background"].contains(mode) else {
        fail("act needs --mode drive|background")
    }
    guard let file = argValue(args, "--events-file") else { fail("act needs --events-file") }
    let stopFile = argValue(args, "--stop-file")
    var pid: pid_t? = nil
    if let p = intArg(args, "--pid"), p > 0 { pid = pid_t(p) }
    if mode == "background" && pid == nil { fail("background act needs --pid") }
    if let sf = stopFile, FileManager.default.fileExists(atPath: sf) {
        fail("stopped by kill switch", extra: ["posted": 0, "stopped": true])
    }
    guard let raw = try? Data(contentsOf: URL(fileURLWithPath: file)),
          let events = try? JSONSerialization.jsonObject(with: raw) as? [[String: Any]] else {
        fail("events file unreadable or not a JSON array")
    }
    let poster = Poster(mode: mode, pid: pid, stopFile: stopFile)
    let tapOk = startEscTap()
    if tapOk {
        // Pump the run loop briefly so the tap is live before first event.
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
    }
    var stoppedReason: String? = nil
    var index = 0
    for e in events {
        index += 1
        if tapOk { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.001)) }
        if poster.shouldStop() { stoppedReason = "stopped by kill switch"; break }
        guard let kind = e["kind"] as? String else { continue }
        let flagsRaw = (e["flags"] as? NSNumber)?.uint64Value ?? 0
        let flags = CGEventFlags(rawValue: flagsRaw)
        switch kind {
        case "sleep":
            let ms = (e["ms"] as? NSNumber)?.doubleValue ?? 0
            Thread.sleep(forTimeInterval: min(max(ms, 0), 10_000) / 1000.0)
        case "mouse_move", "mouse_down", "mouse_up", "mouse_drag":
            let button = e["button"] as? String ?? "left"
            let (downType, upType, dragType, btn) = mouseTypes(button)
            let x = (e["x"] as? NSNumber)?.doubleValue
            let y = (e["y"] as? NSNumber)?.doubleValue
            let pt = (x != nil && y != nil) ? CGPoint(x: x!, y: y!) : (CGEvent(source: nil)?.location ?? .zero)
            var etype: CGEventType
            if kind == "mouse_move" {
                etype = poster.heldButtons.isEmpty ? .mouseMoved : dragType
            } else if kind == "mouse_down" {
                etype = downType
                poster.heldButtons.insert(button)
            } else if kind == "mouse_up" {
                etype = upType
                poster.heldButtons.remove(button)
            } else {
                etype = dragType
            }
            guard let ev = CGEvent(mouseEventSource: poster.source, mouseType: etype, mouseCursorPosition: pt, mouseButton: btn) else { continue }
            ev.flags = flags
            if kind == "mouse_down" || kind == "mouse_up" {
                let cs = (e["click_state"] as? NSNumber)?.int64Value ?? 1
                ev.setIntegerValueField(.mouseEventClickState, value: cs)
            }
            poster.post(ev)
        case "key_down", "key_up":
            let down = kind == "key_down"
            let key = e["key"] as? String ?? ""
            guard let code = (e["keycode"] as? NSNumber)?.intValue else { continue }
            guard let ev = CGEvent(keyboardEventSource: poster.source, virtualKey: CGKeyCode(code), keyDown: down) else { continue }
            ev.flags = flags
            poster.post(ev)
            if down { poster.heldKeys[code] = Int64(flagsRaw) } else { poster.heldKeys.removeValue(forKey: code) }
            _ = key
        case "unicode":
            let text = e["text"] as? String ?? ""
            let chars = Array(text)
            var pos = 0
            while pos < chars.count {
                var chunkStr = ""
                var unitCount = 0
                while pos < chars.count {
                    let ch = chars[pos]
                    let n = ch.utf16.count
                    if unitCount > 0 && unitCount + n > 20 { break }
                    chunkStr.append(ch)
                    unitCount += n
                    pos += 1
                }
                let chunk = Array(chunkStr.utf16)
                for down in [true, false] {
                    guard let ev = CGEvent(keyboardEventSource: poster.source, virtualKey: 0, keyDown: down) else { continue }
                    ev.flags = flags
                    let len = chunk.count
                    chunk.withUnsafeBufferPointer { buf in
                        ev.keyboardSetUnicodeString(stringLength: len, unicodeString: buf.baseAddress!)
                    }
                    poster.post(ev)
                }
                Thread.sleep(forTimeInterval: 0.004)
            }
        case "scroll":
            let x = (e["x"] as? NSNumber)?.doubleValue ?? 0
            let y = (e["y"] as? NSNumber)?.doubleValue ?? 0
            let dx = (e["dx"] as? NSNumber)?.int32Value ?? 0
            let dy = (e["dy"] as? NSNumber)?.int32Value ?? 0
            if let move = CGEvent(mouseEventSource: poster.source, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left) {
                move.flags = flags
                poster.post(move)
            }
            if let ev = CGEvent(scrollWheelEvent2Source: poster.source, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
                ev.flags = flags
                poster.post(ev)
            }
        default:
            continue
        }
    }
    if stoppedReason != nil {
        poster.releaseAll()
    }
    var out: [String: Any] = [
        "ok": stoppedReason == nil,
        "mode": mode,
        "posted": poster.posted,
        "events": events.count,
        "esc_watch": tapOk,
        "stopped": stoppedReason != nil,
        "held_buttons": Array(poster.heldButtons),
        "held_keys": poster.heldKeys.keys.map { Int($0) },
    ]
    if let r = stoppedReason { out["error"] = r }
    emit(out)
    exit(stoppedReason == nil ? 0 : 2)
}

// MARK: - Commands

func runProbe() -> Never {
    var screens: [[String: Any]] = []
    for s in NSScreen.screens {
        let f = s.frame
        let scale = s.backingScaleFactor
        screens.append([
            "x": Double(f.origin.x),
            "y": Double(f.origin.y),
            "w": Double(f.size.width),
            "h": Double(f.size.height),
            "scale": Double(scale),
            "pixel_w": Double(f.size.width * scale),
            "pixel_h": Double(f.size.height * scale),
        ])
    }
    let cursor = CGEvent(source: nil)?.location ?? .zero
    let front = frontmostAppInfo()
    emit([
        "ok": true,
        "platform": "darwin",
        "accessibility_trusted": AXPermission.trusted,
        "screen_recording": CGPreflightScreenCaptureAccess(),
        "frontmost": front,
        "cursor": ["x": Double(cursor.x), "y": Double(cursor.y)],
        "screens": screens,
        "main_screen": screens.first ?? [:],
        "pid": Int(ProcessInfo.processInfo.processIdentifier),
    ])
    exit(0)
}

func runHit(_ args: [String]) -> Never {
    guard let x = doubleArg(args, "--x"), let y = doubleArg(args, "--y") else { fail("hit needs --x --y") }
    let p = CGPoint(x: x, y: y)
    let system = AXNode.systemWide
    var chain: [[String: Any]] = []
    var hitPid: pid_t = 0
    if let el = system.element(at: p) {
        hitPid = el.pid
        var cur: AXNode? = el
        var depth = 0
        while let c = cur, depth < 8 {
            var d = elementDict(c)
            d["pid"] = Int(c.pid)
            chain.append(d)
            if c.role == "AXApplication" { break }
            cur = {
                guard let v = c.attr(kAXParentAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
                return AXNode(v as! AXUIElement)
            }()
            depth += 1
        }
    }
    var out: [String: Any] = ["ok": !chain.isEmpty, "x": x, "y": y, "pid": Int(hitPid), "chain": chain]
    if let first = chain.first { out["element"] = first }
    if let app = NSRunningApplication(processIdentifier: hitPid) {
        out["app"] = app.localizedName ?? ""
        out["bundle_id"] = app.bundleIdentifier ?? ""
    }
    // Also offer the app-scoped hit test (works when the point is covered).
    if hitPid > 0 {
        let appNode = AXNode.application(hitPid)
        if let deep = appNode.elementOrDeepest(at: p) {
            out["app_element"] = elementDict(deep)
        }
    }
    emit(out)
    exit(chain.isEmpty ? 1 : 0)
}

func runElements(_ args: [String]) -> Never {
    guard let pid = appPid(args) else { fail("elements: no pid (use --pid or --app)") }
    let limit = intArg(args, "--limit", 150) ?? 150
    let (rows, _nodes, truncated) = collectElements(pid: pid, limit: limit)
    var out: [String: Any] = [
        "ok": true,
        "pid": Int(pid),
        "elements": rows,
        "count": rows.count,
        "truncated": truncated,
        "table": "e-\(pid)-\(rows.count)",
    ]
    if let app = NSRunningApplication(processIdentifier: pid) {
        out["app"] = app.localizedName ?? ""
        out["bundle_id"] = app.bundleIdentifier ?? ""
    }
    if let ptArg = argValue(args, "--point") {
        let parts = ptArg.split(separator: ",").compactMap { Double($0) }
        if parts.count == 2 {
            let p = CGPoint(x: parts[0], y: parts[1])
            let app = AXNode.application(pid)
            var chain: [[String: Any]] = []
            if let el = app.elementOrDeepest(at: p) {
                chain.append(elementDict(el))
            }
            if let sys = AXNode.systemWide.element(at: p), !chain.isEmpty {
                let sysPid = sys.pid
                var c = elementDict(sys)
                c["pid"] = Int(sysPid)
                out["system_hit"] = c
            }
            out["chain"] = chain
        }
    }
    emit(out)
    exit(0)
}

func runAxAt(_ args: [String]) -> Never {
    guard let pid = appPid(args) else { fail("ax-at: no pid") }
    guard let x = doubleArg(args, "--x"), let y = doubleArg(args, "--y") else { fail("ax-at needs --x --y") }
    guard let action = argValue(args, "--action") else { fail("ax-at needs --action") }
    let p = CGPoint(x: x, y: y)
    let app = AXNode.application(pid)
    guard let node = app.elementOrDeepest(at: p) else {
        fail("no_ax_element_at_point", extra: ["x": x, "y": y, "pid": Int(pid)])
    }
    var info = elementDict(node)
    info["pid"] = Int(node.pid)
    var via = "ax-\(action)"
    var ok = false
    switch action {
    case "inspect":
        ok = true
    case "press":
        if node.actions.contains(kAXPressAction) || pressRoles.contains(node.role) {
            ok = node.perform(kAXPressAction)
        }
    case "focus":
        ok = node.set(kAXFocusedAttribute, kCFBooleanTrue)
        if ok {
            AXUIElementSetAttributeValue(app.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }
    case "setvalue":
        let text = argValue(args, "--text") ?? ""
        ok = node.set(kAXValueAttribute, text as CFString)
    case "type":
        let text = argValue(args, "--text") ?? ""
        // Try AXValue append/replace on a text field; caller falls back to
        // process-targeted key events if this returns ok=false.
        let existing = node.value ?? ""
        let next = existing + text
        ok = node.set(kAXValueAttribute, next as CFString)
        if !ok {
            ok = node.set(kAXSelectedTextAttribute, text as CFString)
        }
        if ok {
            info["value_len"] = next.count
        }
    default:
        fail("unknown ax-at action \(action)")
    }
    emit([
        "ok": ok,
        "via": via,
        "element": info,
        "actions": node.actions,
        "pid": Int(pid),
    ])
    exit(ok ? 0 : 1)
}

func runAxType(_ args: [String]) -> Never {
    guard let pid = appPid(args) else { fail("ax-type: no pid") }
    guard let text = argValue(args, "--text") else { fail("ax-type needs --text") }
    let app = AXNode.application(pid)
    guard let el = app.focused else {
        emit(["ok": false, "error": "no_focused_element", "via": "ax-type"])
        exit(1)
    }
    let role = el.role
    let value = el.value ?? ""
    let append = argFlag(args, "--append")
    let next = append ? value + text : text
    var ok = false
    if textRoles.contains(role) {
        ok = el.set(kAXValueAttribute, next as CFString)
    } else if el.set(kAXSelectedTextAttribute, text as CFString) {
        ok = true
    }
    emit([
        "ok": ok,
        "via": "ax-type",
        "role": role,
        "pid": Int(pid),
        "value_len": next.count,
        "secure": el.isSecure,
    ])
    exit(ok ? 0 : 1)
}

func runAxIndex(_ args: [String]) -> Never {
    guard let pid = appPid(args) else { fail("ax-index: no pid") }
    guard let idx = intArg(args, "--index"), idx >= 1 else { fail("ax-index needs --index N (1-based)") }
    guard let action = argValue(args, "--action") else { fail("ax-index needs --action") }
    let limit = max(idx, intArg(args, "--limit", 500) ?? 500)
    let (rows, nodes, _) = collectElements(pid: pid, limit: limit)
    guard idx <= nodes.count else {
        fail("no_element_in_table", extra: ["index": idx, "count": nodes.count])
    }
    let node = nodes[idx - 1]
    var info = rows[idx - 1]
    info["pid"] = Int(node.pid)
    if let expRole = argValue(args, "--expect-role"), !expRole.isEmpty, node.role != expRole {
        fail("stale_target: role changed", extra: ["expected": expRole, "now": node.role])
    }
    if let expName = argValue(args, "--expect-name"), expName != "" {
        let name = nodeName(node)
        if name != expName { fail("stale_target: label changed", extra: ["expected": expName, "now": name]) }
    }
    var ok = false
    var via = "ax-\(action)"
    switch action {
    case "inspect":
        ok = true
    case "press":
        if node.actions.contains(kAXPressAction) || pressRoles.contains(node.role) {
            ok = node.perform(kAXPressAction)
        }
    case "focus":
        ok = node.set(kAXFocusedAttribute, kCFBooleanTrue)
        if ok {
            AXUIElementSetAttributeValue(AXNode.application(pid).element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }
    case "setvalue":
        ok = node.set(kAXValueAttribute, (argValue(args, "--text") ?? "") as CFString)
    case "type":
        let text = argValue(args, "--text") ?? ""
        let append = argFlag(args, "--append")
        let existing = node.value ?? ""
        let next = append ? existing + text : text
        ok = textRoles.contains(node.role) && node.set(kAXValueAttribute, next as CFString)
        if !ok { ok = node.set(kAXSelectedTextAttribute, text as CFString) }
    default:
        fail("unknown ax-index action \(action)")
    }
    emit([
        "ok": ok,
        "via": via,
        "element": info,
        "actions": node.actions,
        "pid": Int(pid),
        "index": idx,
    ])
    exit(ok ? 0 : 1)
}

func runOpen(_ args: [String]) -> Never {
    guard let target = argValue(args, "--target"), !target.isEmpty else { fail("open needs --target") }
    let expanded = (target as NSString).expandingTildeInPath
    var kind = "app"
    var url: URL? = nil
    if target.hasPrefix("http://") || target.hasPrefix("https://") || target.hasPrefix("file://") {
        url = URL(string: target)
        kind = "url"
    } else if FileManager.default.fileExists(atPath: expanded) {
        url = URL(fileURLWithPath: expanded)
        kind = "folder"
    } else if let running = findApp(target) {
        url = running.bundleURL
        kind = "app"
    } else {
        let candidates = [
            "/Applications/\(target).app",
            "/System/Applications/\(target).app",
            "\(NSHomeDirectory())/Applications/\(target).app",
            "/Applications/Utilities/\(target).app",
        ]
        for c in candidates where FileManager.default.fileExists(atPath: c) {
            url = URL(fileURLWithPath: c)
            break
        }
        if url == nil {
            // Last resort: let LaunchServices resolve the app name.
            if let resolved = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target) {
                url = resolved
            }
        }
    }
    guard let u = url else { fail("open_target_not_found", extra: ["target": target]) }
    if kind == "folder" || kind == "url" {
        let ok = NSWorkspace.shared.open(u)
        emit(["ok": ok, "via": "open", "kind": kind, "target": target])
        exit(ok ? 0 : 1)
    }
    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = true
    var done = false
    var okOut = false
    var errOut = ""
    NSWorkspace.shared.openApplication(at: u, configuration: cfg) { app, err in
        okOut = app != nil && err == nil
        if let e = err { errOut = e.localizedDescription }
        done = true
    }
    let deadline = Date(timeIntervalSinceNow: 5.0)
    while !done && Date() < deadline {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
    }
    var out: [String: Any] = ["ok": okOut, "via": "open", "kind": kind, "target": target]
    if !errOut.isEmpty { out["error"] = errOut }
    emit(out)
    exit(okOut ? 0 : 1)
}

func runFocus(_ args: [String]) -> Never {
    guard let target = argValue(args, "--target"), !target.isEmpty else { fail("focus needs --target") }
    guard let app = findApp(target) else { fail("focus_target_not_running", extra: ["target": target]) }
    let ok = app.activate()
    emit([
        "ok": ok,
        "via": "focus",
        "target": target,
        "pid": Int(app.processIdentifier),
        "name": app.localizedName ?? "",
    ])
    exit(ok ? 0 : 1)
}

func runCrop(_ args: [String]) -> Never {
    guard let src = argValue(args, "--src"), let out = argValue(args, "--out") else { fail("crop needs --src --out") }
    guard let x = intArg(args, "--x"), let y = intArg(args, "--y"),
          let w = intArg(args, "--w"), let h = intArg(args, "--h") else { fail("crop needs --x --y --w --h") }
    guard let image = NSImage(contentsOfFile: src),
          let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        fail("crop_source_unreadable")
    }
    let rect = CGRect(x: x, y: y, width: w, height: h)
    guard let cropped = cg.cropping(to: rect) else { fail("crop_out_of_bounds") }
    let rep = NSBitmapImageRep(cgImage: cropped)
    guard let data = rep.representation(using: .png, properties: [:]) else { fail("crop_encode_failed") }
    do {
        try data.write(to: URL(fileURLWithPath: out))
    } catch {
        fail("crop_write_failed: \(error.localizedDescription)")
    }
    emit(["ok": true, "path": out, "w": cropped.width, "h": cropped.height])
    exit(0)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else {
    fail("usage: bitbot_cu_mac <probe|elements|ax-at|ax-type|act|open|focus|crop> ...")
}
let rest = Array(args.dropFirst())
switch cmd {
case "probe": runProbe()
case "elements": runElements(rest)
case "hit": runHit(rest)
case "ax-at": runAxAt(rest)
case "ax-index": runAxIndex(rest)
case "ax-type": runAxType(rest)
case "act": runAct(rest)
case "open": runOpen(rest)
case "focus": runFocus(rest)
case "crop": runCrop(rest)
default: fail("unknown command \(cmd)")
}