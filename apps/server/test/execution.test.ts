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

describe("audit regressions (P08-R01)", () => {
  type Fix = { s: number; x: number; y: number; hAcc: number | null; v?: number } | { s: number; x: null; y: null; hAcc: null; v: number };
  /** A play, a synthetic session and one device per entry, each with its team and SYNTHETIC samples (s from T0, field metres). */
  async function custom(doc: PlayDoc, devices: { id: string; team: string | null; fixes: Fix[] }[]) {
    const col = (await post("/v1/playbook/collections", { name: "Audit" })).json();
    const pr = await post(`/v1/playbook/collections/${col.id}/plays`, { document: doc });
    expect(pr.statusCode).toBe(201);
    const play: StoredPlay = pr.json();
    const sessionId = (await post("/v1/sessions", { name: "Audit", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json().id as string;
    for (const d of devices) {
      const r = await post(`/v1/sessions/${sessionId}/devices`, {
        deviceId: d.id, athleteId: `ath-${d.id}`, athleteLabel: `Synthetic ${d.id}`, marker: d.id.slice(-2), team: d.team,
        expectedIntervalS: 0.1, synthetic: true, capabilities: { position: true, speed: true, heading: false, hr: false, battery: false },
      });
      expect(r.statusCode).toBe(201);
      // x null: a speed-only sample (no position).
      const samples = d.fixes.map((f, i) => ({ seq: i, t: new Date(T0 + Math.round(f.s * 1000)).toISOString(), ...(f.x === null ? { lat: null, lon: null } : fieldToGeo({ x: f.x, y: f.y! }, SYNTHETIC_DEMO_FIELD)), hAcc: f.hAcc, speed: f.v ?? 0, synthetic: true }));
      const ing = await app.inject({ method: "POST", url: "/v1/telemetry", payload: { schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId: d.id, samples } });
      expect(ing.statusCode).toBe(202);
    }
    return { sessionId, play: play, doc: play.document };
  }
  const still = (x: number, y: number, fromS: number, toS: number, hAcc: number | null): Fix[] =>
    Array.from({ length: Math.round((toS - fromS) * 10) + 1 }, (_, k) => ({ s: fromS + k / 10, x, y, hAcc }));
  const snapAt = new Date(T0 + SNAP_S * 1000).toISOString();
  const solo = () => {
    const d = newPlay("Solo", null);
    d.players.push({ id: "o1", side: "offense", label: "QB", x: 0, y: 0 });
    return d;
  };

  describe("#82: incomplete snap searches are disclosed; no comparison from an incomplete read", () => {
    /**
     * Two devices that stand 4 s and then run 2 s, `n` times (one group start every 6 s, from T0 + 4 s),
     * 10 Hz SYNTHETIC samples, ingested in batches.
     */
    async function drills(n: number) {
      const col = (await post("/v1/playbook/collections", { name: "Starts" })).json();
      const play: StoredPlay = (await post(`/v1/playbook/collections/${col.id}/plays`, { document: solo() })).json();
      const sessionId = (await post("/v1/sessions", { name: "Starts", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json().id as string;
      for (const [k, dev] of ["dev-A", "dev-B"].entries()) {
        const r = await post(`/v1/sessions/${sessionId}/devices`, {
          deviceId: dev, athleteId: `ath-${dev}`, athleteLabel: `Synthetic ${dev}`, marker: dev.slice(-1), expectedIntervalS: 0.1, synthetic: true,
          capabilities: { position: true, speed: true, heading: false, hr: false, battery: false },
        });
        expect(r.statusCode).toBe(201);
        const samples = Array.from({ length: n * 60 + 40 }, (_, i) => {
          const inCycle = i % 60;
          const v = i < n * 60 && inCycle > 40 ? 3 : 0;
          return { seq: i, t: new Date(T0 + i * 100).toISOString(), ...fieldToGeo({ x: 20 + k * 5 + (inCycle > 40 ? (inCycle - 40) * 0.3 : 0), y: 20 }, SYNTHETIC_DEMO_FIELD), hAcc: 1.5, speed: v, synthetic: true };
        });
        for (let i = 0; i < samples.length; i += 500) {
          const ing = await app.inject({ method: "POST", url: "/v1/telemetry", payload: { schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId: dev, samples: samples.slice(i, i + 500) } });
          expect(ing.statusCode).toBe(202);
        }
      }
      return { sessionId, play, end: new Date(T0 + (n * 60 + 40) * 100).toISOString() };
    }
    const suggest = (a: FastifyInstance, sessionId: string, body: Record<string, unknown>) =>
      a.inject({ method: "POST", url: `/v1/sessions/${sessionId}/plays/suggest`, headers: auth, payload: body });
    const from = new Date(T0).toISOString();

    it("exactly 40 snaps and more than 40 are distinguishable; the 41st is reachable by continuing", async () => {
      const { sessionId, play, end } = await drills(41);
      const all: SuggestResponse = (await suggest(app, sessionId, { playId: play.id, from, to: end })).json();
      expect(all.snaps).toHaveLength(40);
      expect([all.moreSnaps, all.truncated]).toEqual([true, false]);
      expect(all.continueFrom).not.toBeNull();
      expect(Date.parse(all.continueFrom!)).toBeGreaterThan(Date.parse(all.snaps[39]!.snapAt));
      const rest: SuggestResponse = (await suggest(app, sessionId, { playId: play.id, from: all.continueFrom, to: end })).json();
      expect(rest.snaps).toHaveLength(1);
      expect([rest.moreSnaps, rest.continueFrom]).toEqual([false, null]);
      expect(Date.parse(rest.snaps[0]!.snapAt) - Date.parse(all.snaps[39]!.snapAt)).toBeGreaterThan(5000);
      // A window holding exactly 40: complete, nothing more to find.
      const forty: SuggestResponse = (await suggest(app, sessionId, { playId: play.id, from, to: new Date(Date.parse(all.snaps[39]!.snapAt) + 3000).toISOString() })).json();
      expect(forty.snaps).toHaveLength(40);
      expect([forty.moreSnaps, forty.continueFrom]).toEqual([false, null]);
    }, 60_000);

    it("a sample limit gives an explicit partial search with a continuation, or a request for a shorter range; rep reads refuse", async () => {
      const { sessionId, play, end } = await drills(6);
      const capped = async (maxMetricsRows: number) => {
        const a = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, maxMetricsRows });
        return a;
      };
      const full: SuggestResponse = (await suggest(app, sessionId, { playId: play.id, from, to: end })).json();
      expect(full.snaps).toHaveLength(6);
      // About 3.5 cycles of two devices.
      const a = await capped(420);
      try {
        const part: SuggestResponse = (await suggest(a, sessionId, { playId: play.id, from, to: end })).json();
        expect(part.truncated).toBe(true);
        expect(part.moreSnaps).toBe(true);
        expect(part.snaps.length).toBeGreaterThan(0);
        expect(part.snaps.length).toBeLessThan(6);
        // Every listed snap is one of the complete search's, with the same suggestion.
        for (const s of part.snaps) expect(full.snaps.map((x) => x.snapAt)).toContain(s.snapAt);
        expect(Date.parse(part.searchedTo!)).toBe(Date.parse(part.continueFrom!));
        // Continuing reaches every snap.
        const seen = new Set(part.snaps.map((s) => s.snapAt));
        let next = part.continueFrom;
        for (let guard = 0; next && guard < 10; guard++) {
          const r: SuggestResponse = (await suggest(a, sessionId, { playId: play.id, from: next, to: end })).json();
          for (const s of r.snaps) seen.add(s.snapAt);
          next = r.continueFrom;
        }
        expect([...seen].sort()).toEqual(full.snaps.map((s) => s.snapAt).sort());
        // A rep stored with the full read cannot be read back (or refitted) under the cap: no partial comparison.
        const snapAt = full.snaps[5]!.snapAt;
        const rep: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: null, dir: null, assignments: [{ playerId: play.document.players[0]!.id, deviceId: "dev-A" }] })).json();
        const tiny = await capped(20);
        try {
          const read = await tiny.inject({ method: "GET", url: `/v1/sessions/${sessionId}/plays/${rep.id}`, headers: auth });
          expect(read.statusCode).toBe(422);
          expect(read.json()).toMatchObject({ error: "telemetry_limit" });
          expect(read.json().comparison).toBeUndefined();
          const fit = await tiny.inject({ method: "POST", url: `/v1/sessions/${sessionId}/plays`, headers: auth, payload: { playId: play.id, playVersion: play.version, snapAt, spot: null, dir: null, assignments: [{ playerId: play.document.players[0]!.id, deviceId: "dev-A" }] } });
          expect([fit.statusCode, fit.json().error]).toEqual([422, "telemetry_limit"]);
          // Nothing searchable at all: a request for a shorter range.
          const none: SuggestResponse = (await suggest(tiny, sessionId, { playId: play.id, from, to: end })).json();
          expect([none.snaps.length, none.truncated, none.moreSnaps, none.continueFrom]).toEqual([0, true, true, null]);
        } finally {
          await tiny.close();
        }
      } finally {
        await a.close();
      }
    }, 60_000);
  });

  describe("#83: the 500-rep limit holds under concurrent creates", () => {
    /** A session with `n` reps (one through the API, the rest copied in SQL) and a valid create body. */
    async function filled(n: number) {
      const { sessionId, play, doc } = await custom(solo(), [{ id: "dev-QB", team: null, fixes: still(30, 20, SNAP_S - 2, SNAP_S + 2, 2) }]);
      const body = { playId: play.id, playVersion: play.version, snapAt, spot: { x: 30, y: 20 }, dir: 1, assignments: [{ playerId: doc.players[0]!.id, deviceId: "dev-QB" }] };
      const first = await post(`/v1/sessions/${sessionId}/plays`, body);
      expect(first.statusCode).toBe(201);
      await pool.query(
        `INSERT INTO play_rep (id, session_id, play_id, play_version, document, label, snap_at, spot_x_m, spot_y_m, attack_dir, spot_source, assignments)
         SELECT 'rep_fill_' || g, session_id, play_id, play_version, document, label, snap_at, spot_x_m, spot_y_m, attack_dir, spot_source, assignments
         FROM play_rep, generate_series(1, $2::int) g WHERE id = $1`,
        [(first.json() as PlayRep).id, n - 1],
      );
      return { sessionId, body };
    }
    const count = async (sessionId: string) => ((await get(`/v1/sessions/${sessionId}/plays`)).json() as PlayRepListResponse).reps.length;

    it("from 499, two creates synchronized past their checks give one 201 and one 409; the list holds 500", async () => {
      const { sessionId, body } = await filled(499);
      // Hold inserts (as the audit did): both creates read the count, then wait to insert.
      const hold = await pool.connect();
      await hold.query("BEGIN");
      await hold.query("LOCK TABLE play_rep IN SHARE MODE");
      try {
        const both = [post(`/v1/sessions/${sessionId}/plays`, body), post(`/v1/sessions/${sessionId}/plays`, body)];
        await new Promise((r) => setTimeout(r, 400));
        await hold.query("COMMIT");
        const codes = (await Promise.all(both)).map((r) => r.statusCode).sort();
        expect(codes).toEqual([201, 409]);
      } finally {
        hold.release();
      }
      const r409 = await post(`/v1/sessions/${sessionId}/plays`, body);
      expect([r409.statusCode, r409.json().error]).toEqual([409, "too_many_reps"]);
      expect(await count(sessionId)).toBe(500);
    }, 20_000);

    it("deleting a rep frees one slot; another session's writes are independent", async () => {
      const a = await filled(500);
      expect((await post(`/v1/sessions/${a.sessionId}/plays`, a.body)).statusCode).toBe(409);
      // Another session is not held up while this one's lock is taken.
      const b = await filled(1);
      const lock = await pool.connect();
      await lock.query("BEGIN");
      await lock.query("SELECT pg_advisory_xact_lock(7310424, hashtext($1))", [a.sessionId]);
      try {
        expect((await post(`/v1/sessions/${b.sessionId}/plays`, b.body)).statusCode).toBe(201);
      } finally {
        await lock.query("COMMIT");
        lock.release();
      }
      const victim = (await pool.query<{ id: string; version: number }>("SELECT id, version FROM play_rep WHERE session_id = $1 LIMIT 1", [a.sessionId])).rows[0]!;
      expect((await app.inject({ method: "DELETE", url: `/v1/sessions/${a.sessionId}/plays/${victim.id}?version=${victim.version}`, headers: auth })).statusCode).toBe(204);
      expect((await post(`/v1/sessions/${a.sessionId}/plays`, a.body)).statusCode).toBe(201);
      expect((await post(`/v1/sessions/${a.sessionId}/plays`, a.body)).statusCode).toBe(409);
      expect(await count(a.sessionId)).toBe(500);
    }, 20_000);
  });

  it("#66: the accuracy of the rep's own positions decides, not the samples read around it", async () => {
    // 1 m between −3.5 and −1.6 s before the snap; 8 m from the snap to +0.7 s.
    const { sessionId, play, doc } = await custom(solo(), [{ id: "dev-QB", team: null, fixes: [...still(30, 20, SNAP_S - 3.5, SNAP_S - 1.6, 1), ...still(30, 20, SNAP_S, SNAP_S + 0.7, 8)] }]);
    const assignments = [{ playerId: doc.players[0]!.id, deviceId: "dev-QB" }];
    const rep: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: { x: 30, y: 20 }, dir: 1, assignments })).json();
    const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
    expect(c.comparison.players[0]).toMatchObject({ status: "accuracy", medianAccM: 8, uncertaintyM: null });
  });

  it("#66: good positions in the rep stay comparable however poor the padding (5 m inclusive)", async () => {
    const { sessionId, play, doc } = await custom(solo(), [{ id: "dev-QB", team: null, fixes: [...still(30, 20, SNAP_S - 3.5, SNAP_S - 1.6, 9), ...still(30, 20, SNAP_S, SNAP_S + 0.7, 5)] }]);
    const assignments = [{ playerId: doc.players[0]!.id, deviceId: "dev-QB" }];
    const rep: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: { x: 30, y: 20 }, dir: 1, assignments })).json();
    const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
    expect(c.comparison.players[0]).toMatchObject({ status: "compared", medianAccM: 5, uncertaintyM: 5 });
  });

  it("#67: a fitted spot without snap accuracy withholds distances instead of adding 0", async () => {
    const d = newPlay("Solo route", null);
    d.players.push({ id: "o1", side: "offense", label: "X", x: 0, y: 0 });
    d.actions.push({ id: "a1", playerId: "o1", kind: "route", points: [{ x: 10, y: 0 }], speedMps: 6, delayS: 0 });
    const fixes: Fix[] = [{ s: SNAP_S, x: 30, y: 20, hAcc: null }, ...[0.1, 0.2, 0.3].map((t) => ({ s: SNAP_S + t, x: 30 + 6 * t, y: 20, hAcc: 1, v: 6 }))];
    const { sessionId, play } = await custom(d, [{ id: "dev-X", team: null, fixes }]);
    const rep: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: null, dir: null, assignments: [{ playerId: "o1", deviceId: "dev-X" }] })).json();
    expect(rep.spotSource).toBe("fitted");
    const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
    expect(c.fit!.uncertaintyM).toBeNull();
    expect(c.comparison.spotUncertaintyUnknown).toBe(true);
    expect(c.comparison.players[0]).toMatchObject({ status: "spot", uncertaintyM: null, actions: [] });
  });

  it("#68: after a missed turn the end is not credited to an earlier fix", async () => {
    const d = newPlay("Out and back", null);
    d.players.push({ id: "o1", side: "offense", label: "X", x: 0, y: 0 });
    d.actions.push({ id: "a1", playerId: "o1", kind: "route", points: [{ x: 10, y: 0 }, { x: 3, y: 0 }], speedMps: 6, delayS: 0 });
    const fixes: Fix[] = [...still(30, 20, SNAP_S - 3, SNAP_S, 1), { s: SNAP_S + 0.6, x: 33, y: 20, hAcc: 1, v: 5 }, { s: SNAP_S + 1.5, x: 35, y: 20, hAcc: 1, v: 2 }];
    const { sessionId, play } = await custom(d, [{ id: "dev-X", team: null, fixes }]);
    const rep: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: { x: 30, y: 20 }, dir: 1, assignments: [{ playerId: "o1", deviceId: "dev-X" }] })).json();
    const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
    const [turn, end] = c.comparison.players[0]!.actions[0]!.points;
    expect(turn).toMatchObject({ reached: false });
    expect(turn!.closestS).toBeCloseTo(1.5, 6);
    expect(end).toMatchObject({ reached: false, closestM: null, closestS: null });
  });

  it("#69 and #70: the finder withholds unreliable distances and never assigns an offense device to a defender", async () => {
    const d = newPlay("Mini", null);
    d.players.push({ id: "o1", side: "offense", label: "A", x: 0, y: 0 }, { id: "o2", side: "offense", label: "B", x: 0, y: 6 }, { id: "d1", side: "defense", label: "D", x: 4, y: 3 });
    const at = [
      [30, 24],
      [30, 30],
      [34, 27],
    ];
    const devs = (team: string | null, hAcc: number) => at.map(([x, y], i) => ({ id: `dev-${i}`, team, fixes: still(x!, y!, SNAP_S - 5, SNAP_S + 5, hAcc) }));
    {
      const { sessionId, play } = await custom(d, devs("Offense", 1));
      const s: SuggestResponse = (await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: snapAt })).json();
      const sug = s.snaps[0]!.suggestion!;
      expect(sug.assignments.map((a) => a.playerId).sort()).toEqual(["o1", "o2"]);
      expect(sug.sideUnknown).toEqual([]);
      expect(sug.meanDistanceM).toBeCloseTo(0, 6);
      expect(sug.meanDistanceUncertaintyM).not.toBeNull();
      // Persisting an offense device on the defender is refused; the defender stays not tracked.
      const bad = await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: { x: 30, y: 24 }, dir: 1, assignments: [...sug.assignments, { playerId: "d1", deviceId: "dev-2" }] });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().problems.join()).toMatch(/registered to Offense/);
      const rep: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: sug.spot, dir: sug.dir, assignments: sug.assignments })).json();
      const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
      expect(c.comparison.players.find((p) => p.label === "D")!.status).toBe("untracked");
    }
    await pool.query("TRUNCATE play_rep, play, play_collection, session_event, telemetry_sample, session_device, session CASCADE");
    {
      // 7 m everywhere, team names that say nothing about the side: matched, listed for confirmation, no distance shown.
      const { sessionId, play } = await custom(d, devs("Eagles", 7));
      const sug = ((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: snapAt })).json() as SuggestResponse).snaps[0]!.suggestion!;
      expect(sug.assignments).toHaveLength(3);
      expect([...sug.sideUnknown].sort()).toEqual(["d1", "o1", "o2"]);
      expect(sug).toMatchObject({ meanDistanceM: null, meanDistanceUncertaintyM: null, meanDistanceUnavailable: "accuracy" });
      expect(sug.excluded).toHaveLength(3);
    }
  });

  describe("#78: starters and the athletes they are counted against are one population", () => {
    const two = () => {
      const d = newPlay("Two", null);
      d.players.push({ id: "p", side: "offense", label: "P", x: 0, y: 0 }, { id: "q", side: "offense", label: "Q", x: 0, y: 6 });
      d.actions.push({ id: "a1", playerId: "p", kind: "route", points: [{ x: 15, y: 0 }], speedMps: 6, delayS: 0 }, { id: "a2", playerId: "q", kind: "route", points: [{ x: 15, y: 6 }], speedMps: 6, delayS: 0 });
      return d;
    };
    /** Standing at −1 and 0 s from the snap, 3 m/s at +0.5 and +1 s (the audit fixture). */
    const speedOnly: Fix[] = [[-1, 0], [0, 0], [0.5, 3], [1, 3]].map(([t, v]) => ({ s: SNAP_S + t!, x: null, y: null, hAcc: null, v: v! }));
    const positioned = (y: number): Fix[] => [[-1, 0], [0, 0], [0.5, 3], [1, 3]].map(([t, v]) => ({ s: SNAP_S + t!, x: 30 + (t! > 0 ? 3 * t! : 0), y, hAcc: 1, v: v! }));
    const range = { from: new Date(T0).toISOString(), to: new Date(T0 + 20_000).toISOString() };

    it("all speed-only: 2 of 2 started, with no device to match", async () => {
      const { sessionId, play } = await custom(two(), [
        { id: "dev-A", team: null, fixes: speedOnly },
        { id: "dev-B", team: null, fixes: speedOnly },
      ]);
      const s: SuggestResponse = (await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, ...range })).json();
      expect(s.snaps).toHaveLength(1);
      expect(s.snaps[0]).toMatchObject({ snapAt, started: 2, of: 2, suggestion: null, devicesAtSnap: [] });
    });

    it("mixed and missing positions: never more starters than athletes counted", async () => {
      const { sessionId, play } = await custom(two(), [
        { id: "dev-A", team: null, fixes: speedOnly },
        { id: "dev-B", team: null, fixes: positioned(24) },
        // Positions only long before the snap: not counted at the snap.
        { id: "dev-C", team: null, fixes: still(40, 24, SNAP_S - 6, SNAP_S - 4, 1) },
      ]);
      const s: SuggestResponse = (await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, ...range })).json();
      expect(s.snaps).toHaveLength(1);
      expect(s.snaps[0]).toMatchObject({ started: 2, of: 2, devicesAtSnap: ["dev-B"] });
      for (const x of s.snaps) expect(x.started!).toBeLessThanOrEqual(x.of!);
    });
  });

  it("#79: one acceleration is attributed to one movement; the next is continuous movement", async () => {
    const d = newPlay("Two moves", null);
    d.players.push({ id: "p", side: "offense", label: "P", x: 0, y: 0 });
    d.actions.push(
      { id: "a1", playerId: "p", kind: "route", points: [{ x: 2, y: 0 }], speedMps: 5, delayS: 0 },
      { id: "a2", playerId: "p", kind: "route", points: [{ x: 2, y: 2 }], speedMps: 5, delayS: 0 },
    );
    const run: Fix[] = Array.from({ length: 30 }, (_, k) => ({ s: SNAP_S + 0.1 * (k + 1), x: 30 + 0.5 * (k + 1), y: 24, hAcc: 1, v: 5 }));
    const { sessionId, play } = await custom(d, [{ id: "dev-P", team: null, fixes: [...still(30, 24, SNAP_S - 3, SNAP_S, 1), ...run] }]);
    const r = await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: { x: 30, y: 24 }, dir: 1, assignments: [{ playerId: "p", deviceId: "dev-P" }] });
    expect(r.statusCode).toBe(201);
    const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${(r.json() as PlayRep).id}`)).json();
    expect(c.comparison.players[0]!.actions.map((a) => [a.startedS, a.startEvidence])).toEqual([
      [0, "start"],
      [null, "moving"],
    ]);
  });

  describe("#71 and #76: the saved alignment is the one shown; manual matching when the finder cannot", () => {
    const pq = () => {
      const d = newPlay("P and Q", null);
      d.players.push({ id: "p", side: "offense", label: "P", x: 0, y: 0 }, { id: "q", side: "offense", label: "Q", x: 0, y: 6 });
      d.actions.push({ id: "a1", playerId: "p", kind: "route", points: [{ x: 15, y: 0 }], speedMps: 6, delayS: 0 });
      return d;
    };
    // P drifts 0.2 m backward after the snap with 1 m accuracy; Q stands.
    const drift: Fix[] = [
      ...still(30, 24, SNAP_S - 5, SNAP_S, 1),
      ...[[0.5, 30.1], [1, 30.2], [1.5, 30.3], [2, 29.8], [2.5, 29.9], [3, 29.9]].map(([t, x]) => ({ s: SNAP_S + t!, x: x!, y: 24, hAcc: 1 })),
    ];

    it("#71: a confirmed fit is saved as shown; changed evidence asks for confirmation first", async () => {
      const { sessionId, play } = await custom(pq(), [
        { id: "dev-P", team: "Offense", fixes: drift },
        { id: "dev-Q", team: "Offense", fixes: still(30, 30, SNAP_S - 5, SNAP_S + 5, 1) },
      ]);
      const sug = ((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: snapAt })).json() as SuggestResponse).snaps[0]!.suggestion!;
      expect(sug.dir).toBe(1);
      expect(sug.spot.x).toBeCloseTo(30, 2);
      expect(sug.spot.y).toBeCloseTo(24, 2);
      const body = { playId: play.id, playVersion: play.version, snapAt, spot: null, dir: null, assignments: sug.assignments };
      const ok = await post(`/v1/sessions/${sessionId}/plays`, { ...body, expectFit: { spot: sug.spot, dir: sug.dir } });
      expect(ok.statusCode).toBe(201);
      const rep: PlayRep = ok.json();
      expect(rep).toMatchObject({ spotSource: "fitted", dir: sug.dir });
      expect(rep.spot.x).toBeCloseTo(sug.spot.x, 6);
      expect(rep.spot.y).toBeCloseTo(sug.spot.y, 6);
      // Without a confirmation the same fit is saved too (one fit for preview and save).
      const plain: PlayRep = (await post(`/v1/sessions/${sessionId}/plays`, body)).json();
      expect(plain.dir).toBe(sug.dir);
      expect(plain.spot.x).toBeCloseTo(sug.spot.x, 6);
      // A preview that no longer matches the stored positions: nothing saved, the revised fit returned.
      const before = ((await get(`/v1/sessions/${sessionId}/plays`)).json() as PlayRepListResponse).reps.length;
      const changed = await post(`/v1/sessions/${sessionId}/plays`, { ...body, expectFit: { spot: { x: 30, y: 30 }, dir: -1 } });
      expect(changed.statusCode).toBe(409);
      expect(changed.json()).toMatchObject({ error: "fit_changed", fit: { dir: 1, dirFrom: "alignment" } });
      expect(((await get(`/v1/sessions/${sessionId}/plays`)).json() as PlayRepListResponse).reps.length).toBe(before);
      const revised = changed.json().fit as { spot: { x: number; y: number }; dir: 1 | -1 };
      expect((await post(`/v1/sessions/${sessionId}/plays`, { ...body, expectFit: { spot: revised.spot, dir: revised.dir } })).statusCode).toBe(201);
      // On update too.
      const upd = await put(`/v1/sessions/${sessionId}/plays/${rep.id}`, { label: null, snapAt, spot: null, dir: null, assignments: sug.assignments, version: 1, expectFit: { spot: { x: 31, y: 24 }, dir: 1 } });
      expect(upd.statusCode).toBe(409);
      expect(upd.json().error).toBe("fit_changed");
      // A coach spot cannot carry a fit to confirm.
      expect((await post(`/v1/sessions/${sessionId}/plays`, { ...body, spot: { x: 30, y: 24 }, dir: 1, expectFit: { spot: sug.spot, dir: 1 } })).statusCode).toBe(400);
    });

    it("#76: one device at the snap can be matched by hand with the coach's direction; with none, nothing is offered", async () => {
      const { sessionId, play } = await custom(pq(), [{ id: "dev-P", team: null, fixes: still(30, 24, SNAP_S - 5, SNAP_S + 5, 1) }]);
      const snap = ((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: snapAt })).json() as SuggestResponse).snaps[0]!;
      expect(snap.suggestion).toBeNull();
      expect(snap.devicesAtSnap).toEqual(["dev-P"]);
      const r = await post(`/v1/sessions/${sessionId}/plays`, { playId: play.id, playVersion: play.version, snapAt, spot: null, dir: -1, assignments: [{ playerId: "p", deviceId: "dev-P" }] });
      expect(r.statusCode).toBe(201);
      const rep: PlayRep = r.json();
      expect(rep).toMatchObject({ spotSource: "fitted", dir: -1 });
      const c: PlayRepResponse = (await get(`/v1/sessions/${sessionId}/plays/${rep.id}`)).json();
      expect(c.comparison.players.find((p) => p.label === "P")!.status).toBe("compared");
      expect(c.comparison.players.find((p) => p.label === "Q")!.status).toBe("untracked");
      // A moment with no stored position: no suggestion and no device to match.
      const empty = ((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: new Date(T0 + 60_000).toISOString() })).json() as SuggestResponse).snaps[0]!;
      expect(empty).toMatchObject({ suggestion: null, devicesAtSnap: [] });
    });

    it("normal automatic matching still lists every device at the snap", async () => {
      const { sessionId, play } = await custom(pq(), [
        { id: "dev-P", team: null, fixes: still(30, 24, SNAP_S - 5, SNAP_S + 5, 1) },
        { id: "dev-Q", team: null, fixes: still(30, 30, SNAP_S - 5, SNAP_S + 5, 1) },
      ]);
      const snap = ((await post(`/v1/sessions/${sessionId}/plays/suggest`, { playId: play.id, at: snapAt })).json() as SuggestResponse).snaps[0]!;
      expect(snap.suggestion!.assignments).toHaveLength(2);
      expect([...snap.devicesAtSnap].sort()).toEqual(["dev-P", "dev-Q"]);
    });
  });
});
