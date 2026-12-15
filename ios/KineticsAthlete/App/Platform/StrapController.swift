import Foundation
import Observation
import KineticsCore

/// The heart-rate strap for the screens (P08-M05, D-049): the rules are `HeartRateStrap` in KineticsCore; this
/// connects them to Core Bluetooth (or, in the Simulator, the simulated strap) and remembers the chosen strap on
/// this phone (its Bluetooth identifier and name only, in UserDefaults). Bluetooth is not touched — and its
/// permission not asked — until the person opens the strap screen, or a strap was chosen before.
@Observable
final class StrapController {
    private(set) var strap: HeartRateStrap
    /// Updated every second while connected so "No reading for 5 s" stays true, and at every event.
    private(set) var now = Date()
    private let radio: StrapRadio
    private var started = false
    /// The one-second timer, only while the rules have periodic work (`HeartRateStrap.wantsTicks`, #251): at most
    /// one at a time, released when idle (no search, nothing listed, no retry, not connected).
    private var timer: Timer?
    /// The strap screen is open: only there does forgetting a strap search for another (#247).
    private var screenOpen = false

    static let idKey = "strap.id", nameKey = "strap.name"

    init() {
        var config = HeartRateStrap.Config()
        config.simulated = AppModel.simulatorBuild
        let remembered = UserDefaults.standard.string(forKey: Self.idKey).map {
            (id: $0, name: UserDefaults.standard.string(forKey: Self.nameKey))
        }
        // Paused, and the session not known yet: links iOS restores wait until the app says whether a session
        // allows Bluetooth (#241).
        strap = HeartRateStrap(config: config, remembered: remembered, paused: true, sessionKnown: false)
        radio = AppModel.simulatorBuild ? SimulatedStrapRadio() : CoreBluetoothStrapRadio()
        radio.onEvent = { [weak self] event in self?.handle(event) }
        if remembered != nil { start() }
    }

    var hasStrap: Bool { strap.chosenID != nil }
    /// The chosen strap's name with its tag, so it is recognized again on this phone (#248).
    var chosenTitle: String {
        guard let id = strap.chosenID else { return StrapText.name(nil) }
        return "\(StrapText.name(strap.chosenName)) · tag \(StrapText.tag(id))"
    }
    var status: String { StrapText.status(strap, now: now) }
    var details: String { StrapText.details(strap) }

    /// The heart rate for a sample taken now, or nil.
    func reading() -> (bpm: Double, source: String)? { strap.reading(now: Date()) }

    /// The heart rate for a position measured at `measuredAt`, or nil (#242).
    func reading(at measuredAt: Date) -> (bpm: Double, source: String)? { strap.reading(at: measuredAt, now: Date()) }

    /// What the person can do about the strap's state (#243, #244), with accessible titles.
    var actions: [StrapText.Action] { StrapText.actions(strap) }

    /// "Try this strap again": the check starts over on the current connection.
    func retryCheck() { perform(strap.retryCheck(now: Date())) }

    /// "Choose another strap": forget this one and search for others.
    func chooseAnother() {
        forget()
        search()
    }

    /// Creates the Bluetooth manager. The timer is separate and follows the work (#251).
    func start() {
        guard !started else { return }
        started = true
        radio.start()
    }

    func search() {
        start()
        perform(strap.search(now: Date()))
    }

    func stopSearching() { perform(strap.stopSearching()) }

    /// The strap screen appeared: search when no strap is chosen (#247).
    func screenAppeared() {
        screenOpen = true
        if !hasStrap { search() }
    }

    /// The strap screen was dismissed: any search ends with it (#247).
    func screenDisappeared() {
        screenOpen = false
        stopSearching()
    }

    /// "Stop using this strap" on the strap screen: forget it, and, since the screen stays open, search for
    /// another one at once (#247). Outside a session the search does not start and the screen says why.
    func stopUsing() {
        forget()
        if screenOpen { search() }
    }

    /// The app returned to the foreground: a running search is refreshed at once (#246).
    func foregrounded() { perform(strap.foregrounded(now: Date())) }

    /// A session allows Bluetooth (a valid joined pass, or recording; `SensorEligibility`): connect the remembered
    /// strap. Otherwise stop any scan, drop the nearby list and pending retries, and disconnect it (#240). Called
    /// whenever the eligibility may have changed; repeated calls change nothing.
    func inSession(_ yes: Bool) {
        if yes, hasStrap { start() }
        perform(yes ? strap.resume() : strap.pause())
    }

    func choose(_ d: HeartRateStrap.Discovered) {
        perform(strap.choose(id: d.id, name: d.name, now: Date()))
        UserDefaults.standard.set(d.id, forKey: Self.idKey)
        UserDefaults.standard.set(d.name, forKey: Self.nameKey)
    }

    func forget() {
        perform(strap.forget())
        UserDefaults.standard.removeObject(forKey: Self.idKey)
        UserDefaults.standard.removeObject(forKey: Self.nameKey)
    }

    private func handle(_ event: HeartRateStrap.Event) {
        let before = strap.reconnects
        perform(strap.handle(event, now: Date()))
        now = Date()
        if strap.reconnects != before { log.notice("strap lost, reconnecting (\(self.strap.reconnects))") }
        if case .connected(true) = strap.phase, case .characteristics = event { log.notice("strap ready") }
    }

    private func tick() {
        now = Date()
        perform(strap.tick(now: now))
    }

    private func perform(_ commands: [HeartRateStrap.Command]) {
        for c in commands { radio.perform(c) }
        // Peripherals the rules no longer need are released (#250), and the timer follows the work (#251).
        radio.retainOnly(strap.peripheralsInUse)
        updateTimer()
    }

    private func updateTimer() {
        if strap.wantsTicks {
            guard timer == nil else { return } // never a second timer
            timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.tick() }
            }
        } else if let t = timer {
            t.invalidate()
            timer = nil
        }
    }
}
