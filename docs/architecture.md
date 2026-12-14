# Architecture and Domain Research

Status: **P00-M01 research and initial architecture proposal, written 2026-12-11 before any code existed.** The owner
approved P00-M01 on 2026-12-11 ([ROADMAP P00-M01](../ROADMAP.md#p00-m01--initial-domain-discovery); the architecture
choices were accepted as [D-003](../DECISIONS.md#d-003--modular-monolith-with-one-server-process) and
[D-004](../DECISIONS.md#d-004--monorepo-layout)). The walking skeleton of §7 was built and approved in P01-M01
([ROADMAP P01-M01](../ROADMAP.md#p01-m01--first-live-athlete), implementation choices in
[D-016](../DECISIONS.md#d-016--p01-m01-walking-skeleton-implementation-choices)). Later milestones extended the design;
the dated notes in §6 (e.g. §6.6, §6.8) point to them. Sections 2–5 and the parts of §6 without such a note keep the
original 2026-12-11 proposal: **Assumption** items there stay assumptions until a later milestone or document records
them as verified — the current state of each milestone is in [ROADMAP.md](../ROADMAP.md) and [NEXT.md](../NEXT.md).
Research conducted 2026-12-11. Labels used throughout:

- **Fact [Sn]** — stated by a source listed in §8 (abstract-level unless noted).
- **Assumption** — our reasoning, not yet verified; each has a verification point.
- **Limitation** — known constraint we must design around.

---

## 1. Scope of this document

1. Domain findings that shape the product (§2–§5).
2. The initial system architecture (§6).
3. The walking-skeleton plan for P01-M01 (§7).
4. Sources (§8) and open questions (§9).

Metric definitions live in `docs/metrics.md`.

---

## 2. Landscape: what existing systems do

| System | What it is (per source) | Lesson for us | Do not copy |
|---|---|---|---|
| **Catapult Vector** | Wearable with 10 Hz GNSS, local positioning (LPS), inertial and heart rate sensing; vendor reports stadium session HDOP and "GNSS quality" figures; independent studies compare it with optical tracking [S7][S8]. | Pro systems publish signal-quality indicators (HDOP, satellite quality) beside metrics. We should expose *accuracy* and *data quality* as first-class data, not hide them. | Proprietary metrics without published formulas; vendor-only validation. |
| **STATSports Apex** | GPS + inertial units used at college level (TCU case study) with the Sonra software for workflow [S9]. | Coaches value *workflow speed*: session tagging and drill segmentation dominate day-to-day use. | Closed device ecosystem. |
| **PlayerData EDGE** | GPS vests marketed to youth, high school and grassroots; subscription-only, priced per unit per year [S10]. A reseller offer checked 2026-12-14 (SimpliFaster: $195 billed annually, two-year lease required, live view only with a separately priced Live package and gateway) may be a different package; see `docs/hardware.md` §3.2. | Proof that a lower-cost tier exists for schools, but it is still a recurring cost — the gap we serve. | Subscription model (prohibited for us). |
| **Polar Team Pro** | Sensor with GPS, inertial and heart rate; streams *live* to the vendor's iPad app over Bluetooth during training (no documented live interface for other software; post-session REST API — `docs/hardware.md` §3.2); coach can compare players and add markers; post-session summaries and heat maps [S11]. The separate "Polar Team" app warns Bluetooth range limits it to indoor use [S11]. | The best match for our live-coaching workflow: live view → markers → instant summary. Also confirms **Bluetooth range is a real constraint**; phones must relay over Wi-Fi/cellular, not BLE-to-coach. | Hardware lock-in; feature removal complaints in reviews show the cost of closed software. |
| **Hudl** | Dominant high school football video platform; acquired Titan Sports (GPS trackers) in 2025 and now markets "Titan GPS" to high school football [S12]. | High school coaches already live in Hudl for video; our exports must be easy to use alongside video (timestamps in UTC, CSV/JSON). | Paid platform bundling. |

**Open source.** `kloppy` (standardizes soccer tracking/event data from many providers) and `floodlight` (scientific team-sport analysis framework, JOSS-published) are Python libraries [S13]. Neither provides live ingestion, a coaching UI or device integration. **Actionable:** make our raw export format easy to load into these tools (P09-M03/P12-M01) rather than reinventing offline analysis. No open-source live athlete-monitoring platform for schools was found in this research pass (absence of evidence, not proof).

---

## 3. Coaching workflow (before / during / after)

**Assumption** — derived from the product features above [S11][S9][S12] and the football GPS literature [S14]. **No coach interviews have been conducted.** Owner-facilitated coach interviews are recommended before P04 (see §9).

| When | Needs | Implication |
|---|---|---|
| **Before** | Roster, position groups, jersey numbers; assign devices to athletes; plan practice periods (warm-up, individual, group, team/11-on-11, conditioning); confirm devices charged and connected. | Session = ordered drill periods. Device→athlete assignment per session. Pre-session device checklist (battery, signal, last seen). |
| **During** | Glanceable: who is live vs stale; who is moving hard; marker for "start/end of drill" or notable event; quick per-athlete inspection. Coaches are outdoors, standing, often in sun, one hand free. | Large type, high contrast, minimal taps, tablet-first. Event marking ≤ 1 tap. Stale state must be unmistakable and not color-only. |
| **After** | Session summary by athlete and position group; per-drill breakdown; compare to previous sessions; export. | Drill segmentation is the key analytical unit. Position-specific comparison is supported by the literature [S14]. |

**Heat safety context (fact [S15]):** NFHS reports nearly all exertional heat stroke deaths occur in high-intensity conditioning during the first week of practice, 97 % involving linemen; acclimatization guidance covers the first 14 days of preseason. **Implication:** practice-load visibility is genuinely useful, but our software must **not** present itself as a heat-illness or safety monitor (see §5.2).

---

## 4. Measurement capabilities

### 4.1 Positioning accuracy (literature)
- **Fact [S1]:** In team-sport GPS validation literature, 10 Hz units appear most valid and reliable; 15 Hz added no clear benefit; all sampling rates track total distance with adequate intra-unit reliability.
- **Fact [S2]:** 10 Hz units were 2–3× more accurate than 5 Hz for instantaneous velocity during acceleration/deceleration (laser criterion).
- **Fact [S3]:** Device placement, satellite signal, chipset and **data-filtering methods** all affect derived metrics; authors recommend reporting device model, sampling rate, satellite count, HDOP and software version.
- **Fact [S4]:** iPhone 6 horizontal error averaged 7–13 m in an urban environment; phone GPS should not be assumed comparable to mapping-grade receivers.
- **Limitation:** Open sports fields have less multipath than the urban setting of [S4], but no source here quantifies iPhone accuracy on a football field. **Assumption:** expect metre-level error — good enough for *where on the field* and *how far/fast overall*, **not** for tactical spacing between adjacent linemen. To be measured in P01-M04 / P15-M02.

### 4.2 iPhone location data (Core Location / Web)
- **Fact [S5]:** `CLLocation` provides `horizontalAccuracy` (metres), `speed` + `speedAccuracy` (m/s), `course` + `courseAccuracy` (degrees). Apple does not state the confidence level of `horizontalAccuracy`.
- **Fact [S16]:** Browser Geolocation (`watchPosition`) requires a secure context (HTTPS); iOS returns `PERMISSION_DENIED` otherwise. Reports indicate updates stop when the browser is not in the foreground (old anecdotal report — **assumption** to verify on current iOS in P01-M04).
- **Fact [S17]:** Native background location via `CLLocationUpdate.liveUpdates` + `CLBackgroundActivitySession` must be started in the foreground and shows a system location indicator. Developer reports of background delivery stopping on iOS 27 exist (unconfirmed).
- **Assumption:** iPhone location update rate is ~1 Hz. Verify on device in P01-M04 / P08-M03. Do not promise 10 Hz from a phone.

### 4.3 Heart rate
- **Fact [S6]:** The Bluetooth SIG Heart Rate Service (UUID 0x180D) exposes a mandatory Heart Rate Measurement characteristic (0x2A37) via notifications; payload may include RR intervals. This is an open, documented protocol — our priority integration path.
- **Fact [S18]:** A Polar H10 chest strap detected 99.6 % of RR intervals correctly vs. 94.6 % for an ECG Holter across intensities (n = 10 adults). Chest straps are a credible low-cost HR source. (Small sample; adults only.)
- **Fact [S19]:** iPhone has no heart rate sensor. HealthKit workout sessions run on iPhone from iOS 26, but live HR requires an external sensor or Apple Watch; Apple DevRel states Watch HR is sampled about every 5 s with no API for higher frequency (forum answer).
- **Limitation:** Apple Watch HR at ~0.2 Hz suits zone and trend metrics, not beat-level analysis.

### 4.4 Capability matrix

| Configuration | Position | Speed / heading | Heart rate | Notes |
|---|---|---|---|---|
| iPhone only (browser, foreground) | Yes (~1 Hz, metre-level) | When provided by OS, else unavailable | **No** | P01-M04. Screen must stay on. Non-contact only. |
| iPhone native app | Yes, background-capable with indicator | Yes, with accuracy | No | P08. |
| iPhone + BLE HR strap (HRS 0x180D) | Yes | Yes | Yes (~1 Hz, RR optional) | Best zero-to-small budget combo. P08-M05. |
| iPhone + Apple Watch | Yes | Yes | Yes (~0.2 Hz) | P08-M07. Watch not for contact drills. |
| Third-party GNSS / tracker | Device-dependent | Device-dependent | Device-dependent | Only if it exposes live data via a documented protocol. Researched in P08-M06 (`docs/hardware.md`): team pods closed; Bluetooth GPS receivers experimental. |
| Phantom device | Simulated | Simulated | Simulated | Labeled synthetic; uses production API. |

---

## 5. Privacy and safety constraints

### 5.1 Privacy
- **Fact [S20]:** Under FERPA, schools generally need written consent to disclose PII from education records, but may disclose to contractors (e.g. software providers) under the "school official" exception when there is a legitimate educational interest.
- **Fact [S21]:** The FTC finalized COPPA Rule amendments (published 2025-04-22, compliance by 2026-04-22) but did **not** finalize the proposed ed-tech/school-authorization provisions, pending possible FERPA changes.
- **Design consequences (our decisions, not legal advice):**
  - Self-hosting keeps data under school control; Cyclebyte never receives it. No telemetry home, no analytics.
  - Athlete identity is a school-controlled identifier + display name/jersey; no personal email.
  - Location is collected **only inside an active session**; devices hold session-scoped credentials that expire.
  - Retention, deletion and export controls are core features (P07, P09-M03, P10-M04).
  - Many high school athletes are under 18 and some under 13. **Legal review is required before any real-student use** (P07-M01). We will not claim FERPA/COPPA compliance.

### 5.2 Safety
- **Fact [S22]:** 2025 NFHS football rules prohibit players wearing audio or video recording devices in games (Rule 1-5-3c(3)); the source does not address GPS trackers. Rule interpretation belongs to each state association.
- **Rules for the product:**
  - Phones and consumer watches are **not** to be worn in contact or collision drills. UI copy and docs must say so.
  - Real-world testing starts with non-contact outdoor training (walk-throughs, routes on air, conditioning).
  - No claims of injury prediction, concussion detection, heat-illness detection or clinical monitoring.
  - Game-day use is out of scope until state rules are researched (P15-M01).

---

## 6. Proposed architecture

### 6.1 Overview (modular monolith)

```
 Phantom devices ─┐                      ┌──────────── apps/server (Fastify) ─────────────┐
 iPhone (Safari) ─┼── HTTPS POST ───────▶│ ingest ─▶ validate ─▶ persist ─▶ live hub      │
 iOS app (later) ─┤   /v1/telemetry      │   (zod schema v1)   (PostgreSQL)   │           │
 3rd-party ───────┘                      │ query API (sessions, trajectories) │           │
                                         └────────────────────────────────────┼───────────┘
                                                                  WebSocket   ▼
                                                  apps/web (Next.js) — field view, replay
```

One deployable server process + PostgreSQL + the Next.js web app. No broker, cache or time-series extension until benchmarks (P10-M02) justify one.

### 6.2 Repository layout (proposed for P01-M01; created there)

```
apps/web/              Next.js coaching app (the root scaffold was moved here in P01-M01)
apps/server/           Fastify: ingestion, query API, WebSocket hub, migrations
packages/telemetry/    Versioned telemetry schema (zod) + TS types; shared by all
packages/field/        Field geometry and geographic↔field coordinate transforms
packages/simulator/    Phantom devices (Node CLI) that POST to the real API
e2e/                   Playwright end-to-end tests
docker-compose.yml     postgres + server + web
pnpm-workspace.yaml
```

Candidate versions checked against the npm registry on 2026-12-11 (pinned in P01-M01; the versions in use now are in the package manifests and `pnpm-lock.yaml`): fastify 5.12.x, @fastify/websocket 11.3.x, pg 8.23.x, zod 4.6.x, vitest 5.1.x, @playwright/test 1.66.x, Next.js 16.5.x, React 19.3.x. Local pnpm is 10.28.0 (latest 12.29.0) — confirm compatibility before upgrading.

### 6.3 Rates are independent
| Rate | Who sets it | Initial value |
|---|---|---|
| Sensor sampling | Device | iPhone ~1 Hz (assumption); phantom 0.1–20 Hz |
| Transmission | Device publisher; may batch samples | 1 Hz (P01-M01) |
| Server → browser broadcast | Server live hub; latest-sample-per-device, coalesced | ≤ 10 Hz per session (assumption; benchmark in P10) |
| Rendering | Browser `requestAnimationFrame`, interpolating between samples | display refresh; reduced-motion users get no interpolation |

### 6.4 Telemetry schema
Finalized in P01-M02 as `kinetics.telemetry/1`. See [telemetry-schema.md](telemetry-schema.md) for fields, validation, handling of missing, duplicate, late, invalid and stale data, and live-stream messages.

### 6.5 Storage
- `telemetry_sample` table, one row per sample (the athlete is bound via `session_device.athlete_id`): `session_id, device_id, seq, device_time, received_at, lat, lon, x_m, y_m, h_acc_m, speed_mps, speed_acc_mps, heading_deg, hr_bpm, battery, source jsonb, synthetic bool, position_input, late`.
- `UNIQUE (session_id, device_id, seq)` → idempotent ingestion (`ON CONFLICT DO NOTHING`); duplicates never distort metrics.
- Index `(session_id, device_time)` for replay. Out-of-order samples are stored and ordered by `device_time, seq` at read time.
- Partitioning/compression deferred to P10-M03 if measured growth requires it. Rough size estimate (assumption): ~150 B/row → 22 athletes × 1 Hz × 2 h ≈ 158 k rows ≈ 24 MB/session before indexes.

### 6.6 Coordinate frames
- Internal units SI. Field frame: origin at the back-left corner of the field including end zones; `x` along the length (0–109.73 m = 120 yd), `y` across (0–48.77 m = 53⅓ yd).
- Geographic → field: local tangent-plane projection using the WGS84 meridian and prime-vertical radii of curvature at the field's mid-latitude, then rotation by the field bearing (origin + bearing calibration). **Tested (P01-M04, D-020)** against GeographicLib WGS84 geodesics: corners and centre within 5 cm from the equator to 61°. The earlier spherical version was off by up to 0.62 m. Longitude differences are wrapped to ±180°, so a field across the antimeridian works (fixed in P07-M03).
- **Venues, fields and calibration (P07-M03, D-043, [`fields.md`](fields.md)):** a field's origin and bearing come from a least-squares rigid fit to two to four measured corners (closed-form 2-D Kabsch–Umeyama [S50], scale reported as a check only), or are entered by hand. Tested against GeographicLib at six locations: corner A within 5 cm, bearing within 0.03°. Sessions copy the calibration of the field they start on.
- Display converts to yards for American football.

### 6.7 Real-time streaming
- Browser subscribes to `/v1/sessions/:id/live` (WebSocket). Server pushes coalesced latest state per device plus `connection` state (`live`, `stale` after N× expected interval, `offline`).
- On reconnect, client re-fetches current snapshot over HTTP then resumes the stream — no reliance on WebSocket delivery guarantees.

### 6.8 Security (phased)
- P01: local development only; ingestion uses a per-device development token; no real people's data except the adult developer in P01-M04.
- P07-M01 (implemented 2026-12-12, [`security.md`](security.md), D-041): organizations, accounts with viewer/coach/admin roles, cookie sign-in, API tokens, per-device per-session credentials for telemetry, organization isolation checked on every route (declared access policy per route), Origin check against cross-site requests, access audit. The browser reaches the API through the web server's `/v1` forwarding (single origin).
- P07-M02 (2026-12-12, [`teams.md`](teams.md), D-042): teams, seasons and rosters per organization; athletes by school-controlled identifier (no email); practices and games as sessions of a season; device assignments bound at registration; attendance, notes and substitutions; synthetic only until the owner authorizes real student data.
- P07-M03 (2026-12-12, [`fields.md`](fields.md), D-043): venues and fields per organization, calibrations audited without coordinates; a field's location is the organization's information and goes nowhere else.
- P07-M04 (2026-12-13, [`enrollment.md`](enrollment.md), D-044): devices join with an invitation (QR code, single use) or a coach-approved session code, after the person confirms identity and a versioned tracking disclosure on the device; consent records; device credentials expire and can be removed.
- Always: input validation at the boundary (zod), parameterized SQL only, no secrets in the repo, HTTPS required for any non-localhost deployment.

### 6.9 Deployment
Docker Compose with three services (postgres, server, web). Target: runs on an existing school laptop or a small Linux VM; RAM target < 1 GB excluding dev tooling (to be measured in P10-M02).

### 6.10 Testing
- Vitest: schema validation, dedupe/out-of-order logic, coordinate transforms, metric functions.
- Integration: server + real PostgreSQL (Docker) — ingestion → persistence → query.
- Playwright: phantom device → API → DB → WebSocket → athlete moves in browser.
- GitHub Actions runs lint, type-check, unit, integration and e2e.

---

## 7. Walking skeleton plan (P01-M01 — the 2026-12-11 plan, implemented and approved the same day; see [ROADMAP P01-M01](../ROADMAP.md#p01-m01--first-live-athlete))

1. Convert the repo to a pnpm workspace; move the existing Next.js scaffold to `apps/web`.
2. `packages/telemetry`: v0 schema (minimal subset: deviceId, sessionId, seq, t, lat, lon, hAcc, synthetic).
3. `apps/server`: Fastify `POST /v1/telemetry`, SQL migration for `telemetry_sample`, `GET /v1/sessions/:id/trajectory`, WebSocket `/v1/sessions/:id/live`.
4. `packages/simulator`: one phantom device jogging a loop on a field, 1 Hz, marked `synthetic: true`, posting over HTTP.
5. `apps/web`: deliberately plain SVG football field with one moving dot, labeled "synthetic".
6. `docker-compose.yml` for PostgreSQL (and optionally server/web).
7. Tests: unit (schema, transform), integration (ingest→DB), one Playwright e2e verifying the dot moves and trajectory is retrievable.
8. Completion report with screenshot, actual test output, STOP.

---

## 8. Sources (checked 2026-12-11)

Most entries were verified via search-result listings and abstracts; full texts were not read unless noted. URLs are re-checked by HTTP request in NEXT.md test results.

| ID | Source | URL |
|---|---|---|
| S1 | Scott, Scott & Kelly (2016). Validity and reliability of GPS in team sport: brief review. *J Strength Cond Res* (PubMed 26439776) | https://pubmed.ncbi.nlm.nih.gov/26439776/ |
| S2 | Varley, Fairweather & Aughey (2012). Validity and reliability of GPS for measuring instantaneous velocity during acceleration, deceleration and constant motion. *J Sports Sci* 30(2):121-7 | https://pubmed.ncbi.nlm.nih.gov/22122431/ |
| S3 | Malone, Lovell, Varley & Coutts (2017). Unpacking the Black Box: Applications and Considerations for Using GPS Devices in Sport. *IJSPP* 12(S2) | https://pubmed.ncbi.nlm.nih.gov/27736244/ |
| S4 | Merry & Bettinger (2019). Smartphone GPS accuracy study in an urban environment. *PLOS ONE* (full text open access) | https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6638960/ |
| S5 | Apple Developer Documentation — CLLocation (horizontalAccuracy, speedAccuracy, courseAccuracy) | https://developer.apple.com/documentation/corelocation/cllocation |
| S6 | Bluetooth SIG — Heart Rate Service v1.0 specification | https://www.bluetooth.com/specifications/specs/heart-rate-service-1-0/ |
| S7 | Catapult — Vector product/blog (vendor material) | https://www.catapult.com/blog/catapult-vector-benchmark-athlete-monitoring |
| S8 | Independent comparison of Catapult 10 Hz GNSS with optical tracking (PMC10358465) | https://pmc.ncbi.nlm.nih.gov/articles/PMC10358465 |
| S9 | STATSports × TCU Football — Apex 2.0 workflow (vendor case study) | https://statsports.com/article/statsports-x-tcu-football-how-apex-2-0-helps-streamline-workflows |
| S10 | PlayerData — EDGE individual/teams pages (vendor) | https://playerdata.com/en-us/learnmore |
| S11 | Polar Team Pro — App Store listing and user manual | https://apps.apple.com/app/polar-team-pro/id977620787 |
| S12 | Hudl — High school football (Titan GPS) | https://www.hudl.com/solutions/high-school/football |
| S13 | floodlight (GitHub) and kloppy (GitHub) | https://github.com/floodlight-sports/floodlight · https://github.com/PySport/kloppy |
| S14 | Wellman, Coad, Goulet & McLellan (2016). Quantification of competitive game demands of NCAA Division I college football players using GPS. *J Strength Cond Res* | https://pubmed.ncbi.nlm.nih.gov/26382134/ |
| S15 | NFHS — Preparations must begin now to prevent heat-related illnesses in fall sports | https://nfhs.org/stories/preparations-must-begin-now-to-prevent-heat-related-illnesses-in-fall-sports-activities |
| S16 | MDN — Geolocation.watchPosition(); Apple Developer Forums thread 680387 (iOS 14.5 insecure-context denial) | https://developer.mozilla.org/docs/Web/API/Geolocation/watchPosition |
| S17 | Apple WWDC23 "Discover streamlined location updates" and related forum threads | https://developer.apple.com/videos/play/wwdc2023/10180 |
| S18 | Gilgen-Ammann, Schweizer & Wyss (2019). RR interval signal quality of a heart rate monitor and an ECG Holter at rest and during exercise. *Eur J Appl Physiol* | https://pubmed.ncbi.nlm.nih.gov/31004219/ |
| S19 | Apple WWDC25 session 322 (HealthKit workouts on iPhone) and Developer Forums on HR sampling | https://developer.apple.com/videos/play/wwdc2025/322 |
| S20 | U.S. Dept. of Education — Who is a "school official" under FERPA? | https://studentprivacy.ed.gov/faq/who-school-official-under-ferpa |
| S21 | Federal Register — Children's Online Privacy Protection Rule (2025-04-22) | https://www.federalregister.gov/documents/2025/04/22/2025-05904/childrens-online-privacy-protection-rule |
| S22 | NFHS — Player equipment changes highlight 2025 football rules revisions | https://nfhs.org/stories/player-equipment-changes-highlight-2025-high-school-football-rules-revisions |
| S23 | Gualtieri et al. (2023). High-speed running and sprinting in professional adult soccer: thresholds — systematic review | https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9968809/ |
| S24 | Impellizzeri et al. (2020). Acute:Chronic Workload Ratio: Conceptual Issues and Fundamental Pitfalls. *IJSPP* 15(6) | https://pmc.ncbi.nlm.nih.gov/articles/PMC7534938 |
| S25 | Sobolewski (2020). Relationships between internal and external load measures for Division I college football practice. *Sports* 8(12):165 — full text read 2026-12-11 | https://pmc.ncbi.nlm.nih.gov/articles/PMC7765175 |
| S26 | Johnson et al. (2025). In-season external training loads relative to competition load in American football. *Front Sports Act Living* 7:1662240 — full text | https://www.frontiersin.org/articles/10.3389/fspor.2025.1662240/full |
| S27 | Gleason, Sams, Salley, Pustina & Stone (2017). GPS analysis of a high school football scrimmage. *J Strength Cond Res* 31(8):2183–8 — abstract only | https://doi.org/10.1519/JSC.0000000000001691 |
| S28 | Pimenta et al. (2026). Sprint and high-speed running in soccer: absolute or normalized thresholds? *J Hum Kinet* 104:195–207 — abstract only | https://doi.org/10.5114/jhk/209540 |
| S29 | Varley, Jaspers, Helsen & Malone (2017). Methodological considerations when quantifying high-intensity efforts in team sport using GPS. *IJSPP* 12:1059–68 — abstract only | https://doi.org/10.1123/ijspp.2016-0534 |
| S30 | Delves, Aughey, Ball & Duthie (2021). The quantification of acceleration events in elite team sport: a systematic review. *Sports Med Open* 7:45 — full text (partly) | https://pmc.ncbi.nlm.nih.gov/articles/PMC8245618 |
| S31 | Harper, Carling & Kiely (2019). High-intensity acceleration and deceleration demands in elite team sports: systematic review and meta-analysis. *Sports Med* 49:1923–47 — abstract only | https://pmc.ncbi.nlm.nih.gov/articles/PMC6851047 |
| S32 | Akenhead, French, Thompson & Hayes (2014). The acceleration dependent validity and reliability of 10 Hz GPS. *J Sci Med Sport* 17:562–6 — abstract only | https://pubmed.ncbi.nlm.nih.gov/24041579/ |
| S33 | Jennings et al. (2010). Variability of GPS units for measuring distance in team sport movements. *IJSPP* 5:565–9 — abstract only | https://pubmed.ncbi.nlm.nih.gov/21266740/ |
| S34 | Townshend, Worringham & Stewart (2008). Assessment of speed and position during human locomotion using nondifferential GPS. *Med Sci Sports Exerc* 40:124–32 — abstract only | https://pubmed.ncbi.nlm.nih.gov/18091013/ |
| S35 | Dwyer & Gabbett (2012). GPS data analysis: velocity ranges and a new definition of sprinting for field sport athletes. *J Strength Cond Res* 26:818–24 — abstract only | https://pubmed.ncbi.nlm.nih.gov/22310509/ |
| S36 | Tanaka, Monahan & Seals (2001). Age-predicted maximal heart rate revisited. *J Am Coll Cardiol* 37:153–6 — abstract only | https://pubmed.ncbi.nlm.nih.gov/11153730/ |
| S37 | Cicone et al. (2019). Age-based prediction of maximal heart rate in children and adolescents: systematic review and meta-analysis. *Res Q Exerc Sport* 90:417–28 — abstract only | https://pubmed.ncbi.nlm.nih.gov/31157608/ |
| S38 | Carli et al. (2023). Prediction equations for maximal heart rate in obese and nonobese children and adolescents. *Rev Paul Pediatr* 41:e2021397 — abstract only | https://pmc.ncbi.nlm.nih.gov/articles/PMC9984157 |
| S39 | Shaw et al. (2020). Validity of the session-RPE method… (secondary source for Edwards' and Banister's TRIMP formulas). *Front Physiol* 11:480 — full text | https://pmc.ncbi.nlm.nih.gov/articles/PMC7240108/ |
| S40 | Daanen et al. (2012). A systematic review on heart-rate recovery to monitor changes in training status in athletes. *IJSPP* 7:251–60 — abstract only | https://pubmed.ncbi.nlm.nih.gov/22357753/ |
| S41 | Buchheit (2014). Monitoring training status with HR measures: do all roads lead to Rome? *Front Physiol* 5:73 — full text | https://pmc.ncbi.nlm.nih.gov/articles/PMC3936188/ |
| S42 | Delaney, Scott, Thornton et al. (2015). Establishing duration-specific running intensities from match-play analysis in rugby league. *IJSPP* — abstract only | https://pubmed.ncbi.nlm.nih.gov/26023738/ |
| S43 | Delaney, Thornton, Pryor et al. (2017). Peak running intensity of international rugby: implications for training prescription. *IJSPP* — abstract only | https://pubmed.ncbi.nlm.nih.gov/27967337/ |
| S44 | Campbell & Gardner (1988). Calculating confidence intervals for some non-parametric analyses. *BMJ* 296:1454 — citation only | https://pubmed.ncbi.nlm.nih.gov/3132290/ |
| S45 | Bland, M. *An Introduction to Medical Statistics*, web supplement: confidence interval for a median (cites Conover 1980) — web page | https://www-users.york.ac.uk/~mb55/intro/cicent.htm |
| S46 | Johnston, Watsford, Kelly, Pine & Spurrs (2014). Validity and interunit reliability of 10 Hz and 15 Hz GPS units for assessing athlete movement demands. *J Strength Cond Res* — abstract only | https://pubmed.ncbi.nlm.nih.gov/24276300/ |
| S47 | Thornton, Delaney, Duthie & Dascombe (2019). Developing athlete monitoring systems in team sports: data analysis and visualization. *IJSPP* — abstract only | https://pubmed.ncbi.nlm.nih.gov/30676144/ |
| S48 | NFHS football field 360 × 160 ft (120 × 53⅓ yd incl. end zones), via secondary sources citing the NFHS rules book (2011, 2012 editions); current rules book not read | https://coversports.com/resources/field-guides/high-school-football-field-dimensions-guide |
| S49 | GPS.gov, GPS Accuracy: smartphones typically within 4.9 m (16 ft) under open sky (page not updated since Feb 2025) | https://www.gps.gov/systems/gps/performance/accuracy/ |
| S50 | Umeyama (1991). Least-squares estimation of transformation parameters between two point patterns. *IEEE TPAMI* 13(4):376–380, doi:10.1109/34.88573 — citation only | https://doi.org/10.1109/34.88573 |
| S51 | IFAB Laws of the Game, Law 1 The Field of Play, §1.3–1.4 (read; "latest") | https://www.theifab.com/laws/latest/the-field-of-play/ |

S25–S41 were found and read by a research pass on 2026-12-11 (PubMed abstracts via Europe PMC). Not verified: primary texts of Edwards (1993) and Banister (1991); the standard error of Tanaka's equation; Gleason's velocity cut-offs (not in the abstract); any validated stationary-speed cut-off; any acceleration validation at ~1 Hz.

S48–S51 were checked on 2026-12-12 for P07-M03: S51 read directly; S48–S50 from search summaries (S48 and S49 as described, S50 citation details only).

S42–S47 were found by a research pass on 2026-12-12 (abstracts via Europe PMC; S45 read as a web page; S44 by citation only). The minimum n of 6 for a 95 % interval for a median was computed from the exact binomial rule, not taken from a table. Thornton et al. [S47] discuss analysis and visualisation of monitoring data in general; they were not found to recommend median and IQR specifically.

---

## 9. Open questions, risks and research blockers

1. **No coach validation.** Workflow needs (§3) are inferred. Recommend 3–5 owner-arranged conversations with high school coaches before P02-M02.
2. **No high school football GPS literature found** in this pass; the football evidence is NCAA/NFL [S14]. Movement simulation (P03-M02) and thresholds must be labeled as adult/college-derived.
3. **iPhone accuracy on open fields** is unquantified for current models — measure in P01-M04 and P15-M02.
4. **Browser background behavior on current iOS** — verify on device in P01-M04.
5. **Licensing** is undecided (P12-M04). Until a license is chosen the repository is not yet legally "open source" — consider prioritizing P12-M04 earlier (owner decision).
6. **Affordable hardware** researched by model and price in P08-M06 (`docs/hardware.md`, D-050). No device has been bought or physically tested.
7. **Legal**: FERPA/COPPA/state law obligations require qualified review before real student data (P07-M01).
8. **Tooling blocker:** this Linux environment has no Xcode, so native iOS builds cannot be verified here. Since P08-M01 the platform-independent Swift core (`ios/KineticsCore`) is built and tested on Linux with the swift.org toolchain, in CI and against the API; the app target needs Xcode on macOS (`docs/ios/architecture.md`, D-045).
