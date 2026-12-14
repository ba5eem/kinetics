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
        /// The pass or the recording kept on this phone exists but cannot be read now (for example before the
        /// first unlock after a restart). Nothing is erased, recorded or sent until a retry reads it, or the person
        /// discards it (#224).
        case storageUnavailable(String)
    }

    // MARK: State the screens read

    var step: Step = .start {
        didSet { if step != oldValue { updateSensors() } }
    }
    var serverText: String = UserDefaults.standard.string(forKey: "server") ?? ""
    var codeText: String = ""
    var error: String?
    private(set) var lookup: CodeLookup?
    private(set) var code = ""
    private(set) var server: ServerAddress?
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
    /// A recording on this phone was interrupted (the app was closed) and can be continued from the pass.
    private(set) var interrupted = false
    /// The recording continued by itself from what was kept on this phone after the app was closed (P08-M04).
    private(set) var resumed = false
    /// How much of this phone's storage the recording uses, and any problem writing it.
    private(set) var storage = ""
    private(set) var storageProblem: String?
    /// Readings lost on disk before this launch (shown with any current storage problem).
    private var lossNotice: String?

    // MARK: Collaborators

    private let permission = LocationPermission()
    private let recorder = LocationRecorder()
    private let device = DeviceStatus()
    private let activity = LiveActivityController()
    /// The optional heart-rate strap (P08-M05).
    let strap = StrapController()
    /// Optional heart rate from an Apple Watch (P08-M07).
    let watch = WatchController()
    /// Whether the Lock Screen Live Activity is shown (or why not).
    var lockScreen: String { activity.shown }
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
                                                recording: recording, now: Date())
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
        guard let session else { return }
        let authorization = Self.authorization(permission.state)
        Task {
            await session.reconcile(authorization: authorization)
            await self.refresh()
            self.schedulePump()
        }
    }

    /// Reads the pass and the recording kept on this phone. A pass or files that exist but cannot be read now are
    /// kept untouched (#224); only a genuinely absent or expired pass clears what is on the phone.
    private func restoreAtLaunch() {
        let saved: ActiveJoin?
        do {
            saved = try CredentialStore.load()
        } catch {
            log.error("pass unreadable at launch: \(String(describing: error), privacy: .public)")
            step = .storageUnavailable(Self.unavailableText(error))
            return
        }
        guard let saved, let expiry = saved.credential.expiry, expiry > Date() else {
            CredentialStore.clear()
            eraseLeftovers()
            return
        }
        join = saved
        server = ServerAddress(saved.server)
        log.notice("launch with a pass")
        if !restoreRecording(saved) {
            if saved.durable.isStopped {
                // Stopped for good and nothing left on the phone: this pass cannot record again (#170).
                CredentialStore.clear()
                join = nil
                step = .start
            } else {
                interrupted = saved.durable.recording != .notStarted
                step = .joined
            }
        }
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
    /// had stopped only finishes its upload. Nothing is restored for another session or device. Returns false when
    /// there is no recording to continue; files that cannot be read leave the storage problem screen (#224).
    private func restoreRecording(_ saved: ActiveJoin) -> Bool {
        let journal: RecordingJournal
        let loaded: RecordingJournal.Loaded?
        do {
            // This pass's own directory, provisioned and verified; never a fallback location (#226, #230).
            journal = try RecordingStorage.journal(for: saved.credential)
            loaded = try journal.load()
        } catch {
            log.error("recording unreadable at launch: \(String(describing: error), privacy: .public)")
            step = .storageUnavailable(Self.unavailableText(error))
            return true
        }
        guard let server, let loaded,
              loaded.snapshot.sessionId == saved.credential.sessionId,
              loaded.snapshot.deviceId == saved.credential.deviceId,
              loaded.snapshot.startedAt != nil else {
            do { try journal.erase() } catch {
                log.error("recording files not erased: \(String(describing: error), privacy: .public)")
            }
            eraseLeftovers()
            return false
        }
        eraseLeftovers(except: journal.directory)
        var config = RecordingEngine.Config()
        config.simulatorBuild = Self.simulatorBuild
        let durable = saved.durable
        // Recording continues only when both the journal and the pass say it was active (#170, #222).
        var engine = RecordingEngine(restoring: loaded.snapshot, queue: loaded.queue, now: Date(),
                                     durable: durable.recording, minimumNextSeq: durable.reservedSeq, config: config)
        engine.setOnline(device.online, now: Date())
        engine.setBattery(device.battery)
        if loaded.unreadableLines > 0 {
            lossNotice = "\(Format.readings(loaded.unreadableLines)) could not be read back after the app closed and are lost."
            storageProblem = lossNotice
        }
        resumed = true
        log.notice("restored: recording=\(engine.isRecording) waiting=\(loaded.queue.count) unreadable=\(loaded.unreadableLines)")
        let session = RecordingSession(engine: engine, client: KineticsClient(server: server),
                                       credential: saved.credential.credential, journal: journal,
                                       durable: durable, store: KeychainStateStore(join: saved))
        begin(session, engine: engine, journal: journal, join: saved)
        return true
    }

    // MARK: - Code

    var codeIsWellFormed: Bool { EnrollmentCode.shapeOK(codeText) && ServerAddress(normalizedServer) != nil }

    private var normalizedServer: URL {
        var text = serverText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.contains("://") { text = "https://" + text }
        while text.hasSuffix("/") { text.removeLast() }
        return URL(string: text) ?? URL(string: "invalid:")!
    }

    func scanned(_ payload: String) {
        guard step == .scan else { return }
        guard let link = EnrollmentCode.parseLink(payload) else {
            step = .codeProblem("That QR code is not a Kinetics join code. Ask your coach to show the session's code.")
            return
        }
        serverText = link.server.base.absoluteString
        codeText = EnrollmentCode.format(link.code)
        Task { await lookUp() }
    }

    func lookUp() async {
        guard let address = ServerAddress(normalizedServer) else {
            step = .codeProblem("The server address must start with https:// (your coach can tell you the address).")
            return
        }
        server = address
        code = EnrollmentCode.normalize(codeText)
        step = .lookingUp
        do {
            let found = try await KineticsClient(server: address).lookup(code: code)
            lookup = found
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
        default: "The server could not use this code (\(e.code)). Ask your coach."
        }
    }

    private func resetAnswers() {
        chosenAthlete = nil; participantLabel = ""; participantMarker = ""
        confirmedIdentity = false; consent.clear(); error = nil
    }

    /// Who the disclosure is being read for, as it will be sent.
    var consentIdentity: DisclosureConsent.Identity? {
        guard let l = lookup else { return nil }
        let participants = l.kind == .session_code && l.mode == .participants
        return DisclosureConsent.Identity(code: code, disclosureVersion: l.disclosure.version,
                                          athleteId: l.kind == .session_code && l.mode == .roster ? chosenAthlete : nil,
                                          label: participants ? participantLabel : "",
                                          marker: participants ? participantMarker : "",
                                          confirmedInvitee: l.kind == .invite && confirmedIdentity)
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
            return !participantLabel.trimmingCharacters(in: .whitespaces).isEmpty
                && !participantMarker.trimmingCharacters(in: .whitespaces).isEmpty
        }
    }

    var needsAdultSelfTest: Bool { lookup.map { $0.mode == .participants && !$0.synthetic } ?? false }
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
        let typed = participantLabel.trimmingCharacters(in: .whitespaces)
        return typed.isEmpty ? nil : typed
    }

    var passMarker: String? {
        if let join { return join.credential.marker }
        guard let l = lookup else { return nil }
        if let invitee = l.invitee { return invitee.marker }
        if let id = chosenAthlete { return l.choices.first { $0.athleteId == id }?.jersey }
        let typed = participantMarker.trimmingCharacters(in: .whitespaces)
        return typed.isEmpty ? nil : typed
    }

    var organization: String { join?.organization ?? lookup?.organization ?? "" }
    var sessionName: String { join?.credential.sessionName ?? lookup?.sessionName ?? "" }
    var isSynthetic: Bool { join?.credential.synthetic ?? lookup?.synthetic ?? false }

    // MARK: - Permissions, then claim

    func continueToPermissions() {
        switch permission.state {
        case .allowed: Task { await claim() }
        case .approximate: step = .permissions(.approximate)
        case .denied: step = .permissions(.denied)
        case .notAsked: step = .permissions(.explain)
        }
    }

    func askLocation() {
        permission.request { [weak self] state in
            guard let self else { return }
            switch state {
            case .allowed: Task { await self.claim() }
            case .approximate: self.step = .permissions(.approximate)
            case .denied, .notAsked: self.step = .permissions(.denied)
            }
        }
    }

    /// After the person changed Settings and came back.
    func recheckPermission() {
        if case .permissions = step { continueToPermissions() }
    }

    /// The heart rate for a reading taken now: the strap's if it has a current value, else the watch's, else none.
    func heartRate() -> (bpm: Double, source: String)? {
        HeartRateSources.pick(strap: strap.reading(), watch: watch.reading())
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
        EnrollingDevice(clientKind: .ios_app,
                        clientLabel: "\(device.model) · Kinetics app\(Self.simulatorBuild ? " (Simulator)" : "")",
                        capabilities: .init(position: true, speed: true, heading: true, hr: true, battery: !Self.simulatorBuild),
                        expectedIntervalS: 1)
    }

    func claim() async {
        guard let l = lookup, let server else { return }
        // The answers must still belong to the person being submitted (#205).
        guard disclosureReady else { consent.clear(); step = .disclosure; return }
        step = .claiming
        var participant: Participant?
        if l.kind == .session_code && l.mode == .participants {
            participant = Participant(label: participantLabel.trimmingCharacters(in: .whitespaces),
                                      marker: participantMarker.trimmingCharacters(in: .whitespaces))
        }
        let request = ClaimRequest(code: code, disclosureVersion: l.disclosure.version, adultSelfTest: adultSelfTest,
                                   athleteId: l.kind == .session_code && l.mode == .roster ? chosenAthlete : nil,
                                   participant: participant, device: enrollingDevice)
        do {
            handle(try await KineticsClient(server: server).claim(request))
        } catch let e as APIError {
            step = .closed(e.code == "disclosure_changed"
                ? "The coach's server has a newer description of what is shared. Start again to read it."
                : Self.problemText(e))
        } catch {
            step = .closed(Self.problemText(APIError(status: nil, code: "network")))
        }
    }

    private func handle(_ outcome: ClaimOutcome) {
        switch outcome {
        case .enrolled(let credential):
            guard let server, let lookup else { return }
            let saved = ActiveJoin(server: server.base, organization: lookup.organization, teamName: lookup.teamName,
                                   credential: credential)
            join = saved
            do {
                try CredentialStore.save(saved)
            } catch {
                // Start refuses without a saved state, and says why (#206); log the cause now.
                log.error("pass not saved: \(String(describing: error), privacy: .public)")
            }
            pollTask?.cancel(); pollTask = nil
            step = .joined
        case .pending(let token, let match, _):
            step = .waiting(match: match)
            if let token { poll(token) }
        case .denied: step = .closed("Your coach did not approve this phone. Nothing was shared.")
        case .expired: step = .closed("The coach did not approve in time. Enter the session code again if you still need to join.")
        case .collected: step = .closed("This join was already completed.")
        }
    }

    private func poll(_ token: String) {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard let self, let server = self.server, case .waiting = self.step else { return }
                if let outcome = try? await KineticsClient(server: server).poll(token: token) {
                    if case .pending = outcome { continue }
                    self.handle(outcome)
                    return
                }
            }
        }
    }

    func cancelJoin() {
        pollTask?.cancel(); pollTask = nil
        lookup = nil
        step = .start
    }

    // MARK: - Recording

    /// A phone records only real measurements into a real session; the Simulator only simulated ones into a
    /// synthetic session (labelled synthetic on every sample).
    var canRecordHere: Bool { isSynthetic == Self.simulatorBuild }

    func startRecording() {
        guard let join, let server, canRecordHere, !starting else { return }
        guard !join.durable.isStopped else { return } // stopped for good with this pass (#170)
        starting = true
        error = nil
        Task {
            defer { starting = false }
            // The coach may have ended the session or removed this phone since it joined: ask before starting
            // location services (#204). Offline: start; the next answer from the server stops it if needed.
            let check = await KineticsClient(server: server).checkSession(credential: join.credential.credential)
            guard step == .joined else { return } // the person left meanwhile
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
                                               config: config) else { return }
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
        interrupted = false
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
            Task {
                await session.fix(fix, hr: self.heartRate())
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
            break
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
        // A write problem stays on screen until a later write repaired it (#222).
        storageProblem = fileProblem ?? stateProblem ?? lossNotice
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
        pumpTask?.cancel(); pumpTask = nil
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
        pumpTask?.cancel(); pumpTask = nil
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
        lookup = nil
        interrupted = false
        resumed = false
        storageProblem = nil
        lossNotice = nil
        journal = nil
        status = RecordingEngine.Status(phase: .ready)
        CredentialStore.clear()
        eraseLeftovers()
        codeText = ""
        step = .start
    }
}
