# Kinetics iPhone app — architecture (P08-M01)

_Status: proposed with P08-M01 (D-045), 2026-12-13. Platform facts and their sources are in [`research.md`](research.md) (checked 2026-12-13); `[Sxx]` refers to its sources table._

This is the design of the native athlete app: what it does, how it is built, which Apple frameworks it uses and why, and what is still unknown. It is not a visual design (P08-M02) and not an implementation of recording (P08-M03), offline sync (P08-M04), Bluetooth (P08-M05) or Apple Watch (P08-M07). **Nothing here has been built for iOS or run on an iPhone**: this environment has no Xcode (§1).

## 1. Tooling actually available (inspected 2026-12-13)

| What | Finding |
|---|---|
| This cloud environment | Ubuntu 24.04, x86_64. No `xcodebuild`, `xcrun`, iOS SDK or Simulator: an iOS app cannot be built, signed or run here. |
| Swift | Swift 6.4.3 for Linux installed from swift.org (`/opt/swift`, release tarball over HTTPS). Builds and tests Foundation-only Swift packages. |
| The owner's Mac | Listed in Remote Control ("Baseems-MacBook-Air"), but its folders are not offered to cloud sessions, so no Xcode is reachable from here. |
| Current Apple versions | iOS 27.2.1 released; Xcode 27.2 with Swift 6.4; App Store uploads need the iOS 26 SDK or later; iOS 27 SDK apps must use the scene life cycle and have a launch screen [S40–S43]. |
| Apple Developer Program | Needed to distribute (App Store, TestFlight), and for App Attest and Associated Domains. $99/year; fee waiver for nonprofits, accredited schools and government bodies; a free Personal Team can install on 3 of its own devices for 7 days at a time [S91–S93, S68]. **Spending money requires owner approval; no account was created.** |

Consequence: the app is split so that everything that does not need Apple frameworks lives in a Swift package (`ios/KineticsCore`) that is built and tested on Linux, in CI, against this repository's server. The app target (SwiftUI, Core Location, Core Bluetooth, Keychain) is thin and needs Xcode on a Mac to build — first in P08-M03, on the owner's Mac or a macOS CI runner.

## 2. What the app does (scope)

The athlete app has one job: **record this device during one authorized session, and nothing else.** It follows the P08-M02 workflow: open → scan the coach's QR code or type a session code → see who and what it is for → confirm identity → read the tracking disclosure → grant permissions → join → record → session ends → finish uploading.

- No account, no email, no login (D-044): a device is enrolled into one session with a single-use code, and its credential works for that device, in that session, until it expires (12 h by default) or the session ends.
- No history browsing, no analytics, no advertising, no third-party SDKs, no Cyclebyte server. The app talks only to the school's server named in the QR code.
- Not for contact sports or collision drills on a phone (CLAUDE.md safety rules); the app repeats the session's purpose and the non-medical statement from the server's disclosure.

## 3. Structure

```
ios/
  KineticsCore/            Swift package, Foundation only — built and tested on Linux (CI job "ios-core")
    Contract.swift         schema id, batch limit, disclosure version, enrollment codes, QR link parsing, UTC times
    Wire.swift             telemetry sample/batch, enrollment lookup/claim/poll, credentials — exactly the server's JSON
    LocationFix.swift      Core Location values → telemetry samples (invalid → null, simulated/approximate refused)
    RecordingGate.swift    when recording is allowed; how each server answer is handled; batch planning
    Client.swift           HTTPS client (injected transport), HTTPS-only except loopback
  KineticsAthlete/         (P08-M03) the Xcode app: SwiftUI screens, LocationRecorder, Keychain store, queue store
```

The app target adapts Apple frameworks to the core through small protocols:

| Adapter (app target) | Framework | Core type it feeds |
|---|---|---|
| `LocationRecorder` | Core Location: `CLLocationUpdate.liveUpdates(.fitness)`, `CLBackgroundActivitySession`, `CLServiceSession(.whenInUse)` | `LocationFix` → `FixMapping.sample` |
| `HeartRateSource` (P08-M05) | Core Bluetooth, Heart Rate Service 0x180D / 0x2A37 | `hr` + `source.hr` on samples |
| `CredentialStore` | Keychain, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` | `DeviceCredential` |
| `SampleQueue` (P08-M04) | SQLite file, default protection | queued `Sample`s, `seq` counter |
| `CodeScanner` | VisionKit `DataScannerViewController`, AVFoundation fallback | `EnrollmentCode.parseLink` |
| `URLSessionTransport` | URLSession (default session) | `KineticsClient` |

Why this split: the wire format, the code rules, the mapping of sensor values and the stop rules are where bugs would corrupt data or keep tracking after it should stop; they are now tested on every push, including against the real API (§9). The framework adapters are small and depend on device behaviour that only a device can show.

## 4. Enrollment on the phone

1. **Scan in the app.** The coach's QR code holds `https://<school server>/enroll#CODE` (P07-M04). The app scans it with VisionKit (`DataScannerViewController`, iOS 16+, A12 or later) and falls back to `AVCaptureMetadataOutput` [S74–S77]; `NSCameraUsageDescription`. `EnrollmentCode.parseLink` accepts only that shape and returns the server's base URL and the code; anything else is refused. Typing is the alternative: server address (remembered after the first join) + code.
   - **No universal links and no custom URL scheme.** Universal links need every domain in the app's signed entitlements, fetched through Apple's CDN, so arbitrary self-hosted school domains cannot work without a Cyclebyte-controlled domain in the middle [S79]. A custom scheme is not unique to one app [S80]. If a person scans with the Camera app instead, the web `/enroll` page opens and works as today.
2. **Look up** (`POST /v1/enroll/lookup`): organization, team, session, who it is for, the disclosure. Shown before anything is shared. Synthetic sessions are labelled.
3. **Confirm identity and read the disclosure** on the device. The app shows the server's disclosure text, sends the version it showed, and the server refuses a stale version (`disclosure_changed`, tested in §9).
4. **Permissions, in the foreground:** location (When In Use) and, only if a heart-rate strap is used, Bluetooth. Asked here, with the reason in the app's words, because background-capable sessions must start in the foreground [S30, S32].
5. **Claim** (`POST /v1/enroll/claim`, `clientKind: "ios_app"`). An invitation returns the credential at once; a session code returns a 4-digit number to show the coach and a `kr_` token to poll (`/v1/enroll/poll`) until the coach approves.
6. **Store the credential in the Keychain** with `AfterFirstUnlockThisDeviceOnly` ("recommended for items that need to be accessed by background applications"; not migrated to other devices) [S62]. Never in files, logs or UserDefaults.

## 5. Recording while the screen is locked

Decision (D-045): **When In Use authorization + `CLBackgroundActivitySession` + `UIBackgroundModes: location`, started from the foreground when the person taps Start.** Always authorization is not requested.

- Apple documents this as the way for a When-In-Use app to keep receiving updates in the background; creating the session shows the system's blue location indicator, which is the "clear visual indication" App Review asks for (2.5.14) [S3, S30, S32, S45].
- Updates: `CLLocationUpdate.liveUpdates(.fitness)` (iOS 17+), with a `CLServiceSession(authorization: .whenInUse)` held for the session (iOS 18+) [S1–S7]. **Minimum iOS: 18.** `.fitness` disables indoor positioning [S16], which matches outdoor-only use. Apple engineers describe the GPS as 1 Hz [S34]; the app records what it gets and does not oversample.
- **Standing still:** live updates pause automatically when the device is stationary and resume when it moves [S30, S31]. The app must not stop updates itself (if it is terminated while stopped it is not relaunched [S31]). Consequence for the server: a gap can mean "standing still", not "lost". The app will send an explicit stationary marker (a wire-format addition, proposed for P08-M03, not built).
- **Termination and relaunch:** if the system terminates the app, Core Location relaunches it in the background; the app must recreate `CLServiceSession` within seconds, rejoin the `CLBackgroundActivitySession` and restart `liveUpdates` from the app delegate [S30, S33, S8]. The session id, device id and `seq` counter are therefore persisted (queue store) and the credential is in the Keychain, so a relaunch continues the same `seq` sequence.
- **Network while recording:** with the location background mode active the app keeps running and may use an ordinary `URLSession` [S36]. No background `URLSession` (file uploads only, cancelled when the person force-quits [S37]).
- **Stopping** is decided by `RecordingGate` (core, tested): the person's Stop; `409`/`404` (session ended or unknown); `401`/`403` (device removed, consent withdrawn, credential refused); the credential's own expiry on the device clock — even offline; `400/413/422` (a bug: stop instead of recording data that will never be accepted); location permission withdrawn. Once stopped, the same credential never records again. Stopping ends the background activity session and the service session at once, which removes the blue indicator.
- **Precise location:** approximate fixes (kilometres) are refused and the person is asked, in the foreground, to allow precise location; temporary full accuracy cannot be requested from the background [S19].
- Open risk: a forum thread reports background deliveries stopping after 2–5 minutes on iOS 27 (content not readable) [research §2]. **Recording with the screen locked must be measured on a device in P08-M03 before any claim.**

## 6. Data on the phone

| Data | Where | Protection |
|---|---|---|
| Device credential | Keychain | `AfterFirstUnlockThisDeviceOnly` [S62] |
| Queued samples, `seq` counter, session/device ids | A journal (`state.json` + `queue.jsonl`, §14) in Application Support, excluded from backup. Planned as SQLite; built as a journal (D-048) | Default class `completeUntilFirstUserAuthentication`: writable while locked after the first unlock [S55–S61]. Not `completeUnlessOpen`: SQLite's WAL side files are reopened, which that class forbids while locked (inference; no Apple statement found). |
| Server address | UserDefaults | Not secret |

- Data is minimal: no names beyond the label the server returned, no contacts, no photos, no health records.
- Queued samples are deleted once the server acknowledged them (`accepted` + `duplicates` cover the batch) and, in any case, when the person leaves the session; a storage limit and the full retry policy are P08-M04.
- **HealthKit only for the Apple Watch workout** (P08-M07, §16): live heart rate comes from a Bluetooth strap (P08-M05) or a Kinetics watch workout mirrored to the iPhone; the Health store is never queried. HealthKit data may not be stored in iCloud or used for marketing (5.1.3) [S45].

## 7. Device identity (impersonation)

Today a device credential is a bearer secret (D-044 limitation). In the app it never leaves the Keychain, but the server cannot tell the app from a copy of the secret.

Decision (D-045): **bind credentials to a Secure Enclave key; do not depend on App Attest.**
- At claim, the app creates a `SecureEnclave.P256.Signing.PrivateKey` and sends its public key; each telemetry request is signed. The server then knows later requests come from the device that enrolled. No Apple server is involved [S72, S73]. Requires a server and wire change (P08-M03 or P08-M04, with tests); not built now.
- **App Attest is optional, never required.** It proves "a valid instance of your app" but each device must call Apple once per key, it needs a paid developer account, and attestation is tied to Cyclebyte's Team ID and bundle id — builds from forks or a school's own signing would fail, which conflicts with open source and self-hosting [S65–S71]. A school's server can verify attestations offline with Apple's root CA if it chooses; the optional fraud metric would need Cyclebyte's key and is not used.

## 8. The school's server and the network

- **HTTPS only** (`ServerAddress`, tested; loopback HTTP only for development). App Transport Security requires TLS 1.2+ and a certificate that chains to a trusted CA, or one the school installs on each phone; self-signed certificates cannot be trusted in code while ATS is on; IP-literal hosts need explicit exceptions since iOS 17 [S87–S89].
- Consequence for self-hosting (P10): a school needs a real domain name with a publicly trusted certificate (for example ACME/Let's Encrypt) reachable from the field. A LAN-only server also triggers the Local Network permission prompt [S90]. To be documented with the self-hosting guide; not solved here.
- Must work on IPv6-only networks (2.5.5) — `URLSession` with host names does.

## 9. Tested now (Linux, CI)

- `swift test` in `ios/KineticsCore`: 20 unit tests — codes and QR links, HTTPS rule, UTC milliseconds, fix mapping (Core Location's negative "invalid" values become null, never 0; simulated, approximate, out-of-range and stale fixes refused), recording gate and server-answer handling (same rules as the web publisher), batch planning, client requests with a fake transport — and contract tests that encode the app's JSON and compare it with fixtures.
- `packages/telemetry/src/ios-contract.test.ts`: the same fixtures through the server's own zod schemas, and the shared constants. A change on either side breaks one of the two.
- `ios/KineticsCore/scripts/live-contract.sh`: the Swift client against a running API with a fresh database — invitation, lookup, stale-disclosure refusal, claim, single use, batches, duplicate resend, wrong credential, the stored trajectory, removal by the coach; session code, 4-digit match, approval, one-time credential, end of session. 2 tests.
- CI job `ios-core` runs all three on Ubuntu 24.04 with the swift.org toolchain.

What these tests do **not** show: anything about Core Location, Core Bluetooth, the Keychain, background execution, battery, or that the package compiles for iOS (the code avoids Linux-only APIs and guards `FoundationNetworking`, but no Apple compiler has built it).

## 10. Battery

Apple publishes no figures; its guidance is to request no more accuracy than needed [S44]. A sports recorder needs the best accuracy for the length of a practice (1–2 h), and stops at the end. Measured in P08-M03 on real devices: battery level is already a telemetry field, and MetricKit's location-activity time can be read on the device [S46]. No battery claim until measured.

## 11. App Store

Relevant guidelines (October 16, 2026) [S45], and how the design meets them:

| Guideline | Design |
|---|---|
| 2.1 demo account / sample QR code, backend live during review | Needs a reachable demo server with synthetic data and a sample code. **Public deployment and a developer account need owner approval.** |
| 2.5.4 background modes for their purpose | `location` only while recording a session; `bluetooth-central` only with a strap. |
| 2.5.14 consent and visible indication when recording | On-device disclosure and confirmation (D-044) + the system location indicator + an in-app recording screen with Stop (P08-M02/M03). |
| 5.1.1 privacy policy, consent and withdrawal, minimization; account deletion if accounts exist | No accounts. A privacy policy is needed (owner/legal). Withdrawal: Stop on the device; the school deletes data (P09-M03). |
| 5.1.2(i) "may not require users to enable … location services … to access functionality" | **Unclear for an app whose only function is recording location**; to be asked of App Review before submission. |
| 5.1.4 minors | High-school athletes are often minors: privacy policy and children's privacy law apply. **No compliance is claimed**; legal review needed. Not a Kids Category app. |
| 5.1.5 location | Purpose explained before the system prompt. |
| Privacy manifest, required-reason APIs, privacy labels | `PrivacyInfo.xcprivacy` with no tracking; labels for data sent to a school-run server are not addressed by Apple — open question. |
| Export compliance | HTTPS via URLSession is exempt: `ITSAppUsesNonExemptEncryption = NO` [S85, S86]. |

## 12. Open questions and limitations

- No iOS build, Simulator run or device test has been done; Xcode was not available.
- Background recording reliability on iOS 27 (forum reports) and relaunch after termination for a When-In-Use app are not confirmed by Apple documentation; device testing in P08-M03 decides.
- Battery cost unknown until measured.
- App Store questions (5.1.2(i), privacy labels for school-run servers, review demo server) need answers from Apple before submission; distribution needs a developer account (owner decision).
- Self-hosted servers need publicly trusted HTTPS for phones; this raises the bar for self-hosting.
- Device-key binding (§7) and the stationary marker (§5) need server and wire changes, not yet made.
- The Swift package's Apple-platform build is unverified; the Linux toolchain was downloaded over HTTPS without checking its signature.

## 13. Built in P08-M03 (D-047)

- `ios/KineticsCore/Sources/KineticsCore/RecordingEngine.swift`:
  - `RecordingEngine` holds the rules: waiting for GPS, thinning to 1 Hz, batches every 2 s, retry backoff, the in-memory queue (3,600 samples), stops, and simulator/synthetic separation.
  - `RecordingText` holds the words on screen, the same as `STOP_TEXT` in the web preview.
  - `RecordingActivityContent` is the Live Activity payload.
  - `RecordingSession` is an actor that drives the engine with the client.
- `ios/KineticsAthlete` (see its README): the SwiftUI app and the widget extension (Live Activity), plus these adapters:
  - `LocationRecorder`: `liveUpdates(.fitness)`, `CLServiceSession`, `CLBackgroundActivitySession`.
  - `LocationPermission`
  - `CredentialStore` (Keychain)
  - `DeviceStatus` (`NWPathMonitor`, battery)
  - `LiveActivityController`
  - `CodeScanner` (VisionKit)
- §3's `SampleQueue` (SQLite) is **not built**: the queue is in memory until P08-M04. §5's relaunch after termination is also not built: the pass and `seq` are kept, and the app offers to continue from the foreground.
- Verified in the iOS Simulator on GitHub's macOS runners (CI job `ios-app`). **Not verified on a device.**

![The app in the iOS Simulator: code, identity, disclosure, location, joined](../screenshots/p08-m03-simulator-join.webp)

![Recording, the app in the background, and the receipt after the coach ended the session](../screenshots/p08-m03-simulator-recording.webp)

## 14. Built in P08-M04 (D-048)

- `RecordingJournal` (KineticsCore): `state.json` (atomic) and `queue.jsonl` (append-only, replayed on load, compacted when removals dominate, torn lines skipped and counted). Written after every change by `RecordingSession`; `RecordingEngine(restoring:)` continues from it without reusing a `seq`. About 250 bytes per reading (measured on Linux).
- Storage limit: 43,200 waiting readings (12 h at 1 Hz), about 11 MB; the oldest are dropped and counted beyond it.
- `RecordingStorage` (app): `Application Support/Recording`, excluded from backup, `completeUntilFirstUserAuthentication`; erased when done, on leave and on reset.
- On launch, a valid pass plus a journal for it continues the recording by itself, or finishes the upload. Background relaunch by iOS after termination is not claimed.
- Server: after a session ends, a batch is stored up to `endedAt` (202 `sessionEnded`, `afterEnd`); readings measured after the end are refused. The phone stops recording at once and uploads the rest.
- Upload progress (`RecordingText.upload`), space used and write problems are on the recording screen.
- Verified on Linux, against the live API, and in the iOS Simulator (end the app mid-recording, open it again). **Not verified on a device.**

![Recording; continued after the app was ended and opened again; the receipt after the coach ended the session](../screenshots/p08-m04-simulator-resumed.webp)

## 15. Built in P08-M05 (D-049)

- `ios/KineticsCore/Sources/KineticsCore/HeartRate.swift`: `GATT` numbers; `HeartRateMeasurement`, `BodySensorLocation`, `BatteryLevel` decoding; `HeartRateStrap` (discovery, connection, capability detection, stale and no-contact handling, reconnection, pause outside a session); `StrapText`; `SimulatedStrap`. Tested on Linux, and against the API (heart rate stored with `source.hr`, null when stale or without contact).
- App: `StrapRadio.swift` (`CoreBluetoothStrapRadio` with state restoration; `SimulatedStrapRadio` for the Simulator), `StrapController`, `StrapViews` (strap screen, heart-rate row). `NSBluetoothAlwaysUsageDescription`; background mode `bluetooth-central`.
- Sources: `docs/ios/bluetooth-research.md`.
- Verified on Linux, against the live API, and in the iOS Simulator with the simulated strap. **No real strap or iPhone has been used.**

![Simulator (synthetic data): strap search, strap connected, recording with heart rate, recording continued after the app was reopened](../screenshots/p08-m05-simulator-strap.webp)

## 16. Built in P08-M07 (D-051)

- `ios/KineticsCore/Sources/KineticsCore/WatchHeartRate.swift`: `WatchMessage` (versioned JSON between watch and iPhone), `WatchWorkout` (the watch's rules: what is sent, when it ends), `WatchHeartRate` (the iPhone's rules: chosen, in a session, starting, live, ended, failed; freshness), `HeartRateSources.pick` (strap first), `WatchText`. Tested on Linux, and against the API (watch heart rate stored with `watch.hk`; the strap wins when both have a value).
- Watch app `ios/KineticsAthlete/Watch`: `WorkoutManager` runs an HKWorkoutSession with a live builder (`americanFootball`, outdoor), mirrors it to the iPhone and sends each new heart-rate value; `WorkoutView` shows the value, the state in words and Stop. Background mode `workout-processing`; HealthKit entitlement; companion of the iPhone app.
- iPhone: `WatchController` sets the mirroring handler at launch, learns from WatchConnectivity whether a watch is paired and the app installed, launches the watch workout with `startWatchApp` in a session, and stops it outside one. The heart-rate screen has an Apple Watch section; the row shows the value with "· watch".
- CI: job `watch-app` builds the watch app and runs its UI test in the watchOS Simulator (a real workout session there); job `ios-app` builds the iPhone app with the watch app embedded and checks the Apple Watch section's words when no watch is paired.
- Research: `docs/ios/watch-research.md`.
- **Not verified:** workout mirroring does not run in the Simulator, and no iPhone or Apple Watch has been used. The watch–iPhone link has never carried a value.

![Simulator (synthetic data): the iPhone's heart-rate screen with no watch paired; the watch app measuring, showing a value, and stopped](../screenshots/p08-m07-simulator-watch.webp)
