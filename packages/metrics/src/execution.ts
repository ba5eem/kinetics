import type { StoredSample } from "@kinetics/telemetry";
import { playTiming, positionsAt, type PlayDoc, type PlayPoint, type PlayTiming } from "@kinetics/playbook";
import { quantile } from "./team";
import { median, prepare, speedSeries } from "./series";

/*
 * P06-M04: planned versus executed plays (docs/execution.md).
 *
 * A play (packages/playbook) is drawn in a play frame: metres, origin at the ball, +x downfield,
 * +y the offense's right. A recording is in the field frame (docs/architecture.md §6.6). Comparing
 * them needs three alignments, each chosen or confirmed by the coach and each only suggested here:
 *
 *   - time:  the snap, as a device time. Suggested from when most of the group starts moving
 *            together after standing still (`findSnaps`). There is no ball in the data, so this is
 *            "the group started moving", which follows the real snap by the players' start.
 *   - space: where the ball was (`spot`, field metres) and which way the offense attacked (`dir`,
 *            +1 toward +x, −1 toward −x). The play frame maps to the field by a translation and,
 *            for dir −1, a half turn. Suggested by least squares on the alignment at the snap
 *            (`fitPlacement`): with the rotation fixed this is the mean offset [Arun 1987].
 *   - who:   which device each drawn player wore (`assignments`). Suggested by the optimal
 *            one-to-one assignment (Hungarian method [Kuhn 1955]) of devices to drawn players,
 *            as used to assign roles in tracking data [Bialkowski 2016] (`suggestAssignments`).
 *
 * The comparison (`compareExecution`) only uses stored positions and speeds: nothing is
 * interpolated, and nothing is said about the ball, opponents without devices or events that
 * were not recorded. Every distance carries its possible error, and comparisons are withheld
 * when the reported accuracy is too poor for them.
 */

export const EXECUTION_VERSION = "p06-m04";

export interface ExecutionParams {
  /** Positions with a worse reported accuracy are left out (as for metrics), m. */
  maxAccuracyM: number;
  /** A player's distances are withheld when their median reported accuracy is worse than this (or unknown), m. */
  compareMaxAccuracyM: number;
  /** Speed at or below which an athlete counts as standing, m/s. */
  stillMps: number;
  /** Speed an athlete must reach to count as having started moving, m/s. */
  movingMps: number;
  /** Standing for this long, then reaching `movingMps` within this long, is a start, s. */
  startWindowS: number;
  /** A suggested snap needs this share of the group starting within `startWindowS`. */
  snapMinShare: number;
  /** Suggested snaps are at least this far apart, s. */
  snapMinGapS: number;
  /** A position "at" a time is the nearest stored position within this, s. */
  nearestS: number;
  /** A drawn point counts as reached when the closest recorded position is within this plus the possible error, m. */
  reachM: number;
  /** Devices further than this (plus accuracy) from every drawn player are not suggested, m. */
  assignGateM: number;
}

export const EXECUTION_PARAMS: ExecutionParams = {
  maxAccuracyM: 10,
  compareMaxAccuracyM: 5,
  stillMps: 0.5,
  movingMps: 2,
  startWindowS: 1,
  snapMinShare: 0.6,
  snapMinGapS: 5,
  nearestS: 0.5,
  reachM: 3 * 0.9144,
  assignGateM: 5 * 0.9144,
};

export type AttackDir = 1 | -1;

export interface Placement {
  /** The snap, device time in ms since the epoch. */
  snapMs: number;
  /** Where the ball was, field metres. */
  spot: PlayPoint;
  /** +1: the offense attacked toward +x of the field; −1: toward −x. */
  dir: AttackDir;
}

/** A point of the play frame on the field. */
export const toField = (p: PlayPoint, pl: Pick<Placement, "spot" | "dir">): PlayPoint => ({
  x: pl.spot.x + pl.dir * p.x,
  y: pl.spot.y + pl.dir * p.y,
});

/** A field vector in the play frame: along = downfield (+), across = the offense's right (+). */
export const toPlayVector = (dx: number, dy: number, dir: AttackDir) => ({ along: dir * dx, across: dir * dy });

// ---------------------------------------------------------------------------------------------
// Tracks

export interface TrackPos {
  t: number;
  x: number;
  y: number;
  hAcc: number | null;
}

export interface Track {
  deviceId: string;
  /** Used positions (accuracy within the gate or not reported), by device time. */
  pos: TrackPos[];
  /** One speed per usable sample (device speed, else from positions). */
  speed: { t: number; v: number }[];
  /** Median reported accuracy of the used positions, m; null when mostly not reported. */
  medianAccM: number | null;
  /** Median time between used positions, s (the timing resolution). */
  intervalS: number | null;
  /** Positions left out for accuracy worse than the gate. */
  lowAccuracy: number;
}

export function buildTrack(deviceId: string, samples: readonly StoredSample[], params: ExecutionParams = EXECUTION_PARAMS): Track {
  const { points } = prepare(samples);
  const pos: TrackPos[] = [];
  let lowAccuracy = 0;
  let unknown = 0;
  for (const p of points) {
    if (p.x === null || p.y === null) continue;
    if (p.hAcc !== null && p.hAcc > params.maxAccuracyM) {
      lowAccuracy++;
      continue;
    }
    if (p.hAcc === null) unknown++;
    pos.push({ t: p.t, x: p.x, y: p.y, hAcc: p.hAcc });
  }
  const sp = speedSeries(points, { maxAccuracyM: params.maxAccuracyM, maxGapS: 2, derivedHalfSpanS: 0.5 });
  const accs = pos.flatMap((p) => (p.hAcc === null ? [] : [p.hAcc]));
  const gaps: number[] = [];
  for (let i = 1; i < pos.length; i++) gaps.push((pos[i]!.t - pos[i - 1]!.t) / 1000);
  return {
    deviceId,
    pos,
    speed: sp.points.map((s) => ({ t: s.t, v: s.v })),
    medianAccM: unknown * 2 > pos.length ? null : median(accs),
    intervalS: median(gaps),
    lowAccuracy,
  };
}

/** First index with t ≥ tMs (binary search). */
function lowerBound<T extends { t: number }>(xs: readonly T[], tMs: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]!.t < tMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The stored position nearest tMs within `withinS`, or null. Never interpolated. */
export function positionAt(track: Track, tMs: number, withinS: number): TrackPos | null {
  const i = lowerBound(track.pos, tMs);
  let best: TrackPos | null = null;
  for (const j of [i - 1, i]) {
    const p = track.pos[j];
    if (p && Math.abs(p.t - tMs) <= withinS * 1000 && (!best || Math.abs(p.t - tMs) < Math.abs(best.t - tMs))) best = p;
  }
  return best;
}

/**
 * Times a device started moving: it stood (speed ≤ stillMps throughout the preceding window,
 * with at least two speeds in it) and then reached `movingMps` within the window. The start is
 * the last standing speed before the run (ms). Searches [fromMs, toMs].
 */
export function startsOf(track: Track, fromMs: number, toMs: number, params: ExecutionParams = EXECUTION_PARAMS): number[] {
  const sp = track.speed;
  const w = params.startWindowS * 1000;
  const out: number[] = [];
  let i = Math.max(0, lowerBound(sp, fromMs - w));
  for (; i < sp.length && sp[i]!.t <= toMs; i++) {
    const s = sp[i]!;
    if (s.t < fromMs || s.v > params.stillMps) continue;
    const next = sp[i + 1];
    if (!next || next.v <= params.stillMps) continue;
    // Standing before: every speed in [t − w, t] is low, and there are at least two.
    let k = i;
    let n = 0;
    let still = true;
    while (k >= 0 && sp[k]!.t >= s.t - w) {
      if (sp[k]!.v > params.stillMps) still = false;
      n++;
      k--;
    }
    if (!still || n < 2) continue;
    // Moving soon after: some speed in (t, t + w] reaches movingMps.
    let j = i + 1;
    let moved = false;
    while (j < sp.length && sp[j]!.t <= s.t + w) {
      if (sp[j]!.v >= params.movingMps) moved = true;
      if (sp[j]!.v <= params.stillMps) break;
      j++;
    }
    if (moved && (out.length === 0 || s.t - out[out.length - 1]! > w)) out.push(s.t);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Time: suggested snaps

export interface SnapCandidate {
  /** When the group started moving, device ms (the median start of the devices that started). */
  t: number;
  /** Devices that started within the window, and devices with positions around then. */
  started: number;
  of: number;
}

/**
 * Moments in [fromMs, toMs] when the group started moving together after standing: at least
 * `minStarted` devices (when a play is chosen: `snapStarters`), otherwise at least `snapMinShare`
 * of the devices with data then (and at least 2), start within `startWindowS`. Each is the
 * median of those starts. Within `snapMinGapS` of each other only the one where most started is
 * kept. Earliest first.
 */
export function findSnaps(
  tracks: readonly Track[],
  fromMs: number,
  toMs: number,
  opts: { minStarted?: number; params?: ExecutionParams } = {},
): SnapCandidate[] {
  const params = opts.params ?? EXECUTION_PARAMS;
  const w = params.startWindowS * 1000;
  const starts = tracks.flatMap((tr, d) => startsOf(tr, fromMs, toMs, params).map((t) => ({ t, d })));
  starts.sort((a, b) => a.t - b.t);
  const active = (t: number) =>
    tracks.filter((tr) => {
      const i = lowerBound(tr.pos, t - w);
      return i < tr.pos.length && tr.pos[i]!.t <= t + w;
    }).length;
  // Every window of `startWindowS` that starts at a start: one start per device (its first).
  const windows: SnapCandidate[] = [];
  for (let i = 0; i < starts.length; i++) {
    if (i > 0 && starts[i - 1]!.t === starts[i]!.t) continue;
    const seen = new Map<number, number>();
    for (let j = i; j < starts.length && starts[j]!.t <= starts[i]!.t + w; j++) if (!seen.has(starts[j]!.d)) seen.set(starts[j]!.d, starts[j]!.t);
    const of = active(starts[i]!.t);
    if (seen.size >= 2 && (opts.minStarted !== undefined ? seen.size >= opts.minStarted : seen.size >= params.snapMinShare * of)) {
      windows.push({ t: Math.round(median([...seen.values()])!), started: seen.size, of });
    }
  }
  // The window where most started wins; others within `snapMinGapS` of a kept one are dropped
  // (so a few athletes jogging out of a huddle never hide the snap a few seconds later).
  const gap = Math.max(w, params.snapMinGapS * 1000);
  const found: SnapCandidate[] = [];
  for (const c of [...windows].sort((a, b) => b.started - a.started || a.t - b.t)) {
    if (found.every((f) => Math.abs(f.t - c.t) >= gap)) found.push(c);
  }
  return found.sort((a, b) => a.t - b.t);
}

/**
 * How many starts mark a rep of this play: 60 % (`snapMinShare`) of the drawn players whose first
 * route or block begins within 0.5 s of the snap, at least 2. Linemen with nothing drawn, and
 * players in motion, are not counted.
 */
export function snapStarters(doc: PlayDoc, params: ExecutionParams = EXECUTION_PARAMS): number {
  const timing = playTiming(doc);
  const n = doc.players.filter((p) => {
    const first = timing.actions.find((a) => a.playerId === p.id && a.kind !== "motion");
    const moving = timing.actions.some((a) => a.playerId === p.id && a.kind === "motion");
    return first && !moving && first.startS <= 0.5;
  }).length;
  return Math.max(2, Math.ceil(params.snapMinShare * n));
}

// ---------------------------------------------------------------------------------------------
// Who: optimal assignment

/**
 * Minimum-cost assignment of rows to distinct columns (rows ≤ columns), Hungarian method with
 * potentials, O(rows² · columns). Returns the column of each row.
 */
export function hungarian(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length;
  if (n === 0) return [];
  const m = cost[0]!.length;
  if (m < n) throw new Error("hungarian: more rows than columns");
  const INF = Number.POSITIVE_INFINITY;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(INF);
    const used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = INF;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else minv[j] = minv[j]! - delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]! > 0) out[p[j]! - 1] = j - 1;
  return out;
}

export interface Assignment {
  playerId: string;
  deviceId: string;
}

/** Times (s from the snap) whose drawn positions are matched: the alignment, early movement, and before any motion. */
const matchTimes = (timing: PlayTiming) => [0, 1.5, ...(timing.startS < 0 ? [timing.startS - 0.5] : [])];

export interface AssignmentSuggestion {
  assignments: Assignment[];
  spot: PlayPoint;
  dir: AttackDir;
  /** Mean distance between drawn and recorded positions of the suggested pairs, m. */
  meanDistanceM: number;
}

/**
 * Suggests which device each drawn player wore, with the spot and direction that fit best.
 * For each direction and each device as the anchor of the drawn player nearest the ball, the
 * spot follows; devices are assigned optimally to drawn players by the mean distance between drawn
 * and recorded positions at the snap, 1.5 s after it and, when motions are drawn, 0.5 s before the first; the spot is refitted to the pairs;
 * three rounds. Pairs further apart than `assignGateM` (+ the device's accuracy) are dropped.
 * Null when fewer than two devices have a position at the snap.
 */
export function suggestAssignments(
  doc: PlayDoc,
  tracks: readonly Track[],
  snapMs: number,
  params: ExecutionParams = EXECUTION_PARAMS,
): AssignmentSuggestion | null {
  const timing = playTiming(doc);
  const players = doc.players;
  if (players.length === 0) return null;
  const MATCH_TIMES_S = matchTimes(timing);
  const plan = MATCH_TIMES_S.map((t) => positionsAt(doc, timing, t));
  const rec = tracks.map((tr) => MATCH_TIMES_S.map((t) => positionAt(tr, snapMs + t * 1000, params.nearestS)));
  const devs = tracks.map((_, j) => j).filter((j) => rec[j]![0]);
  if (devs.length < 2) return null;
  const anchor = players.reduce((a, b) => (Math.hypot(b.x, b.y) < Math.hypot(a.x, a.y) ? b : a));
  const big = 1e6;
  const pairCost = (i: number, j: number, spot: PlayPoint, dir: AttackDir) => {
    let s = 0;
    let n = 0;
    for (let k = 0; k < MATCH_TIMES_S.length; k++) {
      const r = rec[j]![k];
      if (!r) continue;
      const q = toField(plan[k]!.get(players[i]!.id)!, { spot, dir });
      s += Math.hypot(r.x - q.x, r.y - q.y);
      n++;
    }
    return n ? s / n : big;
  };
  const gate = (j: number) => params.assignGateM + (tracks[j]!.medianAccM ?? params.compareMaxAccuracyM);
  let best: AssignmentSuggestion | null = null;
  let bestScore = Infinity;
  for (const dir of [1, -1] as AttackDir[]) {
    for (const aj of devs) {
      const r0 = rec[aj]![0]!;
      let spot = { x: r0.x - dir * anchor.x, y: r0.y - dir * anchor.y };
      let pairs: [number, number][] = [];
      let score = Infinity;
      for (let round = 0; round < 3; round++) {
        // Rows: drawn players; columns: devices, plus one "no device" column per player.
        const cost = players.map((_, i) => [
          ...devs.map((j) => {
            const c = pairCost(i, j, spot, dir);
            return c <= gate(j) ? c : big;
          }),
          ...players.map(() => params.assignGateM * 2),
        ]);
        const cols = hungarian(cost);
        pairs = cols.flatMap((c, i) => (c < devs.length && cost[i]![c]! < big ? [[i, devs[c]!] as [number, number]] : []));
        if (pairs.length === 0) break;
        score = cols.reduce((s, c, i) => s + cost[i]![c]!, 0);
        // Refit the spot to the pairs' alignment at the snap.
        let sx = 0;
        let sy = 0;
        const p0 = plan[0]!;
        for (const [i, j] of pairs) {
          const q = p0.get(players[i]!.id)!;
          sx += rec[j]![0]!.x - dir * q.x;
          sy += rec[j]![0]!.y - dir * q.y;
        }
        spot = { x: sx / pairs.length, y: sy / pairs.length };
      }
      if (pairs.length >= 1 && score < bestScore - 1e-9) {
        bestScore = score;
        const mean = pairs.reduce((s, [i, j]) => s + pairCost(i, j, spot, dir), 0) / pairs.length;
        best = {
          assignments: pairs.map(([i, j]) => ({ playerId: players[i]!.id, deviceId: tracks[j]!.deviceId })),
          spot,
          dir,
          meanDistanceM: mean,
        };
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Space: spot and direction for given assignments

export interface PlacementFit {
  spot: PlayPoint;
  dir: AttackDir;
  /** Players with a recorded position at the snap that the fit used. */
  used: number;
  /** Root mean square distance between drawn and recorded alignment after the fit, m. */
  residualM: number;
  /** Possible error of the fitted spot from the devices' accuracy: rms accuracy / √used, m; null when unknown. */
  uncertaintyM: number | null;
  /** How the direction was chosen. */
  dirFrom: "movement" | "alignment";
}

/**
 * Least-squares spot for each direction (the mean offset between recorded and drawn alignment at
 * the snap). The direction is the one whose drawn movement in the first 2 s agrees with the
 * recorded movement; when the drawing has no movement then, the one with the smaller residual.
 */
export function fitPlacement(
  doc: PlayDoc,
  tracks: readonly Track[],
  assignments: readonly Assignment[],
  snapMs: number,
  params: ExecutionParams = EXECUTION_PARAMS,
): PlacementFit | null {
  const timing = playTiming(doc);
  const p0 = positionsAt(doc, timing, 0);
  const p2 = positionsAt(doc, timing, 2);
  const byDev = new Map(tracks.map((t) => [t.deviceId, t]));
  const pairs = assignments.flatMap((a) => {
    const tr = byDev.get(a.deviceId);
    const q0 = p0.get(a.playerId);
    if (!tr || !q0) return [];
    const r0 = positionAt(tr, snapMs, params.nearestS);
    if (!r0) return [];
    return [{ tr, q0, q2: p2.get(a.playerId)!, r0, r2: positionAt(tr, snapMs + 2000, params.nearestS) }];
  });
  if (pairs.length === 0) return null;
  const fits = ([1, -1] as AttackDir[]).map((dir) => {
    const sx = pairs.reduce((s, p) => s + p.r0.x - dir * p.q0.x, 0) / pairs.length;
    const sy = pairs.reduce((s, p) => s + p.r0.y - dir * p.q0.y, 0) / pairs.length;
    const spot = { x: sx, y: sy };
    const res = Math.sqrt(
      pairs.reduce((s, p) => {
        const q = toField(p.q0, { spot, dir });
        return s + (p.r0.x - q.x) ** 2 + (p.r0.y - q.y) ** 2;
      }, 0) / pairs.length,
    );
    return { dir, spot, res };
  });
  // Agreement of movement: Σ (recorded displacement) · (drawn displacement, in field terms for dir +1).
  let agree = 0;
  let planned = 0;
  for (const p of pairs) {
    const dx = p.q2.x - p.q0.x;
    const dy = p.q2.y - p.q0.y;
    planned += Math.hypot(dx, dy);
    if (p.r2) agree += (p.r2.x - p.r0.x) * dx + (p.r2.y - p.r0.y) * dy;
  }
  let pick: (typeof fits)[number];
  let dirFrom: PlacementFit["dirFrom"];
  if (planned >= 1 && Math.abs(agree) > 1e-6) {
    pick = fits.find((f) => f.dir === (agree > 0 ? 1 : -1))!;
    dirFrom = "movement";
  } else {
    pick = fits[0]!.res <= fits[1]!.res ? fits[0]! : fits[1]!;
    dirFrom = "alignment";
  }
  const accs = pairs.flatMap((p) => (p.r0.hAcc === null ? [] : [p.r0.hAcc]));
  const uncertaintyM = accs.length < pairs.length
    ? null
    : Math.sqrt(accs.reduce((s, a) => s + a * a, 0) / accs.length) / Math.sqrt(pairs.length);
  return { spot: pick.spot, dir: pick.dir, used: pairs.length, residualM: pick.res, uncertaintyM, dirFrom };
}

// ---------------------------------------------------------------------------------------------
// The comparison

export interface ExecutionRep extends Placement {
  assignments: Assignment[];
  /** "fitted": the spot came from the players' alignment; "coach": placed by the coach. */
  spotSource: "fitted" | "coach";
}

export interface PointComparison {
  /** Index of the drawn point in the action's points. */
  index: number;
  planned: PlayPoint;
  /** When the plan reaches the point, s from the snap. */
  plannedS: number;
  /** Closest recorded position: distance (m), when (s from the snap) and the offset in play terms. */
  closestM: number | null;
  closestS: number | null;
  alongM: number | null;
  acrossM: number | null;
  /** Within `reachM` + the possible error. Timing is only meaningful when reached. */
  reached: boolean;
}

export interface ActionComparison {
  actionId: string;
  kind: PlayDoc["actions"][number]["kind"];
  plannedStartS: number;
  plannedEndS: number;
  /** When the player started moving for this action, s from the snap; null when not seen (or already moving). */
  startedS: number | null;
  /** Distance of the recorded positions in the action's window from the drawn path: median and 90th percentile, m. */
  pathMedianM: number | null;
  pathP90M: number | null;
  samples: number;
  points: PointComparison[];
}

export type PlayerStatus = "compared" | "untracked" | "accuracy" | "no-data";

export interface PlayerComparison {
  playerId: string;
  label: string;
  side: "offense" | "defense";
  deviceId: string | null;
  status: PlayerStatus;
  medianAccM: number | null;
  /** Possible error of each distance: median accuracy + spot uncertainty, m. Null when not compared. */
  uncertaintyM: number | null;
  /** Median time between stored positions, s (timing resolution). */
  intervalS: number | null;
  alignment: {
    planned: PlayPoint;
    recorded: PlayPoint | null;
    distanceM: number | null;
    alongM: number | null;
    acrossM: number | null;
  };
  actions: ActionComparison[];
  /** Stored positions in the comparison window (field m; t in s from the snap), for drawing. */
  recorded: { t: number; x: number; y: number }[];
}

export interface ExecutionComparison {
  version: string;
  /** The window compared, s from the snap. */
  fromS: number;
  toS: number;
  spotSource: ExecutionRep["spotSource"];
  /** Possible error of the spot (fitted from the alignment), m; null when placed by the coach or unknown. */
  spotUncertaintyM: number | null;
  players: PlayerComparison[];
}

/** Distance from a point to a polyline, and the closest point on it. */
export function distanceToPath(p: PlayPoint, path: readonly PlayPoint[]): number {
  if (path.length === 1) return Math.hypot(p.x - path[0]!.x, p.y - path[0]!.y);
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = dx * dx + dy * dy;
    const f = L === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L));
    best = Math.min(best, Math.hypot(p.x - (a.x + f * dx), p.y - (a.y + f * dy)));
  }
  return best;
}

/** Window of the comparison around a plan: from its first movement − 1 s to its end + max(3 s, 50 %). */
export function comparisonWindow(timing: PlayTiming): { fromS: number; toS: number } {
  const span = timing.endS - Math.min(0, timing.startS);
  return { fromS: Math.min(0, timing.startS) - 1, toS: timing.endS + Math.max(3, 0.5 * span) };
}

export function compareExecution(
  doc: PlayDoc,
  tracks: readonly Track[],
  rep: ExecutionRep,
  opts: { spotUncertaintyM?: number | null; params?: ExecutionParams } = {},
): ExecutionComparison {
  const params = opts.params ?? EXECUTION_PARAMS;
  const timing = playTiming(doc);
  const win = comparisonWindow(timing);
  const at = (s: number) => rep.snapMs + s * 1000;
  const byDev = new Map(tracks.map((t) => [t.deviceId, t]));
  const devOf = new Map(rep.assignments.map((a) => [a.playerId, a.deviceId]));
  const spotUnc = rep.spotSource === "fitted" ? (opts.spotUncertaintyM ?? null) : null;
  const p0 = positionsAt(doc, timing, 0);
  const players: PlayerComparison[] = doc.players.map((pl) => {
    const deviceId = devOf.get(pl.id) ?? null;
    const plannedAlign = toField(p0.get(pl.id)!, rep);
    const base: PlayerComparison = {
      playerId: pl.id,
      label: pl.label,
      side: pl.side,
      deviceId,
      status: "untracked",
      medianAccM: null,
      uncertaintyM: null,
      intervalS: null,
      alignment: { planned: plannedAlign, recorded: null, distanceM: null, alongM: null, acrossM: null },
      actions: [],
      recorded: [],
    };
    const tr = deviceId ? byDev.get(deviceId) : undefined;
    if (!deviceId || !tr) return base;
    const from = lowerBound(tr.pos, at(win.fromS));
    const to = lowerBound(tr.pos, at(win.toS) + 1);
    const inWin = tr.pos.slice(from, to);
    base.medianAccM = tr.medianAccM;
    base.intervalS = tr.intervalS;
    base.recorded = inWin.map((p) => ({ t: (p.t - rep.snapMs) / 1000, x: p.x, y: p.y }));
    if (inWin.length === 0) return { ...base, status: "no-data" };
    const r0 = positionAt(tr, rep.snapMs, params.nearestS);
    base.alignment.recorded = r0 ? { x: r0.x, y: r0.y } : null;
    if (tr.medianAccM === null || tr.medianAccM > params.compareMaxAccuracyM) return { ...base, status: "accuracy" };
    const u = tr.medianAccM + (spotUnc ?? 0);
    base.status = "compared";
    base.uncertaintyM = u;
    if (r0) {
      const v = toPlayVector(r0.x - plannedAlign.x, r0.y - plannedAlign.y, rep.dir);
      base.alignment = { ...base.alignment, distanceM: Math.hypot(r0.x - plannedAlign.x, r0.y - plannedAlign.y), alongM: v.along, acrossM: v.across };
    }
    const mine = timing.actions.filter((a) => a.playerId === pl.id);
    base.actions = mine.map((a, k) => {
      const next = mine[k + 1];
      const dur = a.endS - a.startS;
      // Recorded positions while this action should be happening, with slack for a slower execution
      // (but not past the next action's planned start + 1 s, where the drawing changes).
      const slack = Math.max(1, 0.5 * dur);
      const endS = Math.min(next ? next.startS + 1 : win.toS, a.endS + (next ? slack : Math.max(3, slack)));
      const startS = a.startS - 0.5;
      const pts = inWin.filter((p) => p.t >= at(startS) && p.t <= at(endS));
      const path = a.path.map((q) => toField(q, rep));
      const ds = pts.map((p) => distanceToPath(p, path));
      // Started moving: a start within ±1 s of the planned start, when the player was standing.
      const st = startsOf(tr, at(a.startS - params.startWindowS), at(a.startS + params.startWindowS), params);
      const startedS = st.length ? (st[0]! - rep.snapMs) / 1000 : null;
      // Each drawn point, in order: the closest recorded position after the previous point's.
      let afterMs = at(startS);
      let tAlong = a.startS;
      const points: PointComparison[] = [];
      for (let i = 1; i < a.path.length; i++) {
        tAlong += Math.hypot(a.path[i]!.x - a.path[i - 1]!.x, a.path[i]!.y - a.path[i - 1]!.y) / Math.max(1e-9, a.lengthM / Math.max(1e-9, dur));
        const plannedS = dur > 0 ? tAlong : a.startS;
        const q = path[i]!;
        let best: TrackPos | null = null;
        let bestD = Infinity;
        for (const p of pts) {
          if (p.t < afterMs) continue;
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          if (d < bestD) {
            bestD = d;
            best = p;
          }
        }
        if (!best) {
          points.push({ index: i - 1, planned: q, plannedS, closestM: null, closestS: null, alongM: null, acrossM: null, reached: false });
          continue;
        }
        const v = toPlayVector(best.x - q.x, best.y - q.y, rep.dir);
        const reached = bestD <= params.reachM + u;
        if (reached) afterMs = best.t;
        points.push({ index: i - 1, planned: q, plannedS, closestM: bestD, closestS: (best.t - rep.snapMs) / 1000, alongM: v.along, acrossM: v.across, reached });
      }
      return {
        actionId: a.actionId,
        kind: a.kind,
        plannedStartS: a.startS,
        plannedEndS: a.endS,
        startedS,
        pathMedianM: median(ds),
        pathP90M: quantile([...ds].sort((x, y) => x - y), 0.9),
        samples: pts.length,
        points,
      };
    });
    return base;
  });
  return { version: EXECUTION_VERSION, fromS: win.fromS, toS: win.toS, spotSource: rep.spotSource, spotUncertaintyM: spotUnc, players };
}

// ---------------------------------------------------------------------------------------------
// API shapes (`/v1/sessions/:id/plays…`, telemetry-schema §6i)

/** A rep: one run of a drawn play in a session, aligned by the coach. */
export interface PlayRep {
  id: string;
  sessionId: string;
  /** The playbook play it came from; null once that play was deleted. */
  playId: string | null;
  /** The play as it was when the rep was made (later edits to the play do not change it). */
  playVersion: number;
  document: PlayDoc;
  label: string | null;
  snapAt: string;
  spot: PlayPoint;
  dir: AttackDir;
  spotSource: ExecutionRep["spotSource"];
  assignments: Assignment[];
  version: number;
  createdAt: string;
  updatedAt: string;
  /** The playbook play has been changed since this rep copied it. */
  playChanged: boolean;
}

export interface RepAthlete {
  deviceId: string;
  athleteLabel: string;
  marker: string;
  team: string | null;
  playingPosition: string | null;
  synthetic: boolean;
}

export interface PlayRepListResponse {
  sessionId: string;
  sessionName: string;
  synthetic: boolean;
  /** The session and its drills, to search for snaps in. */
  windows: { id: string; kind: "session" | "drill"; label: string | null; from: string; to: string; open: boolean }[];
  reps: PlayRep[];
}

export interface PlayRepResponse {
  version: string;
  sessionId: string;
  sessionName: string;
  synthetic: boolean;
  rep: PlayRep;
  athletes: RepAthlete[];
  /** The spot and direction the alignment suggests for these assignments (for comparison with the rep's own). */
  fit: PlacementFit | null;
  comparison: ExecutionComparison;
  params: ExecutionParams;
}

export interface SnapSuggestion {
  snapAt: string;
  /** Devices that started moving together, and devices with data then; null for a time given by the coach. */
  started: number | null;
  of: number | null;
  /** Who wore which device, where the ball was and which way the offense went, as the positions suggest. */
  suggestion: AssignmentSuggestion | null;
}

export interface SuggestResponse {
  version: string;
  playId: string;
  playVersion: number;
  from: string | null;
  to: string | null;
  /** Starts needed for a snap of this play (`snapStarters`). */
  minStarted: number;
  snaps: SnapSuggestion[];
  athletes: RepAthlete[];
  truncated: boolean;
}

export const PLAY_REP_LIMITS = { repsPerSession: 500, labelChars: 80, suggestRangeS: 30 * 60, snaps: 40 } as const;
