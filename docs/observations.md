# Explainable coaching observations (P05-M04)

Short statements about one session, each produced by a fixed rule from the stored measurements. Code:
- `packages/metrics/src/observations.ts`: the rules, version `p05-m04`.
- `apps/server/src/observations.ts`: the API.
- `apps/web/src/components/observations/`: the page `/sessions/<id>/observations`, linked from the live view, the metrics page and the team report.

Decision record: D-036.

## Principles

- **Deterministic.** The same stored data and thresholds always give the same observations. There is no machine learning, no generative AI and no randomness.
- **Explainable.** Every observation names its rule and rule version and carries the measurements it rests on, in SI units, with times where they have them. The page shows those measurements and links to where they can be seen: the athlete's timeline for the session, or the metrics for the window.
- **Descriptive only.** An observation says what the data shows. It never suggests a cause, and it is never a medical, injury, fatigue or fitness assessment. Each rule states what it does *not* mean.
- **Honest about coverage.** For every rule the response says how many athletes (or windows) it looked at, how many it fired for, and why the others could not be looked at. No observation does not mean nothing happened.
- **No ranking.** Observations are listed by rule, then window, then roster order.

## Inputs

The P05-M02/M03 window entries of one session: every device × every window (the whole session and each marked drill), with the P05-M01 metrics, the sprints found, and data quality (coverage, effective rate, gaps, heart-rate coverage). Nothing new is stored.

Computation (P08-R01, audit #21): each device's samples are prepared once (sorted and deduplicated, speed series with its gap rule, heart-rate series, acceleration efforts) and every window reads its values from that by indexed ranges (`prepareAthlete`, `athleteMetricsIn` in `@kinetics/metrics`); the entries are grouped by window once. The values are exactly those of the earlier per-window computation (parity test below). The team report and the athlete history use the same path.

Benchmark: `pnpm --filter @kinetics/metrics bench` (`packages/metrics/src/observations.bench.ts`). Each athlete: 1,200 s at 10 Hz (12,001 samples), constant 3 m/s, 130 bpm; median of five warm runs of the entries plus the rules. Measured 2026-12-14 in the development container (computation time, not request latency; other machines differ):

| Athletes | Drills | Full-series preparations per run, before → after | Median ms, before → after |
|---|---|---|---|
| 1 | 0 | 2 → 1 | 26.1 → 18.4 |
| 1 | 5 | 7 → 1 | 64.6 → 22.9 |
| 1 | 20 | 22 → 1 | 177.3 → 22.2 |
| 10 | 0 | 20 → 10 | 184.3 → 116.3 |
| 10 | 5 | 70 → 10 | 569.7 → 174.7 |
| 10 | 20 | 220 → 10 | 2100.1 → 207.3 |

## Rules

All thresholds are assumptions, chosen to match limits already used elsewhere in the product. None is validated for high school football.

### `data.none` v1 — No movement data
- **Looks at:** each athlete, whole session.
- **Fires when:** movement coverage is 0: the device is registered but no stretch of movement (position or speed) could be measured.
- **Evidence:** coverage, session length, samples with a position or speed (0 = nothing arrived; more = only isolated samples, no usable interval), and whether a heart-rate mean or maximum is available (devices with heart rate).
- **Does not mean:** that the athlete did not take part. The device may have been off, out of range or not worn. It is about movement only: heart-rate values can still be available, and the sentence says so (#20).

### `data.partial` v1 — Partial movement data
- **Looks at:** each athlete with some data, whole session.
- **Fires when:** movement coverage is below 90 % (the P05-M01 `partial_coverage` limit).
- **Evidence:** coverage, session length, number of breaks, longest break. With no breaks inside the window, the missing time is at the start or end.
- **Does not mean:** that the athlete did less. Totals cover only the measured time.

### `data.low_rate` v1 — Low sampling rate
- **Looks at:** each athlete with data, whole session.
- **Fires when:** fewer than 5 usable movement samples per second of measured time (the P05-M01 `low_rate` limit [S2]).
- **Evidence:** effective rate, whether speed was measured by the device.
- **Does not mean:** wrong values. Short sprints can be missed or merged and peaks read low; accelerations are not computed below about 10 Hz.

### `hr.partial` v1 — Partial heart rate
- **Looks at:** each athlete whose device reports heart rate, whole session.
- **Fires when:** heart-rate coverage is below 90 % (P05-M01 `hrMinCoverage`).
- **Evidence:** heart-rate coverage, session length, whether a heart-rate mean or maximum is available, and whether they carry the `partial_coverage` flag.
- **Does not mean:** anything about the athlete's heart. It is about the readings. When summaries exist they describe only the part with readings and are flagged PARTIAL; with too few readings there are no summaries (unknown, not zero), and the sentence says that instead (#20).

### `sprint.peak_decline` v1 — Peak sprint speed fell across repetitions
- **Looks at:** each athlete in each marked drill. A drill is the coach's statement that its efforts belong together; sprints in one drill are treated as comparable repetitions.
- **Checked only when:** the athlete has movement data for at least 90 % of the drill (otherwise sprints could be missing), at 5 Hz or more (otherwise peaks are poorly resolved), with at least 4 sprints (P05-M01 sprint definition [S14, S35]).
- **Formula:** split the sprints in time order into an earlier half and a later half (the middle sprint of an odd number is left out). `earlier` and `later` are the medians of their peak speeds. The rule fires when `earlier − later ≥ 0.3 m/s` **and** `earlier − later ≥ 5 % × earlier`.
- **Why both limits:** the relative limit keeps slow repetitions from firing on small absolute differences, and the absolute limit keeps fast ones from firing on noise. Medians of halves keep one odd sprint from deciding the result. Both limits are assumptions. No published test-retest error of peak speed was found for these devices; between-unit error grows with speed [S46].
- **Evidence:** both medians, the difference in m/s and as a share, the number of sprints, and every sprint's peak with its start time. The page draws them in order with both medians.
- **Does not mean:** fatigue, or any reason at all. Effort, the drill's design, rest between repetitions, the route run and the device can all change peak speed. Peak running intensity also depends on how efforts are measured [S42, S43].
- **Not checked reasons:** `no_drills`, `no_movement_data`, `partial_data`, `low_rate`, `few_sprints`, `truncated`.

### `group.few_full` v1 — Group summaries rest on few athletes
- **Looks at:** each window (whole session and each drill).
- **Fires when:** fewer than 75 % of the registered athletes have movement data for at least 90 % of the window (the P05-M03 participation counts).
- **Evidence:** athletes registered, athletes with full data, athletes with any data.
- **Does not mean:** that the medians are wrong. They describe the athletes with data, not necessarily the whole group.

## API

`GET /v1/sessions/:id/observations?vHsr=&vSprint=` returns:
- `version`, `metricsVersion`, `computedAt`, `session`, `windows`, `params`;
- `rules`: every rule with its version, kind and scope;
- `observations`: `{ id, rule, ruleVersion, kind, sessionId, window, subject, evidence[] }`;
- `checks`: `{ rule, checked, fired, notChecked[] }` per rule;
- `athletes`, `truncated` and `completeBefore`.

**Too much data (audit #18).** One request reads at most 1,800,000 samples, earliest device time first, so a
cut result is a complete prefix of the session. When it is cut, `completeBefore` is the device time before
which every stored sample was read. A window that ends at or after that time is incomplete, and no rule looks
at it: the data rules on the whole session, `sprint.peak_decline` on such a drill and `group.few_full` on such a
window are listed under `notChecked` with reason `truncated` ("too much data"). The missing samples are a
computation limit; they must not read as missing device readings or as slower later sprints. Windows that end
before the cut are checked as usual, from all their samples.

Errors: 400 `invalid_session_id` or invalid thresholds; 404 `session_not_found`.

## Tests

- Thresholds are inclusive and compared with the floating-point tolerance described in `metrics.md` (P08-R01, audit #17): an exact 5 % or 0.3 m/s drop fires, and exactly 5 Hz or exactly 90 % coverage is eligible.
- `packages/metrics/src/observations.test.ts`: every threshold boundary, the halves rule, the not-checked reasons, the evidence, and a run from generated 10 Hz samples.
- `packages/metrics/src/observations-parity.test.ts` (audit #21): entries, observations, evidence and checks equal a reference written by the previous per-window implementation (`__fixtures__/observations-reference.json`) on data with sprints, gaps at and inside window edges, low and unknown accuracy, duplicates, out-of-order samples, heart-rate gaps and recovery, a 1 Hz device and a silent one; one preparation per device whatever the number of windows.
- `apps/server/test/api.test.ts`: the API response, ordering, checks and errors.
- `apps/web/src/lib/observation-view.test.ts`: sentences, units, links, no causal wording.
- `e2e/tests/observations.spec.ts`: a session with one athlete whose sprint peaks fall across a drill, one whose peaks stay level, and one silent device. It checks the page, the evidence, the links to the timeline and drill metrics, and the link from the live view.

## Limitations

- **Synthetic data only.** The Simulation Lab conditioning drills rarely produce falling peaks; a 12-minute 10 Hz run produced one observation among 28 athletes.
- **The thresholds are not validated.**
- **Comparable repetitions are defined by the coach's drill marks.** A drill that mixes efforts (for example a scrimmage) can fire the rule without the efforts being repetitions of one another.
- **Observations are per session.** Across-session observations (for example a value far from the athlete's own usual) are not implemented: P05-M02 already shows "vs own median" on the athlete page.
