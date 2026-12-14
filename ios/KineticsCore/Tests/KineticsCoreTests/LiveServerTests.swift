import Foundation
import Testing
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import KineticsCore

/// The Swift client against a running Kinetics server: enrollment by invitation and by session code (with the
/// coach's approval), telemetry, duplicates, and the stops a device must obey. Runs only when
/// `KINETICS_LIVE_SERVER` (the API's address) and `KINETICS_LIVE_TOKEN` (a coach API token) are set; see
/// `ios/KineticsCore/scripts/live-contract.sh`. The coach's side is plain HTTP here, as the web app would do it.
/// The session is an adult developer test at an arbitrary point (open water off Honolulu), not anyone's location.
enum Live {
    static let env = ProcessInfo.processInfo.environment
    static let configured = env["KINETICS_LIVE_SERVER"] != nil && env["KINETICS_LIVE_TOKEN"] != nil
}

@Suite(.enabled(if: Live.configured), .serialized)
struct LiveServerTests {
    let base = URL(string: Live.env["KINETICS_LIVE_SERVER"] ?? "http://127.0.0.1:4000")!
    let token = Live.env["KINETICS_LIVE_TOKEN"] ?? ""
    var client: KineticsClient { KineticsClient(server: ServerAddress(base)!) }

    /// A coach's request with the API token.
    func coach(_ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> (Int, [String: Any]) {
        var req = URLRequest(url: base.appendingPathComponent(path))
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, res) = try await URLSession.shared.data(for: req)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        return ((res as! HTTPURLResponse).statusCode, json)
    }

    func newSession() async throws -> String {
        let (status, s) = try await coach("POST", "v1/sessions", [
            "name": "iOS core contract test \(Int(Date().timeIntervalSince1970))", "synthetic": false,
            "purpose": "developer_test", "adultDeveloperConsent": true,
            "field": ["originLat": 21.26, "originLon": -157.91, "bearingDeg": 0],
        ])
        #expect(status == 201)
        return try #require(s["id"] as? String)
    }

    let device = EnrollingDevice(clientKind: .ios_app, clientLabel: "iPhone · Kinetics app (contract test)",
                                 capabilities: .init(position: true, speed: true, heading: true, hr: false, battery: true),
                                 expectedIntervalS: 1)

    /// `count` fixes one second apart, measured after `startedAt` (the person's Start) and before now. When a
    /// `gate` is given, each fix must be admitted by it, as the app's engine requires (#169).
    func fixes(from seq: Int, count: Int, after startedAt: Date, gate: inout RecordingGate) throws -> [Sample] {
        let now = Date()
        return try (0..<count).map { i in
            let fix = LocationFix(timestamp: startedAt.addingTimeInterval(0.5 + Double(i)), latitude: 21.26 + Double(i) * 0.00001,
                                  longitude: -157.91, horizontalAccuracy: 5, speed: 1.2, speedAccuracy: 0.3,
                                  course: 0, courseAccuracy: 15)
            #expect(gate.admit(measuredAt: fix.timestamp, now: now, maxAge: 60) == .admitted)
            return try FixMapping.sample(from: fix, seq: seq + i, previous: nil, battery: 0.9).get()
        }
    }

    /// A gate started `ago` seconds before now (the person's Start), for fixes measured since.
    func startedGate(_ expiry: Date, ago: TimeInterval) -> (RecordingGate, Date) {
        var gate = RecordingGate(credentialExpiry: expiry)
        let startedAt = Date().addingTimeInterval(-ago)
        _ = gate.start(now: startedAt)
        return (gate, startedAt)
    }

    @Test func invitationThenTelemetryThenRemoval() async throws {
        let session = try await newSession()
        let (s1, created) = try await coach("POST", "v1/sessions/\(session)/enrollments",
                                           ["kind": "invite", "ttlMinutes": 5, "participant": ["label": "Swift tester", "marker": "S"]])
        #expect(s1 == 201)
        let code = try #require(created["code"] as? String)
        let path = try #require(created["path"] as? String)
        // The QR link the coach's screen shows parses back to this server and code.
        #expect(path == "/enroll#" + EnrollmentCode.format(code))
        let link = try #require(EnrollmentCode.parseLink(base.absoluteString + path))
        #expect(link.code == EnrollmentCode.normalize(code))
        // The same server, by the same policy as a typed address (#178).
        #expect(link.server.base.scheme == base.scheme && link.server.base.host == base.host && link.server.base.port == base.port)

        let lookup = try await client.lookup(code: link.code)
        #expect(lookup.kind == .invite && lookup.mode == .participants && !lookup.synthetic)
        #expect(lookup.invitee?.label == "Swift tester")
        #expect(lookup.disclosure.version == Contract.disclosureVersion)
        // #212: the text the app shows (the server's own) names every measurement this device declares, battery too.
        #expect(lookup.disclosure.missingMentions(for: device.capabilities).isEmpty)
        #expect(device.capabilities.battery)

        // A stale disclosure version is refused: the person must have read the current text.
        await #expect(throws: APIError(status: 409, code: "disclosure_changed")) {
            try await client.claim(ClaimRequest(code: code, disclosureVersion: "2000-01-01", adultSelfTest: true, device: device))
        }
        guard case .enrolled(let cred) = try await client.claim(
            ClaimRequest(code: code, disclosureVersion: lookup.disclosure.version, adultSelfTest: true, device: device)
        ) else { Issue.record("not enrolled"); return }
        #expect(cred.sessionId == session && cred.label == "Swift tester" && !cred.synthetic)
        #expect(cred.credential.hasPrefix("kd_"))
        let expiry = try #require(cred.expiry)
        #expect(expiry > Date())
        // A used invitation cannot be claimed again.
        await #expect(throws: APIError.self) {
            try await client.claim(ClaimRequest(code: code, disclosureVersion: lookup.disclosure.version, adultSelfTest: true, device: device))
        }

        var (gate, startedAt) = startedGate(expiry, ago: 10)
        #expect(gate.isRecording)
        // A cached position from before Start is refused even though it arrives after Start (#169).
        #expect(gate.admit(measuredAt: startedAt.addingTimeInterval(-1), now: Date(), maxAge: 60) == .beforeStart)
        // P08-R01 (#204): the device can ask whether its session is running without sending a reading.
        #expect(await client.checkSession(credential: cred.credential) == .active)
        let samples = try fixes(from: 0, count: 5, after: startedAt, gate: &gate)
        for batch in try BatchPlanner.batches(sessionId: session, deviceId: cred.deviceId, samples: samples, maxPerBatch: 3) {
            let outcome = gate.apply(await client.send(batch, credential: cred.credential))
            #expect(outcome == .accepted(accepted: batch.samples.count, duplicates: 0))
        }
        // Resending is safe: the server deduplicates by seq.
        let again = TelemetryBatch(sessionId: session, deviceId: cred.deviceId, samples: samples)
        #expect(await client.send(again, credential: cred.credential) == .accepted(accepted: 0, duplicates: 5))
        // Another credential, or none that is valid: refused.
        #expect(await client.send(again, credential: "kd_notarealcredential000000000000") == .stop(.credentialRefused))

        // The server stored what the app sent, unknowns as null.
        let (st, traj) = try await coach("GET", "v1/sessions/\(session)/trajectory")
        #expect(st == 200)
        let dev = try #require((traj["devices"] as? [[String: Any]])?.first)
        let stored = try #require(dev["samples"] as? [[String: Any]])
        #expect(stored.count == 5)
        #expect(stored.first?["hAcc"] as? Double == 5)
        #expect(stored.first?["battery"] as? Double == 0.9) // what the disclosure now names (#212)
        #expect(stored.first?["synthetic"] as? Bool == false)

        // The coach removes the device: its next batch is refused and the gate stops recording.
        let (sr, _) = try await coach("POST", "v1/sessions/\(session)/devices/\(cred.deviceId)/revoke", [:])
        #expect(sr == 200)
        #expect(await client.checkSession(credential: cred.credential) == .stop(.credentialRefused))
        let next = TelemetryBatch(sessionId: session, deviceId: cred.deviceId,
                                  samples: try fixes(from: 5, count: 1, after: startedAt.addingTimeInterval(5), gate: &gate))
        gate.apply(await client.send(next, credential: cred.credential))
        #expect(gate.state == .stopped(.credentialRefused))
        let mayRecord = gate.mayRecord(now: Date())
        #expect(!mayRecord)
    }

    @Test func sessionCodeWaitsForTheCoachThenEndsWithTheSession() async throws {
        let session = try await newSession()
        let (s1, created) = try await coach("POST", "v1/sessions/\(session)/enrollments", ["kind": "session_code", "ttlMinutes": 5])
        #expect(s1 == 201)
        let code = try #require(created["code"] as? String)
        #expect(EnrollmentCode.normalize(code).count == EnrollmentCode.sessionCodeLength)

        let lookup = try await client.lookup(code: EnrollmentCode.format(code).lowercased())
        #expect(lookup.kind == .session_code)
        let outcome = try await client.claim(ClaimRequest(code: code, disclosureVersion: lookup.disclosure.version, adultSelfTest: true,
                                                          participant: .init(label: "Swift code tester", marker: "C"), device: device))
        guard case .pending(let pollToken?, let match, _) = outcome else { Issue.record("not pending: \(outcome)"); return }
        #expect(match.count == 4 && match.allSatisfy(\.isNumber))
        // Nothing is issued before the coach approves.
        guard case .pending(nil, match, _) = try await client.poll(token: pollToken) else { Issue.record("not pending"); return }

        // The coach sees the same number and approves.
        let (sv, view) = try await coach("GET", "v1/sessions/\(session)/enrollment")
        #expect(sv == 200)
        let request = try #require((view["requests"] as? [[String: Any]])?.first { $0["matchCode"] as? String == match })
        let requestId = try #require(request["id"] as? String)
        // #212: before approval the coach already has what the waiting screen says: the name and the device.
        #expect(request["label"] as? String == "Swift code tester" && request["marker"] as? String == "C")
        #expect(request["clientLabel"] as? String == device.clientLabel && request["clientKind"] as? String == "ios_app")
        let (sa, _) = try await coach("POST", "v1/sessions/\(session)/enrollment-requests/\(requestId)/approve", [:])
        #expect(sa == 200)

        guard case .enrolled(let cred) = try await client.poll(token: pollToken) else { Issue.record("not enrolled"); return }
        #expect(cred.label == "Swift code tester" && cred.marker == "C")
        // The credential is handed out once.
        #expect(try await client.poll(token: pollToken) == .collected)

        var (gate, startedAt) = startedGate(try #require(cred.expiry), ago: 5)
        let batch = TelemetryBatch(sessionId: session, deviceId: cred.deviceId, samples: try fixes(from: 0, count: 2, after: startedAt, gate: &gate))
        #expect(await client.send(batch, credential: cred.credential) == .accepted(accepted: 2, duplicates: 0))
        // The coach ends the session: the device must stop. A reading measured after the end is refused.
        let (se, _) = try await coach("POST", "v1/sessions/\(session)/end", [:])
        #expect(se == 200)
        // P08-R01 (#204): a phone with nothing to send learns of the end from the session check.
        #expect(await client.checkSession(credential: cred.credential) == .stop(.sessionEnded))
        let fix = LocationFix(timestamp: Date().addingTimeInterval(2), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
        let late = try FixMapping.sample(from: fix, seq: 2, previous: nil, battery: 0.9).get()
        let after = TelemetryBatch(sessionId: session, deviceId: cred.deviceId, samples: [late])
        let ended = await client.send(after, credential: cred.credential)
        #expect(ended == .stop(.sessionEnded) || ended == .stop(.credentialRefused))
    }

    /// P08-M03: the recording engine end to end. It thins fixes to the sampling rate, sends batches with the
    /// credential, and stops recording, discarding what can no longer be sent, when the coach ends the session.
    @Test func recordingSessionSendsThenStopsWhenTheSessionEnds() async throws {
        let session = try await newSession()
        let (s1, created) = try await coach("POST", "v1/sessions/\(session)/enrollments",
                                           ["kind": "invite", "ttlMinutes": 5, "participant": ["label": "Swift recorder", "marker": "R"]])
        #expect(s1 == 201)
        let code = try #require(created["code"] as? String)
        let lookup = try await client.lookup(code: code)
        guard case .enrolled(let cred) = try await client.claim(
            ClaimRequest(code: code, disclosureVersion: lookup.disclosure.version, adultSelfTest: true, device: device)
        ) else { Issue.record("not enrolled"); return }
        let engine = try #require(RecordingEngine(credential: cred))
        let recording = RecordingSession(engine: engine, client: client, credential: cred.credential)
        let t0 = Date().addingTimeInterval(-20)
        let started = await recording.start(now: t0)
        #expect(started)
        await recording.setBattery(0.75)
        // Ten fixes at 2 Hz: thinned to one sample per second.
        for i in 0..<10 {
            let at = t0.addingTimeInterval(Double(i) * 0.5)
            await recording.fix(LocationFix(timestamp: at, latitude: 21.26 + Double(i) * 0.000005, longitude: -157.91,
                                            horizontalAccuracy: 6, speed: 1.5, speedAccuracy: 0.4, course: 45, courseAccuracy: 20),
                                now: at)
        }
        #expect(await recording.status.recorded == 5)
        let later = t0.addingTimeInterval(6)
        await recording.pump(now: { later })
        #expect(await recording.status.sent == 5)
        #expect(await recording.status.queued == 0)

        let (st, traj) = try await coach("GET", "v1/sessions/\(session)/trajectory")
        #expect(st == 200)
        let stored = try #require(((traj["devices"] as? [[String: Any]])?.first?["samples"]) as? [[String: Any]])
        #expect(stored.count == 5)
        #expect(stored.first?["battery"] as? Double == 0.75)
        #expect(stored.first?["heading"] as? Double == 45)

        let (se, _) = try await coach("POST", "v1/sessions/\(session)/end", [:])
        #expect(se == 200)
        // P08-M04: a reading measured before the end still uploads; one measured after it is refused.
        let before = t0.addingTimeInterval(7)
        await recording.fix(LocationFix(timestamp: before, latitude: 21.26, longitude: -157.91, horizontalAccuracy: 6), now: before)
        let end = t0.addingTimeInterval(9)
        await recording.pump(now: { end })
        let phase = await recording.status.phase
        #expect(phase == .stopped(.sessionEnded))
        #expect(await recording.status.sent == 6)
        #expect(await recording.status.discarded == 0)
        #expect(await recording.status.queued == 0)
        #expect(await recording.fix(LocationFix(timestamp: end, latitude: 21.26, longitude: -157.91, horizontalAccuracy: 6),
                                    now: end) == .notRecording)
    }

    /// P08-M04: offline recording kept on disk, the app ended, the coach ending the session meanwhile, then the
    /// next launch restoring from disk: the readings from before the end upload once (no duplicate, no reused
    /// sequence number), those measured after it are refused and counted, and the files are erased.
    @Test func restoredRecordingUploadsWhatCameBeforeTheEnd() async throws {
        let session = try await newSession()
        let (s1, created) = try await coach("POST", "v1/sessions/\(session)/enrollments",
                                           ["kind": "invite", "ttlMinutes": 5, "participant": ["label": "Swift offline", "marker": "O"]])
        #expect(s1 == 201)
        let code = try #require(created["code"] as? String)
        let lookup = try await client.lookup(code: code)
        guard case .enrolled(let cred) = try await client.claim(
            ClaimRequest(code: code, disclosureVersion: lookup.disclosure.version, adultSelfTest: true, device: device)
        ) else { Issue.record("not enrolled"); return }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-live-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let first = RecordingSession(engine: try #require(RecordingEngine(credential: cred)), client: client,
                                     credential: cred.credential, journal: RecordingJournal(directory: dir))
        let t0 = Date().addingTimeInterval(-30)
        func fix(_ at: Date, _ i: Int) -> LocationFix {
            LocationFix(timestamp: at, latitude: 21.26 + Double(i) * 0.00001, longitude: -157.91, horizontalAccuracy: 5,
                        speed: 1.2, speedAccuracy: 0.3, course: 0, courseAccuracy: 15)
        }
        _ = await first.start(now: t0)
        // Online for three readings, then offline for twenty.
        for i in 0..<3 { await first.fix(fix(t0.addingTimeInterval(Double(i)), i), now: t0.addingTimeInterval(Double(i))) }
        let t3 = t0.addingTimeInterval(3)
        await first.pump(now: { t3 })
        #expect(await first.status.sent == 3)
        await first.setOnline(false)
        for i in 3..<23 { await first.fix(fix(t0.addingTimeInterval(Double(i)), i), now: t0.addingTimeInterval(Double(i))) }
        #expect(await first.status.queued == 20)
        // The app is ended. The coach ends the session; three more readings were measured after that.
        let (se, ended) = try await coach("POST", "v1/sessions/\(session)/end", [:])
        #expect(se == 200)
        let endedAt = try #require((ended["endedAt"] as? String).flatMap(WireTime.parse))
        let journal = RecordingJournal(directory: dir)
        var e = try #require(try journal.load())
        var engine = RecordingEngine(restoring: e.snapshot, queue: e.queue, now: endedAt)
        for i in 0..<3 {
            let at = endedAt.addingTimeInterval(Double(i + 1))
            #expect(engine.ingest(fix(at, 23 + i), now: at) == .recorded(seq: 23 + i))
        }
        try journal.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending)
        e = try #require(try journal.load())
        #expect(e.queue.map(\.seq) == Array(3..<26))

        // The next launch, online.
        let (second, unreadable) = try #require(try RecordingSession.restore(
            from: RecordingJournal(directory: dir), client: client, credential: cred.credential, now: endedAt.addingTimeInterval(5)))
        #expect(unreadable == 0)
        let later = endedAt.addingTimeInterval(5)
        await second.pump(now: { later })
        let status = await second.status
        #expect(status.phase == .stopped(.sessionEnded))
        #expect(status.sent == 23 && status.discarded == 3 && status.queued == 0)
        await second.eraseIfDone()
        #expect(!FileManager.default.fileExists(atPath: dir.path))

        let (st, traj) = try await coach("GET", "v1/sessions/\(session)/trajectory")
        #expect(st == 200)
        let stored = try #require(((traj["devices"] as? [[String: Any]])?.first?["samples"]) as? [[String: Any]])
        #expect(stored.compactMap { $0["seq"] as? Int } == Array(0..<23))
    }

    /// P08-M05: heart rate from a strap (standard Heart Rate Measurement bytes through `HeartRateStrap`) is stored
    /// with each reading and its source; a stale or contact-less strap sends nothing (null), never 0.
    @Test func strapHeartRateIsStoredWithItsSource() async throws {
        let session = try await newSession()
        let (s1, created) = try await coach("POST", "v1/sessions/\(session)/enrollments",
                                           ["kind": "invite", "ttlMinutes": 5, "participant": ["label": "Swift strap", "marker": "H"]])
        #expect(s1 == 201)
        let code = try #require(created["code"] as? String)
        let lookup = try await client.lookup(code: code)
        let withStrap = EnrollingDevice(clientKind: .ios_app, clientLabel: "iPhone · Kinetics app (strap test)",
                                        capabilities: .init(position: true, speed: true, heading: true, hr: true, battery: true),
                                        expectedIntervalS: 1)
        guard case .enrolled(let cred) = try await client.claim(
            ClaimRequest(code: code, disclosureVersion: lookup.disclosure.version, adultSelfTest: true, device: withStrap)
        ) else { Issue.record("not enrolled"); return }
        let recording = RecordingSession(engine: try #require(RecordingEngine(credential: cred)), client: client,
                                         credential: cred.credential)
        let t0 = Date().addingTimeInterval(-20)
        _ = await recording.start(now: t0)
        var strap = HeartRateStrap()
        _ = strap.handle(.radio(.poweredOn), now: t0)
        _ = strap.choose(id: "strap", name: "Test strap", now: t0)
        _ = strap.handle(.connected(id: "strap"), now: t0)
        _ = strap.handle(.chars([.init("2A37", notify: true)], id: "strap"), now: t0)
        _ = strap.handle(.hrOn("strap"), now: t0)
        let notifications: [[UInt8]] = [[0x16, 141, 0, 2], [0x17, 143, 0, 0, 2], [0x04, 0], [0x16, 145, 0, 2]]
        for (i, bytes) in notifications.enumerated() {
            let at = t0.addingTimeInterval(Double(i))
            _ = strap.handle(.hr(bytes, id: "strap"), now: at)
            await recording.fix(LocationFix(timestamp: at, latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5),
                                now: at, hr: strap.reading(at: at, now: at))
        }
        // No notification for 4 s before this position was measured, and it is delivered 2 s late, just after a
        // new notification (#242): stale at its own time, so no heart rate, never the later 150.
        let late = t0.addingTimeInterval(7)
        let delivered = t0.addingTimeInterval(9)
        _ = strap.handle(.hr([0x16, 150, 0, 2], id: "strap"), now: delivered)
        await recording.fix(LocationFix(timestamp: late, latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5),
                            now: delivered, hr: strap.reading(at: late, now: delivered))
        let t9 = t0.addingTimeInterval(9)
        await recording.pump(now: { t9 })
        #expect(await recording.status.sent == 5)
        let (st, traj) = try await coach("GET", "v1/sessions/\(session)/trajectory")
        #expect(st == 200)
        let device = try #require((traj["devices"] as? [[String: Any]])?.first)
        let stored = try #require(device["samples"] as? [[String: Any]])
        #expect(stored.map { $0["hr"] as? Double } == [141, 143, nil, 145, nil])
        #expect(stored.map { $0["hrSource"] as? String } == ["ble.hrs", "ble.hrs", nil, "ble.hrs", nil])
    }

    @Test func watchHeartRateIsStoredWithItsSourceAndTheStrapWinsWhenBothHaveOne() async throws {
        let session = try await newSession()
        let (s1, created) = try await coach("POST", "v1/sessions/\(session)/enrollments",
                                           ["kind": "invite", "ttlMinutes": 5, "participant": ["label": "Swift watch", "marker": "W"]])
        #expect(s1 == 201)
        let code = try #require(created["code"] as? String)
        let lookup = try await client.lookup(code: code)
        let device = EnrollingDevice(clientKind: .ios_app, clientLabel: "iPhone · Kinetics app (watch test)",
                                     capabilities: .init(position: true, speed: true, heading: true, hr: true, battery: true),
                                     expectedIntervalS: 1)
        guard case .enrolled(let cred) = try await client.claim(
            ClaimRequest(code: code, disclosureVersion: lookup.disclosure.version, adultSelfTest: true, device: device)
        ) else { Issue.record("not enrolled"); return }
        let recording = RecordingSession(engine: try #require(RecordingEngine(credential: cred)), client: client,
                                         credential: cred.credential)
        let t0 = Date().addingTimeInterval(-40)
        _ = await recording.start(now: t0)
        var watch = WatchHeartRate(wanted: true, paused: false)
        _ = watch.handle(.availability(.ready), now: t0)
        _ = watch.handle(.mirrored, now: t0)
        _ = watch.handle(.data(WatchMessage.started(at: t0, simulated: false).encoded()), now: t0)
        var strap = HeartRateStrap()
        _ = strap.handle(.radio(.poweredOn), now: t0)
        _ = strap.choose(id: "strap", name: "Test strap", now: t0)
        func fix(_ s: Double) async {
            let at = t0.addingTimeInterval(s)
            await recording.fix(LocationFix(timestamp: at, latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5), now: at,
                                hr: HeartRateSources.pick(strap: strap.reading(at: at, now: at), watch: watch.reading(at: at, now: at)))
        }
        // Watch values every 5 s, as a watch workout gives them.
        _ = watch.handle(.data(WatchMessage.heartRate(bpm: 128, at: t0).encoded()), now: t0.addingTimeInterval(0.5))
        await fix(1)                                    // watch 128
        await fix(6)                                    // watch 128, still fresh (5.5 s old)
        // The strap connects and sends: it is preferred.
        _ = strap.handle(.connected(id: "strap"), now: t0.addingTimeInterval(7))
        _ = strap.handle(.chars([.init("2A37", notify: true)], id: "strap"), now: t0.addingTimeInterval(7))
        _ = strap.handle(.hrOn("strap"), now: t0.addingTimeInterval(7))
        _ = strap.handle(.hr([0x16, 133, 0, 2], id: "strap"), now: t0.addingTimeInterval(7))
        await fix(7.5)                                  // strap 133
        // Nothing from either for a while: no heart rate, never 0.
        await fix(20)
        let t25 = t0.addingTimeInterval(25)
        await recording.pump(now: { t25 })
        #expect(await recording.status.sent == 4)
        let (st, traj) = try await coach("GET", "v1/sessions/\(session)/trajectory")
        #expect(st == 200)
        let stored = try #require(((traj["devices"] as? [[String: Any]])?.first)?["samples"] as? [[String: Any]])
        #expect(stored.map { $0["hr"] as? Double } == [128, 128, 133, nil])
        #expect(stored.map { $0["hrSource"] as? String } == ["watch.hk", "watch.hk", "ble.hrs", nil])
    }
}
