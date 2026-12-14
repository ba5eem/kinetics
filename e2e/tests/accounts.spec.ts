import { type Browser, type Page } from "@playwright/test";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { createSyntheticSession } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";
import { ADMIN, apiTarget, expect, test, visibleTestIds } from "./auth";

/**
 * P07-M01 in the browser: sign-in and sign-out, accounts and roles made by an administrator,
 * what a viewer can and cannot do, API tokens shown once, and the access audit.
 * Role and organization checks are tested exhaustively at the API (apps/server/test/security.test.ts).
 */

async function signIn(browser: Browser, username: string, password: string, next = "/"): Promise<Page> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  // Visible elements only, as for the suite's own page (Next.js keeps hidden copies of pages it has left).
  const page = visibleTestIds(await ctx.newPage());
  await page.goto(next);
  await expect(page).toHaveURL(/\/signin/);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByTestId("signin-submit").click();
  return page;
}

test("a page needs a sign-in; a wrong password is refused without saying which part was wrong", async ({ browser }) => {
  const page = await signIn(browser, ADMIN.username, "not the right password at all");
  await expect(page.getByRole("alert").filter({ hasText: /./ })).toContainText(/username or password/i);
  await expect(page).toHaveURL(/\/signin/);
  // The right one returns to the page that was asked for.
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByTestId("signin-submit").click();
  await expect(page.getByTestId("account-bar")).toContainText("E2E Administrator");
  await page.context().close();

  const deep = await signIn(browser, ADMIN.username, ADMIN.password, "/playbook");
  await expect(deep).toHaveURL(/\/playbook$/);
  await deep.getByTestId("sign-out").click();
  await expect(deep).toHaveURL(/\/signin/);
  // Signed out: pages send the person back to sign in.
  await deep.goto("/lab");
  await expect(deep).toHaveURL(/\/signin\?next=%2Flab/);
  await deep.context().close();
});

test("an administrator adds a viewer, who can look but not change anything", async ({ page, browser }) => {
  const username = `viewer-${Date.now().toString(36)}`;
  await page.goto("/admin");
  const form = page.getByTestId("new-account");
  await form.getByLabel("Name", { exact: true }).fill("E2E Viewer");
  await form.getByLabel("Username").fill(username);
  await form.getByLabel("Role").selectOption("viewer");
  const password = await form.getByLabel("Temporary password").inputValue();
  expect(password.length).toBeGreaterThanOrEqual(15);
  await page.getByTestId("new-account-submit").click();
  await expect(page.getByTestId("account-created")).toContainText(username);
  await expect(page.getByTestId("account-row").filter({ hasText: username })).toContainText("Viewer");

  const viewer = await signIn(browser, username, password);
  await expect(viewer.getByTestId("account-bar")).toContainText("Viewer");
  await expect(viewer.getByTestId("admin-link")).toHaveCount(0);
  await expect(viewer.getByTestId("view-only")).toContainText("Starting a session needs the coach role");
  await expect(viewer.getByRole("button", { name: "Start session" })).toHaveCount(0);
  await viewer.goto("/playbook");
  await expect(viewer.getByTestId("collection-create")).toHaveCount(0);
  await viewer.goto("/admin");
  await expect(viewer.getByRole("alert").filter({ hasText: /./ })).toContainText("Administration is for administrators");
  // #168: a session without devices offers a viewer no enrollment link and no simulator command, only who connects
  // devices; the enrollment page, if opened by its address, explains the role it needs and shows no consent or device detail.
  const session = await createSyntheticSession(apiTarget(`http://127.0.0.1:${API_PORT}`), { field: SYNTHETIC_DEMO_FIELD, roster: [], name: `E2E viewer navigation ${Date.now()}` });
  await viewer.goto(`/sessions/${session.id}`);
  await expect(viewer.getByTestId("waiting-for-devices")).toContainText("A coach or administrator connects devices");
  await expect(viewer.getByTestId("command-line")).toHaveCount(0);
  await expect(viewer.getByRole("link", { name: "Invite athletes’ devices" })).toHaveCount(0);
  await expect(viewer.getByRole("link", { name: "Replay (stored data)" })).toBeVisible();
  await expect(viewer.getByTestId("session-enroll-link")).toHaveCount(0);
  await viewer.goto(`/sessions/${session.id}/enroll`);
  await expect(viewer.getByRole("alert").filter({ hasText: /./ })).toContainText("Devices and enrollment is for coaches and administrators");
  await expect(viewer.getByRole("link", { name: "Back to the session" })).toBeVisible();
  // The API refuses the viewer's changes whatever the page shows.
  const r = await viewer.request.post("/v1/playbook/collections", { data: { name: "not allowed" } });
  expect(r.status()).toBe(403);
  await viewer.context().close();

  // Disabling the account ends its sign-ins.
  const row = page.getByTestId("account-row").filter({ hasText: username });
  await row.getByTestId("account-toggle").click();
  await expect(row.getByTestId("account-status")).toContainText("Disabled");
  const again = await signIn(browser, username, password);
  await expect(again.getByRole("alert").filter({ hasText: /./ })).toBeVisible();
  await again.context().close();
});

test("an API token is shown once, works for tools, and stops working when revoked", async ({ page, playwright }) => {
  await page.goto("/admin");
  const name = `e2e token ${Date.now()}`;
  const form = page.getByTestId("new-token");
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Role").selectOption("viewer");
  await page.getByTestId("new-token-submit").click();
  const secret = (await page.getByTestId("token-secret-value").textContent())!.trim();
  expect(secret).toMatch(/^kt_/);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("token-secret")).toHaveCount(0);
  const row = page.getByTestId("token-row").filter({ hasText: name });
  await expect(row).not.toContainText(secret);

  const tool = await playwright.request.newContext({ extraHTTPHeaders: { authorization: `Bearer ${secret}` } });
  expect((await tool.get("http://127.0.0.1:4100/v1/sessions")).status()).toBe(200);
  await row.getByTestId("token-revoke").click();
  await row.getByTestId("token-revoke").click(); // second press confirms
  await expect(row).toContainText("Revoked");
  expect((await tool.get("http://127.0.0.1:4100/v1/sessions")).status()).toBe(401);
  await tool.dispose();

  // The audit records it, without the secret.
  await page.getByTestId("audit-filter").selectOption("token.");
  await expect(page.getByTestId("audit-row").first()).toBeVisible();
  const audit = await page.getByTestId("audit").textContent();
  expect(audit).toContain(name);
  expect(audit).not.toContain(secret);
});

test("sign-out is reported only once confirmed: errors, no connection and a lost answer (#89)", async ({ browser }) => {
  const page = await signIn(browser, ADMIN.username, ADMIN.password);
  await expect(page.getByTestId("account-bar")).toContainText("E2E Administrator");
  const signout = "**/v1/auth/signout";

  // An HTTP error: still signed in, said plainly, with a retry.
  await page.route(signout, (r) => r.fulfill({ status: 503, body: "" }));
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("sign-out-unconfirmed")).toContainText("Sign-out is not confirmed");
  await expect(page.getByTestId("sign-out")).toHaveText("Try sign-out again");
  await expect(page).not.toHaveURL(/\/signin/);
  await expect(page.getByTestId("account-bar")).toContainText("E2E Administrator");
  await page.unroute(signout);

  // No connection: the same.
  await page.route(signout, (r) => r.abort("internetdisconnected"));
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("sign-out-unconfirmed")).toBeVisible();
  await expect(page).not.toHaveURL(/\/signin/);
  // The account is still signed in on the server.
  expect((await (await page.request.get("/v1/auth/status")).json()).account).not.toBeNull();
  await page.unroute(signout);

  // A retry that succeeds: the sign-in page says signed out, and pages ask for a sign-in again.
  await page.getByTestId("sign-out").click();
  await expect(page).toHaveURL(/\/signin/);
  await expect(page.getByTestId("signed-out")).toContainText("You are signed out");
  await expect(page.getByTestId("account-bar")).toHaveCount(0);
  await page.goto("/lab");
  await expect(page).toHaveURL(/\/signin\?next=%2Flab/);
  await page.context().close();

  // The server signs out but its answer is lost: the status check confirms it.
  const lost = await signIn(browser, ADMIN.username, ADMIN.password);
  await expect(lost.getByTestId("account-bar")).toContainText("E2E Administrator");
  await lost.route(signout, async (r) => {
    await r.fetch();
    await r.abort("connectionreset");
  });
  await lost.getByTestId("sign-out").click();
  await expect(lost).toHaveURL(/\/signin/);
  await expect(lost.getByTestId("signed-out")).toBeVisible();
  await expect(lost.getByTestId("sign-out-unconfirmed")).toHaveCount(0);
  await lost.context().close();
});

test("past 200 tokens, the oldest active one can still be found and revoked (audit #88)", async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const create = async (name: string) => (await (await page.request.post("/v1/admin/tokens", { data: { name, role: "viewer", expiresInDays: 1 } })).json()).token.id as string;
  // The target first, then 200 newer ones: it sits after the first 200 entries, newest first.
  const target = await create(`e2e oldest ${stamp}`);
  const newer: string[] = [];
  for (let i = 0; i < 200; i++) newer.push(await create(`e2e inventory ${stamp} ${i}`));

  await page.goto("/admin#tokens");
  const rows = page.getByTestId("token-row");
  const row = page.locator(`[data-testid="token-row"][data-token="${target}"]`);
  await expect(rows).toHaveCount(100);
  await expect(row).toHaveCount(0);
  await page.getByTestId("tokens-more").click();
  await expect(rows).toHaveCount(200); // the 200 boundary: the target is the 201st or later
  await expect(row).toHaveCount(0);
  while ((await row.count()) === 0) {
    const shown = await rows.count();
    await page.getByTestId("tokens-more").click();
    await expect.poll(() => rows.count()).toBeGreaterThan(shown);
  }
  await row.getByTestId("token-revoke").click();
  await row.getByTestId("token-revoke").click();
  await expect(row).toHaveAttribute("data-state", "revoked");
  // No row is repeated after paging and revoking.
  const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-token")));
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of newer) await page.request.delete(`/v1/admin/tokens/${id}`);
});

test("the token inventory shows effective state: disabled owner, capped role, and expiry while the page is open (audit #101)", async ({ page }) => {
  // A mocked inventory (synthetic, no secrets): the server's clock is the browser's, one token expires in 3 s.
  const now = Date.now();
  const tok = (id: string, extra: Record<string, unknown>) => ({
    id, name: `e2e ${id}`, role: "admin", effectiveRole: "admin", hint: "abcd", account: { username: "e2e-owner" }, createdAt: new Date(now - 60_000).toISOString(),
    expiresAt: null, lastUsedAt: null, revokedAt: null, state: "active", ownerDisabled: false, usable: true, ...extra,
  });
  await page.route("**/v1/admin/tokens?*", (route) =>
    route.fulfill({ json: {
      tokens: [
        tok("soon", { expiresAt: new Date(now + 3_000).toISOString() }),
        tok("disabled", { ownerDisabled: true, usable: false }),
        tok("capped", { effectiveRole: "viewer" }),
      ],
      next: null, counts: { active: 3, expired: 0, revoked: 0 }, serverTime: new Date(now).toISOString(),
    } }),
  );
  await page.goto("/admin#tokens");
  const row = (id: string) => page.locator(`[data-testid="token-row"][data-token="${id}"]`);
  await expect(row("disabled")).toHaveAttribute("data-state", "owner_disabled");
  await expect(row("disabled").getByTestId("token-state")).toContainText("owner disabled");
  await expect(row("capped").getByTestId("token-role")).toContainText("Viewer (set as administrator");
  await expect(row("soon")).toHaveAttribute("data-state", "active");
  await expect(row("soon")).toHaveAttribute("data-state", "expired", { timeout: 10_000 });
  await expect(row("soon").getByTestId("token-state")).toContainText("Expired");
});

/** A synthetic audit event for a mocked audit page (no real data). */
const auditEvent = (id: string, action: string) => ({ id, at: "2026-12-14T12:00:00Z", actor: "e2e-admin", action, outcome: "ok", targetType: null, targetId: null, detail: {} });
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("access audit pages stay with their filter: a late page, a double click, an exact and a last page, a failure and retry (#93)", async ({ page }) => {
  let olderRequests = 0;
  let failOlder = true;
  await page.route("**/v1/admin/audit?*", async (route) => {
    const q = new URL(route.request().url()).searchParams;
    const action = q.get("action");
    const before = q.get("before");
    if (action === "account.") return route.fulfill({ json: { events: [auditEvent("acc-1", "account.create")], next: null } });
    if (!before) return route.fulfill({ json: { events: Array.from({ length: 50 }, (_, i) => auditEvent(`ev-${i}`, "session.create")), next: "c50" } });
    olderRequests++;
    await delay(1500);
    if (failOlder) return route.fulfill({ status: 503, body: "" });
    // The 51st event, and a repeat of the 50th: the list must not show it twice.
    return route.fulfill({ json: { events: [auditEvent("ev-49", "session.create"), auditEvent("ev-50", "session.create")], next: null } });
  });
  await page.goto("/admin#audit");
  const rows = page.getByTestId("audit-row");
  await expect(rows).toHaveCount(50); // an exact page: there is a next cursor

  // A filter change while an older "Everything" page is in flight: only the requested kind is shown, then and later.
  await page.getByTestId("audit-more").click();
  await page.getByTestId("audit-filter").selectOption("account.");
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId("audit")).toContainText("Account created");
  await delay(2000);
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId("audit")).not.toContainText("Session started");
  await expect(page.getByTestId("audit-more")).toHaveCount(0); // its own (last) page: no cursor of the other filter

  // Back to everything: a failure keeps the rows and offers the same page again.
  await page.getByTestId("audit-filter").selectOption("");
  await expect(rows).toHaveCount(50);
  olderRequests = 0;
  await page.getByTestId("audit-more").click();
  await expect(page.getByTestId("audit-more")).toBeDisabled();
  await expect(page.getByRole("alert").filter({ hasText: "Cannot load older events" })).toBeVisible();
  await expect(rows).toHaveCount(50);
  await expect(page.getByTestId("audit-more")).toHaveText("Try loading older events again");

  // A double click on the retry sends one request; the repeated event is not duplicated; order is kept.
  failOlder = false;
  olderRequests = 0;
  await page.getByTestId("audit-more").dblclick();
  await expect(rows).toHaveCount(51);
  expect(olderRequests).toBe(1);
  const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-event")));
  expect(ids).toEqual([...Array.from({ length: 50 }, (_, i) => `ev-${i}`), "ev-50"]);
  await expect(page.getByTestId("audit-more")).toHaveCount(0); // the last page
});

test("a password reset confirms the value the server accepted, once, for that account (#95)", async ({ page }) => {
  let posts = 0;
  let mode: "ok" | "refuse" | "lost" = "ok";
  // Mocked: no real password changes. Placeholder values only.
  await page.route("**/v1/admin/accounts/*/password", async (route) => {
    posts++;
    await delay(1500);
    if (mode === "lost") return route.abort("connectionreset");
    if (mode === "refuse") return route.fulfill({ status: 400, json: { error: "weak_password", message: "Choose a longer password." } });
    return route.fulfill({ status: 204, body: "" });
  });
  await page.goto("/admin");
  const row = page.getByTestId("account-row").first();
  await row.getByTestId("account-reset").click();
  const input = row.getByTestId("reset-input");
  await input.fill("placeholder-first-value-0001");
  await row.getByTestId("reset-submit").click();
  // In flight: the value cannot be edited and a second submit sends nothing.
  await expect(input).toHaveAttribute("readonly", "");
  await expect(row.getByTestId("reset-submit")).toBeDisabled();
  await input.press("Enter");
  await expect(page.getByTestId("account-reset").last()).toBeDisabled(); // no other reset can open meanwhile
  await expect(row.getByTestId("reset-password-value")).toHaveText("placeholder-first-value-0001");
  expect(posts).toBe(1);
  // Closing forgets the value; reopening starts with a new generated one.
  await row.getByRole("button", { name: "Done" }).click();
  await expect(row.getByTestId("reset-password-value")).toHaveCount(0);
  await row.getByTestId("account-reset").click();
  await expect(row.getByTestId("reset-input")).not.toHaveValue("placeholder-first-value-0001");

  // A refusal and a lost answer: said plainly, nothing confirmed, the form usable again.
  mode = "refuse";
  await row.getByTestId("reset-submit").click();
  await expect(row.getByRole("alert").filter({ hasText: "Choose a longer password" })).toBeVisible();
  await expect(row.getByTestId("reset-password-value")).toHaveCount(0);
  mode = "lost";
  await row.getByTestId("reset-submit").click();
  await expect(row.getByRole("alert").filter({ hasText: "not known whether the change was saved" })).toBeVisible();
  await expect(row.getByTestId("reset-submit")).toBeEnabled();
  await expect(row.getByTestId("reset-password-value")).toHaveCount(0);
});

test("token creation: a double click creates one token, a shown token is not replaced, a lost answer is checked against the list (#96)", async ({ page }) => {
  const stamp = Date.now();
  let posts = 0;
  let lose = false;
  await page.route("**/v1/admin/tokens", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts++;
    await delay(1000);
    const res = await route.fetch();
    if (lose) return route.abort("connectionreset"); // created on the server, the answer lost
    return route.fulfill({ response: res });
  });
  await page.goto("/admin#tokens");
  const form = page.getByTestId("new-token");
  const name = `e2e once ${stamp}`;
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Role").selectOption("viewer");
  await page.getByTestId("new-token-submit").dblclick();
  await form.getByLabel("Name", { exact: true }).press("Enter");
  await expect(page.getByTestId("token-secret")).toBeVisible();
  expect(posts).toBe(1);
  // While the token is shown, no other can be created over it.
  await expect(page.getByTestId("new-token-submit")).toBeDisabled();
  await expect(page.getByTestId("token-secret-pending")).toBeVisible();
  const list = async () => ((await (await page.request.get("/v1/admin/tokens?state=all&limit=200")).json()) as { tokens: { id: string; name: string }[] }).tokens;
  expect((await list()).filter((t) => t.name === name)).toHaveLength(1);
  await page.getByRole("button", { name: "Done" }).click();

  // The answer is lost after the server created it: the page finds it in the list and says to revoke it.
  lose = true;
  const lostName = `e2e lost ${stamp}`;
  await form.getByLabel("Name", { exact: true }).fill(lostName);
  await page.getByTestId("new-token-submit").click();
  await expect(page.getByRole("alert").filter({ hasText: "the token list shows the token was created" })).toContainText(lostName);
  await expect(page.getByTestId("token-secret")).toHaveCount(0);
  await expect(page.getByTestId("new-token-submit")).toBeEnabled();
  expect((await list()).filter((t) => t.name === lostName)).toHaveLength(1);

  // No answer and nothing created: it says so and creating again is fine.
  await page.unroute("**/v1/admin/tokens");
  await page.route("**/v1/admin/tokens", (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback()));
  const noneName = `e2e none ${stamp}`;
  await form.getByLabel("Name", { exact: true }).fill(noneName);
  await page.getByTestId("new-token-submit").click();
  await expect(page.getByRole("alert").filter({ hasText: "none was created" })).toBeVisible();
  expect((await list()).filter((t) => t.name === noneName)).toHaveLength(0);
  for (const t of (await list()).filter((x) => x.name === name || x.name === lostName)) await page.request.delete(`/v1/admin/tokens/${t.id}`);
});

test("the signed-in role follows account changes: own change, and another administrator's change seen on return to the tab (#97)", async ({ page, browser }) => {
  const username = `admin2-${Date.now().toString(36)}`;
  const password = "second admin passphrase for testing only";
  const made = await page.request.post("/v1/admin/accounts", { data: { displayName: "E2E Second Admin", username, role: "admin", password } });
  expect(made.status()).toBe(201);
  const other = await signIn(browser, username, password, "/admin");
  await expect(other).toHaveURL(/\/admin$/);
  await expect(other.getByTestId("admin-link")).toBeVisible();
  let statusReads = 0;
  other.on("request", (r) => r.url().includes("/v1/auth/status") && statusReads++);

  // Their own change: the bar, the Administration link and the page agree at once, without a reload.
  const own = other.getByTestId("account-row").filter({ hasText: username });
  await own.getByTestId("account-role").selectOption("coach");
  await expect(other.getByTestId("account-bar")).toContainText("Coach");
  await expect(other.getByTestId("admin-link")).toHaveCount(0);
  await expect(other.getByRole("alert").filter({ hasText: "Administration is for administrators" })).toContainText("coach");
  expect(statusReads).toBeGreaterThan(0);
  await other.goto("/account");
  await expect(other.getByTestId("me-role")).toContainText("Coach");

  // Another administrator demotes them: seen when the tab becomes visible again (the documented refresh boundary).
  await page.goto("/admin");
  await page.getByTestId("account-row").filter({ hasText: username }).getByTestId("account-role").selectOption("viewer");
  await expect(page.getByTestId("account-row").filter({ hasText: username }).getByTestId("account-role")).toHaveValue("viewer");
  await delay(3200);
  await other.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(other.getByTestId("account-bar")).toContainText("Viewer");
  await expect(other.getByTestId("me-role")).toContainText("Viewer");

  // Disabled by the other administrator: the next check sends them to sign in.
  await page.getByTestId("account-row").filter({ hasText: username }).getByTestId("account-toggle").click();
  await expect(page.getByTestId("account-row").filter({ hasText: username }).getByTestId("account-status")).toContainText("Disabled");
  await delay(3200);
  await other.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(other).toHaveURL(/\/signin/);
  await other.context().close();
});

test("account screens recover from network failures: status, add account, password change, administrator controls (#98)", async ({ page }) => {
  // The sign-in status cannot be read: a retryable message, not "Loading…" forever.
  await page.route("**/v1/auth/status", (route) => route.abort("internetdisconnected"));
  await page.goto("/account");
  await expect(page.getByTestId("account-unavailable")).toContainText("could not be checked");
  await expect(page.getByText("Loading your account…")).toHaveCount(0);
  await page.unroute("**/v1/auth/status");
  await page.getByTestId("account-retry").click();
  await expect(page.getByTestId("me-name")).toBeVisible();
  await expect(page.getByTestId("account-unavailable")).toHaveCount(0);

  // Password change with no answer: not reported as done, the button works again, the fields are kept.
  await page.route("**/v1/account/password", (route) => route.abort("internetdisconnected"));
  await page.getByLabel("Current password").fill("placeholder current value");
  await page.getByLabel("New password", { exact: true }).fill("placeholder new value 0001");
  await page.getByLabel("New password again").fill("placeholder new value 0001");
  await page.getByTestId("pw-submit").click();
  await expect(page.getByRole("alert").filter({ hasText: "not known whether the change was saved" })).toBeVisible();
  await expect(page.getByTestId("pw-submit")).toBeEnabled();
  await expect(page.getByText("Password changed")).toHaveCount(0);
  await expect(page.getByLabel("New password", { exact: true })).toHaveValue("placeholder new value 0001");
  await page.unroute("**/v1/account/password");

  await page.goto("/admin");
  const form = page.getByTestId("new-account");
  // Add account, nothing reached the server: it says it was not added, and the button works again.
  await page.route("**/v1/admin/accounts", (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback()));
  const lostUser = `net-${Date.now().toString(36)}`;
  await form.getByLabel("Name", { exact: true }).fill("E2E Network Viewer");
  await form.getByLabel("Username").fill(lostUser);
  await form.getByLabel("Role").selectOption("viewer");
  await page.getByTestId("new-account-submit").click();
  await expect(form.getByRole("alert")).toContainText("so it was not added");
  await expect(page.getByTestId("new-account-submit")).toHaveText("Add account");
  await expect(page.getByTestId("new-account-submit")).toBeEnabled();
  // Created but the answer lost: the list shows it, so it is reported as added (no duplicate attempt suggested).
  await page.unroute("**/v1/admin/accounts");
  await page.route("**/v1/admin/accounts", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await page.getByTestId("new-account-submit").click();
  await expect(page.getByTestId("account-created")).toContainText(lostUser);
  await expect(page.getByTestId("account-row").filter({ hasText: lostUser })).toHaveCount(1);
  await page.unroute("**/v1/admin/accounts");

  // An administrator control with no answer: the error names the account, the list shows what is stored, controls work.
  const row = page.getByTestId("account-row").filter({ hasText: lostUser });
  await page.route("**/v1/admin/accounts/*", (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.fallback()));
  await row.getByTestId("account-role").selectOption("coach");
  await expect(page.getByRole("alert").filter({ hasText: "E2E Network Viewer" })).toContainText("not known whether the change was saved");
  await expect(row.getByTestId("account-role")).toHaveValue("viewer");
  await expect(row.getByTestId("account-toggle")).toBeEnabled();
  await page.unroute("**/v1/admin/accounts/*");
  await row.getByTestId("account-toggle").click(); // tidy up: the test account is disabled
  await expect(row.getByTestId("account-status")).toContainText("Disabled");
});
