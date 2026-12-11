/**
 * SYNTHETIC physiology parameters (P03-M03). Every number is either taken from a
 * source in docs/physiology.md (§ numbers below) or marked ASSUMPTION. They
 * describe published group averages, mostly not of American football players,
 * and nothing here describes a real athlete. Illustrative only: not validated,
 * not for medical, clinical or safety use.
 */
import { gaussian } from "../motion";

type MeanSd = readonly [mean: number, sd: number];

/** Maximal HR, bpm: athletic males aged 16.3 ± 0.8 y, measured (Cicone et al. 2019). §2 */
export const HR_MAX: MeanSd = [200.1, 6.8];

/**
 * Resting HR, bpm: US males aged 16–19, NHANES 1999–2008 (Ostchega et al. 2011): mean 72,
 * 5th–95th percentile 52–92. The SD (12) is derived from that range assuming normality
 * (ASSUMPTION; the report gives the SE of the mean). General population, not athletes. §2
 */
export const HR_REST: MeanSd = [72, 12];

/** VO2peak, ml/kg/min, of high school football players (Boden et al. 2022): linemen vs non-linemen. §3 */
export const VO2MAX = { lineman: [32.8, 6.4] as MeanSd, other: [41.8, 7.9] as MeanSd };

/** Resting oxygen uptake used by the ACSM equations, ml/kg/min. §3 */
export const VO2_REST = 3.5;

/**
 * HR on-kinetics of adolescent males (Lai et al. 2016), s: moderate exercise τ 45 ± 20;
 * heavy exercise fast phase τ 30 ± 8, slow component τ 245 ± 115 with an amplitude of about
 * 20 ± 9 bpm (21 ± 9 and 18 ± 9 reported; which sex each is, is unclear). §4
 */
export const TAU_ON_MODERATE: MeanSd = [45, 20];
export const TAU_ON_HEAVY: MeanSd = [30, 8];
export const SLOW_TAU: MeanSd = [245, 115];
export const SLOW_AMP_BPM: MeanSd = [20, 9];

/**
 * ASSUMPTION: demand (fraction of VO2 reserve) from which the heavy-exercise kinetics and
 * the slow component apply. Lai et al. used intensities relative to the gas-exchange
 * threshold, which we do not model.
 */
export const HEAVY_FROM_VO2R = 0.6;

/**
 * HR recovery time constant, s. Highly trained male soccer players after maximal exercise
 * (Buchheit et al. 2011): post-PHV 73 ± 5 (SE); adult intermittent-sport players after
 * repeated sprints (Bonato et al. 2018): 65–71 ± 21–34 (SD). We use 70 ± 20 (ASSUMPTION
 * combining both). §5
 */
export const TAU_OFF: MeanSd = [70, 20];

/**
 * Critical speed (m/s) and D′ (m) of high-level male rugby players (Kramer et al. 2018,
 * abstract): 3.87 ± 0.55 and 288.2 ± 49.1, no difference between forwards and backs. §6
 */
export const CRITICAL_SPEED: MeanSd = [3.87, 0.55];
export const D_PRIME: MeanSd = [288.2, 49.1];

/**
 * D′ recovery time constants measured in team-sport players during over-ground intermittent
 * running (Vassallo et al. 2020), s: light 119, moderate 190, heavy 336 recovery intensity.
 * ASSUMPTION: light, moderate and heavy correspond to recovery speeds of ≤ 40%, 75% and
 * 100% of critical speed, interpolated linearly between. §6
 */
export const D_PRIME_RECOVERY = [
  { atCs: 0.4, tauS: 119 },
  { atCs: 0.75, tauS: 190 },
  { atCs: 1, tauS: 336 },
] as const;

/**
 * ASSUMPTION (calibrated, §6): fraction of top speed lost when D′ is fully used. Chosen so
 * that 8 × 40 m sprints with 20 s rests give a sprint decrement within the 4.66 ± 2.09%
 * reported for a similar repeated-sprint test (Glaister et al. 2009; that test was a shuttle
 * with turns, ours is straight).
 */
export const OUTPUT_LOSS_AT_EMPTY = 0.45;

/** Individual values are drawn within ±1.5 SD of the mean (ASSUMPTION, as for movement). */
export const PHYS_SD_LIMIT = 1.5;

export interface HeartParams {
  hrRest: number;
  hrMax: number;
  vo2max: number;
  tauOnModerate: number;
  tauOnHeavy: number;
  tauOff: number;
  slowTau: number;
  slowAmp: number;
}

export interface FatigueParams {
  /** Critical speed, m/s. */
  cs: number;
  /** Distance that can be run above critical speed, m. */
  dPrime: number;
  /** Fraction of top speed lost when D′ is used up. */
  lossAtEmpty: number;
}

export interface AthletePhysiology {
  heart: HeartParams;
  fatigue: FatigueParams;
}

const draw = (rand: () => number, [mean, sd]: MeanSd, min: number) =>
  Math.max(min, mean + sd * Math.max(-PHYS_SD_LIMIT, Math.min(PHYS_SD_LIMIT, gaussian(rand))));

/** A synthetic individual. Linemen draw from the linemen VO2 distribution; everything else is shared. */
export function physiologyFor(lineman: boolean, rand: () => number): AthletePhysiology {
  const hrMax = draw(rand, HR_MAX, 150);
  // Resting HR stays well below maximum.
  const hrRest = Math.min(draw(rand, HR_REST, 40), hrMax - 80);
  // One draw for the on-kinetics: a quicker responder is quicker at both intensities.
  const z = Math.max(-PHYS_SD_LIMIT, Math.min(PHYS_SD_LIMIT, gaussian(rand)));
  return {
    heart: {
      hrRest,
      hrMax,
      vo2max: draw(rand, lineman ? VO2MAX.lineman : VO2MAX.other, 20),
      tauOnModerate: Math.max(10, TAU_ON_MODERATE[0] + z * TAU_ON_MODERATE[1]),
      tauOnHeavy: Math.max(10, TAU_ON_HEAVY[0] + z * TAU_ON_HEAVY[1]),
      tauOff: draw(rand, TAU_OFF, 30),
      slowTau: draw(rand, SLOW_TAU, 60),
      slowAmp: draw(rand, SLOW_AMP_BPM, 0),
    },
    fatigue: {
      cs: draw(rand, CRITICAL_SPEED, 2.5),
      dPrime: draw(rand, D_PRIME, 100),
      lossAtEmpty: OUTPUT_LOSS_AT_EMPTY,
    },
  };
}
