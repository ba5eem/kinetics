# P08-R01 — Audit Remediation Summary

Summary of all audit remediation batches merged on `gemini/p08-r01-finish` (PR #282), verified by GitHub Actions CI run [`49422635907`](https://github.com/ba5eem/kinetics/actions/runs/49422635907) (commit `e75f9ba`, all five jobs green: `test`, `docker`, `ios-core`, `ios-app`, `watch-app`).

Note: The 28 Low/Medium issues handled in the parallel Gemini share (`#12, #22, #30, #31, #44–#47, #63–#65, #84, #104, #105, #125–#128, #145–#147, #166, #167, #199, #200, #238, #275, #276`) are tracked separately in PR #281 (`gemini/p08-r01-audit`) and are not mixed into this branch.

## Batches

| Batch | Issues | Ledger |
|---|---:|---|
| docs-misc | 6 | `docs/audit/batches/docs-misc.md` |
| hardware-docs | 15 | `docs/audit/batches/hardware-docs.md` |
| ios-01 | 12 | `docs/audit/batches/ios-01.md` |
| ios-02 | 12 | `docs/audit/batches/ios-02.md` |
| ios-03 | 12 | `docs/audit/batches/ios-03.md` |
| ios-04 | 12 | `docs/audit/batches/ios-04.md` |
| ios-05 | 18 | `docs/audit/batches/ios-05.md` |
| packages-01 | 12 | `docs/audit/batches/packages-01.md` |
| packages-02 | 12 | `docs/audit/batches/packages-02.md` |
| packages-03 | 3 | `docs/audit/batches/packages-03.md` |
| server-01 | 12 | `docs/audit/batches/server-01.md` |
| server-02 | 13 | `docs/audit/batches/server-02.md` |
| server-03 | 12 | `docs/audit/batches/server-03.md` |
| server-04 | 12 | `docs/audit/batches/server-04.md` |
| server-05 | 12 | `docs/audit/batches/server-05.md` |
| web-01 | 12 | `docs/audit/batches/web-01.md` |
| web-02 | 12 | `docs/audit/batches/web-02.md` |
| web-03 | 12 | `docs/audit/batches/web-03.md` |
| web-04 | 12 | `docs/audit/batches/web-04.md` |
| web-05 | 12 | `docs/audit/batches/web-05.md` |
| web-06 | 14 | `docs/audit/batches/web-06.md` |
| finish (#102, #277 + CI/e2e/iOS follow-ups) | 2 | PR #282 |

**Total unique issues in this branch:** 249

## Issue Index (Issue → Batch → Outcome → Commit → Regression Test)

| Issue | Batch | Severity | Outcome | Commit(s) | Regression test / verification |
|---|---|---|---|---|---|
| #2 | server-01 | High | fixed (needs CI) | — | `.github/workflows/ci.yml` docker job (not run: no Docker daemon here) |
| #3 | server-03 | Medium | fixed | — | `live-hub.test.ts` #3 (2); `live-access.test.ts` (3, test gate after the reads: a point stored during set-up arrives exactly once, an end during set-up arrives, a disconnect during the reads leaves no subscription) |
| #4 | server-01 | High | fixed | — | `api.test.ts` "publishes only the rows PostgreSQL stored… (audit #4)" |
| #5 | web-02 | Medium | fixed | — | e2e `replay.spec.ts` "the URL follows uninterrupted playback…" (URL advances, reload within one interval, nothing rewrites the URL after leaving) |
| #6 | web-02 | Medium | fixed | — | `publisher.test.ts` (3 new: the 1,2,3 / send 1,2 / push 4 interleaving with success, retry, rejection); e2e `publisher.spec.ts` with the gateway response held 3 s |
| #7 | server-03 | Medium | fixed | — | `export.test.ts` (4: writes during a streaming CSV and JSON export are not in it, abort releases the connection and ends the transaction, unknown session holds no connection) |
| #8 | web-01 | High | fixed | — | `live-state.test.ts` (2 new); e2e `live.spec.ts` "a viewer cut off from the live stream…" (routeWebSocket: cut, reconnect without snapshot, snapshot) |
| #9 | web-02 | Medium | fixed | — | `live-state.test.ts` (7 new: 1/10/20 Hz with 2 Hz backfill + live batches of 20 and a 10 s gap — earliest point kept until expiry, coverage 170 s, no trail across the gap; a 100 Hz device stays bounded). Fails before at 20 Hz. |
| #10 | packages-01 | High | fixed | — | `metrics.test.ts`: last-second optimum (2.6 → 3.8 m/s), ramp, interior maximum, 20 random irregular series vs an independent ms integral, gap/short segment stays null |
| #11 | packages-01 | High | fixed | — | `athlete.test.ts`: one speed-capable device with device-speed and position-only windows; comparable equivalents; records/trends/team splits never pooled |
| #13 | packages-02 | Medium | fixed | — | `team.test.ts` missing middle, leading empty, ordering, all-missing; web `team-view.test.ts`; e2e assertion added (not run) |
| #14 | docs-misc | Low | fixed | — | link/anchor check |
| #15 | docs-misc | Low | fixed | — | e2e `concepts.spec.ts` now starts from the home page, clicks Design preview, checks `/concepts/<id>` too, and returns to the refined preview from concept C (type-checked, needs CI) |
| #16 | server-03 | Medium | fixed | — | `device.test.ts` (3: 1 Hz/1.5 s incl. an hour without drift, aligned 2 s control, runner timing and flush without loss or duplicates) |
| #17 | packages-01 | High | fixed | — | `observations.test.ts`: generated 5 Hz [9,9,8,8] and 10 Hz [9,9,8.55,8.55] cases (one decline, no low-rate, checked counts), ± boundary values; `metrics.test.ts`: exactly 5 Hz, exactly 90 % coverage, real sub-threshold still flagged |
| #18 | server-01 | High | fixed | — | `observations.test.ts` (2 new); `api.test.ts` "does not check windows past a sample-limit cut (audit #18)" |
| #19 | web-02 | Medium | fixed | `38412f0` | `athlete-view.test.ts` (2 new); e2e `observations.spec.ts` (history response routed to omit the session; missing and invalid targets; normal navigation) |
| #20 | web-02 | Medium | fixed | — | `observations.test.ts` (4 new from samples: HR-only 140 bpm, movement-only on HR device, partial HR with flags, single fix and silent device); `observation-view.test.ts` (1 new) |
| #21 | server-03 | Medium | fixed | — | `observations-parity.test.ts` (3: reference written by the old code, single-window equality, one preparation per device); `pnpm --filter @kinetics/metrics bench`: 10 athletes × 20 drills 2100 → 207 ms, preparations 220 → 10 (table in `docs/observations.md`) |
| #23 | web-01 | High | fixed | — | `replay.test.ts`: 90 s/10 Hz epoch fixture at 699/700/701 with a bounded read counter (failed before: heap/array growth), fractional steps with duplicate times and the endpoint, zero span |
| #24 | web-01 | High | fixed | — | `replay.test.ts` (1 new); e2e `replay.spec.ts` "each compared athlete keeps one line pattern…" (missing sensor first, then in the middle after reordering) |
| #25 | web-02 | Medium | fixed | — |  |
| #26 | web-02 | Medium | fixed | — | `replay.test.ts` (1 new); e2e (pointer and keyboard, with a prior range; short drill disabled during playback and from a link) |
| #27 | web-02 | Medium | fixed | — | `replay.test.ts` (6 new: 1/200/250/251 ms both ways, coincident events and drill boundaries, pre-recording vs. zero); e2e (buttons by pointer and keyboard) |
| #28 | web-02 | Medium | fixed | — | `replay.test.ts` (2 new: two nulls in one step on the 30 min / 10 Hz fixture from the issue; gap after an earlier null; several widths) |
| #29 | web-02 | Medium | fixed | — | `replay.test.ts` (1 new: equals a direct scan; 600 repeated frames read no samples; a new range reads only its samples) |
| #32 | packages-01 | High | fixed | — | `spatial.test.ts`: out-and-back, overshoot, coincident ends, straight run, all points ≤ 0.25 m of the serialized route, no line across gaps; `api.test.ts`: API keeps the 16 m turn |
| #33 | packages-01 | High | fixed | — | `spatial.test.ts`: two stationary runs with/without speed-only samples give 0 distance and 0 HSR in cells/regions/athlete; gap exactly at / 1 ms above the rule; device speed kept |
| #34 | packages-01 | High | fixed | — | `spatial.test.ts`: 301-sample 6.096 m/s track, athlete = region = grid totals for 5/10/20 yd, three athletes, a 10 ms visit counts |
| #35 | packages-01 | High | fixed | — | `spatial.test.ts`: outside-window positions cannot change spacing, pre-start/after-end/exact-start/exact-end/empty edge, rule rests on snapshot fixes; `api.test.ts` range test |
| #36 | packages-02 | Medium | fixed | — | `spatial.test.ts` #36; server `api.test.ts` spatial range |
| #37 | packages-02 | Medium | fixed | — | `spatial.test.ts` #37 (also after JSON); web `spatial-view.test.ts` |
| #38 | web-02 | Medium | fixed | — | `spatial-view.test.ts` (2 new); e2e `spatial.spec.ts` (disjoint four-athlete drills, refresh, link with unavailable routes) |
| #39 | web-03 | Medium | fixed | `57881db` | `spatial-view.test.ts` (`spacingMomentText`); e2e `spatial.spec.ts` new test (three themes by keyboard and mouse, phone by touch, steps 10–14 nulled by a route) |
| #40 | packages-02 | Medium | fixed | — | `spatial.test.ts` #40; web `spatial-view.test.ts`; e2e assertion added (not run) |
| #41 | packages-02 | Medium | fixed | — | `spatial.test.ts` #41 (appends = snapshots, 7200-sample timing bound) |
| #42 | packages-02 | Medium | fixed | — | `spatial.test.ts` #42; server `api.test.ts` spatial range |
| #43 | server-03 | Medium | fixed | — | `api.test.ts` "spatial work budget" (2); `spatial.test.ts` (1) |
| #48 | web-01 | High | fixed | — | e2e `playbook.spec.ts` "edits made while a save is in flight…" (notes and an assignment during a held save; next save uses the returned version; reload; undo during a pending save; plain path) |
| #49 | web-01 | High | fixed | — | e2e `playbook.spec.ts` "keyboard Save keeps a typed number…" (depth, split, speed, wait with Ctrl+S/⌘S without blur; reload 8 yd ≈ −7.315 m; empty value refused) |
| #50 | web-01 | High | fixed | — | e2e `playbook.spec.ts` "leaving a play with unsaved changes asks first…" |
| #51 | server-01 | High | fixed | — | `playbook.test.ts` (audit #51); e2e `playbook.spec.ts` stale delete (not run) |
| #52 | web-03 | Medium | fixed | — | `playbook-edit.test.ts` (draft/selection reconciliation); e2e `playbook.spec.ts` "work in progress survives view switches…" (offense-only play) |
| #53 | web-03 | Medium | fixed | `b661418` | `play-lanes.test.ts` (shift rules, messages); e2e "lane bars move only where the timing allows…" |
| #54 | web-03 | Medium | fixed | — | `play-lanes.test.ts` (`playMoments`, `momentText`, `stepTime`, `clampTime`); e2e "moments, slider, time and positions share one clock…" |
| #55 | web-03 | Medium | fixed | — | `play-lanes.test.ts` (`laneScale`); e2e "at 390 px short consecutive movements are separate 44 px targets…" |
| #56 | web-03 | Medium | fixed | — | `play-card.test.ts` (fit for every built-in offensive assignment, Post from 1 yd, wide split, far note; guides per hash and mirrored); e2e "the play card holds the whole plan…" (bounding boxes on screen and in print media; hash attributes) |
| #57 | web-03 | Medium | fixed | `7c87e1c`, `57881db` | `play-card.test.ts` (`printLayout`, `printTip`: short, 1000-character, 20 full field notes); e2e same test (print before/after End, legend, `page.pdf` 1 page short / 2 pages for a 969-character note) |
| #58 | web-03 | Medium | fixed | — | `playbook-edit.test.ts` (`draftKey`, `pointText`, `commitDraft`); e2e "keyboard alone: a two-turn route, a cancelled draft, and a field note…" (save and reload) |
| #59 | server-03 | Medium | fixed | — | `playbook.test.ts` #59 (4) |
| #60 | packages-02 | Medium | fixed | — | `playbook.test.ts` boundary round-trip/idempotence, legacy 48.77, outside values; server `playbook.test.ts` POST/GET/PUT round-trip |
| #61 | packages-02 | Medium | fixed | — | `playbook.test.ts`; server `playbook.test.ts` create/update 400, repaired GET; web `playbook-edit.test.ts` |
| #62 | web-03 | Medium | fixed (partly already fixed) | — | `play-history.test.ts`; e2e "undo after a save returns to the saved version…" |
| #66 | packages-01 | High | fixed | — | `execution.test.ts` both directions, 5 / 5.01 m, context-only changes; `execution.test.ts` (server) both directions via API |
| #67 | packages-01 | High | fixed | — | `execution.test.ts` incomplete/complete fit and coach spot; server API test; web `statusText` test |
| #68 | packages-01 | High | fixed | — | `execution.test.ts`: audit out-and-back, return qualifies, adjacent targets, sparse end; server API test |
| #69 | packages-01 | High | fixed | — | `execution.test.ts` at 5 m, > 5 m, missing hAcc, mixed, padding-invariant; server API test; web wording tests; e2e assertion added (not run) |
| #70 | packages-01 | High | fixed | — | `execution.test.ts` offense-only, mixed, unknown; server API test (suggestion, 400 on save, Not tracked); web save/confirm tests; e2e assertion added (not run) |
| #71 | packages-02 | High | fixed | — | `execution.test.ts` (metrics) preview = save, noise cannot flip direction, `none`/`coach`; server `execution.test.ts` expectFit match/mismatch, coach direction; web `placementToSave`/`placementText` |
| #72 | server-01 | High | fixed | `aca0b85` | `execution.test.ts` (audit #72); e2e `execution.spec.ts` delayed reply and version drift (not run) |
| #73 | server-01 | High | fixed | — | `execution.test.ts` (audit #73); e2e two-editor stale delete (not run) |
| #74 | web-03 | Medium | fixed | `57881db` | `execution-view.test.ts` (`trailRuns`, `firstDrawnStartS`); e2e `execution.spec.ts` (gap in X's track) |
| #75 | web-03 | Medium | fixed | `57881db` | `execution-view.test.ts` (`statusText`); e2e `execution.spec.ts` (withheld at 7 m, unknown accuracy, still defender) |
| #76 | packages-02 | Medium | fixed | — | `execution.test.ts` (metrics) `devicesAt`; server one-device manual save; web `noMatchText` |
| #77 | packages-02 | Medium | fixed | `aca0b85` | `execution.test.ts` (metrics) recording start, gap, jitter tolerance, 1 Hz |
| #78 | packages-03 | Medium | fixed | — | metrics `execution.test.ts` all-speed (audit fixture), mixed, missing positions/candidate-time reference; server `execution.test.ts` all-speed and mixed via `/plays/suggest`; web `execution-view.test.ts` `snapStartersText` all-speed/mixed/positioned |
| #79 | packages-03 | Medium | fixed | — | metrics `execution.test.ts` overlapping windows (audit fixture), genuine second acceleration, no start/no speed, delayed route cannot hide a missing near-snap start; server `execution.test.ts` via a saved rep; web `startText` |
| #80 | web-03 | Medium | fixed | — | `execution-view.test.ts` (`rebaseDraft`); e2e `execution.spec.ts` (delayed POST/GET, aborted save, conflict from a third editor; versions checked) |
| #81 | web-04 | Medium | fixed | — | `apps/server/test/playbook.test.ts` (51+ collections, paging, search with literal wildcards, collection deleted between pages, validation, org isolation); `play-choices.test.ts`; e2e `execution.spec.ts` "a play is chosen from the whole playbook…" |
| #82 | server-03 | Medium | fixed | — | `execution.test.ts` #82 (2); `execution-view.test.ts` `findStatus` (3) |
| #83 | server-03 | Medium | fixed | — | `execution.test.ts` #83 (2, concurrent creates at 499) |
| #85 | server-01 | High | fixed | — | new `upgrade.test.ts` (4 tests, real CLI); `security.test.ts` |
| #86 | server-01 | High | fixed | — | `security.test.ts` concurrency describe (repo-level races, API race, per-org independence) |
| #87 | server-01, server-02 | High | **now complete** | — | `security.test.ts` audit atomicity (failure injection); `teams.test.ts` rollback; Failure injection (`failAudit` trigger helper in `test/helpers.ts`): `teams.test.ts` (14 actions), `fields.test.ts` (7 actions), `enrollment.test.ts` (12 actions, 13 attempts incl. supersede) — each attempt answers 500 and leaves the stored state unchanged |
| #88 | server-01 | High | fixed | — | `security.test.ts` (3 new: 200/201 boundary, ties and revoke during paging, validation and no secrets); e2e `accounts.spec.ts` 201 tokens (not run) |
| #89 | web-01 | High | fixed | — | e2e `accounts.spec.ts` "sign-out is reported only once confirmed…" (HTTP 503, no connection, retry success, lost acknowledgement) |
| #90 | server-04 | Medium | fixed | `f48627e`, `87fc7c0` | `security.test.ts` (35 pass) |
| #91 | server-04 | Medium | fixed | `4bb6935`, `87fc7c0` | `config.test.ts` (11/12/40/41 characters, value not leaked), new `setup-code.test.ts` (real setup at both bounds, generated codes, refusals) |
| #92 | server-04 | Medium | fixed | `47299e7`, `87fc7c0` | `security.test.ts` clock-controlled boundary test (300 s left, 1 s left, allowed at exactly 900 s, unknown user, audit counts); `setup-code.test.ts` setup lockout; web `account.test.ts` |
| #93 | web-04 | Medium | fixed | — | `account.test.ts` (late page after filter change, double click, exact and last page, failure and retry); e2e `accounts.spec.ts` (#93 test with mocked delayed pages) |
| #94 | server-04 | Medium | fixed | `fb4eec1`, `87fc7c0` | `export.test.ts` (complete, interrupted, read failure), `security.test.ts` (history failure, export start/end) |
| #95 | web-04 | Medium | fixed | — | e2e `accounts.spec.ts` (#95: delayed, duplicate Enter, refusal, lost answer, close/reopen; mocked, placeholders only) |
| #96 | web-04 | Medium | fixed | — | `account.test.ts`; e2e `accounts.spec.ts` (#96: double click + Enter = 1 POST and 1 token; lost answer after creation; nothing created) |
| #97 | web-04 | Medium | fixed | — | e2e `accounts.spec.ts` (#97: self-demotion with a second admin, demotion and disablement from another admin session) |
| #98 | web-04 | Medium | fixed | — | e2e `accounts.spec.ts` (#98: status, password change, add account lost before and after the server, admin control) |
| #99 | web-04 | Medium | fixed (CI to confirm) | `7c87e1c`, `9f59e15` | e2e `a11y.spec.ts` new five-form-factor long-value test (mocked 80/100/40/80-character values, expanded reset form, filled pre-setup form) |
| #100 | web-04 | Medium | fixed | — | e2e `publisher.spec.ts` (#100: viewer, no geolocation call, loading state, coach keeps workflow) |
| #101 | server-04 | Medium | fixed | `2bfcee3`, `87fc7c0`, `9f59e15` | `security.test.ts` effective-state test; web `account.test.ts` (`tokenStatus`, `nextTokenExpiry`); e2e `accounts.spec.ts` (type-checked, needs CI) |
| #102 | finish | Low | fixed | `c289c0b` | `e2e/tests/accounts.spec.ts` (12/12 passed on alternate ports 4450/3450 and in CI run `49422635907`) |
| #103 | docs-misc | Low | fixed | — | `live-view.test.ts` (3 new: coach/admin get command + token note, viewer gets none, unknown role gets nothing); e2e `replay.spec.ts` asserts the token note; `pnpm --filter @kinetics/server admin list-orgs` run from the repository root against a fresh database (works); root `pnpm admin list-orgs` confirmed to fail ("Command admin not found") |
| #106 | server-01 | High | fixed | `aca0b85`, `f64e3d3` | `teams.test.ts` (4 new: removal after a game, late add, rejoin with duplicate numbers, athlete deletion); e2e `teams.spec.ts` (not run) |
| #107 | server-01 | High | fixed | — | `teams.test.ts` (team path, season path with another season unchanged, rollback on audit failure, migration on an existing install) |
| #108 | web-01 | High | fixed | `aca0b85` | e2e `teams.spec.ts` "attendance shows only what the server acknowledged…" (removed athlete, refused clear, lost answer with another coach's change, failed refresh; summary compared with GET each time) |
| #109 | server-02 | High | fixed | — | `teams.test.ts` "stale roster edits (#109)": stale jersey, concurrent edits, removal and re-add |
| #110 | server-02 | High | fixed | — | `teams.test.ts` #110 (80-character names, rename mid-game, free-form label); `api.test.ts` team analytics now expects `teamId` |
| #111 | server-02 | High | fixed | — | `teams.test.ts` #111 (decline, mistyped ref, keep, cross-season, rename with version, audit without names, edit needs shared version) |
| #112 | server-02 | High | fixed | — | `teams.test.ts` #112 (stale season and team deletes) |
| #113 | server-04 | Medium | fixed | `790d619`, `87fc7c0`, `fff9472` | server `teams.test.ts` and `teams-records.test.ts`; web `teams.test.ts` (TZ Los Angeles and Kolkata); e2e `teams.spec.ts` (needs CI) |
| #114 | web-04 | Medium | fixed | — | `teams.test.ts` (twins, tails, case/spacing, 120-athlete fill); `apps/server/test/teams.test.ts` (119-athlete fill: numbers repeat, names do not; failed before the fix); e2e `teams.spec.ts` (#114) |
| #115 | web-04 | Medium | fixed | — | e2e `teams.spec.ts` (#115: delayed server actions for notes, substitution, roster edit with row switch, add athlete) |
| #116 | server-04 | Medium | fixed | `87a2b73`, `87fc7c0` | new `teams-records.test.ts` |
| #117 | server-04 | Medium | fixed | `c7ea657`, `87fc7c0`, `edb9147` | web `teams.test.ts`; `teams-records.test.ts` API round trip; e2e `teams.spec.ts` (needs CI) |
| #118 | server-04 | Medium | fixed | `21af013`, `87fc7c0` | telemetry `teams.test.ts`; `teams-records.test.ts`; e2e `teams.spec.ts` (needs CI) |
| #119 | server-04 | Medium | fixed | `10a5313`, `87fc7c0` | `teams-records.test.ts` (501 sessions, every page, no gaps or duplicates); web `mergeSessionPages`; e2e with 101 sessions (needs CI) |
| #120 | server-04 | Medium | fixed | `665931e`, `87fc7c0` | new `teams-capacity.test.ts` (5 concurrent tests; 4 of them fail on the previous code) |
| #121 | web-04 | Medium | fixed (CI to confirm) | `9f59e15` | e2e `a11y.spec.ts` long-value test (80-char team, 40-char season, 60-char athlete, 120-char game, 80-char opponent, 500-char note, expanded roster editor) |
| #122 | web-04 | Medium | fixed | — | e2e `teams.spec.ts` (#122: arrow keys, delayed consecutive saves, clear, Tab to next athlete, failed save) |
| #123 | server-04 | Medium | fixed | `dff7373`, `87fc7c0` | server `teams.test.ts`; `teams-records.test.ts` 40-drill comparison with the metrics windows |
| #124 | web-05 | Medium | fixed | `fff9472`, `f64e3d3` | e2e `teams.spec.ts` (#124: removal, deactivation and deletion with a draft note and a pending substitution, refresh, explicit reselection, stored values) |
| #129 | web-01 | High | fixed | — | `fields.test.ts` (2 new: ±180° in both orders with 2 and 5 fixes, one-sided, dispersed); e2e `fields.spec.ts` "Measure here averages fixes either side of the antimeridian…" (2 and 5 emulated fixes, then Check fit is Consistent) |
| #130 | packages-02 | High | fixed | — | `calibration.test.ts` coincident/collapsed/half-size; server `fields.test.ts` dry run, commit, list, session refused, legacy row, two distinct corners OK; web `fields.test.ts` |
| #131 | server-02 | High | fixed | — | `fields.test.ts` #131 (first-calibration race, corners→manual and manual→corners stale forms) |
| #132 | server-02 | High | fixed | — | `fields.test.ts` #132 (venue gained/recalibrated a field; stale field delete) |
| #133 | packages-03 | Medium | fixed | — | field `calibration.test.ts` audit fixture, both poles, nearby valid latitudes (±80°, 79.9995° each way), field crossing a pole, antimeridian, round trip of accepted rectangles, accuracy at 80° vs GeographicLib; server `fields.test.ts` fixture preview+save, poles by hand, corner B past the band, crossing a pole, 79.9°/antimeridian and −80° accepted with a session, legacy row; web `fields.test.ts` |
| #134 | server-05 | Medium | fixed | `7a1f051`, `898e89a`, `c129ccd` | new `fields-concurrency.test.ts` (reads during alternating calibration saves never mix two saves) |
| #135 | server-05 | Medium | fixed | `7a1f051`, `c129ccd` | `fields-concurrency.test.ts` (held row locks, `pg_stat_activity` waiters; delete-wins and start-wins orders) |
| #136 | server-05 | Medium | fixed | `7a1f051`, `c129ccd` | `fields-concurrency.test.ts` (parallel creates at the limit; failed on old code) |
| #137 | server-05 | Medium | fixed | `7a1f051`, `898e89a`, `c129ccd`, `59ce7e3` | `fields-concurrency.test.ts` (statement count at 1 and 100 venues; deletion during listing) |
| #138 | web-05 | Medium | fixed | — | e2e `fields.spec.ts` (#138: delayed check and save, typing while sent, edits and method switch clear results, stored = shown) |
| #139 | web-05 | Medium | fixed | — | e2e `fields.spec.ts` (#139: controllable fake geolocation: success with other edits, correction, Stop, denial, timeout, method switch, leaving the page); #129 test kept |
| #140 | web-05 | Medium | fixed | — | `fields.test.ts` (parseDegrees, parseCoordinatePair); e2e `fields.spec.ts` (#140: key-by-key typing with prefilled longitude, pastes, malformed pairs, manual method); existing pair fills changed to pastes |
| #141 | web-05 | Medium | fixed | `f64e3d3` | e2e `fields.spec.ts` (#141: 503 list and Retry, deletion between choice and start on the start page and the season form, no demo-field start) |
| #142 | web-05 | Medium | fixed | — | `fields.test.ts` (separators, "(synthetic)" in names, forced collisions); e2e `fields.spec.ts` (#142: the reported names, accessible names, each starts its own field and bearing) |
| #143 | web-05 | Medium | fixed (CI to confirm) | — | e2e `a11y.spec.ts` new test: 80-character venue, 300-character note, 60-character field, alone and together, five form factors, actions inside the page |
| #144 | web-05 | Medium | fixed (CI to confirm) | — | `fields.test.ts` (scale, key box for 10×10, 10×300, 300×10, football, soccer); e2e `fields.spec.ts` (#144: four sizes × three bearings × laptop and phone, bounding boxes) |
| #148 | docs-misc | Low | already fixed (in part) + fixed | — | link/anchor check |
| #149 | web-01 | High | fixed | — | e2e `enroll.spec.ts` "each consent form belongs to the athlete it was opened for" (records of every athlete checked through the API) |
| #150 | server-02 | High | fixed | — | `enrollment.test.ts` "consent periods (audit #150)" (4 tests) |
| #151 | server-02 | High | fixed | — | `enrollment.test.ts` "credentials bounded by consent (audit #151)" (4 tests, a DB pool in a time zone whose date differs from UTC, shifted stored times) |
| #152 | server-02 | High | fixed | — | `enrollment.test.ts` "approved joins awaiting collection (audit #152)" (4 tests) |
| #153 | web-01 | High | fixed | `aca0b85`, `f64e3d3` | e2e `enroll.spec.ts` "a sent join cannot be contradicted by Do not join…" (clean back, slow invitation tapped twice, refusal after the coach cancels the code, slow session code then approval) |
| #154 | server-05 | Medium | fixed | `a14b101`, `898e89a`, `c129ccd`, `b2e4d88` | new `enrollment-lifecycle.test.ts` (invite, session code, expiry, missing consent); e2e `enroll.spec.ts` (needs CI) |
| #155 | web-05 | Medium | fixed | — | `enrollment.test.ts` (pollDelayMs); e2e `enroll.spec.ts` (#155: slow answers never overlap, offline shown and cleared, late "collected" after joining ignored, leaving stops polling) |
| #156 | server-05 | Medium | fixed | `a14b101`, `898e89a`, `c129ccd` | `enrollment-lifecycle.test.ts`; `enrollment.test.ts` expectation updated; web `enrollment-states.test.ts`; e2e `enroll.spec.ts` (needs CI) |
| #157 | web-05 | Medium | fixed | — | e2e `enroll.spec.ts` (#157: initial load, same-tab QR, hash change with a delayed older lookup, history back, joined page, no codes in console) |
| #158 | web-05 | Medium | fixed | — | e2e `enroll.spec.ts` (#158: decline, refusal, simulated expiry, different session; #153 test updated for the empty code box) |
| #159 | web-05 | Medium | fixed | `9f59e15` | `enrollment.test.ts` (choiceLabels); `apps/server/test/enrollment.test.ts` (coach view fields, lookup without school IDs, request names the entry); e2e `enroll.spec.ts` (#159: twins 23/42, same-number pair, no-number pair, device matches the chosen entry) |
| #160 | server-05 | Medium | fixed | `a14b101`, `898e89a`, `c129ccd` | requests&after=&limit=` (keyset on `(created_at, id)`, 50 per page). Web "Show older codes". |
| #161 | web-06 | Medium | fixed | `1d49217`, `83cfa33` | e2e `phone-tracker.spec.ts` (no API, no page errors, no telemetry; denied → nothing sent → allowed → Try again → first fix sent) |
| #162 | server-05 | Medium | fixed | `a14b101`, `898e89a`, `c129ccd`, `b2e4d88` | "scheduled_record"}`; a scheduled-only withdrawal of a non-scheduled record is 409 `consent_not_scheduled`. Web shows each state in words and a "Withdraw scheduled entry" action. |
| #163 | web-06 | Medium | fixed | `1d49217`, `83cfa33` | `enrollment.test.ts` (3 new: delayed pre-cancel read before/after the fresh one, out-of-order reads, reads during a change); e2e `enroll-refresh.spec.ts` (held pre-cancel snapshot delivered after Cancel code; 503 then recovery) |
| #164 | server-05 | Medium | fixed | `a14b101`, `c129ccd`, `8a9b8a3` | `enrollment-lifecycle.test.ts` (pool `max: 1`; failed on the old code) |
| #165 | web-06 | Medium | fixed | `1d49217`, `83cfa33` | e2e `enroll-refresh.spec.ts` at 390 and 768 px: 120-character session name and 60-character participant name, coach page (code, request, device), phone review, waiting and joined screens |
| #168 | docs-misc | Low | fixed | `b661418` | `live-view.test.ts` (`showsEnrollment`, `waitingHelp` by role), `enrollment.test.ts` (1 new: 403/404/other texts); e2e `accounts.spec.ts` viewer: empty session has no enrollment link, no command, no invite link, still has Replay; enroll page shows the role message and Back link; e2e `replay.spec.ts`: administrator sees the enrollment link (needs CI). Populated sessions use the same role check (the nav link is outside the empty/populated branch). |
| #169 | ios-01 | High | fixed | — | `aCachedOrPreStartFirstFixIsRefusedAndNeverQueued`; live `invitationThenTelemetryThenRemoval` (gate admits each fix, refuses a pre-Start one, resend still deduplicated) |
| #170 | ios-01 | High | fixed | — | `aStoppedRecordingCannotBeResumedByACopyOrARebuiltGate`, `theDurableStateDistinguishesInterruptionStopAndAFailedWrite`, `startIsRefusedWhenItsStateCannotBeSavedAndAFreshEnrollmentStillStarts` |
| #171 | ios-05 | High | fixed (app part needs CI) | `090b6c8`, `3f99a9b` | `RecordingModeTests` (6: mode table; synthetic join on a phone starts and queues nothing, no Bluetooth; real session in the Simulator records nothing; honest labels; restoration never continues in the other mode; a developer test needs the adult confirmation and Start before any sample) |
| #172 | ios-01 | High | fixed | — | `anAcknowledgmentConfirmsOnlyExactlyTheSubmittedSamples`, `anUnconfirmedAcknowledgmentKeepsTheQueue`, client test now uses a non-empty batch |
| #173 | ios-02 | Medium | fixed (app part needs CI) | — | `theDeadlineStopsRecordingWithoutAnyFix`, `aSuspendedAppExpiresAtOnceOnResumption`, `reducedOrWithdrawnPermissionStopsWithoutAnUpload` (×2), `anApproximateFixIsTheReducedPermissionRule`, `stopActionsRunOnce` |
| #174 | ios-05 | Medium | mostly already fixed (P08-M04, ios-01 #202/#204/#229), rest fixed | `f0edc6b`, `3f99a9b` | `TerminalOutcomeTests` (5 cases from an offline phone with pending readings and failed retries: final, counted, no retry, no recording); the live contract still checks the refusal after the end (`LiveServerTests` through `live-contract.sh` against a local API: 6 passed, 2026-12-14) |
| #175 | ios-02 | Medium | fixed | — | `unrepresentableDatesAreRefusedNotTrapped`, `formatsTheSupportedRangeAndRoundsMilliseconds`, `anInvalidTimeNeverReachesABatch`, `theClientReportsAnUnencodableBatchWithoutCrashing` |
| #176 | ios-02 | Medium | fixed | — | `parsesExactlyTheWireTimesTheServerAccepts` + TS `times.json` cases, `parsedValuesAreTheRightInstants`, `anInvalidCredentialExpiryIsNotADeadline`, `sampleDecodingRefusesAnInvalidTime` |
| #177 | ios-02 | Medium | fixed | — | `theMapperOnlyEmitsSequenceNumbersTheServerAccepts`, `identicalRepeatsAreSentOnceAndConflictsAreReportedBeforeUpload`; TS `samples.json` bounds |
| #178 | ios-02 | Medium | fixed | — | `everyAcceptedLinkIsAValidServerAddress`; live `invitationThenTelemetryThenRemoval` (round-trip checks server) |
| #179 | ios-02 | Medium | fixed | — | `decodedSamplesKeepTheirCoordinatesOrAreRefused`; TS `samples.json` (local, geographic, absent, incomplete, mixed) |
| #180 | ios-03 | Medium | fixed | — | Swift `theAppFollowsTheTableAndEveryDifferenceFromTheWebIsDocumented`, `aClockRefusalKeepsTheReadingsAndStopsRecordingWithItsOwnReason`; web `publisher.test.ts` "follows the decision table shared with the iPhone app" |
| #181 | ios-03 | Medium | fixed | — | `anInitialPendingClaimWithoutAUsableHandleIsAContractError` (×4), `aValidPendingClaimKeepsItsTokenAndALaterPollMayOmitIt`, `decodesExactlyEachFinalAnswerAndRefusesOthers`, `ContractTests.decodesEveryClaimAndPollAnswer` now exact; live session-code test unchanged and passing |
| #182 | ios-03 | Medium | fixed | — | `anInvitationIsSubmittedOnlyAfterConfirmationWithTheDisplayedVersion` (fake transport, request body), `aRosterChoiceMustBeOfferedAndUnchanged`, `aParticipantNeedsANameAMarkerAndTheAdultConfirmation`, `anUpdatedDisclosureOrAnotherCodeNeedsFreshAgreement` |
| #183 | ios-05 | Medium | fixed, needs CI | `7579288`, `3f99a9b` | `scripts/test-install-swift.sh` (disposable fixture: wrong digest, unpinned key, bad signature fail before extraction and leave nothing; the good fixture installs) run locally; the real 6.4.3 archive installed through the script from a local copy and ran `swift --version`. First run on GitHub's runner not verified. |
| #184 | ios-05 | Low | fixed | `6d9e0c0` | Swift `heartRateSourceLabelsFollowTheServersLengthRule`; TS `ios-contract.test.ts` (emitted labels accepted, overlong refused, boundary) |
| #185 | ios-05 | Low | fixed | `c1008e5` | CI change (needs CI); command run locally |
| #186 | ios-05 | Low | fixed (docs) | `162f105`, `3f99a9b` | Documentation only |
| #187 | web-01 | High | fixed | — | e2e `athlete-app.spec.ts` "refined, session code at 320×568 / 390×844 (pointer / keyboard)…" (scroll position, focus, first and last disclosure items, match step) |
| #188 | web-02 | High | fixed | — | `athlete-flow.test.ts` (1 new); e2e `athlete-app.spec.ts`: 2 existing pass paths updated for the confirmation, 3 new tests (pass, glance card 1, refined/guided/glance re-entry after Not me, Don't join, denied location) |
| #189 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | `athlete-flow.test.ts` (2 new); e2e `athlete-app.spec.ts` (#189, refined and pass: three lock cycles, removal while locked, invitation ended while locked, new session clean) |
| #190 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | `athlete-flow.test.ts` (3 new); e2e (#190: no fix offline, all acknowledged then offline, non-empty offline queue) |
| #191 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | `athlete-flow.test.ts` (4 new: before stop, mid-drain, after the queue emptied, the three distinct); e2e (#191) |
| #192 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | `athlete-flow.test.ts` (3 new); e2e (#192: malformed 6/7/8/9-character and invalid-character codes, the session code in the invitation case and back, another server) |
| #193 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | `athlete-flow.test.ts` (4 new); e2e (#193: offline scan, retry, approval while offline, cancel while offline) |
| #194 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | `athlete-flow.test.ts` (1 new); e2e (#194, all four concepts: initial search, fix, offline backlog with loss) |
| #195 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | `athlete-flow.test.ts` (1 new, no fix and mixed); e2e (#190/#195 receipt rows and timer name) |
| #196 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | e2e (#196, all four concepts × 320/390 px × dark/outdoor: match view, joined, 1:00:00, Lock Screen, receipt; measures text inside the phone and clipped elements) |
| #197 | web-06 | Medium | fixed | `35acb18`, `83cfa33` | e2e (#197: stop sheet in all four concepts — cycle, inert controls, Escape, Keep recording, Stop; location prompt — cycle, Escape, Don't Allow) |
| #198 | server-05 | Medium | fixed | `1a1920b`, `c129ccd` | web `athlete-flow.test.ts` (4 new); e2e `athlete-app.spec.ts` checks review and waiting copy and counters at 0 before Start (needs CI) |
| #201 | docs-misc | Low | fixed | — | link/anchor check; the documented interaction is covered by the #188 e2e tests in `athlete-app.spec.ts` |
| #202 | ios-01 | High | fixed | — | `aPermanentRefusalAfterALocalStopEndsSendingAfterOneRequest` (×2 local stops × 3 refusals), `anExpiredCredentialNeverStartsAnotherUploadDuringAStoppedDrain`, `aStoppedDrainSucceedsAndTransientFailuresRetryWithExactCounts` |
| #203 | ios-01 | High | fixed (app part needs CI) | `2ff03d3` | `aSlowFinalUploadDoesNotDelayAManualStop`, `expiryDuringASlowUploadStopsAtOnceAndTheAnswerStillCounts` (suspended fake transport, fake clock). App-level recorder spy test not written (AppModel has no injectable recorder) |
| #204 | ios-01 | High | fixed (app part needs CI) | — | `aStationaryPhoneLearnsOfTheEndWithinTheCheckInterval`, `aRestoredJoinChecksTheSessionAtOnce` (ended/revoked/active), `noCheckWhileOffline…`, `theSessionCheckReadsOnlyTheServersOwnAnswers`; server `security.test.ts`; live contract (active, revoked, ended) |
| #205 | ios-01 | High | fixed (app part needs CI) | — | `DisclosureConsentTests` (3); UI test: Back, agreement cleared, Continue disabled until agreed again |
| #206 | ios-01 | High | fixed (app part needs CI) | — | `noSequenceNumberIsReusedAfterAFailedUpdateAndARestart`, `aDelayedReservationCatchesUpBeforeSending`; adapter tests (skip only on `errSecMissingEntitlement`, migration of `nextSeq`, error classes) |
| #207 | ios-03 | Medium | fixed (app part needs CI) | — | `justBeforeAtAndAfterTheDeadline`, `aMalformedExpiryIsNeverAUsablePass`; adapter `testAPassIsUsableOnlyBeforeItsDeadline` (CI) |
| #208 | ios-03 | Medium | fixed (app part needs CI) | — | `theOverflowProbeEndsWithTwoSentOneQueuedNoneDiscarded`, `overflowDropsOnlyWaitingSamplesAndAFailureThenTrims`, `leavingWithAnUploadOnItsWayDoesNotClaimDeletionWithoutTransmission` (accepted/refused/no answer/after end), `aLateReplyAfterFinishSettlesTheCountersWithAnAsynchronousTransport` |
| #209 | ios-03 | Medium | fixed (app part needs CI) | — | `boundedRestartsThenAVisibleStop`; adapter `testAnEndedLocationStreamLeavesNoRunningRecorderAndCanRestart` (throwing and finished streams, restart, intentional stop; CI) |
| #210 | ios-03 | Medium | fixed | — | `aFutureFixCannotPoisonTheOrderOfTheNextRealFix`, `aDelayedMeasurementIsKeptButDoesNotLookLive`; existing tests that delivered fixes before they were measured corrected |
| #211 | ios-03 | Medium | fixed (app part needs CI) | — | `deliveryIsSaidOnlyFromAcknowledgments` (initial fix, partial drain, failed upload, final confirmation), `aProlongedStoppedDrainFreezesTimeAndSaysLocationIsOff`, `positionWordsFollowThePhase` |
| #212 | ios-03 | Medium | fixed (app part needs CI) | — | Swift `theServersDisclosureCoversTheIPhonesMeasurementsIncludingBattery`; TS `pins the tracking disclosure the iPhone checks`; live: lookup disclosure vs declared capabilities, stored battery 0.9, request label/marker/clientLabel seen by the coach |
| #213 | ios-03 | Medium | fixed (app part needs CI) | — | `bothOrdersProduceExactlyOneClaim`, `lateCompletionsCannotReplaceAJoinedOrCancelledState`. AppModel-level test not written (no injectable permission/transport in AppModel) |
| #214 | ios-03 | Medium | fixed (app part needs CI) | — | `approvalAfterPendingPolls`, `aPermanentErrorEndsPollingWithAnExplanation`, `aLongOutageEndsAtTheDeadlineAndBacksOff`, `temporaryFailuresRecoverWithinTheLimit`, `cancellationDuringTheAwaitIgnoresTheLateAnswer`, `deniedAndServerExpiryAreFinal` (fake clock, delayed transport) |
| #215 | ios-03 | Medium | fixed (needs device verification) | — | `staleContentNeverAssertsCurrentRecordingInAnyMode`, `theInAppStatusFollowsTheActivitysLifecycle`; adapter `testActivityStatesBecomeTheInAppLockScreenStatus` (CI). Not tested on a physical Lock Screen |
| #216 | ios-04 | Medium | fixed (app part needs CI) | — | `repeatedOnlineUpdatesKeepTheBackoffAndTheCadence`, `failuresAtTheCapAreNotShortenedByPathUpdates`, `aRealLossAndRecoveryTriesOnceAtOnce` |
| #217 | ios-04, ios-05 | Medium | fixed, needs CI | `c5db1e4` | UI test (CI only). Fixture run against a local API.; UI test (CI only) |
| #218 | ios-05 | Low | fixed | `902c711` | `aSustainedNearThresholdStreamDoesNotOutrunTheDeclaredRate` (951 ms probe), `aJitteredOneSecondStreamIsKeptWhole`, `exactSecondsAreKeptAndTwoHertzIsThinnedToOne`, `aGapRestartsTheScheduleWithoutABurst` |
| #219 | ios-05 | Low | fixed (app part needs CI) | `234f63b` | `participantFieldsAreCheckedAsTheServerChecksThem`, `theLimitsAreInclusiveAndUntouchedBlankFieldsSayNothingYet`, `aClaimIsBuiltOnlyFromFieldsTheServerAccepts`; TS claim-schema cases |
| #220 | ios-05 | Low | partly already fixed (ios-01 #170), rest fixed | `2b1825f` | `closingBeforeStartRestoresAJoinedNeverStartedPass`, `aRecordingWaitingForItsFirstFixIsAnInterruptionAndIsContinuedNotRestarted` |
| #221 | ios-05 | Low | fixed (app part needs CI) | `b32367f` | `QRScanIntakeTests` (4: repeated events, two codes in a frame, not-Kinetics, error/cancel/return) |
| #222 | ios-01 | High | fixed | — | `aFailedAppendIsRepairedByTheNextWriteAndTheWarningWaitsForIt`, `everyInjectedWriteFailureIsRetriedAndRestoresExactly` (snapshot/append/compaction), `aFailedStopWriteCannotRestartCaptureFromAnOlderActiveSnapshot` |
| #223 | ios-01 | High | fixed | — | `aValidAppendAfterAPartialJSONTailSurvivesTwoRestarts`, `aCompleteLastRecordWithoutItsNewlineIsKept`, `anAcknowledgmentAfterATornTailRemovesOnlyItsSequences` (with an injected failed repair) |
| #224 | ios-01 | High | fixed (app part needs CI) | — | `anAbsentRecordingIsNotLockedCorruptOrUnreadableStorage` (absent, unreadable queue, retry restores exactly once, unreadable/corrupt/missing snapshot); adapter test `testKeychainFailuresAreToldApart` |
| #225 | ios-01 | High | fixed | — | `everyWriteBoundaryBalancesAfterACrash` (snapshot/append/checkpoint crash at each of 12 points: additions, drops, removals, late-upload split, clear, compaction), `aReplayedAcknowledgmentIsNotCountedTwice` |
| #226 | ios-02 | High | fixed (app part needs CI) | — | `aFinishedRecordingNeverOverwritesTheNextOne` (×2: other and same identity), `aRetiredJournalRefusesLateWritesEvenFromAnUnawareSession`, `aRetiredSessionIgnoresAnswersAndTicksAfterAnAwait`, `legacyFilesAreAdoptedByTheirRecording` |
| #227 | server-02 | High | fixed | — | `api.test.ts` two interleaving tests (end while upload in progress; upload holding the device lock while end waits); `live-hub.test.ts` publication after end ignored |
| #228 | server-02 | High | fixed | — | `api.test.ts` interval bound with skew; updated late-upload test; Swift `CoreTests` acknowledgment expectations |
| #229 | ios-02 | High | fixed (partly already fixed by #202) | — | `aRefusalDuringALateUploadEndsItForGood` (401, 403, 422; 102 samples, restore), `aRetryableFailureDuringALateUploadKeepsTheRest` |
| #230 | ios-02 | High | fixed (device check needed) | — | `storageThatCannotBeVerifiedIsNeverWritten`, `bothFilesAreVerifiedAfterCreationReplacementAndCompaction`, `aFailedDeletionIsReportedAndRetriedBeforeItIsConfirmed`; adapter test rewritten (CI) |
| #231 | ios-04 | Medium | fixed | — | `anIdenticalOrOlderFixAfterARestartIsNotQueuedAgain`, `theWatermarkSurvivesTheJournalAndOlderFilesFallBackToTheQueue` |
| #232 | ios-04 | Medium | core already fixed (ios-01 #202, `closeUpload` at restore); app part fixed (needs CI) | — | `anExpiredKeptQueueNeverYieldsABatchAndIsCounted` ×3, `theRecoveryFromDiskAfterExpiryMakesNoRequestAndFinishes` ×3. Adapter test `testAnExpiredKeptRecordingFinishesInEverySavedStateThroughTheAppStorage` (CI). |
| #233 | ios-04 | Medium | fixed (app part needs CI) | — | `aFullQueueWithRemovalHistoryRestoresInOrderWithExactCounts` (prints `KINETICS-BENCH`). Not measured on an iPhone. |
| #234 | ios-04 | Medium | fixed, needs CI | — | UI test (CI only) |
| #235 | ios-04 | Medium | fixed (app part needs CI) | — | `recoveryWordsNeverPromiseNoLossWhenSomethingWasUnreadable`, `progressTextFollowsTheSameAccountingAsTheReceipt`, `aDamagedRestoreReportsTheLossWithoutPromisingNone`. `OfflineSyncTests` expectation corrected. |
| #236 | web-06 | Medium | fixed | `1d49217`, `83cfa33` | `publisher.test.ts` (3 new); e2e `phone-tracker.spec.ts` (mixed final batch, 130 readings drained after the end, 240 readings with a terminal 409) |
| #237 | ios-04 | Medium | mitigated, needs CI | — | Checker run here against passing, failing, skipped and missing logs and xcresult JSON. The CI run itself has not happened. |
| #239 | ios-02 | High | fixed (app part needs CI; no device) | — | `lateEventsFromAnotherStrapChangeNothing`, `onlyTheExpectedServiceInstanceIsUsed`, `aReconnectionNeedsItsOwnSubscription`, `aRecordingStoresOnlyTheChosenStrapsHeartRate` |
| #240 | ios-02 | High | fixed (app part needs CI) | — | `pausingDuringAScanStopsItAndLateResultsStartNothing`, `pausingCancelsAPendingRetry`, `bluetoothFollowsTheSessionNotTheScreen` |
| #241 | ios-02 | High | fixed (needs device verification) | — | `restoredLinksOutsideASessionAreCancelled`, `aRestoredScanWithoutASearchIsStoppedAndAnUnchosenLinkCancelled`, `anAlreadyConnectedChosenStrapResumesWithoutASecondDidConnect`, `aPendingRestoredConnectionIsHandledOnce`; device steps in architecture §18 |
| #242 | ios-04 | Medium | fixed (app part needs CI) | — | `aDelayedFixNeverTakesALaterNotification`, `theThreeSecondBoundaryWithTimelyBatchedAndOutOfOrderCallbacks`, `liveAndRestoredTelemetryKeepTheSelectedHeartRate`, `theWatchIsMatchedByItsMeasurementTimeToo`. Live contract updated. |
| #243 | ios-04 | Medium | fixed (app part needs CI) | — | `discoveryWithoutUsableHeartRateIsUnsupported` (×3), `aDiscoveryErrorRetriesABoundedNumberOfTimesThenOffersARetry`, `anOptionalServiceFailureDoesNotBlockHeartRate` |
| #244 | ios-04 | Medium | fixed (app part needs CI) | — | `readinessWaitsForConfirmationAndMissingAcknowledgmentsRecover`, `aLostSubscriptionIsRequestedAgainAndASuccessfulRetryRestoresReadings`, `pendingSetupIsCancelledWhenTheLinkGoes` (×3) |
| #245 | ios-04 | Medium | fixed (app part needs CI) | — | `aReconnectionStartsFromAFreshCapabilitySnapshot`, `aFailedBatteryReadIsUnknownAndAFreshZeroIsShown`, `theRegressionHoldsAcrossPowerAndSessionChanges` |
| #246 | ios-05 | Medium | fixed (app part needs CI) | `5bbcffc` | `aStrapThatStaysNearbyStaysListedWithOneShotCallbacks`, `repeatedAdvertisementsAddNoScanWork`, `aStrapThatLeavesExpiresAndCanReturn`, `returningToTheForegroundRestartsTheScanWithoutEmptyingTheList`, `closingOrChoosingStopsTheRefresh` |
| #247 | ios-05 | Medium | fixed (app part needs CI) | `5bbcffc`, `02cb4e2`, `db53544`, `e75f9ba` | `forgetThenSearchInsideOneSheetPresentationWithARememberedStrap`, `theSearchLabelFollowsTheRadioAndTheSession`; UI test: forget and re-choose in one sheet, Bluetooth-off wording (CI only) |
| #248 | ios-05 | Medium | fixed (app part needs CI) | `5bbcffc`, `1063ae6` | `identicalOrUnnamedStrapsHaveDistinctVisibleAndSpokenLabels`, `clashingTagsAreLengthenedUntilTheRowsDiffer`, `theChosenStrapsIdentifierNeverLeavesThePhoneWithReadings`; UI test checks the tag and the confirmation |
| #249 | ios-05 | Medium | fixed, needs CI | `5bbcffc` | UI test (CI only) |
| #250 | ios-05 | Low | fixed (app part needs CI) | `5bbcffc` | `unchosenCandidatesAreReleasedAndTheChosenConnectionIsKept` (weak refs), `repeatedScansAndSwitchesKeepTheCacheBounded` |
| #251 | ios-05 | Low | fixed (app part needs CI) | `5bbcffc` | `noPeriodicWorkWhenTheStrapHasNoneToDo` |
| #252 | ios-05 | Low | fixed | `1cb3eae`, `3f99a9b` | `RRIntervalTests` (3) |
| #253 | hardware-docs | Medium | fixed | — | Doc review against `StrapRadio.swift` scan filter |
| #254 | hardware-docs | Medium | fixed | — | Doc review |
| #255 | hardware-docs | Medium | fixed | — | Doc review against `usableBPM` |
| #256 | hardware-docs | Medium | fixed | — | Doc review against `HeartRateStrap.choose` |
| #257 | hardware-docs | Medium | fixed (retail prices not obtainable) | — | WebFetch attempts recorded |
| #258 | hardware-docs | Medium | fixed | — | Doc review |
| #259 | hardware-docs | Medium | fixed | — | Doc review |
| #260 | hardware-docs | Medium | fixed | — | Doc review against `RecordingEngine.ingest` |
| #261 | hardware-docs | Medium | fixed | — | Data sheet and firmware docs read |
| #262 | hardware-docs | Medium | fixed | — | NFHS PDF re-read |
| #263 | hardware-docs | Medium | fixed | — | Manual PDF read |
| #264 | hardware-docs | Medium | fixed | — | Studies opened |
| #265 | hardware-docs | Low | fixed | — | Doc review against `StrapText`, `StrapViews.swift` |
| #266 | hardware-docs | Low | fixed | — | Pages opened 2026-12-14 |
| #267 | hardware-docs | Low | fixed in hardware.md; ROADMAP/DECISIONS text suggested below | — | Recount of tables |
| #268 | server-02 | High | fixed | — | `enrollment.test.ts` "devices after the session ends (audit #268)" |
| #269 | server-03 | High | fixed | — | `live-access.test.ts` (9: sign-out, disable, reset, token revoke, expiry without extending `last_seen`, periodic re-check); `live-hub.test.ts` #269 (5) |
| #270 | server-03 | High | fixed | — | `lab.test.ts` #270 (4: shutdown with a second app, startup repair, orphaned open session, failed closure rolls back via `failAudit`) |
| #271 | server-03 | High | fixed | — | `lab.test.ts` #271 (3) |
| #272 | server-05 | Medium | fixed | `e459114`, `c129ccd` | new simulator `identity.test.ts` (5); `lab.test.ts` "synthetic athlete identity" (3) |
| #273 | server-05 | Medium | fixed | `5650bc7`, `36ca23a`, `c129ccd` | new metrics `provenance.test.ts` (2); `metrics.test.ts` policy test; telemetry `api.test.ts` |
| #274 | server-03 | High | fixed | — | `live-hub.test.ts` #274 (7); `live-state.test.ts` (2); iOS unchanged (freshness is judged on the server) |
| #277 | finish | Medium | fixed | `c289c0b`, `9f59e15` | `e2e/tests/a11y.spec.ts` (all 5 viewport cases passed in CI run `49422635907`) |
| #278 | web-06 | Medium | fixed | `b8cfbe7`, `83cfa33` | active |
