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

/** Which side of a drawn play a device can be: from its registered team or unit, only when that says so. */
export type TrackSide = "offense" | "defense";

/**
 * The side a registered team or unit label states: "Offense" or "Defense" (any case and spacing;
 * "Defence" too), as the phantom devices and the Simulation Lab register them. Any other label (a team
 * name) says nothing reliable about the side of a drawn play, so it gives null: never guessed (#70).
 */
export function sideOfTeam(team: string | null | undefined): TrackSide | null {
  const t = (team ?? "").trim().toLowerCase();
  return t === "offense" ? "offense" : t === "defense" || t === "defence" ? "defense" : null;
}

export interface Track {
  deviceId: string;
  /** The side the device's registered team states (`sideOfTeam`); null when not known. */
  side: TrackSide | null;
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

export function buildTrack(deviceId: string, samples: readonly StoredSample[], params: ExecutionParams = EXECUTION_PARAMS, side: TrackSide | null = null): Track {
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
    side,
    pos,
    speed: sp.points.map((s) => ({ t: s.t, v: s.v })),
    medianAccM: unknown * 2 > pos.length ? null : median(accs),
    intervalS: median(gaps),
    lowAccuracy,
  };
}

/** Accuracy and cadence of a set of used positions. */
export interface LocalAccuracy {
  /** Median reported accuracy, m; null when none reported one, or when most did not. */
  medianAccM: number | null;
  /** Median time between consecutive positions, s; null with fewer than two. */
  intervalS: number | null;
  /** Positions considered. */
  n: number;
}

/** Accuracy and cadence of the given positions (the same rules as a track's). */
export function accuracyOf(pos: readonly TrackPos[]): LocalAccuracy {
  let unknown = 0;
  const accs: number[] = [];
  for (const p of pos) {
    if (p.hAcc === null) unknown++;
    else accs.push(p.hAcc);
  }
  const gaps: number[] = [];
  for (let i = 1; i < pos.length; i++) gaps.push((pos[i]!.t - pos[i - 1]!.t) / 1000);
  return { medianAccM: unknown * 2 > pos.length ? null : median(accs), intervalS: median(gaps), n: pos.length };
}

/**
 * Accuracy and cadence of a track's positions in [fromMs, toMs] only. Comparisons and suggestions use
 * this, not the whole track: the samples read around a rep (to detect starts) or a wider search range
 * must not change the gate for the same evidence (#66).
 */
export function localAccuracy(track: Track, fromMs: number, toMs: number): LocalAccuracy {
  return accuracyOf(track.pos.slice(lowerBound(track.pos, fromMs), lowerBound(track.pos, toMs + 1)));
}

/** A player's distances are withheld unless the accuracy is known and at most this (inclusive). */
const accuracyPermits = (acc: number | null, params: ExecutionParams) => acc !== null && acc <= params.compareMaxAccuracyM;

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
 * Sampling tolerance of the standing interval, s: the still speeds must reach back to within this of
 * the start of the `startWindowS` window (absorbs timestamp jitter at 1–10 Hz; #77).
 */
export const STILL_TOLERANCE_S = 0.1;

/**
 * Whether the speeds before index `i` show the device standing for the whole window [t − w, t]: an
 * unbroken run of still speeds (≤ stillMps) ending at `i` reaches back to t − w + STILL_TOLERANCE_S or
 * earlier, with no two consecutive speeds further apart than the gap rule (max(2 s, 3 × the track's
 * interval), as in P05-M01). A recording that begins, or a gap that ends, less than a window before t
 * does not establish standing (#77).
 */
function stoodBefore(sp: Track["speed"], i: number, intervalS: number | null, params: ExecutionParams): boolean {
  const t = sp[i]!.t;
  const reach = t - params.startWindowS * 1000 + STILL_TOLERANCE_S * 1000;
  const gapMs = Math.max(2, 3 * (intervalS ?? 0)) * 1000;
  let k = i;
  while (sp[k]!.t > reach) {
    const prev = sp[k - 1];
    if (!prev || prev.v > params.stillMps || sp[k]!.t - prev.t > gapMs) return false;
    k--;
  }
  return true;
}

/**
 * Times a device started moving: it stood for the whole `startWindowS` before (`stoodBefore`: still
 * speeds covering the window, with a sampling tolerance and no gap) and then reached `movingMps`
 * within the following `startWindowS` (a separate window after the start). The start is the last
 * standing speed before the run (ms). Searches [fromMs, toMs].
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
    if (!stoodBefore(sp, i, track.intervalS, params)) continue;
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
  /** Devices that started within the window. */
  started: number;
  /**
   * Devices with data (a speed or a position) within `startWindowS` of `t`, the devices that started
   * included, so `started ≤ of` always (#78). Speed-only devices count here: this is timing evidence,
   * not positions; which devices have a position to match is `devicesAt`.
   */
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
  const near = <T extends { t: number }>(xs: readonly T[], t: number) => {
    const i = lowerBound(xs, t - w);
    return i < xs.length && xs[i]!.t <= t + w;
  };
  // Devices with data (a speed or a position) within `startWindowS` of the candidate time, always
  // including the devices that started: the same population, at the same time, as the starts (#78).
  const eligible = (t: number, startedDevs: Iterable<number>) => {
    const set = new Set(startedDevs);
    tracks.forEach((tr, d) => {
      if (near(tr.speed, t) || near(tr.pos, t)) set.add(d);
    });
    return set.size;
  };
  // Every window of `startWindowS` that starts at a start: one start per device (its first).
  const windows: SnapCandidate[] = [];
  for (let i = 0; i < starts.length; i++) {
    if (i > 0 && starts[i - 1]!.t === starts[i]!.t) continue;
    const seen = new Map<number, number>();
    for (let j = i; j < starts.length && starts[j]!.t <= starts[i]!.t + w; j++) if (!seen.has(starts[j]!.d)) seen.set(starts[j]!.d, starts[j]!.t);
    const t = Math.round(median([...seen.values()])!);
    const of = eligible(t, seen.keys());
    if (seen.size >= 2 && (opts.minStarted !== undefined ? seen.size >= opts.minStarted : seen.size >= params.snapMinShare * of)) {
      windows.push({ t, started: seen.size, of });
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

/** A fitted spot and direction, as `fitPlacement` gives them. */
export interface PlacementSummary {
  spot: PlayPoint;
  dir: AttackDir;
  dirFrom: PlacementFit["dirFrom"];
  /** Possible error of the fitted spot, m; null when unknown. */
  uncertaintyM: number | null;
}

export interface AssignmentSuggestion {
  assignments: Assignment[];
  /**
   * The spot and direction a rep saved with exactly these assignments and no placement gets: the one
   * canonical fit (`fitPlacement`), so the preview and the saved rep agree (#71).
   */
  spot: PlayPoint;
  dir: AttackDir;
  dirFrom: PlacementFit["dirFrom"];
  spotUncertaintyM: number | null;
  /**
   * The canonical fit when the drawn defenders listed in `sideUnknown` are left out (they are saved only
   * once the coach confirms them); null when there are none, or nothing is left to fit.
   */
  withoutUnconfirmed: PlacementSummary | null;
  /**
   * Mean distance between drawn and recorded positions over the suggested pairs whose device's accuracy
   * around this snap permits a distance (known, at most `compareMaxAccuracyM`), m. Null when none does,
   * or when the fitted spot's possible error is unknown. Not the optimizer's internal cost (#69).
   */
  meanDistanceM: number | null;
  /** Possible error of that mean: the mean accuracy of the pairs it covers plus the fitted spot's, m. */
  meanDistanceUncertaintyM: number | null;
  /** Pairs the mean covers. */
  meanDistanceOf: number;
  /** Why no mean is given (null when it is). */
  meanDistanceUnavailable: "accuracy" | "accuracy_unknown" | null;
  /** Suggested devices left out of the mean, and why. */
  excluded: { deviceId: string; reason: "accuracy" | "accuracy_unknown" }[];
  /**
   * Drawn players matched to a device whose side is not known (its team is not "Offense" or
   * "Defense"). Matches of the other side's players (defense) need the coach's confirmation before
   * they are treated as tracked (#70).
   */
  sideUnknown: string[];
}

/**
 * Suggests which device each drawn player wore, with the spot and direction that fit best. The
 * search below chooses the pairs; the spot and direction reported are then those of `fitPlacement`
 * for those pairs, the same fit a saved rep uses (#71).
 * For each direction and each device as the anchor of the drawn player nearest the ball, the
 * spot follows; devices are assigned optimally to drawn players by the mean distance between drawn
 * and recorded positions at the snap, 1.5 s after it and, when motions are drawn, 0.5 s before the first; the spot is refitted to the pairs;
 * three rounds. Pairs further apart than `assignGateM` (+ the device's accuracy around this snap) are
 * dropped, and so is any pair whose device has a known side (`Track.side`) different from the drawn
 * player's: an offense device never plays a defender, however well it fits (#70).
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
  // Accuracy of each device around this snap only (its comparison window), never of the whole search range (#66).
  const cw = comparisonWindow(timing);
  const local = tracks.map((tr) => localAccuracy(tr, snapMs + cw.fromS * 1000, snapMs + cw.toS * 1000));
  const sideOk = (i: number, j: number) => tracks[j]!.side === null || tracks[j]!.side === players[i]!.side;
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
  const gate = (j: number) => params.assignGateM + (local[j]!.medianAccM ?? params.compareMaxAccuracyM);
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
            if (!sideOk(i, j)) return big;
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
        // The canonical placement for these pairs: what saving them without a placement gives (#71).
        const asg = pairs.map(([i, j]) => ({ playerId: players[i]!.id, deviceId: tracks[j]!.deviceId }));
        const fit = fitPlacement(doc, tracks, asg, snapMs, params)!;
        const sideUnknown = pairs.filter(([, j]) => tracks[j]!.side === null).map(([i]) => players[i]!.id);
        const pending = new Set(sideUnknown.filter((id) => players.find((p) => p.id === id)!.side === "defense"));
        const rest = pending.size ? fitPlacement(doc, tracks, asg.filter((a) => !pending.has(a.playerId)), snapMs, params) : null;
        // A displayable mean: only pairs whose device's accuracy permits a distance, with its possible error.
        const eligible = pairs.filter(([, j]) => accuracyPermits(local[j]!.medianAccM, params));
        const excluded = pairs
          .filter(([, j]) => !accuracyPermits(local[j]!.medianAccM, params))
          .map(([, j]) => ({ deviceId: tracks[j]!.deviceId, reason: local[j]!.medianAccM === null ? ("accuracy_unknown" as const) : ("accuracy" as const) }));
        // The spot was fitted from every pair's position at the snap: its error is rms(accuracy) / √n, unknown if any is.
        const spotErr = fit.uncertaintyM;
        const unavailable = eligible.length === 0 ? (excluded.some((e) => e.reason === "accuracy_unknown") ? "accuracy_unknown" : "accuracy") : spotErr === null ? "accuracy_unknown" : null;
        best = {
          assignments: asg,
          spot: fit.spot,
          dir: fit.dir,
          dirFrom: fit.dirFrom,
          spotUncertaintyM: fit.uncertaintyM,
          withoutUnconfirmed: rest ? { spot: rest.spot, dir: rest.dir, dirFrom: rest.dirFrom, uncertaintyM: rest.uncertaintyM } : null,
          meanDistanceM: unavailable ? null : eligible.reduce((s, [i, j]) => s + pairCost(i, j, fit.spot, fit.dir), 0) / eligible.length,
          meanDistanceUncertaintyM: unavailable ? null : eligible.reduce((s, [, j]) => s + local[j]!.medianAccM!, 0) / eligible.length + spotErr!,
          meanDistanceOf: unavailable ? 0 : eligible.length,
          meanDistanceUnavailable: unavailable,
          excluded,
          sideUnknown,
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
  /**
   * How the direction was chosen: "movement" (recorded movement beyond the position error agrees with the
   * drawing), "alignment" (one direction's alignment residual is smaller by more than the position error),
   * "coach" (given), or "none" (no evidence either way: the smaller residual, +1 on a tie; the coach should
   * check it).
   */
  dirFrom: "movement" | "alignment" | "coach" | "none";
}

/**
 * Least-squares spot for each direction (the mean offset between recorded and drawn alignment at
 * the snap). The direction (#71):
 *   1. given by the coach (`opts.dir`), or
 *   2. the one whose drawn movement in the first 2 s agrees with the recorded movement, counting only
 *      devices that moved further than their position error (the reported accuracy at both ends, or
 *      `compareMaxAccuracyM` each when not reported): drift inside the error is not a direction; else
 *   3. the one whose alignment residual is smaller by more than the position error (rms accuracy at
 *      the snap, or `compareMaxAccuracyM` when not reported); else
 *   4. none: the smaller residual (+1 on a tie), marked "none".
 */
export function fitPlacement(
  doc: PlayDoc,
  tracks: readonly Track[],
  assignments: readonly Assignment[],
  snapMs: number,
  params: ExecutionParams = EXECUTION_PARAMS,
  opts: { dir?: AttackDir } = {},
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
  const errOf = (p: TrackPos | null) => (p && p.hAcc !== null ? p.hAcc : params.compareMaxAccuracyM);
  // Agreement of movement: Σ (recorded displacement) · (drawn displacement, in field terms for dir +1),
  // over devices whose recorded displacement is larger than its possible error.
  let agree = 0;
  let planned = 0;
  for (const p of pairs) {
    if (!p.r2) continue;
    const mx = p.r2.x - p.r0.x;
    const my = p.r2.y - p.r0.y;
    if (Math.hypot(mx, my) <= errOf(p.r0) + errOf(p.r2)) continue;
    const dx = p.q2.x - p.q0.x;
    const dy = p.q2.y - p.q0.y;
    planned += Math.hypot(dx, dy);
    agree += mx * dx + my * dy;
  }
  const alignErr = Math.sqrt(pairs.reduce((s, p) => s + errOf(p.r0) ** 2, 0) / pairs.length);
  const smaller = fits[0]!.res <= fits[1]!.res ? fits[0]! : fits[1]!;
  let pick: (typeof fits)[number];
  let dirFrom: PlacementFit["dirFrom"];
  if (opts.dir !== undefined) {
    pick = fits.find((f) => f.dir === opts.dir)!;
    dirFrom = "coach";
  } else if (planned >= 1 && Math.abs(agree) > 1e-6) {
    pick = fits.find((f) => f.dir === (agree > 0 ? 1 : -1))!;
    dirFrom = "movement";
  } else if (Math.abs(fits[0]!.res - fits[1]!.res) > alignErr) {
    pick = smaller;
    dirFrom = "alignment";
  } else {
    pick = smaller;
    dirFrom = "none";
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
  /** When the player started moving for this action, s from the snap; null when no start is attributed to it. */
  startedS: number | null;
  /**
   * What the start evidence is (#79): "start" (a start from standing within ±`startWindowS` of the
   * drawn start, not already attributed to an earlier movement of this player); "moving" (no such
   * start, and the stored speed nearest the drawn start, within `nearestS`, is above `stillMps`: the
   * player was already moving, continuing an earlier movement, so no start can be seen); "none"
   * (neither: no start seen, or no speed near the drawn start).
   */
  startEvidence: "start" | "moving" | "none";
  /** Distance of the recorded positions in the action's window from the drawn path: median and 90th percentile, m. */
  pathMedianM: number | null;
  pathP90M: number | null;
  samples: number;
  points: PointComparison[];
}

/**
 * "spot": the ball spot was fitted but its possible error is unknown (a contributing device reported no
 * accuracy at the snap), so no distance to the drawing can be given with a bound (#67).
 */
export type PlayerStatus = "compared" | "untracked" | "accuracy" | "spot" | "no-data";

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
  /** The spot was fitted but its possible error is unknown: distances are withheld (players' status "spot"). */
  spotUncertaintyUnknown: boolean;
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

/**
 * Starts of one player's drawn movements (#79). The starts found within ±`startWindowS` of any of the
 * movements are attributed in time order: each movement, in order of its drawn start, takes the
 * earliest start in its own window that comes after the start attributed to the previous movement.
 * One acceleration therefore never counts as the start of two movements; a genuine second start
 * (which needs the player to stand again for `startWindowS`) can be attributed to a later one.
 */
export function attributeStarts(
  track: Track,
  actions: readonly { startS: number }[],
  snapMs: number,
  params: ExecutionParams = EXECUTION_PARAMS,
): { startedS: number | null; startEvidence: ActionComparison["startEvidence"] }[] {
  const w = params.startWindowS * 1000;
  const out = actions.map(() => ({ startedS: null as number | null, startEvidence: "none" as ActionComparison["startEvidence"] }));
  if (actions.length === 0) return out;
  const order = actions.map((_, k) => k).sort((a, b) => actions[a]!.startS - actions[b]!.startS || a - b);
  const plannedMs = (k: number) => snapMs + actions[k]!.startS * 1000;
  const all = startsOf(track, plannedMs(order[0]!) - w, plannedMs(order[order.length - 1]!) + w, params);
  let last = -Infinity;
  for (const k of order) {
    const p = plannedMs(k);
    const st = all.find((t) => t > last && t >= p - w && t <= p + w);
    if (st !== undefined) {
      last = st;
      out[k] = { startedS: (st - snapMs) / 1000, startEvidence: "start" };
      continue;
    }
    const v = speedAt(track, p, params.nearestS);
    out[k] = { startedS: null, startEvidence: v !== null && v > params.stillMps ? "moving" : "none" };
  }
  return out;
}

/** The stored speed nearest tMs within `withinS`, or null. */
function speedAt(track: Track, tMs: number, withinS: number): number | null {
  const i = lowerBound(track.speed, tMs);
  let best: { t: number; v: number } | null = null;
  for (const j of [i - 1, i]) {
    const s = track.speed[j];
    if (s && Math.abs(s.t - tMs) <= withinS * 1000 && (!best || Math.abs(s.t - tMs) < Math.abs(best.t - tMs))) best = s;
  }
  return best ? best.v : null;
}

/**
 * Whether the comparison shows a start near the snap (#79): of the compared routes and blocks drawn to
 * start at the snap (drawn start at most 0.5 s, players in motion left out, as `snapStarters` counts them), how many had a start
 * attributed within ±`startWindowS` of the snap. Movements drawn later never count: a delayed route
 * that starts on time says nothing about the snap. `tested` 0 means this rep cannot test it.
 */
export function snapStartCheck(c: ExecutionComparison, params: Pick<ExecutionParams, "startWindowS"> = EXECUTION_PARAMS): { tested: number; startedNearSnap: number } {
  const acts = c.players
    .filter((p) => p.status === "compared" && !p.actions.some((a) => a.kind === "motion"))
    .flatMap((p) => p.actions.filter((a) => a.kind !== "motion" && a.samples > 0 && a.plannedStartS <= 0.5));
  return { tested: acts.length, startedNearSnap: acts.filter((a) => a.startedS !== null && Math.abs(a.startedS) <= params.startWindowS).length };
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
  // A fitted spot with an unknown error is not an exact origin: never add 0 for it (#67).
  const spotUnknown = rep.spotSource === "fitted" && spotUnc === null;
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
    // Accuracy and cadence of the positions compared, not of the samples read around them (#66).
    const acc = accuracyOf(inWin);
    base.medianAccM = acc.medianAccM;
    base.intervalS = acc.intervalS;
    base.recorded = inWin.map((p) => ({ t: (p.t - rep.snapMs) / 1000, x: p.x, y: p.y }));
    if (inWin.length === 0) return { ...base, status: "no-data" };
    const r0 = positionAt(tr, rep.snapMs, params.nearestS);
    base.alignment.recorded = r0 ? { x: r0.x, y: r0.y } : null;
    if (!accuracyPermits(acc.medianAccM, params)) return { ...base, status: "accuracy" };
    if (spotUnknown) return { ...base, status: "spot" };
    const u = acc.medianAccM! + (spotUnc ?? 0);
    base.status = "compared";
    base.uncertaintyM = u;
    if (r0) {
      const v = toPlayVector(r0.x - plannedAlign.x, r0.y - plannedAlign.y, rep.dir);
      base.alignment = { ...base.alignment, distanceM: Math.hypot(r0.x - plannedAlign.x, r0.y - plannedAlign.y), alongM: v.along, acrossM: v.across };
    }
    const mine = timing.actions.filter((a) => a.playerId === pl.id);
    const starts = attributeStarts(tr, mine, rep.snapMs, params);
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
      // Started moving: a start within ±1 s of the planned start, each start attributed once (#79).
      const { startedS, startEvidence } = starts[k]!;
      // Each drawn point, in order: the closest recorded position strictly after the previous point's
      // (whether or not that point was reached). None left: no evidence (closestM null), not a miss.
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
        // The next point's closest approach must come strictly later, reached or not: approaches stay in
        // route order after a miss, and one fix never serves two points (#68).
        afterMs = best.t + 1;
        points.push({ index: i - 1, planned: q, plannedS, closestM: bestD, closestS: (best.t - rep.snapMs) / 1000, alongM: v.along, acrossM: v.across, reached });
      }
      return {
        actionId: a.actionId,
        kind: a.kind,
        plannedStartS: a.startS,
        plannedEndS: a.endS,
        startedS,
        startEvidence,
        pathMedianM: median(ds),
        pathP90M: quantile([...ds].sort((x, y) => x - y), 0.9),
        samples: pts.length,
        points,
      };
    });
    return base;
  });
  return { version: EXECUTION_VERSION, fromS: win.fromS, toS: win.toS, spotSource: rep.spotSource, spotUncertaintyM: spotUnc, spotUncertaintyUnknown: spotUnknown, players };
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
  /**
   * Devices that started moving together, and devices with data (speed or position) within
   * `startWindowS` of the snap, the starters included (`started ≤ of`, #78); null for a time given by
   * the coach. Timing evidence only: `devicesAtSnap` says which of them have a position to match.
   */
  started: number | null;
  of: number | null;
  /**
   * Who wore which device, where the ball was and which way the offense went, as the positions suggest.
   * Null when the evidence is not enough for an automatic match (fewer than two devices at the snap, or
   * none near a drawn player): `devicesAtSnap` then says whether a manual match is possible (#76).
   */
  suggestion: AssignmentSuggestion | null;
  /** Devices with a stored position at the snap (within `nearestS`): the ones that can be matched by hand. */
  devicesAtSnap: string[];
}

/** Devices with a stored position within `nearestS` of the snap, in the order given. */
export function devicesAt(tracks: readonly Track[], snapMs: number, params: ExecutionParams = EXECUTION_PARAMS): string[] {
  return tracks.filter((t) => positionAt(t, snapMs, params.nearestS) !== null).map((t) => t.deviceId);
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
  /** The telemetry read reached its sample limit (snaps after `searchedTo` were not looked for). */
  truncated: boolean;
  /**
   * Audit #82: the search did not cover the whole range: more than `PLAY_REP_LIMITS.snaps` snaps were found (only
   * the first are listed), or the sample limit cut the read. Exactly 40 snaps in a fully searched range is false.
   */
  moreSnaps: boolean;
  /** The range was searched for snaps up to (not including) this time; null with `at`. */
  searchedTo: string | null;
  /**
   * With `moreSnaps`: search again from here (to the same end) for the rest. Null when the sample limit leaves
   * nothing searchable: choose a shorter range.
   */
  continueFrom: string | null;
}

export const PLAY_REP_LIMITS = { repsPerSession: 500, labelChars: 80, suggestRangeS: 30 * 60, snaps: 40 } as const;
