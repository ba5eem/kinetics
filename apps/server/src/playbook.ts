import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { coach, orgOf, viewer } from "./auth/access";
import { audit } from "./auth/repo";
import { tx } from "./db";
import {
  PLAYBOOK_LIMITS,
  normalizePlay,
  repairNoteIds,
  validatePlay,
  type CollectionResponse,
  type PlayCollection,
  type PlayDoc,
  type PlaySummary,
  type PlaySummaryPage,
  type StoredPlay,
} from "@kinetics/playbook";

/**
 * Digital playbook (P06-M03): collections of plays, owned by an organization (P07-M01).
 * Coaches change them; viewers read them. Every play document
 * is checked by `validatePlay` and stored rounded to the centimetre. A change to a play
 * names the version it replaces; a stale version is refused with 409, so two editors
 * never overwrite each other without knowing.
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const newCollectionId = () => `pbk_${randomBytes(9).toString("base64url")}`;
export const newPlayId = () => `play_${randomBytes(9).toString("base64url")}`;

const L = PLAYBOOK_LIMITS;
/** Advisory-lock class for "collections of one organization" (audit #59); the second key is the org id's hash. */
const COLLECTIONS_LOCK = 7310425;
const collectionSchema = z
  .object({ name: z.string().trim().min(1).max(L.collectionNameChars), description: z.string().max(L.descriptionChars).default("") })
  .strict();
const createPlaySchema = z.object({ document: z.unknown() }).strict();
const updatePlaySchema = z.object({ document: z.unknown(), version: z.number().int().min(1) }).strict();
const orderSchema = z.object({ playIds: z.array(z.string().regex(ID_RE)).max(L.playsPerCollection) }).strict();
const moveSchema = z.object({ collectionId: z.string().regex(ID_RE) }).strict();
/** The play list for choosing a play (audit #81): a search, a cursor, a page size. */
const summarySchema = z
  .object({
    q: z.string().trim().max(L.collectionNameChars).optional(),
    after: z.string().max(400).optional(),
    limit: z.coerce.number().int().min(1).max(L.summaryPageMax).default(L.summaryPage),
  })
  .strict();
/**
 * The position after which a page starts: the collection's last change (Postgres text, full microsecond precision),
 * collection id, play position, play id.
 */
type SummaryCursor = [string, string, number, string];
const encodeCursor = (c: SummaryCursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(s: string): SummaryCursor | null {
  try {
    const v = JSON.parse(Buffer.from(s, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(v) && v.length === 4 && typeof v[0] === "string" && typeof v[1] === "string" && Number.isSafeInteger(v[2]) && typeof v[3] === "string") return v as SummaryCursor;
  } catch {
    /* not a cursor */
  }
  return null;
}
/** A LIKE pattern that matches `text` literally anywhere. */
const containing = (text: string) => `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
/** The state the coach confirmed deleting (query string). */
const deletePlaySchema = z.object({ collectionId: z.string().regex(ID_RE), version: z.coerce.number().int().min(1) }).strict();

interface Ctx {
  pool: Pool;
  parse: <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply) => z.output<S> | undefined;
}

interface CollectionRow {
  id: string;
  name: string;
  description: string;
  play_count: string;
  created_at: Date;
  updated_at: Date;
}
interface PlayRow {
  id: string;
  collection_id: string;
  position: number;
  version: number;
  document: PlayDoc;
  created_at: Date;
  updated_at: Date;
}

const toCollection = (r: CollectionRow): PlayCollection => ({
  id: r.id,
  name: r.name,
  description: r.description,
  playCount: Number(r.play_count),
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});
const toPlay = (r: PlayRow): StoredPlay => ({
  id: r.id,
  collectionId: r.collection_id,
  position: r.position,
  version: r.version,
  // Plays saved before note ids had to be unique are repaired on read (text and positions kept).
  document: repairNoteIds(r.document),
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

const COLLECTION_SELECT = `SELECT c.*, (SELECT count(*) FROM play p WHERE p.collection_id = c.id) AS play_count FROM play_collection c`;

async function getCollection(db: Pool | PoolClient, id: string): Promise<PlayCollection | null> {
  const r = await db.query<CollectionRow>(`${COLLECTION_SELECT} WHERE c.id = $1`, [id]);
  return r.rows[0] ? toCollection(r.rows[0]) : null;
}

export function registerPlaybookRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, parse } = ctx;
  const collection = (access: "viewer" | "coach") => ({ config: { access, owner: { kind: "collection" as const, param: "id", error: "collection_not_found" } } });
  const play = (access: "viewer" | "coach") => ({ config: { access, owner: { kind: "play" as const, param: "id", error: "play_not_found" } } });
  const idParam = (req: FastifyRequest, reply: FastifyReply): string | undefined => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(id)) {
      void reply.code(400).send({ error: "invalid_id" });
      return undefined;
    }
    return id;
  };
  /** The document, validated and normalized; undefined after sending a 400. */
  const playDoc = (doc: unknown, reply: FastifyReply): PlayDoc | undefined => {
    const problems = validatePlay(doc);
    if (problems.length) {
      void reply.code(400).send({ error: "invalid_play", problems });
      return undefined;
    }
    return normalizePlay(doc as PlayDoc);
  };

  app.get("/v1/playbook", viewer, async (req) => {
    const r = await pool.query<CollectionRow>(`${COLLECTION_SELECT} WHERE c.org_id = $1 ORDER BY c.updated_at DESC, c.id`, [orgOf(req)]);
    return { collections: r.rows.map(toCollection) };
  });

  // Audit #81: every play of the organization, without drawings, a page at a time: collections most recently changed
  // first (as GET /v1/playbook lists them), then the play order; optionally searched by play or collection name. A page
  // that follows a change to a collection may repeat or skip its plays (screens key plays by id and offer a search).
  // Screens that choose a play use this, then read the chosen play with GET /v1/playbook/plays/:id.
  app.get("/v1/playbook/plays", viewer, async (req, reply) => {
    const q = parse(summarySchema, req.query, reply);
    if (!q) return;
    const cursor = q.after ? decodeCursor(q.after) : null;
    if (q.after && !cursor) return reply.code(400).send({ error: "invalid_cursor" });
    const params: unknown[] = [orgOf(req)];
    let where = "c.org_id = $1";
    if (q.q) {
      params.push(containing(q.q));
      where += ` AND (p.document->>'name' ILIKE $${params.length} OR c.name ILIKE $${params.length})`;
    }
    if (cursor) {
      params.push(...cursor);
      const n = params.length;
      where += ` AND (c.updated_at < $${n - 3}::timestamptz OR (c.updated_at = $${n - 3}::timestamptz AND (c.id, p.position, p.id) > ($${n - 2}, $${n - 1}::int, $${n})))`;
    }
    params.push(q.limit + 1);
    const r = await pool.query<{ id: string; collection_id: string; collection_name: string; collection_changed: string; name: string | null; players: number | null; version: number; position: number; updated_at: Date }>(
      `SELECT p.id, p.collection_id, c.name AS collection_name, c.updated_at::text AS collection_changed, p.document->>'name' AS name,
              CASE WHEN jsonb_typeof(p.document->'players') = 'array' THEN jsonb_array_length(p.document->'players') END AS players,
              p.version, p.position, p.updated_at
       FROM play p JOIN play_collection c ON c.id = p.collection_id
       WHERE ${where}
       ORDER BY c.updated_at DESC, c.id, p.position, p.id
       LIMIT $${params.length}`,
      params,
    );
    const rows = r.rows.slice(0, q.limit);
    const last = rows.at(-1);
    const page: PlaySummaryPage = {
      plays: rows.map((x): PlaySummary => ({
        id: x.id,
        collectionId: x.collection_id,
        collectionName: x.collection_name,
        name: x.name ?? "",
        players: x.players ?? 0,
        version: x.version,
        updatedAt: x.updated_at.toISOString(),
      })),
      next: r.rows.length > q.limit && last ? encodeCursor([last.collection_changed, last.collection_id, last.position, last.id]) : null,
    };
    return page;
  });

  app.post("/v1/playbook/collections", coach, async (req, reply) => {
    const body = parse(collectionSchema, req.body, reply);
    if (!body) return;
    const id = newCollectionId();
    // The count and the insert are serialized per organization (audit #59), so two creates at 199 cannot both pass.
    const made = await tx(pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [COLLECTIONS_LOCK, orgOf(req)]);
      const n = await c.query<{ n: string }>("SELECT count(*) AS n FROM play_collection WHERE org_id = $1", [orgOf(req)]);
      if (Number(n.rows[0]!.n) >= L.collections) return false;
      await c.query("INSERT INTO play_collection (id, name, description, org_id) VALUES ($1, $2, $3, $4)", [id, body.name, body.description, orgOf(req)]);
      return true;
    });
    if (!made) return reply.code(409).send({ error: "too_many_collections", limit: L.collections, message: `A playbook holds at most ${L.collections} collections: delete or merge one, then try again.` });
    return reply.code(201).send(await getCollection(pool, id));
  });

  app.get("/v1/playbook/collections/:id", collection("viewer"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const collection = await getCollection(pool, id);
    if (!collection) return reply.code(404).send({ error: "collection_not_found" });
    const plays = await pool.query<PlayRow>("SELECT * FROM play WHERE collection_id = $1 ORDER BY position, id", [id]);
    const res: CollectionResponse = { collection, plays: plays.rows.map(toPlay) };
    return res;
  });

  app.put("/v1/playbook/collections/:id", collection("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(collectionSchema, req.body, reply);
    if (!body) return;
    const r = await pool.query("UPDATE play_collection SET name = $2, description = $3, updated_at = now() WHERE id = $1", [id, body.name, body.description]);
    if (!r.rowCount) return reply.code(404).send({ error: "collection_not_found" });
    return getCollection(pool, id);
  });

  app.delete("/v1/playbook/collections/:id", collection("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const done = await tx(pool, async (c) => {
      const r = await c.query<{ name: string }>("DELETE FROM play_collection WHERE id = $1 RETURNING name", [id]);
      if (!r.rows[0]) return false;
      await audit(c, { orgId: orgOf(req), actor: req.principal, action: "playbook.collection_delete", outcome: "ok", targetType: "collection", targetId: id, detail: { name: r.rows[0].name } });
      return true;
    });
    if (!done) return reply.code(404).send({ error: "collection_not_found" });
    return reply.code(204).send();
  });

  app.put("/v1/playbook/collections/:id/order", collection("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(orderSchema, req.body, reply);
    if (!body) return;
    const out = await tx(pool, async (c) => {
      const col = await c.query("SELECT id FROM play_collection WHERE id = $1 FOR UPDATE", [id]);
      if (!col.rowCount) return "not_found" as const;
      const have = await c.query<{ id: string }>("SELECT id FROM play WHERE collection_id = $1 FOR UPDATE", [id]);
      const ids = new Set(have.rows.map((r) => r.id));
      if (body.playIds.length !== ids.size || new Set(body.playIds).size !== ids.size || !body.playIds.every((p) => ids.has(p))) {
        return "invalid" as const;
      }
      if (body.playIds.length) {
        await c.query(
          `UPDATE play AS p
           SET position = v.pos
           FROM (SELECT pid, (ord - 1)::int AS pos FROM unnest($2::text[]) WITH ORDINALITY AS u(pid, ord)) AS v
           WHERE p.id = v.pid AND p.collection_id = $1`,
          [id, body.playIds],
        );
      }
      await c.query("UPDATE play_collection SET updated_at = now() WHERE id = $1", [id]);
      const plays = await c.query<PlayRow>("SELECT * FROM play WHERE collection_id = $1 ORDER BY position, id", [id]);
      return plays.rows.map(toPlay);
    });
    if (out === "not_found") return reply.code(404).send({ error: "collection_not_found" });
    if (out === "invalid") return reply.code(400).send({ error: "invalid_order", message: "playIds must list every play of the collection once." });
    return { plays: out };
  });

  app.post("/v1/playbook/collections/:id/plays", collection("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(createPlaySchema, req.body, reply);
    if (!body) return;
    const doc = playDoc(body.document, reply);
    if (!doc) return;
    const out = await tx(pool, async (c) => {
      const col = await c.query("SELECT id FROM play_collection WHERE id = $1 FOR UPDATE", [id]);
      if (!col.rowCount) return "not_found" as const;
      const n = await c.query<{ n: string; next: number | null }>("SELECT count(*) AS n, max(position) + 1 AS next FROM play WHERE collection_id = $1", [id]);
      if (Number(n.rows[0]!.n) >= L.playsPerCollection) return "full" as const;
      const r = await c.query<PlayRow>("INSERT INTO play (id, collection_id, position, document) VALUES ($1, $2, $3, $4) RETURNING *", [
        newPlayId(),
        id,
        n.rows[0]!.next ?? 0,
        doc,
      ]);
      await c.query("UPDATE play_collection SET updated_at = now() WHERE id = $1", [id]);
      return toPlay(r.rows[0]!);
    });
    if (out === "not_found") return reply.code(404).send({ error: "collection_not_found" });
    if (out === "full") return reply.code(409).send({ error: "collection_full", limit: L.playsPerCollection, message: `A collection holds at most ${L.playsPerCollection} plays: move or delete one first.` });
    return reply.code(201).send(out);
  });

  app.get("/v1/playbook/plays/:id", play("viewer"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const r = await pool.query<PlayRow>("SELECT * FROM play WHERE id = $1", [id]);
    if (!r.rows[0]) return reply.code(404).send({ error: "play_not_found" });
    return toPlay(r.rows[0]);
  });

  app.put("/v1/playbook/plays/:id", play("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(updatePlaySchema, req.body, reply);
    if (!body) return;
    const doc = playDoc(body.document, reply);
    if (!doc) return;
    const r = await pool.query<PlayRow>(
      "UPDATE play SET document = $2, version = version + 1, updated_at = now() WHERE id = $1 AND version = $3 RETURNING *",
      [id, doc, body.version],
    );
    if (r.rows[0]) {
      await pool.query("UPDATE play_collection SET updated_at = now() WHERE id = $1", [r.rows[0].collection_id]);
      return toPlay(r.rows[0]);
    }
    const cur = await pool.query<PlayRow>("SELECT * FROM play WHERE id = $1", [id]);
    if (!cur.rows[0]) return reply.code(404).send({ error: "play_not_found" });
    return reply.code(409).send({ error: "version_conflict", current: toPlay(cur.rows[0]) });
  });

  app.post("/v1/playbook/plays/:id/move", play("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(moveSchema, req.body, reply);
    if (!body) return;
    const out = await tx(pool, async (c) => {
      // The play first, then its destination: the same order as every other change, so no deadlock.
      const cur = await c.query<PlayRow>("SELECT * FROM play WHERE id = $1 FOR UPDATE", [id]);
      if (!cur.rows[0]) return "play_not_found" as const;
      // Only into a collection of the same organization.
      const col = await c.query("SELECT id FROM play_collection WHERE id = $1 AND org_id = $2 FOR UPDATE", [body.collectionId, orgOf(req)]);
      if (!col.rowCount) return "collection_not_found" as const;
      // Into the collection it is already in: nothing changes (it keeps its place).
      if (cur.rows[0].collection_id === body.collectionId) return toPlay(cur.rows[0]);
      // The destination's capacity, checked under its lock (audit #59): a full collection is refused and neither
      // collection changes.
      const n = await c.query<{ n: string; next: number | null }>("SELECT count(*) AS n, max(position) + 1 AS next FROM play WHERE collection_id = $1", [body.collectionId]);
      if (Number(n.rows[0]!.n) >= L.playsPerCollection) return "full" as const;
      const r = await c.query<PlayRow>("UPDATE play SET collection_id = $2, position = $3, updated_at = now() WHERE id = $1 RETURNING *", [
        id,
        body.collectionId,
        n.rows[0]!.next ?? 0,
      ]);
      await c.query("UPDATE play_collection SET updated_at = now() WHERE id = ANY($1::text[])", [[cur.rows[0].collection_id, body.collectionId]]);
      return toPlay(r.rows[0]!);
    });
    if (out === "full") return reply.code(409).send({ error: "collection_full", limit: L.playsPerCollection, message: `That collection already holds ${L.playsPerCollection} plays: move or delete one there first.` });
    if (typeof out === "string") return reply.code(404).send({ error: out });
    return out;
  });

  //   Deletes the play the coach confirmed: in that collection, at that version (audit #51). A play moved
  //   or changed since is kept, and the reply names what changed so the page can ask again.
  app.delete("/v1/playbook/plays/:id", play("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const q = parse(deletePlaySchema, req.query, reply);
    if (!q) return;
    const out = await tx(pool, async (c) => {
      const r = await c.query<{ document: PlayDoc }>("DELETE FROM play WHERE id = $1 AND collection_id = $2 AND version = $3 RETURNING document", [id, q.collectionId, q.version]);
      if (r.rows[0]) {
        await c.query("UPDATE play_collection SET updated_at = now() WHERE id = $1", [q.collectionId]);
        await audit(c, { orgId: orgOf(req), actor: req.principal, action: "playbook.play_delete", outcome: "ok", targetType: "play", targetId: id, detail: { name: r.rows[0].document.name } });
        return "deleted" as const;
      }
      const cur = await c.query<PlayRow>("SELECT * FROM play WHERE id = $1", [id]);
      return cur.rows[0] ? toPlay(cur.rows[0]) : ("not_found" as const);
    });
    if (out === "deleted") return reply.code(204).send();
    if (out === "not_found") return reply.code(404).send({ error: "play_not_found" });
    const changed = [...(out.collectionId !== q.collectionId ? ["collection"] : []), ...(out.version !== q.version ? ["version"] : [])];
    return reply.code(409).send({ error: "play_changed", changed, current: out });
  });
}
