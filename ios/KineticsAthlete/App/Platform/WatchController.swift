import Foundation
import HealthKit
import Observation
import WatchConnectivity
import KineticsCore

/// Apple Watch heart rate on the iPhone (P08-M07, D-051). The rules are `WatchHeartRate` in KineticsCore; this
/// carries its commands to HealthKit (start the watch app's workout, send to it over the mirrored workout) and
/// HealthKit's and WatchConnectivity's events back. WatchConnectivity is used only to learn whether a watch is
/// paired and the watch app installed; the data travels over HealthKit workout mirroring.
///
/// Not verified: workout mirroring does not run in the Simulator (Apple, docs/ios/watch-research.md), and no
/// iPhone or Apple Watch has been used, so this path has never carried a real value.
@Observable
final class WatchController: NSObject {
    private(set) var watch: WatchHeartRate
    private(set) var now = Date()
    private let store = HKHealthStore()
    private var mirrored: HKWorkoutSession?
    private var timer: Timer?

    static let wantedKey = "watch.wanted"

    override init() {
        watch = WatchHeartRate(wanted: UserDefaults.standard.bool(forKey: Self.wantedKey), paused: true)
        super.init()
        // Set at launch: HealthKit may launch this app in the background for a mirrored workout and expects the
        // handler at once (Apple: "assign this property as soon as your app launches").
        if HKHealthStore.isHealthDataAvailable() {
            store.workoutSessionMirroringStartHandler = { @Sendable [weak self] session in
                nonisolated(unsafe) let session = session
                Task { @MainActor in self?.mirroredStarted(session) }
            }
        } else {
            perform(watch.handle(.availability(.noHealthData), now: Date()))
        }
        if WCSession.isSupported() {
            WCSession.default.delegate = self
            WCSession.default.activate()
        } else if HKHealthStore.isHealthDataAvailable() {
            perform(watch.handle(.availability(.noWatch), now: Date()))
        }
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
    }

    var status: String { WatchText.status(watch, now: now) }
    var canUse: Bool { watch.availability == .ready }

    /// The heart rate for a sample taken now, or nil.
    func reading() -> (bpm: Double, source: String)? { watch.reading(now: Date()) }

    /// The heart rate for a position measured at `measuredAt`, or nil (#242).
    func reading(at measuredAt: Date) -> (bpm: Double, source: String)? { watch.reading(at: measuredAt, now: Date()) }

    func use() {
        UserDefaults.standard.set(true, forKey: Self.wantedKey)
        perform(watch.use(now: Date()))
    }

    func stopUsing() {
        UserDefaults.standard.set(false, forKey: Self.wantedKey)
        perform(watch.stopUsing())
    }

    func retry() { perform(watch.retry(now: Date())) }

    /// In a session (joined or recording): start the watch if chosen. Outside one: stop it.
    func inSession(_ yes: Bool) {
        perform(yes ? watch.resume(now: Date()) : watch.pause())
    }

    /// Events from HealthKit and WatchConnectivity (internal for the adapter tests).
    func handle(_ event: WatchHeartRate.Event) {
        let before = watch.phase
        perform(watch.handle(event, now: Date()))
        now = Date()
        if watch.phase != before { log.notice("watch \(String(describing: self.watch.phase))") }
    }

    private func tick() {
        now = Date()
        watch.tick(now: now)
    }

    private func perform(_ commands: [WatchHeartRate.Command]) {
        for c in commands {
            switch c {
            case .launchWatchApp: launch()
            case let .send(message):
                guard let session = mirrored else { continue }
                let data = message.encoded()
                Task {
                    do { try await session.sendToRemoteWorkoutSession(data: data) } catch {
                        log.error("watch send failed: \(error.localizedDescription)")
                    }
                }
            }
        }
    }

    /// Asks for HealthKit permission on this iPhone (the watch asks for its own), then asks HealthKit to start the
    /// watch app's workout.
    private func launch() {
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .americanFootball
        configuration.locationType = .outdoor
        let store = self.store
        Task {
            do {
                try await store.requestAuthorization(toShare: [HKObjectType.workoutType()],
                                                     read: [HKQuantityType(.heartRate)])
                try await store.startWatchApp(toHandle: configuration)
                log.notice("watch app asked to start")
            } catch {
                let message = error.localizedDescription
                log.error("watch start failed: \(message)")
                self.handle(.launchFailed(message))
            }
        }
    }

    private func mirroredStarted(_ session: HKWorkoutSession) {
        mirrored = session
        session.delegate = self
        handle(.mirrored)
    }

    fileprivate func watchState(paired: Bool, installed: Bool) {
        guard HKHealthStore.isHealthDataAvailable() else { return }
        handle(.availability(!paired ? .noWatch : !installed ? .appNotInstalled : .ready))
    }
}

extension WatchController: HKWorkoutSessionDelegate {
    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState,
                                    from fromState: HKWorkoutSessionState, date: Date) {
        guard toState == .ended || toState == .stopped else { return }
        Task { @MainActor in self.mirrorEnded() }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: any Error) {
        Task { @MainActor in self.mirrorEnded() }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession,
                                    didReceiveDataFromRemoteWorkoutSession data: [Data]) {
        Task { @MainActor in for d in data { self.handle(.data(d)) } }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession,
                                    didDisconnectFromRemoteDeviceWithError error: (any Error)?) {
        Task { @MainActor in self.mirrorEnded() }
    }

    @MainActor private func mirrorEnded() {
        mirrored = nil
        handle(.mirrorEnded)
    }
}

extension WatchController: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState,
                             error: (any Error)?) {
        let paired = session.isPaired, installed = session.isWatchAppInstalled
        Task { @MainActor in self.watchState(paired: paired, installed: installed) }
    }

    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        let paired = session.isPaired, installed = session.isWatchAppInstalled
        Task { @MainActor in self.watchState(paired: paired, installed: installed) }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
