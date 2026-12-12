import { defineConfig } from "@playwright/test";
import { ADMIN_STATE, SETUP_CODE } from "./tests/auth";

/**
 * End-to-end: phantom device → HTTP ingestion → PostgreSQL → WebSocket → browser.
 * Requires PostgreSQL reachable at E2E_DATABASE_URL (a disposable, FRESH database: the `setup`
 * project creates the first organization with the setup code, tests/auth.setup.ts).
 */
export const API_PORT = 4100;
export const WEB_PORT = 3100;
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
    baseURL: `http://localhost:${WEB_PORT}`,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {},
  },
  webServer: [
    {
      command: "pnpm --filter @kinetics/server exec tsx src/index.ts",
      url: `http://127.0.0.1:${API_PORT}/health`,
      env: {
        DATABASE_URL,
        KINETICS_SETUP_CODE: SETUP_CODE,
        KINETICS_SCRYPT_LOG_N: "14", // faster sign-in for tests; production uses 17
        PORT: String(API_PORT),
        HOST: "127.0.0.1",
        WEB_ORIGIN: `http://localhost:${WEB_PORT}`,
        LOG_LEVEL: "warn",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm --filter @kinetics/web build && pnpm --filter @kinetics/web exec next start -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}`,
      env: {
        INTERNAL_API_URL: `http://127.0.0.1:${API_PORT}`,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
});
