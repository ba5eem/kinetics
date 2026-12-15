import CoreBluetooth
import Foundation
import KineticsCore

/// Moves Bluetooth events into `HeartRateStrap` and carries out its commands (P08-M05, D-049). Decides nothing.
protocol StrapRadio: AnyObject {
    var onEvent: ((HeartRateStrap.Event) -> Void)? { get set }
    /// Creates the Bluetooth manager (this is what shows the system's Bluetooth prompt the first time).
    func start()
    func perform(_ command: HeartRateStrap.Command)
    /// Releases every peripheral object and its discovery bookkeeping except these (#250).
    func retainOnly(_ ids: Set<String>)
}

/// Core Bluetooth as a central for the Heart Rate, Battery and Device Information services. Callbacks arrive on
/// the main queue. State restoration is on, so iOS can relaunch the app for a strap event after it ended the app
/// (not after the person force-quits it) [docs/ios/bluetooth-research.md A1, A6].
final class CoreBluetoothStrapRadio: NSObject, StrapRadio, CBCentralManagerDelegate, CBPeripheralDelegate {
    var onEvent: ((HeartRateStrap.Event) -> Void)?
    private var central: CBCentralManager?
    /// Bounded to what the rules still need (`HeartRateStrap.peripheralsInUse`, #250).
    private var peripherals = PeripheralCache<CBPeripheral>()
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
            pendingServices[id] = nil
            guard let p = peripherals[id], p.state == .connected else { return }
            p.discoverServices(Self.services)
        case .subscribe(let id, let service, let uuid):
            if let c = characteristic(id, service, uuid), let p = c.service?.peripheral {
                p.setNotifyValue(true, for: c)
            } else {
                // Not found on this connection: reported as a refused subscription, never skipped silently (#244).
                later { $0.emit(.notifying(id: id, service: service, characteristic: uuid, on: false)) }
            }
        case .read(let id, let service, let uuid):
            if let c = characteristic(id, service, uuid), let p = c.service?.peripheral {
                p.readValue(for: c)
            } else {
                later { $0.emit(.readFailed(id: id, service: service, characteristic: uuid)) } // unknown, not old (#245)
            }
        }
    }

    /// Reports an event after the current command, on the main queue (never re-entering the rules mid-command).
    private func later(_ work: @escaping @MainActor (CoreBluetoothStrapRadio) -> Void) {
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                work(self)
            }
        }
    }

    private func peripheral(_ id: String) -> CBPeripheral? {
        if let p = peripherals[id] { return p }
        // Released earlier (#250), or never seen in this process: Core Bluetooth retrieves it by identifier.
        guard let uuid = UUID(uuidString: id), let p = central?.retrievePeripherals(withIdentifiers: [uuid]).first else { return nil }
        p.delegate = self
        peripherals.keep(p, id: id)
        return p
    }

    func retainOnly(_ ids: Set<String>) {
        for id in peripherals.objects.keys where !ids.contains(id) { peripherals[id]?.delegate = nil }
        for id in peripherals.retainOnly(ids) {
            found[id] = nil
            pendingServices[id] = nil
        }
        // Bookkeeping for peripherals no longer cached (released before an answer arrived).
        for id in Array(found.keys) where peripherals[id] == nil { found[id] = nil }
        for id in Array(pendingServices.keys) where peripherals[id] == nil { pendingServices[id] = nil }
    }

    /// The characteristic of exactly this service on exactly this connected peripheral (#239): never another
    /// peripheral that happens to expose the same UUID.
    private func characteristic(_ id: String, _ service: String, _ uuid: String) -> CBCharacteristic? {
        guard let p = peripherals[id], p.state == .connected else { return nil }
        let s = (p.services ?? []).first { $0.uuid == CBUUID(string: service) }
        return s?.characteristics?.first { $0.uuid == CBUUID(string: uuid) }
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

    /// iOS relaunched the app and hands back its peripherals and scan (#241). They are reported to the rules,
    /// which cancel what no session allows and adopt the chosen strap's existing connection once the radio is on.
    nonisolated func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        let restored = (dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral]) ?? []
        let scanning = dict[CBCentralManagerRestoredStateScanServicesKey] != nil
        let links = restored.map { p -> HeartRateStrap.RestoredLink in
            let state: HeartRateStrap.RestoredLink.State
            switch p.state {
            case .connected: state = .connected
            case .connecting: state = .connecting
            default: state = .disconnected
            }
            return HeartRateStrap.RestoredLink(id: p.identifier.uuidString, state: state)
        }
        nonisolated(unsafe) let list = restored
        MainActor.assumeIsolated {
            for p in list {
                p.delegate = self
                peripherals.keep(p, id: p.identifier.uuidString)
            }
            emit(.restored(links, scanning: scanning))
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                                    advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? peripheral.name
        let rssi = RSSI.intValue == 127 ? nil : RSSI.intValue // 127: not available
        nonisolated(unsafe) let p = peripheral
        MainActor.assumeIsolated {
            let id = p.identifier.uuidString
            if peripherals[id] == nil { p.delegate = self; peripherals.keep(p, id: id) }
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
        MainActor.assumeIsolated {
            // That connection's discovery is over; a new connection discovers again (#250).
            found[id] = nil
            pendingServices[id] = nil
            emit(.disconnected(id: id))
        }
    }

    // MARK: CBPeripheralDelegate (main queue)

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        nonisolated(unsafe) let p = peripheral
        let failed = error != nil
        MainActor.assumeIsolated {
            let id = p.identifier.uuidString
            if failed {
                // Propagated, never ignored (#243): the rules retry a bounded number of times, then show it.
                pendingServices[id] = nil
                emit(.discoveryFailed(id: id, service: nil))
                return
            }
            let services = p.services ?? []
            pendingServices[id] = services.count
            if services.isEmpty { emit(.characteristics(id: id, [])) }
            for s in services { p.discoverCharacteristics(nil, for: s) }
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let id = peripheral.identifier.uuidString
        let serviceID = service.uuid.uuidString
        let failed = error != nil
        let list = failed ? [] : (service.characteristics ?? []).map {
            HeartRateStrap.Characteristic($0.uuid.uuidString, service: serviceID,
                                          notify: $0.properties.contains(.notify) || $0.properties.contains(.indicate),
                                          read: $0.properties.contains(.read))
        }
        MainActor.assumeIsolated {
            guard let pending = pendingServices[id] else { return } // not from the current discovery
            if failed && serviceID.uppercased() == GATT.heartRateService {
                // The mandatory service could not be read: this discovery failed (#243). Later answers of it are
                // ignored; the rules ask for a new discovery.
                pendingServices[id] = nil
                emit(.discoveryFailed(id: id, service: serviceID))
                return
            }
            if failed { log.notice("strap: optional service \(serviceID, privacy: .public) not discovered") }
            found[id, default: []] += list
            pendingServices[id] = pending - 1
            if pending - 1 == 0 { pendingServices[id] = nil; emit(.characteristics(id: id, found[id] ?? [])) }
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic,
                                error: Error?) {
        let id = peripheral.identifier.uuidString
        let service = characteristic.service?.uuid.uuidString ?? ""
        let uuid = characteristic.uuid.uuidString
        let on = error == nil && characteristic.isNotifying
        MainActor.assumeIsolated { emit(.notifying(id: id, service: service, characteristic: uuid, on: on)) }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        let id = peripheral.identifier.uuidString
        let service = characteristic.service?.uuid.uuidString ?? ""
        let uuid = characteristic.uuid.uuidString
        guard error == nil, let data = characteristic.value else {
            // A failed read is reported, so an old value is never shown as current (#245).
            MainActor.assumeIsolated { emit(.readFailed(id: id, service: service, characteristic: uuid)) }
            return
        }
        let bytes = [UInt8](data)
        MainActor.assumeIsolated { emit(.value(id: id, service: service, characteristic: uuid, bytes: bytes)) }
    }
}

/// The iOS Simulator has no Bluetooth [A9]. This stands in for one strap that stays nearby: the same events and
/// the same standard bytes, from `SimulatedStrap`, labelled synthetic. Like Core Bluetooth without duplicates, each
/// scan reports it once, and a stopped scan reports nothing (#246); it ticks only while a connection is pending or
/// up (#251). Simulator-only switches: `KINETICS_SIM_STRAP_DROP_AFTER` (seconds, set by the UI test) makes it go
/// out of range once, for 4 seconds, after that long connected; `KINETICS_SIM_BLUETOOTH` = `off` or `denied`
/// reports Bluetooth switched off or not allowed, so the screens' words for those states can be checked (#247).
final class SimulatedStrapRadio: StrapRadio {
    var onEvent: ((HeartRateStrap.Event) -> Void)?
    private var started = false
    private var timer: Timer?
    private var connected = false
    private var subscribed = false
    private var dropped = false
    private var connectedAt: Date?
    private var outOfRangeUntil: Date?
    private var pendingConnect = false
    /// Increases with every scan start and stop: a discovery scheduled for an earlier scan is dropped.
    private var scanGeneration = 0
    private var scanning = false
    private let strap = SimulatedStrap(start: Date())
    private let environment = ProcessInfo.processInfo.environment
    private var dropAfter: TimeInterval? { environment["KINETICS_SIM_STRAP_DROP_AFTER"].flatMap(TimeInterval.init) }

    func start() {
        guard !started else { return }
        started = true
        let radio: HeartRateStrap.Radio = switch environment["KINETICS_SIM_BLUETOOTH"] ?? "" {
        case "off": .poweredOff
        case "denied": .unauthorized
        default: .poweredOn
        }
        after(0.3) { self.onEvent?(.radio(radio)) }
    }

    func perform(_ command: HeartRateStrap.Command) {
        switch command {
        case .startScan:
            scanGeneration += 1
            scanning = true
            let generation = scanGeneration
            after(0.5) {
                guard self.scanning, self.scanGeneration == generation else { return } // stopped or restarted meanwhile
                self.onEvent?(.discovered(id: SimulatedStrap.id, name: SimulatedStrap.name, rssi: -55))
            }
        case .stopScan:
            scanGeneration += 1
            scanning = false
        case .connect(let id):
            guard id == SimulatedStrap.id else { after(0.2) { self.onEvent?(.failedToConnect(id: id)) }; return }
            // Like Core Bluetooth, a connect waits until the strap is in range.
            pendingConnect = true
        case .disconnect:
            pendingConnect = false
            if connected { connected = false; subscribed = false; after(0.1) { self.onEvent?(.disconnected(id: SimulatedStrap.id)) } }
        case .discover(let id):
            guard id == SimulatedStrap.id else { return }
            after(0.3) { self.onEvent?(.characteristics(id: id, SimulatedStrap.characteristics)) }
        case .subscribe(let id, let service, let uuid):
            guard id == SimulatedStrap.id, connected else { return }
            if uuid == GATT.heartRateMeasurement {
                subscribed = true
                after(0.1) { self.onEvent?(.notifying(id: id, service: service, characteristic: uuid, on: true)) }
            }
        case .read(let id, let service, let uuid):
            guard id == SimulatedStrap.id else { return }
            let bytes: [UInt8]? = switch uuid {
            case GATT.batteryLevel: SimulatedStrap.battery
            case GATT.bodySensorLocation: SimulatedStrap.bodyLocation
            default: nil
            }
            if let bytes { after(0.2) { self.onEvent?(.value(id: id, service: service, characteristic: uuid, bytes: bytes)) } }
        }
        updateTimer()
    }

    /// Nothing is cached for the simulated strap.
    func retainOnly(_ ids: Set<String>) {}

    /// The one-second timer runs only while a connection is pending, up, or out of range (#251).
    private func updateTimer() {
        if pendingConnect || connected || outOfRangeUntil != nil {
            guard timer == nil else { return }
            timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.second() }
            }
        } else if let t = timer {
            t.invalidate()
            timer = nil
        }
    }

    private func second() {
        defer { updateTimer() }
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
        if subscribed {
            onEvent?(.value(id: SimulatedStrap.id, service: GATT.heartRateService, characteristic: GATT.heartRateMeasurement,
                            bytes: strap.measurement(at: now)))
        }
    }

    private func after(_ s: TimeInterval, _ work: @escaping @MainActor () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s) { MainActor.assumeIsolated { work() } }
    }
}
