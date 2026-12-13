import ActivityKit
import SwiftUI
import WidgetKit
import KineticsCore

@main
struct KineticsWidgets: WidgetBundle {
    var body: some Widget {
        RecordingLiveActivity()
    }
}

/// The Lock Screen and Dynamic Island while recording (D-046 §7): the state in words with a glyph, the time
/// since Start and whether readings are waiting. No position, heart rate or name.
struct RecordingLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RecordingActivityAttributes.self) { context in
            LockScreenView(attributes: context.attributes, state: context.state, stale: context.isStale)
                .activityBackgroundTint(context.state.tone == "warn" ? Color(red: 0.99, green: 0.83, blue: 0.30) : Color.black.opacity(0.6))
                .activitySystemActionForegroundColor(.primary)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(glyph(context.state) + " " + context.state.title).font(.headline)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ElapsedText(state: context.state).font(.headline)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(detail(context.state, stale: context.isStale)).font(.subheadline)
                }
            } compactLeading: {
                Text(glyph(context.state)).bold()
            } compactTrailing: {
                ElapsedText(state: context.state).frame(maxWidth: 52)
            } minimal: {
                Text(glyph(context.state)).bold()
            }
        }
    }
}

private func glyph(_ s: RecordingActivityContent) -> String {
    s.stopped ? "■" : s.tone == "warn" ? "!" : "●"
}

private func detail(_ s: RecordingActivityContent, stale: Bool) -> String {
    if stale { return "Not updated recently. Open Kinetics to check." }
    if s.queued > 0 { return "\(s.queued) readings on phone · will upload" }
    if s.title == "Waiting for GPS" { return "Nothing recorded until GPS is back" }
    return s.stopped ? "Tracking is off" : "All readings sent"
}

private struct ElapsedText: View {
    let state: RecordingActivityContent
    var body: some View {
        if let start = state.startedAt, !state.stopped {
            Text(timerInterval: start...Date.distantFuture, countsDown: false).monospacedDigit()
        } else {
            Text("—")
        }
    }
}

private struct LockScreenView: View {
    let attributes: RecordingActivityAttributes
    let state: RecordingActivityContent
    let stale: Bool

    var body: some View {
        let warn = state.tone == "warn"
        VStack(alignment: .leading, spacing: 6) {
            Text("KINETICS · \(attributes.organization)\(attributes.synthetic ? " · SYNTHETIC" : "")")
                .font(.caption.weight(.semibold))
            HStack(alignment: .lastTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(glyph(state) + " " + state.title).font(.title3.weight(.heavy))
                    Text(detail(state, stale: stale)).font(.subheadline.weight(.semibold))
                }
                Spacer()
                ElapsedText(state: state).font(.system(size: 34, weight: .bold))
            }
        }
        .padding(16)
        .foregroundStyle(warn ? Color(red: 0.04, green: 0.05, blue: 0.07) : .white)
    }
}
