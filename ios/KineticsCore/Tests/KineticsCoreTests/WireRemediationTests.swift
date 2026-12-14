import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import KineticsCore

/// P08-R01 audit batch ios-02: wire time, sequence numbers, enrollment links and coordinate pairs (#175–#179).
@Suite struct WireRemediationTests {
    struct Times: Decodable { var valid: [String]; var invalid: [String] }

    // MARK: #176 parsing

    /// The same strings as `packages/telemetry/src/ios-contract.test.ts` checks against `z.iso.datetime`.
    @Test func parsesExactlyTheWireTimesTheServerAccepts() throws {
        let times = try JSONDecoder().decode(Times.self, from: ContractTests.fixture("times"))
        for t in times.valid { #expect(WireTime.parse(t) != nil, "\(t) should parse") }
        for t in times.invalid { #expect(WireTime.parse(t) == nil, "\(t) should be refused") }
    }

    @Test func parsedValuesAreTheRightInstants() throws {
        func secs(_ s: String) throws -> Double { try #require(WireTime.parse(s)).timeIntervalSince1970 }
        #expect(try secs("1970-01-01T00:00:00Z") == 0)
        #expect(try secs("2024-02-29T00:00:00Z") == 1_709_164_800) // a real leap day
        #expect(try secs("2024-03-01T00:00:00Z") - secs("2024-02-29T00:00:00Z") == 86_400)
        #expect(abs(try secs("2026-12-13T01:02:03.456Z") - 1_797_123_723.456) < 0.0005)
        #expect(try secs("2026-12-13T01:02:03Z") == 1_797_123_723) // whole seconds
        // An offset names the same instant as UTC.
        #expect(try secs("2026-12-13T06:32:03+05:30") == secs("2026-12-13T01:02:03Z"))
        #expect(try secs("2026-12-12T15:02:03-10:00") == secs("2026-12-13T01:02:03Z"))
        // Pre-epoch with a fraction.
        #expect(abs(try secs("1969-12-31T23:59:59.250Z") - -0.75) < 0.0005)
    }

    /// A credential whose expiry is not a valid time has no expiry (nil), never a different, valid deadline.
    @Test func anInvalidCredentialExpiryIsNotADeadline() throws {
        func credential(_ expiresAt: String) throws -> DeviceCredential {
            try JSONDecoder().decode(DeviceCredential.self, from: Data("""
                {"sessionId":"ses_1","sessionName":"T","deviceId":"dev_1","label":"A","marker":"1","synthetic":false,
                 "credential":"kd_x","expiresAt":"\(expiresAt)"}
                """.utf8))
        }
        #expect(try credential("2026-12-14T04:00:00.000Z").expiry == WireTime.parse("2026-12-14T04:00:00Z"))
        for bad in ["2026-02-30T04:00:00.000Z", "2026-12-14T04:00:00.000Ztail", "2026-12-14T04:00:00.000"] {
            let c = try credential(bad)
            #expect(c.expiry == nil)
            #expect(RecordingEngine(credential: c) == nil) // no recording without a valid deadline
        }
    }

    @Test func sampleDecodingRefusesAnInvalidTime() {
        for t in ["2026-12-13T03:33:00Ztail", "2026-02-30T00:00:00Z", "2026-12-13T03:33:00+05"] {
            let json = #"{"seq":0,"t":"\#(t)","lat":1,"lon":2,"synthetic":false}"#
            #expect(throws: DecodingError.self) { try JSONDecoder().decode(Sample.self, from: Data(json.utf8)) }
        }
    }

    // MARK: #175 formatting

    @Test func formatsTheSupportedRangeAndRoundsMilliseconds() {
        #expect(WireTime.format(Date(timeIntervalSince1970: WireTime.supported.lowerBound)) == "0000-01-01T00:00:00.000Z")
        #expect(WireTime.format(Date(timeIntervalSince1970: WireTime.supported.upperBound)) == "9999-12-31T23:59:59.999Z")
        // Rounding across a second, a minute, a day and a year.
        #expect(WireTime.format(Date(timeIntervalSince1970: 0.9996)) == "1970-01-01T00:00:01.000Z")
        #expect(WireTime.format(Date(timeIntervalSince1970: 1_798_761_599.9997)) == "2027-01-01T00:00:00.000Z")
        // Before 1970: the fraction counts forward from the whole second below.
        #expect(WireTime.format(Date(timeIntervalSince1970: -0.75)) == "1969-12-31T23:59:59.250Z")
        #expect(WireTime.format(Date(timeIntervalSince1970: -0.0004)) == "1970-01-01T00:00:00.000Z")
        #expect(WireTime.format(Date(timeIntervalSince1970: -86_400.001)) == "1969-12-30T23:59:59.999Z")
        #expect(WireTime.format(Date(timeIntervalSince1970: 1_709_164_800)) == "2024-02-29T00:00:00.000Z")
        // Every formatted value parses back to the same millisecond.
        for s in [-62_167_219_200.0, -1.5, 0, 1_797_123_723.456, 253_402_300_799.999] {
            let text = WireTime.format(Date(timeIntervalSince1970: s))
            #expect(text.flatMap(WireTime.parse).map { abs($0.timeIntervalSince1970 - s) < 0.0005 } == true, "\(s)")
        }
    }

    /// Non-finite and out-of-range dates are refused without terminating the process (#175).
    @Test func unrepresentableDatesAreRefusedNotTrapped() throws {
        let bad: [Double] = [.nan, .infinity, -.infinity, .greatestFiniteMagnitude, -.greatestFiniteMagnitude,
                             WireTime.supported.lowerBound - 0.001, WireTime.supported.upperBound + 0.001, 1e300]
        let src = SampleSource(position: "ios.corelocation", hr: nil)
        for s in bad {
            let date = Date(timeIntervalSince1970: s)
            #expect(WireTime.format(date) == nil, "\(s)")
            // Direct encoding: an EncodingError, not a crash.
            let sample = Sample(seq: 0, t: date, lat: 1, lon: 2, hAcc: 5, speed: nil, speedAcc: nil, heading: nil,
                                headingAcc: nil, hr: nil, battery: nil, source: src, synthetic: false)
            #expect(throws: EncodingError.self) { try JSONEncoder().encode(sample) }
            // Mapping: a counted rejection.
            let fix = LocationFix(timestamp: date, latitude: 1, longitude: 2, horizontalAccuracy: 5)
            #expect(FixMapping.sample(from: fix, seq: 0, previous: nil) == .failure(.init(.invalidTime)))
        }
    }

    /// The engine counts a fix with an invalid time and keeps recording; nothing unsendable is queued, so a batch
    /// send cannot fail because of it.
    @Test func anInvalidTimeNeverReachesABatch() throws {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: t0.addingTimeInterval(3600))
        let started = e.start(now: t0)
        #expect(started)
        for bad in [Double.nan, .infinity, 1e300] {
            let r = e.ingest(LocationFix(timestamp: Date(timeIntervalSince1970: bad), latitude: 1, longitude: 2,
                                         horizontalAccuracy: 5), now: t0.addingTimeInterval(1))
            #expect(r == .rejected(.invalidTime))
        }
        #expect(e.status.rejected[.invalidTime] == 3 && e.isRecording)
        #expect(e.ingest(LocationFix(timestamp: t0.addingTimeInterval(2), latitude: 1, longitude: 2, horizontalAccuracy: 5),
                         now: t0.addingTimeInterval(2)) == .recorded(seq: 0))
        let next = e.nextBatch(now: t0.addingTimeInterval(5))
        let batch = try #require(next)
        #expect(batch.samples.count == 1)
        #expect(try JSONEncoder().encode(batch).count > 0)
    }

    /// A sample that cannot be encoded fails its request without a crash (the client reports it, never traps).
    @Test func theClientReportsAnUnencodableBatchWithoutCrashing() async throws {
        final class Counting: HTTPTransport, @unchecked Sendable {
            var calls = 0
            func send(_ request: URLRequest) async throws -> (status: Int, body: Data) { calls += 1; return (202, Data()) }
        }
        let transport = Counting()
        let client = KineticsClient(server: ServerAddress(URL(string: "https://k.example")!)!, transport: transport)
        let bad = Sample(seq: 0, t: Date(timeIntervalSince1970: .nan), lat: 1, lon: 2, hAcc: 5, speed: nil, speedAcc: nil,
                         heading: nil, headingAcc: nil, hr: nil, battery: nil, source: .init(position: nil, hr: nil),
                         synthetic: false)
        let outcome = await client.send(TelemetryBatch(sessionId: "s", deviceId: "d", samples: [bad]), credential: "kd_x")
        #expect(outcome == .stop(.rejectedByServer))
        #expect(transport.calls == 0) // nothing was sent
    }

    // MARK: #177 sequence numbers

    static func sample(_ seq: Int, lat: Double = 1, at: Double = 0) -> Sample {
        Sample(seq: seq, t: Date(timeIntervalSince1970: 1_800_000_000 + at), lat: lat, lon: 2, hAcc: 5, speed: nil,
               speedAcc: nil, heading: nil, headingAcc: nil, hr: nil, battery: nil,
               source: .init(position: "ios.corelocation", hr: nil), synthetic: false)
    }

    @Test func theMapperOnlyEmitsSequenceNumbersTheServerAccepts() throws {
        let fix = LocationFix(timestamp: Date(timeIntervalSince1970: 1_800_000_000), latitude: 1, longitude: 2, horizontalAccuracy: 5)
        #expect(try FixMapping.sample(from: fix, seq: 0, previous: nil).get().seq == 0)
        #expect(try FixMapping.sample(from: fix, seq: 9_007_199_254_740_991, previous: nil).get().seq == 9_007_199_254_740_991)
        #expect(FixMapping.sample(from: fix, seq: -1, previous: nil) == .failure(.init(.sequenceExhausted)))
        #expect(FixMapping.sample(from: fix, seq: 9_007_199_254_740_992, previous: nil) == .failure(.init(.sequenceExhausted)))
        // Encoding refuses the same values directly.
        #expect(throws: EncodingError.self) { try JSONEncoder().encode(Self.sample(-1)) }
        #expect(throws: EncodingError.self) { try JSONEncoder().encode(Self.sample(9_007_199_254_740_992)) }
        #expect(throws: Never.self) { try JSONEncoder().encode(Self.sample(9_007_199_254_740_991)) }
    }

    @Test func identicalRepeatsAreSentOnceAndConflictsAreReportedBeforeUpload() throws {
        // An identical repeat (a resend) is planned once, in order, within the batch limit.
        let normal = (0..<1001).map { Self.sample($0, at: Double($0)) }
        let planned = try BatchPlanner.batches(sessionId: "s", deviceId: "d", samples: normal + normal.prefix(3).reversed(),
                                               maxPerBatch: 500)
        #expect(planned.map(\.samples.count) == [500, 500, 1])
        #expect(planned.flatMap(\.samples).map(\.seq) == Array(0..<1001))

        // The same seq with different contents, even when a split would put them in different batches.
        var conflicting = normal
        conflicting.append(Self.sample(700, lat: 9, at: 700))
        #expect(throws: BatchPlanError.conflictingDuplicates([700])) {
            try BatchPlanner.batches(sessionId: "s", deviceId: "d", samples: conflicting, maxPerBatch: 100)
        }
        // Deterministic, whatever the order the samples arrive in.
        #expect(throws: BatchPlanError.conflictingDuplicates([3, 700])) {
            try BatchPlanner.batches(sessionId: "s", deviceId: "d",
                                     samples: (conflicting + [Self.sample(3, lat: 7, at: 3)]).reversed(), maxPerBatch: 2)
        }
        // Out of the wire range: refused before anything is planned.
        #expect(throws: BatchPlanError.sequenceOutOfRange([-1, 9_007_199_254_740_992])) {
            try BatchPlanner.batches(sessionId: "s", deviceId: "d",
                                     samples: [Self.sample(9_007_199_254_740_992), Self.sample(0), Self.sample(-1)])
        }
        #expect(throws: BatchPlanError.invalidSamples([4])) {
            var s = Self.sample(4); s.lon = nil
            return try BatchPlanner.batches(sessionId: "s", deviceId: "d", samples: [s])
        }
    }

    // MARK: #178 enrollment links

    @Test func everyAcceptedLinkIsAValidServerAddress() throws {
        let https = try #require(EnrollmentCode.parseLink("https://kinetics.school.example/enroll#YPNB-VSBS"))
        #expect(https.server.base == URL(string: "https://kinetics.school.example")! && https.code == "YPNBVSBS")
        let port = try #require(EnrollmentCode.parseLink("https://kinetics.school.example:8443/enroll/#YR7F7S"))
        #expect(port.server.base.scheme == "https" && port.server.base.host == "kinetics.school.example"
                && port.server.base.port == 8443)
        // Loopback HTTP stays allowed for development, explicitly, and matches a typed address exactly.
        let loop = try #require(EnrollmentCode.parseLink("http://127.0.0.1:4000/enroll#YR7F7S"))
        #expect(loop.server == ServerAddress(URL(string: "http://127.0.0.1:4000")!))
        let local = try #require(EnrollmentCode.parseLink("http://localhost:4000/enroll#YR7F7S"))
        #expect(local.server == ServerAddress(URL(string: "http://localhost:4000")!))

        for refused in [
            "http://kinetics.school.example/enroll#YR7F7S", // clear text to a real host
            "http://192.168.1.10:4000/enroll#YR7F7S",
            "https://kinetics.school.example/enroll?next=elsewhere#YR7F7S", // unexpected query
            "https://kinetics.school.example/enroll?#YR7F7S", // empty query
            "https:///enroll#YR7F7S", // no host
            "https:/enroll#YR7F7S",
            "https://user:pw@kinetics.school.example/enroll#YR7F7S",
            "https://kinetics.school.example/enroll/extra#YR7F7S",
            "https://kinetics.school.example/enroll#",
            "ftp://kinetics.school.example/enroll#YR7F7S",
        ] {
            #expect(EnrollmentCode.parseLink(refused) == nil, "\(refused)")
        }
        // A typed address follows the same policy.
        #expect(ServerAddress(URL(string: "https://kinetics.school.example?x=1")!) == nil)
        #expect(ServerAddress(URL(string: "https://kinetics.school.example#frag")!) == nil)
    }

    // MARK: #179 coordinate pairs

    @Test func decodedSamplesKeepTheirCoordinatesOrAreRefused() throws {
        let root = try #require(JSONSerialization.jsonObject(with: ContractTests.fixture("samples")) as? [String: Any])
        let valid = try #require(root["valid"] as? [String: Any])
        let invalid = try #require(root["invalid"] as? [String: Any])
        #expect(valid.count == 4 && invalid.count == 7)
        for (name, object) in valid {
            let data = try JSONSerialization.data(withJSONObject: object)
            let sample = try JSONDecoder().decode(Sample.self, from: data)
            // Decode then re-encode: the same JSON, so no position is silently lost.
            #expect(try ContractTests.same(JSONEncoder().encode(sample), data), "\(name)")
        }
        let local = try JSONDecoder().decode(Sample.self, from: JSONSerialization.data(withJSONObject: valid["local"]!))
        #expect(local.x == 3 && local.y == 5 && local.lat == nil)
        for (name, object) in invalid {
            let data = try JSONSerialization.data(withJSONObject: object)
            #expect(throws: DecodingError.self, "\(name)") { try JSONDecoder().decode(Sample.self, from: data) }
        }
        // The phone's own samples are geographic and encode x/y as null, exactly as before.
        let phone = try FixMapping.sample(from: LocationFix(timestamp: Date(timeIntervalSince1970: 1_800_000_000),
                                                            latitude: 1, longitude: 2, horizontalAccuracy: 5),
                                          seq: 0, previous: nil).get()
        let text = String(decoding: try JSONEncoder().encode(phone), as: UTF8.self)
        #expect(text.contains("\"x\":null") && text.contains("\"y\":null"))
        // An incomplete or mixed pair built in code is refused when encoding.
        var mixed = phone; mixed.x = 3; mixed.y = 5
        #expect(throws: EncodingError.self) { try JSONEncoder().encode(mixed) }
        var half = phone; half.lat = nil; half.lon = nil; half.x = 3
        #expect(throws: EncodingError.self) { try JSONEncoder().encode(half) }
    }
}
