import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildApp } from "../src/app";
import { makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/** P08-R01 batch server-04: roster binding, session timelines, seasons and session records (audits #113 #116 #118 #119 #123). */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
let pool: pg.Pool;
let app: FastifyInstance;
let org: TestOrg;
const clock = { t: Date.UTC(2026, 11, 5, 18) };

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, now: () => new Date(clock.t) });
  org = await makeOrg(pool, "Records");
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown): Promise<LightMyRequestResponse> =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
const device = (deviceId: string, extra: Record<string, unknown> = {}) => ({
  deviceId, athleteId: `sent-${deviceId}`, athleteLabel: `Sent ${deviceId}`, marker: "9", playingPosition: "WR", expectedIntervalS: 1, synthetic: true,
  capabilities: { position: true, speed: true, heading: false, hr: false, battery: false }, ...extra,
});
let n = 0;
async function season() {
  const team = (await call("POST", "/v1/teams", org.coach, { name: `Team ${++n}`, synthetic: true })).json().id as string;
  return (await call("POST", `/v1/teams/${team}/seasons`, org.coach, { name: "Fall", startsOn: "2026-08-01" })).json().id as string;
}

describe("roster binding keeps missing roster values unknown (audit #116)", () => {
  it("null, partial and complete roster values through registration and the session's device list", async () => {
    const s = await season();
    const add = async (ref: string, displayName: string, jersey: string | null, positions: string[], deviceId: string) =>
      (await call("POST", `/v1/seasons/${s}/roster`, org.coach, { schoolRef: ref, displayName, jersey, positions, deviceId })).json().athleteId as string;
    const none = await add("R-1", "Jordan Lee Park", null, [], "dev-none");
    const jerseyOnly = await add("R-2", "Sam Ortiz", "12", [], "dev-jersey");
    const posOnly = await add("R-3", "Alex Kim", null, ["CB"], "dev-pos");
    const full = await add("R-4", "Chris Doe", "7", ["QB", "P"], "dev-full");
    const game = (await call("POST", "/v1/sessions", org.coach, { name: "Bind game", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "game", seasonId: s, opponent: "Rival" })).json().id as string;
    const reg = async (deviceId: string) => (await call("POST", `/v1/sessions/${game}/devices`, org.coach, device(deviceId))).json();
    expect(await reg("dev-none")).toMatchObject({ athleteId: none, marker: "JLP", playingPosition: null });
    expect(await reg("dev-jersey")).toMatchObject({ athleteId: jerseyOnly, marker: "12", playingPosition: null });
    expect(await reg("dev-pos")).toMatchObject({ athleteId: posOnly, marker: "AK", playingPosition: "CB" });
    expect(await reg("dev-full")).toMatchObject({ athleteId: full, marker: "7", playingPosition: "QB" });
    // An unassigned device keeps what it sent.
    expect(await reg("dev-free")).toMatchObject({ athleteId: "sent-dev-free", marker: "9", playingPosition: "WR" });
    // What the live view and every report read is the stored registration.
    const devices = (await call("GET", `/v1/sessions/${game}`, org.viewer)).json().devices as { deviceId: string; marker: string; playingPosition: string | null }[];
    const by = Object.fromEntries(devices.map((d) => [d.deviceId, [d.marker, d.playingPosition]]));
    expect(by).toEqual({ "dev-none": ["JLP", null], "dev-jersey": ["12", null], "dev-pos": ["AK", "CB"], "dev-full": ["7", "QB"], "dev-free": ["9", "WR"] });
  });
});

describe("position codes round-trip (audit #117)", () => {
  it("keeps combined codes, case-normalized, in order, and registration takes the first one", async () => {
    const s = await season();
    const add = await call("POST", `/v1/seasons/${s}/roster`, org.coach, { schoolRef: "P-1", displayName: "Pat Combined", positions: ["wr/kr", "Ls", "qb", "P"], deviceId: "dev-p" });
    expect(add.json().positions).toEqual(["WR/KR", "LS", "QB", "P"]);
    const e = add.json();
    // Saving it back unchanged (as the web app does for an untouched field) keeps the list.
    const put = await call("PUT", `/v1/seasons/${s}/roster/${e.athleteId}`, org.coach, { version: e.version, jersey: "3", positions: e.positions, deviceId: "dev-p", status: "active" });
    expect(put.statusCode).toBe(200);
    expect(put.json().positions).toEqual(["WR/KR", "LS", "QB", "P"]);
    const practice = (await call("POST", "/v1/sessions", org.coach, { name: "Pos practice", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "practice", seasonId: s })).json().id as string;
    expect((await call("POST", `/v1/sessions/${practice}/devices`, org.coach, device("dev-p"))).json().playingPosition).toBe("WR/KR");
  });
});

describe("practices and games need a season (audit #118)", () => {
  it("accepts every valid kind and season combination and refuses the others", async () => {
    const s = await season();
    const base = { name: "Combo", synthetic: true, field: SYNTHETIC_DEMO_FIELD };
    const status = async (kind: string, seasonId: string | null) => (await call("POST", "/v1/sessions", org.coach, { ...base, kind, seasonId })).statusCode;
    expect(await status("other", null)).toBe(201);
    expect(await status("other", s)).toBe(400);
    expect(await status("practice", null)).toBe(400);
    expect(await status("game", null)).toBe(400);
    expect(await status("practice", s)).toBe(201);
    expect(await status("game", s)).toBe(201);
    // The plain demo session (no kind) still works.
    expect((await call("POST", "/v1/sessions", org.coach, base)).statusCode).toBe(201);
  });

  it("a game detached by deleting its season keeps its record and stays readable", async () => {
    const s = await season();
    const a = (await call("POST", `/v1/seasons/${s}/roster`, org.coach, { schoolRef: "D-1", displayName: "Synthetic Detached" })).json().athleteId as string;
    const game = (await call("POST", "/v1/sessions", org.coach, { name: "Detached", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "game", seasonId: s })).json().id as string;
    expect((await call("POST", `/v1/sessions/${game}/substitutions`, org.coach, { inAthleteId: a })).statusCode).toBe(201);
    const rev = (await call("GET", `/v1/seasons/${s}`, org.coach)).json().season.revision as string;
    expect((await call("DELETE", `/v1/seasons/${s}?revision=${rev}`, org.coach)).statusCode).toBe(204);
    const sheet = (await call("GET", `/v1/sessions/${game}/sheet`, org.viewer)).json();
    expect(sheet).toMatchObject({ session: { kind: "game" }, season: null, roster: [] });
    expect(sheet.substitutions).toHaveLength(1);
    // Nothing roster-dependent can be added to it.
    expect((await call("POST", `/v1/sessions/${game}/substitutions`, org.coach, { inAthleteId: a })).json().error).toBe("not_on_roster");
  });
});
