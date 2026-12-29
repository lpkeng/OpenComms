// SPDX-License-Identifier: AGPL-3.0-or-later
import SwiftUI

struct JoinView: View {
    @EnvironmentObject var talk: Talk
    @AppStorage("server") private var server = ""
    @AppStorage("name") private var name = ""
    @AppStorage("code") private var code = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("your-nas.your-tailnet.ts.net:8443", text: $server)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: { Text("Server") }
                Section {
                    TextField("Your name", text: $name)
                    TextField("Access code", text: $code)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Section {
                    Button("Join and turn on mic") { talk.join(server: server, name: name, code: code) }
                        .disabled(server.isEmpty || name.isEmpty || code.isEmpty)
                } footer: {
                    if !talk.error.isEmpty { Text(talk.error).foregroundColor(.red) }
                }
            }
            .navigationTitle("OpenComms")
        }
    }
}

struct RoomView: View {
    @EnvironmentObject var talk: Talk
    @EnvironmentObject var button: TalkButton
    @State private var showButton = false
    @State private var showLog = false

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text(talk.status).font(.headline)
                Spacer()
                if let ms = talk.roundTrip, talk.ready {
                    Text("\(ms) ms").foregroundColor(.secondary).monospacedDigit()
                }
                Menu {
                    Button("Talk button") { showButton = true }
                    Button("Event log") { showLog = true }
                    Button("Leave", role: .destructive) { talk.leave() }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title2).frame(width: 44, height: 44)
                }
                .accessibilityLabel("More")
            }
            ScrollView {
                VStack(spacing: 8) { ForEach(talk.channels) { ChannelRow(channel: $0) } }
            }
            if button.saved != nil {
                Text("Talk button: \(button.status)").font(.footnote).foregroundColor(.secondary)
            }
            TalkPad()
        }
        .padding()
        .sheet(isPresented: $showButton) { ButtonSetup() }
        .sheet(isPresented: $showLog) { LogView() }
    }
}

struct ChannelRow: View {
    @EnvironmentObject var talk: Talk
    let channel: Channel

    private var hears: Bool { talk.mine?.listen.contains(channel.id) ?? false }

    private var note: String {
        if channel.loop == "live" { return "Hear yourself as you talk. Use headphones" }
        if channel.loop != nil { return talk.mine?.replaying == true ? "Playing back…" : "Plays back when you let go" }
        let talking = talk.talkers(on: channel).map(\.name)
        if !talking.isEmpty { return talking.joined(separator: ", ") + " talking" }
        let here = talk.others(on: channel).map(\.name)
        return here.isEmpty ? "No one else listening" : here.joined(separator: ", ")
    }

    private var border: Color {
        if !talk.talkers(on: channel).isEmpty && hears { return .green }
        return talk.selected == channel.id ? .blue : .clear
    }

    var body: some View {
        HStack {
            Button { talk.choose(channel) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(channel.name).font(.headline)
                    Text(note).font(.subheadline).foregroundColor(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(talk.selected == channel.id ? .isSelected : [])
            if channel.loop == nil {
                Button(hears ? "Listening" : "Muted") { talk.setListen(channel, !hears) }
                    .foregroundColor(hears ? .primary : .secondary)
                    .frame(minHeight: 44)
            }
        }
        .padding(12)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(border, lineWidth: 2))
    }
}

struct TalkPad: View {
    @EnvironmentObject var talk: Talk
    @GestureState private var touching = false

    private var color: Color {
        if !talk.ready { return Color(.secondarySystemBackground) }
        return talk.onAir ? .red : talk.held ? .orange : .blue
    }

    var body: some View {
        VStack(spacing: 4) {
            Text(talk.onAir ? "On air" : talk.held ? "Opening…" : "Hold to talk").font(.largeTitle.bold())
            Text(talk.channels.first { $0.id == talk.selected }?.name ?? "").font(.title3)
        }
        .foregroundColor(talk.ready ? .white : .secondary)
        .frame(maxWidth: .infinity, minHeight: 220)
        .background(color, in: RoundedRectangle(cornerRadius: 28))
        .contentShape(Rectangle())
        // GestureState resets even when iOS cancels the touch, so it can't stick.
        .gesture(DragGesture(minimumDistance: 0).updating($touching) { _, on, _ in on = true })
        .onChange(of: touching) { $0 ? talk.press() : talk.release() }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { talk.held ? talk.release() : talk.press() }
    }
}

struct ButtonSetup: View {
    @EnvironmentObject var button: TalkButton
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(button.status)
                    if button.saved != nil { Button("Forget this button", role: .destructive) { button.forget() } }
                }
                Section("Buttons nearby") {
                    ForEach(button.found, id: \.identifier) { p in
                        Button(p.name ?? "Talk button") { button.choose(p) }
                    }
                    if button.scanning { HStack { ProgressView(); Text("Searching…").foregroundColor(.secondary) } }
                }
            }
            .navigationTitle("Talk button")
            .toolbar { Button("Done") { dismiss() } }
            .onAppear { button.scan() }
            .onDisappear { button.stopScan() }
        }
    }
}

struct LogView: View {
    @EnvironmentObject var talk: Talk
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(Array(talk.events.enumerated().reversed()), id: \.offset) { Text($0.element).font(.footnote.monospaced()) }
                .navigationTitle("Event log")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Copy") { UIPasteboard.general.string = talk.events.joined(separator: "\n") }
                    }
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
    }
}
