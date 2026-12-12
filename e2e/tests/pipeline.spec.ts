import { apiTarget, expect, test, token } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, credentialKey, runPhantomDevice, runPhantomSquad } from "@kinetics/simulator";
import { TELEMETRY_SCHEMA_ID, type TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT } from "../playwright.config";

const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);

test("a phantom device's telemetry is persisted, streamed live and replayable", async ({ page, request }) => {
  const [spec] = buildRoster(1, SYNTHETIC_DEMO_FIELD, 1, "none");
  const session = await createSyntheticSession(target, { field: SYNTHETIC_DEMO_FIELD, hz: 1, name: "E2E phantom jog", roster: [spec!] });

  await page.goto(`/sessions/${session.id}/data`);
  await expect(page.getByRole("heading", { name: "E2E phantom jog" })).toBeVisible();
  await expect(page.getByText("SYNTHETIC DATA")).toBeVisible();
  await expect(page.getByTestId("socket-state")).toHaveText("Connected");

  // The phantom transmits at 1 Hz through the real ingestion API.
  const COUNT = 6;
  const run = runPhantomDevice({ target, sessionId: session.id, spec: spec!, field: SYNTHETIC_DEMO_FIELD, hz: 1, count: COUNT });

  // Watch the athlete move in the browser.
  const dot = page.getByTestId("athlete-dot");
  await expect(dot).toBeVisible({ timeout: 10_000 });
  const positions = new Set<string>();
  const deadline = Date.now() + (COUNT + 3) * 1000;
  while (Date.now() < deadline && positions.size < 4) {
    positions.add(`${await dot.getAttribute("data-x")},${await dot.getAttribute("data-y")}`);
    await page.waitForTimeout(250);
  }
  expect(positions.size).toBeGreaterThanOrEqual(4);
  await expect(page.getByTestId("device-state")).toContainText("Live");

  const result = await run;
  expect(result).toMatchObject({
    deviceId: spec!.deviceId, samplesTaken: COUNT, samplesAccepted: COUNT, duplicates: 0, rejectedBatches: 0, pending: 0,
  });
  await expect(dot).toHaveAttribute("data-seq", String(COUNT - 1));

  // Recorded movement is retrievable from the database, in order.
  const res = await request.get(`${API}/v1/sessions/${session.id}/trajectory`);
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as TrajectoryResponse;
  const samples = body.devices[0]!.samples;
  expect(samples.map((s) => s.seq)).toEqual([...Array(COUNT).keys()]);
  for (const s of samples) {
    expect(s.synthetic).toBe(true);
    expect(s.x).not.toBeNull();
    expect(s.hr).not.toBe(0); // test signal or unknown (null) — never 0
  }

  // …and drawn as a path in the browser.
  await page.getByRole("button", { name: "Show recorded paths" }).click();
  await expect(page.getByTestId("recorded-count")).toHaveText(`${COUNT} samples recorded (from the database)`);
  await expect(page.getByTestId("recorded-path")).toBeVisible();
});

test("ending the session stops tracking and is shown live", async ({ page, request }) => {
  const [spec] = buildRoster(1, SYNTHETIC_DEMO_FIELD, 5, "none");
  const deviceId = spec!.deviceId;
  const session = await createSyntheticSession(target, { field: SYNTHETIC_DEMO_FIELD, hz: 5, name: "E2E end session", roster: [spec!] });
  await runPhantomDevice({ target, sessionId: session.id, spec: spec!, field: SYNTHETIC_DEMO_FIELD, hz: 5, count: 2 });

  await page.goto(`/sessions/${session.id}/data`);
  await expect(page.getByTestId("socket-state")).toHaveText("Connected");
  await expect(page.getByTestId("athlete-dot")).toHaveAttribute("data-seq", "1");

  const headers = { authorization: `Bearer ${token()}` };
  expect((await request.post(`${API}/v1/sessions/${session.id}/end`, { headers })).ok()).toBe(true);
  await expect(page.getByTestId("socket-state")).toContainText("Session ended");
  await expect(page.getByTestId("device-state")).toContainText("Offline");

  // The device's own credential, which worked while the session ran, is refused once it has ended.
  const credential = target.deviceTokens?.get(credentialKey(session.id, deviceId));
  expect(credential).toMatch(/^kd_/);
  const late = await request.post(`${API}/v1/telemetry`, {
    headers: { authorization: `Bearer ${credential}` },
    data: { schema: TELEMETRY_SCHEMA_ID, sessionId: session.id, deviceId, samples: [{ seq: 99, t: new Date().toISOString(), synthetic: true }] },
  });
  expect(late.status()).toBe(409);
});

test("22 phantom athletes with injected faults: all shown, faults visible, nothing breaks", async ({ page, request }) => {
  test.setTimeout(120_000);
  const HZ = 2;
  const COUNT = 50; // 25 s per device; the disconnect fault starts at 15 s
  const field = SYNTHETIC_DEMO_FIELD;
  const roster = buildRoster(22, field, HZ, "demo");
  const session = await createSyntheticSession(target, { field, hz: HZ, name: "E2E squad", roster });

  const consoleErrors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(e.message));

  await page.goto(`/sessions/${session.id}/data`);
  await expect(page.getByTestId("socket-state")).toHaveText("Connected");
  await expect(page.getByTestId("athlete-row")).toHaveCount(22); // registered, not yet transmitting

  const events: string[] = [];
  const run = runPhantomSquad({
    target, sessionId: session.id, roster, field, hz: HZ, count: COUNT,
    onEvent: (e) => { if (e.kind !== "sent") events.push(`${e.deviceId} ${e.kind} ${e.detail ?? ""}`); },
  });

  const row = (marker: string) => page.getByTestId("athlete-row").filter({ has: page.locator(`td:first-child:text-is("${marker}")`) });

  // Every athlete appears on the field through the real pipeline.
  await expect(page.getByTestId("athlete-dot")).toHaveCount(22, { timeout: 15_000 });
  await expect(page.getByTestId("status-counts")).toContainText("22 live", { timeout: 15_000 });

  // Missing values render as explained dashes, never 0, and do not break rendering.
  await expect(row("1").getByTestId("hr")).toHaveText(/\d+ bpm/); // hr-capable phantom (test signal)
  await expect(row("2").getByTestId("hr")).toHaveText("— no sensor");
  await expect(row("18")).toContainText("— not reported"); // no battery capability
  await expect(row("19").getByTestId("position")).toHaveText("! no fix", { timeout: 15_000 }); // GNSS gap

  // Duplicates and late arrivals are counted, not double-stored.
  await expect(row("20").getByTestId("counters")).toHaveText(/^\d+ · [1-9]\d* · 0$/, { timeout: 10_000 });
  await expect(row("21").getByTestId("counters")).toHaveText(/^\d+ · 0 · [1-9]\d*$/, { timeout: 10_000 });

  // The disconnected device becomes visibly stale, then offline; its last-known marker is not drawn as live.
  const silent = page.locator('[data-testid="athlete-dot"][data-device="phantom-22"]');
  await expect(row("22").getByTestId("device-state")).toContainText("Stale", { timeout: 25_000 });
  await expect(silent).toHaveAttribute("data-state", "stale");
  await expect(row("22").getByTestId("device-state")).toContainText("Offline", { timeout: 15_000 });
  await expect(silent).toHaveAttribute("data-state", "offline");
  await expect(row("1").getByTestId("device-state")).toContainText("Live");

  const results = await run;
  // The malformed packet was rejected by the API (400), not stored.
  expect(events.some((e) => e.startsWith("phantom-18 invalid-sent") && e.includes("→ 400"))).toBe(true);
  expect(results.every((r) => r.rejectedBatches === 0)).toBe(true);

  // Stored data matches what devices delivered: each seq once.
  const traj = (await (await request.get(`${API}/v1/sessions/${session.id}/trajectory`)).json()) as TrajectoryResponse;
  expect(traj.devices).toHaveLength(22);
  const accepted = results.reduce((n, r) => n + r.samplesAccepted, 0);
  expect(traj.devices.reduce((n, d) => n + d.samples.length, 0)).toBe(accepted);
  for (const d of traj.devices) expect(new Set(d.samples.map((s) => s.seq)).size).toBe(d.samples.length);
  const gaps = traj.devices.find((d) => d.deviceId === "phantom-19")!.samples.filter((s) => s.x === null);
  expect(gaps.length).toBeGreaterThan(0);
  expect(gaps.every((s) => s.hAcc === null && s.positionInput === null)).toBe(true);
  expect(traj.devices.find((d) => d.deviceId === "phantom-04")!.samples[0]!.positionInput).toBe("field");

  expect(consoleErrors).toEqual([]);
  await page.screenshot({ path: "test-results/p01-m02-squad.png", fullPage: true });
});
