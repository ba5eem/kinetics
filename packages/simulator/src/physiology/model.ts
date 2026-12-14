/**
 * SYNTHETIC heart rate and fatigue (P03-M03, docs/physiology.md). Illustrative and
 * unvalidated; never for medical, clinical or safety decisions.
 *
 * Heart rate: movement → oxygen demand (ACSM walking/running equations, with the cost of
 * accelerating from the equivalent-slope method) → target HR from the %VO2 reserve =
 * %HR reserve relation → first-order on/off kinetics plus a slow component.
 *
 * Fatigue: a D′ balance on critical speed; the athlete's top speed falls as D′ is used.
 */
import { D_PRIME_RECOVERY, HEAVY_FROM_VO2R, VO2_REST, type FatigueParams, type HeartParams } from "./params";

const G = 9.81;
/** ACSM: walking costs 0.1 and running 0.2 ml O2/kg per metre (horizontal). §3 */
const WALK_COST = 0.1;
const RUN_COST = 0.2;
/** ASSUMPTION: walking below 1.67 m/s (100 m/min), running above 2.23 m/s (134 m/min), blended between. §3 */
const WALK_TOP = 1.67;
const RUN_FROM = 2.23;

/**
 * Energy cost of running on a slope i (J/kg/m), valid for −0.45 < i < 0.45
 * (Minetti et al. 2002, as given by Minetti & Pavei 2018). §3
 */
export function slopeCost(i: number): number {
  return 155.4 * i ** 5 - 30.4 * i ** 4 - 43.3 * i ** 3 + 46.3 * i ** 2 + 19.5 * i + 3.6;
}

/**
 * Relative cost of running while accelerating forward at `a` (m/s²), against constant speed:
 * equivalent slope ES = a/g, equivalent mass EM = √(ES² + 1), cost = C(ES) · EM / C(0). §3
 * ES is clamped to the polynomial's valid range.
 */
export function accelerationCostFactor(a: number): number {
  const es = Math.max(-0.45, Math.min(0.45, a / G));
  return (slopeCost(es) * Math.sqrt(es * es + 1)) / slopeCost(0);
}

/** Oxygen demand, ml/kg/min, of moving at `speed` (m/s) while accelerating at `accel` (m/s²). */
export function vo2Demand(speed: number, accel: number): number {
  const v = Math.max(0, speed);
  const blend = Math.max(0, Math.min(1, (v - WALK_TOP) / (RUN_FROM - WALK_TOP)));
  const perMetre = WALK_COST + (RUN_COST - WALK_COST) * blend;
  return VO2_REST + perMetre * v * 60 * accelerationCostFactor(v < 0.05 ? 0 : accel);
}

/** First-order step toward `target` with time constant `tau`. */
const toward = (x: number, target: number, dt: number, tau: number) => x + (target - x) * (1 - Math.exp(-dt / tau));

/** Heart-rate state of one synthetic athlete. Step it in time order. */
export class Heart {
  private fast: number;
  private slow = 0;
  constructor(readonly p: HeartParams) {
    this.fast = p.hrRest;
  }
  /** Fraction of VO2 reserve demanded (may exceed 1 for sprints). */
  demand(speed: number, accel: number) {
    return Math.max(0, (vo2Demand(speed, accel) - VO2_REST) / (this.p.vo2max - VO2_REST));
  }
  /** Advances by `dt` seconds and returns HR in bpm. */
  step(speed: number, accel: number, dt: number): number {
    const { hrRest, hrMax } = this.p;
    const d = this.demand(speed, accel);
    const heavy = d >= HEAVY_FROM_VO2R;
    // %HR reserve = %VO2 reserve (Dalleck & Kravitz 2006), capped at the maximum.
    const target = hrRest + Math.min(1, d) * (hrMax - hrRest);
    const tau = target > this.fast ? (heavy ? this.p.tauOnHeavy : this.p.tauOnModerate) : this.p.tauOff;
    this.fast = toward(this.fast, target, dt, tau);
    // The slow component builds during heavy work and fades with the same time constant (ASSUMPTION for the fade).
    this.slow = toward(this.slow, heavy ? this.p.slowAmp : 0, dt, this.p.slowTau);
    return this.value;
  }
  get value() {
    return Math.min(this.p.hrMax, this.fast + this.slow);
  }
}

/** D′ balance of one synthetic athlete: how much of the distance above critical speed is left. */
export class DPrimeBalance {
  balance: number;
  constructor(readonly p: FatigueParams) {
    this.balance = p.dPrime;
  }
  /** Recovery time constant at a given recovery speed (Vassallo et al. 2020 values, mapping ASSUMED). */
  recoveryTau(speed: number) {
    const r = Math.max(0, speed / this.p.cs);
    const pts = D_PRIME_RECOVERY;
    if (r <= pts[0].atCs) return pts[0].tauS;
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1]!;
      const b = pts[k]!;
      if (r <= b.atCs) return a.tauS + ((r - a.atCs) / (b.atCs - a.atCs)) * (b.tauS - a.tauS);
    }
    return pts[pts.length - 1]!.tauS;
  }
  step(speed: number, dt: number) {
    if (speed > this.p.cs) this.balance = Math.max(0, this.balance - (speed - this.p.cs) * dt);
    else this.balance = this.p.dPrime - (this.p.dPrime - this.balance) * Math.exp(-dt / this.recoveryTau(speed));
  }
  /** Fraction of D′ left, 0–1. */
  get fraction() {
    return this.balance / this.p.dPrime;
  }
  /** Multiplier on top speed (1 = fresh). */
  get output() {
    return 1 - this.p.lossAtEmpty * (1 - this.fraction);
  }
}

/** Step of the heart-rate series computed for devices, s. */
export const HR_STEP_S = 0.1;

/**
 * A heart-rate signal for a device: HR at time t (s since the athlete's start), computed
 * lazily in time order from the athlete's speed. Values are whole bpm (as devices report).
 */
export function heartRateSignal(p: HeartParams, speedAt: (t: number) => number): (t: number) => number {
  const heart = new Heart(p);
  const hr: number[] = [p.hrRest];
  let lastSpeed = Math.max(0, speedAt(0));
  return (t: number) => {
    const k = Math.max(0, Math.round(t / HR_STEP_S));
    while (hr.length <= k) {
      const sp = Math.max(0, speedAt(hr.length * HR_STEP_S));
      hr.push(heart.step(sp, (sp - lastSpeed) / HR_STEP_S, HR_STEP_S));
      lastSpeed = sp;
    }
    return Math.round(hr[k]!);
  };
}
