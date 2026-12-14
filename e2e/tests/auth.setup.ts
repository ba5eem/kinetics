import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { ADMIN, ADMIN_STATE, AUTH_DIR, ORG, SETUP_CODE, writeToken } from "./auth";

/**
 * First-run setup through the real web pages (P07-M01): the setup code creates the organization and
 * its administrator, who is then signed in. The sign-in and a coach API token are saved for the
 * other tests. Needs a fresh database.
 */
test("first-run setup creates the organization and its administrator", async ({ page }) => {
  mkdirSync(AUTH_DIR, { recursive: true });
  // Without a sign-in a page goes to sign-in, which sends a new install on to first-run setup.
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup/);
  await page.getByLabel("Setup code").fill(SETUP_CODE);
  await page.getByLabel("Organization name").fill(ORG);
  await page.getByLabel("Your name").fill("E2E Administrator");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
  await page.getByRole("button", { name: /Create/ }).click();
  await expect(page).toHaveURL(/\/admin/);
  await expect(page.getByTestId("account-bar")).toContainText(ORG);

  // A coach API token for direct API calls and the phantom simulator.
  const r = await page.request.post("/v1/admin/tokens", { data: { name: "e2e", role: "coach" } });
  expect(r.status()).toBe(201);
  writeFileSync(writeToken, (await r.json()).secret, { mode: 0o600 });
  await page.context().storageState({ path: ADMIN_STATE });
});
