import type { FastifyInstance, InjectOptions } from "fastify";
import type pg from "pg";
import { hashPassword } from "../src/auth/crypto";
import * as auth from "../src/auth/repo";
import { migrate } from "../src/migrate";

/** Fast scrypt for tests only (production uses N = 2^17). */
export const TEST_SCRYPT = { logN: 10, r: 8, p: 1 };
export const TEST_SETUP_CODE = "TEST-SETUP-CODE-0001";
export const TEST_AUTH = { setupCode: TEST_SETUP_CODE, scrypt: TEST_SCRYPT };
export const TEST_PASSWORD = "correct horse battery staple";

/** Drops everything and applies all migrations. TEST_DATABASE_URL must be a disposable database. */
export async function resetDb(pool: pg.Pool) {
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  await migrate(pool);
}

export type Headers = Record<string, string>;
export interface TestOrg {
  orgId: string;
  name: string;
  admin: Headers;
  coach: Headers;
  viewer: Headers;
  accounts: { admin: auth.Account; coach: auth.Account; viewer: auth.Account };
}

let n = 0;
/** An organization with an administrator, a coach and a viewer, each with an API token. */
export async function makeOrg(pool: pg.Pool, name = `Org ${++n}`): Promise<TestOrg> {
  const tag = `${Date.now().toString(36)}${++n}`;
  const passwordHash = await hashPassword(TEST_PASSWORD, TEST_SCRYPT);
  const r = await auth.createOrganizationWithAdmin(pool, { orgName: name, username: `admin-${tag}`, displayName: `Admin ${name}`, passwordHash, claimExisting: false });
  if ("conflict" in r) throw new Error(r.conflict);
  const coach = (await auth.createAccount(pool, { orgId: r.orgId, username: `coach-${tag}`, displayName: `Coach ${name}`, role: "coach", passwordHash })) as auth.Account;
  const viewer = (await auth.createAccount(pool, { orgId: r.orgId, username: `viewer-${tag}`, displayName: `Viewer ${name}`, role: "viewer", passwordHash })) as auth.Account;
  const bearer = async (a: auth.Account, role: auth.Role) =>
    ({ authorization: `Bearer ${(await auth.createApiToken(pool, { orgId: r.orgId, accountId: a.id, name: `test ${role}`, role, expiresAt: null })).secret}` });
  return {
    orgId: r.orgId,
    name,
    admin: await bearer(r.account, "admin"),
    coach: await bearer(coach, "coach"),
    viewer: await bearer(viewer, "viewer"),
    accounts: { admin: r.account, coach, viewer },
  };
}

/**
 * Makes `app.inject` act as the given caller unless a test passes its own `headers` (pass `{}` for
 * no credentials), and sends telemetry with the device credential that registering the device returned.
 * Keeps the older integration tests readable; the security tests call the API explicitly.
 */
export function actAs(app: FastifyInstance, headers: Headers): Map<string, string> {
  const credentials = new Map<string, string>();
  const inject = app.inject.bind(app) as (o: InjectOptions) => ReturnType<FastifyInstance["inject"]>;
  (app as { inject: unknown }).inject = async (o: InjectOptions) => {
    let h = o.headers as Headers | undefined;
    if (h === undefined) {
      if (o.url === "/v1/telemetry") {
        const p = (typeof o.payload === "string" ? JSON.parse(o.payload) : o.payload) as { sessionId?: string; deviceId?: string };
        const c = credentials.get(`${p?.sessionId}/${p?.deviceId}`);
        h = c ? { authorization: `Bearer ${c}` } : {};
      } else h = headers;
    }
    const res = await inject({ ...o, headers: h });
    const m = typeof o.url === "string" ? /^\/v1\/sessions\/([^/]+)\/devices(?:\/([^/]+)\/credential)?$/.exec(o.url) : null;
    if (m && o.method === "POST" && res.statusCode === 201) {
      const body = res.json() as { deviceId: string; credential: string };
      credentials.set(`${m[1]}/${body.deviceId}`, body.credential);
    }
    return res;
  };
  return credentials;
}

/**
 * Makes inserting an audit event with this action fail (null: none fails), to check that a change and its audit
 * event commit together (audit #87). Remove with `failAudit(pool, null)` (the trigger stays, matching nothing).
 */
export async function failAudit(pool: pg.Pool, action: string | null) {
  await pool.query("CREATE TABLE IF NOT EXISTS audit_fail (action text PRIMARY KEY)");
  await pool.query(`CREATE OR REPLACE FUNCTION audit_fail_fn() RETURNS trigger AS $$
    BEGIN IF EXISTS (SELECT 1 FROM audit_fail WHERE action = NEW.action) THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
  await pool.query("DROP TRIGGER IF EXISTS audit_fail_tr ON audit_event");
  await pool.query("CREATE TRIGGER audit_fail_tr BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION audit_fail_fn()");
  await pool.query("DELETE FROM audit_fail");
  if (action) await pool.query("INSERT INTO audit_fail (action) VALUES ($1)", [action]);
}
