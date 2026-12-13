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
    }

    // MARK: State the screens read

    var step: Step = .start {
        didSet {
            let inSession = step == .joined || step == .recording
            if inSession != (oldValue == .joined || oldValue == .recording) {
                strap.inSession(inSession)
                watch.inSession(inSession)
            }
        }
    }
    var serverText: String = UserDefaults.standard.string(forKey: "server") ?? ""
    var codeText: String = ""
    var error: String?
    private(set) var lookup: CodeLookup?
    private(set) var code = ""
    private(set) var server: ServerAddress?
    var chosenAthlete: String?
    var participantLabel = ""
    var participantMarker = ""
    var confirmedIdentity = false
    var agreed = false
    var adultSelfTest = false
    private(set) var join: ActiveJoin?
    private(set) var status = RecordingEngine.Status(phase: .ready)
    /// A recording on this phone was interrupted (the app was closed) and can be continued from the pass.
    private(set) var interrupted = false
    /// The recording continued by itself from what was kept on this phone after the app was closed (P08-M04).
    private(set) var resumed = false
    /// How much of this phone's storage the recording uses, and any problem writing it.
    private(set) var storage = ""
    private(set) var storageProblem: String?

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

    #if targetEnvironment(simulator)
    static let simulatorBuild = true
    #else
    static let simulatorBuild = false
    #endif

    init() {
        device.onChange = { [weak self] online in
            guard let self, let session = self.session else { return }
            Task { await session.setOnline(online); await self.refresh() }
        }
        if let saved = CredentialStore.load(), let expiry = saved.credential.expiry, expiry > Date() {
            join = saved
            server = ServerAddress(saved.server)
            log.notice("launch with a pass")
            if !restoreRecording(saved) {
                interrupted = true
                step = .joined
            }
        } else {
            CredentialStore.clear()
            RecordingStorage.erase()
        }
        // Property observers do not run in init: connect the remembered strap if this launch is in a session.
        strap.inSession(step == .joined || step == .recording)
        watch.inSession(step == .joined || step == .recording)
    }

    /// The app was closed (by the person or by iOS) while recording or uploading: continue from what was kept on
    /// this phone. A recording that had not stopped starts again by itself, with the next sequence number; one that
    /// had stopped only finishes its upload. Nothing is restored for another session or device.
    private func restoreRecording(_ saved: ActiveJoin) -> Bool {
        let journal = RecordingStorage.journal()
        guard let server, let loaded = try? journal.load(),
              loaded.snapshot.sessionId == saved.credential.sessionId,
              loaded.snapshot.deviceId == saved.credential.deviceId,
              loaded.snapshot.startedAt != nil else {
            RecordingStorage.erase()
            return false
        }
        var config = RecordingEngine.Config()
        config.simulatorBuild = Self.simulatorBuild
        var engine = RecordingEngine(restoring: loaded.snapshot, queue: loaded.queue, now: Date(), config: config)
        engine.setOnline(device.online, now: Date())
        engine.setBattery(device.battery)
        if loaded.unreadableLines > 0 {
            storageProblem = "\(Format.readings(loaded.unreadableLines)) could not be read back after the app closed and are lost."
        }
        resumed = true
        log.notice("restored: recording=\(engine.isRecording) waiting=\(loaded.queue.count) unreadable=\(loaded.unreadableLines)")
        begin(engine, journal: journal, join: saved, server: server)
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
        serverText = link.server.absoluteString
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
        confirmedIdentity = false; agreed = false; adultSelfTest = false; error = nil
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
    var disclosureReady: Bool { agreed && (!needsAdultSelfTest || adultSelfTest) }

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
            try? CredentialStore.save(saved)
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
        guard let join, let server, canRecordHere else { return }
        var config = RecordingEngine.Config()
        config.simulatorBuild = Self.simulatorBuild
        guard var engine = RecordingEngine(credential: join.credential, startingSeq: join.nextSeq, config: config) else { return }
        engine.setOnline(device.online, now: Date())
        engine.setBattery(device.battery)
        guard engine.start(now: Date()) else {
            status = engine.status
            step = .recording
            finishRecording()
            return
        }
        RecordingStorage.erase()
        resumed = false
        storageProblem = nil
        begin(engine, journal: RecordingStorage.journal(), join: join, server: server)
    }

    /// Recording (or finishing an upload) with the readings kept on this phone as they are taken.
    private func begin(_ engine: RecordingEngine, journal: RecordingJournal, join: ActiveJoin, server: ServerAddress) {
        let session = RecordingSession(engine: engine, client: KineticsClient(server: server),
                                       credential: join.credential.credential, journal: journal)
        self.session = session
        self.journal = journal
        interrupted = false
        status = engine.status
        step = .recording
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
            Task {
                await session.stop(.permissionWithdrawn)
                await self.refresh()
            }
        case .stationary, .unavailable:
            break
        }
    }

    private var ticks = 0

    private func tick() async {
        guard let session else { return }
        ticks += 1
        if ticks % 10 == 0 {
            log.notice("tick \(self.ticks) phase=\(String(describing: self.status.phase)) recorded=\(self.status.recorded) sent=\(self.status.sent) queued=\(self.status.queued)")
        }
        await session.setBattery(device.battery)
        await session.tick()
        await session.pump()
        await refresh()
    }

    private func refresh() async {
        guard let session else { return }
        let engine = await session.engine
        status = engine.status
        if let problem = await session.storageProblem { storageProblem = problem }
        storage = RecordingStorage.usage(journal?.bytesOnDisk ?? 0)
        if var saved = join, saved.nextSeq != engine.nextSequence {
            saved.nextSeq = engine.nextSequence
            join = saved
            try? CredentialStore.save(saved)
        }
        if !engine.isRecording { stopEverything() }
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

    /// The person confirmed Stop sharing.
    func stopSharing() {
        guard let session else { return }
        Task {
            await session.stop(.stoppedByPerson)
            await session.pump()
            await refresh()
        }
    }

    /// Leave now, even with readings still on the phone (they are discarded and counted on the receipt).
    func finishNow() {
        guard let session else { finishRecording(); return }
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
        stopEverything()
        CredentialStore.clear()
        RecordingStorage.erase()
        journal = nil
        activity.end(RecordingActivityContent(status: status))
        step = .done
    }

    /// From the receipt or a closed screen: forget everything about this session.
    func reset() {
        session = nil
        join = nil
        lookup = nil
        interrupted = false
        resumed = false
        storageProblem = nil
        journal = nil
        status = RecordingEngine.Status(phase: .ready)
        CredentialStore.clear()
        RecordingStorage.erase()
        codeText = ""
        step = .start
    }
}
