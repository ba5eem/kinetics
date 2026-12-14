import CoreLocation
import KineticsCore

/// Core Location for one recording (D-045): When In Use authorization only, `CLLocationUpdate.liveUpdates(.fitness)`
/// with a `CLServiceSession` held for the recording, and a `CLBackgroundActivitySession` so updates continue with
/// the screen locked. Everything starts from the foreground when the person taps Start and stops at once on any
/// stop, which removes the system's location indicator.
///
/// The update stream can also end by itself, by finishing or by throwing (#209). That is reported as `.ended`, and
/// the recorder is then not running (its task and sessions are released), so it can be started again; a stop the
/// app asked for (`stop()`) never reports `.ended`. A temporary "location unavailable" keeps the stream.
final class LocationRecorder {
    nonisolated enum Event: Sendable {
        case fix(LocationFix)
        /// Location permission was withdrawn, or reduced to approximate, while recording.
        case permissionWithdrawn
        /// The device reports it is standing still: Core Location pauses updates by itself (never stop them).
        case stationary(Bool)
        /// Temporarily no position; the stream continues.
        case unavailable
        /// The stream ended without `stop()` (finished, or failed with the error's description). The recorder has
        /// already released everything; the owner decides whether to start it again (`LocationStreamRecovery`).
        case ended(failure: String?)
    }

    /// The events of one subscription. The app uses Core Location; adapter tests inject a stream that throws or
    /// finishes.
    typealias Source = () -> AsyncThrowingStream<Event, Error>

    private var updates: Task<Void, Never>?
    private var service: CLServiceSession?
    private var background: CLBackgroundActivitySession?
    private let source: Source
    private let holdsSessions: Bool
    /// Tags the current subscription, so a finished older one can never release a newer one.
    private var generation = 0

    /// `holdsSessions`: create the service and background sessions (false only in adapter tests).
    init(source: Source? = nil, holdsSessions: Bool = true) {
        self.source = source ?? Self.coreLocation()
        self.holdsSessions = holdsSessions
    }

    var isRunning: Bool { updates != nil }

    func start(onEvent: @escaping (Event) -> Void) {
        guard updates == nil else { return }
        if holdsSessions {
            service = CLServiceSession(authorization: .whenInUse)
            background = CLBackgroundActivitySession()
        }
        generation += 1
        let current = generation
        let stream = source()
        updates = Task { [weak self] in
            var failure: String?
            do {
                for try await event in stream {
                    if Task.isCancelled { break }
                    onEvent(event)
                }
            } catch {
                failure = String(describing: error)
            }
            // A stop the app asked for cancelled this task and already released everything: nothing to report.
            guard !Task.isCancelled, let self, self.generation == current else { return }
            self.release()
            onEvent(.ended(failure: failure))
        }
    }

    func stop() {
        generation += 1
        updates?.cancel()
        release()
    }

    private func release() {
        updates = nil
        background?.invalidate(); background = nil
        service?.invalidate(); service = nil
    }

    /// Core Location's live updates as events.
    static func coreLocation() -> Source {
        {
            AsyncThrowingStream { continuation in
                let manager = CLLocationManager()
                let task = Task {
                    do {
                        for try await update in CLLocationUpdate.liveUpdates(.fitness) {
                            if Task.isCancelled { break }
                            if update.authorizationDenied || update.authorizationDeniedGlobally || update.accuracyLimited {
                                continuation.yield(.permissionWithdrawn)
                                continue
                            }
                            continuation.yield(.stationary(update.stationary))
                            if update.locationUnavailable { continuation.yield(.unavailable) }
                            if let location = update.location {
                                continuation.yield(.fix(LocationFix(location, reduced: manager.accuracyAuthorization == .reducedAccuracy)))
                            }
                        }
                        continuation.finish()
                    } catch {
                        continuation.finish(throwing: error)
                    }
                }
                continuation.onTermination = { _ in task.cancel() }
            }
        }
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
