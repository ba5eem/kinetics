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
  seasonSchema,
  syntheticFillSchema,
  updateRosterSchema,
  updateTeamSchema,
  type AttendanceStatus,
  type RegisterDevice,
  type RosterEntry,
  type Season,
  type SeasonDetail,
  type SeasonSession,
  type SessionNote,
  type SessionSheet,
  type SheetDrill,
  type Substitution,
  type Team,
} from "@kinetics/telemetry";
import { coach, admin, memberOf, orgOf, ownedSession, viewer } from "./auth/access";
import { audit, type Principal } from "./auth/repo";
import * as repo from "./repo";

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

const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

interface Ctx {
  pool: Pool;
  now: () => Date;
  parse: <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply) => z.output<S> | undefined;
}

interface TeamRow { id: string; name: string; sport: string; level: string | null; synthetic: boolean; season_count: string; created_at: Date; updated_at: Date }
interface SeasonRow { id: string; team_id: string; name: string; starts_on: string; ends_on: string | null; roster_count: string; session_count: string }
interface RosterRow { athlete_id: string; school_ref: string; display_name: string; jersey: string | null; positions: string[]; device_id: string | null; status: "active" | "inactive"; synthetic: boolean }

const toTeam = (r: TeamRow): Team => ({
  id: r.id, name: r.name, sport: r.sport, level: r.level, synthetic: r.synthetic, seasonCount: Number(r.season_count),
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});
const toSeason = (r: SeasonRow): Season => ({
  id: r.id, teamId: r.team_id, name: r.name, startsOn: r.starts_on, endsOn: r.ends_on, rosterCount: Number(r.roster_count), sessionCount: Number(r.session_count),
});
const toRoster = (r: RosterRow): RosterEntry => ({
  athleteId: r.athlete_id, schoolRef: r.school_ref, displayName: r.display_name, jersey: r.jersey, positions: r.positions,
  deviceId: r.device_id, status: r.status, synthetic: r.synthetic,
});

const TEAM_SELECT = `SELECT t.*, (SELECT count(*) FROM season s WHERE s.team_id = t.id) AS season_count FROM team t`;
// Dates as text (YYYY-MM-DD) so no time zone can shift them.
const SEASON_SELECT = `SELECT s.id, s.team_id, s.name, s.starts_on::text AS starts_on, s.ends_on::text AS ends_on,
  (SELECT count(*) FROM roster_entry e WHERE e.season_id = s.id) AS roster_count,
  (SELECT count(*) FROM session x WHERE x.season_id = s.id) AS session_count FROM season s`;
const ROSTER_SELECT = `SELECT e.athlete_id, a.school_ref, a.display_name, e.jersey, e.positions, e.device_id, e.status, a.synthetic
  FROM roster_entry e JOIN roster_athlete a ON a.id = e.athlete_id`;
/** Roster order: jersey number (numerically), then name. Athletes without a number come last. */
const ROSTER_ORDER = `ORDER BY (e.jersey IS NULL), length(e.jersey), e.jersey, a.display_name, a.id`;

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
 * Device assignment (P07-M02): a device registered in a season's session, and assigned on that season's
 * roster to an active athlete, is bound to that athlete: the athlete's id, name, jersey and first position
 * replace what the device sent, and the team is the season's team. Other devices register as sent.
 */
export async function bindToRoster(db: Db, seasonId: string, d: RegisterDevice): Promise<{ device: RegisterDevice; bound: boolean }> {
  const r = await db.query<RosterRow & { team_name: string }>(
    `${ROSTER_SELECT.replace("FROM roster_entry e", ", t.name AS team_name FROM roster_entry e")}
     JOIN season s ON s.id = e.season_id JOIN team t ON t.id = s.team_id
     WHERE e.season_id = $1 AND e.device_id = $2 AND e.status = 'active'`,
    [seasonId, d.deviceId],
  );
  const row = r.rows[0];
  if (!row || row.synthetic !== d.synthetic) return { device: d, bound: false };
  return {
    bound: true,
    device: {
      ...d,
      athleteId: row.athlete_id,
      athleteLabel: row.display_name,
      marker: row.jersey ?? d.marker,
      team: row.team_name.slice(0, 40),
      playingPosition: row.positions[0] ?? d.playingPosition,
    },
  };
}

async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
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
    const n = await pool.query<{ n: string }>("SELECT count(*) AS n FROM team WHERE org_id = $1", [orgOf(req)]);
    if (Number(n.rows[0]!.n) >= L.teams) return reply.code(409).send({ error: "too_many_teams" });
    const id = newId("team");
    try {
      await pool.query("INSERT INTO team (id, org_id, name, level, synthetic) VALUES ($1, $2, $3, $4, $5)", [id, orgOf(req), body.name, body.level, body.synthetic]);
    } catch (e) {
      if (unique(e)) return reply.code(409).send({ error: "team_name_taken" });
      throw e;
    }
    await log(req, "team.create", "team", id);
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
      const r = await pool.query("UPDATE team SET name = $2, level = $3, updated_at = now() WHERE id = $1", [id, body.name, body.level]);
      if (!r.rowCount) return reply.code(404).send({ error: "team_not_found" });
    } catch (e) {
      if (unique(e)) return reply.code(409).send({ error: "team_name_taken" });
      throw e;
    }
    await log(req, "team.update", "team", id);
    return getTeam(pool, id);
  });

  // Deletes the team, its seasons, rosters and the attendance of their sessions, with the audit event, in one
  // transaction (audit #107, #87). Sessions stay (with their telemetry, notes and substitutions) but no longer belong to a season.
  app.delete("/v1/teams/:id", team("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const done = await tx(pool, async (c) => {
      const t = await c.query("SELECT id FROM team WHERE id = $1 FOR UPDATE", [id]);
      if (!t.rowCount) return false;
      const seasons = await c.query<{ id: string }>("SELECT id FROM season WHERE team_id = $1", [id]);
      const n = await deleteSeasonRecords(c, seasons.rows.map((r) => r.id));
      await c.query("DELETE FROM team WHERE id = $1", [id]);
      await log(req, "team.delete", "team", id, { seasons: seasons.rows.length, sessions: n.sessions, attendanceDeleted: n.attendance }, c);
      return true;
    });
    if (!done) return reply.code(404).send({ error: "team_not_found" });
    return reply.code(204).send();
  });

  // ---- Seasons ----

  app.post("/v1/teams/:id/seasons", team("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(seasonSchema, req.body, reply);
    if (!body) return;
    if (!(await getTeam(pool, id))) return reply.code(404).send({ error: "team_not_found" });
    const n = await pool.query<{ n: string }>("SELECT count(*) AS n FROM season WHERE team_id = $1", [id]);
    if (Number(n.rows[0]!.n) >= L.seasonsPerTeam) return reply.code(409).send({ error: "too_many_seasons" });
    const sid = newId("sea");
    try {
      await pool.query("INSERT INTO season (id, team_id, name, starts_on, ends_on) VALUES ($1, $2, $3, $4, $5)", [sid, id, body.name, body.startsOn, body.endsOn]);
    } catch (e) {
      if (unique(e)) return reply.code(409).send({ error: "season_name_taken" });
      throw e;
    }
    await log(req, "season.create", "season", sid, { team: id });
    return reply.code(201).send(await getSeason(pool, sid));
  });

  app.get("/v1/seasons/:id", season("viewer"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const s = await getSeason(pool, id);
    if (!s) return reply.code(404).send({ error: "season_not_found" });
    const t = (await getTeam(pool, s.teamId))!;
    const sessions = await pool.query<{
      id: string; name: string; kind: SeasonSession["kind"]; opponent: string | null; started_at: Date; ended_at: Date | null; synthetic: boolean; counts: Record<string, number> | null;
    }>(
      `SELECT x.id, x.name, x.kind, x.opponent, x.started_at, x.ended_at, x.synthetic,
         (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM attendance a WHERE a.session_id = x.id GROUP BY status) c) AS counts
       FROM session x WHERE x.season_id = $1 ORDER BY x.started_at DESC, x.id LIMIT 500`,
      [id],
    );
    await log(req, "season.read", "season", id);
    const out: SeasonDetail = {
      team: t,
      season: s,
      roster: await seasonRoster(pool, id),
      sessions: sessions.rows.map((r) => ({
        id: r.id, name: r.name, kind: r.kind, opponent: r.opponent, startedAt: r.started_at.toISOString(), endedAt: r.ended_at?.toISOString() ?? null, synthetic: r.synthetic,
        attendance: Object.fromEntries(ATTENDANCE_STATUSES.map((k) => [k, r.counts?.[k] ?? 0])) as Record<AttendanceStatus, number>,
      })),
    };
    return out;
  });

  app.put("/v1/seasons/:id", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(seasonSchema, req.body, reply);
    if (!body) return;
    try {
      const r = await pool.query("UPDATE season SET name = $2, starts_on = $3, ends_on = $4 WHERE id = $1", [id, body.name, body.startsOn, body.endsOn]);
      if (!r.rowCount) return reply.code(404).send({ error: "season_not_found" });
    } catch (e) {
      if (unique(e)) return reply.code(409).send({ error: "season_name_taken" });
      throw e;
    }
    await log(req, "season.update", "season", id);
    return getSeason(pool, id);
  });

  app.delete("/v1/seasons/:id", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    // The season, its roster and the attendance of its sessions, with the audit event (audit #107, #87).
    const done = await tx(pool, async (c) => {
      const se = await c.query("SELECT id FROM season WHERE id = $1 FOR UPDATE", [id]);
      if (!se.rowCount) return false;
      const n = await deleteSeasonRecords(c, [id]);
      await c.query("DELETE FROM season WHERE id = $1", [id]);
      await log(req, "season.delete", "season", id, { sessions: n.sessions, attendanceDeleted: n.attendance }, c);
      return true;
    });
    if (!done) return reply.code(404).send({ error: "season_not_found" });
    return reply.code(204).send();
  });

  // ---- Roster ----

  const rosterCount = async (db: Db, seasonId: string) =>
    Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM roster_entry WHERE season_id = $1", [seasonId])).rows[0]!.n);
  const deviceTaken = (reply: FastifyReply) => reply.code(409).send({ error: "device_already_assigned" });

  // Adds an athlete to the season's roster. A school identifier the organization already knows names the same athlete.
  app.post("/v1/seasons/:id/roster", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    if (!id) return;
    const body = parse(addRosterSchema, req.body, reply);
    if (!body) return;
    const ctxS = await seasonContext(pool, id);
    if (!ctxS) return reply.code(404).send({ error: "season_not_found" });
    try {
      const out = await tx(pool, async (c) => {
        if ((await rosterCount(c, id)) >= L.rosterPerSeason) return { error: "roster_full" as const };
        const existing = await c.query<{ id: string }>("SELECT id FROM roster_athlete WHERE org_id = $1 AND school_ref = $2", [orgOf(req), body.schoolRef]);
        let athleteId = existing.rows[0]?.id;
        if (athleteId) {
          await c.query("UPDATE roster_athlete SET display_name = $2, updated_at = now() WHERE id = $1", [athleteId, body.displayName]);
        } else {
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
        return { athleteId, existed: existing.rows.length > 0 };
      });
      if ("error" in out) return reply.code(409).send({ error: out.error });
      await log(req, "roster.add", "roster_athlete", out.athleteId, { season: id, existing: out.existed });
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
      const have = await seasonRoster(c, id);
      if (have.length + body.count > L.rosterPerSeason) return null;
      const devices = new Set(have.map((e) => e.deviceId));
      const jerseys = new Set(have.map((e) => e.jersey));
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
        await c.query("INSERT INTO roster_athlete (id, org_id, school_ref, display_name, synthetic) VALUES ($1, $2, $3, $4, true)", [
          athleteId, orgOf(req), ref, `Synthetic ${position} ${jersey}`,
        ]);
        await c.query("INSERT INTO roster_entry (season_id, athlete_id, jersey, positions, device_id) VALUES ($1, $2, $3, $4, $5)", [id, athleteId, jersey, [position], device]);
        out.push(athleteId);
      }
      await syncOpenSessions(c, id);
      return out;
    });
    if (!added) return reply.code(409).send({ error: "roster_full" });
    await log(req, "roster.synthetic_fill", "season", id, { count: added.length });
    return reply.code(201).send({ added: added.length, roster: await seasonRoster(pool, id) });
  });

  app.put("/v1/seasons/:id/roster/:athleteId", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    const athleteId = id && param(req, reply, "athleteId");
    if (!id || !athleteId) return;
    const body = parse(updateRosterSchema, req.body, reply);
    if (!body) return;
    try {
      const found = await tx(pool, async (c) => {
        const r = await c.query("UPDATE roster_entry SET jersey = $3, positions = $4, device_id = $5, status = $6 WHERE season_id = $1 AND athlete_id = $2", [
          id, athleteId, body.jersey, body.positions, body.deviceId, body.status,
        ]);
        if (!r.rowCount) return false;
        await c.query("UPDATE roster_athlete SET display_name = $2, updated_at = now() WHERE id = $1", [athleteId, body.displayName]);
        await syncOpenSessions(c, id, athleteId); // finished sessions keep the jersey they had
        return true;
      });
      if (!found) return reply.code(404).send({ error: "not_on_roster" });
    } catch (e) {
      if (unique(e, "roster_entry_season_id_device_id_key")) return deviceTaken(reply);
      throw e;
    }
    await log(req, "roster.update", "roster_athlete", athleteId, { season: id });
    return (await seasonRoster(pool, id)).find((e) => e.athleteId === athleteId);
  });

  // Takes the athlete off this season's roster. Their record, other seasons and session records stay.
  app.delete("/v1/seasons/:id/roster/:athleteId", season("coach"), async (req, reply) => {
    const id = param(req, reply);
    const athleteId = id && param(req, reply, "athleteId");
    if (!id || !athleteId) return;
    const found = await tx(pool, async (c) => {
      const r = await c.query("DELETE FROM roster_entry WHERE season_id = $1 AND athlete_id = $2", [id, athleteId]);
      if (!r.rowCount) return false;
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
      return true;
    });
    if (!found) return reply.code(404).send({ error: "not_on_roster" });
    await log(req, "roster.remove", "roster_athlete", athleteId, { season: id });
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
    const r = await pool.query("DELETE FROM roster_athlete WHERE id = $1", [id]);
    if (!r.rowCount) return reply.code(404).send({ error: "athlete_not_found" });
    await log(req, "athlete.delete", "roster_athlete", id);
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
    const drills: SheetDrill[] = [];
    for (const e of events) {
      if (e.kind === "drill_start") {
        const open = drills.find((d) => d.end === null);
        if (open) open.end = e.t;
        drills.push({ label: e.label ?? "Drill", start: e.t, end: null });
      } else if (e.kind === "drill_end") {
        const open = drills.find((d) => d.end === null);
        if (open) open.end = e.t;
      }
    }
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
    if (body.status === null) await pool.query("DELETE FROM attendance WHERE session_id = $1 AND athlete_id = $2", [id, athleteId]);
    else
      await pool.query(
        `INSERT INTO attendance (session_id, athlete_id, status, recorded_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (session_id, athlete_id) DO UPDATE SET status = EXCLUDED.status, recorded_by = EXCLUDED.recorded_by, recorded_at = now()`,
        [id, athleteId, body.status, authorOf(req.principal)],
      );
    await log(req, "attendance.record", "session", id, { athlete: athleteId, status: body.status });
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
    const n = await pool.query<{ n: string }>("SELECT count(*) AS n FROM session_note WHERE session_id = $1", [id]);
    if (Number(n.rows[0]!.n) >= L.notesPerSession) return reply.code(409).send({ error: "too_many_notes" });
    const r = await pool.query<{ id: string; created_at: Date }>(
      "INSERT INTO session_note (session_id, athlete_id, body, author) VALUES ($1, $2, $3, $4) RETURNING id, created_at",
      [id, body.athleteId, body.body, authorOf(memberOf(req))],
    );
    const note: SessionNote = { id: String(r.rows[0]!.id), athleteId: body.athleteId, body: body.body, author: authorOf(req.principal), createdAt: r.rows[0]!.created_at.toISOString() };
    await log(req, "note.create", "session", id, { note: note.id });
    return reply.code(201).send(note);
  });

  app.delete("/v1/sessions/:id/notes/:noteId", ownedSession("coach"), async (req, reply) => {
    const id = sessionId(req, reply);
    if (!id) return;
    const noteId = (req.params as { noteId: string }).noteId;
    if (!/^[0-9]{1,18}$/.test(noteId)) return reply.code(400).send({ error: "invalid_note_id" });
    const r = await pool.query("DELETE FROM session_note WHERE id = $1 AND session_id = $2", [noteId, id]);
    if (!r.rowCount) return reply.code(404).send({ error: "note_not_found" });
    await log(req, "note.delete", "session", id, { note: noteId });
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
    const received = now();
    const t = body.t === undefined ? received : new Date(body.t);
    if (t.getTime() - received.getTime() > MAX_CLOCK_AHEAD_MS) return reply.code(422).send({ error: "time_in_future" });
    const n = await pool.query<{ n: string }>("SELECT count(*) AS n FROM substitution WHERE session_id = $1", [id]);
    if (Number(n.rows[0]!.n) >= L.substitutionsPerSession) return reply.code(409).send({ error: "too_many_substitutions" });
    const r = await pool.query<{ id: string; created_at: Date }>(
      "INSERT INTO substitution (session_id, t, athlete_in, athlete_out, author) VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at",
      [id, t, body.inAthleteId, body.outAthleteId, authorOf(req.principal)],
    );
    const sub: Substitution = { id: String(r.rows[0]!.id), t: t.toISOString(), inAthleteId: body.inAthleteId, outAthleteId: body.outAthleteId, author: authorOf(req.principal), createdAt: r.rows[0]!.created_at.toISOString() };
    await log(req, "substitution.create", "session", id, { substitution: sub.id });
    return reply.code(201).send(sub);
  });

  app.delete("/v1/sessions/:id/substitutions/:subId", ownedSession("coach"), async (req, reply) => {
    const id = sessionId(req, reply);
    if (!id) return;
    const subId = (req.params as { subId: string }).subId;
    if (!/^[0-9]{1,18}$/.test(subId)) return reply.code(400).send({ error: "invalid_substitution_id" });
    const r = await pool.query("DELETE FROM substitution WHERE id = $1 AND session_id = $2", [subId, id]);
    if (!r.rowCount) return reply.code(404).send({ error: "substitution_not_found" });
    await log(req, "substitution.delete", "session", id, { substitution: subId });
    return reply.code(204).send();
  });
}
