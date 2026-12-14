import { FIELD_WIDTH_M } from "@kinetics/field";
import { seededRandom } from "../motion";
import { physiologyFor } from "../physiology";
import {
  BALL_SPEED_MPS,
  JOG_MPS,
  REACTION_S,
  WALK_MPS,
  physiqueFor,
} from "./params";
import {
  COVERAGES,
  FORMATIONS,
  ROUTES,
  SLOT_POSITION,
  defensiveSpots,
  routeLegs,
  zoneLandmarks,
  type Coverage,
  type DefSlot,
  type Formation,
  type OffSlot,
  type Position,
  type RouteName,
} from "./plays";
import {
  FIELD_LENGTH_M,
  GOAL_RIGHT_X,
  MIDDLE_Y,
  HASH_NEAR_Y,
  HASH_FAR_Y,
  benchSpot,
  clampToField,
  rel,
  spotY,
  yardLineX,
  yd,
} from "./geometry";
import { applyMember, castSlots, type TeamMember } from "./team";
import { World, type Order, type P, type Physique } from "./world";
import type { PlayDoc } from "@kinetics/playbook";
import { playReps } from "./playreps";

export interface ScenarioAthlete {
  position: Position;
  /** Jersey number, when the athlete comes from a virtual team (P03-M04). */
  number?: number;
  /** The team member's stable id, when the athlete comes from a team whose members have one (audit #272). */
  memberId?: string;
  /** True when the scenario needed a position the team does not have and generated this athlete. */
  filler?: boolean;
  /** e.g. "Synthetic WR 2". */
  label: string;
  /** What this athlete does in the scenario (CLI output). */
  role: string;
  /** For scenarios with two sides (7-on-7, scrimmage): which side this athlete is on (P04-M01). */
  side?: "offense" | "defense";
}

export type ScenarioEvent =
  | {
      t: number;
      kind: "snap";
      play: string;
      formation?: string;
      coverage?: Coverage;
      ball: P;
      /** Athlete indexes on the field for each side at the snap. */
      offense: number[];
      defense: number[];
    }
  | { t: number; kind: "throw"; to: number; catchAt: P; complete: boolean }
  | { t: number; kind: "whistle"; gainYd: number }
  | { t: number; kind: "substitution"; in: number; out: number }
  | { t: number; kind: "sprint"; athlete: number; fromX: number; distanceM: number };

export interface Scenario {
  name: string;
  athletes: ScenarioAthlete[];
  physiques: Physique[];
  world: World;
  events: ScenarioEvent[];
  /** Athletes that are substitutes at the start (in the team area). */
  bench: number[];
}

export interface ScenarioOptions {
  seed: number;
  /** Length of the scenario in seconds (it ends at the first natural break after this). */
  durationS: number;
  /** Number of athletes, for drills that take any number. */
  athletes?: number;
  /**
   * A virtual team (P03-M04). Slots are filled by position, in team order; a slot the team
   * cannot fill gets a generated filler. Warm-up and conditioning take the whole team.
   */
  cast?: TeamMember[];
  /** The drawn play, for the "play" scenario (P06-M04). */
  play?: PlayDoc;
}

type Rand = () => number;
const between = (r: Rand, [lo, hi]: readonly [number, number]) => lo + (hi - lo) * r();
const pick = <T,>(r: Rand, xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
const go = (to: P, speed: number, stop = true): Order => ({ kind: "go", to, speed, stop });
const waitUntil = (until: number): Order => ({ kind: "wait", until });
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

/** Build a squad: positions in order, each with an individual seeded physique. */
function squad(positions: Position[], rand: Rand, cast?: TeamMember[]) {
  const counts: Partial<Record<Position, number>> = {};
  const members = cast ? castSlots(positions, cast) : positions.map(() => null);
  const athletes: ScenarioAthlete[] = positions.map((position, i) => {
    counts[position] = (counts[position] ?? 0) + 1;
    const m = members[i];
    if (m) return { position, label: m.name, role: position, number: m.number, ...(m.id !== undefined ? { memberId: m.id } : {}) };
    return { position, label: `Synthetic ${position} ${counts[position]}`, role: position, ...(cast ? { filler: true } : {}) };
  });
  // Draws happen whether or not a team member overrides them, so a team never shifts the random streams.
  const physiques = positions.map((p) => physiqueFor(p, rand));
  // Physiology has its own random stream (seeded by one draw), so its draws do not shift the movement draws.
  const prand = seededRandom(Math.floor(rand() * 2 ** 31) + 1);
  positions.forEach((p, i) => {
    physiques[i]!.physiology = physiologyFor(p === "OL" || p === "DL", prand);
    const m = members[i];
    if (m) physiques[i] = applyMember(physiques[i]!, m);
  });
  return { athletes, physiques };
}

/** Positions for drills that take any squad: the whole team when there is one. */
const openPositions = (o: ScenarioOptions, n: number) => (o.cast ? o.cast.map((m) => m.position) : mixedPositions(n));

/** Positions that run the receiver-routes drill (a team's other players sit it out). */
const ROUTE_POSITIONS: Position[] = ["QB", "WR", "TE", "RB", "FB"];

/** Mixed squad for team drills: skill players first, then bigs. */
function mixedPositions(n: number): Position[] {
  const cycle: Position[] = ["WR", "CB", "RB", "LB", "OL", "DL", "S", "TE", "QB", "WR", "CB", "OL", "DL", "LB", "S", "RB", "WR", "OL", "DL", "TE", "CB", "LB"];
  return Array.from({ length: n }, (_, i) => cycle[i % cycle.length]!);
}

/** Routes with carries turned into orders. */
function routeOrders(legs: ReturnType<typeof routeLegs>, from: P, speed: number): Order[] {
  const orders: Order[] = [];
  let prev = from;
  for (const leg of legs) {
    if (leg.carry >= 1) orders.push(go(leg.to, speed, false));
    else if (leg.carry === 0) orders.push(go(leg.to, speed, true));
    else {
      // Run most of the leg at speed, then slow into the break.
      const d = dist(prev, leg.to);
      const f = Math.max(0, 1 - yd(3) / Math.max(d, 1e-6));
      orders.push(go({ x: prev.x + (leg.to.x - prev.x) * f, y: prev.y + (leg.to.y - prev.y) * f }, speed, false));
      orders.push(go(leg.to, speed * leg.carry, false));
    }
    prev = leg.to;
  }
  // After the route: turn upfield and pull up, as after a catch, instead of running on.
  orders.push(go(clampToField({ x: prev.x + yd(5), y: prev.y }, 3), speed, true));
  return orders;
}

// ---------------------------------------------------------------------------
// Warm-up: lines across the field. Jog, shuffle pace, then build-up runs.
// ---------------------------------------------------------------------------
export function warmup(o: ScenarioOptions): Scenario {
  const rand = seededRandom(o.seed * 7919 + 1);
  const n = o.cast?.length ?? o.athletes ?? 22;
  const { athletes, physiques } = squad(openPositions(o, n), rand, o.cast);
  const lanes = 5;
  const laneX = (i: number) => yardLineX(30) + (i % lanes) * yd(4);
  const near = 2;
  const far = FIELD_WIDTH_M - 2;
  const start = athletes.map((_, i) => ({ x: laneX(i), y: near + Math.floor(i / lanes) * 1.5 }));
  const w = new World(start.map((at, i) => ({ at, phys: physiques[i]! })));
  athletes.forEach((a) => (a.role = "warm-up lines"));
  const waves = Math.ceil(n / lanes);
  const wave = (i: number) => Math.floor(i / lanes);
  const events: ScenarioEvent[] = [];

  // Stand in lines (stretching is not modelled), then the drills.
  w.run(Math.min(45, o.durationS / 10));
  const drills: { speed: (i: number) => number; back: "run" | "walk"; name: string }[] = [
    { name: "jog", speed: () => JOG_MPS, back: "run" },
    { name: "shuffle pace", speed: () => 2.2, back: "run" },
    { name: "build-up 60%", speed: (i) => 0.6 * physiques[i]!.vmax, back: "walk" },
    { name: "build-up 75%", speed: (i) => 0.75 * physiques[i]!.vmax, back: "walk" },
    { name: "build-up 90%", speed: (i) => 0.9 * physiques[i]!.vmax, back: "walk" },
  ];
  let side = 0; // 0 = at the near sideline
  let k = 0;
  while (w.t < o.durationS) {
    const d = drills[Math.min(k, drills.length - 1)]!;
    for (let leg = 0; leg < 2 && w.t < o.durationS + 60; leg++) {
      const t0 = w.t;
      const toY = side === 0 ? far : near;
      const walk = leg === 1 && d.back === "walk";
      for (let i = 0; i < n; i++) {
        // Wave by wave, 3 s apart; queue behind the line on the far side.
        const behind = wave(i) * 1.5;
        const target = { x: laneX(i), y: side === 0 ? toY - behind : toY + behind };
        w.order(i, waitUntil(t0 + wave(i) * 3), go(clampToField(target, 0.5), walk ? WALK_MPS : d.speed(i)));
      }
      w.settle(240);
      side = 1 - side;
      w.run(between(rand, [8, 15])); // rest at the line
    }
    k++;
    if (k >= drills.length) k = 2; // repeat build-ups
  }
  void waves;
  return { name: "warmup", athletes, physiques, world: w, events, bench: [] };
}

// ---------------------------------------------------------------------------
// Conditioning: gassers (four widths of the field) and 40-yard sprints.
// ---------------------------------------------------------------------------
export function conditioning(o: ScenarioOptions): Scenario {
  const rand = seededRandom(o.seed * 7919 + 2);
  const n = o.cast?.length ?? o.athletes ?? 22;
  const { athletes, physiques } = squad(openPositions(o, n), rand, o.cast);
  athletes.forEach((a) => (a.role = "conditioning: gassers, 40-yard sprints"));
  const laneX = (i: number) => yardLineX(5) + i * yd(3.5);
  const near = 1.5;
  const far = FIELD_WIDTH_M - 1.5;
  const w = new World(athletes.map((_, i) => ({ at: { x: laneX(i), y: near }, phys: physiques[i]! })));
  const events: ScenarioEvent[] = [];
  const gassers = Math.max(1, Math.round(o.durationS / 2 / 120));
  w.run(20);
  for (let g = 0; g < gassers && w.t < o.durationS; g++) {
    for (let i = 0; i < n; i++) {
      const s = between(rand, [0.68, 0.78]) * physiques[i]!.vmax;
      const y = (k: number) => (k % 2 === 0 ? far : near);
      w.order(i, go({ x: laneX(i), y: y(0) }, s), go({ x: laneX(i), y: y(1) }, s), go({ x: laneX(i), y: y(2) }, s), go({ x: laneX(i), y: y(3) }, s));
    }
    w.settle(180);
    // Rest: walk a little, then stand.
    for (let i = 0; i < n; i++) w.order(i, go({ x: laneX(i), y: near + 3 }, WALK_MPS), go({ x: laneX(i), y: near }, WALK_MPS));
    w.run(between(rand, [60, 90]));
  }
  // 40-yard sprints, lanes along the field from the goal line.
  const laneY = (i: number) => 3 + (i % 12) * 3.6;
  const startX = (i: number) => yardLineX(0) - Math.floor(i / 12) * yd(3);
  for (let i = 0; i < n; i++) w.order(i, go({ x: startX(i), y: laneY(i) }, WALK_MPS));
  w.settle(120);
  while (w.t < o.durationS) {
    const t0 = w.t + 5;
    for (let i = 0; i < n; i++) {
      const sx = startX(i);
      const begin = t0 + Math.floor(i / 12) * 8;
      events.push({ t: begin, kind: "sprint", athlete: i, fromX: sx, distanceM: yd(40) });
      w.order(
        i,
        waitUntil(begin),
        go({ x: sx + yd(40), y: laneY(i) }, physiques[i]!.vmax, false),
        go({ x: sx + yd(52), y: laneY(i) }, physiques[i]!.vmax, true),
        go({ x: sx, y: laneY(i) }, WALK_MPS),
      );
    }
    w.settle(240);
    w.run(between(rand, [10, 20]));
  }
  return { name: "conditioning", athletes, physiques, world: w, events, bench: [] };
}

// ---------------------------------------------------------------------------
// Receiver routes on air: three lines of receivers, a quarterback dropping back.
// ---------------------------------------------------------------------------
export function routes(o: ScenarioOptions): Scenario {
  const rand = seededRandom(o.seed * 7919 + 3);
  const fromTeam = o.cast?.filter((m) => ROUTE_POSITIONS.includes(m.position)).map((m) => m.position);
  const n = Math.max(4, fromTeam?.length ?? o.athletes ?? 12);
  const positions: Position[] = fromTeam && fromTeam.includes("QB") && fromTeam.length >= 4
    ? ["QB", ...fromTeam.filter((p, i) => i !== fromTeam.indexOf("QB"))]
    : ["QB", ...Array.from({ length: n - 1 }, (_, i): Position => (["WR", "WR", "TE", "WR", "RB", "WR", "QB"] as Position[])[i % 7]!)];
  const { athletes, physiques } = squad(positions, rand, o.cast);
  const ball: P = { x: yardLineX(35), y: MIDDLE_Y };
  const qbs = positions.map((p, i) => (p === "QB" ? i : -1)).filter((i) => i >= 0);
  const receivers = positions.map((p, i) => (p === "QB" ? -1 : i)).filter((i) => i >= 0);
  const lineStart: P[] = [rel(ball, 0.4, -12), rel(ball, 1, 5), rel(ball, 0.4, 12)];
  const lines: number[][] = [[], [], []];
  receivers.forEach((r, k) => lines[k % 3]!.push(r));
  const slot = (line: number, k: number): P => ({ x: lineStart[line]!.x - yd(1.5) * k, y: lineStart[line]!.y });
  const start: P[] = athletes.map(() => ({ x: 0, y: 0 }));
  lines.forEach((l, li) => l.forEach((r, k) => (start[r] = slot(li, k))));
  qbs.forEach((q, k) => (start[q] = rel(ball, 1 + k * 2, -2 * k)));
  athletes.forEach((a, i) => (a.role = qbs.includes(i) ? "quarterback drops" : "receiver routes on air"));
  const w = new World(start.map((at, i) => ({ at, phys: physiques[i]! })));
  const events: ScenarioEvent[] = [];
  let rep = 0;
  w.run(10);
  while (w.t < o.durationS) {
    const qb = qbs[rep % qbs.length]!;
    const snapT = w.t + 1;
    const runners = lines.map((l) => l[0]).filter((r): r is number => r !== undefined);
    const steps = pick(rand, [3, 5] as const);
    const qbSpot = rel(ball, 1, 0);
    w.order(qb, go(qbSpot, JOG_MPS), waitUntil(snapT), go(rel(ball, steps === 3 ? 4 : 7, 0), 0.6 * physiques[qb]!.vmax));
    events.push({ t: snapT, kind: "snap", play: `routes on air (${steps}-step drop)`, ball, offense: [qb, ...runners], defense: [] });
    lines.forEach((l, li) => {
      const r = l[0];
      if (r === undefined) return;
      const outside: 1 | -1 = lineStart[li]!.y >= ball.y ? 1 : -1;
      const name: RouteName = athletes[r]!.position === "RB" ? pick(rand, ["flat", "wheel"] as const) : pick(rand, ROUTES);
      const legs = routeLegs(name, lineStart[li]!, outside, FIELD_WIDTH_M);
      w.order(r, go(lineStart[li]!, JOG_MPS), waitUntil(snapT), ...routeOrders(legs, lineStart[li]!, between(rand, [0.85, 0.95]) * physiques[r]!.vmax));
    });
    const throwT = snapT + (steps === 3 ? between(rand, [1.6, 2.0]) : between(rand, [2.4, 2.9]));
    w.runUntil(() => w.t >= throwT, 10);
    const target = pick(rand, runners);
    const tp = w.pos(target);
    const flight = dist(w.pos(qb), tp) / BALL_SPEED_MPS;
    const v = w.vel(target);
    events.push({ t: w.t, kind: "throw", to: target, catchAt: { x: tp.x + v.x * flight, y: tp.y + v.y * flight }, complete: true });
    w.settle(8, runners);
    // Jog back to the end of the line; everyone else moves up.
    lines.forEach((l, li) => {
      const r = l.shift();
      if (r === undefined) return;
      l.push(r);
      l.forEach((a, k) => {
        if (a === r) w.order(a, go(slot(li, k), JOG_MPS * 0.85));
        else w.order(a, go(slot(li, k), WALK_MPS));
      });
    });
    w.order(qb, go(rel(ball, 1 + (rep % qbs.length) * 2, -2 * (rep % qbs.length)), WALK_MPS));
    w.settle(30);
    w.run(between(rand, [4, 8]));
    rep++;
  }
  return { name: "routes", athletes, physiques, world: w, events, bench: [] };
}

// ---------------------------------------------------------------------------
// Team play machinery shared by 7-on-7, the coverage drill and the scrimmage.
// ---------------------------------------------------------------------------
interface PlayCtx {
  w: World;
  rand: Rand;
  athletes: ScenarioAthlete[];
  physiques: Physique[];
  events: ScenarioEvent[];
}

const vmaxOf = (c: PlayCtx, i: number) => c.physiques[i]!.vmax;
const reaction = (c: PlayCtx) => between(c.rand, REACTION_S);

/** Defenders' coverage orders at the snap. `man` maps defender → receiver for Cover 1. */
function coverageOrders(c: PlayCtx, ball: P, coverage: Coverage, def: Partial<Record<DefSlot, number>>, man: Partial<Record<DefSlot, number>>, snapT: number) {
  const marks = zoneLandmarks(ball, coverage, FIELD_WIDTH_M);
  for (const [slot, i] of Object.entries(def) as [DefSlot, number][]) {
    if (i === undefined) continue;
    const target = man[slot];
    if (coverage === "Cover 1" && target !== undefined) {
      // Man: mirror the receiver from slightly inside and deeper, after a reaction delay.
      // Leading by the reaction delay: the defender anticipates where the receiver is now.
      // The defender keeps his pre-snap cushion and closes it to about a yard over 2.5 s.
      const inside = c.w.pos(target).y > ball.y ? -1 : 1;
      const r = reaction(c);
      const start = { x: c.w.pos(i).x - c.w.pos(target).x, y: c.w.pos(i).y - c.w.pos(target).y };
      c.w.order(i, waitUntil(snapT), {
        kind: "chase", target, speed: 0.97 * vmaxOf(c, i), reactionS: r, leadS: r, until: snapT + 30,
        offset: { x: yd(1), y: inside * yd(1) }, cushion: { offset: start, from: snapT, closeS: 2.5 },
      });
    } else if (marks[slot]) {
      c.w.order(i, waitUntil(snapT + between(c.rand, [0.1, 0.3])), go(marks[slot]!, 0.7 * vmaxOf(c, i)));
    }
  }
}

/** After the ball is thrown or handed off, defenders break on the ball carrier. */
function pursue(c: PlayCtx, defenders: number[], carrier: number, from: number, until: number) {
  for (const d of defenders) {
    c.w.order(d, waitUntil(from + reaction(c)), { kind: "chase", target: carrier, speed: between(c.rand, [0.85, 0.97]) * vmaxOf(c, d), reactionS: 0.2, until, leadS: 0.6 });
  }
}

/** Run until a defender reaches the carrier (a "tackle"; contact is not modelled) or the carrier stops. */
function playOn(c: PlayCtx, carrier: number, defenders: number[], from: number, maxS: number) {
  let contact = false;
  c.w.runUntil(() => {
    if (c.w.t > from + 0.4 && defenders.some((d) => dist(c.w.pos(d), c.w.pos(carrier)) < 1.2)) contact = true;
    return contact || (c.w.t > from + 0.4 && c.w.idle(carrier));
  }, maxS);
  // The play goes on for a moment after contact before the whistle (the carrier is brought down).
  if (contact) {
    c.w.order(carrier, waitUntil(c.w.t + 2));
    c.w.run(between(c.rand, [1.5, 2.5]));
  }
}

/** Whistle: everyone on the field slows to a stop. */
function whistle(c: PlayCtx, ids: number[], gainYd: number) {
  c.events.push({ t: c.w.t, kind: "whistle", gainYd });
  for (const i of ids) c.w.order(i, waitUntil(c.w.t + between(c.rand, [1.5, 3])));
  c.w.settle(6, ids);
}

// ---------------------------------------------------------------------------
// 7-on-7 passing: QB, center, back, tight end and three receivers against
// two corners, two safeties and three linebackers.
// ---------------------------------------------------------------------------
export function passing(o: ScenarioOptions): Scenario {
  const rand = seededRandom(o.seed * 7919 + 4);
  const offSlots: OffSlot[] = ["C", "QB", "RB", "TE", "X", "Z", "H"];
  const defSlots: DefSlot[] = ["LCB", "RCB", "FS", "SS", "WILL", "MIKE", "SAM"];
  const positions: Position[] = [...offSlots.map((s) => SLOT_POSITION[s]), "CB", "CB", "S", "S", "LB", "LB", "LB"];
  const { athletes, physiques } = squad(positions, rand, o.cast);
  athletes.forEach((a, i) => {
    a.role = i < 7 ? `7-on-7 offense (${offSlots[i]})` : `7-on-7 defense (${defSlots[i - 7]})`;
    a.side = i < 7 ? "offense" : "defense";
  });
  const formation = FORMATIONS[1]!; // 2×2, no tackles
  let ball: P = { x: yardLineX(40), y: MIDDLE_Y };
  const offSpot = (s: OffSlot) => rel(ball, formation.spots[s]![0], formation.spots[s]![1]);
  const start = [...offSlots.map((s) => offSpot(s)), ...defSlots.map(() => rel(ball, -8, 0))];
  const w = new World(start.map((at, i) => ({ at, phys: physiques[i]! })));
  const c: PlayCtx = { w, rand, athletes, physiques, events: [] };
  const off = offSlots.map((_, i) => i);
  const defIdx = Object.fromEntries(defSlots.map((s, k) => [s, 7 + k])) as Record<DefSlot, number>;
  const def = defSlots.map((_, k) => 7 + k);
  const recv: Record<string, number> = { RB: 2, TE: 3, X: 4, Z: 5, H: 6 };
  let down = 0;
  w.run(5);
  while (w.t < o.durationS) {
    const coverage = pick(rand, COVERAGES);
    const widest = { left: offSpot("X").y, right: offSpot("Z").y };
    const dspots = defensiveSpots(ball, coverage, widest);
    // Line up: offense jogs to the formation, defense to its alignment.
    offSlots.forEach((s, i) => w.order(i, go(offSpot(s), JOG_MPS * 0.8)));
    defSlots.forEach((s) => w.order(defIdx[s], go(dspots[s], JOG_MPS * 0.8)));
    w.settle(40);
    const snapT = w.t + between(rand, [1, 2.5]);
    w.runUntil(() => w.t >= snapT - 1e-9, 5);
    c.events.push({ t: w.t, kind: "snap", play: "7-on-7 pass", formation: formation.name, coverage, ball, offense: off, defense: def });
    const steps = pick(rand, [3, 5] as const);
    w.order(1, go(rel(ball, steps === 3 ? 7 : 9, 0), 0.6 * vmaxOf(c, 1)));
    w.order(0, go(rel(ball, 1.5, 0), WALK_MPS));
    for (const [s, r] of Object.entries(recv)) {
      const st = w.pos(r);
      const outside: 1 | -1 = st.y >= ball.y ? 1 : -1;
      const name: RouteName = s === "RB" ? pick(rand, ["flat", "wheel"] as const) : pick(rand, ROUTES);
      w.order(r, ...routeOrders(routeLegs(name, st, outside, FIELD_WIDTH_M), st, between(rand, [0.85, 0.95]) * vmaxOf(c, r)));
    }
    coverageOrders(c, ball, coverage, defIdx, { LCB: recv.X, RCB: recv.Z, SS: recv.H, SAM: recv.TE, WILL: recv.RB }, w.t);
    const throwT = w.t + (steps === 3 ? between(rand, [1.7, 2.1]) : between(rand, [2.4, 3.0]));
    w.runUntil(() => w.t >= throwT - 1e-9, 5);
    const target = pick(rand, Object.values(recv));
    const flight = Math.max(0.4, dist(w.pos(1), w.pos(target)) / BALL_SPEED_MPS);
    const v = w.vel(target);
    const catchAt = clampToField({ x: w.pos(target).x + v.x * flight, y: w.pos(target).y + v.y * flight }, 1);
    const complete = rand() < 0.6;
    c.events.push({ t: w.t, kind: "throw", to: target, catchAt, complete });
    pursue(c, def, target, w.t, w.t + 15);
    w.run(flight);
    let gain = 0;
    if (complete) {
      const yac = between(rand, [0, 10]);
      w.order(target, go(clampToField({ x: w.pos(target).x + yd(yac), y: w.pos(target).y }, 1), 0.95 * vmaxOf(c, target)));
      playOn(c, target, def, w.t, 8);
      gain = (w.pos(target).x - ball.x) / yd(1);
    } else w.run(between(rand, [1, 2]));
    whistle(c, [...off, ...def], gain);
    down++;
    const next = complete && down < 4 ? Math.min(w.pos(target).x, yardLineX(85)) : ball.x;
    if (down >= 4 || next >= yardLineX(85)) {
      ball = { x: yardLineX(35 + Math.floor(rand() * 10)), y: pick(rand, [HASH_NEAR_Y, MIDDLE_Y, HASH_FAR_Y]) };
      down = 0;
    } else ball = { x: next, y: spotY(complete ? w.pos(target).y : ball.y) };
    // Back to the huddle / defensive meeting point between reps.
    off.forEach((i) => w.order(i, go(rel(ball, 7, (i - 3) * 1), WALK_MPS)));
    def.forEach((i) => w.order(i, go(rel(ball, -8, (i - 10) * 1), WALK_MPS)));
    w.settle(60);
    w.run(between(rand, [8, 15]));
  }
  return { name: "passing", athletes, physiques, world: w, events: c.events, bench: [] };
}

// ---------------------------------------------------------------------------
// Defensive coverage drill: zone drops by call, then break on the throw.
// ---------------------------------------------------------------------------
export function coverage(o: ScenarioOptions): Scenario {
  const rand = seededRandom(o.seed * 7919 + 5);
  const defSlots: DefSlot[] = ["LCB", "RCB", "FS", "SS", "WILL", "MIKE", "SAM"];
  const { athletes, physiques } = squad(["CB", "CB", "S", "S", "LB", "LB", "LB"], rand, o.cast);
  athletes.forEach((a, k) => (a.role = `coverage drill (${defSlots[k]})`));
  const ball: P = { x: yardLineX(30), y: MIDDLE_Y };
  const widest = { left: ball.y - yd(13), right: ball.y + yd(13) };
  const start = defensiveSpots(ball, "Cover 3", widest);
  const w = new World(defSlots.map((s, k) => ({ at: start[s], phys: physiques[k]! })));
  const c: PlayCtx = { w, rand, athletes, physiques, events: [] };
  const idx = Object.fromEntries(defSlots.map((s, k) => [s, k])) as Record<DefSlot, number>;
  const all = defSlots.map((_, k) => k);
  w.run(5);
  while (w.t < o.durationS) {
    const call = pick(rand, ["Cover 2", "Cover 3", "Cover 4"] as const);
    const spots = defensiveSpots(ball, call, widest);
    defSlots.forEach((s) => w.order(idx[s], go(spots[s], JOG_MPS * 0.8)));
    w.settle(40);
    w.run(between(rand, [1, 2]));
    c.events.push({ t: w.t, kind: "snap", play: "coverage drill", coverage: call, ball, offense: [], defense: all });
    coverageOrders(c, ball, call, idx, {}, w.t);
    w.run(between(rand, [2.4, 3.0]));
    // The coach "throws" to a point in front of the defense; everyone breaks on it.
    const point = clampToField({ x: ball.x + yd(between(rand, [5, 22])), y: ball.y + yd(between(rand, [-20, 20])) }, 2);
    c.events.push({ t: w.t, kind: "throw", to: -1, catchAt: point, complete: false });
    for (const k of all) {
      const near = defSlots[k]!;
      void near;
      w.order(k, waitUntil(w.t + reaction(c)), go({ x: point.x + between(rand, [-1.5, 1.5]), y: point.y + between(rand, [-1.5, 1.5]) }, between(rand, [0.85, 0.95]) * vmaxOf(c, k)));
    }
    w.settle(10);
    c.events.push({ t: w.t, kind: "whistle", gainYd: 0 });
    defSlots.forEach((s) => w.order(idx[s], go(spots[s], JOG_MPS * 0.7)));
    w.settle(40);
    w.run(between(rand, [15, 25]));
  }
  return { name: "coverage", athletes, physiques, world: w, events: c.events, bench: [] };
}

// ---------------------------------------------------------------------------
// 11-on-11 scrimmage with substitutes: runs and passes from four formations
// against a 4-3 with Cover 1/2/3/4, play clock between snaps, series, and
// substitutions from the team area.
// ---------------------------------------------------------------------------
export function scrimmage(o: ScenarioOptions): Scenario {
  const rand = seededRandom(o.seed * 7919 + 6);
  // Roster: offense (QB, RB, FB, TE, 3 WR, 5 OL + 1 spare OL, 1 spare WR), defense (11 + spare DL, LB, CB).
  const offRoster: Position[] = ["QB", "RB", "FB", "TE", "WR", "WR", "WR", "OL", "OL", "OL", "OL", "OL", "OL", "WR"];
  const defRoster: Position[] = ["DL", "DL", "DL", "DL", "LB", "LB", "LB", "CB", "CB", "S", "S", "DL", "LB", "CB"];
  const positions = [...offRoster, ...defRoster];
  const { athletes, physiques } = squad(positions, rand, o.cast);
  const O = (k: number) => k;
  const D = (k: number) => offRoster.length + k;
  // Who fills which slot now. Spares: OL 12, WR 13, DL D(11), LB D(12), CB D(13). The FB / WR 3 swap by formation.
  const offSlot: Partial<Record<OffSlot, number>> = { QB: O(0), RB: O(1), FB: O(2), TE: O(3), X: O(4), Z: O(5), H: O(6), LT: O(7), LG: O(8), C: O(9), RG: O(10), RT: O(11) };
  const defSlot: Record<DefSlot, number> = { LE: D(0), LDT: D(1), RDT: D(2), RE: D(3), WILL: D(4), MIKE: D(5), SAM: D(6), LCB: D(7), RCB: D(8), FS: D(9), SS: D(10) };
  const sparesOff = { OL: [O(12)], WR: [O(13)] as number[] };
  const sparesDef = { DL: [D(11)], LB: [D(12)], CB: [D(13)] };
  const benched = new Set<number>([O(12), O(13), D(11), D(12), D(13)]);
  athletes.forEach((a, i) => {
    a.role = i < offRoster.length ? "scrimmage offense" : "scrimmage defense";
    a.side = i < offRoster.length ? "offense" : "defense";
  });
  for (const i of benched) athletes[i]!.role += " (starts as a substitute)";

  let ball: P = { x: yardLineX(25), y: MIDDLE_Y };
  let formation: Formation = FORMATIONS[0]!;
  const spotOf = (f: Formation, s: OffSlot) => rel(ball, f.spots[s]![0], f.spots[s]![1]);
  const start: P[] = positions.map((_, i) => benchSpot(i));
  // Initial: FB out unless I-formation; H on field for 11 personnel.
  const onField = (f: Formation): OffSlot[] => (Object.keys(f.spots) as OffSlot[]);
  for (const s of onField(formation)) start[offSlot[s]!] = spotOf(formation, s);
  const dsp0 = defensiveSpots(ball, "Cover 3", { left: ball.y - yd(12), right: ball.y + yd(11) });
  for (const s of Object.keys(defSlot) as DefSlot[]) start[defSlot[s]] = dsp0[s];
  const w = new World(positions.map((_, i) => ({ at: start[i]!, phys: physiques[i]! })));
  const c: PlayCtx = { w, rand, athletes, physiques, events: [] };
  let benchK = 0;
  // The team area: beside the near sideline between the 25-yard lines (illustrative).
  const benchPos = (from: P): P => ({ x: Math.min(yardLineX(75), Math.max(yardLineX(25), from.x)) + ((benchK++ % 5) - 2) * 1.5, y: -3 });
  const sub = (inn: number, out: number) => {
    c.events.push({ t: w.t, kind: "substitution", in: inn, out });
    w.order(out, go(benchPos(w.pos(out)), JOG_MPS));
    benched.add(out);
    benched.delete(inn);
  };

  let down = 1;
  let toGo = 10;
  let series = 0;
  let lastFormation = formation;
  w.run(10);
  let lastWhistle = w.t;
  while (w.t < o.durationS) {
    formation = pick(rand, FORMATIONS);
    const cover = pick(rand, COVERAGES);
    // Personnel: the FB plays in 21 personnel, the third receiver (H) otherwise.
    if (formation.personnel !== lastFormation.personnel) {
      if (formation.personnel === "21") sub(offSlot.FB!, offSlot.H!);
      else sub(offSlot.H!, offSlot.FB!);
    }
    lastFormation = formation;
    const offIds = onField(formation).map((s) => offSlot[s]!);
    const defIds = Object.values(defSlot);
    // Huddle, then line up. The snap comes 22–34 s after the previous whistle, inside the
    // NFHS 40-second play clock (docs §3).
    const snapTarget = lastWhistle + between(rand, [22, 34]);
    const breakT = snapTarget - 10;
    const toHuddle = (i: number, spot: P) => {
      const d = dist(w.pos(i), spot);
      return go(spot, d > 30 ? 0.55 * vmaxOf(c, i) : d > 15 ? JOG_MPS : WALK_MPS);
    };
    offIds.forEach((i, k) => w.order(i, toHuddle(i, rel(ball, 7, (k - 5) * 0.8)), waitUntil(breakT)));
    defIds.forEach((i, k) => w.order(i, toHuddle(i, rel(ball, -6, (k - 5) * 0.8)), waitUntil(breakT)));
    w.runUntil(() => w.t >= breakT, 60);
    const widest = { left: spotOf(formation, "X").y, right: Math.max(...onField(formation).map((s) => spotOf(formation, s).y)) };
    const dsp = defensiveSpots(ball, cover, widest);
    for (const s of onField(formation)) w.order(offSlot[s]!, go(spotOf(formation, s), JOG_MPS * 0.75));
    for (const s of Object.keys(defSlot) as DefSlot[]) w.order(defSlot[s], go(dsp[s], JOG_MPS * 0.75));
    // Snap once everyone is set, never later than the play clock allows.
    const clock = lastWhistle + 39;
    w.settle(Math.max(0.5, clock - 1 - w.t), [...offIds, ...defIds]);
    const snapAt = Math.min(clock, Math.max(snapTarget, w.t + 1));
    w.runUntil(() => w.t >= snapAt - 1e-9, 40);
    const snapT = w.t;
    const pass = rand() < 0.45;
    const play = pass ? pick(rand, ["quick pass (3-step)", "dropback pass (5-step)"]) : pick(rand, ["inside run", "outside run"]);
    const snapEvent = { t: snapT, kind: "snap" as const, play, formation: formation.name, coverage: cover, ball, offense: offIds, defense: defIds };
    c.events.push(snapEvent);

    const qb = offSlot.QB!;
    const rb = offSlot.RB!;
    const line = (["LT", "LG", "C", "RG", "RT"] as OffSlot[]).map((s) => offSlot[s]!);
    const dl = (["LE", "LDT", "RDT", "RE"] as DefSlot[]).map((s) => defSlot[s]);
    const engaged = between(rand, [1.5, 2.5]);
    let carrier: number;
    let carrierFrom: number;
    let complete = true;
    if (!pass) {
      // Run: line drives forward, DL holds at the line while engaged, the back runs to a gap then downfield.
      const side = rand() < 0.5 ? -1 : 1;
      const outside = play === "outside run";
      line.forEach((i) => w.order(i, go({ x: w.pos(i).x + yd(between(rand, [1, 2.5])), y: w.pos(i).y + side * yd(0.5) }, 2)));
      dl.forEach((i) => w.order(i, go({ x: ball.x + yd(0.3), y: w.pos(i).y }, 2.5), waitUntil(snapT + engaged)));
      w.order(qb, go(rel(ball, 2, side * 1.5), 2.5), go(rel(ball, 5, -side * 4), 0.6 * vmaxOf(c, qb)));
      const gap = rel(ball, -1, side * (outside ? 9 : 2));
      const gainYd = Math.min(between(rand, [-2, 12]) + (rand() < 0.1 ? between(rand, [10, 30]) : 0), (GOAL_RIGHT_X + yd(3) - ball.x) / yd(1));
      const end = clampToField({ x: ball.x + yd(Math.max(0.5, gainYd)), y: gap.y + side * yd(outside ? 4 : 1) }, 1.5);
      w.order(rb, go(rel(ball, 4, side * 1), 0.75 * vmaxOf(c, rb), false), go(gap, 0.85 * vmaxOf(c, rb), false), go(end, 0.95 * vmaxOf(c, rb)));
      if (offSlot.FB !== undefined && onField(formation).includes("FB")) w.order(offSlot.FB, go(rel(ball, -1, side * (outside ? 7 : 1.5)), 0.8 * vmaxOf(c, offSlot.FB)));
      // Receivers block: run at their corner / safety.
      (["X", "Z", "H", "TE"] as OffSlot[]).forEach((s, k) => {
        const i = offSlot[s];
        if (i === undefined || !offIds.includes(i)) return;
        const tgt = [defSlot.LCB, defSlot.RCB, defSlot.SS, defSlot.SAM][k]!;
        w.order(i, { kind: "chase", target: tgt, speed: 0.7 * vmaxOf(c, i), reactionS: 0.3, until: snapT + 6, offset: { x: -1, y: 0 } });
      });
      carrier = rb;
      carrierFrom = snapT + 0.8;
      // Defense: second level reads and fills; DBs keep their drop for a moment.
      coverageOrders(c, ball, cover, defSlot, { LCB: offSlot.X!, RCB: offSlot.Z! }, snapT);
      pursue(c, defIds.filter((d) => !dl.includes(d)), rb, snapT + 0.4, snapT + 15);
      w.runUntil(() => w.t >= snapT + engaged, 5);
      pursue(c, dl, rb, w.t, snapT + 15);
      playOn(c, rb, defIds, carrierFrom, 12);
    } else {
      const steps = play.startsWith("quick") ? 3 : 5;
      const shotgun = formation.spots.QB![0] >= 4;
      w.order(qb, go(rel(ball, shotgun ? formation.spots.QB![0] + (steps === 3 ? 1 : 2) : steps === 3 ? 4 : 7, 0), 0.6 * vmaxOf(c, qb)));
      // Pass protection: the line sets back; the rush is held up while engaged, then closes on the QB.
      line.forEach((i) => w.order(i, go({ x: w.pos(i).x - yd(1.5), y: w.pos(i).y }, 2)));
      dl.forEach((i) => w.order(i, go({ x: ball.x - yd(1), y: w.pos(i).y }, 2), waitUntil(snapT + engaged), { kind: "chase", target: qb, speed: 0.8 * vmaxOf(c, i), reactionS: 0.2, until: snapT + 10 }));
      const routesFor = (["X", "Z", "H", "TE", "RB", "FB"] as OffSlot[]).filter((s) => offSlot[s] !== undefined && offIds.includes(offSlot[s]!));
      const eligible: number[] = [];
      for (const s of routesFor) {
        const r = offSlot[s]!;
        const st = w.pos(r);
        const outside: 1 | -1 = st.y >= ball.y ? 1 : -1;
        const name: RouteName = s === "RB" || s === "FB" ? pick(rand, ["flat", "wheel"] as const) : pick(rand, steps === 3 ? (["hitch", "slant", "out", "flat"] as RouteName[]) : ROUTES);
        w.order(r, ...routeOrders(routeLegs(name, st, outside, FIELD_WIDTH_M), st, between(rand, [0.85, 0.95]) * vmaxOf(c, r)));
        eligible.push(r);
      }
      const man: Partial<Record<DefSlot, number>> = { LCB: offSlot.X!, RCB: offSlot.Z! };
      if (offIds.includes(offSlot.H!)) man.SS = offSlot.H!;
      man.SAM = offSlot.TE!;
      man.WILL = rb;
      coverageOrders(c, ball, cover, defSlot, man, snapT);
      const throwT = snapT + (steps === 3 ? between(rand, [1.7, 2.1]) : between(rand, [2.4, 3.1]));
      w.runUntil(() => w.t >= throwT, 5);
      if (rand() < 0.12) {
        // Nobody open: the quarterback scrambles and the defense pursues him.
        snapEvent.play += " → QB scramble";
        const side = rand() < 0.5 ? -1 : 1;
        const end = clampToField({ x: ball.x + yd(between(rand, [2, 12])), y: w.pos(qb).y + side * yd(between(rand, [4, 12])) }, 1.5);
        w.order(qb, go(end, 0.9 * vmaxOf(c, qb)));
        pursue(c, defIds, qb, w.t, w.t + 15);
        carrier = qb;
        carrierFrom = w.t;
        playOn(c, qb, defIds, carrierFrom, 10);
      } else {
        const target = pick(rand, eligible);
        const flight = Math.max(0.4, dist(w.pos(qb), w.pos(target)) / BALL_SPEED_MPS);
        const v = w.vel(target);
        const catchAt = clampToField({ x: w.pos(target).x + v.x * flight, y: w.pos(target).y + v.y * flight }, 1);
        complete = rand() < 0.6;
        c.events.push({ t: w.t, kind: "throw", to: target, catchAt, complete });
        pursue(c, defIds, target, w.t, w.t + 15);
        w.order(qb, waitUntil(w.t + 1));
        w.run(flight);
        carrier = target;
        carrierFrom = w.t;
        if (complete) {
          const yac = between(rand, [0, 8]) + (rand() < 0.1 ? between(rand, [8, 25]) : 0);
          const end = clampToField({ x: Math.min(w.pos(target).x + yd(yac), GOAL_RIGHT_X + yd(3)), y: w.pos(target).y }, 1.5);
          w.order(target, go(end, 0.95 * vmaxOf(c, target)));
          playOn(c, target, defIds, carrierFrom, 10);
        } else w.run(between(rand, [1, 2]));
      }
    }
    const gainYd = complete ? (w.pos(carrier).x - ball.x) / yd(1) : 0;
    whistle(c, [...offIds, ...defIds], Math.round(gainYd * 10) / 10);
    lastWhistle = c.events[c.events.length - 1]!.t;

    // Series bookkeeping and the next spot.
    const newX = ball.x + yd(gainYd);
    let newSeries = false;
    if (newX >= GOAL_RIGHT_X) newSeries = true;
    else if (gainYd >= toGo) {
      down = 1;
      toGo = 10;
    } else if (down >= 4) newSeries = true;
    else {
      down++;
      toGo -= gainYd;
    }
    if (newSeries) {
      ball = { x: yardLineX(20 + Math.floor(rand() * 20)), y: MIDDLE_Y };
      down = 1;
      toGo = 10;
      series++;
      // Rotate one offensive lineman, one receiver, one defensive lineman, one linebacker, one corner.
      const rotate = (slots: (OffSlot | DefSlot)[], spares: number[], table: Record<string, number | undefined>) => {
        const s = pick(rand, slots);
        const out = table[s]!;
        const inn = spares.shift()!;
        if (benched.has(out)) {
          spares.push(inn);
          return;
        }
        table[s] = inn;
        spares.push(out);
        sub(inn, out);
      };
      rotate(["LT", "LG", "C", "RG", "RT"], sparesOff.OL, offSlot);
      rotate(["X", "Z"], sparesOff.WR, offSlot);
      rotate(["LE", "LDT", "RDT", "RE"], sparesDef.DL, defSlot);
      rotate(["WILL", "MIKE", "SAM"], sparesDef.LB, defSlot);
      rotate(["LCB", "RCB"], sparesDef.CB, defSlot);
    } else {
      ball = { x: Math.max(yardLineX(1), newX), y: spotY(w.pos(carrier).y) };
    }
    void series;
  }
  // Keep anyone heading to the team area moving there; the world records it.
  w.settle(30);
  return { name: "scrimmage", athletes, physiques, world: w, events: c.events, bench: [O(12), O(13), D(11), D(12), D(13)] };
}

export const SCENARIOS = {
  warmup: { build: warmup, title: "Warm-up lines", defaultAthletes: 22, defaultMinutes: 8, description: "Lines across the field: jog, shuffle pace and build-up runs, with rests." },
  conditioning: { build: conditioning, title: "Conditioning", defaultAthletes: 22, defaultMinutes: 12, description: "Gassers (four widths of the field) with rests, then 40-yard sprints walking back." },
  routes: { build: routes, title: "Receiver routes on air", defaultAthletes: 12, defaultMinutes: 10, description: "Three lines of receivers run routes from the route tree while quarterbacks drop back." },
  passing: { build: passing, title: "7-on-7 passing", defaultAthletes: 14, defaultMinutes: 15, description: "QB, center, back, tight end and three receivers against two corners, two safeties and three linebackers." },
  coverage: { build: coverage, title: "Defensive coverage drill", defaultAthletes: 7, defaultMinutes: 10, description: "Corners, safeties and linebackers align, drop to Cover 2/3/4 landmarks and break on a throw." },
  scrimmage: { build: scrimmage, title: "11-on-11 scrimmage", defaultAthletes: 28, defaultMinutes: 20, description: "Runs and passes from four formations against a 4-3 with Cover 1/2/3/4; play clock, series and substitutions." },
  play: {
    build: (o: ScenarioOptions): Scenario => {
      if (!o.play) throw new Error("the play scenario needs a play from the playbook");
      return playReps({ ...o, play: o.play });
    },
    title: "Play from the playbook",
    defaultAthletes: 22,
    defaultMinutes: 5,
    description: "Every drawn player is a synthetic athlete who lines up near their spot and runs the drawn movement, rep after rep, with small differences on purpose (P06-M04).",
  },
} as const;

export type ScenarioName = keyof typeof SCENARIOS;
export const SCENARIO_NAMES = Object.keys(SCENARIOS) as ScenarioName[];
/** Scenarios whose squad size is fixed by the drill. */
export const FIXED_SQUAD: ScenarioName[] = ["passing", "coverage", "scrimmage", "play"];

void FIELD_LENGTH_M;
