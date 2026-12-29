// SPDX-License-Identifier: AGPL-3.0-or-later
import CoreBluetooth

/// The Bluetooth talk button. It has one characteristic that notifies a single
/// byte: 1 pressed, 0 released. See firmware/ptt-button.
final class TalkButton: NSObject, ObservableObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    static let service = CBUUID(string: "7B1A0001-5C0D-4E0B-9C1E-0C0A4F50454E")
    static let state = CBUUID(string: "7B1A0002-5C0D-4E0B-9C1E-0C0A4F50454E")

    @Published private(set) var status = "No button set up"
    @Published private(set) var found: [CBPeripheral] = []
    @Published private(set) var scanning = false
    @Published private(set) var saved = UUID(uuidString: UserDefaults.standard.string(forKey: "button") ?? "")

    var onPress: (Bool) -> Void = { _ in }
    var log: (String) -> Void = { _ in }

    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?

    /// Bluetooth starts only when it's needed, so the permission question makes sense.
    func start() {
        guard central == nil else { return }
        central = CBCentralManager(delegate: self, queue: .main)
    }

    func startIfSaved() { if saved != nil { start() } }

    func scan() {
        found = []
        scanning = true
        start()
        if central?.state == .poweredOn { central?.scanForPeripherals(withServices: [TalkButton.service]) }
    }

    func stopScan() {
        scanning = false
        if central?.state == .poweredOn { central?.stopScan() }
    }

    func choose(_ p: CBPeripheral) {
        stopScan()
        forget()
        saved = p.identifier
        UserDefaults.standard.set(p.identifier.uuidString, forKey: "button")
        connect(p)
    }

    func forget() {
        let old = peripheral
        peripheral = nil
        saved = nil
        UserDefaults.standard.removeObject(forKey: "button")
        status = "No button set up"
        onPress(false)
        if let old { central?.cancelPeripheralConnection(old) }
    }

    private func connect(_ p: CBPeripheral) {
        peripheral = p
        p.delegate = self
        status = "Looking for your button…"
        central?.connect(p) // waits as long as it takes, also in the background
    }

    // MARK: CBCentralManagerDelegate
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            if scanning { central.scanForPeripherals(withServices: [TalkButton.service]) }
            if let saved, let p = central.retrievePeripherals(withIdentifiers: [saved]).first { connect(p) }
        case .unauthorized:
            status = "Allow Bluetooth for OpenComms in Settings"
            onPress(false)
        default:
            status = "Bluetooth is off"
            onPress(false)
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover p: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        if !found.contains(where: { $0.identifier == p.identifier }) { found.append(p) }
    }

    func centralManager(_ central: CBCentralManager, didConnect p: CBPeripheral) {
        p.discoverServices([TalkButton.service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
        if p === peripheral { connect(p) }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
        guard p === peripheral else { return }
        log("Button disconnected")
        onPress(false)
        connect(p)
    }

    // MARK: CBPeripheralDelegate
    func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        for s in p.services ?? [] where s.uuid == TalkButton.service {
            p.discoverCharacteristics([TalkButton.state], for: s)
        }
    }

    func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for c in service.characteristics ?? [] where c.uuid == TalkButton.state { p.setNotifyValue(true, for: c) }
    }

    func peripheral(_ p: CBPeripheral, didUpdateNotificationStateFor c: CBCharacteristic, error: Error?) {
        guard p === peripheral, c.isNotifying else { return }
        status = "Connected"
        log("Button connected")
    }

    func peripheral(_ p: CBPeripheral, didUpdateValueFor c: CBCharacteristic, error: Error?) {
        guard p === peripheral, let byte = c.value?.first else { return }
        onPress(byte == 1)
    }
}
