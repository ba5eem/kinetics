import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  EXECUTION_PARAMS,
  EXECUTION_VERSION,
  PLAY_REP_LIMITS,
  buildTrack,
  compareExecution,
  comparisonWindow,
  devicesAt,
  findSnaps,
  fitPlacement,
  sideOfTeam,
  snapStarters,
  suggestAssignments,
  windowsOf,
  type Assignment,
  type AttackDir,
  type PlayRep,
  type PlayRepListResponse,
  type PlayRepResponse,
  type RepAthlete,
  type SuggestResponse,
  type Track,
} from "@kinetics/metrics";
import { normalizePlay, playTiming, type PlayDoc } from "@kinetics/playbook";
import type { SessionDevice } from "@kinetics/telemetry";
import { sessionOnDataTimeline, type SimClocks } from "./athletes";
import { sendJson } from "./replay";
import * as repo from "./repo";
import { orgOf, ownedSession } from "./auth/access";
import { audit } from "./auth/repo";
import { tx } from "./db";

/** A playbook play, only if it belongs to the caller's organization. */
const PLAY_IN_ORG = "SELECT p.id, p.version, p.document FROM play p JOIN play_collection c ON c.id = p.collection_id WHERE p.id = $1 AND c.org_id = $2";

/*
 * P06-M04: planned versus executed plays (docs/execution.md, telemetry schema §6i).
 *
 * A rep stores the coach's alignment of a drawn play with a session: the snap time, the ball
 * spot and direction (or "fitted": from the players' alignment), and who wore which device.
 * The comparison is computed on every read from stored telemetry, as the other analyses are.
 * Suggestions (snaps, assignments, spot) are only suggestions: nothing is stored until the
 * coach saves a rep.
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A confirmed fit still holds when the refitted spot is within this, m (and the direction is the same). */
const FIT_MATCH_M = 0.01;
export const newRepId = () => `rep_${randomBytes(9).toString("base64url")}`;

/** Advisory-lock class for "reps of one session" (audit #83); the second key is the session id's hash. */
const REP_LOCK = 7310424;

interface Ctx {
  pool: Pool;
  now: () => Date;
  /** Simulation Lab clocks: an active run's windows end at its simulated now (audit #271). */
  sim?: SimClocks | null;
  /** Most samples one read may hold (default MAX_METRICS_ROWS); tests use a small cap (audit #82). */
  maxRows?: number;
  parse: <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply) => z.output<S> | undefined;
}

const id = z.string().regex(ID_RE);
const iso = z.string().refine((s) => Number.isFinite(Date.parse(s)), { message: "an ISO 8601 time" });
const coord = z.number().finite().min(-200).max(300);
const assignments = z
  .array(z.object({ playerId: z.string().regex(/^[A-Za-z0-9_-]{1,24}$/), deviceId: id }).strict())
  .max(22)
  .refine((a) => new Set(a.map((x) => x.playerId)).size === a.length, { message: "a drawn player has two devices" })
  .refine((a) => new Set(a.map((x) => x.deviceId)).size === a.length, { message: "a device is assigned twice" });
const placement = {
  label: z.string().trim().min(1).max(PLAY_REP_LIMITS.labelChars).nullable().default(null),
  snapAt: iso,
  /** null: fit the spot (and, when `dir` is null too, the direction) from the players' alignment. */
  spot: z.object({ x: coord, y: coord }).strict().nullable(),
  dir: z.union([z.literal(1), z.literal(-1)]).nullable(),
  assignments,
  /**
   * With a fitted spot: the fit the coach was shown and confirmed. When the fit from the stored
   * positions differs (by more than 1 cm, or in direction), nothing is saved: 409 `fit_changed` with the
   * revised fit, for the coach to confirm (#71).
   */
  expectFit: z.object({ spot: z.object({ x: coord, y: coord }).strict(), dir: z.union([z.literal(1), z.literal(-1)]) }).strict().optional(),
};
/** `playVersion`: the version of the play the assignments were made against (a suggestion's `playVersion`; audit #72). */
const createSchema = z.object({ playId: id, playVersion: z.number().int().min(1), ...placement }).strict();
/** The rep version the coach confirmed deleting (query string; audit #73). */
const deleteSchema = z.object({ version: z.coerce.number().int().min(1) }).strict();
const updateSchema = z.object({ ...placement, version: z.number().int().min(1) }).strict();
/** Either a range to search for snaps in, or `at`: the coach's own snap time. */
const suggestSchema = z
  .object({ playId: id, from: iso.optional(), to: iso.optional(), at: iso.optional() })
  .strict()
  .refine((b) => (b.at !== undefined) !== (b.from !== undefined && b.to !== undefined) && (b.from === undefined) === (b.to === undefined), {
    message: "give from and to, or at",
  });

interface RepRow {
  id: string;
  session_id: string;
  play_id: string | null;
  play_version: number;
  document: PlayDoc;
  label: string | null;
  snap_at: Date;
  spot_x_m: number;
  spot_y_m: number;
  attack_dir: number;
  spot_source: "fitted" | "coach";
  assignments: Assignment[];
  version: number;
  created_at: Date;
  updated_at: Date;
  current_version: number | null;
}

const REP_SELECT = `SELECT r.*, p.version AS current_version FROM play_rep r LEFT JOIN play p ON p.id = r.play_id`;

const toRep = (r: RepRow): PlayRep => ({
  id: r.id,
  sessionId: r.session_id,
  playId: r.play_id,
  playVersion: r.play_version,
  document: r.document,
  label: r.label,
  snapAt: r.snap_at.toISOString(),
  spot: { x: r.spot_x_m, y: r.spot_y_m },
  dir: r.attack_dir === -1 ? -1 : 1,
  spotSource: r.spot_source,
  assignments: r.assignments,
  version: r.version,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  playChanged: r.current_version !== null && r.current_version !== r.play_version,
});

const athleteOf = (d: SessionDevice): RepAthlete => ({
  deviceId: d.deviceId,
  athleteLabel: d.athleteLabel,
  marker: d.marker,
  team: d.team,
  playingPosition: d.playingPosition,
  synthetic: d.synthetic,
});

/** A device's track, with the side its registered team states ("Offense" / "Defense"; otherwise unknown). */
const trackOf = (deviceId: string, samples: Parameters<typeof buildTrack>[1], team: string | null | undefined) =>
  buildTrack(deviceId, samples, EXECUTION_PARAMS, sideOfTeam(team));

/**
 * Tracks of the given devices around a plan, from stored samples. `truncated` when the read reached its sample
 * limit: the tracks are then incomplete, and nothing definitive may be computed from them (audit #82).
 */
async function tracksAround(pool: Pool, sessionId: string, doc: PlayDoc, snapMs: number, deviceIds: string[], maxRows?: number): Promise<{ tracks: Track[]; truncated: boolean }> {
  const w = comparisonWindow(playTiming(doc));
  const [{ byDevice, truncated }, devices] = await Promise.all([
    repo.samplesBetween(pool, sessionId, new Date(snapMs + (w.fromS - 3) * 1000), new Date(snapMs + (w.toS + 2) * 1000), maxRows),
    repo.listDevices(pool, sessionId),
  ]);
  const team = new Map(devices.map((d) => [d.deviceId, d.team]));
  return { tracks: deviceIds.map((d) => trackOf(d, byDevice.get(d) ?? [], team.get(d))), truncated };
}

/** The answer when the telemetry around a rep is more than one read may hold (audit #82). */
const TELEMETRY_LIMIT = {
  error: "telemetry_limit",
  message: "There is more telemetry around this snap than one read may hold, so it cannot be fitted or compared completely. Nothing incomplete is shown.",
};

export function registerExecutionRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, parse } = ctx;

  const timelineOf = async (req: FastifyRequest, reply: FastifyReply) => {
    const sid = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(sid)) {
      void reply.code(400).send({ error: "invalid_session_id" });
      return null;
    }
    const stored = await repo.getSession(pool, sid);
    if (!stored) {
      void reply.code(404).send({ error: "session_not_found" });
      return null;
    }
    return sessionOnDataTimeline(pool, stored, ctx.sim);
  };
  const sessionOf = async (req: FastifyRequest, reply: FastifyReply) => (await timelineOf(req, reply))?.session ?? null;
  const repIdOf = (req: FastifyRequest, reply: FastifyReply) => {
    const rid = (req.params as { rep?: string }).rep ?? "";
    if (!ID_RE.test(rid)) {
      void reply.code(400).send({ error: "invalid_rep_id" });
      return null;
    }
    return rid;
  };
  const getRep = async (sessionId: string, repId: string) => {
    const r = await pool.query<RepRow>(`${REP_SELECT} WHERE r.id = $1 AND r.session_id = $2`, [repId, sessionId]);
    return r.rows[0] ? toRep(r.rows[0]) : null;
  };

  /**
   * Checks a placement against the play and the session; fits the spot when it is not given.
   * Sends a 400 and returns null when it cannot be used.
   */
  const resolvePlacement = async (
    sessionId: string,
    doc: PlayDoc,
    body: {
      snapAt: string;
      spot: { x: number; y: number } | null;
      dir: AttackDir | null;
      assignments: Assignment[];
      expectFit?: { spot: { x: number; y: number }; dir: AttackDir };
    },
    reply: FastifyReply,
  ) => {
    const devices = new Map((await repo.listDevices(pool, sessionId)).map((d) => [d.deviceId, d]));
    const players = new Map(doc.players.map((p) => [p.id, p]));
    const problems: string[] = [];
    for (const a of body.assignments) {
      const pl = players.get(a.playerId);
      const dev = devices.get(a.deviceId);
      if (!pl) problems.push(`the play has no player ${a.playerId}`);
      if (!dev) problems.push(`the session has no device ${a.deviceId}`);
      // A device registered to Offense never plays a drawn defender, and the other way round (#70).
      const side = sideOfTeam(dev?.team);
      if (pl && dev && side !== null && side !== pl.side) problems.push(`device ${a.deviceId} is registered to ${dev.team}, but ${pl.label} is on ${pl.side}`);
    }
    if (body.spot !== null && body.dir === null) problems.push("give the direction with the spot (or neither, to fit both)");
    if (body.spot !== null && body.expectFit) problems.push("expectFit applies only to a fitted spot");
    if (problems.length) {
      void reply.code(400).send({ error: "invalid_rep", problems });
      return null;
    }
    const snapMs = Date.parse(body.snapAt);
    if (body.spot && body.dir) return { snapMs, spot: body.spot, dir: body.dir, spotSource: "coach" as const };
    const { tracks, truncated } = await tracksAround(pool, sessionId, doc, snapMs, body.assignments.map((a) => a.deviceId), ctx.maxRows);
    if (truncated) {
      void reply.code(422).send(TELEMETRY_LIMIT);
      return null;
    }
    // The same fit the suggestion showed (#71); the direction is the coach's when given (#76).
    const fit = fitPlacement(doc, tracks, body.assignments, snapMs, EXECUTION_PARAMS, body.dir === null ? {} : { dir: body.dir });
    if (!fit) {
      void reply.code(400).send({ error: "cannot_fit", problems: ["No assigned athlete has a stored position at the snap: place the ball by hand, or assign athletes."] });
      return null;
    }
    const e = body.expectFit;
    if (e && (e.dir !== fit.dir || Math.abs(e.spot.x - fit.spot.x) > FIT_MATCH_M || Math.abs(e.spot.y - fit.spot.y) > FIT_MATCH_M)) {
      void reply.code(409).send({ error: "fit_changed", fit });
      return null;
    }
    return { snapMs, spot: fit.spot, dir: fit.dir, spotSource: "fitted" as const };
  };

  app.get("/v1/sessions/:id/plays", ownedSession("viewer"), async (req, reply) => {
    const tl = await timelineOf(req, reply);
    if (!tl) return;
    const session = tl.session;
    const r = await pool.query<RepRow>(`${REP_SELECT} WHERE r.session_id = $1 ORDER BY r.snap_at, r.id`, [session.id]);
    const windows = windowsOf(session, await repo.listEvents(pool, session.id), tl.nowMs(ctx.now().getTime())).map((w) => ({ ...w, kind: w.kind as "session" | "drill" }));
    const res: PlayRepListResponse = { sessionId: session.id, sessionName: session.name, synthetic: session.synthetic, windows, reps: r.rows.map(toRep) };
    return sendJson(req, reply, res);
  });

  app.post("/v1/sessions/:id/plays/suggest", ownedSession("coach"), async (req, reply) => {
    const session = await sessionOf(req, reply);
    if (!session) return;
    const body = parse(suggestSchema, req.body, reply);
    if (!body) return;
    const at = body.at !== undefined ? Date.parse(body.at) : null;
    const from = at ?? Date.parse(body.from!);
    const to = at ?? Date.parse(body.to!);
    if (at === null && (!(to > from) || to - from > PLAY_REP_LIMITS.suggestRangeS * 1000)) {
      return reply.code(400).send({ error: "invalid_range", problems: [`The range must be longer than 0 and at most ${PLAY_REP_LIMITS.suggestRangeS / 60} minutes.`] });
    }
    const play = await pool.query<{ id: string; version: number; document: PlayDoc }>(PLAY_IN_ORG, [body.playId, orgOf(req)]);
    const row = play.rows[0];
    if (!row) return reply.code(404).send({ error: "play_not_found" });
    const doc = row.document;
    const w = comparisonWindow(playTiming(doc));
    const devices = await repo.listDevices(pool, session.id);
    const { byDevice, truncated, completeBefore } = await repo.samplesBetween(pool, session.id, new Date(from + (w.fromS - 3) * 1000), new Date(to + (w.toS + 2) * 1000), ctx.maxRows);
    const tracks = devices.map((d) => trackOf(d.deviceId, byDevice.get(d.deviceId) ?? [], d.team));
    const minStarted = snapStarters(doc);
    // Audit #82: a snap is decided only when every sample its suggestion uses was read; the listed snaps are capped.
    // `searched` is how far the range was really searched, so the rest can be asked for.
    let searched = to;
    if (truncated && completeBefore) searched = Math.min(searched, completeBefore.getTime() - (w.toS + 2) * 1000);
    let snaps: { t: number; started: number | null; of: number | null }[] = [];
    if (at !== null) {
      if (!truncated) snaps = [{ t: at, started: null, of: null }];
    } else {
      const found = findSnaps(tracks, from, to, { minStarted }).filter((s) => s.t < searched);
      snaps = found.slice(0, PLAY_REP_LIMITS.snaps);
      // Snaps are at least snapMinGapS apart: none lies between the last listed one and this.
      if (found.length > PLAY_REP_LIMITS.snaps) searched = snaps[snaps.length - 1]!.t + EXECUTION_PARAMS.snapMinGapS * 1000;
    }
    const moreSnaps = at !== null ? truncated : searched < to;
    const continueFrom = at === null && moreSnaps && searched > from ? new Date(searched).toISOString() : null;
    const res: SuggestResponse = {
      version: EXECUTION_VERSION,
      playId: row.id,
      playVersion: row.version,
      from: at === null ? new Date(from).toISOString() : null,
      to: at === null ? new Date(to).toISOString() : null,
      minStarted,
      snaps: snaps.map((s) => ({
        snapAt: new Date(s.t).toISOString(),
        started: s.started,
        of: s.of,
        suggestion: suggestAssignments(doc, tracks, s.t),
        devicesAtSnap: devicesAt(tracks, s.t),
      })),
      athletes: devices.map(athleteOf),
      truncated,
      moreSnaps,
      searchedTo: at === null ? new Date(Math.min(searched, to)).toISOString() : null,
      continueFrom,
    };
    return sendJson(req, reply, res);
  });

  app.post("/v1/sessions/:id/plays", ownedSession("coach"), async (req, reply) => {
    const session = await sessionOf(req, reply);
    if (!session) return;
    const body = parse(createSchema, req.body, reply);
    if (!body) return;
    const play = await pool.query<{ id: string; version: number; document: PlayDoc }>(PLAY_IN_ORG, [body.playId, orgOf(req)]);
    const row = play.rows[0];
    if (!row) return reply.code(404).send({ error: "play_not_found" });
    // The snapshot stored is the version read here; the assignments must have been made against it.
    if (row.version !== body.playVersion) return reply.code(409).send({ error: "play_changed", playVersion: row.version });
    const countReps = async (db: Pick<Pool, "query">) =>
      Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM play_rep WHERE session_id = $1", [session.id])).rows[0]!.n);
    // A quick refusal before the placement work; the binding check is below, under the session's lock.
    if ((await countReps(pool)) >= PLAY_REP_LIMITS.repsPerSession) return reply.code(409).send({ error: "too_many_reps" });
    const doc = normalizePlay(row.document);
    const p = await resolvePlacement(session.id, doc, body, reply);
    if (!p) return;
    const repId = newRepId();
    // The count and the insert are serialized per session (audit #83): a transaction-scoped advisory lock on the
    // session, so two creates at 499 cannot both pass. Other sessions are not held up (a different key).
    const created = await tx(pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [REP_LOCK, session.id]);
      if ((await countReps(c)) >= PLAY_REP_LIMITS.repsPerSession) return false;
      await c.query(
        `INSERT INTO play_rep (id, session_id, play_id, play_version, document, label, snap_at, spot_x_m, spot_y_m, attack_dir, spot_source, assignments)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [repId, session.id, row.id, row.version, JSON.stringify(doc), body.label, new Date(p.snapMs), p.spot.x, p.spot.y, p.dir, p.spotSource, JSON.stringify(body.assignments)],
      );
      return true;
    });
    if (!created) return reply.code(409).send({ error: "too_many_reps" });
    return reply.code(201).send(await getRep(session.id, repId));
  });

  app.get("/v1/sessions/:id/plays/:rep", ownedSession("viewer"), async (req, reply) => {
    const session = await sessionOf(req, reply);
    if (!session) return;
    const repId = repIdOf(req, reply);
    if (!repId) return;
    const rep = await getRep(session.id, repId);
    if (!rep) return reply.code(404).send({ error: "rep_not_found" });
    const snapMs = Date.parse(rep.snapAt);
    const devices = await repo.listDevices(pool, session.id);
    const { tracks, truncated } = await tracksAround(pool, session.id, rep.document, snapMs, rep.assignments.map((a) => a.deviceId), ctx.maxRows);
    if (truncated) return reply.code(422).send({ ...TELEMETRY_LIMIT, rep });
    const fit = fitPlacement(rep.document, tracks, rep.assignments, snapMs);
    const comparison = compareExecution(rep.document, tracks, { ...rep, snapMs }, { spotUncertaintyM: rep.spotSource === "fitted" ? (fit?.uncertaintyM ?? null) : null });
    const res: PlayRepResponse = {
      version: EXECUTION_VERSION,
      sessionId: session.id,
      sessionName: session.name,
      synthetic: session.synthetic,
      rep,
      athletes: devices.map(athleteOf),
      fit,
      comparison,
      params: EXECUTION_PARAMS,
    };
    return sendJson(req, reply, res);
  });

  app.put("/v1/sessions/:id/plays/:rep", ownedSession("coach"), async (req, reply) => {
    const session = await sessionOf(req, reply);
    if (!session) return;
    const repId = repIdOf(req, reply);
    if (!repId) return;
    const body = parse(updateSchema, req.body, reply);
    if (!body) return;
    const cur = await getRep(session.id, repId);
    if (!cur) return reply.code(404).send({ error: "rep_not_found" });
    if (cur.version !== body.version) return reply.code(409).send({ error: "version_conflict", current: cur });
    const p = await resolvePlacement(session.id, cur.document, body, reply);
    if (!p) return;
    const r = await pool.query(
      `UPDATE play_rep SET label = $3, snap_at = $4, spot_x_m = $5, spot_y_m = $6, attack_dir = $7, spot_source = $8, assignments = $9,
         version = version + 1, updated_at = now()
       WHERE id = $1 AND session_id = $2 AND version = $10`,
      [repId, session.id, body.label, new Date(p.snapMs), p.spot.x, p.spot.y, p.dir, p.spotSource, JSON.stringify(body.assignments), body.version],
    );
    if (r.rowCount === 0) return reply.code(409).send({ error: "version_conflict", current: await getRep(session.id, repId) });
    return getRep(session.id, repId);
  });

  app.delete("/v1/sessions/:id/plays/:rep", ownedSession("coach"), async (req, reply) => {
    const session = await sessionOf(req, reply);
    if (!session) return;
    const repId = repIdOf(req, reply);
    if (!repId) return;
    const q = parse(deleteSchema, req.query, reply);
    if (!q) return;
    // Only the version the coach confirmed: a newer alignment saved meanwhile is kept (audit #73).
    const out = await tx(pool, async (c) => {
      const r = await c.query("DELETE FROM play_rep WHERE id = $1 AND session_id = $2 AND version = $3", [repId, session.id, q.version]);
      if (r.rowCount === 0) return false;
      await audit(c, { orgId: orgOf(req), actor: req.principal, action: "play_rep.delete", outcome: "ok", targetType: "play_rep", targetId: repId, detail: { sessionId: session.id, version: q.version } });
      return true;
    });
    if (out) return reply.code(204).send();
    const cur = await getRep(session.id, repId);
    if (!cur) return reply.code(404).send({ error: "rep_not_found" });
    return reply.code(409).send({ error: "version_conflict", current: cur });
  });
}
