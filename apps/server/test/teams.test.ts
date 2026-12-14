import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { RosterEntry, SeasonDetail, SessionSheet } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { migrate } from "../src/migrate";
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

/** Audit #106 / #107: a fresh organization each, so the earlier describes' state does not matter. */
const base = { synthetic: true, field: SYNTHETIC_DEMO_FIELD };
async function seasonWith(o: TestOrg, name: string, athletes: { ref: string; name: string; jersey?: string; deviceId?: string }[]) {
  const t = (await call("POST", "/v1/teams", o.coach, { name, synthetic: true })).json().id as string;
  const se = (await call("POST", `/v1/teams/${t}/seasons`, o.coach, { name: "Fall", startsOn: "2026-08-10" })).json().id as string;
  const ids: string[] = [];
  for (const a of athletes) {
    const r = await call("POST", `/v1/seasons/${se}/roster`, o.coach, { schoolRef: a.ref, displayName: a.name, jersey: a.jersey ?? null, ...(a.deviceId ? { deviceId: a.deviceId } : {}) });
    expect(r.statusCode).toBe(201);
    ids.push(r.json().athleteId);
  }
  return { teamId: t, seasonId: se, ids };
}
const startSession = async (o: TestOrg, seasonId: string, kind: "practice" | "game", name: string) => {
  const r = await call("POST", "/v1/sessions", o.coach, { ...base, name, seasonId, kind, ...(kind === "game" ? { opponent: "Synthetic Rivals" } : {}) });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
};
const sheetOf = async (o: TestOrg, id: string) => (await call("GET", `/v1/sessions/${id}/sheet`, o.viewer)).json() as SessionSheet;
const seasonCounts = async (o: TestOrg, seasonId: string, sessionId: string) =>
  ((await call("GET", `/v1/seasons/${seasonId}`, o.viewer)).json() as SeasonDetail).sessions.find((x) => x.id === sessionId)!.attendance;

describe("a session's record keeps its participants when the roster changes (audit #106)", () => {
  let o: TestOrg;
  beforeAll(async () => {
    o = await makeOrg(pool, "Participants");
  });

  it("after a game, removing a member keeps totals, labels and corrections; a new member is not counted", async () => {
    const { seasonId: se, ids: [a, b] } = await seasonWith(o, "Removal", [{ ref: "P-1", name: "Synthetic Removed", jersey: "21", deviceId: "phantom-01" }, { ref: "P-2", name: "Synthetic Stays", jersey: "22" }]);
    const game = await startSession(o, se!, "game", "Week 1");
    expect((await call("POST", `/v1/sessions/${game}/devices`, o.coach, device("phantom-01"))).json().athleteId).toBe(a);
    expect((await call("PUT", `/v1/sessions/${game}/attendance/${a}`, o.coach, { status: "present" })).statusCode).toBe(200);
    expect((await call("POST", `/v1/sessions/${game}/notes`, o.coach, { athleteId: a, body: "Synthetic note." })).statusCode).toBe(201);
    expect((await call("POST", `/v1/sessions/${game}/substitutions`, o.coach, { inAthleteId: a, outAthleteId: b })).statusCode).toBe(201);
    await call("POST", `/v1/sessions/${game}/end`, o.coach);

    // After the game: one member leaves the roster, another joins, and the leaving member's jersey changed before.
    expect((await call("DELETE", `/v1/seasons/${se}/roster/${a}`, o.coach)).statusCode).toBe(204);
    const c = (await call("POST", `/v1/seasons/${se}/roster`, o.coach, { schoolRef: "P-3", displayName: "Synthetic Newcomer", jersey: "23" })).json().athleteId as string;
    await call("PUT", `/v1/seasons/${se}/roster/${b}`, o.coach, { displayName: "Synthetic Stays", jersey: "99", positions: [], deviceId: null, status: "active" });

    const sheet = await sheetOf(o, game);
    expect(sheet.roster.map((e) => [e.athleteId, e.jersey, e.onRoster])).toEqual([[a, "21", false], [b, "22", true]]);
    expect(sheet.attendance).toEqual({ [a!]: "present" });
    expect(sheet.notInSession.map((e) => e.athleteId)).toEqual([c]);
    expect(await seasonCounts(o, se!, game)).toEqual({ present: 1, late: 0, excused: 0, absent: 0 });
    // The removed member's attendance can still be corrected; the newcomer's cannot be recorded silently.
    expect((await call("PUT", `/v1/sessions/${game}/attendance/${a}`, o.coach, { status: "late" })).statusCode).toBe(200);
    expect((await call("PUT", `/v1/sessions/${game}/attendance/${c}`, o.coach, { status: "present" })).json().error).toBe("not_on_roster");
    expect((await sheetOf(o, game)).attendance).toEqual({ [a!]: "late" });
  });

  it("adds a later member to a finished session only explicitly, audited; a running session follows the roster", async () => {
    const { seasonId: se, ids: [a] } = await seasonWith(o, "Late adds", [{ ref: "L-1", name: "Synthetic First", jersey: "5" }]);
    const practice = await startSession(o, se!, "practice", "Running");
    const game = await startSession(o, se!, "game", "Finished");
    await call("POST", `/v1/sessions/${game}/end`, o.coach);
    const c = (await call("POST", `/v1/seasons/${se}/roster`, o.coach, { schoolRef: "L-2", displayName: "Synthetic Later", jersey: "6" })).json().athleteId as string;
    // The running practice includes the new member; the finished game does not.
    expect((await sheetOf(o, practice)).roster.map((e) => e.athleteId)).toEqual([a, c]);
    expect((await sheetOf(o, game)).roster.map((e) => e.athleteId)).toEqual([a]);
    expect((await call("POST", `/v1/sessions/${game}/participants/${c}`, o.viewer)).statusCode).toBe(403);
    expect((await call("POST", `/v1/sessions/${game}/participants/ra_nobody`, o.coach)).json().error).toBe("not_on_roster");
    const add = await call("POST", `/v1/sessions/${game}/participants/${c}`, o.coach);
    expect(add.statusCode).toBe(201);
    expect(add.json()).toMatchObject({ athleteId: c, late: true, onRoster: true });
    expect((await call("POST", `/v1/sessions/${game}/participants/${c}`, o.coach)).statusCode).toBe(200);
    expect((await call("PUT", `/v1/sessions/${game}/attendance/${c}`, o.coach, { status: "present" })).statusCode).toBe(200);
    expect(await auditRows(o.orgId, "participant.add")).toEqual([{ target_id: game, detail: { athlete: c } }]);
    // Removing someone from the roster while a session runs drops them there only if nothing was recorded about them.
    await call("PUT", `/v1/sessions/${practice}/attendance/${a}`, o.coach, { status: "present" });
    await call("DELETE", `/v1/seasons/${se}/roster/${a}`, o.coach);
    await call("DELETE", `/v1/seasons/${se}/roster/${c}`, o.coach);
    expect((await sheetOf(o, practice)).roster.map((e) => [e.athleteId, e.onRoster])).toEqual([[a, false]]);
  });

  it("keeps the session's members and labels when someone rejoins, and allows duplicate numbers", async () => {
    const { seasonId: se, ids: [a, b] } = await seasonWith(o, "Rejoin", [{ ref: "R-1", name: "Synthetic Twin A", jersey: "8" }, { ref: "R-2", name: "Synthetic Twin B", jersey: "8" }]);
    const game = await startSession(o, se!, "game", "Week 2");
    await call("PUT", `/v1/sessions/${game}/attendance/${a}`, o.coach, { status: "present" });
    await call("PUT", `/v1/sessions/${game}/attendance/${b}`, o.coach, { status: "absent" });
    await call("POST", `/v1/sessions/${game}/end`, o.coach);
    await call("DELETE", `/v1/seasons/${se}/roster/${a}`, o.coach);
    const again = await call("POST", `/v1/seasons/${se}/roster`, o.coach, { schoolRef: "R-1", displayName: "Synthetic Twin A", jersey: "44" });
    expect(again.json().athleteId).toBe(a);
    const sheet = await sheetOf(o, game);
    expect(sheet.roster.map((e) => [e.athleteId, e.jersey, e.onRoster, e.late])).toEqual([[a, "8", true, false], [b, "8", true, false]]);
    expect(sheet.notInSession).toEqual([]);
    expect(await seasonCounts(o, se!, game)).toEqual({ present: 1, late: 0, excused: 0, absent: 1 });
  });

  it("still deletes everything about an athlete when an administrator deletes their record", async () => {
    const { seasonId: se, ids: [a, b] } = await seasonWith(o, "Erase", [{ ref: "E-1", name: "Synthetic Erased", jersey: "1" }, { ref: "E-2", name: "Synthetic Kept", jersey: "2" }]);
    const game = await startSession(o, se!, "game", "Week 3");
    await call("PUT", `/v1/sessions/${game}/attendance/${a}`, o.coach, { status: "present" });
    await call("POST", `/v1/sessions/${game}/end`, o.coach);
    await call("DELETE", `/v1/seasons/${se}/roster/${a}`, o.coach);
    expect((await call("DELETE", `/v1/roster-athletes/${a}`, o.admin)).statusCode).toBe(204);
    const sheet = await sheetOf(o, game);
    expect(sheet.roster.map((e) => e.athleteId)).toEqual([b]);
    expect(sheet.attendance).toEqual({});
    expect((await pool.query("SELECT 1 FROM session_participant WHERE athlete_id = $1", [a])).rowCount).toBe(0);
  });
});

describe("deleting a team or a season deletes the attendance of its sessions (audit #107)", () => {
  let o: TestOrg;
  const failAudit = async (action: string | null) => {
    await pool.query("CREATE TABLE IF NOT EXISTS audit_fail (action text PRIMARY KEY)");
    await pool.query(`CREATE OR REPLACE FUNCTION audit_fail_fn() RETURNS trigger AS $$
      BEGIN IF EXISTS (SELECT 1 FROM audit_fail WHERE action = NEW.action) THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await pool.query("DROP TRIGGER IF EXISTS audit_fail_tr ON audit_event");
    await pool.query("CREATE TRIGGER audit_fail_tr BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION audit_fail_fn()");
    await pool.query("DELETE FROM audit_fail");
    if (action) await pool.query("INSERT INTO audit_fail (action) VALUES ($1)", [action]);
  };
  beforeAll(async () => {
    o = await makeOrg(pool, "Deletions");
  });
  afterAll(async () => {
    await pool.query("DROP TRIGGER IF EXISTS audit_fail_tr ON audit_event");
  });
  const count = async (sql: string, args: unknown[]) => (await pool.query(sql, args)).rowCount;
  /** A season with one athlete, a finished game with attendance, a note, a substitution and one telemetry row. */
  async function populated(name: string) {
    const { teamId: t, seasonId: se, ids: [a] } = await seasonWith(o, name, [{ ref: `${name}-1`, name: "Synthetic Player", jersey: "3" }]);
    const game = await startSession(o, se!, "game", `${name} game`);
    await call("PUT", `/v1/sessions/${game}/attendance/${a}`, o.coach, { status: "present" });
    await call("POST", `/v1/sessions/${game}/notes`, o.coach, { athleteId: a, body: "Synthetic note." });
    await call("POST", `/v1/sessions/${game}/substitutions`, o.coach, { inAthleteId: a });
    expect((await call("POST", `/v1/sessions/${game}/devices`, o.coach, device("dev-x"))).statusCode).toBe(201);
    await pool.query(
      "INSERT INTO telemetry_sample (session_id, device_id, seq, device_time, received_at, source, synthetic) VALUES ($1, 'dev-x', 0, now(), now(), '{}', true)",
      [game],
    );
    await call("POST", `/v1/sessions/${game}/end`, o.coach);
    return { teamId: t, seasonId: se!, athleteId: a!, game };
  }
  const kept = async (game: string) => ({
    session: await count("SELECT 1 FROM session WHERE id = $1 AND season_id IS NULL", [game]),
    telemetry: await count("SELECT 1 FROM telemetry_sample WHERE session_id = $1", [game]),
    notes: await count("SELECT 1 FROM session_note WHERE session_id = $1", [game]),
    substitutions: await count("SELECT 1 FROM substitution WHERE session_id = $1", [game]),
  });

  it("deleting a team: its sessions' attendance goes, the sessions and their telemetry stay, another team is unchanged", async () => {
    const x = await populated("TeamGone");
    const y = await populated("TeamStays");
    expect((await call("DELETE", `/v1/teams/${x.teamId}`, o.coach)).statusCode).toBe(204);
    expect(await count("SELECT 1 FROM attendance WHERE session_id = $1", [x.game])).toBe(0);
    expect(await kept(x.game)).toEqual({ session: 1, telemetry: 1, notes: 1, substitutions: 1 });
    const sheet = await sheetOf(o, x.game);
    expect(sheet).toMatchObject({ season: null, roster: [], attendance: {} });
    expect((await sheetOf(o, y.game)).attendance).toEqual({ [y.athleteId]: "present" });
    expect((await auditRows(o.orgId, "team.delete")).at(-1)).toEqual({ target_id: x.teamId, detail: { seasons: 1, sessions: 1, attendanceDeleted: 1 } });
  });

  it("deleting a season directly does the same, and leaves the team's other season alone", async () => {
    const x = await populated("SeasonGone");
    const other = (await call("POST", `/v1/teams/${x.teamId}/seasons`, o.coach, { name: "Spring", startsOn: "2027-03-01" })).json().id as string;
    const b = (await call("POST", `/v1/seasons/${other}/roster`, o.coach, { schoolRef: "SG-2", displayName: "Synthetic Spring" })).json().athleteId as string;
    const spring = await startSession(o, other, "practice", "Spring practice");
    await call("PUT", `/v1/sessions/${spring}/attendance/${b}`, o.coach, { status: "excused" });
    expect((await call("DELETE", `/v1/seasons/${x.seasonId}`, o.coach)).statusCode).toBe(204);
    expect(await count("SELECT 1 FROM attendance WHERE session_id = $1", [x.game])).toBe(0);
    expect(await kept(x.game)).toEqual({ session: 1, telemetry: 1, notes: 1, substitutions: 1 });
    expect((await sheetOf(o, x.game)).attendance).toEqual({});
    expect((await sheetOf(o, spring)).attendance).toEqual({ [b]: "excused" });
    expect((await auditRows(o.orgId, "season.delete")).at(-1)).toEqual({ target_id: x.seasonId, detail: { sessions: 1, attendanceDeleted: 1 } });
  });

  it("rolls back the whole deletion when its audit event cannot be written", async () => {
    const x = await populated("Rollback");
    for (const [action, url] of [["season.delete", `/v1/seasons/${x.seasonId}`], ["team.delete", `/v1/teams/${x.teamId}`]] as const) {
      await failAudit(action);
      expect((await call("DELETE", url, o.coach)).statusCode).toBe(500);
      await failAudit(null);
      expect(await count("SELECT 1 FROM session WHERE id = $1 AND season_id = $2", [x.game, x.seasonId])).toBe(1);
      expect((await sheetOf(o, x.game)).attendance).toEqual({ [x.athleteId]: "present" });
      expect((await sheetOf(o, x.game)).roster.map((e) => e.athleteId)).toEqual([x.athleteId]);
    }
    expect((await call("DELETE", `/v1/teams/${x.teamId}`, o.coach)).statusCode).toBe(204);
  });
});

describe("migration 012 on an existing install (audit #106, #107)", () => {
  it("fills participants from what is known and deletes attendance a team or season deletion left behind", async () => {
    const o = await makeOrg(pool, "Upgrade");
    const { teamId: t, seasonId: se, ids: [a] } = await seasonWith(o, "Upgrade", [{ ref: "U-1", name: "Synthetic Before", jersey: "4" }]);
    const game = await startSession(o, se!, "game", "Old game");
    await call("PUT", `/v1/sessions/${game}/attendance/${a}`, o.coach, { status: "present" });
    await call("POST", `/v1/sessions/${game}/end`, o.coach);
    // Joined after the game ended; was named in a note anyway (e.g. by an earlier version).
    const late = (await call("POST", `/v1/seasons/${se}/roster`, o.coach, { schoolRef: "U-2", displayName: "Synthetic After" })).json().athleteId as string;
    const later = (await call("POST", `/v1/seasons/${se}/roster`, o.coach, { schoolRef: "U-3", displayName: "Synthetic Later" })).json().athleteId as string;
    await pool.query("UPDATE roster_entry SET added_at = now() + interval '1 hour' WHERE athlete_id = ANY($1::text[])", [[late, later]]);
    await pool.query("INSERT INTO session_note (session_id, athlete_id, body, author) VALUES ($1, $2, 'Synthetic.', 'test')", [game, late]);
    // A detached attendance record, as a team deletion before this fix left it.
    const gone = (await call("POST", `/v1/teams/${t}/seasons`, o.coach, { name: "Gone", startsOn: "2025-08-10" })).json().id as string;
    await call("POST", `/v1/seasons/${gone}/roster`, o.coach, { schoolRef: "U-1", displayName: "Synthetic Before" });
    const old = await startSession(o, gone, "practice", "Detached");
    await call("PUT", `/v1/sessions/${old}/attendance/${a}`, o.coach, { status: "absent" });
    await pool.query("UPDATE session SET season_id = NULL WHERE id = $1", [old]);
    // Back to the state before migration 012, then upgrade.
    await pool.query("DROP TABLE session_participant; DELETE FROM schema_migration WHERE name = '012_session_participants.sql'");
    expect(await migrate(pool)).toEqual(["012_session_participants.sql"]);
    const parts = await pool.query<{ athlete_id: string; source: string }>("SELECT athlete_id, source FROM session_participant WHERE session_id = $1 ORDER BY source", [game]);
    expect(parts.rows).toEqual([{ athlete_id: late, source: "recorded" }, { athlete_id: a, source: "roster" }]);
    expect((await pool.query("SELECT 1 FROM attendance WHERE session_id = $1", [old])).rowCount).toBe(0);
    expect((await pool.query("SELECT status FROM attendance WHERE session_id = $1", [game])).rows).toEqual([{ status: "present" }]);
  });
});
