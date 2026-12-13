import HealthKit
import os
import SwiftUI
import WatchKit

let log = Logger(subsystem: "org.cyclebyte.kinetics.watch", category: "workout")

/// The Kinetics Apple Watch app (P08-M07, D-051): one screen that measures heart rate during a workout and sends it
/// to Kinetics on the paired iPhone while the athlete records a session. It stores nothing of its own.
@main
struct KineticsWatchApp: App {
    @WKApplicationDelegateAdaptor private var delegate: WatchAppDelegate

    var body: some Scene {
        WindowGroup {
            WorkoutView().environment(WorkoutManager.shared)
        }
    }
}

final class WatchAppDelegate: NSObject, WKApplicationDelegate {
    /// The iPhone app asked HealthKit to start a workout here (`startWatchApp`).
    func handle(_ workoutConfiguration: HKWorkoutConfiguration) {
        log.notice("asked by the iPhone to start")
        WorkoutManager.shared.start(workoutConfiguration)
    }
}
