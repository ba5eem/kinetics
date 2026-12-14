# Audit batch ios-04 (P08-R01): iOS retries, recovery, heart-rate timing, strap setup, Simulator walks

Checked on 2026-12-14 against `940756e`, after batches ios-01 to ios-03. I reproduced each finding in the code or with a failing test before fixing it. I also reverted each core fix to confirm that its new tests then fail:

| Fix reverted | New test issues |
|---|---|
| #216 | 8 |
| #231 | 10 |
| #235 | 3 |
| #242 | 10 |
| #243/#244 | 15 |
| #245 | 3 |

Logic lives in KineticsCore where possible and was tested on Linux with Swift 6.4.3. The app target (`ios/KineticsAthlete`) cannot be compiled here. It needs CI on macOS (the `ios-app` job). Details are in `docs/ios/architecture.md` §20.

| Issue | Severity | Outcome | What was done | Test(s) added or run |
|---|---|---|---|---|
| #216 | Medium | fixed (app part needs CI) | `setOnline` makes one immediate attempt only on a real offline→online transition. Repeated path updates keep the backoff and the normal cadence. `DeviceStatus` forwards only reachability changes. | `repeatedOnlineUpdatesKeepTheBackoffAndTheCadence`, `failuresAtTheCapAreNotShortenedByPathUpdates`, `aRealLossAndRecoveryTriesOnceAtOnce` |
| #217 | Medium | fixed, needs CI | A second required walk, `testStopSharingWhileWaitingForGPSAndAfterAnInterruptedUpload`. It runs at Accessibility XXXL text size. Stop while waiting for GPS (the Simulator-only `KINETICS_SIM_FIX_DELAY`) is cancelled, then confirmed with readings waiting offline. The app is terminated, relaunched online, shows the receipt, and the server count is checked. The fixture creates a second synthetic session and invite. | UI test (CI only). Fixture run against a local API. |
| #231 | Medium | fixed | The snapshot keeps `lastAcceptedAt`. A restore uses the later of it and the newest queued reading, so an identical or older fix after a restart is refused. Snapshots without the field fall back to the queue. A normal restart was already protected by the #169 gate. | `anIdenticalOrOlderFixAfterARestartIsNotQueuedAgain`, `theWatermarkSurvivesTheJournalAndOlderFilesFallBackToTheQueue` |
| #232 | Medium | core already fixed (ios-01 #202, `closeUpload` at restore); app part fixed (needs CI) | The tests confirm that an expired queue never yields a batch, in all three saved states. The app no longer wipes an expired pass at launch: the recording finishes with a receipt, then it is cleared. | `anExpiredKeptQueueNeverYieldsABatchAndIsCounted` ×3, `theRecoveryFromDiskAfterExpiryMakesNoRequestAndFinishes` ×3. Adapter test `testAnExpiredKeptRecordingFinishesInEverySavedStateThroughTheAppStorage` (CI). |
| #233 | Medium | fixed (app part needs CI) | `RecoveredRecording.prepare` runs off the main actor (`Task.detached`). The app shows a "Recovering" screen with "Don't continue recording". The queue is sorted only when out of order. Benchmark: 43,200 readings, 11.1 MB on disk, about 0.75 s (Linux, debug build). | `aFullQueueWithRemovalHistoryRestoresInOrderWithExactCounts` (prints `KINETICS-BENCH`). Not measured on an iPhone. |
| #234 | Medium | fixed, needs CI | The background walk adds a terminate/relaunch interruption. The relaunch is offline first (`KINETICS_SIM_OFFLINE=1`, the count is checked), then online. The test checks that the pending readings arrive once, in time and seq order, and that new readings use higher seqs. Missing fixture values now fail the test instead of skipping it. | UI test (CI only) |
| #235 | Medium | fixed (app part needs CI) | Progress and receipt use one total: sent + waiting + discarded + unconfirmed. "All N uploaded" appears only when nothing was lost. The recovery note never says "not lost" when records were unreadable. The receipt says why sending ended. | `recoveryWordsNeverPromiseNoLossWhenSomethingWasUnreadable`, `progressTextFollowsTheSameAccountingAsTheReceipt`, `aDamagedRestoreReportsTheLossWithoutPromisingNone`. `OfflineSyncTests` expectation corrected. |
| #237 | Medium | mitigated, needs CI | Diagnosed from the logs of past runs with read-only `gh run view`. The main cause was XCUITest launch/activate timeouts after the background step. Other causes: a background-assertion failure, a screenshot timeout, four genuine assertions and two build errors. Changes: `app.activate()` was removed, the walks print `KINETICS-PHASE` markers, and `check-ui-results.py` fails the job when a required walk is missing, skipped or failed. It also writes `result-summary.txt` with the last phase and a failure category, which goes to the job summary and the artifact. | Checker run here against passing, failing, skipped and missing logs and xcresult JSON. The CI run itself has not happened. |
| #242 | Medium | fixed (app part needs CI) | Strap and watch keep a 32-entry history. A fix takes the latest value at or before its measurement time (within the stale limit), or else the first value within 1 s after. It never takes a later notification. | `aDelayedFixNeverTakesALaterNotification`, `theThreeSecondBoundaryWithTimelyBatchedAndOutOfOrderCallbacks`, `liveAndRestoredTelemetryKeepTheSelectedHeartRate`, `theWatchIsMatchedByItsMeasurementTimeToo`. Live contract updated. |
| #243 | Medium | fixed (app part needs CI) | No 180D service, or a 2A37 that cannot notify, is shown as unsupported. A discovery error is retried 3 times with backoff and a 10 s timeout, then offered as "Try this strap again", "Choose another strap" or "Open Settings". An optional-service error does not block heart rate. | `discoveryWithoutUsableHeartRateIsUnsupported` (×3), `aDiscoveryErrorRetriesABoundedNumberOfTimesThenOffersARetry`, `anOptionalServiceFailureDoesNotBlockHeartRate` |
| #244 | Medium | fixed (app part needs CI) | "Ready" only after the subscription is confirmed. A missing confirmation times out and is retried. A subscription that stops is requested again. Pending setup is cancelled on pause, forget or disconnect. Core Bluetooth errors are reported (`discoveryFailed`, `readFailed`). | `readinessWaitsForConfirmationAndMissingAcknowledgmentsRecover`, `aLostSubscriptionIsRequestedAgainAndASuccessfulRetryRestoresReadings`, `pendingSetupIsCancelledWhenTheLinkGoes` (×3) |
| #245 | Medium | fixed (app part needs CI) | Each connection starts from an empty capability, battery and body-location snapshot. A failed read is unknown (null), and a fresh 0 % is shown as 0 %. | `aReconnectionStartsFromAFreshCapabilitySnapshot`, `aFailedBatteryReadIsUnknownAndAFreshZeroIsShown`, `theRegressionHoldsAcrossPowerAndSessionChanges` |

## Verification (2026-12-14)
- `cd ios/KineticsCore && swift test`: 203 tests in 35 suites passed. The baseline before this batch was 179.
- `ios/KineticsCore/scripts/live-contract.sh` against a local API: 6 tests passed.
- `ui-test-fixture.sh` against the same local API: it printed both sessions and both codes.
- **Not run here:**
  - the app, adapter and UI tests (Xcode only);
  - a strap, a watch or an iPhone;
  - Playwright e2e;
  - `docker compose up`.

## Suggested ROADMAP/DECISIONS edits
- DECISIONS (new entry, "iOS recovery and sending integrity"):
  - The snapshot persists an admission watermark (`lastAcceptedAt`).
  - An expired kept recording finishes with a receipt and is not silently wiped.
  - Recovery runs off the main actor, behind a screen that lets the person decline to continue recording.
  - "Online" means a reachability transition, not every path update.
- DECISIONS (new entry, "Strap setup supervision"):
  - Discovery and subscription each have a 10 s timeout and up to 3 attempts.
  - Readiness requires a confirmed subscription.
  - Each connection gets a fresh capability snapshot.
  - Heart rate is matched to a fix by measurement time: at or before the fix within the stale limit, otherwise at most 1 s after.
- ROADMAP P08-R01: record batch ios-04 as fixed. #217, #234 and #237 still need a green `ios-app` CI run that shows both required walks passed (`result-summary.txt`).
- ROADMAP physical-device list: strap setup failure paths with a real strap that refuses or drops its subscription, and restore time for a full 12 h queue on an iPhone.
