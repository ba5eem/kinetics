import { Readable } from "node:stream";
import type { Pool } from "pg";
import { LAB_SYNTHETIC_NOTICE, type SessionDevice, type SessionEvent, type SessionSummary } from "@kinetics/telemetry";
import type { RunRow } from "./lab/repo";

/**
 * P03-M04 — telemetry export (CSV or JSON), streamed in pages so a long session
 * never has to fit in memory. Every row carries its `synthetic` flag and its
 * provenance; values that were not measured stay empty (CSV) or null (JSON), never 0.
 */

export const EXPORT_FORMAT_ID = "kinetics.export/1";
const PAGE = 20_000;

interface Row {
  device_id: string;
  seq: string;
  device_time: Date;
  received_at: Date;
  lat: number | null;
  lon: number | null;
  x_m: number | null;
  y_m: number | null;
  position_input: string | null;
  position_source: string | null;
  h_acc_m: number | null;
  speed_mps: number | null;
  heading_deg: number | null;
  hr_bpm: number | null;
  hr_source: string | null;
  battery: number | null;
  synthetic: boolean;
  late: boolean;
}

/** Columns, with units in the names. */
export const CSV_COLUMNS = [
  "session_id", "synthetic", "device_id", "athlete_id", "athlete_label", "marker", "seq", "device_time_utc", "received_at_utc",
  "lat_deg", "lon_deg", "x_m", "y_m", "position_input", "position_source", "h_acc_m", "speed_mps", "heading_deg",
  "hr_bpm", "hr_source", "battery_fraction", "late", "team", "playing_position",
] as const;

async function* pages(pool: Pool, sessionId: string): AsyncGenerator<Row[]> {
  let after: { device: string; seq: string } | null = null;
  for (;;) {
    const res: { rows: Row[] } = await pool.query<Row>(
      `SELECT device_id, seq, device_time, received_at, lat, lon, x_m, y_m, position_input, source->>'position' AS position_source,
              h_acc_m, speed_mps, heading_deg, hr_bpm, source->>'hr' AS hr_source, battery, synthetic, late
       FROM telemetry_sample
       WHERE session_id = $1 AND ($2::text IS NULL OR (device_id, seq) > ($2, $3::bigint))
       ORDER BY device_id, seq LIMIT $4`,
      [sessionId, after?.device ?? null, after?.seq ?? null, PAGE],
    );
    const rows: Row[] = res.rows;
    if (rows.length === 0) return;
    yield rows;
    const last: Row = rows[rows.length - 1]!;
    after = { device: last.device_id, seq: last.seq };
    if (rows.length < PAGE) return;
  }
}

const csvCell = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  const s = v instanceof Date ? v.toISOString() : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function exportFilename(session: SessionSummary, format: "csv" | "json") {
  const kind = session.synthetic ? "SYNTHETIC" : "DEVELOPER-TEST";
  return `kinetics-${session.id}-${kind}.${format}`;
}

export function exportStream(
  pool: Pool,
  format: "csv" | "json",
  session: SessionSummary,
  devices: SessionDevice[],
  run: RunRow | null,
  events: SessionEvent[],
): Readable {
  const byId = new Map(devices.map((d) => [d.deviceId, d]));
  const notice = session.synthetic
    ? run
      ? LAB_SYNTHETIC_NOTICE
      : "SYNTHETIC DATA from the Kinetics simulator: simulated athletes and devices, not measurements of any person."
    : "DEVELOPER TEST · REAL LOCATION: an adult developer testing on themselves (no athlete data before P07).";
  async function* csv() {
    yield `${CSV_COLUMNS.join(",")}\n`;
    for await (const rows of pages(pool, session.id)) {
      let out = "";
      for (const r of rows) {
        const d = byId.get(r.device_id);
        out += [
          session.id, r.synthetic, r.device_id, d?.athleteId, d?.athleteLabel, d?.marker, r.seq, r.device_time, r.received_at,
          r.lat, r.lon, r.x_m, r.y_m, r.position_input, r.position_source, r.h_acc_m, r.speed_mps, r.heading_deg,
          r.hr_bpm, r.hr_bpm === null ? null : r.hr_source, r.battery, r.late, d?.team, d?.playingPosition,
        ].map(csvCell).join(",") + "\n";
      }
      yield out;
    }
  }
  async function* json() {
    const head = {
      format: EXPORT_FORMAT_ID,
      synthetic: session.synthetic,
      notice,
      exportedAt: new Date().toISOString(),
      units: { position: "WGS84 degrees and field metres", speed: "m/s", heading: "degrees", hr: "bpm", battery: "fraction 0–1", time: "UTC" },
      session,
      devices: devices.map(({ counters: _c, ...d }) => d),
      events,
      simulationLab: run
        ? { runId: run.id, name: run.name, spec: run.spec, team: run.team, simStart: run.sim_start.toISOString(), injections: run.injections, reproducedFrom: run.reproduced_from }
        : null,
    };
    const s = JSON.stringify(head, null, 2);
    yield `${s.slice(0, -2)},\n  "samples": [`;
    let first = true;
    for await (const rows of pages(pool, session.id)) {
      let out = "";
      for (const r of rows) {
        out += `${first ? "\n" : ",\n"}    ${JSON.stringify({
          deviceId: r.device_id, seq: Number(r.seq), t: r.device_time.toISOString(), receivedAt: r.received_at.toISOString(),
          lat: r.lat, lon: r.lon, x: r.x_m, y: r.y_m, positionInput: r.position_input, positionSource: r.position_source,
          hAcc: r.h_acc_m, speed: r.speed_mps, heading: r.heading_deg, hr: r.hr_bpm, hrSource: r.hr_bpm === null ? null : r.hr_source,
          battery: r.battery, synthetic: r.synthetic, late: r.late,
        })}`;
        first = false;
      }
      yield out;
    }
    yield "\n  ]\n}\n";
  }
  return Readable.from(format === "csv" ? csv() : json());
}
