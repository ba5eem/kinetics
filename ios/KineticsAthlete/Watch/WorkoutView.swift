import SwiftUI
import KineticsCore

/// The watch screen: the heart rate in large type, what is happening in words, and Stop. Status is never colour
/// alone. A workout started here is stopped by the iPhone unless the athlete is in a Kinetics session.
struct WorkoutView: View {
    @Environment(WorkoutManager.self) private var manager

    var body: some View {
        VStack(spacing: 8) {
            Label(manager.link, systemImage: !manager.running ? "heart" : manager.workout.phoneReachable == false ? "iphone.slash" : "heart.fill")
                .font(.footnote)
                .accessibilityIdentifier("watch-title")
            Text(manager.status)
                .font(manager.running && manager.workout.lastBPM != nil ? .system(size: 40, weight: .bold).monospacedDigit() : .body)
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.6)
                .accessibilityIdentifier("watch-status")
            if let note = manager.note {
                Label(note, systemImage: "exclamationmark.triangle").font(.caption2)
                    .accessibilityIdentifier("watch-note")
            }
            if WorkoutManager.simulator {
                Text("Simulator (synthetic)").font(.caption2).foregroundStyle(.secondary)
            }
            if manager.running {
                Button("Stop", role: .destructive) { manager.stop() }
                    .accessibilityIdentifier("watch-stop")
            } else {
                Button("Start") { manager.start() }
                    .accessibilityIdentifier("watch-start")
                    .accessibilityHint("Starts measuring. It is used only while you record a session on your iPhone.")
            }
        }
        .padding(.horizontal, 4)
    }
}
