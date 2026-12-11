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
- **Date:** 2026-12-11 · **Status:** Proposed (P00-M01)
- **Decision:** One Fastify process hosts ingestion, query API and the WebSocket live hub; PostgreSQL is the only stateful dependency.
- **Alternatives:** separate ingestion service + message broker (MQTT/Redis streams); time-series DB.
- **Tradeoff:** simplest to self-host on school hardware and reason about; horizontal scaling deferred until benchmarks (P10-M02) show a need. Live fan-out is in-process, so multiple server replicas would need a shared bus later.

## D-004 — Monorepo layout
- **Date:** 2026-12-11 · **Status:** Proposed (P00-M01)
- **Decision:** `apps/web`, `apps/server`, `packages/telemetry`, `packages/field`, `packages/simulator`, `e2e/`. See `docs/architecture.md` §6.2.
- **Tradeoff:** shared schema package prevents client/server drift; small number of packages avoids premature modularity.

## D-005 — Telemetry storage: one row per sample, idempotent by (session, device, seq)
- **Date:** 2026-12-11 · **Status:** Proposed (P00-M01)
- **Decision:** Plain PostgreSQL table `telemetry_sample` with `UNIQUE (session_id, device_id, seq)` and `ON CONFLICT DO NOTHING`; nullable measurement columns; device time and server receive time both stored.
- **Alternatives:** JSONB blob per packet (flexible, harder to query); TimescaleDB hypertables (excluded by D-001 until justified).
- **Tradeoff:** explicit columns make "unknown = null" enforceable and queries simple; schema migrations needed for new measurement types (acceptable).

## D-006 — Units and coordinate frame
- **Date:** 2026-12-11 · **Status:** Proposed (P00-M01)
- **Decision:** SI units internally; UTC timestamps; field frame in metres with origin at back-left corner including end zones; display layer converts to yards for American football.
- **Tradeoff:** one internal convention across sports (needed for P13); conversion bugs isolated to display code and covered by tests.

## D-007 — Decoupled sampling, transmission, broadcast and render rates
- **Date:** 2026-12-11 · **Status:** Proposed (P00-M01)
- **Decision:** Devices may batch samples; server broadcasts coalesced latest state per device; browser interpolates at display refresh (disabled for reduced motion).
- **Tradeoff:** smooth display and bounded bandwidth vs. slightly more client logic.

## D-008 — Unknown measurements are null, never zero
- **Date:** 2026-12-11 · **Status:** Approved (owner specification §10)
- **Decision:** Every measurement field is nullable end-to-end (schema, DB, API, UI, exports). Device capabilities are registered so "not capable" differs from "not reported".

## D-009 — Phone and watch safety scope
- **Date:** 2026-12-11 · **Status:** Approved (owner specification §10)
- **Decision:** Phones and consumer watches are for non-contact outdoor training only; product copy must state this. Game-day use out of scope until state association rules are researched (P15-M01).

## D-010 — Workload: exclude ACWR as an injury indicator
- **Date:** 2026-12-11 · **Status:** Proposed (P00-M01)
- **Decision:** Do not present the acute:chronic workload ratio as an injury-risk metric. Report external load and HR-derived internal load with documented formulas.
- **Reason:** published critiques of ACWR's statistical validity and causal assumptions (Impellizzeri et al. 2020, `docs/architecture.md` S24); project rule against injury prediction.

## D-011 — Bluetooth Heart Rate Service as primary HR integration
- **Date:** 2026-12-11 · **Status:** Proposed (P00-M01)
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
- **Known tradeoff:** the field is a side panel in D1, which departs from the "field is the central interface" principle; owner to confirm or ask for a larger field during refinement.

---

## Pending owner decisions (not yet decided)
- Final visual design (Phase 2). The walking skeleton field is not the design.
- Final project name (P11-M01).
- Open-source license (P12-M04). Note: until chosen, the repository has no license.
