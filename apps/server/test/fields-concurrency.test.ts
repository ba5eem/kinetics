import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { CORNERS, SYNTHETIC_DEMO_FIELD, cornerXY, fieldToGeo, type FieldCalibration } from "@kinetics/field";
import { FIELD_LIMITS, type Venue, type VenueField } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/** P08-R01 audits #134–#137: venues and fields under concurrent reads, writes and deletions. */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";

let pool: pg.Pool;
let app: FastifyInstance;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url, max: 20 });
  await resetDb(pool);
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown): Promise<LightMyRequestResponse> =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });

const FOOTBALL = { lengthM: 109.728, widthM: 48.768 };
const cornersOf = (cal: FieldCalibration, n: number) =>
  CORNERS.slice(0, n).map((corner) => ({ corner, ...fieldToGeo(cornerXY(corner, FOOTBALL), cal), source: "synthetic", accuracyM: null }));

async function venueWithField(o: TestOrg, name: string): Promise<{ venue: Venue; field: VenueField }> {
  const venue = (await call("POST", "/v1/venues", o.coach, { name, synthetic: true })).json() as Venue;
  const field = (await call("POST", `/v1/venues/${venue.id}/fields`, o.coach, { name: "Main", kind: "american_football" })).json() as VenueField;
  return { venue, field };
}

/** Sessions waiting for a lock in this database (to queue requests behind a held row lock in a known order). */
async function waiters(): Promise<number> {
  const r = await pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
  );
  return r.rows[0]!.n;
}
async function untilWaiters(n: number) {
  for (let i = 0; i < 400; i++) {
    if ((await waiters()) >= n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`expected ${n} requests waiting for a lock`);
}

/** Holds the field's row lock on a separate connection until `release` is called. */
async function holdField(fieldId: string) {
  const c = await pool.connect();
  await c.query("BEGIN");
  await c.query("SELECT 1 FROM field WHERE id = $1 FOR UPDATE", [fieldId]);
  return {
    release: async () => {
      await c.query("COMMIT");
      c.release();
    },
  };
}

describe("one snapshot per field and venue read (audit #134)", () => {
  it("never pairs a fit with another survey's points, under alternating manual and corner saves", async () => {
    const o = await makeOrg(pool, "Snapshot reads");
    const { venue, field } = await venueWithField(o, "Snapshot venue");
    // Three distinguishable fits: a four-corner survey, a two-corner survey, and a manual entry.
    const four = { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, 4) };
    const twoAt: FieldCalibration = { ...SYNTHETIC_DEMO_FIELD, bearingDeg: 40 };
    const two = { method: "corners", points: cornersOf(twoAt, 2) };
    const manual = { method: "manual", originLat: 10, originLon: 20, bearingDeg: 30, source: "synthetic" };
    const bodies = [four, manual, two, manual];
    const expectedPoints = (bearing: number) => (Math.abs(bearing - 30) < 1e-6 ? 0 : Math.abs(bearing - 40) < 0.01 ? 2 : 4);

    const problems: string[] = [];
    const check = (f: VenueField | undefined, where: string) => {
      if (!f) return problems.push(`${where}: field missing`);
      const c = f.calibration;
      if (!c) return;
      const n = expectedPoints(c.bearingDeg);
      if (c.method === "manual" && (c.points.length !== 0 || n !== 0)) problems.push(`${where}: manual fit with ${c.points.length} points`);
      if (c.method === "corners" && (c.points.length !== n || c.maxResidualM === null || c.points.some((p) => typeof p.residualM !== "number"))) {
        problems.push(`${where}: corner fit (bearing ${c.bearingDeg}) with ${c.points.length} points`);
      }
    };

    let writing = true;
    const writer = (async () => {
      let rev = 0;
      for (let i = 0; i < 40; i++) {
        const r = await call("PUT", `/v1/fields/${field.id}/calibration`, o.coach, { ...bodies[i % bodies.length], expectedRevision: rev });
        expect(r.statusCode).toBe(200);
        const out = r.json() as { saved: boolean; calibration: VenueField["calibration"]; field: VenueField };
        // The save answer is one committed revision: the top-level calibration is the embedded field's.
        expect(out.field.calibrationRevision).toBe(rev + 1);
        expect(out.calibration).toEqual(out.field.calibration);
        check(out.field, "save");
        rev = out.field.calibrationRevision;
      }
      writing = false;
    })();
    const reader = async () => {
      while (writing) {
        const [f, v, list] = await Promise.all([
          call("GET", `/v1/fields/${field.id}`, o.viewer),
          call("GET", `/v1/venues/${venue.id}`, o.viewer),
          call("GET", "/v1/venues", o.viewer),
        ]);
        check(f.json() as VenueField, "field");
        check((v.json() as Venue).fields[0], "venue");
        check((list.json() as { venues: Venue[] }).venues[0]!.fields[0], "venues");
      }
    };
    await Promise.all([writer, reader(), reader(), reader()]);
    expect(problems).toEqual([]);
  });
});

describe("deletion racing a save or a session start (audit #135)", () => {
  let o: TestOrg;
  beforeAll(async () => {
    o = await makeOrg(pool, "Deletion races");
  });
  const auditCount = async (action: string, target: string) =>
    (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_event WHERE action = $1 AND target_id = $2", [action, target])).rows[0]!.n;

  for (const method of ["manual", "corners"] as const) {
    it(`a ${method} save queued behind a deletion answers 404 and leaves nothing behind`, async () => {
      const { field } = await venueWithField(o, `Race ${method}`);
      const body = method === "manual"
        ? { method, originLat: 10, originLon: 20, bearingDeg: 30, source: "synthetic", expectedRevision: 0 }
        : { method, points: cornersOf(SYNTHETIC_DEMO_FIELD, 4), expectedRevision: 0 };
      const lock = await holdField(field.id);
      const base = await waiters();
      const del = call("DELETE", `/v1/fields/${field.id}?revision=0`, o.coach);
      await untilWaiters(base + 1);
      const save = call("PUT", `/v1/fields/${field.id}/calibration`, o.coach, body);
      await untilWaiters(base + 2);
      await lock.release();
      expect((await del).statusCode).toBe(204);
      const s = await save;
      expect(s.statusCode).toBe(404);
      expect(s.json()).toEqual({ error: "field_not_found" });
      expect((await pool.query("SELECT 1 FROM field_reference_point WHERE field_id = $1", [field.id])).rowCount).toBe(0);
      expect(await auditCount("field.calibrate", field.id)).toBe(0);
    });
  }

  it("a session start queued behind a deletion answers 404 field_not_found, not 500, and stores no session", async () => {
    const { field } = await venueWithField(o, "Race start lost");
    expect((await call("PUT", `/v1/fields/${field.id}/calibration`, o.coach, { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, 4), expectedRevision: 0 })).statusCode).toBe(200);
    const before = (await pool.query("SELECT count(*)::int AS n FROM session WHERE org_id = $1", [o.orgId])).rows[0].n as number;
    const lock = await holdField(field.id);
    const base = await waiters();
    const del = call("DELETE", `/v1/fields/${field.id}?revision=1`, o.coach);
    await untilWaiters(base + 1);
    const start = call("POST", "/v1/sessions", o.coach, { name: "Lost the race", synthetic: true, fieldId: field.id });
    await untilWaiters(base + 2);
    await lock.release();
    expect((await del).statusCode).toBe(204);
    const s = await start;
    expect(s.statusCode).toBe(404);
    expect(s.json().error).toBe("field_not_found");
    expect((await pool.query("SELECT count(*)::int AS n FROM session WHERE org_id = $1", [o.orgId])).rows[0].n).toBe(before);
  });

  it("when the session start wins, the later deletion keeps the coordinates the session copied", async () => {
    const { field } = await venueWithField(o, "Race start won");
    expect((await call("PUT", `/v1/fields/${field.id}/calibration`, o.coach, { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, 4), expectedRevision: 0 })).statusCode).toBe(200);
    const lock = await holdField(field.id);
    const base = await waiters();
    const start = call("POST", "/v1/sessions", o.coach, { name: "Won the race", synthetic: true, fieldId: field.id });
    await untilWaiters(base + 1);
    const del = call("DELETE", `/v1/fields/${field.id}?revision=1`, o.coach);
    await untilWaiters(base + 2);
    await lock.release();
    const s = await start;
    expect(s.statusCode).toBe(201);
    expect((await del).statusCode).toBe(204);
    const after = (await call("GET", `/v1/sessions/${s.json().id}`, o.viewer)).json().session;
    expect(after.venueField).toBeNull();
    expect(after.field.bearingDeg).toBeCloseTo(SYNTHETIC_DEMO_FIELD.bearingDeg, 3);
    expect(after.field.originLat).toBeCloseTo(SYNTHETIC_DEMO_FIELD.originLat, 6);
  });
});

describe("capacities under concurrent creation (audit #136)", () => {
  async function fillVenues(o: TestOrg, n: number) {
    await pool.query(
      "INSERT INTO venue (id, org_id, name, synthetic) SELECT 'ven_fill_' || $1 || '_' || g, $1, 'Filler ' || g, true FROM generate_series(1, $2) g",
      [o.orgId, n],
    );
  }
  const venueCount = async (o: TestOrg) => (await pool.query("SELECT count(*)::int AS n FROM venue WHERE org_id = $1", [o.orgId])).rows[0].n as number;

  it("two venues at the last slot: one 201, one 409 too_many_venues; independent organizations do not block each other", async () => {
    const a = await makeOrg(pool, "Venue quota A");
    const b = await makeOrg(pool, "Venue quota B");
    await fillVenues(a, FIELD_LIMITS.venues - 1);
    await fillVenues(b, FIELD_LIMITS.venues - 1);
    const [a1, a2, b1] = await Promise.all([
      call("POST", "/v1/venues", a.coach, { name: "Last slot 1", synthetic: true }),
      call("POST", "/v1/venues", a.coach, { name: "Last slot 2", synthetic: true }),
      call("POST", "/v1/venues", b.coach, { name: "Last slot 1", synthetic: true }),
    ]);
    expect([a1.statusCode, a2.statusCode].sort()).toEqual([201, 409]);
    expect([a1, a2].find((r) => r.statusCode === 409)!.json().error).toBe("too_many_venues");
    expect(b1.statusCode).toBe(201);
    expect(await venueCount(a)).toBe(FIELD_LIMITS.venues);
    expect(await venueCount(b)).toBe(FIELD_LIMITS.venues);
    // Deleting one frees exactly one slot.
    const created = [a1, a2].find((r) => r.statusCode === 201)!.json() as Venue;
    expect((await call("DELETE", `/v1/venues/${created.id}?revision=${created.revision}`, a.coach)).statusCode).toBe(204);
    const [r1, r2] = await Promise.all([
      call("POST", "/v1/venues", a.coach, { name: "Again 1", synthetic: true }),
      call("POST", "/v1/venues", a.coach, { name: "Again 2", synthetic: true }),
    ]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([201, 409]);
    expect(await venueCount(a)).toBe(FIELD_LIMITS.venues);
  });

  it("the same venue name twice at once: one 201, one 409 venue_name_taken (not a capacity error)", async () => {
    const o = await makeOrg(pool, "Venue names");
    const rs = await Promise.all([1, 2].map(() => call("POST", "/v1/venues", o.coach, { name: "Twin", synthetic: true })));
    expect(rs.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(rs.find((r) => r.statusCode === 409)!.json().error).toBe("venue_name_taken");
  });

  it("two fields at the last slot: one 201, one 409 too_many_fields; another venue is unaffected; same names stay name conflicts", async () => {
    const o = await makeOrg(pool, "Field quota");
    const v1 = (await call("POST", "/v1/venues", o.coach, { name: "Quota 1", synthetic: true })).json() as Venue;
    const v2 = (await call("POST", "/v1/venues", o.coach, { name: "Quota 2", synthetic: true })).json() as Venue;
    for (const v of [v1, v2]) {
      await pool.query(
        "INSERT INTO field (id, venue_id, name, kind, length_m, width_m) SELECT 'fld_fill_' || $1 || '_' || g, $1, 'Filler ' || g, 'custom', 30, 20 FROM generate_series(1, $2) g",
        [v.id, FIELD_LIMITS.fieldsPerVenue - 1],
      );
    }
    const add = (v: Venue, name: string) => call("POST", `/v1/venues/${v.id}/fields`, o.coach, { name, kind: "custom", lengthM: 30, widthM: 20 });
    const [x1, x2, y1] = await Promise.all([add(v1, "Last 1"), add(v1, "Last 2"), add(v2, "Last 1")]);
    expect([x1.statusCode, x2.statusCode].sort()).toEqual([201, 409]);
    expect([x1, x2].find((r) => r.statusCode === 409)!.json().error).toBe("too_many_fields");
    expect(y1.statusCode).toBe(201);
    const count = async (v: Venue) => (await pool.query("SELECT count(*)::int AS n FROM field WHERE venue_id = $1", [v.id])).rows[0].n as number;
    expect(await count(v1)).toBe(FIELD_LIMITS.fieldsPerVenue);
    expect(await count(v2)).toBe(FIELD_LIMITS.fieldsPerVenue);
    const made = [x1, x2].find((r) => r.statusCode === 201)!.json() as VenueField;
    expect((await call("DELETE", `/v1/fields/${made.id}?revision=0`, o.coach)).statusCode).toBe(204);
    expect(await count(v1)).toBe(FIELD_LIMITS.fieldsPerVenue - 1);
    const w1 = await add(v1, "Refill");
    expect(w1.statusCode).toBe(201);
    expect(await count(v1)).toBe(FIELD_LIMITS.fieldsPerVenue);
    // Below the limit, the same name twice at once is a name conflict, not a capacity error.
    const v3 = (await call("POST", "/v1/venues", o.coach, { name: "Quota 3", synthetic: true })).json() as Venue;
    const [z1, z2] = await Promise.all([add(v3, "Twin"), add(v3, "Twin")]);
    expect([z1.statusCode, z2.statusCode].sort()).toEqual([201, 409]);
    expect([z1, z2].find((r) => r.statusCode === 409)!.json().error).toBe("field_name_taken");
  });

  it("a field added to a venue deleted meanwhile answers 404 venue_not_found", async () => {
    const o = await makeOrg(pool, "Field after venue");
    const v = (await call("POST", "/v1/venues", o.coach, { name: "Going", synthetic: true })).json() as Venue;
    const c = await pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT 1 FROM venue WHERE id = $1 FOR UPDATE", [v.id]);
    const base = await waiters();
    const del = call("DELETE", `/v1/venues/${v.id}?revision=${v.revision}`, o.coach);
    await untilWaiters(base + 1);
    const add = call("POST", `/v1/venues/${v.id}/fields`, o.coach, { name: "Late", kind: "custom", lengthM: 30, widthM: 20 });
    await untilWaiters(base + 2);
    await c.query("COMMIT");
    c.release();
    expect((await del).statusCode).toBe(204);
    const r = await add;
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe("venue_not_found");
  });
});

describe("venue listing (audit #137)", () => {
  /** An organization with `n` venues, each with two fields (one calibrated from four corners) and a session. */
  async function populated(n: number) {
    const o = await makeOrg(pool, `Listing ${n}`);
    await pool.query(
      `INSERT INTO venue (id, org_id, name, synthetic) SELECT 'ven_l_' || $1 || '_' || g, $1, 'Venue ' || lpad(g::text, 3, '0'), true FROM generate_series(1, $2) g`,
      [o.orgId, n],
    );
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM venue WHERE org_id = $1", [o.orgId]);
    for (const v of rows) {
      await call("POST", `/v1/venues/${v.id}/fields`, o.coach, { name: "B field", kind: "custom", lengthM: 30, widthM: 20 });
      const f = (await call("POST", `/v1/venues/${v.id}/fields`, o.coach, { name: "A field", kind: "american_football" })).json() as VenueField;
      await call("PUT", `/v1/fields/${f.id}/calibration`, o.coach, { method: "corners", points: cornersOf(SYNTHETIC_DEMO_FIELD, 4), expectedRevision: 0 });
      await call("POST", "/v1/sessions", o.coach, { name: "On it", synthetic: true, fieldId: f.id });
    }
    return o;
  }

  /** Statements a GET /v1/venues sends to PostgreSQL (authentication included). */
  async function statementsFor(o: TestOrg): Promise<{ n: number; venues: Venue[] }> {
    const spy = vi.spyOn(pg.Client.prototype, "query");
    try {
      const r = await call("GET", "/v1/venues", o.viewer);
      expect(r.statusCode).toBe(200);
      return { n: spy.mock.calls.length, venues: (r.json() as { venues: Venue[] }).venues };
    } finally {
      spy.mockRestore();
    }
  }

  it("reads 1 and 100 populated venues with the same number of statements, complete and ordered", async () => {
    const one = await populated(1);
    const hundred = await populated(100);
    const empty = await makeOrg(pool, "Listing empty venue");
    await call("POST", "/v1/venues", empty.coach, { name: "Bare", synthetic: true });

    const a = await statementsFor(one);
    const b = await statementsFor(hundred);
    expect(b.n).toBe(a.n);
    expect(b.n).toBeLessThanOrEqual(12);
    expect(b.venues).toHaveLength(100);
    expect(b.venues.map((v) => v.name)).toEqual([...b.venues.map((v) => v.name)].sort());
    for (const v of b.venues) {
      expect(v.fields.map((f) => f.name)).toEqual(["A field", "B field"]);
      expect(v.fields[0]!.sessionCount).toBe(1);
      expect(v.fields[0]!.calibration!.points.map((p) => p.corner)).toEqual(["A", "B", "C", "D"]);
      expect(v.fields[1]!.calibration).toBeNull();
    }
    // An empty venue is listed with no fields; other organizations' venues never are.
    const e = await statementsFor(empty);
    expect(e.venues.map((v) => [v.name, v.fields.length])).toEqual([["Bare", 0]]);
    expect(a.venues).toHaveLength(1);
  }, 20_000);

  it("never lists a null venue while venues are deleted", async () => {
    const o = await makeOrg(pool, "Listing deletions");
    const made: Venue[] = [];
    for (let i = 0; i < 30; i++) made.push((await call("POST", "/v1/venues", o.coach, { name: `Del ${String(i).padStart(2, "0")}`, synthetic: true })).json() as Venue);
    let deleting = true;
    const deleter = (async () => {
      for (const v of made) expect((await call("DELETE", `/v1/venues/${v.id}?revision=${v.revision}`, o.coach)).statusCode).toBe(204);
      deleting = false;
    })();
    const seen: unknown[] = [];
    const reader = async () => {
      while (deleting) {
        const r = await call("GET", "/v1/venues", o.viewer);
        expect(r.statusCode).toBe(200);
        for (const v of (r.json() as { venues: unknown[] }).venues) if (v === null || typeof v !== "object") seen.push(v);
      }
    };
    await Promise.all([deleter, reader(), reader()]);
    expect(seen).toEqual([]);
  });
});
