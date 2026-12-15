# Security: organizations, accounts, roles and devices (P07-M01)

Written 2026-12-12. Decision record: `DECISIONS.md` D-041. Student-privacy law research: [`privacy-law.md`](privacy-law.md).

This describes what the code does and how it is tested. It is **not** a claim of compliance with FERPA, COPPA, state student-privacy law, the GDPR or any other law. That needs appropriate legal review (CLAUDE.md). **No real student data may be entered** until the owner authorizes it after this milestone is reviewed.

Sources are numbered after `docs/privacy-law.md` (S48–S54) and listed in §9.

## 1. Model

| Concept | What it is |
|---|---|
| **Organization** | A school, club or program. Every session, Lab team and run, and playbook collection belongs to exactly one organization (migration `008_organizations_security.sql`). Nothing is shared between organizations. |
| **Account** | A person who signs in: display name, username (unique in the install, 3–40 of `a-z 0-9 . _ -`), password hash, role, enabled flag. **No email address** is collected. |
| **Role** | `viewer` < `coach` < `admin`. Viewers read; coaches also create and change sessions, marks, Lab teams and runs, plays and comparisons, and export; administrators also manage accounts, API tokens and read the audit. |
| **Sign-in session** | A random cookie (`kinetics_session`, `ks_…`) for a browser. |
| **API token** | `kt_…`, for tools without a browser (the phantom simulator). Acts as the account that made it, with a role no higher than both the token's and the account's current role. Shown once. |
| **Device credential** | `kd_…`, issued when a device is registered in a session. Valid for **that device in that session only**, and only while the session runs. Telemetry needs it. |
| **Audit event** | One row per security-relevant action (§6). |

Athletes are not accounts. Managed teams share roster identities (a school-controlled identifier and display name, never an email) across seasons (P07-M02, D-042). Roles (viewer, coach, administrator) are organization-wide; there are no per-team or per-athlete permissions. Deleting a roster athlete record removes it from rosters without deleting historical telemetry recorded from their devices.

## 2. First run

A new install has no accounts. The API prints a **setup code** at start (or uses `KINETICS_SETUP_CODE`, 12 to 40 characters; surrounding blanks are ignored, letter case does not matter, and the server refuses to start with a value outside that range without printing it). `/setup` takes the code, an organization name and the first administrator, creates both and signs the administrator in. Data recorded before P07-M01 is assigned to that first organization. Setup is refused once any account exists, and failed setup attempts are counted like failed sign-ins. Further organizations are made with the command-line tool on the server (`pnpm admin create-org`), which also resets a password (`reset-password`) and lists organizations (`list-orgs`).

**Running the command-line tool.** It needs the server's database settings, so it runs where the server runs. Below,
`pnpm admin <command>` is short for one of:
- with Docker Compose (from the folder with `docker-compose.yml`, stack running):
  `docker compose exec server node_modules/.bin/tsx src/admin-cli.ts <command>`;
- without Docker, from the repository root: `pnpm --filter @kinetics/server admin <command>` (reads `DATABASE_URL` from
  `.env`), or `pnpm admin <command>` inside `apps/server`. The repository root has no `admin` script.

**Data from before organizations (audit #85).** Migration 008 puts sessions, Simulation Lab teams and playbook collections recorded before P07-M01 into one organization (`org_default`) with no account. Whichever way the first administrator is made, that decision is taken once, under one lock, in the same transaction that creates the account:
- `/setup` in the browser claims that organization (renamed to the name given) for the first administrator.
- `pnpm admin create-org` on such an install **stops before creating anything** and says to use `/setup` or to run it again with `--claim-existing`, which claims the organization exactly as `/setup` does. On any other install it creates a separate, empty organization; a later organization never takes another one's data.
- **Recovery** for an install where an earlier version created another organization first (the data is intact but has no administrator): `pnpm admin list-orgs` names every organization that has data and no account, and `pnpm admin claim-org --org org_default --admin <username> [--name "School name"]` gives that organization its first administrator. It is refused for an organization that already has accounts. Nothing is moved between organizations.

Tested with the real command-line tool on upgraded and empty databases (`apps/server/test/upgrade.test.ts`).

## 3. Passwords

| Rule | Value | Basis |
|---|---|---|
| Minimum length | 15 characters | NIST SP 800-63B-4 §3.1.1.2: passwords used as the only factor SHALL be at least 15 characters [S55] |
| Maximum length | 128 characters | NIST: SHOULD permit at least 64 [S55] |
| Composition rules | None | NIST: SHALL NOT impose composition rules; SHALL NOT force periodic changes [S55] |
| Refused | Few distinct characters, keyboard/alphabet sequences, a few very common words, passwords made from the username or organization name | NIST requires comparison against a blocklist of commonly used, expected or compromised passwords [S55]: **only partly met** (§8) |
| Storage | scrypt, N = 2^17, r = 8, p = 1, 16-byte salt, stored as `scrypt$logN$r$p$salt$hash` | OWASP Password Storage Cheat Sheet's scrypt minimum [S56] |
| Hashing load | at most 2 hashes at once | Each hash uses ~128 MiB; a queue stops a burst of sign-ins exhausting memory |

`KINETICS_SCRYPT_LOG_N` lowers the cost for tests only (the API warns when below 17). Unknown usernames are checked against a dummy hash, so a wrong username takes as long as a wrong password.

## 4. Sign-in, sessions and tokens

- **Cookie:** `HttpOnly; SameSite=Lax; Path=/`, plus `Secure` when the request came over HTTPS (directly or through the HTTPS proxy, `x-forwarded-proto`) [S57]. 32 random bytes; only its SHA-256 is stored. OWASP asks for at least 64 bits of entropy [S57].
- **Lifetime:** 7 days at most, ended after 24 hours without use. NIST AAL1 asks for an overall reauthentication limit of no more than 30 days and no idle limit; AAL2 asks for 24 hours and 1 hour idle [S55]. Kinetics sits between the two: a password alone is a single factor (AAL1), and the shorter limits reflect that the data is about young people.
- **Lockout:** 10 failed sign-ins for one username within the last 15 minutes pause further attempts with that username (429 `too_many_attempts`, `scope: "username"`), whether or not an account has it. The pause ends when the oldest of those ten failures is 15 minutes old; then one more attempt is allowed (a success does not clear earlier failures). The answer carries `retryAfterS` and a `Retry-After` header with the time actually left. Only `failed` attempts count: attempts refused during a pause are audited as `denied` but do not extend it. Wrong setup codes are counted the same way for the whole install (`scope: "setup"`), and the setup page says setup is paused for everyone. NIST's limit is a maximum, and this is far under it. Counted from the audit, so it survives restarts (audit #92).
- **Signing out, disabling an account, resetting or changing a password** end that account's sign-ins (a password change keeps the current one).
- **At least one enabled administrator (audit #86):** a change of role or enabled state is checked and made under a lock on the organization, re-reading the account and the other administrators, so two simultaneous demotions or disables cannot both succeed when that would leave none. The refused one answers 409 `last_admin` with what to do. Organizations do not wait for each other.
- **API tokens:** 90 days by default (1–366 or never), revocable, last-used time recorded. A token can never carry a role above its creator's.
- **Token inventory (audit #88):** `GET /v1/admin/tokens?state=active|expired|revoked|all&after=<id>&limit=1–200` (default `all`, 100) lists the organization's tokens newest first by creation time and then id, so ties and revocations while paging lose or repeat nothing; `next` continues the list, `counts` gives the number in each state, and each entry has its `state` (revoked wins over expired). Administration shows active tokens first, a filter for the other states, and "Show more" until every token has been listed; expired tokens can be revoked too. Simulation Lab tokens are not listed. No secret is ever returned.
- **Simulation Lab:** a run uses an internal token for the coach who started it, revoked when the run ends; every internal token is revoked when the API starts.

## 5. Every request

Every route declares who may call it (`config.access`: `public`, `device`, `viewer`, `coach`, `admin`); the API refuses to start if a route has none (`apps/server/src/auth/access.ts`), and a test lists the whole inventory.

- **Organization isolation:** every read filters by the caller's organization; a route about one object (session, team, run, collection, play) checks its owner first. An object of another organization answers **404**, exactly like one that does not exist, and is recorded as `access.other_organization`.
- **Live WebSocket:** the same checks before the upgrade (401 / 404). A live subscription is bound to the sign-in or token that opened it (audit #269): signing out, disabling the account, resetting or changing its password, or revoking the token closes it (code 4401) at once, and nothing queued for it is delivered after the change commits (its updates are held while the change runs and its access is re-checked). It closes by itself when the sign-in's lifetime or idle limit, or the token's expiry, passes; the connection never extends the idle limit. Changes made outside the API (the admin command line) are caught by a re-check every 60 s. Other viewers are unaffected.
- **Cross-site requests (CSRF):** a cookie-authenticated change, or WebSocket upgrade, is refused (403 `origin_not_allowed`, audited) when the browser's `Origin` is neither the site itself nor one of `WEB_ORIGIN`. OWASP recommends verifying the Origin against the target origin, with SameSite as defence in depth [S58]. Tokens and device credentials are not sent by browsers automatically, so they are not subject to it. No state change is reachable by GET.
- **Telemetry:** needs the device credential of the batch's own session and device (403 `credential_not_for_this_device` otherwise; 409 once the session has ended). Tracking therefore ends, at the server, when the session ends.
- **Same origin in the web app:** the browser talks only to the web server, which forwards `/v1/*` (including the WebSocket) to the API, so the cookie is first-party. The web app's server-side actions forward the person's own cookie; the old loopback-only restriction and shared development token (D-019, D-020) are gone.

## 6. Access audit

Recorded with time, organization, actor (account, token or device), action, outcome (`ok`, `denied`, `failed`), target and a short detail. **Never** a password, token, credential or cookie value (tested).

**A change and its event commit together (audit #87).** For account creation, changes, password changes and resets, sign-out, API tokens (create, revoke), device registration and credentials, session creation and end, playbook and play-rep deletions, team and season deletions, and the command-line tool, the change and its `ok` event are written in one database transaction (`apps/server/src/db.ts`): if the event cannot be written, the change is rolled back and the API answers 500, so a retry does it once and records it once. Repeating a revocation or an end changes nothing and records nothing. Failed and refused attempts are recorded separately, without secrets. Since P08-R01 (batch server-02) the same holds for every other recorded change: team and season create and update, roster add, edit, removal and synthetic fill, athlete deletion, attendance, participants, notes and substitutions; venue and field create, update, delete and calibration; enrollment codes, approvals, denials, cancellations, claims, collections, device removal, and consent record and withdrawal. Tested by making the audit write fail (`apps/server/test/security.test.ts`, `teams.test.ts`, `fields.test.ts`, `enrollment.test.ts`).

Actions: `auth.setup`, `auth.signin`, `auth.signout`, `account.create`, `account.update`, `account.password_change`, `account.password_reset`, `token.create`, `token.revoke`, `device.authorize`, `session.create`, `session.end`, `session.export`, `session.export_end`, `athlete.history_read`, `playbook.collection_delete`, `playbook.play_delete`, `play_rep.delete`, `access.denied`, `access.other_organization`.

**What read and export events establish (audit #94).** `session.export` (`ok`) records that an export was authorized and its stream started, with a random `exportId`, the format and the synthetic flag. `session.export_end`, with the same `exportId`, records how it ended: `ok` once the server handed the last byte to the connection, `failed` with `reason: "interrupted"` (the download stopped) or `"error"` (the read failed). Neither proves the file arrived intact or that anyone opened it. `athlete.history_read` is written after the history is computed: `ok` means the server produced the response, not that a person viewed it; `failed` (`reason: "error"`) means computing it failed. Other reads of athlete data (session pages, metrics, replay, the live view, team reports) are **not** audited individually; the only audited reads are the ones listed here and in the additions below (`season.read`, `sheet.read`).

Added in P07-M02 (teams and rosters, `docs/teams.md` §4): `team.create`, `team.update`, `team.delete`, `season.create`, `season.update`, `season.delete`, `season.read`, `roster.add`, `roster.update`, `roster.remove`, `roster.synthetic_fill`, `athlete.delete`, `sheet.read`, `attendance.record`, `note.create`, `note.delete`, `substitution.create`, `substitution.delete`. They hold ids, never athletes' names, school identifiers or note text.

Added in P07-M03 (venues and fields, `docs/fields.md` §6): `venue.create`, `venue.update`, `venue.delete`, `field.create`, `field.update`, `field.delete`, `field.calibrate` (method, number of points and fit quality; never coordinates).

Added in P07-M04 (enrollment, `docs/enrollment.md`): `enroll.invite`, `enroll.session_code`, `enroll.revoke`, `enroll.attempt` (failed code attempts, counted for the rate limit), `enroll.claim`, `enroll.request`, `enroll.approve`, `enroll.deny`, `enroll.collect`, `device.revoke`, `consent.record`, `consent.withdraw`. They hold ids and outcomes, never codes, polling tokens, credentials or names (tested).

Administrators read it under **Administration → Access audit** (filter by kind, 50 at a time).

## 7. Threats considered

| Threat | Mitigation | Test |
|---|---|---|
| Guessing passwords online | 15-character minimum, lockout per username | `security.test.ts` lockout |
| Stolen database | scrypt hashes; only digests of cookies, tokens and credentials | storage format checked; no secret in audit |
| One organization reading another's data | Owner checks, org-filtered lists, 404 not 403 | isolation matrix in `security.test.ts` (audit #90): every registered method and path has a case (a new route without one fails CI); record routes are swept with valid requests, HEAD included, and must answer 404 with no table changed, with a positive control for the owner; every list route; body- and query-linked references to another organization's records; public, device, identity and live routes name the test that covers them |
| A forgotten route without a check | Startup refuses an undeclared route; inventory test | route inventory |
| CSRF from another website | Origin check on cookie changes and upgrades; SameSite=Lax | CSRF tests |
| A viewer changing data | Role checked on every change; the web app hides change controls from viewers | role tests; e2e `accounts.spec.ts` |
| A device sending as another, or after the session | Per-device, per-session credentials; ended session refuses | device-credential tests |
| A device joining as someone else, guessed codes, codes in logs (P07-M04) | Bound single-use invitations, coach-approved session codes with matching numbers, install-wide rate limit, codes in URL fragments, expiring and revocable device credentials (`enrollment.md` §6) | `enrollment.test.ts` |
| A leaked API token | Shown once, expires, revocable, audited, capped at the creator's role | token tests |
| Username discovery by timing | Dummy hash for unknown names; one error text | — (not measured) |

## 8. Limitations (known, not yet addressed)

- **No breached-password check.** The blocklist is a short built-in list plus context words, not a breach corpus as NIST requires [S55]. An offline corpus (no network call, consistent with "never phone home") is a follow-up.
- **No multi-factor authentication** and no passkeys: sign-in is AAL1 only.
- **Lockout can be abused** to keep a known username locked out for 15 minutes at a time; there is no per-address limit, because addresses are not recorded.
- **No IP address or user agent in the audit** (data minimization); investigations have less to go on.
- **No audit retention, export or deletion controls yet**, and no retention or deletion controls for athlete data (ROADMAP P10-M04). Consent records exist since P07-M04 (`enrollment.md` §3).
- **No account recovery by email** (there is no email). A forgotten administrator password needs another administrator or the server's `pnpm admin reset-password`.
- **One install, many organizations, one database:** isolation is in the application, not in PostgreSQL row-level security.
- **Not independently reviewed.** No penetration test, no external audit, no legal review.
- **HTTPS is the operator's job.** The cookie is `Secure` only behind HTTPS; the bundled Caddy profile is for local testing (D-020).

## 9. Sources (checked 2026-12-12)

| # | Source | URL |
|---|---|---|
| S55 | NIST SP 800-63B-4, Digital Identity Guidelines: Authentication and Authenticator Management (Aug 2025): §2 reauthentication, §3.1.1 passwords | https://pages.nist.gov/800-63-4/sp800-63b.html |
| S56 | OWASP Password Storage Cheat Sheet (scrypt N=2^17, r=8, p=1) | https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html |
| S57 | OWASP Session Management Cheat Sheet (≥ 64 bits of entropy; Secure, HttpOnly, SameSite) | https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html |
| S58 | OWASP Cross-Site Request Forgery Prevention Cheat Sheet (verify Origin; SameSite as defence in depth) | https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html |
