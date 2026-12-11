# NEXT — Current State

_Last updated: 2026-12-11_

## Owner approval pending: **YES** (P01-M01)
Do not begin any new milestone. Wait for the owner to approve P01-M01 and authorize the next milestone.

## Milestones
- **INIT** and **P00-M01:** approved and completed. The owner approved them on 2026-12-11.
- **Direction D design** (D-013, D-014): approved by the owner on 2026-12-11. The design guide is `docs/design/README.md`.
- **Product name:** Kinetics by Cyclebyte (D-015).
- **Docker-first rule** (D-017, CLAUDE.md): the app runs with `docker compose up --build`; the simulator runs with `docker compose run --rm simulator`.
- **P01-M01 — First live athlete:** authorized by the owner on 2026-12-11. It is implemented and tested, and its status is **Awaiting owner approval**.

## Currently authorized milestone
- None. P01-M01 is complete and awaiting approval. **P01-M02 is NOT authorized.**

## Current implementation state (P01-M01)
- **pnpm monorepo:**
  - `apps/server` (Fastify 5, pg, @fastify/websocket)
  - `apps/web` (Next.js 16.5)
  - `packages/telemetry` (zod schema `kinetics.telemetry/0`)
  - `packages/field` (field frame, geo↔field transforms)
  - `packages/simulator` (phantom device + CLI)
  - `e2e` (Playwright)
- **API:**
  - `GET /health`
  - `POST /v1/sessions`, `GET /v1/sessions`, `GET /v1/sessions/:id`, `POST /v1/sessions/:id/end`
  - `POST /v1/sessions/:id/devices`
  - `POST /v1/telemetry`
  - `GET /v1/sessions/:id/trajectory`
  - WebSocket `/v1/sessions/:id/live`
  - Writes require `Authorization: Bearer $DEV_INGEST_TOKEN`.
- **Database:** migration `apps/server/migrations/001_init.sql`, with tables `session`, `session_device` and `telemetry_sample`. Migrations run on server start, or with `pnpm db:migrate`.
- **Web:**
  - `/` lists sessions.
  - `/sessions/[id]` shows the live field:
    - a dot with a GPS-accuracy ring;
    - live / stale / offline state, shown with a symbol and text;
    - speed in mph, with heart rate "— not reported" for the phantom;
    - a SYNTHETIC label;
    - "Show recorded path", which loads the trajectory from the database.
  - The field is the deliberately basic walking-skeleton field.
- **Docker:** `docker-compose.yml` (postgres, server, web, plus a `simulator` tool service), with Dockerfiles in `apps/server`, `apps/web` and `packages/simulator`.
- **CI:** `.github/workflows/ci.yml` has two jobs. `test` runs lint, typecheck, unit + integration and e2e. `docker` builds the images and smoke-tests the stack with the simulator. On the P01-M01 commit, the `test` job passed on GitHub Actions; the `docker` job is new.
- **Decisions:** D-016.

## Actual test/verification results (2026-12-11, this cloud container)
- **`pnpm lint`:** passed.
- **`pnpm typecheck`:** passed (all 6 projects).
- **`pnpm test`:** passed, 38 tests in total, against a real local PostgreSQL 16.
  - telemetry: 7 tests
  - field: 7 tests
  - simulator: 4 tests
  - server: 20 tests (6 live-hub unit + 14 integration)
- **`pnpm test:e2e`:** 2 passed. It used the pre-installed Chromium via `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium` and a production `next build` + `next start`.
- **Manual run:** `pnpm dev` plus `pnpm simulate`. The dot moved in the browser, and "Show recorded path" returned the samples stored in the database.
  - Screenshot: `docs/screenshots/p01-m01-live.png`.
- **Docker Compose:** both images built and the stack ran (`/health` OK, web 200, a phantom run gave 8/8 accepted). Two caveats:
  - This sandbox's build containers needed its proxy CA injected through a temporary local copy of the Dockerfiles. The committed Dockerfiles do not include that, and were not built unmodified here.
  - The first server start failed one DNS lookup of `postgres`, so `restart: unless-stopped` was added; the stack was then healthy.
- **Docker-first re-check (2026-12-11):** all 3 images built here (same proxy-CA caveat). With no `.env`, `docker compose up` gave postgres healthy, server healthy and web 200. `docker compose run --rm simulator --count 5` reported 5/5 accepted, and the browser showed Connected with the dot at seq 4.

## Limitations (P01-M01)
- One shared development token; the read API and the WebSocket are unauthenticated. Loopback binding only. **Not for real athlete data** (P07).
- All data is synthetic. The phantom's oval jog is a kinematic test pattern, not a model of real movement.
- The geo→field transform is validated against haversine distances in tests, not against surveyed points (P01-M04 / P07-M03).
- The stale (3×) and offline (10×) thresholds are assumptions.
- The live view does no interpolation (1 Hz steps), and only one device has been exercised. Multi-athlete work is P01-M02.
- No performance measurements yet.

## Outstanding issues (carried over)
- Coaching workflow needs are inferred, not validated with coaches.
- No open-source licence chosen (P12-M04).
- P11-M01 naming research (collisions, trademarks, domains) has not been done for "Kinetics".

## Blockers
- None for P01-M02.
- Native iOS work (P08) cannot be built or verified here (no Xcode).

## Exact recommended next task (only after owner approval)
**P01-M02 — Multi-athlete telemetry** (see ROADMAP.md):
- expand to 22 phantom athletes through the real pipeline;
- complete the versioned schema (athlete identifiers, connection state, capabilities, provenance);
- missing, invalid, duplicate, delayed, out-of-order and stale measurements handled and visible in the UI.
