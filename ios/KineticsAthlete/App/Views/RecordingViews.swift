import SwiftUI
import KineticsCore

/// Recording (D-046 §7): a full-width state band that changes as a whole, a very large timer, the status rows,
/// and one Stop control that asks before stopping.
struct RecordingView: View {
    @Environment(AppModel.self) private var model
    @State private var confirming = false
    @State private var strapShown = false

    var body: some View {
        let s = model.status
        let band = RecordingText.band(s)
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                Text("\(glyph(band.tone, s)) \(band.title)")
                    .font(.title2.weight(.heavy))
                    .accessibilityIdentifier("band-title")
                Text(RecordingText.detail(s))
                    .font(.headline)
                    .accessibilityIdentifier("band-detail")
                // Counts while recording; frozen at the stop once stopped, however long the upload takes (#211).
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(RecordingText.elapsed(s, now: context.date).map { Format.clock($0) } ?? "—")
                        .font(.system(size: 64, weight: .bold).monospacedDigit())
                        .accessibilityLabel(s.phase.isActive ? "Time since start" : "Time recorded")
                        .accessibilityIdentifier("elapsed")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(bandBackground(band.tone))
            .foregroundStyle(bandForeground(band.tone))
            .accessibilityElement(children: .combine)

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if model.resumed {
                        // Says "not lost" only when every kept record was read back (#235).
                        Label(model.resumedText, systemImage: "arrow.clockwise")
                            .font(.subheadline)
                            .padding(.vertical, 10)
                            .accessibilityIdentifier("resumed")
                    }
                    if let notice = model.locationNotice {
                        Label(notice, systemImage: "location.slash")
                            .font(.subheadline)
                            .padding(.vertical, 10)
                            .accessibilityIdentifier("location-notice")
                    }
                    if let problem = model.storageProblem {
                        // Happening now; clears once a later write repaired the files (#222).
                        Label(problem, systemImage: "exclamationmark.triangle")
                            .font(.subheadline)
                            .padding(.vertical, 10)
                            .accessibilityIdentifier("storage-problem")
                    }
                    if let loss = model.lossNotice {
                        // A loss found at launch: shown on its own, never hidden by a current problem (#235).
                        Label(loss, systemImage: "exclamationmark.octagon")
                            .font(.subheadline)
                            .padding(.vertical, 10)
                            .accessibilityIdentifier("loss-notice")
                    }
                    StatusRow(label: "Position", value: RecordingText.position(s))
                        .accessibilityIdentifier("row-position")
                    StatusRow(label: "Connection", value: RecordingText.connection(s))
                        .accessibilityIdentifier("row-connection")
                    if s.phase.isActive { StrapRow(showing: $strapShown) }
                    StatusRow(label: "Recorded", value: Format.readings(s.recorded))
                    StatusRow(label: "Sent to coach", value: Format.readings(s.sent))
                        .accessibilityIdentifier("row-sent")
                    if s.discarded > 0 { StatusRow(label: "Not sent", value: Format.readings(s.discarded)) }
                    if case .stopped = s.phase {
                        StatusRow(label: "Upload", value: RecordingText.upload(s))
                            .accessibilityIdentifier("row-upload")
                    }
                    StatusRow(label: "Kept on phone", value: model.storage)
                        .accessibilityIdentifier("row-storage")
                    StatusRow(label: "Battery", value: s.battery.map { "\(Int(($0 * 100).rounded())) %" } ?? "Unknown")
                    if !rejected(s).isEmpty { StatusRow(label: "Positions not used", value: rejected(s)) }
                    StatusRow(label: "Lock Screen", value: model.lockScreen)
                        .accessibilityIdentifier("row-lockscreen")
                    StatusRow(label: "Session", value: model.sessionName)
                }
                .padding(.horizontal, 16)
            }

            VStack(spacing: 8) {
                if case .stopped = s.phase {
                    // The sensors are off at once on Stop; only the upload may still be running (#203).
                    Label("Tracking is off. Kinetics is not using your location.", systemImage: "location.slash")
                        .font(.subheadline)
                        .accessibilityIdentifier("tracking-off")
                    if s.queued > 0 {
                        Text("Finishing the upload: \(Format.readings(s.queued)) left.").font(.headline)
                            .accessibilityIdentifier("finishing")
                        BigButton("Leave now (delete what is left)", kind: .secondary) { model.finishNow() }
                    }
                } else {
                    BigButton("■ Stop sharing", kind: .danger) { confirming = true }
                        .accessibilityIdentifier("stop")
                        .accessibilityLabel("Stop sharing")
                }
            }
            .padding(16)
        }
        .sheet(isPresented: $strapShown) { StrapView() }
        // Alert (not confirmationDialog): iOS 26 presents confirmationDialog as a popover that omits role: .cancel,
        // hiding "Keep recording" from athletes and VoiceOver. An alert always shows both choices explicitly.
        .alert("Stop sharing?", isPresented: $confirming) {
            Button("Stop sharing", role: .destructive) { model.stopSharing() }
                .accessibilityIdentifier("stop-confirm")
            Button("Keep recording", role: .cancel) {}
                .accessibilityIdentifier("stop-keep")
        } message: {
            Text("This phone stops recording for this session and cannot start again with this pass. Readings already on the phone are still sent.")
        }
    }

    private func glyph(_ tone: RecordingText.Tone, _ s: RecordingEngine.Status) -> String {
        switch tone { case .ok: "●"; case .warn: "!"; case .stopped: "■" }
    }

    private func bandBackground(_ tone: RecordingText.Tone) -> Color {
        switch tone { case .ok: Palette.up; case .warn: Palette.warnBackground; case .stopped: Palette.subtle }
    }

    private func bandForeground(_ tone: RecordingText.Tone) -> Color {
        switch tone { case .ok: Color(uiColor: .systemBackground); case .warn: Palette.warnText; case .stopped: .primary }
    }

    private func rejected(_ s: RecordingEngine.Status) -> String {
        let words: [FixRejection: String] = [.reducedAccuracy: "approximate", .simulatedBySoftware: "simulated",
                                             .invalidCoordinate: "invalid", .accuracyOutOfRange: "too inaccurate",
                                             .notNewer: "out of order", .beforeStart: "from before Start",
                                             .stale: "too old", .future: "timed in the future",
                                             .invalidTime: "with an invalid time",
                                             .sequenceExhausted: "beyond the sequence limit"]
        return FixRejection.allCases.compactMap { r in s.rejected[r].map { "\($0) \(words[r] ?? r.rawValue)" } }
            .joined(separator: ", ")
    }
}

struct StatusRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value).fontWeight(.semibold).multilineTextAlignment(.trailing)
        }
        .frame(minHeight: 44)
        .overlay(alignment: .bottom) { Divider() }
        .accessibilityElement(children: .combine)
    }
}

/// The receipt on the pass card.
struct DoneView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let s = model.status
        let stop: StopReason = { if case .stopped(let r) = s.phase { r } else { .stoppedByPerson } }()
        Screen(title: "Done") {
            PassCard(state: .closed, organization: model.organization, session: model.sessionName,
                     name: model.passName, marker: model.passMarker, server: model.serverHost, validUntil: nil) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(RecordingText.stopText(stop).title).font(.headline).accessibilityIdentifier("done-reason")
                    Text(RecordingText.stopText(stop).body).font(.subheadline)
                    Text("\(Format.readings(s.sent)) sent to your coach.").accessibilityIdentifier("done-sent")
                    if s.discarded > 0 {
                        Text("\(Format.readings(s.discarded)) were deleted from this phone without being sent.")
                            .accessibilityIdentifier("done-discarded")
                    }
                    if let note = RecordingText.uploadEndedNote(s) {
                        // Why sending ended, when not for the reason recording stopped (#232).
                        Text(note).accessibilityIdentifier("done-upload-ended")
                    }
                    if let loss = model.lossNotice {
                        Text(loss).accessibilityIdentifier("done-loss")
                    }
                    if s.unconfirmed > 0 {
                        // On their way when the person left: never called deleted without being sent (#208).
                        Text("\(Format.readings(s.unconfirmed)) were being sent when you left. Your coach's server may have received them; Kinetics did not get its answer.")
                            .accessibilityIdentifier("done-unconfirmed")
                    }
                }
            }
            Label("Tracking is off. Kinetics is not using your location.", systemImage: "location.slash")
            if model.storageErased == false {
                // Never claim the files are gone before their deletion was confirmed (#230).
                Label(model.storageProblem ?? "Readings from this session could not be deleted from this phone yet.",
                      systemImage: "exclamationmark.triangle")
                    .accessibilityIdentifier("erase-failed")
            } else {
                Text("Nothing from this session is kept on this phone. Ask your coach to see, export or delete your data.")
                    .foregroundStyle(.secondary)
            }
        } actions: {
            if model.storageErased == false {
                BigButton("Try deleting again") { model.retryErase() }
            }
            BigButton("Join another session", kind: model.storageErased == false ? .secondary : .primary) { model.reset() }
        }
    }
}

extension RecordingEngine.Phase {
    /// Recording or waiting for GPS (not stopped).
    var isActive: Bool { if case .stopped = self { false } else { true } }
}
