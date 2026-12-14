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

/// P08-M05 audit findings on the strap screen: discovery refresh (#246), searching after forget (#247), telling
/// straps apart (#248), releasing peripherals (#250) and idle timers (#251).
@Suite struct StrapBatch05Tests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }

    func searching() -> HeartRateStrap {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        #expect(s.search(now: t0) == [.startScan])
        return s
    }

    /// Core Bluetooth without duplicates: each scan start reports each present strap once, half a second later.
    /// Runs the rules second by second and returns how often a scan was started.
    @discardableResult
    func run(_ s: inout HeartRateStrap, from: Int, to: Int, present: (Int) -> Bool, id: String = "p1",
             everySecond: Bool = false, check: (Int, HeartRateStrap) -> Void = { _, _ in }) -> Int {
        var starts = 0
        var pending = false
        for second in from...to {
            if (pending || everySecond) && present(second) {
                _ = s.handle(.discovered(id: id, name: nil, rssi: -60), now: at(Double(second) - 0.5))
            }
            pending = false
            let commands = s.tick(now: at(Double(second)))
            if commands.contains(.startScan) { starts += 1; pending = true }
            check(second, s)
        }
        return starts
    }

    // MARK: #246

    @Test func aStrapThatStaysNearbyStaysListedWithOneShotCallbacks() {
        var s = searching()
        _ = s.handle(.discovered(id: "p1", name: nil, rssi: -60), now: at(0.5)) // the one callback of the first scan
        // Two expiry intervals and more with the sheet open: the bounded refresh has it reported again in time.
        let starts = run(&s, from: 1, to: 40, present: { _ in true }) { second, s in
            #expect(s.nearby.map(\.id) == ["p1"], "missing at \(second) s")
        }
        #expect(starts == 8) // every 5 s, never more
        #expect(s.searchState == .scanning)
    }

    @Test func repeatedAdvertisementsAddNoScanWork() {
        var s = searching()
        let starts = run(&s, from: 1, to: 30, present: { _ in true }, everySecond: true) { _, s in
            #expect(s.nearby.count == 1)
        }
        #expect(starts == 6)
        // A burst of coalesced or repeated callbacks (as in the background) never starts a scan by itself.
        for i in 0..<200 { #expect(s.handle(.discovered(id: "p1", name: nil, rssi: -60 - i % 3), now: at(30.5)).isEmpty) }
    }

    @Test func aStrapThatLeavesExpiresAndCanReturn() {
        var s = searching()
        _ = s.handle(.discovered(id: "p1", name: nil, rssi: -60), now: at(0.5))
        var goneAt: Int?
        var backAt: Int?
        run(&s, from: 1, to: 70, present: { $0 < 10 || $0 >= 45 }) { second, s in
            if s.nearby.isEmpty, goneAt == nil { goneAt = second }
            if goneAt != nil, !s.nearby.isEmpty, backAt == nil { backAt = second }
        }
        // Last heard at about 5 s (the refresh at 5 s): gone 15 s later, and listed again after it came back.
        #expect(goneAt.map { (20...26).contains($0) } == true, "gone at \(String(describing: goneAt))")
        #expect(backAt.map { (45...51).contains($0) } == true, "back at \(String(describing: backAt))")
    }

    @Test func returningToTheForegroundRestartsTheScanWithoutEmptyingTheList() {
        var s = searching()
        _ = s.handle(.discovered(id: "p1", name: nil, rssi: -60), now: at(0.5))
        _ = s.handle(.discovered(id: "p2", name: nil, rssi: -70), now: at(0.5))
        // Two minutes in the background: no ticks, no results.
        #expect(s.foregrounded(now: at(120)) == [.stopScan, .startScan])
        _ = s.tick(now: at(121))
        #expect(s.nearby.count == 2) // kept while the restarted scan reports them
        _ = s.handle(.discovered(id: "p1", name: nil, rssi: -60), now: at(120.5)) // p1 is still here, p2 is not
        run(&s, from: 122, to: 140, present: { _ in true }, id: "p1")
        #expect(s.nearby.map(\.id) == ["p1"])
        // Not searching: the foreground return does nothing.
        _ = s.stopSearching()
        #expect(s.foregrounded(now: at(200)).isEmpty)
    }

    @Test func closingOrChoosingStopsTheRefresh() {
        var s = searching()
        _ = s.handle(.discovered(id: "p1", name: nil, rssi: -60), now: at(0.5))
        #expect(s.stopSearching() == [.stopScan])
        #expect(run(&s, from: 1, to: 30, present: { _ in true }) == 0)
        #expect(!s.wantsTicks)
        var c = searching()
        _ = c.handle(.discovered(id: "p1", name: nil, rssi: -60), now: at(0.5))
        #expect(c.choose(id: "p1", name: nil, now: at(1)) == [.stopScan, .connect("p1")])
        for second in 2...30 { #expect(!c.tick(now: at(Double(second))).contains(.startScan)) }
    }

    // MARK: #247

    @Test func forgetThenSearchInsideOneSheetPresentationWithARememberedStrap() {
        // The sheet opens with a remembered strap, in a session.
        var s = HeartRateStrap(remembered: ("old", "Polar H10"), paused: true, sessionKnown: false)
        _ = s.handle(.radio(.poweredOn), now: t0)
        #expect(s.resume(now: t0) == [.connect("old")])
        _ = s.handle(.connected(id: "old"), now: at(1))
        // "Stop using this strap" with the sheet still visible: forget, then search (StrapController.forget).
        #expect(s.forget() == [.disconnect("old")])
        #expect(s.searchState == .idle && StrapText.searchLabel(s) == "Not searching.")
        #expect(s.search(now: at(2)) == [.startScan])
        #expect(s.searchState == .scanning && s.phase == .searching)
        #expect(StrapText.searchLabel(s).hasPrefix("Searching…"))
        // The old strap's late callbacks: nothing reconnects it, nothing else starts.
        #expect(s.handle(.disconnected(id: "old"), now: at(2.1)).isEmpty)
        #expect(s.handle(.connected(id: "old"), now: at(2.2)) == [.disconnect("old")])
        #expect(s.handle(.failedToConnect(id: "old"), now: at(2.3)).isEmpty)
        // The replacement, in the same presentation.
        _ = s.handle(.discovered(id: "new", name: "HRM-Pro", rssi: -55), now: at(3))
        #expect(s.choose(id: "new", name: "HRM-Pro", now: at(4)) == [.stopScan, .connect("new")])
        #expect(s.chosenID == "new")
        // Dismissal stops a search that is still running; with none, nothing is sent.
        #expect(s.stopSearching().isEmpty)
    }

    @Test func theSearchLabelFollowsTheRadioAndTheSession() {
        var s = HeartRateStrap(paused: true, sessionKnown: true)
        #expect(s.search(now: t0).isEmpty) // outside a session: no scan, and it says so
        #expect(s.searchState == .notInSession)
        #expect(StrapText.searchLabel(s) == "Straps can be searched for once you have joined a session.")
        _ = s.resume(now: t0)
        #expect(s.search(now: t0).isEmpty) // radio not known yet: pending
        #expect(s.searchState == .waitingForBluetooth(.unknown))
        #expect(StrapText.searchLabel(s) == "Bluetooth is starting. The search begins when it is ready.")
        _ = s.handle(.radio(.poweredOff), now: t0)
        #expect(StrapText.searchLabel(s).hasPrefix("Bluetooth is off."))
        _ = s.handle(.radio(.unauthorized), now: t0)
        #expect(StrapText.searchLabel(s).hasPrefix("Bluetooth is not allowed for Kinetics."))
        #expect(s.handle(.radio(.poweredOn), now: t0) == [.startScan]) // the pending search starts
        #expect(s.searchState == .scanning)
        // A forget outside the sheet (background, pass ended) starts no scan.
        var b = HeartRateStrap(remembered: ("x", nil))
        _ = b.handle(.radio(.poweredOn), now: t0)
        #expect(b.forget() == [.disconnect("x")])
        #expect(b.searchState == .idle && !b.tick(now: at(1)).contains(.startScan))
    }

    // MARK: #248

    @Test func identicalOrUnnamedStrapsHaveDistinctVisibleAndSpokenLabels() {
        var s = searching()
        _ = s.handle(.discovered(id: "8F1C2D4E-0000-4000-8000-000000000001", name: nil, rssi: -50), now: at(1))
        _ = s.handle(.discovered(id: "8F1C2D4E-0000-4000-8000-000000000002", name: " ", rssi: -55), now: at(1))
        _ = s.handle(.discovered(id: "A1", name: "Polar H10", rssi: -70), now: at(1))
        _ = s.handle(.discovered(id: "A2", name: "Polar H10", rssi: -71), now: at(1))
        let rows = StrapText.rows(s.nearby)
        #expect(rows[0].name == rows[1].name && rows[0].signal == rows[1].signal) // the audit's case
        #expect(Set(rows.map { "\($0.name) \($0.tag)" }).count == 4)
        #expect(Set(rows.map(\.spoken)).count == 4)
        #expect(rows[0].spoken == "Unnamed heart-rate sensor, tag \(StrapText.spelled(rows[0].tag)), strong signal")
        // The tag is derived, not the identifier itself, and stays the same for the same strap.
        #expect(!rows[0].tag.isEmpty && !"8F1C2D4E-0000-4000-8000-000000000001".contains(rows[0].tag))
        #expect(StrapText.tag("A1") == StrapText.tag("A1") && rows[2].tag == StrapText.tag("A1"))
        // Signal changes never move a row: the row tapped is the strap it shows.
        let order = s.nearby.map(\.id)
        _ = s.handle(.discovered(id: "A2", name: "Polar H10", rssi: -40), now: at(2))
        _ = s.handle(.discovered(id: "8F1C2D4E-0000-4000-8000-000000000001", name: nil, rssi: -90), now: at(2))
        #expect(s.nearby.map(\.id) == order)
        #expect(StrapText.rows(s.nearby).map(\.id) == order)
        #expect(StrapText.rows(s.nearby)[3].tag == rows[3].tag)
        // The question before connecting names the strap and its tag, and can be cancelled (nothing is chosen
        // until it is answered).
        let q = StrapText.confirmation(rows[3])
        #expect(q.title == "Use Polar H10 · tag \(rows[3].tag)?" && q.message.contains(rows[3].tag))
        #expect(s.chosenID == nil)
    }

    @Test func clashingTagsAreLengthenedUntilTheRowsDiffer() {
        // Find two identifiers whose 4-character tags collide (the tag space is 32^4).
        var byTag: [String: String] = [:]
        var pair: (String, String)?
        for i in 0..<400_000 {
            let id = "id-\(i)"
            let t = StrapText.tag(id)
            if let other = byTag[t] { pair = (other, id); break }
            byTag[t] = id
        }
        let (a, b) = try! #require(pair)
        let nearby = [a, b].map { HeartRateStrap.Discovered(id: $0, name: nil, rssi: -60, lastSeen: t0) }
        let rows = StrapText.rows(nearby)
        #expect(rows[0].tag != rows[1].tag && rows[0].tag.count == 8)
        #expect(rows[0].spoken != rows[1].spoken)
    }

    @Test func theChosenStrapsIdentifierNeverLeavesThePhoneWithReadings() throws {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: "8F1C2D4E-0000-4000-8000-000000000001", name: "Polar H10", now: t0)
        _ = s.handle(.connected(id: "8F1C2D4E-0000-4000-8000-000000000001"), now: t0)
        _ = s.handle(.chars([.init("2A37", notify: true)], id: "8F1C2D4E-0000-4000-8000-000000000001"), now: t0)
        _ = s.handle(.hrOn("8F1C2D4E-0000-4000-8000-000000000001"), now: t0)
        _ = s.handle(.hr([0x00, 140], id: "8F1C2D4E-0000-4000-8000-000000000001"), now: at(1))
        let r = try #require(s.reading(now: at(1)))
        let fix = LocationFix(timestamp: at(1), latitude: 21.3, longitude: -157.8, horizontalAccuracy: 5)
        let sample = try FixMapping.sample(from: fix, seq: 0, previous: nil, hr: r).get()
        let json = String(decoding: try JSONEncoder().encode(sample), as: UTF8.self)
        #expect(sample.source.hr == "ble.hrs" && !json.contains("8F1C2D4E"))
    }

    // MARK: #250

    final class FakePeripheral {}

    @Test func unchosenCandidatesAreReleasedAndTheChosenConnectionIsKept() {
        var cache = PeripheralCache<FakePeripheral>()
        var s = searching()
        weak var a: FakePeripheral?
        weak var b: FakePeripheral?
        weak var c: FakePeripheral?
        do {
            let pa = FakePeripheral(), pb = FakePeripheral(), pc = FakePeripheral()
            a = pa; b = pb; c = pc
            for (id, p) in [("a", pa), ("b", pb), ("c", pc)] {
                cache.keep(p, id: id)
                _ = s.handle(.discovered(id: id, name: nil, rssi: -60), now: at(1))
            }
        }
        // "c" goes out of range and expires while searching.
        _ = s.handle(.discovered(id: "a", name: nil, rssi: -60), now: at(14))
        _ = s.handle(.discovered(id: "b", name: nil, rssi: -60), now: at(14))
        _ = s.tick(now: at(17))
        cache.retainOnly(s.peripheralsInUse)
        #expect(c == nil && a != nil && b != nil)
        // "b" is chosen: the search closes, the unchosen "a" is released, the in-flight connection is kept.
        _ = s.choose(id: "b", name: nil, now: at(18))
        cache.retainOnly(s.peripheralsInUse)
        #expect(a == nil && b != nil && cache.count == 1)
        // Forget: kept until Core Bluetooth confirms the disconnection, then released.
        _ = s.forget()
        cache.retainOnly(s.peripheralsInUse)
        #expect(b != nil)
        _ = s.handle(.disconnected(id: "b"), now: at(19))
        cache.retainOnly(s.peripheralsInUse)
        #expect(b == nil && cache.count == 0)
    }

    @Test func repeatedScansAndSwitchesKeepTheCacheBounded() {
        var cache = PeripheralCache<FakePeripheral>()
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        var t = 0.0
        for round in 0..<50 {
            _ = s.search(now: at(t))
            for i in 0..<5 {
                let id = "r\(round)-\(i)"
                cache.keep(FakePeripheral(), id: id)
                _ = s.handle(.discovered(id: id, name: nil, rssi: -60), now: at(t + 0.5))
            }
            _ = s.choose(id: "r\(round)-0", name: nil, now: at(t + 1))
            _ = s.handle(.connected(id: "r\(round)-0"), now: at(t + 1.5))
            cache.retainOnly(s.peripheralsInUse)
            #expect(cache.count <= 2) // the chosen strap, and the previous one until its disconnection
            _ = s.handle(.disconnected(id: "r\(max(0, round - 1))-0"), now: at(t + 2))
            t += 3
        }
        cache.retainOnly(s.peripheralsInUse)
        #expect(cache.count == 1 && cache["r49-0"] != nil)
        // A disconnection Core Bluetooth never confirms is released after a bounded time.
        _ = s.forget()
        _ = s.tick(now: at(t))
        _ = s.tick(now: at(t + 11))
        cache.retainOnly(s.peripheralsInUse)
        #expect(cache.count == 0 && s.peripheralsInUse.isEmpty)
        // A forgotten device is discovered afresh, and a remembered one is connected again after eviction (the
        // adapter retrieves it by identifier).
        _ = s.search(now: at(t + 12))
        _ = s.handle(.discovered(id: "r49-0", name: nil, rssi: -60), now: at(t + 12.5))
        #expect(s.nearby.map(\.id) == ["r49-0"])
        var remembered = HeartRateStrap(remembered: ("r49-0", nil), paused: true, sessionKnown: false)
        _ = remembered.handle(.radio(.poweredOn), now: t0)
        #expect(remembered.resume(now: t0) == [.connect("r49-0")])
        #expect(remembered.peripheralsInUse == ["r49-0"])
    }

    // MARK: #251

    @Test func noPeriodicWorkWhenTheStrapHasNoneToDo() {
        // Launch with a remembered strap, paused (no session known yet).
        var s = HeartRateStrap(remembered: ("p1", nil), paused: true, sessionKnown: false)
        _ = s.handle(.radio(.poweredOn), now: t0)
        #expect(!s.wantsTicks)
        // Dismissal with no choice.
        var d = searching()
        #expect(d.wantsTicks)
        _ = d.stopSearching()
        #expect(!d.wantsTicks)
        // Forget with no search: idle once the disconnection is confirmed (or after the bound).
        var f = HeartRateStrap(remembered: ("p1", nil))
        _ = f.handle(.radio(.poweredOn), now: t0)
        _ = f.forget()
        #expect(f.wantsTicks)
        _ = f.handle(.disconnected(id: "p1"), now: at(1))
        #expect(!f.wantsTicks)
        // Work comes back with it: a connect retry (backoff), a connected strap (stale status), a search.
        _ = s.resume(now: at(1))
        #expect(!s.wantsTicks) // a pending connect needs no clock
        _ = s.handle(.failedToConnect(id: "p1"), now: at(2))
        #expect(s.wantsTicks)
        #expect(s.tick(now: at(4)) == [.connect("p1")])
        #expect(!s.wantsTicks)
        _ = s.handle(.connected(id: "p1"), now: at(5))
        #expect(s.wantsTicks)
        _ = s.pause()
        #expect(!s.wantsTicks)
    }
}

/// #252: the RR-present flag needs at least one complete interval.
@Suite struct RRIntervalTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func aFlaggedPacketWithoutACompleteIntervalIsTruncated() {
        // 8-bit and 16-bit bpm, with and without energy; zero or one RR byte after the other fields.
        let short: [[UInt8]] = [
            [0x10, 147], [0x10, 148, 0x01],
            [0x11, 0x93, 0x00], [0x11, 0x93, 0x00, 0x02],
            [0x18, 147, 0x10, 0x00], [0x18, 147, 0x10, 0x00, 0x05],
            [0x19, 0x93, 0x00, 0x10, 0x00], [0x19, 0x93, 0x00, 0x10, 0x00, 0x05],
        ]
        for bytes in short { #expect(HeartRateMeasurement.parse(bytes) == .failure(.truncated), "\(bytes)") }
    }

    @Test func validPacketsKeepTheirMeaning() throws {
        #expect(try HeartRateMeasurement.parse([0x00, 72]).get().rrIntervals.isEmpty)
        #expect(try HeartRateMeasurement.parse([0x10, 72, 0x00, 0x04]).get().rrIntervals == [1])
        #expect(try HeartRateMeasurement.parse([0x10, 72, 0x00, 0x04, 0x00, 0x02]).get().rrIntervals == [1, 0.5])
        #expect(try HeartRateMeasurement.parse([0x10, 72, 0x00, 0x04, 0x07]).get().rrIntervals == [1]) // trailing byte
        #expect(try HeartRateMeasurement.parse([0x18, 72, 0x10, 0x00, 0x00, 0x04]).get().rrIntervals == [1])
    }

    @Test func aRejectedPacketIsCountedOnceAndNeverRefreshesTheReading() {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: "p1", name: nil, now: t0)
        _ = s.handle(.connected(id: "p1"), now: t0)
        _ = s.handle(.chars([.init("2A37", notify: true)]), now: t0)
        _ = s.handle(.hrOn(), now: t0)
        _ = s.handle(.hr([0x10, 120, 0x00, 0x04]), now: t0)
        #expect(s.reading(now: t0)?.bpm == 120)
        // At the stale boundary a truncated packet arrives: counted once, the old reading is not refreshed.
        let boundary = t0.addingTimeInterval(s.config.staleAfter)
        _ = s.handle(.hr([0x10, 147]), now: boundary)
        #expect(s.malformed == 1 && s.lastAt == t0 && s.last?.bpm == 120)
        #expect(s.reading(now: boundary.addingTimeInterval(0.01)) == nil)
    }
}

/// #171: synthetic enrollment stays separate from physical sensor recording. One mode decides permissions, Bluetooth,
/// Start, restoration and the samples' label.
@Suite struct RecordingModeTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func fix(_ s: Double) -> LocationFix {
        LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
    }

    func engine(synthetic: Bool, simulator: Bool) -> RecordingEngine {
        var config = RecordingEngine.Config()
        config.simulatorBuild = simulator
        return RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: t0.addingTimeInterval(3 * 3600),
                               synthetic: synthetic, config: config)
    }

    @Test func theModeTable() {
        #expect(RecordingMode(sessionSynthetic: false, simulatorBuild: false) == .physical)
        #expect(RecordingMode(sessionSynthetic: true, simulatorBuild: true) == .simulated)
        #expect(RecordingMode(sessionSynthetic: true, simulatorBuild: false) == .demonstrationOnly)
        #expect(RecordingMode(sessionSynthetic: false, simulatorBuild: true) == .demonstrationOnly)
        #expect(!RecordingMode.demonstrationOnly.usesSensors && !RecordingMode.demonstrationOnly.asksLocationPermission)
        #expect(RecordingMode.physical.asksLocationPermission && RecordingMode.simulated.asksLocationPermission)
        // Only the Simulator's simulated samples are labelled synthetic; a real measurement never is.
        #expect(RecordingMode.simulated.labelsSynthetic)
        #expect(!RecordingMode.physical.labelsSynthetic && !RecordingMode.demonstrationOnly.labelsSynthetic)
    }

    @Test func aSyntheticJoinOnARealPhoneNeverStartsOrQueuesAnything() {
        var e = engine(synthetic: true, simulator: false)
        #expect(e.mode == .demonstrationOnly && !e.canRecordHere)
        let started = e.start(now: t0)
        #expect(!e.canStart(now: t0) && !started)
        let r = e.ingest(fix(1), now: t0.addingTimeInterval(1))
        #expect(r == .notRecording)
        let batch = e.nextBatch(now: t0.addingTimeInterval(2))
        #expect(e.pending.isEmpty && !e.isRecording && batch == nil)
        // Bluetooth is never allowed, even with a valid pass.
        #expect(!SensorEligibility.allowed(passExpiry: t0.addingTimeInterval(3600), passStopped: false, recording: nil,
                                           now: t0, mode: e.mode))
        #expect(!SensorEligibility.allowed(passExpiry: t0.addingTimeInterval(3600), passStopped: false, recording: true,
                                           now: t0, mode: .demonstrationOnly))
        #expect(SensorEligibility.allowed(passExpiry: t0.addingTimeInterval(3600), passStopped: false, recording: nil,
                                          now: t0, mode: .physical))
    }

    @Test func aRealSessionInTheSimulatorRecordsNothing() {
        var e = engine(synthetic: false, simulator: true)
        let started = e.start(now: t0)
        #expect(e.mode == .demonstrationOnly && !started)
        let r = e.ingest(fix(1), now: t0.addingTimeInterval(1))
        #expect(r == .notRecording && e.pending.isEmpty)
    }

    @Test func eachModeLabelsItsSamplesHonestly() throws {
        var sim = engine(synthetic: true, simulator: true)
        let simStarted = sim.start(now: t0)
        let simResult = sim.ingest(fix(1), now: t0.addingTimeInterval(1))
        #expect(simStarted && simResult == .recorded(seq: 0))
        #expect(try #require(sim.pending.first).synthetic)
        var real = engine(synthetic: false, simulator: false)
        let realStarted = real.start(now: t0)
        let realResult = real.ingest(fix(1), now: t0.addingTimeInterval(1))
        #expect(realStarted && realResult == .recorded(seq: 0))
        #expect(try #require(real.pending.first).synthetic == false)
    }

    /// A recording kept by one build is never continued in the other mode (an app reinstalled, a journal copied).
    @Test func restorationNeverContinuesInTheOtherMode() {
        var sim = engine(synthetic: true, simulator: true)
        let started = sim.start(now: t0)
        #expect(started)
        _ = sim.ingest(fix(1), now: t0.addingTimeInterval(1))
        let later = t0.addingTimeInterval(60)
        let onPhone = RecordingEngine(restoring: sim.snapshot, queue: sim.pending, now: later)
        #expect(onPhone.mode == .demonstrationOnly && !onPhone.isRecording)
        var again = onPhone
        let r = again.ingest(fix(61), now: later.addingTimeInterval(1))
        #expect(r == .notRecording)
        #expect(again.pending.allSatisfy { $0.synthetic })
        // The same snapshot in the Simulator continues.
        var config = RecordingEngine.Config(); config.simulatorBuild = true
        let inSimulator = RecordingEngine(restoring: sim.snapshot, queue: sim.pending, now: later, config: config)
        #expect(inSimulator.isRecording)
    }

    /// A fictional developer test (participants mode, real session): the adult confirmation and Start both come
    /// before any sample is accepted.
    @Test func aDeveloperTestNeedsTheAdultConfirmationAndStartBeforeAnySample() throws {
        let review = EnrollmentReview(code: "ABCDEF", lookup: try ReviewedEnrollmentTests.lookup(kind: "session_code", mode: "participants"))
        #expect(review.needsAdultSelfTest)
        let me = review.identity(label: "Dev", marker: "D")
        var consent = DisclosureConsent()
        consent.setAgreed(true, for: me)
        let unconfirmed = consent
        #expect(throws: ReviewedEnrollment.Problem.adultConfirmationMissing) {
            try ReviewedEnrollment(review: review, identity: me, consent: unconfirmed)
        }
        consent.setAdultSelfTest(true, for: me)
        let reviewed = try ReviewedEnrollment(review: review, identity: me, consent: consent)
        #expect(reviewed.adultSelfTest)
        // Joined (the credential arrives): nothing is accepted until Start.
        var e = engine(synthetic: false, simulator: false)
        #expect(e.mode == .physical)
        let before = e.ingest(fix(1), now: t0.addingTimeInterval(1))
        #expect(before == .notRecording && e.pending.isEmpty)
        let started = e.start(now: t0.addingTimeInterval(2))
        let after = e.ingest(fix(3), now: t0.addingTimeInterval(3))
        #expect(started && after == .recorded(seq: 0))
    }
}

/// #174: a phone with readings waiting on it reaches each terminal outcome without a silent success, an endless
/// retry or continued recording. The server's boundary is unchanged: what was measured after the end is refused.
@Suite struct TerminalOutcomeTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    enum Ending: String, CaseIterable, Sendable {
        case personStopsWhileOpen, closedPartlyAfterEnd, closedAllAfterEnd, revoked, leavesWithPending
    }

    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }

    /// Recorded offline, then the network returns and the first two attempts fail (no answer).
    func offlineWithPending() -> RecordingEngine {
        var c = RecordingEngine.Config(); c.maxPerBatch = 3
        var e = RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: at(3 * 3600), config: c)
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        for s in 0..<6 {
            e.ingest(LocationFix(timestamp: at(Double(s)), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5),
                     now: at(Double(s)))
        }
        e.setOnline(true, now: at(6))
        for attempt in 0..<2 {
            let now = at(6 + Double(attempt) * 10)
            #expect(e.nextBatch(now: now) != nil)
            e.handle(.retry, now: now)
            #expect(e.nextBatch(now: now) == nil) // backoff, not a tight loop
        }
        #expect(e.isRecording && e.status.queued == 6 && e.status.sent == 0)
        return e
    }

    func accounted(_ e: RecordingEngine) -> Bool {
        e.status.recorded == e.status.sent + e.status.queued + e.status.discarded + e.status.unconfirmed
    }

    @Test(arguments: Ending.allCases)
    func everyEndingIsFinalHonestAndBounded(_ ending: Ending) {
        var e = offlineWithPending()
        let now = at(40)
        switch ending {
        case .personStopsWhileOpen:
            e.stop(.stoppedByPerson, now: now)
            // The session is still open: what was measured is still delivered.
            while let batch = e.nextBatch(now: now) {
                e.handle(.accepted(accepted: batch.samples.count, duplicates: 0), now: now)
            }
            #expect(e.status.sent == 6 && e.status.discarded == 0)
        case .closedPartlyAfterEnd:
            // The coach ended the session at 2.5 s: the first batch is stored, the rest was measured after the end.
            _ = e.nextBatch(now: now)
            e.handle(.acceptedSessionEnded(accepted: 3, duplicates: 0, afterEnd: 0), now: now)
            #expect(!e.isRecording && e.status.phase == .stopped(.sessionEnded) && e.status.finishingAfterEnd)
            _ = e.nextBatch(now: now)
            e.handle(.stop(.sessionEnded), now: now) // 409: nothing of this batch can be stored
            #expect(e.status.sent == 3 && e.status.discarded == 3)
        case .closedAllAfterEnd:
            _ = e.nextBatch(now: now)
            e.handle(.stop(.sessionEnded), now: now)
            #expect(e.status.phase == .stopped(.sessionEnded) && e.status.sent == 0 && e.status.discarded == 6)
        case .revoked:
            _ = e.nextBatch(now: now)
            e.handle(.stop(.credentialRefused), now: now)
            #expect(e.status.phase == .stopped(.credentialRefused) && e.status.discarded == 6)
        case .leavesWithPending:
            e.finish()
            #expect(e.status.discarded == 6 && e.status.sent == 0)
        }
        // Final: not recording, nothing left to send, no retry scheduled, nothing new accepted, every reading counted.
        #expect(!e.isRecording && e.status.queued == 0 && !e.status.finishingAfterEnd)
        #expect(e.ingest(LocationFix(timestamp: at(41), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5),
                         now: at(41)) == .notRecording)
        e.tick(now: at(4 * 3600))
        #expect(e.nextBatch(now: at(4 * 3600)) == nil && e.nextDeadline == nil)
        #expect(e.status.recorded == 6 && accounted(e))
        // Never a silent success: "All … uploaded" only when every reading was delivered.
        let words = RecordingText.upload(e.status)
        #expect(words.contains("not sent") == (e.status.discarded > 0), "\(ending): \(words)")
    }
}
