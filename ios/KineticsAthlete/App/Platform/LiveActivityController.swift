@preconcurrency import ActivityKit
import Foundation
import KineticsCore

/// Starts, updates and ends the recording Live Activity. Updates only when the content changes (the timer on the
/// Lock Screen counts by itself from `startedAt`), and every update carries a stale date, so a Lock Screen that
/// stops hearing from the app says so instead of showing an old state as current.
final class LiveActivityController {
    private var activity: Activity<RecordingActivityAttributes>?
    private var last: RecordingActivityContent?

    /// Whether the Lock Screen shows the recording, in words for the status rows.
    private(set) var shown = "Not started"

    func start(_ attributes: RecordingActivityAttributes, _ content: RecordingActivityContent) {
        guard activity == nil else { return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            shown = "Off in Settings"
            return
        }
        do {
            activity = try Activity.request(
                attributes: attributes,
                content: ActivityContent(state: content, staleDate: RecordingActivityContent.staleDate(after: Date()))
            )
            shown = "Shown"
        } catch {
            shown = "Not available (\(error.localizedDescription))"
        }
        last = content
    }

    func update(_ content: RecordingActivityContent) {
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
        shown = "Ended"
        nonisolated(unsafe) let target = current
        Task { await target.end(ActivityContent(state: content, staleDate: nil), dismissalPolicy: ActivityUIDismissalPolicy.after(Date().addingTimeInterval(60))) }
    }

    private var lastUpdate = Date()
    /// Refresh before the stale date passes even if nothing changed.
    private var isAging: Bool { Date().timeIntervalSince(lastUpdate) > 60 }
}
