# CLAUDE.md — Kinetics by Cyclebyte

These rules apply to every development session. They override convenience.

## Start-of-session protocol (mandatory)
1. Read this file, then `NEXT.md`.
2. Read the relevant milestone in `ROADMAP.md` and related entries in `DECISIONS.md`.
3. Confirm which milestone is **Authorized**. If `NEXT.md` says owner approval is pending, do **not** implement anything new; wait for the owner.
4. Frontend work: also read `apps/web/AGENTS.md` (Next.js version notes; docs in `apps/web/node_modules/next/dist/docs/`) and follow `docs/design/README.md`.

## Mission
Product name: **Kinetics by Cyclebyte** (D-015).
A free, open-source sports intelligence platform for schools, amateur teams and sporting organizations that cannot afford professional athlete monitoring. Coaches observe live athlete movement and available physiological measurements, analyze performance, replay sessions, plan strategy and follow athlete development. Initial focus: American high school football; architecture must allow other sports internationally. Success = usefulness, accessibility, engineering quality, design quality, adoption — not revenue.

## Non-negotiable principles
- Free and open source. No ads, subscriptions, in-app purchases or premium features.
- No behavioral tracking, no third-party usage analytics, no sale/monetization of athlete data.
- No mandatory Cyclebyte account, cloud, paid API or proprietary hardware. No vendor lock-in.
- Full self-hosting. Schools control athlete data. Self-hosted installs never phone home.
- Optional managed hosting may cover costs but never unlocks features.
- Do not write pricing tiers, revenue forecasts or monetization strategy.
- Cyclebyte builds software, not hardware.

## Platform boundaries
Build: responsive coaching web app; native iOS athlete app; Apple Watch integration where supported; hardware-independent telemetry API; phantom (simulated) hardware; third-party device integrations.
Do NOT build: Android apps or integrations, Wear OS, custom tracking devices, circuit boards, hardware inventory/distribution. No Android dependencies or build environments. The telemetry API stays platform-independent.

## Fixed technology stack
- Frontend: Next.js + React + TypeScript (SVG field rendering initially; no WebGL without justification).
- Backend: Node.js + Fastify + TypeScript. Modular monolith.
- PostgreSQL. HTTP ingestion first; WebSocket for live streaming.
- Simulation engine in TypeScript. pnpm workspaces monorepo.
- Docker + Docker Compose. Vitest (unit/integration), Playwright (e2e), GitHub Actions (CI).
- iOS: Swift, SwiftUI, Core Location, Core Bluetooth, HealthKit/WatchConnectivity/watchOS where supported.
- Do not add Redis, TimescaleDB, MQTT, Kubernetes, microservices or distributed infra unless measured requirements justify it (record in DECISIONS.md).
- Choose maintained, mutually compatible dependency versions.

## Docker-first (owner rule, 2026-12-11; D-017)
- The app runs with Docker. `docker compose up --build` must start the whole app (database, API, web); tools such as the phantom simulator run with `docker compose run --rm <service>`.
- Docker is the primary documented way to run, try and self-host Kinetics. A host Node/pnpm toolchain is optional (for contributors running tests or hot reload).
- Every new service or tool gets its Dockerfile and Compose entry in the same change. Before reporting a milestone complete, verify `docker compose up` works; CI builds the images and smoke-tests the stack.

## Engineering rules
- Working vertical slices. Planning or scaffolding is not completed functionality.
- No fake functionality: no non-functional controls, fabricated reports or misleading demos.
- Phantom devices use the production ingestion API. Replay uses persisted telemetry.
- Synthetic data is always clearly labeled as synthetic.
- Measurement integrity: unknown = unavailable (`null`), never `0`. Preserve timestamps (UTC), units, sensor source, accuracy, provenance, device capabilities. Handle missing, delayed, duplicate, out-of-order and stale telemetry.
- Internal units are SI (m, m/s, s, bpm, degrees). Convert only at the display edge.
- Separate sensor sampling rate, transmission rate and display rendering rate.
- Every derived metric needs: definition, formula, required sensors, sampling requirements, units, limitations, automated tests (see `docs/metrics.md`).
- Do not invent sports science. Never present outputs as medical diagnosis. No injury prediction, concussion detection or clinical monitoring claims.
- Measure before optimizing or scaling infrastructure. Avoid unnecessary dependencies.
- Priorities: working software > correctness > design > security/privacy > accessibility > maintainability > efficiency > docs.

## Privacy requirements
- Track athletes only during authorized sessions; tracking ends when the session ends.
- Collect the minimum necessary data. No personal email required for athletes.
- Authentication, authorization, tenant isolation, retention, deletion and export controls.
- Public demonstrations use isolated synthetic data only. No real student data before P07 security work is approved.
- Never commit secrets or private athlete information.
- Do not claim legal compliance (FERPA, COPPA, state law) without appropriate review.

## Safety requirements
- Never recommend ordinary phones or consumer watches for collision/contact sports.
- Initial real-world testing: appropriate non-contact outdoor training only.
- Do not assume GPS works indoors or provides professional-grade tactical accuracy.
- Research NFHS / state association rules before supporting official competition.

## Honest verification
Never claim: tests passed that were not run; physical device testing when only simulated; hardware compatibility from documentation alone; iOS builds without Xcode; legal compliance without review; pilots that did not happen; real-world validity from synthetic data. Distinguish facts, assumptions and limitations. No fabricated citations, prices or findings. Record dates when sources were checked.

## Mandatory milestone approval process
- Only one explicitly authorized milestone at a time. Silence is not approval. Roadmap approval is not milestone approval.
- Within an authorized milestone you may install dependencies, implement, refactor and test freely.
- At milestone completion: (1) demonstrate what works, (2) screenshots/preview when applicable, (3) actual test results, (4) significant decisions, (5) limitations and blockers, (6) update ROADMAP.md and NEXT.md, (7) commit verified changes with the milestone ID in the message, (8) recommend next milestone, (9) ask: "Do you approve this milestone, or would you like revisions before we proceed?", (10) **STOP**.
- Revisions stay within the current milestone until approved. Only the owner marks a milestone approved.
- Explicit approval also required for: final visual designs, major visual changes, spending money, buying hardware, unavailable credentials, destructive operations, final naming, final licensing, public deployment, App Store publication, real student data, material scope changes.
- Milestone statuses: Not started · Authorized · Researching · In progress · Testing · Blocked · Awaiting owner approval · Approved and completed · Deferred. No completion percentages.

## Mandatory design approval process
Before building the production coaching interface (and likewise the public website and iOS app):
1. Meaningful design research. 2. Visual references and lessons. 3. Three substantially different functional concepts. 4. Real previews/screenshots. 5. Strengths and weaknesses. 6. Ask the owner's preferred direction. 7. Refine per feedback. 8. Obtain explicit approval. 9. Record it in DECISIONS.md. 10. Only then build production UI.
The walking skeleton (Phase 1) may use a deliberately basic field; it is not the product design.
Design: the field is the central interface. Purposeful typography, density, hierarchy, color semantics, outdoor readability. Avoid generic SaaS templates, excess rounded cards, gratuitous gradients, glassmorphism, neon, decorative charts, excessive animation. Support keyboard, screen readers, reduced motion, high contrast, touch targets, non-color status indicators.

## Git workflow
Focused milestone commits with milestone IDs (e.g. `P01-M01: ...`). Preserve unrelated changes. No history rewrites, unauthorized remotes or public deployment without approval. Develop on the session branch; merge to `main` via pull request. Owner rule (2026-12-14): once a milestone is complete and its issues are resolved, merge its pull request into `main` without waiting to be asked; keep working on the session branch afterwards.

## Audits
Treat external/AI audit findings as hypotheses: reproduce, classify severity, confirm impact, fix, add regression tests, record resolution in DECISIONS.md.

## Project files (single source of truth each)
- `ROADMAP.md` — every phase/milestone, requirements, acceptance criteria, status, approval.
- `DECISIONS.md` — architecture/design decisions, alternatives, tradeoffs, owner approvals.
- `NEXT.md` — current state, authorized milestone, test results, blockers, exact next task.
- `docs/architecture.md`, `docs/metrics.md` — technical reference.
- GitHub wiki — a generated, read-only view of ROADMAP/NEXT/DECISIONS (`scripts/wiki/build.mjs`, published by `.github/workflows/wiki.yml` on push to `main`). Never edit the wiki by hand.
Before running out of context: preserve working code, record test results, update ROADMAP.md and NEXT.md with the exact next task.
