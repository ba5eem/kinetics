import Foundation
import Observation
import os
import UIKit
import KineticsCore

/// The athlete app's flow (approved design D-046, refined direction; the same steps as
/// `apps/web/src/lib/athlete-flow.ts`). Network and recording rules live in KineticsCore; this type connects them
/// to the screens and to the iPhone's frameworks.
/// Diagnostics only: states and counts, never a position, name, code or credential.
let log = Logger(subsystem: "org.cyclebyte.kinetics.athlete", category: "recording")

@Observable
final class AppModel {
    enum PermissionStage: Equatable { case explain, approximate, denied }

    enum Step: Equatable {
        case start
        case scan
        case type
        case lookingUp
        case codeProblem(String)
        /// "Is this you?" / "Who are you?" on the pass card.
        case identity
        case disclosure
        case permissions(PermissionStage)
        case claiming
        /// A session-code join waiting for the coach, who checks this number.
        case waiting(match: String)
        /// Nothing was shared: the coach declined, the request expired, or the code could not be used.
        case closed(String)
        /// Joined: the pass is valid; the person taps Start when they are ready.
        case joined
        /// Started (also while waiting for GPS), stopped, and uploading what is left.
        case recording
        /// The receipt.
        case done
        /// The joined pass cannot be used any more (it expired before Start, or its expiry cannot be read): no
        /// sensor is on, the pass is gone, and the person can join again (#207).
        case passEnded(String)
        /// The pass or the recording kept on this phone exists but cannot be read now (for example before the
        /// first unlock after a restart). Nothing is erased, recorded or sent until a retry reads it, or the person
        /// discards it (#224).
        case storageUnavailable(String)
        /// The recording kept on this phone is being read back after the app was closed (#233). The files are read,
        /// decoded and ordered off the main thread; no sensor starts until this is done and the checks passed, and
        /// the person can choose not to continue recording meanwhile.
        case recovering
    }

    // MARK: State the screens read

    var step: Step = .start {
        didSet {
            if step != oldValue { updateSensors() }
            // Each visit to the scanner is one scan with one result (#221).
            if step == .scan, oldValue != .scan { scanIntake.begin(); scanNotice = nil }
            if oldValue == .scan, step != .scan { scanIntake.cancel() }
        }
    }
    /// The current QR scan: the first deliberate result ends it (#221).
    private var scanIntake = QRScanIntake()
    /// Said on the scan screen: the scanner cannot run, or more than one code is in view (#221).
    private(set) var scanNotice: String?
    /// The scanner cannot run: the scan screen says why and offers typed entry (#221).
    var scanUnavailable: Bool { if case .unavailable = scanIntake.state { true } else { false } }
    var serverText: String = UserDefaults.standard.string(forKey: "server") ?? ""
    var codeText: String = ""
    var error: String?
    /// The looked-up code: code and server answer together, changed only by a new lookup (#182).
    private(set) var review: EnrollmentReview?
    var lookup: CodeLookup? { review?.lookup }
    var code: String { review?.code ?? "" }
    private(set) var server: ServerAddress?
    /// One claim at a time; only the current attempt's answer changes the screen (#213).
    private var claims = ClaimAttempts()
    /// The deadline of the join request waiting for the coach (#214).
    private(set) var waitingUntil: Date?
    /// Tags the current wait, so an answer for a cancelled or replaced wait changes nothing (#214).
    private var waitGeneration = 0
    /// Restarts of Core Location's stream after it ended by itself (#209), and what the screen says meanwhile.
    private var locationRecovery = LocationStreamRecovery()
    private(set) var locationNotice: String?
    // Changing who is joining clears the disclosure answers given for someone else (#205).
    var chosenAthlete: String? { didSet { identityEdited() } }
    var participantLabel = "" { didSet { identityEdited() } }
    var participantMarker = "" { didSet { identityEdited() } }
    var confirmedIdentity = false { didSet { identityEdited() } }
    /// Agreement and the adult confirmation, bound to the identity they were given for.
    private(set) var consent = DisclosureConsent()
    var agreed: Bool {
        get { consentIdentity.map { consent.givenFor == $0 && consent.agreed } ?? false }
        set { if let id = consentIdentity { consent.setAgreed(newValue, for: id) } }
    }
    var adultSelfTest: Bool {
        get { consentIdentity.map { consent.givenFor == $0 && consent.adultSelfTest } ?? false }
        set { if let id = consentIdentity { consent.setAdultSelfTest(newValue, for: id) } }
    }
    private(set) var join: ActiveJoin?
    private(set) var status = RecordingEngine.Status(phase: .ready)
    /// What the joined screen says after a launch (#220): joined and never started, or started and then closed
    /// with nothing kept to continue.
    private(set) var joinedLaunch = JoinedLaunch.neverStarted
    /// A recording on this phone was interrupted (the app was closed after Start) and can be started again.
    var interrupted: Bool { joinedLaunch == .startedNothingKept }
    /// The recording continued by itself from what was kept on this phone after the app was closed (P08-M04).
    private(set) var resumed = false
    /// What the screen says about that continuation, from the same counts as the loss notice (#235).
    private(set) var resumedText = ""
    /// How much of this phone's storage the recording uses, and any problem writing it.
    private(set) var storage = ""
    /// A storage problem happening now (a write that failed and has not been repaired yet, or files that could
    /// not be deleted). Clears only once a later write rebuilt the files (#222, #235).
    private(set) var storageProblem: String?
    /// Readings that could not be read back after the app closed: a confirmed, historical loss, shown apart from
    /// any current storage problem and never hidden by it or by its repair (#235).
    private(set) var lossNotice: String?
    /// The person chose, while the kept recording was being read back, not to continue recording (#233).
    private(set) var recoveryDeclined = false
    private var recoveryTask: Task<Void, Never>?

    // MARK: Collaborators

    private let permission = LocationPermission()
    private let recorder = LocationRecorder()
    private let device = DeviceStatus()
    private let activity = LiveActivityController()
    /// The optional heart-rate strap (P08-M05).
    let strap = StrapController()
    /// Optional heart rate from an Apple Watch (P08-M07).
    let watch = WatchController()
    /// Whether the Lock Screen Live Activity is shown (or why not), from ActivityKit's own state (#215).
    var lockScreen: String { activity.shown }
    /// What the joined screen may promise about the Lock Screen (#215).
    var lockScreenPromise: String { LockScreenIndicator.joinedPromise(activitiesEnabled: LiveActivityController.activitiesEnabled) }
    private var session: RecordingSession?
    private var journal: RecordingJournal?
    private var pollTask: Task<Void, Never>?
    private var ticker: Task<Void, Never>?
    /// The upload runs apart from the ticker and from Stop, so a slow request never delays stopping the sensors,
    /// the expiry check or the screen (#203).
    private var pumpTask: Task<Void, Never>?
    /// Start is checking with the server (#204).
    private(set) var starting = false

    #if targetEnvironment(simulator)
    static let simulatorBuild = true
    #else
    static let simulatorBuild = false
    #endif

    /// UI-test instrumentation, Simulator builds only (#217): with `KINETICS_SIM_FIX_DELAY` (seconds) in the launch
    /// environment, simulated positions are ignored for that long after Start, so the UI test can exercise "Waiting
    /// for GPS" deterministically. Not compiled into a device build; nothing is recorded instead of the ignored
    /// positions.
    static func simulatorIgnoresFix(_ fix: LocationFix, startedAt: Date?) -> Bool {
        #if targetEnvironment(simulator)
        guard let delay = ProcessInfo.processInfo.environment["KINETICS_SIM_FIX_DELAY"].flatMap(TimeInterval.init),
              let startedAt else { return false }
        return fix.timestamp < startedAt.addingTimeInterval(delay)
        #else
        return false
        #endif
    }

    init() {
        device.onChange = { [weak self] online in
            guard let self, let session = self.session else { return }
            Task { await session.setOnline(online); await self.refresh(); self.schedulePump() }
        }
        // A permission change is applied at once, without waiting for a fix or an upload (#173).
        permission.onChange = { [weak self] state in self?.permissionChanged(state) }
        restoreAtLaunch()
        // Property observers do not run in init: connect the remembered strap only if a session allows it.
        updateSensors()
    }

    // MARK: - Bluetooth eligibility (#240)

    /// Whether the strap and the watch may be used: a valid joined pass, or a recording that is running; never
    /// because of the screen shown or an upload still in progress (`SensorEligibility`).
    private var sensorsAllowed: Bool?
    /// Running engine state, as last read from the session (nil: no recording on this pass yet).
    private var engineRecording: Bool?
    private var passTimer: Task<Void, Never>?

    private func updateSensors() {
        let recording: Bool? = step == .recording ? (engineRecording ?? false) : nil
        let allowed: Bool
        switch step {
        case .joined, .recording:
            allowed = SensorEligibility.allowed(passExpiry: join?.credential.expiry, passStopped: join?.durable.isStopped ?? true,
                                                recording: recording, now: Date(), mode: recordingMode)
        default:
            allowed = false
        }
        if allowed != sensorsAllowed {
            sensorsAllowed = allowed
            strap.inSession(allowed)
            watch.inSession(allowed)
        }
        // While joined (not recording), the pass's own expiry must turn Bluetooth off even if nothing else happens.
        passTimer?.cancel(); passTimer = nil
        if allowed, step == .joined, let expiry = join?.credential.expiry {
            passTimer = Task { [weak self] in
                let wait = max(0, expiry.timeIntervalSinceNow)
                try? await Task.sleep(for: .seconds(wait + 0.5))
                guard !Task.isCancelled else { return }
                self?.updateSensors()
                self?.checkPassStillUsable() // an expired pass leaves the joined screen (#207)
            }
        }
    }

    // MARK: - Clock and permission without fixes (#173)

    private static func authorization(_ state: LocationPermission.State) -> RecordingEngine.LocationAuthorization {
        switch state {
        case .allowed: .precise
        case .approximate: .reduced
        case .denied, .notAsked: .denied
        }
    }

    private func permissionChanged(_ state: LocationPermission.State) {
        guard let session else { return }
        let authorization = Self.authorization(state)
        if authorization != .precise { sensorsOff() } // at once, before anything is awaited
        Task {
            await session.authorizationChanged(authorization)
            await self.refresh()
            self.schedulePump()
        }
    }

    /// The app came back to the foreground (or woke): the clock and the permission are checked at once, so a
    /// deadline or a permission change that happened while it was suspended takes effect now.
    func reconcileOnResume() {
        updateSensors()
        strap.foregrounded() // a strap search restarts its scan at once (#246)
        checkPassStillUsable()
        guard let session else { return }
        let authorization = Self.authorization(permission.state)
        Task {
            await session.reconcile(authorization: authorization)
            await self.refresh()
            self.schedulePump()
        }
    }

    /// Reads the pass and the recording kept on this phone. A pass or files that exist but cannot be read now are
    /// kept untouched (#224); only a genuinely absent pass, or one whose end cannot be read, clears what is on the
    /// phone. An expired pass is not cleared here: its kept recording, if any, goes through the same restoration
    /// as any other (#232), which records and sends nothing and ends with a receipt that counts what was left.
    private func restoreAtLaunch() {
        let saved: ActiveJoin?
        do {
            saved = try CredentialStore.load()
        } catch {
            log.error("pass unreadable at launch: \(String(describing: error), privacy: .public)")
            step = .storageUnavailable(Self.unavailableText(error))
            return
        }
        guard let saved, saved.credential.expiry != nil else {
            CredentialStore.clear()
            eraseLeftovers()
            return
        }
        join = saved
        server = ServerAddress(saved.server)
        log.notice("launch with a pass")
        restoreRecording(saved)
    }

    static func unavailableText(_ error: Error) -> String {
        let why: String
        if let e = error as? CredentialLoadError {
            switch e {
            case .unavailable(let k): why = k.errorDescription ?? "the Keychain is not available"
            case .damaged: why = "the saved pass cannot be read"
            }
        } else if let e = error as? RecordingStorageError {
            why = e.description
        } else if let e = error as? JournalError {
            switch e {
            case .unreadable(let file): why = "the file \(file) cannot be read now"
            case .damagedSnapshot: why = "the recording's state file is damaged"
            }
        } else {
            why = error.localizedDescription
        }
        return "Kinetics kept a recording on this phone but cannot open it now: \(why). Nothing is recorded or sent until it can be read."
    }

    /// The person tapped Try again on the storage problem screen.
    func retryStorage() {
        guard case .storageUnavailable = step else { return }
        step = .start
        restoreAtLaunch() // `step`'s observer connects the strap and watch if this is a session
    }

    /// The person chose to remove what could not be read: an explicit discard, never automatic.
    func discardKeptRecording() {
        guard case .storageUnavailable = step else { return }
        log.notice("kept recording discarded by the person")
        reset()
    }

    /// The app was closed (by the person or by iOS) while recording or uploading: continue from what was kept on
    /// this phone. A recording that had not stopped starts again by itself, with the next sequence number; one that
    /// had stopped only finishes its upload; one whose pass expired ends with a receipt (#232). Nothing is restored
    /// for another session or device. The files are read off the main thread while the screen says so (#233);
    /// files that cannot be read leave the storage problem screen (#224).
    private func restoreRecording(_ saved: ActiveJoin) {
        recoveryTask?.cancel()
        recoveryDeclined = false
        step = .recovering
        var settings = RecordingEngine.Config()
        settings.simulatorBuild = Self.simulatorBuild
        // Immutable copies: the background read captures values only, never main-actor state.
        let config = settings
        let credential = saved.credential
        let durable = saved.durable
        recoveryTask = Task { [weak self] in
            let result: Result<KeptRecording, Error> = await Task.detached(priority: .userInitiated) { @Sendable () -> Result<KeptRecording, Error> in
                do { return .success(try AppModel.readKeptRecording(credential: credential, durable: durable, config: config)) }
                catch { return .failure(error) }
            }.value
            self?.recoveryRead(saved, result)
        }
    }

    /// What the background read found: the pass's journal and the restored recording (nil: none to continue).
    nonisolated struct KeptRecording: Sendable {
        var journal: RecordingJournal
        var recovered: RecoveredRecording?
    }

    /// Disk reads, decoding, ordering and the restoration decision, away from the main actor (#233).
    nonisolated static func readKeptRecording(credential: DeviceCredential, durable: DurableRecordingState,
                                              config: RecordingEngine.Config) throws -> KeptRecording {
        // This pass's own directory, provisioned and verified; never a fallback location (#226, #230).
        let journal = try RecordingStorage.journal(for: credential)
        let recovered = try RecoveredRecording.prepare(journal: journal, sessionId: credential.sessionId,
                                                       deviceId: credential.deviceId, durable: durable, now: Date(),
                                                       config: config)
        return KeptRecording(journal: journal, recovered: recovered)
    }

    /// Back on the main actor with what was read. Only now may a sensor start, after the permission check, and
    /// only if the person did not decline meanwhile.
    private func recoveryRead(_ saved: ActiveJoin, _ result: Result<KeptRecording, Error>) {
        recoveryTask = nil
        // The person discarded the pass meanwhile, or another launch path replaced it.
        guard step == .recovering, join?.credential.credential == saved.credential.credential else { return }
        let kept: KeptRecording
        switch result {
        case .failure(let error):
            log.error("recording unreadable at launch: \(String(describing: error), privacy: .public)")
            step = .storageUnavailable(Self.unavailableText(error))
            return
        case .success(let k):
            kept = k
        }
        guard let server, let recovered = kept.recovered else {
            do { try kept.journal.erase() } catch {
                log.error("recording files not erased: \(String(describing: error), privacy: .public)")
            }
            eraseLeftovers()
            if saved.durable.isStopped || saved.credential.usability(now: Date()).problem != nil {
                // Stopped for good, or the pass is over, and nothing left on the phone: this pass cannot record
                // again (#170, #207).
                CredentialStore.clear()
                join = nil
                step = .start
            } else {
                // Joined and never started is not an interruption: the pass is saved before Start (#220).
                joinedLaunch = JoinedLaunch(durable: saved.durable.recording) ?? .neverStarted
                step = .joined
            }
            return
        }
        eraseLeftovers(except: kept.journal.directory)
        var engine = recovered.engine
        let now = Date()
        // The permission as it is now, before location could start again (#173, #233).
        engine.authorizationChanged(Self.authorization(permission.state), now: now)
        if recoveryDeclined, engine.isRecording { engine.stop(.stoppedByPerson, now: now) }
        engine.setOnline(device.online, now: now)
        engine.setBattery(device.battery)
        lossNotice = recovered.unreadableLines > 0 ? RecordingText.lossText(recovered.unreadableLines) : nil
        resumedText = RecordingText.recovery(resumedRecording: engine.isRecording, unreadableLines: recovered.unreadableLines)
        resumed = true
        log.notice("restored: recording=\(engine.isRecording) waiting=\(recovered.restoredReadings) unreadable=\(recovered.unreadableLines) finished=\(recovered.isFinished)")
        let session = RecordingSession(engine: engine, client: KineticsClient(server: server),
                                       credential: saved.credential.credential, journal: kept.journal,
                                       durable: saved.durable, store: KeychainStateStore(join: saved))
        begin(session, engine: engine, journal: kept.journal, join: saved)
    }

    /// The person chose, while the kept recording was being read, not to continue recording (#233). Readings
    /// already taken are still sent; nothing new is measured.
    func declineRecovery() {
        guard step == .recovering else { return }
        recoveryDeclined = true
    }

    // MARK: - Code

    var codeIsWellFormed: Bool { EnrollmentCode.shapeOK(codeText) && ServerAddress(normalizedServer) != nil }

    private var normalizedServer: URL {
        var text = serverText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.contains("://") { text = "https://" + text }
        while text.hasSuffix("/") { text.removeLast() }
        return URL(string: text) ?? URL(string: "invalid:")!
    }

    /// The codes one scanner callback reported (#221). One deliberate result per scan: the link is validated and
    /// copied, the screen leaves the scanner at once, and only then is its single lookup scheduled, so a second
    /// code (in the same frame or later) can neither start another lookup nor replace the server and code.
    func scanned(_ payloads: [String]) {
        guard step == .scan else { return }
        switch scanIntake.receive(payloads) {
        case .ignored, .unavailable:
            return
        case .ambiguous:
            scanNotice = "More than one QR code is in view. Point the camera at your coach's code only."
        case .notKinetics:
            step = .codeProblem("That QR code is not a Kinetics join code. Ask your coach to show the session's code.")
        case .accepted(let address, let code):
            serverText = address.base.absoluteString
            codeText = EnrollmentCode.format(code)
            step = .lookingUp
            Task { await lookUp(address: address, code: code) }
        }
    }

    /// The scanner could not start or became unavailable (#221): explained, with typed entry offered.
    func scannerFailed(_ problem: ScannerProblem) {
        guard step == .scan, case .unavailable(let p) = scanIntake.failed(problem) else { return }
        log.notice("scanner unavailable: \(p.rawValue, privacy: .public)")
        scanNotice = p.text
    }

    func lookUp() async {
        guard let address = ServerAddress(normalizedServer) else {
            step = .codeProblem("The server address must start with https:// (your coach can tell you the address).")
            return
        }
        await lookUp(address: address, code: EnrollmentCode.normalize(codeText))
    }

    /// Looks up exactly this server and code (a scanned link is passed as it was validated, #221).
    private func lookUp(address: ServerAddress, code: String) async {
        server = address
        step = .lookingUp
        do {
            let found = try await KineticsClient(server: address).lookup(code: code)
            guard step == .lookingUp else { return } // the person left meanwhile
            // The text the person reads must name everything this app sends, battery included (#212).
            let missing = found.disclosure.missingMentions(for: enrollingDevice.capabilities)
            guard missing.isEmpty else {
                step = .codeProblem("This server's description of what is shared does not mention \(missing.joined(separator: ", ")), which this app sends. Ask your coach to update the Kinetics server.")
                return
            }
            review = EnrollmentReview(code: code, lookup: found)
            UserDefaults.standard.set(address.base.absoluteString, forKey: "server")
            resetAnswers()
            step = .identity
        } catch let e as APIError {
            step = .codeProblem(Self.problemText(e))
        } catch {
            step = .codeProblem(Self.problemText(APIError(status: nil, code: "network")))
        }
    }

    static func problemText(_ e: APIError) -> String {
        switch e.code {
        case "code_not_found": "This code is not valid on this server. Check the letters, or ask your coach for a new code."
        case "code_expired": "This code has expired. Ask your coach for a new one."
        case "code_used": "This invitation was already used. Ask your coach for a new one."
        case "code_revoked": "Your coach withdrew this code. Ask for a new one."
        case "session_ended": "This session has ended. Nothing was shared."
        case "too_many_attempts": "Too many tries. Wait a minute, then try again."
        case "network": "Could not reach the server. Check the address and your connection."
        case APIError.invalidPendingReply, APIError.unexpectedResponse:
            "The server's answer could not be used by this app (\(e.code)). Ask your coach; the server and the app may need updating."
        default: "The server could not use this code (\(e.code)). Ask your coach."
        }
    }

    private func resetAnswers() {
        chosenAthlete = nil; participantLabel = ""; participantMarker = ""
        confirmedIdentity = false; consent.clear(); error = nil
    }

    /// Who the disclosure is being read for, as it will be sent.
    var consentIdentity: DisclosureConsent.Identity? {
        review?.identity(athleteId: chosenAthlete, label: participantLabel, marker: participantMarker,
                         confirmedInvitee: confirmedIdentity)
    }

    private func identityEdited() {
        if let id = consentIdentity { consent.identityChanged(to: id) }
    }

    /// Back from the disclosure to edit who is joining: the answers must be given again (#205).
    func backToIdentity() {
        consent.clear()
        step = .identity
    }

    // MARK: - Identity and disclosure

    var identityReady: Bool {
        guard let l = lookup else { return false }
        switch (l.kind, l.mode) {
        case (.invite, _): return confirmedIdentity
        case (.session_code, .roster): return chosenAthlete != nil
        case (.session_code, .participants):
            // The server's own rules (trimmed, 1–60 and 1–3 code points), before the disclosure or the location
            // permission, so a value the claim would refuse can be corrected here (#219).
            return ParticipantFields.problem(.label, participantLabel) == nil
                && ParticipantFields.problem(.marker, participantMarker) == nil
        }
    }

    /// What is wrong with a typed name or marker, shown beside that field; nil while it is fine or still untouched.
    func participantMessage(_ field: ParticipantFields.Field) -> String? {
        let text = field == .label ? participantLabel : participantMarker
        return ParticipantFields.message(field, text, edited: !text.isEmpty)
    }

    var needsAdultSelfTest: Bool { review?.needsAdultSelfTest ?? false }
    var disclosureReady: Bool {
        guard let id = consentIdentity else { return false }
        return consent.isValid(for: id, needsAdultSelfTest: needsAdultSelfTest)
    }

    /// The name on the pass before joining.
    var passName: String? {
        if let join { return join.credential.label }
        guard let l = lookup else { return nil }
        if let invitee = l.invitee { return invitee.label }
        if let id = chosenAthlete { return l.choices.first { $0.athleteId == id }?.label }
        let typed = ParticipantFields.trimmed(participantLabel)
        return typed.isEmpty ? nil : typed
    }

    var passMarker: String? {
        if let join { return join.credential.marker }
        guard let l = lookup else { return nil }
        if let invitee = l.invitee { return invitee.marker }
        if let id = chosenAthlete { return l.choices.first { $0.athleteId == id }?.jersey }
        let typed = ParticipantFields.trimmed(participantMarker)
        return typed.isEmpty ? nil : typed
    }

    var organization: String { join?.organization ?? lookup?.organization ?? "" }
    var sessionName: String { join?.credential.sessionName ?? lookup?.sessionName ?? "" }
    var isSynthetic: Bool { join?.credential.synthetic ?? lookup?.synthetic ?? false }

    // MARK: - Permissions, then claim

    func continueToPermissions() {
        // A demonstration-only join (a synthetic session on a real phone) asks for no location permission and
        // starts no sensor: it joins and shows the pass (#171).
        guard recordingMode.asksLocationPermission else { requestClaim(); return }
        switch permission.state {
        case .allowed: requestClaim()
        case .approximate: step = .permissions(.approximate)
        case .denied: step = .permissions(.denied)
        case .notAsked: step = .permissions(.explain)
        }
    }

    func askLocation() {
        permission.request { [weak self] state in
            guard let self else { return }
            switch state {
            case .allowed: self.requestClaim()
            case .approximate: self.step = .permissions(.approximate)
            case .denied, .notAsked: self.step = .permissions(.denied)
            }
        }
    }

    /// After the person changed Settings and came back.
    func recheckPermission() {
        if case .permissions = step { continueToPermissions() }
    }

    /// The heart rate for a position measured at `measuredAt` (#242): the strap's reading of that moment if it
    /// has one, else the watch's, else none (both bpm and source omitted). Never a reading taken later than the
    /// position, however late Core Location delivers it.
    func heartRate(for measuredAt: Date) -> (bpm: Double, source: String)? {
        HeartRateSources.pick(strap: strap.reading(at: measuredAt), watch: watch.reading(at: measuredAt))
    }

    /// The heart-rate row's words.
    var heartRateSummary: String {
        if strap.reading() != nil { return strap.status }
        if let w = watch.reading() { return "\(Int(w.bpm.rounded())) bpm · watch" }
        if strap.hasStrap { return strap.status }
        if watch.watch.wanted { return "Watch: " + watch.status }
        return "Add a strap or watch (optional)"
    }

    func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    private var enrollingDevice: EnrollingDevice {
        EnrollingDevice.iPhoneApp(model: device.model, simulatorBuild: Self.simulatorBuild)
    }

    /// The one transition into claiming (#213). The permission prompt's answer and a return from Settings can both
    /// get here: the first sets `claiming` at once, before any work is scheduled, and later calls do nothing. Only
    /// the current attempt's answer changes the screen; one that arrives after Cancel or a newer attempt is ignored.
    private func requestClaim() {
        switch step {
        case .disclosure, .permissions: break
        default: return
        }
        guard let review, let server, let identity = consentIdentity else { return }
        // Built from what the person reviewed and confirmed: this code, this person, this disclosure (#182, #205).
        let reviewed: ReviewedEnrollment
        do {
            reviewed = try ReviewedEnrollment(review: review, identity: identity, consent: consent)
        } catch {
            consent.clear()
            step = .disclosure
            return
        }
        guard let tag = claims.begin() else { return }
        step = .claiming
        let device = enrollingDevice
        Task {
            let result: Result<ClaimOutcome, APIError>
            do {
                result = .success(try await KineticsClient(server: server).claim(reviewed, device: device))
            } catch let e as APIError {
                result = .failure(e)
            } catch {
                result = .failure(APIError(status: nil, code: "network"))
            }
            guard self.claims.complete(tag), self.step == .claiming else { return }
            switch result {
            case .success(let outcome):
                self.handleClaim(outcome)
            case .failure(let e):
                self.step = .closed(e.code == "disclosure_changed"
                    ? "The coach's server has a newer description of what is shared. Start again to read it."
                    : Self.problemText(e))
            }
        }
    }

    private func handleClaim(_ outcome: ClaimOutcome) {
        switch outcome {
        case .enrolled(let credential):
            guard let server, let lookup else { return }
            // A pass that is already over, or whose end cannot be read, never reaches the Start button (#207).
            if let problem = credential.usability(now: Date()).problem {
                stopWaiting()
                step = .closed(problem)
                return
            }
            let saved = ActiveJoin(server: server.base, organization: lookup.organization, teamName: lookup.teamName,
                                   credential: credential)
            join = saved
            do {
                try CredentialStore.save(saved)
            } catch {
                // Start refuses without a saved state, and says why (#206); log the cause now.
                log.error("pass not saved: \(String(describing: error), privacy: .public)")
            }
            stopWaiting()
            step = .joined
        case .pending:
            // Only an initial claim answers pending here; the client has checked its token and deadline (#181).
            guard let wait = ApprovalWait(pending: outcome) else {
                step = .closed(Self.problemText(APIError(status: 202, code: APIError.invalidPendingReply)))
                return
            }
            waitingUntil = wait.deadline
            step = .waiting(match: wait.matchCode)
            startWaiting(wait)
        case .denied:
            stopWaiting()
            step = .closed("Your coach did not approve this phone. Your location was never shared. The coach's server keeps the request (the name you chose and this phone's type), like every join request.")
        case .expired:
            stopWaiting()
            step = .closed("The coach did not approve in time. Enter the session code again if you still need to join.")
        case .collected:
            stopWaiting()
            step = .closed("This join was already completed.")
        }
    }

    /// Polls for the coach's decision until the server's deadline (#214): backs off after failures, ends on a
    /// permanent error with an explanation, and ignores the answer of a wait that was cancelled or replaced.
    private func startWaiting(_ wait: ApprovalWait) {
        pollTask?.cancel()
        guard let server else { return }
        waitGeneration += 1
        let generation = waitGeneration
        let client = KineticsClient(server: server)
        pollTask = Task { [weak self] in
            let decision = await ApprovalWait.run(wait, client: client, now: { Date() },
                                                  sleep: { try await Task.sleep(for: .seconds($0)) })
            guard let self, generation == self.waitGeneration, case .waiting = self.step else { return }
            self.pollTask = nil
            switch decision {
            case .finished(let outcome): self.handleClaim(outcome)
            case .expired:
                self.step = .closed("The coach did not approve in time. Enter the session code again if you still need to join.")
            case .failed(let text): self.step = .closed(text)
            case .cancelled, .keepWaiting: break
            }
        }
    }

    private func stopWaiting() {
        waitGeneration += 1
        pollTask?.cancel(); pollTask = nil
        waitingUntil = nil
    }

    func cancelJoin() {
        stopWaiting()
        claims.cancelAll() // a claim still on its way changes nothing (#213)
        review = nil
        step = .start
    }

    // MARK: - Recording

    /// A phone records only real measurements into a real session; the Simulator only simulated ones into a
    /// synthetic session (labelled synthetic on every sample).
    var canRecordHere: Bool { recordingMode.usesSensors }
    /// How this phone takes part in the session looked up or joined (#171).
    var recordingMode: RecordingMode { RecordingMode(sessionSynthetic: isSynthetic, simulatorBuild: Self.simulatorBuild) }

    /// The pass can still start a recording now (#207). The Start button is enabled only then.
    var passUsable: Bool { join?.credential.usability(now: Date()).isUsable ?? false }

    /// While joined: a pass that expired (or never had a readable expiry) leaves for the "pass ended" screen.
    private func checkPassStillUsable() {
        guard step == .joined, let join, let problem = join.credential.usability(now: Date()).problem else { return }
        passUnusable(problem)
    }

    /// The pass cannot be used (#207): nothing is started, Bluetooth is off, the pass and any leftover files are
    /// removed, and the screen says why with a way to join again.
    private func passUnusable(_ problem: String) {
        log.notice("pass unusable at Start")
        passTimer?.cancel(); passTimer = nil
        stopEverything()
        join = nil
        error = nil
        CredentialStore.clear()
        eraseLeftovers()
        step = .passEnded(problem) // `step`'s observer turns Bluetooth off: no valid pass
    }

    func startRecording() {
        guard let join, let server, canRecordHere, !starting else { return }
        guard !join.durable.isStopped else { return } // stopped for good with this pass (#170)
        // At or after the pass's expiry, or with an expiry that cannot be read, nothing starts (#207).
        if let problem = join.credential.usability(now: Date()).problem { passUnusable(problem); return }
        starting = true
        error = nil
        Task {
            defer { starting = false }
            // The coach may have ended the session or removed this phone since it joined: ask before starting
            // location services (#204). Offline: start; the next answer from the server stops it if needed.
            let check = await KineticsClient(server: server).checkSession(credential: join.credential.credential)
            guard step == .joined else { return } // the person left meanwhile
            // The pass may have expired while the server was asked (#207).
            if let problem = join.credential.usability(now: Date()).problem { passUnusable(problem); return }
            if case .stop(let reason) = check {
                log.notice("not started: \(String(describing: reason), privacy: .public)")
                status = RecordingEngine.Status(phase: .stopped(reason))
                step = .recording
                finishRecording()
                return
            }
            var config = RecordingEngine.Config()
            config.simulatorBuild = Self.simulatorBuild
            let durable = join.durable
            guard var engine = RecordingEngine(credential: join.credential, startingSeq: durable.reservedSeq,
                                               config: config) else {
                passUnusable(PassUsability.invalidExpiry.problem ?? "")
                return
            }
            engine.setOnline(device.online, now: Date())
            engine.setBattery(device.battery)
            // Its own, verified directory before location starts; nothing is recorded where protection or backup
            // exclusion cannot be confirmed (#226, #230).
            let journal: RecordingJournal
            do {
                eraseLeftovers()
                journal = try RecordingStorage.freshJournal(for: join.credential)
            } catch {
                log.error("recording storage unavailable: \(String(describing: error), privacy: .public)")
                self.error = "Recording did not start: \(Self.storageText(error)). Nothing was recorded."
                return
            }
            let session = RecordingSession(engine: engine, client: KineticsClient(server: server),
                                           credential: join.credential.credential, journal: journal,
                                           durable: durable, store: KeychainStateStore(join: join))
            guard await session.start(now: Date()) else {
                if let problem = await session.stateProblem {
                    // Nothing started: the recording's state could not be saved, so it could not be stopped safely.
                    error = problem
                    return
                }
                status = await session.status
                self.journal = journal // its (empty) directory is erased with the receipt
                step = .recording
                finishRecording()
                return
            }
            resumed = false
            resumedText = ""
            storageProblem = nil
            lossNotice = nil
            let started = await session.engine
            begin(session, engine: started, journal: journal, join: join)
        }
    }

    /// Recording (or finishing an upload) with the readings kept on this phone as they are taken.
    private func begin(_ session: RecordingSession, engine: RecordingEngine, journal: RecordingJournal, join: ActiveJoin) {
        self.session = session
        self.journal = journal
        storageErased = nil
        joinedLaunch = .neverStarted
        locationRecovery = LocationStreamRecovery()
        locationNotice = nil
        status = engine.status
        engineRecording = engine.isRecording
        step = .recording
        // Whatever stops recording (the person, the server, the clock, the permission), the sensors and Bluetooth
        // go off once, at once, without waiting for an upload (#173, #240).
        Task {
            await session.onStop { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, self.session === session else { return } // only the current recording's stop
                    self.sensorsOff()
                }
            }
        }
        if engine.isRecording {
            recorder.start { [weak self] event in self?.locationEvent(event) }
            activity.start(RecordingActivityAttributes(organization: join.organization, sessionName: join.credential.sessionName,
                                                       synthetic: join.credential.synthetic),
                           RecordingActivityContent(status: status))
        }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                await self?.tick()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private func locationEvent(_ event: LocationRecorder.Event) {
        guard let session else { return }
        switch event {
        case .fix(let fix):
            locationRecovery.delivered() // the stream works: a later end may be restarted again
            locationNotice = nil
            if Self.simulatorIgnoresFix(fix, startedAt: status.startedAt) { return }
            // Chosen now, for the time the position was measured (#242).
            let hr = heartRate(for: fix.timestamp)
            Task {
                await session.fix(fix, hr: hr)
                await self.refresh()
            }
        case .permissionWithdrawn:
            sensorsOff() // at once, before anything is awaited
            Task {
                await session.stop(.permissionWithdrawn)
                await self.refresh()
                self.schedulePump()
            }
        case .stationary, .unavailable:
            break // temporary: the stream continues, and the band says "Waiting for GPS" after 10 s
        case .ended(let failure):
            // The stream ended by itself (#209): the recorder released everything. Restart a few times while
            // recording, then stop visibly; a stop the app asked for never gets here.
            log.notice("location stream ended: \(failure ?? "finished", privacy: .public)")
            switch locationRecovery.streamEnded(recording: engineRecording == true) {
            case .ignore:
                break
            case .restart(let delay):
                locationNotice = locationRecovery.notice
                restartLocation(after: delay, for: session)
            case .stop:
                locationNotice = nil
                sensorsOff()
                Task {
                    await session.stop(.locationUnavailable)
                    await self.refresh()
                    self.schedulePump()
                }
            }
        }
    }

    /// Starts Core Location again after `delay`, only for the same recording and only while it is still recording.
    private func restartLocation(after delay: TimeInterval, for current: RecordingSession) {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, self.session === current, self.engineRecording == true, !self.recorder.isRunning else { return }
            self.recorder.start { [weak self] event in self?.locationEvent(event) }
        }
    }

    private var ticks = 0

    /// About once a second: the expiry and GPS checks and the screen, never waiting for the network (#203).
    private func tick() async {
        guard let session else { return }
        ticks += 1
        if ticks % 10 == 0 {
            log.notice("tick \(self.ticks) phase=\(String(describing: self.status.phase)) recorded=\(self.status.recorded) sent=\(self.status.sent) queued=\(self.status.queued)")
        }
        await session.setBattery(device.battery)
        await session.tick()
        await refresh()
        schedulePump()
    }

    /// Starts an upload pass unless one is running. Its result reaches the screen through `refresh`.
    private func schedulePump() {
        guard pumpTask == nil, let session, step == .recording else { return }
        pumpTask = Task { [weak self] in
            await session.pump()
            guard let self else { return }
            self.pumpTask = nil
            await self.refresh()
        }
    }

    private func refresh() async {
        guard let session else { return }
        let engine = await session.engine
        guard session === self.session else { return } // a recording that is over changes nothing here (#226)
        // Sensors first: nothing below may delay turning them off, and nothing here ever turns them on (#203).
        if !engine.isRecording { sensorsOff() }
        status = engine.status
        let fileProblem = await session.storageProblem
        let stateProblem = await session.stateProblem
        // A write problem stays on screen until a later write repaired it (#222); a loss found at launch is shown
        // on its own line and stays (#235).
        storageProblem = fileProblem ?? stateProblem
        storage = RecordingStorage.usage(journal?.bytesOnDisk ?? 0)
        // The durable state (sequence reservation, stop) was written by the session; keep the copy in memory.
        let durable = await session.durable
        if var saved = join, saved.recording != durable {
            saved.recording = durable
            saved.nextSeq = durable.reservedSeq
            join = saved
        }
        activity.update(RecordingActivityContent(status: status))
        // Stopped and nothing left to send: the receipt.
        if case .stopped = status.phase, status.queued == 0 || !engine.mayStillSend {
            await session.eraseIfDone()
            finishRecording()
        }
    }

    /// Stops Core Location and the background session at once (the location indicator goes away). The pass stays
    /// in the Keychain until the upload is done, so an upload interrupted by the app closing can still finish.
    private func stopEverything() {
        if recorder.isRunning { recorder.stop() }
    }

    /// Recording stopped: location, the background session and Bluetooth off, before any upload is awaited (#240).
    private func sensorsOff() {
        stopEverything()
        engineRecording = false
        updateSensors()
    }

    /// The person confirmed Stop sharing: the sensors stop before anything is awaited; the upload of what is left
    /// continues on its own (#203).
    func stopSharing() {
        guard let session else { return }
        sensorsOff()
        Task {
            await session.stop(.stoppedByPerson)
            await refresh()
            schedulePump()
        }
    }

    /// Leave now, even with readings still on the phone (they are discarded and counted on the receipt).
    func finishNow() {
        guard let session else { finishRecording(); return }
        sensorsOff()
        // An upload on its way is not cancelled: its answer settles whether those readings reached the server, and
        // the receipt never calls them deleted without being sent while that is unknown (#208).
        Task {
            await session.finish()
            await refresh()
            finishRecording()
        }
    }

    private func finishRecording() {
        guard step == .recording else { return }
        log.notice("finished: phase=\(String(describing: self.status.phase))")
        ticker?.cancel(); ticker = nil
        // A pump still waiting for an answer is left to finish: the session is retired, so it sends nothing more,
        // and the answer only settles the receipt's counts (#208).
        sensorsOff()
        // The recording is over: its journal refuses every later write at once, whatever its actor still does,
        // and the actor ignores later answers and ticks (#226).
        journal?.retire()
        if let old = session { Task { await old.retire() } }
        CredentialStore.clear()
        retryErase()
        activity.end(RecordingActivityContent(status: status))
        step = .done
    }

    /// Whether this recording's files are confirmed gone (nil: nothing to delete yet). The receipt says they are
    /// gone only when this is true (#230).
    private(set) var storageErased: Bool?

    /// Deletes this recording's files, or says they could not be (and keeps trying when asked again).
    func retryErase() {
        guard let journal else { storageErased = true; return }
        do {
            try journal.erase()
            storageErased = true
            storageProblem = nil
        } catch {
            log.error("recording files not erased: \(String(describing: error), privacy: .public)")
            storageErased = false
            storageProblem = "Readings from this session could not be deleted from this phone (\(Self.storageText(error))). Try again."
        }
    }

    static func storageText(_ error: Error) -> String {
        (error as? RecordingStorageError)?.description ?? error.localizedDescription
    }

    /// Removes recordings left from earlier sessions (never one in use). A failure is logged and retried at the
    /// next launch or start.
    private func eraseLeftovers(except keep: URL? = nil) {
        do { try RecordingStorage.eraseAll(except: keep) } catch {
            log.error("old recording files not erased: \(String(describing: error), privacy: .public)")
        }
    }

    /// From the receipt or a closed screen: forget everything about this session.
    func reset() {
        ticker?.cancel(); ticker = nil
        pumpTask?.cancel(); pumpTask = nil
        stopEverything()
        // Retire the old recording before anything new can start: its late answers and ticks write nothing (#226).
        journal?.retire()
        if let old = session { Task { await old.retire() } }
        do { try journal?.erase() } catch {
            log.error("recording files not erased: \(String(describing: error), privacy: .public)")
        }
        session = nil
        engineRecording = nil
        storageErased = nil
        join = nil
        review = nil
        stopWaiting()
        claims.cancelAll()
        locationNotice = nil
        joinedLaunch = .neverStarted
        resumed = false
        resumedText = ""
        storageProblem = nil
        lossNotice = nil
        recoveryTask?.cancel(); recoveryTask = nil
        recoveryDeclined = false
        journal = nil
        status = RecordingEngine.Status(phase: .ready)
        CredentialStore.clear()
        eraseLeftovers()
        codeText = ""
        step = .start
    }
}
