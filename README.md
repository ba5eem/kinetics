# Kinetics by Cyclebyte

**Free, open-source, self-hosted sports intelligence for schools and amateur teams.**

Live SVG field coaching, deterministic fault-injecting simulation, session replay, digital playbooks, planned-vs-executed route comparison, venue field calibration, and a native Swift iOS / Apple Watch athlete app — all running locally from a single Docker Compose stack with zero ads, zero trackers, and zero cloud lock-in.

> **[Interactive Architecture & Live Telemetry Sandbox →](https://witty-coast-0012c0a10.4.azurestaticapps.net)**  
> **Status:** Under active development (paused at Phase 8 — Phases P00–P08 built and verified in Docker & Simulators; physical iPhone, BLE strap, and Apple Watch field validation pending. **Not yet ready for real student athletes.**)

<p align="center">
  <img src="website/assets/play-execution-synthetic.webp" alt="Kinetics planned versus executed play overlay on an American football field with synthetic athlete trails and accuracy bands" width="100%">
  <br>
  <sub><b>SYNTHETIC DATA:</b> Planned play routes overlaid on recorded athlete trails and GPS accuracy bands in the Coaching Web App.</sub>
</p>

---

## Visual Tour

| Live Sideline Coaching & Replay | Digital Playbook & Timeline Editor |
|---|---|
| ![Live coaching field with 11 synthetic athletes, sparklines, and outdoor theme](website/assets/live-coaching-synthetic.webp) | ![Digital playbook editor showing Trips motion corner routes and synchronized timeline](website/assets/playbook-editor-synthetic.webp) |
| Real-time WebSocket SVG field with speed, HR, coverage, and spacing overlays, light/dark/outdoor high-contrast modes, drill markers, and full-session timeline scrubbing. | Draw formations, pre-snap motions, blocks, and routes on a synchronized timeline, then compare each recorded rep against the planned play. |

<p align="center">
  <img src="website/assets/ios-athlete-simulator.webp" alt="Native SwiftUI iOS athlete app in the iOS Simulator showing Bluetooth heart-rate strap pairing, live recording, and offline recovery" width="100%">
  <br>
  <sub><b>iOS SIMULATOR:</b> Native SwiftUI athlete app with QR/code enrollment, Bluetooth Heart Rate Service strap pairing, live recording status, and offline journal recovery.</sub>
</p>

---

## System Architecture

```text
iOS App (Core Location · BLE HRS · Watch Mirroring) ─┐
Phantom Simulator (Deterministic Football Squads)  ──┴──▶ POST /v1/telemetry (Batched SI JSON · Expiring Device Bearer)
                                                                       │
Browser (Coach UI · /publish · /enroll) ──▶ Next.js Web App ── /v1/* ──▼──▶ Fastify API (Zod · RBAC · Dedup · Audit)
  (Optional Caddy LAN HTTPS for phones)  ◀── WS /v1/sessions/:id/live ──────┤
                                                                            ├──▶ PostgreSQL 16 (14 SQL migrations)
                                                                            └──▶ In-Process LiveHub (Session Pub/Sub)
```

The browser communicates only with the Next.js web server, which proxies `/v1/*` (both REST and WebSocket upgrades) over the internal Docker network to Fastify. Every request is checked against the signed-in account's role (`viewer`, `coach`, `admin`) and organization (`org_id`), returning `404` for cross-tenant IDs.

---

## Key Engineering Decisions

Architecture decisions and tradeoffs are recorded in [`DECISIONS.md`](DECISIONS.md) (D-001 through D-051). Highlights:

| Decision | Implementation | Why it matters |
|---|---|---|
| **Modular monolith + Postgres** | `apps/server` (Fastify + PostgreSQL 16) | Avoids Redis, Kafka, MQTT, and microservices until measured benchmarks justify them. One `docker compose up` is realistic for a school IT admin to self-host. |
| **HTTP uplink + WebSocket downlink** | `POST /v1/telemetry` + `WS /v1/sessions/:id/live` | Batched HTTP makes offline retries, deduplication, and backpressure simple; WebSockets give coaches low-latency live updates with an immediate state snapshot on connect. |
| **Umeyama least-squares field calibration** | [`packages/field/src/calibration.ts`](packages/field/src/calibration.ts) | Two-pass closed-form rigid fit maps 2–4 measured GPS corners to field metres, returning per-corner residuals, RMS error, and a scale sanity check without distorting field size. |
| **Accuracy-gated play execution** | [`packages/metrics/src/execution.ts`](packages/metrics/src/execution.ts) | Uses Hungarian assignment to match recorded devices to drawn playbook players and refuses route comparison whenever median GPS accuracy exceeds `±5.0 m`. |
| **Foundation-only Swift core** | [`ios/KineticsCore`](ios/KineticsCore) | Isolates recording rules, append-only offline journal (`queue.jsonl`, up to 12 h / 43,200 fixes), BLE GATT Heart Rate Service decoding, and Watch mirroring from Apple UI frameworks so 80+ Swift tests run natively on Linux CI. |
| **Honest telemetry & SI units** | [`packages/telemetry`](packages/telemetry) | All internal values use SI units (`m`, `m/s`, `s`, `bpm`, `deg`) converted only at the display edge. Unknown values are `null` (never `0`), synthetic data is always labelled, and dropped devices render hollow/dashed at their last-known position. |
| **Defense-in-depth multi-tenancy** | [`apps/server/src/auth`](apps/server/src/auth) | Explicit per-route access guards, `scrypt` (`N=2^17`) passwords with lockout, HttpOnly `SameSite=Lax` cookies, SHA-256 hashed enrollment codes, and per-device per-session expiring credentials. |

---

## Quick Start (Docker)

The only requirement is [Docker](https://docs.docker.com/get-docker/). You do not need Node, pnpm, or PostgreSQL installed locally.

```bash
docker compose up --build
```

This starts PostgreSQL 16, the Fastify API (`http://localhost:4000`), and the Next.js web app (`http://localhost:3000`).

1. **Create the first organization & admin:** Read the one-time setup code printed by the server (`docker compose logs server`, or set `KINETICS_SETUP_CODE`, 12 to 40 characters, in `.env`), then open `http://localhost:3000` to complete first-run setup.
2. **Create a Coach API token:** Under **Administration → API tokens**, create a **Coach** token and save it to `.env` (git-ignored):
   ```bash
   KINETICS_API_TOKEN=<the kt_… token>
   ```
3. **Stream a synthetic squad:** Click **Start session** in the web app, then connect the fault-injecting phantom simulator in a second terminal:
   ```bash
   docker compose run --rm simulator --session <session-id>
   ```
   Explore live overlays, mark drills/moments, end the session, and open **Replay**, **Metrics**, **Spatial**, or **Plays run** — or visit `http://localhost:3000/lab` to run reproducible synthetic scenarios directly from the browser.

Stop the stack with `docker compose down` (add `-v` to wipe the local database).

### Additional Workflows
- **Simulation Lab (`/lab`):** Virtual teams, scenarios (`scrimmage`, `routes`, `7-on-7`, etc.), device profiles, impairments, CSV/JSON export, and exact seed reproductions ([`docs/simulation-lab.md`](docs/simulation-lab.md)).
- **Teams & Venues (`/teams`, `/venues`):** Synthetic rosters, practices/games, attendance/substitutions, and 2–4 corner GPS field calibration ([`docs/teams.md`](docs/teams.md), [`docs/fields.md`](docs/fields.md)).
- **Device Enrollment (`/sessions/:id/enroll`):** Single-use QR / 8-character invites and 6-character session codes with 4-digit match-number approval, versioned tracking disclosure, and instant revocation ([`docs/enrollment.md`](docs/enrollment.md)).
- **LAN HTTPS for Developer Phone Testing:** `KINETICS_HTTPS_HOST=<your-lan-ip> docker compose --profile https up --build` exposes Caddy HTTPS on `:8443` for testing `/publish` on your own phone ([`docs/iphone-testing.md`](docs/iphone-testing.md)).
- **Admin CLI:** `docker compose exec server node_modules/.bin/tsx src/admin-cli.ts list-orgs` (`create-org`, `claim-org`, `reset-password`).

---

<details>
<summary><b>Local Development Without Docker &amp; Running Tests</b></summary>

Requirements: **Node.js 22+** (`.nvmrc`), **pnpm 10** (`corepack enable`), and **PostgreSQL 16** (or `pnpm db:up`).

```bash
pnpm install
pnpm db:up          # starts PostgreSQL in Docker
pnpm dev            # runs migrations, Fastify API (:4000), and Next.js web (:3000)
pnpm simulate       # streams 22 synthetic athletes (requires KINETICS_API_TOKEN in .env)
```

**Verification suites:**
```bash
pnpm lint
pnpm typecheck
pnpm test           # Vitest unit + integration (disposable TEST_DATABASE_URL)
pnpm test:e2e       # Playwright E2E + axe accessibility checks
cd ios/KineticsCore && swift test   # Swift 6.4 Linux core tests
```

</details>

---

## Repository Layout

| Path | Description |
|---|---|
| `apps/server` | Fastify API: telemetry ingestion, RBAC & multi-tenancy, WebSocket LiveHub, replay, play execution, Simulation Lab runner, 14 SQL migrations |
| `apps/web` | Next.js coaching UI: live SVG field, replay, metrics, spatial heatmaps, digital playbook, teams, venues, enrollment, Simulation Lab |
| `packages/telemetry` | Versioned Zod telemetry schema (`kinetics.telemetry/1`), enrollment codes, and API contracts |
| `packages/field` | Field geometry, WGS84 ↔ field transforms, closed-form Umeyama corner calibration |
| `packages/metrics` | Distance, speed, sprints, HR zones, spatial heatmaps, explainable observations, Hungarian play-execution comparison |
| `packages/playbook` | Playbook domain model, formations, routes, and timeline calculations |
| `packages/simulator` | Deterministic football scenarios, fault injection, and phantom devices targeting the production API |
| `ios/KineticsCore` | Foundation-only Swift core (wire format, offline journal, BLE HRS, Watch rules), tested on Linux |
| `ios/KineticsAthlete` | Native SwiftUI iOS & watchOS app (Core Location, Live Activity, Core Bluetooth, HealthKit workout mirroring) |
| `e2e` | Playwright end-to-end and WCAG accessibility test suites |
| `website` | Interactive engineering showcase & under-development landing site (deployed to Azure Static Web Apps) |
| `docs/` | Architecture, metrics formulas, security model, hardware research, and design specs |

---

## Principles, Safety & Known Limitations

- **Free & self-hosted:** No ads, subscriptions, third-party analytics, or phoning home. Schools own and control all data.
- **Safety:** Never wear phones or consumer watches in contact or collision drills. Kinetics is **not a medical device** and makes no injury, concussion, or clinical claims.
- **Honest verification:** No physical iPhone, real Bluetooth chest strap, or physical Apple Watch has been field-tested yet (Apple Watch workout mirroring cannot run in Simulators). Do not use with real student data until physical validation, security review, and owner authorization are complete.
- **Licensing:** No open-source license has been finalized yet (planned for P12-M04).
