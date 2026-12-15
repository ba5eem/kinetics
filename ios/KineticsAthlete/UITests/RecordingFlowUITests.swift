import XCTest

/// The athlete app in the iOS Simulator against a real Kinetics API (CI job "ios-app"). Two required walks:
///
/// 1. `testJoinRecordInTheBackgroundAndStopWhenTheSessionEnds`: type the code, confirm, agree, allow location,
///    start, record simulated movement into a SYNTHETIC session, keep recording with the app in the background,
///    then two interruptions (P08-M04, #234): the app is ended and reopened *offline*, so readings are known to be
///    waiting on the phone; ended again and reopened online, and exactly those readings must reach the server
///    unchanged before new ones count. Then the coach ends the session.
/// 2. `testStopSharingWhileWaitingForGPSAndAfterAnInterruptedUpload` (#217, #234): with large text, the person's
///    own Stop control by its accessibility label while waiting for GPS (cancelled once), then confirmed while
///    offline with readings waiting; the app is ended during that upload and reopened: it drains the saved
///    readings without measuring again and erases them.
///
/// Fixture (`scripts/ui-test-fixture.sh`, passed to xcodebuild as `TEST_RUNNER_KINETICS_…`): `KINETICS_API`,
/// `KINETICS_TOKEN`, `KINETICS_CODE`, `KINETICS_SESSION`, `KINETICS_CODE_STOP`, `KINETICS_SESSION_STOP`, and the
/// Simulator playing a route (`xcrun simctl location … start`). A missing value **fails** the walk (never a skip):
/// CI also checks that both walks ran and passed (`scripts/ci-simulator.sh`, #217, #237).
///
/// Simulator-only test switches read by the app (never compiled into a device build): `KINETICS_SIM_OFFLINE=1`
/// (no network for that launch), `KINETICS_SIM_FIX_DELAY` (positions ignored for that many seconds after Start),
/// `KINETICS_SIM_STRAP_DROP_AFTER` (the simulated strap goes out of range once), `KINETICS_SIM_BLUETOOTH=off`
/// (the simulated Bluetooth reports itself switched off).
///
/// Each phase is marked (`KINETICS-PHASE …` in the log and an activity in the result bundle), so a failure names
/// the phase it happened in (#237). The app is never brought back with `activate()` from the background: that
/// foreground transition timed out in several CI runs ("Failed to launch … Timed out attempting to launch app");
/// the background walk is checked from the server, then the app is ended from the background (#237).
@MainActor
final class RecordingFlowUITests: XCTestCase {
    let env = ProcessInfo.processInfo.environment
    var api: String { env["KINETICS_API"] ?? "" }
    var token: String { env["KINETICS_TOKEN"] ?? "" }

    struct FixtureMissing: Error, CustomStringConvertible {
        let name: String
        var description: String { "\(name) is not set: this walk is required and is never skipped (scripts/ui-test-fixture.sh)" }
    }

    override func setUp() {
        continueAfterFailure = false
    }

    func testJoinRecordInTheBackgroundAndStopWhenTheSessionEnds() throws {
        let code = try required("KINETICS_CODE")
        let sessionId = try required("KINETICS_SESSION")
        _ = try required("KINETICS_API"); _ = try required("KINETICS_TOKEN")
        let app = XCUIApplication()
        // The simulated strap goes out of range once, 40 s after connecting (after strap/watch checks and into recording), to exercise reconnection (P08-M05).
        app.launchEnvironment["KINETICS_SIM_STRAP_DROP_AFTER"] = "40"
        phase("launch")
        app.launch()

        phase("join")
        join(app, code: code, expectedName: "Sim Tester", checkBack: true)

        // You're in
        let start = app.buttons["start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 20), "did not join")
        shot(app, "05-joined")

        phase("strap")
        // Heart-rate strap (P08-M05): the Simulator's simulated strap, through the same standard format and rules.
        tap(app.buttons["row-heart-rate"])
        let simStrap = app.buttons["strap-simulated-strap"]
        XCTAssertTrue(simStrap.waitForExistence(timeout: 15), "the simulated strap was not found")
        // Each row is read with a tag that tells equal names apart (#248).
        XCTAssertTrue(simStrap.label.contains("tag"), "the strap row has no tag: \(simStrap.label)")
        shot(app, "05a-strap-search")
        chooseStrap(app, simStrap)
        let strapStatus = app.descendants(matching: .any)["strap-status"]
        XCTAssertTrue(strapStatus.waitForExistence(timeout: 10))
        XCTAssertTrue(waitUntil(15) { strapStatus.label.contains("bpm") }, "no heart rate from the strap: \(strapStatus.label)")
        // Stop using it and choose again inside the same sheet (#247): the search starts by itself and says so
        // only while it runs; the strap is found again and chosen again.
        tap(app.buttons["strap-forget"])
        let searchingLabel = app.descendants(matching: .any).matching(identifier: "strap-searching").firstMatch
        XCTAssertTrue(searchingLabel.waitForExistence(timeout: 5), "no search state after forgetting the strap")
        XCTAssertTrue(searchingLabel.label.hasPrefix("Searching"), "search label: \(searchingLabel.label)")
        XCTAssertTrue(simStrap.waitForExistence(timeout: 15), "the strap was not found again in the same sheet")
        chooseStrap(app, simStrap)
        XCTAssertTrue(waitUntil(15) { strapStatus.exists && strapStatus.label.contains("bpm") },
                      "no heart rate after choosing the strap again: \(strapStatus.exists ? strapStatus.label : "missing")")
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

        phase("recording")
        // Recording: readings reach the server.
        let sentRow = app.descendants(matching: .any)["row-sent"]
        XCTAssertTrue(sentRow.waitForExistence(timeout: 10))
        let band = app.descendants(matching: .any)["band-title"]
        XCTAssertTrue(waitUntil(60) { ((try? self.samples(sessionId)) ?? []).count >= 3 }, "no readings reached the server")
        XCTAssertTrue(waitUntil(10) { band.label.contains("Recording") })
        XCTAssertTrue(waitUntil(15) { ((try? self.samples(sessionId)) ?? []).compactMap(\.hr).count >= 2 },
                      "no heart rate reached the server")
        XCTAssertEqual(Set(try samples(sessionId).compactMap(\.hrSource)), ["simulated.hrs"])
        shot(app, "06-recording")

        phase("background")
        // Background: the app keeps recording with the location background mode (the Simulator, not a device).
        let before = try samples(sessionId).count
        XCUIDevice.shared.press(.home)
        sleep(3)
        shot(XCUIApplication(bundleIdentifier: "com.apple.springboard"), "07-background")
        sleep(20)
        let after = try samples(sessionId).count
        XCTAssertGreaterThan(after, before + 5, "recording did not continue in the background (\(before) → \(after))")
        // The strap went out of range for 4 s and came back by itself: a gap with no heart rate (unknown, never 0),
        // then readings again. Checked from the server while the app is still in the background.
        XCTAssertTrue(waitUntil(35) { self.hasReconnectionGap(((try? self.samples(sessionId)) ?? []).map(\.hr)) },
                      "no reconnection after the strap was lost: \(((try? self.samples(sessionId)) ?? []).map(\.hr))")

        phase("interruption offline")
        // Ended from the background, reopened without network (#234): it continues by itself, and every reading
        // it takes now is known to be waiting on the phone.
        app.terminate()
        let sentBeforeOffline = try samples(sessionId)
        let lastSentSeq = sentBeforeOffline.map(\.seq).max() ?? -1
        app.launchEnvironment["KINETICS_SIM_OFFLINE"] = "1"
        let offlineLaunch = Date()
        app.launch()
        let resumed = app.descendants(matching: .any)["resumed"]
        XCTAssertTrue(resumed.waitForExistence(timeout: 30), "the recording did not continue after the app was ended")
        let connection = app.descendants(matching: .any)["row-connection"]
        XCTAssertTrue(waitUntil(40) { (self.firstNumber(after: "Offline", in: connection.label) ?? 0) >= 5 },
                      "no readings kept on the phone while offline: \(connection.label)")
        let waitingOnPhone = try XCTUnwrap(firstNumber(after: "Offline", in: connection.label))
        shot(app, "09a-offline-waiting")
        app.terminate()
        let offlineEnd = Date()
        let duringOffline = try samples(sessionId)
        XCTAssertEqual(duringOffline.count, sentBeforeOffline.count, "readings were sent while the app had no network")

        phase("interruption online")
        app.launchEnvironment.removeValue(forKey: "KINETICS_SIM_OFFLINE")
        let onlineLaunch = Date()
        app.launch()
        XCTAssertTrue(resumed.waitForExistence(timeout: 30), "the recording did not continue after the second interruption")
        // First the readings that were waiting: all of them, with their own sequence numbers and times.
        var pending: [Stored] = []
        XCTAssertTrue(waitUntil(60) {
            pending = ((try? self.samples(sessionId)) ?? []).filter { $0.seq > lastSentSeq && $0.t <= offlineEnd }
            return pending.count >= waitingOnPhone
        }, "readings kept on the phone did not all arrive: \(pending.count) of \(waitingOnPhone)")
        let pendingSeqs = pending.map(\.seq)
        XCTAssertEqual(pendingSeqs.count, Set(pendingSeqs).count, "a waiting reading was stored twice")
        // Not renumbered or altered: sequence order is time order, measured before the offline launch ended, and
        // uploaded only after the phone was online again.
        XCTAssertEqual(pending.sorted { $0.seq < $1.seq }.map(\.t), pending.sorted { $0.t < $1.t }.map(\.t))
        XCTAssertTrue(pending.allSatisfy { $0.receivedAt >= onlineLaunch.addingTimeInterval(-2) },
                      "a reading measured while offline was stored before the phone was online again")
        XCTAssertTrue(pending.contains { $0.t >= offlineLaunch }, "nothing measured during the offline launch arrived")
        // Then new readings, numbered after every waiting one.
        XCTAssertTrue(waitUntil(30) {
            ((try? self.samples(sessionId)) ?? []).contains { $0.t > onlineLaunch.addingTimeInterval(1) }
        }, "no new readings after the app was opened again")
        let all = try samples(sessionId)
        let newOnes = all.filter { $0.t > onlineLaunch.addingTimeInterval(1) }
        XCTAssertGreaterThan(newOnes.map(\.seq).min() ?? 0, pendingSeqs.max() ?? .max, "a new reading reused or preceded a waiting one")
        XCTAssertEqual(all.map(\.seq).count, Set(all.map(\.seq)).count)
        // The remembered strap reconnected in the newly launched app (#249): at least one reading measured after
        // this launch, numbered after everything sent or kept before it, carries heart rate from the simulated
        // strap. GPS-only readings do not satisfy this, nor do readings from before the relaunch. The wait allows
        // for the reconnection (and the simulated strap's one drop, 25 s after it connects).
        let boundary = max(lastSentSeq, pendingSeqs.max() ?? lastSentSeq)
        var fresh: [Stored] = []
        let freshHR = waitUntil(60) {
            fresh = ((try? self.samples(sessionId)) ?? []).filter { $0.seq > boundary && $0.t > onlineLaunch }
            return fresh.contains { $0.hr != nil && $0.hrSource == "simulated.hrs" }
        }
        XCTAssertTrue(freshHR, "no heart rate after the relaunch: \(fresh.count) new readings, hr \(fresh.map(\.hr)), sources \(Set(fresh.map { $0.hrSource ?? "none" }))")
        XCTAssertTrue(fresh.allSatisfy { $0.hr == nil || $0.hrSource == "simulated.hrs" },
                      "a post-relaunch heart rate had another source: \(Set(fresh.compactMap(\.hrSource)))")
        XCTAssertTrue(app.descendants(matching: .any)["row-storage"].exists)
        shot(app, "09-resumed")

        phase("coach ends")
        // The coach ends the session: the phone stops by itself and says why.
        XCTAssertEqual(try coach("POST", "v1/sessions/\(sessionId)/end", body: "{}").status, 200)
        let reason = app.staticTexts["done-reason"]
        XCTAssertTrue(reason.waitForExistence(timeout: 30), "the app did not stop when the session ended")
        XCTAssertTrue(reason.label == "Your coach ended the session" || reason.label == "Your coach removed this phone",
                      "unexpected stop reason: \(reason.label)")
        shot(app, "08-done")
        phase("done")
    }

    func testStopSharingWhileWaitingForGPSAndAfterAnInterruptedUpload() throws {
        let code = try required("KINETICS_CODE_STOP")
        let sessionId = try required("KINETICS_SESSION_STOP")
        _ = try required("KINETICS_API"); _ = try required("KINETICS_TOKEN")
        let app = XCUIApplication()
        // The largest accessibility text size: the Stop control must still be reachable.
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launchEnvironment["KINETICS_SIM_OFFLINE"] = "1"
        app.launchEnvironment["KINETICS_SIM_FIX_DELAY"] = "15"
        // The simulated Bluetooth reports itself switched off (#247).
        app.launchEnvironment["KINETICS_SIM_BLUETOOTH"] = "off"
        phase("launch")
        app.launch()

        phase("join")
        join(app, code: code, expectedName: "Sim Stopper", checkBack: false)
        let start = app.buttons["start-recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 20), "did not join")

        phase("bluetooth off")
        // With Bluetooth off the heart-rate screen says so, and never claims to be searching (#247).
        let heartRate = app.buttons["row-heart-rate"]
        if heartRate.exists, !heartRate.isHittable { app.swipeUp() }
        tap(heartRate)
        let off = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Bluetooth is off")).firstMatch
        XCTAssertTrue(off.waitForExistence(timeout: 10), "the strap screen did not say Bluetooth is off")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Searching")).firstMatch.exists,
                       "the strap screen said Searching with Bluetooth off")
        shot(app, "09b-bluetooth-off")
        tap(app.buttons["strap-done"])
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        if !start.isHittable { app.swipeDown() }
        start.tap()

        phase("stop while waiting for GPS")
        let band = app.descendants(matching: .any)["band-title"]
        XCTAssertTrue(waitUntil(10) { band.label.contains("Waiting for GPS") }, "not waiting for GPS: \(band.label)")
        // Found by its accessibility label, as VoiceOver and Voice Control find it.
        let stop = app.buttons["Stop sharing"].firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 5), "no Stop sharing control")
        if !stop.isHittable { app.swipeUp() }
        XCTAssertTrue(stop.isHittable, "Stop sharing cannot be reached with large text")
        shot(app, "10-waiting-large-text")
        stop.tap()
        let keep = app.buttons["Keep recording"].firstMatch
        XCTAssertTrue(keep.waitForExistence(timeout: 5), "Stop did not ask first")
        shot(app, "10a-stop-asks")
        keep.tap()
        XCTAssertTrue(waitUntil(5) { !keep.exists })
        XCTAssertFalse(band.label.contains("stopped"), "cancelling stopped the recording: \(band.label)")
        XCTAssertTrue(app.buttons["Stop sharing"].firstMatch.exists)

        phase("stop with readings waiting")
        // The positions arrive after the delay; the phone has no network, so they wait on it (a delayed upload).
        let connection = app.descendants(matching: .any)["row-connection"]
        XCTAssertTrue(waitUntil(45) { (self.firstNumber(after: "Offline", in: connection.label) ?? 0) >= 3 },
                      "no readings kept on the phone: \(connection.label) · \(band.label)")
        let stopAgain = app.buttons["Stop sharing"].firstMatch
        if !stopAgain.isHittable { app.swipeUp() }
        stopAgain.tap()
        let confirm = app.buttons.matching(identifier: "stop-confirm").firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "no confirmation for Stop sharing")
        confirm.tap()
        let stoppedAt = Date()
        XCTAssertTrue(waitUntil(10) { band.label.contains("You stopped sharing") }, "not stopped: \(band.label)")
        XCTAssertTrue(app.descendants(matching: .any)["tracking-off"].waitForExistence(timeout: 5))
        let finishing = app.descendants(matching: .any)["finishing"]
        XCTAssertTrue(finishing.waitForExistence(timeout: 5), "no readings left to upload after Stop")
        let left = try XCTUnwrap(firstNumber(after: "upload:", in: finishing.label), finishing.label)
        XCTAssertGreaterThanOrEqual(left, 3)
        shot(app, "11-stopped-uploading")
        XCTAssertEqual(try samples(sessionId).count, 0, "readings were sent while the app had no network")

        phase("interrupted upload")
        // Ended during the upload, reopened online: it only drains what was saved, then erases it.
        app.terminate()
        app.launchEnvironment.removeValue(forKey: "KINETICS_SIM_OFFLINE")
        app.launchEnvironment.removeValue(forKey: "KINETICS_SIM_FIX_DELAY")
        app.launch()
        let reason = app.staticTexts["done-reason"]
        XCTAssertTrue(reason.waitForExistence(timeout: 60), "the saved readings did not finish uploading")
        XCTAssertEqual(reason.label, "You stopped sharing")
        let stored = try samples(sessionId)
        XCTAssertGreaterThanOrEqual(stored.count, left, "readings saved before the interruption were lost")
        XCTAssertEqual(stored.map(\.seq).count, Set(stored.map(\.seq)).count)
        XCTAssertTrue(stored.allSatisfy { $0.t <= stoppedAt.addingTimeInterval(1) }, "a reading was measured after Stop")
        XCTAssertFalse(app.descendants(matching: .any)["erase-failed"].exists, "the saved readings were not erased")
        shot(app, "12-done-after-interrupted-upload")
        // No new measurement after the final drain.
        sleep(5)
        XCTAssertEqual(try samples(sessionId).count, stored.count, "readings kept arriving after the upload finished")
        phase("done")
    }

    // MARK: - Steps

    /// Code, identity, disclosure and location permission, up to the joined screen.
    private func join(_ app: XCUIApplication, code: String, expectedName: String, checkBack: Bool) {
        tap(app.buttons["type-code"])
        let server = app.textFields["server"]
        replaceText(of: server, with: api)
        let codeField = app.textFields["code"]
        codeField.tap()
        codeField.typeText(code)
        shot(app, "01-code")
        let next = app.buttons["next"]
        XCTAssertTrue(waitUntil(5) { next.isEnabled },
                      "Next is disabled: server field \(String(describing: server.value)), code field \(String(describing: codeField.value))")
        tap(next)

        // Is this you?
        let isMe = app.switches["is-me"]
        XCTAssertTrue(isMe.waitForExistence(timeout: 20), "the lookup did not reach the identity screen")
        XCTAssertTrue(app.staticTexts[expectedName].exists)
        switchOn(isMe)
        shot(app, "02-identity")
        tap(app.buttons["identity-continue"])

        // What this phone will share
        let agree = app.switches["agree"]
        XCTAssertTrue(agree.waitForExistence(timeout: 5))
        switchOn(agree)
        shot(app, "03-disclosure")
        if checkBack {
            // P08-R01 (#205): Back to "Is this you?" clears the agreement, so it is never carried over to whoever
            // is chosen next; joining needs it to be given again.
            tap(app.buttons["disclosure-back"])
            XCTAssertTrue(isMe.waitForExistence(timeout: 5))
            tap(app.buttons["identity-continue"])
            XCTAssertTrue(agree.waitForExistence(timeout: 5))
            XCTAssertEqual(agree.value as? String, "0", "the agreement survived going Back")
            XCTAssertFalse(app.buttons["disclosure-continue"].isEnabled, "joining was possible without agreeing again")
            switchOn(agree)
        }
        XCTAssertTrue(app.buttons["disclosure-continue"].isEnabled)
        tap(app.buttons["disclosure-continue"])

        // Location: the app's explanation, then the system's prompt (While Using the App), unless already allowed.
        if app.buttons["location-continue"].waitForExistence(timeout: 5) {
            shot(app, "04-location")
            tap(app.buttons["location-continue"])
            let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let allow = springboard.alerts.buttons["Allow While Using App"]
            if allow.waitForExistence(timeout: 10) { allow.tap() }
        }
    }

    /// Taps a strap row and confirms it in the question that follows (#248).
    private func chooseStrap(_ app: XCUIApplication, _ row: XCUIElement) {
        row.tap()
        // By identifier, first match: the system confirmation dialog exposes its action more than once to
        // XCUITest (CI: "Multiple matching elements found" for the label query); tap the one that is hittable.
        let uses = app.buttons.matching(identifier: "strap-confirm")
        XCTAssertTrue(uses.firstMatch.waitForExistence(timeout: 5), "no confirmation before connecting the strap")
        let use = uses.allElementsBoundByIndex.first(where: { $0.isHittable }) ?? uses.firstMatch
        use.tap()
    }

    // MARK: - Helpers

    /// Replaces a text field's whole value (#217 CI follow-up). The app remembers the server address, so the second
    /// walk finds it filled in; a tap puts the cursor where it lands (mid-text at large text sizes), and deleting
    /// from there left part of the old address in front of the new one, so Next stayed disabled. The cursor is
    /// moved to the end and the remainder deleted until the field is empty, then the value is typed and checked.
    private func replaceText(of field: XCUIElement, with text: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(field.waitForExistence(timeout: 10), "missing \(field)", file: file, line: line)
        func current() -> String {
            let v = field.value as? String ?? ""
            return v == field.placeholderValue ? "" : v
        }
        if current() == text { return }
        field.tap()
        for _ in 0..<4 where !current().isEmpty {
            // The end of the text: the far right of the field puts the cursor after the last character.
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current().count + 2))
        }
        XCTAssertEqual(current(), "", "the field could not be cleared", file: file, line: line)
        field.typeText(text)
        XCTAssertEqual(current(), text, "the field holds something else than what was typed", file: file, line: line)
    }

    private func required(_ name: String) throws -> String {
        guard let value = env[name], !value.isEmpty else { throw FixtureMissing(name: name) }
        return value
    }

    /// Marks a phase in the log and in the result bundle, so a failure names where it happened (#237).
    private func phase(_ name: String) {
        print("KINETICS-PHASE \(name) [\(name == "done" ? "end" : "start")] \(String(describing: type(of: self)))/\(self.name)")
        XCTContext.runActivity(named: "phase: \(name)") { _ in }
    }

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

    /// The first whole number after `marker` in `text` ("Offline · 12 on phone" → 12).
    private func firstNumber(after marker: String, in text: String) -> Int? {
        guard let range = text.range(of: marker) else { return nil }
        let digits = text[range.upperBound...].drop { !$0.isNumber }.prefix { $0.isNumber }
        return Int(digits)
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

    /// One stored reading, as the coach's trajectory returns it.
    struct Stored {
        var seq: Int
        var t: Date
        var receivedAt: Date
        var hr: Double?
        var hrSource: String?
    }

    private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private func samples(_ sessionId: String) throws -> [Stored] {
        let (status, json) = try coach("GET", "v1/sessions/\(sessionId)/trajectory")
        guard status == 200 else { return [] }
        let devices = json["devices"] as? [[String: Any]] ?? []
        return devices.flatMap { ($0["samples"] as? [[String: Any]]) ?? [] }.compactMap { s in
            guard let seq = s["seq"] as? Int, let t = (s["t"] as? String).flatMap(Self.iso.date(from:)),
                  let received = (s["receivedAt"] as? String).flatMap(Self.iso.date(from:)) else { return nil }
            return Stored(seq: seq, t: t, receivedAt: received, hr: s["hr"] as? Double, hrSource: s["hrSource"] as? String)
        }
    }

    /// Readings with heart rate, then at least one without, then with again.
    private func hasReconnectionGap(_ hr: [Double?]) -> Bool {
        guard let first = hr.firstIndex(where: { $0 != nil }) else { return false }
        guard let gap = hr[first...].firstIndex(where: { $0 == nil }) else { return false }
        return hr[gap...].contains { $0 != nil }
    }
}
