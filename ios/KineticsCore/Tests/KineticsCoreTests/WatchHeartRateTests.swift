import Foundation
import Testing
@testable import KineticsCore

/// P08-M07 (D-051): Apple Watch heart rate — the messages, the watch's workout rules and the iPhone's.
@Suite struct WatchMessageTests {
    @Test func everyMessageSurvivesTheTrip() {
        let at = Date(timeIntervalSince1970: 1_797_000_000.25)
        for m: WatchMessage in [.heartRate(bpm: 142, at: at), .started(at: at, simulated: true), .ended(.athlete), .stop] {
            #expect(WatchMessage.decode(m.encoded()) == m)
        }
        #expect(WatchMessage.heartRate(bpm: 142, at: at).encoded().count < 100)
    }

    @Test func unknownOrDamagedMessagesAreIgnored() {
        #expect(WatchMessage.decode(Data()) == nil)
        #expect(WatchMessage.decode(Data("not json".utf8)) == nil)
        #expect(WatchMessage.decode(Data(#"{"v":2,"t":"stop"}"#.utf8)) == nil)
        #expect(WatchMessage.decode(Data(#"{"v":1,"t":"party"}"#.utf8)) == nil)
        #expect(WatchMessage.decode(Data(#"{"v":1,"t":"hr","at":5}"#.utf8)) == nil)
        #expect(WatchMessage.decode(Data(#"{"v":1,"t":"ended","why":"aliens"}"#.utf8)) == .ended(.unknown))
        #expect(WatchMessage.decode(Data(repeating: 0x20, count: 2000)) == nil)
    }
}

@Suite struct WatchWorkoutTests {
    let t0 = Date(timeIntervalSince1970: 1_797_000_000)

    @Test func sendsOnlyNewUsableValuesWhileRunning() {
        var w = WatchWorkout()
        #expect(w.heartRate(bpm: 120, at: t0).isEmpty)
        #expect(w.started(now: t0, simulated: false) == [.send(.started(at: t0, simulated: false))])
        #expect(w.heartRate(bpm: 120, at: t0.addingTimeInterval(1)) == [.send(.heartRate(bpm: 120, at: t0.addingTimeInterval(1)))])
        #expect(w.heartRate(bpm: 121, at: t0.addingTimeInterval(1)).isEmpty) // not newer
        #expect(w.heartRate(bpm: 0, at: t0.addingTimeInterval(2)).isEmpty)
        #expect(w.heartRate(bpm: 300, at: t0.addingTimeInterval(3)).isEmpty)
        #expect(w.heartRate(bpm: .nan, at: t0.addingTimeInterval(4)).isEmpty)
        #expect(w.heartRate(bpm: 125, at: t0.addingTimeInterval(5)).count == 1)
        #expect(w.sent == 2 && w.lastBPM == 125)
        #expect(WatchText.watchStatus(w) == "125 bpm")
    }

    @Test func theWatchSaysWhetherValuesReachTheIPhone() {
        var w = WatchWorkout()
        #expect(WatchText.watchLink(w) == "Kinetics")
        _ = w.started(now: t0, simulated: true)
        #expect(WatchText.watchLink(w) == "Connecting to iPhone…")
        w.sendResult(ok: false)
        #expect(WatchText.watchLink(w) == "iPhone not reachable")
        w.sendResult(ok: true)
        #expect(WatchText.watchLink(w) == "Sending to iPhone")
        _ = w.ended(.athlete)
        #expect(WatchText.watchLink(w) == "Kinetics")
    }

    @Test func endsWhenThePhoneAsksTheAthleteStopsOrItRunsTooLong() {
        var w = WatchWorkout()
        _ = w.started(now: t0, simulated: false)
        #expect(w.received(Data("junk".utf8)).isEmpty)
        #expect(w.received(WatchMessage.ended(.phone).encoded()).isEmpty)
        #expect(w.received(WatchMessage.stop.encoded()) == [.end(.phone)])
        #expect(w.athleteStopped() == [.end(.athlete)])
        #expect(w.tick(now: t0.addingTimeInterval(3 * 3600)).isEmpty)
        #expect(w.tick(now: t0.addingTimeInterval(4 * 3600)) == [.end(.limit)])
        #expect(w.ended(.phone) == [.send(.ended(.phone))])
        #expect(w.ended(.athlete).isEmpty) // only once
        #expect(w.athleteStopped().isEmpty && w.received(WatchMessage.stop.encoded()).isEmpty)
        #expect(w.heartRate(bpm: 120, at: t0.addingTimeInterval(9)).isEmpty)
        #expect(WatchText.watchStatus(w) == "The session ended")
    }
}

@Suite struct WatchHeartRateTests {
    let t0 = Date(timeIntervalSince1970: 1_797_000_000)

    func live(simulated: Bool = false) -> WatchHeartRate {
        var w = WatchHeartRate(wanted: true, paused: false)
        _ = w.handle(.availability(.ready), now: t0)
        _ = w.handle(.mirrored, now: t0)
        _ = w.handle(.data(WatchMessage.started(at: t0, simulated: simulated).encoded()), now: t0)
        return w
    }

    @Test func startsTheWatchOnlyWhenChosenInASessionWithAUsableWatch() {
        var w = WatchHeartRate()
        #expect(w.use(now: t0).isEmpty)                      // outside a session
        #expect(w.handle(.availability(.noWatch), now: t0).isEmpty)
        #expect(w.resume(now: t0).isEmpty)                    // no watch
        #expect(WatchText.status(w, now: t0) == "No Apple Watch paired with this iPhone")
        #expect(w.handle(.availability(.appNotInstalled), now: t0).isEmpty)
        #expect(WatchText.status(w, now: t0) == "Install Kinetics on your Apple Watch")
        #expect(w.handle(.availability(.ready), now: t0) == [.launchWatchApp])
        #expect(w.phase == .starting(since: t0))
        #expect(WatchText.status(w, now: t0) == "Starting on your watch…")
        #expect(w.resume(now: t0).isEmpty)                    // already starting

        var notChosen = WatchHeartRate(paused: false)
        #expect(notChosen.handle(.availability(.ready), now: t0).isEmpty)
        #expect(WatchText.status(notChosen, now: t0) == "Not used")
    }

    @Test func aWatchThatNeverAnswersOrCannotStartIsAFailureWithARetry() {
        var w = WatchHeartRate(wanted: true, paused: false)
        _ = w.handle(.availability(.ready), now: t0)
        w.tick(now: t0.addingTimeInterval(44))
        #expect(w.phase == .starting(since: t0))
        w.tick(now: t0.addingTimeInterval(45))
        #expect(w.phase == .failed("The watch did not answer"))
        #expect(w.retry(now: t0.addingTimeInterval(50)) == [.launchWatchApp])
        _ = w.handle(.launchFailed("Kinetics is not installed on the watch"), now: t0.addingTimeInterval(51))
        #expect(WatchText.status(w, now: t0) == "Kinetics is not installed on the watch")
    }

    @Test func liveValuesAreUsedWhileFreshAndNeverAsZero() {
        var w = live()
        #expect(w.phase == .live && w.reading(now: t0) == nil)
        #expect(WatchText.status(w, now: t0) == "Waiting for a reading…")
        _ = w.handle(.data(WatchMessage.heartRate(bpm: 131, at: t0.addingTimeInterval(4)).encoded()), now: t0.addingTimeInterval(5))
        #expect(w.reading(now: t0.addingTimeInterval(5))! == (131, "watch.hk"))
        #expect(WatchText.status(w, now: t0.addingTimeInterval(5)) == "131 bpm")
        // An older value arriving late does not replace a newer one.
        _ = w.handle(.data(WatchMessage.heartRate(bpm: 99, at: t0.addingTimeInterval(2)).encoded()), now: t0.addingTimeInterval(6))
        #expect(w.reading(now: t0.addingTimeInterval(6))?.bpm == 131)
        // Stale after 12 s without a value.
        #expect(w.reading(now: t0.addingTimeInterval(17)) != nil)
        #expect(w.reading(now: t0.addingTimeInterval(18)) == nil)
        #expect(WatchText.status(w, now: t0.addingTimeInterval(18)) == "No reading for 13 s")
        // Out of range, timed too far ahead, or measured long before it arrived: not used.
        _ = w.handle(.data(WatchMessage.heartRate(bpm: 0, at: t0.addingTimeInterval(20)).encoded()), now: t0.addingTimeInterval(20))
        #expect(w.reading(now: t0.addingTimeInterval(20)) == nil)
        _ = w.handle(.data(WatchMessage.heartRate(bpm: 120, at: t0.addingTimeInterval(40)).encoded()), now: t0.addingTimeInterval(21))
        #expect(w.reading(now: t0.addingTimeInterval(21)) == nil)
        var delayed = live()
        _ = delayed.handle(.data(WatchMessage.heartRate(bpm: 120, at: t0).encoded()), now: t0.addingTimeInterval(30))
        #expect(delayed.reading(now: t0.addingTimeInterval(30)) == nil)
        // Damaged bytes are counted, not read.
        _ = w.handle(.data(Data("{}".utf8)), now: t0)
        #expect(w.malformed == 1)
    }

    @Test func simulatorValuesAreLabelledSynthetic() {
        var w = live(simulated: true)
        _ = w.handle(.data(WatchMessage.heartRate(bpm: 110, at: t0).encoded()), now: t0)
        #expect(w.reading(now: t0)?.source == "simulated.watch")
    }

    @Test func noWatchWorkoutOutsideASession() {
        var w = live()
        _ = w.handle(.data(WatchMessage.heartRate(bpm: 131, at: t0).encoded()), now: t0)
        #expect(w.pause() == [.send(.stop)])
        #expect(w.phase == .off && w.reading(now: t0) == nil)
        // A workout started on the watch while the phone is outside a session is stopped at once.
        var outside = WatchHeartRate(wanted: true, paused: true)
        _ = outside.handle(.availability(.ready), now: t0)
        #expect(outside.handle(.mirrored, now: t0) == [.send(.stop)])
        #expect(outside.phase == .off)
        // So is one when the athlete chose not to use the watch.
        var notWanted = WatchHeartRate(wanted: false, paused: false)
        #expect(notWanted.handle(.mirrored, now: t0) == [.send(.stop)])
        // And turning the watch off during a session stops it.
        var turnedOff = live()
        #expect(turnedOff.stopUsing() == [.send(.stop)])
        #expect(!turnedOff.wanted && WatchText.status(turnedOff, now: t0) == "Not used")
    }

    @Test func theWatchEndingIsShownAndNotRestartedByItself() {
        var w = live()
        _ = w.handle(.data(WatchMessage.ended(.athlete).encoded()), now: t0)
        #expect(w.phase == .ended(.athlete) && !w.linked)
        #expect(WatchText.status(w, now: t0) == "Stopped on the watch")
        #expect(w.resume(now: t0) == [.launchWatchApp]) // the next session starts it again
        var lost = live()
        _ = lost.handle(.mirrorEnded, now: t0)
        #expect(lost.phase == .ended(.unknown))
        #expect(lost.retry(now: t0) == [.launchWatchApp])
    }

    @Test func theStrapIsPreferredWhenBothHaveAValue() {
        let strap = (bpm: 150.0, source: "ble.hrs"), watch = (bpm: 148.0, source: "watch.hk")
        #expect(HeartRateSources.pick(strap: strap, watch: watch)?.source == "ble.hrs")
        #expect(HeartRateSources.pick(strap: nil, watch: watch)?.source == "watch.hk")
        #expect(HeartRateSources.pick(strap: nil, watch: nil) == nil)
    }
}
