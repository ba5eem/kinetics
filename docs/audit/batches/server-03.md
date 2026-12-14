# Audit batch `server-03` (P08-R01): issues #3, #7, #16, #21, #43, #59, #82, #83, #269, #270, #271, #274

Worktree base: 940756e. The session branch `claude/dreamy-brahmagupta-i1q8do` (aa0d6fe) was merged in afterwards, and the checks below were re-run on the merge. Migration: `apps/server/migrations/014_lab_run_elapsed.sql`. Each finding was reproduced by a regression test that fails on the previous code and passes now. The exceptions are the parity checks for #21 and the control cases for #16, which pass on both by design. Some old-code runs were made by reverting only the source files: #43 (2 of 2 failed), #16 (2 of 3 failed; the aligned control passes), #21 (the preparation-count test failed), #83 (1 of 2 failed) and #59 (4 of 4 failed).

| Issue | Severity | Outcome | What was done (one line) | Test(s) added or run |
|---|---|---|---|---|
| #269 | High | fixed | Each live subscription carries a grant (credential keys, deadline `LEAST(expires_at, last_seen + idle)`, re-check). Sign-out, password change or reset, account update and disable, and token revocation re-check affected subscriptions at once and close them with 4401. Expiry is enforced on delivery and on the hub tick. All subscriptions are re-checked every 60 s (this covers changes made with the admin CLI) | `live-access.test.ts` (9: sign-out, disable, reset, token revoke, expiry without extending `last_seen`, periodic re-check); `live-hub.test.ts` #269 (5) |
| #274 | High | fixed | Hub state is judged by measurement freshness: min(receipt, device time corrected by an estimated clock offset, capped at 10 s for real data). Lab sessions use the simulated clock. Snapshot, updates and connection messages carry `measuredAt`; the web shows age from it. A drained offline queue no longer reads as live | `live-hub.test.ts` #274 (7); `live-state.test.ts` (2); iOS unchanged (freshness is judged on the server) |
| #3 | Medium | fixed | The subscription opens before any read and holds messages until the snapshot is sent; held messages already in the snapshot are dropped; overflow closes with 1013 | `live-hub.test.ts` #3 (2); `live-access.test.ts` (3, test gate after the reads: a point stored during set-up arrives exactly once, an end during set-up arrives, a disconnect during the reads leaves no subscription) |
| #270 | High | fixed | `closeRun` writes drill_end (once), ends the session with its audit and closes the run in one transaction under row locks. It is idempotent. Shutdown and startup repair (`interruptOrphans`) use it. `lab_run.sim_elapsed_s` is backfilled | `lab.test.ts` #270 (4: shutdown with a second app, startup repair, orphaned open session, failed closure rolls back via `failAudit`) |
| #271 | High | fixed | Athlete, team, observation, spatial and execution analytics place "now" on the data timeline: the simulated time reached, or the last device time for an ended Lab run, not wall time | `lab.test.ts` #271 (3) |
| #7 | Medium | fixed | Exports read one REPEATABLE READ READ ONLY snapshot across pages. It is released on completion, on error and on client abort (including before the stream starts) | `export.test.ts` (4: writes during a streaming CSV and JSON export are not in it, abort releases the connection and ends the transaction, unknown session holds no connection) |
| #83 | Medium | fixed | Rep creation recounts and inserts under a per-session advisory lock (7310424); a 501st rep returns 409 `too_many_reps` | `execution.test.ts` #83 (2, concurrent creates at 499) |
| #59 | Medium | fixed | Collection create runs under a per-organization advisory lock (7310425) and returns 409 `too_many_collections`. Moves lock the play and then the destination, and count it (409 `collection_full`). A move to the same collection is a no-op. Each refusal comes with a `message` | `playbook.test.ts` #59 (4) |
| #82 | Medium | fixed | The snap search reports `moreSnaps`, `searchedTo` and `continueFrom` (cut before the read limit, or after the 40th snap); `at` does not suggest from a truncated read; fit and rep reads return 422 `telemetry_limit` rather than comparing partial data. The web says so and offers "Find the next snaps" | `execution.test.ts` #82 (2); `execution-view.test.ts` `findStatus` (3) |
| #43 | Medium | fixed | Every window (session, drill, range) is checked against a budget of 1,296,000 athlete-steps, counting only athletes with positions, before any track is built. A window over the budget returns 422 `window_too_large` with `maxSpanS` and a message. Athletes without data get `track: []` | `api.test.ts` "spatial work budget" (2); `spatial.test.ts` (1) |
| #16 | Medium | fixed | Transmissions follow their own deadline on the simulated clock (between samples when needed, `nextTransmitMs`/`transmitDue`), so 1 Hz/1.5 s sends every 1.5 s with no drift; the runner sends them at that time; aligned rates unchanged | `device.test.ts` (3: 1 Hz/1.5 s incl. an hour without drift, aligned 2 s control, runner timing and flush without loss or duplicates) |
| #21 | Medium | fixed | Each device's samples are prepared once for all windows (`prepareAthlete`, `athleteMetricsIn`), and each window reads them through indexed ranges. Observation entries are grouped by window once. Values are identical to before | `observations-parity.test.ts` (3: reference written by the old code, single-window equality, one preparation per device); `pnpm --filter @kinetics/metrics bench`: 10 athletes × 20 drills 2100 → 207 ms, preparations 220 → 10 (table in `docs/observations.md`) |

## Checks run (after merging `claude/dreamy-brahmagupta-i1q8do`)

- `pnpm lint`: passed.
- `pnpm typecheck`: passed (all projects).
- `cd e2e && npx tsc --noEmit -p .`: passed.
- `TEST_DATABASE_URL=postgres://kinetics:kinetics@localhost:5432/kinetics_test_server_03 pnpm test`: passed. Counts: server 260, web 392, metrics 203, simulator 140, telemetry 70, field 47, playbook 20.
- One merge conflict needed a code fix: the continuation search in `PlayRepsView.tsx` was adapted to the new replay-moment range type.
- **Not run:** Playwright e2e and `docker compose up` (not allowed here). The changed screens are the live view ages, "Find the next snaps", the rep and spatial 422 messages, and the playbook move refusals; they need CI e2e verification. `swift test` was not run because no iOS code changed. Benchmark timings come from this container only.

## Breaking API changes

- Live WebSocket: closes with 4401 when access ends and 1013 on set-up overflow; `measuredAt` added to snapshot states, updates and connection messages; `stale`/`offline` now follow measurement time.
- `POST …/execution/suggest` response adds `moreSnaps`, `searchedTo`, `continueFrom`; fit and rep reads can return 422 `telemetry_limit`.
- `GET /v1/sessions/:id/spatial` can return 422 `window_too_large`; `track` is `[]` for athletes without positions.
- Playbook: 409 `too_many_collections` (create), 409 `collection_full` on move; a move to the play's own collection is a no-op (200).
- Reps: 409 `too_many_reps` under concurrency.

## Suggested ROADMAP/DECISIONS edits

- DECISIONS: live access binding. Grants are re-checked on account and token changes and every 60 s, with close code 4401. The 60 s bound applies to changes made with the admin CLI.
- DECISIONS: freshness by measurement time. The device clock offset is estimated with a 10 s cap for real data and is uncapped for synthetic data; Lab sessions use the simulated clock.
- DECISIONS: Lab closing in one transaction (`closeRun`) and `lab_run.sim_elapsed_s` (migration 014). Analytics use the data timeline.
- DECISIONS: exports read from one snapshot transaction.
- DECISIONS: capacity is serialized with advisory locks 7310424 (reps per session) and 7310425 (collections per organization), recorded next to 7310421 and 7310422.
- DECISIONS: snap-search continuation instead of silent truncation.
- DECISIONS: the spatial work budget of 1,296,000 athlete-steps is an assumption to be measured.
- DECISIONS: the phantom transmit schedule is independent of sampling.
- DECISIONS: one preparation per device for windowed metrics, with a parity fixture and a benchmark.
- ROADMAP P08-R01: list batch server-03 as resolved, pending CI e2e for the screens named above.
