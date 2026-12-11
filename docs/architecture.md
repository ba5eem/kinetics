# Architecture and Domain Research

Status: **P00-M01 draft — awaiting owner approval.** Nothing in this document is implemented yet.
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
| **PlayerData EDGE** | GPS vests marketed to youth, high school and grassroots; subscription-only, priced per unit per year [S10]. | Proof that a lower-cost tier exists for schools, but it is still a recurring cost — the gap we serve. | Subscription model (prohibited for us). |
| **Polar Team Pro** | Sensor with GPS, inertial and heart rate; streams *live* to an iPad over Bluetooth during training; coach can compare players and add markers; post-session summaries and heat maps [S11]. The separate "Polar Team" app warns Bluetooth range limits it to indoor use [S11]. | The best match for our live-coaching workflow: live view → markers → instant summary. Also confirms **Bluetooth range is a real constraint**; phones must relay over Wi-Fi/cellular, not BLE-to-coach. | Hardware lock-in; feature removal complaints in reviews show the cost of closed software. |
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
| Third-party GNSS / tracker | Device-dependent | Device-dependent | Device-dependent | Only if it exposes live data via a documented protocol. P08-M06. |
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
 iOS app (later) ─┤   /v1/telemetry      │   (zod schema v0)   (PostgreSQL)   │           │
 3rd-party ───────┘                      │ query API (sessions, trajectories) │           │
                                         └────────────────────────────────────┼───────────┘
                                                                  WebSocket   ▼
                                                  apps/web (Next.js) — field view, replay
```

One deployable server process + PostgreSQL + the Next.js web app. No broker, cache or time-series extension until benchmarks (P10-M02) justify one.

### 6.2 Repository layout (to be created in P01-M01)

```
apps/web/              Next.js coaching app (the current root scaffold moves here)
apps/server/           Fastify: ingestion, query API, WebSocket hub, migrations
packages/telemetry/    Versioned telemetry schema (zod) + TS types; shared by all
packages/field/        Field geometry and geographic↔field coordinate transforms
packages/simulator/    Phantom devices (Node CLI) that POST to the real API
e2e/                   Playwright end-to-end tests
docker-compose.yml     postgres + server + web
pnpm-workspace.yaml
```

Candidate versions checked against the npm registry on 2026-12-11 (to be pinned in P01-M01): fastify 5.12.x, @fastify/websocket 11.3.x, pg 8.23.x, zod 4.6.x, vitest 5.1.x, @playwright/test 1.66.x, Next.js 16.5.x, React 19.3.x. Local pnpm is 10.28.0 (latest 12.29.0) — confirm compatibility before upgrading.

### 6.3 Rates are independent
| Rate | Who sets it | Initial value |
|---|---|---|
| Sensor sampling | Device | iPhone ~1 Hz (assumption); phantom 0.1–20 Hz |
| Transmission | Device publisher; may batch samples | 1 Hz (P01-M01) |
| Server → browser broadcast | Server live hub; latest-sample-per-device, coalesced | ≤ 10 Hz per session (assumption; benchmark in P10) |
| Rendering | Browser `requestAnimationFrame`, interpolating between samples | display refresh; reduced-motion users get no interpolation |

### 6.4 Telemetry schema v0 (draft, finalized in P01-M02)
One HTTP request carries a batch of samples from one device:

```jsonc
{
  "schema": "kinetics.telemetry/0",
  "deviceId": "dev_…",            // registered device
  "sessionId": "ses_…",
  "samples": [{
    "seq": 1042,                     // per-device monotonic; dedupe key with deviceId+sessionId
    "t": "2026-12-11T15:04:05.123Z", // device-measured UTC time
    "lat": 21.30, "lon": -157.85,    // WGS84, nullable
    "hAcc": 4.8,                     // metres, nullable (unknown ≠ 0)
    "speed": 3.2, "speedAcc": 0.4,   // m/s, nullable
    "heading": 87.0, "headingAcc": 10,// degrees true, nullable
    "hr": null,                      // bpm, nullable
    "battery": 0.82,                 // 0–1, nullable
    "source": { "position": "gnss.ios.web", "hr": null },
    "synthetic": false
  }]
}
```
Server adds `receivedAt` and computed field coordinates `(x, y)`. Capabilities (which fields a device can ever provide) are registered per device, so "not reported" can be distinguished from "not capable".

### 6.5 Storage
- `telemetry_sample` table, one row per sample: `session_id, device_id, athlete_id, seq, device_time, received_at, lat, lon, x_m, y_m, h_acc_m, speed_mps, speed_acc_mps, heading_deg, hr_bpm, battery, source jsonb, synthetic bool`.
- `UNIQUE (session_id, device_id, seq)` → idempotent ingestion (`ON CONFLICT DO NOTHING`); duplicates never distort metrics.
- Index `(session_id, device_time)` for replay. Out-of-order samples are stored and ordered by `device_time, seq` at read time.
- Partitioning/compression deferred to P10-M03 if measured growth requires it. Rough size estimate (assumption): ~150 B/row → 22 athletes × 1 Hz × 2 h ≈ 158 k rows ≈ 24 MB/session before indexes.

### 6.6 Coordinate frames
- Internal units SI. Field frame: origin at the back-left corner of the field including end zones; `x` along the length (0–109.73 m = 120 yd), `y` across (0–48.77 m = 53⅓ yd).
- Geographic → field: local tangent-plane projection around the field centre (equirectangular approximation; error is negligible at field scale — **assumption** to be confirmed by tests against surveyed points in P01-M04/P07-M03), then rotation + translation from field calibration (two surveyed corners minimum).
- Display converts to yards for American football.

### 6.7 Real-time streaming
- Browser subscribes to `/v1/sessions/:id/live` (WebSocket). Server pushes coalesced latest state per device plus `connection` state (`live`, `stale` after N× expected interval, `offline`).
- On reconnect, client re-fetches current snapshot over HTTP then resumes the stream — no reliance on WebSocket delivery guarantees.

### 6.8 Security (phased)
- P01: local development only; ingestion uses a per-device development token; no real people's data except the adult developer in P01-M04.
- P07: organizations, roles, session-scoped device credentials, tenant isolation enforced in every query, audit log.
- Always: input validation at the boundary (zod), parameterized SQL only, no secrets in the repo, HTTPS required for any non-localhost deployment.

### 6.9 Deployment
Docker Compose with three services (postgres, server, web). Target: runs on an existing school laptop or a small Linux VM; RAM target < 1 GB excluding dev tooling (to be measured in P10-M02).

### 6.10 Testing
- Vitest: schema validation, dedupe/out-of-order logic, coordinate transforms, metric functions.
- Integration: server + real PostgreSQL (Docker) — ingestion → persistence → query.
- Playwright: phantom device → API → DB → WebSocket → athlete moves in browser.
- GitHub Actions runs lint, type-check, unit, integration and e2e.

---

## 7. Walking skeleton plan (P01-M01 — implemented 2026-12-11; see NEXT.md)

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

---

## 9. Open questions, risks and research blockers

1. **No coach validation.** Workflow needs (§3) are inferred. Recommend 3–5 owner-arranged conversations with high school coaches before P02-M02.
2. **No high school football GPS literature found** in this pass; the football evidence is NCAA/NFL [S14]. Movement simulation (P03-M02) and thresholds must be labeled as adult/college-derived.
3. **iPhone accuracy on open fields** is unquantified for current models — measure in P01-M04 and P15-M02.
4. **Browser background behavior on current iOS** — verify on device in P01-M04.
5. **Licensing** is undecided (P12-M04). Until a license is chosen the repository is not yet legally "open source" — consider prioritizing P12-M04 earlier (owner decision).
6. **Affordable hardware** (straps, GNSS receivers) not yet researched by model or price — deferred to P08-M06 by the roadmap.
7. **Legal**: FERPA/COPPA/state law obligations require qualified review before real student data (P07-M01).
8. **Tooling blocker (future):** this Linux environment has no Xcode/Swift; native iOS builds (P08) cannot be verified here.
