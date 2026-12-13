import CoreBluetooth
import Foundation
import KineticsCore

/// Moves Bluetooth events into `HeartRateStrap` and carries out its commands (P08-M05, D-049). Decides nothing.
protocol StrapRadio: AnyObject {
    var onEvent: ((HeartRateStrap.Event) -> Void)? { get set }
    /// Creates the Bluetooth manager (this is what shows the system's Bluetooth prompt the first time).
    func start()
    func perform(_ command: HeartRateStrap.Command)
}

/// Core Bluetooth as a central for the Heart Rate, Battery and Device Information services. Callbacks arrive on
/// the main queue. State restoration is on, so iOS can relaunch the app for a strap event after it ended the app
/// (not after the person force-quits it) [docs/ios/bluetooth-research.md A1, A6].
final class CoreBluetoothStrapRadio: NSObject, StrapRadio, CBCentralManagerDelegate, CBPeripheralDelegate {
    var onEvent: ((HeartRateStrap.Event) -> Void)?
    private var central: CBCentralManager?
    private var peripherals: [String: CBPeripheral] = [:]
    /// Services whose characteristics are still being discovered, per peripheral.
    private var pendingServices: [String: Int] = [:]
    private var found: [String: [HeartRateStrap.Characteristic]] = [:]

    static let services = GATT.services.map { CBUUID(string: $0) }
    static let restoreIdentifier = "org.cyclebyte.kinetics.athlete.strap"

    func start() {
        guard central == nil else { return }
        central = CBCentralManager(delegate: self, queue: nil, options: [
            CBCentralManagerOptionShowPowerAlertKey: false,
            CBCentralManagerOptionRestoreIdentifierKey: Self.restoreIdentifier,
        ])
    }

    func perform(_ command: HeartRateStrap.Command) {
        guard let central else { return }
        switch command {
        case .startScan:
            central.scanForPeripherals(withServices: [CBUUID(string: GATT.heartRateService)], options: nil)
        case .stopScan:
            central.stopScan()
        case .connect(let id):
            guard let p = peripheral(id) else { emit(.failedToConnect(id: id)); return }
            central.connect(p, options: nil)
        case .disconnect(let id):
            if let p = peripherals[id] { central.cancelPeripheralConnection(p) }
        case .discover(let id):
            found[id] = []
            peripherals[id]?.discoverServices(Self.services)
        case .subscribe(let uuid):
            if let c = characteristic(uuid) { c.service?.peripheral?.setNotifyValue(true, for: c) }
        case .read(let uuid):
            if let c = characteristic(uuid) { c.service?.peripheral?.readValue(for: c) }
        }
    }

    private func peripheral(_ id: String) -> CBPeripheral? {
        if let p = peripherals[id] { return p }
        guard let uuid = UUID(uuidString: id), let p = central?.retrievePeripherals(withIdentifiers: [uuid]).first else { return nil }
        p.delegate = self
        peripherals[id] = p
        return p
    }

    private func characteristic(_ uuid: String) -> CBCharacteristic? {
        let target = CBUUID(string: uuid)
        for p in peripherals.values where p.state == .connected {
            for s in p.services ?? [] {
                if let c = s.characteristics?.first(where: { $0.uuid == target }) { return c }
            }
        }
        return nil
    }

    private func emit(_ event: HeartRateStrap.Event) { onEvent?(event) }

    nonisolated static func radio(_ c: CBCentralManager) -> HeartRateStrap.Radio {
        if CBManager.authorization == .denied || CBManager.authorization == .restricted { return .unauthorized }
        switch c.state {
        case .poweredOn: return .poweredOn
        case .poweredOff: return .poweredOff
        case .unauthorized: return .unauthorized
        case .unsupported: return .unsupported
        default: return .unknown
        }
    }

    // MARK: CBCentralManagerDelegate (main queue)

    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let radio = Self.radio(central)
        MainActor.assumeIsolated { emit(.radio(radio)) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        let restored = (dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral]) ?? []
        nonisolated(unsafe) let list = restored
        MainActor.assumeIsolated {
            for p in list {
                p.delegate = self
                peripherals[p.identifier.uuidString] = p
            }
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                                    advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? peripheral.name
        let rssi = RSSI.intValue == 127 ? nil : RSSI.intValue // 127: not available
        nonisolated(unsafe) let p = peripheral
        MainActor.assumeIsolated {
            let id = p.identifier.uuidString
            if peripherals[id] == nil { p.delegate = self; peripherals[id] = p }
            emit(.discovered(id: id, name: name, rssi: rssi))
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        let id = peripheral.identifier.uuidString
        MainActor.assumeIsolated { emit(.connected(id: id)) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier.uuidString
        MainActor.assumeIsolated { emit(.failedToConnect(id: id)) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier.uuidString
        MainActor.assumeIsolated { emit(.disconnected(id: id)) }
    }

    // MARK: CBPeripheralDelegate (main queue)

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        nonisolated(unsafe) let p = peripheral
        MainActor.assumeIsolated {
            let services = p.services ?? []
            pendingServices[p.identifier.uuidString] = services.count
            if services.isEmpty { emit(.characteristics([])) }
            for s in services { p.discoverCharacteristics(nil, for: s) }
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let id = peripheral.identifier.uuidString
        let list = (service.characteristics ?? []).map {
            HeartRateStrap.Characteristic($0.uuid.uuidString,
                                          notify: $0.properties.contains(.notify) || $0.properties.contains(.indicate),
                                          read: $0.properties.contains(.read))
        }
        MainActor.assumeIsolated {
            found[id, default: []] += list
            pendingServices[id, default: 1] -= 1
            if pendingServices[id] == 0 { emit(.characteristics(found[id] ?? [])) }
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard error == nil, let data = characteristic.value else { return }
        let uuid = characteristic.uuid.uuidString
        let bytes = [UInt8](data)
        MainActor.assumeIsolated { emit(.value(characteristic: uuid, bytes: bytes)) }
    }
}

/// The iOS Simulator has no Bluetooth [A9]. This stands in for one strap nearby: the same events and the same
/// standard bytes, from `SimulatedStrap`, labelled synthetic. `KINETICS_SIM_STRAP_DROP_AFTER` (seconds, set by the
/// UI test) makes it go out of range once, for 4 seconds, after that long connected.
final class SimulatedStrapRadio: StrapRadio {
    var onEvent: ((HeartRateStrap.Event) -> Void)?
    private var timer: Timer?
    private var connected = false
    private var subscribed = false
    private var dropped = false
    private var connectedAt: Date?
    private var outOfRangeUntil: Date?
    private let strap = SimulatedStrap(start: Date())
    private let dropAfter = ProcessInfo.processInfo.environment["KINETICS_SIM_STRAP_DROP_AFTER"].flatMap(TimeInterval.init)

    func start() {
        guard timer == nil else { return }
        after(0.3) { self.onEvent?(.radio(.poweredOn)) }
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.second() }
        }
    }

    func perform(_ command: HeartRateStrap.Command) {
        switch command {
        case .startScan:
            after(0.5) { self.onEvent?(.discovered(id: SimulatedStrap.id, name: SimulatedStrap.name, rssi: -55)) }
        case .stopScan: break
        case .connect(let id):
            guard id == SimulatedStrap.id else { after(0.2) { self.onEvent?(.failedToConnect(id: id)) }; return }
            // Like Core Bluetooth, a connect waits until the strap is in range.
            pendingConnect = true
        case .disconnect:
            pendingConnect = false
            if connected { connected = false; subscribed = false; after(0.1) { self.onEvent?(.disconnected(id: SimulatedStrap.id)) } }
        case .discover:
            after(0.3) { self.onEvent?(.characteristics(SimulatedStrap.characteristics)) }
        case .subscribe(let uuid):
            if uuid == GATT.heartRateMeasurement { subscribed = true }
        case .read(let uuid):
            let bytes: [UInt8]? = switch uuid {
            case GATT.batteryLevel: SimulatedStrap.battery
            case GATT.bodySensorLocation: SimulatedStrap.bodyLocation
            default: nil
            }
            if let bytes { after(0.2) { self.onEvent?(.value(characteristic: uuid, bytes: bytes)) } }
        }
    }

    private var pendingConnect = false

    private func second() {
        let now = Date()
        if let until = outOfRangeUntil, now < until { return }
        outOfRangeUntil = nil
        if pendingConnect && !connected {
            pendingConnect = false
            connected = true
            connectedAt = now
            onEvent?(.connected(id: SimulatedStrap.id))
            return
        }
        guard connected else { return }
        if let d = dropAfter, !dropped, let at = connectedAt, now.timeIntervalSince(at) >= d {
            dropped = true
            connected = false; subscribed = false
            outOfRangeUntil = now.addingTimeInterval(4)
            onEvent?(.disconnected(id: SimulatedStrap.id))
            return
        }
        if subscribed { onEvent?(.value(characteristic: GATT.heartRateMeasurement, bytes: strap.measurement(at: now))) }
    }

    private func after(_ s: TimeInterval, _ work: @escaping @MainActor () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s) { MainActor.assumeIsolated { work() } }
    }
}
