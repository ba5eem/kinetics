import { expect, test } from "@playwright/test";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { createSyntheticSession, runPhantomDevice } from "@kinetics/simulator";
import { TELEMETRY_SCHEMA_ID, type TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT, TOKEN } from "../playwright.config";

const API = `http://127.0.0.1:${API_PORT}`;
const target = { baseUrl: API, token: TOKEN };

test("a phantom device's telemetry is persisted, streamed live and replayable", async ({ page, request }) => {
  const { session, deviceId } = await createSyntheticSession(target, { field: SYNTHETIC_DEMO_FIELD, hz: 1, name: "E2E phantom jog" });

  await page.goto(`/sessions/${session.id}`);
  await expect(page.getByRole("heading", { name: "E2E phantom jog" })).toBeVisible();
  await expect(page.getByText("SYNTHETIC DATA")).toBeVisible();
  await expect(page.getByTestId("socket-state")).toHaveText("Connected");

  // The phantom transmits at 1 Hz through the real ingestion API.
  const COUNT = 6;
  const run = runPhantomDevice({ target, sessionId: session.id, deviceId, field: SYNTHETIC_DEMO_FIELD, hz: 1, count: COUNT });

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
  expect(result).toEqual({ samplesTaken: COUNT, samplesAccepted: COUNT, duplicates: 0, pending: 0 });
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
    expect(s.hr).toBeNull(); // the phantom has no heart-rate sensor: unknown, not 0
  }

  // …and drawn as a path in the browser.
  await page.getByRole("button", { name: "Show recorded path" }).click();
  await expect(page.getByTestId("recorded-count")).toHaveText(`${COUNT} samples recorded (from the database)`);
  await expect(page.getByTestId("recorded-path")).toBeVisible();
});

test("ending the session stops tracking and is shown live", async ({ page, request }) => {
  const { session, deviceId } = await createSyntheticSession(target, { field: SYNTHETIC_DEMO_FIELD, hz: 1, name: "E2E end session" });
  await runPhantomDevice({ target, sessionId: session.id, deviceId, field: SYNTHETIC_DEMO_FIELD, hz: 5, count: 2 });

  await page.goto(`/sessions/${session.id}`);
  await expect(page.getByTestId("socket-state")).toHaveText("Connected");
  await expect(page.getByTestId("athlete-dot")).toHaveAttribute("data-seq", "1");

  const headers = { authorization: `Bearer ${TOKEN}` };
  expect((await request.post(`${API}/v1/sessions/${session.id}/end`, { headers })).ok()).toBe(true);
  await expect(page.getByTestId("socket-state")).toContainText("Session ended");
  await expect(page.getByTestId("device-state")).toContainText("Offline");

  const late = await request.post(`${API}/v1/telemetry`, {
    headers,
    data: { schema: TELEMETRY_SCHEMA_ID, sessionId: session.id, deviceId, samples: [{ seq: 99, t: new Date().toISOString(), synthetic: true }] },
  });
  expect(late.status()).toBe(409);
});
