import { FIELD_LENGTH_M, FIELD_WIDTH_M, type FieldCalibration } from "@kinetics/field";

/** Ground-truth motion of a phantom athlete in the field frame (metres, m/s, degrees). */
export interface MotionState {
  x: number;
  y: number;
  /** m/s */
  speed: number;
  /** Course over ground, degrees true [0, 360); null when undefined (stationary). */
  heading: number | null;
}

export interface OvalJogOptions {
  centreX?: number;
  centreY?: number;
  /** Semi-axis along the field length, metres. */
  radiusX?: number;
  /** Semi-axis across the field, metres. */
  radiusY?: number;
  /** Seconds per lap. */
  lapSeconds?: number;
  /** Starting angle around the oval, radians (spreads a squad out). */
  phase?: number;
  /** Run the oval anticlockwise (as seen in the field frame). */
  reverse?: boolean;
}

/**
 * A synthetic athlete jogging laps of an oval. This is a simple kinematic
 * model for exercising the pipeline — it is NOT a model of real athlete
 * movement and must never be presented as such.
 */
export function ovalJog(cal: FieldCalibration, opts: OvalJogOptions = {}): (tSeconds: number) => MotionState {
  const cx = opts.centreX ?? FIELD_LENGTH_M / 2;
  const cy = opts.centreY ?? FIELD_WIDTH_M / 2;
  const a = opts.radiusX ?? 35;
  const b = opts.radiusY ?? 15;
  const omega = ((opts.reverse ? -1 : 1) * 2 * Math.PI) / (opts.lapSeconds ?? 50);
  const phase = opts.phase ?? 0;
  return (t) => {
    const th = omega * t + phase;
    const vx = -a * omega * Math.sin(th);
    const vy = b * omega * Math.cos(th);
    // +y is 90° clockwise of +x, so the clockwise angle from +x is atan2(vy, vx).
    const phi = (Math.atan2(vy, vx) * 180) / Math.PI;
    return {
      x: cx + a * Math.cos(th),
      y: cy + b * Math.sin(th),
      speed: Math.hypot(vx, vy),
      heading: (((cal.bearingDeg + phi) % 360) + 360) % 360,
    };
  };
}

export interface ShuttleOptions {
  /** Start and turn points along the field length, metres. */
  fromX: number;
  toX: number;
  /** Fixed position across the field, metres. */
  y: number;
  /** Seconds for one out-and-back repetition. */
  repSeconds?: number;
  phase?: number;
}

/**
 * A synthetic athlete running shuttles along a lane, slowing to a stop at each
 * turn (sinusoidal speed profile). Heading is unknown (`null`) while stopped,
 * since course over ground is undefined at zero speed. Exercises the pipeline
 * only — NOT a model of real athlete movement.
 */
export function shuttle(cal: FieldCalibration, opts: ShuttleOptions): (tSeconds: number) => MotionState {
  const mid = (opts.fromX + opts.toX) / 2;
  const amp = (opts.toX - opts.fromX) / 2;
  const omega = (2 * Math.PI) / (opts.repSeconds ?? 16);
  const phase = opts.phase ?? 0;
  return (t) => {
    const th = omega * t + phase;
    const vx = amp * omega * Math.cos(th);
    const speed = Math.abs(vx);
    return {
      x: mid + amp * Math.sin(th),
      y: opts.y,
      speed,
      heading: speed < 0.2 ? null : (((cal.bearingDeg + (vx >= 0 ? 0 : 180)) % 360) + 360) % 360,
    };
  };
}

/** Small deterministic PRNG (mulberry32) so synthetic runs are reproducible. */
export function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal deviate (Box–Muller). */
export function gaussian(rand: () => number): number {
  const u = Math.max(rand(), Number.EPSILON);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}
