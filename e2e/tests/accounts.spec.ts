import { type Browser, type Page } from "@playwright/test";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { createSyntheticSession } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";
import { ADMIN, apiTarget, expect, test } from "./auth";

/**
 * P07-M01 in the browser: sign-in and sign-out, accounts and roles made by an administrator,
 * what a viewer can and cannot do, API tokens shown once, and the access audit.
 * Role and organization checks are tested exhaustively at the API (apps/server/test/security.test.ts).
 */

async function signIn(browser: Browser, username: string, password: string, next = "/"): Promise<Page> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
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
