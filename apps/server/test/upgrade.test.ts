import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import * as auth from "../src/auth/repo";
import { LabManager } from "../src/lab/manager";
import { migrate } from "../src/migrate";
import { TEST_AUTH, TEST_PASSWORD, TEST_SETUP_CODE } from "./helpers";

/**
 * Audit #85: an install upgraded from before organizations (P07-M01) keeps its data reachable, whether
 * the first administrator is made in the browser (/setup) or with the command line (`pnpm admin`).
 * Runs the real command-line tool against TEST_DATABASE_URL, which must be a disposable database.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
const SERVER_DIR = fileURLToPath(new URL("../", import.meta.url));
const MIGRATIONS = fileURLToPath(new URL("../migrations/", import.meta.url));

let pool: pg.Pool;
let app: FastifyInstance;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});
beforeEach(async () => {
  await app?.close();
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
});

/** An install from before P07-M01: migrations 001–007 and one synthetic session, Lab team and playbook collection. */
async function legacyInstall() {
  await pool.query("CREATE TABLE schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  for (const f of (await readdir(MIGRATIONS)).filter((x) => x.endsWith(".sql") && x < "008").sort()) {
    await pool.query(await readFile(MIGRATIONS + f, "utf8"));
    await pool.query("INSERT INTO schema_migration (name) VALUES ($1)", [f]);
  }
  await pool.query(
    "INSERT INTO session (id, name, synthetic, purpose, field_origin_lat, field_origin_lon, field_bearing_deg) VALUES ('ses_legacy', 'Legacy practice (synthetic)', true, 'synthetic_demo', 39.1, -95.6, 0)",
  );
  await pool.query("INSERT INTO lab_team (id, name, members) VALUES ('lteam_legacy', 'Legacy lab team', '[]')");
  await pool.query("INSERT INTO play_collection (id, name) VALUES ('pbk_legacy', 'Legacy plays')");
  await migrate(pool);
}

const cli = (...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile(
      "node_modules/.bin/tsx",
      ["src/admin-cli.ts", ...args],
      { cwd: SERVER_DIR, env: { ...process.env, DATABASE_URL: url, KINETICS_SCRYPT_LOG_N: "10" } },
      (e, out, err) => resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err }),
    );
  });

async function start() {
  app = await buildApp({ pool, lab: new LabManager({ pool }), config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH });
}
/** What an account's organization can reach through the API: the three kinds of earlier records. */
async function reachable(username: string) {
  const a = (await pool.query<{ id: string; org_id: string }>("SELECT id, org_id FROM account WHERE username = $1", [username])).rows[0]!;
  const { secret } = await auth.createApiToken(pool, { orgId: a.org_id, accountId: a.id, name: "test", role: "admin", expiresAt: null });
  const h = { authorization: `Bearer ${secret}` };
  const get = async (u: string) => (await app.inject({ method: "GET", url: u, headers: h })).json();
  return {
    orgId: a.org_id,
    sessions: (await get("/v1/sessions")).sessions.map((s: { id: string }) => s.id),
    labTeams: (await get("/v1/lab/teams")).teams.map((t: { id: string }) => t.id),
    collections: (await get("/v1/playbook")).collections.map((c: { id: string }) => c.id),
  };
}
const orgs = async () => (await pool.query<{ id: string; name: string; accounts: number }>("SELECT o.id, o.name, (SELECT count(*)::int FROM account a WHERE a.org_id = o.id) AS accounts FROM organization o ORDER BY o.created_at, o.id")).rows;
const LEGACY = { sessions: ["ses_legacy"], labTeams: ["lteam_legacy"], collections: ["pbk_legacy"] };
const NOTHING = { sessions: [], labTeams: [], collections: [] };

describe("upgrading an install with data from before organizations (audit #85)", () => {
  it("command line first: stops before creating another organization, then claims the data when asked", async () => {
    await legacyInstall();
    await start();
    const stop = await cli("create-org", "--name", "Riverside High", "--admin", "coach.lee");
    expect(stop.code).toBe(1);
    expect(stop.err).toContain("--claim-existing");
    expect(stop.err).toContain("/setup");
    // Nothing was created; browser setup is still open.
    expect(await orgs()).toEqual([{ id: "org_default", name: "Kinetics", accounts: 0 }]);
    expect((await app.inject({ method: "GET", url: "/v1/auth/status" })).json().setupRequired).toBe(true);

    const claim = await cli("create-org", "--name", "Riverside High", "--admin", "coach.lee", "--claim-existing");
    expect(claim.code).toBe(0);
    expect(claim.out).toContain("Claimed the existing organization org_default");
    expect(await orgs()).toEqual([{ id: "org_default", name: "Riverside High", accounts: 1 }]);
    expect(await reachable("coach.lee")).toEqual({ orgId: "org_default", ...LEGACY });
    const ev = (await pool.query("SELECT org_id, action, detail FROM audit_event WHERE action = 'account.create'")).rows;
    expect(ev).toEqual([{ org_id: "org_default", action: "account.create", detail: { username: "coach.lee", role: "admin", via: "create-org", claimedExistingData: true } }]);

    // Repeating the claim is refused; a later organization starts empty and never takes the data.
    expect((await cli("create-org", "--name", "Again", "--admin", "coach.two", "--claim-existing")).code).toBe(1);
    const later = await cli("create-org", "--name", "Northside", "--admin", "coach.north");
    expect(later.code).toBe(0);
    const north = await reachable("coach.north");
    expect(north.orgId).not.toBe("org_default");
    expect({ ...north, orgId: undefined }).toEqual({ orgId: undefined, ...NOTHING });
    expect(await reachable("coach.lee")).toEqual({ orgId: "org_default", ...LEGACY });
    expect((await app.inject({ method: "GET", url: "/v1/auth/status" })).json().setupRequired).toBe(false);
  });

  it("browser first: setup claims the data; the command line then makes separate, empty organizations", async () => {
    await legacyInstall();
    await start();
    const setup = await app.inject({ method: "POST", url: "/v1/auth/setup", payload: { code: TEST_SETUP_CODE, organizationName: "Riverside High", username: "ad.min", displayName: "Admin", password: TEST_PASSWORD } });
    expect(setup.statusCode).toBe(201);
    expect(await reachable("ad.min")).toEqual({ orgId: "org_default", ...LEGACY });
    const later = await cli("create-org", "--name", "Northside", "--admin", "coach.north");
    expect(later.code).toBe(0);
    expect((await reachable("coach.north")).sessions).toEqual([]);
    expect((await orgs()).map((o) => o.accounts)).toEqual([1, 1]);
  });

  it("an empty install: the command line creates the first organization, and again on a repeat; setup then closes", async () => {
    await migrate(pool);
    await start();
    expect(await orgs()).toEqual([]);
    expect((await cli("create-org", "--name", "First", "--admin", "first.admin")).code).toBe(0);
    expect((await cli("create-org", "--name", "Second", "--admin", "second.admin")).code).toBe(0);
    expect((await cli("create-org", "--name", "Third", "--admin", "second.admin")).code).toBe(1); // username taken
    expect((await orgs()).map((o) => [o.name, o.accounts])).toEqual([["First", 1], ["Second", 1]]);
    expect((await app.inject({ method: "GET", url: "/v1/auth/status" })).json().setupRequired).toBe(false);
    expect(await reachable("first.admin")).toMatchObject(NOTHING);
  });

  it("recovers an install where the data was left without an administrator", async () => {
    await legacyInstall();
    await start();
    // The state an earlier version left behind: another organization was created first.
    await pool.query("INSERT INTO organization (id, name) VALUES ('org_other', 'Made first')");
    await auth.createAccount(pool, { orgId: "org_other", username: "other.admin", displayName: "Other", role: "admin", passwordHash: "x" });
    const list = await cli("list-orgs");
    expect(list.out).toContain("org_default has no administrator (1 session(s), 1 lab team(s), 1 playbook collection(s))");
    expect(list.out).toContain("claim-org --org org_default");
    const claim = await cli("claim-org", "--org", "org_default", "--admin", "coach.lee", "--name", "Riverside High");
    expect(claim.code).toBe(0);
    expect(await reachable("coach.lee")).toEqual({ orgId: "org_default", ...LEGACY });
    expect((await orgs()).find((o) => o.id === "org_default")).toEqual({ id: "org_default", name: "Riverside High", accounts: 1 });
    // Only an organization without accounts can be claimed.
    const again = await cli("claim-org", "--org", "org_default", "--admin", "coach.two");
    expect(again.code).toBe(1);
    expect(again.err).toContain("already has accounts");
    expect((await cli("claim-org", "--org", "org_other", "--admin", "coach.three")).code).toBe(1);
    expect((await cli("claim-org", "--org", "org_nope", "--admin", "coach.four")).code).toBe(1);
  });
});
