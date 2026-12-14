import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../src/app";
import { newSetupCode, SETUP_CODE_MAX, SETUP_CODE_MIN } from "../src/auth/crypto";
import { loadConfig } from "../src/config";
import { resetDb, TEST_PASSWORD, TEST_SCRYPT } from "./helpers";

/**
 * Audit #91: every setup-code length the server accepts at start can be submitted to /v1/auth/setup (and typed into
 * the browser form, whose `maxLength` is SETUP_CODE_MAX), from the configuration to the first administrator.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
let pool: pg.Pool;

beforeAll(() => {
  pool = new pg.Pool({ connectionString: url });
});
afterAll(async () => {
  await pool?.end();
});

/** Starts a fresh install with this configured code (as index.ts does) and runs setup with `submitted`. */
async function setupWith(configured: string | undefined, submitted: (code: string) => string) {
  await resetDb(pool);
  const config = loadConfig({ DATABASE_URL: url, KINETICS_SETUP_CODE: configured });
  const setupCode = config.KINETICS_SETUP_CODE ?? newSetupCode();
  const app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: { setupCode, scrypt: TEST_SCRYPT } });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/setup",
      payload: { code: submitted(setupCode), organizationName: "Setup High", username: "first.admin", displayName: "First", password: TEST_PASSWORD },
    });
    return res.statusCode;
  } finally {
    await app.close();
  }
}

describe("setup-code length from configuration to first run (audit #91)", () => {
  it("completes setup with the shortest and longest supported configured codes", async () => {
    expect(await setupWith("A".repeat(SETUP_CODE_MIN), (c) => c)).toBe(201);
    expect(await setupWith("B".repeat(SETUP_CODE_MAX), (c) => c)).toBe(201);
    // As typed with surrounding blanks and in lower case.
    expect(await setupWith("C".repeat(SETUP_CODE_MAX), (c) => ` ${c.toLowerCase()} `)).toBe(201);
  });
  it("completes setup with a generated code (blank Compose value)", async () => {
    expect(await setupWith("", (c) => c)).toBe(201);
    expect(await setupWith(undefined, (c) => c)).toBe(201);
  });
  it("refuses 11 and 41 characters at start, before any install could be waiting for an unusable code", () => {
    expect(() => loadConfig({ DATABASE_URL: url, KINETICS_SETUP_CODE: "D".repeat(SETUP_CODE_MIN - 1) })).toThrow(/12 to 40/);
    expect(() => loadConfig({ DATABASE_URL: url, KINETICS_SETUP_CODE: "E".repeat(SETUP_CODE_MAX + 1) })).toThrow(/12 to 40/);
  });
});

describe("setup-code lockout (audit #92)", () => {
  it("pauses setup for the whole install after 10 wrong codes in 15 minutes, reports the time left, and recovers", async () => {
    await resetDb(pool);
    const clock = { t: Date.UTC(2026, 11, 1, 12) };
    const app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: { setupCode: "RIGHT-CODE-0001", scrypt: TEST_SCRYPT }, now: () => new Date(clock.t) });
    try {
      const setup = (code: string) =>
        app.inject({ method: "POST", url: "/v1/auth/setup", payload: { code, organizationName: "Setup High", username: "first.admin", displayName: "First", password: TEST_PASSWORD } });
      const t0 = clock.t;
      for (let i = 0; i < 10; i++) {
        clock.t = t0 + i * 30_000;
        expect((await setup("WRONG-CODE-0000")).statusCode).toBe(403);
      }
      clock.t = t0 + 300_000;
      const paused = await setup("RIGHT-CODE-0001");
      expect(paused.statusCode).toBe(429);
      expect(paused.json()).toEqual({ error: "too_many_attempts", scope: "setup", retryAfterS: 600 });
      clock.t = t0 + 900_000 - 1;
      expect((await setup("RIGHT-CODE-0001")).statusCode).toBe(429);
      clock.t = t0 + 900_000;
      expect((await setup("RIGHT-CODE-0001")).statusCode).toBe(201);
      const { rows } = await pool.query<{ outcome: string; n: string }>("SELECT outcome, count(*) AS n FROM audit_event WHERE action = 'auth.setup' GROUP BY outcome ORDER BY outcome");
      expect(rows.map((r) => [r.outcome, Number(r.n)])).toEqual([["denied", 2], ["failed", 10], ["ok", 1]]);
    } finally {
      await app.close();
    }
  });
});
