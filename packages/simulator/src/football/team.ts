import { seededRandom } from "../motion";
import type { AthletePhysiology } from "../physiology";
import { SPEED_CEILING_MPS } from "./params";
import type { Position } from "./plays";
import type { Physique } from "./world";

/**
 * P03-M04 — virtual teams for the Simulation Lab.
 *
 * A virtual team is a list of SYNTHETIC athletes: a jersey number, a display
 * name, a position, and optional characteristics. A characteristic left `null`
 * is drawn from the published group distribution for the position, exactly as
 * without a team (docs/football-movement.md, docs/physiology.md). A value set
 * here replaces that draw. Nothing here describes a real athlete.
 */
export interface TeamMember {
  /**
   * Stable identity of this synthetic athlete within the Lab (audit #272), unique within the team. It survives
   * renaming, renumbering and reordering, and becomes the athlete id of every run cast from the team. Absent in
   * teams and runs made before it existed.
   */
  id?: string;
  /** Jersey number, 0–99, unique within the team. */
  number: number;
  /** Display name. Synthetic: never a real student's name (no real student data before P07). */
  name: string;
  position: Position;
  /** Top running speed, m/s. */
  topSpeedMps: number | null;
  /** Acceleration at the start of a sprint (F0), m/s². */
  accelMps2: number | null;
  /** Maximal heart rate, bpm (synthetic physiology only). */
  hrMaxBpm: number | null;
  /** Resting heart rate, bpm. */
  hrRestBpm: number | null;
  /** Maximal oxygen uptake, ml/kg/min. */
  vo2max: number | null;
}

export const POSITIONS: Position[] = ["QB", "RB", "FB", "WR", "TE", "OL", "DL", "LB", "CB", "S"];

/**
 * Input limits for the characteristics. They only keep the simulation inside the
 * ranges its models were built for (the lower and upper ends of the cited group
 * distributions, widened); they are NOT norms or targets for real athletes.
 */
export const MEMBER_LIMITS = {
  topSpeedMps: [4, SPEED_CEILING_MPS],
  accelMps2: [2, 10],
  hrMaxBpm: [150, 220],
  hrRestBpm: [40, 100],
  vo2max: [20, 75],
} as const;
/** Resting HR must be at least this far below maximal HR (as in the physiology draws). */
export const MIN_HR_RESERVE_BPM = 60;

/** A member id: letters, digits, "_" and "-", 1–40 characters (it becomes part of an athlete id). */
export const MEMBER_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export function validateMember(m: TeamMember): string[] {
  const e: string[] = [];
  if (m.id !== undefined && !MEMBER_ID_RE.test(m.id)) e.push(`#${m.number}: id must be 1–40 letters, digits, "_" or "-"`);
  if (!(Number.isInteger(m.number) && m.number >= 0 && m.number <= 99)) e.push(`#${m.number}: number must be a whole number 0–99`);
  if (!m.name.trim() || m.name.length > 40) e.push(`#${m.number}: name must be 1–40 characters`);
  if (!POSITIONS.includes(m.position)) e.push(`#${m.number}: unknown position ${m.position}`);
  for (const [k, [lo, hi]] of Object.entries(MEMBER_LIMITS) as [keyof typeof MEMBER_LIMITS, readonly [number, number]][]) {
    const v = m[k];
    if (v !== null && !(Number.isFinite(v) && v >= lo && v <= hi)) e.push(`#${m.number}: ${k} must be between ${lo} and ${hi}`);
  }
  if (m.hrMaxBpm !== null && m.hrRestBpm !== null && m.hrMaxBpm - m.hrRestBpm < MIN_HR_RESERVE_BPM)
    e.push(`#${m.number}: resting HR must be at least ${MIN_HR_RESERVE_BPM} bpm below maximal HR`);
  return e;
}

export function validateTeam(members: TeamMember[]): string[] {
  const e: string[] = [];
  if (members.length < 1 || members.length > 60) e.push("a team has 1–60 athletes");
  const seen = new Set<number>();
  const ids = new Set<string>();
  for (const m of members) {
    if (seen.has(m.number)) e.push(`number ${m.number} is used twice`);
    seen.add(m.number);
    if (m.id !== undefined) {
      if (ids.has(m.id)) e.push(`member id ${m.id} is used twice`);
      ids.add(m.id);
    }
    e.push(...validateMember(m));
  }
  return e;
}

/** The 11-on-11 scrimmage squad (28): every scenario can be cast from it without fillers. */
export const DEFAULT_TEAM_POSITIONS: Position[] = [
  "QB", "RB", "FB", "TE", "WR", "WR", "WR", "OL", "OL", "OL", "OL", "OL", "OL", "WR",
  "DL", "DL", "DL", "DL", "LB", "LB", "LB", "CB", "CB", "S", "S", "DL", "LB", "CB",
];

/** Illustrative number ranges by position (a common convention; not a rule this software enforces). */
const NUMBER_RANGES: Record<Position, [number, number][]> = {
  QB: [[1, 19]], RB: [[20, 49]], FB: [[30, 49]], WR: [[1, 19], [80, 89]], TE: [[80, 89], [40, 49]],
  OL: [[50, 79]], DL: [[90, 99], [50, 79]], LB: [[40, 59], [90, 99]], CB: [[20, 39], [1, 19]], S: [[20, 49]],
};

/** A synthetic team: positions in order, illustrative jersey numbers, every characteristic drawn (null). */
export function generateTeam(seed: number, positions: Position[] = DEFAULT_TEAM_POSITIONS): TeamMember[] {
  const rand = seededRandom(seed * 104729 + 17);
  const used = new Set<number>();
  const counts: Partial<Record<Position, number>> = {};
  return positions.map((position) => {
    counts[position] = (counts[position] ?? 0) + 1;
    let number = -1;
    for (const [lo, hi] of NUMBER_RANGES[position]) {
      const free = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).filter((n) => !used.has(n));
      if (free.length) {
        number = free[Math.floor(rand() * free.length)]!;
        break;
      }
    }
    if (number < 0) number = Array.from({ length: 100 }, (_, i) => i).find((n) => !used.has(n))!;
    used.add(number);
    return {
      number, name: `Synthetic ${position} ${counts[position]}`, position,
      topSpeedMps: null, accelMps2: null, hrMaxBpm: null, hrRestBpm: null, vo2max: null,
    };
  });
}

/** A scenario slot filled from a team: the member, or null for a generated filler. */
export function castSlots(positions: Position[], cast: TeamMember[]): (TeamMember | null)[] {
  const free = [...cast];
  return positions.map((p) => {
    const i = free.findIndex((m) => m.position === p);
    return i < 0 ? null : free.splice(i, 1)[0]!;
  });
}

/** Applies a member's set characteristics on top of the drawn physique and physiology. */
export function applyMember(phys: Physique, m: TeamMember): Physique {
  const f0 = m.accelMps2 ?? phys.vmax / phys.tau;
  const vmax = m.topSpeedMps ?? phys.vmax;
  let physiology: AthletePhysiology | undefined = phys.physiology;
  if (physiology) {
    const heart = { ...physiology.heart };
    if (m.hrMaxBpm !== null) heart.hrMax = m.hrMaxBpm;
    if (m.hrRestBpm !== null) heart.hrRest = m.hrRestBpm;
    // Keep a heart-rate reserve: adjust the DRAWN value, never the one that was set.
    if (m.hrRestBpm !== null && m.hrMaxBpm === null) heart.hrMax = Math.max(heart.hrMax, heart.hrRest + MIN_HR_RESERVE_BPM);
    else heart.hrRest = Math.min(heart.hrRest, heart.hrMax - MIN_HR_RESERVE_BPM);
    if (m.vo2max !== null) heart.vo2max = m.vo2max;
    physiology = { ...physiology, heart };
  }
  return { ...phys, vmax, tau: vmax / f0, ...(physiology ? { physiology } : {}) };
}
