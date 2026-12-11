# NEXT — Current State

_Last updated: 2026-12-11_

## Owner approval pending: **NO** — P03-M03 (synthetic physiology) is authorized and in progress
P03-M02 was approved by the owner on 2026-12-11.

## Milestones
- **INIT, P00-M01, P01-M01–M04, P02-M01–M03, P03-M01, P03-M02:** approved and completed (owner, 2026-12-11).
  - For P01-M04 the owner deferred the physical iPhone test; it has **not** been done.
  - P02-M03 (D-023, `docs/design/live-session.md`) is the design approval that production UI (P04) builds on.
- **Direction D design** (D-013, D-014): approved. **Product name:** Kinetics by Cyclebyte (D-015). **Docker-first rule** (D-017).
- **Coming-soon public page** (D-021): `website/`. The owner's Azure workflow is **not in the repository yet**.
- **P03-M03 — Synthetic physiology:** authorized by the owner on 2026-12-11. Status: **In progress**.

## Currently authorized milestone
- **P03-M03 — Synthetic physiology** (authorized 2026-12-11). Exact next task: synthetic HR model, provenance end to end, disclaimer, docs, tests.

## What P03-M02 produced (D-025, `docs/football-movement.md`)
- **Movement model** (`packages/simulator/src/football/world.ts`): point-mass athletes stepped every 0.05 s.
  - Acceleration follows the mono-exponential sprint model (Samozino et al. 2016).
  - Per-athlete top speed and F0 are drawn from position-group profiles (Hill et al. 2024), capped at 10.39 m/s.
  - Braking, turning, reaction delay and jog speed are stated assumptions.
  - Each scenario is simulated once, deterministically from the seed. Its motion feeds the P03-M01 device model, which sends it through the production ingestion API.
- **Football geometry and plays:**
  - NFHS field, hash marks, line and backfield rules, 40 s play clock;
  - four formations, a 4-3 front with Cover 1/2/3/4, and 11 routes.
- **Six scenarios:** warm-up lines, conditioning (gassers and 40-yard sprints), receiver routes on air, 7-on-7 passing, defensive coverage, and an 11-on-11 scrimmage. The scrimmage has 28 athletes, series and downs, substitutions and pursuit.
- **CLI:** `--scenario`, `--minutes`, `--list-scenarios`.
  - Athletes are labelled "Synthetic CB 1 (#1)" with their role.
  - A fixed squad refuses `--athletes`.
- **Docs:**
  - `docs/football-movement.md`: sources checked 2026-12-11, every assumption marked, measured results, limitations, figures and screenshots;
  - `docs/simulator.md`, README and the Compose comment were updated.
- **Screenshots:**
  - `docs/screenshots/p03-m02-live-*.webp`: the live view, fed through the real API by `lps-20hz` phantoms;
  - `p03-m02-play-*.webp` and `p03-m02-speed-timeline.webp`: diagrams drawn from the simulated ground truth.

## P03-M02 test results (2026-12-11, this cloud container)
- `pnpm lint`, `pnpm typecheck`: passed.
- `pnpm test`: 246 passed (field 17, telemetry 12, web 98, server 30, simulator 89). Simulator went from 45 to 89 tests. The 44 new tests check:
  - the sprint model against its formula;
  - per scenario: determinism, speed ≤ vmax ≤ 10.39 m/s, acceleration ≤ F0, deceleration ≤ dmax, staying on the field, and the activity mix;
  - 40-yard times; route speeds; Cover 1 distance at the throw; defenders closing on the ball;
  - the scrimmage's legal formations, offside, play clock, play and rest times, substitutions, and linemen slower than WR/CB/S.
- `pnpm test:e2e`: 17 passed (Chromium). Six new tests send each scenario through the real API and PostgreSQL. Every sample was accepted, the stored field x/y matches the motion, and every sample is stored as synthetic.
- **Extra checks:** seeds 2–13 of every scenario were checked against the field, speed, formation, offside and play-clock rules, with no violations.
  - Scrimmage, seed 1: 36 plays and 28 substitutions in 20 min; play 4.59 ± 0.96 s; rest 28.7 ± 3.2 s.
- **Docker Compose:** images were rebuilt (temporary Dockerfile copies add the sandbox proxy CA; the committed Dockerfiles are unchanged). postgres, server and web came up healthy.
  - `run --rm simulator --list-scenarios` listed the six scenarios.
  - `--scenario coverage --count 20 --seed 5`: 140 taken, 140 accepted. In PostgreSQL that gave 7 devices, all samples synthetic, a session named "Defensive coverage drill (synthetic)", and a top speed of 7.73 m/s.
  - `--scenario scrimmage --athletes 5`: refused with the reason, exit 2.

## Limitations (P03-M02)
- **Synthetic and unvalidated.** Parameters are college group means plus stated assumptions. The model has not been compared with tracking data of real players.
- **Collegiate profiles are used for high school players**, who are probably slower; no open high school data was found.
- **No contact physics.** Blocks and tackles are proximity only. Athletes have no body orientation, and the ball has no flight physics.
- **Simplified football.** Alignments, route depths and coverage landmarks are illustrative; no reputable public source with exact values was found. There is no play-calling logic.
- **Timing:** simulated plays are shorter and less varied than observed (4.6 ± 1.0 s against 5.6 ± 2.0 s); rest varies less.
- **No fatigue.** Heart rate is still the P03-M01 test signal; physiology is P03-M03.
- **Live view lag:** in the screenshots, the live view appeared about 2 s behind the expected event times. This was not investigated.

## Recommended next milestone (only after owner approval)
**P03-M03 — Synthetic physiology:** illustrative heart rate and recovery that respond to the P03-M02 activity, clearly labelled synthetic and unvalidated end to end.

## Record: P03-M01 (approved 2026-12-11, D-024)
- Deterministic `PhantomDevice` (`docs/simulator.md`): configurable capabilities; 0.1–20 Hz; batching; noise and GNSS drift; clock offset and drift; battery; latency and jitter; loss; outages; missing measurements as `null`.
- Five illustrative profiles. The runner uses the production ingestion API.
- Tests at the time: `pnpm test` 202 passed; `pnpm test:e2e` 11 passed; Docker Compose checks passed.

## Record: P02-M03 (approved 2026-12-11, D-023)
- Refined A + B live-session preview at `/concepts/<sessionId>/live`; specification `docs/design/live-session.md`; self-hosted Inter and IBM Plex Mono; screenshots `docs/screenshots/p02-m03-live-*.webp`.
- Tests at the time: lint and typecheck passed; `pnpm test` 176 passed; `pnpm test:e2e` 8 passed; Docker Compose stack healthy with 0 requests leaving localhost.
- Known limits carried forward: Chromium emulation only (no Safari, real iPad or sunlight test); no coach has seen it; roster rows of about 33 px; markers can overlap when athletes stand together; rendering performance not measured.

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
- None for P03-M02.

## Deferred
- The physical iPhone test (`docs/iphone-testing.md`), whenever the owner is ready.
