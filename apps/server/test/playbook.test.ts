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
    expect((await app.inject({ method: "DELETE", url: `/v1/playbook/plays/${ids[1]}?collectionId=${c.id}&version=1`, headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${ids[1]}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/v1/playbook/collections/${c.id}`, headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${ids[2]}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${ids[0]}` })).statusCode).toBe(200);
  });

  it("boundary coordinates round-trip through POST, GET and PUT unchanged (#60)", async () => {
    const c = await collection();
    const d = play("Edges");
    const W = 48.768;
    d.players[0]!.y = W;
    d.players[1]!.y = -W;
    d.players[2]!.x = 60 * 0.9144;
    d.players[3]!.x = -25 * 0.9144;
    d.actions[0]!.points = [{ x: 10, y: W }, { x: 12, y: -W }];
    d.notesOnField = [{ id: "n1", x: 1, y: W, text: "right edge" }, { id: "n2", x: 1, y: -W, text: "left edge" }];
    const r = await post(`/v1/playbook/collections/${c.id}/plays`, { document: d });
    expect(r.statusCode).toBe(201);
    const p: StoredPlay = r.json();
    const got: StoredPlay = (await app.inject({ method: "GET", url: `/v1/playbook/plays/${p.id}` })).json();
    expect(got.document).toEqual(p.document);
    const u = await put(`/v1/playbook/plays/${p.id}`, { document: got.document, version: got.version });
    expect(u.statusCode).toBe(200);
    expect((u.json() as StoredPlay).document).toEqual(got.document);
    // Outside the domain stays refused.
    const bad = { ...got.document, notesOnField: [{ id: "n1", x: 1, y: 48.78, text: "off" }] };
    const b = await put(`/v1/playbook/plays/${p.id}`, { document: bad, version: 2 });
    expect(b.statusCode).toBe(400);
    expect(b.json().problems).toEqual(["notesOnField[0]: outside the play area."]);
  });

  it("refuses duplicate note ids; a stored duplicate is repaired on read so each note edits alone (#61)", async () => {
    const c = await collection();
    const d = play("Notes");
    d.notesOnField = [{ id: "n1", x: 1, y: 1, text: "one" }, { id: "n1", x: 2, y: 2, text: "two" }];
    const r = await post(`/v1/playbook/collections/${c.id}/plays`, { document: d });
    expect(r.statusCode).toBe(400);
    expect(r.json().problems).toEqual(["notesOnField[1]: id n1 is already used by notesOnField[0]; give each note its own id."]);
    const ok: StoredPlay = (await post(`/v1/playbook/collections/${c.id}/plays`, { document: { ...d, notesOnField: [d.notesOnField[0]] } })).json();
    const upd = await put(`/v1/playbook/plays/${ok.id}`, { document: d, version: 1 });
    expect(upd.statusCode).toBe(400);
    // A document stored before the check (written directly, as old data would be).
    await pool.query("UPDATE play SET document = $2 WHERE id = $1", [ok.id, { ...ok.document, notesOnField: d.notesOnField }]);
    const got: StoredPlay = (await app.inject({ method: "GET", url: `/v1/playbook/plays/${ok.id}` })).json();
    expect(got.document.notesOnField).toEqual([{ id: "n1", x: 1, y: 1, text: "one" }, { id: "n2", x: 2, y: 2, text: "two" }]);
    // Edit only the second note and save; the first is untouched.
    const edited = { ...got.document, notesOnField: got.document.notesOnField.map((n) => (n.id === "n2" ? { ...n, text: "two edited" } : n)) };
    const s = await put(`/v1/playbook/plays/${ok.id}`, { document: edited, version: got.version });
    expect(s.statusCode).toBe(200);
    expect((s.json() as StoredPlay).document.notesOnField.map((n) => n.text)).toEqual(["one", "two edited"]);
  });

  it("deletes only the play state that was confirmed: a moved or edited play is kept (audit #51)", async () => {
    const a = await collection("A");
    const b = await collection("B");
    const p = (await post(`/v1/playbook/collections/${a.id}/plays`, { document: play("Spot") })).json() as StoredPlay;
    const del = (q: string) => app.inject({ method: "DELETE", url: `/v1/playbook/plays/${p.id}${q}`, headers: auth });
    const deletes = async () => Number((await pool.query("SELECT count(*) FROM audit_event WHERE action = 'playbook.play_delete' AND target_id = $1", [p.id])).rows[0].count);
    // The expected state is required.
    expect((await del("")).statusCode).toBe(400);
    expect((await del(`?collectionId=${a.id}`)).statusCode).toBe(400);
    // Confirmed in A at version 1; meanwhile moved to B.
    expect((await post(`/v1/playbook/plays/${p.id}/move`, { collectionId: b.id })).statusCode).toBe(200);
    const moved = await del(`?collectionId=${a.id}&version=1`);
    expect(moved.statusCode).toBe(409);
    expect(moved.json()).toMatchObject({ error: "play_changed", changed: ["collection"], current: { id: p.id, collectionId: b.id, version: 1 } });
    // Confirmed at version 1 in B; meanwhile edited to version 2.
    expect((await put(`/v1/playbook/plays/${p.id}`, { document: play("Spot v2"), version: 1 })).statusCode).toBe(200);
    const edited = await del(`?collectionId=${b.id}&version=1`);
    expect(edited.statusCode).toBe(409);
    expect(edited.json()).toMatchObject({ error: "play_changed", changed: ["version"], current: { version: 2, document: { name: "Spot v2" } } });
    // Both refused: the play is intact and nothing was recorded as deleted.
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${p.id}` })).json()).toMatchObject({ collectionId: b.id, version: 2 });
    expect(await deletes()).toBe(0);
    // The current, confirmed state deletes, once.
    expect((await del(`?collectionId=${b.id}&version=2`)).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${p.id}` })).statusCode).toBe(404);
    expect((await del(`?collectionId=${b.id}&version=2`)).statusCode).toBe(404);
    expect(await deletes()).toBe(1);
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

describe("collection and play capacity on every write path (audit #59)", () => {
  /** A collection holding `n` plays (one through the API, the rest copied in SQL). */
  async function withPlays(n: number, name: string) {
    const c = await collection(name);
    const first = await post(`/v1/playbook/collections/${c.id}/plays`, { document: play() });
    expect(first.statusCode).toBe(201);
    await pool.query(
      `INSERT INTO play (id, collection_id, position, document) SELECT 'ply_fill_' || $2 || '_' || g, collection_id, g, document FROM play, generate_series(1, $3::int) g WHERE id = $1`,
      [(first.json() as StoredPlay).id, c.id, n - 1],
    );
    return c;
  }
  const plays = async (id: string) => ((await app.inject({ method: "GET", url: `/v1/playbook/collections/${id}`, headers: auth })).json() as CollectionResponse).plays;
  const move = (playId: string, collectionId: string) => post(`/v1/playbook/plays/${playId}/move`, { collectionId });

  it("a move into a 299-play collection succeeds; into a 300-play one it is refused and nothing changes", async () => {
    const src = await withPlays(3, "Source");
    const [p1, p2] = await plays(src.id);
    const almost = await withPlays(299, "Almost");
    expect((await move(p1!.id, almost.id)).statusCode).toBe(200);
    expect(await plays(almost.id)).toHaveLength(300);
    const refused = await move(p2!.id, almost.id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "collection_full", limit: 300 });
    expect(refused.json().message).toMatch(/300 plays/);
    // The source still has the play; both collections can be reordered.
    expect((await plays(src.id)).map((p) => p.id)).toContain(p2!.id);
    for (const c of [src, almost]) {
      const ids = (await plays(c.id)).map((p) => p.id).reverse();
      expect((await put(`/v1/playbook/collections/${c.id}/order`, { playIds: ids })).statusCode).toBe(200);
    }
  }, 30_000);

  it("two moves competing for the last slot: one succeeds, one is refused; the destination holds 300", async () => {
    const src = await withPlays(2, "Source");
    const [p1, p2] = await plays(src.id);
    const almost = await withPlays(299, "Almost");
    const codes = (await Promise.all([move(p1!.id, almost.id), move(p2!.id, almost.id)])).map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409]);
    expect(await plays(almost.id)).toHaveLength(300);
    expect(await plays(src.id)).toHaveLength(1);
  }, 30_000);

  it("a move into the collection the play is in changes nothing, even when it is full", async () => {
    const full = await withPlays(300, "Full");
    const before = await plays(full.id);
    const r = await move(before[0]!.id, full.id);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: before[0]!.id, position: before[0]!.position, version: before[0]!.version });
    expect(await plays(full.id)).toEqual(before);
  }, 30_000);

  it("two simultaneous creates at 199 collections leave exactly 200 and one actionable conflict", async () => {
    await pool.query(
      "INSERT INTO play_collection (id, name, description, org_id) SELECT 'col_fill_' || g, 'Filler ' || g, '', $1 FROM generate_series(1, 199) g",
      [org.orgId],
    );
    // Hold inserts (as the audit did) so both creates have read the count before either inserts.
    const hold = await pool.connect();
    await hold.query("BEGIN");
    await hold.query("LOCK TABLE play_collection IN SHARE MODE");
    let results: Awaited<ReturnType<typeof post>>[];
    try {
      const both = [post("/v1/playbook/collections", { name: "One" }), post("/v1/playbook/collections", { name: "Two" })];
      await new Promise((r) => setTimeout(r, 400));
      await hold.query("COMMIT");
      results = await Promise.all(both);
    } finally {
      hold.release();
    }
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const conflict = results.find((r) => r.statusCode === 409)!.json();
    expect(conflict).toMatchObject({ error: "too_many_collections", limit: 200 });
    expect(conflict.message).toMatch(/200 collections/);
    expect((await pool.query("SELECT count(*)::int AS n FROM play_collection WHERE org_id = $1", [org.orgId])).rows[0].n).toBe(200);
  }, 30_000);
});

describe("choosing a play from the whole playbook (audit #81)", () => {
  type Page = { plays: { id: string; collectionId: string; collectionName: string; name: string; players: number; version: number }[]; next: string | null };
  const list = async (query = "", h: Headers = auth) => {
    const r = await app.inject({ method: "GET", url: `/v1/playbook/plays${query}`, headers: h });
    return { status: r.statusCode, body: r.json() as Page };
  };

  it("lists every play past 50 collections, a page at a time, without documents, and finds one by name", async () => {
    // The play is in the oldest collection; 50 newer, empty collections come first in the collection list.
    const old = await collection("Aaa oldest");
    const target = (await post(`/v1/playbook/collections/${old.id}/plays`, { document: play("Linked older play") })).json() as StoredPlay;
    for (let i = 0; i < 51; i++) await collection(`Empty ${String(i).padStart(2, "0")}`);
    const filled = await collection("Zz filled");
    for (let i = 0; i < 5; i++) expect((await post(`/v1/playbook/collections/${filled.id}/plays`, { document: play(`Play ${i}`) })).statusCode).toBe(201);
    const collections = (await app.inject({ method: "GET", url: "/v1/playbook" })).json().collections as PlayCollection[];
    expect(collections.slice(0, 50).some((c) => c.id === old.id)).toBe(false);

    const seen: string[] = [];
    let after: string | null = null;
    let pages = 0;
    do {
      const { status, body } = await list(`?limit=2${after ? `&after=${after}` : ""}`);
      expect(status).toBe(200);
      for (const p of body.plays) expect(p).not.toHaveProperty("document");
      seen.push(...body.plays.map((p) => p.id));
      after = body.next;
      pages++;
    } while (after && pages < 10);
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
    // Collections most recently changed first, then the play order: the oldest collection's play comes last.
    expect(seen.at(-1)).toBe(target.id);
    const first = (await list()).body;
    expect(first.next).toBeNull();
    expect(first.plays.map((p) => p.name)).toEqual(["Play 0", "Play 1", "Play 2", "Play 3", "Play 4", "Linked older play"]);
    expect(first.plays.at(-1)).toMatchObject({ id: target.id, collectionId: old.id, collectionName: "Aaa oldest", name: "Linked older play", version: 1 });
    expect(first.plays.at(-1)!.players).toBe(target.document.players.length);

    // Search by play name or collection name; LIKE wildcards are literal.
    expect((await list("?q=linked%20older")).body.plays.map((p) => p.id)).toEqual([target.id]);
    expect((await list("?q=Zz%20FILLED")).body.plays).toHaveLength(5);
    expect((await list("?q=%25")).body.plays).toHaveLength(0);
    expect((await list("?q=_")).body.plays).toHaveLength(0);
    // The chosen play is read on its own.
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${target.id}` })).json().document.name).toBe("Linked older play");
  });

  it("keeps the rest of the list when a collection is deleted while choosing; validates the query; other organizations see nothing", async () => {
    const a = await collection("A");
    const b = await collection("B");
    for (const c of [a, b]) for (let i = 0; i < 2; i++) await post(`/v1/playbook/collections/${c.id}/plays`, { document: play(`${c.name} ${i}`) });
    const p1 = (await list("?limit=1")).body;
    expect(p1.plays[0]!.collectionId).toBe(b.id); // changed last
    expect((await app.inject({ method: "DELETE", url: `/v1/playbook/collections/${b.id}` })).statusCode).toBe(204);
    const p2 = (await list(`?limit=10&after=${p1.next}`)).body;
    expect(p2.plays.map((p) => p.collectionId)).toEqual([a.id, a.id]);
    expect((await app.inject({ method: "GET", url: `/v1/playbook/plays/${p1.plays[0]!.id}` })).statusCode).toBe(404);

    expect((await list("?after=not-a-cursor")).status).toBe(400);
    expect((await list("?limit=0")).status).toBe(400);
    expect((await list("?limit=501")).status).toBe(400);
    expect((await list("?other=1")).status).toBe(400);
    expect((await list("", org.viewer)).status).toBe(200);
    const other = await makeOrg(pool, "Elsewhere");
    expect((await list("", other.coach)).body.plays).toEqual([]);
    expect((await app.inject({ method: "GET", url: "/v1/playbook/plays", headers: {} })).statusCode).toBe(401);
  });
});

describe("collection timestamps and reorder existence (audit #64, #65)", () => {
  it("refreshes source and destination collection updatedAt on move, and parent updatedAt on delete, but not on failed writes (audit #64)", async () => {
    const a = await collection("Alpha");
    const b = await collection("Beta");
    const c = await collection("Gamma");
    const p = (await post(`/v1/playbook/collections/${a.id}/plays`, { document: play("Slant") })).json() as StoredPlay;
    // Set distinct preexisting timestamps in the past so any refresh is unmistakable.
    await pool.query("UPDATE play_collection SET updated_at = '2026-01-01T00:00:00Z' WHERE id = $1", [a.id]);
    await pool.query("UPDATE play_collection SET updated_at = '2026-01-02T00:00:00Z' WHERE id = $1", [b.id]);
    await pool.query("UPDATE play_collection SET updated_at = '2026-01-03T00:00:00Z' WHERE id = $1", [c.id]);

    // Failed move (missing destination) leaves timestamps intact.
    expect((await post(`/v1/playbook/plays/${p.id}/move`, { collectionId: "pbk_missing" })).statusCode).toBe(404);
    const afterFail = ((await app.inject({ method: "GET", url: "/v1/playbook", headers: auth })).json() as { collections: PlayCollection[] }).collections;
    expect(afterFail.map((x) => x.id)).toEqual([c.id, b.id, a.id]);
    expect(afterFail.find((x) => x.id === a.id)!.updatedAt).toBe("2026-01-01T00:00:00.000Z");

    // Successful move updates both source (a) and destination (b); c stays untouched and moves to the bottom.
    expect((await post(`/v1/playbook/plays/${p.id}/move`, { collectionId: b.id })).statusCode).toBe(200);
    const afterMove = ((await app.inject({ method: "GET", url: "/v1/playbook", headers: auth })).json() as { collections: PlayCollection[] }).collections;
    expect(afterMove.find((x) => x.id === a.id)!.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
    expect(afterMove.find((x) => x.id === b.id)!.updatedAt).not.toBe("2026-01-02T00:00:00.000Z");
    expect(afterMove.find((x) => x.id === c.id)!.updatedAt).toBe("2026-01-03T00:00:00.000Z");
    expect(afterMove.at(-1)!.id).toBe(c.id);

    // Reset b back into the past; failed delete (wrong version) must not refresh b.
    await pool.query("UPDATE play_collection SET updated_at = '2026-01-02T00:00:00Z' WHERE id = $1", [b.id]);
    expect((await app.inject({ method: "DELETE", url: `/v1/playbook/plays/${p.id}?collectionId=${b.id}&version=99`, headers: auth })).statusCode).toBe(409);
    const afterBadDel = ((await app.inject({ method: "GET", url: `/v1/playbook/collections/${b.id}`, headers: auth })).json() as CollectionResponse).collection;
    expect(afterBadDel.updatedAt).toBe("2026-01-02T00:00:00.000Z");

    // Successful delete updates b's timestamp and decrements playCount.
    expect((await app.inject({ method: "DELETE", url: `/v1/playbook/plays/${p.id}?collectionId=${b.id}&version=1`, headers: auth })).statusCode).toBe(204);
    const afterDel = ((await app.inject({ method: "GET", url: `/v1/playbook/collections/${b.id}`, headers: auth })).json() as CollectionResponse).collection;
    expect(afterDel.playCount).toBe(0);
    expect(afterDel.updatedAt).not.toBe("2026-01-02T00:00:00.000Z");
  });

  it("returns 404 for empty or nonempty reorder of a missing collection, and handles existing empty collections and concurrent membership changes (audit #65)", async () => {
    expect((await put("/v1/playbook/collections/pbk_missing/order", { playIds: [] })).statusCode).toBe(404);
    expect((await put("/v1/playbook/collections/pbk_missing/order", { playIds: ["play_fake"] })).statusCode).toBe(404);

    const empty = await collection("Empty");
    const emptyRes = await put(`/v1/playbook/collections/${empty.id}/order`, { playIds: [] });
    expect(emptyRes.statusCode).toBe(200);
    expect(emptyRes.json()).toEqual({ plays: [] });

    const col = await collection("Active");
    const p1 = (await post(`/v1/playbook/collections/${col.id}/plays`, { document: play("One") })).json() as StoredPlay;
    const p2 = (await post(`/v1/playbook/collections/${col.id}/plays`, { document: play("Two") })).json() as StoredPlay;
    // Validation for duplicates, omissions, foreign IDs.
    expect((await put(`/v1/playbook/collections/${col.id}/order`, { playIds: [p1.id, p1.id] })).statusCode).toBe(400);
    expect((await put(`/v1/playbook/collections/${col.id}/order`, { playIds: [p1.id] })).statusCode).toBe(400);
    expect((await put(`/v1/playbook/collections/${col.id}/order`, { playIds: [p1.id, "play_foreign"] })).statusCode).toBe(400);

    // Concurrent reorder and create: either reorder runs first (200 with [p2, p1]) or create runs first (reorder gets 400 invalid_order); never inconsistent.
    const [reorderRes, createRes] = await Promise.all([
      put(`/v1/playbook/collections/${col.id}/order`, { playIds: [p2.id, p1.id] }),
      post(`/v1/playbook/collections/${col.id}/plays`, { document: play("Three") }),
    ]);
    expect(createRes.statusCode).toBe(201);
    expect([200, 400]).toContain(reorderRes.statusCode);
    if (reorderRes.statusCode === 200) {
      expect((reorderRes.json() as { plays: StoredPlay[] }).plays.map((x) => x.id)).toEqual([p2.id, p1.id]);
    }
  });
});

