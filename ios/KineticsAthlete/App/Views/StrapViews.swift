import SwiftUI
import KineticsCore

/// The heart-rate strap screen (P08-M05, D-049): optional, opened from the pass or while recording. It follows the
/// approved app design (D-046): plain rows, words for every state, one main action, 44-point targets.
struct StrapView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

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
                        StatusRow(label: StrapText.name(strap.strap.chosenName), value: strap.status)
                            .accessibilityIdentifier("strap-status")
                        if !strap.details.isEmpty {
                            Text(strap.details).font(.subheadline).foregroundStyle(.secondary)
                                .accessibilityIdentifier("strap-details")
                        }
                        Button("Stop using this strap", role: .destructive) { strap.forget() }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("strap-forget")
                    }
                } else {
                    Section("Straps nearby") {
                        if case .unavailable = strap.strap.phase {
                            Text(strap.status).accessibilityIdentifier("strap-status")
                            if strap.strap.radio == .unauthorized {
                                Button("Open Settings") { model.openSettings() }.frame(minHeight: 44)
                            }
                        } else if strap.strap.nearby.isEmpty {
                            Label("Searching… Wear the strap (moisten the contacts) so it switches on.", systemImage: "dot.radiowaves.left.and.right")
                                .accessibilityIdentifier("strap-searching")
                        }
                        ForEach(strap.strap.nearby) { d in
                            Button { strap.choose(d) } label: {
                                HStack {
                                    Text(StrapText.name(d.name)).fontWeight(.semibold)
                                    Spacer()
                                    Text(signal(d.rssi)).foregroundStyle(.secondary)
                                }
                                .frame(minHeight: 44)
                            }
                            .accessibilityIdentifier("strap-\(d.id)")
                            .accessibilityHint("Connects this strap")
                        }
                    }
                }
            }
            .navigationTitle("Heart-rate strap")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.accessibilityIdentifier("strap-done")
                }
            }
        }
        .onAppear { if !strap.hasStrap { strap.search() } }
        .onDisappear { strap.stopSearching() }
    }

    private func signal(_ rssi: Int?) -> String {
        guard let r = rssi else { return "signal unknown" }
        return r > -60 ? "strong signal" : r > -80 ? "medium signal" : "weak signal"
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
                Text(model.strap.hasStrap ? model.strap.status : "Add a strap (optional)")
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
        .accessibilityHint("Opens the heart-rate strap screen")
    }
}
