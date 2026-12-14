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
        /// At most one sample per this many seconds (the device's declared `expectedIntervalS`), on a schedule
        /// (#218): each accepted fix fills one slot of a grid `minSampleInterval` apart, and the next slot opens
        /// `sampleTimingTolerance` early. Early arrivals therefore cannot accumulate: over any span of T seconds at
        /// most ⌊(T + 2 × tolerance) / interval⌋ + 1 samples are kept, so the queue's 43,200 readings cover at least
        /// 43,199 seconds (12 h). After a gap (a fix later than its slot by more than the tolerance) the grid
        /// starts again from that fix.
        public var minSampleInterval: TimeInterval = 1
        /// How early a fix may arrive for its slot and still be taken: Core Location's one-second updates jitter by
        /// a few milliseconds, so a 1 Hz stream is kept whole instead of thinned to every other fix.
        public var sampleTimingTolerance: TimeInterval = 0.05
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
        /// A position delivered more than this many seconds after it was measured is an old cached one: refused
        /// (`FixRejection.stale`), like one measured before Start (#169).
        public var maxFixAge: TimeInterval = 10
        /// While recording with nothing to send, ask the server this often whether the session is still running
        /// (`GET /v1/device/session`), so a coach's end or removal stops recording without waiting for a reading
        /// (#204). A batch the server accepts counts as such an answer.
        public var sessionCheckInterval: TimeInterval = 30
        /// A fix measured more than this many seconds after the moment it is delivered is refused
        /// (`FixRejection.future`, #210): Core Location stamps fixes with this phone's clock, so a later time is a
        /// fault, and accepting it would make every following real fix look out of order.
        public var maxFutureSkew: TimeInterval = 1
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

        public var isStopped: Bool { if case .stopped = self { true } else { false } }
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
        /// left when the person finished before they were sent. Never a sample whose request was still on its way
        /// (that one is `unconfirmed`, #208).
        public var discarded = 0
        /// Samples that were on their way to the server when the person left, with no answer yet: the server may
        /// have stored them. Settled to `sent` or `discarded` if the answer still arrives (#208).
        public var unconfirmed = 0
        /// Fixes not recorded, by reason (inaccurate, simulated, approximate…). Thinned fixes are not counted.
        public var rejected: [FixRejection: Int] = [:]
        /// The last answer from the server was a failure or there is no network: samples stay on the phone.
        public var holding = false
        public var online = true
        /// 0…1, nil when unknown.
        public var battery: Double?
        public var startedAt: Date?
        /// When recording stopped (the time this phone learned of it), so the screen stops counting (#211). nil
        /// while recording, or when the stop time is unknown (a recording restored as already stopped).
        public var stoppedAt: Date?
        /// When the latest recorded fix was **measured** (not when it was delivered): the GPS freshness the screen
        /// shows is based on it (#210).
        public var lastFixAt: Date?
        public var lastSentAt: Date?
        /// The latest accepted horizontal accuracy, metres.
        public var accuracy: Double?
        /// The session ended and the server takes what was measured before the end: uploading continues.
        public var finishingAfterEnd = false
        /// Sending ended for good for this reason (the server refused, or the credential expired), even when
        /// recording had already stopped for another reason (#202). Nothing more is sent.
        public var uploadEnded: StopReason?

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
    /// The next sampling slot (#218); nil: one interval after the last accepted fix (a new grid).
    private var nextSlot: Date?
    private var inFlight: [Int] = []
    private var nextSendAt: Date?
    private var failures = 0
    /// Why sending ended for good, independent of why recording stopped (#202).
    private var uploadEnded: StopReason?
    /// Samples with a sequence number at or above this are not sent until it is raised (#206). nil: no limit.
    public private(set) var sequenceLimit: Int?
    private var nextCheckAt: Date?
    private var checking = false
    /// The latest time this engine was told about (for the stop time, #211).
    private var lastNow: Date?
    /// The request that was on its way when the person finished (#208): its answer, if it still arrives, settles
    /// these samples from `unconfirmed` to `sent` or `discarded`.
    private var finishedInFlight: [Int] = []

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
    /// next sequence number and how it stopped. `durable` is the separate record `RecordingSession` keeps
    /// (`DurableRecordingState`): with it, recording continues only when both records say it was active, and
    /// either one saying it stopped wins (`RecordingRestoration`, #170, #222). A continued recording starts again
    /// at `now`, so nothing measured while the app was not running is recorded; one that had stopped only
    /// finishes uploading, if it may. `minimumNextSeq` is the durable sequence reservation (#206).
    public init(restoring saved: RecordingSnapshot, queue restored: [Sample], now: Date,
                durable: DurableRecordingState.Recording? = nil, minimumNextSeq: Int = 0, config: Config = Config()) {
        self.init(sessionId: saved.sessionId, deviceId: saved.deviceId, credentialExpiry: saved.credentialExpiry,
                  synthetic: saved.synthetic,
                  startingSeq: max(saved.nextSeq, (restored.map(\.seq).max() ?? -1) + 1, minimumNextSeq),
                  config: config)
        // `RecordingJournal.load` returns the queue in order already: sort only when it is not (#233).
        queue = Self.isOrdered(restored) ? restored : restored.sorted { $0.seq < $1.seq }
        // The ordering and thinning watermark survives the restart (#231), also when everything it covered was
        // sent: an identical or older position delivered after the restart is refused (`notNewer`, or thinned),
        // never queued again under a new sequence number. Older snapshots without it fall back to the newest kept
        // reading. GPS freshness (`lastFixAt`) is not restored: the screen waits for a new fix.
        lastAcceptedFix = [saved.lastAcceptedAt, queue.map(\.t).max()].compactMap { $0 }.max()
        lateUpload = saved.lateUpload
        uploadEnded = saved.uploadEnded
        status.uploadEnded = saved.uploadEnded
        status.recorded = saved.recorded
        status.sent = saved.sent
        status.discarded = saved.discarded
        status.queued = queue.count
        status.startedAt = saved.startedAt
        status.finishingAfterEnd = saved.lateUpload
        let decision: RecordingRestoration.Decision
        if let durable {
            decision = RecordingRestoration.decide(snapshotStarted: saved.startedAt != nil, snapshotStop: saved.stopReason,
                                                   durable: durable)
        } else if let reason = saved.stopReason {
            decision = .stopped(reason)
        } else {
            decision = saved.startedAt != nil ? .resume : .notStarted
        }
        switch decision {
        case .stopped(let reason):
            gate = RecordingGate(credentialExpiry: saved.credentialExpiry, stopped: reason)
            if now >= saved.credentialExpiry { closeUpload(.credentialExpired) }
            syncStopped()
        case .resume:
            if canRecordHere, gate.start(now: now) {
                status.phase = .waitingForGPS
                nextSendAt = now
                nextCheckAt = now // ask at once whether the session is still running (#204)
            } else {
                lastNow = now
                syncStopped()
            }
        case .notStarted:
            break
        }
        lastNow = now
    }

    private static func isOrdered(_ samples: [Sample]) -> Bool {
        zip(samples, samples.dropFirst()).allSatisfy { $0.seq < $1.seq }
    }

    /// The time of the latest accepted measurement (the ordering watermark, #231).
    public var lastAcceptedMeasurement: Date? { lastAcceptedFix }

    /// What `RecordingJournal` keeps besides the queue.
    public var snapshot: RecordingSnapshot {
        let stopReason: StopReason? = if case .stopped(let r) = gate.state { r } else { nil }
        return RecordingSnapshot(sessionId: sessionId, deviceId: deviceId, synthetic: synthetic,
                                 credentialExpiry: gate.credentialExpiry, nextSeq: nextSeq, startedAt: status.startedAt,
                                 stopReason: stopReason, lateUpload: lateUpload, recorded: status.recorded,
                                 sent: status.sent, discarded: status.discarded, uploadEnded: uploadEnded,
                                 lastAcceptedAt: lastAcceptedFix)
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
    public var canRecordHere: Bool { mode.usesSensors }

    /// How this app instance takes part in the session (#171).
    public var mode: RecordingMode { RecordingMode(sessionSynthetic: synthetic, simulatorBuild: config.simulatorBuild) }

    /// Whether `start(now:)` would succeed, without changing anything.
    public func canStart(now: Date) -> Bool { canRecordHere && gate.canStart(now: now) }

    /// The person tapped Start. False after any stop, when the credential has expired, or when `canRecordHere`
    /// is false.
    public mutating func start(now: Date) -> Bool {
        guard canRecordHere else { return false }
        lastNow = now
        guard gate.start(now: now) else { syncStopped(); return false }
        status.startedAt = now
        status.phase = .waitingForGPS
        nextSendAt = now.addingTimeInterval(config.sendInterval)
        nextCheckAt = now.addingTimeInterval(config.sessionCheckInterval)
        return true
    }

    /// Stops recording at once. Core Location must be stopped by the caller as soon as `isRecording` is false.
    /// `now` is when the stop happened (for the screen's frozen time); without it, the latest time this engine saw.
    public mutating func stop(_ reason: StopReason, now: Date? = nil) {
        if let now { lastNow = now }
        gate.stop(reason)
        syncStopped()
    }

    /// The person left the summary: whatever is still queued is discarded (and counted). A request still on its
    /// way is not counted as discarded: the server may have stored it, so its samples are `unconfirmed` until an
    /// answer settles them (#208).
    public mutating func finish() {
        if gate.isRecording || gate.state == .ready { stop(.stoppedByPerson) }
        let waiting = Set(inFlight)
        status.discarded += queue.filter { !waiting.contains($0.seq) }.count
        status.unconfirmed += inFlight.count
        finishedInFlight = inFlight
        queue.removeAll(); inFlight.removeAll()
        status.queued = 0
        lateUpload = false
        status.finishingAfterEnd = false
        changes.append(.cleared)
    }

    /// The network path changed. Only a real return (offline → online) tries at once, once; a repeated "online"
    /// (the path monitor reports every interface or route change, for example Wi-Fi to cellular) keeps the
    /// scheduled time, so neither the retry backoff nor the transmission interval can be bypassed (#216).
    public mutating func setOnline(_ online: Bool, now: Date) {
        lastNow = now
        let returned = online && !status.online
        status.online = online
        if returned && !queue.isEmpty { nextSendAt = now } // try at once when the network returns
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

    /// One Core Location fix, delivered at `now`. Checks the gate first: the credential's expiry on this device's
    /// clock, and that the fix was measured inside the authorized interval (at or after Start) and recently
    /// (#169). A refused fix is counted, never queued, and does not move the last accepted time.
    @discardableResult
    public mutating func ingest(_ fix: LocationFix, now: Date, hr: (bpm: Double, source: String)? = nil) -> FixResult {
        lastNow = now
        // A time the wire cannot carry (not finite, outside years 0000–9999) is counted, never queued (#175).
        if gate.isRecording, WireTime.format(fix.timestamp) == nil, gate.mayRecord(now: now) {
            return reject(.invalidTime, now: now)
        }
        // Checked before the ordering watermark moves: a fix from the future or from before Start never makes the
        // following real fixes look out of order (#210).
        switch gate.admit(measuredAt: fix.timestamp, now: now, maxAge: config.maxFixAge, maxAhead: config.maxFutureSkew) {
        case .admitted: break
        case .notRecording: syncStopped(); return .notRecording
        case .beforeStart: return reject(.beforeStart, now: now)
        case .stale: return reject(.stale, now: now)
        case .future: return reject(.future, now: now)
        }
        // The sampling schedule (#218): a fix earlier than its slot (minus the tolerance) is thinned.
        let slot = nextSlot ?? lastAcceptedFix?.addingTimeInterval(config.minSampleInterval)
        if let last = lastAcceptedFix, let slot, fix.timestamp > last,
           fix.timestamp < slot.addingTimeInterval(-config.sampleTimingTolerance) {
            return .thinned
        }
        switch FixMapping.sample(from: fix, seq: nextSeq, previous: lastAcceptedFix, battery: status.battery, hr: hr,
                                   simulatorBuild: config.simulatorBuild) {
        case .failure(let e):
            let result = reject(e.reason, now: now)
            // An approximate fix means the location permission is reduced now: the same rule as the permission
            // event (#173). Counted as a rejection, and recording stops.
            if e.reason == .reducedAccuracy { stop(.permissionWithdrawn) }
            return result
        case .success(let sample):
            let seq = nextSeq
            nextSeq += 1
            lastAcceptedFix = fix.timestamp
            // This fix fills its slot when it is within the tolerance of it; otherwise (the first fix, or one after
            // a gap) the grid starts again from it. Never from the slot of an early fix plus a full interval of
            // its own time, so early arrivals do not add up.
            if let slot, abs(fix.timestamp.timeIntervalSince(slot)) <= config.sampleTimingTolerance {
                nextSlot = slot.addingTimeInterval(config.minSampleInterval)
            } else {
                nextSlot = fix.timestamp.addingTimeInterval(config.minSampleInterval)
            }
            // Freshness follows the measurement, not the delivery: a delayed fix is kept (it is inside the
            // authorized interval and not too old) but does not make GPS look live again (#210).
            status.lastFixAt = max(status.lastFixAt ?? fix.timestamp, fix.timestamp)
            status.accuracy = sample.hAcc
            status.recorded += 1
            queue.append(sample)
            changes.append(.appended(sample))
            trimToCapacity()
            status.queued = queue.count
            refreshGPS(now: now)
            return .recorded(seq: seq)
        }
    }

    private mutating func reject(_ reason: FixRejection, now: Date) -> FixResult {
        status.rejected[reason, default: 0] += 1
        refreshGPS(now: now)
        return .rejected(reason)
    }

    /// Call about once a second: checks the credential's expiry (also while stopped and still uploading: an
    /// expired credential ends sending, #202) and whether GPS has gone quiet.
    public mutating func tick(now: Date) {
        lastNow = now
        if now >= gate.credentialExpiry, gate.state != .ready { expire(now: now); return }
        refreshGPS(now: now)
    }

    /// The location permission as the system reports it now, independent of fix delivery (#173).
    public enum LocationAuthorization: Equatable, Sendable {
        /// When In Use with precise location.
        case precise
        /// Approximate location only (kilometres): useless on a field.
        case reduced
        /// Not allowed (denied, restricted, or Location Services off).
        case denied
    }

    /// The permission changed, or was read again on resumption. Withdrawal **and** reduction stop recording at
    /// once with `permissionWithdrawn` (no later fix or upload is needed); what was measured before is still
    /// uploaded. Restoring precise permission never restarts a stopped recording (a new enrollment is needed).
    public mutating func authorizationChanged(_ authorization: LocationAuthorization, now: Date) {
        guard authorization != .precise, gate.isRecording else { return }
        stop(.permissionWithdrawn, now: now)
    }

    /// The app woke up or came back to the foreground (#173): the clock and the permission are checked at once,
    /// so a deadline that passed while the app was suspended takes effect now, not at the next fix.
    public mutating func reconcile(now: Date, authorization: LocationAuthorization?) {
        tick(now: now)
        if let authorization { authorizationChanged(authorization, now: now) }
    }

    /// The next instant at which the clock alone changes what this recording may do (the credential's expiry),
    /// while recording or uploading; nil when nothing is pending. The app schedules a clock event for it.
    public var nextDeadline: Date? {
        if gate.state == .ready || uploadEnded != nil { return nil }
        if !gate.isRecording && (queue.isEmpty || !mayStillSend) { return nil }
        return gate.credentialExpiry
    }

    private mutating func expire(now: Date) {
        _ = gate.mayRecord(now: now) // stops recording with `credentialExpired` if it was recording
        closeUpload(.credentialExpired)
    }

    // MARK: - Transmission

    /// The next batch to send now, or nil (nothing queued, not due, offline, a batch in flight, the credential
    /// expired, sending ended, or the samples wait for a sequence reservation). The caller must report the answer
    /// with `handle(_:)`.
    public mutating func nextBatch(now: Date) -> TelemetryBatch? {
        lastNow = now
        if now >= gate.credentialExpiry, gate.state != .ready, uploadEnded == nil { expire(now: now) }
        guard inFlight.isEmpty, !queue.isEmpty, status.online, mayStillSend else { return nil }
        let limit = sequenceLimit ?? Int.max
        let sendable = queue.prefix { $0.seq < limit }
        guard !sendable.isEmpty else { return nil }
        // While stopped, drain without waiting for the interval; while recording, keep the transmission rate,
        // except when a full batch is waiting.
        let due = nextSendAt.map { now >= $0 } ?? true
        let catchingUp = sendable.count >= config.maxPerBatch && failures == 0
        guard due || catchingUp || (!gate.isRecording && failures == 0) else { return nil }
        let size = max(1, min(config.maxPerBatch, Contract.maxSamplesPerBatch))
        let samples = Array(sendable.prefix(size))
        inFlight = samples.map(\.seq)
        return TelemetryBatch(sessionId: sessionId, deviceId: deviceId, samples: samples)
    }

    /// The server's answer to the batch from `nextBatch`.
    public mutating func handle(_ outcome: SendOutcome, now: Date) {
        lastNow = now
        if inFlight.isEmpty, !finishedInFlight.isEmpty { settleAfterFinish(outcome); return }
        let sentSeqs = Set(inFlight)
        inFlight.removeAll()
        switch gate.apply(outcome) {
        case .accepted:
            let before = queue.count
            queue.removeAll { sentSeqs.contains($0.seq) }
            let removed = before - queue.count
            status.sent += removed
            changes.append(.removed(sentSeqs.sorted(), sent: removed, discarded: 0))
            status.lastSentAt = now
            status.holding = false
            failures = 0
            nextSendAt = now.addingTimeInterval(config.sendInterval)
            nextCheckAt = now.addingTimeInterval(config.sessionCheckInterval) // the server just said it is running
        case .acceptedSessionEnded(_, _, let afterEnd):
            // Stored: what was measured before the end. Refused: `afterEnd` samples measured after it.
            let before = queue.count
            queue.removeAll { sentSeqs.contains($0.seq) }
            let removed = before - queue.count
            let refused = min(afterEnd, removed)
            status.sent += removed - refused
            status.discarded += refused
            changes.append(.removed(sentSeqs.sorted(), sent: removed - refused, discarded: refused))
            status.lastSentAt = now
            status.holding = false
            failures = 0
            lateUpload = true
            status.finishingAfterEnd = true
            nextSendAt = now
            syncStopped()
        case .retry, .unconfirmed, .clockAhead:
            // Nothing confirmed: the samples stay, with their sequence numbers, for a later try. After a clock
            // refusal recording has stopped (`clockAhead`), but what was measured is kept and offered again: the
            // server accepts it once its clock has caught up with the readings' times (#180).
            failures += 1
            status.holding = true
            let wait = min(config.maxBackoff, config.sendInterval * pow(2, Double(failures - 1)))
            nextSendAt = now.addingTimeInterval(wait)
            if outcome == .clockAhead { syncStopped() }
        case .stop(let reason):
            // A refusal ends sending for good, even after the person stopped or permission was withdrawn: the
            // first stop reason stays the one shown, but nothing is sent again (#202). This also ends a late upload
            // the server had allowed, whatever the refusal (`session_ended`: the rest was measured after the end;
            // `401`/`403`/`4xx`: permission or validity withdrawn), and the rest is discarded and counted (#229).
            closeUpload(reason)
        }
        // Sending may have ended while this batch was on its way (the credential expired): discard the rest now.
        if !mayStillSend { discardUnsendable() }
        // The batch's samples are waiting again (or gone): the limit applies to them too now.
        trimToCapacity()
        status.queued = queue.count
    }

    // MARK: - Session check (#204)

    /// True when the server should be asked whether the session is still running: recording, online, nothing in
    /// flight or waiting to be sent (a batch answers the same question), and the interval has passed. Marks the
    /// check as started; report its answer with `handleSessionCheck`.
    public mutating func sessionCheckDue(now: Date) -> Bool {
        guard !checking, gate.isRecording, status.online, inFlight.isEmpty, queue.isEmpty,
              let at = nextCheckAt, now >= at else { return false }
        checking = true
        return true
    }

    /// The answer to the check from `sessionCheckDue`.
    public mutating func handleSessionCheck(_ check: SessionCheck, now: Date) {
        lastNow = now
        checking = false
        nextCheckAt = now.addingTimeInterval(config.sessionCheckInterval)
        guard case .stop(let reason) = check else { return }
        if reason == .sessionEnded && !queue.isEmpty {
            // Readings measured before the end may still be taken (the server decides by time).
            gate.stop(.sessionEnded)
            lateUpload = true
            status.finishingAfterEnd = true
            nextSendAt = now
            syncStopped()
        } else {
            gate.stop(reason)
            closeUpload(reason)
        }
    }

    // MARK: - Sequence reservation (#206)

    /// Allows sending samples with a sequence number below `limit` (the durably reserved bound).
    public mutating func setSequenceLimit(_ limit: Int?) { sequenceLimit = limit }

    /// The bound a reservation must reach before the waiting samples may all be sent, or nil when none is needed.
    public var reservationNeeded: Int? {
        guard let limit = sequenceLimit, let last = queue.last?.seq, last >= limit else { return nil }
        return max(nextSeq, last + 1)
    }

    // MARK: - Reading

    public var isRecording: Bool { gate.isRecording }

    /// The sequence number the next recorded sample will get; persist it to continue after a restart.
    public var nextSequence: Int { nextSeq }

    /// True while the queue can still reach the server: recording, or stopped for a reason that leaves the
    /// session and credential valid (the person stopped, location permission was withdrawn, or this phone could
    /// not confirm how an interrupted recording ended), and the server has not refused for good.
    public var mayStillSend: Bool {
        if uploadEnded != nil { return false }
        return switch gate.state {
        case .ready: false
        case .recording: true
        case .stopped(let r): r == .stoppedByPerson || r == .permissionWithdrawn || r == .recoveryUncertain
            || r == .clockAhead || r == .locationUnavailable || (r == .sessionEnded && lateUpload)
        }
    }

    /// When the caller should next call `nextBatch`, for scheduling a timer.
    public var nextSendDue: Date? { queue.isEmpty || !mayStillSend ? nil : nextSendAt }

    // MARK: -

    private mutating func refreshGPS(now: Date) {
        guard gate.isRecording else { return }
        // `lastFixAt` is a measurement time: a fix delivered late is as old as its measurement (#210).
        if let last = status.lastFixAt, now.timeIntervalSince(last) < config.gpsStaleAfter {
            status.phase = .recording
        } else {
            status.phase = .waitingForGPS
        }
    }

    private mutating func syncStopped() {
        guard case .stopped(let reason) = gate.state else { return }
        // The moment this engine learned of the stop (#211). Unknown (nil) for a recording restored as stopped.
        if status.stoppedAt == nil, status.startedAt != nil, !status.phase.isStopped { status.stoppedAt = lastNow }
        status.phase = .stopped(reason)
        // The server will refuse these: the session ended or the credential is no longer valid.
        if !mayStillSend { discardUnsendable() }
    }

    /// Ends sending for good (the first reason is kept).
    private mutating func closeUpload(_ reason: StopReason) {
        if uploadEnded == nil { uploadEnded = reason; status.uploadEnded = reason }
        // Terminal for every reason, including a late upload the server had allowed (#229): the flag is persisted
        // false, so a reopened app cannot resume the drain.
        lateUpload = false
        status.finishingAfterEnd = false
        syncStopped()
    }

    /// The queue's limit applies to samples waiting on the phone. Samples in a request on its way stay until the
    /// answer: dropping them would call them unsent while the server may be storing them (#208). The oldest waiting
    /// ones go first, counted as discarded.
    private mutating func trimToCapacity() {
        let waiting = Set(inFlight)
        let excess = queue.count - waiting.count - config.maxQueued
        guard excess > 0 else { return }
        let dropped = Array(queue.lazy.filter { !waiting.contains($0.seq) }.prefix(excess).map(\.seq))
        let droppedSet = Set(dropped)
        queue.removeAll { droppedSet.contains($0.seq) }
        status.discarded += dropped.count
        changes.append(.removed(dropped, sent: 0, discarded: dropped.count))
    }

    /// The answer to the request that was on its way when the person finished (#208). Only the counters change:
    /// the queue is gone and nothing is sent again.
    private mutating func settleAfterFinish(_ outcome: SendOutcome) {
        let n = finishedInFlight.count
        finishedInFlight = []
        switch outcome {
        case .accepted:
            status.sent += n
            status.unconfirmed -= n
        case .acceptedSessionEnded(_, _, let afterEnd):
            let refused = min(afterEnd, n)
            status.sent += n - refused
            status.discarded += refused
            status.unconfirmed -= n
        case .stop, .clockAhead:
            // Refused as a whole: nothing of it was stored.
            status.discarded += n
            status.unconfirmed -= n
        case .retry, .unconfirmed:
            break // still unknown: the server may or may not have stored them
        }
    }

    /// Discards (and counts) what can no longer be sent, except a batch still on its way: its answer decides.
    private mutating func discardUnsendable() {
        let waiting = Set(inFlight)
        let drop = queue.filter { !waiting.contains($0.seq) }
        guard !drop.isEmpty else { status.queued = queue.count; return }
        if waiting.isEmpty {
            changes.append(.cleared)
            queue.removeAll()
        } else {
            changes.append(.removed(drop.map(\.seq), sent: 0, discarded: drop.count))
            queue.removeAll { !waiting.contains($0.seq) }
        }
        status.discarded += drop.count
        status.queued = queue.count
    }
}

/// A kept recording, read and decided away from the main thread (#233): the app runs `prepare` in a background
/// task at launch, shows that it is recovering, and starts no sensor until the result is applied (and the person
/// did not cancel). One expiry-aware decision for every saved state (#232): an interrupted recording, one stopped
/// on this phone and a late upload are all restored through `RecordingEngine(restoring:)`, which never lets an
/// expired pass record or send (what is left is discarded and counted for the receipt).
public struct RecoveredRecording: Sendable {
    public var engine: RecordingEngine
    /// Lines of the queue file that could not be read back (`RecordingJournal.Loaded.unreadableLines`).
    public var unreadableLines: Int
    /// Readings read back from the phone (before the restore decided what may still be sent).
    public var restoredReadings: Int

    /// Recording continues (the app may start location once its own checks pass).
    public var resumesRecording: Bool { engine.isRecording }
    /// Nothing more can be recorded or sent: the receipt, with the counts, and the files are erased.
    public var isFinished: Bool { !engine.isRecording && (engine.pending.isEmpty || !engine.mayStillSend) }

    public static func prepare(journal: RecordingJournal, sessionId: String, deviceId: String,
                               durable: DurableRecordingState, now: Date,
                               config: RecordingEngine.Config = .init()) throws -> RecoveredRecording? {
        guard let loaded = try journal.load(), loaded.snapshot.sessionId == sessionId, loaded.snapshot.deviceId == deviceId,
              loaded.snapshot.startedAt != nil else { return nil }
        let engine = RecordingEngine(restoring: loaded.snapshot, queue: loaded.queue, now: now, durable: durable.recording,
                                     minimumNextSeq: durable.reservedSeq, config: config)
        return RecoveredRecording(engine: engine, unreadableLines: loaded.unreadableLines, restoredReadings: loaded.queue.count)
    }
}

/// A change to the queue, for the journal on disk.
public enum QueueChange: Equatable, Sendable {
    case appended(Sample)
    /// No longer waiting: `sent` were acknowledged by the server, `discarded` were dropped or refused (the counts
    /// cover the listed samples that were waiting, so the journal can rebuild the counters, #225).
    case removed([Int], sent: Int, discarded: Int)
    /// Everything waiting was discarded (and counted as such).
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
    /// Sending ended for good for this reason (#202). Absent in older files.
    public var uploadEnded: StopReason?
    /// When the latest accepted measurement was taken: the ordering and thinning watermark, kept whether or not
    /// that reading was sent since (#231). Absent in older files: the restored queue's newest reading is used.
    public var lastAcceptedAt: Date?
}

/// The words for the recording band, in the same order of importance as the approved design (D-046 §7):
/// waiting for GPS, then data held on the phone, then recording.
///
/// Delivery is said only from the server's acknowledgments and the queue (#211): "sent" means the server confirmed
/// the readings, never that a network path exists. Reachability (`online`, `holding`) only explains a delay.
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

    /// The same words as the approved design (`STOP_TEXT` in `apps/web/src/lib/athlete-flow.ts`) for the reasons
    /// both share; `clockAhead` and `locationUnavailable` exist only in the app.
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
        case .clockAhead: ("This phone's clock is ahead of the server",
                           "The server refused readings timed more than 5 minutes in its future, so recording stopped. The readings stay on this phone and are offered again; check that Date & Time is set automatically in Settings, and tell your coach in case the server's clock is wrong.")
        case .permissionWithdrawn: ("Location access was turned off",
                                    "Recording stopped because Settings no longer allows location.")
        case .locationUnavailable: ("Location stopped working",
                                    "iPhone stopped delivering positions to Kinetics and did not resume, so recording stopped. Readings already taken are still sent. To record again, join with a new code from your coach.")
        case .recoveryUncertain: ("Recording did not continue",
                                  "After the app closed, this phone could not confirm the recording was still meant to run, so it did not start again.")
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
            if s.queued > 0 { return "Sending \(s.queued) readings. \(confirmed(s.sent))" }
            if s.sent == 0 { return "Recording. Nothing has reached your coach yet." }
            return "✓ Sent to your coach"
        case .stopped(let r):
            if r == .sessionEnded && s.finishingAfterEnd && s.queued > 0 {
                return "The session ended while readings were on this phone. Those measured before the end are still uploaded."
            }
            return stopText(r).body
        }
    }

    private static func confirmed(_ n: Int) -> String {
        n == 0 ? "None confirmed by the server yet." : "\(n) confirmed by the server."
    }

    /// Upload progress while stopped and finishing (P08-M04): "Uploading 120 of 400 readings". From the same
    /// counts as the receipt (#235): the total is every reading recorded or restored (sent, waiting, not sent and
    /// unconfirmed), so "All N uploaded" is said only when nothing was dropped, refused or left unanswered.
    public static func upload(_ s: RecordingEngine.Status) -> String {
        let total = s.sent + s.queued + s.discarded + s.unconfirmed
        var extra = ""
        if s.discarded > 0 { extra += " · \(s.discarded) not sent" }
        if s.unconfirmed > 0 { extra += " · \(s.unconfirmed) unconfirmed" }
        if s.queued == 0 {
            if total == 0 { return "Nothing to upload" }
            return extra.isEmpty ? "All \(total) readings uploaded" : "\(s.sent) of \(total) uploaded\(extra)"
        }
        if s.holding || !s.online { return "\(s.sent) of \(total) uploaded · \(s.queued) waiting to retry\(extra)" }
        return "Uploading \(s.sent) of \(total) readings\(extra)"
    }

    /// Why sending ended, when that differs from why recording stopped (#232): for the receipt, so a queue erased
    /// because the pass ran out (or the server refused) is explained, not only counted.
    public static func uploadEndedNote(_ s: RecordingEngine.Status) -> String? {
        guard let ended = s.uploadEnded, case .stopped(let reason) = s.phase, ended != reason else { return nil }
        return "Sending stopped: \(stopTitle(ended))."
    }

    /// What the screen says after the app continued from what it kept on this phone (#235). A line the journal
    /// could not read back may have been a reading or a record that a reading was sent, so a loss is said as "up
    /// to"; "nothing was lost" is said only when every line was read.
    public static func recovery(resumedRecording: Bool, unreadableLines: Int) -> String {
        let what = resumedRecording ? "Continued after the app was closed." : "Upload continued after the app was closed."
        guard unreadableLines > 0 else { return "\(what) Readings kept on this phone were not lost." }
        return "\(what) \(lossText(unreadableLines))"
    }

    /// The historical loss on disk, shown apart from any current storage problem (#235).
    public static func lossText(_ unreadableLines: Int) -> String {
        let n = unreadableLines == 1 ? "1 record" : "\(unreadableLines) records"
        return "\(n) kept on this phone could not be read back after the app closed: up to that many readings may be lost."
    }

    /// Plain words about the connection, for the status rows and VoiceOver. "Connected" is the network path; only
    /// the counts say what the server confirmed (#211).
    public static func connection(_ s: RecordingEngine.Status) -> String {
        if !s.online { return s.queued > 0 ? "Offline · \(s.queued) on phone" : "Offline" }
        if s.holding { return "Server not answering · \(s.queued) on phone" }
        if s.queued > 0 { return "Connected · sending \(s.queued)" }
        return s.sent > 0 ? "Connected · all sent" : "Connected · nothing sent yet"
    }

    /// The Position row (#211): once stopped, location is off, not "searching".
    public static func position(_ s: RecordingEngine.Status) -> String {
        switch s.phase {
        case .ready: return "Not started"
        case .stopped: return "Off · tracking ended"
        case .waitingForGPS: return "Searching"
        case .recording: return s.accuracy.map { "± \(Int($0.rounded())) m" } ?? "Searching"
        }
    }

    /// Seconds to show as the recording's time at `now` (#211): counting while recording, frozen at the stop once
    /// stopped, nil when there is nothing honest to show (not started, or the stop time is unknown).
    public static func elapsed(_ s: RecordingEngine.Status, now: Date) -> TimeInterval? {
        guard let start = s.startedAt else { return nil }
        if s.phase.isStopped { return s.stoppedAt.map { max(0, $0.timeIntervalSince(start)) } }
        return max(0, now.timeIntervalSince(start))
    }

    /// The short line for the Lock Screen and the expanded Dynamic Island, from the same counts (#211).
    public static func activityDetail(_ s: RecordingEngine.Status) -> String {
        switch s.phase {
        case .ready: return "Not started"
        case .stopped: return s.queued > 0 ? "Tracking is off · \(s.queued) readings to upload" : "Tracking is off"
        case .waitingForGPS: return "Nothing recorded until GPS is back"
        case .recording:
            if s.queued > 0 && (!s.online || s.holding) { return "\(s.queued) readings on phone · will upload" }
            if s.queued > 0 { return "Sending \(s.queued) readings" }
            return s.sent > 0 ? "All readings sent" : "Nothing sent yet"
        }
    }
}

/// The Live Activity's content (Lock Screen and Dynamic Island). Deliberately small: no heart rate, no position,
/// no name; only the session, the state in words and counts (D-045). ActivityKit limits content to 4 KB.
public struct RecordingActivityContent: Codable, Equatable, Hashable, Sendable {
    public var title: String
    public var tone: String
    /// The line under the title, from acknowledgments and the queue (#211).
    public var detail: String
    public var queued: Int
    public var startedAt: Date?
    /// When recording stopped, so a stopped activity shows a frozen time, never a ticking one (#211).
    public var stoppedAt: Date?
    public var stopped: Bool

    public init(status: RecordingEngine.Status) {
        let band = RecordingText.band(status)
        title = band.title; tone = band.tone.rawValue
        detail = RecordingText.activityDetail(status)
        queued = status.queued; startedAt = status.startedAt
        stopped = status.phase.isStopped
        stoppedAt = stopped ? status.stoppedAt : nil
    }

    /// Bytes as JSON, to check the ActivityKit limit.
    public var encodedSize: Int { (try? JSONEncoder().encode(self).count) ?? Int.max }

    /// The Live Activity may run at most 8 hours; mark content stale sooner if the app stops updating it.
    public static func staleDate(after now: Date) -> Date { now.addingTimeInterval(120) }

    /// What every presentation (Lock Screen, expanded, compact and minimal Dynamic Island) shows (#215). Content
    /// that went stale never asserts current recording: a question-mark glyph, "Not updated" and no ticking time,
    /// in every mode. A stopped recording shows its frozen time.
    public func presentation(stale: Bool) -> ActivityPresentation {
        if stale && !stopped {
            return ActivityPresentation(glyph: "?", title: "Not updated",
                                        detail: "Not updated recently. Open Kinetics to check.", timerStart: nil,
                                        frozenElapsed: nil, tone: RecordingText.Tone.warn.rawValue)
        }
        let glyph = stopped ? "■" : tone == RecordingText.Tone.warn.rawValue ? "!" : "●"
        let frozen: TimeInterval? = if stopped, let s = startedAt, let e = stoppedAt { max(0, e.timeIntervalSince(s)) } else { nil }
        return ActivityPresentation(glyph: glyph, title: title, detail: detail, timerStart: stopped ? nil : startedAt,
                                    frozenElapsed: frozen, tone: tone)
    }
}

/// One rendering of the Live Activity's content, shared by all its presentations (#215).
public struct ActivityPresentation: Equatable, Sendable {
    /// Never colour alone: a glyph with the words (● recording, ! attention, ■ stopped, ? not current).
    public var glyph: String
    public var title: String
    public var detail: String
    /// Start of a time that counts up, only while the content is current and recording.
    public var timerStart: Date?
    /// A fixed duration to show instead (a stopped recording with a known stop time).
    public var frozenElapsed: TimeInterval?
    public var tone: String
}

/// What the app says about the Lock Screen indicator (#215), from ActivityKit's own state, not from a request that
/// once succeeded.
public enum LockScreenIndicator: Equatable, Sendable {
    /// Recording has not asked for one.
    case notStarted
    /// Live Activities are turned off for Kinetics in Settings.
    case disabled
    /// The request failed (the reason in words).
    case unavailable(String)
    case shown
    /// The system marked the content stale (the app could not update it).
    case stale
    /// The person removed it from the Lock Screen.
    case dismissed
    /// Ended by Kinetics or by the system.
    case ended

    public var text: String {
        switch self {
        case .notStarted: "Not started"
        case .disabled: "Off in Settings (Live Activities)"
        case .unavailable(let why): "Not available (\(why))"
        case .shown: "Shown"
        case .stale: "Shown, but not up to date"
        case .dismissed: "Removed from the Lock Screen"
        case .ended: "Ended"
        }
    }

    /// The joined screen's promise about the Lock Screen (#215): only when Live Activities are allowed.
    public static func joinedPromise(activitiesEnabled: Bool) -> String {
        activitiesEnabled
            ? "The Lock Screen shows that it is recording."
            : "Live Activities are off for Kinetics in Settings, so the Lock Screen will not show the recording. iPhone's location indicator still shows while location is used."
    }
}

/// Runs a `RecordingEngine` against the server: the app calls `fix`, `pump` and `stop`; tests do the same with a
/// fake transport. An actor, so Core Location callbacks and timers cannot race on the engine. It is the one owner
/// of the recording (#170): with a `DurableStateStore` it writes `DurableRecordingState` before recording starts,
/// when recording stops, and before any reading with an unreserved sequence number is sent (#206).
///
/// The actor never holds its state while waiting for the network: while `pump` waits for an answer, `stop`,
/// `tick` and `status` run at once (#203), so the caller can stop the sensors without waiting for an upload.
public actor RecordingSession {
    public private(set) var engine: RecordingEngine
    let client: KineticsClient
    let credential: String
    let journal: RecordingJournal?
    let store: DurableStateStore?
    /// How many sequence numbers one reservation covers (one write per this many readings, not one per reading).
    let reservationBlock: Int
    /// What was last written to `store`.
    public private(set) var durable: DurableRecordingState
    /// The last error writing the journal, shown rather than hidden (for example, the phone's storage is full). It
    /// clears only after a later write rebuilt the files from the current queue.
    public private(set) var storageProblem: String?
    /// The last error writing `DurableRecordingState`: while set, readings above the reservation are not sent and
    /// a stop may not be on record yet (it is written again on the next change).
    public private(set) var stateProblem: String?
    /// The recording was erased from this phone: nothing is written again.
    private var closed = false
    /// Retired (#226): the engine may still be asked for its status, but nothing is persisted or sent.
    public private(set) var retired = false
    /// The person finished (#208): like retired, but the answer to a request that was on its way still settles
    /// the counters (`Status.unconfirmed` → sent or discarded). Nothing is written or sent.
    private var finished = false
    private var stopHandler: (@Sendable (StopReason) -> Void)?
    private var stopReported = false
    /// Recording was running at some point in this process (a stop handler is for a recording that ran).
    private var wasRecording = false

    public init(engine: RecordingEngine, client: KineticsClient, credential: String, journal: RecordingJournal? = nil,
                durable: DurableRecordingState = .init(), store: DurableStateStore? = nil, reservationBlock: Int = 600) {
        var engine = engine
        if store != nil { engine.setSequenceLimit(durable.reservedSeq) }
        self.engine = engine; self.client = client; self.credential = credential; self.journal = journal
        self.durable = durable; self.store = store; self.reservationBlock = max(1, reservationBlock)
        wasRecording = engine.isRecording
    }

    public var status: RecordingEngine.Status { engine.status }

    /// Continues the recording kept in `journal`, or nil when there is none. `unreadableLines` counts readings
    /// that a crash cut short on disk and that are lost. Throws when the files exist but cannot be read now (for
    /// example before the first unlock): nothing is erased then (#224). With a `store`, `durable` decides with the
    /// journal whether recording continues (`RecordingRestoration`).
    public static func restore(from journal: RecordingJournal, client: KineticsClient, credential: String,
                               durable: DurableRecordingState? = nil, store: DurableStateStore? = nil,
                               now: Date = Date(), config: RecordingEngine.Config = .init()) throws
        -> (session: RecordingSession, unreadableLines: Int)? {
        guard let loaded = try journal.load() else { return nil }
        let engine = RecordingEngine(restoring: loaded.snapshot, queue: loaded.queue, now: now,
                                     durable: durable?.recording, minimumNextSeq: durable?.reservedSeq ?? 0, config: config)
        let session = RecordingSession(engine: engine, client: client, credential: credential, journal: journal,
                                       durable: durable ?? .init(), store: store)
        return (session, loaded.unreadableLines)
    }

    /// The person tapped Start. With a store, the active state and a sequence reservation are written first;
    /// when that fails, recording does not start (false, `stateProblem` says why).
    public func start(now: Date = Date()) -> Bool {
        if let store, engine.canStart(now: now) {
            var next = durable
            next.recording = .active(since: now)
            next.reservedSeq = max(next.reservedSeq, engine.nextSequence) + reservationBlock
            do {
                try store.save(next)
            } catch {
                stateProblem = "Could not start: this phone could not save the recording's state (\(error.localizedDescription))."
                return false
            }
            durable = next
            stateProblem = nil
            engine.setSequenceLimit(next.reservedSeq)
        }
        defer { afterChange() }
        return engine.start(now: now)
    }

    @discardableResult
    public func fix(_ fix: LocationFix, now: Date = Date(), hr: (bpm: Double, source: String)? = nil) -> RecordingEngine.FixResult {
        defer { afterChange() }
        return engine.ingest(fix, now: now, hr: hr)
    }
    public func tick(now: Date = Date()) {
        guard !retired else { return }
        engine.tick(now: now); afterChange()
    }
    /// The location permission changed (#173).
    public func authorizationChanged(_ a: RecordingEngine.LocationAuthorization, now: Date = Date()) {
        engine.authorizationChanged(a, now: now); afterChange()
    }
    /// The app woke up or came to the foreground: clock and permission checked at once (#173).
    public func reconcile(now: Date = Date(), authorization: RecordingEngine.LocationAuthorization?) {
        engine.reconcile(now: now, authorization: authorization); afterChange()
    }
    /// Called exactly once, on the actor, when recording stops for any reason (the person, the server, the clock,
    /// the permission). The owner stops Core Location, the background session and Bluetooth there (#173, #240).
    public func onStop(_ handler: @escaping @Sendable (StopReason) -> Void) {
        stopHandler = handler
        reportStopIfNeeded()
    }
    public func setOnline(_ online: Bool, now: Date = Date()) { engine.setOnline(online, now: now) }
    public func setBattery(_ level: Double?) { engine.setBattery(level) }
    public func stop(_ reason: StopReason) { engine.stop(reason); afterChange() }

    /// The person left: discard what is left and erase the recording from this phone. The recording is over: it
    /// writes the stop to the durable record once, then nothing more (#226).
    public func finish() {
        guard !retired else { return } // an earlier finish, reset or retirement already ended it (#226)
        engine.finish()
        reportStopIfNeeded()
        _ = engine.takeChanges()
        closed = true
        eraseFiles()
        syncDurable()
        retired = true
        finished = true
    }

    /// Nothing more will be sent (stopped and empty, or stopped for a reason the server refuses): erase the files.
    public func eraseIfDone() {
        if !retired, !engine.isRecording && (engine.pending.isEmpty || !engine.mayStillSend) {
            _ = engine.takeChanges()
            closed = true
            eraseFiles()
            syncDurable()
            retired = true
        }
    }

    /// This recording is over for this phone (the person left or reset, or another recording is starting): nothing
    /// is written again, and upload answers, ticks or stops that arrive later, even after an `await`, change
    /// nothing on disk or in the durable record (#226). Does not delete anything (see `finish`).
    public func retire() {
        closed = true
        retired = true
        journal?.retire()
    }

    /// True once the recording's files were deleted (and confirmed gone).
    public private(set) var erased = false

    /// Tries again to delete files a previous attempt could not (#230).
    @discardableResult
    public func retryErase() -> Bool {
        guard closed, !erased else { return erased }
        eraseFiles()
        return erased
    }

    private func eraseFiles() {
        guard let journal else { erased = true; return }
        do {
            try journal.erase()
            erased = true
            storageProblem = nil
        } catch {
            erased = false
            storageProblem = "Readings from this session could not be deleted from this phone (\(error)). Kinetics will try again."
        }
    }

    /// Asks the server whether the session is still running when that is due (#204), then sends every batch that
    /// is due, one at a time, until none is. Returns the number of requests made.
    @discardableResult
    public func pump(now: @Sendable () -> Date = { Date() }) async -> Int {
        var requests = 0
        if !retired, engine.sessionCheckDue(now: now()) {
            requests += 1
            let check = await client.checkSession(credential: credential)
            guard !retired else { return requests }
            engine.handleSessionCheck(check, now: now())
            afterChange()
        }
        while !closed {
            reserveIfNeeded()
            guard let batch = engine.nextBatch(now: now()) else { break }
            requests += 1
            let outcome = await client.send(batch, credential: credential)
            // The person left while this answer was on its way: it only settles the counters (#208).
            if finished { engine.handle(outcome, now: now()); break }
            guard !retired else { break } // the recording ended while this answer was on its way (#226)
            engine.handle(outcome, now: now())
            afterChange()
            if outcome == .retry || outcome == .unconfirmed || outcome == .clockAhead { break }
            if requests >= 50 { break } // never spin; the next tick continues
        }
        return requests
    }

    // MARK: -

    private func afterChange() {
        if engine.isRecording { wasRecording = true }
        reportStopIfNeeded()
        persist()
        syncDurable()
    }

    private func reportStopIfNeeded() {
        guard !retired, wasRecording, !stopReported, let reason = engine.gate.stopReason, let stopHandler else { return }
        stopReported = true
        stopHandler(reason)
    }

    /// Writes the terminal decision once recording stopped (retried on every change until it is written).
    private func syncDurable() {
        guard !retired, let store, let reason = engine.gate.stopReason, !durable.isStopped else { return }
        var next = durable
        next.recording = .stopped(reason)
        do {
            try store.save(next)
            durable = next
            stateProblem = nil
        } catch {
            stateProblem = "This phone could not save that recording stopped (\(error.localizedDescription)). It will not start again by itself."
        }
    }

    /// Raises the durable sequence reservation before readings above it can be sent (#206).
    private func reserveIfNeeded() {
        guard !retired, let store, let needed = engine.reservationNeeded else { return }
        var next = durable
        next.reservedSeq = needed + reservationBlock
        do {
            try store.save(next)
            durable = next
            stateProblem = nil
            engine.setSequenceLimit(next.reservedSeq)
        } catch {
            stateProblem = "Readings are kept on this phone but not sent: it could not save its place in the sequence (\(error.localizedDescription))."
        }
    }

    private func persist() {
        guard let journal, !closed else { return }
        do {
            try journal.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending)
            storageProblem = nil
        } catch {
            storageProblem = "Could not save readings on this phone: \(error.localizedDescription)"
        }
    }
}
