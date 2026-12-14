import CoreLocation
import KineticsCore

/// Core Location for one recording (D-045): When In Use authorization only, `CLLocationUpdate.liveUpdates(.fitness)`
/// with a `CLServiceSession` held for the recording, and a `CLBackgroundActivitySession` so updates continue with
/// the screen locked. Everything starts from the foreground when the person taps Start and stops at once on any
/// stop, which removes the system's location indicator.
final class LocationRecorder {
    enum Event {
        case fix(LocationFix)
        /// Location permission was withdrawn, or reduced to approximate, while recording.
        case permissionWithdrawn
        /// The device reports it is standing still: Core Location pauses updates by itself (never stop them).
        case stationary(Bool)
        case unavailable
    }

    private var updates: Task<Void, Never>?
    private var service: CLServiceSession?
    private var background: CLBackgroundActivitySession?
    private let manager = CLLocationManager()

    var isRunning: Bool { updates != nil }

    func start(onEvent: @escaping (Event) -> Void) {
        guard updates == nil else { return }
        service = CLServiceSession(authorization: .whenInUse)
        background = CLBackgroundActivitySession()
        let manager = manager
        updates = Task {
            do {
                for try await update in CLLocationUpdate.liveUpdates(.fitness) {
                    if Task.isCancelled { break }
                    if update.authorizationDenied || update.authorizationDeniedGlobally || update.accuracyLimited {
                        onEvent(.permissionWithdrawn)
                        continue
                    }
                    onEvent(.stationary(update.stationary))
                    if update.locationUnavailable { onEvent(.unavailable) }
                    if let location = update.location {
                        onEvent(.fix(LocationFix(location, reduced: manager.accuracyAuthorization == .reducedAccuracy)))
                    }
                }
            } catch {
                onEvent(.unavailable)
            }
        }
    }

    func stop() {
        updates?.cancel(); updates = nil
        background?.invalidate(); background = nil
        service?.invalidate(); service = nil
    }
}

extension LocationFix {
    /// Copies a `CLLocation` into plain values for KineticsCore's mapping (negative = unknown, kept as such).
    init(_ l: CLLocation, reduced: Bool) {
        self.init(timestamp: l.timestamp, latitude: l.coordinate.latitude, longitude: l.coordinate.longitude,
                  horizontalAccuracy: l.horizontalAccuracy, speed: l.speed, speedAccuracy: l.speedAccuracy,
                  course: l.course, courseAccuracy: l.courseAccuracy,
                  isSimulatedBySoftware: l.sourceInformation?.isSimulatedBySoftware ?? false,
                  isReducedAccuracy: reduced)
    }
}

/// Location permission, asked in the foreground after the app explains why (D-046: one Continue, then the
/// system's prompt).
final class LocationPermission: NSObject, CLLocationManagerDelegate {
    enum State: Equatable { case notAsked, allowed, approximate, denied }

    private let manager = CLLocationManager()
    private var waiting: ((State) -> Void)?
    /// Every change, also while recording with no fixes arriving (#173).
    var onChange: ((State) -> Void)?

    override init() {
        super.init()
        manager.delegate = self
    }

    var state: State {
        switch manager.authorizationStatus {
        case .notDetermined: .notAsked
        case .authorizedWhenInUse, .authorizedAlways:
            manager.accuracyAuthorization == .fullAccuracy ? .allowed : .approximate
        default: .denied
        }
    }

    /// Shows the system prompt if it has not been answered; calls back with the answer.
    func request(_ done: @escaping (State) -> Void) {
        guard state == .notAsked else { done(state); return }
        waiting = done
        manager.requestWhenInUseAuthorization()
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            self.onChange?(self.state)
            guard self.state != .notAsked, let done = self.waiting else { return }
            self.waiting = nil
            done(self.state)
        }
    }
}
