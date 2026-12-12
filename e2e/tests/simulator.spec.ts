import { type APIRequestContext } from "@playwright/test";
import { apiTarget, expect, test } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { PROFILES, SUPPORTED_SAMPLING_HZ, buildRoster, createSyntheticSession, runPhantomDevice } from "@kinetics/simulator";
import type { TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT } from "../playwright.config";

/** P03-M01: deterministic phantom devices, through the production ingestion API and database. */

const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const field = SYNTHETIC_DEMO_FIELD;
const noSleep = async () => {};

async function stored(request: APIRequestContext, sessionId: string) {
  const res = await request.get(`${API}/v1/sessions/${sessionId}/trajectory`);
  expect(res.ok()).toBe(true);
  return ((await res.json()) as TrajectoryResponse).devices[0]!.samples;
}

test("all five sampling frequencies are stored with exact device-time spacing", async ({ request }) => {
  for (const hz of SUPPORTED_SAMPLING_HZ) {
    const roster = buildRoster(1, field, hz, "none");
    const session = await createSyntheticSession(target, { field, name: `E2E ${hz} Hz ${Date.now()}`, roster });
    const count = 20;
    // Start in the past and fast-forward, so a slow rate does not take minutes (timestamps stay in the past).
    const startMs = Date.now() - (count / hz) * 1000 - 1000;
    const r = await runPhantomDevice({ target, sessionId: session.id, spec: roster[0]!, field, count, startMs, sleep: noSleep });
    expect(r, `${hz} Hz`).toMatchObject({ samplesTaken: count, samplesAccepted: count, pending: 0 });
    const s = await stored(request, session.id);
    expect(s.map((x) => x.seq)).toEqual([...Array(count).keys()]);
    for (let i = 1; i < s.length; i++) expect(Date.parse(s[i]!.t) - Date.parse(s[i - 1]!.t), `${hz} Hz`).toBe(1000 / hz);
  }
});

test("the same seed produces identical stored telemetry, with every impairment on", async ({ request }) => {
  const profile = PROFILES["phone-gnss"]!({
    clock: { offsetMs: 300, driftPpm: 500 },
    packetLoss: { probability: 0.1, retransmit: true },
    connection: { failuresPerHour: 120, meanOutageS: 4, outages: [{ atS: 30, durationS: 10 }] },
    missing: { position: 0.05, speed: 0.05, heading: 0.05, hr: 0, battery: 0.05 },
  });
  const startMs = Date.now() - 200_000;
  const runs = [];
  for (const k of [1, 2]) {
    const roster = buildRoster(1, field, null, "none", { profile, seed: 42 });
    const session = await createSyntheticSession(target, { field, name: `E2E seed run ${k} ${Date.now()}`, roster });
    const result = await runPhantomDevice({ target, sessionId: session.id, spec: roster[0]!, field, count: 150, startMs, sleep: noSleep });
    const samples = (await stored(request, session.id)).map(({ receivedAt: _r, ...s }) => s);
    runs.push({ result, samples });
  }
  expect(runs[1]!.result).toEqual(runs[0]!.result);
  expect(runs[1]!.samples).toEqual(runs[0]!.samples);

  const { result, samples } = runs[0]!;
  expect(result.lostTransmissions + result.outages).toBeGreaterThan(0);
  expect(samples.length).toBeGreaterThan(100);
  // Unknown is null, never 0; the clock offset reached the database.
  expect(samples.some((s) => s.speed === null)).toBe(true);
  expect(samples.some((s) => s.x === null && s.lat === null && s.hAcc === null)).toBe(true);
  expect(Date.parse(samples[0]!.t) - startMs).toBe(300);
});

test("a device whose battery runs out stops by itself; the server keeps what it sent", async ({ request }) => {
  const profile = PROFILES.ideal!({ battery: { startLevel: 0.2, drainPerHour: 36, shutdownAt: 0.05 } }); // 0.01 per second
  const roster = buildRoster(1, field, 1, "none", { profile });
  const session = await createSyntheticSession(target, { field, name: `E2E battery ${Date.now()}`, roster });
  const r = await runPhantomDevice({ target, sessionId: session.id, spec: roster[0]!, field, count: 60, startMs: Date.now() - 70_000, sleep: noSleep });
  expect(r.stopReason).toBe("battery");
  expect(r.samplesTaken).toBe(15);
  const s = await stored(request, session.id);
  expect(s).toHaveLength(15);
  expect(s[14]!.battery).toBeCloseTo(0.06, 6);
});

test("the command-line simulator joins a session started elsewhere, with an API token (--session)", async ({ request }) => {
  test.setTimeout(60_000);
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { token } = await import("./auth");
  const created = await (await request.post(`${API}/v1/sessions`, { data: { name: `CLI join ${Date.now()}`, synthetic: true, field } })).json();
  const run = promisify(execFile);
  const out = await run("pnpm", ["--filter", "@kinetics/simulator", "exec", "tsx", "src/cli.ts", "--session", created.id, "--api", API, "--athletes", "2", "--faults", "none", "--count", "3", "--hz", "5", "--quiet"], {
    env: { ...process.env, KINETICS_API_TOKEN: token() },
    timeout: 50_000,
  });
  expect(out.stderr).not.toMatch(/Error/);
  const s = await (await request.get(`${API}/v1/sessions/${created.id}`)).json();
  expect(s.devices).toHaveLength(2);
});
