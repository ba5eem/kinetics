import { defineConfig } from "@playwright/test";
import { ADMIN_STATE, SETUP_CODE } from "./tests/auth";
import { API_BASE_URL, API_HOST, API_PORT, WEB_BASE_URL, WEB_PORT } from "./tests/endpoints";

/**
 * End-to-end: phantom device → HTTP ingestion → PostgreSQL → WebSocket → browser.
 * Requires PostgreSQL reachable at E2E_DATABASE_URL (a disposable, FRESH database: the `setup`
 * project creates the first organization with the setup code, tests/auth.setup.ts).
 *
 * Isolated run on alternate ports (fresh DB):
 *   E2E_DATABASE_URL=postgres://kinetics:kinetics@localhost:5432/kinetics_e2e_iso \
 *   E2E_API_PORT=4450 E2E_WEB_PORT=3450 pnpm --filter @kinetics/e2e exec playwright test
 */
export { API_BASE_URL, API_HOST, API_PORT, WEB_BASE_URL, WEB_PORT };
const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_e2e";

export default defineConfig({
  testDir: "tests",
  timeout: 60_000,
  workers: 1,
  reporter: [["list"]],
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    { name: "e2e", dependencies: ["setup"], testIgnore: /auth\.setup\.ts/, use: { storageState: ADMIN_STATE } },
  ],
  use: {
    baseURL: WEB_BASE_URL,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {},
  },
  webServer: [
    {
      command: "pnpm --filter @kinetics/server exec tsx src/index.ts",
      url: `${API_BASE_URL}/health`,
      env: {
        DATABASE_URL,
        KINETICS_SETUP_CODE: SETUP_CODE,
        KINETICS_SCRYPT_LOG_N: "14", // faster sign-in for tests; production uses 17
        PORT: String(API_PORT),
        HOST: API_HOST,
        WEB_ORIGIN: WEB_BASE_URL,
        LOG_LEVEL: "warn",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm --filter @kinetics/web build && pnpm --filter @kinetics/web exec next start -p ${WEB_PORT}`,
      url: WEB_BASE_URL,
      env: {
        INTERNAL_API_URL: API_BASE_URL,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
});
