# Audit batch packages-02 (P08-R01)

TypeScript packages: playbook, field calibration, metrics (team, spatial, execution) with the server routes, web views and docs they feed. Fixed 2026-12-14 on top of `08a2989` (packages-01). Every finding was reproduced against the previous code before it was fixed. The new metrics tests for spatial (19) and execution (9) were run against the previous code and failed there; all regression tests pass after.

| Issue | Severity | Outcome | What was done | Tests |
|---|---|---|---|---|
| #71 | High | fixed | Finder spot/direction are the canonical `fitPlacement` of the suggested pairs (with and without unconfirmed defenders); direction from movement only beyond the ends' accuracy, else alignment beyond rms accuracy, else `none` (said on screen), or `coach`; app sends `expectFit`, server refuses a differing fit (409 `fit_changed`) and the app shows the new fit | `execution.test.ts` (metrics) preview = save, noise cannot flip direction, `none`/`coach`; server `execution.test.ts` expectFit match/mismatch, coach direction; web `placementToSave`/`placementText` |
| #130 | High | fixed | `spreadRatio` in the fit; below `MIN_SPREAD_RATIO` 0.1 quality `no_bearing`: dry run shows it, commit 422 `calibration_failed`, legacy stored fits recomputed and never listed or used for sessions | `calibration.test.ts` coincident/collapsed/half-size; server `fields.test.ts` dry run, commit, list, session refused, legacy row, two distinct corners OK; web `fields.test.ts` |
| #13 | Medium | fixed | Team trends keep sessions with no values (n = 0, stats null, "no values" in table/chart); each point names the session it is compared with (`comparedWith`, `skipped`, care `after_gap`); `withValues` orders series | `team.test.ts` missing middle, leading empty, ordering, all-missing; web `team-view.test.ts`; e2e assertion added (not run) |
| #36 | Medium | fixed | A clipped interval is located by linear interpolation at the midpoint time of its admitted part; `quality.coveredS` | `spatial.test.ts` #36; server `api.test.ts` spatial range |
| #37 | Medium | fixed | Accuracy rules (grid limit, spacing withheld) use full-precision medians with `atLeast`/`below`; rounding only for display (`fmtAccAgainst`) | `spatial.test.ts` #37 (also after JSON); web `spatial-view.test.ts` |
| #40 | Medium | fixed | `nearestOf`: "teammate" only when every athlete has the same known team, otherwise "athlete"; labels in table and charts follow | `spatial.test.ts` #40; web `spatial-view.test.ts`; e2e assertion added (not run) |
| #41 | Medium | fixed | Spacing accumulates in place (linear time), probe counts appends | `spatial.test.ts` #41 (appends = snapshots, 7200-sample timing bound) |
| #42 | Medium | fixed | An interval bracketing the window counts consistently: coverage, time, distance and cells agree; grid accuracy from the interval ends (`areaHAcc`, `areaQuality`, `hasArea`); no route or snapshot invented | `spatial.test.ts` #42; server `api.test.ts` spatial range |
| #60 | Medium | fixed | Play-area check on the stored (cm-rounded) value with limits taken outward to the next cm (`inPlayArea`), so normalized documents always validate again | `playbook.test.ts` boundary round-trip/idempotence, legacy 48.77, outside values; server `playbook.test.ts` POST/GET/PUT round-trip |
| #61 | Medium | fixed | Duplicate note ids refused on save (400); stored duplicates repaired on read (`repairNoteIds`) so each note edits alone | `playbook.test.ts`; server `playbook.test.ts` create/update 400, repaired GET; web `playbook-edit.test.ts` |
| #76 | Medium | fixed | Suggest returns `devicesAtSnap`; with no automatic match the finder says how many devices had a position (none → link to replay) and offers a manual match (player, device, direction; spot fitted with the coach's direction) | `execution.test.ts` (metrics) `devicesAt`; server one-device manual save; web `noMatchText` |
| #77 | Medium | fixed | A start needs an unbroken still run reaching 1 s − `STILL_TOLERANCE_S` (0.1 s) back, with the P05-M01 gap rule; recording start or gap end inside the second does not count | `execution.test.ts` (metrics) recording start, gap, jitter tolerance, 1 Hz |

## Checks run (2026-12-14)
- `TEST_DATABASE_URL=postgres://kinetics:kinetics@localhost:5432/kinetics_test_packages_02 pnpm test`: field 40, telemetry 24, playbook 20, metrics 186, simulator 137, server 145, web 288 — all passed (840).
- `pnpm typecheck` and `pnpm lint`: clean.

## Not verified here
- Playwright e2e (`e2e/tests/team.spec.ts` and `spatial.spec.ts` gained assertions; the execution finder's manual match and revised-fit flow have no e2e test) and Docker: need CI.
- The synthetic validation in `docs/execution.md` §6 was measured before these changes and was not re-run.

## Suggested ROADMAP/DECISIONS edits
None required. The lead may wish to record in DECISIONS.md: the `no_bearing` rule (`spreadRatio` < 0.1); play-area limits checked on stored cm values; n = 0 trend points and the named comparison baseline; spatial interval location at the admitted midpoint; "nearest athlete" vs "teammate"; `STILL_TOLERANCE_S` 0.1 s; the canonical fit with `expectFit`/`fit_changed` and the direction rules (`movement`/`alignment`/`none`/`coach`).
