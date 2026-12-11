import { expect, test } from "@playwright/test";
import { fieldToGeo, type FieldCalibration } from "@kinetics/field";
import type { SessionSummary, TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT, TOKEN } from "../playwright.config";

/**
 * P01-M04 phone publisher, exercised in desktop Chromium with EMULATED
 * geolocation. This is not an iPhone or Safari test: it proves the page, the
 * gateway and the ingestion path; physical iPhone testing is documented in
 * docs/iphone-testing.md and recorded separately.
 */

const API = `http://127.0.0.1:${API_PORT}`;
// An arbitrary test point (open water off Honolulu), not anyone's real location.
const ORIGIN = { latitude: 21.25, longitude: -157.9, accuracy: 4 };
const BEARING = 30;
const cal: FieldCalibration = { originLat: ORIGIN.latitude, originLon: ORIGIN.longitude, bearingDeg: BEARING };
const WALK = [
  { x: 10, y: 5 },
  { x: 20, y: 5 },
  { x: 30, y: 12 },
];

test.use({ permissions: ["geolocation"], geolocation: ORIGIN });

test("a developer test session records a phone's browser location through the production API", async ({ page, context, request }) => {
  const name = `E2E developer test ${Date.now()}`;
  await page.goto("/publish");
  await expect(page.getByText("Adult developer test only")).toBeVisible();

  await page.getByLabel("Ingestion token").fill(TOKEN);
  await page.getByLabel("Session name").fill(name);
  await page.getByRole("button", { name: "Use my current location" }).click();
  await expect(page.getByTestId("origin")).toContainText("21.250000, -157.900000");
  await page.getByLabel(/Field direction/).fill(String(BEARING));

  // Consent is required, client-side and server-side.
  await page.getByRole("button", { name: "Create session and continue" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Confirm that you are an adult developer" })).toBeVisible();
  await page.getByLabel(/I am an adult developer/).check();
  await page.getByRole("button", { name: "Create session and continue" }).click();
  await expect(page.getByTestId("publisher-state")).toHaveText("Ready");

  await page.getByRole("button", { name: "Start sending my location" }).click();
  await expect(page.getByTestId("publisher-state")).toContainText("Recording");
  await expect(page.getByTestId("fix")).toContainText("±4.0 m");
  for (const p of WALK) {
    const g = fieldToGeo(p, cal);
    await context.setGeolocation({ latitude: g.lat, longitude: g.lon, accuracy: 3 });
    await page.waitForTimeout(300); // distinct fix timestamps
  }
  await expect(page.getByTestId("counts")).toContainText("4 sent", { timeout: 10_000 });
  await expect(page.getByTestId("connection")).toContainText("sent");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByTestId("publisher-state")).toHaveText("Stopped");

  const sessions = (await (await request.get(`${API}/v1/sessions`)).json()) as { sessions: SessionSummary[] };
  const session = sessions.sessions.find((s) => s.name === name)!;
  expect(session).toMatchObject({ synthetic: false, purpose: "developer_test", field: cal });

  const traj = (await (await request.get(`${API}/v1/sessions/${session.id}/trajectory`)).json()) as TrajectoryResponse;
  expect(traj.devices).toHaveLength(1);
  const samples = traj.devices[0]!.samples;
  expect(samples.map((s) => s.seq)).toEqual([0, 1, 2, 3]);
  for (const s of samples) {
    expect(s).toMatchObject({ synthetic: false, positionInput: "geographic", hr: null, battery: null });
    // Chromium's emulated fixes carry no speed or course: unknown stays null, never 0.
    expect(s.speed).toBeNull();
    expect(s.heading).toBeNull();
  }
  expect(samples[0]!.hAcc).toBe(4);
  expect(Math.hypot(samples[0]!.x!, samples[0]!.y!)).toBeLessThan(0.01);
  WALK.forEach((p, i) => {
    const s = samples[i + 1]!;
    expect(s.hAcc).toBe(3);
    expect(Math.abs(s.x! - p.x)).toBeLessThan(0.01);
    expect(Math.abs(s.y! - p.y)).toBeLessThan(0.01);
  });

  // Ending the session from the phone stops the server accepting its telemetry.
  await page.getByRole("button", { name: "End the session on the server" }).click();
  await expect(page.getByTestId("stop-reason")).toContainText("Session ended");

  // The coach's views label it as real developer data, not synthetic.
  await page.goto("/");
  const item = page.getByTestId("session-item").filter({ hasText: name });
  await expect(item).toContainText("DEVELOPER TEST");
  await item.getByRole("link", { name: "Replay" }).click();
  await expect(page.getByText("DEVELOPER TEST · REAL LOCATION")).toBeVisible();
  await expect(page.getByTestId("replay-source")).toContainText("4 stored samples");
});

test("the publish gateway forwards only the publisher's routes, and only with the token", async ({ request }) => {
  const ok = { authorization: `Bearer ${TOKEN}` };
  // Not on the allowlist (reads that are not the publisher's, or admin routes): not found.
  expect((await request.get("/api/publish/v1/sessions", { headers: ok })).status()).toBe(404);
  expect((await request.get("/api/publish/v1/sessions/ses_x/trajectory", { headers: ok })).status()).toBe(404);
  expect((await request.get("/api/publish/health", { headers: ok })).status()).toBe(404);
  // On the allowlist but without the right token: unauthorized, and nothing reaches the API.
  expect((await request.post("/api/publish/v1/sessions", { data: { name: "x" } })).status()).toBe(401);
  expect((await request.post("/api/publish/v1/sessions", { headers: { authorization: "Bearer wrong" }, data: { name: "x" } })).status()).toBe(401);
  // A real session without consent is refused by the API itself.
  const r = await request.post("/api/publish/v1/sessions", {
    headers: ok,
    data: { name: "no consent", synthetic: false, purpose: "developer_test", field: { originLat: 0, originLon: 0, bearingDeg: 0 } },
  });
  expect(r.status()).toBe(400);
});
