# Kinetics athlete app (iPhone)

The iPhone app an athlete uses to join one session and record their phone's position during it (P08-M03, design
D-046, architecture D-045, recording D-047). The rules that decide what is recorded, sent and stopped are in
[`../KineticsCore`](../KineticsCore) and are tested on Linux; this folder holds the SwiftUI app, the Lock Screen
Live Activity, and the adapters to Apple's frameworks.

> **Safety:** outdoor, non-contact training only. Never carry a phone in tackling or contact drills.
> GPS on a phone is not professional-grade tracking and does not work indoors.

## What it does
- **Join:** scan the coach's QR code (VisionKit) or type the server and code → "Is this you?" on the pass card →
  what the phone will share (the server's disclosure) → location permission (**While Using the App** only, never
  Always) → joined, or a match number for the coach to approve.
- **Record:** after **Start recording**, Core Location's live updates (fitness configuration) with a background
  activity session, so recording continues with the screen locked; iOS shows its location indicator. The screen
  shows one state band: **! Waiting for GPS**, **! Recording · on phone** (readings kept while offline) or
  **● Recording · ✓ Sent to your coach** (only once the server confirmed every reading; before that "Sending N
  readings", #211), a large timer (frozen once stopped), position accuracy, connection, readings recorded and
  sent, battery. The Lock Screen and Dynamic Island show the state, the timer and readings waiting — never a
  position, heart rate or name.
- **Stop:** **■ Stop sharing** (asks first); or by itself when the coach ends the session, removes the phone,
  the pass expires on the phone's clock (even offline), or location permission is turned off. Core Location and
  the background session stop at once, before any upload is awaited; a slow final upload continues with the
  screen saying tracking is off. The receipt says why it stopped, what was sent and what was not. Start first asks
  the server whether the session is still running; while recording with nothing to send (standing still, no GPS),
  the phone asks again every 30 seconds, so a coach's end or removal stops it within about 50 seconds when the
  phone is online. **Offline, it cannot know:** it stops at the pass's expiry on its own clock, and anything
  measured after the end is refused by the server and deleted from the phone (counted) when it reconnects.
- **Measurements:** latitude, longitude, horizontal accuracy, speed and speed accuracy, course and course accuracy
  (when moving), battery level; unknown values are sent as null, never 0. Approximate, simulated (on a device),
  invalid and out-of-order positions, and positions measured before Start or delivered more than 10 seconds
  late (cached), are not recorded and are counted on screen. At most one reading per second, on a one-second
  schedule: a position up to 50 ms early for its second is taken (GPS timing varies by a few milliseconds), but
  early arrivals never add up, so N readings always span at least N − 1 seconds (#218); a batch every 2 seconds.
- **Offline and interruptions (P08-M04):** every reading is written to this phone as it is taken
  (`Application Support/Recording`, excluded from backups, encrypted until the first unlock after a restart).
  Up to 12 hours of readings (about 11 MB) wait while offline; the screen shows the space used. If the app is
  ended while recording, opening it again continues the recording by itself ("Continued after the app was
  closed") with no reading resent or renumbered; a stopped recording finishes its upload ("Uploading X of Y
  readings"). If the coach ended the session while the phone was offline, readings measured before the end are
  still uploaded; those measured after it are not stored and are counted. The files are erased when the upload is
  done or the person leaves. A recording the person stopped (or that stopped for any other reason) never starts
  again by itself. If the kept files or the pass cannot be read when the app opens (for example before the
  phone's first unlock), nothing is erased: the app says so and offers **Try again** or **Remove it from this
  phone**.

- **Heart-rate strap (P08-M05, optional):** any strap that uses the standard Bluetooth heart-rate service. Open
  **Heart rate** on the pass or while recording; Bluetooth permission is asked then. The screen lists straps nearby
  (each with a short tag, so two straps with the same name differ; tapping one asks before connecting), shows live bpm, body location, the strap's battery and maker, and reconnects by itself if the strap is lost. Heart
  rate goes into each reading (unknown when stale or without skin contact, never 0); the strap is connected only
  during a session. The Simulator has no Bluetooth, so it offers a simulated strap labelled synthetic.

- **Apple Watch (P08-M07, optional, not yet device-tested):** the Kinetics watch app (target KineticsWatch, built
  with the iPhone app) measures heart rate in a Football workout and sends it to the iPhone over HealthKit workout
  mirroring. Choose **Use my Apple Watch** on the heart-rate screen; in a session the iPhone starts the watch
  workout, and stops it when the session ends. A strap's value is used when both have one. The watch saves the
  workout in the athlete's Health app; Kinetics does not read Health data. Mirroring does not run in the Simulator,
  and no watch has been used, so the iPhone–watch link is **unverified**.

## Run it
You need a Mac with Xcode 26 and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).

```bash
cd ios/KineticsAthlete
xcodegen generate
open KineticsAthlete.xcodeproj
```

- **Simulator:** choose an iPhone simulator and Run. The Simulator's location is simulated, so the app records
  only into a **synthetic** session and labels every reading synthetic. Use Features › Location (or
  `xcrun simctl location`) to move. `scripts/ui-test-fixture.sh` prepares such a session on a throwaway server.
- **iPhone:** select the KineticsAthlete, KineticsWidgets and KineticsWatch targets, set your Team under Signing & Capabilities
  (a free Apple ID works for your own device; change the bundle identifier if Xcode asks), connect the iPhone and
  Run. A real phone records only into a real (non-synthetic) session; until real-student-data work is approved,
  that means an adult developer testing on themselves (`purpose: developer_test`). The school's server must be
  reachable over HTTPS with a publicly trusted certificate.

## Tests
- `../KineticsCore`: `swift test` (Linux or Mac) — recording engine, wire format, stop rules; plus
  `scripts/live-contract.sh` against a running API.
- This app, in the iOS Simulator: `scripts/ci-simulator.sh` (used by the CI job `ios-app` on GitHub's macOS
  runners): unit tests of the adapters, and a UI test that joins a synthetic session on a real local API, records
  a simulated route, keeps recording with the app in the background, continues by itself after the app is ended
  and opened again, and stops when the coach ends the session.
  Screenshots are exported to `build/screenshots`.

## Not yet (later milestones)
- Whether iOS relaunches the app by itself after ending it during a background recording is not verified; the
  recording continues when the app is next opened.
- No real strap has been tested (none bought; buying hardware needs approval). Apple Watch (P08-M07), signed telemetry with a Secure Enclave key (D-045).
- **Not tested on a physical iPhone yet.** Recording with the screen locked, battery use and accuracy on a field
  must be measured on a device before any claim.
