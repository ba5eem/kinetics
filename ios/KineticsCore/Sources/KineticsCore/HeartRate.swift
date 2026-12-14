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

    /// The service a characteristic used here belongs to, or nil.
    public static func service(of characteristic: String) -> String? {
        switch characteristic.uppercased() {
        case heartRateMeasurement, bodySensorLocation: heartRateService
        case batteryLevel: batteryService
        case manufacturerName, modelNumber: deviceInformationService
        default: nil
        }
    }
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
            // RR present means at least one complete interval (#252): a packet without one is truncated.
            guard let first = u16() else { return .failure(.truncated) }
            rr.append(Double(first) / 1024)
            while let v = u16() { rr.append(Double(v) / 1024) }
            // Policy kept from D-049: a trailing odd byte after complete intervals is not an interval; it is
            // ignored (padding), and the measurement stands.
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
///
/// Scope (#239): every event and command names its peripheral, and characteristics also their service, so a
/// late callback from another strap, or from an earlier connection of the same one, can never change the chosen
/// strap's capabilities, details, readiness or heart rate. Heart rate is accepted only from the chosen strap's
/// 180D/2A37 after Core Bluetooth confirmed that subscription on the current connection.
///
/// Session boundary (#240, D-049): Bluetooth is used only while `resume()` says a session allows it; `pause()`
/// stops a scan, clears the nearby list, cancels retries and disconnects, and a choice or discovery that arrives
/// while paused starts nothing. Restoration (#241): links and a scan that iOS restored are reported with
/// `.restored` and reconciled once both the radio and the session are known: unwanted links and scans are
/// cancelled, the chosen strap's existing connection is adopted (rediscovered, not connected again).
public struct HeartRateStrap: Sendable {
    public struct Config: Equatable, Sendable {
        /// A reading older than this is not attached to samples (straps notify about once a second).
        public var staleAfter: TimeInterval = 3
        /// A strap not heard from while searching for this long leaves the list.
        public var forgetDiscoveredAfter: TimeInterval = 15
        /// While searching, the scan is restarted this often (#246). Core Bluetooth reports a peripheral once per
        /// scan by default (and coalesces advertisements, more so in the background), so without a restart a strap
        /// that stays nearby would expire from the list after `forgetDiscoveredAfter`. Several restarts fit in one
        /// expiry interval, so an in-range strap is reported again well before it would leave the list; a strap
        /// that is really gone is not, and leaves it. Driven by `tick` only (about once a second, foreground), never
        /// by discovery events, so coalesced or repeated advertisements cannot start a scan loop.
        public var scanRefreshInterval: TimeInterval = 5
        /// A strap that was disconnected (forgotten, replaced, or not allowed outside a session) stays in
        /// `peripheralsInUse` until Core Bluetooth reports the disconnection, or at most this long (#250).
        public var releaseDisconnectedAfter: TimeInterval = 10
        /// After a failed connection attempt, wait this long (doubling, up to `maxRetry`) before trying again.
        public var firstRetry: TimeInterval = 2
        public var maxRetry: TimeInterval = 30
        /// A heart rate observed this long after a position was measured is not attached to it (#242): a delayed
        /// position never takes a later effort. The same tolerance the live check had (one notification interval).
        public var maxAfterFix: TimeInterval = 1
        /// How long discovery, or the confirmation of the heart-rate subscription, may take before it counts as
        /// failed (#243, #244).
        public var setupTimeout: TimeInterval = 10
        /// Automatic attempts for each setup step on one connection (the first included), spaced by `firstRetry`
        /// doubling; after that the failure is shown with a retry the person can tap (never a tight loop).
        public var maxSetupAttempts = 3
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
        /// Connected; `ready` once the check is over (`check`): the Heart Rate Measurement subscription is
        /// confirmed on this connection, the device turned out not to offer heart rate, or setup failed for good.
        case connected(ready: Bool)
        /// The chosen strap went out of range or was switched off: trying again until it is back or forgotten.
        case reconnecting
        /// Bluetooth is off, not allowed, or not available on this phone.
        case unavailable(Radio)
    }

    /// Why a connected device cannot give heart rate (#243).
    public enum Unsupported: String, Equatable, Sendable {
        /// No Heart Rate Measurement characteristic (no 180D service, or only other services such as battery).
        case noHeartRateService
        /// Heart Rate Measurement exists but cannot notify (read-only): continuous heart rate is not available.
        case heartRateNotNotifiable
    }

    /// Why setup failed on this connection (#243, #244).
    public enum SetupFailure: String, Equatable, Sendable {
        /// Service or characteristic discovery reported an error, or never answered.
        case discovery
        /// The strap refused the heart-rate subscription, or its characteristic could not be found.
        case subscription
        /// The subscription was asked for but never confirmed.
        case noConfirmation
        /// The confirmed subscription was turned off while connected.
        case lost
    }

    /// The check of the current connection, step by step (#243, #244). `.none` without a connection.
    public enum LinkCheck: Equatable, Sendable {
        case none
        /// Services and characteristics are being discovered.
        case discovering
        /// Heart Rate Measurement found; waiting for Core Bluetooth to confirm the subscription.
        case subscribing
        /// Heart rate is subscribed and confirmed on this connection.
        case ready
        case unsupported(Unsupported)
        /// Setup failed after the automatic attempts; `retryCheck` tries again.
        case failed(SetupFailure)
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
        /// The service the characteristic belongs to (16-bit UUID, upper case).
        public var service: String
        public var uuid: String
        public var canNotify: Bool
        public var canRead: Bool
        /// `service` defaults to the service the Bluetooth SIG assigns this characteristic to.
        public init(_ uuid: String, service: String? = nil, notify: Bool = false, read: Bool = false) {
            self.uuid = uuid.uppercased()
            self.service = (service ?? GATT.service(of: uuid) ?? "").uppercased()
            self.canNotify = notify; self.canRead = read
        }
    }

    public enum Command: Equatable, Sendable {
        /// Scan for peripherals advertising the Heart Rate Service (the only way scanning works in the background).
        case startScan
        case stopScan
        /// Core Bluetooth's connect: it does not time out, so it also waits for a strap to come back into range.
        case connect(String)
        /// Cancel a connection, or a pending connection attempt.
        case disconnect(String)
        /// Discover `GATT.services` and their characteristics on this peripheral, then report `.characteristics`.
        case discover(String)
        /// Turn notifications on for this characteristic of this service on this peripheral only.
        case subscribe(peripheral: String, service: String, characteristic: String)
        case read(peripheral: String, service: String, characteristic: String)
    }

    /// A peripheral iOS handed back when it relaunched the app (Core Bluetooth state restoration).
    public struct RestoredLink: Equatable, Sendable {
        public enum State: String, Equatable, Sendable { case connected, connecting, disconnected }
        public var id: String
        public var state: State
        public init(id: String, state: State) { self.id = id; self.state = state }
    }

    public enum Event: Equatable, Sendable {
        case radio(Radio)
        /// State restoration (`willRestoreState`): the peripherals iOS kept and whether a scan was running. Comes
        /// before the radio is powered on; nothing can be cancelled until then.
        case restored([RestoredLink], scanning: Bool)
        case discovered(id: String, name: String?, rssi: Int?)
        case connected(id: String)
        case failedToConnect(id: String)
        /// The characteristics found on `id` after `.discover(id)`.
        case characteristics(id: String, [Characteristic])
        /// Core Bluetooth confirmed (or turned off) notifications for a characteristic.
        case notifying(id: String, service: String, characteristic: String, on: Bool)
        case value(id: String, service: String, characteristic: String, bytes: [UInt8])
        /// Discovery reported an error: for the whole peripheral (`service` nil) or for one service (#243).
        case discoveryFailed(id: String, service: String?)
        /// A read of this characteristic failed: its value is unknown now (#245).
        case readFailed(id: String, service: String, characteristic: String)
        case disconnected(id: String)
    }

    public struct Discovered: Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String?
        public var rssi: Int?
        public var lastSeen: Date
    }

    /// What the strap screen can say about searching (#247): derived from the actual scan, not from an empty list.
    public enum SearchState: Equatable, Sendable {
        /// A scan is running.
        case scanning
        /// A search was asked for and starts when Bluetooth is on (its state is not known yet, or it is off).
        case waitingForBluetooth(Radio)
        /// No session allows Bluetooth now: nothing is searched for.
        case notInSession
        /// Not searching.
        case idle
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
    /// Events ignored because they came from another peripheral, service or connection (#239).
    public private(set) var ignored = 0
    private var retryAt: Date?
    private var retryWait: TimeInterval
    private var searching = false
    /// When the running scan is next restarted (#246); nil: at the next tick.
    private var nextScanRefresh: Date?
    /// The app returned to the foreground at this time while searching (#246): a strap heard before is kept until
    /// the restarted scan has had `forgetDiscoveredAfter` to report it again, so the list does not empty at once
    /// after a background period in which no scan results could arrive.
    private var searchResumedAt: Date?
    /// Peripherals disconnected on purpose, until Core Bluetooth confirms it or `releaseDisconnectedAfter` passes
    /// (the time is set at the next tick when it is not known) (#250).
    private var disconnecting: [String: Date?] = [:]
    /// Not in a session: the remembered strap is kept but not connected (no Bluetooth link outside a session).
    public private(set) var paused: Bool
    /// Whether the app has said yet if a session allows Bluetooth (`pause`/`resume`). Restored links wait for it.
    private var sessionKnown: Bool
    /// The current connection asked for discovery and has not reported its characteristics yet.
    private var awaitingCharacteristics = false
    /// The current connection's discovery was answered (later answers are duplicates).
    private var discovered = false
    /// Heart Rate Measurement notifications are confirmed on the current connection.
    private var hrNotifying = false
    /// What iOS restored, waiting for the radio and the session (#241).
    private var restoredLinks: [RestoredLink] = []
    private var restoredScan = false
    /// The check of the current connection (#243, #244).
    public private(set) var check: LinkCheck = .none
    /// Attempts of the current setup step on this connection (1 = the first).
    public private(set) var setupAttempt = 0
    /// The current step counts as failed if not answered by then (set at the next tick when the time is unknown).
    private var setupDeadline: Date?
    /// The current step is tried again at this time (after a failure, while attempts remain).
    private var setupRetryAt: Date?
    /// The Heart Rate Measurement characteristic found on this connection (to subscribe again).
    private var hrTarget: (service: String, characteristic: String)?
    /// Recent heart rates of this connection, by the time they were received, to match a position's time (#242).
    public private(set) var history = HeartRateHistory()
    /// The current setup attempts recover a subscription that was confirmed and then lost.
    private var recoveringLoss = false

    public init(config: Config = Config(), remembered: (id: String, name: String?)? = nil, paused: Bool = false,
                sessionKnown: Bool = true) {
        self.config = config
        self.paused = paused
        self.sessionKnown = sessionKnown
        self.retryWait = config.firstRetry
        self.chosen = remembered
    }

    /// Readings attached to samples carry this as `source.hr`.
    public var source: String { config.simulated ? "simulated.hrs" : "ble.hrs" }

    public var chosenID: String? { chosen?.id }
    public var chosenName: String? { chosen?.name }

    // MARK: Person

    /// Look for straps nearby (the list in the strap screen). Not outside a session (#240).
    public mutating func search(now: Date) -> [Command] {
        guard !paused else { return [] }
        searching = true
        nearby.removeAll()
        searchResumedAt = nil
        guard radio == .poweredOn else { return [] }
        if chosen == nil { phase = .searching }
        nextScanRefresh = now.addingTimeInterval(config.scanRefreshInterval)
        return [.startScan]
    }

    public mutating func stopSearching() -> [Command] {
        guard searching else { return [] }
        searching = false
        nearby.removeAll()
        nextScanRefresh = nil; searchResumedAt = nil
        if phase == .searching { phase = .off }
        return [.stopScan]
    }

    /// Whether a search is under way (asked for and not stopped), whatever the radio says.
    public var isSearching: Bool { searching }

    /// The search as the strap screen describes it (#247).
    public var searchState: SearchState {
        if paused { return .notInSession }
        guard searching else { return .idle }
        return radio == .poweredOn ? .scanning : .waitingForBluetooth(radio)
    }

    /// The app came back to the foreground (#246). While searching, the scan is restarted at once (results that
    /// iOS held back or coalesced in the background are asked for again) and straps heard before stay listed until
    /// the restarted scan had a full `forgetDiscoveredAfter` to report them. Nothing happens when not searching.
    public mutating func foregrounded(now: Date) -> [Command] {
        guard searching, !paused, radio == .poweredOn else { return [] }
        searchResumedAt = now
        nextScanRefresh = now.addingTimeInterval(config.scanRefreshInterval)
        return [.stopScan, .startScan]
    }

    /// Whether `tick` has any work (#251): a search (refresh and expiry), straps still listed, a connection retry
    /// waiting, a connected strap (setup supervision and the "No reading for N s" status), or a disconnection
    /// still being confirmed. Outside a session, with nothing chosen and no search, or with a remembered strap
    /// while paused, there is none, and the app runs no timer.
    public var wantsTicks: Bool {
        if !disconnecting.isEmpty { return true }
        if paused { return false }
        if searching || !nearby.isEmpty || retryAt != nil { return true }
        if case .connected = phase { return true }
        return false
    }

    /// The peripherals the adapter may still need (#250): the chosen strap, the straps listed while searching,
    /// restored links not reconciled yet, and those being disconnected. The adapter releases every other
    /// peripheral object and the discovery bookkeeping that goes with it.
    public var peripheralsInUse: Set<String> {
        var ids = Set(nearby.map(\.id))
        if let id = chosen?.id { ids.insert(id) }
        ids.formUnion(restoredLinks.map(\.id))
        ids.formUnion(disconnecting.keys)
        return ids
    }

    /// Records the disconnect commands in `commands` for peripherals other than the chosen strap (#250).
    private mutating func noteDisconnects(_ commands: [Command]) {
        for case .disconnect(let id) in commands where id != chosen?.id { disconnecting[id] = .some(nil) }
    }

    /// The person chose a strap from the list (or the app restored the remembered one). Outside a session the
    /// choice is remembered but nothing connects until `resume()` (#240).
    public mutating func choose(id: String, name: String?, now: Date) -> [Command] {
        var commands: [Command] = []
        if let old = chosen?.id, old != id { commands.append(.disconnect(old)); disconnecting[old] = .some(nil) }
        if searching {
            searching = false; nearby.removeAll(); nextScanRefresh = nil; searchResumedAt = nil
            commands.append(.stopScan)
        }
        disconnecting[id] = nil
        chosen = (id, name)
        capabilities = Capabilities()
        last = nil; lastAt = nil; battery = nil; bodyLocation = nil
        retryWait = config.firstRetry; retryAt = nil
        resetLink()
        guard !paused else { phase = radio == .poweredOn ? .off : .unavailable(radio); return commands }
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
        resetLink()
        // A search the strap screen keeps running is still one (#247); otherwise nothing is searched for.
        phase = radio == .poweredOn ? (searching && !paused ? .searching : .off) : .unavailable(radio)
        disconnecting[id] = .some(nil)
        return [.disconnect(id)]
    }

    /// Outside a session: stop any scan, forget the nearby list, cancel retries and pending work, and disconnect,
    /// but remember the strap for the next session. Also reconciles restored links (#240, #241).
    public mutating func pause() -> [Command] {
        sessionKnown = true
        var commands: [Command] = []
        if searching || restoredScan {
            searching = false
            nearby.removeAll()
            commands.append(.stopScan)
        }
        nextScanRefresh = nil; searchResumedAt = nil
        restoredScan = false
        let wasPaused = paused
        paused = true
        retryAt = nil
        last = nil; lastAt = nil
        resetLink()
        phase = radio == .poweredOn || radio == .unknown ? .off : .unavailable(radio)
        // Every restored link is unwanted now; the chosen strap is disconnected (once).
        for link in restoredLinks where link.state != .disconnected && link.id != chosen?.id {
            commands.append(.disconnect(link.id))
        }
        let restoredChosen = restoredLinks.contains { $0.id == chosen?.id && $0.state != .disconnected }
        restoredLinks.removeAll()
        if let id = chosen?.id, !wasPaused || restoredChosen { commands.append(.disconnect(id)) }
        noteDisconnects(commands)
        return commands
    }

    /// A session allows Bluetooth (joined with a valid pass, or recording): connect the remembered strap, or adopt
    /// the connection iOS restored for it.
    public mutating func resume(now: Date? = nil) -> [Command] {
        let first = !sessionKnown
        sessionKnown = true
        guard paused || first else { return [] }
        paused = false
        guard radio == .poweredOn else { return [] }
        return reconcile(now: now)
    }

    /// The person tapped "Try again" after setup failed or the device turned out unsupported (#243, #244): the
    /// check starts over on the current connection (discovery again), with fresh automatic attempts.
    public mutating func retryCheck(now: Date) -> [Command] {
        guard let id = chosen?.id, !paused, case .connected = phase else { return [] }
        switch check {
        case .failed, .unsupported: break
        default: return []
        }
        phase = .connected(ready: false)
        return startDiscovery(id, now: now)
    }

    // MARK: Events

    public mutating func handle(_ event: Event, now: Date) -> [Command] {
        switch event {
        case .radio(let r):
            let was = radio
            radio = r
            guard r == .poweredOn else {
                // Core Bluetooth drops every connection when the radio goes; nothing to cancel.
                phase = .unavailable(r)
                last = nil; lastAt = nil
                resetLink()
                return []
            }
            if was == .poweredOn { return [] } // a repeated power callback changes nothing
            guard sessionKnown else { return [] } // reconciled when the session is known
            return reconcile(now: now)
        case .restored(let links, let scanning):
            // Keep the latest picture; it is acted on once the radio and the session are known.
            restoredLinks = links
            restoredScan = restoredScan || scanning
            guard radio == .poweredOn, sessionKnown else { return [] }
            return reconcile(now: now)
        case .discovered(let id, let name, let rssi):
            guard searching, !paused else { return [] }
            if let i = nearby.firstIndex(where: { $0.id == id }) {
                nearby[i].rssi = rssi ?? nearby[i].rssi
                nearby[i].name = name ?? nearby[i].name
                nearby[i].lastSeen = now
            } else {
                // Rows keep their place (#248): a new strap is added at the end and a stronger signal never moves
                // a row under the person's finger.
                nearby.append(Discovered(id: id, name: name, rssi: rssi, lastSeen: now))
            }
            return []
        case .connected(let id):
            guard id == chosen?.id, !paused, sessionKnown else {
                if id != chosen?.id { disconnecting[id] = .some(nil) }
                return [.disconnect(id)]
            }
            // A duplicate didConnect for a connection already being set up or adopted: nothing new to start.
            if case .connected = phase, awaitingCharacteristics || discovered { ignored += 1; return [] }
            phase = .connected(ready: false)
            retryWait = config.firstRetry; retryAt = nil
            return startDiscovery(id, now: now)
        case .failedToConnect(let id):
            disconnecting[id] = nil
            guard id == chosen?.id, !paused else { return [] }
            phase = .reconnecting
            retryAt = now.addingTimeInterval(retryWait)
            retryWait = min(config.maxRetry, retryWait * 2)
            return []
        case .characteristics(let id, let list):
            // Only the answer to this connection's own discovery, once (#239).
            guard id == chosen?.id, !paused, case .connected = phase, awaitingCharacteristics else { ignored += 1; return [] }
            awaitingCharacteristics = false
            discovered = true
            setupRetryAt = nil
            // A fresh snapshot of this connection's capabilities (#245): nothing is carried over from an earlier link.
            capabilities = Capabilities()
            battery = nil; bodyLocation = nil
            var commands: [Command] = []
            var readOnlyHR = false
            for c in list {
                let target = (peripheral: id, service: c.service, characteristic: c.uuid)
                switch (c.service, c.uuid) {
                case (GATT.heartRateService, GATT.heartRateMeasurement) where c.canNotify:
                    capabilities.heartRate = true
                    hrTarget = (c.service, c.uuid)
                    commands.append(.subscribe(peripheral: target.peripheral, service: target.service, characteristic: target.characteristic))
                case (GATT.heartRateService, GATT.heartRateMeasurement):
                    readOnlyHR = true
                case (GATT.heartRateService, GATT.bodySensorLocation) where c.canRead:
                    capabilities.bodyLocation = true
                    commands.append(.read(peripheral: target.peripheral, service: target.service, characteristic: target.characteristic))
                case (GATT.batteryService, GATT.batteryLevel):
                    capabilities.battery = c.canRead || c.canNotify
                    capabilities.batteryNotifies = c.canNotify
                    if c.canRead { commands.append(.read(peripheral: target.peripheral, service: target.service, characteristic: target.characteristic)) }
                    if c.canNotify { commands.append(.subscribe(peripheral: target.peripheral, service: target.service, characteristic: target.characteristic)) }
                case (GATT.deviceInformationService, GATT.manufacturerName) where c.canRead,
                     (GATT.deviceInformationService, GATT.modelNumber) where c.canRead:
                    commands.append(.read(peripheral: target.peripheral, service: target.service, characteristic: target.characteristic))
                default: break
                }
            }
            // Without a notifiable heart-rate characteristic the check is over: unsupported, said on screen with a
            // way to choose another strap (#243). With one, ready waits for Core Bluetooth to confirm (#244).
            if capabilities.heartRate {
                check = .subscribing
                setupAttempt = 1
                setupDeadline = now.addingTimeInterval(config.setupTimeout)
                phase = .connected(ready: false)
            } else {
                check = .unsupported(readOnlyHR ? .heartRateNotNotifiable : .noHeartRateService)
                setupDeadline = nil
                phase = .connected(ready: true)
            }
            return commands
        case .notifying(let id, let service, let characteristic, let on):
            guard id == chosen?.id, !paused, case .connected = phase, discovered,
                  service.uppercased() == GATT.heartRateService, characteristic.uppercased() == GATT.heartRateMeasurement
            else { ignored += 1; return [] }
            guard capabilities.heartRate else { ignored += 1; return [] }
            if on {
                hrNotifying = true
                recoveringLoss = false
                check = .ready
                setupDeadline = nil; setupRetryAt = nil
                phase = .connected(ready: true)
                return []
            }
            // Refused, or turned off after it was confirmed (#244): no reading is attached until it is confirmed
            // again; subscribe again a bounded number of times, then show the failure.
            let wasReady = check == .ready
            hrNotifying = false
            last = nil; lastAt = nil
            history.clear()
            if wasReady { check = .subscribing; setupAttempt = 0; recoveringLoss = true }
            setupFailed(wasReady ? .lost : .subscription, now: now)
            return []
        case .value(let id, let service, let characteristic, let bytes):
            guard id == chosen?.id, !paused, case .connected = phase, discovered else { ignored += 1; return [] }
            switch (service.uppercased(), characteristic.uppercased()) {
            case (GATT.heartRateService, GATT.heartRateMeasurement):
                // Only after this connection's subscription is confirmed (#239).
                guard hrNotifying else { ignored += 1; return [] }
                switch HeartRateMeasurement.parse(bytes) {
                case .success(let m):
                    last = m; lastAt = now
                    history.record(m.usableBPM.map(Double.init), at: now)
                    capabilities.contactSensing = m.contact != .notSupported
                    capabilities.energyExpended = (capabilities.energyExpended ?? false) || m.energyExpendedKJ != nil
                    capabilities.rrIntervals = (capabilities.rrIntervals ?? false) || !m.rrIntervals.isEmpty
                case .failure:
                    malformed += 1
                }
            case (GATT.batteryService, GATT.batteryLevel): battery = BatteryLevel.parse(bytes)
            case (GATT.heartRateService, GATT.bodySensorLocation): bodyLocation = BodySensorLocation.parse(bytes)
            case (GATT.deviceInformationService, GATT.manufacturerName): capabilities.manufacturer = Self.text(bytes)
            case (GATT.deviceInformationService, GATT.modelNumber): capabilities.model = Self.text(bytes)
            default: ignored += 1
            }
            return []
        case .discoveryFailed(let id, let service):
            guard id == chosen?.id, !paused, case .connected = phase, awaitingCharacteristics else { ignored += 1; return [] }
            // Only the mandatory heart-rate service (or discovery as a whole) matters; an optional service that
            // fails (battery, device information) does not block heart rate (#243).
            if let service, service.uppercased() != GATT.heartRateService { return [] }
            setupFailed(.discovery, now: now)
            return []
        case .readFailed(let id, let service, let characteristic):
            guard id == chosen?.id, !paused, case .connected = phase, discovered else { ignored += 1; return [] }
            // A failed read is unknown, never the previous value (#245).
            switch (service.uppercased(), characteristic.uppercased()) {
            case (GATT.batteryService, GATT.batteryLevel): battery = nil
            case (GATT.heartRateService, GATT.bodySensorLocation): bodyLocation = nil
            default: break
            }
            return []
        case .disconnected(let id):
            disconnecting[id] = nil
            guard id == chosen?.id, !paused else { return [] }
            last = nil; lastAt = nil
            resetLink()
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
        let resumed = searchResumedAt
        nearby.removeAll { now.timeIntervalSince(max($0.lastSeen, resumed ?? $0.lastSeen)) > forgetAfter }
        if let r = resumed, now.timeIntervalSince(r) > forgetAfter { searchResumedAt = nil }
        // Disconnections not confirmed in time are released anyway (#250): the time starts at the first tick.
        for (id, since) in disconnecting {
            if let since {
                if now.timeIntervalSince(since) >= config.releaseDisconnectedAfter { disconnecting[id] = nil }
            } else {
                disconnecting[id] = .some(now)
            }
        }
        var commands: [Command] = []
        // The bounded scan refresh (#246): from the clock only, at most once per `scanRefreshInterval`.
        if searching, !paused, radio == .poweredOn {
            if let next = nextScanRefresh {
                if now >= next {
                    commands += [.stopScan, .startScan]
                    nextScanRefresh = now.addingTimeInterval(config.scanRefreshInterval)
                }
            } else {
                nextScanRefresh = now.addingTimeInterval(config.scanRefreshInterval)
            }
        }
        if let at = retryAt, now >= at, let id = chosen?.id, phase == .reconnecting, radio == .poweredOn, !paused {
            retryAt = nil
            return commands + [.connect(id)]
        }
        return commands + superviseSetup(now: now)
    }

    /// Bounded setup supervision on the current connection (#243, #244): a step that is not answered in time
    /// fails; a failed step is tried again after a pause while attempts remain, then shown as failed.
    private mutating func superviseSetup(now: Date) -> [Command] {
        guard let id = chosen?.id, !paused, radio == .poweredOn, case .connected = phase,
              check == .discovering || check == .subscribing else { return [] }
        if let at = setupRetryAt {
            guard now >= at else { return [] }
            setupRetryAt = nil
            setupAttempt += 1
            setupDeadline = now.addingTimeInterval(config.setupTimeout)
            if check == .discovering {
                awaitingCharacteristics = true
                discovered = false
                return [.discover(id)]
            }
            guard let target = hrTarget else { setupFailed(.subscription, now: now); return [] }
            return [.subscribe(peripheral: id, service: target.service, characteristic: target.characteristic)]
        }
        guard let deadline = setupDeadline else {
            setupDeadline = now.addingTimeInterval(config.setupTimeout) // started without a known time
            return []
        }
        if now >= deadline { setupFailed(check == .discovering ? .discovery : .noConfirmation, now: now) }
        return []
    }

    /// A setup step failed: try it again later while attempts remain, else show the failure.
    private mutating func setupFailed(_ failure: SetupFailure, now: Date) {
        setupDeadline = nil
        if setupAttempt < config.maxSetupAttempts {
            let wait = min(config.maxRetry, config.firstRetry * pow(2, Double(max(0, setupAttempt - 1))))
            setupRetryAt = now.addingTimeInterval(wait)
            if check != .subscribing { check = .discovering }
            phase = .connected(ready: false)
        } else {
            setupRetryAt = nil
            awaitingCharacteristics = false
            check = .failed(recoveringLoss && failure != .discovery ? .lost : failure)
            phase = .connected(ready: true)
        }
    }

    // MARK: Reading

    /// The heart rate to attach to a sample taken now, with its source, or nil (no strap, not connected, the
    /// subscription not confirmed on this connection, stale, no contact, or out of range). Unknown is never 0.
    public func reading(now: Date) -> (bpm: Double, source: String)? { reading(at: now, now: now) }

    /// The heart rate for a position **measured** at `measuredAt` (#242): the latest reading received at most
    /// `maxAfterFix` after that time and at most `staleAfter` before it, from this connection's confirmed
    /// subscription. nil (both bpm and source omitted) when there is none, or when that reading had no contact or
    /// was out of range: a delayed position never takes a reading received later.
    public func reading(at measuredAt: Date, now: Date) -> (bpm: Double, source: String)? {
        guard !paused, case .connected(ready: true) = phase, hrNotifying,
              let bpm = history.value(at: measuredAt, maxBefore: config.staleAfter, maxAfter: config.maxAfterFix)
        else { return nil }
        return (bpm, source)
    }

    // MARK: -

    /// Forgets everything learned on the current connection (#245): capabilities, maker and model, battery,
    /// body location, the last reading and its history, and the setup check. Only the chosen strap's identity is
    /// kept (across connections and sessions).
    private mutating func resetLink() {
        awaitingCharacteristics = false
        discovered = false
        hrNotifying = false
        capabilities = Capabilities()
        battery = nil; bodyLocation = nil
        last = nil; lastAt = nil
        history.clear()
        check = .none
        setupAttempt = 0
        setupDeadline = nil; setupRetryAt = nil
        hrTarget = nil
        recoveringLoss = false
    }

    private mutating func startDiscovery(_ id: String, now: Date?) -> [Command] {
        resetLink()
        awaitingCharacteristics = true
        check = .discovering
        setupAttempt = 1
        setupDeadline = now?.addingTimeInterval(config.setupTimeout)
        return [.discover(id)]
    }

    /// With the radio on and the session known: cancel what is not wanted, adopt or start the chosen strap's
    /// connection, each once (#241).
    private mutating func reconcile(now: Date?) -> [Command] {
        var commands: [Command] = []
        if restoredScan && !searching { commands.append(.stopScan) }
        restoredScan = false
        if searching { commands.append(.startScan) }
        let links = restoredLinks
        restoredLinks.removeAll()
        let eligibleID = paused ? nil : chosen?.id
        for link in links where link.id != eligibleID && link.state != .disconnected {
            commands.append(.disconnect(link.id))
        }
        noteDisconnects(commands)
        guard let id = eligibleID else {
            // No session allows Bluetooth: every restored link, the chosen strap's included, was cancelled above.
            phase = searching ? .searching : .off
            return commands
        }
        let restored = links.first { $0.id == id }?.state
        switch (restored, phase) {
        case (.connected, .connected):
            break // already adopted: a duplicate restoration
        case (.connected, _):
            // iOS kept the link: adopt it and check its services, without waiting for another didConnect.
            phase = .connected(ready: false)
            retryWait = config.firstRetry; retryAt = nil
            commands += startDiscovery(id, now: now)
        case (.connecting, _):
            phase = .connecting // Core Bluetooth's pending connect continues; it is not issued twice
        case (_, .connecting), (_, .connected):
            break // a connection is already under way
        default:
            phase = .connecting
            commands.append(.connect(id))
        }
        return commands
    }

    private static func text(_ bytes: [UInt8]) -> String? {
        let s = String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines.union(.controlCharacters))
        return s.isEmpty ? nil : String(s.prefix(40))
    }
}

/// The Bluetooth adapter's peripheral objects by identifier, bounded to what the rules still need (#250). Core
/// Bluetooth needs a strong reference to a peripheral to connect to it, so the adapter keeps one per discovered or
/// chosen strap; `retainOnly(_:)` with `HeartRateStrap.peripheralsInUse` releases the rest after expiry, a closed
/// search, a forget or a confirmed disconnection. A remembered strap that was released is retrieved again by its
/// identifier when it is next connected. Generic so the release can be tested without Core Bluetooth.
public struct PeripheralCache<Peripheral: AnyObject> {
    public private(set) var objects: [String: Peripheral] = [:]

    public init() {}

    public subscript(id: String) -> Peripheral? { objects[id] }

    public mutating func keep(_ peripheral: Peripheral, id: String) { objects[id] = peripheral }

    /// Releases every object whose identifier is not in `inUse`, and returns those identifiers (the adapter drops
    /// their delegate and discovery bookkeeping too).
    @discardableResult
    public mutating func retainOnly(_ inUse: Set<String>) -> [String] {
        let released = objects.keys.filter { !inUse.contains($0) }
        for id in released { objects[id] = nil }
        return released
    }

    public var count: Int { objects.count }
}

/// Recent heart-rate observations with the time each was observed, so a reading is matched to the time a
/// position was **measured**, not to when the app got round to it (#242). Bounded: at most `capacity` entries.
/// An entry without bpm is an observation that was not a usable heart rate (no skin contact, out of range): it
/// hides older values instead of letting them stand in for it.
public struct HeartRateHistory: Equatable, Sendable {
    public struct Entry: Equatable, Sendable {
        public var at: Date
        public var bpm: Double?
    }

    public let capacity: Int
    public private(set) var entries: [Entry] = []

    public init(capacity: Int = 32) { self.capacity = max(1, capacity) }

    /// Adds an observation, kept in time order (one that arrives out of order is placed by its time).
    public mutating func record(_ bpm: Double?, at: Date) {
        let entry = Entry(at: at, bpm: bpm)
        if let last = entries.last, at < last.at {
            let i = entries.firstIndex { $0.at > at } ?? entries.endIndex
            entries.insert(entry, at: i)
        } else {
            entries.append(entry)
        }
        if entries.count > capacity { entries.removeFirst(entries.count - capacity) }
    }

    public mutating func clear() { entries.removeAll() }

    /// The value for a measurement at `t`: the latest observation at or before `t`, if it is at most `maxBefore`
    /// older; otherwise the first one at most `maxAfter` after `t` (bounds inclusive). nil when there is none, or
    /// when that observation was not a usable heart rate.
    public func value(at t: Date, maxBefore: TimeInterval, maxAfter: TimeInterval) -> Double? {
        if let e = entries.last(where: { $0.at <= t }), t.timeIntervalSince(e.at) <= maxBefore { return e.bpm }
        let limit = t.addingTimeInterval(maxAfter)
        if let e = entries.first(where: { $0.at > t && $0.at <= limit }) { return e.bpm }
        return nil
    }
}

/// Whether Bluetooth heart rate (a strap or the watch) may be used now (#240, D-049). Decided from the session,
/// never from the screen shown or from an upload still in progress: a joined pass that is still valid and was not
/// stopped for good, or a recording that is running. A stopped recording that is only uploading does not qualify.
public enum SensorEligibility {
    /// `recording`: the recording engine's state when there is one (nil: joined, not started).
    public static func allowed(passExpiry: Date?, passStopped: Bool, recording: Bool?, now: Date,
                               mode: RecordingMode = .physical) -> Bool {
        // A demonstration-only join never uses Bluetooth (#171).
        guard mode.usesSensors else { return false }
        if let recording { return recording }
        guard let passExpiry, !passStopped else { return false }
        return now < passExpiry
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
        case .connected:
            switch s.check {
            case .none, .discovering:
                return s.setupAttempt > 1 ? "Connected · checking the strap again" : "Connected · checking the strap"
            case .subscribing:
                return s.setupAttempt > 1 ? "Connected · asking the strap for heart rate again" : "Connected · starting heart rate"
            case .unsupported(.noHeartRateService): return "This device has no heart-rate service"
            case .unsupported(.heartRateNotNotifiable): return "This device cannot send heart rate continuously"
            case .failed(.discovery): return "Could not read this strap's services"
            case .failed(.subscription): return "The strap refused to send heart rate"
            case .failed(.noConfirmation): return "The strap did not start sending heart rate"
            case .failed(.lost): return "The strap stopped sending heart rate"
            case .ready: break
            }
            guard let m = s.last, let at = s.lastAt else { return "Connected · waiting for a reading" }
            if now.timeIntervalSince(at) > s.config.staleAfter { return "No reading for \(Int(now.timeIntervalSince(at))) s" }
            if m.contact == .notDetected { return "No skin contact · moisten the strap" }
            guard let bpm = m.usableBPM else { return "Reading out of range" }
            return "\(bpm) bpm"
        }
    }

    /// What the person can do about the strap's state, besides "Stop using this strap" (#243, #244): try the
    /// check again after a failure, choose another strap when this one cannot give heart rate, or open Settings
    /// when Bluetooth is not allowed. Each has a visible, accessible title (`actionTitle`).
    public enum Action: String, Equatable, Sendable { case retry, chooseAnother, openSettings }

    public static func actions(_ s: HeartRateStrap) -> [Action] {
        switch s.phase {
        case .unavailable(.unauthorized): return [.openSettings]
        case .connected:
            switch s.check {
            case .failed: return [.retry, .chooseAnother]
            case .unsupported: return [.chooseAnother]
            default: return []
            }
        default: return []
        }
    }

    public static func actionTitle(_ a: Action) -> String {
        switch a {
        case .retry: "Try this strap again"
        case .chooseAnother: "Choose another strap"
        case .openSettings: "Open Settings"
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

    // MARK: Telling straps apart (#248)

    /// Letters and digits that are not easily confused (no 0/O, 1/I).
    static let tagAlphabet = Array("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")

    /// A short tag for a strap, derived on this phone from Core Bluetooth's identifier (FNV-1a hash, so the
    /// identifier itself is never shown). Core Bluetooth's identifier is chosen by this iPhone, so the same strap
    /// has a different tag on another phone; on this phone it stays the same across scans and launches, which is
    /// how the chosen strap is recognized again. `length` characters (4 normally; more when two listed straps
    /// would share a name and a tag). Shown on screen only: never sent with readings and never logged.
    public static func tag(_ id: String, length: Int = 4) -> String {
        var h: UInt64 = 0xcbf29ce484222325
        for b in id.utf8 { h ^= UInt64(b); h = h &* 0x100000001b3 }
        var out = ""
        for _ in 0..<max(1, min(12, length)) {
            out.append(tagAlphabet[Int(h & 31)])
            h >>= 5
        }
        return out
    }

    /// The signal in words. Signal strength depends on the body, the pocket and the room, so it is only a hint.
    public static func signal(_ rssi: Int?) -> String {
        guard let r = rssi else { return "signal unknown" }
        return r > -60 ? "strong signal" : r > -80 ? "medium signal" : "weak signal"
    }

    /// One row of the "Straps nearby" list.
    public struct Row: Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var tag: String
        public var signal: String
        /// What VoiceOver reads: the name, the tag spelled out, and the signal.
        public var spoken: String
    }

    /// The rows for the listed straps, in the list's (stable) order. Every row carries a tag; straps that share a
    /// name and a tag get longer tags until they differ, so no two rows read the same, on screen or spoken.
    public static func rows(_ nearby: [HeartRateStrap.Discovered]) -> [Row] {
        var length: [String: Int] = [:]
        for d in nearby { length[d.id] = 4 }
        for _ in 0..<4 {
            var seen: [String: [String]] = [:]
            for d in nearby { seen[name(d.name) + "#" + tag(d.id, length: length[d.id]!), default: []].append(d.id) }
            let clashes = seen.values.filter { $0.count > 1 }.flatMap { $0 }
            if clashes.isEmpty { break }
            for id in clashes { length[id] = min(12, length[id]! + 4) }
        }
        return nearby.map { d in
            let t = tag(d.id, length: length[d.id]!)
            return Row(id: d.id, name: name(d.name), tag: t, signal: signal(d.rssi),
                       spoken: "\(name(d.name)), tag \(spelled(t)), \(signal(d.rssi))")
        }
    }

    /// A tag spelled out for VoiceOver ("K 7 Q P").
    public static func spelled(_ tag: String) -> String { tag.map(String.init).joined(separator: " ") }

    /// The question asked before connecting a strap from the list, so a mistaken tap can be cancelled before any
    /// heart rate is taken (#248).
    public static func confirmation(_ row: Row) -> (title: String, message: String) {
        ("Use \(row.name) · tag \(row.tag)?",
         "Check that this is your strap: most chest straps switch on only while worn, so if others are listed, ask their owners to step away or take theirs off, and look for the tag again. This phone remembers your strap as tag \(row.tag). You can stop using it at any time.")
    }

    // MARK: Searching (#247)

    /// What the "Straps nearby" section says while no strap is listed, from the actual search state.
    public static func searchLabel(_ s: HeartRateStrap) -> String {
        switch s.searchState {
        case .scanning: "Searching… Wear the strap (moisten the contacts) so it switches on."
        case .waitingForBluetooth(let r):
            switch r {
            case .poweredOff: "Bluetooth is off. Turn it on in Control Center or Settings to search for straps."
            case .unauthorized: "Bluetooth is not allowed for Kinetics. Allow it in Settings to search for straps."
            case .unsupported: "This phone has no Bluetooth LE, so it cannot search for straps."
            case .unknown, .poweredOn: "Bluetooth is starting. The search begins when it is ready."
            }
        case .notInSession: "Straps can be searched for once you have joined a session."
        case .idle: "Not searching."
        }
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
