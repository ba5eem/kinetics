import Network
import UIKit

/// The connection (any usable network path) and the battery level, for the status rows and the samples.
final class DeviceStatus {
    private let monitor = NWPathMonitor()
    private(set) var online = true
    var onChange: ((Bool) -> Void)?

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor in
                self?.online = online
                self?.onChange?(online)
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
