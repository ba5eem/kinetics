import { devices, type APIRequestContext, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import type { CreatedEnrollment } from "@kinetics/telemetry";
import { expect, test } from "./auth";

/**
 * Audit #161 and #236: the phone's recorder in the browser (shared by the enrollment page and the developer
 * publisher). Chromium with an iPhone viewport and emulated geolocation, not an iPhone: location availability,
 * a refused permission and its recovery, and how readings are settled when the server says the session ended.
 * All requests go through the web server (relative /v1 addresses), like the phone's.
 */

// An arbitrary test point (open water off Honolulu), not anyone's real location.
const SPOT = { latitude: 21.27, longitude: -157.92, accuracy: 5 };

/** A fresh adult developer test with one invited participant; the phone joins it and shows the recorder. */
async function joinedPhone(browser: Browser, request: APIRequestContext, extra: BrowserContextOptions = {}, init?: () => void) {
  const label = `E2E tracker ${Date.now().toString(36)}`;
  const session = (await (await request.post("/v1/sessions", {
    data: { name: label, synthetic: false, purpose: "developer_test", adultDeveloperConsent: true, field: { originLat: SPOT.latitude, originLon: SPOT.longitude, bearingDeg: 0 } },
  })).json()).id as string;
  const made = await request.post(`/v1/sessions/${session}/enrollments`, { data: { kind: "invite", participant: { label, marker: "T" }, ttlMinutes: 15 } });
  expect(made.status()).toBe(201);
  const code = ((await made.json()) as CreatedEnrollment).code;
  const { defaultBrowserType: _, ...iphone } = devices["iPhone 13"];
  void _;
  const ctx = await browser.newContext({ ...iphone, storageState: { cookies: [], origins: [] }, ...extra });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let telemetry = 0;
  page.on("request", (r) => {
    if (r.url().includes("/v1/telemetry")) telemetry++;
  });
  await page.goto(`/enroll#${code}`);
  await page.getByLabel(`I am ${label}`).check();
  await page.getByLabel(/I have read what this device will share/).check();
  await page.getByLabel(/I am an adult, testing on myself/).check();
  await page.getByRole("button", { name: "Join this session" }).click();
  await expect(page.getByTestId("enroll-done")).toContainText(`Joined as ${label}`);
  return { ctx, page, session, errors, telemetry: () => telemetry };
}

/** The recorder's counts as numbers. */
async function counts(page: Page) {
  const text = (await page.getByTestId("counts").textContent()) ?? "";
  const n = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(text)?.[1] ?? 0);
  return { taken: n("taken"), sent: n("sent"), queued: n("queued"), rejected: n("rejected"), unsent: n("not sent"), lost: n("lost"), text };
}

/** Moves the emulated position `n` times, so the phone takes about `n` fixes. */
async function walk(page: Page, ctx: import("@playwright/test").BrowserContext, n: number) {
  for (let i = 0; i < n; i++) {
    await ctx.setGeolocation({ latitude: SPOT.latitude + (i + 1) * 0.00001, longitude: SPOT.longitude, accuracy: 4 });
    await page.waitForTimeout(15);
  }
}

test("a browser without location access cannot start and throws nothing (#161)", async ({ browser, request }) => {
  const p = await joinedPhone(browser, request, {}, () => {
    // As on a browser without the Geolocation API.
    delete (Navigator.prototype as unknown as { geolocation?: unknown }).geolocation;
  });
  await expect(p.page.getByTestId("geo-unavailable")).toBeVisible();
  await expect(p.page.getByTestId("publisher-state")).toHaveText(/Not recording: location is not available/);
  await expect(p.page.getByRole("button", { name: "Start sending my location" })).toHaveCount(0);
  expect(p.errors).toEqual([]);
  expect(p.telemetry()).toBe(0);
  await p.ctx.close();
});

test("a refused location leaves the phone visibly stopped, sends nothing, and Try again works once allowed (#161)", async ({ browser, request }) => {
  const p = await joinedPhone(browser, request, { permissions: [] });
  await p.page.getByRole("button", { name: "Start sending my location" }).click();
  await expect(p.page.getByTestId("publisher-state")).toHaveText(/Not recording: location is not allowed/);
  await expect(p.page.getByTestId("publisher-state")).not.toContainText("Recording ");
  await expect(p.page.getByRole("alert").filter({ hasText: "Location permission was denied" })).toBeVisible();
  await expect(p.page.getByTestId("geo-denied-help")).toContainText("an invitation works only once");
  await expect(p.page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await p.page.waitForTimeout(1500);
  expect(p.telemetry()).toBe(0);
  expect((await counts(p.page)).taken).toBe(0);
  // Allowed in Settings, back on the same page: the first fix arrives and is sent, no reload, no new code.
  await p.ctx.grantPermissions(["geolocation"]);
  await p.ctx.setGeolocation(SPOT);
  await p.page.getByRole("button", { name: "Try again" }).click();
  await expect(p.page.getByTestId("publisher-state")).toHaveText("● Recording");
  await expect(p.page.getByTestId("counts")).toContainText(/[1-9]\d* sent/, { timeout: 10_000 });
  expect(p.errors).toEqual([]);
  await p.ctx.close();
});

test("an ended-session answer with one refused reading keeps every count consistent (#236)", async ({ browser, request }) => {
  const p = await joinedPhone(browser, request, { permissions: ["geolocation"], geolocation: SPOT });
  // The network holds the batches until four fixes are queued, then the server answers that the session ended and
  // one of them was measured after the end.
  let release = false;
  let answered = 0;
  await p.page.route("**/v1/telemetry", async (route) => {
    if (!release) return route.abort("internetdisconnected");
    const n = (JSON.parse(route.request().postData() ?? "{}") as { samples?: unknown[] }).samples?.length ?? 0;
    answered++;
    return route.fulfill({ status: 202, json: { accepted: n - 1, duplicates: 0, sessionEnded: true, afterEnd: 1, beforeStart: 0 } });
  });
  await p.page.getByRole("button", { name: "Start sending my location" }).click();
  await walk(p.page, p.ctx, 6);
  await expect.poll(async () => (await counts(p.page)).queued).toBeGreaterThanOrEqual(4);
  release = true;
  await expect(p.page.getByTestId("publisher-state")).toHaveText("Stopped", { timeout: 10_000 });
  await expect.poll(async () => (await counts(p.page)).queued, { timeout: 10_000 }).toBe(0);
  const c = await counts(p.page);
  expect(answered).toBe(1);
  expect(c.rejected).toBe(1);
  expect(c.sent).toBe(c.taken - 1);
  expect(c.sent + c.queued + c.rejected + c.unsent + c.lost).toBe(c.taken);
  await p.ctx.close();
});

test("more than 100 readings: the queue drains after the end, and a terminal 409 resolves the rest (#236)", async ({ browser, request }) => {
  const p = await joinedPhone(browser, request, { permissions: ["geolocation"], geolocation: SPOT });
  let release = false;
  const batches: number[] = [];
  await p.page.route("**/v1/telemetry", async (route) => {
    if (!release) return route.abort("internetdisconnected");
    const n = (JSON.parse(route.request().postData() ?? "{}") as { samples?: unknown[] }).samples?.length ?? 0;
    batches.push(n);
    // First batch: accepted, the session has ended (all measured before the end). Second: everything after the end.
    if (batches.length === 1) return route.fulfill({ status: 202, json: { accepted: n, duplicates: 0, sessionEnded: true, afterEnd: 0, beforeStart: 0 } });
    return route.fulfill({ status: 409, json: { error: "session_ended", afterEnd: n, beforeStart: 0 } });
  });
  await p.page.getByRole("button", { name: "Start sending my location" }).click();
  await walk(p.page, p.ctx, 240);
  await expect.poll(async () => (await counts(p.page)).queued, { timeout: 20_000 }).toBeGreaterThan(200);
  release = true;
  await expect(p.page.getByTestId("publisher-state")).toHaveText("Stopped", { timeout: 10_000 });
  await expect(p.page.getByTestId("unsent")).toBeVisible({ timeout: 10_000 });
  const c = await counts(p.page);
  expect(batches.slice(0, 2)).toEqual([100, 100]);
  expect(batches).toHaveLength(2); // nothing is sent after a terminal answer
  expect(c).toMatchObject({ sent: 100, rejected: 100, queued: 0 });
  expect(c.unsent).toBe(c.taken - 200 - c.lost);
  expect(c.unsent).toBeGreaterThan(0);
  await p.ctx.close();
});

test("more than 100 readings after the end: every batch measured before it is still sent (#236)", async ({ browser, request }) => {
  const p = await joinedPhone(browser, request, { permissions: ["geolocation"], geolocation: SPOT });
  let release = false;
  let first = true;
  await p.page.route("**/v1/telemetry", async (route) => {
    if (!release) return route.abort("internetdisconnected");
    if (first) {
      first = false;
      const n = (JSON.parse(route.request().postData() ?? "{}") as { samples?: unknown[] }).samples?.length ?? 0;
      return route.fulfill({ status: 202, json: { accepted: n, duplicates: 0, sessionEnded: true, afterEnd: 0, beforeStart: 0 } });
    }
    return route.continue(); // the real server: the session is still open, so the rest is stored
  });
  await p.page.getByRole("button", { name: "Start sending my location" }).click();
  await walk(p.page, p.ctx, 130);
  await expect.poll(async () => (await counts(p.page)).queued, { timeout: 20_000 }).toBeGreaterThan(100);
  release = true;
  await expect(p.page.getByTestId("publisher-state")).toHaveText("Stopped", { timeout: 10_000 });
  await expect.poll(async () => (await counts(p.page)).queued, { timeout: 15_000 }).toBe(0);
  const c = await counts(p.page);
  expect(c.sent).toBe(c.taken - c.lost);
  expect(c.rejected + c.unsent).toBe(0);
  await p.ctx.close();
});
