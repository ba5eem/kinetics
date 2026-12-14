import type { HistoryEntry } from "./athlete";
import { atLeast, below } from "./metrics";
import type { MetricsWindow } from "./session";
import { FULL_COVERAGE, participationOf, quantile } from "./team";

/*
 * P05-M04: explainable coaching observations (docs/observations.md). Each observation comes from one
 * documented, deterministic rule over stored measurements, and carries the measurements it rests on.
 * Rules describe what the data shows. They never suggest a cause, a diagnosis or an injury risk, and
 * they never rank athletes. No machine learning and no generative AI.
 */

export const OBSERVATIONS_VERSION = "p05-m04";

export type RuleId = "data.none" | "data.partial" | "data.low_rate" | "hr.partial" | "sprint.peak_decline" | "group.few_full";

export interface RuleDef {
  id: RuleId;
  version: string;
  /** "data": about the measurements themselves; "performance": about what the athletes did. */
  kind: "data" | "performance";
  title: string;
  /** Which windows the rule looks at. */
  scope: "session" | "drills" | "every";
}

/** Thresholds of the rules. All are assumptions, documented as such in docs/observations.md. */
export const OBS = {
  /** data.partial / group.few_full: full data means at least this share of the window (as P05-M03). */
  fullCoverage: FULL_COVERAGE,
  /** data.low_rate: below this effective rate, short efforts and peaks are poorly resolved (P05-M01 low_rate). */
  lowRateHz: 5,
  /** hr.partial: heart-rate statistics need this share of the window (P05-M01 hrMinCoverage). */
  hrCoverage: 0.9,
  /** sprint.peak_decline: least sprints in one drill. */
  sprintMinReps: 4,
  /** sprint.peak_decline: the later sprints' median peak is at least this much lower, as a share … */
  sprintDropShare: 0.05,
  /** … and at least this much in absolute terms, m/s. */
  sprintDropMps: 0.3,
  /** group.few_full: fewer than this share of registered athletes with full data. */
  groupFullShare: 0.75,
} as const;

export const RULES: RuleDef[] = [
  { id: "data.none", version: "v1", kind: "data", title: "No movement data", scope: "session" },
  { id: "data.partial", version: "v1", kind: "data", title: "Movement data for part of the session", scope: "session" },
  { id: "data.low_rate", version: "v1", kind: "data", title: "Low sampling rate", scope: "session" },
  { id: "hr.partial", version: "v1", kind: "data", title: "Heart rate for part of the session", scope: "session" },
  { id: "sprint.peak_decline", version: "v1", kind: "performance", title: "Peak sprint speed fell across repetitions", scope: "drills" },
  { id: "group.few_full", version: "v1", kind: "data", title: "Group summaries rest on few athletes", scope: "every" },
];
export const ruleOf = (id: RuleId) => RULES.find((r) => r.id === id)!;

/** One measurement an observation rests on. SI units; null = unknown. */
export interface Evidence {
  /** Stable key, e.g. "coverage", "sprint.3.peak". */
  key: string;
  label: string;
  value: number | null;
  /** "fraction", "s", "Hz", "m/s", "count". */
  unit: string;
  /** Device time of the measurement, when it has one (a sprint's start). */
  t?: string;
}

export interface Subject {
  athleteId: string;
  deviceId: string;
  marker: string;
  athleteLabel: string;
}

export interface Observation {
  /** Unique within a response: rule, window, subject. */
  id: string;
  rule: RuleId;
  ruleVersion: string;
  kind: RuleDef["kind"];
  sessionId: string;
  window: { id: string; kind: MetricsWindow["kind"]; label: string | null; from: string; to: string };
  /** The athlete, or null for the whole group in the window. */
  subject: Subject | null;
  evidence: Evidence[];
}

/** For each rule: how many subjects it looked at, how many it fired for, and why others were not looked at. */
export interface RuleCheck {
  rule: RuleId;
  checked: number;
  fired: number;
  notChecked: { reason: NotChecked; count: number }[];
}

export type NotChecked =
  | "no_drills" // sprint.peak_decline needs a drill
  | "no_movement_data"
  | "partial_data" // sprint repetitions could be missing
  | "low_rate" // peak speeds are poorly resolved below 5 Hz
  | "few_sprints" // fewer than sprintMinReps sprints in the drill
  | "no_hr_sensor"
  | "truncated"; // the request read too many samples: the window's later samples were not read (audit #18)

const subjectOf = (e: HistoryEntry): Subject => ({ athleteId: e.athleteId, deviceId: e.deviceId, marker: e.marker, athleteLabel: e.athleteLabel });
const windowOf = (w: MetricsWindow): Observation["window"] => ({ id: w.id, kind: w.kind, label: w.label, from: w.from, to: w.to });
const byMarker = (a: HistoryEntry, b: HistoryEntry) => (Number(a.marker) || Infinity) - (Number(b.marker) || Infinity) || a.marker.localeCompare(b.marker);

class Checks {
  private m = new Map<RuleId, { checked: number; fired: number; not: Map<NotChecked, number> }>();
  constructor() {
    for (const r of RULES) this.m.set(r.id, { checked: 0, fired: 0, not: new Map() });
  }
  checked(r: RuleId, fired: boolean) {
    const c = this.m.get(r)!;
    c.checked++;
    if (fired) c.fired++;
  }
  skip(r: RuleId, why: NotChecked) {
    const c = this.m.get(r)!;
    c.not.set(why, (c.not.get(why) ?? 0) + 1);
  }
  list(): RuleCheck[] {
    return RULES.map((r) => {
      const c = this.m.get(r.id)!;
      return { rule: r.id, checked: c.checked, fired: c.fired, notChecked: [...c.not.entries()].map(([reason, count]) => ({ reason, count })) };
    });
  }
}

/** The median peak speeds of the earlier and the later half of a drill's sprints (the middle one of an odd number is left out). */
export function sprintHalves(peaks: readonly number[]): { earlier: number; later: number } | null {
  const n = peaks.length;
  if (n < 2) return null;
  const half = Math.floor(n / 2);
  const sorted = (xs: number[]) => xs.sort((a, b) => a - b);
  return { earlier: quantile(sorted(peaks.slice(0, half)), 0.5)!, later: quantile(sorted(peaks.slice(n - half)), 0.5)! };
}

/** What the entries were computed from. */
export interface ObserveOptions {
  /**
   * When the samples read were cut at a sample limit: the device time before which every stored sample
   * was read (a time-ordered prefix). A window ending at or after it is incomplete, and no rule looks at
   * it: missing samples there are a computation limit, not missing device readings or a slower athlete.
   * Null or absent: everything was read.
   */
  completeBefore?: string | null;
}

/** True when a window lies (entirely) before the cut, i.e. its samples were all read. */
export function windowComplete(w: MetricsWindow, completeBefore: string | null | undefined): boolean {
  return completeBefore === null || completeBefore === undefined || Date.parse(w.to) < Date.parse(completeBefore);
}

/**
 * Every observation for one session, from its window entries (every device × every window, as
 * GET /v1/sessions/:id/team returns them). Order: rule order, then window order, then roster order.
 */
export function observe(entries: readonly HistoryEntry[], windows: readonly MetricsWindow[], opts: ObserveOptions = {}): { observations: Observation[]; checks: RuleCheck[] } {
  const out: Observation[] = [];
  const checks = new Checks();
  const cut = (w: MetricsWindow) => !windowComplete(w, opts.completeBefore);
  const whole = windows.find((w) => w.kind === "session");
  // Entries grouped by window once (audit #21), each group in roster order.
  const byWindow = new Map<string, HistoryEntry[]>();
  for (const e of entries) {
    const g = byWindow.get(e.window.id);
    if (g) g.push(e);
    else byWindow.set(e.window.id, [e]);
  }
  for (const g of byWindow.values()) g.sort(byMarker);
  const inWindow = (w: MetricsWindow): readonly HistoryEntry[] => byWindow.get(w.id) ?? [];
  const push = (rule: RuleId, w: MetricsWindow, e: HistoryEntry | null, evidence: Evidence[]) => {
    const r = ruleOf(rule);
    out.push({ id: `${rule}/${w.id}/${e ? e.deviceId : "group"}`, rule, ruleVersion: r.version, kind: r.kind, sessionId: e?.sessionId ?? entries[0]?.sessionId ?? "", window: windowOf(w), subject: e ? subjectOf(e) : null, evidence });
  };

  // Data rules: on the whole session.
  if (whole && cut(whole)) {
    // The session's later samples were not read: coverage, rate and heart-rate shares would describe the cut, not the devices.
    const n = inWindow(whole).length;
    for (let i = 0; i < n; i++) for (const r of ["data.none", "data.partial", "data.low_rate", "hr.partial"] as const) checks.skip(r, "truncated");
  } else if (whole) {
    for (const e of inWindow(whole)) {
      const q = e.quality;
      const cov: Evidence = { key: "coverage", label: "Share of the session with movement data", value: q.coverage, unit: "fraction" };
      const len: Evidence = { key: "duration", label: "Session length", value: e.durationS, unit: "s" };

      // Heart-rate summaries as the metrics give them (#20): an observation never contradicts them or promises
      // a flag they do not carry.
      const hrSummaries = ["hr.mean", "hr.max"].map((id) => e.metrics.find((m) => m.id === id)).filter((m) => m !== undefined && m.value !== null);
      const hrAvailable: Evidence = { key: "hrSummaries", label: "Heart-rate mean or maximum available", value: q.hrCoverage === null ? null : hrSummaries.length > 0 ? 1 : 0, unit: "boolean" };

      checks.checked("data.none", q.coverage === 0);
      if (q.coverage === 0)
        push("data.none", whole, e, [cov, len, { key: "movementSamples", label: "Samples with a position or speed", value: q.movementSamples, unit: "count" }, hrAvailable]);

      if (q.coverage === 0) checks.skip("data.partial", "no_movement_data");
      else {
        const fired = below(q.coverage, OBS.fullCoverage);
        checks.checked("data.partial", fired);
        if (fired)
          push("data.partial", whole, e, [
            cov,
            len,
            { key: "gaps", label: "Breaks in the data", value: q.gaps, unit: "count" },
            { key: "longestGap", label: "Longest break", value: q.longestGapS, unit: "s" },
          ]);
      }

      if (q.effectiveHz === null) checks.skip("data.low_rate", "no_movement_data");
      else {
        const fired = below(q.effectiveHz, OBS.lowRateHz);
        checks.checked("data.low_rate", fired);
        if (fired)
          push("data.low_rate", whole, e, [
            { key: "effectiveHz", label: "Usable samples per second", value: q.effectiveHz, unit: "Hz" },
            { key: "speedFromDevice", label: "Speed measured by the device", value: q.speedSource === "device" ? 1 : q.speedSource === "position" ? 0 : null, unit: "boolean" },
          ]);
      }

      if (q.hrCoverage === null) checks.skip("hr.partial", "no_hr_sensor");
      else {
        const fired = below(q.hrCoverage, OBS.hrCoverage);
        checks.checked("hr.partial", fired);
        if (fired)
          push("hr.partial", whole, e, [
            { key: "hrCoverage", label: "Share of the session with heart rate", value: q.hrCoverage, unit: "fraction" },
            len,
            hrAvailable,
            { key: "hrFlaggedPartial", label: "Heart-rate summaries flagged PARTIAL", value: hrSummaries.some((m) => m!.flags.includes("partial_coverage")) ? 1 : 0, unit: "boolean" },
          ]);
      }
    }
  }

  // Sprint peaks across repetitions: within one drill.
  const drills = windows.filter((w) => w.kind === "drill");
  if (drills.length === 0) for (const e of whole ? inWindow(whole) : []) checks.skip("sprint.peak_decline", "no_drills");
  for (const w of drills) {
    for (const e of inWindow(w)) {
      const q = e.quality;
      if (cut(w)) checks.skip("sprint.peak_decline", "truncated");
      else if (q.coverage === 0) checks.skip("sprint.peak_decline", "no_movement_data");
      else if (below(q.coverage, OBS.fullCoverage)) checks.skip("sprint.peak_decline", "partial_data");
      else if (q.effectiveHz === null || below(q.effectiveHz, OBS.lowRateHz)) checks.skip("sprint.peak_decline", "low_rate");
      else if (e.sprints.length < OBS.sprintMinReps) checks.skip("sprint.peak_decline", "few_sprints");
      else {
        const peaks = e.sprints.map((s) => s.peakSpeed);
        const h = sprintHalves(peaks)!;
        const drop = h.earlier - h.later;
        // Inclusive thresholds, compared with a floating-point tolerance (an exact 5 % or 0.3 m/s drop fires).
        const fired = atLeast(drop, OBS.sprintDropMps) && atLeast(drop, OBS.sprintDropShare * h.earlier);
        checks.checked("sprint.peak_decline", fired);
        if (fired)
          push("sprint.peak_decline", w, e, [
            { key: "earlier", label: "Median peak, earlier sprints", value: h.earlier, unit: "m/s" },
            { key: "later", label: "Median peak, later sprints", value: h.later, unit: "m/s" },
            { key: "drop", label: "Difference", value: drop, unit: "m/s" },
            { key: "dropShare", label: "Difference, share of earlier", value: drop / h.earlier, unit: "fraction" },
            { key: "reps", label: "Sprints in the drill", value: peaks.length, unit: "count" },
            ...e.sprints.map((s, i) => ({ key: `sprint.${i + 1}.peak`, label: `Sprint ${i + 1} peak`, value: s.peakSpeed, unit: "m/s", t: s.start })),
          ]);
      }
    }
  }

  // Group summaries: in every window.
  for (const w of windows) {
    const es = inWindow(w);
    if (es.length === 0) continue;
    if (cut(w)) {
      checks.skip("group.few_full", "truncated");
      continue;
    }
    const p = participationOf(es);
    const fired = p.fullCoverage < OBS.groupFullShare * p.registered;
    checks.checked("group.few_full", fired);
    if (fired)
      push("group.few_full", w, null, [
        { key: "registered", label: "Athletes registered", value: p.registered, unit: "count" },
        { key: "full", label: "Athletes with data for at least 90 % of the window", value: p.fullCoverage, unit: "count" },
        { key: "withData", label: "Athletes with any movement data", value: p.withData, unit: "count" },
      ]);
  }

  const order = new Map(RULES.map((r, i) => [r.id, i]));
  const wOrder = new Map(windows.map((w, i) => [w.id, i]));
  const stable = out.map((o, i) => ({ o, i }));
  stable.sort((a, b) => order.get(a.o.rule)! - order.get(b.o.rule)! || wOrder.get(a.o.window.id)! - wOrder.get(b.o.window.id)! || a.i - b.i);
  return { observations: stable.map((x) => x.o), checks: checks.list() };
}
