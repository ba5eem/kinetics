import { FIELD_LENGTH_M, FIELD_WIDTH_M, fieldToGeo, type FieldCalibration } from "@kinetics/field";
import {
  TELEMETRY_SCHEMA_ID,
  type DeviceCapabilities,
  type IngestResponse,
  type SessionSummary,
  type TelemetryBatchInput,
  type TelemetrySampleInput,
} from "@kinetics/telemetry";
import { gaussian, ovalJog, seededRandom, shuttle, type MotionState } from "./motion";

/**
 * Faults a phantom device can inject, so the pipeline's handling of imperfect
 * telemetry is exercised through the real API. Sample indices (seq) are used
 * so behaviour does not depend on wall-clock timing.
 */
export interface PhantomFaults {
  /** Stop transmitting from this seq (buffering samples)… */
  dropoutAtSeq?: number;
  /** …for this many samples, then resend the backlog. Omit to stay silent for good. */
  dropoutSamples?: number;
  /** Every Nth sample is held back and sent three transmissions later (arrives late / out of order). */
  delayEvery?: number;
  /** Every transmission also resends the previous batch (duplicates). */
  resendPrevious?: boolean;
  /** Every Nth sample (and the next two) has no position fix: lat/lon/x/y and accuracy are null. */
  positionGapEvery?: number;
  /** At this seq, additionally send one malformed packet (expected to be rejected with 400). */
  invalidPacketAtSeq?: number;
}

export interface PhantomSpec {
  deviceId: string;
  athleteId: string;
  athleteLabel: string;
  /** Short field marker (a jersey-style number). */
  marker: string;
  capabilities: DeviceCapabilities;
  /** How the simulated device reports position: GNSS lat/lon, or local field x/y (e.g. a local positioning system). */
  positionInput: "geographic" | "field";
  motion: (tSeconds: number) => MotionState;
  faults: PhantomFaults;
  seed: number;
  /** Human-readable description of what this phantom simulates (shown in CLI output). */
  role: string;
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
 * Phantoms with `hr` capability emit a labelled TEST SIGNAL, not physiology.
 */
export function buildRoster(count: number, field: FieldCalibration, hz: number, preset: FaultPreset = "demo"): PhantomSpec[] {
  if (!Number.isInteger(count) || count < 1 || count > 99) throw new Error("count must be an integer in [1, 99]");
  const specs: PhantomSpec[] = [];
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
    specs.push({
      deviceId: `phantom-${pad}`,
      athleteId: `syn-athlete-${pad}`,
      athleteLabel: `Synthetic athlete ${pad}`,
      marker: String(n),
      capabilities: { ...PHANTOM_CAPABILITIES, hr: i % 3 === 0 },
      positionInput: i % 4 === 3 ? "field" : "geographic",
      motion,
      faults: {},
      seed: 1000 + n,
      role: i % 3 === 2 ? "shuttles" : "oval jog",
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
    fault(1, "goes silent after 15 s (disconnect)", { dropoutAtSeq: Math.round(15 * hz) });
    fault(2, "every 5th sample delayed (late / out of order)", { delayEvery: 5 });
    fault(3, "resends previous batch (duplicates)", { resendPrevious: true });
    fault(4, "intermittent position gaps", { positionGapEvery: 8 });
    fault(5, "no battery reporting; one malformed packet", { invalidPacketAtSeq: 3 }, { battery: false });
  }
  return specs;
}

export interface ApiTarget {
  baseUrl: string;
  token: string;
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

async function api<T>(target: ApiTarget, method: string, path: string, body?: unknown): Promise<T> {
  const res = await (target.fetchImpl ?? fetch)(new URL(path, target.baseUrl), {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${target.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new ApiError(res.status, `${method} ${path} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Registers every phantom in the roster to an existing session. */
export async function registerRoster(target: ApiTarget, sessionId: string, roster: PhantomSpec[], hz: number): Promise<void> {
  for (const s of roster) {
    await api(target, "POST", `/v1/sessions/${sessionId}/devices`, {
      deviceId: s.deviceId,
      athleteId: s.athleteId,
      athleteLabel: s.athleteLabel,
      marker: s.marker,
      capabilities: s.capabilities,
      expectedIntervalS: 1 / hz,
      synthetic: true,
    });
  }
}

/** Creates a synthetic session on the given field and registers every phantom in the roster. */
export async function createSyntheticSession(
  target: ApiTarget,
  opts: { name?: string; field: FieldCalibration; hz: number; roster: PhantomSpec[] },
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
  opts: { sessionId: string; hz: number; roster: PhantomSpec[] },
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
  /** Samples per second; each sample is transmitted as soon as it is taken. */
  hz: number;
  /** Stop after this many samples (default: run until aborted). */
  count?: number;
  signal?: AbortSignal;
  /** Overrides the spec's motion (tests). */
  motion?: (tSeconds: number) => MotionState;
  /** Position noise standard deviation, metres (simulated positioning error). */
  noiseM?: number;
  /** Clock used for sample timestamps (ms since epoch); defaults to Date.now. */
  now?: () => number;
  /** Wait between samples; defaults to real time. Tests pass a no-op. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onEvent?: (e: { deviceId: string; seq: number; kind: "sent" | "error" | "rejected" | "invalid-sent"; detail?: string }) => void;
}

export interface PhantomResult {
  deviceId: string;
  samplesTaken: number;
  samplesAccepted: number;
  duplicates: number;
  /** Batches the server refused as invalid (400/422) and that were dropped. */
  rejectedBatches: number;
  /** Samples still unsent when the device stopped. */
  pending: number;
}

const realSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

/** Deterministic test signal for heart-rate-capable phantoms. NOT physiology. */
const hrTestSignal = (t: number, seed: number) => Math.round(110 + 25 * Math.sin(t / 20 + seed));

/**
 * A phantom device: samples synthetic motion at `hz` and POSTs it to the real
 * ingestion API, optionally injecting faults. Samples that fail to send (network
 * error, 5xx) are kept and resent with the next batch; the server deduplicates
 * by sequence number. A batch refused as invalid (400/422) is dropped, since
 * resending it can never succeed. 401/404/409 stop the device.
 */
export async function runPhantomDevice(o: PhantomOptions): Promise<PhantomResult> {
  const { spec, field } = o;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? realSleep;
  const rand = seededRandom(spec.seed);
  const noise = o.noiseM ?? 1.5;
  const intervalMs = 1000 / o.hz;
  const start = now();
  const f = spec.faults;
  const pending: TelemetrySampleInput[] = [];
  const delayed: Array<{ releaseAtSeq: number; sample: TelemetrySampleInput }> = [];
  let previousBatch: TelemetrySampleInput[] = [];
  const result: PhantomResult = {
    deviceId: spec.deviceId, samplesTaken: 0, samplesAccepted: 0, duplicates: 0, rejectedBatches: 0, pending: 0,
  };
  const send = (samples: TelemetrySampleInput[]) =>
    api<IngestResponse>(o.target, "POST", "/v1/telemetry", {
      schema: TELEMETRY_SCHEMA_ID, sessionId: o.sessionId, deviceId: spec.deviceId, samples,
    } satisfies TelemetryBatchInput);

  for (let seq = 0; o.count === undefined || seq < o.count; seq++) {
    if (o.signal?.aborted) break;
    const elapsed = seq * (intervalMs / 1000);
    const m = o.motion?.(elapsed) ?? spec.motion(elapsed);
    const gap = f.positionGapEvery !== undefined && seq % f.positionGapEvery < 3 && seq >= f.positionGapEvery;
    const px = m.x + gaussian(rand) * noise;
    const py = m.y + gaussian(rand) * noise;
    const position = gap
      ? {}
      : spec.positionInput === "field"
        ? { x: px, y: py }
        : fieldToGeo({ x: px, y: py }, field);
    const sample: TelemetrySampleInput = {
      seq,
      t: new Date(start + seq * intervalMs).toISOString(),
      ...position,
      hAcc: gap ? null : 2 * noise, // reported accuracy radius of the simulated receiver
      speed: m.speed,
      heading: m.heading,
      battery: spec.capabilities.battery ? Math.max(0, 0.95 - elapsed * 0.0001 - (spec.seed % 7) * 0.05) : null,
      hr: spec.capabilities.hr ? hrTestSignal(elapsed, spec.seed) : null,
      source: {
        position: gap ? null : `phantom.${spec.positionInput === "field" ? "local" : "gnss"}`,
        hr: spec.capabilities.hr ? "phantom.test-signal" : null,
      },
      synthetic: true,
    };
    result.samplesTaken++;

    if (f.delayEvery !== undefined && seq > 0 && seq % f.delayEvery === 0) {
      delayed.push({ releaseAtSeq: seq + 3, sample });
    } else {
      pending.push(sample);
    }
    for (let i = delayed.length - 1; i >= 0; i--) {
      if (delayed[i]!.releaseAtSeq <= seq) pending.push(delayed.splice(i, 1)[0]!.sample);
    }

    if (f.invalidPacketAtSeq === seq) {
      try {
        await send([{ ...sample, seq: seq + 1_000_000, lat: 200, lon: 0, x: undefined, y: undefined }]);
        o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "invalid-sent", detail: "unexpectedly accepted" });
      } catch (e) {
        o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "invalid-sent", detail: (e as Error).message });
      }
    }

    const silent =
      f.dropoutAtSeq !== undefined &&
      seq >= f.dropoutAtSeq &&
      (f.dropoutSamples === undefined || seq < f.dropoutAtSeq + f.dropoutSamples);

    if (!silent && pending.length > 0) {
      const batch = pending.slice(0, 500);
      const withResend = f.resendPrevious ? [...previousBatch, ...batch].slice(-500) : batch;
      try {
        const r = await send(withResend);
        pending.splice(0, batch.length);
        previousBatch = batch;
        result.samplesAccepted += r.accepted;
        result.duplicates += r.duplicates;
        o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "sent" });
      } catch (e) {
        const status = e instanceof ApiError ? e.status : 0;
        const msg = e instanceof Error ? e.message : String(e);
        if (status === 400 || status === 422) {
          // Invalid data never becomes valid by resending it: drop the batch.
          pending.splice(0, batch.length);
          result.rejectedBatches++;
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "rejected", detail: msg });
        } else if (status === 401 || status === 404 || status === 409) {
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "error", detail: msg });
          break; // wrong token, or session ended / unknown: nothing will be accepted
        } else {
          o.onEvent?.({ deviceId: spec.deviceId, seq, kind: "error", detail: msg });
        }
      }
    }

    const next = start + (seq + 1) * intervalMs;
    await sleep(Math.max(0, next - now()), o.signal);
  }
  result.pending = pending.length + delayed.length;
  return result;
}

/** Runs every phantom in the roster concurrently. */
export async function runPhantomSquad(
  o: Omit<PhantomOptions, "spec"> & { roster: PhantomSpec[] },
): Promise<PhantomResult[]> {
  const { roster, ...rest } = o;
  return Promise.all(roster.map((spec) => runPhantomDevice({ ...rest, spec })));
}
