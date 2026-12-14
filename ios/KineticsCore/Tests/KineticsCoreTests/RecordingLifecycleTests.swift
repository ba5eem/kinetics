import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import KineticsCore

/// A file system that records what it was asked and fails on demand (#230).
final class InjectedFileSystem: RecordingFileSystem, @unchecked Sendable {
    enum Op: Equatable, Sendable { case prepare(String), verify(String), remove(String) }
    private let lock = NSLock()
    private var _log: [Op] = []
    private var _failPrepare: RecordingStorageError?
    private var _failVerify: Set<String> = []
    private var _failRemove = false
    var log: [Op] { lock.withLock { _log } }
    var failPrepare: RecordingStorageError? {
        get { lock.withLock { _failPrepare } }
        set { lock.withLock { _failPrepare = newValue } }
    }
    var failVerify: Set<String> {
        get { lock.withLock { _failVerify } }
        set { lock.withLock { _failVerify = newValue } }
    }
    var failRemove: Bool {
        get { lock.withLock { _failRemove } }
        set { lock.withLock { _failRemove = newValue } }
    }
    func clearLog() { lock.withLock { _log.removeAll() } }

    func prepare(directory: URL) throws {
        lock.withLock { _log.append(.prepare(directory.lastPathComponent)) }
        if let e = failPrepare { throw e }
        try PlainFileSystem().prepare(directory: directory)
    }
    func verify(file: URL) throws {
        lock.withLock { _log.append(.verify(file.lastPathComponent)) }
        if failVerify.contains(file.lastPathComponent) { throw RecordingStorageError.protectionNotVerified(file: file.lastPathComponent) }
    }
    func remove(_ url: URL) throws {
        lock.withLock { _log.append(.remove(url.lastPathComponent)) }
        if failRemove && FileManager.default.fileExists(atPath: url.path) {
            throw RecordingStorageError.removalFailed(file: url.lastPathComponent)
        }
        try PlainFileSystem().remove(url)
    }
}

/// Audit batch ios-02: stopping without a fix (#173), one storage owner per recording (#226), the end of a late
/// upload on a refusal (#229), verified storage and erasure (#230).
@Suite struct RecordingLifecycleTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    var expiry: Date { t0.addingTimeInterval(3600) }
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }

    func client(_ t: HTTPTransport) -> KineticsClient {
        KineticsClient(server: ServerAddress(URL(string: "https://kinetics.school.example")!)!, transport: t)
    }

    func engine(_ session: String = "s1", _ device: String = "d1", maxPerBatch: Int = 100) -> RecordingEngine {
        var c = RecordingEngine.Config()
        c.maxPerBatch = maxPerBatch
        return RecordingEngine(sessionId: session, deviceId: device, credentialExpiry: expiry, config: c)
    }

    func fix(_ s: Double) -> LocationFix {
        LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4)
    }

    func tempRoot() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-store-\(UUID().uuidString)")
    }

    final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var _reasons: [StopReason] = []
        var reasons: [StopReason] { lock.withLock { _reasons } }
        func add(_ r: StopReason) { lock.withLock { _reasons.append(r) } }
    }

    // MARK: #173 clock and permission without fixes

    @Test func theDeadlineStopsRecordingWithoutAnyFix() {
        var e = engine()
        _ = e.start(now: t0); #expect(e.isRecording)
        #expect(e.nextDeadline == expiry)
        e.tick(now: expiry.addingTimeInterval(-0.001))
        #expect(e.isRecording)
        e.tick(now: expiry) // the deadline event itself
        #expect(e.status.phase == .stopped(.credentialExpired) && !e.isRecording)
        #expect(e.nextDeadline == nil)
    }

    @Test func aSuspendedAppExpiresAtOnceOnResumption() {
        var e = engine()
        _ = e.start(now: t0); #expect(e.isRecording)
        e.ingest(fix(1), now: at(1))
        // No tick and no fix for hours (suspended), then the app comes back.
        e.reconcile(now: expiry.addingTimeInterval(7200), authorization: .precise)
        #expect(e.status.phase == .stopped(.credentialExpired))
        #expect(e.status.uploadEnded == .credentialExpired && e.status.queued == 0 && e.status.discarded == 1)
    }

    @Test(arguments: [RecordingEngine.LocationAuthorization.reduced, .denied])
    func reducedOrWithdrawnPermissionStopsWithoutAnUpload(_ change: RecordingEngine.LocationAuthorization) {
        var e = engine()
        _ = e.start(now: t0); #expect(e.isRecording)
        e.setOnline(false, now: t0)
        e.ingest(fix(1), now: at(1))
        e.authorizationChanged(.precise, now: at(2))
        #expect(e.isRecording)
        e.authorizationChanged(change, now: at(3))
        #expect(e.status.phase == .stopped(.permissionWithdrawn))
        // What was measured before may still be uploaded.
        #expect(e.mayStillSend && e.status.queued == 1)
        // Precise again does not restart it.
        e.authorizationChanged(.precise, now: at(4))
        #expect(!e.isRecording && e.ingest(fix(5), now: at(5)) == .notRecording)
        // On resumption the same rule applies.
        var r = engine()
        _ = r.start(now: t0); #expect(r.isRecording)
        r.reconcile(now: at(10), authorization: change)
        #expect(r.status.phase == .stopped(.permissionWithdrawn))
    }

    @Test func anApproximateFixIsTheReducedPermissionRule() {
        var e = engine()
        _ = e.start(now: t0); #expect(e.isRecording)
        var f = fix(1); f.isReducedAccuracy = true
        #expect(e.ingest(f, now: at(1)) == .rejected(.reducedAccuracy))
        #expect(e.status.phase == .stopped(.permissionWithdrawn) && e.status.rejected[.reducedAccuracy] == 1)
    }

    /// The owner's stop actions (Core Location, background session, Bluetooth) run exactly once, whatever stops
    /// recording and however many events follow.
    @Test func stopActionsRunOnce() async {
        for trigger in 0..<4 {
            let counter = Counter()
            let s = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd_test")
            await s.onStop { counter.add($0) }
            _ = await s.start(now: t0)
            await s.fix(fix(1), now: at(1))
            #expect(counter.reasons.isEmpty)
            switch trigger {
            case 0: await s.tick(now: expiry)
            case 1: await s.reconcile(now: expiry.addingTimeInterval(60), authorization: nil)
            case 2: await s.authorizationChanged(.reduced, now: at(2))
            default: await s.stop(.stoppedByPerson)
            }
            // Later events change nothing more.
            await s.tick(now: expiry.addingTimeInterval(1))
            await s.authorizationChanged(.denied, now: expiry.addingTimeInterval(2))
            await s.stop(.stoppedByPerson)
            await s.finish()
            let expected: StopReason = trigger < 2 ? .credentialExpired : (trigger == 2 ? .permissionWithdrawn : .stoppedByPerson)
            #expect(counter.reasons == [expected], "trigger \(trigger)")
        }
        // A handler registered after the stop still runs, once.
        let late = Counter()
        let s = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd_test")
        _ = await s.start(now: t0)
        await s.stop(.permissionWithdrawn)
        await s.onStop { late.add($0) }
        await s.onStop { late.add($0) }
        #expect(late.reasons == [.permissionWithdrawn])
    }

    // MARK: #226 one owner per recording's files

    /// A delayed upload answer and tick of a finished recording, with a new enrollment started meanwhile under the
    /// same storage root, then a reload.
    @Test(arguments: [false, true])
    func aFinishedRecordingNeverOverwritesTheNextOne(sameIdentity: Bool) async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = RecordingStore(root: root)
        let old = try store.freshJournal(sessionId: "s1", deviceId: "d1")
        let server = SuspendedServer()
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd_old", journal: old)
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        let pump = Task { await s.pump(now: { Date(timeIntervalSince1970: 1_800_000_003) }) }
        await server.waitForRequests(1)

        // The person leaves (finish), the app resets, and a new enrollment starts recording.
        await s.finish()
        #expect(await s.erased)
        old.retire() // what the app's reset does, synchronously
        let (nextSession, nextDevice) = sameIdentity ? ("s1", "d1") : ("s2", "d2")
        let fresh = try store.freshJournal(sessionId: nextSession, deviceId: nextDevice)
        let next = RecordingSession(engine: engine(nextSession, nextDevice), client: client(ScriptedServer([])),
                                    credential: "kd_next", journal: fresh)
        await next.setOnline(false)
        _ = await next.start(now: at(1))
        await next.fix(fix(1.5), now: at(1.5))
        await next.fix(fix(2.5), now: at(2.5))

        // The old recording's answer arrives, then a tick, a stop and a fix.
        server.answer(202, #"{"accepted":1,"duplicates":0}"#)
        _ = await pump.value
        await s.tick(now: at(4))
        await s.stop(.stoppedByPerson)
        await s.fix(fix(4.5), now: at(4.5))
        await s.eraseIfDone()

        if !sameIdentity {
            #expect(!FileManager.default.fileExists(atPath: store.directory(sessionId: "s1", deviceId: "d1").path))
        }
        let loaded = try #require(try RecordingJournal(directory: store.directory(sessionId: nextSession, deviceId: nextDevice)).load())
        #expect(loaded.snapshot.sessionId == nextSession && loaded.snapshot.deviceId == nextDevice)
        #expect(loaded.queue.map(\.seq) == [0, 1] && loaded.snapshot.recorded == 2)
        #expect(loaded.queue.map(\.t) == [at(1.5), at(2.5)])
        // Reloading as the app does continues the new recording, not the old one.
        let restored = try #require(try RecordingSession.restore(from: RecordingJournal(directory: fresh.directory),
                                                                 client: client(ScriptedServer([])), credential: "kd_next",
                                                                 now: at(5)))
        #expect(await restored.session.engine.sessionId == nextSession)
        #expect(await restored.session.engine.pending.count == 2)
    }

    /// The app retires a recording without waiting for its actor (reset): a write in progress or later is refused
    /// by the journal itself, so the next recording in the same directory is untouched.
    @Test func aRetiredJournalRefusesLateWritesEvenFromAnUnawareSession() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = RecordingStore(root: root)
        let old = try store.freshJournal(sessionId: "s1", deviceId: "d1")
        let server = SuspendedServer()
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd_old", journal: old)
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        let pump = Task { await s.pump(now: { Date(timeIntervalSince1970: 1_800_000_003) }) }
        await server.waitForRequests(1)
        old.retire() // the session itself is never told
        try store.removeAll()
        let fresh = try store.freshJournal(sessionId: "s1", deviceId: "d1")
        let next = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd_next", journal: fresh)
        await next.setOnline(false)
        _ = await next.start(now: at(1))
        await next.fix(fix(1.5), now: at(1.5))
        server.answer(500, "")
        _ = await pump.value
        await s.tick(now: at(4))
        await s.stop(.stoppedByPerson)
        let loaded = try #require(try fresh.load())
        #expect(loaded.queue.map(\.t) == [at(1.5)] && loaded.snapshot.startedAt == at(1) && loaded.snapshot.stopReason == nil)
    }

    @Test func aRetiredSessionIgnoresAnswersAndTicksAfterAnAwait() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = RecordingStore(root: root)
        let journal = try store.freshJournal(sessionId: "s1", deviceId: "d1")
        let durable = FakeStateStore()
        let server = SuspendedServer()
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd", journal: journal, store: durable)
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        let pump = Task { await s.pump(now: { Date(timeIntervalSince1970: 1_800_000_003) }) }
        await server.waitForRequests(1)
        await s.retire()
        let writes = durable.writes
        try journal.erase()
        server.answer(409, #"{"error":"session_ended"}"#)
        _ = await pump.value
        await s.tick(now: expiry)
        #expect(durable.writes == writes) // no durable write after retirement
        #expect(!FileManager.default.fileExists(atPath: journal.directory.path))
        #expect(await s.status.phase == .recording) // the answer was ignored, not applied
    }

    // MARK: #229 a refusal ends a late upload

    @Test(arguments: [(401, #"{"error":"invalid_credentials"}"#, StopReason.credentialRefused),
                      (403, #"{"error":"forbidden"}"#, .credentialRefused),
                      (422, #"{"error":"invalid_batch"}"#, .rejectedByServer)])
    func aRefusalDuringALateUploadEndsItForGood(_ status: Int, _ body: String, _ reason: StopReason) async throws {
        let dir = tempRoot()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        let durable = FakeStateStore()
        let server = ScriptedServer([(202, #"{"accepted":100,"duplicates":0,"sessionEnded":true,"afterEnd":0}"#),
                                     (status, body), (202, #"{"accepted":2,"duplicates":0}"#)])
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd", journal: journal, store: durable)
        _ = await s.start(now: t0)
        await s.setOnline(false, now: t0)
        for i in 0..<102 { await s.fix(fix(Double(i) + 0.5), now: at(Double(i) + 0.5)) }
        await s.setOnline(true, now: at(103))
        let t = at(103)
        #expect(await s.pump(now: { t }) == 2) // the 202 after the end, then the refusal; never a third
        for i in 104..<110 { let ti = at(Double(i)); await s.tick(now: ti); #expect(await s.pump(now: { ti }) == 0) }
        #expect(server.paths.count == 2)
        let st = await s.status
        #expect(st.phase == .stopped(.sessionEnded) && st.uploadEnded == reason && !st.finishingAfterEnd)
        #expect(st.recorded == 102 && st.sent == 100 && st.discarded == 2 && st.queued == 0)

        // Reopening the app cannot resume the refused drain; the receipt still accounts for all 102.
        let restored = try #require(try RecordingSession.restore(from: RecordingJournal(directory: dir), client: client(server),
                                                                 credential: "kd", durable: durable.saved, store: durable, now: at(120)))
        let r = await restored.session.engine
        #expect(!r.mayStillSend && r.pending.isEmpty && r.status.uploadEnded == reason)
        #expect(r.status.recorded == 102 && r.status.sent == 100 && r.status.discarded == 2)
        #expect(await restored.session.pump(now: { Date(timeIntervalSince1970: 1_800_000_200) }) == 0)
        #expect(server.paths.count == 2)
    }

    /// A retryable failure during the same catch-up keeps the late upload going (separately from refusals).
    @Test func aRetryableFailureDuringALateUploadKeepsTheRest() async {
        let server = ScriptedServer([(202, #"{"accepted":100,"duplicates":0,"sessionEnded":true,"afterEnd":0}"#),
                                     (503, ""), (202, #"{"accepted":2,"duplicates":0}"#)])
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd")
        _ = await s.start(now: t0)
        await s.setOnline(false, now: t0)
        for i in 0..<102 { await s.fix(fix(Double(i) + 0.5), now: at(Double(i) + 0.5)) }
        await s.setOnline(true, now: at(103))
        let t = at(103)
        #expect(await s.pump(now: { t }) == 2)
        do { let st = await s.status; #expect(st.queued == 2 && st.finishingAfterEnd && st.uploadEnded == nil) }
        let later = at(110)
        #expect(await s.pump(now: { later }) == 1)
        let st = await s.status
        #expect(st.sent == 102 && st.queued == 0 && st.discarded == 0)
    }

    // MARK: #230 verified storage and erasure

    @Test func storageThatCannotBeVerifiedIsNeverWritten() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let fs = InjectedFileSystem()
        let store = RecordingStore(root: root, fileSystem: fs)
        for failure in [RecordingStorageError.directoryUnavailable("no space"), .backupExclusionNotVerified] {
            fs.failPrepare = failure
            #expect(throws: failure) { try store.journal(sessionId: "s1", deviceId: "d1") }
            // A journal whose directory went away is provisioned again before a write, and not written without it.
            let journal = RecordingJournal(directory: store.directory(sessionId: "s1", deviceId: "d1"), fileSystem: fs)
            let s = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd", journal: journal)
            _ = await s.start(now: t0)
            await s.fix(fix(0.5), now: at(0.5))
            let problem = try #require(await s.storageProblem)
            #expect(problem.contains(failure.description))
            #expect(!FileManager.default.fileExists(atPath: journal.directory.path))
            // Once the storage can be verified, the next write puts everything there.
            fs.failPrepare = nil
            await s.fix(fix(1.5), now: at(1.5))
            #expect(await s.storageProblem == nil)
            #expect(try journal.load()?.queue.count == 2)
            try journal.erase()
        }
    }

    @Test func bothFilesAreVerifiedAfterCreationReplacementAndCompaction() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let fs = InjectedFileSystem()
        let store = RecordingStore(root: root, fileSystem: fs)
        let journal = try store.journal(sessionId: "s1", deviceId: "d1", compactAfter: 2)
        var e = engine(maxPerBatch: 1)
        _ = e.start(now: t0); #expect(e.isRecording)
        fs.clearLog()
        // Creation: both files.
        e.ingest(fix(0.5), now: at(0.5)); e.ingest(fix(1.5), now: at(1.5)); e.ingest(fix(2.5), now: at(2.5))
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        #expect(fs.log.contains(.verify("state.json")) && fs.log.contains(.verify("queue.jsonl")))
        // Atomic replacement of the snapshot, and an append.
        fs.clearLog()
        e.ingest(fix(3.5), now: at(3.5))
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        #expect(fs.log == [.verify("state.json"), .verify("queue.jsonl")])
        // Compaction rewrites the queue file atomically: verified again.
        for i in 0..<3 {
            _ = e.nextBatch(now: at(Double(10 + i * 3)))
            e.handle(.accepted(accepted: 1, duplicates: 0), now: at(Double(10 + i * 3)))
            fs.clearLog()
            try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
            #expect(fs.log.filter { $0 == .verify("queue.jsonl") }.count >= 1)
        }
        // A file whose protection cannot be verified is a failed write: shown, and repaired by the next write.
        fs.failVerify = ["state.json"]
        e.ingest(fix(20.5), now: at(20.5))
        #expect(throws: RecordingStorageError.protectionNotVerified(file: "state.json")) {
            try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        }
        #expect(journal.needsRepair)
        fs.failVerify = []
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        #expect(!journal.needsRepair)
        #expect(try journal.load()?.queue.map(\.seq) == e.pending.map(\.seq))
    }

    @Test func aFailedDeletionIsReportedAndRetriedBeforeItIsConfirmed() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let fs = InjectedFileSystem()
        let store = RecordingStore(root: root, fileSystem: fs)
        let journal = try store.freshJournal(sessionId: "s1", deviceId: "d1")
        let s = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd", journal: journal)
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        fs.failRemove = true
        await s.finish()
        #expect(await !s.erased)
        #expect(await s.storageProblem?.contains("could not be deleted") == true)
        #expect(FileManager.default.fileExists(atPath: journal.directory.path))
        #expect(await !s.retryErase())
        fs.failRemove = false
        #expect(await s.retryErase())
        #expect(await s.storageProblem == nil)
        #expect(!FileManager.default.fileExists(atPath: journal.directory.path))
        // The store's own cleanup reports failures too.
        _ = try store.freshJournal(sessionId: "s9", deviceId: "d9")
        fs.failRemove = true
        #expect(throws: RecordingStorageError.self) { try store.removeAll() }
        fs.failRemove = false
        try store.removeAll()
        #expect(try FileManager.default.contentsOfDirectory(atPath: root.path).isEmpty)
    }

    /// Files written by an older build directly in the root move into the recording's own directory.
    @Test func legacyFilesAreAdoptedByTheirRecording() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        var e = engine()
        _ = e.start(now: t0); #expect(e.isRecording)
        e.ingest(fix(0.5), now: at(0.5))
        try RecordingJournal(directory: root).persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        let store = RecordingStore(root: root)
        let dir = store.directory(sessionId: "s1", deviceId: "d1")
        try store.adoptLegacyFiles(into: dir)
        #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("state.json").path))
        #expect(try RecordingJournal(directory: dir).load()?.queue.count == 1)
    }
}
