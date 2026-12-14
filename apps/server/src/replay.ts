import { ownedSession } from "./auth/access";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { ReplayColumns, ReplayResponse } from "@kinetics/telemetry";
import * as repo from "./repo";

/*
 * P06-M01: stored telemetry for the advanced replay, as columns (D-037, docs/telemetry-schema.md §6f).
 *
 * The replay needs every stored sample of a session, but only the fields it draws. The sample-object
 * form of /trajectory measured about 330 bytes per sample (27 MB for 28 athletes × 10 Hz × 5 min;
 * a 12-minute session went over its 200,000-row limit). Columns with rounded values and device time
 * as millisecond offsets are about a seventh of that, and gzip (Node's own zlib, no dependency) takes
 * it down further when the browser accepts it. Nothing is interpolated, averaged or thinned.
 */

export const REPLAY_VERSION = "p06-m01";
/** Most samples in one replay response: 28 athletes at 10 Hz for about an hour. */
export const MAX_REPLAY_ROWS = 1_000_000;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const gzip = promisify(gzipCb);

interface Row {
  device_id: string;
  seq: string;
  ms: string;
  x_m: number | null;
  y_m: number | null;
  h_acc_m: number | null;
  speed_mps: number | null;
  heading_deg: number | null;
  hr_bpm: number | null;
  hr_source: string | null;
  battery: number | null;
  synthetic: boolean;
}

const r2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

/** Builds the columnar response from rows in device-time order. Exported for tests. */
export function toColumns(rows: Row[], deviceOrder: string[]): { t0: number | null; devices: ReplayColumns[]; hrSources: string[] } {
  const t0 = rows.length ? Number(rows[0]!.ms) : null;
  const sources: string[] = [];
  const srcIdx = new Map<string, number>();
  const byDevice = new Map<string, ReplayColumns>();
  const col = (id: string): ReplayColumns => {
    let c = byDevice.get(id);
    if (!c) {
      c = { deviceId: id, dt: [], seq: [], x: [], y: [], hAcc: [], speed: [], heading: [], hr: [], hrSrc: [], battery: [], synthetic: false };
      byDevice.set(id, c);
    }
    return c;
  };
  for (const id of deviceOrder) col(id);
  for (const r of rows) {
    const c = col(r.device_id);
    c.dt.push(Number(r.ms) - t0!);
    c.seq.push(Number(r.seq));
    c.x.push(r2(r.x_m));
    c.y.push(r2(r.y_m));
    c.hAcc.push(r2(r.h_acc_m));
    c.speed.push(r2(r.speed_mps));
    c.heading.push(r1(r.heading_deg));
    c.hr.push(r1(r.hr_bpm));
    let si: number | null = null;
    if (r.hr_bpm !== null && r.hr_source !== null) {
      si = srcIdx.get(r.hr_source) ?? null;
      if (si === null) {
        si = sources.length;
        sources.push(r.hr_source);
        srcIdx.set(r.hr_source, si);
      }
    }
    c.hrSrc.push(si);
    c.battery.push(r2(r.battery));
    if (r.synthetic) c.synthetic = true;
  }
  return { t0, devices: [...byDevice.values()], hrSources: sources };
}

/**
 * Whether the client accepts gzip according to RFC 9110 §12.5.3.
 * Matches `gzip` / `x-gzip` case-insensitively and honors explicit `q=0` exclusions.
 */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(",") : (header ?? "");
  if (!raw.trim()) return false;
  let gzipQ: number | null = null;
  for (const part of raw.split(",")) {
    const pieces = part.split(";").map((s) => s.trim()).filter(Boolean);
    if (!pieces.length) continue;
    const coding = pieces[0]!.toLowerCase();
    if (coding !== "gzip" && coding !== "x-gzip") continue;
    let q = 1;
    for (const param of pieces.slice(1)) {
      const m = /^q\s*=\s*(.+)$/i.exec(param);
      if (m) {
        const parsed = Number(m[1]!.trim());
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) q = parsed;
      }
    }
    if (q === 0) return false;
    gzipQ = gzipQ === null ? q : Math.max(gzipQ, q);
  }
  return gzipQ !== null && gzipQ > 0;
}

/** Sends a JSON body, gzipped when the client accepts it and it is worth it (Node's zlib; no dependency). */
export async function sendJson(req: FastifyRequest, reply: FastifyReply, res: unknown) {
  const body = JSON.stringify(res);
  void reply.header("content-type", "application/json; charset=utf-8").header("vary", "accept-encoding");
  if (acceptsGzip(req.headers["accept-encoding"]) && body.length > 1024) {
    return reply.header("content-encoding", "gzip").send(await gzip(body, { level: 6 }));
  }
  return reply.send(body);
}

export function registerReplayRoutes(app: FastifyInstance, deps: { pool: Pool }) {
  const { pool } = deps;
  app.get("/v1/sessions/:id/replay", ownedSession("viewer"), async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(id)) return reply.code(400).send({ error: "invalid_session_id" });
    const session = await repo.getSession(pool, id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });
    const [devices, { rows }] = await Promise.all([
      repo.listDevices(pool, id),
      // Time-ordered, so a truncated response is a complete prefix of the session for every device.
      pool.query<Row>(
        `SELECT device_id, seq, floor(extract(epoch FROM device_time) * 1000)::bigint AS ms, x_m, y_m, h_acc_m, speed_mps,
                heading_deg, hr_bpm, source->>'hr' AS hr_source, battery, synthetic
         FROM telemetry_sample WHERE session_id = $1
         ORDER BY device_time, seq, device_id LIMIT $2`,
        [id, MAX_REPLAY_ROWS + 1],
      ),
    ]);
    const truncated = rows.length > MAX_REPLAY_ROWS;
    if (truncated) rows.length = MAX_REPLAY_ROWS;
    const { t0, devices: cols, hrSources } = toColumns(rows, devices.map((d) => d.deviceId));
    const res: ReplayResponse = {
      version: REPLAY_VERSION,
      sessionId: id,
      t0: t0 === null ? null : new Date(t0).toISOString(),
      devices: cols,
      hrSources,
      rows: rows.length,
      limit: MAX_REPLAY_ROWS,
      truncated,
    };
    return sendJson(req, reply, res);
  });
}
