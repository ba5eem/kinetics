import { z } from "zod";
import {
  LAB_FAILURE_KINDS,
  LAB_LIMITS,
  MAX_SIM_RATE,
  MEMBER_LIMITS,
  MIN_SIM_RATE,
  POSITIONS,
  PROFILES,
  SCENARIO_NAMES,
  SUPPORTED_SAMPLING_HZ,
} from "@kinetics/simulator";

/** Request validation for the Simulation Lab (P03-M04). Every schema is strict: unknown keys are refused. */

const range = ([lo, hi]: readonly [number, number]) => z.number().min(lo).max(hi);
const optional = ([lo, hi]: readonly [number, number]) => z.number().min(lo).max(hi).nullable().default(null);

export const teamMemberSchema = z
  .object({
    /** Audit #272: the member's stable id; absent for a new member (the server assigns one). */
    id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
    number: z.number().int().min(0).max(99),
    name: z.string().trim().min(1).max(40),
    position: z.enum(POSITIONS as [string, ...string[]]),
    topSpeedMps: optional(MEMBER_LIMITS.topSpeedMps),
    accelMps2: optional(MEMBER_LIMITS.accelMps2),
    hrMaxBpm: optional(MEMBER_LIMITS.hrMaxBpm),
    hrRestBpm: optional(MEMBER_LIMITS.hrRestBpm),
    vo2max: optional(MEMBER_LIMITS.vo2max),
  })
  .strict();

export const teamSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    members: z.array(teamMemberSchema).min(1).max(60),
  })
  .strict();

/** Create a team: give the members, or have them generated (synthetic names and numbers, every characteristic drawn). */
export const createTeamSchema = z.union([
  teamSchema,
  z.object({ name: z.string().trim().min(1).max(80), generate: z.object({ seed: z.number().int().min(0).max(2 ** 31 - 1) }).strict() }).strict(),
]);

const deviceSchema = z
  .object({
    profile: z.enum(Object.keys(PROFILES) as [string, ...string[]]),
    samplingHz: z.number().refine((v) => (SUPPORTED_SAMPLING_HZ as readonly number[]).includes(v), {
      message: `one of ${SUPPORTED_SAMPLING_HZ.join(", ")} Hz`,
    }),
    packetLoss: optional(LAB_LIMITS.packetLoss),
    latencyMs: optional(LAB_LIMITS.latencyMs),
    failuresPerHour: optional(LAB_LIMITS.failuresPerHour),
    missing: optional(LAB_LIMITS.missing),
    noiseM: optional(LAB_LIMITS.noiseM),
  })
  .strict();

const failureSchema = z
  .object({
    device: z.number().int().min(0).max(98),
    kind: z.enum(Object.keys(LAB_FAILURE_KINDS) as [string, ...string[]]),
    atS: z.number().min(0).max(LAB_LIMITS.minutes[1] * 60 * 2),
    durationS: z.number().positive().max(7200).nullable(),
  })
  .strict();

const rate = range([MIN_SIM_RATE, MAX_SIM_RATE]);

/**
 * A new run. There is deliberately no session id: a run always creates its own new
 * synthetic session, so the lab can never write into an existing or real session.
 */
export const createRunSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    teamId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullable(),
    playId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullable().default(null),
    rate,
    scenario: z.enum(SCENARIO_NAMES as [string, ...string[]]),
    minutes: range(LAB_LIMITS.minutes),
    athletes: z.number().int().min(LAB_LIMITS.athletes[0]).max(LAB_LIMITS.athletes[1]).nullable(),
    seed: z.number().int().min(LAB_LIMITS.seed[0]).max(LAB_LIMITS.seed[1]),
    device: deviceSchema,
    failures: z.array(failureSchema).max(LAB_LIMITS.failures),
  })
  .strict();

export const controlSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pause") }).strict(),
  z.object({ action: z.literal("resume") }).strict(),
  z.object({ action: z.literal("stop") }).strict(),
  z.object({ action: z.literal("speed"), rate }).strict(),
]);

export const disconnectSchema = z
  .object({ device: z.number().int().min(0).max(98), durationS: z.number().positive().max(7200).nullable() })
  .strict();

export const reproduceSchema = z.object({ rate: rate.optional() }).strict();

/** Who would run, for how long and how fast, without starting anything. */
export const previewSchema = createRunSchema.omit({ name: true, rate: true });
