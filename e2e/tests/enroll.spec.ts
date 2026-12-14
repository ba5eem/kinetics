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
  await expect(a.page.getByLabel("Code from your coach")).toHaveValue(""); // #158: an empty form
  await a.page.getByLabel("Code from your coach").fill(code1);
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
  await expect(b.page.getByRole("alert").filter({ hasText: /./ })).toBeVisible();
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

/** A synthetic session without a season (participants give a name and marker) and its session code. */
async function participantsSession(request: import("@playwright/test").APIRequestContext, label: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const id = (await (await request.post(`${API}/v1/sessions`, { data: { name: `${label} ${stamp}`, synthetic: true, field: SYNTHETIC_DEMO_FIELD } })).json()).id as string;
  const code = ((await (await request.post(`${API}/v1/sessions/${id}/enrollments`, { data: { kind: "session_code" } })).json()) as { code: string }).code;
  return { id, code, name: `${label} ${stamp}` };
}
const requestsOf = async (request: import("@playwright/test").APIRequestContext, sessionId: string) =>
  ((await (await request.get(`${API}/v1/sessions/${sessionId}/enrollment`)).json()) as { requests: { id: string; status: string; athleteId: string | null; label: string; marker: string }[] }).requests;

test("one approval check at a time; a lost connection is shown and retried; once joined nothing late undoes it (#155)", async ({ request, browser }) => {
  test.setTimeout(120_000);
  const s = await participantsSession(request, "Polls");
  const p = await phone(browser);
  let inFlight = 0;
  let maxInFlight = 0;
  let polls = 0;
  let mode: "slow" | "offline" | "normal" = "slow";
  await p.page.route("**/v1/enroll/poll", async (route) => {
    polls++;
    if (mode === "offline") return route.abort("internetdisconnected");
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (mode === "slow") await new Promise((r) => setTimeout(r, 3500));
    try {
      await route.fallback();
    } finally {
      inFlight--;
    }
  });
  await p.page.goto("/enroll");
  await p.page.getByLabel("Code from your coach").fill(s.code);
  await p.page.getByRole("button", { name: "Continue" }).click();
  await p.page.getByLabel("Your name on the field").fill("Synthetic Poller");
  await p.page.getByLabel("Marker").fill("P1");
  await p.page.getByLabel(/I have read what this device will share/).check();
  await p.page.getByRole("button", { name: "Ask to join" }).click();
  await expect(p.page.getByTestId("enroll-waiting-who")).toContainText("Synthetic Poller (P1)");
  // Slow answers (3.5 s each, longer than the 2 s rhythm): never two checks at once.
  await p.page.waitForTimeout(9000);
  expect(polls).toBeGreaterThanOrEqual(2);
  expect(maxInFlight).toBe(1);

  // A lost connection: shown, retried, and cleared when it is back.
  mode = "offline";
  await expect(p.page.getByTestId("enroll-offline")).toContainText("No connection", { timeout: 15_000 });
  mode = "normal";
  await expect(p.page.getByTestId("enroll-offline")).toHaveCount(0, { timeout: 20_000 });

  // Approved: joined; a late "collected" cannot replace it, and checking stops.
  const req = (await requestsOf(request, s.id)).find((r) => r.status === "pending")!;
  expect((await request.post(`${API}/v1/sessions/${s.id}/enrollment-requests/${req.id}/approve`)).status()).toBe(200);
  await expect(p.page.getByTestId("enroll-done")).toContainText("Joined as Synthetic Poller", { timeout: 20_000 });
  await p.page.route("**/v1/enroll/poll", (route) => route.fulfill({ json: { status: "collected" } }));
  const after = polls;
  await p.page.waitForTimeout(5000);
  await expect(p.page.getByTestId("enroll-done")).toBeVisible();
  expect(polls).toBe(after);
  await p.ctx.close();

  // Leaving the page while waiting stops the checks.
  const q = await phone(browser);
  let qPolls = 0;
  await q.page.route("**/v1/enroll/poll", async (route) => {
    qPolls++;
    await route.fallback();
  });
  await q.page.goto("/enroll");
  await q.page.getByLabel("Code from your coach").fill(s.code);
  await q.page.getByRole("button", { name: "Continue" }).click();
  await q.page.getByLabel("Your name on the field").fill("Synthetic Leaver");
  await q.page.getByLabel("Marker").fill("L1");
  await q.page.getByLabel(/I have read what this device will share/).check();
  await q.page.getByRole("button", { name: "Ask to join" }).click();
  await expect(q.page.getByTestId("enroll-match")).toBeVisible();
  await expect.poll(() => qPolls, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await q.page.goto("about:blank");
  const left = qPolls;
  await new Promise((r) => setTimeout(r, 5000));
  expect(qPolls).toBe(left);
  await q.ctx.close();
});

test("a second QR code in the same tab shows the new person with fresh confirmations; a joined page asks first (#157)", async ({ request, browser }) => {
  test.setTimeout(120_000);
  const { roster, practice } = await practiceWithRoster(request, 3);
  const [first, second, third] = roster as [RosterEntry, RosterEntry, RosterEntry];
  for (const a of roster) await request.post(`${API}/v1/roster-athletes/${a.athleteId}/consents`, { data: { givenBy: "athlete", method: "synthetic", givenOn: "2026-08-01" } });
  const invite = async (athleteId: string) =>
    ((await (await request.post(`${API}/v1/sessions/${practice}/enrollments`, { data: { kind: "invite", athleteId } })).json()) as { code: string }).code;
  const [code1, code2, code3] = [await invite(first.athleteId), await invite(second.athleteId), await invite(third.athleteId)];
  const p = await phone(browser);
  const logs: string[] = [];
  p.page.on("console", (m) => logs.push(m.text()));

  // Initial load, then a hash-only navigation in the same tab (a second QR code).
  await p.page.goto(`/enroll#${code1}`);
  await expect(p.page.getByTestId("enroll-invitee")).toContainText(first.displayName);
  await p.page.getByLabel(`I am ${first.displayName}`).check();
  await p.page.getByLabel(/I have read what this device will share/).check();
  await p.page.goto(`/enroll#${code2}`);
  await expect(p.page.getByTestId("enroll-invitee")).toContainText(second.displayName);
  expect(new URL(p.page.url()).hash).toBe("");
  await expect(p.page.getByLabel(`I am ${second.displayName}`)).not.toBeChecked();
  await expect(p.page.getByLabel(/I have read what this device will share/)).not.toBeChecked();

  // An older lookup answering late cannot replace the newer review.
  await p.page.route("**/v1/enroll/lookup", async (route) => {
    if ((route.request().postData() ?? "").includes(code1)) await new Promise((r) => setTimeout(r, 2500));
    await route.fallback();
  });
  const slowLookup = p.page.waitForRequest((r) => r.url().endsWith("/v1/enroll/lookup") && (r.postData() ?? "").includes(code1));
  await p.page.evaluate((c) => { window.location.hash = c; }, code1);
  await slowLookup; // the older lookup is on its way
  await p.page.evaluate((c) => { window.location.hash = c; }, code3);
  await expect(p.page.getByTestId("enroll-invitee")).toContainText(third.displayName);
  await p.page.waitForTimeout(3500);
  await expect(p.page.getByTestId("enroll-invitee")).toContainText(third.displayName);
  expect(new URL(p.page.url()).hash).toBe("");
  await p.page.unroute("**/v1/enroll/lookup");

  // History: going back to the page never brings a code back into the address.
  await p.page.goto("about:blank");
  await p.page.goBack();
  await expect(p.page.getByRole("heading", { name: "Kinetics · Join a session" })).toBeVisible();
  expect(new URL(p.page.url()).hash).toBe("");

  // Joined (with the third invitation), then another code: the page asks; keeping stays joined.
  await p.page.goto(`/enroll#${code3}`);
  await p.page.getByLabel(`I am ${third.displayName}`).check();
  await p.page.getByLabel(/I have read what this device will share/).check();
  await p.page.getByRole("button", { name: "Join this session" }).click();
  await expect(p.page.getByTestId("enroll-done")).toContainText(`Joined as ${third.displayName}`);
  await p.page.evaluate((c) => { window.location.hash = c; }, code2);
  await expect(p.page.getByTestId("enroll-incoming")).toContainText("has joined");
  await expect(p.page.getByTestId("enroll-done")).toBeVisible();
  expect(new URL(p.page.url()).hash).toBe("");
  await p.page.getByRole("button", { name: "Keep this one" }).click();
  await expect(p.page.getByTestId("enroll-incoming")).toHaveCount(0);
  await expect(p.page.getByTestId("enroll-done")).toBeVisible();
  // Choosing the new code: a fresh review for that person.
  await p.page.evaluate((c) => { window.location.hash = c; }, code2);
  await p.page.getByRole("button", { name: "Review the new code" }).click();
  await expect(p.page.getByTestId("enroll-invitee")).toContainText(second.displayName);
  await expect(p.page.getByLabel(`I am ${second.displayName}`)).not.toBeChecked();
  for (const c of [code1, code2, code3]) expect(logs.join("\n")).not.toContain(c);
  await p.ctx.close();
});

test("a shared phone forgets the person after Do not join, a refusal or an expiry (#158)", async ({ request, browser }) => {
  test.setTimeout(120_000);
  const a = await participantsSession(request, "Shared A");
  const b = await participantsSession(request, "Shared B");
  const p = await phone(browser);
  const codeBox = p.page.getByLabel("Code from your coach");
  const name = p.page.getByLabel("Your name on the field");
  const marker = p.page.getByLabel("Marker");
  const agree = p.page.getByLabel(/I have read what this device will share/);
  const ask = p.page.getByRole("button", { name: "Ask to join" });
  const openCode = async (code: string) => {
    await codeBox.fill(code);
    await p.page.getByRole("button", { name: "Continue" }).click();
    await expect(name).toBeVisible();
  };
  const freshForm = async () => {
    await expect(name).toHaveValue("");
    await expect(marker).toHaveValue("");
    await expect(agree).not.toBeChecked();
    await agree.check();
    await expect(ask).toBeDisabled(); // the disclosure alone is not enough
  };

  await p.page.goto("/enroll");
  await openCode(a.code);
  await name.fill("Synthetic First Person");
  await marker.fill("F1");
  await agree.check();
  // Do not join: an empty form, and no request was sent.
  await p.page.getByTestId("enroll-do-not-join").click();
  await expect(codeBox).toHaveValue("");
  expect(await requestsOf(request, a.id)).toHaveLength(0);
  // A different session: nothing of the first person is left.
  await openCode(b.code);
  await expect(p.page.getByRole("heading", { name: b.name })).toBeVisible();
  await freshForm();

  // A refusal: back to an empty form; the next review is fresh.
  await name.fill("Synthetic Second Person");
  await marker.fill("S2");
  await ask.click();
  await expect(p.page.getByTestId("enroll-waiting-who")).toContainText("Synthetic Second Person (S2)");
  const req = (await requestsOf(request, b.id)).find((r) => r.status === "pending")!;
  expect((await request.post(`${API}/v1/sessions/${b.id}/enrollment-requests/${req.id}/deny`)).status()).toBe(200);
  await expect(p.page.getByText("The coach did not approve this device")).toBeVisible({ timeout: 15_000 });
  await p.page.getByRole("button", { name: "Enter a code" }).click();
  await expect(codeBox).toHaveValue("");
  await openCode(a.code);
  await freshForm();

  // An expiry (the server's answer, simulated): the same.
  await name.fill("Synthetic Third Person");
  await marker.fill("T3");
  await p.page.route("**/v1/enroll/poll", (route) => route.fulfill({ json: { status: "expired" } }));
  await ask.click();
  await expect(p.page.getByText("This join expired before it was completed")).toBeVisible({ timeout: 15_000 });
  await p.page.getByRole("button", { name: "Enter a code" }).click();
  await expect(codeBox).toHaveValue("");
  await openCode(b.code);
  await freshForm();
  await p.ctx.close();
});

test("same-name athletes keep their numbers on the phone and the coach's approval; true look-alikes are flagged (#159)", async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const team = (await (await request.post(`${API}/v1/teams`, { data: { name: `E2E Twins ${stamp}`, synthetic: true } })).json()).id as string;
  const season = (await (await request.post(`${API}/v1/teams/${team}/seasons`, { data: { name: "Fall", startsOn: "2026-08-10" } })).json()).id as string;
  const add = async (n: number, displayName: string, jersey: string | null) =>
    (await (await request.post(`${API}/v1/seasons/${season}/roster`, { data: { schoolRef: `TW${n}${stamp}`, displayName, jersey, positions: ["WR"] } })).json()) as RosterEntry;
  const twin23 = await add(1, "Synthetic Twin", "23");
  const twin42 = await add(2, "Synthetic Twin", "42");
  const pairA = await add(3, "Synthetic Pair", "7");
  const pairB = await add(4, "Synthetic Pair", "7");
  await add(5, "Synthetic Nonumber", null);
  await add(6, "Synthetic Nonumber", null);
  const roster = ((await (await request.get(`${API}/v1/seasons/${season}`)).json()) as SeasonDetail).roster as RosterEntry[];
  for (const a of roster) await request.post(`${API}/v1/roster-athletes/${a.athleteId}/consents`, { data: { givenBy: "athlete", method: "synthetic", givenOn: "2026-08-01" } });
  const practice = (await (await request.post(`${API}/v1/sessions`, { data: { name: `Twins practice ${stamp}`, synthetic: true, field: SYNTHETIC_DEMO_FIELD, seasonId: season, kind: "practice" } })).json()).id as string;
  const code = ((await (await request.post(`${API}/v1/sessions/${practice}/enrollments`, { data: { kind: "session_code" } })).json()) as { code: string }).code;
  await page.goto(`/sessions/${practice}/enroll`);

  const join = async (choice: string, offered: number) => {
    const p = await phone(browser);
    await p.page.goto("/enroll");
    await p.page.getByLabel("Code from your coach").fill(code);
    await p.page.getByRole("button", { name: "Continue" }).click();
    await expect(p.page.getByRole("radio")).toHaveCount(offered);
    await p.page.getByRole("radio", { name: choice, exact: true }).check();
    await p.page.getByLabel(/I have read what this device will share/).check();
    await p.page.getByRole("button", { name: "Ask to join" }).click();
    await expect(p.page.getByTestId("enroll-waiting-who")).toContainText(choice);
    return { ...p, match: (await p.page.getByTestId("enroll-match").textContent())!.trim() };
  };

  // On the phone: name and number together; the look-alikes are numbered and explained.
  const probe = await phone(browser);
  await probe.page.goto("/enroll");
  await probe.page.getByLabel("Code from your coach").fill(code);
  await probe.page.getByRole("button", { name: "Continue" }).click();
  await expect(probe.page.getByTestId("enroll-choice")).toHaveCount(6);
  const texts = (await probe.page.getByTestId("enroll-choice").allTextContents()).map((t) => t.trim());
  expect(texts).toEqual(expect.arrayContaining(["#23 Synthetic Twin", "#42 Synthetic Twin", "#7 Synthetic Pair (entry 1 of 2)", "#7 Synthetic Pair (entry 2 of 2)", "Synthetic Nonumber (entry 1 of 2)", "Synthetic Nonumber (entry 2 of 2)"]));
  await expect(probe.page.getByTestId("enroll-ambiguous")).toContainText("Ask your coach which entry is yours");
  expect(await probe.page.content()).not.toContain(`TW1${stamp}`); // no school IDs on the phone
  await probe.ctx.close();

  // #42 joins: the waiting phone and the coach's request both show the number; the device is #42's.
  const p42 = await join("#42 Synthetic Twin", 6);
  const row = page.getByTestId("enroll-request").filter({ hasText: p42.match });
  await expect(row.getByTestId("enroll-request-who")).toHaveText("#42 Synthetic Twin", { timeout: 15_000 });
  await row.getByRole("button", { name: "Approve" }).click();
  await expect(p42.page.getByTestId("enroll-done")).toContainText("Joined as Synthetic Twin (42)", { timeout: 15_000 });
  const v = (await (await request.get(`${API}/v1/sessions/${practice}/enrollment`)).json()) as { roster: { athleteId: string; enrolledDeviceId: string | null }[] };
  expect(v.roster.find((a) => a.athleteId === twin42.athleteId)!.enrolledDeviceId).not.toBeNull();
  expect(v.roster.find((a) => a.athleteId === twin23.athleteId)!.enrolledDeviceId).toBeNull();
  await p42.ctx.close();

  // A look-alike: the coach sees which roster entry it is (school-ID tail) and is told to check it.
  const pPair = await join("#7 Synthetic Pair (entry 2 of 2)", 5);
  const pairRow = page.getByTestId("enroll-request").filter({ hasText: pPair.match });
  await expect(pairRow.getByTestId("enroll-request-who")).toContainText(/#7 Synthetic Pair \(WR, ID …/, { timeout: 15_000 });
  await expect(pairRow.getByTestId("enroll-request-who")).toContainText("check with the person");
  // The request names one of the two look-alike roster entries (the one listed second on the phone).
  const chosen = (await requestsOf(request, practice)).find((r) => r.status === "pending")!;
  expect([pairA.athleteId, pairB.athleteId]).toContain(chosen.athleteId);
  const listed = ((await (await request.post(`${API}/v1/enroll/lookup`, { data: { code } })).json()) as { choices: { athleteId: string; label: string }[] }).choices.filter((c) => c.label === "Synthetic Pair");
  expect(chosen.athleteId).toBe(listed[1]!.athleteId);
  await pPair.ctx.close();
});

test("ending the session closes the shown code and the waiting phone, which stops asking (#156)", async ({ page, request, browser }) => {
  test.setTimeout(90_000);
  const s = await participantsSession(request, "Ending");
  const p = await phone(browser);
  let polls = 0;
  await p.page.route("**/v1/enroll/poll", (route) => {
    polls++;
    return route.fallback();
  });
  await p.page.goto("/enroll");
  await p.page.getByLabel("Code from your coach").fill(s.code);
  await p.page.getByRole("button", { name: "Continue" }).click();
  await p.page.getByLabel("Your name on the field").fill("Synthetic Waiter");
  await p.page.getByLabel("Marker").fill("W1");
  await p.page.getByLabel(/I have read what this device will share/).check();
  await p.page.getByRole("button", { name: "Ask to join" }).click();
  await expect(p.page.getByTestId("enroll-waiting-who")).toContainText("Synthetic Waiter (W1)");

  await page.goto(`/sessions/${s.id}/enroll`);
  await page.getByRole("button", { name: "Open a session code" }).click();
  await expect(page.getByTestId("enroll-qr")).toBeVisible();
  await expect(page.getByTestId("enroll-request")).toHaveCount(1);
  expect((await request.post(`${API}/v1/sessions/${s.id}/end`)).ok()).toBe(true);
  // By the next refresh: no code, no actionable join; the history stays.
  await expect(page.getByTestId("enroll-qr")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId("enroll-request")).toHaveCount(0);
  await expect(page.getByTestId("enroll-code-row").first()).toContainText("Expired");
  await expect(page.getByRole("button", { name: "Open a session code" })).toHaveCount(0);
  // The phone is told the session ended, and stops asking.
  await expect(p.page.getByRole("status").filter({ hasText: "ended this session" })).toBeVisible({ timeout: 10_000 });
  const after = polls;
  await p.page.waitForTimeout(5000);
  expect(polls).toBe(after);
  // The empty live screen no longer invites devices.
  await page.goto(`/sessions/${s.id}`);
  await expect(page.getByTestId("ended-without-devices")).toBeVisible();
  await expect(page.getByRole("link", { name: "Invite athletes’ devices" })).toHaveCount(0);
  await p.ctx.close();
});

test("consent states read differently; a scheduled entry can be withdrawn alone; a removed device can be replaced (#154, #162)", async ({ page, request, browser }) => {
  test.setTimeout(90_000);
  const { roster, practice } = await practiceWithRoster(request, 2);
  const [first, second] = roster as [RosterEntry, RosterEntry];
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  await request.post(`${API}/v1/roster-athletes/${second.athleteId}/consents`, { data: { givenBy: "parent_guardian", method: "synthetic", givenOn: day(2) } });
  await page.goto(`/sessions/${practice}/enroll`);
  const row = (name: string) => page.getByTestId("enroll-athlete").filter({ hasText: name });
  await expect(row(second.displayName)).toContainText(`Scheduled: takes effect on ${day(2)}`);
  await expect(row(second.displayName)).not.toContainText("None on record");
  await expect(row(second.displayName).getByRole("button", { name: "Invite" })).toHaveCount(0);
  await row(second.displayName).getByRole("button", { name: "Records" }).click();
  await expect(row(second.displayName).getByTestId("consent-records")).toContainText("Scheduled");
  await row(second.displayName).getByRole("button", { name: "Withdraw scheduled entry" }).click();
  await row(second.displayName).getByRole("button", { name: "Withdraw this entry only" }).click();
  await expect(page.getByRole("status").filter({ hasText: "scheduled consent entry" })).toBeVisible();
  await expect(row(second.displayName)).toContainText("Withdrawn on");

  // Record current consent for the first athlete, invite, join, remove, invite a replacement.
  await row(first.displayName).getByRole("button", { name: "Record consent" }).click();
  await page.getByRole("button", { name: "Save consent" }).click();
  await expect(page.getByRole("status").filter({ hasText: "current, devices can be enrolled" })).toBeVisible();
  const join = async (prevCode?: string) => {
    const codeEl = page.getByTestId("enroll-code-text");
    await expect(codeEl).toBeVisible();
    if (prevCode) await expect(codeEl).not.toHaveText(prevCode);
    const code = (await codeEl.textContent())!.trim();
    const p = await phone(browser);
    await p.page.goto(`/enroll#${code}`);
    await p.page.getByLabel(`I am ${first.displayName}`).check();
    await p.page.getByLabel(/I have read what this device will share/).check();
    await p.page.getByRole("button", { name: "Join this session" }).click();
    await expect(p.page.getByTestId("enroll-done")).toBeVisible();
    await p.ctx.close();
    return code;
  };
  await row(first.displayName).getByRole("button", { name: "Invite" }).click();
  const firstCode = await join();
  const device = page.getByTestId("enroll-device").filter({ hasText: first.displayName });
  await device.first().getByRole("button", { name: "Remove" }).click();
  await device.first().getByRole("button", { name: "Stop this device" }).click();
  await expect(row(first.displayName)).toContainText("removed; invite again to replace it");
  await row(first.displayName).getByRole("button", { name: "Invite replacement" }).click();
  await join(firstCode);
  await expect(page.getByTestId("enroll-device").filter({ hasText: first.displayName })).toHaveCount(2);
  await expect(row(first.displayName)).not.toContainText("removed");
});
