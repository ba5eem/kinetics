# Kinetics by Cyclebyte

Free, open-source sports intelligence for schools, amateur teams and sporting organisations that cannot afford professional athlete monitoring. It is self-hosted, with no accounts, ads or tracking.

> **Status: production coaching dashboard (P04), foundational metrics (P05-M01) and individual athlete analysis (P05-M02, awaiting approval).** Start and end a session in the web app, stream a squad of phantom (simulated) athletes through the real API into the **live coaching view**: teams and positions, movement direction, speed, heart rate, trails, accuracy, connection state, the drill, athlete inspection, group filters, side-by-side comparison and event marking ([`docs/design/live-coaching.md`](docs/design/live-coaching.md)). On the field: pan and zoom by mouse, touch or keyboard, athlete isolation, position groups, 10 s to 3 min of movement history, speed and heart-rate bands, field coverage, formation spacing and accuracy, each offered only when the measurements exist ([`docs/design/field-interactions.md`](docs/design/field-interactions.md)). Then replay the stored session with play, pause, scrubbing and speed controls, and open its **metrics**: distance, speeds, moving time, high-speed running, sprints, accelerations (10 Hz devices only), heart-rate statistics, zones, load and recovery, per session or drill, each with its data quality and the reason when a value is unknown ([`docs/metrics.md`](docs/metrics.md)). Each athlete has a **history** across sessions (`/athletes`): trends against their own median, records, a session timeline and like-for-like comparisons that block values from different kinds of device ([`docs/athlete-analysis.md`](docs/athlete-analysis.md)). Injected faults (disconnects, delays, duplicates, position gaps, a malformed packet) show how imperfect telemetry is handled. Phantom devices can follow synthetic football drills and an 11-on-11 scrimmage, with synthetic heart rate and fatigue ([`docs/physiology.md`](docs/physiology.md); illustrative, not for medical use). The **Simulation Lab** (`/lab`) runs all of this from the browser: virtual teams, scenarios, device settings and failures, pause and speed, export, and exact reproductions ([`docs/simulation-lab.md`](docs/simulation-lab.md)). Team sessions are **synthetic**. An adult developer can also send their own phone's browser location from `/publish` as a labelled **developer test** ([`docs/iphone-testing.md`](docs/iphone-testing.md)). This is not ready for real athletes. See `ROADMAP.md` and `NEXT.md`.

## What works today

```
phantom device ───────── HTTP POST /v1/telemetry ─────────▶ Fastify server ──▶ PostgreSQL
phone browser (/publish) ─HTTPS─▶ web /api/publish (allowlist) ─▶     │
                                                                      │ WebSocket /v1/sessions/:id/live
                                                                      ▼
                                       Next.js web app (start/end session, live field, replay)
```

## Quick start (Docker)

The only requirement is [Docker](https://docs.docker.com/get-docker/) (Docker Desktop on macOS or Windows). You don't need Node, pnpm or PostgreSQL.

```bash
docker compose up --build
```

This starts PostgreSQL, the API (http://localhost:4000) and the web app (http://localhost:3000). The first build takes a few minutes.

Open http://localhost:3000 and press **Start session**. The session page is the live coaching view ([`docs/design/live-coaching.md`](docs/design/live-coaching.md)); until devices join, it shows the command that connects the phantom squad to it. Run it in a second terminal; it sends **synthetic** telemetry for 22 athletes at 1 Hz, five of them with injected faults:

```bash
docker compose run --rm simulator --session <session id from the page>
```

Select athletes on the field or in the roster to inspect them, filter by team or position, compare up to three, and mark moments or start and end drills in the session log. Press **End session** (in the session log) when done (tracking stops for every device), then **Replay** to play the stored session back: play, pause, scrub the timeline, change the speed (0.5×–16×). The replay position is kept in the address, so a refresh or a shared link opens at the same moment.

Without `--session`, the simulator creates a new session of its own and prints a "Watch live" link. Options: `--count 60` (stop after 60 samples per athlete), `--athletes 11`, `--faults none`, `--hz 2`, `--seed 7`, device profiles and impairments such as `--profile watch-gnss-hr`, `--loss 0.05` or `--outage 30:10` (`--list-profiles`; see [`docs/simulator.md`](docs/simulator.md)), and synthetic football scenarios such as `--scenario scrimmage` (warm-up, conditioning, routes, 7-on-7, coverage, 11-on-11; `--list-scenarios`; see [`docs/football-movement.md`](docs/football-movement.md)). The wire format is described in [`docs/telemetry-schema.md`](docs/telemetry-schema.md).

### Simulation Lab

Open http://localhost:3000/lab to run synthetic sessions without a terminal:
- create a virtual team of synthetic athletes and adjust their characteristics;
- choose a scenario, the device profile, sampling rate, impairments and planned failures;
- start the run, then pause it, change its speed (0.5×–10×), disconnect a device while it runs, or stop it;
- watch it live or replay it like any session;
- export the telemetry as CSV or JSON (every row is marked synthetic);
- **reproduce** a run, which stores identical telemetry.

See [`docs/simulation-lab.md`](docs/simulation-lab.md).

### Teams, rosters, practices and games

Open http://localhost:3000/teams (synthetic rosters only, until real student data is authorized):
- add a team and a season, then build its roster: school ID (the school's own identifier, never an email), name, jersey number, positions and the device each athlete wears; **Fill with synthetic athletes** assigns `phantom-01`, `phantom-02`, …;
- start a practice or a game from the season, and connect the phantom squad with the command on its page: each assigned device appears as its rostered athlete;
- keep the session record: attendance (present, late, excused, absent, or not recorded), notes, substitutions in games, and the drills from the live view.

See [`docs/teams.md`](docs/teams.md).

### Venues and fields

Open http://localhost:3000/venues:
- add a venue and its fields (American football, soccer or a custom area), or **Add demo venue (synthetic)** for a ready-made fictional one;
- calibrate a field from two to four measured corners (typed, pasted as "lat, lon", or **Measure here** with the browser's location while standing on the corner, over HTTPS), check the fit, then save; or enter corner A and the bearing by hand;
- start a session on a calibrated American football field from the start page or a season.

See [`docs/fields.md`](docs/fields.md).

### Enrolling devices

Open a session, then **Devices and enrollment** (`/sessions/<id>/enroll`):
- record an athlete's consent (synthetic for synthetic athletes), then **Invite**: the athlete scans the QR code or types the code at `/enroll` on their own device, confirms it is them and reads what will be shared, and joins;
- or **Open a session code** for several people: each join shows a 4-digit number that you match before approving;
- every device is listed with how it joined and its permission, which expires (default 12 h, `KINETICS_DEVICE_CREDENTIAL_HOURS`), ends with the session, and stops at once when you remove the device or consent is withdrawn.

Phones must reach the address in the QR code, and only HTTPS pages get location (see below). See [`docs/enrollment.md`](docs/enrollment.md).

Stop everything with `docker compose down`. Add `-v` to also delete the database.

### Testing with your own iPhone (adult developer only)

Safari only shares location with HTTPS pages, so an optional Caddy service adds HTTPS on your local network:

```bash
KINETICS_HTTPS_HOST=192.168.1.20 docker compose --profile https up --build
```

Then open `https://192.168.1.20:8443/publish` on the phone (your computer's address). The one-time certificate setup, safety rules and the full test procedure are in [`docs/iphone-testing.md`](docs/iphone-testing.md). Only the session creator's own location, outdoors and non-contact; never athletes or students.

If port 5432, 4000 or 3000 is already in use, set `POSTGRES_PORT`, `API_PORT` or `WEB_PORT`, for example `WEB_PORT=3001 docker compose up --build`. Ports are published on 127.0.0.1 only, because the read API has no login until the security phase (P07).

## Development without Docker (optional)

For contributors who want hot reload or to run the tests.

Requirements: Node.js 22+ (`.nvmrc`; installs refuse older Node), pnpm 10, and PostgreSQL 16 (local, or the Docker Compose service).

**Getting pnpm.** This repository is a pnpm workspace, so `npm install` will not work. The simplest way is Corepack, which ships with Node.js 22 and 24. It installs the exact pnpm version pinned in `package.json`:

```bash
corepack enable
```

If `corepack` is not found (Node.js 25+ no longer bundles it), install pnpm with npm instead:

```bash
npm install -g pnpm@10
```

Check it with `pnpm --version`.

**Switched Node versions?** Native packages (Next.js, Tailwind) are downloaded for the Node that ran `pnpm install`, including its CPU type (Apple Silicon vs Intel/Rosetta). After changing Node, reinstall from scratch:

```bash
rm -rf node_modules apps/*/node_modules packages/*/node_modules e2e/node_modules apps/web/.next && pnpm install
```

```bash
pnpm install
```

**Database.** Either start PostgreSQL in Docker:

```bash
pnpm db:up
```

or use your own PostgreSQL 16 (for example `brew install postgresql@16`) and create the role and database once:

```bash
psql postgres -c "CREATE ROLE kinetics LOGIN PASSWORD 'kinetics'" -c "CREATE DATABASE kinetics OWNER kinetics"
```

**Run.** The first `pnpm dev` creates `.env` from `.env.example`:

```bash
pnpm dev               # API on :4000 (runs migrations on start) + web on :3000
```

**First run.** Open http://localhost:3000. A new install asks for the **setup code** the API prints when it starts (or set `KINETICS_SETUP_CODE` in `.env`), then creates your organization and its first administrator. Add coaches and viewers under **Administration** ([`docs/security.md`](docs/security.md)).

In a second terminal, start the phantom squad (22 synthetic athletes at 1 Hz). It needs a coach API token: create one under **Administration → API tokens**, then:

```bash
KINETICS_API_TOKEN=kt_… pnpm simulate
```

Open the "Watch live" link it prints, or http://localhost:3000.

## Tests

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test              # unit + integration (needs PostgreSQL; TEST_DATABASE_URL, default kinetics_test)
```

```bash
pnpm test:e2e          # Playwright: phantom → API → DB → WebSocket → browser (E2E_DATABASE_URL, default kinetics_e2e)
```

The test databases must be disposable: the integration tests drop and recreate their tables.

The iPhone app's Swift core (`ios/KineticsCore`, Foundation only) is built and tested on Linux with Swift 6.4 ([swift.org](https://www.swift.org/install/)); it is meant to build on macOS too, which has not been verified yet:

```bash
cd ios/KineticsCore && swift test
```

To run the Swift client against a running API with a fresh, disposable database (it performs first-run setup):

```bash
KINETICS_API=http://127.0.0.1:4000 KINETICS_SETUP_CODE=<setup code> ios/KineticsCore/scripts/live-contract.sh
```

## Repository layout

| Path | What |
|---|---|
| `apps/server` | Fastify API: ingestion, query API, WebSocket live hub, export, Simulation Lab runner, SQL migrations |
| `apps/web` | Next.js coaching web app |
| `packages/telemetry` | Telemetry schema `kinetics.telemetry/1` (zod) and API types |
| `packages/field` | Field geometry, geographic ↔ field transforms, unit conversion |
| `packages/simulator` | Phantom devices that use the production ingestion API; simulated clock, virtual teams and lab run specification |
| `e2e` | Playwright end-to-end tests |
| `ios/KineticsCore` | Swift core of the native iPhone app (wire format, enrollment, recording rules), tested on Linux; architecture in `docs/ios/architecture.md` |
| `website` | Static "coming soon" page for the public site (no scripts, no analytics) |
| `deploy/caddy` | Optional local HTTPS (Compose profile `https`) for phone testing |
| `docs/` | Architecture, metrics and design guide (`docs/design/README.md`) |

## Principles

Free and open source, self-hosted, no telemetry about users, school-controlled data. Unknown measurements are shown as unknown, never as zero. Synthetic data is always labelled. Not a medical device. Full rules: `CLAUDE.md`.

No open-source licence has been chosen yet (P12-M04).
