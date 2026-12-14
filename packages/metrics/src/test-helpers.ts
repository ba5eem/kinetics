import type { StoredSample } from "@kinetics/telemetry";

/* Seeded synthetic movement with known answers, for tests only (not exported from the package). */

export const T0 = Date.parse("2026-09-04T18:00:00Z");

/** Seeded uniform random numbers (mulberry32). */
export function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

export interface Gen {
  hz: number;
  durationS: number;
  /** Speed along x at time s, m/s. */
  speed: (s: number) => number;
  deviceSpeed?: boolean;
  noiseM?: number;
  /** Random-walk drift step SD per sample, m. */
  driftM?: number;
  hAcc?: number | null;
  hr?: (s: number) => number | null;
  /** Seconds to leave out (no samples). */
  skip?: (s: number) => boolean;
  /** Jitter of sample times, fraction of the interval. */
  jitter?: number;
  seed?: number;
}

export function gen(g: Gen): StoredSample[] {
  const r = rng(g.seed ?? 1);
  const out: StoredSample[] = [];
  const dt = 1 / g.hz;
  let x = 10;
  let dx = 0;
  let dy = 0;
  let prev = 0;
  const n = Math.round(g.durationS * g.hz);
  for (let i = 0; i <= n; i++) {
    const s = Math.min(g.durationS, i * dt + (i > 0 && i < n ? (r() - 0.5) * (g.jitter ?? 0) * dt : 0));
    // Integrate the true speed exactly enough (fine steps).
    for (let k = 0; k < 20; k++) x += g.speed(prev + ((s - prev) * (k + 0.5)) / 20) * ((s - prev) / 20);
    prev = s;
    if (g.driftM) {
      dx += gauss(r) * g.driftM;
      dy += gauss(r) * g.driftM;
    }
    const nx = g.noiseM ? gauss(r) * g.noiseM : 0;
    const ny = g.noiseM ? gauss(r) * g.noiseM : 0;
    if (g.skip?.(s)) continue;
    out.push({
      seq: i,
      t: new Date(T0 + Math.round(s * 1000)).toISOString(),
      receivedAt: new Date(T0 + Math.round(s * 1000) + 300).toISOString(),
      lat: null,
      lon: null,
      positionInput: "field",
      x: x + dx + nx,
      y: 20 + dy + ny,
      hAcc: g.hAcc === undefined ? 2 : g.hAcc,
      speed: g.deviceSpeed === false ? null : g.speed(s),
      heading: null,
      hr: g.hr ? g.hr(s) : null,
      hrSource: g.hr ? "test-strap" : null,
      battery: null,
      synthetic: true,
    });
  }
  return out;
}

