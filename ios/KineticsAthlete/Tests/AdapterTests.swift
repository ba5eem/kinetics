import ActivityKit
import CoreLocation
import Security
import XCTest
import KineticsCore
@testable import KineticsAthlete

/// The app's adapters around Apple frameworks, run in the iOS Simulator (CI job "ios-app").
@MainActor
final class AdapterTests: XCTestCase {
    func testCoreLocationValuesBecomeFixesWithUnknownsKept() throws {
        let t = Date(timeIntervalSince1970: 1_800_000_000)
        let moving = CLLocation(coordinate: .init(latitude: 37.3349, longitude: -122.009), altitude: 10,
                                horizontalAccuracy: 4, verticalAccuracy: 6, course: 90, courseAccuracy: 12,
                                speed: 3.2, speedAccuracy: 0.4, timestamp: t)
        let fix = LocationFix(moving, reduced: false)
        XCTAssertEqual(fix.horizontalAccuracy, 4)
        XCTAssertEqual(fix.speed, 3.2)
        XCTAssertEqual(fix.course, 90)
        let sample = try FixMapping.sample(from: fix, seq: 0, previous: nil).get()
        XCTAssertEqual(sample.heading, 90)
        XCTAssertEqual(sample.source.position, "ios.corelocation")

        // CLLocation without speed or course reports -1: unknown, never 0.
        let still = CLLocation(coordinate: .init(latitude: 37.3349, longitude: -122.009), altitude: 10,
                               horizontalAccuracy: 4, verticalAccuracy: 6, timestamp: t)
        let s2 = try FixMapping.sample(from: LocationFix(still, reduced: false), seq: 1, previous: nil).get()
        XCTAssertNil(s2.speed)
        XCTAssertNil(s2.heading)
        // Approximate location is refused.
        XCTAssertEqual(FixMapping.sample(from: LocationFix(still, reduced: true), seq: 2, previous: nil),
                       .failure(FixRejectionError(.reducedAccuracy)))
    }

    func testTheJoinIsKeptInTheKeychainAndForgotten() throws {
        CredentialStore.clear()
        XCTAssertNil(try CredentialStore.load()) // genuinely absent: nil, not an error
        let credential = try JSONDecoder().decode(DeviceCredential.self, from: Data("""
            {"sessionId":"ses_test","sessionName":"Test","deviceId":"dev_test","label":"Sim","marker":"7",
             "synthetic":true,"credential":"kd_not_a_real_credential","expiresAt":"2099-01-01T00:00:00.000Z"}
            """.utf8))
        var join = ActiveJoin(server: URL(string: "https://kinetics.school.example")!, organization: "Synthetic School",
                              teamName: nil, credential: credential)
        do {
            try CredentialStore.save(join)
        } catch let e as KeychainError where e.isSimulatorRestriction {
            // Expected only for an unsigned test host in the Simulator: say so rather than pass silently. Any
            // other failure is a real one and fails the test (#206).
            throw XCTSkip("Keychain not available to this test host: \(e.localizedDescription)")
        }
        XCTAssertEqual(try CredentialStore.load(), join)
        // The durable recording state rides in the same item: a reservation and a stop survive a relaunch.
        let store = KeychainStateStore(join: join)
        try store.save(DurableRecordingState(recording: .active(since: Date(timeIntervalSince1970: 1_800_000_000)), reservedSeq: 600))
        XCTAssertEqual(try CredentialStore.load()?.durable.reservedSeq, 600)
        try store.save(DurableRecordingState(recording: .stopped(.stoppedByPerson), reservedSeq: 600))
        XCTAssertEqual(try CredentialStore.load()?.durable.recording, .stopped(.stoppedByPerson))
        join.nextSeq = 42
        join.recording = nil
        try CredentialStore.save(join)
        XCTAssertEqual(try CredentialStore.load()?.nextSeq, 42)
        CredentialStore.clear()
        XCTAssertNil(try CredentialStore.load())
    }

    /// #206: an item written before P08-R01 (only `nextSeq`) migrates to a reservation at least that high.
    func testAnOlderPassMigratesItsSequenceNumber() throws {
        let old = Data("""
            {"server":"https://kinetics.school.example","organization":"Synthetic School","nextSeq":17,
             "credential":{"sessionId":"ses_test","sessionName":"Test","deviceId":"dev_test","label":"Sim","marker":"7",
             "synthetic":true,"credential":"kd_not_a_real_credential","expiresAt":"2099-01-01T00:00:00.000Z"}}
            """.utf8)
        let join = try JSONDecoder().decode(ActiveJoin.self, from: old)
        XCTAssertNil(join.recording)
        XCTAssertEqual(join.durable, DurableRecordingState(recording: .notStarted, reservedSeq: 17))
    }

    /// #206, #224: Keychain failures are told apart: the Simulator restriction, a locked phone, anything else.
    func testKeychainFailuresAreToldApart() {
        XCTAssertTrue(KeychainError(status: errSecMissingEntitlement).isSimulatorRestriction)
        XCTAssertTrue(KeychainError(status: errSecInteractionNotAllowed).isLocked)
        let other = KeychainError(status: errSecIO)
        XCTAssertFalse(other.isSimulatorRestriction || other.isLocked)
        XCTAssertEqual(other.errorDescription, "Keychain error \(errSecIO)")
        // A pass that cannot be read is shown as such, never as "no recording".
        XCTAssertTrue(AppModel.unavailableText(CredentialLoadError.unavailable(KeychainError(status: errSecInteractionNotAllowed)))
            .contains("locked"))
        XCTAssertTrue(AppModel.unavailableText(JournalError.unreadable(file: "queue.jsonl")).contains("queue.jsonl"))
    }

    /// P08-M04, #226, #230: each recording in its own protected directory, excluded from backups (read back), both
    /// files protected after creation, atomic replacement and compaction, and erased with a confirmed result.
    func testTheRecordingIsKeptProtectedOutOfBackupsAndErased() throws {
        try RecordingStorage.eraseAll()
        let credential = try JSONDecoder().decode(DeviceCredential.self, from: Data("""
            {"sessionId":"ses_test","sessionName":"Test","deviceId":"dev_test","label":"Sim","marker":"7",
             "synthetic":true,"credential":"kd_not_a_real_credential","expiresAt":"2099-01-01T00:00:00.000Z"}
            """.utf8))
        let journal = try RecordingStorage.freshJournal(for: credential)
        let t0 = Date()
        var engine = RecordingEngine(sessionId: "ses_test", deviceId: "dev_test", credentialExpiry: t0.addingTimeInterval(3600),
                                     synthetic: true, config: { var c = RecordingEngine.Config(); c.simulatorBuild = true; c.maxPerBatch = 1; return c }())
        XCTAssertTrue(engine.start(now: t0))
        func fix(_ s: Double) {
            engine.ingest(LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91,
                                      horizontalAccuracy: 5, isSimulatedBySoftware: true), now: t0.addingTimeInterval(s))
        }
        let dir = journal.directory
        XCTAssertEqual(dir.deletingLastPathComponent(), try RecordingStorage.root())
        XCTAssertEqual(dir.lastPathComponent, "ses_test.dev_test")
        func checkProtected() throws {
            XCTAssertEqual(try dir.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
            for name in ["state.json", "queue.jsonl"] {
                let protection = try FileManager.default.attributesOfItem(atPath: dir.appendingPathComponent(name).path)[.protectionKey] as? FileProtectionType
                // The Simulator may not report data protection; when it does, it is this class.
                if let protection { XCTAssertEqual(protection, .completeUntilFirstUserAuthentication, name) }
            }
        }
        fix(0); fix(1); fix(2)
        try journal.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending) // creation
        try checkProtected()
        fix(3)
        try journal.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending) // replacement
        try checkProtected()
        let compacting = RecordingJournal(directory: dir, compactAfter: 1, fileSystem: ProtectedFileSystem())
        _ = try compacting.load()
        for i in 0..<3 { // removals come to outnumber what is waiting: the queue file is rewritten atomically
            let at = t0.addingTimeInterval(Double(10 + 3 * i))
            _ = engine.nextBatch(now: at)
            engine.handle(.accepted(accepted: 1, duplicates: 0), now: at)
            try compacting.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending)
        }
        let lines = try String(contentsOf: dir.appendingPathComponent("queue.jsonl"), encoding: .utf8).split(separator: "\n")
        XCTAssertTrue(lines.first?.hasPrefix(#"{"c":"#) == true) // compacted
        try checkProtected()
        XCTAssertEqual(try RecordingJournal(directory: dir).load()?.queue.count, 1)
        XCTAssertGreaterThan(compacting.bytesOnDisk, 0)

        try compacting.erase()
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.path))
        // A late write after erasure recreates nothing.
        fix(4)
        try compacting.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending)
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.path))
    }

    // MARK: - P08-R01 batch ios-03

    /// #209: a stream that throws or finishes by itself leaves no phantom running recorder; the recorder reports
    /// `.ended` once, releases its task, and can be started again. A stop the app asked for reports nothing.
    func testAnEndedLocationStreamLeavesNoRunningRecorderAndCanRestart() async throws {
        for throwing in [true, false] {
            var continuations: [AsyncThrowingStream<LocationRecorder.Event, Error>.Continuation] = []
            let recorder = LocationRecorder(source: {
                let (stream, c) = AsyncThrowingStream<LocationRecorder.Event, Error>.makeStream()
                continuations.append(c)
                return stream
            }, holdsSessions: false)
            var ended: [String?] = []
            var fixes = 0
            let onEvent: (LocationRecorder.Event) -> Void = { event in
                switch event {
                case .ended(let failure): ended.append(failure)
                case .fix: fixes += 1
                default: break
                }
            }
            recorder.start(onEvent: onEvent)
            XCTAssertTrue(recorder.isRunning)
            continuations[0].yield(.unavailable) // temporary: the stream goes on
            continuations[0].yield(.fix(LocationFix(timestamp: Date(), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)))
            for _ in 0..<200 where fixes == 0 { try await Task.sleep(for: .milliseconds(5)) }
            XCTAssertTrue(recorder.isRunning)
            if throwing { continuations[0].finish(throwing: URLError(.cannotConnectToHost)) } else { continuations[0].finish() }
            for _ in 0..<200 where recorder.isRunning { try await Task.sleep(for: .milliseconds(5)) }
            XCTAssertFalse(recorder.isRunning, "throwing: \(throwing)")
            XCTAssertEqual(ended.count, 1)
            XCTAssertEqual(ended.first.map { $0 != nil }, throwing)
            // Restartable: a new subscription.
            recorder.start(onEvent: onEvent)
            XCTAssertTrue(recorder.isRunning)
            XCTAssertEqual(continuations.count, 2)
            // An intentional stop never reports an end (so it is never restarted).
            recorder.stop()
            XCTAssertFalse(recorder.isRunning)
            continuations[1].finish()
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(ended.count, 1)
        }
    }

    /// #215: ActivityKit's lifecycle in the app's words; nothing says "Shown" once dismissed, ended or stale.
    func testActivityStatesBecomeTheInAppLockScreenStatus() {
        XCTAssertEqual(LiveActivityController.indicator(for: .active), .shown)
        XCTAssertEqual(LiveActivityController.indicator(for: .stale), .stale)
        XCTAssertEqual(LiveActivityController.indicator(for: .dismissed), .dismissed)
        XCTAssertEqual(LiveActivityController.indicator(for: .ended), .ended)
        XCTAssertEqual(LockScreenIndicator.dismissed.text, "Removed from the Lock Screen")
        XCTAssertEqual(LiveActivityController().shown, "Not started")
    }

    /// #207: the pass's own deadline with an explicit clock: usable just before, not at or after; an unreadable
    /// expiry is never usable. (The app's Start button is enabled only for a usable pass.)
    func testAPassIsUsableOnlyBeforeItsDeadline() throws {
        let credential = try JSONDecoder().decode(DeviceCredential.self, from: Data("""
            {"sessionId":"ses_test","sessionName":"Test","deviceId":"dev_test","label":"Sim","marker":"7",
             "synthetic":true,"credential":"kd_not_a_real_credential","expiresAt":"2030-01-01T00:00:00.000Z"}
            """.utf8))
        let deadline = try XCTUnwrap(credential.expiry)
        XCTAssertTrue(credential.usability(now: deadline.addingTimeInterval(-1)).isUsable)
        XCTAssertFalse(credential.usability(now: deadline).isUsable)
        XCTAssertFalse(credential.usability(now: deadline.addingTimeInterval(1)).isUsable)
        var broken = credential
        broken.expiresAt = "soon"
        XCTAssertEqual(broken.usability(now: deadline), .invalidExpiry)
    }

    // MARK: - P08-R01 batch ios-04

    /// #232, #233: a kept recording whose pass expired is read back through the app's protected storage, off the
    /// main actor, in each saved state (interrupted, stopped on the phone, late upload). None may record or send;
    /// each finishes with what was left counted as not sent, and its files can be erased.
    func testAnExpiredKeptRecordingFinishesInEverySavedStateThroughTheAppStorage() async throws {
        let credential = try JSONDecoder().decode(DeviceCredential.self, from: Data("""
            {"sessionId":"ses_expired","sessionName":"Test","deviceId":"dev_expired","label":"Sim","marker":"7",
             "synthetic":true,"credential":"kd_not_a_real_credential","expiresAt":"2020-01-01T00:00:00.000Z"}
            """.utf8))
        let expiry = try XCTUnwrap(credential.expiry)
        let t0 = expiry.addingTimeInterval(-600)
        var config = RecordingEngine.Config()
        config.simulatorBuild = true
        config.maxPerBatch = 1
        for state in ["active", "stopped", "late upload"] {
            try RecordingStorage.eraseAll()
            let journal = try RecordingStorage.freshJournal(for: credential)
            var engine = RecordingEngine(sessionId: "ses_expired", deviceId: "dev_expired", credentialExpiry: expiry,
                                         synthetic: true, config: config)
            XCTAssertTrue(engine.start(now: t0))
            engine.setOnline(false, now: t0)
            for s in 0..<4 {
                engine.ingest(LocationFix(timestamp: t0.addingTimeInterval(Double(s)), latitude: 21.26, longitude: -157.91,
                                          horizontalAccuracy: 5, isSimulatedBySoftware: true), now: t0.addingTimeInterval(Double(s)))
            }
            var durable = DurableRecordingState(recording: .active(since: t0), reservedSeq: 600)
            switch state {
            case "stopped":
                engine.stop(.stoppedByPerson, now: t0.addingTimeInterval(5))
                durable.recording = .stopped(.stoppedByPerson)
            case "late upload":
                engine.setOnline(true, now: t0.addingTimeInterval(5))
                _ = engine.nextBatch(now: t0.addingTimeInterval(5))
                engine.handle(.acceptedSessionEnded(accepted: 1, duplicates: 0, afterEnd: 0), now: t0.addingTimeInterval(5))
                durable.recording = .stopped(.sessionEnded)
            default:
                break
            }
            let waiting = engine.pending.count
            XCTAssertGreaterThan(waiting, 0, state)
            try journal.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending)

            let savedDurable = durable
            let savedConfig = config
            let kept = try await Task.detached {
                try AppModel.readKeptRecording(credential: credential, durable: savedDurable, config: savedConfig)
            }.value
            let recovered = try XCTUnwrap(kept.recovered, state)
            XCTAssertFalse(recovered.resumesRecording, state)
            XCTAssertTrue(recovered.isFinished, state)
            var restored = recovered.engine
            XCTAssertNil(restored.nextBatch(now: Date()), state)
            XCTAssertEqual(restored.status.queued, 0, state)
            XCTAssertEqual(restored.status.discarded, waiting, state)
            try kept.journal.erase()
            XCTAssertFalse(FileManager.default.fileExists(atPath: kept.journal.directory.path), state)
        }
    }
}
