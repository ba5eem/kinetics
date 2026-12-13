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
        #expect(SendClassifier.classify(status: 202, body: body) == .acceptedSessionEnded(accepted: 2, duplicates: 1, afterEnd: 3))
        let plain = Data(#"{"accepted":2,"duplicates":1}"#.utf8)
        #expect(SendClassifier.classify(status: 202, body: plain) == .accepted(accepted: 2, duplicates: 1))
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
        #expect(RecordingText.upload(e.status) == "All 5 readings uploaded")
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
        #expect(lines.count == 3) // compacted at 3 removals to the 2 waiting, then one removal line
        #expect(try RecordingJournal(directory: dir).load()?.queue.map(\.seq) == [4])
        journal.erase()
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
