import { describe, expect, it } from "vitest";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { seededRandom } from "../motion";
import { World, buildScenario, type ScenarioEvent } from "../football";
import {
  CRITICAL_SPEED,
  D_PRIME,
  DPrimeBalance,
  HR_MAX,
  HR_REST,
  Heart,
  OUTPUT_LOSS_AT_EMPTY,
  PHYS_SD_LIMIT,
  SLOW_AMP_BPM,
  SLOW_TAU,
  TAU_OFF,
  TAU_ON_HEAVY,
  TAU_ON_MODERATE,
  VO2MAX,
  accelerationCostFactor,
  heartRateSignal,
  physiologyFor,
  slopeCost,
  vo2Demand,
  type AthletePhysiology,
  type HeartParams,
} from "./index";

/** The mean synthetic individual (a non-lineman). */
const MEAN: AthletePhysiology = {
  heart: {
    hrRest: HR_REST[0], hrMax: HR_MAX[0], vo2max: VO2MAX.other[0],
    tauOnModerate: TAU_ON_MODERATE[0], tauOnHeavy: TAU_ON_HEAVY[0], tauOff: TAU_OFF[0],
    slowTau: SLOW_TAU[0], slowAmp: SLOW_AMP_BPM[0],
  },
  fatigue: { cs: CRITICAL_SPEED[0], dPrime: D_PRIME[0], lossAtEmpty: OUTPUT_LOSS_AT_EMPTY },
};

/** Runs a heart at a constant speed for `seconds`, returning HR every 0.1 s. */
function run(h: Heart, speed: number, seconds: number) {
  const out: number[] = [];
  for (let k = 0; k < Math.round(seconds / 0.1); k++) out.push(h.step(speed, 0, 0.1));
  return out;
}

describe("oxygen demand (ACSM equations with the cost of accelerating)", () => {
  it("matches the ACSM walking and running equations on the flat", () => {
    expect(vo2Demand(0, 0)).toBeCloseTo(3.5, 9);
    expect(vo2Demand(1.4, 0)).toBeCloseTo(3.5 + 0.1 * 1.4 * 60, 9);
    expect(vo2Demand(3, 0)).toBeCloseTo(3.5 + 0.2 * 3 * 60, 9);
    // Between walking and running the cost per metre is blended, so demand never falls as speed rises.
    let prev = 0;
    for (let v = 0; v <= 10; v += 0.05) {
      expect(vo2Demand(v, 0)).toBeGreaterThanOrEqual(prev);
      prev = vo2Demand(v, 0);
    }
  });

  it("uses the Minetti polynomial: 3.6 J/kg/m on the flat, more uphill (accelerating), less gently downhill", () => {
    expect(slopeCost(0)).toBeCloseTo(3.6, 9);
    expect(accelerationCostFactor(0)).toBeCloseTo(1, 9);
    expect(accelerationCostFactor(2)).toBeGreaterThan(1.5);
    expect(accelerationCostFactor(4)).toBeGreaterThan(accelerationCostFactor(2));
    expect(accelerationCostFactor(-1)).toBeLessThan(1);
    // Clamped at the polynomial's valid range (|ES| < 0.45).
    expect(accelerationCostFactor(20)).toBeCloseTo(accelerationCostFactor(0.45 * 9.81), 9);
  });
});

describe("synthetic heart", () => {
  it("stays at resting HR when standing still", () => {
    const hr = run(new Heart(MEAN.heart), 0, 120);
    expect(Math.max(...hr)).toBeCloseTo(MEAN.heart.hrRest, 9);
  });

  it("settles where %HR reserve = %VO2 reserve for moderate work, with the moderate time constant", () => {
    const p = MEAN.heart;
    const speed = 1.4; // walking
    const d = (vo2Demand(speed, 0) - 3.5) / (p.vo2max - 3.5);
    expect(d).toBeLessThan(0.6);
    const expected = p.hrRest + d * (p.hrMax - p.hrRest);
    const hr = run(new Heart(p), speed, 600);
    expect(hr.at(-1)!).toBeCloseTo(expected, 1);
    // 63% of the rise after one time constant.
    const k = Math.round(p.tauOnModerate / 0.1) - 1;
    expect((hr[k]! - p.hrRest) / (expected - p.hrRest)).toBeCloseTo(1 - Math.exp(-1), 2);
  });

  it("rises faster in heavy work, adds the slow component, and never passes HRmax", () => {
    const p = MEAN.heart;
    const hr = run(new Heart(p), 3.5, 900);
    expect(Math.max(...hr)).toBeLessThanOrEqual(p.hrMax + 1e-9);
    expect(hr.at(-1)!).toBeCloseTo(p.hrMax, 0);
    // Moderate work below heavy: no slow component, so it stays at the %VO2R target.
    const easy: HeartParams = { ...p, vo2max: 60 };
    const h = new Heart(easy);
    const target = easy.hrRest + ((vo2Demand(2.5, 0) - 3.5) / (60 - 3.5)) * (easy.hrMax - easy.hrRest);
    expect(run(h, 2.5, 1500).at(-1)!).toBeCloseTo(target, 1);
    // Heavy work at the same fitness: the slow component adds up to its amplitude.
    const heavySpeed = 3.0;
    const heavyTarget = easy.hrRest + ((vo2Demand(heavySpeed, 0) - 3.5) / (60 - 3.5)) * (easy.hrMax - easy.hrRest);
    const heavy = run(new Heart(easy), heavySpeed, 2400).at(-1)!;
    expect(heavy - heavyTarget).toBeGreaterThan(0.9 * easy.slowAmp);
    expect(heavy - heavyTarget).toBeLessThanOrEqual(easy.slowAmp + 1e-6);
  });

  it("recovers after work with the recovery time constant, toward rest plus the fading slow component", () => {
    const p = MEAN.heart;
    const h = new Heart(p);
    run(h, 5, 240);
    const peak = h.value;
    const rec = run(h, 0, 600);
    expect(rec.every((v, k) => k === 0 || v <= rec[k - 1]! + 1e-9)).toBe(true);
    expect(peak - rec[599]!).toBeGreaterThan(30);
    expect(rec.at(-1)!).toBeGreaterThan(p.hrRest);
    expect(rec.at(-1)!).toBeLessThan(p.hrRest + 15);
  });

  it("the device signal is lazily computed, deterministic, whole bpm, and follows the speed it is given", () => {
    const speed = (t: number) => (t % 60 < 15 ? 6 : 0);
    const a = heartRateSignal(MEAN.heart, speed);
    const b = heartRateSignal(MEAN.heart, speed);
    const late = a(300);
    expect(Number.isInteger(late)).toBe(true);
    for (let t = 0; t <= 300; t += 7.3) expect(b(t)).toBe(a(t));
    // Higher at the end of a 15 s effort than at its start.
    expect(a(134.9)).toBeGreaterThan(a(120));
  });
});

describe("synthetic individuals", () => {
  it("draw every parameter within ±1.5 SD of its source, with linemen less aerobically fit", () => {
    const rand = seededRandom(3);
    const within = (v: number, [m, sd]: readonly [number, number]) => v >= m - PHYS_SD_LIMIT * sd - 1e-9 && v <= m + PHYS_SD_LIMIT * sd + 1e-9;
    const lines: number[] = [];
    const others: number[] = [];
    for (let k = 0; k < 400; k++) {
      const lineman = k % 2 === 0;
      const { heart: h, fatigue: f } = physiologyFor(lineman, rand);
      expect(within(h.hrMax, HR_MAX)).toBe(true);
      expect(h.hrRest).toBeGreaterThanOrEqual(40);
      expect(h.hrRest).toBeLessThanOrEqual(h.hrMax - 80);
      expect(within(h.vo2max, lineman ? VO2MAX.lineman : VO2MAX.other)).toBe(true);
      expect(within(h.tauOnHeavy, TAU_ON_HEAVY)).toBe(true);
      expect(within(h.tauOff, TAU_OFF)).toBe(true);
      expect(within(f.cs, CRITICAL_SPEED)).toBe(true);
      expect(within(f.dPrime, D_PRIME)).toBe(true);
      (lineman ? lines : others).push(h.vo2max);
    }
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(lines)).toBeLessThan(mean(others) - 5);
  });
});

describe("D′ balance (fatigue)", () => {
  it("uses (v − CS)·t above critical speed and recovers exponentially below it", () => {
    const f = MEAN.fatigue;
    const b = new DPrimeBalance(f);
    for (let k = 0; k < 100; k++) b.step(f.cs + 2, 0.1);
    expect(b.balance).toBeCloseTo(f.dPrime - 20, 6);
    expect(b.output).toBeCloseTo(1 - f.lossAtEmpty * (20 / f.dPrime), 9);
    const used = f.dPrime - b.balance;
    for (let k = 0; k < 1190; k++) b.step(0, 0.1); // 119 s of light recovery = one time constant
    expect(f.dPrime - b.balance).toBeCloseTo(used * Math.exp(-1), 1);
    // Recovery is slower at higher recovery speeds (Vassallo et al. 2020).
    expect(b.recoveryTau(0)).toBe(119);
    expect(b.recoveryTau(0.75 * f.cs)).toBeCloseTo(190, 9);
    expect(b.recoveryTau(f.cs)).toBeCloseTo(336, 9);
    // Never below empty.
    for (let k = 0; k < 10_000; k++) b.step(f.cs + 5, 0.1);
    expect(b.balance).toBe(0);
    expect(b.output).toBeCloseTo(1 - f.lossAtEmpty, 9);
  });

  it("8 × 40 m sprints with 20 s rests: sprint decrement within the reported 4.66 ± 2.09% (Glaister et al. 2009)", () => {
    const w = new World([{ at: { x: 30, y: 20 }, phys: { vmax: 9.3, tau: 9.3 / 6.8, dmax: 5, latMax: 4, physiology: MEAN } }]);
    const times: number[] = [];
    let dir = 1;
    for (let r = 0; r < 8; r++) {
      const target = w.pos(0).x + dir * 40;
      w.order(0, { kind: "go", to: { x: target + dir * 5, y: 20 }, speed: 12, stop: true });
      const t0 = w.t;
      w.runUntil(() => dir * (w.pos(0).x - target) >= 0, 30);
      times.push(w.t - t0);
      const end = w.t;
      w.settle(10);
      w.run(Math.max(0, 20 - (w.t - end)));
      dir = -dir;
    }
    const best = Math.min(...times);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const decrement = (mean / best - 1) * 100;
    expect(decrement).toBeGreaterThan(4.66 - 2.09);
    expect(decrement).toBeLessThan(4.66 + 2.09);
    // Later sprints are slower than the first.
    expect(times.at(-1)!).toBeGreaterThan(times[0]!);
  });
});

describe("physiology in the football scenarios", () => {
  const cond = buildScenario("conditioning", SYNTHETIC_DEMO_FIELD, { seed: 1 });

  it("heart rate stays within each athlete's resting and maximum HR and is deterministic", () => {
    const again = buildScenario("conditioning", SYNTHETIC_DEMO_FIELD, { seed: 1 });
    cond.heartRates.forEach((f, i) => {
      const { hrRest, hrMax } = cond.physiques[i]!.physiology!.heart;
      for (let t = 0; t < cond.durationS + 120; t += 1) {
        const v = f(t)!;
        expect(v).toBeGreaterThanOrEqual(Math.round(hrRest));
        expect(v).toBeLessThanOrEqual(Math.round(hrMax));
        if (t % 20 === 0) expect(again.heartRates[i]!(t)).toBe(v);
      }
    });
  });

  it("heart rate responds to activity: higher at the end of each 40-yard sprint's recovery window than before it", () => {
    const sprints = cond.events.filter((e): e is Extract<ScenarioEvent, { kind: "sprint" }> => e.kind === "sprint");
    expect(sprints.length).toBeGreaterThan(20);
    let rose = 0;
    for (const e of sprints) {
      const f = cond.heartRates[e.athlete]!;
      if (f(e.t + 8)! > f(e.t)!) rose++;
    }
    expect(rose / sprints.length).toBeGreaterThan(0.95);
  });

  it("recovers after the hardest effort: median 60 s drop within the reported 41–46 ± 12 bpm range ± 2 SD (Bonato et al. 2018)", () => {
    const drops = cond.heartRates.map((f) => {
      let peak = 0;
      let at = 0;
      for (let t = 0; t < cond.durationS - 60; t += 0.5) {
        const v = f(t)!;
        if (v > peak) [peak, at] = [v, t];
      }
      return peak - f(at + 60)!;
    });
    drops.sort((a, b) => a - b);
    const median = drops[Math.floor(drops.length / 2)]!;
    expect(median).toBeGreaterThan(41 - 2 * 12.4);
    expect(median).toBeLessThan(46 + 2 * 11.5);
  });

  it("output falls with hard running and recovers with rest; individuals differ", () => {
    const outs = cond.athletes.map((_, i) => cond.world.trace(i).output);
    const minOut = Math.min(...outs.map((o) => Math.min(...o)));
    expect(minOut).toBeLessThan(0.95);
    expect(minOut).toBeGreaterThanOrEqual(1 - OUTPUT_LOSS_AT_EMPTY);
    // The last sample of each athlete (after the walk-backs and rests) is higher than the athlete's lowest.
    const recovered = outs.filter((o) => o.at(-1)! > Math.min(...o) + 0.01).length;
    expect(recovered).toBeGreaterThan(outs.length * 0.8);
    const peaks = cond.heartRates.map((f) => Math.max(...Array.from({ length: 100 }, (_, k) => f((k * cond.durationS) / 100)!)));
    expect(new Set(peaks).size).toBeGreaterThan(10);
  });

  it("in the scrimmage, players on the field during plays have a higher heart rate than substitutes in the team area", () => {
    const s = buildScenario("scrimmage", SYNTHETIC_DEMO_FIELD, { seed: 1 });
    const snaps = s.events.filter((e): e is Extract<ScenarioEvent, { kind: "snap" }> => e.kind === "snap");
    let on = 0;
    let onN = 0;
    let off = 0;
    let offN = 0;
    for (const e of snaps.slice(5)) {
      const playing = new Set([...e.offense, ...e.defense]);
      s.athletes.forEach((_, i) => {
        const v = s.heartRates[i]!(e.t + 4)!;
        if (playing.has(i)) [on, onN] = [on + v, onN + 1];
        else [off, offN] = [off + v, offN + 1];
      });
    }
    expect(offN).toBeGreaterThan(0);
    expect(on / onN).toBeGreaterThan(off / offN + 5);
  });
});
