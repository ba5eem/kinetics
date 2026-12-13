import Foundation

/// The recording rules of the athlete app (P08-M03, D-047), as a value type with explicit time, so every rule is
/// unit-tested on Linux. The app feeds it Core Location fixes, battery and connection changes, and asks it for
/// batches to send; `RecordingSession` (below) does that with a real client.
///
/// Rates are separate (CLAUDE.md): the *sampling* rate is what Core Location delivers (about 1 Hz with the
/// fitness configuration), thinned to at most one sample per `minSampleInterval`; the *transmission* rate is one
/// batch every `sendInterval` (more often only while catching up); the screen renders on its own schedule.
public struct RecordingEngine: Sendable {
    public struct Config: Equatable, Sendable {
        /// At most one sample per this many seconds (the device's declared `expectedIntervalS`).
        public var minSampleInterval: TimeInterval = 1
        /// A batch every this many seconds while recording.
        public var sendInterval: TimeInterval = 2
        /// Samples per request; the server accepts up to `Contract.maxSamplesPerBatch`.
        public var maxPerBatch: Int = 100
        /// Without an accepted fix for this long, the app says it is waiting for GPS instead of recording.
        public var gpsStaleAfter: TimeInterval = 10
        /// Samples kept on the phone while they cannot be sent: 12 hours at one per second (about 13 MB in the
        /// journal, measured in the tests), the longest a device credential can last by default. When full, the
        /// oldest are dropped and counted as discarded, never hidden.
        public var maxQueued: Int = 43_200
        /// Longest wait between retries after network or server trouble.
        public var maxBackoff: TimeInterval = 60
        /// The app runs in the iOS Simulator: its simulated locations are recorded, labelled synthetic, and only
        /// into a synthetic session. A real device records only real measurements, only into a real session.
        public var simulatorBuild = false
        public init() {}
    }

    /// What the screen and the Lock Screen show. Status is never colour alone: `title` carries it in words.
    public enum Phase: Equatable, Sendable {
        /// Enrolled, not started (the person has not tapped Start).
        case ready
        /// Started, but no usable fix recently: nothing is being recorded.
        case waitingForGPS
        case recording
        /// Stopped; queued samples may still be sending if `Status.queued > 0` and the reason allows it.
        case stopped(StopReason)
    }

    public struct Status: Equatable, Sendable {
        public var phase: Phase
        /// Samples recorded on this phone since Start.
        public var recorded = 0
        /// Samples the server confirmed (accepted or duplicate).
        public var sent = 0
        /// Samples waiting on this phone.
        public var queued = 0
        /// Samples that will never be sent: refused after the session ended, dropped when the queue was full, or
        /// left when the person finished before they were sent.
        public var discarded = 0
        /// Fixes not recorded, by reason (inaccurate, simulated, approximate…). Thinned fixes are not counted.
        public var rejected: [FixRejection: Int] = [:]
        /// The last answer from the server was a failure or there is no network: samples stay on the phone.
        public var holding = false
        public var online = true
        /// 0…1, nil when unknown.
        public var battery: Double?
        public var startedAt: Date?
        public var lastFixAt: Date?
        public var lastSentAt: Date?
        /// The latest accepted horizontal accuracy, metres.
        public var accuracy: Double?
        /// The session ended and the server takes what was measured before the end: uploading continues.
        public var finishingAfterEnd = false

        public init(phase: Phase) { self.phase = phase }
    }

    public let sessionId: String
    public let deviceId: String
    /// The session is a synthetic demonstration (from the credential).
    public let synthetic: Bool
    public let config: Config
    public private(set) var gate: RecordingGate
    public private(set) var status = Status(phase: .ready)

    private var queue: [Sample] = []
    private var nextSeq = 0
    /// The server said the session ended but takes what was measured before it (P08-M04).
    private var lateUpload = false
    private var changes: [QueueChange] = []
    private var lastAcceptedFix: Date?
    private var inFlight: [Int] = []
    private var nextSendAt: Date?
    private var failures = 0

    /// `startingSeq`: the next sequence number when a recording continues after the app was restarted, so no
    /// number is reused (the server keeps the first sample with a given seq and discards later ones).
    public init(sessionId: String, deviceId: String, credentialExpiry: Date, synthetic: Bool = false,
                startingSeq: Int = 0, config: Config = Config()) {
        self.sessionId = sessionId; self.deviceId = deviceId; self.synthetic = synthetic; self.config = config
        nextSeq = max(0, startingSeq)
        gate = RecordingGate(credentialExpiry: credentialExpiry)
    }

    public init?(credential: DeviceCredential, startingSeq: Int = 0, config: Config = Config()) {
        guard let expiry = credential.expiry else { return nil }
        self.init(sessionId: credential.sessionId, deviceId: credential.deviceId, credentialExpiry: expiry,
                  synthetic: credential.synthetic, startingSeq: startingSeq, config: config)
    }

    /// Continues a recording after the app was ended (P08-M04), from what `RecordingJournal` kept: the queue, the
    /// next sequence number and how it stopped. A recording that had not stopped starts again at `now` (the gate
    /// still checks the credential's expiry); one that had stopped only finishes uploading, if it may.
    public init(restoring saved: RecordingSnapshot, queue restored: [Sample], now: Date, config: Config = Config()) {
        self.init(sessionId: saved.sessionId, deviceId: saved.deviceId, credentialExpiry: saved.credentialExpiry,
                  synthetic: saved.synthetic, startingSeq: max(saved.nextSeq, (restored.map(\.seq).max() ?? -1) + 1),
                  config: config)
        queue = restored.sorted { $0.seq < $1.seq }
        lateUpload = saved.lateUpload
        status.recorded = saved.recorded
        status.sent = saved.sent
        status.discarded = saved.discarded
        status.queued = queue.count
        status.startedAt = saved.startedAt
        status.finishingAfterEnd = saved.lateUpload
        if let reason = saved.stopReason {
            _ = gate.start(now: min(now, saved.credentialExpiry.addingTimeInterval(-1)))
            gate.stop(reason)
            syncStopped()
        } else if saved.startedAt != nil {
            if canRecordHere, gate.start(now: now) {
                status.phase = .waitingForGPS
                nextSendAt = now
            } else {
                syncStopped()
            }
        }
    }

    /// What `RecordingJournal` keeps besides the queue.
    public var snapshot: RecordingSnapshot {
        let stopReason: StopReason? = if case .stopped(let r) = gate.state { r } else { nil }
        return RecordingSnapshot(sessionId: sessionId, deviceId: deviceId, synthetic: synthetic,
                                 credentialExpiry: gate.credentialExpiry, nextSeq: nextSeq, startedAt: status.startedAt,
                                 stopReason: stopReason, lateUpload: lateUpload, recorded: status.recorded,
                                 sent: status.sent, discarded: status.discarded)
    }

    /// Queue changes since the last call, for `RecordingJournal`.
    public mutating func takeChanges() -> [QueueChange] {
        defer { changes.removeAll() }
        return changes
    }

    /// The samples waiting on this phone, oldest first.
    public var pending: [Sample] { queue }

    // MARK: - Person and system events

    /// A real phone never sends its location into a synthetic demonstration session (the server would refuse
    /// it, and the session's data must stay synthetic); the Simulator records only into one.
    public var canRecordHere: Bool { synthetic == config.simulatorBuild }

    /// The person tapped Start. False after any stop, when the credential has expired, or when `canRecordHere`
    /// is false.
    public mutating func start(now: Date) -> Bool {
        guard canRecordHere else { return false }
        guard gate.start(now: now) else { syncStopped(); return false }
        status.startedAt = now
        status.phase = .waitingForGPS
        nextSendAt = now.addingTimeInterval(config.sendInterval)
        return true
    }

    /// Stops recording at once. Core Location must be stopped by the caller as soon as `isRecording` is false.
    public mutating func stop(_ reason: StopReason) {
        gate.stop(reason)
        syncStopped()
    }

    /// The person left the summary: whatever is still queued is discarded (and counted).
    public mutating func finish() {
        if gate.isRecording || gate.state == .ready { stop(.stoppedByPerson) }
        status.discarded += queue.count
        queue.removeAll(); inFlight.removeAll()
        status.queued = 0
        lateUpload = false
        status.finishingAfterEnd = false
        changes.append(.cleared)
    }

    public mutating func setOnline(_ online: Bool, now: Date) {
        status.online = online
        if online && !queue.isEmpty { nextSendAt = now } // try at once when the network returns
    }

    /// `UIDevice.batteryLevel`: negative means unknown.
    public mutating func setBattery(_ level: Double?) {
        status.battery = level.flatMap { $0.isFinite && (0...1).contains($0) ? $0 : nil }
    }

    // MARK: - Measurements

    public enum FixResult: Equatable, Sendable {
        case recorded(seq: Int)
        /// Not recorded: within `minSampleInterval` of the previous sample.
        case thinned
        case rejected(FixRejection)
        /// Not recording (not started, or stopped): the fix is dropped and nothing is kept.
        case notRecording
    }

    /// One Core Location fix. Checks the gate (and the credential's expiry on this device's clock) first.
    @discardableResult
    public mutating func ingest(_ fix: LocationFix, now: Date, hr: (bpm: Double, source: String)? = nil) -> FixResult {
        guard gate.mayRecord(now: now) else { syncStopped(); return .notRecording }
        if let last = lastAcceptedFix, fix.timestamp > last,
           fix.timestamp.timeIntervalSince(last) < config.minSampleInterval - 0.05 {
            return .thinned
        }
        switch FixMapping.sample(from: fix, seq: nextSeq, previous: lastAcceptedFix, battery: status.battery, hr: hr,
                                   simulatorBuild: config.simulatorBuild) {
        case .failure(let e):
            status.rejected[e.reason, default: 0] += 1
            refreshGPS(now: now)
            return .rejected(e.reason)
        case .success(let sample):
            let seq = nextSeq
            nextSeq += 1
            lastAcceptedFix = fix.timestamp
            status.lastFixAt = now
            status.accuracy = sample.hAcc
            status.recorded += 1
            queue.append(sample)
            changes.append(.appended(sample))
            if queue.count > config.maxQueued {
                let drop = queue.count - config.maxQueued
                let dropped = queue.prefix(drop).map(\.seq)
                queue.removeFirst(drop)
                inFlight.removeAll { dropped.contains($0) }
                status.discarded += drop
                changes.append(.removed(dropped))
            }
            status.queued = queue.count
            status.phase = .recording
            return .recorded(seq: seq)
        }
    }

    /// Call about once a second: checks the credential's expiry and whether GPS has gone quiet.
    public mutating func tick(now: Date) {
        if gate.isRecording, !gate.mayRecord(now: now) { syncStopped(); return }
        refreshGPS(now: now)
    }

    // MARK: - Transmission

    /// The next batch to send now, or nil (nothing queued, not due, offline, a batch in flight, or the stop
    /// reason means the server will refuse it). The caller must report the answer with `handle(_:)`.
    public mutating func nextBatch(now: Date) -> TelemetryBatch? {
        guard inFlight.isEmpty, !queue.isEmpty, status.online, mayStillSend else { return nil }
        // While stopped, drain without waiting for the interval; while recording, keep the transmission rate,
        // except when a full batch is waiting.
        let due = nextSendAt.map { now >= $0 } ?? true
        let catchingUp = queue.count >= config.maxPerBatch && failures == 0
        guard due || catchingUp || (!gate.isRecording && failures == 0) else { return nil }
        let size = max(1, min(config.maxPerBatch, Contract.maxSamplesPerBatch))
        let samples = Array(queue.prefix(size))
        inFlight = samples.map(\.seq)
        return TelemetryBatch(sessionId: sessionId, deviceId: deviceId, samples: samples)
    }

    /// The server's answer to the batch from `nextBatch`.
    public mutating func handle(_ outcome: SendOutcome, now: Date) {
        let sentSeqs = Set(inFlight)
        inFlight.removeAll()
        switch gate.apply(outcome) {
        case .accepted:
            let before = queue.count
            queue.removeAll { sentSeqs.contains($0.seq) }
            status.sent += before - queue.count
            changes.append(.removed(sentSeqs.sorted()))
            status.lastSentAt = now
            status.holding = false
            failures = 0
            nextSendAt = now.addingTimeInterval(config.sendInterval)
        case .acceptedSessionEnded(_, _, let afterEnd):
            // Stored: what was measured before the end. Refused: `afterEnd` samples measured after it.
            let before = queue.count
            queue.removeAll { sentSeqs.contains($0.seq) }
            let removed = before - queue.count
            let refused = min(afterEnd, removed)
            status.sent += removed - refused
            status.discarded += refused
            changes.append(.removed(sentSeqs.sorted()))
            status.lastSentAt = now
            status.holding = false
            failures = 0
            lateUpload = true
            status.finishingAfterEnd = true
            nextSendAt = now
            syncStopped()
        case .retry:
            failures += 1
            status.holding = true
            let wait = min(config.maxBackoff, config.sendInterval * pow(2, Double(failures - 1)))
            nextSendAt = now.addingTimeInterval(wait)
        case .stop(let reason):
            // After a late upload, `session_ended` means the rest was measured after the end: discard it.
            if reason == .sessionEnded { lateUpload = false; status.finishingAfterEnd = false }
            syncStopped()
        }
        status.queued = queue.count
    }

    // MARK: - Reading

    public var isRecording: Bool { gate.isRecording }

    /// The sequence number the next recorded sample will get; persist it to continue after a restart.
    public var nextSequence: Int { nextSeq }

    /// True while the queue can still reach the server: recording, or stopped for a reason that leaves the
    /// session and credential valid (the person stopped, or location permission was withdrawn).
    public var mayStillSend: Bool {
        switch gate.state {
        case .ready: false
        case .recording: true
        case .stopped(let r): r == .stoppedByPerson || r == .permissionWithdrawn || (r == .sessionEnded && lateUpload)
        }
    }

    /// When the caller should next call `nextBatch`, for scheduling a timer.
    public var nextSendDue: Date? { queue.isEmpty || !mayStillSend ? nil : nextSendAt }

    // MARK: -

    private mutating func refreshGPS(now: Date) {
        guard gate.isRecording else { return }
        if let last = status.lastFixAt, now.timeIntervalSince(last) < config.gpsStaleAfter {
            status.phase = .recording
        } else {
            status.phase = .waitingForGPS
        }
    }

    private mutating func syncStopped() {
        guard case .stopped(let reason) = gate.state else { return }
        status.phase = .stopped(reason)
        if !mayStillSend {
            // The server will refuse these: the session ended or the credential is no longer valid.
            if !queue.isEmpty { changes.append(.cleared) }
            status.discarded += queue.count
            queue.removeAll(); inFlight.removeAll()
            status.queued = 0
        }
    }
}

/// A change to the queue, for the journal on disk.
public enum QueueChange: Equatable, Sendable {
    case appended(Sample)
    /// Sent (acknowledged by the server) or dropped: no longer waiting.
    case removed([Int])
    case cleared
}

/// What is kept on disk besides the queue, to continue after the app was ended.
public struct RecordingSnapshot: Codable, Equatable, Sendable {
    public var sessionId: String
    public var deviceId: String
    public var synthetic: Bool
    public var credentialExpiry: Date
    public var nextSeq: Int
    public var startedAt: Date?
    public var stopReason: StopReason?
    public var lateUpload: Bool
    public var recorded: Int
    public var sent: Int
    public var discarded: Int
}

/// The words for the recording band, in the same order of importance as the approved design (D-046 §7):
/// waiting for GPS, then data held on the phone, then recording.
public enum RecordingText {
    public enum Tone: String, Sendable { case ok, warn, stopped }

    public static func band(_ s: RecordingEngine.Status) -> (title: String, tone: Tone) {
        switch s.phase {
        case .ready: return ("Ready to start", .warn)
        case .waitingForGPS: return ("Waiting for GPS", .warn)
        case .recording:
            if s.queued > 0 && (!s.online || s.holding) { return ("Recording · on phone", .warn) }
            return ("Recording", .ok)
        case .stopped(let r): return (stopTitle(r), .stopped)
        }
    }

    /// The same words as the approved design (`STOP_TEXT` in `apps/web/src/lib/athlete-flow.ts`).
    public static func stopTitle(_ r: StopReason) -> String { stopText(r).title }

    public static func stopText(_ r: StopReason) -> (title: String, body: String) {
        switch r {
        case .stoppedByPerson: ("You stopped sharing", "This phone stopped recording when you asked.")
        case .sessionEnded: ("Your coach ended the session", "This phone stopped recording when the session ended.")
        case .credentialRefused: ("Your coach removed this phone",
                                  "The server no longer accepts readings from this phone, so recording stopped.")
        case .credentialExpired: ("This phone's permission to join ran out", "Recording stopped at the time the coach set.")
        case .rejectedByServer: ("The server refused the readings",
                                 "Recording stopped because the server cannot accept what this phone sends. Tell your coach.")
        case .permissionWithdrawn: ("Location access was turned off",
                                    "Recording stopped because Settings no longer allows location.")
        }
    }

    /// The line under the band title (D-046 §7).
    public static func detail(_ s: RecordingEngine.Status) -> String {
        switch s.phase {
        case .ready: return "Nothing is recorded until you tap Start."
        case .waitingForGPS:
            return s.lastFixAt == nil
                ? "Stay outdoors, away from buildings. Nothing is recorded until the position is good."
                : "Position lost. Nothing is recorded until it is back."
        case .recording:
            if s.queued > 0 && (!s.online || s.holding) { return "\(s.queued) readings kept on this phone until it can send." }
            return "✓ Sent to your coach"
        case .stopped(let r):
            if r == .sessionEnded && s.finishingAfterEnd && s.queued > 0 {
                return "The session ended while readings were on this phone. Those measured before the end are still uploaded."
            }
            return stopText(r).body
        }
    }

    /// Upload progress while stopped and finishing (P08-M04): "Uploading 120 of 400 readings".
    public static func upload(_ s: RecordingEngine.Status) -> String {
        let total = s.sent + s.queued
        if s.queued == 0 { return "All \(total) readings uploaded" }
        return "Uploading \(s.sent) of \(total) readings"
    }

    /// Plain words about the connection, for the status rows and VoiceOver.
    public static func connection(_ s: RecordingEngine.Status) -> String {
        if !s.online { return s.queued > 0 ? "Offline · \(s.queued) on phone" : "Offline" }
        if s.holding { return "Server not answering · \(s.queued) on phone" }
        return s.queued > 0 ? "Connected · sending \(s.queued)" : "Connected · all sent"
    }
}

/// The Live Activity's content (Lock Screen and Dynamic Island). Deliberately small: no heart rate, no position,
/// no name; only the session, the state in words and counts (D-045). ActivityKit limits content to 4 KB.
public struct RecordingActivityContent: Codable, Equatable, Hashable, Sendable {
    public var title: String
    public var tone: String
    public var queued: Int
    public var startedAt: Date?
    public var stopped: Bool

    public init(status: RecordingEngine.Status) {
        let band = RecordingText.band(status)
        title = band.title; tone = band.tone.rawValue
        queued = status.queued; startedAt = status.startedAt
        if case .stopped = status.phase { stopped = true } else { stopped = false }
    }

    /// Bytes as JSON, to check the ActivityKit limit.
    public var encodedSize: Int { (try? JSONEncoder().encode(self).count) ?? Int.max }

    /// The Live Activity may run at most 8 hours; mark content stale sooner if the app stops updating it.
    public static func staleDate(after now: Date) -> Date { now.addingTimeInterval(120) }
}

/// Runs a `RecordingEngine` against the server: the app calls `fix`, `pump` and `stop`; tests do the same with a
/// fake transport. An actor, so Core Location callbacks and timers cannot race on the engine.
public actor RecordingSession {
    public private(set) var engine: RecordingEngine
    let client: KineticsClient
    let credential: String
    let journal: RecordingJournal?
    /// The last error writing the journal, shown rather than hidden (for example, the phone's storage is full).
    public private(set) var storageProblem: String?

    public init(engine: RecordingEngine, client: KineticsClient, credential: String, journal: RecordingJournal? = nil) {
        self.engine = engine; self.client = client; self.credential = credential; self.journal = journal
    }

    public var status: RecordingEngine.Status { engine.status }

    /// Continues the recording kept in `journal`, or nil when there is none. `unreadableLines` counts readings
    /// that a crash cut short on disk and that are lost.
    public static func restore(from journal: RecordingJournal, client: KineticsClient, credential: String,
                               now: Date = Date(), config: RecordingEngine.Config = .init()) throws
        -> (session: RecordingSession, unreadableLines: Int)? {
        guard let loaded = try journal.load() else { return nil }
        let engine = RecordingEngine(restoring: loaded.snapshot, queue: loaded.queue, now: now, config: config)
        let session = RecordingSession(engine: engine, client: client, credential: credential, journal: journal)
        return (session, loaded.unreadableLines)
    }

    public func start(now: Date = Date()) -> Bool { defer { persist() }; return engine.start(now: now) }
    @discardableResult
    public func fix(_ fix: LocationFix, now: Date = Date(), hr: (bpm: Double, source: String)? = nil) -> RecordingEngine.FixResult {
        defer { persist() }
        return engine.ingest(fix, now: now, hr: hr)
    }
    public func tick(now: Date = Date()) { engine.tick(now: now); persist() }
    public func setOnline(_ online: Bool, now: Date = Date()) { engine.setOnline(online, now: now) }
    public func setBattery(_ level: Double?) { engine.setBattery(level) }
    public func stop(_ reason: StopReason) { engine.stop(reason); persist() }

    /// The person left: discard what is left and erase the recording from this phone.
    public func finish() {
        engine.finish()
        _ = engine.takeChanges()
        journal?.erase()
    }

    /// Nothing more will be sent (stopped and empty, or stopped for a reason the server refuses): erase the files.
    public func eraseIfDone() {
        if !engine.isRecording && (engine.pending.isEmpty || !engine.mayStillSend) {
            _ = engine.takeChanges()
            journal?.erase()
        }
    }

    /// Sends every batch that is due, one at a time, until none is. Returns the number of requests made.
    @discardableResult
    public func pump(now: @Sendable () -> Date = { Date() }) async -> Int {
        var requests = 0
        while let batch = engine.nextBatch(now: now()) {
            requests += 1
            let outcome = await client.send(batch, credential: credential)
            engine.handle(outcome, now: now())
            persist()
            if case .retry = outcome { break }
            if requests >= 50 { break } // never spin; the next tick continues
        }
        return requests
    }

    private func persist() {
        guard let journal else { return }
        do {
            try journal.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending)
            storageProblem = nil
        } catch {
            storageProblem = "Could not save readings on this phone: \(error.localizedDescription)"
        }
    }
}
