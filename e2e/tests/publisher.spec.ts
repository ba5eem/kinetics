import { expect, test } from "./auth";
import { fieldToGeo, type FieldCalibration } from "@kinetics/field";
import type { SessionSummary, TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT } from "../playwright.config";

/**
 * P01-M04 phone publisher, exercised in desktop Chromium with EMULATED
 * geolocation. This is not an iPhone or Safari test: it proves the page, the
 * sign-in, the device credential and the ingestion path; physical iPhone testing
 * is documented in docs/iphone-testing.md and recorded separately.
 * P07-M01: the coach's sign-in creates the session; the phone sends with the
 * device credential issued for it, which is never stored in the browser.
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
  // The device credential lives in the page's memory only.
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toMatch(/kt_|kd_|ks_/);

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
  await expect(page.getByTestId("end-result")).toContainText("Session ended");

  // The coach's views label it as real developer data, not synthetic.
  await page.goto("/");
  const item = page.getByTestId("session-item").filter({ hasText: name });
  await expect(item).toContainText("DEVELOPER TEST");
  await item.getByRole("link", { name: "Replay" }).click();
  await expect(page.getByText("DEVELOPER TEST · REAL LOCATION")).toBeVisible();
  await expect(page.getByTestId("replay-source")).toContainText("4 stored samples");
});

test("the publisher keeps no secret in the browser's storage, and telemetry needs a device credential", async ({ page, request }) => {
  await page.goto("/publish");
  await expect(page.getByText("Adult developer test only")).toBeVisible();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toMatch(/kt_|kd_|ks_/);
  // The coach's API token is not a device credential.
  const r = await request.post(`${API}/v1/telemetry`, { data: { schema: "x", sessionId: "ses_x", deviceId: "d", samples: [] } });
  expect([401, 403]).toContain(r.status());
});

test("fixes taken while a batch is in flight stay queued and are all delivered (#6)", async ({ page, context, request }) => {
  const name = `E2E delayed gateway ${Date.now()}`;
  await page.goto("/publish");
  await page.getByLabel("Session name").fill(name);
  await page.getByRole("button", { name: "Use my current location" }).click();
  await page.getByLabel(/I am an adult developer/).check();
  await page.getByRole("button", { name: "Create session and continue" }).click();
  await expect(page.getByTestId("publisher-state")).toHaveText("Ready");
  // Hold the first telemetry batch for 3 s, so new fixes arrive while it is in flight.
  let held = 0;
  await page.route("**/v1/telemetry", async (route) => {
    if (held++ === 0) await new Promise((r) => setTimeout(r, 3000));
    await route.continue();
  });
  await page.getByRole("button", { name: "Start sending my location" }).click();
  await expect(page.getByTestId("publisher-state")).toContainText("Recording");
  await page.waitForTimeout(1300); // the first batch (the first fix) is now in flight
  for (const p of WALK) {
    const g = fieldToGeo(p, cal);
    await context.setGeolocation({ latitude: g.lat, longitude: g.lon, accuracy: 3 });
    await page.waitForTimeout(300);
  }
  await expect(page.getByTestId("counts")).toHaveText("4 taken · 4 sent · 0 queued", { timeout: 15_000 });
  await page.getByRole("button", { name: "Stop" }).click();
  const sessions = (await (await request.get(`${API}/v1/sessions`)).json()) as { sessions: SessionSummary[] };
  const session = sessions.sessions.find((s) => s.name === name)!;
  const traj = (await (await request.get(`${API}/v1/sessions/${session.id}/trajectory`)).json()) as TrajectoryResponse;
  expect(traj.devices[0]!.samples.map((s) => s.seq)).toEqual([0, 1, 2, 3]);
});

test("a viewer sees why publishing is not available, with no publisher form and no location request; loading shows no form (#100)", async ({ page, browser }) => {
  const username = `pub-viewer-${Date.now().toString(36)}`;
  const password = "viewer passphrase for testing only";
  expect((await page.request.post("/v1/admin/accounts", { data: { displayName: "E2E Publish Viewer", username, role: "viewer", password } })).status()).toBe(201);
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, permissions: [] });
  const viewer = await ctx.newPage();
  let asked = 0;
  await viewer.exposeFunction("__geoAsked", () => asked++);
  await viewer.addInitScript(() => {
    const w = window as unknown as { __geoAsked: () => void };
    const geo = navigator.geolocation;
    if (geo) {
      geo.getCurrentPosition = () => w.__geoAsked();
      geo.watchPosition = () => (w.__geoAsked(), 0);
    }
  });
  await viewer.goto("/publish");
  await viewer.getByLabel("Username").fill(username);
  await viewer.getByLabel("Password").fill(password);
  await viewer.getByTestId("signin-submit").click();
  await expect(viewer).toHaveURL(/\/publish$/);
  await expect(viewer.getByTestId("publisher-viewer")).toContainText("Publishing needs the coach role");
  await expect(viewer.getByRole("button", { name: "Create session and continue" })).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Join and continue" })).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Use my current location" })).toHaveCount(0);
  await expect(viewer.getByRole("tab")).toHaveCount(0);
  expect(asked).toBe(0);
  await viewer.getByTestId("publisher-viewer").getByRole("link", { name: "Home" }).click();
  await expect(viewer).toHaveURL(/\/$/);

  // While the account is being checked, no form is offered.
  await viewer.route("**/v1/auth/status", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await viewer.goto("/publish");
  await expect(viewer.getByTestId("publisher-checking")).toContainText("Checking your account");
  await expect(viewer.getByRole("button", { name: "Create session and continue" })).toHaveCount(0);
  await expect(viewer.getByTestId("publisher-viewer")).toBeVisible();
  await ctx.close();

  // A coach or administrator keeps the workflow.
  await page.goto("/publish");
  await expect(page.getByRole("button", { name: "Create session and continue" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use my current location" })).toBeVisible();
});
