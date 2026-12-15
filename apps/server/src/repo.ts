import type { Pool, PoolClient } from "pg";
import { randomBytes } from "node:crypto";
import type {
  CreateSession,
  DeviceCapabilities,
  DeviceCounters,
  CreateSessionEvent,
  RegisterDevice,
  SessionDevice,
  SessionEvent,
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
  purpose: "synthetic_demo" | "developer_test";
  field_origin_lat: number;
  field_origin_lon: number;
  field_bearing_deg: number;
  started_at: Date;
  ended_at: Date | null;
  kind: "practice" | "game" | "other";
  opponent: string | null;
  season_id: string | null;
  /** From SESSION_SELECT's joins. */
  season_name?: string | null;
  team_id?: string | null;
  team_name?: string | null;
  field_id: string | null;
  vf_name?: string | null;
  vf_venue_id?: string | null;
  vf_venue_name?: string | null;
}

/** Sessions with their team and season (P07-M02). */
export const SESSION_SELECT = `SELECT s.*, se.name AS season_name, tm.id AS team_id, tm.name AS team_name,
    vf.name AS vf_name, vn.id AS vf_venue_id, vn.name AS vf_venue_name
  FROM session s LEFT JOIN season se ON se.id = s.season_id LEFT JOIN team tm ON tm.id = se.team_id
  LEFT JOIN field vf ON vf.id = s.field_id LEFT JOIN venue vn ON vn.id = vf.venue_id`;

const toSession = (r: SessionRow): SessionSummary => ({
  id: r.id,
  name: r.name,
  sport: r.sport,
  synthetic: r.synthetic,
  purpose: r.purpose,
  startedAt: r.started_at.toISOString(),
  endedAt: r.ended_at ? r.ended_at.toISOString() : null,
  field: { originLat: r.field_origin_lat, originLon: r.field_origin_lon, bearingDeg: r.field_bearing_deg },
  kind: r.kind,
  opponent: r.opponent,
  team: r.season_id && r.team_id && r.team_name && r.season_name ? { id: r.team_id, name: r.team_name, seasonId: r.season_id, seasonName: r.season_name } : null,
  venueField: r.field_id && r.vf_name && r.vf_venue_id && r.vf_venue_name ? { id: r.field_id, name: r.vf_name, venueId: r.vf_venue_id, venueName: r.vf_venue_name } : null,
});

/** `field` is the calibration to record (copied from the venue field when `fieldId` is given). */
export async function createSession(
  pool: Pool | PoolClient,
  input: CreateSession,
  orgId: string,
  field: { originLat: number; originLon: number; bearingDeg: number },
  fieldId: string | null = null,
): Promise<SessionSummary> {
  const id = newSessionId();
  await pool.query(
    `INSERT INTO session (id, name, synthetic, purpose, field_origin_lat, field_origin_lon, field_bearing_deg, org_id, kind, season_id, opponent, field_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [id, input.name, input.synthetic, input.purpose, field.originLat, field.originLon, field.bearingDeg, orgId, input.kind, input.seasonId, input.opponent, fieldId],
  );
  return (await getSession(pool, id))!;
}

export async function getSession(pool: Pool | PoolClient, id: string): Promise<SessionSummary | null> {
  const { rows } = await pool.query<SessionRow>(`${SESSION_SELECT} WHERE s.id = $1`, [id]);
  return rows[0] ? toSession(rows[0]) : null;
}

/** Where a page of sessions continues: the last row's start time (Postgres text, full microsecond precision) and id. */
export type SessionCursor = [startedAt: string, id: string];

/**
 * Audit #278: an organization's sessions, newest first, a page at a time. The order is (start time, id), both
 * descending, so sessions that started at the same instant keep one order and a page never repeats or skips one.
 * `state` limits the list to sessions in progress or ended.
 */
export async function listSessions(
  pool: Pool,
  orgId: string,
  opts: { limit?: number; after?: SessionCursor | null; state?: "all" | "active" | "ended" } = {},
): Promise<{ sessions: SessionSummary[]; next: SessionCursor | null }> {
  const limit = opts.limit ?? 20;
  const params: unknown[] = [orgId];
  let where = "s.org_id = $1";
  if (opts.state === "active") where += " AND s.ended_at IS NULL";
  if (opts.state === "ended") where += " AND s.ended_at IS NOT NULL";
  if (opts.after) {
    params.push(opts.after[0], opts.after[1]);
    where += ` AND (s.started_at, s.id) < ($${params.length - 1}::timestamptz, $${params.length})`;
  }
  params.push(limit + 1);
  const select = `SELECT s.started_at::text AS started_text, ${SESSION_SELECT.slice("SELECT ".length)}`;
  const { rows } = await pool.query<SessionRow & { started_text: string }>(
    `${select} WHERE ${where} ORDER BY s.started_at DESC, s.id DESC LIMIT $${params.length}`,
    params,
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { sessions: page.map(toSession), next: rows.length > limit && last ? [last.started_text, last.id] : null };
}

/** Ends a session (idempotent). Returns the end time, or null if the session does not exist; `now` is true when this call ended it. */
export async function endSession(pool: Pool | PoolClient, id: string): Promise<string | null>;
export async function endSession(pool: Pool | PoolClient, id: string, detail: true): Promise<{ endedAt: string; now: boolean } | null>;
export async function endSession(pool: Pool | PoolClient, id: string, detail?: true): Promise<string | { endedAt: string; now: boolean } | null> {
  // The row lock makes "was it already ended" exact under concurrent ends (one success event).
  const { rows } = await pool.query<{ ended_at: Date; was: Date | null }>(
    `UPDATE session s SET ended_at = COALESCE(s.ended_at, now()) FROM (SELECT id, ended_at FROM session WHERE id = $1 FOR UPDATE) old
     WHERE s.id = old.id RETURNING s.ended_at, old.ended_at AS was`,
    [id],
  );
  if (!rows[0]) return null;
  const endedAt = rows[0].ended_at.toISOString();
  return detail ? { endedAt, now: rows[0].was === null } : endedAt;
}

interface DeviceRow {
  device_id: string;
  athlete_id: string;
  athlete_label: string;
  athlete_marker: string;
  team: string | null;
  team_id: string | null;
  playing_position: string | null;
  capabilities: DeviceCapabilities;
  expected_interval_s: number;
  synthetic: boolean;
  accepted_count: string;
  duplicate_count: string;
  late_count: string;
}
const toDevice = (r: DeviceRow): SessionDevice => ({
  deviceId: r.device_id,
  athleteId: r.athlete_id,
  athleteLabel: r.athlete_label,
  marker: r.athlete_marker,
  team: r.team,
  teamId: r.team_id ?? null,
  playingPosition: r.playing_position,
  capabilities: r.capabilities,
  expectedIntervalS: r.expected_interval_s,
  synthetic: r.synthetic,
  counters: { accepted: Number(r.accepted_count), duplicates: Number(r.duplicate_count), late: Number(r.late_count) },
});

export type RegisterResult = { device: SessionDevice } | { conflict: "device" | "athlete" };

/**
 * Registers a device for a session, bound to one athlete. Device and athlete must each be unregistered.
 * `teamId`: the managed team whose roster the device is bound to (audit #110), or null.
 */
export async function registerDevice(pool: Pool | PoolClient, sessionId: string, d: RegisterDevice, teamId: string | null = null): Promise<RegisterResult> {
  try {
    const { rows } = await pool.query<DeviceRow>(
      `INSERT INTO session_device (session_id, device_id, athlete_id, athlete_label, athlete_marker, capabilities,
         expected_interval_s, synthetic, team, playing_position, team_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [
        sessionId, d.deviceId, d.athleteId, d.athleteLabel, d.marker, JSON.stringify(d.capabilities), d.expectedIntervalS, d.synthetic,
        d.team, d.playingPosition, teamId,
      ],
    );
    return { device: toDevice(rows[0]!) };
  } catch (e) {
    const err = e as { code?: string; constraint?: string };
    // The athlete's current device (audit #154: a replaced device no longer counts; migration 015).
    if (err.code === "23505") return { conflict: err.constraint === "session_device_athlete_current" || err.constraint === "session_device_athlete_unique" ? "athlete" : "device" };
    throw e;
  }
}

export async function getDevice(pool: Pool | PoolClient, sessionId: string, deviceId: string): Promise<SessionDevice | null> {
  const { rows } = await pool.query<DeviceRow>(
    "SELECT * FROM session_device WHERE session_id = $1 AND device_id = $2",
    [sessionId, deviceId],
  );
  return rows[0] ? toDevice(rows[0]) : null;
}

export async function listDevices(pool: Pool | PoolClient, sessionId: string): Promise<SessionDevice[]> {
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
  positionInput: "geographic" | "field" | null;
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

export interface InsertResult {
  /** Sequence numbers newly stored. */
  inserted: Set<number>;
  /**
   * The rows actually stored, in batch order: the first of several rows sharing a new sequence number,
   * never a resend of one already stored (audit #4). Only these may be published live.
   */
  accepted: SampleRow[];
  /** Of those, the ones that arrived after a newer sample from this device was already stored. */
  late: Set<number>;
  counters: DeviceCounters;
  /**
   * The session's end as it stood when these samples were stored (audit #227), or null while it runs. Read under
   * a lock that ending the session waits for, so it is the authoritative cutoff for this batch.
   */
  endedAt: Date | null;
  /** After the end: samples measured after it, refused (not stored). */
  afterEnd: number;
  /** After the end: samples measured before the device's authorized interval began (audit #228), refused. */
  beforeStart: number;
}

/**
 * How far a device clock may be behind the server's when a late upload's readings are checked against the start
 * of the device's authorized interval (audit #228): the same 5 minutes the API allows a clock to be ahead.
 */
export const LATE_UPLOAD_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Inserts samples in one transaction; duplicates (same session, device, seq) are ignored.
 * The device row is locked so that late detection and counters are exact even
 * when batches for one device arrive concurrently.
 *
 * The session row is share-locked first (audit #227): ending the session waits for this batch, and this batch
 * waits for an end in progress, so the cutoff applied here is the one that committed. Once the session has ended,
 * only readings inside the device's authorized interval are stored (audit #228): measured no earlier than when the
 * device was registered in the session (less LATE_UPLOAD_CLOCK_SKEW_MS for clock skew) and no later than the end.
 */
export async function insertSamples(
  pool: Pool,
  sessionId: string,
  deviceId: string,
  receivedAt: Date,
  all: SampleRow[],
): Promise<InsertResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: ses } = await client.query<{ ended_at: Date | null }>("SELECT ended_at FROM session WHERE id = $1 FOR SHARE", [sessionId]);
    const { rows: lock } = await client.query<{ max_device_time: Date | null; registered_at: Date }>(
      "SELECT max_device_time, registered_at FROM session_device WHERE session_id = $1 AND device_id = $2 FOR UPDATE",
      [sessionId, deviceId],
    );
    const endedAt = ses[0]?.ended_at ?? null;
    let samples = all;
    let afterEnd = 0;
    let beforeStart = 0;
    if (endedAt && lock[0]) {
      const end = endedAt.getTime();
      const start = lock[0].registered_at.getTime() - LATE_UPLOAD_CLOCK_SKEW_MS;
      samples = all.filter((s) => {
        const t = s.deviceTime.getTime();
        if (t > end) afterEnd++;
        else if (t < start) beforeStart++;
        else return true;
        return false;
      });
    }
    const before = lock[0]?.max_device_time?.getTime() ?? null;
    // Under the device lock no other batch can store this device's samples, so the sequence numbers
    // already stored are exact. Duplicates (resends, or a repeated sequence within this batch: the first
    // row wins) are dropped before anything else, so they can neither advance the time watermark nor
    // change late flags (audit #4).
    const { rows: existing } = await client.query<{ seq: string }>(
      "SELECT seq FROM telemetry_sample WHERE session_id = $1 AND device_id = $2 AND seq = ANY($3::bigint[])",
      [sessionId, deviceId, samples.map((s) => s.seq)],
    );
    const taken = new Set(existing.map((r) => Number(r.seq)));
    const fresh: SampleRow[] = [];
    for (const s of samples) {
      if (taken.has(s.seq)) continue;
      taken.add(s.seq);
      fresh.push(s);
    }
    // Late = older than the newest sample stored before this batch, or older than one accepted earlier in this batch.
    const lateFlags: boolean[] = [];
    let running = before;
    for (const s of fresh) {
      const t = s.deviceTime.getTime();
      lateFlags.push(running !== null && t < running);
      running = running === null ? t : Math.max(running, t);
    }
    const col = <K extends keyof SampleRow>(k: K) => fresh.map((s) => s[k]);
    const { rows } = await client.query<{ seq: string; late: boolean; device_time: Date }>(
      `INSERT INTO telemetry_sample (session_id, device_id, received_at, seq, device_time, lat, lon, x_m, y_m,
          position_input, h_acc_m, speed_mps, speed_acc_mps, heading_deg, heading_acc_deg, hr_bpm, battery, source,
          synthetic, late)
       SELECT $1, $2, $3, * FROM unnest(
          $4::bigint[], $5::timestamptz[], $6::float8[], $7::float8[], $8::float8[], $9::float8[], $10::text[],
          $11::float8[], $12::float8[], $13::float8[], $14::float8[], $15::float8[], $16::float8[], $17::float8[],
          $18::jsonb[], $19::boolean[], $20::boolean[])
       ON CONFLICT (session_id, device_id, seq) DO NOTHING
       RETURNING seq, late, device_time`,
      [
        sessionId, deviceId, receivedAt,
        col("seq"), col("deviceTime"), col("lat"), col("lon"), col("x"), col("y"), col("positionInput"),
        col("hAcc"), col("speed"), col("speedAcc"), col("heading"), col("headingAcc"), col("hr"), col("battery"),
        fresh.map((s) => JSON.stringify(s.source)), col("synthetic"), lateFlags,
      ],
    );
    const inserted = new Set(rows.map((r) => Number(r.seq)));
    const late = new Set(rows.filter((r) => r.late).map((r) => Number(r.seq)));
    const maxT = rows.reduce<number | null>((m, r) => Math.max(m ?? -Infinity, r.device_time.getTime()), null);
    const { rows: c } = await client.query<{ accepted_count: string; duplicate_count: string; late_count: string }>(
      `UPDATE session_device SET
         accepted_count = accepted_count + $3,
         duplicate_count = duplicate_count + $4,
         late_count = late_count + $5,
         max_device_time = GREATEST(max_device_time, $6::timestamptz)
       WHERE session_id = $1 AND device_id = $2
       RETURNING accepted_count, duplicate_count, late_count`,
      [sessionId, deviceId, inserted.size, samples.length - inserted.size, late.size, maxT === null ? null : new Date(maxT)],
    );
    await client.query("COMMIT");
    return {
      inserted,
      accepted: fresh.filter((s) => inserted.has(s.seq)),
      late,
      counters: { accepted: Number(c[0]!.accepted_count), duplicates: Number(c[0]!.duplicate_count), late: Number(c[0]!.late_count) },
      endedAt,
      afterEnd,
      beforeStart,
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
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
  position_input: "geographic" | "field" | null;
  h_acc_m: number | null;
  speed_mps: number | null;
  heading_deg: number | null;
  hr_bpm: number | null;
  hr_source: string | null;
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
  positionInput: r.position_input,
  y: r.y_m,
  hAcc: r.h_acc_m,
  speed: r.speed_mps,
  heading: r.heading_deg,
  hr: r.hr_bpm,
  hrSource: r.hr_bpm === null ? null : r.hr_source,
  battery: r.battery,
  synthetic: r.synthetic,
});

const STORED_COLS = `device_id, seq, device_time, received_at, lat, lon, x_m, y_m, position_input, h_acc_m, speed_mps,
  heading_deg, hr_bpm, source->>'hr' AS hr_source, battery, synthetic`;

export const MAX_TRAJECTORY_ROWS = 200_000;

/** Samples for a session in device-time order (ties broken by seq), optionally one device. */
export async function trajectory(
  pool: Pool,
  sessionId: string,
  deviceId?: string,
  limit = MAX_TRAJECTORY_ROWS,
  since?: string,
  /** P04-M02: keep only the first sample of each device in every `stepMs` of device time (thinning for the live view). */
  stepMs?: number,
): Promise<{ byDevice: Map<string, StoredSample[]>; truncated: boolean }> {
  const where = `session_id = $1 AND ($2::text IS NULL OR device_id = $2) AND ($4::timestamptz IS NULL OR device_time >= $4)`;
  // Ordered by time first, so a truncated result is a complete prefix of the session for every device.
  const { rows } = await pool.query<StoredRow>(
    stepMs === undefined
      ? `SELECT ${STORED_COLS} FROM telemetry_sample WHERE ${where}
         ORDER BY device_time, seq, device_id LIMIT $3`
      : `SELECT * FROM (
           SELECT DISTINCT ON (device_id, floor(extract(epoch FROM device_time) * 1000 / $5)) ${STORED_COLS}
           FROM telemetry_sample WHERE ${where}
           ORDER BY device_id, floor(extract(epoch FROM device_time) * 1000 / $5), device_time, seq
         ) thinned ORDER BY device_time, seq, device_id LIMIT $3`,
    stepMs === undefined ? [sessionId, deviceId ?? null, limit + 1, since ?? null] : [sessionId, deviceId ?? null, limit + 1, since ?? null, stepMs],
  );
  const truncated = rows.length > limit;
  if (truncated) rows.length = limit;
  const out = new Map<string, StoredSample[]>();
  for (const r of rows) {
    const list = out.get(r.device_id) ?? [];
    list.push(toStored(r));
    out.set(r.device_id, list);
  }
  return { byDevice: out, truncated };
}

/** Most samples read for one metrics request (P05-M01): 28 athletes at 10 Hz for about 1 h 45 min. */
export const MAX_METRICS_ROWS = 1_800_000;

/** Every stored sample with device time in [from, to], per device in device-time order (P05-M01 metrics). */
export async function samplesBetween(
  pool: Pool,
  sessionId: string,
  from: Date,
  to: Date,
  limit = MAX_METRICS_ROWS,
): Promise<{
  byDevice: Map<string, StoredSample[]>;
  truncated: boolean;
  /**
   * When truncated: every stored sample with device time before this was read (the rows are a
   * time-ordered prefix; samples at exactly this time may be missing). Null when nothing was cut (audit #18).
   */
  completeBefore: Date | null;
}> {
  const { rows } = await pool.query<StoredRow>(
    `SELECT ${STORED_COLS} FROM telemetry_sample
     WHERE session_id = $1 AND device_time >= $2 AND device_time <= $3
     ORDER BY device_time, seq, device_id LIMIT $4`,
    [sessionId, from, to, limit + 1],
  );
  const truncated = rows.length > limit;
  if (truncated) rows.length = limit;
  const completeBefore = truncated ? (rows[rows.length - 1]?.device_time ?? from) : null;
  const out = new Map<string, StoredSample[]>();
  for (const r of rows) {
    const list = out.get(r.device_id) ?? [];
    list.push(toStored(r));
    out.set(r.device_id, list);
  }
  return { byDevice: out, truncated, completeBefore };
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

interface EventRow {
  id: string;
  session_id: string;
  kind: SessionEvent["kind"];
  t: Date;
  label: string | null;
  device_id: string | null;
  source: SessionEvent["source"];
  created_at: Date;
}
const toEvent = (r: EventRow): SessionEvent => ({
  id: String(r.id),
  sessionId: r.session_id,
  kind: r.kind,
  t: r.t.toISOString(),
  label: r.label,
  deviceId: r.device_id,
  source: r.source,
  createdAt: r.created_at.toISOString(),
});

/** Device time of the newest stored sample of a session (ms), or null without data. */
export async function lastDeviceTime(pool: Pool, sessionId: string): Promise<number | null> {
  const { rows } = await pool.query<{ t: Date | null }>("SELECT max(device_time) AS t FROM telemetry_sample WHERE session_id = $1", [sessionId]);
  return rows[0]?.t ? rows[0].t.getTime() : null;
}

/** Records a session event (P04-M01) at data time t. */
export async function addEvent(pool: Pool, sessionId: string, e: CreateSessionEvent, t: Date): Promise<SessionEvent> {
  const { rows } = await pool.query<EventRow>(
    `INSERT INTO session_event (session_id, kind, t, label, device_id, source)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [sessionId, e.kind, t, e.label, e.deviceId, e.source],
  );
  return toEvent(rows[0]!);
}

/** A session's events in timeline order (the most recent `limit`). */
export async function listEvents(pool: Pool | PoolClient, sessionId: string, limit = 100_000): Promise<SessionEvent[]> {
  const { rows } = await pool.query<EventRow>(
    `SELECT * FROM (SELECT * FROM session_event WHERE session_id = $1 ORDER BY t DESC, id DESC LIMIT $2) e ORDER BY t, id`,
    [sessionId, limit],
  );
  return rows.map(toEvent);
}

// ---- P05-M02: one athlete across sessions (the opaque athlete id a device is bound to) ----

export interface AthleteRow {
  athleteId: string;
  label: string;
  marker: string;
  positions: string[];
  sessions: number;
  firstAt: string;
  lastAt: string;
  data: "synthetic" | "measured" | "mixed";
}

/** Every athlete id that appears in a session, with the label and marker of their latest session. */
export async function listAthletes(pool: Pool, orgId: string, limit = 500): Promise<AthleteRow[]> {
  const { rows } = await pool.query<{
    athlete_id: string;
    label: string;
    marker: string;
    positions: (string | null)[];
    sessions: string;
    first_at: Date;
    last_at: Date;
    any_syn: boolean;
    all_syn: boolean;
  }>(
    `SELECT d.athlete_id,
            (array_agg(d.athlete_label ORDER BY s.started_at DESC))[1] AS label,
            (array_agg(d.athlete_marker ORDER BY s.started_at DESC))[1] AS marker,
            array_agg(DISTINCT d.playing_position) AS positions,
            count(DISTINCT d.session_id) AS sessions,
            min(s.started_at) AS first_at, max(s.started_at) AS last_at,
            bool_or(d.synthetic) AS any_syn, bool_and(d.synthetic) AS all_syn
     FROM session_device d JOIN session s ON s.id = d.session_id
     WHERE s.org_id = $2
     GROUP BY d.athlete_id ORDER BY label, d.athlete_id LIMIT $1`,
    [limit, orgId],
  );
  return rows.map((r) => ({
    athleteId: r.athlete_id,
    label: r.label,
    marker: r.marker,
    positions: r.positions.filter((p): p is string => p !== null).sort(),
    sessions: Number(r.sessions),
    firstAt: r.first_at.toISOString(),
    lastAt: r.last_at.toISOString(),
    data: r.all_syn ? "synthetic" : r.any_syn ? "mixed" : "measured",
  }));
}

/** The athlete's sessions, newest first, with the device bound to them in each, plus total matching count. */
export async function athleteSessions(
  pool: Pool,
  orgId: string,
  athleteId: string,
  limit: number,
): Promise<{ sessions: { session: SessionSummary; device: SessionDevice }[]; total: number }> {
  const { rows } = await pool.query<SessionRow & { device: DeviceRow; total_count: number }>(
    `SELECT s.*, se.name AS season_name, tm.id AS team_id, tm.name AS team_name, row_to_json(d) AS device,
            count(*) OVER()::int AS total_count
     FROM session_device d JOIN session s ON s.id = d.session_id
     LEFT JOIN season se ON se.id = s.season_id LEFT JOIN team tm ON tm.id = se.team_id
     WHERE d.athlete_id = $1 AND s.org_id = $3 ORDER BY s.started_at DESC, s.id LIMIT $2`,
    [athleteId, limit, orgId],
  );
  return {
    sessions: rows.map((r) => ({ session: toSession(r), device: toDevice({ ...r.device, accepted_count: String(r.device.accepted_count), duplicate_count: String(r.device.duplicate_count), late_count: String(r.device.late_count) }) })),
    total: rows[0]?.total_count ?? 0,
  };
}

/** One device's samples with device time in [from, to], in device-time order (index: session, device, time, seq). */
export async function deviceSamplesBetween(
  pool: Pool,
  sessionId: string,
  deviceId: string,
  from: Date,
  to: Date,
  limit: number,
): Promise<{ samples: StoredSample[]; truncated: boolean }> {
  const { rows } = await pool.query<StoredRow>(
    `SELECT ${STORED_COLS} FROM telemetry_sample
     WHERE session_id = $1 AND device_id = $2 AND device_time >= $3 AND device_time <= $4
     ORDER BY device_time, seq LIMIT $5`,
    [sessionId, deviceId, from, to, limit + 1],
  );
  const truncated = rows.length > limit;
  if (truncated) rows.length = limit;
  return { samples: rows.map(toStored), truncated };
}

/**
 * Teams recorded on session devices (P05-M03), with how many sessions and athletes each has. Devices bound to a
 * managed team's roster are grouped by the team's stable id (audit #110) and named by its current name (or, once
 * the team is deleted, by the name they recorded); other devices by the free-form label they sent.
 */
export async function listTeamLabels(pool: Pool, orgId: string, limit = 200): Promise<{ team: string; teamId: string | null; sessions: number; athletes: number }[]> {
  const { rows } = await pool.query<{ team_id: string | null; label: string; sessions: string; athletes: string }>(
    `SELECT d.team_id, COALESCE(max(tm.name), max(d.team)) AS label, count(DISTINCT d.session_id) AS sessions, count(DISTINCT d.athlete_id) AS athletes
     FROM session_device d JOIN session s ON s.id = d.session_id
     LEFT JOIN team tm ON tm.id = d.team_id AND tm.org_id = s.org_id
     WHERE (d.team IS NOT NULL OR d.team_id IS NOT NULL) AND s.org_id = $2
     GROUP BY d.team_id, CASE WHEN d.team_id IS NULL THEN d.team END
     ORDER BY label, d.team_id NULLS FIRST LIMIT $1`,
    [limit, orgId],
  );
  return rows.map((r) => ({ team: r.label, teamId: r.team_id, sessions: Number(r.sessions), athletes: Number(r.athletes) }));
}

/** A team filter: a managed team (by id), a free-form label of devices without one, or none. */
export type TeamFilter = { teamId: string } | { team: string } | null;
/** Whether a device belongs to the team filter (see listTeamLabels). */
export const deviceInTeam = (d: Pick<SessionDevice, "team" | "teamId">, f: TeamFilter) =>
  f === null || ("teamId" in f ? d.teamId === f.teamId : !d.teamId && d.team === f.team);

/** Sessions, newest first, that have at least one device (of the team, when given), plus total matching count. */
export async function sessionsWithTeam(
  pool: Pool,
  orgId: string,
  f: TeamFilter,
  limit: number,
): Promise<{ sessions: SessionSummary[]; total: number }> {
  const teamId = f && "teamId" in f ? f.teamId : null;
  const label = f && "team" in f ? f.team : null;
  const { rows } = await pool.query<SessionRow & { total_count: number }>(
    `SELECT s.*, se.name AS season_name, tm.id AS team_id, tm.name AS team_name,
            vf.name AS vf_name, vn.id AS vf_venue_id, vn.name AS vf_venue_name,
            count(*) OVER()::int AS total_count
     FROM session s LEFT JOIN season se ON se.id = s.season_id LEFT JOIN team tm ON tm.id = se.team_id
     LEFT JOIN field vf ON vf.id = s.field_id LEFT JOIN venue vn ON vn.id = vf.venue_id
     WHERE s.org_id = $3 AND EXISTS (SELECT 1 FROM session_device d WHERE d.session_id = s.id
       AND ($1::text IS NULL OR (d.team_id IS NULL AND d.team = $1)) AND ($4::text IS NULL OR d.team_id = $4))
     ORDER BY s.started_at DESC, s.id LIMIT $2`,
    [label, limit, orgId, teamId],
  );
  return { sessions: rows.map(toSession), total: rows[0]?.total_count ?? 0 };
}
