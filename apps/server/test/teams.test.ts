import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { RosterEntry, SeasonDetail, SessionSheet } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { migrate } from "../src/migrate";
import { failAudit, makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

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

const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown): Promise<LightMyRequestResponse> =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
const device = (deviceId: string, extra: Record<string, unknown> = {}) => ({
  deviceId, athleteId: `sent-${deviceId}`, athleteLabel: `Sent ${deviceId}`, marker: "9", expectedIntervalS: 1, synthetic: true,
  capabilities: { position: true, speed: true, heading: false, hr: false, battery: false }, ...extra,
});
/** Deletes a team or season at the revision it has now (audit #112: the revision the coach reviewed). */
const revisionOf = async (kind: "teams" | "seasons", id: string, h: Headers): Promise<string> => {
  const r = (await call("GET", `/v1/${kind}/${id}`, h)).json();
  return (kind === "teams" ? r.team?.revision : r.season?.revision) ?? "0000000000000000";
};
const deleteAt = async (kind: "teams" | "seasons", id: string, h: Headers): Promise<LightMyRequestResponse> => call("DELETE", `/v1/${kind}/${id}?revision=${await revisionOf(kind, id, h)}`, h);
const entryOf = async (se: string, a: string, h: Headers): Promise<RosterEntry | undefined> => ((await call("GET", `/v1/seasons/${se}`, h)).json() as SeasonDetail).roster?.find((e) => e.athleteId === a);
/** Updates a roster entry from its current version (audit #109), renaming deliberately when the name differs (audit #111). */
const putRoster = async (se: string, a: string, h: Headers, body: Record<string, unknown>): Promise<LightMyRequestResponse> => {
  const e = await entryOf(se, a, h);
  return call("PUT", `/v1/seasons/${se}/roster/${a}`, h, { version: e?.version ?? 1, athleteVersion: e?.athleteVersion ?? 1, ...body });
};
const removeRoster = async (se: string, a: string, h: Headers): Promise<LightMyRequestResponse> => call("DELETE", `/v1/seasons/${se}/roster/${a}?version=${(await entryOf(se, a, h))?.version ?? 1}`, h);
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
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "S-1001", displayName: "Synthetic QB" })).json().error).toBe("already_on_roster");
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "S-1002", displayName: "B", deviceId: "phantom-01" })).json().error).toBe("device_already_assigned");
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.coach, { schoolRef: "S-1003", displayName: "C", positions: ["WR", "WR"] })).statusCode).toBe(400);
    expect((await call("POST", `/v1/seasons/${seasonId}/roster`, org.viewer, { schoolRef: "S-1004", displayName: "D" })).statusCode).toBe(403);
  });

  it("keeps one record per school identifier across seasons", async () => {
    const spring = (await call("POST", `/v1/teams/${teamId}/seasons`, org.coach, { name: "Spring 2027", startsOn: "2027-03-01" })).json().id as string;
    const r = await call("POST", `/v1/seasons/${spring}/roster`, org.coach, { schoolRef: "S-1001", displayName: "Synthetic QB", jersey: "1" });
    expect(r.json().athleteId).toBe(qb.athleteId);
    expect((await auditRows(org.orgId, "roster.add")).at(-1)!.detail).toMatchObject({ existing: true, season: spring });
    expect((await deleteAt("seasons", spring, org.coach)).statusCode).toBe(204);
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

  it("a fill past 100 athletes repeats numbers but never a name (audit #114)", async () => {
    const big = (await call("POST", `/v1/teams/${teamId}/seasons`, org.coach, { name: "Big fill", startsOn: "2027-08-01" })).json().id as string;
    for (const count of [60, 59]) expect((await call("POST", `/v1/seasons/${big}/roster/synthetic`, org.coach, { count })).statusCode).toBe(201);
    const roster = (await call("GET", `/v1/seasons/${big}`, org.viewer)).json().roster as RosterEntry[];
    expect(roster).toHaveLength(119);
    expect(new Set(roster.map((e) => e.jersey)).size).toBeLessThan(119); // repeated numbers stay allowed
    expect(new Set(roster.map((e) => e.displayName.toLowerCase())).size).toBe(119);
    expect((await deleteAt("seasons", big, org.coach)).statusCode).toBe(204);
  });

  it("updates and removes roster entries", async () => {
    const u = await putRoster(seasonId, qb.athleteId, org.coach, { displayName: "Synthetic QB One", jersey: "12", positions: ["QB"], deviceId: "phantom-01", status: "active" });
    expect(u.json()).toMatchObject({ displayName: "Synthetic QB One", jersey: "12" });
    const roster = (await call("GET", `/v1/seasons/${seasonId}`, org.viewer)).json() as SeasonDetail;
    const other = roster.roster.find((e) => e.athleteId !== qb.athleteId)!;
    expect((await putRoster(seasonId, other.athleteId, org.coach, { displayName: "X", jersey: null, positions: [], deviceId: "phantom-01", status: "active" })).json().error).toBe("device_already_assigned");
    expect((await putRoster(seasonId, "ra_missing", org.coach, { displayName: "X", jersey: null, positions: [], deviceId: null, status: "inactive" })).statusCode).toBe(404);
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
    await putRoster(seasonId, second.athleteId, org.coach, { displayName: second.displayName, jersey: second.jersey, positions: second.positions, deviceId: "phantom-02", status: "inactive" });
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
    // Audit #123: the session has ended, so the last drill ended with it (not "ongoing"), as in the metrics windows.
    expect(sheet.drills.map((d) => [d.label, d.end === null, d.endedBy])).toEqual([["7-on-7", false, "drill_end"], ["Team", false, "session_end"]]);
    expect(sheet.drills[1]!.end).toBe(sheet.session.endedAt);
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
    // Within the game (it started moments ago; audit #113 refuses times outside it, see teams-records.test.ts).
    const inGame = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
    const s = await call("POST", `/v1/sessions/${game}/substitutions`, org.coach, { inAthleteId: a!.athleteId, outAthleteId: b!.athleteId, t: inGame });
    expect(s.statusCode).toBe(201);
    expect(s.json()).toMatchObject({ t: inGame, inAthleteId: a!.athleteId, outAthleteId: b!.athleteId });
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
    expect((await deleteAt("teams", teamId, org.coach)).statusCode).toBe(204);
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
    expect((await removeRoster(se!, a!, o.coach)).statusCode).toBe(204);
    const c = (await call("POST", `/v1/seasons/${se}/roster`, o.coach, { schoolRef: "P-3", displayName: "Synthetic Newcomer", jersey: "23" })).json().athleteId as string;
    await putRoster(se!, b!, o.coach, { displayName: "Synthetic Stays", jersey: "99", positions: [], deviceId: null, status: "active" });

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
    await removeRoster(se!, a!, o.coach);
    await removeRoster(se, c, o.coach);
    expect((await sheetOf(o, practice)).roster.map((e) => [e.athleteId, e.onRoster])).toEqual([[a, false]]);
  });

  it("keeps the session's members and labels when someone rejoins, and allows duplicate numbers", async () => {
    const { seasonId: se, ids: [a, b] } = await seasonWith(o, "Rejoin", [{ ref: "R-1", name: "Synthetic Twin A", jersey: "8" }, { ref: "R-2", name: "Synthetic Twin B", jersey: "8" }]);
    const game = await startSession(o, se!, "game", "Week 2");
    await call("PUT", `/v1/sessions/${game}/attendance/${a}`, o.coach, { status: "present" });
    await call("PUT", `/v1/sessions/${game}/attendance/${b}`, o.coach, { status: "absent" });
    await call("POST", `/v1/sessions/${game}/end`, o.coach);
    await removeRoster(se!, a!, o.coach);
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
    await removeRoster(se!, a!, o.coach);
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
    expect((await deleteAt("teams", x.teamId, o.coach)).statusCode).toBe(204);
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
    expect((await deleteAt("seasons", x.seasonId, o.coach)).statusCode).toBe(204);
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
      const [kind, id] = url.split("/").slice(2) as ["teams" | "seasons", string];
      expect((await deleteAt(kind, id, o.coach)).statusCode).toBe(500);
      await failAudit(null);
      expect(await count("SELECT 1 FROM session WHERE id = $1 AND season_id = $2", [x.game, x.seasonId])).toBe(1);
      expect((await sheetOf(o, x.game)).attendance).toEqual({ [x.athleteId]: "present" });
      expect((await sheetOf(o, x.game)).roster.map((e) => e.athleteId)).toEqual([x.athleteId]);
    }
    expect((await deleteAt("teams", x.teamId, o.coach)).statusCode).toBe(204);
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

describe("concurrent roster edits keep the newer change (audit #109)", () => {
  let o: TestOrg;
  beforeAll(async () => {
    o = await makeOrg(pool, "Concurrent rosters");
  });
  const edit = (se: string, a: string, body: Record<string, unknown>) => call("PUT", `/v1/seasons/${se}/roster/${a}`, o.coach, body);

  it("a stale jersey edit cannot restore an older device or status, and registration follows the newer assignment", async () => {
    const { seasonId: se, ids: [a] } = await seasonWith(o, "Stale jersey", [{ ref: "C-1", name: "Synthetic Device", jersey: "5", deviceId: "dev1" }]);
    const seen = (await entryOf(se, a!, o.coach))!; // editor 1 opens the row
    const other = await edit(se, a!, { version: seen.version, jersey: "5", positions: [], deviceId: "dev3", status: "inactive" }); // editor 2
    expect(other.statusCode).toBe(200);
    const stale = await edit(se, a!, { version: seen.version, jersey: "9", positions: [], deviceId: "dev1", status: "active" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "roster_changed", current: { deviceId: "dev3", status: "inactive", jersey: "5" } });
    expect(await entryOf(se, a!, o.coach)).toMatchObject({ deviceId: "dev3", status: "inactive", jersey: "5" });
    // Registration honours the acknowledged assignment: dev1 is no longer theirs, dev3 is not bound while inactive.
    const game = await startSession(o, se, "practice", "After the edits");
    expect((await call("POST", `/v1/sessions/${game}/devices`, o.coach, device("dev1"))).json().athleteId).toBe("sent-dev1");
    expect((await call("POST", `/v1/sessions/${game}/devices`, o.coach, device("dev3"))).json().athleteId).toBe("sent-dev3");
    // The coach reviews the current row and saves the jersey deliberately on top of it.
    const now = stale.json().current as RosterEntry;
    expect((await edit(se, a!, { version: now.version, jersey: "9", positions: [], deviceId: now.deviceId, status: "active" })).json()).toMatchObject({ jersey: "9", deviceId: "dev3", status: "active" });
    const game2 = await startSession(o, se, "practice", "Active again");
    expect((await call("POST", `/v1/sessions/${game2}/devices`, o.coach, device("dev3"))).json().athleteId).toBe(a);
  });

  it("two editors saving from the same version at once: exactly one wins", async () => {
    const { seasonId: se, ids: [a] } = await seasonWith(o, "Race", [{ ref: "C-2", name: "Synthetic Race", jersey: "1" }]);
    const v = (await entryOf(se, a!, o.coach))!.version;
    const results = await Promise.all([
      edit(se, a!, { version: v, jersey: "2", positions: [], deviceId: null, status: "active" }),
      edit(se, a!, { version: v, jersey: "3", positions: [], deviceId: "devx", status: "inactive" }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.statusCode === 200)!.json() as RosterEntry;
    expect(await entryOf(se, a!, o.coach)).toMatchObject({ jersey: winner.jersey, deviceId: winner.deviceId, status: winner.status });
  });

  it("a stale removal keeps a changed entry; an entry removed and added again never matches an old version", async () => {
    const { seasonId: se, ids: [a] } = await seasonWith(o, "Removal race", [{ ref: "C-3", name: "Synthetic Removal", jersey: "4" }]);
    const old = (await entryOf(se, a!, o.coach))!.version;
    await edit(se, a!, { version: old, jersey: "40", positions: [], deviceId: null, status: "active" });
    const stale = await call("DELETE", `/v1/seasons/${se}/roster/${a}?version=${old}`, o.coach);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "roster_changed", current: { jersey: "40" } });
    expect((await call("DELETE", `/v1/seasons/${se}/roster/${a}`, o.coach)).statusCode).toBe(400); // the version is required
    const cur = (await entryOf(se, a!, o.coach))!.version;
    expect((await call("DELETE", `/v1/seasons/${se}/roster/${a}?version=${cur}`, o.coach)).statusCode).toBe(204);
    expect((await call("POST", `/v1/seasons/${se}/roster`, o.coach, { schoolRef: "C-3", displayName: "Synthetic Removal", jersey: "7" })).statusCode).toBe(201);
    const again = (await entryOf(se, a!, o.coach))!;
    expect([old, cur]).not.toContain(again.version);
    expect((await edit(se, a!, { version: cur, jersey: "8", positions: [], deviceId: null, status: "active" })).statusCode).toBe(409);
    expect((await call("DELETE", `/v1/seasons/${se}/roster/${a}?version=${cur}`, o.coach)).statusCode).toBe(409);
    expect((await entryOf(se, a!, o.coach))!.jersey).toBe("7");
    // Already gone: 404.
    expect((await call("DELETE", `/v1/seasons/${se}/roster/${a}?version=${again.version}`, o.coach)).statusCode).toBe(204);
    expect((await call("DELETE", `/v1/seasons/${se}/roster/${a}?version=${again.version}`, o.coach)).statusCode).toBe(404);
  });
});

describe("a shared athlete's name changes only deliberately (audit #111)", () => {
  let o: TestOrg;
  beforeAll(async () => {
    o = await makeOrg(pool, "Shared names");
  });
  const add = (se: string, body: Record<string, unknown>) => call("POST", `/v1/seasons/${se}/roster`, o.coach, body);

  it("adding a known school ID with another name asks first; declining changes nothing", async () => {
    const one = await seasonWith(o, "Varsity names", [{ ref: "N-1", name: "Synthetic One" }, { ref: "N-2", name: "Synthetic Two" }]);
    const two = await seasonWith(o, "JV names", []); // another team (cross-team)
    const r = await add(two.seasonId, { schoolRef: "N-1", displayName: "Other Synthetic", jersey: "3" });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "athlete_name_differs", current: { athleteId: one.ids[0], schoolRef: "N-1", displayName: "Synthetic One", athleteVersion: 1, rosters: 1 } });
    // Declined (nothing more sent): no roster entry, no rename, no audit event for it.
    expect(((await call("GET", `/v1/seasons/${two.seasonId}`, o.viewer)).json() as SeasonDetail).roster).toEqual([]);
    expect((await entryOf(one.seasonId, one.ids[0]!, o.coach))!.displayName).toBe("Synthetic One");
    expect((await auditRows(o.orgId, "roster.add")).filter((x) => x.detail.season === two.seasonId)).toEqual([]);
    // A mistyped school ID shows whose it is; nothing happens either.
    const typo = await add(two.seasonId, { schoolRef: "N-2", displayName: "Synthetic Three" });
    expect(typo.json()).toMatchObject({ error: "athlete_name_differs", current: { displayName: "Synthetic Two" } });
    expect(((await call("GET", `/v1/seasons/${two.seasonId}`, o.viewer)).json() as SeasonDetail).roster).toEqual([]);
    // Reuse as they are: the original roster keeps the name.
    const keep = await add(two.seasonId, { schoolRef: "N-1", displayName: "Other Synthetic", jersey: "3", existing: "keep" });
    expect(keep.statusCode).toBe(201);
    expect(keep.json()).toMatchObject({ athleteId: one.ids[0], displayName: "Synthetic One", rosters: 2 });
    // Same name: straightforward, in another season of the same team (cross-season).
    const spring = (await call("POST", `/v1/teams/${one.teamId}/seasons`, o.coach, { name: "Spring", startsOn: "2027-03-01" })).json().id as string;
    expect((await add(spring, { schoolRef: "N-1", displayName: "Synthetic One" })).statusCode).toBe(201);
  });

  it("an explicit correction renames everywhere, from the version shown; the audit holds no names", async () => {
    const one = await seasonWith(o, "Rename varsity", [{ ref: "M-1", name: "Synthetic Mispelt" }]);
    const two = await seasonWith(o, "Rename jv", []);
    expect((await add(two.seasonId, { schoolRef: "M-1", displayName: "Synthetic Misspelt", existing: "rename" })).json().error).toBe("athlete_changed");
    expect((await add(two.seasonId, { schoolRef: "M-1", displayName: "Synthetic Misspelt", existing: "rename", athleteVersion: 2 })).json().error).toBe("athlete_changed");
    const ok = await add(two.seasonId, { schoolRef: "M-1", displayName: "Synthetic Misspelt", existing: "rename", athleteVersion: 1 });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ displayName: "Synthetic Misspelt", athleteVersion: 2, rosters: 2 });
    expect((await entryOf(one.seasonId, one.ids[0]!, o.coach))!.displayName).toBe("Synthetic Misspelt");
    expect((await auditRows(o.orgId, "roster.add")).at(-1)!.detail).toEqual({ season: two.seasonId, existing: true, renamed: true });
    const all = JSON.stringify((await pool.query("SELECT detail FROM audit_event WHERE org_id = $1", [o.orgId])).rows);
    for (const s of ["Mispelt", "Misspelt", "M-1", "N-1"]) expect(all.includes(s), s).toBe(false);
  });

  it("an ordinary roster edit leaves the shared name alone; changing it needs the shared version", async () => {
    const one = await seasonWith(o, "Edit varsity", [{ ref: "E-1", name: "Synthetic Edit" }]);
    const a = one.ids[0]!;
    let e = (await entryOf(one.seasonId, a, o.coach))!;
    const edit = (body: Record<string, unknown>) => call("PUT", `/v1/seasons/${one.seasonId}/roster/${a}`, o.coach, { jersey: "1", positions: [], deviceId: null, status: "active", ...body });
    expect((await edit({ version: e.version })).json()).toMatchObject({ displayName: "Synthetic Edit", athleteVersion: 1, jersey: "1" });
    e = (await entryOf(one.seasonId, a, o.coach))!;
    expect((await edit({ version: e.version, displayName: "Synthetic Edit" })).statusCode).toBe(200); // unchanged: no rename
    e = (await entryOf(one.seasonId, a, o.coach))!;
    const ask = await edit({ version: e.version, jersey: "2", displayName: "Synthetic Edited" });
    expect(ask.statusCode).toBe(409);
    expect(ask.json().error).toBe("shared_name_change_needs_confirmation");
    expect(await entryOf(one.seasonId, a, o.coach)).toMatchObject({ displayName: "Synthetic Edit", jersey: "1" });
    const ok = await edit({ version: e.version, jersey: "2", displayName: "Synthetic Edited", athleteVersion: 1 });
    expect(ok.json()).toMatchObject({ displayName: "Synthetic Edited", athleteVersion: 2, jersey: "2" });
  });
});

describe("deletion confirmations are bound to what the coach reviewed (audit #112)", () => {
  let o: TestOrg;
  beforeAll(async () => {
    o = await makeOrg(pool, "Stale deletions");
  });
  const season = async (id: string) => ((await call("GET", `/v1/seasons/${id}`, o.viewer)).json() as SeasonDetail).season;
  const team = async (id: string) => (await call("GET", `/v1/teams/${id}`, o.viewer)).json().team as { revision: string };

  it("a season changed between the two presses is kept; a fresh confirmation deletes it", async () => {
    const x = await seasonWith(o, "Season race", [{ ref: "D-1", name: "Synthetic Reviewed" }]);
    const reviewed = (await season(x.seasonId)).revision;
    expect(reviewed).toMatch(/^[0-9a-f]{16}$/);
    // Another client adds a roster member (201) after the first press.
    expect((await call("POST", `/v1/seasons/${x.seasonId}/roster`, o.coach, { schoolRef: "D-2", displayName: "Synthetic Unseen" })).statusCode).toBe(201);
    const stale = await call("DELETE", `/v1/seasons/${x.seasonId}?revision=${reviewed}`, o.coach);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "season_changed", current: { id: x.seasonId, rosterCount: 2 } });
    expect((await season(x.seasonId)).rosterCount).toBe(2);
    // So does a new session, an edited entry or recorded attendance.
    let rev = (await season(x.seasonId)).revision;
    const s = await startSession(o, x.seasonId, "practice", "Unseen practice");
    expect((await call("DELETE", `/v1/seasons/${x.seasonId}?revision=${rev}`, o.coach)).statusCode).toBe(409);
    rev = (await season(x.seasonId)).revision;
    await call("PUT", `/v1/sessions/${s}/attendance/${x.ids[0]}`, o.coach, { status: "present" });
    expect((await call("DELETE", `/v1/seasons/${x.seasonId}?revision=${rev}`, o.coach)).statusCode).toBe(409);
    rev = (await season(x.seasonId)).revision;
    await putRoster(x.seasonId, x.ids[0]!, o.coach, { jersey: "9", positions: [], deviceId: null, status: "active" });
    expect((await call("DELETE", `/v1/seasons/${x.seasonId}?revision=${rev}`, o.coach)).statusCode).toBe(409);
    expect((await call("DELETE", `/v1/seasons/${x.seasonId}`, o.coach)).statusCode).toBe(400); // a revision is required
    // Unchanged and freshly confirmed: deleted, with the documented effects.
    expect((await call("DELETE", `/v1/seasons/${x.seasonId}?revision=${(await season(x.seasonId)).revision}`, o.coach)).statusCode).toBe(204);
    expect((await call("GET", `/v1/seasons/${x.seasonId}`, o.viewer)).statusCode).toBe(404);
    expect((await pool.query("SELECT 1 FROM attendance WHERE session_id = $1", [s])).rowCount).toBe(0);
  });

  it("a team whose seasons or rosters changed between the presses is kept", async () => {
    const x = await seasonWith(o, "Team race", [{ ref: "T-1", name: "Synthetic Teammate" }]);
    let rev = (await team(x.teamId)).revision;
    await call("POST", `/v1/teams/${x.teamId}/seasons`, o.coach, { name: "Unseen", startsOn: "2027-03-01" });
    const stale = await call("DELETE", `/v1/teams/${x.teamId}?revision=${rev}`, o.coach);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "team_changed", current: { id: x.teamId, seasonCount: 2 } });
    rev = (await team(x.teamId)).revision;
    await call("POST", `/v1/seasons/${x.seasonId}/roster`, o.coach, { schoolRef: "T-2", displayName: "Synthetic Late" });
    expect((await call("DELETE", `/v1/teams/${x.teamId}?revision=${rev}`, o.coach)).statusCode).toBe(409);
    expect((await call("GET", `/v1/seasons/${x.seasonId}`, o.viewer)).json().roster).toHaveLength(2);
    expect((await call("DELETE", `/v1/teams/${x.teamId}?revision=${(await team(x.teamId)).revision}`, o.coach)).statusCode).toBe(204);
    expect((await call("GET", `/v1/teams/${x.teamId}`, o.viewer)).statusCode).toBe(404);
  });
});

describe("managed teams stay distinct in devices and analytics (audit #110)", () => {
  let o: TestOrg;
  beforeAll(async () => {
    o = await makeOrg(pool, "Team analytics");
  });
  const analytics = async (q = "") => (await call("GET", `/v1/team/sessions${q}`, o.viewer)).json() as { team: string | null; teamId: string | null; teams: { team: string; teamId: string | null; sessions: number; athletes: number }[]; sessions: { id: string }[] };

  it("two 80-character names sharing their first 40 characters stay two teams", async () => {
    const prefix = "Synthetic Riverside Comprehensive School";
    expect(prefix).toHaveLength(40);
    const nameA = `${prefix} Varsity American Football Team A`.padEnd(80, "a");
    const nameB = `${prefix} Varsity American Football Team B`.padEnd(80, "b");
    const ta = await seasonWith(o, nameA, [{ ref: "LA-1", name: "Synthetic A", deviceId: "dev-a" }]);
    const tb = await seasonWith(o, nameB, [{ ref: "LB-1", name: "Synthetic B", deviceId: "dev-b" }]);
    const ga = await startSession(o, ta.seasonId, "game", "Game A");
    const gb = await startSession(o, tb.seasonId, "game", "Game B");
    const da = (await call("POST", `/v1/sessions/${ga}/devices`, o.coach, device("dev-a"))).json();
    const db = (await call("POST", `/v1/sessions/${gb}/devices`, o.coach, device("dev-b"))).json();
    expect(da).toMatchObject({ team: nameA, teamId: ta.teamId });
    expect(db).toMatchObject({ team: nameB, teamId: tb.teamId });
    const all = await analytics();
    expect(all.teams.filter((t) => t.teamId !== null).map((t) => [t.team, t.teamId, t.sessions, t.athletes])).toEqual([
      [nameA, ta.teamId, 1, 1], [nameB, tb.teamId, 1, 1],
    ]);
    const a = await analytics(`?teamId=${ta.teamId}`);
    expect(a).toMatchObject({ team: nameA, teamId: ta.teamId });
    expect(a.sessions.map((s) => s.id)).toEqual([ga]);
    expect((await analytics(`?teamId=${tb.teamId}`)).sessions.map((s) => s.id)).toEqual([gb]);
    expect((await call("GET", "/v1/team/sessions?teamId=bad%20id", o.viewer)).statusCode).toBe(400);
  });

  it("renaming a team between two registrations in one game neither splits it nor merges it with another", async () => {
    const t = await seasonWith(o, "Synthetic Renamed", [{ ref: "R-1", name: "Synthetic R1", deviceId: "dev-r1" }, { ref: "R-2", name: "Synthetic R2", deviceId: "dev-r2" }]);
    const other = await seasonWith(o, "Synthetic Other", [{ ref: "O-1", name: "Synthetic O1", deviceId: "dev-o1" }]);
    const game = await startSession(o, t.seasonId, "game", "Rename game");
    const og = await startSession(o, other.seasonId, "game", "Other game");
    await call("POST", `/v1/sessions/${game}/devices`, o.coach, device("dev-r1"));
    // Renamed during the game to the other team's former name, after that team is renamed too.
    expect((await call("PUT", `/v1/teams/${other.teamId}`, o.coach, { name: "Synthetic Other Renamed", level: null })).statusCode).toBe(200);
    await call("POST", `/v1/sessions/${og}/devices`, o.coach, device("dev-o1"));
    expect((await call("PUT", `/v1/teams/${t.teamId}`, o.coach, { name: "Synthetic Other", level: null })).statusCode).toBe(200);
    expect((await call("POST", `/v1/sessions/${game}/devices`, o.coach, device("dev-r2"))).json()).toMatchObject({ team: "Synthetic Other", teamId: t.teamId });
    const list = (await analytics()).teams.filter((x) => x.teamId === t.teamId || x.teamId === other.teamId);
    expect(list.map((x) => [x.team, x.teamId, x.sessions, x.athletes])).toEqual([
      ["Synthetic Other", t.teamId, 1, 2], ["Synthetic Other Renamed", other.teamId, 1, 1],
    ]);
    expect((await analytics(`?teamId=${t.teamId}`)).sessions.map((s) => s.id)).toEqual([game]);
    // Free-form labels of devices without a managed team still work by label.
    const free = (await call("POST", "/v1/sessions", o.coach, { name: "Free", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json().id as string;
    await call("POST", `/v1/sessions/${free}/devices`, o.coach, device("dev-free", { team: "Synthetic Other" }));
    const labels = (await analytics()).teams.filter((x) => x.team === "Synthetic Other");
    expect(labels.map((x) => x.teamId)).toEqual([null, t.teamId]);
    expect((await analytics("?team=Synthetic%20Other")).sessions.map((s) => s.id)).toEqual([free]);
  });
});

describe("roster and session-record changes commit with their audit event (audit #87)", () => {
  let o: TestOrg;
  beforeAll(async () => {
    o = await makeOrg(pool, "Atomic records");
  });
  afterAll(async () => {
    await failAudit(pool, null);
  });

  it("rolls each change back when its audit event cannot be written", async () => {
    const x = await seasonWith(o, "Atomic", [{ ref: "AT-1", name: "Synthetic Atomic", jersey: "1" }, { ref: "AT-2", name: "Synthetic Bench", jersey: "2" }]);
    const [a, b] = x.ids as [string, string];
    const game = await startSession(o, x.seasonId, "game", "Atomic game");
    const note = (await call("POST", `/v1/sessions/${game}/notes`, o.coach, { body: "Synthetic kept note." })).json().id as string;
    const sub = (await call("POST", `/v1/sessions/${game}/substitutions`, o.coach, { inAthleteId: a })).json().id as string;
    const v = (await entryOf(x.seasonId, a, o.coach))!.version;
    const state = async () => ({
      teams: (await pool.query("SELECT name FROM team WHERE org_id = $1 ORDER BY name", [o.orgId])).rows.map((r) => r.name),
      roster: ((await call("GET", `/v1/seasons/${x.seasonId}`, o.viewer)).json() as SeasonDetail).roster.map((e) => [e.athleteId, e.jersey, e.displayName]),
      attendance: (await sheetOf(o, game)).attendance,
      notes: (await sheetOf(o, game)).notes.map((n) => n.id),
      subs: (await sheetOf(o, game)).substitutions.map((s) => s.id),
      seasons: (await pool.query("SELECT name FROM season WHERE team_id = $1 ORDER BY name", [x.teamId])).rows.map((r) => r.name),
      athletes: (await pool.query("SELECT count(*)::int AS n FROM roster_athlete WHERE org_id = $1", [o.orgId])).rows[0].n,
    });
    const before = await state();
    const attempts: [string, () => Promise<LightMyRequestResponse>][] = [
      ["team.create", () => call("POST", "/v1/teams", o.coach, { name: "Atomic new", synthetic: true })],
      ["team.update", () => call("PUT", `/v1/teams/${x.teamId}`, o.coach, { name: "Atomic renamed", level: null })],
      ["season.create", () => call("POST", `/v1/teams/${x.teamId}/seasons`, o.coach, { name: "Atomic spring", startsOn: "2027-03-01" })],
      ["season.update", () => call("PUT", `/v1/seasons/${x.seasonId}`, o.coach, { name: "Atomic fall", startsOn: "2026-08-10" })],
      ["roster.add", () => call("POST", `/v1/seasons/${x.seasonId}/roster`, o.coach, { schoolRef: "AT-3", displayName: "Synthetic New" })],
      ["roster.synthetic_fill", () => call("POST", `/v1/seasons/${x.seasonId}/roster/synthetic`, o.coach, { count: 2 })],
      ["roster.update", () => call("PUT", `/v1/seasons/${x.seasonId}/roster/${a}`, o.coach, { version: v, jersey: "99", positions: [], deviceId: null, status: "active" })],
      ["roster.remove", async () => call("DELETE", `/v1/seasons/${x.seasonId}/roster/${b}?version=${(await entryOf(x.seasonId, b, o.coach))!.version}`, o.coach)],
      ["attendance.record", () => call("PUT", `/v1/sessions/${game}/attendance/${a}`, o.coach, { status: "present" })],
      ["note.create", () => call("POST", `/v1/sessions/${game}/notes`, o.coach, { body: "Synthetic lost note." })],
      ["note.delete", () => call("DELETE", `/v1/sessions/${game}/notes/${note}`, o.coach)],
      ["substitution.create", () => call("POST", `/v1/sessions/${game}/substitutions`, o.coach, { inAthleteId: b })],
      ["substitution.delete", () => call("DELETE", `/v1/sessions/${game}/substitutions/${sub}`, o.coach)],
      ["athlete.delete", () => call("DELETE", `/v1/roster-athletes/${b}`, o.admin)],
    ];
    for (const [action, attempt] of attempts) {
      await failAudit(pool, action);
      const r = await attempt();
      expect(r.statusCode, action).toBe(500);
      await failAudit(pool, null);
      expect(await state(), action).toEqual(before);
    }
  });
});

describe("roster jersey ordering (audit #126)", () => {
  it("sorts jersey numbers numerically while preserving leading zeros, with deterministic ties and unnumbered entries last", async () => {
    const t = (await call("POST", "/v1/teams", org.coach, { name: "Jersey Sort Team", synthetic: true })).json();
    const s = (await call("POST", `/v1/teams/${t.id}/seasons`, org.coach, { name: "Fall 2026", startsOn: "2026-08-10" })).json();
    const inputs = [
      { schoolRef: "JS-1", displayName: "Zed Eleven", jersey: "11" },
      { schoolRef: "JS-2", displayName: "Amy ZeroZeroEight", jersey: "008" },
      { schoolRef: "JS-3", displayName: "Bob ZeroZero", jersey: "00" },
      { schoolRef: "JS-4", displayName: "Cal Zero", jersey: "0" },
      { schoolRef: "JS-5", displayName: "Dan Eleven", jersey: "11" },
      { schoolRef: "JS-6", displayName: "Eve NoNum", jersey: null },
      { schoolRef: "JS-7", displayName: "Ben NoNum", jersey: null },
    ];
    for (const entry of inputs) {
      expect((await call("POST", `/v1/seasons/${s.id}/roster`, org.coach, entry)).statusCode).toBe(201);
    }
    const detail = (await call("GET", `/v1/seasons/${s.id}`, org.viewer)).json();
    const ordered = (detail.roster as RosterEntry[]).map((r) => [r.jersey, r.displayName]);
    expect(ordered).toEqual([
      ["0", "Cal Zero"],
      ["00", "Bob ZeroZero"],
      ["008", "Amy ZeroZeroEight"],
      ["11", "Dan Eleven"],
      ["11", "Zed Eleven"],
      [null, "Ben NoNum"],
      [null, "Eve NoNum"],
    ]);
  });
});

