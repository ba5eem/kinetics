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
        #expect(RecordingText.detail(e.status) == "✓ Sent to your coach")
    }

    @Test func aContinuedRecordingNeverReusesASequenceNumber() {
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: expiry, startingSeq: 42)
        _ = e.start(now: t0)
        #expect(e.ingest(fix(0), now: t0) == .recorded(seq: 42))
        #expect(e.nextSequence == 43)
    }

    @Test func thinsToTheSamplingRateAndCountsRejections() {
        var e = engine()
        _ = e.start(now: t0)
        #expect(e.ingest(fix(0), now: t0) == .recorded(seq: 0))
        #expect(e.ingest(fix(0.4), now: t0) == .thinned)
        #expect(e.ingest(fix(1, simulated: true), now: t0) == .rejected(.simulatedBySoftware))
        #expect(e.ingest(fix(2, reduced: true), now: t0) == .rejected(.reducedAccuracy))
        #expect(e.ingest(fix(3, acc: -1), now: t0) == .rejected(.invalidCoordinate))
        #expect(e.ingest(fix(-5), now: t0) == .rejected(.notNewer))
        #expect(e.ingest(fix(4), now: t0) == .recorded(seq: 1)) // seq has no gaps for rejected fixes
        #expect(e.status.rejected == [.simulatedBySoftware: 1, .reducedAccuracy: 1, .invalidCoordinate: 1, .notNewer: 1])
        #expect(e.status.recorded == 2)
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
