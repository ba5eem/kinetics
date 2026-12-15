import Foundation
import Testing
@testable import KineticsCore

/// The app's JSON against fixtures that `packages/telemetry/src/ios-contract.test.ts` validates with the server's
/// own zod schemas. If either side changes the wire format, one of the two test suites fails.
@Suite struct ContractTests {
    static func fixture(_ name: String) throws -> Data {
        let url = try #require(Bundle.module.url(forResource: "Fixtures/\(name)", withExtension: "json"))
        return try Data(contentsOf: url)
    }

    /// JSON objects compared as values (key order and 12 vs 12.0 do not matter).
    static func same(_ a: Data, _ b: Data) throws -> Bool {
        let x = try JSONSerialization.jsonObject(with: a) as? NSDictionary
        let y = try JSONSerialization.jsonObject(with: b) as? NSDictionary
        return x != nil && x == y
    }

    @Test func constantsMatchTheServer() throws {
        struct Pinned: Decodable {
            var telemetrySchemaID: String; var maxSamplesPerBatch: Int; var disclosureVersion: String
            var codeAlphabet: String; var inviteLength: Int; var sessionCodeLength: Int
        }
        let p = try JSONDecoder().decode(Pinned.self, from: Self.fixture("contract"))
        #expect(p.telemetrySchemaID == Contract.telemetrySchemaID)
        #expect(p.maxSamplesPerBatch == Contract.maxSamplesPerBatch)
        #expect(p.disclosureVersion == Contract.disclosureVersion)
        #expect(p.codeAlphabet == EnrollmentCode.alphabet)
        #expect(p.inviteLength == EnrollmentCode.inviteLength)
        #expect(p.sessionCodeLength == EnrollmentCode.sessionCodeLength)
    }

    static let t0 = WireTime.parse("2026-12-13T16:00:00.250Z")!

    @Test func batchEncodesExactlyAsTheFixture() throws {
        let src = SampleSource(position: "ios.corelocation", hr: nil)
        let batch = TelemetryBatch(sessionId: "ses_example01", deviceId: "dev_example01", samples: [
            Sample(seq: 0, t: Self.t0, lat: 21.3069, lon: -157.8583, hAcc: 4.5, speed: 3.2, speedAcc: 0.4,
                   heading: 87.5, headingAcc: 12, hr: nil, battery: 0.82, source: src, synthetic: false),
            Sample(seq: 1, t: Self.t0.addingTimeInterval(1), lat: 21.30692, lon: -157.85827, hAcc: 4.7, speed: nil,
                   speedAcc: nil, heading: nil, headingAcc: nil, hr: 142, battery: nil,
                   source: SampleSource(position: "ios.corelocation", hr: "ble.hrs"), synthetic: false),
        ])
        let encoded = try JSONEncoder().encode(batch)
        #expect(try Self.same(encoded, Self.fixture("batch")))
        // Unknown values are present as null, not left out and never 0.
        let text = String(decoding: encoded, as: UTF8.self)
        #expect(text.contains("\"speed\":null"))
        #expect(text.contains("\"hr\":null"))
        // And it decodes back to the same values.
        #expect(try JSONDecoder().decode(TelemetryBatch.self, from: Self.fixture("batch")) == batch)
    }

    static let device = EnrollingDevice(clientKind: .ios_app, clientLabel: "iPhone · Kinetics app",
                                        capabilities: .init(position: true, speed: true, heading: true, hr: false, battery: true),
                                        expectedIntervalS: 1)

    @Test func inviteClaimEncodesExactlyAsTheFixture() throws {
        let claim = ClaimRequest(code: "ABCDEFGH", disclosureVersion: Contract.disclosureVersion, device: Self.device)
        #expect(try Self.same(JSONEncoder().encode(claim), Self.fixture("claim-invite")))
    }

    @Test func sessionCodeClaimEncodesExactlyAsTheFixture() throws {
        var device = Self.device
        device.capabilities.hr = true
        let claim = ClaimRequest(code: "ABCDEF", disclosureVersion: Contract.disclosureVersion, adultSelfTest: true,
                                 participant: .init(label: "Dev tester", marker: "D"), device: device)
        #expect(try Self.same(JSONEncoder().encode(claim), Self.fixture("claim-session-code")))
    }

    @Test func decodesEveryClaimAndPollAnswer() throws {
        let enrolled = #"{"status":"enrolled","sessionId":"ses_1","sessionName":"Test","deviceId":"dev_1","label":"A","marker":"1","synthetic":false,"credential":"kd_secret","expiresAt":"2026-12-14T04:00:00.000Z"}"#
        guard case .enrolled(let c) = try JSONDecoder().decode(ClaimOutcome.self, from: Data(enrolled.utf8)) else {
            Issue.record("not enrolled"); return
        }
        #expect(c.deviceId == "dev_1")
        #expect(c.expiry == WireTime.parse("2026-12-14T04:00:00Z"))
        let pending = #"{"status":"pending","requestId":"req_1","token":"kr_abc","matchCode":"0427","expiresAt":"2026-12-13T16:10:00.000Z"}"#
        #expect(try JSONDecoder().decode(ClaimOutcome.self, from: Data(pending.utf8))
                == .pending(token: "kr_abc", matchCode: "0427", expiresAt: "2026-12-13T16:10:00.000Z"))
        let polled = #"{"status":"pending","matchCode":"0427","expiresAt":"2026-12-13T16:10:00.000Z"}"#
        #expect(try JSONDecoder().decode(ClaimOutcome.self, from: Data(polled.utf8))
                == .pending(token: nil, matchCode: "0427", expiresAt: "2026-12-13T16:10:00.000Z"))
        for (s, expected) in [("denied", ClaimOutcome.denied), ("expired", .expired), ("collected", .collected)] {
            let o = try JSONDecoder().decode(ClaimOutcome.self, from: Data(#"{"status":"\#(s)"}"#.utf8))
            #expect(o == expected) // exact: swapping two outcomes fails (#181)
        }
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(ClaimOutcome.self, from: Data(#"{"status":"maybe"}"#.utf8)) }
    }

    /// #184: every heart-rate label the mapper emits passes the server's 64-code-point rule (zod 4.6 counts code points),
    /// with the same cases the TypeScript test runs through the server's schema.
    @Test func heartRateSourceLabelsFollowTheServersLengthRule() throws {
        struct Case: Decodable { var name: String; var input: String; var emitted: String? }
        struct Sources: Decodable { var maxLength: Int; var cases: [Case]; var overlong: [String] }
        let f = try JSONDecoder().decode(Sources.self, from: Self.fixture("sources"))
        #expect(f.maxLength == SampleSource.maxLabelLength)
        let fix = LocationFix(timestamp: Self.t0, latitude: 21.3, longitude: -157.8, horizontalAccuracy: 5)
        for c in f.cases {
            #expect(SampleSource.label(c.input) == c.emitted, "\(c.name)")
            let sample = try FixMapping.sample(from: fix, seq: 0, previous: nil, hr: (140, c.input)).get()
            #expect(sample.source.hr == c.emitted, "\(c.name)")
            // Without a usable label the heart rate is left out with it: never a reading without provenance.
            #expect(sample.hr == (c.emitted == nil ? nil : 140), "\(c.name)")
            #expect(sample.wireProblem == nil, "\(c.name)")
            if let e = c.emitted { #expect(e.unicodeScalars.count <= 64 && !e.isEmpty, "\(c.name)") }
            _ = try JSONEncoder().encode(sample)
        }
        // A sample built with an overlong label by hand is refused before upload, not sent to fail the batch.
        for label in f.overlong {
            var sample = try FixMapping.sample(from: fix, seq: 0, previous: nil).get()
            sample.source.hr = label
            sample.hr = 140
            #expect(sample.wireProblem != nil)
            #expect(throws: EncodingError.self) { try JSONEncoder().encode(sample) }
            #expect(throws: BatchPlanError.invalidSamples([0])) {
                try BatchPlanner.batches(sessionId: "s", deviceId: "d", samples: [sample])
            }
        }
    }
}
