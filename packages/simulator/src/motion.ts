import { FIELD_LENGTH_M, FIELD_WIDTH_M, type FieldCalibration } from "@kinetics/field";

/** Ground-truth motion of a phantom athlete in the field frame (metres, m/s, degrees). */
export interface MotionState {
  x: number;
  y: number;
  /** m/s */
  speed: number;
  /** Course over ground, degrees true [0, 360). */
  heading: number;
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
  const omega = (2 * Math.PI) / (opts.lapSeconds ?? 50);
  return (t) => {
    const th = omega * t;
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
