import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { TELEMETRY_SCHEMA_ID, type LiveMessage } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { LiveHub } from "../src/live-hub";
import { makeOrg, resetDb, TEST_AUTH, TEST_PASSWORD, type Headers, type TestOrg } from "./helpers";

/**
 * Live subscriptions against a real PostgreSQL database and real WebSockets:
 * - audit #3: no gap between the snapshot reads and the subscription;
 * - audit #269: a subscription ends with the sign-in or token that opened it.
 * Synthetic fixtures only.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
let pool: pg.Pool;
let app: FastifyInstance;
let hub: LiveHub;
let baseWs: string;
let org: TestOrg;
/** Set by a test to pause the live route after its snapshot reads, before it sends the snapshot. */
let gate: { reached: () => void; release: Promise<void> } | null = null;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  org = await makeOrg(pool, "Live access");
  hub = new LiveHub({ flushMs: 0, tickMs: 100 });
  app = await buildApp({
    pool, hub, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH,
    liveSnapshotGate: async () => {
      const g = gate;
      if (!g) return;
      g.reached();
      await g.release;
    },
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  baseWs = address.replace(/^http/, "ws");
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const T0 = Date.now();
const sample = (seq: number) => ({ seq, t: new Date(T0 + seq * 1000).toISOString(), x: 50, y: 20, hAcc: 3, speed: 2, synthetic: true });

async function newSession(): Promise<{ id: string; credential: string }> {
  const s = await app.inject({ method: "POST", url: "/v1/sessions", headers: org.coach, payload: { name: "Live", synthetic: true, field: SYNTHETIC_DEMO_FIELD } });
  const id = s.json().id as string;
  const d = await app.inject({
    method: "POST", url: `/v1/sessions/${id}/devices`, headers: org.coach,
    payload: { deviceId: "dev-1", athleteId: "ath-1", athleteLabel: "Synthetic 1", marker: "1", expectedIntervalS: 1, synthetic: true, capabilities: { position: true, speed: true, heading: false, hr: false, battery: false } },
  });
  return { id, credential: d.json().credential as string };
}
const ingest = (id: string, credential: string, seqs: number[]) =>
  app.inject({ method: "POST", url: "/v1/telemetry", headers: { authorization: `Bearer ${credential}` }, payload: { schema: TELEMETRY_SCHEMA_ID, sessionId: id, deviceId: "dev-1", samples: seqs.map(sample) } });

function connect(id: string, headers: Headers) {
  const ws = new WebSocket(`${baseWs}/v1/sessions/${id}/live`, { headers });
  const messages: LiveMessage[] = [];
  ws.on("message", (d) => messages.push(JSON.parse(String(d)) as LiveMessage));
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.on("close", (code, reason) => r({ code, reason: String(reason) })));
  const snapshot = new Promise<void>((r) => ws.once("message", () => r()));
  const seqs = () => messages.flatMap((m) => (m.type === "updates" ? m.updates.flatMap((u) => u.recent.map((x) => x.seq)) : []));
  return { ws, messages, closed, snapshot, seqs };
}
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

async function signIn(username: string): Promise<Headers> {
  const res = await app.inject({ method: "POST", url: "/v1/auth/signin", payload: { username, password: TEST_PASSWORD } });
  expect(res.statusCode).toBe(200);
  return { cookie: `kinetics_session=${/kinetics_session=([^;]*)/.exec(String(res.headers["set-cookie"]))![1]}` };
}

function pause() {
  let reached!: () => void;
  let release!: () => void;
  const at = new Promise<void>((r) => { reached = r; });
  gate = { reached, release: new Promise<void>((r) => { release = r; }) };
  return { at, release: () => { gate = null; release(); } };
}

describe("live set-up without a gap (audit #3)", () => {
  it("a point stored while the snapshot is read reaches the viewer exactly once", async () => {
    const { id, credential } = await newSession();
    expect((await ingest(id, credential, [0])).statusCode).toBe(202);
    const p = pause();
    const c = connect(id, org.viewer);
    await p.at;
    // The device's last point is stored and published after the snapshot was read, before it is sent.
    expect((await ingest(id, credential, [1])).statusCode).toBe(202);
    p.release();
    await c.snapshot;
    await settle();
    const snap = c.messages[0]!;
    expect(snap.type).toBe("snapshot");
    const inSnapshot = snap.type === "snapshot" ? snap.devices[0]!.latest!.seq : null;
    expect(inSnapshot).toBe(0);
    const seen = [inSnapshot, ...c.seqs()].filter((s) => s === 1);
    expect(seen).toEqual([1]);
    expect(c.seqs()).not.toContain(0);
    c.ws.close();
  });

  it("an end during set-up reaches the viewer without a reload", async () => {
    const { id } = await newSession();
    const p = pause();
    const c = connect(id, org.viewer);
    await p.at;
    expect((await app.inject({ method: "POST", url: `/v1/sessions/${id}/end`, headers: org.coach })).statusCode).toBe(200);
    p.release();
    await c.snapshot;
    await settle();
    expect(c.messages.map((m) => m.type)).toEqual(["snapshot", "session_ended"]);
    c.ws.close();
  });

  it("a viewer who disconnects during the reads leaves no subscription", async () => {
    const { id } = await newSession();
    const p = pause();
    const c = connect(id, org.viewer);
    await p.at;
    expect(hub.subscriberCount(id)).toBe(1);
    c.ws.terminate();
    await c.closed;
    await settle();
    p.release();
    await settle();
    expect(hub.subscriberCount(id)).toBe(0);
  });
});

describe("live subscriptions end with their access (audit #269)", () => {
  /** A viewer signed in with a browser cookie, another with a token: the second must keep receiving. */
  async function watch(headers: Headers) {
    const { id, credential } = await newSession();
    const a = connect(id, headers);
    const b = connect(id, org.viewer);
    await Promise.all([a.snapshot, b.snapshot]);
    return { id, credential, a, b };
  }
  async function expectEnded(w: Awaited<ReturnType<typeof watch>>) {
    expect((await w.a.closed).code).toBe(4401);
    expect((await ingest(w.id, w.credential, [5])).statusCode).toBe(202);
    await settle();
    expect(w.a.seqs()).toEqual([]);
    expect(w.b.seqs()).toEqual([5]);
    expect(hub.subscriberCount(w.id)).toBe(1);
    w.b.ws.close();
  }

  it("signing out ends that sign-in's subscriptions", async () => {
    const cookie = await signIn(org.accounts.viewer.username);
    const w = await watch(cookie);
    expect((await app.inject({ method: "POST", url: "/v1/auth/signout", headers: cookie })).statusCode).toBe(204);
    await expectEnded(w);
  });

  it("disabling an account ends its sign-ins' and tokens' subscriptions", async () => {
    const extra = await makeOrgAccount("viewer");
    const cookie = await signIn(extra.username);
    const w = await watch(cookie);
    const res = await app.inject({ method: "PUT", url: `/v1/admin/accounts/${extra.id}`, headers: org.admin, payload: { disabled: true } });
    expect(res.statusCode).toBe(200);
    await expectEnded(w);
  });

  it("a password reset ends the account's subscriptions", async () => {
    const extra = await makeOrgAccount("coach");
    const cookie = await signIn(extra.username);
    const w = await watch(cookie);
    const res = await app.inject({ method: "POST", url: `/v1/admin/accounts/${extra.id}/password`, headers: org.admin, payload: { password: "another long synthetic passphrase" } });
    expect(res.statusCode).toBe(204);
    await expectEnded(w);
  });

  it("revoking a token ends the subscriptions it opened", async () => {
    const created = await app.inject({ method: "POST", url: "/v1/admin/tokens", headers: org.admin, payload: { name: "wall display", role: "viewer", expiresInDays: 30 } });
    expect(created.statusCode).toBe(201);
    const w = await watch({ authorization: `Bearer ${created.json().secret as string}` });
    expect((await app.inject({ method: "DELETE", url: `/v1/admin/tokens/${created.json().token.id as string}`, headers: org.admin })).statusCode).toBe(204);
    await expectEnded(w);
  });

  it("an expired sign-in delivers nothing more, and the live connection does not extend it", async () => {
    const extra = await makeOrgAccount("viewer");
    const cookie = await signIn(extra.username);
    await pool.query("UPDATE auth_session SET expires_at = now() + interval '1500 milliseconds' WHERE account_id = $1", [extra.id]);
    const before = (await pool.query("SELECT last_seen_at FROM auth_session WHERE account_id = $1", [extra.id])).rows[0].last_seen_at as Date;
    const w = await watch(cookie);
    await expectEnded(w);
    const after = (await pool.query("SELECT last_seen_at FROM auth_session WHERE account_id = $1", [extra.id])).rows[0].last_seen_at as Date;
    expect(after.getTime()).toBe(before.getTime());
  });

  it("a periodic re-check ends access changed outside the API (the admin command line)", async () => {
    const extra = await makeOrgAccount("viewer");
    const cookie = await signIn(extra.username);
    const w = await watch(cookie);
    await pool.query("UPDATE account SET disabled = true WHERE id = $1", [extra.id]);
    await hub.revalidateAll();
    await expectEnded(w);
  });
});

let n = 0;
async function makeOrgAccount(role: "viewer" | "coach") {
  const res = await app.inject({
    method: "POST", url: "/v1/admin/accounts", headers: org.admin,
    payload: { username: `live-${role}-${++n}-${Date.now().toString(36)}`, displayName: "Synthetic viewer", role, password: TEST_PASSWORD },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; username: string };
}
