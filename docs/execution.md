# Planned versus executed plays (P06-M04)

_Written 2026-12-12. Code: `packages/metrics/src/execution.ts` (methods), `apps/server/src/execution.ts` (API), `packages/simulator/src/football/playreps.ts` (the synthetic "play" scenario). Screens: [`design/execution.md`](design/execution.md). Version `p06-m04`._

A **rep** is one run of a drawn play (from the playbook, [`playbook.md`](playbook.md)) found in a session's stored telemetry. The coach (or the app's suggestion) says three things the data cannot know for sure: **when the snap was**, **where the ball was and which way the offense attacked**, and **who wore which device**. With those, the drawing is placed on the field and each tracked player's stored positions are compared with their drawn alignment and movement.

What it does **not** do, by design (ROADMAP P06-M04): there is no ball, so nothing is said about catches, throws or possession; drawn players without a device, and opponents, are not guessed; no game events are invented. Comparisons are descriptions of one rep, not grades, and nothing is medical.

## 1. Research (sources checked 2026-12-12)

| Question | What the literature uses | What Kinetics does |
|---|---|---|
| Put a drawing (play frame) on recorded positions (field frame) | Least-squares rigid alignment of matched point sets: Arun, Huang & Blostein 1987 (*IEEE TPAMI* 9(5):698–700); Umeyama 1991 (*IEEE TPAMI* 13(4):376–380). With rotation fixed, the least-squares translation is the mean offset. | The field's axes fix the rotation up to a half turn (which end zone the offense attacked). The spot of the ball is the **mean offset** of the matched players at the snap; the half turn is chosen from movement (§3). |
| Which device is which drawn player | Role assignment in team-sport tracking with the Hungarian algorithm (Kuhn 1955), e.g. Bialkowski et al. 2016 (via arXiv 2502.03342 and SoccerCPD, arXiv 2206.10926). | **Hungarian assignment** on the distance between drawn and recorded positions at a few moments around the snap (§3). Only a suggestion: the coach can change every pair. |
| Compare a drawn path with a recorded one | Surveys of trajectory similarity: Tao et al. 2021 (*GIScience & Remote Sensing* 58(5):643–669); Hu et al. 2023 (arXiv 2303.05012). Measures differ in what they forgive (timing, sampling). | Two plain measures a coach can read: **distance to the drawn line** (median and 90th percentile, timing ignored) and, for each drawn point, the **closest approach** after the previous point, **when** and **in which direction** (timing kept). Nothing is interpolated. |
| Find the snap | NFL Big Data Bowl tracking carries a `ball_snap` event from the ball at 10 Hz (arXiv 2305.10262, 2502.16313). No public method was found that finds the snap from player tracking alone. | A **suggestion** from when the group starts moving together after standing (§2). Kinetics has no ball sensor; the coach confirms or moves the snap. |

## 2. Snap suggestion

- A **start**: a device stood (speed ≤ `stillMps` 0.5 m/s for ≥ 1 s, at least two speeds) and then reached `movingMps` 2 m/s within `startWindowS` 1 s. Its time is the last standing sample.
  - **Standing is shown for the whole second** (P08-R01, audit #77): an unbroken run of still speeds ending at the start must reach back to 1 s − `STILL_TOLERANCE_S` (0.1 s, for sample timing jitter) before it. A recording that begins, or a gap (consecutive speeds more than max(2 s, 3 × the track's interval) apart, as in P05-M01) that ends, less than a second before the start does not establish standing, so no start is counted there.
- A **snap candidate**: at least `minStarted` starts within 1 s; the candidate time is their median.
  - **Counts** (P08-R01, audit #78): `started` = devices with a start in the window; `of` = devices with data (a speed **or** a position) within `startWindowS` of the **candidate time**, the starters always included, so `started ≤ of`. Starts come from speed, so a device that sends speed without positions can start: it is timing evidence only. Which devices have a position to match is `devicesAtSnap` (§3); the finder says, for example, "2 of 2 athletes with data started moving together (timing from speed only: none has a stored position at this moment)". Before, `of` counted only positioned devices, around the earliest start, and could read "2 of 0". Within `snapMinGapS` 5 s of each other only the candidate where most athletes started is kept (so a few athletes jogging out of a huddle do not hide the snap that follows).
- `minStarted` comes from the play (`snapStarters`): max(2, ⌈0.6 × the drawn players whose first route or block starts within 0.5 s of the snap⌉, motions not counted), because in a drawn play most offensive linemen never move.
- Positions with `hAcc` worse than `maxAccuracyM` 10 m are not used.
- Search ranges are at most 30 min; at most 40 candidates are returned.

## 3. Assignment, ball spot and direction

- **Assignment suggestion** (`suggestAssignments`): for each direction (+x or −x) and each device as the anchor of the drawn player nearest the ball, place the drawing; cost of drawn player *p* and device *d* = mean distance at the snap, at +1.5 s and, when there are motions, at the start of the first motion − 0.5 s. Pairs farther than the gate (5 yd + the device's accuracy) cost the gate; each player also has a "no device" column at 2 × gate. Hungarian assignment; three rounds of refitting the spot from the matched pairs. The direction and anchor with the lowest total cost win.
  - **Accuracy is local** (P08-R01, audit #66): the device's accuracy in the gate is the median `hAcc` of its positions inside this snap's comparison window (§4), not of everything read for a search range, so a wider search cannot change the gate for the same evidence.
  - **Known sides are respected** (audit #70): a device registered with the team or unit "Offense" or "Defense" (any case; "Defence" too) is never assigned to a drawn player of the other side, however well it fits. Any other team label (a team name) says nothing reliable about the side and is never interpreted. Pairs with such a device are listed (`sideUnknown`), and the finder shows the whole proposed mapping; drawn **defenders** matched to a device without a recorded side are saved only when the coach ticks a confirmation (assumption: the drawn defense is usually an untracked opponent). The API refuses to save an assignment that contradicts a recorded side.
  - **What the finder shows** (audit #69): the optimizer's cost is internal. The displayed mean distance between drawing and recording covers only matched devices whose local accuracy is known and at most 5 m (`compareMaxAccuracyM`, inclusive), with its possible error: the mean accuracy of those devices + the refitted spot's error (rms(`hAcc` at the snap) / √n over all matched pairs). Devices left out are named with the reason. With no eligible device, or a spot whose error is unknown (a matched device reported no accuracy at the snap), no number is shown and the reason is (`meanDistanceUnavailable`).
- **Fitted placement** (`fitPlacement`): spot = mean (recorded − drawn) at the snap over the assigned players; spot uncertainty = rms(hAcc) / √n. Direction (`dirFrom`, P08-R01 audit #71):
  - `movement`: the drawn movement over the first 2 s agrees with the recorded movement in one direction, counting only players whose recorded displacement is larger than the sum of the accuracies at its two ends (an unknown accuracy counts as `compareMaxAccuracyM` 5 m), so GNSS noise of a standing player cannot decide it;
  - `alignment`: otherwise, the direction whose residual at the snap is smaller, when the two residuals differ by more than the rms snap accuracy;
  - `none`: neither decides; the smaller residual is used and the app says the direction is not determined by the positions and the coach should check it;
  - `coach`: the coach gave the direction; only the spot is fitted.
- **One fit for preview and save** (audit #71): the finder's spot and direction are this same `fitPlacement` on the suggested pairs (not the optimizer's internal placement), with and without drawn defenders whose side is unconfirmed (`withoutUnconfirmed`), so what the coach sees is what is saved. The app sends the fit it showed (`expectFit`); if the server's fit of the pairs being saved differs by more than 1 cm or in direction, nothing is saved and the new fit is shown for the coach to check (409 `fit_changed`).
- **When the finder cannot match** (audit #76): at a snap with fewer than two positioned devices, or no assignment, the finder names how many devices had a position at the snap (`devicesAtSnap`) and the coach can match by hand: choose the drawn player each device wore and the direction; the spot is fitted from those pairs. With no positioned device, the app says so and links to the replay.
- The coach can instead place the ball by hand (a yard at a time, flip the direction).

## 4. Comparison (`compareExecution`)

Per drawn player:

- **Status:** `compared`; `untracked` (no device assigned); `accuracy` (median `hAcc` over `compareMaxAccuracyM` 5 m, or unknown: distances withheld; 5 m itself is compared); `spot` (the ball spot was fitted, but a contributing device reported no accuracy at the snap, so the spot's possible error is unknown: distances withheld; placing the ball by hand compares); `no-data` (no stored position in the window).
- **Accuracy and cadence come from the compared positions** (P08-R01, audit #66): the median `hAcc` and the median interval are of the stored positions inside the rep's window only. The positions read a few seconds either side (to detect starts) never change the status, the possible error or the cadence shown.
- **Possible error** u = median `hAcc` + the fitted spot's uncertainty (when fitted). A fitted spot whose uncertainty is unknown is never counted as 0 (audit #67): the rep says so and its players get status `spot`. A spot placed by the coach adds nothing (the coach's placement has no measured error). Every distance in the app is shown with it, and marked "within the possible error" when it is no larger.
- **Lined up:** the stored position nearest the snap (within `nearestS` 0.5 s) minus the drawn alignment, as along (downfield/upfield) and across (offense's left/right).
- **Per drawn movement:** `startedS` and `startEvidence` (shown for routes and blocks; P08-R01, audit #79). The starts found within ±1 s of a player's drawn starts are **attributed in time order**: each movement, in order of its drawn start, takes the earliest start within ±1 s of its drawn start that comes after the start attributed to the player's previous movement, so one acceleration is never the start of two movements; a genuine second start (the player stood again for a second) goes to the later movement. `startEvidence`: `start` (a start was attributed: `startedS` is its time from the snap); `moving` (none, and the stored speed nearest the drawn start, within `nearestS` 0.5 s, is above `stillMps`: the player was already moving, continuing an earlier movement, so no start can be timed); `none` (no start, and not shown moving or no speed then).
- **Snap check** (`snapStartCheck`, audit #79): of the compared routes and blocks drawn to start at the snap (drawn start ≤ 0.5 s, players in motion left out, as `snapStarters`), how many had a start attributed within ±1 s **of the snap**. When there are some and none started, the rep screen warns that it may not be this play's snap. Movements drawn later never count, so a delayed route that starts on time cannot hide a missing start at the snap.
- **Per drawn movement, distances:** `pathMedianM`, `pathP90M` (distance from each stored position in the movement's window to the drawn polyline); for each drawn point the closest stored position **strictly after** the previous point's closest one, whether that point was reached or not (P08-R01, audit #68: closest times strictly increase along a movement, one fix never serves two points, a later real return to a point can qualify): distance, along/across, time; `reached` = within `reachM` 3 yd + u. When no stored position is left after the previous point's, the point has no evidence (`closestM` null, shown as "no stored position after the previous point"), which is not the same as a measured miss.
- **Windows:** the rep uses stored positions from min(0, first drawn start) − 1 s to the last drawn end + max(3 s, 50 % of the play); each movement uses its drawn start − 0.5 s to its drawn end + max(1 s, 50 % of its duration) (max(3 s, …) for a player's last movement), never past the next movement's start + 1 s. A start is looked for within ±1 s of the drawn start. Stored positions only; nothing is interpolated or smoothed.

- **Drawing the recorded positions** (P08-R01, audits #74, #75; `apps/web/src/lib/execution-view.ts`): a player's recorded trail runs from 0.5 s before their first **drawn** movement (taken from the drawing, whether or not the player is compared, so a player withheld for accuracy still shows their path) up to the time shown. Players with nothing drawn get no trail, only the nearest stored position. The trail is split with the gap rule of the metrics (`gapRuleS`, `docs/metrics.md`): two consecutive stored positions more than 3 × the device's median interval apart (at least 2 s) are not joined, so neither the line nor its accuracy band crosses a silence; a lone position between two breaks is drawn as a dot. The band is twice the median `hAcc` wide; with no reported accuracy there is no band, and the row says so.

## 5. Parameters (`EXECUTION_PARAMS`, returned by the API)

`maxAccuracyM` 10 · `compareMaxAccuracyM` 5 · `stillMps` 0.5 · `movingMps` 2 · `startWindowS` 1 · `snapMinShare` 0.6 · `snapMinGapS` 5 · `nearestS` 0.5 · `reachM` 2.743 (3 yd) · `assignGateM` 4.572 (5 yd). All are assumptions to tune with real recordings.

## 6. Synthetic validation (measured 2026-12-12)

_The table below was measured with the methods as first implemented. P08-R01 (2026-12-13) changed the closest-approach order (§4), local accuracy and known sides (§3); the validation has not been re-run since, so its "drawn points reached" and assignment figures are not confirmed for the current methods._

The simulator's `play` scenario runs a drawn play rep after rep: every drawn player is a **synthetic** athlete; deliberate differences from the drawing (assumptions, not measurements of real athletes): alignment SD 0.4 m, start 0–0.25 s after the snap on offense and 0.3–0.5 s on defense, each drawn point moved by SD 0.5 m, speed min(planned, 0.95 × top speed) with acceleration, a walk back and a 5–10 s huddle between reps.

Ten seeds × 4 simulated minutes (72 snaps), test play `gun-2x2` vs `d-43` (6 movements), sampled directly from the simulation (Gaussian position noise, reported `hAcc`, no device model). Measured with the methods above against the simulation's known answers; "Snaps found" counts candidates within 2 s of a true snap (no other candidates were found):

| Sampling, noise SD | Snaps found | Snap error (s) median [min, max] | Assignments right (all / players who move) | Direction | Spot error median / max | Drawn points reached |
|---|---|---|---|---|---|---|
| 10 Hz, 1 m | 69 / 72 | +0.23 [+0.12, +0.33] | 93.5 % / 100 % | 69 / 69 | 0.29 / 0.77 m | 552 / 552 |
| 2 Hz, 1 m | 69 / 72 | +0.03 [−0.25, +0.30] | 93.9 % / 100 % | 69 / 69 | 0.24 / 0.68 m | 552 / 552 |
| 1 Hz, 1.5 m | 50 / 72 | −0.02 [−0.56, +0.33] | 84.5 % / 97.3 % | 50 / 50 | 0.37 / 1.10 m | 393 / 400 |
| 1 Hz, 2.5 m | 50 / 72 | −0.02 [−0.56, +0.33] | 69.0 % / 91.3 % | 50 / 50 | 0.60 / 1.72 m | 390 / 400 |

- **Through the production path** (Simulation Lab runs, devices simulated by the phantom device model and stored by the ingestion API, 2026-12-12): vests at 10 Hz, 3 min, seed 7: all 6 snaps found, plus 1 false candidate (3 athletes jogging out of the huddle 24 s after a snap); watches at 1 Hz, 2 min, seed 8: all 4 snaps found, plus 1 false candidate. A first version kept the earliest candidate and dropped others within 5 s: there, a false candidate 4 s before a snap hid that snap; the rule above fixed it (regression test in `execution.test.ts`). A false candidate's comparison shows no drawn route or block starting near the snap, and the rep screen then says so.
- Offline runs (the table) had no false candidates: their speeds are the simulation's own plus small noise, while the phantom devices' speeds are noisier.
- Wrong assignments are almost all **swaps between neighbours standing 1.2–1.4 m apart** (offensive and defensive linemen). At 1 Hz the standing-then-moving test misses about a third of the snaps (it needs two still speeds in a second).
- The closest approach to a drawn point comes a median **1.2–1.4 s later than drawn**: the drawing's timing is constant speed from a standing start, the synthetic athletes accelerate. The app says so on the screen.
- At 7 m reported accuracy (watch class) every player is withheld (`accuracy`), as intended.
- **SYNTHETIC ONLY.** This shows the methods recover what the simulation did. It says nothing about real athletes, real devices or real plays.
- Tests: `packages/metrics/src/execution.test.ts` (32), `packages/simulator/src/football/playreps.test.ts` (6), `apps/server/test/execution.test.ts` (9), `apps/web/src/lib/execution-view.test.ts`, `e2e/tests/execution.spec.ts`.

## 7. Limitations

- No ball and no events from the field: the snap is inferred from movement, possession and outcomes are never shown.
- Consumer GNSS (a few metres) cannot separate linemen; the suggestion can swap neighbours and the coach must check it. Distances under the possible error are labelled as such.
- A play is compared with its version at the time of the rep (stored with the rep); later edits to the play do not change it.
- Only movement drawn from the snap (and motions before it) is compared; coverages, reads, option routes and blocking outcomes are not modelled.
- Not tried on real recordings; all parameters are assumptions.
