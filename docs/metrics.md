# Metrics Reference

Status: **P00-M01 research draft. No metric is implemented.** Formulas here are proposals to be finalized, versioned and tested in P05-M01. Source IDs (Sn) refer to `docs/architecture.md` §8.

## Rules for every metric
Each metric must document: definition · formula · required sensors · sampling requirements · units · known limitations · automated tests · version.

- Internal units SI; display conversion only at the edge.
- **Unknown stays unknown.** A metric with insufficient input returns `null` plus a reason (`no_position`, `insufficient_sampling`, `low_accuracy`, …), never `0`.
- Every computed value is stored/exported with: metric id, metric version, parameter values (thresholds, filters), input sensor sources, and data-coverage fraction.
- Values from different sensor types (e.g. phone GNSS vs. dedicated 10 Hz GNSS) are **not directly comparable** [S1][S3]; comparisons must carry the source and warn when they differ.
- Nothing here is a medical, injury-risk or clinical indicator.

## Foundational limitations (apply to all position-derived metrics)
1. **Positional noise inflates distance.** Summing raw point-to-point distances accumulates noise, especially when stationary ("stationary drift"). Filtering method materially changes results [S3]. Mitigation: prefer device-reported speed (Doppler-derived on GNSS devices) where available; otherwise smooth positions and apply a movement threshold.
2. **Sampling rate limits short efforts.** 10 Hz is markedly better than 5 Hz for acceleration and instantaneous velocity [S2]; ~1 Hz phone sampling (assumption, §4.2 of architecture) cannot resolve brief accelerations or short sprints reliably.
3. **Irregular and missing samples.** Integrate over actual timestamps, not assumed intervals. Gaps longer than `maxGap` (proposed 3× expected interval, minimum 2 s) are **not** interpolated for distance; they reduce coverage.
4. **Accuracy gating.** Samples with `hAcc` above a threshold (proposed 10 m, configurable) are excluded from position-derived metrics and counted in data-quality output.
5. **Thresholds are not universal.** No consensus exists on high-speed running or sprint thresholds even within one sport [S23]; published values come mostly from adult professional soccer, not high school football.

## Data-quality metrics (implemented first — they qualify everything else)
| Metric | Definition / formula | Units |
|---|---|---|
| Coverage | `observed_time_with_valid_samples / session_or_drill_duration` | fraction 0–1 |
| Effective sampling rate | `valid_samples / observed_duration` | Hz |
| Median horizontal accuracy | median of `hAcc` over valid samples | m |
| Gap count / longest gap | count of inter-sample gaps > `maxGap`; longest gap | count, s |

## Foundational metrics (proposed for P05-M01)

### Distance — `distance.v0`
- **Definition:** distance covered while moving within a time window.
- **Formula (preferred, when device speed is available):** `Σ speed_i · Δt_i` over consecutive valid samples with `Δt_i ≤ maxGap`, where `speed_i` is the device-reported speed (trapezoidal integration).
- **Formula (fallback, position only):** `Σ ‖p_i − p_{i−1}‖` on smoothed field coordinates, counting a step only if the implied speed ≥ `v_move` (proposed 0.5 m/s, assumption) to suppress stationary drift.
- **Sensors:** GNSS position; speed preferred. **Sampling:** ≥ 1 Hz. **Units:** m.
- **Limitations:** filter-dependent [S3]; phone accuracy metre-level [S4]; under-estimates curved paths at low rates.
- **Tests:** straight line at constant speed; stationary jitter ⇒ ~0; gaps not bridged; duplicates ignored; out-of-order input sorted.

### Maximum speed — `speed.max.v0`
- **Formula:** max over the window of speed **sustained for ≥ 1 s** (rolling mean of speed over 1 s), to suppress single-sample spikes.
- **Sensors:** speed (device) or smoothed position. **Sampling:** ≥ 1 Hz; values from < 5 Hz devices flagged "low-rate" [S2]. **Units:** m/s.
- **Limitations:** single outlier sensitivity; phone values not comparable to 10 Hz GNSS.
- **Tests:** spike rejection; plateau detection; null when no speed data.

### Average speed — `speed.avg.v0`
- **Formula:** `distance / moving_time` (moving average) and `distance / elapsed_time` (overall). Both reported, clearly labeled.
- **Units:** m/s.

### Moving time / rest time — `time.moving.v0`, `time.rest.v0`
- **Formula:** sum of `Δt_i` (≤ maxGap) where speed ≥ `v_move`; rest = covered time − moving time.
- **Limitations:** depends on `v_move`; gaps are neither moving nor rest (reported separately).

### High-speed running distance — `distance.hsr.v0`
- **Formula:** distance accumulated while speed ≥ `v_hsr`.
- **Default threshold (assumption):** 5.5 m/s (19.8 km/h), a value common in adult soccer literature [S23] — **not validated for high school football**. Configurable absolute or individualized (% of athlete's observed max speed). The threshold is stored with each result.

### Sprints — `sprint.count.v0`, `sprint.duration.v0`, `sprint.distance.v0`
- **Definition:** an effort where speed ≥ `v_sprint` continuously for ≥ `t_min`.
- **Defaults (assumption):** `v_sprint` = 7.0 m/s (25.2 km/h, common adult soccer threshold [S23]) or individualized % of max; `t_min` = 1 s; efforts separated by < 1 s below threshold are merged.
- **Limitations:** at ~1 Hz, short sprints are missed or merged; reported with sampling-rate flag. Literature has no consensus definition [S23].
- **Tests:** synthetic profiles with known sprint count, durations and distances; boundary cases at threshold; merge rule.

### Heart rate statistics — `hr.stats.v0`
- **Formula:** mean, max, min over valid HR samples (30–240 bpm plausibility range, assumption), with coverage.
- **Sensors:** HR strap (BLE HRS) or watch [S6][S18][S19]. **Sampling:** ≥ 0.2 Hz; watch-derived values flagged as low-rate.
- **Limitations:** strap contact loss produces dropouts/artefacts; not a medical measurement.

### Heart rate zones — `hr.zones.v0`
- **Formula:** time in zones defined as % of a **configured** maximum heart rate (default five zones at 50/60/70/80/90 % — conventional fitness-industry banding, assumption to verify in P05-M01).
- **Limitation:** age-predicted max-HR formulas are population estimates with large individual error; prefer an observed max. The max-HR source is stored with the result. Not to be used for medical purposes.

### Heart rate recovery — `hr.recovery.v0`
- **Formula:** `HR_end_of_effort − HR_at(end + 60 s)`, only when the athlete is at rest (speed < `v_move`) throughout the 60 s and HR coverage ≥ 90 %.
- **Limitation:** context-sensitive (posture, environment, effort); reported as an observation only. Exact protocol to be researched in P05-M01.

### Training workload — `load.*.v0`
- **Proposal:** report **external load** (distance, HSR, sprint distance) and, where HR exists, **time-in-zone-weighted internal load** (zone-weighted TRIMP-style sum). Specific formula and its source to be researched and cited in P05-M01.
- **Explicitly excluded:** acute:chronic workload ratio as an injury indicator. Its statistical properties make it inaccurate and its etiological theory is disputed [S24].

### Deferred: acceleration, deceleration, change of direction
Per the roadmap these require investigation first. Evidence shows these are sensitive to sampling rate and filtering [S2][S3]; at phone rates (~1 Hz) they are likely not defensible. Decision in P05-M01.

## Live field visualisations (P04-M02, implemented)
Shown on the live field only; not stored or exported. Code: `apps/web/src/lib/field-modes.ts`; tests: `field-modes.test.ts`. Design: `docs/design/field-interactions.md`.

### Field coverage — `field.coverage.v0`
- **Definition:** time the shown athletes spent in each 5-yard square of the playing surface (end zones included) during the movement-history window (10 s, 1 min or 3 min; 3 min when no history is chosen).
- **Formula:** for consecutive received samples a, b of one athlete with `0 < t_b − t_a ≤ 3 s`, both in the window, add `t_b − t_a` to the square containing `p_a`. Per square: seconds; shown as the share of the group's total.
- **Sensors:** position. **Sampling:** any; intervals over 3 s are gaps and are not counted. **Units:** s, share 0–1.
- **Limitations:** no accuracy gating yet (rule 4 above is proposed for P05): a square near an edge can receive time from position noise; time off the playing surface is not counted; the live history starts at most 3 minutes back.
- **Tests:** per-square sums, gaps and off-field time ignored, window respected, square naming by yard lines.

### Formation spacing — `spacing.width.v0`, `spacing.depth.v0`, `spacing.nearest.v0`
- **Definition:** geometry of one group (one team, optionally narrowed by position or isolation) at this moment: width = spread across the field (y), depth = spread along it (x), each athlete's distance to the nearest teammate in the group, and the convex hull drawn around them.
- **Formula:** `width = max y − min y`, `depth = max x − min x` over live athletes with a position on the playing surface (end zones included; athletes on the sideline or in the team area are not part of a formation); `nearest_i = min_j ‖p_i − p_j‖`; summary = median of `nearest_i`. Convex hull: monotone chain.
- **Sensors:** position. **Requires:** at least 3 live athletes with a position. **Units:** m (shown in yards).
- **Uncertainty shown with it:** the median and largest reported `hAcc` of the group; a distance between two athletes can be off by up to about `2 × max hAcc` (both ends wrong in opposite directions). Devices that report no accuracy are counted.
- **Limitations:** a snapshot of the latest positions, which may be up to one transmission interval old; no formation is recognised and nothing is judged; phone-grade positions (metres) make short distances unreliable.
- **Tests:** fewer than 3 → none; width, depth, hull, nearest teammate and accuracy summary on known layouts; stale and no-fix athletes left out.

### Display bands (speed, heart rate)
Equal steps (4 mph; 30 bpm from 100) used only to colour and thicken the movement history so differences are visible. They are **not** physiological, training or heart-rate zones (those depend on the individual; `hr.zones.v0` above is separate and not implemented).

## Out of scope (permanently)
Injury prediction, fatigue diagnosis, concussion detection, heat-illness detection, any clinical monitoring claim.
