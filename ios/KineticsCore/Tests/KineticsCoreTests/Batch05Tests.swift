import Foundation
import Testing
@testable import KineticsCore

/// P08-R01 audit batch ios-05: participant fields (#219), the sampling schedule (#218), the QR scanner (#221) and
/// the joined/interrupted launch state (#220).
@Suite struct Batch05JoinTests {
    struct ParticipantCase: Decodable { var name: String; var label: String; var marker: String; var field: String?; var problem: String? }
    struct Participants: Decodable { var valid: [ParticipantCase]; var invalid: [ParticipantCase] }

    /// The same cases the server's claim schema runs (packages/telemetry/src/ios-contract.test.ts).
    @Test func participantFieldsAreCheckedAsTheServerChecksThem() throws {
        let f = try JSONDecoder().decode(Participants.self, from: ContractTests.fixture("participants"))
        for c in f.valid {
            #expect(ParticipantFields.problem(.label, c.label) == nil, "\(c.name)")
            #expect(ParticipantFields.problem(.marker, c.marker) == nil, "\(c.name)")
            #expect(ParticipantFields.message(.label, c.label) == nil && ParticipantFields.message(.marker, c.marker) == nil)
        }
        for c in f.invalid {
            let field = try #require(ParticipantFields.Field(rawValue: c.field ?? ""))
            let other: ParticipantFields.Field = field == .label ? .marker : .label
            let text = field == .label ? c.label : c.marker
            let expected: ParticipantFields.Problem = c.problem == "blank" ? .blank : .tooLong(max: ParticipantFields.maxLength(field))
            #expect(ParticipantFields.problem(field, text) == expected, "\(c.name)")
            // Only the field at fault: the other one is kept as typed, for correction.
            #expect(ParticipantFields.problem(other, field == .label ? c.marker : c.label) == nil, "\(c.name)")
            #expect(ParticipantFields.message(field, text) != nil, "\(c.name)")
        }
    }

    @Test func theLimitsAreInclusiveAndUntouchedBlankFieldsSayNothingYet() {
        #expect(ParticipantFields.problem(.label, String(repeating: "x", count: 60)) == nil)
        #expect(ParticipantFields.problem(.label, String(repeating: "x", count: 61)) == .tooLong(max: 60))
        #expect(ParticipantFields.problem(.marker, "12") == nil)
        #expect(ParticipantFields.message(.marker, "ABCD") == "Use at most 3 characters (4 now). Some emoji and flags count as more than one.")
        #expect(ParticipantFields.message(.label, "", edited: false) == nil)
        #expect(ParticipantFields.message(.label, " ", edited: true) == "Enter your name.")
    }

    @Test func aClaimIsBuiltOnlyFromFieldsTheServerAccepts() throws {
        let review = EnrollmentReview(code: "ABCDEF", lookup: try ReviewedEnrollmentTests.lookup(kind: "session_code", mode: "participants"))
        func attempt(_ label: String, _ marker: String) throws -> ReviewedEnrollment {
            let id = review.identity(label: label, marker: marker)
            var consent = DisclosureConsent()
            consent.setAgreed(true, for: id)
            consent.setAdultSelfTest(true, for: id)
            return try ReviewedEnrollment(review: review, identity: id, consent: consent)
        }
        #expect(try attempt("\u{FEFF}Pat\u{3000}", " 🏈🏈🏈 ").participant == Participant(label: "Pat", marker: "🏈🏈🏈"))
        #expect(throws: ReviewedEnrollment.Problem.participantIncomplete) { try attempt("Pat", "🇺🇸🇫🇷") }
        #expect(throws: ReviewedEnrollment.Problem.participantIncomplete) { try attempt(String(repeating: "é", count: 61), "P") }
    }
}

/// #218: at most one sample per `minSampleInterval` on a schedule, with a small tolerance for GPS timing jitter
/// that cannot accumulate.
@Suite struct SamplingScheduleTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func engine() -> RecordingEngine {
        var e = RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: t0.addingTimeInterval(3 * 3600))
        _ = e.start(now: t0.addingTimeInterval(-1))
        return e
    }

    func fix(_ s: Double) -> LocationFix {
        LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
    }

    /// Feeds fixes at these offsets (delivered when measured) and returns the offsets that were recorded.
    func accepted(_ offsets: [Double]) -> [Double] {
        var e = engine()
        return offsets.filter {
            if case .recorded = e.ingest(fix($0), now: t0.addingTimeInterval($0)) { return true }
            return false
        }
    }

    /// No span of the accepted times holds more samples than the declared rate allows.
    func respectsTheRate(_ times: [Double], interval: Double = 1, tolerance: Double = 0.05) -> Bool {
        for i in times.indices {
            for j in times.indices where j > i {
                let span = times[j] - times[i]
                if Double(j - i) > (span + 2 * tolerance) / interval { return false }
            }
        }
        return true
    }

    @Test func aSustainedNearThresholdStreamDoesNotOutrunTheDeclaredRate() {
        // The audit's probe: 101 fixes from T to T+95.1 at 951 ms spacing were all accepted before (#218).
        let offsets = (0...100).map { Double($0) * 0.951 }
        let kept = accepted(offsets)
        #expect(kept.count <= 97) // at most one per second over 95.1 s (+1 for the first)
        #expect(kept.count < offsets.count)
        #expect(respectsTheRate(kept))
        // The queue's coverage claim: N readings span at least N − 1 seconds.
        #expect(kept.last! - kept.first! >= Double(kept.count - 1) - 0.1)
    }

    @Test func aJitteredOneSecondStreamIsKeptWhole() {
        // ±40 ms around each second (deterministic), as Core Location's timing varies.
        let jitter: [Double] = [0.0, 0.04, -0.03, 0.02, -0.04, 0.01, 0.03, -0.02, 0.0, -0.01]
        let offsets = (0..<600).map { Double($0) + jitter[$0 % jitter.count] }
        let kept = accepted(offsets)
        #expect(kept.count == offsets.count)
        #expect(respectsTheRate(kept))
    }

    @Test func exactSecondsAreKeptAndTwoHertzIsThinnedToOne() {
        let exact = (0..<300).map(Double.init)
        #expect(accepted(exact) == exact)
        let twoHertz = (0..<600).map { Double($0) * 0.5 }
        let kept = accepted(twoHertz)
        #expect(kept == exact)
    }

    @Test func aGapRestartsTheScheduleWithoutABurst() {
        // Recording, then no fix for 4.3 s, then 1 Hz again from the new time.
        let offsets = [0, 1, 2, 6.3, 6.96, 7.3, 8.3, 9.3]
        let kept = accepted(offsets)
        #expect(kept == [0, 1, 2, 6.3, 7.3, 8.3, 9.3])
        #expect(respectsTheRate(kept))
    }
}

/// #221: one result per scan, with a fake scanner's delegate events.
@Suite struct QRScanIntakeTests {
    let link = "https://kinetics.example.org/enroll#ABCD-EFGH"
    let other = "https://evil.example.com/enroll#WXYZ-WXYZ"

    @Test func theFirstLinkEndsTheScanAndLaterEventsChangeNothing() throws {
        var scan = QRScanIntake()
        #expect(scan.receive([link]) == .ignored) // not scanning yet
        scan.begin()
        #expect(scan.receive([]) == .ignored)
        guard case .accepted(let server, let code) = scan.receive([link]) else { Issue.record("not accepted"); return }
        #expect(server.base.host() == "kinetics.example.org" && code == "ABCDEFGH")
        // Repeated delegate events, and another code appearing afterwards: no second lookup, no substitution.
        #expect(scan.receive([link]) == .ignored)
        #expect(scan.receive([other]) == .ignored)
        #expect(scan.state == .finished)
    }

    @Test func twoCodesInOneFrameAreRefusedUntilOnlyOneIsInView() throws {
        var scan = QRScanIntake()
        scan.begin()
        #expect(scan.receive([link, other]) == .ambiguous)
        #expect(scan.receive([other, link, link]) == .ambiguous)
        #expect(scan.state == .scanning)
        // The same code twice in one callback is one code.
        guard case .accepted(_, let code) = scan.receive([link, " \(link) "]) else { Issue.record("not accepted"); return }
        #expect(code == "ABCDEFGH")
    }

    @Test func aCodeThatIsNotKineticsEndsTheScanOnce() {
        var scan = QRScanIntake()
        scan.begin()
        #expect(scan.receive(["https://example.com/menu"]) == .notKinetics)
        #expect(scan.receive([link]) == .ignored)
    }

    @Test func aScannerErrorIsExplainedAndCancellingOrReturningStartsAfresh() {
        var scan = QRScanIntake()
        scan.begin()
        #expect(scan.failed(.cameraNotAllowed) == .unavailable(.cameraNotAllowed))
        #expect(scan.state == .unavailable(.cameraNotAllowed))
        #expect(scan.receive([link]) == .ignored)
        #expect(ScannerProblem.cameraNotAllowed.text.contains("Type the code"))
        #expect(ScannerProblem.other.text.contains("Type the code"))
        scan.cancel()
        #expect(scan.failed(.other) == .ignored && scan.receive([link]) == .ignored)
        scan.begin() // back to the scanner
        if case .accepted = scan.receive([link]) {} else { Issue.record("a fresh scan did not accept") }
    }
}

/// #220: a pass saved at joining is not a recording; a recording that waited for its first fix is.
@Suite struct JoinedLaunchTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func session(_ dir: URL, store: FakeStateStore) -> RecordingSession {
        let engine = RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: t0.addingTimeInterval(3600))
        let client = KineticsClient(server: ServerAddress(URL(string: "https://kinetics.school.example")!)!,
                                    transport: ScriptTransport([]))
        return RecordingSession(engine: engine, client: client, credential: "kd_test", journal: RecordingJournal(directory: dir),
                                durable: store.saved ?? .init(), store: store)
    }

    func tempDir() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-b05-\(UUID().uuidString)") }

    @Test func closingBeforeStartRestoresAJoinedNeverStartedPass() async throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FakeStateStore(DurableRecordingState()) // what joining saves with the pass
        let s = session(dir, store: store)
        await s.tick(now: t0.addingTimeInterval(5)) // "You're in" for a while; Start never tapped
        // The app is closed and opened again: nothing to continue, nothing started by itself.
        let durable = try #require(store.saved)
        #expect(try RecoveredRecording.prepare(journal: RecordingJournal(directory: dir), sessionId: "s1", deviceId: "d1",
                                              durable: durable, now: t0.addingTimeInterval(60)) == nil)
        let launch = try #require(JoinedLaunch(durable: durable.recording))
        #expect(launch == .neverStarted && launch.title == "You're in" && launch.interruptionText == nil)
    }

    @Test func aRecordingWaitingForItsFirstFixIsAnInterruptionAndIsContinuedNotRestarted() async throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FakeStateStore(DurableRecordingState())
        let s = session(dir, store: store)
        #expect(await s.start(now: t0))
        #expect(await s.status.phase == .waitingForGPS) // no fix yet
        let durable = try #require(store.saved)
        guard case .active = durable.recording else { Issue.record("Start did not save the active state"); return }
        // Closed while waiting for GPS: the journal records the Start, so this is continued (and said to be), not
        // shown as a fresh join.
        let r = try #require(try RecoveredRecording.prepare(journal: RecordingJournal(directory: dir), sessionId: "s1",
                                                            deviceId: "d1", durable: durable, now: t0.addingTimeInterval(30)))
        #expect(r.resumesRecording && r.restoredReadings == 0 && r.engine.status.recorded == 0)
        #expect(r.engine.status.phase == .waitingForGPS)
        // Without the journal (closed before it was written) it is still told apart from never started.
        #expect(JoinedLaunch(durable: durable.recording) == .startedNothingKept)
        #expect(JoinedLaunch.startedNothingKept.title == "Recording was interrupted")
        #expect(JoinedLaunch(durable: .stopped(.stoppedByPerson)) == nil)
    }
}
