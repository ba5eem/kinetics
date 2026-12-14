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

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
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

describe("substitutions stay on the game's timeline (audit #113)", () => {
  it("refuses times before the start, after the end, or in the future; after the end a time must be given; in-game corrections survive reload", async () => {
    const s = await season();
    const a = (await call("POST", `/v1/seasons/${s}/roster`, org.coach, { schoolRef: "T-1", displayName: "Synthetic Timeline" })).json().athleteId as string;
    const game = (await call("POST", "/v1/sessions", org.coach, { name: "Timeline", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "game", seasonId: s })).json().id as string;
    // The game started two hours ago (it crosses midnight UTC in some time zones: times are absolute UTC instants).
    const start = Date.now() - 2 * 3_600_000;
    await pool.query("UPDATE session SET started_at = $2 WHERE id = $1", [game, new Date(start)]);
    const sub = (t?: string) => call("POST", `/v1/sessions/${game}/substitutions`, org.coach, { inAthleteId: a, ...(t ? { t } : {}) });
    const iso = (ms: number) => new Date(ms).toISOString();
    const before = await sub("2022-12-05T19:00:00Z");
    expect(before.statusCode).toBe(422);
    expect(before.json()).toMatchObject({ error: "time_before_start", startedAt: iso(start), endedAt: null, toleranceS: 300 });
    expect((await sub(iso(start - 301_000))).json().error).toBe("time_before_start");
    expect((await sub(iso(start - 299_000))).statusCode).toBe(201); // within the clock tolerance
    expect((await sub(iso(Date.now() + 3_600_000))).json().error).toBe("time_in_future");
    expect((await sub()).statusCode).toBe(201); // running game: blank = now
    // The game ends now.
    const end = Date.now();
    await pool.query("UPDATE session SET ended_at = $2 WHERE id = $1", [game, new Date(end)]);
    const blank = await sub();
    expect(blank.statusCode).toBe(422);
    expect(blank.json()).toMatchObject({ error: "time_required", endedAt: iso(end) });
    expect((await sub(iso(end + 301_000))).json().error).toBe("time_after_end");
    expect((await sub(iso(end + 600_000))).json().error).toBe("time_after_end");
    const correction = iso(start + 30 * 60_000);
    expect((await sub(correction)).statusCode).toBe(201);
    const stored = (await call("GET", `/v1/sessions/${game}/sheet`, org.viewer)).json().substitutions.map((x: { t: string }) => x.t);
    expect(stored).toContain(correction);
    expect(stored.every((t: string) => Date.parse(t) >= start - 300_000 && Date.parse(t) <= end + 300_000)).toBe(true);
  });
});

describe("drill ends on the session record match the metrics timeline (audit #123)", () => {
  it("a long sequence of drills: explicit ends, consecutive starts, an open final drill while running, closed by the session end", async () => {
    const s = await season();
    const practice = (await call("POST", "/v1/sessions", org.coach, { name: "Drills", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "practice", seasonId: s })).json().id as string;
    const t0 = Date.now() - 60 * 60_000;
    await pool.query("UPDATE session SET started_at = $2 WHERE id = $1", [practice, new Date(t0 - 60_000)]);
    const ev = (kind: string, minute: number, label?: string) =>
      call("POST", `/v1/sessions/${practice}/events`, org.coach, { kind, t: new Date(t0 + minute * 60_000).toISOString(), ...(label ? { label } : {}) });
    // 40 drills: every third ended explicitly, the others ended by the next start.
    for (let i = 0; i < 40; i++) {
      expect((await ev("drill_start", i, `Drill ${i}`)).statusCode).toBe(201);
      if (i % 3 === 0 && i < 39) expect((await ev("drill_end", i + 0.5)).statusCode).toBe(201);
    }
    const compare = async () => {
      const sheet = (await call("GET", `/v1/sessions/${practice}/sheet`, org.viewer)).json();
      const metrics = (await call("GET", `/v1/sessions/${practice}/metrics`, org.viewer)).json();
      const drillWindows = metrics.windows.filter((w: { kind: string }) => w.kind === "drill");
      expect(sheet.drills).toHaveLength(40);
      expect(drillWindows).toHaveLength(40);
      sheet.drills.forEach((d: { label: string; start: string; end: string | null; endedBy: string | null }, i: number) => {
        const w = drillWindows[i];
        expect([d.label, d.start]).toEqual([w.label, w.from]);
        expect(d.end).toBe(w.open ? null : w.to);
      });
      return sheet.drills as { end: string | null; endedBy: string | null }[];
    };
    const running = await compare();
    expect(running.at(-1)).toEqual(expect.objectContaining({ end: null, endedBy: null }));
    expect(running[0]!.endedBy).toBe("drill_end");
    expect(running[1]!.endedBy).toBe("next_drill");
    expect(running.slice(0, -1).every((d) => d.end !== null)).toBe(true);
    // End without a drill_end: the last drill ends with the session, no event is invented.
    expect((await call("POST", `/v1/sessions/${practice}/end`, org.coach)).statusCode).toBe(200);
    const ended = await compare();
    expect(ended.every((d) => d.end !== null)).toBe(true);
    expect(ended.at(-1)!.endedBy).toBe("session_end");
    const events = (await pool.query("SELECT count(*)::int AS n FROM session_event WHERE session_id = $1 AND kind = 'drill_end'", [practice])).rows[0].n;
    expect(events).toBe(13);
  });
});

describe("every season session is reachable, with a true total (audit #119)", () => {
  it("501 sessions with equal start times: stable pages, true total, the oldest reachable, nothing repeated or skipped when a new one starts", async () => {
    const s = await season();
    // 501 synthetic practices; groups of five share a start time (keyset ties).
    await pool.query(
      `INSERT INTO session (id, name, synthetic, field_origin_lat, field_origin_lon, field_bearing_deg, started_at, ended_at, purpose, org_id, season_id, kind)
       SELECT 'ses_pg_' || lpad(g::text, 4, '0'), 'Practice ' || g, true, 0, 0, 0,
              timestamptz '2026-09-01T18:00:00Z' + ((g / 5) * interval '1 hour'), timestamptz '2026-09-01T18:00:00Z' + ((g / 5) * interval '1 hour') + interval '30 minutes',
              'synthetic_demo', $2, $1, 'practice'
       FROM generate_series(0, 500) g`,
      [s, org.orgId],
    );
    const first = await call("GET", `/v1/seasons/${s}`, org.viewer);
    const detail = first.json();
    expect(detail.season.sessionCount).toBe(501);
    expect(detail.sessionsTotal).toBe(501);
    expect(detail.sessions).toHaveLength(100);
    expect(detail.sessionsNext).toBe(detail.sessions.at(-1).id);
    const seen: string[] = detail.sessions.map((x: { id: string }) => x.id);
    let next: string | null = detail.sessionsNext;
    let pages = 0;
    const sizes: number[] = [first.body.length];
    while (next) {
      if (pages === 1) {
        // A practice starts between requests: it is newer than the cursor, so it is on no later page.
        expect((await call("POST", "/v1/sessions", org.coach, { name: "New practice", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "practice", seasonId: s })).statusCode).toBe(201);
      }
      const r = await call("GET", `/v1/seasons/${s}/sessions?after=${next}&limit=100`, org.viewer);
      expect(r.statusCode).toBe(200);
      sizes.push(r.body.length);
      const page = r.json();
      seen.push(...page.sessions.map((x: { id: string }) => x.id));
      next = page.next;
      pages++;
    }
    expect(seen).toHaveLength(501);
    expect(new Set(seen).size).toBe(501);
    expect(seen.at(-1)).toBe("ses_pg_0000"); // the oldest
    // Newest first, ties by id descending: the order is total.
    const rows = (await pool.query("SELECT id FROM session WHERE season_id = $1 AND id LIKE 'ses_pg_%' ORDER BY started_at DESC, id DESC", [s])).rows.map((r) => r.id);
    expect(seen).toEqual(rows);
    // The new session is first on a fresh read, and the total counts it.
    const again = (await call("GET", `/v1/seasons/${s}`, org.viewer)).json();
    expect([again.sessions[0].name, again.sessionsTotal]).toEqual(["New practice", 502]);
    // A cursor from another season is refused; limits are bounded.
    expect((await call("GET", `/v1/seasons/${s}/sessions?after=ses_unknown`, org.viewer)).json().error).toBe("invalid_after");
    expect((await call("GET", `/v1/seasons/${s}/sessions?limit=501`, org.viewer)).statusCode).toBe(400);
    // Measured (audit #119): each page of 100 is a bounded response, whatever the season's size.
    expect(Math.max(...sizes.slice(1))).toBeLessThan(40_000);
    console.info(`season detail ${sizes[0]} bytes (100 sessions + roster); further pages ${sizes.slice(1).join(", ")} bytes`);
  });
});
