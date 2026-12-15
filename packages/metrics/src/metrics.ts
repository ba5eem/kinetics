import { hrProvenance, type StoredSample } from "@kinetics/telemetry";
import { intervals, median, prepare, speedSeries, type Interval, type Point, type Prepared, type SpeedPoint, type SpeedSeries } from "./series";

/**
 * Foundational metrics (P05-M01). Every definition, formula, threshold, limitation and source is in
 * docs/metrics.md; the ids and versions below are the ones documented there. SI units throughout.
 */

export const METRICS_VERSION = "p05-m01";

/** Metrics whose definition changed since p05-m01 (docs/metrics.md); every other value is v0. */
export const METRIC_VERSIONS: Readonly<Record<string, string>> = {
  // v1 (P08-R01, #10): the best mean over any start time under linear interpolation, not only starts at samples.
  "speed.max": "v1",
};

/** Why a metric has no value. Unknown is never reported as 0. */
export type NullReason =
  | "no_movement_data" // no usable position or speed in the window
  | "no_movement" // data, but the athlete never moved (an average speed would divide by zero)
  | "window_too_short" // less continuous data than the metric needs (e.g. 1 s for maximum speed)
  | "no_hr_sensor"
  | "no_hr_data"
  | "hr_max_not_set"
  | "no_data_after_end" // heart-rate recovery needs data after the window
  | "moved_during_recovery"
  | "rest_not_verified" // no movement data during the recovery span, so rest cannot be confirmed
  | "insufficient_hr_coverage"
  | "rate_too_low"; // acceleration needs device-measured speed at about 10 Hz [S30][S31]

/** Caveats carried with a value. */
export type Flag =
  | "low_rate" // below 5 Hz: short efforts and peak speeds are poorly resolved [S2]
  | "speed_from_position" // some speeds were computed from positions, not measured by the device
  | "accuracy_unknown" // some positions came without a reported accuracy
  | "partial_coverage" // data covers less than 90 % of the window
  | "simulated_hr" // heart rate from the synthetic physiology model, not measured
  | "test_signal_hr"; // heart rate is a test signal, not physiology

export interface MetricValue {
  id: string;
  version: string;
  value: number | null;
  /** SI unit of `value` ("m", "m/s", "s", "count", "bpm", "AU", "fraction"). */
  unit: string;
  reason: NullReason | null;
  flags: Flag[];
}

export interface MetricParams {
  /** Below this speed the athlete is resting, at or above it moving, m/s. */
  vMove: number;
  /** High-speed running threshold, m/s. */
  vHsr: number;
  /** Sprint threshold, m/s. */
  vSprint: number;
  /** A sprint lasts at least this long, s. */
  sprintMinS: number;
  /** Sprints separated by less than this (below the threshold, no data gap) are one sprint, s. */
  sprintMergeS: number;
  /** Maximum speed is the highest mean speed held over this long, s. */
  maxSpeedSpanS: number;
  /** Positions and speeds with worse reported accuracy are left out, m. */
  maxAccuracyM: number;
  /** Acceleration and deceleration efforts: at least this magnitude, m/s², held at least accelMinS, s. */
  accelThreshold: number;
  accelMinS: number;
  /** Least effective sampling rate for acceleration, Hz. */
  accelMinHz: number;
  /** Heart rates outside this range are treated as artefacts, bpm. */
  hrMin: number;
  hrMax: number;
  /** Heart-rate recovery is measured over this long after the window ends, s. */
  hrrSpanS: number;
  /** Most of the recovery span the athlete may spend moving (fraction). */
  hrrMaxMoving: number;
  /** Least heart-rate coverage of a window or span for HR statistics and recovery (fraction). */
  hrMinCoverage: number;
}

export const DEFAULT_PARAMS: MetricParams = {
  vMove: 0.5,
  // Wellman et al. 2016 [S14], NCAA Division I football: "high" 16.1–23.0 km/h, "sprint" > 23.0 km/h.
  vHsr: 16.1 / 3.6,
  vSprint: 23.0 / 3.6,
  sprintMinS: 1,
  sprintMergeS: 1,
  maxSpeedSpanS: 1,
  maxAccuracyM: 10,
  // Harper et al. 2019 [S31] "high" > 2.5 m/s²; 0.5 s is the most common minimum duration [S30].
  accelThreshold: 2.5,
  accelMinS: 0.5,
  accelMinHz: 9.5,
  hrMin: 30,
  hrMax: 240,
  hrrSpanS: 60,
  hrrMaxMoving: 0.1,
  hrMinCoverage: 0.9,
};

/** Edwards' summated heart-rate zones: lower bounds as fractions of maximum heart rate, weights 1–5. */
export const HR_ZONES = [0.5, 0.6, 0.7, 0.8, 0.9] as const;

export interface Sprint {
  /** Start and end, device time (ISO 8601). */
  start: string;
  end: string;
  durationS: number;
  distanceM: number;
  peakSpeed: number;
}

export interface AthleteInput {
  samples: readonly StoredSample[];
  /** Window, ms of device time, [from, to). */
  from: number;
  to: number;
  /** The device's declared sampling interval, s (sets the gap rule). */
  expectedIntervalS: number;
  /** The device declares heart rate. */
  hrCapable: boolean;
  /** The athlete's maximum heart rate for zones and internal load, bpm (null = not set). */
  hrMaxBpm: number | null;
  params?: Partial<MetricParams>;
}

export interface Quality {
  /** Share of the window covered by continuous movement data (fraction). */
  coverage: number;
  /**
   * Samples in the window that carry a position or a speed, as received (before the accuracy and gap rules).
   * With coverage 0 it tells "nothing arrived" (0) from "samples arrived but no usable stretch" (#20).
   */
  movementSamples: number;
  /** Usable movement samples per second of covered time, Hz (null without data). */
  effectiveHz: number | null;
  medianAccuracyM: number | null;
  /** Breaks in the data longer than the gap rule, and the longest break inside the window, s. */
  gaps: number;
  longestGapS: number;
  /** Samples left out: reported accuracy worse than the limit. */
  lowAccuracy: number;
  accuracyUnknown: number;
  duplicates: number;
  outOfOrder: number;
  /** How speeds were obtained. */
  speedSource: "device" | "position" | "mixed" | null;
  /** The gap rule used, s. */
  maxGapS: number;
  hrCoverage: number | null;
  hrProvenance: "measured" | "synthetic" | "test-signal" | "mixed" | null;
}

export interface AthleteMetrics {
  quality: Quality;
  metrics: MetricValue[];
  sprints: Sprint[];
  /** `hr.zones` v0: time in each zone (below 50 % of max HR, then Edwards' 50–60 … ≥ 90 %), s. */
  hrZones: { id: "hr.zones"; version: "v0"; seconds: number[] | null; reason: NullReason | null; flags: Flag[] };
  params: MetricParams;
}

export const gapRuleS = (expectedIntervalS: number) => Math.max(2, 3 * expectedIntervalS);

/**
 * Relative tolerance for inclusive thresholds on computed values ("at least 5 Hz", "a 5 % drop").
 * Values that are equal in exact arithmetic can differ by a few units in the last place after
 * floating-point division or subtraction; this only absorbs that, far below any measurement
 * resolution (1e-9 of 5 Hz is 5 nHz). It is a computational tolerance, not display rounding.
 */
export const THRESHOLD_TOLERANCE = 1e-9;
/** a ≥ b, allowing for floating-point error relative to the larger magnitude. */
export const atLeast = (a: number, b: number) => a >= b - THRESHOLD_TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b));
/** a < b by more than floating-point error (the complement of atLeast). */
export const below = (a: number, b: number) => !atLeast(a, b);

const RATE_FLOOR_HZ = 5;
/** Share of samples that must carry device-measured speed before acceleration is computed (assumption). */
export const ACCEL_MIN_DEVICE_SHARE = 0.9;

/**
 * One device's samples prepared once for any number of windows (audit #21): sorted and deduplicated, the
 * speed series with its gap rule, the heart-rate series, and acceleration efforts. None of these depend on
 * the window; `athleteMetricsIn` computes a window's values from them using indexed ranges.
 */
export interface PreparedAthlete {
  P: MetricParams;
  maxGapS: number;
  prep: Prepared;
  sp: SpeedSeries;
  /** Readings within the heart-rate limits (for provenance) and the series with its own gap rule. */
  hrKept: Point[];
  hrPoints: HrPoint[];
  /** Start times of acceleration and deceleration efforts long enough to count; computed when first needed. */
  efforts?: { accel: number[]; decel: number[] };
}

export function prepareAthlete(samples: readonly StoredSample[], expectedIntervalS: number, params?: Partial<MetricParams>): PreparedAthlete {
  const P: MetricParams = { ...DEFAULT_PARAMS, ...params };
  const maxGapS = gapRuleS(expectedIntervalS);
  const prep = prepare(samples);
  const sp = speedSeries(prep.points, { maxAccuracyM: P.maxAccuracyM, maxGapS, derivedHalfSpanS: 0.5 });
  const { kept, points } = hrPointsOf(prep.points, P);
  return { P, maxGapS, prep, sp, hrKept: kept, hrPoints: points };
}

/** First index whose time is at or after t (times ascending). */
function lowerBound(xs: readonly { t: number }[], t: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (xs[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
/** The elements with from ≤ t < to. */
const within = <T extends { t: number }>(xs: readonly T[], from: number, to: number): T[] => xs.slice(lowerBound(xs, from), lowerBound(xs, to));
/**
 * The elements that can form a consecutive pair overlapping (from, to): one before `from` to one after
 * `to`. Every pair-wise computation clipped to the window sees exactly the pairs it would see in the
 * whole series (the others are skipped there as not overlapping).
 */
const around = <T extends { t: number }>(xs: readonly T[], from: number, to: number): T[] =>
  xs.slice(Math.max(0, lowerBound(xs, from) - 1), Math.min(xs.length, lowerBound(xs, to) + 2));

export function athleteMetrics(input: AthleteInput): AthleteMetrics {
  return athleteMetricsIn(prepareAthlete(input.samples, input.expectedIntervalS, input.params), input);
}

/** A window's metrics from prepared samples: the same values as `athleteMetrics` with the same samples. */
export function athleteMetricsIn(pa: PreparedAthlete, input: Pick<AthleteInput, "from" | "to" | "hrCapable" | "hrMaxBpm">): AthleteMetrics {
  const { P, maxGapS, prep, sp } = pa;
  const { from, to } = input;
  const windowS = (to - from) / 1000;
  const near = around(sp.points, from, to);
  const iv = intervals(near, from, to);

  // ---- Data quality ----
  const inWindow = within(sp.points, from, to);
  const prepIn = within(prep.points, from, to);
  // Covered time is summed in whole milliseconds (device times are whole ms), so it is exact: summing
  // 0.2 s steps in floating point gives 39.99999… s for 40 s and an effective rate just under 5 Hz.
  const coveredMs = iv.reduce((s, x) => s + (x.t1 - x.t0), 0);
  const covered = coveredMs / 1000;
  const coverage = to > from ? Math.min(1, coveredMs / (to - from)) : 0;
  const sources = new Set(inWindow.map((p) => p.source));
  const accs = prepIn.filter((p) => p.hAcc !== null && p.hAcc <= P.maxAccuracyM).map((p) => p.hAcc!);
  let gaps = 0;
  let longestGapS = 0;
  for (let i = 1; i < near.length; i++) {
    const a = near[i - 1]!;
    const b = near[i]!;
    if (a.segment === b.segment) continue;
    const g = (Math.min(b.t, to) - Math.max(a.t, from)) / 1000;
    if (g <= 0) continue;
    gaps++;
    longestGapS = Math.max(longestGapS, g);
  }
  const hr = { points: pa.hrPoints, provenance: hrProvenanceOf(within(pa.hrKept, from, to + P.hrrSpanS * 1000)) };
  const hrIv = hrIntervals(around(hr.points, from, to), from, to);
  const hrCovered = hrIv.reduce((s, x) => s + x.ms, 0) / 1000;
  const quality: Quality = {
    coverage,
    movementSamples: prepIn.filter((p) => p.x !== null || p.speed !== null).length,
    effectiveHz: covered > 0 ? inWindow.length / covered : null,
    medianAccuracyM: median(accs),
    gaps,
    longestGapS,
    lowAccuracy: sp.lowAccuracy,
    accuracyUnknown: sp.accuracyUnknown,
    duplicates: prep.duplicates,
    outOfOrder: prep.outOfOrder,
    speedSource: sources.size === 0 ? null : sources.size === 2 ? "mixed" : sources.has("device") ? "device" : "position",
    maxGapS,
    hrCoverage: input.hrCapable && windowS > 0 ? Math.min(1, hrIv.reduce((s, x) => s + x.ms, 0) / (to - from)) : null,
    hrProvenance: hr.provenance,
  };

  // ---- Flags shared by movement metrics ----
  const moveFlags: Flag[] = [];
  if (quality.effectiveHz !== null && below(quality.effectiveHz, RATE_FLOOR_HZ)) moveFlags.push("low_rate");
  if (sources.has("position")) moveFlags.push("speed_from_position");
  if (sp.accuracyUnknown > 0) moveFlags.push("accuracy_unknown");
  if (below(coverage, 0.9)) moveFlags.push("partial_coverage");
  const noMove = iv.length === 0;
  const mv = (id: string, value: number | null, unit: string, reason: NullReason | null = null, flags = moveFlags): MetricValue => ({
    id,
    version: METRIC_VERSIONS[id] ?? "v0",
    value: noMove ? null : value,
    unit,
    reason: noMove ? "no_movement_data" : value === null ? reason : null,
    flags: noMove ? [] : flags,
  });

  // ---- Movement ----
  const moving = iv.filter((x) => x.v >= P.vMove);
  const movingS = moving.reduce((s, x) => s + (x.t1 - x.t0), 0) / 1000;
  const distance = moving.reduce((s, x) => s + x.v * x.dt, 0);
  const hsr = iv.filter((x) => x.v >= P.vHsr).reduce((s, x) => s + x.v * x.dt, 0);
  const peak = maxSustained(iv, P.maxSpeedSpanS);
  const sprints = findSprints(iv, P);
  const metrics: MetricValue[] = [
    mv("distance", distance, "m"),
    mv("time.moving", movingS, "s"),
    mv("time.rest", covered - movingS, "s"),
    mv("speed.max", peak, "m/s", "window_too_short"),
    mv("speed.avg.moving", movingS > 0 ? distance / movingS : null, "m/s", "no_movement"),
    mv("speed.avg.overall", covered > 0 ? distance / covered : null, "m/s"),
    mv("distance.hsr", hsr, "m"),
    mv("sprint.count", sprints.length, "count"),
    mv("sprint.duration", sprints.reduce((s, x) => s + x.durationS, 0), "s"),
    mv("sprint.distance", sprints.reduce((s, x) => s + x.distanceM, 0), "m"),
  ];
  // ---- Acceleration and deceleration: only from device-measured speed at about 10 Hz ----
  // Most samples must carry device speed; triples with a position-derived speed are skipped (accelEfforts).
  const deviceShare = inWindow.length ? inWindow.filter((p) => p.source === "device").length / inWindow.length : 0;
  const accelOk = quality.effectiveHz !== null && atLeast(quality.effectiveHz, P.accelMinHz) && atLeast(deviceShare, ACCEL_MIN_DEVICE_SHARE);
  pa.efforts ??= accelOk ? effortStarts(sp.points, P) : undefined;
  const efforts = accelOk ? { accel: countWithin(pa.efforts!.accel, from, to), decel: countWithin(pa.efforts!.decel, from, to) } : null;
  const accelFlags = moveFlags.filter((f) => f !== "low_rate");
  metrics.push(
    mv("accel.count", efforts ? efforts.accel : null, "count", "rate_too_low", accelFlags),
    mv("decel.count", efforts ? efforts.decel : null, "count", "rate_too_low", accelFlags),
  );

  // ---- Heart rate ----
  const hrFlags: Flag[] = [];
  if (hr.provenance === "synthetic" || hr.provenance === "mixed") hrFlags.push("simulated_hr");
  if (hr.provenance === "test-signal" || hr.provenance === "mixed") hrFlags.push("test_signal_hr");
  const hrWindow = within(hr.points, from, to);
  const hrv = (id: string, value: number | null, unit: string, reason: NullReason | null, extra: Flag[] = []): MetricValue => {
    const r: NullReason | null = !input.hrCapable ? "no_hr_sensor" : hrWindow.length === 0 ? "no_hr_data" : value === null ? reason : null;
    return { id, version: "v0", value: r ? null : value, unit, reason: r, flags: r ? [] : [...hrFlags, ...extra] };
  };
  const hrPartial: Flag[] = quality.hrCoverage !== null && below(quality.hrCoverage, P.hrMinCoverage) ? ["partial_coverage"] : [];
  const meanHr = hrCovered > 0 ? hrIv.reduce((s, x) => s + x.hr * x.dt, 0) / hrCovered : null;
  metrics.push(
    hrv("hr.mean", meanHr, "bpm", "no_hr_data", hrPartial),
    hrv("hr.max", hrWindow.length ? hrWindow.reduce((m, p) => Math.max(m, p.hr), -Infinity) : null, "bpm", "no_hr_data", hrPartial),
    hrv("hr.min", hrWindow.length ? hrWindow.reduce((m, p) => Math.min(m, p.hr), Infinity) : null, "bpm", "no_hr_data", hrPartial),
  );
  let zones: number[] | null = null;
  if (input.hrMaxBpm !== null && hrIv.length > 0) {
    zones = [0, 0, 0, 0, 0, 0];
    for (const x of hrIv) zones[zoneOf(x.hr, input.hrMaxBpm)]! += x.dt;
  }
  const trimp = zones === null ? null : zones.reduce((s, sec, z) => s + (sec / 60) * z, 0);
  const load = hrv("load.edwards", trimp, "AU", input.hrMaxBpm === null ? "hr_max_not_set" : "no_hr_data", hrPartial);
  metrics.push(load);
  const rec = recovery(hr.points, sp.points, to, P);
  metrics.push(hrv("hr.recovery", rec.value, "bpm", rec.reason));
  const hrZones = { id: "hr.zones" as const, version: "v0" as const, seconds: load.reason ? null : zones, reason: load.reason, flags: load.flags };

  return { quality, metrics, sprints, hrZones, params: P };
}

/** Index 0: below 50 % of max HR; 1–5: Edwards zones 50–60 % … ≥ 90 %. */
export function zoneOf(hr: number, hrMax: number): number {
  const f = hr / hrMax;
  let z = 0;
  for (let i = 0; i < HR_ZONES.length; i++) if (f >= HR_ZONES[i]!) z = i + 1;
  return z;
}

/**
 * Highest mean speed held over `spanS` of continuous data (no gap), m/s; null if no stretch is that long.
 *
 * Speed is taken as linear between consecutive samples (the convention the intervals use), so the
 * distance D(t) covered up to t is piecewise quadratic and the mean over [s, s + span] is
 * (D(s + span) − D(s)) / span. Every start s of a contiguous run is considered, not only sample
 * times: between consecutive breakpoints (a sample time at s or at s + span) the mean is a quadratic
 * in s, so its maximum is at a breakpoint or where v(s + span) = v(s). One sweep per run.
 */
export function maxSustained(iv: readonly Interval[], spanS: number): number | null {
  let best: number | null = null;
  let i = 0;
  while (i < iv.length) {
    // One contiguous run: knots T (ms) with the speed V at each knot.
    const T: number[] = [iv[i]!.t0];
    const V: number[] = [iv[i]!.v0];
    let j = i;
    for (; j < iv.length; j++) {
      const x = iv[j]!;
      if (j > i && (x.segment !== iv[j - 1]!.segment || x.t0 !== iv[j - 1]!.t1)) break;
      T.push(x.t1);
      V.push(x.v1);
    }
    const r = runMaxMean(T, V, spanS * 1000);
    if (r !== null) best = Math.max(best ?? -Infinity, r);
    i = j;
  }
  return best;
}

/** Best mean of a piecewise-linear speed (knots T in ms, speeds V in m/s) over any window of `span` ms inside [T0, Tn]. */
function runMaxMean(T: readonly number[], V: readonly number[], span: number): number | null {
  const n = T.length - 1;
  if (n < 1 || T[n]! - T[0]! < span - 1e-6) return null;
  // Cumulative distance at each knot, m.
  const C = [0];
  for (let k = 1; k <= n; k++) C.push(C[k - 1]! + ((V[k - 1]! + V[k]!) / 2) * ((T[k]! - T[k - 1]!) / 1000));
  const sMax = Math.max(T[0]!, T[n]! - span);
  // Knot index k with T[k] ≤ t < T[k+1] (clamped), found by a forward-only pointer per caller.
  const locate = (t: number, k: number) => {
    while (k < n - 1 && T[k + 1]! <= t) k++;
    return k;
  };
  const speedAt = (t: number, k: number) => V[k]! + ((V[k + 1]! - V[k]!) * (t - T[k]!)) / (T[k + 1]! - T[k]!);
  const distAt = (t: number, k: number) => C[k]! + ((V[k]! + speedAt(t, k)) / 2) * ((t - T[k]!) / 1000);
  // Breakpoints of the start s: knots, and knots minus the span, within [T0, sMax].
  const events: number[] = [];
  for (const t of T) {
    if (t >= T[0]! && t <= sMax) events.push(t);
    if (t - span >= T[0]! && t - span <= sMax) events.push(t - span);
  }
  events.push(T[0]!, sMax);
  events.sort((a, b) => a - b);
  let best = -Infinity;
  // Start s and end s + span each sit on one linear piece (ka, kb); both pointers only move forward.
  let ka = 0;
  let kb = 0;
  const meanOn = (s: number, a: number, b: number) => {
    const e = Math.min(s + span, T[n]!);
    return { m: (distAt(e, b) - distAt(s, a)) / (span / 1000), g: speedAt(e, b) - speedAt(s, a) };
  };
  let prev: { s: number; g: number; ka: number; kb: number } | null = null;
  for (const s of events) {
    if (prev && s === prev.s) continue;
    // Interior maximum on (prev.s, s): both ends stay on the pieces they had at prev.s, so
    // v(s + span) − v(s) is linear there; a sign change from + to − marks the maximum.
    const kaNext = locate(s, ka);
    const kbNext = locate(Math.min(s + span, T[n]!), kb);
    const here = meanOn(s, kaNext, kbNext);
    if (prev && prev.g > 0) {
      const gEnd = speedAt(Math.min(s + span, T[n]!), prev.kb) - speedAt(s, prev.ka);
      if (gEnd < 0) best = Math.max(best, meanOn(prev.s + (prev.g / (prev.g - gEnd)) * (s - prev.s), prev.ka, prev.kb).m);
    }
    ka = kaNext;
    kb = kbNext;
    best = Math.max(best, here.m);
    prev = { s, g: here.g, ka, kb };
  }
  return best;
}

/** Runs of intervals at or above the sprint speed; short dips (< sprintMergeS, no data gap) are merged; shorter than sprintMinS are dropped. */
export function findSprints(iv: readonly Interval[], P: MetricParams): Sprint[] {
  type Run = { t0: number; t1: number; dist: number; peak: number; segment: number };
  const runs: Run[] = [];
  for (const x of iv) {
    if (x.v < P.vSprint) continue;
    const last = runs[runs.length - 1];
    const contiguous = last && last.segment === x.segment && x.t0 - last.t1 < P.sprintMergeS * 1000;
    if (last && contiguous) {
      last.t1 = x.t1;
      last.dist += x.v * x.dt;
      last.peak = Math.max(last.peak, x.v);
    } else runs.push({ t0: x.t0, t1: x.t1, dist: x.v * x.dt, peak: x.v, segment: x.segment });
  }
  // A merged dip still counts toward the sprint's distance: add the distance covered in the dip.
  for (const r of runs) r.dist = iv.filter((x) => x.segment === r.segment && x.t0 >= r.t0 && x.t1 <= r.t1).reduce((s, x) => s + x.v * x.dt, 0);
  return runs
    .filter((r) => (r.t1 - r.t0) / 1000 >= P.sprintMinS - 1e-9)
    .map((r) => ({ start: new Date(r.t0).toISOString(), end: new Date(r.t1).toISOString(), durationS: (r.t1 - r.t0) / 1000, distanceM: r.dist, peakSpeed: r.peak }));
}

/**
 * Acceleration at each sample is the central difference of device speed over its two neighbours (0.2 s at 10 Hz [S29]).
 * An effort is a run of consecutive samples (same segment) at or beyond ±accelThreshold lasting at least accelMinS,
 * counted when it starts inside the window.
 */
export function accelEfforts(sp: readonly SpeedPoint[], from: number, to: number, P: MetricParams): { accel: number; decel: number } {
  const e = effortStarts(sp, P);
  return { accel: countWithin(e.accel, from, to), decel: countWithin(e.decel, from, to) };
}

/** How many of the (ascending) times are in [from, to). */
function countWithin(ts: readonly number[], from: number, to: number): number {
  const lb = (t: number) => {
    let lo = 0;
    let hi = ts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ts[mid]! < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return to > from ? lb(to) - lb(from) : 0;
}

/** Start times of every effort long enough to count, whatever the window (the window only selects them). */
function effortStarts(sp: readonly SpeedPoint[], P: MetricParams): { accel: number[]; decel: number[] } {
  const acc: { t: number; a: number; seg: number }[] = [];
  for (let i = 1; i < sp.length - 1; i++) {
    const a = sp[i - 1]!;
    const b = sp[i + 1]!;
    if (a.segment !== sp[i]!.segment || b.segment !== sp[i]!.segment) continue;
    // Only device-measured speed: a position-derived neighbour breaks the run.
    if (a.source !== "device" || b.source !== "device" || sp[i]!.source !== "device") continue;
    acc.push({ t: sp[i]!.t, a: (b.v - a.v) / ((b.t - a.t) / 1000), seg: sp[i]!.segment });
  }
  const count = (sign: 1 | -1) => {
    const n: number[] = [];
    let start: { t: number; seg: number } | null = null;
    let last = 0;
    const close = () => {
      if (start && (last - start.t) / 1000 >= P.accelMinS - 1e-9) n.push(start.t);
      start = null;
    };
    for (let i = 0; i < acc.length; i++) {
      const x = acc[i]!;
      const contiguous = start !== null && x.seg === start.seg && i > 0 && x.t - acc[i - 1]!.t <= 250;
      if (sign * x.a >= P.accelThreshold) {
        if (!contiguous) {
          close();
          start = { t: x.t, seg: x.seg };
        }
        last = x.t;
      } else close();
    }
    close();
    return n;
  };
  return { accel: count(1), decel: count(-1) };
}

// ---- Heart rate helpers ----

export interface HrPoint {
  t: number;
  hr: number;
  segment: number;
}

export function hrSeries(points: readonly Point[], P: MetricParams, from: number, to: number) {
  const { kept, points: out } = hrPointsOf(points, P);
  return { points: out, provenance: hrProvenanceOf(kept.filter((p) => p.t >= from && p.t < to)) };
}

/** Where the heart-rate readings came from: one kind, "mixed", or null without readings. */
function hrProvenanceOf(used: readonly Point[]) {
  // Audit #273: the same policy as live and replay (`hrProvenance`), including the sample's synthetic flag.
  const kinds = new Set(used.map((p) => hrProvenance({ hr: p.hr, hrSource: p.hrSource, synthetic: p.synthetic })));
  kinds.delete(null);
  return kinds.size === 0 ? null : kinds.size > 1 ? ("mixed" as const) : ([...kinds][0] as "measured" | "synthetic" | "test-signal");
}

/** Heart-rate readings within the limits, and the series with its gap rule (independent of any window). */
function hrPointsOf(points: readonly Point[], P: MetricParams): { kept: Point[]; points: HrPoint[] } {
  const kept = points.filter((p) => p.hr !== null && p.hr >= P.hrMin && p.hr <= P.hrMax);
  // Gap rule for heart rate: 3 × the median interval between readings, at least 2 s (watches report every few seconds).
  const dts: number[] = [];
  for (let i = 1; i < kept.length; i++) dts.push((kept[i]!.t - kept[i - 1]!.t) / 1000);
  const gapS = Math.max(2, 3 * (median(dts) ?? 1));
  const out: HrPoint[] = [];
  let seg = 0;
  for (let i = 0; i < kept.length; i++) {
    if (i > 0 && (kept[i]!.t - kept[i - 1]!.t) / 1000 > gapS) seg++;
    out.push({ t: kept[i]!.t, hr: kept[i]!.hr!, segment: seg });
  }
  return { kept, points: out };
}

function hrIntervals(hp: readonly HrPoint[], from: number, to: number) {
  const out: { dt: number; ms: number; hr: number }[] = [];
  for (let i = 1; i < hp.length; i++) {
    const a = hp[i - 1]!;
    const b = hp[i]!;
    if (a.segment !== b.segment) continue;
    const t0 = Math.max(a.t, from);
    const t1 = Math.min(b.t, to);
    if (t1 <= t0) continue;
    const at = (t: number) => a.hr + ((b.hr - a.hr) * (t - a.t)) / (b.t - a.t);
    out.push({ dt: (t1 - t0) / 1000, ms: t1 - t0, hr: (at(t0) + at(t1)) / 2 });
  }
  return out;
}

/** Heart rate at time t, linearly between two readings of the same segment; null outside the data. */
function hrAt(hp: readonly HrPoint[], t: number): number | null {
  for (let i = 1; i < hp.length; i++) {
    const a = hp[i - 1]!;
    const b = hp[i]!;
    if (a.t <= t && t <= b.t && a.segment === b.segment) return a.hr + ((b.hr - a.hr) * (t - a.t)) / (b.t - a.t);
  }
  const exact = hp.find((p) => p.t === t);
  return exact ? exact.hr : null;
}

/**
 * Heart-rate recovery over `hrrSpanS` after the window ends: HR at the end minus HR `hrrSpanS` later,
 * only if the athlete stayed (almost) still and heart rate covers the span.
 */
function recovery(hp: readonly HrPoint[], sp: readonly SpeedPoint[], end: number, P: MetricParams) {
  const later = end + P.hrrSpanS * 1000;
  if (hp.length === 0 || hp[hp.length - 1]!.t < later) return { value: null, reason: "no_data_after_end" as NullReason };
  // Only readings and samples around [end, later] matter (audit #21): the same pairs as in the whole series.
  hp = around(hp, end, later);
  sp = around(sp, end, later);
  const covered = hrIntervals(hp, end, later).reduce((s, x) => s + x.ms, 0) / 1000;
  if (below(covered, P.hrMinCoverage * P.hrrSpanS)) return { value: null, reason: "insufficient_hr_coverage" as NullReason };
  const mvIv = intervals(sp, end, later);
  if (below(mvIv.reduce((s, x) => s + (x.t1 - x.t0), 0) / 1000, P.hrMinCoverage * P.hrrSpanS)) return { value: null, reason: "rest_not_verified" as NullReason };
  const moveS = mvIv.filter((x) => x.v >= P.vMove).reduce((s, x) => s + x.dt, 0);
  if (moveS > P.hrrMaxMoving * P.hrrSpanS) return { value: null, reason: "moved_during_recovery" as NullReason };
  const a = hrAt(hp, end);
  const b = hrAt(hp, later);
  if (a === null || b === null) return { value: null, reason: "insufficient_hr_coverage" as NullReason };
  return { value: a - b, reason: null };
}
