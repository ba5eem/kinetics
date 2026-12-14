import Foundation

/// Why recording stopped. The app shows the reason on screen and stops Core Location and Bluetooth at once.
public enum StopReason: String, Equatable, Codable, Sendable {
    /// The person tapped Stop.
    case stoppedByPerson
    /// The coach ended the session (`409 session_ended`), or the session is unknown (`404`).
    case sessionEnded
    /// The credential was refused (`401`/`403`): the coach removed this device, consent was withdrawn, or the
    /// credential expired on the server.
    case credentialRefused
    /// The credential's own expiry time passed on this device's clock.
    case credentialExpired
    /// The server refused the batch as malformed or unacceptable (`400`, `413`, or `422` other than a clock
    /// problem); resending cannot succeed. Native-specific policy (`Fixtures/send-outcomes.json`, #180): the web
    /// publisher drops such a batch and continues, the app stops, because its batches are built and checked by
    /// KineticsCore, so every later batch would be refused the same way. What is queued is discarded and counted.
    case rejectedByServer
    /// The server refused readings timed more than five minutes after its own clock (`422
    /// sample_time_in_future`, #180): this phone's clock (or the server's) is wrong. Recording stops, because every
    /// new reading would be refused too; the readings already taken stay on the phone, unconfirmed, and are offered
    /// again with backoff (they become acceptable as the server's clock catches up), never silently discarded.
    case clockAhead
    /// Core Location stopped delivering positions (its update stream ended or failed) and restarting it a few
    /// times did not help (#209). What was measured before is still uploaded.
    case locationUnavailable
    /// Location permission was withdrawn or reduced in Settings.
    case permissionWithdrawn
    /// After the app was ended, this phone could not confirm that the recording was still meant to continue (its
    /// two records of the recording disagree, or one could not be written). It does not start again by itself;
    /// what was measured before is still uploaded (#170, #222).
    case recoveryUncertain
}

/// What to do with a batch after the server answered.
public enum SendOutcome: Equatable, Sendable {
    case accepted(accepted: Int, duplicates: Int)
    /// P08-M04: the session had ended; the server stored what was measured before the end (`accepted` +
    /// `duplicates`) and refused `afterEnd` samples: measured after the end, or (audit #228) before this device's
    /// authorized interval began (the server's `afterEnd` + `beforeStart`). Stop recording; keep uploading.
    case acceptedSessionEnded(accepted: Int, duplicates: Int, afterEnd: Int)
    /// Network error, 5xx, 429 or a proxy problem: keep the samples and try again later.
    case retry
    /// HTTP 202, but the acknowledgment is missing, malformed, or its counts do not cover exactly the samples
    /// sent. Nothing is confirmed: keep the samples (same sequence numbers) and try again later (#172).
    case unconfirmed
    /// `422 sample_time_in_future`: the batch is refused because of the clock, not its contents. Stop recording
    /// with `StopReason.clockAhead`, keep the samples and try again later (#180).
    case clockAhead
    case stop(StopReason)
}

public enum SendClassifier {
    /// Follows the decision table `Tests/KineticsCoreTests/Fixtures/send-outcomes.json`, which the web
    /// publisher's `classifySendFailure` (`apps/web/src/lib/publisher.ts`) is tested against too (#180). The two
    /// agree except where the table documents a native-specific policy: a malformed or unacceptable batch stops the
    /// app (the web drops that batch and continues), and a clock problem stops recording but keeps the readings
    /// (the web drops the batch). `status` nil means no HTTP answer (offline, timeout, TLS failure). `submitted` is the
    /// number of samples in the batch: a 202 confirms them only when its counts are non-negative and add up to
    /// exactly that number (`accepted + duplicates`, plus `afterEnd` once the session ended), never otherwise.
    public static func classify(status: Int?, body: Data?, submitted: Int) -> SendOutcome {
        guard let status else { return .retry }
        switch status {
        case 202:
            guard submitted > 0, let body, let r = try? JSONDecoder().decode(IngestResponse.self, from: body),
                  r.accepted >= 0, r.duplicates >= 0 else { return .unconfirmed }
            if r.sessionEnded == true {
                let beforeStart = r.beforeStart ?? 0
                guard let afterEnd = r.afterEnd, afterEnd >= 0, beforeStart >= 0,
                      r.accepted + r.duplicates + afterEnd + beforeStart == submitted else { return .unconfirmed }
                return .acceptedSessionEnded(accepted: r.accepted, duplicates: r.duplicates, afterEnd: afterEnd + beforeStart)
            }
            guard r.afterEnd == nil || r.afterEnd == 0, r.beforeStart == nil || r.beforeStart == 0,
                  r.accepted + r.duplicates == submitted else { return .unconfirmed }
            return .accepted(accepted: r.accepted, duplicates: r.duplicates)
        case 422 where body.flatMap({ try? JSONDecoder().decode(APIErrorBody.self, from: $0) })?.error == "sample_time_in_future":
            return .clockAhead
        case 400, 413, 422: return .stop(.rejectedByServer)
        case 401, 403: return .stop(.credentialRefused)
        case 404, 409: return .stop(.sessionEnded)
        default: return .retry
        }
    }
}

/// Decides whether this device may record now. Recording is allowed only between the person's Start and the
/// first stop condition; once stopped it never restarts with the same credential (a new enrollment is needed).
/// This is the app-side half of "tracking ends when the session ends"; the server refuses data after the end
/// regardless (D-041, D-044).
///
/// A gate is a value: a copy is not the recording. The one owner is `RecordingSession`, which writes the state to
/// `DurableRecordingState` before it records and when it stops, so a stopped recording cannot be resumed by a copy
/// or by rebuilding a gate after the app was ended (#170; see `RecordingRestoration`).
public struct RecordingGate: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case ready
        case recording(since: Date)
        case stopped(StopReason)
    }

    /// Whether a measurement may be kept, and if not, why.
    public enum Admission: Equatable, Sendable {
        case admitted
        /// Not started, stopped, or the credential has expired on this device's clock.
        case notRecording
        /// Measured before Start (a cached position delivered late).
        case beforeStart
        /// Measured more than the allowed age before it was delivered.
        case stale
        /// Measured later than it was delivered, beyond the clock tolerance (#210).
        case future
    }

    public private(set) var state: State = .ready
    public let credentialExpiry: Date

    public init(credentialExpiry: Date) { self.credentialExpiry = credentialExpiry }

    /// A gate for a recording that already stopped for `reason` (restored from storage): it never starts again.
    public init(credentialExpiry: Date, stopped reason: StopReason) {
        self.credentialExpiry = credentialExpiry
        state = .stopped(reason)
    }

    /// The person tapped Start. Refused (returns false) after a stop or when the credential has expired.
    public mutating func start(now: Date) -> Bool {
        guard case .ready = state else { return false }
        if now >= credentialExpiry { state = .stopped(.credentialExpired); return false }
        state = .recording(since: now)
        return true
    }

    /// Whether `start(now:)` would succeed, without changing anything.
    public func canStart(now: Date) -> Bool {
        guard case .ready = state else { return false }
        return now < credentialExpiry
    }

    /// Is the gate open at `now` (the current clock, not a measurement's time)? Checks the clock first, so an
    /// expired credential stops recording even while the device is offline and hears nothing from the server.
    public mutating func mayRecord(now: Date) -> Bool {
        guard case .recording = state else { return false }
        if now >= credentialExpiry { state = .stopped(.credentialExpired); return false }
        return true
    }

    /// May a measurement taken at `measuredAt` and delivered at `now` be kept? The gate must be open at `now`, and
    /// the measurement must lie inside the authorized interval: at or after Start (the exact Start instant is
    /// inside), before the credential's expiry, and at most `maxAge` seconds older than `now`. Core Location can
    /// deliver a cached position first; that is refused here and never queued (#169). A measurement more than
    /// `maxAhead` seconds after `now` is refused as `future` (#210): it would otherwise become the ordering
    /// watermark and make every following real fix look out of order.
    public mutating func admit(measuredAt: Date, now: Date, maxAge: TimeInterval, maxAhead: TimeInterval = 1) -> Admission {
        guard mayRecord(now: now), case .recording(let since) = state else { return .notRecording }
        if measuredAt.timeIntervalSince(now) > maxAhead { return .future }
        if measuredAt < since { return .beforeStart }
        if measuredAt >= credentialExpiry { return .notRecording }
        if now.timeIntervalSince(measuredAt) > maxAge { return .stale }
        return .admitted
    }

    /// Applies the server's answer to a batch. Returns the outcome for the uploader.
    @discardableResult
    public mutating func apply(_ outcome: SendOutcome) -> SendOutcome {
        if case .stop(let reason) = outcome { stop(reason) }
        if case .acceptedSessionEnded = outcome { stop(.sessionEnded) }
        if case .clockAhead = outcome { stop(.clockAhead) }
        return outcome
    }

    public mutating func stop(_ reason: StopReason) {
        if case .stopped = state { return } // the first reason is the one shown
        state = .stopped(reason)
    }

    public var isRecording: Bool { if case .recording = state { true } else { false } }

    /// When recording started, while recording.
    public var since: Date? { if case .recording(let d) = state { d } else { nil } }

    /// The reason recording stopped, if it did.
    public var stopReason: StopReason? { if case .stopped(let r) = state { r } else { nil } }
}

/// What must survive the app being ended, kept apart from the recording files (on iOS in the Keychain item with
/// the credential, so it is bound to this enrollment and erased with it). `RecordingSession` writes it **before**
/// recording starts and **when** recording stops, so (#170, #206):
/// - a recording that stopped for any reason is never resumed by a relaunch or a rebuilt gate;
/// - no sequence number below `reservedSeq` is ever given to a new reading, and no reading at or above it is sent
///   before the reservation is saved, so a reading can never reuse a number that already reached the server.
public struct DurableRecordingState: Codable, Equatable, Sendable {
    public enum Recording: Codable, Equatable, Sendable {
        /// Joined, never started.
        case notStarted
        /// Started at `since` and not known to have stopped: if the app was ended, this was an interruption.
        case active(since: Date)
        /// Stopped for good for this enrollment (a terminal decision).
        case stopped(StopReason)
    }

    public var recording: Recording
    /// Exclusive bound: every sequence number below it may already have been sent.
    public var reservedSeq: Int

    public init(recording: Recording = .notStarted, reservedSeq: Int = 0) {
        self.recording = recording; self.reservedSeq = max(0, reservedSeq)
    }

    public var isStopped: Bool { if case .stopped = recording { true } else { false } }
}

/// Writes `DurableRecordingState` (the app: the Keychain; tests: a fake). Must throw when the write did not happen.
public protocol DurableStateStore: Sendable {
    func save(_ state: DurableRecordingState) throws
}

/// The restoration contract after the app was ended (#170, #222). A recording continues by itself only when both
/// independent records say it was active (the journal's snapshot and `DurableRecordingState`); either one saying
/// it stopped wins, with its reason; any disagreement or doubt means it does not record again by itself.
public enum RecordingRestoration {
    public enum Decision: Equatable, Sendable {
        /// Continue recording (an interrupted active recording).
        case resume
        /// Do not record; finish uploading what is kept, if the reason allows. The reason to show.
        case stopped(StopReason)
        /// Never started: nothing to continue.
        case notStarted
    }

    /// `snapshotStop`: the journal's stop reason (nil: it was recording); `snapshotStarted`: whether the journal
    /// records a Start. `durable`: the separate record.
    public static func decide(snapshotStarted: Bool, snapshotStop: StopReason?,
                              durable: DurableRecordingState.Recording) -> Decision {
        if case .stopped(let r) = durable { return .stopped(r) }
        if let r = snapshotStop { return .stopped(r) }
        switch durable {
        case .active: return snapshotStarted ? .resume : .notStarted
        case .notStarted: return snapshotStarted ? .stopped(.recoveryUncertain) : .notStarted
        case .stopped(let r): return .stopped(r)
        }
    }
}

/// How this app instance may take part in a session (#171), decided from the session's `synthetic` flag (from the
/// lookup, then the credential) and whether this is a Simulator build. One rule for every step: permissions,
/// Bluetooth, Start, restoration and the samples' label.
public enum RecordingMode: Equatable, Sendable {
    /// A real phone in a real session: real sensors, after the disclosure, the location permission and Start.
    case physical
    /// The iOS Simulator in a synthetic session: simulated location and strap, every sample labelled synthetic.
    case simulated
    /// A synthetic demonstration on a real phone (or a real session in the Simulator): the join is shown, but no
    /// location or Bluetooth permission is asked, no sensor starts and nothing is recorded. A real measurement is
    /// never relabelled synthetic, and a simulated one never enters a real session.
    case demonstrationOnly

    public init(sessionSynthetic: Bool, simulatorBuild: Bool) {
        switch (sessionSynthetic, simulatorBuild) {
        case (false, false): self = .physical
        case (true, true): self = .simulated
        default: self = .demonstrationOnly
        }
    }

    /// Location, the strap and the watch may be used (in a session, after Start for location).
    public var usesSensors: Bool { self != .demonstrationOnly }
    /// The location permission is asked before joining.
    public var asksLocationPermission: Bool { usesSensors }
    /// Samples carry `synthetic: true`.
    public var labelsSynthetic: Bool { self == .simulated }
}

/// A launch that found a valid pass and no recording to continue (#220): the joined screen says which of the two
/// it was, from the durable record alone, and never starts a sensor by itself. Joining saves the pass before Start,
/// so a pass alone does not mean recording happened. A recording that was waiting for its first fix has a journal
/// and is continued by `RecoveredRecording` instead ("Continued after the app was closed").
public enum JoinedLaunch: Equatable, Sendable {
    /// Joined; Start was never tapped. Nothing was recorded.
    case neverStarted
    /// Start was tapped (the durable record says so) but this phone kept no recording to continue: it cannot know
    /// whether anything was measured before it was closed, and says only what it knows.
    case startedNothingKept

    /// nil for a recording that stopped for good (that pass is cleared, not shown as joined).
    public init?(durable: DurableRecordingState.Recording) {
        switch durable {
        case .notStarted: self = .neverStarted
        case .active: self = .startedNothingKept
        case .stopped: return nil
        }
    }

    public var title: String {
        switch self {
        case .neverStarted: "You're in"
        case .startedNothingKept: "Recording was interrupted"
        }
    }

    /// The explanation for an interruption; nil when there is none (the usual joined text applies).
    public var interruptionText: String? {
        switch self {
        case .neverStarted: nil
        case .startedNothingKept:
            "Kinetics was closed after you tapped Start, and this phone kept no readings from then. Nothing is recorded until you tap Start again, in the same session."
        }
    }
}

/// A queue that cannot be planned into requests (#177): reported before anything is sent, never resolved by sort
/// order.
public enum BatchPlanError: Error, Equatable, Sendable {
    /// Sequence numbers outside `Sample.seqRange`: the server would refuse the whole request.
    case sequenceOutOfRange([Int])
    /// The same sequence number with different contents. The server keeps the first sample it stores for a seq and
    /// discards later ones as duplicates, so both cannot survive: the caller must decide, not the upload order.
    case conflictingDuplicates([Int])
    /// Samples the wire format cannot carry (`Sample.wireProblem`: an invalid time or coordinate pair).
    case invalidSamples([Int])
}

/// Splits queued samples into requests the server accepts: at most `Contract.maxSamplesPerBatch`, in seq order.
///
/// Rules for one queue (#177): an identical repeat of a sample (same seq, same contents) is sent once, which is
/// what resending an already-sent batch means and stays safe; the same seq with different contents is a conflict
/// and nothing is planned; a seq outside the wire range is refused before upload. All three are checked across the
/// whole queue, so a batch split cannot hide a conflict.
public enum BatchPlanner {
    public static func batches(sessionId: String, deviceId: String, samples: [Sample],
                               maxPerBatch: Int = 100) throws(BatchPlanError) -> [TelemetryBatch] {
        let size = max(1, min(maxPerBatch, Contract.maxSamplesPerBatch))
        let outOfRange = samples.map(\.seq).filter { !Sample.seqRange.contains($0) }
        if !outOfRange.isEmpty { throw .sequenceOutOfRange(Array(Set(outOfRange)).sorted()) }
        let invalid = samples.filter { $0.wireProblem != nil }.map(\.seq)
        if !invalid.isEmpty { throw .invalidSamples(Array(Set(invalid)).sorted()) }
        var bySeq: [Int: Sample] = [:]
        var conflicts = Set<Int>()
        for s in samples {
            if let seen = bySeq[s.seq] {
                if seen != s { conflicts.insert(s.seq) }
            } else {
                bySeq[s.seq] = s
            }
        }
        if !conflicts.isEmpty { throw .conflictingDuplicates(conflicts.sorted()) }
        let ordered = bySeq.values.sorted { $0.seq < $1.seq }
        return stride(from: 0, to: ordered.count, by: size).map {
            TelemetryBatch(sessionId: sessionId, deviceId: deviceId, samples: Array(ordered[$0..<min($0 + size, ordered.count)]))
        }
    }
}
