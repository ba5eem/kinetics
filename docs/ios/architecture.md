# Kinetics iPhone app — architecture (P08-M01)

_Status: accepted (D-045, approved by the owner with P08-M01 on 2026-12-13: "Approved, continue"; ROADMAP P08-M01: Approved and completed). Written 2026-12-13; later milestones and the P08-R01 audit remediation add §13–§20. Platform facts and their sources are in [`research.md`](research.md) (checked 2026-12-13); `[Sxx]` refers to its sources table._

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

Why this split: the wire format, the code rules, the mapping of sensor values and the stop rules are where bugs would corrupt data or keep tracking after it should stop; they are tested by CI on every pull request and every push to `main` (the workflow's triggers), including against the real API (§9). The framework adapters are small and depend on device behaviour that only a device can show.

## 4. Enrollment on the phone

1. **Scan in the app.** The coach's QR code holds `https://<school server>/enroll#CODE` (P07-M04). The app scans it with VisionKit (`DataScannerViewController`, iOS 16+, A12 or later) and falls back to `AVCaptureMetadataOutput` [S74–S77]; `NSCameraUsageDescription`. `EnrollmentCode.parseLink` accepts only that shape (scheme, host, optional port, path `/enroll`, the code as the fragment; no user, password or query) and returns a `ServerAddress` built by the same policy as a typed address (HTTPS; HTTP only to a loopback address, for development) and the normalized code; anything else is refused (P08-R01, #178). Typing is the alternative: server address (remembered after the first join) + code.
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
- **Stopping** is decided by `RecordingGate` (core, tested): the person's Stop; `409`/`404` (session ended or unknown); `401`/`403` (device removed, consent withdrawn, credential refused); the credential's own expiry on the device clock — even offline; `400`/`413`/`422` other than a clock problem (stop instead of recording data that will never be accepted; a native-specific policy, see §19); `422 sample_time_in_future` (`clockAhead`: recording stops, the readings are kept and offered again); location permission withdrawn; Core Location's stream ending for good (`locationUnavailable`, §19). Once stopped, the same credential never records again. Stopping ends the background activity session and the service session at once, which removes the blue indicator.
- **Precise location:** approximate fixes (kilometres) are refused and the person is asked, in the foreground, to allow precise location; temporary full accuracy cannot be requested from the background [S19].
- Open risk: a forum thread reports background deliveries stopping after 2–5 minutes on iOS 27 (content not readable) [research §2]. **Recording with the screen locked must be measured on a device in P08-M03 before any claim.**

## 6. Data on the phone

| Data | Where | Protection |
|---|---|---|
| Device credential | Keychain | `AfterFirstUnlockThisDeviceOnly` [S62] |
| Queued samples, `seq` counter, session/device ids | A journal (`state.json` + `queue.jsonl`, §14) in Application Support, excluded from backup. Planned as SQLite; built as a journal (D-048) | Default class `completeUntilFirstUserAuthentication`: writable while locked after the first unlock [S55–S61]. Not `completeUnlessOpen`: SQLite's WAL side files are reopened, which that class forbids while locked (inference; no Apple statement found). |
| Server address | UserDefaults | Not secret |

- Data is minimal: no names beyond the label the server returned, no contacts, no photos, no health records.
- Queued samples are deleted only once the server acknowledged them: a `202` whose non-negative `accepted` + `duplicates` (+ `afterEnd` after the end) equal exactly the number of samples sent; any other `202` (empty, malformed, negative, partial, oversized) confirms nothing and the samples are retried with the same `seq` (P08-R01, #172). They are also deleted when the person leaves the session.
- **Restoration contract (P08-R01, #170, #222, §17):** recording state has one owner, the `RecordingSession` actor. It keeps two independent records: the journal snapshot (`state.json`) and `DurableRecordingState` in the pass's Keychain item (bound to the enrollment, erased with it). Start writes the Keychain record *active* before location starts; any stop writes *stopped(reason)* to both (retried on every change until written). After the app was ended, recording continues by itself only if **both** say active; either one saying stopped wins with its reason; a Keychain record that never reached *active* means "not certain" and nothing restarts (`recoveryUncertain`). Upload of what was measured before is separate from recording authority and continues when the reason allows. A fresh enrollment has its own record and starts normally.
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
- Who runs what (`.github/workflows/ci.yml`, on pull requests and pushes to `main`; #185): the CI job `ios-core` (Ubuntu 24.04, swift.org toolchain) runs `swift test` (Swift), the targeted TypeScript contract check `pnpm --filter @kinetics/telemetry exec vitest run src/ios-contract.test.ts` (the same fixtures through the server's schemas), and `live-contract.sh` (the live API). So `ios-core` alone verifies both implementations of the wire format. The separate `test` job also runs `ios-contract.test.ts`, as part of the whole TypeScript suite (`pnpm test`). The app targets are built only in the macOS jobs `ios-app` and `watch-app`.
- The test counts in this section are those of P08-M01; later sections list what each milestone added.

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
- Storage limit: 43,200 waiting readings (12 h at 1 Hz), about 11 MB; the oldest are dropped and counted beyond it. Thinning follows a one-second schedule with a 50 ms tolerance per slot that does not accumulate (#218), so 43,200 readings always cover at least 43,199 s.
- `RecordingStorage` (app): `Application Support/Recording`, excluded from backup, `completeUntilFirstUserAuthentication`; erased when done, on leave and on reset.
- On launch, a valid pass plus a journal for it continues the recording by itself, or finishes the upload. Background relaunch by iOS after termination is not claimed.
- Server: after a session ends, a batch is stored up to `endedAt` (202 `sessionEnded`, `afterEnd`); readings measured after the end are refused. Readings timestamped more than 5 minutes before the device was registered are refused too (`beforeStart`, P08-R01 #228); the acknowledgment counts both. The phone stops recording at once and uploads the rest.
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

## 17. Audit remediation P08-R01 (iOS batch 01)

- **Admission (#169).** `RecordingGate.admit(measuredAt:now:maxAge:)` separates a fix's measurement time from the current clock: the gate must be open now (expiry on this clock), and the fix must be measured at or after Start (the Start instant included), before the credential's expiry, and at most `maxFixAge` (10 s) before it is delivered. A cached first fix and a pre-Start fix delivered late are refused (`beforeStart`, `stale`), counted, never queued, and do not move the last-fix time. A continued recording restarts its gate at the relaunch time, so nothing measured while the app was not running is recorded.
- **Acknowledgments (#172):** see §6. `SendOutcome.unconfirmed` backs off like a network failure.
- **Sending after a stop (#202).** Why sending ended (`Status.uploadEnded`) is kept apart from why recording stopped (the first reason, still the one shown). A refusal (`401/403/404/409/4xx`) ends sending after one request, also after the person stopped or permission was withdrawn; the credential's expiry ends sending, checked before every batch and every tick, also during a stopped drain. A batch already on its way when sending ends is counted by its answer.
- **Stop does not wait for the network (#203).** `RecordingSession` is an actor whose `stop`, `tick` and `status` run while an upload waits. The app stops Core Location and the background session before awaiting anything, runs uploads in their own task, and refreshes the screen and expiry every second regardless of the upload. While a slow final upload runs, the screen says "Tracking is off", keeps the pending count and offers "Leave now".
- **Remote end without a reading (#204).** New route `GET /v1/device/session` (device credential only; `200 {"state":"active"}`, `401` revoked/expired, `404 session_not_found`/`device_not_registered`, `409 session_ended`). Start asks it first: an ended session or removed device never starts location services. While recording with nothing to send, the phone asks every `sessionCheckInterval` (30 s); a batch the server accepts counts as an answer; a restored recording asks at once. **Bound:** a reachable end or removal stops recording within 30 s plus the request timeout (20 s). **Offline limitation:** without a connection the phone cannot learn of the end; it keeps recording until the credential's expiry on its own clock, and the server refuses (and the phone discards, counted) anything measured after the end once it reconnects. An unknown answer (offline, 5xx, an older server without the route) never stops or blocks Start.
- **Sequence numbers (#206).** Before a reading with `seq` at or above the durable reservation can be sent, `RecordingSession` raises the reservation (in blocks of 600, one Keychain write per block, never per reading) in `DurableRecordingState`; if that write fails, those readings stay on the phone and the screen says the place in the sequence could not be saved. A new recording starts at the reservation, so a crash or a failed or late write can never make a new reading reuse a number that reached the server. Keychain failures are told apart: Simulator restriction (`errSecMissingEntitlement`), locked phone, anything else.
- **Journal (#222, #223, #225).** `queue.jsonl` starts with a counters checkpoint; removal lines carry how many were sent and discarded. Counters are rebuilt from the same lines as the queue, so a crash between any two writes leaves `recorded = sent + waiting + discarded` (losses on disk are reported as unreadable lines), and a resent, already counted reading is never counted twice. A failed write marks the journal dirty; the next write rebuilds both files from the current state and only then does the warning clear. A torn last line is ended with a newline before anything is appended (a complete record that lacked its newline stays valid; an interrupted repair is simply repeated).
- **Unreadable storage (#224).** `RecordingJournal.load` and `CredentialStore.load` return "absent" only when nothing exists; a file or Keychain item that exists but cannot be read (for example before the first unlock) or is damaged is an error. The app then keeps everything, records and sends nothing, and shows "Recording kept on this phone" with **Try again** and **Remove it from this phone**.
- **Disclosure answers (#205).** `DisclosureConsent` binds agreement and the adult self-test confirmation to the identity (code, disclosure version, roster entry, name and marker, "this is me"). Changing any of them, or Back to the identity screen, clears both; the join is submitted only if they still match.
- Verified: KineticsCore on Linux (`swift test`), the server tests, and the live contract suite against a local API. **Not compiled here:** the app target changes (AppModel, CredentialStore, views, adapter and UI tests) are built and run only by CI on macOS.

## 18. Audit remediation P08-R01 (iOS batch 02)

- **Wire time (#175, #176).** `WireTime` formats and parses by hand on calendar fields. `format` returns nil (never traps) for a non-finite date or one outside years 0000–9999; `Sample` encoding then throws an `EncodingError`, `FixMapping` refuses the fix (`invalidTime`, counted), and the engine never queues it. `parse` accepts exactly what the server's `z.iso.datetime({ offset: true })` accepts — `YYYY-MM-DDTHH:MM:SS`, optional fraction, `Z` or `±HH:MM` — consumes the whole string and validates the calendar (no 30 February, hour 24 or second 60). Sample decoding and the credential's expiry use it, so an invalid expiry is no expiry (no recording), never a different deadline. `Fixtures/times.json` is checked by both the Swift tests and `packages/telemetry/src/ios-contract.test.ts`.
- **Sequence numbers (#177).** `Sample.seqRange` is `0…Number.MAX_SAFE_INTEGER`, as `sampleSchema`; the mapper refuses a number outside it (`sequenceExhausted`) and encoding throws. `BatchPlanner` sends an identical repeat once (a resend stays idempotent), and refuses before upload a conflicting duplicate (same seq, other contents), an out-of-range seq or an unencodable sample, across the whole queue so a batch split cannot hide a conflict. Boundaries are pinned in `Fixtures/samples.json` for both sides.
- **Enrollment links (#178):** see §4. Every accepted QR link yields a `ServerAddress` with the same scheme, host and port; a typed address follows the same policy (no user, password, query or fragment).
- **Coordinates (#179).** The Swift `Sample` supports three wire shapes: geographic (`lat`/`lon`, what the phone records), local (`x`/`y`, metres, from phantoms and local positioning systems) and none. Both pairs survive a decode and re-encode; half a pair or both pairs are refused when decoding and encoding, as `sampleSchema` refuses them.
- **Stopping without a fix (#173).** Clock events: the app's 1 Hz ticker while it runs (`tick` stops at the expiry instant, also with no fixes) and `reconcile` when the app returns to the foreground, so a deadline passed while suspended applies at once. iOS may suspend the app (for example while Core Location pauses a stationary phone); no claim is made about background scheduling on a device. Permission events: `LocationPermission` reports every authorization change and the recorder reports `accuracyLimited`/denied updates; **withdrawal and reduction to approximate location both stop recording** (`permissionWithdrawn`), without needing a fix or an upload, and an approximate fix is treated as the same signal. Restoring precise permission never restarts a stopped recording. `RecordingSession.onStop` runs once, whatever stops recording; the app stops Core Location, the background session and Bluetooth there.
- **One owner per recording's files (#226).** Each recording lives in `Application Support/Recording/<session>.<device>` (`RecordingStore`); files from older builds in the root are moved into their recording's directory. Finishing, resetting or starting another recording retires the old journal synchronously (a lock serializes it with a write in progress); a retired or erased journal never writes again, a retired session ignores upload answers and ticks that arrive after an `await`, and the durable Keychain record is only ever written into its own enrollment's item. Cleanup erases only the owning directory; an erased journal never deletes the path again.
- **Late upload refused (#229).** The send count limit was already fixed by #202 (one request after a refusal); the remaining defect was the late-upload flag, which stayed set after `401`/`403`/`4xx`. Any refusal now clears it and persists `uploadEnded`, the rest is discarded and counted, and a reopened app does not resume the drain.
- **Verified storage and erasure (#230).** `RecordingFileSystem` (app: `ProtectedFileSystem`) provisions the directory with `completeUntilFirstUserAuthentication`, sets and reads back `isExcludedFromBackup` on the root and the recording's directory, and checks each file's protection class after creation, atomic replacement and compaction. Any failure is a failed write shown on screen; there is no temporary-directory fallback, and Start refuses (before location starts) when the storage cannot be verified. Erasure reports failure; the receipt says nothing is kept only after deletion was confirmed, otherwise it says so and offers "Try deleting again". On a device, a file or directory that does not report a protection class is treated as unverified (the Simulator may not report it); **this has not been checked on an iPhone.**
- **Bluetooth (#239, #240, #241).** Every Core Bluetooth event and command names its peripheral, and characteristics their service (`subscribe`/`read` target exactly the chosen peripheral's service). Heart rate is taken only from the chosen strap's 180D/2A37 after `didUpdateNotificationStateFor` confirmed the subscription on the current connection; discovery answers and didConnects are accepted once per connection. Eligibility (`SensorEligibility`) is a valid joined pass or a running recording, never the screen or a pending upload: Stop, permission loss, a terminal session event and a joined pass's expiry disconnect at once while the queue keeps uploading. `pause()` stops scans, clears the nearby list and retries; a late discovery or choice while paused connects nothing. Restored links and scans (`willRestoreState`) are reconciled once both the radio and the session are known: unwanted links and scans are cancelled; the chosen strap's existing connection is adopted and rediscovered without a second didConnect; a pending connection is not issued twice; duplicate restoration or power callbacks start nothing.
- **Physical-device verification still needed (#241, #230):** state restoration only happens on a device (iOS relaunching the app for a Bluetooth event); with a real strap and iPhone: (1) join, connect a strap, record; (2) have iOS end the app (not a force-quit) and bring the strap event back; check the strap row resumes heart rate without reconnecting; (3) repeat after the pass expired or the person stopped, and check the strap disconnects and no scan runs; (4) check file protection is reported on the recording directory and both files. None of this has been done.
- Verified: KineticsCore on Linux (`swift test`), `packages/telemetry` tests, and the live contract suite. **Not compiled here:** the app target changes (AppModel, RecordingStorage, StrapRadio, StrapController, LocationRecorder, views, adapter test) are built and run only by CI on macOS.

## 19. Audit remediation P08-R01 (iOS batch 03)

- **Refused batches (#180).** One decision table, `ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/send-outcomes.json`, says what the web publisher (`classifySendFailure`) and the app (`SendClassifier`) do for every answer: no answer, `5xx`, `429` (both retry); `401`/`403`, `404`, `409` (both stop); `400`, `413`, `422 synthetic_mismatch` (web drops that batch and continues; the app stops and discards, counted, because its batches are built and checked by KineticsCore, so every later one would be refused too); `422 sample_time_in_future` (web drops; the app stops recording with **`clockAhead`** — "This phone's clock is ahead of the server", with what to check — and keeps the readings unconfirmed on the phone, offering them again with backoff, since they become acceptable as the server's clock catches up). Both test suites read the table: a classifier that drifts from it fails, and so does any difference from the web without a documented `nativePolicy`.
- **Claim answers in context (#181).** `KineticsClient.claim` refuses a pending answer without a non-empty polling token, a match number and a valid deadline (`APIError.invalidPendingReply`), and a `collected` answer (a poll-only outcome). A poll's pending answer may omit the token: `ApprovalWait` keeps the one from the claim. Denied, expired and collected decode to exactly themselves; an unknown status or a malformed body is `unexpected_response`.
- **Reviewed enrollment (#182).** `EnrollmentReview` holds the code exactly as looked up with the server's answer (a new code or a new lookup is a new review). `ReviewedEnrollment(review:identity:consent:)` succeeds only when the identity is for that code and disclosure version, the answers (`DisclosureConsent`) were given for that exact identity, agreement and (for real adult developer tests) the adult confirmation were given, and the selection fits the code: "this is me" for an invitation, an offered roster entry, or a name (1–60) and marker (1–3). `ClaimRequest`'s field-by-field initializer is internal; outside KineticsCore a claim can only be built from a `ReviewedEnrollment`, so the positive-only wire contract is kept and nothing unconfirmed can be sent.
- **Expired pass at Start (#207).** `DeviceCredential.usability(now:)`: usable strictly before the expiry, expired at and after it, `invalidExpiry` for a time that cannot be read. The app checks it before Start (before any network request or sensor), again after the session check, when the pass timer fires and on return to the foreground; an unusable pass is cleared, Bluetooth stays off, and "This pass can't be used" explains why with **Join again**. Start is disabled for an unusable pass, and a claim answer with an unusable pass never reaches the joined screen.
- **In-flight readings (#208).** The queue limit counts only readings waiting on the phone; readings in a request on its way are never dropped (after its answer the limit applies to all). Leaving while a request is on its way counts its readings as `unconfirmed`, not deleted; the upload is not cancelled, and its answer, if it still arrives, settles them as sent or discarded. The receipt says how many were being sent when the person left.
- **Location stream ending (#209).** `LocationRecorder` reports `.ended` when Core Location's stream finishes or throws without `stop()`, after releasing its task and both sessions (so `isRunning` is false and it can be started again). `LocationStreamRecovery` restarts it up to 3 times (after 1, 2, 4 s) while recording, a delivered fix resets the count, and then recording stops with **`locationUnavailable`** ("Location stopped working"); a temporary "unavailable" keeps the stream, and a stop the app asked for never restarts.
- **Fix times (#210).** A fix measured more than `maxFutureSkew` (1 s) after it is delivered is refused (`future`, counted) before it can move the ordering watermark. GPS freshness (`Status.lastFixAt`) is the measurement time: a delayed fix that is still admitted is kept, but does not make the band say "Recording" if it is older than the 10 s stale threshold.
- **Delivery words (#211).** "✓ Sent to your coach" only when the server has confirmed readings and none are waiting; before the first acknowledgment and while readings wait, the band says "Sending N readings" with the confirmed count (or "kept on this phone" when offline or failing). Once stopped, the timer is frozen at the stop time, the Position row reads "Off · tracking ended", and the upload row shows retries. The Live Activity's detail comes from the same rules (`RecordingText.activityDetail`).
- **Disclosure (#212).** `TRACKING_DISCLOSURE` 2026-12-14 names battery level and what a join request sends the coach (the name or roster entry and a description of the device) before approval; `contract.json` pins it for both sides. The app refuses a lookup whose disclosure does not name every measurement it sends (`missingMentions`). The waiting screen says what the coach already sees and that location is shared only after approval and Start; a declined request says the server keeps the request. The live contract checks the disclosure against the declared capabilities, the stored battery value and the request fields the coach sees.
- **One claim at a time (#213).** The permission prompt's answer and a return from Settings both go through one transition, which sets "claiming" synchronously and takes a `ClaimAttempts` tag; a second trigger does nothing, and an answer arriving after Cancel or for a superseded attempt changes nothing.
- **Approval wait (#214).** `ApprovalWait` polls with the claim's token until the server's deadline (shown on the waiting screen), backs off after failures (2 s doubling to 30 s, never past the deadline), ends with an explanation on a permanent error (`request_not_found`, other 4xx, an unreadable answer) and with "did not approve in time" at the deadline. Cancellation during a sleep or a request returns `cancelled`, and the app also ignores answers for a wait it replaced.
- **Lock Screen indicator (#215).** The in-app "Lock Screen" row follows ActivityKit's own state, read on every update (about once a second while recording): shown, not up to date (stale), removed by the person, ended, or off in Settings. Every presentation — Lock Screen, expanded, compact and minimal Dynamic Island — renders one `ActivityPresentation`: stale content shows "?", "Not updated" and no ticking time; a stopped recording shows its frozen time. The joined screen promises a Lock Screen display only when Live Activities are allowed.
- **Device verification procedure (#215, #209; not done):** on an iPhone with a real session: (1) start recording, lock the phone, check the Lock Screen and Dynamic Island (compact and minimal: start another activity, e.g. a timer) show "● Recording" with a counting time; (2) swipe the activity away on the Lock Screen, unlock, check the Lock Screen row says "Removed from the Lock Screen"; (3) start again, turn Live Activities off for Kinetics in Settings, check the row says so and the joined screen does not promise a Lock Screen display; (4) put the app in a state where it cannot update (for example, pause it in the debugger) for more than 2 minutes and check every presentation shows "? Not updated" without a ticking time; (5) stop and check the frozen time. Core Location stream termination cannot be forced on a device without fault injection; the adapter test covers it with an injected stream.
- Verified: KineticsCore on Linux (`swift test`), `packages/telemetry` and web publisher tests, and the live contract suite against a local API. **Not compiled here:** the app target changes (AppModel, LocationRecorder, LiveActivityController, views, widget, adapter tests) are built and run only by CI on macOS; no UI test was added for these flows.

## 20. Audit remediation P08-R01 (iOS batch 04)

- **Retry cadence (#216).** `RecordingEngine.setOnline` acts only on a real offline→online transition: then one immediate attempt if readings wait. Repeated "online" path updates keep the current backoff (up to the cap) and the normal sending cadence; `DeviceStatus` forwards only reachability changes.
- **No resend after a restart (#231).** The snapshot keeps `lastAcceptedAt`, the measurement time of the newest admitted fix; a restore takes the later of it and the newest queued reading. A fix measured at or before it is refused, so a clock set back or a fix within the skew window is never queued twice. Older snapshots without the field fall back to the queue.
- **Expired kept recordings (#232).** The core already closed the upload at restore when the pass had expired (ios-01, #202). The app no longer wipes an expired pass at launch: it restores the recording, which finishes without a request and shows the receipt (what was sent, what could not be sent), then clears.
- **Off-main recovery (#233).** `RecoveredRecording.prepare` reads, compacts and rebuilds a kept recording off the main actor (`Task.detached`), behind a "Recovering" screen that offers "Don't continue recording" (the upload of what is kept still finishes). The queue is sorted only when it is not already in order. Benchmark in `Batch04Tests` (Linux x86_64, debug build, 2026-12-14): 43,200 readings (12 h at 1 Hz) with removal history, 11.1 MB on disk, restored in about 0.75 s; resident memory grew from about 59 to 77 MB. **Not measured on an iPhone.**
- **Honest counts (#235).** Progress and receipt use one total: sent + waiting + discarded + unconfirmed. "All N readings uploaded" appears only when nothing was discarded or unconfirmed. The recovery note says "Readings kept on this phone were not lost" only when no record was unreadable; otherwise it says how many records could not be read back. When sending ended for another reason than the stop, the receipt says why.
- **Heart rate at the fix's time (#242).** Strap and watch keep a short history (32 entries); a fix takes the latest value measured at or before its own measurement time (within the stale limit) or, if none, the first within 1 s after it, never a later notification delivered with a delayed fix.
- **Strap setup (#243, #244, #245).** After connecting, the strap is checked: discovery, then subscription to 2A37, each with a 10 s timeout and up to 3 attempts (backoff); "ready" only after the subscription is confirmed. A device with no 180D service or a read-only 2A37 is shown as unsupported; failures offer "Try this strap again", "Choose another strap" or "Open Settings". A subscription that stops is requested again. Optional services (battery, body location) failing never block heart rate. Every new connection starts from an empty capability snapshot; a failed battery read is unknown (null), a fresh 0 % is shown.
- **Simulator walks (#217, #234, #237).** `RecordingFlowUITests` has two required walks. The first covers an interruption while offline (`KINETICS_SIM_OFFLINE=1`) then online, checking that kept readings arrive once, in order, without seq reuse. The second covers Stop while waiting for GPS (`KINETICS_SIM_FIX_DELAY`, Accessibility XXXL text, cancel then confirm) and an interrupted stopped upload. The app reads these switches only under `#if targetEnvironment(simulator)`. Missing fixture values fail rather than skip. `scripts/check-ui-results.py` fails CI when a required walk is missing, skipped or failed, and writes `build/result-summary.txt` with the last `KINETICS-PHASE` and a failure category. Past red runs were mostly XCUITest launch/activate timeouts after the background step, so the walk no longer calls `app.activate()`.
- Verified: KineticsCore on Linux (`swift test`), the live contract suite, and the UI test fixture against a local API. **Not compiled here:** the app target changes (AppModel, RecordingStorage, DeviceStatus, StrapRadio, StrapController, WatchController, views, adapter and UI tests) are built and run only by CI on macOS. No strap, watch or iPhone was used.
