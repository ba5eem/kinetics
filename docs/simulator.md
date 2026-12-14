# Phantom devices: the deterministic device model (P03-M01)

_Written 2026-12-11._

Phantom devices are simulated trackers. They send **synthetic** telemetry through the **production ingestion API** (`POST /v1/telemetry`), exactly as a real device would. P03-M01 adds a device model with configurable rates and impairments. The same seed always produces the same telemetry.

- **Code:** `packages/simulator/src/device.ts` holds the device model, which is pure and has no clock or network. `phantom.ts` holds the runner, which delivers transmissions to the API. `cli.ts` is the command line.
- **Tests:**
  - `device.test.ts` (unit, in-memory server using the real wire schema);
  - `phantom.test.ts` (unit; the P01 faults are still covered);
  - `e2e/tests/simulator.spec.ts` (through the real API and PostgreSQL).

> Without `--scenario`, the motion is a simple kinematic model (ovals and shuttles) for exercising the pipeline. With `--scenario` (P03-M02), phantoms follow synthetic football drills and scrimmages built from researched movement ranges: see [`football-movement.md`](football-movement.md). Heart rate from phantoms is **synthetic**, from the P03-M03 physiology model ([`physiology.md`](physiology.md)): illustrative, never measured, and not for medical use.

## What a device does

Each sampling tick, the device:

1. Reads the athlete's ground-truth motion at that moment.
2. Measures it the way an imperfect sensor would:
   - white position noise plus a slowly wandering GNSS bias (drift);
   - speed and heading noise;
   - measurements that may be missing;
   - a battery level;
   - a timestamp from its own clock, which can be offset and drifting.
3. Keeps the sample until the next transmission. If it is connected, it sends everything waiting, up to 500 samples. That transmission can be lost, and it arrives after a latency with jitter.

The runner then POSTs each transmission at its arrival time.

| Setting | Meaning | Notes |
|---|---|---|
| `capabilities` | Which measurements the device can ever provide | A missing capability is always `null`, never 0 |
| `positionInput` | `geographic` (lat/lon) or `field` (x/y, a local positioning system) | |
| `samplingHz` | Sensor rate, 0 < Hz ≤ 20 | **0.1, 1, 5, 10 and 20 Hz verified** end to end |
| `transmitIntervalS` | Seconds between transmissions; samples in between are batched | `null` = send each sample. Kept on the simulated clock independently of sampling: 1 Hz sent every 1.5 s sends at 0.5, 2, 3.5, 5 s and so on, between samples when the interval is not a whole number of sampling intervals, with no accumulated drift (P08-R01, audit #16; before, sends waited for the next sample and went every 2 s). The first goes one interval after the time just before the first sample. A send that could not go on time (outage, nothing waiting) goes at the next sample, and the schedule continues from there. Between samples the connection state is the one at the last sample. When a recording ends between transmissions, the rest is sent once more |
| `accuracy.noiseM` | White position noise, SD per axis, m | |
| `accuracy.reportedHAccM` | The accuracy radius the device reports | Default: 2 × the total simulated error SD |
| `accuracy.speedNoiseMps`, `headingNoiseDeg` | Speed and heading noise SDs | Speed is never negative; heading stays within [0, 360) |
| `gpsDrift` | `sigmaM`, `tauS`: a first-order Gauss–Markov bias per axis | Lag-1 correlation = e^(−Δt/τ), tested |
| `clock` | `offsetMs`, `driftPpm`: timestamp = true time + offset + elapsed × ppm | The server refuses samples more than 5 min in the future, so the offset is limited to ±4 min |
| `battery` | `startLevel`, `drainPerHour`, `shutdownAt` | The device stops when the level reaches `shutdownAt`. `null` = not modelled |
| `latency` | `meanMs`, `jitterMs` (Gaussian, never < 0) | Jitter can make transmissions arrive out of order |
| `packetLoss` | `probability`, `retransmit` | With retransmit, lost samples go again with the next transmission; without it, they are gone and counted |
| `connection` | `failuresPerHour`, `meanOutageS` (exponential), scheduled `outages` | Samples are kept while disconnected and the backlog is sent on reconnect. `durationS: null` = never reconnects |
| `missing` | Per-sample probability of each measurement being `null` | Provenance (`source`) is `null` too |

The P01 demo faults (`--faults demo`) still work alongside these: disconnect, delayed samples, duplicate resends, position gaps, and one malformed packet.

## Determinism

- The device model is a pure function of (profile, faults, seed, start time, motion). With the same inputs, it makes the same samples and the same transmissions, in the same order.
- **Tested:**
  - Byte-identical request bodies, with every impairment on.
  - Identical rows stored in PostgreSQL through the real API.
  - A different seed changes the stream.
  - A different start time only shifts the timestamps.
- **Each impairment has its own random stream**, derived from the seed. Turning packet loss up does not change the position noise of the samples that still arrive (tested).
- **Squad seeds:** athlete *n* of a squad gets seed `seed × 1000 + n` (`--seed`, default 1).
- **What is not deterministic:** real network failures between the simulator and the server. On a 5xx or a network error, those samples are resent with the next transmission, as a real device would; the server deduplicates by sequence number.
  - In real-time runs, the moment of each POST follows the wall clock.
  - The **receive time** stored by the server is wall-clock time and is not part of the deterministic stream.

## Profiles

Run `pnpm simulate -- --list-profiles` to see them.

| Profile | Sampling | Sent every | Position | Other |
|---|---|---|---|---|
| `ideal` (default) | 1 Hz (or `--hz`) | each sample | 1.5 m noise | No impairments. Mixed capabilities across the squad (the P01 phantom) |
| `phone-gnss` | 1 Hz | each sample | 2.5 m noise, 2 m drift (τ 60 s) | 150 ± 80 ms latency, 1% loss, 2 outages/h, clock +40 ms / 20 ppm |
| `watch-gnss-hr` | 1 Hz | 5 s | 3 m noise, 2.5 m drift | Synthetic heart rate, 400 ± 250 ms latency, 2% loss, 3 outages/h |
| `vest-gnss-10hz` | 10 Hz | 1 s | 1 m noise, 1 m drift | 60 ± 30 ms latency, 0.5% loss |
| `lps-20hz` | 20 Hz | 0.5 s | 0.3 m noise, field x/y | No retransmission of lost packets, no battery model |

**These numbers are illustrative assumptions** chosen to exercise the pipeline across a plausible range. They are not measurements or specifications of any real product, and they must not be presented as the accuracy of real hardware. Real device integrations (P06) will be characterised with real data.

## Command line

**Authorization (P07-M01).** The simulator creates its session and registers its devices with a **coach API token** of your organization (create one under **Administration → API tokens** in the web app) given as `KINETICS_API_TOKEN` or `--token`. Each phantom device then sends its telemetry with its own **device credential**, issued by the API when the device is registered and valid only for that device in that session, exactly as a real device would.

```bash
export KINETICS_API_TOKEN=kt_…   # the token shown once when you created it
```

Docker, the primary way to run it (pass the token into the container with `-e KINETICS_API_TOKEN`, or set it in `.env`):

```bash
docker compose run --rm simulator --profile phone-gnss --athletes 11 --seed 7
```

```bash
docker compose run --rm simulator --profile vest-gnss-10hz --loss 0.05 --outage 30:10 --count 600
```

Football scenarios (`--list-scenarios`; [`football-movement.md`](football-movement.md)):

```bash
docker compose run --rm simulator --scenario scrimmage --profile vest-gnss-10hz
```

Host toolchain:

```bash
pnpm simulate -- --profile watch-gnss-hr --hz 5 --tx 2 --clock-ppm 100 --missing 0.02
```

Flags (all optional):

- `--scenario`, `--minutes`, `--list-scenarios`
- `--profile`, `--hz`, `--tx`, `--seed`
- `--noise-m`, `--drift-m`, `--drift-tau-s`
- `--clock-offset-ms`, `--clock-ppm`
- `--battery-start`, `--battery-drain`
- `--latency-ms`, `--jitter-ms`
- `--loss`, `--no-retransmit`
- `--failures-per-hour`, `--outage-s`, `--outage AT:DUR` (repeatable; `DUR` can be `forever`)
- `--missing`

Invalid settings are refused with a reason. At the end, the CLI prints what was taken, accepted, duplicated, rejected and left unsent, and what the simulated network did (lost transmissions, dropped samples, outages, flat batteries).

The server's stale threshold follows the transmission interval: each device is registered with `expectedIntervalS = max(1 / samplingHz, transmitIntervalS)`. As a result, a watch that sends every 5 s is not shown as stale between its batches.

## Simulation Lab (P03-M04)

The web app's Simulation Lab (`/lab`) runs these devices from the browser, with a simulated clock (pause, 0.5×–10×), virtual teams, per-device failures and disconnects injected while running, export and exact reproductions. See [`simulation-lab.md`](simulation-lab.md). Library pieces:
- `SimClock` (`src/clock.ts`);
- `PhantomDevice.addOutage()`, a disconnect from the next sample that can be replayed as a planned outage;
- `runPhantomDevice({ onDevice })`;
- `generateTeam`, `castSlots`, `applyMember` (`src/football/team.ts`);
- `buildLabRoster`, `labSimStartMs`, `maxRateFor` (`src/lab.ts`).

## Teams, positions and drills in the live view (P04-M01)

- Every phantom registers `team` and `playingPosition` with its device (telemetry-schema.md §2). Two-sided scenarios (7-on-7, scrimmage) register "Offense" / "Defense". Other scenarios register the virtual team's name in the lab, and nothing from the CLI. Plain (non-scenario) phantoms register neither. These labels never change the telemetry.
- With `--scenario`, the CLI records the scenario as a drill (`postSessionEvent`, `source: simulator`) when it starts and when it ends. The Simulation Lab does the same on the simulated clock, from the run's simulated start to where it stopped.

## Limitations

- **Simplified error models:**
  - Gaussian noise, Gauss–Markov drift and exponential outages.
  - No multipath, satellite geometry or environment-dependent accuracy (tree cover, stands).
  - Reported accuracy does not change with conditions.
- **The battery drains linearly**, independent of sampling rate or radio use.
- **Latency is independent per transmission.** There is no congestion model and no bandwidth limit.
- **The clock drifts linearly.** There are no clock jumps or NTP corrections.
- **Fast-forward runs** (`startMs` in the past with no sleep, as the tests use) are a library option, not a CLI flag.
