// SPDX-License-Identifier: AGPL-3.0-or-later
// Messages shared with server/media. See server/media/src/server.js.
import Foundation

/// Team channels have number IDs. Loopback channels have text ones.
enum ChannelID: Codable, Hashable {
    case number(Int)
    case text(String)

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let n = try? c.decode(Int.self) { self = .number(n) } else { self = .text(try c.decode(String.self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .number(let n): try c.encode(n)
        case .text(let s): try c.encode(s)
        }
    }

    var json: Any {
        switch self {
        case .number(let n): return n
        case .text(let s): return s
        }
    }
}

struct Channel: Codable, Identifiable {
    let id: ChannelID
    let name: String
    let loop: String?
}

struct User: Codable, Identifiable {
    let id: String
    let name: String
    let listen: [ChannelID]
    let talk: ChannelID?
    let replaying: Bool?
}

struct ServerMessage: Codable {
    let type: String
    let id: String?
    let channels: [Channel]?
    let users: [User]?
    let sdp: String?
}
