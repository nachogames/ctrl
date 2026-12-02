// Ctrl's screen companion helper for macOS: the island at the top of the screen,
// and Accessibility lookups that fit Shift's marks to the real controls under them.
// Reads one JSON object per line on stdin and writes one per line on stdout; it
// exits when stdin closes. DynamicNotchKit (MIT, by Kai Azim) is vendored beside it.

import AppKit
import ApplicationServices
import Combine
import SwiftUI

// MARK: - Output

let outputLock = NSLock()

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    outputLock.lock()
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
    outputLock.unlock()
}

// MARK: - Island

struct IslandActivity: Identifiable, Equatable {
    let id: Int
    let text: String
    let done: Bool
}

@MainActor
final class IslandModel: ObservableObject {
    @Published var phase = "idle"
    @Published var heard = ""
    @Published var reply = ""
    @Published var activity: [IslandActivity] = []
    @Published var timing = ""
    @Published var canClear = false
}

let islandAccent = Color(red: 1.0, green: 0.55, blue: 0.24)

func phaseLabel(_ phase: String) -> String {
    switch phase {
    case "listening": return "Listening"
    case "thinking": return "Thinking"
    case "speaking": return "Speaking"
    case "working": return "Working"
    case "waiting": return "Your turn"
    case "done": return "Done"
    default: return ""
    }
}

struct SpeakingBars: View {
    @State private var up = false

    var body: some View {
        HStack(spacing: 2) {
            ForEach(0..<3, id: \.self) { index in
                Capsule()
                    .fill(islandAccent)
                    .frame(width: 3, height: up ? [10, 14, 8][index] : [5, 7, 4][index])
                    .animation(
                        .easeInOut(duration: 0.32).repeatForever().delay(Double(index) * 0.1),
                        value: up
                    )
            }
        }
        .frame(height: 14)
        .onAppear { up = true }
    }
}

struct PhaseGlyph: View {
    let phase: String

    var body: some View {
        switch phase {
        case "listening":
            Image(systemName: "mic.fill").foregroundStyle(islandAccent)
        case "speaking":
            SpeakingBars()
        case "thinking", "working":
            ProgressView().controlSize(.mini).tint(islandAccent)
        case "waiting":
            Image(systemName: "cursorarrow.click").foregroundStyle(islandAccent)
        default:
            Image(systemName: "checkmark").foregroundStyle(.secondary)
        }
    }
}

struct IslandLeading: View {
    @ObservedObject var model: IslandModel

    var body: some View {
        Circle().fill(islandAccent).frame(width: 8, height: 8).padding(.leading, 4)
    }
}

struct IslandTrailing: View {
    @ObservedObject var model: IslandModel

    var body: some View {
        Group {
            if model.canClear && (model.phase == "done" || model.phase == "idle") {
                Image(systemName: "eraser").foregroundStyle(islandAccent)
            } else {
                PhaseGlyph(phase: model.phase)
            }
        }
        .font(.system(size: 11))
        .padding(.trailing, 4)
    }
}

struct IslandExpanded: View {
    @ObservedObject var model: IslandModel
    let onStop: () -> Void
    let onClear: () -> Void

    /** The end of a long reply, the way captions show the newest words. */
    private var caption: String {
        let text = model.reply.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.count > 220 else { return text }
        return "…" + text.suffix(220)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle().fill(islandAccent).frame(width: 7, height: 7)
                Text("Shift").font(.system(size: 12, weight: .semibold))
                Text(phaseLabel(model.phase)).font(.system(size: 12)).foregroundStyle(.secondary)
                PhaseGlyph(phase: model.phase).font(.system(size: 10))
                Spacer(minLength: 12)
                if model.canClear {
                    Button(action: onClear) {
                        Label("Clear", systemImage: "eraser")
                            .font(.system(size: 10, weight: .medium))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(Capsule().fill(Color.white.opacity(0.12)))
                    }
                    .buttonStyle(.plain)
                    .help("Clear the drawing")
                }
                if model.phase != "done" && model.phase != "idle" {
                    Button(action: onStop) {
                        Image(systemName: "stop.fill").font(.system(size: 9))
                            .padding(5)
                            .background(Circle().fill(Color.white.opacity(0.12)))
                    }
                    .buttonStyle(.plain)
                    .help("Stop")
                }
            }
            if !model.heard.isEmpty {
                Text("“\(model.heard)”")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .truncationMode(.head)
            }
            if !caption.isEmpty {
                Text(caption)
                    .font(.system(size: 13))
                    .foregroundStyle(.primary)
                    .lineLimit(4)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(model.activity.suffix(3)) { item in
                HStack(spacing: 6) {
                    if item.done {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                    } else {
                        ProgressView().controlSize(.mini)
                    }
                    Text(item.text).lineLimit(1).truncationMode(.tail)
                }
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
            }
            if !model.timing.isEmpty {
                Text(model.timing)
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(.tertiary)
            }
        }
        .frame(width: 360, alignment: .leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .environment(\.colorScheme, .dark)
    }
}

@MainActor
final class Island {
    let model = IslandModel()
    private var notch: DynamicNotch<IslandExpanded, IslandLeading, IslandTrailing>?
    private var shown = "hidden"
    private var hideTask: Task<Void, Never>?
    /** The pointer is over the island; it opens to show the words and buttons. */
    private var hovered = false
    private var hoverWatch: AnyCancellable?
    private var unhoverTask: Task<Void, Never>?
    /** Expand, compact and hide animate; each waits for the one before. */
    private var transition: Task<Void, Never>?

    private var screen: NSScreen? {
        NSScreen.screens.first(where: { $0.hasNotch }) ?? NSScreen.main
    }

    private func makeNotch() -> DynamicNotch<IslandExpanded, IslandLeading, IslandTrailing> {
        if let notch { return notch }
        let model = self.model
        let created = DynamicNotch(
            hoverBehavior: [.keepVisible, .increaseShadow],
            style: .auto,
            expanded: {
                IslandExpanded(
                    model: model,
                    onStop: { emit(["type": "stop"]) },
                    onClear: { emit(["type": "clear"]) }
                )
            },
            compactLeading: { IslandLeading(model: model) },
            compactTrailing: { IslandTrailing(model: model) }
        )
        created.transitionConfiguration.skipIntermediateHides = true
        hoverWatch = created.$isHovering.removeDuplicates().sink { [weak self] hovering in
            Task { @MainActor in self?.hoverChanged(hovering) }
        }
        notch = created
        return created
    }

    func apply(_ message: [String: Any]) {
        model.phase = message["phase"] as? String ?? "idle"
        model.heard = message["heard"] as? String ?? ""
        model.reply = message["reply"] as? String ?? ""
        model.timing = message["timing"] as? String ?? ""
        model.canClear = message["canClear"] as? Bool ?? false
        let rows = message["activity"] as? [[String: Any]] ?? []
        model.activity = rows.enumerated().map { index, row in
            IslandActivity(
                id: index,
                text: row["text"] as? String ?? "",
                done: row["done"] as? Bool ?? false
            )
        }

        hideTask?.cancel()
        hideTask = nil
        refresh()
        if model.phase == "done" && !model.canClear {
            hideTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(8))
                guard !Task.isCancelled else { return }
                self?.show("hidden")
            }
        }
    }

    /** Small beside the notch while there is something to show; open while hovered. Notchless screens float it open. */
    private func refresh() {
        if model.phase == "idle" && !model.canClear {
            show("hidden")
            return
        }
        let hasNotch = screen?.hasNotch ?? false
        show(!hasNotch || hovered ? "expanded" : "compact")
    }

    private func hoverChanged(_ hovering: Bool) {
        unhoverTask?.cancel()
        if hovering {
            hovered = true
            refresh()
            return
        }
        // A short grace period, so passing between the notch and its open panel does not flicker.
        unhoverTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(350))
            guard let self, !Task.isCancelled else { return }
            self.hovered = false
            if self.shown != "hidden" { self.refresh() }
        }
    }

    private func show(_ target: String) {
        guard target != shown else { return }
        shown = target
        let previous = transition
        let notch = makeNotch()
        let screen = self.screen ?? NSScreen.screens[0]
        transition = Task { @MainActor in
            await previous?.value
            switch target {
            case "expanded": await notch.expand(on: screen)
            case "compact": await notch.compact(on: screen)
            default: await notch.hide()
            }
        }
    }
}

// MARK: - Accessibility

let axQueue = DispatchQueue(label: "ctrl.companion.accessibility")
let systemWide = AXUIElementCreateSystemWide()
var preparedApps = Set<pid_t>()

/** Roles that are a whole page or window, never a control worth circling. */
let containerRoles: Set<String> = [
    "AXApplication", "AXWindow", "AXWebArea", "AXScrollArea", "AXSplitGroup", "AXLayoutArea",
    "AXBrowser", "AXSheet", "AXDrawer",
]

/** Roles a person clicks, preferred when naming what was clicked. */
let actionableRoles: Set<String> = [
    "AXButton", "AXLink", "AXMenuItem", "AXMenuBarItem", "AXCheckBox", "AXRadioButton",
    "AXPopUpButton", "AXMenuButton", "AXTab", "AXTextField", "AXTextArea", "AXComboBox",
    "AXSearchField", "AXDisclosureTriangle", "AXCell", "AXRow", "AXSlider", "AXIncrementor",
    "AXSwitch", "AXToggle", "AXImage",
]

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func frame(of element: AXUIElement) -> CGRect? {
    guard
        let position = attribute(element, kAXPositionAttribute),
        let size = attribute(element, kAXSizeAttribute),
        CFGetTypeID(position) == AXValueGetTypeID(),
        CFGetTypeID(size) == AXValueGetTypeID()
    else { return nil }
    var origin = CGPoint.zero
    var extent = CGSize.zero
    AXValueGetValue(position as! AXValue, .cgPoint, &origin)
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
    guard extent.width >= 4, extent.height >= 4 else { return nil }
    return CGRect(origin: origin, size: extent)
}

func role(of element: AXUIElement) -> String {
    attribute(element, kAXRoleAttribute) as? String ?? ""
}

func label(of element: AXUIElement) -> String {
    for name in [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXHelpAttribute] {
        if let text = attribute(element, name) as? String {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return String(trimmed.prefix(80)) }
        }
    }
    if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
        for child in children.prefix(4) {
            let text = label(of: child)
            if !text.isEmpty { return text }
        }
    }
    return ""
}

func friendlyRole(_ role: String) -> String {
    switch role {
    case "AXButton", "AXMenuButton", "AXPopUpButton": return "button"
    case "AXLink": return "link"
    case "AXMenuItem", "AXMenuBarItem": return "menu item"
    case "AXCheckBox", "AXSwitch", "AXToggle": return "checkbox"
    case "AXRadioButton", "AXTab": return "tab"
    case "AXTextField", "AXTextArea", "AXSearchField", "AXComboBox": return "text field"
    case "AXImage": return "image"
    case "AXCell", "AXRow": return "row"
    case "AXStaticText": return "text"
    default: return "element"
    }
}

/** The element under a point and its ancestors, innermost first. */
func lineage(at point: CGPoint) -> [AXUIElement] {
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(systemWide, Float(point.x), Float(point.y), &hit) == .success,
          var element = hit
    else { return [] }
    var chain = [element]
    for _ in 0..<8 {
        guard let parent = attribute(element, kAXParentAttribute) else { break }
        let next = parent as! AXUIElement
        if containerRoles.contains(role(of: next)) { break }
        chain.append(next)
        element = next
    }
    return chain
}

/** Chromium and Electron apps build their accessibility tree only once a client asks for it. */
func prepare(at point: CGPoint) {
    var pids: [pid_t] = []
    if let front = NSWorkspace.shared.frontmostApplication?.processIdentifier { pids.append(front) }
    var hit: AXUIElement?
    if AXUIElementCopyElementAtPosition(systemWide, Float(point.x), Float(point.y), &hit) == .success,
       let hit {
        var pid: pid_t = 0
        if AXUIElementGetPid(hit, &pid) == .success { pids.append(pid) }
    }
    for pid in pids where !preparedApps.contains(pid) {
        preparedApps.insert(pid)
        AXUIElementSetAttributeValue(
            AXUIElementCreateApplication(pid),
            "AXManualAccessibility" as CFString,
            kCFBooleanTrue
        )
    }
}

/**
 * The control a mark most likely means: among the element under the mark's center
 * and its ancestors, the one whose size is closest to the mark's, if any is close.
 */
func snap(_ box: CGRect) -> CGRect? {
    let center = CGPoint(x: box.midX, y: box.midY)
    let area = max(box.width * box.height, 1)
    var best: (rect: CGRect, score: CGFloat)?
    for element in lineage(at: center) {
        guard let rect = frame(of: element), rect.contains(center) else { continue }
        let ratio = (rect.width * rect.height) / area
        guard ratio >= 0.12, ratio <= 6 else { continue }
        let score = abs(log(ratio))
        if best == nil || score < best!.score { best = (rect, score) }
    }
    return best?.rect
}

func describe(at point: CGPoint) -> [String: Any]? {
    let chain = lineage(at: point)
    guard let first = chain.first else { return nil }
    let element = chain.prefix(6).first(where: { actionableRoles.contains(role(of: $0)) }) ?? first
    var result: [String: Any] = [
        "role": friendlyRole(role(of: element)),
        "label": label(of: element),
    ]
    if let rect = frame(of: element) {
        result["frame"] = ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
    }
    return result
}

func trusted(prompt: Bool) -> Bool {
    let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
    return AXIsProcessTrustedWithOptions(options)
}

// MARK: - Voice

/**
 * Speaks with the Mac's system voice (Accessibility → Spoken Content), which can be a
 * Siri voice that apps cannot pick by name. Sentences play in order; each reports its
 * start, every word as it is said, and its end.
 */
final class Speaker: NSObject, NSSpeechSynthesizerDelegate {
    private let synthesizer = NSSpeechSynthesizer(voice: nil)
    private var queue: [(key: String, text: String)] = []
    private var current: String?

    override init() {
        super.init()
        synthesizer?.delegate = self
    }

    var available: Bool { synthesizer != nil }

    func speak(key: String, text: String) -> Bool {
        guard synthesizer != nil else { return false }
        queue.append((key, text))
        if current == nil { next() }
        return true
    }

    func hush() {
        let pending = queue
        queue = []
        for item in pending { emit(["type": "speech", "id": item.key, "phase": "end"]) }
        synthesizer?.stopSpeaking()
    }

    private func next() {
        guard let synthesizer, !queue.isEmpty else {
            current = nil
            return
        }
        let item = queue.removeFirst()
        current = item.key
        emit(["type": "speech", "id": item.key, "phase": "start"])
        if !synthesizer.startSpeaking(item.text) { finishCurrent() }
    }

    private func finishCurrent() {
        if let key = current { emit(["type": "speech", "id": key, "phase": "end"]) }
        current = nil
        next()
    }

    func speechSynthesizer(_ sender: NSSpeechSynthesizer, willSpeakWord characterRange: NSRange, of string: String) {
        guard let key = current else { return }
        emit(["type": "speech", "id": key, "phase": "word", "end": characterRange.location + characterRange.length])
    }

    func speechSynthesizer(_ sender: NSSpeechSynthesizer, didFinishSpeaking finishedSpeaking: Bool) {
        finishCurrent()
    }
}

// MARK: - Input

func number(_ value: Any?) -> CGFloat? {
    (value as? NSNumber).map { CGFloat(truncating: $0) }
}

func rect(_ value: Any?) -> CGRect? {
    guard let box = value as? [String: Any],
          let x = number(box["x"]), let y = number(box["y"]),
          let width = number(box["width"]), let height = number(box["height"])
    else { return nil }
    return CGRect(x: x, y: y, width: width, height: height)
}

@MainActor
func handle(_ message: [String: Any], island: Island, speaker: Speaker) {
    let id = message["id"] ?? NSNull()
    switch message["type"] as? String {
    case "voice":
        emit(["type": "voice", "id": id, "name": speaker.available ? "System voice" : NSNull()])
    case "speak":
        let key = message["key"] as? String ?? ""
        let text = message["text"] as? String ?? ""
        if !speaker.speak(key: key, text: text) {
            emit(["type": "speech", "id": key, "phase": "end"])
        }
    case "hush":
        speaker.hush()
    case "island":
        island.apply(message)
    case "prepare":
        let point = CGPoint(x: number(message["x"]) ?? 0, y: number(message["y"]) ?? 0)
        axQueue.async {
            let allowed = trusted(prompt: true)
            emit(["type": "trust", "trusted": allowed])
            if allowed { prepare(at: point) }
        }
    case "snap":
        let boxes = (message["boxes"] as? [Any] ?? []).map(rect)
        axQueue.async {
            let allowed = trusted(prompt: false)
            let snapped: [Any] = boxes.map { box in
                guard allowed, let box, let found = snap(box) else { return NSNull() }
                return ["x": found.minX, "y": found.minY, "width": found.width, "height": found.height]
            }
            emit(["type": "snapped", "id": id, "boxes": snapped])
        }
    case "describe":
        let point = CGPoint(x: number(message["x"]) ?? 0, y: number(message["y"]) ?? 0)
        axQueue.async {
            let found = trusted(prompt: false) ? describe(at: point) : nil
            emit(["type": "described", "id": id, "element": found ?? NSNull()])
        }
    default:
        break
    }
}

// MARK: - Main

AXUIElementSetMessagingTimeout(systemWide, 0.3)
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let island = MainActor.assumeIsolated { Island() }
let speaker = Speaker()
var buffered = Data()

FileHandle.standardInput.readabilityHandler = { input in
    let chunk = input.availableData
    if chunk.isEmpty {
        exit(0)
    }
    buffered.append(chunk)
    while let newline = buffered.firstIndex(of: 0x0A) {
        let line = buffered.subdata(in: buffered.startIndex..<newline)
        buffered.removeSubrange(buffered.startIndex...newline)
        guard let message = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] else { continue }
        DispatchQueue.main.async {
            MainActor.assumeIsolated { handle(message, island: island, speaker: speaker) }
        }
    }
}

emit(["type": "ready"])
app.run()
