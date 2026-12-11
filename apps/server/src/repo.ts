import type { Pool } from "pg";
import { randomBytes } from "node:crypto";
import type {
  CreateSessionInput,
  DeviceCapabilities,
  SessionDevice,
  SessionSummary,
  StoredSample,
} from "@kinetics/telemetry";

/** Parameterised SQL only. Every function takes the pool explicitly (no globals). */

export const newSessionId = () => `ses_${randomBytes(9).toString("base64url")}`;

interface SessionRow {
  id: string;
  name: string;
  sport: string;
  synthetic: boolean;
  field_origin_lat: number;
  field_origin_lon: number;
  field_bearing_deg: number;
  started_at: Date;
  ended_at: Date | null;
}

const toSession = (r: SessionRow): SessionSummary => ({
  id: r.id,
  name: r.name,
  sport: r.sport,
  synthetic: r.synthetic,
  startedAt: r.started_at.toISOString(),
  endedAt: r.ended_at ? r.ended_at.toISOString() : null,
  field: { originLat: r.field_origin_lat, originLon: r.field_origin_lon, bearingDeg: r.field_bearing_deg },
});

export async function createSession(pool: Pool, input: Required<CreateSessionInput>): Promise<SessionSummary> {
  const { rows } = await pool.query<SessionRow>(
    `INSERT INTO session (id, name, synthetic, field_origin_lat, field_origin_lon, field_bearing_deg)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [newSessionId(), input.name, input.synthetic, input.field.originLat, input.field.originLon, input.field.bearingDeg],
  );
  return toSession(rows[0]!);
}

export async function getSession(pool: Pool, id: string): Promise<SessionSummary | null> {
  const { rows } = await pool.query<SessionRow>("SELECT * FROM session WHERE id = $1", [id]);
  return rows[0] ? toSession(rows[0]) : null;
}

export async function listSessions(pool: Pool, limit = 20): Promise<SessionSummary[]> {
  const { rows } = await pool.query<SessionRow>("SELECT * FROM session ORDER BY started_at DESC LIMIT $1", [limit]);
  return rows.map(toSession);
}

/** Ends a session (idempotent). Returns the end time, or null if the session does not exist. */
export async function endSession(pool: Pool, id: string): Promise<string | null> {
  const { rows } = await pool.query<{ ended_at: Date }>(
    "UPDATE session SET ended_at = COALESCE(ended_at, now()) WHERE id = $1 RETURNING ended_at",
    [id],
  );
  return rows[0] ? rows[0].ended_at.toISOString() : null;
}

interface DeviceRow {
  device_id: string;
  athlete_label: string;
  expected_interval_s: number;
  synthetic: boolean;
}
const toDevice = (r: DeviceRow): SessionDevice => ({
  deviceId: r.device_id,
  athleteLabel: r.athlete_label,
  expectedIntervalS: r.expected_interval_s,
  synthetic: r.synthetic,
});

/** Registers a device for a session. Returns null if it was already registered. */
export async function registerDevice(
  pool: Pool,
  sessionId: string,
  d: { deviceId: string; athleteLabel: string; capabilities: DeviceCapabilities; expectedIntervalS: number; synthetic: boolean },
): Promise<SessionDevice | null> {
  const { rows } = await pool.query<DeviceRow>(
    `INSERT INTO session_device (session_id, device_id, athlete_label, capabilities, expected_interval_s, synthetic)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING *`,
    [sessionId, d.deviceId, d.athleteLabel, JSON.stringify(d.capabilities), d.expectedIntervalS, d.synthetic],
  );
  return rows[0] ? toDevice(rows[0]) : null;
}

export async function getDevice(pool: Pool, sessionId: string, deviceId: string): Promise<SessionDevice | null> {
  const { rows } = await pool.query<DeviceRow>(
    "SELECT * FROM session_device WHERE session_id = $1 AND device_id = $2",
    [sessionId, deviceId],
  );
  return rows[0] ? toDevice(rows[0]) : null;
}

export async function listDevices(pool: Pool, sessionId: string): Promise<SessionDevice[]> {
  const { rows } = await pool.query<DeviceRow>(
    "SELECT * FROM session_device WHERE session_id = $1 ORDER BY registered_at, device_id",
    [sessionId],
  );
  return rows.map(toDevice);
}

export interface SampleRow {
  seq: number;
  deviceTime: Date;
  lat: number | null;
  lon: number | null;
  x: number | null;
  y: number | null;
  hAcc: number | null;
  speed: number | null;
  speedAcc: number | null;
  heading: number | null;
  headingAcc: number | null;
  hr: number | null;
  battery: number | null;
  source: { position: string | null; hr: string | null };
  synthetic: boolean;
}

/**
 * Inserts samples; duplicates (same session, device, seq) are ignored.
 * Returns the sequence numbers that were newly stored.
 */
export async function insertSamples(
  pool: Pool,
  sessionId: string,
  deviceId: string,
  receivedAt: Date,
  samples: SampleRow[],
): Promise<Set<number>> {
  const col = <K extends keyof SampleRow>(k: K) => samples.map((s) => s[k]);
  const { rows } = await pool.query<{ seq: string }>(
    `INSERT INTO telemetry_sample (session_id, device_id, received_at, seq, device_time, lat, lon, x_m, y_m,
        h_acc_m, speed_mps, speed_acc_mps, heading_deg, heading_acc_deg, hr_bpm, battery, source, synthetic)
     SELECT $1, $2, $3, * FROM unnest(
        $4::bigint[], $5::timestamptz[], $6::float8[], $7::float8[], $8::float8[], $9::float8[],
        $10::float8[], $11::float8[], $12::float8[], $13::float8[], $14::float8[], $15::float8[], $16::float8[],
        $17::jsonb[], $18::boolean[])
     ON CONFLICT (session_id, device_id, seq) DO NOTHING
     RETURNING seq`,
    [
      sessionId, deviceId, receivedAt,
      col("seq"), col("deviceTime"), col("lat"), col("lon"), col("x"), col("y"),
      col("hAcc"), col("speed"), col("speedAcc"), col("heading"), col("headingAcc"), col("hr"), col("battery"),
      samples.map((s) => JSON.stringify(s.source)), col("synthetic"),
    ],
  );
  return new Set(rows.map((r) => Number(r.seq)));
}

interface StoredRow {
  device_id: string;
  seq: string;
  device_time: Date;
  received_at: Date;
  lat: number | null;
  lon: number | null;
  x_m: number | null;
  y_m: number | null;
  h_acc_m: number | null;
  speed_mps: number | null;
  heading_deg: number | null;
  hr_bpm: number | null;
  battery: number | null;
  synthetic: boolean;
}

export const toStored = (r: StoredRow): StoredSample => ({
  seq: Number(r.seq),
  t: r.device_time.toISOString(),
  receivedAt: r.received_at.toISOString(),
  lat: r.lat,
  lon: r.lon,
  x: r.x_m,
  y: r.y_m,
  hAcc: r.h_acc_m,
  speed: r.speed_mps,
  heading: r.heading_deg,
  hr: r.hr_bpm,
  battery: r.battery,
  synthetic: r.synthetic,
});

const STORED_COLS = `device_id, seq, device_time, received_at, lat, lon, x_m, y_m, h_acc_m, speed_mps,
  heading_deg, hr_bpm, battery, synthetic`;

export const MAX_TRAJECTORY_ROWS = 200_000;

/** Samples for a session in device-time order (ties broken by seq), optionally one device. */
export async function trajectory(
  pool: Pool,
  sessionId: string,
  deviceId?: string,
): Promise<Map<string, StoredSample[]>> {
  const { rows } = await pool.query<StoredRow>(
    `SELECT ${STORED_COLS} FROM telemetry_sample
     WHERE session_id = $1 AND ($2::text IS NULL OR device_id = $2)
     ORDER BY device_id, device_time, seq LIMIT $3`,
    [sessionId, deviceId ?? null, MAX_TRAJECTORY_ROWS],
  );
  const out = new Map<string, StoredSample[]>();
  for (const r of rows) {
    const list = out.get(r.device_id) ?? [];
    list.push(toStored(r));
    out.set(r.device_id, list);
  }
  return out;
}

/** Most recent sample (by device time, then seq) for each device in a session. */
export async function latestPerDevice(pool: Pool, sessionId: string): Promise<Map<string, StoredSample>> {
  const { rows } = await pool.query<StoredRow>(
    `SELECT DISTINCT ON (device_id) ${STORED_COLS} FROM telemetry_sample
     WHERE session_id = $1 ORDER BY device_id, device_time DESC, seq DESC`,
    [sessionId],
  );
  return new Map(rows.map((r) => [r.device_id, toStored(r)]));
}

/** Most recent receive time for each device (drives stale/offline after a restart). */
export async function lastReceivedPerDevice(pool: Pool, sessionId: string): Promise<Map<string, Date>> {
  const { rows } = await pool.query<{ device_id: string; last: Date }>(
    "SELECT device_id, max(received_at) AS last FROM telemetry_sample WHERE session_id = $1 GROUP BY device_id",
    [sessionId],
  );
  return new Map(rows.map((r) => [r.device_id, r.last]));
}
