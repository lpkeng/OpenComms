// SPDX-License-Identifier: AGPL-3.0-or-later
import SwiftUI

@main
struct OpenCommsApp: App {
    @StateObject private var talk = Talk()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Group {
                if talk.joined { RoomView() } else { JoinView() }
            }
            .environmentObject(talk)
            .environmentObject(talk.button)
            .preferredColorScheme(.dark)
            .onChange(of: phase) { phase in
                if phase == .active { talk.cameToFront() }
                if phase == .background { talk.wentToBackground() }
            }
            .onAppear { talk.autoJoinForTests() }
        }
    }
}
