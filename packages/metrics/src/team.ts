import { activityOf, DURATION_TOLERANCE, groupOf, type HistoryEntry } from "./athlete";
import { atLeast, below, type MetricValue, type NullReason } from "./metrics";
import type { MetricsWindow } from "./session";

/*
 * P05-M03: team analytics (docs/team-analytics.md). Summaries of a group of athletes, built from the
 * same per-athlete window values as the athlete history (P05-M02). Every summary says how many
 * athletes it covers, how many are missing and why, and how uncertain its median is. Values from
 * different kinds of device or heart-rate source are never combined: a group is split instead.
 * There are no ranks, no "top" lists and no comparison with anyone outside the coach's own data.
 */

export const TEAM_VERSION = "p05-m03";

/** Football position groups (the same groups as the live view's position filter). */
export const POSITION_GROUPS: { id: string; label: string; positions: string[] }[] = [
  { id: "group:backs", label: "Backs", positions: ["QB", "RB", "FB", "HB"] },
  { id: "group:receivers", label: "Receivers", positions: ["WR", "TE"] },
  { id: "group:ol", label: "Offensive line", positions: ["OL", "C", "G", "T"] },
  { id: "group:dl", label: "Defensive line", positions: ["DL", "DE", "DT", "NT"] },
  { id: "group:lb", label: "Linebackers", positions: ["LB", "ILB", "OLB", "MLB"] },
  { id: "group:db", label: "Defensive backs", positions: ["CB", "S", "FS", "SS", "DB"] },
  { id: "group:st", label: "Specialists", positions: ["K", "P", "LS"] },
];

export const positionGroupOf = (position: string | null): { id: string; label: string } => {
  const g = position === null ? undefined : POSITION_GROUPS.find((x) => x.positions.includes(position));
  return g ? { id: g.id, label: g.label } : position === null ? { id: "group:none", label: "No position" } : { id: `position:${position}`, label: position };
};

// ---------------------------------------------------------------------------------------------
// Rates: per minute of measured time

/** Least measured time for a per-minute rate, s. */
export const RATE_MIN_COVERED_S = 60;

/**
 * Distance (or high-speed distance) per minute of *measured* time in the window, m/min:
 * total ÷ (coverage × window length). Dividing by measured time, not the whole window, keeps a
 * device that dropped out from looking less intense; it assumes the missing time was like the rest.
 * Flagged `partial_coverage` below 90 % coverage, like the total. Null below 60 s of measured time.
 */
export function perMinute(e: HistoryEntry, totalId: "distance" | "distance.hsr", id: string): MetricValue {
  const total = e.metrics.find((m) => m.id === totalId);
  const coveredS = e.quality.coverage * e.durationS;
  if (!total || total.value === null) return { id, version: "v0", value: null, unit: "m/min", reason: total?.reason ?? "no_movement_data", flags: [] };
  if (coveredS < RATE_MIN_COVERED_S) return { id, version: "v0", value: null, unit: "m/min", reason: "window_too_short", flags: [] };
  return { id, version: "v0", value: total.value / (coveredS / 60), unit: "m/min", reason: null, flags: total.flags };
}

/** The metrics summarised for a team, with their SI units. Load is left out: it needs each athlete's maximum heart rate. */
export const TEAM_METRICS: { id: string; unit: string }[] = [
  { id: "distance", unit: "m" },
  { id: "distance.rate", unit: "m/min" },
  { id: "distance.hsr", unit: "m" },
  { id: "hsr.rate", unit: "m/min" },
  { id: "speed.max", unit: "m/s" },
  { id: "sprint.count", unit: "count" },
  { id: "accel.count", unit: "count" },
  { id: "hr.mean", unit: "bpm" },
  { id: "hr.max", unit: "bpm" },
];

const TOTALS = new Set(["distance", "distance.hsr", "sprint.count", "accel.count"]);
/**
 * Metrics whose size depends on the window length: totals grow with it, and per-minute rates fall as
 * windows get longer (peak running intensity is higher over shorter periods; Delaney et al. 2015, 2017).
 */
const DURATION_DEPENDENT = new Set([...TOTALS, "distance.rate", "hsr.rate"]);

/** A metric value of an entry, including the derived per-minute rates. */
export function teamValue(e: HistoryEntry, id: string): MetricValue | undefined {
  if (id === "distance.rate") return perMinute(e, "distance", id);
  if (id === "hsr.rate") return perMinute(e, "distance.hsr", id);
  return e.metrics.find((m) => m.id === id);
}

/** The comparison group of a value (rates follow their movement sensor class). */
export const teamGroupOf = (e: HistoryEntry, id: string) => groupOf(e, id === "distance.rate" || id === "hsr.rate" ? "distance" : id);

/** A readable label for a comparison group key. */
export function comparisonLabel(e: HistoryEntry, id: string): string {
  const g = teamGroupOf(e, id);
  if (!g.startsWith("hr|")) return e.sensor.label;
  const src = e.quality.hrProvenance;
  return `${e.synthetic ? "Synthetic · " : ""}heart rate ${src === "synthetic" ? "simulated" : src === "test-signal" ? "test signal" : src === "mixed" ? "mixed sources" : src === "measured" ? "measured" : "none"}`;
}

// ---------------------------------------------------------------------------------------------
// Statistics

/** Quantile by linear interpolation between order statistics (Hyndman & Fan type 7). `xs` sorted ascending. */
export function quantile(xs: readonly number[], p: number): number | null {
  if (xs.length === 0) return null;
  const h = (xs.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return xs[lo]! + (h - lo) * (xs[hi]! - xs[lo]!);
}

/** P(B ≤ k) for B ~ Binomial(n, 1/2). */
function binomHalfCdf(n: number, k: number): number {
  let c = 1; // C(n, 0)
  let s = 0;
  for (let i = 0; i <= k; i++) {
    s += c;
    c = (c * (n - i)) / (i + 1);
  }
  return s / 2 ** n;
}

/** Least number of values for which a distribution-free 95 % interval for the median exists. */
export const MEDIAN_CI_MIN_N = 6;

/**
 * Distribution-free confidence interval for a median: the order statistics x(j) and x(n−j+1), with
 * the largest j whose coverage 1 − 2·P(B ≤ j−1), B ~ Binomial(n, ½), is still at least `level`.
 * No assumption about the shape of the distribution. Null when n is too small (below 6 for 95 %).
 * `xs` sorted ascending. Returns the actual coverage, which is at least `level`.
 */
export function medianCi(xs: readonly number[], level = 0.95): { low: number; high: number; coverage: number } | null {
  const n = xs.length;
  let best: { j: number; coverage: number } | null = null;
  for (let j = 1; j <= Math.floor(n / 2); j++) {
    const coverage = 1 - 2 * binomHalfCdf(n, j - 1);
    if (coverage >= level) best = { j, coverage };
    else break;
  }
  if (!best) return null;
  return { low: xs[best.j - 1]!, high: xs[n - best.j]!, coverage: best.coverage };
}

export interface Stat {
  /** Athletes with a value. */
  n: number;
  median: number | null;
  q1: number | null;
  q3: number | null;
  min: number | null;
  max: number | null;
  /** 95 % distribution-free interval for the median; null below MEDIAN_CI_MIN_N values. */
  ci: { low: number; high: number; coverage: number } | null;
}

export function statOf(values: readonly number[]): Stat {
  const xs = [...values].sort((a, b) => a - b);
  return {
    n: xs.length,
    median: quantile(xs, 0.5),
    q1: quantile(xs, 0.25),
    q3: quantile(xs, 0.75),
    min: xs[0] ?? null,
    max: xs[xs.length - 1] ?? null,
    ci: medianCi(xs),
  };
}

// ---------------------------------------------------------------------------------------------
// Group summaries

export type GroupBy = "team" | "position" | "label";

export interface GroupKey {
  id: string;
  label: string;
}

/** Who belongs to which group: the whole team, a position group, or the team label recorded in the session. */
export function groupKeyOf(e: HistoryEntry, by: GroupBy): GroupKey {
  if (by === "team") return { id: "all", label: "Everyone" };
  if (by === "position") return positionGroupOf(e.playingPosition);
  return e.team === null ? { id: "team:none", label: "No team" } : { id: `team:${e.team}`, label: e.team };
}

export interface ValuePoint {
  key: string;
  athleteId: string;
  marker: string;
  athleteLabel: string;
  value: number;
  flags: string[];
}

/** One part of a group measured the same way (one comparison group). */
export interface Split extends Stat {
  comparison: string;
  comparisonLabel: string;
  /** Values in roster order (by marker), for distributions. Never ranked. */
  values: ValuePoint[];
  /** How many values carry each flag. */
  flags: Record<string, number>;
}

export interface GroupSummary {
  group: GroupKey;
  metricId: string;
  /** Athletes in the group in this window. */
  total: number;
  /** Athletes without a value, by reason. Unknown is never counted as 0. */
  missing: { reason: NullReason | "not_reported"; count: number }[];
  /** One split per way of measuring; more than one means the group cannot be summarised as one. */
  splits: Split[];
}

const byMarker = (a: { marker: string }, b: { marker: string }) => (Number(a.marker) || Infinity) - (Number(b.marker) || Infinity) || a.marker.localeCompare(b.marker);

/** Summaries of one metric for each group, from entries of one window per athlete. Groups in a fixed order (position group order, then label). */
export function summarize(entries: readonly HistoryEntry[], metricId: string, by: GroupBy): GroupSummary[] {
  const groups = new Map<string, { key: GroupKey; entries: HistoryEntry[] }>();
  for (const e of entries) {
    const k = groupKeyOf(e, by);
    const g = groups.get(k.id) ?? { key: k, entries: [] };
    g.entries.push(e);
    groups.set(k.id, g);
  }
  const order = (id: string) => {
    const i = POSITION_GROUPS.findIndex((g) => g.id === id);
    return i === -1 ? POSITION_GROUPS.length + (id.endsWith(":none") ? 1 : 0) : i;
  };
  return [...groups.values()]
    .sort((a, b) => order(a.key.id) - order(b.key.id) || a.key.label.localeCompare(b.key.label))
    .map(({ key, entries: es }) => summarizeGroup(key, es, metricId));
}

export function summarizeGroup(group: GroupKey, entries: readonly HistoryEntry[], metricId: string): GroupSummary {
  const missing = new Map<NullReason | "not_reported", number>();
  const splits = new Map<string, { label: string; values: ValuePoint[] }>();
  for (const e of entries) {
    const m = teamValue(e, metricId);
    if (!m || m.value === null) {
      const r = m?.reason ?? "not_reported";
      missing.set(r, (missing.get(r) ?? 0) + 1);
      continue;
    }
    const c = teamGroupOf(e, metricId);
    const s = splits.get(c) ?? { label: comparisonLabel(e, metricId), values: [] };
    s.values.push({ key: `${e.key}/${e.athleteId}`, athleteId: e.athleteId, marker: e.marker, athleteLabel: e.athleteLabel, value: m.value, flags: m.flags });
    splits.set(c, s);
  }
  return {
    group,
    metricId,
    total: entries.length,
    missing: [...missing.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    splits: [...splits.entries()]
      .map(([comparison, s]) => {
        const flags: Record<string, number> = {};
        for (const v of s.values) for (const f of v.flags) flags[f] = (flags[f] ?? 0) + 1;
        return { comparison, comparisonLabel: s.label, ...statOf(s.values.map((v) => v.value)), values: [...s.values].sort(byMarker), flags };
      })
      .sort((a, b) => b.n - a.n || a.comparison.localeCompare(b.comparison)),
  };
}

// ---------------------------------------------------------------------------------------------
// Participation

export interface Participation {
  /** Athletes registered in the session (one device each). */
  registered: number;
  /** With any movement data in the window. */
  withData: number;
  /** Movement data covers at least 90 % of the window. */
  fullCoverage: number;
  /** Median coverage of the window among all registered athletes (0 for no data). */
  medianCoverage: number | null;
  /** Athletes with no or partial data, in roster order. */
  gaps: { key: string; athleteId: string; marker: string; athleteLabel: string; coverage: number }[];
}

export const FULL_COVERAGE = 0.9;

export function participationOf(entries: readonly HistoryEntry[]): Participation {
  const cov = entries.map((e) => e.quality.coverage);
  return {
    registered: entries.length,
    withData: cov.filter((c) => c > 0).length,
    fullCoverage: cov.filter((c) => atLeast(c, FULL_COVERAGE)).length,
    medianCoverage: quantile([...cov].sort((a, b) => a - b), 0.5),
    gaps: entries
      .filter((e) => below(e.quality.coverage, FULL_COVERAGE))
      .map((e) => ({ key: `${e.key}/${e.athleteId}`, athleteId: e.athleteId, marker: e.marker, athleteLabel: e.athleteLabel, coverage: e.quality.coverage }))
      .sort(byMarker),
  };
}

// ---------------------------------------------------------------------------------------------
// Drill intensity

export interface DrillIntensity {
  window: MetricsWindow;
  durationS: number;
  participation: Participation;
  /** Distance and high-speed distance per measured minute, and mean heart rate, for the whole group. */
  rate: GroupSummary;
  hsrRate: GroupSummary;
  hrMean: GroupSummary;
}

/** One row per drill (in session order), the group's per-minute rates and heart rate in that drill. */
export function drillIntensity(entries: readonly HistoryEntry[], windows: readonly MetricsWindow[]): DrillIntensity[] {
  return windows
    .filter((w) => w.kind === "drill")
    .map((w) => {
      const es = entries.filter((e) => e.window.id === w.id);
      const all = { id: "all", label: "Everyone" };
      return {
        window: w,
        durationS: Math.max(0, (Date.parse(w.to) - Date.parse(w.from)) / 1000),
        participation: participationOf(es),
        rate: summarizeGroup(all, es, "distance.rate"),
        hsrRate: summarizeGroup(all, es, "hsr.rate"),
        hrMean: summarizeGroup(all, es, "hr.mean"),
      };
    });
}

// ---------------------------------------------------------------------------------------------
// Across sessions

export interface SessionPoint {
  sessionId: string;
  sessionName: string;
  /** Start of the window, device time. */
  t: string;
  durationS: number;
  /** n = 0 (and every statistic null) when no athlete of this series had a value in the session: never a median of nothing. */
  stat: Stat;
  total: number;
  missing: number;
  /**
   * Caveats for comparing this session's median with the previous session of the same series that has values
   * (`comparedWith`). Empty for a session without values (there is nothing to compare).
   */
  care: ("duration" | "fewer_athletes" | "different_athletes" | "no_interval" | "after_gap")[];
  /** The session this point's caveats compare with: the previous one in the series with at least one value; null for the first, or when n = 0. */
  comparedWith: { sessionId: string; sessionName: string; t: string } | null;
  /** Sessions of this series without any value between `comparedWith` and this one (the comparison skips them; `after_gap` when > 0). */
  skipped: number;
}

export interface SessionSeries {
  comparison: string;
  comparisonLabel: string;
  /** Every session in which an athlete of this series took part, including those where none had a value (n = 0). */
  points: SessionPoint[];
  /** Sessions with at least one value. */
  withValues: number;
}

/** Share of athletes two sessions must have in common (of the larger of the two) before their medians are compared without care. */
export const SAME_ATHLETES_SHARE = 0.75;

/**
 * One metric of one group across sessions: one series per comparison group (never mixed), one
 * point per session, oldest first. Entries: one window per athlete per session, all of the same
 * activity. A session in which no athlete of the series has a value stays in the series as a point with
 * n = 0, its total and missing count, and no statistics (#13); a series whose sessions all lack values is kept too.
 * Caveats compare a session with the previous one that has values: window lengths differ by more than 20 %
 * (totals and rates), fewer than half the athletes, under 75 % of athletes in common (of the larger session),
 * no interval, or sessions without values in between (`after_gap`).
 */
export function acrossSessions(entries: readonly HistoryEntry[], metricId: string): SessionSeries[] {
  const bySeries = new Map<string, { label: string; bySession: Map<string, { e0: HistoryEntry; values: number[]; ids: Set<string>; total: number; missing: number }> }>();
  // Totals and missing are per session and series; an athlete without a value belongs to the series of their device.
  for (const e of entries) {
    const c = teamGroupOf(e, metricId);
    const s = bySeries.get(c) ?? { label: comparisonLabel(e, metricId), bySession: new Map() };
    const p = s.bySession.get(e.sessionId) ?? { e0: e, values: [], ids: new Set<string>(), total: 0, missing: 0 };
    const m = teamValue(e, metricId);
    p.total++;
    if (m && m.value !== null) {
      p.values.push(m.value);
      p.ids.add(e.athleteId);
    } else p.missing++;
    s.bySession.set(e.sessionId, p);
    bySeries.set(c, s);
  }
  const out: SessionSeries[] = [];
  for (const [comparison, s] of bySeries) {
    const raw = [...s.bySession.values()].sort((a, b) => Date.parse(a.e0.window.from) - Date.parse(b.e0.window.from));
    let prev: (typeof raw)[number] | undefined;
    let skipped = 0;
    const points: SessionPoint[] = raw.map((p) => {
      const stat = statOf(p.values);
      const base = { sessionId: p.e0.sessionId, sessionName: p.e0.sessionName, t: p.e0.window.from, durationS: p.e0.durationS, stat, total: p.total, missing: p.missing };
      if (p.values.length === 0) {
        if (prev) skipped++;
        return { ...base, care: [], comparedWith: null, skipped: 0 };
      }
      const care: SessionPoint["care"] = [];
      if (prev) {
        const longer = Math.max(p.e0.durationS, prev.e0.durationS);
        if (DURATION_DEPENDENT.has(metricId) && longer > 0 && Math.abs(p.e0.durationS - prev.e0.durationS) / longer > DURATION_TOLERANCE) care.push("duration");
        if (p.values.length < prev.values.length / 2) care.push("fewer_athletes");
        const kept = [...prev.ids].filter((id) => p.ids.has(id)).length;
        const larger = Math.max(prev.ids.size, p.ids.size);
        if (larger > 0 && kept / larger < SAME_ATHLETES_SHARE) care.push("different_athletes");
        if (skipped > 0) care.push("after_gap");
      }
      if (stat.ci === null) care.push("no_interval");
      const point: SessionPoint = {
        ...base,
        care,
        comparedWith: prev ? { sessionId: prev.e0.sessionId, sessionName: prev.e0.sessionName, t: prev.e0.window.from } : null,
        skipped: prev ? skipped : 0,
      };
      prev = p;
      skipped = 0;
      return point;
    });
    if (points.length) out.push({ comparison, comparisonLabel: s.label, points, withValues: points.filter((p) => p.stat.n > 0).length });
  }
  // Series with values first (most sessions with values), then by sessions, then by key.
  return out.sort((a, b) => b.withValues - a.withValues || b.points.length - a.points.length || a.comparison.localeCompare(b.comparison));
}

/** Per athlete: in how many of the sessions read they took part, and in how many with full coverage. Roster order. */
export function attendance(entries: readonly HistoryEntry[], sessions: number): { athleteId: string; marker: string; athleteLabel: string; positions: string[]; present: number; full: number; sessions: number }[] {
  const by = new Map<string, { athleteId: string; marker: string; athleteLabel: string; positions: Set<string>; present: Set<string>; full: Set<string> }>();
  for (const e of entries) {
    const a = by.get(e.athleteId) ?? { athleteId: e.athleteId, marker: e.marker, athleteLabel: e.athleteLabel, positions: new Set<string>(), present: new Set<string>(), full: new Set<string>() };
    if (e.playingPosition) a.positions.add(e.playingPosition);
    if (e.quality.coverage > 0) a.present.add(e.sessionId);
    if (atLeast(e.quality.coverage, FULL_COVERAGE)) a.full.add(e.sessionId);
    by.set(e.athleteId, a);
  }
  return [...by.values()]
    .map((a) => ({ athleteId: a.athleteId, marker: a.marker, athleteLabel: a.athleteLabel, positions: [...a.positions], present: a.present.size, full: a.full.size, sessions }))
    .sort(byMarker);
}

/** Activities (whole session, or a drill label) present in the entries, most sessions first. */
export function teamActivities(entries: readonly HistoryEntry[]): { id: string; label: string; sessions: number }[] {
  const by = new Map<string, { label: string; sessions: Set<string> }>();
  for (const e of entries) {
    const id = activityOf(e.window);
    const a = by.get(id) ?? { label: e.window.kind === "session" ? "Whole sessions" : `Drill: ${e.window.label ?? "unnamed"}`, sessions: new Set<string>() };
    a.sessions.add(e.sessionId);
    by.set(id, a);
  }
  return [...by.entries()]
    .map(([id, a]) => ({ id, label: a.label, sessions: a.sessions.size }))
    .sort((a, b) => (a.id === "session" ? -1 : b.id === "session" ? 1 : b.sessions - a.sessions || a.label.localeCompare(b.label)));
}
