# DECISIONS

Record of architectural and design decisions. Status values: **Proposed** (awaiting owner approval) · **Approved** (owner approved, with date) · **Superseded**.
Owner approvals are recorded only when given explicitly.

---

## D-001 — Fixed technology stack
- **Date:** 2026-12-11 · **Status:** Approved (set by the owner in the project specification)
- **Decision:** Next.js/React/TypeScript frontend; Node.js/Fastify/TypeScript backend; PostgreSQL; HTTP ingestion; WebSocket streaming; SVG field rendering; TypeScript simulation; pnpm workspaces; Docker Compose; Vitest; Playwright; GitHub Actions; Swift/SwiftUI with Core Location, Core Bluetooth, HealthKit/WatchConnectivity for iOS.
- **Excluded unless benchmarks justify:** Redis, TimescaleDB, MQTT, Kubernetes, microservices, WebGL, distributed infrastructure. No Android.

## D-002 — Initial repository scaffold (Next.js at root)
- **Date:** 2026-12-11 · **Status:** Approved (owner: "nextjs is what i use"; owner approved pushing it to `main`)
- **Decision:** A create-next-app scaffold (Next.js 16.5, React 19.3, Tailwind CSS 4, ESLint, App Router, `src/`) exists at the repo root. A Vite scaffold was created first and replaced at the owner's request.
- **Follow-up:** P01-M01 moves it into `apps/web/` within a pnpm workspace (see D-004). The scaffold currently uses npm; it will switch to pnpm.
- **Note:** Tailwind CSS came with the scaffold; whether it stays is a design decision for Phase 2.

## D-003 — Modular monolith with one server process
- **Date:** 2026-12-11 · **Status:** Approved with P00-M01 (owner, 2026-12-11)
- **Decision:** One Fastify process hosts ingestion, query API and the WebSocket live hub; PostgreSQL is the only stateful dependency.
- **Alternatives:** separate ingestion service + message broker (MQTT/Redis streams); time-series DB.
- **Tradeoff:** simplest to self-host on school hardware and reason about; horizontal scaling deferred until benchmarks (P10-M02) show a need. Live fan-out is in-process, so multiple server replicas would need a shared bus later.

## D-004 — Monorepo layout
- **Date:** 2026-12-11 · **Status:** Approved with P00-M01 (owner, 2026-12-11)
- **Decision:** `apps/web`, `apps/server`, `packages/telemetry`, `packages/field`, `packages/simulator`, `e2e/`. See `docs/architecture.md` §6.2.
- **Tradeoff:** shared schema package prevents client/server drift; small number of packages avoids premature modularity.

## D-005 — Telemetry storage: one row per sample, idempotent by (session, device, seq)
- **Date:** 2026-12-11 · **Status:** Approved with P00-M01 (owner, 2026-12-11)
- **Decision:** Plain PostgreSQL table `telemetry_sample` with `UNIQUE (session_id, device_id, seq)` and `ON CONFLICT DO NOTHING`; nullable measurement columns; device time and server receive time both stored.
- **Alternatives:** JSONB blob per packet (flexible, harder to query); TimescaleDB hypertables (excluded by D-001 until justified).
- **Tradeoff:** explicit columns make "unknown = null" enforceable and queries simple; schema migrations needed for new measurement types (acceptable).

## D-006 — Units and coordinate frame
- **Date:** 2026-12-11 · **Status:** Approved with P00-M01 (owner, 2026-12-11)
- **Decision:** SI units internally; UTC timestamps; field frame in metres with origin at back-left corner including end zones; display layer converts to yards for American football.
- **Tradeoff:** one internal convention across sports (needed for P13); conversion bugs isolated to display code and covered by tests.

## D-007 — Decoupled sampling, transmission, broadcast and render rates
- **Date:** 2026-12-11 · **Status:** Approved with P00-M01 (owner, 2026-12-11)
- **Decision:** Devices may batch samples; server broadcasts coalesced latest state per device; browser interpolates at display refresh (disabled for reduced motion).
- **Tradeoff:** smooth display and bounded bandwidth vs. slightly more client logic.

## D-008 — Unknown measurements are null, never zero
- **Date:** 2026-12-11 · **Status:** Approved (owner specification §10)
- **Decision:** Every measurement field is nullable end-to-end (schema, DB, API, UI, exports). Device capabilities are registered so "not capable" differs from "not reported".

## D-009 — Phone and watch safety scope
- **Date:** 2026-12-11 · **Status:** Approved (owner specification §10)
- **Decision:** Phones and consumer watches are for non-contact outdoor training only; product copy must state this. Game-day use out of scope until state association rules are researched (P15-M01).

## D-010 — Workload: exclude ACWR as an injury indicator
- **Date:** 2026-12-11 · **Status:** Approved with P00-M01 (owner, 2026-12-11)
- **Decision:** Do not present the acute:chronic workload ratio as an injury-risk metric. Report external load and HR-derived internal load with documented formulas.
- **Reason:** published critiques of ACWR's statistical validity and causal assumptions (Impellizzeri et al. 2020, `docs/architecture.md` S24); project rule against injury prediction.

## D-011 — Bluetooth Heart Rate Service as primary HR integration
- **Date:** 2026-12-11 · **Status:** Approved with P00-M01 (owner, 2026-12-11)
- **Decision:** Prioritize the open Bluetooth SIG Heart Rate Service (0x180D / 0x2A37) relayed through the athlete's iPhone; Apple Watch HR is secondary (~5 s sampling).
- **Reason:** open documented protocol supported by inexpensive straps; strong validity evidence for chest straps (S18).

## D-012 — Exploratory screen mockups before Phase 2
- **Date:** 2026-12-11 · **Status:** Proposed (owner requested mockups; direction not approved)
- **Context:** While P00-M01 awaited approval, the owner asked to see mockups of the dashboard and other screens (landing, login, main, setup, etc.) based on the research.
- **What was made:** One direction, "Coaching instrument" — light, high-contrast, field-first; Inter + IBM Plex Mono (tabular figures); ink #0F1419, single blue accent #1D4ED8, amber for warnings; status never shown by color alone (filled/outlined/dashed markers, text labels). Seven screens: public landing, coach sign-in, session setup (pre-flight check, join code, safety checklist), live session, session report and replay, iPhone join, iPhone recording. All data synthetic. Canvas: https://claude.ai/artifact/XzvvreNXrGDkKChgZTbZDf (private to the owner).
- **Labels (owner request):** screens are numbered by direction and page — A1–A7 Coaching instrument; B1 Tactical command center (dark, field-first, timing-tower list); C1 Sports science lab (small multiples, dense metrics, analysis parameters); D1 Market board (layout patterns from prediction-market apps such as Kalshi and Robinhood: card grid, big number with change, time-range tabs, biggest changes, activity feed — deliberately with no odds, probabilities or predictions about athletes).
- **Not:** the formal P02 process (no design research document yet), nor an approved visual identity. Owner feedback should be recorded here.

## D-013 — Owner selected direction D (Market board) with dark mode
- **Date:** 2026-12-11 · **Status:** Owner-selected direction; **not final design approval** (refinement and explicit approval still required per the design approval process)
- **Owner instruction:** "go with D, build out the full set of screens, include a dark mode".
- **Built:** D1 Live session · D2 Public landing · D3 Coach sign-in · D4 Session setup · D5 Report & replay · D6 iPhone join · D7 iPhone recording, each in light and dark (14 artboards, page D of the canvas; every screen links to its twin via a Dark mode / Light mode control).
- **Design tokens (exploratory):** Inter + IBM Plex Mono (tabular figures); pill buttons and tabs; 16–20 px card radius. Light: ground #F9FAFB, surface #FFFFFF, ink #111827, muted #4B5563, up #047857, down #C2410C, warning #92400E on #FEF3C7. Dark: ground #0B0E13, surface #141922, ink #F3F4F6, muted #A8B0BD, up #34D399, down #FB923C, warning #FCD34D on #3A2A0A. Up/down always carry ▲/▼ as well as colour.
- **Guardrails kept from the inspiration:** no odds, probabilities, predictions or betting framing; changes compare an athlete with their own history, not with teammates; no published rankings of minors.
- **Known tradeoff:** the field is a side panel in D1, which departs from the "field is the central interface" principle; owner to confirm or ask for a larger field during refinement. → Resolved in D-014 (owner asked for the field as the main focus).

## D-014 — Owner approved the Direction D screens; field-first refinement, Outdoor theme, design guide
- **Date:** 2026-12-11 · **Status:** Approved (owner, 2026-12-11). The owner approved the D screen set ("the screens you made are great (approved) and we should go with them"), then approved the refinements below ("approved", replying to the confirmation question).
- **Owner instructions:** make the field the main focus, with rich NFL-broadcast-style detail; add a third, high-contrast version for outdoor use on iPad; write a design README with images and rules to follow throughout the project. The owner expects most coaches to use iPads, but not at poorer schools.
- **Changes made:**
  - **D1 Live** was rebuilt for iPad landscape (1194 px). The field now takes about 70% of the width. It shows:
    - mowing stripes, yard lines, high-school hash marks and sideline ticks;
    - yard numbers with direction triangles, team end zones, pylons and the team area;
    - the line of scrimmage and target lines;
    - fading trails, a GPS-accuracy ring, a speed vector and a broadcast name tag;
    - an "off view" chip for athletes outside the zoom, and a mini-map.
    The selected-athlete rail sits on the right and the athlete strip along the bottom.
  - **D5 Report:** the replay now uses the same field as Live and is the largest panel.
  - **Third theme "Outdoor":** a high-contrast theme for all seven screens.
    - Black on white, 2 px borders, darker status colours; text pairs reach at least 7:1.
    - Every screen now has a Light / Dark / Outdoor switch (21 artboards, page d of the canvas).
    - The field keeps the same colours in every theme.
  - **Design guide:** `docs/design/README.md`. Screenshots (local Chromium renders) are in `docs/design/screens/`, mockup sources in `docs/design/source/`.
- **Device priority recorded:** iPad landscape first. Any laptop or Chromebook (responsive web) must work fully, because many schools have no iPads. The athlete iPhone comes third.
- **Alternatives considered:** auto-switching to high contrast from the ambient light sensor was rejected. The web cannot read it reliably, and an automatic switch is surprising. The app instead follows `prefers-contrast: more` plus a manual switch.
- **Not verified:** Outdoor-theme legibility in real sunlight, and SVG performance on older iPads and Chromebooks (see the design guide §10).
- **Relation to Phase 2:** this approval covers the visual direction and screen set. The formal P02 milestones (design research document, P02-M03 final approval) remain owner decisions. The owner can mark them satisfied, or ask for the formal process.

## D-015 — Product name: Kinetics by Cyclebyte
- **Date:** 2026-12-11 · **Status:** Approved (owner instruction: "update on project/app name: Kinetics by Cyclebyte")
- **Decision:** The product is **Kinetics**, presented as "Kinetics by Cyclebyte". Cyclebyte remains the organisation. Package scope `@kinetics/*`; telemetry wire format id `kinetics.telemetry/0` (bumped to `/1` in D-018).
- **Not done:** the naming research in P11-M01 (collisions, trademarks, domains) has not been carried out. "Kinetics" is a common word and may collide with existing products; no trademark or domain search was performed.

## D-016 — P01-M01 walking-skeleton implementation choices
- **Date:** 2026-12-11 · **Status:** Accepted with P01-M01 (owner approved the milestone 2026-12-11)
- **TypeScript at runtime via `tsx`:** server, simulator and shared packages run from TypeScript source; no separate compile step. Next.js compiles the workspace packages (`transpilePackages`). Alternative: emit JS with `tsc` per package, which adds build orchestration; revisit if start-up time or image size matters (P10).
- **Sessions and devices are explicit:** a device must be registered to a session before its telemetry is accepted; telemetry for an ended session is rejected (HTTP 409), so tracking stops when the session ends. Synthetic and real data cannot mix in one session (HTTP 422).
- **Dedupe and ordering:** primary key `(session_id, device_id, seq)` with `ON CONFLICT DO NOTHING`; replay orders by `device_time, seq`. Late samples are stored but never shown as the current live position.
- **Connection state:** live → stale after 3× the device's expected interval without data → offline after 10× (assumptions; to be tuned with real devices).
- **Live hub in process** (no broker): coalesces to the newest sample per device per request. A reconnecting browser gets a fresh snapshot from the database.
- **Security for P01 only:** one shared development ingestion token (`DEV_INGEST_TOKEN`, ≥16 chars, compared in constant time); read endpoints and the WebSocket are unauthenticated, so the server binds to 127.0.0.1 by default and Compose publishes ports on loopback only. Replaced by per-device credentials and tenant isolation in P07.
- **No build-time font download:** the web app uses system fonts (Inter/IBM Plex Mono if installed) so self-hosted builds work offline.
- **Synthetic field location:** `SYNTHETIC_DEMO_FIELD` is a fictional location used only for demos and tests.

## D-017 — Docker-first: the app runs with Docker Compose
- **Date:** 2026-12-11 · **Status:** Approved (owner instruction: "this app should be using docker - please add that to your rules for this project")
- **Decision:** `docker compose up --build` is the standard way to run Kinetics; the simulator is a Compose service (`docker compose run --rm simulator`). Every service and tool ships a Dockerfile and Compose entry. CI builds the images and smoke-tests the running stack. Rule added to CLAUDE.md.
- **Details:** Compose works without a `.env` file: `DEV_INGEST_TOKEN` defaults to a public, development-only placeholder, acceptable only because all ports bind to 127.0.0.1 and the data is synthetic (replaced in P07). Host ports are configurable (`POSTGRES_PORT`, `API_PORT`, `WEB_PORT`) to avoid clashes with a local PostgreSQL.
- **Tradeoff:** the images run the production build, so there is no hot reload in Docker; contributors who want hot reload can still use `pnpm dev` on the host.

## D-018 — P01-M02 multi-athlete telemetry choices
- **Date:** 2026-12-11 · **Status:** Accepted with P01-M02 (owner approved the milestone 2026-12-11)
- **Schema `kinetics.telemetry/1`** (documented in `docs/telemetry-schema.md`). Breaking change from `/0`: device registration now requires an opaque `athleteId` (unique per session, no personal data) and a 1–3 character field `marker`. Samples may carry local field coordinates `x`/`y` instead of `lat`/`lon` (never both), for phantoms and future local positioning systems. The server records `position_input` (`geographic` / `field` / null). Only one schema version is accepted. Alternative: accept `/0` and `/1` side by side. Rejected because nothing outside this repository sends `/0`.
- **Late detection at ingestion:** a sample is `late` when its device time is older than the newest already stored for that device, or older than an earlier sample in the same batch. The check runs in a transaction holding a row lock on `session_device`, so concurrent batches from one device are counted exactly. Per-device `accepted / duplicates / late` counters are stored with the registration. Alternative: compute late counts at read time with window functions. Rejected as slower, and it would lose the "arrived after" fact if the newest sample were later deleted.
- **Clock guard:** samples more than 5 minutes ahead of server time are rejected (422), because a future timestamp would pin "newest" and hide every later sample. 5 minutes is an assumption.
- **Coalesced live updates:** the live hub buffers the newest current sample and counters per device and flushes one `updates` message per session every 100 ms (assumption). The broadcast rate is then bounded regardless of athlete count or sensor rate (D-007). Connection-state changes are sent immediately; pending updates are flushed before `session_ended`.
- **Invalid batches are dropped by devices:** the phantom drops a batch refused with 400/422 (it can never succeed) and keeps resending batches that failed transiently (network, 5xx).
- **Phantom squad:** 22 synthetic athletes on simple kinematic paths (ovals and shuttles, peak ≤ ~7 m/s). These are pipeline test patterns, not football movement (P03-M02). One in three has heart-rate capability and sends a deterministic **test signal** labelled `phantom.test-signal`, not physiology (P03-M03). One in four reports local x/y. The `demo` fault preset (default; `--faults none` disables it) gives the last five devices one fault each: no battery reporting plus one malformed packet, intermittent position gaps, duplicate resends, delayed samples, and a permanent disconnect after 15 s.
- **Display of imperfect data (walking skeleton, not the final design):** an accessible athlete table lists the same data as the field. A last-known position is drawn as a hollow dashed marker with "stale N s", "✕ offline" or "no fix", and table values of stale or offline devices are faded and labelled "values are last known". Missing values show "—" with a reason: "no sensor", "no reading", "not reported" or "! no fix".

## D-019 — P01-M03 session control and replay choices
- **Date:** 2026-12-11 · **Status:** Accepted with P01-M03 (owner approved the milestone 2026-12-11)
- **Session start and stop in the web app** use Next.js Server Functions. These run on the web server with the development token (`DEV_INGEST_TOKEN`), which never reaches the browser. In Docker the web service receives the token and `INTERNAL_API_URL=http://server:4000`. In host development the web server reads only that key from the root `.env`.
  - Started sessions are always **synthetic** on the fictional demo field: no real athlete data before P07.
  - Server Functions are reachable by direct POST, so anyone who can reach the web app can start or end a session. That matches the current loopback-only exposure of the API. Coach authentication replaces it in P07.
  - Ending a session takes two steps (End session → Confirm end), because it cannot be undone.
  - Alternative: send the token to the browser. Rejected, because it would leak the ingestion credential.
- **Phantoms join an existing session** with `simulator --session <id>`. The session must be open and synthetic, and phantoms use its field calibration. A repeat join is refused: re-registering the same devices would reuse sequence numbers that are already stored.
- **Replay is computed in the browser from persisted telemetry** (`/trajectory`), in device-time order. Late arrivals therefore appear where they were measured.
  - Positions **step** from one stored sample to the next; there is no interpolation (D-007).
  - Gaps in device time use the live thresholds: stale after 3× the expected interval, offline after 10×. The last position stays as a hollow dashed marker.
  - Alternative: server-side frames at fixed intervals. Rejected for now, because it adds an endpoint and resampling that would hide the real sample times.
- **Playback** uses a requestAnimationFrame clock (rendering rate independent of data rate) at 0.5×–16×, with a 100 ms slider step and ±5 s buttons. The position (ms) and speed live in the URL (`?t=12.3&speed=4`), so a refresh or a shared link reopens the same moment. After a refresh, playback is paused.
- **Trajectory limit:** 200 000 rows, ordered by time across devices, with a `truncated` flag. A truncated result is a consistent time prefix rather than missing whole athletes.
- **Measured:** the payload is about 307 bytes per sample (uncompressed JSON), about 24 MB per hour for 22 athletes at 1 Hz. Not optimized yet; a P10 item once measured on real iPads and Chromebooks.

---

## Pending owner decisions (not yet decided)
- Whether the approved Direction D design (D-013, D-014) satisfies the formal Phase 2 milestones (P02-M01–M03). The walking skeleton field is not the design.
- Open-source license (P12-M04). Note: until chosen, the repository has no license.

## D-020 — P01-M04 phone publisher, developer test sessions and local HTTPS
- **Date:** 2026-12-11 · **Status:** Accepted with P01-M04 (owner approved the milestone 2026-12-11)
- **A web page, not an app, for the proof of concept.** `/publish` uses the browser Geolocation API (`watchPosition`, high accuracy, `maximumAge: 0`) in the foreground only. It sends through the production ingestion API (D-016) like a phantom does. The native iOS app remains P05.
  - Unknown stays `null`: speed and heading are sent only when the browser gives finite, valid values (heading is `null` when speed is 0); heart rate and battery are always `null`. Accuracy is sent as `hAcc`.
  - Sensor rate (whatever Safari delivers), transmission (a batch every 1 s) and display are separate. Unsent samples wait in an in-memory queue (up to 3600) and are resent after network errors; the server deduplicates by `seq`, which is kept per session in the browser's storage so a reload does not reuse sequence numbers.
  - Screen Wake Lock is requested where available. When the page is hidden, Safari stops location updates; the page measures and reports the hidden period instead of pretending it tracked it.
- **Session purpose.** Sessions now carry `purpose`: `synthetic_demo` or `developer_test` (migration 003, enforced by a database CHECK and by the API schema). A real (non-synthetic) session must be a `developer_test` with `adultDeveloperConsent: true`. This keeps the "no real student data before P07" rule visible in the data model. The coach UI labels such sessions **DEVELOPER TEST · REAL LOCATION**.
- **Publish gateway.** The phone cannot reach the API directly (it is published on 127.0.0.1 only), so the web app forwards `/api/publish/*` to the API, but only for the publisher's five routes (create session, read one session, register device, send telemetry, end session), only with a matching bearer token (constant-time compare), and with a 1 MB body limit. Everything else answers 404 without contacting the API.
  - Alternative: publish the API on the LAN. Rejected, because the read API has no login until P07.
  - The token is typed in by the developer on the phone (optionally remembered on that phone). It is the same development-only shared token, replaced by per-device credentials in P07.
- **Loopback guard for coach controls.** The Server Functions that start and end sessions now refuse unless the request's host is loopback (`localhost`, `127.0.0.1`, `::1`). Once the web app is reachable on the LAN through HTTPS, this stops other devices on the network from using the server-held token.
- **WGS84 geo → field transform.** The spherical approximation was replaced by WGS84 radii of curvature at the mid-latitude. Tests compare against GeographicLib (`geographiclib-geodesic`, a dev dependency of `packages/field`): error < 5 cm at five latitudes (it was up to 0.62 m).
- **Local HTTPS with Caddy** (`caddy:2.10-alpine`, Compose profile `https`). Browsers expose location only to secure pages. Caddy's internal CA issues a certificate for `KINETICS_HTTPS_HOST` (an IP or hostname); the developer installs the CA on their phone once (docs/iphone-testing.md). It is the only port published beyond 127.0.0.1, and only when the profile is enabled. Nothing is exposed publicly.
  - Alternative: a tunnel (public HTTPS address). Documented, but it counts as public exposure and needs owner approval.
  - Alternative: self-signed certificate without a CA. Rejected: iOS will not grant location to a page whose certificate it doesn't trust.

## D-021 — Interim "coming soon" public page
- **Date:** 2026-12-11 · **Status:** Approved (owner instruction: "i updated a action to deploy to azure, can you simple landing page like coming soon and some small marketing for it")
- A single static page in `website/` (HTML + CSS, no JavaScript, no web fonts, no analytics, strict CSP via `staticwebapp.config.json`). It follows the approved Direction D landing (D-014) and its tokens, light/dark/high-contrast via system settings.
- It is **interim**: the full public website still goes through the design process before it is built. Copy states the project is in development and not ready for real athletes; the only screenshot is labelled SYNTHETIC; no pricing, no medical or accuracy claims beyond what is built.
- Deployment is the owner's Azure GitHub Action (owner-initiated public deployment). Target: Azure Static Web Apps with `app_location: website`, no build. Preview locally with `docker compose --profile website up website` (D-017).
- Alternative: a Next.js route in `apps/web`. Rejected for now: the public page must not deploy the coach app, which has no login until P07.


## D-022 — P02-M02 design concept previews
- **Date:** 2026-12-11 · **Status:** Accepted with P02-M02 (owner approved 2026-12-11 and selected **A + B**: Concept A's layout with Concept B's rich field, large markers and optional trails)
- **Three concepts, one data layer.** The live WebSocket handling moved out of `LiveSession` into a pure reducer (`apps/web/src/lib/live-state.ts`, unit-tested) and a `useLiveSession` hook. The skeleton live view and all three concepts use it, so they show identical facts; only presentation differs. The reducer also keeps a short per-athlete history (last 180 received samples, appended only for newer samples) for sparklines and trails.
- **Concepts:** A Coaching instrument (attention strip, quiet field, roster tower with sparklines), B Tactical board (rich field, large markers, optional 10 s trails, tap for one card), C Session lab (locator field, small multiples on shared axes). Write-up and screenshots: `docs/design/concepts.md`.
- **Preview routes, not production UI.** `/concepts/<session>/<concept>`, reached in P02-M02 from "Design concepts" on in-progress sessions; since P02-M03 the home-page button is "Design preview", which opens the refined A + B preview (`/concepts/<session>/live`) whose footer links to the three concepts. Every page is labelled PREVIEW and SYNTHETIC DATA. Per the design approval process, none of this became production UI until the owner selected (A + B, above) and approved a direction (P02-M03, D-023).
- **Themes as CSS tokens** on `.concept[data-theme=light|dark|outdoor]`, chosen by `?theme=`, then the device's saved choice, then system settings (dark, `prefers-contrast: more` → outdoor).
- **Rules kept:** no interpolation or marker animation (D-007); unknown shown as "—"; status by shape + glyph + text, not colour alone; trails labelled "not a prediction"; "By current value" ordering shows no ranks.
- **Recommendation to the owner:** A as the base, with B's rich field and markers and optional trails; C's small multiples for replay/review. The owner decides.

## D-023 — P02-M03 refined live-session design (A + B)
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P02-M03 on 2026-12-11, including the five differences from Direction D in live-session.md §10)
- **Specification:** `docs/design/live-session.md`; working preview at `/concepts/<session>/live` (`LiveRefined.tsx`).
- **Layout:** Concept A's structure (attention strip, roster tower, detail under the field) around Concept B's rich field with large markers. The field takes 68–71% of the width at iPad, Chromebook and desktop sizes; below 1024 px everything stacks.
- **Labels never overlap.** A pure, tested greedy placement (`apps/web/src/lib/field-layout.ts`) puts the selected plate, then attention tags, then speed labels below, above, right or left of the marker, avoiding markers, other labels and painted yard numbers. A label with no space is hidden and counted in the legend.
  - Alternative: force-directed label layout. Rejected for now, because labels would move every sample and the result is harder to test.
- **Trails off by default**; when on, the last 10 s of received positions, straight segments that fade with age, broken at gaps.
- **The field is identical in every theme** (README §4), so the P02-M02 dark-field variant is dropped. New tokens (selection, plate, attention outline, accuracy ring) are listed with measured contrast. `apps/web/src/lib/tokens.test.ts` checks the pairs from the stylesheet: text ≥ 4.5:1 (≥ 7:1 in Outdoor), graphics ≥ 3:1.
- **Fonts self-hosted:** Inter (variable) and IBM Plex Mono from Fontsource npm packages (OFL-1.1), bundled by Next; no third-party font requests at run time. Before this, the app named these fonts but never loaded them.
- **Received rate** in the detail: 1 / median interval of the last 30 received samples. It is labelled "Received", because it is not the sensor's sampling rate (D-007).
- **Keyboard:** the roster is the keyboard and screen-reader path (↑/↓ move the selection, Escape clears it). Field markers are pointer-only targets with a 3.2 m invisible hit area.
- **Differences from Direction D** that need approval are listed in live-session.md §10: a roster tower instead of a bottom strip, the detail card under the field, roster rows of about 33 px (below the 44 pt guideline), and trails off by default.

## D-024 — P03-M01 deterministic phantom device model
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P03-M01, 2026-12-11)
- **Pure device model, separate runner.** `PhantomDevice` (`packages/simulator/src/device.ts`) turns ground-truth motion into samples and transmissions with no clock and no network. `runPhantomDevice` delivers each transmission to the production ingestion API at its arrival time. This makes "same seed ⇒ same telemetry" testable byte for byte, and keeps the API path identical to a real device's.
- **One random stream per impairment** (noise, drift, missing, loss, latency, outage), each derived from the seed. Changing one impairment does not reshuffle the others. Every random draw happens on every tick, used or not, so the streams stay aligned.
- **Error models:** white Gaussian noise plus a first-order Gauss–Markov bias for GNSS drift; linear clock offset and drift (ppm); linear battery drain with a shutdown level; Gaussian latency with jitter (never below 0); Bernoulli packet loss with or without retransmission; exponential random outages plus scheduled ones; independent per-measurement missing probabilities. Missing values are `null`, never 0 (CLAUDE.md).
  - Alternative: replaying recorded traces from real devices. Rejected for now: we have no real device data and must not invent it (P06 will characterise real devices).
- **Profiles are illustrative**, not specifications of real products: `ideal`, `phone-gnss`, `watch-gnss-hr`, `vest-gnss-10hz`, `lps-20hz`.
- **Sampling range** 0 < Hz ≤ 20; 0.1, 1, 5, 10 and 20 Hz are verified end to end. Each device is registered with `expectedIntervalS = max(1 / samplingHz, transmitIntervalS)`, so batched devices are not shown as stale between batches.
- **Real network failures** (5xx, connection errors) requeue the samples with the next transmission. They are the one non-deterministic input; the server's (session, device, seq) deduplication makes resends safe.
- **Recording end:** samples still waiting when a recording ends are sent in one final transmission, if connected.

## D-025 — P03-M02 synthetic football movement model
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P03-M02, 2026-12-11)
- **Precomputed point-mass world.** Each scenario is simulated once, deterministically from the seed, at 0.05 s steps. The trajectory is interpolated as ground-truth motion for the P03-M01 device model, which sends it through the production ingestion API. Precomputing keeps "same seed ⇒ same telemetry" and lets tests check the whole scenario without a server.
  - Alternative: steering agents live while devices sample. Rejected: harder to test, and the device model already expects motion as a function of time.
  - Alternative: a physics or game engine. Rejected: "Do not build a complete football video game", and it adds a dependency for no measured need.
- **Acceleration from the mono-exponential sprint model** (Samozino et al. 2016), with per-athlete V0 and F0 drawn from Hill et al. 2024 position-group profiles (±1.5 SD), capped at 10.39 m/s (NFL Next Gen Stats 2016). Collegiate values are used for high school players; no open high school data was found.
- **Stated assumptions where no source was found:** deceleration 4–6 m/s², lateral 3.5–5 m/s², reaction 0.3–0.5 s, jog 3.0 m/s, ball speed 15 m/s, play mix, contact continuation, team-area position, alignments, route depths and coverage landmarks. Each is marked ASSUMPTION in `params.ts` or `docs/football-movement.md`.
- **Timing from observation studies** (Rhea 2006, Gleason 2017, Iosia & Bishop 2008) and the NFHS 40 s play clock. Simulated plays are shorter and less varied than observed; this is recorded as a limitation, not tuned away with invented variability.
- **No contact.** Blocks and tackles are proximity only. Contact physics would add a lot of complexity without making the telemetry more useful for P04–P05.
- **Six scenarios:** warm-up, conditioning, receiver routes, 7-on-7, defensive coverage and an 11-on-11 scrimmage with substitutions. Passing, coverage and scrimmage have fixed squads (14, 7, 28); the others take any number of athletes.
- **CLI:** `--scenario`, `--minutes`, `--list-scenarios`. With a scenario, faults default to none and the run ends with the scenario. Athletes are labelled "Synthetic POS n (#k)".

## D-026 — P03-M03 synthetic physiology
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P03-M03, 2026-12-11)
- **A small mechanistic model, not a statistical one.**
  - Movement gives oxygen demand: ACSM walking and running equations, with acceleration costed by the equivalent-slope method (Minetti & Pavei 2018).
  - Demand gives a target heart rate (%HRR = %VO2R).
  - Heart rate follows first-order kinetics with a slow component; recovery has its own time constant.
  - Every parameter comes from a cited group mean or is marked an assumption (`docs/physiology.md`).
  - Alternative: replaying or fitting real heart-rate recordings. Rejected: we have none, and real student data is not allowed before P07.
- **Fatigue through a D′ balance on critical speed**, feeding back into the movement model as a lower top speed.
  - The loss factor (0.45 when D′ is empty) is calibrated to a published repeated-sprint decrement, and is labelled as calibrated.
  - Alternative: no feedback (heart rate only). Rejected: the milestone asks for "gradual changes in physical output".
- **Provenance end to end.**
  - Synthetic heart rate carries `source.hr = "synthetic.hr-model/1"`.
  - The API now returns `hrSource` on stored and live samples (an additive change to the read API; the wire format is unchanged).
  - `hrProvenance()` never calls a value from a synthetic sample "measured".
- **Visible labelling (a small visual addition to the approved P02-M03 design):**
  - a "sim" text tag on every simulated value;
  - a SIMULATED HEART RATE notice saying that the values are illustrative, unvalidated, and not for medical, clinical or safety decisions.
  - The roster's bpm column was widened to fit the tag (`docs/design/live-session.md` §12).
- **Known gap kept visible, not tuned away.** In-play scrimmage heart rate is about 40 bpm below the only American-football data found (college, in heat). Contact work, heat and arousal are not modelled, and no factor was invented to hide the difference.
- **The old test signal remains recognisable** (`phantom.test-signal`, tagged "test") for sessions recorded before this milestone.


## D-027 — P03-M04 Simulation Lab
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P03-M04 on 2026-12-11)
- **The lab runs phantom devices inside the API process**, but they still send through the production ingestion API over HTTP with the token.
  - Alternatives: a separate lab service (rejected: one more container and an internal control channel for no measured need); the browser driving the phantoms (rejected: the token would reach the browser, and runs would stop when the tab closes).
  - Cost: an API restart ends active runs as "interrupted"; they are not resumed.
- **A simulated clock (`SimClock`) with pause and speed (0.5×–10×)** decides only *when* devices act. Device output stays a pure function of the seed and simulated time, so the speed and pauses never change the data.
- **Lab runs are dated in the past** by their length plus 60 s, so the simulated clock never gets ahead of the wall clock and the existing 5-minute future-timestamp check stays as it is.
  - Alternative: relaxing that check for synthetic sessions. Rejected: it guards against a real device-clock fault.
  - Consequence: lab sessions have device times in the recent past.
- **Reproducibility.** A run stores its full specification, including a *copy* of its team, and its simulated start. A disconnect injected while running is recorded as an outage at the same simulated moment. A reproduction reuses all of it. Verified: identical stored telemetry apart from receive time and session id.
- **Virtual teams fill scenario slots by position.** A slot the team cannot fill gets a labelled generated athlete. Characteristics left blank are drawn exactly as before, so a team without set values changes nothing. Set values are bounded by input limits that keep the models in range; they are not presented as norms.
- **Isolation.**
  - The run request has no session field and a strict schema.
  - Every run creates its own synthetic session.
  - A database trigger refuses a lab run on any session that is not `synthetic_demo`.
  - The export marks every row and the file as synthetic.
- **Export** (`kinetics.export/1`, CSV and JSON) streams every sample with its provenance and needs the token. It is downloaded through a loopback-only web route.
- **Work budget, measured:** 2,000 samples and 500 requests per wall-clock second per run, and two runs at once. Above that, devices fell behind (docs/simulation-lab.md §5).
- **Styling.** The lab pages use the walking-skeleton styling, not the approved production design. They are a development and demonstration tool. Restyling them can follow P04 if the owner wants it.

## D-028 — P04-M01 live coaching view
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P04-M01 on 2026-12-11, "Approved. Continue", in reply to the milestone report that asked for approval of the design additions in `docs/design/live-coaching.md` §9)
- **The approved P02-M03 design becomes the production view at `/sessions/<id>`** (`apps/web/src/components/live/`). The P01 device table moves to `/sessions/<id>/data`. The P02 previews stay as the design record and share the data layer.
- **Team membership and playing position are registration data**: optional `team` (≤ 40) and `playingPosition` (≤ 8) on the device registration, `null` when not given. The simulator registers "Offense" / "Defense" in two-sided scenarios (7-on-7, scrimmage) and otherwise the virtual team's name. Plain phantoms register none. Registration labels do not affect telemetry, so lab reproducibility is unchanged (tested).
  - Alternative: a separate roster/team model with athletes. Deferred: it needs real athlete records, which wait for P07.
- **Session events** (`session_event`, migration 005): `mark`, `drill_start`, `drill_end`, with an optional label and athlete, on the session's **data timeline**.
  - A coach's mark is placed at the newest sample time on the screen, so it matches what was watched, also when data is late or a lab session's clock runs behind the wall clock.
  - Accepted only while the session runs. Coach (`coach`) vs simulator (`simulator`) source; the web app cannot claim to be the simulator.
  - Alternative: wall-clock time. Rejected: it misplaces marks for delayed data and for every Simulation Lab session.
- **Drill information** is the latest `drill_start` not followed by a `drill_end`. The simulator CLI and the lab record each scenario as a drill.
- **Movement direction is only the device's reported heading**, turned into the field frame (`headingToField` in `@kinetics/field`), drawn while live at ≥ 0.5 m/s (assumption). Nothing is inferred from positions.
- **Team styles:** the first two teams (alphabetical) get dark and light markers that differ in lightness, not hue, and are named in the legend. Other teams keep the dark style and are named in the roster.
- **Comparison:** up to three athletes, measured values only, shared scales, no ranking. Derived metrics wait for P05-M01.
- **Live stream completeness:** `updates` entries now carry `recent`, every newly current sample since the previous update (≤ 50).
  - Without it, devices that batch samples (every realistic profile) showed one sample per transmission in trails and charts.
  - Measured: 271 samples/s and 98.7 KB/s per viewer for 28 devices at 10 Hz.
  - Client history became 3 minutes of device time (≤ 1,800 samples), and charts draw at most about one point per unit of width.
  - Alternative: lowering the stream to one sample per device per flush (as before). Rejected: trails at 10 Hz would show one point per second.
- **Not done:** marks in the replay (P05), editing or deleting marks, loading the last minutes of history when the page opens.

## D-029 — P04-M02 field interactions
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P04-M02 on 2026-12-11, "Approved, continue", in reply to the milestone report that asked for approval of the design additions in `docs/design/field-interactions.md` §8)
- **Pan and zoom are a view over the same SVG field** (viewBox; `apps/web/src/lib/field-view.ts`), 1×–6×, same aspect ratio at every zoom, never outside the drawn field. Markers, labels and lines keep their screen size, so zooming separates athletes standing together.
  - Mouse: drag when zoomed, Ctrl/⌘ + wheel. Touch: pinch, drag when zoomed; at 1× a drag still scrolls the page. Keyboard on the focused field: arrows, + / −, 0, `[` / `]` to select, C to centre. Buttons for all of it.
  - Alternative: a map library (pan/zoom with tiles). Rejected: a new dependency for one SVG, and the field is not a map.
  - Alternative: markers that grow with zoom. Rejected: zoom would not separate overlapping athletes.
- **One field mode at a time:** Positions, Speed, Heart rate, Coverage, Spacing. A mode is offered only when its measurements exist in the session (a capable device and at least one reading; spacing needs 3 live positions). Otherwise it stays in place, struck through, and says why; a mode whose data disappears falls back to Positions.
- **Speed and heart rate are drawn as display bands on the movement history** (equal steps: 4 mph, 30 bpm), each with its own colour and line width. They are explicitly not training or heart-rate zones, which need each athlete's maxima that Kinetics does not have.
  - Alternative: zones from age-predicted maximum heart rate. Rejected: invented per-athlete physiology (CLAUDE.md: do not invent sports science).
- **Coverage and spacing are geometry from received positions** (`docs/metrics.md` `field.coverage.v0`, `spacing.*.v0`), live-only, not stored. Spacing measures one team and always shows the distance error the reported accuracies allow (up to 2 × worst `hAcc`). No formation recognition and no judgement.
- **Isolation** hides everyone but chosen athletes on the field (detail or comparison); "Others hidden" does the same for a group filter. The roster always lists everyone.
- **The live view loads its recent history from storage on open**: `GET /v1/sessions/:id/trajectory?since=…&stepMs=500` (new parameters), merged in front of the live history. Measured: about 3 MB for 28 athletes over 3 minutes (13.8 MB unthinned at 10 Hz).
  - Alternative: stream history over the WebSocket snapshot. Rejected: it would delay every reconnect, which needs only current state.
  - Not done: response compression (adds a dependency; measure on a school network first).

## D-030 — P04-M03 visual and accessibility review
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P04-M03 on 2026-12-11, "Approve, continue", in reply to the milestone report that asked for approval of the changes in `docs/design/review-p04-m03.md` §4)
- **The review is a regression check, not a one-off.** `e2e/tests/a11y.spec.ts` runs axe-core (WCAG 2.0/2.1/2.2 A and AA, plus best practices) on every coaching screen at five form factors (1440, 1366, 1194 landscape, 834 portrait, 390 phone), with the live view in all three themes and several states. It also checks 44 px touch targets on touch form factors, no sideways page scroll, and no animations with reduced motion. A second test checks keyboard radio groups and phone tap selection.
  - New dev dependency: `@axe-core/playwright` 4.14.1 (e2e only, not shipped). Alternative: Lighthouse. Rejected: one page at a time, with no state set-up, and a heavier tool.
- **44 px everywhere for option buttons; taller roster rows only on touch screens** (`pointer: coarse`), so a laptop roster keeps its density.
- **Field selection by the nearest shown athlete within 22 px** (or the marker's reach if larger), instead of hitting the drawn marker. Markers stay small; a phone tap still lands.
- **Option groups are ARIA radio groups:** one tab stop each; arrows, Home and End choose, and skip unavailable options.
- **Stale values in the secondary text colour, not faded** (contrast).
- **Not done:** a portrait field on phones (a major visual change; proposed in the review §4); a screen-reader pass on real devices.


## D-031 — P05-M01 foundational metrics
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P05-M01 on 2026-12-11, "Approved, continue", in reply to the milestone report)
- **Metrics are computed on request from persisted telemetry, not stored** (`packages/metrics`, shared by server and web; `GET /v1/sessions/:id/metrics`). Changing a threshold recomputes everything, and there is no stale stored value to migrate when a definition changes. Every response carries the definitions version (`p05-m01`), each value's version (`v0`), all parameters, and per-athlete data quality.
  - Measured: 28 athletes × 1 h at 10 Hz in about 2.6 s of computation (database read not measured).
  - Alternative: a stored metrics table written at session end. Rejected for now: it needs versioned recomputation and is not needed at this speed. Revisit with measurements (P10).
- **Distance counts only intervals at or above a moving speed (0.5 m/s, assumption), using device speed first and ±0.5 s position differencing otherwise.** Summing raw steps makes standing jitter into distance (shown in the tests). Gaps are never bridged.
- **Default high-speed and sprint thresholds are 16.1 and 23.0 km/h from NCAA Division I football [S14]**, not the adult soccer values in the P00 draft (19.8 / 25.2 km/h [S23]). No high school threshold exists in the literature found; both are configurable per request (2–12 m/s) and shown on screen with that warning.
- **Acceleration and deceleration only from device speed at about 10 Hz** (≥ 2.5 m/s² for ≥ 0.5 s [S31][S30]; device speed on ≥ 90 % of samples, because the 10 Hz phantom vest — like real devices — drops some readings); otherwise null with `rate_too_low`. Phones and watches (~1 Hz) therefore get no acceleration counts.
  - Alternative: compute from any data with a warning. Rejected: counts at low rates are not defensible [S29][S30][S2] and a number with a warning still gets read as a number.
- **Change of direction is not implemented** (no defensible definition from available data).
- **Maximum heart rate is entered by the coach, never predicted from age.** Zones and Edwards' load stay null until it is set. Adult age formulas are not applicable to children [S37]. The value is kept only in that browser (localStorage) and sent with the metrics request; it is not stored on the server. Storing it as athlete data belongs to the athlete profile work (P07 privacy controls).
- **Internal load is Edwards' summated heart-rate zones**; Banister's TRIMP (needs resting HR and sex) is not implemented; acute:chronic workload ratio is excluded [S24].
- **Heart-rate recovery (HRR60s) only when the athlete was verifiably resting** for the 60 s after the window, with the confounders and ~25 % typical error stated [S40][S41].

## D-032 — P05-M02 individual athlete analysis
- **Date:** 2026-12-11 · **Status:** Accepted (owner approved P05-M02 with revisions D-033 and D-034, 2026-12-12: "Approved, continue")
- **An athlete's history is computed on request from stored telemetry, keyed by the opaque athlete id of each session** (`GET /v1/athletes`, `/v1/athletes/:id/history`, `/v1/athletes/:id/sessions/:sessionId/timeline`; `packages/metrics/src/athlete.ts`). Nothing new is stored, so every value is traceable to a session, window and device, and changes in definitions need no migration. At most the 50 newest sessions are read, within the P05-M01 sample budget. Measured locally on synthetic data: 5 lab sessions for one athlete in about 0.24 s. Alternative: a stored per-athlete summary table. Rejected until measurements need it (P10).
- **Comparisons are like with like, and the page says why.** Movement values are grouped by a *sensor class*: data kind (synthetic or measured), position input, observed sampling-rate band and device speed. Heart-rate values are grouped by data kind and heart-rate source; load also by the maximum heart rate used. A pairwise comparison is *not comparable* when the data kind, sensor class, HR source or max HR differs, or a value is unknown. It is *compare with care* for whole sessions, different drills, window lengths more than 20 % apart (totals), coverage under 90 % or a low sampling rate. Trends, records, medians and sprint lists never mix groups. The 20 % and 90 % limits are assumptions. Alternative: normalising values across devices. Rejected: there is no defensible correction between, for example, 1 Hz watch GNSS and 10 Hz vest speed.
- **The sampling rate is observed, not declared.** The registered `expectedIntervalS` is the transmission interval: the watch profile samples at 1 Hz and sends every 5 s. So the rate band uses the median interval between stored samples, and the timeline buckets by it as well. That bucketing bug was found by the new e2e test, where a 2 Hz watch was drawn in 5 s steps. The P05-M01 gap rule is unchanged (still the registered interval) and documented as such.
- **Lab whole-session window fixed** (a P05-M01 defect, found in this milestone). Lab samples carry simulated device time starting at `sim_start`, before the session's wall-clock start, so the whole-session window of every lab session was empty. Synthetic sessions with a lab run now use `[sim_start, sim_start + duration]` for both the session metrics and the athlete history. A regression test is in `lab.test.ts`.
- **"Vs own median" is the reference**: the latest value against the median of up to 4 earlier values from the same group and activity. The page shows "first comparable session" when there are none, fits no trend line and suggests no cause. ▲/▼ use the approved D5 up/down colours, with the glyph always present. There is no better/worse wording, because for several metrics a higher value is not an improvement.
- **Personal records come from whole sessions only, per group**, with ties going to the earlier session, and the metric's flags are shown beside each record.
- **"Position-specific performance" is implemented as the athlete's own medians by the position recorded in each session.** There is no comparison with other players at the position: design guide §8 forbids ranking minors and allows comparison only with the athlete's own history. Peer and group comparisons are the subject of P05-M03 and need their own decision.
- **The maximum heart rate for an athlete is entered by the coach and kept in that browser only** (`kinetics.athleteHrMax.<id>`), as in D-031.
- **Charts:** single-series SVG in text inks; speed and heart rate in separate panels, never a dual axis; hover tooltips (pointer only; keyboard and screen-reader users get the table alternative each chart has); drills shaded and sprints marked with a glyph.

## D-033 — Default ("Light") theme restyled: Node-inspired developer tool
- **Date:** 2026-12-12 · **Status:** Accepted (owner instruction, 2026-12-12: "Keep 'Dark' & 'Outdoor' change light to this", with the palette, typography and control rules given). It was given while P05-M02 was awaiting approval and is recorded as a revision of that milestone.
- **Palette:**
  - page `#121711`, panels `#1B231A`, borders `#384636`, text `#ECF2E9`, secondary text `#9AAB96`;
  - lime `#A8E77C` only for primary actions, selected states and keyboard focus;
  - up/down changed to teal `#7FD6C4` and orange `#F2A66A`, so that lime keeps its one meaning.
- **Typography:** IBM Plex Mono for headings, tabs, labels, table headers, counters and command inputs; Inter for longer text.
- **Controls:** 1 px borders, 6 px control radius, 8 px panel radius, and a subtle lime inset ring on hover. Keyboard focus is a 2 px lime outline.
- **Implementation:** shared CSS tokens in `apps/web/src/app/globals.css` (`:root` and `.concept`).
  - New tokens: `--accent`, `--on-accent`, `--on-solid`, `--focus`, `--focus-w`, `--hover`, `--radius-ctl`, `--radius-card`, `--radius-panel`, `--font-label`.
  - Selected and primary controls now use `--accent` instead of `--text`. In Dark and Outdoor `--accent` equals `--text`, so those themes look as before.
  - Destructive buttons use `--down` with `--on-solid` text.
  - The "waiting for devices" command is a terminal-style input row (`CommandLine`).
- **Scope:** the default theme now also styles the screens that have no theme switch (start page, Lab, replay, data table, athlete list, publisher). Dark and Outdoor are unchanged.
- **The switch is still labelled "Light"** although the theme is dark. Renaming it is the owner's call.
- **The field drawing is unchanged** (§4: identical in every theme).
- **Checks:** a contrast guard for every theme in `tokens.test.ts`, which now also checks lime and solid buttons; axe at every form factor (`a11y.spec.ts`); screenshots at 1366 px and 390 px.

## D-034 — Live view: resizable field, one toolbar, one information panel, hover explanations
- **Date:** 2026-12-12 · **Status:** Accepted (owner instruction, 2026-12-12: "I agree: 1. Resizable field … 2. Cleaner area below the field … 3. Hover explanations …"). Recorded as revision 3 of P05-M02, which is still awaiting approval.
- **Resizable field:**
  - A drag handle between the field and the roster on wide screens (≥ 1024 px). It is a WAI-ARIA window splitter (`role="separator"`): left and right arrows move it 20 px, Home and End move it as far as it goes.
  - Presets Compact / Standard / Large set the roster width (480 / 380 / 300 px) and the field's height cap. On narrower screens the roster is below the field, so the presets change only the height cap.
  - The roster stays between 300 and 640 px and the field keeps at least 480 px.
  - The choice is kept in this browser only (`localStorage` `kinetics.fieldSize`); nothing is sent to the server. Logic and limits: `apps/web/src/lib/field-size.ts` (unit tested).
- **One toolbar above the field:** one ruled card with labelled rows: **Draw** (mode, movement history, labels, accuracy rings), **Show** (team, position, attention, others) and **View** (zoom, whole field, fit, centre, size presets).
- **One information panel below the field:** one ruled card with labelled rows, each in a fixed place: Legend, Speed or Heart rate bands (in those modes), Coverage or Spacing (in those modes), Accuracy, Not on field, Labels, Unavailable, Keys. Rows that change several times a second (Not on field, Labels) are always present and one line high, so nothing below them moves (keeps the revision 1 fix).
- **On a phone** (< 640 px) the field comes first and its toolbar follows it, so the field is on screen without scrolling. The tab order still reaches the toolbar first; this mismatch is limited to phones and accepted to keep the field visible.
- **Hover explanations:** every button, option, link and select says what clicking it does ("Isolate: hide everyone except #7 on the field (the roster still lists them)").
  - One global tooltip (`apps/web/src/components/Hints.tsx`) reads `data-tip`; any `title` is converted, so the browser's own tooltip never appears as well.
  - Shown after a 350 ms mouse hover, at once on keyboard focus (`:focus-visible`), and on a 500 ms touch long press (the click that would follow is cancelled, so a long press never changes anything).
  - It stays while the pointer is on the control or on the tooltip and closes on Escape (WCAG 2.2 SC 1.4.13). While shown, the control is described by it (`aria-describedby`). Shown by focus or touch, it never takes the pointer, so it cannot block the next tap.
  - Unavailable options say why ("Heart rate: not available now. No device in this session reports heart rate.").
- **Alternatives considered:** a collapsible options drawer (hides controls coaches use during play); native `title` tooltips (no keyboard or touch, slow, unstyled); a tooltip library (a dependency for ~150 lines).
- **Limitations:** on a 1366 × 900 laptop the toolbar pushes the bottom edge of the field slightly below the fold at Standard; Compact or scrolling shows it. The handle is for mouse and keyboard; on touch screens the presets are the way to resize. Tooltip texts are written by hand and must be kept in step with behaviour.

## D-035 — P05-M03 team analytics
- **Date:** 2026-12-12 · **Status:** Accepted (owner approved P05-M03, 2026-12-12: "Approved, continue")
- **Team summaries come from the same per-athlete window entries as the athlete history** (`packages/metrics/src/team.ts`, version `p05-m03`; `GET /v1/sessions/:id/team`, `GET /v1/team/sessions`). Nothing new is stored, so every summary can be traced to sessions, windows and devices. The statistics run in the browser from the shared package, so the API and the page cannot disagree. Alternative: server-side aggregates. Rejected for now: no measured need, and it would hide the per-athlete values the charts show.
- **Median, IQR and a distribution-free 95 % interval for the median** (order statistics, exact binomial rule; Campbell & Gardner 1988, Bland). This assumes nothing about the distribution, and its real coverage is shown. Below n = 6 there is no such interval, and the page says so rather than showing a narrower one. Alternatives: mean ± SD or a t-interval (assume normality, and are sensitive to one unusual athlete in groups of 3–8); a bootstrap (unstable at these n and not reproducible without a fixed seed). Measurement error between devices is not in the interval; the page says so and gives the published size.
- **Groups measured differently are split, never combined**, using the P05-M02 comparison groups. Each split has its own n.
- **Per-minute rates use measured time** (`coverage × window length`) and need at least 60 s. A drop-out does not lower a rate. Because rates depend on window length (Delaney et al. 2015, 2017), differing lengths get the same 20 % caveat as totals. The 60 s minimum is an assumption.
- **Position groups** are the live view's football groups (Backs, Receivers, OL, DL, LB, DB, Specialists). This is a project convention, not a published standard. Teams are the device team labels until P07 adds team records.
- **No ranking** (design guide §8): groups appear in a fixed order and athletes in roster order. Dots are identified only on hover. There is no comparison with other teams and no best/worst wording.
- **Across sessions**: one point per session and way of measuring, oldest first, with no fitted line. Caveats against the previous session:
  - window length more than 20 % different;
  - fewer than half as many athletes;
  - under 75 % of athletes in common, taken of the larger session so that additions count as well as losses;
  - no interval.
  
  The 12 newest sessions are read. The 75 % limit is an assumption.
- **Limitations:** synthetic data only; teams are exact-match labels; the 60 s, 75 % and 20 % limits are not validated; thresholds are the P05-M01 college-derived speeds.

## D-036 — P05-M04 explainable coaching observations
- **Date:** 2026-12-12 · **Status:** Accepted (owner approved P05-M04, 2026-12-12: "Approved, continue")
- **Observations come from six fixed, versioned rules** (`packages/metrics/src/observations.ts`, `docs/observations.md`), applied on request to the stored window values of a session (`GET /v1/sessions/:id/observations`). Four rules are about the data (no data, partial data, low sampling rate, partial heart rate), one about the group (summaries resting on fewer than 75 % of athletes), and one about efforts: peak sprint speed falling across the repetitions of one marked drill. Alternatives: statistical change detection or a learned model. Rejected: not explainable to a coach, not testable at a boundary, and the roadmap forbids invented causes and needs no AI.
- **Every observation carries its evidence** (the measurements, in SI units, with times) and links to where it can be seen: the athlete's timeline for that session (`/athletes/<id>?session=&window=`) or the window's metrics (`/sessions/<id>/metrics?window=`). Both pages gained these URL parameters.
- **What was not checked is reported**, rule by rule, with reasons (no drills, no data, partial data, low rate, too few sprints, no heart-rate sensor). Without this, an empty list would read as "nothing happened".
- **Sprint decline rule:** median peak of the later half of a drill's sprints is at least 5 % and at least 0.3 m/s below the earlier half. It needs 4 or more sprints, 90 % data coverage and at least 5 Hz. Medians of halves rather than a fitted slope, so one odd repetition does not decide the result and a coach can check it by eye. Both limits are assumptions; no published within-device error of peak speed was found.
- **Wording:** each observation is one sentence of what the data shows. Each rule also says what it does not mean. No cause, no fatigue, fitness, injury or medical language (a unit test checks the rule texts). There is no ranking; data observations are shown as tables in roster order.
- **Limitations:** synthetic data only; thresholds not validated; "comparable repetitions" relies on the coach's drill marks; only within-session rules (across-session changes are shown on the athlete page, P05-M02).

## D-037 — P06-M01 advanced replay
- **Date:** 2026-12-12 · **Status:** Accepted (owner approved P06-M01 with the design additions in `docs/design/replay.md` §6, 2026-12-12: "Approved, continue")
- **The replay uses the approved live field and its controls** (D-028, D-029, D-034): each device is shown as the live view would have drawn it at the playhead (`deviceViewAt` in `apps/web/src/lib/replay.ts`), so pan and zoom, modes, trails, filters, isolation, roster and detail work unchanged. The P01 walking-skeleton replay is replaced.
  - Alternative: a separate replay field. Rejected: two fields to keep in step, and coaches would learn two.
- **A compact replay endpoint, `GET /v1/sessions/:id/replay`**: columns, millisecond offsets, values rounded to 0.01 or 0.1, gzip from Node's zlib (no dependency). Measured: a 5-minute, 28-athlete 10 Hz session is 26.8 MB as `/trajectory`, 3.7 MB as columns and 0.87 MB gzipped; a 12-minute one no longer hits a row limit (66 MB and truncated before; 9.9 MB, 2.2 MB gzipped now). Limit 1,000,000 samples.
  - Alternative: thin the trajectory (`stepMs`). Rejected: replay would lose samples and sprint peaks.
  - Alternative: load windows of the session on demand. Deferred: not needed at the measured sizes; revisit for sessions over an hour (P10).
  - The rounding (1 cm, 0.01 m/s, 0.1°, 0.1 bpm) is far below the accuracy of any supported device; the full values stay in the database, `/trajectory` and the export.
- **Drills are segments by the metrics window rule** (`windowsOf`), so a drill means the same span in replay, metrics, team report and observations. Coach marks are ▲ on the strip and in a list; marks cannot be added in the replay.
- **Time range:** selected by dragging the strip, by Start here / End here, or by choosing a drill; kept in the URL (`from`, `to`). Playback, the slider and the charts keep to it; a jump outside it clears it.
- **Charts:** speed and heart rate in separate panels (never two axes) for the selected athlete or up to three compared ones; line pattern and direct label identify athletes (not colour); lime is the playhead. Long series are thinned by keeping each step's lowest and highest sample, never averaged. A table gives the values at the playhead and each athlete's highest value in the shown part.
- **Movement trails** gain a "Range" option (from the range start to the playhead). Trails and coverage use samples up to the playhead only.
- **Links:** observation cards open the replay of their drill with the athlete isolated and charted (`?drill=&focus=`).
- **Measured** (Docker production build, headless Chromium in the cloud container): 53–57 frames per second playing 28 athletes at 4× with trails and two charts; not measured on an iPad or Chromebook.
- **Not done:** editing marks in replay; loading parts of very long sessions; video synchronisation (no video in Kinetics).


## D-038 — P06-M02 spatial analytics
- **Date:** 2026-12-12 · **Status:** Accepted (owner approved P06-M02 with the design additions in `docs/design/spatial.md` §5, 2026-12-12: "Approved. Continue")
- **"Where accuracy permits" is three automatic rules, each shown on screen** (`docs/spatial.md`): heatmap squares are never narrower than the worst median reported accuracy in the group (5, 10 or 20 yd; 5 yd not offered when accuracy is unreported); spacing is withheld when any athlete's median accuracy is worse than 5 m or unknown, and otherwise every distance carries its possible error (sum of the two worst median accuracies); routes are drawn with a ± accuracy band. The limits are assumptions, stated as such.
  - Alternative: one fixed 5-yard grid (as the live coverage mode) with a warning. Rejected: on phone- and watch-class devices most of what a 5-yard square shows is error.
  - Alternative: smoothing positions before drawing. Rejected: it hides the error the band shows, and it would invent a path.
- **Per-athlete values from the server, group sums in the app.** `GET /v1/sessions/:id/spatial` returns per athlete: time, distance and high-speed distance per 5-yard square and per region, coverage, typical area, one stored position per second, and on request the route. The app sums any group (team, chosen athletes) without a new request, with the same functions the tests use (`groupGrid`, `groupRegions`, `groupSpacing` in `@kinetics/metrics`).
- **Each interval between two stored positions counts for the square of its midpoint**; its distance comes from speed (device or ±0.5 s from positions), as the P05-M01 distance, so position noise adds none. Gaps add nothing.
- **Regions:** 7 bands along the field × 3 across, divided by the high-school hash marks (NFHS: 53 ft 4 in from each sideline). Coarse enough (≥ 16 m) for every device that passes the 10 m accuracy gate.
- **Spacing snapshots:** one per second, the stored position nearest each second within half a second, never interpolated; a snapshot counts when at least 3 athletes and 75 % of the group are on the field (75 % as in D-035).
- **Routes are sent only for the athletes asked for** (at most 4): with 1 m noise at 10 Hz a route simplified to 25 cm keeps most points, and 28 routes made a 5-minute response 344 KB gzipped instead of 47 KB. Measured in `docs/spatial.md`.
- **Links:** replay ⇄ spatial keep the drill or time range (`start`, `end` device times) and the charted or drawn athletes. Spatial is linked from the replay, metrics, team report, observations and live views.
- **Not done:** smoothing, formation or play recognition, judgements of position, opponents or the ball, heatmaps across sessions.

## D-039 — P06-M03 digital playbook: play model, design direction and editor
- **Date:** 2026-12-12 · **Status:** Accepted. Direction chosen by the owner, 2026-12-12: "Go with your recommendation: whiteboard editor, card table, timeline lanes"; the production editor approved with P06-M03, 2026-12-12: "approve, continue".
- **Design direction (owner's choice):** one play editor with two views of the same unsaved play — **Field** (concept A, the whiteboard) with concept C's **timing lanes** as the playback panel under the field, and **Card** (concept B: assignment table and printable card). Switching views keeps unsaved changes, the selection and undo. The previews at `/playbook/plays/<id>/whiteboard | card | timeline` were removed; the editor is at `/playbook/plays/<id>` (`?view=card`). What was left out of C: its side panel (the Field inspector now has the assignment and motion lists instead) and its quiet field (the Field view keeps the turf field).
- **A play is a JSON document (`kinetics.play/1`) in a play frame**: metres, origin at the ball on the line of scrimmage, +x downfield, +y the offense's right (`docs/playbook.md`). It does not depend on where the ball is spotted; the hash is a field of the play. SI inside, yards at the display edge, as everywhere else.
  - Alternative: store plays in field coordinates. Rejected: every spot of the ball would be a different play, and mirroring and reuse would need conversions.
  - Alternative: a table per player and per point in PostgreSQL. Rejected for now: plays are read and written whole, a document is simpler to validate, version and export; collections and order are relational.
- **Planned movement only.** Each movement has a planned constant speed and a wait; motions end at the snap, routes and blocks start at it. Labelled "planned, not a measurement". No acceleration, reaction or ball model: it is a drawing of the plan, not a prediction.
- **Templates are starting points** (5 offensive formations, 3 defensive fronts, 15 named movements). Routes are named, not numbered, because route-tree numbering differs between teams.
- **Optimistic concurrency.** Every save names the version it replaces; a stale save gets 409 and the coach chooses to load the saved version or save a copy. Nothing is overwritten silently.
- **Changes through Next server actions**, which hold the development token on the server; the token never reaches the browser (as the Simulation Lab).
- **Three functional concepts on the same model** (A Whiteboard, B Play card, C Timeline), each a complete editor; recommendation: A as the editor, with B's table and print card as a second view and C's lanes as the playback panel. The owner chooses.
- **Touch targets in a dense drawing:** a tap reaches the nearest player within 22 px (as the live field, D-030), so linemen a yard apart stay reachable on a phone; keyboard users choose players as buttons and move them with arrow keys; every drag has a tap alternative (WCAG 2.2 SC 2.5.7).
- **Not done:** video, sharing with athletes, coverages and zones as shapes, version history, other sports' templates, comparison with recorded movement (P06-M04).

## D-040 — P06-M04 planned versus executed plays: alignment methods, reps and screens
- **Date:** 2026-12-12 · **Status:** Accepted. Approved by the owner with P06-M04, 2026-12-12: "Approved. Continue".
- **A rep is the coach's statement, helped by suggestions.** Snap time, ball spot and direction, and who wore which device are stored with the rep (`play_rep`); the app only suggests them. Every value can be changed (snap ±0.1/1 s, ball by hand a yard at a time, flip, each device), with a version check (409). The play's document and version are copied into the rep, so later edits to the play do not change past comparisons.
  - Alternative: detect plays automatically and compare them all. Rejected: without a ball sensor the snap is an inference; a silent wrong snap or assignment would produce confident, wrong comparisons.
- **Methods (`docs/execution.md`, sources checked 2026-12-12):** snap from the group's start after standing (no public method from player tracking alone was found; the NFL's tracking has the snap from the ball); Hungarian assignment (Kuhn 1955) on drawn-versus-recorded distances at the snap, +1.5 s and before motions; the ball spot as the least-squares translation (Arun et al. 1987, Umeyama 1991, rotation fixed by the field's axes up to a half turn, chosen from movement); comparison by distance to the drawn line and the closest approach to each drawn point, with time and direction.
  - Alternative: dynamic time warping or Fréchet distance as one similarity score. Rejected for coaches: a single score hides *where* and *when* the difference is, and grades athletes; plain distances with their possible error can be checked on the field drawing.
- **Accuracy gates the comparison.** Every distance is shown with its possible error (median `hAcc` + the fitted spot's) and marked when within it; players whose median accuracy is worse than 5 m are listed as not compared, with the reason. Nothing is interpolated; untracked players and opponents are not guessed; no ball, possession or outcome is shown.
- **Synthetic validation:** the simulator's `play` scenario (Simulation Lab, one synthetic athlete per drawn player) gives known answers; results at 10, 2 and 1 Hz are in `docs/execution.md` §6. Labelled synthetic; not evidence about real athletes.
- **Screens (additions within the approved Direction D, as P06-M01/M02):** "Plays run" (from the replay, the live session's menu and a lab run of a play): pick a play and a window (a drill, the session, or the replay's moment/range), find snaps, compare one. The rep screen: the drawing (dashed) over the stored positions (solid, with an accuracy band) with a time slider and moments, a player-by-player list (lined up, started, path, each drawn point), and an alignment panel. On phones the list stacks per player.
- **Not done:** automatic play recognition, ball tracking, video, coverages/reads/option routes, comparison across many reps (averages), export of comparisons.

## D-041 — P07-M01 organizations, accounts, roles, device credentials and audit
- **Date:** 2026-12-12 · **Status:** Accepted. Approved by the owner with P07-M01, 2026-12-12: "Approved. Continue". Details: `docs/security.md`, `docs/privacy-law.md`, `docs/design/accounts.md`.
- **Organizations own everything; isolation is checked per route.** Sessions, Lab teams/runs and playbook collections carry `org_id` (migration 008; earlier data goes to the first organization). Every route declares its access (`public`/`device`/`viewer`/`coach`/`admin`) and, for one object, how to find its owner; the API will not start with an undeclared route, and a test sweeps every route with another organization's ids. Another organization's object answers 404, audited.
  - Alternative: PostgreSQL row-level security. Deferred: stronger, but every query and the Lab's in-process work would need a per-request database role; recorded as a limitation, to revisit before multi-school hosting.
- **Accounts without email; three roles.** Username + password, viewer < coach < admin. No email keeps athlete- and coach-side data minimal and works on fully offline installs; recovery is by another administrator or the server CLI.
- **Passwords per NIST SP 800-63B-4 and OWASP:** at least 15 characters, no composition rules, no forced changes, a small blocklist (no breach corpus yet, a stated gap); scrypt N=2^17, r=8, p=1. Lockout: 10 failures per username in 15 min.
- **Cookie sessions, same origin.** HttpOnly, SameSite=Lax, Secure behind HTTPS; 7-day lifetime, 24 h idle; only digests stored. The web server forwards `/v1` (and the live WebSocket) to the API, so the cookie is first-party and the browser never needs the API's port. CSRF: Origin must be the site or `WEB_ORIGIN`. This replaces the loopback-only web actions and the shared `DEV_INGEST_TOKEN` (D-019, D-020 superseded in that part).
  - Alternative: bearer tokens in browser storage. Rejected: readable by any script on the page; cookies with HttpOnly are not.
- **Devices get their own credentials.** Registering a device returns a credential for that device in that session only, refused after the session ends; the phone publisher keeps it in memory, the simulator per device. API tokens (for tools) act as their creator, capped at the creator's role, expire (90 days default) and are shown once.
- **Access audit** of sign-ins, account and token changes, device authorizations, session start/end/export, athlete history reads, deletions and refused requests; never secrets; no IP addresses (minimization).
- **Law:** research in `docs/privacy-law.md`. No compliance claim; no real student data until the owner authorizes it.
- **Not done:** multi-factor sign-in, breached-password corpus, audit retention/export, athlete rosters and per-athlete access (P07-M02), retention and deletion controls (P10-M04), consent records (P07-M04), independent security review.


## D-042 — P07-M02 teams, seasons, rosters and session records
- **Date:** 2026-12-12 · **Status:** Accepted. Approved by the owner with P07-M02, 2026-12-12: "Approved. Continue". Details: `docs/teams.md`, `docs/design/teams.md`.
- **Organization = school or club; team → season → roster.** Teams have a free-text level (Varsity, JV, U14…) and a sport; seasons have calendar dates; practices and games are sessions of a season (`session.kind`, `season_id`, `opponent`). Nothing is football-specific beyond the default sport.
  - Alternative: a district → school → team hierarchy. Deferred: one organization per school keeps isolation simple; a district runs several.
  - Alternative: scheduled events separate from sessions. Deferred: a session is created when it starts; planning ahead is later work.
- **Athletes are identified by a school-controlled identifier, never email.** `roster_athlete` holds a school ID (letters, digits, `. _ -`; an `@` cannot pass), a display name and the synthetic flag, unique per organization and shared across seasons. No date of birth, contact, grade or medical fields. Because FERPA treats a student ID number as more sensitive than team participation (34 CFR § 99.3, from a search summary), the docs suggest a team-specific code where a school prefers not to store student numbers.
- **Synthetic only, in the data model.** Teams and roster athletes must be synthetic (API schema and database CHECKs) until the owner authorizes real student data, mirroring session purpose (D-017).
- **Device assignment binds at registration.** A device assigned to an active athlete on a season's roster is bound to that athlete when it registers in that season's practice or game (athlete id, name, jersey, first position, team name). The phantom simulator's device ids (`phantom-01`…) are what "fill with synthetic athletes" assigns, so simulations use rosters unchanged.
  - Alternative: the coach registers each device by hand per session. Rejected: error-prone; enrollment (P07-M04) will add QR codes and confirmation on top of this binding.
- **Attendance is recorded, never inferred.** No row = not recorded. A device in the session is shown separately and does not mark anyone present.
- **Substitutions are game-only records** (time, on, off). No rules checks of any kind (numbering, substitution, eligibility); jersey is 1–3 digits and may repeat. NFHS numbering facts were found only in search summaries (NFHS pages returned 403) and are recorded as unconfirmed.
- **Permissions:** viewers read; coaches change teams, seasons, rosters and records; only administrators delete an athlete's record. Reads of rosters and session records are audited, with ids but never names, school IDs or note text.
- **Not done:** per-team permissions, schedules, bulk import, per-athlete roster page, rules checks, deletion of an athlete's telemetry (P09-M03/P10-M04), real rosters (owner authorization; P07-M04 enrollment and consent).

## D-043 — P07-M03 venues, fields and GPS-to-field calibration
- **Date:** 2026-12-12 · **Status:** Accepted. Approved by the owner with P07-M03, 2026-12-13: "Approved, continue". Details: `docs/fields.md`, `docs/design/fields.md`.
- **Organization → venue → field.** A field is a rectangle of known kind and size: American football (fixed 120 × 53⅓ yd with end zones, NFHS), soccer (IFAB Law 1 ranges) or a custom area (10–300 m a side). Size cannot change after creation (it would invalidate the calibration); make a new field instead.
  - Alternative: arbitrary polygons. Deferred: every field Kinetics draws or analyses is a rectangle, and the field frame (D-006) is rectangular.
- **Calibration = corner A's WGS84 position + bearing of the length**, the same origin-and-bearing model sessions already used (D-006, D-020), so nothing downstream changes.
- **From corners: least-squares rigid fit (rotation + translation), closed form.** The 2-D case of Kabsch–Umeyama, in the same tangent-plane projection as `geoToField`, run twice so the projection matches at run time. Scale is reported, not fitted: the size is known, and a free scale would hide a wrong corner or a wrong size. Residuals per corner, RMS (null with two points) and a verdict against GPS.gov's typical smartphone accuracy (4.9 m).
  - Alternative: affine or similarity fit. Rejected for the reason above.
  - Alternative: one phone fix plus a typed bearing (the earlier model). Kept as "by hand", labelled unchecked.
- **Sessions copy the calibration** of the field they start on (`session.field_*`, plus `session.field_id`). Recalibrating or deleting a field never moves recorded positions; replay keeps its integrity.
- **Only American football fields can host sessions** until the coaching field, metrics and simulator draw other geometries (all assume 120 × 53⅓ yd). Soccer and custom fields are stored and calibrated, and every screen says sessions cannot use them yet. This is a stated limitation, not a hidden one.
- **Synthetic venues take synthetic positions only, real venues never do;** a real (developer-test) session cannot start on a synthetic venue. A synthetic session may use a real venue's field (synthetic athletes on a real place).
- **"Measure here"** uses the browser's Geolocation API on the coach's device: up to five fixes in 15 s, averaged; the reported accuracy is their median, not divided by √n (fixes seconds apart share most of their error). Disabled on synthetic venues.
- **Privacy:** a venue's location is the organization's information. No map tiles, geocoding or other third-party requests (a map background is deferred until it can be self-hosted). Audit records hold the calibration method, point count and verdict, never coordinates.
- **Bug fixed on the way:** `geoToField`/`fieldToGeo` did not wrap longitude, so a field across the antimeridian was placed half a world away. Found by the new GeographicLib test; longitudes are now wrapped to ±180°.
- **Not done:** sessions on soccer and custom fields; map background; survey-file import; per-session recalibration from athlete tracks; any rules certification of a field.

## D-044 — P07-M04 secure enrollment: invitations, session codes, consent records, disclosures, expiring credentials
- **Date:** 2026-12-13 · **Status:** Accepted. Approved by the owner with P07-M04, 2026-12-13: "Approved, continue". Details: `docs/enrollment.md`, `docs/design/enrollment.md`.
- **Two ways in, both without an account on the device.** An **invitation** (QR code + 8-character code; one person; single use; 5/15/60 min) and a **session code** (6 characters; many joins; each approved by the coach when a 4-digit number on the device matches the one on the coach's screen).
  - Alternative: one session code and self-selection without approval. Rejected: anyone with the code could join as anyone.
  - Alternative: a per-athlete permanent device pairing. Deferred to the native app (P08), where a device key can be held in the Secure Enclave.
- **Nothing is sent until the person confirms, on their device, who it is for and the tracking disclosure** (versioned text; the version and time are stored with the device's registration). Adult developer tests also need "I am an adult testing on myself".
- **Consent records**: a roster athlete's device is enrolled only while a current consent record exists (who gave it, how, from when, until when; synthetic for synthetic athletes). Withdrawal stops the athlete's devices at once. A participant's consent is recorded on the device. Kinetics records that consent exists; the school decides what is required; no legal compliance is claimed.
- **Device credentials expire** (default 12 h, `KINETICS_DEVICE_CREDENTIAL_HOURS`, 1–24) besides stopping at session end; coaches can remove a device; device ids are assigned by the server.
- **Codes:** 31-character unambiguous alphabet, unbiased random draw, stored as SHA-256 only, shown once; the QR code points to `/enroll#code` (fragment: never sent to servers or referrers, removed from the address at once); drawn locally with the `qrcode` package (MIT, ~1.5) — no third-party service. Failed attempts are rate-limited install-wide (60 per 10 min), following RFC 8628 §5.1's advice to size the limit to the code's entropy.
- **Synthetic stays synthetic.** Roster athletes are still synthetic only (D-042), so a phone enrolled in a synthetic session sends nothing and says so; real tracking through enrollment works in adult developer tests. The `/publish` recording panel is now a shared component used by both pages.
- **Not done:** hardware-bound device keys (P08), per-address rate limits (addresses are not recorded), printed invitation sheets, email/SMS invitations (no email is collected), legal review of the disclosure and consent model.


## D-045 — P08-M01 iPhone app architecture: Swift core tested on Linux, When-In-Use background sessions, Secure Enclave device keys
- **Date:** 2026-12-13 · **Status:** Accepted. Approved by the owner with P08-M01, 2026-12-13: "Approved, continue". Details: `docs/ios/architecture.md`; platform facts with sources: `docs/ios/research.md` (checked 2026-12-13).
- **No Xcode is available** to this project's cloud sessions (Linux; the owner's Mac is not offered to cloud sessions). So the app is split: **`ios/KineticsCore`, a Foundation-only Swift package** (wire format, enrollment codes and QR links, Core Location value mapping, recording stop rules, batch planning, HTTPS client) is built and tested on Linux in CI with the swift.org toolchain (6.4.3), including against this repository's API; the **app target** (SwiftUI and Apple frameworks behind small adapters) is thin and is built with Xcode from P08-M03. No iOS build is claimed.
  - Alternative: write the whole app now and leave it untested. Rejected: unbuilt code is not working functionality.
  - Alternative: keep the iPhone on the web `/enroll` page. Rejected for real use: browsers stop location in the background (P01-M04).
- **One contract, two test suites.** JSON fixtures in the Swift package are encoded by the Swift tests and validated by the server's zod schemas (`packages/telemetry/src/ios-contract.test.ts`); a change on either side breaks one suite. The Swift client is also run against a live API (`scripts/live-contract.sh`).
- **Minimum iOS 18.** `CLLocationUpdate.liveUpdates(.fitness)` + `CLServiceSession(.whenInUse)` + **`CLBackgroundActivitySession` started from the foreground** + `UIBackgroundModes: location`. **Always authorization is not requested**: Apple documents this path for When-In-Use apps, and it shows the system's location indicator. The app never stops updates itself while recording (stationary auto-pause resumes on movement; a stopped app is not relaunched).
- **Stopping is decided in tested code** (`RecordingGate`): the person's Stop, session ended, device removed or consent withdrawn (401/403), credential expiry on the device clock even offline, a malformed batch, or permission withdrawn. Server answers are handled exactly as the web publisher handles them. Once stopped, a credential never records again.
- **Measurement integrity on the phone:** Core Location's negative "invalid" values become null, never 0; software-simulated locations, approximate (reduced-accuracy) fixes, out-of-range and stale fixes are refused and counted, not sent. Real recordings are never marked synthetic.
- **Storage:** credential in the Keychain (`AfterFirstUnlockThisDeviceOnly`, not migrated); queued samples in one SQLite file with the default protection class (writable while locked after first unlock; `completeUnlessOpen` avoided because SQLite reopens its side files), excluded from backup, deleted once acknowledged. No HealthKit in the first version.
- **Scanning in the app; no universal links or custom URL scheme:** universal links require every domain in the app's signed entitlements, which arbitrary self-hosted school domains cannot be; a custom scheme can be claimed by any app. The QR's `https://…/enroll#CODE` link is parsed by the app and still opens the web page from the Camera app.
- **Device identity: Secure Enclave keys, not App Attest.** A P-256 key created at enrollment and used to sign telemetry binds the credential to the device without any Apple server. App Attest stays optional: it needs Apple's servers, a paid account, and is tied to Cyclebyte's Team ID, so forks and school-signed builds could not pass — at odds with open source and self-hosting. Server and wire changes for signed batches and a stationary marker are proposed for P08-M03/M04, not built.
- **HTTPS only** (loopback excepted for development). Consequence for self-hosting: phones need a publicly trusted certificate on a real domain (App Transport Security); to be documented in P10.
- **App Store:** facts recorded (review needs a live demo server and sample code; minors' privacy rules; guideline 5.1.2(i) wording on location is unclear for a location-recording app; privacy labels for school-run servers not addressed by Apple). **Developer account, demo server and submission need owner approval**; no compliance is claimed.
- **CI repairs found while adding the iOS job** (CI green again on 846e4ed, first time since P07-M01): the Docker smoke test had failed since P07-M01 because the simulator now needs a coach API token (the job now runs first-run setup and creates one); the accessibility test failed intermittently in CI on faded last-known values in the live table on light phone screens (opacity 0.55 → secondary text colour + italic, still labelled); the playbook editor showed "View only" to coaches while the account was loading (now nothing until the role is known, as `CoachOnly` does), which made a playbook e2e test fail intermittently in CI.

## D-046 — P08-M02 iPhone athlete app design: guided steps with a pass card and a full-screen recording state
- **Date:** 2026-12-13 · **Status:** Accepted. **Direction chosen by the owner 2026-12-13: "Go with your recommendation, continue"** (A as the base, C's recording state, B's pass card). The refined design (`/athlete-app/refined`, `docs/design/athlete-app-concepts.md` §7) approved by the owner with P08-M02, 2026-12-13: "Approved, continue". It is the design the iOS app builds on. Details: `docs/design/athlete-app-concepts.md`; research with 44 sources checked 2026-12-13: `docs/ios/athlete-design-research.md`.
- **Three working previews** of the whole workflow in a simulated iPhone, sharing one tested state machine (`apps/web/src/lib/athlete-flow.ts`): **A · Guided steps** (one question per screen, step bar, calm status screen), **B · Session pass** (a pass card carries the session; one review screen; receipt at the end), **C · Glance** (very large type; three short disclosure cards; full-screen recording states).
- **Common to all three, from the research:** When In Use only, never Always; disclosure shown on every join with "ask your coach or a parent"; the 4-digit number is compared, never typed; Stop is a large button with one confirmation (hold-to-stop was drafted for C and removed: it makes the privacy-protective action harder); every state has a glyph and words; the Lock Screen activity shows no heart rate or location; unavailable values are words, never 0.
  - Alternative: a single concept refined directly from the Direction D mockups. Rejected: the design process asks for three substantially different concepts.
  - Alternative: build the concepts in SwiftUI. Not possible: no Xcode is available to this project's sessions (D-045); the previews are web prototypes and say so.
- **Recommendation:** A as the base, with C's full-screen recording state and B's pass card for identity and the Lock Screen. The owner chose this recommendation on 2026-12-13 (see Status).
- **Found while designing:** readings still on an offline phone when the coach ends a session are refused by today's server (409 after the end). Uploading them needs a server change, proposed for P08-M04, not built.
- **Refinement after the choice:** adds a "waiting for GPS" state: nothing is recorded until the phone has a usable position, and the recording band and Lock Screen say so.

## D-047 — P08-M03 native recording: a tested engine in KineticsCore, a thin SwiftUI app, and Simulator tests on GitHub's macOS runners
- **Date:** 2026-12-13 · **Status:** Accepted. Approved by the owner with P08-M03, 2026-12-13: "Approved. Continue". Details: `ios/KineticsAthlete/README.md`, `docs/ios/architecture.md` §13.
- **The rules live in `RecordingEngine` (KineticsCore), not in the app.** It is a value type with explicit time, so every rule is tested on Linux:
  - It waits for GPS: nothing is recorded until a usable fix arrives. After 10 s without a fix it says "Position lost".
  - **Sampling, transmission and display are separate.** At most one sample per second is kept: Core Location's fitness updates are thinned, and only accepted samples get a `seq`. A batch is sent every 2 s, or sooner while catching up, with at most 100 samples per request. Only one request is in flight at a time. Retries back off from 2 s to 60 s.
  - While offline, up to 3,600 samples are kept in memory. When full, the oldest are dropped and counted.
  - Stops come from `RecordingGate`:
    - When the person stops, or location permission is withdrawn, the queue is still sent.
    - When the session ended, the credential was refused or expired, or the server rejected the data, the queue is discarded and counted. The server would refuse it anyway.
  - The person can leave before the upload finishes; what is left is counted on the receipt.
  - The next `seq` is persisted with the pass, so a continued recording never reuses a number. The server would treat a reused number as a duplicate.
  - An actor (`RecordingSession`) drives the engine with the HTTPS client, so Core Location callbacks and timers cannot race.
- **Real and synthetic never mix.**
  - A real iPhone records only real measurements, and only into a real session. Joining a synthetic demonstration session shows a note and no Start button.
  - The Simulator's locations are software-simulated. A Simulator build accepts them, labels every sample synthetic, and records only into a synthetic session. The server refuses mixed data anyway (`synthetic_mismatch`).
  - Alternative: a test-only switch that lets simulated fixes into real sessions. Rejected: synthetic data must always be labelled.
- **App (`ios/KineticsAthlete`, SwiftUI, iOS 18).**
  - The Xcode project is generated by XcodeGen from `project.yml` and is not committed, so diffs stay reviewable and there are no merge conflicts in `.pbxproj`.
  - Swift 6 language mode with the default actor isolation set to MainActor. Activity objects are marked `nonisolated(unsafe)` for the single update or end call: ActivityKit does not mark them Sendable.
  - Screens follow D-046 §7. The recording band reads, in priority order:
    - **! Waiting for GPS**
    - **! Recording · on phone**
    - **● Recording · ✓ Sent to your coach**
  - The recording screen also shows a large timer and status rows: position accuracy, connection, recorded, sent, not sent, battery, positions not used, Lock Screen state, and session.
  - Stop sharing asks for one confirmation.
  - The Lock Screen / Dynamic Island Live Activity carries only the state in words, the waiting count, the start time and a stale date (`RecordingActivityContent`, under 4 KB, tested).
  - Battery comes from `UIDevice`; a negative level is unknown and sent as null. Connection comes from `NWPathMonitor`.
  - The pass (credential, server, next `seq`) is kept in the Keychain with `AfterFirstUnlockThisDeviceOnly`, and cleared when recording stops or the person leaves.
  - Scanning uses VisionKit. Where it is unavailable, as in the Simulator, the app offers only the typed code.
- **Verification without a Mac: GitHub's macOS runners.** The repository is public, so the minutes cost nothing. The CI job `ios-app` (`macos-26`, Xcode 26.6, an iPhone 17 Pro simulator on iOS 26.5):
  1. Starts PostgreSQL and the API on the runner.
  2. Creates a synthetic session with an invitation (`scripts/ui-test-fixture.sh`).
  3. Plays a route with `simctl location`.
  4. Runs the unit and UI tests.
  5. Exports screenshots.

  The UI test types the code, confirms identity, agrees to the disclosure and answers the system's location prompt. It then starts recording, checks readings on the server, keeps recording with the app in the background (the server count must grow), and stops on its own when the coach ends the session.
  - Alternative: build XcodeGen in this Linux container. Refused by this environment's policy; not attempted again.
  - Alternative: wait for the owner's Mac. Kept for device testing only.
- **Not done or not claimed:**
  - No physical-device test. Background and locked-screen behaviour, accuracy and battery use on a real iPhone are unmeasured.
  - The Live Activity request succeeded in the Simulator ("Lock Screen · Shown"), but it was not visible in the background screenshot. Its appearance on a Lock Screen is unverified.
  - The queue lives in memory: readings are lost if iOS ends the app, and there is no background relaunch (P08-M04).
  - Readings waiting when the session ends are refused by the server and counted as not sent (P08-M04 proposal).
  - Signed telemetry (Secure Enclave key) and a stationary marker are not built.
  - Heart rate is P08-M05.

## D-048 — P08-M04 offline synchronization: a journal file on the phone, recovery after the app is ended, and late upload of readings measured before a session ended
- **Date:** 2026-12-13 · **Status:** Accepted. Approved by the owner with P08-M04, 2026-12-13: "Approved, continue". Details: `docs/ios/architecture.md` §14, `ios/KineticsAthlete/README.md`.
- **Persistent local recording: `RecordingJournal` (KineticsCore), two files, not SQLite.**
  - `state.json`: counters, next `seq`, stop reason, credential expiry. Replaced atomically (write, then rename).
  - `queue.jsonl`: one line per change, appended: `{"a":sample}` when recorded, `{"r":[seq…]}` when sent or dropped. Replaying the lines gives exactly the readings still waiting. When removal lines outnumber waiting readings (and at least 600 have accumulated), the file is rewritten with only the waiting readings.
  - A line cut short by a crash is skipped and counted ("N readings could not be read back"), never fatal. The next `seq` is the larger of the saved one and the highest `seq` in the file, so no number is reused even if the snapshot was not written.
  - `RecordingSession` writes after every change (recorded, sent, dropped, stopped), so at most the reading being written is lost.
  - Measured on Linux: 250 bytes per reading on disk.
  - Alternative: SQLite (D-045 §6 planned it). Rejected for now: Foundation only keeps the whole store tested on Linux, no WAL side files (which `completeUnlessOpen` would forbid while locked), no dependency, and the access pattern is append-and-replay. Revisit if queries over stored readings are ever needed on the phone.
- **Data protection.** The files are in `Application Support/Recording`, excluded from backups, written with `completeUntilFirstUserAuthentication` (encrypted until the first unlock after a restart; then readable while locked, which background recording needs). They are erased when the upload is done, when the person leaves, on Reset, and when a recording stops for a reason the server would refuse. The pass stays in the Keychain (`AfterFirstUnlockThisDeviceOnly`) until the upload is done, so an interrupted upload can finish.
- **Storage limit.** At most 43,200 readings wait on the phone (12 hours at 1 Hz, the maximum credential lifetime): about 11 MB. Beyond that the oldest are dropped and counted as "Not sent". The recording screen shows the space used ("Kept on phone") and any write failure.
- **Recovery after interruption.** When the app starts with a valid pass and a journal for the same session and device:
  - a recording that had not stopped continues by itself (Core Location, the background session and the Live Activity start again), with a visible note "Continued after the app was closed" and the Stop control;
  - one that had stopped only finishes its upload;
  - one whose credential expired meanwhile is stopped and its readings discarded and counted.
  - Not claimed: that iOS relaunches the app by itself after it was ended. The app continues when it is next opened; background relaunch is unverified.
- **Batched uploads, retry, duplicates** (from P08-M03, kept): batches of at most 100, one in flight, backoff 2–60 s, oldest first; the server's `(device, seq)` key makes a resend after an unanswered request a counted duplicate.
- **Late upload after the session ended (server change).**
  - Before: any batch after the end got 409 and the phone discarded everything waiting, including readings measured during the session while offline.
  - Now: after the end, `POST /v1/telemetry` stores the samples whose device time is at or before `endedAt` and answers 202 with `sessionEnded: true` and `afterEnd` (the number refused). If none are left, 409 `session_ended` as before. Nothing is published to the live stream after the end.
  - The phone stops recording at once on the first such answer, uploads the rest, and counts readings measured after the end as not sent. The band says "Your coach ended the session" with "Those measured before the end are still uploaded".
  - Limitation: the cutoff trusts the device clock (as every sample time does); the existing 10-minute future-time check still applies. Tracking still ends when the session ends: nothing measured after the end is stored.
  - The web phone tracker and phantom devices stop on the new 202 as they did on 409.
- **Synchronization progress.** "Uploading X of Y readings" / "All N readings uploaded" (`RecordingText.upload`) while finishing, besides the connection row and the Live Activity.
- **Verification.** Linux (`swift test`), the live API (`live-contract.sh`, including restore from disk and late upload), server and simulator vitest, and the iOS Simulator on GitHub's macOS runners, where the UI test ends the app mid-recording, opens it again and checks new readings arrive in sequence. Not on a physical device.
  - Two earlier Simulator runs timed out launching or activating the app before any of its code was involved; the passing run changed only logging. Treated as runner flakiness; the job now keeps the app's log and the system's launch messages.

## D-049 — P08-M05 heart-rate straps: the standard Heart Rate Service, rules in KineticsCore, a simulated strap for the Simulator
- **Date:** 2026-12-13 · **Status:** Accepted. Approved by the owner with P08-M05, 2026-12-13: "Approved. Continue". Sources: `docs/ios/bluetooth-research.md` (checked 2026-12-13). Details: `docs/ios/architecture.md` §15.
- **Only the documented Bluetooth SIG Heart Rate Service (0x180D)** is supported, as D-011 chose. No vendor SDKs or proprietary protocols. Battery Service (0x180F) and Device Information (0x180A) are read when present.
- **Decoding and rules in KineticsCore (Linux-tested), not in the app.**
  - `HeartRateMeasurement`: flags, 8- or 16-bit values, sensor contact, energy expended, RR intervals (1/1024 s), little-endian; short values rejected and counted.
  - A reading is used only with contact (or no contact sensing) and within 20–260 bpm (the server's range). A strap sending 0 without contact gives no heart rate, never 0.
  - A reading older than 3 s is not attached to a sample. Each sample's `source.hr` is `ble.hrs`; the Simulator's is `simulated.hrs` and only goes into synthetic sessions.
  - `HeartRateStrap` holds discovery (sorted by signal, dropped after 15 s unheard), connection, capability detection (which characteristics exist and can notify or be read; contact, energy and RR learned from the first notifications), reconnection, Bluetooth off or not allowed, and forgetting.
  - Reconnection: after a loss, a pending Core Bluetooth connect (it does not time out, so it completes when the strap is back in range); after a failed attempt, retries at 2, 4, 8 … 30 s.
  - **No Bluetooth link outside a session.** The chosen strap is remembered on the phone (identifier and name, in UserDefaults) but connected only while joined or recording; it is disconnected when the session ends or the person leaves.
  - Alternatives: rules in the Core Bluetooth adapter (untestable without hardware), or a heart-rate-only screen without the core (no Linux tests). Rejected.
- **App.** `CoreBluetoothStrapRadio` only moves events and bytes and carries out commands. It uses state restoration and `bluetooth-central`, so iOS may relaunch the app for a strap event after ending it (not after a force-quit) [A6]. Bluetooth permission is asked only when the person opens the strap screen. The strap screen lists nearby straps by name and signal in words, shows live bpm, body location, strap battery and maker, and has "Stop using this strap". A heart-rate row on the pass and on the recording screen opens it. The Live Activity still carries no heart rate.
- **Enrollment capability.** The iPhone app now declares `hr: true` ("can provide heart rate"), so the coach sees "no reading" rather than "no sensor" when no strap is connected. Alternative: a capability update after pairing. Deferred: it needs a new device endpoint and live updates for little gain.
- **The iOS Simulator has no Bluetooth [A9].** Simulator builds use `SimulatedStrapRadio`: one strap nearby that sends standard Heart Rate Measurement bytes (from `SimulatedStrap`, a smooth synthetic curve), body location and battery through the same rules. It is labelled synthetic on screen and in `source.hr`. The UI test makes it go out of range once to check reconnection.
- **Not stored:** RR intervals and energy expended (shown as capabilities only), strap battery (shown to the athlete only). Adding them needs schema and metrics work and a sports-science definition first.
- **Not done or not claimed:** no real strap and no physical iPhone. Compatibility with any specific strap model, range, connection time, reconnection on a field and battery effect are unmeasured. The Core Bluetooth adapter is compiled and its rules are tested, but its behaviour with real hardware is untested.

## D-050 — P08-M06 affordable hardware: standard Bluetooth heart-rate sensors first; no team-pod integrations; no purchases yet
- **Date:** 2026-12-13 · **Status:** Accepted. Approved by the owner with P08-M06, 2026-12-13: "Approved. Continue". The strap purchase was not separately approved. Details and sources: `docs/hardware.md` (checked 2026-12-13).
- **Classification.** Every device gets one status: physically verified, simulator tested, documented candidate, experimental, unsupported or unknown. **No device is physically verified.** Prices are list prices seen on a named page on a date; facts from search summaries are marked weak.
- **Heart rate.** Thirteen sensors researched, from about $35 (CooSpo H6, sale price) to about $105 (Polar H10, Verity Sense). Three are documented candidates for the P08-M05 client because the manufacturer names the Bluetooth Heart Rate Service: Polar H10, H9 and Verity Sense. Eight other Bluetooth straps and arm bands are leads ("Unknown (lead)"): their makers say only "Bluetooth" or list apps. Two have no manufacturer page. Only Verity Sense documents the Battery Service; Polar warns that Verity Sense can report a non-zero heart rate when not worn. ANT+-only sensors are unsupported (no ANT+ on iPhone). (Revised 2026-12-14 for audit findings #253–#267, P08-R01.)
- **Positioning.** External Bluetooth GPS receivers (Garmin GLO 2 about $120) are experimental: they may reach apps through Core Location, Garmin's manual says not all mobile devices support 10 Hz, field benefit is unmeasured, and Kinetics records at most about one position per second regardless. Five team tracking systems (STATSports APEX Athlete Series, Catapult One, PlayerData EDGE, Hudl Titan: unsupported; Polar Team Pro: experimental) have no documented live interface for other software; several need memberships or leases. Polar Team Pro streams live only to its own iPad app; its post-session REST API is noted as a possible future import. Kinexon is a vendor-level UWB anchor system, excluded. RTK equipment ($259.95 bare board to $739.95 ready-made at SparkFun list prices, 2026-12-14, excluding corrections; needs corrections; not wearable) is experimental and suited, if at all, to surveying field corners. (Revised 2026-12-14 for audit findings #253–#267, P08-R01.)
- **Recommendation, not a decision to spend:** a first physical test with one CooSpo H6 and one Polar H10, one at a time, by an adult in non-contact outdoor training, after the owner approves the purchase. A quantitative comparison between straps is deferred (the client records one strap at a time). (Revised 2026-12-14 for audit findings #253–#267, P08-R01.)
- **Safety and rules.** No manufacturer guidance for collision sport was found. NFHS's medical-device statement says general-fitness *software* is not a medical device; it does not classify fitness *hardware* (it lists heart monitoring equipment among medical-device examples), so a fitness strap's classification is unresolved. For medical devices in competition it requires padding under the uniform, notification of the official, and possibly state association approval. Whether any strap may be worn in games is not established; schools must ask their state association. Kinetics makes no claim of legality in competition. (Revised 2026-12-14 for audit findings #253–#267, P08-R01.)
- **Alternatives considered:** integrating a team-pod vendor (rejected: lock-in, subscriptions, no open live data); recommending a single "best" strap without testing (rejected: no physical verification).

## D-051 — P08-M07 Apple Watch: a watch workout mirrored to the iPhone, rules in KineticsCore, strap preferred
- **Date:** 2026-12-13 · **Status:** Accepted. Approved by the owner with P08-M07, 2026-12-13: "Approved. Start with the issues, resolve them all." Sources: `docs/ios/watch-research.md` (checked 2026-12-13). Details: `docs/ios/architecture.md` §16.
- **Live, not historical.** Heart rate in the iPhone's Health store arrives from the watch by sync, which Apple says is not real time and does not stream [W23][W24]. Kinetics does not query Health. Live values come from a Kinetics watch app running a HealthKit workout session (`americanFootball`, outdoor), whose live builder reports heart rate about every 5 s (Apple DTS guidance, not a specification [W5]).
- **Transport: workout mirroring** (watchOS 10 / iOS 17). The watch mirrors its session to the iPhone; both sides exchange small versioned JSON messages (`WatchMessage`: heart rate with its measurement time, started, ended with a reason, stop). WatchConnectivity is used only to learn whether a watch is paired and the app installed. Alternative: WatchConnectivity messages — rejected: the iPhone cannot wake the watch app, and Apple suggests mirroring for workout apps [W22][W23].
- **Start and stop.** The athlete chooses "Use my Apple Watch" on the heart-rate screen (express permission; the screen says where the value goes). In a session (joined or recording) the iPhone asks HealthKit to launch the watch app into the workout (`startWatchApp`); outside a session it sends `stop`, and a workout that arrives outside a session is stopped at once. The watch also stops on its own Stop button and after 4 hours. A start the watch does not answer within 45 s is shown as a failure with "Start on the watch again"; there is no automatic relaunch.
- **Rules in KineticsCore (Linux-tested):** `WatchMessage`, `WatchWorkout` (watch end), `WatchHeartRate` (iPhone end), `HeartRateSources.pick`, `WatchText`. A watch value is used for 12 s after it arrives, only if measured no more than 17 s before and not more than 5 s in the future (clock difference), and only within 20–260 bpm; a late batch is not attached to later readings. Source labels `watch.hk`, or `simulated.watch` from the watchOS Simulator.
- **The strap is preferred** when both have a current value (beat-by-beat, chest); otherwise the watch; otherwise none (never 0).
- **Health app.** The finished workout is saved to the athlete's own Health app, as Apple asks workout apps to save or offer to save [W2]; Kinetics does not read it.
- **HealthKit rules.** Heart rate leaves the phone only to the school's Kinetics server for the session the athlete joined, after the athlete's choice in the app; no advertising, no iCloud. An App Store release would need a privacy policy [W19] (App Store publication needs owner approval).
- **Not verified:** no iPhone or Apple Watch has been used. Workout mirroring does not run in the Simulator (Apple DTS, 2024 [W25]), so the iPhone–watch link has never carried a value. Battery effect, delivery delay while the iPhone app is in the background, and reading quality during football movement are unmeasured. A consumer watch is never recommended for contact drills.

## D-052 — P08-R01 audit remediation: concurrency, integrity, security, iOS lifecycle and verification decisions
- **Date:** 2026-12-15 · **Status:** Accepted. Approved by the owner with P08-R01, 2026-12-15: "approved. close all resolved issues and merge pr's". Details: `docs/audit/remediation.md`, `docs/audit/lead-notes.md`, `docs/audit/batches/*.md`.
- **Advisory lock keys in use (PostgreSQL `pg_advisory_xact_lock`):**
  - `7310424` — play-rep capacity per session (`#83`, `server-03`).
  - `7310425` — playbook collection and play capacity per organization (`#59`, `server-03`).
  - `7310440` — team/season/roster/note/substitution capacity under concurrent writers (`#120`, `server-04`).
  - `7310441` — venue capacity per organization (`#136`, `server-05`); field capacity per venue uses `FOR NO KEY UPDATE` on the venue row.
- **Database migrations added (`012`–`016`):**
  - `012_session_participants.sql`: frozen `session_participant` snapshots at session end (`#106`) and removal of orphaned attendance on team/season delete (`#107`).
  - `013_concurrency_and_consent.sql`: optimistic concurrency revisions on teams, seasons, rosters, venues, fields and calibrations (409 on stale writes), stable `team_id` grouping, UTC consent dates and overlap/supersede rules (`server-02`).
  - `014_lab_run_elapsed.sql`: transactional `closeRun` and simulation-time `"now"` for Lab analytics (`server-03`).
  - `015_device_replacement.sql`: partial unique index on active session devices (`replaced_at` / `replaced_by`, 409 `device_replaced`) so a removed device keeps its history while a replacement can be enrolled (`#154`, `server-05`).
  - `016_lab_member_ids.sql`: stable synthetic Lab member ids (`mbr_…`) and run lineages (`lin_…`) so unrelated Lab rosters do not collide on `syn-athlete-NN` (`#272`, `server-05`).
- **Server consistency, concurrency and security:**
  - Every mutating change commits atomically with its audit event (`#87`); CSV/JSON exports and venue/field reads run in `REPEATABLE READ READ ONLY` snapshots (`#7`, `#134`, `#137`); session start takes `FOR SHARE OF f` on its field (`#135`).
  - First organization over pre-existing data must claim it explicitly (`--claim-existing` / `claim-org`), otherwise `unclaimed_data` (`#85`); Docker images run as non-root with `node`-owned files.
  - Lockout counts failed attempts only with `retry-after` and scope; setup code length is 12–40 chars; `export_end` is audited; practices and games require a season; roster binding accepts roster athletes only; route-by-route isolation matrix covers all routes (`server-04`).
  - Live WebSocket subscriptions are bound to auth (closed `4401` on revoke/expiry, rechecked every 60 s); stale/offline uses measurement age with clock offset ≤ 10 s (`server-03`).
  - Ended sessions expire their open enrollment codes and waiting requests (`reason: "session_ended"`, `#156`); active enrollment work is always listed ahead of keyset-paged history (`#160`); consent states distinguish `current`, `scheduled`, `expired`, `superseded`, `withdrawn` with scheduled-only withdrawal (`#162`); enrollment lookup/claim uses the transaction's own connection (`#164`).
  - `GET /v1/sessions` supports `state=all|active|ended` and keyset cursor paging so every active session stays visible while ended sessions page newest-first (`#278`).
- **Metrics, packages and provenance:**
  - `speed.max` v1 exact best 1 s window; per-window speed-source classes kept separate; `1e-9` threshold tolerance; unknown ball-spot error withholds distances; `no_bearing` when `spreadRatio < 0.1`; shared `fitPlacement` with `expectFit` / 409 `fit_changed`; spatial budget capped at 1,296,000 athlete-steps (`packages-01`, `packages-02`, `server-03`).
  - Single heart-rate provenance policy (`hrProvenance`) shared across live, replay, history and team reports; `simulated.*` sources always classify as synthetic (`#273`).
- **Web coaching app, phone tracker and athlete-app previews:**
  - Live "last known" banner on stream loss; drafts preserved in `sessionStorage` and locked while saving; app never silently picks a replacement athlete or field; school IDs never reach the phone; viewers receive no enrollment screen (`web-01`–`web-05`, `docs-misc`).
  - Phone tracker checks Geolocation availability before Start, separates waiting-for-fix from recording, drains pre-end batches after stop/session end, and accounts for every reading (`#161`, `#236`).
  - Enrollment refresh uses `SnapshotGate` to discard stale reads (`#163`); athlete-app previews unify join-request copy (`JOIN_REQUEST_TEXT`, `#198`), enforce code/server validation (`#192`), offline queuing and held coach decisions (`#193`), GPS-search honesty (`#194`, `#195`), pass-expiry accounting (`#191`), focus-trapped modals (`#197`) and 320 px wrapping (`#196`).
- **iOS app and KineticsCore:**
  - Single `send-outcomes.json` decision table shared by web and native; `RecordingSession` single owner with `DurableRecordingState` in Keychain and per-recording journal directories; `GET /v1/device/session` checked at Start and every 30 s idle; disclosure updated to `2026-12-14` (`disclosure_changed` for older clients); approximate location stops recording (`permissionWithdrawn`); heart rate matched to fix measurement time; strap ready only after subscription confirmation; Swift toolchain verified by pinned SHA-256 and signature before extraction (`ios-01`–`ios-05`).
  - Stop sharing confirmation uses `.alert` instead of `.confirmationDialog` so iOS 26 popovers never hide "Keep recording" (`#203` CI follow-up), and the strap-searching `Label` combines its children into one accessibility element (`#247` CI follow-up).
- **Test infrastructure (`#102`, `#277`):**
  - E2E API and web host/port configuration lives in one module (`e2e/tests/endpoints.ts`), allowing isolated runs on alternate ports without source edits (`#102`).
  - The accessibility matrix (`e2e/tests/a11y.spec.ts`) runs as five independent per-viewport test cases that flush incremental results and attach partial progress (including any unfinished screen on timeout) in `finally` (`#277`).
- **Separate parallel branch:** 28 Low/Medium issues (`#12, #22, #30, #31, #44–#47, #63–#65, #84, #104, #105, #125–#128, #145–#147, #166, #167, #199, #200, #238, #275, #276`) are tracked in separate PR #281 (`gemini/p08-r01-audit`).

