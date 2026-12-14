import type { HistoryPoint } from "./live-state";

/*
 * Pure layout helpers for the live field (P02-M03). All geometry is in the
 * field frame, in metres (x along the field, y across it), like the telemetry.
 */

export interface Box {
  x: number; // left
  y: number; // top
  w: number;
  h: number;
}

export interface MarkerSpot {
  id: string;
  x: number;
  y: number;
  r: number;
}

export interface LabelRequest {
  id: string; // marker id the label belongs to
  w: number;
  h: number;
}

export type Side = "below" | "above" | "right" | "left";
export interface PlacedLabel {
  id: string;
  box: Box;
  side: Side;
}

const GAP = 0.3;
const SIDES: Side[] = ["below", "above", "right", "left"];

export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (a: Box, b: Box) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
const circleBox = (m: MarkerSpot): Box => ({ x: m.x - m.r, y: m.y - m.r, w: 2 * m.r, h: 2 * m.r });

function candidate(m: MarkerSpot, l: LabelRequest, side: Side): Box {
  switch (side) {
    case "below":
      return { x: m.x - l.w / 2, y: m.y + m.r + GAP, w: l.w, h: l.h };
    case "above":
      return { x: m.x - l.w / 2, y: m.y - m.r - GAP - l.h, w: l.w, h: l.h };
    case "right":
      return { x: m.x + m.r + GAP, y: m.y - l.h / 2, w: l.w, h: l.h };
    case "left":
      return { x: m.x - m.r - GAP - l.w, y: m.y - l.h / 2, w: l.w, h: l.h };
  }
}

/**
 * Greedy label placement. Labels are placed in the order given (put the most
 * important first). Each tries below, above, right, then left of its marker and
 * takes the first spot that stays inside `bounds` and touches no marker and no
 * label already placed (nor any of `obstacles`, such as painted yard numbers). A label with no free spot is left out (`hidden`) rather
 * than drawn over something: the same value is always in the roster.
 */
export function placeLabels(
  markers: MarkerSpot[],
  labels: LabelRequest[],
  bounds: Box,
  obstacles: Box[] = [],
): { placed: PlacedLabel[]; hidden: string[] } {
  const byId = new Map(markers.map((m) => [m.id, m]));
  const blocked: Box[] = [...markers.map(circleBox), ...obstacles];
  const placed: PlacedLabel[] = [];
  const hidden: string[] = [];
  for (const l of labels) {
    const m = byId.get(l.id);
    if (!m) {
      hidden.push(l.id);
      continue;
    }
    let done = false;
    for (const side of SIDES) {
      const box = candidate(m, l, side);
      if (inside(box, bounds) && !blocked.some((b) => overlaps(box, b))) {
        placed.push({ id: l.id, box, side });
        blocked.push(box);
        done = true;
        break;
      }
    }
    if (!done) hidden.push(l.id);
  }
  return { placed, hidden };
}

/** Rough text width in metres for a label of `chars` characters at `fontSize` (metres). Mono ≈ 0.6 em, Inter bold ≈ 0.62 em. */
export const textWidth = (chars: number, fontSize: number) => chars * fontSize * 0.62;

/**
 * Received data rate of one device, in Hz: 1 / median interval between
 * consecutive device timestamps over the last `n` samples received. null with
 * fewer than 3 samples. It is what arrived at this page, not the sensor's
 * sampling rate (D-007 keeps those apart).
 */
export function receivedRateHz(points: HistoryPoint[], n = 30): number | null {
  const pts = points.slice(-n);
  const gaps: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i].t - pts[i - 1].t;
    if (dt > 0) gaps.push(dt);
  }
  if (gaps.length < 2) return null;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  const median = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
  return 1000 / median;
}

/**
 * Trail segments for one athlete: consecutive received positions within the
 * last `windowMs` before `end`, as straight segments (nothing interpolated or
 * smoothed). A gap in time (> gapMs) or a missing position breaks the trail.
 * `age01` is 0 for the newest segment and 1 for the oldest, for fading.
 */
export function trailSegments(points: HistoryPoint[], end: number, windowMs: number, gapMs = 3000) {
  const segs: { x1: number; y1: number; x2: number; y2: number; age01: number }[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a.t < end - windowMs || b.t > end) continue;
    if (a.x === null || a.y === null || b.x === null || b.y === null) continue;
    if (b.t - a.t > gapMs) continue;
    segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, age01: Math.min(1, Math.max(0, (end - b.t) / windowMs)) });
  }
  return segs;
}
