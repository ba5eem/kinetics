# Simulation Lab (P03-M04)

The Simulation Lab is a page of the web app (`/lab`) for running synthetic sessions without a terminal. You can:
- create and edit virtual teams;
- choose a scenario and configure the devices;
- plan device failures, or inject them while a run is going;
- start, pause and stop a run, and change its speed;
- export the telemetry;
- reproduce a run exactly.

**Everything in the lab is synthetic.** It makes simulated athletes and simulated devices, and writes only to new synthetic sessions. Simulated heart rate is illustrative and unvalidated ([`physiology.md`](physiology.md)). Never use it for medical, clinical or safety decisions.

Written 2026-12-11.

## 1. How it works

```
/lab (web)  ──Server Function (coach's sign-in cookie)──▶  /v1/lab/*  (API)
                                                           │
                                                     LabManager (in the API process)
                                                           │  SimClock: pause / speed
                                                           ▼
                             phantom devices (P03-M01…M03) ──HTTP POST /v1/telemetry──▶ same API ──▶ PostgreSQL
```

- **The phantoms run inside the API process.**
  - The `LabManager` is in `apps/server/src/lab/`.
  - Its devices still post to the API's own `/v1/telemetry` over HTTP, each with the device credential issued when it was registered, exactly like the CLI simulator. Nothing writes to the telemetry tables directly.
  - Since P07-M01 a run registers its devices with an internal API token made for the coach who started it, in that coach's organization. The token is revoked when the run ends, and every internal token is revoked when the API starts; internal tokens are not listed under Administration.
  - So the lab exercises validation, deduplication, late detection, the live hub, replay and export end to end.
- **A run is a squad of `PhantomDevice`s driven by a `SimClock`** (`packages/simulator/src/clock.ts`).
  - Simulated time runs at the chosen speed and can be paused.
  - The clock only decides *when* a device acts, never *what* it does.
- **Every run creates a new synthetic session** (`synthetic: true`, purpose `synthetic_demo`). You can watch it live, replay it and export it like any other session.
- **Run state is stored in PostgreSQL** (migration `004_simulation_lab.sql`):
  - `lab_run`: the run's full specification, simulated start, devices, speed, status, injected failures and result;
  - `lab_team`: the virtual teams.
- **Restarts.** If the server stops, active runs (running or paused) end as **interrupted** and their sessions are ended. Since P08-R01 (audit #270) every ending (completed, stopped, failed, interrupted) writes the drill's end, the session's end with its audit event, and the run's status and elapsed simulated time in **one database transaction**, directly (at shutdown the server no longer answers its own HTTP requests). It is idempotent: nothing already recorded is repeated. At startup, a run still marked active (for example after a crash) is closed as interrupted, and so is any ended run whose session is still open (a closing that did not complete); the simulated time such a run reached is not known, so it is taken conservatively as its last stored sample.

## 2. What you can configure

| Setting | Options | Notes |
|---|---|---|
| Virtual team | None, or a saved team | Without a team, athletes are generated from the seed, as in P03-M02. |
| Scenario | Warm-up, conditioning, receiver routes, 7-on-7, coverage, 11-on-11, a play from the playbook (P06-M04) | [`football-movement.md`](football-movement.md); the play scenario: [`execution.md`](execution.md) §6 |
| Length | 1–60 min | The scenario ends at its first natural break after this. |
| Athletes | 1–60 | Warm-up, conditioning and routes without a team only. |
| Seed | 0 – 2³¹−1 | The same seed and settings give the same telemetry. |
| Device profile | `ideal`, `phone-gnss`, `watch-gnss-hr`, `vest-gnss-10hz`, `lps-20hz` | Illustrative settings, not real products ([`simulator.md`](simulator.md)). |
| Sampling rate | 0.1, 1, 5, 10, 20 Hz | |
| Impairments | packet loss %, latency ms, random outages per hour, missing measurements %, position noise m | Blank keeps the profile's own value. |
| Planned failures | per device: outage (at a time, for a duration or for good); battery runs flat at a time; late / out-of-order samples; duplicates; repeated position gaps | Up to 50. |
| Speed | 0.5×, 1×, 2×, 4×, 10× | Limited by the run's work budget (§5). It can be changed while running. |

While a run is going you can pause, resume, change the speed, stop it, and **disconnect a device now** for 10 s, 30 s, 2 min or for good.

### Virtual teams

A team is a list of synthetic athletes. Each has a jersey number (0–99, unique within the team), a name, a position, and five optional characteristics:
- top speed (m/s);
- start-of-sprint acceleration F0 (m/s²);
- maximal and resting heart rate (bpm);
- VO2max (ml/kg/min).

**How the characteristics are used:**
- **Blank** characteristics are drawn from the published group distribution for the position. These are the same draws as without a team ([`football-movement.md`](football-movement.md) §2, [`physiology.md`](physiology.md)).
- **A set value** replaces the draw.
- **The input limits** keep the simulation inside the ranges its models were built for: top speed 4–10.39 m/s, acceleration 2–10 m/s², maximal heart rate 150–220, resting 40–100 with at least 60 bpm between them, VO2max 20–75. The limits are **not** norms or targets for real athletes.

**How a team fills a scenario:**
- **Slots are filled by position**, in team order. A slot the team cannot fill gets a generated athlete marked as a filler, with a free marker number.
- **Warm-up and conditioning use the whole team.**
- **Receiver routes use the team's QB, WR, TE, RB and FB.**
- **A team with no set characteristics** gives exactly the same movement as no team. The draws happen either way, so a team never shifts the random streams; this is tested.

**Names.** New teams get generated names ("Synthetic WR 2") and illustrative numbers. Use made-up names only: no real student data before P07.

**Runs keep their own copy of the team,** so later edits or deleting the team change no recorded run.

## 3. Reproducibility

A run's telemetry is decided by:
- its **specification**: scenario, length, seed, the team copy, device settings and failures;
- its **simulated start time**.

Speed and pauses change only *when* samples are sent, never their content. Each device's transmissions are sent in order.

- **Reproduce this run** starts a new run with:
  - the same specification;
  - the same simulated start;
  - every disconnect that was injected while the original ran, replayed as a planned outage at the same simulated moment.
- **What is identical.** The new session stores identical telemetry:
  - every sample's sequence number;
  - device timestamp;
  - position (lat/lon or x/y);
  - accuracy, speed, heading, heart rate and battery;
  - which values are missing (`null`);
  - provenance, the synthetic flag and the late flag.
- **What differs.** Only the receive time and the session id.
- **Live disconnects.** A disconnect injected while running is applied from the device's next sample. It is recorded as `{device, atS, durationS}`. `PhantomDevice.addOutage()` returns exactly the schedule entry that, configured from the start, gives the same telemetry (tested).
- **Limits.** A reproduction repeats the *whole* run. The original's stored data equals the reproduction's only if the original ran to the end. A stopped original matches only up to where it stopped. Real network failures between the lab and the API (5xx, timeouts) would make devices resend in a different grouping; the stored samples are still deduplicated. No such failure happened in the tests.

### Why lab runs are dated in the past

The server refuses samples timestamped more than 5 minutes ahead of its clock (a device-clock fault check, P01-M02). At 10× the simulated clock would pass the wall clock within a minute.

So a run's simulated start is set to:

> creation time − scenario length − 60 s, rounded down to a whole second.

From there the simulated clock can never get ahead of real time, at any speed and with any pauses.

This has three consequences:
- the timestamps of a lab session lie in the recent past;
- the live view still works, because device state is based on receive time;
- a reproduction can reuse the same start exactly.

The run page shows the simulated start time.

## 4. Export

`GET /v1/sessions/:id/export?format=csv|json` needs a coach or administrator of the session's organization, because an export is a copy of data leaving the system; every export is recorded in the access audit when it starts (`session.export`) and when it ends (`session.export_end`, `ok` or `failed`). In the web app, **Export CSV** / **Export JSON** download from `/v1/sessions/<session>/export` with the coach's sign-in.

The export works for any session; a developer-test session is labelled `DEVELOPER-TEST`.

**Every format:**
- streams every stored sample, ordered by device and sequence number, in pages of 20,000 (no truncation). Since P08-R01 (audit #7) the metadata (session, devices, events, run) and every page come from **one consistent snapshot** (a read-only, repeatable-read transaction on one connection), so an export taken while a run records is the recording as it was at one moment: samples or devices written while it streams are not in it, on either side of the paging cursor. The transaction ends and the connection is released when the download completes, fails or is aborted;
- has a filename ending in `-SYNTHETIC.csv` / `.json` for synthetic sessions, and sends the header `x-kinetics-synthetic: true`;
- leaves unknown values empty (CSV) or `null` (JSON), never 0.

**CSV columns** (units in the names): `session_id, synthetic, device_id, athlete_id, athlete_label, marker, seq, device_time_utc, received_at_utc, lat_deg, lon_deg, x_m, y_m, position_input, position_source, h_acc_m, speed_mps, heading_deg, hr_bpm, hr_source, battery_fraction, late`.

**JSON** (`kinetics.export/1`) contains:
- `synthetic` and a `notice` saying the data is synthetic and the heart rate is not for medical use;
- the units, the session, and the devices;
- `simulationLab`: the run id, the full specification with the team copy, the simulated start, the injected failures, and the run it reproduces;
- `samples`.

## 5. Work budget (measured)

A run's speed is limited so that its devices keep up with the simulated clock. The limits are measured in this repository's cloud container (4 CPUs) on 2026-12-11, with the API, the lab and PostgreSQL 16 on one machine. The measurement ran an 11-on-11 scrimmage (28 devices) for 10 s and recorded how far the newest stored sample trailed the simulated clock:

| Devices × rate × speed | Samples / s | Requests / s | Lag behind the simulated clock | API process CPU |
|---|---|---|---|---|
| 28 × 10 Hz × 7 (vest, batched every 1 s) | 1,960 | 196 | 0.2–0.4 s, steady | 41% |
| 28 × 20 Hz × 3.5 (LPS, batched every 0.5 s) | 1,960 | 196 | 0.1–0.2 s, steady | 31% |
| 28 × 1 Hz × 10 (watch, batched every 5 s) | 280 | 56 | 1.1–1.3 s, steady (the 5 s batching) | 12% |
| 28 × 10 Hz × 7 (ideal, one request per sample) | 1,960 | 1,960 | **grew by 3 s every second** | 109% |
| 28 × 10 Hz × 1.78 (ideal) | 498 | 498 | 0.0–0.1 s, steady | 55% |

So each run may use at most **2,000 samples and 500 HTTP requests per wall-clock second**, and at most two runs may be active at once. The lab offers only the speeds that fit. These limits come from one machine. A slower computer may need lower ones; there is no automatic adjustment yet.

## 6. Synthetic-data isolation

| Guarantee | How it is enforced | Test |
|---|---|---|
| A run never writes to an existing or real session | The run request has no session field, and its schema is strict (unknown keys are refused). A run always creates its own new session through the API. | `apps/server/test/lab.test.ts` |
| A run's session is synthetic | `createSyntheticSession` (`synthetic: true`, purpose `synthetic_demo`); the database trigger `lab_run_synthetic_only` refuses a lab run linked to any other session | same; the trigger is tested directly with a developer-test session |
| Every sample is synthetic | Phantom samples carry `synthetic: true`; the API refuses a mismatch with the session (`synthetic_mismatch`, P01-M02) | same: every stored sample, and every exported row |
| Heart rate is labelled | `source.hr = synthetic.hr-model/1` (P03-M03) | same |
| Exports say so | `synthetic` on every row, the filename, a header, the JSON notice | same; e2e checks the downloaded CSV |
| Only a coach can change anything | Every lab change and the export need a coach or administrator of the organization (P07-M01); teams and runs of another organization answer 404 | same, and `security.test.ts` |
| Visible in the app | A SYNTHETIC chip and the synthetic-data notice on every lab page; lab sessions show as synthetic in the live view and replay | e2e `lab.spec.ts` |

## 7. API

Since P07-M01 every route needs a sign-in (cookie) or an API token of the organization: reads need a viewer, changes a coach ([`security.md`](security.md)).

| Method and path | What |
|---|---|
| `GET /v1/lab/catalog` | Scenarios, device profiles, rates, sampling rates, failure kinds, positions, limits |
| `GET /v1/lab/teams`, `GET /v1/lab/teams/:id` | Teams |
| `POST /v1/lab/teams` | `{name, members}` or `{name, generate: {seed}}` (28 synthetic athletes) |
| `PUT /v1/lab/teams/:id`, `DELETE /v1/lab/teams/:id` | Edit, delete |
| `POST /v1/lab/preview` | Who would run, for how long, and the highest speed allowed, without starting anything |
| `POST /v1/lab/runs` | Start: `{name, teamId, rate, scenario, playId, minutes, athletes, seed, device, failures}` (`playId` only, and required, for the play scenario: one synthetic athlete per drawn player) |
| `GET /v1/lab/runs`, `GET /v1/lab/runs/:id` | Runs, with the simulated clock while active |
| `POST /v1/lab/runs/:id/control` | `{action: "pause" \| "resume" \| "stop"}` or `{action: "speed", rate}` |
| `POST /v1/lab/runs/:id/disconnect` | `{device, durationS \| null}`: from the device's next sample |
| `POST /v1/lab/runs/:id/reproduce` | `{rate?}`: a new run, the same telemetry |
| `GET /v1/sessions/:id/export?format=csv\|json` | Export (§4) |

## 8. Limitations

- **Simulated, not validated.** The movement, device and physiology models are the P03-M01…M03 models with their documented limitations. A lab run demonstrates the platform; it says nothing about real athletes or real devices.
- **Runs live in the API process.** An API restart ends them as interrupted; they cannot be resumed (start a reproduction instead). Two runs at once at most.
- **The work budget was measured on one machine** (§5).
- **Lab timestamps are in the past** (§3), so a lab session's device times do not match its wall-clock start.
- **Planned battery failures** drain linearly from 50% to a 5% shutdown at the chosen time. Other battery settings come from the profile.
- **Lab pages use the walking-skeleton styling** (light theme only), like the home and session pages. The approved production design (P02-M03) applies to the coaching views built in P04. The lab pages have not been through the P04-M03 accessibility review.
- **Organization-scoped since P07-M01.** Teams and runs belong to the organization of the coach who made them.

## 9. Screenshots

Taken 2026-12-11 from the Docker Compose stack, in headless Chromium at 1280 px wide:

| Screenshot | What it shows |
|---|---|
| `screenshots/p03-m04-lab-home.webp` | The lab: the new-simulation form, runs and teams |
| `screenshots/p03-m04-lab-new-run.webp` | A run being configured: team, 11-on-11 scrimmage, watch profile, 2% loss, 10×, two planned failures |
| `screenshots/p03-m04-lab-team-editor.webp` | The team editor, with characteristics set and drawn |
| `screenshots/p03-m04-lab-run-paused.webp` | A paused run with a disconnect injected while running |
| `screenshots/p03-m04-lab-live.webp` | The same run in the live view |
| `screenshots/p03-m04-lab-run-completed.webp` | The completed run, with its result and the Reproduce button |

## 10. Tests

- **`packages/simulator`:**
  - `clock.test.ts` (5): speed, pause, re-timed sleeps, abort, limits.
  - `lab.test.ts` (12):
    - teams: generation, validation, casting, fillers, unchanged movement without set characteristics, and set characteristics taking effect;
    - specification: validation, deterministic devices, impairments and failures, live disconnect equivalence, backdating, work budget;
    - a 10× run against a run with a pause and speed changes storing identical telemetry.
- **`apps/server/test/lab.test.ts` (9), against PostgreSQL over real HTTP:**
  - catalog;
  - teams;
  - preview;
  - isolation: no session field, the database trigger, and the work budget;
  - a team run with pause, speed and stop, then export as CSV and JSON;
  - **reproducibility**: a run with planned failures plus a live disconnect, a pause and speed changes; the team edited afterwards; the reproduction stores identical telemetry and an identical result; a different seed does not;
  - interrupted-run recovery.
- **`apps/web/src/lib/lab.test.ts` (7):** form-to-request conversion, team rows, formatting, error text.
- **`e2e/tests/lab.spec.ts`:** the whole flow in the browser:
  - create and edit a team;
  - configure a run with a planned outage;
  - pause, change speed, resume and disconnect;
  - complete the run and download the CSV;
  - reproduce it, and compare the two sessions' stored telemetry through the API.
