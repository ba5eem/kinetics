# NEXT — Current State

_Last updated: 2026-12-11_

## Owner approval pending: **YES** (P03-M01 — deterministic phantom devices)
Do not begin any new milestone. Wait for the owner to approve P03-M01 (or ask for revisions).

## Milestones
- **INIT, P00-M01, P01-M01–M04, P02-M01–M03:** approved and completed (owner, 2026-12-11).
  - For P01-M04 the owner deferred the physical iPhone test; it has **not** been done.
  - In P02-M02 the owner selected **A + B**. P02-M03 (the refined live-session design, D-023, `docs/design/live-session.md`) was approved on 2026-12-11; this is the design approval that production UI (P04) builds on.
- **Direction D design** (D-013, D-014): approved. Guide: `docs/design/README.md`, which now points to `live-session.md` for the live screen.
- **Product name:** Kinetics by Cyclebyte (D-015). **Docker-first rule** (D-017).
- **Coming-soon public page** (D-021): `website/`. The owner's Azure workflow is **not in the repository yet**.
- **P03-M01 — Deterministic phantom devices:** authorized by the owner on 2026-12-11. Status: **Awaiting owner approval**.

## Currently authorized milestone
- None. P03-M01 is awaiting approval.

## What P03-M01 produced (D-024, `docs/simulator.md`)
- **Device model** (`packages/simulator/src/device.ts`): a pure, seeded `PhantomDevice` that turns ground-truth motion into samples and transmissions. Every requirement is configurable:
  - sensor capabilities; sampling rate (0 < Hz ≤ 20); transmission interval (batching);
  - accuracy (position, speed and heading noise; reported accuracy); GNSS drift (Gauss–Markov);
  - clock offset and drift (ppm); battery (start, drain, shutdown);
  - latency and jitter; packet loss (with or without retransmission);
  - connection failures (random and scheduled outages, including "never reconnects");
  - missing measurements (sent as `null`).
- **Five illustrative profiles:** `ideal` (default, the P01 behaviour), `phone-gnss`, `watch-gnss-hr`, `vest-gnss-10hz`, `lps-20hz`. They are not specifications of real products.
- **Runner** (`phantom.ts`): delivers each transmission to the **production ingestion API** at its arrival time (so late transmissions arrive out of order), requeues after real 5xx or network failures, stops on 401/404/409, and sends what is still waiting when a recording ends. Devices are registered with `expectedIntervalS = max(1/Hz, transmit interval)`, so batched devices are not shown as stale between batches.
- **CLI:** `--profile`, `--seed` and a flag per impairment (`--list-profiles`). Invalid settings print one line with the reason and exit with code 2. The summary reports simulated lost transmissions, dropped samples, outages and flat batteries.
- **Docs:** `docs/simulator.md` (model, formulas, determinism and its limits, profiles, CLI, limitations); README and Compose comments updated.

## P03-M01 test results (2026-12-11, this cloud container)
- `pnpm lint`, `pnpm typecheck`: passed.
- `pnpm test`: 202 passed (field 17, telemetry 12, web 98, simulator 45, server 30). Simulator went from 19 to 45. The 26 new tests cover:
  - **Determinism:** byte-identical request bodies with every impairment on; a different seed changes the stream; a different start time only shifts timestamps; impairments use independent streams (more loss does not change the noise).
  - **All five frequencies** (0.1, 1, 5, 10, 20 Hz): exact device-time spacing.
  - **Batching and flush:** 10 Hz sent every 1 s gives batches of 10; a recording ending mid-interval gives [10, 5].
  - **Each impairment:** noise SD, drift correlation e^(−Δt/τ), clock offset and ppm, battery shutdown, latency and out-of-order arrival, loss with and without retransmission, random and scheduled outages with backlog, missing measurements as `null`, capabilities.
  - **Profiles and validation:** every profile runs against the wire schema; bad settings (including bad outages) are explained.
- `pnpm test:e2e`: 11 passed (Chromium). Three new API tests through the real server and PostgreSQL:
  - all five frequencies are stored with exact device-time spacing;
  - the same seed gives identical stored telemetry with every impairment on;
  - a device with a flat battery stops by itself after 15 samples, and the server keeps what it sent.
- CLI error checks: `--loss 3`, `--loss abc`, `--hz 25`, `--hz x`, `--profile nope`, `--outage abc`, `--outage 10:0`, `--clock-offset-ms 999999`, `--athletes 0` each print one clear error and exit 2.
- **Docker Compose:** the simulator image was rebuilt (temporary Dockerfile copy adds the sandbox proxy CA; committed Dockerfiles unchanged). postgres, server and web came up healthy.
  - `run --rm simulator --list-profiles` listed the five profiles.
  - `--profile watch-gnss-hr --athletes 4 --seed 7 --count 15`: 60 taken, 60 accepted. In PostgreSQL each device had 15 samples, 14–15 with heart rate (the rest `null`, missing), and `expected_interval_s = 5`.
  - `--profile lps-20hz --athletes 2 --count 60 --loss 0.1 --outage 1:1`: 120 taken, 79 accepted; 3 lost transmissions, 41 samples dropped (this profile does not retransmit), 2 outages.
  - `--loss 3`: refused with the reason, exit 2.

## Limitations (P03-M01)
- **Not real hardware:** profile numbers are illustrative assumptions, not measurements of any product. No physical device was tested.
- **Simplified error models:** Gaussian noise, Gauss–Markov drift and exponential outages. There is no multipath, satellite geometry or environment-dependent accuracy (tree cover, stands), and the reported accuracy does not change with conditions.
- **Battery** drains linearly, whatever the sampling rate or radio use. **Clock** drift is linear, with no jumps or NTP corrections.
- **Network:** latency is independent per transmission; there is no congestion or bandwidth model.
- **Determinism stops at the real network:** real failures between the simulator and the server, POST timing in real-time runs, and the server's receive time follow the wall clock.
- **Movement and heart rate are unchanged placeholders:** the motion is the P01 kinematic model (realistic football movement is P03-M02); heart rate is a labelled test signal (P03-M03).
- **Fast-forward runs** are a library option used by the tests, not a CLI flag.

## Recommended next milestone (only after owner approval)
**P03-M02 — Realistic American football movement:** researched formations, routes and drills feeding the P03-M01 device model, so every scenario runs through production ingestion with documented movement parameters.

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
- None for P03-M01.

## Deferred
- The physical iPhone test (`docs/iphone-testing.md`), whenever the owner is ready.
