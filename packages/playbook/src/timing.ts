import type { PlayAction, PlayDoc, PlayPoint } from "./play";

/**
 * Animation of the intended movement (P06-M03).
 *
 * Time is in seconds from the snap (t = 0). Each action moves along its path at its
 * planned constant speed after its planned delay. A player's motions run one after
 * another and end exactly at the snap; their routes and blocks start at the snap and
 * run one after another. Players without an action at time t stand where their last
 * action ended. This is a drawing of the plan, not a prediction of how anyone moves.
 */

export interface ActionTiming {
  actionId: string;
  playerId: string;
  kind: PlayAction["kind"];
  /** When the wait before the action starts, s from the snap. */
  waitS: number;
  /** When movement starts and ends, s from the snap. */
  startS: number;
  endS: number;
  /** The path including its starting point. */
  path: PlayPoint[];
  lengthM: number;
}

export interface PlayTiming {
  actions: ActionTiming[];
  /** First and last moment anything moves; startS ≤ 0 ≤ endS. */
  startS: number;
  endS: number;
}

const dist = (a: PlayPoint, b: PlayPoint) => Math.hypot(b.x - a.x, b.y - a.y);

export function pathLength(path: readonly PlayPoint[]): number {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += dist(path[i - 1]!, path[i]!);
  return s;
}

/** The point at distance `s` along `path` (clamped to its ends). */
export function pointAlong(path: readonly PlayPoint[], s: number): PlayPoint {
  if (path.length === 0) throw new Error("empty path");
  if (s <= 0) return path[0]!;
  let left = s;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const d = dist(a, b);
    if (left <= d) {
      const f = d === 0 ? 0 : left / d;
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
    left -= d;
  }
  return path[path.length - 1]!;
}

export function playTiming(doc: PlayDoc): PlayTiming {
  const out: ActionTiming[] = [];
  for (const p of doc.players) {
    const mine = doc.actions.filter((a) => a.playerId === p.id);
    let at: PlayPoint = { x: p.x, y: p.y };
    const motions = mine.filter((a) => a.kind === "motion");
    const rest = mine.filter((a) => a.kind !== "motion");
    // Motions end at the snap: their total duration sets when the first one starts.
    let pre = 0;
    {
      let q = at;
      for (const a of motions) {
        const path = [q, ...a.points];
        pre += a.delayS + pathLength(path) / a.speedMps;
        q = path[path.length - 1]!;
      }
    }
    let t = -pre;
    for (const a of motions) {
      const path = [at, ...a.points];
      const len = pathLength(path);
      const startS = t + a.delayS;
      const endS = startS + len / a.speedMps;
      out.push({ actionId: a.id, playerId: p.id, kind: a.kind, waitS: t, startS, endS, path, lengthM: len });
      t = endS;
      at = path[path.length - 1]!;
    }
    t = 0;
    for (const a of rest) {
      const path = [at, ...a.points];
      const len = pathLength(path);
      const startS = t + a.delayS;
      const endS = startS + len / a.speedMps;
      out.push({ actionId: a.id, playerId: p.id, kind: a.kind, waitS: t, startS, endS, path, lengthM: len });
      t = endS;
      at = path[path.length - 1]!;
    }
  }
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  for (const a of out) {
    a.waitS = r(a.waitS);
    a.startS = r(a.startS);
    a.endS = r(a.endS);
  }
  return {
    actions: out,
    startS: Math.min(0, ...out.map((a) => a.waitS)),
    endS: Math.max(0, ...out.map((a) => a.endS)),
  };
}

/** Where every player is at time t (s from the snap), by player id. */
export function positionsAt(doc: PlayDoc, timing: PlayTiming, t: number): Map<string, PlayPoint> {
  const pos = new Map<string, PlayPoint>(doc.players.map((p) => [p.id, { x: p.x, y: p.y }]));
  for (const a of timing.actions) {
    // Actions are in order per player, so a later one overrides an earlier one once it has begun.
    if (t < a.waitS) continue;
    if (t <= a.startS) pos.set(a.playerId, a.path[0]!);
    else if (t >= a.endS) pos.set(a.playerId, a.path[a.path.length - 1]!);
    else pos.set(a.playerId, pointAlong(a.path, (a.lengthM * (t - a.startS)) / (a.endS - a.startS)));
  }
  return pos;
}

/** Where an action starts: the player's alignment, or the end of their previous action. */
export function actionStart(doc: PlayDoc, actionId: string): PlayPoint | null {
  const a = doc.actions.find((x) => x.id === actionId);
  if (!a) return null;
  const p = doc.players.find((x) => x.id === a.playerId);
  if (!p) return null;
  const mine = doc.actions.filter((x) => x.playerId === a.playerId);
  const ordered = [...mine.filter((x) => x.kind === "motion"), ...mine.filter((x) => x.kind !== "motion")];
  let at: PlayPoint = { x: p.x, y: p.y };
  for (const x of ordered) {
    if (x.id === actionId) return at;
    at = x.points[x.points.length - 1]!;
  }
  return at;
}
