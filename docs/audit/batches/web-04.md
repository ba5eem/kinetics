# Audit batch web-04 (P08-R01)

Twelve Medium findings, mainly in `apps/web` (account and administration screens, the phone publisher, the session
record and season screens, choosing a play). Checked 2026-12-14 on top of `b7004b1`. Unit tests (`apps/web` vitest,
`apps/server` vitest with a local PostgreSQL) and the full `pnpm test` were run here. The Playwright tests added below
were type-checked (`cd e2e && npx tsc --noEmit -p .`) but **not run here** (the e2e suite is not run in parallel
batches); they need CI verification, as do the layout measurements (#99, #121). No Docker stack was started.

| Issue | Severity | Outcome | What was done | Tests |
|---|---|---|---|---|
| #81 | Medium | fixed | New `GET /v1/playbook/plays` (summaries without drawings, 200 a page, cursor, search by play or collection name, org-scoped); Plays run and the Lab share `usePlayChoices` (search, "Show more plays", error with retry that keeps loaded plays) and read the chosen play alone with `useChosenPlay` (a linked play is found anywhere; a deleted one says "no longer in the playbook" and blocks Find snaps). No request per collection. | `apps/server/test/playbook.test.ts` (51+ collections, paging, search with literal wildcards, collection deleted between pages, validation, org isolation); `play-choices.test.ts`; e2e `execution.spec.ts` "a play is chosen from the whole playbook…" |
| #93 | Medium | fixed | Access audit uses a keyed pager (`lib/paged.ts`): answers for another filter or cursor are ignored, one page in flight, rows appended by id, failures keep the cursor for a retry, filter change clears cursor and error. | `account.test.ts` (late page after filter change, double click, exact and last page, failure and retry); e2e `accounts.spec.ts` (#93 test with mocked delayed pages) |
| #95 | Medium | fixed | Reset form captures `{account, value}` when sent, is read-only and ignores a second submit while pending, other resets cannot open meanwhile, the confirmation shows the sent value; closing unmounts and forgets it; lost answer and refusal are reported. | e2e `accounts.spec.ts` (#95: delayed, duplicate Enter, refusal, lost answer, close/reopen; mocked, placeholders only) |
| #96 | Medium | fixed | Synchronous ref guard and disabled "Creating…" button; no new token while one is shown; a lost answer is reconciled with the newest active tokens (`tokensFromLostCreation`) and says to revoke a token created without its value shown, or that none was created. No server change needed. | `account.test.ts`; e2e `accounts.spec.ts` (#96: double click + Enter = 1 POST and 1 token; lost answer after creation; nothing created) |
| #97 | Medium | fixed | Provider re-reads the status after a change to the signed-in account, when the tab becomes visible, and on any 403 (`FORBIDDEN_EVENT`), at most every 3 s for the last two; boundary documented in `docs/design/accounts.md`. | e2e `accounts.spec.ts` (#97: self-demotion with a second admin, demotion and disablement from another admin session) |
| #98 | Medium | fixed | Status read failure shows a retryable alert in the account bar (`AccountUnavailable`); `trySendJson` reports an unknown outcome as `status: null`; every account form settles busy state in `finally`; add-account reconciles with the account list; admin controls disable while pending and reload; password change keeps fields. `CoachOnly` shows nothing (not "viewer") while the account is unknown. | e2e `accounts.spec.ts` (#98: status, password change, add account lost before and after the server, admin control) |
| #99 | Medium | fixed (CI to confirm) | Account bar, account definition list (stacks under 640 px), admin rows, token rows, audit rows and forms get `min-w-0` and `overflow-wrap:anywhere`; long values wrap without tooltips. | e2e `a11y.spec.ts` new five-form-factor long-value test (mocked 80/100/40/80-character values, expanded reset form, filled pre-setup form) |
| #100 | Medium | fixed | The publisher shows its form, tabs and location control only for a confirmed coach or administrator; a viewer gets an explanation with Home and Account links; while checking it says so. API checks unchanged. | e2e `publisher.spec.ts` (#100: viewer, no geolocation call, loading state, coach keeps workflow) |
| #114 | Medium | fixed | `rosterLabels` adds positions and the shortest school-ID tail (≥ 3 characters, rest hidden) to colliding names, used for attendance legends, note/substitution options and records; the synthetic fill keeps names unique past 100 athletes (`Synthetic WR 99 (2)`). | `teams.test.ts` (twins, tails, case/spacing, 120-athlete fill); `apps/server/test/teams.test.ts` (119-athlete fill: numbers repeat, names do not; failed before the fix); e2e `teams.spec.ts` (#114) |
| #115 | Medium | fixed | Editing is locked while a note, substitution, roster add or roster edit is saved (read-only inputs, disabled selects and other rows' Edit/Cancel); completions clear only the form or editor still holding what was sent; status messages name the submitted record. | e2e `teams.spec.ts` (#115: delayed server actions for notes, substitution, roster edit with row switch, add athlete) |
| #121 | Medium | fixed (CI to confirm) | Teams, Team, Season and session record pages wrap anywhere (`overflow-wrap:anywhere`, `min-w-0`, flexible bases instead of fixed minimum widths); tables keep scrolling inside their labeled regions. | e2e `a11y.spec.ts` long-value test (80-char team, 40-char season, 60-char athlete, 120-char game, 80-char opponent, 500-char note, expanded roster editor) |
| #122 | Medium | fixed | Attendance radios are never disabled; saves are per athlete with a queue (latest choice is sent next and is the one stored); the choice being saved is the checked radio; a refused athlete who disappears gets focus moved to the announced message only if focus fell to the page. | e2e `teams.spec.ts` (#122: arrow keys, delayed consecutive saves, clear, Tab to next athlete, failed save) |

Final run (session branch `b7004b1` had not moved; the merge was a no-op): `pnpm lint`, `pnpm typecheck`,
`cd e2e && npx tsc --noEmit -p .` clean; `pnpm test` with a local PostgreSQL: field 47, telemetry 70, playbook 20,
metrics 199, simulator 137, web 387, server 216 — all passed.

## Conservative choices (for the owner to confirm)
- #115: forms are locked while their save is in flight (the acceptance criteria allow this or keeping newer drafts),
  rather than keeping a second unsaved draft beside a pending one.
- #114: the disambiguator shows a school-ID tail only for athletes whose label collides, and only as many characters
  as needed (at least 3); the full ID stays on the season roster.
- #96: no server idempotency key was added; the client sends one request per press and reconciles a lost answer
  with the token list.
- #81: the play list orders collections by most recent change (as `GET /v1/playbook` does); a collection changed
  while someone pages may repeat or skip its plays in the list (rows are keyed by id; search always finds a play).
