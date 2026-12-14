import SwiftUI
import KineticsCore

/// The heart-rate strap screen (P08-M05, D-049): optional, opened from the pass or while recording. It follows the
/// approved app design (D-046): plain rows, words for every state, one main action, 44-point targets.
struct StrapView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// The row tapped, waiting for the person to confirm it is their strap (#248). Bound to the strap's identity,
    /// not to its position in the list.
    @State private var pending: StrapText.Row?

    var body: some View {
        let strap = model.strap
        NavigationStack {
            List {
                Section {
                    Text("A chest strap that uses the standard Bluetooth heart-rate service can add your heart rate to each reading this phone sends. It is optional.")
                    Label("Outdoor, non-contact training only. A strap is not a medical device, and Kinetics makes no medical judgement.",
                          systemImage: "exclamationmark.triangle.fill")
                        .font(.subheadline)
                    if AppModel.simulatorBuild {
                        Label("Simulator: there is no Bluetooth here, so a simulated strap stands in. Its readings are labelled synthetic.",
                              systemImage: "flask")
                            .font(.footnote)
                    }
                }
                if strap.hasStrap {
                    Section("Your strap") {
                        StatusRow(label: strap.chosenTitle, value: strap.status)
                            .accessibilityIdentifier("strap-status")
                        if !strap.details.isEmpty {
                            Text(strap.details).font(.subheadline).foregroundStyle(.secondary)
                                .accessibilityIdentifier("strap-details")
                        }
                        // Setup that failed, or a device without usable heart rate, ends with something to do (#243).
                        ForEach(strap.actions, id: \.self) { action in
                            Button(StrapText.actionTitle(action)) {
                                switch action {
                                case .retry: strap.retryCheck()
                                case .chooseAnother: strap.chooseAnother()
                                case .openSettings: model.openSettings()
                                }
                            }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("strap-action-\(action.rawValue)")
                        }
                        // Forgets it and, as this screen stays open, searches for another at once (#247).
                        Button("Stop using this strap", role: .destructive) { strap.stopUsing() }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("strap-forget")
                    }
                } else {
                    Section("Straps nearby") {
                        // Said from the actual search: scanning, waiting for Bluetooth, off, not allowed, or not
                        // in a session (#247); never "Searching…" when no scan runs. Shown also while straps are
                        // listed: after "Stop using this strap" the search restarts with the remembered rows still
                        // here, and the person must see that it is searching again (UI walk, #247 CI follow-up).
                        Group {
                            Label(StrapText.searchLabel(strap.strap),
                                  systemImage: strap.strap.searchState == .scanning ? "dot.radiowaves.left.and.right" : "exclamationmark.triangle")
                                .accessibilityElement(children: .combine)
                                .accessibilityIdentifier("strap-searching")
                            if strap.strap.radio == .unauthorized {
                                Button("Open Settings") { model.openSettings() }.frame(minHeight: 44)
                            }
                        }
                        // Rows keep their place as signals change, and each has a tag so equal names differ (#248).
                        ForEach(StrapText.rows(strap.strap.nearby)) { row in
                            Button { pending = row } label: {
                                HStack(alignment: .firstTextBaseline) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(row.name).fontWeight(.semibold)
                                        Text("Tag \(row.tag)").font(.subheadline.monospaced()).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Text(row.signal).foregroundStyle(.secondary)
                                }
                                .frame(minHeight: 44)
                            }
                            .accessibilityLabel(row.spoken)
                            .accessibilityIdentifier("strap-\(row.id)")
                            .accessibilityHint("Asks before connecting this strap")
                        }
                    }
                }
                WatchSection()
            }
            .navigationTitle("Heart rate")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.accessibilityIdentifier("strap-done")
                }
            }
        }
        // One question before connecting, with Cancel: a mistaken tap takes no heart rate (#248).
        .confirmationDialog(pending.map { StrapText.confirmation($0).title } ?? "",
                            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
                            titleVisibility: .visible, presenting: pending) { row in
            Button("Use this strap") {
                if let d = model.strap.strap.nearby.first(where: { $0.id == row.id }) { model.strap.choose(d) }
                pending = nil
            }
            .accessibilityIdentifier("strap-confirm")
            Button("Cancel", role: .cancel) { pending = nil }
        } message: { row in
            Text(StrapText.confirmation(row).message)
        }
        .onAppear { strap.screenAppeared() }
        .onDisappear { strap.screenDisappeared() }
    }
}

/// The heart-rate row on the pass and the recording screen; opens the strap screen.
struct StrapRow: View {
    @Environment(AppModel.self) private var model
    @Binding var showing: Bool

    var body: some View {
        Button { showing = true } label: {
            HStack(alignment: .firstTextBaseline) {
                Text("Heart rate").foregroundStyle(.secondary)
                Spacer()
                Text(model.heartRateSummary)
                    .fontWeight(.semibold).multilineTextAlignment(.trailing)
                Image(systemName: "chevron.right").foregroundStyle(.tertiary)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // A drawn line: a Divider inside a button's label is laid out vertically.
        .overlay(alignment: .bottom) { Rectangle().fill(Palette.border).frame(height: 0.5) }
        .accessibilityIdentifier("row-heart-rate")
        .accessibilityHint("Opens the heart-rate screen")
    }
}

/// The Apple Watch part of the heart-rate screen (P08-M07, D-051). The watch measures heart rate during a workout
/// it runs while the athlete is in a session; the iPhone uses it when no strap value is current.
struct WatchSection: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let watch = model.watch
        Section("Apple Watch") {
            StatusRow(label: "Watch", value: watch.status)
                .accessibilityIdentifier("watch-status")
            if watch.canUse {
                if watch.watch.wanted {
                    switch watch.watch.phase {
                    case .failed, .ended:
                        Button("Start on the watch again") { watch.retry() }
                            .frame(minHeight: 44).accessibilityIdentifier("watch-retry")
                    default: EmptyView()
                    }
                    Button("Stop using the watch", role: .destructive) { watch.stopUsing() }
                        .frame(minHeight: 44).accessibilityIdentifier("watch-stop-using")
                } else {
                    Text("While you are in a session, the Kinetics watch app measures your heart rate in a Football workout and sends it to this iPhone, which adds it to the readings it shares with your coach. A strap is used instead when both have a reading. The watch saves the workout in your Health app; Kinetics does not read your Health data.")
                        .font(.subheadline)
                    Button("Use my Apple Watch") { watch.use() }
                        .frame(minHeight: 44).accessibilityIdentifier("watch-use")
                }
            }
            Label("A watch measures every few seconds and is less steady during irregular movement. Never wear a watch in contact drills.",
                  systemImage: "exclamationmark.triangle.fill")
                .font(.footnote)
        }
    }
}
