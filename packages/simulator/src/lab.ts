import type { FieldCalibration } from "@kinetics/field";
import { PROFILES, SUPPORTED_SAMPLING_HZ, validateProfile, type DeviceProfile, type PhantomFaults } from "./device";
import { SCENARIOS, FIXED_SQUAD, validateTeam, type ScenarioName, type TeamMember } from "./football";
import { buildRoster, type PhantomSpec } from "./phantom";
import { validatePlay, type PlayDoc } from "@kinetics/playbook";
import { MAX_SIM_RATE } from "./clock";

/**
 * P03-M04 — Simulation Lab run specification.
 *
 * Everything that decides the telemetry of a lab run is in a `LabRunSpec` plus
 * the simulated start time. Building the same spec twice gives the same phantom
 * devices; running them on the same simulated start time gives the same
 * samples (seq, timestamps, positions, heart rate, battery, nulls) at any
 * simulation speed. Speed and pauses only change when things are sent.
 */

export type LabFailureKind = "outage" | "battery" | "late" | "duplicates" | "position-gaps";

export interface LabFailure {
  /** Index of the device in the run's roster (0-based). */
  device: number;
  kind: LabFailureKind;
  /** Seconds after the start (outage, battery). Ignored by the other kinds, which last the whole run. */
  atS: number;
  /** Outage length, seconds; null = never reconnects. Ignored by the other kinds. */
  durationS: number | null;
}

export const LAB_FAILURE_KINDS: Record<LabFailureKind, string> = {
  outage: "Connection outage (at a time, for a duration or for good)",
  battery: "Battery runs flat at a time (the device stops)",
  late: "Every 5th sample arrives late / out of order",
  duplicates: "Every transmission repeats the previous one (duplicates)",
  "position-gaps": "Repeated position gaps (no fix for 3 samples in 8)",
};

export interface LabDeviceSettings {
  /** A PROFILES name. */
  profile: string;
  /** One of SUPPORTED_SAMPLING_HZ. */
  samplingHz: number;
  /** Each null keeps the profile's own value. */
  packetLoss: number | null;
  latencyMs: number | null;
  failuresPerHour: number | null;
  /** Probability that each measurement is missing (sent as null). */
  missing: number | null;
  noiseM: number | null;
}

export interface LabRunSpec {
  scenario: ScenarioName;
  minutes: number;
  /** Squad size for warm-up, conditioning and routes without a team; null = the scenario's default. */
  athletes: number | null;
  seed: number;
  team: TeamMember[] | null;
  device: LabDeviceSettings;
  failures: LabFailure[];
  /** The drawn play, copied in when the run is made: required for the "play" scenario, absent otherwise. */
  play?: { id: string; name: string; version: number; document: PlayDoc } | null;
  /**
   * Audit #272: the run's lineage, shared by the run and its reproductions. It scopes the athlete ids of athletes that
   * are not team members with an id, so two unrelated runs never share an athlete. Absent in runs made before it.
   */
  lineage?: string;
}

/** Lab limits (inputs only). */
export const LAB_LIMITS = {
  minutes: [1, 60],
  athletes: [1, 60],
  seed: [0, 2 ** 31 - 1],
  packetLoss: [0, 0.5],
  latencyMs: [0, 5000],
  failuresPerHour: [0, 60],
  missing: [0, 0.5],
  noiseM: [0, 20],
  failures: 50,
} as const;

/**
 * Work budget of one run, per WALL second: samples (athletes × sampling rate × speed) and
 * HTTP requests (athletes × transmissions per second × speed). Measured in this repository's
 * container (docs/simulation-lab.md §5); the lab refuses faster speeds rather than fall
 * behind silently.
 */
export const LAB_MAX_SAMPLES_PER_WALL_S = 2000;
export const LAB_MAX_REQUESTS_PER_WALL_S = 500;

/** Highest speed (×) a run of `athletes` devices with this profile may use. */
export function maxRateFor(athletes: number, p: Pick<DeviceProfile, "samplingHz" | "transmitIntervalS">): number {
  const n = Math.max(1, athletes);
  const txPerS = 1 / Math.max(1 / p.samplingHz, p.transmitIntervalS ?? 0);
  return Math.min(MAX_SIM_RATE, LAB_MAX_SAMPLES_PER_WALL_S / (n * p.samplingHz), LAB_MAX_REQUESTS_PER_WALL_S / (n * txPerS));
}

/** Device profile for a run: the named profile at the chosen rate, with the chosen impairments. */
export function labProfile(d: LabDeviceSettings): DeviceProfile {
  const make = PROFILES[d.profile];
  if (!make) throw new Error(`unknown profile ${d.profile}`);
  const base = make({ samplingHz: d.samplingHz });
  const p: DeviceProfile = {
    ...base,
    accuracy: { ...base.accuracy, ...(d.noiseM === null ? {} : { noiseM: d.noiseM }) },
    latency: d.latencyMs === null ? base.latency : { meanMs: d.latencyMs, jitterMs: Math.round(d.latencyMs / 2) },
    packetLoss: d.packetLoss === null ? base.packetLoss : { ...base.packetLoss, probability: d.packetLoss },
    connection: { ...base.connection, outages: [...base.connection.outages], ...(d.failuresPerHour === null ? {} : { failuresPerHour: d.failuresPerHour }) },
    missing: d.missing === null ? base.missing : { position: d.missing, speed: d.missing, heading: d.missing, hr: d.missing, battery: d.missing },
  };
  return p;
}

export function validateLabSpec(s: LabRunSpec): string[] {
  const e: string[] = [];
  if (!SCENARIOS[s.scenario]) e.push(`unknown scenario ${s.scenario}`);
  if (!(SUPPORTED_SAMPLING_HZ as readonly number[]).includes(s.device.samplingHz))
    e.push(`sampling rate must be one of ${SUPPORTED_SAMPLING_HZ.join(", ")} Hz`);
  if (!PROFILES[s.device.profile]) e.push(`unknown device profile ${s.device.profile}`);
  if (s.team) e.push(...validateTeam(s.team));
  if (s.team && s.athletes !== null) e.push("the squad size comes from the team: leave athletes empty");
  if (s.lineage !== undefined && !/^[A-Za-z0-9_-]{1,40}$/.test(s.lineage)) e.push("lineage must be 1–40 letters, digits, \"_\" or \"-\"");
  if (s.athletes !== null && FIXED_SQUAD.includes(s.scenario)) e.push(`the ${s.scenario} squad is fixed: leave athletes empty`);
  if (s.scenario === "play") {
    if (!s.play) e.push("the play scenario needs a play from the playbook");
    else {
      const problems = validatePlay(s.play.document);
      if (problems.length) e.push(...problems.map((p) => `play: ${p}`));
      else if (s.play.document.players.length === 0) e.push("play: it has no players");
    }
  } else if (s.play) e.push("only the play scenario takes a play");
  if (e.length === 0) {
    const problems = validateProfile(labProfile(s.device));
    if (problems.length) e.push(...problems.map((p) => `device settings: ${p}`));
  }
  return e;
}

/** Applies the configured failures to a roster (in place). Unknown device indexes are an error. */
export function applyLabFailures(roster: PhantomSpec[], failures: LabFailure[]) {
  for (const f of failures) {
    const s = roster[f.device];
    if (!s) throw new Error(`failure for device ${f.device + 1}, but the run has ${roster.length} devices`);
    const faults: PhantomFaults = { ...s.faults };
    let profile = s.profile;
    switch (f.kind) {
      case "outage":
        profile = { ...profile, connection: { ...profile.connection, outages: [...profile.connection.outages, { atS: f.atS, durationS: f.durationS }] } };
        break;
      case "battery": {
        // Linear drain from 50% that reaches the shutdown level at atS.
        const shutdownAt = 0.05;
        const startLevel = 0.5;
        profile = { ...profile, battery: { startLevel, shutdownAt, drainPerHour: ((startLevel - shutdownAt) * 3600) / Math.max(1, f.atS) } };
        break;
      }
      case "late":
        faults.delayEvery = 5;
        break;
      case "duplicates":
        faults.resendPrevious = true;
        break;
      case "position-gaps":
        faults.positionGapEvery = 8;
        break;
    }
    s.faults = faults;
    s.profile = profile;
    s.role = `${s.role}; FAILURE: ${LAB_FAILURE_KINDS[f.kind]}${f.kind === "outage" || f.kind === "battery" ? ` at ${f.atS} s` : ""}`;
  }
}

export interface LabRoster {
  roster: PhantomSpec[];
  /** Simulated length of the scenario, s. */
  durationS: number;
  /** Samples each device takes. */
  samplesPerDevice: number;
}

/** The phantom devices of a lab run. Pure: the same spec gives the same devices. */
export function buildLabRoster(spec: LabRunSpec, field: FieldCalibration, teamName?: string): LabRoster {
  const problems = validateLabSpec(spec);
  if (problems.length) throw new Error(problems.join("; "));
  const profile = labProfile(spec.device);
  const athletes = spec.team?.length ?? spec.athletes ?? SCENARIOS[spec.scenario].defaultAthletes;
  const roster = buildRoster(Math.min(99, athletes), field, null, "none", {
    profile, seed: spec.seed, scenario: spec.scenario, minutes: spec.minutes, ...(spec.team ? { cast: spec.team } : {}),
    ...(spec.play ? { play: spec.play.document } : {}),
    ...(teamName ? { teamName } : {}),
    ...(spec.lineage ? { athleteScope: spec.lineage } : {}),
  });
  applyLabFailures(roster, spec.failures);
  const durationS = roster[0]?.scenarioEndS ?? spec.minutes * 60;
  return { roster, durationS, samplesPerDevice: Math.ceil(durationS * spec.device.samplingHz) + 1 };
}

/**
 * Simulated start time of a run created at `wallMs`. Lab runs are BACKDATED by
 * their whole length plus a minute, so at any speed the simulated clock stays
 * behind the wall clock and the server's "sample in the future" check never
 * fires. Whole seconds, so a reproduction can reuse it exactly.
 */
export function labSimStartMs(wallMs: number, durationS: number): number {
  return Math.floor((wallMs - durationS * 1000 - 60_000) / 1000) * 1000;
}
