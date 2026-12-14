import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { TEAM_LIMITS } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/**
 * Audit #120: team, season, roster, note and substitution limits hold under concurrent writers. Each insert into
 * the guarded table is slowed by a trigger, so without serialization both writers count before either inserts
 * (the interleaving the audit reproduced). Real PostgreSQL, separate connections, synthetic data only.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
let pool: pg.Pool;
let app: FastifyInstance;
let org: TestOrg;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url, max: 20 });
  await resetDb(pool);
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
  org = await makeOrg(pool, "Capacity");
  await pool.query(`CREATE OR REPLACE FUNCTION slow_insert_fn() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$ LANGUAGE plpgsql`);
});
afterEach(async () => {
  for (const t of ["team", "season", "roster_entry", "session_note", "substitution"]) await pool.query(`DROP TRIGGER IF EXISTS slow_insert_tr ON ${t}`);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const slow = (table: string) => pool.query(`CREATE TRIGGER slow_insert_tr BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION slow_insert_fn()`);
const call = (method: "GET" | "POST", u: string, headers: Headers, payload?: unknown): Promise<LightMyRequestResponse> =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
const codes = (rs: LightMyRequestResponse[]) => rs.map((r) => r.statusCode).sort();

let n = 0;
async function season(teamName = `Team ${++n}`) {
  const team = (await call("POST", "/v1/teams", org.coach, { name: teamName, synthetic: true })).json().id as string;
  const s = (await call("POST", `/v1/teams/${team}/seasons`, org.coach, { name: "Fall", startsOn: "2026-08-01" })).json().id as string;
  return { team, season: s };
}
/** Puts `count` synthetic roster entries straight into the database (fast set-up to just under the limit). */
async function fillRoster(seasonId: string, count: number) {
  await pool.query(
    `WITH a AS (INSERT INTO roster_athlete (id, org_id, school_ref, display_name, synthetic)
       SELECT 'cap_' || $1 || '_' || g, $2, 'CAP-' || $1 || '-' || g, 'Synthetic ' || g, true FROM generate_series(1, $3) g RETURNING id)
     INSERT INTO roster_entry (season_id, athlete_id, jersey, positions) SELECT $1, id, NULL, '{}' FROM a`,
    [seasonId, org.orgId, count],
  );
}
const rosterSize = async (seasonId: string) => Number((await pool.query("SELECT count(*) AS n FROM roster_entry WHERE season_id = $1", [seasonId])).rows[0].n);

describe("record limits under concurrent writers (audit #120)", () => {
  it("at 119, two competing roster additions: one succeeds, one is refused, the roster ends at 120, and no athlete is left behind", async () => {
    const { season: s } = await season();
    await fillRoster(s, TEAM_LIMITS.rosterPerSeason - 1);
    await slow("roster_entry");
    const athletesBefore = Number((await pool.query("SELECT count(*) AS n FROM roster_athlete WHERE org_id = $1", [org.orgId])).rows[0].n);
    const rs = await Promise.all(["CAP-X1", "CAP-X2"].map((ref) => call("POST", `/v1/seasons/${s}/roster`, org.coach, { schoolRef: ref, displayName: `Synthetic ${ref}` })));
    expect(codes(rs)).toEqual([201, 409]);
    expect(rs.find((r) => r.statusCode === 409)!.json().error).toBe("roster_full");
    expect(await rosterSize(s)).toBe(TEAM_LIMITS.rosterPerSeason);
    // The refused addition rolled back its new athlete record.
    expect(Number((await pool.query("SELECT count(*) AS n FROM roster_athlete WHERE org_id = $1", [org.orgId])).rows[0].n)).toBe(athletesBefore + 1);
  });

  it("the synthetic fill and a single addition share the same bound", async () => {
    const { season: s } = await season();
    await fillRoster(s, TEAM_LIMITS.rosterPerSeason - 2);
    await slow("roster_entry");
    const rs = await Promise.all([
      call("POST", `/v1/seasons/${s}/roster/synthetic`, org.coach, { count: 2 }),
      call("POST", `/v1/seasons/${s}/roster`, org.coach, { schoolRef: "CAP-Y1", displayName: "Synthetic Y1" }),
    ]);
    expect(codes(rs)).toEqual([201, 409]);
    expect(await rosterSize(s)).toBeLessThanOrEqual(TEAM_LIMITS.rosterPerSeason);
  });

  it("independent seasons do not wait for each other's lock", async () => {
    const a = await season();
    const b = await season();
    await slow("roster_entry");
    const t0 = Date.now();
    const rs = await Promise.all([a.season, b.season].map((s, i) => call("POST", `/v1/seasons/${s}/roster`, org.coach, { schoolRef: `CAP-IND-${i}`, displayName: `Synthetic ind ${i}` })));
    expect(codes(rs)).toEqual([201, 201]);
    // Two slowed inserts (0.3 s each) ran side by side, not one after the other.
    expect(Date.now() - t0).toBeLessThan(550);
  });

  it("notes and substitutions at their limit: one of two concurrent writers succeeds", async () => {
    const { season: s } = await season();
    const athlete = (await call("POST", `/v1/seasons/${s}/roster`, org.coach, { schoolRef: "CAP-SUB", displayName: "Synthetic sub" })).json().athleteId as string;
    const game = (await call("POST", "/v1/sessions", org.coach, { name: "Cap game", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "game", seasonId: s, opponent: "Rival" })).json().id as string;
    await pool.query("INSERT INTO session_note (session_id, athlete_id, body, author) SELECT $1, NULL, 'n' || g, 'set-up' FROM generate_series(1, $2) g", [game, TEAM_LIMITS.notesPerSession - 1]);
    await pool.query("INSERT INTO substitution (session_id, t, athlete_in, athlete_out, author) SELECT $1, now() - interval '1 second', $3, NULL, 'set-up' FROM generate_series(1, $2) g", [game, TEAM_LIMITS.substitutionsPerSession - 1, athlete]);
    await slow("session_note");
    await slow("substitution");
    const notes = await Promise.all([1, 2].map((i) => call("POST", `/v1/sessions/${game}/notes`, org.coach, { body: `race ${i}` })));
    expect(codes(notes)).toEqual([201, 409]);
    const subs = await Promise.all([1, 2].map(() => call("POST", `/v1/sessions/${game}/substitutions`, org.coach, { inAthleteId: athlete })));
    expect(codes(subs)).toEqual([201, 409]);
    const count = async (t: string) => Number((await pool.query(`SELECT count(*) AS n FROM ${t} WHERE session_id = $1`, [game])).rows[0].n);
    expect([await count("session_note"), await count("substitution")]).toEqual([TEAM_LIMITS.notesPerSession, TEAM_LIMITS.substitutionsPerSession]);
  });

  it("seasons per team and teams per organization", async () => {
    const { team } = await season();
    for (let i = 1; i < TEAM_LIMITS.seasonsPerTeam - 1; i++) await pool.query("INSERT INTO season (id, team_id, name, starts_on) VALUES ($1, $2, $3, '2026-01-01')", [`cap_sea_${i}`, team, `Set-up ${i}`]);
    await slow("season");
    const seasons = await Promise.all([1, 2].map((i) => call("POST", `/v1/teams/${team}/seasons`, org.coach, { name: `Race ${i}`, startsOn: "2026-08-01" })));
    expect(codes(seasons)).toEqual([201, 409]);
    expect(Number((await pool.query("SELECT count(*) AS n FROM season WHERE team_id = $1", [team])).rows[0].n)).toBe(TEAM_LIMITS.seasonsPerTeam);

    const have = Number((await pool.query("SELECT count(*) AS n FROM team WHERE org_id = $1", [org.orgId])).rows[0].n);
    for (let i = have; i < TEAM_LIMITS.teams - 1; i++) await pool.query("INSERT INTO team (id, org_id, name, synthetic) VALUES ($1, $2, $3, true)", [`cap_team_${i}`, org.orgId, `Set-up team ${i}`]);
    await slow("team");
    const teams = await Promise.all([1, 2].map((i) => call("POST", "/v1/teams", org.coach, { name: `Race team ${i}`, synthetic: true })));
    expect(codes(teams)).toEqual([201, 409]);
    expect(Number((await pool.query("SELECT count(*) AS n FROM team WHERE org_id = $1", [org.orgId])).rows[0].n)).toBe(TEAM_LIMITS.teams);
  });
});
