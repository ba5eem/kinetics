import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test as base, expect, type Page } from "@playwright/test";
import type { ApiTarget } from "@kinetics/simulator";

/**
 * Sign-in for the end-to-end suite (P07-M01). The `setup` project (auth.setup.ts) creates the
 * test organization and its administrator on a fresh database, saves the administrator's browser
 * sign-in and a coach API token here, and every other test uses them.
 */
export const AUTH_DIR = fileURLToPath(new URL("../.auth/", import.meta.url));
export const ADMIN_STATE = `${AUTH_DIR}admin.json`;
const TOKEN_FILE = `${AUTH_DIR}token.txt`;

export const SETUP_CODE = "E2E-SETUP-CODE-0001";
export const ORG = "E2E Test Organization";
export const ADMIN = { username: "e2e-admin", password: "e2e admin passphrase for testing only" };

/** The coach API token created by the setup project. Read when used, after setup has run. */
export function token(): string {
  return readFileSync(TOKEN_FILE, "utf8").trim();
}
export const writeToken = TOKEN_FILE;

export const bearer = () => ({ authorization: `Bearer ${token()}` });

/** An API target for the simulator package that authenticates with the coach token. */
export function apiTarget(baseUrl: string): ApiTarget {
  return {
    baseUrl,
    get token() {
      return token();
    },
  };
}

/** Makes `page.getByTestId` match visible elements only (see `test` below); for pages a test opens itself. */
export function visibleTestIds(page: Page): Page {
  const byTestId = page.getByTestId.bind(page);
  page.getByTestId = (id) => byTestId(id).filter({ visible: true });
  return page;
}

import { WEB_BASE_URL } from "./endpoints";

/**
 * `test` whose `request` fixture carries the coach token, for direct API calls, and whose
 * `page.getByTestId` matches visible elements only. With `cacheComponents`, Next.js keeps a page it
 * has left in the document, hidden with React's <Activity> (display: none), and the e2e suite saw
 * such hidden copies of the current page under load; Next's testing guidance is to use
 * visibility-aware locators (node_modules/next/dist/docs/app/guides/preserving-ui-state.md, "Testing").
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    await use(visibleTestIds(page));
  },
  request: async ({ playwright }, use) => {
    const ctx = await playwright.request.newContext({ baseURL: WEB_BASE_URL, extraHTTPHeaders: bearer() });
    await use(ctx);
    await ctx.dispose();
  },
});
export { expect };
