import Foundation
import AppKit
import CoreGraphics
import ApplicationServices

// Thin persistent macOS worker bridging Electron MCP tools to AppKit / CoreGraphics / TCC.
// Runs synchronously on the main thread reading JSON-lines from stdin and writing JSON-lines to stdout.

final class TargetTracker {
    var pinnedAppName: String?
    var pinnedPid: pid_t?

    func resolveApp(named name: String) -> NSRunningApplication? {
        let lower = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower.isEmpty { return nil }
        return NSWorkspace.shared.runningApplications.first { app in
            guard app.activationPolicy == .regular || app.activationPolicy == .accessory else { return false }
            let loc = (app.localizedName ?? "").lowercased()
            let bundle = (app.bundleIdentifier ?? "").lowercased()
            let exec = (app.executableURL?.deletingPathExtension().lastPathComponent ?? "").lowercased()
            return loc == lower || exec == lower || loc.contains(lower) || bundle.contains(lower)
        }
    }

    func unminimizeIfNeeded(pid: pid_t) {
        let axApp = AXUIElementCreateApplication(pid)
        var winRef: CFTypeRef?
        let gotWindow = AXUIElementCopyAttributeValue(axApp, kAXMainWindowAttribute as CFString, &winRef) == .success
            || AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &winRef) == .success
        if gotWindow, let win = winRef, CFGetTypeID(win) == AXUIElementGetTypeID() {
            let windowEl = unsafeDowncast(win, to: AXUIElement.self)
            var minRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(windowEl, kAXMinimizedAttribute as CFString, &minRef) == .success,
               (minRef as? Bool) == true {
                AXUIElementSetAttributeValue(windowEl, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
                usleep(200_000)
            }
        }
    }

    func activatePinned() {
        var target: NSRunningApplication?
        if let pid = pinnedPid, let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated {
            target = app
        } else if let name = pinnedAppName {
            target = resolveApp(named: name)
            pinnedPid = target?.processIdentifier
        }
        guard let app = target else { return }
        if app.isHidden {
            app.unhide()
        }
        unminimizeIfNeeded(pid: app.processIdentifier)
        if NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
            let axApp = AXUIElementCreateApplication(app.processIdentifier)
            AXUIElementSetAttributeValue(axApp, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
            var winsRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(axApp, kAXWindowsAttribute as CFString, &winsRef) == .success,
               let wins = winsRef as? [AXUIElement], let firstWin = wins.first {
                AXUIElementSetAttributeValue(firstWin, kAXMainAttribute as CFString, kCFBooleanTrue)
                AXUIElementPerformAction(firstWin, kAXRaiseAction as CFString)
            }
            app.activate()
            for _ in 0..<10 {
                if NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier {
                    break
                }
                usleep(40_000)
            }
            if NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier,
               let appName = pinnedAppName, !appName.isEmpty {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
                proc.arguments = ["-a", appName]
                try? proc.run()
                proc.waitUntilExit()
                usleep(250_000)
            }
        }
    }

    func launchApp(named name: String) -> Bool {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        pinnedAppName = trimmed

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = ["-a", trimmed]
        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            return false
        }

        if proc.terminationStatus != 0 {
            return false
        }

        for _ in 0..<20 {
            if let app = resolveApp(named: trimmed) {
                pinnedPid = app.processIdentifier
                activatePinned()
                return true
            }
            usleep(100_000)
        }
        return true
    }
}

func logicalPoint(u: Double, v: Double) -> CGPoint {
    let bounds = CGDisplayBounds(CGMainDisplayID())
    let cu = min(1.0, max(0.0, u))
    let cv = min(1.0, max(0.0, v))
    let x = bounds.origin.x + cu * max(1.0, bounds.width - 1.0)
    let y = bounds.origin.y + cv * max(1.0, bounds.height - 1.0)
    return CGPoint(x: x.rounded(), y: y.rounded())
}

func postClick(u: Double, v: Double, button: String, count: Int) {
    let pt = logicalPoint(u: u, v: v)
    let source = CGEventSource(stateID: .hidSystemState)
    let isRight = button.lowercased() == "right"
    let downType: CGEventType = isRight ? .rightMouseDown : .leftMouseDown
    let upType: CGEventType = isRight ? .rightMouseUp : .leftMouseUp
    let cgBtn: CGMouseButton = isRight ? .right : .left

    if let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
        move.post(tap: .cghidEventTap)
        usleep(25_000)
    }

    let clicks = max(1, min(2, count))
    for clickIndex in 1...clicks {
        if let down = CGEvent(mouseEventSource: source, mouseType: downType, mouseCursorPosition: pt, mouseButton: cgBtn) {
            down.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
            down.post(tap: .cghidEventTap)
        }
        usleep(20_000)
        if let up = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: pt, mouseButton: cgBtn) {
            up.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
            up.post(tap: .cghidEventTap)
        }
        if clickIndex < clicks {
            usleep(40_000)
        }
    }
}

func postScroll(u: Double, v: Double, direction: String, lines: Int) {
    let pt = logicalPoint(u: u, v: v)
    let source = CGEventSource(stateID: .hidSystemState)
    if let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
        move.post(tap: .cghidEventTap)
        usleep(20_000)
    }
    let delta = Int32(direction.lowercased() == "up" ? abs(lines) : -abs(lines))
    if let scroll = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 1, wheel1: delta, wheel2: 0, wheel3: 0) {
        scroll.location = pt
        scroll.post(tap: .cghidEventTap)
    }
}

func keyCodeAndShift(for raw: String) -> (CGKeyCode, Bool)? {
    let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    switch lower {
    case "return", "enter": return (36, false)
    case "escape", "esc": return (53, false)
    case "tab": return (48, false)
    case "backspace": return (51, false)
    case "delete": return (117, false)
    case "space": return (49, false)
    case "up": return (126, false)
    case "down": return (125, false)
    case "left": return (123, false)
    case "right": return (124, false)
    case "home": return (115, false)
    case "end": return (119, false)
    // Standard MacBook ANSI keycodes + Shift flags for math operators
    case "+": return (24, true)
    case "-": return (27, false)
    case "*": return (28, true)
    case "/": return (44, false)
    case "=": return (24, false)
    case ".": return (47, false)
    // Digits
    case "0": return (29, false)
    case "1": return (18, false)
    case "2": return (19, false)
    case "3": return (20, false)
    case "4": return (21, false)
    case "5": return (23, false)
    case "6": return (22, false)
    case "7": return (26, false)
    case "8": return (28, false)
    case "9": return (25, false)
    // Letters (ANSI)
    case "a": return (0, false)
    case "b": return (11, false)
    case "c": return (8, false)
    case "d": return (2, false)
    case "e": return (14, false)
    case "f": return (3, false)
    case "g": return (5, false)
    case "h": return (4, false)
    case "i": return (34, false)
    case "j": return (38, false)
    case "k": return (40, false)
    case "l": return (37, false)
    case "m": return (46, false)
    case "n": return (45, false)
    case "o": return (31, false)
    case "p": return (35, false)
    case "q": return (12, false)
    case "r": return (15, false)
    case "s": return (1, false)
    case "t": return (17, false)
    case "u": return (32, false)
    case "v": return (9, false)
    case "w": return (13, false)
    case "x": return (7, false)
    case "y": return (16, false)
    case "z": return (6, false)
    default: return nil
    }
}

func modifierFlags(from list: [String]) -> CGEventFlags {
    var flags: CGEventFlags = []
    for raw in list {
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "cmd", "command": flags.insert(.maskCommand)
        case "ctrl", "control": flags.insert(.maskControl)
        case "shift": flags.insert(.maskShift)
        case "alt", "option": flags.insert(.maskAlternate)
        default: break
        }
    }
    return flags
}

func postKey(code: CGKeyCode, flags: CGEventFlags) {
    let source = CGEventSource(stateID: .combinedSessionState)
    if let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true) {
        down.flags = flags
        down.post(tap: .cghidEventTap)
    }
    usleep(18_000)
    if let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) {
        up.flags = flags
        up.post(tap: .cghidEventTap)
    }
}

func postUnicodeChunks(_ text: String) {
    let source = CGEventSource(stateID: .combinedSessionState)
    let normalized = text.precomposedStringWithCanonicalMapping
    var current = ""
    var units = 0
    func flush() {
        guard !current.isEmpty else { return }
        var utf16 = Array(current.utf16)
        if let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true) {
            down.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
            down.post(tap: .cghidEventTap)
        }
        usleep(12_000)
        if let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) {
            up.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
            up.post(tap: .cghidEventTap)
        }
        current = ""
        units = 0
        usleep(18_000)
    }
    for ch in normalized {
        if ch == "\n" {
            flush()
            postKey(code: 36, flags: [])
            continue
        }
        let u = ch.utf16.count
        if units + u > 16 { flush() }
        current.append(ch)
        units += u
    }
    flush()
}

func openSettingsPane(_ target: String) {
    let lower = target.lowercased()
    if lower == "accessibility" {
        let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    } else if lower == "screenrecording" || lower == "screen_recording" {
        _ = CGRequestScreenCaptureAccess()
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            NSWorkspace.shared.open(url)
        }
    }
}

func writeJSON(_ dict: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
          let str = String(data: data, encoding: .utf8) else { return }
    print(str)
    fflush(stdout)
}

let tracker = TargetTracker()

while let line = readLine(strippingNewline: true) {
    if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
    guard let rawData = line.data(using: .utf8),
          let cmd = try? JSONSerialization.jsonObject(with: rawData) as? [String: Any] else {
        writeJSON(["id": "", "ok": false, "error": "Invalid JSON input"])
        continue
    }

    let id = cmd["id"] as? String ?? ""
    let action = cmd["action"] as? String ?? ""

    switch action {
    case "ping":
        writeJSON(["id": id, "ok": true])

    case "check_permissions":
        let ax = AXIsProcessTrusted()
        let screen = CGPreflightScreenCaptureAccess()
        let bounds = CGDisplayBounds(CGMainDisplayID())
        let whatsappInstalled = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "net.whatsapp.WhatsApp") != nil
            || FileManager.default.fileExists(atPath: "/Applications/WhatsApp.app")
            || FileManager.default.fileExists(atPath: (NSHomeDirectory() as NSString).appendingPathComponent("Applications/WhatsApp.app"))
        writeJSON([
            "id": id,
            "ok": true,
            "data": [
                "platform": "darwin",
                "accessibility": ax,
                "screenRecording": screen,
                "allGranted": ax && screen,
                "logicalWidth": Int(bounds.width),
                "logicalHeight": Int(bounds.height),
                "installedApps": [
                    "calculator": true,
                    "whatsapp": whatsappInstalled
                ]
            ]
        ])

    case "open_settings":
        let target = cmd["target"] as? String ?? "accessibility"
        openSettingsPane(target)
        writeJSON(["id": id, "ok": true])

    case "launch_app":
        let appName = cmd["appName"] as? String ?? ""
        let launched = tracker.launchApp(named: appName)
        if launched {
            writeJSON(["id": id, "ok": true, "data": ["launched": appName]])
        } else {
            writeJSON(["id": id, "ok": false, "error": "APP_NOT_INSTALLED: Application '\(appName)' is not installed on this Mac."])
        }

    case "focus_target":
        tracker.activatePinned()
        writeJSON(["id": id, "ok": true])

    case "click":
        tracker.activatePinned()
        let u = (cmd["u"] as? NSNumber)?.doubleValue ?? 0.5
        let v = (cmd["v"] as? NSNumber)?.doubleValue ?? 0.5
        let button = cmd["button"] as? String ?? "left"
        let count = (cmd["count"] as? NSNumber)?.intValue ?? 1
        postClick(u: u, v: v, button: button, count: count)
        writeJSON(["id": id, "ok": true])

    case "scroll":
        tracker.activatePinned()
        let u = (cmd["u"] as? NSNumber)?.doubleValue ?? 0.5
        let v = (cmd["v"] as? NSNumber)?.doubleValue ?? 0.5
        let direction = cmd["direction"] as? String ?? "down"
        let lines = (cmd["lines"] as? NSNumber)?.intValue ?? 3
        postScroll(u: u, v: v, direction: direction, lines: lines)
        writeJSON(["id": id, "ok": true])

    case "key_press":
        tracker.activatePinned()
        let key = cmd["key"] as? String ?? ""
        let mods = cmd["modifiers"] as? [String] ?? []
        if let (code, needsShift) = keyCodeAndShift(for: key) {
            var flags = modifierFlags(from: mods)
            if needsShift { flags.insert(.maskShift) }
            postKey(code: code, flags: flags)
            writeJSON(["id": id, "ok": true])
        } else {
            writeJSON(["id": id, "ok": false, "error": "Unsupported key: \(key)"])
        }

    case "type_keys":
        tracker.activatePinned()
        let text = cmd["text"] as? String ?? ""
        var buffer = ""
        for ch in text {
            let s = String(ch)
            if let (code, needsShift) = keyCodeAndShift(for: s) {
                if !buffer.isEmpty {
                    postUnicodeChunks(buffer)
                    buffer = ""
                }
                postKey(code: code, flags: needsShift ? .maskShift : [])
                usleep(25_000)
            } else {
                buffer.append(ch)
            }
        }
        if !buffer.isEmpty {
            postUnicodeChunks(buffer)
        }
        writeJSON(["id": id, "ok": true])

    default:
        writeJSON(["id": id, "ok": false, "error": "Unknown action: \(action)"])
    }
}
