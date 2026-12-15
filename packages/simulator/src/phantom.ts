import { FIELD_LENGTH_M, FIELD_WIDTH_M, type FieldCalibration } from "@kinetics/field";
import type { PlayDoc } from "@kinetics/playbook";
import {
  SYNTHETIC_HR_SOURCE,
  TELEMETRY_SCHEMA_ID,
  type CreateSessionEventInput,
  type DeviceCapabilities,
  type IngestResponse,
  type SessionEvent,
  type SessionSummary,
  type TelemetryBatchInput,
  type TelemetrySampleInput,
} from "@kinetics/telemetry";
import { PROFILES, PhantomDevice, idealProfile, type DeviceProfile, type PhantomFaults, type StopReason, type Transmission } from "./device";
import { FIXED_SQUAD, buildScenario, type ScenarioName, type TeamMember } from "./football";
import { ovalJog, seededRandom, shuttle, type MotionState } from "./motion";
import { heartRateSignal, physiologyFor } from "./physiology";

export interface PhantomSpec {
  deviceId: string;
  athleteId: string;
  athleteLabel: string;
  /** Short field marker (a jersey-style number). */
  marker: string;
  /** Team or unit registered with the device (P04-M01), e.g. "Offense"; null = not given. */
  team: string | null;
  /** Playing position registered with the device (P04-M01), e.g. "QB"; null = not given. */
  playingPosition: string | null;
  capabilities: DeviceCapabilities;
  /** How the simulated device reports position: GNSS lat/lon, or local field x/y (e.g. a local positioning system). */
  positionInput: "geographic" | "field";
  motion: (tSeconds: number) => MotionState;
  faults: PhantomFaults;
  /** The simulated device: rates, accuracy, drift, clock, battery, network (P03-M01). */
  profile: DeviceProfile;
  /** Seed of every random stream of this device: the same seed gives the same telemetry. */
  seed: number;
  /** Human-readable description of what this phantom simulates (shown in CLI output). */
  role: string;
  /** For football scenarios: the simulated position and when the scenario ends (s). */
  position?: string;
  scenarioEndS?: number;
  /**
   * SYNTHETIC heart rate (bpm) at time t, from the scenario's physiology model. Without it,
   * heart rate is modelled from the device's own motion with a seeded synthetic individual.
   */
  heartRate?: (t: number) => number | null;
}

/** A phone-class device: position, speed, heading, battery; no heart-rate strap. */
export const PHANTOM_CAPABILITIES: DeviceCapabilities = {
  position: true,
  speed: true,
  heading: true,
  hr: false,
  battery: true,
};

export type FaultPreset = "demo" | "none";

/**
 * Builds a squad of synthetic athletes with varied (but simple, kinematic)
 * movement. With the "demo" preset, the last five devices each carry one fault.
 * Phantoms with `hr` capability send SYNTHETIC heart rate from the physiology model
 * (P03-M03), labelled `synthetic.hr-model/1`: illustrative, never measured.
 */
export interface RosterOptions {
  /** A PROFILES name or a full profile. Default "ideal" (the P01 phantom, mixed capabilities). */
  profile?: string | DeviceProfile;
  /** Changes applied on top of the profile (e.g. packet loss). */
  overrides?: Partial<DeviceProfile>;
  /** Base seed of the squad (default 1). Athlete n gets seed × 1000 + n. */
  seed?: number;
  /** A football scenario (P03-M02) instead of the basic ovals and shuttles. The seed also drives the movement. */
  scenario?: ScenarioName;
  /** Scenario length in minutes (default: the scenario's own). */
  minutes?: number;
  /** A virtual team (P03-M04) to cast into the scenario's slots by position. */
  cast?: TeamMember[];
  /** The drawn play for the "play" scenario (P06-M04). */
  play?: PlayDoc;
  /**
   * Team registered with each device (P04-M01). In scenarios with two sides the side
   * ("Offense" / "Defense") is registered instead.
   */
  teamName?: string;
  /**
   * Audit #272: the scope of the athlete ids of athletes that are not team members with an id: `syn-<scope>-NN`.
   * The Lab passes the run's lineage (shared by its reproductions), so unrelated runs never share an athlete. Without
   * a scope: `syn-athlete-NN` (the command-line phantom squad, as before).
   */
  athleteScope?: string;
}

/**
 * The athlete id of the i-th phantom (audit #272): a team member's own id when it has one (stable through renames,
 * renumbering and reordering), otherwise the position in the squad within the run's scope. Never inferred across
 * unrelated runs from matching positions.
 */
export function phantomAthleteId(index: number, memberId: string | undefined, scope: string | undefined): string {
  if (memberId !== undefined) return `syn-m-${memberId}`;
  return `syn-${scope ?? "athlete"}-${String(index + 1).padStart(2, "0")}`;
}

export function buildRoster(
  count: number,
  field: FieldCalibration,
  hz: number | null,
  preset: FaultPreset = "demo",
  opts: RosterOptions = {},
): PhantomSpec[] {
  if (!Number.isInteger(count) || count < 1 || count > 99) throw new Error("count must be an integer in [1, 99]");
  const named = typeof opts.profile === "string" ? opts.profile : opts.profile ? null : "ideal";
  if (named !== null && !PROFILES[named]) throw new Error(`unknown profile ${named}; one of ${Object.keys(PROFILES).join(", ")}`);
  const base: DeviceProfile =
    named === null ? (opts.profile as DeviceProfile) : PROFILES[named]!(hz === null ? opts.overrides : { samplingHz: hz, ...opts.overrides });
  const profile: DeviceProfile = { ...base, ...(named === null ? opts.overrides : {}), ...(hz === null ? {} : { samplingHz: hz }) };
  const mixed = profile.name === "ideal";
  const baseSeed = opts.seed ?? 1;
  const specs: PhantomSpec[] = [];
  const sc = opts.scenario
    ? buildScenario(opts.scenario, field, {
        seed: baseSeed, minutes: opts.minutes, athletes: FIXED_SQUAD.includes(opts.scenario) ? undefined : count, cast: opts.cast, play: opts.play,
      })
    : null;
  if (sc) count = sc.athletes.length;
  // Markers: the jersey number when the athlete comes from a team; otherwise the first free number from 1.
  const taken = new Set(sc ? sc.athletes.flatMap((a) => (a.number === undefined ? [] : [a.number])) : []);
  let nextFree = 1;
  const freeMarker = () => {
    while (taken.has(nextFree)) nextFree++;
    taken.add(nextFree);
    return nextFree;
  };
  for (let i = 0; i < count; i++) {
    const n = i + 1;
    const pad = String(n).padStart(2, "0");
    // Simple kinematic paths at plausible running speeds (peak ≤ ~7 m/s ≈ 15.7 mph).
    let motion: (t: number) => MotionState;
    if (i % 3 === 2) {
      const fromX = 20 + (i % 4) * 6;
      const toX = fromX + 25 + (i % 5) * 4;
      const peak = 5 + (i % 4) * 0.6; // m/s at mid-lane
      motion = shuttle(field, {
        fromX,
        toX,
        y: 4 + ((i * 7) % 41),
        repSeconds: (2 * Math.PI * ((toX - fromX) / 2)) / peak,
        phase: i * 0.9,
      });
    } else {
      motion = ovalJog(field, {
        centreX: FIELD_LENGTH_M / 2 + ((i % 5) - 2) * 8,
        centreY: FIELD_WIDTH_M / 2 + ((i % 3) - 1) * 4,
        radiusX: 22 + (i % 4) * 5,
        radiusY: 9 + (i % 3) * 3,
        lapSeconds: 50 + (i % 6) * 6,
        phase: (i / count) * 2 * Math.PI,
        reverse: i % 2 === 1,
      });
    }
    const a = sc?.athletes[i];
    if (sc && a) motion = sc.motions[i]!;
    const marker = opts.cast ? (a?.number ?? freeMarker()) : n;
    specs.push({
      deviceId: `phantom-${pad}`,
      athleteId: phantomAthleteId(i, a?.memberId, opts.athleteScope),
      athleteLabel: a ? `${a.label} (#${marker})` : `Synthetic athlete ${pad}`,
      marker: String(marker),
      team: a?.side ? (a.side === "offense" ? "Offense" : "Defense") : (opts.teamName ?? null),
      playingPosition: a?.position ?? null,
      capabilities: mixed ? { ...PHANTOM_CAPABILITIES, hr: i % 3 === 0 } : profile.capabilities,
      positionInput: mixed ? (i % 4 === 3 ? "field" : "geographic") : profile.positionInput,
      motion,
      faults: {},
      profile,
      seed: baseSeed * 1000 + n,
      role: a ? `${a.position}: ${a.role}` : i % 3 === 2 ? "shuttles" : "oval jog",
      ...(sc && a ? { position: a.position, scenarioEndS: sc.durationS, heartRate: sc.heartRates[i]! } : {}),
    });
  }
  if (preset === "demo") {
    const fault = (fromEnd: number, role: string, f: PhantomFaults, caps?: Partial<DeviceCapabilities>) => {
      const s = specs[specs.length - fromEnd];
      if (!s) return;
      s.faults = f;
      s.role = `${s.role}; FAULT: ${role}`;
      if (caps) s.capabilities = { ...s.capabilities, ...caps };
    };
    fault(1, "goes silent after 15 s (disconnect)", { dropoutAtSeq: Math.round(15 * profile.samplingHz) });
    fault(2, "every 5th sample delayed (late / out of order)", { delayEvery: 5 });
    fault(3, "resends previous batch (duplicates)", { resendPrevious: true });
    fault(4, "intermittent position gaps", { positionGapEvery: 8 });
    fault(5, "no battery reporting; one malformed packet", { invalidPacketAtSeq: 3 }, { battery: false });
  }
  return specs;
}

/** Device credentials are per device AND per session: one target can serve several sessions. */
export const credentialKey = (sessionId: string, deviceId: string) => `${sessionId}/${deviceId}`;

export interface ApiTarget {
  baseUrl: string;
  /** An API token (kt_…) with the coach role: creates sessions and registers devices (P07-M01). */
  token: string;
  /**
   * Device credentials (kd_…) by `credentialKey(sessionId, deviceId)`, filled in as devices are registered. Telemetry is sent with
   * the device's own credential, which is valid for that device in that session only.
   */
  deviceTokens?: Map<string, string>;
  fetchImpl?: typeof fetch;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function api<T>(target: ApiTarget, method: string, path: string, body?: unknown, bearer = target.token): Promise<T> {
  const res = await (target.fetchImpl ?? fetch)(new URL(path, target.baseUrl), {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new ApiError(res.status, `${method} ${path} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Records a session event (P04-M01), e.g. a simulated drill starting or ending, through the production API. */
export function postSessionEvent(target: ApiTarget, sessionId: string, event: CreateSessionEventInput): Promise<SessionEvent> {
  return api<SessionEvent>(target, "POST", `/v1/sessions/${encodeURIComponent(sessionId)}/events`, event);
}

/** Registers every phantom in the roster to an existing session. */
export async function registerRoster(target: ApiTarget, sessionId: string, roster: PhantomSpec[], hz?: number): Promise<void> {
  for (const s of roster) {
    const sampling = hz ?? s.profile.samplingHz;
    const registered = await api<{ credential?: string }>(target, "POST", `/v1/sessions/${sessionId}/devices`, {
      deviceId: s.deviceId,
      athleteId: s.athleteId,
      athleteLabel: s.athleteLabel,
      marker: s.marker,
      team: s.team,
      playingPosition: s.playingPosition,
      capabilities: s.capabilities,
      // The server calls a device stale after 3 missed intervals: use the transmission interval, not the sampling one.
      expectedIntervalS: Math.max(1 / sampling, s.profile.transmitIntervalS ?? 0),
      synthetic: true,
    });
    if (registered?.credential) (target.deviceTokens ??= new Map()).set(credentialKey(sessionId, s.deviceId), registered.credential);
  }
}

/** Creates a synthetic session on the given field and registers every phantom in the roster. */
export async function createSyntheticSession(
  target: ApiTarget,
  opts: { name?: string; field: FieldCalibration; hz?: number; roster: PhantomSpec[] },
): Promise<SessionSummary> {
  const session = await api<SessionSummary>(target, "POST", "/v1/sessions", {
    name: opts.name ?? `Phantom squad ×${opts.roster.length} (synthetic)`,
    synthetic: true,
    field: opts.field,
  });
  await registerRoster(target, session.id, opts.roster, opts.hz);
  return session;
}

/**
 * Joins a session started elsewhere (e.g. from the web app). The session must
 * be open and synthetic; phantoms use the session's own field calibration.
 */
export async function joinSyntheticSession(
  target: ApiTarget,
  opts: { sessionId: string; hz?: number; roster: PhantomSpec[] },
): Promise<SessionSummary> {
  const { session } = await api<{ session: SessionSummary }>(target, "GET", `/v1/sessions/${encodeURIComponent(opts.sessionId)}`);
  if (!session.synthetic) throw new Error(`Session ${session.id} is not synthetic; phantoms only join synthetic sessions.`);
  if (session.endedAt) throw new Error(`Session ${session.id} has ended.`);
  try {
    await registerRoster(target, session.id, opts.roster, opts.hz);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      throw new Error(`${e.message}\nThese phantom devices are already registered in ${session.id}. Start a new session to run them again.`);
    }
    throw e;
  }
  return session;
}

export interface PhantomOptions {
  target: ApiTarget;
  sessionId: string;
  spec: PhantomSpec;
  field: FieldCalibration;
  /** Sampling rate override, Hz (default: the spec's profile). */
  hz?: number;
  /** Stop after this many samples (default: run until aborted or the battery runs out). */
  count?: number;
  signal?: AbortSignal;
  /** Overrides the spec's motion (tests). */
  motion?: (tSeconds: number) => MotionState;
  /** Position noise standard deviation override, metres. */
  noiseM?: number;
  /** True time of the first sample, ms since epoch (default: now). Fixing it makes timestamps reproducible too. */
  startMs?: number;
  /** Wall clock, ms since epoch; defaults to Date.now. */
  now?: () => number;
  /** Wait; defaults to real time. Tests and fast-forward runs pass a no-op. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Called with the device model once it exists (the Simulation Lab uses it to inject failures while running). */
  onDevice?: (device: PhantomDevice, spec: PhantomSpec) => void;
  onEvent?: (e: { deviceId: string; seq: number; kind: "sent" | "error" | "rejected" | "invalid-sent" | "lost"; detail?: string }) => void;
}

export interface PhantomResult {
  deviceId: string;
  samplesTaken: number;
  samplesAccepted: number;
  duplicates: number;
  /** Batches the server refused as invalid (400/422) and that were dropped. */
  rejectedBatches: number;
  /** Samples refused by the server because they were measured after the session ended (202 sessionEnded / afterEnd). */
  afterEndRefused: number;
  /** Samples still unsent when the device stopped. */
  pending: number;
  /** Transmissions the simulated network lost (P03-M01). */
  lostTransmissions: number;
  /** Samples gone for good because a lost transmission was not retransmitted. */
  droppedByLoss: number;
  /** Simulated connection outages that began. */
  outages: number;
  /** Why the device stopped (by itself, or because the server ended the session). */
  stopReason: StopReason | "session_ended" | null;
}

const realSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

/** SYNTHETIC heart rate from a device's own motion: a seeded synthetic individual (P03-M03). */
export function motionHeartRate(seed: number, motion: (t: number) => MotionState): (t: number) => number {
  const { heart } = physiologyFor(false, seededRandom(seed * 7 + 3));
  return heartRateSignal(heart, (t) => motion(t).speed);
}

/**
 * A phantom device on the real ingestion API. The device model (device.ts)
 * decides, deterministically, what is sampled and what is transmitted when;
 * this runner delivers each transmission when it "arrives" (send time plus the
 * simulated latency) by POSTing it to /v1/telemetry.
 *
 * Real network failures are handled like a real device would: samples from a
 * transmission that failed (network error, 5xx) go again with the next one; the
 * server deduplicates by sequence number. A batch refused as invalid (400/422)
 * is dropped. 401/404/409 stop the device.
 */
export async function runPhantomDevice(o: PhantomOptions): Promise<PhantomResult> {
  const { spec } = o;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? realSleep;
  const profile: DeviceProfile = {
    ...spec.profile,
    ...(o.hz !== undefined ? { samplingHz: o.hz } : {}),
    ...(o.noiseM !== undefined ? { accuracy: { ...spec.profile.accuracy, noiseM: o.noiseM } } : {}),
    capabilities: spec.capabilities,
    positionInput: spec.positionInput,
  };
  const device = new PhantomDevice({
    profile,
    faults: spec.faults,
    seed: spec.seed,
    startMs: o.startMs ?? now(),
    field: o.field,
    motion: o.motion ?? spec.motion,
    hrSignal: spec.heartRate && !o.motion ? spec.heartRate : motionHeartRate(spec.seed, o.motion ?? spec.motion),
    hrSource: SYNTHETIC_HR_SOURCE,
  });
  o.onDevice?.(device, spec);
  const inflight: Transmission[] = []; // ordered by arrival, then by send order
  const result: PhantomResult = {
    deviceId: spec.deviceId, samplesTaken: 0, samplesAccepted: 0, duplicates: 0, rejectedBatches: 0, afterEndRefused: 0, pending: 0,
    lostTransmissions: 0, droppedByLoss: 0, outages: 0, stopReason: null,
  };
  const send = (samples: TelemetrySampleInput[]) =>
    api<IngestResponse>(o.target, "POST", "/v1/telemetry", {
      schema: TELEMETRY_SCHEMA_ID, sessionId: o.sessionId, deviceId: spec.deviceId, samples,
    } satisfies TelemetryBatchInput, o.target.deviceTokens?.get(credentialKey(o.sessionId, spec.deviceId)) ?? o.target.token);

  const enqueue = (txs: Transmission[]) => {
    for (const tx of txs) {
      if (tx.arriveAtMs === null) {
        o.onEvent?.({ deviceId: spec.deviceId, seq: tx.samples[tx.samples.length - 1]!.seq, kind: "lost" });
        continue;
      }
      let i = inflight.length;
      while (i > 0 && inflight[i - 1]!.arriveAtMs! > tx.arriveAtMs) i--;
      inflight.splice(i, 0, tx);
    }
  };
  let stop = false;
  let serverStopReason: "session_ended" | null = null;
  let flushed = false;
  while (!stop && !o.signal?.aborted) {
    const moreSamples = !device.stopped && (o.count === undefined || device.stats.taken < o.count);
    if (!moreSamples && !flushed) {
      flushed = true;
      enqueue(device.flush());
    }
    const nextSample = moreSamples ? device.nextSampleMs : Infinity;
    const nextArrival = inflight.length ? inflight[0]!.arriveAtMs! : Infinity;
    // A transmission due between two samples (audit #16); after the last sample, the flush has sent the rest.
    const nextTransmit = moreSamples ? device.nextTransmitMs : Infinity;
    if (nextSample === Infinity && nextArrival === Infinity) break;
    const at = Math.min(nextSample, nextArrival, nextTransmit);
    await sleep(Math.max(0, at - now()), o.signal);
    if (o.signal?.aborted) break;

    if (nextTransmit < nextArrival && nextTransmit < nextSample) {
      enqueue(device.transmitDue());
    } else if (nextArrival <= nextSample) {
      const tx = inflight.shift()!;
      const seq = tx.samples[tx.samples.length - 1]!.seq;
      try {
        const r = await send(tx.samples);
        if (tx.invalid) {
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "invalid-sent", detail: "unexpectedly accepted" });
          continue;
        }
        result.samplesAccepted += r.accepted;
        result.duplicates += r.duplicates;
        if (r.afterEnd) result.afterEndRefused += r.afterEnd;
        // P08-M04 / audit #238: the session ended; only what was measured before the end was stored. Nothing more will be.
        if (r.sessionEnded) {
          stop = true;
          serverStopReason = "session_ended";
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "sent", detail: `session_ended (afterEnd=${r.afterEnd ?? 0})` });
        } else {
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "sent" });
        }
      } catch (e) {
        const status = e instanceof ApiError ? e.status : 0;
        const msg = e instanceof Error ? e.message : String(e);
        if (tx.invalid) {
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "invalid-sent", detail: msg });
        } else if (status === 400 || status === 422) {
          // Invalid data never becomes valid by resending it: drop the batch.
          result.rejectedBatches++;
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "rejected", detail: msg });
        } else if (status === 401 || status === 404 || status === 409) {
          if (status === 409) {
            serverStopReason = "session_ended";
            result.afterEndRefused += tx.samples.length;
          }
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "error", detail: msg });
          stop = true; // wrong token, or session ended / unknown: nothing will be accepted
        } else {
          device.requeue(tx.samples);
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "error", detail: msg });
        }
      }
    } else {
      enqueue(device.tick());
    }
  }
  result.samplesTaken = device.stats.taken;
  result.pending = device.unsent + inflight.filter((t) => !t.invalid).reduce((n, t) => n + t.samples.length, 0);
  result.lostTransmissions = device.stats.lost;
  result.droppedByLoss = device.stats.droppedByLoss;
  result.outages = device.stats.outages;
  result.stopReason = device.stopped ?? serverStopReason;
  return result;
}

/** Runs every phantom in the roster concurrently. */
export async function runPhantomSquad(
  o: Omit<PhantomOptions, "spec"> & { roster: PhantomSpec[] },
): Promise<PhantomResult[]> {
  const { roster, ...rest } = o;
  return Promise.all(roster.map((spec) => runPhantomDevice({ ...rest, spec })));
}
