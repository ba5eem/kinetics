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
        let deadline = Date().addingTimeInterval(90)
        var tapped: [String] = []
        while !stop.exists && Date() < deadline {
            if let label = tapPermission(in: app) ?? tapPermission(in: XCUIApplication(bundleIdentifier: "com.apple.Carousel")) {
                tapped.append(label)
            }
            _ = stop.waitForExistence(timeout: 2)
        }
        print("permission buttons tapped: \(tapped)")
        if !stop.exists {
            print(app.debugDescription)
            print(XCUIApplication(bundleIdentifier: "com.apple.Carousel").debugDescription)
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

    private func tapPermission(in app: XCUIApplication) -> String? {
        for label in ["Turn On All", "All Categories On", "Allow", "Next", "Review", "Continue", "Done", "OK"] {
            for query in [app.buttons, app.switches] {
                let element = query[label]
                if element.exists && element.isHittable {
                    element.tap()
                    return label
                }
            }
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
