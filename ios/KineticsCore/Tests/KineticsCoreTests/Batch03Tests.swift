import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import KineticsCore

// Audit remediation P08-R01, iOS batch 03 (#180–#182, #207–#215): the rules behind the athlete app's join flow,
// recording texts and Lock Screen indicator, with explicit clocks and fake transports.

/// Answers requests from a script; throws (no answer) when the script is empty. Counts requests.
final class ScriptTransport: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [(Int, String)?]
    private var _bodies: [String] = []
    var bodies: [String] { lock.withLock { _bodies } }
    var count: Int { lock.withLock { _bodies.count } }
    /// nil in the script: no answer (offline).
    init(_ answers: [(Int, String)?]) { self.answers = answers }
    func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        let next: (Int, String)?? = lock.withLock {
            _bodies.append(String(decoding: request.httpBody ?? Data(), as: UTF8.self))
            return answers.isEmpty ? .none : .some(answers.removeFirst())
        }
        guard case .some(.some(let (s, b))) = next else { throw URLError(.notConnectedToInternet) }
        return (s, Data(b.utf8))
    }
}

/// A clock that moves only when the code under test sleeps.
final class FakeClock: @unchecked Sendable {
    private let lock = NSLock()
    private var t: Date
    init(_ t: Date) { self.t = t }
    var now: Date { lock.withLock { t } }
    func advance(_ s: TimeInterval) { lock.withLock { t = t.addingTimeInterval(s) } }
}

private let server = ServerAddress(URL(string: "https://kinetics.school.example")!)!
private func client(_ t: HTTPTransport) -> KineticsClient { KineticsClient(server: server, transport: t) }

// MARK: - #180 the shared decision table

@Suite struct SendDecisionTableTests {
    struct Table: Decodable {
        struct Case: Decodable {
            var name: String; var status: Int?; var body: JSONValue?; var web: String; var native: String; var nativePolicy: String?
        }
        var equivalent: [String: String]
        var cases: [Case]
    }
    /// Any JSON, re-encoded as the body the server would send.
    enum JSONValue: Decodable {
        case object([String: JSONValue]), array([JSONValue]), string(String), number(Double), bool(Bool), null
        init(from d: Decoder) throws {
            let c = try d.singleValueContainer()
            if c.decodeNil() { self = .null }
            else if let v = try? c.decode(Bool.self) { self = .bool(v) }
            else if let v = try? c.decode(Double.self) { self = .number(v) }
            else if let v = try? c.decode(String.self) { self = .string(v) }
            else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
            else { self = .object(try c.decode([String: JSONValue].self)) }
        }
        var any: Any {
            switch self {
            case .object(let o): o.mapValues(\.any)
            case .array(let a): a.map(\.any)
            case .string(let s): s
            case .number(let n): n == n.rounded() ? Int(n) as Any : n
            case .bool(let b): b
            case .null: NSNull()
            }
        }
    }

    static func name(_ o: SendOutcome) -> String {
        switch o {
        case .retry: "retry"
        case .clockAhead: "clockAhead"
        case .unconfirmed: "unconfirmed"
        case .stop(let r): "stop:\(r.rawValue)"
        case .accepted: "accepted"
        case .acceptedSessionEnded: "acceptedSessionEnded"
        }
    }

    @Test func theAppFollowsTheTableAndEveryDifferenceFromTheWebIsDocumented() throws {
        let table = try JSONDecoder().decode(Table.self, from: ContractTests.fixture("send-outcomes"))
        // Every category the issue names is covered: malformed, too large, clock skew, session closure, temporary.
        let statuses = Set(table.cases.map(\.status))
        for required in [nil, 400, 413, 422, 401, 403, 404, 409, 429, 500, 503] as [Int?] { #expect(statuses.contains(required)) }
        #expect(table.cases.contains { $0.native == "clockAhead" })
        for c in table.cases {
            let body = try c.body.map { try JSONSerialization.data(withJSONObject: $0.any) }
            let got = Self.name(SendClassifier.classify(status: c.status, body: body, submitted: 1))
            #expect(got == c.native, "\(c.name)")
            if table.equivalent[c.web] != c.native {
                #expect((c.nativePolicy ?? "").count > 20, "\(c.name): a native-specific policy must be documented")
            }
        }
    }

    /// #180: a clock refusal stops recording with an actionable reason, keeps the readings unconfirmed and offers
    /// them again; nothing is accepted or discarded.
    @Test func aClockRefusalKeepsTheReadingsAndStopsRecordingWithItsOwnReason() async {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        let transport = ScriptTransport([(422, #"{"error":"sample_time_in_future","seqs":[0]}"#), (202, #"{"accepted":2,"duplicates":0}"#)])
        let s = RecordingSession(engine: RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: t0.addingTimeInterval(3600)),
                                 client: client(transport), credential: "kd")
        _ = await s.start(now: t0)
        await s.fix(LocationFix(timestamp: t0.addingTimeInterval(0.5), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4), now: t0.addingTimeInterval(0.5))
        await s.fix(LocationFix(timestamp: t0.addingTimeInterval(1.5), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4), now: t0.addingTimeInterval(1.5))
        #expect(await s.pump(now: { t0.addingTimeInterval(3) }) == 1)
        var st = await s.status
        #expect(st.phase == .stopped(.clockAhead))
        #expect(st.queued == 2 && st.discarded == 0 && st.sent == 0 && st.holding)
        #expect(await s.engine.mayStillSend)
        #expect(RecordingText.stopText(.clockAhead).body.contains("Date & Time"))
        // Offered again after the backoff; once the server takes them they are confirmed.
        #expect(await s.pump(now: { t0.addingTimeInterval(3.5) }) == 0)
        #expect(await s.pump(now: { t0.addingTimeInterval(10) }) == 1)
        st = await s.status
        #expect(st.sent == 2 && st.queued == 0 && st.discarded == 0)
        #expect(transport.bodies[0] == transport.bodies[1]) // the same readings, same sequence numbers
    }
}

// MARK: - #181 claim and poll answers in context

@Suite struct ClaimAnswerTests {
    static let device = EnrollingDevice.iPhoneApp(model: "iPhone", simulatorBuild: false)
    static let request = ClaimRequest(code: "ABCDEF", disclosureVersion: Contract.disclosureVersion, adultSelfTest: true,
                                      participant: .init(label: "A", marker: "1"), device: device)

    @Test(arguments: [
        #"{"status":"pending","requestId":"r","matchCode":"0427","expiresAt":"2026-12-13T16:10:00.000Z"}"#, // no token
        #"{"status":"pending","requestId":"r","token":"","matchCode":"0427","expiresAt":"2026-12-13T16:10:00.000Z"}"#,
        #"{"status":"pending","requestId":"r","token":"kr_abc","matchCode":"","expiresAt":"2026-12-13T16:10:00.000Z"}"#,
        #"{"status":"pending","requestId":"r","token":"kr_abc","matchCode":"0427","expiresAt":"in ten minutes"}"#,
    ])
    func anInitialPendingClaimWithoutAUsableHandleIsAContractError(_ body: String) async {
        let c = client(ScriptTransport([(202, body)]))
        await #expect(throws: APIError(status: 202, code: APIError.invalidPendingReply)) { try await c.claim(Self.request) }
    }

    @Test func aValidPendingClaimKeepsItsTokenAndALaterPollMayOmitIt() async throws {
        let c = client(ScriptTransport([
            (202, #"{"status":"pending","requestId":"r","token":"kr_abc","matchCode":"0427","expiresAt":"2026-12-13T16:10:00.000Z"}"#),
            (200, #"{"status":"pending","matchCode":"0427","expiresAt":"2026-12-13T16:10:00.000Z"}"#),
        ]))
        let first = try await c.claim(Self.request)
        #expect(first == .pending(token: "kr_abc", matchCode: "0427", expiresAt: "2026-12-13T16:10:00.000Z"))
        let wait = try #require(ApprovalWait(pending: first))
        #expect(wait.token == "kr_abc")
        #expect(try await c.poll(token: wait.token) == .pending(token: nil, matchCode: "0427", expiresAt: "2026-12-13T16:10:00.000Z"))
        // The waiting state keeps the token from the claim across pending polls.
        var w = wait
        #expect(w.handle(.success(.pending(token: nil, matchCode: "0427", expiresAt: "x")), now: Date(timeIntervalSince1970: 0)) == .keepWaiting)
        #expect(w.token == "kr_abc")
        #expect(ApprovalWait(pending: .pending(token: nil, matchCode: "0427", expiresAt: "2026-12-13T16:10:00.000Z")) == nil)
    }

    @Test func decodesExactlyEachFinalAnswerAndRefusesOthers() async throws {
        #expect(try JSONDecoder().decode(ClaimOutcome.self, from: Data(#"{"status":"denied"}"#.utf8)) == .denied)
        #expect(try JSONDecoder().decode(ClaimOutcome.self, from: Data(#"{"status":"expired"}"#.utf8)) == .expired)
        #expect(try JSONDecoder().decode(ClaimOutcome.self, from: Data(#"{"status":"collected"}"#.utf8)) == .collected)
        let c = client(ScriptTransport([(200, #"{"status":"maybe"}"#), (200, #"{"status":"pending"}"#), (202, "not json"),
                                        (200, #"{"status":"collected"}"#), (200, #"{"status":"denied"}"#)]))
        await #expect(throws: APIError(status: 200, code: APIError.unexpectedResponse)) { try await c.poll(token: "kr_x") }
        await #expect(throws: APIError(status: 200, code: APIError.unexpectedResponse)) { try await c.poll(token: "kr_x") }
        await #expect(throws: APIError(status: 202, code: APIError.unexpectedResponse)) { try await c.claim(Self.request) }
        // A claim is never "collected" (that answers a poll only).
        await #expect(throws: APIError(status: 200, code: APIError.unexpectedResponse)) { try await c.claim(Self.request) }
        #expect(try await c.poll(token: "kr_x") == .denied)
    }
}

// MARK: - #182 a reviewed enrollment

@Suite struct ReviewedEnrollmentTests {
    static func lookup(kind: String, mode: String, version: String = Contract.disclosureVersion, synthetic: Bool = false,
                       invitee: String? = nil, choices: String = "[]") throws -> CodeLookup {
        let inv = invitee.map { #","invitee":{"label":"\#($0)","marker":"7"}"# } ?? ""
        let json = #"{"kind":"\#(kind)","organization":"Synthetic School","sessionName":"Practice","synthetic":\#(synthetic),"mode":"\#(mode)","expiresAt":"2026-12-13T16:10:00.000Z"\#(inv),"choices":\#(choices),"disclosure":{"version":"\#(version)","title":"T","items":["location"]}}"#
        return try JSONDecoder().decode(CodeLookup.self, from: Data(json.utf8))
    }

    func consent(_ id: DisclosureConsent.Identity, agree: Bool = true, adult: Bool = false) -> DisclosureConsent {
        var c = DisclosureConsent()
        c.setAgreed(agree, for: id)
        c.setAdultSelfTest(adult, for: id)
        return c
    }

    @Test func anInvitationIsSubmittedOnlyAfterConfirmationWithTheDisplayedVersion() async throws {
        let review = EnrollmentReview(code: "abcd-efgh", lookup: try Self.lookup(kind: "invite", mode: "roster", invitee: "Jordan"))
        let unconfirmed = review.identity()
        #expect(throws: ReviewedEnrollment.Problem.inviteeNotConfirmed) {
            try ReviewedEnrollment(review: review, identity: unconfirmed, consent: consent(unconfirmed))
        }
        let me = review.identity(confirmedInvitee: true)
        #expect(throws: ReviewedEnrollment.Problem.notAgreed) {
            try ReviewedEnrollment(review: review, identity: me, consent: consent(me, agree: false))
        }
        let transport = ScriptTransport([(201, #"{"status":"enrolled","sessionId":"s","sessionName":"P","deviceId":"d","label":"Jordan","marker":"7","synthetic":false,"credential":"kd_x","expiresAt":"2099-01-01T00:00:00.000Z"}"#)])
        let reviewed = try ReviewedEnrollment(review: review, identity: me, consent: consent(me))
        _ = try await client(transport).claim(reviewed, device: ClaimAnswerTests.device)
        let body = try #require(try JSONSerialization.jsonObject(with: Data(transport.bodies[0].utf8)) as? [String: Any])
        #expect(body["code"] as? String == "ABCDEFGH")
        #expect(body["disclosureVersion"] as? String == Contract.disclosureVersion)
        #expect(body["identityConfirmed"] as? Bool == true && body["disclosureAcknowledged"] as? Bool == true)
        #expect(body["athleteId"] == nil && body["participant"] == nil)
    }

    @Test func aRosterChoiceMustBeOfferedAndUnchanged() throws {
        let review = EnrollmentReview(code: "ABCDEF", lookup: try Self.lookup(kind: "session_code", mode: "roster",
            choices: #"[{"athleteId":"ath_1","label":"Jordan"},{"athleteId":"ath_2","label":"Sam"}]"#))
        let jordan = review.identity(athleteId: "ath_1")
        let agreedForJordan = consent(jordan)
        #expect(try ReviewedEnrollment(review: review, identity: jordan, consent: agreedForJordan).athleteId == "ath_1")
        // The person changed to Sam after agreeing for Jordan: nothing can be submitted until they agree again.
        let sam = review.identity(athleteId: "ath_2")
        #expect(throws: ReviewedEnrollment.Problem.identityChanged) {
            try ReviewedEnrollment(review: review, identity: sam, consent: agreedForJordan)
        }
        let stranger = review.identity(athleteId: "ath_9")
        #expect(throws: ReviewedEnrollment.Problem.unknownRosterEntry) {
            try ReviewedEnrollment(review: review, identity: stranger, consent: consent(stranger))
        }
        let none = review.identity()
        #expect(throws: ReviewedEnrollment.Problem.noRosterChoice) {
            try ReviewedEnrollment(review: review, identity: none, consent: consent(none))
        }
    }

    @Test func aParticipantNeedsANameAMarkerAndTheAdultConfirmation() throws {
        let review = EnrollmentReview(code: "ABCDEF", lookup: try Self.lookup(kind: "session_code", mode: "participants"))
        #expect(review.needsAdultSelfTest)
        let me = review.identity(label: " Pat ", marker: "P")
        #expect(throws: ReviewedEnrollment.Problem.adultConfirmationMissing) {
            try ReviewedEnrollment(review: review, identity: me, consent: consent(me))
        }
        let r = try ReviewedEnrollment(review: review, identity: me, consent: consent(me, adult: true))
        #expect(r.participant == Participant(label: "Pat", marker: "P") && r.adultSelfTest)
        let long = review.identity(label: "Pat", marker: "ABCD")
        #expect(throws: ReviewedEnrollment.Problem.participantIncomplete) {
            try ReviewedEnrollment(review: review, identity: long, consent: consent(long, adult: true))
        }
    }

    @Test func anUpdatedDisclosureOrAnotherCodeNeedsFreshAgreement() throws {
        let old = EnrollmentReview(code: "ABCDEF", lookup: try Self.lookup(kind: "session_code", mode: "participants", synthetic: true))
        let me = old.identity(label: "Pat", marker: "P")
        let agreed = consent(me)
        #expect(try ReviewedEnrollment(review: old, identity: me, consent: agreed).disclosureVersion == Contract.disclosureVersion)
        // The server's disclosure changed: a new lookup is a new review, and the old agreement does not carry over.
        let updated = EnrollmentReview(code: "ABCDEF", lookup: try Self.lookup(kind: "session_code", mode: "participants",
                                                                               version: "2099-01-01", synthetic: true))
        #expect(throws: ReviewedEnrollment.Problem.codeOrDisclosureChanged) {
            try ReviewedEnrollment(review: updated, identity: me, consent: agreed)
        }
        #expect(throws: ReviewedEnrollment.Problem.identityChanged) {
            try ReviewedEnrollment(review: updated, identity: updated.identity(label: "Pat", marker: "P"), consent: agreed)
        }
        let fresh = updated.identity(label: "Pat", marker: "P")
        #expect(try ReviewedEnrollment(review: updated, identity: fresh, consent: consent(fresh)).disclosureVersion == "2099-01-01")
        // Another code: the same.
        let other = EnrollmentReview(code: "BCDEFG", lookup: old.lookup)
        #expect(throws: ReviewedEnrollment.Problem.codeOrDisclosureChanged) {
            try ReviewedEnrollment(review: other, identity: me, consent: agreed)
        }
    }
}

// MARK: - #207 an expired pass

@Suite struct PassUsabilityTests {
    func credential(_ expiresAt: String) -> DeviceCredential {
        DeviceCredential(sessionId: "s", sessionName: "P", deviceId: "d", label: "L", marker: "1", synthetic: false,
                         credential: "kd", expiresAt: expiresAt)
    }

    @Test func justBeforeAtAndAfterTheDeadline() {
        let c = credential("2026-12-13T16:00:00.000Z")
        let deadline = WireTime.parse("2026-12-13T16:00:00.000Z")!
        #expect(c.usability(now: deadline.addingTimeInterval(-0.001)) == .usable(until: deadline))
        #expect(c.usability(now: deadline) == .expired(at: deadline))
        #expect(c.usability(now: deadline.addingTimeInterval(60)) == .expired(at: deadline))
        #expect(c.usability(now: deadline).problem?.contains("new code") == true)
        // The engine agrees: at the deadline, Start starts nothing.
        var e = RecordingEngine(credential: c)!
        #expect(!e.canStart(now: deadline))
        let started = e.start(now: deadline)
        #expect(!started)
        #expect(e.status.phase == .stopped(.credentialExpired) && !e.isRecording)
    }

    @Test func aMalformedExpiryIsNeverAUsablePass() {
        for bad in ["", "tomorrow", "2026-02-30T00:00:00Z", "2026-12-13T16:00:00"] {
            let c = credential(bad)
            #expect(c.usability(now: Date(timeIntervalSince1970: 0)) == .invalidExpiry)
            #expect(c.usability(now: Date(timeIntervalSince1970: 0)).problem != nil)
            #expect(RecordingEngine(credential: c) == nil)
        }
    }
}

// MARK: - #208 requests on their way

@Suite struct InFlightAccountingTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }
    func fix(_ s: Double) -> LocationFix { LocationFix(timestamp: at(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4) }
    func engine(maxQueued: Int = 2) -> RecordingEngine {
        var c = RecordingEngine.Config(); c.maxQueued = maxQueued
        return RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600), config: c)
    }

    @Test func theOverflowProbeEndsWithTwoSentOneQueuedNoneDiscarded() {
        var e = engine()
        _ = e.start(now: t0)
        e.ingest(fix(0.5), now: at(0.5)); e.ingest(fix(1.5), now: at(1.5))
        #expect(e.nextBatch(now: at(2))?.samples.map(\.seq) == [0, 1])
        e.ingest(fix(2.5), now: at(2.5))
        #expect(e.status.discarded == 0 && e.status.queued == 3)
        e.handle(.accepted(accepted: 2, duplicates: 0), now: at(3))
        #expect(e.status.sent == 2 && e.status.queued == 1 && e.status.discarded == 0)
        #expect(e.pending.map(\.seq) == [2])
    }

    @Test func overflowDropsOnlyWaitingSamplesAndAFailureThenTrims() {
        var e = engine()
        _ = e.start(now: t0)
        e.ingest(fix(0.5), now: at(0.5)); e.ingest(fix(1.5), now: at(1.5))
        _ = e.nextBatch(now: at(2))
        for s in [2.5, 3.5, 4.5] { e.ingest(fix(s), now: at(s)) }
        // Two in flight, at most two waiting: the oldest waiting one (seq 2) is dropped, the in-flight ones stay.
        #expect(e.pending.map(\.seq) == [0, 1, 3, 4] && e.status.discarded == 1)
        e.handle(.retry, now: at(5))
        // Nothing is on its way any more: the limit applies to all four, the oldest go (counted).
        #expect(e.pending.map(\.seq) == [3, 4] && e.status.discarded == 3 && e.status.sent == 0)
    }

    @Test func leavingWithAnUploadOnItsWayDoesNotClaimDeletionWithoutTransmission() {
        for (answer, sent, discarded, unconfirmed) in [
            (SendOutcome.accepted(accepted: 1, duplicates: 0), 1, 1, 0),
            (.stop(.sessionEnded), 0, 2, 0),
            (.retry, 0, 1, 1), // no answer: still unknown, never "deleted without being sent"
            (.acceptedSessionEnded(accepted: 0, duplicates: 0, afterEnd: 1), 0, 2, 0),
        ] {
            var e = engine(maxQueued: 100)
            _ = e.start(now: t0)
            e.ingest(fix(0.5), now: at(0.5))
            _ = e.nextBatch(now: at(2))
            e.ingest(fix(2.5), now: at(2.5))
            e.finish()
            #expect(e.status.sent == 0 && e.status.discarded == 1 && e.status.unconfirmed == 1)
            e.handle(answer, now: at(4)) // the late reply
            #expect(e.status.sent == sent && e.status.discarded == discarded && e.status.unconfirmed == unconfirmed, "\(answer)")
        }
    }

    @Test func aLateReplyAfterFinishSettlesTheCountersWithAnAsynchronousTransport() async {
        let transport = SuspendedServer()
        let s = RecordingSession(engine: engine(maxQueued: 100), client: client(transport), credential: "kd")
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        let pump = Task { await s.pump(now: { Date(timeIntervalSince1970: 1_800_000_003) }) }
        await transport.waitForRequests(1)
        await s.finish()
        let left = await s.status
        #expect(left.unconfirmed == 1 && left.discarded == 0)
        transport.answer(202, #"{"accepted":1,"duplicates":0}"#)
        _ = await pump.value
        let st = await s.status
        #expect(st.sent == 1 && st.unconfirmed == 0 && st.discarded == 0)
        #expect(transport.requests == 1) // nothing more was sent
    }
}

// MARK: - #210 future and delayed fixes

@Suite struct FixTimeTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }
    func fix(_ s: Double) -> LocationFix { LocationFix(timestamp: at(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4) }

    @Test func aFutureFixCannotPoisonTheOrderOfTheNextRealFix() {
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(100))
        _ = e.start(now: t0)
        #expect(e.ingest(fix(1000), now: t0) == .rejected(.future))
        #expect(e.ingest(fix(50), now: at(1)) == .rejected(.future)) // inside the interval, but not yet measured
        #expect(e.ingest(fix(1), now: at(1)) == .recorded(seq: 0))
        #expect(e.ingest(fix(3.2), now: at(2)) == .rejected(.future)) // just beyond the 1 s tolerance
        #expect(e.ingest(fix(2.9), now: at(2)) == .recorded(seq: 1)) // within it
        #expect(e.status.rejected[.future] == 3 && e.status.rejected[.notNewer] == nil)
        // At expiry nothing is admitted, whatever its time.
        #expect(e.ingest(fix(100), now: at(100)) == .notRecording)
    }

    @Test func aDelayedMeasurementIsKeptButDoesNotLookLive() {
        var c = RecordingEngine.Config(); c.maxFixAge = 60 // delayed fixes are kept, not refused
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600), config: c)
        _ = e.start(now: t0)
        #expect(e.ingest(fix(1), now: at(30)) == .recorded(seq: 0))
        #expect(e.status.phase == .waitingForGPS) // measured 29 s ago: older than the 10 s stale threshold
        #expect(e.status.lastFixAt == at(1))
        #expect(e.ingest(fix(31), now: at(31)) == .recorded(seq: 1))
        #expect(e.status.phase == .recording)
        e.tick(now: at(40))
        #expect(e.status.phase == .recording) // 9 s after the measurement
        e.tick(now: at(41))
        #expect(e.status.phase == .waitingForGPS)
        // With the default age limit, the same delayed fix is refused (#169) and does not touch the indicator.
        var d = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600))
        _ = d.start(now: t0)
        #expect(d.ingest(fix(1), now: at(30)) == .rejected(.stale))
        #expect(d.status.phase == .waitingForGPS && d.status.lastFixAt == nil)
    }
}

// MARK: - #211 delivery words and a stopped screen

@Suite struct DeliveryTextTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }
    func fix(_ s: Double) -> LocationFix { LocationFix(timestamp: at(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4) }

    @Test func deliveryIsSaidOnlyFromAcknowledgments() {
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600))
        _ = e.start(now: t0)
        e.ingest(fix(0.5), now: at(0.5)) // initial fix, nothing sent
        #expect(RecordingText.detail(e.status) == "Sending 1 readings. None confirmed by the server yet.")
        #expect(RecordingText.connection(e.status) == "Connected · sending 1")
        #expect(RecordingActivityContent(status: e.status).detail == "Sending 1 readings")
        _ = e.nextBatch(now: at(2))
        e.ingest(fix(2.5), now: at(2.5))
        e.handle(.accepted(accepted: 1, duplicates: 0), now: at(3)) // partial drain
        #expect(RecordingText.detail(e.status) == "Sending 1 readings. 1 confirmed by the server.")
        _ = e.nextBatch(now: at(5))
        e.handle(.retry, now: at(5)) // failed upload
        #expect(RecordingText.detail(e.status) == "1 readings kept on this phone until it can send.")
        #expect(RecordingText.band(e.status).title == "Recording · on phone")
        _ = e.nextBatch(now: at(8))
        e.handle(.accepted(accepted: 1, duplicates: 0), now: at(8)) // final confirmation
        #expect(RecordingText.detail(e.status) == "✓ Sent to your coach")
        #expect(RecordingText.connection(e.status) == "Connected · all sent")
        #expect(RecordingActivityContent(status: e.status).detail == "All readings sent")
        // Before any reading at all, nothing is claimed either.
        var fresh = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600))
        _ = fresh.start(now: t0)
        fresh.ingest(fix(0.5), now: at(0.5)); _ = fresh.nextBatch(now: at(2)); fresh.handle(.accepted(accepted: 1, duplicates: 0), now: at(2))
        var none = RecordingEngine.Status(phase: .recording)
        none.online = true
        #expect(RecordingText.detail(none) == "Recording. Nothing has reached your coach yet.")
        #expect(RecordingText.connection(none) == "Connected · nothing sent yet")
    }

    @Test func aProlongedStoppedDrainFreezesTimeAndSaysLocationIsOff() {
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600))
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        for s in [0.5, 1.5, 2.5] { e.ingest(fix(s), now: at(s)) }
        #expect(RecordingText.elapsed(e.status, now: at(3)) == 3)
        e.stop(.stoppedByPerson, now: at(5))
        #expect(e.status.stoppedAt == at(5))
        for later in [at(6), at(600), at(7200)] {
            #expect(RecordingText.elapsed(e.status, now: later) == 5)
        }
        #expect(RecordingText.position(e.status) == "Off · tracking ended")
        #expect(RecordingText.upload(e.status) == "0 of 3 uploaded · 3 waiting to retry")
        let content = RecordingActivityContent(status: e.status)
        #expect(content.detail == "Tracking is off · 3 readings to upload")
        let p = content.presentation(stale: false)
        #expect(p.glyph == "■" && p.timerStart == nil && p.frozenElapsed == 5)
        e.setOnline(true, now: at(700))
        _ = e.nextBatch(now: at(700))
        e.handle(.accepted(accepted: 3, duplicates: 0), now: at(701))
        #expect(RecordingText.upload(e.status) == "All 3 readings uploaded")
        #expect(RecordingText.elapsed(e.status, now: at(800)) == 5)
    }

    @Test func positionWordsFollowThePhase() {
        var s = RecordingEngine.Status(phase: .waitingForGPS)
        #expect(RecordingText.position(s) == "Searching")
        s.phase = .recording; s.accuracy = 4.6
        #expect(RecordingText.position(s) == "± 5 m")
        s.phase = .ready
        #expect(RecordingText.position(s) == "Not started")
        #expect(RecordingText.elapsed(s, now: t0) == nil)
    }
}

// MARK: - #212 the disclosure names everything the iPhone sends

@Suite struct DisclosureCoverageTests {
    @Test func theServersDisclosureCoversTheIPhonesMeasurementsIncludingBattery() throws {
        struct Pinned: Decodable { var disclosure: TrackingDisclosure }
        let d = try JSONDecoder().decode(Pinned.self, from: ContractTests.fixture("contract")).disclosure
        #expect(d.version == Contract.disclosureVersion)
        let phone = EnrollingDevice.iPhoneApp(model: "iPhone", simulatorBuild: false)
        #expect(phone.capabilities.battery)
        #expect(d.missingMentions(for: phone.capabilities).isEmpty)
        #expect(d.items.joined(separator: " ").contains("Asking to join sends the coach the name or roster entry you choose"))
        // An older text without battery is refused by the app rather than shown as complete.
        let older = TrackingDisclosure(version: "2026-12-13", title: d.title,
                                       items: [d.items[0].replacingOccurrences(of: " and battery level", with: "")])
        #expect(older.missingMentions(for: phone.capabilities) == ["battery"])
        // The Simulator has no battery reading and declares none.
        #expect(!EnrollingDevice.iPhoneApp(model: "iPhone", simulatorBuild: true).capabilities.battery)
    }
}

// MARK: - #213 one claim at a time

@Suite struct ClaimSerializationTests {
    /// The permission callback and the scene activation both ask to claim, in either order: one claim.
    @Test func bothOrdersProduceExactlyOneClaim() {
        for order in [["permission", "activation"], ["activation", "permission"]] {
            var attempts = ClaimAttempts()
            let tags = order.compactMap { _ in attempts.begin() }
            #expect(tags.count == 1, "\(order)")
            let completed = attempts.complete(tags[0])
            #expect(completed && !attempts.inFlight)
        }
    }

    @Test func lateCompletionsCannotReplaceAJoinedOrCancelledState() {
        var attempts = ClaimAttempts()
        let first = attempts.begin()!
        attempts.cancelAll() // the person cancelled while the reply was delayed
        let lateFirst = attempts.complete(first)
        #expect(!lateFirst)
        let second = attempts.begin()!
        #expect(second != first)
        let repeated = attempts.begin()
        #expect(repeated == nil) // a repeat while the second is in flight
        let joined = attempts.complete(second)
        #expect(joined)
        let duplicate = attempts.complete(second), lateAgain = attempts.complete(first)
        #expect(!duplicate && !lateAgain)
    }
}

// MARK: - #214 waiting for approval

@Suite struct ApprovalWaitTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    let pending = #"{"status":"pending","matchCode":"0427","expiresAt":"2027-01-15T08:10:00.000Z"}"#
    let enrolled = #"{"status":"enrolled","sessionId":"s","sessionName":"P","deviceId":"d","label":"L","marker":"1","synthetic":false,"credential":"kd_x","expiresAt":"2099-01-01T00:00:00.000Z"}"#

    func wait(_ seconds: TimeInterval = 600) -> ApprovalWait {
        ApprovalWait(token: "kr_abc", matchCode: "0427", deadline: t0.addingTimeInterval(seconds))
    }
    func run(_ w: ApprovalWait, _ transport: HTTPTransport, _ clock: FakeClock) async -> ApprovalWait.Decision {
        await ApprovalWait.run(w, client: client(transport), now: { clock.now }, sleep: { clock.advance($0) })
    }

    @Test func approvalAfterPendingPolls() async {
        let clock = FakeClock(t0)
        let t = ScriptTransport([(200, pending), (200, pending), (200, enrolled)])
        guard case .finished(.enrolled(let c)) = await run(wait(), t, clock) else { Issue.record("not enrolled"); return }
        #expect(c.credential == "kd_x" && t.count == 3)
        #expect(t.bodies.allSatisfy { $0 == #"{"token":"kr_abc"}"# }) // the claim's token on every poll
    }

    @Test func aPermanentErrorEndsPollingWithAnExplanation() async {
        let clock = FakeClock(t0)
        let t = ScriptTransport([(200, pending), (404, #"{"error":"request_not_found"}"#), (200, enrolled)])
        guard case .failed(let text) = await run(wait(), t, clock) else { Issue.record("not failed"); return }
        #expect(text.contains("session code again") && t.count == 2)
    }

    @Test func aLongOutageEndsAtTheDeadlineAndBacksOff() async {
        let clock = FakeClock(t0)
        let t = ScriptTransport(Array(repeating: nil, count: 1000))
        #expect(await run(wait(600), t, clock) == .expired)
        #expect(clock.now <= t0.addingTimeInterval(600 + 0.001)) // never waits past the deadline
        #expect(t.count < 30) // 2, 4, 8, 16, 30, 30, … not every 2 s
        // Already past the deadline: no poll at all.
        let late = FakeClock(t0.addingTimeInterval(601))
        let none = ScriptTransport([(200, enrolled)])
        #expect(await run(wait(600), none, late) == .expired && none.count == 0)
    }

    @Test func temporaryFailuresRecoverWithinTheLimit() async {
        let clock = FakeClock(t0)
        let t = ScriptTransport([nil, (503, ""), (429, #"{"error":"too_many_attempts"}"#), (200, pending), (200, enrolled)])
        guard case .finished(.enrolled) = await run(wait(), t, clock) else { Issue.record("not enrolled"); return }
        #expect(t.count == 5)
    }

    @Test func cancellationDuringTheAwaitIgnoresTheLateAnswer() async {
        let server = SuspendedServer()
        let clock = FakeClock(t0)
        let task = Task { await ApprovalWait.run(wait(), client: client(server), now: { clock.now }, sleep: { clock.advance($0) }) }
        await server.waitForRequests(1)
        task.cancel()
        server.answer(200, enrolled)
        #expect(await task.value == .cancelled)
    }

    @Test func deniedAndServerExpiryAreFinal() {
        var w = wait()
        #expect(w.handle(.success(.denied), now: t0) == .finished(.denied))
        #expect(w.handle(.success(.expired), now: t0) == .finished(.expired))
        #expect(w.handle(.success(.pending(token: nil, matchCode: "0427", expiresAt: "")), now: t0.addingTimeInterval(600)) == .expired)
        #expect(ApprovalWait.permanentProblem(APIError(status: nil, code: "network")) == nil)
        #expect(ApprovalWait.permanentProblem(APIError(status: 503, code: "http_503")) == nil)
        #expect(ApprovalWait.permanentProblem(APIError(status: 200, code: APIError.unexpectedResponse)) != nil)
    }
}

// MARK: - #209 the location stream ending

@Suite struct LocationStreamRecoveryTests {
    @Test func boundedRestartsThenAVisibleStop() {
        var r = LocationStreamRecovery()
        #expect(r.streamEnded(recording: false) == .ignore) // not recording: nothing restarts
        #expect(r.streamEnded(recording: true) == .restart(after: 1))
        #expect(r.notice?.contains("attempt 1 of 3") == true)
        #expect(r.streamEnded(recording: true) == .restart(after: 2))
        r.delivered() // a fix arrived: healthy again
        #expect(r.notice == nil)
        #expect(r.streamEnded(recording: true) == .restart(after: 1))
        #expect(r.streamEnded(recording: true) == .restart(after: 2))
        #expect(r.streamEnded(recording: true) == .restart(after: 4))
        #expect(r.streamEnded(recording: true) == .stop)
        // The stop keeps uploading what was measured, with a reason in words.
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: Date(timeIntervalSince1970: 3600))
        _ = e.start(now: Date(timeIntervalSince1970: 0))
        e.ingest(LocationFix(timestamp: Date(timeIntervalSince1970: 0.5), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4),
                 now: Date(timeIntervalSince1970: 0.5))
        e.stop(.locationUnavailable)
        #expect(e.status.phase == .stopped(.locationUnavailable) && e.mayStillSend && e.status.queued == 1)
        #expect(RecordingText.stopText(.locationUnavailable).title == "Location stopped working")
    }
}

// MARK: - #215 the Lock Screen indicator

@Suite struct LockScreenPresentationTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func staleContentNeverAssertsCurrentRecordingInAnyMode() {
        var s = RecordingEngine.Status(phase: .recording)
        s.startedAt = t0; s.sent = 3
        let content = RecordingActivityContent(status: s)
        let live = content.presentation(stale: false)
        #expect(live.glyph == "●" && live.timerStart == t0 && live.title == "Recording")
        let stale = content.presentation(stale: true)
        // The compact and minimal Dynamic Island show only the glyph and the time: both say "not current".
        #expect(stale.glyph == "?" && stale.timerStart == nil && stale.frozenElapsed == nil)
        #expect(stale.title == "Not updated" && stale.detail.contains("Open Kinetics"))
        var stopped = s
        stopped.phase = .stopped(.sessionEnded); stopped.stoppedAt = t0.addingTimeInterval(90)
        let ended = RecordingActivityContent(status: stopped).presentation(stale: true)
        #expect(ended.glyph == "■" && ended.timerStart == nil && ended.frozenElapsed == 90)
    }

    @Test func theInAppStatusFollowsTheActivitysLifecycle() {
        #expect(LockScreenIndicator.shown.text == "Shown")
        #expect(LockScreenIndicator.dismissed.text == "Removed from the Lock Screen")
        #expect(LockScreenIndicator.stale.text == "Shown, but not up to date")
        #expect(LockScreenIndicator.ended.text == "Ended")
        #expect(LockScreenIndicator.disabled.text.contains("Off in Settings"))
        #expect(LockScreenIndicator.joinedPromise(activitiesEnabled: true) == "The Lock Screen shows that it is recording.")
        #expect(!LockScreenIndicator.joinedPromise(activitiesEnabled: false).contains("shows that it is recording"))
    }
}
