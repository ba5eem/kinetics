import type { FieldCalibration } from "@kinetics/field";
import type { MotionState } from "../motion";
import { SCENARIOS, type Scenario, type ScenarioName } from "./scenarios";

export * from "./scenarios";
export * from "./params";
export * from "./plays";
export * from "./geometry";
export { World, DT, type Physique, type Order, type P } from "./world";

export interface BuiltScenario extends Scenario {
  title: string;
  /** Ground-truth motion of each athlete in the given field's frame. */
  motions: ((t: number) => MotionState)[];
  durationS: number;
}

/** Simulates a scenario once, deterministically from the seed, and returns per-athlete motion. */
export function buildScenario(
  name: ScenarioName,
  field: FieldCalibration,
  opts: { seed?: number; minutes?: number; athletes?: number } = {},
): BuiltScenario {
  const def = SCENARIOS[name];
  if (!def) throw new Error(`unknown scenario ${name}`);
  const s = def.build({ seed: opts.seed ?? 1, durationS: (opts.minutes ?? def.defaultMinutes) * 60, athletes: opts.athletes });
  return { ...s, title: def.title, motions: s.world.motions(field), durationS: s.world.durationS };
}
