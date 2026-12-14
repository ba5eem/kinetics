import { describe, expect, it } from "vitest";
import { SYNTHETIC_HR_SOURCE, type StoredSample } from "@kinetics/telemetry";
import { accelEfforts, athleteMetrics, findSprints, maxSustained, zoneOf, DEFAULT_PARAMS, type AthleteInput, type MetricValue } from "./metrics";
import { intervals, prepare, speedSeries } from "./series";

/* P05-M01: foundational metrics against movement with known answers, including noise, drift, gaps, irregular sampling, duplicates and out-of-order data. */

import { gen, T0 } from "./test-helpers";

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
    expect(maxSustained([{ t0: 0, t1: 500, dt: 0.5, v: 5, v0: 5, v1: 5, segment: 0 }], 1)).toBeNull();
  });

  describe("speed.max over every one-second window (#10)", () => {
    type SP = { t: number; v: number; segment?: number };
    const pts = (xs: SP[]) => xs.map((p) => ({ t: p.t, v: p.v, source: "device" as const, segment: p.segment ?? 0 }));
    /** Independent answer: distance at every millisecond (exact for speeds linear between integer-ms samples), best 1000 ms difference. */
    function brute(xs: SP[]): number | null {
      let best: number | null = null;
      const segs = new Map<number, SP[]>();
      for (const p of xs) segs.set(p.segment ?? 0, [...(segs.get(p.segment ?? 0) ?? []), p]);
      for (const run of segs.values()) {
        const t0 = run[0]!.t;
        const tn = run[run.length - 1]!.t;
        const vAt = (t: number) => {
          for (let i = 1; i < run.length; i++) if (t <= run[i]!.t) return run[i - 1]!.v + ((run[i]!.v - run[i - 1]!.v) * (t - run[i - 1]!.t)) / (run[i]!.t - run[i - 1]!.t);
          return run[run.length - 1]!.v;
        };
        const D = [0];
        for (let t = t0 + 1; t <= tn; t++) D.push(D[D.length - 1]! + (vAt(t - 1) + vAt(t)) / 2 / 1000);
        for (let s = 0; s + 1000 < D.length; s++) best = Math.max(best ?? -Infinity, D[s + 1000]! - D[s]!);
      }
      return best;
    }
    const fast = (xs: SP[]) => maxSustained(intervals(pts(xs), -Infinity, Infinity), 1);

    it("finds the optimum in the last second, which no interval boundary starts", () => {
      // 2 m/s held 0.8 s, then up to 8 m/s 0.6 s later. Starting at a sample gives 2.6 m/s; the last second averages 3.8 m/s.
      const xs = [{ t: 0, v: 2 }, { t: 800, v: 2 }, { t: 1400, v: 8 }];
      expect(fast(xs)).toBeCloseTo(0.4 * 2 + 0.6 * 5, 9);
      expect(fast(xs)).toBeCloseTo(brute(xs)!, 6);
    });

    it("a ramp: the best second is the last one", () => {
      const xs = [0, 130, 470, 700, 1210, 1600, 2350].map((t) => ({ t, v: 1 + t / 500 }));
      expect(fast(xs)).toBeCloseTo(1 + 1850 / 500, 6); // mean of 1 + t/500 over [1350, 2350] ms
      expect(fast(xs)).toBeCloseTo(brute(xs)!, 6);
    });

    it("an interior maximum between breakpoints, on non-uniform intervals", () => {
      const xs = [
        { t: 0, v: 2 },
        { t: 350, v: 3 },
        { t: 1100, v: 9 },
        { t: 1250, v: 8.5 },
        { t: 2050, v: 2.5 },
        { t: 2900, v: 1 },
      ];
      const f = fast(xs)!;
      expect(f).toBeCloseTo(brute(xs)!, 5);
      // Strictly better than the best window starting or ending at a sample.
      const atKnots = Math.max(...xs.flatMap((p) => [p.t, p.t - 1000]).filter((s) => s >= 0 && s + 1000 <= 2900).map((s) => {
        const iv = intervals(pts(xs), s, s + 1000);
        return iv.reduce((a, x) => a + x.v * x.dt, 0);
      }));
      expect(f).toBeGreaterThan(atKnots + 1e-3);
    });

    it("matches the brute force on random irregular series", () => {
      let seed = 11;
      const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      for (let k = 0; k < 20; k++) {
        const xs: SP[] = [];
        let t = 0;
        for (let i = 0; i < 12; i++) {
          xs.push({ t, v: 10 * r() });
          t += 50 + Math.floor(400 * r());
        }
        expect(fast(xs)).toBeCloseTo(brute(xs)!, 5);
      }
    });

    it("a gap cannot create a qualifying window and a short segment stays unknown", () => {
      // Two 0.6 s runs at 9 m/s split by a gap (different segments): no continuous second.
      const xs = [
        { t: 0, v: 9, segment: 0 },
        { t: 600, v: 9, segment: 0 },
        { t: 3000, v: 9, segment: 1 },
        { t: 3600, v: 9, segment: 1 },
      ];
      expect(fast(xs)).toBeNull();
      // A 1 s run at 2 m/s next to a 0.9 s run at 9 m/s: only the slow run qualifies.
      const ys = [
        { t: 0, v: 2, segment: 0 },
        { t: 1000, v: 2, segment: 0 },
        { t: 4000, v: 9, segment: 1 },
        { t: 4900, v: 9, segment: 1 },
      ];
      expect(fast(ys)).toBeCloseTo(2, 9);
      // Through the metric: speed.max is null with window_too_short, and versioned v1.
      const r = run(gen({ hz: 10, durationS: 0.8, speed: () => 5 }));
      expect(m(r, "speed.max")).toMatchObject({ value: null, reason: "window_too_short", version: "v1" });
    });
  });

  it("inclusive rate and coverage limits hold for computed values (#17)", () => {
    // Exactly 5 Hz over 40 s: 200 samples in 40 s of covered time.
    const r5 = run(gen({ hz: 5, durationS: 40, speed: () => 3 }), { to: T0 + 40_000, expectedIntervalS: 0.2 });
    expect(r5.quality.effectiveHz).toBe(5);
    expect(m(r5, "distance").flags).not.toContain("low_rate");
    // Exactly 90 % coverage (a 4 s hole in 40 s) is not partial; 89.5 % is.
    const at90 = run(gen({ hz: 5, durationS: 40, speed: () => 3, skip: (s) => s > 10.01 && s < 13.99 }), { to: T0 + 40_000, expectedIntervalS: 0.2 });
    expect(at90.quality.coverage).toBe(0.9);
    expect(m(at90, "distance").flags).not.toContain("partial_coverage");
    const under = run(gen({ hz: 5, durationS: 40, speed: () => 3, skip: (s) => s > 10.01 && s < 14.19 }), { to: T0 + 40_000, expectedIntervalS: 0.2 });
    expect(under.quality.coverage).toBeCloseTo(0.895, 9);
    expect(m(under, "distance").flags).toContain("partial_coverage");
    // A real sub-threshold rate still flags.
    const r4 = run(gen({ hz: 4, durationS: 40, speed: () => 3 }), { to: T0 + 40_000, expectedIntervalS: 0.25 });
    expect(m(r4, "distance").flags).toContain("low_rate");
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
      { t0: 0, t1: 1500, dt: 1.5, v: 8, v0: 8, v1: 8, segment: 0 },
      { t0: 1800, t1: 3300, dt: 1.5, v: 8, v0: 8, v1: 8, segment: 1 },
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
    // A measuring strap's readings (not flagged synthetic): the measured control.
    const r = run(gen({ hz: 1, durationS: 60, speed: () => 1, hr, jitter: 0.6, seed: 5 }).map((x) => ({ ...x, synthetic: false })), { expectedIntervalS: 1 });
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

  it("labels heart rate with the same policy as live and replay: sample flag, synthetic or simulated source (audit #273)", () => {
    const base = gen({ hz: 1, durationS: 30, speed: () => 1, hr: () => 120 });
    const at = (src: string, synthetic: boolean) => base.map((x) => ({ ...x, hrSource: src, synthetic }));
    const prov = (s: typeof base) => run(s, { expectedIntervalS: 1, hrMaxBpm: 200 });
    // The iOS Simulator's strap, as stored (source string unchanged), in a synthetic session: simulated, flagged.
    const sim = prov(at("simulated.hrs", true));
    expect(sim.quality.hrProvenance).toBe("synthetic");
    for (const id of ["hr.mean", "hr.max", "load.edwards"]) expect(m(sim, id).flags).toContain("simulated_hr");
    // A simulated source is never measured, even without the sample flag.
    expect(prov(at("simulated.watch", false)).quality.hrProvenance).toBe("synthetic");
    // A synthetic sample is never measured, whatever its source says.
    expect(prov(at("ble.hrs", true)).quality.hrProvenance).toBe("synthetic");
    // Measured controls: a real strap and the watch stay measured, with no simulated flag.
    for (const src of ["ble.hrs", "watch.hk"]) {
      const r = prov(at(src, false));
      expect(r.quality.hrProvenance).toBe("measured");
      expect(m(r, "hr.mean").flags).not.toContain("simulated_hr");
    }
    // The phantom test signal keeps its own label.
    expect(prov(at("phantom.test-signal", true)).quality.hrProvenance).toBe("test-signal");
    // Mixed sources (a simulated strap, then a measured one) are "mixed" and flagged.
    const mixed = prov(base.map((x, i) => ({ ...x, hrSource: i < 15 ? "simulated.hrs" : "ble.hrs", synthetic: i < 15 })));
    expect(mixed.quality.hrProvenance).toBe("mixed");
    expect(m(mixed, "hr.mean").flags).toContain("simulated_hr");
    // No heart rate at all: no provenance.
    expect(prov(base.map((x) => ({ ...x, hr: null, hrSource: null }))).quality.hrProvenance).toBeNull();
  });
});
