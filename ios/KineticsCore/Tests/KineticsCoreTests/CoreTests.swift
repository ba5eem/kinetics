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
        #expect(r.server.absoluteString == "https://kinetics.school.example")
        #expect(r.code == "YPNBVSBS")
        let port = try #require(EnrollmentCode.parseLink("https://10.0.0.5:8443/enroll#YR7F7S"))
        #expect(port.server.absoluteString == "https://10.0.0.5:8443")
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
        #expect(SendClassifier.classify(status: 202, body: Data(#"{"accepted":3,"duplicates":1}"#.utf8)) == .accepted(accepted: 3, duplicates: 1))
        for s in [400, 413, 422] { #expect(SendClassifier.classify(status: s, body: nil) == .stop(.rejectedByServer)) }
        for s in [401, 403] { #expect(SendClassifier.classify(status: s, body: nil) == .stop(.credentialRefused)) }
        for s in [404, 409] { #expect(SendClassifier.classify(status: s, body: nil) == .stop(.sessionEnded)) }
        for s in [nil, 429, 500, 502, 503] { #expect(SendClassifier.classify(status: s, body: nil) == .retry) }
    }

    @Test func plansBatchesInSeqOrderWithinTheServerLimit() {
        let samples = (0..<1203).reversed().map {
            Sample(seq: $0, t: now.addingTimeInterval(Double($0)), lat: 0, lon: 0, hAcc: 5, speed: nil, speedAcc: nil,
                   heading: nil, headingAcc: nil, hr: nil, battery: nil, source: .init(position: "x", hr: nil), synthetic: false)
        }
        let b = BatchPlanner.batches(sessionId: "s", deviceId: "d", samples: samples, maxPerBatch: 10_000)
        #expect(b.map(\.samples.count) == [500, 500, 203])
        #expect(b.flatMap(\.samples).map(\.seq) == Array(0..<1203))
        #expect(BatchPlanner.batches(sessionId: "s", deviceId: "d", samples: []).isEmpty)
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

    @Test func sendCarriesTheCredentialAndNeverThrows() async {
        let fake = Fake([(202, #"{"accepted":1,"duplicates":0}"#), (409, #"{"error":"session_ended"}"#)])
        let client = KineticsClient(server: server, transport: fake)
        let batch = TelemetryBatch(sessionId: "s", deviceId: "d", samples: [])
        #expect(await client.send(batch, credential: "kd_x") == .accepted(accepted: 1, duplicates: 0))
        #expect(await client.send(batch, credential: "kd_x") == .stop(.sessionEnded))
        #expect(await client.send(batch, credential: "kd_x") == .retry) // offline
        #expect(fake.requests[0].value(forHTTPHeaderField: "Authorization") == "Bearer kd_x")
        #expect(fake.requests[0].url?.path == "/v1/telemetry")
    }
}
