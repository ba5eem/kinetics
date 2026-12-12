import { FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M, isOnField, mpsToMph } from "@kinetics/field";
import { attentionOf, type DeviceView, type HistoryPoint } from "./live-state";

/*
 * P04-M02 — what the field's visualisation modes draw: speed and heart-rate
 * bands on movement history, field coverage, formation spacing and position
 * accuracy, plus when each mode is available. Pure and unit-tested
 * (field-modes.test.ts); docs/design/field-interactions.md explains each.
 */

export type FieldMode = "positions" | "speed" | "hr" | "coverage" | "spacing";

/** How much movement history the field draws. */
export type HistoryWindow = "off" | "10s" | "1m" | "3m";
export const HISTORY_MS: Record<HistoryWindow, number> = { off: 0, "10s": 10_000, "1m": 60_000, "3m": 180_000 };

/**
 * Display bands: equal steps to make differences visible on the field. They are
 * NOT physiological or training zones (those depend on each athlete, and
 * Kinetics does not know an athlete's maximum speed or heart rate). Each band
 * has its own colour and line width, so the order reads without colour.
 */
export interface Band {
  /** Lower edge, inclusive, in the internal unit (m/s for speed, bpm for heart rate). */
  from: number;
  label: string;
  width: number; // line width, metres of field at zoom 1
}

const mph = (v: number) => v / mpsToMph(1);
export const SPEED_BANDS: Band[] = [
  { from: 0, label: "under 4 mph", width: 0.2 },
  { from: mph(4), label: "4–8 mph", width: 0.3 },
  { from: mph(8), label: "8–12 mph", width: 0.42 },
  { from: mph(12), label: "12–16 mph", width: 0.56 },
  { from: mph(16), label: "16 mph and over", width: 0.72 },
];

export const HR_BANDS: Band[] = [
  { from: 0, label: "under 100 bpm", width: 0.2 },
  { from: 100, label: "100–129 bpm", width: 0.3 },
  { from: 130, label: "130–159 bpm", width: 0.42 },
  { from: 160, label: "160–189 bpm", width: 0.56 },
  { from: 190, label: "190 bpm and over", width: 0.72 },
];

/** Index of the band a value falls in, or null when the value is unknown. */
export function bandOf(bands: Band[], v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  let i = 0;
  while (i + 1 < bands.length && v >= bands[i + 1]!.from) i++;
  return i;
}

export interface TrailRun {
  /** Flat x,y pairs of received positions, metres. */
  pts: number[];
  /** Band of every segment in the run; null = value unknown (or no banding). */
  band: number | null;
  /** 0 = newest, 1 = oldest edge of the window (for fading). */
  age01: number;
}

/**
 * Movement history of one athlete as polylines: received positions in the last
 * `windowMs` before `end`, nothing interpolated or smoothed. A run breaks at a
 * time gap (> gapMs), a missing position, a change of band, or one of `buckets`
 * age steps (so older history can fade). Long windows are thinned to at most
 * one point per windowMs / maxPoints, so a 3-minute history at 10 Hz stays
 * light enough to draw for a whole team.
 */
export function trailRuns(
  points: HistoryPoint[],
  end: number,
  windowMs: number,
  pick: ((p: HistoryPoint) => number | null) | null,
  bands: Band[] | null,
  opts: { gapMs?: number; buckets?: number; maxPoints?: number } = {},
): TrailRun[] {
  const { gapMs = 3000, buckets = 5, maxPoints = 360 } = opts;
  const minDt = windowMs / maxPoints;
  const runs: TrailRun[] = [];
  let run: TrailRun | null = null;
  let prev: HistoryPoint | null = null;
  let key = "";
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (p.t < end - windowMs || p.t > end) continue;
    if (p.x === null || p.y === null) {
      prev = null;
      run = null;
      continue;
    }
    const last = i === points.length - 1 || points[i + 1]!.t > end;
    if (prev && p.t - prev.t < minDt && !last) continue; // thinning
    if (!prev || p.t - prev.t > gapMs) {
      prev = p;
      run = null;
      continue;
    }
    const band = pick && bands ? bandOf(bands, pick(p)) : null;
    const age01 = Math.min(1, Math.max(0, (end - p.t) / windowMs));
    const bucket = Math.min(buckets - 1, Math.floor(age01 * buckets));
    const k = `${band}|${bucket}`;
    if (!run || k !== key) {
      run = { pts: [prev.x!, prev.y!], band, age01: bucket / buckets };
      runs.push(run);
      key = k;
    }
    run.pts.push(p.x, p.y);
    prev = p;
  }
  return runs;
}

/** Coverage grid cell: 5 yards square, aligned with the yard lines. */
export const COVERAGE_CELL_M = 5 * YARD_M;
export const COVERAGE_COLS = Math.round(FIELD_LENGTH_M / COVERAGE_CELL_M); // 24
export const COVERAGE_ROWS = Math.ceil(FIELD_WIDTH_M / COVERAGE_CELL_M - 1e-9); // 11 (the last row is 3⅓ yd)

export interface Coverage {
  /** Seconds spent in each cell, row-major (row = across the field, col = along it). */
  seconds: number[];
  totalS: number;
  maxS: number;
  /** Cells with any time in them. */
  visited: number;
  athletes: number;
}

/**
 * Field coverage: time spent in each 5-yard square by the given athletes over the
 * window, from consecutive received positions. Each interval (≤ gapMs) counts
 * for the square the athlete was in at its start; time off the playing surface
 * is not counted. A gap or a missing position is not filled in.
 */
export function coverageOf(histories: HistoryPoint[][], end: number, windowMs: number, gapMs = 3000): Coverage {
  const seconds = new Array<number>(COVERAGE_COLS * COVERAGE_ROWS).fill(0);
  let athletes = 0;
  for (const h of histories) {
    let counted = false;
    for (let i = 1; i < h.length; i++) {
      const a = h[i - 1]!;
      const b = h[i]!;
      if (a.t < end - windowMs || b.t > end || a.x === null || a.y === null) continue;
      const dt = b.t - a.t;
      if (dt <= 0 || dt > gapMs) continue;
      if (a.x < 0 || a.x >= FIELD_LENGTH_M || a.y < 0 || a.y >= FIELD_WIDTH_M) continue;
      const col = Math.min(COVERAGE_COLS - 1, Math.floor(a.x / COVERAGE_CELL_M));
      const row = Math.min(COVERAGE_ROWS - 1, Math.floor(a.y / COVERAGE_CELL_M));
      seconds[row * COVERAGE_COLS + col]! += dt / 1000;
      counted = true;
    }
    if (counted) athletes++;
  }
  const totalS = seconds.reduce((s, v) => s + v, 0);
  return { seconds, totalS, maxS: Math.max(0, ...seconds), visited: seconds.filter((s) => s > 0).length, athletes };
}

/** The yard-line span of a coverage column, as a coach reads it: "own 25–30", "50", "opp 45–40"… measured from the left goal line. */
export function coverageCellText(col: number, row: number): string {
  const x0 = col * 5 - 10; // yards from the left goal line
  const x1 = x0 + 5;
  const yd = (x: number) => (x < 0 || x > 100 ? "end zone" : x <= 50 ? `${x}` : `${100 - x}`);
  const along = x1 <= 0 ? "left end zone" : x0 >= 100 ? "right end zone" : `between the ${yd(x0)} and ${yd(x1)} yard lines`;
  const across = row === 0 ? "at the far sideline" : row === COVERAGE_ROWS - 1 ? "at the near sideline" : `${row * 5}–${Math.min(53, row * 5 + 5)} yd from the far sideline`;
  return `${along}, ${across}`;
}

export interface SpacingPoint {
  id: string;
  marker: string;
  x: number;
  y: number;
  hAcc: number | null;
}

export interface Spacing {
  n: number;
  /** Convex hull, counter-clockwise, field metres. */
  hull: { x: number; y: number }[];
  /** Spread along the field (x) and across it (y), metres. */
  depthM: number;
  widthM: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** Each athlete's nearest teammate in the group. */
  nearest: { id: string; to: string; d: number }[];
  medianNearestM: number;
  /** Median and largest reported accuracy among the group; null when none reports it. */
  medianAccM: number | null;
  maxAccM: number | null;
  /** Athletes that report no accuracy. */
  noAcc: number;
}

/** Fewest athletes with a live position for spacing to mean anything (a width and a depth need three). */
export const MIN_SPACING = 3;

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Andrew's monotone chain; collinear points are left out of the hull. */
export function convexHull(points: { x: number; y: number }[]): { x: number; y: number }[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: typeof p = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: typeof p = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * Formation spacing of a group at this moment: its width (across the field), its
 * depth (along it), the outline around it and each athlete's nearest teammate.
 * Geometry only, from the latest live positions: no formation is recognised and
 * nothing is judged good or bad. null with fewer than MIN_SPACING athletes.
 */
export function spacingOf(points: SpacingPoint[]): Spacing | null {
  if (points.length < MIN_SPACING) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const nearest = points.map((a) => {
    let best = { to: "", d: Infinity };
    for (const b of points) {
      if (b === a) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < best.d) best = { to: b.id, d };
    }
    return { id: a.id, ...best };
  });
  const acc = points.flatMap((p) => (p.hAcc === null ? [] : [p.hAcc]));
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return {
    n: points.length,
    hull: convexHull(points),
    depthM: maxX - minX,
    widthM: maxY - minY,
    minX,
    maxX,
    minY,
    maxY,
    nearest,
    medianNearestM: median(nearest.map((n) => n.d)),
    medianAccM: acc.length ? median(acc) : null,
    maxAccM: acc.length ? Math.max(...acc) : null,
    noAcc: points.length - acc.length,
  };
}

/** Live athletes with a position, as points (accuracy summary). */
export const livePoints = (list: DeviceView[]): SpacingPoint[] =>
  list.flatMap((d) =>
    attentionOf(d) === null && d.latest && d.latest.x !== null && d.latest.y !== null
      ? [{ id: d.deviceId, marker: d.marker, x: d.latest.x, y: d.latest.y, hAcc: d.latest.hAcc }]
      : [],
  );

/**
 * Spacing points: live athletes with a position ON the playing surface (end zones
 * included). Athletes on the sideline or in the team area are not part of a formation.
 */
export const spacingPoints = (list: DeviceView[]): SpacingPoint[] => livePoints(list).filter((p) => isOnField(p));

export interface AccuracySummary {
  /** Live athletes with a position. */
  live: number;
  /** Of those, how many report accuracy. */
  reporting: number;
  medianM: number | null;
  best: { marker: string; m: number } | null;
  worst: { marker: string; m: number } | null;
}

/** Reported horizontal accuracy of the live positions on the field now. */
export function accuracySummary(list: DeviceView[]): AccuracySummary {
  const pts = livePoints(list);
  const rep = pts.filter((p) => p.hAcc !== null).sort((a, b) => a.hAcc! - b.hAcc!);
  return {
    live: pts.length,
    reporting: rep.length,
    medianM: rep.length ? median(rep.map((p) => p.hAcc!)) : null,
    best: rep.length ? { marker: rep[0]!.marker, m: rep[0]!.hAcc! } : null,
    worst: rep.length ? { marker: rep[rep.length - 1]!.marker, m: rep[rep.length - 1]!.hAcc! } : null,
  };
}

/** Why a mode or view cannot be used now, or null when it can. */
export interface Availability {
  speed: string | null;
  hr: string | null;
  coverage: string | null;
  spacing: string | null;
  accuracy: string | null;
}

/**
 * A mode is available only when the measurements it draws exist in this session
 * (P04-M02): a device that can report them, and at least one reading received.
 */
export function availability(list: DeviceView[], history: Record<string, HistoryPoint[]>): Availability {
  const has = (f: (p: HistoryPoint) => boolean) => list.some((d) => (history[d.deviceId] ?? []).some(f) || (d.latest !== null && f(toPoint(d))));
  const speedCap = list.some((d) => d.capabilities.speed);
  const hrCap = list.some((d) => d.capabilities.hr);
  const posCap = list.some((d) => d.capabilities.position);
  return {
    speed: !speedCap ? "No device in this session reports speed." : !has((p) => p.speed !== null) ? "No speed reading has arrived yet." : null,
    hr: !hrCap ? "No device in this session reports heart rate." : !has((p) => p.hr !== null) ? "No heart-rate reading has arrived yet." : null,
    coverage: !posCap ? "No device in this session reports position." : !has((p) => p.x !== null) ? "No position has arrived yet." : null,
    spacing: !posCap ? "No device in this session reports position." : spacingPoints(list).length < MIN_SPACING ? `Spacing needs at least ${MIN_SPACING} athletes with a live position on the playing surface.` : null,
    accuracy: !list.some((d) => d.latest?.hAcc != null) ? "No device has reported position accuracy." : null,
  };
}

const toPoint = (d: DeviceView): HistoryPoint => ({ t: 0, speed: d.latest!.speed, hr: d.latest!.hr, x: d.latest!.x, y: d.latest!.y });

/** Metres as yards text with one decimal, e.g. "12.3 yd". */
export const ydText = (m: number) => `${(m / YARD_M).toFixed(1)} yd`;
