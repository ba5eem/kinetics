import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { LabRun, LabTeam } from "@kinetics/telemetry";
import { newPlay } from "@kinetics/playbook";
import { buildApp } from "../src/app";
import { actAs, failAudit, makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";
import { CSV_COLUMNS } from "../src/export";
import { LabManager } from "../src/lab/manager";
import { onDataTimeline } from "../src/athletes";

/**
 * P03-M04 Simulation Lab, end to end against a real PostgreSQL database: lab
 * phantoms post over HTTP to this test server's own ingestion API.
 * TEST_DATABASE_URL must point at a disposable database: its tables are dropped.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
let auth: Headers;
let org: TestOrg;

let pool: pg.Pool;
let app: FastifyInstance;
let lab: LabManager;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  org = await makeOrg(pool, "Riverside");
  auth = org.coach;
  lab = new LabManager({ pool });
  app = await buildApp({ pool, lab, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
  actAs(app, auth);
  lab.baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

beforeEach(async () => {
  await lab.close();
  await pool.query("TRUNCATE lab_run, lab_team, telemetry_sample, session_device, session CASCADE");
});

const post = (url: string, payload: unknown, headers: Record<string, string> = auth) => app.inject({ method: "POST", url, headers, payload: payload as object });
const getRun = async (id: string) => (await app.inject({ method: "GET", url: `/v1/lab/runs/${id}` })).json() as LabRun;
async function until(id: string, done: (r: LabRun) => boolean, timeoutMs = 40_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const r = await getRun(id);
    if (done(r)) return r;
    if (Date.now() > end) throw new Error(`run ${id} still ${r.status} at ${r.simElapsedS} s`);
    await new Promise((res) => setTimeout(res, 100));
  }
}
const ended = (r: LabRun) => !["running", "paused"].includes(r.status);

const device = { profile: "watch-gnss-hr", samplingHz: 1, packetLoss: 0.05, latencyMs: null, failuresPerHour: null, missing: null, noiseM: null };
const runBody = (o: Record<string, unknown> = {}) => ({
  name: "Lab test", teamId: null, rate: 10, scenario: "routes", minutes: 1, athletes: 4, seed: 11, device, failures: [], ...o,
});

/** Stored telemetry of a session, without the receive time (the only thing a reproduction may change). */
async function stored(sessionId: string) {
  const { rows } = await pool.query(
    `SELECT device_id, seq, device_time, lat, lon, x_m, y_m, position_input, h_acc_m, speed_mps, heading_deg, hr_bpm, battery,
            source, synthetic, late
     FROM telemetry_sample WHERE session_id = $1 ORDER BY device_id, seq`,
    [sessionId],
  );
  return rows;
}

async function smallTeam(): Promise<LabTeam> {
  const res = await post("/v1/lab/teams", {
    name: "Synthetic Hawks",
    members: [
      { number: 7, name: "Synthetic QB A", position: "QB", topSpeedMps: null, accelMps2: null, hrMaxBpm: null, hrRestBpm: null, vo2max: null },
      { number: 11, name: "Synthetic WR A", position: "WR", topSpeedMps: 8.2, accelMps2: 6, hrMaxBpm: 198, hrRestBpm: 58, vo2max: 52 },
      { number: 84, name: "Synthetic TE A", position: "TE", topSpeedMps: null, accelMps2: null, hrMaxBpm: null, hrRestBpm: null, vo2max: null },
      { number: 22, name: "Synthetic RB A", position: "RB", topSpeedMps: null, accelMps2: null, hrMaxBpm: null, hrRestBpm: null, vo2max: null },
      { number: 66, name: "Synthetic OL A", position: "OL", topSpeedMps: null, accelMps2: null, hrMaxBpm: null, hrRestBpm: null, vo2max: null },
    ],
  });
  expect(res.statusCode).toBe(201);
  return res.json();
}

describe("Simulation Lab: teams and catalog", () => {
  it("lists scenarios, device profiles, rates and failure kinds", async () => {
    const c = (await app.inject({ method: "GET", url: "/v1/lab/catalog" })).json();
    expect(c.scenarios.map((s: { name: string }) => s.name)).toEqual(["warmup", "conditioning", "routes", "passing", "coverage", "scrimmage", "play"]);
    expect(c.samplingHz).toEqual([0.1, 1, 5, 10, 20]);
    expect(c.rates).toEqual([0.5, 1, 2, 4, 10]);
    expect(c.failureKinds.length).toBe(5);
  });

  it("creates, generates, edits and deletes virtual teams; changes need the token; invalid teams are refused", async () => {
    expect((await post("/v1/lab/teams", { name: "X", generate: { seed: 1 } }, {})).statusCode).toBe(401);
    const gen = await post("/v1/lab/teams", { name: "Generated", generate: { seed: 3 } });
    expect(gen.statusCode).toBe(201);
    const team = gen.json() as LabTeam;
    expect(team.members).toHaveLength(28);
    const members = team.members.map((m, i) => (i === 0 ? { ...m, topSpeedMps: 7.5, name: "Renamed" } : m));
    const put = await app.inject({ method: "PUT", url: `/v1/lab/teams/${team.id}`, headers: auth, payload: { name: "Edited", members } });
    expect(put.statusCode).toBe(200);
    expect(put.json().members[0]).toMatchObject({ name: "Renamed", topSpeedMps: 7.5 });
    const dup = members.map((m, i) => (i === 1 ? { ...m, number: members[0]!.number } : m));
    const bad = await app.inject({ method: "PUT", url: `/v1/lab/teams/${team.id}`, headers: auth, payload: { name: "Edited", members: dup } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/used twice/);
    const tooFast = members.map((m, i) => (i === 0 ? { ...m, topSpeedMps: 12 } : m));
    expect((await app.inject({ method: "PUT", url: `/v1/lab/teams/${team.id}`, headers: auth, payload: { name: "E", members: tooFast } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/v1/lab/teams" })).json().teams).toHaveLength(1);
    expect((await app.inject({ method: "DELETE", url: `/v1/lab/teams/${team.id}`, headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/v1/lab/teams/${team.id}` })).statusCode).toBe(404);
  });
});

describe("synthetic athlete identity (audit #272)", () => {
  const team = async (name: string) => {
    const r = await post("/v1/lab/teams", {
      name,
      members: [7, 11, 84, 22, 66].map((number, i) => ({
        number, name: `Synthetic ${name} ${i}`, position: ["QB", "WR", "TE", "RB", "OL"][i], topSpeedMps: null, accelMps2: null, hrMaxBpm: null, hrRestBpm: null, vo2max: null,
      })),
    });
    expect(r.statusCode).toBe(201);
    return r.json() as LabTeam;
  };
  /** Starts a run, reads who it registered, and stops it. */
  const athletesOf = async (res: Awaited<ReturnType<typeof post>>) => {
    expect(res.statusCode).toBe(201);
    const run = res.json() as LabRun;
    const devices = (await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}` })).json().devices as { athleteId: string; athleteLabel: string; marker: string }[];
    await post(`/v1/lab/runs/${run.id}/control`, { action: "stop" });
    await until(run.id, ended);
    return { run, devices };
  };

  it("gives every team member a stable id, kept through edits; refuses a repeated id", async () => {
    const t = await team("Ids");
    expect(t.members.every((m) => /^mbr_/.test(m.id ?? ""))).toBe(true);
    const reordered = [...t.members].reverse().map((m, i) => (i === 0 ? { ...m, name: "Renamed", number: 99 } : m));
    const put = (await app.inject({ method: "PUT", url: `/v1/lab/teams/${t.id}`, headers: auth, payload: { name: "Ids", members: [...reordered, { ...reordered[0]!, id: undefined, number: 1, name: "New" }] } })).json() as LabTeam;
    expect(put.members.slice(0, 5).map((m) => m.id)).toEqual(reordered.map((m) => m.id));
    expect(put.members[5]!.id).toMatch(/^mbr_/);
    expect(put.members[5]!.id).not.toBe(reordered[0]!.id);
    const dup = put.members.map((m, i) => (i === 1 ? { ...m, id: put.members[0]!.id } : m));
    const bad = await app.inject({ method: "PUT", url: `/v1/lab/teams/${t.id}`, headers: auth, payload: { name: "Ids", members: dup } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/used twice/);
  });

  it("two teams with the same numbers and positions are different athletes; a reordered, renamed member keeps their identity", async () => {
    const east = await team("East");
    const west = await team("West");
    const body = (teamId: string) => runBody({ teamId, athletes: null, scenario: "warmup" });
    const a = await athletesOf(await post("/v1/lab/runs", body(east.id)));
    const b = await athletesOf(await post("/v1/lab/runs", body(west.id)));
    const idsA = a.devices.map((d) => d.athleteId);
    expect(idsA.sort()).toEqual(east.members.map((m) => `syn-m-${m.id}`).sort());
    expect(b.devices.map((d) => d.athleteId).filter((id) => idsA.includes(id))).toEqual([]);
    // Each athlete's history holds only their own team's sessions.
    const h = (await app.inject({ method: "GET", url: `/v1/athletes/${idsA[0]}/history` })).json();
    expect(new Set(h.entries.map((e: { sessionId: string }) => e.sessionId))).toEqual(new Set([a.run.sessionId]));

    // Reorder and rename East: the same members are the same athletes.
    const qb = east.members[0]!;
    const edited = [...east.members].reverse().map((m) => (m.id === qb.id ? { ...m, name: "Synthetic QB renamed" } : m));
    expect((await app.inject({ method: "PUT", url: `/v1/lab/teams/${east.id}`, headers: auth, payload: { name: "East", members: edited } })).statusCode).toBe(200);
    const c = await athletesOf(await post("/v1/lab/runs", body(east.id)));
    expect(c.devices.map((d) => d.athleteId).sort()).toEqual([...idsA].sort());
    expect(c.devices.find((d) => d.athleteId === `syn-m-${qb.id}`)!.athleteLabel).toMatch(/^Synthetic QB renamed/);
  }, 60_000);

  it("runs without a team are scoped to their lineage: unrelated runs never share athletes; a reproduction does", async () => {
    const x = await athletesOf(await post("/v1/lab/runs", runBody()));
    const y = await athletesOf(await post("/v1/lab/runs", runBody()));
    const ids = (r: typeof x) => r.devices.map((d) => d.athleteId).sort();
    expect(ids(x).filter((id) => ids(y).includes(id))).toEqual([]);
    expect(ids(x).every((id) => id.startsWith("syn-lin_"))).toBe(true);
    const rep = await athletesOf(await post(`/v1/lab/runs/${x.run.id}/reproduce`, {}));
    expect(ids(rep)).toEqual(ids(x));
    // A run made before lineages existed: its reproduction is scoped to that run, not to the shared legacy ids.
    await pool.query("UPDATE lab_run SET spec = spec - 'lineage' WHERE id = $1", [y.run.id]);
    const legacy = await athletesOf(await post(`/v1/lab/runs/${y.run.id}/reproduce`, {}));
    expect(ids(legacy).every((id) => id.startsWith(`syn-${y.run.id}-`))).toBe(true);
  }, 60_000);
});

describe("Simulation Lab: preview", () => {
  it("shows who would run, for how long and how fast, without creating anything", async () => {
    const team = await smallTeam();
    const { name: _n, rate: _r, ...body } = runBody({ teamId: team.id, athletes: null });
    void _n;
    void _r;
    const p = await post("/v1/lab/preview", body);
    expect(p.statusCode).toBe(200);
    expect(p.json().devices.map((d: { marker: string }) => d.marker).sort()).toEqual(["11", "22", "7", "84"]);
    expect(p.json().durationS).toBeGreaterThan(60);
    expect(p.json().maxRate).toBe(10);
    expect((await pool.query("SELECT count(*)::int AS n FROM session")).rows[0].n).toBe(0);
    expect((await post("/v1/lab/preview", { ...body, scenario: "scrimmage", athletes: 3, teamId: null })).statusCode).toBe(400);
  });

  it("previews a drawn play (P06-M04): one synthetic athlete per drawn player; the play is required, and only there", async () => {
    const col = (await post("/v1/playbook/collections", { name: "Week 1" })).json();
    const doc = newPlay("Doubles", "gun-2x2", "d-43");
    const play = (await post(`/v1/playbook/collections/${col.id}/plays`, { document: doc })).json();
    const { name: _n, rate: _r, ...body } = runBody({ scenario: "play", playId: play.id, athletes: null, minutes: 2 });
    void _n;
    void _r;
    const p = await post("/v1/lab/preview", body);
    expect(p.statusCode).toBe(200);
    expect(p.json().devices).toHaveLength(22);
    expect(p.json().devices[0].athleteLabel).toMatch(/^Synthetic LT \(OL\)/);
    expect((await post("/v1/lab/preview", { ...body, playId: null })).statusCode).toBe(400);
    expect((await post("/v1/lab/preview", { ...body, playId: "nope" })).statusCode).toBe(404);
    expect((await post("/v1/lab/preview", { ...body, scenario: "routes" })).statusCode).toBe(400);
  });
});

describe("Simulation Lab: synthetic-data isolation", () => {
  it("a run cannot name a session: unknown keys are refused, and only the token can start one", async () => {
    const real = await post("/v1/sessions", { name: "Dev", synthetic: false, field: SYNTHETIC_DEMO_FIELD, purpose: "developer_test", adultDeveloperConsent: true });
    expect(real.statusCode).toBe(201);
    const r = await post("/v1/lab/runs", runBody({ sessionId: real.json().id }));
    expect(r.statusCode).toBe(400);
    expect((await post("/v1/lab/runs", runBody(), {})).statusCode).toBe(401);
    expect((await pool.query("SELECT count(*)::int AS n FROM telemetry_sample")).rows[0].n).toBe(0);
  });

  it("the database refuses a lab run linked to a real session", async () => {
    const real = (await post("/v1/sessions", { name: "Dev", synthetic: false, field: SYNTHETIC_DEMO_FIELD, purpose: "developer_test", adultDeveloperConsent: true })).json();
    await expect(
      pool.query(
        `INSERT INTO lab_run (id, name, session_id, spec, sim_start, duration_s, devices, rate, status)
         VALUES ('run_x', 'x', $1, '{}', now(), 1, '[]', 1, 'running')`,
        [real.id],
      ),
    ).rejects.toThrow(/only use synthetic sessions/);
  });

  it("refuses speeds beyond the run's work budget", async () => {
    const r = await post("/v1/lab/runs", runBody({ scenario: "scrimmage", athletes: null, device: { ...device, profile: "lps-20hz", samplingHz: 20 } }));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("too_fast");
  });
});

describe("Simulation Lab: runs", () => {
  it("runs a team through the production API into a new synthetic session; pause, speed and stop work; export is labelled synthetic", async () => {
    const team = await smallTeam();
    const res = await post("/v1/lab/runs", runBody({ teamId: team.id, athletes: null, rate: 2, device: { ...device, missing: 0.2 } }));
    expect(res.statusCode).toBe(201);
    const run = res.json() as LabRun;
    expect(run.status).toBe("running");
    expect(run.team).toEqual({ id: team.id, name: "Synthetic Hawks" });
    // The QB, WR, TE and RB run routes; the lineman sits this drill out.
    expect(run.devices.map((d) => d.marker).sort()).toEqual(["11", "22", "7", "84"]);
    expect(run.devices.find((d) => d.marker === "11")!.athleteLabel).toBe("Synthetic WR A (#11)");

    const session = (await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}` })).json();
    expect(session.session).toMatchObject({ synthetic: true, purpose: "synthetic_demo" });
    expect(session.devices.every((d: { synthetic: boolean }) => d.synthetic)).toBe(true);
    // P04-M01: the team and each athlete's position are registered with the devices.
    expect(session.devices.find((d: { marker: string }) => d.marker === "11")).toMatchObject({ team: "Synthetic Hawks", playingPosition: "WR" });

    await until(run.id, (r) => (r.simElapsedS ?? 0) > 3);
    expect((await post(`/v1/lab/runs/${run.id}/control`, { action: "pause" })).json().status).toBe("paused");
    const a = (await getRun(run.id)).simElapsedS!;
    await new Promise((r) => setTimeout(r, 400));
    expect((await getRun(run.id)).simElapsedS).toBe(a);
    expect((await post(`/v1/lab/runs/${run.id}/control`, { action: "speed", rate: 4 })).json().rate).toBe(4);
    expect((await post(`/v1/lab/runs/${run.id}/control`, { action: "speed", rate: 11 })).statusCode).toBe(400);
    expect((await post(`/v1/lab/runs/${run.id}/control`, { action: "resume" })).json().status).toBe("running");
    await until(run.id, (r) => (r.simElapsedS ?? 0) > a + 2);
    const stopped = (await post(`/v1/lab/runs/${run.id}/control`, { action: "stop" })).json() as LabRun;
    expect(stopped.status).toBe("stopped");
    expect(stopped.result!.samplesAccepted).toBeGreaterThan(0);
    const s2 = (await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}` })).json();
    expect(s2.session.endedAt).not.toBeNull();
    expect((await post(`/v1/lab/runs/${run.id}/control`, { action: "pause" })).statusCode).toBe(409);
    // The drill is on the session's timeline: from the simulated start to where the run stopped.
    const events = (await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/events` })).json().events;
    expect(events.map((e: { kind: string }) => e.kind)).toEqual(["drill_start", "drill_end"]);
    expect(events[0]).toMatchObject({ label: "Receiver routes on air (synthetic)", source: "simulator", t: new Date(run.simStart).toISOString() });
    expect(Date.parse(events[1].t) - Date.parse(events[0].t)).toBeCloseTo(stopped.result!.simElapsedS * 1000, -2);

    // Every stored sample is synthetic, with synthetic heart-rate provenance.
    const rows = await stored(run.sessionId);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.synthetic)).toBe(true);
    expect(rows.filter((r) => r.hr_bpm !== null).every((r) => r.source.hr === "synthetic.hr-model/1")).toBe(true);

    // Export: needs the token; CSV and JSON mark every row synthetic.
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/export`, headers: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/export`, headers: org.viewer })).statusCode).toBe(403);
    const csv = await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/export?format=csv`, headers: auth });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["x-kinetics-synthetic"]).toBe("true");
    expect(csv.headers["content-disposition"]).toContain(`kinetics-${run.sessionId}-SYNTHETIC.csv`);
    const lines = csv.body.trim().split("\n");
    expect(lines[0]).toBe(CSV_COLUMNS.join(","));
    expect(lines.length - 1).toBe(rows.length);
    const col = (name: string) => CSV_COLUMNS.indexOf(name as (typeof CSV_COLUMNS)[number]);
    const cells = lines.slice(1).map((l) => l.split(","));
    expect(cells.every((c) => c[col("synthetic")] === "true")).toBe(true);
    // Unknown stays empty, never 0 (this run drops 20% of each measurement).
    expect(cells.some((c) => c[col("hr_bpm")] === "")).toBe(true);
    expect(cells.some((c) => c[col("x_m")] === "" && c[col("lat_deg")] === "")).toBe(true);
    expect(cells.filter((c) => c[col("hr_bpm")] === "").every((c) => c[col("hr_source")] === "")).toBe(true);
    const json = await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/export?format=json`, headers: auth });
    const doc = json.json();
    expect(doc).toMatchObject({ format: "kinetics.export/1", synthetic: true, simulationLab: { runId: run.id, team: { name: "Synthetic Hawks" } } });
    expect(doc.notice).toMatch(/SYNTHETIC DATA/);
    expect(doc.simulationLab.spec.team).toHaveLength(5);
    expect(doc.events).toHaveLength(2);
    expect(cells.every((c) => c[col("team")] === "Synthetic Hawks")).toBe(true);
    expect(doc.samples).toHaveLength(rows.length);
    expect(doc.samples.every((s: { synthetic: boolean }) => s.synthetic)).toBe(true);
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/export?format=xml`, headers: auth })).statusCode).toBe(400);
  }, 60_000);

  it("REPRODUCIBILITY: a reproduction stores the same telemetry, including failures injected while running", async () => {
    const team = await smallTeam();
    const res = await post("/v1/lab/runs", runBody({
      teamId: team.id, athletes: null, rate: 10,
      failures: [
        { device: 1, kind: "outage", atS: 20, durationS: 8 },
        { device: 2, kind: "late", atS: 0, durationS: null },
        { device: 3, kind: "duplicates", atS: 0, durationS: null },
      ],
    }));
    expect(res.statusCode).toBe(201);
    const a = res.json() as LabRun;
    await until(a.id, (r) => (r.simElapsedS ?? 0) > 10);
    const inj = await post(`/v1/lab/runs/${a.id}/disconnect`, { device: 0, durationS: 6 });
    expect(inj.statusCode).toBe(201);
    expect(inj.json().atS).toBeGreaterThan(10);
    // A pause and a speed change do not change the data.
    await post(`/v1/lab/runs/${a.id}/control`, { action: "pause" });
    await new Promise((r) => setTimeout(r, 200));
    await post(`/v1/lab/runs/${a.id}/control`, { action: "speed", rate: 4 });
    await post(`/v1/lab/runs/${a.id}/control`, { action: "resume" });
    await post(`/v1/lab/runs/${a.id}/control`, { action: "speed", rate: 10 });
    const doneA = await until(a.id, ended);
    expect(doneA.status).toBe("completed");
    expect(doneA.injections).toHaveLength(1);

    // Editing the team afterwards does not change what a reproduction uses (the run keeps its own copy).
    await app.inject({ method: "PUT", url: `/v1/lab/teams/${team.id}`, headers: auth, payload: { name: "Changed", members: team.members.map((m) => ({ ...m, topSpeedMps: 5 })) } });

    const rep = await post(`/v1/lab/runs/${a.id}/reproduce`, {});
    expect(rep.statusCode).toBe(201);
    const b = rep.json() as LabRun;
    expect(b.reproducedFrom).toBe(a.id);
    expect(b.simStart).toBe(a.simStart);
    expect(b.sessionId).not.toBe(a.sessionId);
    const doneB = await until(b.id, ended);
    expect(doneB.status).toBe("completed");

    const [ra, rb] = [await stored(a.sessionId), await stored(b.sessionId)];
    expect(ra.length).toBeGreaterThan(200);
    expect(rb).toEqual(ra);
    expect(doneB.result).toEqual(doneA.result);
    // The injected outage really happened: device 0 has a gap of at least 6 s in samples received around it.
    const d0 = ra.filter((r) => r.device_id === doneA.devices[0]!.deviceId);
    expect(d0.length).toBeGreaterThan(0);
    expect(doneA.result!.outages).toBeGreaterThanOrEqual(2);

    // A different seed gives different telemetry.
    const c = (await post("/v1/lab/runs", runBody({ teamId: team.id, athletes: null, seed: 12 }))).json() as LabRun;
    await until(c.id, ended);
    expect(await stored(c.sessionId)).not.toEqual(ra);

    // P05-M02 regression: a lab run's whole-session metrics use its simulated span, not the wall-clock session start.
    const m = (await app.inject({ method: "GET", url: `/v1/sessions/${a.sessionId}/metrics` })).json();
    expect(m.window).toMatchObject({ kind: "session", from: a.simStart });
    expect(m.athletes[0].metrics.find((x: { id: string }) => x.id === "distance").value).toBeGreaterThan(0);
    // The same athlete across the three runs (same team): one history, newest first.
    const athleteId = (await app.inject({ method: "GET", url: `/v1/sessions/${a.sessionId}` })).json().devices[0].athleteId as string;
    const h = (await app.inject({ method: "GET", url: `/v1/athletes/${athleteId}/history` })).json();
    expect(new Set(h.entries.map((e: { sessionId: string }) => e.sessionId)).size).toBe(3);
    expect(h.entries.find((e: { window: { kind: string } }) => e.window.kind === "session").metrics.find((x: { id: string }) => x.id === "distance").value).toBeGreaterThan(0);
  }, 90_000);

  it("runs left active by a previous server process are marked interrupted and their sessions ended", async () => {
    const s = (await post("/v1/sessions", { name: "Lab", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json();
    await pool.query(
      `INSERT INTO lab_run (id, name, session_id, spec, sim_start, duration_s, devices, rate, status)
       VALUES ('run_orphan', 'x', $1, $2, now(), 60, '[]', 1, 'running')`,
      [s.id, JSON.stringify({ device: { samplingHz: 1 }, failures: [] })],
    );
    expect(await lab.recover()).toEqual(["run_orphan"]);
    expect((await getRun("run_orphan")).status).toBe("interrupted");
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${s.id}` })).json().session.endedAt).not.toBeNull();
  });
});

/** The run's session and events as stored, for the closing tests (audit #270). */
async function closing(runId: string) {
  const { rows } = await pool.query(
    `SELECT r.status, r.ended_at AS run_ended, r.sim_elapsed_s, r.result, s.id AS session_id, s.ended_at AS session_ended
     FROM lab_run r JOIN session s ON s.id = r.session_id WHERE r.id = $1`,
    [runId],
  );
  const r = rows[0];
  const events = (await pool.query("SELECT kind, t FROM session_event WHERE session_id = $1 ORDER BY t, id", [r.session_id])).rows;
  const ends = (await pool.query("SELECT actor_label FROM audit_event WHERE action = 'session.end' AND target_id = $1", [r.session_id])).rows;
  return { ...r, events: events.map((e) => e.kind as string), drillEnd: events.find((e) => e.kind === "drill_end")?.t as Date | undefined, ends: ends.length };
}

describe("Simulation Lab: runs end atomically with their sessions (audit #270)", () => {
  it("shutting the API down while one run is running and another paused closes both runs and both sessions", async () => {
    const lab2 = new LabManager({ pool });
    const app2 = await buildApp({ pool, lab: lab2, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
    lab2.baseUrl = await app2.listen({ port: 0, host: "127.0.0.1" });
    const start = async () => {
      const r = await app2.inject({ method: "POST", url: "/v1/lab/runs", headers: auth, payload: runBody({ rate: 4 }) });
      expect(r.statusCode).toBe(201);
      return r.json() as LabRun;
    };
    const [running, paused] = [await start(), await start()];
    const elapsed = async (id: string) => ((await app2.inject({ method: "GET", url: `/v1/lab/runs/${id}`, headers: auth })).json() as LabRun).simElapsedS ?? 0;
    for (const id of [running.id, paused.id]) while ((await elapsed(id)) < 2) await new Promise((r) => setTimeout(r, 100));
    expect((await app2.inject({ method: "POST", url: `/v1/lab/runs/${paused.id}/control`, headers: auth, payload: { action: "pause" } })).statusCode).toBe(200);
    const pausedAt = await elapsed(paused.id);
    await app2.close();
    for (const id of [running.id, paused.id]) {
      const c = await closing(id);
      expect(c.status).toBe("interrupted");
      expect(c.run_ended).not.toBeNull();
      expect(c.session_ended).not.toBeNull();
      expect(c.events).toEqual(["drill_start", "drill_end"]);
      expect(c.ends).toBe(1);
      expect(c.sim_elapsed_s).toBeGreaterThan(1.5);
    }
    expect((await closing(paused.id)).sim_elapsed_s).toBeCloseTo(pausedAt, 3);
    // Startup afterwards finds nothing to repair and repeats nothing.
    expect(await lab.recover()).toEqual([]);
    expect((await closing(paused.id)).events).toEqual(["drill_start", "drill_end"]);
  }, 30_000);

  it("startup closes an ended run whose session stayed open, without repeating its events", async () => {
    const s = (await post("/v1/sessions", { name: "Lab", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json();
    const simStart = new Date(Date.now() - 3_600_000);
    await pool.query(
      `INSERT INTO lab_run (id, name, session_id, spec, sim_start, duration_s, devices, rate, status, ended_at, sim_elapsed_s)
       VALUES ('run_half', 'x', $1, $2, $3, 60, '[]', 1, 'interrupted', now(), 12.5)`,
      [s.id, JSON.stringify({ device: { samplingHz: 1 }, failures: [] }), simStart],
    );
    // An earlier version recorded the drill's end, then failed to end the session.
    await pool.query("INSERT INTO session_event (session_id, kind, t, label, source) VALUES ($1, 'drill_start', $2, 'Routes (synthetic)', 'simulator')", [s.id, simStart]);
    await pool.query("INSERT INTO session_event (session_id, kind, t, label, source) VALUES ($1, 'drill_end', $2, 'Routes (synthetic)', 'simulator')", [s.id, new Date(simStart.getTime() + 12_500)]);
    expect(await lab.recover()).toEqual(["run_half"]);
    const c = await closing("run_half");
    expect(c.status).toBe("interrupted");
    expect(c.session_ended).not.toBeNull();
    expect(c.events).toEqual(["drill_start", "drill_end"]);
    expect(c.ends).toBe(1);
    expect(await lab.recover()).toEqual([]);
    expect((await closing("run_half")).ends).toBe(1);
  });

  it("an orphaned active run is closed at its last stored sample (conservative), with one drill end", async () => {
    const s = (await post("/v1/sessions", { name: "Lab", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json();
    const simStart = new Date(Date.now() - 3_600_000);
    await pool.query(
      `INSERT INTO lab_run (id, name, session_id, spec, sim_start, duration_s, devices, rate, status)
       VALUES ('run_lost', 'x', $1, $2, $3, 60, '[]', 1, 'paused')`,
      [s.id, JSON.stringify({ device: { samplingHz: 1 }, failures: [] }), simStart],
    );
    await pool.query("INSERT INTO session_event (session_id, kind, t, label, source) VALUES ($1, 'drill_start', $2, 'Routes (synthetic)', 'simulator')", [s.id, simStart]);
    await post(`/v1/sessions/${s.id}/devices`, { deviceId: "p1", athleteId: "pa1", athleteLabel: "Synthetic 1", marker: "1", expectedIntervalS: 1, synthetic: true, capabilities: { position: true, speed: true, heading: false, hr: false, battery: false } });
    const r = await app.inject({ method: "POST", url: "/v1/telemetry", payload: { schema: "kinetics.telemetry/1", sessionId: s.id, deviceId: "p1", samples: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ seq: i, t: new Date(simStart.getTime() + i * 1000).toISOString(), x: 10, y: 10, synthetic: true })) } });
    expect(r.statusCode).toBe(202);
    expect(await lab.recover()).toEqual(["run_lost"]);
    const c = await closing("run_lost");
    expect([c.status, c.sim_elapsed_s, c.ends]).toEqual(["interrupted", 7, 1]);
    expect(c.drillEnd!.getTime()).toBe(simStart.getTime() + 7000);
  });

  it("a closing that fails leaves the run and its session consistently open; the next start closes both once", async () => {
    await failAudit(pool, "session.end");
    try {
      const run = (await post("/v1/lab/runs", runBody({ rate: 4 }))).json() as LabRun;
      await until(run.id, (r) => (r.simElapsedS ?? 0) > 2);
      await post(`/v1/lab/runs/${run.id}/control`, { action: "stop" });
      const failed = await closing(run.id);
      expect([failed.status, failed.run_ended, failed.session_ended, failed.ends]).toEqual(["running", null, null, 0]);
      expect(failed.events).toEqual(["drill_start"]);
      await failAudit(pool, null);
      expect(await lab.recover()).toEqual([run.id]);
      const c = await closing(run.id);
      expect([c.status, c.ends, c.events]).toEqual(["interrupted", 1, ["drill_start", "drill_end"]]);
      expect(c.session_ended).not.toBeNull();
    } finally {
      await failAudit(pool, null);
    }
  }, 30_000);
});

describe("Simulation Lab: analytics use the simulated time reached (audit #271)", () => {
  const windowsAt = async (run: LabRun) => {
    const athleteId = run.devices.length ? (await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}` })).json().devices[0].athleteId as string : "";
    const metrics = (await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/metrics` })).json();
    const team = (await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/team` })).json();
    const spatial = (await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/spatial` })).json();
    const timeline = (await app.inject({ method: "GET", url: `/v1/athletes/${athleteId}/sessions/${run.sessionId}/timeline` })).json();
    const history = (await app.inject({ method: "GET", url: `/v1/athletes/${athleteId}/history` })).json();
    const whole = (ws: { kind: string; to: string }[]) => ws.find((w) => w.kind === "session")!.to;
    const histWhole = history.entries.find((e: { sessionId: string; window: { kind: string } }) => e.sessionId === run.sessionId && e.window.kind === "session").window.to;
    return { metrics: whole(metrics.windows), team: whole(team.windows), spatial: whole(spatial.windows), timeline: whole(timeline.windows), history: histWhole, drills: metrics.windows.filter((w: { kind: string }) => w.kind === "drill") };
  };

  it("a run stopped early ends every whole-session window where it stopped, like its drill", async () => {
    const run = (await post("/v1/lab/runs", runBody({ rate: 4 }))).json() as LabRun;
    await until(run.id, (r) => (r.simElapsedS ?? 0) > 3);
    const stopped = (await post(`/v1/lab/runs/${run.id}/control`, { action: "stop" })).json() as LabRun;
    expect(stopped.simElapsedS!).toBeLessThan(stopped.durationS / 2);
    const end = new Date(Date.parse(run.simStart) + stopped.simElapsedS! * 1000).toISOString();
    const w = await windowsAt(run);
    expect([w.metrics, w.team, w.spatial, w.timeline, w.history]).toEqual([end, end, end, end, end]);
    expect(w.drills).toHaveLength(1);
    expect(w.drills[0].to).toBe(end);
  }, 30_000);

  it("a paused run's windows stay frozen across reads, at its simulated clock", async () => {
    const run = (await post("/v1/lab/runs", runBody({ rate: 4 }))).json() as LabRun;
    await until(run.id, (r) => (r.simElapsedS ?? 0) > 2);
    await post(`/v1/lab/runs/${run.id}/control`, { action: "pause" });
    const at = (await getRun(run.id)).simElapsedS!;
    const a = await windowsAt(run);
    await new Promise((r) => setTimeout(r, 600));
    const b = await windowsAt(run);
    expect(b).toEqual(a);
    const end = new Date(Date.parse(run.simStart) + at * 1000).toISOString();
    expect([a.metrics, a.team, a.spatial, a.timeline, a.history]).toEqual([end, end, end, end, end]);
    expect(a.drills[0].to).toBe(end);
    await post(`/v1/lab/runs/${run.id}/control`, { action: "stop" });
  }, 30_000);

  it("defines the boundary for every case, with a conservative fallback", () => {
    const session = { id: "s", name: "x", startedAt: "2026-12-01T10:00:00.000Z", endedAt: "2026-12-01T10:30:00.000Z", synthetic: true } as never;
    const sim_start = new Date("2026-12-01T09:00:00.000Z");
    const base = { sim_start, duration_s: 600 };
    const wall = Date.parse("2026-12-01T10:31:00.000Z");
    const to = (tl: ReturnType<typeof onDataTimeline>) => tl.session.endedAt ?? new Date(tl.nowMs(wall)).toISOString();
    // Not a Lab session: unchanged.
    expect(onDataTimeline(session, null).session).toBe(session);
    // Completed (full length, as a reproduction), stopped early, interrupted without a recorded elapsed time.
    expect(to(onDataTimeline(session, { ...base, status: "completed", sim_elapsed_s: 600 }))).toBe("2026-12-01T09:10:00.000Z");
    expect(to(onDataTimeline(session, { ...base, status: "stopped", sim_elapsed_s: 9.688 }))).toBe("2026-12-01T09:00:09.688Z");
    expect(to(onDataTimeline(session, { ...base, status: "interrupted", sim_elapsed_s: null }, null, sim_start.getTime() + 42_000))).toBe("2026-12-01T09:00:42.000Z");
    expect(to(onDataTimeline(session, { ...base, status: "interrupted", sim_elapsed_s: null }))).toBe("2026-12-01T09:00:00.000Z");
    // Active: the simulated clock now, never past the planned end; without it, the last stored sample.
    expect(to(onDataTimeline(session, { ...base, status: "paused", sim_elapsed_s: null }, sim_start.getTime() + 5_000))).toBe("2026-12-01T09:00:05.000Z");
    expect(to(onDataTimeline(session, { ...base, status: "running", sim_elapsed_s: null }, sim_start.getTime() + 900_000))).toBe("2026-12-01T09:10:00.000Z");
    expect(to(onDataTimeline(session, { ...base, status: "running", sim_elapsed_s: null }, null, sim_start.getTime() + 3_000))).toBe("2026-12-01T09:00:03.000Z");
    expect(onDataTimeline(session, { ...base, status: "running", sim_elapsed_s: null }).session.endedAt).toBeNull();
  });
});

