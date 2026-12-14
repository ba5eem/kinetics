import { devices, type Page, type Route } from "@playwright/test";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { CreatedEnrollment } from "@kinetics/telemetry";
import { expect, test } from "./auth";

/**
 * Audit #163 (the coach's enrollment page never goes back to an older snapshot) and #165 (enrollment screens fit a
 * phone with the longest names allowed). Synthetic sessions only; requests go through the web server.
 */

const LONG_SESSION = "S".repeat(120); // the longest session name, one unbroken word
const LONG_LABEL = "P".repeat(60); // the longest participant name, one unbroken word

async function synthetic(request: import("@playwright/test").APIRequestContext, name: string) {
  const r = await request.post("/v1/sessions", { data: { name, synthetic: true, field: SYNTHETIC_DEMO_FIELD } });
  expect(r.status()).toBe(201);
  return (await r.json()).id as string;
}

test("a refresh that started before Cancel code cannot bring the code back; a failed refresh is shown, then cleared (#163)", async ({ page, request }) => {
  const id = await synthetic(request, `E2E refresh ${Date.now().toString(36)}`);
  await page.goto(`/sessions/${id}/enroll`);
  await page.getByRole("button", { name: "Open a session code" }).click();
  const row = page.getByTestId("enroll-code-row").first();
  await expect(row).toContainText("Open");
  await expect(page.getByTestId("enroll-qr")).toBeVisible();

  // Hold the next periodic refresh: read the server's answer now (code open), deliver it after the cancellation.
  let held: { route: Route; body: string } | null = null;
  let hold = true;
  await page.route(`**/v1/sessions/${id}/enrollment`, async (route) => {
    if (!hold || route.request().method() !== "GET") return route.fallback();
    hold = false;
    const res = await route.fetch();
    held = { route, body: await res.text() };
  });
  await expect.poll(() => held !== null, { timeout: 10_000 }).toBe(true);
  await page.getByRole("button", { name: "Cancel code" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Code cancelled." })).toBeVisible();
  await expect(row).toContainText("Cancelled");
  // Now the old snapshot arrives.
  const late = held as unknown as { route: Route; body: string };
  expect(late.body).toContain('"open"');
  await late.route.fulfill({ status: 200, contentType: "application/json", body: late.body });
  await page.waitForTimeout(500);
  await expect(row).toContainText("Cancelled");
  await expect(row.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await expect(page.getByTestId("enroll-qr")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel code" })).toHaveCount(0);

  // A refresh fails: the page says the list may be out of date, and clears it once a refresh succeeds.
  let fail = true;
  await page.route(`**/v1/sessions/${id}/enrollment`, async (route) => {
    if (fail && route.request().method() === "GET") {
      fail = false;
      return route.fulfill({ status: 503, body: "" });
    }
    return route.fallback();
  });
  await expect(page.getByTestId("enroll-stale")).toBeVisible({ timeout: 10_000 });
  await expect(row).toContainText("Cancelled"); // the last good answer stays
  await expect(page.getByTestId("enroll-stale")).toHaveCount(0, { timeout: 10_000 });
});

/** Fails with the widest element when the document is wider than the window. */
async function fits(page: Page, what: string) {
  const r = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: document.documentElement.clientWidth }));
  expect(r.doc, `${what}: document ${r.doc} px in a ${r.win} px window`).toBeLessThanOrEqual(r.win);
}

for (const width of [390, 768]) {
  test(`at ${width} px, the longest session and participant names fit the coach's page and the phone's review and joined screens (#165)`, async ({ page, request, browser }) => {
    await page.setViewportSize({ width, height: 900 });
    const id = await synthetic(request, LONG_SESSION);
    const made = await request.post(`/v1/sessions/${id}/enrollments`, { data: { kind: "invite", participant: { label: LONG_LABEL, marker: "LNG" }, ttlMinutes: 15 } });
    expect(made.status()).toBe(201);
    const code = ((await made.json()) as CreatedEnrollment).code;

    await page.goto(`/sessions/${id}/enroll`);
    await expect(page.getByRole("heading", { name: "Devices and enrollment" })).toBeVisible();
    await expect(page.getByTestId("enroll-code-row")).toHaveCount(1);
    await fits(page, "coach page");
    await expect(page.getByRole("link", { name: LONG_SESSION })).toBeVisible();

    const { defaultBrowserType: _, ...iphone } = devices["iPhone 13"];
    void _;
    const ctx = await browser.newContext({ ...iphone, viewport: { width, height: 844 }, storageState: { cookies: [], origins: [] } });
    const phone = await ctx.newPage();
    await phone.goto(`/enroll#${code}`);
    await expect(phone.getByTestId("enroll-invitee")).toContainText(LONG_LABEL);
    await fits(phone, "phone review");
    // The identity, the disclosure and the actions are all reachable on the page.
    await expect(phone.getByLabel(`I am ${LONG_LABEL}`)).toBeVisible();
    await phone.getByLabel(`I am ${LONG_LABEL}`).check();
    await phone.getByLabel(/I have read what this device will share/).check();
    await phone.getByRole("button", { name: "Join this session" }).click();
    await expect(phone.getByTestId("enroll-done")).toContainText(LONG_LABEL);
    await fits(phone, "phone joined");

    // A session code: the waiting screen with the longest name typed on the phone.
    const sc = await request.post(`/v1/sessions/${id}/enrollments`, { data: { kind: "session_code", ttlMinutes: 15 } });
    expect(sc.status()).toBe(201);
    const phone2 = await ctx.newPage();
    await phone2.goto(`/enroll#${((await sc.json()) as CreatedEnrollment).code}`);
    await phone2.getByLabel("Your name on the field").fill(LONG_LABEL.replace(/P/g, "Q"));
    await phone2.getByLabel("Marker").fill("Q");
    await phone2.getByLabel(/I have read what this device will share/).check();
    await fits(phone2, "phone review (session code)");
    await phone2.getByRole("button", { name: "Ask to join" }).click();
    await expect(phone2.getByTestId("enroll-waiting-who")).toContainText(LONG_LABEL.replace(/P/g, "Q"));
    await fits(phone2, "phone waiting");
    await expect(page.getByTestId("enroll-request")).toHaveCount(1, { timeout: 10_000 });
    await fits(page, "coach page with a request");

    // The coach's page with the joined device listed.
    await expect(page.getByTestId("enroll-device")).toHaveCount(1, { timeout: 10_000 });
    await fits(page, "coach page with the device");
    await ctx.close();
  });
}
