import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  ATTENDANCE_STATUSES,
  TEAM_LIMITS,
  addRosterSchema,
  attendanceSchema,
  createNoteSchema,
  createSubstitutionSchema,
  createTeamSchema,
  deleteRevisionQuerySchema,
  removeRosterQuerySchema,
  seasonSchema,
  syntheticFillSchema,
  updateRosterSchema,
  updateTeamSchema,
  type AttendanceStatus,
  type ExistingAthlete,
  type RegisterDevice,
  type RosterEntry,
  type Season,
  type SeasonDetail,
  type SeasonSession,
  type SessionEvent,
  type SessionNote,
  type SessionSheet,
  type SheetDrill,
  type Substitution,
  type Team,
} from "@kinetics/telemetry";
import { coach, admin, memberOf, orgOf, ownedSession, viewer } from "./auth/access";
import { audit, type Principal } from "./auth/repo";
import { tx } from "./db";
import * as repo from "./repo";
import { windowsOf } from "@kinetics/metrics";

/**
 * Teams, seasons, rosters, device assignments and session records (P07-M02, D-042, docs/teams.md).
 *
 * Everything belongs to one organization (the school or club). Viewers read; coaches change; only an
 * administrator deletes an athlete's record outright. Changes, and reads of rosters and session records
 * (which hold athletes' names), are audited without the names themselves.
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_CLOCK_AHEAD_MS = 5 * 60 * 1000;
const L = TEAM_LIMITS;

/**
 * Audit #120: capacity checks and the writes they guard run in one transaction holding this advisory lock for the
 * owning record (`team:<org>`, `season:<team>`, `roster:<season>`, `note:<session>`, `substitution:<session>`), so
 * two writers at the limit cannot both pass the count. Independent parents do not wait for each other.
 */
const CAPACITY_LOCK = 7310440;
const capacityLock = (db: Db, scope: "team" | "season" | "roster" | "note" | "substitution", parentId: string) =>
  db.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [CAPACITY_LOCK, `${scope}:${parentId}`]);

const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

interface Ctx {
  pool: Pool;
  now: () => Date;
  parse: <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply) => z.output<S> | undefined;
}

interface TeamRow { id: string; name: string; sport: string; level: string | null; synthetic: boolean; season_count: string; created_at: Date; updated_at: Date; revision: string }
interface SeasonRow { id: string; team_id: string; name: string; starts_on: string; ends_on: string | null; roster_count: string; session_count: string; revision: string }
interface RosterRow {
  athlete_id: string; school_ref: string; display_name: string; jersey: string | null; positions: string[]; device_id: string | null; status: "active" | "inactive"; synthetic: boolean;
  version: string; athlete_version: string; rosters: string;
}

const toTeam = (r: TeamRow): Team => ({
  id: r.id, name: r.name, sport: r.sport, level: r.level, synthetic: r.synthetic, seasonCount: Number(r.season_count),
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision,
});
const toSeason = (r: SeasonRow): Season => ({
  id: r.id, teamId: r.team_id, name: r.name, startsOn: r.starts_on, endsOn: r.ends_on, rosterCount: Number(r.roster_count), sessionCount: Number(r.session_count), revision: r.revision,
});
const toRoster = (r: RosterRow): RosterEntry => ({
  athleteId: r.athlete_id, schoolRef: r.school_ref, displayName: r.display_name, jersey: r.jersey, positions: r.positions,
  deviceId: r.device_id, status: r.status, synthetic: r.synthetic,
  version: Number(r.version), athleteVersion: Number(r.athlete_version), rosters: Number(r.rosters),
});

/**
 * Audit #112: a season's revision, a digest of everything deleting it removes or detaches: its details, roster
 * entries (with their versions), sessions (and whether they ended) and the attendance recorded in them.
 */
const seasonRevision = (s: string) => `substr(md5(concat_ws('|', ${s}.name, ${s}.starts_on, ${s}.ends_on,
  (SELECT string_agg(e.athlete_id || ':' || e.version, ',' ORDER BY e.athlete_id) FROM roster_entry e WHERE e.season_id = ${s}.id),
  (SELECT string_agg(x.id || ':' || COALESCE(x.ended_at::text, ''), ',' ORDER BY x.id) FROM session x WHERE x.season_id = ${s}.id),
  (SELECT count(*) FROM attendance a JOIN session x ON x.id = a.session_id WHERE x.season_id = ${s}.id))), 1, 16)`;
/** Audit #112: a team's revision: its details and the revision of each of its seasons. */
const teamRevision = (t: string) => `substr(md5(concat_ws('|', ${t}.name, ${t}.level,
  (SELECT string_agg(ts.id || ':' || ${seasonRevision("ts")}, ',' ORDER BY ts.id) FROM season ts WHERE ts.team_id = ${t}.id))), 1, 16)`;

const TEAM_SELECT = `SELECT t.*, (SELECT count(*) FROM season s WHERE s.team_id = t.id) AS season_count, ${teamRevision("t")} AS revision FROM team t`;
// Dates as text (YYYY-MM-DD) so no time zone can shift them.
const SEASON_SELECT = `SELECT s.id, s.team_id, s.name, s.starts_on::text AS starts_on, s.ends_on::text AS ends_on,
  (SELECT count(*) FROM roster_entry e WHERE e.season_id = s.id) AS roster_count,
  (SELECT count(*) FROM session x WHERE x.season_id = s.id) AS session_count, ${seasonRevision("s")} AS revision FROM season s`;
const ROSTER_SELECT = `SELECT e.athlete_id, a.school_ref, a.display_name, e.jersey, e.positions, e.device_id, e.status, a.synthetic,
  e.version, a.version AS athlete_version, (SELECT count(*) FROM roster_entry o WHERE o.athlete_id = a.id) AS rosters
  FROM roster_entry e JOIN roster_athlete a ON a.id = e.athlete_id`;
/** Roster order: jersey number (numerically, preserving leading zeros), then name. Athletes without a number come last. */
const ROSTER_ORDER = `ORDER BY (e.jersey IS NULL), CASE WHEN e.jersey ~ '^[0-9]+$' THEN e.jersey::int END, length(e.jersey), e.jersey, a.display_name, a.id`;

type Db = Pool | PoolClient;

export async function getTeam(db: Db, id: string): Promise<Team | null> {
  const r = await db.query<TeamRow>(`${TEAM_SELECT} WHERE t.id = $1`, [id]);
  return r.rows[0] ? toTeam(r.rows[0]) : null;
}
export async function getSeason(db: Db, id: string): Promise<Season | null> {
  const r = await db.query<SeasonRow>(`${SEASON_SELECT} WHERE s.id = $1`, [id]);
  return r.rows[0] ? toSeason(r.rows[0]) : null;
}
export async function seasonRoster(db: Db, seasonId: string): Promise<RosterEntry[]> {
  const r = await db.query<RosterRow>(`${ROSTER_SELECT} WHERE e.season_id = $1 ${ROSTER_ORDER}`, [seasonId]);
  return r.rows.map(toRoster);
}

/** The organization a season belongs to, its team's name and synthetic flag; null if there is no such season. */
export async function seasonContext(db: Db, seasonId: string): Promise<{ orgId: string; teamName: string; synthetic: boolean } | null> {
  const r = await db.query<{ org_id: string; name: string; synthetic: boolean }>(
    "SELECT t.org_id, t.name, t.synthetic FROM season s JOIN team t ON t.id = s.team_id WHERE s.id = $1",
    [seasonId],
  );
  const row = r.rows[0];
  return row ? { orgId: row.org_id, teamName: row.name, synthetic: row.synthetic } : null;
}

/**
 * Session membership (audit #106). The sessions of a season that are still running take their participants
 * from the roster (and follow its jersey and position edits); a finished session keeps the participants and
 * labels it had. `athleteId` limits the update to one athlete.
 */
export async function syncOpenSessions(db: Db, seasonId: string, athleteId: string | null = null): Promise<void> {
  await db.query(
    `INSERT INTO session_participant (session_id, athlete_id, jersey, positions, source)
     SELECT x.id, e.athlete_id, e.jersey, e.positions, 'roster' FROM session x JOIN roster_entry e ON e.season_id = x.season_id
     WHERE x.season_id = $1 AND x.ended_at IS NULL AND ($2::text IS NULL OR e.athlete_id = $2)
     ON CONFLICT (session_id, athlete_id) DO UPDATE SET jersey = EXCLUDED.jersey, positions = EXCLUDED.positions`,
    [seasonId, athleteId],
  );
}

/** Whether the athlete belongs to the session's record (audit #106): attendance, notes and substitutions are about participants. */
async function isParticipant(db: Db, sessionId: string, athleteId: string): Promise<boolean> {
  return (await db.query("SELECT 1 FROM session_participant WHERE session_id = $1 AND athlete_id = $2", [sessionId, athleteId])).rowCount === 1;
}

/**
 * Deleting a team or seasons (audit #107, docs/teams.md): in the caller's transaction, before the seasons go,
 * deletes the attendance and the participant lists of their sessions. The sessions, their telemetry, notes
 * and substitutions stay; the sessions no longer belong to a season. Returns how many attendance records went.
 */
async function deleteSeasonRecords(db: Db, seasonIds: string[]): Promise<{ sessions: number; attendance: number }> {
  const sessions = await db.query<{ id: string }>("SELECT id FROM session WHERE season_id = ANY($1::text[]) FOR UPDATE", [seasonIds]);
  const ids = sessions.rows.map((r) => r.id);
  const att = await db.query("DELETE FROM attendance WHERE session_id = ANY($1::text[])", [ids]);
  await db.query("DELETE FROM session_participant WHERE session_id = ANY($1::text[])", [ids]);
  return { sessions: ids.length, attendance: att.rowCount ?? 0 };
}

/**
 * The drills of a session record (audit #123), on the same timeline as the metrics windows (`windowsOf`): a drill
 * ends at the next drill event, or at the session's end. `end` is null only while the session runs and the drill is
 * still open; `endedBy` says what ended it, so the effective end of a finished session is never shown as an
 * explicit drill end. One ordered pass.
 */
export function sheetDrills(session: { startedAt: string; endedAt: string | null }, events: readonly SessionEvent[]): SheetDrill[] {
  const windows = new Map(windowsOf(session, events, Date.now()).filter((w) => w.kind === "drill").map((w) => [w.id, w]));
  const ordered = events.filter((e) => e.kind === "drill_start" || e.kind === "drill_end").sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const out: SheetDrill[] = [];
  ordered.forEach((e, i) => {
    if (e.kind !== "drill_start") return;
    const w = windows.get(e.id)!;
    const next = ordered[i + 1];
    const endedBy: SheetDrill["endedBy"] = next ? (next.kind === "drill_end" ? "drill_end" : "next_drill") : session.endedAt ? "session_end" : null;
    out.push({ label: e.label ?? "Drill", start: e.t, end: w.open ? null : w.to, endedBy });
  });
  return out;
}

/** Practices and games per page of a season (audit #119). */
export const SEASON_SESSIONS_PAGE = 100;
const seasonSessionsQuerySchema = z
  .object({ after: z.string().regex(ID_RE).optional(), limit: z.coerce.number().int().min(1).max(500).default(SEASON_SESSIONS_PAGE) })
  .strict();

/**
 * One page of a season's practices and games, newest first by start time, then id (audit #119): a stable keyset, so
 * equal start times and sessions started between requests neither repeat nor skip one. Attendance is counted for
 * the page only. `total` is every session of the season; `next` the cursor for the following page (null at the end).
 */
export async function seasonSessionsPage(
  db: Db,
  seasonId: string,
  after: string | null,
  limit: number,
): Promise<{ sessions: SeasonSession[]; next: string | null; total: number } | { error: "invalid_after" }> {
  if (after !== null) {
    const c = await db.query("SELECT 1 FROM session WHERE id = $1 AND season_id = $2", [after, seasonId]);
    if (!c.rowCount) return { error: "invalid_after" };
  }
  const r = await db.query<{
    id: string; name: string; kind: SeasonSession["kind"]; opponent: string | null; started_at: Date; ended_at: Date | null; synthetic: boolean; counts: Record<string, number> | null;
  }>(
    `SELECT x.id, x.name, x.kind, x.opponent, x.started_at, x.ended_at, x.synthetic,
       (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM attendance a WHERE a.session_id = x.id GROUP BY status) c) AS counts
     FROM (SELECT * FROM session WHERE season_id = $1
             AND ($2::text IS NULL OR (started_at, id) < (SELECT started_at, id FROM session WHERE id = $2))
           ORDER BY started_at DESC, id DESC LIMIT $3) x
     ORDER BY x.started_at DESC, x.id DESC`,
    [seasonId, after, limit + 1],
  );
  const more = r.rows.length > limit;
  if (more) r.rows.length = limit;
  const total = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM session WHERE season_id = $1", [seasonId])).rows[0]!.n);
  return {
    sessions: r.rows.map((x) => ({
      id: x.id, name: x.name, kind: x.kind, opponent: x.opponent, startedAt: x.started_at.toISOString(), endedAt: x.ended_at?.toISOString() ?? null, synthetic: x.synthetic,
      attendance: Object.fromEntries(ATTENDANCE_STATUSES.map((k) => [k, x.counts?.[k] ?? 0])) as Record<AttendanceStatus, number>,
    })),
    next: more ? r.rows[r.rows.length - 1]!.id : null,
    total,
  };
}

const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });
const MAX_MARKER_CODE_POINTS = 3;

/**
 * A field marker for a roster or enrolled athlete without a jersey (audits #116, #166):
 * takes the first grapheme of each word without splitting surrogate pairs or combining sequences,
 * while keeping the total within PostgreSQL's 3-code-point `char_length` marker limit.
 * Falls back to "?" when no grapheme fits.
 */
export function rosterInitials(name: string): string {
  let out = "";
  let codePoints = 0;
  for (const word of name.split(/\s+/).filter(Boolean)) {
    const first = GRAPHEMES.segment(word)[Symbol.iterator]().next().value?.segment;
    if (!first) continue;
    const upper = first.toUpperCase();
    const len = [...upper].length;
    if (len === 0 || codePoints + len > MAX_MARKER_CODE_POINTS) continue;
    out += upper;
    codePoints += len;
    if (codePoints >= MAX_MARKER_CODE_POINTS) break;
  }
  return out || "?";
}

/**
 * Device assignment (P07-M02): a device registered in a season's session, and assigned on that season's
 * roster to an active athlete, is bound to that athlete: the athlete's id, name, jersey and first position
 * replace what the device sent (a missing jersey becomes the athlete's initials, a missing position stays null), and the team is the season's team: its stable id (audit #110, which analytics
 * groups by) and its full name as it is now (never cut short). Other devices register as sent.
 */
export async function bindToRoster(db: Db, seasonId: string, d: RegisterDevice): Promise<{ device: RegisterDevice; bound: boolean; teamId: string | null }> {
  const r = await db.query<RosterRow & { team_name: string; team_id: string }>(
    `${ROSTER_SELECT.replace("FROM roster_entry e", ", t.name AS team_name, t.id AS team_id FROM roster_entry e")}
     JOIN season s ON s.id = e.season_id JOIN team t ON t.id = s.team_id
     WHERE e.season_id = $1 AND e.device_id = $2 AND e.status = 'active'`,
    [seasonId, d.deviceId],
  );
  const row = r.rows[0];
  if (!row || row.synthetic !== d.synthetic) return { device: d, bound: false, teamId: null };
  return {
    bound: true,
    teamId: row.team_id,
    device: {
      ...d,
      athleteId: row.athlete_id,
      athleteLabel: row.display_name,
      // Audit #116: only what the roster holds. No jersey: the athlete's initials (letters, which a jersey number never
      // is), never the device's marker; no position: unknown (null), never the device's.
      marker: row.jersey ?? rosterInitials(row.display_name),
      team: row.team_name,
      playingPosition: row.positions[0] ?? null,
    },
  };
}

/**
 * Audit #112: locks a team (when given), the seasons, their roster entries and sessions, so that nothing a
 * deletion would remove can change between checking the revision and deleting.
 */
async function lockForDeletion(db: Db, teamId: string | null, seasonIds: string[]): Promise<void> {
  if (teamId) await db.query("SELECT 1 FROM team WHERE id = $1 FOR UPDATE", [teamId]);
  await db.query("SELECT 1 FROM season WHERE id = ANY($1::text[]) FOR UPDATE", [seasonIds]);
  await db.query("SELECT 1 FROM roster_entry WHERE season_id = ANY($1::text[]) FOR UPDATE", [seasonIds]);
  await db.query("SELECT 1 FROM session WHERE season_id = ANY($1::text[]) FOR UPDATE", [seasonIds]);
}

const authorOf = (p: Principal | null) => (!p ? "anonymous" : p.kind === "user" ? p.displayName : p.kind === "token" ? `token: ${p.name}` : `device ${p.deviceId}`);
const unique = (e: unknown, constraint?: string) => {
  const err = e as { code?: string; constraint?: string };
  return err.code === "23505" && (constraint === undefined || err.constraint === constraint);
};

/** Synthetic squad used by "fill with synthetic athletes": position and a customary number. */
const SYNTHETIC_SQUAD: [string, string][] = [
  ["QB", "7"], ["RB", "22"], ["WR", "1"], ["WR", "11"], ["TE", "88"], ["OL", "52"], ["OL", "64"], ["OL", "66"], ["OL", "70"], ["OL", "75"],
  ["WR", "84"], ["DL", "90"], ["DL", "95"], ["LB", "44"], ["LB", "54"], ["CB", "2"], ["CB", "24"], ["S", "21"], ["S", "31"], ["K", "3"],
];

export function registerTeamsRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, parse, now } = ctx;
  const team = (access: "viewer" | "coach") => ({ config: { access, owner: { kind: "team" as const, param: "id", error: "team_not_found" } } });
  const season = (access: "viewer" | "coach") => ({ config: { access, owner: { kind: "season" as const, param: "id", error: "season_not_found" } } });
  const param = (req: FastifyRequest, reply: FastifyReply, name = "id"): string | undefined => {
    const v = (req.params as Record<string, string | undefined>)[name] ?? "";
    if (!ID_RE.test(v)) {
      void reply.code(400).send({ error: `invalid_${name === "id" ? "id" : name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}` });
      return undefined;
    }
    return v;
  };
  const log = (req: FastifyRequest, action: string, targetType: string, targetId: string, detail?: Record<string, unknown>, db: Db = pool) =>
    audit(db, { orgId: orgOf(req), actor: req.principal, action, outcome: "ok", targetType, targetId, detail });

  // ---- Teams ----

  app.get("/v1/teams", viewer, async (req) => {
    const r = await pool.query<TeamRow>(`${TEAM_SELECT} WHERE t.org_id = $1 ORDER BY t.name, t.id`, [orgOf(req)]);
    return { teams: r.rows.map(toTeam) };
  });

  app.post("/v1/teams", coach, async (req, reply) => {
    const body = parse(createTeamSchema, req.body, reply);
    if (!body) return;
    const id = newId("team");
    try {
      const full = await tx(pool, async (c) => {
        await capacityLock(c, "team", orgOf(req));
        const n = await c.query<{ n: string }>("SELECT count(*) AS n FROM team WHERE org_id = $1", [orgOf(req)]);
        if (Number(n.rows[0]!.n) >= L.teams) return true;
        await c.query("INSERT INTO team (id, org_id, name, level, synthetic) VALUES ($1, $2, $3, $4, $5)", [id, orgOf(req), body.name, body.level, body.synthetic]);
        await log(req, "team.create", "team", id, undefined, c);
        return false;
      });
      if (full) return reply.code(409).send({ error: "too_many_teams" });
    } catch (e) {
      if (unique(e)) return reply.code(409).send({ error: "team_name_taken" });
      throw e;
    }
    return reply.code(201).send(await getTeam(pool, id));
  });

  app.get("/v1/teams/:id", team("viewer"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const t = await getTeam(pool, id);
    if (!t) return reply.code(404).send({ error: "team_not_found" });
    const s = await pool.query<SeasonRow>(`${SEASON_SELECT} WHERE s.team_id = $1 ORDER BY s.starts_on DESC, s.name`, [id]);
    return { team: t, seasons: s.rows.map(toSeason) };
  });

  app.put("/v1/teams/:id", team("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(updateTeamSchema, req.body, reply);
    if (!body) return;
    try {
      const found = await tx(pool, async (c) => {
        const r = await c.query("UPDATE team SET name = $2, level = $3, updated_at = now() WHERE id = $1", [id, body.name, body.level]);
        if (r.rowCount) await log(req, "team.update", "team", id, undefined, c);
        return !!r.rowCount;
      });
      if (!found) return reply.code(404).send({ error: "team_not_found" });
    } catch (e) {
      if (unique(e)) return reply.code(409).send({ error: "team_name_taken" });
      throw e;
    }
    return getTeam(pool, id);
  });

  // Deletes the team, its seasons, rosters and the attendance of their sessions, with the audit event, in one
  // transaction (audit #107, #87). Sessions stay (with their telemetry, notes and substitutions) but no longer belong to a season.
  // The request names the revision the coach reviewed (audit #112): if anything it would remove changed since, nothing
  // is deleted and the answer (409 team_changed) carries the team as it is now, to review again.
  app.delete("/v1/teams/:id", team("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const q = parse(deleteRevisionQuerySchema, req.query, reply);
    if (!q) return;
    const done = await tx(pool, async (c) => {
      const t = await c.query("SELECT id FROM team WHERE id = $1 FOR UPDATE", [id]);
      if (!t.rowCount) return "not_found" as const;
      const seasons = await c.query<{ id: string }>("SELECT id FROM season WHERE team_id = $1", [id]);
      await lockForDeletion(c, id, seasons.rows.map((r) => r.id));
      const now = (await getTeam(c, id))!;
      if (now.revision !== q.revision) return now;
      const n = await deleteSeasonRecords(c, seasons.rows.map((r) => r.id));
      await c.query("DELETE FROM team WHERE id = $1", [id]);
      await log(req, "team.delete", "team", id, { seasons: seasons.rows.length, sessions: n.sessions, attendanceDeleted: n.attendance }, c);
      return "deleted" as const;
    });
    if (done === "not_found") return reply.code(404).send({ error: "team_not_found" });
    if (done !== "deleted") return reply.code(409).send({ error: "team_changed", current: done });
    return reply.code(204).send();
  });

  // ---- Seasons ----

  app.post("/v1/teams/:id/seasons", team("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(seasonSchema, req.body, reply);
    if (!body) return;
    if (!(await getTeam(pool, id))) return reply.code(404).send({ error: "team_not_found" });
    const sid = newId("sea");
    try {
      const full = await tx(pool, async (c) => {
        await capacityLock(c, "season", id);
        const n = await c.query<{ n: string }>("SELECT count(*) AS n FROM season WHERE team_id = $1", [id]);
        if (Number(n.rows[0]!.n) >= L.seasonsPerTeam) return true;
        await c.query("INSERT INTO season (id, team_id, name, starts_on, ends_on) VALUES ($1, $2, $3, $4, $5)", [sid, id, body.name, body.startsOn, body.endsOn]);
        await log(req, "season.create", "season", sid, { team: id }, c);
        return false;
      });
      if (full) return reply.code(409).send({ error: "too_many_seasons" });
    } catch (e) {
      if (unique(e)) return reply.code(409).send({ error: "season_name_taken" });
      throw e;
    }
    return reply.code(201).send(await getSeason(pool, sid));
  });

  app.get("/v1/seasons/:id", season("viewer"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const s = await getSeason(pool, id);
    if (!s) return reply.code(404).send({ error: "season_not_found" });
    const t = (await getTeam(pool, s.teamId))!;
    const page = await seasonSessionsPage(pool, id, null, SEASON_SESSIONS_PAGE);
    await log(req, "season.read", "season", id);
    const out: SeasonDetail = {
      team: t,
      season: s,
      roster: await seasonRoster(pool, id),
      sessions: "error" in page ? [] : page.sessions,
      sessionsTotal: "error" in page ? 0 : page.total,
      sessionsNext: "error" in page ? null : page.next,
    };
    return out;
  });

  // Older practices and games of the season, a page at a time (audit #119): ?after=<last session id>&limit=1–500.
  app.get("/v1/seasons/:id/sessions", season("viewer"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const q = parse(seasonSessionsQuerySchema, req.query, reply);
    if (!q) return;
    const page = await seasonSessionsPage(pool, id, q.after ?? null, q.limit);
    if ("error" in page) return reply.code(400).send({ error: page.error });
    return page;
  });

  app.put("/v1/seasons/:id", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(seasonSchema, req.body, reply);
    if (!body) return;
    try {
      const found = await tx(pool, async (c) => {
        const r = await c.query("UPDATE season SET name = $2, starts_on = $3, ends_on = $4 WHERE id = $1", [id, body.name, body.startsOn, body.endsOn]);
        if (r.rowCount) await log(req, "season.update", "season", id, undefined, c);
        return !!r.rowCount;
      });
      if (!found) return reply.code(404).send({ error: "season_not_found" });
    } catch (e) {
      if (unique(e)) return reply.code(409).send({ error: "season_name_taken" });
      throw e;
    }
    return getSeason(pool, id);
  });

  app.delete("/v1/seasons/:id", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const q = parse(deleteRevisionQuerySchema, req.query, reply);
    if (!q) return;
    // The season, its roster and the attendance of its sessions, with the audit event (audit #107, #87), only as
    // the coach reviewed it (audit #112: 409 season_changed with the season as it is now otherwise).
    const done = await tx(pool, async (c) => {
      const se = await c.query("SELECT id FROM season WHERE id = $1 FOR UPDATE", [id]);
      if (!se.rowCount) return "not_found" as const;
      await lockForDeletion(c, null, [id]);
      const now = (await getSeason(c, id))!;
      if (now.revision !== q.revision) return now;
      const n = await deleteSeasonRecords(c, [id]);
      await c.query("DELETE FROM season WHERE id = $1", [id]);
      await log(req, "season.delete", "season", id, { sessions: n.sessions, attendanceDeleted: n.attendance }, c);
      return "deleted" as const;
    });
    if (done === "not_found") return reply.code(404).send({ error: "season_not_found" });
    if (done !== "deleted") return reply.code(409).send({ error: "season_changed", current: done });
    return reply.code(204).send();
  });

  // ---- Roster ----

  const rosterCount = async (db: Db, seasonId: string) =>
    Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM roster_entry WHERE season_id = $1", [seasonId])).rows[0]!.n);
  const deviceTaken = (reply: FastifyReply) => reply.code(409).send({ error: "device_already_assigned" });

  /** The athlete a school identifier names in this organization (audit #111), locked for the caller's transaction. */
  const existingAthlete = async (db: Db, orgId: string, schoolRef: string): Promise<ExistingAthlete | null> => {
    const r = await db.query<{ id: string; school_ref: string; display_name: string; version: string }>(
      "SELECT id, school_ref, display_name, version FROM roster_athlete WHERE org_id = $1 AND school_ref = $2 FOR UPDATE",
      [orgId, schoolRef],
    );
    const a = r.rows[0];
    if (!a) return null;
    const n = await db.query<{ n: string }>("SELECT count(*) AS n FROM roster_entry WHERE athlete_id = $1", [a.id]);
    return { athleteId: a.id, schoolRef: a.school_ref, displayName: a.display_name, athleteVersion: Number(a.version), rosters: Number(n.rows[0]!.n) };
  };

  // Adds an athlete to the season's roster. A school identifier the organization already knows names the same
  // athlete. If the name given differs from that athlete's, nothing is added (audit #111): the answer (409
  // athlete_name_differs) shows the athlete as they are, and the coach either adds them as they are
  // (existing: "keep") or deliberately renames them everywhere (existing: "rename", with the version shown).
  app.post("/v1/seasons/:id/roster", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(addRosterSchema, req.body, reply);
    if (!body) return;
    const ctxS = await seasonContext(pool, id);
    if (!ctxS) return reply.code(404).send({ error: "season_not_found" });
    try {
      const out = await tx(pool, async (c) => {
        // One bound for single additions and the synthetic fill (audit #120).
        await capacityLock(c, "roster", id);
        if ((await rosterCount(c, id)) >= L.rosterPerSeason) return { error: "roster_full" as const };
        const known = await existingAthlete(c, orgOf(req), body.schoolRef);
        let athleteId = known?.athleteId;
        let renamed = false;
        if (known && known.displayName !== body.displayName) {
          if (body.existing === undefined) return { error: "athlete_name_differs" as const, current: known };
          if (body.existing === "rename") {
            if (body.athleteVersion !== known.athleteVersion) return { error: "athlete_changed" as const, current: known };
            await c.query("UPDATE roster_athlete SET display_name = $2, version = version + 1, updated_at = now() WHERE id = $1", [known.athleteId, body.displayName]);
            renamed = true;
          }
        }
        if (!athleteId) {
          athleteId = newId("ra");
          await c.query("INSERT INTO roster_athlete (id, org_id, school_ref, display_name, synthetic) VALUES ($1, $2, $3, $4, $5)", [
            athleteId, orgOf(req), body.schoolRef, body.displayName, ctxS.synthetic,
          ]);
        }
        await c.query("INSERT INTO roster_entry (season_id, athlete_id, jersey, positions, device_id) VALUES ($1, $2, $3, $4, $5)", [
          id, athleteId, body.jersey, body.positions, body.deviceId,
        ]);
        // A practice or game still running includes them; finished ones do not (audit #106).
        await syncOpenSessions(c, id, athleteId);
        // No names or school identifiers in the audit (audit #111): whether the athlete existed, and was renamed.
        await log(req, "roster.add", "roster_athlete", athleteId, { season: id, existing: known !== null, renamed }, c);
        return { athleteId };
      });
      if ("error" in out) return reply.code(409).send({ error: out.error, ...("current" in out ? { current: out.current } : {}) });
      const entry = (await seasonRoster(pool, id)).find((e) => e.athleteId === out.athleteId)!;
      return reply.code(201).send(entry);
    } catch (e) {
      if (unique(e, "roster_entry_pkey")) return reply.code(409).send({ error: "already_on_roster" });
      if (unique(e, "roster_entry_season_id_device_id_key")) return deviceTaken(reply);
      throw e;
    }
  });

  // Fills the roster with synthetic athletes wearing phantom devices (phantom-01…), for demonstrations and tests.
  app.post("/v1/seasons/:id/roster/synthetic", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(syntheticFillSchema, req.body, reply);
    if (!body) return;
    const ctxS = await seasonContext(pool, id);
    if (!ctxS) return reply.code(404).send({ error: "season_not_found" });
    if (!ctxS.synthetic) return reply.code(422).send({ error: "synthetic_only" });
    const added = await tx(pool, async (c) => {
      await capacityLock(c, "roster", id);
      const have = await seasonRoster(c, id);
      if (have.length + body.count > L.rosterPerSeason) return null;
      const devices = new Set(have.map((e) => e.deviceId));
      const jerseys = new Set(have.map((e) => e.jersey));
      // Past 100 athletes the numbers repeat (repeats are valid); the generated names stay distinct (audit #114).
      const names = new Set(have.map((e) => e.displayName.toLowerCase()));
      let d = 1;
      const out: string[] = [];
      for (let i = 0; i < body.count; i++) {
        while (devices.has(`phantom-${String(d).padStart(2, "0")}`)) d++;
        const device = `phantom-${String(d).padStart(2, "0")}`;
        devices.add(device);
        const [position, customary] = SYNTHETIC_SQUAD[(have.length + i) % SYNTHETIC_SQUAD.length]!;
        let jersey = customary;
        for (let n = 0; jerseys.has(jersey) && n < 100; n++) jersey = String(n);
        jerseys.add(jersey);
        const athleteId = newId("ra");
        const ref = `SYN-${randomBytes(4).toString("hex").toUpperCase()}`;
        let name = `Synthetic ${position} ${jersey}`;
        for (let k = 2; names.has(name.toLowerCase()); k++) name = `Synthetic ${position} ${jersey} (${k})`;
        names.add(name.toLowerCase());
        await c.query("INSERT INTO roster_athlete (id, org_id, school_ref, display_name, synthetic) VALUES ($1, $2, $3, $4, true)", [
          athleteId, orgOf(req), ref, name,
        ]);
        await c.query("INSERT INTO roster_entry (season_id, athlete_id, jersey, positions, device_id) VALUES ($1, $2, $3, $4, $5)", [id, athleteId, jersey, [position], device]);
        out.push(athleteId);
      }
      await syncOpenSessions(c, id);
      await log(req, "roster.synthetic_fill", "season", id, { count: out.length }, c);
      return out;
    });
    if (!added) return reply.code(409).send({ error: "roster_full" });
    return reply.code(201).send({ added: added.length, roster: await seasonRoster(pool, id) });
  });

  app.put("/v1/seasons/:id/roster/:athleteId", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    const athleteId = id && param(req, reply, "athleteId");
    if (!id || !athleteId) return;
    const body = parse(updateRosterSchema, req.body, reply);
    if (!body) return;
    // Audit #109: the edit names the entry's version it started from; a newer change (another coach's device,
    // status or jersey edit) is never overwritten: 409 roster_changed carries the entry as it is now.
    // Audit #111: the display name is the athlete's, shared by every roster; it changes only when it differs and
    // the request names the shared record's version (a deliberate rename everywhere).
    try {
      const out = await tx(pool, async (c) => {
        const cur = await c.query<{ version: string; display_name: string; athlete_version: string }>(
          `SELECT e.version, a.display_name, a.version AS athlete_version FROM roster_entry e JOIN roster_athlete a ON a.id = e.athlete_id
           WHERE e.season_id = $1 AND e.athlete_id = $2 FOR UPDATE OF e, a`,
          [id, athleteId],
        );
        const row = cur.rows[0];
        if (!row) return { status: 404, error: "not_on_roster" };
        const current = async () => (await seasonRoster(c, id)).find((e) => e.athleteId === athleteId)!;
        if (Number(row.version) !== body.version) return { status: 409, error: "roster_changed", current: await current() };
        const rename = body.displayName !== undefined && body.displayName !== row.display_name;
        if (rename && body.athleteVersion === undefined) return { status: 409, error: "shared_name_change_needs_confirmation", current: await current() };
        if (rename && body.athleteVersion !== Number(row.athlete_version)) return { status: 409, error: "athlete_changed", current: await current() };
        await c.query(
          "UPDATE roster_entry SET jersey = $3, positions = $4, device_id = $5, status = $6, version = nextval('roster_entry_version_seq') WHERE season_id = $1 AND athlete_id = $2",
          [id, athleteId, body.jersey, body.positions, body.deviceId, body.status],
        );
        if (rename) await c.query("UPDATE roster_athlete SET display_name = $2, version = version + 1, updated_at = now() WHERE id = $1", [athleteId, body.displayName]);
        await syncOpenSessions(c, id, athleteId); // finished sessions keep the jersey they had
        await log(req, "roster.update", "roster_athlete", athleteId, { season: id, renamed: rename }, c);
        return null;
      });
      if (out) return reply.code(out.status).send({ error: out.error, ...(out.current ? { current: out.current } : {}) });
    } catch (e) {
      if (unique(e, "roster_entry_season_id_device_id_key")) return deviceTaken(reply);
      throw e;
    }
    return (await seasonRoster(pool, id)).find((e) => e.athleteId === athleteId);
  });

  // Takes the athlete off this season's roster. Their record, other seasons and session records stay.
  app.delete("/v1/seasons/:id/roster/:athleteId", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    const athleteId = id && param(req, reply, "athleteId");
    if (!id || !athleteId) return;
    const q = parse(removeRosterQuerySchema, req.query, reply);
    if (!q) return;
    // Audit #109: only the entry the coach saw (its version); a changed one is kept (409 with it as it is now).
    const found = await tx(pool, async (c) => {
      const r = await c.query("DELETE FROM roster_entry WHERE season_id = $1 AND athlete_id = $2 AND version = $3", [id, athleteId, q.version]);
      if (!r.rowCount) return (await seasonRoster(c, id)).find((e) => e.athleteId === athleteId) ?? false;
      // Finished sessions keep them (audit #106). A running one drops them only if nothing was recorded about them there.
      await c.query(
        `DELETE FROM session_participant p USING session x
         WHERE p.session_id = x.id AND x.season_id = $1 AND x.ended_at IS NULL AND p.athlete_id = $2
           AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.session_id = p.session_id AND a.athlete_id = p.athlete_id)
           AND NOT EXISTS (SELECT 1 FROM session_note n WHERE n.session_id = p.session_id AND n.athlete_id = p.athlete_id)
           AND NOT EXISTS (SELECT 1 FROM substitution s WHERE s.session_id = p.session_id AND p.athlete_id IN (s.athlete_in, s.athlete_out))
           AND NOT EXISTS (SELECT 1 FROM session_device d WHERE d.session_id = p.session_id AND d.athlete_id = p.athlete_id)`,
        [id, athleteId],
      );
      await log(req, "roster.remove", "roster_athlete", athleteId, { season: id }, c);
      return true;
    });
    if (!found) return reply.code(404).send({ error: "not_on_roster" });
    if (found !== true) return reply.code(409).send({ error: "roster_changed", current: found });
    return reply.code(204).send();
  });

  /**
   * Deletes an athlete's record: their name, school identifier, roster places, attendance, notes about them and
   * substitutions naming them. Administrators only. Telemetry recorded from their devices is not deleted here
   * (retention and deletion of recordings are later work: ROADMAP P07, P09-M03).
   */
  app.delete("/v1/roster-athletes/:id", { config: { ...admin.config, owner: { kind: "roster_athlete" as const, param: "id", error: "athlete_not_found" } } }, async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const found = await tx(pool, async (c) => {
      const r = await c.query("DELETE FROM roster_athlete WHERE id = $1", [id]);
      if (r.rowCount) await log(req, "athlete.delete", "roster_athlete", id, undefined, c);
      return !!r.rowCount;
    });
    if (!found) return reply.code(404).send({ error: "athlete_not_found" });
    return reply.code(204).send();
  });

  // ---- Session records: attendance, notes, substitutions ----

  interface SessionCtx { id: string; season_id: string | null; kind: string; name: string; opponent: string | null; started_at: Date; ended_at: Date | null; synthetic: boolean; team_id: string | null; team_name: string | null; season_name: string | null }
  const sessionCtx = async (id: string) =>
    (
      await pool.query<SessionCtx>(
        `SELECT x.id, x.season_id, x.kind, x.name, x.opponent, x.started_at, x.ended_at, x.synthetic, t.id AS team_id, t.name AS team_name, s.name AS season_name
         FROM session x LEFT JOIN season s ON s.id = x.season_id LEFT JOIN team t ON t.id = s.team_id WHERE x.id = $1`,
        [id],
      )
    ).rows[0] ?? null;
  /** Session records name participants of the session, not whoever is on the roster today (audit #106). */
  const inSession = async (s: { id: string; season_id: string | null }, athleteId: string) => s.season_id !== null && (await isParticipant(pool, s.id, athleteId));
  const PARTICIPANT_SELECT = `SELECT p.athlete_id, a.school_ref, a.display_name, p.jersey, p.positions, e.device_id,
      COALESCE(e.status, 'inactive') AS status, a.synthetic, (e.athlete_id IS NOT NULL) AS on_roster, p.source
    FROM session_participant p JOIN roster_athlete a ON a.id = p.athlete_id
    LEFT JOIN roster_entry e ON e.season_id = $2 AND e.athlete_id = p.athlete_id
    WHERE p.session_id = $1 ORDER BY (p.jersey IS NULL), length(p.jersey), p.jersey, a.display_name, a.id`;
  const participants = async (db: Db, sessionId: string, seasonId: string): Promise<RosterEntry[]> =>
    (await db.query<RosterRow & { on_roster: boolean; source: "roster" | "late" | "recorded" }>(PARTICIPANT_SELECT, [sessionId, seasonId])).rows.map((r) => ({
      ...toRoster(r),
      onRoster: r.on_roster,
      late: r.source === "late",
    }));
  const sessionId = (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(id)) {
      void reply.code(400).send({ error: "invalid_session_id" });
      return undefined;
    }
    return id;
  };

  app.get("/v1/sessions/:id/sheet", ownedSession("viewer"), async (req, reply) => {
    const id = sessionId(req, reply);
    if (!id) return;
    const s = await sessionCtx(id);
    if (!s) return reply.code(404).send({ error: "session_not_found" });
    const [att, notes, subs, devices, events] = await Promise.all([
      pool.query<{ athlete_id: string; status: AttendanceStatus }>("SELECT athlete_id, status FROM attendance WHERE session_id = $1", [id]),
      pool.query<{ id: string; athlete_id: string | null; body: string; author: string; created_at: Date }>(
        "SELECT id, athlete_id, body, author, created_at FROM session_note WHERE session_id = $1 ORDER BY id", [id]),
      pool.query<{ id: string; t: Date; athlete_in: string | null; athlete_out: string | null; author: string; created_at: Date }>(
        "SELECT id, t, athlete_in, athlete_out, author, created_at FROM substitution WHERE session_id = $1 ORDER BY t, id", [id]),
      pool.query<{ athlete_id: string; device_id: string }>("SELECT athlete_id, device_id FROM session_device WHERE session_id = $1 ORDER BY device_id", [id]),
      repo.listEvents(pool, id),
    ]);
    const drills = sheetDrills({ startedAt: s.started_at.toISOString(), endedAt: s.ended_at?.toISOString() ?? null }, events);
    const devs: Record<string, string[]> = {};
    for (const d of devices.rows) (devs[d.athlete_id] ??= []).push(d.device_id);
    await log(req, "sheet.read", "session", id);
    const out: SessionSheet = {
      session: { id: s.id, name: s.name, kind: s.kind as SessionSheet["session"]["kind"], opponent: s.opponent, startedAt: s.started_at.toISOString(), endedAt: s.ended_at?.toISOString() ?? null, synthetic: s.synthetic },
      team: s.team_id && s.team_name ? { id: s.team_id, name: s.team_name } : null,
      season: s.season_id && s.season_name ? { id: s.season_id, name: s.season_name } : null,
      roster: s.season_id ? await participants(pool, id, s.season_id) : [],
      notInSession: s.season_id && s.ended_at ? await notInSession(id, s.season_id) : [],
      attendance: Object.fromEntries(att.rows.map((r) => [r.athlete_id, r.status])),
      devices: devs,
      notes: notes.rows.map((n): SessionNote => ({ id: String(n.id), athleteId: n.athlete_id, body: n.body, author: n.author, createdAt: n.created_at.toISOString() })),
      substitutions: subs.rows.map((r): Substitution => ({ id: String(r.id), t: r.t.toISOString(), inAthleteId: r.athlete_in, outAthleteId: r.athlete_out, author: r.author, createdAt: r.created_at.toISOString() })),
      drills,
    };
    return out;
  });

  /** On the season's roster now, but not a participant of this finished session (joined later). */
  const notInSession = async (sessionId: string, seasonId: string) =>
    (await pool.query<RosterRow>(
      `${ROSTER_SELECT} WHERE e.season_id = $1 AND NOT EXISTS (SELECT 1 FROM session_participant p WHERE p.session_id = $2 AND p.athlete_id = e.athlete_id) ${ROSTER_ORDER}`,
      [seasonId, sessionId],
    )).rows.map(toRoster);

  // Late additions are explicit (audit #106): a coach adds someone on the roster to a finished session's record.
  app.post("/v1/sessions/:id/participants/:athleteId", ownedSession("coach"), async (req, reply) => {
    const id = sessionId(req, reply);
    const athleteId = id && param(req, reply, "athleteId");
    if (!id || !athleteId) return;
    const s = await sessionCtx(id);
    if (!s) return reply.code(404).send({ error: "session_not_found" });
    if (!s.season_id) return reply.code(422).send({ error: "session_has_no_season" });
    const seasonId = s.season_id;
    const out = await tx(pool, async (c) => {
      const r = await c.query(
        `INSERT INTO session_participant (session_id, athlete_id, jersey, positions, source)
         SELECT $1, e.athlete_id, e.jersey, e.positions, $3 FROM roster_entry e WHERE e.season_id = $2 AND e.athlete_id = $4
         ON CONFLICT (session_id, athlete_id) DO NOTHING`,
        [id, seasonId, s.ended_at ? "late" : "roster", athleteId],
      );
      if (!r.rowCount) return (await isParticipant(c, id, athleteId)) ? "already" : "not_on_roster";
      await log(req, "participant.add", "session", id, { athlete: athleteId }, c);
      return "added";
    });
    if (out === "not_on_roster") return reply.code(404).send({ error: "not_on_roster" });
    const entry = (await participants(pool, id, seasonId)).find((e) => e.athleteId === athleteId)!;
    return reply.code(out === "added" ? 201 : 200).send(entry);
  });

  // Attendance can be recorded during or after the session; null clears it (back to "not recorded").
  app.put("/v1/sessions/:id/attendance/:athleteId", ownedSession("coach"), async (req, reply) => {
    const id = sessionId(req, reply);
    const athleteId = id && param(req, reply, "athleteId");
    if (!id || !athleteId) return;
    const body = parse(attendanceSchema, req.body, reply);
    if (!body) return;
    const s = await sessionCtx(id);
    if (!s) return reply.code(404).send({ error: "session_not_found" });
    if (!s.season_id) return reply.code(422).send({ error: "session_has_no_season" });
    if (!(await inSession(s, athleteId))) return reply.code(404).send({ error: "not_on_roster" });
    await tx(pool, async (c) => {
      if (body.status === null) await c.query("DELETE FROM attendance WHERE session_id = $1 AND athlete_id = $2", [id, athleteId]);
      else
        await c.query(
          `INSERT INTO attendance (session_id, athlete_id, status, recorded_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (session_id, athlete_id) DO UPDATE SET status = EXCLUDED.status, recorded_by = EXCLUDED.recorded_by, recorded_at = now()`,
          [id, athleteId, body.status, authorOf(req.principal)],
        );
      await log(req, "attendance.record", "session", id, { athlete: athleteId, status: body.status }, c);
    });
    return { athleteId, status: body.status };
  });

  app.post("/v1/sessions/:id/notes", ownedSession("coach"), async (req, reply) => {
    const id = sessionId(req, reply);
    if (!id) return;
    const body = parse(createNoteSchema, req.body, reply);
    if (!body) return;
    const s = await sessionCtx(id);
    if (!s) return reply.code(404).send({ error: "session_not_found" });
    if (body.athleteId !== null && !(await inSession(s, body.athleteId))) return reply.code(404).send({ error: "not_on_roster" });
    const r = await tx(pool, async (c) => {
      await capacityLock(c, "note", id);
      const n = await c.query<{ n: string }>("SELECT count(*) AS n FROM session_note WHERE session_id = $1", [id]);
      if (Number(n.rows[0]!.n) >= L.notesPerSession) return null;
      const ins = await c.query<{ id: string; created_at: Date }>(
        "INSERT INTO session_note (session_id, athlete_id, body, author) VALUES ($1, $2, $3, $4) RETURNING id, created_at",
        [id, body.athleteId, body.body, authorOf(memberOf(req))],
      );
      await log(req, "note.create", "session", id, { note: String(ins.rows[0]!.id) }, c);
      return ins;
    });
    if (!r) return reply.code(409).send({ error: "too_many_notes" });
    const note: SessionNote = { id: String(r.rows[0]!.id), athleteId: body.athleteId, body: body.body, author: authorOf(req.principal), createdAt: r.rows[0]!.created_at.toISOString() };
    return reply.code(201).send(note);
  });

  app.delete("/v1/sessions/:id/notes/:noteId", ownedSession("coach"), async (req, reply) => {
    const id = sessionId(req, reply);
    if (!id) return;
    const noteId = (req.params as { noteId: string }).noteId;
    if (!/^[0-9]{1,18}$/.test(noteId)) return reply.code(400).send({ error: "invalid_note_id" });
    const found = await tx(pool, async (c) => {
      const r = await c.query("DELETE FROM session_note WHERE id = $1 AND session_id = $2", [noteId, id]);
      if (r.rowCount) await log(req, "note.delete", "session", id, { note: noteId }, c);
      return !!r.rowCount;
    });
    if (!found) return reply.code(404).send({ error: "note_not_found" });
    return reply.code(204).send();
  });

  app.post("/v1/sessions/:id/substitutions", ownedSession("coach"), async (req, reply) => {
    const id = sessionId(req, reply);
    if (!id) return;
    const body = parse(createSubstitutionSchema, req.body, reply);
    if (!body) return;
    const s = await sessionCtx(id);
    if (!s) return reply.code(404).send({ error: "session_not_found" });
    if (s.kind !== "game") return reply.code(422).send({ error: "substitutions_need_a_game" });
    for (const a of [body.inAthleteId, body.outAthleteId]) if (a !== null && !(await inSession(s, a))) return reply.code(404).send({ error: "not_on_roster" });
    // Audit #113: a substitution lies on the game's timeline, between its start and its end (or now while it runs),
    // with the same 5-minute clock tolerance as telemetry. After the end a time must be given: "now" is not in the game.
    const received = now();
    const window = { startedAt: s.started_at.toISOString(), endedAt: s.ended_at?.toISOString() ?? null, toleranceS: MAX_CLOCK_AHEAD_MS / 1000 };
    if (body.t === undefined && s.ended_at) {
      return reply.code(422).send({ error: "time_required", message: "This game has ended: give the time of the substitution, within the game.", ...window });
    }
    const t = body.t === undefined ? received : new Date(body.t);
    if (t.getTime() < s.started_at.getTime() - MAX_CLOCK_AHEAD_MS) {
      return reply.code(422).send({ error: "time_before_start", message: "That time is before the game started.", ...window });
    }
    if (s.ended_at && t.getTime() > s.ended_at.getTime() + MAX_CLOCK_AHEAD_MS) {
      return reply.code(422).send({ error: "time_after_end", message: "That time is after the game ended.", ...window });
    }
    if (t.getTime() - received.getTime() > MAX_CLOCK_AHEAD_MS) return reply.code(422).send({ error: "time_in_future", message: "That time is in the future.", ...window });
    const r = await tx(pool, async (c) => {
      await capacityLock(c, "substitution", id);
      const n = await c.query<{ n: string }>("SELECT count(*) AS n FROM substitution WHERE session_id = $1", [id]);
      if (Number(n.rows[0]!.n) >= L.substitutionsPerSession) return null;
      const ins = await c.query<{ id: string; created_at: Date }>(
        "INSERT INTO substitution (session_id, t, athlete_in, athlete_out, author) VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at",
        [id, t, body.inAthleteId, body.outAthleteId, authorOf(req.principal)],
      );
      await log(req, "substitution.create", "session", id, { substitution: String(ins.rows[0]!.id) }, c);
      return ins;
    });
    if (!r) return reply.code(409).send({ error: "too_many_substitutions" });
    const sub: Substitution = { id: String(r.rows[0]!.id), t: t.toISOString(), inAthleteId: body.inAthleteId, outAthleteId: body.outAthleteId, author: authorOf(req.principal), createdAt: r.rows[0]!.created_at.toISOString() };
    return reply.code(201).send(sub);
  });

  app.delete("/v1/sessions/:id/substitutions/:subId", ownedSession("coach"), async (req, reply) => {
    const id = sessionId(req, reply);
    if (!id) return;
    const subId = (req.params as { subId: string }).subId;
    if (!/^[0-9]{1,18}$/.test(subId)) return reply.code(400).send({ error: "invalid_substitution_id" });
    const found = await tx(pool, async (c) => {
      const r = await c.query("DELETE FROM substitution WHERE id = $1 AND session_id = $2", [subId, id]);
      if (r.rowCount) await log(req, "substitution.delete", "session", id, { substitution: subId }, c);
      return !!r.rowCount;
    });
    if (!found) return reply.code(404).send({ error: "substitution_not_found" });
    return reply.code(204).send();
  });
}
