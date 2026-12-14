import XCTest

/// The whole athlete flow in the iOS Simulator against a real Kinetics API (CI job "ios-app"): type the code,
/// confirm, agree, allow location, start, record simulated movement into a SYNTHETIC session, keep recording
/// with the app in the background, continue by itself after the app is ended and opened again (P08-M04), then
/// stop when the coach ends the session.
///
/// Needs `KINETICS_API`, `KINETICS_CODE`, `KINETICS_TOKEN` and `KINETICS_SESSION` (from
/// `scripts/ui-test-fixture.sh`, passed to xcodebuild as `TEST_RUNNER_KINETICS_…`), and the Simulator playing a
/// route (`xcrun simctl location … start`). Without them the test is skipped, never passed.
@MainActor
final class RecordingFlowUITests: XCTestCase {
    let env = ProcessInfo.processInfo.environment
    var api: String { env["KINETICS_API"] ?? "" }
    var token: String { env["KINETICS_TOKEN"] ?? "" }
    var sessionId: String { env["KINETICS_SESSION"] ?? "" }

    override func setUp() {
        continueAfterFailure = false
    }

    func testJoinRecordInTheBackgroundAndStopWhenTheSessionEnds() throws {
        guard let code = env["KINETICS_CODE"], !api.isEmpty, !token.isEmpty, !sessionId.isEmpty else {
            throw XCTSkip("KINETICS_API, KINETICS_CODE, KINETICS_TOKEN and KINETICS_SESSION are not set")
        }
        let app = XCUIApplication()
        // The simulated strap goes out of range once, 25 s after connecting, to exercise reconnection (P08-M05).
        app.launchEnvironment["KINETICS_SIM_STRAP_DROP_AFTER"] = "25"
        app.launch()

        // Code
        tap(app.buttons["type-code"])
        let server = app.textFields["server"]
        server.tap()
        server.typeText(api)
        let codeField = app.textFields["code"]
        codeField.tap()
        codeField.typeText(code)
        shot(app, "01-code")
        tap(app.buttons["next"])

        // Is this you?
        let isMe = app.switches["is-me"]
        XCTAssertTrue(isMe.waitForExistence(timeout: 20), "the lookup did not reach the identity screen")
        XCTAssertTrue(app.staticTexts["Sim Tester"].exists)
        switchOn(isMe)
        shot(app, "02-identity")
        tap(app.buttons["identity-continue"])

        // What this phone will share
        let agree = app.switches["agree"]
        XCTAssertTrue(agree.waitForExistence(timeout: 5))
        switchOn(agree)
        shot(app, "03-disclosure")
        // P08-R01 (#205): Back to "Is this you?" clears the agreement, so it is never carried over to whoever is
        // chosen next; joining needs it to be given again.
        tap(app.buttons["disclosure-back"])
        XCTAssertTrue(isMe.waitForExistence(timeout: 5))
        tap(app.buttons["identity-continue"])
        XCTAssertTrue(agree.waitForExistence(timeout: 5))
        XCTAssertEqual(agree.value as? String, "0", "the agreement survived going Back")
        XCTAssertFalse(app.buttons["disclosure-continue"].isEnabled, "joining was possible without agreeing again")
        switchOn(agree)
        XCTAssertTrue(app.buttons["disclosure-continue"].isEnabled)
        tap(app.buttons["disclosure-continue"])

        // Location: the app's explanation, then the system's prompt (While Using the App).
        if app.buttons["location-continue"].waitForExistence(timeout: 5) {
            shot(app, "04-location")
            tap(app.buttons["location-continue"])
            let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let allow = springboard.alerts.buttons["Allow While Using App"]
            if allow.waitForExistence(timeout: 10) { allow.tap() }
        }

        // You're in
        let start = app.buttons["start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 20), "did not join")
        shot(app, "05-joined")

        // Heart-rate strap (P08-M05): the Simulator's simulated strap, through the same standard format and rules.
        tap(app.buttons["row-heart-rate"])
        let simStrap = app.buttons["strap-simulated-strap"]
        XCTAssertTrue(simStrap.waitForExistence(timeout: 15), "the simulated strap was not found")
        shot(app, "05a-strap-search")
        simStrap.tap()
        let strapStatus = app.descendants(matching: .any)["strap-status"]
        XCTAssertTrue(strapStatus.waitForExistence(timeout: 10))
        XCTAssertTrue(waitUntil(15) { strapStatus.label.contains("bpm") }, "no heart rate from the strap: \(strapStatus.label)")
        let details = app.descendants(matching: .any)["strap-details"]
        XCTAssertTrue(waitUntil(10) { details.exists && details.label.contains("chest") },
                      "strap details: \(details.exists ? details.label : "missing") · status: \(strapStatus.label)")
        shot(app, "05b-strap-connected")
        // Apple Watch (P08-M07): the Simulator iPhone has no paired watch, and mirroring does not run in the
        // Simulator, so only the words for that case can be checked here.
        let watchStatus = app.descendants(matching: .any)["watch-status"]
        if !watchStatus.exists { app.swipeUp() }
        XCTAssertTrue(watchStatus.waitForExistence(timeout: 10), "no Apple Watch section")
        XCTAssertTrue(waitUntil(10) { watchStatus.label.contains("Apple Watch") || watchStatus.label.contains("watch") },
                      "watch status: \(watchStatus.label)")
        shot(app, "05c-watch-none")
        tap(app.buttons["strap-done"])
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        start.tap()

        // Recording: readings reach the server.
        let sentRow = app.descendants(matching: .any)["row-sent"]
        XCTAssertTrue(sentRow.waitForExistence(timeout: 10))
        let band = app.descendants(matching: .any)["band-title"]
        XCTAssertTrue(waitUntil(60) { (try? self.storedSamples()) ?? 0 >= 3 }, "no readings reached the server")
        XCTAssertTrue(waitUntil(10) { band.label.contains("Recording") })
        XCTAssertTrue(waitUntil(15) { (try? self.storedHeartRates().compactMap { $0 }.count) ?? 0 >= 2 },
                      "no heart rate reached the server")
        XCTAssertEqual(try storedHeartRateSources(), ["simulated.hrs"])
        shot(app, "06-recording")

        // Background: the app keeps recording with the location background mode (the Simulator, not a device).
        let before = try storedSamples()
        XCUIDevice.shared.press(.home)
        sleep(3)
        shot(XCUIApplication(bundleIdentifier: "com.apple.springboard"), "07-background")
        sleep(20)
        let after = try storedSamples()
        XCTAssertGreaterThan(after, before + 5, "recording did not continue in the background (\(before) → \(after))")
        app.activate()

        // The strap went out of range for 4 s and came back by itself: a gap with no heart rate (unknown, never 0),
        // then readings again.
        XCTAssertTrue(waitUntil(20) { self.hasReconnectionGap((try? self.storedHeartRates()) ?? []) },
                      "no reconnection after the strap was lost: \((try? self.storedHeartRates()) ?? [])")

        // Interruption (P08-M04): the app is ended mid-recording, then opened again. It continues by itself from
        // what it kept on the phone, with new sequence numbers (a reused one would be a duplicate and not stored).
        XCTAssertTrue(sentRow.waitForExistence(timeout: 10))
        app.terminate()
        let whileClosed = try storedSamples()
        sleep(3)
        app.launch()
        let resumed = app.descendants(matching: .any)["resumed"]
        XCTAssertTrue(resumed.waitForExistence(timeout: 20), "the recording did not continue after the app was ended")
        XCTAssertTrue(waitUntil(30) { (try? self.storedSamples()) ?? 0 >= whileClosed + 5 },
                      "no new readings after the app was opened again")
        XCTAssertTrue(app.descendants(matching: .any)["row-storage"].exists)
        let seqs = try storedSeqs()
        XCTAssertEqual(seqs.count, Set(seqs).count)
        XCTAssertEqual(seqs, seqs.sorted(), "readings are not in sequence order")
        shot(app, "09-resumed")

        // The coach ends the session: the phone stops by itself and says why.
        XCTAssertEqual(try coach("POST", "v1/sessions/\(sessionId)/end", body: "{}").status, 200)
        let reason = app.staticTexts["done-reason"]
        XCTAssertTrue(reason.waitForExistence(timeout: 30), "the app did not stop when the session ended")
        XCTAssertTrue(reason.label == "Your coach ended the session" || reason.label == "Your coach removed this phone",
                      "unexpected stop reason: \(reason.label)")
        shot(app, "08-done")
    }

    // MARK: - Helpers

    private func tap(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "missing \(element)", file: file, line: line)
        element.tap()
    }

    /// SwiftUI toggles: tap the switch itself, at its right edge.
    private func switchOn(_ toggle: XCUIElement) {
        if toggle.value as? String == "1" { return }
        let inner = toggle.switches.firstMatch
        if inner.exists { inner.tap() } else { toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap() }
        if toggle.value as? String != "1" { toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap() }
        XCTAssertEqual(toggle.value as? String, "1")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func waitUntil(_ seconds: TimeInterval, _ condition: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if condition() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(1))
        }
        return condition()
    }

    /// The coach's side, as the web app would do it.
    private func coach(_ method: String, _ path: String, body: String? = nil) throws -> (status: Int, json: [String: Any]) {
        var request = URLRequest(url: URL(string: api)!.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpBody = Data(body.utf8)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let done = expectation(description: path)
        var result: (Int, Data) = (0, Data())
        URLSession.shared.dataTask(with: request) { data, response, _ in
            result = ((response as? HTTPURLResponse)?.statusCode ?? 0, data ?? Data())
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 15)
        return (result.0, (try? JSONSerialization.jsonObject(with: result.1)) as? [String: Any] ?? [:])
    }

    private func samples() throws -> [[String: Any]] {
        let (status, json) = try coach("GET", "v1/sessions/\(sessionId)/trajectory")
        guard status == 200 else { return [] }
        let devices = json["devices"] as? [[String: Any]] ?? []
        return devices.flatMap { ($0["samples"] as? [[String: Any]]) ?? [] }
    }

    /// Heart rate per stored reading, in time order (nil where there was none).
    private func storedHeartRates() throws -> [Double?] { try samples().map { $0["hr"] as? Double } }

    private func storedHeartRateSources() throws -> Set<String> {
        Set(try samples().compactMap { $0["hrSource"] as? String })
    }

    /// Readings with heart rate, then at least one without, then with again.
    private func hasReconnectionGap(_ hr: [Double?]) -> Bool {
        guard let first = hr.firstIndex(where: { $0 != nil }) else { return false }
        guard let gap = hr[first...].firstIndex(where: { $0 == nil }) else { return false }
        return hr[gap...].contains { $0 != nil }
    }

    private func storedSeqs() throws -> [Int] {
        let (status, json) = try coach("GET", "v1/sessions/\(sessionId)/trajectory")
        guard status == 200 else { return [] }
        let devices = json["devices"] as? [[String: Any]] ?? []
        return devices.flatMap { (($0["samples"] as? [[String: Any]]) ?? []).compactMap { $0["seq"] as? Int } }
    }

    private func storedSamples() throws -> Int {
        let (status, json) = try coach("GET", "v1/sessions/\(sessionId)/trajectory")
        guard status == 200 else { return 0 }
        let devices = json["devices"] as? [[String: Any]] ?? []
        return devices.reduce(0) { $0 + (($1["samples"] as? [Any])?.count ?? 0) }
    }
}
