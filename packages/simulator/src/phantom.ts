import { fieldToGeo, type FieldCalibration } from "@kinetics/field";
import {
  TELEMETRY_SCHEMA_ID,
  type DeviceCapabilities,
  type IngestResponse,
  type SessionSummary,
  type TelemetryBatchInput,
  type TelemetrySampleInput,
} from "@kinetics/telemetry";
import { gaussian, ovalJog, seededRandom, type MotionState } from "./motion";

export const PHANTOM_CAPABILITIES: DeviceCapabilities = {
  position: true,
  speed: true,
  heading: true,
  hr: false, // this phantom models a phone without a heart-rate strap
  battery: true,
};

export interface ApiTarget {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}

async function api<T>(target: ApiTarget, method: string, path: string, body?: unknown): Promise<T> {
  const res = await (target.fetchImpl ?? fetch)(new URL(path, target.baseUrl), {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${target.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface SyntheticSetup {
  session: SessionSummary;
  deviceId: string;
  athleteLabel: string;
}

/** Creates a synthetic session on the demo field and registers one phantom device. */
export async function createSyntheticSession(
  target: ApiTarget,
  opts: { name?: string; field: FieldCalibration; hz: number; deviceId?: string; athleteLabel?: string },
): Promise<SyntheticSetup> {
  const session = await api<SessionSummary>(target, "POST", "/v1/sessions", {
    name: opts.name ?? "Phantom jog (synthetic)",
    synthetic: true,
    field: opts.field,
  });
  const deviceId = opts.deviceId ?? "phantom-1";
  const athleteLabel = opts.athleteLabel ?? "Phantom athlete 1";
  await api(target, "POST", `/v1/sessions/${session.id}/devices`, {
    deviceId,
    athleteLabel,
    capabilities: PHANTOM_CAPABILITIES,
    expectedIntervalS: 1 / opts.hz,
    synthetic: true,
  });
  return { session, deviceId, athleteLabel };
}

export interface PhantomOptions {
  target: ApiTarget;
  sessionId: string;
  deviceId: string;
  field: FieldCalibration;
  /** Samples per second; each sample is transmitted as soon as it is taken. */
  hz: number;
  /** Stop after this many samples (default: run until aborted). */
  count?: number;
  signal?: AbortSignal;
  /** Position noise standard deviation, metres (simulated GNSS error). */
  noiseM?: number;
  seed?: number;
  motion?: (tSeconds: number) => MotionState;
  onSent?: (info: { seq: number; pending: number; result?: IngestResponse; error?: string }) => void;
}

export interface PhantomResult {
  samplesTaken: number;
  samplesAccepted: number;
  duplicates: number;
  pending: number;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

/**
 * A phantom device: samples synthetic motion at `hz` and POSTs it to the real
 * ingestion API. Samples that fail to send are kept and resent with the next
 * batch (delayed delivery), which the server deduplicates by sequence number.
 */
export async function runPhantomDevice(o: PhantomOptions): Promise<PhantomResult> {
  const motion = o.motion ?? ovalJog(o.field);
  const rand = seededRandom(o.seed ?? 1);
  const noise = o.noiseM ?? 1.5;
  const intervalMs = 1000 / o.hz;
  const start = Date.now();
  const pending: TelemetrySampleInput[] = [];
  const result: PhantomResult = { samplesTaken: 0, samplesAccepted: 0, duplicates: 0, pending: 0 };

  for (let seq = 0; o.count === undefined || seq < o.count; seq++) {
    if (o.signal?.aborted) break;
    const elapsed = seq * (intervalMs / 1000);
    const m = motion(elapsed);
    const geo = fieldToGeo({ x: m.x + gaussian(rand) * noise, y: m.y + gaussian(rand) * noise }, o.field);
    pending.push({
      seq,
      t: new Date(start + seq * intervalMs).toISOString(),
      lat: geo.lat,
      lon: geo.lon,
      hAcc: 2 * noise, // reported accuracy radius of the simulated receiver
      speed: m.speed,
      heading: m.heading,
      battery: Math.max(0, 0.95 - elapsed * 0.0001),
      hr: null, // not capable: no strap on this phantom
      source: { position: "phantom.oval-jog", hr: null },
      synthetic: true,
    });
    result.samplesTaken++;

    const batch: TelemetryBatchInput = {
      schema: TELEMETRY_SCHEMA_ID,
      sessionId: o.sessionId,
      deviceId: o.deviceId,
      samples: pending.slice(0, 500),
    };
    try {
      const r = await api<IngestResponse>(o.target, "POST", "/v1/telemetry", batch);
      pending.splice(0, batch.samples.length);
      result.samplesAccepted += r.accepted;
      result.duplicates += r.duplicates;
      o.onSent?.({ seq, pending: pending.length, result: r });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // A rejected session (ended / not found) will never accept these samples.
      if (/→ (404|409)/.test(msg)) { o.onSent?.({ seq, pending: pending.length, error: msg }); break; }
      o.onSent?.({ seq, pending: pending.length, error: msg });
    }

    const next = start + (seq + 1) * intervalMs;
    await sleep(Math.max(0, next - Date.now()), o.signal);
  }
  result.pending = pending.length;
  return result;
}
