import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import KineticsCore

/// The recording rules of P08-M03 (D-047) with a fake clock and a fake server.
@Suite struct RecordingEngineTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    var expiry: Date { t0.addingTimeInterval(3 * 3600) }

    func engine(_ configure: (inout RecordingEngine.Config) -> Void = { _ in }) -> RecordingEngine {
        var c = RecordingEngine.Config()
        configure(&c)
        return RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry, config: c)
    }

    func fix(_ s: Double, acc: Double = 5, speed: Double = 2, simulated: Bool = false, reduced: Bool = false) -> LocationFix {
        LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: acc,
                    speed: speed, speedAccuracy: 0.5, course: 90, courseAccuracy: 10,
                    isSimulatedBySoftware: simulated, isReducedAccuracy: reduced)
    }

    /// Records one fix per second from `from` to `to` (exclusive), with `now` equal to the fix time.
    func record(_ e: inout RecordingEngine, _ from: Int, _ to: Int) {
        for s in from..<to { e.ingest(fix(Double(s)), now: t0.addingTimeInterval(Double(s))) }
    }

    @Test func nothingIsRecordedBeforeStart() {
        var e = engine()
        #expect(e.ingest(fix(0), now: t0) == .notRecording)
        #expect(e.status.recorded == 0 && e.status.phase == .ready)
        #expect(e.nextBatch(now: t0) == nil)
    }

    @Test func waitsForGPSThenRecordsWithSequentialSeq() {
        var e = engine()
        let started = e.start(now: t0)
        #expect(started)
        #expect(e.status.phase == .waitingForGPS)
        #expect(RecordingText.band(e.status).title == "Waiting for GPS")
        #expect(e.ingest(fix(0), now: t0) == .recorded(seq: 0))
        #expect(e.ingest(fix(1), now: t0.addingTimeInterval(1)) == .recorded(seq: 1))
        #expect(e.status.phase == .recording && e.status.recorded == 2 && e.status.queued == 2)
        #expect(e.status.accuracy == 5)
        #expect(RecordingText.band(e.status) == ("Recording", .ok))
        // GPS goes quiet: the app says so instead of pretending to record.
        e.tick(now: t0.addingTimeInterval(12))
        #expect(e.status.phase == .waitingForGPS)
        #expect(RecordingText.detail(e.status) == "Position lost. Nothing is recorded until it is back.")
        e.ingest(fix(13), now: t0.addingTimeInterval(13))
        #expect(e.status.phase == .recording)
        // Nothing acknowledged yet: the readings are being sent, not "sent" (#211).
        #expect(RecordingText.detail(e.status) == "Sending 3 readings. None confirmed by the server yet.")
    }

    @Test func aContinuedRecordingNeverReusesASequenceNumber() {
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: expiry, startingSeq: 42)
        _ = e.start(now: t0)
        #expect(e.ingest(fix(0), now: t0) == .recorded(seq: 42))
        #expect(e.nextSequence == 43)
    }

    @Test func thinsToTheSamplingRateAndCountsRejections() {
        var e = engine()
        _ = e.start(now: t0.addingTimeInterval(-10)) // so fix(-5) is after Start, but older than the last fix
        #expect(e.ingest(fix(0), now: t0) == .recorded(seq: 0))
        #expect(e.ingest(fix(0.4), now: t0) == .thinned)
        #expect(e.ingest(fix(1, simulated: true), now: t0) == .rejected(.simulatedBySoftware))
        // Each fix delivered when it was measured: a fix from the future is refused since #210.
        #expect(e.ingest(fix(3, acc: -1), now: t0.addingTimeInterval(3)) == .rejected(.invalidCoordinate))
        #expect(e.ingest(fix(-5), now: t0.addingTimeInterval(3)) == .rejected(.notNewer))
        #expect(e.ingest(fix(4), now: t0.addingTimeInterval(4)) == .recorded(seq: 1)) // seq has no gaps for rejected fixes
        #expect(e.status.rejected == [.simulatedBySoftware: 1, .invalidCoordinate: 1, .notNewer: 1])
        #expect(e.status.recorded == 2)
        // An approximate fix is counted too, and (since #173) means the permission is reduced: recording stops.
        #expect(e.ingest(fix(5, reduced: true), now: t0.addingTimeInterval(5)) == .rejected(.reducedAccuracy))
        #expect(e.status.rejected[.reducedAccuracy] == 1 && e.status.phase == .stopped(.permissionWithdrawn))
    }

    @Test func unknownSpeedAndBatteryStayUnknown() {
        var e = engine()
        _ = e.start(now: t0)
        e.setBattery(-1) // UIDevice reports -1 when monitoring is off
        e.ingest(fix(0, speed: -1), now: t0)
        e.setBattery(0.8)
        e.ingest(fix(1), now: t0)
        let batch = e.nextBatch(now: t0.addingTimeInterval(5))
        let samples = batch?.samples ?? []
        #expect(samples.count == 2)
        #expect(samples.first?.speed == nil && samples.first?.heading == nil && samples.first?.battery == nil)
        #expect(samples.last?.battery == 0.8 && samples.last?.speed == 2 && samples.last?.heading == 90)
        #expect(samples.allSatisfy { !$0.synthetic && $0.source.position == "ios.corelocation" })
    }

    @Test func sendsAtTheTransmissionRateNotPerFix() {
        var e = engine()
        _ = e.start(now: t0)
        e.ingest(fix(0), now: t0)
        #expect(e.nextBatch(now: t0.addingTimeInterval(1)) == nil) // not due yet (every 2 s)
        e.ingest(fix(1), now: t0.addingTimeInterval(1))
        let batch = e.nextBatch(now: t0.addingTimeInterval(2))
        #expect(batch?.samples.map(\.seq) == [0, 1])
        #expect(batch?.sessionId == "s1" && batch?.deviceId == "d1")
        // One batch in flight at a time.
        #expect(e.nextBatch(now: t0.addingTimeInterval(2)) == nil)
        e.handle(.accepted(accepted: 2, duplicates: 0), now: t0.addingTimeInterval(2))
        #expect(e.status.sent == 2 && e.status.queued == 0)
        #expect(RecordingText.connection(e.status) == "Connected · all sent")
    }

    @Test func holdsOnThePhoneWhileOfflineAndBacksOff() {
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 10)
        #expect(e.nextBatch(now: t0.addingTimeInterval(10)) == nil)
        #expect(RecordingText.band(e.status) == ("Recording · on phone", .warn))
        #expect(RecordingText.connection(e.status) == "Offline · 10 on phone")
        e.setOnline(true, now: t0.addingTimeInterval(10))
        // The server does not answer: keep the samples, wait 2 s, then 4 s.
        #expect(e.nextBatch(now: t0.addingTimeInterval(10)) != nil)
        e.handle(.retry, now: t0.addingTimeInterval(10))
        #expect(e.status.queued == 10 && e.status.holding)
        #expect(e.nextBatch(now: t0.addingTimeInterval(11)) == nil)
        #expect(e.nextBatch(now: t0.addingTimeInterval(12)) != nil)
        e.handle(.retry, now: t0.addingTimeInterval(12))
        #expect(e.nextBatch(now: t0.addingTimeInterval(15)) == nil)
        let batch = e.nextBatch(now: t0.addingTimeInterval(16))
        #expect(batch?.samples.count == 10)
        e.handle(.accepted(accepted: 10, duplicates: 0), now: t0.addingTimeInterval(16))
        #expect(e.status.sent == 10 && !e.status.holding && e.status.lastSentAt == t0.addingTimeInterval(16))
    }

    @Test func batchesNeverExceedTheLimitAndCatchUpWithoutWaiting() {
        var e = engine { $0.maxPerBatch = 4 }
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 10)
        e.setOnline(true, now: t0.addingTimeInterval(10))
        var sizes: [Int] = []
        let now = t0.addingTimeInterval(10)
        while let b = e.nextBatch(now: now) {
            sizes.append(b.samples.count)
            e.handle(.accepted(accepted: b.samples.count, duplicates: 0), now: now)
        }
        #expect(sizes == [4, 4]) // two full batches at once; the last two wait for the interval
        #expect(e.nextBatch(now: now.addingTimeInterval(2))?.samples.count == 2)
    }

    @Test func aFullQueueDropsTheOldestAndCountsThem() {
        var e = engine { $0.maxQueued = 5 }
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 8)
        #expect(e.status.queued == 5 && e.status.discarded == 3 && e.status.recorded == 8)
        e.setOnline(true, now: t0.addingTimeInterval(8))
        #expect(e.nextBatch(now: t0.addingTimeInterval(8))?.samples.map(\.seq) == [3, 4, 5, 6, 7])
    }

    @Test func theSessionEndingStopsRecordingAndDiscardsWhatCannotBeSent() {
        var e = engine()
        _ = e.start(now: t0)
        record(&e, 0, 3)
        _ = e.nextBatch(now: t0.addingTimeInterval(3))
        e.handle(.stop(.sessionEnded), now: t0.addingTimeInterval(3))
        #expect(e.status.phase == .stopped(.sessionEnded) && !e.isRecording)
        #expect(e.status.queued == 0 && e.status.discarded == 3)
        #expect(e.ingest(fix(4), now: t0.addingTimeInterval(4)) == .notRecording)
        #expect(e.nextBatch(now: t0.addingTimeInterval(10)) == nil)
        #expect(RecordingText.band(e.status) == ("Your coach ended the session", .stopped))
        // Tracking never resumes with this credential.
        let again = e.start(now: t0.addingTimeInterval(20))
        #expect(!again)
    }

    @Test func removalByTheCoachStopsAtOnce() {
        var e = engine()
        _ = e.start(now: t0)
        record(&e, 0, 3)
        _ = e.nextBatch(now: t0.addingTimeInterval(3))
        e.handle(.stop(.credentialRefused), now: t0.addingTimeInterval(3))
        #expect(e.status.phase == .stopped(.credentialRefused) && e.status.discarded == 3)
    }

    @Test func theCredentialExpiresOnThisClockEvenOffline() {
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 2)
        e.tick(now: expiry)
        #expect(e.status.phase == .stopped(.credentialExpired) && e.status.discarded == 2)
        #expect(e.ingest(fix(10_900), now: expiry.addingTimeInterval(1)) == .notRecording)
        var late = engine()
        let started = late.start(now: expiry)
        #expect(!started)
        #expect(late.status.phase == .stopped(.credentialExpired))
    }

    @Test func stoppingByThePersonStillSendsWhatWasRecorded() {
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 5)
        e.stop(.stoppedByPerson)
        #expect(e.ingest(fix(6), now: t0.addingTimeInterval(6)) == .notRecording)
        #expect(e.status.queued == 5 && e.mayStillSend)
        e.setOnline(true, now: t0.addingTimeInterval(7))
        let b = e.nextBatch(now: t0.addingTimeInterval(7))
        #expect(b?.samples.count == 5)
        e.handle(.accepted(accepted: 5, duplicates: 0), now: t0.addingTimeInterval(7))
        #expect(e.status.sent == 5 && e.status.queued == 0 && e.status.discarded == 0)
        #expect(RecordingText.band(e.status).title == "You stopped sharing")
    }

    @Test func finishingDiscardsTheRestAndCountsIt() {
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        record(&e, 0, 4)
        e.finish()
        #expect(e.status.phase == .stopped(.stoppedByPerson))
        #expect(e.status.queued == 0 && e.status.discarded == 4)
        #expect(e.nextBatch(now: t0.addingTimeInterval(9)) == nil)
    }

    @Test func aRealPhoneNeverRecordsIntoASyntheticSessionAndTheSimulatorOnlyDoes() {
        var phone = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: expiry, synthetic: true)
        #expect(!phone.canRecordHere)
        let phoneStarted = phone.start(now: t0)
        #expect(!phoneStarted && phone.status.phase == .ready)

        var c = RecordingEngine.Config()
        c.simulatorBuild = true
        var simReal = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: expiry, synthetic: false, config: c)
        let simRealStarted = simReal.start(now: t0)
        #expect(!simRealStarted)

        var sim = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: expiry, synthetic: true, config: c)
        let simStarted = sim.start(now: t0)
        #expect(simStarted)
        #expect(sim.ingest(fix(0, simulated: true), now: t0) == .recorded(seq: 0))
        #expect(sim.nextBatch(now: t0.addingTimeInterval(3))?.samples.first?.synthetic == true)
    }

    @Test func liveActivityContentIsSmallAndCarriesNoMeasurements() throws {
        var e = engine()
        _ = e.start(now: t0)
        e.setBattery(0.5)
        e.ingest(fix(0), now: t0)
        let content = RecordingActivityContent(status: e.status)
        #expect(content.title == "Recording" && !content.stopped)
        #expect(content.encodedSize < 4096)
        let json = String(decoding: try JSONEncoder().encode(content), as: UTF8.self)
        for word in ["lat", "lon", "hr", "battery", "21.26"] { #expect(!json.contains(word)) }
    }
}

/// The actor with a client and a fake server, as the app drives it.
@Suite struct RecordingSessionTests {
    final class Server: HTTPTransport, @unchecked Sendable {
        var answers: [(Int, String)]
        var bodies: [TelemetryBatch] = []
        var auth: [String] = []
        init(_ answers: [(Int, String)]) { self.answers = answers }
        func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
            if let b = request.httpBody, let batch = try? JSONDecoder().decode(TelemetryBatch.self, from: b) { bodies.append(batch) }
            auth.append(request.value(forHTTPHeaderField: "Authorization") ?? "")
            guard !answers.isEmpty else { throw URLError(.notConnectedToInternet) }
            let (s, body) = answers.removeFirst()
            return (s, Data(body.utf8))
        }
    }

    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func session(_ server: Server) -> RecordingSession {
        let client = KineticsClient(server: ServerAddress(URL(string: "https://kinetics.school.example")!)!, transport: server)
        let engine = RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: t0.addingTimeInterval(3600))
        return RecordingSession(engine: engine, client: client, credential: "kd_test")
    }

    func fix(_ s: Double) -> LocationFix {
        LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4)
    }

    @Test func sendsWithTheCredentialAndStopsWhenTheSessionEnds() async {
        let server = Server([(202, #"{"accepted":3,"duplicates":0}"#), (409, #"{"error":"session_ended"}"#)])
        let s = session(server)
        let started = await s.start(now: t0)
        #expect(started)
        for i in 0..<3 { await s.fix(fix(Double(i)), now: t0.addingTimeInterval(Double(i))) }
        let t3 = t0.addingTimeInterval(3)
        #expect(await s.pump(now: { t3 }) == 1)
        #expect(await s.status.sent == 3)
        #expect(server.auth == ["Bearer kd_test"])
        #expect(server.bodies.first?.samples.map(\.seq) == [0, 1, 2])
        await s.fix(fix(4), now: t0.addingTimeInterval(4))
        let t6 = t0.addingTimeInterval(6)
        await s.pump(now: { t6 })
        #expect(await s.status.phase == .stopped(.sessionEnded))
        #expect(await s.status.discarded == 1)
        #expect(await s.fix(fix(7), now: t0.addingTimeInterval(7)) == .notRecording)
    }

    @Test func aNetworkFailureKeepsTheSamplesForTheNextTry() async {
        let server = Server([]) // every request fails: no connection
        let s = session(server)
        _ = await s.start(now: t0)
        await s.fix(fix(0), now: t0)
        let t2 = t0.addingTimeInterval(2)
        #expect(await s.pump(now: { t2 }) == 1)
        #expect(await s.status.queued == 1)
        #expect(await s.status.holding)
    }
}

/// A `DurableStateStore` that keeps what was written, and fails while `failing` is set.
final class FakeStateStore: DurableStateStore, @unchecked Sendable {
    private let lock = NSLock()
    private var _saved: DurableRecordingState?
    private var _failing = false
    private var _writes = 0
    struct Unavailable: Error {}
    init(_ saved: DurableRecordingState? = nil) { _saved = saved }
    var saved: DurableRecordingState? { lock.withLock { _saved } }
    var writes: Int { lock.withLock { _writes } }
    var failing: Bool {
        get { lock.withLock { _failing } }
        set { lock.withLock { _failing = newValue } }
    }
    func save(_ state: DurableRecordingState) throws {
        try lock.withLock {
            if _failing { throw Unavailable() }
            _saved = state
            _writes += 1
        }
    }
}

/// A server whose answers are scripted per request, including the session check.
final class ScriptedServer: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [(Int, String)]
    private var _paths: [String] = []
    private var _seqs: [[Int]] = []
    init(_ answers: [(Int, String)]) { self.answers = answers }
    var paths: [String] { lock.withLock { _paths } }
    var seqs: [[Int]] { lock.withLock { _seqs } }
    func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        try lock.withLock {
            _paths.append(request.url?.path ?? "")
            if let b = request.httpBody, let batch = try? JSONDecoder().decode(TelemetryBatch.self, from: b) {
                _seqs.append(batch.samples.map(\.seq))
            }
            guard !answers.isEmpty else { throw URLError(.notConnectedToInternet) }
            let (s, body) = answers.removeFirst()
            return (s, Data(body.utf8))
        }
    }
}

/// A server that does not answer until told to (a slow final upload).
final class SuspendedServer: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var waiting: [CheckedContinuation<(status: Int, body: Data), Error>] = []
    private var _requests = 0
    var requests: Int { lock.withLock { _requests } }
    func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        try await withCheckedThrowingContinuation { c in
            lock.withLock { waiting.append(c); _requests += 1 }
        }
    }
    func answer(_ status: Int, _ body: String) {
        let c = lock.withLock { waiting.isEmpty ? nil : waiting.removeFirst() }
        c?.resume(returning: (status, Data(body.utf8)))
    }
    /// Waits (briefly, really) until `n` requests are waiting.
    func waitForRequests(_ n: Int) async {
        for _ in 0..<2000 where requests < n { try? await Task.sleep(nanoseconds: 1_000_000) }
    }
}

/// Audit remediation P08-R01: sending after a stop (#202), stopping without waiting for the network (#203),
/// learning of a remote end without a reading (#204), the durable recording state (#170) and sequence
/// reservation (#206).
@Suite struct RecordingRemediationTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    var expiry: Date { t0.addingTimeInterval(3600) }

    func client(_ t: HTTPTransport) -> KineticsClient {
        KineticsClient(server: ServerAddress(URL(string: "https://kinetics.school.example")!)!, transport: t)
    }

    func engine() -> RecordingEngine {
        RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry)
    }

    func fix(_ s: Double) -> LocationFix {
        LocationFix(timestamp: t0.addingTimeInterval(s), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 4)
    }

    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }

    // MARK: #202

    @Test(arguments: [StopReason.stoppedByPerson, .permissionWithdrawn])
    func aPermanentRefusalAfterALocalStopEndsSendingAfterOneRequest(_ localStop: StopReason) async {
        for (status, body, ended) in [(409, #"{"error":"session_ended"}"#, StopReason.sessionEnded),
                                      (401, #"{"error":"invalid_credentials"}"#, .credentialRefused),
                                      (422, #"{"error":"synthetic_mismatch"}"#, .rejectedByServer)] {
            let server = ScriptedServer([(status, body)])
            let s = RecordingSession(engine: engine(), client: client(server), credential: "kd_test")
            _ = await s.start(now: t0)
            await s.fix(fix(0.5), now: at(0.5))
            await s.stop(localStop)
            let t = at(1)
            #expect(await s.pump(now: { t }) == 1)
            for i in 2..<5 { let ti = at(Double(i)); await s.tick(now: ti); #expect(await s.pump(now: { ti }) == 0) }
            let st = await s.status
            #expect(server.paths.count == 1)
            #expect(st.phase == .stopped(localStop)) // the first reason is still the one shown
            #expect(st.uploadEnded == ended)
            #expect(st.recorded == 1 && st.sent == 0 && st.discarded == 1 && st.queued == 0)
            let mayStillSend = await s.engine.mayStillSend
            #expect(!mayStillSend)
        }
    }

    @Test func anExpiredCredentialNeverStartsAnotherUploadDuringAStoppedDrain() async {
        let server = ScriptedServer([(202, #"{"accepted":1,"duplicates":0}"#)])
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd_test")
        _ = await s.start(now: t0)
        await s.setOnline(false, now: at(0))
        await s.fix(fix(0.5), now: at(0.5))
        await s.stop(.stoppedByPerson)
        await s.setOnline(true, now: expiry)
        let e = expiry
        #expect(await s.pump(now: { e }) == 0) // without a tick first
        let st = await s.status
        #expect(server.paths.isEmpty)
        #expect(st.phase == .stopped(.stoppedByPerson) && st.uploadEnded == .credentialExpired)
        #expect(st.recorded == 1 && st.sent == 0 && st.discarded == 1 && st.queued == 0)
    }

    @Test func aStoppedDrainSucceedsAndTransientFailuresRetryWithExactCounts() async {
        let server = ScriptedServer([(503, ""), (202, #"{"accepted":2,"duplicates":0}"#)])
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd_test")
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        await s.fix(fix(1.5), now: at(1.5))
        await s.stop(.stoppedByPerson)
        let t2 = at(2)
        #expect(await s.pump(now: { t2 }) == 1) // 503: kept
        do { let st = await s.status; #expect(st.queued == 2 && st.holding && st.uploadEnded == nil) }
        #expect(await s.pump(now: { t2 }) == 0) // backing off
        let t5 = at(5)
        #expect(await s.pump(now: { t5 }) == 1)
        let st = await s.status
        #expect(st.recorded == 2 && st.sent == 2 && st.discarded == 0 && st.queued == 0)
        #expect(await s.pump(now: { t5 }) == 0)
        #expect(server.paths.count == 2)
    }

    // MARK: #203

    @Test func aSlowFinalUploadDoesNotDelayAManualStop() async {
        let server = SuspendedServer()
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd_test")
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        let t3 = at(3)
        let pump = Task { await s.pump(now: { t3 }) }
        await server.waitForRequests(1)
        #expect(server.requests == 1) // the batch is on its way and the server is not answering
        await s.stop(.stoppedByPerson) // returns while the request is still waiting
        let st = await s.status
        let recordingNow = await s.engine.isRecording
        #expect(st.phase == .stopped(.stoppedByPerson) && !recordingNow)
        #expect(st.queued == 1) // the pending count is kept while it uploads
        #expect(await s.fix(fix(4), now: at(4)) == .notRecording)
        server.answer(202, #"{"accepted":1,"duplicates":0}"#)
        _ = await pump.value
        let done = await s.status
        #expect(done.sent == 1 && done.queued == 0 && done.discarded == 0)
    }

    @Test func expiryDuringASlowUploadStopsAtOnceAndTheAnswerStillCounts() async {
        let server = SuspendedServer()
        var c = RecordingEngine.Config()
        c.maxPerBatch = 1
        let s = RecordingSession(engine: RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: at(60), config: c),
                                 client: client(server), credential: "kd_test")
        _ = await s.start(now: t0)
        await s.fix(fix(0.5), now: at(0.5))
        await s.fix(fix(1.5), now: at(1.5))
        let t3 = at(3)
        let pump = Task { await s.pump(now: { t3 }) }
        await server.waitForRequests(1)
        await s.tick(now: at(60)) // the fake clock reaches the expiry while the first batch waits
        let st = await s.status
        #expect(st.phase == .stopped(.credentialExpired) && st.uploadEnded == .credentialExpired)
        #expect(st.queued == 1 && st.discarded == 1) // the one on its way waits for its answer; the other is dropped
        server.answer(202, #"{"accepted":1,"duplicates":0}"#)
        #expect(await pump.value == 1) // and no further request
        let done = await s.status
        #expect(done.recorded == 2 && done.sent == 1 && done.discarded == 1 && done.queued == 0)
    }

    // MARK: #204

    @Test func aStationaryPhoneLearnsOfTheEndWithinTheCheckInterval() async {
        for (status, body, reason) in [(409, #"{"error":"session_ended"}"#, StopReason.sessionEnded),
                                       (404, #"{"error":"device_not_registered"}"#, .sessionEnded),
                                       (401, #"{"error":"invalid_credentials"}"#, .credentialRefused)] {
            let server = ScriptedServer([(200, #"{"state":"active"}"#), (status, body)])
            let s = RecordingSession(engine: engine(), client: client(server), credential: "kd_test")
            _ = await s.start(now: t0)
            // No fix at all (indoors, or standing still): nothing to send.
            for i in [1.0, 10, 29.9] { let t = at(i); await s.tick(now: t); #expect(await s.pump(now: { t }) == 0) }
            let t30 = at(30)
            #expect(await s.pump(now: { t30 }) == 1) // active
            #expect(await s.status.phase == .waitingForGPS)
            let t59 = at(59.9)
            #expect(await s.pump(now: { t59 }) == 0)
            let t60 = at(60)
            #expect(await s.pump(now: { t60 }) == 1) // the coach ended the session or removed the phone
            #expect(await s.status.phase == .stopped(reason))
            #expect(await s.fix(fix(61), now: at(61)) == .notRecording)
            #expect(server.paths == ["/v1/device/session", "/v1/device/session"])
        }
    }

    @Test func noCheckWhileOfflineOrWhileReadingsAnswerTheSameQuestion() async {
        let server = ScriptedServer([(202, #"{"accepted":1,"duplicates":0}"#)])
        let s = RecordingSession(engine: engine(), client: client(server), credential: "kd_test")
        _ = await s.start(now: t0)
        await s.setOnline(false, now: t0)
        let t40 = at(40)
        #expect(await s.pump(now: { t40 }) == 0) // offline: the local expiry still applies (documented limit)
        await s.setOnline(true, now: at(41))
        await s.fix(fix(41), now: at(41))
        let t43 = at(43)
        #expect(await s.pump(now: { t43 }) == 1)
        #expect(server.paths == ["/v1/telemetry"]) // the accepted batch was the answer
        let t72 = at(72)
        #expect(await s.pump(now: { t72 }) == 0) // 30 s after that answer, not before
    }

    @Test(arguments: [(409, #"{"error":"session_ended"}"#), (401, #"{"error":"invalid_credentials"}"#), (200, #"{"state":"active"}"#)])
    func aRestoredJoinChecksTheSessionAtOnce(_ answer: (Int, String)) async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-r204-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FakeStateStore()
        let first = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd_test",
                                     journal: RecordingJournal(directory: dir), store: store)
        _ = await first.start(now: t0)
        // The app is ended with nothing waiting; the next launch, an hour of no GPS later:
        let server = ScriptedServer([answer])
        let (second, _) = try #require(try RecordingSession.restore(
            from: RecordingJournal(directory: dir), client: client(server), credential: "kd_test",
            durable: store.saved, store: store, now: at(100)))
        #expect(await second.engine.isRecording)
        let t = at(100)
        #expect(await second.pump(now: { t }) == 1)
        let phase = await second.status.phase
        switch answer.0 {
        case 409: #expect(phase == .stopped(.sessionEnded)); #expect(store.saved?.recording == .stopped(.sessionEnded))
        case 401: #expect(phase == .stopped(.credentialRefused))
        default: #expect(phase == .waitingForGPS)
        }
    }

    @Test func anEndWithReadingsWaitingStillUploadsWhatCameBefore() async {
        var e = engine()
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        e.ingest(fix(1), now: at(1))
        e.setOnline(true, now: at(40))
        // The check is not used while readings wait; but if it answers "ended" (it was in flight), they still go.
        let dueWithReadings = e.sessionCheckDue(now: at(40))
        #expect(!dueWithReadings)
        var stationary = engine()
        _ = stationary.start(now: t0)
        let due = stationary.sessionCheckDue(now: at(30))
        #expect(due)
        stationary.handleSessionCheck(.stop(.sessionEnded), now: at(30))
        #expect(stationary.status.phase == .stopped(.sessionEnded) && !stationary.mayStillSend)
    }

    // MARK: #170

    @Test func theDurableStateDistinguishesInterruptionStopAndAFailedWrite() async throws {
        func run(stop: StopReason?, failJournal: Bool = false, failStore: Bool = false) async throws -> RecordingEngine {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("kinetics-r170-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: dir) }
            let store = FakeStateStore()
            let journal = RecordingJournal(directory: dir)
            let s = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd_test",
                                     journal: journal, store: store)
            let started = await s.start(now: t0)
            #expect(started && store.saved?.recording == .active(since: t0))
            await s.fix(fix(1), now: at(1))
            if let stop {
                if failJournal { journal.beforeWrite = { _ in throw FakeStateStore.Unavailable() } }
                store.failing = failStore
                await s.stop(stop)
                #expect(await !s.engine.isRecording) // stopped at once, whatever the storage did
                if failJournal { #expect(await s.storageProblem != nil) }
                if failStore { #expect(await s.stateProblem != nil) }
            }
            // The app is ended here; the next launch:
            let (restored, _) = try #require(try RecordingSession.restore(
                from: RecordingJournal(directory: dir), client: client(ScriptedServer([])), credential: "kd_test",
                durable: store.saved, store: store, now: at(30)))
            return await restored.engine
        }
        // Interrupted while active: it continues by itself.
        #expect(try await run(stop: nil).isRecording)
        // A completed Stop: never again with this enrollment, whatever the callbacks.
        var stopped = try await run(stop: .stoppedByPerson)
        #expect(!stopped.isRecording && stopped.status.phase == .stopped(.stoppedByPerson))
        let late = stopped.ingest(fix(31), now: at(31))
        #expect(late == .notRecording)
        let again = stopped.start(now: at(32))
        #expect(!again)
        // An incomplete write of the Stop (the journal kept the older, active snapshot): no restart.
        let journalFailed = try await run(stop: .stoppedByPerson, failJournal: true)
        #expect(!journalFailed.isRecording && journalFailed.status.phase == .stopped(.stoppedByPerson))
        // The durable write of the Stop failed instead: the journal's Stop still holds.
        let storeFailed = try await run(stop: .permissionWithdrawn, failStore: true)
        #expect(!storeFailed.isRecording && storeFailed.status.phase == .stopped(.permissionWithdrawn))
    }

    @Test func startIsRefusedWhenItsStateCannotBeSavedAndAFreshEnrollmentStillStarts() async {
        let store = FakeStateStore()
        store.failing = true
        let s = RecordingSession(engine: engine(), client: client(ScriptedServer([])), credential: "kd_test", store: store)
        let started = await s.start(now: t0)
        let problem = await s.stateProblem
        #expect(!started && problem != nil)
        let phase = await s.status.phase
        let recording = await s.engine.isRecording
        #expect(phase == .ready && !recording)
        // A new enrollment (its own state) starts normally.
        let fresh = RecordingSession(engine: RecordingEngine(sessionId: "s1", deviceId: "d2", credentialExpiry: expiry),
                                     client: client(ScriptedServer([])), credential: "kd_other", store: FakeStateStore())
        let freshStarted = await fresh.start(now: t0)
        #expect(freshStarted)
    }

    // MARK: #206

    @Test func noSequenceNumberIsReusedAfterAFailedUpdateAndARestart() async {
        let store = FakeStateStore()
        let server = ScriptedServer((0..<5).map { _ in (202, #"{"accepted":1,"duplicates":0}"#) })
        var c = RecordingEngine.Config()
        c.maxPerBatch = 1
        c.minSampleInterval = 0
        let s = RecordingSession(engine: RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry, config: c),
                                 client: client(server), credential: "kd_test", store: store, reservationBlock: 3)
        _ = await s.start(now: t0)
        #expect(store.saved?.reservedSeq == 3) // the initial save succeeded
        store.failing = true // every later update fails
        for i in 0..<5 { await s.fix(fix(Double(i) + 0.5), now: at(Double(i) + 0.5)) }
        let t9 = at(9)
        await s.pump(now: { t9 })
        // Only numbers covered by the saved reservation were transmitted; the rest wait on the phone.
        #expect(server.seqs == [[0], [1], [2]])
        let st = await s.status
        #expect(st.queued == 2 && st.sent == 3)
        #expect(await s.stateProblem?.contains("sequence") == true)
        // A crash now, before anything else is written. The next start uses the durable reservation.
        let restarted = RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry,
                                        startingSeq: store.saved?.reservedSeq ?? 0, config: c)
        var r = restarted
        _ = r.start(now: at(20))
        let next = r.ingest(fix(20.5), now: at(20.5))
        #expect(next == .recorded(seq: 3))
        #expect(server.seqs.flatMap { $0 }.max()! < 3)
    }

    @Test func aDelayedReservationCatchesUpBeforeSending() async {
        let store = FakeStateStore()
        let server = ScriptedServer([(202, #"{"accepted":4,"duplicates":0}"#)])
        var c = RecordingEngine.Config()
        c.minSampleInterval = 0
        let s = RecordingSession(engine: RecordingEngine(sessionId: "s1", deviceId: "d1", credentialExpiry: expiry, config: c),
                                 client: client(server), credential: "kd_test", store: store, reservationBlock: 2)
        _ = await s.start(now: t0)
        for i in 0..<4 { await s.fix(fix(Double(i) + 0.5), now: at(Double(i) + 0.5)) }
        let writesBefore = store.writes
        let t5 = at(5)
        await s.pump(now: { t5 })
        // One write raised the reservation past every number in the batch before it was sent; not one per reading.
        #expect(store.writes == writesBefore + 1)
        #expect(store.saved!.reservedSeq > 3)
        #expect(server.seqs == [[0, 1, 2, 3]])
    }
}
