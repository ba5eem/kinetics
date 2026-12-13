import Foundation

// P08-M05 (D-049): a heart-rate strap through the Bluetooth SIG Heart Rate Service, relayed by the iPhone.
// Everything here is plain Swift, so it is tested on Linux; the app's Core Bluetooth adapter only moves bytes
// and events in and carries out the commands that come back.

/// Assigned numbers (16-bit UUIDs, as Core Bluetooth prints them) used by the strap support.
public enum GATT {
    public static let heartRateService = "180D"
    public static let heartRateMeasurement = "2A37"
    public static let bodySensorLocation = "2A38"
    public static let batteryService = "180F"
    public static let batteryLevel = "2A19"
    public static let deviceInformationService = "180A"
    public static let manufacturerName = "2A29"
    public static let modelNumber = "2A24"

    /// The services the app looks for on a strap, in this order of importance.
    public static let services = [heartRateService, batteryService, deviceInformationService]
}

// MARK: - Measurement format

/// One Heart Rate Measurement notification (characteristic 0x2A37), decoded.
public struct HeartRateMeasurement: Equatable, Sendable {
    public enum Contact: String, Equatable, Sendable {
        /// The strap does not report skin contact (flags bit 2 clear).
        case notSupported
        /// Supported and reported as not in contact: the value is not a heart rate.
        case notDetected
        case detected
    }

    /// Beats per minute, exactly as sent (a strap may send 0 while it has no contact).
    public var bpm: Int
    public var contact: Contact
    /// Cumulative energy expended, kJ, when the strap sends it.
    public var energyExpendedKJ: Int?
    /// Beat-to-beat (RR) intervals in seconds (sent in 1/1024 s). Empty when the strap sends none.
    public var rrIntervals: [Double]

    public init(bpm: Int, contact: Contact, energyExpendedKJ: Int? = nil, rrIntervals: [Double] = []) {
        self.bpm = bpm; self.contact = contact; self.energyExpendedKJ = energyExpendedKJ; self.rrIntervals = rrIntervals
    }

    public enum ParseError: Error, Equatable, Sendable { case empty, truncated }

    /// Decodes the characteristic's bytes (little-endian). Flags: bit 0 the value format (0 UInt8, 1 UInt16),
    /// bits 1–2 sensor contact (bit 2 supported, bit 1 detected), bit 3 energy expended present (UInt16),
    /// bit 4 RR intervals present (UInt16 each, to the end). Reserved bits are ignored.
    public static func parse(_ bytes: [UInt8]) -> Result<HeartRateMeasurement, ParseError> {
        guard let flags = bytes.first else { return .failure(.empty) }
        var i = 1
        func u16() -> Int? {
            guard i + 1 < bytes.count else { return nil }
            defer { i += 2 }
            return Int(bytes[i]) | Int(bytes[i + 1]) << 8
        }
        let bpm: Int
        if flags & 0x01 != 0 {
            guard let v = u16() else { return .failure(.truncated) }
            bpm = v
        } else {
            guard i < bytes.count else { return .failure(.truncated) }
            bpm = Int(bytes[i]); i += 1
        }
        let contact: Contact = flags & 0x04 == 0 ? .notSupported : (flags & 0x02 != 0 ? .detected : .notDetected)
        var energy: Int?
        if flags & 0x08 != 0 {
            guard let v = u16() else { return .failure(.truncated) }
            energy = v
        }
        var rr: [Double] = []
        if flags & 0x10 != 0 {
            while let v = u16() { rr.append(Double(v) / 1024) }
            // A trailing odd byte is not an interval; it is ignored.
        }
        return .success(HeartRateMeasurement(bpm: bpm, contact: contact, energyExpendedKJ: energy, rrIntervals: rr))
    }

    /// The heart rate to record, or nil: not a reading when contact is reported missing, or outside the range the
    /// server accepts (20–260 bpm, which also excludes the 0 some straps send without contact).
    public var usableBPM: Int? {
        guard contact != .notDetected, (20...260).contains(bpm) else { return nil }
        return bpm
    }
}

/// Body Sensor Location (0x2A38).
public enum BodySensorLocation: UInt8, Equatable, Sendable {
    case other = 0, chest, wrist, finger, hand, earLobe, foot

    public static func parse(_ bytes: [UInt8]) -> BodySensorLocation? { bytes.first.flatMap(Self.init(rawValue:)) }

    public var words: String {
        switch self {
        case .other: "other"
        case .chest: "chest"
        case .wrist: "wrist"
        case .finger: "finger"
        case .hand: "hand"
        case .earLobe: "ear lobe"
        case .foot: "foot"
        }
    }
}

/// Battery Level (0x2A19): a percentage 0–100, returned as 0–1. Anything else is unknown (nil), never 0.
public enum BatteryLevel {
    public static func parse(_ bytes: [UInt8]) -> Double? {
        guard bytes.count == 1, bytes[0] <= 100 else { return nil }
        return Double(bytes[0]) / 100
    }
}

// MARK: - The strap's state and rules

/// The strap's connection and readings with explicit time. Events from Core Bluetooth (or the simulated strap)
/// go in; commands for the adapter come out. The adapter never decides anything itself.
public struct HeartRateStrap: Sendable {
    public struct Config: Equatable, Sendable {
        /// A reading older than this is not attached to samples (straps notify about once a second).
        public var staleAfter: TimeInterval = 3
        /// A strap not heard from while searching for this long leaves the list.
        public var forgetDiscoveredAfter: TimeInterval = 15
        /// After a failed connection attempt, wait this long (doubling, up to `maxRetry`) before trying again.
        public var firstRetry: TimeInterval = 2
        public var maxRetry: TimeInterval = 30
        /// The Simulator's strap: readings are labelled `simulated.hrs`, and only synthetic sessions record them.
        public var simulated = false
        public init() {}
    }

    /// The phone's Bluetooth, as `CBManager.state` and `.authorization` report it.
    public enum Radio: String, Equatable, Sendable { case unknown, unauthorized, poweredOff, unsupported, poweredOn }

    public enum Phase: Equatable, Sendable {
        /// No strap chosen and not searching.
        case off
        case searching
        case connecting
        /// Connected; `ready` once the Heart Rate Measurement notifications are on.
        case connected(ready: Bool)
        /// The chosen strap went out of range or was switched off: trying again until it is back or forgotten.
        case reconnecting
        /// Bluetooth is off, not allowed, or not available on this phone.
        case unavailable(Radio)
    }

    /// What the chosen strap offers, learned from its services, characteristics and first notifications.
    public struct Capabilities: Equatable, Sendable {
        public var heartRate = false
        public var bodyLocation = false
        public var battery = false
        public var batteryNotifies = false
        /// Known after the first measurement.
        public var contactSensing: Bool?
        public var energyExpended: Bool?
        public var rrIntervals: Bool?
        public var manufacturer: String?
        public var model: String?
        public init() {}
    }

    public struct Characteristic: Equatable, Sendable {
        public var uuid: String
        public var canNotify: Bool
        public var canRead: Bool
        public init(_ uuid: String, notify: Bool = false, read: Bool = false) {
            self.uuid = uuid.uppercased(); self.canNotify = notify; self.canRead = read
        }
    }

    public enum Command: Equatable, Sendable {
        /// Scan for peripherals advertising the Heart Rate Service (the only way scanning works in the background).
        case startScan
        case stopScan
        /// Core Bluetooth's connect: it does not time out, so it also waits for a strap to come back into range.
        case connect(String)
        case disconnect(String)
        /// Discover `GATT.services` and their characteristics, then report them with `.characteristics`.
        case discover(String)
        case subscribe(String)
        case read(String)
    }

    public enum Event: Equatable, Sendable {
        case radio(Radio)
        case discovered(id: String, name: String?, rssi: Int?)
        case connected(id: String)
        case failedToConnect(id: String)
        case characteristics([Characteristic])
        case value(characteristic: String, bytes: [UInt8])
        case disconnected(id: String)
    }

    public struct Discovered: Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String?
        public var rssi: Int?
        public var lastSeen: Date
    }

    public let config: Config
    public private(set) var radio: Radio = .unknown
    public private(set) var phase: Phase = .off
    /// The strap the person chose (kept by the app between launches), with its name.
    public private(set) var chosen: (id: String, name: String?)?
    public private(set) var capabilities = Capabilities()
    public private(set) var nearby: [Discovered] = []
    public private(set) var last: HeartRateMeasurement?
    public private(set) var lastAt: Date?
    public private(set) var battery: Double?
    public private(set) var bodyLocation: BodySensorLocation?
    /// Notifications that could not be decoded, and times the strap was lost.
    public private(set) var malformed = 0
    public private(set) var reconnects = 0
    private var retryAt: Date?
    private var retryWait: TimeInterval
    private var searching = false
    /// Not in a session: the remembered strap is kept but not connected (no Bluetooth link outside a session).
    public private(set) var paused: Bool

    public init(config: Config = Config(), remembered: (id: String, name: String?)? = nil, paused: Bool = false) {
        self.config = config
        self.paused = paused
        self.retryWait = config.firstRetry
        self.chosen = remembered
    }

    /// Readings attached to samples carry this as `source.hr`.
    public var source: String { config.simulated ? "simulated.hrs" : "ble.hrs" }

    public var chosenID: String? { chosen?.id }
    public var chosenName: String? { chosen?.name }

    // MARK: Person

    /// Look for straps nearby (the list in the strap screen).
    public mutating func search(now: Date) -> [Command] {
        searching = true
        nearby.removeAll()
        guard radio == .poweredOn else { return [] }
        if chosen == nil { phase = .searching }
        return [.startScan]
    }

    public mutating func stopSearching() -> [Command] {
        guard searching else { return [] }
        searching = false
        nearby.removeAll()
        if phase == .searching { phase = .off }
        return [.stopScan]
    }

    /// The person chose a strap from the list (or the app restored the remembered one).
    public mutating func choose(id: String, name: String?, now: Date) -> [Command] {
        var commands: [Command] = []
        if let old = chosen?.id, old != id { commands.append(.disconnect(old)) }
        if searching { searching = false; nearby.removeAll(); commands.append(.stopScan) }
        chosen = (id, name)
        paused = false
        capabilities = Capabilities()
        last = nil; lastAt = nil; battery = nil; bodyLocation = nil
        retryWait = config.firstRetry; retryAt = nil
        guard radio == .poweredOn else { return commands }
        phase = .connecting
        commands.append(.connect(id))
        return commands
    }

    /// The person no longer uses the strap: disconnect and forget it. Heart rate is not recorded after this.
    public mutating func forget() -> [Command] {
        guard let id = chosen?.id else { return [] }
        chosen = nil
        capabilities = Capabilities()
        last = nil; lastAt = nil; battery = nil; bodyLocation = nil
        retryAt = nil
        phase = radio == .poweredOn ? .off : .unavailable(radio)
        return [.disconnect(id)]
    }

    /// Outside a session: disconnect, but remember the strap for the next one.
    public mutating func pause() -> [Command] {
        guard !paused else { return [] }
        paused = true
        last = nil; lastAt = nil; retryAt = nil
        if radio == .poweredOn || phase != .unavailable(radio) { phase = .off }
        return chosen.map { [.disconnect($0.id)] } ?? []
    }

    /// A session started (joined or recording): connect the remembered strap.
    public mutating func resume() -> [Command] {
        guard paused else { return [] }
        paused = false
        guard let id = chosen?.id, radio == .poweredOn else { return [] }
        phase = .connecting
        return [.connect(id)]
    }

    // MARK: Events

    public mutating func handle(_ event: Event, now: Date) -> [Command] {
        switch event {
        case .radio(let r):
            radio = r
            guard r == .poweredOn else {
                // Core Bluetooth drops every connection when the radio goes; nothing to cancel.
                phase = .unavailable(r)
                last = nil; lastAt = nil
                return []
            }
            var commands: [Command] = []
            if searching { commands.append(.startScan) }
            if let id = chosen?.id, !paused {
                phase = .connecting
                commands.append(.connect(id))
            } else {
                phase = searching ? .searching : .off
            }
            return commands
        case .discovered(let id, let name, let rssi):
            guard searching else { return [] }
            if let i = nearby.firstIndex(where: { $0.id == id }) {
                nearby[i].rssi = rssi ?? nearby[i].rssi
                nearby[i].name = name ?? nearby[i].name
                nearby[i].lastSeen = now
            } else {
                nearby.append(Discovered(id: id, name: name, rssi: rssi, lastSeen: now))
            }
            sortNearby()
            return []
        case .connected(let id):
            guard id == chosen?.id, !paused else { return [.disconnect(id)] }
            phase = .connected(ready: false)
            retryWait = config.firstRetry; retryAt = nil
            return [.discover(id)]
        case .failedToConnect(let id):
            guard id == chosen?.id, !paused else { return [] }
            phase = .reconnecting
            retryAt = now.addingTimeInterval(retryWait)
            retryWait = min(config.maxRetry, retryWait * 2)
            return []
        case .characteristics(let list):
            guard case .connected = phase else { return [] }
            var commands: [Command] = []
            for c in list {
                switch c.uuid {
                case GATT.heartRateMeasurement where c.canNotify:
                    capabilities.heartRate = true
                    commands.append(.subscribe(c.uuid))
                case GATT.bodySensorLocation where c.canRead:
                    capabilities.bodyLocation = true
                    commands.append(.read(c.uuid))
                case GATT.batteryLevel:
                    capabilities.battery = c.canRead || c.canNotify
                    capabilities.batteryNotifies = c.canNotify
                    if c.canRead { commands.append(.read(c.uuid)) }
                    if c.canNotify { commands.append(.subscribe(c.uuid)) }
                case GATT.manufacturerName where c.canRead, GATT.modelNumber where c.canRead:
                    commands.append(.read(c.uuid))
                default: break
                }
            }
            if capabilities.heartRate { phase = .connected(ready: true) }
            return commands
        case .value(let uuid, let bytes):
            switch uuid.uppercased() {
            case GATT.heartRateMeasurement:
                switch HeartRateMeasurement.parse(bytes) {
                case .success(let m):
                    last = m; lastAt = now
                    capabilities.contactSensing = m.contact != .notSupported
                    capabilities.energyExpended = (capabilities.energyExpended ?? false) || m.energyExpendedKJ != nil
                    capabilities.rrIntervals = (capabilities.rrIntervals ?? false) || !m.rrIntervals.isEmpty
                case .failure:
                    malformed += 1
                }
            case GATT.batteryLevel: battery = BatteryLevel.parse(bytes)
            case GATT.bodySensorLocation: bodyLocation = BodySensorLocation.parse(bytes)
            case GATT.manufacturerName: capabilities.manufacturer = Self.text(bytes)
            case GATT.modelNumber: capabilities.model = Self.text(bytes)
            default: break
            }
            return []
        case .disconnected(let id):
            guard id == chosen?.id, !paused else { return [] }
            last = nil; lastAt = nil
            guard radio == .poweredOn else { phase = .unavailable(radio); return [] }
            reconnects += 1
            phase = .reconnecting
            // A pending connect does not time out: it completes when the strap is back in range.
            return [.connect(id)]
        }
    }

    /// Call about once a second: retries a failed connection and drops straps no longer heard while searching.
    public mutating func tick(now: Date) -> [Command] {
        let forgetAfter = config.forgetDiscoveredAfter
        nearby.removeAll { now.timeIntervalSince($0.lastSeen) > forgetAfter }
        if let at = retryAt, now >= at, let id = chosen?.id, phase == .reconnecting, radio == .poweredOn {
            retryAt = nil
            return [.connect(id)]
        }
        return []
    }

    // MARK: Reading

    /// The heart rate to attach to a sample taken now, with its source, or nil (no strap, not connected,
    /// stale, no contact, or out of range). Unknown is never 0.
    public func reading(now: Date) -> (bpm: Double, source: String)? {
        guard case .connected = phase, let m = last, let at = lastAt,
              now.timeIntervalSince(at) <= config.staleAfter, now >= at.addingTimeInterval(-1),
              let bpm = m.usableBPM else { return nil }
        return (Double(bpm), source)
    }

    private mutating func sortNearby() {
        nearby.sort { ($0.rssi ?? -999, $0.id) > ($1.rssi ?? -999, $1.id) }
    }

    private static func text(_ bytes: [UInt8]) -> String? {
        let s = String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines.union(.controlCharacters))
        return s.isEmpty ? nil : String(s.prefix(40))
    }
}

// MARK: - Words on screen

public enum StrapText {
    /// The strap's state in one line, for the status row and VoiceOver.
    public static func status(_ s: HeartRateStrap, now: Date) -> String {
        switch s.phase {
        case .unavailable(let r):
            switch r {
            case .unauthorized: return "Bluetooth not allowed for Kinetics (Settings)"
            case .poweredOff: return "Bluetooth is off"
            case .unsupported: return "This phone has no Bluetooth LE"
            case .unknown, .poweredOn: return "Bluetooth starting"
            }
        case .off: return s.chosen == nil ? "No strap" : (s.paused ? "Connects when you join a session" : "Not connected")
        case .searching: return "Searching for straps"
        case .connecting: return "Connecting"
        case .reconnecting: return "Strap lost · reconnecting"
        case .connected(let ready):
            guard ready else { return "Connected · checking the strap" }
            if !s.capabilities.heartRate { return "This device has no heart-rate service" }
            guard let m = s.last, let at = s.lastAt else { return "Connected · waiting for a reading" }
            if now.timeIntervalSince(at) > s.config.staleAfter { return "No reading for \(Int(now.timeIntervalSince(at))) s" }
            if m.contact == .notDetected { return "No skin contact · moisten the strap" }
            guard let bpm = m.usableBPM else { return "Reading out of range" }
            return "\(bpm) bpm"
        }
    }

    /// Details under the status: location, battery, maker.
    public static func details(_ s: HeartRateStrap) -> String {
        var parts: [String] = []
        if let l = s.bodyLocation { parts.append(l.words) }
        if let b = s.battery { parts.append("battery \(Int((b * 100).rounded())) %") }
        else if s.capabilities.battery { parts.append("battery unknown") }
        if let m = s.capabilities.manufacturer { parts.append(s.capabilities.model.map { "\(m) \($0)" } ?? m) }
        if s.config.simulated { parts.append("simulated (synthetic)") }
        return parts.joined(separator: " · ")
    }

    /// The name shown for a strap that does not advertise one.
    public static func name(_ name: String?) -> String {
        let n = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return n.isEmpty ? "Unnamed heart-rate sensor" : n
    }
}

// MARK: - The Simulator's strap

/// A strap for the iOS Simulator, which has no Bluetooth: it produces Heart Rate Measurement bytes in the
/// standard format, so the same decoding and rules run as with a real strap. Its readings are labelled
/// `simulated.hrs` and are recorded only into synthetic sessions (the Simulator records only into those).
public struct SimulatedStrap: Sendable {
    public static let id = "simulated-strap"
    public static let name = "Simulated strap (synthetic)"

    public var start: Date
    public init(start: Date) { self.start = start }

    /// A smooth synthetic curve between about 95 and 155 bpm, with contact and RR intervals.
    public func measurement(at t: Date) -> [UInt8] {
        let s = t.timeIntervalSince(start)
        let bpm = Int((125 + 30 * sin(s / 40)).rounded())
        let rr = Int((60.0 / Double(bpm) * 1024).rounded())
        return [0x16, UInt8(bpm), UInt8(rr & 0xFF), UInt8(rr >> 8)] // UInt8 value, contact detected, RR present
    }

    public static let battery: [UInt8] = [80]
    public static let bodyLocation: [UInt8] = [BodySensorLocation.chest.rawValue]
    public static let characteristics: [HeartRateStrap.Characteristic] = [
        .init(GATT.heartRateMeasurement, notify: true), .init(GATT.bodySensorLocation, read: true),
        .init(GATT.batteryLevel, notify: true, read: true),
    ]
}
