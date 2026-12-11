# NEXT — Current State

_Last updated: 2026-12-11_

## Owner approval pending: **YES** (P01-M02)
Do not begin any new milestone. Wait for the owner to approve P01-M02 and authorize the next milestone.

## Milestones
- **INIT, P00-M01, P01-M01:** approved and completed. The owner approved them on 2026-12-11.
- **Direction D design** (D-013, D-014): approved by the owner on 2026-12-11. The design guide is `docs/design/README.md`.
- **Product name:** Kinetics by Cyclebyte (D-015).
- **Docker-first rule** (D-017, CLAUDE.md): the app runs with `docker compose up --build`; the simulator runs with `docker compose run --rm simulator`.
- **P01-M02 — Multi-athlete telemetry:** authorized by the owner on 2026-12-11. It is implemented and tested, and its status is **Awaiting owner approval**.

## Currently authorized milestone
- None. P01-M02 is complete and awaiting approval. **P01-M03 is NOT authorized.**

## What P01-M02 added
- **Schema `kinetics.telemetry/1`:** see `docs/telemetry-schema.md` and D-018.
  - Device registration now carries an opaque `athleteId` (unique per session, no personal data), a field `marker` and `capabilities`.
  - Samples carry either geographic (`lat`/`lon`) or local field (`x`/`y`) coordinates, never both.
  - Provenance is kept per measurement (`source`).
  - The server stores `position_input`, `received_at` and a `late` flag.
- **Migration `002_multi_athlete.sql`:**
  - `session_device` gains `athlete_id` (unique per session), `athlete_marker`, counters (`accepted_count`, `duplicate_count`, `late_count`) and `max_device_time`.
  - `telemetry_sample` gains `position_input` and `late`.
  - Existing P01-M01 data is backfilled. The upgrade was tested on the local dev database.
- **Ingestion:**
  - Duplicates are ignored and counted.
  - Late / out-of-order samples are stored, flagged and counted, inside a transaction holding a per-device row lock.
  - Samples more than 5 minutes in the future are rejected (422).
  - Invalid packets are rejected (400) and nothing from the batch is stored.
- **Live hub:**
  - Per-device updates are coalesced into one `updates` message every 100 ms.
  - New devices are announced with `device_registered`.
  - The snapshot carries the full registration and counters.
  - Pending updates are flushed before `session_ended`.
- **Simulator:** a 22-athlete phantom squad on ovals and shuttles at plausible running speeds.
  - One in three phantoms has a labelled HR *test signal*.
  - One in four reports local x/y.
  - The `demo` fault preset (the default) puts one fault on each of the last five devices:
    - #18: no battery capability, plus one malformed packet;
    - #19: position gaps;
    - #20: duplicate resends;
    - #21: delayed samples;
    - #22: disconnects after 15 s.
  - Options: `--athletes`, `--faults none`, `--hz`, `--count`, `--quiet`.
  - Batches rejected with 400/422 are dropped; batches that fail transiently are resent.
- **Web** (`/sessions/[id]`, still the walking-skeleton field, not the final design):
  - The field shows 22 numbered markers.
  - A last-known position (stale, offline, or no fix) is drawn as a hollow dashed marker with "stale N s", "✕ offline" or "no fix".
  - The header counts live, stale and offline devices.
  - An accessible athlete table shows:
    - status (glyph and text);
    - speed;
    - HR ("— no sensor" or "— no reading");
    - position ("! no fix" or ±m);
    - battery ("— not reported");
    - a ticking "last seen" age;
    - samples · dup · late counters.
  - Values of stale or offline devices are faded and labelled "values are last known".
- **CI:** the docker smoke test now expects `66 accepted` (22 phantoms × 3 samples).

## Actual test/verification results (2026-12-11, this cloud container)
- **`pnpm lint`:** passed.
- **`pnpm typecheck`:** passed (all 6 projects).
- **`pnpm test`:** 64 tests passed, against a real local PostgreSQL 16.
  - telemetry: 12 tests
  - field: 7 tests
  - simulator: 17 tests (4 motion + 13 phantom/roster/fault)
  - server: 28 tests (7 live-hub unit + 21 integration)
  - The integration tests cover:
    - 22 registrations and unique device/athlete ids;
    - local x/y input;
    - invalid packets (7 malformed cases, future time, old schema id);
    - duplicate and late counters;
    - concurrent batches;
    - the snapshot contents;
    - `device_registered`;
    - stale → offline over the WebSocket.
- **`pnpm test:e2e`:** 3 passed, in 3 separate runs. It used the pre-installed Chromium.
  - The new test runs 22 phantoms with the demo faults, at 2 Hz for 25 s. It checks:
    - all 22 markers and "22 live";
    - HR shown as bpm or "— no sensor";
    - battery "— not reported";
    - "! no fix";
    - the duplicate counter > 0 with late = 0, and the late counter > 0 with dup = 0;
    - #22 going Stale, then Offline, with its marker state changing to match;
    - the malformed packet rejected with 400;
    - the stored sample count equal to the accepted count, each seq stored once;
    - no browser console errors.
- **GitHub Actions** (commit 064f505): CI `test` and `docker` jobs both passed, and the Wiki workflow succeeded.
- **Docker Compose:**
  - The server, web and simulator images were built. As before, this sandbox needed its proxy CA injected through temporary Dockerfile copies; the committed Dockerfiles are unchanged.
  - The stack came up healthy and web returned 200.
  - `docker compose run --rm simulator --count 3` reported 66 taken, 66 accepted, 2 duplicates.
  - A 45-sample run reported 990 taken, 960 accepted, 44 duplicates, 30 unsent. The 30 unsent are the 30 samples #22 took after it went silent.
  - The browser showed no console errors.
  - Screenshots: `docs/screenshots/p01-m02-ipad.png` (1194×834) and `docs/screenshots/p01-m02-squad.png` (full page).

## Limitations (P01-M02)
- **Security:** one shared development token; the read API and the WebSocket are unauthenticated; loopback only. **Not for real athlete data** (P07).
- **Synthetic movement:** all data is synthetic. Movement is kinematic test patterns, not football (P03-M02). HR is a deterministic test signal, not physiology (P03-M03).
- **Assumed thresholds:** stale 3× and offline 10× the expected interval, the 5-minute clock tolerance and the 100 ms coalescing are assumptions.
- **Clock skew:** "last seen" compares server receive time with the browser clock, so skew shifts it.
- **Markers can overlap** on the field. Selection, zoom and trails are P04 work.
- **No-fix devices after a reload:** after a page reload, an athlete whose newest sample has no position fix is listed in the table but not drawn until its next fix. The snapshot does not yet carry a last fix.
- **No performance measurements:** 22 athletes at 1–2 Hz were exercised only. Rendering on older iPads and Chromebooks has not been measured (P10).

## Outstanding issues (carried over)
- Coaching workflow needs are inferred, not validated with coaches.
- No open-source licence chosen (P12-M04).
- P11-M01 naming research has not been done for "Kinetics".
- After PR #1 merges, remove the temporary session-branch trigger from `.github/workflows/wiki.yml`.

## Blockers
- None for P01-M03.
- Native iOS work (P08) cannot be built or verified here (no Xcode).

## Exact recommended next task (only after owner approval)
**P01-M03 — First recorded replay** (see ROADMAP.md):
- session start and stop;
- playback of persisted trajectories for all athletes, with play, pause, timeline scrubbing and speed controls;
- replay positions must match stored telemetry and survive a browser refresh.
