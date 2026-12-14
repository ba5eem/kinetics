import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { CORNERS, SYNTHETIC_DEMO_FIELD, cornerXY, fieldToGeo, geoToField, type FieldCalibration } from "@kinetics/field";
import type { Venue, VenueField } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/** P07-M03: venues, fields, calibration from corners or by hand, sessions on a venue's field. */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";

let pool: pg.Pool;
let app: FastifyInstance;
let org: TestOrg;
let other: TestOrg;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
  org = await makeOrg(pool, "Riverside");
  other = await makeOrg(pool, "Hillcrest");
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown) =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });

const FOOTBALL = { lengthM: 109.728, widthM: 48.768 };
const cornersOf = (cal: FieldCalibration, source: string, size = FOOTBALL) =>
  CORNERS.map((corner) => ({ corner, ...fieldToGeo(cornerXY(corner, size), cal), source, accuracyM: null }));
/** A made-up location standing in for a real school field in these tests. */
const OTHER_PLACE: FieldCalibration = { originLat: 21.3, originLon: -157.85, bearingDeg: 333 };

let demoVenue: Venue;
let demoField: VenueField;
let realField: VenueField;

describe("venues", () => {
  it("creates venues per organization with unique names; viewers read only", async () => {
    const v = await call("POST", "/v1/venues", org.coach, { name: " Demo Stadium ", synthetic: true });
    expect(v.statusCode).toBe(201);
    demoVenue = v.json();
    expect(demoVenue).toMatchObject({ name: "Demo Stadium", synthetic: true, notes: null, fields: [] });
    expect((await call("POST", "/v1/venues", org.coach, { name: "Demo Stadium", synthetic: true })).json().error).toBe("venue_name_taken");
    expect((await call("POST", "/v1/venues", other.coach, { name: "Demo Stadium", synthetic: true })).statusCode).toBe(201);
    expect((await call("POST", "/v1/venues", org.viewer, { name: "X", synthetic: true })).statusCode).toBe(403);
    const u = await call("PUT", `/v1/venues/${demoVenue.id}`, org.coach, { name: "Demo Stadium", notes: "Fictional, for demonstrations" });
    expect(u.json().notes).toBe("Fictional, for demonstrations");
    expect((await call("GET", "/v1/venues", org.viewer)).json().venues.map((x: Venue) => x.name)).toEqual(["Demo Stadium"]);
  });
});

describe("fields", () => {
  it("adds fields: American football is always 120 × 53⅓ yd; soccer follows IFAB Law 1; custom is any rectangle", async () => {
    const f = await call("POST", `/v1/venues/${demoVenue.id}/fields`, org.coach, { name: "Main field", kind: "american_football", lengthM: 50 });
    expect(f.statusCode).toBe(201);
    demoField = f.json();
    expect(demoField).toMatchObject({ kind: "american_football", calibration: null, usableForSessions: false, sessionCount: 0 });
    expect(demoField.lengthM).toBeCloseTo(109.728, 6);
    expect(demoField.widthM).toBeCloseTo(48.768, 6);

    const s = await call("POST", `/v1/venues/${demoVenue.id}/fields`, org.coach, { name: "Pitch", kind: "soccer" });
    expect(s.json()).toMatchObject({ kind: "soccer", lengthM: 105, widthM: 68 });
    const bad = await call("POST", `/v1/venues/${demoVenue.id}/fields`, org.coach, { name: "Tiny pitch", kind: "soccer", lengthM: 60, widthM: 40 });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().issues[0].message).toMatch(/length must be 90–120 m/);
    const c = await call("POST", `/v1/venues/${demoVenue.id}/fields`, org.coach, { name: "Drill grid", kind: "custom", lengthM: 30, widthM: 40 });
    expect(c.json()).toMatchObject({ kind: "custom", lengthM: 30, widthM: 40 });
    expect((await call("POST", `/v1/venues/${demoVenue.id}/fields`, org.coach, { name: "Pitch", kind: "custom" })).json().error).toBe("field_name_taken");
    expect((await call("PUT", `/v1/fields/${c.json().id}`, org.coach, { name: "Drill grid 1" })).json().name).toBe("Drill grid 1");
  });
});

describe("calibration", () => {
  it("fits four measured corners and recovers the field within centimetres", async () => {
    const points = cornersOf(SYNTHETIC_DEMO_FIELD, "synthetic");
    const dry = await call("PUT", `/v1/fields/${demoField.id}/calibration`, org.coach, { method: "corners", points, dryRun: true });
    expect(dry.statusCode).toBe(200);
    expect(dry.json().saved).toBe(false);
    expect((await call("GET", `/v1/fields/${demoField.id}`, org.viewer)).json().calibration).toBeNull();

    const r = await call("PUT", `/v1/fields/${demoField.id}/calibration`, org.coach, { method: "corners", points });
    expect(r.statusCode).toBe(200);
    const cal = r.json().calibration;
    expect(cal).toMatchObject({ method: "corners", quality: "consistent", manualSource: null });
    expect(cal.bearingDeg).toBeCloseTo(75, 3);
    expect(Math.hypot(...Object.values(geoToField({ lat: cal.originLat, lon: cal.originLon }, SYNTHETIC_DEMO_FIELD)))).toBeLessThan(0.01);
    expect(cal.maxResidualM).toBeLessThan(0.01);
    expect(cal.points).toHaveLength(4);
    expect(r.json().field.usableForSessions).toBe(true);
  });

  it("flags swapped corners and refuses unusable input", async () => {
    const points = cornersOf(SYNTHETIC_DEMO_FIELD, "synthetic");
    const swapped = points.map((p) => ({ ...p, corner: ({ A: "A", B: "D", C: "C", D: "B" } as const)[p.corner] }));
    const r = await call("PUT", `/v1/fields/${demoField.id}/calibration`, org.coach, { method: "corners", points: swapped, dryRun: true });
    expect(r.json().calibration.quality).toBe("check_points");
    expect(r.json().calibration.maxResidualM).toBeGreaterThan(20);
    // One point, a repeated corner, points too close together.
    expect((await call("PUT", `/v1/fields/${demoField.id}/calibration`, org.coach, { method: "corners", points: points.slice(0, 1) })).statusCode).toBe(400);
    expect((await call("PUT", `/v1/fields/${demoField.id}/calibration`, org.coach, { method: "corners", points: [points[0], points[0]] })).statusCode).toBe(400);
    // Corner B measured where A is: the fit cannot be checked, and the scale shows the measured span is nothing like the field.
    const same = await call("PUT", `/v1/fields/${demoField.id}/calibration`, org.coach, { method: "corners", points: [points[0], { ...points[0], corner: "B" }], dryRun: true });
    expect(same.json().calibration.scale).toBeLessThan(0.01);
  });

  it("keeps synthetic and real positions apart", async () => {
    const r = await call("PUT", `/v1/fields/${demoField.id}/calibration`, org.coach, { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, "walked") });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("synthetic_mismatch");
  });

  it("accepts an origin and bearing entered by hand for a real venue, and two walked corners", async () => {
    const v = (await call("POST", "/v1/venues", org.coach, { name: "Practice fields", synthetic: false })).json() as Venue;
    realField = (await call("POST", `/v1/venues/${v.id}/fields`, org.coach, { name: "North field", kind: "american_football" })).json();
    const m = await call("PUT", `/v1/fields/${realField.id}/calibration`, org.coach, { method: "manual", originLat: 21.3, originLon: -157.85, bearingDeg: 333, source: "map" });
    expect(m.json().calibration).toMatchObject({ method: "manual", manualSource: "map", quality: "unchecked", rmsM: null, points: [] });
    expect((await call("PUT", `/v1/fields/${realField.id}/calibration`, org.coach, { method: "manual", originLat: 21.3, originLon: -157.85, bearingDeg: 360, source: "map" })).statusCode).toBe(400);
    const two = cornersOf(OTHER_PLACE, "walked").slice(0, 2).map((p) => ({ ...p, accuracyM: 4.5 }));
    const t = await call("PUT", `/v1/fields/${realField.id}/calibration`, org.coach, { method: "corners", points: two });
    expect(t.json().calibration).toMatchObject({ method: "corners", quality: "unchecked", rmsM: null });
    expect(t.json().calibration.points[0].accuracyM).toBe(4.5);
    expect(t.json().calibration.bearingDeg).toBeCloseTo(333, 3);
  });

  it("audits calibrations without coordinates", async () => {
    const rows = (await pool.query<{ detail: Record<string, unknown> }>("SELECT detail FROM audit_event WHERE org_id = $1 AND action = 'field.calibrate' ORDER BY id", [org.orgId])).rows;
    expect(rows.map((r) => r.detail)).toEqual([
      { method: "corners", points: 4, quality: "consistent" },
      { method: "manual", points: 0, quality: "unchecked" },
      { method: "corners", points: 2, quality: "unchecked" },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/39\.1|21\.3/);
  });
});

describe("sessions on a venue's field", () => {
  it("lists calibrated American football fields for pickers", async () => {
    const r = (await call("GET", "/v1/fields", org.viewer)).json();
    expect(r.fields.map((f: { name: string; venueName: string }) => `${f.venueName} / ${f.name}`)).toEqual(["Demo Stadium / Main field", "Practice fields / North field"]);
  });

  it("copies the field's calibration into the session, and recalibrating later does not move it", async () => {
    const s = await call("POST", "/v1/sessions", org.coach, { name: "On the demo field", synthetic: true, fieldId: demoField.id });
    expect(s.statusCode).toBe(201);
    const ses = s.json();
    expect(ses.venueField).toEqual({ id: demoField.id, name: "Main field", venueId: demoVenue.id, venueName: "Demo Stadium" });
    expect(ses.field.bearingDeg).toBeCloseTo(75, 3);
    await call("PUT", `/v1/fields/${demoField.id}/calibration`, org.coach, { method: "manual", originLat: 39.2, originLon: -95.5, bearingDeg: 10, source: "synthetic" });
    const again = (await call("GET", `/v1/sessions/${ses.id}`, org.viewer)).json().session;
    expect(again.field.bearingDeg).toBeCloseTo(75, 3);
    expect((await call("GET", `/v1/fields/${demoField.id}`, org.viewer)).json().sessionCount).toBe(1);
  });

  it("refuses an uncalibrated field, a soccer field, another organization's field, both field and fieldId, and a real session on a fictional venue", async () => {
    const v = (await call("GET", `/v1/venues/${demoVenue.id}`, org.viewer)).json() as Venue;
    const pitch = v.fields.find((f) => f.kind === "soccer")!;
    expect((await call("POST", "/v1/sessions", org.coach, { name: "x", synthetic: true, fieldId: pitch.id })).json().error).toBe("field_kind_not_supported");
    const blank = (await call("POST", `/v1/venues/${demoVenue.id}/fields`, org.coach, { name: "Uncalibrated", kind: "american_football" })).json();
    expect((await call("POST", "/v1/sessions", org.coach, { name: "x", synthetic: true, fieldId: blank.id })).json().error).toBe("field_not_calibrated");
    const theirs = await call("POST", "/v1/sessions", other.coach, { name: "x", synthetic: true, fieldId: demoField.id });
    expect(theirs.statusCode).toBe(404);
    expect(theirs.json().error).toBe("field_not_found");
    expect((await call("POST", "/v1/sessions", org.coach, { name: "x", synthetic: true, fieldId: demoField.id, field: SYNTHETIC_DEMO_FIELD })).statusCode).toBe(400);
    expect((await call("POST", "/v1/sessions", org.coach, { name: "x", synthetic: true })).statusCode).toBe(400);
    const real = { name: "Dev test", synthetic: false, purpose: "developer_test", adultDeveloperConsent: true };
    expect((await call("POST", "/v1/sessions", org.coach, { ...real, fieldId: demoField.id })).json().error).toBe("synthetic_mismatch");
    expect((await call("POST", "/v1/sessions", org.coach, { ...real, fieldId: realField.id })).statusCode).toBe(201);
  });

  it("deleting a field or venue keeps sessions and the calibration they copied", async () => {
    const s = (await call("POST", "/v1/sessions", org.coach, { name: "Before delete", synthetic: true, fieldId: demoField.id })).json();
    expect((await call("DELETE", `/v1/fields/${demoField.id}`, org.viewer)).statusCode).toBe(403);
    expect((await call("DELETE", `/v1/venues/${demoVenue.id}`, org.coach)).statusCode).toBe(204);
    const after = (await call("GET", `/v1/sessions/${s.id}`, org.viewer)).json().session;
    expect(after.venueField).toBeNull();
    expect(after.field.bearingDeg).toBeCloseTo(10, 6);
    expect((await call("GET", `/v1/fields/${demoField.id}`, org.viewer)).statusCode).toBe(404);
  });
});

describe("measurements that cannot determine a bearing (#130)", () => {
  let venueId: string;
  const newField = async (name: string): Promise<VenueField> =>
    (await call("POST", `/v1/venues/${venueId}/fields`, org.coach, { name, kind: "american_football" })).json();
  const usable = async (id: string) => (await call("GET", `/v1/fields/${id}`, org.viewer)).json().usableForSessions as boolean;
  const listed = async (id: string) => ((await call("GET", "/v1/fields", org.viewer)).json().fields as { id: string }[]).some((f) => f.id === id);
  const at = (lat: number, lon: number, corner: string) => ({ corner, lat, lon, source: "synthetic", accuracyM: null });

  beforeAll(async () => {
    venueId = ((await call("POST", "/v1/venues", org.coach, { name: "Bearing checks", synthetic: true })).json() as Venue).id;
  });

  it("coincident A and B: the preview explains it, a commit is refused, the field stays unselectable", async () => {
    const f = await newField("Coincident");
    const points = [at(1, 1, "A"), at(1, 1, "B")];
    const dry = await call("PUT", `/v1/fields/${f.id}/calibration`, org.coach, { method: "corners", points, dryRun: true });
    expect(dry.statusCode).toBe(200);
    expect(dry.json()).toMatchObject({ saved: false, calibration: { quality: "no_bearing", scale: 0, maxResidualM: expect.any(Number) } });
    expect(dry.json().calibration.points).toHaveLength(2);
    const r = await call("PUT", `/v1/fields/${f.id}/calibration`, org.coach, { method: "corners", points });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("calibration_failed");
    expect(r.json().message).toMatch(/cannot determine which way the field points/);
    expect(await usable(f.id)).toBe(false);
    expect(await listed(f.id)).toBe(false);
    expect((await call("POST", "/v1/sessions", org.coach, { name: "x", synthetic: true, fieldId: f.id })).json().error).toBe("field_not_calibrated");
  });

  it("collapsed four corners cannot replace a saved fit", async () => {
    const f = await newField("Collapsed");
    const good = cornersOf(SYNTHETIC_DEMO_FIELD, "synthetic");
    expect((await call("PUT", `/v1/fields/${f.id}/calibration`, org.coach, { method: "corners", points: good })).statusCode).toBe(200);
    // All four within about a centimetre of each other.
    const collapsed = good.map((p, i) => ({ ...p, lat: good[0]!.lat + i * 1e-7, lon: good[0]!.lon }));
    const r = await call("PUT", `/v1/fields/${f.id}/calibration`, org.coach, { method: "corners", points: collapsed });
    expect(r.statusCode).toBe(422);
    const after = (await call("GET", `/v1/fields/${f.id}`, org.viewer)).json() as VenueField;
    expect(after.calibration!.bearingDeg).toBeCloseTo(75, 3);
    expect(after.calibration!.quality).toBe("consistent");
    expect(after.usableForSessions).toBe(true);
  });

  it("a fit stored before the check is unusable, unlisted and refused for sessions", async () => {
    const f = await newField("Legacy");
    // Exactly what the earlier code saved for coincident A and B at (1°, 1°).
    await pool.query(
      `UPDATE field SET calibration_method = 'corners', origin_lat = 1, origin_lon = 1, bearing_deg = 0, rms_m = NULL, max_residual_m = 54.864,
         fit_scale = 0, calibrated_at = now() WHERE id = $1`,
      [f.id],
    );
    for (const corner of ["A", "B"]) {
      await pool.query(
        "INSERT INTO field_reference_point (field_id, corner, lat, lon, source, accuracy_m, residual_m) VALUES ($1, $2, 1, 1, 'synthetic', NULL, 54.864)",
        [f.id, corner],
      );
    }
    const got = (await call("GET", `/v1/fields/${f.id}`, org.viewer)).json() as VenueField;
    expect(got.calibration!.quality).toBe("no_bearing");
    expect(got.usableForSessions).toBe(false);
    expect(await listed(f.id)).toBe(false);
    expect((await call("POST", "/v1/sessions", org.coach, { name: "x", synthetic: true, fieldId: f.id })).json().error).toBe("field_not_calibrated");
  });

  it("two distinct corners still calibrate unchecked and a session starts on the field", async () => {
    const f = await newField("Two corners");
    const two = cornersOf(SYNTHETIC_DEMO_FIELD, "synthetic").slice(0, 2);
    const r = await call("PUT", `/v1/fields/${f.id}/calibration`, org.coach, { method: "corners", points: two });
    expect(r.statusCode).toBe(200);
    expect(r.json().calibration).toMatchObject({ quality: "unchecked", rmsM: null });
    expect(r.json().field.usableForSessions).toBe(true);
    expect(await listed(f.id)).toBe(true);
    const s = await call("POST", "/v1/sessions", org.coach, { name: "Two-corner field", synthetic: true, fieldId: f.id });
    expect(s.statusCode).toBe(201);
    expect(s.json().field.bearingDeg).toBeCloseTo(75, 3);
  });
});

describe("the projection's domain (#133)", () => {
  let venueId: string;
  const newField = async (name: string): Promise<VenueField> =>
    (await call("POST", `/v1/venues/${venueId}/fields`, org.coach, { name, kind: "american_football" })).json();
  const at = (lat: number, lon: number, corner: string) => ({ corner, lat, lon, source: "synthetic", accuracyM: null });
  const put = (id: string, body: unknown) => call("PUT", `/v1/fields/${id}/calibration`, org.coach, body);
  const manual = (originLat: number, originLon = 0, bearingDeg = 0) => ({ method: "manual", originLat, originLon, bearingDeg, source: "synthetic" });

  beforeAll(async () => {
    venueId = ((await call("POST", "/v1/venues", org.coach, { name: "Domain checks", synthetic: true })).json() as Venue).id;
  });

  it("the audit fixture: preview and save both refuse with an actionable 422, and the saved fit stays", async () => {
    const f = await newField("South pole");
    expect((await put(f.id, { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, "synthetic") })).statusCode).toBe(200);
    const points = [at(-89.99999, 0, "A"), at(-89.9999, 0, "B")];
    for (const dryRun of [true, false]) {
      const r = await put(f.id, { method: "corners", points, dryRun });
      expect(r.statusCode).toBe(422);
      expect(r.json()).toMatchObject({ error: "outside_projection_domain", message: expect.stringMatching(/80° S to 80° N/) });
    }
    const after = (await call("GET", `/v1/fields/${f.id}`, org.viewer)).json() as VenueField;
    expect(after.calibration!.bearingDeg).toBeCloseTo(75, 3);
    expect(after.usableForSessions).toBe(true);
  });

  it("an origin at either pole is refused by hand too, preview and save; a field crossing a pole is refused", async () => {
    const f = await newField("Poles");
    for (const lat of [90, -90]) {
      for (const dryRun of [true, false]) {
        const r = await put(f.id, { ...manual(lat), dryRun });
        expect(r.statusCode).toBe(422);
        expect(r.json().error).toBe("outside_projection_domain");
      }
    }
    // Corner A inside the band, the field running north past 80°: corner B is outside.
    const r = await put(f.id, { ...manual(79.9995), dryRun: true });
    expect(r.statusCode).toBe(422);
    expect(r.json().message).toMatch(/corner B/);
    expect((await put(f.id, { method: "corners", points: [at(89.9995, 0, "A"), at(89.9995, 180, "B")] })).statusCode).toBe(422);
    expect((await call("GET", `/v1/fields/${f.id}`, org.viewer)).json().calibration).toBeNull();
  });

  it("nearby valid latitudes and the antimeridian are accepted, with corners that round-trip", async () => {
    const f = await newField("Edge of the band");
    const cal: FieldCalibration = { originLat: 79.9, originLon: 179.9995, bearingDeg: 90 };
    expect((await put(f.id, { ...manual(cal.originLat, cal.originLon, cal.bearingDeg), dryRun: true })).statusCode).toBe(200);
    const r = await put(f.id, { method: "corners", points: cornersOf(cal, "synthetic") });
    expect(r.statusCode).toBe(200);
    const got = r.json().calibration as FieldCalibration;
    expect(got.originLat).toBeCloseTo(79.9, 6);
    expect(got.bearingDeg).toBeCloseTo(90, 3);
    expect(r.json().field.usableForSessions).toBe(true);
    const s = await call("POST", "/v1/sessions", org.coach, { name: "Edge", synthetic: true, fieldId: f.id });
    expect(s.statusCode).toBe(201);
    expect((await put(f.id, { ...manual(-80, -179.9995, 270) })).statusCode).toBe(200);
  });

  it("a calibration stored before the check is unusable, unlisted and refused for sessions", async () => {
    const f = await newField("Legacy pole");
    await pool.query(
      "UPDATE field SET calibration_method = 'manual', origin_lat = 90, origin_lon = 0, bearing_deg = 0, manual_source = 'synthetic', calibrated_at = now() WHERE id = $1",
      [f.id],
    );
    expect(((await call("GET", `/v1/fields/${f.id}`, org.viewer)).json() as VenueField).usableForSessions).toBe(false);
    expect(((await call("GET", "/v1/fields", org.viewer)).json().fields as { id: string }[]).some((x) => x.id === f.id)).toBe(false);
    expect((await call("POST", "/v1/sessions", org.coach, { name: "x", synthetic: true, fieldId: f.id })).json().error).toBe("field_not_calibrated");
  });
});
