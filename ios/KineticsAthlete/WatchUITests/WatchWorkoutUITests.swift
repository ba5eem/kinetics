import XCTest

/// The watch app in the watchOS Simulator (P08-M07). It starts a real HealthKit workout session there. Workout
/// mirroring to the iPhone does not run in the Simulator (Apple), so the iPhone end is not part of this test, and the
/// heart-rate values the Simulator gives, if any, are synthetic.
final class WatchWorkoutUITests: XCTestCase {
    func testAWorkoutStartsMeasuresAndStops() throws {
        let app = XCUIApplication()
        app.launch()
        let status = app.staticTexts["watch-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 30))
        attach(app, "w1-idle")
        let start = app.buttons["watch-start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()

        // HealthKit asks for permission the first time. Its sheet is not part of this app's elements on every
        // version, so try the app and the system, and record what was there.
        let stop = app.buttons["watch-stop"]
        // The sheet is shown by the system (Carousel), not by this app (seen in CI).
        let carousel = XCUIApplication(bundleIdentifier: "com.apple.Carousel")
        let deadline = Date().addingTimeInterval(150)
        var tapped: [String] = []
        while !stop.exists && Date() < deadline {
            if let label = tapPermission(in: carousel) {
                tapped.append(label)
            }
            _ = stop.waitForExistence(timeout: 4)
        }
        print("permission buttons tapped: \(tapped)")
        if !stop.exists {
            print(app.debugDescription)
            print(carousel.debugDescription)
        }
        attach(app, "w2-after-start")
        XCTAssertTrue(stop.exists, "the workout did not start: \(status.label)")

        // Measuring, or a value if the Simulator gives one (synthetic).
        let gotValue = NSPredicate(format: "label CONTAINS 'bpm'")
        let measured = expectation(for: gotValue, evaluatedWith: status)
        let outcome = XCTWaiter().wait(for: [measured], timeout: 60)
        print("watch status after 60 s: \(status.label) (value: \(outcome == .completed))")
        attach(app, "w3-running")

        stop.tap()
        XCTAssertTrue(app.buttons["watch-start"].waitForExistence(timeout: 20))
        attach(app, "w4-stopped")
    }

    /// HealthKit's sheet on watchOS, as seen in CI: a "Review" button, then pages with an "All Requested Data Below"
    /// switch and a button further down. Its elements are identified UIA.Health.WatchAuthSheet.*. Queries are kept
    /// few and by identifier, because broad queries time out while the sheet is shown.
    private func tapPermission(in app: XCUIApplication) -> String? {
        let review = app.buttons["UIA.Health.WatchAuthSheet.ReviewButton"]
        if review.exists {
            review.tap()
            return "review"
        }
        let all = app.switches["UIA.Health.WatchAuthSheet.SwitchOutlet"].firstMatch
        if all.exists {
            if (all.value as? String) == "0" {
                if !all.isHittable { app.swipeUp() }
                all.tap()
                return "switch"
            }
            let sheet = NSPredicate(format: "identifier BEGINSWITH 'UIA.Health.WatchAuthSheet' AND NOT (identifier CONTAINS 'Review')")
            let button = app.buttons.matching(sheet).firstMatch
            if button.exists {
                print("sheet button: \(button.identifier) '\(button.label)'")
                if !button.isHittable { app.swipeUp() }
                button.tap()
                return button.identifier
            }
            app.swipeUp()
            return "swipe"
        }
        return nil
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
