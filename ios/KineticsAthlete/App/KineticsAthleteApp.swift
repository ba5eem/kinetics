import SwiftUI

@main
struct KineticsAthleteApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
        .onChange(of: phase) { _, now in log.notice("scene \(String(describing: now))") }
    }
}
