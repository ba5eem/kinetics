# Metrics Reference

Status: **foundational metrics implemented in P05-M01** (metric definitions version `p05-m01`; every value `v0` except `speed.max` `v1`, see below). Code: `packages/metrics` (`series.ts`, `metrics.ts`, `session.ts`); API: `GET /v1/sessions/:id/metrics` (`docs/telemetry-schema.md`); screen: `/sessions/:id/metrics`. Source IDs (Sn) refer to `docs/architecture.md` §8. Research checked 2026-12-11; how each source was read (full text or abstract) is recorded there.

## Rules for every metric
Each metric documents: definition · formula · required sensors · sampling requirements · units · known limitations · automated tests · version.

- Internal units SI; display conversion only at the edge (`apps/web/src/lib/metrics-view.ts`: yards, mph, m:ss).
- **Unknown stays unknown.** A metric with insufficient input returns `value: null` plus a `reason`, never `0`. Reasons: `no_movement_data`, `no_movement`, `window_too_short`, `rate_too_low`, `no_hr_sensor`, `no_hr_data`, `hr_max_not_set`, `no_data_after_end`, `moved_during_recovery`, `rest_not_verified`, `insufficient_hr_coverage`.
- Every value carries its metric `id`, `version`, `unit`, `reason` and quality `flags` (`low_rate`, `speed_from_position`, `accuracy_unknown`, `partial_coverage`, `simulated_hr`, `test_signal_hr`). Every response carries the definitions version (`version: "p05-m01"`), all parameter values used (`params`), per-athlete data quality and the maximum heart rate used.
- Values from different sensor types (e.g. phone GNSS vs. dedicated 10 Hz GNSS) are **not directly comparable** [S1][S3]; units of the same model also differ from each other by about 10 % in distance [S33], so an athlete should wear the same device each session.
- Metrics are computed on request from persisted telemetry; nothing is stored, so changing a threshold recomputes everything.
- **Inclusive thresholds and floating point** (P08-R01, audit #17). Durations are summed in whole milliseconds (device times are whole ms), so coverage and effective rate are exact (40 s at 5 Hz is 5 Hz, not 4.9999999999999964). Inclusive limits on computed values ("at least 5 Hz", "at least 90 %", a drop of at least 5 % and 0.3 m/s) are compared with a relative tolerance of 10⁻⁹ (`atLeast` / `below` in `metrics.ts`), which only absorbs floating-point error; it is separate from display rounding. A value really below a limit (e.g. 4.99 Hz, 89.9 %) still fails. The same comparison is used by metric flags, observation rules and group coverage counts.
- Nothing here is a medical, injury-risk or clinical indicator.

## Parameters (defaults; all returned with every result)
| Parameter | Default | Basis |
|---|---|---|
| `vMove` moving speed | 0.5 m/s | **Assumption.** No validated stationary cut-off was found. Static GNSS error is about 1 m [S34]; 0.5 m/s is well above the speed implied by that jitter at 1–10 Hz once device speed or ±0.5 s differencing is used. |
| `vHsr` high-speed running | 16.1 km/h (4.47 m/s, 10.0 mph) | Lower edge of the "high" band in NCAA Division I football, 15 Hz GPS [S14] (full text). Other college football studies use > 4.5 m/s from the manufacturer [S26] or 18–20 km/h [S25]. **Not validated for high school.** Configurable (2–12 m/s). |
| `vSprint` sprint | 23.0 km/h (6.39 m/s, 14.3 mph) | "Sprint" band of [S14]. Soccer commonly uses 25.2 km/h [S23][S28]; [S25] uses 20 km/h. **Not validated for high school.** Configurable. |
| `sprintMinS` | 1 s | Sprint defined as speed at or above the threshold for ≥ 1 s [S35]. |
| `sprintMergeS` | 1 s | **Assumption**: dips shorter than this (same data segment) are merged into one effort. |
| `maxSpeedSpanS` | 1 s | **Assumption**: maximum speed is the best mean held for 1 s, so one bad reading cannot set it. |
| `maxAccuracyM` | 10 m | **Assumption** (architecture §4); positions with a worse reported accuracy are excluded and counted. |
| gap rule | `max(2 s, 3 × expected interval)` | **Assumption**; intervals longer than this are not bridged. The expected interval is the one the device registered, which is its *transmission* interval (a watch sampling at 1 Hz that sends every 5 s registers 5 s), so for batching devices the rule is looser than the sampling rate would suggest. Athlete analysis groups devices by the *observed* sampling interval instead ([`athlete-analysis.md`](athlete-analysis.md)). |
| `accelThreshold` | 2.5 m/s² | "High-intensity" acceleration/deceleration in the team-sport meta-analysis [S31]; [S29] used 2.78 m/s²; [S14] reports > 3.5 m/s² as "maximal". |
| `accelMinS` | 0.5 s | The most common minimum duration in studies that reported one [S30]. |
| `accelMinHz` | 9.5 Hz | 10 Hz judged most valid, 5 Hz disadvantageous [S30][S2]. Device speed must also be present on ≥ 90 % of samples (assumption). |
| `hrMin`, `hrMax` plausible HR | 30–240 bpm | **Assumption**; readings outside are treated as artefacts and dropped. |
| HR zones | 50/60/70/80/90 % of max | Edwards' summated heart-rate zones [S39]. |
| `hrrSpanS` | 60 s | HRR60s, beats recovered in 60 s [S41]. |
| `hrrMaxMoving` | 10 % of the span | **Assumption**: "at rest" allows brief steps. |
| `hrMinCoverage` | 90 % | **Assumption**. |

## Input preparation (`series.ts`) — applies to every movement metric
1. **Order and duplicates.** Samples are sorted by device time, then sequence. A second sample with the same sequence number or the same timestamp is a duplicate and dropped; both counts are reported (`duplicates`, `outOfOrder`).
2. **Accuracy gating.** A position whose `hAcc` exceeds `maxAccuracyM` is excluded (`lowAccuracy`). A position with unknown accuracy is used and counted (`accuracyUnknown`, flag `accuracy_unknown`).
3. **Segments.** Consecutive kept samples further apart than the gap rule start a new segment. Nothing is interpolated across a gap: a gap is neither moving nor resting time and lowers coverage.
4. **Speed.** Device-reported speed is preferred (GNSS Doppler speed is more accurate than speed from position change [S34]). Without it, speed is the central difference of positions over about ±0.5 s within the segment (flag `speed_from_position`). This smoothing, not summing raw point-to-point steps, is what keeps stationary jitter from becoming distance [S3].
5. **Intervals.** Each pair of consecutive samples in one segment is an interval with the trapezoid mean speed, clipped exactly to the window.

## Data quality (reported per athlete with every result)
| Field | Definition | Units |
|---|---|---|
| `coverage` | Σ interval durations inside the window / window length | fraction 0–1 |
| `movementSamples` | samples in the window with a position or a speed, as received (before the accuracy and gap rules); tells "nothing arrived" from "no usable interval" when coverage is 0 | count |
| `effectiveHz` | samples in the window / covered time | Hz |
| `medianAccuracyM` | median `hAcc` of accepted positions | m |
| `gaps`, `longestGapS` | breaks longer than the gap rule that overlap the window; longest one | count, s |
| `lowAccuracy`, `accuracyUnknown`, `duplicates`, `outOfOrder` | counts from input preparation | count |
| `speedSource` | `device`, `position` or `mixed` | — |
| `hrCoverage`, `hrProvenance` | HR-covered time / window; `measured`, `synthetic`, `test-signal` or `mixed` | fraction, — |

Flags on movement values: `low_rate` when `effectiveHz` < 5 Hz [S2][S30]; `partial_coverage` when coverage < 90 %.

## Windows
The whole session, and each drill: from a `drill_start` event to the next drill event or the session end (`session.ts`, `windowsOf`). For a Simulation Lab run, whose samples carry simulated device time, the whole session is the run's data timeline `[sim_start, sim_start + duration]` (fixed in P05-M02; before that, lab sessions had an empty whole-session window). Samples are read from 5 s before the window to `hrrSpanS + 10` s after it, so speed at the edges and heart-rate recovery can be computed; values themselves only count time inside the window.

## Foundational metrics (P05-M01, implemented)
All movement metrics need position or speed (any GNSS device) and are null with `no_movement_data` when no interval exists in the window. Sampling: any rate; below 5 Hz values carry `low_rate`.

### Distance — `distance` v0
- **Definition:** distance covered while moving in the window.
- **Formula:** `Σ v_i · Δt_i` over intervals with `v_i ≥ vMove`. **Units:** m.
- **Limitations:** depends on `vMove` and on the speed source; position-derived speed cuts corners on curved paths at low rates; inter-unit differences ~10 % [S33].
- **Tests:** 4 m/s × 60 s = 240 m; position-derived speed within 1 % of the true distance; stationary jitter plus drift gives almost nothing while a naive sum of steps gives a lot; 10 s outage not bridged; duplicates and out-of-order input give the same result; ±40 % irregular sampling; window clipping; never-moving athlete gives 0 (a measured zero, data present).

### Moving time and rest time — `time.moving`, `time.rest` v0
- **Formula:** moving = `Σ Δt_i` where `v_i ≥ vMove`; rest = covered time − moving time. Gaps are neither. **Units:** s.
- **Limitations:** depends on `vMove` (assumption).
- **Tests:** constant movement; outage excluded from both.

### Maximum speed — `speed.max` v1
- **Formula:** the highest mean speed over any `maxSpeedSpanS` (1 s) of continuous data in one segment: `max over s of (D(s + 1 s) − D(s)) / 1 s`, where `D` is distance covered and **speed is linear between consecutive samples** (the same convention as the intervals: each interval's mean is the trapezoid of its end speeds). Every start time `s` is considered, not only sample times: between breakpoints (a sample at `s` or at `s + 1 s`) the mean is a quadratic in `s`, so the maximum is at a breakpoint or where `v(s + 1 s) = v(s)`, found exactly in one sweep per run of contiguous intervals. A window never spans a gap or a segment boundary. Null with `window_too_short` if no 1 s stretch exists. **Units:** m/s.
- **Version history:** v0 (P05-M01) only tried windows starting at an interval boundary and applied a whole interval's mean to a partial interval, so it could miss or under-state the best second (e.g. 2 m/s for 0.8 s then rising to 8 m/s over 0.6 s: v0 2.6 m/s, correct 3.8 m/s). v1 (P08-R01, audit #10) evaluates every start time. Records and comparisons between v0 and v1 values are not produced: values are recomputed on request from stored telemetry.
- **Limitations:** at low rates or with position-derived speed, peaks are under-estimated; GNSS speed is less accurate during hard accelerations [S32]; linear interpolation between samples is a convention, not a measurement of what happened between them.
- **Tests:** a one-sample spike is ignored; a held plateau is found; needs 1 s of data; against an independent millisecond integral: last-second optimum, a ramp, an interior maximum between breakpoints, 20 random irregular series; a gap never joins two short runs and a short run stays unknown.

### Average speed — `speed.avg.moving`, `speed.avg.overall` v0
- **Formula:** distance / moving time (null with `no_movement` if the athlete never moved — never 0); distance / covered time. **Units:** m/s.
- **Tests:** constant speed; never-moving athlete.

### High-speed running distance — `distance.hsr` v0
- **Formula:** `Σ v_i · Δt_i` over intervals with `v_i ≥ vHsr`. **Units:** m.
- **Limitations:** threshold from college football [S14]; no published high school threshold was found. The only high school football GPS study found reports plays of 5.7 ± 2.1 s but its abstract gives no cut-offs [S27]. Individualised thresholds (% of each athlete's maximum) are an alternative [S28], not implemented.
- **Tests:** included in the sprint scenario (dips and short bursts above `vHsr` count).

### Distance and high-speed distance per minute — `distance.rate`, `hsr.rate` v0 (P05-M03)
- **Definition:** distance (or high-speed distance) per minute of *measured* time in the window. Full entry, uncertainty and limitations: `docs/team-analytics.md`.
- **Formula:** `total ÷ (coverage × window length / 60)`. **Units:** m/min (shown as yd/min).
- **Sampling requirements:** at least 60 s of measured time; otherwise null (`window_too_short`). Flagged `partial_coverage` below 90 % coverage.
- **Limitations:** depends on window length (shorter windows show higher rates [S42, S43]); assumes missing time was like measured time.
- **Tests:** `packages/metrics/src/team.test.ts`.

### Sprints — `sprint.count`, `sprint.duration`, `sprint.distance` v0
- **Definition:** a run of intervals at or above `vSprint`; runs separated by a dip shorter than `sprintMergeS` within one segment are merged (the dip's distance counts); runs shorter than `sprintMinS` are dropped [S35]. Never merged across a data gap. Each sprint is also returned with start, end, duration, distance and peak speed. **Units:** count, s, m.
- **Limitations:** at ~1 Hz, short sprints are missed or merged (`low_rate`); thresholds as above.
- **Tests:** two sprints with a merged dip, a too-short burst dropped, distance and peak; no merge across a gap.

### Acceleration and deceleration efforts — `accel.count`, `decel.count` v0 (investigation result)
- **Investigation.** Acceleration counts depend strongly on sampling rate, filtering and minimum duration: counts fall steeply as the minimum duration rises and filter choice changes them a lot below 0.7 s [S29]; 10 Hz is the most valid rate and 5 Hz disadvantageous [S30][S2]; GNSS speed error grows above 4 m/s² [S32]; only 13 % of studies even named their filter [S30]. No validation at ~1 Hz (phone, watch) was found. **Decision:** compute these only from **device-measured speed at ≥ 9.5 Hz effective rate, with device speed on at least 90 % of the samples** (assumption: real devices drop a reading now and then; a sample without one breaks the run rather than being filled from positions); otherwise the value is null with `rate_too_low`, never a guess.
- **Formula:** acceleration at sample i = `(v_{i+1} − v_{i−1}) / (t_{i+1} − t_{i−1})` within one segment (0.2 s at 10 Hz, as in [S29]). An effort is a run of consecutive samples (≤ 250 ms apart, same segment) with acceleration ≥ `accelThreshold` (decelerations ≤ −threshold) lasting ≥ `accelMinS`, counted if it starts inside the window. **Units:** count.
- **Limitations:** threshold and minimum duration are conventions [S30][S31]; counts from different devices and filters are not comparable [S29]; no device-side filter is known for third-party data.
- **Tests:** a 10 Hz ramp gives one acceleration and one deceleration; a 0.3 s nudge is too short; a few missing device speeds still count (flagged), mostly position-derived speed does not; a higher threshold counts nothing; position-derived and 1 Hz data give null `rate_too_low`; efforts are not joined across a gap and must start in the window.

### Change of direction — not implemented (investigation result)
No validated definition from GNSS heading at the rates available was found in this research; heading from low-rate positions is dominated by noise at low speed. Deferred; it would need inertial data (not in the telemetry schema) or 10 Hz GNSS validation.

### Heart-rate statistics — `hr.mean`, `hr.max`, `hr.min` v0
- **Formula:** readings outside 30–240 bpm are dropped; HR is linearly interpolated between consecutive readings within a heart-rate gap rule (`max(2 s, 3 × median reading interval)`); mean is time-weighted over the window; max and min are over readings in the window. **Units:** bpm.
- **Sensors:** HR strap or watch [S6][S18][S19]. Null with `no_hr_sensor` if the device cannot report HR, `no_hr_data` if it reported none in the window. Flag `partial_coverage` below 90 % HR coverage; `simulated_hr` / `test_signal_hr` follow the reading's provenance, decided by the one policy live, replay, individual and team reports share (`hrProvenance` in `@kinetics/telemetry`, P08-R01 audit #273): the phantom test signal is `test-signal`; a reading from a sample flagged synthetic, or whose source starts with `synthetic.` or `simulated.` (e.g. the iOS Simulator's strap `simulated.hrs`), is simulated; anything else is measured. Stored source strings are never rewritten.
- **Limitations:** contact loss produces dropouts and artefacts; not a medical measurement.
- **Tests:** time-weighted mean with irregular readings; artefacts dropped; no sensor; no readings; simulated flag.

### Heart-rate zones and load — `hr.zones`, `load.edwards` v0
- **Formula:** time in zones of the athlete's maximum heart rate — below 50 %, 50–60, 60–70, 70–80, 80–90, ≥ 90 % — and Edwards' load `Σ minutes_in_zone_k × k` for k = 1…5 [S39]. **Units:** s per zone; arbitrary units (AU).
- **Maximum heart rate is entered by the coach** per athlete (100–240 bpm; kept only in that browser and sent with the request). The app does **not** predict it: age formulas are population estimates; adult equations are not applicable to children, and 220 − age overestimates youth maximum by about 12 bpm [S37][S36][S38]. Without it the value is null with `hr_max_not_set`.
- **Limitations:** the zone weights are a convention [S39] (secondary source; Edwards' 1993 book was not read). Banister's TRIMP (needs resting HR and sex-specific constants [S39]) is not implemented. Acute:chronic workload ratio is **explicitly excluded** [S24]. External load is reported as distance, high-speed distance and sprint distance above.
- **Tests:** with max 200 bpm, 150 bpm for 60 s is zone 3 = 3 AU; null without max HR.

### Heart-rate recovery — `hr.recovery` v0
- **Formula:** `HR(window end) − HR(window end + 60 s)` [S41], measured only if heart rate covers ≥ 90 % of those 60 s, movement data covers ≥ 90 % of them, and the athlete moved (≥ `vMove`) for at most 10 % of them. Otherwise null with `no_data_after_end`, `insufficient_hr_coverage`, `rest_not_verified` or `moved_during_recovery`. **Units:** bpm.
- **Limitations:** an observation, not a fitness or health score. Recovery depends on the intensity and duration of the preceding effort, temperature and age [S40]; the typical error of HRR60s is about 25 % [S41], so small changes are not meaningful. Posture is not known.
- **Tests:** a 30 bpm drop while resting; athlete moved; no data after the window.

### Performance
28 athletes × 1 h at 10 Hz computed in about 2.6 s on the development container (computation only; the database read was not measured). Requests read at most 1.8 million samples; `truncated` reports when the limit was reached.

## Live field visualisations (P04-M02, implemented)
Shown on the live field only; not stored or exported. Code: `apps/web/src/lib/field-modes.ts`; tests: `field-modes.test.ts`. Design: `docs/design/field-interactions.md`.

### Field coverage — `field.coverage.v0`
- **Definition:** time the shown athletes spent in each 5-yard square of the playing surface (end zones included) during the movement-history window (10 s, 1 min or 3 min; 3 min when no history is chosen).
- **Formula:** for consecutive received samples a, b of one athlete with `0 < t_b − t_a ≤ 3 s`, both in the window, add `t_b − t_a` to the square containing `p_a`. Per square: seconds; shown as the share of the group's total.
- **Sensors:** position. **Sampling:** any; intervals over 3 s are gaps and are not counted. **Units:** s, share 0–1.
- **Limitations:** no accuracy gating (the P05-M01 accuracy rule applies to the metrics screen, not to this live view): a square near an edge can receive time from position noise; time off the playing surface is not counted; the live history starts at most 3 minutes back.
- **Tests:** per-square sums, gaps and off-field time ignored, window respected, square naming by yard lines.

### Formation spacing — `spacing.width.v0`, `spacing.depth.v0`, `spacing.nearest.v0`
- **Definition:** geometry of one group (one team, optionally narrowed by position or isolation) at this moment: width = spread across the field (y), depth = spread along it (x), each athlete's distance to the nearest teammate in the group, and the convex hull drawn around them.
- **Formula:** `width = max y − min y`, `depth = max x − min x` over live athletes with a position on the playing surface (end zones included; athletes on the sideline or in the team area are not part of a formation); `nearest_i = min_j ‖p_i − p_j‖`; summary = median of `nearest_i`. Convex hull: monotone chain.
- **Sensors:** position. **Requires:** at least 3 live athletes with a position. **Units:** m (shown in yards).
- **Uncertainty shown with it:** the median and largest reported `hAcc` of the group; a distance between two athletes can be off by up to about `2 × max hAcc` (both ends wrong in opposite directions). Devices that report no accuracy are counted.
- **Limitations:** a snapshot of the latest positions, which may be up to one transmission interval old; no formation is recognised and nothing is judged; phone-grade positions (metres) make short distances unreliable.
- **Tests:** fewer than 3 → none; width, depth, hull, nearest teammate and accuracy summary on known layouts; stale and no-fix athletes left out.

### Display bands (speed, heart rate)
Equal steps (4 mph; 30 bpm from 100) used only to colour and thicken the movement history so differences are visible. They are **not** physiological, training or heart-rate zones (those depend on the individual; `hr.zones` above is separate).

## Planned versus executed plays (P06-M04, implemented)
Snap suggestion, assignment suggestion, fitted ball spot and the per-player comparison (alignment offset, start, distance to the drawn path, closest approach to each drawn point): definitions, formulas, parameters, measured synthetic validation and limitations in [`execution.md`](execution.md). **Sensors:** position (and speed for starts). **Units:** m and s (shown in yards). Every distance is shown with its possible error (median `hAcc` + the fitted spot's); players with median `hAcc` over 5 m are not compared. Descriptions of one rep, not grades. A snap's "started of" counts one population at the candidate time (devices with speed or position; starters included, so never more starters than athletes; audit #78), and each start from standing is attributed to at most one drawn movement, continuous movement being reported as such (audit #79).

## Out of scope (permanently)
Injury prediction, fatigue diagnosis, concussion detection, heat-illness detection, any clinical monitoring claim.
