import { gaussian } from "../motion";
import type { Position } from "./plays";
import type { Physique } from "./world";

/**
 * Movement parameters of the synthetic football scenarios. Every number is
 * either taken from a source listed in docs/football-movement.md (§2, §3) or
 * marked ASSUMPTION there. Nothing here describes a real athlete.
 */

/**
 * Horizontal sprint force–velocity profiles of 81 collegiate American football
 * players, by group (Hill et al. 2024, Int J Strength Cond, Table 2):
 * V0 (m/s) and F0 (N/kg) as mean ± SD.
 * In the mono-exponential sprint model (Samozino et al. 2016), v(t) = V0 (1 − e^(−t/τ))
 * with τ = V0 / F0, so F0 is the acceleration at the start of a sprint (m/s²).
 *
 * These are COLLEGIATE values. We found no verifiable high-school sprint profile
 * data; high-school players are expected to be slower on average. See docs §2.
 */
export const SPRINT_PROFILE = {
  big: { v0: [8.6, 1.0], f0: [5.5, 1.3], positions: ["OL", "DL"] },
  bigSkill: { v0: [9.1, 0.9], f0: [6.6, 1.5], positions: ["LB", "TE", "RB", "FB"] },
  skill: { v0: [9.3, 0.9], f0: [6.8, 1.1], positions: ["QB", "WR", "CB", "S"] },
} as const satisfies Record<string, { v0: [number, number]; f0: [number, number]; positions: Position[] }>;

/** Individual values are drawn within ±1.5 SD of the group mean (ASSUMPTION: keeps out implausible extremes). */
export const SD_LIMIT = 1.5;

/** Fastest ball-carrier speed reported by NFL Next Gen Stats in 2016: 23.24 mph = 10.39 m/s. No athlete may exceed it. */
export const SPEED_CEILING_MPS = 10.39;

/** ASSUMPTION: maximum braking and turning accelerations (m/s²); no verifiable football source found. */
export const DECEL_RANGE: readonly [number, number] = [4, 6];
export const LATERAL_RANGE: readonly [number, number] = [3.5, 5];

/** Walking: between "usual" (1.31 m/s) and "medium" (1.47 m/s) outdoor pace (Murtagh et al. 2021). */
export const WALK_MPS = 1.4;
/** Jogging: inside Wellman et al. (2016)'s "cruising jog" band, 10.1–16.0 km/h (2.8–4.4 m/s). */
export const JOG_MPS = 3.0;

/** ASSUMPTION: delay before a defender reacts to a receiver's move, a throw or a hand-off (s). */
export const REACTION_S: readonly [number, number] = [0.3, 0.5];
/** ASSUMPTION: average horizontal ball speed of a pass (m/s), used only to time the catch. */
export const BALL_SPEED_MPS = 15;

export function groupOf(p: Position): keyof typeof SPRINT_PROFILE {
  for (const [g, v] of Object.entries(SPRINT_PROFILE)) if ((v.positions as readonly Position[]).includes(p)) return g as keyof typeof SPRINT_PROFILE;
  throw new Error(`no sprint profile group for ${p}`);
}

const truncated = (rand: () => number, [mean, sd]: readonly [number, number]) => mean + sd * Math.max(-SD_LIMIT, Math.min(SD_LIMIT, gaussian(rand)));

/** An individual synthetic physique for a position, from the group's distribution. */
export function physiqueFor(p: Position, rand: () => number): Physique {
  const g = SPRINT_PROFILE[groupOf(p)];
  const vmax = Math.min(SPEED_CEILING_MPS, truncated(rand, g.v0));
  const f0 = truncated(rand, g.f0);
  const between = ([lo, hi]: readonly [number, number]) => lo + (hi - lo) * rand();
  return { vmax, tau: vmax / f0, dmax: between(DECEL_RANGE), latMax: between(LATERAL_RANGE) };
}

/** Distance covered after t seconds of a maximal sprint from standing (Samozino et al. 2016, eq. 3). */
export const sprintDistance = (vmax: number, tau: number, t: number) => vmax * (t + tau * Math.exp(-t / tau)) - vmax * tau;
