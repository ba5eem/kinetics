import { FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import type { StoredSample } from "@kinetics/telemetry";
import { atLeast, below, gapRuleS } from "./metrics";
import { median, prepare, speedSeries, type Point } from "./series";

/*
 * P06-M02: spatial analytics (docs/spatial.md). Where on the field athletes spent time, moved and ran
 * fast; field coverage; spacing and the team's spread over time; routes. Everything is computed from
 * stored positions with the P05-M01 input preparation (duplicates, order, accuracy gating, gaps).
 *
 * "Where accuracy permits" is made concrete in three places:
 *   - the heatmap grid can be no finer than the typical reported accuracy of the athletes shown;
 *   - spacing (distances between athletes) is withheld when an athlete's typical accuracy is worse
 *     than `spacingMaxAccuracyM`, or unknown, and otherwise shown with its possible error;
 *   - routes are drawn with a band as wide as each athlete's typical accuracy.
 * Units are SI (m, s, m²). Field frame: docs/architecture.md §6.6 (x along, y across, y = 0 far sideline).
 */

export const SPATIAL_VERSION = "p06-m02";

export interface SpatialParams {
  /** Positions with a worse reported accuracy are left out (as for metrics), m. */
  maxAccuracyM: number;
  /** High-speed running threshold, m/s (as for metrics). */
  vHsr: number;
  /** Interval between the snapshots used for spacing, s. */
  stepS: number;
  /** Routes are simplified to within this distance of every stored position, m. */
  routeToleranceM: number;
  /** Spacing is withheld when any athlete's median reported accuracy is worse than this, m. */
  spacingMaxAccuracyM: number;
  /** A spacing snapshot needs at least this share of the group (and at least 3 athletes). */
  spacingMinShare: number;
}

export const SPATIAL_PARAMS: SpatialParams = {
  maxAccuracyM: 10,
  vHsr: 16.1 / 3.6,
  stepS: 1,
  routeToleranceM: 0.25,
  spacingMaxAccuracyM: 5,
  spacingMinShare: 0.75,
};

// ---------------------------------------------------------------------------------------------
// Grids and regions

/** Base grid: 5-yard squares aligned with the yard lines, 24 along × 11 across (the last row is 3⅓ yd). */
export const BASE_CELL_M = 5 * YARD_M;
export const BASE_COLS = 24;
export const BASE_ROWS = 11;

export const GRID_YARDS = [5, 10, 20] as const;
export type GridYards = (typeof GRID_YARDS)[number];

export interface GridSpec {
  yards: GridYards;
  cellM: number;
  cols: number;
  rows: number;
  /** Base cells per side of one cell of this grid. */
  factor: number;
}

export function gridSpec(yards: GridYards): GridSpec {
  const factor = yards / 5;
  return { yards, cellM: yards * YARD_M, cols: BASE_COLS / factor, rows: Math.ceil(BASE_ROWS / factor), factor };
}

/** Index of the 5-yard square containing a point on the playing surface, or -1 off it. */
export function baseCellOf(x: number, y: number): number {
  if (!(x >= 0 && x <= FIELD_LENGTH_M && y >= 0 && y <= FIELD_WIDTH_M)) return -1;
  const col = Math.min(BASE_COLS - 1, Math.floor(x / BASE_CELL_M));
  const row = Math.min(BASE_ROWS - 1, Math.floor(y / BASE_CELL_M));
  return row * BASE_COLS + col;
}

/** Hash marks (high school, NFHS: 53 ft 4 in from each sideline) divide the width into thirds. */
export const HASH_M = FIELD_WIDTH_M / 3;
/** Region bands along the field, yards from the left end line. */
export const REGION_ALONG_YD = [0, 10, 30, 50, 70, 90, 110, 120] as const;
export const REGION_ALONG_TEXT = [
  "Left end zone",
  "Left goal line to 20",
  "Left 20 to 40",
  "Between the 40s",
  "Right 40 to 20",
  "Right 20 to goal line",
  "Right end zone",
] as const;
export const REGION_ACROSS_TEXT = ["Far sideline to hash", "Between the hashes", "Near hash to sideline"] as const;
export const REGION_COUNT = REGION_ALONG_TEXT.length * REGION_ACROSS_TEXT.length; // 21

/** Region index (across × 7 + along) of a point on the playing surface, or -1 off it. */
export function regionOf(x: number, y: number): number {
  if (!(x >= 0 && x <= FIELD_LENGTH_M && y >= 0 && y <= FIELD_WIDTH_M)) return -1;
  const yd = x / YARD_M;
  let along = REGION_ALONG_YD.length - 2;
  for (let i = 1; i < REGION_ALONG_YD.length; i++) {
    if (yd < REGION_ALONG_YD[i]!) {
      along = i - 1;
      break;
    }
  }
  const across = Math.min(2, Math.floor(y / HASH_M));
  return across * REGION_ALONG_TEXT.length + along;
}

export const regionText = (i: number) =>
  `${REGION_ALONG_TEXT[i % REGION_ALONG_TEXT.length]}, ${REGION_ACROSS_TEXT[Math.floor(i / REGION_ALONG_TEXT.length)]!.toLowerCase()}`;

/** The rectangle of a region, field metres. */
export function regionBox(i: number): { x: number; y: number; w: number; h: number } {
  const along = i % REGION_ALONG_TEXT.length;
  const across = Math.floor(i / REGION_ALONG_TEXT.length);
  const x0 = REGION_ALONG_YD[along]! * YARD_M;
  const x1 = REGION_ALONG_YD[along + 1]! * YARD_M;
  return { x: x0, y: across * HASH_M, w: x1 - x0, h: HASH_M };
}

// ---------------------------------------------------------------------------------------------
// One athlete

export interface SpatialQuality {
  /** Positions with device time in the window that were used. */
  positions: number;
  /** Positions left out because their reported accuracy was worse than maxAccuracyM. */
  lowAccuracy: number;
  /** Used positions that came without a reported accuracy. */
  accuracyUnknown: number;
  /**
   * Median reported accuracy of the used positions in the window (null when none reported one), m. Full
   * precision: thresholds (grid, spacing) are applied to this value, never to a rounded one (#37).
   */
  medianHAccM: number | null;
  /** Time between consecutive used positions (no gap) / window length, 0–1. Can be above 0 with no position inside the window (#42). */
  positionCoverage: number;
  /** Covered time: the clipped part of every interval between consecutive used positions within the gap rule (on and off the field), s. */
  coveredS: number;
  /** Used positions per second of covered time, Hz. */
  effectiveHz: number | null;
  duplicates: number;
  outOfOrder: number;
}

/**
 * Sparse values per cell: [index, seconds, metres, high-speed metres] repeated. Seconds are exact to the
 * millisecond and metres to the millimetre, so group sums agree with athlete totals; round only for display.
 */
export type CellValues = number[];

export interface AthleteSpatial {
  quality: SpatialQuality;
  /** Time with a position on the playing surface (end zones included), s. */
  onFieldS: number;
  /** Time with a position off it (sideline, team area), s. */
  offFieldS: number;
  /** Distance with a position on the playing surface, m (null when no speed was available). */
  distanceM: number | null;
  hsrM: number | null;
  /** On-field time whose distance could not be placed because no speed was available, s. */
  noSpeedS: number;
  /** Per 5-yard square (BASE grid). */
  cells: CellValues;
  /** Per region (21). */
  regions: CellValues;
  /** Time-weighted mean position on the playing surface. */
  centroid: { x: number; y: number } | null;
  /** Where the middle 80 % of on-field time was spent along (x) and across (y): 10th and 90th percentiles. */
  rangeX: [number, number] | null;
  rangeY: [number, number] | null;
  /**
   * One position per step (x, y pairs; null when no used position within half a step). Empty when the athlete
   * has no used position in the window at all (audit #43: no dense array of nulls for an athlete without data).
   */
  track: (number | null)[];
  /**
   * Reported accuracy of the positions used as snapshots in `track` (what spacing rests on): median
   * (null when none reported one), how many had no accuracy, and how many snapshots there are.
   */
  trackHAcc: { medianM: number | null; unknown: number; n: number };
  /**
   * Reported accuracy of the positions that are ends of the counted intervals (what the time, distance,
   * squares and regions rest on; each position once, including ends just outside the window): median
   * (full precision, null when none reported one), how many had no accuracy, and how many there are (#42).
   */
  areaHAcc: { medianM: number | null; unknown: number; n: number };
  /** Stored positions in the window, one list per unbroken run (x, y pairs), simplified to routeToleranceM; empty unless asked for. */
  route: number[][];
}

export interface AthleteSpatialInput {
  samples: readonly StoredSample[];
  /** Window, device time in ms. */
  from: number;
  to: number;
  expectedIntervalS: number;
  params: SpatialParams;
  /** Include the route (default true). */
  route?: boolean;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
/** Times are sent to the millisecond (exact: device times are whole ms) and distances to the millimetre. */
const r3 = (v: number) => Math.round(v * 1000) / 1000;
/** Largest shift of a route point by rounding to 1 cm (both coordinates by 0.5 cm), m. */
const ROUTE_ROUNDING_M = Math.SQRT2 * 0.005;

/** Number of spacing snapshots in a window: one at `from`, then every stepS up to `to`. */
export const stepsIn = (from: number, to: number, stepS: number) => (to < from ? 0 : Math.floor((to - from) / (stepS * 1000)) + 1);

/** Weighted percentile (q in 0–1) of values with weights. */
export function weightedPercentile(values: readonly number[], weights: readonly number[], q: number): number | null {
  const idx = values.map((_, i) => i).filter((i) => weights[i]! > 0).sort((a, b) => values[a]! - values[b]!);
  const total = idx.reduce((s, i) => s + weights[i]!, 0);
  if (total <= 0) return null;
  let acc = 0;
  for (const i of idx) {
    acc += weights[i]!;
    if (acc >= q * total - 1e-9) return values[i]!;
  }
  return values[idx[idx.length - 1]!]!;
}

/** Distance from (px, py) to the finite segment a–b (clamped projection; a point when a = b). */
export function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  const f = L === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
  return Math.hypot(px - (ax + f * dx), py - (ay + f * dy));
}

/**
 * Douglas–Peucker: keeps the points needed so that no dropped point is further than tol from the
 * kept polyline. Distance is to the finite segment between the kept ends, not to the infinite line
 * through them, so a turn back along the same line (an out-and-back) is kept (audit #32).
 */
export function simplify(xs: readonly number[], ys: readonly number[], tol: number): number[] {
  const n = xs.length;
  if (n <= 2) return xs.flatMap((x, i) => [x, ys[i]!]);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(xs[i]!, ys[i]!, xs[a]!, ys[a]!, xs[b]!, ys[b]!);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(xs[i]!, ys[i]!);
  return out;
}

/** Accumulates [milliseconds (integer), metres, high-speed metres] per index. */
function add(map: Map<number, [number, number, number]>, i: number, s: number, m: number, hsr: number) {
  const v = map.get(i);
  if (v) {
    v[0] += s;
    v[1] += m;
    v[2] += hsr;
  } else map.set(i, [s, m, hsr]);
}

const flat = (map: Map<number, [number, number, number]>): CellValues =>
  [...map.entries()].sort((a, b) => a[0] - b[0]).flatMap(([i, [ms, m, h]]) => [i, ms / 1000, r3(m), r3(h)]);

/**
 * Spatial values of one athlete in [from, to) from stored samples.
 *
 * Intervals: consecutive used positions no further apart than the gap rule (P05-M01). Each interval
 * counts, clipped to the window, for one location: the position, on the straight line between its
 * ends, at the midpoint time of the part inside the window (#36). Its square, region, the centroid and
 * the ranges all use that location. Its distance is its clipped duration × the mean of the speeds at
 * the clipped ends (device speed, or speed from positions over ±0.5 s, as for the distance metric),
 * so position noise does not add distance. Nothing is interpolated across a gap. An interval whose
 * ends are both outside the window still counts for the part inside it (#42); routes and snapshots use
 * only stored positions inside the window.
 */
export function athleteSpatial(input: AthleteSpatialInput): AthleteSpatial {
  const { from, to, params: P } = input;
  const prep = prepare(input.samples);
  const maxGapMs = gapRuleS(input.expectedIntervalS) * 1000;
  const sp = speedSeries(prep.points, { maxAccuracyM: P.maxAccuracyM, maxGapS: maxGapMs / 1000, derivedHalfSpanS: 0.5 });
  const speedAt = new Map<number, number>();
  for (const s of sp.points) speedAt.set(s.t, s.v);

  // Used positions: a position whose accuracy is acceptable or not reported.
  const pos: Point[] = [];
  let lowAccuracy = 0;
  let accuracyUnknown = 0;
  const accs: number[] = [];
  let inWindow = 0;
  for (const p of prep.points) {
    if (p.x === null || p.y === null) continue;
    const inside = p.t >= from && p.t < to;
    if (p.hAcc !== null && p.hAcc > P.maxAccuracyM) {
      if (inside) lowAccuracy++;
      continue;
    }
    pos.push(p);
    if (!inside) continue;
    inWindow++;
    if (p.hAcc === null) accuracyUnknown++;
    else accs.push(p.hAcc);
  }

  const cells = new Map<number, [number, number, number]>();
  const regions = new Map<number, [number, number, number]>();
  // Durations in whole milliseconds (device times are whole ms), so sums are exact.
  let onFieldMs = 0;
  let offFieldMs = 0;
  let distance = 0;
  let hsr = 0;
  let noSpeedMs = 0;
  let speedMs = 0;
  const mx: number[] = [];
  const my: number[] = [];
  const mw: number[] = [];
  // Ends of counted intervals (indices into pos), for the accuracy the area aggregates rest on.
  const ends = new Set<number>();
  for (let i = 1; i < pos.length; i++) {
    const a = pos[i - 1]!;
    const b = pos[i]!;
    if (b.t - a.t > maxGapMs) continue;
    const t0 = Math.max(a.t, from);
    const t1 = Math.min(b.t, to);
    if (t1 <= t0) continue;
    ends.add(i - 1);
    ends.add(i);
    const dtMs = t1 - t0;
    const dt = dtMs / 1000;
    // Where the athlete was at the middle of the admitted part, on the line between the ends.
    const f = (t0 + t1) / 2 - a.t;
    const span = b.t - a.t;
    const x = a.x! + ((b.x! - a.x!) * f) / span;
    const y = a.y! + ((b.y! - a.y!) * f) / span;
    const cell = baseCellOf(x, y);
    if (cell < 0) {
      offFieldMs += dtMs;
      continue;
    }
    onFieldMs += dtMs;
    mx.push(x);
    my.push(y);
    mw.push(dt);
    const va = speedAt.get(a.t);
    const vb = speedAt.get(b.t);
    let m = 0;
    let h = 0;
    if (va === undefined || vb === undefined) noSpeedMs += dtMs;
    else {
      // Linear speed between the ends; the mean over the clipped part (as for the distance metric).
      const at = (t: number) => va + ((vb - va) * (t - a.t)) / (b.t - a.t);
      const v = (at(t0) + at(t1)) / 2;
      m = v * dt;
      if (v >= P.vHsr) h = m;
      distance += m;
      hsr += h;
      speedMs += dtMs;
    }
    add(cells, cell, dtMs, m, h);
    add(regions, regionOf(x, y), dtMs, m, h);
  }

  const onFieldS = onFieldMs / 1000;
  const covered = (onFieldMs + offFieldMs) / 1000;
  const windowS = Math.max(0, (to - from) / 1000);
  const centroid =
    onFieldS > 0 ? { x: r2(mx.reduce((s, v, i) => s + v * mw[i]!, 0) / onFieldS), y: r2(my.reduce((s, v, i) => s + v * mw[i]!, 0) / onFieldS) } : null;
  const pct = (vs: number[], q: number) => r2(weightedPercentile(vs, mw, q)!);

  // Snapshots: the used position nearest each step time, within half a step. Never interpolated.
  // Only positions inside the window are candidates, from its start up to and including its end (the
  // last step is at the end; a fix stamped exactly then is used for it). The samples read around the
  // window are for speeds at its edges, never for snapshots (audit #35). The accuracy of the fixes
  // actually used is reported with the track (`trackHAcc`) for the spacing rule.
  const stepMs = P.stepS * 1000;
  const snapPos = pos.filter((p) => p.t >= from && p.t <= to);
  // No used position in the window: no snapshot at any step, and nothing is allocated (audit #43).
  const steps = snapPos.length ? stepsIn(from, to, P.stepS) : 0;
  const track: (number | null)[] = new Array(steps * 2).fill(null);
  const trackAccs: number[] = [];
  let trackUnknown = 0;
  let trackN = 0;
  let j = 0;
  for (let k = 0; k < steps; k++) {
    const t = from + k * stepMs;
    while (j < snapPos.length - 1 && Math.abs(snapPos[j + 1]!.t - t) <= Math.abs(snapPos[j]!.t - t)) j++;
    const p = snapPos[j];
    if (p && Math.abs(p.t - t) <= stepMs / 2) {
      track[2 * k] = r2(p.x!);
      track[2 * k + 1] = r2(p.y!);
      trackN++;
      if (p.hAcc === null) trackUnknown++;
      else trackAccs.push(p.hAcc);
    }
  }

  const endAccs: number[] = [];
  let endUnknown = 0;
  for (const i of ends) {
    const h = pos[i]!.hAcc;
    if (h === null) endUnknown++;
    else endAccs.push(h);
  }

  // Routes: runs of used positions in the window without a gap, simplified.
  const route: number[][] = [];
  let rx: number[] = [];
  let ry: number[] = [];
  let prev: Point | null = null;
  const flush = () => {
    // Coordinates are sent rounded to 1 cm, which moves a kept point by up to √2 × 0.5 cm: simplify to a
    // tolerance that much tighter so every stored position stays within routeToleranceM of the line as sent.
    if (rx.length > 0) route.push(simplify(rx, ry, P.routeToleranceM - ROUTE_ROUNDING_M).map(r2));
    rx = [];
    ry = [];
  };
  for (const p of input.route === false ? [] : pos) {
    if (p.t < from || p.t >= to) continue;
    if (prev && p.t - prev.t > maxGapMs) flush();
    rx.push(p.x!);
    ry.push(p.y!);
    prev = p;
  }
  flush();

  return {
    quality: {
      positions: inWindow,
      lowAccuracy,
      accuracyUnknown,
      medianHAccM: accs.length ? median(accs)! : null,
      positionCoverage: windowS > 0 ? Math.round(Math.min(1, covered / windowS) * 1000) / 1000 : 0,
      coveredS: covered,
      effectiveHz: covered > 0 ? r2(inWindow / covered) : null,
      duplicates: prep.duplicates,
      outOfOrder: prep.outOfOrder,
    },
    onFieldS,
    offFieldS: offFieldMs / 1000,
    distanceM: speedMs > 0 ? r3(distance) : null,
    hsrM: speedMs > 0 ? r3(hsr) : null,
    noSpeedS: noSpeedMs / 1000,
    cells: flat(cells),
    regions: flat(regions),
    centroid,
    rangeX: onFieldS > 0 ? [pct(mx, 0.1), pct(mx, 0.9)] : null,
    rangeY: onFieldS > 0 ? [pct(my, 0.1), pct(my, 0.9)] : null,
    track,
    trackHAcc: { medianM: trackAccs.length ? median(trackAccs)! : null, unknown: trackUnknown, n: trackN },
    areaHAcc: { medianM: endAccs.length ? median(endAccs)! : null, unknown: endUnknown, n: ends.size },
    route,
  };
}

// ---------------------------------------------------------------------------------------------
// Groups (computed where the group is chosen: the coaching web app)

export type SpatialMeasure = "time" | "distance" | "hsr";
const MEASURE_COL: Record<SpatialMeasure, number> = { time: 1, distance: 2, hsr: 3 };

type WithQuality = { quality: Pick<SpatialQuality, "positions" | "accuracyUnknown" | "medianHAccM"> };
type WithArea = WithQuality & { areaHAcc?: AthleteSpatial["areaHAcc"] };

/** An athlete whose used positions mostly came without a reported accuracy. */
export const accuracyUnknownFor = (a: WithQuality) => a.quality.positions > 0 && (a.quality.medianHAccM === null || a.quality.accuracyUnknown * 2 > a.quality.positions);

/**
 * The accuracy the area aggregates (time, distance, squares, regions) of an athlete rest on: the ends of
 * the counted intervals (`areaHAcc`), which can lie just outside the window; without it, the used
 * positions in the window. `positions` is then the number of those ends (#42).
 */
export const areaQuality = (a: WithArea): WithQuality =>
  a.areaHAcc ? { quality: { positions: a.areaHAcc.n, accuracyUnknown: a.areaHAcc.unknown, medianHAccM: a.areaHAcc.medianM } } : a;

/** Whether an athlete has anything in the area aggregates: at least one counted interval (or, without `areaHAcc`, a position in the window). */
export const hasArea = (a: WithArea) => areaQuality(a).quality.positions > 0;

export interface GridLimit {
  /** The finest grid the group's accuracy allows. */
  finest: GridYards;
  /** The worst median reported accuracy in the group, m (null when none reported). */
  worstHAccM: number | null;
  /** Athletes with positions whose accuracy is mostly unknown. */
  unknown: number;
}

/**
 * The finest grid whose squares are at least as wide as the worst typical (median) reported accuracy
 * in the group. A square narrower than the accuracy would mostly show where the error put an athlete.
 * When accuracy is unknown for anyone, 5-yard squares are not offered. Accuracy is that of the positions
 * the squares rest on (`areaQuality`), at full precision; "at least as wide" allows only floating-point
 * error (#37).
 */
export function gridLimit(athletes: readonly WithArea[]): GridLimit {
  const used = athletes.filter(hasArea).map(areaQuality);
  const unknown = used.filter(accuracyUnknownFor).length;
  const known = used.filter((a) => a.quality.medianHAccM !== null).map((a) => a.quality.medianHAccM!);
  const worst = known.length ? Math.max(...known) : null;
  let finest: GridYards = 20;
  for (const g of GRID_YARDS) {
    if (unknown > 0 && g === 5) continue;
    if (worst === null || atLeast(g * YARD_M, worst)) {
      finest = g;
      break;
    }
  }
  return { finest, worstHAccM: worst, unknown };
}

export interface GroupGrid {
  grid: GridSpec;
  /** Row-major values per square of the grid (s or m). */
  values: number[];
  total: number;
  max: number;
  /** Squares with any time in them. */
  visited: number;
  /** Athletes with any on-field time. */
  athletes: number;
}

/** Sum of the athletes' base-grid values on a grid of `yards` squares. */
export function groupGrid(athletes: readonly Pick<AthleteSpatial, "cells">[], yards: GridYards, measure: SpatialMeasure): GroupGrid {
  const grid = gridSpec(yards);
  const values = new Array<number>(grid.cols * grid.rows).fill(0);
  const time = new Array<number>(grid.cols * grid.rows).fill(0);
  const c = MEASURE_COL[measure];
  let n = 0;
  for (const a of athletes) {
    if (a.cells.length > 0) n++;
    for (let i = 0; i < a.cells.length; i += 4) {
      const base = a.cells[i]!;
      const col = Math.floor((base % BASE_COLS) / grid.factor);
      const row = Math.floor(Math.floor(base / BASE_COLS) / grid.factor);
      values[row * grid.cols + col]! += a.cells[i + c]!;
      time[row * grid.cols + col]! += a.cells[i + 1]!;
    }
  }
  const total = values.reduce((s, v) => s + v, 0);
  // Visited: any positive time (exact ms in the data, never rounded away).
  return { grid, values, total, max: Math.max(0, ...values), visited: time.filter((s) => s > 0).length, athletes: n };
}

/** Sum of the athletes' region values (21 regions). */
export function groupRegions(athletes: readonly Pick<AthleteSpatial, "regions">[], measure: SpatialMeasure): { values: number[]; total: number } {
  const values = new Array<number>(REGION_COUNT).fill(0);
  const c = MEASURE_COL[measure];
  for (const a of athletes) for (let i = 0; i < a.regions.length; i += 4) values[a.regions[i]!]! += a.regions[i + c]!;
  return { values, total: values.reduce((s, v) => s + v, 0) };
}

/** Squares of a grid an athlete spent any time in, and their area (m²; squares in the last row are smaller). */
export function visitedArea(cells: CellValues, yards: GridYards): { squares: number; areaM2: number } {
  const g = gridSpec(yards);
  const seen = new Set<number>();
  for (let i = 0; i < cells.length; i += 4) {
    if (cells[i + 1]! <= 0) continue;
    const base = cells[i]!;
    seen.add(Math.floor(Math.floor(base / BASE_COLS) / g.factor) * g.cols + Math.floor((base % BASE_COLS) / g.factor));
  }
  let area = 0;
  for (const i of seen) {
    const row = Math.floor(i / g.cols);
    area += g.cellM * Math.min(g.cellM, FIELD_WIDTH_M - row * g.cellM);
  }
  return { squares: seen.size, areaM2: area };
}

// ---------------------------------------------------------------------------------------------
// Spacing and team distribution over time

export interface Pt {
  x: number;
  y: number;
}

/** Convex hull (monotone chain), counter-clockwise in a y-up frame. */
export function hullOf(points: readonly Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Pt[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Area of a simple polygon (shoelace), m². */
export function polygonArea(poly: readonly Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

export interface SpacingStep {
  /** Athletes with an on-field position at this step. */
  n: number;
  widthM: number;
  depthM: number;
  hullAreaM2: number;
  /** Median over athletes of the distance to the nearest other athlete of the group (a teammate when `nearestOf` is "teammate"). */
  nearestM: number;
  centroidX: number;
  centroidY: number;
}

export type SpacingKey = "widthM" | "depthM" | "hullAreaM2" | "nearestM" | "centroidX" | "centroidY";
export const SPACING_KEYS: SpacingKey[] = ["widthM", "depthM", "hullAreaM2", "nearestM", "centroidX", "centroidY"];

export interface SpreadSummary {
  median: number;
  p10: number;
  p90: number;
}

export type SpacingWithheld = "too_few_athletes" | "accuracy_too_low" | "accuracy_unknown";

export interface GroupSpacing {
  /** One entry per step; null when too few of the group had a position on the field. */
  steps: (SpacingStep | null)[];
  /** Athletes in the group with any position in the window. */
  groupSize: number;
  /** Least athletes a step needs. */
  minAthletes: number;
  stepsUsed: number;
  summary: Record<SpacingKey, SpreadSummary> | null;
  /** Median over usable steps of each athlete's distance to the nearest other athlete of the group, m. */
  nearestByAthlete: Record<string, number>;
  /**
   * Who "nearest" is among (#40): "teammate" only when every athlete of the group has the same, known team;
   * otherwise "athlete" (a mixed or unassigned group: the nearest may be an opponent or of unknown team).
   */
  nearestOf: "teammate" | "athlete";
  /** A distance between two athletes can be off by up to this (sum of the two worst median accuracies), m. */
  uncertaintyM: number | null;
  /** Why spacing is not given, when it is not. */
  withheld: SpacingWithheld | null;
  worstHAccM: number | null;
}

function percentile(sorted: readonly number[], q: number): number {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
}

/** Counts kept by `groupSpacing` when asked (profiling and regression tests): one append per athlete per used step (#41). */
export interface SpacingProbe {
  appends: number;
}

/**
 * Spacing of a group over time, from each athlete's snapshots (`track`). A step is used when at least
 * 3 athletes and `spacingMinShare` of the group have a position on the playing surface at it.
 * Withheld when the group's accuracy does not permit distances between athletes (see SpatialParams).
 * Linear in steps: each athlete's nearest distances are appended in place and their medians taken after the scan.
 */
export function groupSpacing(
  athletes: readonly (WithQuality & { deviceId: string; track: (number | null)[]; trackHAcc?: AthleteSpatial["trackHAcc"]; team?: string | null })[],
  params: SpatialParams,
  probe?: SpacingProbe,
): GroupSpacing {
  const group = athletes.filter((a) => a.quality.positions > 0);
  const minAthletes = Math.max(3, Math.ceil(params.spacingMinShare * group.length - 1e-9));
  // The accuracy rule rests on the fixes the snapshots use (`trackHAcc`); without it, on all used positions.
  const accOf = (a: (typeof group)[number]): WithQuality =>
    a.trackHAcc && a.trackHAcc.n > 0 ? { quality: { positions: a.trackHAcc.n, accuracyUnknown: a.trackHAcc.unknown, medianHAccM: a.trackHAcc.medianM } } : a;
  const known = group.map(accOf).filter((a) => a.quality.medianHAccM !== null).map((a) => a.quality.medianHAccM!).sort((a, b) => b - a);
  const worst = known.length ? known[0]! : null;
  // An upper bound: rounded up to the centimetre, never down.
  const uncertaintyM = known.length ? Math.ceil((known[0]! + (known[1] ?? known[0]!)) * 100 - 1e-9) / 100 : null;
  const team0 = group[0]?.team ?? null;
  const nearestOf: GroupSpacing["nearestOf"] = team0 !== null && group.every((a) => a.team === team0) ? "teammate" : "athlete";
  const base = { groupSize: group.length, minAthletes, worstHAccM: worst, uncertaintyM, nearestByAthlete: {} as Record<string, number>, nearestOf };
  const steps = Math.max(0, ...group.map((a) => a.track.length / 2));
  const none = (withheld: SpacingWithheld): GroupSpacing => ({ ...base, steps: new Array(steps).fill(null), stepsUsed: 0, summary: null, withheld });
  if (group.length < 3) return none("too_few_athletes");
  if (group.some((a) => accuracyUnknownFor(accOf(a)))) return none("accuracy_unknown");
  if (worst !== null && below(params.spacingMaxAccuracyM, worst)) return none("accuracy_too_low");

  const out: (SpacingStep | null)[] = [];
  const nearest = new Map<string, number[]>();
  for (let k = 0; k < steps; k++) {
    const pts: (Pt & { id: string })[] = [];
    for (const a of group) {
      const x = a.track[2 * k];
      const y = a.track[2 * k + 1];
      if (x == null || y == null || baseCellOf(x, y) < 0) continue;
      pts.push({ x, y, id: a.deviceId });
    }
    if (pts.length < minAthletes) {
      out.push(null);
      continue;
    }
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const near = pts.map((p) => {
      let d = Infinity;
      for (const q of pts) if (q !== p) d = Math.min(d, Math.hypot(p.x - q.x, p.y - q.y));
      return d;
    });
    pts.forEach((p, i) => {
      const list = nearest.get(p.id);
      if (list) list.push(near[i]!);
      else nearest.set(p.id, [near[i]!]);
      if (probe) probe.appends++;
    });
    out.push({
      n: pts.length,
      widthM: r2(Math.max(...ys) - Math.min(...ys)),
      depthM: r2(Math.max(...xs) - Math.min(...xs)),
      hullAreaM2: r1(polygonArea(hullOf(pts))),
      nearestM: r2(median(near)!),
      centroidX: r2(xs.reduce((s, v) => s + v, 0) / xs.length),
      centroidY: r2(ys.reduce((s, v) => s + v, 0) / ys.length),
    });
  }
  const used = out.filter((s): s is SpacingStep => s !== null);
  const summary = used.length
    ? (Object.fromEntries(
        SPACING_KEYS.map((k) => {
          const v = used.map((s) => s[k]).sort((a, b) => a - b);
          return [k, { median: r2(percentile(v, 0.5)), p10: r2(percentile(v, 0.1)), p90: r2(percentile(v, 0.9)) }];
        }),
      ) as Record<SpacingKey, SpreadSummary>)
    : null;
  const nearestByAthlete: Record<string, number> = {};
  for (const [id, v] of nearest) nearestByAthlete[id] = r2(median(v)!);
  return { ...base, steps: out, stepsUsed: used.length, summary, nearestByAthlete, withheld: null };
}

// ---------------------------------------------------------------------------------------------
// API response (GET /v1/sessions/:id/spatial, docs/telemetry-schema.md §6g)

export interface SpatialWindow {
  /** "session", a drill_start event id, or "range" (a time range chosen in the replay). */
  id: string;
  kind: "session" | "drill" | "range";
  label: string | null;
  from: string;
  to: string;
  open: boolean;
}

export interface SpatialAthleteRow extends AthleteSpatial {
  deviceId: string;
  athleteId: string;
  athleteLabel: string;
  marker: string;
  team: string | null;
  playingPosition: string | null;
  synthetic: boolean;
  /** Interval the device registered (its transmission interval), s. */
  expectedIntervalS: number;
}

export interface SpatialResponse {
  version: string;
  metricsVersion: string;
  computedAt: string;
  sessionId: string;
  sessionName: string;
  synthetic: boolean;
  window: SpatialWindow;
  /** The whole session and each drill (as for metrics). */
  windows: SpatialWindow[];
  params: SpatialParams;
  /** Snapshot k of each track is at window.from + k × params.stepS. */
  steps: number;
  athletes: SpatialAthleteRow[];
  truncated: boolean;
}
