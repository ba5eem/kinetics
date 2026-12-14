import SwiftUI
import KineticsCore

/// Every screen of the app, chosen by the model's step.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            switch model.step {
            case .start: StartView()
            case .scan: ScanView()
            case .type: TypeCodeView()
            case .lookingUp, .claiming: BusyView(text: model.step == .claiming ? "Joining…" : "Checking the code…")
            case .codeProblem(let text): ProblemView(title: "That code didn't work", text: text, shared: "Nothing was shared.")
            case .identity: IdentityView()
            case .disclosure: DisclosureView()
            case .permissions(let stage): PermissionView(stage: stage)
            case .waiting(let match): WaitingView(match: match)
            // A join request may have reached the coach (name and phone type); location never did (#212).
            case .closed(let text): ProblemView(title: "Not joined", text: text, shared: "No location or readings were shared.")
            case .joined: JoinedView()
            case .passEnded(let text): PassEndedView(text: text)
            case .recording: RecordingView()
            case .done: DoneView()
            case .storageUnavailable(let text): StorageProblemView(text: text)
            case .recovering: RecoveringView()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                model.recheckPermission()
                model.reconcileOnResume() // clock and permission checked at once after a suspension (#173)
            }
        }
    }
}

struct StartView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Screen(title: "Join your team's session") {
            Text("Your coach shows a QR code or reads out a code at the start of practice.")
            Text("No account and no email. Nothing is shared until you join, and only during that session.")
                .foregroundStyle(.secondary)
            SafetyNote()
        } actions: {
            if CodeScanner.isAvailable {
                BigButton("Scan the QR code") { model.step = .scan }
                    .accessibilityIdentifier("scan")
                BigButton("Type the code", kind: .secondary) { model.step = .type }
                    .accessibilityIdentifier("type-code")
            } else {
                BigButton("Type the code") { model.step = .type }
                    .accessibilityIdentifier("type-code")
            }
        }
    }
}

struct ScanView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            StepBar(index: 0).padding(.vertical, 8)
            CodeScanner(onPayloads: { model.scanned($0) }, onFailure: { model.scannerFailed($0) })
                .overlay(alignment: .bottom) {
                    // What the scanner is doing, or why it cannot (#221): never "aim the camera" at a camera that
                    // is not running.
                    Label(model.scanNotice ?? "Point the camera at the code on your coach's screen.",
                          systemImage: model.scanNotice == nil ? "qrcode.viewfinder" : "exclamationmark.triangle")
                        .font(.headline)
                        .padding(12)
                        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 12))
                        .padding()
                        .accessibilityIdentifier("scan-notice")
                }
                .accessibilityLabel(model.scanUnavailable ? "Camera not available" : "Camera, looking for the coach's QR code")
            VStack(spacing: 8) {
                BigButton("Type the code instead", kind: model.scanUnavailable ? .primary : .secondary) { model.step = .type }
                    .accessibilityIdentifier("scan-type-instead")
                BigButton("Back", kind: .secondary) { model.step = .start }
            }
            .padding(16)
        }
    }
}

struct TypeCodeView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            StepBar(index: 0).padding(.vertical, 8)
            Screen(title: "Type the code") {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Your school's Kinetics server").font(.subheadline.weight(.semibold))
                    TextField("kinetics.yourschool.org", text: $model.serverText)
                        .textContentType(.URL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("server")
                    Text("Your coach can tell you. It is remembered after the first time.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Code").font(.subheadline.weight(.semibold))
                    TextField("ABCD-EFGH", text: $model.codeText)
                        .font(.title2.monospaced())
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("code")
                    Text("8 characters for a personal invitation, 6 for a session code.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            } actions: {
                BigButton("Next", enabled: model.codeIsWellFormed) { Task { await model.lookUp() } }
                    .accessibilityIdentifier("next")
                BigButton("Back", kind: .secondary) { model.step = .start }
            }
        }
    }
}

struct BusyView: View {
    let text: String
    var body: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text(text).font(.headline)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ProblemView: View {
    @Environment(AppModel.self) private var model
    let title: String
    let text: String
    /// What did not leave the phone, in words that match what was actually sent.
    let shared: String

    var body: some View {
        Screen(title: title) {
            Label(text, systemImage: "exclamationmark.circle")
            Text(shared).foregroundStyle(.secondary)
        } actions: {
            BigButton("Try again") { model.reset() }
        }
    }
}

struct IdentityView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        let lookup = model.lookup!
        VStack(spacing: 0) {
            StepBar(index: 1).padding(.vertical, 8)
            Screen(title: lookup.kind == .invite ? "Is this you?" : "Who are you?") {
                if lookup.synthetic { SyntheticNote() }
                PassCard(state: .check, organization: lookup.organization,
                         session: [lookup.teamName, lookup.sessionName].compactMap { $0 }.joined(separator: " · "),
                         name: model.passName, marker: model.passMarker, server: model.serverHost,
                         validUntil: nil) {
                    switch (lookup.kind, lookup.mode) {
                    case (.invite, _):
                        Toggle("I am \(lookup.invitee?.label ?? "this person"), and this is the phone I will carry.",
                               isOn: $model.confirmedIdentity)
                            .accessibilityIdentifier("is-me")
                    case (.session_code, .roster):
                        if lookup.choices.isEmpty {
                            Text("Nobody can join with this code right now (everyone is already in, or no consent is on record). Ask your coach.")
                        } else {
                            Text("Choose your name. Your coach will check the number shown next.").font(.subheadline)
                            ForEach(lookup.choices, id: \.athleteId) { c in
                                Button {
                                    model.chosenAthlete = c.athleteId
                                } label: {
                                    HStack {
                                        Image(systemName: model.chosenAthlete == c.athleteId ? "largecircle.fill.circle" : "circle")
                                        Text(c.label)
                                        Spacer()
                                        if let j = c.jersey { Text("#\(j)").monospacedDigit().foregroundStyle(.secondary) }
                                    }
                                    .frame(minHeight: 44)
                                }
                                .accessibilityAddTraits(model.chosenAthlete == c.athleteId ? .isSelected : [])
                            }
                        }
                    case (.session_code, .participants):
                        // Checked as the server checks them, with the reason beside the field (#219). Each field
                        // keeps what was typed, so only the one at fault needs correcting.
                        ParticipantField(title: "Your name on the field", text: $model.participantLabel,
                                         message: model.participantMessage(.label), id: "participant-label")
                        ParticipantField(title: "Marker (up to 3 characters)", text: $model.participantMarker,
                                         message: model.participantMessage(.marker), id: "participant-marker")
                    }
                }
                Text("If you don't recognise this school or session, stop and ask your coach.")
                    .font(.footnote).foregroundStyle(.secondary)
            } actions: {
                BigButton("Continue", enabled: model.identityReady) { model.step = .disclosure }
                    .accessibilityIdentifier("identity-continue")
                BigButton("No, this isn't me", kind: .secondary) { model.cancelJoin() }
            }
        }
    }
}

/// A participant's text field with its problem, if any, said in words under it and read with the field (#219).
struct ParticipantField: View {
    let title: String
    @Binding var text: String
    let message: String?
    let id: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            TextField(title, text: $text)
                .textFieldStyle(.roundedBorder)
                .accessibilityIdentifier(id)
                .accessibilityHint(message ?? "")
            if let message {
                Label(message, systemImage: "exclamationmark.circle")
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("\(id)-problem")
            }
        }
    }
}

extension AppModel {
    var serverHost: String { server?.base.host() ?? join?.server.host() ?? "" }
}

struct DisclosureView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        let disclosure = model.lookup!.disclosure
        VStack(spacing: 0) {
            StepBar(index: 2).padding(.vertical, 8)
            Screen(title: "What this phone will share") {
                Text(disclosure.title).font(.headline)
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(disclosure.items, id: \.self) { item in
                        HStack(alignment: .top, spacing: 8) {
                            Text("•").accessibilityHidden(true)
                            Text(item)
                        }
                    }
                }
                SafetyNote()
                Toggle("I have read what this phone will share, and I agree to it for this session.", isOn: $model.agreed)
                    .accessibilityIdentifier("agree")
                if model.needsAdultSelfTest {
                    Toggle("I am an adult, testing on myself only, outdoors and non-contact.", isOn: $model.adultSelfTest)
                        .accessibilityIdentifier("adult")
                }
                Text("Not sure? Ask your coach or a parent before you agree.")
                    .font(.footnote).foregroundStyle(.secondary)
            } actions: {
                BigButton("Continue", enabled: model.disclosureReady) { model.continueToPermissions() }
                    .accessibilityIdentifier("disclosure-continue")
                BigButton("Back", kind: .secondary) { model.backToIdentity() }
                    .accessibilityIdentifier("disclosure-back")
            }
        }
    }
}

struct PermissionView: View {
    @Environment(AppModel.self) private var model
    let stage: AppModel.PermissionStage

    var body: some View {
        VStack(spacing: 0) {
            StepBar(index: 3).padding(.vertical, 8)
            switch stage {
            case .explain:
                Screen(title: "Location while you record") {
                    Text("Next, iPhone asks about location. Choose **While Using the App**.")
                    Text("Recording keeps going when the screen is locked. iPhone shows a blue location sign at the top while it does.")
                    Text("Kinetics never asks to use your location \u{201C}Always\u{201D}.").foregroundStyle(.secondary)
                } actions: {
                    BigButton("Continue") { model.askLocation() }
                        .accessibilityIdentifier("location-continue")
                }
            case .approximate:
                Screen(title: "Precise location is off") {
                    Text("Approximate location is only accurate to a few kilometres, which cannot show where you are on a field.")
                    Text("In Settings, turn on **Precise Location** for Kinetics, then come back.")
                } actions: {
                    BigButton("Open Settings") { model.openSettings() }
                    BigButton("Leave", kind: .secondary) { model.reset() }
                }
            case .denied:
                Screen(title: "Location is off for Kinetics") {
                    Text("Kinetics cannot record without your location. Nothing was shared.")
                    Text("To join, allow location **While Using the App** in Settings, then come back.")
                } actions: {
                    BigButton("Open Settings") { model.openSettings() }
                    BigButton("Leave", kind: .secondary) { model.reset() }
                }
            }
        }
    }
}

struct WaitingView: View {
    @Environment(AppModel.self) private var model
    let match: String

    var body: some View {
        VStack(spacing: 0) {
            StepBar(index: 4).padding(.vertical, 8)
            Screen(title: "Show your coach this number") {
                PassCard(state: .waiting, organization: model.organization, session: model.sessionName,
                         name: model.passName, marker: model.passMarker, server: model.serverHost, validUntil: nil) {
                    Text(match)
                        .font(.system(size: 56, weight: .bold).monospacedDigit())
                        .frame(maxWidth: .infinity)
                        .accessibilityLabel("Match number \(match.map(String.init).joined(separator: " "))")
                }
                // What the request already sent, and when tracking starts (#212); the server's own deadline (#214).
                Text("Your coach now sees this request: the name you chose and this phone's type. Your location is not shared: recording starts only after your coach approves and you tap Start.")
                    .accessibilityIdentifier("waiting-shared")
                if let until = model.waitingUntil {
                    Text("The request ends at \(until.formatted(date: .omitted, time: .shortened)).")
                        .foregroundStyle(.secondary)
                }
            } actions: {
                BigButton("Cancel", kind: .secondary) { model.cancelJoin() }
            }
        }
    }
}

struct JoinedView: View {
    @Environment(AppModel.self) private var model
    @State private var strapShown = false

    var body: some View {
        Screen(title: model.interrupted ? "Recording was interrupted" : "You're in") {
            if model.isSynthetic { SyntheticNote() }
            PassCard(state: .joined, organization: model.organization, session: model.sessionName,
                     name: model.passName, marker: model.passMarker, server: model.serverHost,
                     validUntil: Format.time(model.join?.credential.expiresAt))
            if model.canRecordHere {
                Text(model.interrupted
                     ? "Kinetics was closed while recording. Nothing was recorded since then. Start again to continue the same session."
                     : "Start when your coach says so, then lock the phone and put it in a secure pocket or armband. \(model.lockScreenPromise)")
                if AppModel.simulatorBuild {
                    Label("Simulator: the location is simulated, and every reading is labelled synthetic.", systemImage: "flask")
                        .font(.footnote)
                }
                Text("Recording stops by itself when your coach ends the session.").foregroundStyle(.secondary)
                StrapRow(showing: $strapShown)
            } else if model.isSynthetic {
                Text("This is a synthetic demonstration session, so this phone will not send its location.")
            } else {
                Text("The iOS Simulator records only into synthetic demonstration sessions.")
            }
            if let problem = model.error {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .accessibilityIdentifier("start-problem")
            }
            SafetyNote()
        } actions: {
            if model.canRecordHere {
                // Never an apparently working Start for a pass that ran out or cannot be read (#207).
                BigButton(model.starting ? "Checking the session…" : "Start recording", enabled: !model.starting && model.passUsable) {
                    model.startRecording()
                }
                .accessibilityIdentifier("start-recording")
            }
            BigButton("Leave the session", kind: .secondary) { model.reset() }
        }
        .sheet(isPresented: $strapShown) { StrapView() }
    }
}

/// The joined pass ran out before Start, or its end time cannot be read (#207): nothing is recording, the pass is
/// gone, and the person can join again.
struct PassEndedView: View {
    @Environment(AppModel.self) private var model
    let text: String

    var body: some View {
        Screen(title: "This pass can't be used") {
            Label(text, systemImage: "clock.badge.xmark")
                .accessibilityIdentifier("pass-ended")
            Text("Tracking is off. Kinetics is not using your location.")
        } actions: {
            BigButton("Join again") { model.reset() }
                .accessibilityIdentifier("join-again")
        }
    }
}

/// The pass or the recording kept on this phone exists but cannot be opened now (#224): nothing is erased by
/// itself. Try again (for example after unlocking the phone), or remove it deliberately.
/// Reading back the recording kept on this phone after the app was closed (#233). Location is off until this is
/// done; the person may choose not to continue recording (what was already taken is still sent).
struct RecoveringView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Screen(title: "Opening the recording kept on this phone") {
            HStack(spacing: 12) {
                ProgressView()
                Text("Reading the saved readings…").font(.headline)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("recovering")
            Label("Tracking is off until this is done. Kinetics is not using your location.", systemImage: "location.slash")
            if model.recoveryDeclined {
                Text("Recording will not continue. Readings already on this phone are still sent.")
                    .accessibilityIdentifier("recovery-declined")
            }
        } actions: {
            if !model.recoveryDeclined {
                BigButton("Don't continue recording", kind: .secondary) { model.declineRecovery() }
                    .accessibilityIdentifier("recovery-decline")
            }
        }
    }
}

struct StorageProblemView: View {
    @Environment(AppModel.self) private var model
    let text: String

    var body: some View {
        Screen(title: "Recording kept on this phone") {
            Label(text, systemImage: "lock")
                .accessibilityIdentifier("storage-unavailable")
            Text("Tracking is off. Kinetics is not using your location.")
            Text("Removing it deletes the readings that were not sent yet, and this phone's pass for the session.")
                .foregroundStyle(.secondary)
        } actions: {
            BigButton("Try again") { model.retryStorage() }
                .accessibilityIdentifier("storage-retry")
            BigButton("Remove it from this phone", kind: .secondary) { model.discardKeptRecording() }
                .accessibilityIdentifier("storage-discard")
        }
    }
}
