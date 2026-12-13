// swift-tools-version: 6.0
// KineticsCore: the platform-independent part of the Kinetics iPhone app (P08-M01, D-045, docs/ios/architecture.md).
// Foundation only, so the wire format, enrollment, sample mapping and the recording gate are unit-tested on Linux
// in CI. The app target (SwiftUI, Core Location, Core Bluetooth) is built with Xcode on macOS and is not in this package.
import PackageDescription

let package = Package(
    name: "KineticsCore",
    platforms: [.iOS(.v18), .macOS(.v15), .watchOS(.v11)],
    products: [
        .library(name: "KineticsCore", targets: ["KineticsCore"]),
    ],
    targets: [
        .target(name: "KineticsCore"),
        .testTarget(
            name: "KineticsCoreTests",
            dependencies: ["KineticsCore"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
