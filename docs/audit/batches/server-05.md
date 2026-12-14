# Audit batch server-05 (P08-R01)

Twelve findings: field and venue concurrency (#134–#137), enrollment lifecycle (#154, #156, #160, #162, #164), the
athlete-app join copy (#198), Simulation Lab identities (#272) and heart-rate provenance (#273). Checked 2026-12-14,
starting from `fff9472` and then merged with the session branch (`1063ae6`). Server, web and package unit and
integration tests, lint and typecheck were run here against a local PostgreSQL (database `kinetics_test_server_05`).
The Playwright tests added below were type-checked but **not run here** (the e2e suite does not run in parallel
batches), so they need CI. Docker Compose was not run here. No Swift code was changed. Two migrations were added:
`015_device_replacement.sql` and `016_lab_member_ids.sql`.

Checks after merging the session branch: `pnpm lint` and `pnpm typecheck` clean; `e2e` `tsc --noEmit` clean; full
`pnpm test` against PostgreSQL: server 308 (18 files), web 417, telemetry 104, metrics 206, simulator 145, field 47,
playbook 20, all passed. The merge had no conflicts (the session branch only changed an iOS UI test).

| Issue | Severity | Outcome | What was done | Tests |
|---|---|---|---|---|
| #134 | Medium | fixed | Field metadata and its measured corners are read in one statement (`json_agg` of the points). Venue and field lists, and single reads, run in one `REPEATABLE READ READ ONLY` snapshot (new `snapshot()` in `db.ts`). Writes return what they wrote, read inside their own transaction. | new `fields-concurrency.test.ts` (reads during alternating calibration saves never mix two saves) |
| #135 | Medium | fixed | Calibration save returns the saved field read in its transaction. Session start looks the field up inside its transaction with `FOR SHARE OF f`, so a concurrent delete either waits or wins cleanly (404, no session on a deleted field). The manual/corner save-against-delete race was already handled by #131's `FOR UPDATE` (test passes on old code too). | `fields-concurrency.test.ts` (held row locks, `pg_stat_activity` waiters; delete-wins and start-wins orders) |
| #136 | Medium | fixed | Venue capacity is counted under the new advisory lock `7310441` keyed by `hashtext(org id)`; field capacity under `FOR NO KEY UPDATE` on the venue row. Concurrent creates can no longer exceed either limit (409 `too_many_venues` / `too_many_fields`). | `fields-concurrency.test.ts` (parallel creates at the limit; failed on old code) |
| #137 | Medium | fixed | `GET /v1/venues` uses two set-based statements whatever the number of venues (was one query per venue) and never returns a `null` venue while one is being deleted. | `fields-concurrency.test.ts` (statement count at 1 and 100 venues; deletion during listing) |
| #154 | Medium | fixed | A roster athlete whose device was removed can get a replacement: the new device row gets the same athlete, and the old one keeps its history with `replaced_at`/`replaced_by`. Migration 015 swaps the session+athlete unique constraint for a partial unique index on current devices. Claim/approve audits add `replaces`; reissuing a replaced device's credential answers 409 `device_replaced`. Web: "Invite replacement" and a device-column text. | new `enrollment-lifecycle.test.ts` (invite, session code, expiry, missing consent); e2e `enroll.spec.ts` (needs CI) |
| #156 | Medium | fixed | When a session ends, its codes show as expired (`expires_at` capped at the end), a waiting request is set to `expired` and the poll answers `{status:"expired", reason:"session_ended"}`. The web phone stops polling and says why; Live shows "ended" instead of the invite prompt. | `enrollment-lifecycle.test.ts`; `enrollment.test.ts` expectation updated; web `enrollment-states.test.ts`; e2e `enroll.spec.ts` (needs CI) |
| #160 | Medium | fixed | The enrollment view returns every active code and pending request first, then a page of history with `history.{codes,requests}.{total,next}`. New route `GET /v1/sessions/:id/enrollment/history?list=codes|requests&after=&limit=` (keyset on `(created_at, id)`, 50 per page). Web "Show older codes". | `enrollment-lifecycle.test.ts` (more than 200 records, every page, no gaps); `security.test.ts` matrix entry |
| #162 | Medium | fixed | Consent records carry `state` (`current`, `scheduled`, `expired`, `superseded`, `withdrawn`). The roster returns `consent`, `scheduledConsent` and `pastConsent`, so "missing" is only shown when there is no record. Withdrawal takes `{scope: "athlete" | "scheduled_record"}`; a scheduled-only withdrawal of a non-scheduled record is 409 `consent_not_scheduled`. Web shows each state in words and a "Withdraw scheduled entry" action. | `enrollment-lifecycle.test.ts`; web `enrollment-states.test.ts`; e2e `enroll.spec.ts` (needs CI) |
| #164 | Medium | fixed | Code lookup and claim read the session on the transaction's own connection, and failed-attempt audits are written after the transaction instead of on a second connection. Works with a one-connection pool. | `enrollment-lifecycle.test.ts` (pool `max: 1`; hung before the fix) |
| #198 | Medium | fixed | The athlete-app review shows the team and, for a session code, says before sending that the coach receives the name and number, a phone description and the match number, and that no location is recorded until approval and Start. Waiting, decline and cancel copy no longer say "nothing is shared". One set of texts (`JOIN_REQUEST_TEXT`) for all four previews; design doc updated. | web `athlete-flow.test.ts` (4 new); e2e `athlete-app.spec.ts` checks review and waiting copy and counters at 0 before Start (needs CI) |
| #272 | Medium | fixed | Lab team members get stable ids (`mbr_…`, migration 016 backfills them) and each run gets a lineage (`lin_…`; reproduce keeps the original's). Phantom athlete ids become `syn-m-<member id>`, or `syn-<lineage>-NN` without a member id, so unrelated rosters no longer share `syn-athlete-NN`. Runs created before this keep `syn-athlete-NN`. | new simulator `identity.test.ts` (5); `lab.test.ts` "synthetic athlete identity" (3) |
| #273 | Medium | fixed | Histories and team reports use the same `hrProvenance` policy as live and replay. Samples carry `synthetic`, and a `simulated.` source prefix counts as synthetic, so an iOS Simulator strap stays "simulated" end to end and is never pooled with measured straps. The stored source string is unchanged. | new metrics `provenance.test.ts` (2); `metrics.test.ts` policy test; telemetry `api.test.ts` |

## API changes for clients

- `GET /v1/fields/:id/calibration` save response adds `field` (read in the save transaction).
- `ConsentRecord.state`; `EnrollmentRosterAthlete.scheduledConsent`, `pastConsent`, `removedDeviceId`.
- `SessionEnrollmentView.history` and new route `GET /v1/sessions/:id/enrollment/history`.
- Consent withdrawal body `{scope}`; new 409 codes `consent_not_scheduled` and `device_replaced`.
- `PollResult` terminal statuses may carry `reason: "session_ended"`.
- Lab `LabTeamMember.id` (optional, assigned by the server) and `LabRunSpec.lineage`.

## Suggested ROADMAP/DECISIONS edits

- DECISIONS: add advisory lock `7310441` (venue capacity per organization) to the list of lock keys; field capacity uses a row lock on the venue (#136).
- DECISIONS: field and venue reads use one read-only repeatable-read snapshot; session start share-locks its field (#134, #135).
- DECISIONS: device replacement keeps the removed device's row and history and adds a new device for the same athlete (partial unique index on current devices). Limitation: an athlete's history lists one entry per device in that session (#154).
- DECISIONS: consent record states and scheduled-only withdrawal (#162); enrollment history paging, active work always first (#160); ended sessions expire their codes and waiting requests (#156).
- DECISIONS: one heart-rate provenance policy (`hrProvenance`) for live, replay, history and team reports; `simulated.` sources are synthetic (#273).
- DECISIONS: synthetic Lab identities come from member ids and run lineages; legacy runs keep `syn-athlete-NN` (#272).
- DECISIONS / design: the athlete join copy distinguishes "the coach sees the request" from "tracking"; the SwiftUI app should reuse `JOIN_REQUEST_TEXT` wording (#198).
- ROADMAP P08-R01: list batch server-05 as fixed pending CI e2e verification.
