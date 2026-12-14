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
///
/// Every presentation (Lock Screen, expanded, compact and minimal) renders the same `ActivityPresentation` from
/// KineticsCore (#215): stale content shows "?" and no ticking time, a stopped recording its frozen time, and the
/// detail comes from acknowledgments and the queue, never from network reachability (#211).
struct RecordingLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RecordingActivityAttributes.self) { context in
            let p = context.state.presentation(stale: context.isStale)
            LockScreenView(attributes: context.attributes, p: p)
                .activityBackgroundTint(p.tone == "warn" ? Color(red: 0.99, green: 0.83, blue: 0.30) : Color.black.opacity(0.6))
                .activitySystemActionForegroundColor(.primary)
        } dynamicIsland: { context in
            let p = context.state.presentation(stale: context.isStale)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(p.glyph + " " + p.title).font(.headline)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ElapsedText(p: p).font(.headline)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(p.detail).font(.subheadline)
                }
            } compactLeading: {
                Text(p.glyph).bold().accessibilityLabel(p.title)
            } compactTrailing: {
                ElapsedText(p: p).frame(maxWidth: 52)
            } minimal: {
                Text(p.glyph).bold().accessibilityLabel(p.title)
            }
        }
    }
}

/// Counts up only while current and recording; a stopped recording shows its frozen time; otherwise a dash.
private struct ElapsedText: View {
    let p: ActivityPresentation
    var body: some View {
        if let start = p.timerStart {
            Text(timerInterval: start...Date.distantFuture, countsDown: false).monospacedDigit()
        } else if let frozen = p.frozenElapsed {
            Text(clock(frozen)).monospacedDigit()
        } else {
            Text("—")
        }
    }

    private func clock(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }
}

private struct LockScreenView: View {
    let attributes: RecordingActivityAttributes
    let p: ActivityPresentation

    var body: some View {
        let warn = p.tone == "warn"
        VStack(alignment: .leading, spacing: 6) {
            Text("KINETICS · \(attributes.organization)\(attributes.synthetic ? " · SYNTHETIC" : "")")
                .font(.caption.weight(.semibold))
            HStack(alignment: .lastTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(p.glyph + " " + p.title).font(.title3.weight(.heavy))
                    Text(p.detail).font(.subheadline.weight(.semibold))
                }
                Spacer()
                ElapsedText(p: p).font(.system(size: 34, weight: .bold))
            }
        }
        .padding(16)
        .foregroundStyle(warn ? Color(red: 0.04, green: 0.05, blue: 0.07) : .white)
    }
}
