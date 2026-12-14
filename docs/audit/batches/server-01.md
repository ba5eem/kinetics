# Audit batch server-01 (P08-R01)

Twelve High findings, mostly in `apps/server`. Each finding was treated as a hypothesis, reproduced with a test that failed before the fix, then fixed. Server tests run against PostgreSQL (`TEST_DATABASE_URL`). The Playwright e2e tests added here and the Docker changes were **not run** in this batch. They need CI.

| # | severity | outcome | what was done (one line) | test(s) added or run |
|---|---|---|---|---|
| #2 | High | fixed (needs CI) | Server, simulator and web images copy files `--chown=node:node`, so a private (`go-rwx`) checkout builds and runs as non-root. CI now makes its checkout private and checks that each runtime process uid is not 0. | `.github/workflows/ci.yml` docker job (not run: no Docker daemon here) |
| #4 | High | fixed | `insertSamples` drops already-stored and in-batch duplicate seqs under the device lock before it computes late flags. It returns the rows actually stored, and only those are published live. | `api.test.ts` "publishes only the rows PostgreSQL stored… (audit #4)" |
| #18 | High | fixed | Truncated sample reads return `completeBefore`. `observe()` skips the whole-session, sprint-decline and group checks for windows past the cut (reason `truncated`), and the web view says where the cut is. | `observations.test.ts` (2 new); `api.test.ts` "does not check windows past a sample-limit cut (audit #18)" |
| #51 | High | fixed | `DELETE /v1/playbook/plays/:id` requires `collectionId` and `version`. It deletes conditionally in one transaction with the audit event, or returns 409 `play_changed`. The web tile passes the version it showed. | `playbook.test.ts` (audit #51); e2e `playbook.spec.ts` stale delete (not run) |
| #72 | High | fixed | Rep creation requires `playVersion` (409 `play_changed`). The web suggestion search ignores replies for an older play/window and clears on change. | `execution.test.ts` (audit #72); e2e `execution.spec.ts` delayed reply and version drift (not run) |
| #73 | High | fixed | Rep DELETE requires `?version=` and deletes conditionally with its audit event (409 `version_conflict`). The web confirmation disarms on edit, Apply or reload. | `execution.test.ts` (audit #73); e2e two-editor stale delete (not run) |
| #85 | High | fixed | The first organization over existing account-less data must claim it (`--claim-existing`, or `claim-org` for recovery). Otherwise it is refused with `unclaimed_data`. The decision is serialized with an advisory lock. | new `upgrade.test.ts` (4 tests, real CLI); `security.test.ts` |
| #86 | High | fixed | Account role/disable changes lock the organization row, re-check the last active administrator and revoke sessions in one transaction. | `security.test.ts` concurrency describe (repo-level races, API race, per-org independence) |
| #87 | High | fixed (scope below) | The account, token, setup, password, device-registration, credential, session create/end, playbook delete, rep delete, and team/season delete changes now commit together with their audit event. | `security.test.ts` audit atomicity (failure injection); `teams.test.ts` rollback |
| #88 | High | fixed | `GET /v1/admin/tokens` is paged by keyset (`after`, `limit` ≤ 200, `state` filter, counts). Administration filters by state, has "Show more", and expired tokens can be revoked. | `security.test.ts` (3 new: 200/201 boundary, ties and revoke during paging, validation and no secrets); e2e `accounts.spec.ts` 201 tokens (not run) |
| #106 | High | fixed | New `session_participant` table (migration 012). Running sessions follow the roster, finished ones are frozen with their labels, and later members are added explicitly (`POST /v1/sessions/:id/participants/:athleteId`, audited). The sheet, attendance, notes and substitutions use participants. | `teams.test.ts` (4 new: removal after a game, late add, rejoin with duplicate numbers, athlete deletion); e2e `teams.spec.ts` (not run) |
| #107 | High | fixed | Team and season deletion delete the attendance of their sessions (and participant lists) in one transaction with the audit event. Sessions, telemetry, notes and substitutions stay. Migration 012 deletes attendance left on season-less sessions by earlier deletions. | `teams.test.ts` (team path, season path with another season unchanged, rollback on audit failure, migration on an existing install) |

## Checks run (2026-12-14)

- `TEST_DATABASE_URL=… pnpm test`: field 39, telemetry 24, playbook 18, metrics 105, web 270, simulator 137, server 156 (11 files). All passed.
- `pnpm lint` and `pnpm typecheck`: clean. `e2e`: `npx tsc --noEmit -p .` is clean.
- Not run: Playwright e2e and `docker compose up` / image builds (#2). They need CI.

## Decisions and limits

- #87 scope: field edits, enrollment, and roster/attendance/note/substitution edits still write their audit event after the change commits (see `docs/security.md`). They were not part of this batch's findings.
- #106: the error code for "not a participant of this session" stays `not_on_roster`, so the existing API contract and tests are unchanged. Roster entries had no history before migration 012, so the backfill takes, for a finished session, the entries added before it ended plus anyone already named in its records (`source = 'recorded'`). The roster as it was at session time cannot be recovered beyond that.
- #107: deleting detached attendance in migration 012 is destructive. It was chosen because it is what the team/season deletion already promised (the privacy-conservative option). Attendance can only be recorded for a session of a season, so attendance on a session without a season can only be such a leftover.
- New required API parameters (breaking for third-party clients): `collectionId` and `version` on play DELETE, `version` on rep DELETE, `playVersion` on rep create.
- If another batch also adds `apps/server/migrations/012_*.sql`, renumber at merge time.

## Suggested ROADMAP/DECISIONS edits

- DECISIONS.md, new entry: "First organization over existing data (audit #85). The first organization created while account-less data exists must claim it explicitly (`/setup` claim, `admin-cli create-org --claim-existing`, or `admin-cli claim-org --org <id> --admin <user>` for recovery). Otherwise creation is refused with `unclaimed_data`. Serialized with advisory lock 7310422."
- DECISIONS.md, new entry: "Optimistic concurrency on deletes (audit #51, #73, #72). Destructive or binding requests carry the version the user saw (`version`, `collectionId`, `playVersion`). A mismatch returns 409 and changes nothing."
- DECISIONS.md, new entry: "Session participants (audit #106, #107). A session's record is about its participants (`session_participant`), frozen when the session ends. Team/season deletion deletes the attendance of their sessions; migration 012 removes attendance detached by earlier deletions."
- ROADMAP.md P08-R01: note the remaining non-atomic audit events (fields, enrollment, roster/attendance/note/substitution edits) as follow-up work.
