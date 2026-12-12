import type { FieldCalibration } from "@kinetics/field";
import type { PlayDoc } from "@kinetics/playbook";
import type { MotionState } from "../motion";
import { heartRateSignal } from "../physiology";
import { SCENARIOS, type Scenario, type ScenarioName } from "./scenarios";
import type { TeamMember } from "./team";
import { DT } from "./world";

export * from "./scenarios";
export * from "./playreps";
export * from "./params";
export * from "./plays";
export * from "./geometry";
export * from "./team";
export { World, DT, type Physique, type Order, type P } from "./world";

export interface BuiltScenario extends Scenario {
  title: string;
  /** Ground-truth motion of each athlete in the given field's frame. */
  motions: ((t: number) => MotionState)[];
  /** SYNTHETIC heart rate (bpm) of each athlete at time t (P03-M03). Keeps recovering after the scenario ends. */
  heartRates: ((t: number) => number | null)[];
  durationS: number;
}

/** Speed (m/s) along a recorded trace at time t; standing still after the end. */
export function traceSpeed(tr: { vx: number[]; vy: number[] }): (t: number) => number {
  return (t: number) => {
    const k = t / DT;
    const i = Math.floor(k);
    if (i < 0) return 0;
    if (i + 1 >= tr.vx.length) return 0;
    const f = k - i;
    const s0 = Math.hypot(tr.vx[i]!, tr.vy[i]!);
    const s1 = Math.hypot(tr.vx[i + 1]!, tr.vy[i + 1]!);
    return s0 + (s1 - s0) * f;
  };
}

/** Simulates a scenario once, deterministically from the seed, and returns per-athlete motion. */
export function buildScenario(
  name: ScenarioName,
  field: FieldCalibration,
  opts: { seed?: number; minutes?: number; athletes?: number; cast?: TeamMember[]; play?: PlayDoc } = {},
): BuiltScenario {
  const def = SCENARIOS[name];
  if (!def) throw new Error(`unknown scenario ${name}`);
  const s = def.build({ seed: opts.seed ?? 1, durationS: (opts.minutes ?? def.defaultMinutes) * 60, athletes: opts.athletes, cast: opts.cast, play: opts.play });
  const heartRates = s.physiques.map((p, i) =>
    p.physiology ? heartRateSignal(p.physiology.heart, traceSpeed(s.world.trace(i))) : () => null,
  );
  return { ...s, title: def.title, motions: s.world.motions(field), heartRates, durationS: s.world.durationS };
}
