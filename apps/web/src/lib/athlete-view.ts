import { metresToYards, mpsToMph } from "@kinetics/field";
import { activityOf, groupOf, type CompareReason, type HistoryEntry, type MetricValue, type Verdict } from "@kinetics/metrics";
import { DASH } from "./format";
import { fmtDuration } from "./metrics-view";

/* P05-M02: display helpers for one athlete's history. Values arrive in SI; conversion happens here only. */

export const COMPARE_TEXT: Record<CompareReason, string> = {
  data_kind: "one is synthetic and the other measured",
  sensor: "different kinds of device (position source, sampling rate or speed measurement)",
  hr_source: "heart rate from different sources",
  hr_max: "different maximum heart rates were set",
  unknown: "a value is unknown",
  whole_session: "whole sessions can contain different drills",
  different_activity: "different drills or activities",
  duration: "the windows differ in length by more than 20 %",
  coverage: "less than 90 % of a window has data",
  low_rate: "fewer than 5 samples a second",
  mixed_speed_source: "a window mixed device-measured speed with speed from positions",
};

export const VERDICT_TEXT: Record<Verdict, string> = {
  comparable: "Comparable",
  caution: "Compare with care",
  not_comparable: "Not comparable",
};

const BLOCKING: ReadonlySet<CompareReason> = new Set(["data_kind", "sensor", "hr_source", "hr_max", "unknown"]);

/** The verdict in words. When the values cannot be compared, only the reasons that block it are given. */
export function verdictText(v: Verdict, reasons: readonly CompareReason[]): string {
  const shown = v === "not_comparable" ? reasons.filter((r) => BLOCKING.has(r)) : reasons;
  return shown.length === 0 ? VERDICT_TEXT[v] : `${VERDICT_TEXT[v]}: ${shown.map((r) => COMPARE_TEXT[r]).join("; ")}`;
}

/** Metrics offered for trends and comparisons, in display order. */
export const ANALYSIS_METRICS: { id: string; label: string; unit: string }[] = [
  { id: "distance", label: "Distance", unit: "yd" },
  { id: "time.moving", label: "Moving time", unit: "min:s" },
  { id: "speed.max", label: "Max speed", unit: "mph" },
  { id: "speed.avg.moving", label: "Avg moving speed", unit: "mph" },
  { id: "distance.hsr", label: "High-speed distance", unit: "yd" },
  { id: "sprint.count", label: "Sprints", unit: "n" },
  { id: "sprint.distance", label: "Sprint distance", unit: "yd" },
  { id: "accel.count", label: "Accelerations", unit: "n" },
  { id: "decel.count", label: "Decelerations", unit: "n" },
  { id: "hr.mean", label: "HR mean", unit: "bpm" },
  { id: "hr.max", label: "HR max", unit: "bpm" },
  { id: "load.edwards", label: "HR load", unit: "AU" },
  { id: "hr.recovery", label: "HR recovery", unit: "bpm / 60 s" },
];
export const labelOf = (id: string) => ANALYSIS_METRICS.find((m) => m.id === id)?.label ?? id;
export const unitOf = (id: string) => ANALYSIS_METRICS.find((m) => m.id === id)?.unit ?? "";

/** A raw SI value in display units (yd, mph, m:ss, bpm, counts). */
export function fmtValue(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return DASH;
  switch (unit) {
    case "m":
      return Math.round(metresToYards(value)).toLocaleString("en-US");
    case "m/s":
      return mpsToMph(value).toFixed(1);
    case "s":
      return fmtDuration(value);
    default:
      return String(Math.round(value * 10) / 10);
  }
}

/** The display unit for an SI unit. */
export const displayUnit = (unit: string) => ({ m: "yd", "m/s": "mph", s: "min:s", count: "", AU: "AU", bpm: "bpm" })[unit] ?? unit;

/** A signed difference with a glyph, never colour alone: "▲ 12", "▼ 0.4", "= 0". */
export function fmtDifference(diff: number | null, unit: string): string {
  if (diff === null || !Number.isFinite(diff)) return DASH;
  const shown = unit === "s" ? fmtDuration(Math.abs(diff)) : fmtValue(Math.abs(diff), unit);
  if (shown === "0" || shown === "0.0" || shown === "0:00") return `= ${shown}`;
  return `${diff > 0 ? "▲" : "▼"} ${shown}`;
}

/** Direction of a difference as displayed: a value that rounds to zero is "same", so its colour matches its "=" glyph. */
export function differenceDirection(diff: number | null, unit: string): "up" | "down" | "same" | null {
  const t = fmtDifference(diff, unit);
  return t.startsWith("▲") ? "up" : t.startsWith("▼") ? "down" : t.startsWith("=") ? "same" : null;
}

export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
export const fmtShortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
export const fmtClockTime = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
export const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export const metricOf = (e: HistoryEntry, id: string): MetricValue | undefined => e.metrics.find((m) => m.id === id);

/** A window's name: "Whole session" or "Drill: Gassers". */
export const windowName = (e: Pick<HistoryEntry, "window">) => (e.window.kind === "session" ? "Whole session" : `Drill: ${e.window.label ?? "unnamed"}`);

export interface Option {
  value: string;
  label: string;
  count: number;
}

/**
 * Device classes in the history (movement comparison groups), most used first. `count` is whole
 * sessions in the class; a class seen only in drills (a drill whose speed source differed from its
 * session's) is listed too, with count 0, so its drills can be reached.
 */
export function groupOptions(entries: readonly HistoryEntry[]): Option[] {
  const m = new Map<string, Option>();
  for (const e of entries) {
    const o = m.get(e.sensor.key) ?? { value: e.sensor.key, label: e.sensor.label, count: 0 };
    if (e.window.kind === "session") o.count++;
    m.set(e.sensor.key, o);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Whole sessions, then each drill label seen with this device class. */
export function activityOptions(entries: readonly HistoryEntry[], group: string): Option[] {
  const m = new Map<string, Option>();
  m.set("session", { value: "session", label: "Whole sessions", count: 0 });
  for (const e of entries) {
    if (e.sensor.key !== group) continue;
    const a = activityOf(e.window);
    const o = m.get(a) ?? { value: a, label: `Drill: ${e.window.label?.trim() || "unnamed"}`, count: 0 };
    o.count++;
    m.set(a, o);
  }
  return [...m.values()].sort((a, b) => (a.value === "session" ? -1 : b.value === "session" ? 1 : a.label.localeCompare(b.label)));
}

/**
 * The comparison group to use for metric `id` given the chosen device class and activity: the device
 * class for movement metrics; for heart-rate metrics, the heart-rate group of the newest window in that
 * class and activity (heart rate does not depend on the position device).
 */
export function groupFor(entries: readonly HistoryEntry[], id: string, group: string, activity: string): string | null {
  const scoped = entries.filter((e) => e.sensor.key === group && activityOf(e.window) === activity);
  if (scoped.length === 0) return null;
  const newest = [...scoped].sort((a, b) => Date.parse(b.window.from) - Date.parse(a.window.from))[0]!;
  return groupOf(newest, id);
}

export type SprintSort = "date" | "peak" | "distance" | "duration";
export interface SprintRow {
  key: string;
  sessionId: string;
  sessionName: string;
  start: string;
  peakSpeed: number;
  distanceM: number;
  durationS: number;
}

/** Every sprint in whole sessions of one device class, sorted; ties by date. */
export function sprintRows(entries: readonly HistoryEntry[], group: string, sort: SprintSort): SprintRow[] {
  const rows: SprintRow[] = entries
    .filter((e) => e.window.kind === "session" && e.sensor.key === group)
    .flatMap((e) => e.sprints.map((s) => ({ key: `${e.key}@${s.start}`, sessionId: e.sessionId, sessionName: e.sessionName, start: s.start, peakSpeed: s.peakSpeed, distanceM: s.distanceM, durationS: s.durationS })));
  const byDate = (a: SprintRow, b: SprintRow) => Date.parse(b.start) - Date.parse(a.start);
  const key: Record<SprintSort, (r: SprintRow) => number> = { date: () => 0, peak: (r) => r.peakSpeed, distance: (r) => r.distanceM, duration: (r) => r.durationS };
  return rows.sort((a, b) => key[sort](b) - key[sort](a) || byDate(a, b));
}

/** Stored per athlete in this browser only (P05-M02); never sent anywhere but the history request. */
export const athleteHrMaxKey = (athleteId: string) => `kinetics.athleteHrMax.${athleteId}`;

export function parseBpm(text: string | null): number | null {
  if (text === null || text.trim() === "") return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 100 && n <= 240 ? n : null;
}

/**
 * The session whose timeline to show (#19). A selection (a click, or a link's `session`/`window`) names its session
 * explicitly, so a link to a session outside the history page (older than the session limit, or left out by the
 * sample budget) still opens that session's timeline; the timeline endpoint checks that the athlete was in it.
 * Without a selection: the newest session in view. `inHistory` is false when the selected session is not among
 * the loaded entries.
 */
export function timelineTarget(selected: string | null, entries: readonly Pick<HistoryEntry, "key" | "sessionId">[], newest: string | null): { sessionId: string | null; inHistory: boolean } {
  if (selected === null) return { sessionId: newest, inHistory: true };
  const hit = entries.find((e) => e.key === selected);
  if (hit) return { sessionId: hit.sessionId, inHistory: true };
  const slash = selected.indexOf("/");
  const sessionId = slash < 0 ? selected : selected.slice(0, slash);
  return { sessionId: sessionId === "" ? null : sessionId, inHistory: false };
}

/**
 * Whether the timeline section is drawn (#19). With history in view (a sensor group), always; without one (the
 * loaded history page has no entries, e.g. every session was left out), only for a linked session outside the
 * history, so that link still opens its timeline or says it is not available.
 */
export function timelineShown(group: string | null, target: { sessionId: string | null; inHistory: boolean }): boolean {
  return group !== null || (!target.inHistory && target.sessionId !== null);
}
