// SPDX-License-Identifier: AGPL-3.0-or-later
import AVFoundation
import UIKit
import WebRTC

/// The whole session: signalling, audio and the talk key. Main queue only.
final class Talk: ObservableObject {
    @Published var joined = false
    @Published private(set) var status = ""
    @Published private(set) var error = ""
    @Published private(set) var channels: [Channel] = []
    @Published private(set) var users: [User] = []
    @Published private(set) var selected: ChannelID?
    @Published private(set) var ready = false
    @Published private(set) var held = false
    @Published private(set) var roundTrip: Int?
    @Published private(set) var events: [String] = []

    let button = TalkButton()

    private static let tail = 0.15 // keep sending briefly so the last word isn't cut
    private static let longestTalk = 120.0 // a jammed button must not block the channel

    private var server: URL?
    private var name = ""
    private var code = ""
    private var me: String?
    private var listen: [ChannelID]?
    private var socket: ServerSocket?
    private var link: AudioLink? // carrying audio
    private var nextLink: AudioLink? // being set up
    private var retry: DispatchWorkItem?
    private var tailWork: DispatchWorkItem?
    private var limitWork: DispatchWorkItem?
    private var pressedAt: Date?
    private var interrupted = false
    private var statsTimer: Timer?
    private let beeper = Beeper()

    init() {
        button.onPress = { [weak self] down in
            guard let self else { return }
            self.log(down ? "Button pressed" : "Button released")
            down ? self.press() : self.release()
        }
        button.log = { [weak self] in self?.log($0) }
        button.startIfSaved()
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] in
            self?.interruption($0)
        }
        NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self, self.joined else { return }
            let route = AVAudioSession.sharedInstance().currentRoute
            self.log("Audio: \(route.inputs.first?.portName ?? "no mic") in, \(route.outputs.first?.portName ?? "nothing") out")
        }
    }

    var mine: User? { users.first { $0.id == me } }
    var onAir: Bool { held && mine?.talk != nil }

    func others(on channel: Channel) -> [User] { users.filter { $0.id != me && $0.listen.contains(channel.id) } }
    func talkers(on channel: Channel) -> [User] { users.filter { $0.id != me && $0.talk == channel.id } }

    // MARK: Joining
    func join(server text: String, name: String, code: String) {
        var address = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !address.contains("://") { address = "https://" + address }
        guard let url = URL(string: address), url.host != nil, ["http", "https"].contains(url.scheme ?? "") else {
            error = "That server address doesn't look right."
            return
        }
        error = ""
        AVAudioSession.sharedInstance().requestRecordPermission { allowed in
            DispatchQueue.main.async {
                guard !self.joined else { return }
                guard allowed else {
                    self.error = "Allow the microphone for OpenComms in Settings, then try again."
                    return
                }
                do { try PhoneAudio.start() } catch {
                    self.error = "The microphone did not start: \(error.localizedDescription)"
                    return
                }
                self.server = url
                self.name = name
                self.code = code
                self.listen = nil
                self.joined = true
                self.interrupted = false
                self.log("Joining \(url.host ?? "")")
                self.connect()
                self.statsTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                    self?.link?.roundTrip { self?.roundTrip = $0 }
                }
            }
        }
    }

    func leave(_ reason: String = "") {
        letGo()
        joined = false
        ready = false
        error = reason
        retry?.cancel()
        statsTimer?.invalidate()
        socket?.close()
        socket = nil
        nextLink?.close()
        nextLink = nil
        link?.close()
        link = nil
        users = []
        roundTrip = nil
        PhoneAudio.stop()
        log(reason.isEmpty ? "Left" : reason)
    }

    private func connect() {
        guard joined, let server else { return }
        retry?.cancel()
        status = "Connecting…"
        let s = ServerSocket(server: server)
        socket = s
        s.onMessage = { [weak self] in self?.receive($0) }
        s.onClose = { [weak self] code in self?.dropped(code) }
        s.open()
        var hello: [String: Any] = ["type": "join", "name": name, "code": code]
        if let listen { hello["listen"] = listen.map(\.json) }
        s.send(hello)
    }

    private func dropped(_ closeCode: Int) {
        guard joined else { return }
        if closeCode == 4003 { return leave("That access code is wrong.") }
        letGo()
        ready = false
        socket?.close()
        socket = nil
        nextLink?.close()
        nextLink = nil
        users = []
        status = "Reconnecting…"
        log("Connection lost (\(closeCode))")
        // The old audio link stays open until a new one connects. Closing it
        // would stop the mic, and iOS won't restart that in the background.
        let work = DispatchWorkItem { [weak self] in self?.connect() }
        retry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }

    private func receive(_ message: ServerMessage) {
        switch message.type {
        case "welcome":
            me = message.id
            channels = message.channels ?? []
            if !channels.contains(where: { $0.id == selected }) { selected = channels.first?.id }
            status = "Connecting audio…"
            openAudio()
        case "answer":
            nextLink?.answer(message.sdp ?? "") { [weak self] error in
                if let error { self?.log("Audio setup failed: \(error.localizedDescription)"); self?.dropped(0) }
            }
        case "state":
            users = message.users ?? []
            listen = mine?.listen ?? listen
            if onAir, let pressedAt {
                log("On air after \(Int(Date().timeIntervalSince(pressedAt) * 1000)) ms")
                self.pressedAt = nil
                beeper.onAir()
            }
        default: break
        }
    }

    private func openAudio() {
        let new = AudioLink()
        nextLink = new
        new.onState = { [weak self, weak new] state in
            guard let self, let new else { return }
            switch state {
            case .connected:
                if self.nextLink === new {
                    self.link?.close()
                    self.link = new
                    self.nextLink = nil
                }
                self.ready = true
                self.status = "Connected"
                self.log("Audio connected")
            case .disconnected where self.link === new:
                self.letGo()
                self.ready = false
                self.status = "Signal lost…"
                self.log("Audio signal lost")
            case .failed where self.link === new || self.nextLink === new:
                self.dropped(0)
            default: break
            }
        }
        new.offer { [weak self, weak new] result in
            guard let self, let new, self.nextLink === new else { return }
            switch result {
            case .success(let sdp): self.socket?.send(["type": "offer", "sdp": sdp])
            case .failure(let error):
                self.log("Audio offer failed: \(error.localizedDescription)")
                self.dropped(0)
            }
        }
    }

    // MARK: Channels
    func choose(_ channel: Channel) {
        guard !held else { return }
        selected = channel.id
        if channel.loop == nil { setListen(channel, true) }
    }

    func setListen(_ channel: Channel, _ on: Bool) {
        socket?.send(["type": "listen", "channel": channel.id.json, "on": on])
    }

    // MARK: Talking
    func press() {
        guard joined, !held else { return }
        guard ready, !interrupted, let selected, let link else {
            log("Talk refused: \(interrupted ? "mic interrupted" : "not connected")")
            beeper.refused()
            return
        }
        held = true
        pressedAt = Date()
        tailWork?.cancel()
        link.mic.isEnabled = true
        socket?.send(["type": "talk", "channel": selected.json])
        let limit = DispatchWorkItem { [weak self] in
            self?.log("Talked for 2 minutes, letting go")
            self?.release()
            self?.beeper.refused()
        }
        limitWork = limit
        DispatchQueue.main.asyncAfter(deadline: .now() + Talk.longestTalk, execute: limit)
    }

    func release() {
        guard held else { return }
        held = false
        pressedAt = nil
        limitWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.stopSending() }
        tailWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + Talk.tail, execute: work)
    }

    /// Release at once, with no tail.
    private func letGo() {
        held = false
        pressedAt = nil
        limitWork?.cancel()
        tailWork?.cancel()
        stopSending()
    }

    private func stopSending() {
        link?.mic.isEnabled = false
        socket?.send(["type": "talk", "channel": NSNull()])
    }

    // MARK: Phone events
    private func interruption(_ note: Notification) {
        guard joined, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt else { return }
        if AVAudioSession.InterruptionType(rawValue: raw) == .began {
            interrupted = true
            letGo()
            status = "Mic interrupted"
            log("Mic interrupted by a call or another app")
        } else {
            resumeMic()
        }
    }

    private func resumeMic() {
        do {
            try PhoneAudio.start()
            interrupted = false
            if ready { status = "Connected" }
            log("Mic back")
        } catch {
            status = "Open the app to get the mic back"
            log("Mic did not restart: \(error.localizedDescription)")
        }
    }

    func cameToFront() {
        guard joined else { return }
        log("App opened")
        if interrupted { resumeMic() }
    }

    func wentToBackground() {
        guard joined else { return }
        log("App in background")
    }

    private static let clock: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        return f
    }()

    func log(_ text: String) {
        events = Array((events + ["\(Talk.clock.string(from: Date())) \(text)"]).suffix(300))
        #if DEBUG
        NSLog("OCLOG %@", text)
        #endif
    }

    /// Lets the GitHub build drive the app in a simulator. Not in release builds.
    func autoJoinForTests() {
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        guard let server = env["OC_TEST_SERVER"], !joined else { return }
        join(server: server, name: "Simulator", code: env["OC_TEST_CODE"] ?? "")
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) {
            if let loop = self.channels.first(where: { $0.loop == "live" }) { self.choose(loop) }
            self.press()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { self.release() }
        #endif
    }
}
