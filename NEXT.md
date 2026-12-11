# NEXT — Current State

_Last updated: 2026-12-11_

## Owner approval pending: **NO** — P03-M04 (Simulation Lab) is authorized and in progress.

## Milestones
- **INIT, P00-M01, P01-M01–M04, P02-M01–M03, P03-M01–M03:** approved and completed (owner, 2026-12-11).
  - For P01-M04 the owner deferred the physical iPhone test; it has **not** been done.
  - P02-M03 (D-023, `docs/design/live-session.md`) is the design approval that production UI (P04) builds on.
- **Direction D design** (D-013, D-014): approved. **Product name:** Kinetics by Cyclebyte (D-015). **Docker-first rule** (D-017).
- **Coming-soon public page** (D-021): `website/`. The owner's Azure workflow is **not in the repository yet**.
- **P03-M04 — Simulation Lab:** authorized by the owner on 2026-12-11 ("approved, go ahead with P03-M04"). Status: **In progress**.

## Currently authorized milestone
- **P03-M04 — Simulation Lab.** Next task: SimClock and virtual teams in `packages/simulator`, then the server lab module (migration 004, runs, export), then `/lab` in the web app.

## Record: P03-M03 (approved 2026-12-11, D-026)

### What P03-M03 produced (D-026, `docs/physiology.md`)
- **Synthetic individuals** (`packages/simulator/src/physiology/`): each athlete gets its own maximal and resting HR, VO2max (linemen lower), HR on/off time constants, a slow component, critical speed and D′. Each is drawn from a cited group mean ± SD, within ±1.5 SD.
- **Heart rate responds to activity:**
  - movement → oxygen demand (ACSM equations, plus the cost of accelerating by the equivalent-slope method);
  - → target HR (%HRR = %VO2R);
  - → first-order rise (moderate and heavy time constants) and recovery, plus a slow component during heavy work.
  - It is used for football scenarios and for generic phantoms alike.
- **Gradual changes in physical output:** a D′ balance on critical speed lowers top speed during hard running and recovers with rest, feeding back into the movement model. The loss factor is calibrated to a published repeated-sprint decrement.
- **Provenance end to end:**
  - samples carry `source.hr = "synthetic.hr-model/1"`;
  - the API returns `hrSource` on stored and live samples;
  - `hrProvenance()` is in `@kinetics/telemetry`.
- **Visible labelling:**
  - a "sim" tag on every simulated value (live view, replay, design previews);
  - a SIMULATED HEART RATE notice: "simulated by a model, not measured … illustrative and unvalidated: never use it for medical, clinical or safety decisions";
  - the CLI prints the same.
- **Docs:**
  - `docs/physiology.md` (sources checked 2026-12-11, assumptions, results against sources, limitations, figures, screenshots);
  - the telemetry schema, simulator, football and live-session design docs were updated.

## P03-M03 test results (2026-12-11, this cloud container)
- `pnpm lint`, `pnpm typecheck`: passed.
- `pnpm test`: 263 passed (field 17, telemetry 13, web 98, server 31, simulator 104). The new tests:
  - **15 physiology tests:**
    - ACSM values and the acceleration cost;
    - resting HR when still; the steady state at %HRR = %VO2R with the right time constant;
    - heavy-work slow component; HR never above HRmax; recovery;
    - individual ranges; D′ use and recovery;
    - an 8 × 40 m decrement of 4.70%, within 4.66 ± 2.09% (Glaister 2009);
    - in conditioning: HR within each athlete's limits and deterministic; HR rises in 100% of sprints, against a > 95% threshold; median 60 s recovery within the published range; output falls and recovers;
    - in the scrimmage: players on the field have a higher HR than substitutes.
  - Provenance tests in telemetry (1) and server (1: database, trajectory, snapshot, live update).
  - Football tests were adjusted for fatigue: 40-yard times and build-up speeds are checked at the fatigued top speed.
- `pnpm test:e2e`: 18 passed. The new test sends a conditioning drill through the real API; it checks that every heart rate is stored as `synthetic.hr-model/1`, equals the model, and rises with the gassers, and that the notice and the "sim" tag show on the live view, the replay and the refined preview.
- **Docker Compose:** images rebuilt (temporary Dockerfile copies with the sandbox proxy CA; the committed Dockerfiles are unchanged), and the stack came up healthy.
  - `--scenario conditioning --profile watch-gnss-hr --count 40`: 880 sent, 880 accepted.
  - In PostgreSQL: 853 heart rates (the rest `null`, as the profile drops 3%), 54–153 bpm, all from `synthetic.hr-model/1`, all synthetic. The API returned `hrSource`.
  - The live view and replay served by the container showed the notice.

## Limitations (P03-M03)
- **Synthetic and unvalidated.** Parameters mix adolescent, adult, soccer, rugby and general-population group data; none is high school football data except VO2peak. It has not been compared with real recordings.
- **Only running drives the heart.** In-play scrimmage HR averages 119 bpm, against 157 ± 12 in the one football study found (college, in heat). Contact work, equipment, heat and arousal are not modelled, and no correction factor was invented.
- **Recovery is somewhat fast:** the median 60 s drop is 54 bpm, against 41–46 ± 12 in adults after repeated sprints.
- **Resting HR is from the general population.** There is no heart-rate sensor error model, and no training or day-to-day change.
- **The fatigue loss factor is calibrated, not measured.** Critical speed and D′ come from elite rugby players (abstract only).
- Not for medical, clinical or safety use; no injury or health claims.

## Recommended next milestone (only after owner approval)
**P03-M04 — Simulation Lab:** create virtual teams, configure devices and scenarios, start, pause and stop, change speed and sampling, inject failures, adjust athlete characteristics, export, and reproduce seeded sessions from the web app.

## Record: P03-M02 (approved 2026-12-11, D-025)
- Six synthetic football scenarios (warm-up, conditioning, routes, 7-on-7, coverage, 11-on-11) on a sourced sprint model, run through the production API; `docs/football-movement.md`.
- Tests at the time: `pnpm test` 246 passed; `pnpm test:e2e` 17 passed; Docker checks passed; CI green.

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
- None for P03-M03.

## Deferred
- The physical iPhone test (`docs/iphone-testing.md`), whenever the owner is ready.
