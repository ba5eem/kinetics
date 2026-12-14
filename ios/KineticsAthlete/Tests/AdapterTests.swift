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

    /// P08-M04: the recording on disk is protected, excluded from backups, and erased.
    func testTheRecordingIsKeptProtectedOutOfBackupsAndErased() throws {
        RecordingStorage.erase()
        let journal = RecordingStorage.journal()
        let t0 = Date()
        var engine = RecordingEngine(sessionId: "ses_test", deviceId: "dev_test", credentialExpiry: t0.addingTimeInterval(3600),
                                     synthetic: true, config: { var c = RecordingEngine.Config(); c.simulatorBuild = true; return c }())
        XCTAssertTrue(engine.start(now: t0))
        engine.ingest(LocationFix(timestamp: t0, latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5,
                                  isSimulatedBySoftware: true), now: t0)
        try journal.persist(engine.takeChanges(), snapshot: engine.snapshot, pending: engine.pending)

        let dir = RecordingStorage.directory
        XCTAssertEqual(try dir.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        let queueFile = dir.appendingPathComponent("queue.jsonl")
        let protection = try FileManager.default.attributesOfItem(atPath: queueFile.path)[.protectionKey] as? FileProtectionType
        // The Simulator may not report data protection; when it does, it is this class.
        if let protection { XCTAssertEqual(protection, .completeUntilFirstUserAuthentication) }
        XCTAssertEqual(try RecordingJournal(directory: dir).load()?.queue.count, 1)
        XCTAssertGreaterThan(journal.bytesOnDisk, 0)

        RecordingStorage.erase()
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.path))
    }
}
