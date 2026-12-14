import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import KineticsCore

/// P08-M04 (D-048): late upload after the session ended, restoring a recording, and the journal on disk.
@Suite struct OfflineSyncTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    var expiry: Date { t0.addingTimeInterval(3 * 3600) }

    func engine(_ configure: (inout RecordingEngine.Config) -> Void = { _ in }) -> RecordingEngine {
        var c = RecordingEngine.Config()
        configure(&c)
        return RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry, config: c)
    }

    func fix(_ s: Double) -> LocationFix {
        LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5,
                    speed: 2, speedAccuracy: 0.5, course: 90, courseAccuracy: 10)
    }

    func record(_ e: inout RecordingEngine, _ from: Int, _ to: Int) {
        for s in from..<to { e.ingest(fix(Double(s)), now: t0.addingTimeInterval(Double(s))) }
    }

    func tempDir() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-journal-\(UUID().uuidString)")
    }

    // MARK: - Classifying

    @Test func aBatchAcceptedAfterTheEndIsReadAsSuch() {
        let body = Data(#"{"accepted":2,"duplicates":1,"sessionEnded":true,"afterEnd":3}"#.utf8)
        #expect(SendClassifier.classify(status: 202, body: body, submitted: 6) == .acceptedSessionEnded(accepted: 2, duplicates: 1, afterEnd: 3))
        let plain = Data(#"{"accepted":2,"duplicates":1}"#.utf8)
        #expect(SendClassifier.classify(status: 202, body: plain, submitted: 3) == .accepted(accepted: 2, duplicates: 1))
    }

    // MARK: - Late upload

    @Test func readingsMeasuredBeforeTheEndStillUploadAndTheRestAreCounted() {
        var e = engine { $0.maxPerBatch = 3 }
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 6)            // the coach ends the session at 4.5 s while this phone is offline
        e.setOnline(true, now: t0.addingTimeInterval(6))
        #expect(e.nextBatch(now: t0.addingTimeInterval(6))?.samples.map(\.seq) == [0, 1, 2])
        e.handle(.acceptedSessionEnded(accepted: 3, duplicates: 0, afterEnd: 0), now: t0.addingTimeInterval(6))
        // Recording stops at once; what is left may still go.
        #expect(!e.isRecording && e.status.phase == .stopped(.sessionEnded))
        #expect(e.status.finishingAfterEnd && e.mayStillSend && e.status.queued == 3 && e.status.sent == 3)
        #expect(RecordingText.upload(e.status) == "Uploading 3 of 6 readings")
        #expect(RecordingText.detail(e.status).hasPrefix("The session ended while readings were on this phone."))
        #expect(e.ingest(fix(7), now: t0.addingTimeInterval(7)) == .notRecording)
        #expect(e.nextBatch(now: t0.addingTimeInterval(6))?.samples.map(\.seq) == [3, 4, 5])
        e.handle(.acceptedSessionEnded(accepted: 2, duplicates: 0, afterEnd: 1), now: t0.addingTimeInterval(6))
        #expect(e.status.sent == 5 && e.status.discarded == 1 && e.status.queued == 0)
        // One of the six was measured after the end and refused: never "All 5 readings uploaded" (#235).
        #expect(RecordingText.upload(e.status) == "5 of 6 uploaded · 1 not sent")
        #expect(e.nextBatch(now: t0.addingTimeInterval(9)) == nil)
    }

    @Test func aWholeBatchAfterTheEndDiscardsTheRest() {
        var e = engine { $0.maxPerBatch = 2 }
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 5)
        e.setOnline(true, now: t0.addingTimeInterval(5))
        _ = e.nextBatch(now: t0.addingTimeInterval(5))
        e.handle(.acceptedSessionEnded(accepted: 1, duplicates: 0, afterEnd: 1), now: t0.addingTimeInterval(5))
        _ = e.nextBatch(now: t0.addingTimeInterval(5))
        e.handle(.stop(.sessionEnded), now: t0.addingTimeInterval(5))
        #expect(e.status.sent == 1 && e.status.discarded == 4 && e.status.queued == 0)
        #expect(!e.mayStillSend && !e.status.finishingAfterEnd)
    }

    // MARK: - Restoring

    @Test func aRestoredRecordingContinuesWithTheNextSequenceNumber() {
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 5)
        let snapshot = e.snapshot
        #expect(snapshot.nextSeq == 5 && snapshot.stopReason == nil && snapshot.recorded == 5)
        // The app was ended; the phone restarts it 60 s later.
        let later = t0.addingTimeInterval(60)
        var r = RecordingEngine(restoring: snapshot, queue: e.pending, now: later)
        #expect(r.isRecording && r.status.phase == .waitingForGPS)
        #expect(r.status.recorded == 5 && r.status.queued == 5)
        #expect(r.ingest(fix(61), now: later.addingTimeInterval(1)) == .recorded(seq: 5))
        #expect(r.nextBatch(now: later.addingTimeInterval(1))?.samples.map(\.seq) == [0, 1, 2, 3, 4, 5])
    }

    @Test func aRestoredRecordingNeverOutlivesItsCredentialOrItsStop() {
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 3)
        var expired = RecordingEngine(restoring: e.snapshot, queue: e.pending, now: expiry.addingTimeInterval(1))
        #expect(!expired.isRecording && expired.status.phase == .stopped(.credentialExpired))
        #expect(expired.status.discarded == 3 && expired.status.queued == 0)
        #expect(expired.nextBatch(now: expiry.addingTimeInterval(2)) == nil)

        e.stop(.stoppedByPerson)
        let stopped = RecordingEngine(restoring: e.snapshot, queue: e.pending, now: t0.addingTimeInterval(9))
        #expect(!stopped.isRecording && stopped.status.phase == .stopped(.stoppedByPerson))
        #expect(stopped.status.queued == 3 && stopped.mayStillSend)
    }

    // MARK: - Journal

    @Test func theJournalKeepsExactlyWhatIsWaitingAcrossARestart() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        var e = engine { $0.maxPerBatch = 4 }
        _ = e.start(now: t0)
        record(&e, 0, 10)
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        _ = e.nextBatch(now: t0.addingTimeInterval(10))
        e.handle(.accepted(accepted: 4, duplicates: 0), now: t0.addingTimeInterval(10))
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)

        let loaded = try #require(try RecordingJournal(directory: dir).load())
        #expect(loaded.queue == e.pending && loaded.queue.map(\.seq) == Array(4..<10))
        #expect(loaded.snapshot == e.snapshot && loaded.unreadableLines == 0)
    }

    @Test func aLineCutShortByACrashIsSkippedAndNoSequenceNumberIsReused() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        var e = engine()
        _ = e.start(now: t0)
        record(&e, 0, 3)
        let staleSnapshot = e.snapshot
        try journal.persist(e.takeChanges(), snapshot: staleSnapshot, pending: e.pending)
        // A sample written to the queue whose snapshot never reached the disk, then a torn line.
        record(&e, 3, 4)
        let handle = try FileHandle(forWritingTo: journal.queueURL)
        try handle.seekToEnd()
        for change in e.takeChanges() {
            if case .appended(let s) = change {
                try handle.write(contentsOf: try JSONEncoder().encode(["a": s]) + Data("\n".utf8))
            }
        }
        try handle.write(contentsOf: Data(#"{"a":{"seq":4,"t":"2027-"#.utf8))
        try handle.close()

        let loaded = try #require(try RecordingJournal(directory: dir).load())
        #expect(loaded.unreadableLines == 1)
        #expect(loaded.queue.map(\.seq) == [0, 1, 2, 3])
        #expect(loaded.snapshot.nextSeq == 4) // from the queue, not the older snapshot (3)
    }

    @Test func theQueueFileIsCompactedAndErasedWhenDone() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir, compactAfter: 3)
        var e = engine { $0.maxPerBatch = 1 }
        _ = e.start(now: t0)
        record(&e, 0, 5)
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        for i in 0..<4 {
            _ = e.nextBatch(now: t0.addingTimeInterval(Double(10 + i * 3)))
            e.handle(.accepted(accepted: 1, duplicates: 0), now: t0.addingTimeInterval(Double(10 + i * 3)))
            try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        }
        let lines = try String(contentsOf: journal.queueURL, encoding: .utf8).split(separator: "\n")
        // Compacted at 3 removals to the counters checkpoint and the 2 waiting, then one removal line.
        #expect(lines.count == 4)
        #expect(lines.first?.hasPrefix(#"{"c":"#) == true)
        #expect(try RecordingJournal(directory: dir).load()?.queue.map(\.seq) == [4])
        try journal.erase()
        #expect(!FileManager.default.fileExists(atPath: dir.path))
        #expect(try RecordingJournal(directory: dir).load() == nil)
    }

    @Test func twelveHoursOfReadingsFitInTheStorageLimit() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 1000)
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        let perSample = Double(journal.bytesOnDisk) / 1000
        // A full queue (maxQueued, 12 h at 1 Hz) must stay well under 64 MB on the phone.
        #expect(perSample < 400)
        #expect(perSample * Double(RecordingEngine.Config().maxQueued) < 64_000_000)
        print("journal bytes per sample: \(perSample)")
    }

    // MARK: - The actor with a journal

    final class Server: HTTPTransport, @unchecked Sendable {
        var answers: [(Int, String)]
        var seqs: [[Int]] = []
        init(_ answers: [(Int, String)]) { self.answers = answers }
        func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
            if let b = request.httpBody, let batch = try? JSONDecoder().decode(TelemetryBatch.self, from: b) {
                seqs.append(batch.samples.map(\.seq))
            }
            guard !answers.isEmpty else { throw URLError(.notConnectedToInternet) }
            let (s, body) = answers.removeFirst()
            return (s, Data(body.utf8))
        }
    }

    func client(_ server: Server) -> KineticsClient {
        KineticsClient(server: ServerAddress(URL(string: "https://kinetics.school.example")!)!, transport: server)
    }

    @Test func anEndedAppContinuesFromDiskWithoutResendingOrReusing() async throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let server = Server([(202, #"{"accepted":3,"duplicates":0}"#)])
        let first = RecordingSession(engine: engine(), client: client(server), credential: "kd_test",
                                     journal: RecordingJournal(directory: dir))
        _ = await first.start(now: t0)
        for i in 0..<3 { await first.fix(fix(Double(i)), now: t0.addingTimeInterval(Double(i))) }
        let t3 = t0.addingTimeInterval(3)
        await first.pump(now: { t3 })
        for i in 3..<5 { await first.fix(fix(Double(i)), now: t0.addingTimeInterval(Double(i))) }
        // The app is ended here. The next launch:
        let server2 = Server([(202, #"{"accepted":3,"duplicates":0}"#)])
        let later = t0.addingTimeInterval(30)
        let (second, unreadable) = try #require(try RecordingSession.restore(
            from: RecordingJournal(directory: dir), client: client(server2), credential: "kd_test", now: later))
        #expect(unreadable == 0)
        let restored = await second.status
        #expect(restored.isRecordingPhase && restored.sent == 3 && restored.queued == 2)
        await second.fix(fix(31), now: later.addingTimeInterval(1))
        let t32 = later.addingTimeInterval(2)
        await second.pump(now: { t32 })
        #expect(server2.seqs == [[3, 4, 5]])
        #expect(await second.status.sent == 6)
        await second.finish()
        #expect(!FileManager.default.fileExists(atPath: dir.path))
    }
}

extension RecordingEngine.Status {
    var isRecordingPhase: Bool { phase == .recording || phase == .waitingForGPS }
}

/// Audit remediation P08-R01: the journal's failure modes (#222 unsaved changes, #223 torn tail, #224 unreadable
/// files, #225 counters and queue committed together).
@Suite struct JournalRemediationTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    var expiry: Date { t0.addingTimeInterval(3 * 3600) }
    struct Injected: Error {}

    func tempDir() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-journal-r-\(UUID().uuidString)")
    }

    func engine(maxPerBatch: Int = 100) -> RecordingEngine {
        var c = RecordingEngine.Config()
        c.maxPerBatch = maxPerBatch
        return RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry, config: c)
    }

    func fix(_ s: Double) -> LocationFix {
        LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
    }

    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }

    func client(_ t: HTTPTransport) -> KineticsClient {
        KineticsClient(server: ServerAddress(URL(string: "https://kinetics.school.example")!)!, transport: t)
    }

    /// recorded = sent + waiting + discarded (losses on disk are reported separately as unreadable lines).
    func balanced(_ l: RecordingJournal.Loaded) -> Bool {
        l.snapshot.recorded == l.snapshot.sent + l.queue.count + l.snapshot.discarded
    }

    // MARK: #222

    @Test func aFailedAppendIsRepairedByTheNextWriteAndTheWarningWaitsForIt() async throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        let s = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd_test", journal: journal)
        _ = await s.start(now: t0)
        await s.setOnline(false, now: t0)
        journal.beforeWrite = { if $0 == .append || $0 == .checkpoint { throw Injected() } }
        await s.fix(fix(0.5), now: at(0.5))
        #expect(await s.storageProblem != nil)
        #expect(journal.needsRepair)
        // The storage still fails on a tick: the warning stays.
        await s.tick(now: at(1))
        #expect(await s.storageProblem != nil)
        journal.beforeWrite = nil // writable again
        await s.fix(fix(1.5), now: at(1.5))
        #expect(await s.storageProblem == nil)
        for _ in 0..<2 { // two successive restarts
            let loaded = try #require(try RecordingJournal(directory: dir).load())
            #expect(loaded.queue.map(\.seq) == [0, 1])
            #expect(loaded.snapshot.recorded == 2 && balanced(loaded))
        }
    }

    @Test(arguments: [RecordingJournal.Operation.snapshot, .append, .checkpoint])
    func everyInjectedWriteFailureIsRetriedAndRestoresExactly(_ failing: RecordingJournal.Operation) throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir, compactAfter: 2)
        var e = engine(maxPerBatch: 1)
        _ = e.start(now: t0)
        for i in 0..<4 { e.ingest(fix(Double(i) + 0.5), now: at(Double(i) + 0.5)) }
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        journal.beforeWrite = { if $0 == failing { throw Injected() } }
        var failures = 0
        for i in 0..<3 { // three acknowledgments: the second reaches the compaction threshold
            _ = e.nextBatch(now: at(10 + Double(i) * 3))
            e.handle(.accepted(accepted: 1, duplicates: 0), now: at(10 + Double(i) * 3))
            do { try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending) } catch { failures += 1 }
        }
        #expect(failures > 0)
        journal.beforeWrite = nil
        e.tick(now: at(20))
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        #expect(!journal.needsRepair)
        let loaded = try #require(try RecordingJournal(directory: dir).load())
        #expect(loaded.queue == e.pending && loaded.queue.map(\.seq) == [3])
        #expect(loaded.snapshot.recorded == 4 && loaded.snapshot.sent == 3 && balanced(loaded))
    }

    @Test func aFailedStopWriteCannotRestartCaptureFromAnOlderActiveSnapshot() async throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        let store = FakeStateStore()
        let s = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd_test",
                                 journal: journal, store: store)
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        journal.beforeWrite = { _ in throw Injected() } // the journal is unavailable during Stop
        await s.stop(.stoppedByPerson)
        #expect(await s.storageProblem != nil)
        // On disk the snapshot still says recording.
        let onDisk = try #require(try RecordingJournal(directory: dir).load())
        #expect(onDisk.snapshot.stopReason == nil)
        // Interrupted now; the next launch must not start location services.
        let restored = RecordingEngine(restoring: onDisk.snapshot, queue: onDisk.queue, now: at(30),
                                       durable: store.saved?.recording, minimumNextSeq: store.saved?.reservedSeq ?? 0)
        #expect(!restored.isRecording && restored.status.phase == .stopped(.stoppedByPerson))
        #expect(restored.status.queued == 1 && restored.mayStillSend) // what was measured still uploads
    }

    // MARK: #223

    func tornJournal(_ tail: (Sample) throws -> Data) throws -> (URL, RecordingEngine) {
        let dir = tempDir()
        let journal = RecordingJournal(directory: dir)
        var e = engine()
        _ = e.start(now: t0)
        e.ingest(fix(0.5), now: at(0.5))
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        var next = e
        next.ingest(fix(1.5), now: at(1.5))
        guard case .appended(let s)? = next.takeChanges().first else { throw Injected() }
        let handle = try FileHandle(forWritingTo: journal.queueURL)
        try handle.seekToEnd()
        try handle.write(contentsOf: try tail(s))
        try handle.close()
        return (dir, e)
    }

    @Test func aValidAppendAfterAPartialJSONTailSurvivesTwoRestarts() async throws {
        let (dir, _) = try tornJournal { _ in Data(#"{"a":{"seq":1,"t":"2027-"#.utf8) }
        defer { try? FileManager.default.removeItem(at: dir) }
        let (s, unreadable) = try #require(try RecordingSession.restore(
            from: RecordingJournal(directory: dir), client: client(ScriptedServer([])), credential: "kd_test", now: at(10)))
        #expect(unreadable == 1)
        #expect(await s.fix(fix(10.5), now: at(10.5)) == .recorded(seq: 1))
        #expect(await s.storageProblem == nil)
        for _ in 0..<2 {
            let loaded = try #require(try RecordingJournal(directory: dir).load())
            #expect(loaded.queue.map(\.seq) == [0, 1])
            #expect(loaded.unreadableLines == 1 && balanced(loaded))
        }
        // The file now ends on a record boundary.
        #expect(try Data(contentsOf: dir.appendingPathComponent("queue.jsonl")).last == UInt8(ascii: "\n"))
    }

    @Test func aCompleteLastRecordWithoutItsNewlineIsKept() throws {
        let (dir, _) = try tornJournal { s in
            let e = JSONEncoder(); e.outputFormatting = [.sortedKeys]
            return try e.encode(["a": s]) // a whole record, newline missing
        }
        defer { try? FileManager.default.removeItem(at: dir) }
        let first = try #require(try RecordingJournal(directory: dir).load())
        #expect(first.queue.map(\.seq) == [0, 1] && first.unreadableLines == 0 && first.snapshot.nextSeq == 2)
        let second = try #require(try RecordingJournal(directory: dir).load())
        #expect(second == first)
    }

    @Test func anAcknowledgmentAfterATornTailRemovesOnlyItsSequences() async throws {
        let (dir, _) = try tornJournal { _ in Data(#"{"a":{"seq":1"#.utf8) }
        defer { try? FileManager.default.removeItem(at: dir) }
        // An interrupted repair: ending the line fails on the first load, so the file is still torn.
        let journal = RecordingJournal(directory: dir)
        journal.beforeWrite = { if $0 == .repair { throw Injected() } }
        let loaded = try #require(try journal.load())
        #expect(try Data(contentsOf: journal.queueURL).last != UInt8(ascii: "\n"))
        journal.beforeWrite = nil
        let server = ScriptedServer([(202, #"{"accepted":2,"duplicates":0}"#)])
        let s = RecordingSession(engine: RecordingEngine(restoring: loaded.snapshot, queue: loaded.queue, now: at(10)),
                                 client: client(server), credential: "kd_test", journal: journal)
        await s.fix(fix(10.5), now: at(10.5))
        let t13 = at(13)
        await s.pump(now: { t13 })
        #expect(server.seqs == [[0, 1]])
        await s.fix(fix(13.5), now: at(13.5))
        let after = try #require(try RecordingJournal(directory: dir).load())
        #expect(after.queue.map(\.seq) == [2])
        #expect(after.snapshot.sent == 2 && after.unreadableLines == 1 && balanced(after))
    }

    // MARK: #224

    @Test func anAbsentRecordingIsNotLockedCorruptOrUnreadableStorage() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        #expect(try journal.load() == nil) // genuinely absent
        var e = engine()
        _ = e.start(now: t0)
        e.ingest(fix(0.5), now: at(0.5))
        e.ingest(fix(1.5), now: at(1.5))
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        let fm = FileManager.default
        let aside = dir.appendingPathComponent("aside")

        // The queue cannot be read (here: not a regular file; on iOS also data protection before first unlock).
        try fm.moveItem(at: journal.queueURL, to: aside)
        try fm.createDirectory(at: journal.queueURL, withIntermediateDirectories: false)
        #expect(throws: JournalError.unreadable(file: "queue.jsonl")) { try RecordingJournal(directory: dir).load() }
        #expect(throws: JournalError.unreadable(file: "queue.jsonl")) {
            try RecordingSession.restore(from: RecordingJournal(directory: dir), client: client(ScriptedServer([])), credential: "kd")
        }
        // Storage becomes available: the original readings come back, exactly once.
        try fm.removeItem(at: journal.queueURL)
        try fm.moveItem(at: aside, to: journal.queueURL)
        let restored = try #require(try RecordingJournal(directory: dir).load())
        #expect(restored.queue.map(\.seq) == [0, 1] && restored.snapshot.recorded == 2 && balanced(restored))

        // The snapshot cannot be read.
        try fm.moveItem(at: journal.stateURL, to: aside)
        try fm.createDirectory(at: journal.stateURL, withIntermediateDirectories: false)
        #expect(throws: JournalError.unreadable(file: "state.json")) { try RecordingJournal(directory: dir).load() }
        try fm.removeItem(at: journal.stateURL)
        // A corrupt snapshot.
        try Data("{not a snapshot".utf8).write(to: journal.stateURL)
        #expect(throws: JournalError.damagedSnapshot) { try RecordingJournal(directory: dir).load() }
        // A missing snapshot next to a queue is damage, not absence.
        try fm.removeItem(at: journal.stateURL)
        #expect(throws: JournalError.damagedSnapshot) { try RecordingJournal(directory: dir).load() }
        // Nothing was erased by any of it.
        try fm.moveItem(at: aside, to: journal.stateURL)
        #expect(try RecordingJournal(directory: dir).load()?.queue.map(\.seq) == [0, 1])
    }

    // MARK: #225

    /// Writes a recording through `operations` steps, "crashing" at the first write of `crashAt` after `skip`
    /// successful ones, then checks a fresh journal instance balances.
    @Test(arguments: [RecordingJournal.Operation.snapshot, .append, .checkpoint])
    func everyWriteBoundaryBalancesAfterACrash(_ crashAt: RecordingJournal.Operation) throws {
        for skip in 0..<12 {
            let dir = tempDir()
            defer { try? FileManager.default.removeItem(at: dir) }
            let journal = RecordingJournal(directory: dir, compactAfter: 2)
            var e = engine(maxPerBatch: 2)
            var c = RecordingEngine.Config(); c.maxQueued = 3; c.maxPerBatch = 2
            e = RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry, config: c)
            var seen = 0
            var crashed = false
            journal.beforeWrite = { op in
                guard op == crashAt else { return }
                seen += 1
                if seen > skip { crashed = true; throw Injected() }
            }
            func step(_ change: (inout RecordingEngine) -> Void) {
                guard !crashed else { return }
                change(&e)
                try? journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
            }
            step { _ = $0.start(now: self.t0) }
            step { $0.setOnline(false, now: self.t0) }
            for i in 0..<5 { step { $0.ingest(self.fix(Double(i) + 0.5), now: self.at(Double(i) + 0.5)) } } // additions + queue drops
            step { $0.setOnline(true, now: self.at(6)) }
            step { _ = $0.nextBatch(now: self.at(6)); $0.handle(.accepted(accepted: 2, duplicates: 0), now: self.at(6)) } // removal
            step { _ = $0.nextBatch(now: self.at(9)); $0.handle(.acceptedSessionEnded(accepted: 0, duplicates: 0, afterEnd: 1), now: self.at(9)) }
            step { $0.finish() } // cleared
            let loaded = try RecordingJournal(directory: dir).load()
            if let loaded { #expect(balanced(loaded), "crash at \(crashAt) after \(skip): \(loaded.snapshot)") }
        }
    }

    @Test func aReplayedAcknowledgmentIsNotCountedTwice() async throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        let server = ScriptedServer([(202, #"{"accepted":1,"duplicates":0}"#)])
        let first = RecordingSession(engine: engine(), client: client(server), credential: "kd_test", journal: journal)
        _ = await first.start(now: t0)
        await first.fix(fix(0.5), now: at(0.5))
        // The removal line never reaches the disk (a crash between the snapshot and the queue write).
        journal.beforeWrite = { if $0 == .append { throw Injected() } }
        let t3 = at(3)
        await first.pump(now: { t3 })
        #expect(await first.status.sent == 1)
        // Next launch: the reading is still waiting and not yet counted as sent.
        let server2 = ScriptedServer([(202, #"{"accepted":0,"duplicates":1}"#)])
        let (second, _) = try #require(try RecordingSession.restore(
            from: RecordingJournal(directory: dir), client: client(server2), credential: "kd_test", now: at(30)))
        do { let st = await second.status; #expect(st.recorded == 1 && st.sent == 0 && st.queued == 1) }
        let t31 = at(31)
        await second.pump(now: { t31 })
        let st = await second.status
        #expect(server2.seqs == [[0]]) // resent; the server says duplicate
        #expect(st.recorded == 1 && st.sent == 1 && st.queued == 0 && st.discarded == 0)
        let disk = try #require(try RecordingJournal(directory: dir).load())
        #expect(disk.snapshot.sent == 1 && balanced(disk))
    }
}
