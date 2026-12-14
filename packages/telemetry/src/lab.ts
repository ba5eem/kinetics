/**
 * P03-M04 — Simulation Lab API shapes (HTTP). Everything in the lab is SYNTHETIC.
 * Validation lives in the server (it uses the simulator's own limits); these
 * types are what the API returns and accepts.
 */

export interface LabTeamMember {
  /**
   * Audit #272: the member's stable identity (assigned by the server when absent; send it back unchanged when
   * editing). It survives renaming, renumbering and reordering and is the athlete id of runs cast from the team.
   */
  id?: string;
  number: number;
  name: string;
  position: string;
  /** null = drawn from the position's published distribution. */
  topSpeedMps: number | null;
  accelMps2: number | null;
  hrMaxBpm: number | null;
  hrRestBpm: number | null;
  vo2max: number | null;
}

export interface LabTeam {
  id: string;
  name: string;
  members: LabTeamMember[];
  createdAt: string;
  updatedAt: string;
}

export type LabFailureKind = "outage" | "battery" | "late" | "duplicates" | "position-gaps";

export interface LabFailure {
  device: number;
  kind: LabFailureKind;
  atS: number;
  durationS: number | null;
}

export interface LabDeviceSettings {
  profile: string;
  samplingHz: number;
  packetLoss: number | null;
  latencyMs: number | null;
  failuresPerHour: number | null;
  missing: number | null;
  noiseM: number | null;
}

/** The drawn play of a "play" run, copied in when the run starts (P06-M04). */
export interface LabPlay {
  id: string;
  name: string;
  version: number;
  /** The play document (kinetics.play/1). */
  document: unknown;
}

export interface LabRunSpec {
  scenario: string;
  minutes: number;
  athletes: number | null;
  seed: number;
  team: LabTeamMember[] | null;
  device: LabDeviceSettings;
  failures: LabFailure[];
  /** For the "play" scenario only (absent in runs from before P06-M04). */
  play?: LabPlay | null;
  /** Audit #272: shared by a run and its reproductions; scopes the athlete ids of non-member athletes. */
  lineage?: string;
}

/** POST /v1/lab/runs */
export interface CreateLabRun {
  name: string;
  teamId: string | null;
  /** For the "play" scenario: the play to run. */
  playId?: string | null;
  rate: number;
  scenario: string;
  minutes: number;
  athletes: number | null;
  seed: number;
  device: LabDeviceSettings;
  failures: LabFailure[];
}

export type LabRunStatus = "running" | "paused" | "completed" | "stopped" | "interrupted" | "failed";
export const LAB_ACTIVE: LabRunStatus[] = ["running", "paused"];

export interface LabRunDevice {
  index: number;
  deviceId: string;
  athleteLabel: string;
  marker: string;
  role: string;
}

export interface LabInjection {
  device: number;
  atS: number;
  durationS: number | null;
  /** Wall time it was injected. */
  wallAt: string;
}

export interface LabRunResult {
  samplesTaken: number;
  samplesAccepted: number;
  duplicates: number;
  rejectedBatches: number;
  pending: number;
  lostTransmissions: number;
  droppedByLoss: number;
  outages: number;
  flatBatteries: number;
  /** Simulated seconds covered when the run ended. */
  simElapsedS: number;
}

export interface LabRun {
  id: string;
  name: string;
  sessionId: string;
  status: LabRunStatus;
  spec: LabRunSpec;
  team: { id: string; name: string } | null;
  /** Simulated time of the first sample (backdated; docs/simulation-lab.md). */
  simStart: string;
  durationS: number;
  /** Simulated seconds since the start; null when not known (an interrupted run). */
  simElapsedS: number | null;
  rate: number;
  /** Highest speed this run allows (its work budget). */
  maxRate: number;
  devices: LabRunDevice[];
  injections: LabInjection[];
  reproducedFrom: string | null;
  result: LabRunResult | null;
  error: string | null;
  createdAt: string;
  endedAt: string | null;
}

/** POST /v1/lab/preview: what a run would be, without starting it. */
export interface LabPreview {
  devices: LabRunDevice[];
  durationS: number;
  maxRate: number;
}

export interface LabCatalog {
  scenarios: { name: string; title: string; description: string; defaultAthletes: number; defaultMinutes: number; fixedSquad: boolean }[];
  profiles: { name: string; description: string; samplingHz: number; capabilities: Record<string, boolean> }[];
  samplingHz: number[];
  rates: number[];
  failureKinds: { kind: LabFailureKind; description: string }[];
  positions: string[];
  memberLimits: Record<string, readonly [number, number]>;
  limits: Record<string, number | readonly [number, number]>;
  maxSamplesPerWallS: number;
  maxRequestsPerWallS: number;
}

/** Notice carried by every lab export and shown on every lab screen. */
export const LAB_SYNTHETIC_NOTICE =
  "SYNTHETIC DATA from the Kinetics Simulation Lab: simulated athletes and devices, not measurements of any person. " +
  "Heart rate is simulated by a model, illustrative and unvalidated: never use it for medical, clinical or safety decisions.";
