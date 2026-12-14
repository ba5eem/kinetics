import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { CORNERS, SYNTHETIC_DEMO_FIELD, cornerXY, fieldToGeo, geoToField, type FieldCalibration } from "@kinetics/field";
import type { Venue, VenueField } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { failAudit, makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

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

const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown): Promise<LightMyRequestResponse> =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });

/** Saves a calibration from the field's current revision (audit #131: the revision the coach started from). */
const calibrate = async (id: string, h: Headers, body: Record<string, unknown>): Promise<LightMyRequestResponse> => {
  const rev = ((await call("GET", `/v1/fields/${id}`, h)).json() as VenueField).calibrationRevision ?? 0;
  return call("PUT", `/v1/fields/${id}/calibration`, h, { expectedRevision: rev, ...body });
};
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
    const dry = await calibrate(demoField.id, org.coach, { method: "corners", points, dryRun: true });
    expect(dry.statusCode).toBe(200);
    expect(dry.json().saved).toBe(false);
    expect((await call("GET", `/v1/fields/${demoField.id}`, org.viewer)).json().calibration).toBeNull();

    const r = await calibrate(demoField.id, org.coach, { method: "corners", points });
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
    const r = await calibrate(demoField.id, org.coach, { method: "corners", points: swapped, dryRun: true });
    expect(r.json().calibration.quality).toBe("check_points");
    expect(r.json().calibration.maxResidualM).toBeGreaterThan(20);
    // One point, a repeated corner, points too close together.
    expect((await calibrate(demoField.id, org.coach, { method: "corners", points: points.slice(0, 1) })).statusCode).toBe(400);
    expect((await calibrate(demoField.id, org.coach, { method: "corners", points: [points[0], points[0]] })).statusCode).toBe(400);
    // Corner B measured where A is: the fit cannot be checked, and the scale shows the measured span is nothing like the field.
    const same = await calibrate(demoField.id, org.coach, { method: "corners", points: [points[0], { ...points[0], corner: "B" }], dryRun: true });
    expect(same.json().calibration.scale).toBeLessThan(0.01);
  });

  it("keeps synthetic and real positions apart", async () => {
    const r = await calibrate(demoField.id, org.coach, { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, "walked") });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("synthetic_mismatch");
  });

  it("accepts an origin and bearing entered by hand for a real venue, and two walked corners", async () => {
    const v = (await call("POST", "/v1/venues", org.coach, { name: "Practice fields", synthetic: false })).json() as Venue;
    realField = (await call("POST", `/v1/venues/${v.id}/fields`, org.coach, { name: "North field", kind: "american_football" })).json();
    const m = await calibrate(realField.id, org.coach, { method: "manual", originLat: 21.3, originLon: -157.85, bearingDeg: 333, source: "map" });
    expect(m.json().calibration).toMatchObject({ method: "manual", manualSource: "map", quality: "unchecked", rmsM: null, points: [] });
    expect((await calibrate(realField.id, org.coach, { method: "manual", originLat: 21.3, originLon: -157.85, bearingDeg: 360, source: "map" })).statusCode).toBe(400);
    const two = cornersOf(OTHER_PLACE, "walked").slice(0, 2).map((p) => ({ ...p, accuracyM: 4.5 }));
    const t = await calibrate(realField.id, org.coach, { method: "corners", points: two });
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
    await calibrate(demoField.id, org.coach, { method: "manual", originLat: 39.2, originLon: -95.5, bearingDeg: 10, source: "synthetic" });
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
    const rev = ((await call("GET", `/v1/venues/${demoVenue.id}`, org.viewer)).json() as Venue).revision;
    expect((await call("DELETE", `/v1/venues/${demoVenue.id}?revision=${rev}`, org.coach)).statusCode).toBe(204);
    const after = (await call("GET", `/v1/sessions/${s.id}`, org.viewer)).json().session;
    expect(after.venueField).toBeNull();
    expect(after.field.bearingDeg).toBeCloseTo(10, 6);
    expect((await call("GET", `/v1/fields/${demoField.id}`, org.viewer)).statusCode).toBe(404);
  });
});

describe("stale calibration forms and deletions (audit #131, #132)", () => {
  let o: TestOrg;
  beforeAll(async () => {
    o = await makeOrg(pool, "Stale fields");
  });
  const venueOf = async (id: string) => (await call("GET", `/v1/venues/${id}`, o.viewer)).json() as Venue;
  const fieldOf = async (id: string) => (await call("GET", `/v1/fields/${id}`, o.viewer)).json() as VenueField;
  const put = (id: string, body: Record<string, unknown>) => call("PUT", `/v1/fields/${id}/calibration`, o.coach, body);
  const manual = (bearingDeg: number) => ({ method: "manual", originLat: 39.2, originLon: -95.5, bearingDeg, source: "synthetic" });
  async function venueWithField(name: string) {
    const v = (await call("POST", "/v1/venues", o.coach, { name, synthetic: true })).json() as Venue;
    const f = (await call("POST", `/v1/venues/${v.id}/fields`, o.coach, { name: "Main", kind: "american_football" })).json() as VenueField;
    return { v, f };
  }

  it("two clients starting from the uncalibrated field cannot both save the first calibration", async () => {
    const { f } = await venueWithField("First race");
    expect(f.calibrationRevision).toBe(0);
    expect((await put(f.id, manual(12))).statusCode).toBe(400); // saving needs the revision started from
    const both = await Promise.all([put(f.id, { ...manual(12), expectedRevision: 0 }), put(f.id, { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, "synthetic"), expectedRevision: 0 })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const lost = both.find((r) => r.statusCode === 409)!.json();
    const won = await fieldOf(f.id);
    expect(lost).toMatchObject({ error: "calibration_changed", current: { calibrationRevision: 1, calibration: { method: won.calibration!.method } } });
    // A dry run needs no revision and changes nothing.
    expect((await put(f.id, { ...manual(200), dryRun: true })).json().saved).toBe(false);
    expect((await fieldOf(f.id)).calibrationRevision).toBe(1);
  });

  it("corner-to-manual and manual-to-corner: the stale form is refused and the newer points, fit and sessions stay", async () => {
    const { f } = await venueWithField("Survey race");
    const corners = { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, "synthetic") };
    expect((await put(f.id, { ...corners, expectedRevision: 0 })).statusCode).toBe(200);
    const loaded = (await fieldOf(f.id)).calibrationRevision; // a page loads the corner fit
    const session = (await call("POST", "/v1/sessions", o.coach, { name: "On the fit", synthetic: true, fieldId: f.id })).json();
    expect((await put(f.id, { ...manual(12), expectedRevision: loaded })).statusCode).toBe(200); // another client: manual 12°
    const stale = await put(f.id, { ...corners, expectedRevision: loaded }); // the first page saves its corners
    expect(stale.statusCode).toBe(409);
    expect(stale.json().current.calibration).toMatchObject({ method: "manual", bearingDeg: 12, points: [] });
    expect((await fieldOf(f.id)).calibration).toMatchObject({ method: "manual", bearingDeg: 12 });
    // And back: a stale manual form cannot replace a newer corner survey.
    const rev = (await fieldOf(f.id)).calibrationRevision;
    expect((await put(f.id, { ...corners, expectedRevision: rev })).statusCode).toBe(200);
    expect((await put(f.id, { ...manual(90), expectedRevision: rev })).statusCode).toBe(409);
    const now = await fieldOf(f.id);
    expect(now.calibration!.method).toBe("corners");
    expect(now.calibration!.points).toHaveLength(4);
    expect(now.calibration!.bearingDeg).toBeCloseTo(SYNTHETIC_DEMO_FIELD.bearingDeg, 3);
    // The session keeps the frame it started with.
    expect((await call("GET", `/v1/sessions/${session.id}`, o.viewer)).json().session.field.bearingDeg).toBeCloseTo(SYNTHETIC_DEMO_FIELD.bearingDeg, 3);
  });

  it("a venue that gained or recalibrated a field after the first press is kept; an unchanged one is deleted", async () => {
    const { v, f } = await venueWithField("Delete race");
    let reviewed = (await venueOf(v.id)).revision;
    expect(reviewed).toMatch(/^[0-9a-f]{16}$/);
    // Another client adds and calibrates a new field.
    const added = (await call("POST", `/v1/venues/${v.id}/fields`, o.coach, { name: "Unseen", kind: "american_football" })).json() as VenueField;
    const stale = await call("DELETE", `/v1/venues/${v.id}?revision=${reviewed}`, o.coach);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "venue_changed", current: { id: v.id } });
    expect(stale.json().current.fields.map((x: VenueField) => x.name)).toEqual(["Main", "Unseen"]);
    expect((await fieldOf(added.id)).id).toBe(added.id);
    reviewed = (await venueOf(v.id)).revision;
    expect((await put(f.id, { ...manual(30), expectedRevision: 0 })).statusCode).toBe(200);
    expect((await call("DELETE", `/v1/venues/${v.id}?revision=${reviewed}`, o.coach)).statusCode).toBe(409);
    expect((await call("DELETE", `/v1/venues/${v.id}`, o.coach)).statusCode).toBe(400);
    // Fresh confirmation: deleted; a session keeps its copied frame.
    const s = (await call("POST", "/v1/sessions", o.coach, { name: "Snapshot", synthetic: true, fieldId: f.id })).json();
    expect((await call("DELETE", `/v1/venues/${v.id}?revision=${(await venueOf(v.id)).revision}`, o.coach)).statusCode).toBe(204);
    expect((await call("GET", `/v1/fields/${added.id}`, o.viewer)).statusCode).toBe(404);
    expect((await call("GET", `/v1/sessions/${s.id}`, o.viewer)).json().session.field.bearingDeg).toBeCloseTo(30, 6);
  });

  it("a stale direct field deletion keeps a newer calibration", async () => {
    const { f } = await venueWithField("Field delete race 2");
    const seen = (await fieldOf(f.id)).calibrationRevision; // 0: the first client shows it uncalibrated
    expect((await put(f.id, { ...manual(45), expectedRevision: seen })).statusCode).toBe(200);
    const stale = await call("DELETE", `/v1/fields/${f.id}?revision=${seen}`, o.coach);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "calibration_changed", current: { calibrationRevision: 1, calibration: { bearingDeg: 45 } } });
    expect((await call("DELETE", `/v1/fields/${f.id}?revision=1`, o.coach)).statusCode).toBe(204);
    expect((await call("DELETE", `/v1/fields/${f.id}?revision=1`, o.coach)).statusCode).toBe(404);
  });

  it("each venue and field change commits with its audit event (audit #87)", async () => {
    const { v, f } = await venueWithField("Atomic venue");
    const state = async () => JSON.stringify([await venueOf(v.id), (await call("GET", "/v1/venues", o.viewer)).json().venues.map((x: Venue) => x.name)]);
    const before = await state();
    const attempts: [string, () => Promise<LightMyRequestResponse>][] = [
      ["venue.create", () => call("POST", "/v1/venues", o.coach, { name: "Atomic new", synthetic: true })],
      ["venue.update", () => call("PUT", `/v1/venues/${v.id}`, o.coach, { name: "Atomic renamed", notes: null })],
      ["field.create", () => call("POST", `/v1/venues/${v.id}/fields`, o.coach, { name: "Atomic field", kind: "custom", lengthM: 50, widthM: 30 })],
      ["field.update", () => call("PUT", `/v1/fields/${f.id}`, o.coach, { name: "Atomic main" })],
      ["field.calibrate", () => put(f.id, { ...manual(5), expectedRevision: 0 })],
      ["field.delete", () => call("DELETE", `/v1/fields/${f.id}?revision=0`, o.coach)],
      ["venue.delete", async () => call("DELETE", `/v1/venues/${v.id}?revision=${(await venueOf(v.id)).revision}`, o.coach)],
    ];
    try {
      for (const [action, attempt] of attempts) {
        await failAudit(pool, action);
        expect((await attempt()).statusCode, action).toBe(500);
        await failAudit(pool, null);
        expect(await state(), action).toBe(before);
      }
    } finally {
      await failAudit(pool, null);
    }
  });
});
