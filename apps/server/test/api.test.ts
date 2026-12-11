import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { FIELD_LENGTH_M, FIELD_WIDTH_M, fieldToGeo, SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { TELEMETRY_SCHEMA_ID, type LiveMessage, type TrajectoryResponse } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { migrate } from "../src/migrate";

/**
 * Integration tests against a real PostgreSQL database.
 * TEST_DATABASE_URL must point at a disposable database: its tables are dropped.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
const TOKEN = "test-token-0123456789";
const auth = { authorization: `Bearer ${TOKEN}` };

let pool: pg.Pool;
let app: FastifyInstance;
let baseWs: string;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await pool.query("DROP TABLE IF EXISTS telemetry_sample, session_device, session, schema_migration CASCADE");
  await migrate(pool);
  app = await buildApp({ pool, config: { DEV_INGEST_TOKEN: TOKEN, WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" } });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  baseWs = address.replace(/^http/, "ws");
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE telemetry_sample, session_device, session CASCADE");
});

async function newSession(synthetic = true) {
  const s = await app.inject({
    method: "POST", url: "/v1/sessions", headers: auth,
    payload: { name: "Test", synthetic, field: SYNTHETIC_DEMO_FIELD },
  });
  expect(s.statusCode).toBe(201);
  const id = s.json().id as string;
  const d = await app.inject({
    method: "POST", url: `/v1/sessions/${id}/devices`, headers: auth,
    payload: {
      deviceId: "dev-1", athleteLabel: "Phantom 1", expectedIntervalS: 1, synthetic,
      capabilities: { position: true, speed: true, heading: true, hr: false, battery: true },
    },
  });
  expect(d.statusCode).toBe(201);
  return id;
}

const at = (x: number, y: number) => fieldToGeo({ x, y }, SYNTHETIC_DEMO_FIELD);
const sample = (seq: number, x = 50, y = 20, extra: Record<string, unknown> = {}) => ({
  seq, t: new Date(Date.UTC(2026, 11, 11, 15, 0, seq)).toISOString(), ...at(x, y), hAcc: 3, speed: 3.2, synthetic: true, ...extra,
});
const ingest = (sessionId: string, samples: unknown[], headers: Record<string, string> = auth) =>
  app.inject({ method: "POST", url: "/v1/telemetry", headers, payload: { schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId: "dev-1", samples } });

describe("ingestion → persistence → retrieval", () => {
  it("requires the ingestion token", async () => {
    const id = await newSession();
    expect((await ingest(id, [sample(0)], {})).statusCode).toBe(401);
    expect((await ingest(id, [sample(0)], { authorization: "Bearer wrong-token-0123456" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/v1/sessions", payload: {} })).statusCode).toBe(401);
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
    expect(rows[0].device_time.toISOString()).toBe("2026-12-11T15:00:00.000Z");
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

  it("rejects telemetry for unknown sessions, unregistered devices and mixed synthetic/real data", async () => {
    const id = await newSession();
    expect((await ingest("ses_nope", [sample(0)])).statusCode).toBe(404);
    const other = await app.inject({
      method: "POST", url: "/v1/telemetry", headers: auth,
      payload: { schema: TELEMETRY_SCHEMA_ID, sessionId: id, deviceId: "dev-unknown", samples: [sample(0)] },
    });
    expect(other.statusCode).toBe(404);
    expect((await ingest(id, [sample(0, 1, 1, { synthetic: false })])).statusCode).toBe(422);
  });

  it("stops accepting telemetry when the session ends", async () => {
    const id = await newSession();
    expect((await ingest(id, [sample(0)])).statusCode).toBe(202);
    const e = await app.inject({ method: "POST", url: `/v1/sessions/${id}/end`, headers: auth });
    expect(e.statusCode).toBe(200);
    const r = await ingest(id, [sample(1)]);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("session_ended");
  });

  it("lists sessions and returns 404 for unknown ones", async () => {
    const id = await newSession();
    const list = (await app.inject({ method: "GET", url: "/v1/sessions" })).json();
    expect(list.sessions.map((s: { id: string }) => s.id)).toContain(id);
    expect((await app.inject({ method: "GET", url: "/v1/sessions/ses_missing/trajectory" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/sessions/bad!id" })).statusCode).toBe(400);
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

describe("WebSocket live stream", () => {
  function connect(id: string) {
    const ws = new WebSocket(`${baseWs}/v1/sessions/${id}/live`);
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

  it("sends a snapshot, then live samples; late samples are not shown as current", async () => {
    const id = await newSession();
    await ingest(id, [sample(0, 10, 10)]);
    const c = connect(id);
    const snap = await c.waitFor((m) => m.type === "snapshot");
    expect(snap.type === "snapshot" && snap.devices[0]!.latest!.seq).toBe(0);
    expect(snap.type === "snapshot" && snap.devices[0]!.state).toBe("live");

    await ingest(id, [sample(3, 40, 20)]);
    const live = await c.waitFor((m) => m.type === "sample" && m.sample.seq === 3);
    expect(live.type === "sample" && live.sample.x).toBeCloseTo(40, 3);

    await ingest(id, [sample(2, 12, 12)]); // arrives late
    await ingest(id, [sample(4, 41, 21)]);
    await c.waitFor((m) => m.type === "sample" && m.sample.seq === 4);
    expect(c.messages.some((m) => m.type === "sample" && m.sample.seq === 2)).toBe(false);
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

  it("closes the socket for unknown sessions", async () => {
    const ws = new WebSocket(`${baseWs}/v1/sessions/ses_nope/live`);
    const code = await new Promise<number>((r) => ws.on("close", (c) => r(c)));
    expect(code).toBe(4404);
  });
});
