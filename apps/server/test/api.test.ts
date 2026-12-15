import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { FIELD_LENGTH_M, FIELD_WIDTH_M, fieldToGeo, SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { gunzipSync } from "node:zlib";
import { TELEMETRY_SCHEMA_ID, type LiveMessage, type ReplayResponse, type TrajectoryResponse } from "@kinetics/telemetry";
import type { SpatialResponse } from "@kinetics/metrics";
import { buildApp } from "../src/app";
import { actAs, makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";
import { trajectory as trajectoryRepo } from "../src/repo";

/**
 * Integration tests against a real PostgreSQL database.
 * TEST_DATABASE_URL must point at a disposable database: its tables are dropped.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
let auth: Headers;
let org: TestOrg;
let creds: Map<string, string>;

let pool: pg.Pool;
let app: FastifyInstance;
let baseWs: string;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  org = await makeOrg(pool, "Riverside");
  auth = org.coach;
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
  creds = actAs(app, auth);
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  baseWs = address.replace(/^http/, "ws");
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE session_event, telemetry_sample, session_device, session CASCADE");
});

const CAPS = { position: true, speed: true, heading: true, hr: false, battery: true };
const register = (id: string, deviceId: string, extra: Record<string, unknown> = {}) =>
  app.inject({
    method: "POST", url: `/v1/sessions/${id}/devices`, headers: auth,
    payload: {
      deviceId, athleteId: `ath-${deviceId}`, athleteLabel: `Phantom ${deviceId}`, marker: "1",
      expectedIntervalS: 1, synthetic: true, capabilities: CAPS, ...extra,
    },
  });

async function newSession(synthetic = true) {
  const s = await app.inject({
    method: "POST", url: "/v1/sessions", headers: auth,
    payload: synthetic
      ? { name: "Test", synthetic, field: SYNTHETIC_DEMO_FIELD }
      : { name: "Test", synthetic, field: SYNTHETIC_DEMO_FIELD, purpose: "developer_test", adultDeveloperConsent: true },
  });
  expect(s.statusCode).toBe(201);
  const id = s.json().id as string;
  const d = await app.inject({
    method: "POST", url: `/v1/sessions/${id}/devices`, headers: auth,
    payload: {
      deviceId: "dev-1", athleteId: "ath-1", athleteLabel: "Phantom 1", marker: "12", expectedIntervalS: 1, synthetic,
      capabilities: CAPS,
    },
  });
  expect(d.statusCode).toBe(201);
  return id;
}

const at = (x: number, y: number) => fieldToGeo({ x, y }, SYNTHETIC_DEMO_FIELD);
const sample = (seq: number, x = 50, y = 20, extra: Record<string, unknown> = {}) => ({
  seq, t: new Date(Date.UTC(2026, 0, 11, 15, 0, seq)).toISOString(), ...at(x, y), hAcc: 3, speed: 3.2, synthetic: true, ...extra,
});
const ingest = (sessionId: string, samples: unknown[], headers?: Record<string, string>, deviceId = "dev-1") =>
  app.inject({ method: "POST", url: "/v1/telemetry", headers, payload: { schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId, samples } });

describe("ingestion → persistence → retrieval", () => {
  it("requires the device credential", async () => {
    const id = await newSession();
    expect((await ingest(id, [sample(0)], {})).statusCode).toBe(401);
    expect((await ingest(id, [sample(0)], { authorization: "Bearer wrong-token-0123456" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/v1/sessions", headers: {}, payload: {} })).statusCode).toBe(401);
  });

  it("validates input at the boundary", async () => {
    const id = await newSession();
    const r = await ingest(id, [{ seq: 0, t: "yesterday", synthetic: true }]);
    expect(r.statusCode).toBe(400);
    expect(r.json().issues[0].path).toContain("samples.0.t");
  });

  it("persists samples with field coordinates and keeps unknown values null", async () => {
    const id = await newSession();
    const r = await ingest(id, [sample(0, 30, 10), sample(1, 31, 11)]);
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ accepted: 2, duplicates: 0 });

    const { rows } = await pool.query("SELECT * FROM telemetry_sample ORDER BY seq");
    expect(rows).toHaveLength(2);
    expect(rows[0].x_m).toBeCloseTo(30, 3);
    expect(rows[0].y_m).toBeCloseTo(10, 3);
    expect(rows[0].hr_bpm).toBeNull(); // not reported ≠ 0
    expect(rows[0].battery).toBeNull();
    expect(rows[0].h_acc_m).toBe(3);
    expect(rows[0].synthetic).toBe(true);
    expect(rows[0].device_time.toISOString()).toBe("2026-01-11T15:00:00.000Z");
    expect(rows[0].received_at).toBeInstanceOf(Date);

    const t = await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory` });
    const body = t.json() as TrajectoryResponse;
    expect(body.devices[0]!.athleteLabel).toBe("Phantom 1");
    expect(body.devices[0]!.samples.map((s) => s.seq)).toEqual([0, 1]);
    expect(body.devices[0]!.samples[1]!.x).toBeCloseTo(31, 3);
  });

  it("stores samples with unknown position as null coordinates", async () => {
    const id = await newSession();
    await ingest(id, [sample(0, 0, 0, { lat: null, lon: null, hAcc: null })]);
    const { rows } = await pool.query("SELECT lat, x_m, y_m, h_acc_m FROM telemetry_sample");
    expect(rows[0]).toEqual({ lat: null, x_m: null, y_m: null, h_acc_m: null });
  });

  it("ignores duplicate samples (resends are idempotent)", async () => {
    const id = await newSession();
    await ingest(id, [sample(0), sample(1)]);
    const r = await ingest(id, [sample(1), sample(2), sample(2)]);
    expect(r.json()).toEqual({ accepted: 1, duplicates: 2 });
    expect((await pool.query("SELECT count(*)::int AS n FROM telemetry_sample")).rows[0].n).toBe(3);
  });

  it("orders out-of-order arrivals by device time on retrieval", async () => {
    const id = await newSession();
    await ingest(id, [sample(5)]);
    await ingest(id, [sample(2), sample(9)]);
    await ingest(id, [sample(1)]);
    const t = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory?deviceId=dev-1` })).json() as TrajectoryResponse;
    expect(t.devices[0]!.samples.map((s) => s.seq)).toEqual([1, 2, 5, 9]);
  });

  it("returns only samples since a device time when asked (P04-M02 live history)", async () => {
    const id = await newSession();
    await ingest(id, [sample(1), sample(5), sample(9), sample(3)]);
    const since = new Date(Date.UTC(2026, 0, 11, 15, 0, 3)).toISOString();
    const t = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory?since=${encodeURIComponent(since)}` })).json() as TrajectoryResponse;
    expect(t.devices[0]!.samples.map((s) => s.seq)).toEqual([3, 5, 9]);
    // Thinned: one sample per device per 4 s of device time (seq = seconds here), the first of each step.
    const thin = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory?stepMs=4000` })).json() as TrajectoryResponse;
    expect(thin.devices[0]!.samples.map((s) => s.seq)).toEqual([1, 5, 9]);
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory?stepMs=0` })).statusCode).toBe(400);
    const bad = await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory?since=yesterday` });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("invalid_since");
  });

  it("rejects telemetry for unknown sessions, unregistered devices and mixed synthetic/real data", async () => {
    const id = await newSession();
    // No credential can exist for an unknown session or an unregistered device.
    expect((await ingest("ses_nope", [sample(0)])).statusCode).toBe(401);
    const cred = creds.get(`${id}/dev-1`)!;
    const other = await app.inject({
      method: "POST", url: "/v1/telemetry", headers: { authorization: `Bearer ${cred}` },
      payload: { schema: TELEMETRY_SCHEMA_ID, sessionId: id, deviceId: "dev-unknown", samples: [sample(0)] },
    });
    expect(other.statusCode).toBe(403);
    expect(other.json().error).toBe("credential_not_for_this_device");
    expect((await ingest(id, [sample(0, 1, 1, { synthetic: false })])).statusCode).toBe(422);
  });

  it("stops accepting telemetry measured after the session ends, but takes late uploads of what came before (P08-M04)", async () => {
    const id = await newSession();
    expect((await ingest(id, [sample(0)])).statusCode).toBe(202);
    const live = await ingest(id, [sample(1)]);
    expect(live.json()).toEqual({ accepted: 1, duplicates: 0 }); // no sessionEnded while running
    const e = await app.inject({ method: "POST", url: `/v1/sessions/${id}/end`, headers: auth });
    expect(e.statusCode).toBe(200);
    const later = (seq: number) => sample(seq, 50, 20, { t: new Date(Date.now() + 60_000).toISOString() });
    // Timestamps inside the session's actual interval (audit #228), not a fixed historical date.
    const during = (seq: number) => sample(seq, 50, 20, { t: new Date(Date.parse(e.json().endedAt) - 1000 + seq).toISOString() });
    // Only measured after the end: refused, nothing stored.
    const r = await ingest(id, [later(10)]);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("session_ended");
    // A phone that was offline uploads what it measured before the end (plus one reading after it, refused).
    const late = await ingest(id, [during(1), during(2), during(3), later(11)]);
    expect(late.statusCode).toBe(202);
    expect(late.json()).toEqual({ accepted: 2, duplicates: 1, sessionEnded: true, afterEnd: 1, beforeStart: 0 });
    const t = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory?deviceId=dev-1` })).json() as TrajectoryResponse;
    expect(t.devices[0]!.samples.map((s) => s.seq)).toEqual([0, 1, 2, 3]);
    // Resending is still safe after the end.
    expect((await ingest(id, [during(2)])).json()).toEqual({ accepted: 0, duplicates: 1, sessionEnded: true, afterEnd: 0, beforeStart: 0 });
  });

  it("bounds a late upload to the device's authorized interval, with the documented clock skew (audit #228)", async () => {
    const id = await newSession();
    const reg = (await pool.query<{ registered_at: Date }>("SELECT registered_at FROM session_device WHERE session_id = $1", [id])).rows[0]!.registered_at.getTime();
    const end = Date.parse((await app.inject({ method: "POST", url: `/v1/sessions/${id}/end`, headers: auth })).json().endedAt);
    const SKEW = 5 * 60 * 1000;
    const at = (seq: number, ms: number) => sample(seq, 50, 20, { t: new Date(ms).toISOString() });
    // An hour before the session: refused, never stored or credited (all refused: 409 with the counts).
    const old = await ingest(id, [at(1, reg - 3_600_000)]);
    expect(old.statusCode).toBe(409);
    expect(old.json()).toEqual({ error: "session_ended", afterEnd: 0, beforeStart: 1 });
    // A batch straddling both boundaries: exactly the start (less the skew) and exactly the end are inside.
    const r = await ingest(id, [at(2, reg - SKEW - 1), at(3, reg - SKEW), at(4, reg), at(5, end), at(6, end + 1)]);
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ accepted: 3, duplicates: 0, sessionEnded: true, afterEnd: 1, beforeStart: 1 });
    const stored = await pool.query<{ seq: string }>("SELECT seq FROM telemetry_sample WHERE session_id = $1 ORDER BY seq", [id]);
    expect(stored.rows.map((x) => Number(x.seq))).toEqual([3, 4, 5]);
    expect((await pool.query("SELECT accepted_count FROM session_device WHERE session_id = $1", [id])).rows[0].accepted_count).toBe("3");
    // A retry of the same batch is counted once: the eligible readings as duplicates.
    expect((await ingest(id, [at(2, reg - SKEW - 1), at(3, reg - SKEW), at(4, reg), at(5, end), at(6, end + 1)])).json())
      .toEqual({ accepted: 0, duplicates: 3, sessionEnded: true, afterEnd: 1, beforeStart: 1 });
  });

  describe("late-upload classification against a concurrent session end (audit #227)", () => {
    it("an upload waiting while the end commits gets the end's cutoff and is not published live", async () => {
      const id = await newSession();
      const messages: LiveMessage[] = [];
      const ws = new WebSocket(`${baseWs}/v1/sessions/${id}/live`, { headers: auth });
      ws.on("message", (d) => messages.push(JSON.parse(String(d)) as LiveMessage));
      await new Promise((r) => ws.once("message", r));
      // The end is in progress (row locked, not committed) when the upload looks the session up.
      const c = await pool.connect();
      await c.query("BEGIN");
      const { rows } = await c.query<{ ended_at: Date }>("UPDATE session SET ended_at = now() WHERE id = $1 RETURNING ended_at", [id]);
      const end = rows[0]!.ended_at.getTime();
      const pending = ingest(id, [sample(1, 50, 20, { t: new Date(end - 500).toISOString() }), sample(2, 50, 20, { t: new Date(end + 30_000).toISOString() })]);
      await new Promise((r) => setTimeout(r, 300));
      await c.query("COMMIT");
      c.release();
      const res = await pending;
      expect(res.statusCode).toBe(202);
      expect(res.json()).toEqual({ accepted: 1, duplicates: 0, sessionEnded: true, afterEnd: 1, beforeStart: 0 });
      const stored = await pool.query<{ device_time: Date }>("SELECT device_time FROM telemetry_sample WHERE session_id = $1", [id]);
      expect(stored.rows.every((x) => x.device_time.getTime() <= end)).toBe(true);
      await new Promise((r) => setTimeout(r, 150));
      ws.close();
      expect(messages.some((m) => m.type === "updates")).toBe(false);
      expect(messages.some((m) => m.type === "connection" && m.state === "live")).toBe(false);
    });

    it("an end waiting for an upload in progress takes effect after it: the upload is live, later batches are cut", async () => {
      const id = await newSession();
      // Hold the device row: the upload has the session (shared) and waits for the device.
      const c = await pool.connect();
      await c.query("BEGIN");
      await c.query("SELECT 1 FROM session_device WHERE session_id = $1 FOR UPDATE", [id]);
      const t0 = Date.now();
      const upload = ingest(id, [sample(1, 50, 20, { t: new Date(t0).toISOString() })]);
      await new Promise((r) => setTimeout(r, 200));
      const ending = app.inject({ method: "POST", url: `/v1/sessions/${id}/end`, headers: auth });
      await new Promise((r) => setTimeout(r, 200));
      await c.query("COMMIT");
      c.release();
      const [u, e] = await Promise.all([upload, ending]);
      expect(u.json()).toEqual({ accepted: 1, duplicates: 0 });
      expect(e.statusCode).toBe(200);
      const end = Date.parse(e.json().endedAt);
      // The end committed after the upload, so its stored reading precedes the end, and no deadlock occurred.
      expect(end).toBeGreaterThanOrEqual(t0 - 5 * 60 * 1000);
      const next = await ingest(id, [sample(2, 50, 20, { t: new Date(end + 1000).toISOString() })]);
      expect(next.statusCode).toBe(409);
    });
  });

  it("lists sessions and returns 404 for unknown ones", async () => {
    const id = await newSession();
    const list = (await app.inject({ method: "GET", url: "/v1/sessions" })).json();
    expect(list.sessions.map((s: { id: string }) => s.id)).toContain(id);
    expect((await app.inject({ method: "GET", url: "/v1/sessions/ses_missing/trajectory" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/sessions/bad!id" })).statusCode).toBe(400);
  });

  describe("the session list, a page at a time (#278)", () => {
    const create = async (name: string) => {
      const r = await app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { name, synthetic: true, field: SYNTHETIC_DEMO_FIELD } });
      expect(r.statusCode).toBe(201);
      return r.json().id as string;
    };
    type Page = { sessions: { id: string; endedAt: string | null }[]; next: string | null };
    const page = async (q: string, headers: Headers = auth): Promise<Page> => {
      const r = await app.inject({ method: "GET", url: `/v1/sessions${q}`, headers });
      expect(r.statusCode).toBe(200);
      return r.json() as Page;
    };
    /** Every page of a list, following `next`. */
    const all = async (q: string, limit: number, headers: Headers = auth) => {
      const ids: string[] = [];
      let after: string | null = null;
      for (let i = 0; i < 50; i++) {
        const p: Page = await page(`?${q}&limit=${limit}${after ? `&after=${after}` : ""}`, headers);
        ids.push(...p.sessions.map((s) => s.id));
        if (!p.next) break;
        after = p.next;
      }
      return ids;
    };

    it("0, 20 and 21 sessions: the last page says so; an old active session stays reachable and can be ended", async () => {
      expect(await page("")).toEqual({ sessions: [], next: null });
      const ids: string[] = [];
      for (let i = 0; i < 21; i++) ids.push(await create(`List ${i}`));
      // The oldest stays active; the newest 20 end.
      for (const id of ids.slice(1)) expect((await app.inject({ method: "POST", url: `/v1/sessions/${id}/end`, headers: auth })).statusCode).toBe(200);
      const first = await page("");
      expect(first.sessions).toHaveLength(20);
      expect(first.sessions.every((s) => s.endedAt !== null)).toBe(true);
      expect(first.next).not.toBeNull();
      const second = await page(`?after=${first.next}`);
      expect(second.sessions.map((s) => s.id)).toEqual([ids[0]]);
      expect(second.next).toBeNull();
      // In progress, whatever its age.
      expect((await page("?state=active")).sessions.map((s) => s.id)).toEqual([ids[0]]);
      expect(await all("state=ended", 7)).toEqual([...ids.slice(1)].reverse());
      // Ending the session that was hidden behind the first page.
      expect((await app.inject({ method: "POST", url: `/v1/sessions/${ids[0]}/end`, headers: auth })).statusCode).toBe(200);
      expect(await page("?state=active")).toEqual({ sessions: [], next: null });
      // Exactly 20: one page, no next.
      await pool.query("DELETE FROM session WHERE id = $1", [ids[0]]);
      const twenty = await page("");
      expect(twenty.sessions).toHaveLength(20);
      expect(twenty.next).toBeNull();
    });

    it("equal start times: every session once, no repeats, in a stable order; never another organization's", async () => {
      const ids: string[] = [];
      for (let i = 0; i < 9; i++) ids.push(await create(`Same instant ${i}`));
      await pool.query("UPDATE session SET started_at = '2026-12-14T10:00:00.123456Z' WHERE id = ANY($1)", [ids]);
      const other = await makeOrg(pool, "Elsewhere");
      const theirs = await app.inject({ method: "POST", url: "/v1/sessions", headers: other.coach, payload: { name: "Theirs", synthetic: true, field: SYNTHETIC_DEMO_FIELD } });
      await pool.query("UPDATE session SET started_at = '2026-12-14T10:00:00.123456Z' WHERE id = $1", [theirs.json().id]);
      for (const limit of [1, 2, 4, 9, 20]) {
        const seen = await all("state=all", limit);
        expect(seen).toHaveLength(9);
        expect(new Set(seen).size).toBe(9);
        expect([...seen].sort()).toEqual([...ids].sort());
        expect(seen).toEqual([...ids].sort().reverse()); // ties broken by id, descending
      }
      expect(await all("state=all", 3, other.coach)).toEqual([theirs.json().id]);
    });

    it("refuses a cursor it did not make, an unknown state and a page size out of range", async () => {
      for (const q of ["?after=not-a-cursor", `?after=${Buffer.from(JSON.stringify(["yesterday", "x"])).toString("base64url")}`, "?state=old", "?limit=0", "?limit=101", "?other=1"]) {
        expect((await app.inject({ method: "GET", url: `/v1/sessions${q}`, headers: auth })).statusCode, q).toBe(400);
      }
    });
  });

  it("registers many athletes; device and athlete identifiers are each unique per session", async () => {
    const id = await newSession();
    for (let i = 2; i <= 22; i++) expect((await register(id, `dev-${i}`)).statusCode).toBe(201);
    const dupDevice = await register(id, "dev-2", { athleteId: "someone-else" });
    expect(dupDevice.statusCode).toBe(409);
    expect(dupDevice.json().error).toBe("device_already_registered");
    const dupAthlete = await register(id, "dev-99", { athleteId: "ath-1" });
    expect(dupAthlete.statusCode).toBe(409);
    expect(dupAthlete.json().error).toBe("athlete_already_registered");
    const bad = await register(id, "dev-100", { marker: "1234" });
    expect(bad.statusCode).toBe(400);
    const detail = (await app.inject({ method: "GET", url: `/v1/sessions/${id}` })).json();
    expect(detail.devices).toHaveLength(22);
  });

  it("accepts local field coordinates (x/y) and records how position was reported", async () => {
    const id = await newSession();
    const local = { seq: 0, t: "2026-01-11T15:00:00Z", x: 12.5, y: 30, synthetic: true };
    expect((await ingest(id, [local, sample(1, 40, 20)])).statusCode).toBe(202);
    const t = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory` })).json() as TrajectoryResponse;
    const [a, b] = t.devices[0]!.samples;
    expect(a).toMatchObject({ x: 12.5, y: 30, lat: null, lon: null, positionInput: "field" });
    expect(b!.positionInput).toBe("geographic");
    expect(t.devices[0]!.athleteId).toBe("ath-1");
  });

  it("rejects invalid packets: both coordinate kinds, half a coordinate, out-of-range, future time, old schema", async () => {
    const id = await newSession();
    const t = "2026-01-11T15:00:00Z";
    const bad = [
      { seq: 0, t, ...at(1, 1), x: 1, y: 1, synthetic: true },
      { seq: 0, t, x: 1, synthetic: true },
      { seq: 0, t, lat: 91, lon: 0, synthetic: true },
      { seq: 0, t, hr: 0, synthetic: true },
      { seq: 0, t, battery: 1.5, synthetic: true },
      { seq: -1, t, synthetic: true },
      { seq: 0, t, synthetic: true, extra: 1 },
    ];
    for (const b of bad) expect((await ingest(id, [b])).statusCode, JSON.stringify(b)).toBe(400);
    const future = await ingest(id, [{ seq: 0, t: new Date(Date.now() + 3_600_000).toISOString(), synthetic: true }]);
    expect(future.statusCode).toBe(422);
    expect(future.json()).toMatchObject({ error: "sample_time_in_future", seqs: [0] });
    const oldSchema = await app.inject({
      method: "POST", url: "/v1/telemetry",
      payload: { schema: "kinetics.telemetry/0", sessionId: id, deviceId: "dev-1", samples: [sample(0)] },
    });
    expect(oldSchema.statusCode).toBe(400);
    expect((await pool.query("SELECT count(*)::int AS n FROM telemetry_sample")).rows[0].n).toBe(0);
  });

  it("counts duplicates and late arrivals per device without distorting stored data", async () => {
    const id = await newSession();
    await ingest(id, [sample(0), sample(1), sample(3)]);
    await ingest(id, [sample(1), sample(3)]); // resends
    await ingest(id, [sample(2)]); // delayed: newer seq 3 already stored
    await ingest(id, [sample(5), sample(4)]); // out of order within a batch
    const detail = (await app.inject({ method: "GET", url: `/v1/sessions/${id}` })).json();
    expect(detail.devices[0].counters).toEqual({ accepted: 6, duplicates: 2, late: 2 });
    const { rows } = await pool.query("SELECT seq FROM telemetry_sample WHERE late ORDER BY seq");
    expect(rows.map((r) => Number(r.seq))).toEqual([2, 4]);
    expect((await pool.query("SELECT count(*)::int AS n FROM telemetry_sample")).rows[0].n).toBe(6);
  });

  it("keeps late detection exact under concurrent batches for one device", async () => {
    const id = await newSession();
    await Promise.all(Array.from({ length: 10 }, (_, i) => ingest(id, [sample(i)])));
    const detail = (await app.inject({ method: "GET", url: `/v1/sessions/${id}` })).json();
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM telemetry_sample WHERE late");
    expect(detail.devices[0].counters.accepted).toBe(10);
    expect(detail.devices[0].counters.late).toBe(rows[0].n);
  });

  it("flags a truncated trajectory and keeps it a time-ordered prefix for every device", async () => {
    const id = await newSession();
    expect((await register(id, "dev-2")).statusCode).toBe(201);
    await ingest(id, [sample(0), sample(1), sample(2)]);
    await ingest(id, [sample(0), sample(1), sample(2)], undefined, "dev-2");
    const { byDevice, truncated } = await trajectoryRepo(pool, id, undefined, 4);
    expect(truncated).toBe(true);
    expect(byDevice.get("dev-1")!.map((s) => s.seq)).toEqual([0, 1]);
    expect(byDevice.get("dev-2")!.map((s) => s.seq)).toEqual([0, 1]);
    const full = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory` })).json() as TrajectoryResponse;
    expect(full.truncated).toBe(false);
  });

  it("allows real sessions only as consented adult developer tests (no athlete data before P07)", async () => {
    const create = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { name: "Real", field: SYNTHETIC_DEMO_FIELD, ...payload } });
    expect((await create({ synthetic: false })).statusCode).toBe(400);
    expect((await create({ synthetic: false, purpose: "developer_test" })).statusCode).toBe(400);
    expect((await create({ synthetic: true, purpose: "developer_test", adultDeveloperConsent: true })).statusCode).toBe(400);
    const ok = await create({ synthetic: false, purpose: "developer_test", adultDeveloperConsent: true });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ synthetic: false, purpose: "developer_test" });
    expect((await create({ synthetic: true })).json().purpose).toBe("synthetic_demo");
  });

  it("reports health", async () => {
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ ok: true });
  });

  it("keeps coordinates of a whole-field sweep on the field", async () => {
    const id = await newSession();
    await ingest(id, [sample(0, 0.5, 0.5), sample(1, FIELD_LENGTH_M - 0.5, FIELD_WIDTH_M - 0.5)]);
    const t = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory` })).json() as TrajectoryResponse;
    const [a, b] = t.devices[0]!.samples;
    expect(a!.x).toBeCloseTo(0.5, 3);
    expect(b!.y).toBeCloseTo(FIELD_WIDTH_M - 0.5, 3);
  });
});

describe("team membership and session events (P04-M01)", () => {
  it("registers team and playing position; both optional, unknown stays null", async () => {
    const id = await newSession();
    const r = await register(id, "dev-2", { marker: "7", team: " Offense ", playingPosition: "QB" });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ team: "Offense", playingPosition: "QB" });
    const d = (await app.inject({ method: "GET", url: `/v1/sessions/${id}` })).json().devices;
    expect(d.find((x: { deviceId: string }) => x.deviceId === "dev-1")).toMatchObject({ team: null, playingPosition: null });
    expect(d.find((x: { deviceId: string }) => x.deviceId === "dev-2")).toMatchObject({ team: "Offense", playingPosition: "QB" });
    expect((await register(id, "dev-3", { athleteId: "a3", playingPosition: "TOOLONGPOS" })).statusCode).toBe(400);
    expect((await register(id, "dev-4", { athleteId: "a4", team: "" })).statusCode).toBe(400);
  });

  const post = (id: string, payload: unknown, headers: Record<string, string> = auth) =>
    app.inject({ method: "POST", url: `/v1/sessions/${id}/events`, headers, payload: payload as Record<string, unknown> });

  it("records marks and drills on the data timeline, in order, and validates them", async () => {
    const id = await newSession();
    expect((await post(id, { kind: "mark" }, {})).statusCode).toBe(401);
    expect((await post(id, { kind: "drill_start" })).statusCode).toBe(400); // a drill needs a name
    expect((await post(id, { kind: "drill_end", deviceId: "dev-1" })).statusCode).toBe(400); // only marks name athletes
    expect((await post(id, { kind: "mark", deviceId: "nobody" })).statusCode).toBe(404);
    expect((await post(id, { kind: "mark", extra: 1 })).statusCode).toBe(400);
    expect((await post(id, { kind: "mark", t: new Date(Date.now() + 10 * 60_000).toISOString() })).statusCode).toBe(422);
    expect((await post("ses_none", { kind: "mark" })).statusCode).toBe(404);

    const a = await post(id, { kind: "drill_start", label: "Routes on air", t: "2026-01-11T15:00:00Z" });
    expect(a.statusCode).toBe(201);
    expect(a.json()).toMatchObject({ kind: "drill_start", label: "Routes on air", t: "2026-01-11T15:00:00.000Z", source: "coach", deviceId: null });
    const m = await post(id, { kind: "mark", label: "Good rep", deviceId: "dev-1", t: "2026-01-11T15:00:42.5Z" });
    expect(m.json()).toMatchObject({ kind: "mark", deviceId: "dev-1", t: "2026-01-11T15:00:42.500Z" });
    await post(id, { kind: "mark", t: "2026-01-11T15:00:10Z" }); // marked late, earlier on the timeline
    const before = Date.now();
    const now = (await post(id, { kind: "drill_end", label: "Routes on air" })).json();
    expect(Date.parse(now.t)).toBeGreaterThanOrEqual(before - 1000); // no t: the server's time

    const list = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/events` })).json().events;
    expect(list.map((e: { kind: string; t: string }) => [e.kind, e.t.slice(11, 19)])).toEqual([
      ["drill_start", "15:00:00"], ["mark", "15:00:10"], ["mark", "15:00:42"], ["drill_end", now.t.slice(11, 19)],
    ]);
    expect(list.find((e: { label: string | null }) => e.label === null)).toMatchObject({ kind: "mark", label: null });

    // Events are recorded only while the session runs.
    await app.inject({ method: "POST", url: `/v1/sessions/${id}/end`, headers: auth });
    expect((await post(id, { kind: "mark" })).statusCode).toBe(409);
  });
});

describe("advanced replay (P06-M01)", () => {
  it("returns every stored sample as rounded columns in device-time order, gzipped when asked", async () => {
    const id = await newSession();
    await register(id, "dev-2", { marker: "7", athleteId: "ath-2", capabilities: { ...CAPS, hr: true } });
    await ingest(id, [sample(5, 50, 20, { speed: 3.14159, heading: 90.04 }), sample(2, 51.234, 20)]);
    await ingest(id, [sample(3), { seq: 4, t: new Date(Date.UTC(2026, 0, 11, 15, 0, 4)).toISOString(), speed: 1, synthetic: true }]);
    await ingest(id, [sample(1, 60, 25, { hr: 151.26, source: { position: null, hr: "synthetic.hr-model/1" } })], undefined, "dev-2");
    const r = await app.inject({ method: "GET", url: `/v1/sessions/${id}/replay` });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-encoding"]).toBeUndefined();
    const body = r.json() as ReplayResponse;
    expect(body).toMatchObject({ version: "p06-m01", sessionId: id, t0: "2026-01-11T15:00:01.000Z", rows: 5, truncated: false, hrSources: ["synthetic.hr-model/1"] });
    const d1 = body.devices.find((d) => d.deviceId === "dev-1")!;
    expect(d1.seq).toEqual([2, 3, 4, 5]); // late arrival in its true place
    expect(d1.dt).toEqual([1000, 2000, 3000, 4000]);
    expect(d1.x[0]).toBeCloseTo(51.23, 2);
    expect(Math.round(d1.x[0]! * 100)).toBe(d1.x[0]! * 100); // rounded to 0.01 m
    expect(d1.x[2]).toBeNull(); // no position: null, never 0
    expect(d1.speed[3]).toBe(3.14);
    expect(d1.heading[3]).toBe(90);
    expect(d1.hr).toEqual([null, null, null, null]);
    expect(d1.hrSrc).toEqual([null, null, null, null]);
    expect(d1.synthetic).toBe(true);
    const d2 = body.devices.find((d) => d.deviceId === "dev-2")!;
    expect(d2).toMatchObject({ dt: [0], hr: [151.3], hrSrc: [0] });

    // Small bodies are sent as they are; larger ones gzipped when the client accepts it.
    const small = await app.inject({ method: "GET", url: `/v1/sessions/${id}/replay`, headers: { ...auth, "accept-encoding": "gzip, deflate" } });
    expect(small.headers["content-encoding"]).toBeUndefined();
    await ingest(id, Array.from({ length: 50 }, (_, i) => sample(10 + i, 40 + i / 3, 20)));
    const full = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/replay` })).json() as ReplayResponse;
    const gz = await app.inject({ method: "GET", url: `/v1/sessions/${id}/replay`, headers: { ...auth, "accept-encoding": "gzip, deflate" } });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.headers.vary).toBe("accept-encoding");
    expect(JSON.parse(gunzipSync(gz.rawPayload).toString("utf8"))).toEqual(full);

    expect((await app.inject({ method: "GET", url: "/v1/sessions/ses_missing/replay" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/sessions/bad%20id/replay" })).statusCode).toBe(400);
  });

  it("lists every registered device, even with nothing recorded", async () => {
    const id = await newSession();
    const body = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/replay` })).json() as ReplayResponse;
    expect(body).toMatchObject({ t0: null, rows: 0, truncated: false });
    expect(body.devices).toEqual([expect.objectContaining({ deviceId: "dev-1", dt: [] })]);
  });

  it("honors explicit gzip exclusions and case-insensitive encoding headers (audit #31)", async () => {
    const id = await newSession();
    await ingest(id, Array.from({ length: 60 }, (_, i) => sample(1 + i, 40 + i / 3, 20)));

    const noHeader = await app.inject({ method: "GET", url: `/v1/sessions/${id}/replay`, headers: auth });
    expect(noHeader.statusCode).toBe(200);
    expect(noHeader.headers["content-encoding"]).toBeUndefined();
    expect(noHeader.headers.vary).toBe("accept-encoding");
    const identity = noHeader.json() as ReplayResponse;

    const excluded = await app.inject({
      method: "GET",
      url: `/v1/sessions/${id}/replay`,
      headers: { ...auth, "accept-encoding": "gzip;q=0, identity" },
    });
    expect(excluded.statusCode).toBe(200);
    expect(excluded.headers["content-encoding"]).toBeUndefined();
    expect(excluded.headers.vary).toBe("accept-encoding");
    expect(excluded.json()).toEqual(identity);

    const mixedCase = await app.inject({
      method: "GET",
      url: `/v1/sessions/${id}/replay`,
      headers: { ...auth, "accept-encoding": "deflate, GZIP" },
    });
    expect(mixedCase.statusCode).toBe(200);
    expect(mixedCase.headers["content-encoding"]).toBe("gzip");
    expect(mixedCase.headers.vary).toBe("accept-encoding");
    expect(JSON.parse(gunzipSync(mixedCase.rawPayload).toString("utf8"))).toEqual(identity);
  });
});

describe("spatial analytics (P06-M02)", () => {
  const post = (id: string, payload: unknown) =>
    app.inject({ method: "POST", url: `/v1/sessions/${id}/events`, headers: auth, payload: payload as Record<string, unknown> });
  const get = (id: string, q = "", headers: Record<string, string> = auth) => app.inject({ method: "GET", url: `/v1/sessions/${id}/spatial${q}`, headers });

  it("places a drill's time and distance on the field from stored positions, with accuracy and snapshots", async () => {
    const id = await newSession();
    // 4 m/s along the field at y = 20 m for 30 s at 1 Hz (hAcc 3 m), then 10 s standing at x = 130 (off the field).
    const samples = [];
    for (let s = 0; s <= 40; s++) samples.push(sample(s, s <= 30 ? 10 + 3 * s : 105, 20, { speed: s <= 30 ? 3 : 0 }));
    await ingest(id, samples);
    const drill = (await post(id, { kind: "drill_start", label: "Routes", t: "2026-01-11T15:00:00Z" })).json();
    await post(id, { kind: "drill_end", label: "Routes", t: "2026-01-11T15:00:30Z" });

    const r = await get(id, `?window=${drill.id}&routes=dev-1`);
    expect(r.statusCode).toBe(200);
    const body = r.json() as SpatialResponse;
    expect(body).toMatchObject({ version: "p06-m02", sessionId: id, steps: 31, truncated: false, synthetic: true });
    expect(body.window).toMatchObject({ kind: "drill", label: "Routes" });
    const a = body.athletes[0]!;
    expect(a).toMatchObject({ deviceId: "dev-1", marker: "12", expectedIntervalS: 1 });
    expect(a.onFieldS).toBeCloseTo(30, 3);
    expect(a.distanceM!).toBeCloseTo(90, 3);
    expect(a.hsrM).toBe(0); // 3 m/s is below the high-speed threshold
    expect(a.quality).toMatchObject({ positions: 30, medianHAccM: 3, lowAccuracy: 0 });
    let t = 0;
    for (let i = 0; i < a.cells.length; i += 4) t += a.cells[i + 1]!;
    expect(t).toBeCloseTo(30, 1);
    expect(a.track).toHaveLength(62);
    expect(a.track[0]).toBeCloseTo(10, 1);
    expect(a.track[1]).toBeCloseTo(20, 1);
    expect(a.track[60]).toBeCloseTo(100, 1); // the last snapshot is at the window end
    expect(a.route).toHaveLength(1);
    expect(a.route[0]!.length).toBe(4); // a straight line simplifies to its ends
    expect(a.centroid!.y).toBeCloseTo(20, 1);
    // Routes only when asked for.
    expect(((await get(id, `?window=${drill.id}`)).json() as SpatialResponse).athletes[0]!.route).toEqual([]);

    // A time range (from the replay): only its part counts.
    const range = (await get(id, "?from=2026-01-11T15:00:00Z&to=2026-01-11T15:00:10Z")).json() as SpatialResponse;
    expect(range.window).toMatchObject({ id: "range", kind: "range" });
    expect(range.steps).toBe(11);
    expect(range.athletes[0]!.onFieldS).toBeCloseTo(10, 3);
    // gzip when accepted
    const gz = await get(id, `?window=${drill.id}`, { ...auth, "accept-encoding": "gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(JSON.parse(gunzipSync(gz.rawPayload).toString("utf8")).athletes[0].distanceM).toBe(a.distanceM);
  });

  it("keeps an out-and-back turn in the route and never snapshots positions outside the window (P08-R01 #32, #35)", async () => {
    const id = await newSession();
    // x = 10, 16, 12 m at y = 8 m, one per second: the athlete turns 4 m beyond where they end.
    await ingest(id, [sample(0, 10, 8), sample(1, 16, 8), sample(2, 12, 8)]);
    const full = (await get(id, "?from=2026-01-11T15:00:00Z&to=2026-01-11T15:00:03Z&routes=dev-1")).json() as SpatialResponse;
    const route = full.athletes[0]!.route;
    expect(route).toHaveLength(1);
    const xs = route[0]!.filter((_, i) => i % 2 === 0);
    expect(xs).toHaveLength(3);
    expect(xs[1]).toBeCloseTo(16, 1);
    // Range 0.4–1.4 s: the 0.4 s step has no in-window fix within half a second (the fix at 0 s is before the start).
    const part = (await get(id, "?from=2026-01-11T15:00:00.400Z&to=2026-01-11T15:00:01.400Z")).json() as SpatialResponse;
    const tr = part.athletes[0]!.track;
    expect(tr.slice(0, 2)).toEqual([null, null]);
    expect(tr[2]).toBeCloseTo(16, 1);
    expect(part.athletes[0]!.trackHAcc).toEqual({ medianM: 3, unknown: 0, n: 1 });
  });

  it("places a clipped interval at its admitted midpoint, and counts a range between two fixes (P08-R01 #36, #42)", async () => {
    const id = await newSession();
    // x = 6 → 12 m at y = 5 m over 0–2 s, device speed 3 m/s.
    await ingest(id, [sample(0, 6, 5, { speed: 3 }), sample(2, 12, 5, { speed: 3 })]);
    const clipped = (await get(id, "?from=2026-01-11T15:00:01.600Z&to=2026-01-11T15:00:02.600Z")).json() as SpatialResponse;
    const c = clipped.athletes[0]!;
    expect(c.onFieldS).toBeCloseTo(0.4, 9);
    expect(c.centroid).toEqual({ x: 11.4, y: 5 });
    expect(c.regions[0]).toBe(1); // goal line to 20, not the end zone
    // 0.5–1.5 s: no fix inside the range, both ends within the gap rule.
    const mid = (await get(id, "?from=2026-01-11T15:00:00.500Z&to=2026-01-11T15:00:01.500Z")).json() as SpatialResponse;
    const m = mid.athletes[0]!;
    expect(m.quality).toMatchObject({ positions: 0, positionCoverage: 1, coveredS: 1 });
    expect(m.onFieldS).toBe(1);
    expect(m.distanceM).toBe(3);
    expect(m.areaHAcc).toEqual({ medianM: 3, unknown: 0, n: 2 });
    expect(m.track.every((v) => v === null)).toBe(true);
    let cellS = 0;
    for (let i = 0; i < m.cells.length; i += 4) cellS += m.cells[i + 1]!;
    expect(cellS).toBe(1);
  });

  it("validates its parameters", async () => {
    const id = await newSession();
    expect((await get(id)).statusCode).toBe(200);
    expect((await get(id, "?window=evt_none")).statusCode).toBe(404);
    expect((await get(id, "?vHsr=50")).json().error).toBe("invalid_vHsr");
    expect((await get(id, "?routes=a,b,c,d,e")).json().error).toBe("invalid_routes");
    expect((await get(id, "?routes=bad%20id")).json().error).toBe("invalid_routes");
    expect((await get(id, "?from=yesterday&to=today")).json().error).toBe("invalid_range");
    expect((await get(id, "?from=2026-01-11T15:00:00Z&to=2026-01-11T15:00:00.5Z")).json().error).toBe("invalid_range");
    expect((await get(id, "?from=2026-01-11T00:00:00Z&to=2026-01-12T00:00:00Z")).json().error).toBe("invalid_range");
    expect((await get("ses_none")).statusCode).toBe(404);
    expect((await get("bad%20id")).statusCode).toBe(400);
    const empty = (await get(id)).json() as SpatialResponse;
    expect(empty.athletes[0]).toMatchObject({ onFieldS: 0, distanceM: null, centroid: null, cells: [], route: [] });
  });
});

describe("spatial work budget (P08-R01 #43)", () => {
  let small: FastifyInstance;
  beforeAll(async () => {
    small = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, maxSpatialAthleteSteps: 150 });
    actAs(small, auth);
  });
  afterAll(async () => {
    await small?.close();
  });
  const get = (a: FastifyInstance, id: string, q = "") => a.inject({ method: "GET", url: `/v1/sessions/${id}/spatial${q}`, headers: auth });
  const range = (fromS: number, toS: number) =>
    `?from=${new Date(Date.UTC(2026, 0, 11, 15, 0, fromS)).toISOString()}&to=${new Date(Date.UTC(2026, 0, 11, 15, 0, toS)).toISOString()}`;
  const walk = (n: number) => Array.from({ length: n + 1 }, (_, s) => sample(s, 10 + (s % 50), 20));

  it("costs nothing for athletes without data, and refuses every window over the budget before building tracks", async () => {
    const id = await newSession();
    expect((await register(id, "dev-2")).statusCode).toBe(201);
    expect((await register(id, "dev-3")).statusCode).toBe(201);
    expect((await ingest(id, walk(220))).statusCode).toBe(202);

    // 100 s with one athlete with positions: 101 athlete-steps fit in 150; the same answer as without the budget.
    const ok = await get(small, id, range(0, 100));
    expect(ok.statusCode).toBe(200);
    const body = ok.json() as SpatialResponse;
    expect(body.steps).toBe(101);
    expect(body.athletes).toHaveLength(3);
    const byId = new Map(body.athletes.map((a) => [a.deviceId, a]));
    expect(byId.get("dev-1")!.track).toHaveLength(202);
    // Athletes without data get no dense array of nulls.
    expect(byId.get("dev-2")!.track).toEqual([]);
    expect(byId.get("dev-3")!.track).toEqual([]);
    const ref = (await get(app, id, range(0, 100))).json() as SpatialResponse;
    expect(ref.athletes.map((a) => [a.deviceId, a.distanceM, a.onFieldS, a.track.length])).toEqual(
      body.athletes.map((a) => [a.deviceId, a.distanceM, a.onFieldS, a.track.length]),
    );

    // A range of 200 s is over the budget even for one athlete.
    const long = await get(small, id, range(0, 200));
    expect(long.statusCode).toBe(422);
    expect(long.json()).toMatchObject({ error: "window_too_large", steps: 201, athletes: 1, maxAthleteSteps: 150, maxSpanS: 150 });
    expect(long.json().message).toMatch(/shorter range/);

    // A drill window is checked the same way.
    const drill = (await app.inject({
      method: "POST", url: `/v1/sessions/${id}/events`, headers: auth,
      payload: { kind: "drill_start", label: "Long", t: "2026-01-11T15:00:00Z" },
    })).json();
    await app.inject({ method: "POST", url: `/v1/sessions/${id}/events`, headers: auth, payload: { kind: "drill_end", label: "Long", t: "2026-01-11T15:03:20Z" } });
    const d = await get(small, id, `?window=${drill.id}`);
    expect(d.statusCode).toBe(422);
    expect(d.json()).toMatchObject({ error: "window_too_large", window: { kind: "drill" } });

    // So is the whole session (an hour long here).
    await pool.query("UPDATE session SET started_at = started_at - interval '1 hour' WHERE id = $1", [id]);
    const whole = await get(small, id);
    expect(whole.statusCode).toBe(422);
    expect(whole.json()).toMatchObject({ error: "window_too_large", window: { kind: "session" } });
    expect(whole.json().steps).toBeGreaterThan(3600);
  });

  it("counts every athlete with positions in the window", async () => {
    const id = await newSession();
    expect((await register(id, "dev-2")).statusCode).toBe(201);
    expect((await ingest(id, walk(100))).statusCode).toBe(202);
    expect((await get(small, id, range(0, 100))).statusCode).toBe(200);
    expect((await ingest(id, walk(100), undefined, "dev-2")).statusCode).toBe(202);
    const r = await get(small, id, range(0, 100));
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: "window_too_large", steps: 101, athletes: 2, maxSpanS: 75 });
    // Half the range fits for both.
    expect((await get(small, id, range(0, 70))).statusCode).toBe(200);
  });
});

describe("WebSocket live stream", () => {
  function connect(id: string) {
    const ws = new WebSocket(`${baseWs}/v1/sessions/${id}/live`, { headers: auth });
    const messages: LiveMessage[] = [];
    const waiters: Array<() => void> = [];
    ws.on("message", (d) => { messages.push(JSON.parse(String(d))); waiters.splice(0).forEach((w) => w()); });
    const waitFor = async (pred: (m: LiveMessage) => boolean, ms = 3000): Promise<LiveMessage> => {
      const deadline = Date.now() + ms;
      for (;;) {
        const hit = messages.find(pred);
        if (hit) return hit;
        if (Date.now() > deadline) throw new Error(`timed out; got ${JSON.stringify(messages)}`);
        await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 50); });
      }
    };
    return { ws, messages, waitFor };
  }

  it("keeps heart-rate provenance (synthetic model) in storage, the trajectory, the snapshot and live updates", async () => {
    const id = await newSession();
    const src = { position: "phantom.gnss", hr: "synthetic.hr-model/1" };
    await ingest(id, [sample(0, 10, 10, { hr: 131, source: src }), sample(1, 11, 10, { hr: null, source: { position: "phantom.gnss", hr: null } })]);
    const { rows } = await pool.query("SELECT seq, hr_bpm, source FROM telemetry_sample ORDER BY seq");
    expect(rows[0].source.hr).toBe("synthetic.hr-model/1");
    const traj = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/trajectory` })).json() as TrajectoryResponse;
    expect(traj.devices[0]!.samples.map((s) => [s.hr, s.hrSource])).toEqual([[131, "synthetic.hr-model/1"], [null, null]]);

    const c = connect(id);
    const snap = await c.waitFor((m) => m.type === "snapshot");
    expect(snap.type === "snapshot" && snap.devices[0]!.latest!.hrSource).toBeNull(); // latest (seq 1) has no reading
    await ingest(id, [sample(2, 12, 10, { hr: 150, source: src })]);
    const live = await c.waitFor((m) => m.type === "updates" && m.updates.some((u) => u.sample?.seq === 2));
    const u = live.type === "updates" ? live.updates.find((x) => x.sample?.seq === 2)! : null;
    expect(u!.sample).toMatchObject({ hr: 150, hrSource: "synthetic.hr-model/1", synthetic: true });
    c.ws.close();
  });

  it("publishes only the rows PostgreSQL stored; duplicates move neither the live view nor late counts (audit #4)", async () => {
    const id = await newSession();
    const T = (s: number) => new Date(Date.UTC(2026, 0, 11, 15, 0, s)).toISOString();
    const c = connect(id);
    await c.waitFor((m) => m.type === "snapshot");
    // seq 5 twice in one batch, the second with a later time and another position; then seq 6.
    const r1 = await ingest(id, [sample(5, 10, 10), sample(5, 90, 40, { t: T(50) }), sample(6, 20, 10)]);
    expect(r1.json()).toEqual({ accepted: 2, duplicates: 1 });
    await c.waitFor((m) => m.type === "updates" && m.updates.some((u) => u.sample?.seq === 6));
    // A resend of stored seq 6 with a later time, then a new point after the stored data.
    const r2 = await ingest(id, [sample(6, 80, 40, { t: T(60) }), sample(7, 21, 10)]);
    expect(r2.json()).toEqual({ accepted: 1, duplicates: 1 });
    const live = await c.waitFor((m) => m.type === "updates" && m.updates.some((u) => u.sample?.seq === 7));
    c.ws.close();

    const { rows } = await pool.query("SELECT seq, device_time, x_m, late FROM telemetry_sample ORDER BY seq");
    expect(rows.map((r) => [Number(r.seq), (r.device_time as Date).toISOString(), Math.round(r.x_m), r.late])).toEqual([
      [5, T(5), 10, false], [6, T(6), 20, false], [7, T(7), 21, false],
    ]);
    const sd = await pool.query("SELECT max_device_time, late_count::int, duplicate_count::int FROM session_device WHERE session_id = $1", [id]);
    expect(sd.rows[0]).toMatchObject({ max_device_time: new Date(T(7)), late_count: 0, duplicate_count: 2 });

    // Every live sample matches a stored row; the discarded positions never appeared.
    const shown = c.messages.flatMap((m) => (m.type === "updates" ? m.updates.flatMap((u) => [u.sample, ...u.recent]) : []))
      .filter((s): s is NonNullable<typeof s> => s !== null);
    expect(shown.length).toBeGreaterThan(0);
    for (const s of shown) {
      const row = rows.find((r) => Number(r.seq) === s.seq)!;
      expect([s.t, Math.round(s.x!)]).toEqual([(row.device_time as Date).toISOString(), Math.round(row.x_m)]);
    }
    const u = live.type === "updates" ? live.updates[0]! : null;
    expect(u!.sample).toMatchObject({ seq: 7, t: T(7) });
    expect(u!.counters).toEqual({ accepted: 3, duplicates: 2, late: 0 });
  });

  it("sends a snapshot, then live samples; late samples are not shown as current", async () => {
    const id = await newSession();
    await ingest(id, [sample(0, 10, 10)]);
    const c = connect(id);
    const snap = await c.waitFor((m) => m.type === "snapshot");
    expect(snap.type === "snapshot" && snap.devices[0]!.latest!.seq).toBe(0);
    expect(snap.type === "snapshot" && snap.devices[0]!.state).toBe("live");

    const seqOf = (m: LiveMessage) => (m.type === "updates" ? m.updates.map((u) => u.sample?.seq ?? null) : []);
    await ingest(id, [sample(3, 40, 20)]);
    const live = await c.waitFor((m) => seqOf(m).includes(3));
    expect(live.type === "updates" && live.updates[0]!.sample!.x).toBeCloseTo(40, 3);

    await ingest(id, [sample(2, 12, 12)]); // arrives late
    await c.waitFor((m) => m.type === "updates" && m.updates[0]!.counters.late === 1);
    await ingest(id, [sample(4, 41, 21)]);
    await c.waitFor((m) => seqOf(m).includes(4));
    expect(c.messages.some((m) => seqOf(m).includes(2))).toBe(false);
    c.ws.close();
  });

  it("snapshot carries athlete, marker, capabilities and counters; new devices are announced", async () => {
    const id = await newSession();
    await ingest(id, [sample(0), sample(0)]);
    const c = connect(id);
    const snap = await c.waitFor((m) => m.type === "snapshot");
    expect(snap.type === "snapshot" && snap.devices[0]).toMatchObject({
      deviceId: "dev-1", athleteId: "ath-1", marker: "12", capabilities: CAPS,
      counters: { accepted: 1, duplicates: 1, late: 0 },
    });
    expect((await register(id, "dev-2", { marker: "7" })).statusCode).toBe(201);
    const reg = await c.waitFor((m) => m.type === "device_registered");
    expect(reg.type === "device_registered" && reg.device).toMatchObject({ deviceId: "dev-2", marker: "7" });
    c.ws.close();
  });

  it("marks a silent device stale, then offline, while others stay live", async () => {
    const id = await newSession();
    expect((await register(id, "fast", { expectedIntervalS: 0.1 })).statusCode).toBe(201);
    const c = connect(id);
    await c.waitFor((m) => m.type === "snapshot");
    await ingest(id, [sample(0)], undefined, "fast");
    await c.waitFor((m) => m.type === "connection" && m.deviceId === "fast" && m.state === "live");
    await c.waitFor((m) => m.type === "connection" && m.deviceId === "fast" && m.state === "stale", 2000);
    await c.waitFor((m) => m.type === "connection" && m.deviceId === "fast" && m.state === "offline", 3000);
    c.ws.close();
  });

  it("announces the end of the session", async () => {
    const id = await newSession();
    const c = connect(id);
    await c.waitFor((m) => m.type === "snapshot");
    await app.inject({ method: "POST", url: `/v1/sessions/${id}/end`, headers: auth });
    await c.waitFor((m) => m.type === "session_ended");
    c.ws.close();
  });

  it("snapshot and live messages carry session events (marks and drills, P04-M01)", async () => {
    const id = await newSession();
    const drill = await app.inject({
      method: "POST", url: `/v1/sessions/${id}/events`, headers: auth,
      payload: { kind: "drill_start", label: "Coverage drill", t: "2026-01-11T15:00:00Z", source: "simulator" },
    });
    expect(drill.statusCode).toBe(201);
    const c = connect(id);
    const snap = await c.waitFor((m) => m.type === "snapshot");
    expect(snap.type === "snapshot" && snap.events).toMatchObject([{ kind: "drill_start", label: "Coverage drill", source: "simulator" }]);
    await app.inject({ method: "POST", url: `/v1/sessions/${id}/events`, headers: auth, payload: { kind: "mark", label: "Good rep", deviceId: "dev-1" } });
    const ev = await c.waitFor((m) => m.type === "event");
    expect(ev.type === "event" && ev.event).toMatchObject({ kind: "mark", label: "Good rep", deviceId: "dev-1", source: "coach" });
    c.ws.close();
  });

  it("closes the socket for unknown sessions", async () => {
    const ws = new WebSocket(`${baseWs}/v1/sessions/ses_nope/live`, { headers: auth });
    const code = await new Promise<number>((r) => ws.on("close", (c) => r(c)));
    expect(code).toBe(4404);
  });
});

describe("foundational metrics (P05-M01)", () => {
  const post = (id: string, payload: unknown) =>
    app.inject({ method: "POST", url: `/v1/sessions/${id}/events`, headers: auth, payload: payload as Record<string, unknown> });
  const get = (id: string, q = "") => app.inject({ method: "GET", url: `/v1/sessions/${id}/metrics${q}` });

  it("computes a drill's metrics from stored telemetry, with versions, parameters and data quality", async () => {
    const id = await newSession();
    // 4 m/s along the field for 30 s at 1 Hz (device speed reported), then 10 s standing still.
    const samples = [];
    for (let s = 0; s <= 40; s++) samples.push(sample(s, s <= 30 ? 10 + 4 * s : 130, 20, { speed: s <= 30 ? 4 : 0 }));
    // Sent out of order, with resends.
    await ingest(id, samples.slice(20));
    await ingest(id, samples.slice(0, 25));
    const drill = (await post(id, { kind: "drill_start", label: "Conditioning", t: "2026-01-11T15:00:00Z" })).json();
    await post(id, { kind: "drill_end", label: "Conditioning", t: "2026-01-11T15:00:30Z" });

    const r = await get(id, `?window=${drill.id}`);
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.version).toBe("p05-m01");
    expect(body.window).toMatchObject({ kind: "drill", label: "Conditioning", from: "2026-01-11T15:00:00.000Z", to: "2026-01-11T15:00:30.000Z" });
    expect(body.windows.map((w: { kind: string }) => w.kind)).toEqual(["session", "drill"]);
    expect(body.params.vSprint).toBeCloseTo(23 / 3.6, 6);
    const a = body.athletes[0];
    const val = (k: string) => a.metrics.find((x: { id: string }) => x.id === k);
    expect(val("distance")).toMatchObject({ version: "v0", unit: "m", reason: null });
    expect(val("distance").value).toBeCloseTo(120, 3);
    expect(val("time.moving").value).toBeCloseTo(30, 3);
    expect(val("distance").flags).toContain("low_rate");
    expect(val("hr.mean")).toMatchObject({ value: null, reason: "no_hr_sensor" });
    expect(a.quality).toMatchObject({ speedSource: "device", gaps: 0, duplicates: 0 });
    expect(a.quality.coverage).toBeCloseTo(1, 3);

    // The whole session started "now": these January samples are outside it, so nothing is measured, and nothing is 0.
    const whole = (await get(id)).json();
    expect(whole.window.kind).toBe("session");
    expect(whole.athletes[0].metrics.find((x: { id: string }) => x.id === "distance")).toMatchObject({ value: null, reason: "no_movement_data" });
  });

  it("takes thresholds and maximum heart rates, and rejects bad ones", async () => {
    const id = await newSession();
    const ok = (await get(id, "?vHsr=5&vSprint=6.5&hrMax=dev-1:195")).json();
    expect(ok.params).toMatchObject({ vHsr: 5, vSprint: 6.5 });
    expect(ok.athletes[0].hrMaxBpm).toBe(195);
    expect((await get(id, "?vHsr=50")).json().error).toBe("invalid_vHsr");
    expect((await get(id, "?vHsr=7&vSprint=6")).json().error).toBe("sprint_below_hsr");
    expect((await get(id, "?hrMax=dev-1:20")).json().error).toBe("invalid_hr_max");
    expect((await get(id, "?window=evt_none")).statusCode).toBe(404);
    expect((await get("ses_none")).statusCode).toBe(404);
  });
});

describe("individual athlete analysis (P05-M02)", () => {
  const post = (id: string, payload: unknown) =>
    app.inject({ method: "POST", url: `/v1/sessions/${id}/events`, headers: auth, payload: payload as Record<string, unknown> });

  /** A session on 2026-01-<day> 15:00 UTC: 40 s at `speed` m/s (1 Hz), with a drill over the first 30 s. */
  async function practice(day: number, speed: number) {
    const id = await newSession();
    const t0 = Date.UTC(2026, 0, day, 15, 0, 0);
    const samples = [];
    for (let s = 0; s <= 40; s++) samples.push({ ...sample(s, 10 + speed * s, 20, { speed }), t: new Date(t0 + s * 1000).toISOString() });
    await ingest(id, samples);
    await pool.query("UPDATE session SET started_at = $2 WHERE id = $1", [id, new Date(t0)]);
    expect((await post(id, { kind: "drill_start", label: "Gassers", t: new Date(t0).toISOString() })).statusCode).toBe(201);
    expect((await post(id, { kind: "drill_end", label: "Gassers", t: new Date(t0 + 30_000).toISOString() })).statusCode).toBe(201);
    await pool.query("UPDATE session SET ended_at = $2 WHERE id = $1", [id, new Date(t0 + 40_000)]);
    return id;
  }

  it("lists athletes and returns one athlete's sessions and drills, newest first, with versions and device class", async () => {
    const first = await practice(10, 3);
    const second = await practice(12, 4);
    const list = (await app.inject({ method: "GET", url: "/v1/athletes" })).json();
    expect(list.athletes).toEqual([
      expect.objectContaining({ athleteId: "ath-1", label: "Phantom 1", sessions: 2, data: "synthetic", positions: [] }),
    ]);

    const r = await app.inject({ method: "GET", url: "/v1/athletes/ath-1/history?hrMax=195" });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ athleteId: "ath-1", version: "p05-m02", metricsVersion: "p05-m01", hrMaxBpm: 195, sessionsOmitted: 0 });
    expect(body.entries.map((e: { key: string }) => e.key)).toEqual([
      `${second}/session`, expect.stringMatching(new RegExp(`^${second}/`)), `${first}/session`, expect.stringMatching(new RegExp(`^${first}/`)),
    ]);
    const drill = body.entries[1];
    expect(drill.window).toMatchObject({ kind: "drill", label: "Gassers" });
    expect(drill.sensor).toMatchObject({ key: "syn|geographic|1|spd", synthetic: true });
    expect(drill.durationS).toBe(30);
    expect(drill.metrics.find((m: { id: string }) => m.id === "distance").value).toBeCloseTo(120, 3);
    expect(body.entries[3].metrics.find((m: { id: string }) => m.id === "distance").value).toBeCloseTo(90, 3);
  });

  it("returns a session timeline from the same cleaned series, with drills and sprints", async () => {
    const id = await practice(10, 7);
    const r = await app.inject({ method: "GET", url: `/v1/athletes/ath-1/sessions/${id}/timeline` });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.device.deviceId).toBe("dev-1");
    expect(body.timeline.speed.length).toBeGreaterThan(30);
    expect(body.timeline.speed.every((p: { v: number | null }) => p.v === null || Math.abs(p.v - 7) < 1e-9)).toBe(true);
    expect(body.events.map((e: { kind: string }) => e.kind)).toEqual(["drill_start", "drill_end"]);
    expect(body.sprints).toHaveLength(1);
    expect(body.windows).toHaveLength(2);
  });

  it("rejects bad input and unknown athletes", async () => {
    const id = await practice(10, 3);
    const get = (u: string) => app.inject({ method: "GET", url: u });
    expect((await get("/v1/athletes/nobody/history")).statusCode).toBe(404);
    expect((await get("/v1/athletes/ath-1/history?hrMax=90")).json().error).toBe("invalid_hr_max");
    expect((await get("/v1/athletes/ath-1/history?vHsr=1")).json().error).toBe("invalid_vHsr");
    expect((await get("/v1/athletes/bad id/history")).statusCode).toBe(400);
    expect((await get(`/v1/athletes/nobody/sessions/${id}/timeline`)).json().error).toBe("athlete_not_in_session");
    expect((await get("/v1/athletes/ath-1/sessions/ses_none/timeline")).statusCode).toBe(404);
  });
});

describe("team analytics (P05-M03)", () => {
  const post = (id: string, payload: unknown) =>
    app.inject({ method: "POST", url: `/v1/sessions/${id}/events`, headers: auth, payload: payload as Record<string, unknown> });

  /** A session on 2026-01-<day> 15:00 UTC with two athletes of team "Varsity" (3 and 5 m/s, 1 Hz) and one of "JV" with no data; a 30 s drill. */
  async function teamPractice(day: number) {
    const id = await newSession();
    await pool.query("UPDATE session_device SET team = 'Varsity', playing_position = 'WR' WHERE session_id = $1", [id]);
    for (const [dev, ath, team] of [["dev-2", "ath-2", "Varsity"], ["dev-3", "ath-3", "JV"]] as const) {
      const d = await app.inject({
        method: "POST", url: `/v1/sessions/${id}/devices`, headers: auth,
        payload: { deviceId: dev, athleteId: ath, athleteLabel: `Phantom ${dev}`, marker: dev.slice(4), expectedIntervalS: 1, synthetic: true, capabilities: CAPS, team, playingPosition: "CB" },
      });
      expect(d.statusCode).toBe(201);
    }
    const t0 = Date.UTC(2026, 0, day, 15, 0, 0);
    for (const [dev, v] of [["dev-1", 3], ["dev-2", 5]] as const) {
      const samples = [];
      for (let s = 0; s <= 40; s++) samples.push({ ...sample(s, 10 + v * s, 20, { speed: v }), t: new Date(t0 + s * 1000).toISOString() });
      expect((await ingest(id, samples, undefined, dev)).statusCode).toBe(202);
    }
    await pool.query("UPDATE session SET started_at = $2 WHERE id = $1", [id, new Date(t0)]);
    expect((await post(id, { kind: "drill_start", label: "Gassers", t: new Date(t0).toISOString() })).statusCode).toBe(201);
    expect((await post(id, { kind: "drill_end", label: "Gassers", t: new Date(t0 + 30_000).toISOString() })).statusCode).toBe(201);
    await pool.query("UPDATE session SET ended_at = $2 WHERE id = $1", [id, new Date(t0 + 40_000)]);
    return id;
  }

  it("returns every athlete in every window of one session", async () => {
    const id = await teamPractice(10);
    const r = await app.inject({ method: "GET", url: `/v1/sessions/${id}/team` });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ version: "p05-m03", metricsVersion: "p05-m01", truncated: false });
    expect(body.windows.map((w: { kind: string }) => w.kind)).toEqual(["session", "drill"]);
    expect(body.entries).toHaveLength(6); // 3 athletes × 2 windows
    const drill = body.entries.filter((e: { window: { kind: string } }) => e.window.kind === "drill");
    const dist = (e: { metrics: { id: string; value: number | null }[] }) => e.metrics.find((m) => m.id === "distance")!.value;
    expect(drill.map((e: { athleteId: string }) => e.athleteId)).toEqual(["ath-1", "ath-2", "ath-3"]);
    expect(dist(drill[0])).toBeCloseTo(90, 3);
    expect(dist(drill[1])).toBeCloseTo(150, 3);
    expect(dist(drill[2])).toBeNull(); // no data: unknown, not 0
    expect((await app.inject({ method: "GET", url: "/v1/sessions/ses_none/team" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${id}/team?vHsr=1` })).json().error).toBe("invalid_vHsr");
  });

  it("returns one activity across sessions for a team label, newest first, with teams and activities", async () => {
    const older = await teamPractice(10);
    const newer = await teamPractice(12);
    const r = await app.inject({ method: "GET", url: "/v1/team/sessions?team=Varsity&activity=drill:gassers" });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ version: "p05-m03", team: "Varsity", activity: "drill:gassers", sessionsOmitted: 0 });
    // Free-form labels (devices not bound to a roster) have no team id (audit #110).
    expect(body.teams).toEqual([{ team: "JV", teamId: null, sessions: 2, athletes: 1 }, { team: "Varsity", teamId: null, sessions: 2, athletes: 2 }]);
    expect(body.activities).toEqual([{ id: "session", label: "Whole sessions", sessions: 2 }, { id: "drill:gassers", label: "Drill: Gassers", sessions: 2 }]);
    expect(body.sessions.map((s: { id: string; found: boolean }) => [s.id, s.found])).toEqual([[newer, true], [older, true]]);
    // Only Varsity athletes, one drill window each per session.
    expect(body.entries).toHaveLength(4);
    expect(new Set(body.entries.map((e: { athleteId: string }) => e.athleteId))).toEqual(new Set(["ath-1", "ath-2"]));
    expect(body.entries.every((e: { window: { label: string } }) => e.window.label === "Gassers")).toBe(true);

    const all = (await app.inject({ method: "GET", url: "/v1/team/sessions" })).json();
    expect(all.team).toBeNull();
    expect(all.entries).toHaveLength(6);
    expect((await app.inject({ method: "GET", url: "/v1/team/sessions?activity=drill:nothing" })).json().sessions.every((s: { found: boolean }) => !s.found)).toBe(true);
    expect((await app.inject({ method: "GET", url: "/v1/team/sessions?activity=bogus" })).json().error).toBe("invalid_activity");
    expect((await app.inject({ method: "GET", url: `/v1/team/sessions?team=${"x".repeat(41)}` })).json().error).toBe("invalid_team");
  });

  it("reports exact sessionsOmitted beyond both athlete (50) and team (12) history limits (audit #12)", async () => {
    const f = SYNTHETIC_DEMO_FIELD;
    await pool.query(
      `INSERT INTO session (id, org_id, name, synthetic, purpose, field_origin_lat, field_origin_lon, field_bearing_deg, started_at, ended_at)
       SELECT 'ses_hist_' || g, $1, 'Hist ' || g, true, 'synthetic_demo', $2, $3, $4,
              TIMESTAMPTZ '2026-01-01T10:00:00Z' + (g || ' hours')::interval,
              TIMESTAMPTZ '2026-01-01T10:30:00Z' + (g || ' hours')::interval
       FROM generate_series(1, 55) g`,
      [org.orgId, f.originLat, f.originLon, f.bearingDeg],
    );
    await pool.query(
      `INSERT INTO session_device (session_id, device_id, athlete_id, athlete_label, athlete_marker, team, capabilities, expected_interval_s, synthetic)
       SELECT 'ses_hist_' || g, 'dev_many', 'ath_many', 'Many Athlete', '12',
              CASE WHEN g <= 16 THEN 'Alpha' ELSE 'Beta' END,
              '{"position":true,"speed":true,"heading":true,"hr":false,"battery":true}'::jsonb, 1, true
       FROM generate_series(1, 55) g`,
    );

    const athRes = await app.inject({ method: "GET", url: "/v1/athletes/ath_many/history", headers: auth });
    expect(athRes.statusCode).toBe(200);
    expect(athRes.json().sessionsOmitted).toBe(5); // 55 - 50

    const allTeamRes = await app.inject({ method: "GET", url: "/v1/team/sessions", headers: auth });
    expect(allTeamRes.statusCode).toBe(200);
    expect(allTeamRes.json().sessionsOmitted).toBe(43); // 55 - 12

    const alphaRes = await app.inject({ method: "GET", url: "/v1/team/sessions?team=Alpha", headers: auth });
    expect(alphaRes.statusCode).toBe(200);
    expect(alphaRes.json().sessionsOmitted).toBe(4); // 16 - 12
  });

  it("returns observations (P05-M04) from the documented rules, with evidence and what was checked", async () => {
    const id = await teamPractice(14);
    const r = await app.inject({ method: "GET", url: `/v1/sessions/${id}/observations` });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ version: "p05-m04", metricsVersion: "p05-m01", athletes: 3, truncated: false });
    expect(body.rules.map((x: { id: string }) => x.id)).toContain("sprint.peak_decline");
    const ids = body.observations.map((o: { id: string }) => o.id);
    // dev-3 sent nothing: no movement data. dev-1 and dev-2 sample at 1 Hz: low rate (roster order).
    // 1 of 3 athletes without data in each window: group summaries rest on few.
    expect(ids).toEqual(["data.none/session/dev-3", "data.low_rate/session/dev-2", "data.low_rate/session/dev-1", "group.few_full/session/group", `group.few_full/${body.windows[1].id}/group`]);
    const none = body.observations[0];
    expect(none.subject).toMatchObject({ athleteId: "ath-3", marker: "3" });
    expect(none.evidence[0]).toMatchObject({ key: "coverage", value: 0, unit: "fraction" });
    // Sprint peaks are not looked at: 1 Hz is too coarse, and dev-3 has no data. Each reason is counted.
    const sprint = body.checks.find((c: { rule: string }) => c.rule === "sprint.peak_decline");
    expect(sprint).toEqual({ rule: "sprint.peak_decline", checked: 0, fired: 0, notChecked: [{ reason: "low_rate", count: 2 }, { reason: "no_movement_data", count: 1 }] });
    expect((await app.inject({ method: "GET", url: "/v1/sessions/ses_none/observations" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${id}/observations?vSprint=1` })).json().error).toBe("invalid_vSprint");
  });

  it("does not check windows past a sample-limit cut, and says so (audit #18)", async () => {
    const id = await teamPractice(15);
    // 2 devices × 41 samples at 1 Hz; a cap of 50 rows reads seconds 0–24 (two rows per second).
    const capped = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, maxMetricsRows: 50 });
    try {
      const body = (await capped.inject({ method: "GET", url: `/v1/sessions/${id}/observations`, headers: auth })).json();
      const t0 = Date.UTC(2026, 0, 15, 15, 0, 0);
      expect(body).toMatchObject({ truncated: true, completeBefore: new Date(t0 + 24_000).toISOString() });
      // Both windows (session 0–40 s, drill 0–30 s) reach past the cut: nothing is concluded from them.
      expect(body.observations).toEqual([]);
      const check = (rule: string) => body.checks.find((c: { rule: string }) => c.rule === rule);
      expect(check("sprint.peak_decline")).toEqual({ rule: "sprint.peak_decline", checked: 0, fired: 0, notChecked: [{ reason: "truncated", count: 3 }] });
      expect(check("data.none")).toEqual({ rule: "data.none", checked: 0, fired: 0, notChecked: [{ reason: "truncated", count: 3 }] });
      expect(check("group.few_full")).toEqual({ rule: "group.few_full", checked: 0, fired: 0, notChecked: [{ reason: "truncated", count: 2 }] });
      // The uncapped read is complete and checked as before.
      const full = (await app.inject({ method: "GET", url: `/v1/sessions/${id}/observations` })).json();
      expect(full).toMatchObject({ truncated: false, completeBefore: null });
      expect(full.observations.length).toBeGreaterThan(0);
    } finally {
      await capped.close();
    }
  });
});
