# Secure enrollment of devices (P07-M04)

Status: **implemented in P07-M04, approved by the owner 2026-12-13** ([D-044](../DECISIONS.md#d-044--p07-m04-secure-enrollment-invitations-session-codes-consent-records-disclosures-expiring-credentials), [ROADMAP P07-M04](../ROADMAP.md#p07-m04--secure-enrollment)). Code: `apps/server/src/enrollment.ts` (API), `apps/server/migrations/011_enrollment.sql`, `packages/telemetry/src/enrollment.ts` (shapes, code alphabet, tracking disclosure), screens `/sessions/:id/enroll` (coach or administrator, like its API routes in [`telemetry-schema.md`](telemetry-schema.md) §6k; viewers are refused and the live view shows them no link to it) and `/enroll` (the person's device), see `design/enrollment.md`. Tests: `apps/server/test/enrollment.test.ts`, `apps/server/test/security.test.ts`, `apps/web/src/lib/enrollment.test.ts`, `e2e/tests/enroll.spec.ts`, `e2e/tests/a11y.spec.ts`.

## 1. What it does

Before P07-M04 a device got its credential only when a signed-in coach registered it (the phantom simulator with a coach token, or the developer's own phone signed in as a coach on `/publish`). Now a person's device can join a session **without an account**, with a code from the coach:

| | Invitation | Session code |
|---|---|---|
| For | one person: a roster athlete (a season's practice or game) or a named participant (a session without a season) | anyone the coach approves |
| Shown as | QR code + 8-character code (`K7MP-Q2XH`) | 6-character code (`K7M-Q2X`), e.g. on a screen |
| Uses | one | many, until it expires |
| Joins | at once, after the person confirms it is them | wait for the coach, who approves when the 4-digit number on the person's screen matches the one on theirs |
| Lifetime | 5, 15 (default) or 60 minutes | 5, 15 or 60 minutes; a waiting join expires after 10 minutes; an approved join must be collected by the device within 10 minutes |

On the device (`/enroll`), before anything is shared, the person sees the **organization, session, team and who the code is for**, and the **tracking disclosure** (§4). They confirm their identity (invitation: "I am …"; session code: choose their name, or give it in a session without a roster) and that they have read and agree to the disclosure. In an adult developer test they also confirm they are an adult testing on themselves. Only then is the device registered and given its **credential**.

The coach's screen lists every device in the session with **how it joined** (coach, invitation, approved session code and by whom), the device's own coarse description ("iPhone · Safari"), the disclosure version and time the person acknowledged, and its **permission**: sending allowed (until when), upload only (after the session ended, until when), expired, removed, or none.

**Approved, waiting for the device (P08-R01, audit #152).** Approving a session-code join registers the device and keeps its place; the device collects its credential on its next poll. The coach sees such joins as "Approved, waiting for the device" with the time left, and can **cancel** them (also a join still waiting for a decision). A join that is not collected within 10 minutes, or whose session ends first, expires; one whose athlete lost consent or their roster place is cancelled when the device polls. Either way the place kept for it is released (no credential was ever issued, so no data exists), so an abandoned join never blocks the athlete joining again. The credential is issued once.

## 2. Device credentials

- One credential per device per session (`kd_…`, 32 random bytes; only its SHA-256 is stored), as since P07-M01.
- **New: it expires** after `KINETICS_DEVICE_CREDENTIAL_HOURS` (default 12, 1–24), and **never after the athlete's consent ends** (P08-R01, audit #151): at 24:00 UTC of the consent's last day; open-ended consent leaves the configured lifetime. A new credential for a device (reissue) needs current consent (422 `consent_missing`); renewing consent does not extend a credential already issued: the coach issues a new one. A participant's on-device consent bounds their device while it stands. It also stops when the coach **removes** the device, when the athlete's **consent is withdrawn**, or when a new credential is issued for the device.
- **After the session ends** (audit #268) a credential that has neither expired nor been removed lets the device upload only what it measured before the end (`telemetry-schema.md`, late uploads); the coach's screen shows it as "upload only" with its expiry, and the coach can still remove the device, or withdraw consent, after the end.
- **Replacing a removed device** (P08-R01, audit #154). When a roster athlete's device was removed, or its permission expired, the athlete is offered again ("Invite replacement", and in session-code choices). The new device joins under the **same athlete id**, after current consent and a fresh confirmation on the device, so the earlier samples stay in the athlete's history. The old device keeps its row and samples, is marked replaced (`session_device.replaced_at`, migration 015) and never gets a permission again (409 `device_replaced`). Only one device per athlete and session is current. A device still allowed to send blocks a second invitation (409 `athlete_already_registered`). The audit of the claim or approval names the replaced device. Limitation: athlete history lists each device of a session as its own entry.
- A refused credential answers 401; the phone page stops recording and says why.
- The credential is returned once: in the answer to the claim (invitation) or to the first poll after approval (session code). It is kept in the page's memory only, never in browser storage (tested).
- **The device id is assigned by the server** (the roster's assigned device, or `dev_` + random). A device cannot choose to be another device.

## 3. Consent records

- A roster athlete's device is enrolled **only while a current consent record exists** for them: given on or before today, its last day not passed, not withdrawn and not replaced. **Dates are UTC calendar dates** (audit #151): "today" is the UTC date, and a record covers its last day until 24:00 UTC, whatever the server's or database's time zone. Invitations and session-code choices refuse athletes without one.
- **One open record per period** (audit #150). A record whose period overlaps an open (not withdrawn, not replaced) record of the athlete is refused (409 `consent_overlaps`, listing them) unless the coach deliberately **replaces** them (`supersede`): the old records are kept, marked as replaced by the new one. A **renewal** that starts the day after the current record's last day is not an overlap. Concurrent or duplicate submissions are serialized, so at most one is stored.
- A coach records it on the enrollment screen: who gave it (the athlete, or a parent or guardian), how (paper form, in person, electronic form; **synthetic** for synthetic athletes, the only kind that can exist until real student data is authorized), the date, an optional last day and a note. The form itself stays with the school: Kinetics records that consent exists, not the document.
- **States** (audit #162): each record is `current`, `scheduled` (its first day is still to come), `expired` (its last day has passed), `withdrawn` or `superseded`. The enrollment screen shows the current record, a scheduled one (e.g. a renewal) and, without either, the latest expired or withdrawn one, each in its own words; "None on record" means there is no record. Only a current record lets a device be enrolled. Recording says at once which state the new record is in. The coach can list every record of an athlete (coach only) and **withdraw a scheduled entry alone** (`{"scope": "scheduled_record"}`): it has not taken effect, backs no device permission, and no device stops; a current record cannot be withdrawn that way (409 `consent_not_scheduled`). Ending a device's permission (Remove) and withdrawing consent are separate actions.
- **Withdrawing** consent is **athlete-wide** (audit #150): every open record of theirs, renewals included, is withdrawn, so no other record silently takes over. It revokes that athlete's credentials in every session at once, including the upload-only permissions of ended sessions (#268, tested), and is audited.
- Every enrollment and consent change commits in one transaction with its audit event (P08-R01 #87).
- A **participant** in a session without a season (an adult developer test, or a synthetic session) gives consent **on the device**: recorded with `given_by = participant`, `method = on_device`, linked to the device's registration, and withdrawable like any other.
- Kinetics does not decide what consent the law requires (FERPA, COPPA, state law, a school's policy): that is the school's decision, and no compliance is claimed (`privacy-law.md`).

## 3a. Ending the session, busy sessions (P08-R01)

- **The end closes what is waiting** (audit #156). Once the session has ended no code is open: codes still open at the end are shown as expired at the end time, joins still waiting are expired, and a waiting phone is told `{"status": "expired", "reason": "session_ended"}` and stops asking. The coach's screen hides the code and the approval actions, and the empty live screen no longer invites devices. Lookups and claims are refused (409 `session_ended`) as before.
- **Active work first** (audit #160). The enrollment summary lists every open code and every pending or approved join apart from history, so no number of older entries can hide them, then the newest 50 historical codes and joins with their totals (`history`). Older entries: `GET /v1/sessions/:id/enrollment/history?list=codes|requests&after=<next>&limit=` (keyset on creation time and id, newest first; no repeats). The coach's screen refreshes every 3 s; with 250 historical codes and 250 joins one refresh was under 80 KB in the integration test.
- **One connection per transaction** (audit #164). Claims, approvals and collections read the session on their own transaction's connection; failed code attempts are recorded after the transaction (they still count). Verified with a one-connection pool.

## 4. Tracking disclosure

The text (`TRACKING_DISCLOSURE` in `packages/telemetry/src/enrollment.ts`, version `2026-12-13`) says, on the device, before enrollment:

1. what is sent (location with accuracy; speed, heading and heart rate if the device measures them) and to whom (this organization's Kinetics server);
2. that tracking happens only during this session, and every way it stops;
3. who can see it (the organization's coaches and staff), and that Kinetics shows no advertising, sells nothing and sends nothing to Cyclebyte;
4. that the organization decides retention, and the person can ask to see, export or delete it;
5. that Kinetics is not a medical device and does not diagnose or predict injuries.

A claim must name the current version (409 `disclosure_changed` otherwise), and the version and the time the person acknowledged it are stored with the device's registration. In a synthetic session the page also says it will not send the device's location.

## 5. Codes

- Alphabet `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (31 characters, no 0/O, 1/I/L), drawn with rejection sampling from `crypto.randomBytes` (no modulo bias; tested for uniformity). Case, spaces and dashes are ignored when typed.
- Only SHA-256 digests of codes and polling tokens (`kr_…`) are stored. A code is shown to the coach once; leaving the page loses it (make another).
- **The QR code holds `https://<server>/enroll#<code>`.** The code is in the fragment, which browsers do not send to the server, so it never reaches server or proxy logs; the page removes it from the address and history at once, and sets `Referrer-Policy: no-referrer` (meta). The QR code is drawn locally (`qrcode` package, MIT) as SVG: no third-party service.
- **Brute force.** Failed code attempts (unknown or malformed codes, on lookup or claim) are counted across the whole install; after 60 within 10 minutes every code is refused (429, `Retry-After`) for the rest of the window. That is at most 8,640 guesses a day:
  - invitation codes: 31⁸ ≈ 8.5 × 10¹¹ (39.6 bits). With 100 open invitations, the chance of hitting any in a day is at most 8,640 × 100 / 8.5 × 10¹¹ ≈ 1 × 10⁻⁶; each expires within an hour and works once;
  - session codes: 31⁶ ≈ 8.9 × 10⁸ (29.7 bits): ≈ 1 × 10⁻³ a day with 100 open, and a hit only creates a join that the coach must approve in person.
  - RFC 8628 (OAuth device flow) uses the same reasoning for its short user codes: rate-limit the endpoint according to the code's entropy [E1].

## 6. Threats considered

| Threat | Mitigation | Test |
|---|---|---|
| Someone else's device joining as an athlete (code seen over a shoulder, photographed QR) | Invitations are bound to one person, single-use and short-lived; if someone else used it, the athlete is told "already used" and the coach sees the device and its description, removes it (its credential stops) and invites again. Session-code joins need the coach's approval with a matching number shown on the device in front of them. | `enrollment.test.ts`, `enroll.spec.ts` |
| Guessing codes | Rate limit across the install (§5); digests only | rate-limit test |
| A device sending as another device | Server-assigned device ids; per-device credentials; telemetry checks session and device (since P07-M01) | `security.test.ts` |
| Tracking after the session or after consent ends | After the end, only readings measured before it are accepted; credentials stop at removal, withdrawal, expiry and the end of consent (24:00 UTC of its last day) | credential and consent-bound tests |
| Codes leaking through logs, referrers or history | Code in the URL fragment; removed from the address; no-referrer; nothing secret in the audit | audit test |
| A fake code page (phishing) or a code from another organization ("QRLJacking" in reverse [E2], [E3]) | The device shows the organization and session before anything is shared and tells the person to stop if they do not recognise them. A device credential can only send telemetry to one session and ask whether that session is still running (`GET /v1/device/session`, P08-R01); it cannot read anything else. | — |
| Another organization approving, revoking or reading enrollments | Owner checks on every route; 404 not 403 | cross-organization sweep in `security.test.ts` |

## 7. API

`telemetry-schema.md` §6k lists every route and answer.

## 8. Limitations

- **Not a hardware-backed identity.** A credential is a bearer secret in the page's memory; a person who copies it from their own browser's developer tools could send from another device. Binding credentials to a device key (Secure Enclave / App Attest on iOS, WebAuthn in a browser) belongs with the native app (P08).
- **The rate limit is install-wide**, so someone trying many wrong codes can stop every code working for up to 10 minutes (a coach can still register devices directly). Addresses are not recorded (data minimization), so there is no per-address limit.
- **Identity confirmation is a person's statement plus the coach's eyes**, not proof: no student ID is checked.
- **Roster athletes are still synthetic only** (D-042): their consent records are synthetic, and a phone enrolled in a synthetic session sends nothing. Real tracking through enrollment is possible today only in an adult developer test. Real athletes need the owner's authorization of real student data.
- **The phone page needs HTTPS** for location (as `/publish`), and phones must be able to reach the server's address shown in the QR code.
- No email or SMS delivery of invitations (no email is collected; codes are shown in person).
- Not independently reviewed; no legal review of the disclosure text or consent model.

## 9. Sources (checked 2026-12-13)

| # | Source | URL |
|---|---|---|
| E1 | RFC 8628, OAuth 2.0 Device Authorization Grant: §5.1 "User Code Brute Forcing" ("it is recommended that the server rate-limit user code attempts"; an 8-character base-20 code has roughly 34.5 bits), §5.4 "Remote Phishing", §6.1 "User Code Recommendations" | https://www.rfc-editor.org/rfc/rfc8628 |
| E2 | OWASP, QRLJacking (QR-code login hijacking) | https://owasp.org/www-community/attacks/Qrljacking |
| E3 | Zhang et al., "Demystifying the (In)Security of QR Code-based Login in Real-world Deployments", USENIX Security 2025 (reusable or unbound QR ids in 43 % of 109 sites) | https://www.usenix.org/system/files/usenixsecurity25-zhang-xin.pdf |
| E4 | MDN, Referer header: privacy and security concerns (fragments are never sent; Referrer-Policy) | https://developer.mozilla.org/docs/Web/Security/Referer_header:_privacy_and_security_concerns |
| E5 | FTC, Children's Online Privacy Protection Rule amendments, Federal Register 2025-05904 (published 2025-04-22, effective 2025-06-23, most compliance by 2026-04-22). Context only; no compliance is claimed. | https://www.federalregister.gov/documents/2025/04/22/2025-05904/childrens-online-privacy-protection-rule |
| E6 | NIST SP 800-63B-4 (rate limiting of guessable secrets), as cited in `security.md` [S55] | https://pages.nist.gov/800-63-4/sp800-63b.html |

E1's §5.1 and §5.4 were read on this date; §6.1 was not read in full (the page was fetched truncated).
