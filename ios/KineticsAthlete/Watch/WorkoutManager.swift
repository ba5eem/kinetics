import Foundation
import HealthKit
import Observation
import KineticsCore

/// The watch workout (P08-M07, D-051). The rules are `WatchWorkout` in KineticsCore; this runs the HealthKit
/// workout session and live builder, mirrors the session to the iPhone and sends each new heart-rate value to it.
///
/// Not verified on a device: no Apple Watch has been used. Workout mirroring does not run in the Simulator.
@Observable
final class WorkoutManager: NSObject {
    static let shared = WorkoutManager()

    private(set) var workout = WatchWorkout()
    private(set) var problem: String?
    private let store = HKHealthStore()
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var timer: Timer?

    #if targetEnvironment(simulator)
    static let simulator = true
    #else
    static let simulator = false
    #endif

    var link: String { WatchText.watchLink(workout) }
    var status: String { running ? WatchText.watchStatus(workout) : problem ?? WatchText.watchStatus(workout) }
    /// A problem shown beside a running workout (for example, the iPhone could not be reached).
    var note: String? { running ? problem : nil }
    var running: Bool {
        if case .running = workout.phase { return true }
        return false
    }

    /// Starts a workout (asked by the iPhone, or by the athlete on the watch; the iPhone stops one that is not
    /// for a session).
    func start(_ configuration: HKWorkoutConfiguration? = nil) {
        guard session == nil else { return }
        problem = nil
        let configuration = configuration ?? {
            let c = HKWorkoutConfiguration()
            c.activityType = .americanFootball
            c.locationType = .outdoor
            return c
        }()
        let store = self.store
        Task {
            do {
                try await store.requestAuthorization(toShare: [HKObjectType.workoutType()],
                                                     read: [HKQuantityType(.heartRate)])
                let session = try HKWorkoutSession(healthStore: store, configuration: configuration)
                let builder = session.associatedWorkoutBuilder()
                builder.dataSource = HKLiveWorkoutDataSource(healthStore: store, workoutConfiguration: configuration)
                session.delegate = self
                builder.delegate = self
                self.session = session
                self.builder = builder
                workout = WatchWorkout()
                let now = Date()
                session.startActivity(with: now)
                try await builder.beginCollection(at: now)
                perform(workout.started(now: now, simulated: Self.simulator))
                log.notice("workout started")
                do { try await session.startMirroringToCompanionDevice() } catch {
                    // The Simulator cannot mirror (Apple); on a watch this means the iPhone could not be reached.
                    log.error("mirroring failed: \(error.localizedDescription)")
                    problem = "Could not reach your iPhone"
                }
                timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        self.perform(self.workout.tick(now: Date()))
                    }
                }
            } catch {
                log.error("workout could not start: \(error.localizedDescription)")
                problem = "Could not start: \(error.localizedDescription)"
                cleanUp()
            }
        }
    }

    func stop() { perform(workout.athleteStopped()) }

    private func perform(_ actions: [WatchWorkout.Action]) {
        for a in actions {
            switch a {
            case let .send(message): send(message)
            case let .end(reason): end(reason)
            }
        }
    }

    private func send(_ message: WatchMessage) {
        guard let session else { return }
        let data = message.encoded()
        Task {
            do {
                try await session.sendToRemoteWorkoutSession(data: data)
                workout.sendResult(ok: true)
            } catch {
                workout.sendResult(ok: false)
                log.error("send failed: \(error.localizedDescription)")
            }
        }
    }

    /// Ends the workout: tells the iPhone why, then ends the session. The finished workout is saved to the
    /// athlete's own Health app, as Apple asks of workout apps; Kinetics does not read it back.
    private func end(_ reason: WatchWorkout.EndReason) {
        let last = workout.ended(reason)
        guard let session, let builder else { return }
        timer?.invalidate()
        Task {
            // Tell the iPhone first, then end: a message sent after the end would be lost.
            for case let .send(message) in last {
                try? await session.sendToRemoteWorkoutSession(data: message.encoded())
            }
            session.stopActivity(with: Date())
            session.end()
            do {
                try await builder.endCollection(at: Date())
                _ = try await builder.finishWorkout()
            } catch {
                log.error("finishing failed: \(error.localizedDescription)")
            }
            cleanUp()
        }
        log.notice("workout ended (\(reason.rawValue))")
    }

    private func cleanUp() {
        timer?.invalidate()
        timer = nil
        session = nil
        builder = nil
    }

    fileprivate func collected(bpm: Double, at: Date) { perform(workout.heartRate(bpm: bpm, at: at)) }
    fileprivate func received(_ data: [Data]) { for d in data { perform(workout.received(d)) } }
    fileprivate func sessionEnded(failed: Bool) {
        perform(workout.ended(failed ? .error : .unknown))
        cleanUp()
    }
}

extension WorkoutManager: HKWorkoutSessionDelegate {
    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState,
                                    from fromState: HKWorkoutSessionState, date: Date) {
        guard toState == .ended else { return }
        Task { @MainActor in
            // Ended by `end(_:)` (already recorded) or by the system.
            if case .running = self.workout.phase { self.sessionEnded(failed: false) }
        }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: any Error) {
        let message = error.localizedDescription
        Task { @MainActor in
            log.error("workout failed: \(message)")
            self.sessionEnded(failed: true)
        }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession,
                                    didReceiveDataFromRemoteWorkoutSession data: [Data]) {
        Task { @MainActor in self.received(data) }
    }
}

extension WorkoutManager: HKLiveWorkoutBuilderDelegate {
    nonisolated func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf collectedTypes: Set<HKSampleType>) {
        let heartRate = HKQuantityType(.heartRate)
        guard collectedTypes.contains(heartRate), let stats = workoutBuilder.statistics(for: heartRate),
              let quantity = stats.mostRecentQuantity() else { return }
        let bpm = quantity.doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
        let at = stats.mostRecentQuantityDateInterval()?.end ?? Date()
        Task { @MainActor in self.collected(bpm: bpm, at: at) }
    }

    nonisolated func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}
}
