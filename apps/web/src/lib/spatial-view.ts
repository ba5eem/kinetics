import { YARD_M, mpsToMph } from "@kinetics/field";
import {
  GRID_YARDS,
  gridLimit,
  type GridYards,
  type GroupSpacing,
  type SpacingStep,
  type SpacingWithheld,
  type SpatialAthleteRow,
  type SpatialMeasure,
  type SpatialParams,
  type SpatialWindow,
} from "@kinetics/metrics";

import { fmtElapsed } from "./replay";

/*
 * P06-M02: display helpers for the spatial view (docs/spatial.md, docs/design/spatial.md).
 * Values arrive in SI units; yards, square yards and mph are made only here.
 */

export type SpatialMode = "heatmap" | "regions" | "routes";
export const SPATIAL_MODES: SpatialMode[] = ["heatmap", "regions", "routes"];
export const MEASURES: SpatialMeasure[] = ["time", "distance", "hsr"];
/** Most athletes whose routes are drawn at once (each with its own line pattern and label). */
export const MAX_ROUTES = 4;
/** Line patterns of routes, in order (never colour alone). */
export const ROUTE_DASHES = ["", "2.4 1.2", "0.6 0.9", "2.4 0.9 0.6 0.9"];
export const ROUTE_PATTERN_NAMES = ["solid", "dashed", "dotted", "dash-dot"];

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface SpatialQuery {
  window: string;
  /** A time range (device time, epoch ms), from the replay. Overrides `window`. */
  start: number | null;
  end: number | null;
  /** null = Everyone, or a literal team label (including "all", audit #46). */
  group: string | null;
  mode: SpatialMode;
  measure: SpatialMeasure;
  /** Requested grid; the view uses the finest the accuracy allows when this is finer. */
  grid: GridYards | null;
  routes: string[];
}

export const DEFAULT_QUERY: SpatialQuery = { window: "session", start: null, end: null, group: null, mode: "heatmap", measure: "time", grid: null, routes: [] };

/** Value for the <select> group control: "" for Everyone, "team:<name>" for a team label (audit #46). */
export const groupOptionValue = (group: string | null): string => (group === null ? "" : `team:${group}`);
export const parseGroupOptionValue = (value: string): string | null => (value.startsWith("team:") ? value.slice(5) : null);

export function parseSpatialQuery(search: string): SpatialQuery {
  const q = new URLSearchParams(search);
  const num = (k: string) => (q.get(k) ? Number(q.get(k)) : NaN);
  const start = num("start");
  const end = num("end");
  const range = Number.isFinite(start) && Number.isFinite(end) && end - start >= 1000;
  const w = q.get("window") ?? "session";
  const mode = q.get("mode") as SpatialMode;
  const measure = q.get("measure") as SpatialMeasure;
  const grid = Number(q.get("grid")) as GridYards;
  const rawGroup = q.get("group");
  let group: string | null = null;
  if (rawGroup !== null) {
    if (rawGroup.startsWith("team:")) {
      const team = rawGroup.slice(5);
      if (team.length > 0 && team.length <= 40) group = team;
    } else if (rawGroup !== "" && rawGroup !== "all" && rawGroup.length <= 40) {
      // Backwards compatibility for ordinary saved links like ?group=Offense.
      group = rawGroup;
    }
  }
  return {
    window: ID.test(w) ? w : "session",
    start: range ? start : null,
    end: range ? end : null,
    group,
    mode: SPATIAL_MODES.includes(mode) ? mode : "heatmap",
    measure: MEASURES.includes(measure) ? measure : "time",
    grid: (GRID_YARDS as readonly number[]).includes(grid) ? grid : null,
    // Replay links name the athletes to focus on ("focus"); this view draws their routes.
    routes: [...new Set((q.get("routes") ?? q.get("focus") ?? "").split(",").filter((id) => ID.test(id)))].slice(0, MAX_ROUTES),
  };
}

export function spatialQuery(s: SpatialQuery, theme: string): string {
  const q = new URLSearchParams();
  if (s.start !== null && s.end !== null) {
    q.set("start", String(Math.round(s.start)));
    q.set("end", String(Math.round(s.end)));
  } else if (s.window !== "session") q.set("window", s.window);
  if (s.group !== null) q.set("group", `team:${s.group}`);
  if (s.mode !== "heatmap") q.set("mode", s.mode);
  if (s.measure !== "time") q.set("measure", s.measure);
  if (s.grid !== null) q.set("grid", String(s.grid));
  if (s.routes.length) q.set("routes", s.routes.join(","));
  q.set("theme", theme);
  return q.toString();
}

/** Link query from the replay: its time range (device time) and compared athletes. */
export function spatialLinkQuery(range: { start: number; end: number } | null, athletes: string[], theme: string): string {
  return spatialQuery({ ...DEFAULT_QUERY, start: range?.start ?? null, end: range?.end ?? null, routes: athletes.slice(0, MAX_ROUTES), mode: athletes.length ? "routes" : "heatmap" }, theme);
}

/** The replay of the same window, with the drawn routes' athletes isolated and charted. */
export function replayLinkOf(sessionId: string, w: SpatialWindow, routes: string[], theme: string): string {
  const q = new URLSearchParams();
  if (w.kind === "drill") q.set("drill", w.id);
  if (w.kind === "range") {
    q.set("start", String(Date.parse(w.from)));
    q.set("end", String(Date.parse(w.to)));
  }
  // The replay charts at most three athletes.
  if (routes.length) q.set("focus", routes.slice(0, 3).join(","));
  q.set("theme", theme);
  return `/sessions/${sessionId}/replay?${q.toString()}`;
}

export const windowText = (w: SpatialWindow) => (w.kind === "session" ? "Whole session" : w.kind === "drill" ? `Drill: ${w.label ?? "unnamed"}` : "Time range from the replay");

// ---------------------------------------------------------------------------------------------
// Units and text

export const yd = (m: number) => m / YARD_M;
export const fmtYd = (m: number | null, digits = 0) => (m === null ? "—" : `${yd(m).toFixed(digits)} yd`);
export const fmtSqYd = (m2: number) => `${Math.round(m2 / (YARD_M * YARD_M)).toLocaleString("en-US")} sq yd`;
export const fmtAcc = (m: number | null) => (m === null ? "not reported" : `${m < 10 ? m.toFixed(1) : Math.round(m)} m`);

/**
 * An accuracy next to the cutoff it is judged against, with enough decimals that the two read differently
 * when they differ (4.573 m against 4.572 m, 5.004 m against 5 m), and as equal when they are equal (#37).
 */
export function fmtAccAgainst(m: number | null, cutoffM: number): string {
  if (m === null) return "not reported";
  if (m === cutoffM || Math.abs(m - cutoffM) <= 1e-9 * Math.max(1, cutoffM)) return fmtAcc(m);
  for (let d = 1; d <= 4; d++) {
    const a = m.toFixed(d);
    if (a !== cutoffM.toFixed(d) && Number(a) !== Number(cutoffM.toFixed(d))) return `${Number(a)} m`;
  }
  return `${m.toFixed(4)} m`;
}

export function fmtSeconds(s: number): string {
  const total = Math.round(s);
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60);
  return `${m}:${String(total - m * 60).padStart(2, "0")}`;
}

export const MEASURE_TEXT: Record<SpatialMeasure, { label: string; short: string; unit: string; tip: string }> = {
  time: { label: "Time", short: "time", unit: "min:s", tip: "Time: where the athletes spent their time" },
  distance: { label: "Distance", short: "distance", unit: "yd", tip: "Distance: where the athletes covered ground (from device speed, so standing still adds none)" },
  hsr: { label: "High-speed distance", short: "high-speed distance", unit: "yd", tip: "High-speed distance: where the athletes covered ground at or above the high-speed threshold" },
};

/** A measure's value for display: time as min:s, distances in yards. */
export const fmtMeasure = (measure: SpatialMeasure, v: number) => (measure === "time" ? fmtSeconds(v) : `${Math.round(yd(v)).toLocaleString("en-US")} yd`);

export const fmtShare = (v: number, total: number) => (total <= 0 ? "—" : v > 0 && (v / total) * 100 < 0.5 ? "<1%" : `${Math.round((v / total) * 100)}%`);

/** A position along the field as a coach reads it: "left 25", "50", "right 30", "left end zone". From the left goal line. */
export function yardLineText(x: number): string {
  const y = yd(x) - 10;
  if (y < 0) return "left end zone";
  if (y > 100) return "right end zone";
  const r = Math.round(y);
  if (r === 0) return "left goal line";
  if (r === 100) return "right goal line";
  return r === 50 ? "50" : r < 50 ? `left ${r}` : `right ${100 - r}`;
}

/** A position across the field: yards from the far sideline (y = 0 at the top of the drawn field). */
export const acrossText = (y: number) => `${Math.round(yd(y))} yd from far sideline`;

export function rangeAlongText(r: [number, number] | null): string {
  if (!r) return "—";
  const a = yardLineText(r[0]);
  const b = yardLineText(r[1]);
  return a === b ? a : `${a} to ${b}`;
}

export const WITHHELD_TEXT: Record<SpacingWithheld, string> = {
  too_few_athletes: "Spacing needs at least 3 athletes with positions in this window.",
  accuracy_too_low:
    "Spacing is not shown: at least one athlete's typical reported accuracy is worse than {limit}, so distances between athletes could be off by more than {double}. Choose a group measured with more accurate devices.",
  accuracy_unknown: "Spacing is not shown: at least one athlete's device did not report its accuracy, so the possible error of distances between athletes is unknown.",
};

export const withheldText = (w: SpacingWithheld, p: SpatialParams, worstHAccM: number | null = null) =>
  WITHHELD_TEXT[w].replace("{limit}", `${p.spacingMaxAccuracyM} m`).replace("{double}", `${2 * p.spacingMaxAccuracyM} m (${Math.round(yd(2 * p.spacingMaxAccuracyM))} yd)`) +
  (w === "accuracy_too_low" && worstHAccM !== null ? ` The worst here is ${fmtAccAgainst(worstHAccM, p.spacingMaxAccuracyM)}.` : "");

/**
 * Who "nearest" is among, in the words of every spacing label (#40): teammates only when the group is one
 * known team; otherwise athletes (Everyone with two teams, or unassigned athletes).
 */
export function nearestText(nearestOf: GroupSpacing["nearestOf"]): { label: string; short: string; tip: string } {
  return nearestOf === "teammate"
    ? { label: "Nearest teammate", short: "nearest teammate", tip: "each athlete's distance to the nearest teammate (everyone shown is on one team); the middle value" }
    : {
        label: "Nearest athlete",
        short: "nearest athlete",
        tip: "each athlete's distance to the nearest other athlete shown, whatever their team (the group mixes teams or includes athletes without one); the middle value",
      };
}

/** Options for the grid control: finer grids than the accuracy allows say why. */
export function gridOptions(athletes: readonly SpatialAthleteRow[]): { id: `${GridYards}`; label: string; unavailable: string | null; tip: string }[] {
  const lim = gridLimit(athletes);
  return GRID_YARDS.map((g) => ({
    id: `${g}`,
    label: `${g} yd`,
    unavailable:
      g >= lim.finest
        ? null
        : lim.unknown > 0 && g === 5
          ? `${lim.unknown} athlete${lim.unknown === 1 ? "" : "s"} without reported accuracy`
          : `accuracy ${fmtAccAgainst(lim.worstHAccM, g * YARD_M)} is wider than ${g}-yard squares (${fmtAccAgainst(g * YARD_M, lim.worstHAccM ?? g * YARD_M)})`,
    tip: `${g}-yard squares`,
  }));
}

/** The grid used: the one asked for, or the finest the accuracy allows when that is finer. */
export function gridUsed(asked: GridYards | null, athletes: readonly SpatialAthleteRow[]): GridYards {
  const finest = gridLimit(athletes).finest;
  return asked !== null && asked >= finest ? asked : finest;
}

export function gridExplanation(athletes: readonly SpatialAthleteRow[]): string {
  const lim = gridLimit(athletes);
  // Near a cutoff, enough decimals to show which side of it the accuracy is on (#37).
  const finer = GRID_YARDS.filter((g) => g < lim.finest);
  const cutoff = (finer.length ? finer[finer.length - 1]! : lim.finest) * YARD_M;
  const worst = lim.worstHAccM === null ? "not reported" : `${fmtAccAgainst(lim.worstHAccM, cutoff)} (${yd(lim.worstHAccM).toFixed(1)} yd)`;
  const unknown = lim.unknown ? ` ${lim.unknown} athlete${lim.unknown === 1 ? "'s device" : "s' devices"} did not report accuracy, so 5-yard squares are not offered.` : "";
  return `Squares are never narrower than the worst typical reported accuracy among these athletes: ${worst}. Finest grid allowed: ${lim.finest} yd.${unknown}`;
}

export const hsrText = (p: SpatialParams) => `${mpsToMph(p.vHsr).toFixed(1)} mph`;

export const groupsOf = (athletes: readonly SpatialAthleteRow[]) => [...new Set(athletes.map((a) => a.team).filter((t): t is string => t !== null))].sort();
export const inGroup = (a: SpatialAthleteRow, group: string | null) => group === null || a.team === group;

/**
 * Explanation when a spatial measure sums to zero across the group (audit #44).
 * Distinguishes no on-field positions, missing speed readings (unknown, not zero),
 * no high-speed effort, and genuine measured zero movement while keeping the grid rule visible.
 */
export function emptyFieldExplanation(
  group: readonly SpatialAthleteRow[],
  measure: SpatialMeasure,
  params: SpatialParams,
): { message: string; showGridRule: boolean } {
  const m = MEASURE_TEXT[measure];
  const onField = group.filter((a) => a.onFieldS > 0);
  if (onField.length === 0) {
    const offOnly = group.some((a) => a.offFieldS > 0);
    return {
      message: offOnly
        ? `No ${m.short} to show: all positions in this window were off the playing surface.`
        : `No ${m.short} to show: no position on the playing surface in this window.`,
      showGridRule: false,
    };
  }
  const hasIncompleteSpeed = onField.some((a) => a.noSpeedS > 0);
  const speedCaveat = hasIncompleteSpeed ? " Speed readings were missing for part of the on-field time." : "";
  if (measure === "hsr") {
    const anySpeed = onField.some((a) => a.hsrM !== null);
    if (!anySpeed) {
      return {
        message: "No high-speed distance to show: no speed readings were available on the field in this window (unknown, not zero).",
        showGridRule: true,
      };
    }
    return {
      message: `No high-speed distance to show: no one in the group ran at or above ${hsrText(params)} on the field in this window.${speedCaveat}`,
      showGridRule: true,
    };
  }
  if (measure === "distance") {
    const anySpeed = onField.some((a) => a.distanceM !== null);
    if (!anySpeed) {
      return {
        message: "No distance to show: no speed readings were available on the field in this window (distance is unknown, not zero).",
        showGridRule: true,
      };
    }
    return {
      message: `0 yd of measured distance on the field (${onField.length} athlete${onField.length === 1 ? "" : "s"} had on-field positions without movement).${speedCaveat}`,
      showGridRule: true,
    };
  }
  return {
    message: `No ${m.short} to show: no position on the playing surface in this window.`,
    showGridRule: false,
  };
}

// ---------------------------------------------------------------------------------------------
// Time series thinning for the spacing chart

/** Per pixel column, the lowest and highest value (peaks are never lost); null steps break the line. */
export function thinSeries(values: readonly (number | null)[], columns: number): { i: number; v: number }[][] {
  const runs: { i: number; v: number }[][] = [];
  let run: { i: number; v: number }[] = [];
  const per = Math.max(1, Math.ceil(values.length / Math.max(1, columns)));
  let lo = -1;
  let hi = -1;
  const flushBucket = () => {
    if (lo >= 0) for (const i of lo === hi ? [lo] : [Math.min(lo, hi), Math.max(lo, hi)]) run.push({ i, v: values[i]! });
    lo = hi = -1;
  };
  for (let i = 0; i < values.length; i++) {
    if (i % per === 0) flushBucket();
    const v = values[i];
    if (v === null || v === undefined) {
      flushBucket();
      if (run.length) runs.push(run);
      run = [];
      continue;
    }
    if (lo < 0 || v < values[lo]!) lo = i;
    if (hi < 0 || v > values[hi]!) hi = i;
  }
  flushBucket();
  if (run.length) runs.push(run);
  return runs;
}

/** The part of a query that decides which data is loaded (the window or range), without the routes. */
export const windowKeyOf = (q: Pick<SpatialQuery, "window" | "start" | "end">) => (q.start !== null ? `start=${q.start}&end=${q.end}` : `window=${q.window}`);

/**
 * The chosen routes that can be drawn in the loaded window: athletes with positions in it, in the order chosen (#38).
 * Only these count towards MAX_ROUTES, the legend and the drawn paths; the others are released.
 */
export function activeRoutes(chosen: readonly string[], athletes: readonly Pick<SpatialAthleteRow, "deviceId" | "quality">[]): string[] {
  const drawable = new Set(athletes.filter((a) => a.quality.positions > 0).map((a) => a.deviceId));
  return chosen.filter((id) => drawable.has(id));
}

/**
 * The spacing values at one per-second snapshot, as one sentence (#39): what the charts' readout and the
 * time control's accessible value say. `i` is the snapshot's index, `n` how many there are; `nearestOf`
 * words the nearest distance as the charts do (#40). A snapshot
 * that did not count says so; nothing is filled in from its neighbours.
 */
export function spacingMomentText(step: SpacingStep | null, i: number, n: number, stepMs: number, nearestOf: GroupSpacing["nearestOf"]): string {
  const where = n > 1 && i === 0 ? " (first snapshot)" : n > 1 && i === n - 1 ? " (last snapshot)" : "";
  const at = `At ${fmtElapsed(i * stepMs)}${where}`;
  if (!step) return `${at}: no snapshot, too few athletes on the field (values not available).`;
  return `${at}: ${step.n} athletes on the field · width ${fmtYd(step.widthM)} · depth ${fmtYd(step.depthM)} · ${nearestText(nearestOf).short} ${fmtYd(step.nearestM, 1)} · centre ${yardLineText(step.centroidX)}`;
}
