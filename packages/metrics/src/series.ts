import type { StoredSample } from "@kinetics/telemetry";

/**
 * Preparing stored samples for metrics (P05-M01, docs/metrics.md "Preparing the data").
 * Times in milliseconds internally (device time), positions in field metres, speeds in m/s.
 */

export interface Point {
  t: number;
  seq: number;
  x: number | null;
  y: number | null;
  hAcc: number | null;
  speed: number | null;
  hr: number | null;
  hrSource: string | null;
  /** The sample's own synthetic flag, kept for heart-rate provenance (audit #273). */
  synthetic: boolean;
}

export interface Prepared {
  points: Point[];
  /** Samples dropped because another sample had the same sequence number or device time. */
  duplicates: number;
  /** Samples that arrived out of device-time order (sorted before use). */
  outOfOrder: number;
}

/** Sort by device time, drop repeats (same seq, or same device time), keep finite values only. */
export function prepare(samples: readonly StoredSample[]): Prepared {
  let outOfOrder = 0;
  let last = -Infinity;
  const raw: Point[] = [];
  for (const s of samples) {
    const t = Date.parse(s.t);
    if (!Number.isFinite(t)) continue;
    if (t < last) outOfOrder++;
    last = Math.max(last, t);
    const num = (v: number | null) => (v !== null && Number.isFinite(v) ? v : null);
    const x = num(s.x);
    const y = num(s.y);
    raw.push({
      t,
      seq: s.seq,
      x: x !== null && y !== null ? x : null,
      y: x !== null && y !== null ? y : null,
      hAcc: num(s.hAcc),
      speed: num(s.speed),
      hr: num(s.hr),
      hrSource: s.hrSource,
      synthetic: s.synthetic,
    });
  }
  raw.sort((a, b) => a.t - b.t || a.seq - b.seq);
  const seen = new Set<number>();
  const points: Point[] = [];
  let duplicates = 0;
  for (const p of raw) {
    if (seen.has(p.seq) || (points.length > 0 && points[points.length - 1]!.t === p.t)) {
      duplicates++;
      continue;
    }
    seen.add(p.seq);
    points.push(p);
  }
  return { points, duplicates, outOfOrder };
}

export interface SeriesOptions {
  /** Positions (and speeds) with a reported horizontal accuracy worse than this are excluded, m. */
  maxAccuracyM: number;
  /** Longest time between two samples that is still treated as continuous, s. */
  maxGapS: number;
  /** Half-span of the central difference used when speed comes from positions, s. */
  derivedHalfSpanS: number;
}

export type SpeedSource = "device" | "position";

export interface SpeedPoint {
  t: number;
  v: number;
  source: SpeedSource;
  /** Index of the segment (a run of samples with no gap longer than maxGapS). */
  segment: number;
}

export interface SpeedSeries {
  points: SpeedPoint[];
  /** Samples left out because their reported accuracy was worse than maxAccuracyM. */
  lowAccuracy: number;
  /** Samples whose accuracy was not reported (used, and counted). */
  accuracyUnknown: number;
}

/** Usable for movement: position or speed present and accuracy acceptable (unknown accuracy is used, and counted). */
function usable(p: Point, o: SeriesOptions): "ok" | "low" | "unknown" | "none" {
  if (p.speed === null && p.x === null) return "none";
  if (p.hAcc === null) return "unknown";
  return p.hAcc <= o.maxAccuracyM ? "ok" : "low";
}

/**
 * One speed per usable sample. The device's own speed is preferred (GNSS chipsets measure it from
 * the Doppler shift, which is more precise than differencing positions [S3]); otherwise speed is the
 * central difference of positions over at least ±derivedHalfSpanS within the same run of positions
 * (consecutive positions no further apart than maxGapS, whatever speed-only samples lie between).
 */
export function speedSeries(points: readonly Point[], o: SeriesOptions): SpeedSeries {
  let lowAccuracy = 0;
  let accuracyUnknown = 0;
  const kept: Point[] = [];
  for (const p of points) {
    const u = usable(p, o);
    if (u === "low") lowAccuracy++;
    if (u === "unknown") accuracyUnknown++;
    if (u === "ok" || u === "unknown") kept.push(p);
  }
  // Segments over the usable samples.
  const seg: number[] = [];
  let s = 0;
  for (let i = 0; i < kept.length; i++) {
    if (i > 0 && kept[i]!.t - kept[i - 1]!.t > o.maxGapS * 1000) s++;
    seg.push(s);
  }
  const half = o.derivedHalfSpanS * 1000;
  // Runs of positions with no gap longer than maxGapS between consecutive positions, for the
  // central difference. Runs are cut on positions alone: speed-only samples between two positions
  // never join them, so a missing-position stretch is never differenced across (audit #33).
  const runOf = new Map<Point, Point[]>();
  const indexIn = new Map<Point, number>();
  let run: Point[] = [];
  for (const p of kept) {
    if (p.x === null) continue;
    const last = run[run.length - 1];
    if (last && p.t - last.t > o.maxGapS * 1000) run = [];
    indexIn.set(p, run.length);
    run.push(p);
    runOf.set(p, run);
  }
  const out: SpeedPoint[] = [];
  for (let i = 0; i < kept.length; i++) {
    const p = kept[i]!;
    if (p.speed !== null) {
      out.push({ t: p.t, v: p.speed, source: "device", segment: seg[i]! });
      continue;
    }
    const P = runOf.get(p);
    if (!P || P.length < 2) continue; // a lone position: no speed
    const at = indexIn.get(p)!;
    let j = at;
    while (j > 0 && p.t - P[j]!.t < half) j--;
    let k = at;
    while (k < P.length - 1 && P[k]!.t - p.t < half) k++;
    const a = P[j]!;
    const b = P[k]!;
    out.push({ t: p.t, v: Math.hypot(b.x! - a.x!, b.y! - a.y!) / ((b.t - a.t) / 1000), source: "position", segment: seg[i]! });
  }
  return { points: out, lowAccuracy, accuracyUnknown };
}

/** A stretch between two consecutive speed points of the same segment, clipped to the window. */
export interface Interval {
  t0: number;
  t1: number;
  /** Duration, s. */
  dt: number;
  /** Mean speed over the interval (trapezoid), m/s. */
  v: number;
  /** Speed at t0 and at t1 (linear between the two samples), m/s. */
  v0: number;
  v1: number;
  segment: number;
}

/** Intervals inside [from, to) (ms). Gaps longer than maxGapS are not intervals: they are not counted as moving or resting. */
export function intervals(sp: readonly SpeedPoint[], from: number, to: number): Interval[] {
  const out: Interval[] = [];
  for (let i = 1; i < sp.length; i++) {
    const a = sp[i - 1]!;
    const b = sp[i]!;
    if (a.segment !== b.segment) continue;
    const t0 = Math.max(a.t, from);
    const t1 = Math.min(b.t, to);
    if (t1 <= t0) continue;
    // Linear speed between the two samples; the mean over the clipped part.
    const at = (t: number) => a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
    const v0 = at(t0);
    const v1 = at(t1);
    out.push({ t0, t1, dt: (t1 - t0) / 1000, v: (v0 + v1) / 2, v0, v1, segment: a.segment });
  }
  return out;
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
