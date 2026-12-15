# ROADMAP — Kinetics by Cyclebyte

Authoritative roadmap. Execute **only one explicitly authorized milestone at a time** (see CLAUDE.md).
Every milestone ends with a completion report and **STOP — wait for owner approval**.

Statuses: Not started · Authorized · Researching · In progress · Testing · Blocked · Awaiting owner approval · Approved and completed · Deferred.
"Acceptance criteria" marked *(derived)* were not spelled out in the original specification; they restate the milestone requirements as verifiable checks and may be revised by the owner.

## Status overview

| ID | Title | Status | Owner approval |
|---|---|---|---|
| INIT | Repository initialization (project-management files) | Approved and completed | Approved 2026-12-11 |
| P00-M01 | Initial domain discovery | Approved and completed | Approved 2026-12-11 |
| P01-M01 | First live athlete | Approved and completed | Owner, 2026-12-11 |
| P01-M02 | Multi-athlete telemetry | Approved and completed | Owner, 2026-12-11 |
| P01-M03 | First recorded replay | Approved and completed | Owner, 2026-12-11 |
| P01-M04 | Early iPhone proof of concept | Approved and completed | Owner, 2026-12-11 (physical iPhone test deferred by owner) |
| P02-M01 | Visual research | Approved and completed | Owner, 2026-12-11 |
| P02-M02 | Three functional design concepts | Approved and completed | Owner, 2026-12-11 (selected A + B) |
| P02-M03 | Design refinement | Approved and completed | Owner, 2026-12-11 |
| P03-M01 | Deterministic phantom devices | Approved and completed | Owner, 2026-12-11 |
| P03-M02 | Realistic American football movement | Approved and completed | Owner, 2026-12-11 |
| P03-M03 | Synthetic physiology | Approved and completed | Owner, 2026-12-11 |
| P03-M04 | Simulation Lab | Approved and completed | Owner, 2026-12-11 |
| P04-M01 | Live coaching experience | Approved and completed | Owner, 2026-12-11 |
| P04-M02 | Field interactions | Approved and completed | Owner, 2026-12-11 |
| P04-M03 | Visual and accessibility review | Approved and completed | Owner, 2026-12-11 |
| P05-M01 | Foundational metrics | Approved and completed | Owner, 2026-12-11 |
| P05-M02 | Individual athlete analysis | Approved and completed | Owner, 2026-12-12 |
| P05-M03 | Team analytics | Approved and completed | Owner, 2026-12-12 |
| P05-M04 | Explainable coaching observations | Approved and completed | Owner, 2026-12-12 |
| P06-M01 | Advanced replay | Approved and completed | Owner, 2026-12-12 |
| P06-M02 | Spatial analytics | Approved and completed | Owner, 2026-12-12 |
| P06-M03 | Digital playbook | Approved and completed | Owner, 2026-12-12 |
| P06-M04 | Planned versus executed plays | Approved and completed | Approved by owner, 2026-12-12 |
| P07-M01 | Organizations and security | Approved and completed | Owner, 2026-12-12 |
| P07-M02 | Teams and sessions | Approved and completed | Owner, 2026-12-12 |
| P07-M03 | Field configuration | Approved and completed | Owner, 2026-12-13 |
| P07-M04 | Secure enrollment | Approved and completed | Owner, 2026-12-13 |
| P08-M01 | iOS architecture | Approved and completed | Owner, 2026-12-13 |
| P08-M02 | iOS application design | Approved and completed | Owner, 2026-12-13 |
| P08-M03 | Native telemetry recording | Approved and completed | Owner, 2026-12-13 |
| P08-M04 | Offline synchronization | Approved and completed | Owner, 2026-12-13 |
| P08-M05 | Bluetooth sensor integration | Approved and completed | Owner, 2026-12-13 |
| P08-M06 | Affordable hardware research | Approved and completed | Owner, 2026-12-13 |
| P08-M07 | Apple Watch integration | Approved and completed | Owner, 2026-12-13 |
| P08-R01 | Audit remediation (GitHub issues #2–#277) | Awaiting owner approval | Authorized 2026-12-13; PR #282 (249 issues, CI green) + PR #281 (28 issues) |
| P09-M01 | Session reports | Not started | — |
| P09-M02 | Longitudinal development | Not started | — |
| P09-M03 | Data portability | Not started | — |
| P10-M01 | Local and cloud deployment | Not started | — |
| P10-M02 | Performance benchmarking | Not started | — |
| P10-M03 | Resource optimization | Not started | — |
| P10-M04 | Reliability and recovery | Not started | — |
| P11-M01 | Project naming | Not started (name chosen by owner: D-015) | — |
| P11-M02 | Website design research and concepts | Not started | — |
| P11-M03 | Public website | Not started | — |
| P11-M04 | Interactive public demonstration | Not started | — |
| P11-M05 | Demonstration isolation | Not started | — |
| P12-M01 | Universal integration protocol | Not started | — |
| P12-M02 | Hardware compatibility directory | Not started | — |
| P12-M03 | Documentation | Not started | — |
| P12-M04 | Open-source licensing | Not started | — |
| P13-M01 | Sport-independent architecture | Not started | — |
| P13-M02 | Soccer | Not started | — |
| P13-M03 | Internationalization | Not started | — |
| P13-M04 | Future sport readiness | Not started | — |
| P14-M01 | Security audit | Not started | — |
| P14-M02 | Privacy audit | Not started | — |
| P14-M03 | Engineering audit | Not started | — |
| P14-M04 | Design and accessibility audit | Not started | — |
| P15-M01 | Pilot preparation | Not started | — |
| P15-M02 | Physical validation and release readiness | Not started | — |

Dependencies default to "previous milestone approved" unless listed otherwise.

---

## Preliminary engineering targets (not verified claims — benchmark and report actual results)
- 50 simultaneous athletes per session.
- Configurable 1–10 Hz positioning where hardware permits; phantom device testing up to 20 Hz.
- Live display latency < 1 s on a healthy local network.
- Basic server deployment < 1 GB RAM (excluding development tooling).
- Smooth visualization of 50 moving athletes.
- Zero mandatory paid services. Reproducible Docker Compose deployment.
- Recoverable network interruptions. Persistent historical recording.
- Local-network operation without mandatory internet where technically supported.

---

## Repository initialization (INIT)
- **Status:** Approved and completed · **Approval:** Owner, 2026-12-11
- **Requirements:** Inspect the repository. Create `CLAUDE.md` (≤ ~150 lines), `ROADMAP.md` (complete roadmap), `DECISIONS.md`, `NEXT.md`. A future agent must be able to resume from these files alone.
- **Acceptance criteria:** Four files exist; CLAUDE.md contains mission, principles, engineering rules, stack, platform boundaries, privacy, safety, milestone approval and design approval processes; ROADMAP.md contains every phase and milestone; NEXT.md names the authorized milestone and next task.

---

## PHASE 0 — Focused research

### P00-M01 — Initial domain discovery
- **Status:** Approved and completed · **Approval:** Owner, 2026-12-11 · **Depends on:** INIT
- **Requirements:**
  - Research ~10–15 high-value verified sources covering: Catapult, STATSports, PlayerData, Polar Team Pro, Hudl, relevant open-source projects, American high school football coaching workflows, scientifically defensible performance metrics, iPhone GPS capabilities, affordable Bluetooth heart rate sensors, student privacy, wearable safety.
  - Determine what coaches need before, during and after training.
  - Identify capabilities available from existing iPhones vs. those requiring additional hardware.
  - No commercial revenue research.
  - Create only `docs/architecture.md` and `docs/metrics.md` (plus the four core files).
  - Document actionable findings, sources, limitations and the initial architecture.
  - Present research and proposed walking skeleton.
- **Acceptance criteria:**
  - [x] Research is documented.
  - [x] Sources and assumptions are distinguished.
  - [x] Initial architecture is defined.
  - [x] Foundational metric limitations are understood.
  - [x] Privacy and safety constraints are identified.
  - [x] ROADMAP.md contains the complete project roadmap.
  *(Checked by the implementing agent; the owner approved the milestone 2026-12-11.)*

---

## PHASE 1 — Walking skeleton

### P01-M01 — First live athlete
- **Status:** Approved and completed · **Approval:** Owner, 2026-12-11 · **Depends on:** P00-M01
- **Requirements:** One virtual athlete; one phantom device; one American football field; one HTTP ingestion endpoint; PostgreSQL persistence; WebSocket streaming; one browser displaying the moving athlete. The virtual device transmits at 1 Hz through the actual backend. Deliberately simple SVG field.
- **Acceptance criteria:**
  - Local startup succeeds.
  - Telemetry reaches the API.
  - Measurements are persisted.
  - WebSocket delivers updates.
  - The athlete visibly moves.
  - Recorded movement can be retrieved.
  - At least one automated end-to-end test verifies the pipeline.
- Present a working preview. STOP.

### P01-M02 — Multi-athlete telemetry
- **Status:** Approved and completed · **Approval:** Owner, 2026-12-11 · **Depends on:** P01-M01
- **Result:** see D-018 and `docs/telemetry-schema.md`. Screenshot: `docs/screenshots/p01-m02-squad.png`.
- **Requirements:** Expand to 22 phantom athletes. Versioned telemetry schema supporting: device and athlete identifiers; session identifiers; UTC timestamps; sequence numbers; geographic and local coordinates; position accuracy; speed and heading; optional heart rate; optional battery; device capabilities; connection state; measurement provenance. Handle missing, invalid, duplicate, delayed, out-of-order and stale measurements.
- **Acceptance criteria:**
  - All athletes appear through the real telemetry pipeline.
  - Missing values do not break rendering.
  - Invalid packets are rejected.
  - Duplicate packets do not distort measurements.
  - Disconnected devices become visibly stale.
- STOP.

### P01-M03 — First recorded replay
- **Status:** Approved and completed (owner, 2026-12-11) · **Depends on:** P01-M02
- **Result:** see NEXT.md and D-019. Screenshots: `docs/screenshots/p01-m03-*.png`.
- **Requirements:** Session start and stop; persistent trajectories; playback; pause; timeline scrubbing; playback speed controls.
- **Acceptance criteria:** Replay positions correspond to stored telemetry; replay survives browser refresh; start/stop/play/pause/scrub/speed all function against persisted data *(last item derived)*.
- STOP.

### P01-M04 — Early iPhone proof of concept
- **Status:** Approved and completed (owner, 2026-12-11). The physical iPhone test (`docs/iphone-testing.md`) was deferred by the owner ("hold off on that") and has **not** been done · **Depends on:** P01-M03
- **Result:** see NEXT.md and D-020. Physical test procedure: `docs/iphone-testing.md`. Screenshots: `docs/screenshots/p01-m04-*.png`.
- **Requirements:** Minimal Safari-compatible foreground location publisher supporting: location permissions; latitude and longitude; position accuracy; timestamps; speed and heading where available; session-scoped identification; start and stop controls; connection status; appropriate secure connection (HTTPS) requirements; geographic-to-field coordinate transformation. Adult developer test data only. Do not claim browser tracking works reliably in the background. Provide exact physical testing instructions if owner participation is required.
- **Acceptance criteria** *(derived)*: Publisher works in iOS Safari over HTTPS in the foreground; measurements flow through the production ingestion API; unavailable speed/heading stay null; geographic coordinates are transformed to field coordinates with automated tests against known points; physical testing instructions documented; results honestly labeled (simulator vs. physical device).
- STOP.

**Release checkpoint A — Technical demonstration:** working ingestion, PostgreSQL persistence, WebSocket streaming, 22 virtual athletes, basic field visualization, replay and iPhone browser proof of concept. Requires owner approval.

---

## PHASE 2 — Design research and approval

> Note (2026-12-11): ahead of this phase, the owner approved the Direction D screen set (DECISIONS.md D-014; `docs/design/README.md`). Whether this satisfies P02-M01–M03 is an owner decision; statuses below are unchanged until the owner says so.

### P02-M01 — Visual research
- **Status:** Approved and completed (owner, 2026-12-11)
- **Result:** `docs/design/research.md`.
- **Requirements:** Study professional sporting, scientific and instrument-style interfaces (professional sports analytics, live broadcast graphics, Formula One timing/telemetry, motorsport data visualization, aviation instruments, tactical planning apps, sports science labs, GIS, scientific visualization, high-quality Apple apps, relevant open-source design projects). Study real interaction patterns, not just screenshots. Collect references. Explain what makes each effective, how it communicates complex information, interaction patterns useful to coaches, what not to copy, which directions suit the mission. Attention to typography, composition, data density, hierarchy, spatial awareness, motion, color semantics, outdoor readability, chart clarity, touch, accessibility, progressive disclosure. Produce a concise design research document.
- **Acceptance criteria** *(derived)*: Design research document exists with sourced references and lessons; presented for review.
- STOP.

### P02-M02 — Three functional design concepts
- **Status:** Approved and completed (owner, 2026-12-11). Owner selection: **A + B** — Concept A's layout with Concept B's rich field, large markers and optional trails.
- **Result:** `docs/design/concepts.md`; routes `/concepts/<session>/instrument|tactical|lab`; DECISIONS.md D-022.
- **Requirements:** Three substantially different interface concepts using the working telemetry pipeline. Starting points (not prescribed): (1) Coaching instrument — restrained, precise, immediately understandable; (2) Tactical command center — field-first, spatial, movement-driven; (3) Sports science laboratory — analytical, exploratory, data-rich. Actual working previews. Evaluate desktop and tablet layouts, typography, motion, data density, athlete inspection and outdoor usability. Present screenshots, strengths and weaknesses.
- **Acceptance criteria** *(derived)*: Three working previews driven by live pipeline data; screenshots for desktop and tablet; written strengths/weaknesses.
- STOP — wait for owner selection.

### P02-M03 — Design refinement
- **Status:** Approved and completed (owner, 2026-12-11: "approved, go ahead with P03-M01")
- **Result:** `docs/design/live-session.md`; preview at `/concepts/<session>/live`; DECISIONS.md D-023.
- **Requirements:** Refine the selected concept per owner feedback. Establish approved typography, colors, layout, spacing, field rendering, navigation, interaction patterns, chart styling, motion, responsive behavior, accessibility standards. Repeat revisions until explicitly approved. Record approved direction in DECISIONS.md. No production interface implementation without approval.
- **Acceptance criteria:** Explicit owner design approval recorded in DECISIONS.md.
- STOP — wait for final design approval.

---

## PHASE 3 — Phantom hardware and simulation intelligence

### P03-M01 — Deterministic phantom devices
- **Status:** Approved and completed (owner, 2026-12-11: "approved, go ahead with P03-M02")
- **Result:** `packages/simulator/src/device.ts` (device model), `docs/simulator.md`; DECISIONS.md D-024.
- **Requirements:** Configurable sensor capabilities, sampling frequencies, transmission frequencies, accuracy, battery, latency, packet loss, GPS drift, clock drift, connection failures, missing measurements. Support 0.1, 1, 5, 10 and 20 Hz. Deterministic seeds. All devices use production ingestion.
- **Acceptance criteria** *(derived)*: Same seed ⇒ identical telemetry streams (tested); every listed impairment configurable and tested; all five frequencies verified; all traffic through the ingestion API.
- STOP.

### P03-M02 — Realistic American football movement
- **Status:** Approved and completed (owner, 2026-12-11: "approved, go ahead with P03-M03")
- **Result:** `packages/simulator/src/football/`, `docs/football-movement.md`; CLI `--scenario`; DECISIONS.md D-025.
- **Requirements:** Research actual formations, positions, routes and drills. Simulate walking, jogging, sprinting, acceleration, deceleration, rest, coordinated formations, offensive movement, defensive reactions, substitutions. Create warm-ups, conditioning drills, passing drills, receiver routes, defensive coverage and 11-versus-11 scrimmages. Do not build a complete football video game.
- **Acceptance criteria** *(derived)*: Each listed scenario runs through production ingestion; movement parameters documented with sources; speeds/accelerations within researched plausible ranges (tested).
- STOP.

### P03-M03 — Synthetic physiology
- **Status:** Approved and completed (owner, 2026-12-11: "approved, go ahead with P03-M04")
- **Result:** `packages/simulator/src/physiology/`, `docs/physiology.md`; heart-rate provenance (`hrSource`) in the API; "sim" tag and notice in the web app; DECISIONS.md D-026.
- **Requirements:** Illustrative heart rate, heart rate recovery, individual performance characteristics, activity responses, gradual changes in physical output, rest and recovery behavior. Clearly identify all physiological simulation as synthetic and unvalidated for clinical use.
- **Acceptance criteria** *(derived)*: Synthetic HR responds to simulated activity; provenance marks it synthetic end-to-end (stored, streamed, displayed); disclaimer visible.
- STOP.

### P03-M04 — Simulation Lab
- **Status:** Approved and completed (owner, 2026-12-11: "approved, go ahead with P04-M01") · **Depends on:** P03-M03
- **Result:** `/lab` in the web app; `apps/server/src/lab/` (runs inside the API, through the production ingestion API); `SimClock`, virtual teams and lab specification in `packages/simulator`; export `GET /v1/sessions/:id/export`; `docs/simulation-lab.md`; DECISIONS.md D-027.
- **Requirements:** Users can create virtual teams, configure devices, select scenarios, start/pause/stop simulations, change simulation speed, change sampling frequencies, introduce device failures, adjust athlete characteristics, export telemetry, reproduce seeded sessions.
- **Acceptance criteria:** Reproducibility verified; synthetic-data isolation verified.
- STOP.

---

## PHASE 4 — Production coaching dashboard (implements the approved design)

### P04-M01 — Live coaching experience
- **Status:** Approved and completed (owner, 2026-12-11: "Approved. Continue") · **Depends on:** P02-M03 approval, P03
- **Result:** the live coaching view at `/sessions/<id>` (`apps/web/src/components/live/`); team and playing position on device registration; session events (marks, drills; migration 005, `/v1/sessions/:id/events`); complete live updates (`recent`); `docs/design/live-coaching.md`; DECISIONS.md D-028. The design additions in live-coaching.md §9 were approved with the milestone.
- **Requirements:** Display athlete locations, jersey numbers, team membership, movement direction, current speed, available heart rate, movement trails, accuracy, device connection state, session duration, drill information. Contextual athlete inspection, group filtering, player comparisons, event marking. Clearly distinguish stale from live information.
- **Acceptance criteria** *(derived)*: All listed elements rendered from live pipeline data; unavailable data shown as unavailable; stale state indicated without relying on color alone; e2e tests cover inspection, filtering, comparison, event marking.
- STOP.

### P04-M02 — Field interactions
- **Status:** Approved and completed (owner, 2026-12-11: "Approved, continue", including the design additions in `docs/design/field-interactions.md` §8) · **Depends on:** P04-M01
- **Result:** pan and zoom (mouse, touch, keyboard), keyboard selection, position groups, isolation, 10 s–3 min movement history loaded from storage on open, Speed / Heart rate / Coverage / Spacing modes offered only when their measurements exist, accuracy summary (`apps/web/src/lib/field-view.ts`, `field-modes.ts`, `components/live/LiveField.tsx`); `trajectory?since&stepMs`; `docs/design/field-interactions.md`; `docs/metrics.md` coverage and spacing; DECISIONS.md D-029. Design additions needing approval: field-interactions.md §8.
- **Requirements:** Pan and zoom; athlete selection; position-group filtering; athlete isolation; movement history; speed visualization; heart rate visualization; field coverage; accuracy indicators; formation spacing where supported. Enable visualization modes only when relevant measurements exist.
- **Acceptance criteria** *(derived)*: Each interaction works with mouse, touch and keyboard; modes disabled (with explanation) when measurements are absent.
- STOP.

### P04-M03 — Visual and accessibility review
- **Status:** Approved and completed (owner, 2026-12-11: "Approve, continue", including the changes in `docs/design/review-p04-m03.md` §4; the portrait phone field was proposed, not built, and not requested) · **Depends on:** P04-M02
- **Result:** `docs/design/review-p04-m03.md`: screenshots at five form factors; axe-core, 44 px target, layout and reduced-motion checks on every coaching screen kept as `e2e/tests/a11y.spec.ts`; 13 confirmed problems fixed (touch targets, phone selection, zoom anchoring, contrast of stale values, accessible names, list semantics, keyboard-scrollable tables, phone layout overflow, radio-group keyboard). DECISIONS.md D-030. Changes needing approval: review §4.
- **Requirements:** Review rendered desktop, laptop, tablet and smartphone layouts. Test accessibility, visual consistency, contrast, touch targets, reduced motion, interaction efficiency. Resolve confirmed problems. Present completed interface for owner review.
- **Acceptance criteria** *(derived)*: Screenshots at each form factor; automated accessibility checks pass; confirmed issues resolved or documented.
- STOP.

**Release checkpoint B — Professional coaching demonstration:** approved visual design, realistic simulations, live coaching dashboard, sports analytics, heatmaps, tactical replay, digital playbook (requires P05–P06). Requires owner approval.

---

## PHASE 5 — Sports performance intelligence

### P05-M01 — Foundational metrics
- **Status:** Approved and completed (owner, 2026-12-11: "Approved, continue"; authorized 2026-12-11: "Approve, continue", after the P04-M03 report recommended P05-M01)
- **Result (2026-12-11, D-031):** `packages/metrics` computes all thirteen required metrics plus acceleration and deceleration counts (10 Hz device speed only) per session or drill, with per-athlete data quality, a reason for every unknown value, quality flags, and the definitions version and parameters in every result. `GET /v1/sessions/:id/metrics` and the `/sessions/:id/metrics` screen. Change of direction investigated and not implemented. Defaults from college football research [S14]; maximum heart rate entered by the coach, never predicted. 26 metric tests cover noise, drift, gaps, irregular sampling, duplicates and out-of-order data. `docs/metrics.md` rewritten; sources S25–S41.
- **Requirements:** Research and implement defensible versions of distance, maximum speed, average speed, moving time, rest time, sprint count, sprint duration, sprint distance, high-speed running, heart rate statistics, heart rate zones, heart rate recovery, training workload. Investigate acceleration, deceleration and change of direction before implementing them. Maintain `docs/metrics.md`. Account for GPS noise, stationary drift, irregular sampling and missing information. Every metric has documented formulas and automated tests.
- **Acceptance criteria** *(derived)*: Every implemented metric has a complete `docs/metrics.md` entry and passing tests including noise, drift, gaps and irregular sampling cases; metric versions recorded with outputs.
- STOP.

### P05-M02 — Individual athlete analysis
- **Status:** Approved and completed (authorized 2026-12-11; approved by the owner 2026-12-12: "Approved, continue", after revisions D-033 and D-034)
- **Revisions while awaiting approval (2026-12-12, owner requests):** live view no longer jumps; default theme restyled (D-033); resizable field, toolbar above and information panel below the field, hover explanations on every control (D-034).
- **Result (2026-12-11, D-032 Proposed, `docs/athlete-analysis.md`):**
  - **API:** `GET /v1/athletes`, `/v1/athletes/:id/history` and `/v1/athletes/:id/sessions/:sessionId/timeline`. Everything is computed on request from stored telemetry, keyed by the opaque athlete id.
  - **Pages:** `/athletes` and `/athletes/<id>`, with:
    - latest values against the athlete's own median;
    - a trend per metric;
    - a session timeline (speed and HR panels, drills, sprints);
    - personal records;
    - a two-window comparison with a verdict per metric;
    - a sprint list;
    - recovery measurements;
    - own medians by position;
    - every session and drill.
  - **Like-for-like rules:**
    - Values are grouped by sensor class: data kind, position input, *observed* rate band, device speed.
    - Comparisons are blocked for a different data kind, sensor, HR source or max HR, or an unknown value.
    - They are flagged for whole sessions, different drills, window lengths more than 20 % apart, coverage under 90 %, or a low sampling rate.
  - **Fixed:** the empty whole-session window of Simulation Lab sessions (a P05-M01 defect). session comparisons, drill comparisons, sprint comparisons, personal records, recovery measurements, historical trends, position-specific performance. Avoid misleading comparisons between different sensors or training conditions.
- **Acceptance criteria** *(derived)*: Comparisons flag or block mismatched sensor types/conditions; all values traceable to persisted telemetry.
- STOP.

### P05-M03 — Team analytics
- **Status:** Approved and completed (owner, 2026-12-12: "Approved, continue"; authorized 2026-12-12 after the P05-M02 report recommended P05-M03). Delivered: `docs/team-analytics.md`, D-035.
- **Requirements:** Team workload, position-group comparisons, drill intensity, participation, performance distributions, session comparisons, development trends. Expose sample sizes, uncertainty and missing information.
- **Acceptance criteria** *(derived)*: Every aggregate shows n, missing-data counts and uncertainty where applicable.
- STOP.

### P05-M04 — Explainable coaching observations
- **Status:** Approved and completed (owner, 2026-12-12: "Approved, continue"; authorized 2026-12-12 after the P05-M03 report recommended P05-M04). Delivered: `docs/observations.md`, D-036.
- **Requirements:** Deterministic observations (e.g. declining sprint speed across comparable repetitions, insufficient sensor data). Show supporting measurements. No invented causes, no diagnoses, no generative AI requirement.
- **Acceptance criteria** *(derived)*: Each observation rule documented and tested; every observation links to its supporting data.
- STOP.

---

## PHASE 6 — Tactical intelligence

### P06-M01 — Advanced replay
- **Status:** Approved and completed (owner, 2026-12-12: "Approved, continue"; authorized 2026-12-12 after the P05-M04 report recommended P06-M01)
- **Requirements:** Synchronized charts, event markers, athlete isolation, movement trails, drill segmentation, time-range selection. Uses persisted telemetry.
- **Acceptance criteria** *(derived)*: Every requirement works by mouse, touch and keyboard from stored telemetry only, with nothing interpolated; drills and marks match the metrics windows; a range survives a refresh; charts and field share one playhead; covered by unit, integration, e2e and accessibility tests; verified on the Docker stack. Delivered: `docs/design/replay.md`, D-037.
- STOP.

### P06-M02 — Spatial analytics
- **Status:** Approved and completed (owner, 2026-12-12: "Approved. Continue")
- **Requirements:** Where accuracy permits: heatmaps, field coverage, player spacing, route visualization, movement density, regional activity, team spatial distribution. Expose measurement limitations.
- **Acceptance criteria** *(derived)*: Each view is computed from stored positions with documented definitions and tests; the finest detail shown is limited by the reported accuracy, with the rule and the reason on screen; nothing is interpolated across gaps; group values match the per-athlete values; works by mouse, touch and keyboard in all three themes; covered by unit, integration, e2e and accessibility tests; verified on the Docker stack. Delivered: `docs/spatial.md`, `docs/design/spatial.md`, D-038.
- STOP.

### P06-M03 — Digital playbook
- **Status:** Approved and completed (owner, 2026-12-12: "approve, continue"; authorized 2026-12-12: "Approved. Continue", after the P06-M02 report recommended P06-M03). Design approval process followed: research and three functional concepts (`docs/design/playbook-concepts.md`); the owner chose the direction 2026-12-12 ("Go with your recommendation: whiteboard editor, card table, timeline lanes"; D-039).
- **Done (2026-12-12):** play model, timing, templates and API (`docs/playbook.md`); collections; the play editor at `/playbook/plays/<id>` with the Field view (whiteboard and timing lanes) and the Card view (assignment table, printable card) (`docs/design/playbook.md`); the previews removed.
- **Requirements:** Create formations, position athletes, draw movement routes, annotate plays, animate intended movement, save play collections.
- STOP.

### P06-M04 — Planned versus executed plays
- **Status:** Approved and completed (owner, 2026-12-12: "Approved. Continue"; authorized 2026-12-12: "approve, continue", after the P06-M03 report recommended P06-M04). Screens are additions within Direction D, approved with the milestone (D-040).
- **Done (2026-12-12):** research and methods (`docs/execution.md`): snap suggestion, Hungarian assignment, least-squares ball spot and direction, comparison of alignment, start, path and drawn points with their possible error; reps stored with the coach's alignment (`play_rep`, API `/v1/sessions/:id/plays`); "Plays run" and the rep screen (`docs/design/execution.md`); the Simulation Lab "Play from the playbook" scenario and its measured synthetic validation.
- **Acceptance:** methods and sources documented with dates; a rep can be found, compared, re-aligned and deleted in the browser; distances shown with their possible error and withheld above 5 m; untracked players and opponents not guessed; no ball, possession or outcome; synthetic data labelled; unit, API, e2e and accessibility tests pass; Docker stack verified.
- **Requirements:** Research appropriate spatial and temporal alignment methods. Compare intended movement with recorded trajectories where accuracy permits. Do not fabricate ball possession, untracked opponents or unrecorded game events.
- STOP.

---

## PHASE 7 — Secure real-world team management

### P07-M01 — Organizations and security
- **Status:** Approved and completed (owner, 2026-12-12: "Approved. Continue"; authorized 2026-12-12: "Approved. Continue", after the P06-M04 report recommended P07-M01). New screens (sign-in, setup, account, administration) are additions within Direction D, approved with the milestone (D-041, `docs/design/accounts.md`).
- **Done (2026-12-12):** research (`docs/privacy-law.md`: FERPA, COPPA, NY Ed Law 2-d, GDPR, Philippines RA 10173; `docs/security.md`: NIST SP 800-63B-4, OWASP); organizations, accounts (no email), viewer/coach/admin roles, cookie sign-in with first-run setup code, API tokens, per-device per-session telemetry credentials, organization isolation on every route (declared policy per route, 404 across organizations), Origin check against cross-site requests, access audit; web sign-in, setup, account and administration screens, role-aware controls, single-origin `/v1` forwarding; simulator and Simulation Lab on the new credentials; shared development token removed.
- **Acceptance:** every route has a declared access policy and is tested anonymous and cross-organization; device credentials refused for other devices and after the session; passwords and lockout per `docs/security.md`; no secrets in the audit; sign-in, roles and administration work in the browser; unit, API, e2e and accessibility tests pass; Docker stack verified; no legal-compliance claim; no real student data.
- **Requirements:** Organizations, authentication, organization isolation, role-based permissions, coach and administrator access, device authorization, session-scoped credentials, access auditing. Research FERPA, COPPA, state student privacy and international requirements. No legal compliance claims without appropriate review. No real student data before authorization and security verification.
- STOP.

### P07-M02 — Teams and sessions
- **Status:** Approved and completed (owner, 2026-12-12: "Approved. Continue"; authorized 2026-12-12: "Approved. Continue", after the P07-M01 report recommended P07-M02). New screens (teams, team, season, session record) are additions within Direction D, approved with the milestone (D-042, `docs/design/teams.md`).
- **Done (2026-12-12):** research (`docs/teams.md` §1: school team structure, jersey-number rules found only in search summaries and not enforced, FERPA directory information versus student ID numbers, minimization); migration 009 (team, season, roster_athlete, roster_entry, attendance, session_note, substitution; session kind, season, opponent); synthetic-only teams and athletes enforced by schema and CHECKs; athletes by school-controlled identifier (no email); device assignments bound at registration; practices and games as sessions of a season; attendance (never inferred), notes, substitutions (games), drills on the session record; API with declared access, organization ownership, audit without names; screens `/teams`, `/teams/:id`, `/seasons/:id`, `/sessions/:id/sheet`, links from the start page, session list and live view.
- **Acceptance:** every new route in the route inventory and cross-organization sweep; roles enforced (viewer reads, coach changes, administrator deletes an athlete's record); no email accepted as an identifier; devices bound to rostered athletes in the live view; attendance, notes and substitutions work in the browser; unit, API, e2e and accessibility tests pass; Docker stack verified; synthetic data only.
- **Requirements:** Schools, teams, seasons, rosters, jersey numbers, positions, device assignments, practices, games, drills, attendance, notes, substitutions. School-controlled athlete identifiers without requiring personal email addresses.
- STOP.

### P07-M03 — Field configuration
- **Status:** Approved and completed (owner, 2026-12-13: "Approved, continue"; authorized 2026-12-12: "Approved. Continue", after the P07-M02 report recommended P07-M03). New screens (venues, venue, field) and the field picker are additions within Direction D, approved with the milestone (D-043, `docs/design/fields.md`).
- **Done (2026-12-12):** research (`docs/fields.md` §5, §7: NFHS field size via secondary sources, IFAB Law 1 read, GPS.gov phone accuracy, Kabsch–Umeyama least squares); migration 010 (venue, field, field_reference_point; session.field_id); geometry kinds (American football fixed, soccer within IFAB Law 1, custom 10–300 m); calibration from two to four measured corners by a closed-form least-squares rigid fit with residuals, RMS, scale check and a verdict, or by hand; "Measure here" averages browser location fixes on a corner; sessions start on a calibrated American football field and copy its calibration; API with declared access, organization ownership, audit without coordinates; screens `/venues`, `/venues/:id`, `/fields/:id`, field picker on the start page and season form, field link in the live view and session list; antimeridian bug in `geoToField`/`fieldToGeo` fixed.
- **Acceptance:** transformations tested against known examples (GeographicLib at six locations incl. the antimeridian, a hand-computed equator field); every new route in the route inventory and cross-organization sweep; recalibration never moves an earlier session; unit, API, e2e and accessibility tests pass; Docker stack verified; synthetic data only.
- **Requirements:** Standard and custom field geometry, geographic orientation, venue management, GPS-to-field calibration. Coordinate transformations tested against known examples.
- STOP.

### P07-M04 — Secure enrollment
- **Status:** Approved and completed (owner, 2026-12-13: "Approved, continue"; authorized 2026-12-13: "Approved, continue", after the P07-M03 report recommended P07-M04). New screens (`/sessions/:id/enroll`, `/enroll`) are additions within Direction D, approved with the milestone (D-044, `docs/design/enrollment.md`).
- **Done (2026-12-13):** research (`docs/enrollment.md`, checked 2026-12-13: RFC 8628 §5.1 and §5.4 on user-code entropy, rate limits and remote phishing (§6.1 not read in full); OWASP QRLJacking; NIST SP 800-63B-4 as cited in `docs/security.md`); migration 011 (consent_record, enrollment, enrollment_request, device_registration; expiring `device_credential.expires_at`); single-use invitations bound to one roster athlete or named participant, shown as a QR code and 8-character code (31-symbol alphabet, 5/15/60 min); 6-character session codes where each join waits for the coach to approve a matching 4-digit number; consent records required for roster athletes (who gave it, how, when, withdrawal), on-device confirmation for adult developer-test participants; a versioned tracking disclosure the device must accept; identity confirmation on the device; server-assigned device ids, codes stored as SHA-256 only, credentials that expire (default 12 h), end with the session and stop at once when a device is removed or consent withdrawn; install-wide rate limit on failed attempts; audit of every step; coach screen and phone `/enroll` page (shared `PhoneTracker` sends location only in real adult developer tests).
- **Acceptance:** enrollment, expiry, reuse, rate-limit, impersonation and cross-organization tests (`apps/server/test/enrollment.test.ts`, security sweep with the new routes); e2e of invitation, session code with matching numbers, removal, and a developer-test phone that stops when removed; accessibility review of both screens; Docker stack verified; synthetic data only.
- **Requirements:** QR-code enrollment, short session codes, expiring credentials, athlete identity confirmation, device registration, consent records, tracking disclosures. Prevent device impersonation and unauthorized session participation.
- STOP.

---

## PHASE 8 — Native iOS application and sensors (iOS only; no Android)
Inspect available Xcode and Apple development environments before implementation.

### P08-M01 — iOS architecture
- **Status:** Approved and completed (owner, 2026-12-13: "Approved, continue"; authorized 2026-12-13: "Approved, continue", after the P07-M04 report recommended P08-M01). D-045 Accepted.
- **Done (2026-12-13):** tooling inspected (no Xcode here; owner's Mac not offered to cloud sessions; Swift 6.4.3 for Linux installed); research from Apple primary sources (`docs/ios/research.md`: Core Location live updates and background activity sessions, screen-locked recording, uploads, battery, Core Bluetooth Heart Rate Service, data protection and Keychain classes, App Attest and Secure Enclave, QR scanning and links, App Store Review Guidelines of 2026-10-16, Developer Program); architecture (`docs/ios/architecture.md`, D-045); `ios/KineticsCore`, the app's Foundation-only Swift core (wire format, enrollment client, codes and QR links, Core Location value mapping, recording stop rules, batch planning, HTTPS-only client) with unit tests, contract fixtures checked by both the Swift tests and the server's zod schemas, and a live test of the Swift client against the API; CI job `ios-core`. CI repairs: Docker smoke test (needs a coach token since P07-M01) and a contrast failure on faded last-known values.
- **Acceptance:** architecture covers each listed research area with dated primary sources and states what is unverified; the Swift core passes its tests on Linux and against the running API; no iOS build, device or App Store claim.
- **Requirements:** Design the native Swift/SwiftUI app. Research Core Location, background location permissions, screen-locked recording, battery consumption, Core Bluetooth, local data protection, offline storage, relevant App Store requirements. No build claims without appropriate tools.
- STOP.

### P08-M02 — iOS application design
- **Status:** Approved and completed (owner, 2026-12-13: "Approved, continue"). Three concepts presented; the owner chose the recommended direction ("Go with your recommendation, continue"); the refined design (`/athlete-app/refined`, `docs/design/athlete-app-concepts.md` §7, D-046 Accepted) approved. (Authorized by the owner 2026-12-13: "Approved, continue", after the P08-M01 report recommended P08-M02.)
- **Requirements:** Functional visual concepts for the athlete app; exceptionally simple. Workflow: open app → scan QR or enter session code → confirm athlete identity → review tracking disclosures → grant permissions → join session → record → end session → synchronize remaining measurements. Present previews; refine per feedback.
- STOP — wait for explicit design approval.

### P08-M03 — Native telemetry recording
- **Status:** Approved and completed (owner, 2026-12-13: "Approved. Continue"; D-047 Accepted). (Authorized by the owner 2026-12-13: "Approved, continue", after the P08-M02 report recommended P08-M03.) Built:
  - the recording engine in KineticsCore (Linux-tested);
  - the SwiftUI app `ios/KineticsAthlete`, with Core Location background recording and the Live Activity;
  - the CI job `ios-app`, which builds the app with Xcode and runs unit and UI tests in the iOS Simulator against the real API (passed).

  Not tested on a physical iPhone. Decisions in D-047 (Proposed).
- **Requirements:** Supported iPhone location, speed, heading, accuracy, battery and connection measurements. Authorized background and screen-locked recording where platform permits. Visible recording indicator and accessible stop control. Tracking ends outside authorized sessions.
- STOP.

### P08-M04 — Offline synchronization
- **Status:** Approved and completed (owner, 2026-12-13: "Approved, continue"; D-048 Accepted). (Authorized by the owner 2026-12-13: "Approved. Continue", after the P08-M03 report recommended P08-M04.) Built:
  - a recording journal on the phone (KineticsCore, Linux-tested): every reading written as it is taken, restored after the app is ended with no reading resent or renumbered, torn lines tolerated, compaction, a 12-hour (43,200-reading) limit;
  - recovery in the app: opening it again continues the recording by itself, or finishes the upload; files protected, excluded from backups and erased when done;
  - a server change: after a session ends, readings measured before the end are still stored; those after it are refused and counted;
  - upload progress and space used on the recording screen.

  Verified on Linux, against the API, and in the iOS Simulator on GitHub's macOS runners (the UI test ends the app mid-recording and opens it again). Not tested on a physical iPhone. Decisions in D-048.
- **Requirements:** Persistent local recording, data protection, batched uploads, retry logic, duplicate prevention, synchronization progress, storage limits, recovery after interruption.
- STOP.

### P08-M05 — Bluetooth sensor integration
- **Status:** Approved and completed (owner, 2026-12-13: "Approved. Continue"; D-049 Accepted). (Authorized by the owner 2026-12-13: "Approved, continue", after the P08-M04 report recommended P08-M05.) Built:
  - the Bluetooth SIG Heart Rate Service in KineticsCore (Linux-tested): measurement decoding (8/16-bit, contact, energy, RR), body location, battery, capability detection, discovery, connection, reconnection with backoff, stale and no-contact readings as unknown, no link outside a session;
  - the app's Core Bluetooth adapter (state restoration, background mode), the strap screen and a heart-rate row; heart rate added to each reading with `source.hr`;
  - a simulated strap for the iOS Simulator (no Bluetooth there), labelled synthetic, used by the CI UI test (connect, heart rate on the server, reconnection after a drop, reconnection after the app is reopened).

  No real strap or iPhone used. Decisions in D-049 (Proposed).
- **Requirements:** Prioritize documented Bluetooth GATT Heart Rate Service. Device discovery, connection, capability detection, live readings, reconnection, battery information where supported.
- STOP.

### P08-M06 — Affordable hardware research
- **Status:** Approved and completed (owner, 2026-12-13: "Approved. Continue"; D-050 Accepted; no purchase approved). (Authorized by the owner 2026-12-13: "Approved. Continue", after the P08-M05 report recommended P08-M06.) Produced `docs/hardware.md` (D-050): 27 specific products — 13 heart-rate sensors, 4 Bluetooth GPS receivers, 5 team tracking systems and 5 open GPS/RTK products — plus one vendor family (Kinexon) and one generic exclusion (ANT+-only sensors). Every product has a verification status; price, protocol, measurements, rate, live access, phone/gateway needs, accuracy evidence and safety notes are either sourced and dated or marked unknown (21 of 27 have a numeric price or fee; most rates and model-specific accuracy evidence are unknown). No device physically verified; nothing bought. Revised 2026-12-14 for audit findings #253–#267 (P08-R01). Remaining gaps: standard Heart Rate Service support for 8 heart-rate leads, notification cadence for every strap, Amazon and other retail prices (automated access refused), and model-specific accuracy evidence for most products.
- **Requirements:** Research specific inexpensive sensors (Amazon and other accessible retailers). Document manufacturer and model; approximate price and date checked; protocol; measurements; sampling capabilities; live access; phone/gateway requirements; accuracy limitations; safety restrictions; verification status. Classify as physically verified, simulator tested, documented candidate, experimental, unsupported or unknown. No purchases without approval. No affiliate links.
- STOP.

### P08-M07 — Apple Watch integration
- **Status:** Approved and completed (owner, 2026-12-13: "Approved. Start with the issues, resolve them all."; D-051 Accepted). (Authorized by the owner 2026-12-13: "Approved. Continue", after the P08-M06 report recommended P08-M07.) Built (D-051 Proposed, `docs/ios/watch-research.md`):
  - research separating historical Health data (synced, not real time) from live workout data;
  - a Kinetics Apple Watch app running a HealthKit workout session that sends each new heart-rate value to the iPhone over workout mirroring; the iPhone starts it in a session and stops it outside one; strap preferred when both have a value; rules in KineticsCore (Linux-tested, and against the API);
  - CI: the watch app built and its workout run in the watchOS Simulator (synthetic heart rate shown); the iPhone app built with the watch app embedded.

  **Unverified:** the watch–iPhone link (mirroring does not run in the Simulator; no iPhone or Apple Watch used).
- **Requirements:** Research watchOS, HealthKit, WatchConnectivity and supported live sensor capabilities. Distinguish historical health access from live telemetry. Implement supported integrations where tools and hardware permit. Clearly identify unverified functionality. No Wear OS or Android.
- STOP.

### P08-R01 — Audit remediation
- **Status:** Awaiting owner approval (authorized by the owner 2026-12-13: "Approved. Start with the issues, resolve them all."; PR #282 `gemini/p08-r01-finish` covers 249 issues with all 5 CI jobs green on run `49422635907`; separate PR #281 `gemini/p08-r01-audit` covers the remaining 28 issues).
- **Scope:** the 276 open GitHub issues #2–#277 filed by the owner (74 High, 156 Medium, 46 Low), each with finding, affected files, recommended fix and acceptance criteria.
- **Requirements:** treat each finding as a hypothesis (CLAUDE.md "Audits"): reproduce or confirm from the code, classify, fix, add a regression test where testable, and record the resolution. Findings not reproduced are recorded with the reason, not silently closed. Highs first. Existing tests, Docker and CI stay green.
- **Record:** `docs/audit/remediation.md` (one line per issue: status, commit, test); summary decision D-052.
- STOP for owner approval.

**Release checkpoint C — Functional school software:** secure team management, athlete enrollment, native iOS app, supported sensors, offline sync, reporting and athlete development (requires P09). Real-school deployment requires privacy, safety and physical-device validation. Requires owner approval.

---

## PHASE 9 — Reporting and athlete development

### P09-M01 — Session reports
- **Requirements:** Reports from actual recorded telemetry: participation, distance, speed, sprints, available physiological measurements, drill performance, observations, data-quality limitations.
- STOP.

### P09-M02 — Longitudinal development
- **Requirements:** Weekly, monthly and seasonal trends; historical sessions; personal records; position-specific development. No public rankings of minor athletes.
- STOP.

### P09-M03 — Data portability
- **Requirements:** CSV, JSON, printable and PDF reports; raw telemetry exports; derived metric exports. Preserve units, timestamps, metric versions and provenance. Enforce export permissions.
- STOP.

---

## PHASE 10 — Affordable self-hosting

### P10-M01 — Local and cloud deployment
- **Requirements:** Reproducible Docker Compose deployment for existing computers, school servers and generic Linux VMs. Investigate secure local-network operation without mandatory internet. Address HTTPS, local discovery, firewall configuration and enrollment.
- STOP.

### P10-M02 — Performance benchmarking
- **Requirements:** Benchmark 10, 22, 50, 100 and 250 athletes at 1, 5, 10 and 20 Hz. Measure CPU, RAM, disk usage, database growth, ingestion throughput, end-to-end latency, network bandwidth, browser rendering, concurrent viewers, replay performance. Publish measured infrastructure requirements.
- STOP.

### P10-M03 — Resource optimization
- **Requirements:** Optimizations only where benchmarks justify them. Investigate batching, indexing, partitioning, compression, downsampling, asynchronous processing, backpressure, WebSocket throttling.
- STOP.

### P10-M04 — Reliability and recovery
- **Requirements:** Test restarts, network interruptions, duplicate packets, invalid data, unauthorized access, resource exhaustion, backups and restoration. Configurable retention and deletion.
- STOP.

---

## PHASE 11 — Public website and flagship demonstration

### P11-M01 — Project naming
- **Note:** the owner chose the name "Kinetics by Cyclebyte" on 2026-12-11 (DECISIONS.md D-015). The collision/trademark/domain research below is still outstanding.
- **Requirements:** Research memorable names suitable for multiple sports and international use. Investigate preliminary naming collisions, GitHub projects, trademarks, domains. Present options. Do not finalize without approval.
- STOP.

### P11-M02 — Website design research and concepts
- **Requirements:** Research exceptional interactive websites, scientific visualization and sports storytelling. Three distinct functional website concepts. The website demonstrates the technology rather than merely advertising it. Refine the selected direction.
- STOP — wait for explicit design approval.

### P11-M03 — Public website
- **Requirements:** Implement the approved design. Communicate why the project exists, who it helps, how it works, how existing iPhones can be used, how inexpensive sensors connect, how schools retain data, why it is free, how to self-host, how to contribute. No fabricated testimonials, invented adoption statistics or sales funnels.
- STOP.

### P11-M04 — Interactive public demonstration
- **Requirements:** Visitors observe simulated practices, inspect athletes, view measurements, replay plays, explore heatmaps, compare performance, examine formations, generate sample reports. Full-stack demo using production telemetry ingestion. A lightweight introductory browser simulation is acceptable if clearly identified.
- STOP.

### P11-M05 — Demonstration isolation
- **Requirements:** Synthetic-data isolation, resource limits, rate limiting, expiration, automatic cleanup, abuse protection. Never expose actual school records. No public deployment without owner approval.
- STOP.

---

## PHASE 12 — Open-source ecosystem

### P12-M01 — Universal integration protocol
- **Requirements:** Versioned telemetry specification, OpenAPI documentation, machine-readable schemas, capability definitions, authentication examples, TypeScript and Python device publishers, synthetic datasets, integration fixtures. Third-party developers integrate without modifying the core.
- STOP.

### P12-M02 — Hardware compatibility directory
- **Requirements:** Searchable directory of researched devices, prices, capabilities, integration instructions, limitations, verification status. Reviewed community contributions. No affiliate links or hardware sales.
- STOP.

### P12-M03 — Documentation
- **Requirements:** Installation, coaching, athlete, administrator, developer, integration, troubleshooting, security and contribution docs, verified against actual software behavior.
- STOP.

### P12-M04 — Open-source licensing
- **Requirements:** Research MIT, Apache 2.0 and AGPL-3.0: redistribution, hosted modifications, commercial reuse, community contributions. Recommend a license. Do not finalize without owner approval.
- STOP.

**Release checkpoint D — Open-source public release:** self-hosting, public website, interactive demo, approved licensing, integration specification, hardware directory, documentation, pre-release security review. Requires owner approval.

---

## PHASE 13 — Multi-sport expansion

### P13-M01 — Sport-independent architecture
- **Requirements:** Review football-specific assumptions. Separate field geometry, markings, positions, team sizes, session structures, events, formations, analytics, simulation scenarios. Refactor only where demonstrated requirements justify it.
- STOP.

### P13-M02 — Soccer
- **Requirements:** Soccer as second fully functional outdoor sport. Validate reuse of ingestion, storage, replay, field rendering, device management, analytics. Not merely a field graphic swap.
- STOP.

### P13-M03 — Internationalization
- **Requirements:** Metric and US customary units, localized dates and times, time zones, translation-ready strings, international team structures.
- STOP.

### P13-M04 — Future sport readiness
- **Requirements:** Research rugby, track and field, basketball, baseball, hockey, lacrosse, tennis. Document sport-specific requirements and positioning limitations. Do not claim support for unimplemented sports.
- STOP.

---

## PHASE 14 — Independent audit

### P14-M01 — Security audit
- **Requirements:** Review authentication, authorization, tenant isolation, device impersonation, enrollment security, input validation, API abuse, SQL injection, XSS, CSRF, WebSocket authorization, credentials, dependencies, exports, backups, demo isolation. Resolve confirmed critical/high issues.
- STOP.

### P14-M02 — Privacy audit
- **Requirements:** Verify no hidden analytics, unauthorized tracking, unnecessary data collection or automatic transmission of self-hosted school information. Verify consent, retention, deletion, access controls, data exports.
- STOP.

### P14-M03 — Engineering audit
- **Requirements:** Architecture, code quality, duplication, dead code, memory leaks, performance, database design, error handling, test coverage, deployment, documentation. Independent reviewers where available.
- STOP.

### P14-M04 — Design and accessibility audit
- **Requirements:** Rendered applications: visual consistency, accessibility, typography, touch usability, contrast, reduced motion, data visualization, coaching workflow efficiency. Resolve confirmed issues.
- STOP.

---

## PHASE 15 — School pilot readiness

### P15-M01 — Pilot preparation
- **Requirements:** Controlled pilot focused on non-contact outdoor training. Create coach onboarding, athlete onboarding, administrator instructions, hardware setup guide, privacy and consent checklist, equipment safety checklist, pilot test plan, feedback process, data accuracy validation, battery testing, connectivity testing, known limitations. Research NFHS and state athletic association requirements before supporting official football competition.
- STOP.

### P15-M02 — Physical validation and release readiness
- **Requirements:** Measurable validation criteria: installation, session setup, telemetry completeness, positioning accuracy, sensor reliability, battery consumption, synchronization, coach comprehension, report usefulness. Identify outstanding physical-device, school, legal and App Store requirements. No invented pilot results. No unverified integrations represented as production-ready.
- STOP — wait for final release approval.

**Release checkpoint E — Multi-sport and pilot-ready platform:** American football, soccer, internationalization, independent audits, school pilot readiness. Requires owner approval.
