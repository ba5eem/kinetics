import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import KineticsCore

@Suite struct CodeTests {
    @Test func normalizesFormatsAndChecksShape() {
        #expect(EnrollmentCode.normalize(" abcd-efgh ") == "ABCDEFGH")
        #expect(EnrollmentCode.format("abcdefgh") == "ABCD-EFGH")
        #expect(EnrollmentCode.format("abcdef") == "ABC-DEF")
        #expect(EnrollmentCode.shapeOK("yr7-f7s"))
        #expect(EnrollmentCode.shapeOK("YPNB VSBS"))
        #expect(!EnrollmentCode.shapeOK("ABCDEFG")) // 7
        #expect(!EnrollmentCode.shapeOK("ABCDE0GH")) // 0 is not in the alphabet
        #expect(!EnrollmentCode.shapeOK("ABCDEIGH")) // nor I
    }

    @Test func readsTheCoachesQRLink() throws {
        let r = try #require(EnrollmentCode.parseLink("https://kinetics.school.example/enroll#YPNB-VSBS"))
        #expect(r.server.base.absoluteString == "https://kinetics.school.example")
        #expect(r.code == "YPNBVSBS")
        let port = try #require(EnrollmentCode.parseLink("https://10.0.0.5:8443/enroll#YR7F7S"))
        #expect(port.server.base.absoluteString == "https://10.0.0.5:8443")
        #expect(EnrollmentCode.parseLink("https://example.com/other#YR7F7S") == nil)
        #expect(EnrollmentCode.parseLink("https://example.com/enroll?code=YR7F7S") == nil)
        #expect(EnrollmentCode.parseLink("https://example.com/enroll#not-a-code") == nil)
        #expect(EnrollmentCode.parseLink("kinetics://enroll#YR7F7S") == nil)
    }

    @Test func serverAddressIsHTTPSExceptLoopback() {
        #expect(ServerAddress(URL(string: "https://kinetics.example")!) != nil)
        #expect(ServerAddress(URL(string: "http://127.0.0.1:4000")!) != nil)
        #expect(ServerAddress(URL(string: "http://localhost:4000")!) != nil)
        #expect(ServerAddress(URL(string: "http://kinetics.example")!) == nil)
        #expect(ServerAddress(URL(string: "http://192.168.1.10:4000")!) == nil)
        #expect(ServerAddress(URL(string: "https://user:pw@kinetics.example")!) == nil)
    }
}

@Suite struct WireTimeTests {
    @Test func roundsToMillisecondsInUTC() {
        let d = Date(timeIntervalSince1970: 1_765_600_000.123)
        #expect(WireTime.format(d) == "2025-12-13T04:26:40.123Z")
        #expect(WireTime.format(Date(timeIntervalSince1970: 0.9996)) == "1970-01-01T00:00:01.000Z")
        #expect(abs(WireTime.parse("2026-12-13T01:02:03.456Z")!.timeIntervalSince1970 - 1_797_123_723.456) < 0.0005)
        #expect(WireTime.parse("2026-12-13T01:02:03Z") != nil)
        #expect(WireTime.parse("13/12/2026") == nil)
    }
}

@Suite struct FixMappingTests {
    let t = WireTime.parse("2026-12-13T16:00:00.000Z")!

    func fix(_ change: (inout LocationFix) -> Void = { _ in }) -> LocationFix {
        var f = LocationFix(timestamp: t, latitude: 21.3, longitude: -157.8, horizontalAccuracy: 5, speed: 4,
                            speedAccuracy: 0.5, course: 90, courseAccuracy: 10)
        change(&f)
        return f
    }

    @Test func mapsAValidFix() throws {
        let s = try FixMapping.sample(from: fix(), seq: 7, previous: nil, battery: 0.5).get()
        #expect(s.seq == 7 && s.lat == 21.3 && s.hAcc == 5 && s.speed == 4 && s.speedAcc == 0.5)
        #expect(s.heading == 90 && s.headingAcc == 10 && s.battery == 0.5 && s.hr == nil)
        #expect(s.source == SampleSource(position: "ios.corelocation", hr: nil))
        #expect(s.synthetic == false)
    }

    @Test func coreLocationNegativesBecomeUnknownNeverZero() throws {
        let s = try FixMapping.sample(from: fix { f in f.speed = -1; f.speedAccuracy = -1; f.course = -1; f.courseAccuracy = -1 },
                                      seq: 0, previous: nil, battery: -1).get()
        #expect(s.speed == nil && s.speedAcc == nil && s.heading == nil && s.headingAcc == nil && s.battery == nil)
    }

    @Test func headingNeedsMovementAndStaysBelow360() throws {
        do { let v = try FixMapping.sample(from: fix { f in f.speed = 0 }, seq: 0, previous: nil).get().heading; #expect(v == nil) }
        do { let v = try FixMapping.sample(from: fix { f in f.course = 360 }, seq: 0, previous: nil).get().heading; #expect(v == 0) }
        // Implausible values the server would reject are unknown rather than a failed batch.
        let s = try FixMapping.sample(from: fix { f in f.speed = 150 }, seq: 0, previous: nil).get()
        #expect(s.speed == nil && s.heading == nil)
    }

    @Test func rejectsWhatMustNotBeSent() {
        func reason(_ f: LocationFix, previous: Date? = nil) -> FixRejection? {
            if case .failure(let e) = FixMapping.sample(from: f, seq: 0, previous: previous) { return e.reason }
            return nil
        }
        do { let v = reason(fix { f in f.horizontalAccuracy = -1 }); #expect(v == .invalidCoordinate) }
        do { let v = reason(fix { f in f.latitude = 91 }); #expect(v == .invalidCoordinate) }
        do { let v = reason(fix { f in f.longitude = .nan }); #expect(v == .invalidCoordinate) }
        do { let v = reason(fix { f in f.isSimulatedBySoftware = true }); #expect(v == .simulatedBySoftware) }
        do { let v = reason(fix { f in f.isReducedAccuracy = true }); #expect(v == .reducedAccuracy) }
        do { let v = reason(fix { f in f.horizontalAccuracy = 200_000 }); #expect(v == .accuracyOutOfRange) }
        #expect(reason(fix(), previous: t) == .notNewer)
        #expect(reason(fix(), previous: t.addingTimeInterval(-1)) == nil)
    }

    /// #169: the first fix after Start has no previous fix, so the gate must judge it against Start and the clock.
    @Test func aCachedOrPreStartFirstFixIsRefusedAndNeverQueued() {
        let start = t
        func started() -> RecordingEngine {
            var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: start.addingTimeInterval(600))
            _ = e.start(now: start)
            return e
        }
        // A cached first fix from an hour before Start.
        var e = started()
        #expect(e.ingest(fix { f in f.timestamp = start.addingTimeInterval(-3600) }, now: start) == .rejected(.beforeStart))
        // A pre-Start fix delivered after Start.
        #expect(e.ingest(fix { f in f.timestamp = start.addingTimeInterval(-0.001) }, now: start.addingTimeInterval(2)) == .rejected(.beforeStart))
        #expect(e.status.queued == 0 && e.status.recorded == 0 && e.pending.isEmpty && e.takeChanges().isEmpty)
        // Rejections did not move the previous-fix time: a valid new reading is recorded with seq 0.
        #expect(e.ingest(fix { f in f.timestamp = start.addingTimeInterval(0.5) }, now: start.addingTimeInterval(0.6)) == .recorded(seq: 0))
        // The exact boundary (measured at Start) is inside the authorized interval.
        var b = started()
        #expect(b.ingest(fix { f in f.timestamp = start }, now: start) == .recorded(seq: 0))
        // A fix delivered long after it was measured (inside the interval) is stale; the limit is inclusive.
        var old = started()
        #expect(old.ingest(fix { f in f.timestamp = start.addingTimeInterval(5) }, now: start.addingTimeInterval(16)) == .rejected(.stale))
        #expect(old.status.queued == 0)
        #expect(old.ingest(fix { f in f.timestamp = start.addingTimeInterval(6) }, now: start.addingTimeInterval(16)) == .recorded(seq: 0))
        #expect(old.status.rejected == [.stale: 1])
        // The gate itself: the start time is compared, and expiry is judged on the current clock.
        var g = RecordingGate(credentialExpiry: start.addingTimeInterval(600))
        _ = g.start(now: start)
        #expect(g.admit(measuredAt: start.addingTimeInterval(-3600), now: start, maxAge: 10) == .beforeStart)
        #expect(g.admit(measuredAt: start, now: start, maxAge: 10) == .admitted)
        #expect(g.admit(measuredAt: start.addingTimeInterval(599), now: start.addingTimeInterval(600), maxAge: 10) == .notRecording)
        #expect(g.state == .stopped(.credentialExpired))
    }

    @Test func heartRateKeepsItsSource() throws {
        let s = try FixMapping.sample(from: fix(), seq: 0, previous: nil, hr: (bpm: 150, source: "ble.hrs")).get()
        #expect(s.hr == 150 && s.source.hr == "ble.hrs")
        let out = try FixMapping.sample(from: fix(), seq: 0, previous: nil, hr: (bpm: 300, source: "ble.hrs")).get()
        #expect(out.hr == nil && out.source.hr == nil)
    }
}

@Suite struct GateTests {
    let now = WireTime.parse("2026-12-13T16:00:00.000Z")!

    @Test func recordsOnlyBetweenStartAndTheFirstStop() {
        var g = RecordingGate(credentialExpiry: now.addingTimeInterval(3600))
        do { let ok = g.mayRecord(now: now); #expect(!ok) } // not started
        do { let ok = g.start(now: now); #expect(ok) }
        do { let ok = g.mayRecord(now: now.addingTimeInterval(10)); #expect(ok) }
        g.apply(.retry)
        #expect(g.isRecording)
        g.apply(.stop(.sessionEnded))
        #expect(g.state == .stopped(.sessionEnded))
        do { let ok = g.mayRecord(now: now.addingTimeInterval(20)); #expect(!ok) }
        do { let ok = g.start(now: now.addingTimeInterval(30)); #expect(!ok) } // never restarts with the same credential
        g.stop(.stoppedByPerson)
        #expect(g.state == .stopped(.sessionEnded)) // the first reason is kept
    }

    /// #170: a terminal decision outlives copies and reconstruction. Two independent records (the journal snapshot
    /// and `DurableRecordingState`) must both say "active" for a recording to continue by itself.
    @Test func aStoppedRecordingCannotBeResumedByACopyOrARebuiltGate() {
        var g = RecordingGate(credentialExpiry: now.addingTimeInterval(3600))
        _ = g.start(now: now)
        let copy = g
        g.stop(.stoppedByPerson)
        #expect(copy.isRecording) // a copy is a value, not the recording: restoration never uses one
        let rebuilt = RecordingGate(credentialExpiry: now.addingTimeInterval(3600), stopped: .stoppedByPerson)
        var r = rebuilt
        let again = r.start(now: now.addingTimeInterval(1))
        #expect(!again && r.state == .stopped(.stoppedByPerson))

        typealias D = RecordingRestoration
        // Interrupted while active: both records say so.
        #expect(D.decide(snapshotStarted: true, snapshotStop: nil, durable: .active(since: now)) == .resume)
        // A completed Stop on either record wins, with its reason.
        #expect(D.decide(snapshotStarted: true, snapshotStop: .stoppedByPerson, durable: .stopped(.stoppedByPerson)) == .stopped(.stoppedByPerson))
        // The journal write of the Stop failed (the snapshot still looks active): the durable record wins.
        #expect(D.decide(snapshotStarted: true, snapshotStop: nil, durable: .stopped(.sessionEnded)) == .stopped(.sessionEnded))
        // The durable write of the Stop failed: the journal wins.
        #expect(D.decide(snapshotStarted: true, snapshotStop: .permissionWithdrawn, durable: .active(since: now)) == .stopped(.permissionWithdrawn))
        // The durable write of Start never happened: doubt, so no automatic recording.
        #expect(D.decide(snapshotStarted: true, snapshotStop: nil, durable: .notStarted) == .stopped(.recoveryUncertain))
        // Never started.
        #expect(D.decide(snapshotStarted: false, snapshotStop: nil, durable: .notStarted) == .notStarted)
        #expect(D.decide(snapshotStarted: false, snapshotStop: nil, durable: .active(since: now)) == .notStarted)
    }

    @Test func expiryStopsRecordingEvenOffline() {
        var g = RecordingGate(credentialExpiry: now.addingTimeInterval(60))
        do { let ok = g.start(now: now); #expect(ok) }
        do { let ok = g.mayRecord(now: now.addingTimeInterval(59)); #expect(ok) }
        do { let ok = g.mayRecord(now: now.addingTimeInterval(60)); #expect(!ok) }
        #expect(g.state == .stopped(.credentialExpired))
        var late = RecordingGate(credentialExpiry: now)
        do { let ok = late.start(now: now); #expect(!ok) }
        #expect(late.state == .stopped(.credentialExpired))
    }

    @Test func classifiesLikeTheWebPublisher() {
        #expect(SendClassifier.classify(status: 202, body: Data(#"{"accepted":3,"duplicates":1}"#.utf8), submitted: 4) == .accepted(accepted: 3, duplicates: 1))
        for s in [400, 413, 422] { #expect(SendClassifier.classify(status: s, body: nil, submitted: 1) == .stop(.rejectedByServer)) }
        for s in [401, 403] { #expect(SendClassifier.classify(status: s, body: nil, submitted: 1) == .stop(.credentialRefused)) }
        for s in [404, 409] { #expect(SendClassifier.classify(status: s, body: nil, submitted: 1) == .stop(.sessionEnded)) }
        for s in [nil, 429, 500, 502, 503] { #expect(SendClassifier.classify(status: s, body: nil, submitted: 1) == .retry) }
    }

    /// #172: a 202 confirms the batch only when its counts cover exactly the samples sent.
    @Test func anAcknowledgmentConfirmsOnlyExactlyTheSubmittedSamples() {
        func c(_ body: String?, _ submitted: Int) -> SendOutcome {
            SendClassifier.classify(status: 202, body: body.map { Data($0.utf8) }, submitted: submitted)
        }
        // Complete, fully duplicate (a resend), and mixed acknowledgments with exact totals.
        #expect(c(#"{"accepted":3,"duplicates":0}"#, 3) == .accepted(accepted: 3, duplicates: 0))
        #expect(c(#"{"accepted":0,"duplicates":3}"#, 3) == .accepted(accepted: 0, duplicates: 3))
        #expect(c(#"{"accepted":2,"duplicates":1}"#, 3) == .accepted(accepted: 2, duplicates: 1))
        #expect(c(#"{"accepted":1,"duplicates":1,"sessionEnded":true,"afterEnd":1}"#, 3)
                == .acceptedSessionEnded(accepted: 1, duplicates: 1, afterEnd: 1))
        // Empty, malformed, negative, oversized and partial: nothing is confirmed.
        #expect(c(nil, 1) == .unconfirmed)
        #expect(c("", 1) == .unconfirmed)
        #expect(c("{}", 1) == .unconfirmed)
        #expect(c("not json", 1) == .unconfirmed)
        #expect(c(#"{"accepted":"1","duplicates":0}"#, 1) == .unconfirmed)
        #expect(c(#"{"accepted":-1,"duplicates":2}"#, 1) == .unconfirmed)
        #expect(c(#"{"accepted":2,"duplicates":0}"#, 1) == .unconfirmed)
        #expect(c(#"{"accepted":0,"duplicates":0}"#, 1) == .unconfirmed)
        #expect(c(#"{"accepted":1,"duplicates":0}"#, 2) == .unconfirmed)
        #expect(c(#"{"accepted":1,"duplicates":0,"sessionEnded":true}"#, 2) == .unconfirmed) // afterEnd missing
        #expect(c(#"{"accepted":1,"duplicates":0,"sessionEnded":true,"afterEnd":-1}"#, 0) == .unconfirmed)
        #expect(c(#"{"accepted":1,"duplicates":0,"sessionEnded":true,"afterEnd":5}"#, 2) == .unconfirmed)
        #expect(c(#"{"accepted":0,"duplicates":0}"#, 0) == .unconfirmed) // an empty batch confirms nothing
        // Audit #228: readings from before the device's interval are refused too, and counted apart.
        #expect(c(#"{"accepted":1,"duplicates":0,"sessionEnded":true,"afterEnd":1,"beforeStart":2}"#, 4)
                == .acceptedSessionEnded(accepted: 1, duplicates: 0, afterEnd: 3))
        #expect(c(#"{"accepted":1,"duplicates":0,"sessionEnded":true,"afterEnd":0,"beforeStart":2}"#, 4) == .unconfirmed)
        #expect(c(#"{"accepted":1,"duplicates":0,"sessionEnded":true,"afterEnd":0,"beforeStart":-1}"#, 0) == .unconfirmed)
        #expect(c(#"{"accepted":2,"duplicates":0,"beforeStart":1}"#, 2) == .unconfirmed) // only after the end
    }

    @Test func plansBatchesInSeqOrderWithinTheServerLimit() throws {
        let samples = (0..<1203).reversed().map {
            Sample(seq: $0, t: now.addingTimeInterval(Double($0)), lat: 0, lon: 0, hAcc: 5, speed: nil, speedAcc: nil,
                   heading: nil, headingAcc: nil, hr: nil, battery: nil, source: .init(position: "x", hr: nil), synthetic: false)
        }
        let b = try BatchPlanner.batches(sessionId: "s", deviceId: "d", samples: samples, maxPerBatch: 10_000)
        #expect(b.map(\.samples.count) == [500, 500, 203])
        #expect(b.flatMap(\.samples).map(\.seq) == Array(0..<1203))
        #expect(try BatchPlanner.batches(sessionId: "s", deviceId: "d", samples: []).isEmpty)
    }
}

/// The client against a fake transport: requests, and how answers and failures surface.
@Suite struct ClientTests {
    final class Fake: HTTPTransport, @unchecked Sendable {
        var answers: [(Int, String)]
        var requests: [URLRequest] = []
        init(_ answers: [(Int, String)]) { self.answers = answers }
        func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
            requests.append(request)
            guard !answers.isEmpty else { throw URLError(.notConnectedToInternet) }
            let (s, b) = answers.removeFirst()
            return (s, Data(b.utf8))
        }
    }

    let server = ServerAddress(URL(string: "https://kinetics.example")!)!

    @Test func lookupSendsTheNormalizedCodeAndSurfacesErrors() async throws {
        let fake = Fake([(404, #"{"error":"code_not_found"}"#), (429, #"{"error":"too_many_attempts"}"#)])
        let client = KineticsClient(server: server, transport: fake)
        await #expect(throws: APIError(status: 404, code: "code_not_found")) { try await client.lookup(code: "abcd-efgh") }
        await #expect(throws: APIError(status: 429, code: "too_many_attempts")) { try await client.lookup(code: "abcdefgh") }
        await #expect(throws: APIError(status: nil, code: "network")) { try await client.lookup(code: "abcdefgh") }
        let r = fake.requests[0]
        #expect(r.url?.absoluteString == "https://kinetics.example/v1/enroll/lookup")
        #expect(r.httpMethod == "POST")
        #expect(String(decoding: r.httpBody ?? Data(), as: UTF8.self) == #"{"code":"ABCDEFGH"}"#)
    }

    static func sample(_ seq: Int) -> Sample {
        Sample(seq: seq, t: Date(timeIntervalSince1970: 1_800_000_000 + Double(seq)), lat: 21.3, lon: -157.8, hAcc: 5,
               speed: nil, speedAcc: nil, heading: nil, headingAcc: nil, hr: nil, battery: nil,
               source: .init(position: "ios.corelocation", hr: nil), synthetic: false)
    }

    @Test func sendCarriesTheCredentialAndNeverThrows() async {
        let fake = Fake([(202, #"{"accepted":2,"duplicates":0}"#), (409, #"{"error":"session_ended"}"#)])
        let client = KineticsClient(server: server, transport: fake)
        let batch = TelemetryBatch(sessionId: "s", deviceId: "d", samples: [Self.sample(0), Self.sample(1)])
        #expect(await client.send(batch, credential: "kd_x") == .accepted(accepted: 2, duplicates: 0))
        #expect(await client.send(batch, credential: "kd_x") == .stop(.sessionEnded))
        #expect(await client.send(batch, credential: "kd_x") == .retry) // offline
        #expect(fake.requests[0].value(forHTTPHeaderField: "Authorization") == "Bearer kd_x")
        #expect(fake.requests[0].url?.path == "/v1/telemetry")
    }

    /// #172: a malformed acknowledgment never releases queued samples; the same sequence numbers are sent again.
    @Test func anUnconfirmedAcknowledgmentKeepsTheQueue() async {
        let fake = Fake([(202, ""), (202, #"{"accepted":2,"duplicates":0}"#), (202, #"{"accepted":-1,"duplicates":2}"#),
                         (202, #"{"accepted":0,"duplicates":0}"#), (202, #"{"accepted":1,"duplicates":0}"#)])
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: t0.addingTimeInterval(3600))
        _ = e.start(now: t0)
        e.ingest(LocationFix(timestamp: t0.addingTimeInterval(0.5), latitude: 21.3, longitude: -157.8, horizontalAccuracy: 5),
                 now: t0.addingTimeInterval(0.5))
        let session = RecordingSession(engine: e, client: KineticsClient(server: server, transport: fake), credential: "kd_x")
        var at = t0.addingTimeInterval(2)
        for _ in 0..<4 {
            let now = at
            #expect(await session.pump(now: { now }) == 1)
            let st = await session.status
            #expect(st.queued == 1 && st.sent == 0 && st.holding)
            at = at.addingTimeInterval(120) // past any backoff
        }
        let now = at
        #expect(await session.pump(now: { now }) == 1)
        let done = await session.status
        #expect(done.queued == 0 && done.sent == 1)
        let seqs = fake.requests.compactMap { $0.httpBody.flatMap { try? JSONDecoder().decode(TelemetryBatch.self, from: $0) }?.samples.map(\.seq) }
        #expect(seqs == [[0], [0], [0], [0], [0]])
    }

    /// #204: the session check reads only the server's own answers.
    @Test func theSessionCheckReadsOnlyTheServersOwnAnswers() async {
        func c(_ status: Int?, _ body: String) -> SessionCheck { SessionCheck.classify(status: status, body: Data(body.utf8)) }
        #expect(c(200, #"{"state":"active","sessionId":"s","deviceId":"d"}"#) == .active)
        #expect(c(200, "{}") == .unknown)
        #expect(c(409, #"{"error":"session_ended"}"#) == .stop(.sessionEnded))
        #expect(c(404, #"{"error":"session_not_found"}"#) == .stop(.sessionEnded))
        #expect(c(404, #"{"error":"device_not_registered"}"#) == .stop(.sessionEnded))
        #expect(c(404, #"{"message":"Route GET:/v1/device/session not found","error":"Not Found"}"#) == .unknown)
        #expect(c(401, #"{"error":"invalid_credentials"}"#) == .stop(.credentialRefused))
        #expect(c(nil, "") == .unknown && c(503, "") == .unknown)
        #expect(!SessionCheck.stop(.sessionEnded).mayStart && SessionCheck.active.mayStart && SessionCheck.unknown.mayStart)
        let fake = Fake([(200, #"{"state":"active"}"#)])
        #expect(await KineticsClient(server: server, transport: fake).checkSession(credential: "kd_x") == .active)
        #expect(fake.requests[0].httpMethod == "GET" && fake.requests[0].url?.path == "/v1/device/session")
        #expect(fake.requests[0].value(forHTTPHeaderField: "Authorization") == "Bearer kd_x")
    }
}

/// #205: agreement belongs to the person it was given for.
@Suite struct DisclosureConsentTests {
    typealias ID = DisclosureConsent.Identity
    let a = ID(code: "YR7F7S", disclosureVersion: "2026-12-01", athleteId: "ath-a")
    let b = ID(code: "YR7F7S", disclosureVersion: "2026-12-01", athleteId: "ath-b")

    @Test func switchingRosterEntriesRequiresFreshAgreement() {
        var c = DisclosureConsent()
        c.setAgreed(true, for: a)
        #expect(c.isValid(for: a, needsAdultSelfTest: false))
        #expect(!c.isValid(for: b, needsAdultSelfTest: false)) // A's answer never counts for B
        c.identityChanged(to: b)
        #expect(!c.agreed && !c.isValid(for: b, needsAdultSelfTest: false))
        c.identityChanged(to: a) // and back: still cleared
        #expect(!c.isValid(for: a, needsAdultSelfTest: false))
        c.setAgreed(true, for: b)
        #expect(c.isValid(for: b, needsAdultSelfTest: false))
    }

    @Test func editingANameOrMarkerClearsAgreementAndTheAdultConfirmation() {
        let p = ID(code: "YR7F7S", disclosureVersion: "v", label: "Alex", marker: "7")
        var c = DisclosureConsent()
        c.setAgreed(true, for: p)
        c.setAdultSelfTest(true, for: p)
        #expect(c.isValid(for: p, needsAdultSelfTest: true))
        c.identityChanged(to: ID(code: "YR7F7S", disclosureVersion: "v", label: " Alex ", marker: "7")) // same, trimmed
        #expect(c.isValid(for: p, needsAdultSelfTest: true))
        c.identityChanged(to: ID(code: "YR7F7S", disclosureVersion: "v", label: "Alex", marker: "8"))
        #expect(!c.agreed && !c.adultSelfTest)
        c.setAgreed(true, for: p)
        #expect(!c.isValid(for: p, needsAdultSelfTest: true)) // the adult confirmation is needed again
        c.setAdultSelfTest(true, for: p)
        c.identityChanged(to: ID(code: "YR7F7S", disclosureVersion: "v", label: "Blake", marker: "7"))
        #expect(!c.agreed && !c.adultSelfTest)
    }

    @Test func goingBackClearsAndSubmissionRechecksTheIdentity() {
        let invitee = ID(code: "ABCDEFGH", disclosureVersion: "v", confirmedInvitee: true)
        var c = DisclosureConsent()
        c.setAgreed(true, for: invitee)
        c.clear() // Back to the identity screen
        #expect(!c.isValid(for: invitee, needsAdultSelfTest: false))
        c.setAgreed(true, for: invitee)
        #expect(!c.isValid(for: ID(code: "ABCDEFGH", disclosureVersion: "v", confirmedInvitee: false), needsAdultSelfTest: false))
        #expect(!c.isValid(for: ID(code: "ABCDEFGH", disclosureVersion: "newer", confirmedInvitee: true), needsAdultSelfTest: false))
        #expect(c.isValid(for: invitee, needsAdultSelfTest: false))
    }
}
