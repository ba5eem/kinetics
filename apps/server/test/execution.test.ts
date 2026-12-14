import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { fieldToGeo, SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { TELEMETRY_SCHEMA_ID } from "@kinetics/telemetry";
import { ROUTES, actionFromTemplate, newPlay, playTiming, positionsAt, type PlayDoc, type StoredPlay } from "@kinetics/playbook";
import type { PlayRep, PlayRepListResponse, PlayRepResponse, SuggestResponse } from "@kinetics/metrics";
import { buildApp } from "../src/app";
import { actAs, makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/**
 * P06-M04 planned versus executed plays: the API against a real PostgreSQL database, with
 * SYNTHETIC telemetry of a drawn play run exactly as drawn (plus a known difference).
 * TEST_DATABASE_URL must point at a disposable database: its tables are dropped.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
let auth: Headers;
let org: TestOrg;

let pool: pg.Pool;
let app: FastifyInstance;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  org = await makeOrg(pool, "Riverside");
  auth = org.coach;
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
  actAs(app, auth);
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE play_rep, play, play_collection, session_event, telemetry_sample, session_device, session CASCADE");
});

const post = (u: string, payload: unknown) => app.inject({ method: "POST", url: u, headers: auth, payload: payload as object });
const put = (u: string, payload: unknown) => app.inject({ method: "PUT", url: u, headers: auth, payload: payload as object });
const get = (u: string) => app.inject({ method: "GET", url: u });

const T0 = Date.UTC(2026, 0, 11, 15, 0, 0);
const SNAP_S = 10;
const SPOT = { x: 60, y: 24 };

function drawn(): PlayDoc {
  const d = newPlay("Doubles", "gun-2x2");
  for (const [label, route] of [["X", "go"], ["Z", "slant"], ["H", "out"], ["Y", "hitch"], ["RB", "flat"]] as const) {
    const p = d.players.find((x) => x.label === label)!;
    d.actions.push(actionFromTemplate(d, p.id, ROUTES.find((r) => r.id === route)!, p));
  }
  return d;
}

/** A collection, the play, a synthetic session with one device per drawn player, and 10 Hz telemetry of the play run toward −x. */
async function setup(o: { lateZ?: number } = {}) {
  const col = (await post("/v1/playbook/collections", { name: "Week 1" })).json();
  const play: StoredPlay = (await post(`/v1/playbook/collections/${col.id}/plays`, { document: drawn() })).json();
  const doc = play.document;
  const s = await post("/v1/sessions", { name: "Practice", synthetic: true, field: SYNTHETIC_DEMO_FIELD });
  const sessionId = s.json().id as string;
  for (const p of doc.players) {
    const r = await post(`/v1/sessions/${sessionId}/devices`, {
      deviceId: `dev-${p.label}`, athleteId: `ath-${p.label}`, athleteLabel: `Synthetic ${p.label}`, marker: p.label.slice(0, 3),
      expectedIntervalS: 0.1, synthetic: true, capabilities: { position: true, speed: true, heading: false, hr: false, battery: false },
    });
    expect(r.statusCode).toBe(201);
    const late = p.label === "Z" ? (o.lateZ ?? 0) : 0;
    const mine: PlayDoc = { ...doc, actions: doc.actions.filter((a) => a.playerId === p.id).map((a) => ({ ...a, delayS: a.delayS + late })) };
    const timing = playTiming(mine);
    const where = (t: number) => {
      const q = positionsAt(mine, timing, Math.max(-1, t - SNAP_S))!.get(p.id)!;
      return { x: SPOT.x - q.x, y: SPOT.y - q.y };
    };
    const samples = Array.from({ length: 250 }, (_, i) => {
      const t = i / 10;
      const a = where(t - 0.05);
      const b = where(t + 0.05);
      return {
        seq: i, t: new Date(T0 + i * 100).toISOString(), ...fieldToGeo(where(t), SYNTHETIC_DEMO_FIELD), hAcc: 1.5,
        speed: Math.hypot(b.x - a.x, b.y - a.y) / 0.1, synthetic: true,
      };
    });
    const ing = await app.inject({ method: "POST", url: "/v1/telemetry", payload: { schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId: `dev-${p.label}`, samples } });
    expect(ing.statusCode).toBe(202);
  }
  return { sessionId, play, doc };
}

describe("planned versus executed plays API (P06-M04)", () => {
  it("needs a coach for changes and suggestions; a viewer reads", async () => {
    const { sessionId, play } = await setup();
    const body = { playId: play.id, from: new Date(T0).toISOString(), to: new Date(T0 + 20_000).toISOString() };
    expect((await app.inject({ method: "POST", url: `/v1/sessions/${sessionId}/plays/suggest`, headers: {}, payload: body })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: `/v1/sessions/${sessionId}/plays`, headers: org.viewer, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${sessionId}/plays`, headers: org.viewer })).statusCode).toBe(200);
    expect((await get(`/v1/sessions/nope/plays`)).statusCode).toBe(404);
  });

  it("suggests the snap, the athletes, the spot and the direction from stored telemetry", async () => {
    const { sessionId, play, doc } = await setup();
    const r = await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, from: new Date(T0).toISOString(), to: new Date(T0 + 20_000).toISOString() });
    expect(r.statusCode).toBe(200);
    const s: SuggestResponse = r.json();
    expect(s.minStarted).toBe(3);
    expect(s.snaps).toHaveLength(1);
    expect(Math.abs(Date.parse(s.snaps[0]!.snapAt) - (T0 + SNAP_S * 1000))).toBeLessThanOrEqual(150);
    const sug = s.snaps[0]!.suggestion!;
    expect(sug.dir).toBe(-1);
    expect(Math.hypot(sug.spot.x - SPOT.x, sug.spot.y - SPOT.y)).toBeLessThan(0.3);
    for (const p of doc.players.filter((q) => doc.actions.some((a) => a.playerId === q.id))) {
      expect(sug.assignments.find((a) => a.playerId === p.id)?.deviceId).toBe(`dev-${p.label}`);
    }
    expect(s.athletes).toHaveLength(11);
    // Range limits and an unknown play.
    expect((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, from: new Date(T0).toISOString(), to: new Date(T0 + 31 * 60_000).toISOString() })).statusCode).toBe(400);
    expect((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: "nope", from: new Date(T0).toISOString(), to: new Date(T0 + 1000).toISOString() })).statusCode).toBe(404);
    // The coach's own snap time: one suggestion at that time.
    const at: SuggestResponse = (await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: new Date(T0 + SNAP_S * 1000).toISOString() })).json();
    expect(at.snaps).toHaveLength(1);
    expect(at.snaps[0]!.started).toBeNull();
    expect(at.snaps[0]!.suggestion!.dir).toBe(-1);
    expect((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: new Date(T0).toISOString(), from: new Date(T0).toISOString(), to: new Date(T0 + 1000).toISOString() })).statusCode).toBe(400);
    expect((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id })).statusCode).toBe(400);
  });

  it("stores a rep with a fitted spot, compares it, and keeps the play as it was", async () => {
    const { sessionId, play, doc } = await setup({ lateZ: 0.5 });
    const assignments = doc.players.map((p) => ({ playerId: p.id, deviceId: `dev-${p.label}` }));
    const snapAt = new Date(T0 + SNAP_S * 1000).toISOString();
    const r = await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: 1, label: "Rep 1", snapAt, spot: null, dir: null, assignments });
    expect(r.statusCode).toBe(201);
    const rep: PlayRep = r.json();
    expect(rep.spotSource).toBe("fitted");
    expect(rep.dir).toBe(-1);
    expect(Math.hypot(rep.spot.x - SPOT.x, rep.spot.y - SPOT.y)).toBeLessThan(0.01);
    expect(rep.playVersion).toBe(1);
    expect(rep.playChanged).toBe(false);

    const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
    expect(c.synthetic).toBe(true);
    expect(c.fit!.used).toBe(11);
    const z = c.comparison.players.find((p) => p.label === "Z")!;
    expect(z.status).toBe("compared");
    expect(z.actions[0]!.startedS).toBeGreaterThan(0.35);
    expect(z.actions[0]!.startedS).toBeLessThan(0.65);
    // The fitted spot's possible error (1.5 m / √11) is added to the device's 1.5 m.
    expect(z.uncertaintyM).toBeCloseTo(1.5 + 1.5 / Math.sqrt(11), 6);
    const x = c.comparison.players.find((p) => p.label === "X")!;
    expect(x.actions[0]!.pathMedianM).toBeLessThan(0.05);
    expect(x.actions[0]!.points.every((p) => p.reached)).toBe(true);

    // Editing the play later does not change the rep, but the rep says so.
    const changed = { ...doc, name: "Doubles (changed)" };
    expect((await put(`/v1/playbook/plays/${play.id}`, { document: changed, version: 1 })).statusCode).toBe(200);
    const list: PlayRepListResponse = (await get(`/v1/sessions/${sessionId}/plays`)).json();
    expect(list.reps).toHaveLength(1);
    expect(list.windows[0]!.kind).toBe("session");
    expect(list.reps[0]!.document.name).toBe("Doubles");
    expect(list.reps[0]!.playChanged).toBe(true);
    // Deleting the play keeps the rep, without the link.
    expect((await app.inject({ method: "DELETE", url: `/v1/playbook/plays/${play.id}?collectionId=${play.collectionId}&version=2`, headers: auth })).statusCode).toBe(204);
    const after: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
    expect(after.rep.playId).toBeNull();
    expect(after.rep.playChanged).toBe(false);
  });

  it("takes a spot placed by the coach, refuses bad placements, and guards against stale saves", async () => {
    const { sessionId, play, doc } = await setup();
    const snapAt = new Date(T0 + SNAP_S * 1000).toISOString();
    const assignments = [{ playerId: doc.players.find((p) => p.label === "X")!.id, deviceId: "dev-X" }];
    const bad = await post(`/v1/sessions/${sessionId}/plays`, {
      playId: play.id, playVersion: 1, snapAt, spot: { x: 50, y: 20 }, dir: null,
      assignments: [...assignments, { playerId: "nobody", deviceId: "dev-nope" }],
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().problems).toHaveLength(3);
    expect((await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: 1, snapAt, spot: null, dir: null, assignments: [...assignments, ...assignments] })).statusCode).toBe(400);
    // Nobody assigned and no spot: nothing to fit.
    expect((await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: 1, snapAt, spot: null, dir: null, assignments: [] })).json().error).toBe("cannot_fit");

    const rep: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: 1, snapAt, spot: { x: 61, y: 24 }, dir: -1, assignments })).json();
    expect(rep.spotSource).toBe("coach");
    const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
    const x = c.comparison.players.find((p) => p.label === "X")!;
    // The coach put the ball 1 m further toward +x than it was; the offense attacks −x, so X looks 1 m deep.
    expect(x.alignment.alongM).toBeCloseTo(1, 5);
    expect(c.comparison.players.filter((p) => p.status === "untracked")).toHaveLength(10);

    const upd = await put(`/v1/sessions/${sessionId}/plays/${rep.id}`, { label: "Rep 1", snapAt, spot: null, dir: null, assignments, version: 1 });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().version).toBe(2);
    expect(upd.json().spotSource).toBe("fitted");
    const stale = await put(`/v1/sessions/${sessionId}/plays/${rep.id}`, { label: null, snapAt, spot: null, dir: null, assignments, version: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().current.version).toBe(2);
    expect((await app.inject({ method: "DELETE", url: `/v1/sessions/${sessionId}/plays/${rep.id}?version=2`, headers: auth })).statusCode).toBe(204);
    expect((await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).statusCode).toBe(404);
  });

  it("saves a suggestion only against the play version it was made for (audit #72)", async () => {
    const { sessionId, play, doc } = await setup();
    const sug: SuggestResponse = (await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: new Date(T0 + SNAP_S * 1000).toISOString() })).json();
    expect(sug.playVersion).toBe(1);
    const s = sug.snaps[0]!;
    const body = { playId: play.id, playVersion: sug.playVersion, label: null, snapAt: s.snapAt, spot: null, dir: null, assignments: s.suggestion!.assignments };
    // The play is edited between the suggestion and the save.
    expect((await put(`/v1/playbook/plays/${play.id}`, { document: { ...doc, name: "Doubles v2" }, version: 1 })).statusCode).toBe(200);
    const stale = await post(`/v1/sessions/${sessionId}/plays`, body);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: "play_changed", playVersion: 2 });
    expect((await pool.query("SELECT count(*)::int AS n FROM play_rep")).rows[0].n).toBe(0);
    // The version is required.
    const { playVersion: _omit, ...unversioned } = body;
    expect((await post(`/v1/sessions/${sessionId}/plays`, unversioned)).statusCode).toBe(400);
    // A new search gives version 2; saving it stores that snapshot.
    const again: SuggestResponse = (await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: s.snapAt })).json();
    expect(again.playVersion).toBe(2);
    const ok = await post(`/v1/sessions/${sessionId}/plays`, { ...body, playVersion: again.playVersion, assignments: again.snaps[0]!.suggestion!.assignments });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ playVersion: 2, playChanged: false, document: { name: "Doubles v2" } });
  });

  it("deletes a rep only at the version confirmed; a newer alignment is kept (audit #73)", async () => {
    const { sessionId, play, doc } = await setup();
    const snapAt = new Date(T0 + SNAP_S * 1000).toISOString();
    const assignments = [{ playerId: doc.players.find((p) => p.label === "X")!.id, deviceId: "dev-X" }];
    const rep: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: 1, snapAt, spot: { x: 61, y: 24 }, dir: -1, assignments })).json();
    const del = (q: string) => app.inject({ method: "DELETE", url: `/v1/sessions/${sessionId}/plays/${rep.id}${q}`, headers: auth });
    const deletes = async () => Number((await pool.query("SELECT count(*) FROM audit_event WHERE action = 'play_rep.delete' AND target_id = $1", [rep.id])).rows[0].count);
    expect((await del("")).statusCode).toBe(400);
    // Editor A confirmed at version 1; editor B applied a new alignment (version 2) meanwhile.
    expect((await put(`/v1/sessions/${sessionId}/plays/${rep.id}`, { label: "B's", snapAt, spot: { x: 62, y: 24 }, dir: -1, assignments, version: 1 })).statusCode).toBe(200);
    const stale = await del("?version=1");
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { id: rep.id, version: 2, label: "B's" } });
    expect((await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json().rep).toMatchObject({ version: 2, spot: { x: 62, y: 24 } });
    expect(await deletes()).toBe(0);
    // The current version deletes; the telemetry stays.
    const samples = (await pool.query("SELECT count(*)::int AS n FROM telemetry_sample WHERE session_id = $1", [sessionId])).rows[0].n;
    expect((await del("?version=2")).statusCode).toBe(204);
    expect((await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).statusCode).toBe(404);
    expect((await pool.query("SELECT count(*)::int AS n FROM telemetry_sample WHERE session_id = $1", [sessionId])).rows[0].n).toBe(samples);
    expect(await deletes()).toBe(1);
    expect((await del("?version=2")).statusCode).toBe(404);
  });
});
