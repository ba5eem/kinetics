import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { ROUTES, actionFromTemplate, newPlay, type CollectionResponse, type PlayCollection, type StoredPlay } from "@kinetics/playbook";
import { buildApp } from "../src/app";
import { actAs, makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/**
 * P06-M03 digital playbook API against a real PostgreSQL database.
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
  await pool.query("TRUNCATE play, play_collection CASCADE");
});

const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, headers: auth, payload: payload as object });
const put = (url: string, payload: unknown) => app.inject({ method: "PUT", url, headers: auth, payload: payload as object });

async function collection(name = "Install week 1"): Promise<PlayCollection> {
  const r = await post("/v1/playbook/collections", { name });
  expect(r.statusCode).toBe(201);
  return r.json();
}

function play(name = "Doubles go") {
  const d = newPlay(name, "gun-2x2");
  const z = d.players.find((p) => p.label === "Z")!;
  d.actions.push(actionFromTemplate(d, z.id, ROUTES.find((r) => r.id === "go")!, z));
  return d;
}

describe("playbook API (P06-M03)", () => {
  it("changes need a coach; a viewer reads; nobody else", async () => {
    expect((await app.inject({ method: "POST", url: "/v1/playbook/collections", headers: {}, payload: { name: "x" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/v1/playbook/collections", headers: org.viewer, payload: { name: "x" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/v1/playbook", headers: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/v1/playbook", headers: org.viewer })).statusCode).toBe(200);
  });

  it("creates a collection, adds plays in order, reads them back rounded", async () => {
    const c = await collection();
    expect(c).toMatchObject({ name: "Install week 1", description: "", playCount: 0 });
    const a = await post(`/v1/playbook/collections/${c.id}/plays`, { document: play("A") });
    expect(a.statusCode).toBe(201);
    const pa: StoredPlay = a.json();
    expect(pa).toMatchObject({ collectionId: c.id, position: 0, version: 1 });
    // Stored to the centimetre.
    expect(pa.document.players.every((p) => Math.round(p.x * 100) / 100 === p.x)).toBe(true);
    const b: StoredPlay = (await post(`/v1/playbook/collections/${c.id}/plays`, { document: play("B") })).json();
    expect(b.position).toBe(1);
    const got: CollectionResponse = (await app.inject({ method: "GET", url: `/v1/playbook/collections/${c.id}` })).json();
    expect(got.collection.playCount).toBe(2);
    expect(got.plays.map((p) => p.document.name)).toEqual(["A", "B"]);
    const list = (await app.inject({ method: "GET", url: "/v1/playbook" })).json() as { collections: PlayCollection[] };
    expect(list.collections.map((x) => x.id)).toEqual([c.id]);
  });

  it("refuses invalid play documents with every problem, and drops unknown keys", async () => {
    const c = await collection();
    const bad = { ...play(), name: "", players: [{ id: "p", side: "offense", label: "QB", x: 999, y: 0 }] };
    const r = await post(`/v1/playbook/collections/${c.id}/plays`, { document: bad });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("invalid_play");
    expect(r.json().problems.length).toBeGreaterThanOrEqual(2);
    const extra = { ...play(), secret: "dropped" };
    const ok: StoredPlay = (await post(`/v1/playbook/collections/${c.id}/plays`, { document: extra })).json();
    expect("secret" in ok.document).toBe(false);
  });

  it("updates need the current version: a stale one gets 409 with the current play", async () => {
    const c = await collection();
    const p: StoredPlay = (await post(`/v1/playbook/collections/${c.id}/plays`, { document: play() })).json();
    const doc = { ...p.document, name: "Renamed" };
    const u = await put(`/v1/playbook/plays/${p.id}`, { document: doc, version: 1 });
    expect(u.statusCode).toBe(200);
    expect(u.json()).toMatchObject({ version: 2, document: { name: "Renamed" } });
    const stale = await put(`/v1/playbook/plays/${p.id}`, { document: { ...doc, name: "Other" }, version: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { version: 2, document: { name: "Renamed" } } });
    expect((await put(`/v1/playbook/plays/play_missing`, { document: doc, version: 1 })).statusCode).toBe(404);
  });

  it("reorders, moves and deletes plays; deleting a collection deletes its plays", async () => {
    const c = await collection();
    const c2 = await collection("Red zone");
    const ids: string[] = [];
    for (const n of ["A", "B", "C"]) ids.push(((await post(`/v1/playbook/collections/${c.id}/plays`, { document: play(n) })).json() as StoredPlay).id);
    expect((await put(`/v1/playbook/collections/${c.id}/order`, { playIds: [ids[0]] })).statusCode).toBe(400);
    const o = await put(`/v1/playbook/collections/${c.id}/order`, { playIds: [ids[2], ids[0], ids[1]] });
    expect(o.json().plays.map((p: StoredPlay) => p.document.name)).toEqual(["C", "A", "B"]);
    const m = await post(`/v1/playbook/plays/${ids[0]}/move`, { collectionId: c2.id });
    expect(m.json()).toMatchObject({ collectionId: c2.id, position: 0 });
    expect((await app.inject({ method: "DELETE", url: `/v1/playbook/plays/${ids[1]}`, headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${ids[1]}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/v1/playbook/collections/${c.id}`, headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${ids[2]}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${ids[0]}` })).statusCode).toBe(200);
  });

  it("renames a collection and validates ids and names", async () => {
    const c = await collection();
    const r = await put(`/v1/playbook/collections/${c.id}`, { name: "Week 2", description: "Base plays" });
    expect(r.json()).toMatchObject({ name: "Week 2", description: "Base plays" });
    expect((await post("/v1/playbook/collections", { name: "" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/v1/playbook/collections/bad%20id" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/v1/playbook/collections/pbk_none" })).statusCode).toBe(404);
    expect((await post(`/v1/playbook/collections/pbk_none/plays`, { document: play() })).statusCode).toBe(404);
  });
});
