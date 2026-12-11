# NEXT — Current State

_Last updated: 2026-12-11_

## Owner approval pending: **YES** (P01-M03)
Do not begin any new milestone. Wait for the owner to approve P01-M03 and authorize the next milestone.

## Milestones
- **INIT, P00-M01, P01-M01, P01-M02:** approved and completed. The owner approved them on 2026-12-11.
- **Direction D design** (D-013, D-014): approved by the owner on 2026-12-11. The design guide is `docs/design/README.md`.
- **Product name:** Kinetics by Cyclebyte (D-015).
- **Docker-first rule** (D-017, CLAUDE.md): the app runs with `docker compose up --build`; the simulator runs with `docker compose run --rm simulator`.
- **P01-M03 — First recorded replay:** authorized by the owner on 2026-12-11. It is implemented and tested, and its status is **Awaiting owner approval**.

## Currently authorized milestone
- None. P01-M03 is complete and awaiting approval. **P01-M04 is NOT authorized.**

## What P01-M03 added (D-019)
- **Session start (web):** a "Start session" form on `/` creates a synthetic session on the demo field and opens its live page.
  - The live page shows the exact command that connects phantoms: `docker compose run --rm simulator --session <id>`.
  - Start and stop run as Next.js Server Functions with the development token on the web server; the token is never sent to the browser.
- **Session stop (web):** "End session" → "Confirm end" on the live page. The API then rejects all further telemetry (409), and the page shows "Session ended" and a primary Replay link.
- **Session list:** each session shows In progress or Ended, with Live/Open and Replay links.
- **Simulator `--session <id>`:** joins an open synthetic session and uses its field. A repeat join is refused with an explanation.
- **Replay** (`/sessions/[id]/replay`), built from the persisted telemetry:
  - all athletes on the field, in device-time order;
  - positions step between stored samples, with no interpolation;
  - gaps are shown as "gap N s" or "✕ no data", and lost fixes as "no fix", with hollow dashed last-known markers;
  - controls: Play/Pause (↺ Replay at the end), −5 s / +5 s, a timeline slider, and speed 0.5×, 1×, 2×, 4×, 8×, 16×;
  - an elapsed clock and the device time;
  - a table of each athlete's latest stored sample at that moment;
  - the position and speed are kept in the URL, so a refresh or a shared link reopens the same moment (paused);
  - "Load newer data" for a session that is still running.
- **API:** `/trajectory` is now ordered by time across devices, capped at 200 000 rows, with a `truncated` flag.
- **Web unit tests:** `apps/web` now has Vitest for the pure replay engine (`src/lib/replay.ts`).

## Actual test/verification results (2026-12-11, this cloud container)
- **`pnpm lint`:** passed.
- **`pnpm typecheck`:** passed (all 6 projects).
- **`pnpm test`:** 76 tests passed, against a real local PostgreSQL 16.
  - telemetry: 12 tests
  - field: 7 tests
  - web replay engine: 9 tests
  - simulator: 19 tests (+2 for joining a session)
  - server: 29 tests (+1 for trajectory truncation)
- **`pnpm test:e2e`:** 5 passed, in 3 full runs. Earlier, one new test failed 3 times because it reused a session name already left in the e2e database by a previous run. The test now uses a unique name, and the 2 replay tests then passed 3 more times on their own.
  - **Start, join and end from the web app:**
    - start a session in the browser;
    - phantoms join it with the simulator's join function and appear;
    - End session → Confirm end;
    - the API answers 409 to later telemetry;
    - the list shows the session as Ended;
    - Replay opens with 15 stored samples.
  - **Replay against stored telemetry (22 athletes with faults):**
    - open at `?t=4.2`; scrub to 12.3 s; reload the page;
    - at each step, every marker's x, y and seq, and each row's latest sample, equal what the API's trajectory gives for that moment;
    - #22's marker is not live after its disconnect;
    - Play at 4× for 1 s moves 2.5–6.5 s of recording; Pause holds the position;
    - playing to the end at 16× stops at the end;
    - the speed survives a reload;
    - no page errors.
- **GitHub Actions** (commit 3c58faa): the CI `test` and `docker` jobs passed, and the wiki was published.
- **Docker Compose:** the three images were built, again with the sandbox proxy CA injected through temporary Dockerfile copies. The committed Dockerfiles are unchanged.
  - Session start and end used the browser UI against the running stack.
  - Started a session in the browser, then `docker compose run --rm simulator --session <id> --count 40`: 880 taken, 855 accepted, 39 duplicates, 25 unsent (#22's disconnect).
  - Ended the session in the browser, opened Replay, scrubbed, played at 2× and paused. The position survived a reload. No console errors.
  - Screenshots: `docs/screenshots/p01-m03-start-session.png`, `p01-m03-end-session.png`, `p01-m03-replay-ipad.png` (1194×834), `p01-m03-replay-full.png`.
- **Payload measured:** the trajectory for 855 samples is 262 772 bytes (about 307 B per sample, uncompressed JSON).

## Limitations (P01-M03)
- **Replay payload is large:** the whole trajectory is downloaded at once, about 24 MB per hour for 22 athletes at 1 Hz (extrapolated from the measurement). That is fine for short demos, too heavy for a 2-hour practice on an iPad. Compact or windowed loading is a P10 item, to be measured on real hardware first.
- **Anyone who can reach the web app can start or end sessions** (Server Functions plus the development token). The app is acceptable only because it is published on loopback with synthetic data. Coach authentication comes in P07.
- **Synthetic sessions only.** UI-started sessions use the fictional demo field. Real field setup is P07-M03.
- **Replay steps between samples** (no interpolation), so 1 Hz data looks jumpy at 1×. This is deliberate (D-007).
- **Thresholds are assumptions:** gap and no-data use the live thresholds (3× and 10×).
- **No trails or event markers:** replay has no trails, event marks, zoom or selection (P04, P06-M01).
- **No measured iPad or Chromebook performance.**
- **Restart after refresh:** after a refresh, playback opens paused at the saved position rather than continuing to play.

## Outstanding issues (carried over)
- Coaching workflow needs are inferred, not validated with coaches.
- No open-source licence chosen (P12-M04).
- P11-M01 naming research has not been done for "Kinetics".
- After PR #1 merges, remove the temporary session-branch trigger from `.github/workflows/wiki.yml`.

## Blockers
- **P01-M04** (iPhone browser proof of concept) needs:
  - an HTTPS endpoint reachable from an iPhone. Options: a tunnel or a LAN certificate on the owner's machine, or a public deployment, which needs owner approval;
  - the owner's (adult) physical test on a real iPhone, outdoors.
- I can build and test the publisher here in Chromium with simulated geolocation, but I cannot claim it works on a real device.

## Exact recommended next task (only after owner approval)
**P01-M04 — Early iPhone proof of concept** (see ROADMAP.md):
- a minimal Safari foreground location publisher, with permission handling, accuracy, speed/heading where available (null otherwise), session-scoped identification, start/stop, connection status and HTTPS;
- it sends through the production ingestion API;
- geographic → field transform tests against known points;
- exact physical testing instructions for the owner.
- Before starting, decide with the owner how the iPhone will reach the server over HTTPS.
