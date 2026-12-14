import { metresToYards, mpsToMph } from "@kinetics/field";
import { MEDIAN_CI_MIN_N, type GroupSummary, type NullReason, type SessionPoint, type Split, type Stat } from "@kinetics/metrics";
import { DASH } from "./format";
import { REASON_TEXT, fmtDuration } from "./metrics-view";

/* P05-M03: display of team analytics. Values arrive in SI; conversion happens here only. */

export const TEAM_METRIC_TEXT: Record<string, { label: string; unit: string; tip: string }> = {
  distance: { label: "Distance", unit: "yd", tip: "Total distance moving at 0.5 m/s or faster" },
  "distance.rate": { label: "Distance per minute", unit: "yd/min", tip: "Distance per minute of measured time: a running-intensity measure that falls as windows get longer" },
  "distance.hsr": { label: "High-speed distance", unit: "yd", tip: "Distance at or above the high-speed threshold" },
  "hsr.rate": { label: "High-speed distance per minute", unit: "yd/min", tip: "High-speed distance per minute of measured time" },
  "speed.max": { label: "Max speed", unit: "mph", tip: "Highest speed held for 1 s" },
  "sprint.count": { label: "Sprints", unit: "n", tip: "Efforts above the sprint threshold for at least 1 s" },
  "accel.count": { label: "Accelerations", unit: "n", tip: "Accelerations above 2.5 m/s² for 0.5 s; needs about 10 Hz device speed" },
  "hr.mean": { label: "HR mean", unit: "bpm", tip: "Time-weighted mean heart rate" },
  "hr.max": { label: "HR max", unit: "bpm", tip: "Highest heart rate in the window" },
};

export const teamLabel = (id: string) => TEAM_METRIC_TEXT[id]?.label ?? id;
export const teamUnit = (id: string) => TEAM_METRIC_TEXT[id]?.unit ?? "";

/** An SI value in display units: m → yd, m/min → yd/min, m/s → mph, s → m:ss, counts and bpm as they are. */
export function fmtTeam(value: number | null, siUnit: string): string {
  if (value === null || !Number.isFinite(value)) return DASH;
  switch (siUnit) {
    case "m":
      return Math.round(metresToYards(value)).toLocaleString("en-US");
    case "m/min":
      return Math.round(metresToYards(value)).toLocaleString("en-US");
    case "m/s":
      return mpsToMph(value).toFixed(1);
    case "s":
      return fmtDuration(value);
    case "count":
      return Number.isInteger(value) ? String(value) : value.toFixed(1);
    default:
      return String(Math.round(value));
  }
}

/** SI → the number shown on chart axes. */
export function toDisplay(value: number, siUnit: string): number {
  if (siUnit === "m" || siUnit === "m/min") return metresToYards(value);
  if (siUnit === "m/s") return mpsToMph(value);
  return value;
}

/** "median 1,204 (IQR 1,050–1,330)". */
export function fmtMedianIqr(s: Stat, siUnit: string): string {
  if (s.median === null) return DASH;
  return s.n >= 4 ? `${fmtTeam(s.median, siUnit)} (IQR ${fmtTeam(s.q1, siUnit)}–${fmtTeam(s.q3, siUnit)})` : fmtTeam(s.median, siUnit);
}

/** "1,100–1,300 (96.9 %)" or why there is none. */
export function fmtCi(s: Stat, siUnit: string): string {
  if (s.n === 0) return DASH;
  if (!s.ci) return `n < ${MEDIAN_CI_MIN_N}: too few for an interval`;
  return `${fmtTeam(s.ci.low, siUnit)}–${fmtTeam(s.ci.high, siUnit)} (${(s.ci.coverage * 100).toFixed(1)} %)`;
}

export const fmtRange = (s: Stat, siUnit: string) => (s.n === 0 ? DASH : s.n === 1 ? fmtTeam(s.min, siUnit) : `${fmtTeam(s.min, siUnit)}–${fmtTeam(s.max, siUnit)}`);

const MISSING_TEXT: Record<NullReason | "not_reported", string> = {
  ...Object.fromEntries(Object.entries(REASON_TEXT).map(([k, v]) => [k, v.replace(/\.$/, "")])),
  window_too_short: "Too little measured data in this window",
  not_reported: "Not computed for this athlete",
} as Record<NullReason | "not_reported", string>;

/** "2 missing: no usable position or speed (1) · no heart-rate readings (1)". */
export function fmtMissing(g: Pick<GroupSummary, "missing">): string {
  const n = g.missing.reduce((s, m) => s + m.count, 0);
  if (n === 0) return "none";
  return `${n}: ${g.missing.map((m) => `${MISSING_TEXT[m.reason].replace(/^./, (c) => c.toLowerCase())} (${m.count})`).join(" · ")}`;
}

export const CARE_TEXT: Record<SessionPoint["care"][number], string> = {
  duration: "window length differs by more than 20 % from the previous session",
  fewer_athletes: "fewer than half as many athletes as the previous session",
  different_athletes: "under 75 % of the athletes in common with the previous session",
  no_interval: `fewer than ${MEDIAN_CI_MIN_N} athletes: no interval for the median`,
  after_gap: "compared with an earlier session: sessions without values lie in between",
};

/** "2 of 3 (1 missing)"; "0 of 3 (3 missing): no values" for a session where nobody has a value. */
export function trendAthletesText(pt: Pick<SessionPoint, "stat" | "total" | "missing">): string {
  return `${pt.stat.n} of ${pt.total}${pt.missing ? ` (${pt.missing} missing)` : ""}${pt.stat.n === 0 ? ": no values" : ""}`;
}

/**
 * What a session's caveats are measured against, in words: which session it is compared with and how many
 * sessions without values the comparison skips. Null for the first session with values; for a session with
 * no values, says that nothing is compared.
 */
export function trendBaselineText(pt: Pick<SessionPoint, "stat" | "comparedWith" | "skipped">, fmtDate: (iso: string) => string): string | null {
  if (pt.stat.n === 0) return "No athlete has a value in this session: no median, and nothing to compare";
  if (!pt.comparedWith) return null;
  const skipped = pt.skipped ? ` (${pt.skipped} session${pt.skipped === 1 ? "" : "s"} without values skipped)` : "";
  return `Compared with ${fmtDate(pt.comparedWith.t)} · ${pt.comparedWith.sessionName}${skipped}`;
}

/** "3 of 7 partial coverage · 7 of 7 low rate". */
export function fmtFlagCounts(s: Pick<Split, "flags" | "n">, flagText: Record<string, { short: string }>): string {
  const parts = Object.entries(s.flags).map(([f, c]) => `${flagText[f]?.short ?? f} ${c} of ${s.n}`);
  return parts.length ? parts.join(" · ") : "";
}

export const teamReportPath = (sessionId: string) => `/sessions/${sessionId}/team`;
