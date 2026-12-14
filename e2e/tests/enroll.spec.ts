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

/** A synthetic team, season, roster of `n` and practice for one test. */
async function practiceWithRoster(request: import("@playwright/test").APIRequestContext, n: number) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const team = (await (await request.post(`${API}/v1/teams`, { data: { name: `E2E Enroll ${stamp}`, synthetic: true } })).json()).id as string;
  const season = (await (await request.post(`${API}/v1/teams/${team}/seasons`, { data: { name: "Fall", startsOn: "2026-08-10" } })).json()).id as string;
  await request.post(`${API}/v1/seasons/${season}/roster/synthetic`, { data: { count: n } });
  const roster = ((await (await request.get(`${API}/v1/seasons/${season}`)).json()) as SeasonDetail).roster as RosterEntry[];
  const practice = (await (await request.post(`${API}/v1/sessions`, { data: { name: `Enroll practice ${stamp}`, synthetic: true, field: SYNTHETIC_DEMO_FIELD, seasonId: season, kind: "practice" } })).json()).id as string;
  return { roster, practice };
}

test("each consent form belongs to the athlete it was opened for (#149)", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { roster, practice } = await practiceWithRoster(request, 3);
  const [first, second, third] = roster as [RosterEntry, RosterEntry, RosterEntry];
  const consentOf = async (athleteId: string) => {
    const v = await (await request.get(`${API}/v1/sessions/${practice}/enrollment`)).json();
    return (v.roster as { athleteId: string; consent: { givenBy: string; note: string | null } | null }[]).find((a) => a.athleteId === athleteId)!.consent;
  };
  let accept = false;
  let prompts = 0;
  page.on("dialog", async (d) => {
    prompts++;
    if (accept) await d.accept();
    else await d.dismiss();
  });
  await page.goto(`/sessions/${practice}/enroll`);
  const row = (name: string) => page.getByTestId("enroll-athlete").filter({ hasText: name });
  const form = page.getByTestId("consent-form");

  // A draft for the first athlete; switching asks, and Cancel keeps it as it is.
  await row(first.displayName).getByRole("button", { name: "Record consent" }).click();
  await expect(page.getByTestId("consent-for")).toContainText(first.displayName);
  await form.getByLabel("Given by").selectOption("athlete");
  await form.getByLabel("Note (optional)").fill("First athlete only");
  await row(second.displayName).getByRole("button", { name: "Record consent" }).click();
  expect(prompts).toBe(1);
  await expect(form).toHaveAttribute("data-athlete", first.athleteId);
  await expect(form.getByLabel("Note (optional)")).toHaveValue("First athlete only");

  // Discarding it: the second athlete's form starts empty, and saving records only for them.
  accept = true;
  await row(second.displayName).getByRole("button", { name: "Record consent" }).click();
  await expect(form).toHaveAttribute("data-athlete", second.athleteId);
  await expect(page.getByTestId("consent-for")).toContainText(second.displayName);
  await expect(form.getByLabel("Note (optional)")).toHaveValue("");
  await expect(form.getByLabel("Given by")).toHaveValue("parent_guardian");
  await form.getByRole("button", { name: "Save consent" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Consent recorded for ${second.displayName}` })).toBeVisible();
  expect(await consentOf(second.athleteId)).toMatchObject({ givenBy: "parent_guardian", note: null });
  expect(await consentOf(first.athleteId)).toBeNull();

  // An untouched form switches without asking; Cancel records nothing.
  prompts = 0;
  await row(first.displayName).getByRole("button", { name: "Record consent" }).click();
  await row(third.displayName).getByRole("button", { name: "Record consent" }).click();
  expect(prompts).toBe(0);
  await expect(form).toHaveAttribute("data-athlete", third.athleteId);
  await form.getByLabel("Note (optional)").fill("Not to be saved");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toHaveCount(0);
  expect(await consentOf(third.athleteId)).toBeNull();
  expect(await consentOf(first.athleteId)).toBeNull();

  // A slow save for the third athlete: it cannot be cancelled or swapped for another athlete while in flight,
  // and its answer closes only its own form.
  await page.route((u) => u.pathname === `/sessions/${practice}/enroll`, async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  await row(third.displayName).getByRole("button", { name: "Record consent" }).click();
  await form.getByLabel("Note (optional)").fill("Third athlete");
  await form.getByRole("button", { name: "Save consent" }).click();
  await expect(form.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await row(first.displayName).getByRole("button", { name: "Record consent" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "being saved" })).toBeVisible();
  await expect(form).toHaveAttribute("data-athlete", third.athleteId);
  await expect(page.getByRole("status").filter({ hasText: `Consent recorded for ${third.displayName}` })).toBeVisible();
  await expect(form).toHaveCount(0);
  expect(await consentOf(third.athleteId)).toMatchObject({ note: "Third athlete" });
  expect(await consentOf(first.athleteId)).toBeNull();
});

test("a sent join cannot be contradicted by Do not join; refusals and repeated taps (#153)", async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const { roster, practice } = await practiceWithRoster(request, 3);
  const [first, second, third] = roster as [RosterEntry, RosterEntry, RosterEntry];
  for (const a of roster) await request.post(`${API}/v1/roster-athletes/${a.athleteId}/consents`, { data: { givenBy: "athlete", method: "synthetic", givenOn: "2026-08-01" } });
  await page.goto(`/sessions/${practice}/enroll`);
  const row = (name: string) => page.getByTestId("enroll-athlete").filter({ hasText: name });
  const devicesFor = async (athleteId: string) => {
    const v = await (await request.get(`${API}/v1/sessions/${practice}/enrollment`)).json();
    return (v.roster as { athleteId: string; enrolledDeviceId: string | null }[]).find((a) => a.athleteId === athleteId)!.enrolledDeviceId;
  };
  const invite = async (name: string) => {
    await row(name).getByRole("button", { name: "Invite" }).click();
    // The previous invitation stays on screen until the new one arrives: wait for this athlete's, so its code is read.
    await expect(page.getByRole("heading", { name: `Invitation for ${name}` })).toBeVisible();
    await expect(page.getByTestId("enroll-qr")).toBeVisible();
    return (await page.getByTestId("enroll-code-text").textContent())!.trim();
  };

  // Before anything is sent: Do not join returns to a clean code form, and nothing is registered.
  const a = await phone(browser);
  const code1 = await invite(first.displayName);
  await a.page.goto(`/enroll#${code1}`);
  await a.page.getByLabel(`I am ${first.displayName}`).check();
  await a.page.getByLabel(/I have read what this device will share/).check();
  await a.page.getByTestId("enroll-do-not-join").click();
  await expect(a.page.getByLabel("Code from your coach")).toBeVisible();
  await a.page.getByRole("button", { name: "Continue" }).click();
  await expect(a.page.getByLabel(`I am ${first.displayName}`)).not.toBeChecked();
  await expect(a.page.getByLabel(/I have read what this device will share/)).not.toBeChecked();
  expect(await devicesFor(first.athleteId)).toBeNull();

  // A slow join, tapped twice: one request; no Do not join while it is in flight; then joined.
  let claims = 0;
  await a.page.route("**/v1/enroll/claim", async (route) => {
    claims++;
    await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  await a.page.getByLabel(`I am ${first.displayName}`).check();
  await a.page.getByLabel(/I have read what this device will share/).check();
  await a.page.getByRole("button", { name: "Join this session" }).dblclick();
  await expect(a.page.getByTestId("enroll-submitting")).toContainText("cannot be called back");
  await expect(a.page.getByTestId("enroll-do-not-join")).toHaveCount(0);
  await expect(a.page.getByLabel(`I am ${first.displayName}`)).toBeDisabled();
  await expect(a.page.getByTestId("enroll-done")).toContainText(`Joined as ${first.displayName}`);
  expect(claims).toBe(1);
  expect(await devicesFor(first.athleteId)).not.toBeNull();
  await a.ctx.close();

  // A refusal (the coach cancelled the code meanwhile): said so; the page can go back again.
  const b = await phone(browser);
  const code2 = await invite(second.displayName);
  await b.page.goto(`/enroll#${code2}`);
  await b.page.getByLabel(`I am ${second.displayName}`).check();
  await b.page.getByLabel(/I have read what this device will share/).check();
  await page.getByRole("button", { name: "Cancel code" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Code cancelled" })).toBeVisible();
  await b.page.getByRole("button", { name: "Join this session" }).click();
  await expect(b.page.getByRole("alert")).toBeVisible();
  await expect(b.page.getByTestId("enroll-done")).toHaveCount(0);
  await expect(b.page.getByTestId("enroll-do-not-join")).toBeVisible();
  expect(await devicesFor(second.athleteId)).toBeNull();
  await b.ctx.close();

  // A session code, slow: the join is marked as sent, then waits for the coach, who approves.
  const c = await phone(browser);
  await page.getByRole("button", { name: "Open a session code" }).click();
  // Wait for the session code itself, not the cancelled invitation still on screen.
  await expect(page.getByRole("heading", { name: "Session code", exact: true })).toBeVisible();
  const sessionCode = (await page.getByTestId("enroll-code-text").textContent())!.trim();
  await c.page.route("**/v1/enroll/claim", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  await c.page.goto("/enroll");
  await c.page.getByLabel("Code from your coach").fill(sessionCode);
  await c.page.getByRole("button", { name: "Continue" }).click();
  await c.page.getByRole("radio", { name: new RegExp(third.displayName) }).check();
  await c.page.getByLabel(/I have read what this device will share/).check();
  await c.page.getByRole("button", { name: "Ask to join" }).click();
  await expect(c.page.getByTestId("enroll-submitting")).toBeVisible();
  await expect(c.page.getByTestId("enroll-do-not-join")).toHaveCount(0);
  const match = (await c.page.getByTestId("enroll-match").textContent())!.trim();
  const req = page.getByTestId("enroll-request").filter({ hasText: third.displayName });
  await expect(req).toContainText(match, { timeout: 10_000 });
  await req.getByRole("button", { name: "Approve" }).click();
  await expect(c.page.getByTestId("enroll-done")).toContainText(`Joined as ${third.displayName}`, { timeout: 10_000 });
  await c.ctx.close();
});
