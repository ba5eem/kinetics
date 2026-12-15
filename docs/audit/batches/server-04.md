# Audit batch server-04 (P08-R01)

Twelve server findings: authentication, audit, isolation tests and teams/seasons. Checked 2026-12-14, starting from
`fd9c062` and then merged with the session branch. Server, web and package unit and integration tests, lint and
typecheck were run here against a local PostgreSQL (database `kinetics_test_server_04`). The Playwright tests added
below were type-checked but **not run here**: the e2e suite does not run in parallel batches, so they need CI.
Docker Compose was not run here, and no Swift code was changed. No migration was needed.

Checks after merging the session branch (`94381e0`): `pnpm lint` and `pnpm typecheck` clean; `e2e` `tsc --noEmit`
clean; full `pnpm test` against PostgreSQL: server 285 (16 files), web 409, telemetry 104, metrics 203, simulator 140,
field 47, playbook 20, all passed. The merge conflicts were resolved keeping both sides: the README rewrite (with the
12-40 range in its setup step), the #124 unavailable-athlete check and the #113 in-game time placement in the
substitution form, and both sets of e2e tests.

| Issue | Severity | Outcome | What was done | Tests |
|---|---|---|---|---|
| #90 | Medium | fixed | `security.test.ts` isolation matrix. Every registered method and path has a case, and a new route without one fails the test. Organization B sends valid requests to organization A's records (HEAD included) and gets exactly 404; the database state digest stays unchanged; the audit holds one `access.other_organization` per owned route. Every list route is checked. Body and query references to the other organization are refused. Positive controls run on a fresh organization. Public, device, identity and live routes name the test that covers them. | `security.test.ts` (35 pass) |
| #91 | Medium | fixed | One setup-code range, 12–40 characters, applies everywhere: configuration (trimmed; the error says "too short" or "too long" and never echoes the value), the setup route, web `maxLength`, `.env.example`, README and `security.md`. | `config.test.ts` (11/12/40/41 characters, value not leaked), new `setup-code.test.ts` (real setup at both bounds, generated codes, refusals) |
| #92 | Medium | fixed | Lockout counts `failed` attempts only, so denied attempts do not extend it. It lifts when the oldest counted failure leaves the window. A 429 carries `retry-after` and `{scope: "username"/"setup", retryAfterS}`. Setup has its own lockout. Unknown and known usernames get the same pause. The web text names the scope and the wait. | `security.test.ts` clock-controlled boundary test (300 s left, 1 s left, allowed at exactly 900 s, unknown user, audit counts); `setup-code.test.ts` setup lockout; web `account.test.ts` |
| #94 | Medium | fixed | Export writes `session.export` (started, with `exportId`) and `session.export_end` (`ok` only after the last byte is sent, otherwise `failed` with `interrupted` or `error`). Athlete history is audited after it is computed, and as `failed` if computing it throws. The audit screen labels and privacy/security docs match. | `export.test.ts` (complete, interrupted, read failure), `security.test.ts` (history failure, export start/end) |
| #101 | Medium | fixed | The token inventory returns `ownerDisabled`, `effectiveRole` (capped at the owner's current role), `usable` and `serverTime`. The web status comes from these and the server clock. The status is re-checked at the next expiry and reloaded after account changes. | `security.test.ts` effective-state test; web `account.test.ts` (`tokenStatus`, `nextTokenExpiry`); e2e `accounts.spec.ts` (type-checked, needs CI) |
| #113 | Medium | fixed | Substitutions must fall within the game, with 5 minutes of tolerance. The time is required once the game has ended. The errors are `time_before_start`, `time_after_end`, `time_required` and `time_in_future`, and each includes the game window. The web places a clock time on the correct day when a game crosses midnight. | server `teams.test.ts` and `teams-records.test.ts`; web `teams.test.ts` (TZ Los Angeles and Kolkata); e2e `teams.spec.ts` (needs CI) |
| #116 | Medium | fixed | Roster binding sets `marker` to the jersey or the roster initials, and `playingPosition` to the first roster position or `null`. A missing value is never taken from the device. | new `teams-records.test.ts` |
| #117 | Medium | fixed | Position codes split on commas and blanks only; slashes inside a code (e.g. `DE/OLB`) and the order are kept. An unchanged edit sends the stored list back. | web `teams.test.ts`; `teams-records.test.ts` API round trip; e2e `teams.spec.ts` (needs CI) |
| #118 | Medium | fixed | Schema: new practices and games require `seasonId`; scrimmage and other kinds do not. Existing detached games are shown without roster forms. | telemetry `teams.test.ts`; `teams-records.test.ts`; e2e `teams.spec.ts` (needs CI) |
| #119 | Medium | fixed | Season detail returns the newest 100 sessions plus `sessionsTotal` and `sessionsNext`. New route `GET /v1/seasons/:id/sessions?after=&limit=` (at most 500) uses a stable `(started_at, id)` keyset. The web has "Show older practices and games". Measured: about 23 KB per 100-session page; the page query takes about 0.19 ms (EXPLAIN ANALYZE, local). | `teams-records.test.ts` (501 sessions, every page, no gaps or duplicates); web `mergeSessionPages`; e2e with 101 sessions (needs CI) |
| #120 | Medium | fixed | Team, season, roster add, synthetic fill, note and substitution limits are counted inside the write transaction, under the advisory lock `7310440` keyed by parent. Independent parents do not block each other. | new `teams-capacity.test.ts` (5 concurrent tests; 4 of them fail on the previous code) |
| #123 | Medium | fixed | Session-record drills use the metrics `windowsOf` timeline in a single ordered pass. Each drill reports `endedBy` (`drill_end`, `next_drill`, `session_end`). The page shows "(session end)" and never invents `drill_end` events. | server `teams.test.ts`; `teams-records.test.ts` 40-drill comparison with the metrics windows |

## API changes for clients

- A 429 lockout body gains `scope` and `retryAfterS`, and the response has a `retry-after` header.
- New audit action `session.export_end`.
- Token inventory fields `ownerDisabled`, `effectiveRole`, `usable` and `serverTime`.
- Practices and games need `seasonId`.
- Substitution 422 codes `time_before_start`, `time_after_end` and `time_required`.
- `SheetDrill.endedBy`.
- `SeasonDetail.sessions` holds 100 sessions instead of 500, and gains `sessionsTotal` and `sessionsNext`. New route `GET /v1/seasons/:id/sessions`.

## Suggested ROADMAP/DECISIONS edits

- DECISIONS: the sign-in and setup lockout policy. Only `failed` attempts count, and the lockout lifts when the oldest counted failure leaves the 15-minute window. A 429 names its scope and the seconds left. Unknown usernames are paused like known ones (#92).
- DECISIONS: the export audit records the start and the end as two events; `ok` means the last byte was handed to the connection, not that the client stored the file. History reads are audited after the result is computed (#94).
- DECISIONS: team capacity limits are held by the advisory lock `7310440` per parent (`pg_advisory_xact_lock(7310440, hashtext(scope:id))`). Add this lock to the list of advisory lock keys (#120).
- DECISIONS: new practices and games require a season. Existing detached games stay readable but have no roster forms (#118).
- DECISIONS: roster binding takes the marker and position from the roster only (jersey, else initials; first position, else `null`) (#116).
- ROADMAP P08-R01: list batch server-04 as fixed pending CI e2e verification.
