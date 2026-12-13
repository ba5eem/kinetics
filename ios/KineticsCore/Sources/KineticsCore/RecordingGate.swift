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
    /// The server refused the batch as malformed (`400`, `413`, `422`); resending cannot succeed. A bug: stop
    /// rather than record data that will never be accepted.
    case rejectedByServer
    /// Location permission was withdrawn or reduced in Settings.
    case permissionWithdrawn
}

/// What to do with a batch after the server answered.
public enum SendOutcome: Equatable, Sendable {
    case accepted(accepted: Int, duplicates: Int)
    /// P08-M04: the session had ended; the server stored what was measured before the end (`accepted` +
    /// `duplicates`) and refused `afterEnd` samples measured after it. Stop recording; keep uploading.
    case acceptedSessionEnded(accepted: Int, duplicates: Int, afterEnd: Int)
    /// Network error, 5xx, 429 or a proxy problem: keep the samples and try again later.
    case retry
    case stop(StopReason)
}

public enum SendClassifier {
    /// Mirrors `classifySendFailure` in `apps/web/src/lib/publisher.ts`, so the app and the web publisher react
    /// to the server alike. `status` nil means no HTTP answer (offline, timeout, TLS failure).
    public static func classify(status: Int?, body: Data?) -> SendOutcome {
        guard let status else { return .retry }
        switch status {
        case 202:
            if let body, let r = try? JSONDecoder().decode(IngestResponse.self, from: body) {
                if r.sessionEnded == true {
                    return .acceptedSessionEnded(accepted: r.accepted, duplicates: r.duplicates, afterEnd: r.afterEnd ?? 0)
                }
                return .accepted(accepted: r.accepted, duplicates: r.duplicates)
            }
            return .accepted(accepted: 0, duplicates: 0)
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
public struct RecordingGate: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case ready
        case recording(since: Date)
        case stopped(StopReason)
    }

    public private(set) var state: State = .ready
    public let credentialExpiry: Date

    public init(credentialExpiry: Date) { self.credentialExpiry = credentialExpiry }

    /// The person tapped Start. Refused (returns false) after a stop or when the credential has expired.
    public mutating func start(now: Date) -> Bool {
        guard case .ready = state else { return false }
        if now >= credentialExpiry { state = .stopped(.credentialExpired); return false }
        state = .recording(since: now)
        return true
    }

    /// May a fix measured at `now` be recorded? Checks the clock first, so an expired credential stops
    /// recording even while the device is offline and hears nothing from the server.
    public mutating func mayRecord(now: Date) -> Bool {
        guard case .recording = state else { return false }
        if now >= credentialExpiry { state = .stopped(.credentialExpired); return false }
        return true
    }

    /// Applies the server's answer to a batch. Returns the outcome for the uploader.
    @discardableResult
    public mutating func apply(_ outcome: SendOutcome) -> SendOutcome {
        if case .stop(let reason) = outcome { stop(reason) }
        if case .acceptedSessionEnded = outcome { stop(.sessionEnded) }
        return outcome
    }

    public mutating func stop(_ reason: StopReason) {
        if case .stopped = state { return } // the first reason is the one shown
        state = .stopped(reason)
    }

    public var isRecording: Bool { if case .recording = state { true } else { false } }
}

/// Splits queued samples into requests the server accepts: at most `Contract.maxSamplesPerBatch`, in seq order.
public enum BatchPlanner {
    public static func batches(sessionId: String, deviceId: String, samples: [Sample],
                               maxPerBatch: Int = 100) -> [TelemetryBatch] {
        let size = max(1, min(maxPerBatch, Contract.maxSamplesPerBatch))
        let ordered = samples.sorted { $0.seq < $1.seq }
        return stride(from: 0, to: ordered.count, by: size).map {
            TelemetryBatch(sessionId: sessionId, deviceId: deviceId, samples: Array(ordered[$0..<min($0 + size, ordered.count)]))
        }
    }
}
