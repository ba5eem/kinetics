import Foundation

// Apple Watch heart rate (P08-M07, D-051). The watch app runs a HealthKit workout session, which gives live heart
// rate while it runs, and mirrors the session to the iPhone; the two apps exchange the small messages below over
// that mirrored session. These are the rules for both ends, Foundation only so they are unit-tested on Linux. The
// HealthKit and WatchConnectivity code in the apps only carries events and bytes.

// MARK: - Messages

/// A message between the watch app and the iPhone app. Encoded as small JSON with a version, so an unknown or
/// damaged message is ignored rather than misread.
public enum WatchMessage: Equatable, Sendable {
    /// Watch → iPhone: one live heart-rate value and when the watch measured it.
    case heartRate(bpm: Double, at: Date)
    /// Watch → iPhone: the workout is running. `simulated` is true in the watchOS Simulator (synthetic heart rate).
    case started(at: Date, simulated: Bool)
    /// Watch → iPhone: the workout ended, and why.
    case ended(WatchWorkout.EndReason)
    /// iPhone → watch: stop (the session ended, the athlete left it, or chose not to use the watch).
    case stop

    public static let version = 1

    private struct Wire: Codable {
        var v: Int
        var t: String
        var bpm: Double?
        var at: Double?
        var sim: Bool?
        var why: String?
    }

    public func encoded() -> Data {
        let w: Wire
        switch self {
        case let .heartRate(bpm, at): w = Wire(v: Self.version, t: "hr", bpm: bpm, at: at.timeIntervalSince1970)
        case let .started(at, sim): w = Wire(v: Self.version, t: "started", at: at.timeIntervalSince1970, sim: sim)
        case let .ended(why): w = Wire(v: Self.version, t: "ended", why: why.rawValue)
        case .stop: w = Wire(v: Self.version, t: "stop")
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? encoder.encode(w)) ?? Data()
    }

    /// The message in `data`, or nil when it is not one this version understands (the caller counts it).
    public static func decode(_ data: Data) -> WatchMessage? {
        guard data.count <= 1024, let w = try? JSONDecoder().decode(Wire.self, from: data), w.v == version else { return nil }
        switch w.t {
        case "hr":
            guard let bpm = w.bpm, bpm.isFinite, let at = w.at, at.isFinite else { return nil }
            return .heartRate(bpm: bpm, at: Date(timeIntervalSince1970: at))
        case "started":
            guard let at = w.at, at.isFinite else { return nil }
            return .started(at: Date(timeIntervalSince1970: at), simulated: w.sim ?? false)
        case "ended":
            return .ended(w.why.flatMap(WatchWorkout.EndReason.init(rawValue:)) ?? .unknown)
        case "stop":
            return .stop
        default:
            return nil
        }
    }
}

/// The usable range for a heart-rate value, the same as the strap's and the server's: 20–260 bpm.
public enum HeartRateRange {
    public static let usable: ClosedRange<Double> = 20...260
}

// MARK: - The watch end

/// The workout on the watch: when it runs, which heart-rate values are sent, and when it ends by itself.
public struct WatchWorkout: Sendable {
    public enum EndReason: String, Sendable, Equatable {
        /// The athlete pressed Stop on the watch.
        case athlete
        /// The iPhone asked (the session ended, or the athlete left it).
        case phone
        /// The workout ran longer than `Config.maxDuration`.
        case limit
        /// HealthKit stopped the workout or could not start it.
        case error
        /// An end the iPhone could not read.
        case unknown
    }

    public enum Phase: Sendable, Equatable {
        case idle
        case running(since: Date)
        case ended(EndReason)
    }

    public struct Config: Sendable {
        /// A workout left running with nobody to stop it ends by itself (a session is at most 12 h of readings; a
        /// practice is far shorter).
        public var maxDuration: TimeInterval = 4 * 3600
        public init() {}
    }

    /// What the watch app must do.
    public enum Action: Sendable, Equatable {
        case send(WatchMessage)
        case end(EndReason)
    }

    public let config: Config
    public private(set) var phase: Phase = .idle
    public private(set) var lastSentAt: Date?
    public private(set) var sent = 0
    public private(set) var lastBPM: Double?
    /// Whether the last message reached the iPhone (nil before the first try). The watch says so, rather than
    /// "sending" to an iPhone that is out of reach.
    public private(set) var phoneReachable: Bool?

    public init(config: Config = Config()) { self.config = config }

    /// The result of sending a message to the iPhone.
    public mutating func sendResult(ok: Bool) { phoneReachable = ok }

    /// HealthKit started the workout.
    public mutating func started(now: Date, simulated: Bool) -> [Action] {
        phase = .running(since: now)
        phoneReachable = nil
        return [.send(.started(at: now, simulated: simulated))]
    }

    /// A live heart-rate value from the workout: sent when it is usable and newer than the last one sent.
    public mutating func heartRate(bpm: Double, at: Date) -> [Action] {
        guard case .running = phase, bpm.isFinite, HeartRateRange.usable.contains(bpm) else { return [] }
        if let last = lastSentAt, at <= last { return [] }
        lastSentAt = at
        lastBPM = bpm
        sent += 1
        return [.send(.heartRate(bpm: bpm, at: at))]
    }

    /// Bytes from the iPhone.
    public mutating func received(_ data: Data) -> [Action] {
        guard case .running = phase, WatchMessage.decode(data) == .stop else { return [] }
        return [.end(.phone)]
    }

    /// The athlete pressed Stop.
    public mutating func athleteStopped() -> [Action] {
        guard case .running = phase else { return [] }
        return [.end(.athlete)]
    }

    /// Called every few seconds: ends a workout that ran too long.
    public mutating func tick(now: Date) -> [Action] {
        guard case let .running(since) = phase, now.timeIntervalSince(since) >= config.maxDuration else { return [] }
        return [.end(.limit)]
    }

    /// The workout ended (after an `.end` action, or because HealthKit ended it). Tells the iPhone why.
    public mutating func ended(_ reason: EndReason) -> [Action] {
        if case .ended = phase { return [] }
        let wasRunning: Bool
        if case .running = phase { wasRunning = true } else { wasRunning = false }
        phase = .ended(reason)
        return wasRunning ? [.send(.ended(reason))] : []
    }
}

// MARK: - The iPhone end

/// The Apple Watch as a heart-rate source on the iPhone: whether the athlete wants it, whether a watch can be used,
/// the mirrored workout's state, and the latest value. Events in, commands out, like `HeartRateStrap`.
public struct WatchHeartRate: Sendable {
    public struct Config: Sendable {
        /// Apple Watch measures heart rate every few seconds during a workout (docs/ios/watch-research.md), so a
        /// value is kept a little longer than a strap's (3 s) but not for long.
        public var staleAfter: TimeInterval = 12
        /// The watch and iPhone clocks can differ slightly; a value timed further in the future than this is ignored.
        public var maxClockSkew: TimeInterval = 5
        /// How long to wait for the watch to start the workout after the iPhone asked.
        public var startTimeout: TimeInterval = 45
        public init() {}
    }

    public enum Availability: Sendable, Equatable {
        case unknown
        /// HealthKit is not available on this device.
        case noHealthData
        /// No Apple Watch is paired with this iPhone.
        case noWatch
        /// A watch is paired, but the Kinetics watch app is not installed on it.
        case appNotInstalled
        case ready
    }

    public enum Phase: Sendable, Equatable {
        /// Not in use (not chosen, outside a session, or stopped).
        case off
        /// The iPhone asked the watch to start; waiting for the mirrored workout.
        case starting(since: Date)
        /// The watch workout is running and mirrored to this iPhone.
        case live
        /// The watch workout ended.
        case ended(WatchWorkout.EndReason)
        /// The watch could not be started (the message is shown to the athlete).
        case failed(String)
    }

    public enum Command: Sendable, Equatable {
        /// Ask HealthKit to start the watch app's workout.
        case launchWatchApp
        /// Send bytes to the watch over the mirrored workout.
        case send(WatchMessage)
    }

    public enum Event: Sendable, Equatable {
        case availability(Availability)
        case launchFailed(String)
        /// A mirrored workout from the watch arrived.
        case mirrored
        /// Bytes from the watch.
        case data(Data)
        /// The mirrored workout ended or failed on this side.
        case mirrorEnded
    }

    public let config: Config
    public private(set) var availability: Availability = .unknown
    public private(set) var phase: Phase = .off
    /// The athlete chose the watch as a heart-rate source (remembered by the app).
    public private(set) var wanted: Bool
    /// Outside a session: no workout is asked for, and a workout that arrives is stopped.
    public private(set) var paused: Bool
    public private(set) var linked = false
    public private(set) var simulated = false
    public private(set) var lastBPM: Double?
    public private(set) var lastAt: Date?
    public private(set) var lastReceived: Date?
    public private(set) var received = 0
    public private(set) var malformed = 0
    /// Recent values by the watch's measurement time, to match a position's time (#242).
    public private(set) var history = HeartRateHistory()

    public init(config: Config = Config(), wanted: Bool = false, paused: Bool = true) {
        self.config = config
        self.wanted = wanted
        self.paused = paused
    }

    public var source: String { simulated ? "simulated.watch" : "watch.hk" }

    /// The athlete chose the watch. In a session with a usable watch, the watch app is asked to start.
    public mutating func use(now: Date) -> [Command] {
        wanted = true
        return startIfPossible(now: now)
    }

    /// The athlete chose not to use the watch: a running workout is stopped.
    public mutating func stopUsing() -> [Command] {
        wanted = false
        return stopWatch()
    }

    /// Start again after a failure or after the athlete stopped the workout on the watch.
    public mutating func retry(now: Date) -> [Command] {
        switch phase {
        case .failed, .ended, .off: return startIfPossible(now: now)
        default: return []
        }
    }

    /// Outside a session: stop the watch workout.
    public mutating func pause() -> [Command] {
        paused = true
        return stopWatch()
    }

    /// In a session: start the watch workout if the athlete chose the watch.
    public mutating func resume(now: Date) -> [Command] {
        paused = false
        return startIfPossible(now: now)
    }

    public mutating func handle(_ event: Event, now: Date) -> [Command] {
        switch event {
        case let .availability(a):
            let before = availability
            availability = a
            if a != .ready, case .starting = phase { phase = .off }
            return before != .ready && a == .ready ? startIfPossible(now: now) : []
        case let .launchFailed(message):
            if case .starting = phase { phase = .failed(String(message.prefix(120))) }
            return []
        case .mirrored:
            linked = true
            guard wanted, !paused else {
                // A workout started on the watch outside a session, or after the athlete turned the watch off.
                return [.send(.stop)]
            }
            phase = .live
            return []
        case let .data(bytes):
            guard let message = WatchMessage.decode(bytes) else {
                malformed += 1
                return []
            }
            return receive(message, now: now)
        case .mirrorEnded:
            linked = false
            if phase == .live { phase = .ended(.unknown) }
            if case .starting = phase { phase = .failed("The watch workout stopped") }
            return []
        }
    }

    /// Called every second or so: a start that the watch never answered becomes a failure.
    public mutating func tick(now: Date) {
        if case let .starting(since) = phase, now.timeIntervalSince(since) >= config.startTimeout {
            phase = .failed("The watch did not answer")
        }
    }

    /// The heart rate to attach to a sample taken now, or nil (not live, stale, or out of range). Never 0.
    public func reading(now: Date) -> (bpm: Double, source: String)? {
        guard phase == .live, !paused, let bpm = lastBPM, let at = lastAt, let got = lastReceived,
              now.timeIntervalSince(got) <= config.staleAfter,
              now.timeIntervalSince(at) <= config.staleAfter + config.maxClockSkew,
              at.timeIntervalSince(now) <= config.maxClockSkew,
              HeartRateRange.usable.contains(bpm) else { return nil }
        return (bpm, source)
    }

    /// The heart rate for a position **measured** at `measuredAt` (#242): the latest value the watch measured at
    /// most one second after that time and at most `staleAfter` before it, while the workout is live. nil when
    /// there is none: a delayed position never takes a later value.
    public func reading(at measuredAt: Date, now: Date) -> (bpm: Double, source: String)? {
        guard phase == .live, !paused, let got = lastReceived, now.timeIntervalSince(got) <= config.staleAfter + max(0, now.timeIntervalSince(measuredAt)),
              let bpm = history.value(at: measuredAt, maxBefore: config.staleAfter, maxAfter: 1),
              HeartRateRange.usable.contains(bpm) else { return nil }
        return (bpm, source)
    }

    private mutating func receive(_ message: WatchMessage, now: Date) -> [Command] {
        switch message {
        case let .heartRate(bpm, at):
            guard phase == .live || isStarting else { return [] }
            if isStarting { phase = .live }
            if let last = lastAt, at <= last { return [] }
            received += 1
            lastBPM = bpm
            lastAt = at
            lastReceived = now
            if at.timeIntervalSince(now) <= config.maxClockSkew { history.record(bpm, at: at) }
            return []
        case let .started(_, sim):
            simulated = sim
            if isStarting, linked { phase = .live }
            return []
        case let .ended(reason):
            linked = false
            if phase == .live || isStarting { phase = .ended(reason) }
            return []
        case .stop:
            return []
        }
    }

    private var isStarting: Bool {
        if case .starting = phase { return true }
        return false
    }

    private mutating func startIfPossible(now: Date) -> [Command] {
        guard wanted, !paused, availability == .ready else { return [] }
        switch phase {
        case .live, .starting: return []
        default:
            phase = .starting(since: now)
            lastBPM = nil
            lastAt = nil
            lastReceived = nil
            history.clear()
            return [.launchWatchApp]
        }
    }

    private mutating func stopWatch() -> [Command] {
        let wasLinked = linked
        if phase != .off { phase = .off }
        lastBPM = nil
        lastAt = nil
        lastReceived = nil
        history.clear()
        return wasLinked ? [.send(.stop)] : []
    }
}

// MARK: - Choosing a source

public enum HeartRateSources {
    /// The heart rate for a sample: the strap's when it has a current value (beat-by-beat, measured at the chest),
    /// otherwise the watch's, otherwise none. Callers pass readings matched to the position's measurement time
    /// (`reading(at:now:)`, #242).
    public static func pick(strap: (bpm: Double, source: String)?, watch: (bpm: Double, source: String)?)
        -> (bpm: Double, source: String)? {
        strap ?? watch
    }
}

// MARK: - Words on screen

public enum WatchText {
    public static func status(_ w: WatchHeartRate, now: Date) -> String {
        switch w.availability {
        case .noHealthData: return "Not available on this device"
        case .noWatch: return "No Apple Watch paired with this iPhone"
        case .appNotInstalled: return "Install Kinetics on your Apple Watch"
        case .unknown: return "Checking for Apple Watch…"
        case .ready: break
        }
        if !w.wanted { return "Not used" }
        switch w.phase {
        case .off: return w.paused ? "Starts when you join a session" : "Not started"
        case .starting: return "Starting on your watch…"
        case let .failed(message): return message
        case let .ended(reason):
            switch reason {
            case .athlete: return "Stopped on the watch"
            case .phone: return "Stopped"
            case .limit: return "Stopped after 4 hours"
            case .error, .unknown: return "The watch workout stopped"
            }
        case .live:
            if let r = w.reading(now: now) { return "\(Int(r.bpm.rounded())) bpm" }
            if let got = w.lastReceived { return "No reading for \(Int(now.timeIntervalSince(got))) s" }
            return "Waiting for a reading…"
        }
    }

    /// The watch's title line: whether values reach the iPhone.
    public static func watchLink(_ w: WatchWorkout) -> String {
        guard case .running = w.phase else { return "Kinetics" }
        switch w.phoneReachable {
        case .none: return "Connecting to iPhone…"
        case .some(true): return "Sending to iPhone"
        case .some(false): return "iPhone not reachable"
        }
    }

    public static func watchStatus(_ w: WatchWorkout) -> String {
        switch w.phase {
        case .idle: return "Start from Kinetics on your iPhone"
        case .running:
            if let bpm = w.lastBPM { return "\(Int(bpm.rounded())) bpm" }
            return "Measuring…"
        case let .ended(reason):
            switch reason {
            case .phone: return "The session ended"
            case .athlete: return "Stopped"
            case .limit: return "Stopped after 4 hours"
            case .error, .unknown: return "Stopped"
            }
        }
    }
}
