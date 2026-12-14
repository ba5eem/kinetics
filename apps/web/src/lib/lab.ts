import type { CreateLabRun, LabFailure, LabFailureKind, LabRun, LabRunStatus, LabTeamMember } from "@kinetics/telemetry";

/** Pure helpers for the Simulation Lab screens (P03-M04). */

/** Status as words with a symbol, so it never depends on colour alone. */
export const STATUS_TEXT: Record<LabRunStatus, string> = {
  running: "● Running",
  paused: "❚❚ Paused",
  completed: "✓ Completed",
  stopped: "■ Stopped",
  interrupted: "! Interrupted",
  failed: "✕ Failed",
};

export const isActive = (r: Pick<LabRun, "status">) => r.status === "running" || r.status === "paused";

/** Simulated seconds as m:ss (or h:mm:ss). */
export function fmtSimTime(s: number | null): string {
  if (s === null || !Number.isFinite(s)) return "—";
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export const fmtRate = (r: number) => `${r}×`;

/** Readable text for an API error response. */
export function apiErrorText(status: number, json: unknown): string {
  const j = (json ?? {}) as { error?: string; message?: string; issues?: { path: string; message: string }[] };
  if (j.issues?.length) return `Check the settings: ${j.issues.map((i) => `${i.path || "request"} — ${i.message}`).join("; ")}.`;
  if (j.message && j.message !== j.error) return j.message;
  if (status === 401) return "Your sign-in has ended. Sign in again.";
  if (status === 403) return "Your role does not allow this. Ask an administrator for the coach role.";
  return `The API refused the request (${status}${j.error ? `: ${j.error}` : ""}).`;
}

/** Form fields of a new simulation, as typed (strings from inputs). */
export interface RunForm {
  name: string;
  teamId: string;
  scenario: string;
  /** For the "play" scenario: the drawn play to run (P06-M04). */
  playId: string;
  minutes: string;
  athletes: string;
  seed: string;
  rate: string;
  profile: string;
  samplingHz: string;
  /** Impairments; blank = the device profile's own value. Percentages for probabilities. */
  packetLossPct: string;
  latencyMs: string;
  failuresPerHour: string;
  missingPct: string;
  noiseM: string;
  failures: FailureRow[];
}

export interface FailureRow {
  device: string;
  kind: LabFailureKind;
  atS: string;
  /** Blank = for good (outages only). */
  durationS: string;
}

const blankToNull = (v: string, scale = 1): number | null => (v.trim() === "" ? null : Number(v) * scale);

/** Turns the form into an API request. Returns problems the user can fix before sending. */
export function runRequest(f: RunForm): { req: CreateLabRun } | { error: string } {
  const num = (v: string, label: string): number | string => {
    const n = Number(v);
    return v.trim() === "" || !Number.isFinite(n) ? `${label} must be a number` : n;
  };
  const errors: string[] = [];
  const need = (v: string, label: string) => {
    const n = num(v, label);
    if (typeof n === "string") errors.push(n);
    return typeof n === "number" ? n : 0;
  };
  const opt = (v: string, label: string, scale = 1) => {
    if (v.trim() === "") return null;
    const n = blankToNull(v, scale);
    if (n === null || !Number.isFinite(n)) errors.push(`${label} must be a number or blank`);
    return n;
  };
  const failures: LabFailure[] = f.failures.map((r, i) => {
    const timed = r.kind === "outage" || r.kind === "battery";
    const device = Number(r.device);
    if (r.device.trim() === "" || !Number.isInteger(device) || device < 0) errors.push(`failure ${i + 1}: choose a device`);
    const atS = timed ? need(r.atS, `failure ${i + 1}: time`) : 0;
    const durationS = r.kind === "outage" ? opt(r.durationS, `failure ${i + 1}: duration`) : null;
    return { device, kind: r.kind, atS, durationS };
  });
  const req: CreateLabRun = {
    name: f.name.trim(),
    teamId: f.teamId || null,
    rate: need(f.rate, "Speed"),
    scenario: f.scenario,
    playId: f.scenario === "play" ? f.playId || null : null,
    minutes: need(f.minutes, "Minutes"),
    athletes: f.teamId ? null : opt(f.athletes, "Athletes"),
    seed: need(f.seed, "Seed"),
    device: {
      profile: f.profile,
      samplingHz: need(f.samplingHz, "Sampling rate"),
      packetLoss: opt(f.packetLossPct, "Packet loss", 0.01),
      latencyMs: opt(f.latencyMs, "Latency"),
      failuresPerHour: opt(f.failuresPerHour, "Random outages per hour"),
      missing: opt(f.missingPct, "Missing measurements", 0.01),
      noiseM: opt(f.noiseM, "Position noise"),
    },
    failures,
  };
  if (!req.name) errors.push("Give the simulation a name");
  if (f.scenario === "play" && !f.playId) errors.push("Choose the play to run");
  return errors.length ? { error: `${errors.join("; ")}.` } : { req };
}

/** A new random seed (the seed is what makes a run reproducible, so it is always shown). */
export const newSeed = () => Math.floor(Math.random() * 1_000_000);

/** Team member fields as typed in the editor (blank characteristic = drawn from the distribution). */
export interface MemberRow {
  /** Audit #272: the member's stable id, kept through edits and reordering (absent for a new row; the server assigns it). */
  id?: string;
  number: string;
  name: string;
  position: string;
  topSpeedMps: string;
  accelMps2: string;
  hrMaxBpm: string;
  hrRestBpm: string;
  vo2max: string;
}

export const MEMBER_FIELDS = ["topSpeedMps", "accelMps2", "hrMaxBpm", "hrRestBpm", "vo2max"] as const;

export const memberRow = (m: LabTeamMember): MemberRow => ({
  ...(m.id !== undefined ? { id: m.id } : {}),
  number: String(m.number),
  name: m.name,
  position: m.position,
  ...(Object.fromEntries(MEMBER_FIELDS.map((k) => [k, m[k] === null ? "" : String(m[k])])) as Pick<MemberRow, (typeof MEMBER_FIELDS)[number]>),
});

export function membersFromRows(rows: MemberRow[]): { members: LabTeamMember[] } | { error: string } {
  const errors: string[] = [];
  const members = rows.map((r, i) => {
    const number = Number(r.number);
    if (r.number.trim() === "" || !Number.isInteger(number)) errors.push(`row ${i + 1}: number must be a whole number`);
    const m: LabTeamMember = {
      ...(r.id !== undefined ? { id: r.id } : {}),
      number, name: r.name.trim(), position: r.position, topSpeedMps: null, accelMps2: null, hrMaxBpm: null, hrRestBpm: null, vo2max: null,
    };
    for (const k of MEMBER_FIELDS) {
      const v = blankToNull(r[k]);
      if (v !== null && !Number.isFinite(v)) errors.push(`row ${i + 1}: ${k} must be a number or blank`);
      m[k] = v;
    }
    return m;
  });
  return errors.length ? { error: `${errors.join("; ")}.` } : { members };
}
