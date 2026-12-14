import type { DeviceCapabilities, SessionDevice, SessionEvent, SessionSummary, StoredSample } from "@kinetics/telemetry";
import { athleteMetricsIn, below, prepareAthlete, DEFAULT_PARAMS, gapRuleS, hrSeries, type AthleteMetrics, type MetricParams, type MetricValue, type Sprint } from "./metrics";
import { median, prepare, speedSeries } from "./series";
import type { MetricsWindow } from "./session";

/*
 * P05-M02: one athlete's history across sessions (docs/athlete-analysis.md).
 * An athlete is the opaque athlete id a device is bound to in each session. Everything here
 * compares an athlete only with their own history, and only when the measurements are comparable.
 */

export const ANALYSIS_VERSION = "p05-m02";

/**
 * How movement was measured in one window. Values from different classes are never compared, combined
 * or ranked together. The speed part is the source the metrics actually used in the window
 * (`quality.speedSource`), not what the device advertises: a speed-capable device that sent positions
 * only for a while gives position-derived speeds there (P08-R01, audit #11).
 */
export interface SensorClass {
  /** Grouping key: data kind, position input, observed rate band, speed source used. */
  key: string;
  label: string;
  /** Synthetic (simulated) or measured. Never mixed. */
  synthetic: boolean;
  position: "geographic" | "field" | null;
  /** Observed sampling rate band, Hz (20, 10, 5, 1, or 0 for below 1 Hz or no data). */
  rateBand: number;
  /** Every speed in the window was measured by the device (false: some or all came from positions). */
  deviceSpeed: boolean;
  /** Speed source used in the window: device, positions, or both mixed (absent: no movement data, the device's capability). */
  speedSource?: "device" | "position" | "mixed";
}

const RATE_BANDS: [min: number, band: number][] = [
  [15, 20],
  [9.5, 10],
  [4.5, 5],
  [0.95, 1],
];

/** The band of a sampling interval, s (null: no data). */
export function rateBandOf(intervalS: number | null): number {
  if (intervalS === null || !(intervalS > 0)) return 0;
  const hz = 1 / intervalS;
  for (const [min, band] of RATE_BANDS) if (hz >= min) return band;
  return 0;
}

/**
 * What the samples show about the device: the most common position input (null when none carried a
 * position) and the median interval between samples, s. The rate is observed, not declared: a device
 * registers its transmission interval, which can be longer than its sampling interval.
 */
export function observedOf(
  samples: readonly StoredSample[],
  points: readonly { t: number }[] = prepare(samples).points,
): { position: "geographic" | "field" | null; medianIntervalS: number | null } {
  let geo = 0;
  let field = 0;
  for (const s of samples) {
    if (s.positionInput === "geographic") geo++;
    else if (s.positionInput === "field") field++;
  }
  const pts = points;
  const dts: number[] = [];
  for (let i = 1; i < pts.length; i++) dts.push((pts[i]!.t - pts[i - 1]!.t) / 1000);
  return { position: geo + field === 0 ? null : geo >= field ? "geographic" : "field", medianIntervalS: median(dts) };
}

/**
 * The sensor class of a window. `speedSource` is the window's `quality.speedSource`: the speed part of
 * the key follows it ("spd" device, "pos" positions, "mix" both). Without movement data (null) it
 * falls back to the device's declared capability, so the window is listed with its device.
 */
export function sensorClassOf(
  device: { capabilities: DeviceCapabilities; synthetic: boolean },
  observed: { position: "geographic" | "field" | null; medianIntervalS: number | null },
  speedSource: "device" | "position" | "mixed" | null = null,
): SensorClass {
  const { position } = observed;
  const rateBand = rateBandOf(observed.medianIntervalS);
  const source = speedSource ?? (device.capabilities.speed ? "device" : "position");
  const pos = position === "geographic" ? "GNSS" : position === "field" ? "Field coordinates" : "No position";
  const rate = observed.medianIntervalS === null ? "no data" : rateBand === 0 ? "below 1 Hz" : `about ${rateBand} Hz`;
  const speedKey = source === "device" ? "spd" : source === "position" ? "pos" : "mix";
  const speedText = source === "device" ? "device speed" : source === "position" ? "speed from positions" : "device and position speed mixed";
  return {
    key: [device.synthetic ? "syn" : "real", position ?? "none", rateBand, speedKey].join("|"),
    label: `${device.synthetic ? "Synthetic · " : ""}${pos} · ${rate} · ${speedText}`,
    synthetic: device.synthetic,
    position,
    rateBand,
    deviceSpeed: source === "device",
    ...(speedSource !== null ? { speedSource } : {}),
  };
}

/** One window (whole session or a drill) of one session, for one athlete. */
export interface HistoryEntry extends Omit<AthleteMetrics, "params"> {
  /** `${sessionId}/${window.id}`. */
  key: string;
  sessionId: string;
  sessionName: string;
  sessionStartedAt: string;
  synthetic: boolean;
  window: MetricsWindow;
  deviceId: string;
  /** The opaque athlete id the device was bound to (P05-M03 groups athletes across sessions by it). */
  athleteId: string;
  athleteLabel: string;
  marker: string;
  team: string | null;
  playingPosition: string | null;
  sensor: SensorClass;
  hrMaxBpm: number | null;
  /** Window length, s. */
  durationS: number;
  /** The device's samples for this session were cut by the read limit. */
  truncated: boolean;
}

export interface AthleteSummary {
  athleteId: string;
  /** Label in the most recent session. */
  label: string;
  marker: string;
  positions: string[];
  sessions: number;
  firstAt: string;
  lastAt: string;
  /** All sessions synthetic, all measured, or both. */
  data: "synthetic" | "measured" | "mixed";
}

export interface AthleteHistoryResponse {
  athleteId: string;
  version: string;
  metricsVersion: string;
  computedAt: string;
  params: MetricParams;
  hrMaxBpm: number | null;
  entries: HistoryEntry[];
  /** Sessions not read because the sample budget or the session limit was reached. */
  sessionsOmitted: number;
}

/** Every window (whole session, then each drill) of one session for the athlete's device there. */
export function historyEntries(o: {
  session: SessionSummary;
  device: SessionDevice;
  samples: readonly StoredSample[];
  windows: readonly MetricsWindow[];
  params: MetricParams;
  hrMaxBpm: number | null;
  truncated: boolean;
}): HistoryEntry[] {
  // Audit #21: the samples are prepared once for every window, not once per window.
  const prepared = prepareAthlete(o.samples, o.device.expectedIntervalS, o.params);
  const observed = observedOf(o.samples, prepared.prep.points);
  return o.windows.map((w) => {
    const from = Date.parse(w.from);
    const to = Date.parse(w.to);
    const { params: _p, ...m } = athleteMetricsIn(prepared, { from, to, hrCapable: o.device.capabilities.hr, hrMaxBpm: o.hrMaxBpm });
    return {
      ...m,
      key: `${o.session.id}/${w.id}`,
      sessionId: o.session.id,
      sessionName: o.session.name,
      sessionStartedAt: o.windows[0]?.from ?? o.session.startedAt,
      synthetic: o.device.synthetic,
      window: w,
      deviceId: o.device.deviceId,
      athleteId: o.device.athleteId,
      athleteLabel: o.device.athleteLabel,
      marker: o.device.marker,
      team: o.device.team,
      playingPosition: o.device.playingPosition,
      // Per window: the speed source the metrics used there (#11).
      sensor: sensorClassOf(o.device, observed, m.quality.speedSource),
      hrMaxBpm: o.hrMaxBpm,
      durationS: Math.max(0, (to - from) / 1000),
      truncated: o.truncated,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Comparability

/** Metrics that add up over the window: their size depends on how long the window was. */
const TOTALS = new Set([
  "distance",
  "time.moving",
  "time.rest",
  "distance.hsr",
  "sprint.count",
  "sprint.duration",
  "sprint.distance",
  "accel.count",
  "decel.count",
  "load.edwards",
]);
const HR_IDS = new Set(["hr.mean", "hr.max", "hr.min", "hr.recovery", "load.edwards"]);

export type CompareReason =
  | "data_kind"
  | "sensor"
  | "hr_source"
  | "hr_max"
  | "unknown"
  | "whole_session"
  | "different_activity"
  | "duration"
  | "coverage"
  | "low_rate"
  | "mixed_speed_source";

export type Verdict = "comparable" | "caution" | "not_comparable";

const BLOCKING: ReadonlySet<CompareReason> = new Set(["data_kind", "sensor", "hr_source", "hr_max", "unknown"]);

/** Largest relative difference in window length before totals need caution. */
export const DURATION_TOLERANCE = 0.2;
/** Coverage below this on either side needs caution. */
export const COMPARE_MIN_COVERAGE = 0.9;

/** Drill labels are compared case- and space-insensitively. */
export const activityOf = (w: MetricsWindow) => (w.kind === "session" ? "session" : `drill:${(w.label ?? "").trim().replace(/\s+/g, " ").toLowerCase()}`);

const valueOf = (e: HistoryEntry, id: string): MetricValue | undefined => e.metrics.find((m) => m.id === id);

/**
 * Whether metric `id` can be compared between two windows. Blocking reasons: different data kind
 * (synthetic vs measured), movement sensor class (including the speed source used in each window),
 * heart-rate source, maximum heart rate (load), or a value is unknown. Caution: whole sessions (contents
 * may differ), different drills, window lengths that differ by more than 20 % (totals only), coverage
 * below 90 %, fewer than 5 samples a second, or a window that mixed device and position speed.
 */
export function compareMetric(a: HistoryEntry, b: HistoryEntry, id: string): { verdict: Verdict; reasons: CompareReason[] } {
  const reasons: CompareReason[] = [];
  const va = valueOf(a, id);
  const vb = valueOf(b, id);
  if (a.synthetic !== b.synthetic) reasons.push("data_kind");
  if (HR_IDS.has(id)) {
    if (a.quality.hrProvenance !== b.quality.hrProvenance || a.quality.hrProvenance === "mixed") reasons.push("hr_source");
    if (id === "load.edwards" && a.hrMaxBpm !== b.hrMaxBpm) reasons.push("hr_max");
  } else if (a.sensor.key !== b.sensor.key) reasons.push("sensor");
  if (!va || !vb || va.value === null || vb.value === null) reasons.push("unknown");
  const actA = activityOf(a.window);
  const actB = activityOf(b.window);
  if (actA !== actB) reasons.push("different_activity");
  else if (actA === "session") reasons.push("whole_session");
  if (TOTALS.has(id)) {
    const longer = Math.max(a.durationS, b.durationS);
    if (longer > 0 && Math.abs(a.durationS - b.durationS) / longer > DURATION_TOLERANCE) reasons.push("duration");
  }
  const cov = HR_IDS.has(id) ? [a.quality.hrCoverage ?? 0, b.quality.hrCoverage ?? 0] : [a.quality.coverage, b.quality.coverage];
  if (below(Math.min(...cov), COMPARE_MIN_COVERAGE)) reasons.push("coverage");
  if (!HR_IDS.has(id) && [va, vb].some((v) => v?.flags.includes("low_rate"))) reasons.push("low_rate");
  // Different speed sources are already a different sensor class (blocking). Two windows that both mixed
  // device and position speed share a class but not necessarily the same mix: compare with care.
  if (!HR_IDS.has(id) && (a.sensor.speedSource === "mixed" || b.sensor.speedSource === "mixed")) reasons.push("mixed_speed_source");
  const verdict: Verdict = reasons.some((r) => BLOCKING.has(r)) ? "not_comparable" : reasons.length ? "caution" : "comparable";
  return { verdict, reasons };
}

/**
 * The comparison group of an entry for metric `id`: values are only ever put on one chart, in one
 * record table or against one median when their groups are equal.
 */
export function groupOf(e: HistoryEntry, id: string): string {
  const kind = e.synthetic ? "syn" : "real";
  if (id === "load.edwards") return `hr|${kind}|${e.quality.hrProvenance ?? "none"}|max${e.hrMaxBpm ?? "none"}`;
  if (HR_IDS.has(id)) return `hr|${kind}|${e.quality.hrProvenance ?? "none"}`;
  return e.sensor.key;
}

// ---------------------------------------------------------------------------------------------
// Trends: own history only

export interface TrendPoint {
  key: string;
  t: string;
  value: number;
  flags: string[];
}

/**
 * Values of metric `id` over time (window start), for entries in one comparison group and one
 * activity, oldest first. Unknown values are left out (they are listed, not plotted).
 */
export function trend(entries: readonly HistoryEntry[], id: string, group: string, activity: string): TrendPoint[] {
  return entries
    .filter((e) => groupOf(e, id) === group && activityOf(e.window) === activity)
    .map((e) => ({ e, m: valueOf(e, id) }))
    .filter((x): x is { e: HistoryEntry; m: MetricValue & { value: number } } => x.m !== undefined && x.m.value !== null)
    .map(({ e, m }) => ({ key: e.key, t: e.window.from, value: m.value, flags: m.flags }))
    .sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

/** How many earlier comparable values the "vs own median" reference uses. */
export const OWN_HISTORY_N = 4;

/**
 * The latest value against the median of up to OWN_HISTORY_N earlier values of the same trend.
 * Null reference when there is no earlier value ("first comparable session").
 */
export function vsOwnHistory(points: readonly TrendPoint[]): { latest: TrendPoint | null; reference: number | null; n: number; difference: number | null } {
  const latest = points[points.length - 1] ?? null;
  const earlier = points.slice(Math.max(0, points.length - 1 - OWN_HISTORY_N), points.length - 1).map((p) => p.value);
  const reference = median(earlier);
  return { latest, reference, n: earlier.length, difference: latest && reference !== null ? latest.value - reference : null };
}

// ---------------------------------------------------------------------------------------------
// Personal records: the best value in one comparison group, whole sessions only

export interface RecordDef {
  id: string;
  label: string;
  /** A metric id, or a sprint property. */
  source: { metric: string } | { sprint: "peakSpeed" | "distanceM" | "durationS" };
  unit: string;
}

export const RECORDS: RecordDef[] = [
  { id: "speed.max", label: "Maximum speed (held 1 s)", source: { metric: "speed.max" }, unit: "m/s" },
  { id: "sprint.peak", label: "Fastest sprint (peak)", source: { sprint: "peakSpeed" }, unit: "m/s" },
  { id: "sprint.longest", label: "Longest sprint", source: { sprint: "distanceM" }, unit: "m" },
  { id: "distance", label: "Most distance in a session", source: { metric: "distance" }, unit: "m" },
  { id: "distance.hsr", label: "Most high-speed distance in a session", source: { metric: "distance.hsr" }, unit: "m" },
  { id: "sprint.count", label: "Most sprints in a session", source: { metric: "sprint.count" }, unit: "count" },
  { id: "accel.count", label: "Most accelerations in a session", source: { metric: "accel.count" }, unit: "count" },
  { id: "hr.max", label: "Highest heart rate recorded", source: { metric: "hr.max" }, unit: "bpm" },
];

export interface PersonalRecord {
  id: string;
  label: string;
  unit: string;
  group: string;
  value: number;
  /** Entry the record comes from. */
  key: string;
  sessionId: string;
  sessionName: string;
  /** When: the sprint's start, or the session start. */
  at: string;
  flags: string[];
  /** Whole sessions in the group with a value. */
  n: number;
}

/**
 * Records per comparison group, from whole-session windows (drills are parts of sessions). Ties go to
 * the earlier session. A record is a measurement in its group, not a judgement and not a ranking.
 */
export function personalRecords(entries: readonly HistoryEntry[]): PersonalRecord[] {
  const sessions = entries.filter((e) => e.window.kind === "session");
  const out: PersonalRecord[] = [];
  for (const def of RECORDS) {
    const metricId = "metric" in def.source ? def.source.metric : "speed.max";
    const groups = new Map<string, HistoryEntry[]>();
    for (const e of sessions) {
      const g = groupOf(e, metricId);
      groups.set(g, [...(groups.get(g) ?? []), e]);
    }
    for (const [group, list] of groups) {
      let best: PersonalRecord | null = null;
      let n = 0;
      const ordered = [...list].sort((a, b) => Date.parse(a.sessionStartedAt) - Date.parse(b.sessionStartedAt));
      for (const e of ordered) {
        const cands: { value: number; at: string; flags: string[] }[] = [];
        if ("metric" in def.source) {
          const m = valueOf(e, def.source.metric);
          if (m && m.value !== null) cands.push({ value: m.value, at: e.sessionStartedAt, flags: m.flags });
        } else {
          const prop = def.source.sprint;
          const flags = valueOf(e, "sprint.count")?.flags ?? [];
          for (const s of e.sprints as Sprint[]) cands.push({ value: s[prop], at: s.start, flags });
        }
        if (cands.length) n++;
        for (const c of cands)
          if (!best || c.value > best.value)
            best = { id: def.id, label: def.label, unit: def.unit, group, value: c.value, key: e.key, sessionId: e.sessionId, sessionName: e.sessionName, at: c.at, flags: c.flags, n: 0 };
      }
      if (best) out.push({ ...best, n });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Own history by playing position

export interface PositionSummary {
  position: string;
  group: string;
  /** Windows with a value, and the median value per metric. */
  medians: Record<string, { n: number; median: number | null }>;
}

/**
 * The athlete's own values grouped by the playing position recorded for each window, one comparison
 * group and activity at a time (movement metrics only). It describes the athlete's history; it never
 * compares athletes.
 */
export function byPosition(entries: readonly HistoryEntry[], ids: readonly string[], group: string, activity: string): PositionSummary[] {
  if (ids.some((id) => HR_IDS.has(id))) throw new Error("byPosition: movement metrics only");
  const byPos = new Map<string, HistoryEntry[]>();
  for (const e of entries) {
    if (e.sensor.key !== group || activityOf(e.window) !== activity) continue;
    const p = e.playingPosition ?? "not given";
    byPos.set(p, [...(byPos.get(p) ?? []), e]);
  }
  return [...byPos.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([position, list]) => ({
      position,
      group,
      medians: Object.fromEntries(
        ids.map((id) => {
          const vals = list
            .map((e) => valueOf(e, id)?.value)
            .filter((v): v is number => v !== null && v !== undefined);
          return [id, { n: vals.length, median: median(vals) }];
        }),
      ),
    }));
}

// ---------------------------------------------------------------------------------------------
// Session timeline: the same cleaned series the metrics use, thinned for drawing

export interface TimelinePoint {
  t: number;
  /** Mean over the bucket; null marks a break (gap) in the data. */
  v: number | null;
}

export interface Timeline {
  speed: TimelinePoint[];
  hr: TimelinePoint[];
  /** Bucket width used for drawing, s. */
  bucketS: number;
}

/**
 * Speed (the series metrics use: device speed first, else ±0.5 s position differences, accuracy-gated)
 * and heart rate (artefacts dropped), averaged into buckets so that at most `maxPoints` points remain.
 * A break in the data (gap rule) becomes a null point, so a line is never drawn across it.
 */
export function timelineOf(
  samples: readonly StoredSample[],
  from: number,
  to: number,
  expectedIntervalS: number,
  maxPoints = 1200,
  P: MetricParams = DEFAULT_PARAMS,
): Timeline {
  const prep = prepare(samples);
  const sp = speedSeries(prep.points, { maxAccuracyM: P.maxAccuracyM, maxGapS: gapRuleS(expectedIntervalS), derivedHalfSpanS: 0.5 });
  const hr = hrSeries(prep.points, P, from, to);
  const span = Math.max(1, (to - from) / 1000);
  // Buckets follow the observed sampling interval, not the registered one: a device that samples at 2 Hz
  // and sends every 5 s registers 5 s, which would hide most of its samples. The gap rule above keeps the
  // registered interval, the same rule the metrics use.
  const sampledS = observedOf(samples).medianIntervalS ?? expectedIntervalS;
  const bucketS = Math.max(Math.min(sampledS, expectedIntervalS), span / maxPoints);
  const bucket = (pts: readonly { t: number; v: number; segment: number }[]): TimelinePoint[] => {
    const out: TimelinePoint[] = [];
    let cur: { b: number; seg: number; sum: number; n: number } | null = null;
    const flush = () => {
      if (cur) out.push({ t: from + (cur.b + 0.5) * bucketS * 1000, v: cur.sum / cur.n });
    };
    for (const p of pts) {
      if (p.t < from || p.t >= to) continue;
      const b = Math.floor((p.t - from) / (bucketS * 1000));
      if (cur && (b !== cur.b || p.segment !== cur.seg)) {
        const gap = p.segment !== cur.seg;
        flush();
        if (gap) out.push({ t: from + (cur.b + 1) * bucketS * 1000, v: null });
        cur = null;
      }
      if (!cur) cur = { b, seg: p.segment, sum: 0, n: 0 };
      cur.sum += p.v;
      cur.n++;
    }
    flush();
    return out;
  };
  return {
    speed: bucket(sp.points),
    hr: bucket(hr.points.map((p) => ({ t: p.t, v: p.hr, segment: p.segment }))),
    bucketS,
  };
}

export interface AthleteTimelineResponse {
  athleteId: string;
  version: string;
  session: SessionSummary;
  device: SessionDevice;
  windows: MetricsWindow[];
  /** Drills, and marks about this athlete's device or about no one in particular. */
  events: SessionEvent[];
  sprints: Sprint[];
  timeline: Timeline;
  params: MetricParams;
  truncated: boolean;
}
