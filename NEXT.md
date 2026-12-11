# NEXT — Current State

_Last updated: 2026-12-11_

## Owner approval pending: **YES** (P02-M03 — refined design)
Do not begin any new milestone. Wait for the owner to approve the refined live-session design (or ask for revisions). Approval of P02-M03 is the design approval that allows production UI work (P04) to start once its milestone is authorized.

## Milestones
- **INIT, P00-M01, P01-M01–M04, P02-M01, P02-M02:** approved and completed (owner, 2026-12-11). For P01-M04 the owner deferred the physical iPhone test; it has **not** been done. In P02-M02 the owner selected **A + B**.
- **Direction D design** (D-013, D-014): approved. Guide: `docs/design/README.md`.
- **Product name:** Kinetics by Cyclebyte (D-015). **Docker-first rule** (D-017).
- **Coming-soon public page** (D-021): `website/`. The owner's Azure workflow is **not in the repository yet**.
- **P02-M03 — Design refinement:** authorized by the owner on 2026-12-11. Status: **Awaiting owner approval**.

## Currently authorized milestone
- None. P02-M03 is awaiting approval.

## What P02-M03 produced (D-023)
- **Refined live-session preview** at `/concepts/<sessionId>/live` (the default for `/concepts/<sessionId>` and the "Design preview" link on in-progress sessions). It combines A's attention strip, roster tower and detail with B's rich field and large markers.
- **Field:** selected-athlete plate and real-radius accuracy ring; attention tags; labels placed without overlapping markers, other labels or yard numbers (hidden ones are counted); edge chip for athletes not drawn; trails off by default, fading with age.
- **Interaction:** selection from field, roster or attention chip; ↑/↓ in the roster, Escape to clear; field controls under the field.
- **Specification:** `docs/design/live-session.md` covers layout and breakpoints, typography, colour tokens with measured contrast, field rules, navigation, charts, the detail card, motion, accessibility, five differences from Direction D that need approval (§10) and limitations.
- **Fonts:** Inter and IBM Plex Mono are now actually loaded, self-hosted from Fontsource packages (OFL-1.1).
- **Screenshots:** `docs/screenshots/p02-m03-live-*.webp` (iPad light, outdoor and dark; iPad with trails; desktop; Chromebook; iPad portrait).

## P02-M03 test results (2026-12-11, this cloud container)
- `pnpm lint`, `pnpm typecheck`: passed.
- `pnpm test`: 176 passed. Web went from 27 to 98:
  - +11 for label placement, received rate and trail segments;
  - +60 contrast checks read from the stylesheet (3 themes × 20 pairs).
- `pnpm test:e2e`: 8 passed (Chromium). The concepts test now drives the refined preview first: redirect to `/live`, 3 markers and rows, roster click opens the detail and the plate, ↓ moves to #2, Escape clears, trails start off and appear when switched on, a marker click selects #3. Then it continues through concepts A–C as before.
- Screenshot run (22 faulted phantoms): every view drew 22 markers with 0 console or page errors. Measured field share of width: 68% on iPad landscape, 69% on the Chromebook, 71% on desktop.
- Docker Compose (images rebuilt; temporary Dockerfile copies add the sandbox proxy CA; committed Dockerfiles unchanged): postgres, server and web came up healthy, and the simulator ran a 22-phantom session.
  - In Chromium the preview drew 22 markers and the selected plate.
  - `document.fonts` showed Inter Variable and IBM Plex Mono 400/600/700 loaded.
  - **0 requests left localhost.**

## Limitations (P02-M03)
- **Devices and conditions:** emulated in Chromium only; no Safari, no real iPad, no sunlight test.
- **Validation:** no coach has seen it.
- **Data:** synthetic data only, and history starts when the page opens.
- **Chromebook (1366 × 768):** the page scrolls by about 70 px.
- **Overlapping athletes:** markers can still overlap when athletes stand together; only labels are kept apart.
- **Touch:** roster rows are about 33 px tall, below the 44 pt guideline. This is a listed difference that needs approval.
- **Not designed yet:** offense/defense markers, drill zoom, the mini-map, line of scrimmage and target lines (they need roster roles and drill set-up).
- **Performance:** rendering is not measured.

## Recommended next task (only after owner approval)
After approval, record the approved design in DECISIONS.md (D-023 → Accepted) and fold `live-session.md` into the design guide. The next milestone in order is **P03-M01 — Deterministic phantom devices**. P04-M01, the production live experience, depends on P02-M03 approval and P03.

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
- None for P02-M03.

## Deferred
- The physical iPhone test (`docs/iphone-testing.md`), whenever the owner is ready.
