import Network
import UIKit

/// The connection (any usable network path) and the battery level, for the status rows and the samples.
///
/// `NWPathMonitor` reports every path update (an interface or route change, Wi-Fi to cellular, a changed
/// address) even while the phone stays online. Only a change of reachability is passed on, so a path update can
/// never bypass the upload's retry backoff or its sending interval (#216; `RecordingEngine.setOnline` also
/// ignores a repeated "online").
final class DeviceStatus {
    private let monitor = NWPathMonitor()
    private(set) var online = true
    var onChange: ((Bool) -> Void)?

    /// UI-test instrumentation, Simulator builds only (#234): `KINETICS_SIM_OFFLINE=1` in the launch environment
    /// makes this app instance behave as if it had no network, so readings stay on the phone for a known interval.
    /// Not compiled into a device build.
    nonisolated static var simulatedOffline: Bool {
        #if targetEnvironment(simulator)
        ProcessInfo.processInfo.environment["KINETICS_SIM_OFFLINE"] == "1"
        #else
        false
        #endif
    }

    init() {
        if Self.simulatedOffline { online = false }
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied && !DeviceStatus.simulatedOffline
            Task { @MainActor in
                guard let self, self.online != online else { return } // reachability unchanged: nothing to do
                self.online = online
                self.onChange?(online)
            }
        }
        monitor.start(queue: DispatchQueue(label: "kinetics.network"))
        UIDevice.current.isBatteryMonitoringEnabled = true
    }

    // Lives as long as the app; the monitor is never cancelled.

    /// 0…1, or nil when unknown (`batteryLevel` is -1 then, and in the Simulator).
    var battery: Double? {
        let level = UIDevice.current.batteryLevel
        return level < 0 ? nil : Double(level)
    }

    var model: String { UIDevice.current.model }
}
