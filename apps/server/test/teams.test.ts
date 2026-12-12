import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { RosterEntry, SeasonDetail, SessionSheet } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/** P07-M02: teams, seasons, rosters, device assignments, practices and games, attendance, notes, substitutions. */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";

let pool: pg.Pool;
let app: FastifyInstance;
let org: TestOrg;
let other: TestOrg;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
  org = await makeOrg(pool, "Riverside");
  other = await makeOrg(pool, "Hillcrest");
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown) =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
const device = (deviceId: string, extra: Record<string, unknown> = {}) => ({
  deviceId, athleteId: `sent-${deviceId}`, athleteLabel: `Sent ${deviceId}`, marker: "9", expectedIntervalS: 1, synthetic: true,
  capabilities: { position: true, speed: true, heading: false, hr: false, battery: false }, ...extra,
});
const auditRows = async (orgId: string, action: string) =>
  (await pool.query<{ target_id: string; detail: Record<string, unknown> }>("SELECT target_id, detail FROM audit_event WHERE org_id = $1 AND action = $2 ORDER BY id", [orgId, action])).rows;

let teamId = "";
let seasonId = "";

describe("teams and seasons", () => {
  it("creates synthetic teams only, with unique names per organization", async () => {
    expect((await call("POST", "/v1/teams", org.coach, { name: "Varsity", synthetic: false })).statusCode).toBe(400);
    const t = await call("POST", "/v1/teams", org.coach, { name: " Varsity ", level: "Varsity", synthetic: true });
    expect(t.statusCode).toBe(201);
    expect(t.json()).toMatchObject({ name: "Varsity", level: "Varsity", sport: "american_football", synthetic: true, seasonCount: 0 });
    teamId = t.json().id;
    expect((await call("POST", "/v1/teams", org.coach, { name: "Varsity", synthetic: true })).json().error).toBe("team_name_taken");
    // Another organization may use the same name.
    expect((await call("POST", "/v1/teams", other.coach, { name: "Varsity", synthetic: true })).statusCode).toBe(201);
    expect((await call("POST", "/v1/teams", org.viewer, { name: "JV", synthetic: true })).statusCode).toBe(403);
    expect((await call("GET", "/v1/teams", org.viewer)).json().teams.map((x: { name: string }) => x.name)).toEqual(["Varsity"]);
    const u = await call("PUT", `/v1/teams/${teamId}`, org.coach, { name: "Varsity Football", level: null });
    expect(u.json()).toMatchObject({ name: "Varsity Football", level: null });
  });

  it("adds seasons with dates as given, and refuses a season that ends before it starts", async () => {
    expect((await call("POST", `/v1/teams/${teamId}/seasons`, org.coach, { name: "Fall", startsOn: "2026-08-10", endsOn: "2026-08-01" })).statusCode).toBe(400);
    expect((await call("POST", `/v1/teams/${teamId}/seasons`, org.coach, { name: "Fall", startsOn: "2026-13-01" })).statusCode).toBe(400);
    const s = await call("POST", `/v1/teams/${teamId}/seasons`, org.coach, { name: "Fall 2026", startsOn: "2026-08-10", endsOn: "2026-11-20" });
    expect(s.statusCode).toBe(201);
    expect(s.json()).toMatchObject({ name: "Fall 2026", startsOn: "2026-08-10", endsOn: "2026-11-20", rosterCount: 0, sessionCount: 0 });
    seasonId = s.json().id;
    expect((await call("POST", `/v1/teams/${teamId}/seasons`, org.coach, { name: "Fall 2026", startsOn: "2026-08-10" })).json().error).toBe("season_name_taken");
    const detail = (await call("GET", `/v1/teams/${teamId}`, org.viewer)).json();
    expect(detail.seasons.map((x: { name: string }) => x.name)).toEqual(["Fall 2026"]);
    expect(detail.team.seasonCount).toBe(1);
  });
});

describe("rosters", () => {
  let qb: RosterEntry;

  it("adds athletes by a school-controlled identifier, never an email address", async () => {
    const bad = await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "jo@school.edu", displayName: "Jo" });
    expect(bad.statusCode).toBe(400);
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "S-1", displayName: "Jo", email: "jo@x.org" })).statusCode).toBe(400);
    const r = await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "S-1001", displayName: "Synthetic QB", jersey: "7", positions: ["qb", "P"], deviceId: "phantom-01" });
    expect(r.statusCode).toBe(201);
    qb = r.json();
    expect(qb).toMatchObject({ schoolRef: "S-1001", displayName: "Synthetic QB", jersey: "7", positions: ["QB", "P"], deviceId: "phantom-01", status: "active", synthetic: true });
    expect(qb.athleteId).toMatch(/^ra_/);
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "S-1001", displayName: "Again" })).json().error).toBe("already_on_roster");
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "S-1002", displayName: "B", deviceId: "phantom-01" })).json().error).toBe("device_already_assigned");
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "S-1003", displayName: "C", positions: ["WR", "WR"] })).statusCode).toBe(400);
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.viewer, { schoolRef: "S-1004", displayName: "D" })).statusCode).toBe(403);
  });

  it("keeps one record per school identifier across seasons", async () => {
    const spring = (await call("POST", `/v1/teams/${teamId}/seasons`, org.coach, { name: "Spring 2027", startsOn: "2027-03-01" })).json().id as string;
    const r = await call("POST", `/v1/seasons/${spring}/roster`, org.coach, { schoolRef: "S-1001", displayName: "Synthetic QB", jersey: "1" });
    expect(r.json().athleteId).toBe(qb.athleteId);
    expect((await auditRows(org.orgId, "roster.add")).at(-1)!.detail).toMatchObject({ existing: true, season: spring });
    expect((await call("DELETE", `/v1/seasons/${spring}`, org.coach)).statusCode).toBe(204);
  });

  it("fills a roster with synthetic athletes on free phantom devices and numbers", async () => {
    const r = await call("POST", `/v1/seasons/${seasonId}/roster/synthetic`, org.coach, { count: 4 });
    expect(r.statusCode).toBe(201);
    const roster = r.json().roster as RosterEntry[];
    expect(roster).toHaveLength(5);
    expect(roster.map((e) => e.deviceId).sort()).toEqual(["phantom-01", "phantom-02", "phantom-03", "phantom-04", "phantom-05"]);
    expect(new Set(roster.map((e) => e.jersey)).size).toBe(5);
    expect(roster.every((e) => e.synthetic && e.schoolRef.length > 0)).toBe(true);
    // Ordered by jersey number.
    const nums = roster.map((e) => Number(e.jersey));
    expect(nums).toEqual([...nums].sort((a, b) => a - b));
    expect((await call("POST", `/v1/seasons/${seasonId}/roster/synthetic`, org.coach, { count: 200 })).statusCode).toBe(400);
  });

  it("updates and removes roster entries", async () => {
    const u = await call("PUT", `/v1/seasons/${seasonId}/roster/${qb.athleteId}`, org.coach, { displayName: "Synthetic QB One", jersey: "12", positions: ["QB"], deviceId: "phantom-01", status: "active" });
    expect(u.json()).toMatchObject({ displayName: "Synthetic QB One", jersey: "12" });
    const roster = (await call("GET", `/v1/seasons/${seasonId}`, org.viewer)).json() as SeasonDetail;
    const other = roster.roster.find((e) => e.athleteId !== qb.athleteId)!;
    expect((await call("PUT", `/v1/seasons/${seasonId}/roster/${other.athleteId}`, org.coach, { displayName: "X", jersey: null, positions: [], deviceId: "phantom-01", status: "active" })).json().error).toBe("device_already_assigned");
    expect((await call("PUT", `/v1/seasons/${seasonId}/roster/ra_missing`, org.coach, { displayName: "X", jersey: null, positions: [], deviceId: null, status: "inactive" })).statusCode).toBe(404);
  });
});

describe("practices and games", () => {
  let practice = "";
  let game = "";
  let roster: RosterEntry[] = [];

  it("starts a season's practice and game; refuses another organization's season", async () => {
    const base = { synthetic: true, field: SYNTHETIC_DEMO_FIELD };
    expect((await call("POST", "/v1/sessions", org.coach, { ...base, name: "x", seasonId, kind: "other" })).statusCode).toBe(400);
    expect((await call("POST", "/v1/sessions", org.coach, { ...base, name: "x", kind: "practice", opponent: "Y" })).statusCode).toBe(400);
    expect((await call("POST", "/v1/sessions", other.coach, { ...base, name: "x", seasonId, kind: "practice" })).json().error).toBe("season_not_found");
    const p = await call("POST", "/v1/sessions", org.coach, { ...base, name: "Tuesday practice", seasonId, kind: "practice" });
    expect(p.statusCode).toBe(201);
    expect(p.json()).toMatchObject({ kind: "practice", opponent: null, team: { id: teamId, name: "Varsity Football", seasonId, seasonName: "Fall 2026" } });
    practice = p.json().id;
    const g = await call("POST", "/v1/sessions", org.coach, { ...base, name: "Week 1", seasonId, kind: "game", opponent: "Synthetic Rivals" });
    game = g.json().id;
    expect(g.json()).toMatchObject({ kind: "game", opponent: "Synthetic Rivals" });
    const list = (await call("GET", "/v1/sessions", org.viewer)).json().sessions as { id: string; team: { name: string } | null }[];
    expect(list.find((s) => s.id === game)!.team!.name).toBe("Varsity Football");
    roster = ((await call("GET", `/v1/seasons/${seasonId}`, org.viewer)).json() as SeasonDetail).roster;
  });

  it("binds a registered device to the athlete it is assigned to on the roster", async () => {
    const qb = roster.find((e) => e.deviceId === "phantom-01")!;
    const d = await call("POST", `/v1/sessions/${practice}/devices`, org.coach, device("phantom-01", { team: "Offense", playingPosition: "WR" }));
    expect(d.statusCode).toBe(201);
    expect(d.json()).toMatchObject({ athleteId: qb.athleteId, athleteLabel: qb.displayName, marker: qb.jersey, team: "Varsity Football", playingPosition: "QB" });
    // An unassigned device registers as sent.
    const u = await call("POST", `/v1/sessions/${practice}/devices`, org.coach, device("phantom-99"));
    expect(u.json()).toMatchObject({ athleteId: "sent-phantom-99", athleteLabel: "Sent phantom-99", team: null });
    // An inactive athlete's device is not bound.
    const second = roster.find((e) => e.deviceId === "phantom-02")!;
    await call("PUT", `/v1/seasons/${seasonId}/roster/${second.athleteId}`, org.coach, { displayName: second.displayName, jersey: second.jersey, positions: second.positions, deviceId: "phantom-02", status: "inactive" });
    expect((await call("POST", `/v1/sessions/${practice}/devices`, org.coach, device("phantom-02"))).json().athleteId).toBe("sent-phantom-02");
  });

  it("records attendance, notes and drills on the session sheet; unrecorded attendance stays unrecorded", async () => {
    const [a, b] = roster;
    expect((await call("PUT", `/v1/sessions/${practice}/attendance/${a!.athleteId}`, org.coach, { status: "present" })).statusCode).toBe(200);
    expect((await call("PUT", `/v1/sessions/${practice}/attendance/${b!.athleteId}`, org.coach, { status: "excused" })).statusCode).toBe(200);
    expect((await call("PUT", `/v1/sessions/${practice}/attendance/${b!.athleteId}`, org.coach, { status: "sick" })).statusCode).toBe(400);
    expect((await call("PUT", `/v1/sessions/${practice}/attendance/ra_nobody`, org.coach, { status: "present" })).json().error).toBe("not_on_roster");
    expect((await call("PUT", `/v1/sessions/${practice}/attendance/${a!.athleteId}`, org.viewer, { status: "absent" })).statusCode).toBe(403);
    const note = await call("POST", `/v1/sessions/${practice}/notes`, org.coach, { athleteId: a!.athleteId, body: "Good release on the out route." });
    expect(note.statusCode).toBe(201);
    await call("POST", `/v1/sessions/${practice}/notes`, org.coach, { body: "Wind from the north." });
    await call("POST", `/v1/sessions/${practice}/events`, org.coach, { kind: "drill_start", label: "7-on-7" });
    await call("POST", `/v1/sessions/${practice}/events`, org.coach, { kind: "drill_end" });
    await call("POST", `/v1/sessions/${practice}/events`, org.coach, { kind: "drill_start", label: "Team" });
    // Attendance and notes can still be recorded after the session ends.
    await call("POST", `/v1/sessions/${practice}/end`, org.coach);
    expect((await call("PUT", `/v1/sessions/${practice}/attendance/${b!.athleteId}`, org.coach, { status: null })).json()).toEqual({ athleteId: b!.athleteId, status: null });
    const sheet = (await call("GET", `/v1/sessions/${practice}/sheet`, org.viewer)).json() as SessionSheet;
    expect(sheet.session).toMatchObject({ kind: "practice", synthetic: true });
    expect(sheet.team).toEqual({ id: teamId, name: "Varsity Football" });
    expect(sheet.attendance).toEqual({ [a!.athleteId]: "present" });
    expect(sheet.roster).toHaveLength(5);
    expect(sheet.notes.map((n) => [n.athleteId, n.body])).toEqual([[a!.athleteId, "Good release on the out route."], [null, "Wind from the north."]]);
    expect(sheet.notes[0]!.author).toMatch(/^token: /);
    expect(sheet.drills.map((d) => [d.label, d.end === null])).toEqual([["7-on-7", false], ["Team", true]]);
    expect(sheet.devices[roster.find((e) => e.deviceId === "phantom-01")!.athleteId]).toEqual(["phantom-01"]);
    expect((await call("DELETE", `/v1/sessions/${practice}/notes/${note.json().id}`, org.coach)).statusCode).toBe(204);
    expect((await call("DELETE", `/v1/sessions/${practice}/notes/${note.json().id}`, org.coach)).statusCode).toBe(404);
    const season = (await call("GET", `/v1/seasons/${seasonId}`, org.viewer)).json() as SeasonDetail;
    expect(season.sessions.find((s) => s.id === practice)!.attendance).toEqual({ present: 1, late: 0, excused: 0, absent: 0 });
  });

  it("records substitutions in games only", async () => {
    const [a, b] = roster;
    expect((await call("POST", `/v1/sessions/${practice}/substitutions`, org.coach, { inAthleteId: a!.athleteId })).json().error).toBe("substitutions_need_a_game");
    expect((await call("POST", `/v1/sessions/${game}/substitutions`, org.coach, {})).statusCode).toBe(400);
    expect((await call("POST", `/v1/sessions/${game}/substitutions`, org.coach, { inAthleteId: a!.athleteId, outAthleteId: a!.athleteId })).statusCode).toBe(400);
    expect((await call("POST", `/v1/sessions/${game}/substitutions`, org.coach, { inAthleteId: a!.athleteId, t: new Date(Date.now() + 3_600_000).toISOString() })).json().error).toBe("time_in_future");
    const s = await call("POST", `/v1/sessions/${game}/substitutions`, org.coach, { inAthleteId: a!.athleteId, outAthleteId: b!.athleteId, t: "2026-09-04T19:30:00Z" });
    expect(s.statusCode).toBe(201);
    expect(s.json()).toMatchObject({ t: "2026-09-04T19:30:00.000Z", inAthleteId: a!.athleteId, outAthleteId: b!.athleteId });
    expect((await call("GET", `/v1/sessions/${game}/sheet`, org.viewer)).json().substitutions).toHaveLength(1);
    expect((await call("DELETE", `/v1/sessions/${game}/substitutions/${s.json().id}`, org.coach)).statusCode).toBe(204);
  });

  it("needs a season for attendance", async () => {
    const plain = (await call("POST", "/v1/sessions", org.coach, { name: "Demo", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json();
    expect(plain).toMatchObject({ kind: "other", team: null });
    expect((await call("PUT", `/v1/sessions/${plain.id}/attendance/${roster[0]!.athleteId}`, org.coach, { status: "present" })).json().error).toBe("session_has_no_season");
    const sheet = (await call("GET", `/v1/sessions/${plain.id}/sheet`, org.viewer)).json() as SessionSheet;
    expect(sheet).toMatchObject({ team: null, season: null, roster: [] });
  });

  it("lets only an administrator delete an athlete's record, which removes their roster places and session records", async () => {
    const a = roster[0]!;
    expect((await call("DELETE", `/v1/roster-athletes/${a.athleteId}`, org.coach)).statusCode).toBe(403);
    expect((await call("DELETE", `/v1/roster-athletes/${a.athleteId}`, org.admin)).statusCode).toBe(204);
    const sheet = (await call("GET", `/v1/sessions/${practice}/sheet`, org.viewer)).json() as SessionSheet;
    expect(sheet.attendance).toEqual({});
    expect(sheet.roster.some((e) => e.athleteId === a.athleteId)).toBe(false);
    expect((await pool.query("SELECT 1 FROM session_note WHERE athlete_id = $1", [a.athleteId])).rowCount).toBe(0);
  });

  it("audits changes and reads of rosters and sheets, without athletes' names or identifiers", async () => {
    for (const action of ["team.create", "season.create", "roster.add", "roster.synthetic_fill", "season.read", "sheet.read", "attendance.record", "note.create", "substitution.create", "athlete.delete"]) {
      expect((await auditRows(org.orgId, action)).length, action).toBeGreaterThan(0);
    }
    const all = JSON.stringify((await pool.query("SELECT * FROM audit_event WHERE org_id = $1", [org.orgId])).rows);
    for (const s of ["Synthetic QB", "S-1001", "Good release", "Wind from the north"]) expect(all.includes(s), s).toBe(false);
  });

  it("keeps sessions when their team is deleted", async () => {
    expect((await call("DELETE", `/v1/teams/${teamId}`, org.coach)).statusCode).toBe(204);
    const s = (await call("GET", `/v1/sessions/${game}`, org.viewer)).json().session;
    expect(s).toMatchObject({ kind: "game", opponent: "Synthetic Rivals", team: null });
    expect((await call("GET", `/v1/teams/${teamId}`, org.viewer)).statusCode).toBe(404);
  });
});
