import { FIELD_LENGTH_M, FIELD_WIDTH_M, type FieldCalibration } from "@kinetics/field";
import type { MotionState } from "../motion";
import { DPrimeBalance, type AthletePhysiology } from "../physiology";

/**
 * A small, deterministic point-mass world for synthetic football movement (P03-M02).
 *
 * Every athlete is a point with a velocity. Each step (DT seconds) it steers toward
 * what its current order asks for, limited by its physique:
 * - speeding up along the direction of travel follows the mono-exponential sprint
 *   model: available acceleration = (vmax − v) / τ  (docs/football-movement.md §2);
 * - slowing down is limited to dmax;
 * - changing direction at speed is limited to a lateral acceleration latMax.
 * Collisions, contact and the ball's physics are NOT modelled. This is a movement
 * generator for exercising the platform, not a football game or a biomechanical model.
 */

export const DT = 0.05;

export interface Physique {
  /** Top running speed, m/s. */
  vmax: number;
  /** Time constant of the sprint acceleration model, s. Peak acceleration = vmax / τ. */
  tau: number;
  /** Maximum deceleration, m/s² (positive number). */
  dmax: number;
  /** Maximum lateral (turning) acceleration, m/s². */
  latMax: number;
  /**
   * SYNTHETIC physiology (P03-M03): heart-rate parameters, and fatigue — top speed falls as
   * D′ above critical speed is used. Omit for none.
   */
  physiology?: AthletePhysiology;
}

export interface P {
  x: number;
  y: number;
}

export type Order =
  /** Move to a point at a cruising speed; stop there (true) or carry on to the next order. */
  | { kind: "go"; to: P; speed: number; stop: boolean }
  /** Slow down, stand, and wait until world time `until`. */
  | { kind: "wait"; until: number }
  /**
   * Steer at another athlete's position as it was `reactionS` ago (plus an offset),
   * leading it by `leadS` seconds of its (delayed) velocity, until world time `until`.
   * Defensive reactions are made of this: the delay is the reaction time.
   */
  | {
      kind: "chase";
      target: number;
      speed: number;
      reactionS: number;
      until: number;
      offset?: P;
      leadS?: number;
      /** Start from this offset at `from` and close to `offset` over `closeS` seconds (a defender's cushion). */
      cushion?: { offset: P; from: number; closeS: number };
    };

class Agent {
  x: number;
  y: number;
  vx = 0;
  vy = 0;
  orders: Order[] = [];
  readonly xs: number[] = [];
  readonly ys: number[] = [];
  readonly vxs: number[] = [];
  readonly vys: number[] = [];
  /** Top-speed multiplier at each step (1 = fresh). */
  readonly outputs: number[] = [];
  readonly dPrime: DPrimeBalance | null;
  constructor(
    p: P,
    readonly phys: Physique,
  ) {
    this.x = p.x;
    this.y = p.y;
    this.dPrime = phys.physiology ? new DPrimeBalance(phys.physiology.fatigue) : null;
    this.record();
  }
  get output() {
    return this.dPrime?.output ?? 1;
  }
  record() {
    this.xs.push(this.x);
    this.ys.push(this.y);
    this.vxs.push(this.vx);
    this.vys.push(this.vy);
    this.outputs.push(this.output);
  }
}

const ARRIVE_M = 0.15;
/** Fraction of dmax used to plan a comfortable stop (assumption, docs §2). */
const COMFORT_DECEL = 0.6;

export class World {
  t = 0;
  private step_ = 0;
  readonly agents: Agent[];

  constructor(starts: { at: P; phys: Physique }[]) {
    this.agents = starts.map((s) => new Agent(s.at, s.phys));
  }

  get count() {
    return this.agents.length;
  }

  /** Replace an athlete's orders. */
  order(i: number, ...orders: Order[]) {
    this.agents[i]!.orders = orders;
  }

  /** Append orders after the current ones. */
  then(i: number, ...orders: Order[]) {
    this.agents[i]!.orders.push(...orders);
  }

  idle(i: number) {
    return this.agents[i]!.orders.length === 0;
  }

  pos(i: number, delayS = 0): P {
    const a = this.agents[i]!;
    if (delayS <= 0) return { x: a.x, y: a.y };
    const k = Math.max(0, this.step_ - Math.round(delayS / DT));
    return { x: a.xs[k]!, y: a.ys[k]! };
  }

  vel(i: number, delayS = 0): P {
    const a = this.agents[i]!;
    const k = Math.max(0, this.step_ - Math.round(delayS / DT));
    return { x: a.vxs[k]!, y: a.vys[k]! };
  }

  speed(i: number) {
    const a = this.agents[i]!;
    return Math.hypot(a.vx, a.vy);
  }

  /** Advance the world by `seconds`. */
  run(seconds: number) {
    const n = Math.round(seconds / DT);
    for (let k = 0; k < n; k++) this.step();
  }

  /** Advance until `done()` is true or `maxS` seconds have passed. Returns the time taken. */
  runUntil(done: () => boolean, maxS: number) {
    const start = this.t;
    while (!done() && this.t - start < maxS - 1e-9) this.step();
    return this.t - start;
  }

  /** Advance until every listed athlete (default: all) has finished its orders. */
  settle(maxS: number, ids?: number[]) {
    const list = ids ?? this.agents.map((_, i) => i);
    return this.runUntil(() => list.every((i) => this.idle(i)), maxS);
  }

  step() {
    // Decide every athlete's desired velocity from the same state, then integrate.
    const desired = this.agents.map((a) => keepInside(a, this.desiredVelocity(a)));
    this.agents.forEach((a, i) => integrate(a, desired[i]!));
    for (const a of this.agents) a.dPrime?.step(Math.hypot(a.vx, a.vy), DT);
    this.t = Math.round((this.t + DT) * 1e6) / 1e6;
    this.step_++;
    for (const a of this.agents) a.record();
  }

  private desiredVelocity(a: Agent): P {
    for (;;) {
      const o = a.orders[0];
      if (!o) return { x: 0, y: 0 };
      if (o.kind === "wait") {
        if (this.t >= o.until - 1e-9) {
          a.orders.shift();
          continue;
        }
        return { x: 0, y: 0 };
      }
      if (o.kind === "go") {
        const to = inBounds(o.to);
        // A point moved inside the field is a boundary: stop there rather than run through it.
        const stop = o.stop || to.x !== o.to.x || to.y !== o.to.y;
        const dx = to.x - a.x;
        const dy = to.y - a.y;
        const dist = Math.hypot(dx, dy);
        const v = Math.hypot(a.vx, a.vy);
        if (stop ? dist < ARRIVE_M : dist < Math.max(0.5, 2 * v * DT)) {
          a.orders.shift();
          continue;
        }
        const s = stop ? Math.min(o.speed, Math.sqrt(2 * COMFORT_DECEL * a.phys.dmax * Math.max(0, dist - ARRIVE_M / 2))) : o.speed;
        return { x: (dx / dist) * s, y: (dy / dist) * s };
      }
      // chase
      if (this.t >= o.until - 1e-9) {
        a.orders.shift();
        continue;
      }
      const tp = this.pos(o.target, o.reactionS);
      const tv = this.vel(o.target, o.reactionS);
      const lead = o.leadS ?? 0;
      let off = o.offset ?? { x: 0, y: 0 };
      if (o.cushion) {
        const f = Math.min(1, Math.max(0, (this.t - o.cushion.from) / o.cushion.closeS));
        off = { x: o.cushion.offset.x + (off.x - o.cushion.offset.x) * f, y: o.cushion.offset.y + (off.y - o.cushion.offset.y) * f };
      }
      const goal = inBounds({ x: tp.x + tv.x * lead + off.x, y: tp.y + tv.y * lead + off.y });
      const gx = goal.x - a.x;
      const gy = goal.y - a.y;
      const dist = Math.hypot(gx, gy);
      if (dist < 1e-6) return { x: tv.x, y: tv.y };
      const s = Math.min(o.speed, Math.hypot(tv.x, tv.y) + Math.sqrt(2 * COMFORT_DECEL * a.phys.dmax * dist));
      return { x: (gx / dist) * s, y: (gy / dist) * s };
    }
  }

  /**
   * Ground-truth motion functions for every athlete, sampled from the recorded
   * trajectory (linear interpolation between steps). After the end of the
   * recording the athlete stands still at its last position.
   */
  motions(cal: FieldCalibration): ((t: number) => MotionState)[] {
    return this.agents.map((a) => trajectoryMotion(a, cal));
  }

  get durationS() {
    return this.t;
  }

  /** Raw recorded trajectory (tests and analysis). */
  trace(i: number) {
    const a = this.agents[i]!;
    return { x: a.xs, y: a.ys, vx: a.vxs, vy: a.vys, output: a.outputs };
  }
}

/**
 * Targets are kept 1 m inside the end lines and the far sideline. The near side is
 * open below y = 0 only for the team area (substitutes); other targets there are
 * kept 1 m inside as well.
 */
function inBounds(p: P): P {
  const x = Math.min(FIELD_LENGTH_M - 1, Math.max(1, p.x));
  const y = p.y < -1.5 ? p.y : Math.min(FIELD_WIDTH_M - 1, Math.max(1, p.y));
  return { x, y };
}

/**
 * Brake in time for the end lines and sidelines: the velocity component toward a
 * line is limited to what can still be stopped before it. The near sideline is
 * open only to an athlete heading for the team area.
 */
function keepInside(a: Agent, want: P): P {
  const o = a.orders[0];
  const toBench = o?.kind === "go" && o.to.y < -1.5;
  const brake = 0.6 * Math.min(a.phys.dmax, a.phys.latMax);
  const room = (d: number) => Math.sqrt(2 * brake * Math.max(0, d - 1));
  let { x, y } = want;
  x = Math.min(x, room(FIELD_LENGTH_M - a.x));
  x = Math.max(x, -room(a.x));
  y = Math.min(y, room(FIELD_WIDTH_M - a.y));
  if (!toBench && a.y >= 0) y = Math.max(y, -room(a.y));
  return { x, y };
}

function integrate(a: Agent, want: P) {
  const { tau, dmax, latMax } = a.phys;
  // Fatigue lowers the top speed; τ is unchanged, so peak acceleration falls with it.
  const vmax = a.phys.vmax * a.output;
  const sp = Math.hypot(a.vx, a.vy);
  const wantSp = Math.hypot(want.x, want.y);
  let dvx = want.x - a.vx;
  let dvy = want.y - a.vy;
  if (sp < 0.3) {
    // From (almost) standing: any direction, limited by the accelerating or braking capacity.
    const lim = (wantSp >= sp ? (vmax - sp) / tau : dmax) * DT;
    const m = Math.hypot(dvx, dvy);
    if (m > lim) {
      dvx *= lim / m;
      dvy *= lim / m;
    }
  } else {
    const ux = a.vx / sp;
    const uy = a.vy / sp;
    const along = dvx * ux + dvy * uy;
    const across = -dvx * uy + dvy * ux;
    const a1 = along > 0 ? Math.min(along, ((vmax - sp) / tau) * DT) : Math.max(along, -dmax * DT);
    const a2 = Math.max(-latMax * DT, Math.min(latMax * DT, across));
    dvx = a1 * ux - a2 * uy;
    dvy = a1 * uy + a2 * ux;
  }
  a.vx += dvx;
  a.vy += dvy;
  // Speed may not grow faster than the sprint model allows, turning included, nor exceed vmax.
  const ns = Math.hypot(a.vx, a.vy);
  const cap = Math.min(vmax, sp + ((vmax - sp) / tau) * DT);
  const floor = Math.max(0, sp - dmax * DT);
  if (ns > cap) {
    a.vx *= cap / ns;
    a.vy *= cap / ns;
  } else if (ns < floor && ns > 1e-9) {
    // Braking (including a reversal of direction from a near-stop) is limited to dmax.
    a.vx *= floor / ns;
    a.vy *= floor / ns;
  }
  a.x += a.vx * DT;
  a.y += a.vy * DT;
}

function trajectoryMotion(a: Agent, cal: FieldCalibration): (t: number) => MotionState {
  const last = a.xs.length - 1;
  return (t) => {
    const f = Math.max(0, t / DT);
    const k = Math.min(last, Math.floor(f));
    if (k >= last) return { x: a.xs[last]!, y: a.ys[last]!, speed: 0, heading: null };
    const w = f - k;
    const lerp = (arr: number[]) => arr[k]! + (arr[k + 1]! - arr[k]!) * w;
    // Position moves at the step's new velocity (semi-implicit Euler), so report that velocity.
    const vx = a.vxs[k + 1]!;
    const vy = a.vys[k + 1]!;
    const speed = Math.hypot(vx, vy);
    const phi = (Math.atan2(vy, vx) * 180) / Math.PI;
    return {
      x: lerp(a.xs),
      y: lerp(a.ys),
      speed,
      heading: speed < 0.3 ? null : (((cal.bearingDeg + phi) % 360) + 360) % 360,
    };
  };
}
