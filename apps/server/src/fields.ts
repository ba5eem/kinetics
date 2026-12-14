import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import type { z } from "zod";
import {
  CORNERS,
  CalibrationError,
  DEFAULT_SIZE,
  SYNTHETIC_DEMO_FIELD,
  cornerXY,
  fieldToGeo,
  fitCalibration,
  NO_BEARING_MESSAGE,
  bearingDefined,
  calibrationProblem,
  fitQuality,
  isDrawable,
  referencePointsProblem,
  sizeProblem,
  type FieldCalibration,
  type FieldKind,
} from "@kinetics/field";
import {
  FIELD_LIMITS,
  calibrateFieldSchema,
  createFieldSchema,
  createVenueSchema,
  deleteFieldQuerySchema,
  deleteVenueQuerySchema,
  updateFieldSchema,
  updateVenueSchema,
  type FieldCalibrationRecord,
  type FieldChoice,
  type FieldReferencePoint,
  type PointSource,
  type Venue,
  type VenueField,
} from "@kinetics/telemetry";
import { coach, orgOf, viewer } from "./auth/access";
import { audit } from "./auth/repo";
import { tx } from "./db";

/**
 * Venues, fields and GPS-to-field calibration (P07-M03, D-043, docs/fields.md).
 *
 * Venues belong to one organization. Viewers read; coaches change. A synthetic venue is fictional and takes only
 * synthetic positions; a real venue never takes synthetic ones. Calibrations are audited with the method and fit
 * quality, never the coordinates (a school's field location is the school's information).
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

interface Ctx {
  pool: Pool;
  parse: <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply) => z.output<S> | undefined;
}

interface VenueRow { id: string; name: string; notes: string | null; synthetic: boolean; created_at: Date; updated_at: Date; revision: string }
interface FieldRow {
  id: string; venue_id: string; name: string; kind: FieldKind; length_m: number; width_m: number;
  calibration_method: "corners" | "manual" | null; origin_lat: number | null; origin_lon: number | null; bearing_deg: number | null;
  rms_m: number | null; max_residual_m: number | null; fit_scale: number | null; manual_source: PointSource | null; calibrated_at: Date | null;
  calibration_revision: number; session_count: string;
}
interface PointRow { field_id: string; corner: FieldReferencePoint["corner"]; lat: number; lon: number; source: PointSource; accuracy_m: number | null; residual_m: number }

type Db = Pool | PoolClient;

const FIELD_SELECT = `SELECT f.*, (SELECT count(*) FROM session s WHERE s.field_id = f.id) AS session_count FROM field f`;

/**
 * Whether a stored corner fit's measured positions define its bearing (#130). Fits saved before that was checked
 * are re-examined from their stored reference points; a fit that cannot be re-examined is not trusted.
 */
function storedBearingDefined(geometry: { length_m: number; width_m: number }, points: Pick<PointRow, "corner" | "lat" | "lon">[]): boolean {
  const g = { lengthM: geometry.length_m, widthM: geometry.width_m };
  try {
    return bearingDefined(fitCalibration(points.map((p) => ({ ...cornerXY(p.corner, g), lat: p.lat, lon: p.lon }))));
  } catch (e) {
    if (e instanceof CalibrationError) return false;
    throw e;
  }
}

/** Whether a stored calibration is inside the projection's domain for this field's size (#133). */
const inDomain = (geometry: { length_m: number; width_m: number }, cal: FieldCalibration) =>
  calibrationProblem(cal, { lengthM: geometry.length_m, widthM: geometry.width_m }) === null;

function toCalibration(r: FieldRow, points: PointRow[]): FieldCalibrationRecord | null {
  if (r.calibration_method === null || r.origin_lat === null || r.origin_lon === null || r.bearing_deg === null || !r.calibrated_at) return null;
  return {
    method: r.calibration_method,
    originLat: r.origin_lat,
    originLon: r.origin_lon,
    bearingDeg: r.bearing_deg,
    rmsM: r.rms_m,
    maxResidualM: r.max_residual_m,
    scale: r.fit_scale,
    quality: r.calibration_method === "manual" ? "unchecked"
      : !storedBearingDefined(r, points) ? "no_bearing"
      : r.max_residual_m === null ? "unchecked" : fitQuality({ rmsM: r.rms_m, maxResidualM: r.max_residual_m }),
    manualSource: r.manual_source,
    points: points.map((p) => ({ corner: p.corner, lat: p.lat, lon: p.lon, source: p.source, accuracyM: p.accuracy_m, residualM: p.residual_m })),
    calibratedAt: r.calibrated_at.toISOString(),
  };
}

function toField(r: FieldRow, points: PointRow[]): VenueField {
  const calibration = toCalibration(r, points);
  return {
    id: r.id, venueId: r.venue_id, name: r.name, kind: r.kind, lengthM: r.length_m, widthM: r.width_m,
    // A stored fit whose bearing is undefined (saved before that was refused), or outside the projection's domain
    // (saved before #133), is never usable.
    usableForSessions: calibration !== null && calibration.quality !== "no_bearing" && inDomain(r, calibration) && isDrawable(r.kind),
    calibration, calibrationRevision: r.calibration_revision, sessionCount: Number(r.session_count),
  };
}

async function fieldsOf(db: Db, where: string, args: unknown[]): Promise<VenueField[]> {
  const f = await db.query<FieldRow>(`${FIELD_SELECT} WHERE ${where} ORDER BY f.name, f.id`, args);
  if (!f.rows.length) return [];
  const p = await db.query<PointRow>("SELECT * FROM field_reference_point WHERE field_id = ANY($1) ORDER BY corner", [f.rows.map((r) => r.id)]);
  return f.rows.map((r) => toField(r, p.rows.filter((x) => x.field_id === r.id)));
}

/** Audit #132: a venue's revision, a digest of its fields and their calibration revisions (what deleting it removes). */
const VENUE_REVISION = `substr(md5(concat_ws('|', v.name,
  (SELECT string_agg(f.id || ':' || f.calibration_revision || ':' || f.name, ',' ORDER BY f.id) FROM field f WHERE f.venue_id = v.id))), 1, 16)`;

export async function getVenue(db: Db, id: string): Promise<Venue | null> {
  const r = await db.query<VenueRow>(`SELECT v.*, ${VENUE_REVISION} AS revision FROM venue v WHERE v.id = $1`, [id]);
  const v = r.rows[0];
  if (!v) return null;
  return {
    id: v.id, name: v.name, notes: v.notes, synthetic: v.synthetic, fields: await fieldsOf(db, "f.venue_id = $1", [id]),
    createdAt: v.created_at.toISOString(), updatedAt: v.updated_at.toISOString(), revision: v.revision,
  };
}

/**
 * The calibration a session starting on this field records, or why it cannot (P07-M03). The field must be this
 * organization's, calibrated and drawable; a real session cannot start on a fictional (synthetic) venue.
 */
export async function fieldForSession(
  db: Db, fieldId: string, orgId: string, synthetic: boolean,
): Promise<{ field: FieldCalibration } | { status: number; error: string }> {
  const r = await db.query<{
    org_id: string; synthetic: boolean; kind: FieldKind; origin_lat: number | null; origin_lon: number | null; bearing_deg: number | null;
    calibration_method: "corners" | "manual" | null; length_m: number; width_m: number;
  }>(
    "SELECT v.org_id, v.synthetic, f.kind, f.origin_lat, f.origin_lon, f.bearing_deg, f.calibration_method, f.length_m, f.width_m FROM field f JOIN venue v ON v.id = f.venue_id WHERE f.id = $1",
    [fieldId],
  );
  const f = r.rows[0];
  if (!f || f.org_id !== orgId) return { status: 404, error: "field_not_found" };
  if (!isDrawable(f.kind)) return { status: 422, error: "field_kind_not_supported" };
  if (f.origin_lat === null || f.origin_lon === null || f.bearing_deg === null) return { status: 422, error: "field_not_calibrated" };
  // Saved before the projection's domain was checked (#133): not a usable calibration.
  if (!inDomain(f, { originLat: f.origin_lat, originLon: f.origin_lon, bearingDeg: f.bearing_deg })) return { status: 422, error: "field_not_calibrated" };
  // A corner fit whose measured positions could not determine the bearing is not a calibration.
  if (f.calibration_method === "corners") {
    const pts = await db.query<PointRow>("SELECT * FROM field_reference_point WHERE field_id = $1", [fieldId]);
    if (!storedBearingDefined(f, pts.rows)) return { status: 422, error: "field_not_calibrated" };
  }
  if (f.synthetic && !synthetic) return { status: 422, error: "synthetic_mismatch" };
  return { field: { originLat: f.origin_lat, originLon: f.origin_lon, bearingDeg: f.bearing_deg } };
}

export function registerFieldRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, parse } = ctx;
  const venue = (access: "viewer" | "coach") => ({ config: { access, owner: { kind: "venue" as const, param: "id", error: "venue_not_found" } } });
  const field = (access: "viewer" | "coach") => ({ config: { access, owner: { kind: "field" as const, param: "id", error: "field_not_found" } } });
  const param = (req: FastifyRequest, reply: FastifyReply): string | undefined => {
    const v = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(v)) {
      void reply.code(400).send({ error: "invalid_id" });
      return undefined;
    }
    return v;
  };
  // Every change commits together with its audit event (audit #87): callers pass their transaction's client.
  const log = (db: Db, req: FastifyRequest, action: string, targetType: string, targetId: string, detail?: Record<string, unknown>) =>
    audit(db, { orgId: orgOf(req), actor: req.principal, action, outcome: "ok", targetType, targetId, detail });
  const taken = (e: unknown) => (e as { code?: string }).code === "23505";

  // ---- Venues ----

  app.get("/v1/venues", viewer, async (req) => {
    const r = await pool.query<{ id: string }>("SELECT id FROM venue WHERE org_id = $1 ORDER BY name, id", [orgOf(req)]);
    const venues: Venue[] = [];
    for (const { id } of r.rows) venues.push((await getVenue(pool, id))!);
    return { venues };
  });

  // Calibrated fields that sessions can start on, for pickers.
  app.get("/v1/fields", viewer, async (req) => {
    const r = await pool.query<{
      id: string; name: string; venue_id: string; venue_name: string; synthetic: boolean; calibration_method: string; length_m: number; width_m: number;
      origin_lat: number; origin_lon: number; bearing_deg: number;
    }>(
      `SELECT f.id, f.name, v.id AS venue_id, v.name AS venue_name, v.synthetic, f.calibration_method, f.length_m, f.width_m,
         f.origin_lat, f.origin_lon, f.bearing_deg FROM field f JOIN venue v ON v.id = f.venue_id
       WHERE v.org_id = $1 AND f.calibration_method IS NOT NULL AND f.kind = 'american_football' ORDER BY v.name, f.name, f.id`,
      [orgOf(req)],
    );
    const corners = r.rows.filter((x) => x.calibration_method === "corners").map((x) => x.id);
    const pts = corners.length ? (await pool.query<PointRow>("SELECT * FROM field_reference_point WHERE field_id = ANY($1)", [corners])).rows : [];
    // A corner fit whose measured positions cannot determine the bearing (saved before #130) is not offered.
    const rows = r.rows.filter((x) => (x.calibration_method !== "corners" || storedBearingDefined(x, pts.filter((p) => p.field_id === x.id)))
      // Nor one outside the projection's domain (saved before #133).
      && inDomain(x, { originLat: x.origin_lat, originLon: x.origin_lon, bearingDeg: x.bearing_deg }));
    const fields: FieldChoice[] = rows.map((x) => ({ id: x.id, name: x.name, venueId: x.venue_id, venueName: x.venue_name, synthetic: x.synthetic }));
    return { fields };
  });

  app.post("/v1/venues", coach, async (req, reply) => {
    const body = parse(createVenueSchema, req.body, reply);
    if (!body) return;
    const n = await pool.query<{ n: string }>("SELECT count(*) AS n FROM venue WHERE org_id = $1", [orgOf(req)]);
    if (Number(n.rows[0]!.n) >= FIELD_LIMITS.venues) return reply.code(409).send({ error: "too_many_venues" });
    const id = newId("ven");
    try {
      await tx(pool, async (c) => {
        await c.query("INSERT INTO venue (id, org_id, name, notes, synthetic) VALUES ($1, $2, $3, $4, $5)", [id, orgOf(req), body.name, body.notes, body.synthetic]);
        await log(c, req, "venue.create", "venue", id, { synthetic: body.synthetic });
      });
    } catch (e) {
      if (taken(e)) return reply.code(409).send({ error: "venue_name_taken" });
      throw e;
    }
    return reply.code(201).send(await getVenue(pool, id));
  });

  // Audit #147: creates a complete synthetic demo venue + calibrated Main field in one transaction, allocating the
  // first free name against organization capacity (works past 20 collisions, safe under concurrent clicks, atomic on failure).
  app.post("/v1/venues/demo", coach, async (req, reply) => {
    const org = orgOf(req);
    const size = DEFAULT_SIZE.american_football;
    const rawPoints = CORNERS.map((corner) => ({
      corner,
      ...fieldToGeo(cornerXY(corner, size), SYNTHETIC_DEMO_FIELD),
      source: "synthetic" as const,
      accuracyM: null as number | null,
    }));
    const fit = fitCalibration(rawPoints.map((p) => ({ ...cornerXY(p.corner, size), lat: p.lat, lon: p.lon })));
    const quality = fitQuality(fit);

    const venueId = await tx(pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`demo_venue:${org}`]);
      const existing = await c.query<{ name: string }>("SELECT name FROM venue WHERE org_id = $1", [org]);
      if (existing.rows.length >= FIELD_LIMITS.venues) return null;
      const used = new Set(existing.rows.map((r) => r.name.toLowerCase()));
      let name = "Demo venue (synthetic)";
      for (let n = 1; ; n++) {
        const candidate = n === 1 ? "Demo venue (synthetic)" : `Demo venue ${n} (synthetic)`;
        if (!used.has(candidate.toLowerCase())) {
          name = candidate;
          break;
        }
      }
      const vid = newId("ven");
      const fid = newId("fld");
      const nowIso = new Date().toISOString();
      await c.query(
        "INSERT INTO venue (id, org_id, name, notes, synthetic) VALUES ($1, $2, $3, $4, true)",
        [vid, org, name, "Fictional location for demonstrations"],
      );
      await log(c, req, "venue.create", "venue", vid, { synthetic: true });
      await c.query(
        `INSERT INTO field (
           id, venue_id, name, kind, length_m, width_m,
           calibration_method, origin_lat, origin_lon, bearing_deg,
           rms_m, max_residual_m, fit_scale, manual_source, calibrated_at, calibration_revision
         ) VALUES ($1, $2, 'Main field', 'american_football', $3, $4, 'corners', $5, $6, $7, $8, $9, $10, NULL, $11, 1)`,
        [
          fid, vid, size.lengthM, size.widthM,
          fit.calibration.originLat, fit.calibration.originLon, fit.calibration.bearingDeg,
          fit.rmsM, fit.maxResidualM, fit.scale, nowIso,
        ],
      );
      for (let i = 0; i < rawPoints.length; i++) {
        const p = rawPoints[i]!;
        await c.query(
          "INSERT INTO field_reference_point (field_id, corner, lat, lon, source, accuracy_m, residual_m) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [fid, p.corner, p.lat, p.lon, p.source, p.accuracyM, fit.residualsM[i]!],
        );
      }
      await log(c, req, "field.create", "field", fid, { venue: vid, kind: "american_football" });
      await log(c, req, "field.calibrate", "field", fid, { method: "corners", points: rawPoints.length, quality });
      return vid;
    });
    if (!venueId) return reply.code(409).send({ error: "too_many_venues" });
    return reply.code(201).send(await getVenue(pool, venueId));
  });

  app.get("/v1/venues/:id", venue("viewer"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const v = await getVenue(pool, id);
    if (!v) return reply.code(404).send({ error: "venue_not_found" });
    return v;
  });

  app.put("/v1/venues/:id", venue("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(updateVenueSchema, req.body, reply);
    if (!body) return;
    try {
      const found = await tx(pool, async (c) => {
        const r = await c.query("UPDATE venue SET name = $2, notes = $3, updated_at = now() WHERE id = $1", [id, body.name, body.notes]);
        if (r.rowCount) await log(c, req, "venue.update", "venue", id);
        return !!r.rowCount;
      });
      if (!found) return reply.code(404).send({ error: "venue_not_found" });
    } catch (e) {
      if (taken(e)) return reply.code(409).send({ error: "venue_name_taken" });
      throw e;
    }
    return getVenue(pool, id);
  });

  // Deletes the venue and its fields. Sessions keep the calibration they copied; they no longer name the field.
  // Audit #132: only the venue the coach reviewed (its revision): a field added, renamed or recalibrated since
  // keeps everything, and the answer (409 venue_changed) carries the venue as it is now.
  app.delete("/v1/venues/:id", venue("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const q = parse(deleteVenueQuerySchema, req.query, reply);
    if (!q) return;
    const out = await tx(pool, async (c) => {
      // The venue row lock holds off new fields; the field locks hold off calibrations, until the check and deletion are done.
      if (!(await c.query("SELECT 1 FROM venue WHERE id = $1 FOR UPDATE", [id])).rowCount) return "not_found" as const;
      await c.query("SELECT 1 FROM field WHERE venue_id = $1 FOR UPDATE", [id]);
      const now = (await getVenue(c, id))!;
      if (now.revision !== q.revision) return now;
      await c.query("DELETE FROM venue WHERE id = $1", [id]);
      await log(c, req, "venue.delete", "venue", id, { fields: now.fields.length });
      return "deleted" as const;
    });
    if (out === "not_found") return reply.code(404).send({ error: "venue_not_found" });
    if (out !== "deleted") return reply.code(409).send({ error: "venue_changed", current: out });
    return reply.code(204).send();
  });

  // ---- Fields ----

  app.post("/v1/venues/:id/fields", venue("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(createFieldSchema, req.body, reply);
    if (!body) return;
    const size = body.kind === "american_football"
      ? DEFAULT_SIZE.american_football
      : { lengthM: body.lengthM ?? DEFAULT_SIZE[body.kind].lengthM, widthM: body.widthM ?? DEFAULT_SIZE[body.kind].widthM };
    const problem = sizeProblem(body.kind, size.lengthM, size.widthM);
    if (problem) return reply.code(400).send({ error: "invalid_body", issues: [{ path: ["lengthM"], message: problem }] });
    const n = await pool.query<{ n: string }>("SELECT count(*) AS n FROM field WHERE venue_id = $1", [id]);
    if (Number(n.rows[0]!.n) >= FIELD_LIMITS.fieldsPerVenue) return reply.code(409).send({ error: "too_many_fields" });
    const fid = newId("fld");
    try {
      await tx(pool, async (c) => {
        await c.query("INSERT INTO field (id, venue_id, name, kind, length_m, width_m) VALUES ($1, $2, $3, $4, $5, $6)", [
          fid, id, body.name, body.kind, size.lengthM, size.widthM,
        ]);
        await log(c, req, "field.create", "field", fid, { venue: id, kind: body.kind });
      });
    } catch (e) {
      if (taken(e)) return reply.code(409).send({ error: "field_name_taken" });
      throw e;
    }
    return reply.code(201).send((await fieldsOf(pool, "f.id = $1", [fid]))[0]);
  });

  app.get("/v1/fields/:id", field("viewer"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const f = (await fieldsOf(pool, "f.id = $1", [id]))[0];
    if (!f) return reply.code(404).send({ error: "field_not_found" });
    return f;
  });

  app.put("/v1/fields/:id", field("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(updateFieldSchema, req.body, reply);
    if (!body) return;
    try {
      const found = await tx(pool, async (c) => {
        const r = await c.query("UPDATE field SET name = $2, updated_at = now() WHERE id = $1", [id, body.name]);
        if (r.rowCount) await log(c, req, "field.update", "field", id);
        return !!r.rowCount;
      });
      if (!found) return reply.code(404).send({ error: "field_not_found" });
    } catch (e) {
      if (taken(e)) return reply.code(409).send({ error: "field_name_taken" });
      throw e;
    }
    return (await fieldsOf(pool, "f.id = $1", [id]))[0];
  });

  // Audit #132: deletes the field at the calibration revision the coach saw; a newer calibration is kept (409).
  app.delete("/v1/fields/:id", field("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const q = parse(deleteFieldQuerySchema, req.query, reply);
    if (!q) return;
    const out = await tx(pool, async (c) => {
      const r = await c.query("DELETE FROM field WHERE id = $1 AND calibration_revision = $2", [id, q.revision]);
      if (r.rowCount) {
        await log(c, req, "field.delete", "field", id);
        return "deleted" as const;
      }
      return (await fieldsOf(c, "f.id = $1", [id]))[0] ?? ("not_found" as const);
    });
    if (out === "not_found") return reply.code(404).send({ error: "field_not_found" });
    if (out !== "deleted") return reply.code(409).send({ error: "calibration_changed", current: out });
    return reply.code(204).send();
  });

  // Calibrates the field from measured corners (least-squares fit) or from an origin and bearing entered directly.
  // dryRun returns the fit without saving it. Recalibrating never changes sessions already started on the field.
  app.put("/v1/fields/:id/calibration", field("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(calibrateFieldSchema, req.body, reply);
    if (!body) return;
    const row = await pool.query<{ length_m: number; width_m: number; synthetic: boolean }>(
      "SELECT f.length_m, f.width_m, v.synthetic FROM field f JOIN venue v ON v.id = f.venue_id WHERE f.id = $1",
      [id],
    );
    const f = row.rows[0];
    if (!f) return reply.code(404).send({ error: "field_not_found" });
    const sources = body.method === "corners" ? body.points.map((p) => p.source) : [body.source];
    // A fictional venue takes only synthetic positions; a real venue never takes them.
    if (sources.some((s) => (s === "synthetic") !== f.synthetic)) return reply.code(422).send({ error: "synthetic_mismatch" });

    const nowIso = new Date().toISOString();
    const geometry = { lengthM: f.length_m, widthM: f.width_m };
    // The projection's domain (#133), checked the same way for a preview and a save, before anything is written.
    const outside = (message: string) => reply.code(422).send({ error: "outside_projection_domain", message });
    let record: FieldCalibrationRecord;
    if (body.method === "corners") {
      const pointsProblem = referencePointsProblem(body.points);
      if (pointsProblem) return outside(pointsProblem);
      let fit;
      try {
        fit = fitCalibration(body.points.map((p) => ({ ...cornerXY(p.corner, geometry), lat: p.lat, lon: p.lon })));
      } catch (e) {
        if (e instanceof CalibrationError) return reply.code(422).send({ error: "calibration_failed", message: e.message });
        throw e;
      }
      record = {
        method: "corners", ...fit.calibration, rmsM: fit.rmsM, maxResidualM: fit.maxResidualM, scale: fit.scale,
        quality: fitQuality(fit), manualSource: null, calibratedAt: nowIso,
        points: body.points.map((p, i) => ({ corner: p.corner, lat: p.lat, lon: p.lon, source: p.source, accuracyM: p.accuracyM, residualM: fit.residualsM[i]! })),
      };
    } else {
      record = {
        method: "manual", originLat: body.originLat, originLon: body.originLon, bearingDeg: body.bearingDeg, rmsM: null, maxResidualM: null, scale: null,
        quality: "unchecked", manualSource: body.source, points: [], calibratedAt: nowIso,
      };
    }
    const domain = calibrationProblem(record, geometry);
    if (domain) return outside(domain);
    if (body.dryRun) return { saved: false, calibration: record };
    // The preview above keeps its diagnostics; a fit that cannot determine the bearing is never saved.
    if (record.quality === "no_bearing") return reply.code(422).send({ error: "calibration_failed", message: NO_BEARING_MESSAGE });
    // Audit #131: saving names the calibration revision the coach started from (0 = not calibrated yet). The
    // check and the update happen under the field's row lock: a newer calibration (another client's survey, or a
    // first calibration made meanwhile) is never replaced silently: 409 calibration_changed with the field as it is.
    if (body.expectedRevision === undefined) {
      return reply.code(400).send({ error: "invalid_body", issues: [{ path: ["expectedRevision"], message: "required to save a calibration" }] });
    }
    const expected = body.expectedRevision;

    const saved = await tx(pool, async (c) => {
      const cur = await c.query<{ calibration_revision: number }>("SELECT calibration_revision FROM field WHERE id = $1 FOR UPDATE", [id]);
      if (!cur.rows[0]) return "not_found" as const;
      if (cur.rows[0].calibration_revision !== expected) return (await fieldsOf(c, "f.id = $1", [id]))[0]!;
      await c.query(
        `UPDATE field SET calibration_method = $2, origin_lat = $3, origin_lon = $4, bearing_deg = $5, rms_m = $6, max_residual_m = $7,
           fit_scale = $8, manual_source = $9, calibrated_at = $10, calibration_revision = calibration_revision + 1, updated_at = now() WHERE id = $1`,
        [id, record.method, record.originLat, record.originLon, record.bearingDeg, record.rmsM, record.maxResidualM, record.scale, record.manualSource, record.calibratedAt],
      );
      await c.query("DELETE FROM field_reference_point WHERE field_id = $1", [id]);
      for (const p of record.points) {
        await c.query(
          "INSERT INTO field_reference_point (field_id, corner, lat, lon, source, accuracy_m, residual_m) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [id, p.corner, p.lat, p.lon, p.source, p.accuracyM, p.residualM],
        );
      }
      // Method, point count and quality only: never the coordinates.
      await log(c, req, "field.calibrate", "field", id, { method: record.method, points: record.points.length, quality: record.quality });
      return "saved" as const;
    });
    if (saved === "not_found") return reply.code(404).send({ error: "field_not_found" });
    if (saved !== "saved") return reply.code(409).send({ error: "calibration_changed", current: saved });
    return { saved: true, calibration: record, field: (await fieldsOf(pool, "f.id = $1", [id]))[0] };
  });
}
