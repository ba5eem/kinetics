import { devices, type Browser, type BrowserContextOptions } from "@playwright/test";
import { expect, test } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { RosterEntry, SeasonDetail, TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT } from "../playwright.config";

/**
 * P07-M04 in the browser: a coach records consent and invites an athlete's device with a QR code and code; the
 * athlete's phone (a second browser with no account, emulating an iPhone) confirms who it is for and what will be
 * shared, then joins. A session code join waits for the coach, who matches the number. In an adult developer test,
 * an invited phone sends its (emulated) location and stops when the coach removes it. Not an iPhone test: Chromium
 * with an iPhone viewport and user agent. Codes, expiry, rate limits and isolation: apps/server/test/enrollment.test.ts.
 */

const API = `http://127.0.0.1:${API_PORT}`;
// An arbitrary test point (open water off Honolulu), not anyone's real location.
const SPOT = { latitude: 21.26, longitude: -157.91, accuracy: 5 };

async function phone(browser: Browser, extra: BrowserContextOptions = {}) {
  const { defaultBrowserType: _, ...iphone } = devices["iPhone 13"];
  void _;
  const ctx = await browser.newContext({ ...iphone, storageState: { cookies: [], origins: [] }, ...extra });
  return { ctx, page: await ctx.newPage() };
}

test("a coach invites an athlete's device; a session-code join is approved by matching numbers", async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const team = (await (await request.post(`${API}/v1/teams`, { data: { name: `E2E Enroll ${stamp}`, synthetic: true } })).json()).id as string;
  const season = (await (await request.post(`${API}/v1/teams/${team}/seasons`, { data: { name: "Fall", startsOn: "2026-08-10" } })).json()).id as string;
  await request.post(`${API}/v1/seasons/${season}/roster/synthetic`, { data: { count: 3 } });
  const roster = ((await (await request.get(`${API}/v1/seasons/${season}`)).json()) as SeasonDetail).roster as RosterEntry[];
  const practice = (await (await request.post(`${API}/v1/sessions`, { data: { name: `Enroll practice ${stamp}`, synthetic: true, field: SYNTHETIC_DEMO_FIELD, seasonId: season, kind: "practice" } })).json()).id as string;
  const [first, second] = roster;

  // The live view links to enrollment.
  await page.goto(`/sessions/${practice}`);
  await page.getByTestId("session-enroll-link").click();
  await expect(page.getByRole("heading", { name: "Devices and enrollment" })).toBeVisible();
  const row = (name: string) => page.getByTestId("enroll-athlete").filter({ hasText: name });
  await expect(page.getByTestId("enroll-athlete")).toHaveCount(3);
  await expect(row(first!.displayName)).toContainText("None on record");
  await expect(row(first!.displayName).getByRole("button", { name: "Invite" })).toHaveCount(0); // offered only once consent is on record

  // Consent first, then the invitation.
  await row(first!.displayName).getByRole("button", { name: "Record consent" }).click();
  await expect(page.getByLabel("How")).toHaveValue("synthetic");
  await page.getByRole("button", { name: "Save consent" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Consent recorded" })).toBeVisible();
  await expect(row(first!.displayName)).toContainText("Current · parent or guardian · synthetic");
  await page.getByLabel("Codes work for").selectOption("5");
  await row(first!.displayName).getByRole("button", { name: "Invite" }).click();
  await expect(page.getByTestId("enroll-qr")).toBeVisible();
  const code = (await page.getByTestId("enroll-code-text").textContent())!.trim();
  expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  await expect(page.getByTestId("enroll-code-status")).toContainText(/Open · [45] min/);

  // The athlete's phone opens the QR code's address: the code leaves the address at once.
  const a = await phone(browser);
  await a.page.goto(`/enroll#${code}`);
  await expect(a.page.getByTestId("enroll-invitee")).toContainText(`This invitation is for ${first!.displayName}`);
  expect(new URL(a.page.url()).hash).toBe("");
  await expect(a.page.getByTestId("enroll-org")).toHaveText("E2E Test Organization");
  await expect(a.page.getByTestId("enroll-disclosure")).toContainText("only during this session");
  const join = a.page.getByRole("button", { name: "Join this session" });
  await expect(join).toBeDisabled();
  await a.page.getByLabel(`I am ${first!.displayName}`).check();
  await expect(join).toBeDisabled();
  await a.page.getByLabel(/I have read what this device will share/).check();
  await join.click();
  await expect(a.page.getByTestId("enroll-done")).toContainText(`Joined as ${first!.displayName}`);
  await expect(a.page.getByTestId("enroll-synthetic-note")).toBeVisible();
  expect(await a.page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toMatch(/kd_|kr_/);

  // The coach sees how it joined; the code is used up.
  const device = page.getByTestId("enroll-device").filter({ hasText: first!.displayName });
  await expect(device).toContainText("Invitation");
  await expect(device).toContainText("iPhone · Safari");
  await expect(device).toContainText("identity confirmed");
  await expect(device.getByTestId("enroll-device-permission")).toContainText("Sending allowed");
  await expect(page.getByTestId("enroll-code-status")).toContainText("Used");
  // The same code again: refused.
  const again = await phone(browser);
  await again.page.goto("/enroll");
  await again.page.getByLabel("Code from your coach").fill(code);
  await again.page.getByRole("button", { name: "Continue" }).click();
  await expect(again.page.getByRole("alert").filter({ hasText: "already been used" })).toBeVisible();
  await again.ctx.close();

  // A session code: the second athlete chooses their name; the coach approves when the numbers match.
  await request.post(`${API}/v1/roster-athletes/${second!.athleteId}/consents`, { data: { givenBy: "athlete", method: "synthetic", givenOn: "2026-08-01" } });
  await page.getByRole("button", { name: "Open a session code" }).click();
  await expect(page.getByTestId("enroll-code-text")).toHaveText(/^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/);
  const sessionCode = (await page.getByTestId("enroll-code-text").textContent())!.trim();
  expect(sessionCode).toMatch(/^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/);
  const b = await phone(browser);
  await b.page.goto("/enroll");
  await b.page.getByLabel("Code from your coach").fill(sessionCode.toLowerCase());
  await b.page.getByRole("button", { name: "Continue" }).click();
  // Only athletes with consent who are not yet in the session are offered.
  await expect(b.page.getByRole("radio")).toHaveCount(1);
  await b.page.getByRole("radio", { name: new RegExp(second!.displayName) }).check();
  await b.page.getByLabel(/I have read what this device will share/).check();
  await b.page.getByRole("button", { name: "Ask to join" }).click();
  const match = (await b.page.getByTestId("enroll-match").textContent())!.trim();
  expect(match).toMatch(/^\d{4}$/);
  const req = page.getByTestId("enroll-request").filter({ hasText: second!.displayName });
  await expect(req).toContainText(match, { timeout: 10_000 });
  await req.getByRole("button", { name: "Approve" }).click();
  await expect(b.page.getByTestId("enroll-done")).toContainText(`Joined as ${second!.displayName}`, { timeout: 10_000 });
  const d2 = page.getByTestId("enroll-device").filter({ hasText: second!.displayName });
  await expect(d2).toContainText("Session code, approved");

  // Removing a device stops its permission.
  await d2.getByRole("button", { name: "Remove" }).click();
  await d2.getByRole("button", { name: "Stop this device" }).click();
  await expect(d2.getByTestId("enroll-device-permission")).toContainText("Removed");
  await a.ctx.close();
  await b.ctx.close();
});

test("an invited phone in an adult developer test sends its location until the coach removes it", async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const name = `E2E enrolled developer test ${Date.now()}`;
  const session = (await (await request.post(`${API}/v1/sessions`, {
    data: { name, synthetic: false, purpose: "developer_test", adultDeveloperConsent: true, field: { originLat: SPOT.latitude, originLon: SPOT.longitude, bearingDeg: 0 } },
  })).json()).id as string;
  await page.goto(`/sessions/${session}/enroll`);
  await expect(page.getByText("This is an adult developer test")).toBeVisible();
  await page.getByLabel("Name on the field").fill("E2E dev tester");
  await page.getByLabel("Marker").fill("D");
  await page.getByRole("button", { name: "Invite" }).click();
  const code = (await page.getByTestId("enroll-code-text").textContent())!.trim();

  const p = await phone(browser, { permissions: ["geolocation"], geolocation: SPOT });
  await p.page.goto(`/enroll#${code}`);
  await p.page.getByLabel("I am E2E dev tester").check();
  await p.page.getByLabel(/I have read what this device will share/).check();
  const join = p.page.getByRole("button", { name: "Join this session" });
  await expect(join).toBeDisabled(); // the adult self-test confirmation is still missing
  await p.page.getByLabel(/I am an adult, testing on myself/).check();
  await join.click();
  await expect(p.page.getByTestId("enroll-done")).toContainText("Joined as E2E dev tester");
  await expect(p.page.getByTestId("publisher-state")).toHaveText("Ready");
  await p.page.getByRole("button", { name: "Start sending my location" }).click();
  await expect(p.page.getByTestId("counts")).toContainText(/[1-9]\d* sent/, { timeout: 10_000 });

  const traj = (await (await request.get(`${API}/v1/sessions/${session}/trajectory`)).json()) as TrajectoryResponse;
  expect(traj.devices[0]!.athleteLabel).toBe("E2E dev tester");
  expect(traj.devices[0]!.samples[0]).toMatchObject({ synthetic: false, hAcc: 5 });

  // The coach removes the device: its next batch is refused and the phone stops.
  const device = page.getByTestId("enroll-device").filter({ hasText: "E2E dev tester" });
  await expect(device).toContainText("Invitation");
  await device.getByRole("button", { name: "Remove" }).click();
  await device.getByRole("button", { name: "Stop this device" }).click();
  await p.ctx.setGeolocation({ latitude: SPOT.latitude + 0.0001, longitude: SPOT.longitude, accuracy: 5 });
  await expect(p.page.getByTestId("stop-reason")).toContainText("no longer accepts", { timeout: 10_000 });
  await expect(p.page.getByTestId("publisher-state")).toHaveText("Stopped");
  await p.ctx.close();
});
