@preconcurrency import ActivityKit
import Foundation
import Observation
import KineticsCore

/// Starts, updates and ends the recording Live Activity. Updates only when the content changes (the timer on the
/// Lock Screen counts by itself from `startedAt`), and every update carries a stale date, so a Lock Screen that
/// stops hearing from the app says so instead of showing an old state as current.
///
/// What the app says about the Lock Screen follows ActivityKit's own state, read again on every update (about once a
/// second while recording), not a request that once succeeded (#215): an activity the person dismissed or the
/// system ended, stale content, or Live Activities turned off in Settings are all shown as such. Observable, so the
/// recording screen's row changes with it.
@Observable
final class LiveActivityController {
    @ObservationIgnored private var activity: Activity<RecordingActivityAttributes>?
    @ObservationIgnored private var last: RecordingActivityContent?
    @ObservationIgnored private var lastUpdate = Date()

    /// The Lock Screen indicator's state, for the status rows.
    private(set) var indicator: LockScreenIndicator = .notStarted

    /// Whether the Lock Screen shows the recording, in words.
    var shown: String { indicator.text }

    /// Live Activities allowed for Kinetics in Settings now.
    static var activitiesEnabled: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    func start(_ attributes: RecordingActivityAttributes, _ content: RecordingActivityContent) {
        guard activity == nil else { return }
        guard Self.activitiesEnabled else {
            indicator = .disabled
            return
        }
        do {
            activity = try Activity.request(
                attributes: attributes,
                content: ActivityContent(state: content, staleDate: RecordingActivityContent.staleDate(after: Date()))
            )
            indicator = .shown
        } catch {
            indicator = .unavailable(error.localizedDescription)
        }
        last = content
        lastUpdate = Date()
    }

    func update(_ content: RecordingActivityContent) {
        refreshState()
        guard let current = activity, content != last || isAging else { return }
        last = content
        lastUpdate = Date()
        // Activity is not marked Sendable. Only this one call uses the copy; this type never mutates the activity.
        nonisolated(unsafe) let target = current
        Task {
            await target.update(ActivityContent(state: content, staleDate: RecordingActivityContent.staleDate(after: Date())))
        }
    }

    func end(_ content: RecordingActivityContent) {
        guard let current = activity else { return }
        activity = nil
        indicator = .ended
        nonisolated(unsafe) let target = current
        Task { await target.end(ActivityContent(state: content, staleDate: nil), dismissalPolicy: ActivityUIDismissalPolicy.after(Date().addingTimeInterval(60))) }
    }

    /// Reads the activity's lifecycle and the Settings switch again (#215).
    private func refreshState() {
        if let current = activity {
            let now = Self.indicator(for: current.activityState)
            if now != indicator { indicator = now } // observers are told only of a change
            // Dismissed by the person or ended by the system: it no longer shows the recording, and is not updated.
            if indicator == .dismissed || indicator == .ended { activity = nil }
        } else if indicator == .disabled, Self.activitiesEnabled {
            indicator = .unavailable("allowed again in Settings; shown from the next recording")
        }
    }

    /// ActivityKit's state in the app's words (#215).
    static func indicator(for state: ActivityState) -> LockScreenIndicator {
        switch state {
        case .active: .shown
        case .stale: .stale
        case .dismissed: .dismissed
        case .ended: .ended
        default: .unavailable("a state this version does not know")
        }
    }

    private var isAging: Bool { Date().timeIntervalSince(lastUpdate) > 60 }
}
