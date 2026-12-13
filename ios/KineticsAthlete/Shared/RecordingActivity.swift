import ActivityKit
import KineticsCore

/// The Live Activity shown on the Lock Screen and in the Dynamic Island while this iPhone records (D-046 §7).
/// Fixed for the activity: the organization and session. Changing: `RecordingActivityContent` from KineticsCore,
/// which holds the state in words, the readings waiting and the start time, and never a position, a heart rate
/// or the athlete's name.
nonisolated struct RecordingActivityAttributes: ActivityAttributes {
    typealias ContentState = RecordingActivityContent
    var organization: String
    var sessionName: String
    var synthetic: Bool
}
