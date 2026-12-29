// SPDX-License-Identifier: AGPL-3.0-or-later
import AVFoundation
import WebRTC

/// The audio connection to the relay: our mic out, three talkers in.
final class AudioLink: NSObject, RTCPeerConnectionDelegate {
    static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory()
    }()

    var onState: (RTCPeerConnectionState) -> Void = { _ in }
    let mic: RTCAudioTrack
    private var pc: RTCPeerConnection!

    override init() {
        mic = AudioLink.factory.audioTrack(with: AudioLink.factory.audioSource(with: nil), trackId: "mic")
        mic.isEnabled = false
        super.init()
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        config.bundlePolicy = .maxBundle
        config.continualGatheringPolicy = .gatherContinually // survive Wi-Fi to 5G
        pc = AudioLink.factory.peerConnection(with: config, constraints: AudioLink.noConstraints, delegate: self)

        let out = RTCRtpTransceiverInit()
        out.direction = .sendOnly
        let encoding = RTCRtpEncodingParameters()
        encoding.maxBitrateBps = 24000
        out.sendEncodings = [encoding]
        pc.addTransceiver(with: mic, init: out)
        for _ in 0..<3 {
            let input = RTCRtpTransceiverInit()
            input.direction = .recvOnly
            pc.addTransceiver(of: .audio, init: input)
        }
    }

    private static let noConstraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)

    func offer(_ done: @escaping (Result<String, Error>) -> Void) {
        pc.offer(for: AudioLink.noConstraints) { [weak self] sdp, error in
            guard let self, let sdp else {
                return DispatchQueue.main.async { done(.failure(error ?? CancellationError())) }
            }
            self.pc.setLocalDescription(sdp) { error in
                DispatchQueue.main.async { done(error.map { .failure($0) } ?? .success(sdp.sdp)) }
            }
        }
    }

    func answer(_ sdp: String, _ done: @escaping (Error?) -> Void) {
        pc.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: sdp)) { error in
            DispatchQueue.main.async { done(error) }
        }
    }

    func roundTrip(_ done: @escaping (Int?) -> Void) {
        pc.statistics { report in
            let pair = report.statistics.values.first {
                $0.type == "candidate-pair" && ($0.values["nominated"] as? NSNumber)?.boolValue == true
            }
            let seconds = (pair?.values["currentRoundTripTime"] as? NSNumber)?.doubleValue
            DispatchQueue.main.async { done(seconds.map { Int(($0 * 1000).rounded()) }) }
        }
    }

    func close() {
        onState = { _ in }
        mic.isEnabled = false
        pc.close()
    }

    // MARK: RTCPeerConnectionDelegate
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        DispatchQueue.main.async { self.onState(newState) }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}
}

/// Keeps the phone's audio session active for as long as we're joined. iOS
/// won't let an app start the mic from the background, so it must never stop.
enum PhoneAudio {
    static func start() throws {
        let config = RTCAudioSessionConfiguration.webRTC()
        config.category = AVAudioSession.Category.playAndRecord.rawValue
        config.mode = AVAudioSession.Mode.voiceChat.rawValue
        config.categoryOptions = [.allowBluetooth, .defaultToSpeaker, .mixWithOthers]
        RTCAudioSessionConfiguration.setWebRTC(config)
        let session = RTCAudioSession.sharedInstance()
        session.lockForConfiguration()
        defer { session.unlockForConfiguration() }
        try session.setConfiguration(config, active: true)
    }

    static func stop() {
        let session = RTCAudioSession.sharedInstance()
        session.lockForConfiguration()
        defer { session.unlockForConfiguration() }
        try? session.setActive(false)
    }
}

/// Short beeps, so you know what happened with the phone in your pocket.
final class Beeper {
    private let good = Beeper.tone(880, 0.07)
    private let bad = Beeper.tone(220, 0.35)

    func onAir() { play(good) }
    func refused() { play(bad) }

    private func play(_ player: AVAudioPlayer?) {
        player?.currentTime = 0
        player?.play()
    }

    private static func tone(_ frequency: Double, _ seconds: Double) -> AVAudioPlayer? {
        let rate = 16000
        let count = Int(Double(rate) * seconds)
        var data = Data()
        func put<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
        data.append(contentsOf: Array("RIFF".utf8)); put(UInt32(36 + count * 2))
        data.append(contentsOf: Array("WAVEfmt ".utf8)); put(UInt32(16)); put(UInt16(1)); put(UInt16(1))
        put(UInt32(rate)); put(UInt32(rate * 2)); put(UInt16(2)); put(UInt16(16))
        data.append(contentsOf: Array("data".utf8)); put(UInt32(count * 2))
        for i in 0..<count {
            let fade = min(1, Double(min(i, count - i)) / 100)
            put(Int16(6000 * fade * sin(2 * .pi * frequency * Double(i) / Double(rate))))
        }
        let player = try? AVAudioPlayer(data: data)
        player?.prepareToPlay()
        return player
    }
}
