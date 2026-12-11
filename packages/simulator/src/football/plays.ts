import type { P } from "./world";
import { rel, yd } from "./geometry";

/**
 * Formations, routes and coverages for the synthetic scenarios, written in
 * yards relative to the ball (docs/football-movement.md §4). They are common,
 * simplified textbook shapes, not a playbook, and they ignore many details
 * (splits by down and distance, motion, audibles, techniques).
 */

export type Position = "QB" | "RB" | "FB" | "WR" | "TE" | "OL" | "DL" | "LB" | "CB" | "S";

/** Offensive slots a formation fills. */
export type OffSlot = "LT" | "LG" | "C" | "RG" | "RT" | "QB" | "RB" | "FB" | "TE" | "X" | "Y" | "Z" | "H";

export interface Formation {
  name: string;
  /** Personnel, e.g. "21" = 2 backs, 1 tight end. */
  personnel: string;
  /** Slot → [yards behind the line of scrimmage, yards across (+ toward +y)]. */
  spots: Partial<Record<OffSlot, [number, number]>>;
}

const LINE: Partial<Record<OffSlot, [number, number]>> = {
  LT: [0.4, -2.4],
  LG: [0.4, -1.2],
  C: [0.4, 0],
  RG: [0.4, 1.2],
  RT: [0.4, 2.4],
};

/** Players whose depth is ≤ this many yards are "on the line" in our checks. */
export const ON_LINE_MAX_YD = 0.6;

export const FORMATIONS: Formation[] = [
  {
    name: "I-formation",
    personnel: "21",
    spots: { ...LINE, TE: [0.4, 3.6], X: [0.4, -12], Z: [1.2, 11], QB: [1, 0], FB: [4, 0], RB: [7, 0] },
  },
  {
    name: "Shotgun doubles (2×2)",
    personnel: "11",
    spots: { ...LINE, X: [0.4, -13], H: [1.2, -7], Z: [0.4, 13], TE: [1.2, 4], QB: [5, 0], RB: [5, 1.5] },
  },
  {
    name: "Shotgun trips right (3×1)",
    personnel: "11",
    spots: { ...LINE, X: [0.4, -13], TE: [0.4, 3.6], H: [1.2, 8], Z: [1.2, 13], QB: [5, 0], RB: [5, -1.5] },
  },
  {
    name: "Singleback",
    personnel: "11",
    spots: { ...LINE, X: [0.4, -12], TE: [0.4, 3.6], H: [1.2, -6], Z: [1.2, 11], QB: [1, 0], RB: [6, 0] },
  },
];

/** Which roster position fills each slot. */
export const SLOT_POSITION: Record<OffSlot, Position> = {
  LT: "OL", LG: "OL", C: "OL", RG: "OL", RT: "OL", QB: "QB", RB: "RB", FB: "FB", TE: "TE", X: "WR", Y: "TE", Z: "WR", H: "WR",
};

export type DefSlot = "LE" | "LDT" | "RDT" | "RE" | "SAM" | "MIKE" | "WILL" | "LCB" | "RCB" | "FS" | "SS";

export type Coverage = "Cover 1" | "Cover 2" | "Cover 3" | "Cover 4";
export const COVERAGES: Coverage[] = ["Cover 1", "Cover 2", "Cover 3", "Cover 4"];

/**
 * 4-3 alignment, in yards beyond the line of scrimmage (negative "back"), with
 * corners over the widest receivers and safeties by coverage: two high for
 * Cover 2 and Cover 4, one high for Cover 1 and Cover 3.
 */
export function defensiveSpots(ball: P, coverage: Coverage, widest: { left: number; right: number }): Record<DefSlot, P> {
  const twoHigh = coverage === "Cover 2" || coverage === "Cover 4";
  const cbDepth = coverage === "Cover 2" || coverage === "Cover 1" ? 5 : 7;
  return {
    LE: rel(ball, -1, -3.6),
    LDT: rel(ball, -1, -1),
    RDT: rel(ball, -1, 1.2),
    RE: rel(ball, -1, 3.6),
    SAM: rel(ball, -4.5, 4.5),
    MIKE: rel(ball, -4.5, 0),
    WILL: rel(ball, -4.5, -4.5),
    LCB: { x: ball.x + yd(cbDepth), y: widest.left + yd(1) },
    RCB: { x: ball.x + yd(cbDepth), y: widest.right - yd(1) },
    FS: twoHigh ? rel(ball, -12, -8) : rel(ball, -13, 0),
    SS: twoHigh ? rel(ball, -12, 8) : rel(ball, -7, 6),
  };
}

/**
 * Zone landmarks after the snap, in yards relative to the ball. Simplified from
 * the usual Cover 2 / 3 / 4 descriptions (docs §4). In Cover 1 the corners, the
 * strong safety and two linebackers play man and are not listed here.
 */
export function zoneLandmarks(ball: P, coverage: Coverage, fieldWidthM: number): Partial<Record<DefSlot, P>> {
  const sideline = (side: -1 | 1, inset: number) => (side < 0 ? yd(inset) : fieldWidthM - yd(inset));
  const at = (depth: number, y: number): P => ({ x: ball.x + yd(depth), y });
  switch (coverage) {
    case "Cover 2":
      return {
        LCB: at(6, sideline(-1, 8)), RCB: at(6, sideline(1, 8)),
        FS: at(18, fieldWidthM * 0.25), SS: at(18, fieldWidthM * 0.75),
        WILL: at(10, ball.y - yd(8)), MIKE: at(12, ball.y), SAM: at(10, ball.y + yd(8)),
      };
    case "Cover 3":
      return {
        LCB: at(16, sideline(-1, 9)), RCB: at(16, sideline(1, 9)), FS: at(17, fieldWidthM / 2),
        SS: at(8, sideline(1, 12)), WILL: at(8, sideline(-1, 12)), MIKE: at(10, ball.y), SAM: at(10, ball.y + yd(5)),
      };
    case "Cover 4":
      return {
        LCB: at(14, sideline(-1, 10)), RCB: at(14, sideline(1, 10)),
        FS: at(14, ball.y - yd(6)), SS: at(14, ball.y + yd(6)),
        WILL: at(8, sideline(-1, 14)), MIKE: at(9, ball.y), SAM: at(8, sideline(1, 14)),
      };
    case "Cover 1":
      return { FS: at(16, fieldWidthM / 2), MIKE: at(5, ball.y) };
  }
}

export type RouteName = "hitch" | "slant" | "out" | "in" | "curl" | "comeback" | "corner" | "post" | "go" | "flat" | "wheel";
export const ROUTES: RouteName[] = ["hitch", "slant", "out", "in", "curl", "comeback", "corner", "post", "go"];

/**
 * A route as waypoints in yards: [downfield, toward the sideline the receiver is
 * nearer to (negative = inside)], relative to the receiver's alignment, plus how
 * sharp each break is (fraction of top speed to carry into the next leg).
 */
const ROUTE_LEGS: Record<RouteName, [number, number, number][]> = {
  hitch: [[5, 0, 0], [4, 0, 0]],
  slant: [[2, 0, 0.9], [8, -7, 1]],
  out: [[10, 0, 0.35], [10, 9, 1]],
  in: [[12, 0, 0.35], [12, -12, 1]],
  curl: [[12, 0, 0], [10.5, -1.5, 0]],
  comeback: [[15, 0, 0], [12, 3, 0]],
  corner: [[12, 0, 0.6], [24, 10, 1]],
  post: [[12, 0, 0.6], [26, -9, 1]],
  go: [[35, 0.5, 1]],
  flat: [[1.5, 4, 0.8], [3, 12, 1]],
  wheel: [[1.5, 5, 0.7], [6, 10, 0.8], [30, 11, 1]],
};

/** Routes stay this far inside the sidelines, leaving room to slow down. */
const ROUTE_SIDELINE_M = 4;

export interface RouteLeg {
  to: P;
  /** 0 = stop at this point; otherwise the fraction of route speed carried through it. */
  carry: number;
}

/** Waypoints in field metres for a receiver at `start`; `outside` is +1 if the nearer sideline is at +y. */
export function routeLegs(name: RouteName, start: P, outside: 1 | -1, fieldWidthM: number): RouteLeg[] {
  return ROUTE_LEGS[name].map(([down, side, carry]) => ({
    to: { x: start.x + yd(down), y: Math.min(fieldWidthM - ROUTE_SIDELINE_M, Math.max(ROUTE_SIDELINE_M, start.y + outside * yd(side))) },
    carry,
  }));
}
