import { describe, expect, it } from "vitest";
import { SYNTHETIC_HR_SOURCE, type StoredSample } from "@kinetics/telemetry";
import { accelEfforts, athleteMetrics, findSprints, maxSustained, zoneOf, DEFAULT_PARAMS, type AthleteInput, type MetricValue } from "./metrics";
import { intervals, prepare, speedSeries } from "./series";

/* P05-M01: foundational metrics against movement with known answers, including noise, drift, gaps, irregular sampling, duplicates and out-of-order data. */

const T0 = Date.parse("2026-09-04T18:00:00Z");

/** Seeded uniform random numbers (mulberry32). */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

interface Gen {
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

function gen(g: Gen): StoredSample[] {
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

function run(samples: StoredSample[], over: Partial<AthleteInput> = {}) {
  const last = Math.max(...samples.map((s) => Date.parse(s.t)));
  return athleteMetrics({ samples, from: T0, to: last + 1, expectedIntervalS: 0.1, hrCapable: true, hrMaxBpm: null, ...over });
}
const m = (r: ReturnType<typeof run>, id: string): MetricValue => r.metrics.find((x) => x.id === id)!;
const v = (r: ReturnType<typeof run>, id: string) => m(r, id).value;

describe("movement metrics", () => {
  it("constant 4 m/s for 60 s at 10 Hz: distance, times, speeds", () => {
    const r = run(gen({ hz: 10, durationS: 60, speed: () => 4 }));
    expect(v(r, "distance")).toBeCloseTo(240, 0);
    expect(v(r, "time.moving")).toBeCloseTo(60, 1);
    expect(v(r, "time.rest")).toBeCloseTo(0, 5);
    expect(v(r, "speed.max")).toBeCloseTo(4, 5);
    expect(v(r, "speed.avg.moving")).toBeCloseTo(4, 5);
    expect(v(r, "distance.hsr")).toBe(0);
    expect(v(r, "sprint.count")).toBe(0);
    expect(r.quality.coverage).toBeGreaterThan(0.99);
    expect(r.quality.effectiveHz).toBeCloseTo(10, 0);
    expect(r.quality.speedSource).toBe("device");
    expect(m(r, "distance").flags).toEqual([]);
  });

  it("speed from positions when the device reports none (central difference) agrees within 1 %", () => {
    const r = run(gen({ hz: 10, durationS: 60, speed: (s) => 3 + Math.sin(s / 5), deviceSpeed: false }));
    const truth = 60 * 3 + 5 * (1 - Math.cos(12));
    expect(Math.abs(v(r, "distance")! - truth) / truth).toBeLessThan(0.01);
    expect(r.quality.speedSource).toBe("position");
    expect(m(r, "distance").flags).toContain("speed_from_position");
  });

  it("stationary athlete with GNSS jitter and slow drift: almost no distance, unlike summing raw steps", () => {
    const samples = gen({ hz: 1, durationS: 600, speed: () => 0, deviceSpeed: false, noiseM: 0.25, driftM: 0.05, hAcc: 3, seed: 7 });
    const r = run(samples, { expectedIntervalS: 1 });
    let naive = 0;
    for (let i = 1; i < samples.length; i++) naive += Math.hypot(samples[i]!.x! - samples[i - 1]!.x!, samples[i]!.y! - samples[i - 1]!.y!);
    expect(naive).toBeGreaterThan(150); // what summing positions would report for someone standing still
    expect(v(r, "distance")!).toBeLessThan(5);
    expect(v(r, "time.rest")!).toBeGreaterThan(590);
    expect(m(r, "distance").flags).toContain("low_rate");
  });

  it("a 10 s outage is not bridged: it is neither moving nor resting, and is counted", () => {
    const r = run(gen({ hz: 10, durationS: 60, speed: () => 4, skip: (s) => s > 20 && s < 30 }));
    expect(v(r, "distance")).toBeCloseTo(200, 0);
    expect(v(r, "time.moving")! + v(r, "time.rest")!).toBeCloseTo(50, 0);
    expect(r.quality.gaps).toBe(1);
    expect(r.quality.longestGapS).toBeCloseTo(10, 0);
    expect(r.quality.coverage).toBeCloseTo(50 / 60, 2);
    expect(m(r, "distance").flags).toContain("partial_coverage");
  });

  it("duplicates and out-of-order arrivals give the same result as clean data", () => {
    const clean = gen({ hz: 5, durationS: 30, speed: (s) => (s < 15 ? 2 : 6) });
    const messy = [...clean, ...clean.slice(40, 60)].reverse();
    const a = run(clean, { expectedIntervalS: 0.2 });
    const b = run(messy, { expectedIntervalS: 0.2 });
    expect(b.metrics.map((x) => x.value)).toEqual(a.metrics.map((x) => x.value));
    expect(b.quality.duplicates).toBe(20);
    expect(b.quality.outOfOrder).toBeGreaterThan(0);
  });

  it("irregular sampling (±40 % jitter) is integrated over real timestamps", () => {
    const r = run(gen({ hz: 5, durationS: 120, speed: () => 3, jitter: 0.8, seed: 3 }), { expectedIntervalS: 0.2 });
    expect(v(r, "distance")).toBeCloseTo(360, 0);
  });

  it("maximum speed ignores a one-sample spike and finds a held plateau", () => {
    const spike = run(gen({ hz: 10, durationS: 20, speed: (s) => (Math.abs(s - 10) < 0.01 ? 12 : 4) }));
    expect(v(spike, "speed.max")!).toBeLessThan(5);
    const plateau = run(gen({ hz: 10, durationS: 20, speed: (s) => (s > 8 && s < 11 ? 8 : 3) }));
    expect(v(plateau, "speed.max")).toBeCloseTo(8, 1);
  });

  it("maximum speed needs 1 s of continuous data", () => {
    expect(maxSustained([{ t0: 0, t1: 500, dt: 0.5, v: 5, segment: 0 }], 1)).toBeNull();
  });

  it("sprints: threshold, minimum duration, merging short dips, distance and peak", () => {
    // 10 Hz: sprint A 5–8 s at 8 m/s with a 0.5 s dip to 6 m/s at 6.5 s; sprint B 15–17 s at 7.5 m/s; a 0.6 s burst at 20 s (too short).
    const speed = (s: number) =>
      s >= 5 && s < 8 ? (s >= 6.5 && s < 7 ? 6 : 8) : s >= 15 && s < 17 ? 7.5 : s >= 20 && s < 20.6 ? 9 : 3;
    const r = run(gen({ hz: 10, durationS: 30, speed }));
    expect(v(r, "sprint.count")).toBe(2);
    expect(r.sprints[0]!.durationS).toBeCloseTo(3, 0);
    expect(r.sprints[0]!.peakSpeed).toBeCloseTo(8, 1);
    expect(r.sprints[1]!.durationS).toBeCloseTo(2, 0);
    expect(v(r, "sprint.distance")!).toBeCloseTo(8 * 2.5 + 6 * 0.5 + 7.5 * 2, -1);
    // HSR (≥ 16.1 km/h, 4.47 m/s) includes the dip at 6 m/s and the short burst.
    expect(v(r, "distance.hsr")!).toBeCloseTo(8 * 2.5 + 6 * 0.5 + 7.5 * 2 + 9 * 0.6, -1);
  });

  it("sprints are not merged across a data gap", () => {
    const iv = [
      { t0: 0, t1: 1500, dt: 1.5, v: 8, segment: 0 },
      { t0: 1800, t1: 3300, dt: 1.5, v: 8, segment: 1 },
    ];
    expect(findSprints(iv, DEFAULT_PARAMS)).toHaveLength(2);
  });

  it("positions worse than the accuracy limit are left out and counted", () => {
    const r = run(gen({ hz: 10, durationS: 10, speed: () => 4, hAcc: 25 }));
    expect(v(r, "distance")).toBeNull();
    expect(m(r, "distance").reason).toBe("no_movement_data");
    expect(r.quality.lowAccuracy).toBe(101);
  });

  it("no data at all: every value is null with a reason, never 0", () => {
    const r = athleteMetrics({ samples: [], from: T0, to: T0 + 60_000, expectedIntervalS: 1, hrCapable: false, hrMaxBpm: null });
    for (const x of r.metrics) {
      expect(x.value).toBeNull();
      expect(x.reason).not.toBeNull();
    }
    expect(r.quality.coverage).toBe(0);
    expect(r.quality.effectiveHz).toBeNull();
  });

  it("an athlete who never moves has no average moving speed (not 0)", () => {
    const r = run(gen({ hz: 10, durationS: 10, speed: () => 0 }));
    expect(v(r, "distance")).toBe(0);
    expect(v(r, "speed.avg.moving")).toBeNull();
    expect(m(r, "speed.avg.moving").reason).toBe("no_movement");
  });

  it("the window clips intervals exactly", () => {
    const pts = speedSeries(prepare(gen({ hz: 1, durationS: 10, speed: () => 2 })).points, { maxAccuracyM: 10, maxGapS: 3, derivedHalfSpanS: 0.5 }).points;
    const iv = intervals(pts, T0 + 2500, T0 + 5500);
    expect(iv.reduce((s, x) => s + x.dt, 0)).toBeCloseTo(3, 6);
  });
});

describe("acceleration and deceleration (P05-M01 investigation)", () => {
  // 3 m/s → 7 m/s at 4 m/s² over 1 s, hold, then 7 → 3 m/s at −4 m/s² over 1 s; a 0.3 s nudge of 3 m/s² is too short.
  const speed = (s: number) =>
    s < 5 ? 3 : s < 6 ? 3 + 4 * (s - 5) : s < 10 ? 7 : s < 11 ? 7 - 4 * (s - 10) : s >= 15 && s < 15.3 ? 3 + 3 * (s - 15) : s >= 15.3 && s < 15.6 ? 3.9 - 3 * (s - 15.3) : 3;

  it("device speed at 10 Hz: one acceleration and one deceleration effort; a 0.3 s nudge does not count", () => {
    const r = run(gen({ hz: 10, durationS: 20, speed }));
    expect(v(r, "accel.count")).toBe(1);
    expect(v(r, "decel.count")).toBe(1);
  });

  it("a higher threshold counts nothing", () => {
    const r = run(gen({ hz: 10, durationS: 20, speed }), { params: { ...DEFAULT_PARAMS, accelThreshold: 4.5 } });
    expect(v(r, "accel.count")).toBe(0);
  });

  it("speed derived from positions, or 1 Hz data, gives null with rate_too_low (never 0)", () => {
    const pos = run(gen({ hz: 10, durationS: 20, speed, deviceSpeed: false }));
    expect(v(pos, "accel.count")).toBeNull();
    expect(m(pos, "accel.count").reason).toBe("rate_too_low");
    const slow = run(gen({ hz: 1, durationS: 20, speed }), { expectedIntervalS: 1 });
    expect(v(slow, "decel.count")).toBeNull();
    expect(m(slow, "decel.count").reason).toBe("rate_too_low");
  });

  it("a few missing device speeds (as real devices produce) still allow counting; mostly position-derived does not", () => {
    const samples = gen({ hz: 10, durationS: 20, speed });
    for (let i = 0; i < samples.length; i += 25) samples[i] = { ...samples[i]!, speed: null };
    const r = run(samples);
    expect(r.quality.speedSource).toBe("mixed");
    expect(v(r, "accel.count")).toBe(1);
    expect(m(r, "accel.count").flags).toContain("speed_from_position");
    const most = gen({ hz: 10, durationS: 20, speed }).map((x, i) => (i % 5 === 0 ? x : { ...x, speed: null }));
    expect(m(run(most), "accel.count").reason).toBe("rate_too_low");
  });

  it("efforts are not joined across a data gap and must start inside the window", () => {
    const pts = speedSeries(prepare(gen({ hz: 10, durationS: 20, speed })).points, { maxAccuracyM: 10, maxGapS: 0.3, derivedHalfSpanS: 0.1 }).points;
    expect(accelEfforts(pts, T0 + 5_500, T0 + 20_000, DEFAULT_PARAMS).accel).toBe(0);
    expect(accelEfforts(pts, T0, T0 + 20_000, DEFAULT_PARAMS).accel).toBe(1);
  });
});

describe("heart-rate metrics", () => {
  it("time-weighted mean with irregular readings; artefacts outside 30–240 bpm are dropped", () => {
    const hr = (s: number) => (Math.abs(s - 30) < 0.5 ? 250 : s < 30 ? 120 : 160);
    const r = run(gen({ hz: 1, durationS: 60, speed: () => 1, hr, jitter: 0.6, seed: 5 }), { expectedIntervalS: 1 });
    expect(v(r, "hr.mean")!).toBeGreaterThan(138);
    expect(v(r, "hr.mean")!).toBeLessThan(142);
    expect(v(r, "hr.max")).toBe(160);
    expect(v(r, "hr.min")).toBe(120);
    expect(r.quality.hrProvenance).toBe("measured");
  });

  it("Edwards zones and load need a maximum heart rate; with 200 bpm, 150 bpm for 60 s is zone 3 (3 AU)", () => {
    const s = gen({ hz: 1, durationS: 60, speed: () => 1, hr: () => 150 });
    const none = run(s, { expectedIntervalS: 1 });
    expect(v(none, "load.edwards")).toBeNull();
    expect(m(none, "load.edwards").reason).toBe("hr_max_not_set");
    expect(none.hrZones.seconds).toBeNull();
    const r = run(s, { expectedIntervalS: 1, hrMaxBpm: 200 });
    expect(r.hrZones.seconds![3]).toBeCloseTo(60, 5);
    expect(v(r, "load.edwards")).toBeCloseTo(3, 5);
    expect(zoneOf(99, 200)).toBe(0);
    expect(zoneOf(100, 200)).toBe(1);
    expect(zoneOf(180, 200)).toBe(5);
    expect(zoneOf(210, 200)).toBe(5);
  });

  it("recovery: drop over 60 s after the window when the athlete rests", () => {
    // Moves until 60 s, then stands; HR 180 at 60 s falling linearly to 150 at 120 s.
    const s = gen({ hz: 1, durationS: 130, speed: (t) => (t < 60 ? 3 : 0), hr: (t) => (t < 60 ? 180 : Math.max(150, 180 - (t - 60) / 2)) });
    const r = run(s, { expectedIntervalS: 1, to: T0 + 60_000 });
    expect(v(r, "hr.recovery")).toBeCloseTo(30, 1);
    const moving = run(gen({ hz: 1, durationS: 130, speed: () => 3, hr: (t) => (t < 60 ? 180 : 160) }), { expectedIntervalS: 1, to: T0 + 60_000 });
    expect(m(moving, "hr.recovery").reason).toBe("moved_during_recovery");
    const ended = run(s, { expectedIntervalS: 1, to: T0 + 100_000 });
    expect(m(ended, "hr.recovery").reason).toBe("no_data_after_end");
  });

  it("no heart-rate sensor, or a sensor with no readings, gives null with the reason", () => {
    const s = gen({ hz: 1, durationS: 30, speed: () => 1 });
    expect(m(run(s, { hrCapable: false }), "hr.mean").reason).toBe("no_hr_sensor");
    expect(m(run(s, { hrCapable: true }), "hr.mean").reason).toBe("no_hr_data");
  });

  it("simulated heart rate is flagged on every HR value", () => {
    const s = gen({ hz: 1, durationS: 30, speed: () => 1, hr: () => 120 }).map((x) => ({ ...x, hrSource: SYNTHETIC_HR_SOURCE }));
    const r = run(s, { expectedIntervalS: 1, hrMaxBpm: 200 });
    for (const id of ["hr.mean", "hr.max", "load.edwards"]) expect(m(r, id).flags).toContain("simulated_hr");
    expect(r.quality.hrProvenance).toBe("synthetic");
  });
});
