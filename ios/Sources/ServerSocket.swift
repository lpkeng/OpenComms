// SPDX-License-Identifier: AGPL-3.0-or-later
import Foundation

/// One WebSocket to the relay. All callbacks arrive on the main queue, and
/// onClose fires once unless close() was called first.
final class ServerSocket {
    var onMessage: (ServerMessage) -> Void = { _ in }
    var onClose: (Int) -> Void = { _ in }

    private let task: URLSessionWebSocketTask
    private var closed = false
    private var timer: Timer?
    private var lastPong = Date()

    init(server: URL) {
        var parts = URLComponents(url: server, resolvingAgainstBaseURL: false)!
        parts.scheme = server.scheme == "http" ? "ws" : "wss"
        parts.path = "/ws"
        var request = URLRequest(url: parts.url!)
        // The relay checks that connections come from its own address.
        parts.scheme = server.scheme
        parts.path = ""
        request.setValue(parts.string, forHTTPHeaderField: "Origin")
        task = URLSession.shared.webSocketTask(with: request)
    }

    func open() {
        task.resume()
        receive()
        timer = Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { [weak self] _ in self?.ping() }
    }

    func send(_ message: [String: Any]) {
        guard !closed, let data = try? JSONSerialization.data(withJSONObject: message),
              let text = String(data: data, encoding: .utf8) else { return }
        task.send(.string(text)) { _ in }
    }

    func close() {
        closed = true
        timer?.invalidate()
        task.cancel(with: .normalClosure, reason: nil)
    }

    private func fail() {
        guard !closed else { return }
        let code = task.closeCode.rawValue
        close()
        onClose(code)
    }

    private func ping() {
        if Date().timeIntervalSince(lastPong) > 10 { return fail() }
        task.sendPing { [weak self] error in
            DispatchQueue.main.async { if error == nil { self?.lastPong = Date() } }
        }
    }

    private func receive() {
        task.receive { [weak self] result in
            DispatchQueue.main.async {
                guard let self, !self.closed else { return }
                switch result {
                case .failure:
                    self.fail()
                case .success(let message):
                    if case .string(let text) = message,
                       let decoded = try? JSONDecoder().decode(ServerMessage.self, from: Data(text.utf8)) {
                        self.onMessage(decoded)
                    }
                    self.receive()
                }
            }
        }
    }
}
