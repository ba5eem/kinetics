import Foundation

// The steps between a code lookup and a device credential, as values with explicit time, so the app's join flow is
// tested on Linux (#181, #182, #213, #214).

/// One looked-up code: the code exactly as it was looked up, with the server's answer for it (#182). Code, lookup
/// and disclosure cannot be changed apart from each other; a new code or a new lookup is a new review.
public struct EnrollmentReview: Equatable, Sendable {
    /// Normalized, as sent.
    public let code: String
    public let lookup: CodeLookup

    public init(code: String, lookup: CodeLookup) {
        self.code = EnrollmentCode.normalize(code); self.lookup = lookup
    }

    /// The adult self-test confirmation is needed for a real session without a season (adult developer tests).
    public var needsAdultSelfTest: Bool { lookup.mode == .participants && !lookup.synthetic }

    /// Who would be submitted for this selection, bound to this code and this disclosure version. Fields that do
    /// not apply to the code's kind are left out, exactly as they would be sent.
    public func identity(athleteId: String? = nil, label: String = "", marker: String = "",
                         confirmedInvitee: Bool = false) -> DisclosureConsent.Identity {
        let roster = lookup.kind == .session_code && lookup.mode == .roster
        let participants = lookup.kind == .session_code && lookup.mode == .participants
        return DisclosureConsent.Identity(code: code, disclosureVersion: lookup.disclosure.version,
                                          athleteId: roster ? athleteId : nil,
                                          label: participants ? label : "", marker: participants ? marker : "",
                                          confirmedInvitee: lookup.kind == .invite && confirmedInvitee)
    }
}

/// An enrollment the person reviewed and confirmed (#182): the code, the person, the disclosure version shown and
/// the adult confirmation where it applies, checked together against one `EnrollmentReview` and the answers given
/// for that exact identity. A `ClaimRequest` can only be built from one of these.
public struct ReviewedEnrollment: Equatable, Sendable {
    public enum Problem: Error, Equatable, Sendable {
        /// The identity is for another code or another disclosure version (a new code or an updated disclosure).
        case codeOrDisclosureChanged
        /// The answers were given for another person (or none were given).
        case identityChanged
        case notAgreed
        case adultConfirmationMissing
        case inviteeNotConfirmed
        case noRosterChoice
        /// The roster entry is not one the lookup offered.
        case unknownRosterEntry
        /// A name (1–60) and a marker (1–3) are both needed, measured as the server measures them (`ParticipantFields`).
        case participantIncomplete
    }

    public let code: String
    public let disclosureVersion: String
    public let adultSelfTest: Bool
    public let athleteId: String?
    public let participant: Participant?

    public init(review: EnrollmentReview, identity: DisclosureConsent.Identity, consent: DisclosureConsent) throws(Problem) {
        let lookup = review.lookup
        guard identity.code == review.code, identity.disclosureVersion == lookup.disclosure.version else {
            throw .codeOrDisclosureChanged
        }
        // Only the fields that apply to this kind of code, exactly as `review.identity` builds them.
        guard identity == review.identity(athleteId: identity.athleteId, label: identity.label, marker: identity.marker,
                                          confirmedInvitee: identity.confirmedInvitee) else { throw .identityChanged }
        guard consent.givenFor == identity else { throw .identityChanged }
        guard consent.agreed else { throw .notAgreed }
        if review.needsAdultSelfTest && !consent.adultSelfTest { throw .adultConfirmationMissing }
        var athleteId: String?
        var participant: Participant?
        switch (lookup.kind, lookup.mode) {
        case (.invite, _):
            guard identity.confirmedInvitee else { throw .inviteeNotConfirmed }
        case (.session_code, .roster):
            guard let id = identity.athleteId else { throw .noRosterChoice }
            guard lookup.choices.contains(where: { $0.athleteId == id }) else { throw .unknownRosterEntry }
            athleteId = id
        case (.session_code, .participants):
            guard ParticipantFields.problem(.label, identity.label) == nil,
                  ParticipantFields.problem(.marker, identity.marker) == nil else {
                throw .participantIncomplete
            }
            participant = Participant(label: identity.label, marker: identity.marker)
        }
        code = review.code
        disclosureVersion = lookup.disclosure.version
        adultSelfTest = review.needsAdultSelfTest
        self.athleteId = athleteId
        self.participant = participant
    }
}

/// The name and marker a participant types (session codes without a season), checked exactly as the server's
/// claim schema checks them (#219): `z.string().trim().min(1).max(n)`, with JavaScript's `trim()` white space and
/// zod 4.6's length, which counts Unicode code points (so "é" typed either way, or one emoji, is one; a flag is two).
/// The shared fixture `Fixtures/participants.json` holds the cases both sides run.
public enum ParticipantFields {
    public enum Field: String, Equatable, Sendable, CaseIterable { case label, marker }
    public enum Problem: Equatable, Sendable {
        case blank
        case tooLong(max: Int)
    }

    public static func maxLength(_ field: Field) -> Int { field == .label ? 60 : 3 }

    /// The characters JavaScript's `String.prototype.trim` removes: WhiteSpace (tab, VT, FF, space, NBSP, BOM and
    /// every Space_Separator) and LineTerminator (LF, CR, LS, PS). Not U+0085 or U+180E, which Swift's
    /// `whitespacesAndNewlines` treats differently.
    static func isJSWhiteSpace(_ u: Unicode.Scalar) -> Bool {
        switch u.value {
        case 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F,
             0x3000, 0xFEFF: true
        default: false
        }
    }

    /// The text as the server stores it: trimmed the way JavaScript trims.
    public static func trimmed(_ text: String) -> String {
        let scalars = text.unicodeScalars
        guard let first = scalars.firstIndex(where: { !isJSWhiteSpace($0) }),
              let last = scalars.lastIndex(where: { !isJSWhiteSpace($0) }) else { return "" }
        return String(scalars[first...last])
    }

    /// The length the server measures (code points of the trimmed text).
    public static func length(_ text: String) -> Int { trimmed(text).unicodeScalars.count }

    /// Why the server would refuse this value for `field`, or nil when it accepts it.
    public static func problem(_ field: Field, _ text: String) -> Problem? {
        let n = length(text)
        if n == 0 { return .blank }
        if n > maxLength(field) { return .tooLong(max: maxLength(field)) }
        return nil
    }

    /// The explanation shown beside the field (and read by VoiceOver), or nil when the value is fine. A blank field
    /// that was never typed in says nothing yet: Continue is disabled and the field's label already asks for it.
    public static func message(_ field: Field, _ text: String, edited: Bool = true) -> String? {
        switch problem(field, text) {
        case nil: return nil
        case .blank: return edited ? (field == .label ? "Enter your name." : "Enter a marker.") : nil
        case .tooLong(let max):
            let n = length(text)
            return field == .label
                ? "Use at most \(max) characters (\(n) now)."
                : "Use at most \(max) characters (\(n) now). Some emoji and flags count as more than one."
        }
    }
}

/// One claim at a time (#213): the permission prompt's answer and a return from Settings can both ask to claim;
/// only the first begins one, and only the current attempt's completion may change what the screen shows.
public struct ClaimAttempts: Equatable, Sendable {
    /// The attempt in flight, if any.
    public private(set) var current: Int?
    private var counter = 0

    public init() {}

    /// Begins a claim unless one is already in flight. Returns its tag, or nil (do nothing).
    public mutating func begin() -> Int? {
        guard current == nil else { return nil }
        counter += 1
        current = counter
        return counter
    }

    /// The completion of attempt `tag`: true only while it is the current attempt (it then ends). A completion
    /// that arrives after a cancellation or for a superseded attempt returns false and must change nothing.
    public mutating func complete(_ tag: Int) -> Bool {
        guard current == tag else { return false }
        current = nil
        return true
    }

    /// The person cancelled, left or started over: every attempt in flight is superseded.
    public mutating func cancelAll() { current = nil; counter += 1 }

    public var inFlight: Bool { current != nil }
}

/// Waiting for the coach to approve a session-code join (#214): polls with the token from the claim until the
/// server's deadline, backs off after failures, and ends on a permanent error instead of retrying for ever.
public struct ApprovalWait: Equatable, Sendable {
    public let token: String
    public let matchCode: String
    /// The server's deadline for this request.
    public let deadline: Date
    /// Polling interval while all is well, and the longest wait after failures.
    public var interval: TimeInterval = 2
    public var maxInterval: TimeInterval = 30
    public private(set) var failures = 0

    public init(token: String, matchCode: String, deadline: Date) {
        self.token = token; self.matchCode = matchCode; self.deadline = deadline
    }

    /// From the initial claim's pending answer: nil when the token, number or deadline is missing (#181).
    public init?(pending: ClaimOutcome) {
        guard case .pending(let token?, let match, let expiresAt) = pending, !token.isEmpty, !match.isEmpty,
              let deadline = WireTime.parse(expiresAt) else { return nil }
        self.init(token: token, matchCode: match, deadline: deadline)
    }

    public enum Step: Equatable, Sendable {
        /// Wait this many seconds, then poll.
        case wait(TimeInterval)
        /// The deadline passed: stop waiting.
        case expired
    }

    public enum Decision: Equatable, Sendable {
        case keepWaiting
        /// The coach decided (enrolled, denied), the request expired on the server, or the credential was collected.
        case finished(ClaimOutcome)
        /// The deadline passed on this phone's clock without a decision.
        case expired
        /// A permanent error: polling cannot succeed. The words for the person.
        case failed(String)
        /// The wait was cancelled or superseded; change nothing.
        case cancelled
    }

    /// The next poll, never beyond the deadline.
    public func next(now: Date) -> Step {
        let left = deadline.timeIntervalSince(now)
        guard left > 0 else { return .expired }
        let backoff = failures == 0 ? interval : min(maxInterval, interval * pow(2, Double(failures)))
        return .wait(min(backoff, left))
    }

    /// The answer to one poll at `now`.
    public mutating func handle(_ result: Result<ClaimOutcome, APIError>, now: Date) -> Decision {
        switch result {
        case .success(.pending):
            failures = 0 // the token stays the one from the claim; a poll's pending answer carries none
            return now >= deadline ? .expired : .keepWaiting
        case .success(let outcome):
            return .finished(outcome)
        case .failure(let e):
            if let text = Self.permanentProblem(e) { return .failed(text) }
            failures += 1
            return now >= deadline ? .expired : .keepWaiting
        }
    }

    /// The words for an error polling cannot recover from, or nil for a temporary one (no answer, 5xx, 408, 429).
    public static func permanentProblem(_ e: APIError) -> String? {
        if e.code == APIError.unexpectedResponse {
            return "The server's answer about this join request could not be read. Enter the session code again, or ask your coach."
        }
        guard let status = e.status, (400..<500).contains(status), status != 408, status != 429 else { return nil }
        if e.code == "request_not_found" {
            return "The server no longer knows this join request. Enter the session code again to make a new request."
        }
        return "The server refused this join request (\(e.code)). Enter the session code again, or ask your coach."
    }

    /// Polls until a decision, using `now` and `sleep` (tests pass a fake clock). Task cancellation, during a sleep
    /// or while a poll is on its way, returns `.cancelled`, and a late answer is then ignored.
    public static func run(_ wait: ApprovalWait, client: KineticsClient, now: @Sendable () -> Date,
                           sleep: @Sendable (TimeInterval) async throws -> Void) async -> Decision {
        var wait = wait
        while true {
            switch wait.next(now: now()) {
            case .expired: return .expired
            case .wait(let seconds):
                do { try await sleep(seconds) } catch { return .cancelled }
            }
            if Task.isCancelled { return .cancelled }
            if now() >= wait.deadline { return .expired }
            let result: Result<ClaimOutcome, APIError>
            do {
                result = .success(try await client.poll(token: wait.token))
            } catch let e as APIError {
                result = .failure(e)
            } catch {
                result = .failure(APIError(status: nil, code: "network"))
            }
            if Task.isCancelled { return .cancelled }
            let decision = wait.handle(result, now: now())
            if decision != .keepWaiting { return decision }
        }
    }
}

extension TrackingDisclosure {
    /// The measurements a device with `capabilities` sends that this disclosure does not name (#212), in words.
    /// Empty when the text the person reads covers everything the app will send. The app refuses to join with a
    /// disclosure that leaves something out, rather than send what the person was not told about.
    public func missingMentions(for capabilities: Capabilities) -> [String] {
        let text = ([title] + items).joined(separator: " ").lowercased()
        var needed: [String] = []
        if capabilities.position { needed += ["location", "accuracy"] }
        if capabilities.speed { needed.append("speed") }
        if capabilities.heading { needed.append("heading") }
        if capabilities.hr { needed.append("heart rate") }
        if capabilities.battery { needed.append("battery") }
        return needed.filter { !text.contains($0) }
    }
}

extension EnrollingDevice {
    /// What the iPhone app declares when it enrolls (#212): battery only on a real device (the Simulator has none).
    public static func iPhoneApp(model: String, simulatorBuild: Bool) -> EnrollingDevice {
        EnrollingDevice(clientKind: .ios_app, clientLabel: "\(model) · Kinetics app\(simulatorBuild ? " (Simulator)" : "")",
                        capabilities: .init(position: true, speed: true, heading: true, hr: true, battery: !simulatorBuild),
                        expectedIntervalS: 1)
    }
}

/// What happens when Core Location's update stream ends by itself (#209), as opposed to a stop the app asked for
/// (which never restarts) and a temporary "location unavailable" (which keeps the stream). A few restarts with
/// growing delays while recording; a fix delivered resets the count; after that, recording stops visibly with
/// `StopReason.locationUnavailable`.
public struct LocationStreamRecovery: Equatable, Sendable {
    public static let maxRestarts = 3
    public private(set) var restarts = 0

    public init() {}

    public enum Decision: Equatable, Sendable {
        /// Start the stream again after this many seconds (if still recording then).
        case restart(after: TimeInterval)
        /// Give up: stop recording with `locationUnavailable`.
        case stop
        /// Not recording: nothing to restart.
        case ignore
    }

    /// The stream ended without being asked to (it finished or threw). `recording`: the engine is still recording.
    public mutating func streamEnded(recording: Bool) -> Decision {
        guard recording else { return .ignore }
        guard restarts < Self.maxRestarts else { return .stop }
        restarts += 1
        return .restart(after: pow(2, Double(restarts - 1))) // 1, 2, 4 s
    }

    /// A fix arrived: the stream works again.
    public mutating func delivered() { restarts = 0 }

    /// Words for the screen while a restart is pending.
    public var notice: String? {
        restarts == 0 ? nil : "Location updates stopped. Restarting them (attempt \(restarts) of \(Self.maxRestarts))."
    }
}

/// Why the camera scanner cannot run (#221): VisionKit's `ScanningUnavailable`, or a start that failed otherwise.
public enum ScannerProblem: String, Equatable, Sendable {
    case cameraNotAllowed
    case unsupported
    case other

    /// Said on the scan screen, which keeps "Type the code instead".
    public var text: String {
        switch self {
        case .cameraNotAllowed: "The camera is not allowed for Kinetics. Type the code instead, or allow the camera in Settings."
        case .unsupported: "This iPhone cannot scan codes here. Type the code instead."
        case .other: "The camera could not start. Type the code instead, or go back and try again."
        }
    }
}

/// One scan of the coach's QR code (#221): the first deliberate result ends it, so codes seen later, or two codes
/// in one frame, can never start a second lookup or replace the server and code that are being looked up. Fed by
/// the scanner's delegate callbacks; `begin()` starts a fresh scan (also after going back to the scanner).
public struct QRScanIntake: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case idle
        case scanning
        /// A result was taken (a Kinetics link, or a code that is not one): nothing more is accepted.
        case finished
        case unavailable(ScannerProblem)
    }

    public enum Outcome: Equatable, Sendable {
        /// Nothing to do: no code, not scanning any more, or the same codes as before.
        case ignored
        /// More than one different code is in view: none is taken; the person points at one.
        case ambiguous
        /// One code, not a Kinetics link: the scan ends.
        case notKinetics
        /// One Kinetics link, validated: the scan ends and this is looked up, once.
        case accepted(server: ServerAddress, code: String)
        /// The scanner cannot run: explained, with typed entry offered.
        case unavailable(ScannerProblem)
    }

    public private(set) var state: State = .idle

    public init() {}

    public mutating func begin() { state = .scanning }

    /// The person left the scanner (Back, or typing instead).
    public mutating func cancel() { state = .idle }

    /// The codes one delegate callback reported (all of them, not one at a time).
    public mutating func receive(_ payloads: [String]) -> Outcome {
        guard state == .scanning else { return .ignored }
        let distinct = Set(payloads.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
        guard let only = distinct.first else { return .ignored }
        guard distinct.count == 1 else { return .ambiguous }
        state = .finished
        guard let link = EnrollmentCode.parseLink(only) else { return .notKinetics }
        return .accepted(server: link.server, code: link.code)
    }

    /// The scanner failed to start or became unavailable.
    public mutating func failed(_ problem: ScannerProblem) -> Outcome {
        guard state == .scanning else { return .ignored }
        state = .unavailable(problem)
        return .unavailable(problem)
    }
}
