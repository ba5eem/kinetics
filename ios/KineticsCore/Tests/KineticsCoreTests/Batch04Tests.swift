import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Glibc)
import Glibc
#elseif canImport(Darwin)
import Darwin
#endif
import Testing
@testable import KineticsCore

/// Audit batch ios-04 (P08-R01): network path changes and backoff (#216), the restored ordering watermark (#231),
/// expiry at relaunch (#232), restoring a full queue (#233) and the recovery and progress words (#235).
@Suite struct RecordingBatch04Tests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    var expiry: Date { t0.addingTimeInterval(3 * 3600) }
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }

    func engine(_ configure: (inout RecordingEngine.Config) -> Void = { _ in }) -> RecordingEngine {
        var c = RecordingEngine.Config()
        configure(&c)
        return RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry, config: c)
    }

    func fix(_ s: Double) -> LocationFix {
        LocationFix(timestamp: at(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5,
                    speed: 2, speedAccuracy: 0.5, course: 90, courseAccuracy: 10)
    }

    func record(_ e: inout RecordingEngine, _ from: Int, _ to: Int) {
        for s in from..<to { e.ingest(fix(Double(s)), now: at(Double(s))) }
    }

    func tempDir() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-b04-\(UUID().uuidString)")
    }

    func client(_ t: HTTPTransport) -> KineticsClient {
        KineticsClient(server: ServerAddress(URL(string: "https://kinetics.school.example")!)!, transport: t)
    }

    // MARK: - #216 network path changes

    @Test func repeatedOnlineUpdatesKeepTheBackoffAndTheCadence() {
        var e = engine()
        _ = e.start(now: t0)
        record(&e, 0, 2)
        // A failure at T+2: the next try is due at T+4.
        #expect(e.nextBatch(now: at(2)) != nil)
        e.handle(.retry, now: at(2))
        // Unchanged reachability reported again, then a changed interface (Wi-Fi → cellular): still online.
        e.setOnline(true, now: at(2))
        #expect(e.nextBatch(now: at(2)) == nil)
        e.setOnline(true, now: at(3))
        #expect(e.nextBatch(now: at(3)) == nil)
        #expect(e.nextBatch(now: at(4)) != nil) // the scheduled retry, not earlier
        e.handle(.accepted(accepted: 2, duplicates: 0), now: at(4))
        // Normal cadence: the next batch is due 2 s after the last one, whatever the path monitor says.
        record(&e, 4, 6)
        e.setOnline(true, now: at(5))
        #expect(e.nextBatch(now: at(5)) == nil)
        #expect(e.nextBatch(now: at(6))?.samples.map(\.seq) == [2, 3])
    }

    @Test func failuresAtTheCapAreNotShortenedByPathUpdates() {
        var e = engine()
        _ = e.start(now: t0)
        record(&e, 0, 1)
        var now = at(2)
        for _ in 0..<8 { // 2, 4, 8, 16, 32, 60, 60, 60 s
            #expect(e.nextBatch(now: now) != nil)
            e.handle(.retry, now: now)
            now = e.nextSendDue!
        }
        let failedAt = now.addingTimeInterval(-60)
        #expect(e.nextSendDue == failedAt.addingTimeInterval(60))
        for s in stride(from: 1.0, to: 60, by: 7) {
            e.setOnline(true, now: failedAt.addingTimeInterval(s))
            #expect(e.nextBatch(now: failedAt.addingTimeInterval(s)) == nil)
        }
        #expect(e.nextBatch(now: failedAt.addingTimeInterval(60)) != nil)
    }

    @Test func aRealLossAndRecoveryTriesOnceAtOnce() {
        var e = engine()
        _ = e.start(now: t0)
        record(&e, 0, 1)
        #expect(e.nextBatch(now: at(2)) != nil)
        e.handle(.retry, now: at(2)) // next due at T+4
        e.setOnline(false, now: at(2.5))
        #expect(e.nextBatch(now: at(3)) == nil)
        e.setOnline(true, now: at(3)) // the network really returned: one immediate attempt
        #expect(e.nextBatch(now: at(3)) != nil)
        e.handle(.retry, now: at(3)) // it fails: backoff (4 s) applies again
        e.setOnline(true, now: at(3.5))
        #expect(e.nextBatch(now: at(3.5)) == nil)
        #expect(e.nextBatch(now: at(6.9)) == nil)
        #expect(e.nextBatch(now: at(7)) != nil)
    }

    // MARK: - #231 ordering watermark across restarts

    @Test func anIdenticalOrOlderFixAfterARestartIsNotQueuedAgain() throws {
        // Pending case: recorded 0…4, nothing sent; the app is restarted while the clock was set back 2 s.
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 5)
        #expect(e.snapshot.lastAcceptedAt == at(4))
        var r = RecordingEngine(restoring: e.snapshot, queue: e.pending, now: at(3))
        #expect(r.ingest(fix(4), now: at(4.5)) == .rejected(.notNewer)) // the same position again
        #expect(r.ingest(fix(3.5), now: at(4.5)) == .rejected(.notNewer)) // an older one
        #expect(r.ingest(fix(4.3), now: at(4.6)) == .thinned) // the cadence still applies
        #expect(r.ingest(fix(5), now: at(5)) == .recorded(seq: 5))
        #expect(r.pending.map(\.seq) == [0, 1, 2, 3, 4, 5])

        // Already acknowledged case: everything was sent, the queue is empty, and the watermark still holds,
        // through a second interruption too (the restored engine writes it again).
        var sent = engine()
        _ = sent.start(now: t0)
        record(&sent, 0, 5)
        _ = sent.nextBatch(now: at(5))
        sent.handle(.accepted(accepted: 5, duplicates: 0), now: at(5))
        #expect(sent.pending.isEmpty && sent.snapshot.lastAcceptedAt == at(4))
        var first = RecordingEngine(restoring: sent.snapshot, queue: [], now: at(2))
        #expect(first.ingest(fix(4), now: at(4)) == .rejected(.notNewer))
        let second = RecordingEngine(restoring: first.snapshot, queue: first.pending, now: at(2.5))
        #expect(second.snapshot.lastAcceptedAt == at(4))
        var third = second
        #expect(third.ingest(fix(4), now: at(4.2)) == .rejected(.notNewer))
        #expect(third.ingest(fix(6), now: at(6)) == .recorded(seq: 5))
    }

    @Test func theWatermarkSurvivesTheJournalAndOlderFilesFallBackToTheQueue() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        var e = engine()
        _ = e.start(now: t0)
        record(&e, 0, 3)
        _ = e.nextBatch(now: at(3))
        e.handle(.accepted(accepted: 3, duplicates: 0), now: at(3)) // drained
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        let loaded = try #require(try RecordingJournal(directory: dir).load())
        #expect(loaded.queue.isEmpty && loaded.snapshot.lastAcceptedAt == at(2))
        var r = RecordingEngine(restoring: loaded.snapshot, queue: loaded.queue, now: at(1))
        #expect(r.ingest(fix(2), now: at(2.5)) == .rejected(.notNewer))

        // An older snapshot (no watermark): the newest waiting reading is used.
        var old = engine()
        _ = old.start(now: t0)
        record(&old, 0, 3)
        var snapshot = old.snapshot
        snapshot.lastAcceptedAt = nil
        let data = try JSONEncoder().encode(snapshot)
        #expect(!String(decoding: data, as: UTF8.self).contains("lastAcceptedAt"))
        var legacy = RecordingEngine(restoring: try JSONDecoder().decode(RecordingSnapshot.self, from: data),
                                     queue: old.pending, now: at(1))
        #expect(legacy.ingest(fix(2), now: at(2.5)) == .rejected(.notNewer))
        #expect(legacy.ingest(fix(3), now: at(3)) == .recorded(seq: 3))
    }

    // MARK: - #232 expiry at relaunch

    enum Saved: CaseIterable { case active, stoppedOnPhone, lateUpload }

    /// A queue of three readings kept in each state, then the app is opened after the pass expired.
    func kept(_ state: Saved) -> (RecordingSnapshot, [Sample], DurableRecordingState) {
        var e = engine { $0.maxPerBatch = 1 }
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, state == .lateUpload ? 4 : 3)
        var durable = DurableRecordingState(recording: .active(since: t0), reservedSeq: 600)
        switch state {
        case .active: break
        case .stoppedOnPhone:
            e.stop(.stoppedByPerson, now: at(3))
            durable.recording = .stopped(.stoppedByPerson)
        case .lateUpload:
            // The coach ended the session; the server took the first reading and allows the rest (late upload).
            e.setOnline(true, now: at(4))
            _ = e.nextBatch(now: at(4))
            e.handle(.acceptedSessionEnded(accepted: 1, duplicates: 0, afterEnd: 0), now: at(4))
            e.setOnline(false, now: at(4))
            durable.recording = .stopped(.sessionEnded)
            #expect(e.status.finishingAfterEnd && e.pending.count == 3)
        }
        return (e.snapshot, e.pending, durable)
    }

    @Test(arguments: Saved.allCases)
    func anExpiredKeptQueueNeverYieldsABatchAndIsCounted(_ state: Saved) {
        let (snapshot, queue, durable) = kept(state)
        #expect(!queue.isEmpty)
        let afterExpiry = expiry.addingTimeInterval(60)
        var r = RecordingEngine(restoring: snapshot, queue: queue, now: afterExpiry, durable: durable.recording,
                                minimumNextSeq: durable.reservedSeq)
        #expect(!r.isRecording && !r.mayStillSend)
        #expect(r.nextBatch(now: afterExpiry) == nil)
        r.setOnline(true, now: afterExpiry)
        #expect(r.nextBatch(now: afterExpiry.addingTimeInterval(5)) == nil)
        #expect(r.status.queued == 0 && r.status.discarded == snapshot.discarded + queue.count)
        // The receipt says why: recording's own reason, and why sending ended when that differs.
        switch state {
        case .active:
            #expect(r.status.phase == .stopped(.credentialExpired))
            #expect(RecordingText.uploadEndedNote(r.status) == nil)
        case .stoppedOnPhone:
            #expect(r.status.phase == .stopped(.stoppedByPerson) && r.status.uploadEnded == .credentialExpired)
            #expect(RecordingText.uploadEndedNote(r.status) == "Sending stopped: This phone's permission to join ran out.")
        case .lateUpload:
            #expect(r.status.phase == .stopped(.sessionEnded) && !r.status.finishingAfterEnd)
            #expect(RecordingText.uploadEndedNote(r.status) == "Sending stopped: This phone's permission to join ran out.")
        }
    }

    @Test(arguments: Saved.allCases)
    func theRecoveryFromDiskAfterExpiryMakesNoRequestAndFinishes(_ state: Saved) async throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (snapshot, queue, durable) = kept(state)
        let journal = RecordingJournal(directory: dir)
        // Written as a fresh file: the checkpoint carries the counters, the queue the waiting readings.
        try journal.persist([.cleared], snapshot: snapshot, pending: queue)
        let afterExpiry = expiry.addingTimeInterval(60)
        let recovered = try #require(try RecoveredRecording.prepare(
            journal: RecordingJournal(directory: dir), sessionId: "s1", deviceId: "d1", durable: durable, now: afterExpiry))
        #expect(!recovered.resumesRecording && recovered.isFinished && recovered.restoredReadings == 3)
        #expect(recovered.engine.status.discarded == snapshot.discarded + 3)
        let server = ScriptedServer([])
        let store = FakeStateStore(durable)
        let session = RecordingSession(engine: recovered.engine, client: client(server), credential: "kd_test",
                                       journal: RecordingJournal(directory: dir), durable: durable, store: store)
        #expect(await session.pump(now: { afterExpiry }) == 0)
        #expect(server.paths.isEmpty)
        await session.eraseIfDone()
        #expect(!FileManager.default.fileExists(atPath: dir.path))
        // Another session's or device's files are never taken for this pass's recording.
        try RecordingJournal(directory: dir).persist([.cleared], snapshot: snapshot, pending: queue)
        #expect(try RecoveredRecording.prepare(journal: RecordingJournal(directory: dir), sessionId: "other", deviceId: "d1",
                                              durable: durable, now: afterExpiry) == nil)
    }

    // MARK: - #233 full-capacity restore

    /// 12 hours at one reading per second waiting on the phone, after an hour of normal sending (removal lines and
    /// a compaction), read back and continued. Prints a timing to compare platforms (docs/ios/architecture.md §20);
    /// the assertion is only on order, counts and a generous bound, never on a platform's speed.
    @Test func aFullQueueWithRemovalHistoryRestoresInOrderWithExactCounts() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        var config = RecordingEngine.Config()
        config.maxPerBatch = 2
        // A pass long enough for 13 hours (the default credential lasts 12).
        var e = RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: at(14 * 3600), config: config)
        _ = e.start(now: t0)
        // One hour online: a batch of two every two seconds, each answer a removal line.
        var s = 0
        while s < 3600 {
            e.ingest(fix(Double(s)), now: at(Double(s)))
            e.ingest(fix(Double(s + 1)), now: at(Double(s + 1)))
            s += 2
            if let b = e.nextBatch(now: at(Double(s))) {
                e.handle(.accepted(accepted: b.samples.count, duplicates: 0), now: at(Double(s)))
            }
            if s % 200 == 0 { try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending) }
        }
        // Twelve hours offline (written in chunks, as the app does after each change).
        e.setOnline(false, now: at(Double(s)))
        let offlineStart = s
        while s < offlineStart + e.config.maxQueued {
            e.ingest(fix(Double(s)), now: at(Double(s)))
            s += 1
            if s % 1000 == 0 { try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending) }
        }
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        #expect(e.status.queued == 43_200)
        let bytes = journal.bytesOnDisk

        let rssBefore = Self.residentKB()
        let clock = ContinuousClock()
        var recovered: RecoveredRecording?
        let elapsed = try clock.measure {
            recovered = try RecoveredRecording.prepare(journal: RecordingJournal(directory: dir), sessionId: "s1", deviceId: "d1",
                                                      durable: .init(recording: .active(since: t0)), now: at(Double(s + 30)))
        }
        let rssAfter = Self.residentKB()
        let r = try #require(recovered)
        let seqs = r.engine.pending.map(\.seq)
        #expect(seqs.count == 43_200 && r.restoredReadings == 43_200 && r.unreadableLines == 0)
        #expect(seqs == Array(3600..<(3600 + 43_200))) // in order, none lost, none renumbered
        #expect(r.engine.status.sent == 3600 && r.engine.status.recorded == 3600 + 43_200 && r.engine.status.discarded == 0)
        #expect(r.resumesRecording)
        #expect(bytes < 16_000_000)
        let seconds = Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18
        print("KINETICS-BENCH restore 43200 readings: \(bytes) bytes on disk, \(String(format: "%.3f", seconds)) s, resident \(rssBefore.map(String.init) ?? "?") → \(rssAfter.map(String.init) ?? "?") KB, peak \(Self.maxResidentKB()) KB")
        #expect(seconds < 60) // a hang, not a benchmark
    }

    /// The resident set now, in KB (Linux: /proc/self/statm; nil elsewhere). The process-wide peak
    /// (`maxResidentKB`) is usually already higher from building the file, so this shows what the restore holds.
    static func residentKB() -> Int? {
        guard let text = try? String(contentsOfFile: "/proc/self/statm", encoding: .utf8),
              let pages = text.split(separator: " ").dropFirst().first.flatMap({ Int($0) }) else { return nil }
        return pages * Int(sysconf(Int32(_SC_PAGESIZE))) / 1024
    }

    static func maxResidentKB() -> Int {
        var usage = rusage()
        #if canImport(Darwin)
        getrusage(RUSAGE_SELF, &usage)
        #else
        getrusage(Int32(RUSAGE_SELF.rawValue), &usage)
        #endif
        #if canImport(Darwin)
        return Int(usage.ru_maxrss) / 1024 // bytes on Darwin
        #else
        return Int(usage.ru_maxrss) // kilobytes on Linux
        #endif
    }

    // MARK: - #235 words that agree with the counts

    @Test func recoveryWordsNeverPromiseNoLossWhenSomethingWasUnreadable() {
        let clean = RecordingText.recovery(resumedRecording: true, unreadableLines: 0)
        #expect(clean == "Continued after the app was closed. Readings kept on this phone were not lost.")
        let damaged = RecordingText.recovery(resumedRecording: true, unreadableLines: 2)
        #expect(!damaged.contains("not lost") && damaged.contains("up to that many readings may be lost"))
        #expect(RecordingText.recovery(resumedRecording: false, unreadableLines: 1).hasPrefix("Upload continued after the app was closed."))
        #expect(RecordingText.lossText(1).hasPrefix("1 record kept on this phone"))
    }

    @Test func progressTextFollowsTheSameAccountingAsTheReceipt() {
        var s = RecordingEngine.Status(phase: .stopped(.sessionEnded))
        // Mixed late acceptance: 3 sent, 1 refused (after the end), 2 still waiting.
        s.sent = 3; s.discarded = 1; s.queued = 2
        #expect(RecordingText.upload(s) == "Uploading 3 of 6 readings · 1 not sent")
        // Offline waiting.
        s.online = false
        #expect(RecordingText.upload(s) == "3 of 6 uploaded · 2 waiting to retry · 1 not sent")
        // Finished with a loss.
        s.online = true; s.queued = 0; s.sent = 5
        #expect(RecordingText.upload(s) == "5 of 6 uploaded · 1 not sent")
        // Successful completion.
        s.discarded = 0
        #expect(RecordingText.upload(s) == "All 5 readings uploaded")
        // A request left unanswered when the person left.
        s.unconfirmed = 2
        #expect(RecordingText.upload(s) == "5 of 7 uploaded · 2 unconfirmed")
        s = RecordingEngine.Status(phase: .stopped(.stoppedByPerson))
        #expect(RecordingText.upload(s) == "Nothing to upload")
    }

    /// The journal's damaged-recovery count and the restored engine's counts are one accounting: a torn line is
    /// reported as possibly lost, the readings that were read are all waiting, and the progress says so.
    @Test func aDamagedRestoreReportsTheLossWithoutPromisingNone() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 4)
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        let handle = try FileHandle(forWritingTo: dir.appendingPathComponent("queue.jsonl"))
        try handle.seekToEnd()
        try handle.write(contentsOf: Data(#"{"a":{"seq":4,"#.utf8)) // a write cut short by a crash
        try handle.close()
        let r = try #require(try RecoveredRecording.prepare(journal: RecordingJournal(directory: dir), sessionId: "s1",
                                                           deviceId: "d1", durable: .init(recording: .stopped(.stoppedByPerson)),
                                                           now: at(30)))
        #expect(r.unreadableLines == 1 && r.engine.status.queued == 4)
        let words = RecordingText.recovery(resumedRecording: r.resumesRecording, unreadableLines: r.unreadableLines)
        #expect(words.hasPrefix("Upload continued") && !words.contains("not lost"))
        #expect(RecordingText.upload(r.engine.status) == "Uploading 0 of 4 readings")
    }
}

/// Audit batch ios-04: heart rate matched to the position's measurement time (#242), strap setup that ends in a
/// state the person can act on (#243, #244), and nothing carried over from an earlier link (#245). Simulated Core
/// Bluetooth callbacks only: no strap, watch or iPhone.
@Suite struct StrapBatch04Tests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }
    let allChars: [HeartRateStrap.Characteristic] = [.init("2A37", notify: true), .init("2A38", read: true),
                                                     .init("2A19", notify: true, read: true), .init("2A29", read: true)]

    func ready(_ id: String = "p1") -> HeartRateStrap {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: id, name: id, now: t0)
        _ = s.handle(.connected(id: id), now: t0)
        _ = s.handle(.chars(allChars, id: id), now: t0)
        _ = s.handle(.hrOn(id), now: t0)
        return s
    }

    func connectedForDiscovery() -> HeartRateStrap {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: "p1", name: "p1", now: t0)
        _ = s.handle(.connected(id: "p1"), now: t0)
        return s
    }

    // MARK: #242

    @Test func aDelayedFixNeverTakesALaterNotification() {
        var s = ready()
        // The position was measured at +1 s and delivered at +10 s; the first notification came at +10 s.
        _ = s.handle(.hr([0x16, 151, 0x00, 0x04]), now: at(10))
        #expect(s.reading(at: at(1), now: at(10)) == nil)
        #expect(s.reading(now: at(10))?.bpm == 151) // a position measured now would take it
        // The engine then stores neither bpm nor source for the delayed position.
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600))
        _ = e.start(now: t0)
        let delayed = LocationFix(timestamp: at(1), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
        #expect(e.ingest(delayed, now: at(10), hr: s.reading(at: delayed.timestamp, now: at(10))) == .recorded(seq: 0))
        #expect(e.pending[0].hr == nil && e.pending[0].source.hr == nil)
    }

    @Test func theThreeSecondBoundaryWithTimelyBatchedAndOutOfOrderCallbacks() {
        var s = ready()
        _ = s.handle(.hr([0x16, 120, 0x00, 0x04]), now: at(10))
        _ = s.handle(.hr([0x16, 125, 0x00, 0x04]), now: at(11))
        _ = s.handle(.hr([0x16, 130, 0x00, 0x04]), now: at(12))
        // Timely: each position takes the reading of its own moment.
        #expect(s.reading(at: at(10), now: at(10))?.bpm == 120)
        #expect(s.reading(at: at(11.5), now: at(11.5))?.bpm == 125)
        // Batched delivery (three positions in one callback at +12.5): each still gets its own.
        #expect([10.2, 11.2, 12.2].map { s.reading(at: at($0), now: at(12.5))?.bpm } == [120, 125, 130])
        // A reading less than a notification interval after the position still applies; a later one does not.
        #expect(s.reading(at: at(9), now: at(12.5))?.bpm == 120)
        #expect(s.reading(at: at(8.9), now: at(12.5)) == nil)
        // Three seconds is the limit, inclusive.
        #expect(s.reading(at: at(15), now: at(15))?.bpm == 130)
        #expect(s.reading(at: at(15.01), now: at(15.01)) == nil)
        // Out of order: an older position after a newer one still takes the older reading, not the newest.
        #expect(s.reading(at: at(14), now: at(16))?.bpm == 130)
        #expect(s.reading(at: at(10.5), now: at(16))?.bpm == 120)
        // A reading without contact hides the older one: both fields omitted.
        _ = s.handle(.hr([0x04, 0]), now: at(16))
        #expect(s.reading(at: at(16.2), now: at(16.2)) == nil)
    }

    @Test func liveAndRestoredTelemetryKeepTheSelectedHeartRate() throws {
        var s = ready()
        _ = s.handle(.hr([0x16, 140, 0x00, 0x04]), now: at(0.5))
        _ = s.handle(.hr([0x16, 150, 0x00, 0x04]), now: at(8))
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600))
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        let f1 = LocationFix(timestamp: at(1), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
        let f2 = LocationFix(timestamp: at(8.2), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
        e.ingest(f1, now: at(9), hr: HeartRateSources.pick(strap: s.reading(at: f1.timestamp, now: at(9)), watch: nil))
        e.ingest(f2, now: at(9), hr: HeartRateSources.pick(strap: s.reading(at: f2.timestamp, now: at(9)), watch: nil))
        #expect(e.pending.map(\.hr) == [140, 150] && e.pending.map(\.source.hr) == ["ble.hrs", "ble.hrs"])
        // The batch carries them, and a restart restores the same values from disk.
        var sending = e
        sending.setOnline(true, now: at(9))
        let batch = sending.nextBatch(now: at(9))
        #expect(batch?.samples.map(\.hr) == [140, 150] && batch?.samples.map(\.source.hr) == ["ble.hrs", "ble.hrs"])
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-b04-hr-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let journal = RecordingJournal(directory: dir)
        try journal.persist(e.takeChanges(), snapshot: e.snapshot, pending: e.pending)
        let loaded = try #require(try RecordingJournal(directory: dir).load())
        #expect(loaded.queue.map(\.hr) == [140, 150] && loaded.queue.map(\.source.hr) == ["ble.hrs", "ble.hrs"])
        #expect(loaded.queue.map(\.t) == [at(1), at(8.2)])
    }

    @Test func theWatchIsMatchedByItsMeasurementTimeToo() {
        var w = WatchHeartRate(wanted: true, paused: false)
        _ = w.handle(.availability(.ready), now: t0)
        _ = w.handle(.mirrored, now: t0)
        _ = w.handle(.data(WatchMessage.heartRate(bpm: 131, at: at(10)).encoded()), now: at(10.2))
        #expect(w.reading(at: at(1), now: at(10.5)) == nil) // delayed position: not the later value
        #expect(w.reading(at: at(10), now: at(10.5))?.bpm == 131)
        #expect(w.reading(at: at(20), now: at(20)) != nil && w.reading(at: at(22.01), now: at(22.01)) == nil)
    }

    // MARK: #243 discovery ends in an explicit state

    @Test(arguments: [
        ("empty", [HeartRateStrap.Characteristic]()),
        ("battery only", [.init("2A19", read: true)]),
        ("read-only heart rate", [.init("2A37", read: true), .init("2A19", read: true)]),
    ])
    func discoveryWithoutUsableHeartRateIsUnsupported(_ name: String, _ list: [HeartRateStrap.Characteristic]) {
        var s = connectedForDiscovery()
        #expect(StrapText.status(s, now: t0) == "Connected · checking the strap")
        let commands = s.handle(.chars(list), now: at(1))
        #expect(!commands.contains { if case .subscribe(_, GATT.heartRateService, _) = $0 { true } else { false } })
        let readOnly = list.contains { $0.uuid == GATT.heartRateMeasurement }
        #expect(s.check == .unsupported(readOnly ? .heartRateNotNotifiable : .noHeartRateService))
        #expect(StrapText.status(s, now: at(61)) == (readOnly ? "This device cannot send heart rate continuously"
                                                              : "This device has no heart-rate service"))
        #expect(StrapText.actions(s) == [.chooseAnother])
        #expect(StrapText.actionTitle(.chooseAnother) == "Choose another strap")
        _ = s.handle(.hr([0x16, 140, 0x00, 0x04]), now: at(2))
        #expect(s.reading(now: at(2)) == nil)
        // Nothing keeps checking in the background.
        #expect(s.tick(now: at(60)).isEmpty)
    }

    @Test func aDiscoveryErrorRetriesABoundedNumberOfTimesThenOffersARetry() {
        var s = connectedForDiscovery()
        _ = s.handle(.discoveryFailed(id: "p1", service: nil), now: at(1))
        #expect(StrapText.status(s, now: at(1)) == "Connected · checking the strap")
        #expect(s.tick(now: at(2.9)).isEmpty)
        #expect(s.tick(now: at(3)) == [.discover("p1")]) // after 2 s
        #expect(StrapText.status(s, now: at(3)) == "Connected · checking the strap again")
        _ = s.handle(.discoveryFailed(id: "p1", service: GATT.heartRateService), now: at(4))
        #expect(s.tick(now: at(7.9)).isEmpty)
        #expect(s.tick(now: at(8)) == [.discover("p1")]) // after 4 s
        // The third attempt never answers: it times out, and the failure is shown with actions.
        #expect(s.tick(now: at(17.9)).isEmpty)
        #expect(s.tick(now: at(18)).isEmpty)
        #expect(s.check == .failed(.discovery) && s.phase == .connected(ready: true))
        #expect(StrapText.status(s, now: at(18)) == "Could not read this strap's services")
        #expect(StrapText.actions(s) == [.retry, .chooseAnother])
        #expect(StrapText.actionTitle(.retry) == "Try this strap again")
        for t in stride(from: 19.0, to: 300, by: 1) { #expect(s.tick(now: at(t)).isEmpty) } // no loop
        // The person's retry starts over and can succeed.
        #expect(s.retryCheck(now: at(300)) == [.discover("p1")])
        _ = s.handle(.chars(allChars), now: at(301))
        _ = s.handle(.hrOn(), now: at(301))
        #expect(s.check == .ready)
    }

    @Test func anOptionalServiceFailureDoesNotBlockHeartRate() {
        var s = connectedForDiscovery()
        // The adapter reports the battery service's error and still delivers what it found.
        #expect(s.handle(.discoveryFailed(id: "p1", service: GATT.batteryService), now: at(1)).isEmpty)
        _ = s.handle(.chars([.init("2A37", notify: true)]), now: at(1))
        _ = s.handle(.hrOn(), now: at(1.5))
        _ = s.handle(.hr([0x16, 133, 0x00, 0x04]), now: at(2))
        #expect(s.reading(now: at(2))?.bpm == 133 && s.check == .ready)
        // An optional subscription failing (battery) changes nothing either.
        _ = s.handle(.notifying(id: "p1", service: GATT.batteryService, characteristic: GATT.batteryLevel, on: false), now: at(3))
        #expect(s.reading(now: at(3))?.bpm == 133)
    }

    // MARK: #244 the subscription is confirmed, retried and recovered

    @Test func readinessWaitsForConfirmationAndMissingAcknowledgmentsRecover() {
        var s = connectedForDiscovery()
        #expect(s.handle(.chars([.init("2A37", notify: true)]), now: at(1)) == [.sub("2A37")])
        #expect(s.check == .subscribing && s.phase == .connected(ready: false))
        // A valid notification before confirmation is not a reading.
        _ = s.handle(.hr([0x16, 140, 0x00, 0x04]), now: at(2))
        #expect(s.reading(now: at(2)) == nil)
        #expect(StrapText.status(s, now: at(2)) == "Connected · starting heart rate")
        // No acknowledgment within 10 s: subscribe again after 2 s, then 4 s; then the failure is shown.
        #expect(s.tick(now: at(10.9)).isEmpty)
        #expect(s.tick(now: at(11)).isEmpty) // timed out
        #expect(s.tick(now: at(13)) == [.sub("2A37")])
        #expect(StrapText.status(s, now: at(13)) == "Connected · asking the strap for heart rate again")
        _ = s.handle(.notifying(id: "p1", service: GATT.heartRateService, characteristic: GATT.heartRateMeasurement, on: false), now: at(14))
        #expect(s.tick(now: at(18)) == [.sub("2A37")])
        #expect(s.tick(now: at(28)).isEmpty)
        #expect(s.check == .failed(.noConfirmation))
        #expect(StrapText.status(s, now: at(28)) == "The strap did not start sending heart rate")
        #expect(StrapText.actions(s) == [.retry, .chooseAnother])
        for t in stride(from: 29.0, to: 200, by: 1) { #expect(s.tick(now: at(t)).isEmpty) }
    }

    @Test func aLostSubscriptionIsRequestedAgainAndASuccessfulRetryRestoresReadings() {
        var s = ready()
        _ = s.handle(.hr([0x16, 140, 0x00, 0x04]), now: at(1))
        #expect(s.reading(now: at(1))?.bpm == 140)
        _ = s.handle(.notifying(id: "p1", service: GATT.heartRateService, characteristic: GATT.heartRateMeasurement, on: false), now: at(2))
        #expect(s.reading(now: at(2)) == nil && s.check == .subscribing)
        #expect(s.tick(now: at(4)) == [.sub("2A37")])
        _ = s.handle(.hrOn(), now: at(4.5))
        _ = s.handle(.hr([0x16, 141, 0x00, 0x04]), now: at(5))
        #expect(s.reading(now: at(5))?.bpm == 141 && s.check == .ready)
        // Refused for good after the attempts: the loss is said.
        _ = s.handle(.notifying(id: "p1", service: GATT.heartRateService, characteristic: GATT.heartRateMeasurement, on: false), now: at(10))
        var t = 10.0
        for _ in 0..<3 {
            t += 31
            let c = s.tick(now: at(t))
            if c == [.sub("2A37")] {
                _ = s.handle(.notifying(id: "p1", service: GATT.heartRateService, characteristic: GATT.heartRateMeasurement, on: false), now: at(t))
            }
        }
        #expect(s.check == .failed(.lost) && StrapText.status(s, now: at(t)) == "The strap stopped sending heart rate")
    }

    @Test(arguments: ["paused", "forgotten", "disconnected"])
    func pendingSetupIsCancelledWhenTheLinkGoes(_ how: String) {
        var s = connectedForDiscovery()
        _ = s.handle(.chars([.init("2A37", notify: true)]), now: at(1))
        _ = s.handle(.notifying(id: "p1", service: GATT.heartRateService, characteristic: GATT.heartRateMeasurement, on: false), now: at(2))
        switch how {
        case "paused": _ = s.pause()
        case "forgotten": _ = s.forget()
        default: _ = s.handle(.disconnected(id: "p1"), now: at(2.5))
        }
        #expect(s.check == .none)
        for t in stride(from: 3.0, to: 60, by: 1) {
            #expect(!s.tick(now: at(t)).contains { if case .subscribe = $0 { true } else if case .discover = $0 { true } else { false } })
        }
    }

    // MARK: #245 nothing carried over from an earlier link

    @Test func aReconnectionStartsFromAFreshCapabilitySnapshot() {
        var s = ready()
        _ = s.handle(.val("2A19", [80]), now: at(1))
        _ = s.handle(.val("2A38", [1]), now: at(1))
        _ = s.handle(.val("2A29", Array("Polar".utf8)), now: at(1))
        _ = s.handle(.hr([0x16, 140, 0x00, 0x04]), now: at(1))
        #expect(StrapText.details(s) == "chest · battery 80 % · Polar")
        _ = s.handle(.disconnected(id: "p1"), now: at(2))
        #expect(s.battery == nil && s.bodyLocation == nil && s.capabilities == .init() && StrapText.details(s) == "")
        _ = s.handle(.connected(id: "p1"), now: at(3))
        // The strap comes back with no heart-rate service and no battery: nothing old is shown or used.
        #expect(s.handle(.chars([]), now: at(4)).isEmpty)
        #expect(s.check == .unsupported(.noHeartRateService) && s.reading(now: at(4)) == nil)
        #expect(!StrapText.details(s).contains("80") && StrapText.status(s, now: at(4)) == "This device has no heart-rate service")
    }

    @Test func aFailedBatteryReadIsUnknownAndAFreshZeroIsShown() {
        var s = ready()
        _ = s.handle(.val("2A19", [80]), now: at(1))
        _ = s.handle(.readFailed(id: "p1", service: GATT.batteryService, characteristic: GATT.batteryLevel), now: at(2))
        #expect(s.battery == nil && StrapText.details(s).contains("battery unknown"))
        _ = s.handle(.val("2A19", [0]), now: at(3))
        #expect(s.battery == 0 && StrapText.details(s).contains("battery 0 %"))
    }

    @Test(arguments: ["bluetooth off/on", "pause/resume"])
    func theRegressionHoldsAcrossPowerAndSessionChanges(_ how: String) {
        var s = ready()
        _ = s.handle(.val("2A19", [80]), now: at(1))
        _ = s.handle(.val("2A38", [1]), now: at(1))
        _ = s.handle(.val("2A24", Array("H10".utf8)), now: at(1))
        _ = s.handle(.hr([0x16, 140, 0x00, 0x04]), now: at(1))
        #expect(s.capabilities.contactSensing == true && s.capabilities.rrIntervals == true)
        if how == "pause/resume" {
            _ = s.pause()
            #expect(s.resume(now: at(2)) == [.connect("p1")])
        } else {
            _ = s.handle(.radio(.poweredOff), now: at(2))
            #expect(s.handle(.radio(.poweredOn), now: at(3)) == [.connect("p1")])
        }
        #expect(s.battery == nil && s.bodyLocation == nil && s.capabilities == .init())
        _ = s.handle(.connected(id: "p1"), now: at(4))
        _ = s.handle(.chars([.init("2A37", notify: true), .init("2A19", read: true)]), now: at(4))
        _ = s.handle(.hrOn(), now: at(4))
        _ = s.handle(.hr([0x00, 99]), now: at(5)) // no contact sensing, no RR on this link
        #expect(s.capabilities.contactSensing == false && s.capabilities.rrIntervals == false && s.capabilities.model == nil)
        #expect(s.bodyLocation == nil && StrapText.details(s) == "battery unknown")
        _ = s.handle(.val("2A19", [0]), now: at(6))
        #expect(StrapText.details(s) == "battery 0 %")
    }
}
