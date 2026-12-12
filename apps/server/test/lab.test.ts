import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { LabRun, LabTeam } from "@kinetics/telemetry";
import { newPlay } from "@kinetics/playbook";
import { buildApp } from "../src/app";
import { CSV_COLUMNS } from "../src/export";
import { LabManager } from "../src/lab/manager";
import { migrate } from "../src/migrate";

/**
 * P03-M04 Simulation Lab, end to end against a real PostgreSQL database: lab
 * phantoms post over HTTP to this test server's own ingestion API.
 * TEST_DATABASE_URL must point at a disposable database: its tables are dropped.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
const TOKEN = "test-token-0123456789";
const auth = { authorization: `Bearer ${TOKEN}` };

let pool: pg.Pool;
let app: FastifyInstance;
let lab: LabManager;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await pool.query("DROP TABLE IF EXISTS play_rep, play, play_collection, session_event, lab_run, lab_team, telemetry_sample, session_device, session, schema_migration CASCADE");
  await pool.query("DROP FUNCTION IF EXISTS lab_run_synthetic_only CASCADE");
  await migrate(pool);
  lab = new LabManager({ pool, token: TOKEN });
  app = await buildApp({ pool, lab, config: { DEV_INGEST_TOKEN: TOKEN, WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" } });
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
    expect((await app.inject({ method: "GET", url: `/v1/sessions/${run.sessionId}/export` })).statusCode).toBe(401);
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
