# NEXT — Current State

_Last updated: 2026-12-11_

## Owner approval pending: **YES** (P02-M01)
Do not begin any new milestone. Wait for the owner to approve P02-M01 (or ask for revisions) and authorize the next milestone.

## Milestones
- **INIT, P00-M01, P01-M01–M04:** approved and completed (owner, 2026-12-11). For P01-M04 the owner deferred the physical iPhone test ("hold off on that"); it has **not** been done.
- **Direction D design** (D-013, D-014): approved by the owner on 2026-12-11. The design guide is `docs/design/README.md`.
- **Product name:** Kinetics by Cyclebyte (D-015). **Docker-first rule** (D-017).
- **Coming-soon public page** (D-021): `website/`, a static page for the owner's Azure deployment (owner request, 2026-12-11). The owner's Azure workflow is **not in the repository yet**; once it is pushed, point it at `website/` (see `website/README.md`).
- **P02-M01 — Visual research:** authorized by the owner on 2026-12-11. Status: **Awaiting owner approval**.

## Currently authorized milestone
- None. P02-M01 is awaiting approval. **P02-M02 is NOT authorized.**

## What P02-M01 produced
- `docs/design/research.md`: 11 reference areas (athlete-monitoring products, NFL Next Gen Stats, F1 timing, aviation alerting, Hudl Sportscode, tactical boards, GIS, scientific colour, Carbon/Grafana, Apple HIG, outdoor readability and WCAG), each with patterns worth learning, what not to copy and dated sources with evidence labels; a lessons table; three directions for P02-M02 (coaching instrument, tactical board, session lab) with Direction D as the baseline.
- Verification: all 51 linked URLs were requested on 2026-12-11; 44 answered 200, 6 refuse automated requests (403) and 1 timed out. Those 7 came from search results and were not opened.
- Limitations: paid products (Catapult, STATSports, Hudl, VALD) were studied from documentation and reviews, not used hands-on; FAA standards cited from their contents, not read in full; WCAG 2.3.3 wording not verified; nothing validated with coaches.

## Recommended next task (only after owner approval)
**P02-M02 — Three functional design concepts:** build the three directions in `docs/design/research.md` §3 as working previews on the live pipeline (desktop and iPad, light/dark/outdoor), with screenshots and strengths/weaknesses, compared against Direction D.

## Record: what P01-M04 added (D-020)
- **Phone publisher page `/publish`** (mobile-first, foreground only):
  - checks for a secure (HTTPS) page and the Geolocation API, and explains how to fix a denied permission on iPhone;
  - token entry (optionally remembered on that phone);
  - "New test session": name, field origin from the phone's current fix (shown with its accuracy), field bearing, and a required adult-developer consent box; or "Join session" by id (real, open sessions only);
  - registers the phone as a device (marker "D"; capabilities position/speed/heading yes, heart rate/battery no), with a stable per-browser device id and a per-session sequence counter that survives reloads;
  - Start / Stop; sends a batch every second through the production ingestion API; queues and resends after network failures; stops on an ended session or a rejected token;
  - shows fix accuracy and age, speed and heading or "— not provided", connection state, taken/sent/queued/rejected counts, and whether the screen is kept awake (Wake Lock);
  - reports how long the page was in the background (no tracking happens then);
  - "End the session on the server".
- **Developer test sessions:** sessions have a `purpose` (`synthetic_demo` / `developer_test`, migration 003). A real session requires `developer_test` plus `adultDeveloperConsent: true`, checked by the API and by a database constraint. The session list, live view and replay label them **DEVELOPER TEST · REAL LOCATION**.
- **Publish gateway `/api/publish/*`:** forwards only the publisher's 5 API routes, only with the correct token (constant-time compare), max 1 MB. Everything else is 404 and never reaches the API.
- **Coach controls are loopback-only:** starting and ending sessions from the web app is refused unless the page is opened on the computer running Kinetics (http://localhost).
- **Geo → field transform** now uses WGS84 radii; checked against GeographicLib at five latitudes (< 5 cm; the old spherical version was off by up to 0.62 m).
- **Optional HTTPS** (`docker compose --profile https up`): Caddy with a local certificate authority, on `KINETICS_HTTPS_HOST:8443`. It is the only port published beyond 127.0.0.1, and only with that profile.
- **`docs/iphone-testing.md`:** exact steps for the owner's physical test (certificate install, Safari permission, outdoor walk, failure checks, what to report), plus the tunnel alternative (needs approval).

## Record: P01-M04 test results (2026-12-11, this cloud container)
- **`pnpm lint`:** passed.
- **`pnpm typecheck`:** passed (all 6 projects).
- **`pnpm test`:** 99 tests passed, against a real local PostgreSQL 16.
  - field: 17 (+10: GeographicLib comparisons at 5 latitudes, both directions)
  - telemetry: 12
  - web: 21 (+12: sample conversion with null speed/heading, send-failure handling, queue, gateway allowlist, loopback check)
  - simulator: 19
  - server: 30 (+1: real sessions only as consented developer tests)
- **`pnpm test:e2e`:** 7 passed, including two new tests. **Desktop Chromium with emulated geolocation, not Safari or an iPhone.**
  - Publisher: consent is required; a session is created at the emulated origin with bearing 30°; the phone walks 3 known field points; 4 samples are sent; the stored samples are real (`synthetic: false`), geographic, speed and heading `null`, accuracy kept, and x/y within 1 cm of the intended field points; ending from the phone works; the list and replay show the developer-test label.
  - Gateway: non-allowlisted routes give 404, a missing or wrong token gives 401, and a real session without consent gives 400.
- **Docker Compose** (images built with the sandbox proxy CA injected through temporary Dockerfile copies; the committed Dockerfiles are unchanged): `up --wait` with the `https` profile, all four services healthy.
  - Through Caddy, with Caddy's exported root certificate: `/publish` 200; creating a developer session through the gateway 201; a non-allowlisted route 404; without the certificate the connection is refused (untrusted).
  - With `KINETICS_HTTPS_HOST` set to an IP address: the certificate is issued for that IP and verifies even without SNI (as iOS connects to IP addresses).
  - Playwright (Chromium, iPhone 15 emulation, emulated location) over that HTTPS address: the page is a secure context; 8 fixes taken and sent; starting a session from the home page over the LAN address is refused with the loopback message; the replay on localhost shows the "D" marker on the field.
  - `docker compose run --rm simulator --count 3`: 66 taken, 66 accepted (unchanged).
  - Screenshots: `docs/screenshots/p01-m04-publisher-setup.png`, `p01-m04-publisher-recording.png` (iPhone 15 emulation), `p01-m04-replay-developer-test.png` (iPad landscape).
- **Fixed during testing:** the page read `Date.now()` during prerender (Next.js build error); an e2e locator also matched Next's route announcer.
- **Not done: any test on a physical iPhone or in Safari.** Nothing here shows that iOS Safari grants location, what accuracy it reports, or whether it provides speed and heading.

## Limitations (P01-M04)
- **Physical device test outstanding** (owner, `docs/iphone-testing.md`).
- **Foreground only.** Safari stops location updates when the page is hidden or the phone is locked; the page reports the gap. Wake Lock needs iOS 16.4 or later (from documentation, not tested here).
- **Browser location is consumer-grade.** Accuracy, update rate and speed/heading availability depend on the phone and the sky view.
- **Field calibration is rough:** one phone fix for the origin and a typed bearing. Positions outside the calibrated field are stored but are not drawn on the field (there is no off-field indicator yet). Proper calibration is P07-M03.
- **Development token** is shared and typed into the phone; it may be remembered in that browser's storage. Per-device credentials come in P07.
- **The `https` profile exposes the web pages on the local network.** The read pages have no login (P07). Anyone on the network can open them, but their data requests go to `localhost:4000`, so they show no data off the host computer. Use a trusted network only.
- **The queue is in memory:** closing the page loses unsent samples (they are counted on screen before that).
- **Live and replay views on the phone** do not work over the LAN address (they call the API on localhost); watch on the computer.

## Outstanding issues (carried over)
- Coaching workflow needs are inferred, not validated with coaches.
- No open-source licence chosen (P12-M04).
- P11-M01 naming research has not been done for "Kinetics".
- After PR #1 merges, remove the temporary session-branch trigger from `.github/workflows/wiki.yml`.

## Blockers
- None for P02-M01.

## Deferred
- The physical iPhone test (`docs/iphone-testing.md`), whenever the owner is ready.
